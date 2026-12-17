import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

process.env.PMS_DATA_DIR = '/workspace/pms-28ibeemc/p1-test-runtime/data-p5';
const BASE = 'http://127.0.0.1:3311';
const R2 = '/workspace/pms-28ibeemc/p5-r2';
const DB = `${process.env.PMS_DATA_DIR}/pms.db`;
const ART_ROOT = `${process.env.PMS_DATA_DIR}/artifacts`;
const P = 'P5R';
const results = [];
const rec = (id, area, title, steps, expected, actual, status) => {
  results.push({ id, area, title, steps, expected, actual, status });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const dbAll = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const dbGet = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbRun = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };
const sha256 = (x) => crypto.createHash('sha256').update(x).digest('hex');
const iso = new Date().toISOString();
const today = '2026-12-17';
class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b, opts = {}) {
    const h = { ...(opts.headers || {}) };
    if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    return { status: r.status, json: j, text };
  }
}
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;
const login = async (u, p) => { const c = new C(); const r = await c.req('POST', '/api/auth/login', { username: u, password: p }); if (r.status !== 200) throw new Error(`login ${u} ${r.status}`); return c; };
const admin = await login('admin', 'Admin@12345');
const luo = await login('luochuan', 'Passw0rd@2026');

/* 清理 P5R */
dbRun("DELETE FROM upgradeDeployments WHERE deviceId IN (SELECT id FROM upgradeDevices WHERE deviceKey LIKE 'P5R-%')");
dbRun("DELETE FROM upgradeDeviceTokens WHERE deviceId IN (SELECT id FROM upgradeDevices WHERE deviceKey LIKE 'P5R-%')");
dbRun("DELETE FROM upgradeDevices WHERE deviceKey LIKE 'P5R-%'");
for (const row of dbAll("SELECT id FROM controlSoftware WHERE name LIKE 'P5R%'")) {
  const id = row.id;
  dbRun('DELETE FROM upgradeDeployments WHERE releaseId IN (SELECT id FROM upgradeReleases WHERE softwareId=?)', id);
  dbRun('DELETE FROM upgradeChannelVersions WHERE softwareId=?', id);
  dbRun('DELETE FROM upgradeEvents WHERE entityType=\'release\' AND entityId IN (SELECT id FROM upgradeReleases WHERE softwareId=?)', id);
  dbRun('DELETE FROM upgradeReleases WHERE softwareId=?', id);
  dbRun('DELETE FROM upgradeDeviceTokens WHERE deviceId IN (SELECT id FROM upgradeDevices WHERE softwareId=?)', id);
  dbRun('DELETE FROM upgradeDevices WHERE softwareId=?', id);
  dbRun('DELETE FROM softwareArtifacts WHERE softwareId=?', id);
  dbRun('DELETE FROM softwareVersions WHERE softwareId=?', id);
  dbRun('DELETE FROM controlSoftware WHERE id=?', id);
}
dbRun("DELETE FROM approvalNodes WHERE instanceId IN (SELECT id FROM approvalInstances WHERE title LIKE 'P5R%')");
dbRun("DELETE FROM approvalInstances WHERE title LIKE 'P5R%'");
dbRun("DELETE FROM tasks WHERE projectId IN (SELECT id FROM projects WHERE code='P5R-PROJ')");
dbRun("DELETE FROM projects WHERE code='P5R-PROJ'");

dbRun(`INSERT INTO projects (code,name,description,goal,owner,status,priority,startDate,endDate,createdAt,updatedAt)
       VALUES ('P5R-PROJ','P5R 收尾验证项目','','','罗川','completed','P2',?,?,?,?)`, today, '2027-03-31', iso, iso);
const projectId = Number(dbGet("SELECT id FROM projects WHERE code='P5R-PROJ'").id);
dbRun(`INSERT INTO tasks (projectId,title,description,assignee,assignees,priority,estimateDays,startDate,dueDate,progress,confirmedProgress,status,createdAt,updatedAt)
       VALUES (?, 'P5R 任务', '', '陈晨', '["陈晨"]', 'P2', 1, ?, ?, 100, 100, 'done', ?, ?)`, projectId, today, '2027-01-31', iso, iso);

