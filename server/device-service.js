import crypto from 'node:crypto';
import fs from 'node:fs';
import { Transform, pipeline } from 'node:stream';
import { db, notify } from './db.js';
import { httpError } from './validate.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { p5Flag } from './p5-flags.js';
import { p5Config, writeUpgradeEvent } from './artifact-service.js';
import { resolveArtifactSource } from './p5-paths.js';

/**
 * P5b 升级服务与灰度（契约 §4.6–§4.9、§5、§6）：
 * - 设备预注册、一次性 enrollment、access token 只存哈希、轮换/吊销；
 * - 设备侧 enroll/check/download/heartbeat/result/rotate，服务端不远程执行；
 * - 稳定分桶 sha256(deviceKey:releaseId)%100，百分比/设备组/白名单；
 * - 覆盖统计、7 天 stale 剔除、失败率自动暂停、100% + 覆盖阈值自动完成。
 */

export const DEVICE_STATUSES = ['active', 'disabled', 'retired'];
export const DEPLOYMENT_STATUSES = [
  'offered',
  'downloading',
  'installing',
  'succeeded',
  'failed',
  'rolled_back',
  'cancelled'
];
export const DEPLOYMENT_TERMINAL = ['succeeded', 'failed', 'rolled_back', 'cancelled'];

const DAY_MS = 86400000;
const MINUTE_MS = 60000;
const DEVICE_PLATFORMS = ['windows-x64', 'windows-x86', 'linux-x64', 'linux-arm64'];
const RELEASE_CHANNELS = ['stable', 'beta', 'canary'];
const OPEN_DEPLOYMENT = ['offered', 'downloading', 'installing'];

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

function configNumber(key, fallback) {
  const value = Number(p5Config(key, ''));
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function tokenHash(token) {
  return sha256(token);
}

function tokenView(row) {
  return {
    id: row.id,
    kind: row.kind,
    tokenPrefix: row.tokenPrefix,
    label: row.label,
    status: row.status,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    revokedBy: row.revokedBy,
    createdBy: row.createdBy,
    createdAt: row.createdAt
  };
}

function presenceOf(row, now = Date.now()) {
  const staleDays = configNumber('deviceStaleDays', 7);
  const offlineMinutes = configNumber('deviceOfflineMinutes', 15);
  const last = row.lastSeenAt || row.enrolledAt;
  // 只预注册、从未 enroll/心跳的设备视为离线，不进入覆盖分母
  if (!last) return 'offline';
  const age = now - new Date(last).getTime();
  if (age > staleDays * DAY_MS) return 'stale';
  if (age > offlineMinutes * MINUTE_MS) return 'offline';
  return 'online';
}

function deviceRow(id) {
  return db.prepare('SELECT * FROM upgradeDevices WHERE id = ?').get(Number(id));
}

function softwareOf(softwareId) {
  return db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(Number(softwareId));
}

function releaseRow(id) {
  return db.prepare('SELECT * FROM upgradeReleases WHERE id = ?').get(Number(id));
}

function groupRow(id) {
  return db.prepare('SELECT * FROM upgradeDeviceGroups WHERE id = ?').get(Number(id));
}

function activeTokenCount(deviceId) {
  return Number(
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM upgradeDeviceTokens WHERE deviceId = ? AND kind = 'access' AND status = 'active'"
      )
      .get(Number(deviceId)).count || 0
  );
}

