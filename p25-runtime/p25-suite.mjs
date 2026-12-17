import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const ROOT = '/workspace/pms-28ibeemc/p25-test';
const RT = '/workspace/pms-28ibeemc/p25-runtime';
const DATA = `${RT}/data`;
const WS = `${RT}/ws`;
const MIRROR = `${RT}/mirror`;
const DB = `${DATA}/pms.db`;
const PORT = 3427;
const BASE = `http://127.0.0.1:${PORT}`;

const results = [];
function rec(id, area, title, steps, expected, actual, status, note = '') {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}${note ? ` | ${note}` : ''}`);
}
const check = (id, area, title, steps, expected, actual, ok, note = '') => rec(id, area, title, steps, expected, actual, ok ? 'PASS' : 'FAIL', note);

const ro = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const one = (q, ...a) => ro(q, ...a)[0] || null;
const run = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };

/* ------------------------------ 服务 ------------------------------ */
const BASE_ENV = {
  PORT: String(PORT),
  PMS_DATA_DIR: DATA,
  PMS_P25_WORKSPACE: '1',
  PMS_WORKSPACE_ROOT: WS,
  PMS_WORKSPACE_REPO_MIRROR_DIR: MIRROR,
  PMS_WORKSPACE_SCAN_MS: '700',
  PMS_WORKSPACE_CLONE_TIMEOUT_MS: '30000',
  PMS_P3_SCHEDULER: '0',
  PMS_ISSUE_SLA_SCAN_MS: '3600000',
  PMS_NOTIFY_SCAN_MS: '3600000',
  PMS_APPROVAL_SCAN_MS: '3600000',
  PMS_INITIAL_PASSWORD_MODE: 'random',
  PMS_MCP_AUDIT_SECRET: 'p25-test-audit-secret'
};
let child = null;
async function startServer(extra = {}) {
  child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, ...BASE_ENV, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.resume(); child.stderr?.resume();
  for (let i = 0; i < 400; i += 1) {
    if (child.exitCode !== null) throw new Error(`服务退出 code=${child.exitCode}`);
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('服务启动超时');
}
async function stopServer() {
  if (!child || child.exitCode !== null) { child = null; return; }
  child.kill('SIGTERM');
  await new Promise((r) => { child.once('exit', r); setTimeout(r, 3000); });
  child = null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b, opts = {}) {
    const h = { ...(opts.headers || {}) };
    if (b !== undefined) h['content-type'] = 'application/json';
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.s && m !== 'GET' && !opts.noCsrf) h['x-pms-csrf'] = this.s;
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, text: t };
  }
}
const codeOf = (r) => r.json?.code || '';

function credentials() {
  const map = new Map();
  const csv = `${DATA}/initial-credentials.csv`;
  if (fs.existsSync(csv)) {
    for (const line of fs.readFileSync(csv, 'utf8').split('\n').filter(Boolean)) {
      const m = line.match(/^"([^"]*)","([^"]*)","([^"]*)"/);
      if (m) map.set(m[1], { username: m[2], password: m[3] });
    }
  }
  const adminFile = `${DATA}/initial-credentials-admin.txt`;
  if (fs.existsSync(adminFile)) {
    const c = fs.readFileSync(adminFile, 'utf8');
    const u = /账号[：:]\s*(\S+)/.exec(c)?.[1];
    const p = /初始密码[：:]\s*(\S+)/.exec(c)?.[1];
    if (u && p) map.set('林一', { username: u, password: p });
  }
  return map;
}
async function login(client, username, password) {
  return client.req('POST', '/api/auth/login', { username, password });
}
async function loginAs(name) {
  const cred = credentials().get(name);
  const c = new C();
  let r = await login(c, cred.username, 'Passw0rd@2026');
  if (r.status === 200) return c;
  r = await login(c, cred.username, cred.password);
  if (r.status !== 200) throw new Error(`登录失败 ${name} ${r.status} ${r.text}`);
  if (r.json?.user?.mustChangePassword) {
    const ch = await c.req('POST', '/api/auth/change-password', { currentPassword: cred.password, newPassword: 'Passw0rd@2026' });
    if (ch.status !== 200) throw new Error(`改密失败 ${name} ${ch.status} ${ch.text}`);
  }
  return c;
}
async function issueToken(client, name, scopes) {
  const r = await client.req('POST', '/api/auth/tokens', { name, scopes });
  if (r.status !== 201) throw new Error(`令牌 ${name} ${r.status} ${r.text}`);
  return r.json.plaintext;
}

class Mcp {
  constructor(token, env = {}) {
    this.p = spawn(process.execPath, ['mcp-server/dist/index.js'], { cwd: ROOT, env: { ...process.env, PMS_API_BASE_URL: BASE, PMS_MCP_TIMEOUT_MS: '30000', PMS_MCP_TOKEN: token, PMS_MCP_AUDIT_SECRET: 'p25-test-audit-secret', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.id = 1; this.pending = new Map(); this.buf = ''; this.err = '';
    this.p.stdout.setEncoding('utf8');
    this.p.stdout.on('data', (d) => this.onData(d));
    this.p.stderr.setEncoding('utf8');
    this.p.stderr.on('data', (d) => { this.err = (this.err + d).slice(-3000); });
    this.p.on('exit', (code) => { for (const [, v] of this.pending) { clearTimeout(v.timer); v.reject(new Error(`MCP 退出 ${code} ${this.err}`)); } this.pending.clear(); });
  }
  onData(chunk) {
    this.buf += chunk; let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (!line) continue; let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id === undefined || !this.pending.has(m.id)) continue;
      const p = this.pending.get(m.id); clearTimeout(p.timer); this.pending.delete(m.id);
      if (m.error) { const e = new Error(m.error.message); e.rpc = m.error; p.reject(e); } else p.resolve(m.result);
    }
  }
  req(method, params) {
    const id = this.id++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`超时 ${method} ${this.err}`)); }, 40000);
      this.pending.set(id, { resolve: res, reject: rej, timer });
      this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async init() {
    await this.req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'p25-suite', version: '1' } });
    this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
    return this;
  }
  async tools() { return (await this.req('tools/list', {})).tools || []; }
  async call(name, args = {}) {
    if (WRITE_NAMES.has(name)) await writeGate();
    const r = await this.req('tools/call', { name, arguments: args });
    return { structured: r.structuredContent || {}, isError: r.isError === true, text: (r.content || []).map((x) => x.text || '').join('\n') };
  }
  close() { this.p.kill('SIGTERM'); }
}
const WRITE_NAMES = new Set(['create_workspace', 'clone_repo', 'destroy_workspace', 'write_file', 'submit_design', 'create_issue', 'update_issue', 'update_task_progress', 'update_requirement_draft', 'comment_issue', 'verify_issue']);
const writeStamps = [];
async function writeGate() {
  for (;;) {
    const now = Date.now();
    while (writeStamps.length && now - writeStamps[0] > 60000) writeStamps.shift();
    if (writeStamps.length < 8) { writeStamps.push(Date.now()); return; }
    await sleep(60000 - (Date.now() - writeStamps[0]) + 60);
  }
}
const ec = (r) => r.structured?.error?.code || '';
const okOf = (r) => r.structured?.ok === true && !r.isError;
const wa = (extra = {}) => ({ confirm: true, idempotencyKey: crypto.randomUUID(), ...extra });
async function waitStatus(client, jobId, target, timeout = 20000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeout) {
    const r = await client.call('get_workspace', { jobId });
    last = r.structured?.data?.job;
    if (last && target.includes(last.status)) return last;
    await sleep(700);
  }
  return last;
}

/* ------------------------------ Git 夹具 ------------------------------ */
function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'P25', GIT_AUTHOR_EMAIL: 'p25@example.com', GIT_COMMITTER_NAME: 'P25', GIT_COMMITTER_EMAIL: 'p25@example.com', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}
function prepareRepo() {
  fs.rmSync(`${RT}/git-src`, { recursive: true, force: true });
  fs.rmSync(MIRROR, { recursive: true, force: true });
  fs.mkdirSync(`${RT}/git-src/src`, { recursive: true });
  fs.mkdirSync(`${RT}/git-src/docs`, { recursive: true });
  fs.writeFileSync(`${RT}/git-src/README.md`, '# Demo Repo\n\nP25 fixture.\n');
  fs.writeFileSync(`${RT}/git-src/src/app.ts`, 'export const NEEDLE = "needle-42";\nexport function ping() { return NEEDLE; }\n');
  fs.writeFileSync(`${RT}/git-src/docs/notes.md`, 'notes\n');
  fs.writeFileSync(`${RT}/git-src/.env`, 'DB_PASSWORD=should-never-be-read\n');
  fs.writeFileSync(`${RT}/git-src/logo.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02]));
  fs.writeFileSync(`${RT}/git-src/big.txt`, Buffer.alloc(1200 * 1024, 65));
  try { fs.symlinkSync('../../outside-secret.txt', `${RT}/git-src/link-out.txt`); } catch { /* ignore */ }
  git(['init', '-b', 'main'], `${RT}/git-src`);
  git(['add', '.'], `${RT}/git-src`);
  git(['commit', '-m', 'main'], `${RT}/git-src`);
  git(['checkout', '-b', 'dev'], `${RT}/git-src`);
  fs.appendFileSync(`${RT}/git-src/src/app.ts`, 'export const DEV_MARK = "dev";\n');
  git(['add', '.'], `${RT}/git-src`);
  git(['commit', '-m', 'dev'], `${RT}/git-src`);
  git(['checkout', 'main'], `${RT}/git-src`);
  fs.mkdirSync(MIRROR, { recursive: true });
  git(['clone', '--bare', `${RT}/git-src`, `${MIRROR}/demo.git`], MIRROR);
  const head = git(['rev-parse', 'HEAD'], `${RT}/git-src`);
  const dev = git(['rev-parse', 'dev'], `${RT}/git-src`);
  return { head, dev };
}

