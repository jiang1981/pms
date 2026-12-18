import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { statusUpdateWindowAt } from '../server/status-window.js';
import { statusUpdateWindowOptions } from '../server/status-window.js';
import { p2Flag } from '../server/p2-flags.js';
import { canonicalDetailQuery, resolveDetailTab } from '../src/lib/detail-tabs.ts';

/**
 * P1a 后端冒烟（契约 pms-p1-system-contract §8.3 / approval-engine §14 核心路径）：
 * 覆盖迁移幂等、审批创建/推进/驳回/撤回/幂等/并发/唯一 running、令牌上限与 scope、
 * 最后管理员保护、菜单环、成员裁剪、旧 URL 兼容、备份可打开。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_P1_TEST_PORT || 3401);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p1-'));

let child = null;
let adminPassword = '';
const cookies = new Map();
let csrfToken = '';

function cookieHeader(session = null) {
  const jar = session ? session.cookies : cookies;
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function storeCookies(response, session = null) {
  const jar = session ? session.cookies : cookies;
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = raw.split(';')[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!value) jar.delete(name);
    else jar.set(name, value);
  }
  const csrf = jar.get('pms_csrf');
  if (csrf) {
    if (session) session.csrf = csrf;
    else csrfToken = csrf;
  }
}

async function request(pathname, { method = 'GET', body, csrf = true, bearer = '', headers: extra = {}, session = null } = {}) {
  const headers = { ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const jar = session ? session.cookies : cookies;
  if (jar.size) headers.cookie = cookieHeader(session);
  const token = session ? session.csrf : csrfToken;
  if (csrf && !['GET', 'HEAD'].includes(method) && token) headers['x-pms-csrf'] = token;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  storeCookies(response, session);
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

const api = (pathname, options) => request(pathname, options);

function parseAdminPassword(file) {
  const content = fs.readFileSync(file, 'utf8');
  const matched = content.match(/初始密码[：:]\s*(\S+)/);
  if (!matched) throw new Error('未能解析管理员初始密码');
  return matched[1];
}

async function loginSession(username, password) {
  const attempt = async (pwd) => {
    const session = { cookies: new Map(), csrf: '' };
    const response = await request('/api/auth/login', { method: 'POST', csrf: false, body: { username, password: pwd }, session });
    return { response, session, pwd };
  };
  let result = await attempt(password);
  if (result.response.status !== 200) result = await attempt(`${password}z`);
  assert.equal(result.response.status, 200, `登录失败：${username}`);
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

/** 登录并回写最新密码，避免二次登录仍用一次性密码 */
async function loginUser(user) {
  const { session, password } = await loginSession(user.username, user.password);
  user.password = password;
  return session;
}

async function loginAs(username, password) {
  const session = await loginSession(username, password);
  cookies.clear();
  for (const [name, value] of session.session.cookies) cookies.set(name, value);
  csrfToken = session.session.csrf;
  return session.session;
}

async function withUser(user, run) {
  const snapshot = { cookies: new Map(cookies), csrf: csrfToken };
  const session = await loginUser(user);
  cookies.clear();
  for (const [name, value] of session.cookies) cookies.set(name, value);
  csrfToken = session.csrf;
  try {
    return await run();
  } finally {
    cookies.clear();
    for (const [name, value] of snapshot.cookies) cookies.set(name, value);
    csrfToken = snapshot.csrf;
  }
}

async function createUser(name, roleKey) {
  const roles = await api('/api/system/roles');
  assert.equal(roles.status, 200);
  const role = roles.json.roles.find((item) => item.key === roleKey);
  assert.ok(role, `角色 ${roleKey} 不应为空`);
  const created = await api('/api/system/users', { method: 'POST', body: { name, roleId: role.id } });
  assert.equal(created.status, 201, `创建账号 ${name} 失败：${JSON.stringify(created.json)}`);
  return { id: created.json.user.id, username: created.json.user.username, password: created.json.initialPassword };
}

async function querySql(sql, file = path.join(DATA_DIR, 'pms.db')) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  if (DatabaseSync) {
    const conn = new DatabaseSync(file, { readOnly: true });
    try {
      return conn.prepare(sql).all();
    } finally {
      conn.close();
    }
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(file);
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
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume();
  child.stderr.resume();
}

let reviewerA = null;
let reviewerB = null;
let outsider = null;

async function writableProjectId() {
  const rows = await querySql(
    "SELECT id FROM projects WHERE status NOT IN ('completed', 'archived') ORDER BY id LIMIT 1"
  );
  assert.ok(rows.length, '应存在可写入的项目');
  return Number(rows[0].id);
}

