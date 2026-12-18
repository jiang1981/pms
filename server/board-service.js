import { db } from './db.js';
import { addDays, toDateStr } from './date.js';
import {
  assertDepartmentAllowed,
  dataScopeOf,
  departmentIdOf,
  departmentSubtree,
  managedDepartmentIds
} from './data-scope.js';
import { loadProjectSummaries, loadProjectSummary } from './project-summary.js';
import { listMilestones } from './milestone-service.js';
import { projectEarnedValue } from './earned-value.js';
import {
  buildCheckinSnapshot,
  checkinHistory,
  checkinPeriodAt,
  managementCheckinsForExport
} from './management-checkin-service.js';
import { auditWrite } from './audit-write.js';
import { computeProjectHealth } from './health.js';
import { confirmedProgressOf } from './work-progress.js';
import { httpError } from './validate.js';

/**
 * P2c 部门看板（契约 department-board §1–§5）：
 * - 指标、泳道、下钻共用 loadProjectSummary / 里程碑 / Issue / 点检同一口径；
 * - 看板只读，唯一写动作是双周点检（由点检服务负责）；
 * - 默认含下级部门，可切“仅本部门”。
 */

const BOARD_SCOPES = ['all', 'departmentAndSub', 'department'];
const STATUS_LABELS = {
  planning: '规划中',
  in_progress: '进行中',
  on_hold: '已暂停',
  completed: '已完成',
  aborted: '已中止'
};
const HEALTH_LABELS = { green: '健康', yellow: '关注', red: '风险' };

function permissionSet(req) {
  return new Set(req.actor?.permissions || []);
}

function managerDepartmentIds(userId) {
  if (!Number.isInteger(Number(userId))) return [];
  return db
    .prepare('SELECT id FROM departments WHERE managerId = ?')
    .all(Number(userId))
    .map((row) => Number(row.id));
}

function scopeNote(scope, departmentIds, includeSub) {
  if (scope === 'all') {
    return `当前显示${includeSub ? '所选部门及下级' : '所选部门'}（${departmentIds.length} 个部门）`;
  }
  return `当前仅显示${includeSub ? '本部门及下级' : '本部门'}（${departmentIds.length} 个部门）`;
}

/** 看板访问与部门范围：project/self 档位 403；非本部门/下级 403 */
export function resolveBoardScope(req, departmentId, { includeSub = true } = {}) {
  const scope = dataScopeOf(req);
  if (!BOARD_SCOPES.includes(scope)) {
    throw httpError(403, '当前数据范围不支持部门看板', { code: 'BOARD_FORBIDDEN' });
  }
  const permissions = permissionSet(req);
  const canViewAll = scope === 'all';
  const isManager = managerDepartmentIds(req.user?.id).length > 0;
  if (!canViewAll && !permissions.has('board:view') && !isManager) {
    throw httpError(403, '需要部门负责人或看板查看权限', { code: 'BOARD_FORBIDDEN' });
  }
  const mine = departmentIdOf(req.actorName, req.user?.departmentId ?? null);
  let target = departmentId === undefined || departmentId === null || departmentId === '' ? mine : Number(departmentId);
  if (!Number.isInteger(target) || target <= 0) {
    throw httpError(400, '请指定部门', { code: 'INVALID_ARGUMENT', field: 'departmentId' });
  }
  const department = db.prepare('SELECT * FROM departments WHERE id = ?').get(target);
  if (!department) throw httpError(404, '部门不存在', { code: 'DEPARTMENT_NOT_FOUND' });
  assertDepartmentAllowed(req, target);
  // 部门负责人只能看自己负责的部门或下级，不能借 board:view 越权到无关部门。
  // S3.2：可见范围与 managerId 联动——负责人主部门字段指向别处时，仍可查看其管辖部门。
  if (!canViewAll) {
    const allowed = new Set();
    if (mine !== null) {
      allowed.add(Number(mine));
      if (scope === 'departmentAndSub') {
        for (const row of departmentSubtree(mine)) allowed.add(Number(row.id));
      }
    }
    for (const managedId of managedDepartmentIds(req.user?.id)) {
      allowed.add(managedId);
      if (scope === 'departmentAndSub') {
        for (const row of departmentSubtree(managedId)) allowed.add(Number(row.id));
      }
    }
    if (!allowed.has(target)) {
      throw httpError(403, '无权查看其他部门', { code: 'DEPARTMENT_FORBIDDEN' });
    }
  }
  const subtree =
    includeSub && (scope === 'all' || scope === 'departmentAndSub')
      ? departmentSubtree(target).filter((row) => row.status !== 'disabled')
      : [department];
  const departmentIds = Array.from(new Set(subtree.map((row) => Number(row.id))));
  const manager = department.managerId
    ? db.prepare('SELECT name FROM systemUsers WHERE id = ?').get(department.managerId)?.name || null
    : null;
  return {
    department: {
      id: department.id,
      name: department.name,
      parentId: department.parentId ?? null,
      manager,
      status: department.status || 'active'
    },
    departmentIds,
    scope: {
      dataScope: scope,
      departmentIds,
      includeSub: Boolean(includeSub),
      canViewAll,
      note: scopeNote(scope, departmentIds, includeSub)
    },
    canCheckin: managerDepartmentIds(req.user?.id).includes(Number(department.id)),
    target
  };
}

