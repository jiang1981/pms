import { db, sqlCount, sqlTrace } from './db.js';
import { isProjectClosed, safeJson } from './domain.js';
import { toDateStr } from './date.js';
import { projectListItemsForRows, projectRowsByIds } from './projects-query.js';
import {
  projectTransitions,
  projectVersionOf,
  runningApprovalsBatch
} from './project-state-machine.js';
import { isProjectLocked } from './project-change.js';
import { milestoneStatsBatch } from './milestone-service.js';
import { statusUpdateSummaryBatch } from './status-updates.js';
import { managementCheckinSummaryBatch } from './management-checkin-service.js';

/**
 * P2a/P2b/P2e 项目读模型（契约 §7.1）：
 * 详情头、概览、列表、看板、部门下钻全部共用 loadProjectSummaries，
 * 聚合查询一次批量装载，查询数不随项目数增长。
 */

function placeholdersOf(ids) {
  return ids.map(() => '?').join(',');
}

function issueStatsBatch(ids) {
  const result = new Map(ids.map((id) => [id, { open: 0, blocking: 0, overdue: 0, p0p1: 0 }]));
  if (!ids.length) return result;
  const today = toDateStr();
  const rows = db
    .prepare(`SELECT projectId, type, severity, status, dueDate FROM issues WHERE projectId IN (${placeholdersOf(ids)})`)
    .all(...ids);
  for (const row of rows) {
    const entry = result.get(Number(row.projectId));
    if (!entry || ['resolved', 'closed'].includes(row.status)) continue;
    entry.open += 1;
    if (row.type === 'blocker') entry.blocking += 1;
    if (row.dueDate && row.dueDate < today) entry.overdue += 1;
    if (['P0', 'P1'].includes(row.severity)) entry.p0p1 += 1;
  }
  return result;
}

function acceptanceStatsBatch(ids) {
  const result = new Map(ids.map((id) => [id, { pending: 0, returned: 0 }]));
  if (!ids.length) return result;
  const rows = db
    .prepare(
      `SELECT a.result, t.projectId, COUNT(*) AS count FROM taskAcceptances a
       JOIN tasks t ON t.id = a.taskId
       WHERE t.projectId IN (${placeholdersOf(ids)})
       GROUP BY t.projectId, a.result`
    )
    .all(...ids);
  for (const row of rows) {
    const entry = result.get(Number(row.projectId));
    if (!entry) continue;
    if (row.result === 'pending') entry.pending = Number(row.count);
    if (row.result === 'returned') entry.returned = Number(row.count);
  }
  return result;
}

function milestoneRowsBatch(ids) {
  const result = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return result;
  const rows = db
    .prepare(
      `SELECT * FROM projectMilestones WHERE projectId IN (${placeholdersOf(ids)})
       ORDER BY projectId, sortOrder, dueDate IS NULL, dueDate, id`
    )
    .all(...ids);
  for (const row of rows) {
    const list = result.get(Number(row.projectId));
    if (list) list.push(row);
  }
  return result;
}

function tasksByProjectBatch(ids) {
  const result = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return result;
  const rows = db
    .prepare(`SELECT * FROM tasks WHERE projectId IN (${placeholdersOf(ids)}) ORDER BY sortOrder, id`)
    .all(...ids);
  for (const row of rows) {
    const list = result.get(Number(row.projectId));
    if (list) list.push(row);
  }
  return result;
}

function startupBatch(ids) {
  const result = new Map();
  if (!ids.length) return result;
  const rows = db
    .prepare(
      `SELECT projectId, round, status FROM projectStartupConfirmations
       WHERE projectId IN (${placeholdersOf(ids)})
       ORDER BY projectId, round DESC, id DESC`
    )
    .all(...ids);
  const byProject = new Map();
  for (const row of rows) {
    const key = Number(row.projectId);
    if (!byProject.has(key)) byProject.set(key, []);
    byProject.get(key).push(row);
  }
  for (const [projectId, list] of byProject) {
    const round = Number(list[0].round);
    const current = list.filter((row) => Number(row.round) === round);
    if (!current.some((row) => row.status === 'pending')) continue;
    if (current.some((row) => row.status === 'rejected')) continue;
    result.set(projectId, { round, pending: current.filter((row) => row.status === 'pending').length });
  }
  return result;
}

function projectManagersBatch(ids) {
  const result = new Map();
  if (!ids.length) return result;
  const rows = db
    .prepare(
      `SELECT projectId, userName FROM projectMembers
       WHERE role = 'manager' AND projectId IN (${placeholdersOf(ids)})`
    )
    .all(...ids);
  for (const row of rows) {
    const key = Number(row.projectId);
    if (!result.has(key)) result.set(key, new Set());
    result.get(key).add(row.userName);
  }
  return result;
}

function managerDepartmentsOf(req) {
  const userId = req?.user?.id ?? null;
  if (!userId) return new Set();
  return new Set(
    db
      .prepare('SELECT id FROM departments WHERE managerId = ?')
      .all(userId)
      .map((row) => Number(row.id))
  );
}

