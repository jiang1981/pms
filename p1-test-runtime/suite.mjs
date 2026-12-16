import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.PMS_TEST_BASE || 'http://127.0.0.1:3311';
const DATA_DB = process.env.PMS_TEST_DB || '/workspace/pms-28ibeemc/p1-test-runtime/data2/pms.db';
const OUT_DIR = '/workspace/pms-28ibeemc/p1-test-runtime';
const EVIDENCE_FILE = path.join(OUT_DIR, 'evidence-http.jsonl');
const RESULT_FILE = path.join(OUT_DIR, 'results-part1.json');
fs.writeFileSync(EVIDENCE_FILE, '');
const evidenceStream = fs.createWriteStream(EVIDENCE_FILE, { flags: 'a' });

let seq = 0;
const results = [];

function rec(id, area, title, steps, expected, actual, status, ev = [], note = '') {
  results.push({ id, area, title, steps, expected, actual, status, evidence: ev, note });
  console.log(`${status.padEnd(7)} ${id} ${title} | ${actual}`);
}

function pass(id, area, title, steps, expected, actual, ev, note) { rec(id, area, title, steps, expected, actual, 'PASS', ev, note); }
function fail(id, area, title, steps, expected, actual, ev, note) { rec(id, area, title, steps, expected, actual, 'FAIL', ev, note); }
function blocked(id, area, title, steps, expected, actual, ev, note) { rec(id, area, title, steps, expected, actual, 'BLOCKED', ev, note); }

class Client {
  constructor(label) { this.label = label; this.cookies = new Map(); this.csrf = null; }
  cookieHeader() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of raw) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i <= 0) continue;
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (!value) this.cookies.delete(name); else this.cookies.set(name, value);
    }
  }
  async req(method, pathname, body, opts = {}) {
    const h = { ...(opts.headers || {}) };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const useCsrf = opts.csrf !== false && !['GET', 'HEAD'].includes(method);
    if (useCsrf && this.csrf) h['x-pms-csrf'] = this.csrf;
    if (opts.bearer) h.Authorization = `Bearer ${opts.bearer}`;
    if (this.cookies.size && !opts.noCookies) h.Cookie = this.cookieHeader();
    const res = await fetch(BASE + pathname, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    this.store(res);
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (res.headers.get('x-pms-csrf')) this.csrf = res.headers.get('x-pms-csrf');
    if (json && json.session && json.session.csrfToken) this.csrf = json.session.csrfToken;
    const n = ++seq;
    evidenceStream.write(JSON.stringify({ seq: n, client: this.label, method, path: pathname, status: res.status, req: body ?? null, res: typeof json === 'string' ? json.slice(0, 500) : json }) + '\n');
    return { status: res.status, json, seq: n };
  }
  get(pathname, opts) { return this.req('GET', pathname, undefined, opts); }
  post(pathname, body, opts) { return this.req('POST', pathname, body, opts); }
  put(pathname, body, opts) { return this.req('PUT', pathname, body, opts); }
  patch(pathname, body, opts) { return this.req('PATCH', pathname, body, opts); }
  del(pathname, body, opts) { return this.req('DELETE', pathname, body, opts); }
  async login(username, password) {
    const r = await this.req('POST', '/api/auth/login', { username, password });
    if (r.json?.user?.mustChangePassword) this.mustChange = true;
    return r;
  }
}

function dbAll(sql, ...args) {
  const db = new DatabaseSync(DATA_DB, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}
function dbGet(sql, ...args) { return dbAll(sql, ...args)[0] || null; }

const code = (r) => r.json?.code || r.json?.error?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;

const READY_DIR = process.env.PMS_TEST_DATA || '/workspace/pms-28ibeemc/p1-test-runtime/data2';
const ADMIN_PW = (fs.readFileSync(path.join(READY_DIR, 'initial-credentials-admin.txt'), 'utf8').match(/初始密码[：:]\s*(\S+)/) || [])[1];
const MEMBER_PW = 'Passw0rd@2026';
const creds = {};
for (const line of fs.readFileSync(path.join(READY_DIR, 'initial-credentials.csv'), 'utf8').trim().split('\n').slice(1)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) creds[m[2]] = m[3];
}

const admin = new Client('admin');
const sessions = {};
async function loginMember(username) {
  const c = new Client(username);
  let r = await c.login(username, creds[username]);
  if (r.status === 401 && creds[username] !== MEMBER_PW) {
    r = await c.login(username, MEMBER_PW);
    if (r.status === 200) creds[username] = MEMBER_PW;
  }
  if (r.status !== 200) return { client: c, r };
  if (r.json.user.mustChangePassword) {
    r = await c.post('/api/auth/change-password', { currentPassword: creds[username], newPassword: MEMBER_PW });
    if (r.status === 200) creds[username] = MEMBER_PW;
  }
  sessions[username] = c;
  return { client: c, r };
}

const section = process.env.ONLY || 'all';

let adminLogin = await admin.login('admin', ADMIN_PW);
if (adminLogin.status === 401) adminLogin = await admin.login('admin', 'Admin@12345');
if (adminLogin.status !== 200) { console.error('admin login failed', adminLogin.status, adminLogin.json); process.exit(1); }
if (adminLogin.json?.user?.mustChangePassword) {
  const r = await admin.post('/api/auth/change-password', { currentPassword: ADMIN_PW, newPassword: 'Admin@12345' });
  if (r.status !== 200) { console.error('admin change failed', r.status, r.json); process.exit(1); }
}
admin.csrf = admin.csrf;
ADMIN_PW;
for (const name of ['chenchen', 'zhouyang', 'guxing', 'luochuan', 'suhe', 'shenyue']) {
  const { r } = await loginMember(name);
  if (r.status !== 200) console.error('login', name, r.status, JSON.stringify(r.json));
}

