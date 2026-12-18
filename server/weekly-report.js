import crypto from 'node:crypto';
import { db, configValue } from './db.js';
import { assigneesOf, leafTasks, safeJson } from './domain.js';
import { rollupProject } from './work-progress.js';
import { can, canManageProject, normalizeDataScope, DEFAULT_DATA_SCOPE } from './rbac.js';
import { isProjectVisibleTo, relatedProjectMap } from './data-scope.js';
import { projectVersionOf } from './project-state-machine.js';
import { auditWrite, contextOf, emitActivity } from './audit-write.js';
import { dispatchNotification } from './notification-service.js';
import { computeProjectHealth } from './health.js';
import { httpError } from './validate.js';
import {
  WEEKLY_DEFAULT_ANCHOR,
  addDays,
  currentPeriod,
  isPeriodClosed,
  lastCompletedPeriod,
  normalizeCycle,
  periodAt,
  periodByKey,
  periodOptions,
  periodWindow,
  previousPeriod,
  shanghaiDateStr,
  shanghaiNowIso
} from './weekly-period.js';

/**
 * P3 周报（契约 §4–§8）：
 * - 周报是只读汇总 + 责任人确认，唯一人工输入是叙事字段；
 * - 生成幂等：同输入 skipped，草稿输入变化 revision+1，非草稿不自动改；
 * - 状态机 draft → pending_confirm → confirmed → locked，重开 revision+1；
 * - 全流程写 activityEvents + systemAuditLogs，通知走 P1 通道。
 * 本模块不写任务、不改项目、不重算进度。
 */

const SECTIONS = ['completed', 'delayed', 'blocked', 'acceptance', 'issues', 'milestones', 'risks', 'carryOver'];
const SECTION_LABELS = {
  completed: '本周完成',
  delayed: '延期与风险节点',
  blocked: '阻塞',
  acceptance: '验收',
  issues: 'Issue',
  milestones: '里程碑',
  risks: '风险与健康',
  carryOver: '上期结转'
};
const OPEN_ISSUE_STATUSES = ['open', 'in_progress', 'reopened'];
const ACTIVE_PROJECT_STATUSES = ['in_progress', 'on_hold'];
const MAX_TEXT = 4000;

function cfg(key, fallback) {
  const value = configValue(key, fallback);
  return value === undefined || value === null || value === '' ? fallback : value;
}

function nowIso() {
  return new Date().toISOString();
}

function todayStr(now = new Date()) {
  return shanghaiDateStr(now);
}

function localDateOf(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso).slice(0, 10) : shanghaiDateStr(date);
}

function projectRow(projectId) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
}

/** 项目周期配置：项目列优先，其次 appConfig 默认值 */
export function projectCycleOf(project) {
  const fallbackCycle = normalizeCycle(cfg('weeklyReportDefaultCycle', 'weekly'));
  const fallbackAnchor = cfg('weeklyReportBiweeklyAnchor', WEEKLY_DEFAULT_ANCHOR);
  const cycle = normalizeCycle(project?.reportCycle, fallbackCycle);
  const anchor = project?.reportCycleAnchor || fallbackAnchor;
  return { cycle, anchor };
}

function periodOfProject(project, { periodKey, periodStart } = {}) {
  const options = projectCycleOf(project);
  if (periodKey) {
    const period = periodByKey(periodKey, options);
    if (!period) throw httpError(400, '周期键不合法或与项目周期不匹配', { code: 'WEEKLY_PERIOD_INVALID' });
    return period;
  }
  if (periodStart) {
    const period = periodAt(periodStart, options);
    if (!period) throw httpError(400, '周期起始日不合法', { code: 'WEEKLY_PERIOD_INVALID' });
    return period;
  }
  return lastCompletedPeriod(new Date(), options);
}

function actorOf(req) {
  if (!req) return { name: '系统', id: null, permissions: [], dataScope: 'all', departmentId: null };
  const base = req.actor || {};
  return {
    ...base,
    id: req.user?.id ?? base.id ?? null,
    name: req.actorName || base.name || '系统',
    departmentId: req.user?.departmentId ?? base.departmentId ?? null
  };
}

function auditOf(req, action, entityId, detail, before, after) {
  const context = contextOf(req, req?.actorName ? {} : { actor: '系统', actorType: 'system' });
  return auditWrite({
    ...context,
    action,
    entityType: 'weeklyReports',
    entityId: String(entityId ?? ''),
    detail,
    before,
    after
  });
}

function notifyRecipients(recipients, { kind, title, body, link, sender = '周报系统' }) {
  const list = Array.from(new Set((recipients || []).filter(Boolean)));
  if (!list.length) return;
  dispatchNotification({ recipients: list, channels: ['inbox'], kind, title, body, link, sender });
}

/** 周报可见：all 全量；其余按项目可见性；草稿仅项目相关人可见 */
export function canViewWeeklyReport(actor, report) {
  const scope = normalizeDataScope(actor?.dataScope, DEFAULT_DATA_SCOPE);
  if (scope === 'all') return true;
  if (!report) return false;
  if (!isProjectVisibleTo(actor, report.projectId)) return false;
  if (report.status !== 'draft') return true;
  // 草稿是工作稿：只有项目负责人、项目成员或任务责任人可见（契约 D11）
  const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(report.projectId);
  if (project?.owner === actor.name) return true;
  if (db.prepare('SELECT 1 FROM projectMembers WHERE projectId = ? AND userName = ?').get(report.projectId, actor.name)) {
    return true;
  }
  const tasks = db.prepare('SELECT assignee, assignees FROM tasks WHERE projectId = ?').all(report.projectId);
  return tasks.some((task) => assigneesOf(task).includes(actor.name));
}

function canManage(actor, project) {
  if (!actor || !project) return false;
  if (can(actor, 'weekly:admin')) return true;
  if (can(actor, 'weekly:manage')) return true;
  return canManageProject(actor, project);
}

export function reportView(row) {
  if (!row) return null;
  const department = row.departmentId
    ? db.prepare('SELECT id, name FROM departments WHERE id = ?').get(row.departmentId)
    : null;
  const project = db.prepare('SELECT id, code, name, owner, departmentId FROM projects WHERE id = ?').get(row.projectId);
  return {
    ...row,
    periodType: row.periodType,
    isCurrent: Boolean(row.isCurrent),
    narrativeMeta: safeJson(row.narrativeMeta, {}),
    statsSnapshot: safeJson(row.statsSnapshot, {}),
    department: department ? { id: Number(department.id), name: department.name } : null,
    projectCode: project?.code || '',
    projectName: project?.name || '',
    projectOwner: project?.owner || ''
  };
}

function confirmationStats(reportId, revision) {
  const rows = db
    .prepare('SELECT status FROM weeklyReportConfirmations WHERE reportId = ? AND revision = ?')
    .all(reportId, revision);
  const confirmed = rows.filter((row) => row.status === 'confirmed').length;
  const objected = rows.filter((row) => row.status === 'objected').length;
  const pending = rows.filter((row) => row.status === 'pending').length;
  return { total: rows.length, confirmed, objected, pending };
}

function openObjections(reportId, revision) {
  return db
    .prepare(
      "SELECT * FROM weeklyReportObjections WHERE reportId = ? AND revision = ? AND status = 'open' ORDER BY id"
    )
    .all(reportId, revision);
}

function itemRows(reportId, revision) {
  return db
    .prepare('SELECT * FROM weeklyReportItems WHERE reportId = ? AND revision = ? ORDER BY sortOrder, id')
    .all(reportId, revision)
    .map((row) => ({
      ...row,
      link: row.linkType ? { type: row.linkType, id: row.linkId, label: row.title } : null,
      snapshot: safeJson(row.snapshot, {})
    }));
}

function confirmationRows(reportId, revision) {
  return db
    .prepare(
      'SELECT userId, userName, role, status, confirmedAt, objectionId, note FROM weeklyReportConfirmations WHERE reportId = ? AND revision = ? ORDER BY id'
    )
    .all(reportId, revision);
}

function objectionRows(reportId, revision) {
  return db
    .prepare('SELECT * FROM weeklyReportObjections WHERE reportId = ? AND revision = ? ORDER BY id')
    .all(reportId, revision);
}