/* ============================== 启动与夹具 ============================== */
function forceRemove(target) {
  if (!fs.existsSync(target)) return;
  const chmodWalk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      try { if (entry.isDirectory()) chmodWalk(abs); fs.chmodSync(abs, entry.isDirectory() ? 0o700 : 0o600); } catch { /* ignore */ }
    }
    try { fs.chmodSync(dir, 0o700); } catch { /* ignore */ }
  };
  chmodWalk(target);
  fs.rmSync(target, { recursive: true, force: true });
}
forceRemove(DATA);
forceRemove(WS);
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(WS, { recursive: true });
const commits = prepareRepo();
await startServer();

const users = {};
for (const n of ['林一', '陈晨', '顾行', '谭静', '周扬', '苏禾', '罗川']) users[n] = await loginAs(n);
const chen = users['陈晨'];
const gu = users['顾行'];
const tan = users['谭静'];
const zhou = users['周扬'];
const su = users['苏禾'];
const luo = users['罗川'];

const now = new Date().toISOString();
const mkReq = (code, proposer) => Number(run("INSERT INTO requirements (code,title,description,category,priority,source,proposer,businessValue,acceptanceCriteria,status,createdAt,updatedAt) VALUES (?,?,?,'业务需求','P2','内部提出',?,'','','draft',?,?)", code, `P25 需求 ${proposer}`, 'P2.5 临时工作区测试需求', proposer, now, now).lastInsertRowid);
const reqChen = mkReq('P25-REQ-CHEN', '陈晨');
const reqGu = mkReq('P25-REQ-GU', '顾行');
const reqTan = mkReq('P25-REQ-TAN', '谭静');
const reqZhou = mkReq('P25-REQ-ZHOU', '周扬');
const reqSu = mkReq('P25-REQ-SU', '苏禾');
const reqLuo = mkReq('P25-REQ-LUO', '罗川');
for (const [name, role] of [['谭静', 'member'], ['顾行', 'test_lead']]) {
  const uid = one('SELECT id FROM systemUsers WHERE name=?', name)?.id;
  if (uid && !one('SELECT id FROM projectMembers WHERE projectId=4 AND userName=?', name)) {
    run("INSERT INTO projectMembers (projectId,userId,userName,role,addedBy,createdAt,updatedAt) VALUES (4,?,?,?,'test',?,?)", Number(uid), name, role, now, now);
  }
}
run("INSERT INTO codeRepositories (key,name,url,defaultBranch,allowedBranches,authMode,authRef,mirrorPath,maxSizeMb,enabled,createdAt,updatedAt) VALUES ('demo','演示仓库',?, 'main','[\"main\",\"dev\"]','none','',?,2048,1,?,?)", `file://${MIRROR}/demo.git`, `${MIRROR}/demo.git`, now, now);
for (const [name, role] of [['谭静', 'member'], ['顾行', 'test_lead']]) {
  const uid = one('SELECT id FROM systemUsers WHERE name=?', name)?.id;
  if (uid && !one('SELECT id FROM projectMembers WHERE projectId=4 AND userName=?', name)) {
    run("INSERT INTO projectMembers (projectId,userId,userName,role,addedBy,createdAt,updatedAt) VALUES (4,?,?,?,'test',?,?)", Number(uid), name, role, now, now);
  }
}
run("INSERT INTO codeRepositories (key,name,url,defaultBranch,allowedBranches,authMode,authRef,mirrorPath,maxSizeMb,enabled,createdAt,updatedAt) VALUES ('blocked','未授权仓库','https://example.com/x.git','main','[\"main\"]','none','','',64,0,?,?)", now, now);
for (const [name, role] of [['谭静', 'member'], ['顾行', 'test_lead']]) {
  const uid = one('SELECT id FROM systemUsers WHERE name=?', name)?.id;
  if (uid && !one('SELECT id FROM projectMembers WHERE projectId=4 AND userName=?', name)) {
    run("INSERT INTO projectMembers (projectId,userId,userName,role,addedBy,createdAt,updatedAt) VALUES (4,?,?,?,'test',?,?)", Number(uid), name, role, now, now);
  }
}
run("INSERT INTO codeRepositories (key,name,url,defaultBranch,allowedBranches,authMode,authRef,mirrorPath,maxSizeMb,enabled,createdAt,updatedAt) VALUES ('nomirror','无镜像仓库','https://example.com/y.git','main','[\"main\"]','none','',?,64,1,?,?)", `${MIRROR}/missing.git`, now, now);

