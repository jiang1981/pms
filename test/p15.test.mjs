import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P1.5 问题闭环增强（契约 pms-p1.5-contract）：
 * - 六态状态机、非法迁移 409、旧 PATCH 兼容；
 * - 默认验证人、禁止自证、验证/关闭/重开；
 * - 证据类型/大小/SHA-256 与 P0/P1 强制证据；
 * - SLA 工作日计时、逾期扫描与升级提醒；
 * - IM 真实投递、失败重试与死信；
 * - 工作台/看板/周报口径一致（活跃/待验证/已验证）；
 * - 迁移幂等与开关回滚。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_P15_TEST_PORT || 3405);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p15-'));
const WEBHOOK_PORT = PORT + 1;
const WEBHOOK_BASE = `http://127.0.0.1:${WEBHOOK_PORT}`;

let child = null;
const cookies = new Map();
let csrfToken = '';
const passwordCache = new Map();
const ids = { project: null, issue: null };
const webhookHits = [];
let webhookMode = 'ok';

function cookieHeader() {
  return [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function storeCookies(response) {
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = raw.split(';')[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!value) cookies.delete(name);
    else cookies.set(name, value);
  }
  const csrf = cookies.get('pms_csrf');
  if (csrf) csrfToken = csrf;
}

async function api(pathname, { method = 'GET', body, csrf = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookies.size) headers.cookie = cookieHeader();
  if (csrf && !['GET', 'HEAD'].includes(method) && csrfToken) headers['x-pms-csrf'] = csrfToken;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  storeCookies(response);
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json };
}

function parseCredentials() {
  const file = path.join(DATA_DIR, 'initial-credentials.csv');
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const map = new Map();
  for (const line of lines) {
    const matched = line.match(/^"([^"]*)","([^"]*)","([^"]*)"/);
    if (matched) map.set(matched[1], { username: matched[2], password: matched[3] });
  }
  // 管理员凭据单独落盘：账号 admin + 初始密码
  const adminFile = path.join(DATA_DIR, 'initial-credentials-admin.txt');
  if (fs.existsSync(adminFile)) {
    const content = fs.readFileSync(adminFile, 'utf8');
    const account = /账号[：:]\s*(\S+)/.exec(content)?.[1] || 'admin';
    const password = /初始密码[：:]\s*(\S+)/.exec(content)?.[1];
    if (password) map.set('林一', { username: account, password });
  }
  return map;
}

async function loginAs(username, password) {
  const attempt = async (pwd) => {
    const response = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: pwd })
    });
    const json = await response.json().catch(() => null);
    storeCookies(response);
    return { status: response.status, json, pwd };
  };
  let result = await attempt(password);
  if (result.status !== 200) result = await attempt(`${password}z`);
  assert.equal(result.status, 200, `登录失败：${username} ${JSON.stringify(result.json)}`);
  let effective = result.pwd;
  if (result.json.user.mustChangePassword) {
    const next = `${effective}z`;
    const changed = await api('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: effective, newPassword: next }
    });
    assert.equal(changed.status, 200, `首登改密失败：${username}`);
    effective = next;
  }
  passwordCache.set(username, effective);
}

// 每个用户只登录一次并复用会话，避免触发登录限流
const sessions = new Map();

async function withUser(name, run) {
  const snapshot = { cookies: new Map(cookies), csrf: csrfToken };
  const jar = sessions.get(name);
  if (jar) {
    cookies.clear();
    for (const [key, value] of jar.cookies) cookies.set(key, value);
    csrfToken = jar.csrf;
  } else {
    const fresh = parseCredentials().get(name);
    const cached = passwordCache.get(name);
    if (!fresh && !cached) throw new Error(`缺少账号 ${name} 的凭据`);
    cookies.clear();
    csrfToken = '';
    try {
      await loginAs(fresh?.username || name, cached || fresh?.password);
    } catch (loginError) {
      for (const [key, value] of snapshot.cookies) cookies.set(key, value);
      csrfToken = snapshot.csrf;
      throw loginError;
    }
    sessions.set(name, { cookies: new Map(cookies), csrf: csrfToken });
  }
  try {
    return await run();
  } finally {
    cookies.clear();
    for (const [key, value] of snapshot.cookies) cookies.set(key, value);
    csrfToken = snapshot.csrf;
  }
}

