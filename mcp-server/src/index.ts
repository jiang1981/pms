import crypto from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { readConfig } from './config.js';
import { PmsClient, queryString } from './pmsClient.js';
import { PmsHttpError, toToolError } from './errors.js';

/**
 * PMS MCP 工具集（契约 pms-mcp-tools-contract）：
 * - 共 26 个工具：19 只读 + 7 写；既有 4 个工具名与语义保持兼容；
 * - 身份只来自进程内每用户 pms_pat_ Bearer，工具参数不能覆盖操作人；
 * - 只调用 HTTP API，不直连 SQLite；
 * - 写工具强制 confirm=true、Idempotency-Key 与 expectedUpdatedAt，失败码稳定为 MCP_*。
 */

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

function asStringArray(value: unknown): string[] {
  return asArray(value).map((item) => String(item || '')).filter(Boolean);
}

function pick(source: JsonRecord, keys: readonly string[]): JsonRecord {
  const result: JsonRecord = {};
  for (const key of keys) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  return result;
}

const TEXT_CLIP_DEFAULT = 500;
const TEXT_CLIP_FULL = 5000;

/** 契约 §7.3：长文本默认 500 字，includeFullText 最多 5000 字，并标注 truncated。 */
function clipTextFields(
  source: JsonRecord,
  fields: readonly string[],
  includeFullText = false
): { value: JsonRecord; truncated: boolean } {
  const limit = includeFullText ? TEXT_CLIP_FULL : TEXT_CLIP_DEFAULT;
  const value: JsonRecord = { ...source };
  let truncated = false;
  for (const field of fields) {
    const text = value[field];
    if (typeof text !== 'string' || text.length <= limit) continue;
    value[field] = `${text.slice(0, limit)}…`;
    truncated = true;
  }
  return { value, truncated };
}

function listFrom(raw: unknown, keys: readonly string[]): JsonRecord[] {
  if (Array.isArray(raw)) return raw.filter(isRecord);
  const record = asRecord(raw);
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value.filter(isRecord);
  }
  return [];
}

function todayLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/* ------------------------------ 错误与身份 ------------------------------ */

type McpErrorKind =
  | 'validation'
  | 'auth_required'
  | 'missing_permission'
  | 'action_forbidden'
  | 'conflict'
  | 'not_found_or_no_access';

class McpToolError extends Error {
  readonly code: string;
  readonly status: number;
  readonly kind: McpErrorKind;
  readonly businessCode: string;

  constructor(code: string, message: string, status = 400, kind: McpErrorKind = 'validation', businessCode = code) {
    super(message);
    this.name = 'McpToolError';
    this.code = code;
    this.status = status;
    this.kind = kind;
    this.businessCode = businessCode;
  }
}

interface Identity {
  name: string;
  roleLabel: string;
  dataScope: string;
  permissions: string[];
  scopes: string[];
  mode: string;
  tokenKind: 'pat' | 'service' | 'legacy';
}

let identityCache: Identity | null = null;

async function identityOf(): Promise<Identity> {
  if (identityCache) return identityCache;
  if (!/^pms_(pat|usr|svc)_/.test(config.token)) {
    throw new McpToolError(
      'MCP_TOKEN_INVALID',
      'MCP 只接受 Bearer 令牌身份，请使用 pms_pat_ 每用户令牌（PMS_MCP_TOKEN）。',
      401,
      'auth_required'
    );
  }
  const me = asRecord(await pms.get('/api/auth/me', 'resolve_identity'));
  const auth = asRecord(me.auth);
  const user = asRecord(me.user);
  const actor = asRecord(user.actor);
  const mode = asString(auth.mode) ?? '';
  if (mode !== 'token') {
    throw new McpToolError('MCP_TOKEN_INVALID', '未能以令牌身份访问 PMS，请检查 PMS_MCP_TOKEN 是否有效。', 401, 'auth_required');
  }
  identityCache = {
    name: asString(user.name) ?? asString(actor.name) ?? 'unknown',
    roleLabel: asString(user.roleLabel) ?? asString(actor.roleLabel) ?? '',
    dataScope: asString(actor.dataScope) ?? asString(user.dataScope) ?? '',
    permissions: asStringArray(user.permissions).length ? asStringArray(user.permissions) : asStringArray(actor.permissions),
    scopes: asStringArray(auth.scopes),
    mode,
    tokenKind: config.token.startsWith('pms_pat_') ? 'pat' : config.token.startsWith('pms_svc_') ? 'service' : 'legacy'
  };
  return identityCache;
}

/** 契约作用域 → 既有令牌域名的兼容映射 */
const SCOPE_MAP: Record<string, string> = {
  'requirements:read': 'requirement:read',
  'requirements:write': 'requirement:write',
  'projects:read': 'project:read',
  'projects:write': 'project:write',
  'tasks:read': 'project:read',
  'tasks:write': 'project:write',
  'issues:read': 'issue:read',
  'issues:write': 'issue:write',
  'versions:read': 'software:read',
  'versions:write': 'software:write',
  'links:read': 'links:read',
  'board:read': 'board:read',
  'weekly:read': 'weekly:read',
  'workspace:read': 'workspace:read',
  'workspace:write': 'workspace:write'
};

function requireScope(scope: string, identity: Identity): void {
  const mapped = SCOPE_MAP[scope] ?? scope;
  const [domain, action] = mapped.split(':');
  const allowed = identity.scopes.some((item) => {
    if (item === mapped) return true;
    if (item === `${domain}:write`) return true;
    return action === 'read' && item === `${domain}:read`;
  });
  if (!allowed) {
    throw new McpToolError(
      'MCP_SCOPE_DENIED',
      `当前令牌缺少 ${scope} 作用域，请在 PMS「个人令牌」中补充后再试。`,
      403,
      'missing_permission'
    );
  }
}

/* ------------------------------ 结果封装 ------------------------------ */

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

interface ToolContext {
  identity: Identity;
}

interface ToolOutcome {
  data: JsonRecord;
  text: string;
  meta?: JsonRecord;
}

function metaOf(tool: string, started: number, extra: JsonRecord = {}): JsonRecord {
  return {
    tool,
    requestId: crypto.randomUUID(),
    durationMs: Date.now() - started,
    generatedAt: new Date().toISOString(),
    ...extra
  };
}

function errorResult(error: unknown, tool: string, started: number): CallToolResult {
  if (error instanceof McpToolError) {
    return {
      content: [{ type: 'text', text: `操作失败：${error.message}` }],
      structuredContent: {
        ok: false,
        error: {
          code: error.code,
          mcpCode: error.code,
          kind: error.kind,
          retryable: false,
          hint: error.message,
          message: error.message,
          httpStatus: error.status,
          businessCode: error.businessCode,
          upstreamMessage: null
        },
        meta: metaOf(tool, started)
      },
      isError: true
    };
  }
  const envelope = toToolError(error);
  return {
    content: [{ type: 'text', text: `操作失败：${envelope.error.hint}` }],
    structuredContent: {
      ...envelope,
      error: { ...envelope.error, code: envelope.error.mcpCode, message: envelope.error.hint },
      meta: metaOf(tool, started)
    },
    isError: true
  };
}

/** 分页信息统一提升到 meta.total / meta.nextPage（契约 §7.2） */
function withMeta(tool: string, started: number, identity: Identity, outcome: ToolOutcome): JsonRecord {
  const meta = metaOf(tool, started, outcome.meta);
  if (identity.dataScope) meta.scope = identity.dataScope;
  const page = asRecord(outcome.data.page);
  if (typeof page.total === 'number') {
    meta.total = page.total;
    meta.nextPage = page.nextPage ?? null;
  }
  return meta;
}

/** 新契约工具：{ok, data, meta}；legacy 工具另行保持旧结构 */
function defineTool(
  tool: string,
  scope: string | null,
  handler: (args: JsonRecord, ctx: ToolContext) => Promise<ToolOutcome>
) {
  return async (args: JsonRecord): Promise<CallToolResult> => {
    const started = Date.now();
    try {
      const identity = await identityOf();
      if (scope) requireScope(scope, identity);
      const outcome = await handler(args, { identity });
      return {
        content: [{ type: 'text', text: outcome.text }],
        structuredContent: {
          ok: true,
          data: outcome.data,
          meta: withMeta(tool, started, identity, outcome)
        }
      };
    } catch (error) {
      return errorResult(error, tool, started);
    }
  };
}

/** 兼容旧工具：structuredContent 仍是 {ok:true, ...字段} */
function defineLegacyTool(
  tool: string,
  scope: string | null,
  handler: (args: JsonRecord, ctx: ToolContext) => Promise<ToolOutcome>
) {
  return async (args: JsonRecord): Promise<CallToolResult> => {
    const started = Date.now();
    try {
      const identity = await identityOf();
      // V2 关闭时保持旧的零配置可用（不强制 scope）
      if (scope && config.toolsV2) requireScope(scope, identity);
      const outcome = await handler(args, { identity });
      return {
        content: [{ type: 'text', text: outcome.text }],
        structuredContent: { ok: true, ...outcome.data, meta: withMeta(tool, started, identity, outcome) }
      };
    } catch (error) {
      return errorResult(error, tool, started);
    }
  };
}

const WRITE_BASE = {
  // 保持可选：缺失时由 writeRequest 统一返回稳定的 MCP_CONFIRMATION_REQUIRED，而不是 zod 报错
  confirm: z.boolean().optional().describe('写操作确认位，必须显式传 true'),
  idempotencyKey: z.string().min(8).max(128).optional().describe('幂等键（24h 内同键回放结果）；缺省自动生成')
};

/* ------------------------------ 写请求 ------------------------------ */

async function writeRequest(
  args: JsonRecord,
  options: {
    tool: string;
    scope: string;
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    path: string;
    body: JsonRecord;
    requireVersion?: boolean;
    expectedUpdatedAt?: string;
  }
): Promise<unknown> {
  const identity = await identityOf();
  requireScope(options.scope, identity);
  if (!config.writeEnabled) {
    throw new McpToolError('MCP_ACTION_FORBIDDEN', 'MCP 写工具未启用（PMS_MCP_WRITE=0）', 403, 'missing_permission');
  }
  if (identity.tokenKind !== 'pat') {
    throw new McpToolError(
      'MCP_ACTION_FORBIDDEN',
      '写工具只接受 pms_pat_ 每用户令牌；服务令牌仅可只读。',
      403,
      'missing_permission'
    );
  }
  if (args.confirm !== true) {
    throw new McpToolError('MCP_CONFIRMATION_REQUIRED', '写工具必须显式传 confirm=true', 400);
  }
  const idempotencyKey =
    typeof args.idempotencyKey === 'string' && args.idempotencyKey ? args.idempotencyKey : crypto.randomUUID();
  const payload: JsonRecord = { ...options.body };
  if (options.requireVersion) {
    if (!options.expectedUpdatedAt) {
      throw new McpToolError('MCP_VALIDATION_ERROR', 'update_* 必须提供 expectedUpdatedAt', 400);
    }
    payload.expectedUpdatedAt = options.expectedUpdatedAt;
  }
  return pms.send(options.method, options.path, payload, {
    tool: options.tool,
    confirmed: true,
    idempotencyKey,
    requireVersion: Boolean(options.requireVersion)
  });
}

