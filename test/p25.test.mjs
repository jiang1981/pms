import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P2.5 临时工作区（契约 pms-workspace-contract）集成测试：
 * - 创建 → 克隆 → 列文件 → 检索 → 读 → 写设计稿 → submit_design → 草稿可见 → 销毁；
 * - 越权路径、仓库不在 allowlist、分支限制、超配额、TTL 清理、服务重启对账、开关关闭 404；
 * - 迁移 schemaMeta p2.5.*、低权限服务账号、回滚/清理脚本；
 * - 全程走真实 HTTP + 每用户 pms_pat_ 令牌 + stdio MCP 进程，不直连 SQLite。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_P25_TEST_PORT || 3426);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p25-data-'));
const WORKSPACE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p25-ws-'));
const MIRROR_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p25-mirror-'));
const GIT_SRC = path.join(DATA_DIR, 'git-src');
const MIRROR_REPO = path.join(MIRROR_ROOT, 'demo.git');

const BASE_ENV = {
  PMS_P25_WORKSPACE: '1',
  PMS_WORKSPACE_ROOT: WORKSPACE_ROOT,
  PMS_WORKSPACE_REPO_MIRROR_DIR: MIRROR_ROOT,
  PMS_WORKSPACE_SCAN_MS: '700',
  PMS_WORKSPACE_CLONE_TIMEOUT_MS: '20000'
};

let child = null;
const cookies = new Map();
let csrfToken = '';
const passwordCache = new Map();
const sessions = new Map();
const tokens = {};
const clients = [];
const ids = { requirement: null, project: null };
const commits = { main: '', dev: '' };
let jobId = '';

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
  return { status: response.status, json: await response.json().catch(() => null) };
}

function mcpWriteHeaders(tool) {
  return {
    'x-pms-mcp-tool': tool,
    'x-pms-mcp-contract': 'v2',
    'x-pms-mcp-confirmed': 'true',
    'idempotency-key': crypto.randomUUID()
  };
}

function mcpReadHeaders(tool) {
  return { 'x-pms-mcp-tool': tool, 'x-pms-mcp-contract': 'v2' };
}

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
  return { status: response.status, json: await response.json().catch(() => null) };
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
      ...BASE_ENV,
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

async function waitFor(check, { timeoutMs = 12000, intervalMs = 200 } = {}) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeoutMs) {
    last = await check();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('等待条件超时');
}

/* ------------------------------ MCP stdio 客户端 ------------------------------ */

class McpClient {
  constructor(env) {
    this.child = spawn(process.execPath, ['mcp-server/dist/index.js'], {
      cwd: ROOT,
      env: { ...process.env, PMS_API_BASE_URL: BASE, PMS_MCP_TIMEOUT_MS: '20000', PMS_DATA_DIR: DATA_DIR, ...env },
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
      }, 25000);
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
      clientInfo: { name: 'pms-p25-test', version: '1.0.0' }
    });
    this.notify('notifications/initialized', {});
  }

  async listTools() {
    const result = await this.request('tools/list', {});
    return result.tools || [];
  }

  async call(name, args = {}) {
    const result = await this.request('tools/call', { name, arguments: args });
    return {
      structured: result.structuredContent || {},
      isError: result.isError === true,
      text: (result.content || []).map((item) => item.text || '').join('\n')
    };
  }

  close() {
    if (this.child.exitCode === null) this.child.kill('SIGTERM');
  }
}

async function openClient(token) {
  const client = new McpClient({ PMS_MCP_TOKEN: token });
  await client.initialize();
  return client;
}

function toolErrorCode(result) {
  return result.structured?.error?.code || '';
}

function writeArgs(extra = {}) {
  return { confirm: true, idempotencyKey: crypto.randomUUID(), ...extra };
}

/* ------------------------------ 数据准备 ------------------------------ */

