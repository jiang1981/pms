import { daysBetween, toDateStr } from './date.js';

export const MEMBERS = [
  { name: '陈晨', role: '产品负责人', color: '#2f6b5f' },
  { name: '林一', role: '前端开发', color: '#5268b0' },
  { name: '周扬', role: '后端开发', color: '#a06a21' },
  { name: '沈悦', role: '产品设计', color: '#a45572' },
  { name: '顾行', role: '测试工程师', color: '#39748d' },
  { name: '苏禾', role: '运营', color: '#70624d' },
  { name: '岑野', role: '测试工程师', color: '#4a7fa6' },
  { name: '罗川', role: '工控软件室主任', color: '#2f5f8f' },
  { name: '谭静', role: '工艺设计部产品工艺人员', color: '#8d5a86' },
  { name: '吴畏', role: '设备仪表部人员', color: '#5c7a4f' },
  { name: '邹楠', role: '工艺部工艺人员', color: '#9c6b3f' },
  { name: '邵宁', role: '工艺设计部总经理', color: '#42536b' }
];

export const CURRENT_USER = MEMBERS[0];

export const REQUIREMENT_STATUS = {
  pending: { label: '待评审', tone: 'warning' },
  reviewing: { label: '评审中', tone: 'info' },
  approved: { label: '已通过', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' },
  converted: { label: '已转项目', tone: 'info' },
  completed: { label: '已完成', tone: 'success' },
  withdrawn: { label: '已撤回', tone: 'neutral' }
};

/** 评审尚未结束、提出人可以撤回的状态 */
export const WITHDRAWABLE_REQUIREMENT_STATUS = ['pending', 'reviewing'];

/** 需求还在推进中，接收人可以移交责任人 */
export const TRANSFERABLE_REQUIREMENT_STATUS = ['pending', 'reviewing', 'approved'];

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
    role: '项目成员',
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
export function unknownMemberName(names) {
  const list = Array.isArray(names) ? names : safeJson(names, []);
  if (!Array.isArray(list)) return '';
  return list.find((name) => !MEMBERS.some((member) => member.name === name)) || '';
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

export function projectHealth(project, progress, stats) {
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
    return { key: 'delayed', label: '已延期', tone: 'danger' };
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

export function viewProject(project, tasks, options = {}) {
  const stats = taskStats(tasks);
  const progress = project.status === 'completed' && stats.total === 0 ? 100 : projectProgress(tasks);
  const health = projectHealth(project, progress, stats);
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

export function reportView(report) {
  return {
    ...report,
    projectIds: safeJson(report.projectIds, []),
    snapshot: safeJson(report.snapshot, null)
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
