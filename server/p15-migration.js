import { db } from './db.js';
import { computeSlaDeadlines } from './issue-sla.js';

/**
 * P1.5 问题闭环迁移（契约 pms-p1.5-contract §11.1）：
 * - issues 增列（验证人/SLA/关闭与重开留痕/证据计数），P2d 三列缺失时一并补；
 * - 新建 issueEvidences（证据）与 issueSlaReminders（提醒去重）、workCalendarHolidays（节假日）；
 * - 回填验证人（项目 test_lead → 提出人）、ownerId/verifierId、SLA 截止时间；
 * - 补 issue:view/verify/close/reopen 权限码并授予内置角色；
 * - 种子 SLA 配置、证据限制配置与 9 个通知模板（含邮件待接入登记）；
 * - 写 schemaMeta p1.5.*。全部幂等，失败随启动事务整体回滚。
 */

export const P15_SCHEMA_VERSIONS = {
  'p1.5.issue': '2026.12.p1.5',
  'p1.5.sla': '2026.12.p1.5.sla',
  'p1.5.notify': '2026.12.p1.5.notify'
};

const P15_CONFIG = {
  issueSlaP0ResponseMinutes: '30',
  issueSlaP0ResolveMinutes: '240',
  issueSlaP1ResponseMinutes: '120',
  issueSlaP1ResolveMinutes: '1440',
  issueSlaP2ResponseMinutes: '480',
  issueSlaP2ResolveMinutes: '4320',
  issueSlaP3ResponseMinutes: '1440',
  issueSlaP3ResolveMinutes: '3780',
  issueSlaP0Calendar: 'workday',
  issueSlaWorkStartHour: '9',
  issueSlaWorkEndHour: '18',
  issueSlaAtRiskPercent: '80',
  issueSlaEscalateDeptDays: '1',
  issueSlaEscalateAdminDays: '2',
  issueSlaAutoCloseWorkdays: '3',
  issueSlaReopenWindowDays: '30',
  issueEvidenceMaxBytes: '20971520',
  issueEvidenceMaxCount: '10',
  issueEvidenceTotalBytes: '104857600',
  issueEvidenceAllowArchive: '0',
  imWebhookSecret: ''
};

/** 角色默认授予：测试负责人角色拿到验证/关闭/重开 */
const ISSUE_ROLE_GRANTS = {
  admin: ['issue:view', 'issue:verify', 'issue:close', 'issue:reopen'],
  teamManager: ['issue:view'],
  tester: ['issue:view', 'issue:verify', 'issue:close', 'issue:reopen'],
  developer: ['issue:view'],
  guest: ['issue:view']
};

const ISSUE_TEMPLATES = [
  {
    key: 'issue.assigned',
    label: 'Issue 已指派',
    subject: 'Issue 待处理：{code} {title}',
    body: '{actor} 把 Issue「{code} {title}」指派给你（{severity}），请及时跟进。',
    variables: ['actor', 'code', 'title', 'severity']
  },
  {
    key: 'issue.status_changed',
    label: 'Issue 状态变化',
    subject: 'Issue {code} 状态更新',
    body: 'Issue「{code} {title}」已从 {from} 变为 {to}。',
    variables: ['code', 'title', 'from', 'to']
  },
  {
    key: 'issue.commented',
    label: 'Issue 评论',
    subject: '{actor} 评论了 Issue {code}',
    body: '{actor} 在 Issue「{code} {title}」中留言。',
    variables: ['actor', 'code', 'title']
  },
  {
    key: 'issue.evidence_added',
    label: 'Issue 新增证据',
    subject: 'Issue 新增证据：{code}',
    body: '{actor} 上传了 {kind} 证据，请验证。',
    variables: ['actor', 'code', 'kind']
  },
  {
    key: 'issue.sla_at_risk',
    label: 'SLA 接近超时',
    subject: 'Issue 接近超时：{code}',
    body: '{severity} Issue「{code} {title}」已用掉 80% 时限。',
    variables: ['severity', 'code', 'title']
  },
  {
    key: 'issue.sla_breach',
    label: 'SLA 已逾期',
    subject: 'Issue 已逾期：{code}',
    body: '{severity} Issue「{code} {title}」已超过 SLA 解决时限。',
    variables: ['severity', 'code', 'title']
  },
  {
    key: 'issue.sla_escalated',
    label: 'SLA 升级',
    subject: 'SLA 升级：{code}',
    body: 'Issue「{code} {title}」逾期已升级，请负责人介入。',
    variables: ['code', 'title']
  },
  {
    key: 'issue.verified',
    label: 'Issue 验证通过',
    subject: 'Issue 验证通过：{code}',
    body: '{actor} 验证通过 Issue「{code} {title}」，等待关闭。',
    variables: ['actor', 'code', 'title']
  },
  {
    key: 'issue.reopened',
    label: 'Issue 已重开',
    subject: 'Issue 已重开：{code}',
    body: '{actor} 重新打开 Issue「{code} {title}」，原因：{reason}',
    variables: ['actor', 'code', 'title', 'reason']
  }
];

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

