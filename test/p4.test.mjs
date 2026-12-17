import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDays, toDateStr } from '../server/date.js';
import { p4Flag } from '../server/p4-flags.js';
import {
  computeImportance,
  computeUrgency,
  quadrantOf,
  scoreOf,
  applyScoring,
  compareWorkItems
} from '../server/workbench-scoring.js';

/**
 * P4a 工作台后端聚合（契约 pms-p4-contract §12）：
 * - 评分/象限：来源基础分、加成、封顶、59/60 边界、权重与排序；
 * - 九个适配器：来源计数、无重复、taskAcceptance 只由验收适配器出、预警合并；
 * - 计数不变量：total = q1+q2+q3+q4 = Σ bySource；
 * - 操作：稍后/完成/恢复/象限覆盖/批量；完成矩阵按来源区分；
 * - 开关与回滚：PMS_P4_* 404/403、workItemStates 保留、rollback-p4 导出。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_P4_TEST_PORT || 3403);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p4-'));
const TODAY = toDateStr(new Date());
const NOW = new Date();
const ISO = NOW.toISOString();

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

async function request(pathname, { method = 'GET', body, csrf = true, headers: extra = {}, session = null } = {}) {
  const headers = { ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const jar = session ? session.cookies : cookies;
  if (jar.size) headers.cookie = cookieHeader(session);
  const token = session ? session.csrf : csrfToken;
  if (csrf && !['GET', 'HEAD'].includes(method) && token) headers['x-pms-csrf'] = token;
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
  return { status: response.status, json, headers: response.headers };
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
    const response = await request('/api/auth/login', {
      method: 'POST',
      csrf: false,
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

const passwordCache = new Map();

async function loginAs(username, password) {
  const cached = passwordCache.get(username);
  const session = await loginSession(username, password || cached);
  passwordCache.set(username, session.password);
  cookies.clear();
  for (const [name, value] of session.session.cookies) cookies.set(name, value);
  csrfToken = session.session.csrf;
  return { username, password: session.password };
}

async function withUser(name, run) {
  const credential = credentialOf(name);
  assert.ok(credential, `缺少账号 ${name} 的凭据`);
  const snapshot = { cookies: new Map(cookies), csrf: csrfToken };
  try {
    await loginAs(credential.username, passwordCache.get(credential.username) || credential.password);
    return await run(credential);
  } finally {
    cookies.clear();
    for (const [name, value] of snapshot.cookies) cookies.set(name, value);
    csrfToken = snapshot.csrf;
  }
}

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

function credentialOf(name) {
  const fresh = seededCredentials().get(name);
  const cached = passwordCache.get(name);
  if (fresh) return { username: fresh.username, password: fresh.password };
  return cached ? { username: name, password: cached.password } : null;
}

async function querySql(sql) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  const file = path.join(DATA_DIR, 'pms.db');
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
  const file = path.join(DATA_DIR, 'pms.db');
  if (DatabaseSync) {
    const conn = new DatabaseSync(file);
    try {
      conn.exec('PRAGMA busy_timeout = 5000;');
      conn.exec(sql);
    } finally {
      conn.close();
    }
    return;
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(file);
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
      PMS_P3_SCHEDULER: '0',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume();
  child.stderr.resume();
}

async function restartServer(extraEnv = {}) {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  spawnServer(extraEnv);
  await waitForHealth();
}

/* --------------------------- 单元：评分与象限 --------------------------- */

test('P4-U1：来源重要度基础分、加成与封顶', () => {
  assert.equal(computeImportance({ source: 'approval' }), 75);
  assert.equal(computeImportance({ source: 'acceptance' }), 75);
  assert.equal(computeImportance({ source: 'weekly' }), 65);
  assert.equal(computeImportance({ source: 'dept_checkin' }), 65);
  assert.equal(computeImportance({ source: 'daily' }), 40);
  assert.equal(
    computeImportance({ source: 'issue', priority: 'P0', issueType: 'blocker', projectHealth: 'red' }),
    100
  );
  assert.equal(
    computeImportance({ source: 'task', priority: 'high', blocked: true, projectHealth: 'yellow' }),
    86
  );
  assert.equal(computeImportance({ source: 'alert', alertLevel: 'red' }), 65);
  assert.equal(computeImportance({ source: 'alert', alertLevel: 'yellow' }), 55);
});

test('P4-U2：紧急度截止信号与修正封顶', () => {
  assert.equal(computeUrgency({ source: 'issue', dueAt: TODAY }, { today: TODAY }), 60);
  assert.equal(
    computeUrgency({ source: 'issue', dueAt: toDateStr(addDays(TODAY, -1)) }, { today: TODAY }),
    70
  );
  assert.equal(
    computeUrgency({ source: 'issue', dueAt: toDateStr(addDays(TODAY, -3)) }, { today: TODAY }),
    86
  );
  assert.equal(
    computeUrgency({ source: 'task', dueAt: toDateStr(addDays(TODAY, 5)) }, { today: TODAY }),
    35
  );
  assert.equal(
    computeUrgency({ source: 'task', dueAt: toDateStr(addDays(TODAY, 20)) }, { today: TODAY }),
    10
  );
  // 周报确认：今天 09:00 截止，08:00 查看时 60 + 25
  const early = new Date(`${TODAY}T00:00:00+08:00`);
  assert.equal(
    computeUrgency(
      {
        source: 'weekly',
        confirmDeadlineAt: `${TODAY}T09:00:00+08:00`,
        dueAt: TODAY
      },
      { today: TODAY, now: new Date(early.getTime() + 8 * 3600000) }
    ),
    85
  );
  // 预警红色：基础 0 + 20
  assert.equal(computeUrgency({ source: 'alert', alertLevel: 'red' }, { today: TODAY }), 20);
  // 封顶 100
  assert.equal(
    computeUrgency(
      { source: 'approval', dueAt: toDateStr(addDays(TODAY, -10)), waitingDays: 30 },
      { today: TODAY }
    ),
    100
  );
});