/* ------------------------------ 任务聚合（legacy list_my_tasks） ------------------------------ */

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

function nameList(source: JsonRecord): string[] {
  return namesOf(source.assignees).length ? namesOf(source.assignees) : namesOf(source.assignee);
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

function humanTaskLine(task: TaskLite): string {
  const due = task.dueDate ? `，截止 ${task.dueDate}${task.overdue ? '（已逾期）' : ''}` : '';
  return `- #${task.taskId ?? '?'} ${task.title}｜${task.projectName ?? '未知项目'}｜${task.progress}%${due}`;
}

interface PageMeta {
  total: number;
  page: number;
  size: number;
  hasMore: boolean;
  nextPage: number | null;
}

/** 分页统一：入参 page 从 1 开始、size 默认 20；返回 meta.total / meta.nextPage。 */
function pageOf(total: number, size: number, page: number): PageMeta {
  const hasMore = page * size < total;
  return { total, page, size, hasMore, nextPage: hasMore ? page + 1 : null };
}

function pageArgs(args: JsonRecord): { size: number; page: number; offset: number } {
  const sizeRaw = Number(args.size ?? 20);
  const pageRaw = Number(args.page ?? 1);
  const size = Number.isFinite(sizeRaw) && sizeRaw > 0 ? Math.min(config.maxPageSize, Math.round(sizeRaw)) : 20;
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.round(pageRaw) : 1;
  return { size, page, offset: (page - 1) * size };
}

/* ------------------------------ 工具注册 ------------------------------ */

const server = new McpServer(
  { name: 'pms-mcp-server', version: '0.3.0' },
  {
    instructions:
      'PMS 项目管理系统工具集。身份由进程内的每用户 pms_pat_ 令牌绑定，工具参数不能指定操作人；' +
      '只读工具按令牌作用域与数据范围裁剪，写工具必须 confirm=true、expectedUpdatedAt 与 Idempotency-Key。' +
      '审批、发布、回滚、删除、系统配置与任意 SQL/HTTP 不开放。'
  }
);

const PAGING = {
  page: z.number().int().min(1).default(1).describe('页码（从 1 开始）'),
  size: z.number().int().min(1).max(50).default(20).describe('每页条数（最大 50）')
};

/* ---------- 1. get_my_workspace（兼容） ---------- */

server.registerTool(
  'get_my_workspace',
  {
    title: '读取我的工作台',
    description:
      '读取当前令牌身份、角色、数据范围、令牌作用域与「待我处理」摘要。写入前可用它确认权限与 scope。',
    inputSchema: {},
    annotations: { ...READ_ONLY, title: '读取我的工作台' }
  },
  defineLegacyTool('get_my_workspace', null, async (_args, ctx) => {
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
    const inbox = asRecord(inboxRaw);
    const todos = asArray(inbox.todos).filter(isRecord).map((todo) => pick(todo, ['key', 'label', 'count']));
    const data: JsonRecord = {
      actor,
      profile: asRecordOrNull(session.profile),
      workspace: asRecordOrNull(session.workspace)
        ? pick(asRecord(session.workspace), ['current', 'teams'])
        : null,
      scopes: ctx.identity.scopes,
      tokenKind: ctx.identity.tokenKind,
      inbox: {
        unread: inbox.unread,
        total: inbox.total,
        todos,
        groups: asArray(inbox.groups).filter(isRecord).map((group) => pick(group, ['key', 'label', 'count']))
      }
    };
    const actorName = asString(actor.name) ?? ctx.identity.name;
    const todoText = todos.map((todo) => `${asString(todo.label) ?? ''} ${String(todo.count ?? 0)}`).join('；');
    return {
      data,
      text: `当前用户：${actorName}（${asString(actor.roleLabel) ?? ctx.identity.roleLabel}，数据范围 ${
        asString(actor.dataScope) ?? ctx.identity.dataScope
      }）。令牌作用域：${ctx.identity.scopes.join('、') || '无'}。未读 ${asNumber(inbox.unread) ?? 0} 条。待办：${
        todoText || '无'
      }`
    };
  })
);

/* ---------- 2-3. 需求 ---------- */

if (config.toolsV2) server.registerTool(
  'list_requirements',
  {
    title: '查询需求列表',
    description: '按状态、关键字分页查询当前令牌可见的需求（只读）。',
    inputSchema: {
      status: z.string().max(30).optional().describe('需求状态，如 draft/reviewing/approved/all'),
      keyword: z.string().max(100).optional().describe('标题/编号关键字'),
      q: z.string().max(100).optional().describe('兼容旧参数：等同 keyword'),
      ...PAGING
    },
    annotations: { ...READ_ONLY, title: '查询需求列表' }
  },
  defineTool('list_requirements', 'requirements:read', async (args) => {
    const keyword = asString(args.keyword) ?? asString(args.q) ?? '';
    const raw = await pms.get(
      `/api/requirements${queryString({ status: asString(args.status) ?? 'all', q: keyword })}`,
      'list_requirements'
    );
    let items = listFrom(raw, ['requirements', 'items']);
    const { size, page, offset } = pageArgs(args);
    const total = items.length;
    items = items.slice(offset, offset + size);
    const mapped = items.map((item) =>
      pick(item, ['id', 'code', 'title', 'status', 'priority', 'category', 'proposer', 'expectedDate', 'projectId', 'createdAt', 'updatedAt'])
    );
    return {
      data: {
        items: mapped,
        page: pageOf(total, size, page),
        counts: asRecord(raw).counts ?? null
      },
      text: mapped.length
        ? `共 ${total} 条需求，返回 ${mapped.length} 条：\n${mapped
            .map((item) => `- #${item.id} ${item.code ?? ''} ${item.title ?? ''}（${item.status ?? ''}）`)
            .join('\n')}`
        : '没有符合条件的需求。'
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_requirement',
  {
    title: '读取需求详情',
    description: '读取需求正文、评审状态、关联项目与变更摘要（只读）。',
    inputSchema: {
      requirementId: z.number().int().positive().describe('需求 ID'),
      includeFullText: z.boolean().default(false).describe('返回完整长文本（最多 5000 字）')
    },
    annotations: { ...READ_ONLY, title: '读取需求详情' }
  },
  defineTool('get_requirement', 'requirements:read', async (args) => {
    const raw = asRecord(await pms.get(`/api/requirements/${Number(args.requirementId)}`, 'get_requirement'));
    const requirement = asRecord(raw.requirement ?? raw);
    const mapped = pick(requirement, [
      'id',
      'code',
      'title',
      'description',
      'category',
      'priority',
      'source',
      'proposer',
      'businessValue',
      'acceptanceCriteria',
      'status',
      'reviewer',
      'reviewNote',
      'reviewedAt',
      'projectId',
      'createdAt',
      'updatedAt'
    ]);
    const clipped = clipTextFields(mapped, ['description', 'businessValue', 'acceptanceCriteria', 'reviewNote'], args.includeFullText === true);
    return {
      data: {
        requirement: clipped.value,
        truncated: clipped.truncated,
        review: asRecordOrNull(raw.review),
        links: asRecordOrNull(raw.links)
      },
      text: `需求 ${asString(mapped.code) ?? `#${mapped.id}`}「${asString(mapped.title) ?? ''}」状态 ${asString(
        mapped.status
      ) ?? '未知'}。`
    };
  })
);

/* ---------- 4-7. 项目 ---------- */

if (config.toolsV2) server.registerTool(
  'list_projects',
  {
    title: '查询项目列表',
    description: '按状态与关键字分页查询当前令牌可见的项目（只读）。',
    inputSchema: {
      status: z.string().max(30).optional().describe('项目状态，如 in_progress/completed/all'),
      departmentId: z.number().int().positive().optional().describe('部门 ID（需在令牌数据范围内）'),
      keyword: z.string().max(100).optional().describe('项目名称/编号关键字'),
      q: z.string().max(100).optional().describe('兼容旧参数：等同 keyword'),
      ...PAGING
    },
    annotations: { ...READ_ONLY, title: '查询项目列表' }
  },
  defineTool('list_projects', 'projects:read', async (args) => {
    const keyword = asString(args.keyword) ?? asString(args.q) ?? '';
    const status = asString(args.status);
    const { size, page } = pageArgs(args);
    // 分页模式不接受 status=all（省略即全部），关键字/分页参数统一交给服务端
    const raw = await pms.get(
      `/api/projects${queryString({
        status: status && status !== 'all' ? status : undefined,
        q: keyword,
        departmentId: args.departmentId === undefined ? undefined : Number(args.departmentId),
        page,
        size
      })}`,
      'list_projects'
    );
    const items = listFrom(raw, ['projects', 'items']);
    const total = Number(asRecord(raw).total ?? items.length);
    const mapped = items.map((item) =>
      pick(item, ['id', 'code', 'name', 'status', 'subState', 'progress', 'owner', 'priority', 'startDate', 'endDate', 'departmentId', 'health', 'updatedAt'])
    );
    return {
      data: { items: mapped, page: pageOf(total, size, page) },
      text: mapped.length
        ? `共 ${total} 个项目，返回 ${mapped.length} 个：\n${mapped
            .map((item) => `- #${item.id} ${item.code ?? ''} ${item.name ?? ''}（${item.status ?? ''}，${item.progress ?? 0}%）`)
            .join('\n')}`
        : '没有符合条件的项目。'
    };
  })
);

server.registerTool(
  'get_project',
  {
    title: '读取项目详情摘要',
    description:
      '读取项目状态、健康度、进度、任务统计、锁定原因与审批中变更，只返回任务预览，避免整棵任务树进入上下文。',
    inputSchema: {
      projectId: z.number().int().positive().describe('项目 ID'),
      includeTaskPreview: z.boolean().default(true).describe('是否返回任务预览'),
      taskPreviewLimit: z.number().int().min(1).max(20).default(8).describe('任务预览条数')
    },
    annotations: { ...READ_ONLY, title: '读取项目详情摘要' }
  },
  defineLegacyTool('get_project', 'projects:read', async (args) => {
    const raw = asRecord(await pms.get(`/api/projects/${Number(args.projectId)}?full=1`, 'get_project'));
    const project = asRecord(raw.project);
    if (!isRecord(raw.project)) return { data: { project: null }, text: '未找到项目。' };
    const flattened: JsonRecord[] = [];
    flattenTaskTree(project.tasks, flattened);
    const today = todayLocal();
    const preview = flattened.map((task) => toTaskLite(task, project, today)).slice(0, Number(args.taskPreviewLimit) || 8);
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
      'isLocked',
      'structureLocked',
      'lockHint',
      'nextStatuses',
      'updatedAt'
    ]);
    const health = asRecord(project.health);
    summary.healthKey = asString(health.key);
    summary.healthLabel = asString(health.label);
    const pendingChanges = asArray(raw.changes)
      .filter(isRecord)
      .filter((change) => asString(change.status) === 'reviewing')
      .map((change) => pick(change, ['id', 'code', 'status', 'reason', 'applicant', 'createdAt']));
    const totalNodes = flattened.length;
    return {
      data: {
        project: summary,
        taskTree: { totalNodes, previewCount: args.includeTaskPreview === false ? 0 : preview.length, truncated: totalNodes > preview.length },
        taskPreview: args.includeTaskPreview === false ? [] : preview,
        startup: asRecordOrNull(raw.startup) ?? asRecordOrNull(project.startup),
        activeChange: asRecordOrNull(project.activeChange),
        pendingChanges
      },
      text:
        `${asString(summary.name) ?? '项目'}（${asString(summary.code) ?? ''}）状态 ${asString(summary.status) ?? '未知'}，` +
        `进度 ${String(summary.progress ?? 0)}%，健康度 ${asString(summary.healthLabel) ?? asString(summary.healthKey) ?? '未知'}。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_project_summary',
  {
    title: '读取项目概览',
    description: '读取项目概览页模型：项目头、健康/进度摘要、交付判定、下一步动作与能力开关（只读）。',
    inputSchema: { projectId: z.number().int().positive().describe('项目 ID') },
    annotations: { ...READ_ONLY, title: '读取项目概览' }
  },
  defineTool('get_project_summary', 'projects:read', async (args) => {
    const raw = asRecord(await pms.get(`/api/projects/${Number(args.projectId)}/overview`, 'get_project_summary'));
    const project = asRecord(raw.project);
    return {
      data: {
        project: pick(project, ['id', 'code', 'name', 'status', 'progress', 'owner', 'priority', 'startDate', 'endDate', 'updatedAt']),
        summary: raw.summary ?? null,
        verdict: raw.verdict ?? null,
        capabilities: raw.capabilities ?? null
      },
      text: `${asString(project.name) ?? '项目'}（${asString(project.code) ?? ''}）状态 ${asString(project.status) ?? '未知'}，进度 ${
        project.progress ?? 0
      }%。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_project_next_actions',
  {
    title: '读取项目下一步动作',
    description: '返回项目概览里的 nextActions（含准入条件与链接），用于判断当前可以推进的动作（只读）。',
    inputSchema: { projectId: z.number().int().positive().describe('项目 ID') },
    annotations: { ...READ_ONLY, title: '读取项目下一步动作' }
  },
  defineTool('get_project_next_actions', 'projects:read', async (args) => {
    const raw = asRecord(await pms.get(`/api/projects/${Number(args.projectId)}/overview`, 'get_project_next_actions'));
    const actions = asArray(raw.nextActions).filter(isRecord);
    return {
      data: { nextActions: actions, capabilities: raw.capabilities ?? null },
      text: actions.length
        ? `下一步动作 ${actions.length} 项：\n${actions
            .map((item) => `- ${asString(item.label) ?? asString(item.title) ?? asString(item.key) ?? ''}`)
            .join('\n')}`
        : '当前没有可执行的下一步动作。'
    };
  })
);

/* ---------- 8-9. 任务 ---------- */

server.registerTool(
  'list_my_tasks',
  {
    title: '查询我的任务',
    description:
      '按当前用户聚合可见项目里的叶子任务，默认只返回未完成项，可按项目、逾期过滤。',
    inputSchema: {
      projectId: z.number().int().positive().optional().describe('只查某个项目下的任务'),
      includeCompleted: z.boolean().default(false).describe('是否包含已完成（100%）任务'),
      overdueOnly: z.boolean().default(false).describe('仅返回已逾期且未完成的任务'),
      ...PAGING
    },
    annotations: { ...READ_ONLY, title: '查询我的任务' }
  },
  defineLegacyTool('list_my_tasks', 'tasks:read', async (args, ctx) => {
    // P4 后统一走工作项口径：叶子任务、未完成、无待验收由服务端适配器保证。
    const raw = asRecord(
      await pms.get(
        `/api/work-items${queryString({ state: 'active', source: 'task', page: 1, size: 200 })}`,
        'list_my_tasks'
      )
    );
    const today = todayLocal();
    let tasks: TaskLite[] = listFrom(raw, ['items'])
      .filter((item) => asString(item.source) === 'task')
      .map((item) => {
        const meta = asRecord(item.meta);
        const project = asRecord(item.project);
        const subtitle = asString(item.subtitle) ?? '';
        const progressMatch = /进度\s*(\d+)%/.exec(subtitle);
        const progress = progressMatch ? Math.min(100, Math.max(0, Number(progressMatch[1]))) : 0;
        const dueDate = asString(item.dueAt);
        const priority = (asString(item.priority) ?? '').toUpperCase() || null;
        return {
          taskId: asNumber(meta.taskId) ?? asNumber(item.sourceId),
          projectId: asNumber(meta.projectId) ?? asNumber(project.id),
          projectCode: asString(project.code),
          projectName: asString(project.name),
          title: asString(item.title) ?? '(未命名任务)',
          status: progress >= 100 ? 'done' : progress > 0 ? 'in_progress' : 'todo',
          progress,
          assignees: asString(item.owner) ? [asString(item.owner) as string] : [ctx.identity.name],
          startDate: null,
          dueDate,
          priority,
          blocked: Boolean(item.blocked),
          blocker: null,
          overdue: Number(item.overdueDays ?? 0) > 0 || Boolean(dueDate && dueDate < today),
          parentId: null,
          isLeaf: true
        } satisfies TaskLite;
      });
    if (args.projectId !== undefined) {
      tasks = tasks.filter((task) => task.projectId === Number(args.projectId));
    }
    if (args.includeCompleted !== true) tasks = tasks.filter((task) => task.status !== 'done');
    if (args.overdueOnly === true) tasks = tasks.filter((task) => task.overdue);
    tasks.sort((left, right) => {
      const leftDue = left.dueDate ?? '9999-12-31';
      const rightDue = right.dueDate ?? '9999-12-31';
      return leftDue.localeCompare(rightDue) || priorityRank(left.priority) - priorityRank(right.priority);
    });
    const { size, page, offset } = pageArgs(args);
    const total = tasks.length;
    const items = tasks.slice(offset, offset + size);
    const counts = asRecord(raw.counts);
    return {
      data: {
        items,
        page: pageOf(total, size, page),
        source: {
          strategy: 'work-items',
          activeCount: Number(raw.total ?? listFrom(raw, ['items']).length),
          bySource: counts.bySource ?? null
        }
      },
      text: items.length ? `共 ${total} 个任务，返回 ${items.length} 个：\n${items.map(humanTaskLine).join('\n')}` : '当前没有符合条件的任务。'
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_task',
  {
    title: '读取任务详情',
    description: '读取任务字段、剩余工作、责任人、阻塞与所属项目摘要（只读）。',
    inputSchema: {
      taskId: z.number().int().positive().describe('任务 ID'),
      includeFullText: z.boolean().default(false).describe('返回完整长文本（最多 5000 字）')
    },
    annotations: { ...READ_ONLY, title: '读取任务详情' }
  },
  defineTool('get_task', 'tasks:read', async (args) => {
    const raw = asRecord(await pms.get(`/api/tasks/${Number(args.taskId)}`, 'get_task'));
    const task = asRecord(raw.task);
    const mapped = pick(task, [
      'id',
      'projectId',
      'title',
      'description',
      'status',
      'progress',
      'remainingHours',
      'estimateDays',
      'bacHours',
      'assignee',
      'assignees',
      'priority',
      'startDate',
      'dueDate',
      'blocked',
      'blocker',
      'acceptanceStatus',
      'parentId',
      'updatedAt'
    ]);
    const clipped = clipTextFields(mapped, ['description', 'blocker'], args.includeFullText === true);
    return {
      data: {
        task: clipped.value,
        truncated: clipped.truncated,
        project: asRecordOrNull(raw.project),
        milestones: asArray(raw.milestones).filter(isRecord).map((item) =>
          pick(item, ['id', 'name', 'status', 'dueDate', 'progress', 'derivedTaskId', 'nextAction'])
        ),
        acceptance: asRecordOrNull(raw.acceptance),
        recentDailyReports: asArray(raw.recentDailyReports)
          .filter(isRecord)
          .map((item) => pick(item, ['id', 'reportId', 'reportDate', 'author', 'progressAfter', 'note', 'blocker', 'completed', 'createdAt']))
      },
      text: `任务 #${task.id ?? args.taskId}「${asString(task.title) ?? ''}」进度 ${task.progress ?? 0}%，剩余 ${
        task.remainingHours ?? '-'
      } 小时。`
    };
  })
);
/* ---------- 10-11. Issue ---------- */

if (config.toolsV2) server.registerTool(
  'list_issues',
  {
    title: '查询 Issue 列表',
    description: '按状态、严重度、项目分页查询当前令牌可见的 Issue（只读）。',
    inputSchema: {
      status: z.string().max(30).optional().describe('状态：open/in_progress/resolved/verified/closed/reopened/active/pendingVerify'),
      severity: z.enum(['P0', 'P1', 'P2', 'P3']).optional().describe('严重度'),
      projectId: z.number().int().positive().optional().describe('项目 ID'),
      overdue: z.boolean().optional().describe('仅返回已逾期 Issue'),
      ...PAGING
    },
    annotations: { ...READ_ONLY, title: '查询 Issue 列表' }
  },
  defineTool('list_issues', 'issues:read', async (args) => {
    const raw = asRecord(
      await pms.get(
        `/api/issues${queryString({
          status: asString(args.status) ?? 'all',
          projectId: args.projectId === undefined ? undefined : Number(args.projectId),
          overdue: args.overdue === true ? 1 : undefined
        })}`,
        'list_issues'
      )
    );
    let items = listFrom(raw, ['issues', 'items']);
    if (args.severity) items = items.filter((item) => asString(item.severity) === args.severity);
    if (args.overdue === true) items = items.filter((item) => item.isOverdue === true || item.overdue === true);
    const { size, page, offset } = pageArgs(args);
    const total = items.length;
    items = items.slice(offset, offset + size);
    const mapped = items.map((item) =>
      pick(item, ['id', 'code', 'title', 'type', 'severity', 'status', 'owner', 'reporter', 'verifier', 'dueDate', 'slaStatus', 'isOverdue', 'projectId', 'evidenceCount', 'updatedAt'])
    );
    return {
      data: { items: mapped, page: pageOf(total, size, page), counts: raw.counts ?? null },
      text: mapped.length
        ? `共 ${total} 个 Issue，返回 ${mapped.length} 个：\n${mapped
            .map((item) => `- ${item.code ?? ''} ${item.title ?? ''}（${item.severity ?? ''}/${item.status ?? ''}）`)
            .join('\n')}`
        : '没有符合条件的 Issue。'
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_issue',
  {
    title: '读取 Issue 详情',
    description: '读取 Issue 字段、SLA、验证人、证据列表、可执行动作与链路（只读）。',
    inputSchema: {
      issueId: z.number().int().positive().describe('Issue ID'),
      includeFullText: z.boolean().default(false).describe('返回完整长文本（最多 5000 字）')
    },
    annotations: { ...READ_ONLY, title: '读取 Issue 详情' }
  },
  defineTool('get_issue', 'issues:read', async (args) => {
    const raw = asRecord(await pms.get(`/api/issues/${Number(args.issueId)}`, 'get_issue'));
    const issue = asRecord(raw.issue);
    const mapped = pick(issue, [
      'id',
      'code',
      'title',
      'description',
      'type',
      'severity',
      'status',
      'owner',
      'reporter',
      'verifier',
      'dueDate',
      'resolution',
      'slaStatus',
      'slaLabel',
      'isOverdue',
      'responseDueAt',
      'resolveDueAt',
      'evidenceCount',
      'reopenCount',
      'projectId',
      'requirementId',
      'taskId',
      'softwareVersionId',
      'createdAt',
      'updatedAt'
    ]);
    const clipped = clipTextFields(mapped, ['description', 'resolution'], args.includeFullText === true);
    return {
      data: {
        issue: clipped.value,
        truncated: clipped.truncated,
        sla: raw.sla ?? null,
        actions: raw.actions ?? [],
        events: asArray(raw.events)
          .filter(isRecord)
          .map((item) => pick(item, ['id', 'action', 'actor', 'field', 'fromValue', 'toValue', 'detail', 'createdAt'])),
        evidences: asArray(raw.evidences).filter(isRecord).map((item) => pick(item, ['id', 'kind', 'fileName', 'sizeBytes', 'uploadedBy', 'createdAt'])),
        links: asRecordOrNull(raw.links)
      },
      text: `Issue ${asString(issue.code) ?? ''}「${asString(issue.title) ?? ''}」状态 ${asString(issue.status) ?? '未知'}，严重度 ${
        asString(issue.severity) ?? ''
      }，验证人 ${asString(issue.verifier) ?? '未指定'}。`
    };
  })
);

/* ---------- 12-13. 上位机版本 ---------- */

if (config.toolsV2) server.registerTool(
  'list_software_versions',
  {
    title: '查询上位机版本',
    description: '按上位机或项目分页查询版本台账（只读）；不传 softwareId 时会扫描可见上位机并标注 degraded。',
    inputSchema: {
      softwareId: z.number().int().positive().optional().describe('上位机 ID'),
      projectId: z.number().int().positive().optional().describe('仅返回该项目交付产生的版本'),
      status: z.string().max(30).optional().describe('版本状态过滤，如 draft/reviewing/released/archived'),
      ...PAGING
    },
    annotations: { ...READ_ONLY, title: '查询上位机版本' }
  },
  defineTool('list_software_versions', 'versions:read', async (args) => {
    const versions: JsonRecord[] = [];
    let degraded = false;
    if (args.softwareId !== undefined) {
      const raw = asRecord(await pms.get(`/api/software/${Number(args.softwareId)}`, 'list_software_versions'));
      const software = asRecord(raw.software);
      for (const version of asArray(software.versions)) {
        if (isRecord(version)) versions.push({ ...version, softwareId: software.id, softwareName: software.name });
      }
    } else {
      const list = asRecord(await pms.get('/api/software', 'list_software_versions'));
      const softwareList = listFrom(list, ['software', 'items']).slice(0, 20);
      degraded = listFrom(list, ['software', 'items']).length > softwareList.length;
      for (const software of softwareList) {
        const id = asNumber(software.id);
        if (!id) continue;
        try {
          const detail = asRecord(await pms.get(`/api/software/${id}`, 'list_software_versions'));
          const item = asRecord(detail.software);
          for (const version of asArray(item.versions)) {
            if (isRecord(version)) versions.push({ ...version, softwareId: id, softwareName: item.name ?? software.name });
          }
        } catch {
          degraded = true;
        }
      }
    }
    let filtered = versions;
    if (args.projectId !== undefined) {
      filtered = filtered.filter((version) => asNumber(version.projectId) === Number(args.projectId));
    }
    if (args.status) {
      filtered = filtered.filter((version) => asString(version.status) === asString(args.status));
    }
    const { size, page, offset } = pageArgs(args);
    const total = filtered.length;
    const items = filtered.slice(offset, offset + size).map((item) =>
      pick(item, ['id', 'softwareId', 'softwareName', 'version', 'status', 'reviewStatus', 'projectId', 'notes', 'releasedAt', 'createdAt', 'updatedAt'])
    );
    return {
      data: { items, page: pageOf(total, size, page), degraded },
      text: items.length
        ? `共 ${total} 个版本，返回 ${items.length} 个：\n${items
            .map((item) => `- ${item.softwareName ?? ''} ${item.version ?? ''}（${item.status ?? ''}）`)
            .join('\n')}`
        : '没有符合条件的版本。'
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_software_version',
  {
    title: '读取上位机版本详情',
    description: '读取指定上位机版本的字段、评审状态与制品摘要（只读）。',
    inputSchema: {
      softwareId: z.number().int().positive().optional().describe('上位机 ID；缺省时按 versionId/version 在可见上位机中查找'),
      versionId: z.number().int().positive().optional().describe('版本 ID'),
      version: z.string().max(60).optional().describe('版本号（与 versionId 二选一）')
    },
    annotations: { ...READ_ONLY, title: '读取上位机版本详情' }
  },
  defineTool('get_software_version', 'versions:read', async (args) => {
    if (args.versionId === undefined && !args.version) {
      throw new McpToolError('MCP_VALIDATION_ERROR', '请提供 versionId 或 version', 400);
    }
    const matches = (item: JsonRecord): boolean =>
      (args.versionId !== undefined && asNumber(item.id) === Number(args.versionId)) ||
      (args.version !== undefined && asString(item.version) === args.version);
    let software: JsonRecord = {};
    let version: JsonRecord | undefined;
    if (args.softwareId !== undefined) {
      const raw = asRecord(await pms.get(`/api/software/${Number(args.softwareId)}`, 'get_software_version'));
      software = asRecord(raw.software);
      version = asArray(software.versions).filter(isRecord).find(matches);
    } else {
      // 契约：softwareId 可选；未给时在可见上位机内定位版本
      const list = asRecord(await pms.get('/api/software', 'get_software_version'));
      for (const item of listFrom(list, ['software', 'items'])) {
        const softwareId = asNumber(item.id);
        if (!softwareId) continue;
        const detail = asRecord(await pms.get(`/api/software/${softwareId}`, 'get_software_version'));
        const candidate = asRecord(detail.software);
        const hit = asArray(candidate.versions).filter(isRecord).find(matches);
        if (hit) {
          software = candidate;
          version = hit;
          break;
        }
      }
    }
    if (!version) throw new McpToolError('MCP_NOT_FOUND', '版本不存在或不可见', 404, 'not_found_or_no_access');
    return {
      data: {
        version: {
          ...pick(version, ['id', 'version', 'status', 'reviewStatus', 'notes', 'projectId', 'releasedAt', 'createdAt', 'updatedAt']),
          artifacts: version.artifacts ?? null
        },
        software: pick(software, ['id', 'code', 'name', 'category', 'status', 'owner'])
      },
      text: `${asString(software.name) ?? ''} ${asString(version.version) ?? ''} 状态 ${asString(version.status) ?? '未知'}。`
    };
  })
);

/* ---------- 14-15. 升级发布 ---------- */

if (config.toolsV2) server.registerTool(
  'list_upgrade_releases',
  {
    title: '查询升级发布单',
    description: '按上位机、状态分页查询升级发布单与通道指针（只读）。',
    inputSchema: {
      softwareId: z.number().int().positive().optional().describe('上位机 ID'),
      channel: z.enum(['stable', 'beta', 'canary']).optional().describe('发布通道'),
      status: z.string().max(30).optional().describe('发布状态，如 draft/running/completed/withdrawn'),
      ...PAGING
    },
    annotations: { ...READ_ONLY, title: '查询升级发布单' }
  },
  defineTool('list_upgrade_releases', 'versions:read', async (args) => {
    const { size, page, offset } = pageArgs(args);
    let raw: JsonRecord;
    try {
      raw = asRecord(
        await pms.get(
          `/api/upgrade/releases${queryString({
            softwareId: args.softwareId === undefined ? undefined : Number(args.softwareId),
            channel: asString(args.channel) ?? undefined,
            status: asString(args.status) ?? undefined
          })}`,
          'list_upgrade_releases'
        )
      );
    } catch (error) {
      // 契约 D12：P5 未启用时返回空列表 + featureDisabled，不伪造数据也不报 500
      if (error instanceof PmsHttpError && asString(asRecord(error.payload).code) === 'RELEASE_DISABLED') {
        return {
          data: { items: [], page: pageOf(0, size, page), featureDisabled: true },
          text: '升级发布功能未启用（RELEASE_DISABLED）。'
        };
      }
      throw error;
    }
    let items = listFrom(raw, ['releases', 'items']);
    if (args.status) items = items.filter((item) => asString(item.status) === args.status);
    const total = items.length;
    items = items.slice(offset, offset + size);
    const mapped = items.map((item) =>
      pick(item, ['id', 'softwareId', 'softwareName', 'version', 'status', 'channel', 'rolloutPercent', 'plannedAt', 'submittedAt', 'completedAt', 'createdAt'])
    );
    return {
      data: { items: mapped, page: pageOf(total, size, page), channels: raw.channels ?? null },
      text: mapped.length
        ? `共 ${total} 个发布单，返回 ${mapped.length} 个：\n${mapped
            .map((item) => `- #${item.id} ${item.softwareName ?? ''} ${item.version ?? ''}（${item.status ?? ''}）`)
            .join('\n')}`
        : '没有符合条件的发布单。'
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_upgrade_release',
  {
    title: '读取升级发布单详情',
    description: '读取发布单状态、灰度、审批实例、制品与设备覆盖摘要（只读）。',
    inputSchema: { releaseId: z.number().int().positive().describe('发布单 ID') },
    annotations: { ...READ_ONLY, title: '读取升级发布单详情' }
  },
  defineTool('get_upgrade_release', 'versions:read', async (args) => {
    const raw = asRecord(await pms.get(`/api/upgrade/releases/${Number(args.releaseId)}`, 'get_upgrade_release'));
    const release = asRecord(raw.release);
    return {
      data: {
        release: pick(release, ['id', 'softwareId', 'softwareName', 'version', 'status', 'channel', 'rolloutPercent', 'plannedAt', 'submittedAt', 'completedAt', 'updatedAt']),
        approval: raw.approval ?? null,
        artifact: raw.artifact ?? null,
        coverage: raw.coverage ?? null
      },
      text: `发布单 #${release.id ?? args.releaseId} ${asString(release.softwareName) ?? ''} ${asString(release.version) ?? ''} 状态 ${
        asString(release.status) ?? '未知'
      }。`
    };
  })
);

/* ---------- 16. 链路 ---------- */

if (config.toolsV2) server.registerTool(
  'get_entity_links',
  {
    title: '读取实体链路',
    description: '读取需求/项目/问题/版本等实体之间的关联链路，用于从任一实体下钻（只读）。',
    inputSchema: {
      type: z.enum(['requirement', 'project', 'issue', 'software', 'software_version', 'task']).optional().describe('实体类型'),
      id: z.number().int().positive().optional().describe('实体 ID'),
      entityType: z
        .enum(['requirement', 'project', 'issue', 'software', 'software_version', 'task'])
        .optional()
        .describe('兼容旧参数：等同 type'),
      entityId: z.number().int().positive().optional().describe('兼容旧参数：等同 id'),
      depth: z.number().int().min(1).max(2).default(1).describe('展开深度：1 直接关联，2 两跳'),
      types: z.string().max(200).optional().describe('只返回指定类型，逗号分隔'),
      ...PAGING
    },
    annotations: { ...READ_ONLY, title: '读取实体链路' }
  },
  defineTool('get_entity_links', 'links:read', async (args) => {
    const type = asString(args.type) ?? asString(args.entityType) ?? '';
    const id = args.id !== undefined ? Number(args.id) : args.entityId !== undefined ? Number(args.entityId) : null;
    if (!type || !id) {
      throw new McpToolError('MCP_VALIDATION_ERROR', '请提供 type 与 id（兼容 entityType/entityId）', 400);
    }
    const { size, page } = pageArgs(args);
    const raw = asRecord(
      await pms.get(
        `/api/entities/${type}/${id}/links${queryString({
          depth: asNumber(args.depth) ?? 1,
          types: asString(args.types) ?? '',
          page,
          size
        })}`,
        'get_entity_links'
      )
    );
    const links = asArray(raw.links).filter(isRecord);
    const nodes = asArray(raw.nodes).filter(isRecord);
    return {
      data: {
        root: asRecordOrNull(raw.root),
        links,
        nodes,
        edges: asArray(raw.edges).filter(isRecord),
        groups: asArray(raw.groups).filter(isRecord),
        total: raw.total ?? null,
        truncated: raw.truncated === true
      },
      text: links.length || nodes.length
        ? `关联链路 ${links.length || nodes.length} 条：\n${(links.length ? links : nodes)
            .map((item) => `- ${asString(item.type) ?? asString(item.entityType) ?? ''} #${item.id ?? item.entityId ?? ''}`)
            .join('\n')}`
        : '该实体暂无关联链路。'
    };
  })
);

/* ---------- 17. 部门看板 ---------- */

if (config.toolsV2) server.registerTool(
  'get_department_board',
  {
    title: '读取部门看板',
    description: '读取部门项目看板与问题构成（活跃/待验证/已验证/逾期）；仅令牌数据范围覆盖的部门可见（只读）。',
    inputSchema: {
      departmentId: z.number().int().positive().optional().describe('部门 ID；缺省取当前用户可见的第一个部门'),
      includeSub: z.boolean().default(true).describe('是否包含下级部门'),
      metricsOnly: z.boolean().default(false).describe('只返回指标，省略项目泳道')
    },
    annotations: { ...READ_ONLY, title: '读取部门看板' }
  },
  defineTool('get_department_board', 'board:read', async (args) => {
    let departmentId = args.departmentId === undefined ? null : Number(args.departmentId);
    if (!departmentId) {
      const raw = asRecord(await pms.get('/api/departments', 'get_department_board'));
      const departments = asArray(raw.departments ?? raw.items).filter(isRecord);
      const first = departments[0];
      departmentId = asNumber(first?.id);
    }
    if (!departmentId) throw new McpToolError('MCP_NOT_FOUND', '没有可见的部门', 404, 'not_found_or_no_access');
    const raw = asRecord(
      await pms.get(
        `/api/board/departments/${departmentId}${queryString({ includeSub: args.includeSub === false ? '0' : '1' })}`,
        'get_department_board'
      )
    );
    const projects = asArray(raw.projects).filter(isRecord).map((item) =>
      pick(item, ['id', 'code', 'name', 'status', 'progress', 'health', 'issue'])
    );
    return {
      data: {
        departmentId,
        metrics: raw.metrics ?? null,
        projects: args.metricsOnly === true ? [] : projects
      },
      text: `部门 #${departmentId} 看板：项目 ${projects.length} 个${args.metricsOnly === true ? '（仅指标）' : ''}。`
    };
  })
);

/* ---------- 18-19. 周报 ---------- */

if (config.toolsV2) server.registerTool(
  'list_weekly_reports',
  {
    title: '查询项目周报',
    description: '按项目与周期分页查询周报/双周报状态（只读）。',
    inputSchema: {
      projectId: z.number().int().positive().optional().describe('项目 ID'),
      periodKey: z.string().max(40).optional().describe('周期键，如 2026-W50'),
      status: z.string().max(30).optional().describe('周报状态，如 draft/pending/confirmed/published'),
      ...PAGING
    },
    annotations: { ...READ_ONLY, title: '查询项目周报' }
  },
  defineTool('list_weekly_reports', 'weekly:read', async (args) => {
    const raw = asRecord(
      await pms.get(
        `/api/weekly-reports${queryString({
          projectId: args.projectId === undefined ? undefined : Number(args.projectId),
          periodKey: asString(args.periodKey) ?? undefined,
          status: asString(args.status) ?? undefined
        })}`,
        'list_weekly_reports'
      )
    );
    let items = listFrom(raw, ['reports', 'items', 'weeklyReports']);
    const { size, page, offset } = pageArgs(args);
    const total = items.length;
    items = items.slice(offset, offset + size);
    const mapped = items.map(
      (item): JsonRecord => ({
        ...pick(item, [
          'id',
          'projectId',
          'projectName',
          'periodKey',
          'periodStart',
          'periodEnd',
          'status',
          'confirmedAt',
          'publishedAt',
          'updatedAt'
        ]),
        confirmProgress: item.confirmProgress ?? null,
        objections: Number(item.objections ?? 0),
        overdue: Boolean(item.overdue)
      })
    );
    return {
      data: { items: mapped, page: pageOf(total, size, page) },
      text: mapped.length
        ? `共 ${total} 份周报，返回 ${mapped.length} 份：\n${mapped
            .map((item) => `- #${item.id} ${item.projectName ?? ''} ${item.periodStart ?? ''}~${item.periodEnd ?? ''}（${item.status ?? ''}）`)
            .join('\n')}`
        : '没有符合条件的周报。'
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_weekly_report',
  {
    title: '读取周报详情',
    description: '读取周报分节内容、确认状态与异议（只读）。',
    inputSchema: {
      reportId: z.number().int().positive().describe('周报 ID'),
      revision: z.number().int().min(1).optional().describe('周报修订版本号'),
      includeFullText: z.boolean().default(false).describe('返回完整长文本（最多 5000 字）')
    },
    annotations: { ...READ_ONLY, title: '读取周报详情' }
  },
  defineTool('get_weekly_report', 'weekly:read', async (args) => {
    const raw = asRecord(
      await pms.get(
        `/api/weekly-reports/${Number(args.reportId)}${queryString({ revision: asNumber(args.revision) ?? undefined })}`,
        'get_weekly_report'
      )
    );
    const report = asRecord(raw.report ?? raw);
    const mapped = pick(report, ['id', 'projectId', 'periodKey', 'periodStart', 'periodEnd', 'revision', 'status', 'narrative', 'confirmedAt', 'publishedAt', 'updatedAt']);
    const clipped = clipTextFields(mapped, ['narrative'], args.includeFullText === true);
    return {
      data: {
        report: clipped.value,
        truncated: clipped.truncated,
        sections: raw.sections ?? null,
        objections: raw.objections ?? null,
        confirmations: raw.confirmations ?? null
      },
      text: `周报 #${report.id ?? args.reportId} 状态 ${asString(report.status) ?? '未知'}。`
    };
  })
);

