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
import { checkinPeriodAt, managementCheckinSummaryBatch } from './management-checkin-service.js';
import { ensureHealthDataset } from './health.js';

/**
 * P2a/P2b/P2e 项目读模型（契约 §7.1）：
 * 详情头、概览、列表、看板、部门下钻全部共用 loadProjectSummaries，
 * 聚合查询一次批量装载，查询数不随项目数增长。
 *
 * 验收（P2 架构阻塞 1）：聚合 SQL 真实 ≤10 条——
 * 健康/EVM 输入 8 条批量预取（请求级复用），其余聚合（里程碑/点检/周状态/在途审批/
 * 启动确认/项目经理）合并为 1 条 UNION ALL，经理部门 1 条。
 */

function placeholdersOf(ids) {
  return ids.map(() => '?').join(',');
}

function issueStatsFromRows(rows) {
  // P1.5 口径：活跃 = open + in_progress + reopened；待验证 = resolved；已验证待关闭 = verified
  const stats = {
    open: 0,
    active: 0,
    blocking: 0,
    overdue: 0,
    breached: 0,
    p0p1: 0,
    pendingVerify: 0,
    verified: 0
  };
  const today = toDateStr();
  for (const row of rows || []) {
    if (row.status === 'resolved') stats.pendingVerify += 1;
    if (row.status === 'verified') stats.verified += 1;
    if (!['open', 'in_progress', 'reopened'].includes(row.status)) continue;
    stats.active += 1;
    stats.open += 1;
    if (row.type === 'blocker') stats.blocking += 1;
    if ((row.dueDate && row.dueDate < today) || row.slaStatus === 'breached') stats.overdue += 1;
    if (row.slaStatus === 'breached') stats.breached += 1;
    if (['P0', 'P1'].includes(row.severity)) stats.p0p1 += 1;
  }
  return stats;
}

function acceptanceStatsFromRows(rows) {
  const stats = { pending: 0, returned: 0 };
  for (const row of rows || []) {
    if (row.result === 'pending') stats.pending += 1;
    if (row.result === 'returned') stats.returned += 1;
  }
  return stats;
}

/**
 * 其余聚合一次读取（1 条 SQL）：里程碑、本期点检、周状态、在途变更/结项、变更节点、
 * 启动确认、项目经理。用 kind + json payload 统一成三列，避免逐类一次查询。
 */
function loadAggregateRows(ids, periodStart) {
  const ph = placeholdersOf(ids);
  const rows = db
    .prepare(
      `SELECT 'milestone' AS kind, projectId AS projectId,
              json_object('id', id, 'name', name, 'dueDate', dueDate, 'status', status, 'sortOrder', sortOrder) AS payload
         FROM projectMilestones WHERE projectId IN (${ph})
       UNION ALL
       SELECT 'checkin', projectId,
              json_object('id', id, 'revision', revision, 'createdAt', createdAt, 'checkinBy', checkinBy, 'conclusion', conclusion)
         FROM managementCheckins WHERE periodStart = ? AND projectId IN (${ph})
       UNION ALL
       SELECT 'statusUpdate', projectId,
              json_object('id', id, 'projectId', projectId, 'periodStart', periodStart, 'periodEnd', periodEnd,
                'state', state, 'summary', summary, 'risks', risks, 'nextSteps', nextSteps, 'healthSource', healthSource,
                'narrativeState', narrativeState, 'actor', actor, 'revision', revision, 'createdAt', createdAt, 'updatedAt', updatedAt)
         FROM projectStatusUpdates WHERE projectId IN (${ph})
       UNION ALL
       SELECT 'change', projectId, json_object('id', id, 'code', code, 'status', status, 'projectId', projectId)
         FROM projectChanges WHERE status = 'reviewing' AND projectId IN (${ph})
       UNION ALL
       SELECT 'closeApproval', projectId,
              json_object('id', id, 'flowKey', flowKey, 'status', status, 'currentStepKey', currentStepKey, 'projectId', projectId)
         FROM approvalInstances WHERE flowKey = 'projectClose' AND status = 'running' AND projectId IN (${ph})
       UNION ALL
       SELECT 'changeNode', c.projectId,
              json_object('changeId', n.changeId, 'roleKey', n.roleKey, 'sequence', n.sequence, 'id', n.id)
         FROM projectChangeNodes n JOIN projectChanges c ON c.id = n.changeId
        WHERE n.decision = 'pending' AND c.status = 'reviewing' AND c.projectId IN (${ph})
       UNION ALL
       SELECT 'startup', projectId, json_object('round', round, 'status', status)
         FROM projectStartupConfirmations WHERE projectId IN (${ph})
       UNION ALL
       SELECT 'manager', projectId, json_object('userName', userName)
         FROM projectMembers WHERE role = 'manager' AND projectId IN (${ph})`
    )
    .all(...ids, String(periodStart), ...ids, ...ids, ...ids, ...ids, ...ids, ...ids, ...ids);
  return rows;
}