function ensureConfig(key, value) {
  db.prepare('INSERT OR IGNORE INTO appConfig (key, value, updatedAt) VALUES (?, ?, ?)').run(
    key,
    value,
    nowIso()
  );
}

function revokePermission(roleKey, permission) {
  const row = db.prepare('SELECT id, permissions FROM systemRoles WHERE key = ?').get(roleKey);
  if (!row) return false;
  let list = [];
  try {
    list = JSON.parse(row.permissions || '[]');
  } catch {
    list = [];
  }
  if (!Array.isArray(list) || !list.includes(permission)) return false;
  const next = list.filter((item) => item !== permission);
  db.prepare('UPDATE systemRoles SET permissions = ?, updatedAt = ? WHERE id = ?').run(
    JSON.stringify(next),
    nowIso(),
    row.id
  );
  return true;
}

function grantPermission(roleKey, permission) {
  const row = db.prepare('SELECT id, permissions FROM systemRoles WHERE key = ?').get(roleKey);
  if (!row) return false;
  let list = [];
  try {
    list = JSON.parse(row.permissions || '[]');
  } catch {
    list = [];
  }
  if (!Array.isArray(list)) list = [];
  if (list.includes(permission)) return false;
  list.push(permission);
  db.prepare('UPDATE systemRoles SET permissions = ?, updatedAt = ? WHERE id = ?').run(
    JSON.stringify(list),
    nowIso(),
    row.id
  );
  return true;
}

function seedTemplate(template, channel, enabled) {
  const exists = db.prepare('SELECT key FROM notificationTemplates WHERE key = ?').get(template.key);
  if (exists) {
    // 已存在只补渠道登记，不覆盖管理员对标题/正文的调整
    return false;
  }
  db.prepare(
    `INSERT INTO notificationTemplates (key, label, channel, subject, body, variables, enabled, updatedBy, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, '系统', ?)`
  ).run(
    template.key,
    channel === 'email' ? `${template.label}（邮件待接入）` : template.label,
    channel,
    template.subject,
    template.body,
    JSON.stringify(template.variables || []),
    enabled ? 1 : 0,
    nowIso()
  );
  return true;
}

function createTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS issueEvidences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issueId INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'other',
      fileName TEXT NOT NULL DEFAULT '',
      storedName TEXT NOT NULL DEFAULT '',
      mimeType TEXT NOT NULL DEFAULT '',
      sizeBytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      uploadedBy TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE INDEX IF NOT EXISTS idx_issue_evidences_issue
      ON issueEvidences(issueId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_issue_evidences_sha ON issueEvidences(sha256);

    CREATE TABLE IF NOT EXISTS issueSlaReminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issueId INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      level TEXT NOT NULL,
      sentOn TEXT NOT NULL,
      sentAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_issue_sla_reminders
      ON issueSlaReminders(issueId, level, sentOn);

    CREATE TABLE IF NOT EXISTS workCalendarHolidays (
      date TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT ''
    );
  `);
}

function ensureIssueColumns() {
  const added = [];
  const columns = {
    ownerId: 'INTEGER',
    verifier: "TEXT NOT NULL DEFAULT ''",
    verifierId: 'INTEGER',
    verifiedAt: 'TEXT',
    verifiedBy: "TEXT NOT NULL DEFAULT ''",
    closedAt: 'TEXT',
    closedBy: "TEXT NOT NULL DEFAULT ''",
    closeReason: "TEXT NOT NULL DEFAULT ''",
    reopenedAt: 'TEXT',
    reopenedBy: "TEXT NOT NULL DEFAULT ''",
    reopenReason: "TEXT NOT NULL DEFAULT ''",
    reopenCount: 'INTEGER NOT NULL DEFAULT 0',
    responseDueAt: 'TEXT',
    resolveDueAt: 'TEXT',
    firstResponseAt: 'TEXT',
    slaStatus: "TEXT NOT NULL DEFAULT 'ok'",
    slaPausedAt: 'TEXT',
    lastSlaRemindAt: 'TEXT',
    evidenceCount: 'INTEGER NOT NULL DEFAULT 0'
  };
  for (const [name, definition] of Object.entries(columns)) {
    if (ensureColumn('issues', name, definition)) added.push(name);
  }
  // P2d 三列（requirementId/taskId/softwareVersionId）已存在则复用，缺失补齐
  for (const name of ['requirementId', 'taskId', 'softwareVersionId']) {
    if (ensureColumn('issues', name, 'INTEGER')) added.push(name);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_issues_status_sla ON issues(status, slaStatus);
    CREATE INDEX IF NOT EXISTS idx_issues_verifier ON issues(verifier);
    CREATE INDEX IF NOT EXISTS idx_issues_ownerId ON issues(ownerId);
  `);
  return added;
}

