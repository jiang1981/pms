import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P0 冒烟测试：启动真实 Node 服务（临时数据目录 + 独立端口），覆盖
 * 登录/首登改密、权限与令牌作用域、列表、详情；验收与周报为下一阶段占位。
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

async function api(pathname, { method = 'GET', body, csrf = true, bearer = '' } = {}) {
  const headers = {};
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
  const token = issued.json.token;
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

test('5. 验收流程', { skip: 'P2 里程碑与验收契约落地后补齐' }, async () => {});

test('6. 周报生成与确认', { skip: 'P3 周报契约落地后补齐' }, async () => {});
