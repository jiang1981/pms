import fs from 'node:fs';
import { db } from './db.js';
import { artifactsRoot, artifactsTmpDir } from './p5-paths.js';
import { auditWrite } from './audit-write.js';

/**
 * P5a/P5b 迁移（契约 pms-p5-contract §10.1/§10.2）：
 * - P5a：softwareArtifacts、upgradeReleases、upgradeChannelVersions、upgradeEvents；
 * - P5b：upgradeDevices、upgradeDeviceTokens、upgradeDeviceGroups、upgradeDeviceGroupMembers、
 *   upgradeDeployments，以及设备离线/stale、令牌 TTL、下载限速、失败率自动暂停配置；
 * - 种子制品配额/签名/审批有效期配置；
 * - 启用 upgradePublish 审批流并补齐 3 节点（知会 → 质量评审 → 发布经理）；
 * - 补齐 upgrade:* 权限码并授予内置角色；
 * - 写 schemaMeta p5.artifacts / p5.release / p5.device / p5.rollout，创建 data/artifacts 与 .tmp 目录。
 * 全部幂等，失败随启动事务整体回滚。
 */

export const P5_SCHEMA_VERSIONS = {
  'p5.artifacts': '2026.12.p5.artifacts',
  'p5.release': '2026.12.p5.release',
  'p5.device': '2026.12.p5.device',
  'p5.rollout': '2026.12.p5.rollout'
};

const P5_CONFIG = {
  artifactSignatureMode: 'optional',
  artifactSigningPublicKeys: '{}',
  artifactMaxBytes: '2147483648',
  artifactQuotaBytesPerSoftware: '53687091200',
  artifactQuotaBytesGlobal: '536870912000',
  artifactRetentionDays: '180',
  artifactDiskWatermark: '85',
  artifactEd25519MaxBytes: '268435456',
  upgradeApprovalExpiresDays: '7',
  // 契约 §7 规则 4：默认只告警放行；1 为严格模式，需管理员显式开启。
  upgradeRequireProject: '0',
  upgradeMaxRolloutPercent: '100',
  upgradeFailureRateThreshold: '20',
  upgradeMinSample: '20',
  upgradeCompleteCoverage: '95',
  upgradeRollbackCoverage: '90',
  upgradePauseBlocksDownload: '0',
  upgradeDownloadRateBytesPerSec: '0',
  upgradeDownloadConcurrencyLimit: '2',
  upgradeEnrollmentPerMinute: '10',
  deviceOfflineMinutes: '15',
  deviceStaleDays: '7',
  deviceEnrollmentTtlHours: '24',
  deviceAccessTokenTtlDays: '365',
  deviceTokenGraceHours: '24'
};

const UPGRADE_ROLE_GRANTS = {
  admin: [
    'upgrade:view',
    'upgrade:artifact',
    'upgrade:release',
    'upgrade:rollback',
    'upgrade:device',
    'upgrade:override_gate'
  ],
  teamManager: [
    'upgrade:view',
    'upgrade:artifact',
    'upgrade:release',
    'upgrade:rollback',
    'upgrade:device',
    'upgrade:override_gate'
  ],
  developer: ['upgrade:view'],
  tester: ['upgrade:view']
};

/** upgradePublish 默认三节点（契约 §4.5）：知会 → 质量评审 → 发布经理 */
const UPGRADE_FLOW_STEPS = [
  {
    stepKey: 'release_owner',
    label: '知会发布负责人',
    nodeType: 'notify',
    candidateSource: 'permission',
    candidatePermissions: ['software:release', 'upgrade:release'],
    requiredPermission: '',
    checklist: [],
    timeoutHours: 24
  },
  {
    stepKey: 'qa_review',
    label: '质量评审',
    nodeType: 'approval',
    candidateSource: 'permission',
    candidatePermissions: ['software:review'],
    requiredPermission: 'software:review',
    checklist: ['制品校验与签名有效', '回滚方案已确认'],
    timeoutHours: 48
  },
  {
    stepKey: 'release_manager',
    label: '发布经理确认',
    nodeType: 'approval',
    candidateSource: 'permission',
    candidatePermissions: ['software:release', 'upgrade:release'],
    requiredPermission: 'software:release',
    checklist: ['灰度范围与上限已确认', '项目门禁结论可接受'],
    timeoutHours: 48
  }
];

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