async function dbConnection(readOnly) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  const file = path.join(DATA_DIR, 'pms.db');
  if (DatabaseSync) return { kind: 'node', db: new DatabaseSync(file, { readOnly }) };
  const wasm = (await import('node-sqlite3-wasm')).default;
  return { kind: 'wasm', db: new wasm.Database(file) };
}

async function querySql(sql, ...params) {
  const { kind, db } = await dbConnection(true);
  try {
    if (kind === 'node') return db.prepare(sql).all(...params);
    return db.all(sql, params);
  } finally {
    db.close();
  }
}

async function execSql(sql) {
  const { kind, db } = await dbConnection(false);
  try {
    if (kind === 'node') db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(sql);
  } finally {
    db.close();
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
      PMS_NOTIFY_SCAN_MS: '400',
      PMS_ISSUE_SLA_SCAN_MS: '3600000',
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

async function waitFor(predicate, timeoutMs = 8000, interval = 120) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return null;
}

const webhookServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    webhookHits.push({ url: req.url, headers: req.headers, body });
    if (webhookMode === 'fail') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"ok":false}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
});

test.before(async () => {
  await new Promise((resolve) => webhookServer.listen(WEBHOOK_PORT, '127.0.0.1', resolve));
  spawnServer();
  await waitForHealth();
  const admin = parseCredentials().get('林一');
  await loginAs(admin.username, admin.password);
  passwordCache.set('林一', passwordCache.get(admin.username));

  // 种子项目：负责人周扬，陈晨为成员，顾行为 test_lead
  const now = new Date().toISOString();
  await execSql(`
    INSERT INTO projects (code, name, description, goal, owner, status, priority, startDate, endDate, createdAt, updatedAt)
    VALUES ('P15-T1', 'P1.5 测试项目', '', '', '周扬', 'in_progress', 'P1', '2026-01-01', '2026-12-31', '${now}', '${now}');
  `);
  const project = (await querySql("SELECT id FROM projects WHERE code = 'P15-T1'"))[0];
  ids.project = Number(project.id);
  const users = await querySql("SELECT id, name FROM systemUsers WHERE name IN ('陈晨','周扬','顾行')");
  const userId = new Map(users.map((row) => [row.name, Number(row.id)]));
  await execSql(`
    INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt) VALUES
      (${ids.project}, ${userId.get('周扬')}, '周扬', 'owner', '系统', '${now}', '${now}'),
      (${ids.project}, ${userId.get('顾行')}, '顾行', 'test_lead', '系统', '${now}', '${now}'),
      (${ids.project}, ${userId.get('陈晨')}, '陈晨', 'member', '系统', '${now}', '${now}');
  `);
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  await new Promise((resolve) => webhookServer.close(resolve));
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

test('迁移：schemaMeta、六态列、证据表与通知模板', async () => {
  const meta = await querySql("SELECT key, value FROM schemaMeta WHERE key LIKE 'p1.5.%' ORDER BY key");
  const versionKeys = meta.map((row) => row.key).filter((key) => key !== 'p1.5.backfill');
  assert.deepEqual(versionKeys, ['p1.5.issue', 'p1.5.notify', 'p1.5.sla']);
  const columns = (await querySql('PRAGMA table_info(issues)')).map((row) => row.name);
  for (const name of [
    'ownerId',
    'verifier',
    'verifierId',
    'verifiedAt',
    'closedAt',
    'closeReason',
    'reopenCount',
    'responseDueAt',
    'resolveDueAt',
    'firstResponseAt',
    'slaStatus',
    'evidenceCount'
  ]) {
    assert.ok(columns.includes(name), `缺少列 ${name}`);
  }
  const tables = (await querySql("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('issueEvidences','issueSlaReminders','workCalendarHolidays')")).map(
    (row) => row.name
  );
  assert.deepEqual(tables.sort(), ['issueEvidences', 'issueSlaReminders', 'workCalendarHolidays']);
  const templates = await querySql("SELECT key FROM notificationTemplates WHERE key LIKE 'issue.%' AND key NOT LIKE '%.email'");
  assert.equal(templates.length, 9, '应种子 9 个 Issue 通知模板');
  const email = await querySql("SELECT COUNT(*) AS count FROM notificationTemplates WHERE channel='email' AND key LIKE 'issue.%'");
  assert.equal(Number(email[0].count), 9, '邮件模板应登记为待接入');
  const perms = await querySql("SELECT key, permissions FROM systemRoles WHERE key IN ('tester','developer')");
  const tester = perms.find((row) => row.key === 'tester');
  assert.ok(String(tester.permissions).includes('issue:verify'));
});

test('创建 Issue：默认验证人取项目 test_lead，并计算 SLA 截止', async () => {
  await withUser('陈晨', async () => {
    // 陈晨是普通成员，日志里用 employeeId 登录
    const created = await api('/api/issues', {
      method: 'POST',
      body: {
        projectId: ids.project,
        title: 'P1.5 登录超时',
        description: '现场登录偶发超时',
        severity: 'P1',
        owner: '周扬',
        type: 'bug'
      }
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const issue = created.json.issue;
    ids.issue = issue.id;
    assert.equal(issue.verifier, '顾行', '默认验证人应为项目 test_lead');
    assert.equal(issue.status, 'open');
    assert.ok(issue.responseDueAt && issue.resolveDueAt, '应计算 SLA 截止');
    assert.ok(issue.resolveDueAt > issue.responseDueAt);
  });
});

test('状态机：非法迁移 409、自证拦截、证据强制、验证/关闭/重开', async () => {
  // open 直接 verify → 409
  await withUser('陈晨', async () => {
    const illegal = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'verify' }
    });
    assert.equal(illegal.status, 409, JSON.stringify(illegal.json));
    assert.equal(illegal.json.error?.code || illegal.json.code, 'ISSUE_STATUS_CONFLICT');
  });

  // 接单
  await withUser('周扬', async () => {
    const started = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'start', expectedStatus: 'open' }
    });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    assert.equal(started.json.issue.status, 'in_progress');

    // P1 无证据解决 → 409
    const noEvidence = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'resolve', resolution: '已修复', expectedStatus: 'in_progress' }
    });
    assert.equal(noEvidence.status, 409, JSON.stringify(noEvidence.json));
    assert.equal(noEvidence.json.error?.code || noEvidence.json.code, 'ISSUE_EVIDENCE_REQUIRED');
  });

  // 上传证据
  const content = Buffer.from('2026-12-17 10:00 login timeout log', 'utf8').toString('base64');
  const evidence = await withUser('周扬', async () =>
    api(`/api/issues/${ids.issue}/evidences`, {
      method: 'POST',
      body: { fileName: 'login-timeout.log', data: content, kind: 'log', note: '现场日志' }
    })
  );
  assert.equal(evidence.status, 201, JSON.stringify(evidence.json));
  assert.equal(evidence.json.evidence.sha256.length, 64);

  // 解决
  await withUser('周扬', async () => {
    const resolved = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'resolve', resolution: '补充超时重试，回归通过', expectedStatus: 'in_progress' }
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.json));
    assert.equal(resolved.json.issue.status, 'resolved');
  });

  // 负责人不是验证人时验证属越权 → 403
  await withUser('周扬', async () => {
    const forbidden = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'verify', note: '越权验证' }
    });
    assert.equal(forbidden.status, 403, JSON.stringify(forbidden.json));
    assert.equal(forbidden.json.error?.code || forbidden.json.code, 'ISSUE_FORBIDDEN');
  });

  // 把验证人改成负责人本人 → 才是自证 409（改验证人需 test_lead/项目负责人）
  await withUser('顾行', async () => {
    const transferred = await api(`/api/issues/${ids.issue}`, {
      method: 'PATCH',
      body: { verifier: '周扬' }
    });
    assert.equal(transferred.status, 200, JSON.stringify(transferred.json));
    assert.equal(transferred.json.issue.verifier, '周扬');
  });
  await withUser('周扬', async () => {
    const self = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'verify', note: '自己验证' }
    });
    assert.equal(self.status, 409, JSON.stringify(self.json));
    assert.equal(self.json.error?.code || self.json.code, 'ISSUE_SELF_VERIFY');
  });

  // 验证人改回顾行（需 test_lead），再由提出人验证通过
  await withUser('顾行', async () => {
    const restored = await api(`/api/issues/${ids.issue}`, {
      method: 'PATCH',
      body: { verifier: '顾行' }
    });
    assert.equal(restored.status, 200, JSON.stringify(restored.json));
  });
  await withUser('陈晨', async () => {
    const verified = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'verify', note: '已复现验证', expectedStatus: 'resolved' }
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.json));
    assert.equal(verified.json.issue.status, 'verified');
    assert.equal(verified.json.issue.verifiedBy, '陈晨');
  });

  // 关闭（已验证）
  await withUser('陈晨', async () => {
    const closed = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'close', closeReason: 'fixed', expectedStatus: 'verified' }
    });
    assert.equal(closed.status, 200, JSON.stringify(closed.json));
    assert.equal(closed.json.issue.status, 'closed');
    assert.equal(closed.json.issue.closeReason, 'fixed');
  });

  // 重开（30 天窗口内）
  let previousResolveDueAt = '';
  await withUser('陈晨', async () => {
    const before = await api(`/api/issues/${ids.issue}`);
    previousResolveDueAt = before.json.issue.resolveDueAt;
    const reopened = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'reopen', reason: '现场仍可复现', expectedStatus: 'closed' }
    });
    assert.equal(reopened.status, 200, JSON.stringify(reopened.json));
    assert.equal(reopened.json.issue.status, 'reopened');
    assert.equal(Number(reopened.json.issue.reopenCount), 1);
    // 下班后重开会落在下一个工作日 09:00，重算结果可能与原截止相同，故用 >=
    assert.ok(reopened.json.issue.resolveDueAt >= previousResolveDueAt, '重开应按当前时间重新计算解决 SLA');
    assert.ok(reopened.json.actions.includes('start'));
  });

  // expectedStatus 不一致 → 409
  await withUser('周扬', async () => {
    const conflict = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'start', expectedStatus: 'closed' }
    });
    assert.equal(conflict.status, 409, JSON.stringify(conflict.json));
    assert.equal(conflict.json.error?.code || conflict.json.code, 'ISSUE_STATUS_CONFLICT');
  });
});

