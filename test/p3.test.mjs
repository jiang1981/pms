import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WEEKLY_DEFAULT_ANCHOR,
  addDays,
  biweeklyPeriod,
  lastCompletedPeriod,
  periodByKey,
  periodOptions,
  periodWindow,
  previousPeriod,
  shanghaiDateStr,
  weeklyPeriod
} from '../server/weekly-period.js';
import { p3Flag } from '../server/p3-flags.js';

/**
 * P3 周报与日报部门化（契约 pms-p3-contract §11）：
 * - 周期计算：ISO 周（含第 53 周）、双周锚点、周期键解析、时间窗；
 * - 迁移：五表/列/schemaMeta/备份与幂等、点检 confidence 回填；
 * - 日报：提交快照不可变、补交提示、部门汇总与可见性；
 * - 周报：生成幂等、发布、异议阻断与解决、全员确认、锁定、重开 revision；
 * - 开关：PMS_P3_WEEKLY/DEPT_DAILY=0 时入口 404。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_P3_TEST_PORT || 3402);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p3-'));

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
  return { status: response.status, json };
}

const api = (pathname, options) => request(pathname, options);

/** 非 JSON 响应（CSV/导出）用原始文本读取，沿用当前会话 Cookie */
async function requestText(pathname) {
  const headers = {};
  if (cookies.size) headers.cookie = cookieHeader();
  const response = await fetch(`${BASE}${pathname}`, { headers });
  return { status: response.status, text: await response.text() };
}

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

/** 种子账号密码可能因重启重新生成：每次登录都读最新初始凭据，已改密的用缓存 */
function credentialOf(name) {
  const fresh = seededCredentials().get(name);
  const cached = passwordCache.get(name);
  return fresh || cached || null;
}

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
    return await run();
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

/* ------------------------------ 单元：周期 ------------------------------ */

test('P3-U1：ISO 周与双周锚点、周期键、时间窗', () => {
  assert.deepEqual(weeklyPeriod('2026-12-13'), {
    periodType: 'weekly',
    periodKey: '2026-W50',
    periodStart: '2026-12-07',
    periodEnd: '2026-12-13'
  });
  // 跨年周按 ISO 8601 归属年，含第 53 周
  assert.equal(weeklyPeriod('2027-01-03').periodKey, '2026-W53');
  assert.equal(weeklyPeriod('2026-12-28').periodKey, '2026-W53');

  const anchor = biweeklyPeriod(WEEKLY_DEFAULT_ANCHOR);
  assert.equal(anchor.periodStart, '2027-01-04');
  assert.equal(addDays(anchor.periodStart, 13), anchor.periodEnd);
  assert.equal(biweeklyPeriod('2026-12-21').periodKey, '2026-B52');
  assert.equal(biweeklyPeriod('2027-01-18').periodKey, '2027-B03');

  const parsed = periodByKey('2026-W50');
  assert.equal(parsed.periodStart, '2026-12-07');
  assert.equal(periodByKey('2026-B52', { cycle: 'biweekly' }).periodStart, '2026-12-21');
  assert.equal(periodByKey('2026-W50', { cycle: 'biweekly' }), null);
  assert.equal(periodByKey('not-a-key'), null);

  const window = periodWindow(parsed);
  assert.equal(window.sourceCutoffAt, '2026-12-13T23:59:59+08:00');
  assert.equal(window.generateDueAt, '2026-12-14T02:00:00+08:00');
  assert.equal(window.confirmDeadlineAt, '2026-12-14T09:00:00+08:00');

  const previous = previousPeriod(parsed);
  assert.equal(previous.periodKey, '2026-W49');
  const options = periodOptions(new Date('2026-12-17T10:00:00+08:00'), {}, 3);
  assert.deepEqual(
    options.map((item) => item.periodKey),
    ['2026-W51', '2026-W50', '2026-W49']
  );
  assert.equal(shanghaiDateStr(new Date('2026-12-13T16:30:00Z')), '2026-12-14');
});

