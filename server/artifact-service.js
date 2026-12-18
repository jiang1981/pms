import fs from 'node:fs';
import { db } from './db.js';
import { httpError } from './validate.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { p5Flag } from './p5-flags.js';
import {
  absoluteArtifactPath,
  absoluteNasPath,
  artifactsRoot,
  resolveArtifactSource
} from './p5-paths.js';
import {
  ARTIFACT_PLATFORMS,
  ARTIFACT_TYPES,
  assertArtifactFileName,
  commitTempFile,
  diskUsageOf,
  diskWatermarkExceeded,
  hashFile,
  isArtifactType,
  isPlatform,
  mirrorToNas,
  normalizeSha256,
  parseMultipartUpload,
  removeQuietly,
  storedRelativePath,
  verifyArtifactSignature
} from './artifact-storage.js';

/**
 * 制品服务（契约 §3）：流式上传、SHA-256、配额、签名、校验、软删、下载。
 * 文件不进 SQLite，只存相对路径与哈希；所有写操作留审计与 upgradeEvents。
 */

const VERSION_UPLOADABLE = ['pending', 'reviewing', 'approved', 'released'];

export function p5Config(key, fallback = '') {
  const row = db.prepare('SELECT value FROM appConfig WHERE key = ?').get(key);
  if (!row) return fallback;
  const raw = String(row.value ?? '');
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null) return fallback;
    // 标量配置可能被写成 JSON 字符串（如 "required"）；对象/数组仍返回原文，由调用方解析
    if (['string', 'number', 'boolean'].includes(typeof parsed)) return parsed;
    return raw;
  } catch {
    return raw;
  }
}