/* ---------- 20-26. 写工具 ---------- */

if (config.toolsV2) server.registerTool(
  'create_requirement_draft',
  {
    title: '创建需求草稿',
    description: '以当前用户为提出人创建需求草稿（不提交评审）。需 confirm=true 与 Idempotency-Key。',
    inputSchema: {
      title: z.string().min(2).max(120).describe('需求标题'),
      description: z.string().max(4000).default('').describe('需求描述'),
      category: z.string().max(30).optional().describe('需求类别'),
      priority: z.enum(['P0', 'P1', 'P2', 'P3']).default('P2').describe('优先级'),
      expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('期望完成日期 YYYY-MM-DD'),
      projectId: z.number().int().positive().optional().describe('关联项目 ID（需可见）'),
      businessValue: z.string().max(2000).optional().describe('业务价值'),
      acceptanceCriteria: z.string().max(2000).optional().describe('验收标准'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '创建需求草稿' }
  },
  defineTool('create_requirement_draft', 'requirements:write', async (args) => {
    // draft:true 只暂存草稿，不发起评审（服务端据此跳过评审链与完整性校验）
    const body: JsonRecord = {
      title: args.title,
      description: args.description ?? '',
      priority: args.priority,
      draft: true
    };
    for (const key of ['category', 'expectedDate', 'projectId', 'businessValue', 'acceptanceCriteria']) {
      if (args[key] !== undefined) body[key] = args[key];
    }
    const raw = asRecord(
      await writeRequest(args, { tool: 'create_requirement_draft', scope: 'requirements:write', method: 'POST', path: '/api/requirements', body })
    );
    const requirement = asRecord(raw.requirement);
    return {
      data: { requirement: pick(requirement, ['id', 'code', 'title', 'status', 'priority', 'proposer', 'createdAt', 'updatedAt']) },
      text: `已创建需求草稿 ${asString(requirement.code) ?? ''}「${asString(requirement.title) ?? args.title}」。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'update_requirement_draft',
  {
    title: '更新需求草稿',
    description: '仅更新 draft 状态的需求正文；需 confirm=true、expectedUpdatedAt 与 Idempotency-Key。',
    inputSchema: {
      requirementId: z.number().int().positive().describe('需求 ID'),
      title: z.string().min(2).max(120).optional().describe('标题'),
      description: z.string().max(4000).optional().describe('描述'),
      category: z.string().max(30).optional().describe('类别'),
      priority: z.enum(['P0', 'P1', 'P2', 'P3']).optional().describe('优先级'),
      expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('期望完成日期 YYYY-MM-DD'),
      projectId: z.number().int().positive().optional().describe('关联项目 ID'),
      businessValue: z.string().max(2000).optional().describe('业务价值'),
      acceptanceCriteria: z.string().max(2000).optional().describe('验收标准'),
      fields: z
        .object({
          title: z.string().min(2).max(120).optional(),
          description: z.string().max(4000).optional(),
          category: z.string().max(30).optional(),
          priority: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
          expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          projectId: z.number().int().positive().optional(),
          businessValue: z.string().max(2000).optional(),
          acceptanceCriteria: z.string().max(2000).optional()
        })
        .optional()
        .describe('契约参数：待更新字段对象（与扁平参数等价，同时传时以 fields 为准）'),
      expectedUpdatedAt: z
        .string()
        .min(10)
        .optional()
        .describe('读取到的 updatedAt（乐观锁，必填；缺失返回 MCP_VALIDATION_ERROR）'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '更新需求草稿' }
  },
  defineTool('update_requirement_draft', 'requirements:write', async (args) => {
    const current = asRecord(
      await pms.get(`/api/requirements/${Number(args.requirementId)}`, 'update_requirement_draft')
    );
    const requirement = asRecord(current.requirement ?? current);
    if (asString(requirement.status) !== 'draft') {
      throw new McpToolError('MCP_CONFLICT', '只能更新草稿状态的需求；已提交评审的需求请走变更流程', 409, 'conflict');
    }
    const fields: JsonRecord = { ...asRecord(args.fields) };
    for (const key of ['title', 'description', 'category', 'priority', 'businessValue', 'acceptanceCriteria', 'expectedDate', 'projectId']) {
      if (args[key] !== undefined && fields[key] === undefined) fields[key] = args[key];
    }
    const changed = ['title', 'description', 'category', 'priority', 'businessValue', 'acceptanceCriteria', 'expectedDate', 'projectId'].filter(
      (key) => fields[key] !== undefined
    );
    if (!changed.length) throw new McpToolError('MCP_VALIDATION_ERROR', '至少提供一个待更新字段', 400);
    // PATCH /api/requirements/:id 要求提交完整字段，这里以当前草稿为底再覆盖改动项
    const body: JsonRecord = {
      title: asString(requirement.title) ?? '',
      description: asString(requirement.description) ?? '',
      category: asString(requirement.category) ?? '',
      priority: asString(requirement.priority) ?? 'P2',
      businessValue: asString(requirement.businessValue) ?? '',
      acceptanceCriteria: asString(requirement.acceptanceCriteria) ?? ''
    };
    if (asString(requirement.expectedDate)) body.expectedDate = asString(requirement.expectedDate);
    for (const key of changed) body[key] = fields[key];
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'update_requirement_draft',
        scope: 'requirements:write',
        method: 'PATCH',
        path: `/api/requirements/${Number(args.requirementId)}`,
        body,
        requireVersion: true,
        expectedUpdatedAt: asString(args.expectedUpdatedAt) ?? ''
      })
    );
    const updated = asRecord(raw.requirement ?? raw);
    return {
      data: { requirement: pick(updated, ['id', 'code', 'title', 'status', 'updatedAt']), expectedUpdatedAt: updated.updatedAt ?? null },
      text: `需求草稿 ${asString(updated.code) ?? `#${args.requirementId}`} 已更新。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'update_task_progress',
  {
    title: '更新任务进度',
    description:
      '写任务剩余工作与状态（待开始/进行中/阻塞），复用服务端进度重算；不能写 0 剩余或完成态。需 confirm=true、expectedUpdatedAt 与 Idempotency-Key。',
    inputSchema: {
      taskId: z.number().int().positive().describe('任务 ID'),
      remainingHours: z.number().min(0).max(10000).optional().describe('剩余工作小时，必须 > 0（0 会被拒绝）'),
      status: z.enum(['todo', 'in_progress', 'blocked']).optional().describe('任务状态（仅待开始/进行中/阻塞；完成需走验收）'),
      note: z.string().max(200).optional().describe('备注/阻塞原因'),
      expectedUpdatedAt: z
        .string()
        .min(10)
        .optional()
        .describe('读取到的 updatedAt（乐观锁，必填；缺失返回 MCP_VALIDATION_ERROR）'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '更新任务进度' }
  },
  defineTool('update_task_progress', 'tasks:write', async (args) => {
    if (args.status === 'done') {
      throw new McpToolError('MCP_ACTION_FORBIDDEN', 'MCP 不能把任务写为完成，请走完成申请与验收', 400, 'action_forbidden');
    }
    if (args.remainingHours !== undefined && Number(args.remainingHours) <= 0) {
      throw new McpToolError('MCP_ACTION_FORBIDDEN', 'MCP 不能把任务写为 0 剩余，请走完成申请与验收', 400, 'action_forbidden');
    }
    const current = asRecord(await pms.get(`/api/tasks/${Number(args.taskId)}`, 'update_task_progress'));
    const task = asRecord(current.task);
    const acceptance = asRecord(current.acceptance);
    if (asString(task.acceptanceStatus) === 'pending' || asString(acceptance.result) === 'pending') {
      throw new McpToolError(
        'MCP_CONFLICT',
        '任务存在待处理验收，验收完成前不能更新进度',
        409,
        'conflict',
        'TASK_ACCEPTANCE_PENDING'
      );
    }
    const body: JsonRecord = {};
    if (args.remainingHours !== undefined) body.remainingHours = args.remainingHours;
    if (args.status !== undefined) body.status = args.status;
    if (args.note !== undefined) body.note = args.note;
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'update_task_progress',
        scope: 'tasks:write',
        method: 'PATCH',
        path: `/api/tasks/${Number(args.taskId)}/progress`,
        body,
        requireVersion: true,
        expectedUpdatedAt: asString(args.expectedUpdatedAt) ?? ''
      })
    );
    const updated = asRecord(raw.task);
    return {
      data: { task: pick(updated, ['id', 'title', 'status', 'progress', 'remainingHours', 'blocked', 'updatedAt']) },
      text: `任务「${asString(task.title) ?? `#${args.taskId}`}」已更新：剩余 ${updated.remainingHours ?? '-'} 小时，状态 ${
        asString(updated.status) ?? '-'
      }。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'create_issue',
  {
    title: '登记 Issue',
    description:
      '在当前用户可见项目下登记风险/缺陷/阻塞/依赖。提出人固定为当前用户；负责人默认当前用户。需 confirm=true 与 Idempotency-Key。',
    inputSchema: {
      title: z.string().min(2).max(120).describe('Issue 标题'),
      description: z.string().min(1).max(2000).describe('问题描述与影响'),
      type: z.enum(['risk', 'bug', 'blocker', 'dependency']).default('risk').describe('Issue 类型'),
      severity: z.enum(['P0', 'P1', 'P2', 'P3']).default('P1').describe('优先级'),
      projectId: z.number().int().positive().optional().describe('关联项目 ID'),
      owner: z.string().min(1).optional().describe('负责人姓名，默认当前用户'),
      verifier: z.string().min(1).optional().describe('验证人姓名，默认项目测试负责人'),
      requirementId: z.number().int().positive().optional().describe('关联需求 ID'),
      taskId: z.number().int().positive().optional().describe('关联任务 ID'),
      softwareVersionId: z.number().int().positive().optional().describe('关联上位机版本 ID'),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('目标解决日期 YYYY-MM-DD'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '登记 Issue' }
  },
  defineTool('create_issue', 'issues:write', async (args) => {
    const body: JsonRecord = {
      title: args.title,
      description: args.description,
      type: args.type,
      severity: args.severity
    };
    for (const key of ['projectId', 'owner', 'verifier', 'requirementId', 'taskId', 'softwareVersionId', 'dueDate']) {
      if (args[key] !== undefined) body[key] = args[key];
    }
    const raw = asRecord(
      await writeRequest(args, { tool: 'create_issue', scope: 'issues:write', method: 'POST', path: '/api/issues', body })
    );
    const issue = asRecord(raw.issue);
    return {
      data: {
        issue: pick(issue, ['id', 'code', 'title', 'type', 'severity', 'status', 'owner', 'reporter', 'verifier', 'projectId', 'dueDate', 'createdAt', 'updatedAt'])
      },
      text: `已登记 Issue ${asString(issue.code) ?? ''}「${asString(issue.title) ?? args.title}」，当前状态 ${asString(issue.status) ?? 'open'}。`
    };
  })
);

/*
 * V2 关闭时保留 create_issue 的旧行为：不要求 confirm/幂等，响应仍是 {ok:true, issue}。
 * 这样 PMS_MCP_TOOLS_V2=0 可整体回滚到 4 工具，不影响既有 Agent。
 */
if (!config.toolsV2) server.registerTool(
  'create_issue',
  {
    title: '登记 Issue',
    description: '在当前用户可见的项目下登记风险/缺陷/阻塞/外部依赖。提出人固定为当前用户，负责人默认也是当前用户。',
    inputSchema: {
      title: z.string().min(2).max(120).describe('Issue 标题'),
      description: z.string().max(2000).default('').describe('问题描述与影响'),
      type: z.enum(['risk', 'bug', 'blocker', 'dependency']).default('risk').describe('Issue 类型'),
      severity: z.enum(['P0', 'P1', 'P2', 'P3']).default('P1').describe('优先级'),
      projectId: z.number().int().positive().optional().describe('关联项目 ID（可选）'),
      owner: z.string().min(1).optional().describe('负责人姓名，默认当前用户'),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('目标解决日期 YYYY-MM-DD')
    },
    annotations: { ...WRITE, title: '登记 Issue' }
  },
  defineLegacyTool('create_issue', null, async (args) => {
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
    return {
      data: {
        issue: pick(issue, ['id', 'code', 'title', 'type', 'severity', 'status', 'owner', 'reporter', 'projectId', 'projectName', 'dueDate', 'createdAt'])
      },
      text: `已登记 Issue ${asString(issue.code) ?? ''}「${asString(issue.title) ?? args.title}」，当前状态 ${
        asString(issue.status) ?? 'open'
      }。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'update_issue',
  {
    title: '更新 Issue 信息',
    description:
      '更新 Issue 信息，不能修改状态（状态走 transition）。负责人只能改描述/严重度；改 owner/verifier 需测试负责人或项目负责人。需 confirm=true、expectedUpdatedAt 与 Idempotency-Key。',
    inputSchema: {
      issueId: z.number().int().positive().describe('Issue ID'),
      title: z.string().min(2).max(120).optional().describe('标题'),
      description: z.string().max(2000).optional().describe('描述'),
      type: z.enum(['risk', 'bug', 'blocker', 'dependency']).optional().describe('类型'),
      severity: z.enum(['P0', 'P1', 'P2', 'P3']).optional().describe('严重度'),
      owner: z.string().min(1).optional().describe('负责人'),
      verifier: z.string().min(1).optional().describe('验证人'),
      requirementId: z.number().int().positive().optional().describe('关联需求 ID'),
      taskId: z.number().int().positive().optional().describe('关联任务 ID'),
      softwareVersionId: z.number().int().positive().optional().describe('关联上位机版本 ID'),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('目标解决日期'),
      fields: z
        .object({
          title: z.string().min(2).max(120).optional(),
          description: z.string().max(2000).optional(),
          type: z.enum(['risk', 'bug', 'blocker', 'dependency']).optional(),
          severity: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
          owner: z.string().min(1).optional(),
          verifier: z.string().min(1).optional(),
          requirementId: z.number().int().positive().optional(),
          taskId: z.number().int().positive().optional(),
          softwareVersionId: z.number().int().positive().optional(),
          dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
        })
        .optional()
        .describe('契约参数：待更新字段对象（与扁平参数等价，同时传时以 fields 为准）'),
      expectedUpdatedAt: z
        .string()
        .min(10)
        .optional()
        .describe('读取到的 updatedAt（乐观锁，必填；缺失返回 MCP_VALIDATION_ERROR）'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '更新 Issue 信息' }
  },
  defineTool('update_issue', 'issues:write', async (args) => {
    const fields: JsonRecord = { ...asRecord(args.fields) };
    const body: JsonRecord = {};
    for (const key of ['title', 'description', 'type', 'severity', 'owner', 'verifier', 'requirementId', 'taskId', 'softwareVersionId', 'dueDate']) {
      if (args[key] !== undefined && fields[key] === undefined) fields[key] = args[key];
      if (fields[key] !== undefined) body[key] = fields[key];
    }
    if (!Object.keys(body).length) throw new McpToolError('MCP_VALIDATION_ERROR', '至少提供一个待更新字段', 400);
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'update_issue',
        scope: 'issues:write',
        method: 'PATCH',
        path: `/api/issues/${Number(args.issueId)}`,
        body,
        requireVersion: true,
        expectedUpdatedAt: asString(args.expectedUpdatedAt) ?? ''
      })
    );
    const issue = asRecord(raw.issue);
    return {
      data: { issue: pick(issue, ['id', 'code', 'title', 'type', 'severity', 'status', 'owner', 'verifier', 'dueDate', 'updatedAt']) },
      text: `Issue ${asString(issue.code) ?? `#${args.issueId}`} 信息已更新（状态保持 ${asString(issue.status) ?? '-'}）。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'comment_issue',
  {
    title: '评论 Issue',
    description: '在 Issue 下追加评论（@ 提及由后端解析），不能改状态。需 confirm=true 与 Idempotency-Key。',
    inputSchema: {
      issueId: z.number().int().positive().describe('Issue ID'),
      content: z.string().min(1).max(500).describe('评论正文（1–500 字）'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '评论 Issue' }
  },
  defineTool('comment_issue', 'issues:write', async (args) => {
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'comment_issue',
        scope: 'issues:write',
        method: 'POST',
        path: `/api/issues/${Number(args.issueId)}/notes`,
        body: { content: args.content }
      })
    );
    return {
      data: { note: asRecordOrNull(raw.note), issueId: args.issueId },
      text: `已在 Issue #${args.issueId} 下追加评论。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'verify_issue',
  {
    title: '验证 Issue',
    description:
      '以当前令牌身份对 resolved Issue 执行验证通过（不能验证自己负责的 Issue）。需 confirm=true 与 Idempotency-Key。',
    inputSchema: {
      issueId: z.number().int().positive().describe('Issue ID'),
      note: z.string().max(500).optional().describe('验证说明'),
      expectedStatus: z.literal('resolved').default('resolved').describe('乐观校验：必须仍为 resolved'),
      expectedUpdatedAt: z
        .string()
        .min(10)
        .optional()
        .describe('读取到的 updatedAt（乐观锁，必填；缺失返回 MCP_VALIDATION_ERROR）'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '验证 Issue' }
  },
  defineTool('verify_issue', 'issues:write', async (args) => {
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'verify_issue',
        scope: 'issues:write',
        method: 'POST',
        path: `/api/issues/${Number(args.issueId)}/transition`,
        body: { action: 'verify', expectedStatus: 'resolved', note: args.note ?? '' },
        requireVersion: true,
        expectedUpdatedAt: asString(args.expectedUpdatedAt) ?? ''
      })
    );
    const issue = asRecord(raw.issue);
    return {
      data: { issue: pick(issue, ['id', 'code', 'status', 'verifiedAt', 'verifiedBy', 'updatedAt']), applied: raw.applied ?? null, actions: raw.actions ?? [] },
      text: `Issue ${asString(issue.code) ?? `#${args.issueId}`} 验证结果：${asString(issue.status) ?? '已验证'}。`
    };
  })
);

/* ------------------------------ P2.5 临时工作区（10） ------------------------------ */

const JOB_ID = z.string().min(1).max(80).describe('临时工作区任务 ID（create_workspace 返回）');
const WORKSPACE_REPO_KEY = z.string().min(1).max(64).describe('仓库 allowlist key（list_repositories 返回）');

if (config.toolsV2) server.registerTool(
  'create_workspace',
  {
    title: '创建临时工作区',
    description:
      '为可见需求创建低权限临时工作区：一任务一目录、TTL 15–60 分钟不可续期、每用户 1 个/全局 4 个。需 confirm=true 与 Idempotency-Key。',
    inputSchema: {
      requirementId: z.number().int().positive().describe('需求 ID（当前身份可见且为提出人或项目成员）'),
      repoKey: WORKSPACE_REPO_KEY,
      branch: z.string().min(1).max(120).optional().describe('分支；缺省用仓库默认分支，必须在 allowlist 内'),
      ttlMinutes: z.number().int().min(15).max(60).optional().describe('TTL 分钟（15–60，缺省 60，不可续期）'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '创建临时工作区' }
  },
  defineTool('create_workspace', 'workspace:write', async (args) => {
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'create_workspace',
        scope: 'workspace:write',
        method: 'POST',
        path: '/api/workspaces',
        body: {
          requirementId: Number(args.requirementId),
          repoKey: asString(args.repoKey) ?? '',
          branch: asString(args.branch) ?? undefined,
          ttlMinutes: asNumber(args.ttlMinutes) ?? undefined
        }
      })
    );
    const job = asRecord(raw.job);
    return {
      data: { job },
      text: `已创建临时工作区 ${asString(job.jobId) ?? '?'}（仓库 ${asString(asRecord(job.repo).key) ?? '-'}，分支 ${
        asString(job.branch) ?? '-'
      }，到期 ${asString(job.expiresAt) ?? '-'}）。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'get_workspace',
  {
    title: '查看临时工作区',
    description: '查看工作区状态、剩余秒数、commit、磁盘与文件数配额（只读）。',
    inputSchema: { jobId: JOB_ID },
    annotations: { ...READ_ONLY, title: '查看临时工作区' }
  },
  defineTool('get_workspace', 'workspace:read', async (args) => {
    const raw = asRecord(
      await pms.get(`/api/workspaces/${encodeURIComponent(String(args.jobId))}`, 'get_workspace')
    );
    const job = asRecord(raw.job);
    return {
      data: { job },
      text: `工作区 ${asString(job.jobId) ?? args.jobId}：状态 ${asString(job.status) ?? '-'}，剩余 ${
        asNumber(job.remainingSeconds) ?? 0
      } 秒，${asNumber(job.fileCount) ?? 0} 个文件 / ${asNumber(job.diskKb) ?? 0}KB。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'destroy_workspace',
  {
    title: '销毁临时工作区',
    description: '主动销毁工作区：终止克隆进程、删除目录并写审计（不可恢复）。需 confirm=true 与 Idempotency-Key。',
    inputSchema: { jobId: JOB_ID, ...WRITE_BASE },
    annotations: { ...WRITE, title: '销毁临时工作区' }
  },
  defineTool('destroy_workspace', 'workspace:write', async (args) => {
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'destroy_workspace',
        scope: 'workspace:write',
        method: 'DELETE',
        path: `/api/workspaces/${encodeURIComponent(String(args.jobId))}`,
        body: {}
      })
    );
    return {
      data: { destroyed: raw.destroyed === true, jobId: asString(raw.jobId) ?? args.jobId, status: raw.status ?? 'destroyed' },
      text: `工作区 ${asString(raw.jobId) ?? args.jobId} 已销毁并清理目录。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'list_repositories',
  {
    title: '列出可用仓库',
    description: '列出仓库 allowlist（key、默认分支与允许分支）；不在列表内的仓库不能克隆。',
    inputSchema: {},
    annotations: { ...READ_ONLY, title: '列出可用仓库' }
  },
  defineTool('list_repositories', 'workspace:read', async () => {
    const raw = await pms.get('/api/workspaces/repositories', 'list_repositories');
    const repositories = listFrom(raw, ['repositories']).map((item) =>
      pick(item, ['key', 'name', 'defaultBranch', 'branches', 'authMode', 'enabled', 'maxSizeMb'])
    );
    return {
      data: { repositories, total: repositories.length },
      text: repositories.length
        ? `可用仓库 ${repositories.length} 个：${repositories
            .map((item) => `${asString(item.key) ?? '?'}（${asString(item.defaultBranch) ?? '-'}）`)
            .join('；')}`
        : '当前没有配置可用的仓库 allowlist。'
    };
  })
);

if (config.toolsV2) server.registerTool(
  'clone_repo',
  {
    title: '浅克隆仓库',
    description:
      '在工作区内浅克隆 allowlist 仓库的固定分支（无子模块/LFS/hooks，不执行任何构建）。同一工作区只允许成功克隆一次。需 confirm=true 与 Idempotency-Key。',
    inputSchema: {
      jobId: JOB_ID,
      repoKey: WORKSPACE_REPO_KEY,
      branch: z.string().min(1).max(120).optional().describe('分支；缺省用工作区绑定的分支'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '浅克隆仓库' }
  },
  defineTool('clone_repo', 'workspace:write', async (args) => {
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'clone_repo',
        scope: 'workspace:write',
        method: 'POST',
        path: `/api/workspaces/${encodeURIComponent(String(args.jobId))}/clone`,
        body: { repoKey: asString(args.repoKey) ?? '', branch: asString(args.branch) ?? undefined }
      })
    );
    return {
      data: { commit: raw.commit ?? '', fileCount: raw.fileCount ?? 0, diskKb: raw.diskKb ?? 0 },
      text: `已浅克隆 ${asString(args.repoKey) ?? '仓库'}：commit ${String(raw.commit ?? '').slice(0, 12)}，${
        asNumber(raw.fileCount) ?? 0
      } 个文件 / ${asNumber(raw.diskKb) ?? 0}KB。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'list_files',
  {
    title: '浏览工作区文件',
    description: '浏览 repo/ 或 design/ 目录（默认深度 2、最多 500 条；跳过 .git、依赖目录与二进制）。',
    inputSchema: {
      jobId: JOB_ID,
      path: z.string().max(512).optional().describe('相对目录，如 repo/src；缺省列出 repo/ 与 design/'),
      depth: z.number().int().min(1).max(20).optional().describe('遍历深度（默认 2）'),
      limit: z.number().int().min(1).max(500).optional().describe('最多返回条数（默认 500）')
    },
    annotations: { ...READ_ONLY, title: '浏览工作区文件' }
  },
  defineTool('list_files', 'workspace:read', async (args) => {
    const raw = asRecord(
      await pms.get(
        `/api/workspaces/${encodeURIComponent(String(args.jobId))}/files${queryString({
          path: asString(args.path) ?? '',
          depth: asNumber(args.depth) ?? undefined,
          limit: asNumber(args.limit) ?? undefined
        })}`,
        'list_files'
      )
    );
    return {
      data: {
        path: raw.path ?? '',
        depth: raw.depth ?? 2,
        total: raw.total ?? 0,
        truncated: raw.truncated === true,
        entries: asArray(raw.entries).filter(isRecord).map((item) => pick(item, ['path', 'type', 'size', 'modifiedAt']))
      },
      text: `目录 ${asString(raw.path) ?? '/'} 共 ${asNumber(raw.total) ?? 0} 项${
        raw.truncated ? '（已截断）' : ''
      }。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'search_code',
  {
    title: '检索代码关键词',
    description: '在工作区 repo/ 与 design/ 中按字面检索（不支持正则），返回文件、行号与 3 行片段。',
    inputSchema: {
      jobId: JOB_ID,
      query: z.string().min(2).max(100).describe('检索词（2–100 字，按字面匹配）'),
      glob: z.string().max(200).optional().describe('可选文件模式，如 *.ts 或 repo/src/*'),
      maxResults: z.number().int().min(1).max(200).optional().describe('最多匹配数（默认 50，最大 200）')
    },
    annotations: { ...READ_ONLY, title: '检索代码关键词' }
  },
  defineTool('search_code', 'workspace:read', async (args) => {
    const raw = asRecord(
      await pms.get(
        `/api/workspaces/${encodeURIComponent(String(args.jobId))}/search${queryString({
          query: asString(args.query) ?? '',
          glob: asString(args.glob) ?? '',
          maxResults: asNumber(args.maxResults) ?? undefined
        })}`,
        'search_code'
      )
    );
    const matches = asArray(raw.matches).filter(isRecord).map((item) => pick(item, ['path', 'line', 'text', 'snippet']));
    return {
      data: { query: raw.query ?? args.query, total: raw.total ?? matches.length, truncated: raw.truncated === true, matches },
      text: matches.length
        ? `命中 ${matches.length} 处：${matches
            .slice(0, 5)
            .map((item) => `${asString(item.path) ?? '?'}:${asNumber(item.line) ?? 0}`)
            .join('；')}`
        : `没有找到「${asString(args.query) ?? ''}」的匹配。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'read_file',
  {
    title: '读取工作区文本文件',
    description: '读取 repo/ 或 design/ 下的文本文件（默认 256KB、最大 1MB；拒绝 .git、密钥与二进制）。',
    inputSchema: {
      jobId: JOB_ID,
      path: z.string().min(1).max(512).describe('相对路径，如 repo/src/app.ts 或 design/design.md'),
      maxBytes: z.number().int().min(1).max(1048576).optional().describe('最多读取字节数（默认 262144）')
    },
    annotations: { ...READ_ONLY, title: '读取工作区文本文件' }
  },
  defineTool('read_file', 'workspace:read', async (args) => {
    const raw = asRecord(
      await pms.get(
        `/api/workspaces/${encodeURIComponent(String(args.jobId))}/file${queryString({
          path: asString(args.path) ?? '',
          maxBytes: asNumber(args.maxBytes) ?? undefined
        })}`,
        'read_file'
      )
    );
    return {
      data: {
        path: raw.path ?? args.path,
        encoding: raw.encoding ?? 'utf-8',
        size: raw.size ?? 0,
        truncated: raw.truncated === true,
        content: raw.content ?? ''
      },
      text: `已读取 ${asString(raw.path) ?? args.path}（${asNumber(raw.size) ?? 0} 字节${
        raw.truncated ? '，已截断' : ''
      }）。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'write_file',
  {
    title: '写设计文档',
    description:
      '只写 design/ 下的 md/txt/json/yaml（单文件 ≤1MB）；默认 create，存在返回 409，覆盖需显式 mode=overwrite。需 confirm=true 与 Idempotency-Key。',
    inputSchema: {
      jobId: JOB_ID,
      path: z.string().min(1).max(512).describe('design/ 下的相对路径，如 design/design.md'),
      content: z.string().max(1048576).describe('UTF-8 文本内容'),
      mode: z.enum(['create', 'overwrite']).optional().describe('默认 create；覆盖需显式 overwrite'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '写设计文档' }
  },
  defineTool('write_file', 'workspace:write', async (args) => {
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'write_file',
        scope: 'workspace:write',
        method: 'PUT',
        path: `/api/workspaces/${encodeURIComponent(String(args.jobId))}/file`,
        body: {
          path: asString(args.path) ?? '',
          content: typeof args.content === 'string' ? args.content : '',
          mode: asString(args.mode) ?? undefined
        }
      })
    );
    return {
      data: { path: raw.path ?? args.path, size: raw.size ?? 0, sha256: raw.sha256 ?? '' },
      text: `已写入 ${asString(raw.path) ?? args.path}（${asNumber(raw.size) ?? 0} 字节，SHA-256 ${String(
        raw.sha256 ?? ''
      ).slice(0, 16)}…）。`
    };
  })
);

if (config.toolsV2) server.registerTool(
  'submit_design',
  {
    title: '回传设计稿草稿',
    description:
      '把 design/ 下的设计稿作为附件回传到需求草稿（不提交评审、不改负责人，需人工确认后才能提交评审）。需 confirm=true 与 Idempotency-Key。',
    inputSchema: {
      jobId: JOB_ID,
      title: z.string().min(2).max(120).describe('设计稿标题/需求草稿标题'),
      summary: z.string().max(500).optional().describe('设计摘要（最多 500 字）'),
      artifactPaths: z
        .array(z.string().min(1).max(512))
        .min(1)
        .max(10)
        .describe('design/ 下的设计稿路径（最多 10 个）'),
      ...WRITE_BASE
    },
    annotations: { ...WRITE, title: '回传设计稿草稿' }
  },
  defineTool('submit_design', 'workspace:write', async (args) => {
    const raw = asRecord(
      await writeRequest(args, {
        tool: 'submit_design',
        scope: 'workspace:write',
        method: 'POST',
        path: `/api/workspaces/${encodeURIComponent(String(args.jobId))}/submit-design`,
        body: {
          title: asString(args.title) ?? '',
          summary: asString(args.summary) ?? '',
          artifactPaths: asStringArray(args.artifactPaths)
        }
      })
    );
    const attachments = asArray(raw.attachments).filter(isRecord).map((item) =>
      pick(item, ['name', 'sizeBytes', 'sha256', 'mimeType', 'attachmentId', 'artifactId'])
    );
    return {
      data: {
        requirementId: raw.requirementId ?? null,
        draft: raw.draft === true,
        created: raw.created === true,
        noteId: raw.noteId ?? null,
        attachments
      },
      text: `已生成需求草稿 #${raw.requirementId ?? '?'} 的 ${attachments.length} 个附件；需人工确认后才能提交评审。`
    };
  })
);

/* ------------------------------ 启动 ------------------------------ */

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[pms-mcp] 已启动：baseUrl=${config.baseUrl}，timeout=${config.timeoutMs}ms，工具契约=${config.toolsV2 ? 'v2(36)' : 'legacy(4)'}，写工具=${
      config.writeEnabled ? '开' : '关'
    }`
  );
}

main().catch((error: unknown) => {
  console.error('[pms-mcp] 启动失败：', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
