import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const ROOT = '/workspace/pms-28ibeemc/mcp-test';
const RT = '/workspace/pms-28ibeemc/mcp-runtime';
const DATA = `${RT}/data`;
const DB = `${DATA}/pms.db`;
const BASE = 'http://127.0.0.1:3321';

const WS_TOOLS = ['create_workspace', 'get_workspace', 'destroy_workspace', 'list_repositories', 'clone_repo', 'list_files', 'search_code', 'read_file', 'write_file', 'submit_design'];
const results = [];
function rec(id, area, title, steps, expected, actual, status, note = '') {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}${note ? ` | ${note}` : ''}`);
}
const check = (id, area, title, steps, expected, actual, ok, note = '') => rec(id, area, title, steps, expected, actual, ok ? 'PASS' : 'FAIL', note);

const ro = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const one = (q, ...a) => ro(q, ...a)[0] || null;
const run = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };

class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {};
    if (b !== undefined) h['content-type'] = 'application/json';
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, text: t };
  }
}
async function login(u, p = 'Passw0rd@2026') {
  const c = new C();
  const r = await c.req('POST', '/api/auth/login', { username: u, password: p });
  if (r.status !== 200) throw new Error(`login ${u} ${r.status} ${r.text}`);
  return c;
}
const chen = await login('chenchen');
const admin = await login('admin', 'Admin@12345');
const luo = await login('luochuan');
const gu = await login('guxing');
const tan = await login('tanjing');
const su = await login('suhe');

async function issueToken(client, name, scopes) {
  const r = await client.req('POST', '/api/auth/tokens', { name, scopes });
  if (r.status !== 201) throw new Error(`issue token ${name} ${r.status} ${r.text}`);
  return r.json.plaintext;
}

class Mcp {
  constructor(env) {
    this.p = spawn(process.execPath, ['mcp-server/dist/index.js'], {
      cwd: ROOT,
      env: { ...process.env, PMS_API_BASE_URL: BASE, PMS_MCP_TIMEOUT_MS: '15000', ...env },
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.id = 1; this.pending = new Map(); this.buf = ''; this.err = '';
    this.p.stdout.setEncoding('utf8');
    this.p.stdout.on('data', (d) => this.onData(d));
    this.p.stderr.setEncoding('utf8');
    this.p.stderr.on('data', (d) => { this.err = (this.err + d).slice(-3000); });
    this.p.on('exit', (code) => {
      for (const [, v] of this.pending) { clearTimeout(v.timer); v.reject(new Error(`MCP 退出 code=${code} ${this.err}`)); }
      this.pending.clear();
    });
  }
  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.id === undefined || !this.pending.has(m.id)) continue;
      const p = this.pending.get(m.id); clearTimeout(p.timer); this.pending.delete(m.id);
      if (m.error) { const e = new Error(m.error.message); e.rpc = m.error; p.reject(e); } else p.resolve(m.result);
    }
  }
  req(method, params) {
    const id = this.id++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`超时 ${method} ${this.err}`)); }, 25000);
      this.pending.set(id, { resolve: res, reject: rej, timer });
      this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async init() {
    await this.req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'pms-mcp-system-test', version: '1.0.0' } });
    this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');
  }
  async tools() { const r = await this.req('tools/list', {}); return r.tools || []; }
  async call(name, args = {}) {
    const r = await this.req('tools/call', { name, arguments: args });
    return { structured: r.structuredContent || {}, isError: r.isError === true, text: (r.content || []).map((x) => x.text || '').join('\n') };
  }
  close() { this.p.kill('SIGTERM'); }
}
const ec = (r) => r.structured?.error?.code || '';
const okOf = (r) => r.structured?.ok === true && !r.isError;

/* ------------------------------ 夹具 ------------------------------ */
const iso = new Date().toISOString();
run("DELETE FROM weeklyReportObjections WHERE reportId IN (SELECT id FROM weeklyReports WHERE projectId=4)");
run("DELETE FROM weeklyReportConfirmations WHERE reportId IN (SELECT id FROM weeklyReports WHERE projectId=4)");
run("DELETE FROM weeklyReportItems WHERE reportId IN (SELECT id FROM weeklyReports WHERE projectId=4)");
run("DELETE FROM weeklyReports WHERE projectId=4");
run("DELETE FROM issueEvidences WHERE issueId IN (SELECT id FROM issues WHERE code LIKE 'MCPX%' OR code LIKE 'MCPXH%')");
run("DELETE FROM issues WHERE code LIKE 'MCPX%' OR code LIKE 'MCPXH%' OR title LIKE 'MCPX%'");
run("DELETE FROM requirements WHERE code LIKE 'MCPX%' OR title LIKE 'MCPX%' OR title LIKE 'PROBE%'");
run("DELETE FROM taskAcceptances WHERE taskId IN (SELECT id FROM tasks WHERE title LIKE 'MCPX%')");
run("DELETE FROM tasks WHERE title LIKE 'MCPX%'");
run("DELETE FROM upgradeReleases WHERE code LIKE 'MCPX%'");
run("DELETE FROM projectMembers WHERE projectId IN (SELECT id FROM projects WHERE code LIKE 'MCPX%')");
run("DELETE FROM projects WHERE code LIKE 'MCPX%'");

const P = 4;
const userByName = Object.fromEntries(ro('SELECT id,name FROM systemUsers').map((x) => [x.name, Number(x.id)]));
for (const [name, role] of [['顾行', 'test_lead'], ['谭静', 'member']]) {
  if (one('SELECT id FROM projectMembers WHERE projectId=? AND userName=?', P, name)) {
    run('UPDATE projectMembers SET role=? WHERE projectId=? AND userName=?', role, P, name);
  } else {
    run("INSERT INTO projectMembers (projectId,userId,userName,role,addedBy,createdAt,updatedAt) VALUES (?,?,?,?,'test',?,?)", P, userByName[name], name, role, iso, iso);
  }
}
// 不可见夹具：跨部门、无成员、无关联参与
const hiddenP = Number(run(
  "INSERT INTO projects (code,name,description,goal,owner,status,priority,startDate,endDate,departmentId,createdAt,updatedAt) VALUES (?,?,'','','苏禾','planning','P2','2026-12-01','2027-03-31',2,?,?)",
  `MCPX-HIDDEN-${Date.now()}`, 'MCPX 隐藏项目', iso, iso
).lastInsertRowid);
const hiddenIssue = Number(run(
  "INSERT INTO issues (code,projectId,title,description,type,severity,status,owner,reporter,createdAt,updatedAt) VALUES (?,?,?,?,'bug','P2','open','苏禾','苏禾',?,?)",
  `MCPXH-${Date.now()}`, hiddenP, 'MCPX 隐藏问题', '跨部门不可见', iso, iso
).lastInsertRowid);

const taskInProgress = Number(run(
  "INSERT INTO tasks (projectId,parentId,title,description,assignee,assignees,priority,estimateDays,startDate,dueDate,progress,status,blocked,createdAt,updatedAt) VALUES (?,NULL,?,'','陈晨','[\"陈晨\"]','P2',1,'2026-12-01','2026-12-31',30,'in_progress',0,?,?)",
  P, 'MCPX 联调任务', iso, iso
).lastInsertRowid);
const taskDone = Number(one("SELECT id FROM tasks WHERE projectId=? AND status='done' AND assignee='陈晨' ORDER BY id LIMIT 1", P).id);
const taskPendingAcc = Number(run(
  "INSERT INTO tasks (projectId,parentId,title,description,assignee,assignees,priority,estimateDays,startDate,dueDate,progress,status,blocked,createdAt,updatedAt) VALUES (?,NULL,?,'','陈晨','[\"陈晨\"]','P2',1,'2026-12-01','2026-12-31',60,'in_progress',0,?,?)",
  P, 'MCPX 待验收任务', iso, iso
).lastInsertRowid);
run("INSERT INTO taskAcceptances (taskId,applicant,result,reason,appliedAt,evidence) VALUES (?, '陈晨', 'pending', '', ?, '[]')", taskPendingAcc, iso);

const mkIssue = async (title, owner, verifier) => {
  const r = await chen.req('POST', '/api/issues', { title: `MCPX ${title}`, description: 'MCP 系统测试夹具', severity: 'P2', projectId: P, owner, verifier, type: 'bug' });
  if (r.status !== 201) throw new Error(`create issue ${title} ${r.status} ${r.text}`);
  return r.json.issue.id;
};
const issueOpen = await mkIssue('开放问题', '陈晨', '谭静');
const issueResolved = await mkIssue('待验证问题', '陈晨', '谭静');
await chen.req('POST', `/api/issues/${issueResolved}/transition`, { action: 'start' });
await chen.req('POST', `/api/issues/${issueResolved}/transition`, { action: 'resolve', resolution: '已修复待验证' });
const issueOwnerResolved = await mkIssue('负责人自证问题', '陈晨', '谭静');
await chen.req('POST', `/api/issues/${issueOwnerResolved}/transition`, { action: 'start' });
await chen.req('POST', `/api/issues/${issueOwnerResolved}/transition`, { action: 'resolve', resolution: '已修复待验证' });

const reqSeed = Number(run("INSERT INTO requirements (code,title,description,category,priority,source,proposer,businessValue,acceptanceCriteria,status,createdAt,updatedAt) VALUES (?,?,?,'业务需求','P2','内部提出','陈晨','','','draft',?,?)",
  `MCPX-REQ-${Date.now()}`, 'MCPX 需求基线', 'MCP 系统测试需求正文', iso, iso).lastInsertRowid);

run("INSERT INTO upgradeReleases (code,softwareId,versionId,platform,channel,kind,status,createdBy,createdAt,updatedAt) VALUES (?,1,1,'windows','stable','normal','draft','周扬',?,?)", `MCPX-REL-${Date.now()}`, iso, iso);
const releaseId = Number(one("SELECT id FROM upgradeReleases WHERE code LIKE 'MCPX-REL-%' ORDER BY id DESC LIMIT 1").id);

const weekly = await chen.req('POST', '/api/weekly-reports/generate', { projectId: P, periodKey: '2026-W50', periodStart: '2026-12-07' });
const reportId = weekly.json?.report?.id || weekly.json?.id || Number(one('SELECT id FROM weeklyReports WHERE projectId=? ORDER BY id DESC LIMIT 1', P)?.id);

/* ------------------------------ 令牌 ------------------------------ */
run("UPDATE apiTokens SET revokedAt = ?, revokeReason = 'mcp-test-reset' WHERE revokedAt IS NULL AND kind <> 'service'", iso);
const SCOPES_FULL = ['requirement:read', 'requirement:write', 'project:read', 'project:write', 'issue:read', 'issue:write', 'software:read', 'weekly:read', 'links:read'];
const tokensFull = [];
for (let i = 1; i <= 4; i += 1) tokensFull.push(await issueToken(chen, `mcp-w${i}`, SCOPES_FULL));
const tokenRead = await issueToken(chen, 'mcp-read', ['project:read']);
const tokenTan = await issueToken(tan, 'mcp-tan', ['project:read', 'issue:read', 'issue:write', 'weekly:read']);
const tokenLuo = await issueToken(luo, 'mcp-luo', ['project:read', 'board:read', 'weekly:read']);
const tokenAdmin = await issueToken(admin, 'mcp-admin', ['project:read', 'requirement:read', 'issue:read', 'software:read', 'board:read', 'weekly:read', 'links:read']);
const serviceToken = fs.readFileSync(`${DATA}/mcp-service-token`, 'utf8').trim();

const clients = [];
const open = async (env) => { const c = new Mcp(env); clients.push(c); await c.init(); return c; };
const w = [];
for (const t of tokensFull) w.push(await open({ PMS_MCP_TOKEN: t }));
let wi = 0;
const wmcp = () => { const c = w[wi % w.length]; wi += 1; return c; };
const mcp = w[0];
const mcpRead = await open({ PMS_MCP_TOKEN: tokenRead });
const mcpTan = await open({ PMS_MCP_TOKEN: tokenTan });
const mcpLuo = await open({ PMS_MCP_TOKEN: tokenLuo });
const mcpAdmin = await open({ PMS_MCP_TOKEN: tokenAdmin });
const mcpService = await open({ PMS_MCP_TOKEN: serviceToken });

/* ============================ A. 目录 ============================ */
const READ_TOOLS = ['get_my_workspace', 'list_requirements', 'get_requirement', 'list_projects', 'get_project', 'get_project_summary', 'get_project_next_actions', 'list_my_tasks', 'get_task', 'list_issues', 'get_issue', 'list_software_versions', 'get_software_version', 'list_upgrade_releases', 'get_upgrade_release', 'get_entity_links', 'get_department_board', 'list_weekly_reports', 'get_weekly_report'];
const WRITE_TOOLS = ['create_requirement_draft', 'update_requirement_draft', 'update_task_progress', 'create_issue', 'update_issue', 'comment_issue', 'verify_issue'];
const ALL_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS].sort();

const tools = await mcp.tools();
const names = tools.map((t) => t.name).sort();
check('A-01', '目录', '36 工具（26 基础 + 10 工作区）与旧 4 工具', ['tools/list'], '36 个，基础 26 + 工作区 10，旧 4 个存在', `n=${tools.length}; 基础缺=${ALL_TOOLS.filter((x) => !names.includes(x)).join(',') || '无'}; 工作区缺=${WS_TOOLS.filter((x) => !names.includes(x)).join(',') || '无'}`,
  tools.length === 36 && ALL_TOOLS.every((x) => names.includes(x)) && WS_TOOLS.every((x) => names.includes(x)) && ['get_my_workspace', 'list_my_tasks', 'get_project', 'create_issue'].every((x) => names.includes(x)));
const writes = tools.filter((t) => t.annotations?.readOnlyHint === false);
check('A-02', '目录', '只读/写注解与数量', ['annotations.readOnlyHint'], '只读 24、写 12（基础 19+5 / 7+5）', `只读=${tools.filter((t) => t.annotations?.readOnlyHint === true).length}; 写=${writes.length}`, writes.length === 12 && tools.filter((t) => t.annotations?.readOnlyHint === true).length === 24);
const actorLeak = tools.filter((t) => ['actor', 'user', 'operator', 'onBehalfOf', 'asUser'].some((k) => k in (t.inputSchema?.properties || {})));
check('A-03', '目录', '无 actor 类参数', ['遍历 inputSchema.properties'], '0 个工具暴露身份参数', `泄漏=${actorLeak.map((t) => t.name).join(',') || '无'}`, actorLeak.length === 0);
const listTools = ['list_requirements', 'list_projects', 'list_my_tasks', 'list_issues', 'list_software_versions', 'list_upgrade_releases', 'list_weekly_reports'];
const pageBad = listTools.filter((n) => {
  const p = tools.find((t) => t.name === n)?.inputSchema?.properties || {};
  return p.size?.maximum !== 50 || p.size?.default !== 20 || p.page?.default !== 1;
});
check('A-04', '目录', '分页参数统一 page/size（默认 20，最大 50）', ['读取列表类工具 schema'], '7 个列表工具 size max50 default20、page default1', `不合规=${pageBad.join(',') || '无'}`, pageBad.length === 0);
const updTools = ['update_requirement_draft', 'update_task_progress', 'update_issue', 'verify_issue'];
const missVersion = updTools.filter((n) => !('expectedUpdatedAt' in (tools.find((t) => t.name === n)?.inputSchema?.properties || {})));
check('A-05', '目录', 'update_* 暴露 expectedUpdatedAt 与 confirm', ['读取 4 个 update 工具 schema'], '均含 expectedUpdatedAt/confirm/idempotencyKey', `缺 expectedUpdatedAt=${missVersion.join(',') || '无'}`, missVersion.length === 0 && updTools.every((n) => {
  const p = tools.find((t) => t.name === n)?.inputSchema?.properties || {};
  return 'confirm' in p && 'idempotencyKey' in p;
}));
const forbidden = ['approve', 'reject', 'publish', 'rollback', 'delete', 'config', 'create_user', 'update_role', 'deploy', 'close_issue', 'reopen_issue', 'transition_issue', 'grant'];
const hits = names.filter((n) => forbidden.some((f) => n.toLowerCase().includes(f)));
check('A-06', '目录', '越界能力无工具', ['匹配审批/发布/回滚/删除/配置/流转关键词'], '0 个', `命中=${hits.join(',') || '无'}`, hits.length === 0);

/* ============================ B. 只读 19 全量调用 ============================ */
const callOnce = async (client, id, tool, args, expectFn, title, steps, expected) => {
  let r;
  try { r = await client.call(tool, args); } catch (e) { check(id, '只读', title, steps, expected, `RPC 错误 ${e.message}`, false); return null; }
  const ok = okOf(r) && expectFn(r);
  check(id, '只读', title, steps, expected, `${okOf(r) ? 'ok' : 'ERR ' + ec(r)} ${JSON.stringify(r.structured?.data ?? r.structured).slice(0, 110)}`, ok);
  return r;
};
const dOf = (r) => r.structured?.data ?? r.structured ?? {};
await callOnce(mcp, 'B-01', 'get_my_workspace', {}, (r) => Boolean(r.structured?.actor?.name), 'get_my_workspace 身份与待办', ['无参调用'], 'ok，actor.name 存在');
await callOnce(mcp, 'B-02', 'list_requirements', { page: 1, size: 5 }, (r) => Array.isArray(dOf(r).items), 'list_requirements 列表', ['page=1 size=5'], 'ok，items + meta.total');
await callOnce(mcp, 'B-03', 'get_requirement', { requirementId: reqSeed }, (r) => Number((dOf(r).requirement || dOf(r)).id) === reqSeed, 'get_requirement 详情', ['requirementId 夹具'], 'ok，id 匹配');
await callOnce(mcp, 'B-04', 'list_projects', { page: 1, size: 10 }, (r) => Array.isArray(dOf(r).items), 'list_projects 列表', ['page=1 size=10'], 'ok，items');
await callOnce(mcp, 'B-05', 'get_project', { projectId: P }, (r) => Number(dOf(r).project?.id ?? dOf(r).id) === P, 'get_project 详情', ['projectId=4'], 'ok，id=4');
await callOnce(mcp, 'B-06', 'get_project_summary', { projectId: P }, (r) => Boolean(dOf(r).project || dOf(r).summary || dOf(r).progress !== undefined), 'get_project_summary 概览', ['projectId=4'], 'ok，概览字段');
await callOnce(mcp, 'B-07', 'get_project_next_actions', { projectId: P }, (r) => Array.isArray(dOf(r).nextActions), 'get_project_next_actions 下一步', ['projectId=4'], 'ok，nextActions');
await callOnce(mcp, 'B-08', 'list_my_tasks', { size: 10 }, (r) => Array.isArray(r.structured?.items) || Array.isArray(dOf(r).items), 'list_my_tasks 我的任务', ['page/size'], 'ok，任务数组');
await callOnce(mcp, 'B-09', 'get_task', { taskId: taskInProgress }, (r) => Number((dOf(r).task || dOf(r)).id) === taskInProgress, 'get_task 详情', ['taskId 夹具'], 'ok，id 匹配');
await callOnce(mcp, 'B-10', 'list_issues', { projectId: P, page: 1, size: 10 }, (r) => Array.isArray(dOf(r).items), 'list_issues 列表', ['projectId=4'], 'ok，items + counts');
await callOnce(mcpAdmin, 'B-11', 'get_issue', { issueId: issueOpen }, (r) => Number((dOf(r).issue || dOf(r)).id) === issueOpen, 'get_issue 详情', ['issueId 夹具'], 'ok，含 sla/verifier');
await callOnce(mcpAdmin, 'B-12', 'list_software_versions', { page: 1, size: 10 }, (r) => Array.isArray(dOf(r).items), 'list_software_versions 版本列表', ['page/size'], 'ok，items 非空');
await callOnce(mcpAdmin, 'B-13', 'get_software_version', { softwareId: 1, version: '6.5' }, (r) => Boolean((dOf(r).version || dOf(r)).version), 'get_software_version 版本详情', ['softwareId=1 version=6.5'], 'ok，版本字段');
await callOnce(mcpAdmin, 'B-14', 'list_upgrade_releases', { page: 1, size: 10 }, (r) => Array.isArray(dOf(r).items), 'list_upgrade_releases 发布列表', ['page/size'], 'ok，items（含夹具）');
await callOnce(mcpAdmin, 'B-15', 'get_upgrade_release', { releaseId }, (r) => Number((dOf(r).release || dOf(r)).id) === releaseId, 'get_upgrade_release 发布详情', ['releaseId 夹具'], 'ok，id 匹配');
await callOnce(mcp, 'B-16', 'get_entity_links', { entityType: 'project', entityId: P }, (r) => Array.isArray(dOf(r).links) || Array.isArray(dOf(r).groups), 'get_entity_links 链路', ['project:4'], 'ok，links/groups');
await callOnce(mcpLuo, 'B-17', 'get_department_board', {}, (r) => dOf(r) !== undefined, 'get_department_board 部门看板', ['罗川 board:read'], 'ok，指标/泳道');
await callOnce(mcp, 'B-18', 'list_weekly_reports', { projectId: P }, (r) => Array.isArray(dOf(r).items), 'list_weekly_reports 周报列表', ['projectId=4'], 'ok，items');
await callOnce(mcp, 'B-19', 'get_weekly_report', { reportId }, (r) => Number((dOf(r).report || dOf(r)).id) === reportId, 'get_weekly_report 周报详情', ['reportId 夹具'], 'ok，条目/确认进度');
{
  const r = await mcpLuo.call('get_department_board', {});
  check('B-20', '只读', 'get_department_board 部门范围 meta.scope', ['罗川令牌调用'], 'ok 且 meta.scope=department', `ok=${okOf(r)} scope=${r.structured?.meta?.scope}`, okOf(r) && r.structured?.meta?.scope === 'department');
}
{
  const r = (await mcp.call('list_requirements', { page: 1, size: 2 })).structured;
  const items = r.data?.items || [];
  check('B-21', '只读', '分页 page/size 与 meta.total/nextPage', ['size=2 查需求'], 'items≤2；meta.total 数值；nextPage 存在', `items=${items.length}; total=${r.meta?.total}; nextPage=${r.meta?.nextPage}`, items.length <= 2 && typeof r.meta?.total === 'number' && 'nextPage' in (r.meta || {}));
}
{
  let err = '';
  let ok = false;
  try {
    const r = await mcp.call('list_projects', { size: 51 });
    ok = r.isError || ec(r) === 'MCP_VALIDATION_ERROR';
    err = `isError=${r.isError} code=${ec(r)}`;
  } catch (e) {
    ok = Boolean(e.rpc);
    err = `RPC ${e.rpc?.code || e.message}`;
  }
  check('B-22', '只读', 'size 超上限 50 被拒', ['size=51'], '校验错误', err, ok);
}
{
  const r = await mcp.call('list_projects', { status: 'in_progress', page: 1, size: 2 });
  check('B-23', '只读', 'status 过滤 + 分页', ['status=in_progress size=2'], 'ok，items ≤2 且全部 in_progress', `ok=${okOf(r)} items=${(dOf(r).items || []).length} status=${(dOf(r).items || []).map((x) => x.status).join(',')}`, okOf(r) && (dOf(r).items || []).length <= 2 && (dOf(r).items || []).every((x) => x.status === 'in_progress'));
}

/* ============================ C. 权限矩阵 ============================ */
{
  const r = await mcpRead.call('list_issues', {});
  check('C-01', '权限', 'scope 不足 403 MCP_SCOPE_DENIED', ['仅 project:read 令牌调 list_issues'], '403 MCP_SCOPE_DENIED', `${ec(r)} http=${r.structured?.error?.httpStatus}`, ec(r) === 'MCP_SCOPE_DENIED' && r.structured?.error?.httpStatus === 403);
}
{
  const r = await mcpRead.call('get_department_board', {});
  check('C-02', '权限', '纯读令牌调看板 scope 拒绝', ['project:read 调 board'], 'MCP_SCOPE_DENIED', ec(r), ec(r) === 'MCP_SCOPE_DENIED');
}
{
  const r = await mcp.call('get_project', { projectId: hiddenP });
  check('C-03', '权限', '不可见项目 404 MCP_NOT_FOUND', [`get_project(${hiddenP}) 跨部门非成员`], '404 MCP_NOT_FOUND', `${ec(r)} http=${r.structured?.error?.httpStatus}`, ec(r) === 'MCP_NOT_FOUND');
}
{
  const list = (await mcp.call('list_projects', { size: 50 })).structured.data?.items || [];
  const leaked = list.some((p) => Number(p.id) === hiddenP);
  check('C-04', '权限', '项目成员/部门裁剪：列表不含不可见项目', ['陈晨 list_projects size=50'], '不含隐藏项目', `n=${list.length}; leaked=${leaked}`, !leaked && list.length > 0);
}
{
  const r = await mcp.call('get_issue', { issueId: hiddenIssue });
  check('C-05', '权限', '跨部门 Issue 详情 404', ['get_issue 隐藏项目内 Issue'], '404 MCP_NOT_FOUND', `issue=${hiddenIssue} code=${ec(r)}`, ec(r) === 'MCP_NOT_FOUND');
}
{
  const r = await mcp.call('get_project', { projectId: hiddenP });
  const ra = await mcpAdmin.call('get_project', { projectId: hiddenP });
  check('C-06', '权限', 'admin(all) 可见跨部门项目', ['陈晨 vs 林一 get_project 隐藏项目'], '陈晨 404；林一 ok', `chen=${ec(r)}; admin=${okOf(ra)}`, ec(r) === 'MCP_NOT_FOUND' && okOf(ra));
}
{
  const r = await mcpService.call('list_projects', { size: 5 });
  const wr = await mcpService.call('create_issue', { title: 'MCPX 服务令牌写入', description: 'x', projectId: P, confirm: true, idempotencyKey: `svc-${Date.now()}` });
  check('C-07', '权限', '服务令牌只读可用、写工具 403', ['服务令牌 list_projects / create_issue'], '读 ok；写 MCP_ACTION_FORBIDDEN', `read=${okOf(r)}; write=${ec(wr)}`, okOf(r) && ec(wr) === 'MCP_ACTION_FORBIDDEN');
}
{
  const bad = await open({ PMS_MCP_TOKEN: 'pms_pat_invalid_invalid_invalid' });
  const r = await bad.call('get_my_workspace', {});
  check('C-08', '权限', '伪造令牌 401 MCP_TOKEN_INVALID', ['无效 pms_pat_ 令牌'], 'MCP_TOKEN_INVALID', `${ec(r)} http=${r.structured?.error?.httpStatus}`, ec(r) === 'MCP_TOKEN_INVALID');
}
{
  const t = await issueToken(su, 'mcp-revoked', ['issue:read']);
  const list = await su.req('GET', '/api/auth/tokens');
  const row = (list.json?.tokens || []).find((x) => x.tokenPrefix === t.slice(0, 16));
  await su.req('DELETE', `/api/auth/tokens/${row.id}`);
  const revoked = await open({ PMS_MCP_TOKEN: t });
  const r = await revoked.call('get_my_workspace', {});
  check('C-09', '权限', '吊销令牌 401 MCP_TOKEN_REVOKED', ['签发后立即吊销再调用'], 'MCP_TOKEN_REVOKED', ec(r), ec(r) === 'MCP_TOKEN_REVOKED');
}
{
  const r = await mcpTan.call('list_weekly_reports', { size: 5 });
  const rl = await mcpLuo.call('list_weekly_reports', { size: 5 });
  check('C-10', '权限', '周报只读：参与项目 vs 部门', ['谭静(成员) / 罗川(部门) list_weekly_reports'], '两者均 ok', `tan=${okOf(r)} luo=${okOf(rl)}`, okOf(r) && okOf(rl));
}
{
  const r = await mcpLuo.call('get_department_board', { departmentId: 99999 });
  check('C-11', '权限', '越权部门看板拒绝', ['罗川请求不存在部门'], '拒绝（404/403）', `${ec(r)} isError=${r.isError}`, r.isError || ['MCP_NOT_FOUND', 'MCP_SCOPE_DENIED', 'MCP_ACTION_FORBIDDEN'].includes(ec(r)));
}

/* ============================ D. 写安全 ============================ */
const newIdem = () => `idem-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
{
  const r = await wmcp().call('create_requirement_draft', { title: 'MCPX 无确认', description: 'x' });
  check('D-01', '写安全', '缺 confirm 400 MCP_CONFIRMATION_REQUIRED', ['create_requirement_draft 不带 confirm'], '400 MCP_CONFIRMATION_REQUIRED', `${ec(r)} http=${r.structured?.error?.httpStatus}`, ec(r) === 'MCP_CONFIRMATION_REQUIRED' && r.structured?.error?.httpStatus === 400);
}
{
  const r = await wmcp().call('update_task_progress', { taskId: taskInProgress, remainingHours: 5 });
  check('D-02', '写安全', 'update_task_progress 缺 confirm', ['不带 confirm'], 'MCP_CONFIRMATION_REQUIRED', ec(r), ec(r) === 'MCP_CONFIRMATION_REQUIRED');
}
{
  const r = await wmcp().call('update_requirement_draft', { requirementId: reqSeed, title: 'MCPX 改', confirm: true, idempotencyKey: newIdem() });
  check('D-03', '写安全', 'update_* 缺 expectedUpdatedAt 400', ['不带 expectedUpdatedAt'], '400 MCP_VALIDATION_ERROR', `${ec(r)} http=${r.structured?.error?.httpStatus}`, ec(r) === 'MCP_VALIDATION_ERROR');
}
{
  const r = await wmcp().call('update_requirement_draft', { requirementId: reqSeed, title: 'MCPX 乐观锁', expectedUpdatedAt: '2000-01-01T00:00:00.000Z', confirm: true, idempotencyKey: newIdem() });
  check('D-04', '写安全', 'expectedUpdatedAt 不一致 409', ['传过期时间戳'], '409 MCP_CONFLICT', `${ec(r)} http=${r.structured?.error?.httpStatus}`, ec(r) === 'MCP_CONFLICT');
}
let sharedKey = newIdem();
{
  const client = wmcp();
  const a = await client.call('create_requirement_draft', { title: 'MCPX 幂等草稿', description: '幂等测试', confirm: true, idempotencyKey: sharedKey });
  const b = await client.call('create_requirement_draft', { title: 'MCPX 幂等草稿', description: '幂等测试', confirm: true, idempotencyKey: sharedKey });
  const ra = Number(dOf(a).requirement?.id || dOf(a).id);
  const rb = Number(dOf(b).requirement?.id || dOf(b).id);
  const count = Number(one("SELECT COUNT(*) c FROM requirements WHERE title='MCPX 幂等草稿'").c);
  check('D-05', '写安全', 'Idempotency-Key 同参重放不重复写', ['同 key 同参调用两次'], '两次同一 id；库中 1 条', `a=${ra} b=${rb} count=${count}`, okOf(a) && okOf(b) && ra > 0 && ra === rb && count === 1);
}
{
  const client = wmcp();
  const a = await client.call('create_requirement_draft', { title: 'MCPX 键冲突 A', description: 'a', confirm: true, idempotencyKey: sharedKey });
  const b = await client.call('create_requirement_draft', { title: 'MCPX 键冲突 B', description: 'b', confirm: true, idempotencyKey: sharedKey });
  check('D-06', '写安全', '同 key 不同参数 409 MCP_IDEMPOTENCY_MISMATCH', ['复用 key 改标题（同令牌）'], '409 MCP_IDEMPOTENCY_MISMATCH', `${ec(b)} a=${okOf(a)}`, okOf(a) && ec(b) === 'MCP_IDEMPOTENCY_MISMATCH');
}
{
  const att = await wmcp().call('create_issue', { title: 'MCPX 令牌写入问题', description: '通过 MCP 创建', projectId: P, owner: '陈晨', confirm: true, idempotencyKey: newIdem() });
  const row = one("SELECT id,reporter,owner,status,code FROM issues WHERE title='MCPX 令牌写入问题' ORDER BY id DESC LIMIT 1");
  check('D-07', '写安全', 'create_issue 提出人=令牌用户、状态 open', ['MCP create_issue'], 'ok；reporter=陈晨；status=open', `ok=${okOf(att)} reporter=${row?.reporter} status=${row?.status}`, okOf(att) && row?.reporter === '陈晨' && row?.status === 'open');
}
{
  // 契约 §6.2：创建成功后立即通知 owner/verifier（站内 + IM）；用不同负责人避免自通知歧义
  const att = await wmcp().call('create_issue', { title: 'MCPX 通知验证问题', description: '验证创建通知', projectId: P, owner: '顾行', verifier: '谭静', confirm: true, idempotencyKey: newIdem() });
  const n = Number(one("SELECT COUNT(*) c FROM notifications WHERE title LIKE '%MCPX 通知验证问题%'").c);
  const recips = ro("SELECT DISTINCT recipient FROM notifications WHERE title LIKE '%MCPX 通知验证问题%'").map((x) => x.recipient).join(',');
  check('D-08', '写安全', 'create_issue 立即通知 owner/verifier', ['MCP 建单 owner=顾行 verifier=谭静', '统计站内通知'], 'ok 且 ≥1 条通知，收件人含顾行/谭静', `ok=${okOf(att)} 通知=${n} 收件人=${recips || '无'}`, okOf(att) && n >= 1 && /顾行|谭静/.test(recips));
}
{
  const row = one('SELECT updatedAt FROM issues WHERE id=?', issueOpen);
  const r = await wmcp().call('update_issue', { issueId: issueOpen, status: 'closed', confirm: true, idempotencyKey: newIdem(), expectedUpdatedAt: row.updatedAt });
  const after = one('SELECT status FROM issues WHERE id=?', issueOpen);
  check('D-09', '写安全', 'update_issue 不能改状态', ['传 status=closed'], '拒绝且状态不变', `code=${ec(r)} status=${after.status}`, ['MCP_VALIDATION_ERROR', 'MCP_ACTION_FORBIDDEN', 'MCP_CONFLICT'].includes(ec(r)) && after.status === 'open');
}
{
  const r = await wmcp().call('comment_issue', { issueId: issueOpen, content: 'MCP 评论：联调通过', confirm: true, idempotencyKey: newIdem() });
  const n = Number(one("SELECT COUNT(*) c FROM issueNotes WHERE issueId=? AND content LIKE 'MCP 评论%'", issueOpen).c);
  check('D-10', '写安全', 'comment_issue 写入评论', ['1–500 字'], 'ok；备注落库', `ok=${okOf(r)} notes=${n}`, okOf(r) && n >= 1);
}
{
  const r = await wmcp().call('comment_issue', { issueId: issueOpen, content: 'x'.repeat(501), confirm: true, idempotencyKey: newIdem() });
  check('D-11', '写安全', 'comment_issue 超 500 字拒绝', ['501 字'], '校验错误', `${ec(r)} isError=${r.isError}`, r.isError);
}
{
  const row = one('SELECT updatedAt FROM issues WHERE id=?', issueResolved);
  const r = await mcpTan.call('verify_issue', { issueId: issueResolved, note: 'MCP 验证通过', confirm: true, idempotencyKey: newIdem(), expectedUpdatedAt: row.updatedAt });
  const after = one('SELECT status,verifiedBy FROM issues WHERE id=?', issueResolved);
  check('D-12', '写安全', 'verify_issue 验证人通过', ['谭静=verifier 调 verify_issue'], 'ok；status=verified', `ok=${okOf(r)} status=${after.status} by=${after.verifiedBy}`, okOf(r) && after.status === 'verified');
}
{
  const row = one('SELECT updatedAt FROM issues WHERE id=?', issueOwnerResolved);
  const r = await mcp.call('verify_issue', { issueId: issueOwnerResolved, confirm: true, idempotencyKey: newIdem(), expectedUpdatedAt: row.updatedAt });
  const after = one('SELECT status FROM issues WHERE id=?', issueOwnerResolved);
  check('D-13', '写安全', 'verify_issue 负责人自证拒绝', ['陈晨(负责人)调 verify'], '403 MCP_ACTION_FORBIDDEN + businessCode=ISSUE_FORBIDDEN；状态不变', `${ec(r)} http=${r.structured?.error?.httpStatus} bc=${r.structured?.error?.businessCode} status=${after.status}`, ec(r) === 'MCP_ACTION_FORBIDDEN' && r.structured?.error?.businessCode === 'ISSUE_FORBIDDEN' && after.status === 'resolved');
}
{
  const cl = await open({ PMS_MCP_TOKEN: tokensFull[3], PMS_MCP_WRITE: '0' });
  const r = await cl.call('create_issue', { title: 'MCPX 写开关关闭', description: 'x', projectId: P, confirm: true, idempotencyKey: newIdem() });
  const ro2 = await cl.call('list_issues', { size: 1 });
  check('D-14', '写安全', 'PMS_MCP_WRITE=0 写工具 403、只读可用', ['写开关关闭客户端'], '写 MCP_ACTION_FORBIDDEN；读 ok', `write=${ec(r)} read=${okOf(ro2)}`, ec(r) === 'MCP_ACTION_FORBIDDEN' && okOf(ro2));
}
{
  const beforeCount = Number(one("SELECT COUNT(*) c FROM issues WHERE title='MCPX 审计失败'").c);
  run('ALTER TABLE mcpToolCalls RENAME TO mcpToolCalls_bak');
  let status = 0;
  let code = '';
  try {
    const headers = {
      authorization: `Bearer ${tokensFull[0]}`,
      'x-pms-mcp-tool': 'create_issue',
      'x-pms-mcp-contract': 'v2',
      'x-pms-mcp-confirmed': 'true',
      'idempotency-key': newIdem()
    };
    const r = await fetch(`${BASE}/api/issues`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'MCPX 审计失败', description: 'x', projectId: P }) });
    status = r.status;
    const j = await r.json().catch(() => null);
    code = j?.code || '';
  } finally {
    run('ALTER TABLE mcpToolCalls_bak RENAME TO mcpToolCalls');
  }
  const afterCount = Number(one("SELECT COUNT(*) c FROM issues WHERE title='MCPX 审计失败'").c);
  check('D-15', '写安全', '审计失败 500 且业务回滚', ['改名 mcpToolCalls 后以 MCP 头写 Issue'], '500 AUDIT_UNAVAILABLE，Issue 未创建', `status=${status} code=${code} before=${beforeCount} after=${afterCount}`, status === 500 && code === 'AUDIT_UNAVAILABLE' && afterCount === beforeCount);
}
{
  const row = one('SELECT updatedAt FROM requirements WHERE id=?', reqSeed);
  const r = await wmcp().call('update_requirement_draft', { requirementId: reqSeed, title: 'MCPX 草稿成功更新', expectedUpdatedAt: row.updatedAt, confirm: true, idempotencyKey: newIdem() });
  const after = one('SELECT title,status FROM requirements WHERE id=?', reqSeed);
  check('D-16', '写安全', 'update_requirement_draft 正常更新（仅 draft）', ['正确 expectedUpdatedAt'], 'ok；标题更新；状态仍 draft', `ok=${okOf(r)} title=${after?.title} status=${after?.status}`, okOf(r) && after?.title === 'MCPX 草稿成功更新' && after?.status === 'draft');
}
{
  const row = one('SELECT updatedAt FROM tasks WHERE id=?', taskInProgress);
  const r = await wmcp().call('update_task_progress', { taskId: taskInProgress, remainingHours: 6, status: 'in_progress', note: 'MCP 更新进度', expectedUpdatedAt: row.updatedAt, confirm: true, idempotencyKey: newIdem() });
  const after = one('SELECT remainingHours FROM tasks WHERE id=?', taskInProgress);
  check('D-17', '写安全', 'update_task_progress 正常更新', ['remainingHours=6'], 'ok；剩余工时写入', `ok=${okOf(r)} remaining=${after?.remainingHours}`, okOf(r) && Number(after?.remainingHours) === 6);
}
{
  const r = await wmcp().call('create_issue', { title: 'MCPX actor 覆盖', description: 'x', projectId: P, actor: '林一', user: '林一', confirm: true, idempotencyKey: newIdem() });
  const row = one("SELECT reporter FROM issues WHERE title='MCPX actor 覆盖' ORDER BY id DESC LIMIT 1");
  check('D-18', '写安全', '工具参数不能覆盖 actor', ['create_issue 传 actor/user=林一'], 'reporter 仍为陈晨', `ok=${okOf(r)} reporter=${row?.reporter}`, okOf(r) && row?.reporter === '陈晨');
}