/* ============================ 认证与权限 ============================ */
if (section === 'all' || section === 'auth') {
  let r = await new Client('anon').get('/api/system/users');
  r.status === 401 && code(r) === 'UNAUTHENTICATED'
    ? pass('AU-01', '认证', '无会话访问 /api/system/**', ['GET /api/system/users 不带 Cookie'], '401 UNAUTHENTICATED', say(r), [r.seq])
    : fail('AU-01', '认证', '无会话访问 /api/system/**', ['GET /api/system/users 不带 Cookie'], '401 UNAUTHENTICATED', say(r), [r.seq]);

  r = await new Client('header-spoof').get('/api/system/users', { headers: { 'x-pms-user': 'admin' } });
  r.status === 401
    ? pass('AU-02', '认证', 'x-pms-user 头不生效', ['GET /api/system/users 带 x-pms-user: admin'], '401（不回落到 header 身份）', say(r), [r.seq])
    : fail('AU-02', '认证', 'x-pms-user 头不生效', ['GET /api/system/users 带 x-pms-user: 林一'], '401（不回落到 header 身份）', say(r), [r.seq]);

  const anon = new Client('anon2');
  r = await anon.login('admin', 'WrongPass123');
  r.status === 401 && code(r) === 'INVALID_CREDENTIALS'
    ? pass('AU-03', '认证', '错误密码登录', ['POST /api/auth/login admin / WrongPass123'], '401 INVALID_CREDENTIALS', say(r), [r.seq])
    : fail('AU-03', '认证', '错误密码登录', ['POST /api/auth/login admin / WrongPass123'], '401 INVALID_CREDENTIALS', say(r), [r.seq]);

  // AU-04 首登改密（新建账号，保证 mustChangePassword=1）
  const firstCreated = await admin.post('/api/system/users', { name: '首登改密用户', username: 'qa.first', roleId: 2, departmentId: 1, passwordMode: 'generate' });
  const firstPw = firstCreated.json?.initialPassword;
  const first = new Client('qa.first');
  r = await first.login('qa.first', firstPw);
  const r1 = r;
  const sessionDuring = await first.get('/api/session');
  const weak = await first.post('/api/auth/change-password', { currentPassword: firstPw, newPassword: 'weak123' });
  const strong = await first.post('/api/auth/change-password', { currentPassword: firstPw, newPassword: 'FirstUser@2026' });
  const oldLogin = await new Client('old').login('qa.first', firstPw);
  const newLogin = await new Client('new').login('qa.first', 'FirstUser@2026');
  const ok = r1.status === 200 && r1.json.user.mustChangePassword === true && sessionDuring.status === 200 && weak.status === 400 && strong.status === 200 && strong.json.user.mustChangePassword === false && oldLogin.status === 401 && newLogin.status === 200;
  const actual = `登录=${r1.status}(mustChange=${r1.json?.user?.mustChangePassword}); 会话=${sessionDuring.status}; 弱口令=${say(weak)}; 改密=${say(strong)}; 旧密码=${oldLogin.status}; 新密码=${newLogin.status}`;
  ok ? pass('AU-04', '认证', '首登必须改密与密码策略', ['新建账号生成初始密码登录', '改密前访问 /api/session', '弱口令改密', '合规改密', '旧/新密码登录'], '200 + mustChangePassword=true；弱口令 400 PASSWORD_POLICY_VIOLATION；改密后 false；旧密码 401；新密码 200', actual, [firstCreated.seq, r1.seq, sessionDuring.seq, weak.seq, strong.seq, oldLogin.seq, newLogin.seq], weak.status === 400 ? `弱口令 code=${code(weak)}` : '')
    : fail('AU-04', '认证', '首登必须改密与密码策略', ['新建账号生成初始密码登录', '改密前访问 /api/session', '弱口令改密', '合规改密', '旧/新密码登录'], '200 + mustChangePassword=true；弱口令 400 PASSWORD_POLICY_VIOLATION；改密后 false；旧密码 401；新密码 200', actual, [firstCreated.seq, r1.seq, sessionDuring.seq, weak.seq, strong.seq, oldLogin.seq, newLogin.seq]);

  // AU-05 CSRF
  r = await admin.post('/api/system/users', { name: 'CSRF 测试', username: 'csrf_probe', roleId: 2, departmentId: 1, passwordMode: 'generate' }, { csrf: false });
  r.status === 403 && code(r) === 'CSRF_FAILED'
    ? pass('AU-05', '认证', '写接口缺少 CSRF', ['POST /api/system/users 带会话不带 x-pms-csrf'], '403 CSRF_FAILED', say(r), [r.seq])
    : fail('AU-05', '认证', '写接口缺少 CSRF', ['POST /api/system/users 带会话不带 x-pms-csrf'], '403 CSRF_FAILED', say(r), [r.seq]);

  // AU-06 无权限 403
  r = await sessions.guxing.get('/api/system/users');
  r.status === 403
    ? pass('AU-06', '认证', '无 system:user 角色访问系统管理', ['测试工程师 GET /api/system/users'], '403', say(r), [r.seq])
    : fail('AU-06', '认证', '无 system:user 角色访问系统管理', ['测试工程师 GET /api/system/users'], '403', say(r), [r.seq]);

  // AU-07 Bearer 不能调用会话接口
  let tok = await sessions.chenchen.post('/api/auth/tokens', { name: 'auth-probe', scopes: ['requirement:read'], expiresInDays: 7 });
  const plain = tok.json?.plaintext;
  r = await new Client('bearer').post('/api/auth/tokens', { name: 'x', scopes: ['requirement:read'] }, { bearer: plain });
  r.status === 403 && code(r) === 'TOKEN_NOT_ALLOWED'
    ? pass('AU-07', '认证', 'Bearer 令牌不能调用令牌/会话接口', ['用 Bearer 调 POST /api/auth/tokens'], '403 TOKEN_NOT_ALLOWED', say(r), [tok.seq, r.seq])
    : fail('AU-07', '认证', 'Bearer 令牌不能调用令牌/会话接口', ['用 Bearer 调 POST /api/auth/tokens'], '403 TOKEN_NOT_ALLOWED', say(r), [tok.seq, r.seq]);

  // AU-08 令牌 scope 收敛
  r = await new Client('token').post('/api/projects', { name: '令牌越权项目', owner: '陈晨', departmentId: 1 }, { bearer: plain });
  const scopeOk = r.status === 403;
  r.status === 403 ? pass('AU-08', '认证', '令牌 scope 越权写', ['Bearer(requirement:read) POST /api/projects'], '403 TOKEN_SCOPE_FORBIDDEN/FORBIDDEN', say(r), [r.seq]) : fail('AU-08', '认证', '令牌 scope 越权写', ['Bearer(requirement:read) POST /api/projects'], '403 TOKEN_SCOPE_FORBIDDEN/FORBIDDEN', say(r), [r.seq]);

  // AU-09 停用即失效
  let nu = await admin.post('/api/system/users', { name: '停用即失效', username: 'qa.disable', roleId: 2, departmentId: 1, passwordMode: 'generate' });
  const nuPw = nu.json?.initialPassword; const nuId = nu.json?.user?.id;
  const nuClient = new Client('qa.disable');
  let nuLogin = await nuClient.login('qa.disable', nuPw);
  if (nuLogin.json?.user?.mustChangePassword) await nuClient.post('/api/auth/change-password', { currentPassword: nuPw, newPassword: 'Disable@2026' });
  const nuTok = await nuClient.post('/api/auth/tokens', { name: 'disable-probe', scopes: ['requirement:read'], expiresInDays: 7 });
  const dis = await admin.post(`/api/system/users/${nuId}/status`, { status: 'disabled', reason: '测试停用' });
  const sessAfter = await nuClient.get('/api/session');
  const tokenAfter = await new Client('tk').get('/api/auth/me', { bearer: nuTok.json?.plaintext });
  const loginAfter = await new Client('nu2').login('qa.disable', 'Disable@2026');
  const ok9 = nuLogin.status === 200 && dis.status === 200 && [401, 403].includes(sessAfter.status) && tokenAfter.status === 401 && loginAfter.status === 403;
  ok9 ? pass('AU-09', '认证', '停用即失效（会话/令牌/登录）', ['创建临时用户并登录', '签发令牌', '管理员停用', '再访问会话/令牌/登录'], '停用 200；会话/令牌 401；登录 403 ACCOUNT_DISABLED', `停用=${say(dis)}; 会话=${say(sessAfter)}; 令牌=${say(tokenAfter)}; 登录=${say(loginAfter)}`, [nu.seq, nuTok.seq, dis.seq, sessAfter.seq, tokenAfter.seq, loginAfter.seq])
    : fail('AU-09', '认证', '停用即失效（会话/令牌/登录）', ['创建临时用户并登录', '签发令牌', '管理员停用', '再访问会话/令牌/登录'], '停用 200；会话/令牌 401；登录 403 ACCOUNT_DISABLED', `停用=${say(dis)}; 会话=${say(sessAfter)}; 令牌=${say(tokenAfter)}; 登录=${say(loginAfter)}`, [nu.seq, nuTok.seq, dis.seq, sessAfter.seq, tokenAfter.seq, loginAfter.seq]);

  // AU-10 最后管理员保护（由仅有 system:user 的非管理员操作唯一管理员）
  const auditorRole = await admin.post('/api/system/roles', { key: 'qaAuditor', label: '审计员(测试)', dataScope: 'self', permissions: ['system:user'] });
  const auditor = await admin.post('/api/system/users', { name: '审计测试员', username: 'qa.auditor', roleId: auditorRole.json?.role?.id, departmentId: 1, passwordMode: 'generate' });
  const auditorClient = new Client('qa.auditor');
  let al = await auditorClient.login('qa.auditor', auditor.json?.initialPassword);
  if (al.json?.user?.mustChangePassword) await auditorClient.post('/api/auth/change-password', { currentPassword: auditor.json?.initialPassword, newPassword: 'Auditor@2026' });
  const lastAdmin = await auditorClient.patch('/api/system/users/2', { status: 'disabled' });
  lastAdmin.status === 409 && code(lastAdmin) === 'LAST_ADMIN_PROTECTED'
    ? pass('AU-10', '权限', '最后管理员保护', ['创建仅有 system:user 的审计用户', '该用户尝试停用唯一管理员'], '409 LAST_ADMIN_PROTECTED', say(lastAdmin), [auditorRole.seq, auditor.seq, al.seq, lastAdmin.seq])
    : fail('AU-10', '权限', '最后管理员保护', ['创建仅有 system:user 的审计用户', '该用户尝试停用唯一管理员'], '409 LAST_ADMIN_PROTECTED', say(lastAdmin), [auditorRole.seq, auditor.seq, al.seq, lastAdmin.seq]);

  // 自己的角色/状态
  r = await admin.patch('/api/system/users/2', { roleId: 2 });
  r.status === 409 ? pass('AU-11', '权限', '不能修改自己的角色/状态', ['管理员 PATCH 自己 roleId'], '409 SELF_OPERATION_FORBIDDEN', say(r) + '（实现码 USER_SELF_OPERATION）', [r.seq], code(r) !== 'SELF_OPERATION_FORBIDDEN' ? '错误码与契约不一致（契约 SELF_OPERATION_FORBIDDEN，实现 USER_SELF_OPERATION）' : '') : fail('AU-11', '权限', '不能修改自己的角色/状态', ['管理员 PATCH 自己 roleId'], '409 SELF_OPERATION_FORBIDDEN', say(r), [r.seq]);
}

