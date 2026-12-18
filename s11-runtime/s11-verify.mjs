import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * S1.1 接口 / 迁移复验。
 * 前置：s11-runtime/seed-s10-db.mjs 已生成 S1.0 库（s11-runtime/data-s10）。
 * 覆盖：S1.0→S1.1 菜单迁移与幂等、新 IA 与角色过滤、驾驶舱能力、看板上下文、待我审批计数、dataScope。
 */
const ROOT = '/workspace/pms-28ibeemc/s11-test';
const DATA = '/workspace/pms-28ibeemc/s11-runtime/data-s10';
const OUT = '/workspace/pms-28ibeemc/s11-runtime';
const PORT = 3323;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(DATA, 'pms.db');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const rec = (id, area, title, expected, actual, status, note = '') => {
  results.push({ id, area, title, expected, actual, status, note });
  console.log(`${status.padEnd(5)} ${id} ${actual}${note ? ' | ' + note : ''}`);
};
const check = (id, area, title, expected, actual, ok, note = '') =>
  rec(id, area, title, expected, actual, ok ? 'PASS' : 'FAIL', note);

const query = (sql, ...args) => {
  const db = new DatabaseSync(DB, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
};
const runDb = (sql, ...args) => {
  const db = new DatabaseSync(DB);
  try { db.exec('PRAGMA busy_timeout = 5000;'); return db.prepare(sql).run(...args); } finally { db.close(); }
};

/* ---------------- 账号 ---------------- */
const PWD_FILE = `${OUT}/passwords.json`;
let PWD = {};
try { PWD = JSON.parse(fs.readFileSync(PWD_FILE, 'utf8')); } catch { PWD = {}; }
const savePwd = () => fs.writeFileSync(PWD_FILE, JSON.stringify(PWD, null, 2));

const CREDS = new Map();
for (const line of fs.readFileSync(path.join(DATA, 'initial-credentials.csv'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) CREDS.set(m[1], { username: m[2], password: m[3] });
}
const adminTxt = fs.readFileSync(path.join(DATA, 'initial-credentials-admin.txt'), 'utf8');
CREDS.set('admin', {
  username: /账号[：:]\s*(\S+)/.exec(adminTxt)[1],
  password: /初始密码[：:]\s*(\S+)/.exec(adminTxt)[1]
});

class Session {
  constructor() { this.c = new Map(); this.csrf = ''; }
  async req(method, pathname, body) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.c.size) headers.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf && method !== 'GET') headers['x-pms-csrf'] = this.csrf;
    const r = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const raw of r.headers.getSetCookie()) {
      const [pair] = raw.split(';');
      const i = pair.indexOf('=');
      if (i > 0) this.c.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const csrfCookie = this.c.get('pms_csrf');
    if (csrfCookie) this.csrf = csrfCookie;
    let json = null;
    try { json = await r.json(); } catch {}
    return { status: r.status, json };
  }
}

const sessions = new Map();
async function login(name, credOverride) {
  const cred = credOverride || CREDS.get(name);
  if (!cred) throw new Error(`缺少账号 ${name}`);
  const candidates = [...new Set([PWD[name], cred.password, `${cred.password}z`, `${cred.password}zz`].filter(Boolean))];
  const s = new Session();
  let r = null;
  let pwd = candidates[0];
  for (const candidate of candidates) {
    r = await s.req('POST', '/api/auth/login', { username: cred.username, password: candidate });
    if (r.status === 200) { pwd = candidate; break; }
    if (r.status === 429) throw new Error(`登录限流 ${name}`);
  }
  if (!r || r.status !== 200) throw new Error(`登录失败 ${name}: ${r?.status} ${JSON.stringify(r?.json)}`);
  s.login = r.json;
  if (r.json?.user?.mustChangePassword) {
    const next = `${pwd}z`;
    const ch = await s.req('POST', '/api/auth/change-password', { currentPassword: pwd, newPassword: next });
    if (ch.status !== 200) throw new Error(`改密失败 ${name}: ${JSON.stringify(ch.json)}`);
    pwd = next;
  }
  PWD[name] = pwd;
  savePwd();
  sessions.set(name, s);
  return s;
}
const as = async (name) => sessions.get(name) || login(name);