const sw = await admin.req('POST', '/api/software', { name: `${P} 收尾验证软件`, currentVersion: '11.0.0', status: 'published', owner: '罗川' });
const softwareId = sw.json.software.id;
const versionId = sw.json.software.versions[0].id;
dbRun('UPDATE softwareVersions SET projectId=? WHERE id=?', projectId, versionId);

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
dbRun('UPDATE appConfig SET value=? WHERE key=?', JSON.stringify({ p5r: publicKey.export({ type: 'spki', format: 'pem' }) }), 'artifactSigningPublicKeys');
const content = Buffer.from(`${P}-INSTALLER-11.0.0`.repeat(50));
const signature = crypto.sign('RSA-SHA256', content, privateKey).toString('base64');
const form = new FormData();
for (const [k, v] of Object.entries({ platform: 'windows-x64', artifactType: 'installer', signature, signatureAlgo: 'rsa-sha256', signerKeyId: 'p5r' })) form.append(k, v);
form.append('file', new Blob([content]), 'p5r-setup.exe');
const up = await fetch(`${BASE}/api/software/${softwareId}/versions/${versionId}/artifacts`, {
  method: 'POST', headers: { cookie: [...admin.c].map(([k, v]) => `${k}=${v}`).join('; '), 'x-pms-csrf': admin.s }, body: form
});
const upJson = await up.json();
const artifactId = upJson.artifact?.id;
if (up.status !== 201) throw new Error(`upload ${up.status} ${JSON.stringify(upJson)}`);

const mkRel = (channel = 'stable') => admin.req('POST', '/api/upgrade/releases', { softwareId, versionId, artifactId, channel, projectId, rolloutPercent: 10, rolloutConfig: { maxPercent: 100 } });
const mainRel = await mkRel('stable');
const mainId = mainRel.json.release.id;
await admin.req('POST', `/api/upgrade/releases/${mainId}/submit`, { reason: `${P} 审批` });
async function approveAll(instanceId) {
  for (let round = 0; round < 4; round += 1) {
    const detail = await luo.req('GET', `/api/approvals/${instanceId}`);
    if (detail.status !== 200 || detail.json?.instance?.status !== 'running') return detail;
    const node = (detail.json.nodes || []).find((x) => x.status === 'pending' && x.nodeType !== 'notify');
    if (!node) return detail;
    const step = dbGet('SELECT checklist FROM approvalFlowSteps WHERE flowKey=? AND stepKey=?', 'upgradePublish', node.stepKey);
    const r = await luo.req('POST', `/api/approvals/${instanceId}/approve`, { nodeId: node.id, note: `${P} 审批通过`, checklist: JSON.parse(step?.checklist || '[]') }, { headers: { 'Idempotency-Key': `p5r-${instanceId}-${node.id}` } });
    if (r.status !== 200) return r;
  }
}
const inst = dbGet('SELECT approvalInstanceId FROM upgradeReleases WHERE id=?', mainId)?.approvalInstanceId;
await approveAll(inst);
const dep = await admin.req('POST', `/api/upgrade/releases/${mainId}/deploy`, {});
const detail0 = await admin.req('GET', `/api/upgrade/releases/${mainId}`);

/* 1. D1 非数字 ID */
const bad = await admin.req('GET', '/api/upgrade/releases/not-a-number');
rec('P5-R2-01', 'D1 详情', '非数字发布 ID 返回 404 而非 500', ['GET releases/not-a-number'], '404 RELEASE_NOT_FOUND', `detail=${say(bad)}`, bad.status === 404 && code(bad) === 'RELEASE_NOT_FOUND' ? 'PASS' : 'FAIL');

/* 2. percent 放量 */
const p45 = await admin.req('POST', `/api/upgrade/releases/${mainId}/rollout`, { percent: 45 });
const p150 = await admin.req('POST', `/api/upgrade/releases/${mainId}/rollout`, { percent: 150 });
const p5 = await admin.req('POST', `/api/upgrade/releases/${mainId}/rollout`, { percent: 5 });
rec('P5-R2-02', '放量', 'percent 成功、越界 400、降量 409', ['percent 45', 'percent 150', 'percent 5'], '45→200/45%；150→400；5→409', `45=${say(p45)}/${p45.json?.release?.rolloutPercent}; 150=${say(p150)}; 5=${say(p5)}`, p45.status === 200 && p45.json?.release?.rolloutPercent === 45 && p150.status === 400 && p5.status === 409 ? 'PASS' : 'FAIL');