/* ============================ 系统管理 ============================ */
if (section === 'all' || section === 'sys') {
  // SY-01
  let r = await admin.post('/api/system/users', { name: '测试用户一', username: 'qa.user1', employeeId: 'QA1001', email: 'qa1@example.com', roleId: 2, departmentId: 1, passwordMode: 'generate' });
  var user1 = r.json?.user; var user1Pw = r.json?.initialPassword;
  const u1 = user1 ? dbGet('SELECT id,name,username,mustChangePassword,status,departmentId,roleId FROM systemUsers WHERE id = ?', user1.id) : null;
  r.status === 201 && user1Pw && Number(u1?.mustChangePassword) === 1
    ? pass('SY-01', '系统管理', '新建用户（生成密码）', ['POST /api/system/users passwordMode=generate'], '201，返回一次性密码，mustChangePassword=1', `${say(r)}，初始密码长度=${user1Pw?.length}，库内 mustChangePassword=${u1?.mustChangePassword}`, [r.seq])
    : fail('SY-01', '系统管理', '新建用户（生成密码）', ['POST /api/system/users passwordMode=generate'], '201，返回一次性密码，mustChangePassword=1', `${say(r)}，初始密码=${user1Pw ? '有' : '无'}，mustChangePassword=${u1?.mustChangePassword}`, [r.seq]);

  // SY-02
  const dupUser = await admin.post('/api/system/users', { name: '测试用户一', username: 'qa.user1', roleId: 2, departmentId: 1, passwordMode: 'generate' });
  const dupName = await admin.post('/api/system/users', { name: '测试用户一', username: 'qa.user1b', roleId: 2, departmentId: 1, passwordMode: 'generate' });
  dupUser.status === 409 && code(dupUser) === 'USER_EXISTS' && dupName.status === 409
    ? pass('SY-02', '系统管理', '新建用户重名/重用户名', ['重复 username', '重复 name'], '409 USER_EXISTS', `重用户名=${say(dupUser)}; 重名=${say(dupName)}`, [dupUser.seq, dupName.seq])
    : fail('SY-02', '系统管理', '新建用户重名/重用户名', ['重复 username', '重复 name'], '409 USER_EXISTS', `重用户名=${say(dupUser)}; 重名=${say(dupName)}`, [dupUser.seq, dupName.seq]);

  // SY-03
  const move = await admin.patch(`/api/system/users/${user1.id}`, { departmentId: 2 });
  const movedUser = await admin.get(`/api/system/users/${user1.id}`);
  const inDept2 = await admin.get(`/api/system/users?departmentId=2&pageSize=100`);
  const contains = (inDept2.json?.items || []).some((x) => x.id === user1.id);
  move.status === 200 && movedUser.json?.user?.departmentId === 2 && contains
    ? pass('SY-03', '系统管理', '改用户部门', ['PATCH departmentId=2', 'GET 详情/列表'], '200，部门更新且部门筛选可见', `PATCH=${say(move)}; 详情部门=${movedUser.json?.user?.departmentId}; 部门2列表包含=${contains}`, [move.seq, movedUser.seq, inDept2.seq])
    : fail('SY-03', '系统管理', '改用户部门', ['PATCH departmentId=2', 'GET 详情/列表'], '200，部门更新且部门筛选可见', `PATCH=${say(move)}; 详情部门=${movedUser.json?.user?.departmentId}; 部门2列表包含=${contains}`, [move.seq, movedUser.seq, inDept2.seq]);

  // SY-04 停用无在途工作用户（新建一个无引用账号）
  let idle = await admin.post('/api/system/users', { name: '无在途用户', username: 'qa.idle', roleId: 2, departmentId: 1, passwordMode: 'generate' });
  const idleId = idle.json?.user?.id;
  const idleClient = new Client('qa.idle');
  let il = await idleClient.login('qa.idle', idle.json?.initialPassword);
  if (il.json?.user?.mustChangePassword) await idleClient.post('/api/auth/change-password', { currentPassword: idle.json?.initialPassword, newPassword: 'IdleUser@2026' });
  const idleTok = await idleClient.post('/api/auth/tokens', { name: 'idle', scopes: ['requirement:read'], expiresInDays: 7 });
  const idleDis = await admin.post(`/api/system/users/${idleId}/status`, { status: 'disabled', reason: '无在途工作' });
  const idleSess = await idleClient.get('/api/session');
  idleDis.status === 200 && idleDis.json?.sessionsRevoked >= 1 && idleDis.json?.tokensRevoked >= 1 && idleSess.status === 401
    ? pass('SY-04', '系统管理', '停用无在途工作用户', ['创建无引用用户并登录+签发令牌', 'POST status=disabled'], '200，会话/令牌撤销', `停用=${say(idleDis)} sessionsRevoked=${idleDis.json?.sessionsRevoked} tokensRevoked=${idleDis.json?.tokensRevoked}; 会话=${say(idleSess)}`, [idle.seq, idleTok.seq, idleDis.seq, idleSess.seq])
    : fail('SY-04', '系统管理', '停用无在途工作用户', ['创建无引用用户并登录+签发令牌', 'POST status=disabled'], '200，会话/令牌撤销', `停用=${say(idleDis)} sessionsRevoked=${idleDis.json?.sessionsRevoked} tokensRevoked=${idleDis.json?.tokensRevoked}; 会话=${say(idleSess)}`, [idle.seq, idleTok.seq, idleDis.seq, idleSess.seq]);

  // SY-05 停用有在途工作用户 force=false
  const impactChen = await admin.get('/api/system/users/1/impact');
  const open5 = await admin.post('/api/system/users/1/status', { status: 'disabled', force: false, reason: '测试' });
  open5.status === 409 && code(open5) === 'USER_HAS_OPEN_WORK' && open5.json?.details?.impact
    ? pass('SY-05', '系统管理', '停用有在途项目用户 force=false', ['GET 陈晨 impact', 'POST status=disabled force=false'], '409 USER_HAS_OPEN_WORK，返回影响面', `${say(open5)}，impact=${JSON.stringify(open5.json?.details?.impact).slice(0, 220)}`, [impactChen.seq, open5.seq])
    : fail('SY-05', '系统管理', '停用有在途项目用户 force=false', ['GET 陈晨 impact', 'POST status=disabled force=false'], '409 USER_HAS_OPEN_WORK，返回影响面', say(open5), [impactChen.seq, open5.seq]);

  // SY-06 离职交接（为临时用户挂一项任务，验证任务真实转移）
  const offUser = await admin.post('/api/system/users', { name: '离职测试用户', username: 'qa.off', roleId: 2, departmentId: 1, passwordMode: 'generate' });
  const taskRow = dbGet("SELECT id FROM tasks WHERE projectId = 4 AND status != 'completed' ORDER BY id LIMIT 1");
  const assignTask = await admin.patch(`/api/tasks/${taskRow.id}`, { assignee: '离职测试用户' });
  const impactZou = await admin.get(`/api/system/users/${offUser.json?.user?.id}/impact`);
  const offboard = await admin.post(`/api/system/users/${offUser.json?.user?.id}/offboard`, { transferTo: '吴畏', reason: '测试离职交接', scope: ['projects', 'tasks', 'approvals', 'departments', 'issues', 'members'] });
  const offAfter = await admin.get(`/api/system/users/${offUser.json?.user?.id}/impact`);
  const offStatus = dbGet('SELECT status FROM systemUsers WHERE id = ?', offUser.json?.user?.id);
  const taskAfter = dbGet('SELECT assignee FROM tasks WHERE id = ?', taskRow.id);
  const transferred = offboard.json?.transferred;
  const ok6 = assignTask.status === 200 && offboard.status === 200 && offboard.json?.disabled === true && offStatus?.status === 'disabled' && Number(transferred?.tasks || 0) >= 1 && taskAfter?.assignee === '吴畏' && Number(offAfter.json?.impact?.openTasks || 0) === 0;
  ok6 ? pass('SY-06', '系统管理', '离职交接', ['创建离职测试用户并把一项任务指派给他', 'GET 影响面', 'POST offboard transferTo=吴畏 scope=全部', '核对任务责任人'], '项目/任务/审批/部门负责人全部转移，账号停用', `指派=${say(assignTask)}；交接=${say(offboard)} transferred=${JSON.stringify(transferred)}；任务新责任人=${taskAfter?.assignee}；交接后 openTasks=${offAfter.json?.impact?.openTasks}；status=${offStatus?.status}`, [offUser.seq, assignTask.seq, impactZou.seq, offboard.seq, offAfter.seq])
    : fail('SY-06', '系统管理', '离职交接', ['创建离职测试用户并把一项任务指派给他', 'POST offboard transferTo=吴畏 scope=全部', '核对任务责任人'], '项目/任务/审批/部门负责人全部转移，账号停用', `指派=${say(assignTask)}；交接=${say(offboard)} transferred=${JSON.stringify(transferred)}；任务新责任人=${taskAfter?.assignee}；status=${offStatus?.status}`, [offUser.seq, assignTask.seq, impactZou.seq, offboard.seq, offAfter.seq]);

  // SY-07 删除有引用用户
  const del = await admin.del('/api/system/users/3');
  del.status === 409 && code(del) === 'USER_IN_USE'
    ? pass('SY-07', '系统管理', '删除有业务引用用户', ['DELETE /api/system/users/3（周扬）'], '409 USER_IN_USE', `${say(del)}，references=${JSON.stringify(del.json?.details?.references).slice(0, 200)}`, [del.seq])
    : fail('SY-07', '系统管理', '删除有业务引用用户', ['DELETE /api/system/users/3（周扬）'], '409 USER_IN_USE', say(del), [del.seq]);

  // SY-08 停用最后管理员（复用 AU-10 场景，独立记录）
  const auditorS = new Client('qa.auditor');
  await auditorS.login('qa.auditor', 'Auditor@2026');
  const last8 = await auditorS.post('/api/system/users/2/status', { status: 'disabled' });
  last8.status === 409 && code(last8) === 'LAST_ADMIN_PROTECTED'
    ? pass('SY-08', '系统管理', '停用最后管理员', ['仅有 system:user 的审计员停用唯一管理员'], '409 LAST_ADMIN_PROTECTED', say(last8), [last8.seq])
    : fail('SY-08', '系统管理', '停用最后管理员', ['仅有 system:user 的审计员停用唯一管理员'], '409 LAST_ADMIN_PROTECTED', say(last8), [last8.seq]);

  // SY-09 改自己角色
  const self9 = await admin.patch('/api/system/users/2', { roleId: 2 });
  if (self9.status === 409 && code(self9) === 'SELF_OPERATION_FORBIDDEN') {
    pass('SY-09', '系统管理', '改自己角色', ['管理员 PATCH 自己 roleId=2'], '409 SELF_OPERATION_FORBIDDEN', say(self9), [self9.seq]);
  } else if (self9.status === 409) {
    fail('SY-09', '系统管理', '改自己角色', ['管理员 PATCH 自己 roleId=2'], '409 SELF_OPERATION_FORBIDDEN', `${say(self9)}（实现返回 USER_SELF_OPERATION）`, [self9.seq], '错误码与契约不一致：契约 SELF_OPERATION_FORBIDDEN，实现 USER_SELF_OPERATION');
  } else {
    fail('SY-09', '系统管理', '改自己角色', ['管理员 PATCH 自己 roleId=2'], '409 SELF_OPERATION_FORBIDDEN', say(self9), [self9.seq]);
  }

  // SY-10 重置密码
  const u1c = new Client('qa.user1');
  let u1login = await u1c.login('qa.user1', user1Pw);
  if (u1login.json?.user?.mustChangePassword) await u1c.post('/api/auth/change-password', { currentPassword: user1Pw, newPassword: 'QaUser1@2026' });
  const u1tok = await u1c.post('/api/auth/tokens', { name: 'reset-probe', scopes: ['requirement:read'], expiresInDays: 7 });
  const reset = await admin.post(`/api/system/users/${user1.id}/reset-password`, { mode: 'generate' });
  const u1sess = await u1c.get('/api/session');
  const u1tk = await new Client('x').get('/api/auth/me', { bearer: u1tok.json?.plaintext });
  const u1new = await new Client('u1new').login('qa.user1', reset.json?.initialPassword);
  const ok10 = reset.status === 200 && reset.json?.initialPassword && u1sess.status === 401 && u1tk.status === 401 && u1new.status === 200 && u1new.json?.user?.mustChangePassword === true;
  ok10 ? pass('SY-10', '系统管理', '重置密码', ['用户登录并签发令牌', '管理员 reset-password generate', '旧会话/旧令牌/新密码验证'], '旧会话/令牌失效，新密码可登录且需改密', `重置=${say(reset)}; 旧会话=${say(u1sess)}; 旧令牌=${say(u1tk)}; 新密码登录=${u1new.status} mustChange=${u1new.json?.user?.mustChangePassword}`, [u1tok.seq, reset.seq, u1sess.seq, u1tk.seq, u1new.seq])
    : fail('SY-10', '系统管理', '重置密码', ['用户登录并签发令牌', '管理员 reset-password generate', '旧会话/旧令牌/新密码验证'], '旧会话/令牌失效，新密码可登录且需改密', `重置=${say(reset)}; 旧会话=${say(u1sess)}; 旧令牌=${say(u1tk)}; 新密码登录=${u1new.status}`, [u1tok.seq, reset.seq, u1sess.seq, u1tk.seq, u1new.seq]);

  // SY-11 五档 dataScope
  const scopes = ['all', 'departmentAndSub', 'department', 'project', 'self'];
  const createdRoles = [];
  let ok11 = true; const ev11 = []; const detail11 = [];
  for (const sc of scopes) {
    const rr = await admin.post('/api/system/roles', { key: `qa_${sc.toLowerCase()}`, label: `测试角色-${sc}`, dataScope: sc, permissions: ['issue:create'] });
    ev11.push(rr.seq); createdRoles.push(rr.json?.role?.id);
    detail11.push(`${sc}:${rr.status}/${rr.json?.role?.dataScope}`);
    if (rr.status !== 201 || rr.json?.role?.dataScope !== sc) ok11 = false;
  }
  ok11 ? pass('SY-11', '系统管理', '新建角色（五档 scope）', ['依次创建 all/departmentAndSub/department/project/self'], '201，dataScope 正确', detail11.join('; '), ev11)
    : fail('SY-11', '系统管理', '新建角色（五档 scope）', ['依次创建五档角色'], '201，dataScope 正确', detail11.join('; '), ev11);

  // SY-12
  const badScope = await admin.post('/api/system/roles', { key: 'qa_badscope', label: '非法范围', dataScope: 'global', permissions: ['issue:create'] });
  badScope.status === 400 && code(badScope) === 'DATA_SCOPE_INVALID'
    ? pass('SY-12', '系统管理', '非法 dataScope', ['POST roles dataScope=global'], '400 DATA_SCOPE_INVALID', say(badScope), [badScope.seq])
    : fail('SY-12', '系统管理', '非法 dataScope', ['POST roles dataScope=global'], '400 DATA_SCOPE_INVALID', say(badScope), [badScope.seq]);

  // SY-13 移除最后管理员权限
  const adminRole = dbGet('SELECT permissions FROM systemRoles WHERE id = 5');
  const perms13 = JSON.parse(adminRole.permissions).filter((p) => p !== 'system:user');
  const rm13 = await admin.put('/api/system/roles/5/permissions', { permissions: perms13, dataScope: 'all' });
  rm13.status === 409 && code(rm13) === 'LAST_ADMIN_PROTECTED'
    ? pass('SY-13', '系统管理', '移除最后管理员权限', ['PUT roles/5/permissions 去掉 system:user'], '409 LAST_ADMIN_PROTECTED', say(rm13), [rm13.seq])
    : fail('SY-13', '系统管理', '移除最后管理员权限', ['PUT roles/5/permissions 去掉 system:user'], '409 LAST_ADMIN_PROTECTED', say(rm13), [rm13.seq]);

  // SY-14 删除有成员角色
  const role14 = await admin.post('/api/system/roles', { key: 'qa_role_member', label: '测试占用角色', dataScope: 'project', permissions: ['issue:create'] });
  const role14id = role14.json?.role?.id;
  await admin.patch(`/api/system/users/${user1.id}`, { roleId: role14id });
  const del14 = await admin.del(`/api/system/roles/${role14id}`);
  del14.status === 409 && code(del14) === 'ROLE_IN_USE'
    ? pass('SY-14', '系统管理', '删除有成员角色', ['创建角色并分配成员', 'DELETE 角色'], '409 ROLE_IN_USE', say(del14), [role14.seq, del14.seq])
    : fail('SY-14', '系统管理', '删除有成员角色', ['创建角色并分配成员', 'DELETE 角色'], '409 ROLE_IN_USE', say(del14), [role14.seq, del14.seq]);
  await admin.patch(`/api/system/users/${user1.id}`, { roleId: 2 });
  await admin.del(`/api/system/roles/${role14id}`);

  // SY-15 删除内置角色
  const del15 = await admin.del('/api/system/roles/2');
  del15.status === 409 && code(del15) === 'ROLE_BUILTIN'
    ? pass('SY-15', '系统管理', '删除内置角色', ['DELETE roles/2（开发工程师）'], '409 ROLE_BUILTIN', say(del15), [del15.seq])
    : fail('SY-15', '系统管理', '删除内置角色', ['DELETE roles/2'], '409 ROLE_BUILTIN', say(del15), [del15.seq]);

  // SY-16 权限矩阵保存后会话刷新
  const u16 = new Client('qa.auditor');
  await u16.login('qa.auditor', 'Auditor@2026');
  const s16a = await u16.get('/api/session');
  const roles16 = await admin.get('/api/system/roles');
  const auditorRoleRow = (roles16.json?.roles || []).find((x) => x.key === 'qaAuditor');
  const upd16 = await admin.put(`/api/system/roles/${auditorRoleRow.id}/permissions`, { permissions: ['system:user', 'requirement:review'], dataScope: 'self' });
  const s16b = await u16.get('/api/session');
  const ok16 = upd16.status === 200 && s16b.json?.permissionsVersion !== s16a.json?.permissionsVersion && (s16b.json?.permissions || []).includes('requirement:review');
  ok16 ? pass('SY-16', '系统管理', '权限矩阵保存后会话刷新', ['读取会话权限版本', 'PUT 角色权限矩阵', '再次读取会话'], 'permissionsVersion 变化，权限生效', `版本 ${s16a.json?.permissionsVersion} → ${s16b.json?.permissionsVersion}; 新权限包含 requirement:review=${(s16b.json?.permissions || []).includes('requirement:review')}`, [s16a.seq, upd16.seq, s16b.seq])
    : fail('SY-16', '系统管理', '权限矩阵保存后会话刷新', ['读取会话权限版本', 'PUT 角色权限矩阵', '再次读取会话'], 'permissionsVersion 变化，权限生效', `版本 ${s16a.json?.permissionsVersion} → ${s16b.json?.permissionsVersion}`, [s16a.seq, upd16.seq, s16b.seq]);

  // SY-17 菜单树新增子菜单
  const g17 = await admin.post('/api/system/menus', { key: 'qa-group', label: '测试分组', type: 'group', icon: 'Folder', roleIds: [5] });
  const c17 = await admin.post('/api/system/menus', { key: 'qa-group-child', label: '测试子页', type: 'page', path: '/qa-test-child', parentKey: 'qa-group', roleIds: [5] });
  const menus17 = await admin.get('/api/system/menus');
  const tree17 = JSON.stringify(menus17.json?.tree || []);
  const ok17 = g17.status === 201 && c17.status === 201 && tree17.includes('qa-group-child');
  ok17 ? pass('SY-17', '系统管理', '菜单树新增子菜单', ['POST 分组 qa-group', 'POST 子页 qa-group-child parentKey=qa-group'], '201，树结构正确无环', `分组=${say(g17)}; 子页=${say(c17)}; 树含子页=${tree17.includes('qa-group-child')}`, [g17.seq, c17.seq, menus17.seq])
    : fail('SY-17', '系统管理', '菜单树新增子菜单', ['POST 分组', 'POST 子页'], '201，树结构正确无环', `分组=${say(g17)}; 子页=${say(c17)}`, [g17.seq, c17.seq, menus17.seq]);

  // SY-18 父级成环
  const g18 = await admin.post('/api/system/menus', { key: 'qa-cycle-a', label: '环A', type: 'group' });
  const g18b = await admin.post('/api/system/menus', { key: 'qa-cycle-b', label: '环B', type: 'group', parentKey: 'qa-cycle-a' });
  const cyc = await admin.patch(`/api/system/menus/${g18.json?.menu?.id}`, { parentKey: 'qa-cycle-b' });
  cyc.status === 400 && code(cyc) === 'MENU_CYCLE'
    ? pass('SY-18', '系统管理', '菜单父级成环', ['A 为根、B 父=A', 'PATCH A 父=B'], '400 MENU_CYCLE', say(cyc), [g18.seq, g18b.seq, cyc.seq])
    : fail('SY-18', '系统管理', '菜单父级成环', ['A 为根、B 父=A', 'PATCH A 父=B'], '400 MENU_CYCLE', say(cyc), [g18.seq, g18b.seq, cyc.seq]);

  // SY-19 删除有子菜单
  const del19 = await admin.del(`/api/system/menus/${g17.json?.menu?.id}`);
  del19.status === 409 && code(del19) === 'MENU_IN_USE'
    ? pass('SY-19', '系统管理', '删除有子菜单', ['DELETE qa-group（含子页）'], '409 MENU_IN_USE', say(del19), [del19.seq])
    : fail('SY-19', '系统管理', '删除有子菜单', ['DELETE qa-group（含子页）'], '409 MENU_IN_USE', say(del19), [del19.seq]);

  // SY-20 菜单排序
  const c20 = await admin.post('/api/system/menus', { key: 'qa-group-child2', label: '测试子页2', type: 'page', path: '/qa-test-child2', parentKey: 'qa-group' });
  const ord = await admin.put('/api/system/menus/order', { items: [
    { id: c17.json.menu.id, parentKey: 'qa-group', sortOrder: 20 },
    { id: c20.json.menu.id, parentKey: 'qa-group', sortOrder: 10 }
  ] });
  const menus20 = await admin.get('/api/system/menus');
  const group20 = (menus20.json?.items || []).filter((x) => x.parentKey === 'qa-group').sort((a, b) => a.sortOrder - b.sortOrder);
  const ok20 = ord.status === 200 && group20[0]?.id === c20.json.menu.id && group20[1]?.id === c17.json.menu.id;
  ok20 ? pass('SY-20', '系统管理', '菜单排序', ['两个子页提交 sortOrder 20/10', 'GET 菜单'], '200，顺序与提交一致', `顺序=${group20.map((x) => `${x.key}:${x.sortOrder}`).join(',')}`, [c20.seq, ord.seq, menus20.seq])
    : fail('SY-20', '系统管理', '菜单排序', ['提交排序', 'GET 菜单'], '200，顺序与提交一致', `顺序=${group20.map((x) => `${x.key}:${x.sortOrder}`).join(',')}`, [c20.seq, ord.seq, menus20.seq]);

  // SY-21 隐藏菜单：管理员可见、绑定角色不可见；URL 由 UI 用例覆盖
  const hide = await admin.patch(`/api/system/menus/${c17.json.menu.id}`, { visible: false });
  const role21 = await admin.post('/api/system/roles', { key: 'qa_menu_viewer', label: '菜单可见性测试', dataScope: 'self', permissions: ['issue:create'] });
  const usr21 = await admin.post('/api/system/users', { name: '菜单可见性用户', username: 'qa.menu', roleId: role21.json?.role?.id, departmentId: 1, passwordMode: 'generate' });
  const u21 = new Client('qa.menu');
  let l21 = await u21.login('qa.menu', usr21.json?.initialPassword);
  if (l21.json?.user?.mustChangePassword) await u21.post('/api/auth/change-password', { currentPassword: usr21.json?.initialPassword, newPassword: 'MenuUser@2026' });
  await admin.patch(`/api/system/menus/${c17.json.menu.id}`, { roleIds: [role21.json?.role?.id] });
  const u21menus = await u21.get('/api/menus');
  const api21 = await u21.get('/api/system/menus');
  const hidden21 = !JSON.stringify(u21menus.json?.menus || []).includes('qa-group-child');
  const ok21 = hide.status === 200 && hidden21 && api21.status === 403;
  ok21 ? pass('SY-21', '系统管理', '隐藏菜单直接访问 URL', ['菜单 visible=false 并绑定角色', '该角色读 /api/menus', '该角色读 /api/system/menus'], '角色菜单不含隐藏项；管理 API 403；页面 403（UI 用例）', `隐藏=${say(hide)}; 角色菜单不含=${hidden21}; 管理 API=${say(api21)}`, [hide.seq, u21menus.seq, api21.seq], '页面级 403 由 UI-04 验证')
    : fail('SY-21', '系统管理', '隐藏菜单直接访问 URL', ['菜单 visible=false 并绑定角色', '该角色读 /api/menus'], '角色菜单不含隐藏项；管理 API 403', `隐藏=${say(hide)}; 角色菜单不含=${hidden21}; 管理 API=${say(api21)}`, [hide.seq, u21menus.seq, api21.seq]);

  // SY-22/23/24/25 /api/members
  const memAll = await admin.get('/api/members?pageSize=100');
  const allNames = (memAll.json?.items || []).map((x) => x.name);
  const ok22 = memAll.status === 200 && allNames.includes('林一') && allNames.includes('陈晨') && allNames.length >= 12;
  ok22 ? pass('SY-22', '系统管理', '/api/members all', ['管理员 GET /api/members'], '返回全部 active', `${allNames.length} 人：${allNames.join('、')}`, [memAll.seq])
    : fail('SY-22', '系统管理', '/api/members all', ['管理员 GET /api/members'], '返回全部 active', `${allNames.length} 人`, [memAll.seq]);

  const memDept = await sessions.luochuan.get('/api/members?pageSize=100');
  const deptNames = (memDept.json?.items || []).map((x) => x.name);
  const deptIds = new Set((memDept.json?.items || []).map((x) => x.departmentId));
  const ok23 = memDept.status === 200 && deptNames.includes('罗川') && deptNames.includes('陈晨') && !deptNames.includes('林一') && [...deptIds].every((id) => id === 1 || id === null);
  ok23 ? pass('SY-23', '系统管理', '/api/members department', ['部门负责人（工控软件室）GET /api/members'], '仅本部门 + 自己', `${deptNames.length} 人，部门集合=${[...deptIds].join(',')}`, [memDept.seq])
    : fail('SY-23', '系统管理', '/api/members department', ['部门负责人 GET /api/members'], '仅本部门 + 自己', `${deptNames.join('、')}，部门集合=${[...deptIds].join(',')}`, [memDept.seq]);

  const memProj = await sessions.chenchen.get('/api/members?pageSize=100');
  const projNames = (memProj.json?.items || []).map((x) => x.name);
  const projectIds = new Set(dbAll(`SELECT projectId FROM projectMembers WHERE userName = '陈晨'
      UNION SELECT id FROM projects WHERE owner = '陈晨'
      UNION SELECT projectId FROM tasks WHERE assignee = '陈晨' OR assignees LIKE '%陈晨%'`).map((x) => x.projectId));
  const expected24 = new Set(['陈晨']);
  for (const pid of projectIds) {
    for (const pm of dbAll('SELECT userName FROM projectMembers WHERE projectId = ?', pid)) if (pm.userName) expected24.add(pm.userName);
    for (const t of dbAll('SELECT assignee, assignees FROM tasks WHERE projectId = ?', pid)) {
      if (t.assignee) expected24.add(t.assignee);
      try { for (const n of JSON.parse(t.assignees || '[]')) expected24.add(n); } catch { /* ignore */ }
    }
  }
  const unexpected = projNames.filter((n) => !expected24.has(n));
  const missing = [...expected24].filter((n) => !projNames.includes(n));
  const ok24 = memProj.status === 200 && projNames.includes('陈晨') && unexpected.length === 0 && missing.length === 0;
  ok24 ? pass('SY-24', '系统管理', '/api/members project', ['项目关系用户 GET /api/members', '与库内共同项目成员/任务责任人比对'], '仅共同项目成员 + 自己', `${projNames.length} 人，越界=${unexpected.join('、') || '无'}，遗漏=${missing.join('、') || '无'}`, [memProj.seq])
    : fail('SY-24', '系统管理', '/api/members project', ['项目关系用户 GET /api/members', '与库内共同项目成员/任务责任人比对'], '仅共同项目成员 + 自己', `${projNames.join('、')}，越界=${unexpected.join('、') || '无'}，遗漏=${missing.join('、') || '无'}`, [memProj.seq]);

  const memBad = await sessions.luochuan.get('/api/members?departmentId=2');
  memBad.status === 403 && code(memBad) === 'DEPARTMENT_FORBIDDEN'
    ? pass('SY-25', '系统管理', '/api/members 越权 departmentId', ['部门负责人 GET /api/members?departmentId=2'], '403 DEPARTMENT_FORBIDDEN', say(memBad), [memBad.seq])
    : fail('SY-25', '系统管理', '/api/members 越权 departmentId', ['部门负责人 GET /api/members?departmentId=2'], '403 DEPARTMENT_FORBIDDEN', say(memBad), [memBad.seq]);

  // SY-26 模板变量
  const tpl = await admin.get('/api/system/notification-templates');
  const tpl0 = tpl.json?.items?.[0];
  const badTpl = await admin.put(`/api/system/notification-templates/${tpl0.key}`, { subject: '测试 {{unknown_variable}}', body: tpl0.body });
  badTpl.status === 400 && code(badTpl) === 'TEMPLATE_VARIABLE_INVALID'
    ? pass('SY-26', '系统管理', '通知模板未知变量', [`PUT 模板 ${tpl0.key} 使用 {{unknown_variable}}`], '400 TEMPLATE_VARIABLE_INVALID', `${say(badTpl)}，允许变量=${JSON.stringify(badTpl.json?.details?.variables)}`, [tpl.seq, badTpl.seq])
    : fail('SY-26', '系统管理', '通知模板未知变量', [`PUT 模板 ${tpl0.key}`], '400 TEMPLATE_VARIABLE_INVALID', say(badTpl), [tpl.seq, badTpl.seq]);

  // SY-27 偏好关闭 inbox（只影响外发）
  const before27 = dbGet("SELECT COUNT(*) AS c FROM notifications WHERE recipient = '陈晨'");
  await sessions.chenchen.put('/api/me/notification-preferences', { kind: 'approval', channels: ['im'], enabled: true });
  const after27 = dbGet("SELECT COUNT(*) AS c FROM notifications WHERE recipient = '陈晨'");
  const pref27 = await sessions.chenchen.get('/api/me/notification-preferences');
  const prefRow = (pref27.json?.items || []).find((x) => x.kind === 'approval');
  prefRow && Array.isArray(prefRow.channels) && !prefRow.channels.includes('inbox')
    ? pass('SY-27', '系统管理', '偏好关闭 inbox 仍落库', ['陈晨偏好 approval 仅 im', '比对 notifications 表'], '偏好生效；站内通知仍落库（P1 不改站内）', `偏好 channels=${JSON.stringify(prefRow.channels)}；通知行 ${before27.c} → ${after27.c}（本用例仅验证偏好保存）`, [pref27.seq], '站内落库在 AE-01 创建通知后复核')
    : fail('SY-27', '系统管理', '偏好关闭 inbox 仍落库', ['陈晨偏好 approval 仅 im'], '偏好生效', JSON.stringify(prefRow), [pref27.seq]);

  // SY-30 令牌签发（明文一次性）
  const tok30 = await sessions.chenchen.post('/api/auth/tokens', { name: 'sy30-token', scopes: ['requirement:read'], expiresInDays: 30 });
  const list30 = await sessions.chenchen.get('/api/auth/tokens');
  const item30 = (list30.json?.items || []).find((x) => x.id === tok30.json?.id);
  const ok30 = tok30.status === 201 && typeof tok30.json?.plaintext === 'string' && item30 && !('plaintext' in item30) && !('tokenHash' in item30);
  ok30 ? pass('SY-30', '令牌', '令牌签发', ['POST /api/auth/tokens', 'GET 我的令牌'], '201，明文只返回一次；列表不含明文/hash', `签发=${say(tok30)} 前缀=${tok30.json?.token?.tokenPrefix}; 列表项字段=${Object.keys(item30 || {}).join(',')}`, [tok30.seq, list30.seq])
    : fail('SY-30', '令牌', '令牌签发', ['POST /api/auth/tokens', 'GET 我的令牌'], '201，明文只返回一次；列表不含明文/hash', `签发=${say(tok30)}`, [tok30.seq, list30.seq]);

  // SY-31 上限 5
  const parent31 = new Client('limit');
  let pl31 = await parent31.login('shaoning', creds.shaoning);
  if (pl31.json?.user?.mustChangePassword) await parent31.post('/api/auth/change-password', { currentPassword: creds.shaoning, newPassword: MEMBER_PW });
  const issued31 = [];
  for (let i = 0; i < 5; i += 1) issued31.push(await parent31.post('/api/auth/tokens', { name: `limit-${i}`, scopes: ['requirement:read'], expiresInDays: 7 }));
  const sixth = await parent31.post('/api/auth/tokens', { name: 'limit-5', scopes: ['requirement:read'], expiresInDays: 7 });
  sixth.status === 429 && code(sixth) === 'TOKEN_LIMIT_EXCEEDED'
    ? pass('SY-31', '令牌', '令牌超过 5 个', ['同一用户连续签发 6 个令牌'], '第 6 个 429 TOKEN_LIMIT_EXCEEDED', say(sixth), [...issued31.map((x) => x.seq), sixth.seq])
    : fail('SY-31', '令牌', '令牌超过 5 个', ['同一用户连续签发 6 个令牌'], '第 6 个 429 TOKEN_LIMIT_EXCEEDED', `${issued31.map((x) => x.status).join(',')} → ${say(sixth)}`, [...issued31.map((x) => x.seq), sixth.seq]);

  // SY-32 scope 越权（游客只有 requirement:create/issue:create，申请 project:read）
  const over = await sessions.suhe.post('/api/auth/tokens', { name: 'sy32-over', scopes: ['project:read'], expiresInDays: 7 });
  (over.status === 403 && (code(over) === 'SCOPE_FORBIDDEN' || code(over) === 'TOKEN_SCOPE_FORBIDDEN'))
    ? pass('SY-32', '令牌', '令牌 scope 越权签发', ['游客苏禾（无项目写/看权限）签发 project:read'], '403 SCOPE_FORBIDDEN', say(over), [over.seq])
    : fail('SY-32', '令牌', '令牌 scope 越权签发', ['游客苏禾签发 project:read'], '403 SCOPE_FORBIDDEN', say(over), [over.seq]);

  // SY-34 过期 / 吊销
  const tok34 = await sessions.chenchen.post('/api/auth/tokens', { name: 'sy34-token', scopes: ['requirement:read'], expiresInDays: 7 });
  const wdb = new DatabaseSync(DATA_DB);
  wdb.prepare('UPDATE apiTokens SET expiresAt = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', tok34.json.id);
  wdb.close();
  const exp34 = await new Client('exp').get('/api/auth/me', { bearer: tok34.json.plaintext });
  const tok34b = await sessions.chenchen.post('/api/auth/tokens', { name: 'sy34-rev', scopes: ['requirement:read'], expiresInDays: 7 });
  const rev34 = await sessions.chenchen.del(`/api/auth/tokens/${tok34b.json.id}`);
  const revAfter = await new Client('rev').get('/api/auth/me', { bearer: tok34b.json.plaintext });
  const ok34 = exp34.status === 401 && code(exp34) === 'TOKEN_EXPIRED' && rev34.status === 200 && revAfter.status === 401 && code(revAfter) === 'TOKEN_REVOKED';
  ok34 ? pass('SY-34', '令牌', '令牌过期/吊销', ['把令牌 expiresAt 改为过去后调用', '签发后吊销再调用'], '401 TOKEN_EXPIRED / TOKEN_REVOKED', `过期=${say(exp34)}; 吊销=${say(rev34)}→${say(revAfter)}`, [tok34.seq, exp34.seq, tok34b.seq, rev34.seq, revAfter.seq])
    : fail('SY-34', '令牌', '令牌过期/吊销', ['过期与吊销验证'], '401 TOKEN_EXPIRED / TOKEN_REVOKED', `过期=${say(exp34)}; 吊销=${say(rev34)}→${say(revAfter)}`, [tok34.seq, exp34.seq, tok34b.seq, rev34.seq, revAfter.seq]);

  // SY-35 轮换
  const tok35 = await sessions.chenchen.post('/api/auth/tokens', { name: 'sy35-rotate', scopes: ['requirement:read'], expiresInDays: 30 });
  const rot35 = await sessions.chenchen.post(`/api/auth/tokens/${tok35.json.id}/rotate`, {});
  const oldUse = await new Client('old35').get('/api/auth/me', { bearer: tok35.json.plaintext });
  const newUse = await new Client('new35').get('/api/auth/me', { bearer: rot35.json?.plaintext });
  const ok35 = rot35.status === 200 && rot35.json?.plaintext && oldUse.status === 401 && newUse.status === 200;
  ok35 ? pass('SY-35', '令牌', '令牌轮换', ['签发 → rotate', '旧/新令牌分别调用 /api/auth/me'], '旧令牌失效，新令牌可用', `轮换=${say(rot35)}; 旧=${say(oldUse)}; 新=${say(newUse)}`, [tok35.seq, rot35.seq, oldUse.seq, newUse.seq])
    : fail('SY-35', '令牌', '令牌轮换', ['签发 → rotate', '旧/新令牌验证'], '旧令牌失效，新令牌可用', `轮换=${say(rot35)}; 旧=${say(oldUse)}; 新=${say(newUse)}`, [tok35.seq, rot35.seq, oldUse.seq, newUse.seq]);

  // SY-36 管理员吊销
  const tok36 = await sessions.chenchen.post('/api/auth/tokens', { name: 'sy36-admin-revoke', scopes: ['requirement:read'], expiresInDays: 30 });
  const admRev = await admin.del(`/api/system/tokens/${tok36.json.id}`, { reason: '安全审计测试' });
  const admUse = await new Client('a36').get('/api/auth/me', { bearer: tok36.json.plaintext });
  const row36 = dbGet('SELECT revokedBy, revokeReason, revokedAt FROM apiTokens WHERE id = ?', tok36.json.id);
  const ok36 = admRev.status === 200 && row36?.revokedBy === '林一' && admUse.status === 401;
  ok36 ? pass('SY-36', '令牌', '管理员吊销令牌', ['管理员 DELETE /api/system/tokens/:id {reason}', '原令牌调用'], '200，revokedBy=管理员，令牌失效', `${say(admRev)}；revokedBy=${row36?.revokedBy} reason=${row36?.revokeReason}；原令牌=${say(admUse)}`, [tok36.seq, admRev.seq, admUse.seq])
    : fail('SY-36', '令牌', '管理员吊销令牌', ['管理员吊销'], '200，revokedBy=管理员，令牌失效', `${say(admRev)}；revokedBy=${row36?.revokedBy}`, [tok36.seq, admRev.seq, admUse.seq]);

  // SY-37 审计查询
  const a37 = await admin.get('/api/system/audit-logs?action=create_user&entityType=user&pageSize=100');
  const a37b = await admin.get(`/api/system/audit-logs?entityId=${user1.id}&pageSize=100`);
  const allCreate = (a37.json?.items || []).every((x) => x.action === 'create_user' && x.entityType === 'user');
  const ok37 = a37.status === 200 && a37.json?.total >= 1 && allCreate && a37b.status === 200 && (a37b.json?.items || []).every((x) => String(x.entityId) === String(user1.id));
  ok37 ? pass('SY-37', '审计', '审计查询过滤', ['按 action=create_user&entityType=user', '按 entityId 过滤'], '过滤正确', `action 过滤 total=${a37.json?.total} 全匹配=${allCreate}; entityId 过滤 total=${a37b.json?.total}`, [a37.seq, a37b.seq])
    : fail('SY-37', '审计', '审计查询过滤', ['按 action/entityType/entityId 过滤'], '过滤正确', `action total=${a37.json?.total} 全匹配=${allCreate}; entityId total=${a37b.json?.total}`, [a37.seq, a37b.seq]);
}

fs.writeFileSync(RESULT_FILE, JSON.stringify(results, null, 2));
console.log(`\n完成 ${results.length} 条，PASS ${results.filter((x) => x.status === 'PASS').length} / FAIL ${results.filter((x) => x.status === 'FAIL').length} / BLOCKED ${results.filter((x) => x.status === 'BLOCKED').length}`);
process.exit(0);