async function insertRequirement(code, status = 'withdrawn') {
  await execSql(
    `INSERT INTO requirements (code, title, description, category, priority, source, proposer, businessValue, acceptanceCriteria, status, createdAt, updatedAt)
     VALUES ('${code}', 'P1 测试需求 ${code}', '', '业务需求', 'P2', '内部提出', '陈晨', '', '', '${status}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const rows = await querySql(`SELECT id FROM requirements WHERE code = '${code}'`);
  return Number(rows[0].id);
}

test.before(async () => {
  spawnServer();
  await waitForHealth();
  adminPassword = parseAdminPassword(path.join(DATA_DIR, 'initial-credentials-admin.txt'));
  await loginAs('admin', adminPassword);
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
});

test('迁移：7 个 flowKey、schemaMeta、旧实例投影与备份可用', async () => {
  const flows = await api('/api/system/approval-flows');
  assert.equal(flows.status, 200);
  assert.equal(flows.json.flows.length, 7);
  const byKey = new Map(flows.json.flows.map((flow) => [flow.flowKey, flow]));
  assert.equal(byKey.get('projectInitiation').enabled, false);
  // P5a：upgradePublish 启用并补齐三节点（知会 → 质量评审 → 发布经理）
  assert.equal(byKey.get('upgradePublish').enabled, true);
  assert.equal(byKey.get('upgradePublish').steps.length, 3);
  assert.equal(byKey.get('taskAcceptance').enabled, true);
  assert.equal(byKey.get('projectClose').enabled, true);
  assert.equal(byKey.get('projectClose').steps.length, 3);
  assert.ok(byKey.get('requirementReview').steps.length >= 1);

  // 7 个 flowKey 均可配置：改 taskAcceptance 再恢复默认
  const edited = await api('/api/system/approval-flows/taskAcceptance', {
    method: 'PUT',
    body: {
      steps: [
        {
          stepKey: 'acceptance',
          label: '验收确认（改）',
          candidateSource: 'projectOwner',
          requiredPermission: 'project:task'
        }
      ]
    }
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.flow.steps[0].label, '验收确认（改）');
  const reset = await api('/api/system/approval-flows/taskAcceptance/reset', { method: 'POST', body: {} });
  assert.equal(reset.status, 200);
  assert.equal(reset.json.flow.steps[0].label, '完成验收');

  // P1.5 会写 p1.5.*，这里只校验 P1 自身的三个 schema 键
  const meta = await querySql(
    "SELECT key, value FROM schemaMeta WHERE key IN ('p1.approval','p1.system','p1.tokens') ORDER BY key"
  );
  assert.deepEqual(
    meta.map((row) => row.key),
    ['p1.approval', 'p1.system', 'p1.tokens']
  );

  // 旧需求评审节点与统一实例节点一一对应（数量、顺序、评审人、结论）
  const legacySources = [
    ['requirementReviewNodes', 'requirementId', 'requirement'],
    ['requirementChangeNodes', 'changeId', 'requirementChange'],
    ['projectChangeNodes', 'changeId', 'projectChange'],
    ['softwareReviewNodes', 'reviewId', 'softwareVersion']
  ];
  let compared = 0;
  for (const [table, column, bizType] of legacySources) {
    const legacyRows = await querySql(
      `SELECT ${column} AS parentId, roleKey, sequence, reviewers, decision FROM ${table} ORDER BY ${column}, sequence`
    );
    if (!legacyRows.length) continue;
    const parentId = Number(legacyRows[0].parentId);
    const unified = await querySql(
      `SELECT n.stepKey, n.sequence, n.reviewers, n.status, n.decision
       FROM approvalNodes n JOIN approvalInstances i ON i.id = n.instanceId
       WHERE i.bizType = '${bizType}' AND i.legacyId = ${parentId}
       ORDER BY n.sequence`
    );
    const legacyNodes = legacyRows.filter((row) => Number(row.parentId) === parentId);
    assert.equal(unified.length, legacyNodes.length, `${table} 节点数应与统一实例一致`);
    for (let index = 0; index < legacyNodes.length; index += 1) {
      assert.equal(unified[index].stepKey, legacyNodes[index].roleKey);
      assert.equal(Number(unified[index].sequence), Number(legacyNodes[index].sequence));
      assert.deepEqual(JSON.parse(unified[index].reviewers), JSON.parse(legacyNodes[index].reviewers));
      const decisionMap = {
        approved: 'approved',
        rejected: 'rejected',
        pending: 'pending',
        notified: 'notified',
        skipped: 'skipped'
      };
      assert.equal(
        unified[index].status,
        decisionMap[legacyNodes[index].decision] || 'pending',
        `${table} 节点结论应与旧表一致`
      );
    }
    compared += 1;
  }
  const acceptanceRows = await querySql('SELECT COUNT(*) AS count FROM taskAcceptances');
  const unifiedAcceptance = await querySql(
    "SELECT COUNT(*) AS count FROM approvalInstances WHERE bizType = 'taskAcceptance' AND legacyId IS NOT NULL"
  );
  assert.equal(Number(unifiedAcceptance[0].count), Number(acceptanceRows[0].count));
  compared += 1;
  assert.ok(compared >= 1, '至少应有一类旧审批链完成回填比对');

  const backups = fs
    .readdirSync(path.join(DATA_DIR, 'backups'))
    .filter((name) => name.endsWith('.db'))
    .map((name) => ({ name, size: fs.statSync(path.join(DATA_DIR, 'backups', name)).size }))
    .sort((a, b) => b.size - a.size);
  assert.ok(backups.length > 0, '迁移前应生成备份');
  const tables = await querySql(
    "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    path.join(DATA_DIR, 'backups', backups[0].name)
  );
  assert.ok(Number(tables[0].count) > 0, '备份库应可打开且包含业务表');
});

test('旧 URL 兼容：GET /api/system/flows 保留 key/flowKey 与节点', async () => {
  const legacy = await api('/api/system/flows');
  assert.equal(legacy.status, 200);
  assert.equal(legacy.json.flows.length, 3);
  const requirement = legacy.json.flows.find((flow) => flow.flowKey === 'requirementReview');
  assert.ok(requirement);
  assert.equal(requirement.key, 'requirement');
  assert.ok(Array.isArray(requirement.steps));
  assert.ok(requirement.steps.every((step) => step.key && step.stepKey));
});

test('系统管理：用户、角色、最后管理员与成员裁剪', async () => {
  reviewerA = await createUser('评审甲', 'developer');
  reviewerB = await createUser('评审乙', 'developer');
  outsider = await createUser('无关丙', 'guest');

  const members = await api('/api/members');
  assert.equal(members.status, 200);
  const self = members.json.members.find((member) => member.name === '林一');
  assert.ok(self);
  assert.equal(Object.hasOwn(self, 'email'), false, '/api/members 不应返回邮箱');
  assert.equal(Object.hasOwn(self, 'employeeId'), false, '/api/members 不应返回工号');

  const invalidScope = await api('/api/system/roles', {
    method: 'POST',
    body: { key: 'scope-bad', label: '非法档位', dataScope: 'everyone', permissions: ['issue:create'] }
  });
  assert.equal(invalidScope.status, 400);

  const role = await api('/api/system/roles', {
    method: 'POST',
    body: { key: 'p1-reviewer', label: 'P1 评审角色', dataScope: 'department', permissions: ['requirement:review'] }
  });
  assert.equal(role.status, 201);
  assert.equal(role.json.role.dataScope, 'department');

  // 最后管理员保护：移除 admin 角色的 system:role 权限
  const rbac = await api('/api/system/roles');
  const adminRole = rbac.json.roles.find((item) => item.key === 'admin');
  const removeRole = await api(`/api/system/roles/${adminRole.id}/permissions`, {
    method: 'PUT',
    body: {
      dataScope: 'all',
      permissions: adminRole.permissions.filter((key) => key !== 'system:role')
    }
  });
  assert.equal(removeRole.status, 409);
  assert.equal(removeRole.json.code, 'LAST_ADMIN_PROTECTED');

  // 不能改自己的角色/状态
  const selfUser = (await api('/api/system/rbac')).json.users.find((user) => user.name === '林一');
  const selfPatch = await api(`/api/system/users/${selfUser.id}`, { method: 'PATCH', body: { status: 'disabled' } });
  assert.equal(selfPatch.status, 409);
  assert.equal(selfPatch.json.code, 'USER_SELF_OPERATION');
});

test('菜单：成环与有子节点删除拦截', async () => {
  const created = await api('/api/system/menus', {
    method: 'POST',
    body: { key: 'p1-menu', label: 'P1 菜单', type: 'group', parentKey: 'system', permissionKeys: [] }
  });
  assert.equal(created.status, 201);
  const tree = created.json.tree || created.json.items;
  const findMenu = (nodes) => {
    for (const node of nodes) {
      if (node.key === 'p1-menu') return node;
      const hit = findMenu(node.children || []);
      if (hit) return hit;
    }
    return null;
  };
  const menu = findMenu(tree);
  assert.ok(menu);

  const child = await api('/api/system/menus', {
    method: 'POST',
    body: { key: 'p1-menu-child', label: 'P1 子菜单', type: 'page', path: '/p1-child', parentKey: 'p1-menu' }
  });
  assert.equal(child.status, 201);

  const cycle = await api(`/api/system/menus/${menu.id}`, { method: 'PATCH', body: { parentKey: 'p1-menu-child' } });
  assert.equal(cycle.status, 400);
  assert.equal(cycle.json.code, 'MENU_CYCLE');

  const blocked = await api(`/api/system/menus/${menu.id}`, { method: 'DELETE' });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, 'MENU_IN_USE');
});

test('系统管理：通知模板/偏好、影响面、离职交接、权限目录与会话', async () => {
  const session = await api('/api/session');
  assert.equal(session.status, 200);
  assert.ok(Array.isArray(session.json.permissions));
  assert.ok(session.json.permissions.includes('system:menu'));
  assert.ok(session.json.permissionsVersion);

  const catalog = await api('/api/system/permissions');
  assert.equal(catalog.status, 200);
  assert.ok(catalog.json.groups.some((group) => group.key === 'system'));
  assert.ok(catalog.json.dataScopes.length === 5);

  const templates = await api('/api/system/notification-templates');
  assert.equal(templates.status, 200);
  assert.ok(templates.json.items.length >= 13);
  const invalid = await api('/api/system/notification-templates/approval.todo', {
    method: 'PUT',
    body: { subject: '待办：{{unknownVar}}', body: '{{title}}' }
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, 'TEMPLATE_VARIABLE_INVALID');
  const updated = await api('/api/system/notification-templates/approval.todo', {
    method: 'PUT',
    body: { subject: '待办：{{title}}', body: '{{initiator}} 提交了 {{flowLabel}}：{{link}}' }
  });
  assert.equal(updated.status, 200);

  const prefs = await api('/api/me/notification-preferences');
  assert.equal(prefs.status, 200);
  const saved = await api('/api/me/notification-preferences', {
    method: 'PUT',
    body: { kind: 'approval', channels: ['inbox', 'im'], quietHoursStart: '22:00', quietHoursEnd: '08:00' }
  });
  assert.equal(saved.status, 200);
  const reloaded = await api('/api/me/notification-preferences');
  const approvalPref = reloaded.json.items.find((item) => item.kind === 'approval');
  assert.deepEqual(approvalPref.channels, ['inbox', 'im']);

  const outbox = await api('/api/system/notification-outbox');
  assert.equal(outbox.status, 200);
  assert.ok(Array.isArray(outbox.json.items));

  // 影响面 + 离职交接
  const handover = await createUser('交接丁', 'developer');
  const impact = await api(`/api/system/users/${handover.id}/impact`);
  assert.equal(impact.status, 200);
  assert.ok(impact.json.impact);
  assert.equal(typeof impact.json.blocking, 'boolean');
  const offboard = await api(`/api/system/users/${handover.id}/offboard`, {
    method: 'POST',
    body: { transferTo: '林一', reason: '调岗' }
  });
  assert.equal(offboard.status, 200, JSON.stringify(offboard.json));
  assert.equal(offboard.json.disabled, true);
  const disabled = await api(`/api/system/users/${handover.id}`);
  assert.equal(disabled.status, 200);
  assert.equal(disabled.json.user.status, 'disabled');

  // 旧 rbac 兼容结构
  const rbac = await api('/api/system/rbac');
  assert.equal(rbac.status, 200);
  assert.ok(Array.isArray(rbac.json.permissionGroups));
  assert.ok(Array.isArray(rbac.json.roles));
  assert.ok(Array.isArray(rbac.json.users));
  assert.ok(rbac.json.roles.every((role) => Array.isArray(role.permissions)));
});

test('审批创建：幂等重放、同键不同体、唯一 running、停用流程', async () => {
  const flow = await api('/api/system/approval-flows/requirementReview', { method: 'PUT',
    body: {
      steps: [
        {
          stepKey: 'p1a',
          label: '评审甲节点',
          candidateSource: 'specified',
          defaultReviewers: ['评审甲'],
          requiredPermission: 'requirement:review',
          checklist: ['需求背景属实']
        },
        {
          stepKey: 'p1b',
          label: '评审乙节点',
          candidateSource: 'specified',
          defaultReviewers: ['评审乙'],
          requiredPermission: 'requirement:review'
        }
      ]
    }
  });
  assert.equal(flow.status, 200);
  assert.equal(flow.json.flow.steps.length, 2);

  const requirementId = await insertRequirement('REQ-P1-001');
  const payload = {
    flowKey: 'requirementReview',
    bizType: 'requirement',
    bizId: requirementId,
    nodes: [
      { stepKey: 'p1a', reviewers: ['评审甲'] },
      { stepKey: 'p1b', reviewers: ['评审乙'] }
    ]
  };
  const created = await api('/api/approvals', {
    method: 'POST',
    body: payload,
    headers: { 'Idempotency-Key': 'create-REQ-P1-001' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.instance.status, 'running');
  assert.equal(created.json.instance.currentStepKey, 'p1a');
  const instanceId = created.json.instance.id;
  const nodeIds = created.json.nodes.map((node) => node.id);

  const replay = await api('/api/approvals', {
    method: 'POST',
    body: payload,
    headers: { 'Idempotency-Key': 'create-REQ-P1-001' }
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.replayed, true);
  assert.equal(replay.json.instance.id, instanceId);

  const conflict = await api('/api/approvals', {
    method: 'POST',
    body: { ...payload, nodes: [{ stepKey: 'p1a', reviewers: ['评审乙'] }, { stepKey: 'p1b', reviewers: ['评审乙'] }] },
    headers: { 'Idempotency-Key': 'create-REQ-P1-001' }
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.code, 'APPROVAL_IDEMPOTENCY_CONFLICT');

  const running = await api('/api/approvals', {
    method: 'POST',
    body: payload,
    headers: { 'Idempotency-Key': 'create-REQ-P1-001-second' }
  });
  assert.equal(running.status, 409);
  assert.equal(running.json.code, 'APPROVAL_ALREADY_RUNNING');

  const mismatch = await api('/api/approvals', {
    method: 'POST',
    body: { ...payload, bizId: (await insertRequirement('REQ-P1-002')), nodes: [{ stepKey: 'p1a', reviewers: ['评审甲'] }] },
    headers: { 'Idempotency-Key': 'create-mismatch' }
  });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.json.code, 'APPROVAL_CHAIN_MISMATCH');

  const disabled = await api('/api/approvals', {
    method: 'POST',
    body: { flowKey: 'projectInitiation', bizType: 'project', bizId: 1, nodes: [{ stepKey: 'departmentManager', reviewers: ['林一'] }] },
    headers: { 'Idempotency-Key': 'create-initiation' }
  });
  assert.equal(disabled.status, 409);
  assert.equal(disabled.json.code, 'APPROVAL_FLOW_DISABLED');

  const missingKey = await api('/api/approvals', { method: 'POST', body: payload });
  assert.equal(missingKey.status, 400);
  assert.equal(missingKey.json.code, 'IDEMPOTENCY_KEY_REQUIRED');

  // 供后续用例继续使用
  globalThis.__p1 = { instanceId, nodeIds, requirementId };
});

test('审批推进：非当前节点、非候选人、清单未勾、乐观锁、逐节点通过', async () => {
  const { instanceId, nodeIds } = globalThis.__p1;
  const current = await api(`/api/approvals/${instanceId}`);
  assert.equal(current.status, 200);
  assert.equal(current.json.instance.version, 1);

  await withUser(reviewerB, async () => {
    const notActive = await api(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId: nodeIds[1], expectedVersion: 1 },
      headers: { 'Idempotency-Key': 'approve-not-active' }
    });
    assert.equal(notActive.status, 409);
    assert.equal(notActive.json.code, 'APPROVAL_NODE_NOT_ACTIVE');
  });

  await withUser(outsider, async () => {
    const invisible = await api(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId: nodeIds[0], expectedVersion: 1 },
      headers: { 'Idempotency-Key': 'approve-outsider' }
    });
    assert.equal(invisible.status, 404, JSON.stringify(invisible.json));
  });

  // 发起人可查看实例但不是评审人 → 403 NOT_CANDIDATE
  const notCandidate = await api(`/api/approvals/${instanceId}/approve`, {
    method: 'POST',
    body: { nodeId: nodeIds[0], expectedVersion: 1 },
    headers: { 'Idempotency-Key': 'approve-initiator' }
  });
  assert.equal(notCandidate.status, 403, JSON.stringify(notCandidate.json));
  assert.equal(notCandidate.json.code, 'APPROVAL_NOT_CANDIDATE');

  await withUser(reviewerA, async () => {
    const incomplete = await api(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId: nodeIds[0], expectedVersion: 1 },
      headers: { 'Idempotency-Key': 'approve-incomplete' }
    });
    assert.equal(incomplete.status, 400);
    assert.equal(incomplete.json.code, 'APPROVAL_CHECKLIST_INCOMPLETE');

    const stale = await api(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId: nodeIds[0], expectedVersion: 99, checklist: ['需求背景属实'] },
      headers: { 'Idempotency-Key': 'approve-stale' }
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'APPROVAL_STALE');
    assert.ok(stale.json.details?.nodes?.length, '409 应返回最新实例与节点');

    const ok = await api(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId: nodeIds[0], expectedVersion: 1, checklist: ['需求背景属实'], note: '同意' },
      headers: { 'Idempotency-Key': 'approve-ok-1' }
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.instance.currentStepKey, 'p1b');
    const first = ok.json.nodes.find((node) => node.id === nodeIds[0]);
    assert.equal(first.status, 'approved');
    const second = ok.json.nodes.find((node) => node.id === nodeIds[1]);
    assert.equal(second.status, 'pending');
  });

  // 动作幂等：同一 Idempotency-Key 重放返回当前实例
  await withUser(reviewerA, async () => {
    const replay = await api(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId: nodeIds[0], expectedVersion: 1, checklist: ['需求背景属实'] },
      headers: { 'Idempotency-Key': 'approve-ok-1' }
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.replayed, true);
  });
});

test('审批驳回：缺意见拦截、驳回终止并写回业务状态', async () => {
  const { instanceId, nodeIds, requirementId } = globalThis.__p1;
  await withUser(reviewerB, async () => {
    const missingNote = await api(`/api/approvals/${instanceId}/reject`, {
      method: 'POST',
      body: { nodeId: nodeIds[1] },
      headers: { 'Idempotency-Key': 'reject-no-note' }
    });
    assert.equal(missingNote.status, 400, JSON.stringify(missingNote.json));
    assert.equal(missingNote.json.code, 'APPROVAL_NOTE_REQUIRED');

    const rejected = await api(`/api/approvals/${instanceId}/reject`, {
      method: 'POST',
      body: { nodeId: nodeIds[1], note: '需求范围不清，退回补充' },
      headers: { 'Idempotency-Key': 'reject-ok' }
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.json.instance.status, 'rejected');
    assert.ok(rejected.json.nodes.every((node) => node.status !== 'pending'));
  });

  const rows = await querySql(`SELECT status FROM requirements WHERE id = ${requirementId}`);
  assert.equal(rows[0].status, 'rejected', '适配器应把需求状态写回 rejected');

  const timeline = await querySql(
    `SELECT action FROM approvalActions WHERE instanceId = ${instanceId} ORDER BY id`
  );
  assert.ok(timeline.some((row) => row.action === 'create'));
  assert.ok(timeline.some((row) => row.action === 'reject'));
  const events = await querySql(
    `SELECT type FROM activityEvents WHERE scopeType = 'requirement' AND scopeId = '${requirementId}'`
  );
  assert.ok(events.some((row) => row.type === 'approval.rejected'));
  const audits = await querySql(
    `SELECT action FROM systemAuditLogs WHERE entityType = 'approval' AND entityId = '${instanceId}'`
  );
  assert.ok(audits.some((row) => row.action === 'approval.reject'));
});

test('审批撤回：原因必填、节点取消、业务回退', async () => {
  const requirementId = await insertRequirement('REQ-P1-WITHDRAW');
  const created = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'requirement',
      bizId: requirementId,
      nodes: [
        { stepKey: 'p1a', reviewers: ['评审甲'] },
        { stepKey: 'p1b', reviewers: ['评审乙'] }
      ]
    },
    headers: { 'Idempotency-Key': 'create-withdraw' }
  });
  assert.equal(created.status, 201);
  await execSql(`UPDATE requirements SET status = 'reviewing' WHERE id = ${requirementId}`);

  const noReason = await api(`/api/approvals/${created.json.instance.id}/withdraw`, {
    method: 'POST',
    body: {}
  });
  assert.equal(noReason.status, 400);

  const withdrawn = await api(`/api/approvals/${created.json.instance.id}/withdraw`, {
    method: 'POST',
    body: { reason: '需求内容需要重写' }
  });
  assert.equal(withdrawn.status, 200);
  assert.equal(withdrawn.json.instance.status, 'withdrawn');
  assert.ok(withdrawn.json.nodes.every((node) => node.status === 'cancelled'));

  const rows = await querySql(`SELECT status FROM requirements WHERE id = ${requirementId}`);
  assert.equal(rows[0].status, 'withdrawn');
});

test('并发审批：同一节点两人同时提交只有一人成功', async () => {
  const flow = await api('/api/system/approval-flows/requirementReview', { method: 'PUT',
    body: {
      steps: [
        {
          stepKey: 'p1any',
          label: '任一人审批',
          candidateSource: 'specified',
          defaultReviewers: ['评审甲', '评审乙'],
          requiredPermission: 'requirement:review'
        }
      ]
    }
  });
  assert.equal(flow.status, 200);
  const requirementId = await insertRequirement('REQ-P1-CONCURRENT');
  const created = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'requirement',
      bizId: requirementId,
      nodes: [{ stepKey: 'p1any', reviewers: ['评审甲', '评审乙'] }]
    },
    headers: { 'Idempotency-Key': 'create-concurrent' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const instanceId = created.json.instance.id;
  const nodeId = created.json.nodes[0].id;

  const sessionA = await loginUser(reviewerA);
  const sessionB = await loginUser(reviewerB);
  const [first, second] = await Promise.all([
    request(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId, expectedVersion: 1 },
      headers: { 'Idempotency-Key': 'concurrent-a' },
      session: sessionA
    }),
    request(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId, expectedVersion: 1 },
      headers: { 'Idempotency-Key': 'concurrent-b' },
      session: sessionB
    })
  ]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(
    statuses,
    [200, 409],
    `并发结果应为 200/409，实际 ${statuses}：${JSON.stringify(first.json)} / ${JSON.stringify(second.json)}`
  );
  const failed = first.status === 409 ? first : second;
  assert.ok(
    ['APPROVAL_STALE', 'APPROVAL_ALREADY_DECIDED', 'APPROVAL_NODE_NOT_ACTIVE'].includes(failed.json.code),
    JSON.stringify(failed.json)
  );

  const detail = await api(`/api/approvals/${instanceId}`);
  assert.equal(detail.json.instance.status, 'approved');
});

test('令牌：上限、scope、轮换、吊销、Bearer 不能审批', async () => {
  const created = [];
  for (let index = 1; index <= 5; index += 1) {
    const issued = await api('/api/auth/tokens', {
      method: 'POST',
      body: { name: `P1 令牌 ${index}`, scopes: ['requirement:read'], expiresInDays: 30 }
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.json));
    created.push(issued.json);
  }
  const overLimit = await api('/api/auth/tokens', {
    method: 'POST',
    body: { name: 'P1 令牌 6', scopes: ['requirement:read'], expiresInDays: 30 }
  });
  assert.equal(overLimit.status, 429);
  assert.equal(overLimit.json.code, 'TOKEN_LIMIT_EXCEEDED');

  const duplicate = await api('/api/auth/tokens', {
    method: 'POST',
    body: { name: 'P1 令牌 1', scopes: ['requirement:read'] }
  });
  assert.ok([409, 429].includes(duplicate.status));

  const forbidden = await api('/api/auth/tokens', {
    method: 'POST',
    body: { name: 'P1 越权', scopes: ['system:user'] }
  });
  assert.equal(forbidden.status, 400, JSON.stringify(forbidden.json));
  assert.equal(forbidden.json.code, 'TOKEN_SCOPE_FORBIDDEN');

  const plaintext = created[0].plaintext;
  const me = await api('/api/auth/me', { bearer: plaintext });
  assert.equal(me.status, 200);
  assert.equal(me.json.auth.mode, 'token');

  // 令牌调用审批写动作：403 TOKEN_NOT_ALLOWED
  const tokenApprove = await api('/api/approvals/1/approve', {
    method: 'POST',
    body: {},
    bearer: plaintext,
    headers: { 'Idempotency-Key': 'token-approve' }
  });
  assert.equal(tokenApprove.status, 403);
  assert.ok(['TOKEN_NOT_ALLOWED', 'TOKEN_SCOPE_FORBIDDEN'].includes(tokenApprove.json.code));

  // 轮换：旧令牌立即失效
  const rotated = await api(`/api/auth/tokens/${created[0].token.id}/rotate`, { method: 'POST', body: {} });
  assert.equal(rotated.status, 200, JSON.stringify(rotated.json));
  const newPlain = rotated.json.plaintext || rotated.json.token?.plaintext;
  assert.ok(newPlain);
  const oldMe = await api('/api/auth/me', { bearer: plaintext });
  assert.equal(oldMe.status, 401);
  const newMe = await api('/api/auth/me', { bearer: newPlain });
  assert.equal(newMe.status, 200);

  // 吊销
  const revoked = await api(`/api/auth/tokens/${created[1].token.id}`, { method: 'DELETE' });
  assert.equal(revoked.status, 200);
  const revokedMe = await api('/api/auth/me', { bearer: created[1].plaintext });
  assert.equal(revokedMe.status, 401);

  // 审计可查
  const audit = await api('/api/system/audit-logs?action=create_token');
  assert.equal(audit.status, 200);
  assert.ok((audit.json.items || []).length >= 1);
});

test('审批超时扫描：自动提醒 + 达到上限升级', async () => {
  // 并发用例把链路改成了单节点，这里恢复为两节点
  const flow = await api('/api/system/approval-flows/requirementReview', { method: 'PUT',
    body: {
      steps: [
        { stepKey: 'p1a', label: '评审甲节点', candidateSource: 'specified', defaultReviewers: ['评审甲'], requiredPermission: 'requirement:review' },
        { stepKey: 'p1b', label: '评审乙节点', candidateSource: 'specified', defaultReviewers: ['评审乙'], requiredPermission: 'requirement:review' }
      ]
    }
  });
  assert.equal(flow.status, 200);
  const requirementId = await insertRequirement('REQ-P1-TIMEOUT');
  const created = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'requirement',
      bizId: requirementId,
      nodes: [
        { stepKey: 'p1a', reviewers: ['评审甲'] },
        { stepKey: 'p1b', reviewers: ['评审乙'] }
      ]
    },
    headers: { 'Idempotency-Key': 'create-timeout' }
  });
  assert.equal(created.status, 201);
  const instanceId = created.json.instance.id;
  const nodeId = created.json.nodes[0].id;
  await execSql(
    `UPDATE approvalNodes SET dueAt = '2020-01-01T00:00:00.000Z' WHERE id = ${nodeId}`
  );
  const script = `
    process.env.PMS_DATA_DIR = ${JSON.stringify(DATA_DIR)};
    process.env.PMS_INITIAL_PASSWORD_MODE = 'none';
    const mod = await import('./server/approval-service.js');
    const result = mod.scanApprovalTimeouts();
    process.stdout.write(JSON.stringify(result));
  `;
  const scan = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT });
  let output = '';
  scan.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  await new Promise((resolve) => scan.once('exit', resolve));
  // 启动模块时迁移日志也会打印到 stdout，只取最后一行 JSON
  const lastJson = (text) => JSON.parse(text.trim().split('\n').filter((line) => line.trim().startsWith('{')).pop());
  const result = lastJson(output);
  assert.ok(result.reminded >= 1, `应自动提醒，实际 ${output}`);
  const rows = await querySql(`SELECT remindCount FROM approvalNodes WHERE id = ${nodeId}`);
  assert.equal(Number(rows[0].remindCount), 1);

  // 达到提醒上限后升级
  await execSql(
    `UPDATE approvalNodes SET remindCount = 3, dueAt = '2020-01-01T00:00:00.000Z', escalatedAt = NULL WHERE id = ${nodeId}`
  );
  const scan2 = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT });
  let output2 = '';
  scan2.stdout.on('data', (chunk) => {
    output2 += chunk.toString();
  });
  await new Promise((resolve) => scan2.once('exit', resolve));
  const result2 = lastJson(output2);
  assert.ok(result2.escalated >= 1, `应升级，实际 ${output2}`);
  const escalated = await querySql(`SELECT escalatedAt FROM approvalNodes WHERE id = ${nodeId}`);
  assert.ok(escalated[0].escalatedAt);
  const events = await querySql(
    `SELECT type FROM activityEvents WHERE scopeId = '${requirementId}' AND type = 'approval.escalated'`
  );
  assert.ok(events.length >= 1);
  void instanceId;
});

test('迁移幂等：同一数据目录重启服务无报错且实例数不重复', async () => {
  const before = await querySql('SELECT COUNT(*) AS count FROM approvalInstances');
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  spawnServer();
  await waitForHealth();
  const health = await fetch(`${BASE}/api/health`);
  assert.equal(health.ok, true);
  const after = await querySql('SELECT COUNT(*) AS count FROM approvalInstances');
  assert.equal(Number(after[0].count), Number(before[0].count), '重复启动不应重复投影');
  const flows = await querySql('SELECT COUNT(*) AS count FROM approvalFlows');
  assert.equal(Number(flows[0].count), 7);
  // 迁移后旧 URL 仍可用
  const legacy = await fetch(`${BASE}/api/health`);
  assert.equal(legacy.ok, true);
});

/* ------------------------------------------------------------------ */
/* 第四批：B1–B3 回归                                                   */
/* ------------------------------------------------------------------ */

async function saveFlow(flowKey, steps, extra = {}) {
  const result = await api(`/api/system/approval-flows/${flowKey}`, {
    method: 'PUT',
    body: { steps, ...extra }
  });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  return result.json.flow;
}

/** 清掉前面用例遗留的在途实例，避免流程定义被在途节点锁定 */
async function cancelRunningApprovals(flowKey) {
  await execSql(
    `UPDATE approvalNodes SET status='cancelled' WHERE status='pending'
     AND instanceId IN (SELECT id FROM approvalInstances WHERE flowKey='${flowKey}' AND status='running')`
  );
  await execSql(
    `UPDATE approvalInstances SET status='cancelled', currentStepKey=NULL
     WHERE flowKey='${flowKey}' AND status='running'`
  );
}

test('B1：创建审批业务鉴权、发起人取会话、specified 不回退、禁止全跳过', async () => {
  await loginAs('admin', adminPassword);
  await cancelRunningApprovals('requirementReview');
  const flow = await saveFlow('requirementReview', [
    {
      stepKey: 'b1a',
      label: 'B1 评审节点',
      candidateSource: 'specified',
      defaultReviewers: ['评审甲'],
      requiredPermission: 'requirement:review'
    }
  ]);
  assert.equal(flow.steps.length, 1);

  // 低权用户不能发起他人需求评审（业务可见性）
  const low = await createUser('越权甲', 'guest');
  const otherRequirement = await insertRequirement('REQ-B1-OTHER');
  await withUser(low, async () => {
    const denied = await api('/api/approvals', {
      method: 'POST',
      body: {
        flowKey: 'requirementReview',
        bizType: 'requirement',
        bizId: otherRequirement,
        nodes: [{ stepKey: 'b1a', reviewers: ['评审甲'] }]
      },
      headers: { 'Idempotency-Key': 'b1-low-visibility' }
    });
    assert.equal(denied.status, 403, JSON.stringify(denied.json));
  });

  // 请求体伪造 initiator 被忽略，实例发起人取会话身份
  const requirementId = await insertRequirement('REQ-B1-SELF');
  const forged = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'requirement',
      bizId: requirementId,
      initiator: '陈晨',
      nodes: [{ stepKey: 'b1a', reviewers: ['评审甲'] }]
    },
    headers: { 'Idempotency-Key': 'b1-forged-initiator' }
  });
  assert.equal(forged.status, 201, JSON.stringify(forged.json));
  assert.equal(forged.json.instance.initiator, '林一');
  assert.notEqual(forged.json.instance.initiator, '陈晨');

  // specified 必须显式传评审人，不再回退 defaultReviewers
  const noReviewer = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'requirement',
      bizId: await insertRequirement('REQ-B1-NOREVIEWER'),
      nodes: [{ stepKey: 'b1a' }]
    },
    headers: { 'Idempotency-Key': 'b1-no-reviewer' }
  });
  assert.equal(noReviewer.status, 400, JSON.stringify(noReviewer.json));
  assert.equal(noReviewer.json.code, 'APPROVAL_NO_CANDIDATE');

  // flowKey 与 bizType 必须匹配
  const mismatch = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'softwareVersion',
      bizId: 1,
      nodes: [{ stepKey: 'b1a', reviewers: ['评审甲'] }]
    },
    headers: { 'Idempotency-Key': 'b1-biz-mismatch' }
  });
  assert.equal(mismatch.status, 400, JSON.stringify(mismatch.json));
  assert.equal(mismatch.json.code, 'APPROVAL_BIZ_MISMATCH');

  // 通过审批后业务 reviewer 写真实决策人，而不是 system
  const instanceId = forged.json.instance.id;
  const nodeId = forged.json.nodes[0].id;
  await withUser(reviewerA, async () => {
    const approved = await api(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId, expectedVersion: 1, note: 'B1 通过' },
      headers: { 'Idempotency-Key': 'b1-approve' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
  });
  const rows = await querySql(`SELECT status, reviewer FROM requirements WHERE id = ${requirementId}`);
  assert.equal(rows[0].status, 'approved');
  assert.equal(rows[0].reviewer, '评审甲', '业务 reviewer 应为真实决策人');

  // N1：默认部署（IM 未配置）审批通知只落站内，不写发件箱、不产生死信
  const outbox = await querySql(
    "SELECT COUNT(*) AS count FROM notificationOutbox WHERE templateKey IN ('approval_todo','approval_approved')"
  );
  assert.equal(Number(outbox[0].count), 0, '未接通通道不应入队');
  const deadBefore = await querySql("SELECT COUNT(*) AS count FROM notificationOutbox WHERE status = 'dead'");
  assert.equal(Number(deadBefore[0].count), 0, '默认配置下死信数应为 0');

  // 存量 pending 行（N1 之前写入的）在通道未接通时改为 waiting_channel，不计 attempts、不进死信
  await execSql(
    `INSERT INTO notificationOutbox (channel, recipient, templateKey, payload, status, attempts, lastError, nextRetryAt, createdAt)
     VALUES ('im', '评审甲', 'approval_todo', '{}', 'pending', 0, '', '2000-01-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const pending = await querySql("SELECT id FROM notificationOutbox WHERE status = 'pending' ORDER BY id LIMIT 1");
  assert.ok(pending.length, '应有一条模拟的存量待投递行');
  const outboxId = Number(pending[0].id);
  const scanScript = `
    process.env.PMS_DATA_DIR = ${JSON.stringify(DATA_DIR)};
    process.env.PMS_INITIAL_PASSWORD_MODE = 'none';
    const { db } = await import('./server/db.js');
    const mod = await import('./server/notification-service.js');
    const results = [];
    for (let index = 0; index < 3; index += 1) {
      db.prepare("UPDATE notificationOutbox SET nextRetryAt = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(${outboxId});
      results.push(mod.scanNotificationOutbox());
    }
    process.stdout.write(JSON.stringify(results));
  `;
  const scan = spawn(process.execPath, ['--input-type=module', '-e', scanScript], { cwd: ROOT });
  let scanOutput = '';
  scan.stdout.on('data', (chunk) => {
    scanOutput += chunk.toString();
  });
  await new Promise((resolve) => scan.once('exit', resolve));
  const scanResult = JSON.parse(scanOutput.trim().split('\n').filter((line) => line.trim().startsWith('[')).pop());
  assert.ok(scanResult.some((item) => item.parked >= 1), scanOutput);
  const parkedRow = await querySql(`SELECT status, attempts FROM notificationOutbox WHERE id = ${outboxId}`);
  assert.equal(parkedRow[0].status, 'waiting_channel', '未接通通道应转为等待通道，而不是死信');
  assert.equal(Number(parkedRow[0].attempts), 0, '等待通道不累加重试次数');
  const deadEvents = await querySql(
    "SELECT COUNT(*) AS count FROM activityEvents WHERE type = 'notification.dead_letter'"
  );
  assert.equal(Number(deadEvents[0].count), 0, '未接通通道不应写死信事件');

  // 全部审批节点 skipped 直接拒绝，不能“发起即通过”（放在通过之后，避免在途节点锁定流程定义）
  await saveFlow(
    'requirementReview',
    [
      { stepKey: 'b1s1', label: '可跳过甲', candidateSource: 'specified', defaultReviewers: ['评审甲'], skippable: true },
      { stepKey: 'b1s2', label: '可跳过乙', candidateSource: 'specified', defaultReviewers: ['评审甲'], skippable: true }
    ],
    { allowSkip: true }
  );
  const allSkipped = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'requirement',
      bizId: await insertRequirement('REQ-B1-SKIP'),
      nodes: [
        { stepKey: 'b1s1', reviewers: ['评审甲'], skipped: true, skipReason: '无风险' },
        { stepKey: 'b1s2', reviewers: ['评审甲'], skipped: true, skipReason: '无风险' }
      ]
    },
    headers: { 'Idempotency-Key': 'b1-all-skip' }
  });
  assert.equal(allSkipped.status, 400, JSON.stringify(allSkipped.json));
  assert.equal(allSkipped.json.code, 'APPROVAL_STATE_INVALID');
});

test('审批流恢复默认：旧 member 候选人来源归一为 specified', async () => {
  await loginAs('admin', adminPassword);
  await cancelRunningApprovals('requirementReview');
  const result = await api('/api/system/approval-flows/requirementReview/reset', { method: 'POST' });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  const sources = result.json.flow.steps.map((step) => step.candidateSource);
  const allowed = ['role', 'permission', 'projectMember', 'departmentManager', 'projectOwner', 'initiator', 'specified'];
  assert.ok(sources.length > 0);
  assert.ok(sources.every((source) => allowed.includes(source)), sources.join(','));
});