/* 3. 暂停/撤回原因 */
const pauseEmpty = await admin.req('POST', `/api/upgrade/releases/${mainId}/pause`, {});
const pauseOne = await admin.req('POST', `/api/upgrade/releases/${mainId}/pause`, { reason: 'x' });
const pauseOk = await admin.req('POST', `/api/upgrade/releases/${mainId}/pause`, { reason: '巡检暂停' });
const pausedCap = (await admin.req('GET', `/api/upgrade/releases/${mainId}`)).json?.capabilities;
await admin.req('POST', `/api/upgrade/releases/${mainId}/resume`, {});

const betaRel = await mkRel('beta');
const betaId = betaRel.json.release.id;
await admin.req('POST', `/api/upgrade/releases/${betaId}/submit`, { reason: `${P} 撤回校验` });
const wEmpty = await admin.req('POST', `/api/upgrade/releases/${betaId}/withdraw`, {});
const wOne = await admin.req('POST', `/api/upgrade/releases/${betaId}/withdraw`, { reason: 'x' });
const wOk = await admin.req('POST', `/api/upgrade/releases/${betaId}/withdraw`, { reason: '方案撤回' });
rec('P5-R2-03', '原因校验', '暂停/撤回必须填写≥2字原因', ['pause 空/1字/正常', 'withdraw 空/1字/正常'], '空与1字 400；正常 200', `pause=${say(pauseEmpty)}/${say(pauseOne)}/${say(pauseOk)}; withdraw=${say(wEmpty)}/${say(wOne)}/${say(wOk)}`, pauseEmpty.status === 400 && pauseOne.status === 400 && pauseOk.status === 200 && wEmpty.status === 400 && wOne.status === 400 && wOk.status === 200 ? 'PASS' : 'FAIL');

/* 4. capabilities 禁用原因 */
const deployCap = detail0.json?.capabilities;
const capOk = deployCap?.pause === true && deployCap?.rollout === true && deployCap?.resume === false
  && typeof deployCap?.reasons?.resume === 'string' && deployCap.reasons.resume.length > 0
  && deployCap?.submit === false && Boolean(deployCap?.reasons?.submit)
  && pausedCap?.pause === false && pausedCap?.resume === true && pausedCap?.rollout === false
  && String(pausedCap?.reasons?.rollout || '').includes('暂停');
rec('P5-R2-04', 'capabilities', '详情返回能力矩阵与禁用原因', ['deploying 详情', 'paused 详情'], 'deploying pause/rollout=true、resume=false 有原因；paused pause=false、resume=true、rollout 原因含暂停', `deploying=${JSON.stringify(deployCap && { p: deployCap.pause, r: deployCap.rollout, rs: deployCap.resume, reason: deployCap.reasons?.resume })}; paused=${JSON.stringify(pausedCap && { p: pausedCap.pause, rs: pausedCap.resume, ro: pausedCap.rollout, rr: pausedCap.reasons?.rollout })}`, capOk ? 'PASS' : 'FAIL');

/* 5. preflight */
const beforeCount = dbGet('SELECT COUNT(*) c FROM upgradeReleases').c;
const pfOk = await admin.req('POST', '/api/upgrade/releases/preflight', { softwareId, versionId, artifactId, channel: 'beta', projectId });
const pfPlat = await admin.req('POST', '/api/upgrade/releases/preflight', { softwareId, versionId, artifactId, channel: 'beta', projectId, platform: 'linux-x64' });
const pendingVer = dbGet("SELECT id FROM softwareVersions WHERE softwareId=? AND id<>? LIMIT 1", softwareId, versionId);
const pfNoVer = pendingVer ? null : null;
const afterCount = dbGet('SELECT COUNT(*) c FROM upgradeReleases').c;
rec('P5-R2-05', 'preflight', '预检只读返回 gate/version/artifact', ['preflight 合法', '平台不符', '发布总数前后'], '200 gate.ok=true；400 PLATFORM_INVALID；发布数不变', `ok=${say(pfOk)}/gate=${pfOk.json?.gate?.ok}/signed=${pfOk.json?.artifact?.signed}; plat=${say(pfPlat)}; releases=${beforeCount}->${afterCount}`, pfOk.status === 200 && pfOk.json?.gate?.ok === true && pfOk.json?.artifact?.signed === true && pfPlat.status === 400 && beforeCount === afterCount ? 'PASS' : 'FAIL');

