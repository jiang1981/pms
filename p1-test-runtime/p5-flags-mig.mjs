import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const CWD = '/workspace/pms-28ibeemc/p5-r2';
const RT = '/workspace/pms-28ibeemc/p1-test-runtime';
const SRC = `${RT}/data-p5`;
const DATA = `${RT}/data-p5-flags`;
const OUT = RT;
const DB = `${DATA}/pms.db`;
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

// 复制主库（先 checkpoint 保证一致）
{
  const d = new DatabaseSync(SRC + '/pms.db');
  try { d.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } finally { d.close(); }
}
fs.rmSync(DATA, { recursive: true, force: true });
fs.cpSync(SRC, DATA, { recursive: true });

class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b, opts = {}) {
    const h = { ...(opts.headers || {}) };
    if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(`http://127.0.0.1:${this.port}${p}`, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    return { status: r.status, json: j, text };
  }
}
let child = null;
async function start(port, env = {}) {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise((r) => child.once('exit', r)); }
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: CWD,
    env: { ...process.env, PMS_DATA_DIR: DATA, PORT: String(port), PMS_P3_SCHEDULER: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume(); child.stderr.resume();
  for (let i = 0; i < 300; i += 1) {
    if (child.exitCode !== null) throw new Error(`server exit ${child.exitCode}`);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) break; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  const c = new C(); c.port = port;
  const login = await c.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
  if (login.status !== 200) throw new Error(`login failed ${login.status}`);
  return c;
}
async function stop() {
  if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise((r) => child.once('exit', r)); }
  child = null;
}
const dreq = async (port, p, { method = 'GET', token, body, range } = {}) => {
  const h = {};
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  if (range) h.range = range;
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  let j = null; try { j = JSON.parse(buf.toString()); } catch { j = null; }
  return { status: r.status, json: j, buf, headers: r.headers };
};

const p5s = dbGet("SELECT id FROM controlSoftware WHERE name LIKE 'P5S%' LIMIT 1");
const p5sVersion = p5s ? dbGet('SELECT id FROM softwareVersions WHERE softwareId=? ORDER BY id LIMIT 1', p5s.id) : null;
const p5sArtifact = p5sVersion ? dbGet("SELECT id,sha256 FROM softwareArtifacts WHERE versionId=? AND status='ready' AND signature IS NOT NULL AND signature!='' LIMIT 1", p5sVersion.id) : null;
const unfin = dbGet("SELECT id FROM projects WHERE code='P5T-UNFIN'");

/* ---------------- 迁移幂等 ---------------- */
const countSnapshot = () => {
  const tables = ['softwareArtifacts', 'upgradeReleases', 'upgradeChannelVersions', 'upgradeDevices', 'upgradeDeviceTokens', 'upgradeDeviceGroups', 'upgradeDeviceGroupMembers', 'upgradeDeployments', 'upgradeEvents'];
  const counts = Object.fromEntries(tables.map((t) => [t, Number(dbGet(`SELECT COUNT(*) c FROM ${t}`).c)]));
  counts.config = Number(dbGet("SELECT COUNT(*) c FROM appConfig WHERE key LIKE 'upgrade%' OR key LIKE 'artifact%' OR key LIKE 'device%'").c);
  counts.steps = Number(dbGet("SELECT COUNT(*) c FROM approvalFlowSteps WHERE flowKey='upgradePublish'").c);
  counts.meta = Number(dbGet("SELECT COUNT(*) c FROM schemaMeta WHERE key LIKE 'p5.%'").c);
  return counts;
};
await start(3431);
const c1 = countSnapshot();
const backupDir = `${DATA}/backups`;
const backups = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).filter((f) => f.startsWith('pms-pre-p0-')) : [];
const integrity = dbGet('PRAGMA integrity_check');
await stop();
await start(3431);
const c2 = countSnapshot();
const same = JSON.stringify(c1) === JSON.stringify(c2);
rec('P5-M01', '迁移', '二次启动迁移幂等、计数一致、备份可用', ['首次启动计数', '二次启动计数', 'backups + integrity_check'], '两次计数完全一致；存在 pre-p0 备份；integrity=ok', `same=${same}; meta=${c2.meta}; tables=${c2.softwareArtifacts}/${c2.upgradeReleases}/${c2.upgradeDevices}; backups=${backups.length}; integrity=${integrity?.integrity_check}`, same && c2.meta === 4 && backups.length > 0 && integrity?.integrity_check === 'ok' ? 'PASS' : 'FAIL');

