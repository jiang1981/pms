import crypto from 'node:crypto';
import { configValue, db, notify } from './db.js';
import { addDays, daysBetween, toDateStr } from './date.js';
import { projectListItem } from './projects-query.js';
import { milestoneStats } from './milestone-service.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { httpError } from './validate.js';
import { inTransaction } from './transaction.js';

/**
 * P2c 部门双周点检（契约 department-board §4/§5）：
 * - 周期锚点 2027-01-04，14 天一期，结束后宽限 3 天；
 * - 客户端只提交结论/风险/行动/下一步/备注与 expectedVersion；
 * - 快照由服务端生成，同周期修正以 revision 追加，不覆盖；
 * - 只有部门负责人（departments.managerId）可提交。
 */

export const CHECKIN_CONCLUSIONS = ['on_track', 'at_risk', 'off_track'];
export const CHECKIN_CONCLUSION_LABELS = {
  on_track: '正常推进',
  at_risk: '需要关注',
  off_track: '存在风险'
};

const DEFAULTS = {
  cycleDays: 14,
  anchorDate: '2027-01-04',
  graceDays: 3
};

function positiveConfig(key, fallback) {
  const value = Number(configValue(key, undefined));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function checkinConfig() {
  const anchor = String(configValue('managementCheckinAnchorDate', DEFAULTS.anchorDate) ?? '');
  return {
    cycleDays: positiveConfig('managementCheckinCycleDays', DEFAULTS.cycleDays),
    anchorDate: /^\d{4}-\d{2}-\d{2}$/.test(anchor) ? anchor : DEFAULTS.anchorDate,
    graceDays: positiveConfig('managementCheckinGraceDays', DEFAULTS.graceDays)
  };
}

function addDaysStr(value, days) {
  return toDateStr(addDays(value, days));
}

function periodFields(index, today) {
  const config = checkinConfig();
  const start = addDaysStr(config.anchorDate, index * config.cycleDays);
  const end = addDaysStr(start, config.cycleDays - 1);
  const due = addDaysStr(end, config.graceDays);
  return {
    index,
    cycleDays: config.cycleDays,
    graceDays: config.graceDays,
    periodStart: start,
    periodEnd: end,
    checkinDue: due,
    today,
    active: today >= start,
    overdue: today > due
  };
}

/** 提醒目标周期：新周期开始后仍先追上一周期的宽限/逾期窗口 */
export function reminderPeriodAt(date = toDateStr()) {
  const today = String(date || toDateStr());
  const current = checkinPeriodAt(today);
  if (current.index <= 0) return current;
  const previous = periodFields(current.index - 1, today);
  const escalateUntil = addDaysStr(previous.checkinDue, 7);
  return today <= escalateUntil ? previous : current;
}

/** 返回指定日期所在的点检周期；早于锚点时归入首期，避免历史项目出现负周期 */
export function checkinPeriodAt(date = toDateStr()) {
  const config = checkinConfig();
  const today = typeof date === 'string' ? date : toDateStr(date);
  const offset = daysBetween(config.anchorDate, today);
  const index = Math.max(0, Math.floor(offset / config.cycleDays));
  const start = addDaysStr(config.anchorDate, index * config.cycleDays);
  const end = addDaysStr(start, config.cycleDays - 1);
  const due = addDaysStr(end, config.graceDays);
  return {
    index,
    cycleDays: config.cycleDays,
    graceDays: config.graceDays,
    periodStart: start,
    periodEnd: end,
    checkinDue: due,
    today,
    active: today >= start,
    overdue: today > due
  };
}

export function checkinPeriodByStart(periodStart) {
  const config = checkinConfig();
  const start = String(periodStart || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const offset = daysBetween(config.anchorDate, start);
  if (offset < 0 || offset % config.cycleDays !== 0) return null;
  const end = addDaysStr(start, config.cycleDays - 1);
  return {
    index: Math.floor(offset / config.cycleDays),
    cycleDays: config.cycleDays,
    graceDays: config.graceDays,
    periodStart: start,
    periodEnd: end,
    checkinDue: addDaysStr(end, config.graceDays),
    today: toDateStr(),
    active: toDateStr() >= start,
    overdue: toDateStr() > addDaysStr(end, config.graceDays)
  };
}

function latestCheckin(projectId, periodStart) {
  return db
    .prepare(
      'SELECT * FROM managementCheckins WHERE projectId = ? AND periodStart = ? ORDER BY revision DESC, id DESC LIMIT 1'
    )
    .get(Number(projectId), String(periodStart));
}

function checkinView(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.projectId,
    departmentId: row.departmentId,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    revision: Number(row.revision) || 1,
    conclusion: row.conclusion,
    conclusionLabel: CHECKIN_CONCLUSION_LABELS[row.conclusion] || row.conclusion,
    risks: row.risks || '',
    actions: row.actions || '',
    nextSteps: row.nextSteps || '',
    note: row.note || '',
    progressSnapshot: safeParse(row.progressSnapshot),
    healthSnapshot: safeParse(row.healthSnapshot),
    milestoneSnapshot: safeParse(row.milestoneSnapshot),
    issueSnapshot: safeParse(row.issueSnapshot),
    checkinBy: row.checkinBy,
    checkinById: row.checkinById ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function safeParse(value) {
  try {
    return JSON.parse(value || '{}');
  } catch {
    return {};
  }
}

/** 当前周期点检状态：done / due / overdue / not_required */
export function managementCheckinSummary(projectId, period = checkinPeriodAt()) {
  const project = db
    .prepare('SELECT id, status, departmentId FROM projects WHERE id = ?')
    .get(Number(projectId));
  if (!project) {
    return {
      status: 'not_required',
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      due: period.checkinDue,
      lastAt: null,
      lastBy: null,
      revision: 0,
      conclusion: null
    };
  }
  const latest = latestCheckin(projectId, period.periodStart);
  const closed = ['completed', 'aborted', 'archived'].includes(project.status);
  const status = closed
    ? 'not_required'
    : !period.active
      ? 'not_started'
      : latest
        ? 'done'
        : period.overdue
          ? 'overdue'
          : 'due';
  return {
    status,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    due: period.checkinDue,
    lastAt: latest?.createdAt || null,
    lastBy: latest?.checkinBy || null,
    revision: latest ? Number(latest.revision) : 0,
    conclusion: latest?.conclusion || null
  };
}

/** P2e：批量点检摘要，口径与 managementCheckinSummary 一致 */
export function managementCheckinSummaryBatch(projectRows, period = checkinPeriodAt(), prefetched = null) {
  const rows = (projectRows || []).filter(Boolean);
  const result = new Map();
  const ids = rows.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
  const latestByProject = new Map();
  if (prefetched) {
    for (const [key, row] of prefetched) {
      if (row) latestByProject.set(Number(key), row);
    }
  } else if (ids.length) {
    const latestRows = db
      .prepare(
        `SELECT * FROM managementCheckins
         WHERE periodStart = ? AND projectId IN (${ids.map(() => '?').join(',')})
         ORDER BY projectId, revision DESC, id DESC`
      )
      .all(String(period.periodStart), ...ids);
    for (const row of latestRows) {
      if (!latestByProject.has(Number(row.projectId))) latestByProject.set(Number(row.projectId), row);
    }
  }
  for (const project of rows) {
    const projectId = Number(project.id);
    const latest = latestByProject.get(projectId) || null;
    const closed = ['completed', 'aborted', 'archived'].includes(project.status);
    const status = closed
      ? 'not_required'
      : !period.active
        ? 'not_started'
        : latest
          ? 'done'
          : period.overdue
            ? 'overdue'
            : 'due';
    result.set(projectId, {
      status,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      due: period.checkinDue,
      lastAt: latest?.createdAt || null,
      lastBy: latest?.checkinBy || null,
      revision: latest ? Number(latest.revision) : 0,
      conclusion: latest?.conclusion || null
    });
  }
  return result;
}

function issueStats(projectId) {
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

function progressSnapshotOf(req, project) {
  const tasks = db
    .prepare(
      `SELECT t.* FROM tasks t
       WHERE t.projectId = ? AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)`
    )
    .all(Number(project.id));
  const totalBac = tasks.reduce((sum, task) => sum + Math.max(0, Number(task.bacHours) || 0), 0);
  const confirmed = totalBac
    ? tasks.reduce((sum, task) => sum + Math.max(0, Number(task.bacHours) || 0) * (Number(task.confirmedProgress) || 0), 0) /
      totalBac
    : 0;
  const self = totalBac
    ? tasks.reduce((sum, task) => sum + Math.max(0, Number(task.bacHours) || 0) * (Number(task.selfProgress) || 0), 0) /
      totalBac
    : 0;
  const listItem = projectListItem(req, project.id);
  return {
    confirmed: Math.round(confirmed),
    self: Math.round(self),
    expected: Number(listItem?.expectedProgress) || 0,
    taskDone: tasks.filter((task) => Number(task.confirmedProgress) >= 100).length,
    taskTotal: tasks.length,
    projectVersion: Number(project.version) || 1
  };
}

/** 服务端唯一快照生成入口：点检创建与下钻共用 */
export function buildCheckinSnapshot(req, project) {
  const listItem = projectListItem(req, project.id);
  const milestone = milestoneStats(project.id);
  const snapshot = {
    progressSnapshot: progressSnapshotOf(req, project),
    healthSnapshot: {
      score: Number(listItem?.health?.score ?? 0),
      level: listItem?.health?.tone || 'neutral',
      reasons: listItem?.health?.reasons || [],
      source: listItem?.health?.source || 'auto'
    },
    milestoneSnapshot: {
      total: milestone.total,
      achieved: milestone.achieved,
      missed: milestone.missed,
      nextDueDate: milestone.nextDueDate || null,
      confidence: milestone.confidence || 'medium'
    },
    issueSnapshot: issueStats(project.id)
  };
  // 快照内容指纹：任务进度/健康/里程碑/Issue 任一变化都会产生新版本，避免只看 projects.version
  const digest = crypto
    .createHash('sha1')
    .update(JSON.stringify([
      snapshot.progressSnapshot,
      snapshot.healthSnapshot,
      snapshot.milestoneSnapshot,
      snapshot.issueSnapshot
    ]))
    .digest('hex');
  const revision = Number(BigInt(`0x${digest.slice(0, 8)}`) % 2147483647n) || 1;
  return { ...snapshot, snapshotVersion: digest, snapshotRevision: revision };
}

function assertDepartmentManager(req, project) {
  const managerId = Number(
    db.prepare('SELECT managerId FROM departments WHERE id = ?').get(Number(project.departmentId))?.managerId
  );
  if (!Number.isInteger(managerId) || managerId !== Number(req.user?.id)) {
    throw httpError(403, '只有部门负责人可以记录双周点检', { code: 'BOARD_FORBIDDEN' });
  }
}

export function assertProjectInDepartment(project, departmentIds) {
  if (!project.departmentId || !departmentIds.includes(Number(project.departmentId))) {
    throw httpError(404, '项目不在当前部门范围', { code: 'PROJECT_NOT_FOUND' });
  }
}

export function createManagementCheckin(req, body = {}) {
  return inTransaction(() => createManagementCheckinLocked(req, body));
}

function createManagementCheckinLocked(req, body = {}) {
  const projectId = Number(body.projectId);
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  assertDepartmentManager(req, project);
  if (['completed', 'aborted', 'archived'].includes(project.status)) {
    throw httpError(409, '项目已结束，无需点检', { code: 'CHECKIN_NOT_REQUIRED' });
  }
  const expectedVersion = Number(body.expectedVersion);
  const expectedSnapshot = String(body.expectedSnapshot || '');
  if (!Number.isInteger(expectedVersion) && !expectedSnapshot) {
    throw httpError(400, '请带项目快照版本号提交点检', { code: 'INVALID_ARGUMENT', field: 'expectedVersion' });
  }
  const conclusion = String(body.conclusion || '');
  if (!CHECKIN_CONCLUSIONS.includes(conclusion)) {
    throw httpError(400, '点检结论不合法', { code: 'INVALID_ARGUMENT', field: 'conclusion' });
  }
  const text = (value, max, field) => {
    const output = String(value || '').trim();
    if (output.length > max) {
      throw httpError(400, `${field} 最多 ${max} 字`, { code: 'INVALID_ARGUMENT', field });
    }
    return output;
  };
  const risks = text(body.risks, 800, '风险');
  const actions = text(body.actions, 800, '行动项');
  const nextSteps = text(body.nextSteps, 800, '下一步');
  const note = text(body.note, 500, '备注');
  const period = checkinPeriodAt();
  if (!period.active) {
    throw httpError(409, '双周点检尚未开始，不能提前写入', { code: 'CHECKIN_NOT_STARTED' });
  }

  const snapshot = buildCheckinSnapshot(req, project);
  const contentMatches = expectedSnapshot
    ? expectedSnapshot === snapshot.snapshotVersion
    : expectedVersion === snapshot.snapshotRevision;
  if (!contentMatches) {
    throw httpError(409, '项目数据已更新，请使用最新快照重新提交', {
      code: 'CHECKIN_SNAPSHOT_STALE',
      details: {
        latest: snapshot,
        version: Number(project.version) || 1,
        snapshotVersion: snapshot.snapshotVersion,
        snapshotRevision: snapshot.snapshotRevision
      }
    });
  }

  const latest = latestCheckin(project.id, period.periodStart);
  const revision = latest ? Number(latest.revision) + 1 : 1;
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO managementCheckins
        (projectId, departmentId, periodStart, periodEnd, revision, conclusion, risks, actions, nextSteps, note,
         progressSnapshot, healthSnapshot, milestoneSnapshot, issueSnapshot, checkinBy, checkinById, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      project.id,
      project.departmentId ?? null,
      period.periodStart,
      period.periodEnd,
      revision,
      conclusion,
      risks,
      actions,
      nextSteps,
      note,
      JSON.stringify(snapshot.progressSnapshot),
      JSON.stringify(snapshot.healthSnapshot),
      JSON.stringify(snapshot.milestoneSnapshot),
      JSON.stringify(snapshot.issueSnapshot),
      req.actorName || req.actor?.name || 'system',
      req.user?.id ?? null,
      now,
      now
    );
  const row = db.prepare('SELECT * FROM managementCheckins WHERE id = ?').get(Number(info.lastInsertRowid));

  auditWrite({
    actor: req.actorName || 'system',
    actorId: req.user?.id ?? null,
    actorType: 'user',
    action: 'management_checkin_created',
    entityType: 'managementCheckin',
    entityId: row.id,
    target: project.code,
    detail: `双周点检 ${period.periodStart} · ${CHECKIN_CONCLUSION_LABELS[conclusion]}`,
    before: latest ? { revision: latest.revision, conclusion: latest.conclusion } : null,
    after: { revision, conclusion, periodStart: period.periodStart },
    requestId: req.context?.requestId || '',
    ip: req.context?.ip || ''
  });
  emitActivity({
    scopeType: 'department',
    scopeId: String(project.departmentId || ''),
    projectId: project.id,
    type: 'management_checkin.created',
    actor: req.actorName || 'system',
    actorType: 'user',
    payload: {
      projectId: project.id,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      revision,
      conclusion,
      checkinBy: row.checkinBy
    }
  });

  return {
    checkin: checkinView(row),
    revision,
    next: managementCheckinSummary(project.id, period),
    snapshot
  };
}

export function getManagementCheckins({
  departmentId = null,
  projectId = null,
  periodStart = null,
  page = 1,
  size = 20
} = {}) {
  const period = periodStart ? checkinPeriodByStart(periodStart) : checkinPeriodAt();
  const targetStart = period?.periodStart || checkinPeriodAt().periodStart;
  const limit = Math.min(Math.max(Number(size) || 20, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const clauses = ['periodStart = ?'];
  const params = [targetStart];
  if (departmentId) {
    clauses.push('departmentId = ?');
    params.push(Number(departmentId));
  }
  if (projectId) {
    clauses.push('projectId = ?');
    params.push(Number(projectId));
  }
  const where = clauses.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS count FROM managementCheckins WHERE ${where}`).get(...params).count;
  const items = db
    .prepare(
      `SELECT * FROM managementCheckins WHERE ${where}
       ORDER BY createdAt DESC, revision DESC LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset)
    .map(checkinView);
  return { items, total, page: Math.max(Number(page) || 1, 1), size: limit, period };
}

/** CSV 导出：完整筛选结果，不做 100 行分页截断（上限由调用方按 appConfig 校验） */
export function managementCheckinsForExport({ departmentId = null, projectId = null, periodStart = null } = {}) {
  const period = periodStart ? checkinPeriodByStart(periodStart) : checkinPeriodAt();
  const targetStart = period?.periodStart || checkinPeriodAt().periodStart;
  const clauses = ['periodStart = ?'];
  const params = [targetStart];
  if (departmentId) {
    clauses.push('departmentId = ?');
    params.push(Number(departmentId));
  }
  if (projectId) {
    clauses.push('projectId = ?');
    params.push(Number(projectId));
  }
  return db
    .prepare(
      `SELECT * FROM managementCheckins WHERE ${clauses.join(' AND ')}
       ORDER BY createdAt DESC, revision DESC`
    )
    .all(...params)
    .map(checkinView);
}

export function checkinHistory(projectId, limit = 3) {
  return db
    .prepare(
      'SELECT * FROM managementCheckins WHERE projectId = ? ORDER BY periodStart DESC, revision DESC, id DESC LIMIT ?'
    )
    .all(Number(projectId), Number(limit))
    .map(checkinView);
}

export function currentCheckinWithSnapshot(projectId) {
  const period = checkinPeriodAt();
  const latest = latestCheckin(projectId, period.periodStart);
  return { period, latest: checkinView(latest) };
}

/** 双周点检提醒：周期结束日与逾期第 1 天各一次，逾期第 7 天升级管理员 */
export function runManagementCheckinReminders({ date = toDateStr() } = {}) {
  const today = String(date || toDateStr());
  const period = reminderPeriodAt(today);
  // 锚点尚未开始时不产生任何「未来周期」提醒
  if (today < period.periodStart || today < period.periodEnd) return { reminders: 0, escalated: 0 };
  const projects = db
    .prepare(
      `SELECT p.*, d.name AS departmentName, d.managerId
       FROM projects p LEFT JOIN departments d ON d.id = p.departmentId
       WHERE p.status IN ('planning', 'in_progress', 'on_hold') AND p.departmentId IS NOT NULL`
    )
    .all();
  const managerName = db.prepare('SELECT name FROM systemUsers WHERE id = ?');
  const insertReminder = db.prepare(
    `INSERT OR IGNORE INTO managementCheckinReminders (departmentId, projectId, periodStart, kind, sentAt)
     VALUES (?, ?, ?, ?, ?)`
  );
  const auditors = db
    .prepare(
      `SELECT DISTINCT u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
       WHERE u.status = 'active' AND r.permissions LIKE '%system:audit%'`
    )
    .all()
    .map((row) => row.name);
  let reminders = 0;
  let escalated = 0;
  for (const project of projects) {
    const done = latestCheckin(project.id, period.periodStart);
    if (done) continue;
    const manager = project.managerId ? managerName.get(project.managerId)?.name : null;
    if (!manager) continue;
    const overdueDays = daysBetween(period.checkinDue, today);
    const kind =
      today <= period.periodEnd ? 'due' : overdueDays === 1 ? 'overdue1' : overdueDays >= 7 ? 'escalate' : '';
    if (!kind) continue;
    const inserted = insertReminder.run(
      project.departmentId,
      project.id,
      period.periodStart,
      kind,
      new Date().toISOString()
    );
    if (!Number(inserted.changes)) continue;
    if (kind === 'escalate') {
      escalated += 1;
      for (const name of auditors) {
        notify({
          kind: 'management_checkin_overdue',
          title: `双周点检逾期 7 天：${project.code} ${project.name}`,
          body: `${project.departmentName || '部门'} · ${project.owner} 负责的项目本周期尚未点检，请管理员关注。`,
          recipient: name,
          link: `/board?departmentId=${project.departmentId}`
        });
      }
      emitActivity({
        scopeType: 'department',
        scopeId: String(project.departmentId || ''),
        projectId: project.id,
        type: 'management_checkin.overdue',
        actor: 'system',
        actorType: 'system',
        payload: { periodStart: period.periodStart, days: overdueDays }
      });
    } else {
      // 提醒同时覆盖部门负责人与项目负责人，避免只在部门层积压
      const recipients = new Set([manager, project.owner].filter(Boolean));
      for (const recipient of recipients) {
        notify({
          kind: 'management_checkin_todo',
          title: `待点检：${project.code} ${project.name}`,
          body: `${project.departmentName || '部门'} 双周点检将于 ${period.checkinDue} 截止，请部门负责人记录本周期结论。`,
          recipient,
          link: `/board?departmentId=${project.departmentId}`
        });
      }
      emitActivity({
        scopeType: 'department',
        scopeId: String(project.departmentId || ''),
        projectId: project.id,
        type: kind === 'due' ? 'management_checkin.due' : 'management_checkin.overdue',
        actor: 'system',
        actorType: 'system',
        payload: { periodStart: period.periodStart, kind, days: overdueDays }
      });
      reminders += 1;
    }
  }
  return { reminders, escalated, period };
}
