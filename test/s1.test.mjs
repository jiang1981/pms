import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { legacyOperationsTarget } from '../src/lib/legacy-redirect.ts';

/**
 * S1 收敛回归：
 * - 经营（部门）/ 交付 / 报告 三个一级分组落地，四个部门级旧入口不再下发（行保留）
 * - 一级排序交错渲染的数据前提：根节点按 sortOrder 升序返回
 * - 菜单种子字段级幂等迁移：管理员改过的名称不被覆盖，未改过的结构字段跟随新 IA
 * - R-1：临时任务 / 基线变更驳回空 note 返回 400
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_S1_TEST_PORT || 3502);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-s1-'));

let child = null;
const accounts = new Map();

function storeCookies(response, session) {
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = raw.split(';')[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!value) session.cookies.delete(name);
    else session.cookies.set(name, value);
  }
  const csrf = session.cookies.get('pms_csrf');
  if (csrf) session.csrf = csrf;
}

async function request(pathname, { method = 'GET', body, session } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (session) {
    const cookie = [...session.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    if (cookie) headers.cookie = cookie;
    if (!['GET', 'HEAD'].includes(method) && session.csrf) headers['x-pms-csrf'] = session.csrf;
  }
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (session) storeCookies(response, session);
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

async function loginSession(username, password) {
  const attempt = async (pwd) => {
    const session = { cookies: new Map(), csrf: '' };
    const response = await request('/api/auth/login', { method: 'POST', body: { username, password: pwd }, session });
    return { response, session, pwd };
  };
  let result = await attempt(password);
  if (result.response.status !== 200) result = await attempt(`${password}z`);
  assert.equal(result.response.status, 200, `登录失败：${username} ${JSON.stringify(result.response.json)}`);
  let effective = result.pwd;
  if (result.response.json.user.mustChangePassword) {
    const next = `${effective}z`;
    const changed = await request('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: effective, newPassword: next },
      session: result.session
    });
    assert.equal(changed.status, 200, `首登改密失败：${username}`);
    effective = next;
  }
  return { session: result.session, password: effective };
}

async function sessionOf(name) {
  const account = accounts.get(name);
  assert.ok(account, `缺少账号 ${name}`);
  if (!account.session) {
    const logged = await loginSession(account.username, account.password);
    account.session = logged.session;
    account.password = logged.password;
  }
  return account.session;
}

async function apiAs(name, pathname, options = {}) {
  const session = await sessionOf(name);
  return request(pathname, { ...options, session });
}

/** 导出 CSV 等文本响应：带会话 Cookie，不做 JSON 解析 */
async function textAs(name, pathname) {
  const session = await sessionOf(name);
  const cookie = [...session.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  const response = await fetch(`${BASE}${pathname}`, { headers: cookie ? { cookie } : {} });
  return { status: response.status, text: await response.text() };
}

function parseCredentialFile(file) {
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const matched = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
    if (matched) rows.push({ name: matched[1], username: matched[2], password: matched[3] });
  }
  return rows;
}

async function withSql(sql, { readOnly = false } = {}) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  const file = path.join(DATA_DIR, 'pms.db');
  if (DatabaseSync) {
    const conn = new DatabaseSync(file, readOnly ? { readOnly: true } : {});
    try {
      if (readOnly) return conn.prepare(sql).all();
      conn.exec('PRAGMA busy_timeout = 5000;');
      conn.exec(sql);
      return [];
    } finally {
      conn.close();
    }
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(file);
  try {
    if (readOnly) return conn.all(sql);
    conn.exec(sql);
    return [];
  } finally {
    conn.close();
  }
}

const querySql = (sql) => withSql(sql, { readOnly: true });
const execSql = (sql) => withSql(sql);

