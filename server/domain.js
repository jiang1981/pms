import { daysBetween, toDateStr } from './date.js';
import { db } from './db.js';

// 花名册保留姓名、头像色与账号（姓名拼音全拼），岗位由系统角色（RBAC）给出
export const MEMBERS = [
  { name: '陈晨', color: '#2f6b5f', employeeId: 'chenchen' },
  { name: '林一', color: '#5268b0', employeeId: 'linyi' },
  { name: '周扬', color: '#a06a21', employeeId: 'zhouyang' },
  { name: '沈悦', color: '#a45572', employeeId: 'shenyue' },
  { name: '顾行', color: '#39748d', employeeId: 'guxing' },
  { name: '苏禾', color: '#70624d', employeeId: 'suhe' },
  { name: '岑野', color: '#456f91', employeeId: 'cenye' },
  { name: '罗川', color: '#2f5f8f', employeeId: 'luochuan' },
  { name: '谭静', color: '#8d5a86', employeeId: 'tanjing' },
  { name: '吴畏', color: '#5c7a4f', employeeId: 'wuwei' },
  { name: '邹楠', color: '#9c6b3f', employeeId: 'zounan' },
  { name: '邵宁', color: '#42536b', employeeId: 'shaoning' }
];

export const CURRENT_USER = MEMBERS[0];