test('P4-U3：59/60 边界、权重与排序', () => {
  assert.equal(quadrantOf(59, 59), 'q4_later');
  assert.equal(quadrantOf(59, 60), 'q3_quick');
  assert.equal(quadrantOf(60, 59), 'q2_schedule');
  assert.equal(quadrantOf(60, 60), 'q1_do');
  assert.equal(scoreOf(60, 60), 60);
  assert.equal(scoreOf(100, 50), 80);

  const manual = applyScoring(
    { source: 'task', priority: 'high', dueAt: TODAY, quadrantOverride: 'q4_later', rankOverride: 10 },
    { today: TODAY }
  );
  assert.equal(manual.quadrant, 'q4_later');
  assert.equal(manual.quadrantSource, 'manual');
  assert.equal(manual.rank, 10);

  const items = [
    { key: 'a', quadrant: 'q1_do', score: 70, dueAt: TODAY, waitingDays: 0, createdAt: '2026-01-01' },
    { key: 'b', quadrant: 'q1_do', score: 90, dueAt: TODAY, waitingDays: 0, createdAt: '2026-01-02' },
    {
      key: 'c',
      quadrant: 'q1_do',
      score: 10,
      dueAt: '2026-12-30',
      waitingDays: 0,
      createdAt: '2026-01-03',
      rank: 1
    }
  ];
  const sorted = [...items].sort(compareWorkItems).map((item) => item.key);
  assert.deepEqual(sorted, ['c', 'b', 'a']);
});

test('P4-U4：P4 开关环境变量优先于默认值', () => {
  delete process.env.PMS_P4_WORKBENCH;
  assert.equal(p4Flag('workbench'), true);
  process.env.PMS_P4_WORKBENCH = '0';
  assert.equal(p4Flag('workbench'), false);
  delete process.env.PMS_P4_WORKBENCH;
  assert.equal(p4Flag('manager_view'), false);
  assert.equal(p4Flag('state'), true);
});

/* --------------------------- 集成准备 --------------------------- */

let account = '';
let ownerAccount = null;
let managerAccount = null;
let guestAccount = null;
let departmentId = 0;
let projectA = 0;
let projectB = 0;
const ids = {};