async function waitForHealth(timeoutMs = 60000) {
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

function spawnServer() {
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PMS_DATA_DIR: DATA_DIR,
      PMS_AUTH_MODE: 'session',
      PMS_TRUSTED_CIDRS: '',
      PMS_INITIAL_PASSWORD_MODE: 'random',
      PMS_APPROVAL_SCAN_MS: '3600000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume();
  child.stderr.resume();
}

async function restartServer() {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  // 会话在重启后失效，重新登录
  for (const account of accounts.values()) account.session = null;
  spawnServer();
  await waitForHealth();
}

function flatten(nodes) {
  return nodes.flatMap((node) => [node, ...flatten(node.children || [])]);
}

test.before(async () => {
  spawnServer();
  await waitForHealth();
  const admin = fs.readFileSync(path.join(DATA_DIR, 'initial-credentials-admin.txt'), 'utf8');
  const matched = admin.match(/初始密码[：:]\s*(\S+)/);
  assert.ok(matched, '未能解析管理员初始密码');
  accounts.set('admin', { username: 'admin', password: matched[1] });
  for (const row of parseCredentialFile(path.join(DATA_DIR, 'initial-credentials.csv'))) {
    accounts.set(row.name, { username: row.username, password: row.password });
  }
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
});

test('S1-1：一级菜单按 sortOrder 交错下发，四个部门级旧入口不再出现', async () => {
  const response = await apiAs('admin', '/api/menus');
  assert.equal(response.status, 200);
  const roots = response.json.menus;
  const rootLabels = roots.map((node) => node.label);
  assert.deepEqual(rootLabels, ['我的工作', '需求', '项目', '问题', '日报', '交付', '报告', '经营（部门）', '系统']);

  // 一级排序必须是升序，前端据此把直达项与分组交错渲染
  const orders = roots.map((node) => Number(node.sortOrder));
  assert.deepEqual(orders, [...orders].sort((left, right) => left - right), '一级菜单应按 sortOrder 升序下发');
  assert.equal(new Set(orders).size, orders.length, `一级 sortOrder 出现重复：${orders.join('/')}`);

  // 开发/测试的高频入口：问题、日报必须是一级直达项，不能收进折叠分组
  for (const key of ['issues', 'daily']) {
    const node = roots.find((item) => item.key === key);
    assert.ok(node, `${key} 应是一级菜单项`);
    assert.equal(node.parentKey, null, `${key} 不应挂在分组下`);
    assert.equal(node.children.length, 0);
  }
  assert.equal(roots.find((node) => node.key === 'issues').path, '/issues');
  assert.equal(roots.find((node) => node.key === 'daily').path, '/daily-reports');

  const nodes = flatten(roots);
  const keys = nodes.map((node) => node.key);
  for (const retired of ['projects', 'project-board', 'upgrade', 'team', 'team-cockpit', 'team-health', 'department-reports']) {
    assert.equal(keys.includes(retired), false, `旧入口仍在菜单树里：${retired}`);
  }

  const delivery = roots.find((node) => node.key === 'delivery');
  assert.deepEqual(
    delivery.children.map((child) => child.label),
    ['上位机软件', '升级发布', '升级设备', '覆盖看板']
  );
  const reports = roots.find((node) => node.key === 'reports');
  assert.deepEqual(reports.children.map((child) => child.label), ['周报', '日报审阅']);

  const operations = roots.find((node) => node.key === 'operations');
  assert.equal(operations.path, '/operations');
  assert.equal(operations.children.length, 0, '经营（部门）是一个入口 + 页签，不再占四个一级项');

  // 26 → 21：与架构报告 §8.4「约 18 项」的方向一致，剩余 3 项留给页面级页签合并
  assert.equal(nodes.length, 21, `菜单项应为 21 个，实际 ${nodes.length}：${keys.join(',')}`);

  const settings = roots.find((node) => node.key === 'system');
  assert.ok(
    settings.children.some((child) => child.key === 'team-members' && child.label === '组织与成员'),
    '团队成员应收口到系统 → 组织与成员'
  );
});

test('S1-2：已有库里的旧入口行保留但 visible=0，管理员菜单页仍可追溯', async () => {
  // 全新库不会创建已下线入口；这里模拟 S1 之前的老库：旧行存在且仍可见
  const stamp = '2026-12-01T00:00:00.000Z';
  await execSql(`
    INSERT INTO menus (key, parentKey, label, path, icon, groupKey, sortOrder, permissionKeys, permissionMode, visible, createdAt, updatedAt)
    VALUES
      ('projects', NULL, '项目', NULL, 'FolderKanban', 'main', 20, '[]', 'any', 1, '${stamp}', '${stamp}'),
      ('project-board', 'projects', '部门看板', '/board', 'Gauge', 'main', 20, '[]', 'any', 1, '${stamp}', '${stamp}'),
      ('team', NULL, '团队', NULL, 'UsersRound', 'main', 80, '[]', 'any', 1, '${stamp}', '${stamp}'),
      ('team-cockpit', 'team', '驾驶舱', '/team/cockpit', 'Gauge', 'main', 10, '[]', 'any', 1, '${stamp}', '${stamp}'),
      ('team-health', 'team', '健康与负荷', '/team/health', 'HeartPulse', 'main', 20, '[]', 'any', 1, '${stamp}', '${stamp}'),
      ('department-reports', NULL, '部门视图', '/reports/department', 'Users', 'main', 46, '[]', 'any', 1, '${stamp}', '${stamp}'),
      ('upgrade', NULL, '升级', NULL, 'Rocket', 'main', 65, '[]', 'any', 1, '${stamp}', '${stamp}')
    ON CONFLICT(key) DO UPDATE SET visible = 1, parentKey = excluded.parentKey, sortOrder = excluded.sortOrder;
  `);
  await restartServer();

  const response = await apiAs('admin', '/api/system/menus');
  assert.equal(response.status, 200);
  const rows = response.json.items;
  for (const key of ['projects', 'project-board', 'upgrade', 'team', 'team-cockpit', 'team-health', 'department-reports']) {
    const row = rows.find((item) => item.key === key);
    assert.ok(row, `下线入口的行被删除，历史审计会断链：${key}`);
    assert.equal(row.visible, false, `下线入口仍可见：${key}`);
  }

  // 隐藏的行不参与下发与角色授权
  const tree = (await apiAs('admin', '/api/menus')).json.menus;
  const keys = flatten(tree).map((node) => node.key);
  for (const key of ['project-board', 'team-cockpit', 'team-health', 'department-reports']) {
    assert.equal(keys.includes(key), false, `下线入口仍然下发：${key}`);
  }
});

test('S1-3：种子字段级迁移——结构跟随新 IA，管理员改过的名称不被覆盖，且可重复执行', async () => {
  // 还原成 S1 之前的种子状态：issues 完全等于旧值；software 只被管理员改过名称
  await execSql(`
    UPDATE menus SET parentKey = NULL, label = 'Issue', path = '/issues', icon = 'CircleAlert', groupKey = 'main', sortOrder = 50
    WHERE key = 'issues';
    UPDATE menus SET parentKey = NULL, label = '上位机（管理员改名）', sortOrder = 60
    WHERE key = 'software';
  `);

  await restartServer();
  const menus = await apiAs('admin', '/api/system/menus');
  const rows = menus.json.items;
  const issues = rows.find((row) => row.key === 'issues');
  assert.equal(issues.parentKey, null, '问题应为一级直达项，S1 的交付子项形态应被迁移');
  assert.equal(issues.label, '问题', '未被改过的名称应更新为目标命名');
  assert.equal(Number(issues.sortOrder), 40, '问题的一级排序应迁移到 40');

  const software = rows.find((row) => row.key === 'software');
  assert.equal(software.label, '上位机（管理员改名）', '管理员改过的名称不得被种子覆盖');
  assert.equal(software.parentKey, 'delivery', '没改过的父级仍应迁移');
  assert.equal(Number(software.sortOrder), 10, '交付组首位排序应迁移到 10');

  // 二次启动幂等：迁移不产生新的变动
  await restartServer();
  const again = (await apiAs('admin', '/api/system/menus')).json.items;
  const pick = (list) =>
    list
      .filter((row) => ['issues', 'software'].includes(row.key))
      .map((row) => `${row.key}:${row.parentKey}:${row.label}:${row.sortOrder}`)
      .sort();
  assert.deepEqual(pick(again), pick(rows), '二次启动不得再次改写菜单');
});

test('S1-4：临时任务与基线变更驳回必须填写原因（空 note 返回 400）', async () => {
  const stamp = new Date().toISOString();
  const projectId = Number((await querySql("SELECT id FROM projects WHERE code = 'PM-2026-002'"))[0].id);
  await execSql(`
    INSERT INTO tempTaskRequests (projectId, title, reason, estimateHours, assignee, status, appliedAt)
    VALUES (${projectId}, 'S1 临时任务', '驳回校验', 4, '陈晨', 'pending', '${stamp}');
    INSERT INTO baselineChanges (projectId, source, reason, bacBefore, bacAfter, status, applicant, appliedAt)
    VALUES (${projectId}, 'manual', 'S1 基线变更', 100, 110, 'pending', '陈晨', '${stamp}');
  `);

  const tempRow = (await querySql("SELECT id FROM tempTaskRequests WHERE title = 'S1 临时任务'"))[0];
  const emptyTemp = await apiAs('罗川', `/api/temp-tasks/${tempRow.id}/decision`, {
    method: 'POST',
    body: { result: 'rejected', note: '   ' }
  });
  assert.equal(emptyTemp.status, 400, JSON.stringify(emptyTemp.json));

  const rejectedTemp = await apiAs('罗川', `/api/temp-tasks/${tempRow.id}/decision`, {
    method: 'POST',
    body: { result: 'rejected', note: '计划外工作已排期' }
  });
  assert.equal(rejectedTemp.status, 200, JSON.stringify(rejectedTemp.json));
  assert.equal(rejectedTemp.json.status, 'rejected');

  const changeRow = (await querySql("SELECT id FROM baselineChanges WHERE reason = 'S1 基线变更'"))[0];
  const emptyChange = await apiAs('罗川', `/api/baseline-changes/${changeRow.id}/decision`, {
    method: 'POST',
    body: { result: 'rejected' }
  });
  assert.equal(emptyChange.status, 400, JSON.stringify(emptyChange.json));

  const rejectedChange = await apiAs('罗川', `/api/baseline-changes/${changeRow.id}/decision`, {
    method: 'POST',
    body: { result: 'rejected', note: '需求范围未变更' }
  });
  assert.equal(rejectedChange.status, 200, JSON.stringify(rejectedChange.json));
  assert.equal(rejectedChange.json.status, 'rejected');
});

test('S1-5：升级库迁移后「交付」子项 sortOrder 唯一且递增，与全新库一致', async () => {
  // 还原成 S1 之前的种子值：四个升级/软件子项都留在旧分组、旧排序上
  await execSql(`
    UPDATE menus SET parentKey = NULL, label = 'Issue', sortOrder = 50 WHERE key = 'issues';
    UPDATE menus SET parentKey = NULL, label = '上位机', sortOrder = 60 WHERE key = 'software';
    UPDATE menus SET parentKey = 'upgrade', sortOrder = 10 WHERE key = 'upgrade-releases';
    UPDATE menus SET parentKey = 'upgrade', sortOrder = 20 WHERE key = 'upgrade-devices';
    UPDATE menus SET parentKey = 'upgrade', sortOrder = 30 WHERE key = 'upgrade-coverage';
    INSERT INTO menus (key, parentKey, label, path, icon, groupKey, sortOrder, permissionKeys, permissionMode, visible, createdAt, updatedAt)
    VALUES ('upgrade', NULL, '升级', NULL, 'Rocket', 'main', 65, '[]', 'any', 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
    ON CONFLICT(key) DO UPDATE SET visible = 1, parentKey = NULL, sortOrder = 65;
  `);

  await restartServer();
  const rows = (await apiAs('admin', '/api/system/menus')).json.items;
  const children = rows
    .filter((row) => row.parentKey === 'delivery')
    .sort((left, right) => Number(left.sortOrder) - Number(right.sortOrder));

  assert.deepEqual(
    children.map((row) => row.label),
    ['上位机软件', '升级发布', '升级设备', '覆盖看板'],
    '升级库迁移后交付组顺序应与全新库一致'
  );
  const orders = children.map((row) => Number(row.sortOrder));
  assert.equal(new Set(orders).size, orders.length, `交付组 sortOrder 出现重复：${orders.join('/')}`);
  for (let index = 1; index < orders.length; index += 1) {
    assert.ok(orders[index] > orders[index - 1], `交付组 sortOrder 未递增：${orders.join('/')}`);
  }

  // 与全新库种子对齐：交付组内应为 10/20/30/40
  assert.deepEqual(orders, [10, 20, 30, 40]);
});

test('S1-6：交付子项排序仍尊重管理员改动，只迁移未改过的旧值', async () => {
  // 管理员把「覆盖看板」拖到最前：6 已不是旧种子值，不应被改回 40
  await execSql(`
    UPDATE menus SET parentKey = 'upgrade', sortOrder = 6 WHERE key = 'upgrade-coverage';
    UPDATE menus SET parentKey = 'upgrade', sortOrder = 20 WHERE key = 'upgrade-devices';
  `);
  await restartServer();
  const rows = (await apiAs('admin', '/api/system/menus')).json.items;
  const coverage = rows.find((row) => row.key === 'upgrade-coverage');
  const devices = rows.find((row) => row.key === 'upgrade-devices');
  assert.equal(Number(coverage.sortOrder), 6, '管理员改过的排序不得被迁移覆盖');
  assert.equal(coverage.parentKey, 'delivery', '父级仍应跟随新 IA');
  assert.equal(Number(devices.sortOrder), 30, '未改过的排序照常迁移');
});

test('S1-7：S1 落地库迁移到 S1.1——问题/日报提为直达项，旧 legacy 值数组也能识别', async () => {
  // 还原成 S1.0 种子形态（问题在交付组内、日报在报告组内、经营/报告仍是旧一级排序）
  await execSql(`
    UPDATE menus SET parentKey = 'delivery', label = '问题', sortOrder = 10 WHERE key = 'issues';
    UPDATE menus SET parentKey = 'reports', label = '日报', sortOrder = 10 WHERE key = 'daily';
    UPDATE menus SET sortOrder = 60 WHERE key = 'reports';
    UPDATE menus SET sortOrder = 50 WHERE key = 'operations';
    UPDATE menus SET sortOrder = 70 WHERE key = 'notifications';
  `);

  await restartServer();
  const rows = (await apiAs('admin', '/api/system/menus')).json.items;
  const pick = (key) => rows.find((row) => row.key === key);

  assert.equal(pick('issues').parentKey, null, 'S1 的交付子项问题应升为一级直达项');
  assert.equal(Number(pick('issues').sortOrder), 40);
  assert.equal(pick('daily').parentKey, null, 'S1 的报告子项日报应升为一级直达项');
  assert.equal(Number(pick('daily').sortOrder), 50);
  assert.equal(Number(pick('reports').sortOrder), 70);
  assert.equal(Number(pick('operations').sortOrder), 80);
  assert.equal(Number(pick('notifications').sortOrder), 85);

  // 二次启动幂等：已是新值后不再改动
  await restartServer();
  const again = (await apiAs('admin', '/api/system/menus')).json.items;
  const signature = (list) =>
    ['issues', 'daily', 'reports', 'operations', 'notifications']
      .map((key) => {
        const row = list.find((item) => item.key === key);
        return `${key}:${row.parentKey}:${row.sortOrder}`;
      })
      .join('|');
  assert.equal(signature(again), signature(rows), '二次启动不得再次改写菜单');
});

async function departmentByName(name) {
  const rows = await querySql('SELECT id, name FROM departments ORDER BY id');
  const row = rows.find((item) => item.name === name);
  assert.ok(row, `缺少部门 ${name}`);
  return { id: Number(row.id), name: row.name };
}

test('S1-8：departmentId 在驾驶舱 / 健康与负荷 / 人员与报表 / CSV 同口径生效', async () => {
  const workDept = await departmentByName('工控软件室');
  const otherDept = await departmentByName('综合管理室');

  // 驾驶舱：所选部门 + includeSub=0 时 scope 精确到该部门
  const cockpit = await apiAs('admin', `/api/team/cockpit?departmentId=${workDept.id}&includeSub=0`);
  assert.equal(cockpit.status, 200);
  assert.equal(cockpit.json.scope.department.id, workDept.id);
  assert.equal(cockpit.json.scope.department.name, workDept.name);
  assert.deepEqual(cockpit.json.scope.departmentIds, [workDept.id]);
  assert.equal(cockpit.json.scope.includeSub, false);

  // 泳道 / 经营总览 / 驾驶舱项目数同源
  const board = await apiAs('admin', `/api/board/departments/${workDept.id}?includeSub=0`);
  assert.equal(board.status, 200);
  const laneTotal = board.json.lanes.reduce((sum, lane) => sum + lane.count, 0);
  assert.equal(laneTotal, board.json.metrics.projects.total, '泳道合计应与看板指标一致');
  assert.equal(
    cockpit.json.management.projects.total,
    board.json.metrics.projects.total,
    '驾驶舱经营总览项目数应与部门看板同口径'
  );

  // 两个部门的驾驶舱项目数互补，且等于全量
  const cockpitOther = await apiAs('admin', `/api/team/cockpit?departmentId=${otherDept.id}&includeSub=0`);
  const cockpitAll = await apiAs('admin', '/api/team/cockpit');
  assert.equal(
    cockpit.json.management.projects.total + cockpitOther.json.management.projects.total,
    cockpitAll.json.management.projects.total,
    '按部门拆分的项目数应与全量一致'
  );

  // 健康与负荷：管理视图只返回所选部门的项目，两个部门结果不同
  const healthWork = await apiAs('admin', `/api/management/overview?departmentId=${workDept.id}&includeSub=0`);
  const healthOther = await apiAs('admin', `/api/management/overview?departmentId=${otherDept.id}&includeSub=0`);
  assert.equal(healthWork.status, 200);
  const workIds = healthWork.json.health.projects.map((row) => Number(row.projectId));
  const otherIds = healthOther.json.health.projects.map((row) => Number(row.projectId));
  const deptProjectIds = (await querySql(`SELECT id FROM projects WHERE departmentId = ${workDept.id}`)).map((row) =>
    Number(row.id)
  );
  assert.ok(workIds.every((id) => deptProjectIds.includes(id)), '健康矩阵只能包含所选部门的项目');
  assert.notDeepEqual(workIds, otherIds, '切换部门后健康矩阵内容必须变化');

  // 资源负荷同样按部门收敛：工控软件室成员不应出现在综合管理室口径里
  const resources = await apiAs('admin', `/api/management/resources?departmentId=${workDept.id}&includeSub=0`);
  const resourcesOther = await apiAs('admin', `/api/management/resources?departmentId=${otherDept.id}&includeSub=0`);
  assert.equal(resources.status, 200);
  const workMembers = resources.json.members.map((row) => row.userName);
  const otherMembers = resourcesOther.json.members.map((row) => row.userName);
  assert.notDeepEqual(workMembers, otherMembers, '切换部门后资源负荷必须变化');

  // 人员与报表：页头部门与应报人跟随所选部门
  const summaryWork = await apiAs(
    'admin',
    `/api/daily-reports/department-summary?departmentId=${workDept.id}&includeSub=0`
  );
  const summaryOther = await apiAs(
    'admin',
    `/api/daily-reports/department-summary?departmentId=${otherDept.id}&includeSub=0`
  );
  assert.equal(summaryWork.status, 200);
  assert.equal(summaryWork.json.department.id, workDept.id);
  assert.equal(summaryWork.json.department.name, workDept.name);
  assert.equal(summaryOther.json.department.name, otherDept.name);
  assert.ok(
    summaryWork.json.people.every((person) => Number(person.departmentId) === workDept.id),
    '应报人只能是所选部门的账号'
  );
  const workPeople = new Set(summaryWork.json.people.map((person) => person.name));
  assert.ok(
    summaryOther.json.people.every((person) => !workPeople.has(person.name)),
    '两个部门的应报人集合不应重叠'
  );

  // 应报 / 未交 同口径：驾驶舱 reports 段与人员与报表共用 dailyScope 分母，名单不跨部门
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  for (const [dept, cockpitResponse, summaryResponse] of [
    [workDept, cockpit, summaryWork],
    [otherDept, cockpitOther, summaryOther]
  ]) {
    const expectedNames = new Set(summaryResponse.json.people.map((person) => person.name));
    const reports = cockpitResponse.json.management.reports;
    assert.ok(reports.writers > 0, `${dept.name} 应报人数不应为空`);
    assert.equal(
      reports.writers,
      summaryResponse.json.summary.people,
      `${dept.name} 驾驶舱应报人数应与人员与报表一致`
    );
    assert.equal(
      cockpitResponse.json.scope.reporters,
      summaryResponse.json.summary.people,
      `${dept.name} 驾驶舱 scope.reporters 应与应报人数一致`
    );
    const deptUserNames = new Set(
      (
        await querySql(
          `SELECT name FROM systemUsers WHERE departmentId = ${dept.id} AND status = 'active'`
        )
      ).map((row) => row.name)
    );
    for (const name of reports.missing) {
      assert.ok(expectedNames.has(name), `${dept.name} 的未交名单混入了非应报人：${name}`);
      assert.ok(deptUserNames.has(name), `${dept.name} 的未交名单混入了别部门成员：${name}`);
    }
    // 未交人数 = 应报人 - 今日已交（同一分母），不能超过应报人数
    const submittedNames = new Set(
      (
        await querySql(
          `SELECT DISTINCT author FROM dailyReports
           WHERE reportDate = '${today}' AND status = 'submitted'`
        )
      )
        .map((row) => row.author)
        .filter((author) => expectedNames.has(author))
    );
    assert.equal(
      reports.missing.length,
      reports.writers - submittedNames.size,
      `${dept.name} 未交人数应等于应报人减去今日已交`
    );
  }
  const cockpitUi = fs.readFileSync(path.join(ROOT, 'src/components/ManagementCockpit.tsx'), 'utf8');
  assert.match(cockpitUi, /\{ metric: '今日未交日报人数', value: reports\.missing\.length \}/, '指标 CSV 的未交人数应与本期结论同源');
  assert.match(cockpitUi, /`\$\{reports\.submitted\}\/\$\{reports\.writers\}`/, '指标 CSV 的应交分母应与应报人数同源');

  // CSV 同 scope：指标 CSV 的项目数 = 驾驶舱项目数，日报 CSV 只含所选部门
  const metricsCsv = await textAs(
    'admin',
    `/api/board/departments/${workDept.id}/export?type=metrics&includeSub=0`
  );
  assert.equal(metricsCsv.status, 200);
  assert.match(
    metricsCsv.text,
    new RegExp(`projects\\.total,项目数,${cockpit.json.management.projects.total},`),
    '指标 CSV 的项目数应与驾驶舱一致'
  );
  const dailyCsv = await textAs(
    'admin',
    `/api/daily-reports/export?departmentId=${workDept.id}&includeSub=0`
  );
  assert.equal(dailyCsv.status, 200);
  const dataLines = dailyCsv.text.replace(/^\uFEFF/, '').split('\n').slice(1).filter(Boolean);
  assert.ok(
    dataLines.every((line) => line.split(',')[2] === workDept.name),
    '部门日报 CSV 只能包含所选部门的记录'
  );
});

test('S1-9：部门档位越权请求其他部门返回 403', async () => {
  const workDept = await departmentByName('工控软件室');
  const otherDept = await departmentByName('综合管理室');

  // 罗川：团队管理，dataScope=department，主部门为工控软件室
  const ownCockpit = await apiAs('罗川', `/api/team/cockpit?departmentId=${workDept.id}`);
  assert.equal(ownCockpit.status, 200, '本部门参数应放行');

  for (const pathname of [
    `/api/team/cockpit?departmentId=${otherDept.id}`,
    `/api/management/overview?departmentId=${otherDept.id}`,
    `/api/management/resources?departmentId=${otherDept.id}`,
    `/api/management/effort-mix?departmentId=${otherDept.id}`,
    `/api/management/data-quality?departmentId=${otherDept.id}`,
    `/api/management/changes-risks?departmentId=${otherDept.id}`,
    `/api/daily-reports/department-summary?departmentId=${otherDept.id}`
  ]) {
    const response = await apiAs('罗川', pathname);
    assert.equal(response.status, 403, `${pathname} 应拒绝越权部门`);
    assert.equal(response.json?.code, 'DEPARTMENT_FORBIDDEN', `${pathname} 应返回 DEPARTMENT_FORBIDDEN`);
  }
});

test('S1-10：旧地址重定向透传 query（驾驶舱 / 健康 / 部门视图）', () => {
  const query = '?departmentId=1&includeSub=0&view=weekly';
  const routes = [
    ['/team/cockpit', '/operations/portfolio'],
    ['/team/health', '/operations/health'],
    ['/reports/department', '/operations/people']
  ];
  for (const [from, to] of routes) {
    assert.equal(legacyOperationsTarget(from, query), `${to}${query}`, `${from} 的 query 必须完整保留`);
    // 尾斜杠书签同样透传
    assert.equal(legacyOperationsTarget(`${from}/`, query), `${to}${query}`);
    // 无 query 时回到干净的默认入口
    assert.equal(legacyOperationsTarget(from, ''), to);
  }
  assert.equal(legacyOperationsTarget('/board', query), null, '看板旧路由由 LegacyBoard 自行处理');

  // 三条旧路由必须都走同一透传实现，不能再写死丢掉 query 的地址
  const app = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  assert.match(app, /path="team\/cockpit" element=\{<LegacyCockpit \/>\}/);
  assert.match(app, /path="team\/health" element=\{<LegacyTeamHealth \/>\}/);
  assert.match(app, /path="reports\/department" element=\{<LegacyDepartmentView \/>\}/);
  assert.doesNotMatch(
    app,
    /to="\/operations\/(portfolio|health|people)"/,
    '旧路由不得写死不透传 query 的新地址'
  );
});

