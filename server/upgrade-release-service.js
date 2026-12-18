import { db, nextCode, notify } from './db.js';
import { httpError } from './validate.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { p5Flag, p5GateMode } from './p5-flags.js';
import { p5Config, writeUpgradeEvent } from './artifact-service.js';
import { evaluateUpgradeGate } from './upgrade-gate.js';
import { createInstance, loadFlowSteps, withdraw as withdrawApproval, cancel as cancelApproval } from './approval-service.js';

/**
 * 发布单服务（契约 §4）：关联 softwareVersions / softwareArtifacts，
 * 创建 → 提交审批 → 审批通过 → 部署 → 放量/暂停/恢复 → 回滚/撤回；
 * 通道指针 upgradeChannelVersions 只维护一条 active。
 */

export const RELEASE_CHANNELS = ['stable', 'beta', 'canary'];
export const RELEASE_STRATEGIES = ['percentage', 'device_group', 'allowlist'];

export const RELEASE_STATUS_LABEL = {
  draft: '草稿',
  pending_approval: '审批中',
  approved: '待部署',
  rejected: '已驳回',
  withdrawn: '已撤回',
  deploying: '灰度中',
  paused: '已暂停',
  completed: '已完成',
  rolled_back: '已回滚'
};

const ACTIVE_STATUSES = ['approved', 'deploying', 'paused'];
const EDITABLE_STATUSES = ['draft', 'rejected', 'withdrawn'];

function nowIso() {
  return new Date().toISOString();
}

function fail(status, code, message, details) {
  return httpError(status, message, details ? { code, details } : { code });
}

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function assertReleaseEnabled() {
  if (!p5Flag('release')) throw fail(404, 'RELEASE_DISABLED', '发布单功能已关闭');
}

function releaseRow(id) {
  return db.prepare('SELECT * FROM upgradeReleases WHERE id = ?').get(Number(id));
}

export function releaseView(row) {
  if (!row) return null;
  const software = db
    .prepare('SELECT id, code, name, owner, currentVersion, status FROM controlSoftware WHERE id = ?')
    .get(row.softwareId);
  const version = db
    .prepare('SELECT id, version, status, releaseDate, projectId FROM softwareVersions WHERE id = ?')
    .get(row.versionId);
  const artifact = row.artifactId
    ? db
        .prepare(
          'SELECT id, fileName, sizeBytes, sha256, signature, signatureAlgo, status, platform FROM softwareArtifacts WHERE id = ?'
        )
        .get(row.artifactId)
    : null;
  const project = row.projectId
    ? db.prepare('SELECT id, code, name, status FROM projects WHERE id = ?').get(row.projectId)
    : null;
  const approval = row.approvalInstanceId
    ? db
        .prepare('SELECT id, status, currentStepKey, initiator, finishedBy FROM approvalInstances WHERE id = ?')
        .get(row.approvalInstanceId)
    : null;
  return {
    id: row.id,
    code: row.code,
    softwareId: row.softwareId,
    softwareCode: software?.code || '',
    softwareName: software?.name || '',
    softwareOwner: software?.owner || '',
    versionId: row.versionId,
    version: version?.version || '',
    versionStatus: version?.status || '',
    artifactId: row.artifactId || null,
    platform: row.platform,
    channel: row.channel,
    kind: row.kind,
    allowDowngrade: Number(row.allowDowngrade) === 1,
    strategy: row.strategy,
    rolloutConfig: parseJson(row.rolloutConfig, {}),
    rolloutPercent: Number(row.rolloutPercent || 0),
    approvedMaxPercent: Number(row.approvedMaxPercent || 0),
    status: row.status,
    statusLabel: RELEASE_STATUS_LABEL[row.status] || row.status,
    statusReason: row.statusReason || '',
    projectId: row.projectId || null,
    projectCode: project?.code || '',
    projectName: project?.name || '',
    projectStatus: project?.status || '',
    projectGate: parseJson(row.projectGate, {}),
    mandatory: Number(row.mandatory) === 1,
    minVersion: row.minVersion || '',
    releaseNotes: row.releaseNotes || '',
    approvalInstanceId: row.approvalInstanceId || null,
    approvalStatus: approval?.status || '',
    approvalSnapshot: parseJson(row.approvalSnapshot, {}),
    approvalExpiresAt: row.approvalExpiresAt || null,
    scheduledAt: row.scheduledAt || null,
    startedAt: row.startedAt || null,
    completedAt: row.completedAt || null,
    pausedAt: row.pausedAt || null,
    pauseReason: row.pauseReason || '',
    rollbackOf: row.rollbackOf || null,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    artifact: artifact
      ? {
          id: artifact.id,
          fileName: artifact.fileName,
          sizeBytes: artifact.sizeBytes,
          sha256: artifact.sha256,
          signature: Boolean(artifact.signature),
          signatureAlgo: artifact.signatureAlgo,
          status: artifact.status,
          platform: artifact.platform
        }
      : null
  };
}

export function releaseDetail(id, { permissions = [] } = {}) {
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  const view = releaseView(row);
  const pointer = activePointerOf(row.softwareId, row.channel, row.platform);
  const pendingNode = row.approvalInstanceId
    ? db
        .prepare(
          `SELECT id, stepKey, sequence, label, reviewers, status FROM approvalNodes
           WHERE instanceId = ? AND status = 'pending' ORDER BY sequence LIMIT 1`
        )
        .get(row.approvalInstanceId)
    : null;
  return {
    release: view,
    capabilities: releaseCapabilities(row, permissions),
    channelPointer: pointer ? channelPointerView(pointer) : null,
    approval: row.approvalInstanceId
      ? db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(row.approvalInstanceId) || null
      : null,
    approvalNode: pendingNode
      ? {
          id: pendingNode.id,
          stepKey: pendingNode.stepKey,
          sequence: pendingNode.sequence,
          label: pendingNode.label || pendingNode.stepKey,
          reviewers: parseJson(pendingNode.reviewers, []),
          status: pendingNode.status
        }
      : null,
    gatePreview:
      EDITABLE_STATUSES.includes(row.status) || row.status === 'approved'
        ? evaluateUpgradeGate(row, {
            permissions,
            override: parseJson(row.projectGate, {}).override?.applied === true,
            reason: parseJson(row.projectGate, {}).override?.reason || ''
          })
        : null
  };
}