/** 把合并聚合行还原为各集合；同项目多行按业务口径取最新/首条。 */
function parseAggregateRows(rows, ids) {
  const milestones = new Map(ids.map((id) => [id, []]));
  const checkinLatest = new Map();
  const statusLatest = new Map();
  const startupRows = new Map();
  const managers = new Map();
  const prefetched = { changes: [], closers: [], nodes: [] };
  for (const row of rows) {
    const projectId = Number(row.projectId);
    const payload = safeJson(row.payload, {});
    if (row.kind === 'milestone') {
      milestones.get(projectId)?.push(payload);
    } else if (row.kind === 'checkin') {
      const prev = checkinLatest.get(projectId);
      if (!prev || Number(payload.revision) > Number(prev.revision) ||
        (Number(payload.revision) === Number(prev.revision) && Number(payload.id) > Number(prev.id))) {
        checkinLatest.set(projectId, payload);
      }
    } else if (row.kind === 'statusUpdate') {
      const prev = statusLatest.get(projectId);
      const newer = !prev || String(payload.periodStart) > String(prev.periodStart) ||
        (String(payload.periodStart) === String(prev.periodStart) && Number(payload.revision) >= Number(prev.revision));
      if (newer) statusLatest.set(projectId, payload);
    } else if (row.kind === 'change') {
      prefetched.changes.push(payload);
    } else if (row.kind === 'closeApproval') {
      prefetched.closers.push(payload);
    } else if (row.kind === 'changeNode') {
      prefetched.nodes.push(payload);
    } else if (row.kind === 'startup') {
      if (!startupRows.has(projectId)) startupRows.set(projectId, []);
      startupRows.get(projectId).push(payload);
    } else if (row.kind === 'manager') {
      if (!managers.has(projectId)) managers.set(projectId, new Set());
      managers.get(projectId).add(payload.userName);
    }
  }
  prefetched.changes.sort((a, b) => Number(a.id) - Number(b.id));
  prefetched.closers.sort((a, b) => Number(a.id) - Number(b.id));
  prefetched.nodes.sort((a, b) =>
    Number(a.changeId) - Number(b.changeId) || Number(a.sequence) - Number(b.sequence) || Number(a.id) - Number(b.id)
  );
  const startup = new Map();
  for (const [projectId, list] of startupRows) {
    const round = Math.max(...list.map((row) => Number(row.round) || 0));
    const current = list.filter((row) => Number(row.round) === round);
    if (!current.some((row) => row.status === 'pending')) continue;
    if (current.some((row) => row.status === 'rejected')) continue;
    startup.set(projectId, { round, pending: current.filter((row) => row.status === 'pending').length });
  }
  return { milestones, checkinLatest, statusLatest, startup, managers, prefetched };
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
 * 聚合 SQL 固定 7 条（健康/EVM 预取复用 + 1 条合并聚合 + 经理部门），不随项目数增长。
 */
export function loadProjectSummaries(req, ids, { date } = {}) {
  const traceStart = sqlTrace.enabled ? sqlCount() : 0;
  const list = Array.from(
    new Set((ids || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))
  );
  const cache = req.__projectSummaryCache || (req.__projectSummaryCache = new Map());
  const missing = list.filter((id) => !cache.has(id));
  if (missing.length) {
    const day = String(date || toDateStr());
    const period = checkinPeriodAt(day);
    const projectRows = projectRowsByIds(missing, req);
    const items = projectListItemsForRows(req, projectRows);
    if (items.length) {
      const itemById = new Map(items.map((item) => [Number(item.id), item]));
      // 健康/EVM 输入与任务、Issue、验收共用一次预取；其余聚合合并为 1 条 SQL
      const dataset = ensureHealthDataset(req, missing, day);
      const parsed = parseAggregateRows(loadAggregateRows(missing, period.periodStart), missing);
      const tasksByProject = new Map(missing.map((id) => [id, dataset.tasks.get(id) || []]));
      const aggregates = {
        tasks: tasksByProject,
        issues: new Map(
          missing.map((id) => [id, issueStatsFromRows(dataset.issues.get(id) || [])])
        ),
        acceptance: new Map(
          missing.map((id) => [id, acceptanceStatsFromRows(dataset.acceptances.get(id) || [])])
        ),
        milestones: milestoneStatsBatch(tasksByProject, parsed.milestones, day),
        checkins: managementCheckinSummaryBatch(projectRows, period, parsed.checkinLatest),
        statusUpdates: statusUpdateSummaryBatch(missing, new Date(), parsed.statusLatest),
        approvals: runningApprovalsBatch(missing, parsed.prefetched),
        startup: parsed.startup,
        projectManagers: parsed.managers,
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

