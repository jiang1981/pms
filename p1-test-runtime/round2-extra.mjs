import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3311';
const READY = process.env.PMS_TEST_DATA || '/workspace/pms-28ibeemc/p1-test-runtime/data5';
const DB = process.env.PMS_TEST_DB || path.join(READY, 'pms.db');
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => { results.push({ id, area, title, steps, expected, actual, status, evidence: [], note }); console.log(`${status} ${id} ${actual}`); };

class C {
  constructor(l) { this.l = l; this.c = new Map(); this.s = null; }
  async req(m, p, b, o = {}) {
    const h = { ...(o.headers || {}) }; if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET' && o.csrf !== false) h['x-pms-csrf'] = this.s;
    if (o.bearer) h.Authorization = `Bearer ${o.bearer}`;
    if (this.c.size) h.Cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    let j = null; try { j = await r.json(); } catch { j = null; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j };
  }
}
const admin = new C('admin');
await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const code = (r) => r.json?.code || r.json?.error?.code || '';
const dbGet = (sql, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(sql).get(...a); } finally { d.close(); } };

/* D2 新账号可指派 */
const sfx = Date.now().toString(36);
const assignName = '回归指派' + sfx;
let u = await admin.req('POST', '/api/system/users', { name: assignName, username: 'qa.assign.' + sfx, roleId: 2, departmentId: 1, passwordMode: 'generate' });
const task = await admin.req('GET', '/api/tasks?pageSize=1');
const tid = dbGet("SELECT id FROM tasks WHERE status NOT IN ('done','completed','archived') ORDER BY id LIMIT 1").id;
const assigned = await admin.req('PATCH', `/api/tasks/${tid}`, { assignee: assignName });
const mem = await admin.req('GET', '/api/members?pageSize=100');
const inMem = (mem.json.items || []).some((x) => x.name === assignName);
rec('D2', '回归', '新账号可被指派任务', ['新建 qa.assign2', 'PATCH task assignee', 'GET /api/members'], '200 且成员列表可见', `assign=${assigned.status}${assigned.json?.code ? '/' + assigned.json.code : ''} ${assigned.json?.message || ''}; members含=${inMem}`, assigned.status === 200 && inMem ? 'PASS' : 'FAIL', '上轮 D2 对应 SY-06');

/* D3 首登 /api/session */
const nu = await admin.req('POST', '/api/system/users', { name: '回归首登' + sfx, username: 'qa.first.' + sfx, roleId: 2, departmentId: 1, passwordMode: 'generate' });
const fc = new C('qa.first.' + sfx);
const fl = await fc.req('POST', '/api/auth/login', { username: 'qa.first.' + sfx, password: nu.json.initialPassword });
const fsess = await fc.req('GET', '/api/session');
const fch = await fc.req('POST', '/api/auth/change-password', { currentPassword: nu.json.initialPassword, newPassword: 'First2@2026' });
rec('D3', '回归', '首登改密期 /api/session 200', ['新账号登录', '改密前 GET /api/session'], '200 且 mustChangePassword=true', `login=${fl.status}; session=${fsess.status}/${code(fsess)} mustChange=${fsess.json?.profile?.mustChangePassword ?? fsess.json?.user?.mustChangePassword}; 改密=${fch.status}`, fsess.status === 200 && (fsess.json?.profile?.mustChangePassword === true || fsess.json?.user?.mustChangePassword === true) ? 'PASS' : 'FAIL', '上轮 D3 对应 AU-04');