function git(args, cwd) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'P25 Test',
      GIT_AUTHOR_EMAIL: 'p25@example.com',
      GIT_COMMITTER_NAME: 'P25 Test',
      GIT_COMMITTER_EMAIL: 'p25@example.com',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0'
    }
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function prepareGitRepo() {
  fs.mkdirSync(path.join(GIT_SRC, 'src'), { recursive: true });
  fs.writeFileSync(path.join(GIT_SRC, 'README.md'), '# Demo Repo\n\nP25 workspace fixture.\n');
  fs.writeFileSync(
    path.join(GIT_SRC, 'src', 'app.ts'),
    'export const PMS_SEARCH_TOKEN = "needle-42";\nexport function ping() { return PMS_SEARCH_TOKEN; }\n'
  );
  fs.writeFileSync(path.join(GIT_SRC, '.env'), 'DB_PASSWORD=should-never-be-read\n');
  fs.writeFileSync(path.join(GIT_SRC, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02]));
  fs.symlinkSync('../../outside-secret.txt', path.join(GIT_SRC, 'link-out.txt'));
  git(['init', '-b', 'main'], GIT_SRC);
  git(['add', '.'], GIT_SRC);
  git(['commit', '-m', 'main fixture'], GIT_SRC);
  commits.main = git(['rev-parse', 'HEAD'], GIT_SRC);
  git(['checkout', '-b', 'dev'], GIT_SRC);
  fs.appendFileSync(path.join(GIT_SRC, 'src', 'app.ts'), 'export const BRANCH_MARKER = "dev";\n');
  git(['add', '.'], GIT_SRC);
  git(['commit', '-m', 'dev fixture'], GIT_SRC);
  commits.dev = git(['rev-parse', 'HEAD'], GIT_SRC);
  git(['checkout', 'main'], GIT_SRC);
  git(['clone', '--bare', GIT_SRC, MIRROR_REPO], MIRROR_ROOT);
}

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

let mcpChen = null;
let mcpChenB = null;
let mcpChenC = null;
let mcpZhou = null;

test.before(async () => {
  if (!fs.existsSync(path.join(ROOT, 'mcp-server', 'dist', 'index.js'))) {
    const build = spawnSync('npm', ['run', 'build'], { cwd: path.join(ROOT, 'mcp-server'), encoding: 'utf8' });
    assert.equal(build.status, 0, `mcp-server 构建失败：${build.stderr || build.stdout}`);
  }
  prepareGitRepo();

  spawnServer();
  await waitForHealth();

  const admin = parseCredentials().get('林一');
  await loginAs(admin.username, admin.password);
  passwordCache.set('林一', passwordCache.get(admin.username));

  const now = new Date().toISOString();
  await execSql(`
    INSERT INTO requirements (code, title, description, category, priority, source, proposer,
      businessValue, acceptanceCriteria, status, createdAt, updatedAt)
    VALUES ('REQ-P25-1', 'P2.5 临时工作区联调', '联调需求草稿', '业务需求', 'P2', '内部提出', '陈晨',
      '', '', 'draft', '${now}', '${now}');
    INSERT INTO projects (code, name, description, goal, owner, status, priority, startDate, endDate, createdAt, updatedAt)
    VALUES ('P25-P1', '临时工作区测试项目', '', '', '周扬', 'in_progress', 'P1', '2026-01-01', '2026-12-31', '${now}', '${now}');
    INSERT INTO requirements (code, title, description, category, priority, source, proposer,
      businessValue, acceptanceCriteria, status, createdAt, updatedAt)
    VALUES ('REQ-P25-2', 'P2.5 他人草稿需求', '由陈晨提出，周扬提交设计稿', '业务需求', 'P2', '内部提出', '陈晨',
      '', '', 'draft', '${now}', '${now}');
    UPDATE requirements SET projectId = (SELECT id FROM projects WHERE code = 'P25-P1') WHERE code IN ('REQ-P25-1','REQ-P25-2');
  `);
  const memberRows = await querySql("SELECT id, name FROM systemUsers WHERE name IN ('陈晨','周扬')");
  const memberIds = new Map(memberRows.map((row) => [row.name, Number(row.id)]));
  await execSql(`
    INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
    SELECT id, ${memberIds.get('陈晨')}, '陈晨', 'member', '系统', '${now}', '${now}' FROM projects WHERE code = 'P25-P1';
    INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
    SELECT id, ${memberIds.get('周扬')}, '周扬', 'owner', '系统', '${now}', '${now}' FROM projects WHERE code = 'P25-P1';
  `);
  const requirement = (await querySql("SELECT id FROM requirements WHERE code = 'REQ-P25-1'"))[0];
  const requirement2 = (await querySql("SELECT id FROM requirements WHERE code = 'REQ-P25-2'"))[0];
  const project = (await querySql("SELECT id FROM projects WHERE code = 'P25-P1'"))[0];
  ids.requirement = Number(requirement.id);
  ids.requirement2 = Number(requirement2.id);
  ids.project = Number(project.id);

  const mirrorUrl = `file://${MIRROR_REPO}`;
  await execSql(`
    INSERT INTO codeRepositories (key, name, url, defaultBranch, allowedBranches, authMode, authRef, mirrorPath, maxSizeMb, enabled, createdAt, updatedAt)
    VALUES ('demo', '演示仓库', '${mirrorUrl}', 'main', '["main","dev"]', 'none', '', '${MIRROR_REPO}', 2048, 1, '${now}', '${now}');
  `);

  tokens.chen = await issueToken('陈晨', 'p25-chen-main', [
    'workspace:read',
    'workspace:write',
    'requirement:read',
    'requirement:write'
  ]);
  tokens.chenB = await issueToken('陈晨', 'p25-chen-negative', ['workspace:read', 'workspace:write']);
  tokens.chenC = await issueToken('陈晨', 'p25-chen-lifecycle', ['workspace:read', 'workspace:write']);
  tokens.zhou = await issueToken('周扬', 'p25-zhou', ['workspace:read', 'workspace:write']);

  mcpChen = await openClient(tokens.chen);
  mcpChenB = await openClient(tokens.chenB);
  mcpChenC = await openClient(tokens.chenC);
  mcpZhou = await openClient(tokens.zhou);
});