test('P3-U2：P3 开关环境变量优先于默认值', () => {
  delete process.env.PMS_P3_WEEKLY;
  assert.equal(p3Flag('weekly'), true);
  process.env.PMS_P3_WEEKLY = '0';
  assert.equal(p3Flag('weekly'), false);
  process.env.PMS_P3_WEEKLY = '1';
  assert.equal(p3Flag('weekly'), true);
  delete process.env.PMS_P3_WEEKLY;
});

/* ------------------------------ 集成准备 ------------------------------ */

let adminName = '';
let manager = null; // 团队管理（部门负责人）
let owner = null; // 开发工程师（项目负责人）
let tester = null; // 测试工程师（第二确认人）
let departmentId = 0;
let projectId = 0;
let period = null;
let dailyReportId = 0;
let adminCredentials = null;

test.before(async () => {
  spawnServer();
  await waitForHealth();
  adminPassword = parseAdminPassword(path.join(DATA_DIR, 'initial-credentials-admin.txt'));
  adminCredentials = await loginAs('admin', adminPassword);
  const credentials = seededCredentials();
  manager = credentials.get('罗川');
  owner = credentials.get('陈晨');
  tester = credentials.get('顾行');
  assert.ok(manager && owner && tester, '种子账号应存在');
  adminName = (await querySql("SELECT name FROM systemUsers WHERE username = 'admin'"))[0].name;
  const managerRow = (await querySql("SELECT departmentId FROM systemUsers WHERE name = '罗川'"))[0];
  departmentId = Number(managerRow.departmentId);
  // 让项目成员与部门负责人同部门，覆盖部门日报/周报视图
  await execSql(
    `UPDATE systemUsers SET departmentId = ${departmentId} WHERE name IN ('陈晨', '顾行')`
  );
  period = lastCompletedPeriod(new Date());
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
});

/* ------------------------------ 迁移 ------------------------------ */

test('P3-M1：五张周报表、日报列、schemaMeta 与备份可用', async () => {
  const tables = await querySql(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'weeklyReport%' ORDER BY name"
  );
  assert.deepEqual(
    tables.map((row) => row.name),
    [
      'weeklyReportConfirmations',
      'weeklyReportItems',
      'weeklyReportObjections',
      'weeklyReportRuns',
      'weeklyReports'
    ]
  );
  const columns = (await querySql('PRAGMA table_info(dailyReports)')).map((row) => row.name);
  for (const column of [
    'departmentId',
    'departmentNameSnapshot',
    'submittedSnapshot',
    'lateFlag',
    'makeupForPeriod',
    'revision'
  ]) {
    assert.ok(columns.includes(column), `dailyReports 缺少 ${column}`);
  }
  const meta = await querySql("SELECT key, value FROM schemaMeta WHERE key LIKE 'p3.%' ORDER BY key");
  const map = new Map(meta.map((row) => [row.key, row.value]));
  assert.equal(map.get('p3.daily'), '2026.12.p3.daily');
  assert.equal(map.get('p3.weekly'), '2026.12.p3.weekly');
  assert.equal(map.get('p3.scheduler'), '2026.12.p3.scheduler');
  const templates = await querySql("SELECT COUNT(*) AS count FROM notificationTemplates WHERE key LIKE 'weekly.%'");
  assert.equal(Number(templates[0].count), 11);
  const backups = fs.readdirSync(path.join(DATA_DIR, 'backups')).filter((file) => file.startsWith('pms-pre-p0-'));
  assert.ok(backups.length >= 1, '迁移前应生成备份');
});