async function insertFixtures() {
  const ownerId = Number((await querySql("SELECT id FROM systemUsers WHERE name = '陈晨'"))[0].id);
  const managerRow = (await querySql("SELECT departmentId FROM systemUsers WHERE name = '罗川'"))[0];
  departmentId = Number(managerRow.departmentId);
  await execSql(
    `UPDATE systemUsers SET departmentId = ${departmentId} WHERE name IN ('陈晨', '顾行')`
  );

  await execSql(`
    INSERT INTO projects (code, name, description, goal, owner, status, priority, startDate, endDate, createdAt, updatedAt, departmentId)
    VALUES ('P4T-A', 'P4 工作台项目 A', '', '', '陈晨', 'in_progress', 'P1', '${TODAY}', '${toDateStr(addDays(TODAY, 30))}', '${ISO}', '${ISO}', ${departmentId});
    INSERT INTO projects (code, name, description, goal, owner, status, priority, startDate, endDate, createdAt, updatedAt, departmentId)
    VALUES ('P4T-B', 'P4 工作台项目 B', '', '', '陈晨', 'in_progress', 'P2', '${TODAY}', '${toDateStr(addDays(TODAY, 30))}', '${ISO}', '${ISO}', ${departmentId});
  `);
  projectA = Number((await querySql("SELECT id FROM projects WHERE code = 'P4T-A'"))[0].id);
  projectB = Number((await querySql("SELECT id FROM projects WHERE code = 'P4T-B'"))[0].id);

  // 我的任务 2 条（叶子、进行中、无验收）
  await execSql(`
    INSERT INTO tasks (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate, progress, status, blocked, createdAt, updatedAt)
    VALUES (${projectA}, NULL, 'P4 任务一', '', '陈晨', '["陈晨"]', 'high', 2, '${TODAY}', '${TODAY}', 40, 'in_progress', 0, '${ISO}', '${ISO}');
    INSERT INTO tasks (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate, progress, status, blocked, createdAt, updatedAt)
    VALUES (${projectA}, NULL, 'P4 任务二', '', '陈晨', '["陈晨"]', 'medium', 2, '${TODAY}', '${toDateStr(addDays(TODAY, -2))}', 20, 'in_progress', 0, '${ISO}', '${ISO}');
  `);
  ids.task1 = Number((await querySql("SELECT id FROM tasks WHERE title = 'P4 任务一'"))[0].id);
  ids.task2 = Number((await querySql("SELECT id FROM tasks WHERE title = 'P4 任务二'"))[0].id);

  // 待我验收 2 条：任务仍进行中但已有 pending 验收，任务适配器应排除
  await execSql(`
    INSERT INTO tasks (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate, progress, status, blocked, createdAt, updatedAt)
    VALUES (${projectA}, NULL, 'P4 验收任务一', '', '陈晨', '["陈晨"]', 'P2', 2, '${TODAY}', '${TODAY}', 90, 'in_progress', 0, '${ISO}', '${ISO}');
    INSERT INTO tasks (projectId, parentId, title, description, assignee, assignees, priority, estimateDays, startDate, dueDate, progress, status, blocked, createdAt, updatedAt)
    VALUES (${projectA}, NULL, 'P4 验收任务二', '', '陈晨', '["陈晨"]', 'P2', 2, '${TODAY}', '${TODAY}', 90, 'in_progress', 0, '${ISO}', '${ISO}');
  `);
  const acceptanceTasks = await querySql(
    "SELECT id, title FROM tasks WHERE title IN ('P4 验收任务一', 'P4 验收任务二') ORDER BY id"
  );
  await execSql(`
    INSERT INTO taskAcceptances (taskId, applicant, result, reviewer, appliedAt, evidence)
    VALUES (${acceptanceTasks[0].id}, '陈晨', 'pending', '陈晨', '${ISO}', '[]');
    INSERT INTO taskAcceptances (taskId, applicant, result, reviewer, appliedAt, evidence)
    VALUES (${acceptanceTasks[1].id}, '陈晨', 'pending', '陈晨', '${ISO}', '[]');
  `);
  const acceptances = await querySql(
    `SELECT id FROM taskAcceptances WHERE taskId IN (${acceptanceTasks[0].id}, ${acceptanceTasks[1].id}) ORDER BY id`
  );
  ids.acceptance1 = Number(acceptances[0].id);
  ids.acceptance2 = Number(acceptances[1].id);
  ids.acceptanceTask1 = Number(acceptanceTasks[0].id);

  // 指派给我的 Issue 2 条；第一条 P0 阻塞、今天到期，用于 Q1 与预警合并
  await execSql(`
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, dueDate, createdAt, updatedAt)
    VALUES ('P4T-I1', ${projectA}, 'P4 问题一', '', 'blocker', 'P0', 'open', '陈晨', '顾行', '${TODAY}', '${ISO}', '${ISO}');
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, dueDate, createdAt, updatedAt)
    VALUES ('P4T-I2', ${projectB}, 'P4 问题二', '', 'bug', 'P1', 'in_progress', '陈晨', '顾行', '${toDateStr(addDays(TODAY, -2))}', '${ISO}', '${ISO}');
  `);
  ids.issue1 = Number((await querySql("SELECT id FROM issues WHERE code = 'P4T-I1'"))[0].id);
  ids.issue2 = Number((await querySql("SELECT id FROM issues WHERE code = 'P4T-I2'"))[0].id);

  // 待我审批 2 条（普通审批），另有 1 条 taskAcceptance 必须被审批适配器排除
  await execSql(`
    INSERT INTO approvalInstances (flowKey, flowVersion, bizType, bizId, bizCode, projectId, departmentId, title, status, currentStepKey, initiator, version, snapshot, createdAt, startedAt)
    VALUES ('projectChange', 1, 'projectChange', ${projectA}, 'P4T-A', ${projectA}, ${departmentId}, 'P4 变更审批一', 'running', 'review', '陈晨', 1, '{}', '${ISO}', '${ISO}');
    INSERT INTO approvalInstances (flowKey, flowVersion, bizType, bizId, bizCode, projectId, departmentId, title, status, currentStepKey, initiator, version, snapshot, createdAt, startedAt)
    VALUES ('projectChange', 1, 'projectChange', ${projectB}, 'P4T-B', ${projectB}, ${departmentId}, 'P4 变更审批二', 'running', 'review', '陈晨', 1, '{}', '${ISO}', '${ISO}');
    INSERT INTO approvalInstances (flowKey, flowVersion, bizType, bizId, bizCode, projectId, departmentId, title, status, currentStepKey, initiator, version, snapshot, createdAt, startedAt)
    VALUES ('taskAcceptance', 1, 'taskAcceptance', 999999, 'P4T-A', ${projectA}, ${departmentId}, 'P4 验收审批（应排除）', 'running', 'review', '陈晨', 1, '{}', '${ISO}', '${ISO}');
  `);
  const instances = await querySql(
    "SELECT id, title FROM approvalInstances WHERE title LIKE 'P4 %' ORDER BY id"
  );
  ids.approval1 = Number(instances[0].id);
  ids.approval2 = Number(instances[1].id);
  ids.taskAcceptanceApproval = Number(instances[2].id);
  await execSql(`
    INSERT INTO approvalNodes (instanceId, stepKey, sequence, label, nodeType, reviewers, status, createdAt, updatedAt, dueAt)
    VALUES (${ids.approval1}, 'review', 1, '负责人审批', 'approval', '["陈晨"]', 'pending', '${ISO}', '${ISO}', '${TODAY}');
    INSERT INTO approvalNodes (instanceId, stepKey, sequence, label, nodeType, reviewers, status, createdAt, updatedAt, dueAt)
    VALUES (${ids.approval2}, 'review', 1, '负责人审批', 'approval', '["陈晨"]', 'pending', '${ISO}', '${ISO}', '${toDateStr(addDays(TODAY, 5))}');
    INSERT INTO approvalNodes (instanceId, stepKey, sequence, label, nodeType, reviewers, status, createdAt, updatedAt, dueAt)
    VALUES (${ids.taskAcceptanceApproval}, 'review', 1, '验收审批', 'approval', '["陈晨"]', 'pending', '${ISO}', '${ISO}', '${TODAY}');
  `);

  // 待我确认周报 2 条
  await execSql(`
    INSERT INTO weeklyReports (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status, createdAt, updatedAt, confirmDeadlineAt)
    VALUES (${projectA}, ${departmentId}, 'weekly', '2026-W50', '2026-12-07', '2026-12-13', 1, 1, 'pending_confirm', '${ISO}', '${ISO}', '${TODAY}T09:00:00+08:00');
    INSERT INTO weeklyReports (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status, createdAt, updatedAt, confirmDeadlineAt)
    VALUES (${projectB}, ${departmentId}, 'weekly', '2026-W51', '2026-12-14', '2026-12-20', 1, 1, 'pending_confirm', '${ISO}', '${ISO}', '${TODAY}T09:00:00+08:00');
  `);
  const weeklyRows = await querySql(
    "SELECT id FROM weeklyReports WHERE projectId IN (" + projectA + ',' + projectB + ') ORDER BY id'
  );
  ids.weekly1 = Number(weeklyRows[0].id);
  ids.weekly2 = Number(weeklyRows[1].id);
  await execSql(`
    INSERT INTO weeklyReportConfirmations (reportId, revision, userId, userName, role, status, createdAt, updatedAt)
    VALUES (${ids.weekly1}, 1, ${ownerId}, '陈晨', 'task_assignee', 'pending', '${ISO}', '${ISO}');
    INSERT INTO weeklyReportConfirmations (reportId, revision, userId, userName, role, status, createdAt, updatedAt)
    VALUES (${ids.weekly2}, 1, ${ownerId}, '陈晨', 'task_assignee', 'pending', '${ISO}', '${ISO}');
  `);

  // 待点检里程碑 2 条：上次点检 14 天前，今天到期
  await execSql(`
    INSERT INTO projectMilestones (projectId, name, description, dueDate, status, source, owner, weight, confidence, sortOrder, createdAt, updatedAt)
    VALUES (${projectA}, 'P4 里程碑一', '', '${toDateStr(addDays(TODAY, 7))}', 'planned', 'manual', '陈晨', 1, 'medium', 1, '${ISO}', '${ISO}');
    INSERT INTO projectMilestones (projectId, name, description, dueDate, status, source, owner, weight, confidence, sortOrder, createdAt, updatedAt)
    VALUES (${projectA}, 'P4 里程碑二', '', '${toDateStr(addDays(TODAY, 9))}', 'planned', 'manual', '陈晨', 1, 'high', 2, '${ISO}', '${ISO}');
  `);
  const milestones = await querySql(
    "SELECT id FROM projectMilestones WHERE name IN ('P4 里程碑一', 'P4 里程碑二') ORDER BY id"
  );
  ids.milestone1 = Number(milestones[0].id);
  ids.milestone2 = Number(milestones[1].id);
  await execSql(`
    INSERT INTO milestoneCheckpoints (milestoneId, projectId, checkDate, result, confidence, progressSnapshot, note, actions, actor, source, createdAt)
    VALUES (${ids.milestone1}, ${projectA}, '${toDateStr(addDays(TODAY, -14))}', 'on_track', 'medium', 30, '', '', '陈晨', 'project_owner', '${ISO}');
    INSERT INTO milestoneCheckpoints (milestoneId, projectId, checkDate, result, confidence, progressSnapshot, note, actions, actor, source, createdAt)
    VALUES (${ids.milestone2}, ${projectA}, '${toDateStr(addDays(TODAY, -14))}', 'on_track', 'high', 40, '', '', '陈晨', 'project_owner', '${ISO}');
  `);

  // 从未点检的里程碑：旧条目按创建日 +14 天进入待办，新建条目尚未到点检日
  await execSql(`
    INSERT INTO projectMilestones (projectId, name, description, dueDate, status, source, owner, weight, confidence, sortOrder, createdAt, updatedAt)
    VALUES (${projectA}, 'P4 里程碑-无点检旧', '', '${toDateStr(addDays(TODAY, 7))}', 'planned', 'manual', '陈晨', 1, 'medium', 3, '${toDateStr(addDays(TODAY, -30))}T00:00:00.000Z', '${ISO}');
    INSERT INTO projectMilestones (projectId, name, description, dueDate, status, source, owner, weight, confidence, sortOrder, createdAt, updatedAt)
    VALUES (${projectA}, 'P4 里程碑-无点检新', '', '${toDateStr(addDays(TODAY, 7))}', 'planned', 'manual', '陈晨', 1, 'medium', 4, '${TODAY}T00:00:00.000Z', '${ISO}');
  `);
  const unchecked = await querySql(
    "SELECT id, name FROM projectMilestones WHERE name IN ('P4 里程碑-无点检旧', 'P4 里程碑-无点检新') ORDER BY id"
  );
  ids.milestoneUncheckedOld = Number(unchecked[0].id);
  ids.milestoneUncheckedNew = Number(unchecked[1].id);

  // 预警：1 条独立（项目级）、1 条挂 Issue 应并入 issue:<id>
  await execSql(`
    INSERT INTO alerts (projectId, targetType, targetId, ruleCode, level, title, detail, status, active, firstAt, lastAt)
    VALUES (${projectA}, 'project', ${projectA}, 'p4_test_project', 'red', '项目红灯预警', '进度与成本同时偏差', 'open', 1, '${ISO}', '${ISO}');
    INSERT INTO alerts (projectId, targetType, targetId, ruleCode, level, title, detail, status, active, firstAt, lastAt)
    VALUES (${projectA}, 'issue', ${ids.issue1}, 'p4_test_issue', 'yellow', '问题超期预警', '问题已超期', 'open', 1, '${ISO}', '${ISO}');
  `);
  ids.alertStandalone = Number(
    (await querySql("SELECT id FROM alerts WHERE ruleCode = 'p4_test_project'"))[0].id
  );
  ids.alertMerged = Number(
    (await querySql("SELECT id FROM alerts WHERE ruleCode = 'p4_test_issue'"))[0].id
  );

  // 日报提醒：确保今天没有已提交日报
  await execSql(`DELETE FROM dailyReports WHERE author = '陈晨' AND reportDate = '${TODAY}'`);
}