test.after(async () => {
  for (const client of clients) {
    try {
      client.close();
    } catch {
      /* 忽略关闭错误 */
    }
  }
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  forceRemove(DATA_DIR);
  forceRemove(WORKSPACE_ROOT);
  forceRemove(MIRROR_ROOT);
});

function forceRemove(target) {
  if (!fs.existsSync(target)) return;
  const chmodWalk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) chmodWalk(absolute);
        fs.chmodSync(absolute, entry.isDirectory() ? 0o700 : 0o600);
      } catch {
        /* 尽力而为 */
      }
    }
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      /* 尽力而为 */
    }
  };
  chmodWalk(target);
  fs.rmSync(target, { recursive: true, force: true });
}

/* ------------------------------ 用例 ------------------------------ */

test('工具目录包含 10 个临时工作区工具', async () => {
  const names = (await mcpChen.listTools()).map((tool) => tool.name);
  for (const name of [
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
  ]) {
    assert.ok(names.includes(name), `缺少工具 ${name}`);
  }
});

test('创建 → 克隆 → 列文件 → 检索 → 读文件', async () => {
  const listed = await mcpChen.call('list_repositories');
  assert.equal(listed.isError, false, listed.text);
  assert.ok(listed.structured.data.repositories.some((repo) => repo.key === 'demo'));

  const created = await mcpChen.call(
    'create_workspace',
    writeArgs({ requirementId: ids.requirement, repoKey: 'demo', branch: 'main' })
  );
  assert.equal(created.isError, false, created.text);
  const job = created.structured.data.job;
  assert.equal(job.status, 'queued');
  assert.ok(job.expiresAt);
  assert.ok(job.remainingSeconds > 55 * 60);
  jobId = job.jobId;

  const dir = path.join(WORKSPACE_ROOT, jobId);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700, '任务目录必须是 0700');
  assert.ok(fs.existsSync(path.join(dir, 'design')));

  const cloned = await mcpChen.call('clone_repo', writeArgs({ jobId, repoKey: 'demo', branch: 'main' }));
  assert.equal(cloned.isError, false, cloned.text);
  assert.equal(cloned.structured.data.commit, commits.main);
  assert.ok(cloned.structured.data.fileCount > 0);

  const files = await mcpChen.call('list_files', { jobId, path: 'repo', depth: 2 });
  assert.equal(files.isError, false, files.text);
  const paths = files.structured.data.entries.map((entry) => entry.path);
  assert.ok(paths.includes('repo/README.md'));
  assert.ok(paths.includes('repo/src/app.ts'));
  assert.ok(!paths.some((item) => item.includes('.git/')), '不应列出 .git');

  const searched = await mcpChen.call('search_code', { jobId, query: 'PMS_SEARCH_TOKEN' });
  assert.equal(searched.isError, false, searched.text);
  assert.ok(searched.structured.data.matches.some((match) => match.path === 'repo/src/app.ts'));

  const read = await mcpChen.call('read_file', { jobId, path: 'repo/src/app.ts' });
  assert.equal(read.isError, false, read.text);
  assert.match(read.structured.data.content, /needle-42/);
  assert.equal(read.structured.data.encoding, 'utf-8');
});