test('P3-M2：历史点检 confidence 回填只填空值且幂等', async () => {
  await execSql(
    `INSERT INTO projectMilestones (projectId, name, status, source, createdAt, updatedAt)
     VALUES (1, 'P3M2 历史里程碑', 'at_risk', 'manual', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z');`
  );
  const milestoneId = Number(
    (await querySql("SELECT id FROM projectMilestones WHERE name = 'P3M2 历史里程碑'"))[0].id
  );
  await execSql(
    `INSERT INTO milestoneCheckpoints (milestoneId, projectId, checkDate, result, confidence, progressSnapshot, note, actions, actor, source, createdAt)
     VALUES (${milestoneId}, 1, '2026-12-10', 'at_risk', '', 40, '历史点检', '', '陈晨', 'project_owner', '2026-12-10T00:00:00.000Z')`
  );
  await restartServer();
  const rows = await querySql(`SELECT confidence FROM milestoneCheckpoints WHERE milestoneId = ${milestoneId}`);
  assert.equal(rows[0].confidence, 'low');
  await restartServer();
  const again = await querySql(
    `SELECT COUNT(*) AS count FROM milestoneCheckpoints WHERE confidence IS NULL OR TRIM(confidence) = ''`
  );
  assert.equal(Number(again[0].count), 0);
  // 管理员登录态在重启后仍可用（会话表持久化）
  const health = await api('/api/health');
  assert.equal(health.status, 200);
});

/* ------------------------------ 项目与日报 ------------------------------ */