const verPending = dbRun(`INSERT INTO softwareVersions (softwareId,version,releaseDate,status,notes,projectId,operator,createdAt)
                         VALUES (?, '11.0.9', ?, 'pending', 'P5R pending', ?, '罗川', ?)`, softwareId, today, projectId, iso);
const pendingId = Number(verPending.lastInsertRowid);
const verApproved = dbRun(`INSERT INTO softwareVersions (softwareId,version,releaseDate,status,notes,projectId,operator,createdAt)
                           VALUES (?, '11.0.8', ?, 'approved', 'P5R approved', ?, '罗川', ?)`, softwareId, today, projectId, iso);
const approvedNoArtifactId = Number(verApproved.lastInsertRowid);
const pfPending = await admin.req('POST', '/api/upgrade/releases/preflight', { softwareId, versionId: pendingId, artifactId, channel: 'beta', projectId });
const pfMismatch = await admin.req('POST', '/api/upgrade/releases/preflight', { softwareId, versionId: approvedNoArtifactId, artifactId, channel: 'beta', projectId });
rec('P5-R2-06', 'preflight', '版本未评审/制品不匹配预检报错', ['pending 版本 preflight', '跨版本制品 preflight'], '409 VERSION_NOT_APPROVED；409 ARTIFACT_MISMATCH', `pending=${say(pfPending)}; mismatch=${say(pfMismatch)}`, pfPending.status === 409 && code(pfPending) === 'VERSION_NOT_APPROVED' && pfMismatch.status === 409 && code(pfMismatch) === 'ARTIFACT_MISMATCH' ? 'PASS' : 'FAIL');
const chen = await login('chenchen', 'Passw0rd@2026');
const pfForbidden = await chen.req('POST', '/api/upgrade/releases/preflight', { softwareId, versionId, artifactId, channel: 'beta', projectId });
rec('P5-R2-07', 'preflight', '无 upgrade:release 权限预检 403', ['chenchen preflight'], '403', `preflight=${say(pfForbidden)}`, pfForbidden.status === 403 ? 'PASS' : 'FAIL');

/* 6. result 校验与 rolled_back */
const mkDev = (key, channel = 'stable', currentVersion = '', swId = softwareId) => {
  const r = dbRun(`INSERT INTO upgradeDevices (softwareId,deviceKey,name,platform,arch,channel,status,currentVersion,lastSeenAt,createdAt,updatedAt)
                   VALUES (?,?,?, 'windows-x64','x64',?,'active',?,?,?,?)`, swId, key, key, channel, currentVersion, iso, iso, iso);
  const id = Number(r.lastInsertRowid);
  const token = `pmsd_${id}_${crypto.randomBytes(18).toString('base64url')}`;
  dbRun(`INSERT INTO upgradeDeviceTokens (deviceId,kind,tokenHash,tokenPrefix,label,status,expiresAt,createdBy,createdAt,updatedAt)
         VALUES (?, 'access', ?, ?, 'P5R', 'active', '2027-12-31T00:00:00.000Z', 'P5R', ?, ?)`, id, sha256(token), token.slice(0, 8), iso, iso);
  return { id, token };
};
let dev1 = null;
for (let i = 0; i < 100; i += 1) {
  const d = mkDev(`${P}-RES-${i}`);
  const b = Number(BigInt(`0x${sha256(`${P}-RES-${i}:${mainId}`)}`) % 100n);
  if (b < 45) { dev1 = d; break; }
  dbRun('DELETE FROM upgradeDeviceTokens WHERE deviceId=?', d.id); dbRun('DELETE FROM upgradeDevices WHERE id=?', d.id);
}
const dreq = async (p, { method = 'GET', token, body } = {}) => {
  const h = {};
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, json: j };
};
const chk = await dreq('/api/upgrade/check', { token: dev1.token });
const depId = chk.json?.deploymentId;
const noVer = await dreq(`/api/upgrade/deployments/${depId}/result`, { method: 'POST', token: dev1.token, body: { result: 'success' } });
const wrongVer = await dreq(`/api/upgrade/deployments/${depId}/result`, { method: 'POST', token: dev1.token, body: { result: 'success', currentVersion: '10.9.9' } });
const goodVer = await dreq(`/api/upgrade/deployments/${depId}/result`, { method: 'POST', token: dev1.token, body: { result: 'success', currentVersion: '11.0.0' } });
rec('P5-R2-08', 'result', '成功必须带 currentVersion 且必须与目标一致', ['success 无版本', 'success 错误版本', 'success 正确版本'], '400 VALIDATION_ERROR；409 VERSION_MISMATCH；200 succeeded', `none=${say(noVer)}; wrong=${say(wrongVer)} expected=${wrongVer.json?.details?.expected}/actual=${wrongVer.json?.details?.actual}; good=${say(goodVer)}/${goodVer.json?.deployment?.status}`, noVer.status === 400 && wrongVer.status === 409 && code(wrongVer) === 'VERSION_MISMATCH' && goodVer.status === 200 && goodVer.json?.deployment?.status === 'succeeded' ? 'PASS' : 'FAIL');