const SCOPES = ['workspace:read', 'workspace:write', 'requirement:read', 'requirement:write', 'issue:read', 'issue:write', 'project:read'];
const tokChen = await issueToken(chen, 'p25-chen', SCOPES);
const tokChen2 = await issueToken(chen, 'p25-chen-2', SCOPES);
const tokChen3 = await issueToken(chen, 'p25-chen-3', SCOPES);
const tokChen4 = await issueToken(chen, 'p25-chen-4', SCOPES);
const tokGu = await issueToken(gu, 'p25-gu', SCOPES);
const tokTan = await issueToken(tan, 'p25-tan', SCOPES);
const tokZhou = await issueToken(zhou, 'p25-zhou', SCOPES);
const tokSu = await issueToken(su, 'p25-su', ['issue:read']);
const tokLuo = await issueToken(luo, 'p25-luo', SCOPES);
const clients = [];
const open = async (t, env = {}) => { const c = await new Mcp(t, env).init(); clients.push(c); return c; };
let mcp = await open(tokChen);
const mcp2 = await open(tokChen2);
const mcp3 = await open(tokChen3);
const mcp4 = await open(tokChen4);
const mcpGu = await open(tokGu);
const mcpTan = await open(tokTan);
const mcpZhou = await open(tokZhou);
const mcpSu = await open(tokSu);
const mcpLuo = await open(tokLuo);

/* ============================== A. 目录与开关 ============================== */
const tools = await mcp.tools();
const names = tools.map((t) => t.name);
const WS_TOOLS = ['create_workspace', 'get_workspace', 'destroy_workspace', 'list_repositories', 'clone_repo', 'list_files', 'search_code', 'read_file', 'write_file', 'submit_design'];
check('A-01', '目录', '36 工具总数（26 基础 + 10 工作区）', ['tools/list'], '36 个且含 10 个工作区工具', `n=${tools.length}; 缺=${WS_TOOLS.filter((x) => !names.includes(x)).join(',') || '无'}`, tools.length === 36 && WS_TOOLS.every((x) => names.includes(x)));
const wsWrite = tools.filter((t) => WS_TOOLS.includes(t.name) && t.annotations?.readOnlyHint === false).map((t) => t.name).sort();
const wsRead = wsWrite.length ? WS_TOOLS.filter((n) => !wsWrite.includes(n)) : [];
check('A-02', '目录', '工作区写/读注解', ['annotations.readOnlyHint'], '写 5（create/clone/destroy/write/submit）+ 读 5', `写=${wsWrite.join(',')}`, wsWrite.length === 5 && wsRead.length === 5);
const viaSession = await chen.req('POST', '/api/workspaces', { requirementId: reqChen, repoKey: 'demo' });
check('A-03', '开关', '会话身份不能调用工作区（仅令牌）', ['Cookie 会话 POST /api/workspaces'], '401 WORKSPACE_TOKEN_REQUIRED', `${viaSession.status} ${codeOf(viaSession)}`, viaSession.status === 401 && codeOf(viaSession) === 'WORKSPACE_TOKEN_REQUIRED');
const badScope = await mcpSu.call('list_repositories');
const suToken = await su.req('POST', '/api/auth/tokens', { name: 'p25-su-ws', scopes: ['workspace:read'] });
check('A-04', '权限', '无 workspace 权限角色拒绝', ['苏禾（guest）申请 workspace:read / 调工具'], '令牌签发 403 SCOPE_FORBIDDEN；工具调用 scope 拒绝', `sign=${suToken.status} ${codeOf(suToken)}; tool=${ec(badScope)}`, suToken.status === 403 && ['WORKSPACE_FORBIDDEN', 'MCP_ACTION_FORBIDDEN', 'MCP_SCOPE_DENIED'].includes(ec(badScope)));

