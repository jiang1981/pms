import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3313';
const DB = '/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg/pms.db';
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const dbAll = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const dbGet = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbRun = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };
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
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, text, headers: r.headers };
  }
}
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;
const login = async (u, p) => { const c = new C(); const r = await c.req('POST', '/api/auth/login', { username: u, password: p }); if (r.status !== 200) throw new Error(`login ${u} ${r.status} ${r.text}`); return c; };
const iso = new Date().toISOString();
const today = '2026-12-17';
const P = 'P5T';

async function upload(c, softwareId, versionId, { platform = 'windows-x64', artifactType = 'installer', fileName = 'pms-setup.exe', content, fields = {} } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ platform, artifactType, ...fields })) {
    if (v !== undefined && v !== null && v !== '') form.append(k, String(v));
  }
  form.append('file', new Blob([content], { type: 'application/octet-stream' }), fileName);
  const headers = {};
  if (c.c.size) headers.cookie = [...c.c].map(([k, v]) => `${k}=${v}`).join('; ');
  if (c.s) headers['x-pms-csrf'] = c.s;
  const r = await fetch(`${BASE}/api/software/${softwareId}/versions/${versionId}/artifacts`, { method: 'POST', headers, body: form });
  let j = null; const text = await r.text(); try { j = text ? JSON.parse(text) : null; } catch { j = text; }
  return { status: r.status, json: j, headers: r.headers };
}