function healthLevel(health) {
  const tone = health?.tone || health?.level;
  if (tone === 'danger' || tone === 'red') return 'red';
  if (tone === 'warning' || tone === 'yellow') return 'yellow';
  if (tone === 'success' || tone === 'green') return 'green';
  return 'neutral';
}

function healthScore(health) {
  return Number(health?.score ?? 0) || 0;
}

function checkinLabel(status) {
  if (status === 'done') return '已点检';
  if (status === 'overdue') return '已逾期';
  if (status === 'due') return '待点检';
  return '无需点检';
}

function taskRiskOf(projectIds) {
  if (!projectIds.length) return { overdue: 0, blocked: 0 };
  const placeholders = projectIds.map(() => '?').join(',');
  // S3a：逾期/阻塞口径不再读可能未回填的 tasks.confirmedProgress 列，
  // 改为与 rollupProject 同一派生函数（验收通过才 100，未验收按计量方式封顶）。
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.status, t.acceptanceStatus, t.measureMethod, t.bacHours, t.acHours,
              t.remainingHours, t.totalCount, t.doneCount, t.dueDate, t.blocked
       FROM tasks t
       WHERE t.projectId IN (${placeholders})
         AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)`
    )
    .all(...projectIds);
  const today = toDateStr();
  let overdue = 0;
  let blocked = 0;
  for (const task of rows) {
    if (task.status === 'done' || confirmedProgressOf(task) >= 100) continue;
    if (task.dueDate && task.dueDate < today) overdue += 1;
    if (Number(task.blocked) === 1) blocked += 1;
  }
  return { overdue, blocked };
}

function bacTotalsBatch(projectIds) {
  if (!projectIds.length) return new Map();
  const placeholders = projectIds.map(() => '?').join(',');
  // S2 / I11：只取 BAC 权重（BAC 为 0 时按估算天数兜底）；进度值统一用 project-summary 的确认进度，
  // 不再读取可能未回填的 tasks.confirmedProgress 列，避免同页出现两个项目进度。
  const rows = db
    .prepare(
      `SELECT t.projectId,
              SUM(MAX(1, CASE WHEN t.bacHours > 0 THEN t.bacHours ELSE COALESCE(t.estimateDays, 1) END)) AS bac
       FROM tasks t
       WHERE t.projectId IN (${placeholders})
         AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)
       GROUP BY t.projectId`
    )
    .all(...projectIds);
  return new Map(
    rows.map((row) => [Number(row.projectId), { bac: Number(row.bac) || 0 }])
  );
}

function issueTotals(projectIds, window = null) {
  if (!projectIds.length) {
    return { open: 0, active: 0, p0p1: 0, overdue: 0, breached: 0, pendingVerify: 0, verified: 0, blocking: 0 };
  }
  const placeholders = projectIds.map(() => '?').join(',');
  const row = db
    .prepare(
      `SELECT type, severity, status, dueDate, createdAt, slaStatus FROM issues WHERE projectId IN (${placeholders})`
    )
    .all(...projectIds);
  const today = toDateStr();
  const inWindow = (item) => {
    if (!window?.applied) return true;
    const date = item.dueDate || String(item.createdAt || '').slice(0, 10);
    return Boolean(date) && date >= window.from && date <= window.to;
  };
  // P1.5 口径：活跃含 reopened；待验证 = resolved；已验证待关闭 = verified；逾期含 SLA
  const activeStatuses = ['open', 'in_progress', 'reopened'];
  const active = row.filter((item) => activeStatuses.includes(item.status) && inWindow(item));
  const isBreached = (item) => item.slaStatus === 'breached';
  return {
    open: row.filter((item) => item.status === 'open' && inWindow(item)).length,
    active: active.length,
    p0p1: active.filter((item) => ['P0', 'P1'].includes(item.severity)).length,
    overdue: active.filter((item) => (item.dueDate && item.dueDate < today) || isBreached(item)).length,
    breached: active.filter(isBreached).length,
    pendingVerify: row.filter((item) => item.status === 'resolved' && inWindow(item)).length,
    verified: row.filter((item) => item.status === 'verified' && inWindow(item)).length,
    blocking: active.filter((item) => item.type === 'blocker').length
  };
}

function acceptanceTotals(projectIds, window = null) {
  if (!projectIds.length) return { pending: 0, projects: 0 };
  const placeholders = projectIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT a.result, a.appliedAt, t.projectId FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId
       WHERE t.projectId IN (${placeholders})`
    )
    .all(...projectIds);
  const inWindow = (row) => {
    if (!window?.applied) return true;
    const date = String(row.appliedAt || '').slice(0, 10);
    return Boolean(date) && date >= window.from && date <= window.to;
  };
  const pending = rows.filter((row) => row.result === 'pending' && inWindow(row));
  return { pending: pending.length, projects: new Set(pending.map((row) => row.projectId)).size };
}