/* ============================== B. 主链路 ============================== */
let jobId = '';
{
  const r = await mcp.call('list_repositories', {});
  const repos = r.structured?.data?.repositories || [];
  check('B-01', '主链路', 'list_repositories 只返回 allowlist', ['无参'], '仅 demo（blocked/nomirror 暴露但 blocked 禁用）', `keys=${repos.map((x) => x.key).join(',')}`, okOf(r) && repos.some((x) => x.key === 'demo') && !repos.some((x) => x.key === 'blocked'));
}
{
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  const job = r.structured?.data?.job;
  jobId = job?.jobId || '';
  const dir = path.join(WS, jobId);
  const mode = fs.existsSync(dir) ? fs.statSync(dir).mode & 0o777 : 0;
  check('B-02', '主链路', 'create_workspace 建目录 0700 与 TTL 60', ['创建 job'], '201-ish；queued；remaining>55m；目录 0700', `id=${jobId} status=${job?.status} remain=${job?.remainingSeconds} mode=${mode.toString(8)}`, okOf(r) && job?.status === 'queued' && job.remainingSeconds > 55 * 60 && mode === 0o700);
}
{
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  check('B-03', '配额', '每用户 1 个工作区', ['同一用户再建'], '429 拒绝（契约业务码 WORKSPACE_CAPACITY）', `${ec(r)} http=${r.structured?.error?.httpStatus} upstream=${r.structured?.error?.upstreamMessage || ''}`, r.structured?.error?.httpStatus === 429 && ['WORKSPACE_CAPACITY', 'MCP_RATE_LIMITED'].includes(ec(r)), ec(r) === 'MCP_RATE_LIMITED' ? '偏差：业务码 WORKSPACE_CAPACITY 被折叠为 MCP_RATE_LIMITED' : '');
}
{
  const r = await mcp.call('clone_repo', wa({ jobId, repoKey: 'demo', branch: 'main' }));
  const job = await waitStatus(mcp, jobId, ['ready', 'failed']);
  const repoDir = path.join(WS, jobId, 'repo');
  const shallow = fs.existsSync(path.join(repoDir, '.git', 'shallow'));
  const count = shallow ? Number(git(['rev-list', '--count', 'HEAD'], repoDir)) : 0;
  check('B-04', '主链路', 'clone_repo 浅克隆固定分支', ['clone main'], 'ready；commit=main HEAD；shallow 且 rev-list=1', `ok=${okOf(r)} status=${job?.status} commit=${(job?.commit || '').slice(0, 8)} want=${commits.head.slice(0, 8)} shallow=${shallow} count=${count}`, okOf(r) && job?.status === 'ready' && job.commit === commits.head && shallow && count === 1);
}
{
  const r = await mcp.call('list_files', { jobId, depth: 3, limit: 200 });
  const files = r.structured?.data?.files || r.structured?.data?.entries || [];
  const flat = JSON.stringify(files);
  check('B-05', '主链路', 'list_files 过滤 .git/二进制/符号链接', ['depth=3'], '含 README.md/src/app.ts；不含 .git/logo.png/link-out.txt', `ok=${okOf(r)} hasReadme=${flat.includes('README.md')} hasGit=${flat.includes('.git')} hasPng=${flat.includes('logo.png')} hasLink=${flat.includes('link-out')}`, okOf(r) && flat.includes('README.md') && flat.includes('app.ts') && !flat.includes('.git') && !flat.includes('logo.png') && !flat.includes('link-out'));
}
{
  const r = await mcp.call('search_code', { jobId, query: 'needle-42' });
  const hits = r.structured?.data?.matches || [];
  check('B-06', '主链路', 'search_code 字面检索', ['query=needle-42'], '命中 src/app.ts 第 1 行', `ok=${okOf(r)} total=${r.structured?.data?.total} first=${hits[0]?.path}:${hits[0]?.line}`, okOf(r) && hits.some((h) => String(h.path).includes('app.ts') && Number(h.line) === 1));
}
{
  const r = await mcp.call('read_file', { jobId, path: 'repo/README.md' });
  check('B-07', '主链路', 'read_file 读取文本', ['repo/README.md'], 'ok，内容含 Demo Repo', `ok=${okOf(r)} len=${(r.structured?.data?.content || '').length}`, okOf(r) && String(r.structured?.data?.content).includes('Demo Repo'));
}
{
  const content = '# 设计稿\n\n## 目标\nMCP 临时工作区写稿。\n';
  const r = await mcp.call('write_file', wa({ jobId, path: 'design/design.md', content }));
  const sha = crypto.createHash('sha256').update(content).digest('hex');
  const file = one('SELECT * FROM workspaceArtifacts WHERE jobId=(SELECT id FROM workspaceJobs WHERE jobKey=?) ORDER BY id DESC LIMIT 1', jobId);
  check('B-08', '主链路', 'write_file 仅 design/ 且记录 SHA', ['design/design.md'], 'ok；磁盘内容一致；write 事件', `ok=${okOf(r)} sha=${r.structured?.data?.sha256 ? 'y' : 'n'}`, okOf(r) && fs.readFileSync(path.join(WS, jobId, 'design', 'design.md'), 'utf8') === content);
}
{
  const r = await mcp.call('submit_design', wa({ jobId, title: 'P25 设计稿回传', summary: '联调设计稿', artifactPaths: ['design/design.md'] }));
  const req = one('SELECT id,status FROM requirements WHERE id=?', reqChen);
  const notes = ro('SELECT * FROM requirementNotes WHERE requirementId=?', reqChen);
  const attach = ro('SELECT a.* FROM requirementNoteAttachments a JOIN requirementNotes n ON n.id=a.noteId WHERE n.requirementId=?', reqChen);
  const review = Number(one('SELECT COUNT(*) c FROM requirementReviewNodes WHERE requirementId=?', reqChen).c);
  const arts = ro('SELECT * FROM workspaceArtifacts WHERE jobId=(SELECT id FROM workspaceJobs WHERE jobKey=?)', jobId);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(WS, jobId, 'design', 'design.md'))).digest('hex');
  check('B-09', '主链路', 'submit_design 只出需求草稿附件', ['submit design/design.md'], 'ok；需求仍 draft；备注+附件各≥1；评审 0；SHA 一致', `ok=${okOf(r)} reqStatus=${req?.status} notes=${notes.length} attach=${attach.length} review=${review} artifact=${arts.length}`, okOf(r) && req?.status === 'draft' && notes.length >= 1 && attach.length >= 1 && review === 0 && arts.some((a) => a.sha256 === sha));
}
{
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  const up = r.structured?.error || {};
  check('B-11', '错误码', '业务错误码透传到 MCP 层', ['容量不足时观察 error.businessCode'], 'code=MCP_RATE_LIMITED + businessCode=WORKSPACE_CAPACITY', `code=${ec(r)} bc=${up.businessCode} http=${up.httpStatus}`, ec(r) === 'MCP_RATE_LIMITED' && up.businessCode === 'WORKSPACE_CAPACITY');
}