function sumBySource(counts) {
  return Object.values(counts.bySource).reduce((sum, value) => sum + Number(value || 0), 0);
}

let baselineWorkbench = null;

test.before(async () => {
  spawnServer();
  await waitForHealth();
  adminPassword = parseAdminPassword(path.join(DATA_DIR, 'initial-credentials-admin.txt'));
  await loginAs('admin', adminPassword);
  ownerAccount = credentialOf('陈晨');
  managerAccount = credentialOf('罗川');
  guestAccount = credentialOf('沈悦');
  assert.ok(ownerAccount && managerAccount && guestAccount, '种子账号应存在');
  account = (await querySql("SELECT name FROM systemUsers WHERE username = 'admin'"))[0].name;
  await insertFixtures();
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
});

/* --------------------------- 迁移与开关 --------------------------- */

test('P4-M1：迁移落盘、权限补齐与备份', async () => {
  const meta = await querySql("SELECT value FROM schemaMeta WHERE key = 'p4.workbench'");
  assert.equal(meta[0]?.value, '2026.12.p4.workbench');
  const table = await querySql(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'workItemStates'"
  );
  assert.equal(table.length, 1);
  const threshold = await querySql(
    "SELECT value FROM appConfig WHERE key = 'workbenchImportantThreshold'"
  );
  assert.equal(threshold[0]?.value, '60');
  const developer = await querySql(
    "SELECT permissions FROM systemRoles WHERE key = 'developer'"
  );
  assert.ok(JSON.parse(developer[0].permissions).includes('workbench:view'));
  const managerRole = await querySql(
    "SELECT permissions FROM systemRoles WHERE key = 'teamManager'"
  );
  assert.ok(JSON.parse(managerRole[0].permissions).includes('workbench:viewTeam'));
  const backups = fs.readdirSync(path.join(DATA_DIR, 'backups'));
  assert.ok(backups.some((file) => file.startsWith('pms-pre-p0-')), '迁移前应生成备份');
});