const dev2Create = await admin.req('POST', '/api/upgrade/devices', { softwareId, deviceKey: `${P}-ROLLBACK`, name: `${P}-ROLLBACK`, platform: 'windows-x64', arch: 'x64', channel: 'stable' });
const dev2Ent = await admin.req('POST', `/api/upgrade/devices/${dev2Create.json?.device?.id}/enrollment-token`, {});
const dev2Enroll = await dreq('/api/upgrade/enroll', { method: 'POST', body: { enrollmentToken: dev2Ent.json?.enrollmentToken, deviceKey: `${P}-ROLLBACK`, platform: 'windows-x64', arch: 'x64' } });
const dev2 = { id: dev2Create.json?.device?.id, token: dev2Enroll.json?.deviceToken };
const chk2 = await dreq('/api/upgrade/check', { token: dev2.token });
const rbResult = await dreq(`/api/upgrade/deployments/${chk2.json?.deploymentId}/result`, { method: 'POST', token: dev2.token, body: { result: 'rolled_back', currentVersion: '10.0.0', errorCode: 'E_RB' } });
const dev2Row = dbGet('SELECT currentVersion FROM upgradeDevices WHERE id=?', dev2.id);
rec('P5-R2-09', '降级', '设备上报 rolled_back 记终态并按目标版本回写', ['result=rolled_back'], '200 deployment=rolled_back；设备版本=目标版本', `enroll=${dev2Enroll.status}; check=${chk2.status}; result=${say(rbResult)}/${rbResult.json?.deployment?.status}; device=${dev2Row?.currentVersion}`, dev2Enroll.status === 201 && chk2.status === 200 && rbResult.status === 200 && rbResult.json?.deployment?.status === 'rolled_back' && dev2Row?.currentVersion === '11.0.0' ? 'PASS' : 'FAIL');

