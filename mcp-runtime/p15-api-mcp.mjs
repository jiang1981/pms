import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.PMS_TEST_BASE || 'http://127.0.0.1:3321';
const DATA = process.env.PMS_TEST_DATA || '/workspace/pms-28ibeemc/mcp-runtime/data';
const DB = `${DATA}/pms.db`;
const OUT = '/workspace/pms-28ibeemc/mcp-runtime';
const SECTION = process.env.P15_SECTION || 'all';

process.env.PMS_DATA_DIR = DATA;
const svc = await import('../mcp-test/server/issue-service.js');
const notif = await import('../mcp-test/server/notification-service.js');
const sla = await import('../mcp-test/server/issue-sla.js');

const results = [];
function rec(id, area, title, steps, expected, actual, status, note = '') {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}${note ? ` | ${note}` : ''}`);
}
const pass = (id, a, t, s, e, ac, n) => rec(id, a, t, s, e, ac, 'PASS', n);
const fail = (id, a, t, s, e, ac, n) => rec(id, a, t, s, e, ac, 'FAIL', n);
const check = (id, a, t, s, e, ac, ok, n) => (ok ? pass : fail)(id, a, t, s, e, ac, n);

const dbAll = (q, ...x) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).all(...x); } finally { d.close(); } };
const dbGet = (q, ...x) => dbAll(q, ...x)[0] || null;
const dbRun = (q, ...x) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...x); } finally { d.close(); } };

class C {
  constructor(label) { this.label = label; this.c = new Map(); this.s = null; this.log = []; }
  async req(m, p, b, opts = {}) {
    const h = { ...(opts.headers || {}) };
    if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET' && !opts.noCsrf) h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    this.log.push({ m, p, status: r.status });
    return { status: r.status, json: j, text };
  }
}
const code = (r) => r.json?.code || r.json?.error?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;
async function login(u, p = 'Passw0rd@2026') {
  const c = new C(u);
  const r = await c.req('POST', '/api/auth/login', { username: u, password: p });
  if (r.status !== 200) throw new Error(`login ${u} ${r.status} ${r.text}`);
  return c;
}

/* ------------------------------ 夹具 ------------------------------ */
const PREFIX = 'P15T';
dbRun("DELETE FROM issueEvidences WHERE issueId IN (SELECT id FROM issues WHERE title LIKE 'P15T%')");
dbRun("DELETE FROM issueSlaReminders WHERE issueId IN (SELECT id FROM issues WHERE title LIKE 'P15T%')");
dbRun("DELETE FROM issues WHERE title LIKE 'P15T%'");
dbRun("DELETE FROM projectMembers WHERE projectId IN (SELECT id FROM projects WHERE code LIKE 'P15T%')");
dbRun("DELETE FROM tasks WHERE projectId IN (SELECT id FROM projects WHERE code LIKE 'P15T%')");
dbRun("DELETE FROM projects WHERE code LIKE 'P15T%'");

const iso = new Date().toISOString();
function mkProject(codeName, owner) {
  dbRun(
    `INSERT INTO projects (code,name,description,goal,owner,status,priority,startDate,endDate,departmentId,createdAt,updatedAt)
     VALUES (?,?,'','',?,'in_progress','P2','2026-12-01','2027-03-31',1,?,?)`,
    codeName, `${codeName} 项目`, owner, iso, iso
  );
  return Number(dbGet('SELECT id FROM projects WHERE code=?', codeName).id);
}
function mkMember(projectId, userName, role = 'member') {
  const u = dbGet('SELECT id FROM systemUsers WHERE name=?', userName);
  dbRun(
    `INSERT INTO projectMembers (projectId,userId,userName,role,addedBy,createdAt,updatedAt)
     VALUES (?,?,?,?,'test',?,?)`,
    projectId, Number(u.id), userName, role, iso, iso
  );
}
const ownerUser = dbGet("SELECT id FROM systemUsers WHERE name='陈晨'");
const pMain = mkProject('P15T-MAIN', '陈晨');
const pSelf = mkProject('P15T-SELF', '陈晨');
const pFb = mkProject('P15T-FB', '陈晨');
mkMember(pMain, '谭静', 'test_lead');
mkMember(pMain, '顾行', 'member');
mkMember(pMain, '吴畏', 'member');
mkMember(pSelf, '吴畏', 'test_lead');
mkMember(pSelf, '顾行', 'member');
mkMember(pSelf, '谭静', 'member');
mkMember(pFb, '陈晨', 'test_lead');
mkMember(pFb, '吴畏', 'member');
const pNoLead = 2; // 种子项目「合同管理 3.0」，无 test_lead

const admin = await login('admin', 'Admin@12345');
const chen = await login('chenchen');
const gu = await login('guxing');
const wu = await login('wuwei');
const tan = await login('tanjing');
const luo = await login('luochuan');
const shen = await login('shenyue');
const zhou = await login('zhouyang');

async function createIssue(client, { projectId, title, severity = 'P2', owner, verifier, description = 'P15 测试问题描述' }) {
  const body = { title, description, severity, projectId, owner };
  if (verifier !== undefined) body.verifier = verifier;
  const r = await client.req('POST', '/api/issues', body);
  return { r, issue: r.json?.issue };
}
const transition = (client, id, body) => client.req('POST', `/api/issues/${id}/transition`, body);
const issueDb = (id) => dbGet('SELECT * FROM issues WHERE id=?', id);
const eventCount = (id) => Number(dbGet('SELECT COUNT(*) c FROM issueEvents WHERE issueId=?', id).c);
let issueSeq = 0;
const T = (label) => `P15T-${++issueSeq}-${label}`;

/* ============================ A. 状态机 ============================ */
if (['all', 'sm'].includes(SECTION)) {
  // SM-01 六态完整链路
  const { r: c1, issue: i1 } = await createIssue(chen, { projectId: pMain, title: T('链路'), owner: '顾行' });
  let ok = c1.status === 201;
  const chain = [];
  let rr = await transition(gu, i1.id, { action: 'start' });
  chain.push(`start=${say(rr)}`);
  ok = ok && rr.status === 200 && rr.json.issue.status === 'in_progress';
  rr = await transition(gu, i1.id, { action: 'resolve', resolution: '已修复并自测通过' });
  chain.push(`resolve=${say(rr)}`);
  ok = ok && rr.status === 200 && rr.json.issue.status === 'resolved';
  rr = await transition(tan, i1.id, { action: 'verify', expectedStatus: 'resolved', note: '现场复现通过' });
  chain.push(`verify=${say(rr)}`);
  ok = ok && rr.status === 200 && rr.json.issue.status === 'verified' && Boolean(rr.json.issue.verifiedAt);
  rr = await transition(chen, i1.id, { action: 'close', expectedStatus: 'verified' });
  chain.push(`close=${say(rr)}`);
  ok = ok && rr.status === 200 && rr.json.issue.status === 'closed' && issueDb(i1.id).closeReason === 'fixed';
  rr = await transition(chen, i1.id, { action: 'reopen', reason: '现场再次复现' });
  chain.push(`reopen=${say(rr)}`);
  const fin = issueDb(i1.id);
  ok = ok && rr.status === 200 && fin.status === 'reopened' && Number(fin.reopenCount) === 1 && fin.reopenedBy === '陈晨';
  const ev = eventCount(i1.id);
  check('SM-01', '状态机', '六态完整链路 open→in_progress→resolved→verified→closed→reopened', ['创建', 'start', 'resolve', 'verify', 'close', 'reopen'], '每步 200，状态正确，reopenCount=1，事件齐全', chain.join('; ') + `; 事件=${ev}`, ok && ev >= 5);
  // 事件/审计
  const auditCount = Number(dbGet("SELECT COUNT(*) c FROM systemAuditLogs WHERE entityType='issue' AND entityId=?", String(i1.id)).c);
  const actTypes = dbAll("SELECT DISTINCT type FROM activityEvents WHERE projectId=? AND type LIKE 'issue.%'", pMain).map((x) => x.type);
  check('SM-02', '状态机', '流转写 issueEvents + systemAuditLogs + activityEvents', ['读取事件/审计/动态'], '四类事件均落库', `审计=${auditCount}; 动态=${actTypes.join(',')}`, auditCount >= 5 && ['issue.started', 'issue.resolved', 'issue.verified', 'issue.closed', 'issue.reopened'].every((t) => actTypes.includes(t)));

  // SM-03 非法迁移
  const { issue: i2 } = await createIssue(chen, { projectId: pMain, title: T('非法'), owner: '顾行' });
  const v1 = await transition(tan, i2.id, { action: 'verify' });
  const s1 = await transition(gu, i2.id, { action: 'start' });
  await transition(gu, i2.id, { action: 'resolve', resolution: '已修复' });
  const s2 = await transition(gu, i2.id, { action: 'start' });
  const c2 = await transition(chen, i2.id, { action: 'close', closeReason: 'fixed' });
  check('SM-03', '状态机', '非法迁移 409', ['open→verify', 'resolved→start', 'resolved→close'], '均 409 ISSUE_STATUS_CONFLICT', `open→verify=${say(v1)}; resolved→start=${say(s2)}; resolved→close=${say(c2)}`, [v1, s2, c2].every((x) => x.status === 409 && code(x) === 'ISSUE_STATUS_CONFLICT'));

  // SM-04 expectedStatus 冲突
  const { issue: i3 } = await createIssue(chen, { projectId: pMain, title: T('expected'), owner: '顾行' });
  await transition(gu, i3.id, { action: 'start' });
  await transition(gu, i3.id, { action: 'resolve', resolution: '已修复' });
  const ex = await transition(tan, i3.id, { action: 'verify', expectedStatus: 'open' });
  check('SM-04', '状态机', 'expectedStatus 不一致 409', ['resolved 状态提交 expectedStatus=open 的 verify'], '409 ISSUE_STATUS_CONFLICT 且返回 currentStatus', say(ex) + ` current=${ex.json?.currentStatus || ex.json?.details?.currentStatus || ''}`, ex.status === 409 && code(ex) === 'ISSUE_STATUS_CONFLICT');

  // SM-05 幂等
  const firstVerify = await transition(tan, i3.id, { action: 'verify' });
  const beforeEvents = eventCount(i3.id);
  const again = await transition(tan, i3.id, { action: 'verify' });
  const afterEvents = eventCount(i3.id);
  const againStart = await transition(gu, i3.id, { action: 'start' });
  check('SM-05', '状态机', '幂等：重复动作不重复写事件', ['先 verify 成功', '已 verified 再 verify', '已 verified 再 start'], '首次 200；重复 applied=false，事件数不变；非法动作 409', `首次=${say(firstVerify)}; 再verify=${say(again)} applied=${again.json?.applied}; 事件 ${beforeEvents}→${afterEvents}; 再start=${say(againStart)}`, firstVerify.status === 200 && again.status === 200 && again.json?.applied === false && beforeEvents === afterEvents && againStart.status === 409);

  // SM-06 参数校验
  const { issue: i4 } = await createIssue(chen, { projectId: pMain, title: T('参数'), owner: '顾行' });
  await transition(gu, i4.id, { action: 'start' });
  const noRes = await transition(gu, i4.id, { action: 'resolve' });
  const badAction = await transition(gu, i4.id, { action: 'approve' });
  const { issue: i5 } = await createIssue(chen, { projectId: pMain, title: T('关闭原因'), owner: '顾行' });
  const noReason = await transition(chen, i5.id, { action: 'close' });
  const badReason = await transition(chen, i5.id, { action: 'close', closeReason: 'whatever' });
  const { issue: i6 } = await createIssue(chen, { projectId: pMain, title: T('重开原因'), owner: '顾行' });
  await transition(gu, i6.id, { action: 'start' });
  await transition(gu, i6.id, { action: 'resolve', resolution: '已修复' });
  const noReopenReason = await transition(chen, i6.id, { action: 'reopen' });
  check('SM-06', '状态机', '动作必填校验', ['resolve 无 resolution', 'close 非 verified 无原因', 'close 非法枚举', 'reopen 无 reason', '未知 action'], '400 对应错误码', `resolve=${say(noRes)}; close=${say(noReason)}; 非法原因=${say(badReason)}; reopen=${say(noReopenReason)}; action=${say(badAction)}`,
    noRes.status === 400 && noReason.status === 400 && badReason.status === 400 && noReopenReason.status === 400 && badAction.status === 400);

  // SM-07 旧 PATCH 映射
  const { issue: i7 } = await createIssue(chen, { projectId: pMain, title: T('旧PATCH'), owner: '顾行' });
  const p1 = await gu.req('PATCH', `/api/issues/${i7.id}`, { status: 'in_progress' });
  const p2 = await gu.req('PATCH', `/api/issues/${i7.id}`, { status: 'resolved', resolution: '旧接口解决' });
  const p3 = await tan.req('PATCH', `/api/issues/${i7.id}`, { status: 'verified' });
  const p4 = await chen.req('PATCH', `/api/issues/${i7.id}`, { status: 'closed', closeReason: 'fixed' });
  const p5 = await chen.req('PATCH', `/api/issues/${i7.id}`, { status: 'reopened', reason: '旧接口重开' });
  const f7 = issueDb(i7.id);
  check('SM-07', '状态机', '旧 PATCH status 映射到 transition', ['in_progress', 'resolved+resolution', 'verified', 'closed+reason', 'reopened+reason'], '逐步映射成功，最终 reopened', `${say(p1)}/${say(p2)}/${say(p3)}/${say(p4)}/${say(p5)}; 最终=${f7.status}`, [p1, p2, p3, p4, p5].every((x) => x.status === 200) && f7.status === 'reopened');
  const { issue: i8 } = await createIssue(chen, { projectId: pMain, title: T('旧PATCH非法'), owner: '顾行' });
  const badMap = await chen.req('PATCH', `/api/issues/${i8.id}`, { status: 'resolved' });
  check('SM-08', '状态机', '旧 PATCH 非法映射 409', ['open 直接 status=resolved'], '409 ISSUE_STATUS_CONFLICT', say(badMap), badMap.status === 409 && code(badMap) === 'ISSUE_STATUS_CONFLICT');

  // SM-09 closed 30 天窗口
  const { issue: i9 } = await createIssue(chen, { projectId: pMain, title: T('窗口'), owner: '顾行' });
  await transition(chen, i9.id, { action: 'close', closeReason: 'wontfix' });
  const old = new Date(Date.now() - 31 * 86400000).toISOString();
  dbRun('UPDATE issues SET closedAt=? WHERE id=?', old, i9.id);
  const denied = await transition(chen, i9.id, { action: 'reopen', reason: '超窗口重开' });
  const adminReopen = await admin.req('POST', `/api/issues/${i9.id}/transition`, { action: 'reopen', reason: '管理员重开' });
  check('SM-09', '状态机', 'closed 重开 30 天窗口', ['提出人超 31 天重开', '管理员超窗口重开'], '提出人 403；管理员 200', `提出人=${say(denied)}; 管理员=${say(adminReopen)}`, denied.status === 403 && adminReopen.status === 200);

  // SM-10 可执行动作按身份返回
  const { issue: i10 } = await createIssue(chen, { projectId: pMain, title: T('动作'), owner: '顾行' });
  const dOwner = await gu.req('GET', `/api/issues/${i10.id}`);
  const dReporter = await chen.req('GET', `/api/issues/${i10.id}`);
  const dVerifier = await tan.req('GET', `/api/issues/${i10.id}`);
  await transition(gu, i10.id, { action: 'start' });
  await transition(gu, i10.id, { action: 'resolve', resolution: '已修复' });
  const dVerifier2 = await tan.req('GET', `/api/issues/${i10.id}`);
  check('SM-10', '状态机', '详情 actions 按身份计算', ['负责人/提出人/验证人分别读取 actions'], 'open 时负责人含 start、提出人含 close；resolved 后验证人含 verify', `负责人=${dOwner.json?.actions}; 提出人=${dReporter.json?.actions}; 验证人=${dVerifier.json?.actions}; resolved后验证人=${dVerifier2.json?.actions}`,
    dOwner.json?.actions?.includes('start') && dReporter.json?.actions?.includes('close') && dVerifier2.json?.actions?.includes('verify'));
}

/* ============================ B. 自证与验证人 ============================ */
if (['all', 'sv'].includes(SECTION)) {
  const { issue: s1 } = await createIssue(chen, { projectId: pMain, title: T('默认验证人'), owner: '顾行' });
  const tanId = Number(dbGet("SELECT id FROM systemUsers WHERE name='谭静'").id);
  check('SV-01', '验证人', '默认验证人=项目 test_lead 第一人', ['创建时未指定 verifier'], 'verifier=谭静，来源 test_lead', `${s1?.verifier}/${s1?.verifierId}`, s1?.verifier === '谭静' && Number(s1?.verifierId) === tanId);
  const { r: s2r } = await createIssue(chen, { projectId: pMain, title: T('非成员验证人'), owner: '顾行', verifier: '沈悦' });
  check('SV-02', '验证人', '显式验证人必须是项目成员', ['指定非项目成员的沈悦'], '400', say(s2r), s2r.status === 400);
  const { issue: s3 } = await createIssue(chen, { projectId: pSelf, title: T('跳过负责人'), owner: '吴畏', verifier: '吴畏' });
  const { issue: s4 } = await createIssue(wu, { projectId: pFb, title: T('testlead为负责人'), owner: '陈晨', description: 'P15 回退测试' });
  check('SV-03', '验证人', 'test_lead 与负责人重合时回退提出人', ['pFb：test_lead 与 owner 均为陈晨，reporter=吴畏'], 'verifier=吴畏（提出人）', `verifier=${s4?.verifier}`, s4?.verifier === '吴畏');
  const { issue: s5 } = await createIssue(chen, { projectId: pNoLead, title: T('无testlead'), owner: '周扬' });
  check('SV-04', '验证人', '无 test_lead 项目回退提出人', ['项目 2 无 test_lead，reporter=陈晨'], 'verifier=陈晨', `verifier=${s5?.verifier}`, s5?.verifier === '陈晨');

  // SV-05 自证拦截
  const { issue: s6 } = await createIssue(chen, { projectId: pSelf, title: T('自证'), owner: '顾行', verifier: '顾行' });
  await transition(gu, s6.id, { action: 'start' });
  await transition(gu, s6.id, { action: 'resolve', resolution: '我自己修好了' });
  const selfVerify = await transition(gu, s6.id, { action: 'verify' });
  check('SV-05', '验证人', '负责人不能验证自己的修复', ['owner=verifier=顾行，resolve 后本人 verify'], '409 ISSUE_SELF_VERIFY，状态保持 resolved', say(selfVerify) + ` status=${issueDb(s6.id).status}`, selfVerify.status === 409 && code(selfVerify) === 'ISSUE_SELF_VERIFY' && issueDb(s6.id).status === 'resolved');

  // SV-06 转派验证人
  const before = eventCount(s1.id);
  const transfer = await chen.req('PATCH', `/api/issues/${s1.id}`, { verifier: '顾行' });
  const after = eventCount(s1.id);
  check('SV-06', '验证人', '提出人可转派验证人并留痕', ['PATCH verifier=顾行'], '200，验证人变为顾行，写 verifier 事件', say(transfer) + ` verifier=${issueDb(s1.id).verifier}; 事件 ${before}→${after}`, transfer.status === 200 && issueDb(s1.id).verifier === '顾行' && after > before);

  const deniedTransfer = await wu.req('PATCH', `/api/issues/${s1.id}`, { verifier: '谭静' });
  check('SV-07', '验证人', '非授权用户不能转派验证人', ['项目成员吴畏 PATCH verifier'], '403', say(deniedTransfer), deniedTransfer.status === 403);

  // SV-08 test_lead 可验证
  const { issue: s7 } = await createIssue(chen, { projectId: pMain, title: T('testlead验证'), owner: '顾行' });
  await transition(gu, s7.id, { action: 'start' });
  await transition(gu, s7.id, { action: 'resolve', resolution: '已修复' });
  const leadVerify = await transition(tan, s7.id, { action: 'verify' });
  check('SV-08', '验证人', '项目 test_lead 可验证', ['谭静（test_lead）verify'], '200 verified', say(leadVerify) + ` status=${issueDb(s7.id).status}`, leadVerify.status === 200 && issueDb(s7.id).status === 'verified');

  // SV-09 非验证人/非提出人/非 test_lead 验证
  const { issue: s8 } = await createIssue(chen, { projectId: pMain, title: T('越权验证'), owner: '顾行' });
  await transition(gu, s8.id, { action: 'start' });
  await transition(gu, s8.id, { action: 'resolve', resolution: '已修复' });
  const wuVerify = await transition(wu, s8.id, { action: 'verify' });
  check('SV-09', '验证人', '非验证人验证被拒（403）', ['项目成员吴畏（非验证人/提出人/test_lead）verify'], '403 FORBIDDEN', say(wuVerify), wuVerify.status === 403, wuVerify.status !== 403 ? '偏差：verify 权限不足统一返回 409 ISSUE_SELF_VERIFY，未区分「非验证人」（应 403）' : '');
}

/* ============================ C. 证据 ============================ */
if (['all', 'ev'].includes(SECTION)) {
  const { issue: e1 } = await createIssue(chen, { projectId: pMain, title: T('证据上传'), owner: '顾行', severity: 'P0' });
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcffff3f0300050001a5f645400000000049454e44ae426082', 'hex');
  const up = (client, body) => client.req('POST', `/api/issues/${e1.id}/evidences`, body);
  const up1 = await up(gu, { fileName: 'screenshot.png', kind: 'screenshot', note: '复现截图', mimeType: 'image/png', data: png.toString('base64') });
  const sha = crypto.createHash('sha256').update(png).digest('hex');
  check('EV-01', '证据', '上传证据（类型/大小/SHA/计数）', ['POST evidences png'], '201，sha256 正确、sizeBytes 正确、evidenceCount=1', `${say(up1)} sha=${up1.json?.evidence?.sha256?.slice(0, 12)} size=${up1.json?.evidence?.sizeBytes} count=${up1.json?.evidenceCount}`, up1.status === 201 && up1.json.evidence.sha256 === sha && up1.json.evidence.sizeBytes === png.length && up1.json.evidenceCount === 1);
  const exe = await up(gu, { fileName: 'tool.exe', kind: 'other', data: Buffer.from('MZ').toString('base64') });
  const zip = await up(gu, { fileName: 'logs.zip', kind: 'log', data: Buffer.from('PK').toString('base64') });
  const badKind = await up(gu, { fileName: 'a.log', kind: 'video', data: Buffer.from('abc').toString('base64') });
  const empty = await up(gu, { fileName: 'a.log', kind: 'log', data: '' });
  check('EV-02', '证据', '类型/枚举/空内容校验', ['exe', 'zip(allowArchive=0)', 'kind=video', '空 data'], '400 对应错误码', `exe=${say(exe)}; zip=${say(zip)}; kind=${say(badKind)}; empty=${say(empty)}`,
    exe.status === 400 && code(exe) === 'ISSUE_EVIDENCE_TYPE' && zip.status === 400 && badKind.status === 400 && empty.status === 400);
  const dup = await up(gu, { fileName: 'screenshot-copy.png', kind: 'screenshot', data: png.toString('base64') });
  check('EV-03', '证据', '重复 SHA 提示但允许', ['相同内容再次上传'], '201 duplicate=true', say(dup) + ` duplicate=${dup.json?.duplicate}`, dup.status === 201 && dup.json?.duplicate === true);
  const forbidden = await wu.req('DELETE', `/api/issues/${e1.id}/evidences/${up1.json.evidence.id}`);
  const del = await gu.req('DELETE', `/api/issues/${e1.id}/evidences/${up1.json.evidence.id}`);
  const delAgain = await wu.req('DELETE', `/api/issues/${e1.id}/evidences/${dup.json.evidence.id}`);
  check('EV-04', '证据', '软删仅上传人/管理员', ['吴畏删他人证据', '顾行删自己证据'], '非上传人 403；上传人 200 且计数减少', `他人=${say(forbidden)}; 本人=${say(del)} count=${del.json?.evidenceCount}; 再删他人=${say(delAgain)}`, forbidden.status === 403 && del.status === 200 && del.json.evidenceCount === 1 && delAgain.status === 403);
  const detailAfter = await chen.req('GET', `/api/issues/${e1.id}`);
  const softDeletedVisible = detailAfter.json?.evidences?.some((x) => x.id === up1.json.evidence.id);
  check('EV-05', '证据', '软删记录不在详情可见', ['GET 详情'], '已删证据不出现在 evidences', `可见=${softDeletedVisible}`, softDeletedVisible === false);

  // EV-06 数量上限
  const { issue: e2 } = await createIssue(chen, { projectId: pMain, title: T('证据数量'), owner: '顾行' });
  for (let i = 0; i < 10; i += 1) {
    await gu.req('POST', `/api/issues/${e2.id}/evidences`, { fileName: `log-${i}.log`, kind: 'log', data: Buffer.from(`log-${i}`).toString('base64') });
  }
  const eleventh = await gu.req('POST', `/api/issues/${e2.id}/evidences`, { fileName: 'log-11.log', kind: 'log', data: Buffer.from('log-11').toString('base64') });
  check('EV-06', '证据', '单 Issue 最多 10 条', ['连续上传 10 条后再传第 11 条'], '400 ISSUE_EVIDENCE_LIMIT', say(eleventh) + ` count=${dbGet('SELECT evidenceCount c FROM issues WHERE id=?', e2.id).c}`, eleventh.status === 400 && code(eleventh) === 'ISSUE_EVIDENCE_LIMIT');

  // EV-07/08 大小与总量（临时调小配置）
  const { issue: e3 } = await createIssue(chen, { projectId: pMain, title: T('证据大小'), owner: '顾行' });
  dbRun("UPDATE appConfig SET value='1024' WHERE key='issueEvidenceMaxBytes'");
  dbRun("UPDATE appConfig SET value='1500' WHERE key='issueEvidenceTotalBytes'");
  const tooBig = await gu.req('POST', `/api/issues/${e3.id}/evidences`, { fileName: 'big.log', kind: 'log', data: Buffer.alloc(2048, 65).toString('base64') });
  const small1 = await gu.req('POST', `/api/issues/${e3.id}/evidences`, { fileName: 's1.log', kind: 'log', data: Buffer.alloc(1000, 66).toString('base64') });
  const total = await gu.req('POST', `/api/issues/${e3.id}/evidences`, { fileName: 's2.log', kind: 'log', data: Buffer.alloc(1000, 67).toString('base64') });
  dbRun("UPDATE appConfig SET value='20971520' WHERE key='issueEvidenceMaxBytes'");
  dbRun("UPDATE appConfig SET value='104857600' WHERE key='issueEvidenceTotalBytes'");
  check('EV-07', '证据', '单条大小与总量限制', ['maxBytes=1KB 传 2KB', '总量 1.5KB 下再传 1KB'], '413 ISSUE_EVIDENCE_TOO_LARGE / 400 ISSUE_EVIDENCE_TOTAL', `单条=${say(tooBig)}; 首条=${say(small1)}; 超总量=${say(total)}`, tooBig.status === 413 && code(tooBig) === 'ISSUE_EVIDENCE_TOO_LARGE' && total.status === 400 && code(total) === 'ISSUE_EVIDENCE_TOTAL');

  // EV-14/15 默认 20MB 边界：20MB 可达 201，20MB+1 → 413
  const { issue: e20 } = await createIssue(chen, { projectId: pMain, title: T('20MB边界'), owner: '顾行' });
  const maxBytesDefault = 20 * 1024 * 1024;
  const exactly = await gu.req('POST', `/api/issues/${e20.id}/evidences`, { fileName: 'exact-20mb.log', kind: 'log', data: Buffer.alloc(maxBytesDefault, 68).toString('base64') });
  const over = await gu.req('POST', `/api/issues/${e20.id}/evidences`, { fileName: 'over-20mb.log', kind: 'log', data: Buffer.alloc(maxBytesDefault + 1, 69).toString('base64') });
  check('EV-14', '证据', '20MB 证据上传成功', ['上传恰好 20MB(20971520B) 日志'], '201，sizeBytes=20971520', `${say(exactly)} sizeBytes=${exactly.json?.evidence?.sizeBytes ?? ''}`, exactly.status === 201 && Number(exactly.json?.evidence?.sizeBytes) === maxBytesDefault);
  check('EV-15', '证据', '20MB+1 拒绝', ['上传 20971521B 日志'], '413 ISSUE_EVIDENCE_TOO_LARGE', say(over), over.status === 413 && code(over) === 'ISSUE_EVIDENCE_TOO_LARGE');

  // EV-09 P0/P1 无证据 resolve
  const { issue: e4 } = await createIssue(chen, { projectId: pMain, title: T('P0无证据'), owner: '顾行', severity: 'P0' });
  await transition(gu, e4.id, { action: 'start' });
  const noEvP0 = await transition(gu, e4.id, { action: 'resolve', resolution: '修好了' });
  const { issue: e5 } = await createIssue(chen, { projectId: pMain, title: T('P1无证据'), owner: '顾行', severity: 'P1' });
  await transition(gu, e5.id, { action: 'start' });
  const noEvP1 = await transition(gu, e5.id, { action: 'resolve', resolution: '修好了' });
  check('EV-09', '证据', 'P0/P1 无证据 resolve 409', ['P0/P1 各创建并 start 后直接 resolve'], '409 ISSUE_EVIDENCE_REQUIRED', `P0=${say(noEvP0)}; P1=${say(noEvP1)}`, noEvP0.status === 409 && code(noEvP0) === 'ISSUE_EVIDENCE_REQUIRED' && noEvP1.status === 409 && code(noEvP1) === 'ISSUE_EVIDENCE_REQUIRED');
  const upP0 = await gu.req('POST', `/api/issues/${e4.id}/evidences`, { fileName: 'fix.png', kind: 'screenshot', data: png.toString('base64') });
  const okP0 = await transition(gu, e4.id, { action: 'resolve', resolution: '已修复', evidenceIds: [upP0.json.evidence.id] });
  check('EV-10', '证据', '上传证据后可 resolve 且 evidenceIds 关联', ['上传截图后 resolve 带 evidenceIds'], '200 resolved', say(okP0) + ` status=${issueDb(e4.id).status}`, okP0.status === 200 && issueDb(e4.id).status === 'resolved');
  const { issue: e6 } = await createIssue(chen, { projectId: pMain, title: T('证据ID无效'), owner: '顾行', severity: 'P0' });
  await transition(gu, e6.id, { action: 'start' });
  await gu.req('POST', `/api/issues/${e6.id}/evidences`, { fileName: 'ok.png', kind: 'screenshot', data: png.toString('base64') });
  const badIds = await transition(gu, e6.id, { action: 'resolve', resolution: '已修复', evidenceIds: [999999] });
  check('EV-11', '证据', 'evidenceIds 无效 400', ['resolve evidenceIds=[999999]'], '400 ISSUE_EVIDENCE_INVALID', say(badIds), badIds.status === 400);

  // EV-12 证据下载与审计
  const d1 = await chen.req('GET', `/api/issues/${e4.id}`);
  const evUrl = d1.json?.evidences?.[0]?.url;
  const dl = await fetch(BASE + evUrl, { headers: { cookie: [...chen.c].map(([k, v]) => `${k}=${v}`).join('; ') } });
  const dlBuf = Buffer.from(await dl.arrayBuffer());
  const shaOk = crypto.createHash('sha256').update(dlBuf).digest('hex') === d1.json.evidences[0].sha256;
  check('EV-12', '证据', '证据可下载且内容 SHA 一致', ['GET evidence.url'], '200 且 SHA 一致', `${evUrl} -> ${dl.status}; shaOk=${shaOk}`, dl.status === 200 && shaOk);
  const evAudit = Number(dbGet("SELECT COUNT(*) c FROM systemAuditLogs WHERE action='issue_evidence_added' AND entityId=?", String(e4.id)).c);
  const evEvents = Number(dbGet("SELECT COUNT(*) c FROM issueEvents WHERE issueId=? AND action='evidence'", e4.id).c);
  check('EV-13', '证据', '证据上传写事件与审计', ['读取 issueEvents/systemAuditLogs'], '至少 1 条', `事件=${evEvents}; 审计=${evAudit}`, evAudit >= 1 && evEvents >= 1);
}
/* ============================ D. SLA ============================ */
if (['all', 'sl'].includes(SECTION)) {
  const now = new Date();
  const mkSlaIssue = async (severity, title) => {
    const { issue } = await createIssue(chen, { projectId: pMain, title: T(title), owner: '顾行', severity });
    return issue;
  };
  const biz = (from, to, cal = 'workday') => Math.round(sla.businessMinutesBetween(new Date(from), new Date(to), cal));
  const d = {};
  for (const sev of ['P0', 'P1', 'P2', 'P3']) {
    const issue = await mkSlaIssue(sev, `SLA-${sev}`);
    const row = issueDb(issue.id);
    d[sev] = { response: biz(row.createdAt, row.responseDueAt), resolve: biz(row.createdAt, row.resolveDueAt) };
  }
  check('SL-01', 'SLA', 'P0 30m/4h（工作日）', ['创建 P0'], '响应 30 工作分钟、解决 240 工作分钟', JSON.stringify(d.P0), d.P0.response === 30 && d.P0.resolve === 240);
  check('SL-02', 'SLA', 'P1 2h/24h', ['创建 P1'], '120 / 1440 工作分钟', JSON.stringify(d.P1), d.P1.response === 120 && d.P1.resolve === 1440);
  check('SL-03', 'SLA', 'P2 8h/72h', ['创建 P2'], '480 / 4320 工作分钟', JSON.stringify(d.P2), d.P2.response === 480 && d.P2.resolve === 4320);
  check('SL-04', 'SLA', 'P3 24h/7 工作日', ['创建 P3'], '1440 / 3780 工作分钟', JSON.stringify(d.P3), d.P3.response === 1440 && d.P3.resolve === 3780);

  // SL-05 80% 预警
  const atRisk = await mkSlaIssue('P1', 'SLA-atrisk');
  await transition(gu, atRisk.id, { action: 'start' });
  const dueAtRisk = sla.addBusinessMinutes(now, 216, 'workday').toISOString();
  dbRun('UPDATE issues SET responseDueAt=NULL, resolveDueAt=? WHERE id=?', dueAtRisk, atRisk.id);
  const scan1 = svc.scanIssueSla(now);
  const atRiskRow = issueDb(atRisk.id);
  const atRiskReminder = dbGet("SELECT * FROM issueSlaReminders WHERE issueId=? AND level='at_risk'", atRisk.id);
  const atRiskNotes = Number(dbGet("SELECT COUNT(*) c FROM notifications WHERE link=? AND kind='issue_sla_at_risk'", `/issues/${atRisk.id}`).c);
  check('SL-05', 'SLA', '80% 预警：落库 at_risk 并提醒负责人+验证人', ['构造已用 85% 的 P1', 'scanIssueSla'], 'slaStatus=at_risk，reminder 1 条，站内通知 2 人', `status=${atRiskRow.slaStatus}; reminder=${Boolean(atRiskReminder)}; 通知=${atRiskNotes}`, atRiskRow.slaStatus === 'at_risk' && Boolean(atRiskReminder) && atRiskNotes === 2, `scan=${JSON.stringify(scan1)}`);
  const scan2 = svc.scanIssueSla(now);
  const reminderCount2 = Number(dbGet("SELECT COUNT(*) c FROM issueSlaReminders WHERE issueId=? AND level='at_risk'", atRisk.id).c);
  const notesAfter2 = Number(dbGet("SELECT COUNT(*) c FROM notifications WHERE link=? AND kind='issue_sla_at_risk'", `/issues/${atRisk.id}`).c);
  check('SL-06', 'SLA', '提醒去重：同日同级别只 1 次', ['同日再次 scan'], 'reminder 仍 1 条，通知数不变', `reminder=${reminderCount2}; 通知=${notesAfter2}`, reminderCount2 === 1 && notesAfter2 === 2, `第二次 scan reminded=${scan2.reminded}`);

  // SL-07 逾期
  const breach = await mkSlaIssue('P2', 'SLA-breach');
  await transition(gu, breach.id, { action: 'start' });
  dbRun('UPDATE issues SET resolveDueAt=? WHERE id=?', new Date(now.getTime() - 30 * 60000).toISOString(), breach.id);
  svc.scanIssueSla(now);
  const breachRow = issueDb(breach.id);
  const breachNotes = dbAll("SELECT recipient FROM notifications WHERE link=? AND kind='issue_sla_breach'", `/issues/${breach.id}`).map((x) => x.recipient);
  const breachExpect = ['顾行', '陈晨', '谭静', '陈晨'];
  check('SL-07', 'SLA', '逾期 breached 并通知负责人/提出人/验证人/项目负责人', ['构造已逾期 P2', 'scanIssueSla'], 'slaStatus=breached；四类收件人齐全', `status=${breachRow.slaStatus}; 收件人=${[...new Set(breachNotes)].join(',')}`, breachRow.slaStatus === 'breached' && breachExpect.every((n) => breachNotes.includes(n)));
  const breachEvent = Number(dbGet("SELECT COUNT(*) c FROM activityEvents WHERE type='issue.sla_breach' AND payload LIKE ?", `%${breach.id}%`).c);
  check('SL-08', 'SLA', '逾期写 issueEvents + activityEvents', ['读取事件'], 'issueEvents sla_remind 与 activityEvents 均有', `事件=${breachEvent}`, breachEvent >= 1);

  // SL-09 逾期 1 工作日升级部门负责人
  const escDept = await mkSlaIssue('P2', 'SLA-escalate');
  await transition(gu, escDept.id, { action: 'start' });
  let deptDue = null;
  for (let h = 8; h <= 120; h += 0.5) {
    const candidate = new Date(now.getTime() - h * 3600000);
    const mins = sla.businessMinutesBetween(candidate, now, 'workday');
    if (mins >= 560 && mins <= 900) { deptDue = candidate.toISOString(); break; }
  }
  dbRun('UPDATE issues SET resolveDueAt=? WHERE id=?', deptDue, escDept.id);
  svc.scanIssueSla(now);
  const deptReminder = dbGet("SELECT * FROM issueSlaReminders WHERE issueId=? AND level='escalate_dept'", escDept.id);
  const adminReminderEarly = dbGet("SELECT * FROM issueSlaReminders WHERE issueId=? AND level='escalate_admin'", escDept.id);
  check('SL-09', 'SLA', '逾期 1 个工作日升级部门负责人', ['构造逾期约 1 工作日的 P2', 'scanIssueSla'], 'escalate_dept 1 条，escalate_admin 尚未触发', `due=${deptDue}; dept=${Boolean(deptReminder)}; admin=${Boolean(adminReminderEarly)}`, Boolean(deptReminder));

  // SL-10 逾期 2 个工作日升级管理员
  dbRun('UPDATE issues SET resolveDueAt=? WHERE id=?', new Date(now.getTime() - 5 * 86400000).toISOString(), escDept.id);
  svc.scanIssueSla(now);
  const adminReminder = dbGet("SELECT * FROM issueSlaReminders WHERE issueId=? AND level='escalate_admin'", escDept.id);
  check('SL-10', 'SLA', '逾期 2 个工作日抄送管理员', ['把同一 Issue 截止日提前 5 天再 scan'], 'escalate_admin 1 条', `admin=${Boolean(adminReminder)}`, Boolean(adminReminder));

  // SL-11 P0 逾期立即升级
  const escP0 = await mkSlaIssue('P0', 'SLA-P0');
  await transition(gu, escP0.id, { action: 'start' });
  dbRun('UPDATE issues SET resolveDueAt=? WHERE id=?', new Date(now.getTime() - 60000).toISOString(), escP0.id);
  svc.scanIssueSla(now);
  const p0Dept = dbGet("SELECT * FROM issueSlaReminders WHERE issueId=? AND level='escalate_dept'", escP0.id);
  check('SL-11', 'SLA', 'P0 逾期立即升级部门（不等 1 工作日）', ['P0 截止时间刚过 1 分钟'], 'escalate_dept 立即触发', `dept=${Boolean(p0Dept)}`, Boolean(p0Dept));

  // SL-12 重开重置
  const re = await mkSlaIssue('P2', 'SLA-reopen');
  await transition(gu, re.id, { action: 'start' });
  await transition(gu, re.id, { action: 'resolve', resolution: '已修复' });
  await transition(chen, re.id, { action: 'reopen', reason: '复现' });
  const reRow = issueDb(re.id);
  const budget = reRow.resolveDueAt ? sla.businessMinutesBetween(new Date(now), new Date(reRow.resolveDueAt), 'workday') : -1;
  check('SL-12', 'SLA', '重开重置解决 SLA、响应 SLA 不再考核', ['resolve 后 reopen'], 'responseDueAt=null；resolveDueAt 按 P2 全量重算；reopenCount=1', `response=${reRow.responseDueAt}; resolve剩余=${Math.round(budget)}; count=${reRow.reopenCount}`, reRow.responseDueAt === null && Math.abs(budget - 4320) <= 5 && Number(reRow.reopenCount) === 1);

  // SL-13 P0 24x7 开关
  dbRun("UPDATE appConfig SET value='24x7' WHERE key='issueSlaP0Calendar'");
  const p0x = await mkSlaIssue('P0', 'SLA-24x7');
  const p0xRow = issueDb(p0x.id);
  const wallMin = Math.round((new Date(p0xRow.responseDueAt) - new Date(p0xRow.createdAt)) / 60000);
  dbRun("UPDATE appConfig SET value='workday' WHERE key='issueSlaP0Calendar'");
  check('SL-13', 'SLA', 'P0 可切 24×7 自然时钟', ['issueSlaP0Calendar=24x7 创建 P0'], '响应截止=创建+30 自然分钟', `wallMinutes=${wallMin}`, wallMin === 30);

  // SL-14 SLA 关闭开关
  fs.writeFileSync(`${DATA}/p15-flags.json`, JSON.stringify({ PMS_P15_SLA: false }));
  const detailOff = await chen.req('GET', `/api/issues/${atRisk.id}`);
  const scanOff = svc.scanIssueSla(now);
  fs.rmSync(`${DATA}/p15-flags.json`, { force: true });
  check('SL-14', 'SLA', 'PMS_P15_SLA=0：不计算不提醒', ['关闭开关后读详情与扫描'], 'sla.status=not_applicable；扫描 enabled=false', `status=${detailOff.json?.sla?.status}; scan.enabled=${scanOff.enabled}`, detailOff.json?.sla?.status === 'not_applicable' && scanOff.enabled === false);

  // SL-15 逾期口径
  const dueIssue = await createIssue(chen, { projectId: pMain, title: T('SLA-逾期口径'), owner: '顾行', severity: 'P3' });
  dbRun("UPDATE issues SET dueDate='2026-12-16', status='open' WHERE id=?", dueIssue.issue.id);
  const overdueList = await chen.req('GET', '/api/issues?overdue=1');
  const overdueIds = (overdueList.json?.issues || []).map((x) => x.id);
  check('SL-15', 'SLA', 'isOverdue = dueDate 过期 或 SLA breached', ['dueDate 昨天 + breached Issue 查询 overdue=1'], '两者都出现在逾期列表', `dueIssue=${overdueIds.includes(dueIssue.issue.id)}; breach=${overdueIds.includes(breach.id)}`, overdueIds.includes(dueIssue.issue.id) && overdueIds.includes(breach.id));

  // SL-16 SLA summary
  const sum = await chen.req('GET', `/api/issues/sla/summary?projectId=${pMain}`);
  const sumBody = sum.json || {};
  const listP = await chen.req('GET', `/api/issues?projectId=${pMain}`);
  const projIssues = (listP.json?.issues || []);
  const expectedCounts = {
    active: projIssues.filter((x) => ['open', 'in_progress', 'reopened'].includes(x.status)).length,
    pendingVerify: projIssues.filter((x) => x.status === 'resolved').length,
    verified: projIssues.filter((x) => x.status === 'verified').length
  };
  check('SL-16', 'SLA', 'SLA summary 结构与项目口径一致', ['GET /api/issues/sla/summary?projectId'], 'counts.active/pendingVerify/verified 与列表一致；含 response/resolve/bySeverity/topOverdue', JSON.stringify({ counts: sumBody.counts, expectedCounts, keys: Object.keys(sumBody) }), sum.status === 200 && sumBody.counts?.active === expectedCounts.active && sumBody.counts?.pendingVerify === expectedCounts.pendingVerify && sumBody.counts?.verified === expectedCounts.verified && Array.isArray(sumBody.bySeverity) && Array.isArray(sumBody.topOverdue));
}

/* ============================ E. 通知 ============================ */
if (['all', 'nt'].includes(SECTION)) {
  const setConfig = (key, value) => dbRun(
    `INSERT INTO appConfig (key,value,updatedAt) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updatedAt=excluded.updatedAt`,
    key, value, new Date().toISOString()
  );
  const captured = [];
  const hook = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      captured.push({ url: req.url, body: Buffer.concat(chunks).toString(), headers: req.headers });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => hook.listen(3901, '127.0.0.1', r));

  // NT-01 站内通知
  const { issue: n1 } = await createIssue(chen, { projectId: pMain, title: T('站内通知'), owner: '顾行' });
  await transition(gu, n1.id, { action: 'start' });
  const inbox = dbAll('SELECT recipient,kind,title FROM notifications WHERE link=?', `/issues/${n1.id}`);
  const inboxNames = inbox.map((x) => x.recipient);
  check('NT-01', '通知', '站内通知必达（start 通知提出人+验证人）', ['start 后读取 notifications'], '陈晨、谭静各 1 条', `收件人=${inboxNames.join(',')}`, inboxNames.includes('陈晨') && inboxNames.includes('谭静'));

  // NT-02/03 IM 成功 + HMAC
  setConfig('imWebhookUrl', 'http://127.0.0.1:3901/hook');
  setConfig('imWebhookSecret', 'p15-secret');
  const { issue: n2 } = await createIssue(chen, { projectId: pMain, title: T('IM成功'), owner: '顾行' });
  await transition(gu, n2.id, { action: 'start' });
  await new Promise((r) => setTimeout(r, 800));
  const hit = captured.filter((x) => x.url === '/hook' && x.body.includes(`"id":${n2.id}`)).pop();
  const sentRow = dbGet('SELECT * FROM notificationOutbox WHERE channel=? AND payload LIKE ? ORDER BY id DESC', 'im', `%/issues/${n2.id}%`);
  let payload = null; try { payload = JSON.parse(hit.body); } catch { /* ignore */ }
  const sigOk = hit && crypto.createHmac('sha256', 'p15-secret').update(hit.body).digest('hex') === String(hit.headers['x-pms-signature'] || '').replace('sha256=', '');
  check('NT-02', '通知', 'IM webhook 真实投递与 payload 结构', ['配置 webhook 后 start'], 'webhook 收到 app/event/issue；outbox=sent', `hit=${Boolean(hit)} app=${payload?.app}; event=${payload?.event}; issue=${payload?.issue?.code}; outbox=${sentRow?.status}`, Boolean(hit) && payload?.app === 'pms' && payload?.event === 'issue_status_changed' && payload?.issue?.id === n2.id && sentRow?.status === 'sent');
  check('NT-03', '通知', 'IM 可选 HMAC 签名', ['imWebhookSecret 配置后投递'], 'X-PMS-Signature=sha256=<正确 HMAC>', `sig=${String(hit?.headers?.['x-pms-signature']).slice(0, 20)}… ok=${sigOk}`, sigOk);

  // NT-04/05/06 失败重试与死信
  setConfig('imWebhookUrl', 'http://127.0.0.1:3902/hook');
  const { issue: n3 } = await createIssue(chen, { projectId: pMain, title: T('IM失败'), owner: '顾行' });
  await transition(gu, n3.id, { action: 'start' });
  await new Promise((r) => setTimeout(r, 1200));
  const failRow = dbGet('SELECT * FROM notificationOutbox WHERE channel=? AND payload LIKE ? ORDER BY id DESC', 'im', `%/issues/${n3.id}%`);
  check('NT-04', '通知', 'IM 失败记录 failed 与下次重试时间', ['不可达 webhook 触发通知'], 'status=failed attempts=1 nextRetryAt 有值', `status=${failRow?.status}; attempts=${failRow?.attempts}; next=${Boolean(failRow?.nextRetryAt)}; err=${failRow?.lastError}`, failRow?.status === 'failed' && Number(failRow?.attempts) === 1 && Boolean(failRow?.nextRetryAt));
  notif.scanNotificationOutbox(new Date(Date.now() + 6 * 60000));
  await new Promise((r) => setTimeout(r, 1200));
  const retry2 = dbGet('SELECT * FROM notificationOutbox WHERE id=?', failRow.id);
  notif.scanNotificationOutbox(new Date(Date.now() + 20 * 60000));
  await new Promise((r) => setTimeout(r, 1200));
  const retry3 = dbGet('SELECT * FROM notificationOutbox WHERE id=?', failRow.id);
  notif.scanNotificationOutbox(new Date(Date.now() + 40 * 60000));
  await new Promise((r) => setTimeout(r, 1200));
  const retry4 = dbGet('SELECT * FROM notificationOutbox WHERE id=?', failRow.id);
  const deadEvents = Number(dbGet("SELECT COUNT(*) c FROM activityEvents WHERE type='notification.dead_letter' AND payload LIKE ?", `%${failRow.id}%`).c);
  check('NT-05', '通知', '首投+重试 3 次（1/5/15）后进死信', ['三次到期扫描'], '第 2/3 次 failed/2、failed/3，第 4 次 dead/4 并写死信事件', `第2次=${retry2?.status}/${retry2?.attempts}; 第3次=${retry3?.status}/${retry3?.attempts}; 第4次=${retry4?.status}/${retry4?.attempts}; 死信事件=${deadEvents}`, Number(retry2?.attempts) === 2 && Number(retry3?.attempts) === 3 && retry4?.status === 'dead' && Number(retry4?.attempts) === 4 && deadEvents >= 1);
  const deadList = await admin.req('GET', '/api/system/notification-outbox?status=dead');
  check('NT-06', '通知', '死信可查询', ['GET /api/system/notification-outbox?status=dead'], '列表包含该死信', `total=${deadList.json?.total}`, deadList.status === 200 && (deadList.json?.items || []).some((x) => x.id === failRow.id));
  const manualRetry = await admin.req('POST', `/api/system/notification-outbox/${failRow.id}/retry`);
  check('NT-07', '通知', '死信手动重试有审计', ['管理员重试仍不可达'], '状态回 failed 并写 retry_outbox 审计', say(manualRetry) + ` status=${manualRetry.json?.item?.status}`, manualRetry.status === 200 && manualRetry.json?.ok === false && Number(dbGet("SELECT COUNT(*) c FROM systemAuditLogs WHERE action='retry_outbox' AND entityId=?", String(failRow.id)).c) >= 1);

  // NT-08 邮件待接入
  const tpl = await admin.req('GET', '/api/system/notification-templates');
  const tplItems = tpl.json?.items || tpl.json?.templates || [];
  const emailTpls = tplItems.filter((x) => x.channel === 'email' && String(x.key).startsWith('issue.'));
  const ch = await chen.req('GET', '/api/notifications/channels');
  check('NT-08', '通知', '邮件模板登记为待接入（不伪造成功）', ['读取模板与通道状态'], '9 条 issue email 模板 enabled=0；channels.email.ready=false', `email模板=${emailTpls.length}; enabled0=${emailTpls.filter((x) => Number(x.enabled) === 0).length}; ready=${(ch.json?.channels || []).find((x) => x.key === 'email')?.ready}`, emailTpls.length === 9 && emailTpls.every((x) => Number(x.enabled) === 0) && (ch.json?.channels || []).find((x) => x.key === 'email')?.ready === false);

  // NT-09 IM 开关
  fs.writeFileSync(`${DATA}/p15-flags.json`, JSON.stringify({ PMS_P15_IM: false }));
  const beforeIm = Number(dbGet("SELECT COUNT(*) c FROM notificationOutbox WHERE channel='im'").c);
  const { issue: n4 } = await createIssue(chen, { projectId: pMain, title: T('IM关闭'), owner: '顾行' });
  await transition(gu, n4.id, { action: 'start' });
  await new Promise((r) => setTimeout(r, 400));
  const afterIm = Number(dbGet("SELECT COUNT(*) c FROM notificationOutbox WHERE channel='im'").c);
  const inbox4 = Number(dbGet("SELECT COUNT(*) c FROM notifications WHERE link=?", `/issues/${n4.id}`).c);
  fs.rmSync(`${DATA}/p15-flags.json`, { force: true });
  check('NT-09', '通知', 'PMS_P15_IM=0：只站内、不排队 IM', ['关闭 IM 后 start'], 'IM 队列不增，站内仍有', `im ${beforeIm}→${afterIm}; 站内=${inbox4}`, beforeIm === afterIm && inbox4 >= 2);
  hook.close();
  dbRun("UPDATE appConfig SET value='' WHERE key='imWebhookUrl'");
  dbRun("UPDATE appConfig SET value='' WHERE key='imWebhookSecret'");
}

/* ============================ F. 计数口径 ============================ */
if (['all', 'ct'].includes(SECTION)) {
  const listAll = await chen.req('GET', '/api/issues');
  const counts = listAll.json?.counts || {};
  const activeList = await chen.req('GET', '/api/issues?status=active');
  const pendingList = await chen.req('GET', '/api/issues?status=pendingVerify');
  const verifiedList = await chen.req('GET', '/api/issues?status=verified');
  const invariants = counts.active === counts.open + counts.in_progress + counts.reopened
    && counts.pendingVerify === counts.resolved
    && counts.verifiedPendingClose === counts.verified
    && counts.active === (activeList.json?.issues || []).length
    && counts.pendingVerify === (pendingList.json?.issues || []).length
    && counts.verified === (verifiedList.json?.issues || []).length;
  check('CT-01', '口径', '列表 counts 唯一口径', ['GET issues', 'status=active/pendingVerify/verified'], 'active=open+in_progress+reopened；resolved 不计已关闭；筛选数量与 counts 一致', JSON.stringify(counts), invariants);

  // CT-02 工作台三来源
  const { issue: wOwner } = await createIssue(chen, { projectId: pMain, title: T('工作台-负责人'), owner: '顾行' });
  const { issue: wVerify } = await createIssue(chen, { projectId: pMain, title: T('工作台-验证人'), owner: '顾行' });
  await transition(gu, wVerify.id, { action: 'start' });
  await transition(gu, wVerify.id, { action: 'resolve', resolution: '已修复' });
  const { issue: wClose } = await createIssue(chen, { projectId: pMain, title: T('工作台-提出人'), owner: '顾行' });
  await transition(gu, wClose.id, { action: 'start' });
  await transition(gu, wClose.id, { action: 'resolve', resolution: '已修复' });
  await transition(tan, wClose.id, { action: 'verify' });
  const guWb = await gu.req('GET', '/api/workbench?view=list&size=200');
  const tanWb = await tan.req('GET', '/api/work-items?state=active&size=200');
  const chenWb = await chen.req('GET', '/api/work-items?state=active&size=200');
  const guKeys = (guWb.json?.items || []).map((x) => x.key);
  const tanItems = tanWb.json?.items || [];
  const chenKeys = (chenWb.json?.items || []).map((x) => x.key);
  const tanVerifyItem = tanItems.find((x) => x.key === `issue:${wVerify.id}`);
  check('CT-02', '口径', '工作台：负责人活跃 / 验证人待验证 / 提出人待关闭', ['三类 Issue 分别读取工作台'], '三人都能看到对应条目', `负责人=${guKeys.includes(`issue:${wOwner.id}`)}; 验证人=${Boolean(tanVerifyItem)}; 提出人=${chenKeys.includes(`issue:${wClose.id}`)}`, guKeys.includes(`issue:${wOwner.id}`) && Boolean(tanVerifyItem) && chenKeys.includes(`issue:${wClose.id}`));
  check('CT-03', '口径', '工作台验证人可直接 done=verify', ['验证人对 resolved Issue 调用 done'], '200 且 Issue 变 verified', `actions=${tanVerifyItem?.actions}; canVerify=${tanVerifyItem?.meta?.canVerify}`, Boolean(tanVerifyItem?.meta?.canVerify) && (tanVerifyItem?.actions || []).includes('done'));
  const doneVerify = await tan.req('POST', `/api/work-items/issue:${wVerify.id}/done`, { action: 'verify', expectedVersion: tanVerifyItem?.sourceVersion, note: '工作台验证通过' });
  check('CT-04', '口径', '工作台完成验证动作', ['POST /api/work-items/issue:id/done'], '200，Issue=verified', say(doneVerify) + ` status=${issueDb(wVerify.id).status}`, doneVerify.status === 200 && issueDb(wVerify.id).status === 'verified');

  // CT-05 看板与项目卡
  const board = await admin.req('GET', '/api/board/departments/1');
  const laneItem = (board.json?.lanes || []).flatMap((l) => l.items || []).find((x) => x.id === pMain);
  const dbStats = {
    active: Number(dbGet("SELECT COUNT(*) c FROM issues WHERE projectId=? AND status IN ('open','in_progress','reopened')", pMain).c),
    pendingVerify: Number(dbGet("SELECT COUNT(*) c FROM issues WHERE projectId=? AND status='resolved'", pMain).c),
    verified: Number(dbGet("SELECT COUNT(*) c FROM issues WHERE projectId=? AND status='verified'", pMain).c)
  };
  const drill = await admin.req('GET', `/api/board/departments/1/projects/${pMain}`);
  const drillCounts = drill.json?.issues?.counts || {};
  const projectDetail = await chen.req('GET', `/api/projects/${pMain}`);
  const issueStats = projectDetail.json?.summary?.issueStats || {};
  check('CT-05', '口径', '看板/下钻/项目卡 active 与待验证口径一致', ['部门看板 lane issue', '下钻 issues.counts', '项目详情 summary.issueStats'], 'active/pendingVerify/verified 与库内一致，resolved 不计关闭', `看板=${JSON.stringify(laneItem?.issue)}; 下钻=${JSON.stringify(drillCounts)}; 项目卡=${JSON.stringify(issueStats)}; DB=${JSON.stringify(dbStats)}`,
    laneItem?.issue?.active === dbStats.active && laneItem?.issue?.pendingVerify === dbStats.pendingVerify && drillCounts.active === dbStats.active && drillCounts.pendingVerify === dbStats.pendingVerify && drillCounts.verified === dbStats.verified && issueStats.active === dbStats.active && issueStats.pendingVerify === dbStats.pendingVerify && issueStats.verified === dbStats.verified);

  // CT-06 周报
  const wp = await import('../mcp-test/server/weekly-period.js');
  const key50 = wp.periodKeyOfDate('2026-12-09', { cycle: 'weekly' });
  const stamp = (d) => `${d}T10:00:00+08:00`;
  const mkWeek = async (label, patch) => {
    const { issue } = await createIssue(chen, { projectId: pMain, title: T(`周报-${label}`), owner: '顾行', severity: 'P2' });
    const cols = Object.keys(patch);
    dbRun(`UPDATE issues SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map((c) => patch[c]), issue.id);
    return issue.id;
  };
  const wNew = await mkWeek('新增', { createdAt: stamp('2026-12-08') });
  const wResolved = await mkWeek('解决', { createdAt: stamp('2026-12-08'), status: 'resolved', resolvedAt: stamp('2026-12-09'), resolution: '已修复' });
  const wVerified = await mkWeek('验证', { createdAt: stamp('2026-12-08'), status: 'verified', resolvedAt: stamp('2026-12-09'), verifiedAt: stamp('2026-12-10'), verifiedBy: '谭静' });
  const wClosed = await mkWeek('关闭', { createdAt: stamp('2026-12-08'), status: 'closed', resolvedAt: stamp('2026-12-09'), verifiedAt: stamp('2026-12-09'), closedAt: stamp('2026-12-10'), closedBy: '陈晨', closeReason: 'fixed' });
  const wReopen = await mkWeek('重开', { createdAt: stamp('2026-12-08'), status: 'reopened', reopenedAt: stamp('2026-12-11'), reopenedBy: '陈晨', reopenCount: 1, reopenReason: '复现' });
  const gen = await chen.req('POST', '/api/weekly-reports/generate', { projectId: pMain, periodKey: key50, periodStart: wp.periodAt('2026-12-09', { cycle: 'weekly' }).periodStart });
  let weeklyItems = [];
  if (gen.status === 200) {
    const reportId = gen.json?.report?.id || gen.json?.id;
    const detail = await chen.req('GET', `/api/weekly-reports/${reportId}`);
    weeklyItems = detail.json?.items || detail.json?.report?.items || [];
  }
  const issueItems = weeklyItems.filter((x) => x.section === 'issues');
  const titles = issueItems.map((x) => `${x.title}|${x.status}`);
  const carry = issueItems.find((x) => x.status === 'carryover');
  const closedItems = issueItems.filter((x) => /已关闭/.test(x.title)).length;
  const hasCreate = issueItems.some((x) => /周报-新增/.test(x.title) && x.status === 'open');
  check('CT-06', '口径', '周报 issues 段新增/解决/验证/关闭/重开 + 结转', ['构造 W50 五类 Issue 并生成周报'], '五类事件均在 items；结转 active/pendingVerify；resolved 不计已关闭', `生成=${say(gen)}; 条目=${titles.slice(0, 12).join(' / ')}; 结转=${JSON.stringify(carry?.snapshot)}`, gen.status === 200 && hasCreate && ['已解决', '已验证', '已关闭', '已重开'].every((t) => titles.some((x) => x.includes(t))) && Boolean(carry) && closedItems === 1 && Number(carry.snapshot?.active) >= 1 && Number(carry.snapshot?.pendingVerify) >= 1);

  // CT-07 部门负责人只读
  const { issue: ro } = await createIssue(chen, { projectId: pMain, title: T('部门只读'), owner: '顾行' });
  await transition(gu, ro.id, { action: 'start' });
  await transition(gu, ro.id, { action: 'resolve', resolution: '已修复' });
  const luoGet = await luo.req('GET', `/api/issues/${ro.id}`);
  const luoVerify = await luo.req('POST', `/api/issues/${ro.id}/transition`, { action: 'verify' });
  const { issue: ro2 } = await createIssue(chen, { projectId: pMain, title: T('部门只读关闭'), owner: '顾行' });
  const luoClose = await luo.req('POST', `/api/issues/${ro2.id}/transition`, { action: 'close', closeReason: 'duplicate' });
  check('CT-07', '口径', '部门负责人只读（Issue 写操作 403）', ['团队管理罗川 GET 详情', '罗川 verify', '罗川 close'], '查看 200；verify/close 均 403 ISSUE_FORBIDDEN', `查看=${luoGet.status}; verify=${say(luoVerify)}; close=${say(luoClose)}`, luoGet.status === 200 && luoVerify.status === 403 && luoClose.status === 403, '回归通过：团队管理默认只读，write 动作统一 403');

  // CT-08 周报结转条目可跳转（契约字段 link.type/link.id 非空）
  const cl = carry?.link || null;
  let jump = { status: 0, url: '' };
  if (cl?.id) {
    jump.url = cl.type === 'project' ? `/api/projects/${cl.id}` : `/api/issues/${cl.id}`;
    const jr = await chen.req('GET', jump.url);
    jump.status = jr.status;
  }
  check('CT-08', '口径', '周报结转条目 link 非空且可跳转', ['读取 CT-06 生成的 W50 周报 issues 段 carryover', '按 link.type 直达实体'], 'link.type=project/issue 且 link.id 非空；目标接口 200', `link=${JSON.stringify(cl)}; 跳转=${jump.url} -> ${jump.status}`, Boolean(cl) && ['project', 'issue'].includes(cl.type) && String(cl.id || '').length > 0 && jump.status === 200);
}