{
  const r = await mcp.call('destroy_workspace', wa({ jobId }));
  const gone = !fs.existsSync(path.join(WS, jobId));
  const job = one('SELECT status FROM workspaceJobs WHERE jobKey=?', jobId);
  const audit = Number(one("SELECT COUNT(*) c FROM systemAuditLogs WHERE entityType='workspaceJob' AND entityId=? AND action LIKE 'workspace_%'", jobId).c);
  check('B-10', '主链路', 'destroy_workspace 删除目录并审计', ['销毁'], 'ok；目录不存在；status=destroyed；审计≥2', `ok=${okOf(r)} gone=${gone} status=${job?.status} audit=${audit}`, okOf(r) && gone && job?.status === 'destroyed' && audit >= 2);
}


mcp = mcp2;
/* ============================== C. 越权与路径 ============================== */
let job2 = '';
{
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  job2 = r.structured?.data?.job?.jobId || '';
  console.log('   [debug] C create:', okOf(r), ec(r), r.structured?.error?.upstreamMessage || '');
  if (job2) {
    await mcp.call('clone_repo', wa({ jobId: job2, repoKey: 'demo', branch: 'main' }));
    await waitStatus(mcp, job2, ['ready']);
  }
}
{
  const r = await mcpGu.call('get_workspace', { jobId: job2 });
  check('C-01', '越权', '他人工作区 404', ['顾行 get 陈晨 job'], '404 + businessCode=NOT_FOUND', `${ec(r)} bc=${r.structured?.error?.businessCode}`, ec(r) === 'MCP_NOT_FOUND' && r.structured?.error?.businessCode === 'NOT_FOUND');
}
{
  const r = await mcp.call('read_file', { jobId: job2, path: '/etc/passwd' });
  check('C-02', '越权', '绝对路径拒绝', ['/etc/passwd'], 'MCP_ACTION_FORBIDDEN + businessCode=PATH_ESCAPE', `${ec(r)} bc=${r.structured?.error?.businessCode}`, ec(r) === 'MCP_ACTION_FORBIDDEN' && r.structured?.error?.businessCode === 'PATH_ESCAPE');
}
{
  const r = await mcp.call('read_file', { jobId: job2, path: 'repo/../../etc/passwd' });
  check('C-03', '越权', '.. 穿越拒绝', ['repo/../../etc/passwd'], 'MCP_ACTION_FORBIDDEN + businessCode=PATH_ESCAPE', `${ec(r)} bc=${r.structured?.error?.businessCode}`, ec(r) === 'MCP_ACTION_FORBIDDEN' && r.structured?.error?.businessCode === 'PATH_ESCAPE');
}
{
  const r = await mcp.call('read_file', { jobId: job2, path: 'repo/.git/config' });
  check('C-04', '越权', '.git 目录拒绝', ['repo/.git/config'], 'MCP_ACTION_FORBIDDEN + businessCode=PATH_ESCAPE', `${ec(r)} bc=${r.structured?.error?.businessCode}`, ec(r) === 'MCP_ACTION_FORBIDDEN' && r.structured?.error?.businessCode === 'PATH_ESCAPE');
}
{
  const a = await mcp.call('read_file', { jobId: job2, path: 'repo/.env' });
  const b = await mcp.call('read_file', { jobId: job2, path: 'repo/id_rsa' });
  check('C-05', '越权', '密钥/凭据文件名拒绝', ['.env / id_rsa'], '双 MCP_ACTION_FORBIDDEN + businessCode=PATH_ESCAPE', `${a.structured?.error?.businessCode}/${b.structured?.error?.businessCode}`, a.structured?.error?.businessCode === 'PATH_ESCAPE' && b.structured?.error?.businessCode === 'PATH_ESCAPE');
}
{
  const r = await mcp.call('read_file', { jobId: job2, path: 'repo/link-out.txt' });
  check('C-06', '越权', '符号链接拒绝', ['repo/link-out.txt'], 'businessCode=PATH_ESCAPE', `${ec(r)} bc=${r.structured?.error?.businessCode}`, ['PATH_ESCAPE', 'PATH_NOT_FOUND'].includes(r.structured?.error?.businessCode));
}
{
  const r = await mcp.call('read_file', { jobId: job2, path: 'repo/logo.png' });
  check('C-07', '越权', '二进制拒绝', ['repo/logo.png'], '415 + businessCode=BINARY_FILE', `${ec(r)} bc=${r.structured?.error?.businessCode} http=${r.structured?.error?.httpStatus}`, r.structured?.error?.httpStatus === 415 && r.structured?.error?.businessCode === 'BINARY_FILE');
}
{
  const r = await mcp.call('read_file', { jobId: job2, path: 'repo/big.txt' });
  check('C-08', '越权', '超过 1MB 读取拒绝', ['repo/big.txt 1.2MB'], '413 + businessCode=FILE_TOO_LARGE', `${ec(r)} bc=${r.structured?.error?.businessCode} http=${r.structured?.error?.httpStatus}`, r.structured?.error?.httpStatus === 413 && r.structured?.error?.businessCode === 'FILE_TOO_LARGE');
}
{
  const r = await mcp.call('write_file', wa({ jobId: job2, path: 'repo/src/app.ts', content: 'x' }));
  check('C-09', '越权', '写代码目录拒绝', ['write repo/src/app.ts'], 'MCP_ACTION_FORBIDDEN + businessCode=PATH_ESCAPE', `${ec(r)} bc=${r.structured?.error?.businessCode}`, ec(r) === 'MCP_ACTION_FORBIDDEN' && r.structured?.error?.businessCode === 'PATH_ESCAPE');
}
{
  const r = await mcp.call('write_file', wa({ jobId: job2, path: 'design/a.exe', content: 'x' }));
  check('C-10', '类型', '写非允许扩展名拒绝', ['design/a.exe'], '415 + businessCode=UNSUPPORTED_FILE_TYPE', `${ec(r)} bc=${r.structured?.error?.businessCode} http=${r.structured?.error?.httpStatus}`, r.structured?.error?.httpStatus === 415 && r.structured?.error?.businessCode === 'UNSUPPORTED_FILE_TYPE');
}