test('N2：终态漂移在原实例上纠正并写审计/事件', async () => {
  await loginAs('admin', adminPassword);
  const requirementId = await insertRequirement('REQ-N2-DRIFT', 'reviewing');
  await execSql(
    `INSERT INTO requirementReviewNodes
       (requirementId, roleKey, roleLabel, sequence, nodeType, skipped, skipReason, reviewers, decision, note, checklist, createdAt)
     VALUES (${requirementId}, 'b1a', 'B1 评审节点', 1, 'approval', 0, '', '["评审甲"]', 'pending', '', '[]', '2026-12-01T00:00:00.000Z')`
  );
  const syncScript = `
    process.env.PMS_DATA_DIR = ${JSON.stringify(DATA_DIR)};
    process.env.PMS_INITIAL_PASSWORD_MODE = 'none';
    await import('./server/db.js');
    const mod = await import('./server/approval-legacy.js');
    process.stdout.write(JSON.stringify({ instanceId: mod.syncLegacyBusiness('requirement', ${requirementId}) }));
  `;
  const sync = spawn(process.execPath, ['--input-type=module', '-e', syncScript], { cwd: ROOT });
  let syncOutput = '';
  let syncError = '';
  sync.stdout.on('data', (chunk) => {
    syncOutput += chunk.toString();
  });
  sync.stderr.on('data', (chunk) => {
    syncError += chunk.toString();
  });
  await new Promise((resolve) => sync.once('exit', resolve));
  assert.ok(syncOutput.trim(), `投影子进程无输出：${syncError}`);
  const syncJson = syncOutput.trim().split('\n').filter((line) => line.trim().startsWith('{')).pop();
  assert.ok(syncJson, `投影子进程输出无法解析：${syncOutput}`);
  const instanceId = Number(JSON.parse(syncJson).instanceId);
  assert.ok(Number.isInteger(instanceId) && instanceId > 0, `投影实例失败：${syncOutput}`);

  // 模拟终态漂移：统一实例被改成 withdrawn，旧表仍是 running
  await execSql(`UPDATE approvalInstances SET status = 'withdrawn' WHERE id = ${instanceId}`);

  // 重启触发启动对账：应回到原实例纠正，而不是新建 attempt
  const reconcileScript = `
    process.env.PMS_DATA_DIR = ${JSON.stringify(DATA_DIR)};
    process.env.PMS_INITIAL_PASSWORD_MODE = 'none';
    await import('./server/db.js');
    process.stdout.write(JSON.stringify({ done: true }));
  `;
  const reconcile = spawn(process.execPath, ['--input-type=module', '-e', reconcileScript], { cwd: ROOT });
  let reconcileOutput = '';
  let reconcileError = '';
  reconcile.stdout.on('data', (chunk) => {
    reconcileOutput += chunk.toString();
  });
  reconcile.stderr.on('data', (chunk) => {
    reconcileError += chunk.toString();
  });
  await new Promise((resolve) => reconcile.once('exit', resolve));
  assert.ok(reconcileOutput.includes('旧链路对账'), `启动对账未执行：${reconcileOutput}${reconcileError}`);
  assert.ok(
    reconcileOutput.includes(`实例 ${instanceId}`),
    `对账报告应列出实例 id：${reconcileOutput}`
  );
  const instances = await querySql(
    `SELECT id, status FROM approvalInstances WHERE legacyTable = 'requirementReviewNodes' AND legacyId = ${requirementId} ORDER BY id`
  );
  assert.equal(instances.length, 1, '漂移修复不应新建 attempt');
  assert.equal(instances[0].id, instanceId);
  assert.equal(instances[0].status, 'running', '原实例应被纠正回 running');

  const auditRows = await querySql(
    `SELECT action, entityId FROM systemAuditLogs WHERE action = 'reconcile_legacy_instance' AND entityId = '${instanceId}'`
  );
  assert.ok(auditRows.length >= 1, '对账修复应写审计');
  const events = await querySql(
    "SELECT payload FROM activityEvents WHERE type = 'approval.projection_reconciled'"
  );
  assert.ok(events.length >= 1, '对账修复应写事件');
  assert.ok(JSON.parse(events[0].payload).instanceId === instanceId);
  // 释放流程定义锁：该实例仍在 running 时后续用例不能重定义 b1a 节点
  await cancelRunningApprovals('requirementReview');
});

test('B2：授予型接口不得超出自身权限，禁止自改角色/附加权限', async () => {
  await loginAs('admin', adminPassword);
  const adminRole = (await api('/api/system/roles')).json.roles.find((item) => item.key === 'admin');
  assert.ok(adminRole);
  const role = await api('/api/system/roles', {
    method: 'POST',
    body: { key: 'b2-acct', label: 'B2 账号管理员', dataScope: 'project', permissions: ['system:user'] }
  });
  assert.equal(role.status, 201, JSON.stringify(role.json));
  const account = await createUser('B2 账号管理员', 'b2-acct');

  await withUser(account, async () => {
    const auditBefore = await api('/api/system/audit-logs');
    assert.equal(auditBefore.status, 403);

    const selfEscalate = await api(`/api/system/users/${account.id}`, {
      method: 'PATCH',
      body: { extraPermissions: ['system:role', 'system:audit'] }
    });
    assert.equal(selfEscalate.status, 403, JSON.stringify(selfEscalate.json));

    const grantPeer = await api(`/api/system/users/${reviewerA.id}`, {
      method: 'PATCH',
      body: { extraPermissions: ['system:role'] }
    });
    assert.equal(grantPeer.status, 403, JSON.stringify(grantPeer.json));
    assert.ok(['FORBIDDEN', 'PERMISSION_GRANT_FORBIDDEN'].includes(grantPeer.json.code));

    const changeRole = await api(`/api/system/users/${reviewerA.id}`, {
      method: 'PATCH',
      body: { roleId: adminRole.id }
    });
    assert.equal(changeRole.status, 403, JSON.stringify(changeRole.json));

    const newRole = await api('/api/system/roles', {
      method: 'POST',
      body: { key: 'b2-escalate', label: 'B2 提权角色', permissions: ['system:role'] }
    });
    assert.equal(newRole.status, 403, JSON.stringify(newRole.json));

    const auditAfter = await api('/api/system/audit-logs');
    assert.equal(auditAfter.status, 403, '提权失败后仍不应获得审计权限');
  });

  // 管理员也不能改自己的附加权限
  const self = (await api('/api/system/rbac')).json.users.find((user) => user.name === '林一');
  const selfExtra = await api(`/api/system/users/${self.id}`, {
    method: 'PATCH',
    body: { extraPermissions: ['issue:update'] }
  });
  assert.equal(selfExtra.status, 409, JSON.stringify(selfExtra.json));
  assert.equal(selfExtra.json.code, 'USER_SELF_OPERATION');
});

test('B3：菜单种子不覆盖改动、停用不下发、新建菜单可绑定角色', async () => {
  await loginAs('admin', adminPassword);
  const menus = await api('/api/system/menus');
  assert.equal(menus.status, 200);
  // S1 起「项目」由 projects 分组收敛为直达项（projects-list），B3 用仍然存在的项目入口验证种子不覆盖改动
  const projects = menus.json.items.find((item) => item.key === 'projects-list');
  assert.ok(projects);
  const renamed = await api(`/api/system/menus/${projects.id}`, {
    method: 'PATCH',
    body: { label: '项目（已改）', status: 'disabled' }
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.json));

  const unbound = await api('/api/system/menus', {
    method: 'POST',
    body: { key: 'b3-unbound', label: 'B3 未绑定', type: 'page', path: '/b3-unbound', permissionKeys: [] }
  });
  assert.equal(unbound.status, 201, JSON.stringify(unbound.json));
  assert.ok(unbound.json.menu.bindingHint, '未绑定角色时应提示仅管理员可见');

  const bound = await api('/api/system/menus', {
    method: 'POST',
    body: {
      key: 'b3-bound',
      label: 'B3 已绑定',
      type: 'page',
      path: '/b3-bound',
      permissionKeys: [],
      roleKeys: ['developer']
    }
  });
  assert.equal(bound.status, 201, JSON.stringify(bound.json));
  assert.deepEqual(bound.json.menu.roleKeys, ['developer']);

  const asDeveloper = async () => {
    await loginUser(reviewerA);
    return withUser(reviewerA, async () => {
      const payload = await api('/api/menus');
      assert.equal(payload.status, 200);
      return payload.json.menus;
    });
  };
  const menuKeys = (nodes) => {
    const keys = [];
    const walk = (list) => {
      for (const node of list) {
        keys.push(node.key);
        walk(node.children || []);
      }
    };
    walk(nodes);
    return keys;
  };
  const before = menuKeys(await asDeveloper());
  assert.ok(before.includes('b3-bound'), '绑定 developer 的新菜单应可见');
  assert.equal(before.includes('b3-unbound'), false, '未绑定角色的新菜单对普通角色不可见');
  assert.equal(before.includes('projects-list'), false, '停用菜单不应下发');

  // 重启后：种子不覆盖管理员改动，停用仍然生效
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  spawnServer();
  await waitForHealth();
  await loginAs('admin', adminPassword);
  const reloaded = await api('/api/system/menus');
  const persisted = reloaded.json.items.find((item) => item.key === 'projects-list');
  assert.equal(persisted.label, '项目（已改）', '重启后不应被种子覆盖');
  assert.equal(persisted.status, 'disabled');
  const after = menuKeys(await asDeveloper());
  assert.ok(after.includes('b3-bound'));
  assert.equal(after.includes('projects-list'), false);
});

test('重要项：离职交接与代理作用于在途审批，收件箱与决策一致', async () => {
  await loginAs('admin', adminPassword);
  await cancelRunningApprovals('requirementReview');
  await saveFlow('requirementReview', [
    {
      stepKey: 'i1a',
      label: '交接与代理节点',
      candidateSource: 'specified',
      defaultReviewers: ['交接甲'],
      requiredPermission: 'requirement:review'
    }
  ]);
  const handoverFrom = await createUser('交接甲', 'developer');
  const handoverTo = await createUser('交接乙', 'developer');
  const requirementId = await insertRequirement('REQ-I1-HANDOVER');
  const created = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'requirement',
      bizId: requirementId,
      nodes: [{ stepKey: 'i1a', reviewers: ['交接甲'] }]
    },
    headers: { 'Idempotency-Key': 'i1-handover-create' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const instanceId = created.json.instance.id;
  const nodeId = created.json.nodes[0].id;

  const offboard = await api(`/api/system/users/${handoverFrom.id}/offboard`, {
    method: 'POST',
    body: { transferTo: '交接乙', reason: '调岗', scope: ['approvals'] }
  });
  assert.equal(offboard.status, 200, JSON.stringify(offboard.json));
  assert.ok(offboard.json.transferred.approvals >= 1);
  const transferred = await querySql(
    `SELECT userName, source FROM approvalNodeReviewers WHERE nodeId = ${nodeId}`
  );
  assert.ok(
    transferred.some((row) => row.userName === '交接乙' && row.source === 'transferred'),
    'D7：交接后的评审人来源应为 transferred'
  );

  await withUser(handoverTo, async () => {
    const todo = await api('/api/approvals/inbox');
    assert.equal(todo.status, 200);
    assert.ok(todo.json.items.some((item) => item.id === instanceId), '交接后新负责人收件箱应有该待办');
    const handoverItem = todo.json.items.find((item) => item.id === instanceId);
    assert.equal(handoverItem.instanceId, instanceId, 'D6：收件箱条目应返回 instanceId');
    const approved = await api(`/api/approvals/${instanceId}/approve`, {
      method: 'POST',
      body: { nodeId, expectedVersion: 1, note: '交接后通过' },
      headers: { 'Idempotency-Key': 'i1-handover-approve' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
  });

  // 代理：委托人节点出现在代理人收件箱，并可由代理人决策（在途实例）
  const delegatedRequirement = await insertRequirement('REQ-I10-DELEGATE');
  const delegated = await api('/api/approvals', {
    method: 'POST',
    body: {
      flowKey: 'requirementReview',
      bizType: 'requirement',
      bizId: delegatedRequirement,
      nodes: [{ stepKey: 'i1a', reviewers: ['评审甲'] }]
    },
    headers: { 'Idempotency-Key': 'i10-create' }
  });
  assert.equal(delegated.status, 201, JSON.stringify(delegated.json));
  const delegatedId = delegated.json.instance.id;
  const delegatedNode = delegated.json.nodes[0].id;
  let delegationId = null;
  await withUser(reviewerA, async () => {
    const delegation = await api('/api/approval-delegations', {
      method: 'POST',
      body: {
        delegate: '评审乙',
        flowKey: 'requirementReview',
        reason: '休假代理',
        startAt: new Date(Date.now() - 60 * 1000).toISOString(),
        endAt: new Date(Date.now() + 3600 * 1000).toISOString()
      }
    });
    assert.equal(delegation.status, 201, JSON.stringify(delegation.json));
    delegationId = delegation.json.delegation.id;
  });
  await withUser(reviewerB, async () => {
    const todo = await api('/api/approvals/inbox');
    const hit = todo.json.items.find((item) => item.id === delegatedId);
    assert.ok(hit, '代理人收件箱应包含委托人节点');
    assert.equal(hit.delegated, true);
    assert.equal(hit.delegatedFrom, '评审甲');
    assert.equal(hit.instanceId, delegatedId, 'D6：代理条目也应返回 instanceId');
    const approved = await api(`/api/approvals/${delegatedId}/approve`, {
      method: 'POST',
      body: { nodeId: delegatedNode, expectedVersion: 1, note: '代理通过' },
      headers: { 'Idempotency-Key': 'i10-approve' }
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
  });
  await api(`/api/approval-delegations/${delegationId}`, { method: 'DELETE' });
});

test('D1：历史实例快照为空仍可继续审批，迁移会回填快照', async () => {
  await loginAs('admin', adminPassword);
  await cancelRunningApprovals('requirementReview');
  await saveFlow('requirementReview', [
    {
      stepKey: 'd1a',
      label: 'D1 历史快照节点',
      candidateSource: 'specified',
      defaultReviewers: ['林一'],
      requiredPermission: ''
    }
  ]);
  const requirementId = await insertRequirement('REQ-D1-SNAPSHOT', 'reviewing');
  await execSql(
    `INSERT INTO requirementReviewNodes
       (requirementId, roleKey, roleLabel, sequence, nodeType, skipped, skipReason, reviewers, decision, checklist, createdAt)
     VALUES (${requirementId}, 'd1a', 'D1 评审节点', 1, 'approval', 0, '', '["林一"]', 'pending', '[]', '2026-12-01T00:00:00.000Z')`
  );
  const script = `
    process.env.PMS_DATA_DIR = ${JSON.stringify(DATA_DIR)};
    process.env.PMS_INITIAL_PASSWORD_MODE = 'none';
    await import('./server/db.js');
    process.stdout.write(JSON.stringify({ done: true }));
  `;
  const childProcess = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT });
  let output = '';
  childProcess.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  await new Promise((resolve) => childProcess.once('exit', resolve));
  const instances = await querySql(
    `SELECT id FROM approvalInstances WHERE flowKey='requirementReview' AND bizId=${requirementId} ORDER BY id DESC LIMIT 1`
  );
  assert.ok(instances.length, '启动对账应投影历史需求审批实例');
  const instanceId = Number(instances[0].id);
  const snapshot = await querySql(`SELECT snapshot FROM approvalInstances WHERE id=${instanceId}`);
  assert.ok(snapshot[0].snapshot.includes('d1a'), '迁移应回填节点快照');
  // 模拟历史脏数据：快照为 {}
  await execSql(`UPDATE approvalInstances SET snapshot='{}' WHERE id=${instanceId}`);
  const detail = await api(`/api/approvals/${instanceId}`);
  assert.equal(detail.status, 200);
  const node = detail.json.nodes[0];
  const approved = await api(`/api/approvals/${instanceId}/approve`, {
    method: 'POST',
    body: { nodeId: node.id, expectedVersion: detail.json.instance.version, note: '历史快照实例继续审批' },
    headers: { 'Idempotency-Key': 'd1-snapshot-approve' }
  });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  assert.equal(approved.json.instance.status, 'approved');
});

test('D2/D3/D4：新账号可指派、首登会话 200、令牌错误码与停用登录', async () => {
  await loginAs('admin', adminPassword);
  const newUser = await createUser('新指派甲', 'developer');
  const projectId = await writableProjectId();
  const task = await api(`/api/projects/${projectId}/tasks`, {
    method: 'POST',
    body: { title: 'D2 新账号指派任务', assignees: ['新指派甲'], estimateDays: 1 }
  });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const bad = await api(`/api/projects/${projectId}/tasks`, {
    method: 'POST',
    body: { title: 'D2 无效成员任务', assignees: ['不存在的成员'] }
  });
  assert.equal(bad.status, 400);
  assert.match(bad.json.message || '', /不是有效成员/);

  // D3：首登改密期 /api/session 返回 200 且带 mustChangePassword
  const pending = await createUser('首登会话乙', 'developer');
  const session = { cookies: new Map(), csrf: '' };
  const login = await request('/api/auth/login', {
    method: 'POST',
    csrf: false,
    body: { username: pending.username, password: pending.password },
    session
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  assert.equal(login.json.user.mustChangePassword, true);
  const sessionResponse = await request('/api/session', { session });
  assert.equal(sessionResponse.status, 200, JSON.stringify(sessionResponse.json));
  assert.equal(
    Boolean(sessionResponse.json.user?.mustChangePassword ?? sessionResponse.json.mustChangePassword),
    true
  );

  // D4：令牌过期 / 吊销 / 账号停用分别返回契约错误码
  const tokenOwner = await createUser('令牌错误码丁', 'developer');
  await loginAs(tokenOwner.username, tokenOwner.password);
  const issued = await api('/api/auth/tokens', {
    method: 'POST',
    body: { name: 'D4 令牌', scopes: ['requirement:read'], expiresInDays: 7 }
  });
  assert.equal(issued.status, 201, JSON.stringify(issued.json));
  const tokenId = issued.json.id;
  const okMe = await api('/api/auth/me', { bearer: issued.json.plaintext });
  assert.equal(okMe.status, 200);
  await execSql(
    `UPDATE apiTokens SET expiresAt='2000-01-01T00:00:00.000Z' WHERE id=${Number(tokenId)}`
  );
  const expired = await api('/api/auth/me', { bearer: issued.json.plaintext });
  assert.equal(expired.status, 401);
  assert.equal(expired.json.code, 'TOKEN_EXPIRED');
  await execSql(
    `UPDATE apiTokens SET expiresAt='2099-01-01T00:00:00.000Z' WHERE id=${Number(tokenId)}`
  );
  const revoked = await api(`/api/auth/tokens/${tokenId}`, { method: 'DELETE' });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
  const afterRevoke = await api('/api/auth/me', { bearer: issued.json.plaintext });
  assert.equal(afterRevoke.status, 401);
  assert.equal(afterRevoke.json.code, 'TOKEN_REVOKED');

  await loginAs('admin', adminPassword);
  const roles = await api('/api/system/roles');
  const developerRole = roles.json.roles.find((role) => role.key === 'developer');
  const disabledUser = await api('/api/system/users', {
    method: 'POST',
    body: {
      name: '停用登录丙',
      username: 'disabled.doc',
      passwordMode: 'manual',
      password: 'DisabledPwd#2026A',
      roleId: developerRole.id
    }
  });
  assert.equal(disabledUser.status, 201, JSON.stringify(disabledUser.json));
  assert.equal(newUser.id > 0, true);
  await execSql(`UPDATE systemUsers SET status='disabled' WHERE id=${disabledUser.json.user.id}`);
  const disabledLogin = await request('/api/auth/login', {
    method: 'POST',
    csrf: false,
    body: { username: 'disabled.doc', password: 'DisabledPwd#2026A' }
  });
  assert.equal(disabledLogin.status, 403);
  assert.equal(disabledLogin.json.code, 'ACCOUNT_DISABLED');
});

test('D5：首次启动不产生 0 表空备份', async () => {
  const freshDir = fs.mkdtempSync(path.join(path.dirname(DATA_DIR), 'pms-d5-'));
  const script = `
    process.env.PMS_DATA_DIR = ${JSON.stringify(freshDir)};
    process.env.PMS_INITIAL_PASSWORD_MODE = 'none';
    await import('./server/db.js');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = path.join(${JSON.stringify(freshDir)}, 'backups');
    const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    process.stdout.write(JSON.stringify({ files }));
  `;
  const childProcess = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT });
  let output = '';
  childProcess.stdout.on('data', (chunk) => {
    output += chunk.toString();
  });
  await new Promise((resolve) => childProcess.once('exit', resolve));
  const line = output.trim().split('\n').filter((item) => item.trim().startsWith('{')).pop();
  assert.ok(line, output);
  const { files } = JSON.parse(line);
  // 首次启动允许为“实际迁移”留备份，但绝不能是 0 表/4096 字节的空备份
  for (const name of files.filter((item) => item.endsWith('.db'))) {
    const file = path.join(freshDir, 'backups', name);
    const size = fs.statSync(file).size;
    assert.ok(size > 4096, `空备份不应落盘：${name}（${size} 字节）`);
    const tables = await querySql(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      file
    );
    assert.ok(Number(tables[0].count) > 0, `备份应包含业务表：${name}`);
  }
  fs.rmSync(freshDir, { recursive: true, force: true });
});

test('D8：历史需求变更/项目变更/验收在途数据可投影复测', async () => {
  await loginAs('admin', adminPassword);
  const requirementId = await insertRequirement('REQ-D8-CHANGE', 'approved');
  const projectId = await writableProjectId();
  const task = await api(`/api/projects/${projectId}/tasks`, {
    method: 'POST',
    body: { title: 'D8 验收任务', assignees: ['陈晨'], estimateDays: 1 }
  });
  assert.equal(task.status, 201, JSON.stringify(task.json));
  const taskId = task.json.task.id;
  await execSql(
    `INSERT INTO requirementChanges (requirementId, code, status, applicant, reason, createdAt)
     VALUES (${requirementId}, 'RC-D8-1', 'reviewing', '林一', 'D8 需求变更', '2026-12-01T00:00:00.000Z');
     INSERT INTO requirementChangeNodes (changeId, roleKey, roleLabel, sequence, reviewers, decision, createdAt)
     VALUES (last_insert_rowid(), 'd8a', 'D8 需求变更节点', 1, '["林一"]', 'pending', '2026-12-01T00:00:00.000Z');
     INSERT INTO projectChanges (projectId, code, status, applicant, reason, createdAt)
     VALUES (${projectId}, 'PC-D8-1', 'reviewing', '林一', 'D8 项目变更', '2026-12-01T00:00:00.000Z');
     INSERT INTO projectChangeNodes (changeId, roleKey, roleLabel, sequence, reviewers, decision, createdAt)
     VALUES (last_insert_rowid(), 'd8b', 'D8 项目变更节点', 1, '["林一"]', 'pending', '2026-12-01T00:00:00.000Z');
     INSERT INTO taskAcceptances (taskId, applicant, result, reason, reviewer, appliedAt)
     VALUES (${taskId}, '陈晨', 'pending', '', '林一', '2026-12-01T00:00:00.000Z');`
  );
  const script = `
    process.env.PMS_DATA_DIR = ${JSON.stringify(DATA_DIR)};
    process.env.PMS_INITIAL_PASSWORD_MODE = 'none';
    await import('./server/db.js');
    process.stdout.write(JSON.stringify({ done: true }));
  `;
  const childProcess = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT });
  await new Promise((resolve) => childProcess.once('exit', resolve));
  const projected = await querySql(
    `SELECT legacyTable, status, snapshot FROM approvalInstances
     WHERE legacyTable IN ('requirementChangeNodes','projectChangeNodes','taskAcceptances')
     ORDER BY id DESC LIMIT 6`
  );
  for (const table of ['requirementChangeNodes', 'projectChangeNodes', 'taskAcceptances']) {
    const row = projected.find((item) => item.legacyTable === table);
    assert.ok(row, `D8：${table} 应投影为审批实例`);
    assert.equal(row.status, 'running');
    assert.ok(row.snapshot.includes('steps'), `D8：${table} 实例应带快照`);
  }
});

/* ------------------------------------------------------------------ */
/* P2a：项目状态机、详情瘦身与遗留项                                     */
/* ------------------------------------------------------------------ */

let p2aAdminName = '';
let p2aReviewer = null;

async function adminDisplayName() {
  if (!p2aAdminName) {
    const rows = await querySql("SELECT name FROM systemUsers WHERE username = 'admin'");
    p2aAdminName = rows[0]?.name || 'admin';
  }
  return p2aAdminName;
}

async function insertP2aProject(code, { status = 'planning', owner, taskProgress = 0, taskStatus = 'todo', departmentId = null } = {}) {
  const name = owner || (await adminDisplayName());
  await execSql(
    `INSERT INTO projects (code, name, description, goal, owner, departmentId, status, priority, startDate, endDate, createdAt, updatedAt)
     VALUES ('${code}', 'P2a 状态机 ${code}', '', '', '${name}', ${departmentId === null ? 'NULL' : departmentId}, '${status}', 'P2', '2026-12-01', '2027-03-31', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
     INSERT INTO tasks (projectId, title, assignee, assignees, priority, estimateDays, startDate, dueDate, progress, status, createdAt, updatedAt)
     VALUES (last_insert_rowid(), '${code} 叶子任务', '${name}', '["${name}"]', 'P2', 3, '2026-12-01', '2027-01-15', ${taskProgress}, '${taskStatus}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');`
  );
  const rows = await querySql(`SELECT id FROM projects WHERE code = '${code}'`);
  assert.ok(rows.length, `项目 ${code} 应创建成功`);
  return Number(rows[0].id);
}

async function createP2aReviewer() {
  const created = await createUser('P2A评审员', 'admin');
  return created;
}

const seededUsers = new Map();

/** 从初始凭据 CSV 读取种子账号（首次登录会自动改密并在对象内回写） */
function seededUser(name) {
  if (seededUsers.has(name)) return seededUsers.get(name);
  const file = path.join(DATA_DIR, 'initial-credentials.csv');
  const line = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .find((item) => item.startsWith(`"${name}"`));
  assert.ok(line, `初始凭据中缺少 ${name}`);
  const [, , username, password] = line.match(/^"([^"]*)","([^"]*)","([^"]*)"/);
  const user = { name, username, password };
  seededUsers.set(name, user);
  return user;
}