/* ---------------- 开关 ---------------- */
let c = await start(3432, { PMS_P5_ARTIFACT: '0' });
const artList = await c.req('GET', `/api/software/${p5s.id}/versions/${p5sVersion.id}/artifacts`);
const artDl = await c.req('GET', `/api/artifacts/${p5sArtifact.id}/download`);
rec('P5-F01', '开关', 'PMS_P5_ARTIFACT=0 制品接口 404', ['GET artifacts/download'], '404 ARTIFACT_DISABLED', `list=${artList.status}/${artList.json?.code}; download=${artDl.status}`, artList.status === 404 && artList.json?.code === 'ARTIFACT_DISABLED' ? 'PASS' : 'FAIL');
await stop();

c = await start(3433, { PMS_P5_RELEASE: '0' });
const relList = await c.req('GET', '/api/upgrade/releases');
const relDetail = await c.req('GET', `/api/upgrade/releases/${dbGet('SELECT id FROM upgradeReleases LIMIT 1')?.id}`);
rec('P5-F02', '开关', 'PMS_P5_RELEASE=0 发布列表 404', ['GET releases'], '404 RELEASE_DISABLED', `list=${relList.status}/${relList.json?.code}`, relList.status === 404 && relList.json?.code === 'RELEASE_DISABLED' ? 'PASS' : 'FAIL');
const relBadId = await c.req('GET', '/api/upgrade/releases/not-a-number');
rec('P5-F02b', '开关', 'PMS_P5_RELEASE=0 详情 404 且非数字 ID 404', ['GET releases/:id', 'GET releases/not-a-number'], '详情 404 RELEASE_DISABLED；非数字 404 RELEASE_DISABLED', `detail=${relDetail.status}/${relDetail.json?.code || 'OK'}; bad=${relBadId.status}/${relBadId.json?.code || 'OK'}`, relDetail.status === 404 && relDetail.json?.code === 'RELEASE_DISABLED' && relBadId.status === 404 ? 'PASS' : 'FAIL');
await stop();

c = await start(3434, { PMS_P5_UPGRADE: '0' });
const devRow = dbRun(`INSERT INTO upgradeDevices (softwareId,deviceKey,name,platform,arch,channel,status,currentVersion,lastSeenAt,createdAt,updatedAt)
                      VALUES (?, 'P5F-UPG-DEV', 'P5F', 'windows-x64', 'x64', 'stable', 'active', '', ?, ?, ?)`, p5s.id, iso, iso, iso);
const upgDev = Number(devRow.lastInsertRowid);
const upgToken = `pmsd_${upgDev}_${crypto.randomBytes(18).toString('base64url')}`;
dbRun(`INSERT INTO upgradeDeviceTokens (deviceId,kind,tokenHash,tokenPrefix,label,status,expiresAt,createdBy,createdAt,updatedAt)
       VALUES (?, 'access', ?, ?, 'P5F', 'active', '2027-12-31T00:00:00.000Z', 'P5F', ?, ?)`, upgDev, sha256(upgToken), upgToken.slice(0, 8), iso, iso);
const upgCheck = await dreq(3434, '/api/upgrade/check', { token: upgToken });
const upgHb = await dreq(3434, '/api/upgrade/heartbeat', { method: 'POST', token: upgToken, body: { currentVersion: '1.0.0' } });
rec('P5-F03', '开关', 'PMS_P5_UPGRADE=0 设备侧 404', ['check', 'heartbeat'], '404 UPGRADE_DISABLED', `check=${upgCheck.status}/${upgCheck.json?.code}; hb=${upgHb.status}`, upgCheck.status === 404 && upgCheck.json?.code === 'UPGRADE_DISABLED' && upgHb.status === 404 ? 'PASS' : 'FAIL');
await stop();