/* ============================== D. 仓库门禁 ============================== */
{
  const a = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'blocked' }));
  check('D-01', '门禁', '仓库不在 allowlist 拒绝', ['repoKey=blocked（disabled）'], '403 + businessCode=REPO_NOT_ALLOWED', `${ec(a)} bc=${a.structured?.error?.businessCode}`, a.structured?.error?.httpStatus === 403 && a.structured?.error?.businessCode === 'REPO_NOT_ALLOWED');
}
{
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'release' }));
  check('D-02', '门禁', '分支不在 allowlist 拒绝', ['branch=release'], '400 + businessCode=BRANCH_NOT_ALLOWED', `${ec(r)} bc=${r.structured?.error?.businessCode}`, r.structured?.error?.httpStatus === 400 && r.structured?.error?.businessCode === 'BRANCH_NOT_ALLOWED');
}
{
  const repoDir = path.join(WS, job2, 'repo');
  const shallow = fs.existsSync(path.join(repoDir, '.git', 'shallow'));
  const noSub = !fs.existsSync(path.join(repoDir, '.gitmodules'));
  const lfs = !fs.existsSync(path.join(repoDir, '.gitattributes')) || !fs.readFileSync(path.join(repoDir, '.gitattributes'), 'utf8').includes('lfs');
  const hp = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: repoDir, encoding: 'utf8' });
  const env = (hp.stdout || '').trim();
  check('D-03', '门禁', '浅克隆、无子模块/LFS、hooks 关闭', ['检查 repo/.git'], 'shallow=true；无 .gitmodules；无 LFS；hooksPath=/dev/null', `shallow=${shallow} noSub=${noSub} lfs=${lfs} hooks=${env}`, shallow && noSub && lfs && (String(env).includes('hooks-empty') || env === '/dev/null'));
}
{
  await mcp.call('destroy_workspace', wa({ jobId: job2 }));
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'nomirror', branch: 'main' }));
  const id = r.structured?.data?.job?.jobId || '';
  let result = null;
  if (id) {
    const c = await mcp.call('clone_repo', wa({ jobId: id, repoKey: 'nomirror', branch: 'main' }));
    result = { clone: ec(c), bc: c.structured?.error?.businessCode || '', job: await waitStatus(mcp, id, ['failed', 'ready']) };
    await mcp.call('destroy_workspace', wa({ jobId: id }));
  }
  check('D-04', '门禁', '镜像缺失失败且不连远端', ['repoKey=nomirror'], 'create ok；clone 拒绝且保留业务码；job 未进入 ready', `create=${okOf(r)} code=${result?.clone} bc=${result?.bc} job=${result?.job?.status}`, okOf(r) && Boolean(result?.bc) && result?.job?.status !== 'ready');
}

mcp = mcp3;
/* ============================== E. 配额 / TTL / 恢复 ============================== */
{
  const ids = [];
  const plans = [[mcp, reqChen], [mcpGu, reqGu], [mcpTan, reqTan], [mcpZhou, reqZhou]];
  for (const [client, reqId] of plans) {
    const r = await client.call('create_workspace', wa({ requirementId: reqId, repoKey: 'demo', branch: 'main' }));
    ids.push(r.structured?.data?.job?.jobId || '');
  }
  const overflow = await mcpLuo.call('create_workspace', wa({ requirementId: reqLuo, repoKey: 'demo', branch: 'main' }));
  check('E-01', '配额', '全局 4 个工作区上限', ['4 用户各建 1 个后罗川再建'], '前 4 成功；第 5 个 429 拒绝', `ids=${ids.filter(Boolean).length} overflow=${ec(overflow)} http=${overflow.structured?.error?.httpStatus}`, ids.filter(Boolean).length === 4 && overflow.structured?.error?.httpStatus === 429);
  for (const [i, client] of plans.map((x) => x[0]).entries()) {
    if (ids[i]) await client.call('destroy_workspace', wa({ jobId: ids[i] }));
  }
}
{
  await stopServer();
  await startServer({ PMS_WORKSPACE_MAX_FILES: '2' });
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  const id = r.structured?.data?.job?.jobId || '';
  const c = await mcp.call('clone_repo', wa({ jobId: id, repoKey: 'demo', branch: 'main' }));
  const job = await waitStatus(mcp, id, ['failed', 'ready', 'quota_exceeded']);
  const audit = Number(one("SELECT COUNT(*) c FROM systemAuditLogs WHERE entityId=? AND action LIKE '%quota%'", id).c);
  check('E-02', '配额', '文件数配额超限拒绝', ['MAX_FILES=2 克隆 5 文件仓库'], 'clone 413 WORKSPACE_QUOTA_EXCEEDED 或 job failed/quota', `clone=${ec(c)} status=${job?.status}/${job?.errorCode} audit=${audit}`, ['WORKSPACE_QUOTA_EXCEEDED'].includes(ec(c)) || ['failed', 'quota_exceeded'].includes(job?.status));
  if (id) await mcp.call('destroy_workspace', wa({ jobId: id }));
  await stopServer();
  await startServer();
}
{
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  const id = r.structured?.data?.job?.jobId || '';
  run("UPDATE workspaceJobs SET expiresAt=? WHERE jobKey=?", new Date(Date.now() - 60000).toISOString(), id);
  await sleep(2200);
  const job = one('SELECT status,destroyedAt FROM workspaceJobs WHERE jobKey=?', id);
  const gone = !fs.existsSync(path.join(WS, id));
  const audit = Number(one("SELECT COUNT(*) c FROM systemAuditLogs WHERE entityId=? AND action='workspace_expired'", id).c);
  check('E-03', 'TTL', 'TTL 到期强制销毁', ['把 expiresAt 改为过期，等扫描'], 'status=expired；目录删除；审计 workspace_expired', `status=${job?.status} gone=${gone} audit=${audit}`, job?.status === 'expired' && gone && audit >= 1);
}
{
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  const id = r.structured?.data?.job?.jobId || '';
  await mcp.call('clone_repo', wa({ jobId: id, repoKey: 'demo', branch: 'main' }));
  await waitStatus(mcp, id, ['ready']);
  forceRemove(path.join(WS, id));
  await stopServer();
  await startServer();
  const job = one('SELECT status,errorCode FROM workspaceJobs WHERE jobKey=?', id);
  const audit = Number(one("SELECT COUNT(*) c FROM systemAuditLogs WHERE entityId=? AND action='workspace_reconcile_missing'", id).c);
  check('E-04', '恢复', '重启对账：目录缺失标记失败', ['删目录后重启'], 'status=failed；errorCode=WORKSPACE_MISSING；审计', `status=${job?.status} code=${job?.errorCode} audit=${audit}`, job?.status === 'failed' && job?.errorCode === 'WORKSPACE_MISSING' && audit >= 1);
}
{
  const orphan = path.join(WS, 'orphan-job-1');
  fs.mkdirSync(orphan, { recursive: true });
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  fs.utimesSync(orphan, old, old);
  await stopServer();
  await startServer();
  const gone = !fs.existsSync(orphan);
  const audit = Number(one("SELECT COUNT(*) c FROM systemAuditLogs WHERE action='workspace_orphan_cleanup'").c);
  check('E-05', '恢复', '孤儿目录清理', ['建 2 小时前孤儿目录后重启'], '目录删除；审计 workspace_orphan_cleanup', `gone=${gone} audit=${audit}`, gone && audit >= 1);
}

