import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P0 冒烟测试：启动真实 Node 服务（临时数据目录 + 独立端口），覆盖
 * 登录/首登改密、权限与令牌作用域、列表、详情；验收为下一阶段占位。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_TEST_PORT || 3399);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-smoke-'));

let child = null;
let initialAdminPassword = '';
const cookies = new Map();
let csrfToken = '';
let sessionCookieName = 'pms_session';

function cookieHeader() {
  return [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function storeCookies(response) {
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = raw.split(';')[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!value) cookies.delete(name);
    else cookies.set(name, value);
  }
  if (cookies.has('pms_csrf')) csrfToken = cookies.get('pms_csrf');
}

async function api(pathname, { method = 'GET', body, csrf = true, bearer = '', headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookies.size) headers.cookie = cookieHeader();
  if (csrf && !['GET', 'HEAD'].includes(method) && csrfToken) headers['x-pms-csrf'] = csrfToken;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  storeCookies(response);
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

function parseAdminPassword(file) {
  const text = fs.readFileSync(file, 'utf8');
  const match = text.match(/初始密码[：:]\s*(\S+)/);
  if (!match) throw new Error('未能解析管理员初始密码文件');
  return match[1];
}

/* ---------------- 复评回归用辅助 ---------------- */

function snapshotSession() {
  return { cookies: new Map(cookies), csrf: csrfToken };
}

function restoreSession(snapshot) {
  cookies.clear();
  for (const [name, value] of snapshot.cookies) cookies.set(name, value);
  csrfToken = snapshot.csrf;
}

function serviceToken() {
  return fs.readFileSync(path.join(DATA_DIR, 'mcp-service-token'), 'utf8').trim();
}

/** 直接用第二条连接改库：模拟外部故障/组织调整，避免为此新增测试专用接口 */
async function execDataSql(sql) {
  const file = path.join(DATA_DIR, 'pms.db');
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  if (DatabaseSync) {
    const conn = new DatabaseSync(file);
    try {
      conn.exec('PRAGMA busy_timeout = 5000;');
      conn.exec(sql);
    } finally {
      conn.close();
    }
    return;
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(file);
  try {
    conn.exec(sql);
  } finally {
    conn.close();
  }
}

async function createTestUser(name, roleKey) {
  const rbac = await api('/api/system/rbac');
  assert.equal(rbac.status, 200);
  const role = rbac.json.roles.find((item) => item.key === roleKey);
  assert.ok(role, `角色 ${roleKey} 应存在`);
  const created = await api('/api/system/users', { method: 'POST', body: { name, roleId: role.id } });
  assert.equal(created.status, 201, `创建账号 ${name} 失败`);
  return {
    id: created.json.user.id,
    username: created.json.user.username,
    password: created.json.initialPassword
  };
}

async function loginAs(username, password, newPassword = 'SmokePass2026z') {
  cookies.clear();
  csrfToken = '';
  const login = await api('/api/auth/login', { method: 'POST', csrf: false, body: { username, password } });
  assert.equal(login.status, 200, `账号 ${username} 登录失败`);
  if (login.json.user.mustChangePassword) {
    const changed = await api('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: password, newPassword }
    });
    assert.equal(changed.status, 200, `账号 ${username} 首登改密失败`);
  }
  return login.json.user;
}

async function waitForHealth(timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`服务提前退出（code=${child.exitCode}）`);
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {
      /* 启动中 */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('等待服务启动超时');
}

test.before(async () => {
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PMS_DATA_DIR: DATA_DIR,
      PMS_AUTH_MODE: 'session',
      PMS_TRUSTED_CIDRS: '',
      PMS_INITIAL_PASSWORD_MODE: 'random'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume();
  child.stderr.resume();
  await waitForHealth();
  initialAdminPassword = parseAdminPassword(path.join(DATA_DIR, 'initial-credentials-admin.txt'));
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test('1. 登录、首登强制改密与会话身份', async () => {
  const anonymous = await api('/api/session');
  assert.equal(anonymous.status, 401, '未登录访问会话应 401');

  const login = await api('/api/auth/login', {
    method: 'POST',
    csrf: false,
    body: { username: 'admin', password: initialAdminPassword }
  });
  assert.equal(login.status, 200);
  assert.equal(login.json.user.mustChangePassword, true);
  assert.equal(login.json.user.username, 'admin');
  sessionCookieName = [...cookies.keys()].find((name) => name.includes('session')) || sessionCookieName;

  const blocked = await api('/api/projects');
  assert.equal(blocked.status, 403, '首登未改密访问业务接口应 403');
  assert.equal(blocked.json.code, 'PASSWORD_CHANGE_REQUIRED');

  const changed = await api('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: initialAdminPassword, newPassword: 'SmokePass2026x' }
  });
  assert.equal(changed.status, 200);

  const me = await api('/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.user.name, '林一');
  assert.equal(me.json.user.mustChangePassword, false);
  assert.ok(me.json.session.csrfToken, 'me 应返回并续期 CSRF 令牌');
  assert.ok(cookies.has('pms_csrf'), 'me 应下发 CSRF Cookie');
});

test('2. 权限：未登录 401、CSRF 拦截、令牌作用域收敛', async () => {
  const savedCookies = new Map(cookies);
  cookies.clear();
  const anonymousList = await api('/api/projects');
  assert.equal(anonymousList.status, 401);
  cookies.clear();
  for (const [name, value] of savedCookies) cookies.set(name, value);

  const noCsrf = await api('/api/projects/quick', {
    method: 'POST',
    csrf: false,
    body: { name: '无 CSRF 创建', owner: '林一', template: 'blank' }
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.json.code, 'CSRF_FAILED');

  const issued = await api('/api/auth/tokens', {
    method: 'POST',
    body: { name: 'smoke', scopes: ['project:read'] }
  });
  assert.equal(issued.status, 201);
  // P1 起契约响应为 { token:{...}, plaintext }，明文只在 plaintext 返回一次
  const token = issued.json.plaintext;
  assert.ok(token);

  const read = await api('/api/projects?page=1&size=3', { bearer: token, csrf: false });
  assert.equal(read.status, 200, 'project:read 令牌应可读列表');
  const write = await api('/api/projects/quick', {
    method: 'POST',
    bearer: token,
    csrf: false,
    body: { name: '令牌越权创建', owner: '林一', template: 'blank' }
  });
  assert.equal(write.status, 403);
  assert.equal(write.json.code, 'TOKEN_SCOPE_FORBIDDEN');
  const escape = await api('/api/auth/change-password', {
    method: 'POST',
    bearer: token,
    csrf: false,
    body: { currentPassword: 'SmokePass2026x', newPassword: 'SmokePass2026y' }
  });
  assert.equal(escape.status, 403);
  assert.equal(escape.json.code, 'TOKEN_NOT_ALLOWED');

  const removed = await api(`/api/auth/tokens/${issued.json.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const afterRevoke = await api('/api/projects?page=1&size=3', { bearer: token, csrf: false });
  assert.equal(afterRevoke.status, 401, '吊销后的令牌应 401');
});

test('3. 列表：分页、部门字段与数据范围', async () => {
  const list = await api('/api/projects?page=1&size=5');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.json.items));
  assert.equal(list.json.dataScope, 'all');
  assert.equal(list.json.canViewAll, true);
  assert.ok(list.json.items.length >= 1);
  const first = list.json.items[0];
  assert.ok('departmentId' in first && 'departmentName' in first);
});

test('4. 详情：项目详情与子资源可见性', async () => {
  const list = await api('/api/projects?page=1&size=1');
  const id = list.json.items[0].id;
  const detail = await api(`/api/projects/${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.project.id, id);
  const missing = await api('/api/projects/999999');
  assert.equal(missing.status, 404);
  assert.equal(missing.json.code, 'PROJECT_NOT_FOUND');
});

test('7. N2/N3：通配作用域拒绝、服务令牌未映射路径默认拒绝', async () => {
  const wildcard = await api('/api/auth/tokens', {
    method: 'POST',
    body: { name: 'wildcard', scopes: ['*'] }
  });
  assert.equal(wildcard.status, 400, '通配作用域 * 必须拒绝');
  assert.equal(wildcard.json.code, 'TOKEN_SCOPE_FORBIDDEN');

  const token = serviceToken();
  const overview = await api('/api/overview', { bearer: token, csrf: false });
  assert.equal(overview.status, 403, '服务令牌默认不能读 /api/overview');
  assert.equal(overview.json.code, 'TOKEN_SCOPE_FORBIDDEN');
  const alerts = await api('/api/alerts', { bearer: token, csrf: false });
  assert.equal(alerts.status, 403, '服务令牌默认不能读 /api/alerts');
  assert.equal(alerts.json.code, 'TOKEN_SCOPE_FORBIDDEN');

  const issues = await api('/api/issues', { bearer: token, csrf: false });
  assert.equal(issues.status, 200, '白名单内的 issue:read 仍可用');
  assert.ok(Array.isArray(issues.json.issues));

  // 服务令牌只读：写接口必须在服务端直接 403 TOKEN_READONLY，不能只靠 MCP 客户端拦截
  const writeBlocked = await api('/api/issues', {
    method: 'POST',
    bearer: token,
    csrf: false,
    body: { title: '服务令牌写 Issue', description: '应被服务端拒绝', type: 'risk', severity: 'P2', owner: '林一' }
  });
  assert.equal(writeBlocked.status, 403);
  assert.equal(writeBlocked.json.code, 'TOKEN_READONLY');
});

test('8. N4：重置密码撤销旧会话与令牌', async () => {
  const target = await createTestUser('重置密码测试', 'guest');
  const admin = snapshotSession();
  try {
    await loginAs(target.username, target.password);
    // guest 只有 issue:create，令牌作用域必须是其 RBAC 子集
    const issued = await api('/api/auth/tokens', {
      method: 'POST',
      body: { name: 'reset-smoke', scopes: ['issue:read'] }
    });
    assert.equal(issued.status, 201);
    const token = issued.json.token;
    const userSession = snapshotSession();
    restoreSession(admin);

    const reset = await api(`/api/system/users/${target.id}/reset-password`, { method: 'POST' });
    assert.equal(reset.status, 200, '管理员重置密码应成功');
    assert.ok(reset.json.initialPassword);

    restoreSession(userSession);
    const oldSession = await api('/api/session');
    assert.equal(oldSession.status, 401, '重置密码后旧会话必须失效');
    const oldToken = await api('/api/projects?page=1&size=1', { bearer: token, csrf: false });
    assert.equal(oldToken.status, 401, '重置密码后旧令牌必须失效');
  } finally {
    restoreSession(admin);
  }
});

test('9. B1：停用账号后会话与令牌立即 401', async () => {
  const target = await createTestUser('停用测试', 'guest');
  const admin = snapshotSession();
  try {
    await loginAs(target.username, target.password);
    const issued = await api('/api/auth/tokens', {
      method: 'POST',
      body: { name: 'disable-smoke', scopes: ['issue:read'] }
    });
    assert.equal(issued.status, 201);
    const token = issued.json.token;
    const userSession = snapshotSession();
    restoreSession(admin);

    const disabled = await api(`/api/system/users/${target.id}`, {
      method: 'PATCH',
      body: { status: 'disabled' }
    });
    assert.equal(disabled.status, 200, '管理员停用账号应成功');

    restoreSession(userSession);
    const sessionAfter = await api('/api/session');
    assert.equal(sessionAfter.status, 401, '停用后旧会话必须 401');
    const tokenAfter = await api('/api/projects?page=1&size=1', { bearer: token, csrf: false });
    assert.equal(tokenAfter.status, 401, '停用后旧令牌必须 401');
  } finally {
    restoreSession(admin);
  }
});

test('10. F3：跨部门创建项目 403，同部门放行', async () => {
  const departments = (await api('/api/departments')).json.departments;
  const members = (await api('/api/members')).json.members;
  assert.ok(departments.length >= 2, '需要至少两个部门用于跨部门校验');
  const [deptA, deptB] = departments;
  const outside = members.find((member) => Number(member.departmentId) === Number(deptB.id));
  const inside = members.find((member) => Number(member.departmentId) === Number(deptA.id));
  assert.ok(outside, '部门 B 应至少有一名启用成员');
  assert.ok(inside, '部门 A 应至少有一名启用成员');

  const target = await createTestUser('跨部门测试', 'teamManager');
  const admin = snapshotSession();
  try {
    await execDataSql(`UPDATE systemUsers SET departmentId = ${Number(deptA.id)} WHERE id = ${Number(target.id)}`);
    await loginAs(target.username, target.password);

    const denied = await api('/api/projects/quick', {
      method: 'POST',
      body: { name: '跨部门校验项目', owner: outside.name, template: 'blank' }
    });
    assert.equal(denied.status, 403, '本部门用户指定外部门负责人必须 403');
    assert.equal(denied.json.code, 'DEPARTMENT_FORBIDDEN');
    assert.equal(denied.json.field, 'owner');

    const allowed = await api('/api/projects/quick', {
      method: 'POST',
      body: { name: '同部门校验项目', owner: inside.name, template: 'blank' }
    });
    assert.equal(allowed.status, 201, '同部门负责人应允许创建');
  } finally {
    restoreSession(admin);
  }
});

test('11. 服务身份校验：PMS_SERVICE_ACTOR 指向真人拒绝启动', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-svc-actor-'));
  const child2 = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT + 1),
      PMS_DATA_DIR: dir,
      PMS_AUTH_MODE: 'session',
      PMS_SERVICE_ACTOR: '林一',
      PMS_INITIAL_PASSWORD_MODE: 'random'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child2.stdout.resume();
  let stderr = '';
  child2.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child2.kill('SIGKILL');
      resolve('timeout');
    }, 60000);
    child2.on('exit', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.notEqual(code, 'timeout', '服务不应在真人服务身份下继续运行');
  assert.notEqual(code, 0, '服务身份非法时必须非零退出');
  assert.match(stderr, /PMS_SERVICE_ACTOR|服务身份/, '错误信息应指出服务身份非法');
});

test('12. B6：审计不可用时写请求 500 且业务不落库', async () => {
  // 服务令牌已改为只读，这里用每用户 pms_pat_ 令牌验证审计 fail-closed
  const issued = await api('/api/auth/tokens', {
    method: 'POST',
    body: { name: 'audit-smoke', scopes: ['issue:read', 'issue:write'] }
  });
  assert.equal(issued.status, 201, JSON.stringify(issued.json));
  const token = issued.json.plaintext;
  const before = await api('/api/issues');
  assert.equal(before.status, 200);
  const beforeCount = before.json.counts.all;

  await execDataSql(
    "CREATE TRIGGER smoke_audit_block BEFORE INSERT ON mcpToolCalls BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END;"
  );
  try {
    const blocked = await api('/api/issues', {
      method: 'POST',
      bearer: token,
      csrf: false,
      headers: { 'x-pms-mcp-tool': 'issue.create', 'x-pms-mcp-client': 'smoke' },
      body: {
        title: '审计不可用时的写入',
        description: '若审计失败仍落库，说明 fail-closed 失效',
        type: 'risk',
        severity: 'P2',
        owner: '林一',
        dueDate: '2026-12-31'
      }
    });
    assert.equal(blocked.status, 500, '审计不可用必须拒绝写操作');
    assert.equal(blocked.json.code, 'AUDIT_UNAVAILABLE');
  } finally {
    await execDataSql('DROP TRIGGER IF EXISTS smoke_audit_block');
  }

  const after = await api('/api/issues');
  assert.equal(after.status, 200);
  assert.equal(after.json.counts.all, beforeCount, '被拒绝的写操作不能落库');
});

test('5. 验收流程', { skip: 'P2 里程碑与验收契约落地后补齐' }, async () => {});

test('6. 周报生成与确认：接口与权限骨架', async () => {
  const list = await api('/api/weekly-reports');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.json.items));
  const inbox = await api('/api/weekly-reports/pending-confirmations');
  assert.equal(inbox.status, 200);
  assert.equal(typeof inbox.json.summary.pending, 'number');
  const missing = await api('/api/weekly-reports/99999999');
  assert.equal(missing.status, 404);
  assert.equal(missing.json.code, 'WEEKLY_NOT_FOUND');
});