c = await start(3435, { PMS_P5_DEVICE_TOKENS: '0' });
const ent = await c.req('POST', `/api/upgrade/devices/${upgDev}/enrollment-token`, {});
const existingCheck = await dreq(3435, '/api/upgrade/check', { token: upgToken });
const enrollOff = await dreq(3435, '/api/upgrade/enroll', { method: 'POST', body: { enrollmentToken: 'pmse_x', deviceKey: 'P5F-UPG-DEV', platform: 'windows-x64' } });
rec('P5-F04', '开关', 'PMS_P5_DEVICE_TOKENS=0 停止签发但旧令牌有效', ['签发 enrollment', '旧 token check', 'enroll'], '签发/enroll 404 DEVICE_TOKENS_DISABLED；旧 token 仍可用', `issue=${ent.status}/${ent.json?.code}; check=${existingCheck.status}; enroll=${enrollOff.status}/${enrollOff.json?.code}`, ent.status === 404 && ent.json?.code === 'DEVICE_TOKENS_DISABLED' && existingCheck.status === 200 && enrollOff.status === 404 && enrollOff.json?.code === 'DEVICE_TOKENS_DISABLED' ? 'PASS' : 'FAIL');
await stop();

c = await start(3436, { PMS_P5_APPROVAL: '0' });
const offRel = await c.req('POST', '/api/upgrade/releases', { softwareId: p5s.id, versionId: p5sVersion.id, artifactId: p5sArtifact.id, channel: 'canary', projectId: unfin?.id || null, rolloutConfig: { maxPercent: 100 } });
const offSub = offRel.status === 201 ? await c.req('POST', `/api/upgrade/releases/${offRel.json.release.id}/submit`, {}) : null;
rec('P5-F05', '开关', 'PMS_P5_APPROVAL=0 提交直接 503', ['创建发布', 'submit'], 'create 201；submit 503 APPROVAL_DISABLED', `create=${offRel.status}; submit=${offSub?.status}/${offSub?.json?.code}`, offRel.status === 201 && offSub?.status === 503 && offSub?.json?.code === 'APPROVAL_DISABLED' ? 'PASS' : 'FAIL');
await stop();

c = await start(3437, { PMS_P5_RANGE: '0' });
// 种子 canary 部署与设备
const flagRelease = dbRun(`INSERT INTO upgradeReleases
  (code,softwareId,versionId,artifactId,platform,channel,kind,allowDowngrade,strategy,rolloutConfig,rolloutPercent,approvedMaxPercent,status,projectId,projectGate,mandatory,minVersion,releaseNotes,approvalSnapshot,startedAt,createdBy,createdAt,updatedAt)
  VALUES ('P5F-RANGE-REL',?,?,?, 'windows-x64','canary','normal',0,'percentage','{"maxPercent":100}',100,100,'deploying',NULL, '{}',0,'','','{}',?, 'admin',?,?)`,
  p5s.id, p5sVersion.id, p5sArtifact.id, iso, iso, iso);
const flagReleaseId = Number(flagRelease.lastInsertRowid);
dbRun("UPDATE upgradeChannelVersions SET status='superseded' WHERE softwareId=? AND channel='canary' AND platform='windows-x64' AND status='active'", p5s.id);
dbRun(`INSERT INTO upgradeChannelVersions (softwareId,channel,platform,releaseId,versionId,artifactId,status,activatedAt,createdAt,updatedAt,createdBy)
       VALUES (?, 'canary','windows-x64',?,?,?, 'active', ?,?,?, 'admin')`, p5s.id, flagReleaseId, p5sVersion.id, p5sArtifact.id, iso, iso, iso);
const rangeDevRow = dbRun(`INSERT INTO upgradeDevices (softwareId,deviceKey,name,platform,arch,channel,status,currentVersion,lastSeenAt,createdAt,updatedAt)
                           VALUES (?, 'P5F-RANGE-DEV', 'P5F', 'windows-x64', 'x64', 'canary', 'active', '', ?, ?, ?)`, p5s.id, iso, iso, iso);
const rangeDev = Number(rangeDevRow.lastInsertRowid);
const rangeToken = `pmsd_${rangeDev}_${crypto.randomBytes(18).toString('base64url')}`;
dbRun(`INSERT INTO upgradeDeviceTokens (deviceId,kind,tokenHash,tokenPrefix,label,status,expiresAt,createdBy,createdAt,updatedAt)
       VALUES (?, 'access', ?, ?, 'P5F', 'active', '2027-12-31T00:00:00.000Z', 'P5F', ?, ?)`, rangeDev, sha256(rangeToken), rangeToken.slice(0, 8), iso, iso);