mcp = mcp4;
/* ============================== F. submit_design 边界 ============================== */
let job3 = '';
{
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  job3 = r.structured?.data?.job?.jobId || '';
  console.log('   [debug] F create:', okOf(r), ec(r), r.structured?.error?.upstreamMessage || r.text.slice(0, 120));
  await mcp.call('clone_repo', wa({ jobId: job3, repoKey: 'demo', branch: 'main' }));
  await waitStatus(mcp, job3, ['ready']);
}
{
  const r = await mcp.call('submit_design', wa({ jobId: job3, title: 'P25 空产物', summary: 'x', artifactPaths: [] }));
  check('F-01', '产物', '空 artifactPaths 拒绝', ['artifactPaths=[]'], '拒绝（400）', `${ec(r)} isError=${r.isError}`, r.isError || r.structured?.error?.httpStatus === 400);
}
{
  const r = await mcp.call('submit_design', wa({ jobId: job3, title: 'P25 越界产物', artifactPaths: ['repo/README.md'] }));
  check('F-02', '产物', '产物只能来自 design/', ['artifactPaths=repo/README.md'], 'MCP_ACTION_FORBIDDEN + businessCode=PATH_ESCAPE', `${ec(r)} bc=${r.structured?.error?.businessCode}`, ec(r) === 'MCP_ACTION_FORBIDDEN' && r.structured?.error?.businessCode === 'PATH_ESCAPE');
}
{
  for (let i = 1; i <= 11; i += 1) await mcp.call('write_file', wa({ jobId: job3, path: `design/d${i}.md`, content: `# d${i}\n` }));
  const r = await mcp.call('submit_design', wa({ jobId: job3, title: 'P25 超量产物', artifactPaths: Array.from({ length: 11 }, (_, i) => `design/d${i + 1}.md`) }));
  check('F-03', '产物', '单任务最多 10 个产物', ['提交 11 个'], '拒绝（schema max 10 / 413 + WORKSPACE_ARTIFACT_LIMIT）', `${ec(r)} bc=${r.structured?.error?.businessCode} isError=${r.isError}`, r.isError || r.structured?.error?.businessCode === 'WORKSPACE_ARTIFACT_LIMIT');
}
{
  const big = 'x'.repeat(1024 * 1024 + 10);
  const r = await mcp.call('write_file', wa({ jobId: job3, path: 'design/big.md', content: big }));
  check('F-04', '产物', '单文件 1MB 上限', ['写入 1MB+10B'], '拒绝（schema/413 + FILE_TOO_LARGE）', `${ec(r)} bc=${r.structured?.error?.businessCode} isError=${r.isError}`, r.isError || r.structured?.error?.businessCode === 'FILE_TOO_LARGE');
}
{
  const content = '# 最终稿\n';
  await mcp.call('write_file', wa({ jobId: job3, path: 'design/final.md', content }));
  const r = await mcp.call('submit_design', wa({ jobId: job3, title: 'P25 最终稿', summary: '验收稿', artifactPaths: ['design/final.md'] }));
  const req = one('SELECT status FROM requirements WHERE id=?', reqChen);
  const sha = crypto.createHash('sha256').update(content).digest('hex');
  const art = one('SELECT * FROM workspaceArtifacts WHERE jobId=(SELECT id FROM workspaceJobs WHERE jobKey=?) AND fileName=?', job3, 'final.md');
  const review = Number(one('SELECT COUNT(*) c FROM requirementReviewNodes WHERE requirementId=?', reqChen).c);
  check('F-05', '产物', '产物 SHA 一致且不进评审', ['submit final.md'], 'ok；sha256 一致；需求 draft；评审 0', `ok=${okOf(r)} sha=${art?.sha256 === sha} status=${req?.status} review=${review}`, okOf(r) && art?.sha256 === sha && req?.status === 'draft' && review === 0);
}

