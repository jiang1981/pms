import { db } from './db.js';

/**
 * P4a 迁移（契约 §10.1/§10.2）：
 * - 新建 workItemStates（userId+itemKey 唯一），只存个人状态：稍后/完成/象限覆盖/排序；
 * - 种子工作台配置（阈值、权重、稍后上限、历史保留、轮询间隔）；
 * - 补齐 workbench:view / workbench:viewTeam / workbench:admin 三个权限码；
 * - 写 schemaMeta.p4.workbench，失败随启动事务整体回滚。
 * 不预置待办数据；首次访问按源数据实时派生。只增不删，全部幂等。
 */

export const P4_SCHEMA_VERSIONS = {
  'p4.workbench': '2026.12.p4.workbench'
};

const P4_CONFIG = {
  workbenchImportantThreshold: '60',
  workbenchUrgentThreshold: '60',
  workbenchImportanceWeight: '0.6',
  workbenchUrgencyWeight: '0.4',
  workbenchTopPerQuadrant: '5',
  workbenchSnoozeMaxDays: '30',
  workbenchDoneRetentionDays: '90',
  workbenchRefreshSeconds: '60'
};

const P4_ROLE_GRANTS = {
  admin: ['workbench:view', 'workbench:viewTeam', 'workbench:admin'],
  teamManager: ['workbench:view', 'workbench:viewTeam'],
  developer: ['workbench:view'],
  tester: ['workbench:view'],
  guest: ['workbench:view']
};

function nowIso() {
  return new Date().toISOString();
}

function ensureConfig(key, value) {
  db.prepare('INSERT OR IGNORE INTO appConfig (key, value, updatedAt) VALUES (?, ?, ?)').run(
    key,
    value,
    nowIso()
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
  if (!Array.isArray(list)) list = [];
  if (list.includes(permission)) return;
  list.push(permission);
  db.prepare('UPDATE systemRoles SET permissions = ?, updatedAt = ? WHERE id = ?').run(
    JSON.stringify(list),
    nowIso(),
    row.id
  );
}

function setSchemaValue(key, value) {
  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

function createTables() {  db.exec(`
    CREATE TABLE IF NOT EXISTS workItemStates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      itemKey TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT '',
      sourceId TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'active',
      quadrantOverride TEXT,
      rankOverride INTEGER,
      snoozedUntil TEXT,
      snoozeCount INTEGER NOT NULL DEFAULT 0,
      doneAt TEXT,
      doneBy TEXT,
      note TEXT NOT NULL DEFAULT '',
      sourceVersion TEXT NOT NULL DEFAULT '',
      titleSnapshot TEXT NOT NULL DEFAULT '',
      sourceSnapshot TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_work_item_user_key
      ON workItemStates(userId, itemKey);
    CREATE INDEX IF NOT EXISTS idx_work_items_user_state
      ON workItemStates(userId, state, snoozedUntil);
    CREATE INDEX IF NOT EXISTS idx_work_items_user_quadrant
      ON workItemStates(userId, quadrantOverride, rankOverride);
    CREATE INDEX IF NOT EXISTS idx_work_items_done
      ON workItemStates(userId, doneAt DESC);
  `);
}

/**
 * P4b 导航合并：工作台改「我的工作」指向 /workbench。
 * 只迁移仍是种子默认值的行，管理员改过的名称/路径/权限保持不动。
 */
function syncWorkbenchMenu() {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'menus'")
    .get();
  if (!table) return;
  db.prepare(
    `UPDATE menus SET label = '我的工作', path = '/workbench',
       permissionKeys = '["workbench:view"]', updatedAt = ?
     WHERE key = 'workbench'
       AND path = '/'
       AND label = '工作台'
       AND permissionKeys = '[]'`
  ).run(nowIso());
}

export function runP4Migrations() {
  createTables();
  syncWorkbenchMenu();
  for (const [key, value] of Object.entries(P4_CONFIG)) ensureConfig(key, value);
  for (const [roleKey, permissions] of Object.entries(P4_ROLE_GRANTS)) {
    for (const permission of permissions) grantPermission(roleKey, permission);
  }
  for (const [key, value] of Object.entries(P4_SCHEMA_VERSIONS)) setSchemaValue(key, value);
}