/** 周报条目 100% 可回溯：linkType/linkId 由生成时写入，详情原样返回 */
export function weeklyReportDetail(id, { revision = null, req = null } = {}) {
  const row = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(Number(id));
  if (!row) throw httpError(404, '周报不存在或不可见', { code: 'WEEKLY_NOT_FOUND' });
  // 详情默认展示该周期的最新版本；显式传 revision 才切历史
  const current =
    db
      .prepare('SELECT * FROM weeklyReports WHERE projectId = ? AND periodKey = ? AND isCurrent = 1')
      .get(row.projectId, row.periodKey) || row;
  const base = revision === null || revision === undefined || revision === '' ? current : row;
  if (req && !canViewWeeklyReport(actorOf(req), base)) {
    throw httpError(404, '周报不存在或不可见', { code: 'WEEKLY_NOT_FOUND' });
  }
  const targetRevision =
    revision === null || revision === undefined || revision === ''
      ? Number(base.revision)
      : Number(revision);
  const version =
    targetRevision === Number(base.revision)
      ? base
      : db
          .prepare('SELECT * FROM weeklyReports WHERE projectId = ? AND periodKey = ? AND revision = ?')
          .get(base.projectId, base.periodKey, targetRevision);
  if (!version) throw httpError(404, '该版本不存在', { code: 'WEEKLY_NOT_FOUND' });
  if (req && !canViewWeeklyReport(actorOf(req), version)) {
    throw httpError(404, '周报不存在或不可见', { code: 'WEEKLY_NOT_FOUND' });
  }
  const items = itemRows(version.id, version.revision);
  const confirmations = confirmationRows(version.id, version.revision);
  const objections = objectionRows(version.id, version.revision);
  const actor = actorOf(req);
  const project = projectRow(version.projectId);
  const stats = confirmationStats(version.id, version.revision);
  const allConfirmed = stats.total > 0 && stats.confirmed === stats.total && !objections.some((row) => row.status === 'open');
  const mine = confirmations.find((row) => row.userId && Number(row.userId) === Number(actor.id ?? -1));
  const manage = canManage(actor, project);
  const isAdmin = can(actor, 'weekly:admin');
  const locked = version.status === 'locked';
  return {
    report: {
      ...reportView(version),
      confirmProgress: stats,
      openObjections: objections.filter((row) => row.status === 'open').length,
      allConfirmed
    },
    items: items.map((item) => ({
      id: item.id,
      section: item.section,
      title: item.title,
      detail: item.detail,
      owner: item.owner,
      status: item.status,
      occurredAt: item.occurredAt,
      link: item.link,
      snapshot: item.snapshot
    })),
    confirmations,
    objections,
    capabilities: {
      canEditNarrative: Boolean(manage) && !locked && ['draft', 'pending_confirm', 'confirmed'].includes(version.status),
      canPublish: Boolean(manage) && version.status === 'draft',
      canRegenerate: Boolean(manage) && ['draft', 'pending_confirm'].includes(version.status),
      canLock: Boolean(manage) && version.status === 'confirmed' && allConfirmed,
      canReopen: (Boolean(manage) || isAdmin) && ['confirmed', 'locked'].includes(version.status),
      canConfirm: version.status === 'pending_confirm' && Boolean(mine),
      canObject: version.status === 'pending_confirm' && Boolean(mine),
      canExport: true
    },
    versions: db
      .prepare(
        'SELECT id, revision, status, isCurrent, createdAt, lockedAt FROM weeklyReports WHERE projectId = ? AND periodKey = ? ORDER BY revision DESC'
      )
      .all(version.projectId, version.periodKey)
      .map((row) => ({ ...row, isCurrent: Boolean(row.isCurrent) })),
    links: {
      project: { id: version.projectId, code: project?.code || '', name: project?.name || '' },
      dailyReports: Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM dailyReports r
             JOIN dailyReportProjects p ON p.reportId = r.id
             WHERE p.projectId = ? AND r.reportDate BETWEEN ? AND ?`
          )
          .get(version.projectId, version.periodStart, version.periodEnd)?.count || 0
      ),
      milestones: Number(
        db.prepare('SELECT COUNT(*) AS count FROM projectMilestones WHERE projectId = ?').get(version.projectId)?.count || 0
      )
    }
  };
}

/** 列表：mine / project / department，分页；部门视图只给非草稿 */
export function listWeeklyReports(actor, params = {}) {
  const scope = String(params.scope || 'mine');
  // B1：scope 白名单，避免非法值绕过 mine/department 的范围过滤
  if (!['mine', 'project', 'department'].includes(scope)) {
    throw httpError(400, 'scope 仅支持 mine/project/department', { code: 'WEEKLY_SCOPE_INVALID', field: 'scope' });
  }
  // B1 残留：project 档必须带 projectId，否则会落到全量
  if (
    scope === 'project' &&
    (params.projectId === undefined ||
      params.projectId === null ||
      String(params.projectId).trim() === '')
  ) {
    throw httpError(400, 'scope=project 需指定 projectId', {
      code: 'WEEKLY_PROJECT_REQUIRED',
      field: 'projectId'
    });
  }
  const page = Math.max(1, Number(params.page) || 1);
  const size = Math.min(Math.max(Number(params.size) || 20, 1), 100);
  const where = ['r.isCurrent = 1'];
  const args = [];
  if (params.projectId) {
    const projectId = Number(params.projectId);
    if (!isProjectVisibleTo(actor, projectId)) throw httpError(404, '项目不存在或不在你的可见范围');
    where.push('r.projectId = ?');
    args.push(projectId);
  }
  if (params.periodKey) {
    where.push('r.periodKey = ?');
    args.push(String(params.periodKey));
  }
  if (params.departmentId) {
    where.push('r.departmentId = ?');
    args.push(Number(params.departmentId));
  }
  if (scope === 'department') {
    // S3b / I12：部门档要求与日报部门视图一致——weekly:viewDept 只是入口权限，
    // 数据范围必须是部门档（all / department / departmentAndSub），
    // 否则 involved 档用户借「部门口径」扩大可见集，两处部门视图口径不一致。
    const scopeName = normalizeDataScope(actor?.dataScope, DEFAULT_DATA_SCOPE);
    if (!['all', 'department', 'departmentAndSub'].includes(scopeName)) {
      throw httpError(403, '当前数据范围不支持部门周报视图，请使用「我的周报」', {
        code: 'WEEKLY_FORBIDDEN'
      });
    }
    where.push("r.status != 'draft'");
    if (scopeName !== 'all') {
      const ids = [...relatedProjectMap(actor.name, scopeName, actor.departmentId ?? null).keys()];
      if (!ids.length) {
        return {
          items: [],
          page,
          size,
          total: 0,
          summary: { total: 0, pending: 0, overdue: 0, objected: 0 }
        };
      }
      where.push(`r.projectId IN (${ids.map(() => '?').join(',')})`);
      args.push(...ids);
    }
  } else if (scope === 'mine') {
    where.push(
      `(r.projectId IN (SELECT id FROM projects WHERE owner = ?)
        OR r.projectId IN (SELECT projectId FROM projectMembers WHERE userName = ?)
        OR EXISTS (SELECT 1 FROM weeklyReportConfirmations c
                   WHERE c.reportId = r.id AND c.userId = ?))`
    );
    args.push(actor.name, actor.name, Number(actor.id ?? -1));
  }
  // I4：指标卡使用范围内全量计数，不受当前页/状态筛选影响
  const scopeClause = `WHERE ${where.join(' AND ')}`;
  const summaryCounts = { total: 0, pending: 0, overdue: 0, objected: 0 };
  const summaryRows = db
    .prepare(
      `SELECT r.status, r.confirmDeadlineAt,
              EXISTS (SELECT 1 FROM weeklyReportObjections o
                      WHERE o.reportId = r.id AND o.revision = r.revision AND o.status = 'open') AS objected
       FROM weeklyReports r ${scopeClause}`
    )
    .all(...args);
  const nowMs = Date.now();
  for (const row of summaryRows) {
    summaryCounts.total += 1;
    if (row.status === 'pending_confirm') summaryCounts.pending += 1;
    if (row.status === 'pending_confirm' && row.confirmDeadlineAt && Date.parse(row.confirmDeadlineAt) < nowMs) {
      summaryCounts.overdue += 1;
    }
    if (row.objected) summaryCounts.objected += 1;
  }
  if (params.status) {
    where.push('r.status = ?');
    args.push(String(params.status));
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM weeklyReports r ${clause}`).get(...args)?.count || 0);
  const rows = db
    .prepare(
      `SELECT r.* FROM weeklyReports r ${clause}
       ORDER BY r.periodStart DESC, r.id DESC LIMIT ? OFFSET ?`
    )
    .all(...args, size, (page - 1) * size);
  return {
    items: rows.map((row) => {
      const stats = confirmationStats(row.id, row.revision);
      const objections = openObjections(row.id, row.revision).length;
      // B1：列表只下发摘要字段，裁剪完整叙事与统计快照，详情再取
      const { summary, nextPlan, risksNarrative, statsSnapshot, ...listView } = reportView(row);
      return {
        ...listView,
        confirmProgress: stats,
        objections,
        overdue:
          row.status === 'pending_confirm' &&
          Boolean(row.confirmDeadlineAt) &&
          shanghaiNowIso(new Date()) > row.confirmDeadlineAt
      };
    }),
    page,
    size,
    total,
    summary: summaryCounts
  };
}

/** 待我确认收件箱 */
export function pendingConfirmations(actor) {
  const rows = db
    .prepare(
      `SELECT r.*, c.id AS confirmationId, c.status AS confirmStatus, c.objectionId
       FROM weeklyReportConfirmations c JOIN weeklyReports r ON r.id = c.reportId
       WHERE c.userId = ? AND c.status IN ('pending', 'objected')
         AND r.status = 'pending_confirm' AND r.isCurrent = 1
       ORDER BY r.confirmDeadlineAt, r.id`
    )
    .all(Number(actor.id ?? -1));
  const now = shanghaiNowIso(new Date());
  const items = rows.map((row) => {
    const stats = confirmationStats(row.id, row.revision);
    const objections = openObjections(row.id, row.revision).length;
    return {
      id: row.id,
      projectId: row.projectId,
      projectCode: db.prepare('SELECT code FROM projects WHERE id = ?').get(row.projectId)?.code || '',
      projectName: db.prepare('SELECT name FROM projects WHERE id = ?').get(row.projectId)?.name || '',
      periodKey: row.periodKey,
      status: row.status,
      confirmStatus: row.confirmStatus,
      deadline: row.confirmDeadlineAt,
      overdue: Boolean(row.confirmDeadlineAt) && now > row.confirmDeadlineAt,
      remainingConfirmers: stats.pending + stats.objected,
      objections,
      href: `/reports/weekly/${row.id}`
    };
  });
  return {
    items,
    summary: {
      pending: items.length,
      overdue: items.filter((item) => item.overdue).length,
      objected: items.filter((item) => item.confirmStatus === 'objected').length
    }
  };
}

/* =========================== 生成 =========================== */

function within(period, dateStr) {
  return Boolean(dateStr) && dateStr >= period.periodStart && dateStr <= period.periodEnd;
}

function activeProjectUsers() {
  return new Set(
    db
      .prepare("SELECT name FROM systemUsers WHERE status = 'active'")
      .all()
      .map((row) => row.name)
  );
}

/** 确认人：全部叶子任务责任人；无责任人时项目负责人兜底 */
export function confirmersOfProject(project) {
  const active = activeProjectUsers();
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
  const leaves = leafTasks(tasks);
  const names = new Set();
  for (const task of leaves) {
    const list = assigneesOf(task);
    for (const name of list) if (name) names.add(name);
    if (!list.length && task.assignee) names.add(task.assignee);
  }
  const rows = [...names]
    .filter((name) => !active.size || active.has(name))
    .map((name) => {
      const user = db.prepare('SELECT id FROM systemUsers WHERE name = ? ORDER BY id LIMIT 1').get(name);
      return { userId: user?.id ?? null, userName: name, role: 'task_assignee' };
    });
  if (rows.length) return rows;
  if (!project.owner) return [];
  const owner = db.prepare('SELECT id FROM systemUsers WHERE name = ? ORDER BY id LIMIT 1').get(project.owner);
  return [{ userId: owner?.id ?? null, userName: project.owner, role: 'fallback' }];
}

function addItem(items, seen, input) {
  const key = `${input.section}:${input.sourceType}:${input.sourceId}`;
  if (seen.has(key)) return;
  seen.add(key);
  items.push(input);
}