test('写设计稿 → submit_design → 需求草稿可见', async () => {
  const content = '# 设计说明\n\n临时工作区产出的接口草案。\n';
  const written = await mcpChen.call(
    'write_file',
    writeArgs({ jobId, path: 'design/design.md', content })
  );
  assert.equal(written.isError, false, written.text);
  const expectedSha = crypto.createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex');
  assert.equal(written.structured.data.sha256, expectedSha);
  assert.equal(written.structured.data.size, Buffer.byteLength(content));

  const duplicated = await mcpChen.call(
    'write_file',
    writeArgs({ jobId, path: 'design/design.md', content: '重复创建' })
  );
  assert.equal(duplicated.isError, true);
  assert.equal(toolErrorCode(duplicated), 'MCP_CONFLICT');

  const escapedWrite = await mcpChen.call(
    'write_file',
    writeArgs({ jobId, path: 'repo/hack.md', content: '不该写进仓库' })
  );
  assert.equal(escapedWrite.isError, true);
  assert.equal(toolErrorCode(escapedWrite), 'MCP_ACTION_FORBIDDEN');
  assert.equal(escapedWrite.structured.error.businessCode, 'PATH_ESCAPE');

  const submitted = await mcpChen.call(
    'submit_design',
    writeArgs({
      jobId,
      title: '临时工作区设计稿',
      summary: '接口草案与页面草图',
      artifactPaths: ['design/design.md']
    })
  );
  assert.equal(submitted.isError, false, submitted.text);
  const data = submitted.structured.data;
  assert.equal(data.draft, true);
  assert.equal(data.requirementId, ids.requirement);
  assert.equal(data.attachments.length, 1);
  assert.equal(data.attachments[0].sha256, expectedSha);

  const requirement = (await querySql('SELECT status, proposer FROM requirements WHERE id = ?', ids.requirement))[0];
  assert.equal(requirement.status, 'draft', 'submit_design 不能把需求提交评审');
  assert.equal(requirement.proposer, '陈晨');

  const notes = await withUser('陈晨', async () => api(`/api/requirements/${ids.requirement}/notes`));
  assert.equal(notes.status, 200);
  assert.ok(notes.json.notes.length >= 1);
  const attachment = notes.json.notes[0].attachments?.[0];
  assert.ok(attachment, '需求草稿应能看到设计稿附件');
  assert.equal(attachment.name, 'design.md');

  const artifacts = await querySql('SELECT status, sha256, storagePath FROM workspaceArtifacts WHERE jobId = (SELECT id FROM workspaceJobs WHERE jobKey = ?)', jobId);
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].status, 'submitted');
  assert.equal(artifacts[0].sha256, expectedSha);
  assert.match(artifacts[0].storagePath, /^uploads\//);

  const events = await querySql(
    "SELECT type, payload FROM activityEvents WHERE type = 'requirement.design_submitted' AND scopeId = ?",
    String(ids.requirement)
  );
  assert.ok(events.length >= 1);
  assert.match(events[0].payload, /design\.md|sha256/);

  const audit = await querySql(
    "SELECT action FROM systemAuditLogs WHERE action = 'workspace_submit_design' ORDER BY id DESC LIMIT 1"
  );
  assert.ok(audit.length === 1);
});