/** 按状态与开关给出可执行动作；前端仍需叠加权限码与会话开关 */
export function releaseCapabilities(row, permissions = []) {
  const releaseOn = p5Flag('release');
  const rollbackOn = p5Flag('rollback');
  const status = row?.status || '';
  const label = RELEASE_STATUS_LABEL[status] || status;
  const reasons = {};
  const allowed = {
    submit: releaseOn && EDITABLE_STATUSES.includes(status),
    withdraw: releaseOn && ['pending_approval', 'approved'].includes(status),
    deploy: releaseOn && status === 'approved',
    pause: releaseOn && status === 'deploying',
    resume: releaseOn && status === 'paused',
    rollout: releaseOn && status === 'deploying',
    rollback: releaseOn && rollbackOn && ['deploying', 'paused'].includes(status)
  };
  if (!releaseOn) {
    for (const key of Object.keys(allowed)) reasons[key] = '发布功能已关闭（PMS_P5_RELEASE=0）';
    return { ...allowed, reasons };
  }
  if (!allowed.submit) reasons.submit = `当前状态「${label}」不能提交审批`;
  if (!allowed.withdraw) reasons.withdraw = `当前状态「${label}」不能撤回`;
  if (!allowed.deploy) reasons.deploy = `当前状态「${label}」不能部署`;
  if (!allowed.pause) reasons.pause = `当前状态「${label}」不能暂停`;
  if (!allowed.resume) reasons.resume = `当前状态「${label}」不能恢复`;
  if (!allowed.rollout) {
    reasons.rollout =
      status === 'paused' ? '暂停中不能放量，请先恢复灰度' : `当前状态「${label}」不能放量`;
  }
  if (!rollbackOn) reasons.rollback = '回滚功能已关闭（PMS_P5_ROLLBACK=0）';
  else if (!allowed.rollback) {
    reasons.rollback =
      status === 'completed'
        ? '已完成的发布不能回滚；如需降级请在部署中的发布上操作'
        : `当前状态「${label}」不能回滚`;
  }
  return { ...allowed, reasons };
}

/** P5c：发布表单提交前的门禁预检（只读，不落库） */
export function preflightRelease(body = {}, { permissions = [] } = {}) {
  assertReleaseEnabled();
  const software = softwareOf(body.softwareId);
  if (software.status === 'retired') {
    throw fail(409, 'SOFTWARE_RETIRED', '软件已停用，不能创建发布单');
  }
  const version = versionOf(software.id, body.versionId);
  if (!['approved', 'released'].includes(version.status)) {
    throw fail(409, 'VERSION_NOT_APPROVED', `版本处于「${version.status}」，需评审通过后才能发布`);
  }
  const artifact = artifactOf(body.artifactId);
  if (Number(artifact.versionId) !== Number(version.id)) {
    throw fail(409, 'ARTIFACT_MISMATCH', '制品不属于该版本');
  }
  if (artifact.status !== 'ready') {
    throw fail(409, 'ARTIFACT_NOT_READY', `制品状态为 ${artifact.status}，不能发布`);
  }
  const platform = String(body.platform || artifact.platform);
  if (platform !== artifact.platform) {
    throw fail(400, 'PLATFORM_INVALID', '平台必须与制品平台一致');
  }
  const channel = assertChannel(String(body.channel || 'stable'));
  const projectId =
    body.projectId === null || body.projectId === undefined
      ? version.projectId || null
      : Number(body.projectId) || null;
  const gate = evaluateUpgradeGate(
    { softwareId: software.id, versionId: version.id, artifactId: artifact.id, platform, channel, projectId },
    {
      permissions,
      override: body.override === true,
      reason: String(body.reason || body.overrideReason || '')
    }
  );
  return {
    gate,
    projectId,
    version: { id: version.id, version: version.version, status: version.status },
    artifact: {
      id: artifact.id,
      fileName: artifact.fileName,
      platform: artifact.platform,
      status: artifact.status,
      signed: Boolean(artifact.signature)
    }
  };
}

export function listReleases(query = {}, { visibleSoftwareIds = null } = {}) {
  assertReleaseEnabled();
  const where = [];
  const args = [];
  const softwareId = Number(query.softwareId) || 0;
  if (softwareId) {
    where.push('softwareId = ?');
    args.push(softwareId);
  }
  const status = String(query.status || 'all');
  if (status !== 'all' && RELEASE_STATUS_LABEL[status]) {
    where.push('status = ?');
    args.push(status);
  }
  const channel = String(query.channel || 'all');
  if (channel !== 'all' && RELEASE_CHANNELS.includes(channel)) {
    where.push('channel = ?');
    args.push(channel);
  }
  const platform = String(query.platform || '');
  if (platform) {
    where.push('platform = ?');
    args.push(platform);
  }
  const keyword = String(query.q || '').trim();
  if (keyword) {
    where.push('(code LIKE ? OR releaseNotes LIKE ?)');
    args.push(`%${keyword}%`, `%${keyword}%`);
  }
  if (visibleSoftwareIds) {
    const ids = [...visibleSoftwareIds];
    if (!ids.length) return { releases: [], total: 0, counts: {}, page: 1, size: 50 };
    where.push(`softwareId IN (${ids.map(() => '?').join(',')})`);
    args.push(...ids);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM upgradeReleases ${clause}`).get(...args).count || 0);
  const size = Math.max(1, Math.min(200, Number(query.size) || 50));
  const page = Math.max(1, Number(query.page) || 1);
  const rows = db
    .prepare(`SELECT * FROM upgradeReleases ${clause} ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...args, size, (page - 1) * size);
  const counts = db
    .prepare(`SELECT status, COUNT(*) AS count FROM upgradeReleases ${clause} GROUP BY status`)
    .all(...args)
    .reduce((acc, row) => ({ ...acc, [row.status]: Number(row.count) }), {});
  return { releases: rows.map(releaseView), total, counts, page, size };
}

function normalizeRolloutConfig(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const numbers = (value) =>
    Array.isArray(value)
      ? Array.from(new Set(value.map((item) => Number(item)).filter((item) => Number.isInteger(item) && item > 0)))
      : [];
  return {
    groupIds: numbers(config.groupIds),
    deviceIds: numbers(config.deviceIds),
    excludeDeviceIds: numbers(config.excludeDeviceIds),
    platforms: Array.isArray(config.platforms)
      ? config.platforms.filter((item) => ['windows-x64', 'windows-x86', 'linux-x64', 'linux-arm64'].includes(item))
      : [],
    maxPercent: Math.min(100, Math.max(1, Number(config.maxPercent) || 100))
  };
}

function assertPercent(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 100) {
    throw fail(400, 'ROLLOUT_PERCENT_INVALID', `${label}必须是 0–100 的整数`);
  }
  return number;
}

function assertChannel(channel) {
  if (!RELEASE_CHANNELS.includes(channel)) {
    throw fail(400, 'CHANNEL_INVALID', `通道必须是 ${RELEASE_CHANNELS.join(' / ')}`);
  }
  return channel;
}