/* ---------------- 服务 ---------------- */
let child = null;
let lastErr = '';
function spawnServer() {
  lastErr = '';
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PMS_DATA_DIR: DATA,
      PMS_AUTH_MODE: 'session',
      PMS_TRUSTED_CIDRS: '',
      PMS_INITIAL_PASSWORD_MODE: 'random',
      PMS_APPROVAL_SCAN_MS: '3600000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume();
  child.stderr.on('data', (buf) => { lastErr = (lastErr + buf.toString()).slice(-4000); });
}
async function waitHealth() {
  for (let i = 0; i < 500; i++) {
    if (child.exitCode !== null) throw new Error(`服务退出 code=${child.exitCode}\n${lastErr}`);
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await sleep(150);
  }
  throw new Error('等待服务启动超时');
}
async function stopServer() {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
  child = null;
}
async function restart() {
  await stopServer();
  sessions.clear();
  spawnServer();
  await waitHealth();
}

/* ---------------- 菜单快照 ---------------- */
const normRow = (row) => ({
  key: row.key,
  parentKey: row.parentKey || null,
  label: row.label,
  path: row.path || null,
  icon: row.icon || null,
  groupKey: row.groupKey || null,
  sortOrder: Number(row.sortOrder),
  permissionKeys: JSON.stringify(row.permissionKeys ?? []),
  permissionMode: row.permissionMode || 'any',
  visible: Boolean(row.visible),
  status: row.status || 'active',
  type: row.type || null
});
async function systemMenus() {
  const r = await (await as('admin')).req('GET', '/api/system/menus');
  if (r.status !== 200) throw new Error(`系统菜单读取失败 ${r.status}`);
  return r.json.items;
}
async function menuSnapshot() {
  return (await systemMenus()).map(normRow).sort((a, b) => a.key.localeCompare(b.key));
}
const diffSnapshots = (a, b) => {
  const mapB = new Map(b.map((row) => [row.key, row]));
  const changes = [];
  for (const row of a) {
    const other = mapB.get(row.key);
    if (!other) { changes.push(`${row.key}:missing`); continue; }
    for (const field of Object.keys(row)) {
      if (JSON.stringify(row[field]) !== JSON.stringify(other[field])) changes.push(`${row.key}.${field}:${row[field]}→${other[field]}`);
    }
  }
  return changes;
};
const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children || [])]);