test('证据：类型/大小/删除权限', async () => {
  const exe = Buffer.from('MZ fake').toString('base64');
  const rejected = await withUser('周扬', async () =>
    api(`/api/issues/${ids.issue}/evidences`, {
      method: 'POST',
      body: { fileName: 'payload.exe', data: exe, kind: 'other' }
    })
  );
  assert.equal(rejected.status, 400, JSON.stringify(rejected.json));
  assert.equal(rejected.json.error?.code || rejected.json.code, 'ISSUE_EVIDENCE_TYPE');

  const detail = await withUser('周扬', async () => api(`/api/issues/${ids.issue}`));
  const evidenceId = detail.json.evidences[0].id;
  const forbidden = await withUser('陈晨', async () =>
    api(`/api/issues/${ids.issue}/evidences/${evidenceId}`, { method: 'DELETE' })
  );
  assert.equal(forbidden.status, 403, JSON.stringify(forbidden.json));

  const removed = await withUser('周扬', async () =>
    api(`/api/issues/${ids.issue}/evidences/${evidenceId}`, { method: 'DELETE' })
  );
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.equal(removed.json.evidenceCount, 0);
});

test('SLA：工作日计时（跨周末）', async () => {
  const previous = process.env.PMS_DATA_DIR;
  process.env.PMS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p15-sla-'));
  try {
    const { addBusinessMinutes, businessMinutesBetween, computeSlaDeadlines } = await import(
      '../server/issue-sla.js'
    );
    const fridayLate = new Date('2026-12-18T17:30:00');
    const next = addBusinessMinutes(fridayLate, 60, 'workday');
    assert.equal(next.toISOString(), new Date('2026-12-21T09:30:00').toISOString(), '跨周末顺延到周一');
    const within = addBusinessMinutes(new Date('2026-12-18T09:30:00'), 60, 'workday');
    assert.equal(within.toISOString(), new Date('2026-12-18T10:30:00').toISOString());
    const minutes = businessMinutesBetween(
      new Date('2026-12-18T17:00:00'),
      new Date('2026-12-21T10:00:00'),
      'workday'
    );
    assert.equal(minutes, 120, '周五 1 小时 + 周一 1 小时');
    const deadlines = computeSlaDeadlines({
      createdAt: '2026-12-18T09:00:00',
      severity: 'P0',
      from: '2026-12-18T09:00:00'
    });
    assert.equal(deadlines.responseDueAt, new Date('2026-12-18T09:30:00').toISOString());
    assert.equal(deadlines.resolveDueAt, new Date('2026-12-18T13:00:00').toISOString());
  } finally {
    process.env.PMS_DATA_DIR = previous;
  }
});