/* 7. completed 指针离线补发 backfill */
const p5s = dbGet("SELECT id FROM controlSoftware WHERE name LIKE 'P5S%' LIMIT 1");
const p5sRelease = dbGet("SELECT id,versionId FROM upgradeReleases WHERE softwareId=? AND status='completed' ORDER BY id DESC LIMIT 1", p5s.id);
const p5sVersion = p5sRelease ? dbGet('SELECT version FROM softwareVersions WHERE id=?', p5sRelease.versionId)?.version : '';
const p5sDev = mkDev(`${P}-BACKFILL`, 'stable', '9.0.0', p5s.id);
const p5sDev2 = mkDev(`${P}-BACKFILL-CUR`, 'stable', p5sVersion, p5s.id);
const bf = await dreq('/api/upgrade/check', { token: p5sDev.token });
const bfCur = await dreq('/api/upgrade/check', { token: p5sDev2.token });
const bfEvent = bf.json?.deploymentId ? dbGet("SELECT payload FROM upgradeEvents WHERE entityType='deployment' AND entityId=? AND type='deployment.offered'", bf.json.deploymentId) : null;
const bfPayload = bfEvent ? JSON.parse(bfEvent.payload || '{}') : {};
rec('P5-R2-10', 'backfill', 'completed 指针为离线设备补发并标记 backfill', ['completed 发布 + 9.0.0 设备 check', '已最新设备 check'], 'updateAvailable=true、backfill=true、事件 payload.backfill=true；最新设备 ALREADY_CURRENT', `check=${bf.status}/${bf.json?.updateAvailable}/bf=${bf.json?.backfill}/${bf.json?.version}; event=${bfPayload.backfill}; current=${bfCur.json?.updateAvailable}/${bfCur.json?.reason}`, bf.status === 200 && bf.json?.updateAvailable === true && bf.json?.backfill === true && bfPayload.backfill === true && bfCur.json?.updateAvailable === false && bfCur.json?.reason === 'ALREADY_CURRENT' ? 'PASS' : 'FAIL');

/* 8. 保留期清理 dry-run / apply */
const oldSha = sha256(`${P}-RETENTION-DELETED`);
const oldRelPath = `p5r-ret/${oldSha}.bin`;
const oldAbs = path.join(ART_ROOT, oldRelPath);
fs.mkdirSync(path.dirname(oldAbs), { recursive: true });
fs.writeFileSync(oldAbs, Buffer.from(`${P}-RETENTION`));
const oldArt = dbRun(`INSERT INTO softwareArtifacts
  (softwareId,versionId,platform,artifactType,fileName,storedPath,sizeBytes,sha256,status,uploadedBy,uploadedAt,deletedAt,retentionUntil,createdAt,updatedAt)
  VALUES (?,?, 'windows-x64','installer','p5r-retention.bin',?,?,?, 'deleted','P5R',?,?,?,?,?)`,
  softwareId, versionId, oldRelPath, fs.statSync(oldAbs).size, oldSha, iso, '2026-01-01T00:00:00.000Z', '2026-06-01T00:00:00.000Z', iso, iso);
const oldId = Number(oldArt.lastInsertRowid);
const futureSha = sha256(`${P}-RETENTION-FUTURE`);
const futureRel = `p5r-ret/${futureSha}.bin`;
const futureAbs = path.join(ART_ROOT, futureRel);
fs.writeFileSync(futureAbs, Buffer.from(`${P}-FUTURE`));
const futureArt = dbRun(`INSERT INTO softwareArtifacts
  (softwareId,versionId,platform,artifactType,fileName,storedPath,sizeBytes,sha256,status,uploadedBy,uploadedAt,deletedAt,retentionUntil,createdAt,updatedAt)
  VALUES (?,?, 'windows-x64','installer','p5r-future.bin',?,?,?, 'deleted','P5R',?,?,?,?,?)`,
  softwareId, versionId, futureRel, 15, futureSha, iso, iso, '2099-01-01T00:00:00.000Z', iso, iso);
const futureId = Number(futureArt.lastInsertRowid);
const auditBefore = dbGet("SELECT COUNT(*) c FROM systemAuditLogs WHERE action='artifact_retention_purge'").c;
const dry = JSON.parse(execFileSync(process.execPath, ['scripts/p5-retention.mjs', '--json'], { cwd: R2, env: { ...process.env }, encoding: 'utf8' }));
const dryExists = fs.existsSync(oldAbs);
const dryRow = dbGet('SELECT id FROM softwareArtifacts WHERE id=?', oldId);
const dryAudit = dbGet("SELECT COUNT(*) c FROM systemAuditLogs WHERE action='artifact_retention_purge'").c;
rec('P5-R2-11', '保留期', '默认 dry-run 只列候选不删文件/不写审计', ['插入到期与未到期软删制品', 'p5-retention --json'], 'dryRun=true；候选含到期不含未到期；文件/行/审计数不变', `dry=${dry.dryRun}; scanned=${dry.scanned}; cand=${dry.candidates?.some((x) => x.id === oldId)}; future=${dry.candidates?.some((x) => x.id === futureId)}; exists=${dryExists}; row=${Boolean(dryRow)}; audits=${auditBefore}->${dryAudit}`, dry.dryRun === true && dry.scanned >= 1 && dry.candidates.some((x) => x.id === oldId) && !dry.candidates.some((x) => x.id === futureId) && dryExists && Boolean(dryRow) && dryAudit === auditBefore ? 'PASS' : 'FAIL');