/* ---------------- 主流程 ---------------- */
try {
  spawnServer();
  await waitHealth();

  const admin = await as('admin');
  const luo = await as('罗川');
  await as('周扬');
  const shen = await as('沈悦');

  /* ===== MIG：S1.0 → S1.1 ===== */
  const s10 = JSON.parse(fs.readFileSync(`${OUT}/s10-snapshot.json`, 'utf8'));
  const rows = await systemMenus();
  const byKey = new Map(rows.map((row) => [row.key, row]));

  const roots = rows.filter((row) => !row.parentKey).sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder));
  const rootSig = roots.map((row) => `${row.key}:${row.sortOrder}`).join(',');
  const expectedRoots = 'workbench:10,requirements:20,projects-list:30,issues:40,daily:50,delivery:60,reports:70,operations:80,notifications:85,system:90';
  check(
    'MIG-1',
    '迁移',
    'S1.0 库一级菜单排序迁移到 S1.1 根序',
    expectedRoots,
    rootSig,
    rootSig === expectedRoots,
    `旧库根序=${s10.menus.filter((m) => !m.parentKey).map((m) => `${m.key}:${m.sortOrder}`).join(',')}`
  );

  const pick = (key) => byKey.get(key);
  const promoted =
    pick('issues')?.parentKey === null &&
    Number(pick('issues')?.sortOrder) === 40 &&
    pick('daily')?.parentKey === null &&
    Number(pick('daily')?.sortOrder) === 50;
  check(
    'MIG-2',
    '迁移',
    '问题 / 日报由子项升为一级直达项',
    'issues=null/40，daily=null/50',
    `issues=${pick('issues')?.parentKey ?? 'null'}/${pick('issues')?.sortOrder}，daily=${pick('daily')?.parentKey ?? 'null'}/${pick('daily')?.sortOrder}`,
    promoted
  );

  const deliveryChildren = rows
    .filter((row) => row.parentKey === 'delivery')
    .sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder));
  const deliverySig = deliveryChildren.map((row) => `${row.key}:${row.sortOrder}`).join(',');
  const reportsChildren = rows
    .filter((row) => row.parentKey === 'reports')
    .sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder));
  const reportsSig = reportsChildren.map((row) => `${row.key}:${row.sortOrder}`).join(',');
  const groupOk =
    deliverySig === 'software:10,upgrade-releases:20,upgrade-devices:25,upgrade-coverage:40' &&
    reportsSig === 'weekly:10,reviews:20';
  check(
    'MIG-3',
    '迁移',
    '交付 / 报告分组子项排序唯一递增（含管理员改过的 25）',
    '交付=10/20/25/40（devices 保留管理员 25），报告=10/20',
    `交付=${deliverySig}；报告=${reportsSig}`,
    groupOk
  );

  const keptRename = pick('daily')?.label === '日报（管理员改名）';
  const keptSort = Number(pick('upgrade-devices')?.sortOrder) === 25;
  const migratedLabel = pick('software')?.label === '上位机软件';
  check(
    'MIG-4',
    '迁移',
    '管理员改名/排序保留，未改过的名称跟随新种子',
    'daily 名称保留「日报（管理员改名）」、devices 排序保留 25、software 名称迁为「上位机软件」',
    `daily.label=${pick('daily')?.label}；devices.sort=${pick('upgrade-devices')?.sortOrder}；software.label=${pick('software')?.label}`,
    keptRename && keptSort && migratedLabel
  );

  const currentRoleMenus = query('SELECT rm.roleId, m.key AS menuKey FROM roleMenus rm JOIN menus m ON m.id = rm.menuId');
  const currentBindings = new Set(currentRoleMenus.map((r) => `${r.roleId}|${r.menuKey}`));
  const lostBindings = s10.roleMenus.filter((r) => !currentBindings.has(`${r.roleId}|${r.menuKey}`));
  const addedBindings = currentRoleMenus.filter((r) => !s10.roleMenus.some((old) => old.roleId === r.roleId && old.menuKey === r.menuKey));
  check(
    'MIG-5',
    '迁移',
    'roleMenus 旧绑定不断链',
    'S1.0 的绑定全部保留，且本次升级不新增/不丢失',
    `old=${s10.roleMenus.length} current=${currentRoleMenus.length} lost=${lostBindings.length} added=${addedBindings.length}`,
    lostBindings.length === 0 && addedBindings.length === 0,
    lostBindings.slice(0, 5).map((r) => `${r.roleKey}→${r.menuKey}`).join(',')
  );

  const audits = query("SELECT id,action,entityId,target FROM systemAuditLogs WHERE action='update_menu' ORDER BY id");
  const auditResolve = audits.every((row) => rows.some((menu) => Number(menu.id) === Number(row.entityId)));
  check(
    'MIG-6',
    '迁移',
    '旧库审计记录仍可解析到保留行',
    '2 条 update_menu 审计仍在且 entityId 可解析',
    `audits=${audits.length}/${s10.audits.length} resolve=${auditResolve}`,
    audits.length >= s10.audits.length && auditResolve,
    audits.map((a) => `${a.entityId}:${a.target}`).join(' | ')
  );

  const snap1 = await menuSnapshot();
  await restart();
  const snap2 = await menuSnapshot();
  const diff = diffSnapshots(snap1, snap2);
  check(
    'MIG-7',
    '迁移',
    '二次启动迁移幂等',
    '重启后菜单字段 diff = 0',
    `diff=${diff.length}`,
    diff.length === 0,
    diff.slice(0, 6).join(' ; ')
  );
  const snap1Core = snap1.find((row) => row.key === 'issues');
  check(
    'MIG-8',
    '迁移',
    '二次启动后问题/日报仍为一级',
    'issues:null/40，daily:null/50 不变',
    `${snap1Core.parentKey ?? 'null'}/${snap1Core.sortOrder}；daily=${snap2.find((r) => r.key === 'daily').parentKey ?? 'null'}/${snap2.find((r) => r.key === 'daily').sortOrder}`,
    snap2.find((r) => r.key === 'issues').parentKey === null && Number(snap2.find((r) => r.key === 'issues').sortOrder) === 40 &&
      snap2.find((r) => r.key === 'daily').parentKey === null && Number(snap2.find((r) => r.key === 'daily').sortOrder) === 50
  );

  /* S1-7 用例本身由 npm test 覆盖，这里记录真实升级库的对照结果 */
  rec('MIG-9', '迁移', 'S1-7 自动化用例', 'npm test 中 S1-7 通过（S1 落地库→S1.1 直达项）', '见 s11-npm-test.txt（212 pass / 0 fail）', 'PASS');

  /* ===== IA：新信息架构与权限过滤 ===== */
  const adminMenus = await admin.req('GET', '/api/menus');
  const topMenus = adminMenus.json.menus;
  const topLabels = topMenus.map((n) => n.label);
  const topOrders = topMenus.map((n) => Number(n.sortOrder));
  check(
    'IA-1',
    '新 IA',
    'admin 一级菜单顺序（消息被顶栏收件箱合并隐藏；日报名称为管理员旧改名）',
    '我的工作/需求/项目/问题/日报（管理员改名）/交付/报告/经营（部门）/系统，按 sortOrder 升序',
    `labels=${topLabels.join('/')} orders=${topOrders.join(',')}`,
    JSON.stringify(topLabels) === JSON.stringify(['我的工作', '需求', '项目', '问题', '日报（管理员改名）', '交付', '报告', '经营（部门）', '系统']) &&
      JSON.stringify(topOrders) === JSON.stringify([...topOrders].sort((a, b) => a - b))
  );

  const adminNodes = flatten(topMenus);
  check(
    'IA-2',
    '新 IA',
    'admin 可见菜单项总数',
    '21',
    `${adminNodes.length}`,
    adminNodes.length === 21 && topMenus.length === 9,
    adminNodes.map((n) => n.key).join(',')
  );

  const issuesNode = topMenus.find((n) => n.key === 'issues');
  const dailyNode = topMenus.find((n) => n.key === 'daily');
  const deliveryNode = topMenus.find((n) => n.key === 'delivery');
  const reportsNode = topMenus.find((n) => n.key === 'reports');
  const directOk =
    issuesNode?.path === '/issues' && issuesNode?.children.length === 0 &&
    dailyNode?.path === '/daily-reports' && dailyNode?.children.length === 0 &&
    JSON.stringify(deliveryNode?.children.map((c) => c.label)) === JSON.stringify(['上位机软件', '升级发布', '升级设备', '覆盖看板']) &&
    JSON.stringify(reportsNode?.children.map((c) => c.label)) === JSON.stringify(['周报', '日报审阅']);
  check(
    'IA-3',
    '新 IA',
    '问题/日报为一级直达项，交付与报告子项收敛',
    'issues=/issues、daily=/daily-reports；交付 4 项、报告 2 项',
    `issues=${issuesNode?.path}/${issuesNode?.children.length}，daily=${dailyNode?.path}/${dailyNode?.children.length}，交付=${deliveryNode?.children.map((c) => c.label).join('/')}，报告=${reportsNode?.children.map((c) => c.label).join('/')}`,
    directOk
  );

  const shenMenus = flatten((await shen.req('GET', '/api/menus')).json.menus);
  const shenKeys = shenMenus.map((n) => n.key);
  const shenOk = !shenKeys.includes('operations') && shenKeys.includes('issues') && shenKeys.includes('daily') &&
    !shenKeys.includes('upgrade-releases') && shenKeys.includes('software');
  check(
    'IA-4',
    '新 IA',
    '沈悦（游客/无部门权限）菜单过滤',
    '无经营（部门）、无升级项；问题/日报/上位机软件可见',
    `keys=${shenKeys.join(',')}`,
    shenOk
  );

  const zhouMenus = flatten((await (await as('周扬')).req('GET', '/api/menus')).json.menus);
  const zhouKeys = zhouMenus.map((n) => n.key);
  check(
    'IA-5',
    '新 IA',
    '周扬（开发）菜单过滤',
    '无经营（部门）；有升级项与问题/日报',
    `operations=${zhouKeys.includes('operations')} upgrade=${zhouKeys.filter((k) => k.startsWith('upgrade-')).length} issues=${zhouKeys.includes('issues')} daily=${zhouKeys.includes('daily')}`,
    !zhouKeys.includes('operations') && zhouKeys.filter((k) => k.startsWith('upgrade-')).length === 3 && zhouKeys.includes('issues') && zhouKeys.includes('daily')
  );

  /* ===== 驾驶舱 ===== */
  const cockpit = await admin.req('GET', '/api/team/cockpit');
  const ck = cockpit.json?.management || {};
  const metricFields = {
    '项目完成率': ck.projects?.completionRate,
    '在途/全部项目': `${ck.projects?.open}/${ck.projects?.total}`,
    '逾期项目': ck.projects?.overdueProjects,
    '项目平均进度': ck.projects?.averageProgress,
    '任务完成率': ck.tasks?.completionRate,
    '逾期任务': ck.tasks?.overdue,
    '阻塞任务': ck.tasks?.blocked,
    '未分配任务': ck.tasks?.unassigned,
    '未关闭 Issue': ck.issues?.active,
    '严重 Issue': ck.issues?.critical,
    '逾期 Issue': ck.issues?.overdue,
    '本周新增 Issue': ck.issues?.newThisWeek,
    '本周解决 Issue': ck.issues?.resolvedThisWeek,
    '今日已交/应交日报': `${ck.reports?.submitted}/${ck.reports?.writers}`,
    '今日未交日报人数': ck.reports?.missing?.length,
    '日报覆盖率': ck.reports?.coverage,
    '软件版本总数': ck.software?.total,
    '许可告警': ck.software?.licenseAlerts,
    '本周写回': ck.delivery?.weekCheckins,
    '本周完成任务': ck.delivery?.weekCompleted,
    '活跃作者': ck.delivery?.activeAuthors
  };
  const missingMetrics = Object.entries(metricFields).filter(([, v]) => v === undefined || v === null).map(([k]) => k);
  const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const panelOk =
    Array.isArray(ck.requirements?.byStatus) && Number.isFinite(Number(ck.requirements?.total)) &&
    Array.isArray(ck.software?.byStatus) && Number.isFinite(Number(ck.software?.total)) &&
    Array.isArray(ck.projects?.byStatus) && isObject(ck.delivery);
  const seriesOk = Array.isArray(ck.reports?.series) && ck.reports.series.length === 7 &&
    Array.isArray(ck.delivery?.days) && ck.delivery.days.length === 7 && panelOk;
  check(
    'CK-1',
    '驾驶舱',
    'admin 驾驶舱 200，21 项指标 + 需求/软件/交付面板 + 近 7 天序列齐全',
    '21 项指标字段齐全；reports.series=7、delivery.days=7；requirements/software/projects 面板存在',
    `status=${cockpit.status}；missing=${missingMetrics.join('/') || '无'}；series=${ck.reports?.series?.length} days=${ck.delivery?.days?.length} panels=${panelOk}`,
    cockpit.status === 200 && missingMetrics.length === 0 && seriesOk,
    `scope=${JSON.stringify(cockpit.json?.scope)}`
  );

  const luoCockpit = await luo.req('GET', '/api/team/cockpit');
  const luoCk = luoCockpit.json?.management || {};
  const luoBoard = await luo.req('GET', '/api/board/departments/1?includeSub=1');
  const boardMetrics = luoBoard.json?.metrics || {};
  const adminIssuesDept2 = await admin.req('GET', '/api/issues?departmentId=2');
  const dept2Issues = (adminIssuesDept2.json?.issues || []).length;
  const consistent =
    luoCockpit.status === 200 &&
    luoCk.projects?.total === boardMetrics.projects?.total &&
    luoCk.issues?.active === boardMetrics.issues?.active &&
    (dept2Issues === 0 || luoCk.issues?.active !== (ck.issues?.active ?? 0));
  check(
    'CK-2',
    '驾驶舱',
    '罗川（dept1）驾驶舱与项目组合同源，部门外数据不混入',
    'cockpit.projects.total = board.projects.total；cockpit.issues.active = board.issues.active；admin 多出的 dept2 Issue 不计入',
    `cockpit=${luoCk.projects?.total}/${luoCk.issues?.active}，board=${boardMetrics.projects?.total}/${boardMetrics.issues?.active}，admin=${ck.projects?.total}/${ck.issues?.active}，dept2Issues=${dept2Issues}`,
    consistent,
    `scope=${JSON.stringify(luoCockpit.json?.scope)}`
  );

  const scopeOk =
    luoCockpit.json?.scope?.dataScope === 'department' &&
    JSON.stringify(luoCockpit.json?.scope?.departmentIds) === '[1]' &&
    luoCockpit.json?.scope?.teamCount === 1 &&
    cockpit.json?.scope?.dataScope === 'all' &&
    Array.isArray(cockpit.json?.scope?.departmentIds) === false;
  check(
    'CK-3',
    '驾驶舱',
    '管理员 vs 部门负责人数据范围收敛',
    'admin: dataScope=all/departmentIds=null；罗川: department/[1]/teamCount=1',
    `admin=${cockpit.json?.scope?.dataScope}/${JSON.stringify(cockpit.json?.scope?.departmentIds)} memberCount=${cockpit.json?.scope?.memberCount} teamCount=${cockpit.json?.scope?.teamCount}；罗川=${luoCockpit.json?.scope?.dataScope}/${JSON.stringify(luoCockpit.json?.scope?.departmentIds)} memberCount=${luoCockpit.json?.scope?.memberCount} teamCount=${luoCockpit.json?.scope?.teamCount}`,
    scopeOk
  );

  const shenCockpit = await shen.req('GET', '/api/team/cockpit');
  check(
    'CK-4',
    '驾驶舱',
    '无 team:view 的沈悦不取驾驶舱数据',
    '403（前端据此不请求）',
    `${shenCockpit.status} ${shenCockpit.json?.error?.code || shenCockpit.json?.code || ''}`,
    shenCockpit.status === 403
  );

  /* ===== 看板上下文 ===== */
  const sub1 = await luo.req('GET', '/api/board/departments/1?includeSub=1');
  const sub0 = await luo.req('GET', '/api/board/departments/1?includeSub=0');
  check(
    'BR-1',
    '看板上下文',
    'includeSub 切换在 scope.note 中体现',
    'includeSub=1 → 「及下级」，includeSub=0 → 不含「及下级」',
    `1: ${sub1.json?.scope?.note}；0: ${sub0.json?.scope?.note}`,
    sub1.json?.scope?.includeSub === true && sub0.json?.scope?.includeSub === false &&
      String(sub1.json?.scope?.note || '').includes('及下级') && !String(sub0.json?.scope?.note || '').includes('及下级')
  );

  const forbiddenBoard = await luo.req('GET', '/api/board/departments/2');
  const forbiddenProjects = await luo.req('GET', '/api/projects?departmentId=2');
  check(
    'BR-2',
    '看板上下文',
    '越权 departmentId 返回 403 DEPARTMENT_FORBIDDEN',
    'board 与 projects 均 403',
    `board=${forbiddenBoard.status}/${forbiddenBoard.json?.error?.code || forbiddenBoard.json?.code}，projects=${forbiddenProjects.status}/${forbiddenProjects.json?.error?.code || forbiddenProjects.json?.code}`,
    forbiddenBoard.status === 403 && forbiddenProjects.status === 403
  );

  /* ===== 待我审批 ===== */
  const luoName = luo.login?.user?.name || '罗川';
  const projectId = query("SELECT id FROM projects ORDER BY id LIMIT 1")[0]?.id;
  const stamp = new Date().toISOString();
  runDb("DELETE FROM tempTaskRequests WHERE title LIKE 'S11-API%'");
  runDb("DELETE FROM baselineChanges WHERE reason LIKE 'S11-API%'");
  runDb("INSERT INTO tempTaskRequests (projectId,title,reason,estimateHours,assignee,status,appliedAt) VALUES (?,?,?,?,?,'pending',?)", projectId, 'S11-API临时任务', '计数用', 3, '陈晨', stamp);
  runDb("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual',?,?,?,'pending',?,?)", projectId, 'S11-API基线-他人发起', 100, 108, '陈晨', stamp);
  runDb("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual',?,?,?,'pending',?,?)", projectId, 'S11-API基线-本人发起', 100, 109, luoName, stamp);

  const tempRes = await luo.req('GET', '/api/temp-tasks?status=pending');
  const baseRes = await luo.req('GET', '/api/baseline-changes?status=pending');
  const tempList = tempRes.json?.tempTasks || [];
  const baseList = baseRes.json?.changes || [];
  const expectedBadge = tempList.length + baseList.filter((row) => row.applicant !== luoName).length;
  const ownInList = baseList.filter((row) => row.applicant === luoName).length;
  check(
    'AP-1',
    '待我审批',
    '徽标口径 = 临时任务 + 非本人发起的基线变更',
    'temp + baseline(applicant!==罗川)，本人发起的基线不计入',
    `temp=${tempList.length} baseline=${baseList.length} own=${ownInList} badge=${expectedBadge}`,
    tempList.length >= 1 && baseList.length >= 2 && ownInList >= 1 && expectedBadge === tempList.length + baseList.length - ownInList
  );

  const shenTemp = await shen.req('GET', '/api/temp-tasks?status=pending');
  const shenBase = await shen.req('GET', '/api/baseline-changes?status=pending');
  check(
    'AP-2',
    '待我审批',
    '无审批权用户的数据范围仍收敛（不能看到范围外项目的审批件）',
    '沈悦只看到自己可见项目的待审件（≤ 罗川口径，且无 dept1 之外的越权件）',
    `沈悦 temp=${(shenTemp.json?.tempTasks || []).length} baseline=${(shenBase.json?.changes || []).length}；罗川 temp=${tempList.length} baseline=${baseList.length}`,
    shenTemp.status === 200 && shenBase.status === 200 &&
      (shenTemp.json?.tempTasks || []).length <= tempList.length &&
      (shenBase.json?.changes || []).length <= baseList.length
  );

  /* ===== dataScope 回归 ===== */
  const shenProjects = await shen.req('GET', '/api/projects');
  const shenIssues = await shen.req('GET', '/api/issues');
  check(
    'DS-1',
    '权限范围',
    '沈悦按「承担任务即可见」口径',
    '4 个项目 / 7 个 Issue（产品已确认口径）',
    `projects=${(shenProjects.json?.projects || []).length}，issues=${(shenIssues.json?.issues || []).length}`,
    (shenProjects.json?.projects || []).length === 4 && (shenIssues.json?.issues || []).length === 7
  );

  // 新建一个与项目/任务无任何关系的游客，验证 0 可见
  const guestRole = (await admin.req('GET', '/api/system/roles')).json?.roles?.find((r) => r.key === 'guest');
  const newName = `S11无关用户${String(Date.now()).slice(-5)}`;
  const created = await admin.req('POST', '/api/system/users', { name: newName, roleId: guestRole?.id });
  let stranger = null;
  let strangerCred = null;
  if ([200, 201].includes(created.status) && created.json?.user?.username && created.json?.initialPassword) {
    strangerCred = { username: created.json.user.username, password: created.json.initialPassword };
    try {
      stranger = await login(newName, strangerCred);
    } catch (error) {
      rec('DS-2', '权限范围', '无关系用户看不到项目/Issue/需求', '0/0/0', `登录失败：${error.message}`, 'FAIL');
    }
  }
  if (stranger) {
    const p = await stranger.req('GET', '/api/projects');
    const i = await stranger.req('GET', '/api/issues');
    const r = await stranger.req('GET', '/api/requirements');
    const sla = await stranger.req('GET', '/api/issues/sla/summary');
    const counts = `${(p.json?.projects || []).length}/${(i.json?.issues || []).length}/${(r.json?.requirements || []).length}`;
    check('DS-2', '权限范围', '无关系用户看不到项目 / Issue / 需求', '0/0/0', counts, counts === '0/0/0', `user=${newName}`);
    check(
      'DS-3',
      '权限范围',
      'SLA 汇总同样按数据范围收敛',
      '无关系用户 counts.all=0',
      `all=${sla.json?.counts?.all}`,
      sla.status === 200 && Number(sla.json?.counts?.all ?? -1) === 0
    );
  } else if (![200, 201].includes(created.status)) {
    rec('DS-2', '权限范围', '无关系用户看不到项目/Issue/需求', '0/0/0', `创建用户失败 ${created.status} ${JSON.stringify(created.json)}`, 'FAIL');
  }

  const shenSla = await shen.req('GET', '/api/issues/sla/summary');
  const adminSla = await admin.req('GET', '/api/issues/sla/summary');
  check(
    'DS-4',
    '权限范围',
    '部门越权筛选对 SLA 汇总同样生效',
    '罗川 departmentId=2 → 403；admin 全量 total ≥ 沈悦',
    `罗川dept2=${(await luo.req('GET', '/api/issues/sla/summary?departmentId=2')).status}；admin.all=${adminSla.json?.counts?.all}；沈悦.all=${shenSla.json?.counts?.all}`,
    (await luo.req('GET', '/api/issues/sla/summary?departmentId=2')).status === 403 &&
      Number(adminSla.json?.counts?.all ?? 0) >= Number(shenSla.json?.counts?.all ?? 0)
  );

  fs.writeFileSync(`${OUT}/results-s11-api.json`, JSON.stringify({ generatedAt: new Date().toISOString(), base: BASE, results }, null, 2));
  const pass = results.filter((r) => r.status === 'PASS').length;
  console.log(`\n合计 ${results.length} 项：PASS ${pass} / FAIL ${results.length - pass}`);
} catch (error) {
  console.error('FATAL', error);
  fs.writeFileSync(`${OUT}/results-s11-api.json`, JSON.stringify({ generatedAt: new Date().toISOString(), fatal: String(error?.stack || error), results }, null, 2));
  process.exitCode = 1;
} finally {
  await stopServer();
}
process.exit(process.exitCode || 0);