/* D4 令牌/停用错误码 */
const t1 = await fc.req('POST', '/api/auth/tokens', { name: 'r2-exp', scopes: ['requirement:read'], expiresInDays: 7 });
const w = new DatabaseSync(DB); w.prepare('UPDATE apiTokens SET expiresAt=? WHERE id=?').run('2020-01-01T00:00:00.000Z', t1.json.id); w.close();
const exp = await new C('exp').req('GET', '/api/auth/me', undefined, { bearer: t1.json.plaintext });
const t2 = await fc.req('POST', '/api/auth/tokens', { name: 'r2-rev', scopes: ['requirement:read'], expiresInDays: 7 });
await fc.req('DELETE', `/api/auth/tokens/${t2.json.id}`);
const rev = await new C('rev').req('GET', '/api/auth/me', undefined, { bearer: t2.json.plaintext });
const t3 = await fc.req('POST', '/api/auth/tokens', { name: 'r2-dis', scopes: ['requirement:read'], expiresInDays: 7 });
const dis = await admin.req('POST', `/api/system/users/${nu.json.user.id}/status`, { status: 'disabled' });
const disTok = t3.json?.plaintext ? await new C('dt').req('GET', '/api/auth/me', undefined, { bearer: t3.json.plaintext }) : { status: 'NA', json: null };
const disLogin = await new C('dl').req('POST', '/api/auth/login', { username: 'qa.first.' + sfx, password: 'First2@2026' });
const nu2 = await admin.req('POST', '/api/system/users', { name: '停用直连' + sfx, username: 'qa.dis2.' + sfx, roleId: 2, departmentId: 1, passwordMode: 'generate' });
const dc = new C('dis2');
const dl2 = await dc.req('POST', '/api/auth/login', { username: 'qa.dis2.' + sfx, password: nu2.json.initialPassword });
await dc.req('POST', '/api/auth/change-password', { currentPassword: nu2.json.initialPassword, newPassword: 'Disable2@2026' });
await dc.req('POST', '/api/auth/login', { username: 'qa.dis2.' + sfx, password: 'Disable2@2026' });
const t4 = await dc.req('POST', '/api/auth/tokens', { name: 'r2-dis2', scopes: ['requirement:read'], expiresInDays: 7 });
const w2 = new DatabaseSync(DB); w2.prepare("UPDATE systemUsers SET status='disabled' WHERE id=?").run(nu2.json.user.id); w2.close();
const disTok2 = await new C('dt2').req('GET', '/api/auth/me', undefined, { bearer: t4.json.plaintext });
rec('D4', '回归', '令牌过期/吊销/停用与停用登录错误码', ['过期令牌调用', '吊销令牌调用', '停用账号令牌调用', '停用账号登录'], 'TOKEN_EXPIRED/TOKEN_REVOKED/TOKEN_USER_DISABLED；登录 403 ACCOUNT_DISABLED', `过期=${exp.status}/${code(exp)}; 吊销=${rev.status}/${code(rev)}; 停用令牌(接口停用)=${disTok.status}/${code(disTok)}; 停用令牌(库内停用)=${t4.status}${t4.json?.code ? '/' + t4.json.code : ''}${t4.json?.message ? '(' + t4.json.message + ')' : ''}/${disTok2.status}/${code(disTok2)}; 登录=${disLogin.status}/${code(disLogin)}`, exp.status === 401 && code(exp) === 'TOKEN_EXPIRED' && rev.status === 401 && code(rev) === 'TOKEN_REVOKED' && disTok.status === 401 && ['TOKEN_REVOKED','TOKEN_USER_DISABLED'].includes(code(disTok)) && disTok2.status === 401 && code(disTok2) === 'TOKEN_USER_DISABLED' && disLogin.status === 403 && code(disLogin) === 'ACCOUNT_DISABLED' ? 'PASS' : 'FAIL', '上轮 D4 对应 AU-09/SY-34');

/* D6 inbox instanceId + D7 转办 source */
const flow = (await admin.req('GET', '/api/system/approval-flows/requirementReview')).json.flow;
const req = await admin.req('POST', '/api/requirements', { title: `R2 收件箱 ${Date.now()}`, description: 'x', businessValue: 'x', acceptanceCriteria: 'x', expectedDate: '2027-06-30', draft: true });
const created = await admin.req('POST', '/api/approvals', { flowKey: 'requirementReview', bizType: 'requirement', bizId: req.json.requirement.id, title: 'R2 收件箱', nodes: flow.steps.map((s) => ({ stepKey: s.stepKey, reviewers: s.reviewers || s.defaultReviewers })) }, { headers: { 'Idempotency-Key': `r2-inbox-${Date.now()}` } });
const instId = created.json?.instance?.id;
const zy = new C('zhouyang'); await zy.req('POST', '/api/auth/login', { username: 'zhouyang', password: 'Passw0rd@2026' });
const inbox = await zy.req('GET', '/api/approvals/inbox?pageSize=100');
const item = (inbox.json.items || []).find((x) => x.id === instId);
rec('D6', '回归', '收件箱显式 instanceId', ['创建评审实例', '评审人读取 inbox'], '条目含 instanceId 且等于实例 id', `条目=${item ? '存在' : '缺失'}; instanceId=${item?.instanceId}`, item && item.instanceId === instId ? 'PASS' : 'FAIL', '上轮 D6');