/* ============================ E. 边界 ============================ */
{
  const row = one('SELECT updatedAt FROM tasks WHERE id=?', taskDone);
  const r = await wmcp().call('update_task_progress', { taskId: taskDone, status: 'done', expectedUpdatedAt: row.updatedAt, confirm: true, idempotencyKey: newIdem() });
  const after = one('SELECT status FROM tasks WHERE id=?', taskDone);
  check('E-01', '边界', '任务不能置 done（schema 已移除 done）', ['status=done'], '拒绝；状态仍 done', `isError=${r.isError} code=${ec(r)} status=${after?.status}`, (r.isError || ['MCP_ACTION_FORBIDDEN', 'MCP_VALIDATION_ERROR'].includes(ec(r))) && after?.status === 'done');
}
{
  const row = one('SELECT updatedAt FROM tasks WHERE id=?', taskInProgress);
  const before = one('SELECT remainingHours FROM tasks WHERE id=?', taskInProgress);
  const r = await wmcp().call('update_task_progress', { taskId: taskInProgress, status: 'in_progress', remainingHours: 0, expectedUpdatedAt: row.updatedAt, confirm: true, idempotencyKey: newIdem() });
  const after = one('SELECT status,remainingHours FROM tasks WHERE id=?', taskInProgress);
  check('E-02', '边界', '任务不能写 0 剩余', ['remainingHours=0'], 'MCP_ACTION_FORBIDDEN；剩余工作不变', `${ec(r)} remaining=${before?.remainingHours}->${after?.remainingHours}`, ec(r) === 'MCP_ACTION_FORBIDDEN' && Number(after?.remainingHours) === Number(before?.remainingHours));
}
{
  const row = one('SELECT updatedAt FROM tasks WHERE id=?', taskPendingAcc);
  const r = await wmcp().call('update_task_progress', { taskId: taskPendingAcc, remainingHours: 8, expectedUpdatedAt: row.updatedAt, confirm: true, idempotencyKey: newIdem() });
  const after = one('SELECT remainingHours FROM tasks WHERE id=?', taskPendingAcc);
  check('E-03', '边界', '有 pending 验收时 409 且库值不变', ['待验收任务更新进度 remaining=8'], '409 MCP_CONFLICT + businessCode=TASK_ACCEPTANCE_PENDING；remainingHours 不变', `${ec(r)} bc=${r.structured?.error?.businessCode} http=${r.structured?.error?.httpStatus} remaining=${after?.remainingHours}`, ec(r) === 'MCP_CONFLICT' && r.structured?.error?.businessCode === 'TASK_ACCEPTANCE_PENDING' && Number(after?.remainingHours) !== 8);
}
{
  const row = one('SELECT updatedAt FROM issues WHERE id=?', issueOpen);
  const r = await wmcp().call('verify_issue', { issueId: issueOpen, expectedUpdatedAt: row.updatedAt, confirm: true, idempotencyKey: newIdem() });
  const after = one('SELECT status FROM issues WHERE id=?', issueOpen);
  check('E-04', '边界', 'verify_issue 仅 resolved', ['对 open Issue 验证'], 'MCP_CONFLICT/ACTION_FORBIDDEN；状态不变', `${ec(r)} status=${after.status}`, ['MCP_CONFLICT', 'MCP_ACTION_FORBIDDEN'].includes(ec(r)) && after.status === 'open');
}
{
  const r = await mcp.call('get_project', { projectId: 999999 });
  check('E-05', '边界', '不存在实体 404', ['get_project(999999)'], 'MCP_NOT_FOUND', ec(r), ec(r) === 'MCP_NOT_FOUND');
}
{
  const r = await wmcp().call('update_issue', { issueId: issueOpen, resolution: '绕过状态机', confirm: true, idempotencyKey: newIdem(), expectedUpdatedAt: one('SELECT updatedAt FROM issues WHERE id=?', issueOpen).updatedAt });
  const after = one('SELECT status FROM issues WHERE id=?', issueOpen);
  check('E-06', '边界', 'update_issue 不能写解决说明', ['传 resolution'], '拒绝；状态不变', `code=${ec(r)} status=${after.status}`, r.isError && after.status === 'open');
}

