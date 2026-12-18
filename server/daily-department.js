import { db } from './db.js';
import { safeJson } from './domain.js';
import { addDays, shanghaiDateStr, shanghaiNowIso, toUtcDate } from './weekly-period.js';
import {
  can,
  normalizeDataScope,
  DEFAULT_DATA_SCOPE
} from './rbac.js';
import { dataScopeOf, departmentSubtree } from './data-scope.js';

/**
 * P3 日报部门化（契约 §3）：
 * - 提交时冻结部门、项目、条目与进度变化为 submittedSnapshot；
 * - 部门管理员按 dataScope 只读本部门全员日报，缺报按「应报人」统计；
 * - 补交上一期成功后返回状态提示，避免「提交成功但无下文」。
 */

const ACTIVE_PROJECT_STATUSES = ['in_progress', 'on_hold'];

/** 作者主部门：systemUsers.departmentId → 最近项目成员关系所属部门 */
export function resolveAuthorDepartment(actorName) {
  if (!actorName) return null;
  const user = db
    .prepare('SELECT id, name, departmentId FROM systemUsers WHERE name = ? ORDER BY id LIMIT 1')
    .get(actorName);
  if (user?.departmentId) {
    const department = db.prepare('SELECT id, name FROM departments WHERE id = ?').get(user.departmentId);
    if (department) return { id: Number(department.id), name: department.name };
  }
  const fallback = db
    .prepare(
      `SELECT p.departmentId AS departmentId, d.name AS departmentName
       FROM projectMembers m
       JOIN projects p ON p.id = m.projectId
       LEFT JOIN departments d ON d.id = p.departmentId
       WHERE m.userName = ? AND p.departmentId IS NOT NULL
       ORDER BY m.createdAt DESC, m.id DESC
       LIMIT 1`
    )
    .get(actorName);
  if (fallback?.departmentId) {
    return { id: Number(fallback.departmentId), name: fallback.departmentName || '' };
  }
  return null;
}

function reportProjectRows(reportId) {
  return db
    .prepare(
      `SELECT p.id, p.code, p.name
       FROM dailyReportProjects dp JOIN projects p ON p.id = dp.projectId
       WHERE dp.reportId = ? ORDER BY p.id`
    )
    .all(reportId);
}

function reportItemRows(reportId) {
  return db.prepare('SELECT * FROM dailyReportItems WHERE reportId = ? ORDER BY id').all(reportId);
}

/**
 * 提交时冻结的快照（契约 §3.2）。只写一次；已提交后不再重写。
 * backfilled=true 用于历史日报回填，标明来源为迁移重建。
 */
export function buildSubmittedSnapshot(report, { department = null, backfilled = false, makeupForPeriod = '' } = {}) {
  const items = reportItemRows(report.id);
  const projects = reportProjectRows(report.id);
  const author = db
    .prepare('SELECT id, name FROM systemUsers WHERE name = ? ORDER BY id LIMIT 1')
    .get(report.author);
  const progress = items
    .filter((item) => item.taskId)
    .map((item) => ({
      taskId: item.taskId,
      before: Number(item.progressBefore) || 0,
      after: Number(item.progressAfter) || 0
    }));
  const withProgress = progress.filter((item) => item.after !== item.before).length;
  const evidenceCount = items.length
    ? Number(
        db
          .prepare(
            `SELECT COUNT(*) AS count FROM dailyReportEvidence e
             JOIN dailyReportItems i ON i.id = e.itemId WHERE i.reportId = ?`
          )
          .get(report.id)?.count || 0
      )
    : 0;
  const submittedAt = report.submittedAt || report.updatedAt || new Date().toISOString();
  const submittedLocal = shanghaiDateStr(new Date(submittedAt));
  return {
    schemaVersion: 1,
    submittedAt: shanghaiNowIso(new Date(submittedAt)),
    author: { id: author?.id ?? null, name: report.author },
    department: department ? { id: department.id, name: department.name || '' } : null,
    projects: projects.map((project) => ({ id: project.id, code: project.code, name: project.name })),
    items: {
      count: items.length,
      taskCount: items.filter((item) => item.taskId).length,
      withProgress,
      withEvidence: evidenceCount
    },
    progress,
    blockers: items.filter((item) => String(item.blocker || '').trim()).length,
    status: report.status,
    late: Boolean(Number(report.lateFlag)) || submittedLocal > report.reportDate,
    makeupForPeriod: makeupForPeriod || report.makeupForPeriod || '',
    backfilled
  };
}