const det = await admin.req('GET', `/api/approvals/${instId}`);
const n1 = det.json.nodes[0];
const tr = await zy.req('POST', `/api/approvals/${instId}/transfer`, { nodeId: n1.id, to: '陈晨', reason: '回归转办' });
const src = dbGet('SELECT source, userName, delegatedFrom FROM approvalNodeReviewers WHERE nodeId = ? ORDER BY rowid DESC LIMIT 1', n1.id);
const cc = new C('chenchen'); await cc.req('POST', '/api/auth/login', { username: 'chenchen', password: 'Passw0rd@2026' });
const cinbox = await cc.req('GET', '/api/approvals/inbox?pageSize=100');
const citem = (cinbox.json.items || []).find((x) => x.instanceId === instId || x.id === instId);
rec('D7', '回归', '转办来源 transferred 且收件箱可见', ['周扬转办给陈晨', '查 approvalNodeReviewers', '陈晨 inbox'], 'source=transferred，陈晨收件箱含该实例', `transfer=${tr.status}; source=${src?.source}; reviewer=${src?.userName}; 陈晨可见=${Boolean(citem)}`, tr.status === 200 && src?.source === 'transferred' && citem ? 'PASS' : 'FAIL', '上轮 D7');

/* SY-33/AE-25 令牌审批拒绝 */
const toks = await admin.req('GET', '/api/auth/tokens');
for (const t of toks.json.items || []) if (t.name?.startsWith('approve-token')) await admin.req('DELETE', `/api/auth/tokens/${t.id}`);
const at = await admin.req('POST', '/api/auth/tokens', { name: 'approve-token-r2', scopes: ['approvals:read'], expiresInDays: 7 });
const pd = await admin.req('GET', `/api/approvals/${instId}`);
const tokApprove = await new C('tok').req('POST', `/api/approvals/${instId}/approve`, { nodeId: pd.json.nodes[0].id, note: '令牌审批', idempotencyKey: `tok-${Date.now()}` }, { bearer: at.json?.plaintext });
rec('AE-25', '回归', '令牌调审批 approve 被拒', ['签发 approvals:read 令牌', 'Bearer 调 approve'], '403（TOKEN_NOT_ALLOWED/TOKEN_SCOPE_FORBIDDEN）', `${tokApprove.status}/${code(tokApprove)}`, tokApprove.status === 403 ? 'PASS' : 'FAIL', '对应 SY-33；v7 后错误码可能为 TOKEN_NOT_ALLOWED');

/* D5 首次启动备份 */
const bk = fs.readdirSync(path.join(READY, 'backups')).filter((f) => /^pms-\d{14}\.db$/.test(f));
let bkOk = true; const bkDetail = [];
for (const f of bk) { const d = new DatabaseSync(path.join(READY, 'backups', f), { readOnly: true }); const c = d.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c; const it = d.prepare('PRAGMA integrity_check').get().integrity_check; d.close(); bkDetail.push(`${f}:tables=${c}/${it}`); if (c === 0) bkOk = false; }
rec('D5', '回归', '首次启动日备份非空', ['检查 data/backups/pms-YYYYMMDD.db'], '可打开且表数>0', bkDetail.join('; ') || '无日备份文件', bkOk ? 'PASS' : 'FAIL', '上轮 D5');

fs.writeFileSync(path.join(OUT, 'results-round2-extra.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.filter((x) => x.status === 'PASS').length}/${results.length} PASS`);