/* ============================ F. 兼容与开关 ============================ */
{
  const r = await mcp.call('get_my_workspace', {});
  const s = r.structured || {};
  check('F-01', '兼容', 'legacy get_my_workspace 结构', ['无参'], 'ok + actor + inbox + meta', `actor=${Boolean(s.actor?.name)} inbox=${Boolean(s.inbox)} meta=${Boolean(s.meta)}`, s.ok === true && Boolean(s.actor?.name) && Boolean(s.inbox) && Boolean(s.meta));
}
{
  const r = await mcp.call('list_my_tasks', { size: 5 });
  const s = r.structured || {};
  check('F-02', '兼容', 'legacy list_my_tasks 结构', ['size=5'], 'ok + items 数组', `ok=${s.ok} items=${Array.isArray(s.items)} n=${(s.items || []).length}`, s.ok === true && Array.isArray(s.items) && s.items.length > 0);
}
{
  const r = await mcp.call('get_project', { projectId: P });
  const s = r.structured || {};
  check('F-03', '兼容', 'legacy get_project 结构', ['projectId=4'], 'ok + 项目字段 + meta', `ok=${s.ok} code=${s.project?.code || s.code || ''}`, s.ok === true && Boolean(s.project?.code || s.code || s.id));
}
{
  const r = await wmcp().call('create_issue', { title: 'MCPX legacy 建单', description: 'legacy 工具写入', projectId: P, confirm: true, idempotencyKey: newIdem() });
  const row = one("SELECT id FROM issues WHERE title='MCPX legacy 建单'");
  check('F-04', '兼容', 'legacy create_issue 仍可用', ['confirm + key 调用'], 'ok；Issue 落库', `ok=${okOf(r)} id=${row?.id}`, okOf(r) && Boolean(row));
}
{
  const v2off = await open({ PMS_MCP_TOKEN: tokensFull[0], PMS_MCP_TOOLS_V2: '0' });
  const t = await v2off.tools();
  let newToolErr = false;
  try { const call = await v2off.call('list_projects', {}); newToolErr = call.isError; } catch { newToolErr = true; }
  check('F-05', '开关', 'PMS_MCP_TOOLS_V2=0 只注册 4 工具', ['客户端 listTools + 调用新工具'], '4 个工具；新工具不可用', `tools=${t.map((x) => x.name).sort().join(',')}; newErr=${newToolErr}`, t.length === 4 && ['get_my_workspace', 'list_my_tasks', 'get_project', 'create_issue'].every((n) => t.some((x) => x.name === n)) && newToolErr);
}
{
  const called = new Set();
  const plan = [['get_my_workspace', {}], ['list_requirements', {}], ['list_projects', {}], ['get_project', { projectId: P }], ['get_project_summary', { projectId: P }], ['list_issues', { projectId: P }], ['get_issue', { issueId: issueOpen }], ['list_my_tasks', {}], ['get_task', { taskId: taskInProgress }], ['list_software_versions', {}], ['get_upgrade_release', { releaseId }], ['get_entity_links', { entityType: 'project', entityId: P }], ['list_weekly_reports', { projectId: P }], ['get_weekly_report', { reportId }], ['get_department_board', {}]];
  for (const [t, args] of plan) {
    const client = t === 'get_department_board' ? mcpLuo : mcpAdmin;
    const r = await client.call(t, args);
    if (okOf(r)) called.add(t);
  }
  check('F-06', 'stdio', '真实 stdio 客户端成功调用 ≥10 个工具', ['逐个 tools/call 统计成功'], '≥10', `成功=${called.size}: ${[...called].join(',')}`, called.size >= 10);
}