const applied = JSON.parse(execFileSync(process.execPath, ['scripts/p5-retention.mjs', '--apply', '--json'], { cwd: R2, env: { ...process.env }, encoding: 'utf8' }));
const purgedIds = applied.purged.map((x) => x.id);
const applyRow = dbGet('SELECT id FROM softwareArtifacts WHERE id=?', oldId);
const futureRow = dbGet('SELECT id FROM softwareArtifacts WHERE id=?', futureId);
const applyAudit = dbGet("SELECT COUNT(*) c FROM systemAuditLogs WHERE action='artifact_retention_purge' AND entityId=?", String(oldId)).c;
rec('P5-R2-12', '保留期', '--apply 删除文件/行并逐条写审计，未到期保留', ['p5-retention --apply'], 'purged 含到期；文件与行删除；审计=1；未到期行仍在', `dryRun=${applied.dryRun}; purged=${purgedIds.includes(oldId)}; file=${fs.existsSync(oldAbs)}; row=${Boolean(applyRow)}; audit=${applyAudit}; future=${Boolean(futureRow)}`, applied.dryRun === false && purgedIds.includes(oldId) && !fs.existsSync(oldAbs) && !applyRow && applyAudit === 1 && Boolean(futureRow) ? 'PASS' : 'FAIL');
dbRun('DELETE FROM softwareArtifacts WHERE id=?', futureId);
try { fs.rmSync(futureAbs); } catch { /* ignore */ }

/* 9. NAS 回拷与巡检脚本 */
const nasDir = '/tmp/p5r-nas';
fs.rmSync(nasDir, { recursive: true, force: true });
fs.mkdirSync(nasDir, { recursive: true });
process.env.PMS_ARTIFACT_NAS_DIR = nasDir;
const { resolveArtifactSource, absoluteNasPath } = await import('../p5-r2/server/p5-paths.js');
const { mirrorToNas } = await import('../p5-r2/server/artifact-storage.js');
const nasSha = sha256(`${P}-NAS-ONLY`);
const nasRel = `p5r-nas/${nasSha}.bin`;
const nasAbs = path.join(nasDir, nasRel);
fs.mkdirSync(path.dirname(nasAbs), { recursive: true });
fs.writeFileSync(nasAbs, Buffer.from(`${P}-NAS-ONLY`));
const resolved = resolveArtifactSource(nasRel, { retries: 1, delayMs: 10 });
const mirrorSha = sha256(`${P}-MIRROR`);
const mirrorRel = `p5r-mirror/${mirrorSha}.bin`;
const mirrorLocal = path.join(ART_ROOT, mirrorRel);
fs.mkdirSync(path.dirname(mirrorLocal), { recursive: true });
fs.writeFileSync(mirrorLocal, Buffer.from(`${P}-MIRROR`));
const mirrored = mirrorToNas(mirrorRel);
const nasOk = resolved === nasAbs && mirrored.status === 'done' && fs.existsSync(absoluteNasPath(mirrorRel));
rec('P5-R2-13', 'NAS', '本地缺失回退 NAS、镜像与重试', ['本地缺失 + NAS 副本', 'mirrorToNas'], 'resolve 返回 NAS；mirror=done 且 NAS 有镜像文件', `resolved=${resolved}; mirror=${mirrored.status}; targetExists=${fs.existsSync(absoluteNasPath(mirrorRel))}`, nasOk ? 'PASS' : 'FAIL');

const nasArt = dbRun(`INSERT INTO softwareArtifacts
  (softwareId,versionId,platform,artifactType,fileName,storedPath,nasPath,storageTier,sizeBytes,sha256,status,backupStatus,uploadedBy,uploadedAt,createdAt,updatedAt)
  VALUES (?,?, 'windows-x64','zip','p5r-nas.zip',?,?, 'nas',?,?, 'ready','done','P5R',?,?,?)`,
  softwareId, versionId, nasRel, nasRel, fs.statSync(nasAbs).size, nasSha, iso, iso, iso);