function createTables() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS softwareArtifacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      softwareId INTEGER NOT NULL,
      versionId INTEGER NOT NULL REFERENCES softwareVersions(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      artifactType TEXT NOT NULL,
      fileName TEXT NOT NULL,
      storedPath TEXT NOT NULL,
      nasPath TEXT NOT NULL DEFAULT '',
      storageTier TEXT NOT NULL DEFAULT 'local',
      sizeBytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      clientSha256 TEXT NOT NULL DEFAULT '',
      signature TEXT NOT NULL DEFAULT '',
      signatureAlgo TEXT NOT NULL DEFAULT 'none',
      signerKeyId TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'uploading',
      scanStatus TEXT NOT NULL DEFAULT 'skipped',
      backupStatus TEXT NOT NULL DEFAULT 'none',
      uploadedBy TEXT NOT NULL DEFAULT '',
      uploadedAt TEXT NOT NULL,
      verifiedAt TEXT,
      deletedAt TEXT,
      retentionUntil TEXT,
      downloadCount INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_artifact_version_platform_type
      ON softwareArtifacts(versionId, platform, artifactType) WHERE status != 'deleted';
    CREATE INDEX IF NOT EXISTS idx_artifacts_software ON softwareArtifacts(softwareId, versionId);
    CREATE INDEX IF NOT EXISTS idx_artifacts_sha ON softwareArtifacts(sha256);
    CREATE INDEX IF NOT EXISTS idx_artifacts_status ON softwareArtifacts(status, backupStatus);

    CREATE TABLE IF NOT EXISTS upgradeReleases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      softwareId INTEGER NOT NULL,
      versionId INTEGER NOT NULL,
      artifactId INTEGER,
      platform TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'stable',
      kind TEXT NOT NULL DEFAULT 'normal',
      allowDowngrade INTEGER NOT NULL DEFAULT 0,
      strategy TEXT NOT NULL DEFAULT 'percentage',
      rolloutConfig TEXT NOT NULL DEFAULT '{}',
      rolloutPercent INTEGER NOT NULL DEFAULT 0,
      approvedMaxPercent INTEGER NOT NULL DEFAULT 100,
      status TEXT NOT NULL DEFAULT 'draft',
      projectId INTEGER,
      projectGate TEXT NOT NULL DEFAULT '{}',
      mandatory INTEGER NOT NULL DEFAULT 0,
      minVersion TEXT NOT NULL DEFAULT '',
      releaseNotes TEXT NOT NULL DEFAULT '',
      approvalInstanceId INTEGER,
      approvalSnapshot TEXT NOT NULL DEFAULT '{}',
      approvalExpiresAt TEXT,
      scheduledAt TEXT,
      startedAt TEXT,
      completedAt TEXT,
      pausedAt TEXT,
      pauseReason TEXT NOT NULL DEFAULT '',
      rollbackOf INTEGER,
      createdBy TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      statusReason TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_release_active
      ON upgradeReleases(softwareId, channel, platform)
      WHERE status IN ('approved', 'deploying', 'paused');
    CREATE INDEX IF NOT EXISTS idx_release_software ON upgradeReleases(softwareId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_release_status ON upgradeReleases(status, scheduledAt);
    CREATE INDEX IF NOT EXISTS idx_release_version ON upgradeReleases(versionId);

    CREATE TABLE IF NOT EXISTS upgradeChannelVersions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      softwareId INTEGER NOT NULL,
      channel TEXT NOT NULL,
      platform TEXT NOT NULL,
      releaseId INTEGER,
      versionId INTEGER,
      artifactId INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      activatedAt TEXT,
      supersededAt TEXT,
      createdBy TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_channel_active
      ON upgradeChannelVersions(softwareId, channel, platform) WHERE status = 'active';
    CREATE INDEX IF NOT EXISTS idx_channel_release ON upgradeChannelVersions(releaseId);

    CREATE TABLE IF NOT EXISTS upgradeEvents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entityType TEXT NOT NULL,
      entityId INTEGER NOT NULL,
      type TEXT NOT NULL,
      actorType TEXT NOT NULL DEFAULT 'system',
      actor TEXT NOT NULL DEFAULT 'system',
      payload TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_upgrade_events_entity
      ON upgradeEvents(entityType, entityId, createdAt DESC);

    /* ---------- P5b：设备、令牌、设备组、部署、灰度 ---------- */
    CREATE TABLE IF NOT EXISTS upgradeDevices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      softwareId INTEGER NOT NULL,
      deviceKey TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL,
      arch TEXT NOT NULL DEFAULT '',
      osVersion TEXT NOT NULL DEFAULT '',
      channel TEXT NOT NULL DEFAULT 'stable',
      location TEXT NOT NULL DEFAULT '',
      projectId INTEGER,
      departmentId INTEGER,
      groupId INTEGER,
      status TEXT NOT NULL DEFAULT 'active',
      currentVersion TEXT NOT NULL DEFAULT '',
      currentArtifactId INTEGER,
      lastSeenAt TEXT,
      enrolledAt TEXT,
      enrolledBy TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_devices_status ON upgradeDevices(status, lastSeenAt);
    CREATE INDEX IF NOT EXISTS idx_devices_channel ON upgradeDevices(channel, platform);
    CREATE INDEX IF NOT EXISTS idx_devices_project ON upgradeDevices(projectId);

    CREATE TABLE IF NOT EXISTS upgradeDeviceTokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deviceId INTEGER NOT NULL REFERENCES upgradeDevices(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      tokenHash TEXT NOT NULL UNIQUE,
      tokenPrefix TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      expiresAt TEXT,
      lastUsedAt TEXT,
      revokedAt TEXT,
      revokedBy TEXT NOT NULL DEFAULT '',
      createdBy TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_device_tokens_device ON upgradeDeviceTokens(deviceId, status);
    CREATE INDEX IF NOT EXISTS idx_device_tokens_expiry ON upgradeDeviceTokens(status, expiresAt);

    CREATE TABLE IF NOT EXISTS upgradeDeviceGroups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      ruleType TEXT NOT NULL DEFAULT 'manual',
      ruleJson TEXT NOT NULL DEFAULT '{}',
      createdBy TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS upgradeDeviceGroupMembers (
      groupId INTEGER NOT NULL REFERENCES upgradeDeviceGroups(id) ON DELETE CASCADE,
      deviceId INTEGER NOT NULL REFERENCES upgradeDevices(id) ON DELETE CASCADE,
      addedBy TEXT NOT NULL DEFAULT '',
      addedAt TEXT NOT NULL,
      PRIMARY KEY (groupId, deviceId)
    );
    CREATE INDEX IF NOT EXISTS idx_device_group_members_device ON upgradeDeviceGroupMembers(deviceId);

    CREATE TABLE IF NOT EXISTS upgradeDeployments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      releaseId INTEGER NOT NULL REFERENCES upgradeReleases(id) ON DELETE CASCADE,
      deviceId INTEGER NOT NULL REFERENCES upgradeDevices(id) ON DELETE CASCADE,
      attempt INTEGER NOT NULL DEFAULT 1,
      fromVersion TEXT NOT NULL DEFAULT '',
      toVersion TEXT NOT NULL DEFAULT '',
      artifactId INTEGER NOT NULL,
      bucket INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'offered',
      errorCode TEXT NOT NULL DEFAULT '',
      errorMessage TEXT NOT NULL DEFAULT '',
      logHash TEXT NOT NULL DEFAULT '',
      downloadedAt TEXT,
      startedAt TEXT,
      finishedAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_deployment_release_device_attempt
      ON upgradeDeployments(releaseId, deviceId, attempt);
    CREATE INDEX IF NOT EXISTS idx_deployments_release ON upgradeDeployments(releaseId, status);
    CREATE INDEX IF NOT EXISTS idx_deployments_device ON upgradeDeployments(deviceId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_deployments_artifact ON upgradeDeployments(artifactId);
  `);
}

/** 启用升级发布审批流：只替换仍是 P1 种子单节点的定义，管理员自定义链路保持不动 */
function enableUpgradeFlow() {
  const flow = db.prepare("SELECT * FROM approvalFlows WHERE flowKey = 'upgradePublish'").get();
  if (!flow) return;
  const steps = db
    .prepare('SELECT * FROM approvalFlowSteps WHERE flowKey = ? ORDER BY sequence, id')
    .all('upgradePublish');
  const seededOnly =
    steps.length === 1 && steps[0].stepKey === 'releaseApprover' && steps[0].nodeType === 'approval';
  const stamp = nowIso();
  if (!seededOnly) {
    if (Number(flow.enabled) !== 1) {
      db.prepare('UPDATE approvalFlows SET enabled = 1, updatedAt = ? WHERE id = ?').run(stamp, flow.id);
    }
    return;
  }
  db.prepare('DELETE FROM approvalFlowSteps WHERE flowId = ?').run(flow.id);
  const insert = db.prepare(
    `INSERT INTO approvalFlowSteps
      (flowId, flowKey, stepKey, label, sequence, nodeType, candidateSource, candidateRoleKeys,
       candidatePermissions, candidateProjectRoles, defaultReviewers, requiredPermission, approvalMode,
       skippable, checklist, evidence, timeoutHours, remindIntervalHours, maxRemind, active, createdAt, updatedAt)
     VALUES (?, 'upgradePublish', ?, ?, ?, ?, ?, '[]', ?, '[]', '[]', ?, 'any', 0, ?, '{}', ?, 24, 3, 1, ?, ?)`
  );
  UPGRADE_FLOW_STEPS.forEach((step, index) => {
    insert.run(
      flow.id,
      step.stepKey,
      step.label,
      index + 1,
      step.nodeType,
      step.candidateSource,
      JSON.stringify(step.candidatePermissions || []),
      step.requiredPermission || '',
      JSON.stringify(step.checklist || []),
      Number(step.timeoutHours) || 48,
      stamp,
      stamp
    );
  });
  db.prepare(
    'UPDATE approvalFlows SET enabled = 1, allowSelfApprove = 0, version = version + 1, description = ?, updatedAt = ? WHERE id = ?'
  ).run('上位机发布审批：知会发布负责人 → 质量评审 → 发布经理确认。', stamp, flow.id);
}

function ensureDirectories() {
  fs.mkdirSync(artifactsRoot(), { recursive: true });
  fs.mkdirSync(artifactsTmpDir(), { recursive: true });
}

/**
 * S3.2：`upgradeRequireProject` 曾以 '1' 作为迁移默认值写入，但当时该 key 不在 DEFAULT_CONFIG，
 * 无法通过 PUT /api/config 修改，因此库里的 '1' 只可能来自旧迁移。
 * 本次升级一次性放宽为 '0'（契约 §7 规则 4 默认仅告警），此后管理员显式设置的值不再被覆盖。
 */
export function relaxProjectGateDefault() {
  const marker = db
    .prepare("SELECT value FROM schemaMeta WHERE key = 'p5.gate.projectDefault'")
    .get();
  if (marker) return;
  const before = db
    .prepare("SELECT value FROM appConfig WHERE key = 'upgradeRequireProject'")
    .get()?.value;
  const changed = db
    .prepare(
      "UPDATE appConfig SET value = '0', updatedAt = ? WHERE key = 'upgradeRequireProject' AND value = '1'"
    )
    .run(nowIso());
  // S3.5/G1：一次性放宽必须留审计（系统身份，记录旧值→契约默认值），
  // 否则运维无法解释“为什么门禁从严格变成仅告警”。
  if (Number(changed.changes) > 0 && auditTableReady()) {
    auditWrite({
      actor: 'system',
      actorType: 'system',
      action: 'config.p5.gate.project_default.relax',
      entityType: 'config',
      entityId: 'upgradeRequireProject',
      target: 'upgradeRequireProject',
      detail: 'P5 门禁默认值按契约 §7 规则 4 放宽：旧默认 1（严格）→ 0（仅告警）',
      before: { upgradeRequireProject: before ?? '1' },
      after: { upgradeRequireProject: '0' }
    });
  }
  setSchemaValue('p5.gate.projectDefault', 'relaxed');
}

function auditTableReady() {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'systemAuditLogs' LIMIT 1")
      .get()
  );
}

export function runP5Migrations() {
  createTables();
  enableUpgradeFlow();
  for (const [key, value] of Object.entries(P5_CONFIG)) ensureConfig(key, value);
  relaxProjectGateDefault();
  for (const [roleKey, permissions] of Object.entries(UPGRADE_ROLE_GRANTS)) {
    for (const permission of permissions) grantPermission(roleKey, permission);
  }
  ensureDirectories();
  for (const [key, value] of Object.entries(P5_SCHEMA_VERSIONS)) setSchemaValue(key, value);
}