/** 逐节点通过：候选人按节点实际名单登录；评审要点取自流程定义（节点行只存已确认项） */
async function approveAllNodes(instanceId) {
  const flow = await api('/api/system/approval-flows/projectClose');
  const checklistOf = (stepKey) =>
    flow.json.flow.steps.find((step) => step.stepKey === stepKey)?.checklist || [];
  let current = await api(`/api/approvals/${instanceId}`);
  assert.equal(current.status, 200, JSON.stringify(current.json));
  let guard = 0;
  while (current.json.instance.status === 'running' && guard < 8) {
    guard += 1;
    const node = current.json.nodes.find((item) => item.status === 'pending');
    assert.ok(node, `实例 ${instanceId} 应有 pending 节点`);
    const candidates = (node.reviewers || []).map((item) => (typeof item === 'string' ? item : item.name));
    assert.ok(candidates.length, `节点 ${node.stepKey} 应有候选人`);
    const actor = candidates.includes('P2A评审员') ? p2aReviewer : seededUser(candidates[0]);
    await withUser(actor, async () => {
      const approved = await api(`/api/approvals/${instanceId}/approve`, {
        method: 'POST',
        body: {
          nodeId: node.id,
          expectedVersion: current.json.instance.version,
          checklist: checklistOf(node.stepKey)
        },
        headers: { 'Idempotency-Key': `p2a-approve-${instanceId}-${node.id}` }
      });
      assert.equal(approved.status, 200, JSON.stringify(approved.json));
    });
    current = await api(`/api/approvals/${instanceId}`);
  }
  assert.equal(current.json.instance.status, 'approved', JSON.stringify(current.json.instance));
  return current.json.instance;
}

test('P2a-A1：旧 /status 410 指路，transition 下发 actions/capabilities', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-A1', { owner });

  const legacy = await api(`/api/projects/${projectId}/status`, { method: 'POST', body: { status: 'in_progress' } });
  assert.equal(legacy.status, 410);
  assert.equal(legacy.json.code, 'PROJECT_STATUS_GONE');
  assert.equal(legacy.json.details.useTransition, '/api/projects/:id/transition');

  const transitions = await api(`/api/projects/${projectId}/transitions`);
  assert.equal(transitions.status, 200);
  const byAction = new Map(transitions.json.actions.map((item) => [item.action, item]));
  assert.equal(transitions.json.status, 'planning');
  assert.equal(byAction.get('start').enabled, true);
  assert.equal(byAction.get('change_period').enabled, false);
  assert.match(byAction.get('change_period').reason, /未锁定/);
  assert.equal(transitions.json.capabilities.editPlan, true);
  assert.equal(transitions.json.capabilities.manageTasks, true);

  // 规划中不能暂停
  const invalidPause = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'pause', reason: '规划中不应暂停' }
  });
  assert.equal(invalidPause.status, 409);
  assert.equal(invalidPause.json.code, 'PROJECT_STATE_CONFLICT');

  // 锁定后调整周期走变更
  const changeInPlanning = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'change_period', reason: '规划中直接编辑即可', payload: { startDate: '2026-12-02', endDate: '2027-02-01' } }
  });
  assert.equal(changeInPlanning.status, 409);
  assert.equal(changeInPlanning.json.code, 'PROJECT_NOT_LOCKED');
  assert.equal(changeInPlanning.json.details.directEdit, true);

  // 未知动作
  const unknown = await api(`/api/projects/${projectId}/transition`, { method: 'POST', body: { action: 'archive' } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.code, 'PROJECT_ACTION_INVALID');
});

test('P2a-A2：start/pause/resume 直达并带乐观锁与审计', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-A2', { owner });

  const started = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'start' }
  });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  assert.equal(started.json.mode, 'direct');
  assert.equal(started.json.project.status, 'in_progress');
  assert.ok(started.json.version >= 2);

  // version 过期 → 409
  const stale = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'pause', reason: '乐观锁过期测试', expectedVersion: 1 }
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, 'PROJECT_VERSION_CONFLICT');

  // 原因太短
  const shortReason = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'pause', reason: '短' }
  });
  assert.equal(shortReason.status, 400);
  assert.equal(shortReason.json.code, 'VALIDATION_ERROR');

  const paused = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'pause', reason: '等待供应商确认接口协议' }
  });
  assert.equal(paused.status, 200, JSON.stringify(paused.json));
  assert.equal(paused.json.project.status, 'on_hold');
  const pauseRow = await querySql(`SELECT pauseReason, statusChangedAt FROM projects WHERE id = ${projectId}`);
  assert.equal(pauseRow[0].pauseReason, '等待供应商确认接口协议');
  assert.ok(pauseRow[0].statusChangedAt);

  const resumed = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'resume' }
  });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json));
  assert.equal(resumed.json.project.status, 'in_progress');

  const audits = await querySql(
    `SELECT action, detail FROM systemAuditLogs WHERE entityType = 'project' AND entityId = ${projectId} AND action = 'project_transition' ORDER BY id`
  );
  assert.ok(audits.length >= 3, `应记录 start/pause/resume 三次审计，实际 ${audits.length}`);
  const events = await querySql(
    `SELECT type FROM activityEvents WHERE projectId = ${projectId} AND type IN ('project.transition','project.paused','project.resumed')`
  );
  assert.ok(events.length >= 4, '应写入 transition/paused/resumed 事件');
});

test('P2a-A3：并发状态动作只允许一个成功', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-A3', { owner, status: 'in_progress' });

  const [left, right] = await Promise.all([
    api(`/api/projects/${projectId}/transition`, {
      method: 'POST',
      body: { action: 'pause', reason: '并发暂停请求 A' }
    }),
    api(`/api/projects/${projectId}/transition`, {
      method: 'POST',
      body: { action: 'pause', reason: '并发暂停请求 B' }
    })
  ]);
  const codes = [left.status, right.status].sort();
  assert.deepEqual(codes, [200, 409], `并发结果应为一成一败：${JSON.stringify([left.json, right.json])}`);
  const row = await querySql(`SELECT status FROM projects WHERE id = ${projectId}`);
  assert.equal(row[0].status, 'on_hold');
});

test('P2a-A4：close-check 阻断未完成任务，结项/中止/重启走 projectClose 审批', async () => {
  const owner = await adminDisplayName();
  p2aReviewer = await createP2aReviewer();
  const projectId = await insertP2aProject('P2A-A4', { owner, status: 'in_progress' });

  const blocked = await api(`/api/projects/${projectId}/close-check`, { method: 'POST', body: {} });
  assert.equal(blocked.status, 200);
  assert.equal(blocked.json.ok, false);
  assert.ok(blocked.json.errors.some((item) => item.code === 'TASK_UNFINISHED'));

  const completeBlocked = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'complete' }
  });
  assert.equal(completeBlocked.status, 409);
  assert.equal(completeBlocked.json.code, 'CLOSE_CHECK_FAILED');

  await execSql(`UPDATE tasks SET progress = 100, confirmedProgress = 100, status = 'done' WHERE projectId = ${projectId}`);
  const ready = await api(`/api/projects/${projectId}/close-check`, { method: 'POST', body: {} });
  assert.equal(ready.json.ok, true, JSON.stringify(ready.json));

  const submitted = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'complete', reason: '任务已完成并自检通过' },
    headers: { 'Idempotency-Key': 'p2a-close-complete-1' }
  });
  assert.equal(submitted.status, 202, JSON.stringify(submitted.json));
  assert.equal(submitted.json.mode, 'approval');
  assert.ok(submitted.json.approval.id);
  assert.equal(submitted.json.approval.flowKey, 'projectClose');

  // 同一项目同时只允许一个结项审批
  const duplicate = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'complete' }
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.code, 'APPROVAL_IN_PROGRESS');

  const instance = await approveAllNodes(submitted.json.approval.id);
  assert.equal(instance.flowKey, 'projectClose');
  const closed = await querySql(`SELECT status, completedAt, version FROM projects WHERE id = ${projectId}`);
  assert.equal(closed[0].status, 'completed');
  assert.ok(closed[0].completedAt);
  const closedEvent = await querySql(
    `SELECT type FROM activityEvents WHERE projectId = ${projectId} AND type = 'project.closed'`
  );
  assert.equal(closedEvent.length, 1, '结项应写 project.closed 事件');

  // 中止：先造一个进行中项目 + 待验收
  const abortId = await insertP2aProject('P2A-A4B', { owner, status: 'in_progress' });
  const abortTask = await querySql(`SELECT id FROM tasks WHERE projectId = ${abortId}`);
  await execSql(
    `INSERT INTO taskAcceptances (taskId, applicant, result, reason, reviewer, appliedAt)
     VALUES (${abortTask[0].id}, '${owner}', 'pending', '', '${owner}', '2026-12-01T00:00:00.000Z')`
  );
  const aborted = await api(`/api/projects/${abortId}/transition`, {
    method: 'POST',
    body: { action: 'abort', reason: '客户取消本期建设内容' },
    headers: { 'Idempotency-Key': 'p2a-close-abort-1' }
  });
  assert.equal(aborted.status, 202, JSON.stringify(aborted.json));
  await approveAllNodes(aborted.json.approval.id);
  const abortRow = await querySql(`SELECT status FROM projects WHERE id = ${abortId}`);
  assert.equal(abortRow[0].status, 'aborted');
  const cancelled = await querySql(
    `SELECT result FROM taskAcceptances WHERE taskId = ${abortTask[0].id}`
  );
  assert.equal(cancelled[0].result, 'cancelled', '中止应取消待验收');

  // 重启：回到规划中并解锁基线
  await execSql(
    `UPDATE projects SET baselineLockedAt = '2026-12-01T00:00:00.000Z', baselineFinishDate = '2027-03-31', baselineBacHours = 120 WHERE id = ${abortId}`
  );
  const restarted = await api(`/api/projects/${abortId}/transition`, {
    method: 'POST',
    body: { action: 'restart', reason: '客户恢复本期建设内容' },
    headers: { 'Idempotency-Key': 'p2a-close-restart-1' }
  });
  assert.equal(restarted.status, 202, JSON.stringify(restarted.json));
  await approveAllNodes(restarted.json.approval.id);
  const restartRow = await querySql(
    `SELECT status, baselineLockedAt, baselineBacHours FROM projects WHERE id = ${abortId}`
  );
  assert.equal(restartRow[0].status, 'planning');
  assert.equal(restartRow[0].baselineLockedAt, null);
  assert.equal(restartRow[0].baselineBacHours, null);
});

test('P2a-A6：已锁定项目调整周期走 projectChange，重复提交被拒', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-A6', { owner, status: 'in_progress' });

  const submitted = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: {
      action: 'change_period',
      reason: '客户要求提前一个月交付联调版本',
      payload: { startDate: '2026-12-01', endDate: '2027-02-28' }
    },
    headers: { 'Idempotency-Key': 'p2a-change-period-1' }
  });
  assert.equal(submitted.status, 202, JSON.stringify(submitted.json));
  assert.equal(submitted.json.mode, 'approval');
  assert.equal(submitted.json.approval.flowKey, 'projectChange');
  const changes = await querySql(
    `SELECT status FROM projectChanges WHERE projectId = ${projectId} AND status = 'reviewing'`
  );
  assert.equal(changes.length, 1, '应生成一条在途项目变更');

  const duplicate = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: {
      action: 'change_period',
      reason: '重复提交应被拦住',
      payload: { startDate: '2026-12-05', endDate: '2027-03-01' }
    }
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.code, 'CHANGE_IN_PROGRESS');
});

test('P2a-A7：自动完成遇阻塞 Issue 转结项审批，不直接置为已完成', async () => {
  const owner = await adminDisplayName();
  p2aReviewer = p2aReviewer || (await createP2aReviewer());
  const projectId = await insertP2aProject('P2A-A7', {
    owner,
    status: 'in_progress',
    taskProgress: 100,
    taskStatus: 'done'
  });
  await execSql(`UPDATE tasks SET confirmedProgress = 100 WHERE projectId = ${projectId}`);
  const task = await querySql(`SELECT id FROM tasks WHERE projectId = ${projectId}`);
  await execSql(
    `INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, dueDate, createdAt, updatedAt)
     VALUES ('P2A-A7-ISS', ${projectId}, '联调阻塞', '', 'blocker', 'P0', 'open', '${owner}', '${owner}', '2027-01-10', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
     INSERT INTO taskAcceptances (taskId, applicant, result, reason, reviewer, appliedAt)
     VALUES (${task[0].id}, '陈晨', 'pending', '', '${owner}', '2026-12-01T00:00:00.000Z');`
  );
  const acceptance = await querySql(`SELECT id FROM taskAcceptances WHERE taskId = ${task[0].id}`);
  const decided = await api(`/api/acceptances/${acceptance[0].id}/decision`, {
    method: 'POST',
    body: { result: 'approved', reason: '自检通过' }
  });
  assert.equal(decided.status, 200, JSON.stringify(decided.json));
  assert.equal(decided.json.autoCompleted?.escalated, true, JSON.stringify(decided.json.autoCompleted));
  const running = await querySql(
    `SELECT id, status FROM approvalInstances WHERE projectId = ${projectId} AND flowKey = 'projectClose' AND status = 'running'`
  );
  assert.equal(running.length, 1, '应生成结项审批而不是直接完成');
  const projectRow = await querySql(`SELECT status FROM projects WHERE id = ${projectId}`);
  assert.equal(projectRow[0].status, 'in_progress', '审批未通过前项目保持进行中');
});

test('P2a-A5：详情瘦身与 ?full=1 兼容，单页签响应 ≤200KB', async () => {
  const projectId = await writableProjectId();
  const slim = await api(`/api/projects/${projectId}`);
  assert.equal(slim.status, 200);
  assert.ok(slim.json.project?.id, JSON.stringify(slim.json));
  assert.ok(slim.json.summary?.verdict?.title);
  assert.ok(Array.isArray(slim.json.nextActions));
  assert.ok(Array.isArray(slim.json.actions));
  assert.equal(slim.json.project.tasks, undefined, '瘦身后不应再带 tasks');
  const slimBytes = Buffer.byteLength(JSON.stringify(slim.json));
  assert.ok(slimBytes < 200 * 1024, `瘦身详情不应超过 200KB，实际 ${slimBytes}`);

  const full = await api(`/api/projects/${projectId}?full=1`);
  assert.equal(full.status, 200);
  assert.ok(Array.isArray(full.json.project?.tasks), 'full=1 应保留旧结构');
  assert.ok(full.json.summary?.verdict);

  const overview = await api(`/api/projects/${projectId}/overview`);
  assert.equal(overview.status, 200);
  assert.ok(overview.json.verdict?.title);
  assert.ok(Buffer.byteLength(JSON.stringify(overview.json)) < 200 * 1024);
  assert.ok(overview.json.today && Array.isArray(overview.json.today.myTasks));
});

test('P2a-L1：审批流保存前校验可定位节点，非法通知节点被拒绝', async () => {
  const draft = {
    steps: [
      {
        stepKey: 'notify_bad',
        label: '通知节点',
        nodeType: 'notify',
        candidateSource: 'specified',
        checklist: ['不应出现在通知节点']
      },
      { stepKey: 'approval_ok', label: '审批节点', candidateSource: 'projectOwner' }
    ]
  };
  const invalid = await api('/api/system/approval-flows/taskAcceptance', { method: 'PUT', body: draft });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.json));
  assert.equal(invalid.json.code, 'APPROVAL_FLOW_INVALID');
  assert.ok(
    invalid.json.details.issues.some((item) => item.code === 'FLOW_NOTIFY_FIELDS' && item.stepKey === 'notify_bad'),
    JSON.stringify(invalid.json.details)
  );

  const check = await api('/api/system/approval-flows/taskAcceptance/validate', { method: 'POST', body: draft });
  assert.equal(check.status, 200);
  assert.equal(check.json.ok, false);
  assert.equal(check.json.issues[0].stepKey, 'notify_bad');
  assert.equal(check.json.issues[0].sequence, 1);

  const ok = await api('/api/system/approval-flows/taskAcceptance/validate', {
    method: 'POST',
    body: { steps: [{ stepKey: 'acceptance', label: '完成验收', candidateSource: 'projectOwner' }] }
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
  await api('/api/system/approval-flows/taskAcceptance/reset', { method: 'POST', body: {} });
});

test('P2a-L4/L6：账号数口径自洽，菜单图标白名单下发', async () => {
  const users = await api('/api/system/users');
  assert.equal(users.status, 200);
  const counts = users.json.counts;
  assert.equal(counts.withRole + counts.withoutRole, counts.total);
  assert.equal(counts.active + counts.disabled, counts.total);
  const disabledUsers = await querySql(
    "SELECT COUNT(*) AS count FROM systemUsers WHERE status = 'disabled' AND COALESCE(isService, 0) = 0"
  );
  assert.equal(counts.disabled, Number(disabledUsers[0].count), '停用数与数据库同一口径');

  const menus = await api('/api/system/menus');
  assert.equal(menus.status, 200);
  assert.ok(Array.isArray(menus.json.iconOptions));
  assert.ok(menus.json.iconOptions.includes('FolderKanban'));
  const badIcon = await api('/api/system/menus', {
    method: 'POST',
    body: { label: '图标白名单测试', key: 'p2a-icon-test', type: 'action', icon: 'NotAnIcon' }
  });
  assert.equal(badIcon.status, 201, JSON.stringify(badIcon.json));
  const created = await querySql("SELECT icon FROM menus WHERE key = 'p2a-icon-test'");
  assert.equal(created[0].icon, '', '非法图标应落空串，由前端回退 Circle');
  await execSql("DELETE FROM menus WHERE key = 'p2a-icon-test'");
});


test('P2b-M1：里程碑派生幂等、任务改名同步、启动自动派生', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2B-M1', { owner });
  // 第二个一级任务 + 一个子任务（子任务走最近一级祖先归属）
  await execSql(
    `INSERT INTO tasks (projectId, parentId, title, assignee, assignees, priority, estimateDays, startDate, dueDate, progress, status, createdAt, updatedAt)
     VALUES (${projectId}, NULL, 'P2B-M1 阶段二', '${owner}', '["${owner}"]', 'P2', 4, '2026-12-01', '2027-02-10', 0, 'todo', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');
     INSERT INTO tasks (projectId, parentId, title, assignee, assignees, priority, estimateDays, startDate, dueDate, progress, status, createdAt, updatedAt)
     VALUES (${projectId}, last_insert_rowid(), 'P2B-M1 子任务', '${owner}', '["${owner}"]', 'P2', 2, '2026-12-01', '2027-01-20', 0, 'todo', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');`
  );

  const first = await api(`/api/projects/${projectId}/milestones/derive`, { method: 'POST', body: {} });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.created, 2);
  assert.equal(first.json.items.length, 2);
  const second = await api(`/api/projects/${projectId}/milestones/derive`, { method: 'POST', body: {} });
  assert.equal(second.json.created, 0);
  assert.equal(second.json.items.length, 2, '连跑不应新增里程碑');

  // 一级任务改名/改期 → 派生里程碑同步，名称/日期不可直接改
  await execSql(
    `UPDATE tasks SET title = 'P2B-M1 阶段一（改）', dueDate = '2027-01-25' WHERE projectId = ${projectId} AND parentId IS NULL AND id = (SELECT MIN(id) FROM tasks WHERE projectId = ${projectId} AND parentId IS NULL)`
  );
  const synced = await api(`/api/projects/${projectId}/milestones/derive`, { method: 'POST', body: {} });
  assert.equal(synced.status, 200);
  assert.ok(synced.json.updated >= 1, JSON.stringify(synced.json));
  const syncedNames = synced.json.items.map((item) => item.name);
  assert.ok(syncedNames.includes('P2B-M1 阶段一（改）'));

  const derived = synced.json.items.find((item) => item.source === 'derived');
  const readonly = await api(`/api/projects/${projectId}/milestones/${derived.id}`, {
    method: 'PATCH',
    body: { name: '直接改派生名称' }
  });
  assert.equal(readonly.status, 409);
  assert.equal(readonly.json.code, 'MILESTONE_DERIVED_READONLY');

  // 首次启动自动派生
  const startProject = await insertP2aProject('P2B-M1-START', { owner });
  const started = await api(`/api/projects/${startProject}/transition`, { method: 'POST', body: { action: 'start' } });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const auto = await api(`/api/projects/${startProject}/milestones`);
  assert.equal(auto.status, 200);
  assert.equal(auto.json.items.length, 1, '启动时应自动派生一级任务里程碑');
});