function verdictOf({ status, health, progress, expectedProgress, daysLeft, issueStats }) {
  if (isProjectClosed(status)) {
    return {
      tone: 'success',
      label: '状态结论',
      title: status === 'completed' ? '项目已收尾' : '项目已中止',
      detail: '项目生命周期已结束，历史指标与留痕可在各页签回看。'
    };
  }
  const gap = Number(progress || 0) - Number(expectedProgress || 0);
  const lead = `确认进度${gap < -10 ? '明显落后于' : gap < 0 ? '略落后于' : gap > 0 ? '领先于' : '持平于'}时间进度`;
  if (health?.tone === 'danger') {
    return {
      tone: 'danger',
      label: '需立即干预',
      title: '项目已亮红灯',
      detail: `${lead}，健康度评估为${health.label}。建议优先处理逾期与阻塞任务。`
    };
  }
  if ((daysLeft !== null && daysLeft < 0) || gap < -10 || health?.tone === 'warning') {
    const parts = [lead];
    if (daysLeft !== null && daysLeft < 0) parts.push('已超过计划结束日期');
    if (issueStats.open) parts.push('仍有未闭环 Issue');
    return {
      tone: 'warning',
      label: '需重点关注',
      title: '交付节奏存在偏离',
      detail: `${parts.join('，')}。建议本周内确认纠偏动作与责任人。`
    };
  }
  return {
    tone: 'success',
    label: '整体可控',
    title: '项目按计划推进',
    detail: `${lead}。保持当前节奏，按清单处理日常事项即可。`
  };
}

function assembleSummary(req, item, project, aggregates) {
  const projectId = Number(project.id);
  const running = aggregates.approvals.get(projectId) || { change: null, close: null, any: false, changeNodeRole: null };
  const tasks = aggregates.tasks.get(projectId) || [];
  const acceptance = aggregates.acceptance.get(projectId) || { pending: 0, returned: 0 };
  const issues = aggregates.issues.get(projectId) || { open: 0, blocking: 0, overdue: 0, p0p1: 0 };
  const milestoneStats = aggregates.milestones.get(projectId) || {
    total: 0,
    achieved: 0,
    missed: 0,
    dueSoon: 0,
    nextDueDate: null,
    nextName: null
  };
  const parentIds = new Set(tasks.filter((task) => task.parentId).map((task) => task.parentId));
  const leaves = tasks.filter((task) => !parentIds.has(task.id));
  const unfinished = leaves.filter((task) => Number(task.confirmedProgress ?? task.progress) < 100);
  const closeErrors = [];
  const closeWarnings = [];
  if (unfinished.length) {
    closeErrors.push({
      code: 'TASK_UNFINISHED',
      label: '任务未完成',
      count: unfinished.length,
      message: `${unfinished.length} 个叶子任务确认进度未达 100%`
    });
  }
  if (acceptance.pending) {
    closeErrors.push({
      code: 'ACCEPTANCE_PENDING',
      label: '待验收任务',
      count: acceptance.pending,
      message: `还有 ${acceptance.pending} 条待验收申请`
    });
  }
  if (running.any) {
    closeErrors.push({
      code: 'APPROVAL_IN_PROGRESS',
      label: '在途审批',
      count: 1,
      message: '项目还有在途的项目变更或结项审批'
    });
  }
  if (issues.blocking) {
    closeWarnings.push({
      code: 'ISSUE_BLOCKING',
      label: '阻塞 Issue',
      count: issues.blocking,
      message: `${issues.blocking} 个阻塞 Issue 未闭环`
    });
  }
  if (milestoneStats.missed) {
    closeWarnings.push({
      code: 'MILESTONE_UNMET',
      label: '里程碑未达成',
      count: milestoneStats.missed,
      message: `${milestoneStats.missed} 个里程碑已到期未达成`
    });
  }
  if (!leaves.length) {
    closeWarnings.push({ code: 'NO_LEAF_TASK', label: '没有叶子任务', count: 0, message: '项目还没有可交付的叶子任务' });
  }
  const permissions = req.actor?.permissions || req.permissions || [];
  const transitions = projectTransitions(req, project, {
    state: {
      status: item.status,
      statusLabel: item.statusLabel,
      subState: item.subState,
      subStateLabel: item.subStateLabel,
      subStateTone: item.subStateTone,
      changeReviewing: Boolean(item.changeReviewing)
    },
    running,
    startup: aggregates.startup.get(projectId) || null,
    tasks,
    blockingIssues: issues.blocking,
    close: { errors: closeErrors, warnings: closeWarnings, acceptancePending: acceptance.pending },
    manager: item.owner === req.actorName || permissions.includes('project:settings'),
    departmentManager: aggregates.managerDepartments.has(Number(project.departmentId)),
    projectManager: Boolean(aggregates.projectManagers.get(projectId)?.has(req.actorName))
  });
  const issueStats = issues;
  const checkin =
    aggregates.checkins.get(projectId) || {
      status: 'not_required',
      periodStart: null,
      periodEnd: null,
      due: null,
      lastAt: null,
      lastBy: null,
      revision: 0,
      conclusion: null
    };
  const statusUpdate = aggregates.statusUpdates.get(projectId);
  const summary = {
    id: item.id,
    code: item.code,
    name: item.name,
    owner: item.owner,
    departmentId: item.departmentId,
    departmentName: item.departmentName,
    status: item.status,
    statusLabel: transitions.statusLabel,
    subState: item.subState,
    subStateLabel: item.subStateLabel,
    subStateTone: item.subStateTone,
    priority: item.priority,
    startDate: item.startDate,
    endDate: item.endDate,
    daysLeft: item.daysLeft,
    progress: {
      confirmed: item.confirmedProgress,
      self: item.selfProgress,
      expected: item.expectedProgress
    },
    health: item.health,
    taskStats: item.taskStats,
    milestoneStats,
    issueStats,
    checkin,
    statusUpdate,
    acceptance,
    activeApproval: running.close
      ? { type: 'projectClose', id: running.close.id, currentNode: running.close.currentStepKey || null }
      : running.change
        ? { type: 'projectChange', id: running.change.id, currentNode: running.changeNodeRole }
        : null,
    nextActions: transitions.nextActions,
    blockers: transitions.blockers,
    warnings: transitions.warnings,
    actions: transitions.actions,
    capabilities: transitions.capabilities,
    version: projectVersionOf(project),
    updatedAt: item.updatedAt,
    archivedAt: item.archivedAt || null
  };
  summary.verdict = verdictOf({
    status: item.status,
    health: item.health,
    progress: item.confirmedProgress,
    expectedProgress: item.expectedProgress,
    daysLeft: item.daysLeft,
    issueStats
  });
  summary.mergedRequirementIds = safeJson(project.mergedRequirementIds, []);
  summary.requirementId = project.requirementId ?? null;
  summary.isLocked = isProjectLocked(project);
  return {
    head: {
      id: item.id,
      code: item.code,
      name: item.name,
      description: item.description,
      goal: item.goal,
      owner: item.owner,
      status: item.status,
      statusLabel: transitions.statusLabel,
      subState: item.subState,
      subStateLabel: item.subStateLabel,
      subStateTone: item.subStateTone,
      priority: item.priority,
      startDate: item.startDate,
      endDate: item.endDate,
      daysLeft: item.daysLeft,
      progress: item.confirmedProgress,
      selfProgress: item.selfProgress,
      confirmedProgress: item.confirmedProgress,
      expectedProgress: item.expectedProgress,
      health: item.health,
      taskStats: item.taskStats,
      departmentId: item.departmentId,
      departmentName: item.departmentName,
      requirementId: project.requirementId ?? null,
      mergedRequirementIds: summary.mergedRequirementIds,
      isLocked: summary.isLocked,
      version: summary.version,
      archivedAt: summary.archivedAt,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    },
    summary,
    capabilities: transitions.capabilities,
    actions: transitions.actions,
    transitions,
    nextActions: transitions.nextActions,
    version: summary.version
  };
}

