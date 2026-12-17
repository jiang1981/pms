import { db } from './db.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { buildSubmittedSnapshot, resolveAuthorDepartment } from './daily-department.js';

/**
 * P3 迁移（契约 §10.1/§10.2）：
 * - 新建周报五表：weeklyReports / weeklyReportItems / weeklyReportConfirmations /
 *   weeklyReportObjections / weeklyReportRuns；
 * - dailyReports 增部门快照列，projects 增周期列；
 * - 回填日报部门与提交快照、项目默认周期、里程碑点检 confidence（P2-L1）；
 * - 种子 11 个周报通知模板与 7 个周期配置；
 * - 写 schemaMeta p3.daily / p3.weekly / p3.scheduler，失败整体回滚。
 * 只增不删，全部幂等，由 db.js 启动迁移在同一事务内调用。
 */

export const P3_SCHEMA_VERSIONS = {
  'p3.daily': '2026.12.p3.daily',
  'p3.weekly': '2026.12.p3.weekly',
  'p3.scheduler': '2026.12.p3.scheduler'
};

const WEEKLY_TEMPLATES = [
  ['weekly.generated', '周报已生成', 'inbox', '周报已生成：{{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报已生成，请补充叙事并发布：{{link}}', ['projectName', 'periodKey', 'link']],
  ['weekly.confirm_todo', '周报待确认', 'inbox', '待确认：{{projectName}} {{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报等待你确认，截止 {{deadline}}：{{link}}', ['projectName', 'periodKey', 'deadline', 'link']],
  ['weekly.deadline', '周报确认截止提醒', 'inbox', '确认即将截止：{{projectName}} {{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报 {{deadline}} 截止确认，请尽快处理：{{link}}', ['projectName', 'periodKey', 'deadline', 'link']],
  ['weekly.overdue', '周报逾期提醒', 'inbox', '确认已逾期：{{projectName}} {{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报确认已逾期，当前 {{confirmed}}/{{total}} 人已确认：{{link}}', ['projectName', 'periodKey', 'confirmed', 'total', 'link']],
  ['weekly.escalated', '周报确认升级', 'inbox', '周报确认升级：{{projectName}} {{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报截至 {{stage}} 仍有 {{remaining}} 人未确认：{{link}}', ['projectName', 'periodKey', 'stage', 'remaining', 'link']],
  ['weekly.objection_raised', '周报异议', 'inbox', '新的周报异议：{{projectName}} {{periodKey}}', '{{raisedBy}} 对「{{itemTitle}}」提出异议：{{reason}}', ['projectName', 'periodKey', 'raisedBy', 'itemTitle', 'reason']],
  ['weekly.objection_resolved', '周报异议已处理', 'inbox', '异议已处理：{{projectName}} {{periodKey}}', '你对「{{itemTitle}}」的异议已被{{status}}，请重新确认周报：{{link}}', ['projectName', 'periodKey', 'itemTitle', 'status', 'link']],
  ['weekly.confirmed', '周报全员确认', 'inbox', '周报已全员确认：{{projectName}} {{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报已全员确认，24 小时内自动锁定或由你手动锁定：{{link}}', ['projectName', 'periodKey', 'link']],
  ['weekly.locked', '周报已锁定', 'inbox', '周报已锁定：{{projectName}} {{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报已锁定，内容不再变更：{{link}}', ['projectName', 'periodKey', 'link']],
  ['weekly.reopened', '周报已重开', 'inbox', '周报已重开：{{projectName}} {{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报因「{{reason}}」重开，请重新确认：{{link}}', ['projectName', 'periodKey', 'reason', 'link']],
  ['weekly.generation_failed', '周报生成失败', 'inbox', '周报生成失败：{{projectName}} {{periodKey}}', '{{projectName}} 的 {{periodKey}} 周报生成失败：{{reason}}（runId {{runId}}）', ['projectName', 'periodKey', 'reason', 'runId']]
];

const P3_CONFIG = {
  weeklyReportDefaultCycle: 'weekly',
  weeklyReportGenerateHour: '02:00',
  weeklyReportConfirmHour: '09:00',
  weeklyReportAutoLockHours: 24,
  weeklyReportReopenWindowDays: 7,
  weeklyReportRetentionYears: 3,
  weeklyReportMaxConfirmers: 50,
  weeklyReportBiweeklyAnchor: '2027-01-04',
  weeklyReportBackfillWeeks: 12
};

function nowIso() {
  return new Date().toISOString();
}