test('P2b-M2：里程碑进度按关联叶子 BAC 加权，不进入项目进度', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2B-M2', { owner, status: 'in_progress' });
  await execSql(
    `UPDATE tasks SET bacHours = 10, confirmedProgress = 50, progress = 50, status = 'in_progress' WHERE projectId = ${projectId};
     INSERT INTO tasks (projectId, parentId, title, assignee, assignees, priority, estimateDays, bacHours, confirmedProgress, progress, startDate, dueDate, status, createdAt, updatedAt)
     VALUES (${projectId}, NULL, 'P2B-M2 验收完成阶段', '${owner}', '["${owner}"]', 'P2', 4, 30, 100, 100, '2026-12-01', '2027-02-10', 'done', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');`
  );
  const metricsBefore = await api(`/api/projects/${projectId}/metrics`);
  const derive = await api(`/api/projects/${projectId}/milestones/derive`, { method: 'POST', body: {} });
  assert.equal(derive.status, 200, JSON.stringify(derive.json));
  const byName = new Map(derive.json.items.map((item) => [item.name, item]));
  assert.equal(byName.get('P2B-M2 叶子任务').progress, 50);
  assert.equal(byName.get('P2B-M2 验收完成阶段').progress, 100);
  const metricsAfter = await api(`/api/projects/${projectId}/metrics`);
  assert.equal(
    metricsAfter.json.metrics.confirmedProgress,
    metricsBefore.json.metrics.confirmedProgress,
    '里程碑派生前后项目进度必须相等'
  );
});

test('P2b-M3：里程碑达成需全部叶子验收 + 负责人点检，点检追加上限', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2B-M3', { owner, status: 'in_progress' });
  const derive = await api(`/api/projects/${projectId}/milestones/derive`, { method: 'POST', body: {} });
  assert.equal(derive.status, 200);
  const milestone = derive.json.items[0];

  const onTrack = await api(`/api/projects/${projectId}/milestones/${milestone.id}/checkpoints`, {
    method: 'POST',
    body: { result: 'on_track', confidence: 'high', note: '本周完成联调' }
  });
  assert.equal(onTrack.status, 201, JSON.stringify(onTrack.json));
  const duplicate = await api(`/api/projects/${projectId}/milestones/${milestone.id}/checkpoints`, {
    method: 'POST',
    body: { result: 'on_track', note: '重复点检' }
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.code, 'CHECKPOINT_DUPLICATE');

  const notReady = await api(`/api/projects/${projectId}/milestones/${milestone.id}/checkpoints`, {
    method: 'POST',
    body: { result: 'achieved', note: '未验收先达成' }
  });
  assert.equal(notReady.status, 409);
  assert.equal(notReady.json.code, 'MILESTONE_NOT_READY');

  await execSql(
    `UPDATE tasks SET progress = 100, confirmedProgress = 100, status = 'done' WHERE projectId = ${projectId}`
  );
  // 同一天同一人已点检，先清理上一条以便验证达成留痕
  await execSql(`DELETE FROM milestoneCheckpoints WHERE milestoneId = ${milestone.id}`);
  const achieved = await api(`/api/projects/${projectId}/milestones/${milestone.id}/checkpoints`, {
    method: 'POST',
    body: { result: 'achieved', confidence: 'high', note: '全部验收通过' }
  });
  assert.equal(achieved.status, 201, JSON.stringify(achieved.json));
  assert.equal(achieved.json.milestone.status, 'achieved');
  assert.ok(achieved.json.milestone.actualDate);
  assert.equal(achieved.json.milestone.achievedBy, owner);

  const frozen = await api(`/api/projects/${projectId}/milestones/${milestone.id}/checkpoints`, {
    method: 'POST',
    body: { result: 'on_track', note: '达成后再点检' }
  });
  assert.equal(frozen.status, 409);
  assert.equal(frozen.json.code, 'MILESTONE_ACHIEVED_LOCKED');

  const events = await querySql(
    `SELECT type FROM activityEvents WHERE projectId = ${projectId} AND type IN ('milestone.checkpoint','milestone.achieved')`
  );
  assert.ok(events.length >= 2, '点检与达成均应写事件');
  const audits = await querySql(
    `SELECT COUNT(*) AS count FROM systemAuditLogs WHERE entityType = 'milestone' AND action = 'milestone_checkpoint'`
  );
  assert.ok(Number(audits[0].count) >= 1, '点检应写审计');

  // 已有点检的里程碑关闭时保留记录，不物理删除
  const closed = await api(`/api/projects/${projectId}/milestones/${milestone.id}`, { method: 'DELETE' });
  assert.equal(closed.status, 200, JSON.stringify(closed.json));
  assert.equal(closed.json.deleted, false);
  assert.equal(closed.json.milestone.status, 'cancelled');
  const kept = await querySql(`SELECT COUNT(*) AS count FROM milestoneCheckpoints WHERE milestoneId = ${milestone.id}`);
  assert.ok(Number(kept[0].count) >= 1, '关闭里程碑不应删除点检记录');
});

test('P2b-S1：周状态截止口径、同周覆盖 revision 与事件/审计', async () => {
  // 周五 18:00 前不逾期；周五 18:00 后期望未更新；周一 09:00 后逾期
  const wednesday = statusUpdateWindowAt(new Date('2026-12-16T10:00:00'));
  assert.equal(wednesday.due, false);
  assert.equal(wednesday.overdue, false);
  const fridayEarly = statusUpdateWindowAt(new Date('2026-12-18T17:00:00'));
  assert.equal(fridayEarly.due, false);
  const fridayLate = statusUpdateWindowAt(new Date('2026-12-18T18:30:00'));
  assert.equal(fridayLate.due, true);
  assert.equal(fridayLate.overdue, false);
  const mondayLate = statusUpdateWindowAt(new Date('2026-12-21T09:30:00'));
  assert.equal(mondayLate.overdue, true);

  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2B-S1', { owner, status: 'in_progress' });
  const short = await api(`/api/projects/${projectId}/status-updates`, {
    method: 'POST',
    body: { state: 'on_track', summary: '太快' }
  });
  assert.equal(short.status, 400);
  assert.equal(short.json.code, 'STATUS_UPDATE_REQUIRED');

  const created = await api(`/api/projects/${projectId}/status-updates`, {
    method: 'POST',
    body: { state: 'at_risk', summary: '接口联调受供应商排期影响，本周延迟两天', risks: '供应商排期', nextSteps: '周一升级协调' }
  });
  assert.equal(created.status, 200, JSON.stringify(created.json));
  assert.equal(created.json.item.revision, 1);
  const updated = await api(`/api/projects/${projectId}/status-updates`, {
    method: 'POST',
    body: { state: 'on_track', summary: '供应商已确认排期，本周按计划推进', nextSteps: '保持每日同步' }
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.json));
  assert.equal(updated.json.item.revision, 2);
  assert.equal(updated.json.item.periodStart, created.json.item.periodStart);

  const latest = await api(`/api/projects/${projectId}/status-updates?scope=latest`);
  assert.equal(latest.json.summary.latestState, 'on_track');
  const history = await api(`/api/projects/${projectId}/status-updates?scope=history`);
  assert.equal(history.json.total, 1, '同一周覆盖不新增行');

  const detail = await api(`/api/projects/${projectId}?full=1`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.summary.statusUpdate.latestState, 'on_track');
  assert.ok(detail.json.summary.statusUpdate.periodStart);
  assert.ok(detail.json.summary.milestoneStats);

  const events = await querySql(
    `SELECT payload FROM activityEvents WHERE projectId = ${projectId} AND type = 'project.status_update' ORDER BY id`
  );
  assert.equal(events.length, 2);
  const audits = await querySql(
    `SELECT COUNT(*) AS count FROM systemAuditLogs WHERE entityType = 'project' AND entityId = ${projectId} AND action = 'project_status_update'`
  );
  assert.equal(Number(audits[0].count), 2);
});

test('P2b-P1：里程碑与周状态写权限仅负责人/设置权限，成员只读', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2B-P1', { owner, status: 'in_progress' });
  const guest = await createUser('P2B访客', 'guest');
  await execSql(
    `INSERT INTO projectMembers (projectId, userName, role, addedBy, createdAt, updatedAt)
     VALUES (${projectId}, 'P2B访客', 'member', '${owner}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  await withUser(guest, async () => {
    const read = await api(`/api/projects/${projectId}/milestones`);
    assert.equal(read.status, 200, JSON.stringify(read.json));
    const create = await api(`/api/projects/${projectId}/milestones`, {
      method: 'POST',
      body: { name: '访客创建的里程碑', dueDate: '2027-01-10' }
    });
    assert.equal(create.status, 403);
    assert.equal(create.json.code, 'FORBIDDEN');
    const status = await api(`/api/projects/${projectId}/status-updates`, {
      method: 'POST',
      body: { state: 'on_track', summary: '访客尝试更新项目周状态内容' }
    });
    assert.equal(status.status, 403);
    assert.equal(status.json.code, 'FORBIDDEN');
  });
});

test('P2a-F1：结项审批驳回后可重新提交，不复用已终止实例', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-F1', { owner, status: 'in_progress', taskProgress: 100, taskStatus: 'done' });
  await execSql(`UPDATE tasks SET confirmedProgress = 100 WHERE projectId = ${projectId}`);
  // 让部门负责人候选回落到项目设置权限账号，便于非发起人审批
  await execSql(`UPDATE projects SET departmentId = NULL WHERE id = ${projectId}`);
  const reviewer = seededUser('邵宁');
  const first = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'complete', reason: '任务完成申请结项' }
  });
  assert.equal(first.status, 202, JSON.stringify(first.json));
  const firstId = first.json.approval.id;
  const detail = await api(`/api/approvals/${firstId}`);
  const nodeId =
    detail.json.currentNode?.id ||
    detail.json.currentNodeId ||
    detail.json.nodes?.find((node) => node.status === 'pending')?.id;
  await withUser(reviewer, async () => {
    const rejected = await api(`/api/approvals/${firstId}/reject`, {
      method: 'POST',
      body: { nodeId, note: '还有验收材料未补齐' },
      headers: { 'Idempotency-Key': 'p2a-f1-reject' }
    });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.json));
  });
  const oldRow = await querySql(`SELECT status FROM approvalInstances WHERE id = ${firstId}`);
  assert.equal(oldRow[0].status, 'rejected');

  const second = await api(`/api/projects/${projectId}/transition`, {
    method: 'POST',
    body: { action: 'complete', reason: '材料补齐后重新提交结项' }
  });
  assert.equal(second.status, 202, JSON.stringify(second.json));
  assert.notEqual(second.json.approval.id, firstId, '驳回后重新提交必须创建新实例');
  const secondRow = await querySql(`SELECT status FROM approvalInstances WHERE id = ${second.json.approval.id}`);
  assert.equal(secondRow[0].status, 'running');
});

test('P2a-F2：状态迁移审计失败时事务整体回滚', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-F2', { owner, status: 'planning' });
  const before = await querySql(`SELECT status, version FROM projects WHERE id = ${projectId}`);
  await execSql(
    `CREATE TRIGGER p2a_fail_audit BEFORE INSERT ON systemAuditLogs
     WHEN NEW.action = 'project_transition'
     BEGIN SELECT RAISE(ABORT, 'audit down'); END;`
  );
  try {
    const failed = await api(`/api/projects/${projectId}/transition`, {
      method: 'POST',
      body: { action: 'start' }
    });
    assert.equal(failed.status, 500, JSON.stringify(failed.json));
  } finally {
    await execSql('DROP TRIGGER IF EXISTS p2a_fail_audit');
  }
  const after = await querySql(`SELECT status, version FROM projects WHERE id = ${projectId}`);
  assert.equal(after[0].status, 'planning', '审计失败不能落库状态');
  assert.equal(after[0].version, before[0].version, '版本号也不能变化');
  const events = await querySql(
    `SELECT COUNT(*) AS count FROM activityEvents WHERE projectId = ${projectId} AND type = 'project.started'`
  );
  assert.equal(Number(events[0].count), 0, '审计失败时事件也必须回滚');
});

test('P2a-F3：capabilities 与 actions 同源，abort 仅负责人/部门负责人', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-F3', { owner, status: 'in_progress' });
  const view = await api(`/api/projects/${projectId}/transitions`);
  assert.equal(view.status, 200, JSON.stringify(view.json));
  const complete = view.json.actions.find((item) => item.action === 'complete');
  assert.equal(complete.enabled, false, '未完成任务不能 complete');
  assert.equal(view.json.capabilities.complete, false);

  const guest = await createUser('P2A-F3访客', 'guest');
  await execSql(
    `INSERT INTO projectMembers (projectId, userName, role, addedBy, createdAt, updatedAt)
     VALUES (${projectId}, 'P2A-F3访客', 'member', '${owner}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  await withUser(guest, async () => {
    const denied = await api(`/api/projects/${projectId}/transition`, {
      method: 'POST',
      body: { action: 'abort', reason: '普通成员尝试中止项目' }
    });
    assert.equal(denied.status, 403, JSON.stringify(denied.json));
    assert.equal(denied.json.code, 'FORBIDDEN');
  });

  // 指定为部门负责人后允许发起中止审批
  const department = await querySql('SELECT id FROM departments ORDER BY id LIMIT 1');
  assert.ok(department.length, '应存在部门');
  await execSql(
    `UPDATE projects SET departmentId = ${department[0].id} WHERE id = ${projectId};
     UPDATE departments SET managerId = ${guest.id} WHERE id = ${department[0].id};`
  );
  await withUser(guest, async () => {
    const allowed = await api(`/api/projects/${projectId}/transition`, {
      method: 'POST',
      body: { action: 'abort', reason: '部门负责人决定中止项目' }
    });
    // 通过权限后可能因“发起人=唯一部门负责人”被自审规则拦住，但错误码不能是 FORBIDDEN
    assert.ok([202, 400].includes(allowed.status), JSON.stringify(allowed.json));
    if (allowed.status === 400) assert.equal(allowed.json.code, 'APPROVAL_NO_CANDIDATE');
  });

  // 变更审批在途时 pause 不可用
  const changeProject = await insertP2aProject('P2A-F3B', { owner, status: 'in_progress' });
  const change = await api(`/api/projects/${changeProject}/transition`, {
    method: 'POST',
    body: {
      action: 'change_period',
      reason: '客户要求提前一个月交付联调版本',
      payload: { startDate: '2026-12-01', endDate: '2027-02-28' }
    },
    headers: { 'Idempotency-Key': 'p2a-f3-change-1' }
  });
  assert.equal(change.status, 202, JSON.stringify(change.json));
  const locked = await api(`/api/projects/${changeProject}/transitions`);
  const pause = locked.json.actions.find((item) => item.action === 'pause');
  assert.equal(pause.enabled, false, '变更审批中不能暂停');
  assert.equal(locked.json.capabilities.pause, false);
});

test('P2a-F4：暂停项目静音逾期提醒', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-F4', { owner, status: 'in_progress' });
  await execSql(
    `UPDATE tasks SET dueDate = '2026-01-01', startDate = '2025-12-01', status = 'todo', progress = 0 WHERE projectId = ${projectId}`
  );
  const first = await api('/api/alerts/run', { method: 'POST', body: { date: '2026-12-16' } });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const active = await querySql(
    `SELECT COUNT(*) AS count FROM alerts WHERE projectId = ${projectId} AND status = 'open'`
  );
  assert.ok(Number(active[0].count) >= 1, '进行中项目应产生逾期提醒');

  await execSql(`UPDATE projects SET status = 'on_hold', pausedAt = '2026-12-16T00:00:00.000Z' WHERE id = ${projectId}`);
  const second = await api('/api/alerts/run', { method: 'POST', body: { date: '2026-12-16' } });
  assert.equal(second.status, 200, JSON.stringify(second.json));
  const remaining = await querySql(
    `SELECT COUNT(*) AS count FROM alerts WHERE projectId = ${projectId} AND status = 'open'`
  );
  assert.equal(Number(remaining[0].count), 0, '暂停后不应再有打开状态的提醒');
});

test('P2a-F5：specified 空候选人、菜单图标白名单与 P2 开关', async () => {
  const invalid = await api('/api/system/approval-flows/taskAcceptance/validate', {
    method: 'POST',
    body: { steps: [{ stepKey: 'specified_empty', label: '指定评审', candidateSource: 'specified' }] }
  });
  assert.equal(invalid.status, 200);
  assert.ok(
    invalid.json.issues.some((issue) => issue.code === 'FLOW_REVIEWER_EMPTY' && issue.field === 'defaultReviewers'),
    JSON.stringify(invalid.json)
  );

  const menu = await api('/api/system/menus');
  assert.equal(menu.status, 200);
  assert.ok(menu.json.iconOptions.includes('ListTree'));
  assert.ok(menu.json.iconOptions.includes('KeyRound'));
  const created = await api('/api/system/menus', {
    method: 'POST',
    body: { key: 'p2a-f5', label: 'P2A-F5菜单', type: 'page', path: '/p2a-f5', icon: 'ListTree', permissionKeys: [] }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.menu.icon, 'ListTree');

  assert.equal(p2Flag('state'), true);
  process.env.PMS_P2_STATE = '0';
  assert.equal(p2Flag('state'), false);
  process.env.PMS_P2_STATE = '1';
  assert.equal(p2Flag('state'), true);
  delete process.env.PMS_P2_STATE;
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/rollback-p2.mjs')));
});

test('P2a-F6：服务令牌审计 actorType=service，回滚脚本可导出 P2 数据', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-F6', { owner, status: 'in_progress' });
  const tokenOwner = await createUser('P2令牌服务', 'admin');
  const session = await loginUser(tokenOwner);
  const issued = await api('/api/auth/tokens', {
    method: 'POST',
    session,
    body: { name: 'P2 服务令牌', scopes: ['project:write'], expiresInDays: 7 }
  });
  assert.equal(issued.status, 201, JSON.stringify(issued.json));
  // 令牌签发后把账号标记为服务身份，验证审计按令牌类型落 service
  await execSql(`UPDATE systemUsers SET isService = 1 WHERE id = ${tokenOwner.id}`);
  const pausedResponse = await fetch(`${BASE}/api/projects/${projectId}/transition`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${issued.json.plaintext}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ action: 'pause', reason: '维护窗口暂停' })
  });
  const paused = { status: pausedResponse.status, json: await pausedResponse.json() };
  assert.equal(paused.status, 200, JSON.stringify(paused.json));
  const audit = await querySql(
    `SELECT actorType FROM systemAuditLogs WHERE action = 'project_transition' AND entityId = ${projectId} ORDER BY id DESC LIMIT 1`
  );
  assert.equal(audit[0].actorType, 'service');
  await execSql(`UPDATE systemUsers SET isService = 0 WHERE id = ${tokenOwner.id}`);

  const output = execFileSync(process.execPath, [path.join(ROOT, 'scripts/rollback-p2.mjs')], {
    env: { ...process.env, PMS_DATA_DIR: DATA_DIR },
    encoding: 'utf8'
  });
  assert.match(output, /PMS_P2_STATE/);
  assert.ok(fs.readdirSync(DATA_DIR).some((name) => name.startsWith('rollback-p2-')));
});