export const REQUIREMENT_STATUS = {
  draft: { label: '草稿', tone: 'neutral' },
  reviewing: { label: '评审中', tone: 'info' },
  // 变更评审并入「评审中」档，区分是否在做变更评审由 activeChange 字段告知
  approved: { label: '待立项', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  converted: { label: '已转项目', tone: 'info' },
  completed: { label: '已完成', tone: 'success' },
  withdrawn: { label: '已撤回', tone: 'neutral' }
};

/** 需求展示状态：有进行中的变更时一律显示「评审中」，语义区分靠 activeChange 字段 */
export function requirementDisplayStatus(requirement, liveChange) {
  return liveChange ? 'reviewing' : requirement.status;
}

/** 评审尚未结束、提出人可以撤回的状态 */
export const WITHDRAWABLE_REQUIREMENT_STATUS = ['reviewing'];

export const PROJECT_STATUS = {
  planning: { label: '规划中', tone: 'neutral' },
  in_progress: { label: '进行中', tone: 'info' },
  on_hold: { label: '已暂停', tone: 'warning' },
  aborted: { label: '已中止', tone: 'danger' },
  completed: { label: '已完成', tone: 'success' }
};

export const CLOSED_PROJECT_STATUSES = ['completed', 'aborted'];

export function isProjectClosed(status) {
  return CLOSED_PROJECT_STATUSES.includes(status);
}

export const TASK_STATUS = {
  todo: { label: '待开始', tone: 'neutral' },
  in_progress: { label: '进行中', tone: 'info' },
  done: { label: '已完成', tone: 'success' }
};

export function memberOf(name) {
  return MEMBERS.find((member) => member.name === name) || {
    name: name || '未分配',
    color: '#7c857f'
  };
}

function cleanNames(value) {
  const source = Array.isArray(value) ? value : safeJson(value, []);
  if (!Array.isArray(source)) return [];
  const names = [];
  for (const item of source) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** 任务责任人列表：assignees 为主，assignee 作为主责任人兜底并保证排在首位。 */
export function assigneesOf(task) {
  const names = cleanNames(task?.assignees);
  const primary = typeof task?.assignee === 'string' ? task.assignee.trim() : '';
  if (primary && !names.includes(primary)) names.unshift(primary);
  return names;
}

/** 写入 tasks 表的两个字段：主责任人 + JSON 列表，两者不会分叉。 */
export function assigneeColumns({ assignee, assignees } = {}) {
  const rest = cleanNames(assignees);
  const primary = typeof assignee === 'string' ? assignee.trim() : '';
  const list = primary ? [primary, ...rest.filter((name) => name !== primary)] : rest;
  return { assignee: list[0] ?? null, assignees: JSON.stringify(list) };
}

export function assigneeFields(task) {
  const assignees = assigneesOf(task);
  return { assignees, assignee: assignees[0] ?? null };
}

/** 责任人姓名中不属于项目成员的第一个，用于接口校验。 */
let memberNamesSource = () => MEMBERS.map((member) => member.name);
/** D2：账号体系建成后由服务端注入启用账号名单，不再依赖静态 MEMBERS */
export function setMemberNameSource(source) {
  if (typeof source === 'function') memberNamesSource = source;
}

export function unknownMemberName(names) {
  const list = Array.isArray(names) ? names : safeJson(names, []);
  if (!Array.isArray(list)) return '';
  const valid = new Set(memberNamesSource());
  return list.find((name) => !valid.has(name)) || '';
}

/** 任务是否由该成员承担（兼容 assignees 还是 JSON 字符串的原始行）。 */
export function isTaskAssignee(task, name) {
  if (!name) return false;
  return assigneesOf(task).includes(name);
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function leafTasks(tasks) {
  const parentIds = new Set(tasks.filter((task) => task.parentId).map((task) => task.parentId));
  return tasks.filter((task) => !parentIds.has(task.id));
}

function weightedProgress(tasks) {
  if (!tasks.length) return 0;
  const totalWeight = tasks.reduce((sum, task) => sum + Math.max(1, number(task.estimateDays)), 0);
  const weighted = tasks.reduce(
    (sum, task) => sum + number(task.progress) * Math.max(1, number(task.estimateDays)),
    0
  );
  return Math.round(weighted / totalWeight);
}

export function buildTaskTree(tasks) {
  const nodes = new Map();
  const sorted = [...tasks].sort((a, b) => (a.sortOrder ?? a.id) - (b.sortOrder ?? b.id) || a.id - b.id);

  sorted.forEach((task) => {
    nodes.set(task.id, {
      ...task,
      ...assigneeFields(task),
      blocked: Boolean(task.blocked),
      children: []
    });
  });

  const roots = [];
  nodes.forEach((node) => {
    if (node.parentId && nodes.has(node.parentId)) {
      nodes.get(node.parentId).children.push(node);
    } else {
      roots.push(node);
    }
  });

  const decorate = (node, wbs) => {
    node.wbs = wbs;
    node.children.sort((a, b) => (a.sortOrder ?? a.id) - (b.sortOrder ?? b.id) || a.id - b.id);
    if (node.children.length) {
      const descendants = [];
      const collect = (child) => {
        child.children.forEach(collect);
        if (!child.children.length) descendants.push(child);
      };
      node.children.forEach(collect);
      const progress = weightedProgress(descendants);
      node.progress = progress;
      node.isLeaf = false;
      node.status = progress >= 100 ? 'done' : progress > 0 ? 'in_progress' : 'todo';
      node.blocked = descendants.some((child) => child.blocked);
      node.totalSubtasks = descendants.length;
      node.doneSubtasks = descendants.filter((child) => number(child.progress) >= 100).length;
      node.children.forEach((child, index) => decorate(child, `${wbs}.${index + 1}`));
    } else {
      node.progress = Math.min(100, Math.max(0, number(node.progress)));
      node.isLeaf = true;
      node.status = node.progress >= 100 ? 'done' : node.progress > 0 ? 'in_progress' : 'todo';
      const today = toDateStr();
      node.isOverdue = Boolean(node.dueDate && node.dueDate < today && node.progress < 100);
    }
    return node;
  };

  roots.forEach((root, index) => decorate(root, String(index + 1)));
  return roots;
}

export function collectLeavesFromTree(tree) {
  const result = [];
  const walk = (nodes) =>
    nodes.forEach((node) => {
      if (node.children?.length) walk(node.children);
      else result.push(node);
    });
  walk(tree);
  return result;
}

export function taskStats(tasks) {
  const leaves = leafTasks(tasks);
  const today = toDateStr();
  return {
    total: leaves.length,
    done: leaves.filter((task) => number(task.progress) >= 100).length,
    inProgress: leaves.filter((task) => number(task.progress) > 0 && number(task.progress) < 100).length,
    todo: leaves.filter((task) => number(task.progress) <= 0).length,
    blocked: leaves.filter((task) => Boolean(task.blocked) && number(task.progress) < 100).length,
    overdue: leaves.filter(
      (task) => Boolean(task.dueDate) && task.dueDate < today && number(task.progress) < 100
    ).length
  };
}

export function projectProgress(tasks) {
  const leaves = leafTasks(tasks);
  if (!leaves.length) return 0;
  return weightedProgress(leaves);
}

function expectedProgress(project, today) {
  if (!project.startDate || !project.endDate) return 0;
  const total = daysBetween(project.startDate, project.endDate);
  if (total <= 0) return 100;
  const elapsed = Math.min(total, Math.max(0, daysBetween(project.startDate, today)));
  return Math.round((elapsed / total) * 100);
}

/** 阶段一/二健康度启发式规则，阶段三保留用于迁移前后颜色对照 */
export function legacyProjectHealth(project, progress, stats) {
  const today = toDateStr();
  if (project.status === 'completed') {
    return { key: 'completed', label: '已完成', tone: 'success' };
  }
  if (project.status === 'aborted') {
    return { key: 'aborted', label: '已中止', tone: 'danger' };
  }
  if (stats.total > 0 && progress >= 100) {
    return { key: 'wrapup', label: '待结项', tone: 'info' };
  }
  if (project.status === 'on_hold') {
    return { key: 'paused', label: '已暂停', tone: 'neutral' };
  }
  if (project.endDate && project.endDate < today) {
    // 与任务/Issue 的时限口径统一用「逾期」；计划日期确实被变更推迟的场景目前不存在
    return { key: 'delayed', label: '已逾期', tone: 'danger' };
  }
  if (stats.blocked > 0 || stats.overdue > 0) {
    return { key: 'risk', label: '有风险', tone: 'danger' };
  }
  const expected = expectedProgress(project, today);
  if (project.status !== 'planning' && expected - progress >= 15) {
    return { key: 'risk', label: '进度滞后', tone: 'warning' };
  }
  if (project.endDate && daysBetween(today, project.endDate) <= 3 && progress < 85) {
    return { key: 'risk', label: '临近交付', tone: 'warning' };
  }
  if (project.status === 'planning') {
    return { key: 'planning', label: '待启动', tone: 'neutral' };
  }
  return { key: 'healthy', label: '进展正常', tone: 'success' };
}

export const projectHealth = legacyProjectHealth;

export function viewProject(project, tasks, options = {}) {
  const stats = taskStats(tasks);
  const progress = project.status === 'completed' && stats.total === 0 ? 100 : projectProgress(tasks);
  const health = options.health || legacyProjectHealth(project, progress, stats);
  const today = toDateStr();
  const daysLeft = project.endDate ? daysBetween(today, project.endDate) : null;
  const result = {
    ...project,
    requirementId: project.requirementId || null,
    blocked: undefined,
    progress,
    taskStats: stats,
    health,
    daysLeft,
    expectedProgress: expectedProgress(project, today)
  };
  if (options.withTree) {
    result.tasks = buildTaskTree(tasks);
  }
  return result;
}

export function taskView(task) {
  return {
    ...task,
    ...assigneeFields(task),
    blocked: Boolean(task.blocked),
    progress: Math.min(100, Math.max(0, number(task.progress))),
    status: number(task.progress) >= 100 ? 'done' : number(task.progress) > 0 ? 'in_progress' : 'todo'
  };
}

export function safeJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/** 项目日期由其所有任务的最早 startDate / 最晚 dueDate 派生。无任何带日期的任务则置 null。 */
export function recalcProjectDates(projectId) {
  const rows = db.prepare('SELECT startDate, dueDate FROM tasks WHERE projectId = ?').all(projectId);
  let minStart = null;
  let maxDue = null;
  for (const t of rows) {
    if (t.startDate && (!minStart || t.startDate < minStart)) minStart = t.startDate;
    if (t.dueDate && (!maxDue || t.dueDate > maxDue)) maxDue = t.dueDate;
  }
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE projects SET startDate = ?, endDate = ?, updatedAt = ? WHERE id = ?'
  ).run(minStart, maxDue, now, projectId);
}

/**
 * 父任务日期由其所有后代任务（递归）的最早 startDate / 最晚 dueDate 派生。
 * 叶子任务（无子任务）不受影响。自底向上逐父任务更新，通用层级 + 环形防御。
 * 注意：之前有子任务但现在已变成叶子的父任务，其日期会被置 null（恢复可手工编辑状态）。
 */
export function recalcTaskDatesForProject(projectId) {
  const all = db
    .prepare('SELECT id, parentId, startDate, dueDate FROM tasks WHERE projectId = ?')
    .all(projectId);
  if (all.length === 0) return;

  // 构建 childrenMap: parentId -> [child, ...]
  const childrenMap = new Map();
  for (const t of all) {
    if (t.parentId) {
      if (!childrenMap.has(t.parentId)) childrenMap.set(t.parentId, []);
      childrenMap.get(t.parentId).push(t);
    }
  }

  // 所有可能曾是父任务的 id = 当前有子的 + 曾是子的（可能已变叶子）
  // 保守做法：把当前有子的 + 所有曾出现为 parentId 的都算进来
  const currentParents = new Set(childrenMap.keys());
  // 还要查一次 DB 找所有曾经被引用过作 parentId 的，避免 childrenMap 漏了
  const everParents = db
    .prepare('SELECT DISTINCT parentId AS id FROM tasks WHERE projectId = ? AND parentId IS NOT NULL')
    .all(projectId)
    .map((r) => r.id);
  const candidateIds = [...new Set([...everParents, ...all.map((t) => t.parentId).filter(Boolean)])];
  if (candidateIds.length === 0) return;

  const now = new Date().toISOString();
  const updateStmt = db.prepare(
    'UPDATE tasks SET startDate = ?, dueDate = ?, updatedAt = ? WHERE id = ?'
  );

  /** 递归收集某任务的所有后代的 startDate 最小值 / dueDate 最大值；无子时返回 null。 */
  function computeDescendantRange(taskId, path) {
    if (path.has(taskId)) return { minStart: null, maxDue: null }; // 环形防御
    path.add(taskId);
    const kids = childrenMap.get(taskId) || [];
    if (kids.length === 0) { path.delete(taskId); return { minStart: null, maxDue: null }; }
    let minStart = null;
    let maxDue = null;
    for (const child of kids) {
      if (child.startDate && (!minStart || child.startDate < minStart)) minStart = child.startDate;
      if (child.dueDate && (!maxDue || child.dueDate > maxDue)) maxDue = child.dueDate;
      const sub = computeDescendantRange(child.id, path);
      if (sub.minStart && (!minStart || sub.minStart < minStart)) minStart = sub.minStart;
      if (sub.maxDue && (!maxDue || sub.maxDue > maxDue)) maxDue = sub.maxDue;
    }
    path.delete(taskId);
    return { minStart, maxDue };
  }

  // 反复遍历直到稳定（环形防御 + 自底向上收敛）
  let changed = true;
  let guard = 0;
  const maxIterations = candidateIds.length + 2;
  while (changed && guard < maxIterations) {
    changed = false;
    guard++;
    for (const pid of candidateIds) {
      const existing = all.find((t) => t.id === pid);
      if (!existing) continue;
      const result = computeDescendantRange(pid, new Set());
      // 如果有后代 → 取后代日期；否则（已变叶子）→ 置 null
      const newStart = result.minStart;
      const newDue = result.maxDue;
      if (newStart !== existing.startDate || newDue !== existing.dueDate) {
        updateStmt.run(newStart, newDue, now, pid);
        existing.startDate = newStart;
        existing.dueDate = newDue;
        changed = true;
      }
    }
  }
}
