import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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

async function loginAdmin() {
  const adminFile = path.join(DATA_DIR, 'initial-credentials-admin.txt');
  const matched = fs.readFileSync(adminFile, 'utf8').match(/初始密码[：:]\s*(\S+)/);
  assert.ok(matched, '未能解析管理员初始密码');
  let password = matched[1];
  session = { cookies: new Map(), csrf: '' };
  let response = await request('/api/auth/login', {
    method: 'POST',
    body: { username: 'admin', password },
    target: session
  });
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
  assert.match(gate, /upgradeRequireProject', '1'/, '无项目归属默认必须拦截');
  assert.match(read('server/p5-migration.js'), /upgradeRequireProject: '1'/);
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
});