/* --------------------------- 九个适配器与计数 --------------------------- */

test('P4-I1：九个来源、预警合并、taskAcceptance 去重与计数不变量', async () => {
  await withUser('陈晨', async () => {
    const result = await api('/api/workbench?scope=self&view=quadrants');
    assert.equal(result.status, 200, JSON.stringify(result.json));
    const payload = result.json;
    assert.equal(payload.sources.length, 9);
    assert.deepEqual(
      payload.sources.map((source) => source.key),
      ['task', 'approval', 'acceptance', 'issue', 'weekly', 'milestone', 'dept_checkin', 'alert', 'daily']
    );
    const byKey = new Map(payload.quadrants.flatMap((quadrant) => quadrant.items).map((item) => [item.key, item]));
    // 首屏每象限最多 5 条，完整核对走列表接口
    const list = await api('/api/work-items?state=active&size=200');
    assert.equal(list.status, 200);
    const items = list.json.items;
    const allKeys = new Set(items.map((item) => item.key));
    assert.equal(allKeys.size, items.length, '同一实体不得重复出现');

    for (const key of [
      `task:${ids.task1}`,
      `task:${ids.task2}`,
      `approval:${ids.approval1}`,
      `approval:${ids.approval2}`,
      `acceptance:${ids.acceptance1}`,
      `acceptance:${ids.acceptance2}`,
      `issue:${ids.issue1}`,
      `issue:${ids.issue2}`,
      `weekly:${ids.weekly1}`,
      `weekly:${ids.weekly2}`,
      `milestone:${ids.milestone1}`,
      `milestone:${ids.milestone2}`,
      `alert:${ids.alertStandalone}`,
      `daily:${TODAY}`
    ]) {
      assert.ok(allKeys.has(key), `缺少待办 ${key}`);
    }
    assert.ok(!allKeys.has(`approval:${ids.taskAcceptanceApproval}`), 'taskAcceptance 不得由审批适配器出');
    assert.ok(!allKeys.has(`alert:${ids.alertMerged}`), '挂实体的预警应合并，不单独计数');
    const issue1 = items.find((item) => item.key === `issue:${ids.issue1}`);
    assert.ok(issue1.sources.includes('alert'), '合并条目 sources 应包含 alert');
    assert.ok(issue1.reasons.some((reason) => reason.includes('预警')), '合并条目应带预警原因');
    assert.ok(!allKeys.has(`task:${ids.acceptanceTask1}`), '有 pending 验收的任务不应再出任务待办');

    // 计数不变量
    const counts = list.json.counts;
    assert.equal(counts.total, items.length);
    assert.equal(counts.total, counts.q1 + counts.q2 + counts.q3 + counts.q4);
    assert.equal(counts.total, sumBySource(counts));
    const sourceSum = payload.sources.reduce((sum, source) => sum + Number(source.count || 0), 0);
    assert.equal(sourceSum, counts.total);
    assert.equal(payload.counts.total, counts.total);
    const mid = await api('/api/work-items/counts');
    assert.equal(mid.status, 200);
    assert.equal(mid.json.counts.total, counts.total);
    const sources = await api('/api/workbench/sources');
    assert.equal(sources.status, 200);
    assert.equal(sources.json.sources.length, 9);
    const flat = await api('/api/workbench?view=list');
    assert.equal(flat.json.items.length, flat.json.counts.total);
    baselineWorkbench = counts;
  });
});

test('P4-I2：评分与象限（P0 阻塞 Issue 进 Q1）', async () => {
  await withUser('陈晨', async () => {
    const list = await api('/api/work-items?state=active&size=200&source=issue');
    assert.equal(list.status, 200);
    const issue1 = list.json.items.find((item) => item.key === `issue:${ids.issue1}`);
    assert.equal(issue1.importance, 100);
    assert.ok(issue1.urgency >= 60);
    assert.equal(issue1.quadrant, 'q1_do');
    assert.equal(issue1.quadrantSource, 'auto');
    assert.ok(issue1.score >= 60);
  });
});

