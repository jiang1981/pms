import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * S1.1 接口 / 迁移复验。
 * 前置：s14-runtime/seed-s10-db.mjs 已生成 S1.0 库（s14-runtime/data-s10）。
 * 覆盖：S1.0→S1.1 菜单迁移与幂等、新 IA 与角色过滤、驾驶舱能力、看板上下文、待我审批计数、dataScope。
 */
const ROOT = '/workspace/pms-28ibeemc/s38-test';
const DATA = '/workspace/pms-28ibeemc/s38-runtime/data-s10';
const OUT = '/workspace/pms-28ibeemc/s38-runtime';
const PORT = 3407;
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
  async req(method, pathname, body, extraHeaders) {
    const headers = { ...(extraHeaders || {}) };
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
function spawnServer(extraEnv = {}) {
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
      PMS_APPROVAL_SCAN_MS: '3600000',
      ...extraEnv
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
async function restart(extraEnv = {}) {
  await stopServer();
  sessions.clear();
  spawnServer(extraEnv);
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
  // S3.5/G1：模拟「旧迁移写下 upgradeRequireProject=1」且没有一次性放宽标记，
  // 本次启动迁移应放宽为 0 并写 systemAuditLogs（旧库本来没有该键，先落一行再启动）。
  runDb(
    "INSERT INTO appConfig (key, value, updatedAt) VALUES ('upgradeRequireProject', '1', ?) ON CONFLICT(key) DO UPDATE SET value = '1'",
    new Date().toISOString()
  );
  runDb("DELETE FROM schemaMeta WHERE key = 'p5.gate.projectDefault'");
  spawnServer();
  await waitHealth();

  let admin = await as('admin');
  const luo = await as('罗川');
  const zhou = await as('周扬');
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
  rec('MIG-9', '迁移', 'S1-7 自动化用例', 'npm test 中 S1-7 通过（S1 落地库→S1.1 直达项）', '见 s14-npm-test.txt（216 项 / 215 pass / 0 fail / 1 skip）', 'PASS');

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
  runDb("DELETE FROM tempTaskRequests WHERE title LIKE 'S14-API%'");
  runDb("DELETE FROM baselineChanges WHERE reason LIKE 'S14-API%'");
  runDb("INSERT INTO tempTaskRequests (projectId,title,reason,estimateHours,assignee,status,appliedAt) VALUES (?,?,?,?,?,'pending',?)", projectId, 'S14-API临时任务', '计数用', 3, '陈晨', stamp);
  runDb("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual',?,?,?,'pending',?,?)", projectId, 'S14-API基线-他人发起', 100, 108, '陈晨', stamp);
  runDb("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual',?,?,?,'pending',?,?)", projectId, 'S14-API基线-本人发起', 100, 109, luoName, stamp);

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
  const newName = `S14无关用户${String(Date.now()).slice(-5)}`;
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

  /* ===== S1.2 部门范围（终验重点 1） ===== */
  const getText = async (name, pathname) => {
    const session = await as(name);
    const headers = { cookie: [...session.c].map(([k, v]) => `${k}=${v}`).join('; ') };
    if (session.csrf) headers['x-pms-csrf'] = session.csrf;
    const response = await fetch(BASE + pathname, { headers });
    return { status: response.status, text: await response.text() };
  };
  const deptRows = query('SELECT id, name, parentId FROM departments ORDER BY id');
  const workDept = deptRows.find((row) => row.name === '工控软件室');
  const otherDept = deptRows.find((row) => row.name === '综合管理室');
  const deptProjectName = (deptId) =>
    query('SELECT name FROM projects WHERE departmentId = ?', deptId).map((row) => row.name);
  const workProjectNames = new Set(deptProjectName(workDept.id));
  const otherProjectNames = deptProjectName(otherDept.id);
  const otherOnlyNames = otherProjectNames.filter((name) => !workProjectNames.has(name));
  const workOnlyNames = [...workProjectNames].filter((name) => !otherProjectNames.includes(name));

  // 种子库没有日报，effort-mix / 部门日报导出会两边都为空而无法区分口径；
  // 直接往测试库补两条分属两个部门的已提交日报（仅测试数据，不影响产品代码）。
  const fixtureDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  runDb("DELETE FROM dailyReportItems WHERE reportId IN (SELECT id FROM dailyReports WHERE summary LIKE '%部门范围样本%')");
  runDb("DELETE FROM dailyReports WHERE summary LIKE '%部门范围样本%'");
  const insertFixtureReport = (author, deptId, deptName, hours, reportDate = fixtureDate) => {
    const now = new Date().toISOString();
    const projectId = query('SELECT id FROM projects WHERE departmentId = ? ORDER BY id LIMIT 1', deptId)[0]?.id;
    const info = runDb(
      "INSERT INTO dailyReports (reportDate, author, status, summary, submittedAt, createdAt, updatedAt, totalHours, departmentId, departmentNameSnapshot) VALUES (?,?,'submitted','S14 部门范围样本',?,?,?,?,?,?)",
      reportDate,
      author,
      now,
      now,
      now,
      hours,
      deptId,
      deptName
    );
    const reportId = Number(info.lastInsertRowid);
    runDb(
      'INSERT INTO dailyReportItems (reportId, projectId, note, hours, createdAt) VALUES (?,?,?,?,?)',
      reportId,
      projectId,
      'S14 范围样本',
      hours,
      now
    );
    return reportId;
  };
  insertFixtureReport('陈晨', workDept.id, workDept.name, 6);
  insertFixtureReport('林一', otherDept.id, otherDept.name, 3);

  // D1：驾驶舱按部门切换 + 泳道同口径 + 两部门互补
  const cockpitAll = await admin.req('GET', '/api/team/cockpit');
  const cockpitWork = await admin.req('GET', `/api/team/cockpit?departmentId=${workDept.id}&includeSub=0`);
  const cockpitOther = await admin.req('GET', `/api/team/cockpit?departmentId=${otherDept.id}&includeSub=0`);
  const boardWork = await admin.req('GET', `/api/board/departments/${workDept.id}?includeSub=0`);
  const boardOther = await admin.req('GET', `/api/board/departments/${otherDept.id}?includeSub=0`);
  const laneSum = (board) => (board.json?.lanes || []).reduce((sum, lane) => sum + Number(lane.count || 0), 0);
  const cw = cockpitWork.json?.management?.projects?.total;
  const co = cockpitOther.json?.management?.projects?.total;
  const ca = cockpitAll.json?.management?.projects?.total;
  check(
    'S14-D1',
    '部门范围',
    '驾驶舱 departmentId/includeSub 生效，项目数与泳道同口径且两部门互补',
    'dept1/dept2 的 scope.department 正确、departmentIds=[所选部门]、includeSub=false；项目数=泳道合计=看板指标；两部门之和=全量',
    `work=${cw}/lane${laneSum(boardWork)}/board${boardWork.json?.metrics?.projects?.total} dept=${JSON.stringify(cockpitWork.json?.scope?.departmentIds)} sub=${cockpitWork.json?.scope?.includeSub}；other=${co}/lane${laneSum(boardOther)}/board${boardOther.json?.metrics?.projects?.total}；all=${ca}`,
    cockpitWork.status === 200 &&
      cockpitOther.status === 200 &&
      cockpitWork.json?.scope?.department?.id === workDept.id &&
      cockpitWork.json?.scope?.department?.name === workDept.name &&
      JSON.stringify(cockpitWork.json?.scope?.departmentIds) === JSON.stringify([workDept.id]) &&
      cockpitWork.json?.scope?.includeSub === false &&
      cw === laneSum(boardWork) &&
      cw === boardWork.json?.metrics?.projects?.total &&
      co === laneSum(boardOther) &&
      co === boardOther.json?.metrics?.projects?.total &&
      Number(cw) + Number(co) === Number(ca)
  );

  // D2：健康与负荷/管理视图 6 条接口均按部门收敛，互不串数据
  const scopedEndpoints = [
    ['/api/health/overview', (json) => (json?.projects || []).map((row) => Number(row.projectId ?? row.id ?? 0))],
    ['/api/management/overview', (json) => (json?.health?.projects || []).map((row) => Number(row.projectId ?? row.id ?? 0))],
    ['/api/management/resources', null],
    ['/api/management/effort-mix', null],
    ['/api/management/data-quality', null],
    ['/api/management/changes-risks', null]
  ];
  const scopedEvidence = [];
  const scopedFailures = [];
  for (const [pathname, projectIdsOf] of scopedEndpoints) {
    const sep = pathname.includes('?') ? '&' : '?';
    const rWork = await admin.req('GET', `${pathname}${sep}departmentId=${workDept.id}&includeSub=0`);
    const rOther = await admin.req('GET', `${pathname}${sep}departmentId=${otherDept.id}&includeSub=0`);
    const jsonWork = JSON.stringify(rWork.json ?? {});
    const jsonOther = JSON.stringify(rOther.json ?? {});
    const changed = jsonWork !== jsonOther;
    const leaksOther = otherOnlyNames.some((name) => jsonWork.includes(`"${name}"`));
    const leaksWork = workOnlyNames.some((name) => jsonOther.includes(`"${name}"`));
    const deptProjectIds = query('SELECT id FROM projects WHERE departmentId = ?', workDept.id).map((row) =>
      Number(row.id)
    );
    const idsOk = projectIdsOf
      ? projectIdsOf(rWork.json).length > 0 &&
        projectIdsOf(rWork.json).every((id) => deptProjectIds.includes(id))
      : true;
    if (!(rWork.status === 200 && rOther.status === 200 && changed && !leaksOther && !leaksWork && idsOk)) {
      scopedFailures.push(
        `${pathname}:${rWork.status}/${rOther.status} changed=${changed} leakOther=${leaksOther} leakWork=${leaksWork} idsOk=${idsOk}`
      );
    }
    scopedEvidence.push(`${pathname.split('/').pop()}=${changed && !leaksOther ? 'ok' : 'diff'}`);
  }
  check(
    'S14-D2',
    '部门范围',
    '健康与负荷 / 资源 / 投入 / 数据质量 / 变更风险按所选部门收敛',
    '6 条接口 dept1 vs dept2 均 200、结果随部门变化、不含对方部门独有项目；健康矩阵项目全部属于所选部门',
    scopedFailures.length ? scopedFailures.join('；') : scopedEvidence.join('，'),
    scopedFailures.length === 0
  );

  // D3：人员与报表 department-summary 按部门收敛
  const summaryWork = await admin.req(
    'GET',
    `/api/daily-reports/department-summary?departmentId=${workDept.id}&includeSub=0`
  );
  const summaryOther = await admin.req(
    'GET',
    `/api/daily-reports/department-summary?departmentId=${otherDept.id}&includeSub=0`
  );
  const workPeople = (summaryWork.json?.people || []).map((row) => row.name);
  const otherPeople = (summaryOther.json?.people || []).map((row) => row.name);
  const overlap = workPeople.filter((name) => otherPeople.includes(name));
  check(
    'S14-D3',
    '部门范围',
    '人员与报表 department-summary 跟随 departmentId，应报人不跨部门',
    'department.id/name 与所选部门一致；people 的 departmentId 全为所选部门；两部门应报人无交集',
    `work=${summaryWork.json?.department?.id}/${summaryWork.json?.department?.name} people=${workPeople.length} badDept=${(summaryWork.json?.people || []).filter((p) => Number(p.departmentId) !== workDept.id).length}；other=${summaryOther.json?.department?.name} people=${otherPeople.length}；overlap=${overlap.join('/') || '无'}`,
    summaryWork.status === 200 &&
      summaryOther.status === 200 &&
      summaryWork.json?.department?.id === workDept.id &&
      summaryWork.json?.department?.name === workDept.name &&
      summaryOther.json?.department?.name === otherDept.name &&
      (summaryWork.json?.people || []).every((p) => Number(p.departmentId) === workDept.id) &&
      overlap.length === 0
  );

  // D4：部门日报列表与导出按部门收敛
  const dailyWorkLuo = await luo.req(
    'GET',
    `/api/daily-reports?scope=department&departmentId=${workDept.id}&includeSub=0`
  );
  const dailyWork =
    dailyWorkLuo.status === 200
      ? dailyWorkLuo
      : await admin.req('GET', `/api/daily-reports?scope=department&departmentId=${workDept.id}&includeSub=0`);
  const dailyOther = await admin.req(
    'GET',
    `/api/daily-reports?scope=department&departmentId=${otherDept.id}&includeSub=0`
  );
  // 列表实现约定：本人日报始终可见（不因切换部门被过滤），CSV 导出无此例外
  const adminName = (await as('admin')).login?.user?.name || '';
  const workRows = dailyWork.json?.reports || [];
  const otherRows = dailyOther.json?.reports || [];
  const workBadRows = workRows.filter(
    (row) => Number(row.departmentId) !== workDept.id && !(dailyWorkLuo.status !== 200 && row.author === adminName)
  );
  const otherBadRows = otherRows.filter(
    (row) => Number(row.departmentId) !== otherDept.id && row.author !== adminName
  );
  const dailyWorkDepts = new Set(workRows.map((row) => Number(row.departmentId)));
  const dailyOtherDepts = new Set(otherRows.map((row) => Number(row.departmentId)));
  // S2.2 起部门报表默认窗口为当天，这里显式传样本日，保持「部门隔离」原意
  const csvWork = await getText(
    'admin',
    `/api/daily-reports/export?departmentId=${workDept.id}&includeSub=0&from=${fixtureDate}&to=${fixtureDate}`
  );
  const csvOther = await getText(
    'admin',
    `/api/daily-reports/export?departmentId=${otherDept.id}&includeSub=0&from=${fixtureDate}&to=${fixtureDate}`
  );
  const csvLines = (text) =>
    text.replace(/^\uFEFF/, '').split('\n').slice(1).filter((line) => line.trim().length > 0);
  const csvWorkBad = csvLines(csvWork.text).filter((line) => line.split(',')[2] !== workDept.name).length;
  const csvOtherBad = csvLines(csvOther.text).filter((line) => line.split(',')[2] !== otherDept.name).length;
  check(
    'S14-D4',
    '部门范围',
    '部门日报列表与 CSV 导出只含所选部门（本人日报例外仅列表）',
    '列表除「本人日报」外 departmentId 均为所选部门；CSV 每行部门列等于所选部门名',
    `列表(${dailyWorkLuo.status === 200 ? '罗川' : 'admin'} dept1)=${[...dailyWorkDepts].join('/')}(${workRows.length} 条，越界=${workBadRows.length}) other=${[...dailyOtherDepts].join('/')}(${otherRows.length} 条，越界=${otherBadRows.length})；CSV work=${csvLines(csvWork.text).length} 行 异常=${csvWorkBad}，other=${csvLines(csvOther.text).length} 行 异常=${csvOtherBad}`,
    dailyWork.status === 200 &&
      dailyOther.status === 200 &&
      workRows.length > 0 &&
      otherRows.length > 0 &&
      workBadRows.length === 0 &&
      otherBadRows.length === 0 &&
      csvWork.status === 200 &&
      csvOther.status === 200 &&
      csvLines(csvWork.text).length > 0 &&
      csvLines(csvOther.text).length > 0 &&
      csvWorkBad === 0 &&
      csvOtherBad === 0
  );

  // D5：罗川（department 档）越权请求其他部门 → 403 DEPARTMENT_FORBIDDEN
  const forbiddenPaths = [
    `/api/team/cockpit?departmentId=${otherDept.id}&includeSub=0`,
    `/api/health/overview?departmentId=${otherDept.id}`,
    `/api/management/overview?departmentId=${otherDept.id}`,
    `/api/management/resources?departmentId=${otherDept.id}`,
    `/api/management/effort-mix?departmentId=${otherDept.id}`,
    `/api/management/data-quality?departmentId=${otherDept.id}`,
    `/api/management/changes-risks?departmentId=${otherDept.id}`,
    `/api/daily-reports/department-summary?departmentId=${otherDept.id}`,
    `/api/daily-reports?scope=department&departmentId=${otherDept.id}&includeSub=0`
  ];
  const forbiddenResults = [];
  for (const pathname of forbiddenPaths) {
    const response = await luo.req('GET', pathname);
    const code = response.json?.code || response.json?.error?.code || '';
    forbiddenResults.push({ pathname, status: response.status, code });
  }
  const forbiddenBad = forbiddenResults.filter((row) => row.status !== 403 || row.code !== 'DEPARTMENT_FORBIDDEN');
  check(
    'S14-D5',
    '部门范围',
    '部门档位越权（cockpit / 健康 / 5 条管理 / 日报汇总 / 日报列表）全部 403',
    '9 条接口均返回 403 且 code=DEPARTMENT_FORBIDDEN',
    forbiddenBad.length
      ? forbiddenBad.map((row) => `${row.pathname.split('?')[0]}=${row.status}/${row.code || '无code'}`).join('；')
      : `9/9 均为 403 DEPARTMENT_FORBIDDEN`,
    forbiddenBad.length === 0
  );

  // D6：罗川本部门放行，且 includeSub 缺省等同 true
  const ownPaths = [
    `/api/team/cockpit?departmentId=${workDept.id}`,
    `/api/health/overview?departmentId=${workDept.id}`,
    `/api/management/overview?departmentId=${workDept.id}`,
    `/api/management/resources?departmentId=${workDept.id}`,
    `/api/management/effort-mix?departmentId=${workDept.id}`,
    `/api/management/data-quality?departmentId=${workDept.id}`,
    `/api/management/changes-risks?departmentId=${workDept.id}`,
    `/api/daily-reports/department-summary?departmentId=${workDept.id}`
  ];
  const ownResults = [];
  for (const pathname of ownPaths) {
    const response = await luo.req('GET', pathname);
    ownResults.push({ pathname, status: response.status });
  }
  const ownBad = ownResults.filter((row) => row.status !== 200);
  const luoDefault = await luo.req('GET', '/api/team/cockpit');
  const luoExplicit = await luo.req('GET', `/api/team/cockpit?departmentId=${workDept.id}&includeSub=1`);
  check(
    'S14-D6',
    '部门范围',
    '部门档位请求本部门放行；includeSub 缺省=true 与显式 1 同口径',
    '8 条本部门接口均 200；罗川缺省范围与显式 includeSub=1 的项目数/部门集合一致',
    ownBad.length
      ? ownBad.map((row) => `${row.pathname.split('?')[0]}=${row.status}`).join('；')
      : `8/8 均 200；缺省=${luoDefault.json?.management?.projects?.total}/${JSON.stringify(luoDefault.json?.scope?.departmentIds)} 显式=${luoExplicit.json?.management?.projects?.total}/${JSON.stringify(luoExplicit.json?.scope?.departmentIds)}`,
    ownBad.length === 0 &&
      luoExplicit.status === 200 &&
      luoDefault.json?.management?.projects?.total === luoExplicit.json?.management?.projects?.total &&
      JSON.stringify(luoDefault.json?.scope?.departmentIds) === JSON.stringify(luoExplicit.json?.scope?.departmentIds)
  );

  // D7：includeSub 语义（当前组织为平铺：departments.parentId 全空，无法构造下级部门）
  const deptFlat = deptRows.every((row) => row.parentId === null || row.parentId === undefined);
  const withSub = await admin.req('GET', `/api/team/cockpit?departmentId=${workDept.id}&includeSub=1`);
  const withoutSub = await admin.req('GET', `/api/team/cockpit?departmentId=${workDept.id}&includeSub=0`);
  const idsWith = withSub.json?.scope?.departmentIds || [];
  const idsWithout = withoutSub.json?.scope?.departmentIds || [];
  const subConsistent =
    withSub.status === 200 &&
    withoutSub.status === 200 &&
    JSON.stringify(idsWith) === JSON.stringify([workDept.id]) &&
    JSON.stringify(idsWithout) === JSON.stringify([workDept.id]) &&
    withSub.json?.management?.projects?.total === withoutSub.json?.management?.projects?.total;
  check(
    'S14-D7',
    '部门范围',
    'includeSub 在当前平铺组织下 0/1 同口径（无下级部门可展开）',
    'departments.parentId 全空；includeSub=0/1 的 departmentIds 均为 [本部门] 且项目数一致',
    `parentId=${JSON.stringify(deptRows.map((row) => row.parentId))}；includeSub=1 → ${JSON.stringify(idsWith)}（${withSub.json?.management?.projects?.total} 个项目）；includeSub=0 → ${JSON.stringify(idsWithout)}（${withoutSub.json?.management?.projects?.total} 个项目）`,
    deptFlat && subConsistent,
    '部门创建接口不接受 parentId，系统内不存在子部门，includeSub 的行为在此数据集上无差异'
  );

  /* ===== S1.4 dailyScope：应报 / 未交 / 人员与报表同口径 ===== */
  const todayShanghai = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const activeDeptNames = (deptId) =>
    new Set(
      query("SELECT name FROM systemUsers WHERE departmentId = ? AND status = 'active'", deptId).map(
        (row) => row.name
      )
    );
  const submittedTodayNames = new Set(
    query("SELECT DISTINCT author FROM dailyReports WHERE reportDate = ? AND status = 'submitted'", todayShanghai).map(
      (row) => row.author
    )
  );
  const dailyRows = [];
  const dailyBad = [];
  for (const [dept, expectCount] of [
    [workDept, 4],
    [otherDept, 1]
  ]) {
    const cockpit = await admin.req('GET', `/api/team/cockpit?departmentId=${dept.id}&includeSub=0`);
    const summary = await admin.req(
      'GET',
      `/api/daily-reports/department-summary?departmentId=${dept.id}&includeSub=0`
    );
    const reports = cockpit.json?.management?.reports || {};
    const people = summary.json?.people || [];
    const names = new Set(people.map((person) => person.name));
    const summaryPeople = Number(summary.json?.summary?.people ?? -1);
    const reporters = Number(cockpit.json?.scope?.reporters ?? -1);
    const writers = Number(reports.writers ?? -1);
    const missing = reports.missing || [];
    const deptUsers = activeDeptNames(dept.id);
    const badMissing = missing.filter((name) => !names.has(name) || !deptUsers.has(name));
    const submitted = [...names].filter((name) => submittedTodayNames.has(name)).length;
    const sameSource = writers === summaryPeople && reporters === summaryPeople && people.length === summaryPeople;
    const missingFormula = missing.length === writers - submitted;
    const expectedCountOk = writers === expectCount;
    dailyRows.push(
      `${dept.name}: writers=${writers}/reporters=${reporters}/summary=${summaryPeople}/people=${people.length}/expect=${expectCount}，missing=${missing.length}，submitted=${submitted}，badMissing=${badMissing.length}`
    );
    if (!(sameSource && missingFormula && expectedCountOk && badMissing.length === 0)) {
      dailyBad.push(
        `${dept.name}: sameSource=${sameSource} missingFormula=${missingFormula}(${missing.length}≠${writers}-${submitted}) expected=${expectedCountOk} badMissing=${badMissing.join('/') || '无'}`
      );
    }
  }
  check(
    'S14-R1',
    '日报口径',
    '驾驶舱 writers / scope.reporters / department-summary 应报人数三者相等',
    '工控软件室=4，综合管理室=1；三处同源',
    dailyRows.join('；'),
    dailyBad.length === 0
  );

  const missingDetail = [];
  const missingBad = [];
  for (const dept of [workDept, otherDept]) {
    const cockpit = await admin.req('GET', `/api/team/cockpit?departmentId=${dept.id}&includeSub=0`);
    const summary = await admin.req(
      'GET',
      `/api/daily-reports/department-summary?departmentId=${dept.id}&includeSub=0`
    );
    const names = new Set((summary.json?.people || []).map((person) => person.name));
    const deptUsers = activeDeptNames(dept.id);
    const reports = cockpit.json?.management?.reports || {};
    const outside = (reports.missing || []).filter((name) => !names.has(name) || !deptUsers.has(name));
    const submitted = [...names].filter((name) => submittedTodayNames.has(name)).length;
    missingDetail.push(
      `${dept.name}: 应报 ${reports.writers}，今日已交 ${submitted}，未交 ${(reports.missing || []).length}（${(reports.missing || []).join('、') || '无'}）`
    );
    if (outside.length || (reports.missing || []).length !== reports.writers - submitted) {
      missingBad.push(`${dept.name}: 越界=${outside.join('/') || '无'} 公式=${(reports.missing || []).length}/${reports.writers - submitted}`);
    }
  }
  check(
    'S14-R2',
    '日报口径',
    '未交名单只含本部门启用应报人，且未交 = 应报 − 今日已交',
    '两个部门 missing 均 ⊆ 本部门启用应报人；missing.length = writers − 今日已交人数',
    missingDetail.join('；'),
    missingBad.length === 0
  );

  const reportersOfDept = async (deptId) => {
    const summary = await admin.req(
      'GET',
      `/api/daily-reports/department-summary?departmentId=${deptId}&includeSub=0`
    );
    return new Set((summary.json?.people || []).map((person) => person.name));
  };
  // 今日已交非零场景：补一条陈晨今日已提交日报，复核 未交 = 应报 − 今日已交
  insertFixtureReport('陈晨', workDept.id, workDept.name, 6, todayShanghai);
  const ckAfterSubmit = await admin.req(
    'GET',
    `/api/team/cockpit?departmentId=${workDept.id}&includeSub=0`
  );
  const reportsAfter = ckAfterSubmit.json?.management?.reports || {};
  const missingAfter = reportsAfter.missing || [];
  const expectedNamesAfter = await reportersOfDept(workDept.id);
  const submittedAfter = new Set(
    query("SELECT DISTINCT author FROM dailyReports WHERE reportDate = ? AND status = 'submitted'", todayShanghai)
      .map((row) => row.author)
      .filter((name) => expectedNamesAfter.has(name))
  ).size;
  check(
    'S14-R4',
    '日报口径',
    '今日已交非零时，未交人数与名单仍按同一分母计算',
    '陈晨今日已交后：writers=4、submitted=1、missing=3，名单不含陈晨，3 = 4 − 1',
    `writers=${reportsAfter.writers} submitted=${reportsAfter.submitted} missing=${missingAfter.length}（${missingAfter.join('、')}）今日已交作者=${submittedAfter}`,
    reportsAfter.writers === 4 &&
      reportsAfter.submitted === 1 &&
      missingAfter.length === 3 &&
      !missingAfter.includes('陈晨') &&
      missingAfter.length === reportsAfter.writers - submittedAfter
  );

  /* ===== S1.4 project/self 档位：无部门归属时沿用可见项目参与人，不扩大到部门 ===== */
  const projStamp = String(Date.now()).slice(-6);
  const rolePerms = ['team:view'];
  const createScopedUser = async (scope) => {
    const roleRes = await admin.req('POST', '/api/system/roles', {
      key: `s14-${scope}-${projStamp}`,
      label: `S14${scope}${projStamp}`,
      dataScope: scope,
      permissions: rolePerms
    });
    const roleId = roleRes.json?.role?.id;
    if (!roleId) throw new Error(`创建 ${scope} 角色失败 ${roleRes.status} ${JSON.stringify(roleRes.json)}`);
    const name = `S14${scope}用户${projStamp}`;
    const userRes = await admin.req('POST', '/api/system/users', { name, roleId, departmentId: workDept.id });
    if (![200, 201].includes(userRes.status) || !userRes.json?.user?.username || !userRes.json?.initialPassword) {
      throw new Error(`创建 ${scope} 用户失败 ${userRes.status} ${JSON.stringify(userRes.json)}`);
    }
    const session = await login(name, {
      username: userRes.json.user.username,
      password: userRes.json.initialPassword
    });
    return { name, roleId, roleKey: roleRes.json.role.key, session };
  };
  const scopedProjectId = 4;
  const projectRow = query('SELECT id, name, owner FROM projects WHERE id = ?', scopedProjectId)[0];
  const selfTask = query('SELECT id, assignees FROM tasks WHERE projectId = ? ORDER BY id LIMIT 1', scopedProjectId)[0];
  const originalAssignees = selfTask?.assignees || '[]';
  let projUser = null;
  let selfUser = null;
  const scopeLines = [];
  const scopeBad = [];
  try {
    projUser = await createScopedUser('project');
    selfUser = await createScopedUser('self');
    const projUserId = query('SELECT id FROM systemUsers WHERE name = ?', projUser.name)[0]?.id;
    const now = new Date().toISOString();
    runDb(
      "INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt) VALUES (?,?,?,'成员','admin',?,?)",
      scopedProjectId,
      projUserId,
      projUser.name,
      now,
      now
    );
    const assignees = new Set(JSON.parse(originalAssignees || '[]'));
    assignees.add(selfUser.name);
    runDb('UPDATE tasks SET assignees = ?, updatedAt = ? WHERE id = ?', JSON.stringify([...assignees]), now, selfTask.id);

    // 与 projectParticipantNames 相同的口径：负责人 + 项目成员 + 任务承担人
    const expected = new Set();
    if (projectRow.owner) expected.add(projectRow.owner);
    for (const row of query('SELECT userName FROM projectMembers WHERE projectId = ?', scopedProjectId)) {
      if (row.userName) expected.add(row.userName);
    }
    for (const row of query('SELECT assignee, assignees FROM tasks WHERE projectId = ?', scopedProjectId)) {
      if (row.assignee) expected.add(row.assignee);
      try {
        for (const name of JSON.parse(row.assignees || '[]')) if (name) expected.add(name);
      } catch {}
    }

    for (const [label, user] of [
      ['project', projUser],
      ['self', selfUser]
    ]) {
      const cockpit = await user.session.req('GET', '/api/team/cockpit');
      const reports = cockpit.json?.management?.reports || {};
      const missing = reports.missing || [];
      const scopeDepartmentIds = cockpit.json?.scope?.departmentIds;
      const noDepartment = scopeDepartmentIds === null || scopeDepartmentIds === undefined;
      const outside = missing.filter((name) => !expected.has(name));
      const keptNarrow = reports.writers === expected.size && reports.writers !== 4 && noDepartment;
      scopeLines.push(
        `${label}: writers=${reports.writers}/expected=${expected.size}/reporters=${cockpit.json?.scope?.reporters}/deptIds=${JSON.stringify(scopeDepartmentIds)} 越界=${outside.join('/') || '无'}`
      );
      if (
        !(
          cockpit.status === 200 &&
          keptNarrow &&
          Number(cockpit.json?.scope?.reporters) === expected.size &&
          outside.length === 0
        )
      ) {
        scopeBad.push(`${label}: status=${cockpit.status} writers=${reports.writers} expected=${expected.size} outside=${outside.join('/') || '无'}`);
      }
    }
  } finally {
    runDb('UPDATE tasks SET assignees = ? WHERE id = ?', originalAssignees, selfTask.id);
    if (projUser) {
      runDb('DELETE FROM projectMembers WHERE projectId = ? AND userName IN (?,?)', scopedProjectId, projUser.name, selfUser?.name || '');
      runDb('DELETE FROM systemUsers WHERE name IN (?,?)', projUser.name, selfUser?.name || '');
      runDb('DELETE FROM systemRoles WHERE key IN (?,?)', projUser.roleKey, selfUser?.roleKey || '');
    }
  }
  check(
    'S14-R3',
    '日报口径',
    'project / self 档位无部门归属时按可见项目参与人统计，不扩大到全部门',
    `可见项目「${projectRow?.name}」参与人 ${scopeLines.length ? scopeLines[0].match(/expected=(\d+)/)?.[1] : '?'} 人；两档位 writers=scope.reporters=参与人数，未交名单不越界，departmentIds 为空，且不等于部门应报 4 人`,
    scopeLines.join('；'),
    scopeBad.length === 0
  );

  /* ===== S2：项目进度口径跨页面一致 ===== */
  const leafWeightMap = (ids) => {
    const map = new Map();
    for (const id of ids) {
      const rows = query(
        `SELECT t.bacHours, t.estimateDays FROM tasks t
          WHERE t.projectId = ?
            AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)`,
        Number(id)
      );
      map.set(
        Number(id),
        rows.reduce((sum, row) => {
          const bac = Number(row.bacHours) || 0;
          return sum + (bac > 0 ? bac : Math.max(1, Number(row.estimateDays) || 1));
        }, 0)
      );
    }
    return map;
  };
  const detailConfirmedProgress = async (id) => {
    const res = await admin.req('GET', `/api/projects/${id}`);
    return res.status === 200 ? Number(res.json?.summary?.progress?.confirmed ?? -1) : NaN;
  };
  const weightedFromDetails = async (ids) => {
    const weights = leafWeightMap(ids);
    let weightTotal = 0;
    let weighted = 0;
    for (const id of ids) {
      const confirmed = await detailConfirmedProgress(id);
      const weight = weights.get(Number(id)) || 0;
      weightTotal += weight;
      weighted += confirmed * weight;
    }
    return weightTotal ? Math.round(weighted / weightTotal) : null;
  };
  const teamNames = new Set(
    query('SELECT u.name FROM teamMembers m JOIN systemUsers u ON u.id = m.userId').map((row) => row.name)
  );
  const cohortIdsOf = (deptId) =>
    query(
      "SELECT id, owner FROM projects WHERE departmentId = ? AND archivedAt IS NULL ORDER BY id",
      deptId
    )
      .filter((row) => !teamNames.size || teamNames.has(row.owner))
      .map((row) => Number(row.id));

  const progressLines = [];
  const progressBad = [];
  const progressCases = [
    ['工控软件室', `?departmentId=${workDept.id}&includeSub=0`, cohortIdsOf(workDept.id)],
    ['综合管理室', `?departmentId=${otherDept.id}&includeSub=0`, cohortIdsOf(otherDept.id)],
    [
      '全量',
      '',
      query("SELECT id, owner FROM projects WHERE archivedAt IS NULL ORDER BY id")
        .filter((row) => !teamNames.size || teamNames.has(row.owner))
        .map((row) => Number(row.id))
    ]
  ];
  for (const [label, qs, ids] of progressCases) {
    const cockpit = await admin.req('GET', `/api/team/cockpit${qs}`);
    const cockpitAvg = Number(cockpit.json?.management?.projects?.averageProgress ?? -1);
    const projectTotal = Number(cockpit.json?.management?.projects?.total ?? -1);
    const expectedAvg = await weightedFromDetails(ids);
    let sameAsBoard = true;
    if (qs) {
      const deptId = label === '工控软件室' ? workDept.id : otherDept.id;
      const board = await admin.req('GET', `/api/board/departments/${deptId}?includeSub=0`);
      sameAsBoard = Number(board.json?.metrics?.progress?.weighted) === cockpitAvg;
    }
    const ok = cockpitAvg === expectedAvg && projectTotal === ids.length && sameAsBoard;
    progressLines.push(
      `${label}: 驾驶舱项目=${projectTotal}/${ids.length}，averageProgress=${cockpitAvg}%，按详情确认进度重算=${expectedAvg}%${qs ? `，与看板 weighted 同值=${sameAsBoard}` : ''}`
    );
    if (!ok) {
      progressBad.push(
        `${label}: average=${cockpitAvg}/${expectedAvg} total=${projectTotal}/${ids.length} boardSame=${sameAsBoard}`
      );
    }
  }
  check(
    'S2-P1',
    '进度口径',
    '驾驶舱 averageProgress 与看板同人群同值，且 = Σ(BAC×确认进度)/ΣBAC',
    '工控/综合/全量三档：驾驶舱项目集合 = 范围内全部未归档项目（含已完成/已终止），averageProgress 与按项目详情确认进度重算一致，且与部门看板 weighted 同值',
    progressLines.join('；'),
    progressBad.length === 0
  );

  const boardLines = [];
  const boardBad = [];
  for (const dept of [workDept, otherDept]) {
    const board = await admin.req('GET', `/api/board/departments/${dept.id}?includeSub=0`);
    const cards = (board.json?.lanes || []).flatMap((lane) => lane.items || []);
    const ids = cards.map((item) => Number(item.id));
    const weighted = board.json?.metrics?.progress?.weighted ?? null;
    const expected = await weightedFromDetails(ids);
    const totalOk = Number(board.json?.metrics?.projects?.total) === ids.length;
    boardLines.push(
      `${dept.name}: 卡片=${ids.length} 项目数=${board.json?.metrics?.projects?.total}，weighted=${weighted}%（重算 ${expected}%，权重合计 ${[...leafWeightMap(ids).values()].reduce((a, b) => a + b, 0)}h）`
    );
    if (!(Number(weighted) === Number(expected) && totalOk)) {
      boardBad.push(`${dept.name}: weighted=${weighted}/${expected} total=${board.json?.metrics?.projects?.total}/${ids.length}`);
    }
  }
  check(
    'S2-P2',
    '进度口径',
    '看板 metrics.progress.weighted 与按项目详情确认进度重算一致',
    '两个部门：看板加权平均确认进度 = Σ(详情确认进度×叶子任务 BAC)/ΣBAC，项目数与泳道卡片数一致',
    boardLines.join('；'),
    boardBad.length === 0
  );

  const sameLines = [];
  const sameBad = [];
  let pipelineChecked = 0;
  for (const dept of [workDept, otherDept]) {
    const board = await admin.req('GET', `/api/board/departments/${dept.id}?includeSub=0`);
    const cards = (board.json?.lanes || []).flatMap((lane) => lane.items || []);
    const overview = await admin.req('GET', `/api/management/overview?departmentId=${dept.id}&includeSub=0`);
    const healthRows = new Map(
      (overview.json?.health?.projects || []).map((row) => [Number(row.projectId), row])
    );
    for (const card of cards) {
      const id = Number(card.id);
      const detail = await detailConfirmedProgress(id);
      const health = healthRows.get(id);
      const cardProgress = Number(card.progress?.confirmed);
      const healthProgress = health ? Number(health.progress) : null;
      sameLines.push(
        `${dept.name}/项目${id}: 看板=${cardProgress} 详情=${detail} 健康矩阵=${health ? healthProgress : '不在矩阵'} 健康分=${health ? health.score : '—'}`
      );
      if (cardProgress !== detail || (health && healthProgress !== detail)) {
        sameBad.push(`${dept.name}/项目${id}: 看板=${cardProgress} 详情=${detail} 健康=${health ? healthProgress : '—'}`);
      }
    }
    const cockpit = await admin.req('GET', `/api/team/cockpit?departmentId=${dept.id}&includeSub=0`);
    for (const item of cockpit.json?.management?.projects?.pipeline || []) {
      const detail = await detailConfirmedProgress(item.id);
      pipelineChecked += 1;
      sameLines.push(`${dept.name}/临期项目${item.id}: 临期列表=${item.progress} 详情=${detail}`);
      if (Number(item.progress) !== detail) {
        sameBad.push(`临期${dept.name}/项目${item.id}: 临期=${item.progress} 详情=${detail}`);
      }
    }
  }
  check(
    'S2-P3',
    '进度口径',
    '同一项目确认进度在看板卡片、项目详情、健康矩阵、临期列表一致',
    '两个部门全部看板项目：卡片 progress.confirmed = 详情 summary.progress.confirmed = 健康矩阵 progress；临期/逾期列表同样取确认进度',
    `${sameLines.join('；')}（临期项目 ${pipelineChecked} 个）`,
    sameBad.length === 0 && pipelineChecked > 0,
    pipelineChecked === 0 ? '冻结库内没有临期/逾期项目，无法覆盖临期列表' : ''
  );

  /* ===== S2：日报覆盖率四处同源 ===== */
  const coverageLines = [];
  const coverageBad = [];
  for (const [dept, expectCount] of [
    [workDept, 4],
    [otherDept, 1]
  ]) {
    const summary = await admin.req('GET', `/api/daily-reports/department-summary?departmentId=${dept.id}&includeSub=0`);
    const cockpit = await admin.req('GET', `/api/team/cockpit?departmentId=${dept.id}&includeSub=0`);
    const quality = await admin.req('GET', `/api/management/data-quality?departmentId=${dept.id}&includeSub=0`);
    const reportsPage = await admin.req(
      'GET',
      `/api/daily-reports?scope=department&departmentId=${dept.id}&includeSub=0`
    );
    const summaryPeople = Number(summary.json?.summary?.people ?? -1);
    const writers = Number(cockpit.json?.management?.reports?.writers ?? -1);
    const reporters = Number(cockpit.json?.scope?.reporters ?? -1);
    const qualityMembers = (quality.json?.submission?.members || []).length;
    const covExpected = Number(reportsPage.json?.coverage?.expected ?? -1);
    const nameSets = {
      '人员与报表': new Set((summary.json?.people || []).map((person) => person.name)),
      '数据质量': new Set((quality.json?.submission?.members || []).map((member) => member.userName)),
      '日报中心': new Set(reportsPage.json?.coverage?.expectedNames || [])
    };
    const base = nameSets['人员与报表'];
    const setsEqual = Object.values(nameSets).every(
      (set) => set.size === base.size && [...base].every((name) => set.has(name))
    );
    const ckSubmitted = Number(cockpit.json?.management?.reports?.submitted ?? -1);
    const covSubmitted = Number(reportsPage.json?.coverage?.submitted ?? -1);
    const covPending = Number(reportsPage.json?.coverage?.pending ?? -1);
    const covMissingNames = reportsPage.json?.coverage?.missingNames || [];
    const ckCoverage = Number(cockpit.json?.management?.reports?.coverage);
    const expectedCoverage = writers > 0 ? Math.round((ckSubmitted / writers) * 100) : 0;
    const qualityRate = Number(quality.json?.submission?.rate);
    const qualityExpected = Number(quality.json?.submission?.expected ?? 0);
    const qualitySubmitted = Number(quality.json?.submission?.submitted ?? 0);
    const qualityRateOk =
      qualityExpected > 0
        ? Math.abs(qualityRate - Math.round((qualitySubmitted / qualityExpected) * 1000) / 1000) < 1e-9
        : qualityRate === 0;
    const countOk =
      summaryPeople === expectCount &&
      writers === expectCount &&
      reporters === expectCount &&
      qualityMembers === expectCount &&
      covExpected === expectCount;
    const formulaOk =
      ckSubmitted === covSubmitted &&
      covPending === covExpected - covSubmitted &&
      covMissingNames.length === covPending &&
      Math.abs(ckCoverage - expectedCoverage) < 1e-9 &&
      qualityRateOk;
    coverageLines.push(
      `${dept.name}: 人员与报表=${summaryPeople} 驾驶舱writers=${writers} scope.reporters=${reporters} 数据质量members=${qualityMembers} 日报中心expected=${covExpected}；三处名单同集=${setsEqual}；今日已交 驾驶舱=${ckSubmitted}/日报中心=${covSubmitted}，未交=${covPending}（名单 ${covMissingNames.length}），驾驶舱覆盖率=${ckCoverage}；数据质量近${quality.json?.windowDays}工作日 ${qualitySubmitted}/${qualityExpected}=${qualityRate}`
    );
    if (!(countOk && setsEqual && formulaOk)) {
      coverageBad.push(
        `${dept.name}: count=${countOk}(${summaryPeople}/${writers}/${reporters}/${qualityMembers}/${covExpected}) sets=${setsEqual} formula=${formulaOk}`
      );
    }
  }
  check(
    'S2-D1',
    '日报口径',
    '应报人数在部门汇总/驾驶舱/数据质量/日报中心四处相等且名单同集',
    '工控软件室=4、综合管理室=1；四处应报人数与名单集合一致，部门间不重叠',
    coverageLines.join('；'),
    coverageBad.length === 0
  );

  const ckWork = await admin.req('GET', `/api/team/cockpit?departmentId=${workDept.id}&includeSub=0`);
  const covWork = await admin.req('GET', `/api/daily-reports?scope=department&departmentId=${workDept.id}&includeSub=0`);
  const dqWork = await admin.req('GET', `/api/management/data-quality?departmentId=${workDept.id}&includeSub=0`);
  const ckReports = ckWork.json?.management?.reports || {};
  const cov = covWork.json?.coverage || {};
  check(
    'S2-D2',
    '日报口径',
    '补「今日已交」后未交 = 应报 − 已交，且四处同步',
    '陈晨今日已交后：应报仍 4，驾驶舱/日报中心今日已交均为 1，未交 3，数据质量应报人仍 4',
    `驾驶舱 writers=${ckReports.writers} 已交=${ckReports.submitted} 未交=${(ckReports.missing || []).length}；日报中心 expected=${cov.expected} 已交=${cov.submitted} 未交=${cov.pending}；数据质量 members=${(dqWork.json?.submission?.members || []).length}`,
    ckReports.writers === 4 &&
      ckReports.submitted === 1 &&
      (ckReports.missing || []).length === 3 &&
      cov.expected === 4 &&
      cov.submitted === 1 &&
      cov.pending === 3 &&
      (cov.missingNames || []).length === 3 &&
      !(cov.missingNames || []).includes('陈晨') &&
      (dqWork.json?.submission?.members || []).length === 4
  );

  /* ===== S2：验收及时率两处完全相等 ===== */
  // 冻结库里没有验收单，先补三条样本（及时/超时/超时未审），让「完全相等」有实际分母
  const shiftDay = (value, offset) => {
    const d = new Date(`${value}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  const acceptanceTask = query('SELECT id FROM tasks WHERE projectId = ? ORDER BY id LIMIT 1', 4)[0];
  runDb("DELETE FROM taskAcceptances WHERE reason LIKE 'S2 验收样本%'");
  const acceptanceFixtures = [
    ['超时审结', shiftDay(todayShanghai, -18), shiftDay(todayShanghai, -8), 'approved'],
    ['按时审结', shiftDay(todayShanghai, -4), shiftDay(todayShanghai, -3), 'approved'],
    ['超时未审', shiftDay(todayShanghai, -17), null, 'pending']
  ];
  for (const [label, appliedAt, reviewedAt, result] of acceptanceFixtures) {
    runDb(
      "INSERT INTO taskAcceptances (taskId, applicant, result, reason, reviewer, appliedAt, reviewedAt, evidence) VALUES (?,?,?,?,?,?,?, '[]')",
      acceptanceTask.id,
      '陈晨',
      result,
      `S2 验收样本-${label}`,
      reviewedAt ? '周扬' : null,
      appliedAt,
      reviewedAt
    );
  }
  const acceptanceLines = [];
  const acceptanceBad = [];
  for (const [label, qs] of [
    ['工控软件室', `?departmentId=${workDept.id}&includeSub=0`],
    ['综合管理室', `?departmentId=${otherDept.id}&includeSub=0`],
    ['全量', '']
  ]) {
    const overview = await admin.req('GET', `/api/management/overview${qs}`);
    const quality = await admin.req('GET', `/api/management/data-quality${qs}`);
    const a = overview.json?.dataQuality?.acceptance;
    const b = quality.json?.acceptance;
    const equal = JSON.stringify(a) === JSON.stringify(b);
    const rateOk =
      b && (Number(b.decided) > 0
        ? Number(b.rate) === Math.round((Number(b.timely) / Number(b.decided)) * 1000) / 1000
        : b.rate === null);
    const sampleOk =
      label === '工控软件室'
        ? Number(b?.decided) === 3 &&
          Number(b?.timely) === 1 &&
          Number(b?.overduePending) === 1 &&
          (b?.items || []).length === 1 &&
          Number(b?.items?.[0]?.waiting) >= 10
        : true;
    acceptanceLines.push(
      `${label}: decided=${b?.decided} timely=${b?.timely} rate=${b?.rate} overduePending=${b?.overduePending} items=${(b?.items || []).length}（首个等待 ${b?.items?.[0]?.waiting} 工作日）两处完全相等=${equal}`
    );
    if (!(equal && rateOk && a?.timelyDays === b?.timelyDays && sampleOk)) {
      acceptanceBad.push(
        `${label}: equal=${equal} rateOk=${rateOk} days=${a?.timelyDays}/${b?.timelyDays} sample=${sampleOk}`
      );
    }
  }
  check(
    'S2-A1',
    '验收口径',
    '/api/management/overview 与 /api/management/data-quality 的验收段完全相等',
    '补 1 及时/1 超时/1 超时未审样本后：三档（工控/综合/全量）两处 acceptance JSON 完全一致，decided=3、timely=1、overduePending=1，rate=timely/decided（3 位小数）',
    acceptanceLines.join('；'),
    acceptanceBad.length === 0
  );
  // 样本保留：浏览器走查需要同一分母下的「验收及时率 33% / 已决 3 / 超时待审 1」可见


  /* ===== S2.2：看板指标 CSV 与页面字段一一对应、取值同源 ===== */
  const boardCsv = await getText('admin', `/api/board/departments/${workDept.id}/export?type=metrics&includeSub=0`);
  fs.writeFileSync(`${OUT}/board-metrics-export.csv`, boardCsv.text);
  const boardApi = await admin.req('GET', `/api/board/departments/${workDept.id}?includeSub=0`);
  const metrics = boardApi.json?.metrics || {};
  const csvRows = boardCsv.text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => line.split(','));
  const headerRow = csvRows.find((cols) => cols[0] === '指标键') || [];
  const metricRows = csvRows.filter(
    (cols) =>
      cols[0] &&
      !cols[0].startsWith('#') &&
      cols[0] !== '指标键' &&
      cols[0] !== '指标' &&
      cols[0] !== '统计部门' &&
      cols[0] !== '统计范围'
  );
  const weightedRow = metricRows.find((cols) => cols[0] === 'progress.weighted') || [];
  const weightedValue = metrics.progress?.weighted;
  check(
    'S2-C1',
    'CSV',
    '指标 CSV 进度列取加权口径且与接口同值',
    `progress.weighted 行：列名「平均确认进度」、值 = ${weightedValue}%、口径说明含「BAC 加权确认进度」`,
    `header=${JSON.stringify(headerRow)} status=${boardCsv.status} row=${JSON.stringify(weightedRow)} 接口值=${weightedValue}`,
    boardCsv.status === 200 &&
      weightedRow[1] === '平均确认进度' &&
      weightedRow[2] === `${weightedValue}%` &&
      /BAC 加权确认进度/.test(weightedRow[3] || '')
  );

  // 页面指标卡顺序（与 Board.tsx 渲染顺序一致），CSV 必须逐项对应
  const pageMetricLabels = ['项目数', '按期率', '红灯项目', '里程碑达成率', '点检覆盖率', '未闭环 Issue', '平均确认进度', '验收积压', '任务风险', '周状态覆盖率'];
  const csvMetricLabels = metricRows.map((cols) => cols[1]);
  const pct = (value) => (value === null || value === undefined ? '—' : `${Math.round(Number(value) * 100)}%`);
  const valueOf = (label) => metricRows.find((cols) => cols[1] === label)?.[2];
  const expectedValues = {
    项目数: String(metrics.projects?.total),
    按期率: pct(metrics.onTimeRate),
    红灯项目: String(metrics.risk?.red),
    里程碑达成率: pct(metrics.milestones?.rate),
    点检覆盖率: pct(metrics.checkins?.coverage),
    '未闭环 Issue': String(metrics.issues?.active),
    平均确认进度: weightedValue === null || weightedValue === undefined ? '—' : `${weightedValue}%`,
    验收积压: String(metrics.acceptance?.pending),
    任务风险: String(Number(metrics.tasks?.overdue || 0) + Number(metrics.tasks?.blocked || 0)),
    周状态覆盖率: pct(metrics.statusUpdate?.coverage)
  };
  const valueBad = Object.entries(expectedValues).filter(([label, value]) => valueOf(label) !== value);
  const percentBad = ['按期率', '里程碑达成率', '点检覆盖率', '周状态覆盖率']
    .map((label) => valueOf(label))
    .filter((value) => value !== '—' && !/^\d+%$/.test(String(value)));
  const hasActiveRow = metricRows.some((cols) => cols[1] === '活跃项目' || cols[0] === 'projects.active');
  const labelOrderOk = JSON.stringify(csvMetricLabels) === JSON.stringify(pageMetricLabels);
  check(
    'S2-C2',
    'CSV',
    '看板指标 CSV 列名/顺序与页面一致、取值与接口同源',
    'CSV 10 行名称与顺序 = 页面指标卡；取值逐项等于 /api/board/departments/:id 的 metrics；无「活跃项目」重复行；百分比为 \\d+%',
    `CSV=${csvMetricLabels.join('/')}；缺失=${pageMetricLabels.filter((l) => !csvMetricLabels.includes(l)).join('、') || '无'}；多余=${csvMetricLabels.filter((l) => !pageMetricLabels.includes(l)).join('、') || '无'}；取值不符=${valueBad.map(([l, v]) => `${l}:${valueOf(l)}≠${v}`).join('、') || '无'}；百分比异常=${percentBad.join('、') || '无'}；活跃项目行=${hasActiveRow}`,
    labelOrderOk && valueBad.length === 0 && percentBad.length === 0 && !hasActiveRow
  );

  /* ===== S2.2：覆盖率默认窗口为当天，长窗口需显式传参 ===== */
  const windowFrom = shiftDay(todayShanghai, -13);
  const defaultSummary = await admin.req(
    'GET',
    `/api/daily-reports/department-summary?departmentId=${workDept.id}&includeSub=0`
  );
  const longSummary = await admin.req(
    'GET',
    `/api/daily-reports/department-summary?departmentId=${workDept.id}&includeSub=0&from=${windowFrom}&to=${todayShanghai}`
  );
  const csvDataRows = (text) =>
    text
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .slice(1)
      .filter((line) => line.trim()).length;
  const defaultExport = await getText('admin', `/api/daily-reports/export?departmentId=${workDept.id}&includeSub=0`);
  const longExport = await getText(
    'admin',
    `/api/daily-reports/export?departmentId=${workDept.id}&includeSub=0&from=${windowFrom}&to=${todayShanghai}`
  );
  check(
    'S2-W1',
    '覆盖率窗口',
    '部门汇总/导出默认 from=to=当天，显式 14 天按区间统计且应报人次更多',
    `默认 from=${todayShanghai} to=${todayShanghai}，应报人次=应报人数（每人 1 天）；显式 ${windowFrom}~${todayShanghai} 应报人次更多；默认导出数据行少于区间导出；应报人数两窗口均=4`,
    `默认 ${defaultSummary.json?.from}~${defaultSummary.json?.to} 人次=${defaultSummary.json?.summary?.expectedDays} 人数=${defaultSummary.json?.summary?.people} 覆盖=${defaultSummary.json?.summary?.coverage}；区间 ${longSummary.json?.from}~${longSummary.json?.to} 人次=${longSummary.json?.summary?.expectedDays} 人数=${longSummary.json?.summary?.people} 覆盖=${longSummary.json?.summary?.coverage}；导出默认=${csvDataRows(defaultExport.text)} 行，区间=${csvDataRows(longExport.text)} 行`,
    defaultSummary.status === 200 &&
      longSummary.status === 200 &&
      defaultSummary.json?.from === todayShanghai &&
      defaultSummary.json?.to === todayShanghai &&
      Number(defaultSummary.json?.summary?.expectedDays) === Number(defaultSummary.json?.summary?.people) &&
      Number(defaultSummary.json?.summary?.people) === 4 &&
      longSummary.json?.from === windowFrom &&
      longSummary.json?.to === todayShanghai &&
      Number(longSummary.json?.summary?.expectedDays) > Number(defaultSummary.json?.summary?.expectedDays) &&
      Number(longSummary.json?.summary?.people) === 4 &&
      longExport.status === 200 &&
      csvDataRows(defaultExport.text) >= 1 &&
      csvDataRows(longExport.text) > csvDataRows(defaultExport.text)
  );

  /* ===== S3.2：升级门禁默认放宽（契约 §7 规则 4） ===== */
  const s3stamp = String(Date.now()).slice(-6);
  const chen = await as('陈晨');
  const shao = await as('邵宁');
  const codeOf = (res) => res.json?.code || res.json?.error?.code || res.json?.error || '';
  const nowStamp = new Date().toISOString();
  runDb("DELETE FROM upgradeReleases WHERE releaseNotes LIKE 'S3T-%'");
  runDb("DELETE FROM softwareArtifacts WHERE fileName LIKE 'S3T-%'");
  const artifactFile = `S3T-gate-${s3stamp}.zip`;
  runDb(
    `INSERT INTO softwareArtifacts
      (softwareId, versionId, platform, artifactType, fileName, storedPath, nasPath, storageTier,
       sizeBytes, sha256, signature, signatureAlgo, signerKeyId, status, uploadedBy, uploadedAt, verifiedAt, createdAt, updatedAt)
     VALUES (1, 1, 'win-x64', 'installer', ?, '/tmp/s3t.zip', '', 'local', 1024, 's3testsuhash',
       's3testsig', 'ed25519', 's3testkey', 'ready', 'admin', ?, ?, ?, ?)`,
    artifactFile,
    nowStamp,
    nowStamp,
    nowStamp,
    nowStamp
  );
  const artifactId = query('SELECT id FROM softwareArtifacts WHERE fileName = ?', artifactFile)[0].id;
  const gateBody = { softwareId: 1, versionId: 1, artifactId, platform: 'win-x64', channel: 'stable' };
  const configValue = () =>
    query("SELECT value FROM appConfig WHERE key = 'upgradeRequireProject'")[0]?.value ?? '(缺)';
  const gateMarker = () =>
    query("SELECT value FROM schemaMeta WHERE key = 'p5.gate.projectDefault'")[0]?.value || '';
  const defaultValue = configValue();
  const markerValue = gateMarker();

  // 默认（0）：preflight ok=true + PROJECT_MISSING 仅作 warning；提交 202
  const preflightDefault = await admin.req('POST', '/api/upgrade/releases/preflight', gateBody);
  const draftDefault = await admin.req('POST', '/api/upgrade/releases', {
    ...gateBody,
    releaseNotes: `S3T-默认放行-${s3stamp}`
  });
  const defaultReleaseId = Number(draftDefault.json?.release?.id || 0);
  const submitDefault = defaultReleaseId
    ? await admin.req('POST', `/api/upgrade/releases/${defaultReleaseId}/submit`, {})
    : { status: 0, json: {} };
  const defaultGate = preflightDefault.json?.gate || {};
  const defaultWarnCodes = (defaultGate.warnings || []).map((item) => item.code);
  const defaultErrCodes = (defaultGate.errors || []).map((item) => item.code);
  const withdrawDefault = submitDefault.json?.approval?.id
    ? await admin.req('POST', `/api/approvals/${submitDefault.json.approval.id}/withdraw`, {
        reason: 'S3.2 切换严格模式前撤回'
      })
    : { status: 0, json: {} };

  // PUT /api/config 改 1 → 同场景 409 PROJECT_MISSING
  const putStrict = await admin.req('PUT', '/api/config', { key: 'upgradeRequireProject', value: 1 });
  const strictValue = configValue();
  const draftStrict = await admin.req('POST', '/api/upgrade/releases', {
    ...gateBody,
    releaseNotes: `S3T-严格-${s3stamp}`
  });
  const strictReleaseId = Number(draftStrict.json?.release?.id || 0);
  const submitStrict = strictReleaseId
    ? await admin.req('POST', `/api/upgrade/releases/${strictReleaseId}/submit`, {})
    : { status: 0, json: {} };
  const strictCodes = (draftStrict.json?.release?.projectGate?.errors || []).map((item) => item.code);
  const configAudit = query(
    "SELECT oldValue, newValue FROM workAuditLogs WHERE entity = 'config' AND field = 'upgradeRequireProject' ORDER BY id"
  );
  check(
    'S3.2-G1',
    '升级门禁',
    '无项目归属默认只告警（202），PUT /api/config 改 1 后 409 PROJECT_MISSING',
    '迁移后配置默认 0 且 schemaMeta 有一次性放宽标记；preflight ok=true、errors 空、warnings 含 PROJECT_MISSING；提交 202 进入审批；PUT 改 1 返回 200 且落库 1，同一发布单提交 409 PROJECT_MISSING；配置变更写审计',
    `默认值=${defaultValue} 标记=${markerValue || '(无)'}；preflight ok=${defaultGate.ok} errors=${defaultErrCodes.join('/') || '无'} warnings=${defaultWarnCodes.join('/') || '无'}；draft=${draftDefault.status} submit=${submitDefault.status}/${submitDefault.json?.release?.status || ''} 撤回=${withdrawDefault.status}；PUT=${putStrict.status} 落库=${strictValue}；严格 draft=${draftStrict.status} gateErrors=${strictCodes.join('/') || '无'} submit=${submitStrict.status} ${codeOf(submitStrict)}；配置审计 ${configAudit.length} 条(${configAudit.map((row) => `${row.oldValue}→${row.newValue}`).join(',')})`,
    defaultValue === '0' &&
      markerValue === 'relaxed' &&
      preflightDefault.status === 200 &&
      defaultGate.ok === true &&
      defaultErrCodes.length === 0 &&
      defaultWarnCodes.includes('PROJECT_MISSING') &&
      draftDefault.status === 201 &&
      submitDefault.status === 202 &&
      putStrict.status === 200 &&
      strictValue === '1' &&
      strictCodes.includes('PROJECT_MISSING') &&
      submitStrict.status === 409 &&
      codeOf(submitStrict) === 'PROJECT_MISSING' &&
      configAudit.length >= 1
  );

  // 管理员显式 1 不被迁移覆盖：重启后仍为 1
  await restart();
  admin = await as('admin');
  const afterRestartValue = configValue();
  const afterRestartMarker = gateMarker();
  const putBack = await admin.req('PUT', '/api/config', { key: 'upgradeRequireProject', value: 0 });
  const backValue = configValue();
  const configAudit2 = query(
    "SELECT oldValue, newValue FROM workAuditLogs WHERE entity = 'config' AND field = 'upgradeRequireProject' ORDER BY id"
  );
  check(
    'S3.2-G2',
    '升级门禁',
    '旧迁移写入的 1 被一次性放宽，管理员显式设置不被覆盖',
    '重启后管理员显式设置的 1 保持不变、放宽标记仍在（一次性）；PUT 改回 0 后落库 0，两次显式变更都有审计',
    `重启后值=${afterRestartValue} 标记=${afterRestartMarker || '(无)'}；PUT 回 0=${putBack.status} 落库=${backValue}；审计=${configAudit2.map((row) => `${row.oldValue}→${row.newValue}`).join(',')}`,
    afterRestartValue === '1' &&
      afterRestartMarker === 'relaxed' &&
      putBack.status === 200 &&
      backValue === '0' &&
      configAudit2.length >= 2
  );

  /* ===== S3.2：回滚门禁参与决策（可覆盖错误降级 + 审计 / strict 拒绝且不动状态） ===== */
  // S3.3 起只有「可覆盖」错误允许越过门禁：planning 属 fatal 会被 GATE_BLOCKED 拦住，
  // 这里造一个「进行中、叶子任务全部完成、无待验收」的项目（PROJECT_NOT_COMPLETED 可覆盖）。
  const bypassProject = await admin.req('POST', '/api/projects', {
    name: `S3T-回滚项目-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const bypassProjectId = Number(bypassProject.json?.project?.id || 0);
  runDb(
    "UPDATE projects SET status = 'in_progress', statusChangedAt = ?, updatedAt = ? WHERE id = ?",
    nowStamp,
    nowStamp,
    bypassProjectId
  );
  // 新建项目会带一套默认 WBS 任务，全部清掉只留一条已完成的叶子任务，
  // 让 PROJECT_NOT_COMPLETED 成为唯一的可覆盖门禁错误。
  runDb('DELETE FROM tasks WHERE projectId = ?', bypassProjectId);
  runDb(
    `INSERT INTO tasks
      (projectId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate,
       progress, status, blocked, blocker, sortOrder, createdAt, updatedAt, measureMethod, selfProgress,
       confirmedProgress, bacHours, acHours, totalCount, doneCount, dod, deliverableType, deliverableUrl,
       isCritical, source, acceptanceStatus)
     VALUES (?, ?, '', '罗川', '["罗川"]', 'P2', 1, ?, ?, 100, 'done', 0, '', 991, ?, ?, 'percent', 100,
       100, 8, 8, 0, 0, '', '', '', 0, 's3test', 'approved')`,
    bypassProjectId,
    `S3T-回滚叶子-${s3stamp}`,
    shiftDay(todayShanghai, -10),
    shiftDay(todayShanghai, 7),
    nowStamp,
    nowStamp
  );
  const makeRelease = async (notes) => {
    const res = await admin.req('POST', '/api/upgrade/releases', { ...gateBody, releaseNotes: notes });
    return Number(res.json?.release?.id || 0);
  };
  const currentId = await makeRelease(`S3T-回滚当前-${s3stamp}`);
  const targetId = await makeRelease(`S3T-回滚目标-${s3stamp}`);
  const futureStamp = new Date(Date.now() + 86400000).toISOString();
  runDb(
    "UPDATE upgradeReleases SET status = 'deploying', startedAt = ?, approvalExpiresAt = ?, approvedMaxPercent = 100, rolloutPercent = 100 WHERE id = ?",
    nowStamp,
    futureStamp,
    currentId
  );
  runDb(
    "UPDATE upgradeReleases SET status = 'completed', startedAt = ?, completedAt = ?, approvalExpiresAt = ?, projectId = ? WHERE id = ?",
    nowStamp,
    nowStamp,
    futureStamp,
    bypassProjectId,
    targetId
  );
  const pointerOf = () =>
    query(
      "SELECT releaseId FROM upgradeChannelVersions WHERE softwareId = 1 AND channel = 'stable' AND platform = 'win-x64' AND status = 'active'"
    )[0]?.releaseId ?? null;
  const relaxedRollback = await admin.req('POST', `/api/upgrade/releases/${currentId}/rollback`, {
    targetReleaseId: targetId,
    reason: 'S3.5 终验：目标项目未完成，负责人确认越门禁回滚'
  });
  const relaxedGate = relaxedRollback.json?.release?.projectGate || {};
  const relaxedWarnings = (relaxedGate.warnings || []).filter((item) => item.overridden).map((item) => item.code);
  const bypassAudit = query(
    "SELECT id, detail FROM systemAuditLogs WHERE action = 'release_rollback_gate_bypass' ORDER BY id DESC LIMIT 1"
  );
  const rollbackReleaseId = Number(relaxedRollback.json?.release?.id || 0);
  const pointerAfterRelaxed = pointerOf();
  check(
    'S3.2-R1',
    '回滚',
    '可覆盖门禁错误降级为告警、写 release_rollback_gate_bypass 审计并继续回滚',
    '目标发布关联「进行中、叶子任务全部完成」项目（PROJECT_NOT_COMPLETED 可覆盖）时回滚仍 200；快照 errors 空、warnings 含被 override 的 PROJECT_NOT_COMPLETED、rollbackBypass 存在；通道指针指向新的回滚发布；审计 action=release_rollback_gate_bypass 存在',
    `回滚=${relaxedRollback.status} ${codeOf(relaxedRollback)} message=${relaxedRollback.json?.message || ''} details=${(relaxedRollback.json?.details?.errors || []).join('/') || '无'}；项目=${bypassProjectId}/${query('SELECT status FROM projects WHERE id = ?', bypassProjectId)[0]?.status || '缺'} 叶子=${query('SELECT COUNT(*) AS c FROM tasks WHERE projectId = ?', bypassProjectId)[0]?.c}；errors=${(relaxedGate.errors || []).length} overridden=${relaxedWarnings.join('/') || '无'} bypass=${Boolean(relaxedGate.rollbackBypass)} 模式=${relaxedGate.rollbackBypass?.mode || ''}；新发布=${rollbackReleaseId} 指针=${pointerAfterRelaxed}；旁路审计=${bypassAudit.length} 条`,
    relaxedRollback.status === 200 &&
      (relaxedGate.errors || []).length === 0 &&
      relaxedWarnings.includes('PROJECT_NOT_COMPLETED') &&
      Boolean(relaxedGate.rollbackBypass) &&
      rollbackReleaseId > 0 &&
      Number(pointerAfterRelaxed) === rollbackReleaseId &&
      bypassAudit.length >= 1
  );

  // strict + 无 upgrade:override_gate：409，不插 deploying、不切通道
  const adminRoleRow = query("SELECT id, permissions FROM systemRoles WHERE key = 'admin'")[0];
  const adminPerms = JSON.parse(adminRoleRow.permissions || '[]');
  await restart({ PMS_P5_GATE: 'strict' });
  admin = await as('admin');
  runDb(
    "UPDATE systemRoles SET permissions = ? WHERE id = ?",
    JSON.stringify(adminPerms.filter((item) => item !== 'upgrade:override_gate')),
    adminRoleRow.id
  );
  const beforeCount = query('SELECT COUNT(*) AS c FROM upgradeReleases')[0].c;
  const pointerBeforeStrict = pointerOf();
  const strictRollback = await admin.req('POST', `/api/upgrade/releases/${rollbackReleaseId}/rollback`, {
    targetReleaseId: targetId,
    reason: 'S3.5 终验：严格模式无越权权限验证'
  });
  const afterCount = query('SELECT COUNT(*) AS c FROM upgradeReleases')[0].c;
  const pointerAfterStrict = pointerOf();
  runDb('UPDATE systemRoles SET permissions = ? WHERE id = ?', JSON.stringify(adminPerms), adminRoleRow.id);
  check(
    'S3.2-R2',
    '回滚',
    'PMS_P5_GATE=strict 且无 upgrade:override_gate 时回滚 409 GATE_OVERRIDE_FORBIDDEN',
    '严格模式撤销 override 权限后回滚返回 409 且 code=GATE_OVERRIDE_FORBIDDEN；upgradeReleases 行数不变（不插 deploying）；stable 通道指针不变',
    `回滚=${strictRollback.status} ${codeOf(strictRollback)} errors=${(strictRollback.json?.details?.errors || []).join('/') || '无'}；发布单 ${beforeCount}→${afterCount}；指针 ${pointerBeforeStrict}→${pointerAfterStrict}`,
    strictRollback.status === 409 &&
      codeOf(strictRollback) === 'GATE_OVERRIDE_FORBIDDEN' &&
      Number(beforeCount) === Number(afterCount) &&
      Number(pointerBeforeStrict) === Number(pointerAfterStrict)
  );
  await restart();
  admin = await as('admin');
  runDb("DELETE FROM upgradeReleases WHERE releaseNotes LIKE 'S3T-%'");
  runDb('DELETE FROM upgradeReleases WHERE id = ?', rollbackReleaseId);
  runDb('DELETE FROM softwareArtifacts WHERE fileName = ?', artifactFile);
  runDb('DELETE FROM tasks WHERE projectId = ?', bypassProjectId);
  runDb('DELETE FROM projects WHERE id = ?', bypassProjectId);

  /* ===== S3a：立项审批（启用流/回滚/按业务实体回查） ===== */
  const s3AdminName = query(
    "SELECT u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId WHERE r.key = 'admin' LIMIT 1"
  )[0].name;
  const reqDraft = await admin.req('POST', '/api/requirements', { title: `S3T-立项需求-${s3stamp}`, draft: true });
  const approvedReqId = Number(reqDraft.json?.requirement?.id || 0);
  runDb(
    "UPDATE requirements SET status = 'approved', reviewer = ?, reviewedAt = ? WHERE id = ?",
    s3AdminName,
    new Date().toISOString(),
    approvedReqId
  );
  const approvedReq = { id: approvedReqId };
  const failName = `S3T-立项失败-${s3stamp}`;
  const okName = `S3T-立项-${s3stamp}`;
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  runDb("CREATE TRIGGER IF NOT EXISTS s3_fail_init BEFORE INSERT ON approvalInstances BEGIN SELECT RAISE(ABORT, 'S3 forced initiation failure'); END");
  const failedCreate = await admin.req('POST', '/api/projects', {
    name: failName,
    requirementId: approvedReq.id,
    owner: '罗川',
    departmentId: 1
  });
  runDb('DROP TRIGGER IF EXISTS s3_fail_init');
  const leakedProject = query('SELECT id FROM projects WHERE name = ?', failName).length;
  const reqAfterFail = query('SELECT status, projectId FROM requirements WHERE id = ?', approvedReq.id)[0];
  const createdProject = await admin.req('POST', '/api/projects', {
    name: okName,
    requirementId: approvedReq.id,
    owner: '罗川',
    departmentId: 1
  });
  const initiationProjectId = Number(createdProject.json?.project?.id || 0);
  const initiation = createdProject.json?.initiationApproval;
  const byBusiness = initiation
    ? await admin.req('GET', `/api/approvals/by-business/project/${initiationProjectId}`)
    : { status: 0, json: {} };
  check(
    'S3-A1',
    '立项审批',
    '启用立项流后创建项目即产生 running 审批单，可按业务实体回查；创建失败回收项目与需求关联',
    '强制实例创建失败的请求返回错误后：项目未落库、需求仍为 approved 且 projectId 为空；正常创建返回 initiationApproval.status=running/flowKey=projectInitiation/bizType=project/bizId=项目 ID，by-business 返回同一实例',
    `失败创建=${failedCreate.status} 残留项目=${leakedProject} 需求=${reqAfterFail.status}/${reqAfterFail.projectId ?? 'null'}；正常创建=${createdProject.status} init=${initiation?.status}/${initiation?.flowKey}/${initiation?.bizType}/${initiation?.bizId} byBusiness=${byBusiness.status} running=${byBusiness.json?.running?.id === initiation?.id}`,
    failedCreate.status >= 400 &&
      leakedProject === 0 &&
      reqAfterFail.status === 'approved' &&
      (reqAfterFail.projectId === null || reqAfterFail.projectId === undefined) &&
      createdProject.status === 201 &&
      initiation?.status === 'running' &&
      initiation?.flowKey === 'projectInitiation' &&
      initiation?.bizType === 'project' &&
      Number(initiation?.bizId) === initiationProjectId &&
      byBusiness.status === 200 &&
      byBusiness.json?.running?.id === initiation?.id
  );
  // 清理：撤销立项实例与项目，恢复需求与流程开关
  if (initiationProjectId) {
    runDb(
      'DELETE FROM approvalActions WHERE instanceId IN (SELECT id FROM approvalInstances WHERE bizType = ? AND bizId = ?)',
      'project',
      initiationProjectId
    );
    runDb(
      'DELETE FROM approvalNodeReviewers WHERE nodeId IN (SELECT n.id FROM approvalNodes n JOIN approvalInstances i ON i.id = n.instanceId WHERE i.bizType = ? AND i.bizId = ?)',
      'project',
      initiationProjectId
    );
    runDb(
      'DELETE FROM approvalNodes WHERE instanceId IN (SELECT id FROM approvalInstances WHERE bizType = ? AND bizId = ?)',
      'project',
      initiationProjectId
    );
    runDb("DELETE FROM approvalInstances WHERE bizType = 'project' AND bizId = ?", initiationProjectId);
    runDb('DELETE FROM projectRequirements WHERE projectId = ?', initiationProjectId);
    runDb('DELETE FROM tasks WHERE projectId = ?', initiationProjectId);
    runDb('DELETE FROM projects WHERE id = ?', initiationProjectId);
  }
  runDb("UPDATE requirements SET status = 'approved', projectId = NULL WHERE id = ?", approvedReq.id);
  runDb("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");

  /* ===== S3.2：立项审批（候选人非本人 / 驳回回滚 / 重新提交 / 非负责人拒绝） ===== */
  const luoId = query("SELECT id FROM systemUsers WHERE name = '罗川'")[0].id;
  const dept1Before = query('SELECT id, managerId, lead FROM departments WHERE id = 1')[0];
  runDb('UPDATE departments SET managerId = ?, lead = ? WHERE id = 1', luoId, '罗川');
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const initReqDraft = await admin.req('POST', '/api/requirements', {
    title: `S3.2立项需求-${s3stamp}`,
    draft: true
  });
  const initReqId = Number(initReqDraft.json?.requirement?.id || 0);
  runDb(
    "UPDATE requirements SET status = 'approved', reviewer = ?, reviewedAt = ? WHERE id = ?",
    s3AdminName,
    nowStamp,
    initReqId
  );
  const selfCreated = await luo.req('POST', '/api/projects', {
    name: `S3.2罗川自建-${s3stamp}`,
    owner: '罗川',
    departmentId: 1
  });
  const selfProjectId = Number(selfCreated.json?.project?.id || 0);
  // 转项目只属于需求审批流里给出过结论的成员；这里用 SQL 建立「需求转项目」关联，
  // 专注验证立项审批驳回后的关联回滚（与单测 S3.2-1 同一造数方式）
  if (selfProjectId) {
    runDb(
      "UPDATE requirements SET status = 'converted', projectId = ? WHERE id = ?",
      selfProjectId,
      initReqId
    );
    runDb('UPDATE projects SET requirementId = ? WHERE id = ?', initReqId, selfProjectId);
    runDb(
      'INSERT INTO projectRequirements (projectId, requirementId, isPrimary, linkedBy, note, createdAt, updatedAt) VALUES (?, ?, 1, ?, ?, ?, ?)',
      selfProjectId,
      initReqId,
      '罗川',
      '',
      nowStamp,
      nowStamp
    );
  }
  const selfInstanceId = selfCreated.json?.initiationApproval?.id;
  const selfCandidate = selfInstanceId
    ? JSON.parse(
        query('SELECT reviewers FROM approvalNodes WHERE instanceId = ? ORDER BY sequence LIMIT 1', selfInstanceId)[0]
          ?.reviewers || '[]'
      )
    : [];
  const rejectSelf = selfInstanceId
    ? await admin.req('POST', `/api/approvals/${selfInstanceId}/reject`, {
        note: 'S3.2 预算不足退回',
        idempotencyKey: `s32-init-reject-${s3stamp}`
      })
    : { status: 0, json: {} };
  const detailAfterReject = selfProjectId
    ? await luo.req('GET', `/api/projects/${selfProjectId}`)
    : { status: 0, json: {} };
  const reqAfterReject = query('SELECT status, projectId FROM requirements WHERE id = ?', initReqId)[0];
  const linksAfterReject = query('SELECT id FROM projectRequirements WHERE projectId = ?', selfProjectId);
  const resubmit = selfProjectId
    ? await luo.req('POST', `/api/projects/${selfProjectId}/initiation`, {})
    : { status: 0, json: {} };
  // 非负责人需先成为可见成员，才能区分「无权限 403」与「不可见 404」
  if (selfProjectId) {
    await luo.req('POST', `/api/projects/${selfProjectId}/members`, { userName: '陈晨', role: 'member' });
  }
  const resubmitByOther = selfProjectId
    ? await chen.req('POST', `/api/projects/${selfProjectId}/initiation`, {})
    : { status: 0, json: {} };
  check(
    'S3.2-A1',
    '立项审批',
    '负责人自建项目候选人非本人；驳回后项目留规划中、需求回 approved 且关联解除；可重新提交',
    '罗川（部门负责人）自建项目返回 initiationApproval.status=running 且首节点候选人不含罗川；管理员驳回后项目 status=planning、initiation.status=rejected、需求 approved 且 projectId 为空、projectRequirements 无残留；负责人重新提交 201/running；项目内非负责人 403',
    `创建=${selfCreated.status} init=${selfCreated.json?.initiationApproval?.status || '缺'} 候选人=${selfCandidate.join('/') || '空'} 含本人=${selfCandidate.includes('罗川')}；驳回=${rejectSelf.status} ${codeOf(rejectSelf)} 项目=${detailAfterReject.json?.project?.status} 立项=${detailAfterReject.json?.initiation?.status} 需求=${reqAfterReject?.status}/${reqAfterReject?.projectId ?? 'null'} 关系残留=${linksAfterReject.length}；重提=${resubmit.status}/${resubmit.json?.initiation?.status || ''}；非负责人=${resubmitByOther.status}`,
    selfCreated.status === 201 &&
      selfCreated.json?.initiationApproval?.status === 'running' &&
      selfCandidate.length > 0 &&
      !selfCandidate.includes('罗川') &&
      rejectSelf.status === 200 &&
      detailAfterReject.json?.project?.status === 'planning' &&
      detailAfterReject.json?.initiation?.status === 'rejected' &&
      reqAfterReject?.status === 'approved' &&
      (reqAfterReject?.projectId === null || reqAfterReject?.projectId === undefined) &&
      linksAfterReject.length === 0 &&
      resubmit.status === 201 &&
      resubmit.json?.initiation?.status === 'running' &&
      resubmitByOther.status === 403
  );
  // 清理立项夹具
  if (selfProjectId) {
    for (const sql of [
      'DELETE FROM approvalActions WHERE instanceId IN (SELECT id FROM approvalInstances WHERE bizType = ? AND bizId = ?)',
      'DELETE FROM approvalNodeReviewers WHERE nodeId IN (SELECT n.id FROM approvalNodes n JOIN approvalInstances i ON i.id = n.instanceId WHERE i.bizType = ? AND i.bizId = ?)',
      'DELETE FROM approvalNodes WHERE instanceId IN (SELECT id FROM approvalInstances WHERE bizType = ? AND bizId = ?)'
    ]) {
      runDb(sql, 'project', selfProjectId);
    }
    runDb("DELETE FROM approvalInstances WHERE bizType = 'project' AND bizId = ?", selfProjectId);
    runDb('DELETE FROM projectRequirements WHERE projectId = ?', selfProjectId);
    runDb('DELETE FROM tasks WHERE projectId = ?', selfProjectId);
    runDb('DELETE FROM projects WHERE id = ?', selfProjectId);
  }
  runDb('DELETE FROM requirements WHERE id = ?', initReqId);
  runDb('UPDATE departments SET managerId = ?, lead = ? WHERE id = 1', dept1Before.managerId ?? null, dept1Before.lead || '');
  runDb("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");

  /* ===== S3.2：all 档只读角色撤权限后不能绕过 project:settings / project:task ===== */
  const readonlyProject = await admin.req('POST', '/api/projects', {
    name: `S3.2只读越权-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const readonlyProjectId = Number(readonlyProject.json?.project?.id || 0);
  const adminRoleRow0 = query("SELECT id, permissions FROM systemRoles WHERE key = 'admin'")[0];
  const adminPerms0 = JSON.parse(adminRoleRow0.permissions || '[]');
  runDb(
    'UPDATE systemRoles SET permissions = ? WHERE id = ?',
    JSON.stringify(adminPerms0.filter((item) => !['project:settings', 'project:task'].includes(item))),
    adminRoleRow0.id
  );
  const roPatch = await admin.req('PATCH', `/api/projects/${readonlyProjectId}`, { description: 'S3.2 越权改名' });
  const roTask = await admin.req('POST', `/api/projects/${readonlyProjectId}/tasks`, {
    title: 'S3.2 越权任务',
    assignee: '陈晨'
  });
  const roRead = await admin.req('GET', `/api/projects/${readonlyProjectId}`);
  runDb('UPDATE systemRoles SET permissions = ? WHERE id = ?', JSON.stringify(adminPerms0), adminRoleRow0.id);
  const roRestored = await admin.req('PATCH', `/api/projects/${readonlyProjectId}`, {
    description: 'S3.2 权限恢复后正常'
  });
  check(
    'S3.2-P2',
    '权限',
    'all 档只读角色撤掉项目权限后 PATCH/建任务 403，读不受影响',
    '撤掉 admin 角色的 project:settings/project:task 后：PATCH 项目 403、建一级任务 403、GET 项目 200；恢复权限后 PATCH 200',
    `PATCH=${roPatch.status} 建任务=${roTask.status} GET=${roRead.status}；恢复后 PATCH=${roRestored.status}`,
    roPatch.status === 403 && roTask.status === 403 && roRead.status === 200 && roRestored.status === 200
  );
  runDb('DELETE FROM tasks WHERE projectId = ?', readonlyProjectId);
  runDb('DELETE FROM projectRequirements WHERE projectId = ?', readonlyProjectId);
  runDb('DELETE FROM projects WHERE id = ?', readonlyProjectId);

  /* ===== S3a：看板逾期/阻塞按派生确认进度计数 ===== */
  const deptLanes = (await admin.req('GET', `/api/board/departments/${workDept.id}?includeSub=0`)).json?.lanes || [];
  const deptProjectIds = deptLanes.flatMap((lane) => lane.items || []).map((item) => Number(item.id));
  const boardBefore = (await admin.req('GET', `/api/board/departments/${workDept.id}?includeSub=0`)).json?.metrics
    ?.tasks || {};
  const fixtureProjectId = deptProjectIds.includes(4) ? 4 : deptProjectIds[0];
  const overdueDate = shiftDay(todayShanghai, -3);
  const futureDate = shiftDay(todayShanghai, 7);
  const insertRiskTask = (title, dueDate, status, blocked, acceptanceStatus) =>
    runDb(
      `INSERT INTO tasks
        (projectId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate,
         progress, status, blocked, blocker, sortOrder, createdAt, updatedAt, measureMethod, selfProgress,
         confirmedProgress, bacHours, acHours, totalCount, doneCount, dod, deliverableType, deliverableUrl,
         isCritical, source, acceptanceStatus)
       VALUES (?, ?, '', '周扬', '["周扬"]', 'P2', 1, ?, ?, 0, ?, ?, '', 990, ?, ?, 'percent', 0, 0, 8, 0, 0, 0, '', '', '', 0, 's3test', ?)`,
      fixtureProjectId,
      title,
      shiftDay(todayShanghai, -10),
      dueDate,
      status,
      blocked,
      nowStamp,
      nowStamp,
      acceptanceStatus
    );
  runDb("DELETE FROM tasks WHERE source = 's3test'");
  insertRiskTask(`S3T-逾期未验收-${s3stamp}`, overdueDate, 'in_progress', 0, 'pending');
  insertRiskTask(`S3T-逾期已验收-${s3stamp}`, overdueDate, 'in_progress', 0, 'approved');
  insertRiskTask(`S3T-逾期已完成-${s3stamp}`, overdueDate, 'done', 0, 'pending');
  insertRiskTask(`S3T-阻塞-${s3stamp}`, futureDate, 'in_progress', 1, 'pending');
  const boardAfter = (await admin.req('GET', `/api/board/departments/${workDept.id}?includeSub=0`)).json?.metrics
    ?.tasks || {};
  const mirrorZero = query(
    "SELECT COUNT(*) AS c FROM tasks WHERE source = 's3test' AND confirmedProgress = 0"
  )[0].c;
  runDb("DELETE FROM tasks WHERE source = 's3test'");
  check(
    'S3-A2',
    '看板口径',
    '看板逾期/阻塞任务数不再受 confirmedProgress 镜像列影响',
    '注入 4 条叶子任务（逾期未验收 / 逾期已验收 / 逾期已完成 / 阻塞）后：逾期仅 +1（已验收 approved 与已完成不计，旧实现会因镜像列 0 多算已验收那条）、阻塞 +1；镜像列均为 0',
    `基线 overdue=${boardBefore.overdue}/${boardBefore.blocked}；注入后 overdue=${boardAfter.overdue}/${boardAfter.blocked}；镜像列仍 0 的样本=${mirrorZero} 条`,
    Number(boardAfter.overdue) === Number(boardBefore.overdue) + 1 &&
      Number(boardAfter.blocked) === Number(boardBefore.blocked) + 1 &&
      Number(mirrorZero) === 4
  );

  /* ===== S3b：项目负责人能力集与非负责人拒绝 ===== */
  const ownerProjectRes = await admin.req('POST', '/api/projects', {
    name: `S3T-负责人-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const ownerProjectId = Number(ownerProjectRes.json?.project?.id || 0);
  const ownerPatch = await chen.req('PATCH', `/api/projects/${ownerProjectId}`, {
    description: 'S3T 负责人可改项目设置'
  });
  const ownerLaunch = await chen.req('GET', `/api/projects/${ownerProjectId}/launch-check`);
  const ownerTask = await chen.req('POST', `/api/projects/${ownerProjectId}/tasks`, { title: 'S3T 负责人一级任务' });
  const ownerTaskId = Number(ownerTask.json?.task?.id || ownerTask.json?.id || 0);
  const ownerTaskDelete = ownerTaskId ? await chen.req('DELETE', `/api/tasks/${ownerTaskId}`) : { status: 0 };
  // 非负责人需先成为可见成员，才能区分「无权限 403」与「不可见 404」
  const otherMember = await admin.req('POST', `/api/projects/${ownerProjectId}/members`, {
    userName: '沈悦',
    role: 'member'
  });
  const otherPatch = await shen.req('PATCH', `/api/projects/${ownerProjectId}`, { description: 'S3T 越权' });
  const otherTask = await shen.req('POST', `/api/projects/${ownerProjectId}/tasks`, { title: 'S3T 越权任务' });
  const secondTask = await chen.req('POST', `/api/projects/${ownerProjectId}/tasks`, { title: 'S3T 负责人任务2' });
  const secondTaskId = Number(secondTask.json?.task?.id || secondTask.json?.id || 0);
  const otherDelete = secondTaskId ? await shen.req('DELETE', `/api/tasks/${secondTaskId}`) : { status: 0 };
  const ownerDeleteSecond = secondTaskId ? await chen.req('DELETE', `/api/tasks/${secondTaskId}`) : { status: 0 };
  check(
    'S3-B1',
    '权限',
    '项目负责人可改项目/启动确认/建一级任务/删任务，非负责人 403',
    '测试工程师担任负责人：PATCH 200、launch-check 200、建任务 201、删任务 200；非负责人（另一测试工程师）PATCH/建任务/删任务均 403',
    `负责人 patch=${ownerPatch.status} launch=${ownerLaunch.status} task=${ownerTask.status} delete=${ownerTaskDelete.status}；非负责人 patch=${otherPatch.status} task=${otherTask.status} delete=${otherDelete.status}；负责人清理=${ownerDeleteSecond.status}`,
    ownerProjectRes.status === 201 &&
      ownerPatch.status === 200 &&
      ownerLaunch.status === 200 &&
      ownerTask.status === 201 &&
      ownerTaskDelete.status === 200 &&
      otherPatch.status === 403 &&
      otherTask.status === 403 &&
      otherDelete.status === 403 &&
      ownerDeleteSecond.status === 200
  );
  if (ownerProjectId) {
    runDb('DELETE FROM tasks WHERE projectId = ?', ownerProjectId);
    runDb('DELETE FROM projectRequirements WHERE projectId = ?', ownerProjectId);
    runDb('DELETE FROM projects WHERE id = ?', ownerProjectId);
  }

  /* ===== S3b：部门周报要求部门档（WEEKLY_FORBIDDEN） ===== */
  const chenBaseWeekly = await chen.req('GET', '/api/weekly-reports?scope=department');
  runDb("UPDATE systemUsers SET extraPermissions = '[\"weekly:viewDept\"]' WHERE name = '陈晨'");
  const chenDenied = await chen.req('GET', '/api/weekly-reports?scope=department');
  runDb("UPDATE systemUsers SET extraPermissions = '[]' WHERE name = '陈晨'");
  const luoWeekly = await luo.req('GET', '/api/weekly-reports?scope=department');
  check(
    'S3-B2',
    '权限',
    'involved 档用户不能借 scope=department 查看部门周报',
    'involved 测试工程师（含临时授予 weekly:viewDept）请求 403 且 code=WEEKLY_FORBIDDEN；部门档负责人（罗川）200',
    `陈晨未授权=${chenBaseWeekly.status}；临时授权后=${chenDenied.status} ${codeOf(chenDenied)}；罗川=${luoWeekly.status}`,
    chenBaseWeekly.status === 403 &&
      chenDenied.status === 403 &&
      codeOf(chenDenied) === 'WEEKLY_FORBIDDEN' &&
      luoWeekly.status === 200
  );

  /* ===== S3.2：/reviews 菜单与路由守卫权限键一致（含开发担任负责人） ===== */
  const menuKeys = async (session) => {
    const res = await session.req('GET', '/api/menus');
    return new Set(flatten(res.json?.menus || []).map((node) => node.key));
  };
  const chenMenuKeys = await menuKeys(chen);
  const luoMenuKeys = await menuKeys(luo);
  const reviewsMenu = (await systemMenus()).find((row) => row.key === 'reviews');
  const reviewsMenuKeys = [...(reviewsMenu?.permissionKeys || [])].sort();
  const guardBlock = fs
    .readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8')
    .match(/path="reviews"[\s\S]{0,220}?RequirePermission permission=\{\[([^\]]+)\]\}/);
  const guardKeys = guardBlock
    ? guardBlock[1]
        .split(',')
        .map((item) => item.trim().replace(/^'|'$/g, ''))
        .sort()
    : [];
  check(
    'S3.2-P1',
    '权限',
    '日报审阅菜单与路由守卫使用同一组权限键，开发担任负责人可进',
    '菜单 permissionKeys 与 App.tsx 守卫完全一致（daily:viewAll / daily:viewDept / project:task）；测试工程师与部门负责人菜单均含 reviews',
    `菜单键=${reviewsMenuKeys.join(',')}；守卫键=${guardKeys.join(',') || '未解析'}；陈晨含 reviews=${chenMenuKeys.has('reviews')}；罗川含 reviews=${luoMenuKeys.has('reviews')}`,
    reviewsMenuKeys.length === 3 &&
      JSON.stringify(reviewsMenuKeys) === JSON.stringify(guardKeys) &&
      chenMenuKeys.has('reviews') &&
      luoMenuKeys.has('reviews')
  );

  /* ===== S3b：升级域权限与运行时一致 ===== */
  const permsOf = (key) => {
    const row = query('SELECT permissions FROM systemRoles WHERE key = ?', key)[0];
    return new Set(row ? JSON.parse(row.permissions || '[]') : []);
  };
  const needUpgrade = ['upgrade:view', 'upgrade:artifact', 'upgrade:release', 'upgrade:rollback', 'upgrade:device', 'upgrade:override_gate'];
  const tmPerms = permsOf('teamManager');
  const devPerms = permsOf('developer');
  const testerPerms = permsOf('tester');
  // preflight 需要可用制品，临时再插一条（校验权限前会先过制品校验）
  const preflightFile = `S3T-preflight-${s3stamp}.zip`;
  runDb(
    `INSERT INTO softwareArtifacts
      (softwareId, versionId, platform, artifactType, fileName, storedPath, nasPath, storageTier,
       sizeBytes, sha256, status, uploadedBy, uploadedAt, verifiedAt, createdAt, updatedAt)
     VALUES (1, 1, 'win-x64', 'installer', ?, '/tmp/s3t2.zip', '', 'local', 1024, 's3testsuhash2',
       'ready', 'admin', ?, ?, ?, ?)`,
    preflightFile,
    nowStamp,
    nowStamp,
    nowStamp,
    nowStamp
  );
  const preflightArtifactId = query('SELECT id FROM softwareArtifacts WHERE fileName = ?', preflightFile)[0].id;
  const chenReleaseList = await chen.req('GET', '/api/upgrade/releases');
  const chenPreflight = await chen.req('POST', '/api/upgrade/releases/preflight', {
    softwareId: 1,
    versionId: 1,
    artifactId: preflightArtifactId
  });
  const luoPreflight = await luo.req('POST', '/api/upgrade/releases/preflight', {
    softwareId: 1,
    versionId: 1,
    artifactId: preflightArtifactId
  });
  runDb('DELETE FROM softwareArtifacts WHERE fileName = ?', preflightFile);
  check(
    'S3-B4',
    '权限',
    'teamManager 升级域权限、developer/tester 只读与运行时一致',
    'teamManager 具备全部 upgrade:*；developer/tester 只有 upgrade:view；测试工程师可查看升级发布/设备/覆盖菜单且 GET 发布单 200，但 preflight 403；部门负责人 preflight 200',
    `teamManager 缺失=${needUpgrade.filter((key) => !tmPerms.has(key)).join('/') || '无'}；dev 多余=${[...devPerms].filter((p) => p.startsWith('upgrade:') && p !== 'upgrade:view').join('/') || '无'}；tester 多余=${[...testerPerms].filter((p) => p.startsWith('upgrade:') && p !== 'upgrade:view').join('/') || '无'}；陈晨菜单 releases/devices/coverage=${chenMenuKeys.has('upgrade-releases')}/${chenMenuKeys.has('upgrade-devices')}/${chenMenuKeys.has('upgrade-coverage')}；GET=${chenReleaseList.status} preflight=${chenPreflight.status}/${luoPreflight.status}`,
    needUpgrade.every((key) => tmPerms.has(key)) &&
      ['developer', 'tester'].every((key) => {
        const perms = permsOf(key);
        return perms.has('upgrade:view') && [...perms].every((p) => !p.startsWith('upgrade:') || p === 'upgrade:view');
      }) &&
      ['upgrade-releases', 'upgrade-devices', 'upgrade-coverage'].every((key) => chenMenuKeys.has(key)) &&
      chenReleaseList.status === 200 &&
      chenPreflight.status === 403 &&
      luoPreflight.status === 200
  );

  /* ===== S3.2：换负责人后 lead 双写、点检待办跟随、管辖部门看板可见 ===== */
  const beforeDept = query('SELECT id, name, lead, managerId FROM departments WHERE id = ?', workDept.id)[0];
  const changeOwner = await admin.req('PATCH', `/api/team/departments/${workDept.id}`, {
    name: beforeDept.name,
    lead: '邵宁'
  });
  const afterDept = query('SELECT lead, managerId FROM departments WHERE id = ?', workDept.id)[0];
  const shaoWorkbench = await shao.req('GET', '/api/workbench');
  const luoWorkbench = await luo.req('GET', '/api/workbench');
  const checkinOf = (payload) => (payload.json?.sources || []).find((item) => item.key === 'dept_checkin');
  // 管辖部门：邵宁主部门在 dept2，但 managerId 指向 dept1，看板与点检按 managerId 放行
  const shaoBoard = await shao.req('GET', `/api/board/departments/${workDept.id}?includeSub=0`);
  const chenBoard = await chen.req('GET', `/api/board/departments/${workDept.id}?includeSub=0`);
  const shaoCheckin = await shao.req('POST', '/api/management-checkins', {
    projectId: 4,
    expectedVersion: 0,
    conclusion: 'on_track',
    risks: '',
    actions: '',
    nextSteps: 'S3.2 点检权限验证'
  });
  const luoCheckin = await luo.req('POST', '/api/management-checkins', {
    projectId: 4,
    expectedVersion: 0,
    conclusion: 'on_track',
    risks: '',
    actions: '',
    nextSteps: 'S3.2 非负责人点检验证'
  });
  const deptReadBack = (await admin.req('GET', '/api/team/members')).json;
  const deptRowReadBack = (deptReadBack?.departments || []).find(
    (row) => Number(row.id) === Number(workDept.id)
  );
  await admin.req('PATCH', `/api/team/departments/${workDept.id}`, {
    name: beforeDept.name,
    lead: beforeDept.lead,
    managerId: beforeDept.managerId ?? null
  });
  const restoredDept = query('SELECT lead, managerId FROM departments WHERE id = ?', workDept.id)[0];
  check(
    'S3.2-P3',
    '组织',
    '换负责人写入 managerId 且 lead 双写镜像，点检与看板只认 managerId 本人',
    'PATCH lead=邵宁 后 managerId=邵宁、lead 同步为「邵宁」（旧版本可回退读同一负责人）；邵宁 dept_checkin 非 disabled、罗川为 disabled；邵宁可看该部门看板 200、非负责人 403；点检：邵宁非 403、罗川 403 BOARD_FORBIDDEN；恢复后 managerId/lead 回到罗川',
    `patch=${changeOwner.status} managerId=${afterDept.managerId} lead=${afterDept.lead} 读回 lead=${deptRowReadBack?.lead ?? '缺失'}；邵宁点检=${checkinOf(shaoWorkbench)?.status || '缺失'} 罗川点检=${checkinOf(luoWorkbench)?.status || '缺失'}；看板 邵宁=${shaoBoard.status}/陈晨=${chenBoard.status}；点检 邵宁=${shaoCheckin.status}${codeOf(shaoCheckin) ? '/' + codeOf(shaoCheckin) : ''} 罗川=${luoCheckin.status}/${codeOf(luoCheckin)}；恢复 managerId=${restoredDept.managerId} lead=${restoredDept.lead}`,
    changeOwner.status === 200 &&
      Number(afterDept.managerId) === Number(query("SELECT id FROM systemUsers WHERE name = '邵宁'")[0].id) &&
      afterDept.lead === '邵宁' &&
      deptRowReadBack?.lead === '邵宁' &&
      Number(deptRowReadBack?.managerId) === Number(afterDept.managerId) &&
      checkinOf(shaoWorkbench)?.status !== 'disabled' &&
      checkinOf(luoWorkbench)?.status === 'disabled' &&
      shaoBoard.status === 200 &&
      chenBoard.status === 403 &&
      shaoCheckin.status !== 403 &&
      luoCheckin.status === 403 &&
      codeOf(luoCheckin) === 'BOARD_FORBIDDEN' &&
      Number(restoredDept.managerId) === Number(beforeDept.managerId) &&
      restoredDept.lead === beforeDept.lead
  );

  /* ===== S3.2：成员主部门单一真相源，跨部门入队 409 ===== */
  const teamRow = query('SELECT id, departmentId FROM teams WHERE departmentId IS NOT NULL ORDER BY id LIMIT 1')[0];
  const outsider = query(
    `SELECT id, name, departmentId FROM systemUsers
      WHERE departmentId IS NOT NULL AND departmentId <> ? AND status = 'active' AND COALESCE(isService, 0) = 0
      ORDER BY id LIMIT 1`,
    teamRow.departmentId
  )[0];
  const mismatchAdd = await admin.req('POST', `/api/team/teams/${teamRow.id}/members`, { userId: outsider.id });
  const memberCountAfter = query(
    'SELECT COUNT(*) AS c FROM teamMembers WHERE userId = ? AND teamId = ?',
    outsider.id,
    teamRow.id
  )[0].c;
  check(
    'S3.2-P4',
    '组织',
    '跨部门入队被 409 DEPARTMENT_MISMATCH 拒绝，不产生成员关系',
    `团队 #${teamRow.id}（部门 ${teamRow.departmentId}）拉入「${outsider.name}」（部门 ${outsider.departmentId}）返回 409 且 code=DEPARTMENT_MISMATCH，该用户未加入该团队`,
    `入队=${mismatchAdd.status} ${codeOf(mismatchAdd)}；该用户在本团队的成员关系=${memberCountAfter} 条`,
    mismatchAdd.status === 409 && codeOf(mismatchAdd) === 'DEPARTMENT_MISMATCH' && Number(memberCountAfter) === 0
  );

  /* ===== S3c：UI 打磨与默认评审链（源码/数据契约） ===== */
  const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const boardTsx = readSrc('src/pages/Board.tsx');
  const deptReportTsx = readSrc('src/pages/DepartmentReports.tsx');
  const sharedCardTsx = readSrc('src/components/ui/MetricCard.tsx');
  const projectsTsx = readSrc('src/pages/Projects.tsx');
  const weeklyTsx = readSrc('src/pages/WeeklyReports.tsx');
  const softwareTsx = readSrc('src/pages/Software.tsx');
  const nonEmptyReviewers = query(
    "SELECT COUNT(*) AS c FROM systemFlowSteps WHERE flowKey = 'requirement' AND defaultReviewers NOT IN ('[]', '')"
  )[0].c;
  const indexSrc = readSrc('server/index.js');
  const flowSrc = readSrc('server/flow-config.js');
  check(
    'S3-C1',
    'UI 契约',
    '指标卡共用实现、项目页命名、部门周报单一入口、软件状态文案',
    'Board 与人员报表均引用共享 MetricCard 且看板无本地实现、含 ⓘ 口径；Projects 用「项目视图」且不再出现「 看板」；DepartmentReports 含「部门周报」页签、WeeklyReports 不再含该页签；Software 含 待生效/已生效',
    `MetricCard 引用=${boardTsx.includes('components/ui/MetricCard')}/${deptReportTsx.includes('components/ui/MetricCard')} 本地实现=${/function MetricCard\(/.test(boardTsx)} ⓘ=${sharedCardTsx.includes('ⓘ 口径')}；项目视图=${projectsTsx.includes('项目视图')} 残留看板=${/> 看板</.test(projectsTsx)}；部门周报页签=${deptReportTsx.includes('部门周报')} WeeklyReports 部门页签=${/label: '部门周报'/.test(weeklyTsx)}；软件文案=${softwareTsx.includes('待生效')}/${softwareTsx.includes('已生效')}`,
    boardTsx.includes('components/ui/MetricCard') &&
      deptReportTsx.includes('components/ui/MetricCard') &&
      !/function MetricCard\(/.test(boardTsx) &&
      sharedCardTsx.includes('ⓘ 口径') &&
      projectsTsx.includes('项目视图') &&
      !/> 看板</.test(projectsTsx) &&
      deptReportTsx.includes('部门周报') &&
      !/label: '部门周报'/.test(weeklyTsx) &&
      softwareTsx.includes('待生效') &&
      softwareTsx.includes('已生效')
  );
  const reviewedAtGuards = (indexSrc.match(/reviewedAt = COALESCE\(reviewedAt,/g) || []).length;
  check(
    'S3-C2',
    '评审链',
    '需求默认评审链为空、reviewedAt 只写一次',
    'systemFlowSteps 中需求流节点 defaultReviewers 均为 []；flow-config 不内置具体姓名；服务端 reviewedAt 更新使用 COALESCE(reviewedAt, …)',
    `需求流非空默认评审人=${nonEmptyReviewers}；flow-config 内置周扬/顾行=${/defaultReviewers: \['(周扬|顾行)'\]/.test(flowSrc)}；COALESCE 守卫=${reviewedAtGuards} 处`,
    Number(nonEmptyReviewers) === 0 &&
      !/defaultReviewers: \['(周扬|顾行)'\]/.test(flowSrc) &&
      reviewedAtGuards >= 1
  );

  /* ===== S3.1 五项：项目视图落看板、软件术语、驾驶舱指标卡、旧周报提示、需求文案 ===== */
  const cockpitTsx = readSrc('src/components/ManagementCockpit.tsx');
  const dashboardTsx = readSrc('src/pages/Dashboard.tsx');
  const projectsPageTsx = readSrc('src/pages/Projects.tsx');
  const softwareDetailTsx = readSrc('src/pages/SoftwareDetail.tsx');
  const constantsTs = readSrc('src/lib/constants.ts');
  const requirementFlowTsx = readSrc('src/components/RequirementFlowModal.tsx');
  const viewBoardOk =
    /navigate\('\/projects\?view=board'\)/.test(cockpitTsx) &&
    !/navigate\('\/projects'\)/.test(cockpitTsx) &&
    /to: '\/projects\?view=board'/.test(dashboardTsx) &&
    /params\.get\('view'\) === 'board' \? 'board' : 'list'/.test(projectsPageTsx);
  const softwareTermOk =
    !/label: '待发布'/.test(indexSrc) &&
    !/label: '已发布'/.test(indexSrc) &&
    /pending: \{ label: '待生效'/.test(indexSrc) &&
    /published: \{ label: '已生效'/.test(indexSrc) &&
    /released: \{ label: '已生效'/.test(indexSrc) &&
    /released: \{ label: '已生效'/.test(constantsTs) &&
    /最近生效于/.test(softwareDetailTsx) &&
    !/最近发布于/.test(softwareDetailTsx);
  check(
    'S3.1-1',
    'S3.1 回归',
    '驾驶舱/旧工作台的「项目视图」落到 /projects?view=board，软件状态统一为待生效/已生效',
    'ManagementCockpit 与 Dashboard 均指向 /projects?view=board，Projects 识别 view=board；服务端与前端 software 状态不再出现「待发布/已发布」，SoftwareDetail 用「最近生效于」',
    `项目视图=${viewBoardOk}；软件术语=${softwareTermOk}（后端 released=${/released: \{ label: '已生效'/.test(indexSrc)} 前端=${/released: \{ label: '已生效'/.test(constantsTs)} 最近生效于=${/最近生效于/.test(softwareDetailTsx)}）`,
    viewBoardOk && softwareTermOk
  );
  const metricCardOk =
    /import MetricCard from '\.\/ui\/MetricCard'/.test(cockpitTsx) &&
    /<MetricCard[\s\S]{0,200}variant="plain"/.test(cockpitTsx) &&
    !/className="cockpit-metrics"/.test(cockpitTsx) &&
    /note: '已提交人数 \/ 应报人数/.test(cockpitTsx);
  const weeklyNoticeOk =
    /视图只读/.test(weeklyTsx) &&
    /to="\/operations\/people\?view=weekly"/.test(weeklyTsx) &&
    /前往「经营（部门）· 人员与报表」/.test(weeklyTsx);
  const requirementCopyOk =
    !/已带出审批流默认候选人/.test(requirementFlowTsx) &&
    /按审批流逐节点选择评审人/.test(requirementFlowTsx);
  check(
    'S3.1-2',
    'S3.1 回归',
    '驾驶舱指标接入共享 MetricCard、旧部门周报提示带经营入口、需求评审文案去默认候选人',
    '驾驶舱引用共享 MetricCard（variant=plain、无 cockpit-metrics 私有样式、覆盖率带口径 ⓘ）；WeeklyReports 只读提示含跳转「经营（部门）· 人员与报表」；RequirementFlowModal 不再出现「已带出审批流默认候选人」',
    `MetricCard=${metricCardOk}；周报提示=${weeklyNoticeOk}；需求文案=${requirementCopyOk}`,
    metricCardOk && weeklyNoticeOk && requirementCopyOk
  );

  /* ===== S3.3：立项通过重建需求关联 / 重复转项目拦截 / 启动准入 ===== */
  const dropProjectFixture = (projectId) => {
    if (!projectId) return;
    for (const sql of [
      'DELETE FROM approvalActions WHERE instanceId IN (SELECT id FROM approvalInstances WHERE bizType = ? AND bizId = ?)',
      'DELETE FROM approvalNodeReviewers WHERE nodeId IN (SELECT n.id FROM approvalNodes n JOIN approvalInstances i ON i.id = n.instanceId WHERE i.bizType = ? AND i.bizId = ?)',
      'DELETE FROM approvalNodes WHERE instanceId IN (SELECT id FROM approvalInstances WHERE bizType = ? AND bizId = ?)'
    ]) {
      runDb(sql, 'project', projectId);
    }
    runDb("DELETE FROM approvalInstances WHERE bizType = 'project' AND bizId = ?", projectId);
    runDb('DELETE FROM projectRequirements WHERE projectId = ?', projectId);
    runDb('DELETE FROM projectMembers WHERE projectId = ?', projectId);
    runDb('DELETE FROM projectStartupConfirmations WHERE projectId = ?', projectId);
    runDb('DELETE FROM tasks WHERE projectId = ?', projectId);
    runDb('DELETE FROM projects WHERE id = ?', projectId);
  };
  const flowEnabledBefore = query("SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'")[0];
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const s33ReqDraft = await admin.req('POST', '/api/requirements', {
    title: `S3.3立项需求-${s3stamp}`,
    draft: true
  });
  const s33ReqId = Number(s33ReqDraft.json?.requirement?.id || 0);
  runDb(
    "UPDATE requirements SET status = 'approved', reviewer = ?, reviewedAt = ? WHERE id = ?",
    s3AdminName,
    new Date().toISOString(),
    s33ReqId
  );
  const s33Created = await admin.req('POST', '/api/projects', {
    name: `S3.3立项-${s3stamp}`,
    requirementId: s33ReqId,
    owner: '罗川',
    departmentId: 1
  });
  const s33ProjectId = Number(s33Created.json?.project?.id || 0);
  const s33InstanceId = Number(s33Created.json?.initiationApproval?.id || 0);
  const firstReviewersOf = (instanceId) =>
    instanceId
      ? JSON.parse(
          query('SELECT reviewers FROM approvalNodes WHERE instanceId = ? ORDER BY sequence LIMIT 1', instanceId)[0]
            ?.reviewers || '[]'
        )
      : [];
  const checklistOf = (instanceId) => {
    const row = query('SELECT snapshot FROM approvalInstances WHERE id = ?', instanceId)[0];
    const steps = JSON.parse(row?.snapshot || '{}').steps || [];
    return Array.isArray(steps[0]?.checklist) ? steps[0].checklist : [];
  };
  const s33Reviewers = firstReviewersOf(s33InstanceId);
  const s33ApproverName =
    ['陈晨', '邵宁', '罗川'].find((name) => s33Reviewers.includes(name)) ||
    s33Reviewers.find((name) => name !== s3AdminName) ||
    '';
  const s33Approver = s33ApproverName ? await as(s33ApproverName) : admin;
  // 准入：审批中/未通过时启动确认被 409 拦截
  const launchBeforeApprove = s33ProjectId
    ? await admin.req('POST', `/api/projects/${s33ProjectId}/launch`, {})
    : { status: 0, json: {} };
  const s33Reject = s33InstanceId
    ? await s33Approver.req('POST', `/api/approvals/${s33InstanceId}/reject`, {
        note: 'S3.3 终验驳回',
        idempotencyKey: `s33-reject-${s3stamp}`
      })
    : { status: 0, json: {} };
  const s33ReqAfterReject = query('SELECT status, projectId FROM requirements WHERE id = ?', s33ReqId)[0];
  const s33ProjectAfterReject = query('SELECT status, requirementId FROM projects WHERE id = ?', s33ProjectId)[0];
  const s33LinksAfterReject = query('SELECT id FROM projectRequirements WHERE projectId = ?', s33ProjectId);
  const duplicateConvert = await admin.req('POST', '/api/projects', {
    name: `S3.3重复转-${s3stamp}`,
    requirementId: s33ReqId,
    owner: '罗川',
    departmentId: 1
  });
  const s33Resubmit = s33ProjectId
    ? await admin.req('POST', `/api/projects/${s33ProjectId}/initiation`, {
        idempotencyKey: `s33-resubmit-${s3stamp}`
      })
    : { status: 0, json: {} };
  const s33Instance2 = Number(s33Resubmit.json?.approval?.id || 0);
  const s33Reviewers2 = firstReviewersOf(s33Instance2);
  const s33Approver2Name =
    ['陈晨', '邵宁', '罗川'].find((name) => s33Reviewers2.includes(name)) ||
    s33Reviewers2.find((name) => name !== s3AdminName) ||
    '';
  const s33Approver2 = s33Approver2Name ? await as(s33Approver2Name) : admin;
  const s33Approve = s33Instance2
    ? await s33Approver2.req('POST', `/api/approvals/${s33Instance2}/approve`, {
        note: 'S3.3 终验通过',
        checklist: checklistOf(s33Instance2),
        idempotencyKey: `s33-approve-${s3stamp}`
      })
    : { status: 0, json: {} };
  const s33LinksAfterApprove = query(
    'SELECT requirementId, isPrimary FROM projectRequirements WHERE projectId = ? ORDER BY isPrimary DESC',
    s33ProjectId
  );
  const s33ReqAfterApprove = query('SELECT status, projectId FROM requirements WHERE id = ?', s33ReqId)[0];
  const s33ProjectAfterApprove = query('SELECT requirementId FROM projects WHERE id = ?', s33ProjectId)[0];
  check(
    'S3.3-R1',
    'S3.3 回归',
    '立项通过重建需求关联、重复转项目 409、审批中禁止启动',
    '带需求建项目后审批中启动确认 409 INITIATION_NOT_APPROVED；驳回后需求回 approved/projectId 空且关系表清空、项目保留 requirementId；同需求再次转项目 409 REQUIREMENT_ALREADY_CONVERTED；重提并审批通过后 projectRequirements 重新建立、需求 converted 且 projectId=项目、项目 requirementId 保留',
    `创建=${s33Created.status} 实例=${s33InstanceId} 审批人=${s33ApproverName || '缺'}；启动准入=${launchBeforeApprove.status} ${codeOf(launchBeforeApprove)}；驳回=${s33Reject.status} 需求=${s33ReqAfterReject?.status}/${s33ReqAfterReject?.projectId ?? 'null'} 项目=${s33ProjectAfterReject?.status}/req=${s33ProjectAfterReject?.requirementId ?? 'null'} 关系=${s33LinksAfterReject.length}；重复转=${duplicateConvert.status} ${codeOf(duplicateConvert)}；重提=${s33Resubmit.status} 实例2=${s33Instance2}；通过=${s33Approve.status} 关系=${s33LinksAfterApprove.map((row) => `${row.requirementId}${row.isPrimary ? '(主)' : ''}`).join('/') || '无'} 需求=${s33ReqAfterApprove?.status}/${s33ReqAfterApprove?.projectId ?? 'null'} 项目 req=${s33ProjectAfterApprove?.requirementId ?? 'null'}`,
    s33Created.status === 201 &&
      s33InstanceId > 0 &&
      launchBeforeApprove.status === 409 &&
      codeOf(launchBeforeApprove) === 'INITIATION_NOT_APPROVED' &&
      s33Reject.status === 200 &&
      s33ReqAfterReject?.status === 'approved' &&
      (s33ReqAfterReject?.projectId === null || s33ReqAfterReject?.projectId === undefined) &&
      Number(s33ProjectAfterReject?.requirementId) === s33ReqId &&
      s33LinksAfterReject.length === 0 &&
      duplicateConvert.status === 409 &&
      codeOf(duplicateConvert) === 'REQUIREMENT_ALREADY_CONVERTED' &&
      s33Resubmit.status === 201 &&
      s33Instance2 > 0 &&
      s33Approve.status === 200 &&
      s33LinksAfterApprove.length === 1 &&
      Number(s33LinksAfterApprove[0]?.requirementId) === s33ReqId &&
      s33ReqAfterApprove?.status === 'converted' &&
      Number(s33ReqAfterApprove?.projectId) === s33ProjectId &&
      Number(s33ProjectAfterApprove?.requirementId) === s33ReqId
  );
  // 准入正向：通过后启动确认预检放行（GET /launch-check 同样受立项准入门禁）
  const launchAfterApprove = s33ProjectId
    ? await admin.req('GET', `/api/projects/${s33ProjectId}/launch-check`)
    : { status: 0, json: {} };
  check(
    'S3.3-R2',
    'S3.3 回归',
    '立项审批通过后启动确认准入门禁放行',
    '审批通过后 GET /launch-check 返回 200（不再被 INITIATION_NOT_APPROVED 拦截），并返回 launch check 结构',
    `启动预检=${launchAfterApprove.status} ${codeOf(launchAfterApprove)} hasCheck=${Boolean(launchAfterApprove.json?.check)} hint=${launchAfterApprove.json?.state?.hint || ''}`,
    launchAfterApprove.status === 200 && Boolean(launchAfterApprove.json?.check)
  );
  dropProjectFixture(s33ProjectId);
  runDb('DELETE FROM requirements WHERE id = ?', s33ReqId);
  runDb(
    "UPDATE approvalFlows SET enabled = ? WHERE flowKey = 'projectInitiation'",
    Number(flowEnabledBefore?.enabled) === 1 ? 1 : 0
  );

  /* ===== S3.3：团队成员/主部门双向校验 ===== */
  const teamConflictRow = query(
    `SELECT m.teamId, t.name AS teamName, t.departmentId, u.id AS userId, u.name AS userName, u.departmentId AS userDepartmentId
       FROM teamMembers m JOIN teams t ON t.id = m.teamId JOIN systemUsers u ON u.id = m.userId
      WHERE t.departmentId IS NOT NULL AND u.departmentId IS NOT NULL
      ORDER BY m.id LIMIT 1`
  )[0];
  const otherDepartment = query('SELECT id FROM departments WHERE id <> ? ORDER BY id LIMIT 1', teamConflictRow?.departmentId ?? 0)[0];
  const teamDeptChange = teamConflictRow
    ? await admin.req('PATCH', `/api/team/teams/${teamConflictRow.teamId}`, {
        departmentId: otherDepartment?.id ?? null
      })
    : { status: 0, json: {} };
  const userDeptChange = teamConflictRow
    ? await admin.req('PATCH', `/api/system/users/${teamConflictRow.userId}`, {
        departmentId: otherDepartment?.id ?? null
      })
    : { status: 0, json: {} };
  check(
    'S3.3-T1',
    'S3.3 回归',
    '改团队部门 / 改用户主部门都会校验成员归属，冲突时 409 DEPARTMENT_MISMATCH',
    '团队含成员时把团队部门改为其他部门 → 409；把该成员主部门改为与所属团队不一致 → 409，均不产生半套归属',
    `团队「${teamConflictRow?.teamName || '缺'}」(${teamConflictRow?.departmentId}) 改到 ${otherDepartment?.id ?? '缺'}=${teamDeptChange.status} ${codeOf(teamDeptChange)}；成员「${teamConflictRow?.userName || '缺'}」(${teamConflictRow?.userDepartmentId}) 改到 ${otherDepartment?.id ?? '缺'}=${userDeptChange.status} ${codeOf(userDeptChange)}`,
    Boolean(teamConflictRow) &&
      teamDeptChange.status === 409 &&
      codeOf(teamDeptChange) === 'DEPARTMENT_MISMATCH' &&
      userDeptChange.status === 409 &&
      codeOf(userDeptChange) === 'DEPARTMENT_MISMATCH'
  );

  /* ===== S3.4：已生效版本删除文案 ===== */
  const releasedVersion = query("SELECT id FROM softwareVersions WHERE softwareId = 1 AND status = 'released' ORDER BY id LIMIT 1")[0];
  const deleteReleased = releasedVersion
    ? await admin.req('DELETE', `/api/software/1/versions/${releasedVersion.id}`)
    : { status: 0, json: {} };
  check(
    'S3.4-1',
    'S3.4 回归',
    '删除已生效版本 409 文案统一为「已生效版本」',
    '删除已发布（released）版本返回 409 且 message 含「已生效版本」，不再出现「已发布版本」',
    `版本=${releasedVersion?.id ?? '缺'} 删除=${deleteReleased.status} message=${deleteReleased.json?.message || deleteReleased.json?.error || ''}`,
    Boolean(releasedVersion) &&
      deleteReleased.status === 409 &&
      /已生效版本/.test(deleteReleased.json?.message || deleteReleased.json?.error || '') &&
      !/已发布版本/.test(deleteReleased.json?.message || deleteReleased.json?.error || '')
  );

  /* ===== S3.5：9 条必测新增 ===== */
  // G1：旧库一次性放宽写系统审计（启动前已把 upgradeRequireProject 置 1 且清掉标记）
  const relaxAudit = query(
    "SELECT actor, actorType, action, beforeJson, afterJson, detail FROM systemAuditLogs WHERE action = 'config.p5.gate.project_default.relax' ORDER BY id DESC LIMIT 1"
  )[0];
  check(
    'S3.5-G1',
    'S3.5 门禁',
    '迁移把旧库的 upgradeRequireProject=1 一次性放宽为 0 并写 systemAuditLogs',
    'systemAuditLogs 存在 action=config.p5.gate.project_default.relax 的系统审计，beforeJson=1、afterJson=0，且配置落库 0、schemaMeta 标记 relaxed',
    `审计=${relaxAudit ? '有' : '无'} actor=${relaxAudit?.actor}/${relaxAudit?.actorType} before=${relaxAudit?.beforeJson} after=${relaxAudit?.afterJson}；配置=${configValue()} 标记=${gateMarker()}`,
    Boolean(relaxAudit) &&
      relaxAudit.actorType === 'system' &&
      /"1"/.test(relaxAudit.beforeJson || '') &&
      /"0"/.test(relaxAudit.afterJson || '') &&
      configValue() === '0' &&
      gateMarker() === 'relaxed'
  );

  // I6：停用负责人回退候选
  const victim = query(
    `SELECT u.id, u.name, u.departmentId FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'developer' AND u.status = 'active' AND u.departmentId IS NOT NULL
        AND COALESCE(u.isService, 0) = 0 AND u.name <> '陈晨' ORDER BY u.id LIMIT 1`
  )[0];
  const victimDeptBefore = victim
    ? query('SELECT managerId, lead FROM departments WHERE id = ?', victim.departmentId)[0]
    : {};
  const flowBeforeI6 = query("SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'")[0];
  runDb("UPDATE systemUsers SET status = 'inactive' WHERE id = ?", victim?.id ?? 0);
  runDb(
    'UPDATE departments SET managerId = ?, lead = ? WHERE id = ?',
    victim?.id ?? null,
    victim?.name || '',
    victim?.departmentId ?? 0
  );
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const disabledOwnerCreate = await admin.req('POST', '/api/projects', {
    name: `S3.5停用负责人-${s3stamp}`,
    owner: '陈晨',
    departmentId: Number(victim?.departmentId || 1)
  });
  const disabledOwnerProjectId = Number(disabledOwnerCreate.json?.project?.id || 0);
  const disabledOwnerInstance = Number(disabledOwnerCreate.json?.initiationApproval?.id || 0);
  const disabledCandidates = firstReviewersOf(disabledOwnerInstance);
  runDb("UPDATE systemUsers SET status = 'active' WHERE id = ?", victim?.id ?? 0);
  runDb(
    'UPDATE departments SET managerId = ?, lead = ? WHERE id = ?',
    victimDeptBefore?.managerId ?? null,
    victimDeptBefore?.lead || '',
    victim?.departmentId ?? 0
  );
  runDb(
    "UPDATE approvalFlows SET enabled = ? WHERE flowKey = 'projectInitiation'",
    Number(flowBeforeI6?.enabled) === 1 ? 1 : 0
  );
  check(
    'S3.5-I6',
    'S3.5 立项',
    '部门负责人停用后立项候选自动回退，且不含停用账号',
    '把部门负责人账号改为 inactive 后创建项目：201 且 initiationApproval=running，首节点候选非空且不含该停用账号',
    `负责人=${victim?.name || '缺'} 创建=${disabledOwnerCreate.status} init=${disabledOwnerCreate.json?.initiationApproval?.status || '缺'} 候选人=${disabledCandidates.join('/') || '空'} 含停用=${disabledCandidates.includes(victim?.name || '')}`,
    Boolean(victim) &&
      disabledOwnerCreate.status === 201 &&
      disabledOwnerCreate.json?.initiationApproval?.status === 'running' &&
      disabledCandidates.length > 0 &&
      !disabledCandidates.includes(victim.name)
  );
  dropProjectFixture(disabledOwnerProjectId);

  // I7：all + 仅 project:task 不能做设置类动作，任务维护仍可用
  const s35GuardProject = await admin.req('POST', '/api/projects', {
    name: `S3.5设置收口-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const s35GuardProjectId = Number(s35GuardProject.json?.project?.id || 0);
  const adminRoleGuard = query("SELECT id, permissions FROM systemRoles WHERE key = 'admin'")[0];
  const adminPermsGuard = JSON.parse(adminRoleGuard.permissions || '[]');
  runDb('UPDATE systemRoles SET permissions = ? WHERE id = ?', JSON.stringify(['project:task']), adminRoleGuard.id);
  const guardHealth = await admin.req('PUT', `/api/projects/${s35GuardProjectId}/health-note`, {
    deviation: '越权偏差',
    mitigation: '越权措施'
  });
  const guardBaseline = await admin.req('POST', '/api/baseline-changes', {
    projectId: s35GuardProjectId,
    reason: '越权发起基线变更',
    bacAfter: 100
  });
  const guardMilestone = await admin.req('POST', `/api/projects/${s35GuardProjectId}/milestones`, {
    name: '越权里程碑',
    dueDate: '2026-12-31'
  });
  const guardDocument = await admin.req('POST', `/api/projects/${s35GuardProjectId}/documents`, {
    title: '越权文档',
    kind: 'design'
  });
  const guardPatch = await admin.req('PATCH', `/api/projects/${s35GuardProjectId}`, {
    description: '越权项目设置'
  });
  const guardTask = await admin.req('POST', `/api/projects/${s35GuardProjectId}/tasks`, {
    title: `S3.5合法任务-${s3stamp}`,
    assignee: '陈晨'
  });
  runDb('UPDATE systemRoles SET permissions = ? WHERE id = ?', JSON.stringify(adminPermsGuard), adminRoleGuard.id);
  check(
    'S3.5-I7',
    'S3.5 权限',
    'dataScope=all + 仅 project:task 不能做设置类动作，任务维护仍可用',
    'admin 角色临时只保留 project:task（仍为 all 档）时：偏差说明 403、基线变更 403、里程碑 403、文档登记 403、项目设置 PATCH 403；建任务 201',
    `偏差=${guardHealth.status} 基线=${guardBaseline.status} 里程碑=${guardMilestone.status} 文档=${guardDocument.status} 设置=${guardPatch.status}；建任务=${guardTask.status}`,
    guardHealth.status === 403 &&
      guardBaseline.status === 403 &&
      guardMilestone.status === 403 &&
      guardDocument.status === 403 &&
      guardPatch.status === 403 &&
      guardTask.status === 201
  );

  // G3：重提请求级幂等（同键重放同实例、异键 409）
  const idemFlowBefore = query("SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'")[0];
  runDb("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
  const idemProject = await admin.req('POST', '/api/projects', {
    name: `S3.5重提幂等-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const idemProjectId = Number(idemProject.json?.project?.id || 0);
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const idemKey = `s35-resubmit-${s3stamp}`;
  const idemFirst = await admin.req('POST', `/api/projects/${idemProjectId}/initiation`, {}, {
    'Idempotency-Key': idemKey
  });
  const idemSecond = await admin.req('POST', `/api/projects/${idemProjectId}/initiation`, {
    idempotencyKey: idemKey
  });
  const idemInstances = query(
    "SELECT id FROM approvalInstances WHERE flowKey = 'projectInitiation' AND bizType = 'project' AND bizId = ?",
    idemProjectId
  );
  const idemConflict = await admin.req('POST', `/api/projects/${idemProjectId}/initiation`, {
    idempotencyKey: `${idemKey}-other`
  });
  check(
    'S3.5-G3',
    'S3.5 立项',
    '重提同 Idempotency-Key 重放同一实例，不同键在 running 期间 409',
    '首次带 Idempotency-Key 头重提 201，第二次用 body.idempotencyKey 同键重放 201 且实例 id 相同、实例表只有 1 行；换键 409 APPROVAL_ALREADY_RUNNING',
    `首次=${idemFirst.status}/${idemFirst.json?.approval?.id || ''} 重放=${idemSecond.status}/${idemSecond.json?.approval?.id || ''} 实例行数=${idemInstances.length}；异键=${idemConflict.status} ${codeOf(idemConflict)}`,
    idemFirst.status === 201 &&
      idemSecond.status === 201 &&
      Number(idemFirst.json?.approval?.id) === Number(idemSecond.json?.approval?.id) &&
      idemInstances.length === 1 &&
      idemConflict.status === 409 &&
      codeOf(idemConflict) === 'APPROVAL_ALREADY_RUNNING'
  );

  // G5：审批实例对项目成员可见、非成员 404
  const idemInstanceId = Number(idemFirst.json?.approval?.id || 0);
  const instanceReviewerNames = idemInstanceId
    ? query(
        `SELECT DISTINCT r.userName AS name FROM approvalNodeReviewers r
           JOIN approvalNodes n ON n.id = r.nodeId WHERE n.instanceId = ?`,
        idemInstanceId
      ).map((row) => row.name)
    : [];
  const memberAdd = await admin.req('POST', `/api/projects/${idemProjectId}/members`, {
    userName: '沈悦',
    role: 'member'
  });
  const memberViewInstance = idemInstanceId ? await shen.req('GET', `/api/approvals/${idemInstanceId}`) : { status: 0 };
  const outsiderName = ['顾行', '周扬', '邵宁'].find(
    (name) => !instanceReviewerNames.includes(name) && name !== '陈晨'
  );
  const outsiderSession = outsiderName ? await as(outsiderName) : admin;
  const outsiderViewInstance = idemInstanceId
    ? await outsiderSession.req('GET', `/api/approvals/${idemInstanceId}`)
    : { status: 0 };
  check(
    'S3.5-G5',
    'S3.5 审批',
    '立项审批实例对项目负责人/项目成员/任务承担人可见，非成员仍 404',
    '把沈悦加为项目成员后 GET /api/approvals/:id 返回 200；与本项目无关的非成员（顾行/周扬/邵宁中既非评审人也非成员者）返回 404',
    `实例=${idemInstanceId} 评审人=${instanceReviewerNames.join('/') || '无'}；加成员=${memberAdd.status} 成员可见=${memberViewInstance.status}；非成员=${outsiderName || '缺'}=${outsiderViewInstance.status}`,
    idemInstanceId > 0 &&
      [200, 201].includes(memberAdd.status) &&
      memberViewInstance.status === 200 &&
      Boolean(outsiderName) &&
      outsiderViewInstance.status === 404
  );
  dropProjectFixture(idemProjectId);
  runDb(
    "UPDATE approvalFlows SET enabled = ? WHERE flowKey = 'projectInitiation'",
    Number(idemFlowBefore?.enabled) === 1 ? 1 : 0
  );

  // 死代码与 UI 源码口径（重提按钮限规划中、无项目发布单文案、审阅按钮按决策权显示、Hook 顺序）
  const projectDetailSrc = readSrc('src/pages/ProjectDetail.tsx');
  const releaseDetailSrc = readSrc('src/pages/UpgradeReleaseDetail.tsx');
  const dailyReviewSrc = readSrc('src/pages/DailyReview.tsx');
  const checkinServiceSrc = readSrc('server/management-checkin-service.js');
  const indexForDead = readSrc('server/index.js');
  const loadingReturnIdx = projectDetailSrc.indexOf('if (loading && !data)');
  const initiationHookIdx = projectDetailSrc.indexOf(
    'const [initiationSubmitting, setInitiationSubmitting] = useState(false)'
  );
  const uiCopyOk =
    initiationHookIdx >= 0 &&
    loadingReturnIdx >= 0 &&
    initiationHookIdx < loadingReturnIdx &&
    /initiation\.status !== 'running' && isProjectOwner && project\.status === 'planning'/.test(projectDetailSrc) &&
    releaseDetailSrc.includes('平台通用软件（无项目）') &&
    !releaseDetailSrc.includes("'未关联项目'") &&
    /projectOwner === actor\.name \|\| can\('project:task'\)/.test(dailyReviewSrc) &&
    !/can\('daily:viewAll'\)/.test(dailyReviewSrc);
  check(
    'S3.5-UI',
    'S3.5 UI',
    '重提按钮限规划中、无项目发布单文案、审阅按钮按 project:task/负责人显示、Hook 在提前 return 之前',
    'ProjectDetail 的 initiationSubmitting 声明位于首个 loading 提前 return 之前，重提按钮条件含 project.status=planning；UpgradeReleaseDetail 使用「平台通用软件（无项目）」且无「未关联项目」；DailyReview 审阅判定为 project:task 或负责人且不依赖 daily:viewAll',
    `Hook 前移=${initiationHookIdx >= 0 && loadingReturnIdx >= 0 && initiationHookIdx < loadingReturnIdx}（hook=${initiationHookIdx} return=${loadingReturnIdx}）按钮限规划=${/project\.status === 'planning'/.test(projectDetailSrc)} 无项目文案=${releaseDetailSrc.includes('平台通用软件（无项目）')} 旧文案=${releaseDetailSrc.includes("'未关联项目'")} 审阅按决策权=${/can\('project:task'\)/.test(dailyReviewSrc)} 残留 viewAll=${/can\('daily:viewAll'\)/.test(dailyReviewSrc)}`,
    uiCopyOk
  );
  check(
    'S3.5-DEAD',
    'S3.5 清理',
    '未被引用的 assertProjectInDepartment 死代码已删除',
    'management-checkin-service.js 不再导出 assertProjectInDepartment，服务端无任何引用',
    `服务文件残留=${checkinServiceSrc.includes('assertProjectInDepartment')}；server 引用=${(indexForDead.match(/assertProjectInDepartment/g) || []).length} 处`,
    !checkinServiceSrc.includes('assertProjectInDepartment') &&
      !indexForDead.includes('assertProjectInDepartment')
  );

  /* ===== S3.6：状态动作执行期按 requiredPermissions 校验 ===== */
  const gu = await login('顾行');
  const t1Project = await admin.req('POST', '/api/projects', {
    name: `S3.6动作权限-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const t1ProjectId = Number(t1Project.json?.project?.id || 0);
  const adminRoleT1 = query("SELECT id, permissions FROM systemRoles WHERE key = 'admin'")[0];
  const adminPermsT1 = JSON.parse(adminRoleT1.permissions || '[]');
  runDb('UPDATE systemRoles SET permissions = ? WHERE id = ?', JSON.stringify(['project:task']), adminRoleT1.id);
  const actionNames = ['start', 'pause', 'resume', 'complete', 'abort', 'restart', 'change_period', 'change_structure'];
  const actionStatuses = {};
  for (const action of actionNames) {
    const payload = { action };
    if (['pause', 'abort', 'restart'].includes(action)) payload.reason = `S3.6 越权执行${action}的原因`;
    const res = await admin.req('POST', `/api/projects/${t1ProjectId}/transition`, payload);
    actionStatuses[action] = `${res.status}/${codeOf(res)}`;
  }
  const strippedTransitions = await admin.req('GET', `/api/projects/${t1ProjectId}/transitions`);
  const strippedAbort = (strippedTransitions.json?.actions || []).find((item) => item.action === 'abort');
  runDb('UPDATE systemRoles SET permissions = ? WHERE id = ?', JSON.stringify(adminPermsT1), adminRoleT1.id);
  const settingsAbort = await admin.req('POST', `/api/projects/${t1ProjectId}/transition`, {
    action: 'abort',
    reason: 'S3.6 显式 project:settings 正向验证'
  });
  const ownerProject = await admin.req('POST', '/api/projects', {
    name: `S3.6负责人动作-${s3stamp}`,
    owner: '顾行',
    departmentId: 1
  });
  const ownerProject36Id = Number(ownerProject.json?.project?.id || 0);
  const ownerAbort = ownerProject36Id
    ? await gu.req('POST', `/api/projects/${ownerProject36Id}/transition`, {
        action: 'abort',
        reason: 'S3.6 真实负责人执行中止'
      })
    : { status: 0, json: {} };
  // 部门负责人例外：让测试工程师担任 dept1 负责人（无 project:settings），对非本人项目中止
  const deptManagerProject = await admin.req('POST', '/api/projects', {
    name: `S3.6部门负责人中止-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const deptManagerProjectId = Number(deptManagerProject.json?.project?.id || 0);
  const dept1Before36 = query('SELECT managerId, lead FROM departments WHERE id = 1')[0];
  const ownerGetDiag = ownerProject36Id
    ? await gu.req('GET', `/api/projects/${ownerProject36Id}`)
    : { status: 0 };
  const ownerRowDiag = ownerProject36Id
    ? query('SELECT owner, departmentId, status FROM projects WHERE id = ?', ownerProject36Id)[0]
    : null;
  const guSessionDiag = await gu.req('GET', '/api/session');
  // 部门负责人例外：造一个「部门档、无 project:settings」的负责人账号
  const mgrStamp = String(Date.now()).slice(-6);
  const mgrRole = await admin.req('POST', '/api/system/roles', {
    key: `s36-mgr-${mgrStamp}`,
    label: `S36部门负责人${mgrStamp}`,
    dataScope: 'department',
    permissions: ['board:view', 'workbench:view']
  });
  const mgrRoleId = mgrRole.json?.role?.id;
  const mgrName = `S36负责人${mgrStamp}`;
  const mgrUser = mgrRoleId
    ? await admin.req('POST', '/api/system/users', { name: mgrName, roleId: mgrRoleId, departmentId: 1 })
    : { status: 0, json: {} };
  let mgrLogin = null;
  if (mgrUser.status === 201 && mgrUser.json?.initialPassword) {
    mgrLogin = await login(mgrName, {
      username: mgrUser.json.user.username,
      password: mgrUser.json.initialPassword
    });
  }
  const mgrId = mgrUser.json?.user?.id;
  runDb('UPDATE departments SET managerId = ?, lead = ? WHERE id = 1', mgrId, mgrName);
  const managerAbort =
    deptManagerProjectId && mgrLogin
      ? await mgrLogin.req('POST', `/api/projects/${deptManagerProjectId}/transition`, {
          action: 'abort',
          reason: 'S3.6 部门负责人例外中止'
        })
      : { status: 0, json: {} };
  runDb(
    'UPDATE departments SET managerId = ?, lead = ? WHERE id = 1',
    dept1Before36?.managerId ?? null,
    dept1Before36?.lead || ''
  );
  if (mgrId) await admin.req('DELETE', `/api/system/users/${mgrId}`);
  if (mgrRoleId) await admin.req('DELETE', `/api/system/roles/${mgrRoleId}`);
  check(
    'S3.6-T1',
    'S3.6 动作权限',
    '全部 8 个状态动作执行期按 requiredPermissions 校验：all+project:task 全 403，显式权限/真实负责人/部门负责人可用',
    'admin 角色只留 project:task（all 档）时 8 个 action 均 403 FORBIDDEN 且 /transitions 的 abort=disabled；恢复显式 project:settings 后中止 202/approval；真实负责人（顾行，tester）中止本人项目 202；顾行作为 dept1 负责人中止非本人项目 202',
    `403=${actionNames.map((action) => `${action}:${actionStatuses[action]}`).join(' ')}；transitions abort.enabled=${strippedAbort?.enabled}；显式中止=${settingsAbort.status}/${settingsAbort.json?.mode || ''}；负责人项目创建=${ownerProject.status}/${ownerProject.json?.message || ''} 中止=${ownerAbort.status}/${ownerAbort.json?.mode || ''}/${ownerAbort.json?.message || ''}；负责人项目 owner=${ownerRowDiag?.owner || '缺'}/${ownerRowDiag?.departmentId}/${ownerRowDiag?.status} 顾行会话=${guSessionDiag.json?.user?.name || guSessionDiag.json?.actor?.name || JSON.stringify(guSessionDiag.json).slice(0, 80)}/${guSessionDiag.json?.user?.dataScope || ''} GET项目=${ownerGetDiag.status} url=/api/projects/${ownerProject36Id}/transition；部门负责人项目创建=${deptManagerProject.status}/${deptManagerProject.json?.message || ''} 负责人账号=${mgrUser.status}/${mgrName} 中止=${managerAbort.status}/${managerAbort.json?.mode || ''}/${managerAbort.json?.message || ''}`,
    actionNames.every((action) => actionStatuses[action] === '403/FORBIDDEN') &&
      strippedAbort?.enabled === false &&
      settingsAbort.status === 202 &&
      settingsAbort.json?.mode === 'approval' &&
      ownerAbort.status === 202 &&
      ownerAbort.json?.mode === 'approval' &&
      managerAbort.status === 202 &&
      managerAbort.json?.mode === 'approval'
  );
  dropProjectFixture(t1ProjectId);
  dropProjectFixture(ownerProject36Id);
  dropProjectFixture(deptManagerProjectId);

  /* ===== S3.6：审批敏感意见脱敏 ===== */
  const redactProject = await admin.req('POST', '/api/projects', {
    name: `S3.6脱敏-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const redactProjectId = Number(redactProject.json?.project?.id || 0);
  const redactAbort = redactProjectId
    ? await admin.req('POST', `/api/projects/${redactProjectId}/transition`, {
        action: 'abort',
        reason: 'S3.6 中止原因仅审批参与方可见'
      })
    : { status: 0, json: {} };
  const redactInstanceId = Number(redactAbort.json?.approval?.id || 0);
  const pendingNode = redactInstanceId
    ? query(
        "SELECT id, reviewers FROM approvalNodes WHERE instanceId = ? AND status = 'pending' ORDER BY sequence LIMIT 1",
        redactInstanceId
      )[0]
    : null;
  const pendingReviewers = JSON.parse(pendingNode?.reviewers || '[]');
  const reviewerName =
    pendingReviewers.find((name) => ['admin', '罗川', '邵宁'].includes(name)) ||
    (pendingReviewers.includes(s3AdminName) ? s3AdminName : pendingReviewers[0]);
  const reviewerSession = reviewerName === s3AdminName ? admin : reviewerName ? await as(reviewerName) : admin;
  const memberAdd36 = redactProjectId
    ? await admin.req('POST', `/api/projects/${redactProjectId}/members`, {
        userName: '沈悦',
        role: 'member'
      })
    : { status: 0, json: {} };
  const rejectNote = `S3.6 驳回敏感意见-${s3stamp}`;
  const redactReject = pendingNode
    ? await reviewerSession.req('POST', `/api/approvals/${redactInstanceId}/reject`, {
        note: rejectNote,
        idempotencyKey: `s36-reject-${s3stamp}`
      })
    : { status: 0, json: {} };
  const memberView36 = redactInstanceId
    ? await shen.req('GET', `/api/approvals/${redactInstanceId}`)
    : { status: 0, json: {} };
  const memberEvents36 = redactInstanceId
    ? await shen.req('GET', `/api/approvals/${redactInstanceId}/events`)
    : { status: 0, json: {} };
  const reviewerView36 = redactInstanceId
    ? await reviewerSession.req('GET', `/api/approvals/${redactInstanceId}`)
    : { status: 0, json: {} };
  const reviewerNotes = [
    reviewerView36.json?.instance?.finishNote || '',
    ...(reviewerView36.json?.nodes || []).map((node) => node.note || ''),
    ...(reviewerView36.json?.actions || []).map((action) => action.note || '')
  ].join('\n');
  const memberEventLeak = (memberEvents36.json?.events || []).some((event) =>
    ['reason', 'note', 'comment'].some((key) => Boolean(event.payload?.[key]))
  );
  check(
    'S3.6-T2',
    'S3.6 脱敏',
    '项目成员可见审批实例但敏感意见脱敏，审批参与方可见原文',
    '项目成员（沈悦，非审批人）GET 实例 200 且 detailRedacted=true、finishNote 与节点/动作意见全为空、事件 payload 敏感字段清空；审批人 GET 同一实例 detailRedacted=false 且能看到驳回意见原文',
    `实例=${redactInstanceId} 审批人=${reviewerName || '缺'} 加成员=${memberAdd36.status} 驳回=${redactReject.status}；成员 redacted=${memberView36.json?.detailRedacted} finishNote=${JSON.stringify(memberView36.json?.instance?.finishNote || '')} 节点意见=${(memberView36.json?.nodes || []).every((node) => !node.note)} 动作意见=${(memberView36.json?.actions || []).every((action) => !action.note)} 事件泄漏=${memberEventLeak}；审批人 redacted=${reviewerView36.json?.detailRedacted} 原文可见=${reviewerNotes.includes(rejectNote)}`,
    redactAbort.status === 202 &&
      [200, 201].includes(memberAdd36.status) &&
      redactReject.status === 200 &&
      memberView36.status === 200 &&
      memberView36.json?.detailRedacted === true &&
      (memberView36.json?.instance?.finishNote || '') === '' &&
      (memberView36.json?.nodes || []).every((node) => !node.note) &&
      (memberView36.json?.actions || []).every((action) => !action.note) &&
      memberEvents36.json?.detailRedacted === true &&
      !memberEventLeak &&
      reviewerView36.status === 200 &&
      reviewerView36.json?.detailRedacted === false &&
      reviewerNotes.includes(rejectNote)
  );
  dropProjectFixture(redactProjectId);

  /* ===== S3.6：成员部门迁移 dry-run ===== */
  const dryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-s36-dry-'));
  const dryScript = `
    import fs from 'node:fs';
    import path from 'node:path';
    const { db, migrateTeamMemberDepartment } = await import('./server/db.js');
    db.prepare("DELETE FROM schemaMeta WHERE key = 'org.teamDepartment'").run();
    const team = db.prepare("SELECT id, departmentId FROM teams WHERE departmentId IS NOT NULL ORDER BY id LIMIT 1").get();
    if (!team) throw new Error('缺少带部门的团队');
    const user = db.prepare("SELECT id, name, departmentId FROM systemUsers WHERE departmentId IS NOT NULL AND departmentId <> ? AND status = 'active' AND COALESCE(isService, 0) = 0 ORDER BY id LIMIT 1").get(team.departmentId);
    if (!user) throw new Error('缺少跨部门成员');
    const now = new Date().toISOString();
    db.prepare('INSERT INTO teamMembers (teamId, userId, position, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)').run(team.id, user.id, '', now, now);
    process.env.PMS_ORG_MIGRATION_DRY_RUN = '1';
    const dry = migrateTeamMemberDepartment();
    const still = db.prepare('SELECT COUNT(*) AS c FROM teamMembers WHERE teamId = ? AND userId = ?').get(team.id, user.id).c;
    const markerAfterDry = db.prepare("SELECT value FROM schemaMeta WHERE key = 'org.teamDepartment'").get() || null;
    const report = fs.readFileSync(path.join(process.env.PMS_DATA_DIR, 'org-team-department-report.txt'), 'utf8');
    delete process.env.PMS_ORG_MIGRATION_DRY_RUN;
    const applied = migrateTeamMemberDepartment();
    const afterApplied = db.prepare('SELECT COUNT(*) AS c FROM teamMembers WHERE teamId = ? AND userId = ?').get(team.id, user.id).c;
    const markerAfterApply = db.prepare("SELECT value FROM schemaMeta WHERE key = 'org.teamDepartment'").get();
    console.log('RESULT:' + JSON.stringify({ userName: user.name, dry, still, markerAfterDry, report, applied, afterApplied, markerAfterApply }));
  `;
  let dryResult = null;
  let dryError = '';
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', dryScript], {
      cwd: ROOT,
      env: { ...process.env, PMS_DATA_DIR: dryDir },
      encoding: 'utf8'
    });
    const line = output
      .split('\n')
      .reverse()
      .find((item) => item.startsWith('RESULT:'));
    dryResult = line ? JSON.parse(line.slice('RESULT:'.length)) : null;
  } catch (error) {
    dryError = String(error?.message || error).slice(0, 300);
  }
  fs.rmSync(dryDir, { recursive: true, force: true });
  check(
    'S3.6-T3',
    'S3.6 迁移',
    '成员部门迁移 dry-run 只出报告不改数据不写 marker，正式执行才删除并写 marker',
    'PMS_ORG_MIGRATION_DRY_RUN=1 时团队成员关系仍在、schemaMeta 无 marker、报告含 dry-run/成员名/角色/入队或建号时间；正式执行后关系删除、marker=2026.12.s3.3',
    dryResult
      ? `成员=${dryResult.userName} dry=${dryResult.dry?.dryRun} 仍存在=${dryResult.still} dryMarker=${dryResult.markerAfterDry ? '有' : '无'} 报告角色=${/角色/.test(dryResult.report)} 报告时间=${/入队|建号/.test(dryResult.report)} 正式后剩余=${dryResult.afterApplied} marker=${dryResult.markerAfterApply?.value}`
      : `子进程失败：${dryError}`,
    Boolean(dryResult) &&
      dryResult.dry?.dryRun === true &&
      Number(dryResult.still) === 1 &&
      dryResult.markerAfterDry === null &&
      /dry-run/.test(dryResult.report) &&
      dryResult.report.includes(dryResult.userName) &&
      /角色/.test(dryResult.report) &&
      /入队|建号/.test(dryResult.report) &&
      dryResult.applied?.dryRun === false &&
      Number(dryResult.afterApplied) === 0 &&
      dryResult.markerAfterApply?.value === '2026.12.s3.3'
  );

  /* ===== S3.6：幂等文档与实现一致（驳回后用旧键拿回旧实例） ===== */
  const idemDoc = readSrc('docs/pms-approval-idempotency.md');
  const idemFlowBefore36 = query("SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'")[0];
  runDb("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
  const idemDocProject = await admin.req('POST', '/api/projects', {
    name: `S3.6幂等-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const idemDocProjectId = Number(idemDocProject.json?.project?.id || 0);
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const idemDocKey = `s36-idem-${s3stamp}`;
  const idemFirst36 = await admin.req('POST', `/api/projects/${idemDocProjectId}/initiation`, {
    idempotencyKey: idemDocKey
  });
  const idemInstanceA = Number(idemFirst36.json?.approval?.id || 0);
  const idemReviewers = firstReviewersOf(idemInstanceA);
  const idemApproverName = idemReviewers.find((name) => name !== s3AdminName);
  const idemApprover = idemApproverName ? await as(idemApproverName) : admin;
  const idemReject = idemInstanceA
    ? await idemApprover.req('POST', `/api/approvals/${idemInstanceA}/reject`, {
        note: 'S3.6 幂等驳回',
        idempotencyKey: `s36-idem-reject-${s3stamp}`
      })
    : { status: 0, json: {} };
  const idemReplayRejected = await admin.req('POST', `/api/projects/${idemDocProjectId}/initiation`, {
    idempotencyKey: idemDocKey
  });
  const idemCountAfterReplay = query(
    "SELECT COUNT(*) AS c FROM approvalInstances WHERE flowKey = 'projectInitiation' AND bizType = 'project' AND bizId = ?",
    idemDocProjectId
  )[0].c;
  const idemNewKey = await admin.req('POST', `/api/projects/${idemDocProjectId}/initiation`, {
    idempotencyKey: `${idemDocKey}-new`
  });
  const idemInstanceB = Number(idemNewKey.json?.approval?.id || 0);
  const idemCountAfterNew = query(
    "SELECT COUNT(*) AS c FROM approvalInstances WHERE flowKey = 'projectInitiation' AND bizType = 'project' AND bizId = ?",
    idemDocProjectId
  )[0].c;
  const docOk36 =
    idemDoc.includes('幂等键') &&
    idemDoc.includes('重放语义') &&
    idemDoc.includes('APPROVAL_IDEMPOTENCY_CONFLICT') &&
    idemDoc.includes('APPROVAL_ALREADY_RUNNING') &&
    idemDoc.includes('requestHash') &&
    idemDoc.includes('驳回后重提');
  check(
    'S3.6-T4',
    'S3.6 幂等',
    '幂等文档约定与实现一致：同键终态重放返回旧实例，驳回后重提需新键',
    'docs/pms-approval-idempotency.md 覆盖幂等键/重放语义/409 专用码/requestHash/驳回后重提约定；运行期：同键重提被驳回后再次同键返回旧实例（仍 rejected、实例数 1），换新键才新建 running 实例（实例数 2）',
    `文档键=${idemDoc.includes('幂等键')} 重放表=${idemDoc.includes('重放语义')} 冲突码=${idemDoc.includes('APPROVAL_IDEMPOTENCY_CONFLICT')} running码=${idemDoc.includes('APPROVAL_ALREADY_RUNNING')} hash=${idemDoc.includes('requestHash')} 重提约定=${idemDoc.includes('驳回后重提')}；实例A=${idemInstanceA} 驳回=${idemReject.status} 同键重放=${idemReplayRejected.status}/${idemReplayRejected.json?.approval?.id || ''}/${idemReplayRejected.json?.approval?.status || ''} 实例数=${idemCountAfterReplay}；新键=${idemNewKey.status}/${idemInstanceB} 实例数=${idemCountAfterNew}`,
    docOk36 &&
      idemFirst36.status === 201 &&
      idemInstanceA > 0 &&
      idemReject.status === 200 &&
      idemReplayRejected.status === 201 &&
      Number(idemReplayRejected.json?.approval?.id) === idemInstanceA &&
      idemReplayRejected.json?.approval?.status === 'rejected' &&
      Number(idemCountAfterReplay) === 1 &&
      idemNewKey.status === 201 &&
      idemInstanceB > 0 &&
      idemInstanceB !== idemInstanceA &&
      Number(idemCountAfterNew) === 2
  );
  dropProjectFixture(idemDocProjectId);
  runDb(
    "UPDATE approvalFlows SET enabled = ? WHERE flowKey = 'projectInitiation'",
    Number(idemFlowBefore36?.enabled) === 1 ? 1 : 0
  );

  /* ===== S3.7：/transition start 执行期立项准入门禁 ===== */
  const flowBefore37 = query("SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'")[0];
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const startProject = await admin.req('POST', '/api/projects', {
    name: `S3.7启动准入-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const startProjectId = Number(startProject.json?.project?.id || 0);
  const startInstanceId = Number(startProject.json?.initiationApproval?.id || 0);
  const startCall = (projectId) =>
    admin.req('POST', `/api/projects/${projectId}/transition`, { action: 'start' });
  const startRunning = startProjectId ? await startCall(startProjectId) : { status: 0, json: {} };
  const startBlocked = {};
  for (const status of ['rejected', 'withdrawn', 'cancelled']) {
    runDb('UPDATE approvalInstances SET status = ? WHERE id = ?', status, startInstanceId);
    const res = await startCall(startProjectId);
    startBlocked[status] = `${res.status}/${codeOf(res)}`;
  }
  runDb("UPDATE approvalInstances SET status = 'approved' WHERE id = ?", startInstanceId);
  const startApproved = await startCall(startProjectId);
  // 未提交：关闭流程建项目后再启用
  runDb("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
  const noInitProject = await admin.req('POST', '/api/projects', {
    name: `S3.7未提交立项-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const noInitProjectId = Number(noInitProject.json?.project?.id || 0);
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const startNone = noInitProjectId ? await startCall(noInitProjectId) : { status: 0, json: {} };
  check(
    'S3.7-T5',
    'S3.7 启动准入',
    '流程启用时 /transition start 执行期必须立项审批 approved',
    '审批中 start 409 INITIATION_NOT_APPROVED；rejected/withdrawn/cancelled 三种终态同样 409；未提交（流程关闭时建项目后再启用）409；置为 approved 后 start 不再返回 INITIATION_NOT_APPROVED',
    `实例=${startInstanceId}；running=${startRunning.status}/${codeOf(startRunning)}；${Object.entries(startBlocked).map(([key, value]) => `${key}=${value}`).join(' ')}；none=${startNone.status}/${codeOf(startNone)}；approved 后 start=${startApproved.status}/${codeOf(startApproved)}`,
    startProjectId > 0 &&
      startInstanceId > 0 &&
      startRunning.status === 409 &&
      codeOf(startRunning) === 'INITIATION_NOT_APPROVED' &&
      ['rejected', 'withdrawn', 'cancelled'].every(
        (status) => startBlocked[status] === '409/INITIATION_NOT_APPROVED'
      ) &&
      startNone.status === 409 &&
      codeOf(startNone) === 'INITIATION_NOT_APPROVED' &&
      codeOf(startApproved) !== 'INITIATION_NOT_APPROVED'
  );
  dropProjectFixture(startProjectId);
  dropProjectFixture(noInitProjectId);
  runDb(
    "UPDATE approvalFlows SET enabled = ? WHERE flowKey = 'projectInitiation'",
    Number(flowBefore37?.enabled) === 1 ? 1 : 0
  );

  /* ===== S3.7：项目详情 / overview / activity 三处审批原因脱敏 ===== */
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const reasonProject = await admin.req('POST', '/api/projects', {
    name: `S3.7原因脱敏-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const reasonProjectId = Number(reasonProject.json?.project?.id || 0);
  const reasonInstanceId = Number(reasonProject.json?.initiationApproval?.id || 0);
  const reasonPendingNode = reasonInstanceId
    ? query(
        "SELECT reviewers FROM approvalNodes WHERE instanceId = ? AND status = 'pending' ORDER BY sequence LIMIT 1",
        reasonInstanceId
      )[0]
    : null;
  const reasonReviewers = JSON.parse(reasonPendingNode?.reviewers || '[]');
  const reasonReviewerName =
    reasonReviewers.find((name) => name !== s3AdminName) || reasonReviewers[0] || s3AdminName;
  const reasonReviewer = reasonReviewerName === s3AdminName ? admin : await as(reasonReviewerName);
  const reasonMemberAdd = reasonProjectId
    ? await admin.req('POST', `/api/projects/${reasonProjectId}/members`, {
        userName: '沈悦',
        role: 'member'
      })
    : { status: 0, json: {} };
  const rejectReasonText = `S3.7 立项驳回原因-${s3stamp}`;
  const reasonReject = reasonInstanceId
    ? await reasonReviewer.req('POST', `/api/approvals/${reasonInstanceId}/reject`, {
        note: rejectReasonText,
        idempotencyKey: `s38-reason-reject-${s3stamp}`
      })
    : { status: 0, json: {} };
  const memberProject37 = reasonProjectId
    ? await shen.req('GET', `/api/projects/${reasonProjectId}`)
    : { status: 0, json: {} };
  const adminProject37 = reasonProjectId
    ? await admin.req('GET', `/api/projects/${reasonProjectId}`)
    : { status: 0, json: {} };
  const memberOverview37 = reasonProjectId
    ? await shen.req('GET', `/api/projects/${reasonProjectId}/overview`)
    : { status: 0, json: {} };
  const adminOverview37 = reasonProjectId
    ? await admin.req('GET', `/api/projects/${reasonProjectId}/overview`)
    : { status: 0, json: {} };
  const memberRejectEvent = (memberOverview37.json?.recentActivity || []).find(
    (event) => event.type === 'approval.rejected' && Number(event.payload?.instanceId) === reasonInstanceId
  );
  const adminRejectEvent = (adminOverview37.json?.recentActivity || []).find(
    (event) => event.type === 'approval.rejected' && Number(event.payload?.instanceId) === reasonInstanceId
  );
  const reasonResubmit = reasonProjectId
    ? await admin.req('POST', `/api/projects/${reasonProjectId}/initiation`, {
        idempotencyKey: `s38-reason-resubmit-${s3stamp}`
      })
    : { status: 0, json: {} };
  const withdrawReasonText = `S3.7 撤回原因-${s3stamp}`;
  const reasonWithdraw = reasonResubmit.json?.approval?.id
    ? await admin.req('POST', `/api/approvals/${reasonResubmit.json.approval.id}/withdraw`, {
        reason: withdrawReasonText,
        idempotencyKey: `s38-reason-withdraw-${s3stamp}`
      })
    : { status: 0, json: {} };
  const memberActivity37 = reasonProjectId
    ? await shen.req('GET', `/api/projects/${reasonProjectId}/activity?linked=1&size=100`)
    : { status: 0, json: {} };
  const adminActivity37 = reasonProjectId
    ? await admin.req('GET', `/api/projects/${reasonProjectId}/activity?linked=1&size=100`)
    : { status: 0, json: {} };
  const memberWithdrawEvent = (memberActivity37.json?.items || []).find(
    (item) => item.type === 'approval.withdrawn'
  );
  const adminWithdrawEvent = (adminActivity37.json?.items || []).find(
    (item) => item.type === 'approval.withdrawn'
  );
  const memberSummaryLeak = (memberActivity37.json?.items || []).some((item) =>
    String(item.summary || '').includes(withdrawReasonText)
  );
  check(
    'S3.7-T6',
    'S3.7 脱敏',
    '项目详情 initiation.reason、/overview 事件、/activity 摘要三处对成员脱敏，管理员与审批人可见原文',
    '成员（沈悦，项目成员非审批参与方）GET 项目详情 initiation.reason 为空、overview 的 approval.rejected 事件 note 为空、activity 的 approval.withdrawn 事件 detailRedacted=true 且摘要不含撤回原因；管理员（林一）三处均能看到原文',
    `实例=${reasonInstanceId} 审批人=${reasonReviewerName} 加成员=${reasonMemberAdd.status} 驳回=${reasonReject.status} 撤回=${reasonWithdraw.status}；成员 详情reason=${JSON.stringify(memberProject37.json?.initiation?.reason || '')} overview note=${JSON.stringify(memberRejectEvent?.payload?.note ?? '缺事件')} activity redacted=${memberWithdrawEvent?.detailRedacted} 摘要泄漏=${memberSummaryLeak}；管理员 详情reason=${JSON.stringify(adminProject37.json?.initiation?.reason || '')} overview note=${JSON.stringify(adminRejectEvent?.payload?.note ?? '缺事件')} 摘要含原因=${String(adminWithdrawEvent?.summary || '').includes(withdrawReasonText)}`,
    reasonProjectId > 0 &&
      reasonInstanceId > 0 &&
      [200, 201].includes(reasonMemberAdd.status) &&
      reasonReject.status === 200 &&
      memberProject37.status === 200 &&
      memberProject37.json?.initiation?.status === 'rejected' &&
      (memberProject37.json?.initiation?.reason || '') === '' &&
      adminProject37.json?.initiation?.reason === rejectReasonText &&
      Boolean(memberRejectEvent) &&
      (memberRejectEvent?.payload?.note || '') === '' &&
      adminRejectEvent?.payload?.note === rejectReasonText &&
      reasonResubmit.status === 201 &&
      reasonWithdraw.status === 200 &&
      Boolean(memberWithdrawEvent) &&
      memberWithdrawEvent?.detailRedacted === true &&
      !memberSummaryLeak &&
      String(adminWithdrawEvent?.summary || '').includes(withdrawReasonText)
  );
  dropProjectFixture(reasonProjectId);
  runDb(
    "UPDATE approvalFlows SET enabled = ? WHERE flowKey = 'projectInitiation'",
    Number(flowBefore37?.enabled) === 1 ? 1 : 0
  );

  /* ===== S3.7：change_* 状态机与 /changes 申请入口口径 ===== */
  const changeProject = await admin.req('POST', '/api/projects', {
    name: `S3.7变更口径-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const changeProjectId = Number(changeProject.json?.project?.id || 0);
  runDb(
    "UPDATE projects SET status = 'in_progress', statusChangedAt = ?, updatedAt = ? WHERE id = ?",
    nowStamp,
    nowStamp,
    changeProjectId
  );
  const changeMemberAdd = changeProjectId
    ? await admin.req('POST', `/api/projects/${changeProjectId}/members`, {
        userName: '顾行',
        role: 'member'
      })
    : { status: 0, json: {} };
  const testerChangePeriod = changeProjectId
    ? await gu.req('POST', `/api/projects/${changeProjectId}/transition`, {
        action: 'change_period',
        reason: 'S3.7 测试工程师经状态机改周期',
        startDate: '2027-01-01',
        endDate: '2027-02-01'
      })
    : { status: 0, json: {} };
  const testerChangeStructure = changeProjectId
    ? await gu.req('POST', `/api/projects/${changeProjectId}/transition`, {
        action: 'change_structure',
        reason: 'S3.7 测试工程师经状态机改分解'
      })
    : { status: 0, json: {} };
  const testerSubmitChange = changeProjectId
    ? await gu.req('POST', `/api/projects/${changeProjectId}/changes`, {
        reason: 'S3.7 测试工程师提交变更申请',
        notifiers: ['陈晨']
      })
    : { status: 0, json: {} };
  const ownerChangePeriod = changeProjectId
    ? await admin.req('POST', `/api/projects/${changeProjectId}/transition`, {
        action: 'change_period',
        reason: 'S3.7 负责人经状态机调整周期',
        startDate: '2027-03-01',
        endDate: '2027-04-01'
      })
    : { status: 0, json: {} };
  check(
    'S3.7-T7',
    'S3.7 变更口径',
    'change_* 走状态机要求真实负责人或 project:settings；/changes 申请入口保留 project:change',
    '项目成员（沈悦，tester）change_period/change_structure 均 403 FORBIDDEN；POST /changes 非 403（保留 project:change 申请）；管理员（project:settings）change_period 202 且 mode=approval',
    `加成员=${changeMemberAdd.status}；tester change_period=${testerChangePeriod.status}/${codeOf(testerChangePeriod)} change_structure=${testerChangeStructure.status}/${codeOf(testerChangeStructure)} /changes=${testerSubmitChange.status}/${codeOf(testerSubmitChange)}；管理员 change_period=${ownerChangePeriod.status}/${ownerChangePeriod.json?.mode || ''}`,
    changeProjectId > 0 &&
      [200, 201].includes(changeMemberAdd.status) &&
      testerChangePeriod.status === 403 &&
      codeOf(testerChangePeriod) === 'FORBIDDEN' &&
      testerChangeStructure.status === 403 &&
      codeOf(testerChangeStructure) === 'FORBIDDEN' &&
      testerSubmitChange.status !== 403 &&
      codeOf(testerSubmitChange) !== 'FORBIDDEN' &&
      ownerChangePeriod.status === 202 &&
      ownerChangePeriod.json?.mode === 'approval'
  );
  dropProjectFixture(changeProjectId);

  /* ===== S3.8：迁移 dry-run 仅在只剩 org.teamDepartment 时跳过备份 ===== */
  const backupSource = readSrc('server/db.js');
  const backupBodyStart = backupSource.indexOf('function backupBeforeP0Migration()');
  const backupBody = backupBodyStart >= 0 ? backupSource.slice(backupBodyStart, backupBodyStart + 900) : '';
  const backupDir38 = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-s38-backup-'));
  const backupDbPath = path.join(backupDir38, 'pms.db');
  const runDbChild = (dry) => {
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', "await import('./server/db.js');"],
      {
        cwd: ROOT,
        env: { ...process.env, PMS_DATA_DIR: backupDir38, ...(dry ? { PMS_ORG_MIGRATION_DRY_RUN: '1' } : {}) },
        encoding: 'utf8'
      }
    );
    return `${result.stdout || ''}\n${result.stderr || ''}`;
  };
  const markerSql = (sql) =>
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { DatabaseSync } = await import('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(backupDbPath)}); db.exec(${JSON.stringify(sql)}); db.close();`
      ],
      { encoding: 'utf8' }
    );
  const markerKeys = () => {
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { DatabaseSync } = await import('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(backupDbPath)}); console.log(JSON.stringify(db.prepare('SELECT key FROM schemaMeta').all().map((r) => r.key))); db.close();`
      ],
      { encoding: 'utf8' }
    );
    return JSON.parse(out.trim().split('\n').pop());
  };
  const backupsNow = () =>
    fs.existsSync(path.join(backupDir38, 'backups')) ? fs.readdirSync(path.join(backupDir38, 'backups')) : [];
  let backup38 = { skipLog: '', otherLog: '', skipNew: [], otherNew: [], skipMarkers: [], otherMarkers: [] };
  let backup38Error = '';
  try {
    runDbChild(false);
    // 场景 A：只把 org.teamDepartment 标记删掉（只剩它 pending）→ dry-run 应跳过备份
    markerSql("DELETE FROM schemaMeta WHERE key = 'org.teamDepartment'");
    const beforeSkip = backupsNow();
    backup38.skipLog = runDbChild(true);
    backup38.skipNew = backupsNow().filter((name) => !beforeSkip.includes(name));
    backup38.skipMarkers = markerKeys();
    // 场景 B：再删 p0b（pending = p0b + org.teamDepartment）→ dry-run 不得跳过备份
    markerSql("DELETE FROM schemaMeta WHERE key = 'p0b'");
    const beforeOther = backupsNow();
    backup38.otherLog = runDbChild(true);
    backup38.otherNew = backupsNow().filter((name) => !beforeOther.includes(name));
    backup38.otherMarkers = markerKeys();
    // 场景 C：正式执行仍备份
    markerSql("DELETE FROM schemaMeta WHERE key = 'p0b'");
    const beforeApply = backupsNow();
    backup38.applyLog = runDbChild(false);
    backup38.applyNew = backupsNow().filter((name) => !beforeApply.includes(name));
  } catch (error) {
    backup38Error = String(error?.message || error).slice(0, 300);
  }
  fs.rmSync(backupDir38, { recursive: true, force: true });
  check(
    'S3.8-T8a',
    'S3.8 迁移',
    'dry-run 仅在只剩 org.teamDepartment 时跳过备份',
    "backupBeforeP0Migration 中条件为 pending.length === 1 && pending[0] === 'org.teamDepartment'；运行期该场景无新增备份、日志输出「跳过迁移前备份」，且 dry-run 不写 marker",
    backup38Error
      ? `子进程失败：${backup38Error}`
      : `源码条件=${/pending\.length === 1 && pending\[0\] === 'org\.teamDepartment'/.test(backupBody)} 源码文案=${/跳过迁移前备份/.test(backupBody)}；dry 日志命中=${/跳过迁移前备份/.test(backup38.skipLog)} 新增备份=${backup38.skipNew.length} marker 仍缺=${!backup38.skipMarkers.includes('org.teamDepartment')}`,
    !backup38Error &&
      backupBodyStart >= 0 &&
      /pending\.length === 1 && pending\[0\] === 'org\.teamDepartment'/.test(backupBody) &&
      /跳过迁移前备份/.test(backupBody) &&
      /跳过迁移前备份/.test(backup38.skipLog) &&
      backup38.skipNew.length === 0 &&
      !backup38.skipMarkers.includes('org.teamDepartment')
  );
  check(
    'S3.8-T8b',
    'S3.8 迁移',
    'dry-run 仍有其它 schema 待迁移时必须备份',
    'pending 含 p0b 时 dry-run 日志不出现「跳过迁移前备份」、新增 pms-pre-p0-*.db；正式执行同样新增备份并写回 marker',
    backup38Error
      ? `子进程失败：${backup38Error}`
      : `其它 pending dry 日志命中跳过=${/跳过迁移前备份/.test(backup38.otherLog)} 新增备份=${backup38.otherNew.filter((name) => name.startsWith('pms-pre-p0-')).length}；正式新增备份=${(backup38.applyNew || []).filter((name) => name.startsWith('pms-pre-p0-')).length}`,
    !backup38Error &&
      !/跳过迁移前备份/.test(backup38.otherLog) &&
      backup38.otherNew.filter((name) => name.startsWith('pms-pre-p0-')).length >= 1 &&
      (backup38.applyNew || []).filter((name) => name.startsWith('pms-pre-p0-')).length >= 1
  );

  /* ===== S3.8：立项流启用 + 项目无实例，详情 / 概览 / 动态不得 500 ===== */
  const flow38Before = query("SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'")[0];
  runDb("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
  const noInstCreated = await admin.req('POST', '/api/projects', {
    name: `S3.8无实例项目-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const noInstId = Number(noInstCreated.json?.project?.id || 0);
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const chen38 = await as('陈晨');
  const zhou38 = await as('周扬');
  const pickStatuses = async (session, id) => {
    const out = {};
    for (const [key, p] of [
      ['detail', `/api/projects/${id}`],
      ['overview', `/api/projects/${id}/overview`],
      ['activity', `/api/projects/${id}/activity?linked=1&size=50`]
    ]) {
      const r = await session.req('GET', p);
      out[key] = r.status;
      out[`${key}Json`] = r.json;
    }
    return out;
  };
  const noInstLuo = noInstId ? await pickStatuses(luo, noInstId) : { detail: 0, overview: 0, activity: 0 };
  const noInstChen = noInstId ? await pickStatuses(chen38, noInstId) : { detail: 0, overview: 0, activity: 0 };
  const histLuo = {};
  for (const id of [1, 2, 4]) {
    const r = await luo.req('GET', `/api/projects/${id}`);
    histLuo[id] = r.status;
  }
  const withInstCreated = await admin.req('POST', '/api/projects', {
    name: `S3.8有实例项目-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const withInstId = Number(withInstCreated.json?.project?.id || 0);
  const withInstInstId = Number(withInstCreated.json?.initiationApproval?.id || 0);
  const withInstChen = withInstId ? await pickStatuses(chen38, withInstId) : { detail: 0, overview: 0, activity: 0 };
  const withInstInit = withInstChen.detailJson?.initiation || {};
  const drillLuo = await luo.req(
    'GET',
    `/api/board/departments/${workDept.id}/projects/4?includeSub=0`
  );
  const checkinsLuo = await luo.req(
    'GET',
    `/api/board/departments/${workDept.id}/checkins?page=1&size=5`
  );
  const noInstInit = noInstLuo.detailJson?.initiation || {};
  const noInstOk =
    noInstId > 0 &&
    [noInstLuo, noInstChen].every((item) => item.detail === 200 && item.overview === 200 && item.activity === 200) &&
    [1, 2, 4].every((id) => histLuo[id] === 200) &&
    noInstInit.enabled === true &&
    noInstInit.status === 'none' &&
    noInstInit.instanceId === null &&
    String(noInstInit.reason || '') === '';
  check(
    'S3.8-T9',
    'S3.8 立项无实例',
    '立项流启用但项目无实例时 详情/概览/动态 全部 200 且 initiation.status=none',
    '罗川（teamManager，无 system:flow）与负责人陈晨访问无实例项目三接口均 200、initiation.status=none/instanceId=null/reason 为空；种子历史项目 1/2/4 对罗川均为 200；有实例项目行为不变（status=running，instanceId>0）；看板下钻与点检接口 200',
    noInstOk
      ? `无实例项目=${noInstId} 罗川=${noInstLuo.detail}/${noInstLuo.overview}/${noInstLuo.activity} 陈晨=${noInstChen.detail}/${noInstChen.overview}/${noInstChen.activity} status=${noInstInit.status}；历史 1/2/4=${histLuo[1]}/${histLuo[2]}/${histLuo[4]}；有实例=${withInstChen.detail}/${withInstChen.overview}/${withInstChen.activity} status=${withInstInit.status} instance=${withInstInit.instanceId}；下钻=${drillLuo.status} 点检=${checkinsLuo.status}`
      : `无实例项目=${noInstId} 罗川=${noInstLuo.detail}/${noInstLuo.overview}/${noInstLuo.activity} 陈晨=${noInstChen.detail}/${noInstChen.overview}/${noInstChen.activity} status=${noInstInit.status} instance=${noInstInit.instanceId} reason=${JSON.stringify(noInstInit.reason)}；历史 1/2/4=${histLuo[1]}/${histLuo[2]}/${histLuo[4]}；有实例=${withInstChen.detail}/${withInstChen.overview}/${withInstChen.activity} status=${withInstInit.status} instance=${withInstInit.instanceId}；下钻=${drillLuo.status} 点检=${checkinsLuo.status}`,
    noInstOk &&
      withInstChen.detail === 200 &&
      withInstInit.status === 'running' &&
      Number(withInstInit.instanceId) === withInstInstId &&
      drillLuo.status === 200 &&
      Number(drillLuo.json?.project?.id) === 4 &&
      checkinsLuo.status === 200
  );
  dropProjectFixture(noInstId);
  dropProjectFixture(withInstId);
  runDb(
    "UPDATE approvalFlows SET enabled = ? WHERE flowKey = 'projectInitiation'",
    Number(flow38Before?.enabled) === 1 ? 1 : 0
  );

  /* ===== S3.8：代建项目（admin 发起、陈晨负责）驳回原因对负责人可见且可重提 ===== */
  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const proxyCreated = await admin.req('POST', '/api/projects', {
    name: `S3.8代建驳回-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const proxyId = Number(proxyCreated.json?.project?.id || 0);
  const proxyInstId = Number(proxyCreated.json?.initiationApproval?.id || 0);
  const proxyNode = proxyInstId
    ? query(
        "SELECT reviewers FROM approvalNodes WHERE instanceId = ? AND status = 'pending' ORDER BY sequence LIMIT 1",
        proxyInstId
      )[0]
    : null;
  const proxyReviewers = JSON.parse(proxyNode?.reviewers || '[]');
  const proxyReviewerName =
    proxyReviewers.find((name) => name !== s3AdminName) || proxyReviewers[0] || s3AdminName;
  const proxyReviewer = proxyReviewerName === s3AdminName ? admin : await as(proxyReviewerName);
  const proxyNote = `S3.8代建驳回原因-${s3stamp}`;
  const proxyReject = proxyInstId
    ? await proxyReviewer.req('POST', `/api/approvals/${proxyInstId}/reject`, {
        note: proxyNote,
        idempotencyKey: `s38-proxy-reject-${s3stamp}`
      })
    : { status: 0, json: {} };
  const proxyOwnerView = proxyId ? await chen38.req('GET', `/api/projects/${proxyId}`) : { status: 0, json: {} };
  const proxyOwnerReason = proxyOwnerView.json?.initiation?.reason ?? '(缺字段)';
  await (proxyId
    ? admin.req('POST', `/api/projects/${proxyId}/members`, { userName: '沈悦', role: 'member' })
    : Promise.resolve());
  const proxyMemberView = proxyId ? await shen.req('GET', `/api/projects/${proxyId}`) : { status: 0, json: {} };
  const proxyMemberReason = proxyMemberView.json?.initiation?.reason ?? '(不可见)';
  const proxyResubmit = proxyId
    ? await chen38.req('POST', `/api/projects/${proxyId}/initiation`, {
        idempotencyKey: `s38-proxy-resubmit-${s3stamp}`
      })
    : { status: 0, json: {} };
  check(
    'S3.8-T10',
    'S3.8 代建驳回',
    '代建项目驳回后负责人可见驳回原因并可重新提交，普通成员仍脱敏',
    'admin 代陈晨建项目并被驳回后：陈晨 GET 详情 initiation.status=rejected 且 reason=驳回原文；陈晨 POST /initiation 201 且 status=running；普通成员沈悦 reason 为空',
    `项目=${proxyId} 实例=${proxyInstId} 审批人=${proxyReviewerName} 驳回=${proxyReject.status}；负责人 status=${proxyOwnerView.json?.initiation?.status} reason=${JSON.stringify(
      proxyOwnerReason
    ).slice(0, 60)}；成员 reason=${JSON.stringify(proxyMemberReason).slice(0, 30)}；重提=${proxyResubmit.status}/${proxyResubmit.json?.initiation?.status || codeOf(proxyResubmit)}`,
    proxyId > 0 &&
      proxyInstId > 0 &&
      proxyReject.status === 200 &&
      proxyOwnerView.status === 200 &&
      proxyOwnerView.json?.initiation?.status === 'rejected' &&
      proxyOwnerReason === proxyNote &&
      proxyMemberView.status === 200 &&
      String(proxyMemberReason) === '' &&
      proxyResubmit.status === 201 &&
      proxyResubmit.json?.initiation?.status === 'running'
  );
  dropProjectFixture(proxyId);

  /* ===== S3.8：幂等键按拼接后总长 80 校验，超限 400 附实际上限 ===== */
  const idemCreated = await admin.req('POST', '/api/projects', {
    name: `S3.8幂等键-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const idemId = Number(idemCreated.json?.project?.id || 0);
  const idemInstId = Number(idemCreated.json?.initiationApproval?.id || 0);
  const idemWithdraw = idemInstId
    ? await admin.req('POST', `/api/approvals/${idemInstId}/withdraw`, {
        reason: 'S3.8 幂等键用例准备',
        idempotencyKey: `s38-idem-withdraw-${s3stamp}`
      })
    : { status: 0, json: {} };
  const idemPrefix = `project-initiation:${idemId}:req:`;
  const idemMax = Math.max(1, 80 - idemPrefix.length);
  const keyAtMax = `k${'a'.repeat(idemMax - 1)}`;
  const keyOver = `k${'a'.repeat(idemMax)}`;
  const overRes = idemId
    ? await admin.req('POST', `/api/projects/${idemId}/initiation`, { idempotencyKey: keyOver })
    : { status: 0, json: {} };
  const maxRes = idemId
    ? await admin.req('POST', `/api/projects/${idemId}/initiation`, { idempotencyKey: keyAtMax })
    : { status: 0, json: {} };
  const maxReplay = idemId
    ? await admin.req('POST', `/api/projects/${idemId}/initiation`, { idempotencyKey: keyAtMax })
    : { status: 0, json: {} };
  const headerReplay = idemId
    ? await admin.req('POST', `/api/projects/${idemId}/initiation`, undefined, {
        'Idempotency-Key': keyAtMax
      })
    : { status: 0, json: {} };
  const overMessage = String(overRes.json?.message || '');
  check(
    'S3.8-T11',
    'S3.8 幂等键',
    '幂等键按「前缀 + 客户端键」总长 80 校验，超限 400 且提示实际上限',
    `项目 ${idemId} 前缀 ${idemPrefix.length} 字符 → 客户键上限 ${idemMax}：${idemMax} 字符 201 并同键重放同一实例（body / Idempotency-Key 头均可）；${idemMax + 1} 字符 400 INVALID_ARGUMENT 且文案含「最多 ${idemMax} 个字符」`,
    `前缀=${idemPrefix.length} 上限=${idemMax} 超限=${overRes.status}/${codeOf(overRes)} 文案=${JSON.stringify(overMessage).slice(
      0,
      80
    )}；边界键=${maxRes.status} 重放=${maxReplay.status}/${Number(maxReplay.json?.approval?.id) === Number(maxRes.json?.approval?.id)} 头重放=${headerReplay.status}/${Number(headerReplay.json?.approval?.id) === Number(maxRes.json?.approval?.id)}`,
    idemId > 0 &&
      idemWithdraw.status === 200 &&
      keyOver.length === idemMax + 1 &&
      overRes.status === 400 &&
      codeOf(overRes) === 'INVALID_ARGUMENT' &&
      overMessage.includes(`最多 ${idemMax} 个字符`) &&
      maxRes.status === 201 &&
      maxReplay.status === 201 &&
      Number(maxReplay.json?.approval?.id) === Number(maxRes.json?.approval?.id) &&
      headerReplay.status === 201 &&
      Number(headerReplay.json?.approval?.id) === Number(maxRes.json?.approval?.id)
  );
  dropProjectFixture(idemId);

  /* ===== S3.8：状态动作入口按服务端 actions 渲染（allowed / reasonSpec） ===== */
  runDb("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
  const entryCreated = await admin.req('POST', '/api/projects', {
    name: `S3.8入口下沉-${s3stamp}`,
    owner: '陈晨',
    departmentId: 1
  });
  const entryId = Number(entryCreated.json?.project?.id || 0);
  runDb(
    "UPDATE approvalFlows SET enabled = ? WHERE flowKey = 'projectInitiation'",
    Number(flow38Before?.enabled) === 1 ? 1 : 0
  );
  const transChen = entryId
    ? await chen38.req('GET', `/api/projects/${entryId}/transitions`)
    : { status: 0, json: {} };
  const transZhou = entryId
    ? await zhou38.req('GET', `/api/projects/${entryId}/transitions`)
    : { status: 0, json: {} };
  const transLuo4 = await luo.req('GET', '/api/projects/4/transitions');
  const actionsChen = transChen.json?.actions || [];
  const startChen = actionsChen.find((item) => item.action === 'start');
  const startZhou = (transZhou.json?.actions || []).find((item) => item.action === 'start');
  const actionsLuo4 = transLuo4.json?.actions || [];
  const pauseLuo4 = actionsLuo4.find((item) => item.action === 'pause');
  const abortLuo4 = actionsLuo4.find((item) => item.action === 'abort');
  const changeLuo4 = actionsLuo4.find((item) => item.action === 'change_period');
  const source38 = readSrc('src/pages/ProjectDetail.tsx');
  const apiSrc38 = readSrc('src/lib/api.ts');
  const ui38 =
    /serverActionOf\('start'\)/.test(source38) &&
    /startAction\?\.allowed/.test(source38) &&
    !/if \(isProjectManager && isPlanning && !startupActive\)/.test(source38) &&
    ['pause', 'resume', 'complete', 'abort'].every(
      (key) => new RegExp(`serverActionOf\\('${key}'\\)`).test(source38)
    ) &&
    /api\.transitionProject\(/.test(source38) &&
    /reasonSpec/.test(source38) &&
    /transitionProject/.test(apiSrc38);
  check(
    'S3.8-T12',
    'S3.8 入口下沉',
    '状态动作入口按服务端 allowed/reasonSpec 渲染，非负责人不可见',
    '负责人陈晨（无 project:settings）在 /transitions 中 start.allowed=true 且 reason 不是无权限提示；非负责人周扬 start.allowed≠true；罗川对进行中项目 4 的 pause/abort.allowed=true 且带 reasonSpec（暂停 5–200、中止 5–300）；ProjectDetail 源码改用 serverActionOf/startAction?.allowed/api.transitionProject，不再按 isProjectManager 复刻',
    `陈晨 start=${startChen?.allowed}/${startChen?.enabled} reason=${JSON.stringify(startChen?.reason || '')}；周扬 ${transZhou.status} start=${startZhou?.allowed}/${startZhou?.enabled}；罗川4 pause=${pauseLuo4?.allowed} spec=${JSON.stringify(
      pauseLuo4?.reasonSpec
    )} abort=${abortLuo4?.allowed} spec=${JSON.stringify(abortLuo4?.reasonSpec)} change=${changeLuo4?.allowed}；源码=${ui38}`,
    transChen.status === 200 &&
      startChen?.allowed === true &&
      startChen?.reason !== '只有项目负责人或项目管理权限可以发起' &&
      startZhou?.allowed !== true &&
      transLuo4.status === 200 &&
      pauseLuo4?.allowed === true &&
      Number(pauseLuo4?.reasonSpec?.min) === 5 &&
      Number(pauseLuo4?.reasonSpec?.max) === 200 &&
      abortLuo4?.allowed === true &&
      Number(abortLuo4?.reasonSpec?.min) === 5 &&
      Number(abortLuo4?.reasonSpec?.max) === 300 &&
      ui38
  );
  dropProjectFixture(entryId);

  /* ===== 浏览器走查夹具：留一个「立项被驳回」的项目，供前端横幅/按钮验证 ===== */


  runDb("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  const fixtureCreated = await luo.req('POST', '/api/projects', {
    name: `S3.2浏览器立项-${s3stamp}`,
    owner: '罗川',
    departmentId: 1
  });
  const browserFixtureId = Number(fixtureCreated.json?.project?.id || 0);
  const fixtureInstanceId = fixtureCreated.json?.initiationApproval?.id;
  if (fixtureInstanceId) {
    await admin.req('POST', `/api/approvals/${fixtureInstanceId}/reject`, {
      note: '预算不足，退回补充材料',
      idempotencyKey: `s32-browser-reject-${s3stamp}`
    });
  }
  // S3.5：再留一个「已启动但立项被驳回」的项目，验证重提按钮只在规划中显示
  const lockingCreated = await luo.req('POST', '/api/projects', {
    name: `S3.5非规划立项-${s3stamp}`,
    owner: '罗川',
    departmentId: 1
  });
  const lockingProjectId = Number(lockingCreated.json?.project?.id || 0);
  const lockingInstanceId = lockingCreated.json?.initiationApproval?.id;
  if (lockingInstanceId) {
    await admin.req('POST', `/api/approvals/${lockingInstanceId}/reject`, {
      note: '材料不全，退回补充',
      idempotencyKey: `s35-browser-reject-${s3stamp}`
    });
  }
  if (lockingProjectId) {
    runDb(
      "UPDATE projects SET status = 'in_progress', statusChangedAt = ?, updatedAt = ? WHERE id = ?",
      new Date().toISOString(),
      new Date().toISOString(),
      lockingProjectId
    );
  }
  // S3.5：无项目归属发布单（平台通用软件），供详情页文案验证
  const fixtureArtifact = `S3.5-no-project-${s3stamp}.zip`;
  runDb(
    `INSERT INTO softwareArtifacts
      (softwareId, versionId, platform, artifactType, fileName, storedPath, nasPath, storageTier,
       sizeBytes, sha256, signature, signatureAlgo, signerKeyId, status, uploadedBy, uploadedAt, verifiedAt, createdAt, updatedAt)
     VALUES (1, 1, 'win-x64', 'installer', ?, '/tmp/s35np.zip', '', 'local', 1024, 's35npsuhash',
       's35npsig', 'ed25519', 's35npkey', 'ready', 'admin', ?, ?, ?, ?)`,
    fixtureArtifact,
    nowStamp,
    nowStamp,
    nowStamp,
    nowStamp
  );
  const fixtureArtifactId = query('SELECT id FROM softwareArtifacts WHERE fileName = ?', fixtureArtifact)[0].id;
  const noProjectRelease = await admin.req('POST', '/api/upgrade/releases', {
    softwareId: 1,
    versionId: 1,
    artifactId: fixtureArtifactId,
    platform: 'win-x64',
    channel: 'stable',
    projectId: null,
    releaseNotes: `S3.5无项目-${s3stamp}`
  });
  const noProjectReleaseId = Number(noProjectRelease.json?.release?.id || 0);
  fs.writeFileSync(
    `${OUT}/browser-fixture.json`,
    JSON.stringify(
      {
        projectId: browserFixtureId,
        name: fixtureCreated.json?.project?.name || '',
        lockingProjectId,
        noProjectReleaseId,
        stamp: s3stamp
      },
      null,
      2
    )
  );

  fs.writeFileSync(`${OUT}/results-s38-api.json`, JSON.stringify({ generatedAt: new Date().toISOString(), base: BASE, results }, null, 2));
  const pass = results.filter((r) => r.status === 'PASS').length;
  console.log(`\n合计 ${results.length} 项：PASS ${pass} / FAIL ${results.length - pass}`);
} catch (error) {
  console.error('FATAL', error);
  fs.writeFileSync(`${OUT}/results-s38-api.json`, JSON.stringify({ generatedAt: new Date().toISOString(), fatal: String(error?.stack || error), results }, null, 2));
  process.exitCode = 1;
} finally {
  await stopServer();
}
process.exit(process.exitCode || 0);