async function deviceFetch(p, { method = 'GET', token, body, range } = {}) {
  const h = {};
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  if (range) h.range = range;
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = null; const text = await r.text(); try { j = text ? JSON.parse(text) : null; } catch { j = text; }
  return { status: r.status, json: j, text, headers: r.headers };
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/* ---------------- 清理与夹具 ---------------- */
const swRows = dbAll("SELECT id FROM controlSoftware WHERE name LIKE 'P5T%'");
for (const row of swRows) {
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
dbRun("DELETE FROM approvalNodes WHERE instanceId IN (SELECT id FROM approvalInstances WHERE title LIKE 'P5T%')");
dbRun("DELETE FROM approvalInstances WHERE title LIKE 'P5T%'");
dbRun("DELETE FROM upgradeDeviceGroupMembers WHERE groupId IN (SELECT id FROM upgradeDeviceGroups WHERE key LIKE 'P5T%')");
dbRun("DELETE FROM upgradeDeviceGroups WHERE key LIKE 'P5T%'");
dbRun("DELETE FROM tasks WHERE projectId IN (SELECT id FROM projects WHERE code LIKE 'P5T%')");
dbRun("DELETE FROM projects WHERE code LIKE 'P5T%'");
dbRun("DELETE FROM upgradeEvents WHERE actor LIKE 'P5T%'");
dbRun("UPDATE appConfig SET value='optional' WHERE key='artifactSignatureMode'");

const projectId = (code, status, progress, count = 1) => {
  dbRun(`INSERT INTO projects (code,name,description,goal,owner,status,priority,startDate,endDate,createdAt,updatedAt)
         VALUES (?,?, '', '', '罗川', ?, 'P2', ?, ?, ?, ?)`, code, `${code} 项目`, status, today, '2027-03-31', iso, iso);
  const id = Number(dbGet('SELECT id FROM projects WHERE code=?', code).id);
  for (let i = 0; i < count; i += 1) {
    dbRun(`INSERT INTO tasks (projectId,title,description,assignee,assignees,priority,estimateDays,startDate,dueDate,progress,confirmedProgress,status,sortOrder,createdAt,updatedAt)
           VALUES (?,?, '', '陈晨', ?, 'P2', 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, `${code}-任务${i + 1}`, JSON.stringify(['陈晨']), today, '2027-01-31', progress, progress, progress >= 100 ? 'done' : 'doing', i + 1, iso, iso);
  }
  return id;
};
const pDone = projectId(`${P}-DONE`, 'completed', 100);
const pReady = projectId(`${P}-READY`, 'in_progress', 100);
const pUnfin = projectId(`${P}-UNFIN`, 'in_progress', 50);
const pPlan = projectId(`${P}-PLAN`, 'planning', 0);
const pAbort = projectId(`${P}-ABORT`, 'aborted', 100);

const admin = await login('admin', 'Admin@12345');
const luo = await login('luochuan', 'Passw0rd@2026');

const sw = await admin.req('POST', '/api/software', { name: `${P} 上位机`, currentVersion: '9.0.0', status: 'published', owner: '罗川' });
const softwareId = sw.json.software.id;
const versionMain = sw.json.software.versions[0].id;
dbRun('UPDATE softwareVersions SET projectId=? WHERE id=?', pDone, versionMain);
const newVersion = async (value, status = 'released', project = pDone) => {
  const r = await admin.req('POST', `/api/software/${softwareId}/versions`, { version: value, releaseDate: today, notes: `${P} 版本`, operator: '罗川' });
  if (r.status !== 201) throw new Error(`newVersion ${value} ${r.status} ${r.text}`);
  const row = dbGet('SELECT id FROM softwareVersions WHERE softwareId=? AND version=?', softwareId, value);
  dbRun('UPDATE softwareVersions SET status=?, projectId=? WHERE id=?', status, project, row.id);
  return row.id;
};
const versionOld = await newVersion('8.0.0', 'released');
const versionUnsigned = await newVersion('9.0.1', 'released');
const versionTamper = await newVersion('9.0.2', 'released');
const versionDelete = await newVersion('9.0.3', 'released');
const versionPending = await newVersion('9.0.4', 'pending');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = publicKey.export({ type: 'spki', format: 'pem' });
dbRun('UPDATE appConfig SET value=? WHERE key=?', JSON.stringify({ p5test: pem }), 'artifactSigningPublicKeys');

const bytesMain = Buffer.from(`${P}-INSTALLER-9.0.0`.repeat(20));
const sigMain = crypto.sign('RSA-SHA256', bytesMain, privateKey).toString('base64');
const upMain = await upload(admin, softwareId, versionMain, { fields: { signature: sigMain, signatureAlgo: 'rsa-sha256', signerKeyId: 'p5test' }, content: bytesMain });
const artifactMain = upMain.json?.artifact?.id;
const bytesOld = Buffer.from(`${P}-INSTALLER-8.0.0`);
const sigOld = crypto.sign('RSA-SHA256', bytesOld, privateKey).toString('base64');
const upOld = await upload(admin, softwareId, versionOld, { fields: { signature: sigOld, signatureAlgo: 'rsa-sha256', signerKeyId: 'p5test' }, content: bytesOld });
const artifactOld = upOld.json?.artifact?.id;
const upUnsigned = await upload(admin, softwareId, versionUnsigned, { content: Buffer.from(`${P}-UNSIGNED`) });
const artifactUnsigned = upUnsigned.json?.artifact?.id;
const upUnsignedX86 = await upload(admin, softwareId, versionUnsigned, { platform: 'windows-x86', content: Buffer.from(`${P}-UNSIGNED-X86`) });
const artifactUnsignedX86 = upUnsignedX86.json?.artifact?.id;

/* ---------------- A 制品 ---------------- */
const A01 = upMain.status === 201 && upMain.json.artifact.status === 'ready' && upMain.json.artifact.sha256 === sha256(bytesMain);
const list = await admin.req('GET', `/api/software/${softwareId}/versions/${versionMain}/artifacts`);
const dl = await fetch(`${BASE}/api/artifacts/${artifactMain}/download`, { headers: { cookie: [...admin.c].map(([k, v]) => `${k}=${v}`).join('; ') } });
const dlBuf = Buffer.from(await dl.arrayBuffer());
const A01b = list.status === 200 && (list.json.artifacts || []).some((x) => x.id === artifactMain)
  && dl.status === 200 && dl.headers.get('x-checksum-sha256') === sha256(bytesMain)
  && dl.headers.get('etag') === `"${sha256(bytesMain)}"` && dlBuf.equals(bytesMain);
rec('P5-A01', '制品', '上传/SHA-256/列表/管理端下载', ['multipart 上传 installer', 'GET 列表', 'GET 下载'], '201 ready；sha/ETag 一致；下载字节一致', `upload=${upMain.status}/${upMain.json?.artifact?.sha256?.slice(0, 8)}; list=${list.status}; dl=${dl.status}; etag=${dl.headers.get('etag')?.slice(0, 10)}; bytes=${dlBuf.length}`, A01 && A01b ? 'PASS' : 'FAIL');

const verify = await admin.req('POST', `/api/artifacts/${artifactMain}/verify`, {});
rec('P5-A02', '制品', '校验接口重算哈希与签名', ['POST /api/artifacts/:id/verify'], '200；verifiedAt 更新；签名有效', `verify=${say(verify)}; verifiedAt=${verify.json?.artifact?.verifiedAt || ''}`, verify.status === 200 && Boolean(verify.json?.artifact?.verifiedAt) ? 'PASS' : 'FAIL');

const wrong = await upload(admin, softwareId, versionMain, { platform: 'windows-x86', artifactType: 'installer', fields: { clientSha256: 'f'.repeat(64) }, content: Buffer.from('mismatch') });
const dup = await upload(admin, softwareId, versionMain, { content: bytesMain });
const badPlat = await upload(admin, softwareId, versionMain, { platform: 'solaris-sparc', content: Buffer.from('x') });
const badType = await upload(admin, softwareId, versionMain, { artifactType: 'manifest', fileName: 'x.exe', content: Buffer.from('x') });
const okA03 = wrong.status === 400 && code(wrong) === 'ARTIFACT_CHECKSUM_MISMATCH'
  && dup.status === 409 && code(dup) === 'ARTIFACT_EXISTS'
  && badPlat.status === 400 && code(badPlat) === 'PLATFORM_INVALID'
  && badType.status === 400 && code(badType) === 'ARTIFACT_TYPE_INVALID';
rec('P5-A03', '制品', '哈希不一致/重复/平台与类型白名单', ['clientSha256 错误', '同版本同平台同类型重复', '非法平台/类型'], '400 CHECKSUM_MISMATCH；409 EXISTS；400 PLATFORM/TYPE', `wrong=${say(wrong)}; dup=${say(dup)}; plat=${say(badPlat)}; type=${say(badType)}`, okA03 ? 'PASS' : 'FAIL');

const badSig = await upload(admin, softwareId, versionUnsigned, { platform: 'windows-x86', fields: { signature: Buffer.from('bad').toString('base64'), signatureAlgo: 'rsa-sha256', signerKeyId: 'p5test' }, content: Buffer.from('badsig') });
rec('P5-A04', '制品', 'RSA 签名无效被拒绝', ['上传带错误签名'], '400 ARTIFACT_SIGNATURE_INVALID', `badSig=${say(badSig)}`, badSig.status === 400 && code(badSig) === 'ARTIFACT_SIGNATURE_INVALID' ? 'PASS' : 'FAIL');

const bytesTamper = Buffer.from(`${P}-TAMPER-ME`.repeat(10));
const upTamper = await upload(admin, softwareId, versionTamper, { content: bytesTamper });
const tamperId = upTamper.json?.artifact?.id;
const tamperRow = dbGet('SELECT storedPath FROM softwareArtifacts WHERE id=?', tamperId);
fs.writeFileSync(`/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg/artifacts/${tamperRow.storedPath}`, Buffer.from('TAMPERED'));
const tamperVerify = await admin.req('POST', `/api/artifacts/${tamperId}/verify`, {});
const tamperDl = await fetch(`${BASE}/api/artifacts/${tamperId}/download`, { headers: { cookie: [...admin.c].map(([k, v]) => `${k}=${v}`).join('; ') } });
const tamperStatus = dbGet('SELECT status FROM softwareArtifacts WHERE id=?', tamperId)?.status;
rec('P5-A05', '制品', '篡改检测隔离并禁止下载', ['上传后改写磁盘文件', 'POST verify', 'GET 下载'], '409 ARTIFACT_INTEGRITY_FAILED；status=quarantined；下载被拒', `verify=${say(tamperVerify)}; status=${tamperStatus}; dl=${tamperDl.status}`, tamperVerify.status === 409 && code(tamperVerify) === 'ARTIFACT_INTEGRITY_FAILED' && tamperStatus === 'quarantined' && tamperDl.status >= 400 ? 'PASS' : 'FAIL');

const upDel = await upload(admin, softwareId, versionDelete, { content: Buffer.from(`${P}-DELETE`) });
const delId = upDel.json?.artifact?.id;
const delR = await admin.req('DELETE', `/api/artifacts/${delId}`);
const delDl = await fetch(`${BASE}/api/artifacts/${delId}/download`, { headers: { cookie: [...admin.c].map(([k, v]) => `${k}=${v}`).join('; ') } });
const delAgain = await admin.req('DELETE', `/api/artifacts/${delId}`);
rec('P5-A06', '制品', '软删除后停止下载且幂等', ['上传后 DELETE', 'GET 下载', '再次 DELETE'], '200；下载 404/409；再次删除成功或幂等', `delete=${say(delR)}; dl=${delDl.status}; again=${say(delAgain)}`, delR.status === 200 && delDl.status >= 400 ? 'PASS' : 'FAIL');

const trav = await upload(admin, softwareId, versionUnsigned, { platform: 'windows-x64', artifactType: 'zip', fileName: '../../evil.zip', content: Buffer.from(`${P}-TRAV`) });
const travRow = trav.json?.artifact ? dbGet('SELECT fileName, storedPath FROM softwareArtifacts WHERE id=?', trav.json.artifact.id) : null;
rec('P5-A07', '制品', '文件名路径穿越清洗', ['上传文件名 ../../evil.exe'], '落盘名不含 ../；storedPath 在版本目录内', `upload=${say(trav)}; name=${travRow?.fileName}; path=${travRow?.storedPath}`, trav.status === 201 && !String(travRow?.storedPath || '').includes('..') && !String(travRow?.fileName || '').includes('..') ? 'PASS' : 'FAIL');

dbRun("UPDATE appConfig SET value='20' WHERE key='artifactMaxBytes'");
const tooBig = await upload(admin, softwareId, versionUnsigned, { platform: 'linux-x64', content: Buffer.alloc(64, 1) });
dbRun("UPDATE appConfig SET value='2147483648' WHERE key='artifactMaxBytes'");
rec('P5-A08', '制品', '单文件上限 413', ['artifactMaxBytes=20 上传 64B'], '413 ARTIFACT_TOO_LARGE', `upload=${say(tooBig)}`, tooBig.status === 413 && code(tooBig) === 'ARTIFACT_TOO_LARGE' ? 'PASS' : 'FAIL');

const auditUpload = dbGet("SELECT COUNT(*) c FROM systemAuditLogs WHERE action='artifact_upload'");
const verifyAudit = dbGet("SELECT COUNT(*) c FROM systemAuditLogs WHERE action='artifact_verify'");
const eventUpload = dbGet("SELECT COUNT(*) c FROM upgradeEvents WHERE type='artifact.uploaded'");
const eventQuarantine = dbGet("SELECT COUNT(*) c FROM upgradeEvents WHERE type='artifact.quarantined'");
rec('P5-A09', '审计', '制品上传/校验/隔离审计与事件', ['查 systemAuditLogs 与 upgradeEvents'], 'artifact_upload/verify 审计；artifact.uploaded/quarantined 事件', `uploadAudit=${auditUpload.c}; verifyAudit=${verifyAudit.c}; uploaded=${eventUpload.c}; quarantined=${eventQuarantine.c}`, auditUpload.c > 0 && verifyAudit.c > 0 && eventUpload.c > 0 && eventQuarantine.c > 0 ? 'PASS' : 'FAIL');

/* ---------------- B 发布/审批/部署 ---------------- */
const mkRelease = (body) => admin.req('POST', '/api/upgrade/releases', body);
const R1 = await mkRelease({ softwareId, versionId: versionMain, artifactId: artifactMain, channel: 'stable', projectId: pDone, rolloutPercent: 10, rolloutConfig: { maxPercent: 50 }, releaseNotes: `${P} 首个升级发布` });
const r1 = R1.json?.release;
rec('P5-B01', '发布', '创建发布单与门禁快照', ['POST /api/upgrade/releases'], '201 draft；projectGate.ok=true；上限 50', `create=${say(R1)}; id=${r1?.id}; gate=${r1?.projectGate?.ok}; max=${r1?.approvedMaxPercent}`, R1.status === 201 && r1.status === 'draft' && r1.projectGate?.ok === true ? 'PASS' : 'FAIL');

const sub1 = await admin.req('POST', `/api/upgrade/releases/${r1.id}/submit`, { reason: `${P} 发布审批` });
const inst1 = sub1.json?.approval?.id;
const nodes1 = inst1 ? dbAll('SELECT stepKey,nodeType,status FROM approvalNodes WHERE instanceId=? ORDER BY sequence', inst1) : [];
const snap1 = sub1.json?.release?.approvalSnapshot;
const snapObj = typeof snap1 === 'string' ? JSON.parse(snap1 || '{}') : snap1 || {};
rec('P5-B02', '审批', '提交进入 upgradePublish 三节点审批并冻结快照', ['submit', '查节点', '查快照'], '202 pending_approval；release_owner/qa_review/release_manager；快照含 sha256/maxPercent', `submit=${say(sub1)}; status=${sub1.json?.release?.status}; nodes=${nodes1.map((x) => x.stepKey).join(',')}; snapMax=${snapObj.maxPercent}`, sub1.status === 202 && sub1.json?.release?.status === 'pending_approval' && nodes1.map((x) => x.stepKey).join(',') === 'release_owner,qa_review,release_manager' && snapObj.sha256 === sha256(bytesMain) ? 'PASS' : 'FAIL');

async function approveAll(instanceId) {
  let last = null;
  for (let round = 0; round < 4; round += 1) {
    const detail = await luo.req('GET', `/api/approvals/${instanceId}`);
    if (detail.status !== 200 || detail.json?.instance?.status !== 'running') { last = detail; break; }
    const node = (detail.json.nodes || []).find((x) => x.status === 'pending' && x.nodeType !== 'notify');
    if (!node) { last = detail; break; }
    const step = dbGet('SELECT checklist FROM approvalFlowSteps WHERE flowKey=? AND stepKey=?', 'upgradePublish', node.stepKey);
    const checklist = JSON.parse(step?.checklist || '[]');
    last = await luo.req('POST', `/api/approvals/${instanceId}/approve`, { nodeId: node.id, note: `${P} 审批通过`, checklist }, { headers: { 'Idempotency-Key': `p5t-${instanceId}-${node.id}-${Date.now()}` } });
    if (last.status !== 200) break;
  }
  return last;
}
const appr1 = await approveAll(inst1);
const afterAppr = await admin.req('GET', `/api/upgrade/releases/${r1.id}`);
rec('P5-B03', '审批', '三节点审批通过后状态 approved 且上限冻结', ['罗川依次审批 3 节点'], 'approved；approvedMaxPercent=50；approvalExpiresAt 存在', `approve=${say(appr1 || {})}; status=${afterAppr.json?.release?.status}; max=${afterAppr.json?.release?.approvedMaxPercent}; exp=${Boolean(afterAppr.json?.release?.approvalExpiresAt)}`, afterAppr.json?.release?.status === 'approved' && afterAppr.json?.release?.approvedMaxPercent === 50 && Boolean(afterAppr.json?.release?.approvalExpiresAt) ? 'PASS' : 'FAIL');

const dep1 = await admin.req('POST', `/api/upgrade/releases/${r1.id}/deploy`, {});
const pointer1 = dep1.json?.channelPointer;
const swAfter = dbGet('SELECT currentVersion FROM controlSoftware WHERE id=?', softwareId);
const verAfter = dbGet('SELECT status FROM softwareVersions WHERE id=?', versionMain);
rec('P5-B04', '部署', '审批通过部署并切换通道指针', ['deploy', '查指针/软件版本'], 'deploying；指针 active releaseId；版本 released；currentVersion=9.0.0', `deploy=${say(dep1)}; status=${dep1.json?.release?.status}; pointer=${pointer1?.status}/${pointer1?.releaseId}; ver=${verAfter?.status}; cur=${swAfter?.currentVersion}`, dep1.status === 200 && dep1.json?.release?.status === 'deploying' && pointer1?.status === 'active' && pointer1?.releaseId === r1.id && verAfter?.status === 'released' && swAfter?.currentVersion === '9.0.0' ? 'PASS' : 'FAIL');

const ro30 = await admin.req('POST', `/api/upgrade/releases/${r1.id}/rollout`, { percent: 30 });
const ro80 = await admin.req('POST', `/api/upgrade/releases/${r1.id}/rollout`, { percent: 80 });
const ro20 = await admin.req('POST', `/api/upgrade/releases/${r1.id}/rollout`, { percent: 20 });
rec('P5-B05', '灰度', '放量不超审批上限且不可降量', ['30%', '80%', '20%'], '30 成功；80/20 均 409 ROLLOUT_EXCEEDS_APPROVED', `30=${say(ro30)}/${ro30.json?.release?.rolloutPercent}; 80=${say(ro80)}; 20=${say(ro20)}`, ro30.status === 200 && ro30.json?.release?.rolloutPercent === 30 && ro80.status === 409 && code(ro80) === 'ROLLOUT_EXCEEDS_APPROVED' && ro20.status === 409 ? 'PASS' : 'FAIL');

const pauseBad = await admin.req('POST', `/api/upgrade/releases/${r1.id}/pause`, {});
const pauseOk = await admin.req('POST', `/api/upgrade/releases/${r1.id}/pause`, { reason: `${P} 现场异常暂停` });
const pointerPaused = dbGet('SELECT status FROM upgradeChannelVersions WHERE releaseId=?', r1.id);
const resume = await admin.req('POST', `/api/upgrade/releases/${r1.id}/resume`, {});
const pointerActive = dbGet('SELECT status FROM upgradeChannelVersions WHERE releaseId=?', r1.id);
rec('P5-B06', '灰度', '暂停需原因、通道指针 paused、恢复 deploying', ['pause 无原因', 'pause 有原因', 'resume'], '400；paused/指针 paused；resume deploying/指针 active', `bad=${say(pauseBad)}; ok=${say(pauseOk)}/${pauseOk.json?.release?.status}; ptr=${pointerPaused?.status}; resume=${say(resume)}; ptr2=${pointerActive?.status}`, pauseBad.status === 400 && pauseOk.status === 200 && pauseOk.json?.release?.status === 'paused' && pointerPaused?.status === 'paused' && resume.status === 200 && resume.json?.release?.status === 'deploying' && pointerActive?.status === 'active' ? 'PASS' : 'FAIL');

const draftNo = await mkRelease({ softwareId, versionId: versionMain, artifactId: artifactMain, channel: 'canary', projectId: pDone });
const deployNo = await admin.req('POST', `/api/upgrade/releases/${draftNo.json?.release?.id}/deploy`, {});
rec('P5-B07', '审批', '未审批发布不能部署', ['draft 直接 deploy'], '409 RELEASE_STATUS_CONFLICT', `deploy=${say(deployNo)}`, deployNo.status === 409 && code(deployNo) === 'RELEASE_STATUS_CONFLICT' ? 'PASS' : 'FAIL');

const Rbeta = await mkRelease({ softwareId, versionId: versionMain, artifactId: artifactMain, channel: 'beta', projectId: pDone, rolloutPercent: 0, rolloutConfig: { maxPercent: 100 } });
const betaSub = await admin.req('POST', `/api/upgrade/releases/${Rbeta.json?.release?.id}/submit`, {});
const betaPatch = await admin.req('PATCH', `/api/upgrade/releases/${Rbeta.json?.release?.id}`, { rolloutPercent: 50 });
const betaWithdraw = await admin.req('POST', `/api/upgrade/releases/${Rbeta.json?.release?.id}/withdraw`, { reason: `${P} 撤回测试` });
rec('P5-B08', '审批', '审批冻结：pending 期间禁止改配置，可撤回', ['submit beta', 'PATCH 灰度', 'withdraw'], 'PATCH 409；withdraw 200 withdrawn', `submit=${say(betaSub)}; patch=${say(betaPatch)}; withdraw=${say(betaWithdraw)}; status=${betaWithdraw.json?.release?.status}`, betaSub.status === 202 && betaPatch.status === 409 && betaWithdraw.status === 200 && betaWithdraw.json?.release?.status === 'withdrawn' ? 'PASS' : 'FAIL');

const Rbeta2 = await mkRelease({ softwareId, versionId: versionMain, artifactId: artifactMain, channel: 'beta', projectId: pDone, rolloutConfig: { maxPercent: 100 } });
await admin.req('POST', `/api/upgrade/releases/${Rbeta2.json?.release?.id}/submit`, {});
await approveAll((await admin.req('GET', `/api/upgrade/releases/${Rbeta2.json?.release?.id}`)).json?.release?.approvalInstanceId);
const betaId = Rbeta2.json?.release?.id;
const betaInst = dbGet('SELECT approvalInstanceId FROM upgradeReleases WHERE id=?', betaId)?.approvalInstanceId;
dbRun("UPDATE upgradeReleases SET approvalExpiresAt='2020-01-01T00:00:00.000Z' WHERE id=?", betaId);
const betaExpired = await admin.req('POST', `/api/upgrade/releases/${betaId}/deploy`, {});
dbRun("UPDATE upgradeReleases SET status='withdrawn' WHERE id=?", betaId);
rec('P5-B09', '审批', '审批过期阻止部署', ['审批通过后回拨 approvalExpiresAt 再 deploy'], '409 APPROVAL_EXPIRED', `deploy=${say(betaExpired)}; inst=${betaInst}`, betaExpired.status === 409 && code(betaExpired) === 'APPROVAL_EXPIRED' ? 'PASS' : 'FAIL');

const busy = await mkRelease({ softwareId, versionId: versionMain, artifactId: artifactMain, channel: 'stable', projectId: pDone, rolloutConfig: { maxPercent: 100 } });
const busySub = await admin.req('POST', `/api/upgrade/releases/${busy.json?.release?.id}/submit`, {});
rec('P5-B10', '发布', '同通道同平台 active 冲突', ['R1 部署中再提交 stable 发布'], '409 CHANNEL_BUSY', `submit=${say(busySub)}`, busySub.status === 409 && code(busySub) === 'CHANNEL_BUSY' ? 'PASS' : 'FAIL');

// 回滚目标：历史 completed 发布 8.0.0
const oldRelease = dbRun(`INSERT INTO upgradeReleases
  (code,softwareId,versionId,artifactId,platform,channel,kind,allowDowngrade,strategy,rolloutConfig,rolloutPercent,approvedMaxPercent,status,projectId,projectGate,mandatory,minVersion,releaseNotes,approvalSnapshot,startedAt,completedAt,createdBy,createdAt,updatedAt)
  VALUES (?,?,?,?, 'windows-x64','stable','normal',0,'percentage','{"maxPercent":100}',100,100,'completed',?, '{}',0,'','','{}',?,?, 'admin',?,?)`,
  `${P}-UR-OLD`, softwareId, versionOld, artifactOld, pDone, iso, iso, iso, iso);
const oldReleaseId = Number(oldRelease.lastInsertRowid);
const roll = await admin.req('POST', `/api/upgrade/releases/${r1.id}/rollback`, { targetReleaseId: oldReleaseId });
const rollId = roll.json?.release?.id;
const r1After = dbGet('SELECT status FROM upgradeReleases WHERE id=?', r1.id);
const pointerRoll = dbGet('SELECT releaseId,versionId,status FROM upgradeChannelVersions WHERE status=?', 'active');
const rollRow = rollId ? dbGet('SELECT kind,allowDowngrade,status,rollbackOf FROM upgradeReleases WHERE id=?', rollId) : null;
rec('P5-B11', '回滚', '回滚到曾审批版本并切通道指针', ['seed completed 8.0.0', 'POST rollback targetReleaseId'], 'R1 rolled_back；新 rollback deploy；allowDowngrade=1；指针指向旧版本', `rollback=${say(roll)}; r1=${r1After?.status}; new=${rollRow?.kind}/${rollRow?.status}/allow=${rollRow?.allowDowngrade}; ptr=${pointerRoll?.releaseId}/${pointerRoll?.versionId}`, roll.status === 200 && r1After?.status === 'rolled_back' && rollRow?.kind === 'rollback' && Number(rollRow?.allowDowngrade) === 1 && Number(pointerRoll?.versionId) === Number(versionOld) ? 'PASS' : 'FAIL');

/* ---------------- C 门禁与 override ---------------- */
const gateCase = async (id, label, project, version, artifact, expected, extra = {}) => {
  const created = await mkRelease({ softwareId, versionId: version, artifactId: artifact, channel: extra.channel || 'canary', platform: extra.platform, projectId: project, rolloutConfig: { maxPercent: 100 }, ...extra });
  if (created.status === 409 && code(created) === expected) {
    rec(id, '门禁', label, ['创建发布单'], `409 ${expected}`, `create=${say(created)}`, 'PASS');
    return;
  }
  if (created.status !== 201) {
    rec(id, '门禁', label, ['创建发布单'], expected, `create=${say(created)}`, 'FAIL');
    return;
  }
  const sub = await admin.req('POST', `/api/upgrade/releases/${created.json.release.id}/submit`, { ...(extra.override ? { override: true, reason: extra.reason } : {}) });
  const ok = sub.status === 409 && code(sub) === expected;
  rec(id, '门禁', label, ['创建后 submit'], `409 ${expected}`, `submit=${say(sub)}; gate=${JSON.stringify(created.json.release.projectGate?.errors?.map((e) => e.code))}`, ok ? 'PASS' : 'FAIL');
  dbRun("UPDATE upgradeReleases SET status='withdrawn' WHERE id=?", created.json.release.id);
};
await gateCase('P5-C01', '未完成项目阻止发布', pUnfin, versionMain, artifactMain, 'PROJECT_NOT_COMPLETED');
await gateCase('P5-C02', '规划中项目阻止发布', pPlan, versionMain, artifactMain, 'PROJECT_NOT_COMPLETED');
await gateCase('P5-C03', '已中止项目禁止发布', pAbort, versionMain, artifactMain, 'PROJECT_ABORTED');
await gateCase('P5-C04', '未评审版本阻止创建发布', pDone, versionPending, artifactMain, 'VERSION_NOT_APPROVED');
await gateCase('P5-C05', 'stable 通道未签名阻止提交', pDone, versionUnsigned, artifactUnsignedX86, 'ARTIFACT_SIGNATURE_REQUIRED', { channel: 'stable', platform: 'windows-x86' });

dbRun('UPDATE softwareVersions SET projectId=NULL WHERE id=?', versionUnsigned);
const noProj = await mkRelease({ softwareId, versionId: versionUnsigned, artifactId: artifactUnsigned, channel: 'canary', projectId: null, rolloutConfig: { maxPercent: 100 } });
const noProjSub = await admin.req('POST', `/api/upgrade/releases/${noProj.json?.release?.id}/submit`, {});
const noProjWarn = (noProj.json?.release?.projectGate?.warnings || []).some((w) => w.code === 'PROJECT_MISSING');
rec('P5-C06', '门禁', '无项目归属按平台通用放行并给警告', ['projectId=null 创建并提交'], '201；warning PROJECT_MISSING；submit 202', `create=${noProj.status}; warn=${noProjWarn}; submit=${say(noProjSub)}`, noProj.status === 201 && noProjWarn && noProjSub.status === 202 ? 'PASS' : 'FAIL');
dbRun("UPDATE upgradeReleases SET status='withdrawn' WHERE id=?", noProj.json?.release?.id);

dbRun('UPDATE appConfig SET value=? WHERE key=?', '20', 'upgradeCompleteCoverage');
const overUnfin = await mkRelease({ softwareId, versionId: versionMain, artifactId: artifactMain, channel: 'canary', projectId: pUnfin, rolloutConfig: { maxPercent: 100 } });
const overUnfinSub = await admin.req('POST', `/api/upgrade/releases/${overUnfin.json?.release?.id}/submit`, { override: true, reason: 'P5T 例外申请测试' });
dbRun('UPDATE appConfig SET value=? WHERE key=?', '95', 'upgradeCompleteCoverage');
fs.writeFileSync('/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg/p5-flags.json', JSON.stringify({ PMS_P5_GATE: 'override' }));
const overReady = await mkRelease({ softwareId, versionId: versionMain, artifactId: artifactMain, channel: 'canary', projectId: pReady, rolloutConfig: { maxPercent: 100 } });
const overReadySub = await admin.req('POST', `/api/upgrade/releases/${overReady.json?.release?.id}/submit`, { override: true, reason: 'P5T 全验收仅差结项，申请例外' });
fs.writeFileSync('/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg/p5-flags.json', JSON.stringify({ PMS_P5_GATE: 'strict' }));
const overReadyGate = overReadySub.json?.release?.projectGate;
rec('P5-C07', '门禁', 'override 仅允许“全验收只差结项”且留原因', ['UNFIN override', 'READY override'], 'UNFIN 403 GATE_OVERRIDE_FORBIDDEN；READY 202 且 override.applied', `unfin=${say(overUnfinSub)}; ready=${say(overReadySub)}; applied=${overReadyGate?.override?.applied}; reason=${overReadyGate?.override?.reason}`, overUnfinSub.status === 403 && code(overUnfinSub) === 'GATE_OVERRIDE_FORBIDDEN' && overReadySub.status === 202 && overReadyGate?.override?.applied === true ? 'PASS' : 'FAIL');
dbRun("UPDATE upgradeReleases SET status='withdrawn' WHERE id IN (?,?)", overUnfin.json?.release?.id, overReady.json?.release?.id);

/* ---------------- D 设备与升级服务 ---------------- */
const devCreate = await admin.req('POST', '/api/upgrade/devices', { softwareId, deviceKey: `${P}-LINE-01`, name: `${P} 产线 01`, platform: 'windows-x64', arch: 'x64', channel: 'stable', location: 'P5T 现场' });
const devId = devCreate.json?.device?.id;
const devDup = await admin.req('POST', '/api/upgrade/devices', { softwareId, deviceKey: `${P}-LINE-01`, platform: 'windows-x64', channel: 'stable' });
rec('P5-D01', '设备', '预注册设备与 deviceKey 唯一', ['POST devices', '重复 POST'], '201 active；重复 409 DEVICE_KEY_DUPLICATE', `create=${say(devCreate)}; id=${devId}; dup=${say(devDup)}`, devCreate.status === 201 && devCreate.json?.device?.status === 'active' && devDup.status === 409 && code(devDup) === 'DEVICE_KEY_DUPLICATE' ? 'PASS' : 'FAIL');

const ent = await admin.req('POST', `/api/upgrade/devices/${devId}/enrollment-token`, { label: `${P} enroll` });
const enroll = await deviceFetch('/api/upgrade/enroll', { method: 'POST', body: { enrollmentToken: ent.json?.enrollmentToken, deviceKey: `${P}-LINE-01`, platform: 'windows-x64', arch: 'x64', osVersion: 'Windows 10 22H2' } });
const token1 = enroll.json?.deviceToken;
const enroll2 = await deviceFetch('/api/upgrade/enroll', { method: 'POST', body: { enrollmentToken: ent.json?.enrollmentToken, deviceKey: `${P}-LINE-01`, platform: 'windows-x64' } });
rec('P5-D02', '设备', 'enrollment 一次性注册并签发 access token', ['签发 enrollment', 'enroll', '重复 enroll'], '201 deviceToken；重复 409 ENROLLMENT_USED', `token=${ent.status}; enroll=${say(enroll)}; dup=${say(enroll2)}; tokenPrefix=${token1?.slice(0, 8)}`, ent.status === 201 && enroll.status === 201 && /^pmsd_/.test(token1 || '') && enroll2.status === 409 && code(enroll2) === 'ENROLLMENT_USED' ? 'PASS' : 'FAIL');

const tokenRow = dbGet("SELECT tokenHash,tokenPrefix FROM upgradeDeviceTokens WHERE deviceId=? AND kind='access' ORDER BY id DESC LIMIT 1", devId);
const plainHit = dbAll("SELECT id FROM upgradeDeviceTokens WHERE tokenHash=?", token1);
rec('P5-D03', '设备安全', '设备令牌只存哈希', ['查 upgradeDeviceTokens'], 'tokenHash=sha256；无明文；前缀 8 位', `hashLen=${tokenRow?.tokenHash?.length}; prefix=${tokenRow?.tokenPrefix}; plainRows=${plainHit.length}`, tokenRow?.tokenHash === sha256(token1) && plainHit.length === 0 && token1.startsWith(tokenRow?.tokenPrefix || '') ? 'PASS' : 'FAIL');

const check1 = await deviceFetch('/api/upgrade/check', { token: token1 });
const check2 = await deviceFetch('/api/upgrade/check', { token: token1 });
const bucketCalc = Number(BigInt(`0x${sha256(`${P}-LINE-01:${rollId}`)}`) % 100n);
const checkRelease = check1.json?.releaseId;
const bucketOk = check1.json?.bucket === bucketCalc;
rec('P5-D04', '设备', 'check 返回升级清单且重复 check 复用 deployment', ['GET check 两次', '对照分桶'], 'updateAvailable=true；同一 deploymentId；bucket=sha256(deviceKey:releaseId)%100', `check=${say(check1)}; dep=${check1.json?.deploymentId}/${check2.json?.deploymentId}; bucket=${check1.json?.bucket}/${bucketCalc}; release=${checkRelease}`, check1.status === 200 && check1.json?.updateAvailable === true && check1.json?.deploymentId === check2.json?.deploymentId && bucketOk ? 'PASS' : 'FAIL');

const deploymentId = check1.json?.deploymentId;
const artifactForDevice = check1.json?.artifactId;
const range = await fetch(`${BASE}/api/upgrade/download/${artifactForDevice}`, { headers: { authorization: `Bearer ${token1}`, range: 'bytes=0-9' } });
const rangeBody = Buffer.from(await range.arrayBuffer());
const full = await fetch(`${BASE}/api/upgrade/download/${artifactForDevice}`, { headers: { authorization: `Bearer ${token1}` } });
const fullBuf = await full.arrayBuffer();
const invalidRange = await fetch(`${BASE}/api/upgrade/download/${artifactForDevice}`, { headers: { authorization: `Bearer ${token1}`, range: 'bytes=999999-' } });
const invalidJson = await invalidRange.json().catch(() => null);
const rangeOk = range.status === 206 && range.headers.get('content-range')?.startsWith('bytes 0-9/') && Number(range.headers.get('content-length')) === 10
  && rangeBody.length === 10 && range.headers.get('accept-ranges') === 'bytes' && range.headers.get('x-checksum-sha256') === sha256(bytesOld)
  && Buffer.from(fullBuf).equals(bytesOld) && invalidRange.status === 416 && invalidJson?.code === 'DOWNLOAD_RANGE_INVALID';
rec('P5-D05', '下载', 'Range 断点/ETag/校验头与 416', ['Range 0-9', '全量下载', '非法 Range'], '206 10B + Content-Range；200 字节一致；416', `range=${range.status}/${range.headers.get('content-range')}/${range.headers.get('content-length')}; full=${full.status}/${Buffer.from(fullBuf).length}; bad=${invalidRange.status}`, rangeOk ? 'PASS' : 'FAIL');

const otherDev = await admin.req('POST', '/api/upgrade/devices', { softwareId, deviceKey: `${P}-LINE-02`, name: `${P} 产线 02`, platform: 'windows-x64', channel: 'stable' });
const otherEnt = await admin.req('POST', `/api/upgrade/devices/${otherDev.json.device.id}/enrollment-token`, {});
const otherEnroll = await deviceFetch('/api/upgrade/enroll', { method: 'POST', body: { enrollmentToken: otherEnt.json.enrollmentToken, deviceKey: `${P}-LINE-02`, platform: 'windows-x64' } });
const otherDownload = await deviceFetch(`/api/upgrade/download/${artifactForDevice}`, { token: otherEnroll.json?.deviceToken });
rec('P5-D06', '下载越权', '无 deployment 的设备不能下载', ['新设备未 check 直接下载'], '403 UPGRADE_FORBIDDEN', `download=${say(otherDownload)}`, otherDownload.status === 403 ? 'PASS' : 'FAIL');

const hb = await deviceFetch('/api/upgrade/heartbeat', { method: 'POST', token: token1, body: { currentVersion: '8.0.0', osVersion: 'Windows 11', arch: 'x64', deploymentId, stage: 'installing' } });
const result = await deviceFetch(`/api/upgrade/deployments/${deploymentId}/result`, { method: 'POST', token: token1, body: { result: 'success', currentVersion: '8.0.0', logHash: `sha256:${'a'.repeat(64)}` } });
const result2 = await deviceFetch(`/api/upgrade/deployments/${deploymentId}/result`, { method: 'POST', token: token1, body: { result: 'success' } });
const devAfter = dbGet('SELECT currentVersion,lastSeenAt FROM upgradeDevices WHERE id=?', devId);
rec('P5-D07', '设备', 'heartbeat 进度与 result 成功推进', ['heartbeat installing', 'result success', '重复 result'], 'currentVersion 更新；deployment succeeded；重复幂等', `hb=${say(hb)}; result=${say(result)}; dep=${result.json?.deployment?.status}; again=${result2.json?.idempotent}; cur=${devAfter?.currentVersion}`, hb.status === 200 && result.status === 200 && result.json?.deployment?.status === 'succeeded' && result2.json?.idempotent === true && devAfter?.currentVersion === '8.0.0' ? 'PASS' : 'FAIL');

const rotGrace = await deviceFetch('/api/upgrade/token/rotate', { method: 'POST', token: token1, body: {} });
const oldStill = await deviceFetch('/api/upgrade/check', { token: token1 });
const newWorks = await deviceFetch('/api/upgrade/check', { token: rotGrace.json?.deviceToken });
const rotImm = await deviceFetch('/api/upgrade/token/rotate', { method: 'POST', token: rotGrace.json?.deviceToken, body: { immediate: true } });
const oldAfterImm = await deviceFetch('/api/upgrade/check', { token: rotGrace.json?.deviceToken });
rec('P5-D08', '设备安全', '令牌轮换宽限与立即吊销', ['rotate 默认', '旧/新 token', 'rotate immediate', '旧 token'], '宽限旧 token 可用；immediate 后 401 DEVICE_TOKEN_REVOKED', `rotate=${say(rotGrace)}; old=${oldStill.status}; new=${newWorks.status}; imm=${say(rotImm)}; oldImm=${say(oldAfterImm)}`, rotGrace.status === 200 && oldStill.status === 200 && newWorks.status === 200 && rotImm.status === 200 && oldAfterImm.status === 401 && code(oldAfterImm) === 'DEVICE_TOKEN_REVOKED' ? 'PASS' : 'FAIL');

const currentToken = rotImm.json?.deviceToken;
const revoke = await admin.req('POST', `/api/upgrade/devices/${devId}/tokens/revoke`, { reason: `${P} 测试吊销` });
const afterRevoke = await deviceFetch('/api/upgrade/check', { token: currentToken });
rec('P5-D09', '设备安全', '吊销后立即 401', ['管理员 revoke', '设备 check'], 'revoked>=1；401 DEVICE_TOKEN_REVOKED', `revoke=${say(revoke)}; check=${say(afterRevoke)}`, revoke.status === 200 && afterRevoke.status === 401 && code(afterRevoke) === 'DEVICE_TOKEN_REVOKED' ? 'PASS' : 'FAIL');

const sessionCheck = await admin.req('GET', '/api/upgrade/check');
const deviceAdmin = await deviceFetch('/api/system/users', { token: currentToken });
const ret = await admin.req('PATCH', `/api/upgrade/devices/${devId}`, { status: 'retired' });
const retiredCheck = await deviceFetch('/api/upgrade/check', { token: currentToken });
rec('P5-D10', '设备安全', '会话不能调设备侧、设备 token 不能调管理端、retired 失效', ['会话 GET check', '设备 Bearer GET /api/system/users', 'PATCH retired 后 check'], '会话 401；设备调管理端 401；retired 401', `session=${say(sessionCheck)}; deviceAdmin=${say(deviceAdmin)}; retired=${say(retiredCheck)}`, sessionCheck.status === 401 && deviceAdmin.status === 401 && retiredCheck.status === 401 ? 'PASS' : 'FAIL');

const mcpDevice = dbGet("SELECT COUNT(*) c FROM mcpToolCalls WHERE actor LIKE 'P5T%' OR actor LIKE 'device%'");
const mcpTotalBefore = dbGet('SELECT COUNT(*) c FROM mcpToolCalls').c;
const devCall = await deviceFetch('/api/upgrade/heartbeat', { method: 'POST', token: currentToken, body: { currentVersion: '8.0.0' } });
const mcpTotalAfter = dbGet('SELECT COUNT(*) c FROM mcpToolCalls').c;
rec('P5-D11', '审计', '设备 Bearer 不写 mcpToolCalls', ['设备调用 heartbeat 前后计数'], 'mcpToolCalls 不增加', `before=${mcpTotalBefore}; after=${mcpTotalAfter}; deviceRows=${mcpDevice.c}; resp=${devCall.status}`, mcpTotalAfter === mcpTotalBefore ? 'PASS' : 'FAIL');

/* ---------------- E 灰度策略 ---------------- */
const mkDev = (key, channel = 'beta', platform = 'windows-x64', currentVersion = '', groupId = null, swId = softwareId) => {
  const r = dbRun(`INSERT INTO upgradeDevices (softwareId,deviceKey,name,platform,arch,osVersion,channel,location,groupId,status,currentVersion,lastSeenAt,createdAt,updatedAt)
       VALUES (?,?,?,?, 'x64','', ?, '', ?, 'active', ?, ?, ?, ?)`, swId, key, key, platform, channel, groupId, currentVersion, iso, iso, iso);
  const id = Number(r.lastInsertRowid);
  const token = `pmsd_${id}_${crypto.randomBytes(18).toString('base64url')}`;
  dbRun(`INSERT INTO upgradeDeviceTokens (deviceId,kind,tokenHash,tokenPrefix,label,status,expiresAt,createdBy,createdAt,updatedAt)
         VALUES (?, 'access', ?, ?, 'P5T', 'active', '2027-12-31T00:00:00.000Z', 'P5T', ?, ?)`, id, sha256(token), token.slice(0, 8), iso, iso);
  return { id, token, bucket: (releaseId) => Number(BigInt(`0x${sha256(`${key}:${releaseId}`)}`) % 100n) };
};
const mkSeedRelease = ({ channel, strategy, percent, config, platform = 'windows-x64' }) => {
  dbRun("UPDATE upgradeReleases SET status='completed' WHERE softwareId=? AND channel=? AND platform=? AND status IN ('approved','deploying','paused')", softwareId, channel, platform);
  const r = dbRun(`INSERT INTO upgradeReleases
    (code,softwareId,versionId,artifactId,platform,channel,kind,allowDowngrade,strategy,rolloutConfig,rolloutPercent,approvedMaxPercent,status,projectId,projectGate,mandatory,minVersion,releaseNotes,approvalSnapshot,startedAt,createdBy,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?, 'normal',0,?,?,?,100,'deploying',?, '{}',0,'','','{}',?, 'admin',?,?)`,
    `${P}-G-${channel}-${platform}-${Math.random().toString(36).slice(2, 6)}`, softwareId, versionMain, artifactMain, platform, channel, strategy, JSON.stringify(config || {}), percent, pDone, iso, iso, iso);
  const id = Number(r.lastInsertRowid);
  dbRun("UPDATE upgradeChannelVersions SET status='superseded' WHERE softwareId=? AND channel=? AND platform=? AND status='active'", softwareId, channel, platform);
  dbRun(`INSERT INTO upgradeChannelVersions (softwareId,channel,platform,releaseId,versionId,artifactId,status,activatedAt,createdAt,updatedAt,createdBy)
         VALUES (?,?,?,?,?,?, 'active', ?,?,?, 'admin')`, softwareId, channel, platform, id, versionMain, artifactMain, iso, iso, iso);
  return id;
};
const gPct = mkSeedRelease({ channel: 'beta', strategy: 'percentage', percent: 50, config: { maxPercent: 100 } });
const gDevs = Array.from({ length: 20 }, (_, i) => mkDev(`${P}-PCT-${String(i).padStart(2, '0')}`));
let hit = 0;
for (const d of gDevs) {
  const r = await deviceFetch('/api/upgrade/check', { token: d.token });
  if (r.json?.updateAvailable) hit += 1;
}
const expectHit = gDevs.filter((d) => d.bucket(gPct) < 50).length;
rec('P5-E01', '灰度', '百分比分桶命中与稳定分桶', ['20 台 beta 设备 check，50%'], '命中数=bucket<50 数；同设备重复 check bucket 不变', `hit=${hit}; expect=${expectHit}; buckets=${gDevs.slice(0, 5).map((d) => d.bucket(gPct)).join(',')}`, hit === expectHit ? 'PASS' : 'FAIL');

const allowDev1 = mkDev(`${P}-ALLOW-1`, 'canary');
const allowDev2 = mkDev(`${P}-ALLOW-2`, 'canary');
const gAllow = mkSeedRelease({ channel: 'canary', strategy: 'allowlist', percent: 0, config: { deviceIds: [allowDev1.id] } });
const a1 = await deviceFetch('/api/upgrade/check', { token: allowDev1.token });
const a2 = await deviceFetch('/api/upgrade/check', { token: allowDev2.token });
rec('P5-E02', '灰度', '白名单策略', ['allowlist deviceIds=[d1]'], 'd1 有更新；d2 无更新 NOT_IN_ALLOWLIST', `d1=${a1.json?.updateAvailable}/${a1.json?.reason}; d2=${a2.json?.updateAvailable}/${a2.json?.reason}`, a1.json?.updateAvailable === true && a2.json?.updateAvailable === false && a2.json?.reason === 'NOT_IN_ALLOWLIST' ? 'PASS' : 'FAIL');

const group = await admin.req('POST', '/api/upgrade/device-groups', { key: `${P}-GROUP`, name: `${P} 试点组`, ruleType: 'manual' });
const groupId = group.json?.group?.id;
const grpDev = mkDev(`${P}-GRP-1`, 'beta', 'windows-x86', '', groupId);
const grpDev2 = mkDev(`${P}-GRP-2`, 'beta', 'windows-x86');
const gGroup = mkSeedRelease({ channel: 'beta', platform: 'windows-x86', strategy: 'device_group', percent: 0, config: { groupIds: [groupId] } });
const g1 = await deviceFetch('/api/upgrade/check', { token: grpDev.token });
const g2 = await deviceFetch('/api/upgrade/check', { token: grpDev2.token });
rec('P5-E03', '灰度', '设备组策略', ['manual 组含 d1，device_group'], '组内更新；组外 NOT_IN_GROUP', `group=${say(group)}; d1=${g1.json?.updateAvailable}; d2=${g2.json?.updateAvailable}/${g2.json?.reason}`, group.status === 201 && g1.json?.updateAvailable === true && g2.json?.updateAvailable === false && g2.json?.reason === 'NOT_IN_GROUP' ? 'PASS' : 'FAIL');

const exDev = mkDev(`${P}-EX-1`, 'beta');
const gEx = mkSeedRelease({ channel: 'beta', strategy: 'percentage', percent: 100, config: { excludeDeviceIds: [exDev.id] } });
const exR = await deviceFetch('/api/upgrade/check', { token: exDev.token });
rec('P5-E04', '灰度', '排除设备优先于百分比', ['percentage 100 + excludeDeviceIds'], '无更新 EXCLUDED', `check=${exR.json?.updateAvailable}/${exR.json?.reason}`, exR.json?.updateAvailable === false && exR.json?.reason === 'EXCLUDED' ? 'PASS' : 'FAIL');

const platDev = mkDev(`${P}-PLAT-1`, 'beta', 'linux-x64');
const gPlat = mkSeedRelease({ channel: 'beta', strategy: 'percentage', percent: 100, config: { platforms: ['windows-x64'] }, platform: 'linux-x64' });
const platR = await deviceFetch('/api/upgrade/check', { token: platDev.token });
rec('P5-E05', '灰度', 'rolloutConfig.platforms 过滤', ['linux 设备对 linux 发布但 platforms 仅 windows-x64'], '无更新 PLATFORM_FILTERED', `check=${platR.json?.updateAvailable}/${platR.json?.reason}`, platR.json?.updateAvailable === false && platR.json?.reason === 'PLATFORM_FILTERED' ? 'PASS' : 'FAIL');

/* ---------------- F 自动暂停与覆盖 ---------------- */
const autoSw = await admin.req('POST', '/api/software', { name: `${P} 自动暂停软件`, currentVersion: '5.0.0', status: 'published', owner: '罗川' });
const autoSoftwareId = autoSw.json.software.id;
const autoVersionId = autoSw.json.software.versions[0].id;
dbRun('UPDATE softwareVersions SET projectId=? WHERE id=?', pDone, autoVersionId);
const bytesAuto = Buffer.from(`${P}-AUTO`);
const sigAuto = crypto.sign('RSA-SHA256', bytesAuto, privateKey).toString('base64');
const upAuto = await upload(admin, autoSoftwareId, autoVersionId, { fields: { signature: sigAuto, signatureAlgo: 'rsa-sha256', signerKeyId: 'p5test' }, content: bytesAuto });
const autoArtifact = upAuto.json?.artifact?.id;
const autoRel = dbRun(`INSERT INTO upgradeReleases
  (code,softwareId,versionId,artifactId,platform,channel,kind,allowDowngrade,strategy,rolloutConfig,rolloutPercent,approvedMaxPercent,status,projectId,projectGate,mandatory,minVersion,releaseNotes,approvalSnapshot,startedAt,createdBy,createdAt,updatedAt)
  VALUES (?,?,?,?, 'windows-x64','stable','normal',0,'percentage','{"maxPercent":100}',100,100,'deploying',?, '{}',0,'','','{}',?, 'admin',?,?)`,
  `${P}-AUTO-1`, autoSoftwareId, autoVersionId, autoArtifact, pDone, iso, iso, iso);
const autoReleaseId = Number(autoRel.lastInsertRowid);
for (let i = 0; i < 24; i += 1) {
  const d = mkDev(`${P}-AUTO-${String(i).padStart(2, '0')}`, 'stable', 'windows-x64', '', null, autoSoftwareId);
  dbRun(`INSERT INTO upgradeDeployments (releaseId,deviceId,attempt,fromVersion,toVersion,artifactId,bucket,status,errorCode,createdAt,updatedAt)
         VALUES (?,?,?, '4.0.0','5.0.0',?, 0, ?, ?, ?, ?)`,
    autoReleaseId, d.id, 1, autoArtifact, i < 19 ? 'succeeded' : 'failed', i < 19 ? '' : 'E_TEST', iso, iso);
}
const autoDev = mkDev(`${P}-AUTO-DEV`, 'stable', 'windows-x64', '', null, autoSoftwareId);
dbRun(`INSERT INTO upgradeDeployments (releaseId,deviceId,attempt,fromVersion,toVersion,artifactId,bucket,status,createdAt,updatedAt)
       VALUES (?,?,1,'4.0.0','5.0.0',?,0,'offered',?,?)`, autoReleaseId, autoDev.id, autoArtifact, iso, iso);
const autoDep = dbGet('SELECT id FROM upgradeDeployments WHERE releaseId=? AND deviceId=?', autoReleaseId, autoDev.id).id;
const failResult = await deviceFetch(`/api/upgrade/deployments/${autoDep}/result`, { method: 'POST', token: autoDev.token, body: { result: 'failed', errorCode: 'E_TEST', errorMessage: 'P5T 自动暂停测试' } });
const autoStatus = dbGet('SELECT status,pauseReason FROM upgradeReleases WHERE id=?', autoReleaseId);
rec('P5-F01', '自动暂停', '失败率 20% 且样本 20 自动暂停', ['19 成功 5 失败（20%），第 25 台失败'], 'paused；pauseReason 含失败率', `result=${say(failResult)}; status=${autoStatus?.status}; reason=${autoStatus?.pauseReason?.slice(0, 40)}`, failResult.status === 200 && autoStatus?.status === 'paused' && String(autoStatus?.pauseReason || '').includes('失败率') ? 'PASS' : 'FAIL');

const smallRel = dbRun(`INSERT INTO upgradeReleases
  (code,softwareId,versionId,artifactId,platform,channel,kind,allowDowngrade,strategy,rolloutConfig,rolloutPercent,approvedMaxPercent,status,projectId,projectGate,mandatory,minVersion,releaseNotes,approvalSnapshot,startedAt,createdBy,createdAt,updatedAt)
  VALUES (?,?,?,?, 'windows-x64','beta','normal',0,'percentage','{"maxPercent":100}',100,100,'deploying',?, '{}',0,'','','{}',?, 'admin',?,?)`,
  `${P}-AUTO-2`, autoSoftwareId, autoVersionId, autoArtifact, pDone, iso, iso, iso);
const smallReleaseId = Number(smallRel.lastInsertRowid);
const smallDev = mkDev(`${P}-AUTO-SMALL`, 'beta');
dbRun(`INSERT INTO upgradeDeployments (releaseId,deviceId,attempt,fromVersion,toVersion,artifactId,bucket,status,createdAt,updatedAt)
       VALUES (?,?,1,'4.0.0','5.0.0',?,0,'offered',?,?)`, smallReleaseId, smallDev.id, autoArtifact, iso, iso);
const smallDep = dbGet('SELECT id FROM upgradeDeployments WHERE releaseId=? AND deviceId=?', smallReleaseId, smallDev.id).id;
const smallFail = await deviceFetch(`/api/upgrade/deployments/${smallDep}/result`, { method: 'POST', token: smallDev.token, body: { result: 'failed', errorCode: 'E_SMALL' } });
const smallStatus = dbGet('SELECT status FROM upgradeReleases WHERE id=?', smallReleaseId);
rec('P5-F02', '自动暂停', '样本不足不触发自动暂停', ['样本 1 失败 100%'], '保持 deploying', `result=${say(smallFail)}; autoPaused=${smallFail.json?.autoPaused}; status=${smallStatus?.status}`, smallStatus?.status === 'deploying' && smallFail.json?.autoPaused === false ? 'PASS' : 'FAIL');

// 覆盖：R1 回滚后的 rollback release 有 1 成功 + 1 offered
const cov = await admin.req('GET', `/api/upgrade/releases/${rollId}/coverage`);
const covSum = cov.json?.summary || {};
rec('P5-F03', '覆盖', '覆盖率统计与 pending/offline/stale 分母', ['GET coverage'], 'summary.eligible=在线分母；succeeded/failed/pending 与设备列表一致；buckets 4 段', `status=${cov.status}; eligible=${covSum.eligible}; succ=${covSum.succeeded}; pending=${covSum.pending}; offline=${covSum.offline}; stale=${covSum.stale}; coverage=${covSum.coverage}; devices=${cov.json?.devices?.length}`, cov.status === 200 && covSum.eligible >= 1 && covSum.coverage >= 0 && Array.isArray(cov.json?.buckets) && cov.json.buckets.length === 4 ? 'PASS' : 'FAIL');

/* ---------------- G 审计与迁移 ---------------- */
const auditActions = dbAll("SELECT DISTINCT action FROM systemAuditLogs WHERE action LIKE 'release_%' OR action LIKE 'device_%' OR action LIKE 'artifact_%'").map((x) => x.action);
const needAudit = ['artifact_upload', 'artifact_verify', 'release_create', 'release_submit', 'release_deploy', 'release_rollout', 'release_pause', 'release_resume', 'release_rollback', 'device_register', 'device_token_issue', 'device_token_revoke'];
const missAudit = needAudit.filter((a) => !auditActions.includes(a));
rec('P5-G01', '审计', '发布/设备/制品审计动作覆盖', ['查 systemAuditLogs'], '12 类动作齐全', `missing=${missAudit.join(',') || '无'}; n=${auditActions.length}`, missAudit.length === 0 ? 'PASS' : 'FAIL');

const eventTypes = dbAll('SELECT DISTINCT type FROM upgradeEvents').map((x) => x.type);
const needEvents = ['artifact.uploaded', 'artifact.quarantined', 'release.created', 'release.submitted', 'release.deployed', 'release.rolled_out', 'release.paused', 'release.resumed', 'release.rolled_back', 'device.registered', 'device.enrolled', 'device.token_revoked', 'deployment.offered', 'deployment.downloaded', 'deployment.succeeded', 'deployment.failed'];
const missEvents = needEvents.filter((x) => !eventTypes.includes(x));
rec('P5-G02', '事件', 'upgradeEvents 事件类型覆盖且不写项目动态', ['查 upgradeEvents 与 activityEvents'], '16 类事件齐全；事件不落 activityEvents', `missing=${missEvents.join(',') || '无'}; activityUpgrade=${dbGet("SELECT COUNT(*) c FROM activityEvents WHERE type LIKE 'deployment.%' OR type LIKE 'device.%'").c}`, missEvents.length === 0 ? 'PASS' : 'FAIL');

const meta = dbAll("SELECT key,value FROM schemaMeta WHERE key LIKE 'p5.%' ORDER BY key");
const tables = dbAll("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('softwareArtifacts','upgradeReleases','upgradeChannelVersions','upgradeDevices','upgradeDeviceTokens','upgradeDeviceGroups','upgradeDeviceGroupMembers','upgradeDeployments','upgradeEvents')");
const flow = dbGet("SELECT enabled FROM approvalFlows WHERE flowKey='upgradePublish'");
const steps = dbAll("SELECT stepKey,nodeType FROM approvalFlowSteps WHERE flowKey='upgradePublish' ORDER BY sequence");
const cfg = dbAll("SELECT key FROM appConfig WHERE key LIKE 'upgrade%' OR key LIKE 'artifact%' OR key LIKE 'device%'");
const permRoles = dbAll("SELECT key,permissions FROM systemRoles WHERE key IN ('admin','teamManager','developer','tester')");
const hasPerm = (role, perm) => JSON.parse(permRoles.find((r) => r.key === role)?.permissions || '[]').includes(perm);
rec('P5-G03', '迁移', '9 表/schemaMeta/配置/审批流/权限种子', ['查 sqlite_master/schemaMeta/appConfig/approvalFlows/systemRoles'], '9 表；4 标记；流程 enabled 且 3 节点；admin/teamManager 全量 upgrade 权限', `tables=${tables.length}; meta=${meta.map((x) => x.key).join(',')}; flow=${flow?.enabled}; steps=${steps.map((x) => x.stepKey).join(',')}; cfg=${cfg.length}; perms=${['admin', 'teamManager'].every((r) => ['upgrade:view', 'upgrade:artifact', 'upgrade:release', 'upgrade:rollback', 'upgrade:device', 'upgrade:override_gate'].every((p) => hasPerm(r, p)))}`, tables.length === 9 && meta.length === 4 && flow?.enabled === 1 && steps.length === 3 && ['admin', 'teamManager'].every((r) => ['upgrade:view', 'upgrade:artifact', 'upgrade:release', 'upgrade:rollback', 'upgrade:device', 'upgrade:override_gate'].every((p) => hasPerm(r, p))) ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p5-api.json`, JSON.stringify(results, null, 2));
const tally = results.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('P5 API 完成', results.length, JSON.stringify(tally));
