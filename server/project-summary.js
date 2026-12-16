import { db } from './db.js';
import { isProjectClosed, safeJson } from './domain.js';
import { toDateStr } from './date.js';
import { projectListItem } from './projects-query.js';
import { projectTransitions, projectVersionOf, runningApprovalsOf } from './project-state-machine.js';
import { isProjectLocked } from './project-change.js';
import { milestoneStats } from './milestone-service.js';
import { statusUpdateSummary } from './status-updates.js';
import { managementCheckinSummary } from './management-checkin-service.js';

/**
 * P2a/P2b 项目读模型（契约 §7.1）：详情头、概览、列表共用同一装配口径。
 * 里程碑与周状态已接入；部门双周点检属于 P2c，暂给稳定占位。
 */

function issueStatsOf(projectId) {
  const today = toDateStr();
  const rows = db
    .prepare('SELECT type, severity, status, dueDate FROM issues WHERE projectId = ?')
    .all(Number(projectId));
  const open = rows.filter((row) => !['resolved', 'closed'].includes(row.status));
  return {
    open: open.length,
    blocking: open.filter((row) => row.type === 'blocker').length,
    overdue: open.filter((row) => row.dueDate && row.dueDate < today).length,
    p0p1: open.filter((row) => ['P0', 'P1'].includes(row.severity)).length
  };
}

function acceptanceStatsOf(projectId) {
  const rows = db
    .prepare(
      `SELECT a.result, COUNT(*) AS count FROM taskAcceptances a
       JOIN tasks t ON t.id = a.taskId WHERE t.projectId = ? GROUP BY a.result`
    )
    .all(Number(projectId));
  const map = Object.fromEntries(rows.map((row) => [row.result, Number(row.count)]));
  return { pending: map.pending || 0, returned: map.returned || 0 };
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

/** 单个项目摘要：列表、详情头、概览、下钻共用；请求内按项目缓存，避免同一页重复装配 */
export function loadProjectSummary(req, projectId) {
  const cache = req.__projectSummaryCache || (req.__projectSummaryCache = new Map());
  const key = Number(projectId);
  if (cache.has(key)) return cache.get(key);
  const item = projectListItem(req, projectId);
  if (!item) return null;
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  const transitions = projectTransitions(req, project);
  const running = runningApprovalsOf(project.id);
  const changeNode = running.change
    ? db
        .prepare(
          "SELECT roleKey FROM projectChangeNodes WHERE changeId = ? AND decision = 'pending' ORDER BY sequence LIMIT 1"
        )
        .get(running.change.id)
    : null;
  const issueStats = issueStatsOf(project.id);
  const acceptance = acceptanceStatsOf(project.id);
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
    milestoneStats: milestoneStats(project.id),
    issueStats,
    // P2c：部门双周点检（最新 revision 与当前周期状态）
    checkin: managementCheckinSummary(project.id),
    statusUpdate: statusUpdateSummary(project.id),
    acceptance,
    activeApproval: running.close
      ? { type: 'projectClose', id: running.close.id, currentNode: running.close.currentStepKey || null }
      : running.change
        ? { type: 'projectChange', id: running.change.id, currentNode: changeNode?.roleKey || null }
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
  const result = {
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
  cache.set(key, result);
  return result;
}