function configNumber(key, fallback) {
  const value = Number(p5Config(key, ''));
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function nowIso() {
  return new Date().toISOString();
}

function fail(status, code, message, details) {
  return httpError(status, message, details ? { code, details } : { code });
}

export function writeUpgradeEvent({ entityType, entityId, type, actor, actorType = 'user', payload = {} }) {
  db.prepare(
    `INSERT INTO upgradeEvents (entityType, entityId, type, actorType, actor, payload, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    String(entityType),
    Number(entityId),
    String(type),
    ['user', 'device', 'system'].includes(actorType) ? actorType : 'system',
    String(actor || 'system').slice(0, 120),
    JSON.stringify(payload || {}),
    nowIso()
  );
}

export function artifactView(row) {
  if (!row) return null;
  return {
    id: row.id,
    softwareId: row.softwareId,
    versionId: row.versionId,
    platform: row.platform,
    artifactType: row.artifactType,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    clientSha256: row.clientSha256 || '',
    signature: row.signature || '',
    signatureAlgo: row.signatureAlgo || 'none',
    signerKeyId: row.signerKeyId || '',
    status: row.status,
    scanStatus: row.scanStatus,
    backupStatus: row.backupStatus,
    storageTier: row.storageTier,
    nasPath: row.nasPath || '',
    uploadedBy: row.uploadedBy,
    uploadedAt: row.uploadedAt,
    verifiedAt: row.verifiedAt || null,
    deletedAt: row.deletedAt || null,
    retentionUntil: row.retentionUntil || null,
    downloadCount: Number(row.downloadCount || 0),
    signed: Boolean(row.signature),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function artifactRow(id) {
  return db.prepare('SELECT * FROM softwareArtifacts WHERE id = ?').get(Number(id));
}

function softwareRow(softwareId) {
  return db.prepare('SELECT * FROM controlSoftware WHERE id = ?').get(Number(softwareId));
}

function versionRow(softwareId, versionId) {
  return db
    .prepare('SELECT * FROM softwareVersions WHERE id = ? AND softwareId = ?')
    .get(Number(versionId), Number(softwareId));
}

export function artifactQuota(softwareId) {
  const perSoftware = Number(
    db
      .prepare(
        "SELECT COALESCE(SUM(sizeBytes), 0) AS total FROM softwareArtifacts WHERE softwareId = ? AND status != 'deleted'"
      )
      .get(Number(softwareId)).total || 0
  );
  const global = Number(
    db
      .prepare("SELECT COALESCE(SUM(sizeBytes), 0) AS total FROM softwareArtifacts WHERE status != 'deleted'")
      .get().total || 0
  );
  return {
    softwareId: Number(softwareId),
    softwareBytes: perSoftware,
    globalBytes: global,
    perSoftwareLimit: configNumber('artifactQuotaBytesPerSoftware', 53687091200),
    globalLimit: configNumber('artifactQuotaBytesGlobal', 536870912000)
  };
}

/** A1：版本制品列表 + 配额 + 备份状态 */
export function listArtifacts(softwareId, versionId) {
  assertArtifactEnabled();
  const software = softwareRow(softwareId);
  if (!software) throw fail(404, 'ARTIFACT_NOT_FOUND', '软件不存在');
  const version = versionRow(softwareId, versionId);
  if (!version) throw fail(404, 'ARTIFACT_NOT_FOUND', '版本不存在或不属于该软件');
  const rows = db
    .prepare(
      `SELECT * FROM softwareArtifacts
       WHERE softwareId = ? AND versionId = ? AND status != 'deleted'
       ORDER BY createdAt DESC, id DESC`
    )
    .all(Number(softwareId), Number(versionId));
  return {
    artifacts: rows.map(artifactView),
    quota: artifactQuota(softwareId),
    platforms: ARTIFACT_PLATFORMS,
    artifactTypes: ARTIFACT_TYPES,
    signatureMode: p5Config('artifactSignatureMode', 'optional'),
    storageRoot: artifactsRoot()
  };
}

function assertArtifactEnabled() {
  if (!p5Flag('artifact')) {
    throw fail(404, 'ARTIFACT_DISABLED', '制品功能已关闭');
  }
}

/** A2：流式上传 */
export async function uploadArtifact(req, { softwareId, versionId, actor, ctx }) {
  assertArtifactEnabled();
  const software = softwareRow(softwareId);
  if (!software) throw fail(404, 'ARTIFACT_NOT_FOUND', '软件不存在');
  if (software.status === 'retired') {
    throw fail(409, 'SOFTWARE_RETIRED', '已停用的软件不能上传新制品');
  }
  const version = versionRow(softwareId, versionId);
  if (!version) throw fail(404, 'ARTIFACT_NOT_FOUND', '版本不存在或不属于该软件');
  if (!VERSION_UPLOADABLE.includes(version.status)) {
    throw fail(409, 'VERSION_NOT_APPROVED', `版本处于「${version.status}」，需先重新提交评审`);
  }

  const maxFileBytes = configNumber('artifactMaxBytes', 2147483648);
  const watermark = configNumber('artifactDiskWatermark', 85);
  if (diskWatermarkExceeded(watermark)) {
    throw fail(507, 'ARTIFACT_STORAGE_FULL', `制品磁盘水位超过 ${watermark}%，请清理后再上传`);
  }

  const parsed = await parseMultipartUpload(req, { maxFileBytes });
  const { fields, file } = parsed;
  let committedPath = '';
  let committedRelative = '';
  try {
    const platform = String(fields.platform || '').trim();
    if (!isPlatform(platform)) {
      throw fail(400, 'PLATFORM_INVALID', `平台必须是 ${ARTIFACT_PLATFORMS.join(' / ')}`);
    }
    const artifactType = String(fields.artifactType || '').trim();
    if (!isArtifactType(artifactType)) {
      throw fail(400, 'ARTIFACT_TYPE_INVALID', `制品类型必须是 ${ARTIFACT_TYPES.join(' / ')}`);
    }
    const extension = assertArtifactFileName(artifactType, file.fileName);
    if (!file.sizeBytes) throw fail(400, 'ARTIFACT_TYPE_INVALID', '制品文件为空');

    const clientSha256 = normalizeSha256(fields.clientSha256);
    if (String(fields.clientSha256 || '').trim() && !clientSha256) {
      throw fail(400, 'ARTIFACT_CHECKSUM_MISMATCH', '客户端 SHA-256 格式不正确');
    }
    if (clientSha256 && clientSha256 !== file.sha256) {
      throw fail(
        400,
        'ARTIFACT_CHECKSUM_MISMATCH',
        '客户端哈希与服务端计算结果不一致',
        { clientSha256, sha256: file.sha256 }
      );
    }

    const signature = String(fields.signature || '').trim();
    const signatureAlgo = String(fields.signatureAlgo || (signature ? 'rsa-sha256' : 'none')).trim();
    const signerKeyId = String(fields.signerKeyId || '').trim();
    const signatureMode = p5Config('artifactSignatureMode', 'optional');
    if (!signature && signatureMode === 'required') {
      throw fail(400, 'ARTIFACT_SIGNATURE_REQUIRED', '当前配置要求所有制品必须签名');
    }
    if (signature) {
      const checked = await verifyArtifactSignature({
        filePath: file.tempPath,
        sizeBytes: file.sizeBytes,
        signature,
        signatureAlgo,
        signerKeyId,
        publicKeys: p5Config('artifactSigningPublicKeys', '{}'),
        ed25519MaxBytes: configNumber('artifactEd25519MaxBytes', 268435456)
      });
      if (!checked.ok) {
        throw fail(400, 'ARTIFACT_SIGNATURE_INVALID', '制品签名校验失败', {
          reason: checked.reason,
          signerKeyId
        });
      }
    }

    const existing = db
      .prepare(
        `SELECT * FROM softwareArtifacts
         WHERE versionId = ? AND platform = ? AND artifactType = ? AND status != 'deleted'`
      )
      .get(version.id, platform, artifactType);
    if (existing) {
      throw fail(409, 'ARTIFACT_EXISTS', '该版本同平台同类型已有制品，请先删除或更换类型', {
        artifactId: existing.id
      });
    }

    const quota = artifactQuota(software.id);
    if (quota.softwareBytes + file.sizeBytes > quota.perSoftwareLimit) {
      throw fail(413, 'ARTIFACT_QUOTA_EXCEEDED', '超过该软件的制品配额');
    }
    if (quota.globalBytes + file.sizeBytes > quota.globalLimit) {
      throw fail(413, 'ARTIFACT_QUOTA_EXCEEDED', '超过全局制品配额');
    }

    const relativePath = storedRelativePath({
      softwareId: software.id,
      versionId: version.id,
      platform,
      sha256: file.sha256,
      extension
    });
    const stamp = nowIso();
    let artifactId;
    try {
      const result = db
        .prepare(
          `INSERT INTO softwareArtifacts
            (softwareId, versionId, platform, artifactType, fileName, storedPath, nasPath, storageTier,
             sizeBytes, sha256, clientSha256, signature, signatureAlgo, signerKeyId, status, scanStatus,
             backupStatus, uploadedBy, uploadedAt, verifiedAt, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, '', 'local', ?, ?, ?, ?, ?, ?, 'uploading', 'skipped',
             'none', ?, ?, ?, ?, ?)`
        )
        .run(
          software.id,
          version.id,
          platform,
          artifactType,
          file.fileName,
          relativePath,
          file.sizeBytes,
          file.sha256,
          clientSha256,
          signature,
          signature ? signatureAlgo : 'none',
          signerKeyId,
          actor,
          stamp,
          stamp,
          stamp,
          stamp
        );
      artifactId = Number(result.lastInsertRowid);
    } catch (error) {
      if (String(error?.message || '').includes('UNIQUE')) {
        throw fail(409, 'ARTIFACT_EXISTS', '该版本同平台同类型已有制品，请先删除或更换类型');
      }
      throw error;
    }

    try {
      committedPath = commitTempFile(file.tempPath, relativePath);
      committedRelative = relativePath;
    } catch (error) {
      db.prepare('DELETE FROM softwareArtifacts WHERE id = ?').run(artifactId);
      throw fail(500, 'ARTIFACT_STORAGE_ERROR', `制品落盘失败：${error?.message || error}`);
    }

    const mirrored = mirrorToNas(relativePath);
    db.prepare(
      `UPDATE softwareArtifacts SET status = 'ready', backupStatus = ?, nasPath = ?, storageTier = ?,
         updatedAt = ? WHERE id = ?`
    ).run(
      mirrored.status === 'done' ? 'done' : mirrored.status === 'failed' ? 'failed' : 'none',
      mirrored.nasPath,
      mirrored.status === 'done' ? 'both' : 'local',
      nowIso(),
      artifactId
    );

    auditWrite({
      actor: ctx?.actor || actor,
      actorId: ctx?.actorId ?? null,
      actorType: ctx?.actorType || 'user',
      action: 'artifact_upload',
      entityType: 'artifact',
      entityId: String(artifactId),
      target: `${software.code} ${version.version} ${platform}`,
      detail: `${file.fileName} ${file.sizeBytes} 字节 sha256=${file.sha256}`,
      after: { artifactId, sha256: file.sha256, sizeBytes: file.sizeBytes, signature: Boolean(signature) },
      requestId: ctx?.requestId || '',
      ip: ctx?.ip || ''
    });
    emitActivity({
      scopeType: 'software',
      scopeId: String(software.id),
      type: 'artifact.uploaded',
      actor: ctx?.actor || actor,
      actorType: ctx?.actorType || 'user',
      payload: { artifactId, versionId: version.id, platform, artifactType, sha256: file.sha256 }
    });
    writeUpgradeEvent({
      entityType: 'artifact',
      entityId: artifactId,
      type: 'artifact.uploaded',
      actor: ctx?.actor || actor,
      actorType: ctx?.actorType || 'user',
      payload: { softwareId: software.id, versionId: version.id, sha256: file.sha256, sizeBytes: file.sizeBytes }
    });

    return artifactView(artifactRow(artifactId));
  } catch (error) {
    removeQuietly(file.tempPath);
    if (committedPath && artifactId && !artifactRow(artifactId)) removeQuietly(committedPath);
    throw error;
  }
}

/** A3：重算哈希/验签 */
export async function verifyArtifact(id, { actor, ctx }) {
  assertArtifactEnabled();
  const row = artifactRow(id);
  if (!row || row.status === 'deleted') throw fail(404, 'ARTIFACT_NOT_FOUND', '制品不存在或已删除');
  let absolutePath = '';
  try {
    absolutePath = absoluteArtifactPath(row.storedPath);
  } catch {
    absolutePath = '';
  }
  const missing = !absolutePath || !fs.existsSync(absolutePath);
  const actual = missing ? '' : await hashFile(absolutePath);
  const hashOk = Boolean(actual) && actual === row.sha256;
  let signatureOk = true;
  let signatureReason = '';
  if (hashOk && row.signature) {
    const checked = await verifyArtifactSignature({
      filePath: absolutePath,
      sizeBytes: diskUsageOf(row.storedPath),
      signature: row.signature,
      signatureAlgo: row.signatureAlgo,
      signerKeyId: row.signerKeyId,
      publicKeys: p5Config('artifactSigningPublicKeys', '{}'),
      ed25519MaxBytes: configNumber('artifactEd25519MaxBytes', 268435456)
    });
    signatureOk = checked.ok;
    signatureReason = checked.reason;
  }
  const stamp = nowIso();
  const ok = hashOk && signatureOk;
  db.prepare(
    'UPDATE softwareArtifacts SET status = ?, verifiedAt = ?, updatedAt = ? WHERE id = ?'
  ).run(ok ? 'ready' : 'quarantined', stamp, stamp, row.id);

  auditWrite({
    actor: ctx?.actor || actor,
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'artifact_verify',
    entityType: 'artifact',
    entityId: String(row.id),
    target: row.fileName,
    detail: ok ? '校验通过' : `校验失败：${missing ? '文件缺失' : !hashOk ? '哈希不一致' : `签名 ${signatureReason}`}`,
    before: { status: row.status, sha256: row.sha256 },
    after: { status: ok ? 'ready' : 'quarantined', actualSha256: actual, signatureOk },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    type: ok ? 'artifact.verified' : 'artifact.quarantined',
    actor: ctx?.actor || actor,
    actorType: ctx?.actorType || 'user',
    payload: { artifactId: row.id, sha256: row.sha256, actualSha256: actual }
  });
  writeUpgradeEvent({
    entityType: 'artifact',
    entityId: row.id,
    type: ok ? 'artifact.verified' : 'artifact.quarantined',
    actor: ctx?.actor || actor,
    actorType: ctx?.actorType || 'user',
    payload: { expected: row.sha256, actual, missing, signatureOk }
  });

  if (!ok) {
    throw fail(409, 'ARTIFACT_INTEGRITY_FAILED', '制品完整性校验失败，已隔离', {
      artifactId: row.id,
      expectedSha256: row.sha256,
      actualSha256: actual,
      missing,
      signatureOk
    });
  }
  return artifactView(artifactRow(row.id));
}

/** A4：删除（默认软删；hard=1 需管理员且过保留期） */
export function deleteArtifact(id, { hard = false, actor, ctx }) {
  assertArtifactEnabled();
  const row = artifactRow(id);
  if (!row) throw fail(404, 'ARTIFACT_NOT_FOUND', '制品不存在');
  if (row.status === 'deleted' && !hard) return { artifact: artifactView(row), hardened: false };

  const activeRelease = db
    .prepare(
      `SELECT id, code, status FROM upgradeReleases
       WHERE artifactId = ? AND status IN ('approved', 'deploying', 'paused') LIMIT 1`
    )
    .get(row.id);
  if (activeRelease) {
    throw fail(409, 'ARTIFACT_IN_USE', `制品被发布单 ${activeRelease.code} 引用，不能删除`, {
      releaseId: activeRelease.id
    });
  }
  const referenced = db
    .prepare('SELECT id, code FROM upgradeReleases WHERE artifactId = ? ORDER BY id DESC LIMIT 1')
    .get(row.id);

  const stamp = nowIso();
  if (hard) {
    const isAdmin = (ctx?.permissions || []).includes('system:role');
    if (!isAdmin) throw fail(403, 'UPGRADE_FORBIDDEN', '只有系统管理员可以硬删制品');
    if (row.status !== 'deleted') {
      throw fail(409, 'RELEASE_STATUS_CONFLICT', '请先软删制品，保留期结束后再硬删');
    }
    if (row.retentionUntil && row.retentionUntil > stamp) {
      throw fail(409, 'ARTIFACT_IN_USE', `制品保留期至 ${row.retentionUntil}，不能硬删`);
    }
    const target = (() => {
      try {
        return absoluteArtifactPath(row.storedPath);
      } catch {
        return '';
      }
    })();
    removeQuietly(target);
    db.prepare('DELETE FROM softwareArtifacts WHERE id = ?').run(row.id);
    auditWrite({
      actor: actor,
      actorId: ctx?.actorId ?? null,
      actorType: ctx?.actorType || 'user',
      action: 'artifact_delete',
      entityType: 'artifact',
      entityId: String(row.id),
      target: row.fileName,
      detail: '硬删制品（含本地文件）',
      before: artifactView(row),
      requestId: ctx?.requestId || '',
      ip: ctx?.ip || ''
    });
    emitActivity({
      scopeType: 'software',
      scopeId: String(row.softwareId),
      type: 'artifact.deleted',
      actor,
      actorType: ctx?.actorType || 'user',
      payload: { artifactId: row.id, hard: true }
    });
    return { artifact: artifactView(row), hardened: true };
  }

  const retentionDays = referenced ? 365 * 3 : configNumber('artifactRetentionDays', 180);
  const retentionUntil = new Date(Date.now() + retentionDays * 86400000).toISOString();
  db.prepare(
    `UPDATE softwareArtifacts SET status = 'deleted', deletedAt = ?, retentionUntil = ?, updatedAt = ?
     WHERE id = ?`
  ).run(stamp, retentionUntil, stamp, row.id);
  auditWrite({
    actor: actor,
    actorId: ctx?.actorId ?? null,
    actorType: ctx?.actorType || 'user',
    action: 'artifact_delete',
    entityType: 'artifact',
    entityId: String(row.id),
    target: row.fileName,
    detail: `软删制品，保留至 ${retentionUntil}`,
    before: { status: row.status },
    after: { status: 'deleted', retentionUntil },
    requestId: ctx?.requestId || '',
    ip: ctx?.ip || ''
  });
  emitActivity({
    scopeType: 'software',
    scopeId: String(row.softwareId),
    type: 'artifact.deleted',
    actor,
    actorType: ctx?.actorType || 'user',
    payload: { artifactId: row.id, hard: false, retentionUntil }
  });
  writeUpgradeEvent({
    entityType: 'artifact',
    entityId: row.id,
    type: 'artifact.deleted',
    actor,
    actorType: ctx?.actorType || 'user',
    payload: { retentionUntil }
  });
  return { artifact: artifactView(artifactRow(row.id)), hardened: false };
}

/** A5：管理端下载前校验，返回绝对路径给路由发流 */
export function artifactForDownload(id) {
  assertArtifactEnabled();
  const row = artifactRow(id);
  if (!row || row.status === 'deleted') throw fail(404, 'ARTIFACT_NOT_FOUND', '制品不存在或已删除');
  if (row.status !== 'ready') {
    throw fail(409, 'ARTIFACT_NOT_READY', `制品状态为 ${row.status}，暂不能下载`);
  }
  let absolutePath = '';
  try {
    absolutePath = resolveArtifactSource(row.storedPath);
  } catch {
    absolutePath = '';
  }
  if (!absolutePath || !fs.existsSync(absolutePath)) {
    throw fail(409, 'ARTIFACT_INTEGRITY_FAILED', '制品文件缺失，请执行校验或从 NAS 恢复');
  }
  db.prepare('UPDATE softwareArtifacts SET downloadCount = downloadCount + 1 WHERE id = ?').run(row.id);
  return { artifact: row, absolutePath };
}

/** 版本/软件详情摘要：制品数、发布数、签名缺失提示 */
export function artifactSummaryOfVersion(versionId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN signature != '' THEN 1 ELSE 0 END) AS signed,
              SUM(sizeBytes) AS bytes
       FROM softwareArtifacts WHERE versionId = ? AND status = 'ready'`
    )
    .get(Number(versionId)) || {};
  return {
    artifactCount: Number(row.total || 0),
    signedCount: Number(row.signed || 0),
    sizeBytes: Number(row.bytes || 0),
    artifactMissing: Number(row.total || 0) === 0
  };
}

/* ------------------------------ P5c 保留期清理 ------------------------------ */

/** 到期可清理的软删制品（保留期已过），只读 */
export function artifactRetentionCandidates({ now = new Date(), limit = 200 } = {}) {
  const stamp = now.toISOString();
  return db
    .prepare(
      `SELECT * FROM softwareArtifacts
       WHERE status = 'deleted' AND deletedAt IS NOT NULL
         AND (retentionUntil IS NULL OR retentionUntil <= ?)
       ORDER BY id LIMIT ?`
    )
    .all(stamp, Number(limit) || 200);
}

/**
 * 保留期清理：默认 dry-run 只返回候选；执行时删除本地与 NAS 文件、删行，并逐个写审计。
 * 周期由 artifactRetentionSweepHours 配置，自动执行需 artifactRetentionAutoPurge=true。
 */
export function runArtifactRetention({
  dryRun = true,
  actor = 'system',
  ctx = {},
  now = new Date(),
  limit = 200
} = {}) {
  const rows = artifactRetentionCandidates({ now, limit });
  const candidates = rows.map((row) => ({
    id: row.id,
    softwareId: row.softwareId,
    versionId: row.versionId,
    fileName: row.fileName,
    sizeBytes: Number(row.sizeBytes || 0),
    deletedAt: row.deletedAt,
    retentionUntil: row.retentionUntil
  }));
  if (dryRun) {
    return {
      dryRun: true,
      scanned: rows.length,
      purged: [],
      bytes: candidates.reduce((sum, item) => sum + item.sizeBytes, 0),
      candidates
    };
  }
  const purged = [];
  for (const row of rows) {
    const paths = [];
    try {
      paths.push(absoluteArtifactPath(row.storedPath));
    } catch {
      /* 路径非法时只删行 */
    }
    try {
      const nas = absoluteNasPath(row.storedPath);
      if (nas) paths.push(nas);
    } catch {
      /* NAS 路径非法时忽略 */
    }
    for (const target of paths) removeQuietly(target);
    db.prepare('DELETE FROM softwareArtifacts WHERE id = ?').run(row.id);
    auditWrite({
      actor,
      actorId: ctx?.actorId ?? null,
      actorType: ctx?.actorType || 'system',
      action: 'artifact_retention_purge',
      entityType: 'artifact',
      entityId: String(row.id),
      target: row.fileName,
      detail: `保留期到期清理（保留至 ${row.retentionUntil || '—'}）`,
      before: artifactView(row),
      requestId: ctx?.requestId || '',
      ip: ctx?.ip || ''
    });
    purged.push({
      id: row.id,
      fileName: row.fileName,
      sizeBytes: Number(row.sizeBytes || 0),
      filesRemoved: paths
    });
  }
  return {
    dryRun: false,
    scanned: rows.length,
    purged,
    bytes: purged.reduce((sum, item) => sum + item.sizeBytes, 0)
  };
}