test('P2a-F7：结项流程不可用时返回明确错误码，不回落成 completed', async () => {
  const owner = await adminDisplayName();
  const projectId = await insertP2aProject('P2A-F7', {
    owner,
    status: 'in_progress',
    taskProgress: 100,
    taskStatus: 'done'
  });
  await execSql(`UPDATE tasks SET confirmedProgress = 100 WHERE projectId = ${projectId}`);
  await execSql(
    `INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, dueDate, createdAt, updatedAt)
     VALUES ('P2A-F7-ISS', ${projectId}, '联调阻塞', '', 'blocker', 'P0', 'open', '${owner}', '${owner}', '2027-01-10', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const task = await querySql(`SELECT id FROM tasks WHERE projectId = ${projectId}`);
  await execSql(
    `INSERT INTO taskAcceptances (taskId, applicant, result, reason, reviewer, appliedAt)
     VALUES (${task[0].id}, '陈晨', 'pending', '', '${owner}', '2026-12-01T00:00:00.000Z')`
  );
  const acceptance = await querySql(`SELECT id FROM taskAcceptances WHERE taskId = ${task[0].id}`);
  await execSql("UPDATE approvalFlows SET enabled = 0 WHERE flowKey = 'projectClose'");
  let decided;
  try {
    decided = await api(`/api/acceptances/${acceptance[0].id}/decision`, {
      method: 'POST',
      body: { result: 'approved', reason: '自检通过' }
    });
  } finally {
    await execSql("UPDATE approvalFlows SET enabled = 1 WHERE flowKey = 'projectClose'");
  }
  assert.equal(decided.status, 200, JSON.stringify(decided.json));
  assert.equal(decided.json.autoCompleted, null);
  assert.equal(decided.json.autoCloseError?.code, 'AUTO_CLOSE_APPROVAL_UNAVAILABLE');
  const row = await querySql(`SELECT status, version FROM projects WHERE id = ${projectId}`);
  assert.equal(row[0].status, 'in_progress', '流程不可用时不得直接完成项目');
  const events = await querySql(
    `SELECT COUNT(*) AS count FROM activityEvents WHERE projectId = ${projectId} AND type = 'project.closed'`
  );
  assert.equal(Number(events[0].count), 0);
});

test('P2c-B1：部门看板聚合与下钻同源、双周点检追加、CSV 导出', async () => {
  const owner = await adminDisplayName();
  const department = await querySql('SELECT id FROM departments ORDER BY id LIMIT 1');
  assert.ok(department.length, '应存在部门');
  const departmentId = Number(department[0].id);
  const admin = await querySql("SELECT id FROM systemUsers WHERE username = 'admin'");
  await execSql(`UPDATE departments SET managerId = ${admin[0].id} WHERE id = ${departmentId}`);
  // 点检锚点固定在 2027-01-04；测试把锚点前移，保证当前周期已开始（生产行为不变）
  await execSql("UPDATE appConfig SET value = '2026-11-02' WHERE key = 'managementCheckinAnchorDate'");
  const projectId = await insertP2aProject('P2C-B1', {
    owner,
    status: 'in_progress',
    taskProgress: 50,
    taskStatus: 'in_progress',
    departmentId
  });

  const board = await api(`/api/board/departments/${departmentId}?includeSub=1`);
  assert.equal(board.status, 200, JSON.stringify(board.json));
  assert.equal(board.json.department.id, departmentId);
  assert.ok(board.json.scope.departmentIds.includes(departmentId));
  assert.equal(board.json.metrics.projects.total >= 1, true);
  assert.ok(Array.isArray(board.json.lanes));
  const laneTotal = board.json.lanes.reduce((sum, lane) => sum + Number(lane.count || 0), 0);
  assert.equal(laneTotal, board.json.metrics.projects.total, '泳道 count 与指标项目数必须同源');
  const card = board.json.lanes.flatMap((lane) => lane.items).find((item) => item.id === projectId);
  assert.ok(card, '看板应包含新建项目');

  const detail = await api(`/api/projects/${projectId}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(card.summary.progress, detail.json.summary.progress, '看板卡片与详情进度必须同源');
  assert.equal(card.health.score, detail.json.summary.health.score);

  const drill = await api(`/api/board/departments/${departmentId}/projects/${projectId}`);
  assert.equal(drill.status, 200, JSON.stringify(drill.json));
  assert.equal(drill.json.project.id, projectId);
  assert.deepEqual(drill.json.project.progress, detail.json.summary.progress);
  assert.ok(drill.json.evm, '下钻应带 EVM 摘要');

  const version = drill.json.currentSnapshot.snapshotVersion;
  const checkin = await api('/api/management-checkins', {
    method: 'POST',
    body: {
      projectId,
      expectedSnapshot: version,
      conclusion: 'at_risk',
      risks: '接口联调延后',
      actions: '本周补齐测试环境',
      nextSteps: '12-23 前完成 UAT'
    }
  });
  assert.equal(checkin.status, 201, JSON.stringify(checkin.json));
  assert.equal(checkin.json.revision, 1);
  const revised = await api('/api/management-checkins', {
    method: 'POST',
    body: { projectId, expectedSnapshot: version, conclusion: 'on_track', risks: '风险已缓解' }
  });
  assert.equal(revised.status, 201, JSON.stringify(revised.json));
  assert.equal(revised.json.revision, 2, '同周期修正必须追加 revision');
  const rows = await querySql(`SELECT revision FROM managementCheckins WHERE projectId = ${projectId} ORDER BY revision`);
  assert.deepEqual(rows.map((row) => Number(row.revision)), [1, 2], '历史 revision 不能被覆盖');

  const stale = await api('/api/management-checkins', {
    method: 'POST',
    body: { projectId, expectedSnapshot: 'stale-snapshot-token', conclusion: 'on_track' }
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, 'CHECKIN_SNAPSHOT_STALE');
  assert.ok(stale.json.details?.latest, '409 应返回最新快照');

  const guest = await createUser('P2C看板访客', 'guest');
  await withUser(guest, async () => {
    const denied = await api(`/api/board/departments/${departmentId}`);
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, 'BOARD_FORBIDDEN');
    const deniedCheckin = await api('/api/management-checkins', {
      method: 'POST',
      body: { projectId, expectedVersion: version, conclusion: 'on_track' }
    });
    assert.equal(deniedCheckin.status, 403);
    assert.equal(deniedCheckin.json.code, 'BOARD_FORBIDDEN');
  });

  const csvResponse = await fetch(`${BASE}/api/board/departments/${departmentId}/export?type=projects`, {
    headers: { cookie: cookieHeader() }
  });
  assert.equal(csvResponse.status, 200);
  const csvBuffer = Buffer.from(await csvResponse.arrayBuffer());
  assert.deepEqual([...csvBuffer.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'CSV 应带 UTF-8 BOM');
  const csv = csvBuffer.toString('utf8');
  assert.ok(csv.includes('# 口径：'), 'CSV 应带口径行');
  assert.ok(csv.includes('P2C-B1'), 'CSV 应包含项目行');

  const systemMenus = await api('/api/system/menus');
  const flattenMenus = (nodes) => nodes.flatMap((node) => [node, ...flattenMenus(node.children || [])]);
  // S1：部门看板并入「经营（部门）」· 项目组合，一级入口指向 /operations
  const operationsMenu = flattenMenus(systemMenus.json.items).find((menu) => menu.key === 'operations');
  assert.ok(operationsMenu, '经营（部门）应作为一级入口下发');
  assert.equal(operationsMenu.parentKey, null);
  assert.equal(operationsMenu.path, '/operations');
  assert.equal(
    flattenMenus(systemMenus.json.items).some((menu) => menu.key === 'project-board'),
    false,
    '旧的部门看板菜单项不应再出现'
  );
});

test('P2c-B2：双周点检提醒去重、7 天升级、点检后停止', async () => {
  const owner = await adminDisplayName();
  const department = await querySql('SELECT id FROM departments ORDER BY id LIMIT 1');
  const departmentId = Number(department[0].id);
  const admin = await querySql("SELECT id FROM systemUsers WHERE username = 'admin'");
  await execSql(`UPDATE departments SET managerId = ${admin[0].id} WHERE id = ${departmentId}`);
  // 点检锚点固定在 2027-01-04；测试把锚点前移，保证当前周期已开始（生产行为不变）
  await execSql("UPDATE appConfig SET value = '2026-11-02' WHERE key = 'managementCheckinAnchorDate'");
  const projectId = await insertP2aProject('P2C-B2', {
    owner,
    status: 'in_progress',
    taskProgress: 20,
    departmentId
  });

  const dueDay = await api('/api/alerts/run', { method: 'POST', body: { date: '2026-12-27' } });
  assert.equal(dueDay.status, 200, JSON.stringify(dueDay.json));
  const firstKinds = await querySql(
    `SELECT kind FROM managementCheckinReminders WHERE projectId = ${projectId} ORDER BY kind`
  );
  assert.deepEqual(firstKinds.map((row) => row.kind), ['due']);
  const dueEvent = await querySql(
    `SELECT COUNT(*) AS count FROM activityEvents WHERE type = 'management_checkin.due' AND projectId = ${projectId}`
  );
  assert.ok(Number(dueEvent[0].count) >= 1, 'due 提醒也要写 activityEvents');
  const repeat = await api('/api/alerts/run', { method: 'POST', body: { date: '2026-12-27' } });
  assert.equal(repeat.status, 200);
  const repeatKinds = await querySql(`SELECT COUNT(*) AS count FROM managementCheckinReminders WHERE projectId = ${projectId}`);
  assert.equal(Number(repeatKinds[0].count), 1, '同一周期同一提醒只发一次');

  const overdue = await api('/api/alerts/run', { method: 'POST', body: { date: '2026-12-31' } });
  assert.equal(overdue.status, 200);
  const overdueKinds = await querySql(`SELECT kind FROM managementCheckinReminders WHERE projectId = ${projectId} ORDER BY kind`);
  assert.deepEqual(overdueKinds.map((row) => row.kind), ['due', 'overdue1']);
  const ownerNotified = await querySql(
    `SELECT COUNT(*) AS count FROM notifications WHERE kind = 'management_checkin_todo' AND title LIKE '%P2C-B2%'`
  );
  assert.ok(Number(ownerNotified[0].count) >= 2, '提醒需同时覆盖部门负责人与项目负责人');

  const escalate = await api('/api/alerts/run', { method: 'POST', body: { date: '2027-01-06' } });
  assert.equal(escalate.status, 200);
  const escalated = await querySql(
    `SELECT COUNT(*) AS count FROM notifications WHERE kind = 'management_checkin_overdue' AND title LIKE '%P2C-B2%'`
  );
  assert.ok(Number(escalated[0].count) >= 1, '逾期 7 天应抄送管理员');

  const drill = await api(`/api/board/departments/${departmentId}/projects/${projectId}`);
  assert.equal(drill.status, 200, JSON.stringify(drill.json));
  const done = await api('/api/management-checkins', {
    method: 'POST',
    body: {
      projectId,
      expectedSnapshot: drill.json.currentSnapshot.snapshotVersion,
      conclusion: 'on_track',
      risks: ''
    }
  });
  assert.equal(done.status, 201, JSON.stringify(done.json));
  const after = await api('/api/alerts/run', { method: 'POST', body: { date: '2026-12-31' } });
  assert.equal(after.status, 200);
  const later = await querySql(
    `SELECT COUNT(*) AS count FROM managementCheckinReminders WHERE projectId = ${projectId} AND kind = 'overdue1'`
  );
  assert.equal(Number(later[0].count), 1, '点检完成后不再追加提醒');
});

test('P2c-B3：周一 09:00 后周状态双周期，默认补交上一周期', async () => {
  const monday = new Date('2026-12-21T10:00:00+08:00');
  const options = statusUpdateWindowOptions(monday);
  assert.equal(options.options.length, 2);
  assert.equal(options.options[0].key, 'previous');
  assert.equal(options.options[0].periodStart, '2026-12-14');
  assert.equal(options.options[1].key, 'current');
  assert.equal(options.options[1].periodStart, '2026-12-21');
  assert.equal(options.current.periodStart, '2026-12-14', '默认补交上一周期');

  const sunday = new Date('2026-12-20T10:00:00+08:00');
  const single = statusUpdateWindowOptions(sunday);
  assert.equal(single.options.length, 2);
  assert.equal(single.options[0].key, 'current');
  assert.equal(single.options[1].key, 'previous', '非周一也允许补交上一周期');
  assert.equal(single.current.key, 'current', '非周一默认仍是本周');

  const projectId = await insertP2aProject('P2C-B3', { status: 'in_progress' });
  const rejected = await api(`/api/projects/${projectId}/status-updates`, {
    method: 'POST',
    body: {
      periodStart: '2026-11-30',
      state: 'on_track',
      summary: '尝试写入过早周期应被拒绝'
    }
  });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.json.code, 'STATUS_UPDATE_PERIOD_CLOSED');

  // P2 终验：补交上一期必须可保存（详情页入口随时可能出现）
  const previous = statusUpdateWindowOptions().options.find((option) => option.key === 'previous');
  assert.ok(previous, '应提供补交上一周期窗口');
  const backfilled = await api(`/api/projects/${projectId}/status-updates`, {
    method: 'POST',
    body: {
      periodStart: previous.periodStart,
      state: 'on_track',
      summary: '补交上一期项目周状态，窗口应允许保存'
    }
  });
  assert.equal(backfilled.status, 200, JSON.stringify(backfilled.json));
  assert.equal(backfilled.json.item.periodStart, previous.periodStart);
});

test('P2e-T10：里程碑点检同步信心字段并可在详情读到', async () => {
  const projectId = await insertP2aProject('P2E-CONFIDENCE', { status: 'in_progress' });
  const now = new Date().toISOString();
  await execSql(
    `INSERT INTO projectMilestones (projectId, name, status, confidence, source, createdAt, updatedAt)
     VALUES (${projectId}, '信心同步里程碑', 'planned', 'medium', 'manual', '${now}', '${now}')`
  );
  const milestoneId = Number(
    (await querySql(`SELECT id FROM projectMilestones WHERE projectId = ${projectId} ORDER BY id DESC LIMIT 1`))[0].id
  );
  const before = await api(`/api/projects/${projectId}/milestones`);
  assert.equal(before.status, 200, JSON.stringify(before.json));
  assert.equal(before.json.items.find((item) => item.id === milestoneId)?.confidence, 'medium');

  const checkpoint = await api(`/api/projects/${projectId}/milestones/${milestoneId}/checkpoints`, {
    method: 'POST',
    body: { result: 'at_risk', confidence: 'low', note: '风险上升' }
  });
  assert.equal(checkpoint.status, 201, JSON.stringify(checkpoint.json));

  const after = await api(`/api/projects/${projectId}/milestones`);
  assert.equal(
    after.json.items.find((item) => item.id === milestoneId)?.confidence,
    'low',
    '点检信心必须写回 projectMilestones.confidence'
  );
});

/* ------------------------------------------------------------------ */
/* P2d 可追溯链路                                                       */
/* ------------------------------------------------------------------ */

async function restartServer(extraEnv = {}) {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  spawnServer(extraEnv);
  await waitForHealth();
}

async function p2dRequirement(code, status = 'approved') {
  await execSql(
    `INSERT INTO requirements (code, title, description, category, priority, source, proposer, businessValue, acceptanceCriteria, status, createdAt, updatedAt)
     VALUES ('${code}', 'P2d 链路需求 ${code}', '', '业务需求', 'P2', '内部提出', '陈晨', '', '', '${status}', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z')`
  );
  const rows = await querySql(`SELECT id FROM requirements WHERE code = '${code}'`);
  return Number(rows[0].id);
}

test('P2d-T1：关系表回填、Issue 唯一需求回填与逐项目对账 100%', async () => {
  const owner = await adminDisplayName();
  const reqA = await p2dRequirement('P2D-REQ-A');
  const reqB = await p2dRequirement('P2D-REQ-B');
  const reqC = await p2dRequirement('P2D-REQ-C');
  await execSql(`
    INSERT INTO projects (code, name, description, goal, requirementId, mergedRequirementIds, owner, status, priority, createdAt, updatedAt)
    VALUES ('P2D-T1-MULTI', 'P2d 多需求回填', '', '', ${reqA}, '[${reqB},${reqB}]', '${owner}', 'in_progress', 'P2', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, createdAt, updatedAt)
    VALUES ('P2D-ISS-MULTI', last_insert_rowid(), '多需求项目 Issue', 'x', 'risk', 'P2', 'open', '${owner}', '${owner}', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    INSERT INTO projects (code, name, description, goal, requirementId, mergedRequirementIds, owner, status, priority, createdAt, updatedAt)
    VALUES ('P2D-T1-SINGLE', 'P2d 单需求回填', '', '', ${reqC}, '[]', '${owner}', 'in_progress', 'P2', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, createdAt, updatedAt)
    VALUES ('P2D-ISS-SINGLE', last_insert_rowid(), '单需求项目 Issue', 'x', 'risk', 'P2', 'open', '${owner}', '${owner}', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
  `);
  const multi = Number((await querySql("SELECT id FROM projects WHERE code = 'P2D-T1-MULTI'"))[0].id);
  const single = Number((await querySql("SELECT id FROM projects WHERE code = 'P2D-T1-SINGLE'"))[0].id);

  await restartServer();
  await loginAs('admin', adminPassword);

  const multiLinks = await querySql(
    `SELECT requirementId, isPrimary FROM projectRequirements WHERE projectId = ${multi} ORDER BY isPrimary DESC, id`
  );
  assert.equal(multiLinks.length, 2, '主需求 + 合并需求都应回填（重复 ID 去重）');
  assert.equal(Number(multiLinks[0].isPrimary), 1);
  assert.equal(Number(multiLinks[0].requirementId), reqA);
  assert.equal(Number(multiLinks[1].requirementId), reqB);

  const singleLinks = await querySql(
    `SELECT requirementId, isPrimary FROM projectRequirements WHERE projectId = ${single}`
  );
  assert.equal(singleLinks.length, 1);
  assert.equal(Number(singleLinks[0].isPrimary), 1);

  const issues = await querySql(
    `SELECT code, requirementId FROM issues WHERE code IN ('P2D-ISS-MULTI', 'P2D-ISS-SINGLE')`
  );
  const multiIssue = issues.find((row) => row.code === 'P2D-ISS-MULTI');
  const singleIssue = issues.find((row) => row.code === 'P2D-ISS-SINGLE');
  assert.equal(multiIssue.requirementId, null, '多需求项目不得误填 Issue 需求');
  assert.equal(Number(singleIssue.requirementId), reqC, '唯一需求项目应回填 Issue');

  const reportRows = await querySql("SELECT value FROM schemaMeta WHERE key = 'p2.trace.backfill'");
  const report = JSON.parse(reportRows[0].value);
  assert.equal(report.reconciliation.mismatched, 0, '关系表与旧列必须 100% 对账');
  assert.ok(report.issueBackfilled >= 1);

  // 幂等：再次重启不新增关系、不重复事件
  const before = Number((await querySql('SELECT COUNT(*) AS count FROM projectRequirements'))[0].count);
  await restartServer();
  await loginAs('admin', adminPassword);
  const after = Number((await querySql('SELECT COUNT(*) AS count FROM projectRequirements'))[0].count);
  assert.equal(after, before, '迁移重复执行不得重复回填');

  const listed = await api(`/api/projects/${single}/requirements`);
  assert.equal(listed.status, 200, JSON.stringify(listed.json));
  assert.equal(listed.json.primaryRequirementId, reqC);
  assert.equal(listed.json.items.find((item) => item.requirementId === reqC).isPrimary, true);
  assert.equal(listed.json.legacy.inSync, true);
});

test('P2d-T2：links 权限裁剪（可见根 + 不可见相邻实体不返回不计数）', async () => {
  const owner = await adminDisplayName();

  const guest = await createUser('P2D链路访客', 'guest');
  // 收紧为 self 档位：项目因「我负责」可见，项目内他人 Issue 不可见
  await execSql("UPDATE systemRoles SET dataScope = 'self' WHERE key = 'guest'");
  await execSql(`
    INSERT INTO projects (code, name, description, goal, requirementId, mergedRequirementIds, owner, status, priority, createdAt, updatedAt)
    VALUES ('P2D-T2-MEMBER', 'P2d 成员项目', '', '', NULL, '[]', 'P2D链路访客', 'in_progress', 'P2', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
    VALUES ((SELECT id FROM projects WHERE code = 'P2D-T2-MEMBER'), ${guest.id}, 'P2D链路访客', 'member', '${owner}', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, createdAt, updatedAt)
    VALUES ('P2D-ISS-HIDDEN', (SELECT id FROM projects WHERE code = 'P2D-T2-MEMBER'), '成员看不到的 Issue', 'x', 'risk', 'P2', 'open', '${owner}', '${owner}', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
  `);
  const memberProject = Number((await querySql("SELECT id FROM projects WHERE code = 'P2D-T2-MEMBER'"))[0].id);
  const hiddenIssue = Number((await querySql("SELECT id FROM issues WHERE code = 'P2D-ISS-HIDDEN'"))[0].id);
  const invisibleProject = Number(
    (await querySql("SELECT id FROM projects WHERE code = 'P2D-T1-SINGLE'"))[0].id
  );

  const adminHidden = await api(`/api/entities/project/${memberProject}/links`);
  assert.equal(adminHidden.status, 200);
  assert.ok(
    adminHidden.json.links.some((item) => item.type === 'issue' && item.id === hiddenIssue),
    '管理员应看到项目内 Issue'
  );

  await withUser(guest, async () => {
    const denied = await api(`/api/entities/project/${invisibleProject}/links`);
    assert.equal(denied.status, 404, JSON.stringify(denied.json));
    assert.equal(denied.json.code, 'ENTITY_NOT_FOUND');

    const trimmed = await api(`/api/entities/project/${memberProject}/links`);
    assert.equal(trimmed.status, 200, JSON.stringify(trimmed.json));
    assert.equal(trimmed.json.root.type, 'project');
    assert.equal(
      trimmed.json.links.some((item) => item.type === 'issue'),
      false,
      '不可见 Issue 不得出现在链路中'
    );
    assert.deepEqual(trimmed.json.groups, [], '被裁剪实体不计入分组计数');
  });
  await execSql("UPDATE systemRoles SET dataScope = 'involved' WHERE key = 'guest'");
});

test('P2d-T3：depth 上限、类型白名单与八类实体解析', async () => {
  const invalid = await api('/api/entities/project/1/links?depth=3');
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, 'INVALID_ARGUMENT');

  const unknown = await api('/api/entities/foo/1/links');
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.code, 'LINK_TYPE_INVALID');

  const projectId = Number((await querySql("SELECT id FROM projects WHERE code = 'P2D-T1-SINGLE'"))[0].id);
  const graph = await api(`/api/entities/project/${projectId}/links?depth=2`);
  assert.equal(graph.status, 200, JSON.stringify(graph.json));
  assert.equal(graph.json.limits.maxNodes, 50);
  assert.equal(graph.json.limits.maxEdges, 100);
  assert.ok(graph.json.nodes.length <= 50);
  assert.ok(graph.json.edges.length <= 100);
  assert.equal(typeof graph.json.truncated, 'boolean');
  assert.ok(graph.json.edges.every((edge) => edge.from.includes(':') && edge.to.includes(':')));

  const requirementId = Number((await querySql("SELECT id FROM requirements WHERE code = 'P2D-REQ-C'"))[0].id);
  const requirementLinks = await api(`/api/entities/requirement/${requirementId}/links`);
  assert.equal(requirementLinks.status, 200);
  assert.ok(requirementLinks.json.root.href.startsWith('/requirements/'));

  const issueId = Number((await querySql("SELECT id FROM issues WHERE code = 'P2D-ISS-SINGLE'"))[0].id);
  const issueLinks = await api(`/api/entities/issue/${issueId}/links`);
  assert.equal(issueLinks.status, 200);
  assert.ok(issueLinks.json.root.href.startsWith('/issues/'));
  assert.ok(issueLinks.json.links.some((item) => item.type === 'requirement'), 'Issue 应解析出关联需求');

  const version = (await querySql('SELECT id, softwareId FROM softwareVersions ORDER BY id LIMIT 1'))[0];
  const versionLinks = await api(`/api/entities/version/${Number(version.id)}/links`);
  assert.equal(versionLinks.status, 200, JSON.stringify(versionLinks.json));
  assert.ok(versionLinks.json.root.href.includes('/software/'));

  const softwareLinks = await api(`/api/entities/software/${Number(version.softwareId)}/links`);
  assert.equal(softwareLinks.status, 200);
  assert.ok(softwareLinks.json.links.some((item) => item.type === 'version'));

  const task = (await querySql('SELECT id FROM tasks ORDER BY id LIMIT 1'))[0];
  const taskLinks = await api(`/api/entities/task/${Number(task.id)}/links`);
  assert.equal(taskLinks.status, 200);
  assert.ok(taskLinks.json.links.some((item) => item.type === 'project'));

  const milestone = (await querySql('SELECT id FROM projectMilestones ORDER BY id LIMIT 1'))[0];
  if (milestone) {
    const milestoneLinks = await api(`/api/entities/milestone/${Number(milestone.id)}/links`);
    assert.equal(milestoneLinks.status, 200);
    assert.ok(milestoneLinks.json.links.some((item) => item.type === 'project'));
  }

  const approval = (await querySql('SELECT id FROM approvalInstances ORDER BY id LIMIT 1'))[0];
  if (approval) {
    const approvalLinks = await api(`/api/entities/approval/${Number(approval.id)}/links`);
    assert.equal(approvalLinks.status, 200);
  }

  // 开关默认开启，环境变量关闭时只影响入口
  assert.equal(p2Flag('trace'), true);
  process.env.PMS_P2_TRACE = '0';
  assert.equal(p2Flag('trace'), false);
  delete process.env.PMS_P2_TRACE;
});

