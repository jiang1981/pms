import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * S3a 功能缺陷与数据治理回归（对应架构报告 I6 / D4 / D5 / I8 与看板任务风险口径）：
 * - 项目→软件深链统一 `?project=`，版本不再被带成「脱离项目」的入口；
 * - 升级门禁默认拦截无项目归属的发布（upgradeRequireProject=1）；
 * - 立项审批流启用后，需求转项目立即产生审批单且可按业务实体回查；
 * - 看板逾期/阻塞任务改用与 rollup 同源的派生确认进度，不再被未回填的镜像列放大。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_S3_TEST_PORT || 3505);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-s3-'));
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');

let child = null;
let session = null;

function storeCookies(response, target) {
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = raw.split(';')[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!value) target.cookies.delete(name);
    else target.cookies.set(name, value);
  }
  const csrf = target.cookies.get('pms_csrf');
  if (csrf) target.csrf = csrf;
}

async function request(pathname, { method = 'GET', body, target = session } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (target) {
    const cookie = [...target.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    if (cookie) headers.cookie = cookie;
    if (!['GET', 'HEAD'].includes(method) && target.csrf) headers['x-pms-csrf'] = target.csrf;
  }
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  if (target) storeCookies(response, target);
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

async function api(pathname, options = {}) {
  return request(pathname, options);
}

async function openDatabase() {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  const file = path.join(DATA_DIR, 'pms.db');
  if (DatabaseSync) {
    const conn = new DatabaseSync(file);
    return {
      all: (sql) => conn.prepare(sql).all(),
      exec: (sql) => conn.exec(sql),
      close: () => conn.close()
    };
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(file);
  return {
    all: (sql) => conn.all(sql),
    exec: (sql) => conn.exec(sql),
    close: () => conn.close()
  };
}

async function querySql(sql) {
  const conn = await openDatabase();
  try {
    return conn.all(sql);
  } finally {
    conn.close();
  }
}

async function execSql(sql) {
  const conn = await openDatabase();
  try {
    conn.exec('PRAGMA busy_timeout = 5000;');
    conn.exec(sql);
  } finally {
    conn.close();
  }
}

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

let adminPasswordCache = '';

async function loginAdmin() {
  const adminFile = path.join(DATA_DIR, 'initial-credentials-admin.txt');
  const matched = fs.readFileSync(adminFile, 'utf8').match(/初始密码[：:]\s*(\S+)/);
  assert.ok(matched, '未能解析管理员初始密码');
  let password = adminPasswordCache || matched[1];
  session = { cookies: new Map(), csrf: '' };
  let response = await request('/api/auth/login', {
    method: 'POST',
    body: { username: 'admin', password },
    target: session
  });
  if (response.status !== 200 && password !== `${matched[1]}z`) {
    password = `${matched[1]}z`;
    response = await request('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password },
      target: session
    });
  }
  assert.equal(response.status, 200, `管理员登录失败：${JSON.stringify(response.json)}`);
  if (response.json.user.mustChangePassword) {
    password = `${password}z`;
    const changed = await request('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: matched[1], newPassword: password },
      target: session
    });
    assert.equal(changed.status, 200, '管理员首登改密失败');
  }
  adminPasswordCache = password;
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
      PMS_INITIAL_PASSWORD_MODE: 'random',
      PMS_APPROVAL_SCAN_MS: '3600000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume();
  child.stderr.resume();
  await waitForHealth();
  await loginAdmin();
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
});

