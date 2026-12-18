import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * S0 阻塞项回归：
 * - S0-2 列表 dataScope 同口径（项目 / Issue / 需求），未参与项目不可见
 * - S0-3 团队驾驶舱按 dataScope/部门收敛成员与指标
 * - S0-4 团队健康 / 管理视图按 dataScope 收敛，且不再指向已重定向路由
 * - S0-5 临时任务与基线变更审批接口在新工作台入口下可用
 * - S0-6 新建/更新角色同步 roleMenus，侧栏不再为空
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_S0_TEST_PORT || 3501);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-s0-'));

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
    const response = await request('/api/auth/login', {
      method: 'POST',
      body: { username, password: pwd },
      session
    });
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

/** 按姓名取登录态：同一账号只登录一次，后续复用（避免重复改密） */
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

/** 以指定身份执行请求，返回 { status, json } */
async function apiAs(name, pathname, options = {}) {
  const session = await sessionOf(name);
  return request(pathname, { ...options, session });
}

function parseCredentialFile(file) {
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const matched = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
    if (matched) rows.push({ name: matched[1], username: matched[2], password: matched[3] });
  }
  return rows;
}

async function querySql(sql) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  if (DatabaseSync) {
    const conn = new DatabaseSync(path.join(DATA_DIR, 'pms.db'), { readOnly: true });
    try {
      return conn.prepare(sql).all();
    } finally {
      conn.close();
    }
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(path.join(DATA_DIR, 'pms.db'));
  try {
    return conn.all(sql);
  } finally {
    conn.close();
  }
}