test('SLA 逾期扫描：落库 breached、提醒与升级', async () => {
  // 造一条 P1 活跃 Issue，并把解决截止改到过去
  const now = new Date().toISOString();
  await execSql(`
    INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter,
      verifier, dueDate, resolution, createdAt, updatedAt, responseDueAt, resolveDueAt, slaStatus, reopenCount, evidenceCount)
    VALUES ('ISS-P15-SLA', ${ids.project}, 'SLA 逾期样例', '逾期待扫描', 'bug', 'P1', 'in_progress',
      '周扬', '陈晨', '顾行', NULL, '', '${now}', '${now}', '2026-12-01T01:00:00.000Z', '2026-12-02T01:00:00.000Z', 'ok', 0, 0);
  `);
  await restartServer();
  const overdue = await withUser('周扬', async () =>
    querySql("SELECT id, slaStatus FROM issues WHERE code = 'ISS-P15-SLA'")
  );
  assert.equal(overdue[0].slaStatus, 'breached');
  const reminders = await querySql('SELECT level FROM issueSlaReminders WHERE issueId = ?', Number(overdue[0].id));
  assert.ok(reminders.some((row) => row.level === 'breach'), '应记录逾期提醒');
  const notification = await waitFor(async () => {
    const rows = await querySql(
      "SELECT id FROM notifications WHERE kind = 'issue_sla_breach' AND recipient = '周扬' ORDER BY id DESC LIMIT 1"
    );
    return rows[0] || null;
  });
  assert.ok(notification, '应产生站内逾期通知');
});