test('B1/B3：项目成员为他人 draft 需求提交设计稿，不产生孤儿草稿且审计可串联', async () => {
  const created = await mcpZhou.call(
    'create_workspace',
    writeArgs({ requirementId: ids.requirement2, repoKey: 'demo', branch: 'main' })
  );
  assert.equal(created.isError, false, created.text);
  const jobId2 = created.structured.data.job.jobId;

  const cloned = await mcpZhou.call('clone_repo', writeArgs({ jobId: jobId2, repoKey: 'demo', branch: 'main' }));
  assert.equal(cloned.isError, false, cloned.text);
  const written = await mcpZhou.call(
    'write_file',
    writeArgs({ jobId: jobId2, path: 'design/design.md', content: '# 他人草稿设计\n\n由项目成员追加。\n' })
  );
  assert.equal(written.isError, false, written.text);

  const submitted = await mcpZhou.call(
    'submit_design',
    writeArgs({
      jobId: jobId2,
      title: '他人草稿设计稿',
      summary: '追加到原需求草稿',
      artifactPaths: ['design/design.md']
    })
  );
  assert.equal(submitted.isError, false, submitted.text);
  const data = submitted.structured.data;
  assert.equal(data.requirementId, ids.requirement2, '设计稿必须追加到原需求，不能另建草稿');
  assert.equal(data.created, false);
  assert.equal(data.draft, true);
  assert.ok(data.attachments[0].artifactId, '产物需返回 artifactId 供审计串联');

  const requirement = (
    await querySql('SELECT projectId, proposer, status FROM requirements WHERE id = ?', ids.requirement2)
  )[0];
  assert.equal(Number(requirement.projectId), ids.project, '原需求项目归属必须保留');
  assert.equal(requirement.proposer, '陈晨');
  assert.equal(requirement.status, 'draft');
  const orphans = await querySql(
    "SELECT COUNT(*) AS count FROM requirements WHERE source = 'agent_workspace' AND projectId IS NULL"
  );
  assert.equal(Number(orphans[0].count), 0, '不能产生 projectId=null 的孤儿草稿');

  const notes = await withUser('陈晨', async () => api(`/api/requirements/${ids.requirement2}/notes`));
  assert.equal(notes.status, 200);
  assert.ok(notes.json.notes.length >= 1, '原需求应能看到成员提交的设计稿附件');

  await new Promise((resolve) => setTimeout(resolve, 150));
  const jobRow = (await querySql('SELECT requestId FROM workspaceJobs WHERE jobKey = ?', jobId2))[0];
  assert.ok(jobRow.requestId, 'workspaceJobs.requestId 必须记录 MCP 请求 ID');
  const createAudit = (
    await querySql(
      "SELECT requestId, jobId, entityType, entityId FROM mcpToolCalls WHERE toolName = 'create_workspace' AND jobId = ? ORDER BY id DESC LIMIT 1",
      jobId2
    )
  )[0];
  assert.ok(createAudit, 'create_workspace 审计需带 jobId');
  assert.equal(createAudit.requestId, jobRow.requestId, '请求 ID 必须同源，可按 requestId 串联');
  assert.equal(createAudit.entityType, 'job');
  assert.equal(createAudit.entityId, jobId2);

  const submitAudit = (
    await querySql(
      "SELECT jobId, artifactId, entityType, entityId FROM mcpToolCalls WHERE toolName = 'submit_design' AND jobId = ? ORDER BY id DESC LIMIT 1",
      jobId2
    )
  )[0];
  assert.ok(submitAudit, 'submit_design 审计需带 artifactId');
  assert.equal(Number(submitAudit.artifactId), Number(data.attachments[0].artifactId));
  assert.equal(submitAudit.entityType, 'artifact');
  assert.equal(submitAudit.entityId, String(data.attachments[0].artifactId));
});

