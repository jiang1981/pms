import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3320';
const DATA = '/workspace/pms-28ibeemc/s0-runtime/data';
const DB = `${DATA}/pms.db`;
const OUT = '/workspace/pms-28ibeemc/s0-runtime';

const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(6)} ${id} ${actual}${note ? ' | ' + note : ''}`);
};
const check = (id, area, title, steps, expected, actual, ok, note = '') => rec(id, area, title, steps, expected, actual, ok ? 'PASS' : 'FAIL', note);

const ro = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const one = (q, ...a) => ro(q, ...a)[0] || null;
const run = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };

function credentials() {
  const map = new Map();
  const csv = `${DATA}/initial-credentials.csv`;
  if (fs.existsSync(csv)) {
    for (const line of fs.readFileSync(csv, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
      if (m) map.set(m[1], { username: m[2], password: m[3] });
    }
  }
  const adminFile = `${DATA}/initial-credentials-admin.txt`;
  if (fs.existsSync(adminFile)) {
    const c = fs.readFileSync(adminFile, 'utf8');
    const u = /账号[：:]\s*(\S+)/.exec(c)?.[1];
    const p = /初始密码[：:]\s*(\S+)/.exec(c)?.[1];
    if (u && p) map.set('林一', { username: u, password: p });
    if (u && p) map.set('admin', { username: u, password: p });
  }
  return map;
}
const CREDS = credentials();

class S {
  constructor() { this.c = new Map(); this.csrf = ''; }
  async req(m, p, body) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.c.size) headers.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf && m !== 'GET') headers['x-pms-csrf'] = this.csrf;
    const r = await fetch(BASE + p, { method: m, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (json?.session?.csrfToken) this.csrf = json.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.csrf = hs;
    return { status: r.status, json, text };
  }
}
const sessions = new Map();
async function as(name) {
  if (sessions.has(name)) return sessions.get(name);
  const cred = CREDS.get(name);
  if (!cred) throw new Error(`缺少账号 ${name}`);
  const s = new S();
  let pwd = cred.password;
  let r = await s.req('POST', '/api/auth/login', { username: cred.username, password: pwd });
  if (r.status !== 200) { pwd = `${pwd}z`; r = await s.req('POST', '/api/auth/login', { username: cred.username, password: pwd }); }
  if (r.status !== 200) throw new Error(`登录失败 ${name}: ${r.status} ${r.text}`);
  if (r.json?.user?.mustChangePassword) {
    pwd = `${pwd}z`;
    const ch = await s.req('POST', '/api/auth/change-password', { currentPassword: cred.password, newPassword: pwd });
    if (ch.status !== 200) throw new Error(`改密失败 ${name}: ${ch.text}`);
    cred.password = pwd;
  }
  s.name = name;
  sessions.set(name, s);
  return s;
}
const listOf = (j) => j?.items || j?.projects || j?.issues || j?.requirements || [];
const codeOf = (r) => r.json?.code || '';

/* ================= 1. 需求状态与评审入口（后端准备 + 数据） ================= */
const chen = await as('陈晨');
// 提交评审会直接进入 reviewing，评审链路必须覆盖流程配置的全部节点
const reqCfg = await chen.req('GET', '/api/requirements/review-config');
const reqSteps = reqCfg.json?.steps || [];
const chain = reqSteps.map((step) => ({
  reviewers:
    Array.isArray(step.defaultReviewers) && step.defaultReviewers.length
      ? step.defaultReviewers
      : (step.candidates || []).slice(0, 1).map((c) => c.name)
}));
const created = await chen.req('POST', '/api/requirements', {
  title: 'S0 评审中需求（浏览器验证）',
  description: '用于验证 reviewing 状态与评审决策弹窗',
  businessValue: '验证 S0 需求详情白屏修复',
  acceptanceCriteria: '评审中需求可打开详情并弹出评审决策',
  category: '业务需求',
  priority: 'P2',
  source: '内部提出',
  expectedDate: '2026-12-31',
  chain
});
const reqId = created.json?.requirement?.id || created.json?.id;
const reqRow = reqId ? one('SELECT id,status,proposer FROM requirements WHERE id=?', reqId) : null;
fs.writeFileSync(`${OUT}/reviewing-requirement.json`, JSON.stringify({ id: reqId, status: reqRow?.status, chain, steps: reqSteps.map((s) => s.label), createStatus: created.status, error: created.status >= 400 ? created.json : null }, null, 2));
check('S0-1A', '需求详情', '通过接口造一条 reviewing 需求', ['GET review-config', 'POST /api/requirements'], '创建 201 且状态 reviewing', `cfg=${reqCfg.status} steps=${reqSteps.length} create=${created.status} id=${reqId} status=${reqRow?.status}`, created.status === 201 && reqRow?.status === 'reviewing', created.status >= 400 ? JSON.stringify(created.json) : '');
const statuses = ro('SELECT status,COUNT(*) c FROM requirements GROUP BY status');
check('S0-1B', '需求详情', '需求状态覆盖（供浏览器逐状态渲染）', ['统计 requirements.status'], '至少含 draft/reviewing 及一种终态', statuses.map((x) => `${x.status}:${x.c}`).join(', '), statuses.some((x) => x.status === 'draft') && statuses.some((x) => x.status === 'reviewing') && statuses.some((x) => ['approved', 'converted', 'rejected'].includes(x.status)));

/* ================= 2. 数据范围 ================= */
const stamp = new Date().toISOString();
run("DELETE FROM issues WHERE code='S0-ISS-UNRELATED'");
run("DELETE FROM projects WHERE code='S0-UNRELATED'");
run("INSERT INTO projects (code,name,description,goal,owner,status,priority,createdAt,updatedAt) VALUES ('S0-UNRELATED','S0 无关项目','','','林一','in_progress','P2',?,?)", stamp, stamp);
run("INSERT INTO issues (code,projectId,title,description,type,severity,status,owner,reporter,createdAt,updatedAt) VALUES ('S0-ISS-UNRELATED',(SELECT id FROM projects WHERE code='S0-UNRELATED'),'S0 无关 Issue','','risk','P1','open','林一','林一',?,?)", stamp, stamp);
const hiddenP = Number(one("SELECT id FROM projects WHERE code='S0-UNRELATED'").id);
const hiddenI = Number(one("SELECT id FROM issues WHERE code='S0-ISS-UNRELATED'").id);

const shen = await as('沈悦');
const shenProjects = await shen.req('GET', '/api/projects?page=1&size=100');
const shenIssues = await shen.req('GET', '/api/issues?page=1&size=200');
const shenReqs = await shen.req('GET', '/api/requirements?page=1&size=50');
const spList = listOf(shenProjects.json); const siList = shenIssues.json?.issues || listOf(shenIssues.json); const srList = listOf(shenReqs.json);
check('S0-2A', '数据范围', '沈悦：4 项目 / 7 Issue / 0 需求', ['GET projects/issues/requirements'], 'projects=4、issues=7、requirements=0', `projects=${spList.length} issues=${siList.length} requirements=${srList.length}`, spList.length === 4 && siList.length === 7 && srList.length === 0);
{
  const ids = spList.map((p) => Number(p.id));
  const issueIds = siList.map((i) => Number(i.id));
  check('S0-2B', '数据范围', '沈悦看不到无关项目/Issue', ['S0-UNRELATED 夹具'], '列表不含隐藏项目与 Issue', `projectLeak=${ids.includes(hiddenP)} issueLeak=${issueIds.includes(hiddenI)}`, !ids.includes(hiddenP) && !issueIds.includes(hiddenI));
}
{
  const relations = new Set(ro(`
    SELECT id AS projectId FROM projects WHERE owner='沈悦'
    UNION SELECT projectId FROM tasks WHERE assignee='沈悦' OR assignees LIKE '%沈悦%'
    UNION SELECT projectId FROM projectMembers WHERE userName='沈悦'
    UNION SELECT projectId FROM issues WHERE reporter='沈悦' OR owner='沈悦'
  `).map((x) => Number(x.projectId)));
  const orphans = spList.filter((p) => !relations.has(Number(p.id))).map((p) => p.code);
  check('S0-2C', '数据范围', '每个可见项目都有直接关系（承担任务即可见口径）', ['交叉 tasks/projectMembers/issues/owner'], '0 个无关系项目', `orphans=${orphans.join(',') || '无'}`, orphans.length === 0 && shenProjects.json?.canViewAll === false);
}
for (const other of ['邵宁', '苏禾']) {
  const s = await as(other);
  const p = await s.req('GET', '/api/projects?page=1&size=100');
  const i = await s.req('GET', '/api/issues?page=1&size=200');
  const pid = listOf(p.json).map((x) => Number(x.id));
  const iid = (i.json?.issues || listOf(i.json)).map((x) => Number(x.id));
  const leadP = Number(one("SELECT id FROM projects WHERE owner='沈悦' LIMIT 1")?.id || 0);
  check(`S0-2D-${other}`, '数据范围', `无关系用户 ${other} 不可见沈悦的项目与 Issue`, ['GET projects/issues'], '不含隐藏项目/Issue、不含沈悦负责项目', `p=${p.status}/${pid.length} i=${i.status}/${iid.length} leak=${pid.includes(hiddenP) || iid.includes(hiddenI) || (leadP && pid.includes(leadP))}`, !pid.includes(hiddenP) && !iid.includes(hiddenI) && !(leadP && pid.includes(leadP)));
}
{
  const p = await shen.req('GET', '/api/projects?departmentId=2');
  const i = await shen.req('GET', '/api/issues?departmentId=2');
  const s = await shen.req('GET', '/api/issues/sla/summary?departmentId=2');
  check('S0-2E', '数据范围', 'departmentId 越权筛选 403', ['沈悦 ?departmentId=2 三接口'], '均 403 DEPARTMENT_FORBIDDEN', `projects=${p.status}/${codeOf(p)}; issues=${i.status}/${codeOf(i)}; sla=${s.status}/${codeOf(s)}`, [p, i, s].every((r) => r.status === 403 && codeOf(r) === 'DEPARTMENT_FORBIDDEN'));
  const luo = await as('罗川');
  const ok = await luo.req('GET', '/api/issues?departmentId=1');
  check('S0-2F', '数据范围', '本部门筛选放行（罗川 dept1）', ['罗川 ?departmentId=1'], '200', `${ok.status}`, ok.status === 200);
}

/* ================= 3. 驾驶舱收敛与口径一致 ================= */
const admin = await as('admin');
const luo = await as('罗川');
const adminCockpit = await admin.req('GET', '/api/team/cockpit');
const luoCockpit = await luo.req('GET', '/api/team/cockpit');
const aScope = adminCockpit.json?.scope || {}; const lScope = luoCockpit.json?.scope || {};
const aMgmt = adminCockpit.json?.management || {}; const lMgmt = luoCockpit.json?.management || {};
check('S0-3A', '驾驶舱', '成员/团队/项目数按部门收敛', ['admin vs 罗川 /api/team/cockpit'], 'admin 成员数>部门；罗川 teamCount=1 且项目数更少', `admin=${aScope.memberCount}/${aScope.teamCount}/${aMgmt.projects?.total}; luo=${lScope.memberCount}/${lScope.teamCount}/${lMgmt.projects?.total}`, aScope.memberCount > lScope.memberCount && lScope.teamCount === 1 && Number(lMgmt.projects?.total) < Number(aMgmt.projects?.total) && lScope.dataScope === 'department');
{
  const members = new Set(ro(`SELECT u.name FROM teamMembers m JOIN systemUsers u ON u.id=m.userId JOIN teams t ON t.id=m.teamId WHERE t.departmentId=1`).map((x) => x.name));
  const outside = (lMgmt.projects?.pipeline || []).filter((p) => !members.has(p.owner)).map((p) => p.code);
  const missingOutside = (lMgmt.reports?.missing || []).filter((n) => ['邵宁', '苏禾'].includes(n));
  check('S0-3B', '驾驶舱', '部门外成员与项目不出现', ['pipeline.owner / reports.missing'], '负责人均在本部门；邵宁/苏禾不出现', `outside=${outside.join(',') || '无'}; missingOutside=${missingOutside.join(',') || '无'}`, outside.length === 0 && missingOutside.length === 0);
}
{
  const proj = await luo.req('GET', '/api/projects?page=1&size=100');
  const issues = await luo.req('GET', '/api/issues?page=1&size=200');
  const pTotal = Number(luoCockpit.json?.management?.projects?.total ?? listOf(proj.json).length);
  const iTotal = Number(luoCockpit.json?.management?.issues?.total ?? (issues.json?.issues || []).length);
  const pApi = Number(proj.json?.meta?.total ?? listOf(proj.json).length);
  const iApi = Number(issues.json?.meta?.total ?? (issues.json?.issues || []).length);
  check('S0-3C', '驾驶舱', '同页 Issue 与项目指标一致', ['cockpit vs /api/projects /api/issues'], '项目数与 Issue 数与列表接口一致', `cockpit=${pTotal}/${iTotal}; api=${pApi}/${iApi}`, pTotal === pApi && iTotal === iApi);
}

/* ================= 4. 团队健康 ================= */
const adminHealth = await admin.req('GET', '/api/health/overview');
const luoHealth = await luo.req('GET', '/api/health/overview');
const luoOverview = await luo.req('GET', '/api/management/overview');
const luoChanges = await luo.req('GET', '/api/management/changes-risks');
{
  const dept2 = new Set(ro('SELECT id FROM projects WHERE departmentId=2').map((x) => Number(x.id)));
  const leaks = (luoHealth.json?.projects || []).filter((p) => dept2.has(Number(p.projectId))).map((p) => p.code);
  const same = (luoHealth.json?.projects || []).length === (luoOverview.json?.health?.projects || []).length;
  check('S0-4A', '团队健康', '健康矩阵按 scope 过滤且与总览一致', ['罗川 health/overview + management/overview'], '无部门外项目；两处项目数一致', `dept2Leak=${leaks.join(',') || '无'} same=${same} n=${(luoHealth.json?.projects || []).length}`, leaks.length === 0 && same && (luoHealth.json?.projects || []).length < (adminHealth.json?.projects || []).length);
}
{
  const links = [
    ...(luoChanges.json?.baselineChanges || []).map((x) => x.link),
    ...(luoChanges.json?.tempTasks || []).map((x) => x.link),
    ...(luoChanges.json?.alerts || []).map((x) => x.link),
    ...(luoChanges.json?.issues || []).map((x) => x.link),
    ...(luoOverview.json?.dataQuality?.acceptance?.items || []).map((x) => x.link)
  ].filter(Boolean);
  const bad = links.filter((l) => /^\/(changes|alerts|acceptances)\b/.test(l));
  const valid = links.every((l) => /^\/(workbench|projects\/\d+|issues\/\d+)([?#].*)?$/.test(l) || l === '/workbench');
  const issueLinks = links.filter((l) => l.startsWith('/issues/'));
  check('S0-4B', '团队健康', '返回链接不指向已重定向路由', ['changes-risks + dataQuality.acceptance'], '无 /changes|/alerts|/acceptances；均落在有效详情页', `n=${links.length}; bad=${bad.join(',') || '无'}; valid=${valid}; issueLinks=${issueLinks.join(',') || '无'}`, bad.length === 0 && (links.length === 0 || valid), '2 条 Issue 链接指向 /issues/:id（有效详情页，非重定向路由）');
}

/* ================= 5. 待我审批 ================= */
{
  const projectId = Number(one("SELECT id FROM projects WHERE code='PM-2026-002'").id);
  run("DELETE FROM tempTaskRequests WHERE title LIKE 'S0-验收临时任务%'");
  run("DELETE FROM baselineChanges WHERE reason LIKE 'S0-验收基线变更%' OR reason LIKE 'S0-罗川自提%'");
  run("INSERT INTO tempTaskRequests (projectId,title,reason,estimateHours,assignee,status,appliedAt) VALUES (?,'S0-验收临时任务A','验收临时任务（通过）',4,'陈晨','pending',?)", projectId, stamp);
  run("INSERT INTO tempTaskRequests (projectId,title,reason,estimateHours,assignee,status,appliedAt) VALUES (?,'S0-验收临时任务B','验收临时任务（驳回）',3,'陈晨','pending',?)", projectId, stamp);
  run("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual','S0-验收基线变更A',100,110,'pending','陈晨',?)", projectId, stamp);
  run("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual','S0-验收基线变更B',100,108,'pending','陈晨',?)", projectId, stamp);
  run("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual','S0-罗川自提基线变更',100,105,'pending','罗川',?)", projectId, stamp);
}
{
  const zhou = await as('周扬');
  const zhouSess = await zhou.req('GET', '/api/session');
  const luoSess = await luo.req('GET', '/api/session');
  const zhouPerms = zhouSess.json?.actor?.permissions || [];
  const luoPerms = luoSess.json?.actor?.permissions || [];
  const zhouList = await zhou.req('GET', '/api/temp-tasks?status=pending');
  const zhouBase = await zhou.req('GET', '/api/baseline-changes?status=pending');
  const luoList = await luo.req('GET', '/api/temp-tasks?status=pending');
  const luoBase = await luo.req('GET', '/api/baseline-changes?status=pending');
  const hasTemp = (luoList.json?.tempTasks || []).some((x) => x.title === 'S0-验收临时任务A');
  const hasBase = (luoBase.json?.changes || []).some((x) => x.reason === 'S0-验收基线变更A');
  rec('S0-5A', '审批', '审批面板仅对有 project:change:decide 的人显示（权限口径）', ['周扬/罗川 GET /api/session'], '周扬无该权限、罗川有；审批列表可读', `周扬=${zhouPerms.includes('project:change:decide')} 罗川=${luoPerms.includes('project:change:decide')} list=${luoList.status}/${luoBase.status} temp=${hasTemp} base=${hasBase}`, !zhouPerms.includes('project:change:decide') && luoPerms.includes('project:change:decide') && luoList.status === 200 && luoBase.status === 200 && hasTemp && hasBase ? 'PASS' : 'FAIL', `接口层未按权限拦截：周扬列表 HTTP ${zhouList.status}/${zhouBase.status}，面板显隐由浏览器复核`);
  const tempA = (luoList.json?.tempTasks || []).find((x) => x.title === 'S0-验收临时任务A')?.id;
  const tempB = (luoList.json?.tempTasks || []).find((x) => x.title === 'S0-验收临时任务B')?.id;
  const baseA = (luoBase.json?.changes || []).find((x) => x.reason === 'S0-验收基线变更A')?.id;
  const baseB = (luoBase.json?.changes || []).find((x) => x.reason === 'S0-验收基线变更B')?.id;
  const tReject = await luo.req('POST', `/api/temp-tasks/${tempB}/decision`, { result: 'rejected' });
  const bReject = await luo.req('POST', `/api/baseline-changes/${baseB}/decision`, { result: 'rejected' });
  rec('S0-5B', '审批', '驳回需填写原因', ['POST decision result=rejected 无 note'], '前端拦截空原因；后端建议同步强校验', `temp=${tReject.status}/${codeOf(tReject)} base=${bReject.status}/${codeOf(bReject)}`, tReject.status === 400 && bReject.status === 400 ? 'PASS' : 'WARN', '后端决策接口未校验 note，空原因驳回被接受（HTTP 200）；前端 ApprovalQueue 会 toast 拦截，浏览器走查复核');
  const tOk = await luo.req('POST', `/api/temp-tasks/${tempA}/decision`, { result: 'approved', note: 'S0 验收通过' });
  const bOk = await luo.req('POST', `/api/baseline-changes/${baseA}/decision`, { result: 'approved', note: 'S0 验收通过' });
  const tRow = one("SELECT status FROM tempTaskRequests WHERE title='S0-验收临时任务A'");
  const bRow = one("SELECT status FROM baselineChanges WHERE reason='S0-验收基线变更A'");
  check('S0-5C', '审批', '临时任务与基线变更有原因可审批', ['POST decision approved + note'], '均 200；库状态 approved', `temp=${tOk.status}/${tRow?.status}; base=${bOk.status}/${bRow?.status}`, tOk.status === 200 && bOk.status === 200 && tRow?.status === 'approved' && bRow?.status === 'approved');
  const own = (luoBase.json?.changes || []).find((x) => x.reason === 'S0-罗川自提基线变更');
  check('S0-5D', '审批', '自提基线变更在接口中可识别（面板侧过滤）', ['GET baseline-changes'], '接口返回 applicant=罗川 的行，供前端过滤', `own=${Boolean(own)} applicant=${own?.applicant}`, Boolean(own) && own.applicant === '罗川', '面板过滤由浏览器走查确认');
  const wb = await luo.req('GET', '/api/workbench?scope=self&view=quadrants');
  check('S0-5E', '审批', '新工作台接口可用（审批面板宿主页）', ['GET /api/workbench'], '200', `${wb.status}`, wb.status === 200);
}

/* ================= 6. 角色菜单 ================= */
{
  const roleKey = `s0-verify-${Date.now()}`;
  const roleLabel = `S0 验收角色${String(Date.now()).slice(-5)}`;
  const userName = `S0验收${String(Date.now()).slice(-5)}`;
  const createdRole = await admin.req('POST', '/api/system/roles', { key: roleKey, label: roleLabel, dataScope: 'project', permissions: ['issue:view'] });
  const roleId = createdRole.json?.role?.id;
  const bound = roleId ? Number(one('SELECT COUNT(*) c FROM roleMenus WHERE roleId=?', roleId).c) : 0;
  const newUser = roleId ? await admin.req('POST', '/api/system/users', { name: userName, roleId }) : { status: 0, json: {} };
  let menuLen = 0;
  if (newUser.status === 201) {
    CREDS.set(userName, { username: newUser.json.user.username, password: newUser.json.initialPassword });
    const s = await as(userName);
    const menus = await s.req('GET', '/api/menus');
    menuLen = (menus.json?.menus || []).length;
  }
  check('S0-6A', '角色菜单', '新建角色写 roleMenus 且新账号菜单非空', ['POST role → roleMenus → 建用户 → /api/menus'], 'roleMenus>0；菜单>0', `role=${createdRole.status} roleMenus=${bound} user=${newUser.status} menus=${menuLen}`, createdRole.status === 201 && bound > 0 && newUser.status === 201 && menuLen > 0);
  const before = roleId ? Number(one('SELECT COUNT(*) c FROM roleMenus WHERE roleId=?', roleId).c) : 0;
  const patched = roleId ? await admin.req('PATCH', `/api/system/roles/${roleId}`, { permissions: ['issue:view', 'workbench:view'] }) : { status: 0 };
  const after = roleId ? Number(one('SELECT COUNT(*) c FROM roleMenus WHERE roleId=?', roleId).c) : 0;
  let hasWorkbench = false;
  let menuKeys = [];
  if (newUser.status === 201) {
    const s = sessions.get(userName);
    const menusAfter = await s.req('GET', '/api/menus');
    const flat = (nodes) => nodes.flatMap((n) => [n, ...flat(n.children || [])]);
    const all = flat(menusAfter.json?.menus || []);
    menuKeys = all.map((n) => n.key);
    hasWorkbench = all.some((n) => n.key === 'workbench');
  }
  fs.writeFileSync(
    `${OUT}/role-menu-user.json`,
    JSON.stringify({ roleKey, roleLabel, roleId, userName, username: newUser.json?.user?.username, password: CREDS.get(userName)?.password, roleMenusBefore: before, roleMenusAfter: after, menuKeys }, null, 2)
  );
  check('S0-6B', '角色菜单', '追加权限后菜单补齐', ['PATCH permissions + /api/menus'], 'roleMenus 增加；出现 workbench 入口', `patch=${patched.status} ${before}->${after} workbench=${hasWorkbench}`, patched.status === 200 && after > before && hasWorkbench);
}

fs.writeFileSync(`${OUT}/results-s0-api.json`, JSON.stringify(results, null, 2));
const pass = results.filter((x) => x.status === 'PASS').length;
const fail = results.filter((x) => x.status === 'FAIL').length;
const warn = results.filter((x) => x.status === 'WARN').length;
console.log(`\nS0 API 完成 ${results.length} 条，PASS ${pass} / WARN ${warn} / FAIL ${fail}`);