/** 汇总源数据为结构化条目（只读，契约 §4.4） */
export function collectWeeklyItems(project, period) {
  const items = [];
  const seen = new Set();
  const today = todayStr();
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ? ORDER BY id').all(project.id);
  const leaves = leafTasks(tasks);
  const acceptanceRows = db
    .prepare(
      `SELECT a.*, t.title AS taskTitle, t.assignee, t.assignees FROM taskAcceptances a
       JOIN tasks t ON t.id = a.taskId WHERE t.projectId = ? ORDER BY a.id`
    )
    .all(project.id);
  const acceptedTaskIds = new Set(
    acceptanceRows.filter((row) => row.result === 'approved').map((row) => row.taskId)
  );

  // completed：验收通过 + 点检到 100 + 日报完成条目
  for (const row of acceptanceRows) {
    if (row.result !== 'approved' || !within(period, localDateOf(row.reviewedAt))) continue;
    addItem(items, seen, {
      section: 'completed',
      sourceType: 'acceptance',
      sourceId: String(row.id),
      title: `${row.taskTitle} 验收通过`,
      detail: `验收人 ${row.reviewer || '—'} 于 ${localDateOf(row.reviewedAt)} 通过`,
      owner: row.applicant || '',
      status: 'approved',
      occurredAt: localDateOf(row.reviewedAt),
      linkType: 'task',
      linkId: String(row.taskId),
      snapshot: { taskId: row.taskId, acceptanceId: row.id }
    });
  }
  const checkinRows = db
    .prepare(
      `SELECT c.*, t.title AS taskTitle FROM checkins c JOIN tasks t ON t.id = c.taskId
       WHERE t.projectId = ? ORDER BY c.id`
    )
    .all(project.id);
  const completedByCheckin = new Set();
  for (const row of checkinRows) {
    if (Number(row.progress) < 100 || !within(period, localDateOf(row.createdAt))) continue;
    if (completedByCheckin.has(row.taskId) || acceptedTaskIds.has(row.taskId)) continue;
    completedByCheckin.add(row.taskId);
    addItem(items, seen, {
      section: 'completed',
      sourceType: 'checkin',
      sourceId: String(row.id),
      title: `${row.taskTitle} 完成`,
      detail: row.note || '任务点检到 100%',
      owner: row.author || '',
      status: 'completed',
      occurredAt: localDateOf(row.createdAt),
      linkType: 'task',
      linkId: String(row.taskId),
      snapshot: { taskId: row.taskId, progress: row.progress }
    });
  }
  const dailyItems = db
    .prepare(
      `SELECT i.*, r.reportDate, r.author, r.id AS reportId FROM dailyReportItems i
       JOIN dailyReports r ON r.id = i.reportId
       WHERE i.projectId = ? AND r.status != 'draft' ORDER BY i.id`
    )
    .all(project.id);
  for (const row of dailyItems) {
    if (!row.completed || !within(period, row.reportDate)) continue;
    if (row.taskId && (completedByCheckin.has(row.taskId) || acceptedTaskIds.has(row.taskId))) continue;
    addItem(items, seen, {
      section: 'completed',
      sourceType: 'dailyReport',
      sourceId: String(row.id),
      title: row.note || '日报完成项',
      detail: `${row.author} 在 ${row.reportDate} 的日报中标记完成`,
      owner: row.author || '',
      status: 'completed',
      occurredAt: row.reportDate,
      linkType: 'dailyReport',
      linkId: String(row.reportId),
      snapshot: { taskId: row.taskId, reportId: row.reportId }
    });
  }

  // delayed：到期未完成 / 里程碑错过 / 项目交付日
  for (const task of leaves) {
    if (!task.dueDate || !within(period, String(task.dueDate).slice(0, 10))) continue;
    const progress = Number(task.progress) || 0;
    if (progress >= 100 || acceptedTaskIds.has(task.id)) continue;
    addItem(items, seen, {
      section: 'delayed',
      sourceType: 'task',
      sourceId: String(task.id),
      title: task.title,
      detail: `计划 ${task.dueDate} 完成，当前进度 ${progress}%`,
      owner: task.assignee || '',
      status: task.status || 'in_progress',
      occurredAt: String(task.dueDate).slice(0, 10),
      linkType: 'task',
      linkId: String(task.id),
      snapshot: { dueDate: task.dueDate, progress }
    });
  }
  for (const milestone of db
    .prepare('SELECT * FROM projectMilestones WHERE projectId = ? ORDER BY dueDate, id')
    .all(project.id)) {
    const due = milestone.dueDate ? String(milestone.dueDate).slice(0, 10) : '';
    const missed = milestone.status === 'missed' || (due && due < today && milestone.status !== 'achieved');
    const dueSoon = due && due >= today && due <= addDays(today, 7) && milestone.status !== 'achieved';
    if (!missed && !dueSoon) continue;
    if (due && !missed && !within(period, due) && !dueSoon) continue;
    addItem(items, seen, {
      section: 'delayed',
      sourceType: 'milestone',
      sourceId: String(milestone.id),
      title: `${milestone.name} ${missed ? '已延期' : '即将到期'}`,
      detail: `计划 ${due || '—'}，状态 ${milestone.status}`,
      owner: milestone.owner || '',
      status: milestone.status,
      occurredAt: due || today,
      linkType: 'milestone',
      linkId: String(milestone.id),
      snapshot: { dueDate: due, confidence: milestone.confidence }
    });
  }
  if (
    project.endDate &&
    within(period, String(project.endDate).slice(0, 10)) &&
    ACTIVE_PROJECT_STATUSES.includes(project.status)
  ) {
    addItem(items, seen, {
      section: 'delayed',
      sourceType: 'statusUpdate',
      sourceId: `project-end:${project.id}`,
      title: '项目交付日临近',
      detail: `项目计划 ${project.endDate} 交付，当前状态 ${project.status}`,
      owner: project.owner || '',
      status: project.status,
      occurredAt: String(project.endDate).slice(0, 10),
      linkType: 'project',
      linkId: String(project.id),
      snapshot: { endDate: project.endDate }
    });
  }

  // blocked：阻塞任务 / 日报阻塞 / 阻塞类 Issue
  for (const task of leaves) {
    if (!Number(task.blocked)) continue;
    addItem(items, seen, {
      section: 'blocked',
      sourceType: 'task',
      sourceId: String(task.id),
      title: task.title,
      detail: task.blocker || '任务处于阻塞状态',
      owner: task.assignee || '',
      status: 'blocked',
      occurredAt: localDateOf(task.updatedAt) || today,
      linkType: 'task',
      linkId: String(task.id),
      snapshot: { blocker: task.blocker || '' }
    });
  }
  for (const row of dailyItems) {
    if (!String(row.blocker || '').trim() || !within(period, row.reportDate)) continue;
    addItem(items, seen, {
      section: 'blocked',
      sourceType: 'dailyReport',
      sourceId: `blocker:${row.id}`,
      title: row.taskId ? `任务 ${row.taskId} 阻塞` : '日报阻塞项',
      detail: row.blocker,
      owner: row.author || '',
      status: 'blocked',
      occurredAt: row.reportDate,
      linkType: 'dailyReport',
      linkId: String(row.reportId),
      snapshot: { taskId: row.taskId }
    });
  }

  // acceptance：本期新申请/退回/待验收
  for (const row of acceptanceRows) {
    const occurred = localDateOf(row.reviewedAt || row.appliedAt);
    if (!within(period, occurred)) continue;
    const label = { pending: '待验收', returned: '已退回', approved: '已通过' }[row.result] || row.result;
    addItem(items, seen, {
      section: 'acceptance',
      sourceType: 'acceptance',
      sourceId: String(row.id),
      title: `${row.taskTitle} ${label}`,
      detail: row.reason || `申请人 ${row.applicant}`,
      owner: row.applicant || '',
      status: row.result,
      occurredAt: occurred,
      linkType: 'task',
      linkId: String(row.taskId),
      snapshot: { acceptanceId: row.id, result: row.result }
    });
  }

  // issues：新增 / 关闭 / 逾期
  const issues = db.prepare('SELECT * FROM issues WHERE projectId = ? ORDER BY id').all(project.id);
  for (const issue of issues) {
    if (within(period, localDateOf(issue.createdAt))) {
      addItem(items, seen, {
        section: 'issues',
        sourceType: 'issue',
        sourceId: String(issue.id),
        title: `${issue.code} ${issue.title}`,
        detail: `${issue.severity} · ${issue.status}`,
        owner: issue.owner || '',
        status: issue.status,
        occurredAt: localDateOf(issue.createdAt),
        linkType: 'issue',
        linkId: String(issue.id),
        snapshot: { severity: issue.severity, type: issue.type }
      });
    }
    if (issue.resolvedAt && within(period, localDateOf(issue.resolvedAt))) {
      addItem(items, seen, {
        section: 'issues',
        sourceType: 'issue',
        sourceId: `resolved:${issue.id}`,
        title: `${issue.code} 已解决`,
        detail: issue.resolution || '',
        owner: issue.owner || '',
        status: 'resolved',
        occurredAt: localDateOf(issue.resolvedAt),
        linkType: 'issue',
        linkId: String(issue.id),
        snapshot: { severity: issue.severity }
      });
    }
    // P1.5：验证 / 关闭 / 重开分别记账，resolved 不再等同「已关闭」
    if (
      ['verified', 'closed'].includes(issue.status) &&
      issue.verifiedAt &&
      within(period, localDateOf(issue.verifiedAt))
    ) {
      addItem(items, seen, {
        section: 'issues',
        sourceType: 'issue',
        sourceId: `verified:${issue.id}`,
        title: `${issue.code} 已验证`,
        detail: `验证人 ${issue.verifiedBy || issue.verifier || '—'}`,
        owner: issue.verifier || issue.owner || '',
        status: 'verified',
        occurredAt: localDateOf(issue.verifiedAt),
        linkType: 'issue',
        linkId: String(issue.id),
        snapshot: { severity: issue.severity }
      });
    }
    if (issue.status === 'closed' && issue.closedAt && within(period, localDateOf(issue.closedAt))) {
      const reasonLabel =
        { fixed: '已修复', duplicate: '重复问题', wontfix: '不修复', invalid: '无效问题' }[issue.closeReason] ||
        issue.closeReason ||
        '';
      addItem(items, seen, {
        section: 'issues',
        sourceType: 'issue',
        sourceId: `closed:${issue.id}`,
        title: `${issue.code} 已关闭`,
        detail: reasonLabel,
        owner: issue.closedBy || issue.owner || '',
        status: 'closed',
        occurredAt: localDateOf(issue.closedAt),
        linkType: 'issue',
        linkId: String(issue.id),
        snapshot: { severity: issue.severity, closeReason: issue.closeReason || '' }
      });
    }
    if (
      Number(issue.reopenCount || 0) > 0 &&
      issue.reopenedAt &&
      within(period, localDateOf(issue.reopenedAt))
    ) {
      addItem(items, seen, {
        section: 'issues',
        sourceType: 'issue',
        sourceId: `reopened:${issue.id}`,
        title: `${issue.code} 已重开`,
        detail: issue.reopenReason || '',
        owner: issue.reopenedBy || issue.owner || '',
        status: 'reopened',
        occurredAt: localDateOf(issue.reopenedAt),
        linkType: 'issue',
        linkId: String(issue.id),
        snapshot: { severity: issue.severity }
      });
    }
    if (
      OPEN_ISSUE_STATUSES.includes(issue.status) &&
      issue.dueDate &&
      String(issue.dueDate).slice(0, 10) < today
    ) {
      addItem(items, seen, {
        section: 'issues',
        sourceType: 'issue',
        sourceId: `overdue:${issue.id}`,
        title: `${issue.code} 已逾期`,
        detail: `计划 ${issue.dueDate} 处理，当前 ${issue.status}`,
        owner: issue.owner || '',
        status: issue.status,
        occurredAt: String(issue.dueDate).slice(0, 10),
        linkType: 'issue',
        linkId: String(issue.id),
        snapshot: { severity: issue.severity }
      });
    }
  }

  // P1.5：结转口径与工作台/看板一致（活跃 / 待验证），resolved 不计入已关闭
  const carryActive = issues.filter((issue) => OPEN_ISSUE_STATUSES.includes(issue.status));
  const carryPendingVerify = issues.filter((issue) => issue.status === 'resolved');
  if (carryActive.length || carryPendingVerify.length) {
    // 结转条目必须可回溯：优先指向项目，其次指向首条活跃 Issue
    const carryAnchor = [...carryActive, ...carryPendingVerify][0];
    const linkType = carryAnchor?.projectId ? 'project' : 'issue';
    const linkId = carryAnchor?.projectId
      ? String(carryAnchor.projectId)
      : carryAnchor
        ? String(carryAnchor.id)
        : '';
    addItem(items, seen, {
      section: 'issues',
      sourceType: 'issue',
      sourceId: 'carryover',
      title: `结转：活跃 ${carryActive.length} · 待验证 ${carryPendingVerify.length}`,
      detail: carryActive
        .slice(0, 5)
        .map((issue) => issue.code)
        .join('、'),
      owner: '',
      status: 'carryover',
      occurredAt: period.end,
      linkType,
      linkId,
      snapshot: { active: carryActive.length, pendingVerify: carryPendingVerify.length }
    });
  }

  // milestones：达成 / 下次到期 / 最近点检
  const milestones = db
    .prepare('SELECT * FROM projectMilestones WHERE projectId = ? ORDER BY dueDate, id')
    .all(project.id);
  for (const milestone of milestones) {
    if (milestone.status === 'achieved' && within(period, localDateOf(milestone.achievedAt))) {
      addItem(items, seen, {
        section: 'milestones',
        sourceType: 'milestone',
        sourceId: String(milestone.id),
        title: `${milestone.name} 已达成`,
        detail: `${localDateOf(milestone.achievedAt)} 达成`,
        owner: milestone.owner || '',
        status: 'achieved',
        occurredAt: localDateOf(milestone.achievedAt),
        linkType: 'milestone',
        linkId: String(milestone.id),
        snapshot: { confidence: milestone.confidence }
      });
    }
  }
  const nextMilestone = milestones
    .filter((row) => row.status !== 'achieved' && row.dueDate && String(row.dueDate).slice(0, 10) >= today)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0];
  if (nextMilestone) {
    addItem(items, seen, {
      section: 'milestones',
      sourceType: 'milestone',
      sourceId: `next:${nextMilestone.id}`,
      title: `下次到期：${nextMilestone.name}`,
      detail: `计划 ${nextMilestone.dueDate}，信心 ${nextMilestone.confidence}`,
      owner: nextMilestone.owner || '',
      status: nextMilestone.status,
      occurredAt: String(nextMilestone.dueDate).slice(0, 10),
      linkType: 'milestone',
      linkId: String(nextMilestone.id),
      snapshot: { dueDate: nextMilestone.dueDate }
    });
  }
  const checkpoint = db
    .prepare(
      `SELECT * FROM milestoneCheckpoints WHERE projectId = ? AND checkDate BETWEEN ? AND ?
       ORDER BY checkDate DESC, id DESC LIMIT 1`
    )
    .get(project.id, period.periodStart, period.periodEnd);
  if (checkpoint) {
    addItem(items, seen, {
      section: 'milestones',
      sourceType: 'checkin',
      sourceId: `checkpoint:${checkpoint.id}`,
      title: `里程碑点检：${checkpoint.result}`,
      detail: checkpoint.note || checkpoint.actions || '',
      owner: checkpoint.actor || '',
      status: checkpoint.result,
      occurredAt: checkpoint.checkDate,
      linkType: 'milestone',
      linkId: String(checkpoint.milestoneId),
      snapshot: { confidence: checkpoint.confidence, progress: checkpoint.progressSnapshot }
    });
  }

  // risks：健康扣分 + 周状态 + 双周点检 + open P0/P1
  try {
    const health = computeHealthSafe(project.id, today);
    for (const deduction of health?.deductions || []) {
      if (!deduction || deduction.band === 0) continue;
      const label = deduction.label || deduction.dimension || '健康度';
      addItem(items, seen, {
        section: 'risks',
        sourceType: 'health',
        sourceId: `${deduction.dimension || label}:${label}`,
        title: `健康度：${label}`,
        detail: deduction.message || deduction.detail || '',
        owner: project.owner || '',
        status: health.level,
        occurredAt: today,
        linkType: 'project',
        linkId: String(project.id),
        snapshot: { level: health.level, score: health.score }
      });
    }
  } catch {
    /* 健康度失败不阻断生成，风险章节以其它来源为准 */
  }
  const statusRow = db
    .prepare('SELECT * FROM projectStatusUpdates WHERE projectId = ? AND periodStart BETWEEN ? AND ? ORDER BY id DESC LIMIT 1')
    .get(project.id, period.periodStart, period.periodEnd);
  if (statusRow && String(statusRow.risks || '').trim()) {
    addItem(items, seen, {
      section: 'risks',
      sourceType: 'statusUpdate',
      sourceId: String(statusRow.id),
      title: '项目周状态风险',
      detail: statusRow.risks,
      owner: statusRow.actor || '',
      status: statusRow.state,
      occurredAt: statusRow.periodEnd,
      linkType: 'project',
      linkId: String(project.id),
      snapshot: { state: statusRow.state, revision: statusRow.revision }
    });
  }
  const checkin = db
    .prepare('SELECT * FROM managementCheckins WHERE projectId = ? ORDER BY periodStart DESC, revision DESC LIMIT 1')
    .get(project.id);
  if (checkin && within(period, checkin.periodEnd) && String(checkin.risks || '').trim()) {
    addItem(items, seen, {
      section: 'risks',
      sourceType: 'checkin',
      sourceId: `management:${checkin.id}`,
      title: '部门双周点检风险',
      detail: checkin.risks,
      owner: checkin.checkinBy || '',
      status: checkin.conclusion,
      occurredAt: checkin.periodEnd,
      linkType: 'project',
      linkId: String(project.id),
      snapshot: { conclusion: checkin.conclusion }
    });
  }
  for (const issue of issues) {
    if (!OPEN_ISSUE_STATUSES.includes(issue.status)) continue;
    if (!['P0', 'P1'].includes(issue.severity)) continue;
    addItem(items, seen, {
      section: 'risks',
      sourceType: 'issue',
      sourceId: `risk:${issue.id}`,
      title: `${issue.severity} Issue：${issue.title}`,
      detail: issue.description || '',
      owner: issue.owner || '',
      status: issue.status,
      occurredAt: localDateOf(issue.createdAt),
      linkType: 'issue',
      linkId: String(issue.id),
      snapshot: { severity: issue.severity, type: issue.type }
    });
  }

  // carryOver：上一期未闭环的延期/阻塞条目
  const previous = previousPeriod(period, projectCycleOf(project));
  if (previous) {
    const previousReport = db
      .prepare('SELECT * FROM weeklyReports WHERE projectId = ? AND periodKey = ? AND isCurrent = 1 LIMIT 1')
      .get(project.id, previous.periodKey);
    if (previousReport) {
      const rows = db
        .prepare(
          "SELECT * FROM weeklyReportItems WHERE reportId = ? AND revision = ? AND section IN ('delayed','blocked') ORDER BY id"
        )
        .all(previousReport.id, previousReport.revision);
      for (const row of rows) {
        if (!stillOpen(row)) continue;
        addItem(items, seen, {
          section: 'carryOver',
          sourceType: row.sourceType,
          sourceId: row.sourceId,
          title: `上期结转：${row.title}`,
          detail: row.detail,
          owner: row.owner,
          status: row.status,
          occurredAt: row.occurredAt,
          linkType: row.linkType,
          linkId: row.linkId,
          snapshot: { ...safeJson(row.snapshot, {}), fromPeriod: previous.periodKey }
        });
      }
    }
  }

  const order = new Map(SECTIONS.map((section, index) => [section, index]));
  return items.sort(
    (a, b) =>
      (order.get(a.section) ?? 99) - (order.get(b.section) ?? 99) ||
      String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) ||
      String(a.sourceId).localeCompare(String(b.sourceId))
  );
}