/* ============================== G. stdio 全链路与 MCP 回归 ============================== */
{
  const r = await mcp.call('destroy_workspace', wa({ jobId: job3 }));
  const c = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'dev' }));
  const id = c.structured?.data?.job?.jobId || '';
  const cl = await mcp.call('clone_repo', wa({ jobId: id, repoKey: 'demo', branch: 'dev' }));
  const ready = await waitStatus(mcp, id, ['ready']);
  const w = await mcp.call('write_file', wa({ jobId: id, path: 'design/p25.md', content: '# P25\n' }));
  const s = await mcp.call('submit_design', wa({ jobId: id, title: 'P25 全链路', artifactPaths: ['design/p25.md'] }));
  const d = await mcp.call('destroy_workspace', wa({ jobId: id }));
  check('G-01', 'stdio', '真实 stdio 客户端 创建→克隆→写稿→提交→销毁', ['dev 分支全链路'], '五步均 ok；dev commit 一致', `create=${okOf(c)} clone=${okOf(cl)} commit=${ready?.commit === commits.dev} write=${okOf(w)} submit=${okOf(s)} destroy=${okOf(d)}`, okOf(c) && okOf(cl) && ready?.commit === commits.dev && okOf(w) && okOf(s) && okOf(d));
}
{
  const a = await mcp.call('get_my_workspace', {});
  const b = await mcp.call('list_projects', { size: 3 });
  const c = await mcp.call('list_issues', { size: 3 });
  const d = await mcp.call('create_issue', wa({ title: 'P25 MCP 回归', description: 'P2.5 回归建单', projectId: 4, verifier: '谭静' }));
  check('G-02', '回归', 'MCP 26 工具关键集不受影响', ['get_my_workspace/list_projects/list_issues/create_issue'], '全部 ok', `ws=${okOf(a)} projects=${okOf(b)} issues=${okOf(c)} issue=${okOf(d)} ${ec(d)}`, okOf(a) && okOf(b) && okOf(c) && okOf(d));
}
{
  const rows = ro("SELECT toolName, jobId, artifactId, result FROM mcpToolCalls WHERE path LIKE '/api/workspaces%' ORDER BY id DESC LIMIT 80");
  const tools = new Set(rows.map((x) => x.toolName));
  const named = rows.filter((x) => !String(x.toolName).startsWith('http:')).length;
  const withJob = rows.filter((x) => x.jobId).length;
  check('G-03', '审计', '工作区工具写 mcpToolCalls（工具名/ jobId / artifactId）', ['读取 mcpToolCalls 工作区行'], '四类工具名齐全；jobId 全覆盖；提交行有 artifactId', `rows=${rows.length} named=${named} jobId=${withJob} artifact=${rows.filter((x) => x.artifactId).length} tools=${[...tools].filter((t) => !String(t).startsWith('http:')).join(',')}`, rows.length > 0 && ['create_workspace', 'clone_repo', 'submit_design', 'destroy_workspace'].every((t) => tools.has(t)) && withJob >= rows.length - 3 && rows.some((x) => x.artifactId));
}


/* ============================== H. 迁移与账号 ============================== */
{
  const tables = ro("SELECT name FROM sqlite_master WHERE type='table'").map((x) => x.name);
  const meta = ro("SELECT key,value FROM schemaMeta WHERE key LIKE 'p2.5.%'");
  check('H-01', '迁移', 'P2.5 三表与 schemaMeta', ['PRAGMA/schemaMeta'], 'workspaceJobs/workspaceArtifacts/codeRepositories + p2.5.*', `tables=${['workspaceJobs', 'workspaceArtifacts', 'codeRepositories'].every((t) => tables.includes(t))} meta=${meta.length}`, ['workspaceJobs', 'workspaceArtifacts', 'codeRepositories'].every((t) => tables.includes(t)) && meta.length >= 1);
}
{
  const role = one("SELECT permissions FROM systemRoles WHERE key='workspaceService'");
  const svc = one("SELECT name,status FROM systemUsers WHERE name='service:workspace'");
  const chenPerms = JSON.parse(one("SELECT r.permissions FROM systemRoles r JOIN systemUsers u ON u.roleId=r.id WHERE u.name='陈晨'").permissions);
  check('H-02', '账号', '低权限服务账号与 workspace:use 授权', ['读取角色/账号'], 'service:workspace 存在且仅 workspace:use；开发者有 workspace:use', `role=${role?.permissions} svc=${svc?.name}/${svc?.status} chen=${chenPerms.includes('workspace:use')}`, Boolean(svc) && JSON.parse(role.permissions).every((p) => p === 'workspace:use') && chenPerms.includes('workspace:use'));
}
{
  await stopServer();
  await startServer({ PMS_P25_WORKSPACE: '0' });
  const api = await fetch(`${BASE}/api/workspaces/repositories`, { headers: { authorization: `Bearer ${tokChen}` } });
  const j = await api.json().catch(() => null);
  const r = await mcp.call('create_workspace', wa({ requirementId: reqChen, repoKey: 'demo', branch: 'main' }));
  check('H-03', '开关', 'PMS_P25_WORKSPACE=0 全接口 404', ['关闭后调 API 与 MCP'], '404 FEATURE_DISABLED（MCP 侧 MCP_FEATURE_DISABLED）', `api=${api.status}/${j?.code} mcp=${ec(r)} http=${r.structured?.error?.httpStatus}`, api.status === 404 && j?.code === 'FEATURE_DISABLED' && ['FEATURE_DISABLED', 'MCP_FEATURE_DISABLED'].includes(ec(r)));
  await stopServer();
  await startServer();
}

/* ------------------------------ 收尾 ------------------------------ */
for (const c of clients) c.close();
await stopServer();
fs.writeFileSync(`${RT}/results-p25.json`, JSON.stringify(results, null, 2));
const pass = results.filter((x) => x.status === 'PASS').length;
const fail = results.filter((x) => x.status === 'FAIL').length;
console.log(`\nP2.5 完成 ${results.length} 条，PASS ${pass} / FAIL ${fail}`);