/**
 * 批量装配：列表、看板、详情头、概览、部门下钻唯一入口。
 * 聚合查询固定 9 条，不随项目数增长；健康度由列表上下文按需批量计算。
 */
export function loadProjectSummaries(req, ids, { date } = {}) {
  const traceStart = sqlTrace.enabled ? sqlCount() : 0;
  const list = Array.from(
    new Set((ids || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))
  );
  const cache = req.__projectSummaryCache || (req.__projectSummaryCache = new Map());
  const missing = list.filter((id) => !cache.has(id));
  if (missing.length) {
    const projectRows = projectRowsByIds(missing, req);
    const items = projectListItemsForRows(req, projectRows);
    if (items.length) {
      const itemById = new Map(items.map((item) => [Number(item.id), item]));
      const milestones = milestoneRowsBatch(missing);
      const tasksByProject = tasksByProjectBatch(missing);
      const aggregates = {
        tasks: tasksByProject,
        issues: issueStatsBatch(missing),
        acceptance: acceptanceStatsBatch(missing),
        milestones: milestoneStatsBatch(tasksByProject, milestones, String(date || toDateStr())),
        checkins: managementCheckinSummaryBatch(projectRows),
        statusUpdates: statusUpdateSummaryBatch(missing),
        approvals: runningApprovalsBatch(missing),
        startup: startupBatch(missing),
        projectManagers: projectManagersBatch(missing),
        managerDepartments: managerDepartmentsOf(req)
      };
      for (const project of projectRows) {
        const item = itemById.get(Number(project.id));
        if (!item) continue;
        cache.set(Number(project.id), assembleSummary(req, item, project, aggregates));
      }
    }
  }
  if (sqlTrace.enabled && req) {
    // 真实语句数：本次装配实际执行（prepare）的 SQL，包含健康度/EVM 批量预取
    req.__summarySqlCount = (req.__summarySqlCount || 0) + (sqlCount() - traceStart);
  }
  return list.map((id) => cache.get(id)).filter(Boolean);
}

/** 单个项目摘要：详情、概览、下钻与批量接口共用同一装配路径 */
export function loadProjectSummary(req, projectId) {
  return loadProjectSummaries(req, [projectId])[0] || null;
}