/** 补交提示：按该期周报当前状态给出可执行文案（契约 §3.4） */
export function makeupHint(report) {
  const periodKey = report?.makeupForPeriod || '';
  if (!periodKey) return null;
  const projectId = db
    .prepare('SELECT projectId FROM dailyReportProjects WHERE reportId = ? ORDER BY projectId LIMIT 1')
    .get(report.id)?.projectId;
  const weekly = projectId
    ? db
        .prepare(
          `SELECT id, status FROM weeklyReports
           WHERE projectId = ? AND periodKey = ? AND isCurrent = 1 LIMIT 1`
        )
        .get(projectId, periodKey)
    : null;
  const hints = {
    missing: '已补交上一期日报；该期周报尚未生成，生成时会纳入。',
    draft: '已补交上一期日报；该期周报尚未发布，负责人可重新生成纳入。',
    pending_confirm: '已补交上一期日报；负责人可重新生成，确认进度将重置。',
    confirmed: '已补交上一期日报；该期周报已落盘，不会写入，可在下一期「上期结转」查看。',
    locked: '已补交上一期日报；该期周报已锁定，不会写入，可在下一期「上期结转」查看。'
  };
  const status = weekly?.status || 'missing';
  return {
    isMakeup: true,
    periodKey,
    weeklyReportId: weekly?.id ?? null,
    weeklyStatus: status,
    hint: hints[status] || hints.missing,
    href: weekly?.id ? `/reports/weekly/${weekly.id}` : ''
  };
}

/** 日报视图统一附加：department / submittedSnapshot / makeup / late */
export function enrichDailyReport(report) {
  if (!report) return report;
  let snapshot = {};
  try {
    snapshot = report.submittedSnapshot ? safeJson(report.submittedSnapshot, {}) : {};
  } catch {
    snapshot = {};
  }
  return {
    ...report,
    department: report.departmentId
      ? { id: Number(report.departmentId), name: report.departmentNameSnapshot || '' }
      : null,
    submittedSnapshot: snapshot,
    makeup: makeupHint(report)
  };
}

/** 部门日报视图可用性：daily:viewDept + 部门档位 */
export function canViewDepartmentDaily(actor, req = null) {
  if (!actor || !can(actor, 'daily:viewDept')) return false;
  const scope = req ? dataScopeOf(req) : normalizeDataScope(actor.dataScope, DEFAULT_DATA_SCOPE);
  return ['all', 'department', 'departmentAndSub'].includes(scope);
}

/** 部门及可见下级：all 不限，departmentAndSub 含下级，department 仅本部门 */
export function visibleDepartmentIds(actor, req, departmentId) {
  const scope = req ? dataScopeOf(req) : normalizeDataScope(actor.dataScope, DEFAULT_DATA_SCOPE);
  if (scope === 'all') return departmentId ? [Number(departmentId)] : [];
  if (scope === 'departmentAndSub') return departmentSubtree(Number(departmentId)).map((row) => Number(row.id));
  return [Number(departmentId)];
}

function weekdayCount(from, to) {
  let count = 0;
  let cursor = from;
  let guard = 0;
  while (cursor && cursor <= to && guard < 400) {
    guard += 1;
    const day = toUtcDate(cursor)?.getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
    cursor = addDays(cursor, 1);
  }
  return count;
}

/** 应报人：部门内启用账号，且至少有一个进行中项目的任务或成员关系 */
export function departmentExpectedReporters(departmentIds) {
  if (!departmentIds.length) return [];
  const placeholders = departmentIds.map(() => '?').join(',');
  const users = db
    .prepare(
      `SELECT id, name, departmentId FROM systemUsers
       WHERE status = 'active' AND departmentId IN (${placeholders})
       ORDER BY id`
    )
    .all(...departmentIds);
  const activeProjects = new Set(
    db
      .prepare(
        `SELECT id FROM projects WHERE status IN (${ACTIVE_PROJECT_STATUSES.map(() => '?').join(',')})`
      )
      .all(...ACTIVE_PROJECT_STATUSES)
      .map((row) => Number(row.id))
  );
  const assignees = new Set(
    db
      .prepare('SELECT DISTINCT userName FROM taskAssignees')
      .all()
      .map((row) => row.userName)
  );
  const taskRows = db
    .prepare('SELECT assignee, assignees FROM tasks')
    .all();
  const taskNames = new Set();
  for (const task of taskRows) {
    if (task.assignee) taskNames.add(task.assignee);
    for (const name of safeJson(task.assignees, [])) taskNames.add(name);
  }
  const members = new Map(
    db
      .prepare('SELECT userName, projectId FROM projectMembers')
      .all()
      .map((row) => [row.userName, Number(row.projectId)])
  );
  return users.filter((user) => {
    if (assignees.has(user.name) || taskNames.has(user.name)) return true;
    const projectId = members.get(user.name);
    return projectId ? activeProjects.has(projectId) : false;
  });
}