/* ============================ H. 契约细节（本轮修复） ============================ */
{
  const t = tools.find((x) => x.name === 'update_task_progress');
  const statusEnum = t?.inputSchema?.properties?.status?.enum || [];
  check('H-01', '契约', 'update_task_progress 入参不含 done', ['tools/list schema'], 'status enum 仅 todo/in_progress/blocked', `enum=${statusEnum.join(',')}`, ['todo', 'in_progress', 'blocked'].every((x) => statusEnum.includes(x)) && !statusEnum.includes('done'));
}
{
  const r = await mcp.call('list_my_tasks', { size: 10 });
  const s = r.structured || {};
  const items = s.items || s.data?.items || [];
  const okShape = items.length > 0 && items.every((it) => Number(it.taskId) > 0 && ['todo', 'in_progress', 'done'].includes(String(it.status)) && Number(it.progress) >= 0 && Number(it.progress) <= 100 && Array.isArray(it.assignees) && typeof it.overdue === 'boolean');
  check('H-02', '契约', 'list_my_tasks 工作项口径', ['size=10'], 'items 含 taskId/status/progress/assignees/overdue', `n=${items.length} shape=${okShape} sample=${JSON.stringify(items[0] || {}).slice(0, 120)}`, s.ok === true && okShape);
}
{
  const r = await mcp.call('list_my_tasks', { size: 20, overdueOnly: true });
  const items = r.structured?.items || r.structured?.data?.items || [];
  check('H-03', '契约', 'list_my_tasks overdueOnly 过滤', ['overdueOnly=true'], '返回项 overdue 全为 true', `n=${items.length} allOverdue=${items.every((x) => x.overdue === true)}`, okOf(r) && items.every((x) => x.overdue === true));
}
{
  const r = await mcpAdmin.call('get_software_version', { softwareId: 1, version: '6.5' });
  const payload = r.structured?.data && r.structured.data.version ? r.structured.data : (r.structured || {});
  const v = payload.version || {};
  const hasField = Object.prototype.hasOwnProperty.call(v, 'artifacts');
  const arts = Array.isArray(v.artifacts) ? v.artifacts : [];
  const okArt = arts.length === 0 || arts.every((a) => Boolean(a.sha256) && Number(a.sizeBytes) > 0);
  check('H-04', '契约', 'get_software_version 返回 artifacts', ['softwareId=1 version=6.5'], '含 artifacts 字段；有制品时含 sha256/sizeBytes', `field=${hasField} n=${arts.length} ok=${okArt}`, okOf(r) && hasField && okArt);
}
const longDesc = '长文本截断验证。'.repeat(150); // 1200 字
{
  const c = await wmcp().call('create_issue', { title: 'MCPX 长文本', description: longDesc, projectId: P, owner: '顾行', verifier: '谭静', confirm: true, idempotencyKey: newIdem() });
  const id = c.structured?.data?.issue?.id;
  const d = await mcp.call('get_issue', { issueId: id });
  const iss = d.structured?.data?.issue || {};
  const len = String(iss.description || '').length;
  check('H-05', '契约', 'includeFullText=false 截断 500 并标注 truncated', ['1200 字描述，默认读取'], 'description≤501（含省略号）；data.truncated=true', `ok=${okOf(d)} len=${len} truncated=${d.structured?.data?.truncated}`, okOf(c) && okOf(d) && len <= 501 && d.structured?.data?.truncated === true);
  const f = await mcp.call('get_issue', { issueId: id, includeFullText: true });
  const full = f.structured?.data?.issue || {};
  const flen = String(full.description || '').length;
  check('H-06', '契约', 'includeFullText=true 返回完整（≤5000）', ['同 Issue'], 'description=1200；data.truncated=false', `len=${flen} truncated=${f.structured?.data?.truncated}`, okOf(f) && flen === longDesc.length && f.structured?.data?.truncated === false);
}
{
  const r = await mcp.call('list_weekly_reports', { size: 5 });
  const items = r.structured?.data?.items || [];
  const okShape = items.length > 0 && items.every((x) => Object.prototype.hasOwnProperty.call(x, 'confirmProgress') && Object.prototype.hasOwnProperty.call(x, 'objections') && typeof x.overdue === 'boolean');
  check('H-07', '契约', 'list_weekly_reports 含确认进度/异议/逾期', ['size=5'], 'confirmProgress/objections/overdue 字段齐全', `n=${items.length} shape=${okShape} first=${JSON.stringify(items[0] || {}).slice(0, 120)}`, okOf(r) && okShape);
}

for (const c of clients) c.close();
fs.writeFileSync(`${RT}/results-mcp.json`, JSON.stringify(results, null, 2));
const pass = results.filter((x) => x.status === 'PASS').length;
const fail = results.filter((x) => x.status === 'FAIL').length;
console.log(`\nMCP 完成 ${results.length} 条，PASS ${pass} / FAIL ${fail}`);
fs.writeFileSync(`${RT}/fixtures.json`, JSON.stringify({ project: P, hiddenP, hiddenIssue, taskInProgress, taskDone, taskPendingAcc, issueOpen, issueResolved, issueOwnerResolved, reqSeed, releaseId, reportId }, null, 2));