test('P4-I3：手动象限覆盖与恢复自动', async () => {
  await withUser('陈晨', async () => {
    const patch = await api(`/api/work-items/${encodeURIComponent(`issue:${ids.issue1}`)}/state`, {
      method: 'PATCH',
      body: { quadrant: 'q4_later', rank: 10 }
    });
    assert.equal(patch.status, 200, JSON.stringify(patch.json));
    assert.equal(patch.json.quadrant, 'q4_later');
    assert.equal(patch.json.quadrantSource, 'manual');
    const list = await api('/api/work-items?state=active&size=200');
    const item = list.json.items.find((entry) => entry.key === `issue:${ids.issue1}`);
    assert.equal(item.quadrant, 'q4_later');
    assert.equal(item.quadrantSource, 'manual');
    assert.equal(item.rank, 10);
    const restore = await api(`/api/work-items/${encodeURIComponent(`issue:${ids.issue1}`)}/restore`, {
      method: 'POST',
      body: { clear: 'all' }
    });
    assert.equal(restore.status, 200, JSON.stringify(restore.json));
    const after = await api('/api/work-items?state=active&size=200');
    const back = after.json.items.find((entry) => entry.key === `issue:${ids.issue1}`);
    assert.equal(back.quadrant, 'q1_do');
    assert.equal(back.quadrantSource, 'auto');
  });
});

test('P4-I4：稍后、30 天上限、恢复与重启幂等', async () => {
  await withUser('陈晨', async () => {
    const key = `issue:${ids.issue2}`;
    const before = (await api('/api/work-items/counts')).json.counts;
    const snoozed = await api(`/api/work-items/${encodeURIComponent(key)}/snooze`, {
      method: 'POST',
      body: { preset: '1h', note: '下午再看' }
    });
    assert.equal(snoozed.status, 200, JSON.stringify(snoozed.json));
    assert.equal(snoozed.json.state.state, 'snoozed');
    const after = (await api('/api/work-items/counts')).json.counts;
    assert.equal(after.total, before.total - 1);
    assert.equal(after.snoozed, before.snoozed + 1);
    const snoozedList = await api('/api/work-items?state=snoozed&size=200');
    assert.ok(snoozedList.json.items.some((item) => item.key === key));
    const history = await api('/api/work-items/history?state=snoozed');
    assert.ok(history.json.items.some((item) => item.key === key));

    const tooFar = new Date(NOW.getTime() + 31 * 86400000).toISOString();
    const limited = await api(`/api/work-items/${encodeURIComponent(key)}/snooze`, {
      method: 'POST',
      body: { preset: 'custom', until: tooFar }
    });
    assert.equal(limited.status, 409);
    assert.equal(limited.json.code, 'WORK_ITEM_SNOOZE_LIMIT');

    const restored = await api(`/api/work-items/${encodeURIComponent(key)}/restore`, {
      method: 'POST',
      body: { clear: 'snooze' }
    });
    assert.equal(restored.status, 200, JSON.stringify(restored.json));
    const back = (await api('/api/work-items/counts')).json.counts;
    assert.equal(back.total, before.total);
  });

  const beforeRestart = await querySql('SELECT COUNT(*) AS count FROM workItemStates');
  await restartServer();
  const meta = await querySql("SELECT value FROM schemaMeta WHERE key = 'p4.workbench'");
  assert.equal(meta[0]?.value, '2026.12.p4.workbench', '重启后 schema 版本保持幂等');
  const afterRestart = await querySql('SELECT COUNT(*) AS count FROM workItemStates');
  assert.equal(afterRestart[0].count, beforeRestart[0].count, '重启不得清空个人状态');
});