/**
 * P3 应报口径（S1.2 收尾）：部门日报汇总、驾驶舱 reports 段、本期结论与指标 CSV 共用同一分母。
 * - departmentIds 为空时按全部部门统计（全量驾驶舱），用户仍只按自己的主部门归属一次；
 * - names 只包含所选部门内的启用应报人，不因参与其他部门项目而跨部门出现。
 */
export function dailyScope(departmentIds = null) {
  const ids = (
    departmentIds && departmentIds.length
      ? departmentIds
      : db.prepare('SELECT id FROM departments ORDER BY id').all().map((row) => Number(row.id))
  ).map((row) => Number(row));
  const people = departmentExpectedReporters(ids);
  return {
    departmentIds: ids,
    names: new Set(people.map((person) => person.name)),
    people
  };
}

/** 部门日报汇总（契约 §3.5 P3-D3）；应报口径与驾驶舱 reports 段共用 dailyScope */
export function departmentDailySummary({ departmentId, from, to, departmentIds = null }) {
  const department = db.prepare('SELECT id, name FROM departments WHERE id = ?').get(Number(departmentId));
  const ids = departmentIds && departmentIds.length ? departmentIds : [Number(departmentId)];
  const people = dailyScope(ids).people;
  const placeholders = ids.map(() => '?').join(',');
  const reports = db
    .prepare(
      `SELECT id, author, reportDate, status, submittedAt, lateFlag FROM dailyReports
       WHERE departmentId IN (${placeholders})
         AND reportDate BETWEEN ? AND ?
         AND status IN ('submitted', 'reviewed', 'locked')`
    )
    .all(...ids, from, to);
  const expectedDays = weekdayCount(from, to);
  const rows = people.map((user) => {
    const mine = reports.filter((report) => report.author === user.name);
    const submittedDays = new Set(mine.map((report) => report.reportDate)).size;
    const late = mine.filter(
      (report) => Number(report.lateFlag) === 1 || (report.submittedAt && shanghaiDateStr(new Date(report.submittedAt)) > report.reportDate)
    ).length;
    const last = mine
      .map((report) => report.submittedAt)
      .filter(Boolean)
      .sort()
      .at(-1);
    return {
      userId: user.id,
      name: user.name,
      departmentId: user.departmentId,
      expectedDays,
      submitted: submittedDays,
      late,
      missing: Math.max(0, expectedDays - submittedDays),
      lastSubmittedAt: last ? shanghaiNowIso(new Date(last)) : null
    };
  });
  const totals = rows.reduce(
    (acc, row) => ({
      expectedDays: acc.expectedDays + row.expectedDays,
      submitted: acc.submitted + row.submitted,
      late: acc.late + row.late,
      missing: acc.missing + row.missing
    }),
    { expectedDays: 0, submitted: 0, late: 0, missing: 0 }
  );
  return {
    department: department ? { id: Number(department.id), name: department.name } : { id: Number(departmentId), name: '' },
    from,
    to,
    people: rows,
    summary: {
      people: rows.length,
      ...totals,
      coverage: totals.expectedDays ? Math.round((totals.submitted / totals.expectedDays) * 1000) / 1000 : 0
    }
  };
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 部门日报导出 CSV（列：日期/姓名/部门/项目/状态/迟报） */
export function departmentDailyCsv({ departmentId, from, to, departmentIds = null }) {
  const ids = departmentIds && departmentIds.length ? departmentIds : [Number(departmentId)];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT r.reportDate, r.author, r.status, r.submittedAt, r.lateFlag,
              r.departmentNameSnapshot AS departmentName,
              (SELECT GROUP_CONCAT(p.name, '、')
                 FROM dailyReportProjects dp JOIN projects p ON p.id = dp.projectId
                WHERE dp.reportId = r.id) AS projectNames
       FROM dailyReports r
       WHERE r.departmentId IN (${placeholders}) AND r.reportDate BETWEEN ? AND ?
         AND r.status IN ('submitted', 'reviewed', 'locked')
       ORDER BY r.reportDate DESC, r.author`
    )
    .all(...ids, from, to);
  const header = ['日期', '姓名', '部门', '项目', '状态', '迟报'];
  const lines = rows.map((row) =>
    [
      row.reportDate,
      row.author,
      row.departmentName || '',
      row.projectNames || '',
      row.status,
      Number(row.lateFlag) === 1 ||
      (row.submittedAt && shanghaiDateStr(new Date(row.submittedAt)) > row.reportDate)
        ? '是'
        : '否'
    ]
      .map(csvCell)
      .join(',')
  );
  return `\ufeff${[header.join(','), ...lines].join('\n')}`;
}