function computeHealthSafe(projectId, date) {
  try {
    return computeProjectHealth(projectId, { date });
  } catch {
    return null;
  }
}

function stillOpen(item) {
  try {
    if (item.linkType === 'task' && item.linkId) {
      const task = db.prepare('SELECT progress, blocked FROM tasks WHERE id = ?').get(Number(item.linkId));
      return Boolean(task) && (Number(task.progress) < 100 || Number(task.blocked));
    }
    if (item.linkType === 'issue' && item.linkId) {
      const issue = db.prepare('SELECT status FROM issues WHERE id = ?').get(Number(item.linkId));
      return Boolean(issue) && OPEN_ISSUE_STATUSES.includes(issue.status);
    }
    if (item.linkType === 'milestone' && item.linkId) {
      const milestone = db.prepare('SELECT status FROM projectMilestones WHERE id = ?').get(Number(item.linkId));
      return Boolean(milestone) && milestone.status !== 'achieved';
    }
  } catch {
    return false;
  }
  return false;
}

function statsOf(project, items) {
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id);
  const rollup = rollupProject(tasks);
  const leaves = leafTasks(tasks);
  const done = leaves.filter((task) => Number(task.progress) >= 100).length;
  const acceptance = db
    .prepare(
      `SELECT SUM(CASE WHEN a.result = 'pending' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN a.result = 'returned' THEN 1 ELSE 0 END) AS returned
       FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId WHERE t.projectId = ?`
    )
    .get(project.id) || {};
  const issues = db
    .prepare(
      `SELECT SUM(CASE WHEN status IN ('open','in_progress') THEN 1 ELSE 0 END) AS openCount,
              SUM(CASE WHEN status IN ('open','in_progress') AND severity IN ('P0','P1') THEN 1 ELSE 0 END) AS p0p1
       FROM issues WHERE projectId = ?`
    )
    .get(project.id) || {};
  const milestones = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'achieved' THEN 1 ELSE 0 END) AS achieved
       FROM projectMilestones WHERE projectId = ?`
    )
    .get(project.id) || {};
  return {
    progress: {
      confirmed: rollup.confirmedProgress,
      self: rollup.selfProgress,
      expected: null
    },
    tasks: { done, total: leaves.length },
    acceptance: { pending: Number(acceptance.pending || 0), returned: Number(acceptance.returned || 0) },
    issues: { open: Number(issues.openCount || 0), p0p1: Number(issues.p0p1 || 0) },
    milestones: { achieved: Number(milestones.achieved || 0), total: Number(milestones.total || 0) },
    empty: items.length === 0
  };
}

function narrativePrefill(project, period) {
  const status = db
    .prepare('SELECT * FROM projectStatusUpdates WHERE projectId = ? AND periodStart BETWEEN ? AND ? ORDER BY id DESC LIMIT 1')
    .get(project.id, period.periodStart, period.periodEnd);
  const checkin = db
    .prepare('SELECT * FROM managementCheckins WHERE projectId = ? ORDER BY periodStart DESC, revision DESC LIMIT 1')
    .get(project.id);
  const health = computeHealthSafe(project.id, todayStr());
  const healthReasons = (health?.deductions || [])
    .filter((row) => row && row.band !== 0)
    .map((row) => row.message || row.label || '')
    .filter(Boolean);
  const risks = [status?.risks || '', checkin?.risks || '', healthReasons.join('；')]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  return {
    summary: status?.summary || '',
    nextPlan: status?.nextSteps || '',
    risksNarrative: Array.from(new Set(risks)).join('\n')
  };
}

function generationKeyOf({ project, period, cycle, items }) {
  const sourceIds = items
    .map((item) => `${item.sourceType}:${item.sourceId}:${item.status}:${item.occurredAt}`)
    .sort()
    .join('|');
  return crypto
    .createHash('sha256')
    .update(
      [project.id, period.periodKey, period.periodStart, period.periodEnd, cycle, periodWindow(period).sourceCutoffAt, sourceIds].join('|')
    )
    .digest('hex');
}

function insertItems(reportId, revision, items) {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO weeklyReportItems
      (reportId, revision, section, sourceType, sourceId, title, detail, owner, status, occurredAt,
       linkType, linkId, snapshot, sortOrder, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const stamp = nowIso();
  items.forEach((item, index) => {
    insert.run(
      reportId,
      revision,
      item.section,
      item.sourceType,
      item.sourceId,
      item.title,
      item.detail || '',
      item.owner || '',
      item.status || '',
      item.occurredAt || '',
      item.linkType || '',
      item.linkId || '',
      JSON.stringify(item.snapshot || {}),
      index,
      stamp
    );
  });
}

function insertConfirmations(reportId, revision, confirmers) {
  db.prepare('DELETE FROM weeklyReportConfirmations WHERE reportId = ? AND revision = ?').run(reportId, revision);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO weeklyReportConfirmations
      (reportId, revision, userId, userName, role, status, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`
  );
  const stamp = nowIso();
  for (const confirmer of confirmers) {
    insert.run(reportId, revision, confirmer.userId ?? null, confirmer.userName, confirmer.role, stamp, stamp);
  }
}

function runRecord({ periodKey, projectId, trigger, status, error = '' }) {
  const stamp = nowIso();
  const existing = db
    .prepare('SELECT * FROM weeklyReportRuns WHERE periodKey = ? AND projectId = ?')
    .get(periodKey, projectId);
  if (existing) {
    db.prepare(
      `UPDATE weeklyReportRuns SET status = ?, attempts = attempts + 1, lastError = ?,
        finishedAt = ?, startedAt = COALESCE(startedAt, ?) WHERE id = ?`
    ).run(status, error, stamp, stamp, existing.id);
    return existing.id;
  }
  const inserted = db
    .prepare(
      `INSERT INTO weeklyReportRuns (periodKey, projectId, trigger, status, attempts, lastError, startedAt, finishedAt, createdAt)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`
    )
    .run(periodKey, projectId, trigger, status, error, stamp, stamp, stamp);
  return Number(inserted.lastInsertRowid);
}