async function createP3Project(code, ownerName) {
  await execSql(
    `INSERT INTO projects (code, name, description, goal, owner, departmentId, status, priority, startDate, endDate, createdAt, updatedAt)
     VALUES ('${code}', 'P3 周报项目 ${code}', '', '', '${ownerName}', ${departmentId}, 'in_progress', 'P2',
             '${addDays(period.periodStart, -20)}', '${addDays(period.periodEnd, 60)}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
  const rows = await querySql(`SELECT id FROM projects WHERE code = '${code}'`);
  return Number(rows[0].id);
}

async function addLeafTask(project, title, assigneeName) {
  await execSql(
    `INSERT INTO tasks (projectId, title, assignee, assignees, priority, estimateDays, startDate, dueDate, progress, status, createdAt, updatedAt)
     VALUES (${project}, '${title}', '${assigneeName}', '["${assigneeName}"]', 'P2', 3,
             '${period.periodStart}', '${period.periodEnd}', 0, 'in_progress', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`
  );
}

test('P3-D1：日报提交冻结部门快照并给出补交提示', async () => {
  projectId = await createP3Project('P3-DAILY', '陈晨');
  await addLeafTask(projectId, 'P3 日报任务', '陈晨');

  const created = await withUser('陈晨', async () =>
    api('/api/daily-reports', {
      method: 'POST',
      body: {
        reportDate: period.periodEnd,
        projectIds: [projectId],
        summary: '补交上一期日报，覆盖接口联调',
        nextPlan: '次日完成联调回归',
        items: [
          {
            projectId,
            note: '接口联调完成',
            hours: 4,
            entryStatus: 'in_progress'
          }
        ]
      }
    })
  );
  assert.equal(created.status, 201, JSON.stringify(created.json));
  dailyReportId = created.json.report.id;

  const submitted = await withUser('陈晨', async () =>
    api(`/api/daily-reports/${dailyReportId}/submit`, { method: 'POST', body: {} })
  );
  assert.equal(submitted.status, 200, JSON.stringify(submitted.json));
  assert.equal(submitted.json.report.status, 'submitted');
  assert.equal(submitted.json.report.lateFlag, 1);
  assert.equal(submitted.json.report.department.id, departmentId);
  assert.ok(submitted.json.report.submittedSnapshot.schemaVersion === 1);
  assert.equal(submitted.json.report.submittedSnapshot.backfilled, false);
  assert.equal(submitted.json.makeup.isMakeup, true);
  assert.equal(submitted.json.makeup.periodKey, period.periodKey);
  assert.equal(submitted.json.makeup.weeklyStatus, 'missing');
  assert.match(submitted.json.makeup.hint, /尚未生成/);

  // 快照不可变：提交后改条目，快照与响应保持冻结
  await execSql(`UPDATE dailyReportItems SET note = '提交后被修改' WHERE reportId = ${dailyReportId}`);
  const detail = await withUser('陈晨', async () => api(`/api/daily-reports/${dailyReportId}`));
  assert.equal(detail.status, 200);
  assert.equal(detail.json.report.submittedSnapshot.items.count, 1);
  assert.equal(detail.json.report.submittedSnapshot.items.withProgress >= 0, true);
  assert.equal(detail.json.report.submittedSnapshot.department.id, departmentId);
});

test('P3-D2：部门视图可见本部门日报并汇总应报/迟报', async () => {
  // S2：部门汇总默认窗口改为当天，本用例显式指定上一期区间以覆盖补交日报
  const summary = await withUser('罗川', async () =>
    api(
      `/api/daily-reports/department-summary?departmentId=${departmentId}&from=${period.periodStart}&to=${period.periodEnd}`
    )
  );
  assert.equal(summary.status, 200, JSON.stringify(summary.json));
  assert.equal(summary.json.department.id, departmentId);
  const person = summary.json.people.find((row) => row.name === '陈晨');
  assert.ok(person, '应报人应包含陈晨');
  assert.ok(person.submitted >= 1);
  assert.ok(person.late >= 1);
  assert.ok(summary.json.summary.coverage > 0);

  const list = await withUser('罗川', async () => api('/api/daily-reports?scope=department'));
  assert.equal(list.status, 200, JSON.stringify(list.json));
  assert.equal(list.json.scope, 'department');
  assert.equal(list.json.canViewDept, true);
  assert.ok(list.json.reports.some((row) => row.id === dailyReportId));

  const detail = await withUser('罗川', async () => api(`/api/daily-reports/${dailyReportId}`));
  assert.equal(detail.status, 200, '部门负责人应可只读他人已提交日报');
});

/* ------------------------------ 周报主链路 ------------------------------ */

const weekly = {
  reportId: 0,
  revision: 1
};

test('P3-W1：生成幂等、发布后部门视图可见、草稿不可见', async () => {
  await addLeafTask(projectId, 'P3 周报任务 A', '陈晨');
  await addLeafTask(projectId, 'P3 周报任务 B', '顾行');

  const first = await withUser('陈晨', async () =>
    api('/api/weekly-reports/generate', { method: 'POST', body: { projectId, periodKey: period.periodKey } })
  );
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.result, 'created');
  weekly.reportId = first.json.report.id;
  assert.equal(first.json.report.status, 'draft');
  assert.equal(first.json.report.projectId, projectId);
  assert.ok(first.json.items.length >= 1, '应有结构化条目');
  assert.ok(first.json.items.every((item) => item.link?.type && item.link?.id), '条目 100% 可回溯');

  const second = await withUser('陈晨', async () =>
    api('/api/weekly-reports/generate', { method: 'POST', body: { projectId, periodKey: period.periodKey } })
  );
  assert.equal(second.status, 200, JSON.stringify(second.json));
  assert.equal(second.json.result, 'skipped');
  assert.equal(second.json.report.id, weekly.reportId);
  const reportCount = await querySql(
    `SELECT COUNT(*) AS count FROM weeklyReports WHERE projectId = ${projectId} AND periodKey = '${period.periodKey}'`
  );
  assert.equal(Number(reportCount[0].count), 1, '同输入不重复生成');

  // 草稿对部门负责人不可见（detail 404），列表也不含草稿
  const draftList = await withUser('罗川', async () => api('/api/weekly-reports?scope=department'));
  assert.equal(draftList.status, 200, JSON.stringify(draftList.json));
  assert.ok(!draftList.json.items.some((row) => row.id === weekly.reportId), '部门视图不展示草稿');
  const hiddenDraft = await withUser('罗川', async () => api(`/api/weekly-reports/${weekly.reportId}`));
  assert.equal(hiddenDraft.status, 404);

  const published = await withUser('陈晨', async () =>
    api(`/api/weekly-reports/${weekly.reportId}/publish`, { method: 'POST', body: {} })
  );
  assert.equal(published.status, 200, JSON.stringify(published.json));
  assert.equal(published.json.report.status, 'pending_confirm');
  assert.equal(published.json.confirmers.length, 2);

  const deptList = await withUser('罗川', async () => api('/api/weekly-reports?scope=department'));
  const deptItem = deptList.json.items.find((row) => row.id === weekly.reportId);
  assert.ok(deptItem);
  // B1：列表只保留摘要，完整叙事与统计快照只在详情返回
  for (const field of ['summary', 'nextPlan', 'risksNarrative', 'statsSnapshot']) {
    assert.equal(field in deptItem, false, `列表不应下发 ${field}`);
  }
  // UI 评审重要 4：指标卡用服务端全局计数，不受分页与 status 筛选影响
  assert.ok(deptList.json.summary, '列表应返回全局 summary');
  assert.ok(deptList.json.summary.pending >= 1, '待确认计数按全局而非当前页');
  const draftOnly = await withUser('罗川', async () =>
    api('/api/weekly-reports?scope=department&status=draft')
  );
  assert.equal(draftOnly.json.items.length, 0, '草稿不应出现在部门视图');
  assert.equal(draftOnly.json.summary.total, deptList.json.summary.total, 'status 过滤不改变全局总数');
  assert.equal(draftOnly.json.summary.pending, deptList.json.summary.pending, 'status 过滤不改变待确认计数');

  // 补交提示随周报状态变化
  const detail = await withUser('陈晨', async () => api(`/api/daily-reports/${dailyReportId}`));
  assert.equal(detail.json.report.makeup.weeklyStatus, 'pending_confirm');
  assert.match(detail.json.report.makeup.hint, /重新生成/);
});

test('P3-W2：确认 quorum、异议阻断、解决后重新确认、锁定与重开', async () => {
  const ownerConfirm = await withUser('陈晨', async () =>
    api(`/api/weekly-reports/${weekly.reportId}/confirm`, { method: 'POST', body: { revision: 1 } })
  );
  assert.equal(ownerConfirm.status, 200, JSON.stringify(ownerConfirm.json));
  assert.equal(ownerConfirm.json.confirmProgress.confirmed, 1);
  assert.equal(ownerConfirm.json.report.status, 'pending_confirm');

  const objection = await withUser('顾行', async () =>
    api(`/api/weekly-reports/${weekly.reportId}/object`, {
      method: 'POST',
      body: { revision: 1, reason: '「P3 周报任务 B」实际尚未开始，缺少验收记录' }
    })
  );
  assert.equal(objection.status, 200, JSON.stringify(objection.json));
  const objectionId = objection.json.objectionId;

  const blocked = await withUser('顾行', async () =>
    api(`/api/weekly-reports/${weekly.reportId}/confirm`, { method: 'POST', body: { revision: 1 } })
  );
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, 'WEEKLY_OBJECTION_OPEN');

  const resolved = await withUser('陈晨', async () =>
    api(`/api/weekly-reports/${weekly.reportId}/objections/${objectionId}/resolve`, {
      method: 'POST',
      body: { status: 'accepted', resolution: '已在条目中补充说明并重生成' }
    })
  );
  assert.equal(resolved.status, 200, JSON.stringify(resolved.json));

  const reopenedConfirm = await withUser('顾行', async () =>
    api(`/api/weekly-reports/${weekly.reportId}/confirm`, { method: 'POST', body: { revision: 1 } })
  );
  assert.equal(reopenedConfirm.status, 200, JSON.stringify(reopenedConfirm.json));
  assert.equal(reopenedConfirm.json.report.status, 'confirmed');

  const locked = await withUser('陈晨', async () =>
    api(`/api/weekly-reports/${weekly.reportId}/lock`, { method: 'POST', body: {} })
  );
  assert.equal(locked.status, 200, JSON.stringify(locked.json));
  assert.equal(locked.json.report.status, 'locked');

  // D1：手动锁定必须发 weekly.locked 通知（收件人=确认人+负责人）
  const lockNotices = await querySql(
    `SELECT recipient, body FROM notifications
     WHERE kind = 'weekly.locked' AND link = '/reports/weekly/${weekly.reportId}'`
  );
  assert.ok(lockNotices.length >= 2, `手动锁定应通知确认人与负责人，实际 ${lockNotices.length}`);
  const lockRecipients = new Set(lockNotices.map((row) => row.recipient));
  assert.ok(lockRecipients.has('陈晨'));
  assert.ok(lockRecipients.has('顾行'));
  assert.ok(lockNotices.every((row) => /已锁定/.test(row.body)));

  // 锁定后写入一律拒绝
  const lockedEdit = await withUser('陈晨', async () =>
    api(`/api/weekly-reports/${weekly.reportId}`, { method: 'PATCH', body: { summary: '锁定后修改' } })
  );
  assert.equal(lockedEdit.status, 409);
  assert.equal(lockedEdit.json.code, 'WEEKLY_ALREADY_LOCKED');

  const reopen = await withUser('陈晨', async () =>
    api(`/api/weekly-reports/${weekly.reportId}/reopen`, {
      method: 'POST',
      body: { reason: '客户补充了本周交付项，需要重新确认', regenerate: true }
    })
  );
  assert.equal(reopen.status, 200, JSON.stringify(reopen.json));
  assert.equal(reopen.json.report.revision, 2);
  assert.equal(reopen.json.report.status, 'pending_confirm');

  const detail = await withUser('陈晨', async () => api(`/api/weekly-reports/${weekly.reportId}`));
  assert.equal(detail.json.versions.length, 2);
  const old = detail.json.versions.find((row) => row.revision === 1);
  assert.equal(old.isCurrent, false);
  assert.equal(old.status, 'locked');
  assert.equal(detail.json.report.revision, 2);

  // 确认人收件箱能读到新版本
  const inbox = await withUser('顾行', async () => api('/api/weekly-reports/pending-confirmations'));
  assert.equal(inbox.status, 200, JSON.stringify(inbox.json));
  assert.ok(
    inbox.json.items.some((row) => row.projectId === projectId && row.periodKey === period.periodKey),
    '确认人收件箱应包含重开后的当前版本'
  );
});

test('P3-W3：叙事保护、导出与运行记录权限', async () => {
  const narrative = await withUser('陈晨', async () =>
    api(`/api/weekly-reports/${weekly.reportId}`, {
      method: 'PATCH',
      body: { summary: '人工结论：本周完成联调', expectedRevision: 2 }
    })
  );
  assert.equal(narrative.status, 200, JSON.stringify(narrative.json));
  assert.equal(narrative.json.report.summary, '人工结论：本周完成联调');
  assert.equal(narrative.json.report.narrativeMeta.summary.source, 'human');

  await withUser('陈晨', async () => {
    const response = await fetch(`${BASE}/api/weekly-reports/${weekly.reportId}/export?format=md`, {
      headers: { cookie: cookieHeader() }
    });
    assert.equal(response.status, 200);
    const md = await response.text();
    assert.match(md, /周报/);
    assert.match(md, /人工结论/);
  });

  const runsForbidden = await withUser('顾行', async () => api('/api/weekly-reports/runs'));
  assert.equal(runsForbidden.status, 403);
  await loginAs('admin', adminCredentials.password);
  const runs = await api('/api/weekly-reports/runs');
  assert.equal(runs.status, 200, JSON.stringify(runs.json));
  assert.ok(runs.json.items.length >= 1);
});

/* ------------------------------ 周期与开关 ------------------------------ */

test('P3-W4：项目周期预览与周期配置（含版本冲突）', async () => {
  const periods = await withUser('陈晨', async () =>
    api(`/api/projects/${projectId}/report-periods?count=4`)
  );
  assert.equal(periods.status, 200, JSON.stringify(periods.json));
  assert.equal(periods.json.periods.length, 4);
  assert.equal(periods.json.periods[0].isCurrent, true);
  assert.ok(periods.json.periods.every((row) => row.periodStart && row.periodEnd));
  assert.ok(periods.json.periods.every((row) => row.generateDueAt && row.confirmDeadlineAt));

  const switched = await withUser('陈晨', async () =>
    api(`/api/projects/${projectId}/report-cycle`, {
      method: 'PUT',
      body: { cycle: 'biweekly', anchorDate: '2027-01-04', expectedVersion: 1 }
    })
  );
  assert.equal(switched.status, 200, JSON.stringify(switched.json));
  assert.equal(switched.json.cycle, 'biweekly');
  assert.equal(switched.json.anchorDate, '2027-01-04');

  const conflict = await withUser('陈晨', async () =>
    api(`/api/projects/${projectId}/report-cycle`, {
      method: 'PUT',
      body: { cycle: 'weekly', expectedVersion: 1 }
    })
  );
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json.code, 'WEEKLY_REVISION_CONFLICT');

  const restored = await withUser('陈晨', async () =>
    api(`/api/projects/${projectId}/report-cycle`, {
      method: 'PUT',
      body: { cycle: 'weekly', expectedVersion: 2 }
    })
  );
  assert.equal(restored.status, 200, JSON.stringify(restored.json));
  assert.equal(restored.json.cycle, 'weekly');
});

/* ------------------------------ 开关与幂等 ------------------------------ */

test('P3-F1：PMS_P3_WEEKLY/DEPT_DAILY=0 时入口 404', async () => {
  await restartServer({ PMS_P3_WEEKLY: '0', PMS_P3_DEPT_DAILY: '0' });
  await loginAs('admin', adminCredentials.password);
  const weeklyList = await api('/api/weekly-reports');
  assert.equal(weeklyList.status, 404);
  const deptSummary = await api(`/api/daily-reports/department-summary?departmentId=${departmentId}`);
  assert.equal(deptSummary.status, 404);
  assert.equal(deptSummary.json.code, 'DAILY_DEPT_DISABLED');
  // D2：部门列表/导出与汇总统一 404 + DAILY_DEPT_DISABLED，不能退化成 403
  const deptList = await api('/api/daily-reports?scope=department');
  assert.equal(deptList.status, 404);
  assert.equal(deptList.json.code, 'DAILY_DEPT_DISABLED');
  const deptExport = await api(`/api/daily-reports/export?departmentId=${departmentId}`);
  assert.equal(deptExport.status, 404);
  assert.equal(deptExport.json.code, 'DAILY_DEPT_DISABLED');

  // UI 评审重要 1：P3 开关随 /api/session 下发，前端据此控制页签、入口与禁用页
  const sessionOff = await api('/api/session');
  assert.equal(sessionOff.status, 200, JSON.stringify(sessionOff.json));
  assert.equal(sessionOff.json.features?.weekly, false);
  assert.equal(sessionOff.json.features?.deptDaily, false);

  // 只关一个时另一个仍可用：weekly=1 / dept_daily=0
  await restartServer({ PMS_P3_WEEKLY: '1', PMS_P3_DEPT_DAILY: '0' });
  await loginAs('admin', adminCredentials.password);
  const sessionPartial = await api('/api/session');
  assert.equal(sessionPartial.json.features?.weekly, true);
  assert.equal(sessionPartial.json.features?.deptDaily, false);
  assert.equal((await api('/api/weekly-reports')).status, 200);
  assert.equal(
    (await api(`/api/daily-reports/department-summary?departmentId=${departmentId}`)).status,
    404
  );

  await restartServer();
  await loginAs('admin', adminCredentials.password);
  const restored = await api('/api/weekly-reports');
  assert.equal(restored.status, 200);
});

test('P3-F2：重启迁移幂等，周报与确认记录不重复', async () => {
  const before = await querySql(
    `SELECT (SELECT COUNT(*) FROM weeklyReports) AS reports,
            (SELECT COUNT(*) FROM weeklyReportItems) AS items,
            (SELECT COUNT(*) FROM weeklyReportConfirmations) AS confirmations,
            (SELECT COUNT(*) FROM weeklyReportRuns) AS runs`
  );
  await restartServer();
  await loginAs('admin', adminCredentials.password);
  const after = await querySql(
    `SELECT (SELECT COUNT(*) FROM weeklyReports) AS reports,
            (SELECT COUNT(*) FROM weeklyReportItems) AS items,
            (SELECT COUNT(*) FROM weeklyReportConfirmations) AS confirmations,
            (SELECT COUNT(*) FROM weeklyReportRuns) AS runs`
  );
  assert.deepEqual(after[0], before[0]);
  const backups = fs.readdirSync(path.join(DATA_DIR, 'backups')).filter((file) => file.startsWith('pms-pre-p0-'));
  assert.ok(backups.length >= 1);
});

/* ------------------------------ 评审负向用例 ------------------------------ */

test('P3-N1：周报列表 scope 白名单，跨部门 department 不泄露', async () => {
  // B1：任意/越权 scope 不再原样透传
  for (const scope of ['all', 'bogus', '']) {
    const invalid = await withUser('邵宁', async () => api(`/api/weekly-reports?scope=${scope}`));
    if (scope === '') {
      // 空值回落到默认 mine，仍应 200 且只返回本人范围
      assert.equal(invalid.status, 200, JSON.stringify(invalid.json));
    } else {
      assert.equal(invalid.status, 400, `scope=${scope} 应拒绝`);
      assert.equal(invalid.json.code, 'WEEKLY_SCOPE_INVALID');
    }
  }

  // B1 残留：project 档不带 projectId 不能退化成全量
  const missingProject = await withUser('邵宁', async () =>
    api('/api/weekly-reports?scope=project')
  );
  assert.equal(missingProject.status, 400);
  assert.equal(missingProject.json.code, 'WEEKLY_PROJECT_REQUIRED');

  // 邵宁（综合管理室）看 department，不应出现工控软件室的项目周报
  const other = await withUser('邵宁', async () => api('/api/weekly-reports?scope=department'));
  assert.equal(other.status, 200, JSON.stringify(other.json));
  assert.equal(
    other.json.items.some((row) => Number(row.projectId) === Number(projectId)),
    false,
    '跨部门部门视图不应包含工控软件室周报'
  );
});

test('P3-N2：跨部门日报详情 403', async () => {
  const denied = await withUser('邵宁', async () => api(`/api/daily-reports/${dailyReportId}`));
  assert.equal(denied.status, 403, JSON.stringify(denied.json));
  assert.ok(!denied.json?.report, '拒绝时不应返回日报正文');
});

test('P3-N3：部门日报 CSV 不含他人草稿', async () => {
  const draftDate = addDays(period.periodEnd, -1);
  const draft = await withUser('陈晨', async () =>
    api('/api/daily-reports', {
      method: 'POST',
      body: {
        reportDate: draftDate,
        projectIds: [projectId],
        summary: 'P3 草稿不应出现在部门导出',
        items: []
      }
    })
  );
  assert.equal(draft.status, 201, JSON.stringify(draft.json));
  assert.equal(draft.json.report.status, 'draft');

  const csv = await withUser('罗川', async () =>
    requestText(
      `/api/daily-reports/export?departmentId=${departmentId}&from=${addDays(period.periodEnd, -7)}&to=${period.periodEnd}`
    )
  );
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes('submitted'), '已提交日报应出现在导出中');
  assert.ok(!csv.text.includes(draftDate), '草稿日期不应出现在导出中');
  assert.ok(!csv.text.includes(',draft,'), '草稿状态不应出现在导出中');
});