test('越权、路径穿越、密钥/二进制/符号链接与任务归属', async () => {
  const otherUser = await tokenApi(`/api/workspaces/${jobId}`, {
    token: tokens.zhou,
    mcp: mcpReadHeaders('get_workspace')
  });
  assert.equal(otherUser.status, 404);
  assert.equal(otherUser.json.code, 'WORKSPACE_NOT_FOUND');

  const escape = await tokenApi(
    `/api/workspaces/${jobId}/file?path=${encodeURIComponent('../../etc/passwd')}`,
    { token: tokens.chenB, mcp: mcpReadHeaders('read_file') }
  );
  assert.equal(escape.status, 403);
  assert.equal(escape.json.code, 'PATH_ESCAPE');

  const secret = await tokenApi(
    `/api/workspaces/${jobId}/file?path=${encodeURIComponent('repo/.env')}`,
    { token: tokens.chenB, mcp: mcpReadHeaders('read_file') }
  );
  assert.equal(secret.status, 403);
  assert.equal(secret.json.code, 'PATH_ESCAPE');

  const symlink = await tokenApi(
    `/api/workspaces/${jobId}/file?path=${encodeURIComponent('repo/link-out.txt')}`,
    { token: tokens.chenB, mcp: mcpReadHeaders('read_file') }
  );
  assert.equal(symlink.status, 403);
  assert.equal(symlink.json.code, 'PATH_ESCAPE');

  const binary = await tokenApi(
    `/api/workspaces/${jobId}/file?path=${encodeURIComponent('repo/logo.png')}`,
    { token: tokens.chenB, mcp: mcpReadHeaders('read_file') }
  );
  assert.equal(binary.status, 415);
  assert.equal(binary.json.code, 'BINARY_FILE');

  const binaryTool = await mcpChen.call('read_file', { jobId, path: 'repo/logo.png' });
  assert.equal(binaryTool.isError, true, binaryTool.text);
  assert.equal(toolErrorCode(binaryTool), 'MCP_VALIDATION_ERROR');
  assert.equal(binaryTool.structured.error.businessCode, 'BINARY_FILE');
  assert.equal(binaryTool.structured.error.httpStatus, 415);

  const badRepo = await tokenApi('/api/workspaces', {
    method: 'POST',
    token: tokens.chenB,
    body: { requirementId: ids.requirement, repoKey: 'not-allowed', branch: 'main' },
    mcp: mcpWriteHeaders('create_workspace')
  });
  assert.equal(badRepo.status, 403);
  assert.equal(badRepo.json.code, 'REPO_NOT_ALLOWED');

  const badTtl = await tokenApi('/api/workspaces', {
    method: 'POST',
    token: tokens.chenB,
    body: { requirementId: ids.requirement, repoKey: 'demo', branch: 'main', ttlMinutes: 5 },
    mcp: mcpWriteHeaders('create_workspace')
  });
  assert.equal(badTtl.status, 400);
  assert.equal(badTtl.json.code, 'WORKSPACE_TTL_INVALID');
});

test('分支不在允许列表被拒绝；销毁后目录删除', async () => {
  // 每用户只允许 1 个活跃工作区：先销毁主任务，再用同一身份验证分支限制
  const mainDestroy = await mcpChen.call('destroy_workspace', writeArgs({ jobId }));
  assert.equal(mainDestroy.isError, false, mainDestroy.text);
  assert.equal(fs.existsSync(path.join(WORKSPACE_ROOT, jobId)), false);

  const created = await mcpChenB.call(
    'create_workspace',
    writeArgs({ requirementId: ids.requirement, repoKey: 'demo', branch: 'main' })
  );
  assert.equal(created.isError, false, created.text);
  const secondJob = created.structured.data.job.jobId;

  const badBranch = await mcpChenB.call('clone_repo', writeArgs({ jobId: secondJob, repoKey: 'demo', branch: 'release-x' }));
  assert.equal(badBranch.isError, true);
  assert.equal(toolErrorCode(badBranch), 'MCP_VALIDATION_ERROR');

  const destroyed = await mcpChenB.call('destroy_workspace', writeArgs({ jobId: secondJob }));
  assert.equal(destroyed.isError, false, destroyed.text);
  assert.equal(destroyed.structured.data.destroyed, true);
  assert.equal(fs.existsSync(path.join(WORKSPACE_ROOT, secondJob)), false);

  const afterDestroy = await mcpChenB.call('get_workspace', { jobId: secondJob });
  assert.equal(afterDestroy.isError, false);
  assert.equal(afterDestroy.structured.data.job.status, 'destroyed');
});