test('S3A-1：项目→软件深链统一 ?project=，文案空格与门禁默认阈值不回退', () => {
  const detail = read('src/pages/ProjectDetail.tsx');
  assert.doesNotMatch(detail, /software\?projectId=/, '深链参数必须与软件页读取的 ?project= 一致');
  assert.match(detail, /\/software\?project=\$\{project\.id\}&projectName=/);

  const software = read('src/pages/Software.tsx');
  assert.match(software, /searchParams\.get\('project'\)/);

  const health = read('src/pages/TeamHealth.tsx');
  assert.doesNotMatch(health, /近\{overview\.data\.dataQuality\.windowDays\}/);
  assert.match(health, /近 \{overview\.data\.dataQuality\.windowDays\} 个工作日提交率/);

  const gate = read('server/upgrade-gate.js');
  // S3.2：契约 §7 规则 4——默认仅告警放行，严格模式（配置=1）才拦截
  assert.match(gate, /upgradeRequireProject', '0'/, '无项目归属默认只告警');
  assert.match(read('server/p5-migration.js'), /upgradeRequireProject: '0'/);
  assert.match(
    read('server/work-progress.js'),
    /upgradeRequireProject: 0/,
    '必须进入 DEFAULT_CONFIG 才能被 PUT /api/config 修改'
  );
});

test('S3A-2：看板逾期/阻塞任务按派生确认进度计数，不被未回填镜像列放大', async () => {
  const [{ id: adminId, name: adminName, departmentId }] = await querySql(
    `SELECT u.id, u.name, u.departmentId FROM systemUsers u
      WHERE u.roleId = (SELECT id FROM systemRoles WHERE key = 'admin') LIMIT 1`
  );
  assert.ok(adminId, '缺少管理员账号');
  assert.ok(departmentId, '管理员缺少部门，无法筛看板');

  const stamp = Date.now();
  const name = `S3A口径校验-${stamp}`;
  const created = await api('/api/projects', {
    method: 'POST',
    body: { name, owner: adminName, departmentId: Number(departmentId) }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);

  // 叶子任务 1：已验收但镜像列为 0（旧口径会误判为逾期）
  // 叶子任务 2：真实逾期（未验收、剩余工时仍在）
  // 叶子任务 3：阻塞
  await execSql(`
    UPDATE tasks SET dueDate = '2020-01-01', bacHours = 8, estimateDays = 1, acHours = 0,
      remainingHours = 8, selfProgress = 0, confirmedProgress = 0, acceptanceStatus = 'none',
      status = 'doing', blocked = 0
    WHERE projectId = ${projectId} AND sortOrder IN (1, 2);
    UPDATE tasks SET acHours = 8, remainingHours = 0, selfProgress = 100, confirmedProgress = 0,
      acceptanceStatus = 'approved', status = 'done'
    WHERE projectId = ${projectId} AND sortOrder = 1;
    UPDATE tasks SET blocked = 1 WHERE projectId = ${projectId} AND sortOrder = 3;
  `);

  const board = await api(
    `/api/board/departments/${Number(departmentId)}?includeSub=0&q=${encodeURIComponent(name)}`
  );
  assert.equal(board.status, 200, JSON.stringify(board.json));
  assert.equal(board.json.metrics.projects.total, 1, '筛选后只应命中本次创建的项目');
  assert.deepEqual(
    board.json.metrics.tasks,
    { overdue: 1, blocked: 1 },
    '已验收任务不得再计入逾期；只有真实未完成且过期的任务才算逾期'
  );
});

test('S3A-3：立项审批流启用后，需求转项目即产生审批单且可按业务实体回查', async () => {
  const [{ name: adminName }] = await querySql(
    "SELECT name FROM systemUsers WHERE roleId = (SELECT id FROM systemRoles WHERE key = 'admin') LIMIT 1"
  );
  assert.ok(adminName, '缺少管理员姓名');

  // 需求：先建草稿再置为「评审通过且由管理员给出结论」，模拟真实转项目入口的资格
  const stamp = Date.now();
  const requirement = await api('/api/requirements', {
    method: 'POST',
    body: { title: `S3A立项需求-${stamp}`, draft: true }
  });
  assert.equal(requirement.status, 201, JSON.stringify(requirement.json));
  const requirementId = Number(requirement.json.requirement.id);
  await execSql(
    `UPDATE requirements SET status = 'approved', reviewer = '${adminName}',
       reviewedAt = '${new Date().toISOString()}' WHERE id = ${requirementId}`
  );

  // 启用立项审批流（节点由目录迁移预置）
  await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");

  const created = await api('/api/projects', {
    method: 'POST',
    body: { name: `S3A立项项目-${stamp}`, requirementId, owner: adminName }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);
  assert.ok(created.json.initiationApproval, '流程启用时项目创建必须同时产生立项审批单');
  assert.equal(created.json.initiationApproval.status, 'running');
  assert.equal(created.json.initiationApproval.flowKey, 'projectInitiation');
  assert.equal(created.json.initiationApproval.bizType, 'project');
  assert.equal(created.json.initiationApproval.bizId, projectId);

  const byBusiness = await api(`/api/approvals/by-business/project/${projectId}`);
  assert.equal(byBusiness.status, 200, JSON.stringify(byBusiness.json));
  assert.equal(
    byBusiness.json.running?.id,
    created.json.initiationApproval.id,
    '审批单必须能从项目详情按业务实体一路下钻到同一实例'
  );
  assert.ok(
    byBusiness.json.items.some((item) => item.id === created.json.initiationApproval.id),
    '业务实体下的审批清单应包含该立项实例'
  );

  // 恢复流程开关：后续用例创建项目不应再被运行中的立项审批拦住启动
  await execSql("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
});

/* ------------------------------ S3b 权限 ------------------------------ */

function seededCredentials() {
  const file = path.join(DATA_DIR, 'initial-credentials.csv');
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const map = new Map();
  for (const line of lines) {
    const matched = line.match(/^"([^"]*)","([^"]*)","([^"]*)"/);
    if (matched) map.set(matched[1], { username: matched[2], password: matched[3] });
  }
  return map;
}

let credentials = null;
const passwordCache = new Map();

async function loginAs(name) {
  credentials ??= seededCredentials();
  const credential = credentials.get(name);
  assert.ok(credential, `缺少账号 ${name} 的凭据`);
  const attempt = async (password) => {
    session = { cookies: new Map(), csrf: '' };
    const response = await request('/api/auth/login', {
      method: 'POST',
      body: { username: credential.username, password },
      target: session
    });
    return response;
  };
  let password = passwordCache.get(name) || credential.password;
  let response = await attempt(password);
  if (response.status !== 200 && password !== `${credential.password}z`) {
    // 首登强制改密后的密码是「初始密码 + z」
    password = `${credential.password}z`;
    response = await attempt(password);
  }
  assert.equal(response.status, 200, `${name} 登录失败：${JSON.stringify(response.json)}`);
  if (response.json.user.mustChangePassword) {
    const next = `${password}z`;
    const changed = await request('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: password, newPassword: next },
      target: session
    });
    assert.equal(changed.status, 200, `${name} 首登改密失败：${JSON.stringify(changed.json)}`);
    password = next;
  }
  passwordCache.set(name, password);
}

/** 临时切到指定成员身份执行，结束后恢复管理员会话对象 */
async function withUser(name, run) {
  const snapshot = session;
  await loginAs(name);
  try {
    return await run();
  } finally {
    session = snapshot;
  }
}

function flattenMenus(nodes) {
  const out = [];
  for (const node of nodes || []) {
    out.push(node);
    out.push(...flattenMenus(node.children));
  }
  return out;
}

test('S3B-1：项目负责人能力集——测试工程师担任负责人也能改设置、发起启动确认、建一级任务', async () => {
  const testers = await querySql(
    `SELECT u.id, u.name, u.departmentId FROM systemUsers u
       JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'tester' AND u.status = 'active' ORDER BY u.id`
  );
  assert.ok(testers.length >= 2, '需要至少两名测试工程师用于「负责人 / 非负责人」对照');
  const owner = testers[0];
  const other = testers[1];

  const name = `S3B负责人-${Date.now()}`;
  const created = await api('/api/projects', {
    method: 'POST',
    body: { name, owner: owner.name, departmentId: Number(owner.departmentId) }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);

  // 越权断言：把另一名测试加入项目成员（可见），但其没有 project:task，建任务必须 403
  const added = await api(`/api/projects/${projectId}/members`, {
    method: 'POST',
    body: { userName: other.name, role: 'member' }
  });
  assert.equal(added.status, 201, JSON.stringify(added.json));
  const denied = await withUser(other.name, () =>
    api(`/api/projects/${projectId}/tasks`, { method: 'POST', body: { title: '越权任务' } })
  );
  assert.equal(denied.status, 403, JSON.stringify(denied.json));

  const allowed = await withUser(owner.name, async () => ({
    launch: await api(`/api/projects/${projectId}/launch-check`),
    task: await api(`/api/projects/${projectId}/tasks`, { method: 'POST', body: { title: '负责人自建任务' } }),
    patched: await api(`/api/projects/${projectId}`, {
      method: 'PATCH',
      body: { description: '负责人可改项目设置' }
    })
  }));
  assert.equal(allowed.launch.status, 200, JSON.stringify(allowed.launch.json));
  assert.ok([200, 201].includes(allowed.task.status), JSON.stringify(allowed.task.json));
  assert.equal(allowed.patched.status, 200, JSON.stringify(allowed.patched.json));
});

test('S3B-2：部门周报要求部门档——involved 用户不能借 scope=department 扩大可见集', async () => {
  const denied = await withUser('陈晨', () => api('/api/weekly-reports?scope=department'));
  assert.equal(denied.status, 403, JSON.stringify(denied.json));

  // 即使额外授予 weekly:viewDept，involved 档也不能借部门口径扩大可见集（服务层兜底断言）
  await execSql("UPDATE systemUsers SET extraPermissions = '[\"weekly:viewDept\"]' WHERE name = '陈晨'");
  const scoped = await withUser('陈晨', () => api('/api/weekly-reports?scope=department'));
  assert.equal(scoped.status, 403, JSON.stringify(scoped.json));
  assert.equal(scoped.json.code, 'WEEKLY_FORBIDDEN');
  await execSql("UPDATE systemUsers SET extraPermissions = '[]' WHERE name = '陈晨'");

  const allowed = await withUser('罗川', () => api('/api/weekly-reports?scope=department'));
  assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
  assert.ok(allowed.json.items, '部门负责人应拿到部门周报列表');
});

test('S3B-3：日报审阅菜单与路由守卫使用同一组权限键', async () => {
  const developer = await withUser('陈晨', () => api('/api/menus'));
  assert.equal(developer.status, 200);
  // S3.2：开发/测试担任项目负责人时仍需审阅入口，菜单与守卫必须一致
  assert.ok(
    flattenMenus(developer.json.menus).some((node) => node.key === 'reviews'),
    'project:task 岗位需要日报审阅入口（空队列由页面空态解释）'
  );

  const manager = await withUser('罗川', () => api('/api/menus'));
  assert.equal(manager.status, 200);
  assert.ok(
    flattenMenus(manager.json.menus).some((node) => node.key === 'reviews'),
    '部门负责人需要日报审阅入口'
  );

  const menuLine = read('server/menus.js').split('\n').find((line) => line.includes("key: 'reviews'"));
  assert.ok(menuLine, '缺少 reviews 菜单定义');
  for (const key of ['daily:viewAll', 'daily:viewDept', 'project:task']) {
    assert.ok(menuLine.includes(`'${key}'`), `菜单权限键缺少 ${key}`);
    assert.ok(read('src/App.tsx').includes(`'${key}'`), `路由守卫权限键缺少 ${key}`);
  }
});

test('S3B-4：升级域有角色承载——部门负责人可见发布/设备/覆盖，开发者只读', async () => {
  const roles = await api('/api/system/roles');
  assert.equal(roles.status, 200, JSON.stringify(roles.json));
  const list = roles.json.roles || roles.json.items || [];
  const byKey = new Map(list.map((role) => [role.key, role]));
  for (const permission of ['upgrade:view', 'upgrade:release', 'upgrade:device']) {
    assert.ok(byKey.get('teamManager').permissions.includes(permission), `团队管理缺少 ${permission}`);
    assert.ok(byKey.get('admin').permissions.includes(permission), `管理员缺少 ${permission}`);
  }
  assert.ok(byKey.get('developer').permissions.includes('upgrade:view'), '开发者应能查看升级域');
  assert.ok(!byKey.get('developer').permissions.includes('upgrade:release'), '开发者不应能发起升级发布');

  const managerMenus = await withUser('罗川', () => api('/api/menus'));
  const keys = flattenMenus(managerMenus.json.menus).map((node) => node.key);
  for (const key of ['upgrade-releases', 'upgrade-devices', 'upgrade-coverage']) {
    assert.ok(keys.includes(key), `部门负责人菜单缺少 ${key}`);
  }
});

test('S3B-5：部门负责人单一真相源 managerId——改负责人后点检待办同步，lead 不再回写', async () => {
  const departments = await querySql("SELECT id, name, managerId, lead FROM departments WHERE name LIKE '%工控%' LIMIT 1");
  assert.equal(departments.length, 1, '缺少演示部门');
  const department = departments[0];
  const shao = await querySql("SELECT id FROM systemUsers WHERE name = '邵宁' LIMIT 1");
  assert.equal(shao.length, 1, '缺少账号 邵宁');

  const patched = await api(`/api/team/departments/${Number(department.id)}`, {
    method: 'PATCH',
    body: { name: department.name, lead: '邵宁' }
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));

  const [after] = await querySql(
    `SELECT managerId, lead FROM departments WHERE id = ${Number(department.id)}`
  );
  assert.equal(Number(after.managerId), Number(shao[0].id), '旧字段 lead 提交后必须落到 managerId');
  assert.equal(after.lead, '邵宁', 'S3.2：lead 作为兼容镜像与 managerId 同步回写');

  const shaoWorkbench = await withUser('邵宁', () => api('/api/workbench'));
  const luoWorkbench = await withUser('罗川', () => api('/api/workbench'));
  const sourceOf = (payload) => (payload.json.sources || []).find((item) => item.key === 'dept_checkin');
  assert.notEqual(sourceOf(shaoWorkbench)?.status, 'disabled', '新负责人应收到双周点检待办');
  assert.equal(sourceOf(luoWorkbench)?.status, 'disabled', '旧负责人不应再收到点检待办');

  // 恢复原负责人，避免影响同文件后续断言
  const restored = await api(`/api/team/departments/${Number(department.id)}`, {
    method: 'PATCH',
    body: { name: department.name, lead: department.lead }
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.json));
});

/* ------------------------------ S3c UI 打磨 ------------------------------ */

test('S3C-1：指标卡统一到共享 MetricCard（看板与人员报表同一实现）', () => {
  const board = read('src/pages/Board.tsx');
  assert.match(board, /import MetricCard from '\.\.\/components\/ui\/MetricCard'/);
  assert.doesNotMatch(board, /function MetricCard\(/, '看板不得再保留局部指标卡实现');
  assert.match(board, /<MetricCard label="/, '看板口径断言依赖的调用点必须保留');

  const department = read('src/pages/DepartmentReports.tsx');
  assert.match(department, /import MetricCard from '\.\.\/components\/ui\/MetricCard'/);
  assert.match(department, /variant="plain"/);

  const shared = read('src/components/ui/MetricCard.tsx');
  assert.match(shared, /ⓘ 口径/, '口径说明必须常驻可展开，不依赖原生 title');
});

test('S3C-2：看板命名、部门周报入口与「发布」语义收敛', () => {
  const projects = read('src/pages/Projects.tsx');
  assert.match(projects, /项目视图/);
  assert.doesNotMatch(projects, /> 看板</, '项目页不再使用与部门看板相同的「看板」一词');

  const weekly = read('src/pages/WeeklyReports.tsx');
  assert.doesNotMatch(weekly, /\['department', deptLabel\]/, '部门周报入口只在经营（部门）保留一个');

  const constants = read('src/lib/constants.ts');
  assert.match(constants, /pending: \{ label: '待生效'/);
  assert.match(constants, /published: \{ label: '已生效'/);

  const software = read('src/pages/Software.tsx');
  assert.doesNotMatch(software, /label: '待发布'/);
  assert.match(software, /升级发布（现场部署）/);

  const releases = read('src/pages/UpgradeReleases.tsx');
  assert.match(releases, /升级发布/, '「发布」一词只留给升级发布');
});

test('S3C-3：需求默认评审链去人名，原始评审时间不被变更覆盖', async () => {
  const steps = await querySql("SELECT stepKey, defaultReviewers FROM systemFlowSteps WHERE flowKey = 'requirement'");
  assert.ok(steps.length > 0, '需求审批流应有默认节点');
  for (const step of steps) {
    assert.equal(step.defaultReviewers, '[]', `节点 ${step.stepKey} 仍内置默认评审人`);
  }

  const source = read('server/flow-config.js');
  assert.doesNotMatch(source, /defaultReviewers: \['(周扬|顾行)'\]/, '需求默认链不得内置具体姓名');

  const index = read('server/index.js');
  assert.match(index, /reviewedAt = COALESCE\(reviewedAt, \?\)/, '变更通过不得覆盖首次评审时间');
});

test('S3.1-1：驾驶舱与旧工作台的「项目视图」落到 /projects?view=board', () => {
  const cockpit = read('src/components/ManagementCockpit.tsx');
  assert.match(cockpit, /navigate\('\/projects\?view=board'\)/, '驾驶舱项目视图需直接打开看板视图');
  assert.doesNotMatch(cockpit, /navigate\('\/projects'\)/);

  const dashboard = read('src/pages/Dashboard.tsx');
  assert.match(dashboard, /to: '\/projects\?view=board'/, '旧工作台项目视图需落到看板视图');
  assert.doesNotMatch(dashboard, /to: '\/projects', label: '项目视图'/);

  const projects = read('src/pages/Projects.tsx');
  assert.match(projects, /params\.get\('view'\) === 'board' \? 'board' : 'list'/, '项目页需识别 view=board 并切到看板页签');
});

test('S3.1-2：软件状态统一为「待生效/已生效」，水印、徽标、版本行同词', () => {
  const index = read('server/index.js');
  assert.doesNotMatch(index, /label: '待发布'/);
  assert.doesNotMatch(index, /label: '已发布'/);
  assert.match(index, /pending: \{ label: '待生效'/);
  assert.match(index, /published: \{ label: '已生效'/);
  assert.match(index, /released: \{ label: '已生效'/, '版本行状态需与软件列表同词');

  const constants = read('src/lib/constants.ts');
  assert.match(constants, /released: \{ label: '已生效'/);
  assert.doesNotMatch(constants, /SOFTWARE_VERSION_STATUS_META[\s\S]*?released: \{ label: '已发布'/, '版本状态不得再用「已发布」');

  const detail = read('src/pages/SoftwareDetail.tsx');
  assert.match(detail, /software\.statusMeta\.label/, '水印取统一状态文案');
  assert.match(detail, /最近生效于/);
  assert.doesNotMatch(detail, /最近发布于/);
  assert.doesNotMatch(detail, /全部通过即可发布到现场/, '描述需用生效语义，发布只留给升级发布');
});

test('S3.1-3：驾驶舱指标接入共享 MetricCard', () => {
  const cockpit = read('src/components/ManagementCockpit.tsx');
  assert.match(cockpit, /import MetricCard from '\.\/ui\/MetricCard'/);
  assert.match(cockpit, /<MetricCard[\s\S]{0,200}variant="plain"/, '驾驶舱指标需使用共享卡片');
  assert.doesNotMatch(cockpit, /className="cockpit-metrics"/, '不得继续使用私有指标行样式');
  assert.match(cockpit, /note: '已提交人数 \/ 应报人数/, '覆盖率需带常驻口径说明');
});

test('S3.1-4：旧 ?scope=department 周报页给只读提示与经营入口跳转', () => {
  const weekly = read('src/pages/WeeklyReports.tsx');
  assert.match(weekly, /视图只读/, '旧链接需保留只读提示');
  // S3.4：旧部门周报入口必须直达周报页签，不能落到默认的部门日报
  assert.match(
    weekly,
    /to="\/operations\/people\?view=weekly"/,
    '需提供跳转到经营（部门）· 人员与报表（周报页签）的入口'
  );
  assert.match(weekly, /前往「经营（部门）· 人员与报表」/, '跳转文案需指明目标页');
  assert.doesNotMatch(weekly, /\['department', deptLabel\]/, '本页不再重复部门页签');
});

/* ------------------------------ S3.2 阻塞项 ------------------------------ */

test('S3.2-1：负责人自建项目的立项审批可发起，驳回后需求回滚且可重新提交', async () => {
  const stamp = Date.now();
  const now = new Date().toISOString();
  const [manager] = await querySql(
    `SELECT u.id, u.name, u.departmentId FROM systemUsers u
      JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'teamManager' AND u.departmentId IS NOT NULL
      ORDER BY u.id LIMIT 1`
  );
  assert.ok(manager, '缺少带部门的团队管理账号');
  const [original] = await querySql(
    `SELECT managerId, lead FROM departments WHERE id = ${manager.departmentId}`
  );
  await execSql(
    `UPDATE departments SET managerId = ${manager.id}, lead = '${manager.name}' WHERE id = ${manager.departmentId}`
  );
  await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");

  const created = await withUser(manager.name, () =>
    api('/api/projects', {
      method: 'POST',
      body: {
        name: `S3.2自建立项-${stamp}`,
        owner: manager.name,
        departmentId: Number(manager.departmentId)
      }
    })
  );
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);
  assert.equal(created.json.initiationApproval?.status, 'running', '负责人自建项目必须能产生立项审批');

  const nodes = await querySql(
    `SELECT reviewers FROM approvalNodes WHERE instanceId = ${created.json.initiationApproval.id} ORDER BY sequence`
  );
  const reviewers = JSON.parse(nodes[0]?.reviewers || '[]');
  assert.ok(reviewers.length, '候选人回退后不能为空（上级/管理员）');
  assert.ok(!reviewers.includes(manager.name), '不能把发起人自己作为审批人');

  // 模拟需求转项目后的关联，用于验证驳回回滚与通过时重建
  await execSql(
    `INSERT INTO requirements (code, title, proposer, reviewer, status, projectId, createdAt, updatedAt)
     VALUES ('REQ-S32-${stamp}', 'S3.2 立项回滚需求', '${manager.name}', '${manager.name}', 'converted', ${projectId}, '${now}', '${now}')`
  );
  const [requirement] = await querySql(
    `SELECT id FROM requirements WHERE projectId = ${projectId} ORDER BY id DESC LIMIT 1`
  );
  await execSql(`UPDATE projects SET requirementId = ${requirement.id} WHERE id = ${projectId}`);
  await execSql(
    `INSERT INTO projectRequirements (projectId, requirementId, isPrimary, linkedBy, note, createdAt, updatedAt)
     VALUES (${projectId}, ${requirement.id}, 1, '${manager.name}', '', '${now}', '${now}')`
  );

  const [adminAccount] = await querySql(
    "SELECT name FROM systemUsers WHERE roleId = (SELECT id FROM systemRoles WHERE key = 'admin') LIMIT 1"
  );
  const rejectCall = () =>
    api(`/api/approvals/${created.json.initiationApproval.id}/reject`, {
      method: 'POST',
      body: { note: '预算不足，退回调整', idempotencyKey: `initiation-reject-${stamp}` }
    });
  let rejected;
  if (reviewers[0] === adminAccount?.name) {
    await loginAdmin();
    rejected = await rejectCall();
  } else {
    rejected = await withUser(reviewers[0], rejectCall);
  }
  assert.equal(rejected.status, 200, JSON.stringify(rejected.json));

  const detail = await api(`/api/projects/${projectId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.json));
  assert.equal(detail.json.project.status, 'planning', '驳回后项目保留在规划中');
  assert.equal(detail.json.initiation.status, 'rejected');
  const [after] = await querySql(`SELECT status, projectId FROM requirements WHERE id = ${requirement.id}`);
  assert.equal(after.status, 'approved', '需求应恢复为待立项');
  assert.equal(after.projectId, null, '需求与项目的关联应解除');
  const [origin] = await querySql(`SELECT requirementId FROM projects WHERE id = ${projectId}`);
  assert.equal(
    Number(origin.requirementId),
    Number(requirement.id),
    '项目应保留需求来源，供重新提交与追溯，不能变成无来源的孤儿壳'
  );
  const links = await querySql(`SELECT id FROM projectRequirements WHERE projectId = ${projectId}`);
  assert.equal(links.length, 0, '关系表不应残留已立项关系');

  // 负向断言：驳回后的需求不能再次转成一个新项目，否则会与保留的规划项目重复
  const duplicated = await withUser(manager.name, () =>
    api('/api/projects', {
      method: 'POST',
      body: {
        name: `S3.2重复立项-${stamp}`,
        owner: manager.name,
        departmentId: Number(manager.departmentId),
        requirementId: Number(requirement.id)
      }
    })
  );
  assert.equal(duplicated.status, 409, JSON.stringify(duplicated.json));
  assert.equal(duplicated.json.code, 'REQUIREMENT_ALREADY_CONVERTED');
  assert.equal(
    Number(duplicated.json.details?.projectId),
    projectId,
    '拦截后应指回原项目，便于用户在原项目上重新提交立项'
  );

  // 负向断言：立项审批未通过（驳回中）不得启动项目
  const blockedLaunch = await withUser(manager.name, () =>
    api(`/api/projects/${projectId}/launch-check`)
  );
  assert.equal(blockedLaunch.status, 409, JSON.stringify(blockedLaunch.json));
  assert.equal(blockedLaunch.json.code, 'INITIATION_NOT_APPROVED');
  const blockedStart = await withUser(manager.name, () =>
    api(`/api/projects/${projectId}/launch`, { method: 'POST', body: {} })
  );
  assert.equal(blockedStart.status, 409, JSON.stringify(blockedStart.json));
  assert.equal(blockedStart.json.code, 'INITIATION_NOT_APPROVED');

  const resubmitted = await withUser(manager.name, () =>
    api(`/api/projects/${projectId}/initiation`, { method: 'POST', body: {} })
  );
  assert.equal(resubmitted.status, 201, JSON.stringify(resubmitted.json));
  assert.equal(resubmitted.json.initiation.status, 'running');
  assert.ok(resubmitted.json.approval?.id, '重新提交必须生成新的审批实例');

  // 通过审批后必须重建需求→项目关联（requirements + projectRequirements 双写）
  const resubmitDetail = await api(`/api/approvals/${resubmitted.json.approval.id}`);
  assert.equal(resubmitDetail.status, 200, JSON.stringify(resubmitDetail.json));
  const pendingNode = (resubmitDetail.json.nodes || []).find((node) => node.status === 'pending');
  assert.ok(pendingNode, '重新提交后应有待审批节点');
  const approver = (pendingNode.reviewers || [])[0];
  assert.ok(approver, '审批节点不能没有候选人');
  const [stepRow] = await querySql(
    `SELECT checklist FROM approvalFlowSteps WHERE flowKey = 'projectInitiation' AND stepKey = '${pendingNode.stepKey}'`
  );
  const checklist = JSON.parse(stepRow?.checklist || '[]');
  const approveCall = () =>
    api(`/api/approvals/${resubmitted.json.approval.id}/approve`, {
      method: 'POST',
      body: {
        nodeId: pendingNode.id,
        note: '同意立项',
        checklist,
        idempotencyKey: `initiation-approve-${stamp}`
      }
    });
  let approved;
  if (approver === adminAccount?.name) {
    await loginAdmin();
    approved = await approveCall();
  } else {
    approved = await withUser(approver, approveCall);
  }
  assert.equal(approved.status, 200, JSON.stringify(approved.json));

  const [rebuilt] = await querySql(
    `SELECT status, projectId FROM requirements WHERE id = ${requirement.id}`
  );
  assert.equal(rebuilt.status, 'converted', '审批通过后需求必须回到已转项目状态');
  assert.equal(Number(rebuilt.projectId), projectId, '审批通过后需求必须重新绑定项目');
  const relinked = await querySql(
    `SELECT requirementId, isPrimary FROM projectRequirements WHERE projectId = ${projectId}`
  );
  assert.equal(relinked.length, 1, '审批通过后必须重建 projectRequirements 关系');
  assert.equal(Number(relinked[0].requirementId), Number(requirement.id));
  assert.equal(Number(relinked[0].isPrimary), 1);

  // 恢复：负责人与流程开关
  await execSql(
    `UPDATE departments SET managerId = ${original.managerId ?? 'NULL'}, lead = '${original.lead || ''}' WHERE id = ${manager.departmentId}`
  );
  await execSql("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
});

test('S3.2-2：all 档位只读（无项目权限）不能绕过 project:settings/project:task', async () => {
  const stamp = Date.now();
  const created = await api('/api/projects', {
    method: 'POST',
    body: { name: `S3.2只读越权-${stamp}`, owner: '陈晨' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);

  const [adminRole] = await querySql("SELECT id, permissions FROM systemRoles WHERE key = 'admin'");
  const permissions = JSON.parse(adminRole.permissions || '[]');
  const stripped = permissions.filter(
    (item) => !['project:settings', 'project:task'].includes(item)
  );
  await execSql(
    `UPDATE systemRoles SET permissions = '${JSON.stringify(stripped)}' WHERE id = ${adminRole.id}`
  );
  try {
    const patch = await api(`/api/projects/${projectId}`, { method: 'PATCH', body: { name: '改名越权' } });
    assert.equal(patch.status, 403, JSON.stringify(patch.json));
    const task = await api(`/api/projects/${projectId}/tasks`, {
      method: 'POST',
      body: { title: '越权任务', assignee: '陈晨' }
    });
    assert.equal(task.status, 403, JSON.stringify(task.json));
    const read = await api(`/api/projects/${projectId}`);
    assert.equal(read.status, 200, '只读访问不应受影响');
  } finally {
    await execSql(
      `UPDATE systemRoles SET permissions = '${JSON.stringify(permissions)}' WHERE id = ${adminRole.id}`
    );
  }
  const restored = await api(`/api/projects/${projectId}`, {
    method: 'PATCH',
    body: { name: `S3.2只读越权-${stamp}-改` }
  });
  assert.equal(restored.status, 200, JSON.stringify(restored.json));
});

test('S3.2-3：managerId 与看板范围联动，负责人可看自己管辖部门、非负责人 403', async () => {
  const [teamManager] = await querySql(
    `SELECT u.id, u.name, u.departmentId FROM systemUsers u
      JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'teamManager' AND u.departmentId IS NOT NULL ORDER BY u.id LIMIT 1`
  );
  const [otherDept] = await querySql(
    `SELECT id, name, managerId FROM departments WHERE id <> ${teamManager.departmentId} AND status <> 'disabled' ORDER BY id LIMIT 1`
  );
  assert.ok(otherDept, '需要第二个部门用于跨部门校验');
  const before = { managerId: otherDept.managerId };
  const stamp = Date.now();
  await execSql(`UPDATE departments SET managerId = ${teamManager.id} WHERE id = ${otherDept.id}`);
  // 管辖部门内的项目：负责人不是该团队管理，确保详情可见性来自部门管辖而不是个人关系
  const [owner] = await querySql(
    `SELECT name FROM systemUsers WHERE status = 'active' AND COALESCE(isService, 0) = 0
       AND name <> '${teamManager.name}' ORDER BY id LIMIT 1`
  );
  const created = await api('/api/projects', {
    method: 'POST',
    body: { name: `S3.3管辖部门项目-${stamp}`, owner: owner.name, departmentId: Number(otherDept.id) }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const managedProjectId = Number(created.json.project.id);
  const periodKey = `S3.3-W-${stamp}`;
  const now = new Date().toISOString();
  await execSql(
    `INSERT INTO weeklyReports
       (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status,
        generatedBy, summary, nextPlan, risksNarrative, createdAt, updatedAt, publishedAt)
     VALUES (${managedProjectId}, ${otherDept.id}, 'weekly', '${periodKey}', '${now}', '${now}', 1, 1, 'published',
        'system', 'S3.3 管辖部门周报', '', '', '${now}', '${now}', '${now}')`
  );
  try {
    const allowed = await withUser(teamManager.name, () =>
      api(`/api/board/departments/${otherDept.id}?includeSub=0`)
    );
    assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
    const denied = await withUser('陈晨', () => api(`/api/board/departments/${otherDept.id}?includeSub=0`));
    assert.equal(denied.status, 403, JSON.stringify(denied.json));

    // 看板能看的部门，项目详情与部门周报必须同口径，不能「看板能看、详情 404、周报为空」
    const detail = await withUser(teamManager.name, () => api(`/api/projects/${managedProjectId}`));
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    const weekly = await withUser(teamManager.name, () =>
      api(`/api/weekly-reports?scope=department&periodKey=${periodKey}`)
    );
    assert.equal(weekly.status, 200, JSON.stringify(weekly.json));
    assert.ok(
      (weekly.json.items || []).some((item) => Number(item.projectId) === managedProjectId),
      '部门周报必须包含管辖部门项目的周报'
    );
  } finally {
    await execSql(`DELETE FROM weeklyReports WHERE periodKey = '${periodKey}'`);
    await execSql(
      `UPDATE departments SET managerId = ${before.managerId ?? 'NULL'} WHERE id = ${otherDept.id}`
    );
  }
});

test('S3.2-4：成员主部门单一真相源，跨部门入队被拒绝；lead 与 managerId 双写', async () => {
  const [team] = await querySql(
    'SELECT id, departmentId FROM teams WHERE departmentId IS NOT NULL ORDER BY id LIMIT 1'
  );
  const [user] = await querySql(
    `SELECT id, name, departmentId FROM systemUsers
      WHERE departmentId IS NOT NULL AND departmentId <> ${team.departmentId}
        AND status = 'active' AND COALESCE(isService, 0) = 0
      ORDER BY id LIMIT 1`
  );
  assert.ok(team && user, '缺少跨部门校验所需数据');
  await loginAdmin();
  const mismatch = await api(`/api/team/teams/${team.id}/members`, {
    method: 'POST',
    body: { userId: user.id }
  });
  assert.equal(mismatch.status, 409, JSON.stringify(mismatch.json));
  assert.equal(mismatch.json.code, 'DEPARTMENT_MISMATCH');

  // 反向旁路：改用户主部门、改团队部门也必须被同一规则拦住
  const [member] = await querySql(
    `SELECT u.id, u.name, u.departmentId FROM teamMembers m
       JOIN systemUsers u ON u.id = m.userId
       JOIN teams t ON t.id = m.teamId
      WHERE t.departmentId IS NOT NULL AND u.departmentId = t.departmentId
        AND u.status = 'active' AND COALESCE(u.isService, 0) = 0
        AND u.roleId <> (SELECT id FROM systemRoles WHERE key = 'admin')
      ORDER BY u.id LIMIT 1`
  );
  assert.ok(member, '缺少带团队的非管理员成员');
  const [otherDept] = await querySql(
    `SELECT id FROM departments WHERE id <> ${member.departmentId} ORDER BY id LIMIT 1`
  );
  assert.ok(otherDept, '需要第二个部门用于跨部门校验');
  const userMismatch = await api(`/api/system/users/${member.id}`, {
    method: 'PATCH',
    body: { departmentId: Number(otherDept.id) }
  });
  assert.equal(userMismatch.status, 409, JSON.stringify(userMismatch.json));
  assert.equal(userMismatch.json.code, 'DEPARTMENT_MISMATCH');
  const [memberTeam] = await querySql(
    `SELECT t.id FROM teamMembers m JOIN teams t ON t.id = m.teamId WHERE m.userId = ${member.id} LIMIT 1`
  );
  const teamMismatch = await api(`/api/team/teams/${memberTeam.id}`, {
    method: 'PATCH',
    body: { departmentId: Number(otherDept.id) }
  });
  assert.equal(teamMismatch.status, 409, JSON.stringify(teamMismatch.json));
  assert.equal(teamMismatch.json.code, 'DEPARTMENT_MISMATCH');

  // 存量迁移：启动时已按主部门收敛成员关系，并留下可追溯标记
  const [marker] = await querySql("SELECT value FROM schemaMeta WHERE key = 'org.teamDepartment'");
  assert.equal(marker?.value, '2026.12.s3.3', '团队成员部门一致性迁移必须落 schemaMeta 标记');
  const [residual] = await querySql(
    `SELECT COUNT(*) AS count FROM teamMembers m
       JOIN systemUsers u ON u.id = m.userId
       JOIN teams t ON t.id = m.teamId
      WHERE t.departmentId IS NOT NULL AND u.departmentId IS NOT NULL
        AND u.departmentId <> t.departmentId`
  );
  assert.equal(Number(residual.count), 0, '存量中不应再有主部门与团队部门不一致的成员关系');

  const [department] = await querySql(
    `SELECT id, managerId, lead FROM departments WHERE id = ${team.departmentId}`
  );
  const [manager] = await querySql(
    `SELECT id, name FROM systemUsers WHERE departmentId = ${department.id} AND status = 'active' ORDER BY id LIMIT 1`
  );
  const patchedDept = await api(`/api/team/departments/${department.id}`, {
    method: 'PATCH',
    body: { managerId: manager.id }
  });
  assert.equal(patchedDept.status, 200, JSON.stringify(patchedDept.json));
  const [mirrored] = await querySql(`SELECT managerId, lead FROM departments WHERE id = ${department.id}`);
  assert.equal(Number(mirrored.managerId), Number(manager.id));
  assert.equal(mirrored.lead, manager.name, 'lead 必须与 managerId 同步回写，保证旧版本可回退');
  await execSql(
    `UPDATE departments SET managerId = ${department.managerId ?? 'NULL'}, lead = '${department.lead || ''}' WHERE id = ${department.id}`
  );
});

/* ------------------------------ S3.4 UI 白屏与文案 ------------------------------ */

test('S3.4-1：项目详情所有 Hook 位于条件 return 之前（防止 React #310 白屏）', () => {
  const source = read('src/pages/ProjectDetail.tsx');
  const start = source.indexOf('export default function ProjectDetail()');
  assert.ok(start >= 0, '未找到项目详情组件');
  const body = source.slice(start);
  const loadingGuard = body.indexOf('if (loading && !data)');
  const errorGuard = body.indexOf('if (error || !data || !project)');
  assert.ok(loadingGuard > 0 && errorGuard > loadingGuard, '缺少 loading/error 早退分支');
  const firstGuard = Math.min(loadingGuard, errorGuard);

  const hookPattern = /\buse(?:State|Effect|Memo|Ref|Callback|Id)\s*\(/g;
  const offenders = [];
  let match = hookPattern.exec(body);
  while (match) {
    if (match.index > firstGuard) {
      const line = body.slice(0, match.index).split('\n').length;
      offenders.push(`第 ${line} 行：${body.slice(match.index, match.index + 60).split('\n')[0]}`);
    }
    match = hookPattern.exec(body);
  }
  assert.deepEqual(
    offenders,
    [],
    `Hook 不能出现在条件 return 之后，否则首帧与数据到达后 Hook 数量不一致（React #310）：\n${offenders.join('\n')}`
  );

  // 具体回归：S3.2 新增的 initiationSubmitting 必须在早退分支之前声明
  const submitState = body.indexOf(
    'const [initiationSubmitting, setInitiationSubmitting] = useState(false)'
  );
  assert.ok(
    submitState > 0 && submitState < firstGuard,
    'initiationSubmitting 必须声明在 loading/error 早退之前'
  );
});

test('S3.4-2：旧部门周报入口跳到人员与报表的周报页签，不再落到部门日报', () => {
  const weekly = read('src/pages/WeeklyReports.tsx');
  assert.match(weekly, /to="\/operations\/people\?view=weekly"/, '旧部门周报跳转必须带 view=weekly');
  assert.doesNotMatch(weekly, /to="\/operations\/people"/, '不能再跳转到默认的部门日报页签');
});

test('S3.4-3：删除已生效版本的 409 文案统一为「已生效版本」', async () => {
  await loginAdmin();
  const [version] = await querySql(
    `SELECT id, softwareId FROM softwareVersions WHERE status = 'released' ORDER BY id LIMIT 1`
  );
  assert.ok(version, '缺少已生效版本用于校验');
  const denied = await api(`/api/software/${version.softwareId}/versions/${version.id}`, {
    method: 'DELETE'
  });
  assert.equal(denied.status, 409, JSON.stringify(denied.json));
  assert.match(denied.json.message, /已生效版本/);
  assert.doesNotMatch(denied.json.message, /已发布版本/);
});

/* ------------------------------ S3.5 架构复核剩余项 ------------------------------ */

test('S3.5-1：all 档 + 仅 project:task 不能做设置类动作，任务维护仍可用', async () => {
  const stamp = Date.now();
  await loginAdmin();
  const created = await api('/api/projects', {
    method: 'POST',
    body: { name: `S3.5设置越权-${stamp}`, owner: '陈晨' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);

  const [adminRole] = await querySql("SELECT id, permissions FROM systemRoles WHERE key = 'admin'");
  const permissions = JSON.parse(adminRole.permissions || '[]');
  try {
    // 只保留 project:task：模拟 dataScope=all 但只有任务权限的自定义角色
    await execSql(
      `UPDATE systemRoles SET permissions = '${JSON.stringify(['project:task'])}' WHERE id = ${adminRole.id}`
    );
    const health = await api(`/api/projects/${projectId}/health-note`, {
      method: 'PUT',
      body: { deviation: '越权偏差', mitigation: '越权措施' }
    });
    assert.equal(health.status, 403, JSON.stringify(health.json));
    const baseline = await api('/api/baseline-changes', {
      method: 'POST',
      body: { projectId, reason: '越权发起基线变更', bacAfter: 100 }
    });
    assert.equal(baseline.status, 403, JSON.stringify(baseline.json));
    const milestone = await api(`/api/projects/${projectId}/milestones`, {
      method: 'POST',
      body: { name: '越权里程碑', dueDate: '2026-12-31' }
    });
    assert.equal(milestone.status, 403, JSON.stringify(milestone.json));
    const document = await api(`/api/projects/${projectId}/documents`, {
      method: 'POST',
      body: { title: '越权文档', kind: 'design' }
    });
    assert.equal(document.status, 403, JSON.stringify(document.json));

    // 正向：任务维护属于 project:task 语义，不能被设置类收口误伤
    const task = await api(`/api/projects/${projectId}/tasks`, {
      method: 'POST',
      body: { title: `S3.5合法任务-${stamp}`, assignee: '陈晨' }
    });
    assert.equal(task.status, 201, JSON.stringify(task.json));
  } finally {
    await execSql(
      `UPDATE systemRoles SET permissions = '${JSON.stringify(permissions)}' WHERE id = ${adminRole.id}`
    );
  }
});

test('S3.5-2：部门负责人停用后立项审批回退到上级/管理员，不再 400 空链', async () => {
  const stamp = Date.now();
  await loginAdmin();
  const [victim] = await querySql(
    `SELECT u.id, u.name, u.departmentId FROM systemUsers u
       JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'developer' AND u.status = 'active'
        AND u.departmentId IS NOT NULL AND COALESCE(u.isService, 0) = 0
        AND u.name <> '陈晨'
      ORDER BY u.id LIMIT 1`
  );
  assert.ok(victim, '缺少可停用的开发者账号');
  const [department] = await querySql(
    `SELECT id, managerId, lead FROM departments WHERE id = ${victim.departmentId}`
  );
  assert.ok(department, '缺少部门数据');
  const [flowBefore] = await querySql(
    "SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'"
  );
  try {
    await execSql(`UPDATE systemUsers SET status = 'inactive' WHERE id = ${victim.id}`);
    await execSql(
      `UPDATE departments SET managerId = ${victim.id}, lead = '${victim.name}' WHERE id = ${department.id}`
    );
    await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
    const created = await api('/api/projects', {
      method: 'POST',
      body: {
        name: `S3.5停用负责人-${stamp}`,
        owner: '陈晨',
        departmentId: Number(department.id)
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(
      created.json.initiationApproval?.status,
      'running',
      '负责人停用后应回退到上级负责人或 project:settings 账号，不能因候选为空拒绝立项'
    );
    const reviewers = await querySql(
      `SELECT reviewers FROM approvalNodes WHERE instanceId = ${created.json.initiationApproval.id} ORDER BY sequence`
    );
    const names = JSON.parse(reviewers[0]?.reviewers || '[]');
    assert.ok(names.length > 0, '回退后必须有可用审批人');
    assert.ok(!names.includes(victim.name), '停用账号不能继续作为审批人');
  } finally {
    await execSql(`UPDATE systemUsers SET status = 'active' WHERE id = ${victim.id}`);
    await execSql(
      `UPDATE departments SET managerId = ${department.managerId ?? 'NULL'}, lead = '${department.lead || ''}' WHERE id = ${department.id}`
    );
    await execSql(
      `UPDATE approvalFlows SET enabled = ${Number(flowBefore?.enabled) === 1 ? 1 : 0} WHERE flowKey = 'projectInitiation'`
    );
  }
});

test('S3.5-3：重提支持 Idempotency-Key，重放不产生第二个审批实例', async () => {
  const stamp = Date.now();
  await loginAdmin();
  const [flowBefore] = await querySql(
    "SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'"
  );
  try {
    await execSql("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
    const created = await api('/api/projects', {
      method: 'POST',
      body: { name: `S3.5重提幂等-${stamp}`, owner: '陈晨' }
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const projectId = Number(created.json.project.id);
    await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
    const key = `s3.5-resubmit-${stamp}`;
    const first = await api(`/api/projects/${projectId}/initiation`, {
      method: 'POST',
      body: { idempotencyKey: key }
    });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const second = await api(`/api/projects/${projectId}/initiation`, {
      method: 'POST',
      body: { idempotencyKey: key }
    });
    assert.equal(second.status, 201, JSON.stringify(second.json));
    assert.equal(
      Number(second.json.approval?.id),
      Number(first.json.approval?.id),
      '同一 Idempotency-Key 必须重放同一审批实例'
    );
    const [count] = await querySql(
      `SELECT COUNT(*) AS count FROM approvalInstances
        WHERE flowKey = 'projectInitiation' AND bizType = 'project' AND bizId = ${projectId}`
    );
    assert.equal(Number(count.count), 1, '重放不得插入第二个审批实例');
    // 负向：不同幂等键在 running 期间仍应被拦截
    const conflicted = await api(`/api/projects/${projectId}/initiation`, {
      method: 'POST',
      body: { idempotencyKey: `${key}-other` }
    });
    assert.equal(conflicted.status, 409, JSON.stringify(conflicted.json));
    assert.equal(conflicted.json.code, 'APPROVAL_ALREADY_RUNNING');
  } finally {
    await execSql(
      `UPDATE approvalFlows SET enabled = ${Number(flowBefore?.enabled) === 1 ? 1 : 0} WHERE flowKey = 'projectInitiation'`
    );
  }
});

test('S3.5-4：立项审批实例对项目成员可见，非成员仍 404', async () => {
  const stamp = Date.now();
  const now = new Date().toISOString();
  await loginAdmin();
  const [flowBefore] = await querySql(
    "SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'"
  );
  await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  try {
  const created = await api('/api/projects', {
    method: 'POST',
    body: {
      name: `S3.5实例可见-${stamp}`,
      owner: '罗川'
    }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);
  const instanceId = Number(created.json.initiationApproval?.id);
  assert.ok(instanceId, '启用立项流时应自动产生审批实例');
  const reviewerRows = await querySql(
    `SELECT DISTINCT r.userName AS name FROM approvalNodeReviewers r
       JOIN approvalNodes n ON n.id = r.nodeId WHERE n.instanceId = ${instanceId}`
  );
  const reviewers = reviewerRows.map((row) => row.name);
  const [developer] = await querySql(
    `SELECT u.id, u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'developer' AND u.status = 'active' AND COALESCE(u.isService, 0) = 0
        AND u.name NOT IN (${reviewers.length ? reviewers.map((name) => `'${name}'`).join(',') : "''"})
      ORDER BY u.id LIMIT 1`
  );
  const [outsider] = await querySql(
    `SELECT u.id, u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'developer' AND u.status = 'active' AND COALESCE(u.isService, 0) = 0
        AND u.id <> ${developer.id}
        AND u.name NOT IN (${reviewers.length ? reviewers.map((name) => `'${name}'`).join(',') : "''"})
      ORDER BY u.id DESC LIMIT 1`
  );
  assert.ok(developer && outsider, '缺少用于可见性校验的开发者账号');
  await execSql(
    `INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
     VALUES (${projectId}, ${developer.id}, '${developer.name}', 'member', 'admin', '${now}', '${now}')`
  );
  const memberView = await withUser(developer.name, () => api(`/api/approvals/${instanceId}`));
  assert.equal(memberView.status, 200, JSON.stringify(memberView.json));
  const outsiderView = await withUser(outsider.name, () => api(`/api/approvals/${instanceId}`));
  assert.equal(outsiderView.status, 404, JSON.stringify(outsiderView.json));
  } finally {
    await execSql(
      `UPDATE approvalFlows SET enabled = ${Number(flowBefore?.enabled) === 1 ? 1 : 0} WHERE flowKey = 'projectInitiation'`
    );
  }
});

test('S3.5-5：UI 口径回归——重提按钮限规划中、无项目发布单文案、审阅操作按决策权显示', () => {
  const detail = read('src/pages/ProjectDetail.tsx');
  assert.match(
    detail,
    /initiation\.status !== 'running' && isProjectOwner && project\.status === 'planning'/,
    '项目启动后不应再显示「重新提交立项审批」'
  );
  const release = read('src/pages/UpgradeReleaseDetail.tsx');
  assert.match(release, /平台通用软件（无项目）/, '无项目发布单必须明确标注平台通用软件');
  assert.equal(release.includes('未关联项目\''), false, '不再使用含糊的「未关联项目」');
  const review = read('src/pages/DailyReview.tsx');
  assert.match(review, /projectOwner === actor\.name \|\| can\('project:task'\)/, '审阅按钮按决策权显示');
  assert.doesNotMatch(
    review,
    /projectOwner === actor\.name \|\| can\('daily:viewAll'\)/,
    '不能用查看权限决定审阅操作'
  );
});

test('S3.5-6：删除未被引用的 assertProjectInDepartment 死代码', () => {
  const checkin = read('server/management-checkin-service.js');
  assert.equal(checkin.includes('assertProjectInDepartment'), false);
});

/* ------------------------------ S3.6 架构收口复核 ------------------------------ */

test('S3.6-1：/transition 执行期按动作校验 requiredPermissions，all+task 全部动作 403', async () => {
  const stamp = Date.now();
  await loginAdmin();
  const [adminRole] = await querySql("SELECT id, permissions FROM systemRoles WHERE key = 'admin'");
  const permissions = JSON.parse(adminRole.permissions || '[]');
  const created = await api('/api/projects', {
    method: 'POST',
    body: { name: `S3.6动作权限-${stamp}`, owner: '陈晨' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);
  const actionNames = [
    'start',
    'pause',
    'resume',
    'complete',
    'abort',
    'restart',
    'change_period',
    'change_structure'
  ];
  try {
    await execSql(
      `UPDATE systemRoles SET permissions = '${JSON.stringify(['project:task'])}' WHERE id = ${adminRole.id}`
    );
    for (const action of actionNames) {
      const body = { action };
      if (['pause', 'abort', 'restart'].includes(action)) body.reason = `越权执行${action}的原因`;
      const res = await api(`/api/projects/${projectId}/transition`, { method: 'POST', body });
      assert.equal(res.status, 403, `${action} 应被 403：${JSON.stringify(res.json)}`);
      assert.equal(res.json.code, 'FORBIDDEN');
    }
    const stripped = await api(`/api/projects/${projectId}/transitions`);
    const strippedAbort = (stripped.json.actions || []).find((item) => item.action === 'abort');
    assert.equal(strippedAbort?.enabled, false, '页面 actions 必须与执行期准入一致');
  } finally {
    await execSql(
      `UPDATE systemRoles SET permissions = '${JSON.stringify(permissions)}' WHERE id = ${adminRole.id}`
    );
  }
  const transitions = await api(`/api/projects/${projectId}/transitions`);
  const abortAction = (transitions.json.actions || []).find((item) => item.action === 'abort');
  assert.equal(abortAction?.enabled, true, '显式 project:settings 应可执行中止');
  const aborted = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'abort', reason: 'S3.6 显式权限正向验证' }
  });
  assert.equal(aborted.status, 202, JSON.stringify(aborted.json));
  assert.equal(aborted.json.mode, 'approval');

  // 真实负责人即使没有 project:settings 也能执行状态动作（测试工程师角色）
  const [tester] = await querySql(
    `SELECT u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'tester' AND u.status = 'active' AND COALESCE(u.isService, 0) = 0
      ORDER BY u.id LIMIT 1`
  );
  if (tester) {
    const owned = await api('/api/projects', {
      method: 'POST',
      body: { name: `S3.6负责人动作-${stamp}`, owner: tester.name }
    });
    assert.equal(owned.status, 201, JSON.stringify(owned.json));
    const ownerId = Number(owned.json.project.id);
    const ownerAbort = await withUser(tester.name, () =>
      api(`/api/projects/${ownerId}/transition`, {
        method: 'POST',
        body: { action: 'abort', reason: 'S3.6 真实负责人执行中止' }
      })
    );
    assert.equal(ownerAbort.status, 202, JSON.stringify(ownerAbort.json));
    assert.equal(ownerAbort.json.mode, 'approval');
  }
});

test('S3.6-2：审批实例对项目成员可见，但驳回意见与原因对非审批人脱敏', async () => {
  const stamp = Date.now();
  const now = new Date().toISOString();
  await loginAdmin();
  const created = await api('/api/projects', {
    method: 'POST',
    body: { name: `S3.6脱敏-${stamp}`, owner: '陈晨' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);
  const aborted = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'abort', reason: 'S3.6 中止原因仅审批参与方可见' }
  });
  assert.equal(aborted.status, 202, JSON.stringify(aborted.json));
  const instanceId = Number(aborted.json.approval.id);
  const detail = await api(`/api/approvals/${instanceId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.json));
  const pendingNode = (detail.json.nodes || []).find((node) => node.status === 'pending');
  assert.ok(pendingNode, '中止审批应有待审批节点');
  const nodeReviewers = pendingNode.reviewers || [];
  const reviewer = nodeReviewers[0];
  assert.ok(reviewer, '待审批节点必须有审批人');

  const reviewerSql = nodeReviewers.length
    ? nodeReviewers.map((name) => `'${name}'`).join(',')
    : "''";
  const [member] = await querySql(
    `SELECT u.id, u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'tester' AND u.status = 'active' AND COALESCE(u.isService, 0) = 0
        AND u.name <> '陈晨' AND u.name NOT IN (${reviewerSql})
      ORDER BY u.id LIMIT 1`
  );
  assert.ok(member, '缺少用于脱敏校验的项目成员');
  await execSql(
    `INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
     VALUES (${projectId}, ${member.id}, '${member.name}', 'member', 'admin', '${now}', '${now}')`
  );

  const note = `S3.6 驳回敏感意见-${stamp}`;
  const rejectBody = { note, idempotencyKey: `s3.6-reject-${stamp}` };
  const [adminRow] = await querySql(
    "SELECT name FROM systemUsers WHERE roleId = (SELECT id FROM systemRoles WHERE key = 'admin') LIMIT 1"
  );
  let rejected;
  if (reviewer === adminRow?.name) {
    await loginAdmin();
    rejected = await api(`/api/approvals/${instanceId}/reject`, { method: 'POST', body: rejectBody });
  } else {
    rejected = await withUser(reviewer, () =>
      api(`/api/approvals/${instanceId}/reject`, { method: 'POST', body: rejectBody })
    );
  }
  assert.equal(rejected.status, 200, JSON.stringify(rejected.json));

  const memberView = await withUser(member.name, () => api(`/api/approvals/${instanceId}`));
  assert.equal(memberView.status, 200, JSON.stringify(memberView.json));
  assert.equal(memberView.json.detailRedacted, true, '非审批人应被标记为脱敏视图');
  assert.equal(memberView.json.instance.finishNote, '', '驳回意见不能对普通成员可见');
  assert.ok((memberView.json.nodes || []).every((node) => !node.note), '节点意见必须脱敏');
  assert.ok((memberView.json.actions || []).every((action) => !action.note), '动作意见必须脱敏');
  const memberEvents = await withUser(member.name, () =>
    api(`/api/approvals/${instanceId}/events`)
  );
  assert.equal(memberEvents.json.detailRedacted, true);
  for (const event of memberEvents.json.events || []) {
    for (const key of ['reason', 'note', 'comment']) {
      assert.ok(!event.payload?.[key], `事件字段 ${key} 必须脱敏：${JSON.stringify(event.payload)}`);
    }
  }

  const reviewerView =
    reviewer === adminRow?.name
      ? await api(`/api/approvals/${instanceId}`)
      : await withUser(reviewer, () => api(`/api/approvals/${instanceId}`));
  assert.equal(reviewerView.status, 200, JSON.stringify(reviewerView.json));
  assert.equal(reviewerView.json.detailRedacted, false, '审批人应看到完整意见');
  const visibleNotes = [
    reviewerView.json.instance?.finishNote || '',
    ...(reviewerView.json.nodes || []).map((node) => node.note || ''),
    ...(reviewerView.json.actions || []).map((action) => action.note || '')
  ].join('\n');
  assert.ok(visibleNotes.includes(note), '审批人必须能看到驳回意见原文');
});

test('S3.6-3：团队成员部门迁移支持 dry-run，报告含角色与时间字段', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-s36-org-'));
  const script = `
    import fs from 'node:fs';
    import path from 'node:path';
    const { db, migrateTeamMemberDepartment } = await import('./server/db.js');
    db.prepare("DELETE FROM schemaMeta WHERE key = 'org.teamDepartment'").run();
    const team = db.prepare("SELECT id, departmentId FROM teams WHERE departmentId IS NOT NULL ORDER BY id LIMIT 1").get();
    if (!team) throw new Error('种子数据缺少带部门的团队');
    const user = db.prepare("SELECT id, name, departmentId FROM systemUsers WHERE departmentId IS NOT NULL AND departmentId <> ? AND status = 'active' AND COALESCE(isService, 0) = 0 ORDER BY id LIMIT 1").get(team.departmentId);
    if (!user) throw new Error('种子数据缺少跨部门成员');
    const now = new Date().toISOString();
    db.prepare('INSERT INTO teamMembers (teamId, userId, position, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)')
      .run(team.id, user.id, '', now, now);
    process.env.PMS_ORG_MIGRATION_DRY_RUN = '1';
    const dry = migrateTeamMemberDepartment();
    const still = db.prepare('SELECT COUNT(*) AS c FROM teamMembers WHERE teamId = ? AND userId = ?').get(team.id, user.id).c;
    const markerAfterDry = db.prepare("SELECT value FROM schemaMeta WHERE key = 'org.teamDepartment'").get() || null;
    const report = fs.readFileSync(path.join(process.env.PMS_DATA_DIR, 'org-team-department-report.txt'), 'utf8');
    delete process.env.PMS_ORG_MIGRATION_DRY_RUN;
    const applied = migrateTeamMemberDepartment();
    const afterApplied = db.prepare('SELECT COUNT(*) AS c FROM teamMembers WHERE teamId = ? AND userId = ?').get(team.id, user.id).c;
    const markerAfterApply = db.prepare("SELECT value FROM schemaMeta WHERE key = 'org.teamDepartment'").get();
    console.log('RESULT:' + JSON.stringify({
      userName: user.name,
      dry,
      still,
      markerAfterDry,
      report,
      applied,
      afterApplied,
      markerAfterApply
    }));
  `;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: { ...process.env, PMS_DATA_DIR: dir },
    encoding: 'utf8'
  });
  const line = output
    .split('\n')
    .reverse()
    .find((item) => item.startsWith('RESULT:'));
  assert.ok(line, `子进程没有输出结果：${output}`);
  const result = JSON.parse(line.slice('RESULT:'.length));
  assert.equal(result.dry.dryRun, true);
  assert.equal(Number(result.still), 1, 'dry-run 不得删除团队成员关系');
  assert.equal(result.markerAfterDry, null, 'dry-run 不得写迁移 marker');
  assert.ok(result.report.includes('dry-run'), '报告需标注执行模式');
  assert.ok(result.report.includes(result.userName), '报告需列出受影响成员');
  assert.match(result.report, /角色/, '报告需包含角色字段');
  assert.match(result.report, /入队|建号/, '报告需包含时间字段');
  assert.equal(result.applied.dryRun, false);
  assert.equal(Number(result.afterApplied), 0, '正式执行才移除不一致成员关系');
  assert.equal(result.markerAfterApply?.value, '2026.12.s3.3');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('S3.6-4：审批幂等约定写入文档', () => {
  const doc = read('docs/pms-approval-idempotency.md');
  assert.match(doc, /APPROVAL_IDEMPOTENCY_CONFLICT/, '需说明同键不同参 409');
  assert.match(doc, /requestHash/, '需说明 requestHash 口径');
  assert.match(doc, /201/, '需说明重放返回 201 与旧实例');
  assert.match(doc, /驳回/, '需说明驳回后重放返回旧实例');
});

/* ------------------------------ S3.7 复核收口 ------------------------------ */

test('S3.7-1：/transition start 执行期校验立项审批，审批中/驳回/撤回/取消/未提交均 409', async () => {
  const stamp = Date.now();
  await loginAdmin();
  const [flowBefore] = await querySql(
    "SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'"
  );
  try {
    await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
    const created = await api('/api/projects', {
      method: 'POST',
      body: { name: `S3.7启动准入-${stamp}`, owner: '陈晨' }
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const projectId = Number(created.json.project.id);
    const instanceId = Number(created.json.initiationApproval?.id);
    assert.ok(instanceId, '启用立项流后应自动产生审批实例');
    const startCall = () =>
      api(`/api/projects/${projectId}/transition`, { method: 'POST', body: { action: 'start' } });

    const running = await startCall();
    assert.equal(running.status, 409, JSON.stringify(running.json));
    assert.equal(running.json.code, 'INITIATION_NOT_APPROVED');

    for (const status of ['rejected', 'withdrawn', 'cancelled']) {
      await execSql(`UPDATE approvalInstances SET status = '${status}' WHERE id = ${instanceId}`);
      const blocked = await startCall();
      assert.equal(blocked.status, 409, `${status}: ${JSON.stringify(blocked.json)}`);
      assert.equal(blocked.json.code, 'INITIATION_NOT_APPROVED');
    }

    await execSql(`UPDATE approvalInstances SET status = 'approved' WHERE id = ${instanceId}`);
    const afterApproved = await startCall();
    assert.notEqual(
      afterApproved.json?.code,
      'INITIATION_NOT_APPROVED',
      `审批通过后不应再被立项准入拦截：${JSON.stringify(afterApproved.json)}`
    );

    // 未提交：关闭流程建项目 → 再启用，start 必须拒绝
    await execSql("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
    const noFlow = await api('/api/projects', {
      method: 'POST',
      body: { name: `S3.7未提交立项-${stamp}`, owner: '陈晨' }
    });
    assert.equal(noFlow.status, 201, JSON.stringify(noFlow.json));
    await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
    const none = await api(`/api/projects/${Number(noFlow.json.project.id)}/transition`, {
      method: 'POST',
      body: { action: 'start' }
    });
    assert.equal(none.status, 409, JSON.stringify(none.json));
    assert.equal(none.json.code, 'INITIATION_NOT_APPROVED');
  } finally {
    await execSql(
      `UPDATE approvalFlows SET enabled = ${Number(flowBefore?.enabled) === 1 ? 1 : 0} WHERE flowKey = 'projectInitiation'`
    );
  }
});

test('S3.7-2：initiation.reason、overview 与 activity 的审批原因对普通成员脱敏', async () => {
  const stamp = Date.now();
  const now = new Date().toISOString();
  await loginAdmin();
  const [flowBefore] = await querySql(
    "SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'"
  );
  await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  try {
    const created = await api('/api/projects', {
      method: 'POST',
      body: { name: `S3.7脱敏覆盖-${stamp}`, owner: '陈晨' }
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const projectId = Number(created.json.project.id);
    const instanceId = Number(created.json.initiationApproval?.id);
    assert.ok(instanceId);
    const detail = await api(`/api/approvals/${instanceId}`);
    const pendingNode = (detail.json.nodes || []).find((node) => node.status === 'pending');
    assert.ok(pendingNode);
    const reviewers = pendingNode.reviewers || [];
    const reviewer = reviewers[0];
    assert.ok(reviewer);

    const [member] = await querySql(
      `SELECT u.id, u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
        WHERE r.key = 'tester' AND u.status = 'active' AND COALESCE(u.isService, 0) = 0
          AND u.name NOT IN (${reviewers.length ? reviewers.map((name) => `'${name}'`).join(',') : "''"})
        ORDER BY u.id LIMIT 1`
    );
    assert.ok(member, '缺少用于脱敏校验的普通成员');
    await execSql(
      `INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
       VALUES (${projectId}, ${member.id}, '${member.name}', 'member', 'admin', '${now}', '${now}')`
    );

    const note = `S3.7 立项驳回敏感意见-${stamp}`;
    const [adminRow] = await querySql(
      "SELECT name FROM systemUsers WHERE roleId = (SELECT id FROM systemRoles WHERE key = 'admin') LIMIT 1"
    );
    const rejectBody = { note, idempotencyKey: `s3.7-reject-${stamp}` };
    const rejected =
      reviewer === adminRow?.name
        ? await api(`/api/approvals/${instanceId}/reject`, { method: 'POST', body: rejectBody })
        : await withUser(reviewer, () =>
            api(`/api/approvals/${instanceId}/reject`, { method: 'POST', body: rejectBody })
          );
    assert.equal(rejected.status, 200, JSON.stringify(rejected.json));

    const memberProject = await withUser(member.name, () => api(`/api/projects/${projectId}`));
    assert.equal(memberProject.status, 200, JSON.stringify(memberProject.json));
    assert.equal(memberProject.json.initiation.status, 'rejected');
    assert.equal(memberProject.json.initiation.reason, '', '项目详情的驳回原因必须对普通成员脱敏');
    await loginAdmin();
    const adminProject = await api(`/api/projects/${projectId}`);
    assert.equal(adminProject.json.initiation.reason, note, '流程管理员/审批参与方应看到原文');

    const memberOverview = await withUser(member.name, () =>
      api(`/api/projects/${projectId}/overview`)
    );
    const memberEvent = (memberOverview.json.recentActivity || []).find(
      (event) => event.type === 'approval.rejected' && Number(event.payload?.instanceId) === instanceId
    );
    assert.ok(memberEvent, 'overview 应包含该审批驳回事件');
    assert.equal(memberEvent.payload.note, '', 'overview 事件 payload 必须脱敏');
    await loginAdmin();
    const adminOverview = await api(`/api/projects/${projectId}/overview`);
    const adminEvent = (adminOverview.json.recentActivity || []).find(
      (event) => event.type === 'approval.rejected' && Number(event.payload?.instanceId) === instanceId
    );
    assert.equal(adminEvent?.payload?.note, note, '管理员 overview 应保留原文');

    // 撤回原因：/activity 摘要不得对普通成员显示
    const resubmitted = await api(`/api/projects/${projectId}/initiation`, {
      method: 'POST',
      body: { idempotencyKey: `s3.7-resubmit-${stamp}` }
    });
    assert.equal(resubmitted.status, 201, JSON.stringify(resubmitted.json));
    const withdrawReason = `S3.7撤回敏感原因-${stamp}`;
    const withdrawn = await api(`/api/approvals/${resubmitted.json.approval.id}/withdraw`, {
      method: 'POST',
      body: { reason: withdrawReason, idempotencyKey: `s3.7-withdraw-${stamp}` }
    });
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.json));

    const memberActivity = await withUser(member.name, () =>
      api(`/api/projects/${projectId}/activity?linked=1&size=100`)
    );
    assert.equal(memberActivity.status, 200, JSON.stringify(memberActivity.json));
    const memberWithdrawItem = (memberActivity.json.items || []).find(
      (item) => item.type === 'approval.withdrawn'
    );
    assert.ok(memberWithdrawItem, '动态页应包含撤回事件');
    assert.equal(memberWithdrawItem.detailRedacted, true, '普通成员看到的审批事件应标记脱敏');
    assert.ok(
      !(memberActivity.json.items || []).some((item) => String(item.summary || '').includes(withdrawReason)),
      '动态摘要不得泄露撤回原因'
    );
    await loginAdmin();
    const adminActivity = await api(`/api/projects/${projectId}/activity?linked=1&size=100`);
    const adminWithdrawItem = (adminActivity.json.items || []).find(
      (item) => item.type === 'approval.withdrawn'
    );
    assert.ok(
      String(adminWithdrawItem?.summary || '').includes(withdrawReason),
      '管理员应看到撤回原因摘要'
    );
  } finally {
    await execSql(
      `UPDATE approvalFlows SET enabled = ${Number(flowBefore?.enabled) === 1 ? 1 : 0} WHERE flowKey = 'projectInitiation'`
    );
  }
});

test('S3.7-3：change_* 与 /changes 权限口径统一——状态机要负责人/设置，申请入口保留 project:change', async () => {
  const stamp = Date.now();
  const now = new Date().toISOString();
  await loginAdmin();
  const created = await api('/api/projects', {
    method: 'POST',
    body: { name: `S3.7变更口径-${stamp}`, owner: '陈晨' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const projectId = Number(created.json.project.id);
  await execSql(`UPDATE projects SET status = 'in_progress' WHERE id = ${projectId}`);
  const [tester] = await querySql(
    `SELECT u.id, u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
      WHERE r.key = 'tester' AND u.status = 'active' AND COALESCE(u.isService, 0) = 0
      ORDER BY u.id LIMIT 1`
  );
  assert.ok(tester, '缺少测试工程师账号');
  await execSql(
    `INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
     VALUES (${projectId}, ${tester.id}, '${tester.name}', 'member', 'admin', '${now}', '${now}')`
  );

  const testerTransition = await withUser(tester.name, () =>
    api(`/api/projects/${projectId}/transition`, {
      method: 'POST',
      body: {
        action: 'change_period',
        reason: 'S3.7 测试工程师经状态机改周期',
        startDate: '2027-01-01',
        endDate: '2027-02-01'
      }
    })
  );
  assert.equal(testerTransition.status, 403, JSON.stringify(testerTransition.json));
  assert.equal(testerTransition.json.code, 'FORBIDDEN');

  const testerSubmit = await withUser(tester.name, () =>
    api(`/api/projects/${projectId}/changes`, {
      method: 'POST',
      body: { reason: 'S3.7 测试工程师提交变更申请', notifiers: ['陈晨'] }
    })
  );
  assert.notEqual(testerSubmit.status, 403, '变更申请入口不应再只限真实负责人');
  assert.notEqual(testerSubmit.json?.code, 'FORBIDDEN');

  await loginAdmin();
  const ownerSubmit = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: {
      action: 'change_period',
      reason: 'S3.7 负责人经状态机调整周期',
      startDate: '2027-03-01',
      endDate: '2027-04-01'
    }
  });
  assert.equal(ownerSubmit.status, 202, JSON.stringify(ownerSubmit.json));
  assert.equal(ownerSubmit.json.mode, 'approval');
});

test('S3.7-4：迁移 dry-run 仅在只剩组织成员项时跳过备份', () => {
  const source = read('server/db.js');
  const backupStart = source.indexOf('function backupBeforeP0Migration()');
  assert.ok(backupStart > 0, '缺少迁移前备份函数');
  const body = source.slice(backupStart, backupStart + 900);
  assert.match(
    body,
    /pending\.length === 1 && pending\[0\] === 'org\.teamDepartment'/,
    'dry-run 只能跳过 org.teamDepartment 单独 pending 的备份'
  );
  assert.match(body, /跳过迁移前备份/, 'dry-run 时应明确跳过备份');
});

test('S3.7-5：幂等文档与实现一致——密钥长度、唯一索引、需求来源', () => {
  const doc = read('docs/pms-approval-idempotency.md');
  assert.match(doc, /1–80/, '密钥长度应为 1–80');
  assert.doesNotMatch(doc, /8–128/, '不能残留旧的长度约定');
  assert.match(doc, /80 − 前缀长度/, '需写明客户端键的实际上限口径');
  assert.match(doc, /ux_approvalInstances_idem/, '需说明幂等唯一索引');
  assert.match(doc, /ux_approvalInstances_running/, '需说明在途唯一索引');
  assert.match(doc, /mergedRequirementIds/, '需求来源应指向项目行字段');
});

test('S3.8-1：立项流启用但项目无实例时项目详情/概览/动态不 500，且幂等键按拼接后长度校验', async () => {
  const stamp = Date.now();
  await loginAdmin();
  const [flowBefore] = await querySql(
    "SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'"
  );
  try {
    await execSql("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
    const created = await api('/api/projects', {
      method: 'POST',
      body: { name: `S3.8无实例-${stamp}`, owner: '陈晨' }
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const projectId = Number(created.json.project.id);
    assert.equal(created.json.initiationApproval, null, '流程关闭时不应有实例');

    await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
    for (const path of [
      `/api/projects/${projectId}`,
      `/api/projects/${projectId}/overview`,
      `/api/projects/${projectId}/activity?linked=1`
    ]) {
      const response = await api(path);
      assert.equal(response.status, 200, `${path} 不应 500：${JSON.stringify(response.json)}`);
    }
    const detail = await api(`/api/projects/${projectId}`);
    assert.equal(detail.json.initiation.enabled, true);
    assert.equal(detail.json.initiation.status, 'none');
    assert.equal(detail.json.initiation.instanceId, null);

    const prefix = `project-initiation:${projectId}:req:`;
    const maxClientKeyLength = 80 - prefix.length;
    const tooLong = `k${'x'.repeat(maxClientKeyLength)}`;
    assert.equal(tooLong.length, maxClientKeyLength + 1);
    const rejected = await api(`/api/projects/${projectId}/initiation`, {
      method: 'POST',
      body: { idempotencyKey: tooLong }
    });
    assert.equal(rejected.status, 400, JSON.stringify(rejected.json));
    assert.match(rejected.json.message, new RegExp(`最多 ${maxClientKeyLength} 个字符`));
    assert.equal(rejected.json.code, 'INVALID_ARGUMENT');

    const acceptedKey = `short-${stamp}`;
    const accepted = await api(`/api/projects/${projectId}/initiation`, {
      method: 'POST',
      body: { idempotencyKey: acceptedKey }
    });
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    const replay = await api(`/api/projects/${projectId}/initiation`, {
      method: 'POST',
      body: { idempotencyKey: acceptedKey }
    });
    assert.equal(replay.status, 201, JSON.stringify(replay.json));
    assert.equal(
      Number(replay.json.approval.id),
      Number(accepted.json.approval.id),
      '同键重放应返回同一实例'
    );
  } finally {
    await execSql(
      `UPDATE approvalFlows SET enabled = ${Number(flowBefore?.enabled) === 1 ? 1 : 0} WHERE flowKey = 'projectInitiation'`
    );
  }
});

test('S3.8-2：代建项目被驳回后，项目负责人可见驳回原因并可重新提交', async () => {  const stamp = Date.now();
  await loginAdmin();
  const [flowBefore] = await querySql(
    "SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'"
  );
  await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectInitiation'");
  try {
    // admin 代陈晨建项目：initiator=admin，owner=陈晨
    const created = await api('/api/projects', {
      method: 'POST',
      body: { name: `S3.8代建驳回-${stamp}`, owner: '陈晨' }
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const projectId = Number(created.json.project.id);
    const instanceId = Number(created.json.initiationApproval?.id);
    assert.ok(instanceId);
    const detail = await api(`/api/approvals/${instanceId}`);
    const reviewers = (detail.json.nodes || []).find((node) => node.status === 'pending')?.reviewers || [];
    const [adminRow] = await querySql(
      "SELECT name FROM systemUsers WHERE roleId = (SELECT id FROM systemRoles WHERE key = 'admin') LIMIT 1"
    );
    const reviewer = reviewers.find((name) => name !== '陈晨') || adminRow?.name;
    assert.ok(reviewer, '缺少可执行驳回的审批人');
    const note = `S3.8 代建驳回原因-${stamp}`;
    const rejected =
      reviewer === adminRow?.name
        ? await api(`/api/approvals/${instanceId}/reject`, {
            method: 'POST',
            body: { note, idempotencyKey: `s3.8-reject-${stamp}` }
          })
        : await withUser(reviewer, () =>
            api(`/api/approvals/${instanceId}/reject`, {
              method: 'POST',
              body: { note, idempotencyKey: `s3.8-reject-${stamp}` }
            })
          );
    assert.equal(rejected.status, 200, JSON.stringify(rejected.json));

    await loginAdmin();
    const ownerView = await withUser('陈晨', () => api(`/api/projects/${projectId}`));
    assert.equal(ownerView.status, 200, JSON.stringify(ownerView.json));
    assert.equal(ownerView.json.initiation.status, 'rejected');
    assert.equal(ownerView.json.initiation.reason, note, '项目负责人应看到驳回原因');

    const resubmitted = await withUser('陈晨', () =>
      api(`/api/projects/${projectId}/initiation`, {
        method: 'POST',
        body: { idempotencyKey: `s3.8-owner-resubmit-${stamp}` }
      })
    );
    assert.equal(resubmitted.status, 201, JSON.stringify(resubmitted.json));
    assert.equal(resubmitted.json.initiation.status, 'running');
  } finally {
    await execSql(
      `UPDATE approvalFlows SET enabled = ${Number(flowBefore?.enabled) === 1 ? 1 : 0} WHERE flowKey = 'projectInitiation'`
    );
  }
});

test('S3.8-3：项目详情启动/暂停/结项/中止入口按服务端 actions 渲染，不再复刻 isProjectManager', () => {
  const source = read('src/pages/ProjectDetail.tsx');
  assert.match(source, /serverActionOf\('start'\)/, '启动入口应读取服务端 actions');
  assert.match(source, /startAction\?\.allowed/, '启动入口应按 allowed 判定，负责人无 settings 也可见');
  assert.doesNotMatch(
    source,
    /if \(isProjectManager && isPlanning && !startupActive\)/,
    '启动按钮不得再按 isProjectManager（要求 project:settings）判定'
  );
  for (const [key, variable] of [
    ['pause', 'pauseAction'],
    ['resume', 'resumeAction'],
    ['complete', 'completeAction'],
    ['abort', 'abortAction']
  ]) {
    assert.match(source, new RegExp(`serverActionOf\\('${key}'\\)`), `缺少 ${key} 动作读取`);
    assert.match(source, new RegExp(`requestProjectTransition\\(${variable}\\)`), `缺少 ${key} 入口`);
  }
  assert.match(source, /api\.transitionProject\(/, '页面必须通过 /transition 执行状态动作');
  assert.match(source, /reasonSpec/, '暂停/中止入口应按服务端原因约束渲染输入');
  assert.match(source, /setConfirmDialog\(/, '结项/恢复需二次确认');
});

test('S3.8-4：负责人无 settings 时服务端仍下发 actions.start.allowed，非负责人不可见', async () => {
  const stamp = Date.now();
  await loginAdmin();
  const [flowBefore] = await querySql(
    "SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'"
  );
  await execSql("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectInitiation'");
  try {
    const testers = await querySql(
      `SELECT u.id, u.name FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
        WHERE r.key = 'tester' AND u.status = 'active' AND COALESCE(u.isService, 0) = 0
        ORDER BY u.id LIMIT 2`
    );
    assert.ok(testers.length >= 2, '需要至少两个测试工程师账号');
    const [owner, outsider] = testers;
    const created = await api('/api/projects', {
      method: 'POST',
      body: { name: `S3.8负责人入口-${stamp}`, owner: owner.name }
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const projectId = Number(created.json.project.id);

    const ownerView = await withUser(owner.name, () => api(`/api/projects/${projectId}`));
    assert.equal(ownerView.status, 200, JSON.stringify(ownerView.json));
    const ownerStart = (ownerView.json.actions || []).find((item) => item.action === 'start');
    assert.ok(ownerStart, '负责人应拿到 start 动作');
    assert.equal(ownerStart.allowed, true, '负责人即使没有 project:settings 也应 allowed=true');
    assert.notEqual(
      ownerStart.reason,
      '只有项目负责人或项目管理权限可以发起',
      '负责人不应收到无权限提示'
    );

    const outsiderView = await withUser(outsider.name, () => api(`/api/projects/${projectId}`));
    if (outsiderView.status === 200) {
      const outsiderStart = (outsiderView.json.actions || []).find((item) => item.action === 'start');
      assert.notEqual(outsiderStart?.allowed, true, '非负责人不应对 start 有权限');
    } else {
      assert.equal(outsiderView.status, 404, '不可见项目应为 404');
    }
  } finally {
    await execSql(
      `UPDATE approvalFlows SET enabled = ${Number(flowBefore?.enabled) === 1 ? 1 : 0} WHERE flowKey = 'projectInitiation'`
    );
  }
});