function assertStrategy(strategy) {
  if (!RELEASE_STRATEGIES.includes(strategy)) {
    throw fail(400, 'STRATEGY_INVALID', `灰度策略必须是 ${RELEASE_STRATEGIES.join(' / ')}`);
  }
  return strategy;
}

function activePointerOf(softwareId, channel, platform) {
  return (
    db
      .prepare(
        `SELECT * FROM upgradeChannelVersions
         WHERE softwareId = ? AND channel = ? AND platform = ? AND status = 'active' LIMIT 1`
      )
      .get(Number(softwareId), channel, platform) || null
  );
}

export function channelPointerView(row) {
  if (!row) return null;
  const version = db.prepare('SELECT version FROM softwareVersions WHERE id = ?').get(row.versionId);
  return {
    id: row.id,
    softwareId: row.softwareId,
    channel: row.channel,
    platform: row.platform,
    releaseId: row.releaseId,
    versionId: row.versionId,
    version: version?.version || '',
    artifactId: row.artifactId,
    status: row.status,
    activatedAt: row.activatedAt,
    supersededAt: row.supersededAt
  };
}

export function channelPointersOfSoftware(softwareId) {
  return db
    .prepare(
      `SELECT * FROM upgradeChannelVersions
       WHERE softwareId = ? AND status IN ('active', 'paused')
       ORDER BY channel, platform`
    )
    .all(Number(softwareId))
    .map(channelPointerView);
}

export function releaseSummaryOfVersion(versionId) {
  const rows = db
    .prepare('SELECT status, COUNT(*) AS count FROM upgradeReleases WHERE versionId = ? GROUP BY status')
    .all(Number(versionId));
  const counts = rows.reduce((acc, row) => ({ ...acc, [row.status]: Number(row.count) }), {});
  const latest = db
    .prepare('SELECT * FROM upgradeReleases WHERE versionId = ? ORDER BY createdAt DESC, id DESC LIMIT 1')
    .get(Number(versionId));
  return {
    releaseCount: rows.reduce((sum, row) => sum + Number(row.count), 0),
    releaseCounts: counts,
    latestRelease: latest ? releaseView(latest) : null
  };
}

function softwareOf(softwareId) {
  const row = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(Number(softwareId));
  if (!row) throw fail(404, 'SOFTWARE_NOT_FOUND', '软件不存在');
  return row;
}

function versionOf(softwareId, versionId) {
  const row = db
    .prepare('SELECT * FROM softwareVersions WHERE id = ? AND softwareId = ?')
    .get(Number(versionId), Number(softwareId));
  if (!row) throw fail(404, 'VERSION_NOT_APPROVED', '版本不存在或不属于该软件');
  return row;
}

function artifactOf(artifactId) {
  const row = db.prepare('SELECT * FROM softwareArtifacts WHERE id = ?').get(Number(artifactId));
  if (!row || row.status === 'deleted') throw fail(404, 'ARTIFACT_NOT_FOUND', '制品不存在或已删除');
  return row;
}

function notifyRelease({ recipients, title, body, link, sender }) {
  const targets = Array.from(new Set((recipients || []).filter(Boolean)));
  for (const recipient of targets) {
    if (recipient === sender) continue;
    notify({ kind: 'upgrade_release', title, body, recipient, sender: sender || 'system', link });
  }
}

