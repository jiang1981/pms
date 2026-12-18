import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = '/workspace/pms-28ibeemc/s1-test';
const DATA = '/workspace/pms-28ibeemc/s1-runtime/data-old';
const DB = path.join(DATA, 'pms.db');
const OUT = '/workspace/pms-28ibeemc/s1-runtime';
const PORT = 3321;
const BASE = `http://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const rec = (id, area, title, expected, actual, status, note = '') => {
  results.push({ id, area, title, expected, actual, status, note });
  console.log(`${status.padEnd(5)} ${id} ${actual}${note ? ' | ' + note : ''}`);
};
const check = (id, area, title, expected, actual, ok, note = '') => rec(id, area, title, expected, actual, ok ? 'PASS' : 'FAIL', note);

/* ---------------- DB ---------------- */
const query = (sql, ...args) => {
  const db = new DatabaseSync(DB, { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
};
const runDb = (sql, ...args) => {
  const db = new DatabaseSync(DB);
  try { db.exec('PRAGMA busy_timeout = 5000;'); return db.prepare(sql).run(...args); } finally { db.close(); }
};

/* ---------------- 账号与登录 ---------------- */
const PWD_FILE = `${OUT}/passwords.json`;
let PWD = {};
try { PWD = JSON.parse(fs.readFileSync(PWD_FILE, 'utf8')); } catch { PWD = {}; }
const savePwd = () => fs.writeFileSync(PWD_FILE, JSON.stringify(PWD, null, 2));
const csvRows = fs.readFileSync(path.join(DATA, 'initial-credentials.csv'), 'utf8').split(/\r?\n/);
const CREDS = new Map();
for (const line of csvRows) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) CREDS.set(m[1], { username: m[2], password: m[3] });
}
const adminTxt = fs.readFileSync(path.join(DATA, 'initial-credentials-admin.txt'), 'utf8');
const adminUsername = /账号[：:]\s*(\S+)/.exec(adminTxt)[1];
const adminInitial = /初始密码[：:]\s*(\S+)/.exec(adminTxt)[1];
CREDS.set('admin', { username: adminUsername, password: adminInitial });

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
async function login(name, usernameOverride, passwordOverride) {
  const cred = usernameOverride ? { username: usernameOverride, password: passwordOverride } : CREDS.get(name);
  const candidates = [PWD[name], cred.password, `${cred.password}z`, `${cred.password}zz`].filter(Boolean);
  const s = new Session();
  let r = null;
  let pwd = candidates[0];
  for (const candidate of candidates) {
    r = await s.req('POST', '/api/auth/login', { username: cred.username, password: candidate });
    if (r.status === 200) { pwd = candidate; break; }
    if (r.status === 429) throw new Error(`登录限流 ${name}`);
  }
  if (!r || r.status !== 200) throw new Error(`登录失败 ${name}: ${r?.status} ${JSON.stringify(r?.json)}`);
  if (r.json?.user?.mustChangePassword) {
    const next = `${pwd}z`;
    const ch = await s.req('POST', '/api/auth/change-password', { currentPassword: pwd, newPassword: next });
    if (ch.status !== 200) throw new Error(`改密失败 ${name}`);
    pwd = next;
  }
  PWD[name] = pwd;
  savePwd();
  sessions.set(name, s);
  return s;
}
async function as(name) {
  if (sessions.has(name)) return sessions.get(name);
  return login(name);
}

/* ---------------- 服务生命周期 ---------------- */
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

/* ---------------- 快照 ---------------- */
const normRow = (row) => ({
  key: row.key,
  parentKey: row.parentKey || null,
  label: row.label,
  path: row.path || null,
  icon: row.icon || null,
  groupKey: row.groupKey || null,
  sortOrder: Number(row.sortOrder),
  permissionKeys: Array.isArray(row.permissionKeys) ? JSON.stringify(row.permissionKeys) : String(row.permissionKeys || ''),
  permissionMode: row.permissionMode || 'any',
  visible: Boolean(row.visible),
  status: row.status || 'active',
  type: row.type || null
});
async function menuSnapshot() {
  const r = await (await as('admin')).req('GET', '/api/system/menus');
  if (r.status !== 200) throw new Error(`菜单快照失败 ${r.status}`);
  return r.json.items.map(normRow).sort((a, b) => a.key.localeCompare(b.key));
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
let exitCode = 0;
try {
  spawnServer();
  await waitHealth();

  /* 登录并固定账号 */
  const admin = await as('admin');
  await as('罗川');
  await as('周扬');
  await as('沈悦');

  /* ===== MIG：旧库升级与幂等 ===== */
  const oldSnapshot = JSON.parse(fs.readFileSync(`${OUT}/old-db-snapshot.json`, 'utf8'));
  const systemMenus = await admin.req('GET', '/api/system/menus');
  const menuRows = systemMenus.json.items;
  const byKey = new Map(menuRows.map((row) => [row.key, row]));
  const retired = ['projects', 'project-board', 'upgrade', 'team', 'team-cockpit', 'team-health', 'department-reports'];
  const retireBad = retired.filter((key) => !byKey.has(key) || Number(byKey.get(key).visible) !== 0);
  check(
    'MIG-1',
    '迁移',
    '旧入口行保留且 visible=0',
    '7 个旧入口行仍在、visible=false',
    `rows=${retired.filter((key) => byKey.has(key)).length}/7; bad=${retireBad.join(',') || '无'}`,
    retireBad.length === 0
  );

  const oldCockpit = byKey.get('team-cockpit');
  const oldBoard = byKey.get('project-board');
  check(
    'MIG-2',
    '迁移',
    '管理员改过的旧菜单名称/排序不被迁移覆盖',
    '旧库审计改名与排序保留',
    `cockpit.label=${oldCockpit?.label}; board.label=${oldBoard?.label}; board.sortOrder=${oldBoard?.sortOrder}`,
    oldCockpit?.label === '驾驶舱（旧库审计）' && oldBoard?.label === '部门看板（旧库审计）' && Number(oldBoard?.sortOrder) === 99
  );

  const currentRoleMenus = query('SELECT rm.roleId, m.key AS menuKey FROM roleMenus rm JOIN menus m ON m.id = rm.menuId');
  const currentBindings = new Set(currentRoleMenus.map((r) => `${r.roleId}|${r.menuKey}`));
  const lostBindings = oldSnapshot.roleMenus.filter((r) => !currentBindings.has(`${r.roleId}|${r.menuKey}`));
  check(
    'MIG-3',
    '迁移',
    'roleMenus 旧绑定不断链',
    '旧库全部角色-菜单绑定仍存在',
    `old=${oldSnapshot.roleMenus.length} current=${currentRoleMenus.length} lost=${lostBindings.length}`,
    lostBindings.length === 0,
    lostBindings.slice(0, 5).map((r) => `${r.roleKey}→${r.menuKey}`).join(',')
  );

  const audits = query("SELECT id,action,entityType,entityId,target FROM systemAuditLogs WHERE action='update_menu' ORDER BY id");
  const auditIntact =
    audits.length >= oldSnapshot.audits.length &&
    oldSnapshot.audits.every((old) => audits.some((row) => Number(row.entityId) === Number(old.entityId) && row.target === old.target));
  const auditTargetsResolve = audits.every((row) => menuRows.some((menu) => Number(menu.id) === Number(row.entityId)));
  check(
    'MIG-4',
    '迁移',
    '审计数据不断链',
    '旧 update_menu 审计仍在且 entityId 可解析到保留行',
    `audits=${audits.length}/${oldSnapshot.audits.length} resolve=${auditTargetsResolve}`,
    auditIntact && auditTargetsResolve,
    audits.map((a) => `${a.entityId}:${a.target}`).join(' | ')
  );

  /* ===== IA：新信息架构与权限可见性 ===== */
  const adminMenus = await (await as('admin')).req('GET', '/api/menus');
  const roots = adminMenus.json.menus;
  const rootLabels = roots.map((n) => n.label);
  const rootOrders = roots.map((n) => Number(n.sortOrder));
  check(
    'IA-1',
    '新 IA',
    '一级菜单顺序与分组',
    '我的工作/需求/项目/交付/经营（部门）/报告/系统，按 sortOrder 升序',
    `labels=${rootLabels.join('/')} orders=${rootOrders.join(',')}`,
    JSON.stringify(rootLabels) === JSON.stringify(['我的工作', '需求', '项目', '交付', '经营（部门）', '报告', '系统']) &&
      JSON.stringify(rootOrders) === JSON.stringify([...rootOrders].sort((a, b) => a - b))
  );

  const allNodes = flatten(roots);
  const keys = allNodes.map((n) => n.key);
  const stillVisible = ['projects', 'project-board', 'upgrade', 'team', 'team-cockpit', 'team-health', 'department-reports'].filter((k) => keys.includes(k));
  const delivery = roots.find((n) => n.key === 'delivery');
  const reports = roots.find((n) => n.key === 'reports');
  const operations = roots.find((n) => n.key === 'operations');
  const system = roots.find((n) => n.key === 'system');
  const deliveryLabels = (delivery?.children || []).map((n) => n.label);
  const deliveryOrders = (delivery?.children || []).map((n) => Number(n.sortOrder));
  const canonicalDelivery = ['问题', '上位机软件', '升级发布', '升级设备', '覆盖看板'];
  check(
    'IA-2',
    '新 IA',
    '交付/报告/经营分组内容',
    '交付 5 项、报告 3 项、经营为单入口、系统含组织与成员',
    `delivery=${deliveryLabels.join('/')}; reports=${(reports?.children || []).map((n) => n.label).join('/')}; ops.children=${operations?.children?.length}; system.members=${system?.children?.some((n) => n.key === 'team-members' && n.label === '组织与成员')}`,
    deliveryLabels.length === 5 &&
      new Set(deliveryLabels).size === 5 &&
      canonicalDelivery.every((label) => deliveryLabels.includes(label)) &&
      JSON.stringify((reports?.children || []).map((n) => n.label)) === JSON.stringify(['日报', '周报', '日报审阅']) &&
      operations?.path === '/operations' &&
      (operations?.children || []).length === 0 &&
      system?.children?.some((n) => n.key === 'team-members' && n.label === '组织与成员') &&
      stillVisible.length === 0,
    stillVisible.length ? `旧入口仍下发=${stillVisible.join(',')}` : ''
  );
  const ordered = deliveryOrders.every((value, index, arr) => index === 0 || arr[index - 1] <= value);
  const uniqueOrder = new Set(deliveryOrders).size === deliveryOrders.length;
  rec(
    'IA-2b',
    '新 IA',
    '升级库交付子项顺序与组内排序',
    '交付子项按设计顺序，且组内 sortOrder 唯一递增',
    `order=${deliveryLabels.join('/')} sortOrders=${deliveryOrders.join(',')}`,
    JSON.stringify(deliveryLabels) === JSON.stringify(canonicalDelivery) && uniqueOrder && ordered ? 'PASS' : 'FAIL',
    'S0 旧库升级后 upgrade-* 的 sortOrder 仍为旧值 10/20/30，未按新分组迁移为 30/40/50'
  );

  const luoMenus = await (await as('罗川')).req('GET', '/api/menus');
  const zhouMenus = await (await as('周扬')).req('GET', '/api/menus');
  const shenMenus = await (await as('沈悦')).req('GET', '/api/menus');
  const rootOf = (r) => (r.json?.menus || []).map((n) => n.label);
  const delChildren = (r) => ((r.json?.menus || []).find((n) => n.key === 'delivery')?.children || []).map((n) => n.label);
  check(
    'IA-3',
    '新 IA',
    '菜单可见性按权限过滤',
    '罗川有经营；周扬/沈悦无经营；交付子项随 upgrade:view 收敛',
    `罗川=${rootOf(luoMenus).includes('经营（部门）')}; 周扬=${rootOf(zhouMenus).includes('经营（部门）')}; 沈悦=${rootOf(shenMenus).includes('经营（部门）')}; 罗川交付=${delChildren(luoMenus).length}; 周扬交付=${delChildren(zhouMenus).length}; 沈悦交付=${delChildren(shenMenus).join('/')}`,
    rootOf(luoMenus).includes('经营（部门）') &&
      !rootOf(zhouMenus).includes('经营（部门）') &&
      !rootOf(shenMenus).includes('经营（部门）') &&
      delChildren(luoMenus).length === 5 &&
      delChildren(zhouMenus).length === 5 &&
      JSON.stringify(delChildren(shenMenus)) === JSON.stringify(['问题', '上位机软件']) &&
      (luoMenus.json?.menus || []).length > 0 &&
      (zhouMenus.json?.menus || []).length > 0 &&
      (shenMenus.json?.menus || []).length > 0
  );

  /* 自定义审批角色：只有 project:change:decide + workbench:view */
  const roleKey = `s1-approver-${Date.now()}`;
  const roleRes = await (await as('admin')).req('POST', '/api/system/roles', {
    key: roleKey,
    label: `S1 审批角色${String(Date.now()).slice(-5)}`,
    dataScope: 'project',
    permissions: ['project:change:decide', 'workbench:view']
  });
  const roleId = roleRes.json?.role?.id;
  const userName = `S1审批${String(Date.now()).slice(-5)}`;
  const userRes = roleId
    ? await (await as('admin')).req('POST', '/api/system/users', { name: userName, roleId })
    : { status: 0, json: {} };
  let approverUsername = userRes.json?.user?.username;
  let approverPassword = userRes.json?.initialPassword;
  let approverMenus = null;
  if (userRes.status === 201) {
    CREDS.set(userName, { username: approverUsername, password: approverPassword });
    await login(userName, approverUsername, approverPassword);
    approverMenus = await (await as(userName)).req('GET', '/api/menus');
    approverPassword = PWD[userName];
    fs.writeFileSync(`${OUT}/approver-account.json`, JSON.stringify({ name: userName, username: approverUsername, password: approverPassword, roleKey }, null, 2));
  }
  check(
    'IA-4',
    '新 IA',
    '仅审批权限的角色可见经营入口',
    '新角色 roleMenus 生效，/api/menus 含经营（部门）',
    `role=${roleRes.status} roleMenus>0=${(roleRes.json?.role?.id ? query('SELECT COUNT(*) c FROM roleMenus WHERE roleId=?', roleId)[0].c : 0)} user=${userRes.status} menus=${(approverMenus?.json?.menus || []).length} ops=${(approverMenus?.json?.menus || []).some((n) => n.key === 'operations')}`,
    roleRes.status === 201 && userRes.status === 201 && (approverMenus?.json?.menus || []).some((n) => n.key === 'operations')
  );

  const n1 = await menuSnapshot();
  await restart();
  const n2 = await menuSnapshot();
  await restart();
  const n3 = await menuSnapshot();
  const d12 = diffSnapshots(n1, n2);
  const d23 = diffSnapshots(n2, n3);
  check(
    'MIG-5',
    '迁移',
    '连续两次重启菜单字段零变化',
    '两次重启后所有菜单字段完全一致',
    `diff1=${d12.length} diff2=${d23.length}`,
    d12.length === 0 && d23.length === 0,
    [...d12, ...d23].slice(0, 8).join(' | ')
  );

  /* 管理员改名/排序 + 重启 */
  const software = n3.find((row) => row.key === 'software');
  const softwareId = Number(byKey.get('software').id);
  const patched = await (await as('admin')).req('PATCH', `/api/system/menus/${softwareId}`, {
    label: '上位机软件（管理员改名）',
    sortOrder: 25
  });
  await restart();
  const afterRename = await menuSnapshot();
  const sw = afterRename.find((row) => row.key === 'software');
  const issuesRow = afterRename.find((row) => row.key === 'issues');
  await restart();
  const afterSecond = await menuSnapshot();
  const sw2 = afterSecond.find((row) => row.key === 'software');
  check(
    'MIG-6',
    '迁移',
    '管理员改名/改排序后在重启中保留',
    'label 与 sortOrder 保持管理员值，未改字段继续跟随新 IA，二次重启不变',
    `patch=${patched.status}; label=${sw?.label}; sort=${sw?.sortOrder}; parent=${sw?.parentKey}; issues=${issuesRow?.label}/${issuesRow?.sortOrder}/${issuesRow?.parentKey}; second=${sw2?.label}/${sw2?.sortOrder}`,
    patched.status === 200 &&
      sw?.label === '上位机软件（管理员改名）' &&
      Number(sw?.sortOrder) === 25 &&
      sw?.parentKey === 'delivery' &&
      issuesRow?.label === '问题' &&
      Number(issuesRow?.sortOrder) === 10 &&
      issuesRow?.parentKey === 'delivery' &&
      sw2?.label === '上位机软件（管理员改名）' &&
      Number(sw2?.sortOrder) === 25
  );

  /* ===== R-1：驳回必须填写原因 ===== */
  const pid = Number(query("SELECT id FROM projects WHERE code='PM-2026-002'")[0].id);
  const stamp = new Date().toISOString();
  const tempReject = runDb(
    "INSERT INTO tempTaskRequests (projectId,title,reason,estimateHours,assignee,status,appliedAt) VALUES (?,?,?,?,?,'pending',?)",
    pid, 'S1-API临时任务-驳回', 'R1 驳回校验', 4, '陈晨', stamp
  );
  const tempApprove = runDb(
    "INSERT INTO tempTaskRequests (projectId,title,reason,estimateHours,assignee,status,appliedAt) VALUES (?,?,?,?,?,'pending',?)",
    pid, 'S1-API临时任务-通过', 'R1 通过校验', 4, '陈晨', stamp
  );
  const baseReject = runDb(
    "INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual',?,?,?,'pending',?,?)",
    pid, 'S1-API基线变更-驳回', 100, 110, '陈晨', stamp
  );
  const baseApprove = runDb(
    "INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual',?,?,?,'pending',?,?)",
    pid, 'S1-API基线变更-通过', 100, 112, '陈晨', stamp
  );
  const luoSession = await as('罗川');
  const tEmpty = await luoSession.req('POST', `/api/temp-tasks/${tempReject.lastInsertRowid}/decision`, { result: 'rejected', note: '' });
  const tBlank = await luoSession.req('POST', `/api/temp-tasks/${tempReject.lastInsertRowid}/decision`, { result: 'rejected', note: '   ' });
  const tMissing = await luoSession.req('POST', `/api/temp-tasks/${tempReject.lastInsertRowid}/decision`, { result: 'rejected' });
  const tMsg = tEmpty.json?.message || tEmpty.json?.error || '';
  check(
    'R1-1',
    'R-1',
    '临时任务驳回空/空白 note 返回 400',
    '空串、空白、缺省均 400，并提示需要原因',
    `empty=${tEmpty.status}; blank=${tBlank.status}; missing=${tMissing.status}; msg=${tMsg}`,
    [tEmpty, tBlank, tMissing].every((r) => r.status === 400) && /驳回临时任务需要填写原因/.test(tMsg)
  );
  const tOk = await luoSession.req('POST', `/api/temp-tasks/${tempReject.lastInsertRowid}/decision`, { result: 'rejected', note: '计划外工作已排期' });
  const tempStatus = query('SELECT status FROM tempTaskRequests WHERE id=?', Number(tempReject.lastInsertRowid))[0]?.status;
  check(
    'R1-2',
    'R-1',
    '临时任务填写原因后可驳回',
    '200 且库状态 rejected',
    `${tOk.status}/${tempStatus}`,
    tOk.status === 200 && tempStatus === 'rejected'
  );
  const bEmpty = await luoSession.req('POST', `/api/baseline-changes/${baseReject.lastInsertRowid}/decision`, { result: 'rejected', note: '' });
  const bBlank = await luoSession.req('POST', `/api/baseline-changes/${baseReject.lastInsertRowid}/decision`, { result: 'rejected', note: ' \n\t ' });
  const bMissing = await luoSession.req('POST', `/api/baseline-changes/${baseReject.lastInsertRowid}/decision`, { result: 'rejected' });
  const bMsg = bEmpty.json?.message || bEmpty.json?.error || '';
  check(
    'R1-3',
    'R-1',
    '基线变更驳回空/空白 note 返回 400',
    '空串、空白、缺省均 400，并提示需要原因',
    `empty=${bEmpty.status}; blank=${bBlank.status}; missing=${bMissing.status}; msg=${bMsg}`,
    [bEmpty, bBlank, bMissing].every((r) => r.status === 400) && /驳回基线变更需要填写原因/.test(bMsg)
  );
  const bOk = await luoSession.req('POST', `/api/baseline-changes/${baseReject.lastInsertRowid}/decision`, { result: 'rejected', note: '需求范围未变更' });
  const baseStatus = query('SELECT status FROM baselineChanges WHERE id=?', Number(baseReject.lastInsertRowid))[0]?.status;
  check(
    'R1-4',
    'R-1',
    '基线变更填写原因后可驳回',
    '200 且库状态 rejected',
    `${bOk.status}/${baseStatus}`,
    bOk.status === 200 && baseStatus === 'rejected'
  );
  const tApprove = await luoSession.req('POST', `/api/temp-tasks/${tempApprove.lastInsertRowid}/decision`, { result: 'approved' });
  const bApprove = await luoSession.req('POST', `/api/baseline-changes/${baseApprove.lastInsertRowid}/decision`, { result: 'approved' });
  check(
    'R1-5',
    'R-1',
    '通过审批仍允许不填意见（未被过度校验）',
    '临时任务与基线变更通过均 200',
    `temp=${tApprove.status}; base=${bApprove.status}`,
    tApprove.status === 200 && bApprove.status === 200
  );

  /* ===== REG：项目组合指标与数据范围 ===== */
  const boardRes = await luoSession.req('GET', '/api/board/departments/1');
  const board = boardRes.json;
  const metrics = board?.metrics || {};
  const metricKeys = ['projects', 'onTimeRate', 'risk', 'progress', 'milestones', 'checkins', 'issues', 'acceptance', 'statusUpdate', 'tasks', 'generatedAt', 'window', 'basis', 'freshness'];
  const missingKeys = metricKeys.filter((key) => !(key in metrics));
  check(
    'REG-1',
    '回归',
    '项目组合指标完整',
    '项目/风险/进度/里程碑/点检/Issue/验收/任务/周状态指标齐全',
    `status=${boardRes.status}; missing=${missingKeys.join(',') || '无'}`,
    boardRes.status === 200 && missingKeys.length === 0
  );

  const projectList = await luoSession.req('GET', '/api/projects?departmentId=1&page=1&size=100');
  const projectItems = projectList.json?.items || projectList.json?.projects || [];
  const projectTotal = Number(projectList.json?.meta?.total ?? projectItems.length);
  const statusSum = ['planning', 'in_progress', 'on_hold', 'completed', 'aborted'].reduce((sum, key) => sum + Number(metrics.projects?.[key] || 0), 0);
  const levelOf = (h) => (typeof h === 'string' ? h : h?.level || h?.tone || '');
  const redYellow = projectItems.filter((item) => ['red', 'yellow'].includes(levelOf(item.health))).length;
  check(
    'REG-2',
    '回归',
    '项目组合汇总与项目列表接口一致',
    '项目总数一致、状态计数求和一致、风险项目数一致',
    `listStatus=${projectList.status}; board.total=${metrics.projects?.total} list.total=${projectTotal} statusSum=${statusSum} board.risk=${Number(metrics.risk?.red || 0) + Number(metrics.risk?.yellow || 0)} list.risk=${redYellow}`,
    Number(metrics.projects?.total) === projectTotal && statusSum === projectTotal && Number(metrics.risk?.red || 0) + Number(metrics.risk?.yellow || 0) === redYellow,
    `healthSample=${JSON.stringify(projectItems[0]?.health)}`
  );

  const issueList = await luoSession.req('GET', '/api/issues?departmentId=1&page=1&size=500');
  const issueItems = issueList.json?.issues || issueList.json?.items || [];
  const activeCount = issueItems.filter((i) => ['open', 'in_progress', 'reopened'].includes(i.status)).length;
  const openCount = issueItems.filter((i) => i.status === 'open').length;
  check(
    'REG-3',
    '回归',
    '项目组合 Issue 汇总与 Issue 列表一致',
    '活跃 Issue 数与 open 数与列表接口一致',
    `list=${issueItems.length} active=${activeCount} open=${openCount}; board.active=${metrics.issues?.active} open=${metrics.issues?.open}`,
    Number(metrics.issues?.active) === activeCount && Number(metrics.issues?.open) === openCount
  );

  const dept2Board = await luoSession.req('GET', '/api/board/departments/2');
  const dept2Projects = await luoSession.req('GET', '/api/projects?departmentId=2');
  const boardCodes = (board?.lanes || []).flatMap((lane) => (lane.items || []).map((item) => item.code));
  check(
    'REG-4',
    '回归',
    '项目组合仍按 dataScope 收敛',
    '罗川查 dept2 看板与项目筛选均 403；dept1 看板不含 dept2 项目',
    `board2=${dept2Board.status}/${dept2Board.json?.code}; projects2=${dept2Projects.status}/${dept2Projects.json?.code}; dept2ProjectInLanes=${boardCodes.includes('PM-2026-003')}`,
    dept2Board.status === 403 &&
      /DEPARTMENT_FORBIDDEN|BOARD_FORBIDDEN/.test(dept2Board.json?.code || '') &&
      dept2Projects.status === 403 &&
      dept2Projects.json?.code === 'DEPARTMENT_FORBIDDEN' &&
      !boardCodes.includes('PM-2026-003') &&
      board?.scope?.dataScope === 'department'
  );

  fs.writeFileSync(`${OUT}/results-s1-api.json`, JSON.stringify(results, null, 2));
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nS1 API 完成 ${results.length} 条，PASS ${pass} / FAIL ${fail}`);
  if (fail) exitCode = 1;
} catch (error) {
  console.error('VERIFY ERROR:', error.message);
  exitCode = 2;
} finally {
  await stopServer();
}
process.exit(exitCode);