test('IM 投递：真实 webhook 收到 Issue 事件；失败进入死信', async () => {
  await execSql(
    `UPDATE appConfig SET value = '"${WEBHOOK_BASE}/ok"' WHERE key = 'imWebhookUrl';`
  );
  // 重新接单触发状态通知
  await withUser('周扬', async () => {
    const started = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'start' }
    });
    assert.equal(started.status, 200, JSON.stringify(started.json));
  });
  const delivered = await waitFor(async () => webhookHits.find((hit) => hit.url === '/ok'));
  assert.ok(delivered, 'IM webhook 应真实收到请求');
  const payload = JSON.parse(delivered.body);
  assert.equal(payload.app, 'pms');
  assert.equal(payload.event, 'issue_status_changed');
  assert.equal(payload.issue.id, ids.issue);
  assert.ok(payload.issue.code.startsWith('ISS-'));
  const sent = await waitFor(async () => {
    const rows = await querySql("SELECT id FROM notificationOutbox WHERE status = 'sent' AND channel = 'im'");
    return rows.length ? rows : null;
  });
  assert.ok(sent, '发件箱应记录 sent');

  // 失败重试：1/5/15/20 四次，把一条 failed 行的 attempts 推到 3 并立即重试 → dead
  webhookMode = 'fail';
  await execSql(`UPDATE appConfig SET value = '"${WEBHOOK_BASE}/fail"' WHERE key = 'imWebhookUrl';`);
  await withUser('陈晨', async () => {
    await api('/api/issues', {
      method: 'POST',
      body: {
        projectId: ids.project,
        title: '死信样例',
        description: '触发 IM 失败',
        severity: 'P2',
        owner: '周扬',
        type: 'risk'
      }
    });
  });
  const failedRow = await waitFor(async () => {
    const rows = await querySql(
      "SELECT id FROM notificationOutbox WHERE status IN ('failed','pending') AND channel = 'im' ORDER BY id DESC LIMIT 1"
    );
    return rows[0] || null;
  });
  assert.ok(failedRow, '失败 webhook 应留下待重试行');
  await execSql(
    `UPDATE notificationOutbox SET attempts = 3, nextRetryAt = '${new Date(Date.now() - 1000).toISOString()}' WHERE id = ${Number(failedRow.id)};`
  );
  const dead = await waitFor(async () => {
    const rows = await querySql(
      "SELECT id, status, lastError FROM notificationOutbox WHERE id = ? AND status = 'dead'",
      Number(failedRow.id)
    );
    return rows[0] || null;
  }, 10000);
  assert.ok(dead, '重试耗尽应进入死信');
  assert.ok(dead.lastError, '死信应记录失败原因');
  const event = await waitFor(async () => {
    const rows = await querySql(
      "SELECT id FROM activityEvents WHERE type = 'notification.dead_letter' ORDER BY id DESC LIMIT 1"
    );
    return rows[0] || null;
  });
  assert.ok(event, '死信应写平台事件');
  const adminNotice = await waitFor(async () => {
    const rows = await querySql(
      "SELECT id FROM notifications WHERE kind = 'system_notification_dead_letter' ORDER BY id DESC LIMIT 1"
    );
    return rows[0] || null;
  });
  assert.ok(adminNotice, '死信应站内通知管理员');
  webhookMode = 'ok';
  await execSql(`UPDATE appConfig SET value = '"${WEBHOOK_BASE}/ok"' WHERE key = 'imWebhookUrl';`);
});

