import { db } from './db.js';

/**
 * P2.5 临时工作区迁移（契约 pms-workspace-contract §5）：
 * - codeRepositories：仓库 allowlist（固定分支、只读镜像、认证引用）；
 * - workspaceJobs：一任务一目录的任务台账（TTL、配额、commit、状态机）；
 * - workspaceArtifacts：设计稿产物（SHA-256、入需求后的附件 id）；
 * - 低权限服务账号 service:workspace 与 workspace:use 权限授权；
 * - schemaMeta p2.5.workspace / p2.5.repositories / p2.5.artifacts。
 * 只增表/索引/账号，全部幂等，失败随启动事务整体回滚。
 */

export const P25_SCHEMA_VERSIONS = {
  'p2.5.workspace': '2026.12.p2.5.workspace',
  'p2.5.repositories': '2026.12.p2.5.repositories',
  'p2.5.artifacts': '2026.12.p2.5.artifacts'
};

const WORKSPACE_PERMISSION = 'workspace:use';
const ROLE_GRANTS = ['teamManager', 'developer', 'tester'];

function nowIso() {
  return new Date().toISOString();
}

function tableColumns(table) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
  } catch {
    return [];
  }
}

/** 给内置角色补 workspace:use；管理员角色由 ALL_PERMISSIONS 自动覆盖 */
function grantWorkspacePermission() {
  for (const roleKey of ROLE_GRANTS) {
    const row = db.prepare('SELECT id, permissions FROM systemRoles WHERE key = ?').get(roleKey);
    if (!row) continue;
    let permissions = [];
    try {
      permissions = JSON.parse(row.permissions || '[]');
    } catch {
      permissions = [];
    }
    if (permissions.includes(WORKSPACE_PERMISSION)) continue;
    permissions.push(WORKSPACE_PERMISSION);
    db.prepare('UPDATE systemRoles SET permissions = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(permissions),
      nowIso(),
      row.id
    );
  }
}

/** 低权限服务账号：只持有 workspace:use，不可登录 */
function ensureWorkspaceServiceAccount() {
  const now = nowIso();
  let role = db.prepare('SELECT id FROM systemRoles WHERE key = ?').get('workspaceService');
  if (!role) {
    const result = db
      .prepare(
        `INSERT INTO systemRoles (key, label, description, scope, dataScope, permissions, createdAt, updatedAt)
         VALUES (?, ?, ?, 'custom', 'involved', ?, ?, ?)`
      )
      .run(
        'workspaceService',
        '临时工作区服务账号',
        '仅供临时工作区服务与清理任务使用：只有 workspace:use，无需求/项目/审批/发布权限，不可登录。',
        JSON.stringify([WORKSPACE_PERMISSION]),
        now,
        now
      );
    role = { id: Number(result.lastInsertRowid) };
  }
  const existing = db.prepare('SELECT id FROM systemUsers WHERE name = ?').get('service:workspace');
  if (existing) return;
  const columns = tableColumns('systemUsers');
  const fields = ['name', 'employeeId', 'email', 'roleId', 'extraPermissions', 'status', 'createdAt', 'updatedAt'];
  const values = ['service:workspace', '', '', role.id, '[]', 'service', now, now];
  if (columns.includes('isService')) {
    fields.push('isService');
    values.push(1);
  }
  if (columns.includes('mustChangePassword')) {
    fields.push('mustChangePassword');
    values.push(0);
  }
  db.prepare(
    `INSERT INTO systemUsers (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`
  ).run(...values);
}

export function runP25Migrations() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS codeRepositories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      defaultBranch TEXT NOT NULL DEFAULT 'main',
      allowedBranches TEXT NOT NULL DEFAULT '[]',
      authMode TEXT NOT NULL DEFAULT 'none',
      authRef TEXT NOT NULL DEFAULT '',
      mirrorPath TEXT NOT NULL DEFAULT '',
      maxSizeMb INTEGER NOT NULL DEFAULT 2048,
      enabled INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_repos_key ON codeRepositories(key);
    CREATE INDEX IF NOT EXISTS idx_repos_enabled ON codeRepositories(enabled);

    CREATE TABLE IF NOT EXISTS workspaceJobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jobKey TEXT NOT NULL UNIQUE,
      requirementId INTEGER NOT NULL,
      projectId INTEGER,
      userId INTEGER NOT NULL,
      serviceActor TEXT NOT NULL DEFAULT 'service:workspace',
      repoId INTEGER NOT NULL,
      branch TEXT NOT NULL DEFAULT '',
      commitSha TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      workspacePath TEXT NOT NULL DEFAULT '',
      ttlMinutes INTEGER NOT NULL DEFAULT 60,
      expiresAt TEXT NOT NULL,
      diskUsedKb INTEGER NOT NULL DEFAULT 0,
      fileCount INTEGER NOT NULL DEFAULT 0,
      lastQuotaCheckAt TEXT,
      createdAt TEXT NOT NULL,
      startedAt TEXT,
      finishedAt TEXT,
      destroyedAt TEXT,
      errorCode TEXT NOT NULL DEFAULT '',
      errorMessage TEXT NOT NULL DEFAULT '',
      requestId TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_workspace_jobs_key ON workspaceJobs(jobKey);
    CREATE INDEX IF NOT EXISTS idx_workspace_jobs_user_status ON workspaceJobs(userId, status);
    CREATE INDEX IF NOT EXISTS idx_workspace_jobs_expires ON workspaceJobs(status, expiresAt);

    CREATE TABLE IF NOT EXISTS workspaceArtifacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      jobId INTEGER NOT NULL REFERENCES workspaceJobs(id) ON DELETE CASCADE,
      fileName TEXT NOT NULL,
      mimeType TEXT NOT NULL DEFAULT '',
      sizeBytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL DEFAULT '',
      storagePath TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      requirementAttachmentId INTEGER,
      createdAt TEXT NOT NULL,
      submittedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_artifacts_job ON workspaceArtifacts(jobId, status);
    CREATE INDEX IF NOT EXISTS idx_workspace_artifacts_sha ON workspaceArtifacts(sha256);
  `);

  grantWorkspacePermission();
  ensureWorkspaceServiceAccount();

  for (const [key, value] of Object.entries(P25_SCHEMA_VERSIONS)) {
    db.prepare(
      `INSERT INTO schemaMeta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(key, value);
  }
}
