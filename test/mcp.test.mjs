import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * MCP 工具契约 v2（pms-mcp-tools-contract）工具级集成测试：
 * - 真实 HTTP 后端 + 真实 pms_pat_ 每用户令牌 + stdio MCP 进程；
 * - 26 个工具目录、scope/数据范围裁剪、不可见 404；
 * - 写确认、乐观锁、幂等回放、审计 fail-closed；
 * - 工具参数不能覆盖 actor、任务 100%/done 拒绝、Issue 不改状态；
 * - 服务令牌写禁止、V2/写开关回滚。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_MCP_TEST_PORT || 3416);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-mcp-'));

const EXPECTED_TOOLS = [
  'get_my_workspace',
  'list_requirements',
  'get_requirement',
  'list_projects',
  'get_project',
  'get_project_summary',
  'get_project_next_actions',
  'list_my_tasks',
  'get_task',
  'list_issues',
  'get_issue',
  'list_software_versions',
  'get_software_version',
  'list_upgrade_releases',
  'get_upgrade_release',
  'get_entity_links',
  'get_department_board',
  'list_weekly_reports',
  'get_weekly_report',
  'create_requirement_draft',
  'update_requirement_draft',
  'update_task_progress',
  'create_issue',
  'update_issue',
  'comment_issue',
  'verify_issue',
  // P2.5 临时工作区
  'create_workspace',
  'get_workspace',
  'destroy_workspace',
  'list_repositories',
  'clone_repo',
  'list_files',
  'search_code',
  'read_file',
  'write_file',
  'submit_design'
].sort();

let child = null;
const cookies = new Map();
let csrfToken = '';
const passwordCache = new Map();
const sessions = new Map();
const ids = { project: null, hiddenProject: null, task: null, openIssue: null, resolvedIssue: null, hiddenRequirement: null };
const tokens = {};
const clients = [];

/* ------------------------------ HTTP 基础设施 ------------------------------ */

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
  const csrf = cookies.get('pms_csrf');
  if (csrf) csrfToken = csrf;
}

async function api(pathname, { method = 'GET', body, csrf = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookies.size) headers.cookie = cookieHeader();
  if (csrf && !['GET', 'HEAD'].includes(method) && csrfToken) headers['x-pms-csrf'] = csrfToken;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  storeCookies(response);
  const json = await response.json().catch(() => null);
  return { status: response.status, json };
}

/** 直接以 Bearer 令牌 + MCP 契约头调用 HTTP，用于验证服务端守卫 */
async function tokenApi(pathname, { method = 'GET', body, token, mcp = {} } = {}) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  for (const [key, value] of Object.entries(mcp)) {
    if (value !== undefined) headers[key] = String(value);
  }
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, json: await response.json().catch(() => null), headers: response.headers };
}

function parseCredentials() {
  const file = path.join(DATA_DIR, 'initial-credentials.csv');
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const map = new Map();
  for (const line of lines) {
    const matched = line.match(/^"([^"]*)","([^"]*)","([^"]*)"/);
    if (matched) map.set(matched[1], { username: matched[2], password: matched[3] });
  }
  const adminFile = path.join(DATA_DIR, 'initial-credentials-admin.txt');
  if (fs.existsSync(adminFile)) {
    const content = fs.readFileSync(adminFile, 'utf8');
    const account = /账号[：:]\s*(\S+)/.exec(content)?.[1] || 'admin';
    const password = /初始密码[：:]\s*(\S+)/.exec(content)?.[1];
    if (password) map.set('林一', { username: account, password });
  }
  return map;
}

async function loginAs(username, password) {
  const attempt = async (pwd) => {
    const response = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: pwd })
    });
    const json = await response.json().catch(() => null);
    storeCookies(response);
    return { status: response.status, json, pwd };
  };
  let result = await attempt(password);
  if (result.status !== 200) result = await attempt(`${password}z`);
  assert.equal(result.status, 200, `登录失败：${username} ${JSON.stringify(result.json)}`);
  let effective = result.pwd;
  if (result.json.user.mustChangePassword) {
    const next = `${effective}z`;
    const changed = await api('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: effective, newPassword: next }
    });
    assert.equal(changed.status, 200, `首登改密失败：${username}`);
    effective = next;
  }
  passwordCache.set(username, effective);
}

async function withUser(name, run) {
  const snapshot = { cookies: new Map(cookies), csrf: csrfToken };
  const jar = sessions.get(name);
  if (jar) {
    cookies.clear();
    for (const [key, value] of jar.cookies) cookies.set(key, value);
    csrfToken = jar.csrf;
  } else {
    const fresh = parseCredentials().get(name);
    const cached = passwordCache.get(name);
    assert.ok(fresh || cached, `缺少账号 ${name} 的凭据`);
    cookies.clear();
    csrfToken = '';
    await loginAs(fresh?.username || name, cached || fresh.password);
    sessions.set(name, { cookies: new Map(cookies), csrf: csrfToken });
  }
  try {
    return await run();
  } finally {
    cookies.clear();
    for (const [key, value] of snapshot.cookies) cookies.set(key, value);
    csrfToken = snapshot.csrf;
  }
}

async function dbConnection(readOnly) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  const file = path.join(DATA_DIR, 'pms.db');
  if (DatabaseSync) return { kind: 'node', db: new DatabaseSync(file, { readOnly }) };
  const wasm = (await import('node-sqlite3-wasm')).default;
  return { kind: 'wasm', db: new wasm.Database(file) };
}

async function querySql(sql, ...params) {
  const { kind, db } = await dbConnection(true);
  try {
    if (kind === 'node') return db.prepare(sql).all(...params);
    return db.all(sql, params);
  } finally {
    db.close();
  }
}