async function execSql(sql) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  if (DatabaseSync) {
    const conn = new DatabaseSync(path.join(DATA_DIR, 'pms.db'));
    try {
      conn.exec('PRAGMA busy_timeout = 5000;');
      conn.exec(sql);
    } finally {
      conn.close();
    }
    return;
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(path.join(DATA_DIR, 'pms.db'));
  try {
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

test('S0-2：项目/Issue/需求列表同口径，未参与项目与跨部门筛选均被后端口径拦住', async () => {
  const stamp = '2026-12-18T00:00:00.000Z';
  await execSql(`
    INSERT INTO projects (code, name, description, goal, owner, status, priority, createdAt, updatedAt)
    VALUES ('S0-UNRELATED', 'S0 无关项目', '', '', '林一', 'in_progress', 'P2', '${stamp}', '${stamp}');
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, createdAt, updatedAt)
    VALUES ('S0-ISS-UNRELATED', (SELECT id FROM projects WHERE code = 'S0-UNRELATED'), 'S0 无关 Issue', '', 'risk', 'P1', 'open', '林一', '林一', '${stamp}', '${stamp}');
  `);
  const unrelatedProject = Number((await querySql("SELECT id FROM projects WHERE code = 'S0-UNRELATED'"))[0].id);
  const unrelatedIssue = Number((await querySql("SELECT id FROM issues WHERE code = 'S0-ISS-UNRELATED'"))[0].id);

  const adminProjects = await apiAs('admin', '/api/projects?page=1&size=50');
  assert.equal(adminProjects.status, 200);
  const adminIds = (adminProjects.json.items || adminProjects.json.projects).map((item) => item.id);
  assert.ok(adminIds.includes(unrelatedProject), '管理员应能看到新项目');

  const guestProjects = await apiAs('沈悦', '/api/projects?page=1&size=50');
  assert.equal(guestProjects.status, 200, JSON.stringify(guestProjects.json));
  const guestIds = (guestProjects.json.items || guestProjects.json.projects).map((item) => Number(item.id));
  assert.ok(!guestIds.includes(unrelatedProject), '游客不应看到与自己无关的项目');
  assert.equal(guestProjects.json.canViewAll, false);

  // 每个可见项目都必须有明确关系：负责、承担任务、项目成员或参与的 Issue
  const relatedRows = await querySql(`
    SELECT id AS projectId FROM projects WHERE owner = '沈悦'
    UNION SELECT projectId FROM tasks WHERE assignee = '沈悦' OR assignees LIKE '%沈悦%'
    UNION SELECT projectId FROM projectMembers WHERE userName = '沈悦'
    UNION SELECT projectId FROM issues WHERE reporter = '沈悦' OR owner = '沈悦'
    UNION SELECT projectId FROM projectChanges WHERE applicant = '沈悦'
  `);
  const relatedIds = new Set(relatedRows.map((row) => Number(row.projectId)));
  for (const id of guestIds) {
    assert.ok(relatedIds.has(id), `项目 ${id} 没有与游客的直接关系，疑似越权`);
  }

  const guestIssues = await apiAs('沈悦', '/api/issues');
  assert.equal(guestIssues.status, 200);
  assert.ok(!guestIssues.json.issues.some((issue) => issue.id === unrelatedIssue), '游客不应看到无关项目的 Issue');
  for (const issue of guestIssues.json.issues) {
    const visible =
      guestIds.includes(Number(issue.projectId)) || issue.reporter === '沈悦' || (!issue.projectId && issue.owner === '沈悦');
    assert.ok(visible, `Issue ${issue.id} 不在游客可见范围内`);
  }

  const guestRequirements = await apiAs('沈悦', '/api/requirements?page=1&size=50');
  assert.equal(guestRequirements.status, 200);
  assert.equal((guestRequirements.json.items || guestRequirements.json.requirements || []).length, 0);

  const forbidden = await apiAs('沈悦', '/api/issues?departmentId=2');
  assert.equal(forbidden.status, 403, JSON.stringify(forbidden.json));
  assert.equal(forbidden.json.code, 'DEPARTMENT_FORBIDDEN');

  const adminDept = await apiAs('admin', '/api/issues?departmentId=1');
  assert.equal(adminDept.status, 200);
});

test('S0-3：团队驾驶舱按部门收敛成员、团队数与项目指标', async () => {
  const adminCockpit = await apiAs('admin', '/api/team/cockpit');
  assert.equal(adminCockpit.status, 200, JSON.stringify(adminCockpit.json));
  const adminScope = adminCockpit.json.scope;
  assert.ok(adminScope.memberCount > 0);
  assert.equal(adminScope.teamCount, (await querySql('SELECT COUNT(*) AS c FROM teams'))[0].c);

  const leadCockpit = await apiAs('罗川', '/api/team/cockpit');
  assert.equal(leadCockpit.status, 200, JSON.stringify(leadCockpit.json));
  const leadScope = leadCockpit.json.scope;
  assert.equal(leadScope.dataScope, 'department');
  assert.deepEqual(leadScope.departmentIds, [1]);
  assert.ok(leadScope.memberCount < adminScope.memberCount, '部门口径的成员数应小于全量');
  assert.equal(leadScope.teamCount, 1, '工控软件室的驾驶舱只覆盖 1 个团队');
  assert.ok(
    leadCockpit.json.management.projects.total < adminCockpit.json.management.projects.total,
    '部门口径的项目总数应小于全量'
  );
  const deptMembers = new Set(
    (await querySql(`
      SELECT u.name FROM teamMembers m
      JOIN systemUsers u ON u.id = m.userId
      JOIN teams t ON t.id = m.teamId
      WHERE t.departmentId = 1
    `)).map((row) => row.name)
  );
  for (const project of leadCockpit.json.management.projects.pipeline) {
    assert.ok(deptMembers.has(project.owner), `项目 ${project.code} 的负责人不在本部门口径内`);
  }
  assert.ok(
    leadCockpit.json.management.reports.writers <= leadScope.memberCount,
    '日报应到人数不得超过成员口径'
  );
  // 部门项目的负责人/成员/任务承担人也属于本页人员口径，但部门外的纯团队成员不应出现
  const deptCandidateNames = new Set([
    ...deptMembers,
    ...(
      await querySql(`
        SELECT p.owner AS name FROM projects p WHERE p.departmentId = 1
        UNION SELECT pm.userName AS name FROM projectMembers pm JOIN projects p ON p.id = pm.projectId WHERE p.departmentId = 1
        UNION SELECT t.assignee AS name FROM tasks t JOIN projects p ON p.id = t.projectId WHERE p.departmentId = 1
      `)
    )
      .map((row) => row.name)
      .filter(Boolean)
  ]);
  for (const name of leadCockpit.json.management.reports.missing) {
    assert.ok(deptCandidateNames.has(name), `缺失日报名单出现部门外成员：${name}`);
  }
  assert.ok(
    !leadCockpit.json.management.reports.missing.includes('邵宁'),
    '综合管理室的团队管理不应出现在工控软件室的日报口径里'
  );
});

test('S0-4：团队健康与管理视图按 dataScope 收敛，且不再指向已重定向路由', async () => {
  const stamp = new Date().toISOString();
  const projectId = Number((await querySql("SELECT id FROM projects WHERE code = 'PM-2026-002'"))[0].id);
  await execSql(`
    INSERT INTO tempTaskRequests (projectId, title, reason, estimateHours, assignee, status, appliedAt)
    VALUES (${projectId}, 'S0-4 临时任务', '范围收敛验证', 4, '陈晨', 'pending', '${stamp}');
    INSERT INTO baselineChanges (projectId, source, reason, bacBefore, bacAfter, status, applicant, appliedAt)
    VALUES (${projectId}, 'manual', 'S0-4 基线变更', 100, 110, 'pending', '陈晨', '${stamp}');
  `);

  const adminHealth = await apiAs('admin', '/api/health/overview');
  assert.equal(adminHealth.status, 200);
  assert.ok(adminHealth.json.projects.length > 0);

  const leadCockpit = await apiAs('罗川', '/api/team/cockpit');
  assert.equal(leadCockpit.status, 200);
  const leadMemberCount = leadCockpit.json.scope.memberCount;

  const leadHealth = await apiAs('罗川', '/api/health/overview');
  assert.equal(leadHealth.status, 200);
  assert.ok(leadHealth.json.projects.length < adminHealth.json.projects.length, '部门健康矩阵应少于全量');
  const dept2ProjectIds = new Set(
    (await querySql('SELECT id FROM projects WHERE departmentId = 2')).map((row) => Number(row.id))
  );
  for (const project of leadHealth.json.projects) {
    assert.ok(!dept2ProjectIds.has(Number(project.projectId)), `健康矩阵出现部门外项目：${project.code}`);
  }

  const leadOverview = await apiAs('罗川', '/api/management/overview');
  assert.equal(leadOverview.status, 200);
  assert.equal(leadOverview.json.health.projects.length, leadHealth.json.projects.length, '总览与健康矩阵口径应一致');
  assert.ok(
    leadOverview.json.dataQuality.submission.members.length <= leadMemberCount,
    '数据质量的人员数不得超过驾驶舱成员口径'
  );
  for (const member of leadOverview.json.dataQuality.submission.members) {
    assert.ok(!['邵宁', '苏禾'].includes(member.userName), `数据质量出现部门外成员：${member.userName}`);
  }

  const leadResources = await apiAs('罗川', '/api/management/resources');
  assert.equal(leadResources.status, 200);
  assert.ok(leadResources.json.members.length <= leadMemberCount);
  for (const member of leadResources.json.members) {
    assert.ok(!['邵宁', '苏禾'].includes(member.userName), `资源负荷出现部门外成员：${member.userName}`);
  }

  const leadEffort = await apiAs('罗川', '/api/management/effort-mix');
  assert.equal(leadEffort.status, 200);
  for (const member of leadEffort.json.members) {
    assert.ok(!['邵宁', '苏禾'].includes(member.userName), `工时投向出现部门外成员：${member.userName}`);
  }

  const leadChanges = await apiAs('罗川', '/api/management/changes-risks');
  assert.equal(leadChanges.status, 200);
  const scopedTemp = leadChanges.json.tempTasks.find((row) => row.title === 'S0-4 临时任务');
  const scopedBaseline = leadChanges.json.baselineChanges.find((row) => row.reason === 'S0-4 基线变更');
  assert.ok(scopedTemp, '本部门临时任务应出现在变更风险里');
  assert.ok(scopedBaseline, '本部门基线变更应出现在变更风险里');
  assert.equal(scopedTemp.link, '/workbench');
  assert.equal(scopedBaseline.link, '/workbench');

  const links = [
    ...leadChanges.json.baselineChanges.map((row) => row.link),
    ...leadChanges.json.tempTasks.map((row) => row.link),
    ...leadChanges.json.alerts.map((row) => row.link),
    ...leadChanges.json.issues.map((row) => row.link),
    ...leadOverview.json.dataQuality.acceptance.items.map((row) => row.link)
  ];
  for (const link of links) {
    assert.ok(
      !/^\/(changes|alerts|acceptances)\b/.test(link),
      `链接仍指向已重定向路由：${link}`
    );
  }
});

test('S0-5：临时任务与基线变更审批接口在新工作台入口下可用', async () => {
  const stamp = new Date().toISOString();
  const projectId = Number(
    (await querySql("SELECT id FROM projects WHERE code = 'PM-2026-002'"))[0].id
  );
  await execSql(`
    INSERT INTO tempTaskRequests (projectId, title, reason, estimateHours, assignee, status, appliedAt)
    VALUES (${projectId}, 'S0 临时任务', '回归验证', 6, '陈晨', 'pending', '${stamp}');
    INSERT INTO baselineChanges (projectId, source, reason, bacBefore, bacAfter, status, applicant, appliedAt)
    VALUES (${projectId}, 'manual', 'S0 基线变更', 100, 120, 'pending', '陈晨', '${stamp}');
  `);

  const workbench = await apiAs('罗川', '/api/workbench?scope=self&view=quadrants');
  assert.equal(workbench.status, 200, '新工作台接口应可用');

  const pendingTasks = await apiAs('罗川', '/api/temp-tasks?status=pending');
  assert.equal(pendingTasks.status, 200);
  const tempRow = pendingTasks.json.tempTasks.find((row) => row.title === 'S0 临时任务');
  assert.ok(tempRow, '待审批区应能读到临时任务');
  const tempDecision = await apiAs('罗川', `/api/temp-tasks/${tempRow.id}/decision`, {
    method: 'POST',
    body: { result: 'approved', note: 'S0 验证通过' }
  });
  assert.equal(tempDecision.status, 200, JSON.stringify(tempDecision.json));
  assert.equal(tempDecision.json.status, 'approved');

  const pendingChanges = await apiAs('罗川', '/api/baseline-changes?status=pending');
  assert.equal(pendingChanges.status, 200);
  const changeRow = pendingChanges.json.changes.find((row) => row.reason === 'S0 基线变更');
  assert.ok(changeRow, '待审批区应能读到基线变更');
  const changeDecision = await apiAs('罗川', `/api/baseline-changes/${changeRow.id}/decision`, {
    method: 'POST',
    body: { result: 'approved', note: 'S0 验证通过' }
  });
  assert.equal(changeDecision.status, 200, JSON.stringify(changeDecision.json));
  assert.equal(changeDecision.json.status, 'approved');
});

test('S0-6：新建/更新角色同步 roleMenus，新角色登录后侧栏非空', async () => {
  const created = await apiAs('admin', '/api/system/roles', {
    method: 'POST',
    body: { key: 's0-menu-role', label: 'S0 菜单角色', dataScope: 'project', permissions: ['issue:view'] }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const roleId = created.json.role.id;

  const bound = await querySql(`SELECT COUNT(*) AS c FROM roleMenus WHERE roleId = ${roleId}`);
  assert.ok(Number(bound[0].c) > 0, '新角色必须写入 roleMenus');

  const user = await apiAs('admin', '/api/system/users', {
    method: 'POST',
    body: { name: 'S0 菜单用户', roleId }
  });
  assert.equal(user.status, 201, JSON.stringify(user.json));
  accounts.set('S0 菜单用户', {
    username: user.json.user.username,
    password: user.json.initialPassword
  });

  const menus = await apiAs('S0 菜单用户', '/api/menus');
  assert.equal(menus.status, 200);
  assert.ok(menus.json.menus.length > 0, '新角色登录后侧栏菜单不应为空');

  const before = Number((await querySql(`SELECT COUNT(*) AS c FROM roleMenus WHERE roleId = ${roleId}`))[0].c);
  const patched = await apiAs('admin', `/api/system/roles/${roleId}`, {
    method: 'PATCH',
    body: { permissions: ['issue:view', 'workbench:view'] }
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  const after = Number((await querySql(`SELECT COUNT(*) AS c FROM roleMenus WHERE roleId = ${roleId}`))[0].c);
  assert.ok(after > before, '追加权限后应同步补齐菜单绑定');

  const menusAfter = await apiAs('S0 菜单用户', '/api/menus');
  const flatten = (nodes) => nodes.flatMap((node) => [node, ...flatten(node.children || [])]);
  assert.ok(
    flatten(menusAfter.json.menus).some((node) => node.key === 'workbench'),
    '追加 workbench:view 后应出现「我的工作」入口'
  );

  const putBefore = Number((await querySql(`SELECT COUNT(*) AS c FROM roleMenus WHERE roleId = ${roleId}`))[0].c);
  const put = await apiAs('admin', `/api/system/roles/${roleId}/permissions`, {
    method: 'PUT',
    body: { permissions: ['issue:view', 'workbench:view', 'daily:write', 'weekly:view'] }
  });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  const putAfter = Number((await querySql(`SELECT COUNT(*) AS c FROM roleMenus WHERE roleId = ${roleId}`))[0].c);
  assert.ok(putAfter > putBefore, '权限矩阵保存后也应同步菜单绑定');
});