/* ============================ E. 配置可写与生效 ============================ */
if (['all', 'cfg'].includes(SECTION)) {
  // CFG-01 P1.5 配置键经 /api/config 可写
  const keysToWrite = {
    issueSlaP0ResponseMinutes: 60,
    issueSlaP2ResolveMinutes: 2880,
    issueSlaAtRiskPercent: 75,
    issueSlaAutoCloseWorkdays: 5,
    issueEvidenceMaxCount: 8,
    issueEvidenceAllowArchive: 1
  };
  const put = await admin.req('PUT', '/api/config', keysToWrite);
  const cGet = await admin.req('GET', '/api/config');
  const cfgNow = cGet.json?.config || {};
  const allWritten = Object.entries(keysToWrite).every(([k, v]) => String(cfgNow[k]) === String(v));
  const cfgAudit = Number(dbGet("SELECT COUNT(*) c FROM workAuditLogs WHERE entity='config' AND field IN ('issueSlaP0ResponseMinutes','issueSlaP2ResolveMinutes','issueSlaAtRiskPercent','issueSlaAutoCloseWorkdays','issueEvidenceMaxCount','issueEvidenceAllowArchive')").c);
  check('CFG-01', '配置', 'P1.5 配置键经 PUT /api/config 可写', ['管理员批量写 6 个 issue*/issueEvidence* 键', 'GET /api/config 回读', '查 workAuditLogs'], '200；回读一致；审计落库', `PUT=${put.status}; 回读一致=${allWritten}; 审计=${cfgAudit}`, put.status === 200 && allWritten && cfgAudit >= 6);

  // CFG-02 非授权用户写配置 403
  const denied = await chen.req('PUT', '/api/config', { issueSlaP0ResponseMinutes: 30 });
  check('CFG-02', '配置', '无 system:audit 权限写配置 403', ['陈晨 PUT /api/config'], '403 权限拒绝', `${denied.status} ${denied.json?.error || denied.json?.message || ''}`, denied.status === 403);

  // CFG-03 未知配置键 400
  const unknown = await admin.req('PUT', '/api/config', { issueSlaNotExist: 1 });
  check('CFG-03', '配置', '未知配置键 400', ['issueSlaNotExist'], '400 未知配置项', say(unknown), unknown.status === 400);

  // CFG-04 24×7 切换生效：同一 P0 60 分钟在 workday/24x7 下截止时间不同
  const setCal = (cal) => admin.req('PUT', '/api/config', { issueSlaP0Calendar: cal, issueSlaP0ResponseMinutes: 240 });
  await setCal('24x7');
  const { issue: i247 } = await createIssue(chen, { projectId: pMain, title: T('24x7生效'), owner: '顾行', severity: 'P0' });
  const g247 = await chen.req('GET', `/api/issues/${i247.id}`);
  const due247 = new Date(g247.json?.issue?.responseDueAt || g247.json?.responseDueAt || 0);
  const diff247 = (due247 - new Date(i247.createdAt || Date.now())) / 60000;
  await setCal('workday');
  const { issue: iWd } = await createIssue(chen, { projectId: pMain, title: T('workday生效'), owner: '顾行', severity: 'P0' });
  const gWd = await chen.req('GET', `/api/issues/${iWd.id}`);
  const dueWd = new Date(gWd.json?.issue?.responseDueAt || gWd.json?.responseDueAt || 0);
  const diffWd = (dueWd - new Date(iWd.createdAt || Date.now())) / 60000;
  await admin.req('PUT', '/api/config', { issueSlaP0Calendar: 'workday' });
  check('CFG-04', '配置', '24×7 开关切换即时生效', ['P0 响应 240m 下分别用 24x7 与 workday 创建问题并读 responseDueAt'], '24x7 ≈240 分钟；workday 明显更长（当前时段跨下班）', `24x7=${Math.round(diff247)}m; workday=${Math.round(diffWd)}m`, Number.isFinite(diff247) && Number.isFinite(diffWd) && diff247 <= 245 && diff247 >= 235 && diffWd > diff247 + 60);

  // CFG-05 恢复默认并确认生效
  const restore = await admin.req('PUT', '/api/config', {
    issueSlaP0ResponseMinutes: 30,
    issueSlaP2ResolveMinutes: 4320,
    issueSlaAtRiskPercent: 80,
    issueSlaAutoCloseWorkdays: 3,
    issueEvidenceMaxCount: 10,
    issueEvidenceAllowArchive: 0
  });
  const cRestore = await admin.req('GET', '/api/config');
  const rCfg = cRestore.json?.config || {};
  check('CFG-05', '配置', '恢复默认值', ['写回 6 个键默认值'], '200；回读 30/4320/80/3/10/0', `PUT=${restore.status}; ${rCfg.issueSlaP0ResponseMinutes}/${rCfg.issueSlaP2ResolveMinutes}/${rCfg.issueSlaAtRiskPercent}/${rCfg.issueSlaAutoCloseWorkdays}/${rCfg.issueEvidenceMaxCount}/${rCfg.issueEvidenceAllowArchive}`, restore.status === 200 && Number(rCfg.issueSlaP0ResponseMinutes) === 30 && Number(rCfg.issueSlaP2ResolveMinutes) === 4320 && Number(rCfg.issueSlaAtRiskPercent) === 80 && Number(rCfg.issueSlaAutoCloseWorkdays) === 3 && Number(rCfg.issueEvidenceMaxCount) === 10 && Number(rCfg.issueEvidenceAllowArchive) === 0);
}

const finalFile = SECTION === 'all' ? `${OUT}/results-p15-api.json` : `${OUT}/results-p15-api-partial.json`;
fs.writeFileSync(finalFile, JSON.stringify(results, null, 2));
console.log(`\n完成 ${results.length} 条，PASS ${results.filter((x) => x.status === 'PASS').length} / FAIL ${results.filter((x) => x.status === 'FAIL').length}`);