async function execSql(sql) {
  const { kind, db } = await dbConnection(false);
  try {
    if (kind === 'node') db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(sql);
  } finally {
    db.close();
  }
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
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('等待服务启动超时');
}

function spawnServer(extraEnv = {}) {
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PMS_DATA_DIR: DATA_DIR,
      PMS_AUTH_MODE: 'session',
      PMS_TRUSTED_CIDRS: '',
      PMS_INITIAL_PASSWORD_MODE: 'random',
      PMS_APPROVAL_SCAN_MS: '3600000',
      PMS_P3_SCHEDULER: '0',
      PMS_ISSUE_SLA_SCAN_MS: '3600000',
      PMS_NOTIFY_SCAN_MS: '3600000',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume();
  child.stderr?.resume();
}

async function restartServer(extraEnv = {}) {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  spawnServer(extraEnv);
  await waitForHealth();
}

/* ------------------------------ MCP stdio 客户端 ------------------------------ */

class McpClient {
  constructor(env) {
    this.child = spawn(process.execPath, ['mcp-server/dist/index.js'], {
      cwd: ROOT,
      env: { ...process.env, PMS_API_BASE_URL: BASE, PMS_MCP_TIMEOUT_MS: '15000', PMS_DATA_DIR: DATA_DIR, ...env },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderr = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.onData(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    this.child.on('exit', (code) => {
      const error = new Error(`MCP 进程退出（code=${code}）：${this.stderr}`);
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      this.pending.clear();
    });
    clients.push(this);
  }

  onData(chunk) {
    this.buffer += chunk;
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      index = this.buffer.indexOf('\n');
      if (!line) continue;
      let message = null;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id === undefined || !this.pending.has(message.id)) continue;
      const pending = this.pending.get(message.id);
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
      else pending.resolve(message.result);
    }
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时：${method}；stderr=${this.stderr}`));
      }, 20000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method, params) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async initialize() {
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'pms-mcp-test', version: '1.0.0' }
    });
    this.notify('notifications/initialized', {});
  }

  async listTools() {
    const result = await this.request('tools/list', {});
    return result.tools || [];
  }

  async call(name, args = {}) {
    const result = await this.request('tools/call', { name, arguments: args });
    const structured = result.structuredContent || {};
    return {
      structured,
      isError: result.isError === true,
      text: (result.content || []).map((item) => item.text || '').join('\n')
    };
  }

  close() {
    if (this.child.exitCode === null) this.child.kill('SIGTERM');
  }
}

function errorCode(result) {
  return result.structured?.error?.code || null;
}

async function openClient(env) {
  const client = new McpClient(env);
  await client.initialize();
  return client;
}

/* ------------------------------ 准备与清理 ------------------------------ */

let mcpFull = null;
let mcpRead = null;
let mcpGu = null;
let mcpZhou = null;
let mcpAdmin = null;
let mcpApi = null;

async function issueToken(name, tokenName, scopes) {
  return withUser(name, async () => {
    const response = await api('/api/auth/tokens', {
      method: 'POST',
      body: { name: tokenName, scopes }
    });
    assert.equal(response.status, 201, `签发令牌失败：${JSON.stringify(response.json)}`);
    assert.match(response.json.plaintext, /^pms_pat_/);
    return response.json.plaintext;
  });
}

test.before(async () => {
  if (!fs.existsSync(path.join(ROOT, 'mcp-server', 'dist', 'index.js'))) {
    const build = spawnSync('npm', ['run', 'build'], { cwd: path.join(ROOT, 'mcp-server'), encoding: 'utf8' });
    assert.equal(build.status, 0, `mcp-server 构建失败：${build.stderr || build.stdout}`);
  }

  spawnServer();
  await waitForHealth();

  const admin = parseCredentials().get('林一');
  await loginAs(admin.username, admin.password);
  passwordCache.set('林一', passwordCache.get(admin.username));

  const now = new Date().toISOString();
  await execSql(`
    INSERT INTO projects (code, name, description, goal, owner, status, priority, startDate, endDate, createdAt, updatedAt)
    VALUES ('MCP-T1', 'MCP 测试项目', '', '', '周扬', 'in_progress', 'P1', '2026-01-01', '2026-12-31', '${now}', '${now}');
    INSERT INTO projects (code, name, description, goal, owner, status, priority, startDate, endDate, createdAt, updatedAt)
    VALUES ('MCP-HIDDEN', '他人私有项目', '', '', '苏禾', 'planning', 'P2', '2026-01-01', '2026-12-31', '${now}', '${now}');
  `);
  const project = (await querySql("SELECT id FROM projects WHERE code = 'MCP-T1'"))[0];
  const hidden = (await querySql("SELECT id FROM projects WHERE code = 'MCP-HIDDEN'"))[0];
  ids.project = Number(project.id);
  ids.hiddenProject = Number(hidden.id);

  const users = await querySql("SELECT id, name FROM systemUsers WHERE name IN ('陈晨','周扬','顾行')");
  const userId = new Map(users.map((row) => [row.name, Number(row.id)]));
  await execSql(`
    INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt) VALUES
      (${ids.project}, ${userId.get('周扬')}, '周扬', 'owner', '系统', '${now}', '${now}'),
      (${ids.project}, ${userId.get('陈晨')}, '陈晨', 'member', '系统', '${now}', '${now}'),
      (${ids.project}, ${userId.get('顾行')}, '顾行', 'test_lead', '系统', '${now}', '${now}');
    INSERT INTO tasks (projectId, title, description, assignee, assignees, priority, estimateDays,
      startDate, dueDate, progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
    VALUES (${ids.project}, 'MCP 联动联调', '', '陈晨', '["陈晨"]', 'P1', 2, '2026-12-01', '2026-12-31', 0, 'in_progress', 0, '', 0, '${now}', '${now}');
    INSERT INTO tasks (projectId, title, description, assignee, assignees, priority, estimateDays,
      startDate, dueDate, progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
    VALUES (${ids.project}, 'MCP 待验收任务', '', '陈晨', '["陈晨"]', 'P2', 1, '2026-12-01', '2026-12-31', 0, 'in_progress', 0, '', 1, '${now}', '${now}');
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, dueDate,
      resolution, resolvedAt, createdAt, updatedAt)
    VALUES ('MCP-ISS-1', ${ids.project}, 'MCP 可编辑 Issue', '联调问题', 'bug', 'P2', 'open', '周扬', '陈晨', '2026-12-30', '', NULL, '${now}', '${now}');
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, dueDate,
      resolution, resolvedAt, createdAt, updatedAt, verifier)
    VALUES ('MCP-ISS-2', ${ids.project}, 'MCP 待验证 Issue', '联调问题', 'bug', 'P2', 'resolved', '周扬', '顾行', '2026-12-30', '已修复', '${now}', '${now}', '${now}', '顾行');
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, dueDate,
      resolution, resolvedAt, createdAt, updatedAt, verifier)
    VALUES ('MCP-ISS-3', ${ids.project}, 'MCP 负责人自证 Issue', '联调问题', 'bug', 'P2', 'resolved', '周扬', '陈晨', '2026-12-30', '已修复', '${now}', '${now}', '${now}', '顾行');
    INSERT INTO requirements (code, title, description, category, priority, source, proposer,
      businessValue, acceptanceCriteria, status, createdAt, updatedAt)
    VALUES ('REQ-MCP-HIDDEN', '他人草稿需求', '', '业务需求', 'P2', '内部提出', '苏禾', '', '', 'draft', '${now}', '${now}');
  `);
  const task = (await querySql("SELECT id FROM tasks WHERE title = 'MCP 联动联调'"))[0];
  const pendingTask = (await querySql("SELECT id FROM tasks WHERE title = 'MCP 待验收任务'"))[0];
  const openIssue = (await querySql("SELECT id FROM issues WHERE code = 'MCP-ISS-1'"))[0];
  const resolvedIssue = (await querySql("SELECT id FROM issues WHERE code = 'MCP-ISS-2'"))[0];
  const selfVerifyIssue = (await querySql("SELECT id FROM issues WHERE code = 'MCP-ISS-3'"))[0];
  const hiddenRequirement = (await querySql("SELECT id FROM requirements WHERE code = 'REQ-MCP-HIDDEN'"))[0];
  ids.task = Number(task.id);
  ids.pendingTask = Number(pendingTask.id);
  ids.openIssue = Number(openIssue.id);
  ids.resolvedIssue = Number(resolvedIssue.id);
  ids.selfVerifyIssue = Number(selfVerifyIssue.id);
  ids.hiddenRequirement = Number(hiddenRequirement.id);
  await execSql(`
    INSERT INTO taskAcceptances (taskId, applicant, result, reason, appliedAt, evidence)
    VALUES (${ids.pendingTask}, '陈晨', 'pending', '', '${now}', '[]');
  `);

  tokens.chen = await issueToken('陈晨', 'mcp-chen-full', [
    'requirement:read',
    'requirement:write',
    'project:read',
    'project:write',
    'issue:read',
    'issue:write',
    'weekly:read',
    'links:read'
  ]);
  tokens.chenRead = await issueToken('陈晨', 'mcp-chen-read', ['project:read']);
  tokens.chenApi = await issueToken('陈晨', 'mcp-chen-api', ['project:read', 'project:write', 'issue:read', 'issue:write']);
  tokens.gu = await issueToken('顾行', 'mcp-gu-issue', ['project:read', 'issue:read', 'issue:write']);
  tokens.zhou = await issueToken('周扬', 'mcp-zhou-verify', ['project:read', 'issue:read', 'issue:write']);
  tokens.admin = await issueToken('林一', 'mcp-admin-read', [
    'project:read',
    'requirement:read',
    'issue:read',
    'software:read',
    'board:read',
    'weekly:read',
    'links:read'
  ]);

  mcpFull = await openClient({ PMS_MCP_TOKEN: tokens.chen });
  mcpApi = await openClient({ PMS_MCP_TOKEN: tokens.chenApi });
  mcpRead = await openClient({ PMS_MCP_TOKEN: tokens.chenRead });
  mcpGu = await openClient({ PMS_MCP_TOKEN: tokens.gu });
  mcpZhou = await openClient({ PMS_MCP_TOKEN: tokens.zhou });
  mcpAdmin = await openClient({ PMS_MCP_TOKEN: tokens.admin });
});

test.after(async () => {
  for (const client of clients) client.close();
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

/* ------------------------------ 测试 ------------------------------ */

test('工具目录：36 个工具（24 只读 + 12 写），既有 4 个工具保持', async () => {
  const tools = await mcpFull.listTools();
  const names = tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, EXPECTED_TOOLS);
  assert.equal(tools.length, 36);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  for (const legacy of ['get_my_workspace', 'list_my_tasks', 'get_project', 'create_issue']) {
    assert.ok(byName.has(legacy), `缺少兼容工具 ${legacy}`);
  }
  const progressStatus = byName.get('update_task_progress')?.inputSchema?.properties?.status;
  assert.ok(progressStatus, 'update_task_progress 必须有 status 参数');
  assert.ok(!(progressStatus.enum || []).includes('done'), '工具参数不暴露 done，完成只能走验收');
  const writes = tools.filter((tool) => tool.annotations?.readOnlyHint === false);
  assert.equal(writes.length, 12, '写工具应为 12 个');
  for (const tool of tools) {
    const properties = tool.inputSchema?.properties || {};
    for (const forbidden of ['actor', 'user', 'operator', 'onBehalfOf']) {
      assert.ok(!(forbidden in properties), `${tool.name} 不应暴露 ${forbidden} 参数`);
    }
  }
});

test('身份与工作台：legacy 结构与令牌身份一致', async () => {
  const result = await mcpFull.call('get_my_workspace');
  assert.equal(result.isError, false, result.text);
  assert.equal(result.structured.ok, true);
  assert.equal(result.structured.actor.name, '陈晨');
  assert.equal(result.structured.tokenKind, 'pat');
  assert.ok(result.structured.scopes.includes('project:read'));
});

test('list_my_tasks：P4 工作项口径，不再返回 degraded', async () => {
  const result = await mcpFull.call('list_my_tasks', { page: 1, size: 10 });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.structured.source.strategy, 'work-items');
  assert.ok(!('degraded' in result.structured));
  assert.ok(result.structured.items.some((item) => item.taskId === ids.task));
  assert.ok(!result.structured.items.some((item) => item.taskId === ids.pendingTask), '待验收任务不应出现在工作项');
});

test('只读工具：分页统一为 page/size，meta 返回 total/nextPage', async () => {
  const first = await mcpFull.call('list_projects', { page: 1, size: 1 });
  assert.equal(first.isError, false, first.text);
  assert.equal(first.structured.ok, true);
  assert.ok(first.structured.data.items.length <= 1);
  assert.ok(first.structured.meta.total >= 1);
  assert.equal(first.structured.meta.total, first.structured.data.page.total);
  assert.ok('nextPage' in first.structured.meta);

  const detail = await mcpFull.call('get_project', { projectId: ids.project });
  assert.equal(detail.isError, false, detail.text);
  assert.equal(Number(detail.structured.project.id), ids.project);

  const nextActions = await mcpFull.call('get_project_next_actions', { projectId: ids.project });
  assert.equal(nextActions.isError, false, nextActions.text);
  assert.ok(Array.isArray(nextActions.structured.data.nextActions));

  const summary = await mcpFull.call('get_project_summary', { projectId: ids.project });
  assert.equal(summary.isError, false, summary.text);
  assert.equal(Number(summary.structured.data.project.id), ids.project);

  const task = await mcpFull.call('get_task', { taskId: ids.task });
  assert.equal(task.isError, false, task.text);
  assert.equal(task.structured.data.task.id, ids.task);

  const issue = await mcpFull.call('get_issue', { issueId: ids.openIssue });
  assert.equal(issue.isError, false, issue.text);
  assert.equal(issue.structured.data.issue.code, 'MCP-ISS-1');

  const issues = await mcpFull.call('list_issues', { projectId: ids.project, size: 5 });
  assert.equal(issues.isError, false, issues.text);
  assert.ok(issues.structured.data.items.some((item) => item.code === 'MCP-ISS-1'));

  const links = await mcpFull.call('get_entity_links', { entityType: 'project', entityId: ids.project });
  assert.equal(links.isError, false, links.text);
  assert.ok(Array.isArray(links.structured.data.links));

  const weekly = await mcpAdmin.call('list_weekly_reports', { page: 1, size: 5 });
  assert.equal(weekly.isError, false, weekly.text);
  assert.ok(Array.isArray(weekly.structured.data.items));

  const board = await mcpAdmin.call('get_department_board', {});
  assert.equal(board.isError, false, board.text);
  assert.ok(board.structured.data.departmentId);

  const versions = await mcpAdmin.call('list_software_versions', { page: 1, size: 5 });
  assert.equal(versions.isError, false, versions.text);
  assert.ok(Array.isArray(versions.structured.data.items));

  const releases = await mcpAdmin.call('list_upgrade_releases', { page: 1, size: 5 });
  assert.equal(releases.isError, false, releases.text);
  assert.ok(Array.isArray(releases.structured.data.items));
});

test('scope 裁剪：令牌缺少域直接 403 MCP_SCOPE_DENIED', async () => {
  const denied = await mcpRead.call('list_issues', {});
  assert.equal(denied.isError, true);
  assert.equal(errorCode(denied), 'MCP_SCOPE_DENIED');
  assert.equal(denied.structured.error.httpStatus, 403);

  const writeDenied = await mcpRead.call('create_issue', {
    title: '越权登记',
    description: '不应成功',
    confirm: true,
    idempotencyKey: 'scope-denied-001'
  });
  assert.equal(writeDenied.isError, true);
  assert.equal(errorCode(writeDenied), 'MCP_SCOPE_DENIED');
});

test('数据范围裁剪：不可见项目/他人草稿统一 404 MCP_NOT_FOUND', async () => {
  const project = await mcpFull.call('get_project', { projectId: ids.hiddenProject });
  assert.equal(project.isError, true);
  assert.equal(errorCode(project), 'MCP_NOT_FOUND');
  assert.equal(project.structured.error.httpStatus, 404);

  const requirement = await mcpFull.call('get_requirement', { requirementId: ids.hiddenRequirement });
  assert.equal(requirement.isError, true);
  assert.equal(errorCode(requirement), 'MCP_NOT_FOUND');
  assert.equal(requirement.structured.error.httpStatus, 404);
});

test('写确认：缺 confirm、缺 expectedUpdatedAt 返回稳定错误码', async () => {
  const noConfirm = await mcpFull.call('update_task_progress', {
    taskId: ids.task,
    remainingHours: 10,
    expectedUpdatedAt: '2026-12-17T00:00:00.000Z'
  });
  assert.equal(noConfirm.isError, true);
  assert.equal(errorCode(noConfirm), 'MCP_CONFIRMATION_REQUIRED');
  assert.equal(noConfirm.structured.error.httpStatus, 400);

  const noVersion = await mcpFull.call('update_task_progress', {
    taskId: ids.task,
    remainingHours: 10,
    confirm: true
  });
  assert.equal(noVersion.isError, true);
  assert.equal(errorCode(noVersion), 'MCP_VALIDATION_ERROR');
});

test('任务进度：100%/done 拒绝，乐观锁冲突 409', async () => {
  const done = await mcpFull.call('update_task_progress', {
    taskId: ids.task,
    remainingHours: 0,
    confirm: true,
    expectedUpdatedAt: '2026-12-17T00:00:00.000Z'
  });
  assert.equal(done.isError, true);
  assert.equal(errorCode(done), 'MCP_ACTION_FORBIDDEN');
  assert.equal(done.structured.error.httpStatus, 400);

  // 工具目录不再暴露 done；即使调用方绕过 SDK 校验直接传，服务端/工具仍拒绝
  const doneStatus = await mcpFull.call('update_task_progress', {
    taskId: ids.task,
    status: 'done',
    confirm: true,
    expectedUpdatedAt: '2026-12-17T00:00:00.000Z'
  });
  assert.equal(doneStatus.isError, true);
  assert.ok(
    errorCode(doneStatus) === 'MCP_ACTION_FORBIDDEN' || /done|invalid|参数|枚举/i.test(doneStatus.text),
    doneStatus.text
  );

  const current = await mcpFull.call('get_task', { taskId: ids.task });
  assert.equal(current.isError, false, current.text);
  const stale = await mcpFull.call('update_task_progress', {
    taskId: ids.task,
    remainingHours: 12,
    status: 'in_progress',
    confirm: true,
    expectedUpdatedAt: '2026-12-17T00:00:00.000Z'
  });
  assert.equal(stale.isError, true);
  assert.equal(errorCode(stale), 'MCP_CONFLICT');
  assert.equal(stale.structured.error.httpStatus, 409);
  const updatedAt = current.structured.data.task.updatedAt;
  assert.ok(updatedAt);

  const ok = await mcpFull.call('update_task_progress', {
    taskId: ids.task,
    remainingHours: 8,
    status: 'in_progress',
    note: 'MCP 联调完成 50%',
    confirm: true,
    expectedUpdatedAt: updatedAt,
    idempotencyKey: 'task-progress-key-1'
  });
  assert.equal(ok.isError, false, ok.text);
  assert.equal(ok.structured.ok, true);
  assert.equal(Number(ok.structured.data.task.remainingHours), 8);
  assert.ok(ok.structured.data.task.updatedAt);

  const replay = await mcpFull.call('update_task_progress', {
    taskId: ids.task,
    remainingHours: 8,
    status: 'in_progress',
    note: 'MCP 联调完成 50%',
    confirm: true,
    expectedUpdatedAt: updatedAt,
    idempotencyKey: 'task-progress-key-1'
  });
  assert.equal(replay.isError, false, replay.text);
  assert.equal(replay.structured.data.task.updatedAt, ok.structured.data.task.updatedAt);
  const checkins = await querySql("SELECT COUNT(*) AS count FROM checkins WHERE taskId = ? AND source = 'mcp'", ids.task);
  assert.equal(Number(checkins[0].count), 1, '幂等重放不能重复写流水');

  const mismatch = await mcpFull.call('update_task_progress', {
    taskId: ids.task,
    remainingHours: 7,
    status: 'in_progress',
    note: 'MCP 联调完成 50%',
    confirm: true,
    expectedUpdatedAt: updatedAt,
    idempotencyKey: 'task-progress-key-1'
  });
  assert.equal(mismatch.isError, true);
  assert.equal(errorCode(mismatch), 'MCP_IDEMPOTENCY_MISMATCH');
  assert.equal(mismatch.structured.error.httpStatus, 409);
});

test('任务进度：存在待验收时返回 409 MCP_CONFLICT（TASK_ACCEPTANCE_PENDING）', async () => {
  const rows = await querySql('SELECT updatedAt FROM tasks WHERE id = ?', ids.pendingTask);
  const result = await mcpFull.call('update_task_progress', {
    taskId: ids.pendingTask,
    remainingHours: 6,
    status: 'in_progress',
    confirm: true,
    expectedUpdatedAt: rows[0].updatedAt,
    idempotencyKey: 'task-pending-acceptance-1'
  });
  assert.equal(result.isError, true, result.text);
  assert.equal(errorCode(result), 'MCP_CONFLICT');
  assert.equal(result.structured.error.httpStatus, 409);
  assert.equal(result.structured.error.businessCode, 'TASK_ACCEPTANCE_PENDING');
});

test('任务进度服务端兜底：0 剩余直接 HTTP 返回 TASK_COMPLETION_FORBIDDEN', async () => {
  const response = await tokenApi(`/api/tasks/${ids.task}/progress`, {
    method: 'PATCH',
    token: tokens.chenApi,
    body: { remainingHours: 0 },
    mcp: {
      'x-pms-mcp-tool': 'update_task_progress',
      'x-pms-mcp-contract': 'v2',
      'x-pms-mcp-confirmed': 'true',
      'idempotency-key': 'task-zero-guard-1'
    }
  });
  assert.equal(response.status, 400);
  assert.equal(response.json?.code, 'TASK_COMPLETION_FORBIDDEN');
});

test('需求草稿：创建/更新只走 draft，分页与乐观锁生效', async () => {
  const created = await mcpFull.call('create_requirement_draft', {
    title: 'MCP 需求草稿 A',
    description: '由 Agent 创建',
    priority: 'P2',
    confirm: true,
    idempotencyKey: 'req-draft-a-1'
  });
  assert.equal(created.isError, false, created.text);
  const requirement = created.structured.data.requirement;
  assert.equal(requirement.status, 'draft');
  assert.equal(requirement.proposer, '陈晨');
  assert.ok(requirement.updatedAt);

  const second = await mcpFull.call('create_requirement_draft', {
    title: 'MCP 需求草稿 B',
    description: '第二份草稿',
    confirm: true,
    idempotencyKey: 'req-draft-b-1'
  });
  assert.equal(second.isError, false, second.text);

  const pageOne = await mcpFull.call('list_requirements', { status: 'draft', q: 'MCP 需求草稿', page: 1, size: 1 });
  assert.equal(pageOne.isError, false, pageOne.text);
  assert.equal(pageOne.structured.data.items.length, 1);
  assert.equal(pageOne.structured.meta.total, 2);
  assert.equal(pageOne.structured.meta.nextPage, 2);

  const pageTwo = await mcpFull.call('list_requirements', { status: 'draft', q: 'MCP 需求草稿', page: 2, size: 1 });
  assert.equal(pageTwo.isError, false, pageTwo.text);
  assert.equal(pageTwo.structured.data.items.length, 1);
  assert.equal(pageTwo.structured.meta.nextPage, null);

  const updated = await mcpFull.call('update_requirement_draft', {
    requirementId: requirement.id,
    title: 'MCP 需求草稿 A（已更新）',
    confirm: true,
    expectedUpdatedAt: requirement.updatedAt,
    idempotencyKey: 'req-draft-a-update-1'
  });
  assert.equal(updated.isError, false, updated.text);
  assert.equal(updated.structured.data.requirement.title, 'MCP 需求草稿 A（已更新）');

  const conflict = await mcpFull.call('update_requirement_draft', {
    requirementId: requirement.id,
    title: '过期版本更新',
    confirm: true,
    expectedUpdatedAt: '2026-12-17T00:00:00.000Z',
    idempotencyKey: 'req-draft-a-update-2'
  });
  assert.equal(conflict.isError, true);
  assert.equal(errorCode(conflict), 'MCP_CONFLICT');
});

test('Issue 写入：提出人固定为令牌用户，update_issue 不能改状态', async () => {
  const created = await mcpApi.call('create_issue', {
    title: 'MCP 登记的问题',
    description: 'Agent 登记',
    projectId: ids.project,
    severity: 'P2',
    owner: '周扬',
    verifier: '顾行',
    actor: '周扬',
    confirm: true,
    idempotencyKey: 'issue-create-1'
  });
  assert.equal(created.isError, false, created.text);
  const issue = created.structured.data.issue;
  assert.equal(issue.reporter, '陈晨');
  assert.equal(issue.status, 'open');

  const current = await mcpApi.call('get_issue', { issueId: issue.id });
  assert.equal(current.isError, false, current.text);

  const updated = await mcpApi.call('update_issue', {
    issueId: issue.id,
    description: 'Agent 更新描述',
    severity: 'P3',
    status: 'closed',
    confirm: true,
    expectedUpdatedAt: current.structured.data.issue.updatedAt,
    idempotencyKey: 'issue-update-1'
  });
  assert.equal(updated.isError, false, updated.text);
  assert.equal(updated.structured.data.issue.status, 'open', 'MCP 不能通过 update_issue 改状态');
  assert.equal(updated.structured.data.issue.severity, 'P3');

  const comment = await mcpApi.call('comment_issue', {
    issueId: issue.id,
    content: 'Agent 追加评论',
    confirm: true,
    idempotencyKey: 'issue-comment-1'
  });
  assert.equal(comment.isError, false, comment.text);
});

test('Issue 验证：验证人可验证 resolved，乐观锁生效', async () => {
  const rows = await querySql('SELECT updatedAt FROM issues WHERE id = ?', ids.resolvedIssue);
  const expectedUpdatedAt = rows[0].updatedAt;
  const verified = await mcpGu.call('verify_issue', {
    issueId: ids.resolvedIssue,
    note: '联调验证通过',
    expectedUpdatedAt,
    confirm: true,
    idempotencyKey: 'issue-verify-1'
  });
  assert.equal(verified.isError, false, verified.text);
  assert.equal(verified.structured.data.issue.status, 'verified');
});

test('Issue 验证：负责人自证返回 403 MCP_ACTION_FORBIDDEN，不折叠成 scope 错误', async () => {
  const rows = await querySql('SELECT updatedAt FROM issues WHERE id = ?', ids.selfVerifyIssue);
  const selfVerified = await mcpZhou.call('verify_issue', {
    issueId: ids.selfVerifyIssue,
    note: '负责人自证',
    expectedUpdatedAt: rows[0].updatedAt,
    confirm: true,
    idempotencyKey: 'issue-self-verify-1'
  });
  assert.equal(selfVerified.isError, true, selfVerified.text);
  assert.equal(errorCode(selfVerified), 'MCP_ACTION_FORBIDDEN');
  assert.equal(selfVerified.structured.error.httpStatus, 403);
  assert.equal(selfVerified.structured.error.businessCode, 'ISSUE_FORBIDDEN');
});

test('审计 fail-closed：mcpToolCalls 不可写时写操作被拒绝', async () => {
  await execSql('ALTER TABLE mcpToolCalls RENAME TO mcpToolCallsBak');
  try {
    const result = await openClient({ PMS_MCP_TOKEN: tokens.chenApi }).then(async (client) => {
      try {
        return await client.call('create_issue', {
          title: '审计不可用时的写入',
          description: '应被拒绝',
          projectId: ids.project,
          confirm: true,
          idempotencyKey: 'audit-fail-1'
        });
      } finally {
        client.close();
      }
    });
    assert.equal(result.isError, true);
    assert.equal(errorCode(result), 'MCP_AUDIT_UNAVAILABLE');
    assert.equal(result.structured.error.httpStatus, 500);
  } finally {
    await execSql('ALTER TABLE mcpToolCallsBak RENAME TO mcpToolCalls');
  }
  const issues = await querySql("SELECT COUNT(*) AS count FROM issues WHERE title = '审计不可用时的写入'");
  assert.equal(Number(issues[0].count), 0, '审计失败时业务写入必须回滚');
});

test('服务令牌：只读可用，写工具 403 MCP_ACTION_FORBIDDEN', async () => {
  const serviceToken = fs.readFileSync(path.join(DATA_DIR, 'mcp-service-token'), 'utf8').trim();
  assert.match(serviceToken, /^pms_svc_/);
  const client = await openClient({ PMS_MCP_TOKEN: serviceToken });
  try {
    const read = await client.call('list_projects', { page: 1, size: 5 });
    assert.equal(read.isError, false, read.text);
    const write = await client.call('create_issue', {
      title: '服务令牌写入',
      description: '应被拒绝',
      projectId: ids.project,
      confirm: true,
      idempotencyKey: 'service-write-1'
    });
    assert.equal(write.isError, true);
    assert.equal(errorCode(write), 'MCP_ACTION_FORBIDDEN');
    assert.equal(write.structured.error.httpStatus, 403);
  } finally {
    client.close();
  }
});

test('服务令牌服务端只读：绕过 MCP 客户端直接 HTTP 写也 403 TOKEN_READONLY', async () => {
  const serviceToken = fs.readFileSync(path.join(DATA_DIR, 'mcp-service-token'), 'utf8').trim();
  const response = await tokenApi('/api/issues', {
    method: 'POST',
    token: serviceToken,
    body: { title: '服务令牌直写', description: '必须被服务端拦截', type: 'risk', severity: 'P2', owner: '周扬' },
    mcp: {
      'x-pms-mcp-tool': 'create_issue',
      'x-pms-mcp-contract': 'v2',
      'x-pms-mcp-confirmed': 'true',
      'idempotency-key': 'service-http-write-1'
    }
  });
  assert.equal(response.status, 403, JSON.stringify(response.json));
  assert.equal(response.json?.code, 'TOKEN_READONLY');
});

test('Issue 字段级权限：负责人仅改描述/严重度，改 owner/verifier 需 test_lead/项目负责人', async () => {
  const now = new Date().toISOString();
  await execSql(`
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, dueDate,
      resolution, resolvedAt, createdAt, updatedAt)
    VALUES ('MCP-PERM-1', ${ids.project}, '权限矩阵样例', '初始描述', 'bug', 'P2', 'open', '陈晨', '周扬',
      '2026-12-30', '', NULL, '${now}', '${now}');
  `);
  const issueId = Number((await querySql("SELECT id FROM issues WHERE code = 'MCP-PERM-1'"))[0].id);

  await withUser('陈晨', async () => {
    const description = await api(`/api/issues/${issueId}`, { method: 'PATCH', body: { description: '负责人改描述' } });
    assert.equal(description.status, 200, JSON.stringify(description.json));
    const severity = await api(`/api/issues/${issueId}`, { method: 'PATCH', body: { severity: 'P3' } });
    assert.equal(severity.status, 200, JSON.stringify(severity.json));
    const title = await api(`/api/issues/${issueId}`, { method: 'PATCH', body: { title: '负责人越权改标题' } });
    assert.equal(title.status, 403, JSON.stringify(title.json));
    const owner = await api(`/api/issues/${issueId}`, { method: 'PATCH', body: { owner: '周扬' } });
    assert.equal(owner.status, 403, '提出人/普通负责人不能改负责人');
  });

  await withUser('顾行', async () => {
    const assigned = await api(`/api/issues/${issueId}`, { method: 'PATCH', body: { owner: '周扬' } });
    assert.equal(assigned.status, 200, JSON.stringify(assigned.json));
    assert.equal(assigned.json.issue.owner, '周扬');
  });

  await withUser('周扬', async () => {
    const verifier = await api(`/api/issues/${issueId}`, { method: 'PATCH', body: { verifier: '顾行' } });
    assert.equal(verifier.status, 200, JSON.stringify(verifier.json));
    // 旧 PATCH status 保留兼容映射：open → resolved 非法迁移 409 并提示 transition
    const status = await api(`/api/issues/${issueId}`, { method: 'PATCH', body: { status: 'resolved' } });
    assert.equal(status.status, 409, JSON.stringify(status.json));
    assert.equal(status.json.code, 'ISSUE_STATUS_CONFLICT');
    assert.match(status.json.message, /transition/);
    const removed = await api(`/api/issues/${issueId}`, { method: 'DELETE' });
    assert.equal(removed.status, 405, JSON.stringify(removed.json));
    assert.equal(removed.json.code, 'ISSUE_DELETE_DISABLED');
  });
});

test('任务有 pending 验收：PATCH progress 返回 409 TASK_ACCEPTANCE_PENDING', async () => {
  const now = new Date().toISOString();
  await execSql(
    `INSERT INTO taskAcceptances (taskId, applicant, result, reason, appliedAt)
     VALUES (${ids.task}, '陈晨', 'pending', '', '${now}')`
  );
  try {
    const rows = await querySql('SELECT updatedAt FROM tasks WHERE id = ?', ids.task);
    const response = await tokenApi(`/api/tasks/${ids.task}/progress`, {
      method: 'PATCH',
      token: tokens.chenApi,
      body: { remainingHours: 6, expectedUpdatedAt: rows[0].updatedAt },
      mcp: {
        'x-pms-mcp-tool': 'update_task_progress',
        'x-pms-mcp-contract': 'v2',
        'x-pms-mcp-confirmed': 'true',
        'idempotency-key': 'task-pending-acceptance-1',
        'x-pms-mcp-require-version': '1'
      }
    });
    assert.equal(response.status, 409, JSON.stringify(response.json));
    assert.equal(response.json?.code, 'TASK_ACCEPTANCE_PENDING');
  } finally {
    await execSql(`DELETE FROM taskAcceptances WHERE taskId = ${ids.task} AND result = 'pending'`);
  }
});

test('审计签名：裸头验签失败降级为 http:METHOD，MCP 客户端签名可正常记录', async () => {
  const response = await tokenApi('/api/session', {
    token: tokens.chenApi,
    mcp: {
      'x-pms-mcp-tool': 'get_my_workspace',
      'x-pms-mcp-request-id': 'forged-audit-1',
      'x-pms-mcp-args-digest': 'forged-digest'
    }
  });
  assert.equal(response.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const forged = await querySql("SELECT toolName FROM mcpToolCalls WHERE requestId = 'forged-audit-1'");
  assert.equal(forged.length, 1);
  assert.equal(forged[0].toolName, 'http:GET /api/session');

  const signed = await querySql("SELECT COUNT(*) AS count FROM mcpToolCalls WHERE toolName = 'list_projects'");
  assert.ok(Number(signed[0].count) >= 1, 'MCP 客户端必须携带有效签名，审计保留真实工具名');
});

test('契约参数：keyword/departmentId、overdue、links depth/types、board includeSub/metricsOnly', async () => {
  const projects = await mcpFull.call('list_projects', { keyword: 'MCP', page: 1, size: 5 });
  assert.equal(projects.isError, false, projects.text);
  assert.ok(projects.structured.data.items.some((item) => Number(item.id) === ids.project));

  const requirements = await mcpFull.call('list_requirements', { keyword: 'MCP 需求草稿', page: 1, size: 5 });
  assert.equal(requirements.isError, false, requirements.text);

  const issues = await mcpFull.call('list_issues', { projectId: ids.project, overdue: false, page: 1, size: 5 });
  assert.equal(issues.isError, false, issues.text);

  const task = await mcpFull.call('get_task', { taskId: ids.task });
  assert.equal(task.isError, false, task.text);
  assert.ok(Array.isArray(task.structured.data.milestones));
  assert.ok('acceptance' in task.structured.data);
  assert.ok(Array.isArray(task.structured.data.recentDailyReports));

  const links = await mcpFull.call('get_entity_links', {
    type: 'project',
    id: ids.project,
    depth: 1,
    types: 'issue',
    page: 1,
    size: 5
  });
  assert.equal(links.isError, false, links.text);
  assert.ok(Array.isArray(links.structured.data.links));

  const board = await mcpAdmin.call('get_department_board', { includeSub: false, metricsOnly: true });
  assert.equal(board.isError, false, board.text);
  assert.deepEqual(board.structured.data.projects, []);

  const releases = await mcpAdmin.call('list_upgrade_releases', { channel: 'stable', page: 1, size: 5 });
  assert.equal(releases.isError, false, releases.text);
  assert.ok(Array.isArray(releases.structured.data.items));
});

test('开关回滚：PMS_MCP_TOOLS_V2=0 只注册 4 个工具', async () => {
  const legacy = await openClient({ PMS_MCP_TOKEN: tokens.chen, PMS_MCP_TOOLS_V2: '0' });
  try {
    const tools = await legacy.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ['create_issue', 'get_my_workspace', 'get_project', 'list_my_tasks']
    );
    const missing = await legacy.call('list_requirements', {});
    assert.equal(missing.isError, true, 'V2 关闭时新工具不可调用');
    assert.match(missing.text, /not found|unknown|不存在/i);
  } finally {
    legacy.close();
  }
});

test('开关回滚：PMS_MCP_WRITE=0 时写工具返回 MCP_ACTION_FORBIDDEN', async () => {
  const readOnly = await openClient({ PMS_MCP_TOKEN: tokens.chen, PMS_MCP_WRITE: '0' });
  try {
    const result = await readOnly.call('create_issue', {
      title: '写开关关闭',
      description: '应被拒绝',
      projectId: ids.project,
      confirm: true,
      idempotencyKey: 'write-off-1'
    });
    assert.equal(result.isError, true);
    assert.equal(errorCode(result), 'MCP_ACTION_FORBIDDEN');
    assert.equal(result.structured.error.httpStatus, 403);

    const draft = await readOnly.call('create_requirement_draft', {
      title: '写开关关闭-需求',
      confirm: true,
      idempotencyKey: 'write-off-2'
    });
    assert.equal(draft.isError, true);
    assert.equal(errorCode(draft), 'MCP_ACTION_FORBIDDEN');
  } finally {
    readOnly.close();
  }
});

test('服务端开关：V2=0 时新工具 404 MCP_FEATURE_DISABLED，legacy 工具可用', async () => {
  await restartServer({ PMS_MCP_TOOLS_V2: '0' });
  try {
    const blocked = await tokenApi('/api/requirements', {
      token: tokens.chen,
      mcp: { 'x-pms-mcp-tool': 'list_requirements', 'x-pms-mcp-contract': 'v2' }
    });
    assert.equal(blocked.status, 404);
    assert.equal(blocked.json?.code, 'MCP_FEATURE_DISABLED');

    const workspace = await tokenApi('/api/session', {
      token: tokens.chen,
      mcp: { 'x-pms-mcp-tool': 'get_my_workspace', 'x-pms-mcp-contract': 'v2' }
    });
    assert.equal(workspace.status, 200);
  } finally {
    await restartServer();
  }
});