export function createRelease(body, { actor, ctx, permissions }) {
  assertReleaseEnabled();
  const software = softwareOf(body.softwareId);
  if (software.status === 'retired') {
    throw fail(409, 'SOFTWARE_RETIRED', '软件已停用，不能创建发布单');
  }
  const version = versionOf(software.id, body.versionId);
  if (!['approved', 'released'].includes(version.status)) {
    throw fail(409, 'VERSION_NOT_APPROVED', `版本处于「${version.status}」，需评审通过后才能发布`);
  }
  const artifact = artifactOf(body.artifactId);
  if (Number(artifact.versionId) !== Number(version.id)) {
    throw fail(409, 'ARTIFACT_MISMATCH', '制品不属于该版本');
  }
  if (artifact.status !== 'ready') {
    throw fail(409, 'ARTIFACT_NOT_READY', `制品状态为 ${artifact.status}，不能发布`);
  }
  const platform = String(body.platform || artifact.platform);
  if (platform !== artifact.platform) {
    throw fail(400, 'PLATFORM_INVALID', '平台必须与制品平台一致');
  }
  const channel = assertChannel(String(body.channel || 'stable'));
  const strategy = assertStrategy(String(body.strategy || 'percentage'));
  const rolloutConfig = normalizeRolloutConfig(body.rolloutConfig || {});
  const rolloutPercent = assertPercent(body.rolloutPercent ?? 0, '初始灰度比例');
  if (rolloutPercent > rolloutConfig.maxPercent) {
    throw fail(400, 'ROLLOUT_EXCEEDS_APPROVED', '初始灰度比例不能超过灰度上限');
  }
  const projectId =
    body.projectId === null || body.projectId === undefined
      ? version.projectId || null
      : Number(body.projectId) || null;
  if (projectId) {
    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId);
    if (!project) throw fail(404, 'PROJECT_NOT_FOUND', '项目不存在');
  }
  const stamp = nowIso();
  const code = nextCode('upgradeReleases', 'UR', new Date().getFullYear());
  const gate = evaluateUpgradeGate(
    {
      softwareId: software.id,
      versionId: version.id,
      artifactId: artifact.id,
      platform,
      channel,
      projectId
    },
    { permissions }
  );
  const result = db
    .prepare(
      `INSERT INTO upgradeReleases
        (code, softwareId, versionId, artifactId, platform, channel, kind, allowDowngrade, strategy,
         rolloutConfig, rolloutPercent, approvedMaxPercent, status, projectId, projectGate, mandatory,
         minVersion, releaseNotes, scheduledAt, createdBy, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, 'normal', 0, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      code,
      software.id,
      version.id,
      artifact.id,
      platform,
      channel,
      strategy,
      JSON.stringify(rolloutConfig),
      rolloutPercent,
      100,
      projectId,
      JSON.stringify(gate),
      body.mandatory ? 1 : 0,
      String(body.minVersion || '').trim().slice(0, 40),
      String(body.releaseNotes || '').slice(0, 4000),
      body.scheduledAt ? String(body.scheduledAt).slice(0, 40) : null,
      actor,
      stamp,
      stamp
    );
  const id = Number(result.lastInsertRowid);
  auditWrite({
    actor,
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'release_create',
    entityType: 'release',
    entityId: String(id),
    target: code,
    detail: `${software.name} ${version.version} ${channel}/${platform}`,
    after: { id, artifactId: artifact.id, rolloutPercent, projectGate: gate.ok },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(software.id),
    projectId,
    type: 'release.created',
    actor,
    actorType: ctx?.actorType || 'user',
    payload: { releaseId: id, code, versionId: version.id, artifactId: artifact.id, channel, platform }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: id,
    type: 'release.created',
    actor,
    actorType: ctx?.actorType || 'user',
    payload: { softwareId: software.id, versionId: version.id, artifactId: artifact.id }
  });
  return releaseDetail(id);
}

export function updateRelease(id, body, { actor, ctx, permissions }) {
  assertReleaseEnabled();
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  if (!EDITABLE_STATUSES.includes(row.status)) {
    throw fail(409, 'RELEASE_STATUS_CONFLICT', `当前状态「${RELEASE_STATUS_LABEL[row.status]}」不能修改，请先撤回`);
  }
  const software = softwareOf(row.softwareId);
  const version = versionOf(row.softwareId, row.versionId);
  const artifact =
    body.artifactId !== undefined ? artifactOf(body.artifactId) : artifactOf(row.artifactId);
  if (body.artifactId !== undefined) {
    if (Number(artifact.versionId) !== Number(row.versionId)) {
      throw fail(409, 'ARTIFACT_MISMATCH', '制品不属于该版本');
    }
    if (artifact.status !== 'ready') {
      throw fail(409, 'ARTIFACT_NOT_READY', '制品未就绪');
    }
  }
  const channel = body.channel !== undefined ? assertChannel(String(body.channel)) : row.channel;
  const platform = body.platform !== undefined ? String(body.platform) : row.platform;
  if (platform !== artifact.platform) throw fail(400, 'PLATFORM_INVALID', '平台必须与制品平台一致');
  const strategy = body.strategy !== undefined ? assertStrategy(String(body.strategy)) : row.strategy;
  const rolloutConfig =
    body.rolloutConfig !== undefined ? normalizeRolloutConfig(body.rolloutConfig) : parseJson(row.rolloutConfig, {});
  const rolloutPercent =
    body.rolloutPercent !== undefined ? assertPercent(body.rolloutPercent, '初始灰度比例') : Number(row.rolloutPercent);
  if (rolloutPercent > Number(rolloutConfig.maxPercent || 100)) {
    throw fail(400, 'ROLLOUT_EXCEEDS_APPROVED', '初始灰度比例不能超过灰度上限');
  }
  const projectId =
    body.projectId !== undefined ? Number(body.projectId) || null : row.projectId;
  const gate = evaluateUpgradeGate(
    {
      id: row.id,
      softwareId: row.softwareId,
      versionId: row.versionId,
      artifactId: artifact.id,
      platform,
      channel,
      projectId
    },
    { permissions }
  );
  const stamp = nowIso();
  db.prepare(
    `UPDATE upgradeReleases SET artifactId = ?, platform = ?, channel = ?, strategy = ?, rolloutConfig = ?,
       rolloutPercent = ?, projectId = ?, projectGate = ?, mandatory = ?, minVersion = ?, releaseNotes = ?,
       scheduledAt = ?, approvalSnapshot = '{}', statusReason = '', updatedAt = ?
     WHERE id = ?`
  ).run(
    artifact.id,
    platform,
    channel,
    strategy,
    JSON.stringify(rolloutConfig),
    rolloutPercent,
    projectId,
    JSON.stringify(gate),
    body.mandatory === undefined ? row.mandatory : body.mandatory ? 1 : 0,
    body.minVersion === undefined ? row.minVersion : String(body.minVersion || '').trim().slice(0, 40),
    body.releaseNotes === undefined ? row.releaseNotes : String(body.releaseNotes || '').slice(0, 4000),
    body.scheduledAt === undefined ? row.scheduledAt : body.scheduledAt || null,
    stamp,
    row.id
  );
  auditWrite({
    actor,
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'release_update',
    entityType: 'release',
    entityId: String(row.id),
    target: row.code,
    detail: `更新发布单 ${software.name} ${version.version}`,
    before: { artifactId: row.artifactId, channel: row.channel, rolloutPercent: row.rolloutPercent },
    after: { artifactId: artifact.id, channel, rolloutPercent, projectGate: gate.ok },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  return releaseDetail(row.id);
}

export function submitRelease(id, body, { actor, ctx, permissions, actorType }) {
  assertReleaseEnabled();
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  if (!EDITABLE_STATUSES.includes(row.status)) {
    throw fail(409, 'RELEASE_STATUS_CONFLICT', `当前状态「${RELEASE_STATUS_LABEL[row.status]}」不能提交`);
  }
  if (!p5Flag('approval')) {
    throw fail(503, 'APPROVAL_DISABLED', '审批功能已关闭，禁止绕过审批提交发布');
  }
  const busy = db
    .prepare(
      `SELECT id, code, status FROM upgradeReleases
       WHERE softwareId = ? AND channel = ? AND platform = ? AND id != ?
         AND status IN ('pending_approval', 'approved', 'deploying', 'paused')
       LIMIT 1`
    )
    .get(row.softwareId, row.channel, row.platform, row.id);
  if (busy) {
    throw fail(409, 'CHANNEL_BUSY', `同通道同平台已有发布 ${busy.code}（${busy.status}）`, {
      releaseId: busy.id
    });
  }
  const gate = evaluateUpgradeGate(row, {
    permissions,
    override: body.override === true,
    reason: body.reason || body.overrideReason
  });
  if (!gate.ok) {
    if (body.override === true && !gate.override.allowed) {
      throw fail(403, 'GATE_OVERRIDE_FORBIDDEN', gate.override.actorHasPermission
        ? '仅“任务全部验收、只差结项”的项目允许门禁例外'
        : '缺少 upgrade:override_gate 权限，不能申请门禁例外');
    }
    const first = gate.errors[0];
    throw fail(409, first.code, first.message, { errors: gate.errors, gate });
  }
  const steps = loadFlowSteps('upgradePublish');
  if (!steps.length) throw fail(409, 'APPROVAL_FLOW_DISABLED', '升级发布审批流未配置节点');
  const snapshot = {
    artifactId: row.artifactId,
    sha256:
      db.prepare('SELECT sha256, signature FROM softwareArtifacts WHERE id = ?').get(row.artifactId)?.sha256 || '',
    channel: row.channel,
    platform: row.platform,
    strategy: row.strategy,
    rolloutPercent: Number(row.rolloutPercent),
    maxPercent: Number(parseJson(row.rolloutConfig, {}).maxPercent || 100),
    projectGate: gate
  };
  const idempotencyKey =
    String(body.idempotencyKey || '').trim() ||
    `release:${row.id}:submit:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const created = createInstance(
    {
      flowKey: 'upgradePublish',
      bizType: 'upgradeRelease',
      bizId: row.id,
      projectId: gate.projectId || null,
      title: `${row.code} ${snapshot.channel}/${snapshot.platform}`,
      reason: String(body.reason || '').slice(0, 500),
      idempotencyKey,
      nodes: steps.map((step) => ({ stepKey: step.stepKey })),
      meta: { releaseCode: row.code, snapshot }
    },
    {
      actor: { name: actor, permissions, departmentId: ctx?.departmentId ?? null, dataScope: ctx?.dataScope || 'project' },
      actorType: actorType || 'user',
      actorId: ctx?.actorId ?? null,
      ip: ctx?.ip || '',
      requestId: ctx?.requestId || ''
    }
  );
  const stamp = nowIso();
  db.prepare(
    `UPDATE upgradeReleases SET status = 'pending_approval', approvalInstanceId = ?, approvalSnapshot = ?,
       projectGate = ?, approvedMaxPercent = ?, statusReason = '', updatedAt = ? WHERE id = ?`
  ).run(
    created.instance.id,
    JSON.stringify(snapshot),
    JSON.stringify(gate),
    snapshot.maxPercent,
    stamp,
    row.id
  );
  auditWrite({
    actor,
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'release_submit',
    entityType: 'release',
    entityId: String(row.id),
    target: row.code,
    detail: `提交发布审批${gate.override.applied ? `（门禁例外：${gate.override.reason}）` : ''}`,
    after: { approvalInstanceId: created.instance.id, snapshot, override: gate.override },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    projectId: gate.projectId || null,
    type: 'release.submitted',
    actor,
    actorType: ctx?.actorType || 'user',
    payload: { releaseId: row.id, approvalInstanceId: created.instance.id, override: gate.override.applied }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: row.id,
    type: 'release.submitted',
    actor,
    actorType: ctx?.actorType || 'user',
    payload: { approvalInstanceId: created.instance.id, override: gate.override }
  });
  return { release: releaseDetail(row.id).release, approval: created.instance };
}