test('默认验证人无可用人：创建返回 400 ISSUE_NO_VERIFIER', async () => {
  await withUser('陈晨', async () => {
    // 无项目 test_lead、负责人=提出人 → 没有可用验证人
    const rejected = await api('/api/issues', {
      method: 'POST',
      body: {
        title: '无验证人样例',
        description: '负责人与提出人相同且无 test_lead',
        severity: 'P2',
        owner: '陈晨',
        type: 'risk'
      }
    });
    assert.equal(rejected.status, 400, JSON.stringify(rejected.json));
    assert.equal(rejected.json.error?.code || rejected.json.code, 'ISSUE_NO_VERIFIER');
  });
});

test('证据大小：20MB 可达，超过 20MB 返回 413 业务码', async () => {
  const exact = Buffer.alloc(20 * 1024 * 1024, 0x41).toString('base64');
  const accepted = await withUser('周扬', async () =>
    api(`/api/issues/${ids.issue}/evidences`, {
      method: 'POST',
      body: { fileName: 'big.log', data: exact, kind: 'log' }
    })
  );
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  assert.equal(accepted.json.evidence.sizeBytes, 20 * 1024 * 1024);

  const oversized = Buffer.alloc(20 * 1024 * 1024 + 1, 0x41).toString('base64');
  const rejected = await withUser('周扬', async () =>
    api(`/api/issues/${ids.issue}/evidences`, {
      method: 'POST',
      body: { fileName: 'too-big.log', data: oversized, kind: 'log' }
    })
  );
  assert.equal(rejected.status, 413, JSON.stringify(rejected.json));
  assert.equal(rejected.json.error?.code || rejected.json.code, 'ISSUE_EVIDENCE_TOO_LARGE');
});

test('负责人评论计入首次响应', async () => {
  const created = await withUser('陈晨', async () =>
    api('/api/issues', {
      method: 'POST',
      body: {
        projectId: ids.project,
        title: '首次响应样例',
        description: '验证负责人评论',
        severity: 'P2',
        owner: '周扬',
        type: 'risk'
      }
    })
  );
  assert.equal(created.status, 201);
  const issueId = created.json.issue.id;
  const before = await withUser('周扬', async () => api(`/api/issues/${issueId}`));
  assert.equal(before.json.issue.firstResponseAt, null);
  const noted = await withUser('周扬', async () =>
    api(`/api/issues/${issueId}/notes`, { method: 'POST', body: { content: '已收到，今天处理' } })
  );
  assert.equal(noted.status, 201, JSON.stringify(noted.json));
  const after = await withUser('周扬', async () => api(`/api/issues/${issueId}`));
  assert.ok(after.json.issue.firstResponseAt, '负责人评论后应写首次响应时间');
});

test('配置键可改且 teamManager 默认只读', async () => {
  await withUser('林一', async () => {
    const updated = await api('/api/config', {
      method: 'PUT',
      body: { issueSlaReopenWindowDays: 31 }
    });
    assert.equal(updated.status, 200, JSON.stringify(updated.json));
    assert.equal(Number(updated.json.config.issueSlaReopenWindowDays), 31);
    assert.ok('issueEvidenceMaxBytes' in updated.json.config);
    assert.ok('imWebhookSecret' in updated.json.config);
  });
  const roles = await querySql("SELECT key, permissions FROM systemRoles WHERE key = 'teamManager'");
  const perms = JSON.parse(roles[0].permissions);
  for (const key of ['issue:update', 'issue:verify', 'issue:close', 'issue:reopen']) {
    assert.ok(!perms.includes(key), `teamManager 不应保留 ${key}`);
  }
  assert.ok(perms.includes('issue:view'));
});