const rangeCheck = await dreq(3437, '/api/upgrade/check', { token: rangeToken });
const rangeDl = await dreq(3437, `/api/upgrade/download/${p5sArtifact.id}`, { token: rangeToken, range: 'bytes=0-9' });
rec('P5-F06', '开关', 'PMS_P5_RANGE=0 忽略 Range 返回全文件', ['Range 0-9 下载'], '200 且 Content-Length=全文件', `check=${rangeCheck.status}; dl=${rangeDl.status}/${rangeDl.headers.get('content-length')}; cr=${rangeDl.headers.get('content-range')}`, rangeDl.status === 200 && Number(rangeDl.headers.get('content-length')) === rangeDl.buf.length && rangeDl.buf.length > 10 ? 'PASS' : 'FAIL');
await stop();

c = await start(3438, { PMS_P5_AUTO_PAUSE: '0' });
const apRelease = dbRun(`INSERT INTO upgradeReleases
  (code,softwareId,versionId,artifactId,platform,channel,kind,allowDowngrade,strategy,rolloutConfig,rolloutPercent,approvedMaxPercent,status,projectId,projectGate,mandatory,minVersion,releaseNotes,approvalSnapshot,startedAt,createdBy,createdAt,updatedAt)
  VALUES ('P5F-AP-REL',?,?,?, 'windows-x64','beta','normal',0,'percentage','{"maxPercent":100}',100,100,'deploying',NULL, '{}',0,'','','{}',?, 'admin',?,?)`,
  p5s.id, p5sVersion.id, p5sArtifact.id, iso, iso, iso);
const apReleaseId = Number(apRelease.lastInsertRowid);
const apDevs = [];
for (let i = 0; i < 21; i += 1) {
  const row = dbRun(`INSERT INTO upgradeDevices (softwareId,deviceKey,name,platform,arch,channel,status,currentVersion,lastSeenAt,createdAt,updatedAt)
                     VALUES (?, ?, ?, 'windows-x64','x64','beta','active','', ?, ?, ?)`, p5s.id, `P5F-AP-${i}`, `P5F-AP-${i}`, iso, iso, iso);
  apDevs.push(Number(row.lastInsertRowid));
}
for (let i = 0; i < 20; i += 1) {
  dbRun(`INSERT INTO upgradeDeployments (releaseId,deviceId,attempt,fromVersion,toVersion,artifactId,bucket,status,errorCode,createdAt,updatedAt)
         VALUES (?,?,1,'','10.0.0',?,0,?,?,?,?)`, apReleaseId, apDevs[i], p5sArtifact.id, i < 15 ? 'succeeded' : 'failed', i < 15 ? '' : 'E_AP', iso, iso);
}
const apToken = `pmsd_${apDevs[20]}_${crypto.randomBytes(18).toString('base64url')}`;
dbRun(`INSERT INTO upgradeDeviceTokens (deviceId,kind,tokenHash,tokenPrefix,label,status,expiresAt,createdBy,createdAt,updatedAt)
       VALUES (?, 'access', ?, ?, 'P5F', 'active', '2027-12-31T00:00:00.000Z', 'P5F', ?, ?)`, apDevs[20], sha256(apToken), apToken.slice(0, 8), iso, iso);
dbRun(`INSERT INTO upgradeDeployments (releaseId,deviceId,attempt,fromVersion,toVersion,artifactId,bucket,status,createdAt,updatedAt)
       VALUES (?,?,1,'','10.0.0',?,0,'offered',?,?)`, apReleaseId, apDevs[20], p5sArtifact.id, iso, iso);
const apDep = dbGet('SELECT id FROM upgradeDeployments WHERE releaseId=? AND deviceId=?', apReleaseId, apDevs[20]).id;
const apFail = await dreq(3438, `/api/upgrade/deployments/${apDep}/result`, { method: 'POST', token: apToken, body: { result: 'failed', errorCode: 'E_AP' } });
const apStatus = dbGet('SELECT status FROM upgradeReleases WHERE id=?', apReleaseId);
const spike = dbGet("SELECT COUNT(*) c FROM upgradeEvents WHERE entityType='release' AND entityId=? AND type='release.failure_spike'", apReleaseId);
rec('P5-F07', '开关', 'PMS_P5_AUTO_PAUSE=0 只告警不暂停', ['15 成功 6 失败（28.6%）'], 'status=deploying；autoPaused=false；failure_spike 事件存在', `result=${apFail.status}; autoPaused=${apFail.json?.autoPaused}; status=${apStatus?.status}; spike=${spike.c}`, apStatus?.status === 'deploying' && apFail.json?.autoPaused === false && spike.c > 0 ? 'PASS' : 'FAIL');
await stop();