export function deviceView(row, now = Date.now()) {
  if (!row) return null;
  const software = softwareOf(row.softwareId);
  const group = row.groupId ? groupRow(row.groupId) : null;
  return {
    id: row.id,
    softwareId: row.softwareId,
    softwareName: software?.name || '',
    softwareCode: software?.code || '',
    deviceKey: row.deviceKey,
    name: row.name,
    platform: row.platform,
    arch: row.arch,
    osVersion: row.osVersion,
    channel: row.channel,
    location: row.location,
    projectId: row.projectId || null,
    departmentId: row.departmentId || null,
    groupId: row.groupId || null,
    groupName: group?.name || '',
    status: row.status,
    currentVersion: row.currentVersion,
    currentArtifactId: row.currentArtifactId || null,
    lastSeenAt: row.lastSeenAt,
    enrolledAt: row.enrolledAt,
    enrolledBy: row.enrolledBy,
    notes: row.notes,
    presence: presenceOf(row, now),
    activeTokens: activeTokenCount(row.id),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

export function deploymentView(row) {
  if (!row) return null;
  return {
    id: row.id,
    releaseId: row.releaseId,
    deviceId: row.deviceId,
    attempt: row.attempt,
    fromVersion: row.fromVersion,
    toVersion: row.toVersion,
    artifactId: row.artifactId,
    bucket: row.bucket,
    status: row.status,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    logHash: row.logHash,
    downloadedAt: row.downloadedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/* ------------------------------ 权限/开关 ------------------------------ */

export function assertUpgradeServiceEnabled() {
  if (!p5Flag('upgrade')) throw fail(404, 'UPGRADE_DISABLED', '升级服务已关闭');
}

function assertDeviceTokensEnabled() {
  if (!p5Flag('device_tokens')) {
    throw fail(404, 'DEVICE_TOKENS_DISABLED', '设备令牌签发已关闭（PMS_P5_DEVICE_TOKENS=0）');
  }
}

/* ------------------------------ 设备注册与令牌 ------------------------------ */

function assertDeviceKey(deviceKey) {
  const value = String(deviceKey || '').trim();
  if (!/^[A-Za-z0-9._-]{2,80}$/.test(value)) {
    throw fail(400, 'VALIDATION_ERROR', 'deviceKey 只能包含字母、数字、点、下划线与短横线（2–80 位）');
  }
  return value;
}

export function createDevice(body, { actor, ctx } = {}) {
  const softwareId = Number(body.softwareId);
  const software = softwareOf(softwareId);
  if (!software) throw fail(404, 'SOFTWARE_NOT_FOUND', '软件不存在');
  if (software.status === 'retired') throw fail(409, 'SOFTWARE_RETIRED', '软件已停用，不能注册设备');
  const deviceKey = assertDeviceKey(body.deviceKey);
  const platform = String(body.platform || '').trim();
  if (!DEVICE_PLATFORMS.includes(platform)) {
    throw fail(400, 'PLATFORM_INVALID', `平台必须是 ${DEVICE_PLATFORMS.join(' / ')}`);
  }
  const channel = String(body.channel || 'stable');
  if (!RELEASE_CHANNELS.includes(channel)) {
    throw fail(400, 'CHANNEL_INVALID', `通道必须是 ${RELEASE_CHANNELS.join(' / ')}`);
  }
  const groupId = Number(body.groupId) || null;
  if (groupId && !groupRow(groupId)) throw fail(404, 'DEVICE_GROUP_NOT_FOUND', '设备组不存在');
  const stamp = nowIso();
  let id;
  try {
    id = Number(
      db
        .prepare(
          `INSERT INTO upgradeDevices
            (softwareId, deviceKey, name, platform, arch, osVersion, channel, location, projectId, departmentId,
             groupId, status, currentVersion, notes, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?, ?, ?)`
        )
        .run(
          softwareId,
          deviceKey,
          String(body.name || deviceKey).slice(0, 120),
          platform,
          String(body.arch || '').slice(0, 40),
          String(body.osVersion || '').slice(0, 120),
          channel,
          String(body.location || '').slice(0, 120),
          Number(body.projectId) || null,
          Number(body.departmentId) || null,
          groupId,
          String(body.notes || '').slice(0, 1000),
          stamp,
          stamp
        ).lastInsertRowid
    );
  } catch (error) {
    if (String(error?.message || '').includes('UNIQUE')) {
      throw fail(409, 'DEVICE_KEY_DUPLICATE', `设备标识 ${deviceKey} 已存在`);
    }
    throw error;
  }
  if (groupId) addGroupMember(groupId, id, actor);
  auditWrite({
    actor: actor || 'system',
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'device_register',
    entityType: 'device',
    entityId: String(id),
    target: deviceKey,
    detail: `${software.name} · ${platform}/${channel}`,
    after: { softwareId, deviceKey, platform, channel },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  writeUpgradeEvent({
    entityType: 'device',
    entityId: id,
    type: 'device.registered',
    actor: actor || 'system',
    actorType: 'user',
    payload: { softwareId, deviceKey, platform, channel }
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(softwareId),
    type: 'device.registered',
    actor: actor || 'system',
    actorType: ctx?.actorType || 'user',
    payload: { deviceId: id, deviceKey }
  });
  return deviceDetail(id);
}

function addGroupMember(groupId, deviceId, actor) {
  db.prepare(
    `INSERT INTO upgradeDeviceGroupMembers (groupId, deviceId, addedBy, addedAt)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(groupId, deviceId) DO NOTHING`
  ).run(Number(groupId), Number(deviceId), actor || 'system', nowIso());
}

export function listDevices(query = {}, { visibleSoftwareIds = null } = {}) {
  const where = ['1 = 1'];
  const args = [];
  const softwareId = Number(query.softwareId) || 0;
  if (softwareId) {
    where.push('softwareId = ?');
    args.push(softwareId);
  }
  if (visibleSoftwareIds) {
    const ids = [...visibleSoftwareIds];
    if (!ids.length) return { devices: [], total: 0, counts: {}, page: 1, size: 50 };
    where.push(`softwareId IN (${ids.map(() => '?').join(',')})`);
    args.push(...ids);
  }
  const status = String(query.status || 'all');
  if (status !== 'all' && DEVICE_STATUSES.includes(status)) {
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
  const groupId = Number(query.groupId) || 0;
  if (groupId) {
    where.push(
      '(groupId = ? OR id IN (SELECT deviceId FROM upgradeDeviceGroupMembers WHERE groupId = ?))'
    );
    args.push(groupId, groupId);
  }
  const keyword = String(query.q || '').trim();
  if (keyword) {
    where.push('(deviceKey LIKE ? OR name LIKE ? OR location LIKE ?)');
    args.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
  }
  const clause = `WHERE ${where.join(' AND ')}`;
  const rows = db
    .prepare(`SELECT * FROM upgradeDevices ${clause} ORDER BY createdAt DESC, id DESC`)
    .all(...args);
  const now = Date.now();
  let devices = rows.map((row) => deviceView(row, now));
  const presence = String(query.presence || '');
  if (['online', 'offline', 'stale'].includes(presence)) {
    devices = devices.filter((device) => device.presence === presence);
  }
  const counts = devices.reduce(
    (acc, device) => {
      acc.total += 1;
      acc[device.status] = (acc[device.status] || 0) + 1;
      acc[device.presence] = (acc[device.presence] || 0) + 1;
      return acc;
    },
    { total: 0, active: 0, disabled: 0, retired: 0, online: 0, offline: 0, stale: 0 }
  );
  const size = Math.max(1, Math.min(200, Number(query.size) || 50));
  const page = Math.max(1, Number(query.page) || 1);
  return {
    devices: devices.slice((page - 1) * size, page * size),
    total: devices.length,
    counts,
    page,
    size
  };
}

export function deviceDetail(id, { now = Date.now() } = {}) {
  const row = deviceRow(id);
  if (!row) throw fail(404, 'DEVICE_NOT_FOUND', '设备不存在');
  const tokens = db
    .prepare('SELECT * FROM upgradeDeviceTokens WHERE deviceId = ? ORDER BY createdAt DESC, id DESC')
    .all(row.id)
    .map(tokenView);
  const groups = db
    .prepare(
      `SELECT g.* FROM upgradeDeviceGroups g
       WHERE g.id = ? OR g.id IN (SELECT groupId FROM upgradeDeviceGroupMembers WHERE deviceId = ?)
       ORDER BY g.id`
    )
    .all(row.groupId || -1, row.id);
  const deployments = db
    .prepare(
      `SELECT d.*, r.code AS releaseCode FROM upgradeDeployments d
       JOIN upgradeReleases r ON r.id = d.releaseId
       WHERE d.deviceId = ? ORDER BY d.createdAt DESC, d.id DESC LIMIT 20`
    )
    .all(row.id)
    .map((item) => ({ ...deploymentView(item), releaseCode: item.releaseCode }));
  const events = db
    .prepare(
      `SELECT * FROM upgradeEvents WHERE entityType = 'device' AND entityId = ?
       ORDER BY createdAt DESC, id DESC LIMIT 20`
    )
    .all(row.id)
    .map((event) => ({ ...event, payload: parseJson(event.payload, {}) }));
  return {
    device: deviceView(row, now),
    tokens,
    groups: groups.map((group) => ({ id: group.id, key: group.key, name: group.name, ruleType: group.ruleType })),
    deployments,
    events
  };
}

export function updateDevice(id, body, { actor, ctx } = {}) {
  const row = deviceRow(id);
  if (!row) throw fail(404, 'DEVICE_NOT_FOUND', '设备不存在');
  const patch = [];
  const args = [];
  const set = (column, value) => {
    patch.push(`${column} = ?`);
    args.push(value);
  };
  if (body.name !== undefined) set('name', String(body.name || '').slice(0, 120));
  if (body.platform !== undefined) {
    const platform = String(body.platform);
    if (!DEVICE_PLATFORMS.includes(platform)) throw fail(400, 'PLATFORM_INVALID', '平台不合法');
    set('platform', platform);
  }
  if (body.arch !== undefined) set('arch', String(body.arch || '').slice(0, 40));
  if (body.osVersion !== undefined) set('osVersion', String(body.osVersion || '').slice(0, 120));
  if (body.channel !== undefined) {
    const channel = String(body.channel);
    if (!RELEASE_CHANNELS.includes(channel)) throw fail(400, 'CHANNEL_INVALID', '通道不合法');
    set('channel', channel);
  }
  if (body.location !== undefined) set('location', String(body.location || '').slice(0, 120));
  if (body.projectId !== undefined) set('projectId', Number(body.projectId) || null);
  if (body.departmentId !== undefined) set('departmentId', Number(body.departmentId) || null);
  if (body.groupId !== undefined) {
    const groupId = Number(body.groupId) || null;
    if (groupId && !groupRow(groupId)) throw fail(404, 'DEVICE_GROUP_NOT_FOUND', '设备组不存在');
    set('groupId', groupId);
    db.prepare('DELETE FROM upgradeDeviceGroupMembers WHERE deviceId = ?').run(row.id);
    if (groupId) addGroupMember(groupId, row.id, actor);
  }
  if (body.notes !== undefined) set('notes', String(body.notes || '').slice(0, 1000));
  let nextStatus = row.status;
  if (body.status !== undefined) {
    const status = String(body.status);
    if (!DEVICE_STATUSES.includes(status)) throw fail(400, 'VALIDATION_ERROR', '设备状态不合法');
    nextStatus = status;
    set('status', status);
  }
  if (patch.length) {
    const stamp = nowIso();
    set('updatedAt', stamp);
    db.prepare(`UPDATE upgradeDevices SET ${patch.join(', ')} WHERE id = ?`).run(...args, row.id);
  }
  let revoked = 0;
  if (nextStatus !== 'active' && row.status === 'active') {
    revoked = revokeAllTokens(row.id, actor, nextStatus === 'retired' ? '设备报废' : '设备停用');
  }
  auditWrite({
    actor: actor || 'system',
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'device_update',
    entityType: 'device',
    entityId: String(row.id),
    target: row.deviceKey,
    detail: `更新设备${nextStatus !== row.status ? `，状态 ${row.status} → ${nextStatus}` : ''}${revoked ? `，吊销 ${revoked} 个令牌` : ''}`,
    before: { status: row.status, channel: row.channel, groupId: row.groupId },
    after: { status: nextStatus, revoked },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  writeUpgradeEvent({
    entityType: 'device',
    entityId: row.id,
    type: nextStatus === 'retired' ? 'device.retired' : nextStatus === 'disabled' ? 'device.disabled' : 'device.updated',
    actor: actor || 'system',
    actorType: 'user',
    payload: { status: nextStatus, revoked }
  });
  return deviceDetail(row.id);
}

export function issueEnrollmentToken(deviceId, { actor, ctx, label } = {}) {
  assertDeviceTokensEnabled();
  const row = deviceRow(deviceId);
  if (!row) throw fail(404, 'DEVICE_NOT_FOUND', '设备不存在');
  if (row.status === 'retired') throw fail(409, 'DEVICE_RETIRED', '设备已报废，不能注册');
  const token = `pmse_${crypto.randomBytes(24).toString('base64url')}`;
  const ttlHours = configNumber('deviceEnrollmentTtlHours', 24) || 24;
  const stamp = nowIso();
  const expiresAt = new Date(Date.now() + ttlHours * 3600000).toISOString();
  db.prepare(
    `INSERT INTO upgradeDeviceTokens
      (deviceId, kind, tokenHash, tokenPrefix, label, status, expiresAt, createdBy, createdAt, updatedAt)
     VALUES (?, 'enrollment', ?, ?, ?, 'active', ?, ?, ?, ?)`
  ).run(
    row.id,
    tokenHash(token),
    token.slice(0, 8),
    String(label || '一次性注册').slice(0, 120),
    expiresAt,
    actor || 'system',
    stamp,
    stamp
  );
  auditWrite({
    actor: actor || 'system',
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'device_token_issue',
    entityType: 'device',
    entityId: String(row.id),
    target: row.deviceKey,
    detail: '签发一次性 enrollment token（24h）',
    after: { kind: 'enrollment', expiresAt },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  writeUpgradeEvent({
    entityType: 'device',
    entityId: row.id,
    type: 'device.token_issued',
    actor: actor || 'system',
    actorType: 'user',
    payload: { kind: 'enrollment', expiresAt }
  });
  return { enrollmentToken: token, tokenPrefix: token.slice(0, 8), expiresAt };
}

const ENROLL_ATTEMPTS = new Map();

function enrollRateLimited(ip) {
  const limit = configNumber('upgradeEnrollmentPerMinute', 10) || 10;
  const key = String(ip || 'unknown');
  const now = Date.now();
  const entry = ENROLL_ATTEMPTS.get(key);
  if (!entry || entry.resetAt < now) {
    ENROLL_ATTEMPTS.set(key, { count: 0, resetAt: now + MINUTE_MS });
    return false;
  }
  return entry.count >= limit;
}

function recordEnrollFailure(ip) {
  const key = String(ip || 'unknown');
  const now = Date.now();
  const entry = ENROLL_ATTEMPTS.get(key);
  if (!entry || entry.resetAt < now) {
    ENROLL_ATTEMPTS.set(key, { count: 1, resetAt: now + MINUTE_MS });
    return;
  }
  entry.count += 1;
}

function clearEnrollFailures(ip) {
  ENROLL_ATTEMPTS.delete(String(ip || 'unknown'));
}

export function enrollDevice(body, { ip } = {}) {
  assertUpgradeServiceEnabled();
  assertDeviceTokensEnabled();
  if (enrollRateLimited(ip)) throw fail(429, 'DEVICE_RATE_LIMITED', '注册尝试过于频繁，请稍后再试');
  const raw = String(body.enrollmentToken || '').trim();
  if (!/^pmse_/.test(raw)) throw fail(409, 'ENROLLMENT_INVALID', 'enrollment token 无效');
  const tokenRow = db
    .prepare("SELECT * FROM upgradeDeviceTokens WHERE tokenHash = ? AND kind = 'enrollment'")
    .get(tokenHash(raw));
  if (!tokenRow) {
    recordEnrollFailure(ip);
    throw fail(409, 'ENROLLMENT_INVALID', 'enrollment token 无效');
  }
  if (tokenRow.status === 'used') throw fail(409, 'ENROLLMENT_USED', 'enrollment token 已使用');
  if (tokenRow.status !== 'active') throw fail(409, 'ENROLLMENT_INVALID', 'enrollment token 已失效');
  if (tokenRow.expiresAt && new Date(tokenRow.expiresAt).getTime() < Date.now()) {
    db.prepare("UPDATE upgradeDeviceTokens SET status = 'expired', updatedAt = ? WHERE id = ?").run(
      nowIso(),
      tokenRow.id
    );
    recordEnrollFailure(ip);
    throw fail(409, 'ENROLLMENT_INVALID', 'enrollment token 已过期');
  }
  const device = deviceRow(tokenRow.deviceId);
  if (!device) throw fail(404, 'DEVICE_NOT_FOUND', '设备不存在');
  if (device.status === 'retired') throw fail(409, 'DEVICE_RETIRED', '设备已报废');
  if (String(body.deviceKey || '') !== device.deviceKey) {
    recordEnrollFailure(ip);
    throw fail(409, 'ENROLLMENT_INVALID', 'deviceKey 与预注册不一致');
  }
  if (body.platform && String(body.platform) !== device.platform) {
    recordEnrollFailure(ip);
    throw fail(409, 'ENROLLMENT_INVALID', 'platform 与预注册不一致');
  }
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    const used = db
      .prepare(
        "UPDATE upgradeDeviceTokens SET status = 'used', lastUsedAt = ?, updatedAt = ? WHERE id = ? AND status = 'active'"
      )
      .run(stamp, stamp, tokenRow.id);
    if (!used.changes) throw fail(409, 'ENROLLMENT_USED', 'enrollment token 已使用');
    db.prepare(
      `UPDATE upgradeDevices SET arch = COALESCE(NULLIF(?, ''), arch), osVersion = COALESCE(NULLIF(?, ''), osVersion),
         enrolledAt = COALESCE(enrolledAt, ?), enrolledBy = COALESCE(NULLIF(enrolledBy, ''), 'device'),
         lastSeenAt = ?, updatedAt = ? WHERE id = ?`
    ).run(
      String(body.arch || '').slice(0, 40),
      String(body.osVersion || '').slice(0, 120),
      stamp,
      stamp,
      stamp,
      device.id
    );
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原错误 */
    }
    throw error;
  }
  clearEnrollFailures(ip);
  const issued = issueAccessToken(device.id, { actor: 'device', label: 'enroll 签发' });
  auditWrite({
    actor: 'device',
    actorType: 'system',
    action: 'device_token_issue',
    entityType: 'device',
    entityId: String(device.id),
    target: device.deviceKey,
    detail: 'enroll 成功，签发 access token',
    after: { kind: 'access', expiresAt: issued.expiresAt },
    ip: ip || ''
  });
  writeUpgradeEvent({
    entityType: 'device',
    entityId: device.id,
    type: 'device.enrolled',
    actor: 'device',
    actorType: 'device',
    payload: { deviceKey: device.deviceKey, channel: device.channel }
  });
  const fresh = deviceRow(device.id);
  return {
    deviceId: fresh.id,
    deviceToken: issued.token,
    expiresAt: issued.expiresAt,
    channel: fresh.channel,
    currentVersion: fresh.currentVersion || '',
    platform: fresh.platform
  };
}

function issueAccessToken(deviceId, { actor, label } = {}) {
  const row = deviceRow(deviceId);
  if (!row) throw fail(404, 'DEVICE_NOT_FOUND', '设备不存在');
  const ttlDays = configNumber('deviceAccessTokenTtlDays', 365) || 365;
  const token = `pmsd_${row.id}_${crypto.randomBytes(24).toString('base64url')}`;
  const stamp = nowIso();
  const expiresAt = new Date(Date.now() + ttlDays * DAY_MS).toISOString();
  const result = db
    .prepare(
      `INSERT INTO upgradeDeviceTokens
        (deviceId, kind, tokenHash, tokenPrefix, label, status, expiresAt, createdBy, createdAt, updatedAt)
       VALUES (?, 'access', ?, ?, ?, 'active', ?, ?, ?, ?)`
    )
    .run(row.id, tokenHash(token), token.slice(0, 8), String(label || '').slice(0, 120), expiresAt, actor || 'system', stamp, stamp);
  // 每设备最多 2 个 active access token，超出按创建时间吊销最旧
  const active = db
    .prepare(
      "SELECT id FROM upgradeDeviceTokens WHERE deviceId = ? AND kind = 'access' AND status = 'active' ORDER BY createdAt DESC, id DESC"
    )
    .all(row.id);
  for (const extra of active.slice(2)) {
    db.prepare(
      "UPDATE upgradeDeviceTokens SET status = 'revoked', revokedAt = ?, revokedBy = 'system', updatedAt = ? WHERE id = ?"
    ).run(stamp, stamp, extra.id);
  }
  return { token, id: Number(result.lastInsertRowid), expiresAt };
}

export function rotateDeviceToken(device, body = {}) {
  assertUpgradeServiceEnabled();
  assertDeviceTokensEnabled();
  const immediate = body.immediate === true || String(body.immediate) === '1';
  const stamp = nowIso();
  if (immediate) {
    db.prepare(
      `UPDATE upgradeDeviceTokens SET status = 'revoked', revokedAt = ?, revokedBy = 'device', updatedAt = ?
       WHERE deviceId = ? AND kind = 'access' AND status = 'active'`
    ).run(stamp, stamp, device.id);
  } else {
    const graceHours = configNumber('deviceTokenGraceHours', 24) || 24;
    const graceUntil = new Date(Date.now() + graceHours * 3600000).toISOString();
    const rows = db
      .prepare(
        "SELECT id, expiresAt FROM upgradeDeviceTokens WHERE deviceId = ? AND kind = 'access' AND status = 'active'"
      )
      .all(device.id);
    for (const row of rows) {
      const next = row.expiresAt && row.expiresAt < graceUntil ? row.expiresAt : graceUntil;
      db.prepare('UPDATE upgradeDeviceTokens SET expiresAt = ?, updatedAt = ? WHERE id = ?').run(next, stamp, row.id);
    }
  }
  const issued = issueAccessToken(device.id, { actor: 'device', label: immediate ? 'rotate 立即吊销旧令牌' : 'rotate 宽限 24h' });
  auditWrite({
    actor: 'device',
    actorType: 'system',
    action: 'device_token_issue',
    entityType: 'device',
    entityId: String(device.id),
    target: device.deviceKey,
    detail: immediate ? '轮换令牌并立即吊销旧令牌' : '轮换令牌，旧令牌 24h 后失效',
    after: { immediate, expiresAt: issued.expiresAt }
  });
  writeUpgradeEvent({
    entityType: 'device',
    entityId: device.id,
    type: 'device.token_rotated',
    actor: 'device',
    actorType: 'device',
    payload: { immediate }
  });
  return { deviceToken: issued.token, expiresAt: issued.expiresAt, immediate };
}

function revokeAllTokens(deviceId, actor, reason) {
  const stamp = nowIso();
  const result = db
    .prepare(
      `UPDATE upgradeDeviceTokens SET status = 'revoked', revokedAt = ?, revokedBy = ?, updatedAt = ?
       WHERE deviceId = ? AND status = 'active'`
    )
    .run(stamp, actor || 'system', stamp, Number(deviceId));
  if (result.changes) {
    writeUpgradeEvent({
      entityType: 'device',
      entityId: Number(deviceId),
      type: 'device.token_revoked',
      actor: actor || 'system',
      actorType: 'user',
      payload: { count: result.changes, reason }
    });
  }
  return Number(result.changes || 0);
}

export function revokeDeviceTokens(deviceId, body = {}, { actor, ctx } = {}) {
  const row = deviceRow(deviceId);
  if (!row) throw fail(404, 'DEVICE_NOT_FOUND', '设备不存在');
  const stamp = nowIso();
  let changes = 0;
  if (Number(body.tokenId)) {
    const result = db
      .prepare(
        `UPDATE upgradeDeviceTokens SET status = 'revoked', revokedAt = ?, revokedBy = ?, updatedAt = ?
         WHERE id = ? AND deviceId = ? AND status = 'active'`
      )
      .run(stamp, actor || 'system', stamp, Number(body.tokenId), row.id);
    changes = Number(result.changes || 0);
  } else {
    const kind = ['access', 'enrollment'].includes(String(body.kind)) ? String(body.kind) : '';
    const result = kind
      ? db
          .prepare(
            `UPDATE upgradeDeviceTokens SET status = 'revoked', revokedAt = ?, revokedBy = ?, updatedAt = ?
             WHERE deviceId = ? AND kind = ? AND status = 'active'`
          )
          .run(stamp, actor || 'system', stamp, row.id, kind)
      : db
          .prepare(
            `UPDATE upgradeDeviceTokens SET status = 'revoked', revokedAt = ?, revokedBy = ?, updatedAt = ?
             WHERE deviceId = ? AND status = 'active'`
          )
          .run(stamp, actor || 'system', stamp, row.id);
    changes = Number(result.changes || 0);
  }
  auditWrite({
    actor: actor || 'system',
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'device_token_revoke',
    entityType: 'device',
    entityId: String(row.id),
    target: row.deviceKey,
    detail: `吊销 ${changes} 个设备令牌`,
    after: { changes, reason: body.reason || '' },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  writeUpgradeEvent({
    entityType: 'device',
    entityId: row.id,
    type: 'device.token_revoked',
    actor: actor || 'system',
    actorType: 'user',
    payload: { changes, reason: body.reason || '' }
  });
  const software = softwareOf(row.softwareId);
  if (software?.owner) {
    notify({
      kind: 'upgrade_token_revoked',
      title: `设备令牌已吊销：${row.deviceKey}`,
      body: `共吊销 ${changes} 个令牌，原因：${body.reason || '管理员操作'}`,
      recipient: software.owner,
      sender: actor || 'system',
      link: '/software'
    });
  }
  return { deviceId: row.id, revoked: changes };
}

/* ------------------------------ 设备鉴权 ------------------------------ */

export function deviceAuth(req, res, next) {
  try {
    if (!p5Flag('upgrade')) throw fail(404, 'UPGRADE_DISABLED', '升级服务已关闭');
    const header = String(req.get('authorization') || '');
    const token = header.replace(/^bearer\s+/i, '').trim();
    if (!/^pmsd_/.test(token)) throw fail(401, 'DEVICE_TOKEN_INVALID', '设备令牌无效');
    const row = db
      .prepare(
        `SELECT t.*, d.softwareId, d.deviceKey, d.name, d.platform, d.arch, d.channel, d.status AS deviceStatus,
                d.currentVersion, d.currentArtifactId, d.lastSeenAt, d.groupId, d.location, d.projectId, d.departmentId,
                d.createdAt AS deviceCreatedAt, d.enrolledAt
         FROM upgradeDeviceTokens t JOIN upgradeDevices d ON d.id = t.deviceId
         WHERE t.tokenHash = ? AND t.kind = 'access'`
      )
      .get(tokenHash(token));
    if (!row) throw fail(401, 'DEVICE_TOKEN_INVALID', '设备令牌无效');
    if (row.status === 'revoked') throw fail(401, 'DEVICE_TOKEN_REVOKED', '设备令牌已吊销');
    if (row.status !== 'active') throw fail(401, 'DEVICE_TOKEN_EXPIRED', '设备令牌已失效');
    if (row.expiresAt && new Date(row.expiresAt).getTime() < Date.now()) {
      db.prepare("UPDATE upgradeDeviceTokens SET status = 'expired', updatedAt = ? WHERE id = ?").run(nowIso(), row.id);
      throw fail(401, 'DEVICE_TOKEN_EXPIRED', '设备令牌已过期');
    }
    if (row.deviceStatus !== 'active') throw fail(401, 'DEVICE_TOKEN_REVOKED', '设备已停用或报废');
    const lastUsed = row.lastUsedAt ? new Date(row.lastUsedAt).getTime() : 0;
    if (Date.now() - lastUsed > MINUTE_MS) {
      db.prepare('UPDATE upgradeDeviceTokens SET lastUsedAt = ? WHERE id = ?').run(nowIso(), row.id);
    }
    req.device = {
      id: row.deviceId,
      tokenId: row.id,
      softwareId: row.softwareId,
      deviceKey: row.deviceKey,
      name: row.name,
      platform: row.platform,
      arch: row.arch,
      channel: row.channel,
      status: row.deviceStatus,
      currentVersion: row.currentVersion,
      currentArtifactId: row.currentArtifactId,
      lastSeenAt: row.lastSeenAt,
      enrolledAt: row.enrolledAt,
      createdAt: row.deviceCreatedAt,
      groupId: row.groupId,
      location: row.location,
      projectId: row.projectId,
      departmentId: row.departmentId
    };
    next();
  } catch (error) {
    next(error);
  }
}

/* ------------------------------ 设备组 ------------------------------ */

function groupMemberCount(group, now = Date.now()) {
  if (group.ruleType !== 'manual') {
    const devices = db
      .prepare("SELECT * FROM upgradeDevices WHERE status = 'active'")
      .all()
      .filter((device) => groupMatchesDevice(group, device, now));
    return devices.length;
  }
  return Number(
    db
      .prepare(
        `SELECT COUNT(DISTINCT d.id) AS count FROM upgradeDevices d
         LEFT JOIN upgradeDeviceGroupMembers m ON m.deviceId = d.id AND m.groupId = ?
         WHERE d.groupId = ? OR m.groupId IS NOT NULL`
      )
      .get(group.id, group.id).count || 0
  );
}

function groupView(group, now = Date.now()) {
  return {
    id: group.id,
    key: group.key,
    name: group.name,
    description: group.description,
    ruleType: group.ruleType,
    rule: parseJson(group.ruleJson, {}),
    memberCount: groupMemberCount(group, now),
    createdBy: group.createdBy,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt
  };
}

function groupMatchesDevice(group, device, now = Date.now()) {
  if (group.ruleType === 'manual') {
    if (Number(device.groupId) === Number(group.id)) return true;
    return Boolean(
      db
        .prepare('SELECT 1 AS hit FROM upgradeDeviceGroupMembers WHERE groupId = ? AND deviceId = ?')
        .get(group.id, device.id)
    );
  }
  const rule = parseJson(group.ruleJson, {});
  if (rule.platform && rule.platform !== device.platform) return false;
  if (rule.location && rule.location !== device.location) return false;
  if (rule.projectId && Number(rule.projectId) !== Number(device.projectId)) return false;
  if (rule.departmentId && Number(rule.departmentId) !== Number(device.departmentId)) return false;
  return true;
}

export function listDeviceGroups(query = {}) {
  const keyword = String(query.q || '').trim();
  const rows = db
    .prepare(
      keyword
        ? 'SELECT * FROM upgradeDeviceGroups WHERE key LIKE ? OR name LIKE ? ORDER BY id'
        : 'SELECT * FROM upgradeDeviceGroups ORDER BY id'
    )
    .all(...(keyword ? [`%${keyword}%`, `%${keyword}%`] : []));
  return { groups: rows.map((row) => groupView(row)) };
}

export function createDeviceGroup(body, { actor, ctx } = {}) {
  const key = String(body.key || '').trim();
  if (!/^[A-Za-z0-9._-]{2,60}$/.test(key)) {
    throw fail(400, 'VALIDATION_ERROR', '设备组 key 只能包含字母、数字、点、下划线与短横线（2–60 位）');
  }
  const ruleType = body.ruleType === 'rule' ? 'rule' : 'manual';
  const ruleJson = JSON.stringify(body.rule && typeof body.rule === 'object' ? body.rule : {});
  const stamp = nowIso();
  let id;
  try {
    id = Number(
      db
        .prepare(
          `INSERT INTO upgradeDeviceGroups
            (key, name, description, ruleType, ruleJson, createdBy, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          key,
          String(body.name || key).slice(0, 120),
          String(body.description || '').slice(0, 500),
          ruleType,
          ruleJson,
          actor || 'system',
          stamp,
          stamp
        ).lastInsertRowid
    );
  } catch (error) {
    if (String(error?.message || '').includes('UNIQUE')) {
      throw fail(409, 'DEVICE_GROUP_DUPLICATE', `设备组 ${key} 已存在`);
    }
    throw error;
  }
  auditWrite({
    actor: actor || 'system',
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'device_group_create',
    entityType: 'device_group',
    entityId: String(id),
    target: key,
    detail: `创建设备组 ${key}（${ruleType}）`,
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  return { group: groupView(groupRow(id)) };
}

export function updateDeviceGroup(id, body, { actor, ctx } = {}) {
  const group = groupRow(id);
  if (!group) throw fail(404, 'DEVICE_GROUP_NOT_FOUND', '设备组不存在');
  const patch = [];
  const args = [];
  if (body.name !== undefined) {
    patch.push('name = ?');
    args.push(String(body.name || '').slice(0, 120));
  }
  if (body.description !== undefined) {
    patch.push('description = ?');
    args.push(String(body.description || '').slice(0, 500));
  }
  if (body.ruleType !== undefined) {
    const ruleType = body.ruleType === 'rule' ? 'rule' : 'manual';
    patch.push('ruleType = ?');
    args.push(ruleType);
  }
  if (body.rule !== undefined) {
    patch.push('ruleJson = ?');
    args.push(JSON.stringify(body.rule && typeof body.rule === 'object' ? body.rule : {}));
  }
  if (patch.length) {
    patch.push('updatedAt = ?');
    args.push(nowIso(), group.id);
    db.prepare(`UPDATE upgradeDeviceGroups SET ${patch.join(', ')} WHERE id = ?`).run(...args);
  }
  auditWrite({
    actor: actor || 'system',
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'device_group_update',
    entityType: 'device_group',
    entityId: String(group.id),
    target: group.key,
    detail: `更新设备组 ${group.key}`,
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  return { group: groupView(groupRow(group.id)) };
}

/* ------------------------------ 灰度资格与版本 ------------------------------ */

/** 稳定分桶：sha256(deviceKey:releaseId) % 100 */
export function deviceBucket(deviceKey, releaseId) {
  const digest = BigInt(`0x${sha256(`${deviceKey}:${Number(releaseId)}`)}`);
  return Number(digest % 100n);
}

/** 数值版本比较；非数字段回退字符串比较，允许 3.2.0 与 3.2 视为相等 */
export function compareVersion(left, right) {
  const a = String(left || '').split(/[.+-]/).filter(Boolean);
  const b = String(right || '').split(/[.+-]/).filter(Boolean);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const x = a[index] ?? '0';
    const y = b[index] ?? '0';
    const nx = Number(x);
    const ny = Number(y);
    if (Number.isFinite(nx) && Number.isFinite(ny)) {
      if (nx !== ny) return nx < ny ? -1 : 1;
      continue;
    }
    if (String(x) !== String(y)) return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

export function evaluateRollout(device, release, groups = null) {
  const config = parseJson(release.rolloutConfig, {});
  const bucket = deviceBucket(device.deviceKey, release.id);
  if (device.status !== 'active') return { eligible: false, bucket, reason: 'DEVICE_NOT_ACTIVE' };
  if (String(device.platform) !== String(release.platform)) {
    return { eligible: false, bucket, reason: 'PLATFORM_MISMATCH' };
  }
  if (String(device.channel) !== String(release.channel)) {
    return { eligible: false, bucket, reason: 'CHANNEL_MISMATCH' };
  }
  const exclude = Array.isArray(config.excludeDeviceIds) ? config.excludeDeviceIds.map(Number) : [];
  if (exclude.includes(Number(device.id))) return { eligible: false, bucket, reason: 'EXCLUDED' };
  const platforms = Array.isArray(config.platforms) ? config.platforms : [];
  if (platforms.length && !platforms.includes(String(device.platform))) {
    return { eligible: false, bucket, reason: 'PLATFORM_FILTERED' };
  }
  if (release.strategy === 'percentage') {
    const percent = Number(release.rolloutPercent || 0);
    return { eligible: bucket < percent, bucket, reason: bucket < percent ? '' : 'OUTSIDE_PERCENT' };
  }
  if (release.strategy === 'allowlist') {
    const allow = Array.isArray(config.deviceIds) ? config.deviceIds.map(Number) : [];
    return { eligible: allow.includes(Number(device.id)), bucket, reason: allow.includes(Number(device.id)) ? '' : 'NOT_IN_ALLOWLIST' };
  }
  if (release.strategy === 'device_group') {
    const ids = Array.isArray(config.groupIds) ? config.groupIds.map(Number) : [];
    if (!ids.length) return { eligible: false, bucket, reason: 'NO_GROUP' };
    const rows = groups || ids.map((id) => groupRow(id)).filter(Boolean);
    const hit = rows.some((group) => Number(group.id) === Number(device.groupId) || groupMatchesDevice(group, device));
    return { eligible: hit, bucket, reason: hit ? '' : 'NOT_IN_GROUP' };
  }
  return { eligible: false, bucket, reason: 'STRATEGY_INVALID' };
}

function activePointer(device) {
  return (
    db
      .prepare(
        `SELECT * FROM upgradeChannelVersions
         WHERE softwareId = ? AND channel = ? AND platform = ? AND status = 'active' LIMIT 1`
      )
      .get(Number(device.softwareId), device.channel, device.platform) || null
  );
}

function artifactRow(id) {
  return db.prepare('SELECT * FROM softwareArtifacts WHERE id = ?').get(Number(id));
}

function versionVersion(versionId) {
  return db.prepare('SELECT version FROM softwareVersions WHERE id = ?').get(Number(versionId))?.version || '';
}

function touchDevice(deviceId, extra = {}) {
  const stamp = nowIso();
  const sets = ['lastSeenAt = ?', 'updatedAt = ?'];
  const args = [stamp, stamp];
  for (const [column, value] of Object.entries(extra)) {
    sets.push(`${column} = ?`);
    args.push(value);
  }
  db.prepare(`UPDATE upgradeDevices SET ${sets.join(', ')} WHERE id = ?`).run(...args, Number(deviceId));
  return stamp;
}

function deploymentOfAttempt(releaseId, deviceId, attempt) {
  return db
    .prepare('SELECT * FROM upgradeDeployments WHERE releaseId = ? AND deviceId = ? AND attempt = ?')
    .get(Number(releaseId), Number(deviceId), Number(attempt));
}

function openDeploymentOf(deviceId, deploymentId) {
  if (deploymentId) {
    return db
      .prepare('SELECT * FROM upgradeDeployments WHERE id = ? AND deviceId = ?')
      .get(Number(deploymentId), Number(deviceId));
  }
  return (
    db
      .prepare(
        `SELECT * FROM upgradeDeployments
         WHERE deviceId = ? AND status IN ('offered', 'downloading', 'installing')
         ORDER BY createdAt DESC, id DESC LIMIT 1`
      )
      .get(Number(deviceId)) || null
  );
}

/* ------------------------------ check ------------------------------ */

export function checkForDevice(device, { softwareId } = {}) {
  assertUpgradeServiceEnabled();
  if (softwareId && Number(softwareId) !== Number(device.softwareId)) {
    throw fail(400, 'PLATFORM_INVALID', 'softwareId 与设备绑定软件不一致');
  }
  const pointer = activePointer(device);
  const noUpdate = (reason = 'NO_UPDATE') => {
    touchDevice(device.id);
    return {
      updateAvailable: false,
      currentVersion: device.currentVersion || '',
      channel: device.channel,
      reason
    };
  };
  if (!pointer) return noUpdate('NO_ACTIVE_RELEASE');
  const release = releaseRow(pointer.releaseId);
  // P5c：completed 指针继续服务离线设备补发；paused/rolled_back 不再下发
  if (!release || !['deploying', 'completed'].includes(release.status)) return noUpdate('RELEASE_NOT_DEPLOYING');
  if (!p5Flag('release')) return noUpdate('RELEASE_DISABLED');
  const backfill = release.status === 'completed';
  const artifact = artifactRow(release.artifactId);
  if (!artifact || artifact.status !== 'ready' || artifact.deletedAt) return noUpdate('ARTIFACT_NOT_READY');
  const eligibility = evaluateRollout(device, release);
  if (!eligibility.eligible) return noUpdate(eligibility.reason || 'NOT_ELIGIBLE');
  const targetVersion = versionVersion(release.versionId) || '';
  if (compareVersion(device.currentVersion, targetVersion) === 0) return noUpdate('ALREADY_CURRENT');
  if (compareVersion(device.currentVersion, targetVersion) > 0 && !Number(release.allowDowngrade)) {
    return noUpdate('DEVICE_AHEAD');
  }
  if (release.minVersion && compareVersion(device.currentVersion, release.minVersion) < 0) {
    return noUpdate('MIN_VERSION');
  }
  // 同一设备同一发布重复 check 复用未完成 deployment
  const open = db
    .prepare(
      `SELECT * FROM upgradeDeployments
       WHERE releaseId = ? AND deviceId = ? AND status IN ('offered', 'downloading', 'installing')
       ORDER BY attempt DESC LIMIT 1`
    )
    .get(release.id, device.id);
  let deployment = open;
  if (!deployment) {
    const succeeded = db
      .prepare(
        `SELECT * FROM upgradeDeployments WHERE releaseId = ? AND deviceId = ? AND status = 'succeeded'
         ORDER BY attempt DESC LIMIT 1`
      )
      .get(release.id, device.id);
    if (succeeded && compareVersion(succeeded.toVersion, targetVersion) === 0) {
      return noUpdate('ALREADY_INSTALLED');
    }
    const maxAttempt = Number(
      db
        .prepare('SELECT COALESCE(MAX(attempt), 0) AS attempt FROM upgradeDeployments WHERE releaseId = ? AND deviceId = ?')
        .get(release.id, device.id).attempt || 0
    );
    const stamp = nowIso();
    const id = Number(
      db
        .prepare(
          `INSERT INTO upgradeDeployments
            (releaseId, deviceId, attempt, fromVersion, toVersion, artifactId, bucket, status, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'offered', ?, ?)`
        )
        .run(
          release.id,
          device.id,
          maxAttempt + 1,
          device.currentVersion || '',
          targetVersion,
          artifact.id,
          eligibility.bucket,
          stamp,
          stamp
        ).lastInsertRowid
    );
    deployment = db.prepare('SELECT * FROM upgradeDeployments WHERE id = ?').get(id);
    writeUpgradeEvent({
      entityType: 'deployment',
      entityId: id,
      type: 'deployment.offered',
      actor: device.deviceKey,
      actorType: 'device',
      payload: { releaseId: release.id, deviceId: device.id, bucket: eligibility.bucket, backfill }
    });
  }
  touchDevice(device.id);
  const expiresAt = new Date(Date.now() + 7 * DAY_MS).toISOString();
  return {
    updateAvailable: true,
    releaseId: release.id,
    deploymentId: deployment.id,
    channel: release.channel,
    version: targetVersion,
    artifactId: artifact.id,
    fileName: artifact.fileName,
    sizeBytes: artifact.sizeBytes,
    sha256: artifact.sha256,
    signature: artifact.signature || '',
    signatureAlgo: artifact.signatureAlgo || 'none',
    mandatory: Number(release.mandatory) === 1,
    minVersion: release.minVersion || '',
    releaseNotes: release.releaseNotes || '',
    downloadUrl: `/api/upgrade/download/${artifact.id}`,
    expiresAt,
    bucket: eligibility.bucket,
    backfill,
    allowDowngrade: Number(release.allowDowngrade) === 1
  };
}

/* ------------------------------ 下载 ------------------------------ */

export function parseRangeHeader(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!match) return { invalid: true };
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return { invalid: true };
  let start;
  let end;
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, Number(size) - suffix);
    end = Number(size) - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? Number(size) - 1 : Number(rawEnd);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
    return { invalid: true };
  }
  if (end >= size) end = Number(size) - 1;
  return { start, end, length: end - start + 1 };
}

const ACTIVE_DOWNLOADS = new Map();

function downloadDeployment(device, artifactId) {
  return (
    db
      .prepare(
        `SELECT d.*, r.status AS releaseStatus, r.channel AS releaseChannel, r.strategy, r.rolloutConfig,
                r.rolloutPercent, r.platform AS releasePlatform, r.softwareId AS releaseSoftwareId
         FROM upgradeDeployments d
         JOIN upgradeReleases r ON r.id = d.releaseId
         WHERE d.deviceId = ? AND d.artifactId = ?
           AND d.status IN ('offered', 'downloading', 'installing')
         ORDER BY d.id DESC LIMIT 1`
      )
      .get(Number(device.id), Number(artifactId)) || null
  );
}

function allowlistPreDownload(device, artifactId) {
  const pointer = activePointer(device);
  if (!pointer || Number(pointer.artifactId) !== Number(artifactId)) return null;
  const release = releaseRow(pointer.releaseId);
  if (!release || release.status !== 'deploying') return null;
  if (release.strategy !== 'allowlist') return null;
  return evaluateRollout(device, release).eligible ? release : null;
}

export function sendDeviceDownload(req, res, device, artifactId) {
  assertUpgradeServiceEnabled();
  if (!p5Flag('artifact')) throw fail(404, 'ARTIFACT_DISABLED', '制品功能已关闭');
  const artifact = artifactRow(artifactId);
  if (!artifact || artifact.status === 'deleted') throw fail(404, 'ARTIFACT_NOT_FOUND', '制品不存在或已删除');
  if (artifact.status !== 'ready') throw fail(409, 'ARTIFACT_NOT_READY', '制品未就绪');
  const deployment = downloadDeployment(device, artifactId);
  let release = deployment ? releaseRow(deployment.releaseId) : null;
  if (!deployment) {
    release = allowlistPreDownload(device, artifactId);
    if (!release) throw fail(403, 'UPGRADE_FORBIDDEN', '设备没有可用的升级部署');
  }
  if (!release || Number(release.artifactId) !== Number(artifact.id)) {
    throw fail(403, 'UPGRADE_FORBIDDEN', '制品不属于当前发布');
  }
  if (release.status === 'paused' && Number(p5Config('upgradePauseBlocksDownload', '0')) === 1) {
    throw fail(409, 'RELEASE_PAUSED', '发布已暂停，下载被阻断');
  }
  const absolutePath = resolveArtifactSource(artifact.storedPath);
  if (!fs.existsSync(absolutePath)) {
    throw fail(409, 'ARTIFACT_INTEGRITY_FAILED', '制品文件缺失，请从 NAS 恢复');
  }
  const size = fs.statSync(absolutePath).size;
  const range = p5Flag('range') ? parseRangeHeader(req.headers.range, size) : null;
  if (range?.invalid) {
    res.setHeader('Content-Range', `bytes */${size}`);
    throw fail(416, 'DOWNLOAD_RANGE_INVALID', 'Range 超出文件范围');
  }
  const limit = configNumber('upgradeDownloadConcurrencyLimit', 2) || 2;
  const current = ACTIVE_DOWNLOADS.get(device.id) || 0;
  if (current >= limit) throw fail(429, 'DOWNLOAD_RATE_LIMITED', '设备并发下载数已达上限');
  ACTIVE_DOWNLOADS.set(device.id, current + 1);
  res.on('close', () => {
    const left = (ACTIVE_DOWNLOADS.get(device.id) || 1) - 1;
    if (left <= 0) ACTIVE_DOWNLOADS.delete(device.id);
    else ACTIVE_DOWNLOADS.set(device.id, left);
  });
  if (deployment && deployment.status === 'offered') {
    const stamp = nowIso();
    db.prepare(
      "UPDATE upgradeDeployments SET status = 'downloading', downloadedAt = ?, startedAt = COALESCE(startedAt, ?), updatedAt = ? WHERE id = ? AND status = 'offered'"
    ).run(stamp, stamp, stamp, deployment.id);
    writeUpgradeEvent({
      entityType: 'deployment',
      entityId: deployment.id,
      type: 'deployment.downloaded',
      actor: device.deviceKey,
      actorType: 'device',
      payload: { releaseId: deployment.releaseId, artifactId: artifact.id, range: Boolean(range) }
    });
  }
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  res.status(range ? 206 : 200);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(range ? range.length : size));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('ETag', `"${artifact.sha256}"`);
  res.setHeader('X-Checksum-Sha256', artifact.sha256);
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(artifact.fileName)}"`);
  res.setHeader('Cache-Control', 'no-store');
  if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  const readStream = fs.createReadStream(absolutePath, { start, end });
  const rate = configNumber('upgradeDownloadRateBytesPerSec', 0);
  const streams = [readStream];
  if (rate > 0) {
    streams.push(
      new Transform({
        transform(chunk, encoding, callback) {
          const delay = Math.min(1000, (chunk.length / rate) * 1000);
          setTimeout(() => callback(null, chunk), delay);
        }
      })
    );
  }
  streams.push(res);
  pipeline(...streams, (error) => {
    if (error && !res.destroyed) res.destroy(error);
  });
}

/* ------------------------------ 心跳与结果 ------------------------------ */

export function heartbeatDevice(device, body = {}) {
  assertUpgradeServiceEnabled();
  const stamp = nowIso();
  const previousLastSeen = device.lastSeenAt;
  const offlineMinutes = configNumber('deviceOfflineMinutes', 15);
  const wasOffline =
    !previousLastSeen || Date.now() - new Date(previousLastSeen).getTime() > offlineMinutes * MINUTE_MS;
  const extra = {};
  if (body.currentVersion !== undefined) extra.currentVersion = String(body.currentVersion || '').slice(0, 40);
  if (body.osVersion !== undefined) extra.osVersion = String(body.osVersion || '').slice(0, 120);
  if (body.arch !== undefined) extra.arch = String(body.arch || '').slice(0, 40);
  touchDevice(device.id, extra);
  if (wasOffline) {
    writeUpgradeEvent({
      entityType: 'device',
      entityId: device.id,
      type: 'device.online',
      actor: device.deviceKey,
      actorType: 'device',
      payload: { previousLastSeen: previousLastSeen || null }
    });
  }
  let deployment = openDeploymentOf(device.id, body.deploymentId);
  if (deployment) {
    const stage = String(body.stage || '');
    if (stage === 'installing' && ['offered', 'downloading', 'installing'].includes(deployment.status)) {
      db.prepare(
        "UPDATE upgradeDeployments SET status = 'installing', startedAt = COALESCE(startedAt, ?), updatedAt = ? WHERE id = ?"
      ).run(stamp, stamp, deployment.id);
      deployment = db.prepare('SELECT * FROM upgradeDeployments WHERE id = ?').get(deployment.id);
    } else if (stage === 'downloading' && deployment.status === 'offered') {
      db.prepare("UPDATE upgradeDeployments SET status = 'downloading', downloadedAt = ?, updatedAt = ? WHERE id = ?").run(
        stamp,
        stamp,
        deployment.id
      );
      deployment = db.prepare('SELECT * FROM upgradeDeployments WHERE id = ?').get(deployment.id);
    }
    if (extra.currentVersion && compareVersion(extra.currentVersion, deployment.toVersion) === 0) {
      deployment = completeDeploymentSuccess(deployment, 'heartbeat');
    }
  }
  return {
    ok: true,
    device: deviceView(deviceRow(device.id)),
    deployment: deploymentView(deployment),
    online: wasOffline
  };
}

function completeDeploymentSuccess(deployment, source) {
  if (deployment.status === 'succeeded') return deployment;
  const stamp = nowIso();
  db.prepare(
    `UPDATE upgradeDeployments SET status = 'succeeded', errorCode = '', errorMessage = '', finishedAt = ?,
       downloadedAt = COALESCE(downloadedAt, ?), updatedAt = ? WHERE id = ?`
  ).run(stamp, stamp, stamp, deployment.id);
  db.prepare(
    'UPDATE upgradeDevices SET currentVersion = ?, currentArtifactId = ?, lastSeenAt = ?, updatedAt = ? WHERE id = ?'
  ).run(deployment.toVersion, deployment.artifactId, stamp, stamp, deployment.deviceId);
  writeUpgradeEvent({
    entityType: 'deployment',
    entityId: deployment.id,
    type: 'deployment.succeeded',
    actor: source === 'heartbeat' ? 'heartbeat' : 'device',
    actorType: 'device',
    payload: { releaseId: deployment.releaseId, toVersion: deployment.toVersion, source }
  });
  maybeCompleteRelease(deployment.releaseId);
  return db.prepare('SELECT * FROM upgradeDeployments WHERE id = ?').get(deployment.id);
}

export function reportDeploymentResult(device, deploymentId, body = {}) {
  assertUpgradeServiceEnabled();
  const result = String(body.result || '');
  if (!['success', 'failed', 'rolled_back'].includes(result)) {
    throw fail(400, 'VALIDATION_ERROR', 'result 必须是 success / failed / rolled_back');
  }
  const deployment = db
    .prepare('SELECT * FROM upgradeDeployments WHERE id = ? AND deviceId = ?')
    .get(Number(deploymentId), Number(device.id));
  if (!deployment) throw fail(404, 'DEPLOYMENT_NOT_FOUND', '部署记录不存在');
  if (DEPLOYMENT_TERMINAL.includes(deployment.status)) {
    return {
      ok: true,
      idempotent: true,
      deployment: deploymentView(deployment),
      release: deployment.releaseId ? { status: releaseRow(deployment.releaseId)?.status || '' } : null
    };
  }
  const stamp = nowIso();
  if (result === 'success') {
    // P5c：成功必须上报与 toVersion 一致的 currentVersion，避免设备实际未升级却计入覆盖
    const reported = String(body.currentVersion || '').trim();
    if (!reported) {
      throw fail(400, 'VALIDATION_ERROR', 'result=success 必须上报 currentVersion');
    }
    if (compareVersion(reported, deployment.toVersion) !== 0) {
      throw fail(409, 'VERSION_MISMATCH', `上报版本 ${reported} 与目标版本 ${deployment.toVersion} 不一致`, {
        expected: deployment.toVersion,
        actual: reported
      });
    }
    const completed = completeDeploymentSuccess(deployment, 'result');
    return {
      ok: true,
      deployment: deploymentView(completed),
      release: { status: releaseRow(completed.releaseId)?.status || '' }
    };
  }
  const status = result === 'failed' ? 'failed' : 'rolled_back';
  db.prepare(
    `UPDATE upgradeDeployments SET status = ?, errorCode = ?, errorMessage = ?, logHash = ?, finishedAt = ?, updatedAt = ?
     WHERE id = ?`
  ).run(
    status,
    String(body.errorCode || '').slice(0, 80),
    String(body.errorMessage || '').slice(0, 500),
    String(body.logHash || '').slice(0, 120),
    stamp,
    stamp,
    deployment.id
  );
  touchDevice(device.id);
  if (status === 'rolled_back') {
    db.prepare(
      'UPDATE upgradeDevices SET currentVersion = ?, currentArtifactId = ?, updatedAt = ? WHERE id = ?'
    ).run(deployment.toVersion, deployment.artifactId, stamp, device.id);
  }
  writeUpgradeEvent({
    entityType: 'deployment',
    entityId: deployment.id,
    type: `deployment.${status}`,
    actor: device.deviceKey,
    actorType: 'device',
    payload: {
      releaseId: deployment.releaseId,
      errorCode: String(body.errorCode || ''),
      errorMessage: String(body.errorMessage || '')
    }
  });
  const pause = result === 'failed' ? maybeAutoPause(deployment.releaseId) : { paused: false };
  const fresh = db.prepare('SELECT * FROM upgradeDeployments WHERE id = ?').get(deployment.id);
  return {
    ok: true,
    deployment: deploymentView(fresh),
    release: { status: releaseRow(deployment.releaseId)?.status || '' },
    autoPaused: Boolean(pause.paused),
    pauseReason: pause.reason || ''
  };
}

/* ------------------------------ 自动暂停与自动完成 ------------------------------ */

function notifyReleaseOwner(release, title, body, kind = 'upgrade_release') {
  const software = softwareOf(release.softwareId);
  const recipients = [...new Set([release.createdBy, software?.owner].filter(Boolean))];
  for (const recipient of recipients) {
    notify({ kind, title, body, recipient, sender: 'system', link: '/software' });
  }
}

function failureStats(releaseId) {
  const rows = db
    .prepare(
      `SELECT d.deviceId, d.status FROM upgradeDeployments d
       WHERE d.releaseId = ?
         AND d.status IN ('succeeded', 'failed')
         AND d.attempt = (
           SELECT MAX(attempt) FROM upgradeDeployments x WHERE x.releaseId = d.releaseId AND x.deviceId = d.deviceId
         )`
    )
    .all(Number(releaseId));
  const succeeded = rows.filter((row) => row.status === 'succeeded').length;
  const failed = rows.filter((row) => row.status === 'failed').length;
  const sample = succeeded + failed;
  const rate = sample ? (failed / sample) * 100 : 0;
  return { succeeded, failed, sample, rate };
}

export function maybeAutoPause(releaseId) {
  const release = releaseRow(releaseId);
  if (!release || release.status !== 'deploying') return { paused: false };
  const stats = failureStats(release.id);
  const threshold = configNumber('upgradeFailureRateThreshold', 20);
  const minSample = configNumber('upgradeMinSample', 20);
  if (stats.sample < minSample || stats.rate <= threshold) {
    return { paused: false, ...stats, minSample, threshold };
  }
  const autoPause = p5Flag('auto_pause');
  const reason = `失败率 ${stats.rate.toFixed(1)}%（${stats.failed}/${stats.sample}，阈值 ${threshold}%，样本 ${stats.sample}）`;
  if (!autoPause) {
    const recent = db
      .prepare(
        `SELECT 1 AS hit FROM upgradeEvents
         WHERE entityType = 'release' AND entityId = ? AND type = 'release.failure_spike'
           AND createdAt > ? LIMIT 1`
      )
      .get(release.id, new Date(Date.now() - 5 * MINUTE_MS).toISOString());
    if (!recent) {
      writeUpgradeEvent({
        entityType: 'release',
        entityId: release.id,
        type: 'release.failure_spike',
        actor: 'system',
        actorType: 'system',
        payload: { ...stats, autoPauseDisabled: true, reason }
      });
      notifyReleaseOwner(
        release,
        `升级失败率超阈值（未自动暂停）：${release.code}`,
        reason,
        'upgrade_failure_spike'
      );
    }
    return { paused: false, alert: true, ...stats, reason };
  }
  const stamp = nowIso();
  const changed = db
    .prepare(
      `UPDATE upgradeReleases SET status = 'paused', pausedAt = ?, pauseReason = ?, statusReason = ?, updatedAt = ?
       WHERE id = ? AND status = 'deploying'`
    )
    .run(stamp, `自动暂停：${reason}`.slice(0, 500), `自动暂停：${reason}`.slice(0, 500), stamp, release.id);
  if (!changed.changes) return { paused: false, ...stats };
  db.prepare(
    `UPDATE upgradeChannelVersions SET status = 'paused', updatedAt = ?
     WHERE softwareId = ? AND channel = ? AND platform = ? AND status = 'active'`
  ).run(stamp, release.softwareId, release.channel, release.platform);
  writeUpgradeEvent({
    entityType: 'release',
    entityId: release.id,
    type: 'release.paused',
    actor: 'system',
    actorType: 'system',
    payload: { auto: true, ...stats, reason }
  });
  writeUpgradeEvent({
    entityType: 'release',
    entityId: release.id,
    type: 'release.failure_spike',
    actor: 'system',
    actorType: 'system',
    payload: { auto: true, ...stats, reason }
  });
  auditWrite({
    actor: 'system',
    actorType: 'system',
    action: 'release_auto_pause',
    entityType: 'release',
    entityId: String(release.id),
    target: release.code,
    detail: `失败率超阈值自动暂停：${reason}`,
    after: { status: 'paused', ...stats }
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(release.softwareId),
    projectId: release.projectId,
    type: 'release.paused',
    actor: 'system',
    actorType: 'system',
    payload: { releaseId: release.id, auto: true, ...stats }
  });
  notifyReleaseOwner(release, `升级发布已自动暂停：${release.code}`, reason, 'upgrade_failure_spike');
  return { paused: true, ...stats, reason };
}

function latestDeployments(releaseId, deviceIds) {
  const map = new Map();
  if (!deviceIds.length) return map;
  const rows = db
    .prepare(
      `SELECT * FROM upgradeDeployments WHERE releaseId = ?
       ORDER BY deviceId, attempt DESC, id DESC`
    )
    .all(Number(releaseId));
  for (const row of rows) {
    if (!map.has(row.deviceId)) map.set(row.deviceId, row);
  }
  return map;
}

export function releaseCoverage(releaseId) {
  const release = releaseRow(releaseId);
  if (!release) throw fail(404, 'RELEASE_NOT_FOUND', '发布单不存在');
  const now = Date.now();
  const rows = db
    .prepare(
      `SELECT * FROM upgradeDevices
       WHERE softwareId = ? AND platform = ? AND channel = ? AND status = 'active'
       ORDER BY id`
    )
    .all(release.softwareId, release.platform, release.channel);
  const groupIds = Array.isArray(parseJson(release.rolloutConfig, {}).groupIds)
    ? parseJson(release.rolloutConfig, {}).groupIds.map(Number)
    : [];
  const groups = groupIds.map((id) => groupRow(id)).filter(Boolean);
  const evaluated = rows.map((device) => {
    const eligibility = evaluateRollout(device, release, groups);
    return { device, eligibility, presence: presenceOf(device, now) };
  });
  const eligible = evaluated.filter((entry) => entry.eligibility.eligible);
  const stale = eligible.filter((entry) => entry.presence === 'stale');
  const offline = eligible.filter((entry) => entry.presence === 'offline');
  // 覆盖分母只保留“在线且未超过 stale 阈值”的设备；离线/stale 单列，避免长期离线拉低覆盖
  const denominator = eligible.filter((entry) => entry.presence === 'online');
  const deployments = latestDeployments(release.id, denominator.map((entry) => entry.device.id));
  const summary = {
    eligible: denominator.length,
    offered: 0,
    downloading: 0,
    installing: 0,
    pending: 0,
    upgraded: 0,
    succeeded: 0,
    failed: 0,
    rolledBack: 0,
    offline: offline.length,
    stale: stale.length,
    coverage: 0,
    successRate: 0,
    failureRate: 0
  };
  const failureMap = new Map();
  const devices = [];
  for (const entry of denominator) {
    const deployment = deployments.get(entry.device.id) || null;
    const status = deployment?.status || 'pending';
    if (status === 'offered') summary.offered += 1;
    else if (status === 'downloading') summary.downloading += 1;
    else if (status === 'installing') summary.installing += 1;
    else if (status === 'succeeded') summary.succeeded += 1;
    else if (status === 'failed') {
      summary.failed += 1;
      const code = deployment.errorCode || 'UNKNOWN';
      const current = failureMap.get(code) || { errorCode: code, count: 0, lastMessage: '' };
      current.count += 1;
      if (deployment.errorMessage) current.lastMessage = deployment.errorMessage;
      failureMap.set(code, current);
    } else if (status === 'rolled_back') summary.rolledBack += 1;
    devices.push({
      deviceId: entry.device.id,
      deviceKey: entry.device.deviceKey,
      name: entry.device.name,
      channel: entry.device.channel,
      status,
      presence: entry.presence,
      attempt: deployment?.attempt || 0,
      bucket: entry.eligibility.bucket,
      errorCode: deployment?.errorCode || '',
      lastSeenAt: entry.device.lastSeenAt
    });
  }
  summary.pending =
    denominator.length -
    summary.offered -
    summary.downloading -
    summary.installing -
    summary.succeeded -
    summary.failed -
    summary.rolledBack;
  summary.upgraded = summary.succeeded;
  summary.coverage = denominator.length ? summary.succeeded / denominator.length : 0;
  const terminal = summary.succeeded + summary.failed;
  summary.successRate = terminal ? summary.succeeded / terminal : 0;
  summary.failureRate = terminal ? summary.failed / terminal : 0;
  const bands = [
    { range: '0-24', min: 0, max: 24, devices: 0 },
    { range: '25-49', min: 25, max: 49, devices: 0 },
    { range: '50-74', min: 50, max: 74, devices: 0 },
    { range: '75-99', min: 75, max: 99, devices: 0 }
  ];
  for (const entry of eligible) {
    const band = bands.find((item) => entry.eligibility.bucket >= item.min && entry.eligibility.bucket <= item.max);
    if (band) band.devices += 1;
  }
  const channels = db
    .prepare(
      `SELECT channel, COUNT(*) AS devices FROM upgradeDevices
       WHERE softwareId = ? AND platform = ? AND status = 'active'
       GROUP BY channel ORDER BY channel`
    )
    .all(release.softwareId, release.platform)
    .map((row) => ({ channel: row.channel, devices: Number(row.devices || 0) }));
  return {
    release: {
      id: release.id,
      code: release.code,
      version: versionVersion(release.versionId),
      channel: release.channel,
      platform: release.platform,
      status: release.status,
      rolloutPercent: Number(release.rolloutPercent || 0),
      approvedMaxPercent: Number(release.approvedMaxPercent || 0),
      strategy: release.strategy
    },
    summary,
    buckets: bands,
    channels,
    failures: [...failureMap.values()].sort((a, b) => b.count - a.count),
    devices
  };
}

/** 离线扫描：只对“曾经上线且超过阈值”的设备告警一次，不重复写 event/通知 */
export function sweepOfflineDevices(now = Date.now()) {
  if (!p5Flag('upgrade')) return { offline: 0, notified: 0 };
  const offlineMinutes = configNumber('deviceOfflineMinutes', 15);
  const cutoff = new Date(now - offlineMinutes * MINUTE_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT * FROM upgradeDevices
       WHERE status = 'active' AND lastSeenAt IS NOT NULL AND lastSeenAt < ?`
    )
    .all(cutoff);
  let notified = 0;
  for (const device of rows) {
    const seen = db
      .prepare(
        `SELECT 1 AS hit FROM upgradeEvents
         WHERE entityType = 'device' AND entityId = ? AND type = 'device.offline' AND createdAt > ?
         LIMIT 1`
      )
      .get(device.id, device.lastSeenAt);
    if (seen) continue;
    writeUpgradeEvent({
      entityType: 'device',
      entityId: device.id,
      type: 'device.offline',
      actor: 'system',
      actorType: 'system',
      payload: { lastSeenAt: device.lastSeenAt }
    });
    const software = softwareOf(device.softwareId);
    if (software?.owner) {
      notify({
        kind: 'upgrade_device_offline',
        title: `设备离线：${device.deviceKey}`,
        body: `最后心跳 ${device.lastSeenAt}，已超过 ${offlineMinutes} 分钟`,
        recipient: software.owner,
        sender: 'system',
        link: '/software'
      });
      notified += 1;
    }
  }
  return { offline: rows.length, notified };
}

export function maybeCompleteRelease(releaseId) {
  const release = releaseRow(releaseId);
  if (!release || release.status !== 'deploying') return { completed: false };
  if (Number(release.rolloutPercent || 0) < 100) return { completed: false, reason: 'ROLLOUT_NOT_100' };
  const coverage = releaseCoverage(release.id);
  const threshold = configNumber('upgradeCompleteCoverage', 95) / 100;
  if (!coverage.summary.eligible || coverage.summary.coverage < threshold) {
    return { completed: false, coverage: coverage.summary };
  }
  const stamp = nowIso();
  const changed = db
    .prepare(
      `UPDATE upgradeReleases SET status = 'completed', completedAt = ?, updatedAt = ?
       WHERE id = ? AND status = 'deploying'`
    )
    .run(stamp, stamp, release.id);
  if (!changed.changes) return { completed: false };
  writeUpgradeEvent({
    entityType: 'release',
    entityId: release.id,
    type: 'release.completed',
    actor: 'system',
    actorType: 'system',
    payload: { coverage: coverage.summary.coverage, eligible: coverage.summary.eligible }
  });
  auditWrite({
    actor: 'system',
    actorType: 'system',
    action: 'release_complete',
    entityType: 'release',
    entityId: String(release.id),
    target: release.code,
    detail: `100% 放量且覆盖率达到阈值，发布完成（${(coverage.summary.coverage * 100).toFixed(1)}%）`,
    after: { status: 'completed', coverage: coverage.summary }
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(release.softwareId),
    projectId: release.projectId,
    type: 'release.completed',
    actor: 'system',
    actorType: 'system',
    payload: { releaseId: release.id, coverage: coverage.summary.coverage }
  });
  notifyReleaseOwner(
    release,
    `升级发布已完成：${release.code}`,
    `覆盖率 ${(coverage.summary.coverage * 100).toFixed(1)}%，${coverage.summary.eligible} 台设备在覆盖分母内`,
    'upgrade_release'
  );
  return { completed: true, coverage: coverage.summary };
}