function approvalExpired(row) {
  if (!row.approvalExpiresAt) return false;
  return new Date(row.approvalExpiresAt).getTime() < Date.now();
}

function switchChannelPointer({ softwareId, channel, platform, releaseId, versionId, artifactId, actor }) {
  const stamp = nowIso();
  db.prepare(
    `UPDATE upgradeChannelVersions SET status = 'superseded', supersededAt = ?, updatedAt = ?
     WHERE softwareId = ? AND channel = ? AND platform = ? AND status IN ('active', 'paused')`
  ).run(stamp, stamp, Number(softwareId), channel, platform);
  db.prepare(
    `INSERT INTO upgradeChannelVersions
      (softwareId, channel, platform, releaseId, versionId, artifactId, status, activatedAt, createdAt, updatedAt, createdBy)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
  ).run(
    Number(softwareId),
    channel,
    platform,
    Number(releaseId),
    Number(versionId),
    Number(artifactId),
    stamp,
    stamp,
    stamp,
    actor
  );
}

function markVersionReleased(row, version, actor, ctx) {
  const stamp = nowIso();
  db.prepare(
    "UPDATE softwareVersions SET status = 'released', releasedAt = COALESCE(releasedAt, ?) WHERE id = ?"
  ).run(stamp, version.id);
  const software = db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(row.softwareId);
  const nextStatus = software?.status === 'pending' ? 'trial' : software?.status || 'published';
  db.prepare('UPDATE controlSoftware SET currentVersion = ?, status = ?, updatedAt = ? WHERE id = ?').run(
    version.version,
    nextStatus,
    stamp,
    row.softwareId
  );
}

export function deployRelease(id, body, context) {
  assertReleaseEnabled();
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  if (row.status !== 'approved') {
    throw fail(409, 'RELEASE_STATUS_CONFLICT', `当前状态「${RELEASE_STATUS_LABEL[row.status]}」不能部署`);
  }
  if (approvalExpired(row)) {
    throw fail(409, 'APPROVAL_EXPIRED', '审批已过期，请重新提交审批');
  }
  const snapshot = parseJson(row.approvalSnapshot, {});
  const artifact = artifactOf(row.artifactId);
  if (snapshot.artifactId !== row.artifactId || (snapshot.sha256 && snapshot.sha256 !== artifact.sha256)) {
    throw fail(409, 'ARTIFACT_MISMATCH', '审批后制品已变更，请重新提交审批');
  }
  const gate = evaluateUpgradeGate(row, {
    permissions: context.permissions,
    override: snapshot.projectGate?.override?.applied === true,
    reason: snapshot.projectGate?.override?.reason || ''
  });
  if (!gate.ok) {
    const first = gate.errors[0];
    throw fail(409, first.code, `部署前门禁复核未通过：${first.message}`, { errors: gate.errors, gate });
  }
  const version = versionOf(row.softwareId, row.versionId);
  const stamp = nowIso();
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare(
      `UPDATE upgradeReleases SET status = 'deploying', startedAt = COALESCE(startedAt, ?),
         projectGate = ?, updatedAt = ? WHERE id = ?`
    ).run(stamp, JSON.stringify(gate), stamp, row.id);
    switchChannelPointer({
      softwareId: row.softwareId,
      channel: row.channel,
      platform: row.platform,
      releaseId: row.id,
      versionId: row.versionId,
      artifactId: row.artifactId,
      actor: context.actor
    });
    markVersionReleased(row, version);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原错误 */
    }
    if (String(error?.message || '').includes('UNIQUE')) {
      throw fail(409, 'CHANNEL_BUSY', '同通道同平台已有生效发布');
    }
    throw error;
  }
  auditWrite({
    actor: context.actor,
    actorId: context.ctx?.actorId ?? null,
    actorType: context.ctx?.actorType || 'user',
    action: 'release_deploy',
    entityType: 'release',
    entityId: String(row.id),
    target: row.code,
    detail: `部署 ${row.channel}/${row.platform} 初始灰度 ${row.rolloutPercent}%`,
    after: { status: 'deploying', gate },
    requestId: context.ctx?.requestId || '',
    ip: context.ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    projectId: row.projectId,
    type: 'release.deployed',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { releaseId: row.id, channel: row.channel, rolloutPercent: row.rolloutPercent }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: row.id,
    type: 'release.deployed',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { rolloutPercent: row.rolloutPercent, channel: row.channel, platform: row.platform }
  });
  const software = db.prepare('SELECT owner FROM controlSoftware WHERE id = ?').get(row.softwareId);
  notifyRelease({
    recipients: [row.createdBy, software?.owner],
    title: `升级发布已开始灰度：${row.code}`,
    body: `${version.version} · ${row.channel}/${row.platform}，初始 ${row.rolloutPercent}%`,
    link: '/software',
    sender: context.actor
  });
  return releaseDetail(row.id);
}

export function rolloutRelease(id, body, context) {
  assertReleaseEnabled();
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  if (row.status !== 'deploying') {
    throw fail(409, 'RELEASE_STATUS_CONFLICT', `当前状态「${RELEASE_STATUS_LABEL[row.status]}」不能放量`);
  }
  const percent = assertPercent(body.percent, '灰度比例');
  if (percent < Number(row.rolloutPercent)) {
    throw fail(409, 'ROLLOUT_EXCEEDS_APPROVED', '放量比例不能低于当前比例，如需降量请暂停或回滚');
  }
  if (percent > Number(row.approvedMaxPercent)) {
    throw fail(409, 'ROLLOUT_EXCEEDS_APPROVED', `超过审批冻结上限 ${row.approvedMaxPercent}%`, {
      approvedMaxPercent: row.approvedMaxPercent
    });
  }
  const stamp = nowIso();
  db.prepare('UPDATE upgradeReleases SET rolloutPercent = ?, updatedAt = ? WHERE id = ?').run(
    percent,
    stamp,
    row.id
  );
  auditWrite({
    actor: context.actor,
    actorId: context.ctx?.actorId ?? null,
    actorType: context.ctx?.actorType || 'user',
    action: 'release_rollout',
    entityType: 'release',
    entityId: String(row.id),
    target: row.code,
    detail: `灰度 ${row.rolloutPercent}% → ${percent}%（审批上限 ${row.approvedMaxPercent}%）`,
    before: { rolloutPercent: row.rolloutPercent },
    after: { rolloutPercent: percent },
    requestId: context.ctx?.requestId || '',
    ip: context.ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    projectId: row.projectId,
    type: 'release.rolled_out',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { releaseId: row.id, percent }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: row.id,
    type: 'release.rolled_out',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { from: row.rolloutPercent, to: percent, approvedMaxPercent: row.approvedMaxPercent }
  });
  return releaseDetail(row.id);
}

export function pauseRelease(id, body, context) {
  assertReleaseEnabled();
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  if (row.status !== 'deploying') {
    throw fail(409, 'RELEASE_STATUS_CONFLICT', `当前状态「${RELEASE_STATUS_LABEL[row.status]}」不能暂停`);
  }
  const reason = String(body.reason || '').trim();
  if (reason.length < 2) throw fail(400, 'VALIDATION_ERROR', '暂停必须填写原因');
  const stamp = nowIso();
  db.prepare(
    "UPDATE upgradeReleases SET status = 'paused', pausedAt = ?, pauseReason = ?, updatedAt = ? WHERE id = ?"
  ).run(stamp, reason.slice(0, 500), stamp, row.id);
  db.prepare(
    `UPDATE upgradeChannelVersions SET status = 'paused', updatedAt = ?
     WHERE softwareId = ? AND channel = ? AND platform = ? AND status = 'active'`
  ).run(stamp, row.softwareId, row.channel, row.platform);
  auditWrite({
    actor: context.actor,
    actorId: context.ctx?.actorId ?? null,
    actorType: context.ctx?.actorType || 'user',
    action: 'release_pause',
    entityType: 'release',
    entityId: String(row.id),
    target: row.code,
    detail: `暂停发布：${reason}`,
    after: { status: 'paused', reason },
    requestId: context.ctx?.requestId || '',
    ip: context.ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    projectId: row.projectId,
    type: 'release.paused',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { releaseId: row.id, reason }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: row.id,
    type: 'release.paused',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { reason }
  });
  const software = db.prepare('SELECT owner FROM controlSoftware WHERE id = ?').get(row.softwareId);
  notifyRelease({
    recipients: [row.createdBy, software?.owner],
    title: `升级发布已暂停：${row.code}`,
    body: reason,
    link: '/software',
    sender: context.actor
  });
  return releaseDetail(row.id);
}

export function resumeRelease(id, body, context) {
  assertReleaseEnabled();
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  if (row.status !== 'paused') {
    throw fail(409, 'RELEASE_STATUS_CONFLICT', `当前状态「${RELEASE_STATUS_LABEL[row.status]}」不能恢复`);
  }
  const stamp = nowIso();
  db.prepare(
    "UPDATE upgradeReleases SET status = 'deploying', pausedAt = NULL, pauseReason = '', updatedAt = ? WHERE id = ?"
  ).run(stamp, row.id);
  db.prepare(
    `UPDATE upgradeChannelVersions SET status = 'active', updatedAt = ?
     WHERE softwareId = ? AND channel = ? AND platform = ? AND status = 'paused'`
  ).run(stamp, row.softwareId, row.channel, row.platform);
  auditWrite({
    actor: context.actor,
    actorId: context.ctx?.actorId ?? null,
    actorType: context.ctx?.actorType || 'user',
    action: 'release_resume',
    entityType: 'release',
    entityId: String(row.id),
    target: row.code,
    detail: '恢复灰度',
    requestId: context.ctx?.requestId || '',
    ip: context.ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    projectId: row.projectId,
    type: 'release.resumed',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { releaseId: row.id }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: row.id,
    type: 'release.resumed',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: {}
  });
  return releaseDetail(row.id);
}

export function withdrawRelease(id, body, context) {
  assertReleaseEnabled();
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  if (!['pending_approval', 'approved'].includes(row.status)) {
    throw fail(409, 'RELEASE_STATUS_CONFLICT', `当前状态「${RELEASE_STATUS_LABEL[row.status]}」不能撤回`);
  }
  const reason = String(body.reason || '').trim();
  if (reason.length < 2) throw fail(400, 'VALIDATION_ERROR', '撤回必须填写原因');
  const isAdmin = (context.permissions || []).includes('system:flow');
  if (row.createdBy !== context.actor && !isAdmin) {
    throw fail(403, 'UPGRADE_FORBIDDEN', '只有创建人或审批流管理员可以撤回发布');
  }
  if (row.status === 'pending_approval' && row.approvalInstanceId) {
    const instance = db.prepare('SELECT * FROM approvalInstances WHERE id = ?').get(row.approvalInstanceId);
    if (instance && instance.status === 'running') {
      const actorObject = { name: context.actor, permissions: context.permissions || [] };
      if (instance.initiator === context.actor) {
        withdrawApproval(row.approvalInstanceId, { reason, idempotencyKey: `release:${row.id}:withdraw` }, {
          actor: actorObject,
          actorType: context.ctx?.actorType || 'user',
          ip: context.ctx?.ip || ''
        });
      } else {
        cancelApproval(row.approvalInstanceId, { reason, idempotencyKey: `release:${row.id}:withdraw` }, {
          actor: actorObject,
          actorType: 'user',
          ip: context.ctx?.ip || ''
        });
      }
    }
  }
  const stamp = nowIso();
  db.prepare(
    "UPDATE upgradeReleases SET status = 'withdrawn', statusReason = ?, updatedAt = ? WHERE id = ?"
  ).run(reason.slice(0, 500), stamp, row.id);
  auditWrite({
    actor: context.actor,
    actorId: context.ctx?.actorId ?? null,
    actorType: context.ctx?.actorType || 'user',
    action: 'release_withdraw',
    entityType: 'release',
    entityId: String(row.id),
    target: row.code,
    detail: `撤回发布：${reason}`,
    after: { status: 'withdrawn', reason },
    requestId: context.ctx?.requestId || '',
    ip: context.ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    projectId: row.projectId,
    type: 'release.withdrawn',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { releaseId: row.id, reason }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: row.id,
    type: 'release.withdrawn',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { reason }
  });
  return releaseDetail(row.id);
}

/** 回滚：默认回上一个已完成/灰度过的发布；目标需曾审批通过（Q2=A） */
export function rollbackRelease(id, body, context) {
  assertReleaseEnabled();
  if (!p5Flag('rollback')) throw fail(404, 'ROLLBACK_DISABLED', '回滚功能已关闭（PMS_P5_ROLLBACK=0）');
  const row = releaseRow(id);
  if (!row) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  if (!['deploying', 'paused'].includes(row.status)) {
    throw fail(409, 'RELEASE_STATUS_CONFLICT', `当前状态「${RELEASE_STATUS_LABEL[row.status]}」不能回滚`);
  }
  let target = null;
  if (body.targetReleaseId) {
    target = releaseRow(body.targetReleaseId);
    if (!target) throw fail(404, 'RELEASE_NOT_FOUND', '回滚目标发布不存在');
    if (
      Number(target.softwareId) !== Number(row.softwareId) ||
      target.channel !== row.channel ||
      target.platform !== row.platform
    ) {
      throw fail(409, 'ARTIFACT_MISMATCH', '回滚目标必须与当前发布同软件、通道与平台');
    }
    if (!['completed', 'deploying', 'rolled_back'].includes(target.status) && !target.approvalExpiresAt) {
      throw fail(409, 'APPROVAL_REQUIRED', '回滚目标未审批通过，请先创建发布单并走审批');
    }
  } else {
    target = db
      .prepare(
        `SELECT * FROM upgradeReleases
         WHERE softwareId = ? AND channel = ? AND platform = ? AND id != ?
           AND status IN ('completed', 'deploying', 'rolled_back')
         ORDER BY COALESCE(completedAt, startedAt, createdAt) DESC, id DESC LIMIT 1`
      )
      .get(row.softwareId, row.channel, row.platform, row.id);
  }
  if (!target) {
    throw fail(409, 'NO_ACTIVE_RELEASE', '没有可回滚的历史发布，请指定 targetArtifactId 或 targetReleaseId');
  }
  const artifact = artifactOf(target.artifactId);
  if (artifact.status !== 'ready') {
    throw fail(409, 'ARTIFACT_NOT_READY', '回滚目标制品未就绪');
  }
  if (artifact.platform !== row.platform) {
    throw fail(409, 'ARTIFACT_MISMATCH', '回滚目标制品平台不一致');
  }
  const signatureMode = String(p5Config('artifactSignatureMode', 'optional'));
  if (!artifact.signature && (signatureMode === 'required' || (signatureMode !== 'none' && row.channel === 'stable'))) {
    throw fail(409, 'ARTIFACT_SIGNATURE_REQUIRED', '回滚目标制品缺少签名，不能用于 stable 通道');
  }
  const version = versionOf(target.softwareId, target.versionId);
  const stamp = nowIso();
  const code = nextCode('upgradeReleases', 'UR', new Date().getFullYear());
  // S3.3：回滚门禁真正参与决策，且只允许越过「可覆盖」的错误：
  // - CHANNEL_BUSY：回滚本身会接管通道，属预期状态，保留提示不阻断；
  // - 签名/版本/制品/软件停用/项目中止等 fatal 或不可覆盖错误：无条件拦截；
  // - 其余可覆盖错误（项目未完成、验收未完成等）：必须填原因，且默认模式需 upgrade:override_gate，
  //   严格模式（PMS_P5_GATE=strict）同样需要该权限；结果落快照并写审计。
  const reason = String(body?.reason || context.reason || context.ctx?.reason || '').trim();
  const gate = evaluateUpgradeGate(
    {
      softwareId: row.softwareId,
      versionId: target.versionId,
      artifactId: artifact.id,
      platform: row.platform,
      channel: row.channel,
      projectId: target.projectId || null
    },
    { permissions: context.permissions || [], reason }
  );
  const gateMode = p5GateMode();
  const gatePermission = (context.permissions || []).includes('upgrade:override_gate');
  const channelBusy = gate.errors.filter((item) => item.code === 'CHANNEL_BUSY');
  const gateErrors = gate.errors.filter((item) => item.code !== 'CHANNEL_BUSY');
  if (gateErrors.length) {
    const blocking = gateErrors.filter((item) => item.fatal || !item.overridable);
    if (blocking.length) {
      throw fail(
        409,
        'GATE_BLOCKED',
        `回滚目标存在不可覆盖的门禁错误：${blocking.map((item) => item.label || item.code).join('、')}`,
        { details: { errors: blocking.map((item) => item.code) } }
      );
    }
    if (reason.length < 5) {
      throw fail(400, 'GATE_REASON_REQUIRED', '越过项目门禁回滚必须填写至少 5 个字的原因', {
        details: { errors: gateErrors.map((item) => item.code) }
      });
    }
    // CHANNEL_BUSY 会让整单 gate.override.allowed 恒为 false，这里按剩余可覆盖错误重算：
    // 严格模式只看权限；默认 override 模式还需全部错误可覆盖；off 模式不提供旁路。
    const overridableOnly = gateErrors.every((item) => item.overridable);
    const overrideAllowed =
      gateMode === 'strict'
        ? gatePermission
        : gateMode === 'override'
          ? gatePermission && overridableOnly
          : false;
    if (!overrideAllowed) {
      throw fail(409, 'GATE_OVERRIDE_FORBIDDEN', '越过项目门禁回滚需要 upgrade:override_gate 权限', {
        details: { errors: gateErrors.map((item) => item.code) }
      });
    }
  }
  const gateBypassed = gateErrors.length > 0;
  const gateSnapshot =
    gateBypassed || channelBusy.length
      ? {
          ...gate,
          ok: true,
          errors: [],
          warnings: [
            ...gate.warnings,
            ...channelBusy.map((item) => ({
              ...item,
              fatal: false,
              channelReplaced: true,
              message: `${item.message}（回滚将接管该通道）`
            })),
            ...gateErrors.map((item) => ({ ...item, fatal: false, overridden: true }))
          ],
          rollbackBypass: {
            mode: gateMode,
            actor: context.actor,
            reason,
            reasonProvided: reason.length > 0,
            hasOverridePermission: gatePermission,
            codes: gateErrors.map((item) => item.code),
            channelReplaced: channelBusy.map((item) => item.code),
            at: stamp
          }
        }
      : gate;
  let rollbackId;
  try {
    db.exec('BEGIN IMMEDIATE');
    db.prepare(
      "UPDATE upgradeReleases SET status = 'rolled_back', completedAt = ?, statusReason = ?, updatedAt = ? WHERE id = ?"
    ).run(stamp, `回滚到 ${target.code}`, stamp, row.id);
    const result = db
      .prepare(
        `INSERT INTO upgradeReleases
          (code, softwareId, versionId, artifactId, platform, channel, kind, allowDowngrade, strategy,
           rolloutConfig, rolloutPercent, approvedMaxPercent, status, projectId, projectGate, mandatory,
           minVersion, releaseNotes, approvalSnapshot, startedAt, rollbackOf, createdBy, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, 'rollback', 1, 'percentage', ?, 100, 100, 'deploying', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        code,
        row.softwareId,
        target.versionId,
        artifact.id,
        row.platform,
        row.channel,
        JSON.stringify({ groupIds: [], deviceIds: [], excludeDeviceIds: [], platforms: [], maxPercent: 100 }),
        target.projectId || null,
        JSON.stringify(gateSnapshot),
        target.mandatory,
        target.minVersion || '',
        `回滚：${row.code} → ${target.code}`,
        JSON.stringify({
          artifactId: artifact.id,
          sha256: artifact.sha256,
          channel: row.channel,
          platform: row.platform,
          strategy: 'percentage',
          rolloutPercent: 100,
          maxPercent: 100,
          projectGate: gateSnapshot,
          rollbackFrom: row.id
        }),
        stamp,
        row.id,
        context.actor,
        stamp,
        stamp
      );
    rollbackId = Number(result.lastInsertRowid);
    switchChannelPointer({
      softwareId: row.softwareId,
      channel: row.channel,
      platform: row.platform,
      releaseId: rollbackId,
      versionId: target.versionId,
      artifactId: artifact.id,
      actor: context.actor
    });
    markVersionReleased(row, version);
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原错误 */
    }
    throw error;
  }
  if (gateBypassed) {
    auditWrite({
      actor: context.actor,
      actorId: context.ctx?.actorId ?? null,
      actorType: context.ctx?.actorType || 'user',
      action: 'release_rollback_gate_bypass',
      entityType: 'release',
      entityId: String(rollbackId),
      target: code,
      detail: `回滚越门禁（${gateErrors.map((item) => item.code).join('、')}），模式 ${gateMode}，原因：${reason}`,
      before: { gate: { ok: gate.ok, errors: gate.errors.map((item) => item.code) } },
      after: {
        bypassed: true,
        mode: gateMode,
        reason,
        codes: gateErrors.map((item) => item.code),
        channelReplaced: channelBusy.map((item) => item.code),
        hasOverridePermission: gatePermission
      },
      requestId: context.ctx?.requestId || '',
      ip: context.ctx?.ip || ''
    });
  }
  auditWrite({
    actor: context.actor,
    actorId: context.ctx?.actorId ?? null,
    actorType: context.ctx?.actorType || 'user',
    action: 'release_rollback',
    entityType: 'release',
    entityId: String(rollbackId),
    target: code,
    detail: `回滚 ${row.code} → ${target.code}（${version.version}）`,
    before: { releaseId: row.id, versionId: row.versionId },
    after: { releaseId: rollbackId, versionId: target.versionId, artifactId: artifact.id },
    requestId: context.ctx?.requestId || '',
    ip: context.ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    projectId: row.projectId,
    type: 'release.rolled_back',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { releaseId: row.id, rollbackReleaseId: rollbackId, targetVersion: version.version }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: rollbackId,
    type: 'release.rolled_back',
    actor: context.actor,
    actorType: context.ctx?.actorType || 'user',
    payload: { fromReleaseId: row.id, targetReleaseId: target.id, versionId: target.versionId }
  });
  const project = row.projectId
    ? db.prepare('SELECT owner FROM projects WHERE id = ?').get(row.projectId)
    : null;
  notifyRelease({
    recipients: [row.createdBy, project?.owner],
    title: `升级已回滚：${row.code}`,
    body: `回滚到 ${version.version}（${channelPointerView(activePointerOf(row.softwareId, row.channel, row.platform))?.version || ''}）`,
    link: '/software',
    sender: context.actor
  });
  return releaseDetail(rollbackId);
}

/** 工作台/概览的升级计数（不并入 P4 四象限，避免破坏计数不变量） */
export function upgradeCounters(actorName) {
  const pendingApproval = Number(
    db
      .prepare(
        `SELECT COUNT(DISTINCT n.instanceId) AS count
         FROM approvalNodes n JOIN approvalInstances i ON i.id = n.instanceId
         WHERE i.flowKey = 'upgradePublish' AND i.status = 'running'
           AND n.status = 'pending' AND n.reviewers LIKE ?`
      )
      .get(`%${actorName}%`).count || 0
  );
  const counts = db
    .prepare("SELECT status, COUNT(*) AS count FROM upgradeReleases GROUP BY status")
    .all()
    .reduce((acc, row) => ({ ...acc, [row.status]: Number(row.count) }), {});
  const activeChannels = Number(
    db.prepare("SELECT COUNT(*) AS count FROM upgradeChannelVersions WHERE status IN ('active', 'paused')").get()
      .count || 0
  );
  return {
    pendingApproval,
    pendingReleases: Number(counts.pending_approval || 0),
    activeReleases: Number(counts.deploying || 0) + Number(counts.paused || 0),
    failedDeployments: 0,
    activeChannels
  };
}
