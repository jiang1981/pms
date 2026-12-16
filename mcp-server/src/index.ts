import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { readConfig } from './config.js';
import { PmsClient, queryString } from './pmsClient.js';
import { toToolError, type ToolErrorEnvelope } from './errors.js';

const config = readConfig(process.env);
const pms = new PmsClient(config);

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

function asRecordOrNull(value: unknown): JsonRecord | null {
  return isRecord(value) ? value : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function pick(source: JsonRecord, keys: readonly string[]): JsonRecord {
  const result: JsonRecord = {};
  for (const key of keys) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  return result;
}

function nameList(source: JsonRecord): string[] {
  return namesOf(source.assignees).length ? namesOf(source.assignees) : namesOf(source.assignee);
}

function namesOf(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : isRecord(item) ? asString(item.name) : null))
      .filter((item): item is string => Boolean(item));
  }
  if (typeof value === 'string') {
    return value
      .split(/[,，、;；]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function todayLocal(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function okResult(data: JsonRecord, humanText: string): CallToolResult {
  return {
    content: [{ type: 'text', text: humanText }],
    structuredContent: { ok: true, ...data }
  };
}

function errorResult(error: unknown): CallToolResult {
  const envelope: ToolErrorEnvelope = toToolError(error);
  return {
    content: [{ type: 'text', text: `操作失败：${envelope.error.hint}` }],
    structuredContent: { ...envelope },
    isError: true
  };
}

async function guarded(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch (error) {
    return errorResult(error);
  }
}

interface PageMeta {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextOffset: number | null;
}

function pageOf(total: number, limit: number, offset: number): PageMeta {
  const hasMore = offset + limit < total;
  return { total, limit, offset, hasMore, nextOffset: hasMore ? offset + limit : null };
}

interface TaskLite {
  taskId: number | null;
  projectId: number | null;
  projectCode: string | null;
  projectName: string | null;
  title: string;
  status: 'todo' | 'in_progress' | 'done';
  progress: number;
  assignees: string[];
  startDate: string | null;
  dueDate: string | null;
  priority: string | null;
  blocked: boolean;
  blocker: string | null;
  overdue: boolean;
  parentId: number | null;
  isLeaf: boolean | null;
}

function flattenTaskTree(value: unknown, output: JsonRecord[]): void {
  for (const item of asArray(value)) {
    if (!isRecord(item)) continue;
    output.push(item);
    flattenTaskTree(item.children, output);
  }
}

function toTaskLite(task: JsonRecord, project: JsonRecord, today: string): TaskLite {
  const rawProgress = asNumber(task.progress) ?? 0;
  const progress = Math.min(100, Math.max(0, rawProgress));
  const dueDate = asString(task.dueDate);
  return {
    taskId: asNumber(task.id),
    projectId: asNumber(task.projectId) ?? asNumber(project.id),
    projectCode: asString(project.code),
    projectName: asString(project.name),
    title: asString(task.title) ?? '(未命名任务)',
    status: progress >= 100 ? 'done' : progress > 0 ? 'in_progress' : 'todo',
    progress,
    assignees: nameList(task),
    startDate: asString(task.startDate),
    dueDate,
    priority: asString(task.priority),
    blocked: Boolean(task.blocked),
    blocker: asString(task.blocker),
    overdue: Boolean(dueDate && progress < 100 && dueDate < today),
    parentId: asNumber(task.parentId),
    isLeaf: typeof task.isLeaf === 'boolean' ? task.isLeaf : null
  };
}

function priorityRank(priority: string | null): number {
  const rank: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
  return priority ? (rank[priority] ?? 9) : 9;
}

interface MyTaskScan {
  tasks: TaskLite[];
  projectsScanned: number;
  projectsSkipped: number;
  truncated: boolean;
}

/**
 * 现有后端没有「按责任人聚合任务」的读接口，这里用项目列表 + 项目详情组合。
 * 这是已知缺口：N+1 请求，且受项目数量上限约束，返回里会标注 degraded=true。
 */
async function scanMyTasks(options: {
  projectId?: number;
  maxProjects: number;
  actor: string;
  tool: string;
}): Promise<MyTaskScan> {
  const listPath = `/api/projects${queryString({ status: 'all' })}`;
  const listRaw = asRecord(await pms.get(listPath, options.tool));
  let projects = asArray(listRaw.projects)
    .filter(isRecord)
    .sort((left, right) => {
      const rank: Record<string, number> = { in_progress: 0, planning: 1, on_hold: 2, completed: 3, aborted: 4 };
      const leftRank = rank[asString(left.status) ?? ''] ?? 9;
      const rightRank = rank[asString(right.status) ?? ''] ?? 9;
      return leftRank - rightRank;
    });

  if (options.projectId !== undefined) {
    projects = projects.filter((project) => asNumber(project.id) === options.projectId);
  }

  const truncated = projects.length > options.maxProjects;
  projects = projects.slice(0, options.maxProjects);

  const today = todayLocal();
  const tasks: TaskLite[] = [];
  let projectsSkipped = 0;

  for (let index = 0; index < projects.length; index += 4) {
    const batch = projects.slice(index, index + 4);
    await Promise.all(
      batch.map(async (project) => {
        const projectId = asNumber(project.id);
        if (projectId === null) {
          projectsSkipped += 1;
          return;
        }
        try {
          const detailRaw = asRecord(await pms.get(`/api/projects/${projectId}?full=1`, options.tool));
          const detail = asRecord(detailRaw.project);
          const flattened: JsonRecord[] = [];
          flattenTaskTree(detail.tasks, flattened);
          for (const task of flattened) {
            if (task.isLeaf === false) continue;
            const assignees = nameList(task);
            if (!assignees.includes(options.actor)) continue;
            tasks.push(toTaskLite(task, detail, today));
          }
        } catch {
          projectsSkipped += 1;
        }
      })
    );
  }

  return { tasks, projectsScanned: projects.length, projectsSkipped, truncated };
}

function humanTaskLine(task: TaskLite): string {
  const due = task.dueDate ? `，截止 ${task.dueDate}${task.overdue ? '（已逾期）' : ''}` : '';
  return `- #${task.taskId ?? '?'} ${task.title}｜${task.projectName ?? '未知项目'}｜${task.progress}%${due}`;
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
} as const;

const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false
} as const;

const server = new McpServer(
  { name: 'pms-mcp-server', version: '0.1.0' },
  {
    instructions:
      'PMS 项目管理系统工具集。身份由服务端环境绑定，工具参数不能指定操作人；所有读写都复用后端数据范围与权限。审批类操作只会推进当前用户自己的待办节点。'
  }
);

server.registerTool(
  'get_my_workspace',
  {
    title: '读取我的工作台',
    description:
      '读取当前身份、角色、数据范围、权限列表，以及「待我处理」的数量摘要（待评审需求/变更/版本、逾期任务、草稿日报）。写入前可用它确认权限。',
    inputSchema: {},
    annotations: { ...READ_ONLY, title: '读取我的工作台' }
  },
  async () =>
    guarded(async () => {
      const [sessionRaw, inboxRaw] = await Promise.all([
        pms.get('/api/session', 'get_my_workspace'),
        pms.get('/api/session/inbox', 'get_my_workspace')
      ]);
      const session = asRecord(sessionRaw);
      const actor = pick(asRecord(session.actor), [
        'name',
        'roleKey',
        'roleLabel',
        'dataScope',
        'accountStatus',
        'permissions',
        'color'
      ]);
      const profile = asRecordOrNull(session.profile);
      const workspace = asRecordOrNull(session.workspace);
      const inbox = asRecord(inboxRaw);
      const todos = asArray(inbox.todos).filter(isRecord).map((todo) => pick(todo, ['key', 'label', 'count']));
      const data: JsonRecord = {
        actor,
        profile,
        workspace: workspace ? pick(workspace, ['current', 'teams']) : null,
        inbox: {
          unread: inbox.unread,
          total: inbox.total,
          todos,
          groups: asArray(inbox.groups).filter(isRecord).map((group) => pick(group, ['key', 'label', 'count']))
        }
      };
      const actorName = asString(actor.name) ?? (await pms.actorName());
      const roleLabel = asString(actor.roleLabel) ?? '未知角色';
      const scope = asString(actor.dataScope) ?? 'unknown';
      const unread = asNumber(inbox.unread) ?? 0;
      const todoText = todos.map((todo) => `${asString(todo.label) ?? ''} ${String(todo.count ?? 0)}`).join('；');
      return okResult(
        data,
        `当前用户：${actorName}（${roleLabel}，数据范围 ${scope}）。未读消息 ${unread} 条。待办：${todoText || '无'}`
      );
    })
);

server.registerTool(
  'list_my_tasks',
  {
    title: '查询我的任务',
    description:
      '按当前用户聚合可见项目里的叶子任务，默认只返回未完成项，可按项目、逾期状态过滤。注意：后端缺少「我的任务」聚合接口，本工具通过项目列表+项目详情组合查询，返回 degraded=true。',
    inputSchema: {
      projectId: z.number().int().positive().optional().describe('只查某个项目下的任务'),
      includeCompleted: z.boolean().default(false).describe('是否包含已完成（100%）任务'),
      overdueOnly: z.boolean().default(false).describe('仅返回已逾期且未完成的任务'),
      limit: z.number().int().min(1).max(50).default(20).describe('返回条数上限'),
      offset: z.number().int().min(0).default(0).describe('分页偏移量')
    },
    annotations: { ...READ_ONLY, title: '查询我的任务' }
  },
  async (args) =>
    guarded(async () => {
      const scan = await scanMyTasks({
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
        maxProjects: 40,
        actor: await pms.actorName(),
        tool: 'list_my_tasks'
      });
      let tasks = scan.tasks;
      if (!args.includeCompleted) tasks = tasks.filter((task) => task.status !== 'done');
      if (args.overdueOnly) tasks = tasks.filter((task) => task.overdue);
      tasks.sort((left, right) => {
        const leftDue = left.dueDate ?? '9999-12-31';
        const rightDue = right.dueDate ?? '9999-12-31';
        return leftDue.localeCompare(rightDue) || priorityRank(left.priority) - priorityRank(right.priority);
      });

      const total = tasks.length;
      const page = pageOf(total, args.limit, args.offset);
      const items = tasks.slice(args.offset, args.offset + args.limit);
      const lines = items.map(humanTaskLine);
      const text =
        items.length === 0
          ? '当前没有符合条件的任务。'
          : `共 ${total} 个任务，返回 ${items.length} 个：\n${lines.join('\n')}`;

      return okResult(
        {
          items,
          page,
          degraded: true,
          source: {
            strategy: 'projects+project-detail',
            projectsScanned: scan.projectsScanned,
            projectsSkipped: scan.projectsSkipped,
            projectsTruncated: scan.truncated
          },
          hint:
            '建议后端新增 GET /api/me/tasks?status=&projectId=&limit=&offset=，由服务端直接按责任人聚合，避免 MCP 侧 N+1 查询。'
        },
        text
      );
    })
);

server.registerTool(
  'get_project',
  {
    title: '读取项目详情摘要',
    description:
      '读取项目状态、健康度、进度、任务统计、锁定原因与活动变更，只返回任务预览，避免把整棵任务树塞进上下文。需要完整任务列表时调用 list_project_tasks。',
    inputSchema: {
      projectId: z.number().int().positive().describe('项目 ID'),
      includeTaskPreview: z.boolean().default(true).describe('是否返回任务预览'),
      taskPreviewLimit: z.number().int().min(1).max(20).default(8).describe('任务预览条数')
    },
    annotations: { ...READ_ONLY, title: '读取项目详情摘要' }
  },
  async (args) =>
    guarded(async () => {
      const raw = asRecord(await pms.get(`/api/projects/${args.projectId}?full=1`, 'get_project'));
      const project = asRecord(raw.project);
      if (!isRecord(raw.project)) {
        return okResult({ project: null }, '未找到项目。');
      }

      const flattened: JsonRecord[] = [];
      flattenTaskTree(project.tasks, flattened);
      const today = todayLocal();
      const preview = flattened
        .map((task) => toTaskLite(task, project, today))
        .slice(0, args.taskPreviewLimit);

      const summary = pick(project, [
        'id',
        'code',
        'name',
        'status',
        'subState',
        'subStateLabel',
        'progress',
        'taskStats',
        'owner',
        'priority',
        'startDate',
        'endDate',
        'daysLeft',
        'description',
        'goal',
        'requirementId',
        'requirementCode',
        'requirementTitle',
        'isLocked',
        'structureLocked',
        'lockHint',
        'nextStatuses',
        'reviewRequiredStatuses',
        'updatedAt'
      ]);
      const health = asRecord(project.health);
      summary.healthKey = asString(health.key);
      summary.healthLabel = asString(health.label);

      const startupSource = asRecordOrNull(raw.startup) ?? asRecordOrNull(project.startup);
      const startup = startupSource
        ? pick(startupSource, [
            'active',
            'round',
            'total',
            'confirmed',
            'pending',
            'rejected',
            'cancelled',
            'pendingNames',
            'initiator',
            'waitingSince',
            'waitingDays',
            'myInvite'
          ])
        : null;
      const activeChangeSource = asRecordOrNull(project.activeChange);
      const activeChange = activeChangeSource
        ? pick(activeChangeSource, ['id', 'code', 'status', 'applicant', 'createdAt', 'nodeCount', 'decidedCount'])
        : null;
      const pendingChanges = asArray(raw.changes)
        .filter(isRecord)
        .filter((change) => asString(change.status) === 'reviewing')
        .map((change) => ({
          changeId: asNumber(change.id),
          code: asString(change.code),
          status: asString(change.status),
          reason: asString(change.reason),
          applicant: asString(change.applicant),
          createdAt: asString(change.createdAt),
          itemCount: asArray(change.items).length,
          items: asArray(change.items).filter(isRecord).map((item) => pick(item, ['id', 'type', 'summary'])),
          nodes: asArray(change.nodes).filter(isRecord).map((node) => ({
            id: asNumber(node.id),
            sequence: asNumber(node.sequence),
            roleKey: asString(node.roleKey),
            roleLabel: asString(node.roleLabel),
            reviewers: namesOf(node.reviewers),
            decision: asString(node.decision),
            decidedBy: asString(node.decidedBy),
            decidedAt: asString(node.decidedAt),
            comment: asString(node.comment)
          }))
        }));

      const totalNodes = flattened.length;
      const previewItems = args.includeTaskPreview ? preview : [];
      const text =
        `${asString(summary.name) ?? '项目'}（${asString(summary.code) ?? ''}）` +
        `状态 ${asString(summary.status) ?? '未知'}，进度 ${String(summary.progress ?? 0)}%，` +
        `健康度 ${asString(summary.healthLabel) ?? asString(summary.healthKey) ?? '未知'}。` +
        (summary.isLocked ? `当前锁定：${asString(summary.lockHint) ?? ''}` : '') +
        (pendingChanges.length ? ` 变更审批中：${pendingChanges.map((change) => change.code ?? '').join('、')}` : '') +
        (startup && startup.active === true ? ' 处于启动确认流程中。' : '');

      return okResult(
        {
          project: summary,
          taskTree: { totalNodes, previewCount: previewItems.length, truncated: totalNodes > previewItems.length },
          taskPreview: previewItems,
          startup,
          activeChange,
          pendingChanges,
          changeRoles: asArray(raw.changeRoles)
            .filter(isRecord)
            .map((role) => ({
              roleKey: asString(role.key),
              roleLabel: asString(role.label),
              nodeType: asString(role.nodeType),
              sequence: asNumber(role.sequence),
              defaultReviewers: namesOf(role.defaultReviewers),
              candidateNames: namesOf(role.candidates)
            })),
          links: {
            taskListTool: 'list_project_tasks',
            issueListTool: 'list_issues',
            changeDecideTool: 'decide_project_change'
          },
          hint: '项目详情不含完整任务树；审批节点 ID 取自 pendingChanges.nodes。'
        },
        text
      );
    })
);

server.registerTool(
  'create_issue',
  {
    title: '登记 Issue',
    description:
      '在当前用户可见的项目下登记风险/缺陷/阻塞/外部依赖。提出人固定为当前用户，负责人默认也是当前用户。',
    inputSchema: {
      title: z.string().min(2).max(120).describe('Issue 标题'),
      description: z.string().max(2000).default('').describe('问题描述与影响'),
      type: z.enum(['risk', 'bug', 'blocker', 'dependency']).default('risk').describe('Issue 类型'),
      severity: z.enum(['P0', 'P1', 'P2', 'P3']).default('P1').describe('优先级'),
      projectId: z.number().int().positive().optional().describe('关联项目 ID（可选）'),
      owner: z.string().min(1).optional().describe('负责人姓名，默认当前用户'),
      dueDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('目标解决日期 YYYY-MM-DD')
    },
    annotations: { ...WRITE, title: '登记 Issue' }
  },
  async (args) =>
    guarded(async () => {
      const body: JsonRecord = {
        title: args.title,
        description: args.description,
        type: args.type,
        severity: args.severity
      };
      if (args.projectId !== undefined) body.projectId = args.projectId;
      if (args.owner !== undefined) body.owner = args.owner;
      if (args.dueDate !== undefined) body.dueDate = args.dueDate;

      const raw = asRecord(await pms.post('/api/issues', body, 'create_issue'));
      const issue = asRecord(raw.issue);
      const data: JsonRecord = {
        issue: pick(issue, [
          'id',
          'code',
          'title',
          'type',
          'severity',
          'status',
          'owner',
          'reporter',
          'projectId',
          'projectName',
          'dueDate',
          'createdAt'
        ])
      };
      const code = asString(issue.code) ?? '';
      const title = asString(issue.title) ?? args.title;
      const status = asString(issue.status) ?? 'open';
      return okResult(data, `已登记 Issue ${code}「${title}」，当前状态 ${status}。`);
    })
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[pms-mcp] 已启动：baseUrl=${config.baseUrl}，timeout=${config.timeoutMs}ms，令牌已加载`);
}

main().catch((error: unknown) => {
  console.error('[pms-mcp] 启动失败：', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
