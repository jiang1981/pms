import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3313';
const DB = '/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg/pms.db';
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const P = 'P5S';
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
  async req(m, p, b) {
    const h = {};
    if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    return { status: r.status, json: j };
  }
}
const admin = new C();
let r = await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
if (r.status !== 200) throw new Error('admin login failed');

// 清理 P5S
for (const row of dbAll("SELECT id FROM controlSoftware WHERE name LIKE 'P5S%'")) {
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
dbRun("DELETE FROM tasks WHERE projectId IN (SELECT id FROM projects WHERE code='P5S-PROJ')");
dbRun("DELETE FROM projects WHERE code='P5S-PROJ'");

dbRun(`INSERT INTO projects (code,name,description,goal,owner,status,priority,startDate,endDate,createdAt,updatedAt)
       VALUES ('P5S-PROJ','P5S 仿真项目','','','罗川','completed','P2',?,?,?,?)`, today, '2027-03-31', iso, iso);
const projectId = Number(dbGet("SELECT id FROM projects WHERE code='P5S-PROJ'").id);
dbRun(`INSERT INTO tasks (projectId,title,description,assignee,assignees,priority,estimateDays,startDate,dueDate,progress,confirmedProgress,status,createdAt,updatedAt)
       VALUES (?, 'P5S 任务', '', '陈晨', '["陈晨"]', 'P2', 1, ?, ?, 100, 100, 'done', ?, ?)`, projectId, today, '2027-01-31', iso, iso);

const created = await admin.req('POST', '/api/software', { name: `${P} 仿真上位机`, currentVersion: '10.0.0', status: 'published', owner: '罗川' });
const softwareId = created.json.software.id;
const versionId = created.json.software.versions[0].id;
dbRun('UPDATE softwareVersions SET projectId=? WHERE id=?', projectId, versionId);

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
dbRun('UPDATE appConfig SET value=? WHERE key=?', JSON.stringify({ p5sim: pem }), 'artifactSigningPublicKeys');
const content = Buffer.alloc(64 * 1024, 7);
const signature = crypto.sign('RSA-SHA256', content, privateKey).toString('base64');
const form = new FormData();
form.append('platform', 'windows-x64');
form.append('artifactType', 'installer');
form.append('signature', signature);
form.append('signatureAlgo', 'rsa-sha256');
form.append('signerKeyId', 'p5sim');
form.append('file', new Blob([content]), 'pms-sim.exe');
const up = await fetch(`${BASE}/api/software/${softwareId}/versions/${versionId}/artifacts`, {
  method: 'POST',
  headers: { cookie: [...admin.c].map(([k, v]) => `${k}=${v}`).join('; '), 'x-pms-csrf': admin.s },
  body: form
});
const upJson = await up.json();
const artifactId = upJson.artifact?.id;
if (up.status !== 201) throw new Error(`upload failed ${up.status} ${JSON.stringify(upJson)}`);

const release = dbRun(`INSERT INTO upgradeReleases
  (code,softwareId,versionId,artifactId,platform,channel,kind,allowDowngrade,strategy,rolloutConfig,rolloutPercent,approvedMaxPercent,status,projectId,projectGate,mandatory,minVersion,releaseNotes,approvalSnapshot,startedAt,createdBy,createdAt,updatedAt)
  VALUES ('P5S-UR-1',?,?,?, 'windows-x64','stable','normal',0,'percentage','{"maxPercent":100}',100,100,'deploying',?, '{}',0,'','','{}',?, 'admin',?,?)`,
  softwareId, versionId, artifactId, projectId, iso, iso, iso);
const releaseId = Number(release.lastInsertRowid);
dbRun(`INSERT INTO upgradeChannelVersions (softwareId,channel,platform,releaseId,versionId,artifactId,status,activatedAt,createdAt,updatedAt,createdBy)
       VALUES (?, 'stable','windows-x64',?,?,?, 'active', ?,?,?, 'admin')`, softwareId, releaseId, versionId, artifactId, iso, iso, iso);

/* 100 台设备：60 在线、25 离线、15 stale */
const old = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const devices = [];
for (let i = 0; i < 100; i += 1) {
  const key = `${P}-DEV-${String(i + 1).padStart(3, '0')}`;
  const lastSeen = i < 60 ? iso : i < 85 ? old(30) : old(10 * 24 * 60);
  const row = dbRun(`INSERT INTO upgradeDevices (softwareId,deviceKey,name,platform,arch,osVersion,channel,status,currentVersion,lastSeenAt,createdAt,updatedAt)
                     VALUES (?,?,?, 'windows-x64','x64','', 'stable','active','', ?, ?, ?)`, softwareId, key, key, lastSeen, iso, iso);
  const id = Number(row.lastInsertRowid);
  const token = `pmsd_${id}_${crypto.randomBytes(18).toString('base64url')}`;
  dbRun(`INSERT INTO upgradeDeviceTokens (deviceId,kind,tokenHash,tokenPrefix,label,status,expiresAt,createdBy,createdAt,updatedAt)
         VALUES (?, 'access', ?, ?, 'P5S', 'active', '2027-12-31T00:00:00.000Z', 'P5S', ?, ?)`, id, sha256(token), token.slice(0, 8), iso, iso);
  devices.push({ id, key, token, group: i < 60 ? 'online' : i < 85 ? 'offline' : 'stale', lastSeen });
}

const dreq = async (p, { method = 'GET', token, body, range } = {}) => {
  const h = {};
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  if (range) h.range = range;
  const res = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null; try { json = JSON.parse(buf.toString()); } catch { json = null; }
  return { status: res.status, json, buf, headers: res.headers };
};

const checks = await Promise.all(devices.map((d) => dreq('/api/upgrade/check', { token: d.token })));
const offered = checks.filter((x) => x.status === 200 && x.json?.updateAvailable);
const depIds = new Set(offered.map((x) => x.json.deploymentId));
rec('P5-S01', '100 台', '100 台设备并发 check 全部命中且部署唯一', ['100 并发 GET check'], '100/100 updateAvailable；deploymentId 唯一；bucket 稳定', `ok=${offered.length}/100; uniqueDep=${depIds.size}; bucketSample=${offered.slice(0, 5).map((x) => x.json.bucket).join(',')}`, offered.length === 100 && depIds.size === 100 ? 'PASS' : 'FAIL');

const hbStart = Date.now();
const heartbeats = await Promise.all(devices.map((d) => dreq('/api/upgrade/heartbeat', { method: 'POST', token: d.token, body: { currentVersion: '9.0.0', osVersion: 'Windows 10', arch: 'x64', stage: 'idle' } })));
const hbMs = Date.now() - hbStart;
const hbOk = heartbeats.filter((x) => x.status === 200).length;
// 恢复离线/stale 的时间戳，构造覆盖分母
for (const d of devices) if (d.group !== 'online') dbRun('UPDATE upgradeDevices SET lastSeenAt=? WHERE id=?', d.lastSeen, d.id);
const durations = heartbeats.map((x) => x.status);
rec('P5-S02', '100 台', '100 台并发心跳成功且耗时可控', ['100 并发 POST heartbeat'], '100/100 200；总耗时 < 10s', `ok=${hbOk}/100; totalMs=${hbMs}; statuses=${durations.join(',')}`, hbOk === 100 && hbMs < 10000 ? 'PASS' : 'FAIL');

const online = devices.filter((d) => d.group === 'online');
const downloads = await Promise.all(online.map((d) => dreq(`/api/upgrade/download/${artifactId}`, { token: d.token })));
const dlOk = downloads.filter((x) => x.status === 200 && sha256(x.buf) === sha256(content)).length;
rec('P5-S03', '100 台', '60 台在线设备并发下载 64KB 制品校验一致', ['60 并发 GET download'], '60/60 200 且 SHA-256 一致', `ok=${dlOk}/60; sizes=${[...new Set(downloads.map((x) => x.buf.length))].join(',')}`, dlOk === 60 ? 'PASS' : 'FAIL');

const resultsArr = [];
for (let i = 0; i < online.length; i += 1) {
  const d = online[i];
  const deploy = checks[devices.indexOf(d)].json.deploymentId;
  const ok = i < 57;
  resultsArr.push(await dreq(`/api/upgrade/deployments/${deploy}/result`, { method: 'POST', token: d.token, body: ok ? { result: 'success', currentVersion: '10.0.0' } : { result: 'failed', errorCode: `E_SIM_${i % 3}`, errorMessage: 'P5S 仿真失败' } }));
}
const resOk = resultsArr.filter((x) => x.status === 200).length;
const depStatus = dbAll(`SELECT status, COUNT(*) c FROM upgradeDeployments WHERE releaseId=? GROUP BY status`, releaseId);
const statusMap = Object.fromEntries(depStatus.map((x) => [x.status, x.c]));
rec('P5-S04', '100 台', '57 成功/3 失败结果上报', ['60 台 result success/failed'], '60/60 200；deployment succeeded=57 failed=3', `ok=${resOk}/60; status=${JSON.stringify(statusMap)}`, resOk === 60 && statusMap.succeeded === 57 && statusMap.failed === 3 ? 'PASS' : 'FAIL');

const cov = await admin.req('GET', `/api/upgrade/releases/${releaseId}/coverage`);
const cs = cov.json?.summary || {};
rec('P5-S05', '覆盖', '覆盖率分母剔除离线/stale，online=60', ['GET coverage'], 'eligible=60；offline=25；stale=15；succeeded=57；coverage=0.95；devices=60', `status=${cov.status}; eligible=${cs.eligible}; succ=${cs.succeeded}; failed=${cs.failed}; offline=${cs.offline}; stale=${cs.stale}; coverage=${cs.coverage}; devices=${cov.json?.devices?.length}; buckets=${JSON.stringify(cov.json?.buckets?.map((b) => b.devices))}`, cov.status === 200 && cs.eligible === 60 && cs.offline === 25 && cs.stale === 15 && cs.succeeded === 57 && cs.failed === 3 && Math.abs(cs.coverage - 0.95) < 1e-9 && cov.json.devices.length === 60 ? 'PASS' : 'FAIL');

const relAfter = dbGet('SELECT status,completedAt FROM upgradeReleases WHERE id=?', releaseId);
rec('P5-S06', '覆盖', '100% 放量且覆盖 95% 自动完成', ['57/60 成功触发 maybeCompleteRelease'], 'status=completed；completedAt 非空', `status=${relAfter?.status}; completedAt=${Boolean(relAfter?.completedAt)}`, relAfter?.status === 'completed' && Boolean(relAfter?.completedAt) ? 'PASS' : 'FAIL');

const offlineDev = devices.find((d) => d.group === 'offline');
const reOnline = await dreq('/api/upgrade/heartbeat', { method: 'POST', token: offlineDev.token, body: { currentVersion: '9.0.0' } });
const cov2 = await admin.req('GET', `/api/upgrade/releases/${releaseId}/coverage`);
const cs2 = cov2.json?.summary || {};
rec('P5-S07', '覆盖', '离线设备重新上线进入分母', ['离线设备 heartbeat 后 coverage'], 'offline 25→24；eligible 60→61', `hb=${reOnline.status}; offline=${cs2.offline}; eligible=${cs2.eligible}; coverage=${cs2.coverage}`, reOnline.status === 200 && cs2.offline === 24 && cs2.eligible === 61 ? 'PASS' : 'FAIL');

const afterComplete = await dreq('/api/upgrade/check', { token: devices[0].token });
rec('P5-S08', '100 台', 'completed 后 check 不再 offer', ['发布 completed 后 GET check'], 'updateAvailable=false', `check=${afterComplete.json?.updateAvailable}/${afterComplete.json?.reason}`, afterComplete.status === 200 && afterComplete.json?.updateAvailable === false ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p5-100dev.json`, JSON.stringify(results, null, 2));
const tally = results.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('P5 100DEV 完成', results.length, JSON.stringify(tally));