function milestoneTotals(projectIds, window = null) {
  if (!projectIds.length) return { achieved: 0, missed: 0, rate: null, dueSoon: 0 };
  const placeholders = projectIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT status, dueDate FROM projectMilestones
       WHERE projectId IN (${placeholders}) AND status != 'cancelled'`
    )
    .all(...projectIds)
    .filter((row) => {
      if (!window?.applied) return true;
      return Boolean(row.dueDate) && row.dueDate >= window.from && row.dueDate <= window.to;
    });
  const achieved = rows.filter((row) => row.status === 'achieved').length;
  const today = toDateStr();
  const soon = toDateStr(addDays(today, 14));
  const missed = rows.filter(
    (row) => row.status === 'missed' || (row.dueDate && row.dueDate < today && row.status !== 'achieved')
  ).length;
  const dueSoon = rows.filter(
    (row) => row.dueDate && row.dueDate >= today && row.dueDate <= soon && row.status !== 'achieved'
  ).length;
  return {
    achieved,
    missed,
    rate: achieved + missed > 0 ? Number((achieved / (achieved + missed)).toFixed(2)) : null,
    dueSoon
  };
}

function checkinCoverage(baseSummaries, period) {
  const active = baseSummaries.filter((item) => ['planning', 'in_progress', 'on_hold'].includes(item.status));
  const done = active.filter((item) => item.checkin?.status === 'done');
  const overdue = active.filter((item) => item.checkin?.status === 'overdue');
  return {
    coverage: active.length ? Number((done.length / active.length).toFixed(2)) : null,
    done: done.length,
    due: active.filter((item) => item.checkin?.status === 'due').length,
    overdue: overdue.length,
    total: active.length,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    checkinDue: period.checkinDue
  };
}

function statusUpdateCoverage(baseSummaries) {
  const active = baseSummaries.filter((item) => ['planning', 'in_progress', 'on_hold'].includes(item.status));
  const done = active.filter((item) => item.statusUpdate?.latestState);
  return { coverage: active.length ? Number((done.length / active.length).toFixed(2)) : null, done: done.length };
}

function filterSummaries(summaries, query) {
  let rows = summaries;
  if (query.owner) rows = rows.filter((item) => item.owner === query.owner);
  if (query.status.length) rows = rows.filter((item) => query.status.includes(item.status));
  if (query.health) rows = rows.filter((item) => healthLevel(item.health) === query.health);
  if (query.mineCheckin) {
    rows = rows.filter(
      (item) => ['due', 'overdue'].includes(item.checkin?.status) && item.status !== 'completed' && item.status !== 'aborted'
    );
  }
  if (query.q) {
    const word = query.q.toLowerCase();
    rows = rows.filter(
      (item) =>
        String(item.name || '').toLowerCase().includes(word) ||
        String(item.code || '').toLowerCase().includes(word) ||
        String(item.owner || '').toLowerCase().includes(word)
    );
  }
  return rows;
}

function parseStatus(query) {
  const raw = String(query.status || '').trim();
  return raw ? raw.split(',').filter((item) => STATUS_LABELS[item]) : [];
}

function sortSummaries(rows, sort) {
  const attentionRank = { red: 0, yellow: 1, green: 2, neutral: 3 };
  const sorted = [...rows];
  if (sort === 'dueDate') {
    sorted.sort((a, b) => String(a.endDate || '9999').localeCompare(String(b.endDate || '9999')));
  } else if (sort === 'progress') {
    sorted.sort((a, b) => Number(a.progress?.confirmed || 0) - Number(b.progress?.confirmed || 0));
  } else if (sort === 'updatedAt') {
    sorted.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  } else {
    sorted.sort((a, b) => {
      const rank = attentionRank[healthLevel(a.health)] - attentionRank[healthLevel(b.health)];
      if (rank !== 0) return rank;
      const overdue = Number(a.daysLeft ?? 9999) - Number(b.daysLeft ?? 9999);
      if (overdue !== 0) return overdue;
      return Number(a.progress?.confirmed || 0) - Number(b.progress?.confirmed || 0);
    });
  }
  return sorted;
}

function cardOf(item) {
  const milestone = item.milestoneStats || {};
  return {
    id: item.id,
    code: item.code,
    name: item.name,
    departmentId: item.departmentId,
    departmentName: item.departmentName,
    owner: item.owner,
    status: item.status,
    statusLabel: item.statusLabel || STATUS_LABELS[item.status] || item.status,
    subState: item.subState,
    progress: {
      confirmed: Number(item.progress?.confirmed || 0),
      self: Number(item.progress?.self || 0),
      expected: Number(item.progress?.expected || 0)
    },
    health: {
      score: healthScore(item.health),
      level: healthLevel(item.health),
      label: HEALTH_LABELS[healthLevel(item.health)] || '未评估'
    },
    milestone: {
      total: Number(milestone.total || 0),
      achieved: Number(milestone.achieved || 0),
      nextDueDate: milestone.nextDueDate || null,
      nextName: milestone.nextName || null
    },
    checkin: {
      status: item.checkin?.status || 'not_required',
      statusLabel: checkinLabel(item.checkin?.status),
      lastAt: item.checkin?.lastAt || null,
      lastBy: item.checkin?.lastBy || null,
      due: item.checkin?.due || null
    },
    issue: item.issueStats || { open: 0, p0p1: 0, overdue: 0, blocking: 0 },
    statusUpdate: {
      state: item.statusUpdate?.latestState || null,
      summary: item.statusUpdate?.latestSummary || '',
      updatedAt: item.statusUpdate?.updatedAt || null,
      due: Boolean(item.statusUpdate?.due),
      overdue: Boolean(item.statusUpdate?.overdue)
    },
    nextAction: item.nextActions?.[0] || null,
    daysLeft: item.daysLeft ?? null,
    endDate: item.endDate || null,
    updatedAt: item.updatedAt,
    version: item.version,
    summary: item
  };
}

function groupLanes(rows, groupBy) {
  if (groupBy === 'owner') {
    const groups = new Map();
    for (const item of rows) {
      const key = item.owner || '未指派';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    return [...groups.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([key, items]) => ({ key: `owner:${key}`, label: key, count: items.length, items }));
  }
  return Object.keys(STATUS_LABELS)
    .filter((status) => rows.some((item) => item.status === status))
    .map((status) => {
      const items = rows.filter((item) => item.status === status);
      return { key: status, label: STATUS_LABELS[status], count: items.length, items };
    });
}

/**
 * 时间窗（契约 department-board §2/§3.1）：
 * current=当前双周（不过滤、仅回显）；30/60/90 按今天回溯；custom 需 from/to。
 * 只影响时间相关指标（里程碑 / Issue / 验收）。
 */
function parseWindow(query, period, today) {
  const key = String(query.window || 'current').trim() || 'current';
  if (!['current', '30', '60', '90', 'custom'].includes(key)) {
    throw httpError(400, 'window 只支持 current / 30 / 60 / 90 / custom', {
      code: 'INVALID_WINDOW',
      field: 'window'
    });
  }
  if (key === 'current') {
    return { key, from: period.periodStart, to: period.periodEnd, applied: false };
  }
  if (key === 'custom') {
    const from = String(query.from || '');
    const to = String(query.to || '');
    const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value);
    if (!valid(from) || !valid(to) || from > to) {
      throw httpError(400, 'window=custom 需要合法的 from/to（YYYY-MM-DD，from ≤ to）', {
        code: 'INVALID_WINDOW',
        field: 'from'
      });
    }
    return { key, from, to, applied: true };
  }
  const days = Number(key);
  return { key, from: toDateStr(addDays(today, -(days - 1))), to: today, applied: true };
}

/** 部门看板主查询：一次装配指标与泳道，保证同源 */
export function buildDepartmentBoard(req, departmentId, query = {}) {
  const includeSub = String(query.includeSub ?? '1') !== '0';
  const access = resolveBoardScope(req, departmentId, { includeSub });
  const today = toDateStr();
  const period = checkinPeriodAt(query.period || today);
  const window = parseWindow(query, period, today);
  const activeStatuses = ['planning', 'in_progress', 'on_hold', 'completed', 'aborted'];
  const placeholders = access.departmentIds.map(() => '?').join(',');
  const projectRows = db
    .prepare(
      `SELECT id FROM projects
       WHERE departmentId IN (${placeholders}) AND archivedAt IS NULL AND status IN (${activeStatuses.map(() => '?').join(',')})
       ORDER BY id`
    )
    .all(...access.departmentIds, ...activeStatuses);

  const baseSummaries = loadProjectSummaries(req, projectRows.map((row) => Number(row.id)))
    .filter(Boolean)
    .map((summary) => ({ ...summary.summary, head: summary.head }));

  const queryNorm = {
    owner: String(query.owner || '').trim(),
    status: parseStatus(query),
    health: ['green', 'yellow', 'red'].includes(String(query.health || '')) ? String(query.health) : '',
    mineCheckin: String(query.mineCheckin || '0') === '1',
    q: String(query.q || '').trim()
  };
  const filtered = filterSummaries(baseSummaries, queryNorm);
  const sorted = sortSummaries(filtered, String(query.sort || 'attention'));
  const laneSize = Math.min(Math.max(Number(query.laneSize) || 20, 1), 50);
  const lanes = groupLanes(sorted, query.groupBy === 'owner' ? 'owner' : 'status').map((lane) => ({
    key: lane.key,
    label: lane.label,
    count: lane.count,
    hasMore: lane.items.length > laneSize,
    items: lane.items.slice(0, laneSize).map(cardOf)
  }));

  const active = filtered.filter((item) => ['planning', 'in_progress', 'on_hold'].includes(item.status));
  const inProgress = filtered.filter((item) => item.status === 'in_progress');
  const overdueActive = inProgress.filter((item) => item.endDate && item.endDate < toDateStr());
  const statusCounts = Object.fromEntries(activeStatuses.map((status) => [status, 0]));
  for (const item of filtered) statusCounts[item.status] = (statusCounts[item.status] || 0) + 1;

  const bacMap = bacTotalsBatch(filtered.map((item) => Number(item.id)));
  const weighted = (() => {
    let bac = 0;
    let confirmed = 0;
    for (const item of filtered) {
      const totals = bacMap.get(Number(item.id)) || { bac: 0 };
      if (!totals.bac) continue;
      bac += totals.bac;
      confirmed += Number(item.progress?.confirmed || 0) * totals.bac;
    }
    return bac > 0 ? Math.round(confirmed / bac) : null;
  })();
  const buckets = [0, 0, 0, 0, 0];
  for (const item of filtered) {
    const value = Number(item.progress?.confirmed || 0);
    const index = value <= 25 ? 0 : value <= 50 ? 1 : value <= 75 ? 2 : value < 100 ? 3 : 4;
    buckets[index] += 1;
  }
  const riskTop = filtered
    .filter((item) => ['red', 'yellow'].includes(healthLevel(item.health)))
    .sort((a, b) => healthScore(a.health) - healthScore(b.health))
    .slice(0, 5)
    .map((item) => ({
      id: item.id,
      code: item.code,
      name: item.name,
      level: healthLevel(item.health),
      score: healthScore(item.health)
    }));
  const projectIds = filtered.map((item) => item.id);
  const milestone = milestoneTotals(projectIds, window);
  const checkins = checkinCoverage(filtered, period);
  const issues = issueTotals(projectIds, window);
  const acceptance = acceptanceTotals(projectIds, window);
  const statusCoverage = statusUpdateCoverage(filtered);
  const tasks = taskRiskOf(projectIds);
  const projectPlaceholders = projectIds.map(() => '?').join(',');
  const freshness = projectIds.length
    ? db
        .prepare(
          `SELECT MAX(value) AS latest FROM (
             SELECT MAX(updatedAt) AS value FROM projects WHERE id IN (${projectPlaceholders})
             UNION ALL SELECT MAX(updatedAt) FROM tasks WHERE projectId IN (${projectPlaceholders})
             UNION ALL SELECT MAX(updatedAt) FROM issues WHERE projectId IN (${projectPlaceholders})
           )`
        )
        .get(...projectIds, ...projectIds, ...projectIds)
    : { latest: null };
  const generatedAt = new Date().toISOString();

  const board = {
    department: access.department,
    scope: access.scope,
    period: {
      start: period.periodStart,
      end: period.periodEnd,
      cycle: 'biweekly',
      checkinDue: period.checkinDue,
      overdue: period.overdue,
      active: period.active
    },
    metrics: {
      projects: {
        total: filtered.length,
        planning: statusCounts.planning,
        in_progress: statusCounts.in_progress,
        on_hold: statusCounts.on_hold,
        completed: statusCounts.completed,
        aborted: statusCounts.aborted,
        active: active.length
      },
      onTimeRate: inProgress.length
        ? Number(((inProgress.length - overdueActive.length) / inProgress.length).toFixed(2))
        : null,
      risk: { red: filtered.filter((item) => healthLevel(item.health) === 'red').length, yellow: filtered.filter((item) => healthLevel(item.health) === 'yellow').length, top: riskTop },
      progress: { weighted, buckets },
      milestones: milestone,
      checkins,
      issues,
      acceptance,
      statusUpdate: statusCoverage,
      tasks,
      generatedAt,
      window: { key: window.key, from: window.from, to: window.to, applied: window.applied },
      basis: 'filtered',
      filtered: Boolean(queryNorm.owner || queryNorm.status.length || queryNorm.health || queryNorm.mineCheckin || queryNorm.q),
      freshness: freshness?.latest || null
    },
    lanes,
    query: {
      departmentId: access.target,
      includeSub,
      status: queryNorm.status,
      health: queryNorm.health || null,
      owner: queryNorm.owner || null,
      mineCheckin: queryNorm.mineCheckin ? 1 : 0,
      q: queryNorm.q,
      window: window.key,
      groupBy: query.groupBy === 'owner' ? 'owner' : 'status',
      sort: String(query.sort || 'attention')
    },
    capabilities: { recordCheckin: access.canCheckin, export: true },
    generatedAt
  };
  // 导出走完整筛选结果，不受泳道分页截断影响；不进入 API JSON
  Object.defineProperty(board, 'allRows', { value: sorted, enumerable: false });
  return board;
}

/** 下钻抽屉：一次返回项目快照、健康、EVM、Issue、里程碑、点检、周状态与链路 */
export function buildBoardProjectDrill(req, departmentId, projectId, { includeSub = true } = {}) {
  const access = resolveBoardScope(req, departmentId, { includeSub });
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project || !project.departmentId || !access.departmentIds.includes(Number(project.departmentId))) {
    throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  }
  const loaded = loadProjectSummary(req, project.id);
  if (!loaded) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  const summary = loaded.summary;
  const evm = projectEarnedValue(project.id);
  const issueRows = db
    .prepare('SELECT * FROM issues WHERE projectId = ? ORDER BY updatedAt DESC')
    .all(project.id);
  // P1.5 口径：活跃含 reopened，resolved 只算待验证，不重复计已关闭
  const activeStatuses = ['open', 'in_progress', 'reopened'];
  const open = issueRows.filter((row) => activeStatuses.includes(row.status));
  const breached = open.filter((row) => row.slaStatus === 'breached');
  const issues = {
    counts: {
      active: open.length,
      open: issueRows.filter((row) => row.status === 'open').length,
      in_progress: issueRows.filter((row) => row.status === 'in_progress').length,
      reopened: issueRows.filter((row) => row.status === 'reopened').length,
      pendingVerify: issueRows.filter((row) => row.status === 'resolved').length,
      verified: issueRows.filter((row) => row.status === 'verified').length,
      closed: issueRows.filter((row) => row.status === 'closed').length,
      p0p1: open.filter((row) => ['P0', 'P1'].includes(row.severity)).length,
      overdue: open.filter((row) => (row.dueDate && row.dueDate < toDateStr()) || row.slaStatus === 'breached').length,
      breached: breached.length
    },
    recent: issueRows.slice(0, 5).map((row) => ({
      id: row.id,
      code: row.code,
      title: row.title,
      severity: row.severity,
      status: row.status
    }))
  };
  const milestoneList = listMilestones(project.id);
  const milestones = {
    summary: summary.milestoneStats,
    items: milestoneList.items.slice(0, 5)
  };
  const checkins = {
    status: summary.checkin?.status || 'not_required',
    due: summary.checkin?.due || checkinPeriodAt().checkinDue,
    recent: checkinHistory(project.id, 3)
  };
  const requirementIds = [project.requirementId, ...(summary.mergedRequirementIds || [])].filter(
    (id) => Number.isInteger(Number(id)) && Number(id) > 0
  );
  const requirements = requirementIds.length
    ? db
        .prepare(
          `SELECT id, code, title FROM requirements WHERE id IN (${requirementIds.map(() => '?').join(',')})`
        )
        .all(...requirementIds.map(Number))
    : [];
  const versions = db
    .prepare('SELECT id, version, status FROM softwareVersions WHERE projectId = ? ORDER BY id DESC LIMIT 5')
    .all(project.id);
  const snapshot = buildCheckinSnapshot(req, project);
  return {
    project: {
      id: summary.id,
      code: summary.code,
      name: summary.name,
      owner: summary.owner,
      status: summary.status,
      subState: summary.subState,
      progress: summary.progress,
      daysLeft: summary.daysLeft,
      version: summary.version,
      summary
    },
    health: {
      ...summary.health,
      level: healthLevel(summary.health),
      reasons: summary.health?.reasons || summary.blockers || [],
      dimensions: computeProjectHealth(project.id)?.dimensions || summary.health?.dimensions || []
    },
    evm: evm
      ? {
          bac: evm.bac,
          ac: evm.ac,
          pv: evm.pv,
          ev: evm.ev,
          spi: evm.spi,
          cpi: evm.cpi,
          eac: evm.eac,
          forecastFinishDate: evm.forecastFinishDate
        }
      : null,
    issues,
    milestones,
    checkins,
    statusUpdate: summary.statusUpdate,
    links: {
      requirements,
      versions,
      issues: { count: issueRows.length }
    },
    currentSnapshot: snapshot,
    capabilities: {
      recordCheckin: access.canCheckin && !['completed', 'aborted'].includes(summary.status),
      openProject: true
    }
  };
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvLine(values) {
  return values.map(csvCell).join(',');
}

/** CSV 导出：projects / checkins / metrics，带口径行与 BOM；>5000 行拒绝 */
/** 导出上限：默认 5000，可在 appConfig 调整（仅运维口径，不参与前端计算） */
function maxExportRows() {
  const row = db.prepare("SELECT value FROM appConfig WHERE key = 'boardExportMaxRows'").get();
  const value = Number(row?.value);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 5000;
}

export function exportDepartmentBoard(req, departmentId, query = {}) {
  const type = ['projects', 'checkins', 'metrics'].includes(String(query.type)) ? String(query.type) : 'projects';
  const board = buildDepartmentBoard(req, departmentId, query);
  let header = [];
  let rows = [];
  let name = '';
  if (type === 'projects') {
    name = '项目清单';
    header = ['编号', '名称', '部门', '负责人', '状态', '子状态', '确认进度', '自报进度', '计划进度', '健康分', '健康档', '任务完成/总数', '里程碑达成/总数', '最近点检状态', 'Issue 未闭环', 'P0/P1', '剩余天数', '更新时间'];
    rows = board.allRows.map(cardOf).map((item) => [
        item.code,
        item.name,
        item.departmentName,
        item.owner,
        item.statusLabel,
        item.subState || '',
        item.progress.confirmed,
        item.progress.self,
        item.progress.expected,
        item.health.score,
        item.health.label,
        `${item.summary.taskStats?.done ?? 0}/${item.summary.taskStats?.total ?? 0}`,
        `${item.milestone.achieved}/${item.milestone.total}`,
        item.checkin.statusLabel,
        item.issue.open,
        item.issue.p0p1,
        item.daysLeft ?? '',
        item.updatedAt
      ]);
  } else if (type === 'checkins') {
    name = '点检清单';
    header = ['项目编号', '项目名称', '周期起', '周期止', '结论', '健康分', '确认进度', '里程碑达成', 'Issue 未闭环', '风险', '行动项', '下一步', '点检人', '点检时间', 'revision'];
    // 导出完整筛选结果（不做 100 行分页截断），超过 appConfig 上限才 413
    const records = managementCheckinsForExport({
      departmentId: board.department.id,
      projectId: query.projectId || null,
      periodStart: query.periodStart || board.period.start
    });
    const projectIds = Array.from(
      new Set(records.map((item) => Number(item.projectId)).filter((id) => Number.isInteger(id) && id > 0))
    );
    const projectById = new Map(
      (projectIds.length
        ? db
            .prepare(
              `SELECT id, code, name FROM projects WHERE id IN (${projectIds.map(() => '?').join(',')})`
            )
            .all(...projectIds)
        : []
      ).map((row) => [Number(row.id), row])
    );
    rows = records.map((item) => {
      const project = projectById.get(Number(item.projectId)) || {};
      return [
        project.code || '',
        project.name || '',
        item.periodStart,
        item.periodEnd,
        item.conclusionLabel,
        item.healthSnapshot?.score ?? '',
        item.progressSnapshot?.confirmed ?? '',
        `${item.milestoneSnapshot?.achieved ?? 0}/${item.milestoneSnapshot?.total ?? 0}`,
        item.issueSnapshot?.open ?? '',
        item.risks,
        item.actions,
        item.nextSteps,
        item.checkinBy,
        item.createdAt,
        item.revision
      ];
    });
  } else {
    name = '指标';
    header = ['指标键', '名称', '值', '口径'];
    const metrics = board.metrics;
    // 百分比字段与页面 pct() 同格式；列名与页面指标卡一一对应（P2）
    const percentText = (value) =>
      value === null || value === undefined ? '—' : `${Math.round(Number(value) * 100)}%`;
    rows = [
      ['projects.total', '项目数', metrics.projects.total, `当前筛选范围内项目总数；活跃 ${metrics.projects.active}`],
      ['onTimeRate', '按期率', percentText(metrics.onTimeRate), '1-逾期进行中/进行中'],
      ['risk.red', '红灯项目', metrics.risk.red, '健康度为风险（红）'],
      ['milestones.rate', '里程碑达成率', percentText(metrics.milestones.rate), '达成/(达成+延期)'],
      ['checkins.coverage', '点检覆盖率', percentText(metrics.checkins.coverage), '本周期已点检/活跃项目'],
      ['issues.active', '未闭环 Issue', metrics.issues.active, 'open + 进行中 + 重开'],
      ['progress.weighted', '平均确认进度', metrics.progress.weighted === null ? '—' : `${metrics.progress.weighted}%`, '叶子任务 BAC 加权确认进度；人群=范围内全部项目（含已完成/已终止），与驾驶舱、项目详情同口径'],
      ['acceptance.pending', '验收积压', metrics.acceptance.pending, 'pending 验收数'],
      ['tasks.risk', '任务风险', metrics.tasks.overdue + metrics.tasks.blocked, `逾期 ${metrics.tasks.overdue} · 阻塞 ${metrics.tasks.blocked}`],
      ['statusUpdate.coverage', '周状态覆盖率', percentText(metrics.statusUpdate.coverage), '本周已更新/活跃项目']
    ];
  }
  const limit = maxExportRows();
  if (rows.length > limit) {
    throw httpError(413, `导出行数超过 ${limit}，请收窄筛选`, {
      code: 'EXPORT_TOO_LARGE',
      details: { rows: rows.length, limit }
    });
  }
  const stamp = board.metrics.generatedAt;
  const note = `# 口径：${board.scope.note}，数据截至 ${stamp}；本文件由 PMS 导出`;
  const body = `\uFEFF${[note, csvLine(header), ...rows.map(csvLine)].join('\n')}`;
  auditWrite({
    actor: req.actorName || 'system',
    actorId: req.user?.id ?? null,
    actorType: 'user',
    action: 'board_export',
    entityType: 'department',
    entityId: board.department.id,
    target: board.department.name,
    detail: `导出部门看板 ${type}，${rows.length} 行`,
    after: { type, rows: rows.length, query: board.query },
    requestId: req.context?.requestId || '',
    ip: req.context?.ip || ''
  });
  return { body, name, type, rows: rows.length, board };
}