/**
 * 单项目生成（幂等）：
 * - 同 generationKey → skipped，返回现有报告；
 * - draft 输入变化 → revision+1 新行（旧行 isCurrent=0）；
 * - pending_confirm/confirmed/locked → 409 WEEKLY_STATUS_CONFLICT，需显式重生成/重开。
 */
export function generateWeeklyReport({
  projectId,
  periodKey,
  periodStart,
  trigger = 'manual',
  generatedBy = 'manual',
  req = null,
  actor = null,
  skipVisibility = false,
  forceRevision = false
}) {
  const project = projectRow(projectId);
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  const actorObj = actor || actorOf(req);
  if (!skipVisibility && !canManage(actorObj, project)) {
    throw httpError(403, '只有项目负责人或管理员可以生成周报', { code: 'WEEKLY_MANAGE_FORBIDDEN' });
  }
  const options = projectCycleOf(project);
  const period = periodOfProject(project, { periodKey, periodStart });
  const today = todayStr();
  if (!isPeriodClosed(period, new Date())) {
    throw httpError(409, '周期尚未结束，不能生成周报', { code: 'WEEKLY_PERIOD_NOT_CLOSED' });
  }
  const backfillWeeks = Number(cfg('weeklyReportBackfillWeeks', 12)) || 12;
  if (period.periodEnd < addDays(today, -7 * backfillWeeks)) {
    throw httpError(400, '只能补生成最近 12 周内的周报', { code: 'WEEKLY_PERIOD_INVALID' });
  }
  if (!ACTIVE_PROJECT_STATUSES.includes(project.status) && project.status !== 'completed') {
    throw httpError(409, '项目当前状态不生成周报', { code: 'WEEKLY_STATUS_CONFLICT' });
  }

  const items = collectWeeklyItems(project, period);
  const generationKey = generationKeyOf({ project, period, cycle: options.cycle, items });
  const window = periodWindow(period);
  const departmentId = project.departmentId ?? null;
  const current = db
    .prepare('SELECT * FROM weeklyReports WHERE projectId = ? AND periodKey = ? AND isCurrent = 1')
    .get(project.id, period.periodKey);

  if (current) {
    if (current.generationKey === generationKey && !forceRevision) {
      runRecord({ periodKey: period.periodKey, projectId: project.id, trigger, status: 'skipped' });
      return { result: 'skipped', report: reportView(current), items: itemRows(current.id, current.revision) };
    }
    if (current.status !== 'draft' && !forceRevision) {
      throw httpError(409, '周报已进入确认流程，请先重生成或重开', {
        code: 'WEEKLY_STATUS_CONFLICT',
        reportId: current.id
      });
    }
  }

  const revision = current ? Number(current.revision) + 1 : 1;
  const narrative = narrativePrefill(project, period);
  const stamp = nowIso();
  const stats = statsOf(project, items);
  db.exec('BEGIN IMMEDIATE');
  let reportId;
  try {
    if (current) {
      db.prepare('UPDATE weeklyReports SET isCurrent = 0, updatedAt = ? WHERE id = ?').run(stamp, current.id);
    }
    const previousMeta = current ? safeJson(current.narrativeMeta, {}) : {};
    const previousNarrative = current || {};
    const narrativeMeta = {};
    const pick = (field) => {
      const meta = previousMeta[field];
      if (meta?.source === 'human' && String(previousNarrative[field] || '').trim()) {
        narrativeMeta[field] = meta;
        return previousNarrative[field];
      }
      narrativeMeta[field] = { source: 'auto_prefill', updatedBy: generatedBy, updatedAt: stamp };
      return narrative[field] || '';
    };
    const inserted = db
      .prepare(
        `INSERT INTO weeklyReports
          (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status,
           generationKey, generatedAt, generatedBy, sourceCutoffAt, generateDueAt, confirmDeadlineAt,
           summary, nextPlan, risksNarrative, narrativeMeta, statsSnapshot, projectVersionSnapshot,
           createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        project.id,
        departmentId,
        period.periodType,
        period.periodKey,
        period.periodStart,
        period.periodEnd,
        revision,
        generationKey,
        stamp,
        generatedBy,
        window.sourceCutoffAt,
        window.generateDueAt,
        window.confirmDeadlineAt,
        pick('summary'),
        pick('nextPlan'),
        pick('risksNarrative'),
        JSON.stringify(narrativeMeta),
        JSON.stringify(stats),
        projectVersionOf(project),
        stamp,
        stamp
      );
    reportId = Number(inserted.lastInsertRowid);
    insertItems(reportId, revision, items);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const report = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(reportId);
  runRecord({
    periodKey: period.periodKey,
    projectId: project.id,
    trigger,
    status: 'success'
  });
  emitActivity({
    scopeType: 'project',
    scopeId: String(project.id),
    projectId: project.id,
    type: current ? 'weekly.regenerated' : 'weekly.generated',
    actor: actorObj.name || '系统',
    actorType: req?.user ? 'user' : 'system',
    payload: {
      reportId,
      revision,
      periodKey: period.periodKey,
      name: `${project.name} ${period.periodKey}`,
      summary: `${current ? '重生成' : '生成'}周报 ${period.periodKey}`,
      departmentId
    }
  });
  auditOf(req, 'weekly_generate', reportId, `生成 ${period.periodKey}（revision ${revision}）`, current || null, report);
  notifyRecipients([project.owner], {
    kind: 'weekly.generated',
    title: `周报已生成：${project.name} ${period.periodKey}`,
    body: '请补充叙事并发布，确认人将在发布后收到待确认通知。',
    link: `/reports/weekly/${reportId}`
  });
  return { result: current ? 'regenerated' : 'created', report: reportView(report), items: itemRows(reportId, revision) };
}

/** 显式重生成：draft/pending_confirm，原因必填，revision+1 并重置确认 */
export function regenerateWeeklyReport(id, { reason, expectedRevision, req = null } = {}) {
  const report = currentReportRow(id);
  if (!report) throw httpError(404, '周报不存在', { code: 'WEEKLY_NOT_FOUND' });
  const project = projectRow(report.projectId);
  const actor = actorOf(req);
  if (!canManage(actor, project)) throw httpError(403, '只有项目负责人或管理员可以重生成', { code: 'WEEKLY_MANAGE_FORBIDDEN' });
  if (report.status === 'locked') throw httpError(409, '周报已锁定，请先重开', { code: 'WEEKLY_ALREADY_LOCKED' });
  if (!['draft', 'pending_confirm'].includes(report.status)) {
    throw httpError(409, '当前状态不允许重生成', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  if (expectedRevision !== undefined && Number(expectedRevision) !== Number(report.revision)) {
    throw httpError(409, '周报版本已变化，请刷新后重试', { code: 'WEEKLY_REVISION_CONFLICT' });
  }
  const text = String(reason || '').trim();
  if (text.length < 5 || text.length > 300) {
    throw httpError(400, '重生成原因需 5–300 字', { code: 'WEEKLY_PERIOD_INVALID', field: 'reason' });
  }
  const result = generateWeeklyReport({
    projectId: report.projectId,
    periodKey: report.periodKey,
    trigger: 'manual',
    generatedBy: 'manual',
    req,
    actor,
    skipVisibility: true,
    forceRevision: true
  });
  const freshRow = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(result.report.id);
  const fresh = reportView(freshRow);
  if (report.status === 'pending_confirm') {
    // pending_confirm 重生成：保持待确认，按最新条目重建确认人
    db.prepare("UPDATE weeklyReports SET status = 'pending_confirm', publishedAt = ?, publishedBy = ? WHERE id = ?").run(
      nowIso(),
      actor.name || '系统',
      fresh.id
    );
    insertConfirmations(fresh.id, fresh.revision, confirmersOfProject(project));
  }
  auditOf(req, 'weekly_regenerate', report.id, `重生成：${text}`, report, db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(fresh.id));
  return {
    ...result,
    report: reportView(db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(fresh.id)),
    reason: text
  };
}

/* =========================== 状态机 =========================== */

/** 写操作统一落到该周期当前版本：旧 revision 的 id 自动指向最新版本 */
function currentReportRow(id) {
  const row = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(Number(id));
  if (!row) return null;
  if (Number(row.isCurrent) === 1) return row;
  return (
    db
      .prepare('SELECT * FROM weeklyReports WHERE projectId = ? AND periodKey = ? AND isCurrent = 1')
      .get(row.projectId, row.periodKey) || row
  );
}

function requireReportForManage(id, req) {
  const report = currentReportRow(id);
  if (!report) throw httpError(404, '周报不存在', { code: 'WEEKLY_NOT_FOUND' });
  const project = projectRow(report.projectId);
  const actor = actorOf(req);
  if (!canManage(actor, project)) throw httpError(403, '无权管理该周报', { code: 'WEEKLY_MANAGE_FORBIDDEN' });
  return { report, project, actor };
}

function assertRevision(report, expectedRevision) {
  if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== Number(report.revision)) {
    throw httpError(409, '周报版本已变化，请刷新后重试', { code: 'WEEKLY_REVISION_CONFLICT' });
  }
}

export function publishWeeklyReport(id, { expectedRevision, req = null } = {}) {
  const { report, project, actor } = requireReportForManage(id, req);
  if (report.status === 'pending_confirm') {
    return { result: 'already', report: reportView(report) };
  }
  if (report.status !== 'draft') {
    throw httpError(409, '只有草稿可以发布', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  assertRevision(report, expectedRevision);
  const items = itemRows(report.id, report.revision);
  const hasNarrative = [report.summary, report.nextPlan, report.risksNarrative].some((value) => String(value || '').trim());
  if (!items.length && !hasNarrative) {
    throw httpError(422, '本期无数据且叙事为空，不能发布', { code: 'WEEKLY_GENERATION_NO_SOURCE' });
  }
  const confirmers = confirmersOfProject(project);
  if (!confirmers.length) throw httpError(409, '项目没有可用的确认人', { code: 'WEEKLY_NO_CONFIRMERS' });
  const maxConfirmers = Number(cfg('weeklyReportMaxConfirmers', 50)) || 50;
  if (confirmers.length > maxConfirmers) {
    emitActivity({
      scopeType: 'project',
      scopeId: String(project.id),
      projectId: project.id,
      type: 'weekly.confirmers_overflow',
      actor: '系统',
      actorType: 'system',
      payload: { reportId: report.id, count: confirmers.length, max: maxConfirmers }
    });
  }
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    insertConfirmations(report.id, report.revision, confirmers);
    db.prepare(
      "UPDATE weeklyReports SET status = 'pending_confirm', publishedAt = ?, publishedBy = ?, updatedAt = ? WHERE id = ?"
    ).run(stamp, actor.name || '系统', stamp, report.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const fresh = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(report.id);
  emitActivity({
    scopeType: 'project',
    scopeId: String(project.id),
    projectId: project.id,
    type: 'weekly.published',
    actor: actor.name || '系统',
    actorType: req?.user ? 'user' : 'system',
    payload: { reportId: report.id, periodKey: report.periodKey, confirmers: confirmers.length }
  });
  auditOf(req, 'weekly_publish', report.id, `发布 ${report.periodKey}，确认人 ${confirmers.length}`, report, fresh);
  notifyRecipients(
    confirmers.map((row) => row.userName),
    {
      kind: 'weekly.confirm_todo',
      title: `待确认：${project.name} ${report.periodKey}`,
      body: `请在 ${report.confirmDeadlineAt || '截止前'} 确认本周周报。`,
      link: `/reports/weekly/${report.id}`
    }
  );
  return { result: 'published', report: reportView(fresh), confirmers };
}

export function updateWeeklyNarrative(id, { summary, nextPlan, risksNarrative, expectedRevision, req = null } = {}) {
  const { report, actor } = requireReportForManage(id, req);
  if (report.status === 'locked') throw httpError(409, '周报已锁定，请先重开', { code: 'WEEKLY_ALREADY_LOCKED' });
  if (!['draft', 'pending_confirm', 'confirmed'].includes(report.status)) {
    throw httpError(409, '当前状态不允许编辑叙事', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  assertRevision(report, expectedRevision);
  const stamp = nowIso();
  const meta = safeJson(report.narrativeMeta, {});
  const next = { ...report };
  const touched = [];
  for (const [field, value] of Object.entries({ summary, nextPlan, risksNarrative })) {
    if (value === undefined) continue;
    const text = String(value).slice(0, MAX_TEXT);
    next[field] = text;
    meta[field] = { source: 'human', updatedBy: actor.name || '系统', updatedAt: stamp };
    touched.push(field);
  }
  if (!touched.length) throw httpError(400, '没有需要更新的叙事字段');
  db.prepare(
    'UPDATE weeklyReports SET summary = ?, nextPlan = ?, risksNarrative = ?, narrativeMeta = ?, updatedAt = ? WHERE id = ?'
  ).run(next.summary, next.nextPlan, next.risksNarrative, JSON.stringify(meta), stamp, report.id);
  const fresh = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(report.id);
  auditOf(req, 'weekly_narrative', report.id, `更新叙事字段 ${touched.join('、')}`, report, fresh);
  return { result: 'updated', report: reportView(fresh) };
}

export function confirmWeeklyReport(id, { revision, note, req = null } = {}) {
  const report = currentReportRow(id);
  if (!report) throw httpError(404, '周报不存在', { code: 'WEEKLY_NOT_FOUND' });
  const actor = actorOf(req);
  const rows = db
    .prepare('SELECT * FROM weeklyReportConfirmations WHERE reportId = ? AND revision = ? AND userId = ?')
    .all(report.id, report.revision, Number(actor.id ?? -1));
  const mine = rows[0];
  if (!mine) throw httpError(403, '你不是该周报的确认人', { code: 'WEEKLY_CONFIRM_FORBIDDEN' });
  if (report.status === 'locked') throw httpError(409, '周报已锁定', { code: 'WEEKLY_ALREADY_LOCKED' });
  if (report.status !== 'pending_confirm') {
    throw httpError(409, '周报不在待确认状态', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  if (revision !== undefined && Number(revision) !== Number(report.revision)) {
    throw httpError(409, '周报版本已变化，请刷新后重试', { code: 'WEEKLY_REVISION_CONFLICT' });
  }
  if (mine.status === 'confirmed') {
    return { result: 'already', report: reportView(report), confirmProgress: confirmationStats(report.id, report.revision) };
  }
  const open = db
    .prepare(
      "SELECT id FROM weeklyReportObjections WHERE reportId = ? AND revision = ? AND status = 'open' AND raisedById = ?"
    )
    .get(report.id, report.revision, Number(actor.id ?? -1));
  if (open) throw httpError(409, '你有未解决的异议，需先解决后重新确认', { code: 'WEEKLY_OBJECTION_OPEN' });
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  let allConfirmed = false;
  try {
    db.prepare(
      "UPDATE weeklyReportConfirmations SET status = 'confirmed', confirmedAt = ?, note = ?, objectionId = NULL, updatedAt = ? WHERE id = ?"
    ).run(stamp, String(note || '').slice(0, 500), stamp, mine.id);
    const stats = confirmationStats(report.id, report.revision);
    const objections = openObjections(report.id, report.revision);
    allConfirmed = stats.total > 0 && stats.confirmed === stats.total && objections.length === 0;
    if (allConfirmed) {
      db.prepare("UPDATE weeklyReports SET status = 'confirmed', confirmedAt = ?, updatedAt = ? WHERE id = ?").run(
        stamp,
        stamp,
        report.id
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const fresh = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(report.id);
  emitActivity({
    scopeType: 'project',
    scopeId: String(report.projectId),
    projectId: report.projectId,
    type: 'weekly.confirmed',
    actor: actor.name || '系统',
    actorType: 'user',
    payload: { reportId: report.id, periodKey: report.periodKey, allConfirmed }
  });
  auditOf(req, 'weekly_confirm', report.id, `${actor.name} 确认 ${report.periodKey}`, report, fresh);
  if (allConfirmed) {
    const project = projectRow(report.projectId);
    notifyRecipients([project?.owner], {
      kind: 'weekly.confirmed',
      title: `周报已全员确认：${project?.name || ''} ${report.periodKey}`,
      body: '24 小时内自动锁定，或由你手动锁定。',
      link: `/reports/weekly/${report.id}`
    });
  }
  return { result: 'confirmed', report: reportView(fresh), confirmProgress: confirmationStats(report.id, report.revision) };
}

export function objectWeeklyReport(id, { revision, itemId, reason, req = null } = {}) {
  const report = currentReportRow(id);
  if (!report) throw httpError(404, '周报不存在', { code: 'WEEKLY_NOT_FOUND' });
  const actor = actorOf(req);
  const mine = db
    .prepare('SELECT * FROM weeklyReportConfirmations WHERE reportId = ? AND revision = ? AND userId = ?')
    .get(report.id, report.revision, Number(actor.id ?? -1));
  if (!mine) throw httpError(403, '你不是该周报的确认人', { code: 'WEEKLY_CONFIRM_FORBIDDEN' });
  if (report.status !== 'pending_confirm') {
    throw httpError(409, '周报不在待确认状态', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  if (revision !== undefined && Number(revision) !== Number(report.revision)) {
    throw httpError(409, '周报版本已变化，请刷新后重试', { code: 'WEEKLY_REVISION_CONFLICT' });
  }
  const text = String(reason || '').trim();
  if (text.length < 5 || text.length > 500) {
    throw httpError(400, '异议原因需 5–500 字', { code: 'WEEKLY_PERIOD_INVALID', field: 'reason' });
  }
  const targetItem = itemId
    ? db.prepare('SELECT * FROM weeklyReportItems WHERE id = ? AND reportId = ? AND revision = ?').get(
        Number(itemId),
        report.id,
        report.revision
      )
    : null;
  if (itemId && !targetItem) throw httpError(404, '异议条目不存在', { code: 'WEEKLY_NOT_FOUND' });
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  let objectionId;
  try {
    const inserted = db
      .prepare(
        `INSERT INTO weeklyReportObjections
          (reportId, revision, itemId, raisedBy, raisedById, reason, status, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`
      )
      .run(report.id, report.revision, targetItem?.id ?? null, actor.name || '用户', Number(actor.id ?? -1), text, stamp);
    objectionId = Number(inserted.lastInsertRowid);
    db.prepare(
      "UPDATE weeklyReportConfirmations SET status = 'objected', objectionId = ?, note = ?, updatedAt = ? WHERE id = ?"
    ).run(objectionId, text.slice(0, 500), stamp, mine.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const project = projectRow(report.projectId);
  emitActivity({
    scopeType: 'project',
    scopeId: String(report.projectId),
    projectId: report.projectId,
    type: 'weekly.objection',
    actor: actor.name || '用户',
    actorType: 'user',
    payload: {
      reportId: report.id,
      periodKey: report.periodKey,
      objectionId,
      itemId: targetItem?.id ?? null,
      title: targetItem?.title || '',
      reason: text
    }
  });
  auditOf(req, 'weekly_object', report.id, `对「${targetItem?.title || '整份周报'}」提异议`, null, { objectionId, reason: text });
  notifyRecipients([project?.owner, targetItem?.owner].filter(Boolean), {
    kind: 'weekly.objection_raised',
    title: `新的周报异议：${project?.name || ''} ${report.periodKey}`,
    body: `${actor.name} 对「${targetItem?.title || '整份周报'}」提出异议：${text}`,
    link: `/reports/weekly/${report.id}`
  });
  return { result: 'objected', objectionId, report: reportView(db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(report.id)) };
}

export function resolveWeeklyObjection(id, objectionId, { status = 'accepted', resolution, req = null } = {}) {
  const { report } = requireReportForManage(id, req);
  if (report.status === 'locked') throw httpError(409, '周报已锁定', { code: 'WEEKLY_ALREADY_LOCKED' });
  if (report.status !== 'pending_confirm') {
    throw httpError(409, '周报不在待确认状态', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  const objection = db
    .prepare('SELECT * FROM weeklyReportObjections WHERE id = ? AND reportId = ? AND revision = ?')
    .get(Number(objectionId), report.id, report.revision);
  if (!objection) throw httpError(404, '异议不存在', { code: 'WEEKLY_NOT_FOUND' });
  if (objection.status !== 'open') throw httpError(409, '异议已处理', { code: 'WEEKLY_STATUS_CONFLICT' });
  const keep = status === 'rejected' ? 'rejected' : 'resolved';
  const text = String(resolution || '').trim();
  if (keep === 'rejected' && text.length < 5) {
    throw httpError(400, '驳回异议需填写 5 字以上理由', { code: 'WEEKLY_PERIOD_INVALID', field: 'resolution' });
  }
  const stamp = nowIso();
  const actor = actorOf(req);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      'UPDATE weeklyReportObjections SET status = ?, resolvedBy = ?, resolution = ?, resolvedAt = ? WHERE id = ?'
    ).run(keep, actor.name || '系统', text, stamp, objection.id);
    db.prepare(
      "UPDATE weeklyReportConfirmations SET status = 'pending', objectionId = NULL, confirmedAt = NULL, updatedAt = ? WHERE reportId = ? AND revision = ? AND userId = ?"
    ).run(stamp, report.id, report.revision, Number(objection.raisedById ?? -1));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  emitActivity({
    scopeType: 'project',
    scopeId: String(report.projectId),
    projectId: report.projectId,
    type: 'weekly.objection_resolved',
    actor: actor.name || '系统',
    actorType: 'user',
    payload: { reportId: report.id, objectionId: objection.id, status: keep }
  });
  auditOf(req, 'weekly_resolve_objection', report.id, `${keep} 异议 ${objection.id}`, objection, { status: keep, resolution: text });
  notifyRecipients([objection.raisedBy], {
    kind: 'weekly.objection_resolved',
    title: `异议已处理：${report.periodKey}`,
    body: `你的异议已被${keep === 'resolved' ? '接受' : '驳回'}，请重新确认周报。`,
    link: `/reports/weekly/${report.id}`
  });
  return {
    result: keep,
    report: reportView(db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(report.id)),
    confirmProgress: confirmationStats(report.id, report.revision)
  };
}

/** D1：手动/自动锁定共用同一通知，收件人=确认人+项目负责人 */
function notifyWeeklyLocked(report, { auto = false } = {}) {
  const project = projectRow(report.projectId);
  const recipients = confirmationRows(report.id, report.revision).map((row) => row.userName);
  const unique = [...new Set([...recipients, project?.owner].filter(Boolean))];
  notifyRecipients(unique, {
    kind: 'weekly.locked',
    title: `周报已锁定：${project?.name || ''} ${report.periodKey}`,
    body: auto ? '周报已自动锁定，内容不再变更。' : '周报已锁定，内容不再变更。',
    link: `/reports/weekly/${report.id}`
  });
}

export function lockWeeklyReport(id, { expectedRevision, req = null } = {}) {
  const { report, actor } = requireReportForManage(id, req);
  if (report.status === 'locked') return { result: 'already', report: reportView(report) };
  if (report.status !== 'confirmed') {
    throw httpError(409, '只有已确认的周报可以锁定', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  assertRevision(report, expectedRevision);
  const stats = confirmationStats(report.id, report.revision);
  if (stats.total === 0 || stats.confirmed !== stats.total || openObjections(report.id, report.revision).length) {
    throw httpError(409, '尚未全员确认，不能锁定', { code: 'WEEKLY_NOT_ALL_CONFIRMED' });
  }
  const stamp = nowIso();
  db.prepare("UPDATE weeklyReports SET status = 'locked', lockedAt = ?, lockedBy = ?, updatedAt = ? WHERE id = ?").run(
    stamp,
    actor.name || '系统',
    stamp,
    report.id
  );
  const fresh = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(report.id);
  emitActivity({
    scopeType: 'project',
    scopeId: String(report.projectId),
    projectId: report.projectId,
    type: 'weekly.locked',
    actor: actor.name || '系统',
    actorType: 'user',
    payload: { reportId: report.id, periodKey: report.periodKey }
  });
  auditOf(req, 'weekly_lock', report.id, `锁定 ${report.periodKey}`, report, fresh);
  notifyWeeklyLocked(fresh);
  return { result: 'locked', report: reportView(fresh) };
}

/**

 * 重开：revision+1 新行、确认全部重置、旧版本只读；
 * 负责人限锁定后 7 天内，管理员不限。
 */
export function reopenWeeklyReport(id, { reason, regenerate = false, req = null } = {}) {
  const report = currentReportRow(id);
  if (!report) throw httpError(404, '周报不存在', { code: 'WEEKLY_NOT_FOUND' });
  const project = projectRow(report.projectId);
  const actor = actorOf(req);
  const isAdmin = can(actor, 'weekly:admin');
  if (!canManage(actor, project) && !isAdmin) {
    throw httpError(403, '无权重开该周报', { code: 'WEEKLY_MANAGE_FORBIDDEN' });
  }
  if (!['confirmed', 'locked'].includes(report.status)) {
    throw httpError(409, '只有已确认或已锁定的周报可以重开', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  const text = String(reason || '').trim();
  if (text.length < 5 || text.length > 300) {
    throw httpError(400, '重开原因需 5–300 字', { code: 'WEEKLY_PERIOD_INVALID', field: 'reason' });
  }
  if (!isAdmin) {
    const windowDays = Number(cfg('weeklyReportReopenWindowDays', 7)) || 7;
    const anchor = report.lockedAt || report.confirmedAt || report.updatedAt;
    if (anchor && Date.now() - new Date(anchor).getTime() > windowDays * 86400000) {
      throw httpError(409, `超过 ${windowDays} 天重开窗口，请联系管理员`, { code: 'WEEKLY_STATUS_CONFLICT' });
    }
  }
  const revision = Number(report.revision) + 1;
  const stamp = nowIso();
  const meta = safeJson(report.narrativeMeta, {});
  let reportId;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE weeklyReports SET isCurrent = 0, updatedAt = ? WHERE id = ?').run(stamp, report.id);
    const inserted = db
      .prepare(
        `INSERT INTO weeklyReports
          (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status,
           generationKey, generatedAt, generatedBy, sourceCutoffAt, generateDueAt, confirmDeadlineAt,
           summary, nextPlan, risksNarrative, narrativeMeta, statsSnapshot, projectVersionSnapshot,
           publishedAt, publishedBy, reopenedAt, reopenedBy, reopenReason, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending_confirm', ?, ?, 'reopen', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        report.projectId,
        report.departmentId,
        report.periodType,
        report.periodKey,
        report.periodStart,
        report.periodEnd,
        revision,
        report.generationKey,
        stamp,
        report.sourceCutoffAt,
        report.generateDueAt,
        report.confirmDeadlineAt,
        report.summary,
        report.nextPlan,
        report.risksNarrative,
        JSON.stringify(meta),
        report.statsSnapshot,
        report.projectVersionSnapshot,
        stamp,
        actor.name || '系统',
        stamp,
        actor.name || '系统',
        text,
        stamp,
        stamp
      );
    reportId = Number(inserted.lastInsertRowid);
    if (regenerate) {
      const items = collectWeeklyItems(project, report);
      insertItems(reportId, revision, items);
    } else {
      const rows = db.prepare('SELECT * FROM weeklyReportItems WHERE reportId = ? AND revision = ?').all(report.id, report.revision);
      const insert = db.prepare(
        `INSERT INTO weeklyReportItems
          (reportId, revision, section, sourceType, sourceId, title, detail, owner, status, occurredAt,
           linkType, linkId, snapshot, sortOrder, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const row of rows) {
        insert.run(
          reportId,
          revision,
          row.section,
          row.sourceType,
          row.sourceId,
          row.title,
          row.detail,
          row.owner,
          row.status,
          row.occurredAt,
          row.linkType,
          row.linkId,
          row.snapshot,
          row.sortOrder,
          stamp
        );
      }
    }
    insertConfirmations(reportId, revision, confirmersOfProject(project));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const fresh = db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(reportId);
  emitActivity({
    scopeType: 'project',
    scopeId: String(project.id),
    projectId: project.id,
    type: 'weekly.reopened',
    actor: actor.name || '系统',
    actorType: 'user',
    payload: { reportId, previousId: report.id, periodKey: report.periodKey, revision, reason: text }
  });
  auditOf(req, 'weekly_reopen', reportId, `重开 ${report.periodKey}：${text}`, report, fresh);
  const confirmers = confirmationRows(reportId, revision).map((row) => row.userName);
  notifyRecipients(confirmers, {
    kind: 'weekly.reopened',
    title: `周报已重开：${project.name} ${report.periodKey}`,
    body: `重开原因：${text}。请重新确认。`,
    link: `/reports/weekly/${reportId}`
  });
  return { result: 'reopened', report: reportView(fresh) };
}

/** 催办：负责人/管理员，每天 1 次；只提醒未确认人 */
export function remindWeeklyReport(id, { req = null } = {}) {
  const { report, project, actor } = requireReportForManage(id, req);
  if (report.status !== 'pending_confirm') {
    throw httpError(409, '只有待确认的周报可以催办', { code: 'WEEKLY_STATUS_CONFLICT' });
  }
  const day = todayStr();
  const dedupeKey = `weekly:remind:${report.id}:${report.revision}:${day}`;
  if (db.prepare('SELECT 1 FROM activityEvents WHERE dedupeKey = ?').get(dedupeKey)) {
    throw httpError(429, '今天已催办过，请明天再试', { code: 'WEEKLY_REMIND_LIMITED' });
  }
  const pending = db
    .prepare(
      "SELECT userName FROM weeklyReportConfirmations WHERE reportId = ? AND revision = ? AND status != 'confirmed'"
    )
    .all(report.id, report.revision)
    .map((row) => row.userName);
  emitActivity({
    scopeType: 'project',
    scopeId: String(project.id),
    projectId: project.id,
    type: 'weekly.reminded',
    actor: actor.name || '系统',
    actorType: 'user',
    dedupeKey,
    payload: { reportId: report.id, periodKey: report.periodKey, recipients: pending.length }
  });
  auditOf(req, 'weekly_remind', report.id, `催办 ${pending.length} 人`, null, { pending });
  notifyRecipients(pending, {
    kind: 'weekly.deadline',
    title: `请尽快确认：${project.name} ${report.periodKey}`,
    body: `截止 ${report.confirmDeadlineAt || '—'}，请及时确认或提异议。`,
    link: `/reports/weekly/${report.id}`
  });
  return { result: 'reminded', recipients: pending.length };
}

/** 导出：markdown / csv，裁剪敏感字段（无财务/绩效） */
export function exportWeeklyReport(id, format = 'md', { req = null } = {}) {
  const detail = weeklyReportDetail(id, { req });
  const report = detail.report;
  const rows = detail.items;
  if (format === 'csv') {
    const header = ['章节', '条目', '责任人', '状态', '发生日期', '来源'];
    const lines = rows.map((item) =>
      [SECTION_LABELS[item.section] || item.section, item.title, item.owner, item.status, item.occurredAt, item.link?.type || '']
        .map((value) => {
          const text = String(value ?? '');
          return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        })
        .join(',')
    );
    const csv = `\ufeff${[header.join(','), ...lines].join('\n')}`;
    emitActivity({
      scopeType: 'project',
      scopeId: String(report.projectId),
      projectId: report.projectId,
      type: 'weekly.exported',
      actor: actorOf(req).name || '系统',
      actorType: req?.user ? 'user' : 'system',
      payload: { reportId: report.id, format: 'csv' }
    });
    return { format: 'csv', filename: `${report.projectCode}-${report.periodKey}.csv`, content: csv };
  }
  const stats = report.statsSnapshot || {};
  const lines = [
    `# ${report.projectName} · ${report.periodKey} 周报`,
    '',
    `- 周期：${report.periodStart} ~ ${report.periodEnd}`,
    `- 状态：${report.status}`,
    `- 确认进度：${report.confirmProgress?.confirmed || 0}/${report.confirmProgress?.total || 0}`,
    `- 进度：确认 ${stats.progress?.confirmed ?? '—'} / 自报 ${stats.progress?.self ?? '—'}`,
    '',
    '## 本周结论',
    report.summary || '（未填写）',
    '',
    '## 下周计划',
    report.nextPlan || '（未填写）',
    '',
    '## 风险说明',
    report.risksNarrative || '（未填写）',
    ''
  ];
  for (const section of SECTIONS) {
    const sectionRows = rows.filter((item) => item.section === section);
    if (!sectionRows.length) continue;
    lines.push(`## ${SECTION_LABELS[section]}`);
    for (const item of sectionRows) {
      lines.push(`- ${item.title}${item.owner ? `（${item.owner}）` : ''}${item.occurredAt ? ` · ${item.occurredAt}` : ''}`);
    }
    lines.push('');
  }
  emitActivity({
    scopeType: 'project',
    scopeId: String(report.projectId),
    projectId: report.projectId,
    type: 'weekly.exported',
    actor: actorOf(req).name || '系统',
    actorType: req?.user ? 'user' : 'system',
    payload: { reportId: report.id, format: 'md' }
  });
  return {
    format: 'md',
    filename: `${report.projectCode}-${report.periodKey}.md`,
    content: lines.join('\n')
  };
}

/** 运行记录（管理员） */
export function listWeeklyRuns({ status, periodKey, page = 1, size = 20 } = {}) {
  const where = [];
  const args = [];
  if (status) {
    where.push('r.status = ?');
    args.push(String(status));
  }
  if (periodKey) {
    where.push('r.periodKey = ?');
    args.push(String(periodKey));
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const current = Math.max(1, Number(page) || 1);
  const limit = Math.min(Math.max(Number(size) || 20, 1), 100);
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS count FROM weeklyReportRuns r ${clause}`).get(...args)?.count || 0
  );
  const items = db
    .prepare(
      `SELECT r.*, p.code AS projectCode, p.name AS projectName
       FROM weeklyReportRuns r LEFT JOIN projects p ON p.id = r.projectId
       ${clause}
       ORDER BY r.createdAt DESC, r.id DESC LIMIT ? OFFSET ?`
    )
    .all(...args, limit, (current - 1) * limit);
  return { items, page: current, size: limit, total };
}

/** 项目周期预览（P3-C2） */
export function projectReportPeriods(projectId, count = 6) {
  const project = projectRow(projectId);
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  const options = projectCycleOf(project);
  return periodOptions(new Date(), options, count).map((period) => {
    const row = db
      .prepare('SELECT id, status, revision, confirmDeadlineAt FROM weeklyReports WHERE projectId = ? AND periodKey = ? AND isCurrent = 1')
      .get(project.id, period.periodKey);
    return {
      ...period,
      reportId: row?.id ?? null,
      status: row?.status ?? 'missing',
      revision: row?.revision ?? null
    };
  });
}

/** 项目周期配置（P3-C1）：只影响未来周期 */
export function updateProjectReportCycle(projectId, { cycle, anchorDate, expectedVersion, req = null } = {}) {
  const project = projectRow(projectId);
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  const actor = actorOf(req);
  if (!canManage(actor, project)) throw httpError(403, '只有项目负责人可以调整周报周期', { code: 'WEEKLY_MANAGE_FORBIDDEN' });
  if (expectedVersion !== undefined && Number(expectedVersion) !== projectVersionOf(project)) {
    throw httpError(409, '项目已被他人更新，请刷新后重试', { code: 'WEEKLY_REVISION_CONFLICT' });
  }
  const nextCycle = normalizeCycle(cycle, projectCycleOf(project).cycle);
  let nextAnchor = String(anchorDate || '').trim();
  if (nextCycle === 'biweekly') {
    if (!nextAnchor) nextAnchor = projectCycleOf(project).anchor;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextAnchor)) {
      throw httpError(400, '双周锚点需为 YYYY-MM-DD', { code: 'WEEKLY_PERIOD_INVALID', field: 'anchorDate' });
    }
  } else {
    nextAnchor = '';
  }
  // 当前周期已生成时不允许改周期口径，避免同一周期两套键
  const current = currentPeriod(new Date(), projectCycleOf(project));
  const existingCurrent = current
    ? db
        .prepare('SELECT id FROM weeklyReports WHERE projectId = ? AND periodKey = ? AND isCurrent = 1')
        .get(project.id, current.periodKey)
    : null;
  if (existingCurrent && nextCycle !== projectCycleOf(project).cycle) {
    throw httpError(400, '当前周期周报已生成，周期配置只能从下一期生效', { code: 'WEEKLY_CYCLE_LOCKED' });
  }
  const now = nowIso();
  db.prepare(
    'UPDATE projects SET reportCycle = ?, reportCycleAnchor = ?, version = version + 1, updatedAt = ? WHERE id = ?'
  ).run(nextCycle, nextAnchor, now, project.id);
  const fresh = projectRow(project.id);
  auditOf(req, 'weekly_cycle', project.id, `周期改为 ${nextCycle}${nextAnchor ? `（锚点 ${nextAnchor}）` : ''}`, project, fresh);
  return { cycle: nextCycle, anchorDate: nextAnchor, version: projectVersionOf(fresh) };
}

/* =========================== 调度支撑 =========================== */

/** 自动锁定：confirmed 超过配置小时数 → locked */
export function runWeeklyAutoLock(now = new Date()) {
  const hours = Number(cfg('weeklyReportAutoLockHours', 24)) || 24;
  const threshold = new Date(now.getTime() - hours * 3600000).toISOString();
  const rows = db
    .prepare(
      "SELECT * FROM weeklyReports WHERE status = 'confirmed' AND isCurrent = 1 AND confirmedAt IS NOT NULL AND confirmedAt <= ?"
    )
    .all(threshold);
  let locked = 0;
  for (const report of rows) {
    const stamp = nowIso();
    db.prepare("UPDATE weeklyReports SET status = 'locked', lockedAt = ?, lockedBy = 'system', updatedAt = ? WHERE id = ?").run(
      stamp,
      stamp,
      report.id
    );
    emitActivity({
      scopeType: 'project',
      scopeId: String(report.projectId),
      projectId: report.projectId,
      type: 'weekly.locked',
      actor: '系统',
      actorType: 'system',
      payload: { reportId: report.id, periodKey: report.periodKey, auto: true }
    });
    auditWrite({
      actor: '系统',
      actorType: 'system',
      action: 'weekly_lock',
      entityType: 'weeklyReports',
      entityId: String(report.id),
      detail: `${hours} 小时自动锁定 ${report.periodKey}`,
      before: report,
      after: db.prepare('SELECT * FROM weeklyReports WHERE id = ?').get(report.id)
    });
    notifyWeeklyLocked(report, { auto: true });
    locked += 1;
  }
  return { locked };
}

/** 批量生成给定周期（调度/补跑）；单项目事务，失败继续 */
export function runWeeklyBatch({ period = null, trigger = 'schedule', projectIds = null, now = new Date() } = {}) {
  const projects = projectIds
    ? db.prepare(`SELECT * FROM projects WHERE id IN (${projectIds.map(() => '?').join(',')})`).all(...projectIds)
    : db.prepare('SELECT * FROM projects ORDER BY id').all();
  const results = [];
  for (const project of projects.slice(0, 200)) {
    if (!ACTIVE_PROJECT_STATUSES.includes(project.status)) continue;
    const options = projectCycleOf(project);
    const target = period || lastCompletedPeriod(now, options);
    if (!target) continue;
    try {
      const outcome = generateWeeklyReport({
        projectId: project.id,
        periodKey: target.periodKey,
        trigger,
        generatedBy: trigger === 'schedule' ? 'system' : 'manual_backfill',
        actor: { name: '系统', id: null, permissions: [], dataScope: 'all' },
        skipVisibility: true
      });
      results.push({ projectId: project.id, periodKey: target.periodKey, result: outcome.result, reportId: outcome.report?.id });
    } catch (error) {
      results.push({ projectId: project.id, periodKey: target.periodKey, result: 'failed', error: error.message });
      if (error.code === 'WEEKLY_STATUS_CONFLICT') continue;
      const runId = runRecord({
        periodKey: target.periodKey,
        projectId: project.id,
        trigger,
        status: 'failed',
        error: String(error.message || '').slice(0, 500)
      });
      emitActivity({
        scopeType: 'project',
        scopeId: String(project.id),
        projectId: project.id,
        type: 'weekly.generation_failed',
        actor: '系统',
        actorType: 'system',
        payload: { periodKey: target.periodKey, reason: error.message, runId }
      });
      notifyRecipients([project.owner], {
        kind: 'weekly.generation_failed',
        title: `周报生成失败：${project.name} ${target.periodKey}`,
        body: String(error.message || '未知错误'),
        link: '/reports/weekly'
      });
    }
  }
  return { periodKey: period?.periodKey || null, results };
}

/** 待确认提醒：截止前/逾期（按模板每天 1 次去重） */
export function runWeeklyReminders(now = new Date(), { stage = 'deadline' } = {}) {
  const nowStamp = shanghaiNowIso(now);
  const day = todayStr(now);
  const rows = db
    .prepare(
      "SELECT * FROM weeklyReports WHERE status = 'pending_confirm' AND isCurrent = 1 AND confirmDeadlineAt IS NOT NULL AND confirmDeadlineAt <= ?"
    )
    .all(nowStamp);
  let sent = 0;
  for (const report of rows) {
    const pending = db
      .prepare(
        "SELECT userId, userName FROM weeklyReportConfirmations WHERE reportId = ? AND revision = ? AND status != 'confirmed'"
      )
      .all(report.id, report.revision);
    if (!pending.length) continue;
    const dedupeKey = `weekly:${stage}:${report.id}:${report.revision}:${day}`;
    if (db.prepare('SELECT 1 FROM activityEvents WHERE dedupeKey = ?').get(dedupeKey)) continue;
    emitActivity({
      scopeType: 'project',
      scopeId: String(report.projectId),
      projectId: report.projectId,
      type: stage === 'deadline' ? 'weekly.deadline' : 'weekly.overdue',
      actor: '系统',
      actorType: 'system',
      dedupeKey,
      payload: { reportId: report.id, pending: pending.length }
    });
    const project = projectRow(report.projectId);
    notifyRecipients(
      pending.map((row) => row.userName),
      {
        kind: stage === 'deadline' ? 'weekly.deadline' : 'weekly.overdue',
        title: `${stage === 'deadline' ? '确认即将截止' : '确认已逾期'}：${project?.name || ''} ${report.periodKey}`,
        body: `当前 ${confirmationStats(report.id, report.revision).confirmed}/${confirmationStats(report.id, report.revision).total} 人已确认。`,
        link: `/reports/weekly/${report.id}`
      }
    );
    sent += pending.length;
  }
  return { sent };
}

/** 启动补跑：当天 02:00–12:00 且周期运行缺失时入队 catchup */
export function startupCatchup(now = new Date()) {
  const clock = new Date(now.getTime() + 8 * 3600000).toISOString().slice(11, 16);
  if (clock < '02:00' || clock > '12:00') return { ran: false };
  return { ran: true, ...runWeeklyBatch({ trigger: 'catchup', now }) };
}

/** 升级链路：逾期 24h 通知负责人、48h 部门负责人、72h 管理员（同阶段每天 1 次） */
export function runWeeklyEscalations(now = new Date()) {
  const day = todayStr(now);
  const rows = db
    .prepare("SELECT * FROM weeklyReports WHERE status = 'pending_confirm' AND isCurrent = 1")
    .all();
  let sent = 0;
  for (const report of rows) {
    const deadline = new Date(report.confirmDeadlineAt || '').getTime();
    if (Number.isNaN(deadline)) continue;
    const hours = Math.floor((now.getTime() - deadline) / 3600000);
    const stage = hours >= 72 ? 72 : hours >= 48 ? 48 : hours >= 24 ? 24 : 0;
    if (!stage) continue;
    const stats = confirmationStats(report.id, report.revision);
    if (!stats.pending && !stats.objected) continue;
    const dedupeKey = `weekly:escalate:${report.id}:${report.revision}:${stage}:${day}`;
    if (db.prepare('SELECT 1 FROM activityEvents WHERE dedupeKey = ?').get(dedupeKey)) continue;
    const project = projectRow(report.projectId);
    const recipients = [];
    if (stage === 24) recipients.push(project?.owner);
    if (stage >= 48 && project?.departmentId) {
      const manager = db
        .prepare('SELECT u.name FROM departments d JOIN systemUsers u ON u.id = d.managerId WHERE d.id = ?')
        .get(project.departmentId);
      if (manager?.name) recipients.push(manager.name);
    }
    if (stage >= 72) {
      for (const user of db
        .prepare(
          `SELECT u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
           WHERE u.status = 'active' AND r.permissions LIKE '%system:audit%'`
        )
        .all()) {
        recipients.push(user.name);
      }
    }
    emitActivity({
      scopeType: 'project',
      scopeId: String(report.projectId),
      projectId: report.projectId,
      type: 'weekly.escalated',
      actor: '系统',
      actorType: 'system',
      dedupeKey,
      payload: { reportId: report.id, periodKey: report.periodKey, stage, remaining: stats.pending + stats.objected }
    });
    notifyRecipients(recipients.filter(Boolean), {
      kind: 'weekly.escalated',
      title: `周报确认升级：${project?.name || ''} ${report.periodKey}`,
      body: `截止后 ${stage} 小时仍有 ${stats.pending + stats.objected} 人未确认。`,
      link: `/reports/weekly/${report.id}`
    });
    sent += 1;
  }
  return { sent };
}

/** 失败重试：5/15/30 分钟退避，最多 3 次；成功后 run 置 success */
export function retryFailedWeeklyRuns(now = new Date()) {
  const rows = db
    .prepare("SELECT * FROM weeklyReportRuns WHERE status = 'failed' AND attempts < 3 ORDER BY id")
    .all();
  const backoff = [5, 15, 30];
  let retried = 0;
  for (const run of rows) {
    const finished = new Date(run.finishedAt || run.createdAt).getTime();
    const waitMinutes = backoff[Math.min(Number(run.attempts) - 1, backoff.length - 1)] || 30;
    if (now.getTime() - finished < waitMinutes * 60000) continue;
    try {
      generateWeeklyReport({
        projectId: run.projectId,
        periodKey: run.periodKey,
        trigger: 'retry',
        generatedBy: 'system',
        actor: { name: '系统', id: null, permissions: [], dataScope: 'all' },
        skipVisibility: true
      });
      retried += 1;
    } catch (error) {
      runRecord({
        periodKey: run.periodKey,
        projectId: run.projectId,
        trigger: 'retry',
        status: 'failed',
        error: String(error.message || '').slice(0, 500)
      });
    }
  }
  return { retried };
}
