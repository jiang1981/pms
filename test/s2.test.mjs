import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * S2 统一口径回归（对应架构报告 I9 / I11）：
 * - 项目进度对外唯一口径：叶子任务 BAC 加权确认进度（驾驶舱 / 部门看板 / 项目详情 / 健康矩阵一致）
 * - 日报覆盖率统一分母：dailyScope（驾驶舱 / 人员与报表 / 数据质量 / 日报中心一致）
 * - 验收及时率单一实现：健康度数据维度与团队健康数据质量共用
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_S2_TEST_PORT || 3503);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-s2-'));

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

async function textAs(pathname) {
  const cookie = [...session.cookies.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  const response = await fetch(`${BASE}${pathname}`, { headers: cookie ? { cookie } : {} });
  return { status: response.status, text: await response.text() };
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

async function departmentByName(name) {
  const rows = await querySql('SELECT id, name FROM departments ORDER BY id');
  const row = rows.find((item) => item.name === name);
  assert.ok(row, `缺少部门 ${name}`);
  return { id: Number(row.id), name: row.name };
}

/** 与 work-progress.bacWeight 同口径：BAC > 0 用 BAC，否则按估算天数兜底 */
function weightOf(row) {
  const bac = Number(row.bacHours) || 0;
  return bac > 0 ? bac : Math.max(1, Number(row.estimateDays) || 1);
}

async function projectWeight(projectId) {
  const rows = await querySql(
    `SELECT t.bacHours, t.estimateDays FROM tasks t
      WHERE t.projectId = ${Number(projectId)}
        AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)`
  );
  return rows.reduce((sum, row) => sum + weightOf(row), 0);
}

/** 用项目详情的确认进度（canonical rollup）按 BAC 权重汇总，作为跨页面比对的期望值 */
async function weightedFromDetails(projectIds) {
  let weightTotal = 0;
  let weighted = 0;
  for (const projectId of projectIds) {
    const detail = await api(`/api/projects/${projectId}`);
    assert.equal(detail.status, 200, `项目 ${projectId} 详情读取失败`);
    const weight = await projectWeight(projectId);
    weightTotal += weight;
    weighted += Number(detail.json.summary.progress.confirmed || 0) * weight;
  }
  return weightTotal ? Math.round(weighted / weightTotal) : null;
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

test('S2-1：项目进度统一为叶子任务 BAC 加权确认进度（驾驶舱 / 看板 / 详情 / 健康一致）', async () => {
  const dept = await departmentByName('工控软件室');
  const cockpit = await api(`/api/team/cockpit?departmentId=${dept.id}&includeSub=0`);
  assert.equal(cockpit.status, 200, JSON.stringify(cockpit.json));
  const board = await api(`/api/board/departments/${dept.id}?includeSub=0`);
  assert.equal(board.status, 200, JSON.stringify(board.json));

  const runningIds = (
    await querySql(
      `SELECT id FROM projects
        WHERE departmentId = ${dept.id} AND archivedAt IS NULL AND status = 'in_progress' ORDER BY id`
    )
  ).map((row) => Number(row.id));
  assert.equal(
    cockpit.json.management.projects.running,
    runningIds.length,
    '驾驶舱「进行中」项目集合应与部门项目集合一致，公式对比才有意义'
  );
  const boardCards = board.json.lanes.flatMap((lane) => lane.items);
  const boardIds = boardCards.map((item) => Number(item.id));
  assert.equal(
    board.json.metrics.projects.total,
    boardIds.length,
    '看板项目集合应与泳道卡片一致'
  );
  assert.equal(
    cockpit.json.management.projects.averageProgress,
    await weightedFromDetails(boardIds),
    '驾驶舱项目进度必须是 BAC 加权确认进度，且人群与看板一致（范围内全部项目）'
  );
  assert.equal(
    cockpit.json.management.projects.averageProgress,
    board.json.metrics.progress.weighted,
    '同屏同名「平均确认进度」必须同值，不得因人群不同出现两个数'
  );
  assert.equal(
    board.json.metrics.progress.weighted,
    await weightedFromDetails(boardIds),
    '看板平均确认进度应与项目详情的确认进度同源（不得读取未回填的 confirmedProgress 列）'
  );

  // 同一项目：看板卡片、项目详情、健康矩阵三处进度必须一致
  const card = boardCards.find((item) => ['planning', 'in_progress', 'on_hold'].includes(item.status));
  assert.ok(card, '看板缺少在途项目，无法对比同一项目进度');

  const detail = await api(`/api/projects/${card.id}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.json));
  assert.equal(
    detail.json.summary.progress.confirmed,
    card.progress.confirmed,
    '项目详情的确认进度应与看板卡片一致'
  );

  const overview = await api(`/api/management/overview?departmentId=${dept.id}&includeSub=0`);
  assert.equal(overview.status, 200, JSON.stringify(overview.json));
  const healthRow = overview.json.health.projects.find((row) => Number(row.projectId) === Number(card.id));
  assert.ok(healthRow, '健康矩阵应包含该在途项目');
  assert.equal(healthRow.progress, card.progress.confirmed, '健康矩阵进度应与看板、详情同口径');

  // 驾驶舱 pipeline（临期/逾期）项目进度同样取确认进度
  for (const item of cockpit.json.management.projects.pipeline) {
    const itemDetail = await api(`/api/projects/${item.id}`);
    assert.equal(itemDetail.status, 200, `项目 ${item.id} 详情读取失败`);
    assert.equal(
      item.progress,
      itemDetail.json.summary.progress.confirmed,
      `驾驶舱临期项目 ${item.code} 的进度应与项目详情一致`
    );
  }
});

test('S2-2：日报覆盖率统一分母（人员与报表 / 驾驶舱 / 数据质量 / 日报中心）', async () => {
  const workDept = await departmentByName('工控软件室');
  const otherDept = await departmentByName('综合管理室');

  const summary = await api(
    `/api/daily-reports/department-summary?departmentId=${workDept.id}&includeSub=0`
  );
  assert.equal(summary.status, 200, JSON.stringify(summary.json));
  const expectedNames = summary.json.people.map((person) => person.name).sort();
  assert.ok(expectedNames.length > 0, '部门应报人不应为空');

  const cockpit = await api(`/api/team/cockpit?departmentId=${workDept.id}&includeSub=0`);
  assert.equal(cockpit.json.management.reports.writers, expectedNames.length, '驾驶舱应报人数应等于人员与报表');
  assert.equal(cockpit.json.scope.reporters, expectedNames.length, 'scope.reporters 应与应报人数同源');
  assert.equal(cockpit.json.management.reports.coverage, Math.round(
    (cockpit.json.management.reports.submitted / expectedNames.length) * 100
  ));

  const quality = await api(`/api/management/data-quality?departmentId=${workDept.id}&includeSub=0`);
  assert.equal(quality.status, 200, JSON.stringify(quality.json));
  assert.deepEqual(
    quality.json.submission.members.map((member) => member.userName).sort(),
    expectedNames,
    '数据质量的应报人必须与人员与报表同一分母（不能再按全部启用账号）'
  );

  const reportsPage = await api(
    `/api/daily-reports?scope=department&departmentId=${workDept.id}&includeSub=0`
  );
  assert.equal(reportsPage.status, 200, JSON.stringify(reportsPage.json));
  assert.equal(reportsPage.json.coverage.expected, expectedNames.length, '日报中心应报人数应与部门视一致');
  assert.deepEqual(reportsPage.json.coverage.expectedNames.slice().sort(), expectedNames);

  // 名单不跨部门：应报人必须是所选部门的启用账号
  const activeUsers = await querySql(
    `SELECT name, departmentId FROM systemUsers WHERE status = 'active'`
  );
  const activeByDept = new Map(activeUsers.map((row) => [row.name, Number(row.departmentId)]));
  for (const name of expectedNames) {
    assert.equal(activeByDept.get(name), workDept.id, `应报人 ${name} 不属于所选部门`);
  }
  const otherSummary = await api(
    `/api/daily-reports/department-summary?departmentId=${otherDept.id}&includeSub=0`
  );
  const otherNames = new Set(otherSummary.json.people.map((person) => person.name));
  assert.ok(expectedNames.every((name) => !otherNames.has(name)), '两个部门的应报人集合不得重叠');

  // 全局口径：日报中心（管理员默认）与驾驶舱全量同一分母
  const globalCockpit = await api('/api/team/cockpit');
  const globalReports = await api('/api/daily-reports');
  assert.equal(
    globalReports.json.coverage.expected,
    globalCockpit.json.management.reports.writers,
    '全局日报应报人数应与驾驶舱全量一致'
  );
});

test('S2-3：验收及时率单一实现，健康度与管理视图结果一致', async () => {
  const dept = await departmentByName('工控软件室');
  const overview = await api(`/api/management/overview?departmentId=${dept.id}&includeSub=0`);
  const quality = await api(`/api/management/data-quality?departmentId=${dept.id}&includeSub=0`);
  assert.equal(overview.status, 200);
  assert.equal(quality.status, 200);
  assert.deepEqual(
    overview.json.dataQuality.acceptance,
    quality.json.acceptance,
    '管理总览与数据质量必须复用同一验收及时率实现'
  );

  const acceptance = quality.json.acceptance;
  if (acceptance.decided > 0) {
    assert.equal(acceptance.rate, Math.round((acceptance.timely / acceptance.decided) * 1000) / 1000);
  } else {
    assert.equal(acceptance.rate, null);
  }

  const healthSrc = fs.readFileSync(path.join(ROOT, 'server/health.js'), 'utf8');
  const viewSrc = fs.readFileSync(path.join(ROOT, 'server/management-view.js'), 'utf8');
  assert.match(healthSrc, /export function acceptanceTimeliness/, '健康度应导出唯一验收及时率实现');
  assert.match(viewSrc, /acceptanceTimeliness\(/, '管理视图应复用 health.acceptanceTimeliness');
  assert.doesNotMatch(
    viewSrc,
    /const workdaysSince =/,
    '管理视图不得保留第二套验收及时率计算'
  );
});

test('S2-4：同一指标口径说明落地，CSV 列名与页面一致', async () => {
  const dept = await departmentByName('工控软件室');

  const cockpitSrc = fs.readFileSync(path.join(ROOT, 'src/components/ManagementCockpit.tsx'), 'utf8');
  assert.match(cockpitSrc, /平均确认进度/, '驾驶舱指标必须使用与看板一致的名称');
  assert.doesNotMatch(cockpitSrc, /项目自报进度简单平均/, '驾驶舱不得再展示第二套项目进度口径');
  assert.match(cockpitSrc, /应报人规则与「人员与报表」/, '驾驶舱需注明应报人规则与统计窗口');
  assert.match(cockpitSrc, /按当天统计/, '驾驶舱覆盖率需显式标注当天窗口');

  const boardSrc = fs.readFileSync(path.join(ROOT, 'src/pages/Board.tsx'), 'utf8');
  assert.match(boardSrc, /驾驶舱「平均确认进度」/, '看板需说明与驾驶舱同口径');
  // P3-1：口径说明不能只依赖原生 title（触屏不可见），必须是可展开的常驻小字
  assert.doesNotMatch(boardSrc, /title="口径/, '看板指标口径不得只放在原生 title 里');
  // S3c：口径入口收敛到共享 MetricCard，断言改为同时校验引用与实现
  assert.match(boardSrc, /import MetricCard from '\.\.\/components\/ui\/MetricCard'/);
  const metricCardSrc = fs.readFileSync(path.join(ROOT, 'src/components/ui/MetricCard.tsx'), 'utf8');
  assert.match(metricCardSrc, /ⓘ 口径/, '看板指标需提供可见的口径入口');

  const reportsSrc = fs.readFileSync(path.join(ROOT, 'src/pages/Reports.tsx'), 'utf8');
  assert.match(reportsSrc, /应报人规则与驾驶舱/, '日报中心需注明应报人规则');
  assert.match(reportsSrc, /当天窗口/, '日报中心需显式标注当天窗口');
  const healthSrc = fs.readFileSync(path.join(ROOT, 'src/pages/TeamHealth.tsx'), 'utf8');
  assert.match(healthSrc, /应报人规则与驾驶舱/, '团队健康需注明应报人规则');
  assert.match(healthSrc, /统计窗口为近 \{[^}]*\}/, '团队健康需显式标注近 N 个工作日窗口');
  assert.match(healthSrc, /行内进度为叶子任务 BAC 加权确认进度/, '健康矩阵进度口径需常驻可见');
  assert.doesNotMatch(healthSrc, /title="确认进度/, '健康矩阵口径不得挂在窄屏隐藏元素上');
  // 健康矩阵口径独立成行，标题不再被长说明挤压
  assert.match(healthSrc, /flex flex-wrap items-start justify-between/, 'panel-head 需允许换行');
  assert.match(healthSrc, /m-0 flex-none \[font-family:var\(--font-display\)\]/, 'panel 标题不应被说明压缩');
  assert.match(healthSrc, /px-5 pb-\[10px\] pt-\[10px\]/, '矩阵进度口径需独立一行并与标题左边对齐');
  assert.match(healthSrc, /mt-2 px-5/, '数据质量说明段落需有与标题一致的水平内边距');
  assert.doesNotMatch(cockpitSrc + reportsSrc + healthSrc, /同一分母/, '覆盖率不得再用「同一分母」掩盖窗口差异');
  // P3-2：数据质量标题与长文案分行，避免标题被挤压换行
  assert.match(
    healthSrc,
    /数据质量<\/h3>\s*<span className=\{mutedClass\}>近 [^<]*<\/span>\s*<\/div>\s*<p/,
    '数据质量长文案应移到标题下方，不得挤压标题'
  );

  // 看板指标 CSV：列名与页面一致，并带口径说明
  const csv = await textAs(`/api/board/departments/${dept.id}/export?type=metrics&includeSub=0`);
  assert.equal(csv.status, 200);
  assert.match(
    csv.text,
    /progress\.weighted,平均确认进度,[^,]*,叶子任务 BAC 加权确认进度/,
    '指标 CSV 的列名与口径必须与页面一致'
  );
  assert.match(csv.text, /人群=范围内全部项目/, 'CSV 口径文案不得出现「范围内容」错字');
  assert.doesNotMatch(csv.text, /范围内容全部项目/);

  // P2-1：看板与驾驶舱 CSV 同名同值（同 scope 下）
  const cockpit = await api(`/api/team/cockpit?departmentId=${dept.id}&includeSub=0`);
  const cockpitAvg = cockpit.json.management.projects.averageProgress;
  const line = csv.text.split(/\r?\n/).find((row) => row.startsWith('progress.weighted,'));
  assert.ok(line, '指标 CSV 缺少平均确认进度行');
  const cols = line.split(',');
  assert.equal(cols[1], '平均确认进度', '指标 CSV 列名应与页面同名');
  assert.equal(cols[2], `${cockpitAvg}%`, '同 scope 下看板与驾驶舱 CSV 的平均确认进度必须同值');
  assert.match(
    cockpitSrc,
    /\{ metric: '平均确认进度', value: `\$\{projects\.averageProgress\}%` \}/,
    '驾驶舱 CSV 的平均确认进度应与页面同名字段同源'
  );
});

test('S2-5：看板指标 CSV 与页面字段一一对应、取值与接口同源', async () => {
  const dept = await departmentByName('工控软件室');
  const board = await api(`/api/board/departments/${dept.id}?includeSub=0`);
  assert.equal(board.status, 200, JSON.stringify(board.json));
  const csv = await textAs(`/api/board/departments/${dept.id}/export?type=metrics&includeSub=0`);
  assert.equal(csv.status, 200);

  const lines = csv.text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const headerIndex = lines.findIndex((row) => row.startsWith('指标键,'));
  assert.ok(headerIndex >= 0, '指标 CSV 缺少表头');
  assert.equal(lines[headerIndex], '指标键,名称,值,口径');
  const rows = lines.slice(headerIndex + 1).map((line) => {
    const [key, label, value] = line.split(',');
    return { key, label, value };
  });

  // 页面指标卡标签（源码顺序 = 渲染顺序）
  const boardSrc = fs.readFileSync(path.join(ROOT, 'src/pages/Board.tsx'), 'utf8');
  const pageLabels = [...boardSrc.matchAll(/<MetricCard label="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(
    rows.map((row) => row.label),
    pageLabels,
    'CSV 列名与顺序必须与页面指标卡一一对应'
  );

  const metrics = board.json.metrics;
  const pct = (value) =>
    value === null || value === undefined ? '—' : `${Math.round(Number(value) * 100)}%`;
  const valueOf = (label) => rows.find((row) => row.label === label)?.value;
  assert.equal(valueOf('项目数'), String(metrics.projects.total));
  assert.equal(valueOf('按期率'), pct(metrics.onTimeRate));
  assert.equal(valueOf('红灯项目'), String(metrics.risk.red));
  assert.equal(valueOf('里程碑达成率'), pct(metrics.milestones.rate));
  assert.equal(valueOf('点检覆盖率'), pct(metrics.checkins.coverage));
  assert.equal(valueOf('未闭环 Issue'), String(metrics.issues.active));
  assert.equal(
    valueOf('平均确认进度'),
    metrics.progress.weighted === null ? '—' : `${metrics.progress.weighted}%`
  );
  assert.equal(valueOf('验收积压'), String(metrics.acceptance.pending));
  assert.equal(valueOf('任务风险'), String(metrics.tasks.overdue + metrics.tasks.blocked));
  assert.equal(valueOf('周状态覆盖率'), pct(metrics.statusUpdate.coverage));

  // 去重：活跃项目不再作为独立列（已并入「项目数」口径说明）
  assert.equal(
    rows.some((row) => row.key === 'projects.active' || row.label === '活跃项目'),
    false,
    '指标 CSV 不应保留重复的「活跃项目」列'
  );
  // 百分比字段必须与页面同格式（80% 而不是 0.8）
  for (const label of ['按期率', '点检覆盖率', '里程碑达成率', '周状态覆盖率']) {
    const value = valueOf(label);
    if (value !== '—') assert.match(value, /^\d+%$/, `${label} 应按百分比导出`);
  }
});

test('S2-6：日报覆盖率默认窗口为当天，长窗口需显式传参并在字段名标注', async () => {
  const dept = await departmentByName('工控软件室');
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const summary = await api(`/api/daily-reports/department-summary?departmentId=${dept.id}&includeSub=0`);
  assert.equal(summary.status, 200, JSON.stringify(summary.json));
  assert.equal(summary.json.to, today, '部门汇总默认结束日应为当天');
  assert.equal(summary.json.from, today, '部门汇总默认窗口应为当天（from = to）');

  const start = new Date(`${today}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 13);
  const from = start.toISOString().slice(0, 10);
  const longWindow = await api(
    `/api/daily-reports/department-summary?departmentId=${dept.id}&includeSub=0&from=${from}&to=${today}`
  );
  assert.equal(longWindow.status, 200);
  assert.equal(longWindow.json.from, from, '显式窗口应按调用方传入的 from 统计');
  assert.ok(
    longWindow.json.summary.expectedDays > summary.json.summary.expectedDays,
    '显式长窗口的应报人次应大于当天窗口'
  );

  // 页面：默认当天，非当天窗口在字段名里标注「近 N 天」
  const src = fs.readFileSync(path.join(ROOT, 'src/pages/DepartmentReports.tsx'), 'utf8');
  assert.match(src, /useState\(searchParams\.get\('from'\) \|\| dateStr\(\)\)/, '部门日报默认开始日应为当天');
  assert.match(src, /const windowLabel = from === to \? '当天' : `近\$\{dayCount\}天`/, '窗口名需显式区分当天/近 N 天');
  assert.match(src, /\[`\$\{windowLabel\}覆盖率`/, '覆盖率字段名需带窗口标注');
});