c = await start(3439, { PMS_P5_ROLLBACK: '0' });
const rbRel = dbRun(`INSERT INTO upgradeReleases
  (code,softwareId,versionId,artifactId,platform,channel,kind,allowDowngrade,strategy,rolloutConfig,rolloutPercent,approvedMaxPercent,status,projectId,projectGate,mandatory,minVersion,releaseNotes,approvalSnapshot,startedAt,createdBy,createdAt,updatedAt)
  VALUES ('P5F-RB-REL',?,?,?, 'windows-x64','stable','normal',0,'percentage','{"maxPercent":100}',100,100,'deploying',NULL, '{}',0,'','','{}',?, 'admin',?,?)`,
  p5s.id, p5sVersion.id, p5sArtifact.id, iso, iso, iso);
const rbId = Number(rbRel.lastInsertRowid);
const rb = await c.req('POST', `/api/upgrade/releases/${rbId}/rollback`, {});
rec('P5-F08', '开关', 'PMS_P5_ROLLBACK=0 回滚 404', ['POST rollback'], '404 ROLLBACK_DISABLED', `rollback=${rb.status}/${rb.json?.code}`, rb.status === 404 && rb.json?.code === 'ROLLBACK_DISABLED' ? 'PASS' : 'FAIL');
await stop();

c = await start(3440, { PMS_P5_GATE: 'off' });
dbRun("UPDATE upgradeReleases SET status='completed' WHERE softwareId=? AND channel='stable' AND status IN ('approved','deploying','paused')", p5s.id);
const offGateRel = await c.req('POST', '/api/upgrade/releases', { softwareId: p5s.id, versionId: p5sVersion.id, artifactId: p5sArtifact.id, channel: 'stable', projectId: unfin?.id || null, rolloutConfig: { maxPercent: 100 } });
const offGateSub = offGateRel.status === 201 ? await c.req('POST', `/api/upgrade/releases/${offGateRel.json.release.id}/submit`, {}) : null;
rec('P5-F09', '开关', 'PMS_P5_GATE=off 跳过项目门禁但仍校验制品/签名', ['未完成项目 + 已签名 stable 发布 submit'], '202 提交成功（项目门禁关闭）', `create=${offGateRel.status}; gateErrors=${JSON.stringify(offGateRel.json?.release?.projectGate?.errors?.map((x) => x.code))}; submit=${offGateSub?.status}`, offGateRel.status === 201 && offGateSub?.status === 202 ? 'PASS' : 'FAIL');
await stop();

/* ---------------- 回滚脚本 ---------------- */
const runScript = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, ['scripts/rollback-p5.mjs', ...args], { cwd: CWD, env: { ...process.env, PMS_DATA_DIR: DATA }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (x) => { out += x; }); p.stderr.on('data', (x) => { out += x; });
  p.on('exit', (code) => resolve({ code, out }));
});
const refused = await runScript([]);
const forced = await runScript(['--force']);
const flagsFile = `${DATA}/p5-flags.json`;
const flags = fs.existsSync(flagsFile) ? JSON.parse(fs.readFileSync(flagsFile, 'utf8')) : {};
const exportsDir = `${DATA}/exports`;
const exportsList = fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir).filter((f) => f.startsWith('p5-rollback-')) : [];
rec('P5-R01', '回滚脚本', '有灰度发布时拒绝执行，--force 导出并关闭开关', ['rollback-p5', 'rollback-p5 --force'], '无 force 退出码 3；force 退出 0；导出 JSON；flags 关闭 ARTIFACT/RELEASE/UPGRADE', `refused=${refused.code}; forced=${forced.code}; exports=${exportsList.length}; flags=${JSON.stringify({ a: flags.PMS_P5_ARTIFACT, r: flags.PMS_P5_RELEASE, u: flags.PMS_P5_UPGRADE })}`, refused.code === 3 && forced.code === 0 && exportsList.length > 0 && flags.PMS_P5_ARTIFACT === false && flags.PMS_P5_RELEASE === false && flags.PMS_P5_UPGRADE === false ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p5-flags.json`, JSON.stringify(results, null, 2));
const tally = results.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('P5 FLAGS/MIG 完成', results.length, JSON.stringify(tally));