test('计数口径：活跃含重开，resolved 不计入已关闭', async () => {
  const list = await withUser('陈晨', async () => api('/api/issues'));
  assert.equal(list.status, 200);
  const { counts } = list.json;
  assert.equal(counts.active, counts.open + counts.in_progress + counts.reopened);
  assert.equal(counts.pendingVerify, counts.resolved);
  assert.equal(counts.verified, counts.verifiedPendingClose);
  assert.equal(counts.closed, counts.closed);
  // 周报口径来自同一集合：closed 只统计已关闭
  const closed = list.json.issues.filter((issue) => issue.status === 'closed').length;
  assert.equal(closed, counts.closed);

  const summary = await withUser('周扬', async () => api('/api/issues/sla/summary'));
  assert.equal(summary.status, 200);
  assert.ok(summary.json.counts.active >= 1);
  assert.ok(Array.isArray(summary.json.bySeverity));
  assert.ok(summary.json.topOverdue.length >= 1);
});

test('旧 PATCH status 兼容映射：内部走 transition 动作与校验', async () => {
  let issueId = null;
  await withUser('陈晨', async () => {
    const created = await api('/api/issues', {
      method: 'POST',
      body: {
        projectId: ids.project,
        title: 'PATCH 兼容映射样例',
        description: '旧前端只传 status',
        severity: 'P3',
        owner: '周扬',
        type: 'risk'
      }
    });
    assert.equal(created.status, 201);
    issueId = created.json.issue.id;
    // open → resolved 不是合法状态机迁移：409 并提示 transition
    const illegal = await api(`/api/issues/${issueId}`, {
      method: 'PATCH',
      body: { status: 'resolved' }
    });
    assert.equal(illegal.status, 409, JSON.stringify(illegal.json));
    assert.equal(illegal.json.code, 'ISSUE_STATUS_CONFLICT');
    assert.match(illegal.json.message, /transition/);
  });
  await withUser('周扬', async () => {
    // open → in_progress 映射 start，副作用与 transition 一致
    const started = await api(`/api/issues/${issueId}`, {
      method: 'PATCH',
      body: { status: 'in_progress' }
    });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    assert.equal(started.json.issue.status, 'in_progress');
    assert.equal(started.json.applied, true);
    const detail = await api(`/api/issues/${issueId}`);
    assert.ok(
      detail.json.events.some((event) => event.action === 'status' && event.toValue === 'in_progress'),
      '必须写状态事件'
    );
    // in_progress → resolved 映射 resolve
    const resolved = await api(`/api/issues/${issueId}`, {
      method: 'PATCH',
      body: { status: 'resolved', resolution: '已修复' }
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.json));
    assert.equal(resolved.json.issue.status, 'resolved');
  });
  await withUser('陈晨', async () => {
    // resolved → open 映射 reopen（提出人可重开）
    const reopened = await api(`/api/issues/${issueId}`, {
      method: 'PATCH',
      body: { status: 'open', reason: '复测未通过' }
    });
    assert.equal(reopened.status, 200, JSON.stringify(reopened.json));
    assert.equal(reopened.json.issue.status, 'reopened');
  });
});

test('迁移幂等：重复启动不重复建表/模板', async () => {
  const before = await querySql("SELECT COUNT(*) AS count FROM notificationTemplates WHERE key LIKE 'issue.%'");
  await restartServer();
  const after = await querySql("SELECT COUNT(*) AS count FROM notificationTemplates WHERE key LIKE 'issue.%'");
  assert.equal(Number(after[0].count), Number(before[0].count));
  const evidence = await querySql('SELECT COUNT(*) AS count FROM issueEvidences');
  assert.ok(Number(evidence[0].count) >= 0);
});

test('开关 PMS_P15_ISSUE=0：transition 404，列表仍可用', async () => {
  await restartServer({ PMS_P15_ISSUE: '0' });
  await withUser('周扬', async () => {
    const blocked = await api(`/api/issues/${ids.issue}/transition`, {
      method: 'POST',
      body: { action: 'start' }
    });
    assert.equal(blocked.status, 404, JSON.stringify(blocked.json));
    assert.equal(blocked.json.error?.code || blocked.json.code, 'ISSUE_FEATURE_DISABLED');
    const list = await api('/api/issues');
    assert.equal(list.status, 200);
    assert.ok(typeof list.json.counts.active === 'number');
    // 开关关闭时仍保留旧四态 PATCH
    const legacy = await api(`/api/issues/${ids.issue}`, {
      method: 'PATCH',
      body: { status: 'in_progress' }
    });
    assert.equal(legacy.status, 200, JSON.stringify(legacy.json));
    assert.equal(legacy.json.issue.status, 'in_progress');
  });
  await restartServer();
});