test('TTL 到期强杀、服务重启恢复与孤儿目录对账', async () => {
  const alive = await mcpChenC.call(
    'create_workspace',
    writeArgs({ requirementId: ids.requirement, repoKey: 'demo', branch: 'main' })
  );
  assert.equal(alive.isError, false, alive.text);
  const expiredJob = alive.structured.data.job.jobId;
  await execSql(
    `UPDATE workspaceJobs SET expiresAt = '${new Date(Date.now() - 60000).toISOString()}' WHERE jobKey = '${expiredJob}'`
  );
  const expiredRow = await waitFor(async () => {
    const rows = await querySql('SELECT status FROM workspaceJobs WHERE jobKey = ?', expiredJob);
    return rows[0]?.status === 'expired' ? rows[0] : null;
  });
  assert.equal(expiredRow.status, 'expired');
  assert.equal(fs.existsSync(path.join(WORKSPACE_ROOT, expiredJob)), false, 'TTL 到期必须删除目录');
  const expiredAudit = await querySql(
    "SELECT action, actor FROM systemAuditLogs WHERE action = 'workspace_expired' ORDER BY id DESC LIMIT 1"
  );
  assert.equal(expiredAudit.length, 1);
  assert.equal(expiredAudit[0].actor, 'service:workspace');

  const survivor = await mcpChenC.call(
    'create_workspace',
    writeArgs({ requirementId: ids.requirement, repoKey: 'demo', branch: 'main' })
  );
  assert.equal(survivor.isError, false, survivor.text);
  const survivorJob = survivor.structured.data.job.jobId;

  // 孤儿目录：DB 无任务且超过 1 小时
  const orphan = path.join(WORKSPACE_ROOT, 'ORPHAN-P25');
  fs.mkdirSync(orphan, { mode: 0o700 });
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  fs.utimesSync(orphan, old, old);

  await restartServer();
  const survivorState = await mcpChenC.call('get_workspace', { jobId: survivorJob });
  assert.equal(survivorState.isError, false, survivorState.text);
  assert.equal(survivorState.structured.data.job.status, 'queued');
  assert.ok(fs.existsSync(path.join(WORKSPACE_ROOT, survivorJob)), '重启后活跃任务目录应保留');
  assert.equal(fs.existsSync(orphan), false, '重启对账应清理孤儿目录');
  const orphanAudit = await querySql(
    "SELECT action FROM systemAuditLogs WHERE action = 'workspace_orphan_cleanup' ORDER BY id DESC LIMIT 1"
  );
  assert.equal(orphanAudit.length, 1);

  // DB 活跃但目录缺失 → failed
  fs.rmSync(path.join(WORKSPACE_ROOT, survivorJob), { recursive: true, force: true });
  await restartServer();
  const missing = await mcpChenC.call('get_workspace', { jobId: survivorJob });
  assert.equal(missing.isError, false, missing.text);
  assert.equal(missing.structured.data.job.status, 'failed');
  assert.equal(missing.structured.data.job.errorCode, 'WORKSPACE_MISSING');
});

