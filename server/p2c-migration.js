import { db } from './db.js';

/**
 * P2c 迁移（契约 department-board §4/§5）：
 * - 部门双周点检记录（追加 revision，不覆盖）；
 * - 点检提醒去重记录（常规 2 次 + 逾期 7 天升级）；
 * - 看板/点检配置默认值。
 * 只增不删，全部幂等。
 */

export const P2C_SCHEMA_VERSIONS = {
  'p2.board': '2026.12.p2.board',
  'p2.checkin': '2026.12.p2.checkin'
};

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
    new Date().toISOString()
  );
}

function grantPermission(roleKey, permission) {
  const row = db.prepare('SELECT id, permissions FROM systemRoles WHERE key = ?').get(roleKey);
  if (!row) return;
  let list = [];
  try {
    list = JSON.parse(row.permissions || '[]');
  } catch {
    list = [];
  }
  if (list.includes(permission)) return;
  list.push(permission);
  db.prepare('UPDATE systemRoles SET permissions = ?, updatedAt = ? WHERE id = ?').run(
    JSON.stringify(list),
    new Date().toISOString(),
    row.id
  );
}

export function runP2cMigrations() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS managementCheckins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      departmentId INTEGER REFERENCES departments(id) ON DELETE SET NULL,
      periodStart TEXT NOT NULL,
      periodEnd TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      conclusion TEXT NOT NULL,
      risks TEXT NOT NULL DEFAULT '',
      actions TEXT NOT NULL DEFAULT '',
      nextSteps TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      progressSnapshot TEXT NOT NULL DEFAULT '{}',
      healthSnapshot TEXT NOT NULL DEFAULT '{}',
      milestoneSnapshot TEXT NOT NULL DEFAULT '{}',
      issueSnapshot TEXT NOT NULL DEFAULT '{}',
      checkinBy TEXT NOT NULL DEFAULT '',
      checkinById INTEGER,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_management_checkins_revision
      ON managementCheckins(projectId, periodStart, revision);
    CREATE INDEX IF NOT EXISTS idx_management_checkins_period
      ON managementCheckins(departmentId, periodStart, projectId);
    CREATE INDEX IF NOT EXISTS idx_management_checkins_project
      ON managementCheckins(projectId, periodStart DESC, revision DESC);

    CREATE TABLE IF NOT EXISTS managementCheckinReminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      departmentId INTEGER REFERENCES departments(id) ON DELETE SET NULL,
      projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      periodStart TEXT NOT NULL,
      kind TEXT NOT NULL,
      sentAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_management_checkin_reminders
      ON managementCheckinReminders(projectId, periodStart, kind);
  `);

  ensureConfig('managementCheckinCycleDays', '14');
  ensureConfig('managementCheckinAnchorDate', '2027-01-04');
  ensureConfig('managementCheckinGraceDays', '3');
  ensureConfig('managementCheckinRemindHour', '09:00');

  grantPermission('admin', 'board:view');
  grantPermission('teamManager', 'board:view');
  // 项目升级为二级分组：父节点不再占用 /projects，由「项目列表」子节点承载
  db.prepare("UPDATE menus SET path = NULL WHERE key = 'projects' AND path = '/projects'").run();

  for (const [key, value] of Object.entries(P2C_SCHEMA_VERSIONS)) setSchemaValue(key, value);
}
