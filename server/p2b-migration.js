import { db } from './db.js';

/**
 * P2b 迁移（契约 pms-p2-contract §4/§5/§10）：
 * 里程碑、里程碑点检、项目周状态三张新表，外加任务归属列与事件去重列。
 * 只增不删、全部幂等，由 db.js 的启动迁移在 P1 之后同一事务内调用。
 */

export const P2B_SCHEMA_VERSIONS = {
  'p2.state': '2026.12.p2.state',
  'p2.milestone': '2026.12.p2.milestone',
  'p2.events': '2026.12.p2.events'
};

function columnsOf(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

function ensureColumn(table, name, definition) {
  const columns = columnsOf(table);
  if (columns.includes(name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  return true;
}

function setSchemaValue(key, value) {
  db.prepare(
    `INSERT INTO schemaMeta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

export function runP2bMigrations() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projectMilestones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      dueDate TEXT,
      baselineDate TEXT,
      actualDate TEXT,
      status TEXT NOT NULL DEFAULT 'planned',
      source TEXT NOT NULL DEFAULT 'manual',
      derivedTaskId INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
      owner TEXT NOT NULL DEFAULT '',
      weight REAL NOT NULL DEFAULT 0,
      confidence TEXT NOT NULL DEFAULT 'medium',
      sortOrder INTEGER NOT NULL DEFAULT 0,
      achievedAt TEXT,
      achievedBy TEXT,
      note TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_milestones_project_name ON projectMilestones(projectId, name);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_milestones_project_task
      ON projectMilestones(projectId, derivedTaskId) WHERE derivedTaskId IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_milestones_project_due ON projectMilestones(projectId, dueDate, status);
    CREATE INDEX IF NOT EXISTS idx_milestones_project_status ON projectMilestones(projectId, status, sortOrder);

    CREATE TABLE IF NOT EXISTS milestoneCheckpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      milestoneId INTEGER NOT NULL REFERENCES projectMilestones(id) ON DELETE CASCADE,
      projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      checkDate TEXT NOT NULL,
      result TEXT NOT NULL,
      confidence TEXT NOT NULL DEFAULT 'medium',
      progressSnapshot REAL NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      actions TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL DEFAULT '',
      actorId INTEGER,
      source TEXT NOT NULL DEFAULT 'project_owner',
      createdAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_checkpoints_milestone_date_actor
      ON milestoneCheckpoints(milestoneId, checkDate, actor);
    CREATE INDEX IF NOT EXISTS idx_checkpoints_milestone ON milestoneCheckpoints(milestoneId, checkDate DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_checkpoints_project ON milestoneCheckpoints(projectId, checkDate DESC);

    CREATE TABLE IF NOT EXISTS projectStatusUpdates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      projectId INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      periodStart TEXT NOT NULL,
      periodEnd TEXT NOT NULL,
      state TEXT NOT NULL,
      summary TEXT NOT NULL,
      risks TEXT NOT NULL DEFAULT '',
      nextSteps TEXT NOT NULL DEFAULT '',
      healthSource TEXT NOT NULL DEFAULT 'manual',
      narrativeState TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL DEFAULT '',
      actorId INTEGER,
      revision INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_status_updates_project_period
      ON projectStatusUpdates(projectId, periodStart);
    CREATE INDEX IF NOT EXISTS idx_status_updates_project_period
      ON projectStatusUpdates(projectId, periodStart DESC);
  `);

  ensureColumn('tasks', 'milestoneId', 'INTEGER REFERENCES projectMilestones(id) ON DELETE SET NULL');
  ensureColumn('projects', 'lastStatusUpdateAt', 'TEXT');
  ensureColumn('activityEvents', 'dedupeKey', 'TEXT');
  ensureColumn('activityEvents', 'visibility', "TEXT NOT NULL DEFAULT 'project'");

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tasks_milestone ON tasks(milestoneId);
    CREATE INDEX IF NOT EXISTS idx_activity_dedupe ON activityEvents(dedupeKey) WHERE dedupeKey IS NOT NULL;
  `);

  for (const [key, value] of Object.entries(P2B_SCHEMA_VERSIONS)) setSchemaValue(key, value);
}