/** 回填验证人、ownerId/verifierId、SLA 截止与关闭时间（幂等） */
function backfillIssues() {
  const report = { verifier: 0, ownerId: 0, verifierId: 0, sla: 0, closedAt: 0 };
  const users = new Map(
    db
      .prepare("SELECT id, name FROM systemUsers WHERE status = 'active'")
      .all()
      .map((row) => [row.name, Number(row.id)])
  );
  const testLeadsOf = (projectId) => {
    if (!projectId) return [];
    try {
      return db
        .prepare(
          `SELECT m.userName AS name FROM projectMembers m
           JOIN systemUsers u ON u.name = m.userName
           WHERE m.projectId = ? AND m.role = 'test_lead' AND u.status = 'active'
           ORDER BY m.id`
        )
        .all(Number(projectId))
        .map((row) => row.name);
    } catch {
      return [];
    }
  };
  const rows = db
    .prepare('SELECT * FROM issues ORDER BY id')
    .all();
  const update = db.prepare(
    `UPDATE issues SET verifier = ?, verifierId = ?, ownerId = ?,
       responseDueAt = ?, resolveDueAt = ?, firstResponseAt = ?, closedAt = COALESCE(closedAt, ?)
     WHERE id = ?`
  );
  for (const issue of rows) {
    let verifier = String(issue.verifier || '');
    if (!verifier) {
      const lead = testLeadsOf(issue.projectId).find((name) => name !== issue.owner);
      // 架构复评：提出人=负责人时不再回填成负责人，避免自证卡死
      const reporterUsable = issue.reporter && issue.reporter !== issue.owner ? issue.reporter : '';
      verifier = lead || reporterUsable || '';
      if (verifier) report.verifier += 1;
      else report.noVerifier = (report.noVerifier || 0) + 1;
    }
    if (!verifier && ['resolved', 'verified'].includes(issue.status)) {
      // 历史已解决/已验证但无可用验证人：留改派提示（幂等：不重复写）
      const hinted = db
        .prepare(
          "SELECT 1 FROM issueEvents WHERE issueId = ? AND action = 'verifier' AND detail LIKE '%请改派验证人%'"
        )
        .get(Number(issue.id));
      if (!hinted) {
        db.prepare(
          `INSERT INTO issueEvents (issueId, actor, action, field, fromValue, toValue, detail, createdAt)
           VALUES (?, '系统', 'verifier', 'verifier', '', '', '缺少可用验证人（负责人不能自证），请改派验证人', ?)`
        ).run(Number(issue.id), nowIso());
        report.reassignHint = (report.reassignHint || 0) + 1;
      }
    }
    const verifierId = issue.verifierId ?? users.get(verifier) ?? null;
    if (!issue.verifierId && verifierId) report.verifierId += 1;
    const ownerId = issue.ownerId ?? users.get(issue.owner) ?? null;
    if (!issue.ownerId && ownerId) report.ownerId += 1;
    let responseDueAt = issue.responseDueAt;
    let resolveDueAt = issue.resolveDueAt;
    if (!responseDueAt || !resolveDueAt) {
      const deadlines = computeSlaDeadlines({
        createdAt: issue.createdAt,
        severity: issue.severity,
        from: issue.createdAt
      });
      responseDueAt = responseDueAt || deadlines.responseDueAt;
      resolveDueAt = resolveDueAt || deadlines.resolveDueAt;
      report.sla += 1;
    }
    const firstResponseAt =
      issue.firstResponseAt ||
      (issue.responseDueAt && ['in_progress', 'resolved', 'verified', 'closed'].includes(issue.status)
        ? issue.updatedAt
        : null);
    const closedAt =
      issue.status === 'closed' ? issue.closedAt || issue.resolvedAt || issue.updatedAt : issue.closedAt || null;
    if (issue.status === 'closed' && !issue.closedAt) report.closedAt += 1;
    update.run(
      verifier,
      verifierId,
      ownerId,
      responseDueAt,
      resolveDueAt,
      firstResponseAt,
      closedAt,
      Number(issue.id)
    );
  }
  // 证据计数与证据表对齐
  const counts = db
    .prepare(
      "SELECT issueId, COUNT(*) AS count FROM issueEvidences WHERE status = 'active' GROUP BY issueId"
    )
    .all();
  const byIssue = new Map(counts.map((row) => [Number(row.issueId), Number(row.count)]));
  for (const issue of rows) {
    const count = byIssue.get(Number(issue.id)) || 0;
    if (Number(issue.evidenceCount || 0) !== count) {
      db.prepare('UPDATE issues SET evidenceCount = ? WHERE id = ?').run(count, Number(issue.id));
    }
  }
  setSchemaValue('p1.5.backfill', JSON.stringify({ at: nowIso(), ...report, issues: rows.length }));
  return report;
}

export function runP15Migrations() {
  createTables();
  ensureIssueColumns();
  for (const [key, value] of Object.entries(P15_CONFIG)) ensureConfig(key, value);

  for (const [roleKey, permissions] of Object.entries(ISSUE_ROLE_GRANTS)) {
    for (const permission of permissions) grantPermission(roleKey, permission);
  }
  // 部门负责人（teamManager）默认只读：撤销 P1.5 写权限（含此前已授予的库）
  for (const permission of ['issue:update', 'issue:verify', 'issue:close', 'issue:reopen']) {
    revokePermission('teamManager', permission);
  }

  for (const template of ISSUE_TEMPLATES) {
    seedTemplate(template, 'inbox', true);
    seedTemplate({ ...template, key: `${template.key}.email` }, 'email', false);
  }

  backfillIssues();

  for (const [key, value] of Object.entries(P15_SCHEMA_VERSIONS)) setSchemaValue(key, value);
}