test('超配额：克隆后立即终止并清理目录', async () => {
  await restartServer({ PMS_WORKSPACE_MAX_FILES: '3' });
  const created = await mcpChenB.call(
    'create_workspace',
    writeArgs({ requirementId: ids.requirement, repoKey: 'demo', branch: 'main' })
  );
  assert.equal(created.isError, false, created.text);
  const quotaJob = created.structured.data.job.jobId;

  const cloned = await tokenApi(`/api/workspaces/${quotaJob}/clone`, {
    method: 'POST',
    token: tokens.chenB,
    body: { repoKey: 'demo', branch: 'main' },
    mcp: mcpWriteHeaders('clone_repo')
  });
  assert.equal(cloned.status, 413);
  assert.equal(cloned.json.code, 'WORKSPACE_QUOTA_EXCEEDED');

  const row = (await querySql('SELECT status, errorCode FROM workspaceJobs WHERE jobKey = ?', quotaJob))[0];
  assert.equal(row.status, 'quota_exceeded');
  assert.equal(fs.existsSync(path.join(WORKSPACE_ROOT, quotaJob)), false, '超配额目录必须清理');
  const audit = await querySql(
    "SELECT action FROM systemAuditLogs WHERE action = 'workspace_quota_exceeded' ORDER BY id DESC LIMIT 1"
  );
  assert.equal(audit.length, 1);

  await restartServer();
});

test('开关关闭：接口 404 FEATURE_DISABLED 且不创建目录', async () => {
  await restartServer({ PMS_P25_WORKSPACE: '0' });
  const before = fs.readdirSync(WORKSPACE_ROOT).length;
  const listed = await tokenApi('/api/workspaces/repositories', {
    token: tokens.chenC,
    mcp: mcpReadHeaders('list_repositories')
  });
  assert.equal(listed.status, 404);
  assert.equal(listed.json.code, 'FEATURE_DISABLED');

  const created = await mcpChenC.call(
    'create_workspace',
    writeArgs({ requirementId: ids.requirement, repoKey: 'demo', branch: 'main' })
  );
  assert.equal(created.isError, true);
  assert.equal(toolErrorCode(created), 'MCP_FEATURE_DISABLED');
  assert.equal(fs.readdirSync(WORKSPACE_ROOT).length, before, '关闭时不得创建目录');
  await restartServer();
});

test('迁移幂等、schemaMeta p2.5.*、服务账号与回滚脚本', async () => {
  const meta = await querySql("SELECT key, value FROM schemaMeta WHERE key LIKE 'p2.5.%' ORDER BY key");
  assert.deepEqual(
    meta.map((row) => row.key),
    ['p2.5.artifacts', 'p2.5.repositories', 'p2.5.workspace']
  );
  const tables = await querySql(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('codeRepositories','workspaceJobs','workspaceArtifacts') ORDER BY name"
  );
  assert.deepEqual(
    tables.map((row) => row.name),
    ['codeRepositories', 'workspaceArtifacts', 'workspaceJobs']
  );

  const role = await querySql("SELECT permissions FROM systemRoles WHERE key = 'developer'");
  assert.match(role[0].permissions, /workspace:use/);
  const serviceRole = await querySql("SELECT permissions FROM systemRoles WHERE key = 'workspaceService'");
  assert.match(serviceRole[0].permissions, /workspace:use/);
  const serviceUser = await querySql("SELECT status, COALESCE(isService, 0) AS isService FROM systemUsers WHERE name = 'service:workspace'");
  assert.equal(serviceUser.length, 1);
  assert.equal(serviceUser[0].status, 'service');
  assert.equal(Number(serviceUser[0].isService), 1);

  // 迁移重复执行幂等：重启即再跑一次（before 钩子已多次重启）
  const ingest = await tokenApi('/api/workspaces/repositories', {
    token: tokens.chen,
    mcp: mcpReadHeaders('list_repositories')
  });
  assert.equal(ingest.status, 200);

  const rollback = spawnSync(process.execPath, ['scripts/rollback-p25.mjs', '--export-only'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PMS_DATA_DIR: DATA_DIR }
  });
  assert.equal(rollback.status, 0, `回滚脚本失败：${rollback.stderr}`);
  const exportDir = path.join(DATA_DIR, 'exports');
  const files = fs.readdirSync(exportDir).filter((name) => name.startsWith('p25-rollback-'));
  assert.ok(files.length >= 1, '回滚脚本应导出元数据');

  const cleanup = spawnSync(process.execPath, ['scripts/workspace-cleanup.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PMS_DATA_DIR: DATA_DIR }
  });
  assert.equal(cleanup.status, 0, `清理脚本 dry-run 失败：${cleanup.stderr}`);
  assert.match(cleanup.stdout, /dry-run/);
});