test('P4-I5：完成矩阵（任务→验收申请、周报→确认、预警→已处理）', async () => {
  await withUser('陈晨', async () => {
    const taskKey = `task:${ids.task1}`;
    const taskDone = await api(`/api/work-items/${encodeURIComponent(taskKey)}/done`, {
      method: 'POST',
      body: { evidence: [{ type: 'link', url: 'https://example.com/p4-evidence' }], note: '已完成' }
    });
    assert.equal(taskDone.status, 200, JSON.stringify(taskDone.json));
    assert.equal(taskDone.json.state.state, 'done');
    const acceptance = await querySql(
      `SELECT result FROM taskAcceptances WHERE taskId = ${ids.task1} ORDER BY id DESC LIMIT 1`
    );
    assert.equal(acceptance[0]?.result, 'pending');
    const duplicate = await api(`/api/work-items/${encodeURIComponent(taskKey)}/done`, {
      method: 'POST',
      body: { evidence: [{ type: 'link', url: 'https://example.com/p4-evidence' }] }
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.code, 'WORK_ITEM_ALREADY_DONE');

    const weeklyKey = `weekly:${ids.weekly1}`;
    const weeklyDone = await api(`/api/work-items/${encodeURIComponent(weeklyKey)}/done`, {
      method: 'POST',
      body: {}
    });
    assert.equal(weeklyDone.status, 200, JSON.stringify(weeklyDone.json));
    const confirmation = await querySql(
      `SELECT status FROM weeklyReportConfirmations WHERE reportId = ${ids.weekly1}`
    );
    assert.equal(confirmation[0]?.status, 'confirmed');

    const alertKey = `alert:${ids.alertStandalone}`;
    // 预警评估可能在重启时把测试预警置为 inactive，手动恢复为可处理状态
    await execSql(
      `UPDATE alerts SET status = 'open', active = 1, lastAt = '${new Date().toISOString()}' WHERE id = ${ids.alertStandalone}`
    );
    const alertDone = await api(`/api/work-items/${encodeURIComponent(alertKey)}/done`, {
      method: 'POST',
      body: { note: '已联系客户' }
    });
    assert.equal(alertDone.status, 200, JSON.stringify(alertDone.json));
    const alertRow = await querySql(`SELECT status FROM alerts WHERE id = ${ids.alertStandalone}`);
    assert.equal(alertRow[0]?.status, 'handled');

    const issueKey = `issue:${ids.issue1}`;
    const unsupported = await api(`/api/work-items/${encodeURIComponent(issueKey)}/done`, {
      method: 'POST',
      body: {}
    });
    assert.equal(unsupported.status, 400);
    assert.equal(unsupported.json.code, 'WORK_ITEM_ACTION_UNSUPPORTED');
  });
});

test('P4-I6：源版本变化后已完成待办重现，恢复可回到象限', async () => {
  await withUser('陈晨', async () => {
    // 预警被重新打开（源版本变化）→ done 状态不再抑制，待办重现
    await execSql(
      `UPDATE alerts SET status = 'open', active = 1, handledAt = NULL, handledBy = NULL, lastAt = '${new Date().toISOString()}' WHERE id = ${ids.alertStandalone}`
    );
    const list = await api('/api/work-items?state=active&size=200');
    const reappeared = list.json.items.find((item) => item.key === `alert:${ids.alertStandalone}`);
    assert.ok(reappeared, '源版本变化后待办应重现');
    const restored = await api(
      `/api/work-items/${encodeURIComponent(`alert:${ids.alertStandalone}`)}/restore`,
      { method: 'POST', body: { clear: 'done' } }
    );
    assert.equal(restored.status, 200, JSON.stringify(restored.json));
    const after = await api('/api/work-items?state=active&size=200');
    assert.ok(after.json.items.some((item) => item.key === `alert:${ids.alertStandalone}`));
  });
});

test('P4-I7：批量上限、部分失败与逐条结果', async () => {
  await withUser('陈晨', async () => {
    const tooLarge = await api('/api/work-items/batch', {
      method: 'POST',
      body: { action: 'snooze', keys: Array.from({ length: 51 }, (_, index) => `issue:${index + 1}`), payload: { preset: '1h' } }
    });
    assert.equal(tooLarge.status, 400);
    assert.equal(tooLarge.json.code, 'WORK_ITEM_BATCH_TOO_LARGE');

    const keys = [`issue:${ids.issue1}`, `issue:${ids.issue2}`, `task:${ids.task2}`];
    const result = await api('/api/work-items/batch', {
      method: 'POST',
      body: { action: 'snooze', keys, payload: { preset: 'tomorrow' } }
    });
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.deepEqual(result.json.succeeded.sort(), [...keys].sort());
    assert.equal(result.json.failed.length, 0);
    const cleanup = await api('/api/work-items/batch', {
      method: 'POST',
      body: { action: 'restore', keys, payload: { clear: 'snooze' } }
    });
    assert.equal(cleanup.status, 200);
    assert.equal(cleanup.json.succeeded.length, 3);

    const mixed = await api('/api/work-items/batch', {
      method: 'POST',
      body: { action: 'done', keys: [`issue:${ids.issue1}`, `task:${ids.task2}`], payload: {} }
    });
    assert.equal(mixed.status, 200, JSON.stringify(mixed.json));
    assert.equal(mixed.json.failed.length, 2);
    assert.ok(mixed.json.failed.every((entry) => entry.code && entry.message));
  });
});

test('P4-I8a：从未点检的里程碑按计划开始/创建日计算，不取今天', async () => {
  await withUser('陈晨', async () => {
    const result = await api('/api/work-items?state=active&size=200&source=milestone');
    assert.equal(result.status, 200, JSON.stringify(result.json));
    const byKey = new Map(result.json.items.map((item) => [item.key, item]));
    const old = byKey.get(`milestone:${ids.milestoneUncheckedOld}`);
    assert.ok(old, '无点检的旧里程碑应进入待办');
    assert.equal(old.dueAt, toDateStr(addDays(TODAY, -16)), '基准应取创建日，due=创建日+14');
    assert.ok(old.overdueDays >= 3);
    assert.ok(!byKey.has(`milestone:${ids.milestoneUncheckedNew}`), '新建未满 14 天不应出现');
  });
});

test('P4-I8b：周报确认截止已过时按逾期计算', async () => {
  // weekly1 已在完成动作测试中确认，这里用仍待确认的 weekly2
  const pastDeadline = `${toDateStr(addDays(TODAY, -2))}T09:00:00+08:00`;
  await execSql(`UPDATE weeklyReports SET confirmDeadlineAt = '${pastDeadline}' WHERE id = ${ids.weekly2}`);
  try {
    await withUser('陈晨', async () => {
      const result = await api('/api/work-items?state=active&size=200');
      assert.equal(result.status, 200, JSON.stringify(result.json));
      const weekly = result.json.items.find((item) => item.key === `weekly:${ids.weekly2}`);
      assert.ok(weekly, '待确认周报应出现在待办里');
      assert.equal(weekly.overdueDays, 2, '应按确认截止计算逾期天数');
      assert.ok(result.json.counts.overdue >= 1, '逾期计数应包含已过确认截止的周报');
    });
  } finally {
    await execSql(
      `UPDATE weeklyReports SET confirmDeadlineAt = '${TODAY}T09:00:00+08:00' WHERE id = ${ids.weekly2}`
    );
  }
});

test('P4-I8：部门双周点检来源（部门负责人）', async () => {
  // 点检锚点默认在 2027-01-04；先前移锚点，保证当前周期已开始
  await execSql("UPDATE appConfig SET value = '2026-11-02' WHERE key = 'managementCheckinAnchorDate'");
  await withUser('罗川', async () => {
    const result = await api('/api/workbench?view=list');
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.ok(result.json.counts.bySource.dept_checkin >= 2, '部门负责人应看到两个项目的点检待办');
    const keys = result.json.items.filter((item) => item.source === 'dept_checkin').map((item) => item.key);
    assert.ok(keys.some((key) => key.includes(`:${projectA}:`)));
    assert.ok(keys.some((key) => key.includes(`:${projectB}:`)));
    assert.equal(result.json.counts.total, result.json.counts.q1 + result.json.counts.q2 + result.json.counts.q3 + result.json.counts.q4);
    assert.equal(result.json.counts.total, sumBySource(result.json.counts));
  });

  // 锚点在未来时周期未开始，不得生成未来周期的点检待办
  await execSql("UPDATE appConfig SET value = '2027-01-04' WHERE key = 'managementCheckinAnchorDate'");
  await withUser('罗川', async () => {
    const result = await api('/api/workbench?view=list');
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.counts.bySource.dept_checkin, 0);
    assert.ok(!result.json.items.some((item) => item.source === 'dept_checkin'));
  });
  await execSql("UPDATE appConfig SET value = '2026-11-02' WHERE key = 'managementCheckinAnchorDate'");
});