function columnsOf(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

function ensureColumn(table, name, definition) {
  if (columnsOf(table).includes(name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  return true;
}

function setSchemaValue(key, value) {
  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

function createTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS weeklyReports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      departmentId INTEGER,
      periodType TEXT NOT NULL DEFAULT 'weekly',
      periodKey TEXT NOT NULL,
      periodStart TEXT NOT NULL,
      periodEnd TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      isCurrent INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'draft',
      generationKey TEXT NOT NULL DEFAULT '',
      generatedAt TEXT,
      generatedBy TEXT NOT NULL DEFAULT 'system',
      sourceCutoffAt TEXT,
      generateDueAt TEXT,
      confirmDeadlineAt TEXT,
      summary TEXT NOT NULL DEFAULT '',
      nextPlan TEXT NOT NULL DEFAULT '',
      risksNarrative TEXT NOT NULL DEFAULT '',
      narrativeMeta TEXT NOT NULL DEFAULT '{}',
      statsSnapshot TEXT NOT NULL DEFAULT '{}',
      projectVersionSnapshot INTEGER NOT NULL DEFAULT 0,
      publishedAt TEXT,
      publishedBy TEXT,
      confirmedAt TEXT,
      lockedAt TEXT,
      lockedBy TEXT,
      reopenedAt TEXT,
      reopenedBy TEXT,
      reopenReason TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_weekly_project_period_rev
      ON weeklyReports(projectId, periodKey, revision);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_weekly_project_period_current
      ON weeklyReports(projectId, periodKey) WHERE isCurrent = 1;
    CREATE INDEX IF NOT EXISTS idx_weekly_dept_period
      ON weeklyReports(departmentId, periodKey, status);
    CREATE INDEX IF NOT EXISTS idx_weekly_status_deadline
      ON weeklyReports(status, confirmDeadlineAt);
    CREATE INDEX IF NOT EXISTS idx_weekly_project_period
      ON weeklyReports(projectId, periodStart DESC);

    CREATE TABLE IF NOT EXISTS weeklyReportItems (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reportId INTEGER NOT NULL REFERENCES weeklyReports(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 1,
      section TEXT NOT NULL,
      sourceType TEXT NOT NULL DEFAULT '',
      sourceId TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      owner TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      occurredAt TEXT,
      linkType TEXT NOT NULL DEFAULT '',
      linkId TEXT NOT NULL DEFAULT '',
      snapshot TEXT NOT NULL DEFAULT '{}',
      sortOrder INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_weekly_items_report_rev_source
      ON weeklyReportItems(reportId, revision, section, sourceType, sourceId);
    CREATE INDEX IF NOT EXISTS idx_weekly_items_report
      ON weeklyReportItems(reportId, revision, sortOrder);

    CREATE TABLE IF NOT EXISTS weeklyReportConfirmations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reportId INTEGER NOT NULL REFERENCES weeklyReports(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 1,
      userId INTEGER,
      userName TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'task_assignee',
      status TEXT NOT NULL DEFAULT 'pending',
      confirmedAt TEXT,
      objectionId INTEGER,
      note TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_weekly_confirm_report_rev_user
      ON weeklyReportConfirmations(reportId, revision, userId);
    CREATE INDEX IF NOT EXISTS idx_weekly_confirm_pending
      ON weeklyReportConfirmations(userId, status);

    CREATE TABLE IF NOT EXISTS weeklyReportObjections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reportId INTEGER NOT NULL REFERENCES weeklyReports(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 1,
      itemId INTEGER,
      raisedBy TEXT NOT NULL,
      raisedById INTEGER,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      resolvedBy TEXT NOT NULL DEFAULT '',
      resolution TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      resolvedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_weekly_objections_report
      ON weeklyReportObjections(reportId, revision, status);

    CREATE TABLE IF NOT EXISTS weeklyReportRuns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      periodKey TEXT NOT NULL,
      projectId INTEGER,
      trigger TEXT NOT NULL DEFAULT 'schedule',
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      lastError TEXT NOT NULL DEFAULT '',
      startedAt TEXT,
      finishedAt TEXT,
      createdAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_weekly_runs_period_project
      ON weeklyReportRuns(periodKey, projectId);
    CREATE INDEX IF NOT EXISTS idx_weekly_runs_status
      ON weeklyReportRuns(status, createdAt DESC);
  `);

  ensureColumn('dailyReports', 'departmentId', 'INTEGER');
  ensureColumn('dailyReports', 'departmentNameSnapshot', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('dailyReports', 'submittedSnapshot', "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn('dailyReports', 'lateFlag', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('dailyReports', 'makeupForPeriod', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('dailyReports', 'revision', 'INTEGER NOT NULL DEFAULT 1');

  ensureColumn('projects', 'reportCycle', "TEXT NOT NULL DEFAULT 'weekly'");
  ensureColumn('projects', 'reportCycleAnchor', "TEXT NOT NULL DEFAULT ''");

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_daily_department_date ON dailyReports(departmentId, reportDate DESC);
    CREATE INDEX IF NOT EXISTS idx_daily_author_date ON dailyReports(author, reportDate DESC);
    CREATE INDEX IF NOT EXISTS idx_projects_report_cycle ON projects(reportCycle, status);
  `);
}

function seedTemplates() {
  const stamp = nowIso();
  const insert = db.prepare(
    `INSERT OR IGNORE INTO notificationTemplates (key, label, channel, subject, body, variables, enabled, updatedBy, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, 1, 'migration', ?)`
  );
  for (const [key, label, channel, subject, body, variables] of WEEKLY_TEMPLATES) {
    insert.run(key, label, channel, subject, body, JSON.stringify(variables), stamp);
  }
  return WEEKLY_TEMPLATES.length;
}

function seedConfig() {
  const stamp = nowIso();
  const insert = db.prepare('INSERT OR IGNORE INTO appConfig (key, value, updatedAt) VALUES (?, ?, ?)');
  for (const [key, value] of Object.entries(P3_CONFIG)) insert.run(key, JSON.stringify(value), stamp);
}

/**
 * 日报部门与提交快照回填（幂等）：
 * - departmentId 按作者当前部门，缺失时取作者最近项目的部门；
 * - submittedSnapshot 只补已提交/已审阅/已锁定且快照为空的日报，backfilled=true。
 */
export function backfillDailyDepartmentSnapshots() {
  const report = { scanned: 0, departmentFilled: 0, snapshotFilled: 0, withoutDepartment: 0 };
  const rows = db.prepare('SELECT * FROM dailyReports ORDER BY id').all();
  const update = db.prepare(
    'UPDATE dailyReports SET departmentId = ?, departmentNameSnapshot = ?, submittedSnapshot = ? WHERE id = ?'
  );
  for (const row of rows) {
    report.scanned += 1;
    let departmentId = row.departmentId ?? null;
    let departmentName = row.departmentNameSnapshot || '';
    if (!departmentId) {
      const resolved = resolveAuthorDepartment(row.author);
      if (resolved) {
        departmentId = resolved.id;
        departmentName = resolved.name || departmentName;
        report.departmentFilled += 1;
      }
    }
    let snapshot = row.submittedSnapshot || '';
    let snapshotFilled = false;
    if (
      ['submitted', 'reviewed', 'locked'].includes(row.status) &&
      (!snapshot || snapshot === '{}')
    ) {
      snapshot = JSON.stringify(
        buildSubmittedSnapshot(row, {
          department: departmentId ? { id: departmentId, name: departmentName } : null,
          backfilled: true
        })
      );
      snapshotFilled = true;
      report.snapshotFilled += 1;
    }
    if (!departmentId) report.withoutDepartment += 1;
    if (departmentId !== (row.departmentId ?? null) || snapshotFilled) {
      update.run(departmentId, departmentName, snapshot || '{}', row.id);
    }
  }
  return report;
}

/** 项目周期默认值回填：未配置的一律 weekly（幂等） */
export function backfillProjectReportCycle() {
  const result = db
    .prepare(
      "UPDATE projects SET reportCycle = 'weekly' WHERE reportCycle IS NULL OR TRIM(reportCycle) = ''"
    )
    .run();
  return Number(result.changes || 0);
}

/**
 * P2-L1：历史里程碑点检 confidence 为空时按结论回填，
 * achieved→high、on_track→medium、at_risk/missed→low、未知→medium；只填空值。
 */
export function backfillMilestoneCheckpointConfidence() {
  const mapping = {
    achieved: 'high',
    on_track: 'medium',
    at_risk: 'low',
    missed: 'low'
  };
  let changed = 0;
  for (const [result, confidence] of Object.entries(mapping)) {
    const updated = db
      .prepare(
        `UPDATE milestoneCheckpoints
         SET confidence = ?
         WHERE result = ? AND (confidence IS NULL OR TRIM(confidence) = '')`
      )
      .run(confidence, result);
    changed += Number(updated.changes || 0);
  }
  const unknown = db
    .prepare(
      `UPDATE milestoneCheckpoints
       SET confidence = 'medium'
       WHERE (confidence IS NULL OR TRIM(confidence) = '')
         AND result NOT IN ('achieved', 'on_track', 'at_risk', 'missed')`
    )
    .run();
  changed += Number(unknown.changes || 0);
  return changed;
}

export function runP3Migrations() {
  createTables();
  seedTemplates();
  seedConfig();

  const daily = backfillDailyDepartmentSnapshots();
  const projects = backfillProjectReportCycle();
  const confidence = backfillMilestoneCheckpointConfidence();

  if (daily.departmentFilled || daily.snapshotFilled || confidence) {
    auditWrite({
      actor: '系统',
      actorType: 'system',
      action: 'backfill_p3_base',
      entityType: 'p3',
      detail: `日报部门 ${daily.departmentFilled} 条、提交快照 ${daily.snapshotFilled} 条、点检信心 ${confidence} 条`
    });
    emitActivity({
      scopeType: 'system',
      scopeId: 'p3.base',
      type: 'activity.backfilled',
      actor: '系统',
      actorType: 'system',
      dedupeKey: 'backfill:p3:base',
      payload: {
        backfilled: true,
        dailyDepartment: daily.departmentFilled,
        dailySnapshot: daily.snapshotFilled,
        projects,
        milestoneConfidence: confidence
      }
    });
  }

  setSchemaValue('p3.backfill', JSON.stringify({ at: nowIso(), daily, projects, confidence }));
  for (const [key, value] of Object.entries(P3_SCHEMA_VERSIONS)) setSchemaValue(key, value);
  return { daily, projects, confidence };
}