test('P2d-T4：四类实体跳转、链路写入与主需求解除保护', async () => {
  const single = Number((await querySql("SELECT id FROM projects WHERE code = 'P2D-T1-SINGLE'"))[0].id);
  const reqC = Number((await querySql("SELECT id FROM requirements WHERE code = 'P2D-REQ-C'"))[0].id);
  const reqB = Number((await querySql("SELECT id FROM requirements WHERE code = 'P2D-REQ-B'"))[0].id);

  const linked = await api(`/api/entities/project/${single}/links`, {
    method: 'POST',
    body: { targetType: 'requirement', targetId: reqB, relation: 'projectRequirement', note: '回归关联' }
  });
  assert.equal(linked.status, 201, JSON.stringify(linked.json));

  const duplicated = await api(`/api/entities/project/${single}/links`, {
    method: 'POST',
    body: { targetType: 'requirement', targetId: reqB, relation: 'projectRequirement' }
  });
  assert.equal(duplicated.status, 409);
  assert.equal(duplicated.json.code, 'LINK_EXISTS');

  const legacy = await querySql(`SELECT mergedRequirementIds FROM projects WHERE id = ${single}`);
  assert.ok(JSON.parse(legacy[0].mergedRequirementIds).map(Number).includes(reqB), '旧列需双写');

  const notAllowed = await api(`/api/entities/project/${single}/links`, {
    method: 'POST',
    body: { targetType: 'issue', targetId: 1, relation: 'projectIssue' }
  });
  assert.equal(notAllowed.status, 400);
  assert.equal(notAllowed.json.code, 'LINK_NOT_ALLOWED');

  // Issue 关联需求：项目已关联该需求，允许写入并生成链路事件
  const issueId = Number((await querySql("SELECT id FROM issues WHERE code = 'P2D-ISS-SINGLE'"))[0].id);
  const patched = await api(`/api/issues/${issueId}`, {
    method: 'PATCH',
    body: { requirementId: reqB }
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  assert.equal(patched.json.issue.links.requirement.id, reqB);
  const events = await querySql(
    `SELECT COUNT(*) AS count FROM activityEvents WHERE type = 'issue.linked' AND scopeId = '${issueId}'`
  );
  assert.ok(Number(events[0].count) >= 1, 'Issue 关联变更需写 activityEvents');

  const issueLinks = await api(`/api/entities/issue/${issueId}/links`);
  assert.equal(issueLinks.status, 200);
  const types = new Set(issueLinks.json.links.map((item) => item.type));
  assert.ok(types.has('project') && types.has('requirement'));

  const primaryBlocked = await api(
    `/api/entities/project/${single}/links/${encodeURIComponent(`projectRequirement:requirement:${reqC}`)}`,
    { method: 'DELETE' }
  );
  assert.equal(primaryBlocked.status, 409);
  assert.equal(primaryBlocked.json.code, 'PRIMARY_REQUIREMENT_REQUIRED');

  const unlinkMerged = await api(
    `/api/entities/project/${single}/links/${encodeURIComponent(`projectRequirement:requirement:${reqB}`)}`,
    { method: 'DELETE' }
  );
  assert.equal(unlinkMerged.status, 204);

  // 解除主需求（此时仅剩一条）后旧列同步清空
  const unlinkPrimary = await api(
    `/api/entities/project/${single}/links/${encodeURIComponent(`projectRequirement:requirement:${reqC}`)}`,
    { method: 'DELETE' }
  );
  assert.equal(unlinkPrimary.status, 204);
  const cleared = await querySql(`SELECT requirementId FROM projects WHERE id = ${single}`);
  assert.equal(cleared[0].requirementId, null);
  const remaining = await querySql(`SELECT COUNT(*) AS count FROM projectRequirements WHERE projectId = ${single}`);
  assert.equal(Number(remaining[0].count), 0);
});

/* ------------------------------------------------------------------ */
/* P2b/P2c 评审修复回归                                                */
/* ------------------------------------------------------------------ */

async function primaryDepartmentId() {
  const rows = await querySql("SELECT id FROM departments WHERE status = 'active' ORDER BY id LIMIT 1");
  return Number(rows[0].id);
}

function flattenMenuKeys(nodes = []) {
  return nodes.flatMap((node) => [node.key, ...flattenMenuKeys(node.children || [])]);
}

test('P2R-1：三条写路径事务回滚（审计失败不落业务数据）', async () => {
  const departmentId = await primaryDepartmentId();
  await execSql(
    `UPDATE departments SET managerId = (SELECT id FROM systemUsers WHERE username = 'admin') WHERE id = ${departmentId}`
  );
  const projectId = await insertP2aProject('P2R-TX', { status: 'in_progress', departmentId });
  const milestoneRows = await execSql(
    `INSERT INTO projectMilestones (projectId, name, status, source, createdAt, updatedAt)
     VALUES (${projectId}, 'P2R 事务里程碑', 'planned', 'manual', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const milestoneId = Number((await querySql(`SELECT id FROM projectMilestones WHERE projectId = ${projectId}`))[0].id);
  const drill = await api(`/api/board/departments/${departmentId}/projects/${projectId}`);
  assert.equal(drill.status, 200, JSON.stringify(drill.json));
  const snapshotVersion = drill.json.currentSnapshot.snapshotVersion;

  await execSql(
    "CREATE TRIGGER IF NOT EXISTS p2r_fail_audit BEFORE INSERT ON systemAuditLogs BEGIN SELECT RAISE(ABORT, 'audit down'); END;"
  );
  try {
    const statusRes = await api(`/api/projects/${projectId}/status-updates`, {
      method: 'POST',
      body: { state: 'on_track', summary: '事务回滚验证：审计写入失败时周状态不得落库' }
    });
    assert.ok(statusRes.status >= 500, `周状态写入应失败，实际 ${statusRes.status}`);
    const statusRows = await querySql(`SELECT COUNT(*) AS count FROM projectStatusUpdates WHERE projectId = ${projectId}`);
    assert.equal(Number(statusRows[0].count), 0, '审计失败时周状态必须整体回滚');

    const checkpointRes = await api(`/api/projects/${projectId}/milestones/${milestoneId}/checkpoints`, {
      method: 'POST',
      body: { note: '事务回滚验证' }
    });
    assert.ok(checkpointRes.status >= 500, `里程碑点检应失败，实际 ${checkpointRes.status}`);
    const checkpointRows = await querySql(
      `SELECT COUNT(*) AS count FROM milestoneCheckpoints WHERE milestoneId = ${milestoneId}`
    );
    assert.equal(Number(checkpointRows[0].count), 0, '审计失败时点检记录必须整体回滚');

    const checkinRes = await api('/api/management-checkins', {
      method: 'POST',
      body: { projectId, expectedSnapshot: snapshotVersion, conclusion: 'on_track' }
    });
    assert.ok(checkinRes.status >= 500, `双周点检应失败，实际 ${checkinRes.status}`);
    const checkinRows = await querySql(`SELECT COUNT(*) AS count FROM managementCheckins WHERE projectId = ${projectId}`);
    assert.equal(Number(checkinRows[0].count), 0, '审计失败时双周点检必须整体回滚');
  } finally {
    await execSql('DROP TRIGGER IF EXISTS p2r_fail_audit');
  }
});

test('P2R-2：列表项并入同一 ProjectSummary（逐字段 0 差异）', async () => {
  const list = await api('/api/projects?page=1&pageSize=5');
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const item = list.json.items[0];
  assert.ok(item?.summary, '列表项应带 summary');
  const detail = await api(`/api/projects/${item.id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(
    Object.keys(item.summary).sort(),
    Object.keys(detail.json.summary).sort(),
    '列表与详情 summary 字段集合必须一致'
  );
  assert.deepEqual(item.summary.progress, detail.json.summary.progress);
  assert.equal(item.summary.progress.confirmed, detail.json.summary.progress.confirmed);
  assert.equal(item.summary.health.score, detail.json.summary.health.score);
  assert.equal(item.summary.taskStats?.done, detail.json.summary.taskStats?.done);
});

test('P2R-3：CSV 导出走完整筛选结果，超限才 413', async () => {
  const departmentId = await primaryDepartmentId();
  const board = await api(`/api/board/departments/${departmentId}?includeSub=1`);
  assert.equal(board.status, 200, JSON.stringify(board.json));
  const expected = board.json.metrics.projects.total;
  const response = await fetch(`${BASE}/api/board/departments/${departmentId}/export?type=projects&includeSub=1`, {
    headers: { cookie: cookieHeader() }
  });
  assert.equal(response.status, 200);
  const lines = (await response.text()).trim().split('\n');
  assert.equal(lines.length, expected + 2, '导出行数应等于筛选后项目数（口径行 + 表头 + 数据行）');

  await execSql(
    "INSERT INTO appConfig (key, value, updatedAt) VALUES ('boardExportMaxRows', '1', '2026-12-01T00:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value = '1', updatedAt = '2026-12-01T00:00:00.000Z'"
  );
  try {
    const tooLarge = await fetch(`${BASE}/api/board/departments/${departmentId}/export?type=projects&includeSub=1`, {
      headers: { cookie: cookieHeader() }
    });
    assert.equal(tooLarge.status, 413);
    const payload = await tooLarge.json();
    assert.equal(payload.code, 'EXPORT_TOO_LARGE');
  } finally {
    await execSql("UPDATE appConfig SET value = '5000' WHERE key = 'boardExportMaxRows'");
  }
});

test('P2R-4：指标卡与泳道同口径，window 时间窗已实现', async () => {
  const departmentId = await primaryDepartmentId();
  const board = await api(`/api/board/departments/${departmentId}?includeSub=1&health=red`);
  assert.equal(board.status, 200, JSON.stringify(board.json));
  const laneCount = board.json.lanes.reduce((sum, lane) => sum + lane.items.length, 0);
  assert.equal(board.json.metrics.projects.total, laneCount, '指标总数应等于泳道条目数');
  assert.equal(board.json.metrics.risk.red, board.json.metrics.projects.total, '健康筛选下风险数应等于总数');
  assert.equal(board.json.metrics.basis, 'filtered');
  // 默认当前双周：回显 window 但不做时间过滤；显式 30 天时 applied=true
  assert.equal(board.json.metrics.window?.key, 'current');
  assert.equal(board.json.metrics.window?.applied, false);
  assert.equal(board.json.query.window, 'current');
  const windowed = await api(`/api/board/departments/${departmentId}?includeSub=1&window=30`);
  assert.equal(windowed.status, 200, JSON.stringify(windowed.json));
  assert.equal(windowed.json.metrics.window?.key, '30');
  assert.equal(windowed.json.metrics.window?.applied, true);
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(windowed.json.metrics.window?.from || ''));
  const invalid = await api(`/api/board/departments/${departmentId}?window=999`);
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.code, 'INVALID_WINDOW');
});

test('P2R-5：加权进度为 0 不再回落任务 progress', async () => {
  const projectId = await insertP2aProject('P2R-PROG', { status: 'in_progress' });
  await execSql(
    `INSERT INTO tasks (projectId, title, assignee, assignees, priority, estimateDays, bacHours, confirmedProgress, selfProgress, progress, status, createdAt, updatedAt)
     VALUES (${projectId}, 'P2R 有进度无工时任务', '林一', '["林一"]', 'P2', 2, 10, 0, 0, 50, 'todo', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const detail = await api(`/api/projects/${projectId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.json));
  assert.equal(detail.json.summary.progress.confirmed, 0, 'BAC 加权为 0 时确认进度必须是 0');
  assert.equal(detail.json.summary.progress.self, 0, '自报进度同样不得回落');
  const list = await api('/api/projects?page=1&pageSize=100&q=P2R-PROG');
  const item = list.json.items.find((row) => row.code === 'P2R-PROG');
  assert.ok(item);
  assert.equal(item.summary.progress.confirmed, 0, '列表与详情同口径');
});

test('P2R-6：锚点未开始时不可写未来周期', async () => {
  const departmentId = await primaryDepartmentId();
  await execSql("UPDATE appConfig SET value = '2027-01-04' WHERE key = 'managementCheckinAnchorDate'");
  try {
    const projectId = await insertP2aProject('P2R-FUTURE', { status: 'in_progress', departmentId });
    const drill = await api(`/api/board/departments/${departmentId}/projects/${projectId}`);
    assert.equal(drill.status, 200, JSON.stringify(drill.json));
    assert.equal(drill.json.checkins.status, 'not_started');
    const write = await api('/api/management-checkins', {
      method: 'POST',
      body: { projectId, expectedSnapshot: drill.json.currentSnapshot.snapshotVersion, conclusion: 'on_track' }
    });
    assert.equal(write.status, 409);
    assert.equal(write.json.code, 'CHECKIN_NOT_STARTED');
  } finally {
    await execSql("UPDATE appConfig SET value = '2026-11-02' WHERE key = 'managementCheckinAnchorDate'");
  }
});

test('P2R-7：expectedSnapshot 跟踪任务进度内容，而非 projects.version', async () => {
  const departmentId = await primaryDepartmentId();
  const projectId = await insertP2aProject('P2R-SNAP', { status: 'in_progress', departmentId });
  await execSql(
    `INSERT INTO tasks (projectId, title, assignee, assignees, priority, estimateDays, bacHours, confirmedProgress, selfProgress, progress, status, createdAt, updatedAt)
     VALUES (${projectId}, 'P2R 快照任务', '林一', '["林一"]', 'P2', 2, 10, 0, 0, 0, 'todo', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const taskId = Number(
    (await querySql(`SELECT id FROM tasks WHERE projectId = ${projectId} AND title = 'P2R 快照任务'`))[0].id
  );
  const before = await api(`/api/board/departments/${departmentId}/projects/${projectId}`);
  const oldSnapshot = before.json.currentSnapshot.snapshotVersion;

  await execSql(`UPDATE tasks SET confirmedProgress = 60 WHERE id = ${taskId}`);
  const stale = await api('/api/management-checkins', {
    method: 'POST',
    body: { projectId, expectedSnapshot: oldSnapshot, conclusion: 'on_track' }
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, 'CHECKIN_SNAPSHOT_STALE');

  const after = await api(`/api/board/departments/${departmentId}/projects/${projectId}`);
  assert.notEqual(after.json.currentSnapshot.snapshotVersion, oldSnapshot, '任务进度变化应产生新快照版本');
  const ok = await api('/api/management-checkins', {
    method: 'POST',
    body: { projectId, expectedSnapshot: after.json.currentSnapshot.snapshotVersion, conclusion: 'on_track' }
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
});

test('P2R-8：任务 PATCH 支持挂叶子任务到手工里程碑', async () => {
  const projectId = await insertP2aProject('P2R-MILE', { status: 'in_progress' });
  await execSql(
    `INSERT INTO projectMilestones (projectId, name, status, source, createdAt, updatedAt)
     VALUES (${projectId}, 'P2R 手工里程碑', 'planned', 'manual', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const milestoneId = Number((await querySql(`SELECT id FROM projectMilestones WHERE projectId = ${projectId}`))[0].id);
  const leaf = Number((await querySql(`SELECT id FROM tasks WHERE projectId = ${projectId}`))[0].id);
  const patched = await api(`/api/tasks/${leaf}`, { method: 'PATCH', body: { milestoneId } });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  const row = await querySql(`SELECT milestoneId FROM tasks WHERE id = ${leaf}`);
  assert.equal(Number(row[0].milestoneId), milestoneId);

  await execSql(
    `INSERT INTO tasks (projectId, parentId, title, assignee, assignees, priority, estimateDays, progress, status, createdAt, updatedAt)
     VALUES (${projectId}, NULL, 'P2R 父任务', '林一', '["林一"]', 'P2', 3, 0, 'todo', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const parentId = Number((await querySql(`SELECT id FROM tasks WHERE projectId = ${projectId} AND title = 'P2R 父任务'`))[0].id);
  await execSql(
    `INSERT INTO tasks (projectId, parentId, title, assignee, assignees, priority, estimateDays, progress, status, createdAt, updatedAt)
     VALUES (${projectId}, ${parentId}, 'P2R 子任务', '林一', '["林一"]', 'P2', 1, 0, 'todo', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const rejected = await api(`/api/tasks/${parentId}`, { method: 'PATCH', body: { milestoneId } });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.json.code, 'MILESTONE_TASK_NOT_LEAF');
});

test('P2R-9：同一 Idempotency-Key 终态重放返回同一审批实例', async () => {
  const requirementId = await insertRequirement('REQ-P2R-IDEM');
  const flows = await api('/api/system/approval-flows');
  assert.equal(flows.status, 200);
  const flow = flows.json.flows.find((row) => row.flowKey === 'requirementReview');
  const steps = flow?.steps || [];
  assert.ok(steps.length, '需求评审流应有节点定义');
  const payload = {
    flowKey: 'requirementReview',
    bizType: 'requirement',
    bizId: requirementId,
    nodes: steps.map((step) => ({ stepKey: step.stepKey, reviewers: ['评审甲'] }))
  };
  const created = await api('/api/approvals', {
    method: 'POST',
    body: payload,
    headers: { 'Idempotency-Key': 'p2r-idem-1' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const instanceId = created.json.instance.id;
  await execSql(`UPDATE approvalInstances SET status = 'rejected' WHERE id = ${instanceId}`);

  const replay = await api('/api/approvals', {
    method: 'POST',
    body: payload,
    headers: { 'Idempotency-Key': 'p2r-idem-1' }
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.json));
  assert.equal(replay.json.replayed, true);
  assert.equal(replay.json.instance.id, instanceId, '终态实例也必须原样返回，不得派生新实例');
  assert.equal(replay.json.instance.status, 'rejected');
});

test('P2R-10：下钻健康维度完整；PMS_P2_BOARD 关闭时菜单与接口一并隐藏', async () => {
  const departmentId = await primaryDepartmentId();
  await execSql(
    `INSERT INTO menus (key, parentKey, label, path, icon, groupKey, sortOrder, permissionKeys, permissionMode, visible, createdAt, updatedAt)
     VALUES ('project-board', NULL, '部门看板', '/board', NULL, 'main', 50, '[]', 'any', 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
     ON CONFLICT(key) DO UPDATE SET visible = 1`
  );
  const projectId = await insertP2aProject('P2R-DIM', { status: 'in_progress', departmentId });
  const drill = await api(`/api/board/departments/${departmentId}/projects/${projectId}`);
  assert.equal(drill.status, 200, JSON.stringify(drill.json));
  assert.ok(Array.isArray(drill.json.health.dimensions));
  assert.ok(drill.json.health.dimensions.length > 0, '下钻 health.dimensions 不应为空');

  await restartServer({ PMS_P2_BOARD: '0' });
  await loginAs('admin', adminPassword);
  const menus = await api('/api/menus');
  const keys = flattenMenuKeys(menus.json.menus);
  assert.equal(keys.includes('project-board'), false, '开关关闭时下发菜单同步隐藏');
  const disabled = await api(`/api/board/departments/${departmentId}`);
  assert.equal(disabled.status, 404);
  assert.equal(disabled.json.code, 'P2_BOARD_DISABLED');

  await restartServer();
  await loginAs('admin', adminPassword);
  const restored = await api('/api/menus');
  assert.equal(restored.status, 200);
  const restoredBoard = await api(`/api/board/departments/${departmentId}`);
  assert.equal(restoredBoard.status, 200, '开关恢复后看板接口回归');
});

/* ------------------------------------------------------------------ */
/* P2e 详情四页签收口与 P2 验收                                        */
/* ------------------------------------------------------------------ */

test('P2e-T1：四页签 URL 解析与旧 ?tab= 永久重定向保留筛选参数', () => {
  assert.equal(canonicalDetailQuery('?tab=documents'), '?tab=delivery&section=documents');
  assert.equal(canonicalDetailQuery('?tab=documents&section=review'), '?tab=delivery&section=review');
  assert.equal(canonicalDetailQuery('?tab=journey'), '?tab=activity');
  assert.equal(canonicalDetailQuery('?tab=daily'), '?tab=activity&view=daily');
  assert.equal(canonicalDetailQuery('?tab=changes'), '?tab=activity&types=change');
  assert.equal(canonicalDetailQuery('?tab=unknown'), '');
  assert.equal(canonicalDetailQuery('?tab=overview'), '');
  assert.equal(canonicalDetailQuery('?tab=delivery&section=documents'), '?tab=delivery&section=documents');
  assert.equal(canonicalDetailQuery('?tab=tasks&view=board'), '?tab=tasks&view=board');

  const daily = resolveDetailTab(new URLSearchParams('tab=daily&person=%E6%9E%97%E4%B8%80'));
  assert.equal(daily.tab, 'activity');
  assert.equal(daily.canonical?.get('view'), 'daily');
  assert.equal(daily.canonical?.get('person'), '林一', '重定向不得丢筛选参数');
  assert.equal(resolveDetailTab(new URLSearchParams('tab=tasks')).canonical, null);
});

test('P2e-T2：交付页签返回验收收件箱、文档与版本，单页签 ≤200KB', async () => {
  const list = await api('/api/projects?page=1&size=20');
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const project = list.json.items[0];
  assert.ok(project, '应存在项目');
  const owner = await adminDisplayName();
  await execSql(`
    INSERT INTO tasks (projectId, title, assignee, assignees, priority, estimateDays, status, createdAt, updatedAt)
    VALUES (${project.id}, 'P2e 交付验收任务', '${owner}', '["${owner}"]', 'P2', 1, 'todo', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z');
    INSERT INTO taskAcceptances (taskId, applicant, result, appliedAt, evidence)
    VALUES (last_insert_rowid(), '${owner}', 'pending', '2026-12-16T08:00:00.000Z', '[{"type":"link","url":"https://example.com/e"}]');
  `);

  const delivery = await api(`/api/projects/${project.id}/delivery`);
  assert.equal(delivery.status, 200, JSON.stringify(delivery.json));
  assert.ok(Array.isArray(delivery.json.documents));
  assert.ok(Array.isArray(delivery.json.versions));
  assert.ok(delivery.json.acceptance.pending.some((item) => item.taskTitle === 'P2e 交付验收任务'));
  assert.ok(delivery.json.acceptance.counts.pending >= 1);
  assert.equal(delivery.json.capabilities.uploadDocument !== undefined, true);
  const bytes = Buffer.byteLength(JSON.stringify(delivery.json));
  assert.ok(bytes < 200 * 1024, `交付页签响应 ${bytes} 字节应 ≤200KB`);

  const pending = delivery.json.acceptance.pending.find((item) => item.taskTitle === 'P2e 交付验收任务');
  const decided = await api(`/api/acceptances/${pending.id}/decision`, {
    method: 'POST',
    body: { result: 'approved' }
  });
  assert.equal(decided.status, 200, JSON.stringify(decided.json));
  const after = await api(`/api/projects/${project.id}/delivery`);
  assert.equal(
    after.json.acceptance.pending.some((item) => item.id === pending.id),
    false,
    '通过后应从待验收收件箱移出'
  );
});

test('P2e-T3：动态页签类型/人/时间筛选、日报二级视图与历史回填标记', async () => {
  const list = await api('/api/projects?page=1&size=20');
  const project = list.json.items[0];
  const owner = await adminDisplayName();
  const now = new Date().toISOString();
  await execSql(`
    INSERT INTO activityEvents (scopeType, scopeId, projectId, type, actor, actorType, payload, createdAt)
    VALUES
      ('project', '${project.id}', ${project.id}, 'milestone.created', '${owner}', 'user', '{"milestoneId":9,"name":"P2e 里程碑"}', '${now}'),
      ('project', '${project.id}', ${project.id}, 'management_checkin.created', '周扬', 'user', '{"periodStart":"2026-12-14","conclusion":"on_track"}', '${now}'),
      ('project', '${project.id}', ${project.id}, 'project.transition', '${owner}', 'user', '{"from":"planning","to":"in_progress","action":"start"}', '${now}'),
      ('project', '${project.id}', ${project.id}, 'milestone.updated', '${owner}', 'user', '{"milestoneId":9,"backfilled":true}', '2026-01-02T00:00:00.000Z');
    INSERT INTO dailyReports (reportDate, author, status, summary, completed, blockers, nextPlan, submittedAt, createdAt, updatedAt, totalHours)
    VALUES ('2026-12-15', '${owner}', 'submitted', '个人小结', '', '', '', '2026-12-15T09:00:00.000Z', '2026-12-15T09:00:00.000Z', '2026-12-15T09:00:00.000Z', 2);
    INSERT INTO dailyReportProjects (reportId, projectId, summary, plan)
    VALUES (last_insert_rowid(), ${project.id}, 'P2e 项目当日小结', 'P2e 次日计划');
    INSERT INTO dailyReportItems (reportId, projectId, taskId, note, createdAt, hours, remainingAfter, progressBefore, progressAfter, entryStatus)
    VALUES ((SELECT id FROM dailyReports WHERE reportDate = '2026-12-15' AND author = '${owner}' ORDER BY id DESC LIMIT 1), ${project.id}, NULL, '完成联调', '2026-12-15T09:00:00.000Z', 2, 3, 40, 60, 'in_progress');
  `);

  const milestone = await api(`/api/projects/${project.id}/activity?types=milestone&size=20`);
  assert.equal(milestone.status, 200, JSON.stringify(milestone.json));
  assert.ok(milestone.json.items.length >= 1);
  assert.ok(milestone.json.items.every((item) => item.group === 'milestone'));
  assert.ok(milestone.json.items.some((item) => item.backfilled), '回填事件应带标记');

  const byPerson = await api(`/api/projects/${project.id}/activity?person=${encodeURIComponent('周扬')}&size=20`);
  assert.ok(byPerson.json.items.length >= 1);
  assert.ok(byPerson.json.items.every((item) => item.actor === '周扬'));
  assert.ok(byPerson.json.items.some((item) => item.group === 'checkin'));

  const recent = await api(`/api/projects/${project.id}/activity?range=7&size=20`);
  assert.ok(recent.json.items.every((item) => item.at >= new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)));
  assert.equal(recent.json.items.some((item) => item.at.startsWith('2026-01-02')), false, '时间窗应过滤旧事件');

  const daily = await api(`/api/projects/${project.id}/activity?view=daily&days=14`);
  assert.equal(daily.status, 200, JSON.stringify(daily.json));
  const day = daily.json.days.find((item) => item.date === '2026-12-15');
  assert.ok(day, '日报视图应按日期分组');
  assert.equal(day.entries[0].summary, 'P2e 项目当日小结');
  assert.equal(day.entries[0].items[0].taskTitle, null);
  assert.equal(day.entries[0].items[0].progressAfter, 60);

  const bytes = Buffer.byteLength(JSON.stringify(daily.json));
  assert.ok(bytes < 200 * 1024, `动态页签响应 ${bytes} 字节应 ≤200KB`);

  // 「只看本链路」：任务类事件应被过滤，链路类（项目/变更/审批）保留
  await execSql(`
    INSERT INTO activityEvents (scopeType, scopeId, projectId, type, actor, actorType, payload, createdAt)
    VALUES ('project', '${project.id}', ${project.id}, 'task.updated', '系统', 'system', '{"taskId":1}', '${new Date().toISOString()}')
  `);
  const linked = await api(`/api/projects/${project.id}/activity?linked=1&size=20`);
  assert.equal(linked.status, 200, JSON.stringify(linked.json));
  assert.equal(linked.json.filters.linked, true);
  const linkedGroups = new Set(['requirement', 'project', 'change', 'approval', 'issue', 'acceptance', 'version']);
  assert.ok(linked.json.items.length >= 1, '链路筛选应保留主链路事件');
  assert.ok(linked.json.items.every((item) => linkedGroups.has(item.group)), '只看本链路不得包含任务/里程碑事件');
  const plain = await api(`/api/projects/${project.id}/activity?size=20`);
  assert.ok(plain.json.items.some((item) => item.group === 'task'), '未筛选时应包含任务事件');
});

test('P2e-T4：列表/看板/详情/概览/下钻 ProjectSummary 指定字段 0 差异', async () => {
  // 契约 §7.4：20 个项目逐字段比对
  const count = Number((await querySql('SELECT COUNT(*) AS count FROM projects'))[0].count);
  for (let index = count; index < 20; index += 1) {
    await insertP2aProject(`P2E-CMP-${index}`, { status: 'in_progress' });
  }
  const list = await api('/api/projects?page=1&size=50');
  assert.equal(list.status, 200, JSON.stringify(list.json));
  const board = await api('/api/projects/board?limit=50');
  assert.equal(board.status, 200, JSON.stringify(board.json));
  const boardById = new Map(
    board.json.groups.flatMap((group) => group.items.map((item) => [Number(item.id), item.summary]))
  );
  const FIELDS = [
    'status',
    'subState',
    'progressConfirmed',
    'progressSelf',
    'healthLevel',
    'tasksDone',
    'tasksTotal',
    'milestonesAchieved',
    'issuesOpen',
    'checkinStatus',
    'nextActionKey'
  ];
  const pick = (summary) => ({
    status: summary.status,
    subState: summary.subState,
    progressConfirmed: summary.progress?.confirmed,
    progressSelf: summary.progress?.self,
    healthLevel: summary.health?.level,
    tasksDone: summary.taskStats?.done,
    tasksTotal: summary.taskStats?.total,
    milestonesAchieved: summary.milestoneStats?.achieved,
    issuesOpen: summary.issueStats?.open,
    checkinStatus: summary.checkin?.status,
    nextActionKey: summary.nextActions?.[0]?.key ?? null
  });
  const items = list.json.items.slice(0, 20);
  assert.ok(items.length >= 20, `样本应覆盖 20 个项目，实际 ${items.length}`);
  for (const item of items) {
    const detail = await api(`/api/projects/${item.id}`);
    assert.equal(detail.status, 200, JSON.stringify(detail.json));
    const overview = await api(`/api/projects/${item.id}/overview`);
    assert.equal(overview.status, 200, JSON.stringify(overview.json));
    const expected = pick(item.summary);
    assert.deepEqual(pick(detail.json.summary), expected, `${item.code} 详情与列表 summary 不一致`);
    assert.deepEqual(pick(overview.json.summary), expected, `${item.code} 概览与列表 summary 不一致`);
    const boardSummary = boardById.get(Number(item.id));
    if (boardSummary) {
      assert.deepEqual(pick(boardSummary), expected, `${item.code} 看板与列表 summary 不一致`);
    }
    const departmentId = item.departmentId;
    if (departmentId) {
      const drill = await api(`/api/board/departments/${departmentId}/projects/${item.id}`);
      assert.equal(drill.status, 200, JSON.stringify(drill.json));
      assert.deepEqual(pick(drill.json.project.summary), expected, `${item.code} 下钻与列表 summary 不一致`);
    }
    for (const field of FIELDS) {
      assert.notEqual(expected[field], undefined, `${item.code} 缺少字段 ${field}`);
    }
  }
});

test('P2e-T5：ProjectSummary 真实聚合 SQL ≤10 且不随项目数增长', async (t) => {
  await restartServer({ PMS_P2_SQL_TRACE: '1' });
  await loginAs('admin', adminPassword);
  const codes = Array.from({ length: 20 }, (_, index) => `P2E-SQL-20-${index + 1}`);
  try {
    for (const code of codes) {
      const rows = await querySql(`SELECT id FROM projects WHERE code = '${code}'`);
      if (!rows.length) await insertP2aProject(code, { status: 'in_progress' });
    }
    const first = await api('/api/projects?page=1&size=100');
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.ok(first.json.items.length >= 20, `列表应至少 20 个项目，实际 ${first.json.items.length}`);
    const baseline = first.json.meta?.summarySqlCount;
    assert.ok(Number.isInteger(baseline), '应回传 summarySqlCount');
    assert.ok(baseline >= 1, 'summarySqlCount 应为真实语句数');
    assert.ok(baseline <= 10, `真实聚合 SQL 应为 ${baseline} 条，上限 10`);
    const requestSql = first.json.meta?.requestSqlCount;
    assert.ok(Number.isInteger(requestSql) && requestSql >= baseline, '应回传真实 requestSqlCount');
    t.diagnostic(`20 个项目：summarySqlCount=${baseline}，requestSqlCount=${requestSql}`);
    // appConfig 每请求只读一次：总量不应因配置键数量膨胀（历史问题为 2752 条）
    assert.ok(requestSql < 200, `整请求 SQL 应为 ${requestSql} 条，不应再出现 appConfig 逐键查询`);

    await insertP2aProject('P2E-SQL-EXTRA-1', { status: 'in_progress' });
    await insertP2aProject('P2E-SQL-EXTRA-2', { status: 'in_progress' });
    const second = await api('/api/projects?page=1&size=100');
    assert.equal(
      second.json.meta?.summarySqlCount,
      baseline,
      '增加项目后聚合 SQL 数不得增长（禁止逐项目 N+1）'
    );
    assert.ok(
      second.json.meta?.requestSqlCount <= requestSql + 2,
      `增加项目后整请求 SQL 不应随项目数增长：${requestSql} → ${second.json.meta?.requestSqlCount}`
    );
    const board = await api('/api/projects/board?limit=50');
    t.diagnostic(`看板：summarySqlCount=${board.json.meta?.summarySqlCount}，requestSqlCount=${board.json.meta?.requestSqlCount}`);
    assert.ok(
      board.json.meta?.summarySqlCount <= 10,
      `看板聚合 SQL 应为 ${board.json.meta?.summarySqlCount} 条`
    );
  } finally {
    await execSql(
      `DELETE FROM tasks WHERE projectId IN (SELECT id FROM projects WHERE code LIKE 'P2E-SQL-%');
       DELETE FROM projects WHERE code LIKE 'P2E-SQL-%';`
    );
    await restartServer();
    await loginAs('admin', adminPassword);
  }
});

test('P2e-T7：任务/验收事件落库，重复决策 409 带错误码', async () => {
  const owner = await adminDisplayName();
  const departmentId = await primaryDepartmentId();
  const projectId = await insertP2aProject('P2E-EVENTS', {
    status: 'planning',
    owner,
    departmentId
  });
  const created = await api(`/api/projects/${projectId}/tasks`, {
    method: 'POST',
    body: { title: 'P2e 动态事件任务', assignee: owner, priority: 'P2', estimateDays: 1 }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const taskId = created.json.task.id;
  const afterCreate = await api(`/api/projects/${projectId}/activity?types=task&size=20`);
  const direct = await querySql(
    `SELECT type FROM activityEvents WHERE type = 'task.created' AND projectId = ${projectId}`
  );
  assert.ok(direct.length, 'task.created 事件应落库');
  assert.ok(
    afterCreate.json.items.some((item) => item.type === 'task.created' && Number(item.target?.id) === Number(taskId)),
    '动态流应返回新建任务事件'
  );

  const applied = await api(`/api/tasks/${taskId}/apply-complete`, {
    method: 'POST',
    body: { evidence: [{ type: 'link', url: 'https://example.com/p2e-acceptance' }] }
  });
  assert.equal(applied.status, 201, JSON.stringify(applied.json));
  const acceptanceId = applied.json.acceptance.id;
  const decided = await api(`/api/acceptances/${acceptanceId}/decision`, {
    method: 'POST',
    body: { result: 'approved', reason: 'P2e 验收' }
  });
  assert.equal(decided.status, 200, JSON.stringify(decided.json));
  const again = await api(`/api/acceptances/${acceptanceId}/decision`, {
    method: 'POST',
    body: { result: 'approved', reason: 'P2e 重复决策' }
  });
  assert.equal(again.status, 409, JSON.stringify(again.json));
  assert.equal(again.json.code, 'ACCEPTANCE_ALREADY_DECIDED');
  const events = await api(`/api/projects/${projectId}/activity?types=acceptance&size=20`);
  const types = events.json.items.map((item) => item.type);
  assert.ok(types.includes('acceptance.applied'), '提交完成申请必须写事件');
  assert.ok(types.includes('acceptance.approved'), '验收通过必须写事件');
});

test('P2e-T8：存量任务进度回填与点检 CSV 全量导出', async () => {
  const departmentId = await primaryDepartmentId();
  const projectId = await insertP2aProject('P2E-BACKFILL', { status: 'in_progress', departmentId });
  // 模拟存量任务：只有 progress，没有 AC/剩余工时（旧口径会算成 0）
  await execSql(
    `UPDATE tasks SET progress = 40, acHours = 0, remainingHours = 0, bacHours = 10, measureMethod = 'remaining', acceptanceStatus = ''
     WHERE projectId = ${projectId}`
  );
  await restartServer();
  const detail = await api(`/api/projects/${projectId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.json));
  assert.equal(detail.json.summary.progress.confirmed, 40, '存量任务进度回填后不得归零');
  assert.equal(detail.json.summary.progress.self, 40);

  // 点检 CSV：完整筛选结果，不做 100 行截断
  const board = await api(`/api/board/departments/${departmentId}?includeSub=1`);
  assert.equal(board.status, 200, JSON.stringify(board.json));
  const periodStart = board.json.period.start;
  const periodEnd = board.json.period.end;
  const now = new Date().toISOString();
  const rows = Array.from({ length: 120 }, (_, index) =>
    `(${projectId}, ${departmentId}, '${periodStart}', '${periodEnd}', ${index + 1}, 'on_track', '', '', '', '', '{}', '{}', '{}', '{}', '导出测试', 1, '${now}', '${now}')`
  ).join(',');
  await execSql(
    `INSERT INTO managementCheckins
       (projectId, departmentId, periodStart, periodEnd, revision, conclusion, risks, actions, nextSteps, note,
        progressSnapshot, healthSnapshot, milestoneSnapshot, issueSnapshot, checkinBy, checkinById, createdAt, updatedAt)
     VALUES ${rows}`
  );
  const response = await fetch(
    `${BASE}/api/board/departments/${departmentId}/export?type=checkins&periodStart=${periodStart}`,
    { headers: { cookie: cookieHeader() } }
  );
  assert.equal(response.status, 200);
  const csv = await response.text();
  const lines = csv.trim().split(/\r?\n/);
  assert.ok(lines.length > 101, `CSV 不得再按 100 行截断，实际 ${lines.length - 1} 行`);
  assert.ok(lines.length >= 121, `CSV 应包含本批 120 行数据，实际 ${lines.length - 1} 行`);
});

test('P2e-T9：部门负责人日报视图与 canViewAllDaily 口径一致', async () => {
  const departmentId = await primaryDepartmentId();
  const adminRow = await querySql("SELECT id FROM systemUsers WHERE username = 'admin'");
  const manager = await createUser('P2E部门负责人', 'teamManager');
  const member = await createUser('P2E部门成员', 'developer');
  await execSql(
    `UPDATE systemUsers SET departmentId = ${departmentId} WHERE id IN (${manager.id}, ${member.id})`
  );
  await execSql(`UPDATE departments SET managerId = ${manager.id} WHERE id = ${departmentId}`);
  const projectId = await insertP2aProject('P2E-DEPT-DAILY', { status: 'in_progress', departmentId });
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  await execSql(
    `INSERT INTO dailyReports (reportDate, author, status, summary, completed, blockers, nextPlan, submittedAt, createdAt, updatedAt, totalHours)
     VALUES ('${today}', 'P2E部门成员', 'submitted', '部门成员日报', '', '', '', '${now}', '${now}', '${now}', 1)`
  );
  const reportId = Number(
    (await querySql("SELECT id FROM dailyReports WHERE author = 'P2E部门成员' ORDER BY id DESC LIMIT 1"))[0].id
  );
  await execSql(
    `INSERT INTO dailyReportProjects (reportId, projectId, summary, plan)
     VALUES (${reportId}, ${projectId}, '成员项目小结', '')`
  );
  try {
    await withUser(manager, async () => {
      const list = await api('/api/daily-reports');
      assert.equal(list.status, 200, JSON.stringify(list.json));
      assert.equal(list.json.canViewAll, true, '部门负责人应看到本部门成员日报');
      assert.ok(list.json.reports.some((report) => report.author === 'P2E部门成员'));
      const project = await api(`/api/projects/${projectId}/daily-reports?date=${today}`);
      assert.equal(project.status, 200, JSON.stringify(project.json));
      assert.equal(project.json.canReadAll, true, '项目日报与日报列表口径必须一致');
      assert.ok(project.json.reports.some((report) => report.author === 'P2E部门成员'));
    });
  } finally {
    await execSql(`UPDATE departments SET managerId = ${adminRow[0].id} WHERE id = ${departmentId}`);
  }
});

test('AE-27：删除在用审批节点返回 409 APPROVAL_STEP_IN_USE', async () => {
  await cancelRunningApprovals('requirementReview');
  const reviewer = await createUser('AE27评审员', 'admin');
  const reviewerName = 'AE27评审员';
  try {
    const flow = await saveFlow('requirementReview', [
      {
        stepKey: 'ae27a',
        label: 'AE27 在用节点',
        candidateSource: 'specified',
        defaultReviewers: [reviewerName],
        requiredPermission: ''
      },
      {
        stepKey: 'ae27b',
        label: 'AE27 保留节点',
        candidateSource: 'specified',
        defaultReviewers: [reviewerName],
        requiredPermission: ''
      }
    ]);
    assert.deepEqual(flow.steps.map((step) => step.stepKey), ['ae27a', 'ae27b']);

    const requirementId = await insertRequirement('REQ-AE27');
    const started = await api('/api/approvals', {
      method: 'POST',
      body: {
        flowKey: 'requirementReview',
        bizType: 'requirement',
        bizId: requirementId,
        nodes: [
          { stepKey: 'ae27a', reviewers: [reviewerName] },
          { stepKey: 'ae27b', reviewers: [reviewerName] }
        ]
      },
      headers: { 'Idempotency-Key': 'ae27-in-use' }
    });
    assert.equal(started.status, 201, JSON.stringify(started.json));

    // 删除还有 pending 节点的 ae27a：状态冲突，必须是 409 + 错误码
    const removed = await api('/api/system/approval-flows/requirementReview', {
      method: 'PUT',
      body: {
        steps: [
          {
            stepKey: 'ae27b',
            label: 'AE27 保留节点',
            candidateSource: 'specified',
            defaultReviewers: [reviewerName],
            requiredPermission: ''
          }
        ]
      }
    });
    assert.equal(removed.status, 409, JSON.stringify(removed.json));
    assert.equal(removed.json.code, 'APPROVAL_STEP_IN_USE');
  } finally {
    await cancelRunningApprovals('requirementReview');
    await api('/api/system/approval-flows/requirementReview/reset', { method: 'POST', body: {} });
  }
});

test('P2e-T6：?full=1 兼容与四页签接口单次响应 ≤200KB', async () => {
  const list = await api('/api/projects?page=1&size=10');
  const project = list.json.items[0];
  const slim = await api(`/api/projects/${project.id}`);
  assert.equal(slim.status, 200);
  assert.equal(slim.json.project.tasks, undefined);
  // 任务树走独立页签接口，默认详情不再背全量任务
  const taskTab = await api(`/api/projects/${project.id}/tasks`);
  assert.equal(taskTab.status, 200, JSON.stringify(taskTab.json));
  assert.ok(Array.isArray(taskTab.json.items), '任务页签应返回任务树');
  const full = await api(`/api/projects/${project.id}?full=1`);
  assert.equal(full.status, 200);
  assert.ok(Array.isArray(full.json.project.tasks), '?full=1 仍保留旧结构');
  for (const path of ['overview', 'delivery', 'activity']) {
    const response = await api(`/api/projects/${project.id}/${path}`);
    assert.equal(response.status, 200, `${path} 应返回 200`);
    const bytes = Buffer.byteLength(JSON.stringify(response.json));
    assert.ok(bytes < 200 * 1024, `${path} 响应 ${bytes} 字节应 ≤200KB`);
  }
});