test('P4-I9：管理者视图默认关闭、开启后只读且忽略个人状态', async () => {
  await withUser('罗川', async () => {
    const denied = await api('/api/workbench?scope=department');
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, 'WORKBENCH_SCOPE_FORBIDDEN');
  });

  await restartServer({ PMS_P4_MANAGER_VIEW: '1' });
  await withUser('罗川', async () => {
    const result = await api('/api/workbench?scope=department&view=list');
    assert.equal(result.status, 200, JSON.stringify(result.json));
    assert.equal(result.json.scope.readOnly, true);
    assert.equal(result.json.counts.total, sumBySource(result.json.counts));
    const items = result.json.items;
    assert.ok(items.length > 0);
    assert.ok(items.every((item) => item.member && item.member.name), '管理者视图应标注成员');
    assert.ok(
      items.every((item) => !item.state.snoozedUntil && !item.state.doneAt),
      '管理者视图不得应用成员个人状态'
    );
  });
  await withUser('沈悦', async () => {
    const denied = await api('/api/workbench?scope=department');
    assert.equal(denied.status, 403, '无 workbench:viewTeam 的账号不能看团队视图');
  });

  await restartServer({ PMS_P4_MANAGER_VIEW: '1', PMS_P4_STATE: '0' });
  await withUser('陈晨', async () => {
    const readOnly = await api('/api/work-items/counts');
    assert.equal(readOnly.status, 200, '状态开关关闭时仍可看计数');
    const denied = await api(`/api/work-items/${encodeURIComponent(`issue:${ids.issue1}`)}/snooze`, {
      method: 'POST',
      body: { preset: '1h' }
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.code, 'WORKBENCH_STATE_DISABLED');
  });

  await restartServer({ PMS_P4_WORKBENCH: '0' });
  await withUser('陈晨', async () => {
    for (const pathname of ['/api/workbench', '/api/work-items', '/api/work-items/counts', '/api/workbench/sources']) {
      const response = await api(pathname);
      assert.equal(response.status, 404, `${pathname} 应 404`);
      assert.equal(response.json.code, 'WORKBENCH_DISABLED');
    }
    const overview = await api('/api/overview');
    assert.equal(overview.status, 200, '开关关闭时旧工作台仍可用');
  });
  await restartServer();
});

test('P4-I10：overview 废弃标记与通知摘要', async () => {
  await withUser('陈晨', async () => {
    const overview = await api('/api/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.headers.get('deprecation'), 'true');
    assert.ok(String(overview.headers.get('link') || '').includes('/api/workbench'));
    const notifications = await api('/api/notifications?summary=1');
    assert.equal(notifications.status, 200);
    assert.ok(notifications.json.summary);
    assert.equal(typeof notifications.json.summary.unread, 'number');
    assert.ok(notifications.json.notifications.length <= 5);
  });
});

test('P4-I11：回滚脚本导出个人状态并写开关文件', async () => {
  const env = { ...process.env, PMS_DATA_DIR: DATA_DIR };
  const output = execFileSync(process.execPath, ['scripts/rollback-p4.mjs', '--export-only'], {
    cwd: ROOT,
    env,
    encoding: 'utf8'
  });
  assert.ok(output.includes('校验通过'));
  const exportsDir = path.join(DATA_DIR, 'exports');
  const files = fs.readdirSync(exportsDir).filter((file) => file.startsWith('p4-rollback-'));
  assert.ok(files.length >= 1, '应导出 workItemStates 快照');
  const exported = JSON.parse(fs.readFileSync(path.join(exportsDir, files[files.length - 1]), 'utf8'));
  assert.equal(exported.schemaMeta[0].key, 'p4.workbench');
  assert.ok(Array.isArray(exported.states));

  execFileSync(process.execPath, ['scripts/rollback-p4.mjs'], { cwd: ROOT, env, encoding: 'utf8' });
  const flags = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'p4-flags.json'), 'utf8'));
  assert.equal(flags.PMS_P4_WORKBENCH, false);
  assert.equal(flags.PMS_P4_STATE, false);
  assert.equal(flags.PMS_P4_MANAGER_VIEW, false);
  fs.rmSync(path.join(DATA_DIR, 'p4-flags.json'), { force: true });
});