const nasArtId = Number(nasArt.lastInsertRowid);
const otherSigs = dbAll("SELECT id, signature, signatureAlgo FROM softwareArtifacts WHERE status='ready' AND id<>?", nasArtId);
dbRun("UPDATE softwareArtifacts SET signature='', signatureAlgo='none' WHERE status='ready' AND id<>?", nasArtId);
let verifyOk = null; let verifyExit = 0;
try {
  verifyOk = JSON.parse(execFileSync(process.execPath, ['scripts/p5-verify.mjs', '--json', '--retries=1'], { cwd: R2, env: { ...process.env, PMS_ARTIFACT_NAS_DIR: nasDir }, encoding: 'utf8' }));
} catch (error) {
  verifyExit = error.status;
  verifyOk = JSON.parse(String(error.stdout || '{}'));
}
for (const row of otherSigs) dbRun('UPDATE softwareArtifacts SET signature=?, signatureAlgo=? WHERE id=?', row.signature, row.signatureAlgo, row.id);
const nasItem = verifyOk.items.find((x) => x.id === nasArtId);
rec('P5-R2-14', '巡检', 'p5-verify 本地缺失时从 NAS 校验通过', ['artifact 仅 NAS 有副本', 'p5-verify --json'], '退出 0；该制品 exists=true/source=nas/hashOk=true', `exit=${verifyExit}; missing=${verifyOk.missing}; item=${JSON.stringify(nasItem && { exists: nasItem.exists, source: nasItem.source, hashOk: nasItem.hashOk })}`, verifyExit === 0 && nasItem?.exists === true && nasItem?.source === 'nas' && nasItem?.hashOk === true && verifyOk.missing === 0 ? 'PASS' : 'FAIL');

fs.rmSync(nasAbs, { force: true });
let verifyMissing = null;
try {
  verifyMissing = JSON.parse(execFileSync(process.execPath, ['scripts/p5-verify.mjs', '--json', '--retries=0'], { cwd: R2, env: { ...process.env, PMS_ARTIFACT_NAS_DIR: nasDir }, encoding: 'utf8' }));
} catch (error) {
  verifyMissing = JSON.parse(String(error.stdout || '{}'));
  verifyMissing.__exit = error.status;
}
const missItem = verifyMissing.items?.find((x) => x.id === nasArtId);
rec('P5-R2-15', '巡检', '本地与 NAS 均缺失时巡检退出 1 并报告 missing', ['删除 NAS 副本', 'p5-verify --retries=0'], '退出码 1；missing>=1；该制品 missing', `exit=${verifyMissing.__exit}; missing=${verifyMissing.missing}; itemExists=${missItem?.exists}`, verifyMissing.__exit === 1 && verifyMissing.missing >= 1 && missItem?.exists === false ? 'PASS' : 'FAIL');
dbRun('DELETE FROM softwareArtifacts WHERE id=?', nasArtId);

/* 10. completed 发布回滚能力原因 */
const p5sDevObj = dbGet('SELECT id FROM upgradeReleases WHERE id=?', p5sRelease.id);
const p5sDetail = await admin.req('GET', `/api/upgrade/releases/${p5sRelease.id}`);
const compCap = p5sDetail.json?.capabilities;
rec('P5-R2-16', 'capabilities', 'completed 发布禁用回滚并给出原因', ['GET completed 发布详情'], 'rollback=false 且 reasons.rollback 含“已完成”', `status=${p5sDetail.json?.release?.status}; rollback=${compCap?.rollback}; reason=${compCap?.reasons?.rollback}`, p5sDetail.status === 200 && compCap?.rollback === false && String(compCap?.reasons?.rollback || '').includes('已完成') ? 'PASS' : 'FAIL');

fs.writeFileSync('/workspace/pms-28ibeemc/p1-test-runtime/results-p5-round2.json', JSON.stringify(results, null, 2));
const tally = results.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('P5 ROUND2 完成', results.length, JSON.stringify(tally));
