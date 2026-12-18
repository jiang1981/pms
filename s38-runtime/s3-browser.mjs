import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/**
 * S1.4 定向复验浏览器走查（Chrome CDP）。
 * 前置：S1.4 服务已在 3325 启动（PMS_DATA_DIR=s38-runtime/data-s10）。
 * 覆盖：侧栏新根序/直达项、项目组合页驾驶舱能力、四页签上下文、旧路由带参重定向、审批徽标与二级入口、无 team:view 不取驾驶舱。
 */
const BASE = 'http://127.0.0.1:3408';
const DATA = '/workspace/pms-28ibeemc/s38-runtime/data-s10';
const OUT = '/workspace/pms-28ibeemc/s38-runtime';
const SHOTS = `${OUT}/s38-shots`;
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* S3.8：走查前补种子缺口（dailyReportProjects 为空导致 /reviews 无分组），只动测试库 */
const pickRow = (sql, ...args) => {
  const db = new DatabaseSync(`${DATA}/pms.db`, { readOnly: true });
  try { return db.prepare(sql).get(...args); } finally { db.close(); }
};
const runRow = (sql, ...args) => {
  const db = new DatabaseSync(`${DATA}/pms.db`);
  try { db.exec('PRAGMA busy_timeout = 5000;'); return db.prepare(sql).run(...args); } finally { db.close(); }
};

const results = [];
const rec = (id, area, title, expected, actual, status, note = '') => {
  results.push({ id, area, title, expected, actual, status, note });
  console.log(`${status.padEnd(5)} ${id} ${actual}${note ? ' | ' + note : ''}`);
};
const check = (id, area, title, expected, actual, ok, note = '') => rec(id, area, title, expected, actual, ok ? 'PASS' : 'FAIL', note);

/* ---------- HTTP 登录（拿 cookie 注入 CDP） ---------- */
const PWD_FILE = `${OUT}/passwords.json`;
let PWD = {};
try { PWD = JSON.parse(fs.readFileSync(PWD_FILE, 'utf8')); } catch { PWD = {}; }
const savePwd = () => fs.writeFileSync(PWD_FILE, JSON.stringify(PWD, null, 2));
const CREDS = new Map();
for (const line of fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) CREDS.set(m[1], { username: m[2], password: m[3] });
}
const adminTxt = fs.readFileSync(`${DATA}/initial-credentials-admin.txt`, 'utf8');
CREDS.set('admin', { username: /账号[：:]\s*(\S+)/.exec(adminTxt)[1], password: /初始密码[：:]\s*(\S+)/.exec(adminTxt)[1] });

class S {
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
async function login(name, credOverride) {
  const cred = credOverride || CREDS.get(name);
  const candidates = [...new Set([PWD[name], cred.password, `${cred.password}z`, `${cred.password}zz`].filter(Boolean))];
  const s = new S();
  let r = null;
  let pwd = candidates[0];
  for (const candidate of candidates) {
    r = await s.req('POST', '/api/auth/login', { username: cred.username, password: candidate });
    if (r.status === 200) { pwd = candidate; break; }
    if (r.status === 429) throw new Error(`登录限流 ${name}`);
  }
  if (!r || r.status !== 200) throw new Error(`登录失败 ${name}: ${r?.status} ${JSON.stringify(r?.json)}`);
  s.login = r.json;
  if (r.json?.user?.mustChangePassword) {
    const next = `${pwd}z`;
    const ch = await s.req('POST', '/api/auth/change-password', { currentPassword: pwd, newPassword: next });
    if (ch.status !== 200) throw new Error(`改密失败 ${name}`);
    pwd = next;
  }
  PWD[name] = pwd;
  savePwd();
  return { session: s, cookies: new Map(s.c) };
}

const adminLogin = await login('admin');
const luoLogin = await login('罗川');
const shenLogin = await login('沈悦');
const zhouLogin = await login('周扬');

/* ---------- 造一个「有 board:view、无 team:view」的部门账号 ---------- */
const stamp = String(Date.now()).slice(-6);
const roleRes = await adminLogin.session.req('POST', '/api/system/roles', {
  key: `s14-board-only-${stamp}`,
  label: `S14仅看板${stamp}`,
  dataScope: 'department',
  permissions: ['board:view', 'workbench:view']
});
const roleId = roleRes.json?.role?.id;
const userName = `S14仅看板${stamp}`;
const userRes = roleId
  ? await adminLogin.session.req('POST', '/api/system/users', { name: userName, roleId, departmentId: 1 })
  : { status: 0, json: {} };
let boardOnlyLogin = null;
if (userRes.status === 201 && userRes.json?.user?.username && userRes.json?.initialPassword) {
  boardOnlyLogin = await login(userName, { username: userRes.json.user.username, password: userRes.json.initialPassword });
  fs.writeFileSync(`${OUT}/board-only-account.json`, JSON.stringify({ name: userName, username: userRes.json.user.username, roleKey: roleRes.json?.role?.key }, null, 2));
}

/* ---------- 期望值：看板接口 ---------- */
const board0 = await luoLogin.session.req('GET', '/api/board/departments/1?includeSub=0');
const board1 = await luoLogin.session.req('GET', '/api/board/departments/1?includeSub=1');
const board2 = await adminLogin.session.req('GET', '/api/board/departments/2?includeSub=0');
const expect = {
  projects0: Number(board0.json?.metrics?.projects?.total || 0),
  projects1: Number(board1.json?.metrics?.projects?.total || 0),
  projects2: Number(board2.json?.metrics?.projects?.total || 0),
  risk: Number(board1.json?.metrics?.risk?.red || 0) + Number(board1.json?.metrics?.risk?.yellow || 0),
  issues: Number(board1.json?.metrics?.issues?.active ?? board1.json?.metrics?.issues?.open ?? 0)
};
const tempRes = await luoLogin.session.req('GET', '/api/temp-tasks?status=pending');
const baseRes = await luoLogin.session.req('GET', '/api/baseline-changes?status=pending');
const luoName = luoLogin.session.login?.user?.name || '罗川';
const badgeExpected = (tempRes.json?.tempTasks || []).length + (baseRes.json?.changes || []).filter((row) => row.applicant !== luoName).length;

/* ---------- CDP ---------- */
const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.cb = new Map(); this.handlers = new Map(); }
  async open() {
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.cb.get(msg.id);
        if (p) { this.cb.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
      } else {
        for (const fn of this.handlers.get(msg.method) || []) fn(msg.params, msg.sessionId);
      }
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((res, rej) => { this.cb.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params, sessionId })); });
  }
  on(method, fn) { if (!this.handlers.has(method)) this.handlers.set(method, []); this.handlers.get(method).push(fn); }
}
const client = new CDP(version.webSocketDebuggerUrl);
await client.open();
const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
await client.send('Page.enable', {}, sessionId);
await client.send('Runtime.enable', {}, sessionId);
await client.send('Log.enable', {}, sessionId);
await client.send('Network.enable', {}, sessionId);
let consoleBuf = [];
let requestBuf = [];
client.on('Runtime.consoleAPICalled', (p) => consoleBuf.push({ type: p.type, text: (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ') }));
client.on('Runtime.exceptionThrown', (p) => consoleBuf.push({ type: 'exception', text: p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '' }));
client.on('Log.entryAdded', (p) => consoleBuf.push({ type: 'log', level: p.entry?.level, text: p.entry?.text || '' }));
client.on('Network.requestWillBeSent', (p) => requestBuf.push(p.request?.url || ''));

const evalJs = async (expression) => {
  const r = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
  return r.result.value;
};
const bodyText = () => evalJs('document.body ? document.body.innerText : ""');
const pathname = () => evalJs('location.pathname');
const search = () => evalJs('location.search');
const waitText = async (text, ms = 15000) => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const t = await bodyText().catch(() => '');
    if (t.includes(text)) return true;
    await sleep(250);
  }
  return false;
};
const waitPath = async (target, ms = 10000) => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const p = await pathname().catch(() => '');
    if (p === target) return true;
    await sleep(200);
  }
  return false;
};
const useCookies = async (cookies) => {
  await client.send('Network.clearBrowserCookies', {}, sessionId);
  for (const [name, value] of cookies) await client.send('Network.setCookie', { name, value, url: BASE, path: '/' }, sessionId);
};
const go = async (path) => {
  consoleBuf = [];
  requestBuf = [];
  await client.send('Page.navigate', { url: BASE + path }, sessionId);
  await sleep(1000);
  await sleep(900);
};
const shot = async (name) => {
  const { data } = await client.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  fs.writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
};
const consoleErrors = () => consoleBuf.filter((x) => /Minified React error|React #310|more hooks than|Uncaught|Cannot read propert|TypeError/i.test(x.text || ''));
const topLabels = () => evalJs(`(() => {
  const nav = document.querySelector('aside nav');
  if (!nav) return [];
  return [...nav.children].filter((el) => el.tagName !== 'SPAN').map((el) => {
    const direct = el.querySelector(':scope > button') || el.querySelector(':scope > a');
    return (direct?.innerText || el.innerText || '').trim().split('\\n')[0];
  }).filter(Boolean);
})()`);
const tabLabels = () => evalJs(`[...document.querySelectorAll('nav[aria-label="经营（部门）页签"] a')].map((a) => a.innerText.trim().split('\\n')[0])`);
const tabBadge = (label) => evalJs(`(() => {
  const link = [...document.querySelectorAll('nav[aria-label="经营（部门）页签"] a')].find((a) => a.innerText.trim().startsWith(${JSON.stringify(label)}));
  if (!link) return null;
  const badge = [...link.querySelectorAll('span')].find((s) => /^\\d+$/.test(s.innerText.trim()));
  return badge ? Number(badge.innerText.trim()) : 0;
})()`);
const clickTab = (label) => evalJs(`(() => {
  const link = [...document.querySelectorAll('nav[aria-label="经营（部门）页签"] a')].find((a) => a.innerText.trim().startsWith(${JSON.stringify(label)}));
  if (!link) return 'no-tab';
  link.click();
  return 'clicked';
})()`);
const clickText = (text) => evalJs(`(() => {
  const el = [...document.querySelectorAll('button, a')].find((node) => node.innerText.trim() === ${JSON.stringify(text)});
  if (!el) return 'no-target';
  el.click();
  return 'clicked';
})()`);
const expandGroup = (label) => evalJs(`(() => {
  const btn = [...document.querySelectorAll('aside nav button')].find((node) => node.innerText.trim().startsWith(${JSON.stringify(label)}));
  if (!btn) return 'no-group';
  btn.click();
  return 'clicked';
})()`);
const navHrefs = () => evalJs(`[...document.querySelectorAll('aside nav a')].map((a) => a.getAttribute('href'))`);
const directNavHrefs = () => evalJs(`[...document.querySelectorAll('aside nav > a')].map((a) => a.getAttribute('href'))`);

/* ================= 1. 侧栏新根序 / 直达项 ================= */
await useCookies(adminLogin.cookies);
await go('/');
await waitText('我的工作');
const adminTop = await topLabels();
const adminDirect = await directNavHrefs();
const expand = await expandGroup('交付');
await sleep(400);
const adminHrefs = await navHrefs();
await shot('s14-admin-sidebar');
check(
  'B1-roots',
  '菜单',
  'admin 侧栏一级顺序',
  '我的工作/需求/项目/问题/日报（管理员旧改名）/交付/报告/经营（部门）/系统',
  `labels=${adminTop.join('/')}`,
  JSON.stringify(adminTop) === JSON.stringify(['我的工作', '需求', '项目', '问题', '日报（管理员改名）', '交付', '报告', '经营（部门）', '系统'])
);
check(
  'B2-direct',
  '菜单',
  '问题/日报为一级直达项',
  'nav 直接子级存在 /issues 与 /daily-reports 链接',
  `direct=${adminDirect.join(',')}；expand=${expand}`,
  adminDirect.includes('/issues') && adminDirect.includes('/daily-reports')
);
check(
  'B3-delivery',
  '菜单',
  '交付分组展开后只含上位机四项',
  '展开后存在 /software、/upgrade/releases、/upgrade/devices、/upgrade/coverage',
  `expand=${expand} links=${adminHrefs.filter((h) => h && (h.startsWith('/upgrade') || h === '/software')).join(',')}`,
  expand === 'clicked' && ['/software', '/upgrade/releases', '/upgrade/devices', '/upgrade/coverage'].every((h) => adminHrefs.includes(h))
);

/* ================= 2. 项目组合页驾驶舱能力 ================= */
await useCookies(luoLogin.cookies);
await go('/operations/portfolio?departmentId=1&includeSub=0');
const pfLoaded = await waitText('本期结论');
const pfText = await bodyText();
const pfCards = ['项目组合与完成比例', '日报覆盖与交付节奏', 'Issue 数量与分布', '需求状态与评审效率', '工控软件与授权'].filter((t) => pfText.includes(t));
const pfScopeKeep = (await search()).includes('includeSub=0');
const pfNoSub = !pfText.includes('本部门及下级');
await shot('s14-portfolio-cockpit');
check(
  'B4-portfolio',
  '驾驶舱',
  '项目组合页承载驾驶舱结论/指标/面板/近 7 天写回',
  '本期结论、导出指标 CSV、五张面板卡、近 7 天日报与进度写回可见',
  `loaded=${pfLoaded}; csv=${pfText.includes('导出指标 CSV')}; cards=${pfCards.length}/5; 7day=${pfText.includes('近 7 天日报提交') && pfText.includes('近 7 天进度写回')}; sub0=${pfNoSub && pfScopeKeep}`,
  pfLoaded && pfText.includes('导出指标 CSV') && pfCards.length === 5 &&
    pfText.includes('近 7 天日报提交') && pfText.includes('近 7 天进度写回') && pfNoSub && pfScopeKeep
);

/* 真实导出 CSV：核对指标行数（统计范围 + 21 项指标） */
const DOWNLOADS = `${OUT}/downloads`;
fs.rmSync(DOWNLOADS, { recursive: true, force: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });
await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }).catch(() => {});
const csvClick = await clickText('导出指标 CSV');
let csvFile = '';
for (let i = 0; i < 40; i++) {
  const files = fs.readdirSync(DOWNLOADS).filter((name) => name.endsWith('.csv'));
  if (files.length) { csvFile = `${DOWNLOADS}/${files[0]}`; break; }
  await sleep(250);
}
let csvRows = 0;
let csvHead = '';
let csvMetrics = [];
if (csvFile) {
  const text = fs.readFileSync(csvFile, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  csvRows = Math.max(0, lines.length - 1);
  csvHead = lines.slice(0, 3).join(' / ');
  csvMetrics = lines.slice(1).map((line) => line.split(',')[0]);
}
check(
  'B4b-csv',
  '驾驶舱',
  '导出指标 CSV 内容完整',
  '统计部门 + 统计范围 + 22 项指标 = 24 行（不含表头），统计部门为所选部门，含项目完成率…活跃作者',
  `click=${csvClick} file=${csvFile ? csvFile.split('/').pop() : '(未下载)'} rows=${csvRows} metrics=${csvMetrics.filter((m) => m !== '统计范围' && m !== '统计部门').length} head=${csvHead}`,
  csvClick === 'clicked' && csvRows === 24 &&
    csvMetrics.filter((m) => m !== '统计范围' && m !== '统计部门').length === 22 &&
    csvMetrics.includes('统计部门') && csvMetrics.includes('项目完成率') && csvMetrics.includes('活跃作者') &&
    csvMetrics.includes('平均确认进度人群') &&
    csvHead.includes('工控软件室')
);

/* 真实导出 CSV：两个部门的「今日已交 / 应交日报」与「今日未交日报人数」必须与页面结论、接口同源 */
const parseCsvMap = (file) => {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const map = {};
  for (const line of text.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const idx = line.indexOf(',');
    map[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return map;
};
const dailyCsvChecks = [];
const dailyCsvBad = [];
for (const [label, whose, deptId] of [
  ['罗川', luoLogin, 1],
  ['admin', adminLogin, 2]
]) {
  await useCookies(whose.cookies);
  await go(`/operations/portfolio?departmentId=${deptId}&includeSub=0`);
  const loaded = await waitText('本期结论', 15000);
  const text = await bodyText();
  const m = text.match(/今日 (\d+)\/(\d+) 人已提交/);
  const missMatch = text.match(/(\d+) 人今日未交日报/);
  const pageSubmitted = m ? Number(m[1]) : -1;
  const pageWriters = m ? Number(m[2]) : -1;
  const pageMissing = missMatch ? Number(missMatch[1]) : 0;
  const api = await whose.session.req('GET', `/api/team/cockpit?departmentId=${deptId}&includeSub=0`);
  const apiWriters = Number(api.json?.management?.reports?.writers ?? -1);
  const apiMissing = (api.json?.management?.reports?.missing || []).length;
  // 应报人数以日报中心 coverage.expected 为锚点（验证夹具会增删账号/团队，不能写死 4/1）
  const center = await whose.session.req(
    'GET',
    `/api/daily-reports?scope=department&departmentId=${deptId}&includeSub=0`
  );
  const expectWriters = Number(center.json?.coverage?.expected ?? -1);
  for (const name of fs.readdirSync(DOWNLOADS)) fs.rmSync(`${DOWNLOADS}/${name}`, { force: true });
  const click = await clickText('导出指标 CSV');
  let file = '';
  for (let i = 0; i < 40; i++) {
    const files = fs.readdirSync(DOWNLOADS).filter((n) => n.endsWith('.csv'));
    if (files.length) {
      file = `${DOWNLOADS}/${files[0]}`;
      break;
    }
    await sleep(250);
  }
  const map = file ? parseCsvMap(file) : {};
  const csvSubmitted = map['今日已交 / 应交日报'] || '';
  const csvMissing = map['今日未交日报人数'] ?? '';
  const ok =
    loaded &&
    click === 'clicked' &&
    pageWriters === expectWriters &&
    apiWriters === expectWriters &&
    pageMissing === pageWriters - pageSubmitted &&
    csvSubmitted === `${pageSubmitted}/${pageWriters}` &&
    String(csvMissing) === String(pageMissing) &&
    String(pageMissing) === String(apiMissing);
  dailyCsvChecks.push(
    `${label}/dept${deptId}: 页面=${pageSubmitted}/${pageWriters} 未交${pageMissing}；CSV=${csvSubmitted || '(空)'}/未交${csvMissing}；API=${apiWriters}/未交${apiMissing}`
  );
  if (!ok) {
    dailyCsvBad.push(
      `${label}: loaded=${loaded} click=${click} page=${pageSubmitted}/${pageWriters} csv=${csvSubmitted}/${csvMissing} api=${apiWriters}/${apiMissing}`
    );
  }
}
await useCookies(luoLogin.cookies);
// B4c 最后一轮是以 admin 在 dept2 导出，这里回到罗川 + dept1 再进入四页签上下文检查
await go('/operations/portfolio?departmentId=1&includeSub=0');
await waitText('本期结论', 15000);
check(
  'B4c-daily-csv',
  '驾驶舱',
  '两个部门「应交/未交」页面结论、指标 CSV 与接口同源',
  '工控 4 人、综合 1 人；页面今日已交/应交 = CSV 行 = API writers；未交人数三处一致且等于应报 − 已交',
  dailyCsvChecks.join('；'),
  dailyCsvBad.length === 0
);

/* ================= 3. 四页签共享上下文 ================= */
const ctx = [];
const peopleClick = await clickTab('人员与报表');
await waitPath('/operations/people');
await waitText('人员与报表');
await sleep(600);
ctx.push({ tab: '人员与报表', path: await pathname(), search: await search() });
const healthClick = await clickTab('健康与负荷');
await waitPath('/operations/health');
await waitText('团队健康矩阵');
await sleep(600);
ctx.push({ tab: '健康与负荷', path: await pathname(), search: await search() });
const backClick = await clickTab('项目组合');
await waitPath('/operations/portfolio');
await waitText('项目组合');
await sleep(600);
ctx.push({ tab: '项目组合', path: await pathname(), search: await search() });
await shot('s14-tabs-context');
const ctxOk = ctx.every((row) => row.search.includes('departmentId=1') && row.search.includes('includeSub=0'));
check(
  'B5-context',
  '上下文',
  '四页签往返保持 departmentId/includeSub',
  '三个页签 URL 均保留 ?departmentId=1&includeSub=0',
  ctx.map((row) => `${row.tab}:${row.path}${row.search}`).join(' → '),
  peopleClick === 'clicked' && healthClick === 'clicked' && backClick === 'clicked' && ctxOk
);

/* ================= 4. 旧路由带参重定向 ================= */
await go('/board?departmentId=1&includeSub=0');
const boardPath = await waitPath('/operations/portfolio');
const boardLoaded = await waitText('项目组合');
const boardSearch = await search();
const boardText = await bodyText();
await shot('s14-redirect-board');
check(
  'B6-board',
  '旧路由',
  '/board 旧书签重定向保留 query 且数据正确',
  '/operations/portfolio?departmentId=1&includeSub=0，显示「仅本部门」且项目数与接口一致',
  `path=${boardPath} search=${boardSearch} noSub=${!boardText.includes('本部门及下级')} projects=${boardText.match(/项目数\s+(\d+)/)?.[1]}/${expect.projects0}`,
  boardPath && boardSearch.includes('departmentId=1') && boardSearch.includes('includeSub=0') &&
    !boardText.includes('本部门及下级') && Number(boardText.match(/项目数\s+(\d+)/)?.[1]) === expect.projects0
);

await go('/team/cockpit?departmentId=2&includeSub=0');
const cockpitPath = await waitPath('/operations/portfolio');
const cockpitLoaded = await waitText('项目组合');
const cockpitSearch = await search();
check(
  'B6b-cockpit-redirect',
  '旧路由',
  '/team/cockpit 旧书签重定向保留 query',
  '/operations/portfolio?departmentId=2&includeSub=0',
  `path=${cockpitPath} search=${cockpitSearch || '(空)'} loaded=${cockpitLoaded}`,
  cockpitPath && cockpitLoaded && cockpitSearch.includes('departmentId=2') && cockpitSearch.includes('includeSub=0'),
  '与 /team/health 同类：Navigate 未携带 search'
);

await go('/team/health?departmentId=2');
const healthPath2 = await waitPath('/operations/health');
const healthLoaded2 = await waitText('团队健康矩阵');
const healthSearch2 = await search();
await shot('s14-redirect-health');
check(
  'B7-health-redirect',
  '旧路由',
  '/team/health 旧书签重定向保留 query',
  '/operations/health?departmentId=2（departmentId 不清空）',
  `path=${healthPath2} search=${healthSearch2 || '(空)'} loaded=${healthLoaded2}`,
  healthPath2 && healthLoaded2 && healthSearch2.includes('departmentId=2'),
  '重定向未携带 query：切回「项目组合」会丢失部门上下文'
);

await go('/reports/department?view=weekly&departmentId=1');
const peoplePath2 = await waitPath('/operations/people');
const peopleLoaded2 = await waitText('人员与报表');
const peopleSearch2 = await search();
const peopleText2 = await bodyText();
await shot('s14-redirect-people');
check(
  'B8-people-redirect',
  '旧路由',
  '/reports/department 旧书签重定向保留 query',
  '/operations/people?view=weekly&departmentId=1（view 与 departmentId 都保留）',
  `path=${peoplePath2} search=${peopleSearch2 || '(空)'} loaded=${peopleLoaded2} weekly=${peopleText2.includes('周报')}`,
  peoplePath2 && peopleLoaded2 && peopleSearch2.includes('view=weekly') && peopleSearch2.includes('departmentId=1'),
  '当前只保留 view，departmentId/includeSub 丢失'
);

/* ================= 4b. 旧路由 query 透传矩阵（S1.3 终验重点） ================= */
const legacyRoutes = [
  ['/team/cockpit', '/operations/portfolio', '项目组合'],
  ['/team/health', '/operations/health', '团队健康矩阵'],
  ['/reports/department', '/operations/people', '人员与报表'],
  ['/board', '/operations/portfolio', '项目组合']
];
const FULL_QUERY = '?departmentId=1&includeSub=0&view=weekly';
const matrixRows = [];
const matrixBad = [];
for (const [from, to, marker] of legacyRoutes) {
  for (const [kind, path, wantSearch] of [
    ['带参', `${from}${FULL_QUERY}`, FULL_QUERY],
    ['尾斜杠', `${from}/${FULL_QUERY}`, FULL_QUERY],
    ['无query', from, '']
  ]) {
    await go(path);
    const arrived = await waitPath(to);
    const loaded = await waitText(marker, 15000);
    const gotSearch = await search();
    const finalPath = await pathname();
    const ok =
      arrived &&
      loaded &&
      finalPath === to &&
      (kind === '无query' ? gotSearch === '' : gotSearch === wantSearch);
    if (!ok) matrixBad.push(`${from}(${kind}) → ${finalPath}${gotSearch || '(空)'} loaded=${loaded}`);
    matrixRows.push(`${from}(${kind})→${gotSearch || '(空)'}`);
  }
}
check(
  'B6c-legacy-matrix',
  '旧路由',
  '四条旧入口（带参 / 尾斜杠 / 无query）query 完整透传且页面可打开',
  `12 组跳转最终 URL 与 query 完全保留（无 query 时保持干净），页面正常渲染`,
  matrixBad.length ? matrixBad.join('；') : matrixRows.join('；'),
  matrixBad.length === 0
);

// 罗川（department 档）用旧书签请求 dept2：重定向保留参数，页面显示越权提示而不是白屏
await go('/team/cockpit?departmentId=2&includeSub=0');
const denyPath = await waitPath('/operations/portfolio');
const denyLoaded = await waitText('无权查看其他部门的项目', 12000);
const denyText = await bodyText();
const denySearch = await search();
await shot('s14-legacy-cockpit-forbidden');
check(
  'B6e-cockpit-forbidden',
  '旧路由',
  '部门档用户用旧书签请求其他部门：参数保留且页面提示越权',
  '跳转 /operations/portfolio?departmentId=2&includeSub=0，显示「无权查看其他部门的项目」，不白屏',
  `path=${denyPath} search=${denySearch} loaded=${denyLoaded} denyText=${denyText.includes('无权查看其他部门的项目')} len=${denyText.trim().length}`,
  denyPath && denySearch === '?departmentId=2&includeSub=0' && denyLoaded &&
    denyText.includes('无权查看其他部门的项目') && denyText.trim().length > 50
);

// 管理员可切任意部门：旧书签带 departmentId=2 时页首口径切到综合管理室且正常取数
await useCookies(adminLogin.cookies);
await go('/team/cockpit?departmentId=2&includeSub=0');
const ck2Path = await waitPath('/operations/portfolio');
const ck2Loaded = await waitText('本期结论', 15000);
const ck2Text = await bodyText();
await shot('s14-legacy-cockpit-dept2');
check(
  'B6d-cockpit-scope',
  '旧路由',
  '/team/cockpit?departmentId=2 重定向后数据按部门 2 收敛',
  '页首显示「综合管理室」口径并渲染本期结论；综合管理室项目数与 /api/board/departments/2?includeSub=0 一致',
  `path=${ck2Path} loaded=${ck2Loaded} deptName=${ck2Text.includes('综合管理室')} 项目数=${ck2Text.match(/项目数\s+(\d+)/)?.[1]}/${expect.projects2} err=${ck2Text.includes('数据加载失败')}`,
  ck2Path && ck2Loaded && ck2Text.includes('综合管理室') && !ck2Text.includes('数据加载失败') &&
    (expect.projects2 === 0 || Number(ck2Text.match(/项目数\s+(\d+)/)?.[1]) === expect.projects2)
);

/* ================= 5. 待我审批徽标与二级入口 ================= */
await useCookies(luoLogin.cookies);
await go('/operations/approvals');
await waitText('待我审批');
const approvalsLoaded = await waitText('S14-API临时任务', 10000);
await sleep(600);
const badge = await tabBadge('待我审批');
const approvalsText = await bodyText();
const listConsistent = approvalsText.includes('S14-API临时任务') && approvalsText.includes('BAC 100h → 108h') && approvalsText.includes('发起人 陈晨');
await shot('s14-approvals');
check(
  'B9-badge',
  '待我审批',
  '经营页徽标计数与清单一致',
  `徽标=${badgeExpected}，清单含临时任务与他人发起的基线变更`,
  `badge=${badge} expected=${badgeExpected} loaded=${approvalsLoaded} list=${listConsistent} own=${approvalsText.includes('S14-API基线-本人发起')}`,
  badge === badgeExpected && listConsistent
);

await go('/workbench');
await waitText('我的工作');
await sleep(1200);
const wbText = await bodyText();
const secondary = wbText.includes('完整清单见「经营（部门）→ 待我审批」');
await shot('s14-workbench-secondary');
const jump = secondary ? await clickText('完整清单见「经营（部门）→ 待我审批」→') : 'no-target';
const jumpPath = await waitPath('/operations/approvals');
check(
  'B10-workbench',
  '待我审批',
  '工作台二级入口保留并可跳转',
  '显示跳转说明，点击后进入 /operations/approvals',
  `text=${secondary} jump=${jump} path=${jumpPath}`,
  secondary && jump === 'clicked' && jumpPath
);

/* ================= 6. 无 team:view：不取驾驶舱 ================= */
if (boardOnlyLogin) {
  await useCookies(boardOnlyLogin.cookies);
  await go('/operations/portfolio');
  const onlyPath = await waitPath('/operations/portfolio');
  const onlyLoaded = await waitText('项目组合');
  const onlyTabs = await tabLabels();
  const onlyText = await bodyText();
  const cockpitCalls = requestBuf.filter((url) => url.includes('/api/team/cockpit'));
  await shot('s14-boardonly-portfolio');
  check(
    'B11-no-teamview',
    '驾驶舱',
    '无 team:view（仅 board:view）不额外取驾驶舱',
    '项目组合正常渲染，无「本期结论」区块，不请求 /api/team/cockpit，页签仅项目组合',
    `loaded=${onlyLoaded} tabs=${onlyTabs.join('/')} cockpitRequests=${cockpitCalls.length} summary=${onlyText.includes('本期结论')}`,
    onlyPath && onlyLoaded && cockpitCalls.length === 0 && !onlyText.includes('本期结论') &&
      JSON.stringify(onlyTabs) === JSON.stringify(['项目组合'])
  );
} else {
  rec('B11-no-teamview', '驾驶舱', '无 team:view 不取驾驶舱', '创建仅看板账号并验证', '账号创建失败', 'FAIL');
}

/* ================= 7. 沈悦菜单与直连拦截 ================= */
await useCookies(shenLogin.cookies);
await go('/');
await waitText('我的工作');
const shenTop = await topLabels();
const shenExpand = await expandGroup('交付');
await sleep(400);
const shenHrefs = await navHrefs();
await shot('s14-shen-sidebar');
check(
  'B12-shen-menu',
  '菜单',
  '沈悦按权限过滤',
  '无经营（部门）；交付无升级三项；问题/日报/上位机软件可见',
  `labels=${shenTop.join('/')} expand=${shenExpand} delivery=${shenHrefs.filter((h) => h === '/software' || (h || '').startsWith('/upgrade')).join(',')}`,
  !shenTop.includes('经营（部门）') && !shenHrefs.some((h) => h && h.startsWith('/upgrade')) &&
    shenHrefs.includes('/software') && shenHrefs.includes('/issues') && shenHrefs.includes('/daily-reports')
);
await go('/operations/portfolio');
const deniedLoaded = await waitText('没有访问权限', 8000);
const deniedText = await bodyText();
await shot('s14-shen-denied');
check(
  'B13-shen-denied',
  '菜单',
  '无权限直连项目组合不白屏',
  '显示「当前角色没有访问权限」，不出现驾驶舱数据',
  `len=${deniedText.length} loaded=${deniedLoaded} deny=${deniedText.includes('没有访问权限')} blank=${deniedText.trim().length < 30} cockpit=${deniedText.includes('本期结论')}`,
  deniedText.trim().length > 50 && deniedText.includes('没有访问权限') && !deniedText.includes('本期结论')
);

/* ================= 9. S2 进度口径 / 日报覆盖率 / 验收及时率页面走查 ================= */
const s2Lines = [];
const s2Bad = [];
const apiCockpitS2 = await luoLogin.session.req('GET', '/api/team/cockpit?departmentId=1&includeSub=0');
const apiCockpitGlobal = await luoLogin.session.req('GET', '/api/team/cockpit');
const globalWriters = Number(apiCockpitGlobal.json?.management?.reports?.writers ?? -1);
const apiAvgS2 = Number(apiCockpitS2.json?.management?.projects?.averageProgress);
const apiReportsS2 = apiCockpitS2.json?.management?.reports || {};
const apiBoardS2 = await luoLogin.session.req('GET', '/api/board/departments/1?includeSub=0');
const apiWeightedS2 = Number(apiBoardS2.json?.metrics?.progress?.weighted);
const apiCards = (apiBoardS2.json?.lanes || []).flatMap((lane) => lane.items || []);
const targetProject = apiCards.find((item) => item.name === '审批中心消息聚合 2.0') || apiCards[0];
const targetConfirmed = Number(targetProject?.progress?.confirmed ?? -1);

await useCookies(luoLogin.cookies);
await go('/operations/portfolio?departmentId=1&includeSub=0');
const s2PfLoaded = await waitText('本期结论', 15000);
await sleep(900);
const s2PfText = await bodyText();
const cockAvgShown = new RegExp(`平均确认进度\\s*${apiAvgS2}%`).test(s2PfText);
const boardWeightedShown = new RegExp(`平均确认进度\\s*${apiWeightedS2}%`).test(s2PfText);
const cardConfirmedShown = new RegExp(`确认\\s*${targetConfirmed}%`).test(s2PfText);
for (const name of fs.readdirSync(DOWNLOADS)) fs.rmSync(`${DOWNLOADS}/${name}`, { force: true });
const s2CsvClick = await clickText('导出指标 CSV');
let s2CsvFile = '';
for (let i = 0; i < 40; i++) {
  const files = fs.readdirSync(DOWNLOADS).filter((n) => n.endsWith('.csv'));
  if (files.length) {
    s2CsvFile = `${DOWNLOADS}/${files[0]}`;
    break;
  }
  await sleep(250);
}
const s2CsvMap = s2CsvFile ? parseCsvMap(s2CsvFile) : {};
const csvAvgOk = s2CsvMap['平均确认进度'] === `${apiAvgS2}%`;
const csvReportsOk =
  s2CsvMap['今日已交 / 应交日报'] === `${apiReportsS2.submitted}/${apiReportsS2.writers}` &&
  String(s2CsvMap['今日未交日报人数']) === String((apiReportsS2.missing || []).length);
await shot('s2-portfolio-progress');
check(
  'B15-progress-portfolio',
  '进度口径',
  '项目组合页驾驶舱/看板/卡片/CSV 的进度口径一致',
  `驾驶舱平均确认进度=${apiAvgS2}%、看板加权=${apiWeightedS2}%、项目「${targetProject?.name}」卡片确认=${targetConfirmed}%；导出指标 CSV 的「平均确认进度」= 驾驶舱值，今日已交/应交 = ${apiReportsS2.submitted}/${apiReportsS2.writers}`,
  `loaded=${s2PfLoaded} 驾驶舱=${cockAvgShown} 看板=${boardWeightedShown} 卡片=${cardConfirmedShown} csvClick=${s2CsvClick} csvAvg=${s2CsvMap['平均确认进度']} csvReports=${s2CsvMap['今日已交 / 应交日报']}/${s2CsvMap['今日未交日报人数']}`,
  s2PfLoaded && cockAvgShown && boardWeightedShown && cardConfirmedShown && s2CsvClick === 'clicked' && csvAvgOk && csvReportsOk
);

await go(`/projects/${targetProject.id}`);
const detailLoadedS2 = await waitText(targetProject.name, 20000);
await sleep(1400);
const detailTextS2 = await bodyText();
const apiDetailS2 = await luoLogin.session.req('GET', `/api/projects/${targetProject.id}`);
const apiDetailExpected = Number(apiDetailS2.json?.summary?.progress?.expected ?? -1);
const apiDetailConfirmed = Number(apiDetailS2.json?.summary?.progress?.confirmed ?? -1);
const detailConfirmedMatch = detailTextS2.match(/确认进度\s*(\d+)%/);
const detailConfirmed = detailConfirmedMatch ? Number(detailConfirmedMatch[1]) : -1;
const detailPlanShown = new RegExp(`计划\\s*${apiDetailExpected}%`).test(detailTextS2);
await shot('s2-project-detail-progress');
check(
  'B16-progress-detail',
  '进度口径',
  '项目详情确认进度与看板卡片一致',
  `详情「确认进度」= 看板卡片 ${targetConfirmed}%，且与详情接口 summary.progress.confirmed=${apiDetailConfirmed} 同值；「计划 ${apiDetailExpected}%」可见`,
  `loaded=${detailLoadedS2} 详情页=${detailConfirmed} 接口=${apiDetailConfirmed} 卡片=${targetConfirmed} 计划=${detailPlanShown}`,
  detailLoadedS2 && detailConfirmed === targetConfirmed && detailConfirmed === apiDetailConfirmed && detailPlanShown
);

await go('/operations/health?departmentId=1&includeSub=0');
const healthLoadedS2 = await waitText('团队健康矩阵', 20000);
await sleep(1200);
const healthRowS2 = await evalJs(`(() => {
  const btn = [...document.querySelectorAll('button')].find((node) => node.innerText.includes(${JSON.stringify(targetProject.name)}));
  if (!btn) return null;
  const em = [...btn.querySelectorAll('em')].find((node) => /%$/.test(node.innerText.trim()));
  return { text: btn.innerText.replace(/\\s+/g, ' ').trim(), progress: em ? em.innerText.trim() : '', title: em ? em.getAttribute('title') || '' : '' };
})()`);
const healthTextS2 = await bodyText();
const dqPanelOk =
  healthTextS2.includes('行内进度为叶子任务 BAC 加权确认进度') &&
  healthTextS2.includes('不是当天') &&
  !healthTextS2.includes('同一分母') &&
  /验收及时率[\s\S]{0,60}?33\.3%/.test(healthTextS2) &&
  healthTextS2.includes('已决 3') &&
  healthTextS2.includes('超时待审 1');
await shot('s2-health-progress');
check(
  'B17-progress-health',
  '进度口径',
  '健康矩阵进度说明与数据质量窗口文案一致',
  `项目「${targetProject.name}」健康矩阵进度=${targetConfirmed}%，面板注明「行内进度为叶子任务 BAC 加权确认进度」；数据质量明示「近 5 个工作日（不是当天）」并出现 33.3%、已决 3、超时待审 1；不再出现「同一分母」`,
  `loaded=${healthLoadedS2} row=${healthRowS2 ? healthRowS2.text : '(未找到)'} progress=${healthRowS2?.progress} dq=${dqPanelOk} 同一分母=${healthTextS2.includes('同一分母')}`,
  healthLoadedS2 && healthRowS2?.progress === `${targetConfirmed}%` && dqPanelOk
);

const apiDailyGlobal = await luoLogin.session.req('GET', '/api/daily-reports');
const apiDailyCoverage = apiDailyGlobal.json?.coverage || {};
await go('/daily-reports');
const reportsLoadedS2 = await waitText('今日待提交', 15000);
await sleep(900);
const reportsTextS2 = await bodyText();
const reportsNumbersOk =
  reportsTextS2.includes(`当天应报 ${apiDailyCoverage.expected} 人`) &&
  new RegExp(`今日待提交[\\s\\S]{0,80}?${(apiDailyCoverage.missingNames || []).length}`).test(reportsTextS2) &&
  reportsTextS2.includes('统计时间窗可能不同') &&
  !reportsTextS2.includes('同一分母');
await shot('s2-daily-reports-coverage');
check(
  'B18-coverage-reports',
  '日报口径',
  '日报中心应报人数与未交/待提交与驾驶舱同源',
  `当天应报 ${apiDailyCoverage.expected} 人（当前账号范围 dailyScope，与 /api/team/cockpit 的 writers 同值）、今日待提交 ${(apiDailyCoverage.missingNames || []).length} 人；文案写明当天窗口与「统计时间窗可能不同」，不再出现「同一分母」`,
  `loaded=${reportsLoadedS2} 当天应报=${reportsTextS2.match(/当天应报\s*(\d+)\s*人/)?.[1]} 待提交块=${(reportsTextS2.match(/今日待提交[^\n]*/) || [''])[0]} 窗口说明=${reportsTextS2.includes('统计时间窗可能不同')} 同一分母=${reportsTextS2.includes('同一分母')}`,
  reportsLoadedS2 && reportsNumbersOk && Number(apiDailyCoverage.expected) === globalWriters
);

await go('/operations/people?departmentId=1&includeSub=0');
const peopleLoadedS2 = await waitText('人员与报表', 15000);
await sleep(900);
const peopleTextS2 = await bodyText();
const peopleCountS2 = peopleTextS2.match(/当天应报人数\s*(\d+)/);
const peopleOk =
  Number(peopleCountS2?.[1]) === apiReportsS2.writers &&
  peopleTextS2.includes('启用账号且参与进行中项目') &&
  peopleTextS2.includes('（当天）') &&
  peopleTextS2.includes('当天覆盖率');
await shot('s2-people-coverage');
check(
  'B19-coverage-people',
  '日报口径',
  '人员与报表默认当天窗口且应报人数与驾驶舱/日报中心相等',
  `当天应报人数=${apiReportsS2.writers}，页头标注「（当天）」、卡片名含「当天覆盖率」，卡片注明「启用账号且参与进行中项目」`,
  `loaded=${peopleLoadedS2} 当天应报人数=${peopleCountS2?.[1]} 当天标注=${peopleTextS2.includes('（当天）')} 覆盖率字段=${peopleTextS2.includes('当天覆盖率')} hint=${peopleTextS2.includes('启用账号且参与进行中项目')}`,
  peopleLoadedS2 && peopleOk
);

/* ================= 10. S2.2 看板指标 CSV 与页面逐项一致 ================= */
await go('/operations/portfolio?departmentId=1&includeSub=0');
const boardLoadedS2 = await waitText('项目组合', 15000);
await sleep(900);
const boardTextS2 = await bodyText();
const pageOrder = ['项目数', '按期率', '红灯项目', '里程碑达成率', '点检覆盖率', '未闭环 Issue', '平均确认进度', '验收积压', '任务风险', '周状态覆盖率'];
const pageIndexes = pageOrder.map((label) => boardTextS2.indexOf(label));
const pageOrderOk = pageIndexes.every((idx, i) => idx >= 0 && (i === 0 || idx > pageIndexes[i - 1]));
const noActiveLabel = !boardTextS2.includes('活跃项目');
const pageCsvText = await evalJs(`(async () => {
  const a = [...document.querySelectorAll('a')].find((node) => node.innerText.trim() === '导出指标');
  if (!a) return '';
  const res = await fetch(a.href, { credentials: 'include' });
  return await res.text();
})()`);
const pageCsvLines = pageCsvText.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
const pageCsvHeaderIdx = pageCsvLines.findIndex((line) => line.startsWith('指标键,'));
const pageCsvRows = pageCsvHeaderIdx >= 0
  ? pageCsvLines.slice(pageCsvHeaderIdx + 1).map((line) => line.split(','))
  : [];
const boardMetricsS2 = apiBoardS2.json?.metrics || {};
const pctS2 = (value) => (value === null || value === undefined ? '—' : `${Math.round(Number(value) * 100)}%`);
const boardExpected = {
  项目数: String(boardMetricsS2.projects?.total),
  按期率: pctS2(boardMetricsS2.onTimeRate),
  红灯项目: String(boardMetricsS2.risk?.red),
  里程碑达成率: pctS2(boardMetricsS2.milestones?.rate),
  点检覆盖率: pctS2(boardMetricsS2.checkins?.coverage),
  '未闭环 Issue': String(boardMetricsS2.issues?.active),
  平均确认进度: `${boardMetricsS2.progress?.weighted}%`,
  验收积压: String(boardMetricsS2.acceptance?.pending),
  任务风险: String(Number(boardMetricsS2.tasks?.overdue || 0) + Number(boardMetricsS2.tasks?.blocked || 0)),
  周状态覆盖率: pctS2(boardMetricsS2.statusUpdate?.coverage)
};
const pageCsvLabels = pageCsvRows.map((cols) => cols[1]);
const pageCsvValueBad = pageCsvRows
  .filter((cols) => boardExpected[cols[1]] !== undefined && cols[2] !== boardExpected[cols[1]])
  .map((cols) => `${cols[1]}:${cols[2]}≠${boardExpected[cols[1]]}`);
const pageCsvPercentBad = pageCsvRows
  .filter((cols) => ['按期率', '里程碑达成率', '点检覆盖率', '周状态覆盖率'].includes(cols[1]) && cols[2] !== '—' && !/^\d+%$/.test(cols[2]))
  .map((cols) => `${cols[1]}:${cols[2]}`);
await shot('s2-board-csv');
check(
  'B20-board-csv',
  'CSV',
  '看板指标 CSV（页面入口）列名/顺序/取值与页面一致',
  `页面 10 张指标卡按序渲染；「导出指标」下载的 CSV 同序同名，取值等于 /api/board/departments/1，无「活跃项目」列，百分比为 数字%`,
  `loaded=${boardLoadedS2} 页面顺序=${pageOrderOk} 无活跃项目=${noActiveLabel} CSV=${pageCsvLabels.join('/')} 取值不符=${pageCsvValueBad.join('、') || '无'} 百分比异常=${pageCsvPercentBad.join('、') || '无'}`,
  boardLoadedS2 && pageOrderOk && noActiveLabel &&
    JSON.stringify(pageCsvLabels) === JSON.stringify(pageOrder) &&
    pageCsvValueBad.length === 0 && pageCsvPercentBad.length === 0
);

/* ================= 11. 近 N 天窗口字段名与后端区间口径 ================= */
const todayStrS2 = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const fromStrS2 = (() => {
  const d = new Date(`${todayStrS2}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 13);
  return d.toISOString().slice(0, 10);
})();
await go('/operations/people?departmentId=1&includeSub=0');
await waitText('人员与报表', 15000);
await sleep(800);
const dateInputCount = await evalJs(`document.querySelectorAll('input[type="date"]').length`);
const setRangeResult = await evalJs(`(() => {
  const inputs = [...document.querySelectorAll('input[type="date"]')];
  if (inputs.length < 2) return 'no-inputs';
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(inputs[0]), 'value').set;
  setter.call(inputs[0], ${JSON.stringify(fromStrS2)});
  inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
  inputs[0].dispatchEvent(new Event('change', { bubbles: true }));
  return inputs[0].value + '>' + inputs[1].value;
})()`);
await sleep(1600);
const text14S2 = await bodyText();
const api14 = await luoLogin.session.req(
  'GET',
  `/api/daily-reports/department-summary?departmentId=1&includeSub=0&from=${fromStrS2}&to=${todayStrS2}`
);
const label14People = Number(text14S2.match(/近14天应报人数\s*(\d+)/)?.[1] ?? -1);
const windowLabelOk =
  text14S2.includes('近14天应报人数') &&
  text14S2.includes('近14天覆盖率') &&
  text14S2.includes('（近14天）');
await shot('s2-people-window-14d');
check(
  'B21-window-label',
  '覆盖率窗口',
  '人员与报表选择近 14 天时字段名与后端区间口径一致',
  `日期改为 ${fromStrS2}~${todayStrS2} 后：字段名显示「近14天应报人数 / 近14天覆盖率」，页头标注「（近14天）」，应报人数=${api14.json?.summary?.people}、应报人次=${api14.json?.summary?.expectedDays}`,
  `dateInputs=${dateInputCount} set=${setRangeResult} 字段名=${windowLabelOk} 人数=${label14People}/${api14.json?.summary?.people} 人次=${api14.json?.summary?.expectedDays}`,
  dateInputCount >= 2 &&
    typeof setRangeResult === 'string' &&
    setRangeResult.startsWith(fromStrS2) &&
    windowLabelOk &&
    label14People === Number(api14.json?.summary?.people) &&
    Number(api14.json?.summary?.expectedDays) > Number(api14.json?.summary?.people)
);

/* ================= 12. S3：软件深链 / 项目视图命名 / 部门周报入口 / 口径卡 ================= */
const deepName = '审批中心消息聚合 2.0';
await useCookies(luoLogin.cookies);
await go(`/software?project=4&projectName=${encodeURIComponent(deepName)}`);
const softLoaded = await waitText(`项目：${deepName}`, 15000);
await sleep(900);
const softText = await bodyText();
const softUrl = await evalJs('location.search');
const softChipOk = softText.includes(`项目：${deepName}`);
const softRows = await evalJs(`document.querySelectorAll('tbody tr').length`);
await shot('s3-software-deeplink');
const clearedClick = await evalJs(`(() => {
  const btn = document.querySelector('[aria-label="清除项目筛选"]');
  if (!btn) return false;
  btn.click();
  return true;
})()`);
await sleep(1000);
const clearedUrl = await evalJs('location.search');
const clearedText = await bodyText();
check(
  'B22-software-deeplink',
  '深链',
  '/software?project=&projectName= 过滤与清除正确',
  `URL 带 project=4 与 projectName；页面出现「项目：${deepName}」筛选条并按项目过滤；点击「清除项目筛选」后两个参数都被移除、筛选条消失`,
  `loaded=${softLoaded} url=${softUrl} chip=${softChipOk} rows=${softRows} clear=${clearedClick} clearedUrl=${clearedUrl} chipGone=${!clearedText.includes(`项目：${deepName}`)}`,
  softLoaded &&
    softUrl.includes('project=4') &&
    softUrl.includes(`projectName=${encodeURIComponent(deepName)}`) &&
    softChipOk &&
    clearedClick === true &&
    !clearedUrl.includes('project=') &&
    !clearedUrl.includes('projectName=') &&
    !clearedText.includes(`项目：${deepName}`)
);

await go('/projects?view=board');
const projectBoardLoaded = await waitText('项目视图', 15000);
await sleep(1000);
const projectSwitch = await evalJs(`(() => {
  const group = document.querySelector('[aria-label="切换列表或视图"]');
  return group ? [...group.querySelectorAll('button,a')].map((node) => node.innerText.trim().replace(/\\s+/g, '')) : [];
})()`);
const projectBoardText = await bodyText();
await shot('s3-projects-board');
check(
  'B23-project-board-name',
  '命名',
  '项目页视图切换使用「项目视图」而非「看板」',
  '切换组 aria-label=切换列表或视图，两个选项为「列表」「项目视图」；页面不再出现「 看板」选项',
  `loaded=${projectBoardLoaded} options=${projectSwitch.join('/')} 含看板=${projectSwitch.some((label) => label.includes('看板'))}`,
  projectBoardLoaded &&
    projectSwitch.length === 2 &&
    projectSwitch[0].includes('列表') &&
    projectSwitch[1].includes('项目视图') &&
    !projectSwitch.some((label) => label.includes('看板'))
);

await go('/reports/weekly');
const weeklyLoaded = await waitText('周报', 15000);
await sleep(900);
const weeklyTabLabels = await evalJs(`[...document.querySelectorAll('button')].map((node) => node.innerText.trim()).filter((text) => text === '部门周报')`);
await go('/operations/people?departmentId=1&includeSub=0');
const peopleWeeklyLoaded = await waitText('部门周报', 15000);
await sleep(700);
const weeklyTabClick = await evalJs(`(() => {
  const btn = [...document.querySelectorAll('button')].find((node) => node.innerText.trim() === '部门周报');
  if (!btn) return false;
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    btn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  }
  return true;
})()`);
await sleep(1600);
const peopleWeeklyText = await bodyText();
const peopleWeeklyUrl = await evalJs('location.search');
await shot('s3-people-weekly-tab');
check(
  'B24-weekly-entry',
  '入口',
  '部门周报只在「人员与报表」提供一个入口',
  '周报页没有「部门周报」页签；人员与报表有「部门周报」页签，点击后进入部门周报视图（出现「非草稿周报只读」列表，无 403）',
  `weeklyLoaded=${weeklyLoaded} 周报页部门页签=${weeklyTabLabels.length}；人员页 loaded=${peopleWeeklyLoaded} click=${weeklyTabClick} url=${peopleWeeklyUrl} 周报正文=${peopleWeeklyText.includes('非草稿周报只读')} 403=${peopleWeeklyText.includes('WEEKLY_FORBIDDEN')}`,
  weeklyLoaded &&
    weeklyTabLabels.length === 0 &&
    peopleWeeklyLoaded &&
    weeklyTabClick === true &&
    peopleWeeklyText.includes('非草稿周报只读') &&
    !peopleWeeklyText.includes('WEEKLY_FORBIDDEN')
);

await go('/software');
const softwareLoaded = await waitText('已生效', 15000);
await sleep(900);
const softwareText = await bodyText();
const softwareTabs = await evalJs(`[...document.querySelectorAll('button')].map((node) => node.innerText.trim()).filter((text) => text.includes('待生效') || text.includes('已生效'))`);
await shot('s3-software-status');
check(
  'B25-software-status',
  '文案',
  '软件页版本状态使用「待生效/已生效」',
  '页签/状态文案出现「待生效」与「已生效」',
  `loaded=${softwareLoaded} tabs=${softwareTabs.join('/')} 文本待生效=${softwareText.includes('待生效')} 文本已生效=${softwareText.includes('已生效')}`,
  softwareLoaded &&
    softwareTabs.some((text) => text.includes('待生效')) &&
    softwareTabs.some((text) => text.includes('已生效'))
);

await go('/operations/portfolio?departmentId=1&includeSub=0');
const infoLoaded = await waitText('项目组合', 15000);
await sleep(900);
const infoSummary = await evalJs(`document.querySelectorAll('summary').length`);
const infoClick = await evalJs(`(() => {
  const node = [...document.querySelectorAll('summary')].find((item) => item.innerText.includes('ⓘ'));
  if (!node) return false;
  node.click();
  return true;
})()`);
await sleep(500);
const infoOpened = await evalJs(`[...document.querySelectorAll('details[open] summary')].some((node) => node.innerText.includes('ⓘ'))`);
const infoExpandedText = await bodyText();
await shot('s3-metriccard-info');
check(
  'B26-metriccard-info',
  '口径卡',
  '共享 MetricCard 的 ⓘ 口径可展开阅读',
  '看板指标卡存在「ⓘ 口径」summary，点击后 details 展开并显示「BAC 加权确认进度」口径说明（不依赖原生 title）',
  `loaded=${infoLoaded} summaries=${infoSummary} click=${infoClick} open=${infoOpened} 说明可见=${infoExpandedText.includes('BAC 加权确认进度')}`,
  infoLoaded && infoSummary > 0 && infoClick === true && infoOpened && infoExpandedText.includes('BAC 加权确认进度')
);

const luoNavText = await evalJs(`(() => {
  const nav = document.querySelector('aside nav');
  return nav ? nav.innerText : '';
})()`);
await useCookies(zhouLogin.cookies);
await go('/workbench');
await waitText('工作台', 15000);
await sleep(800);
const zhouNavText = await evalJs(`(() => {
  const nav = document.querySelector('aside nav');
  return nav ? nav.innerText : '';
})()`);
await go('/reviews');
const reviewsLoaded = await waitText('日报审阅', 15000);
await sleep(800);
const reviewsUrl = await pathname();
const reviewsText = await bodyText();
await shot('s32-reviews-developer');
check(
  'B27-reviews-menu',
  '菜单',
  '日报审阅入口与路由守卫同键，开发/测试岗位同样可进',
  '部门负责人（罗川）侧栏含「日报审阅」；开发工程师（周扬，project:task）侧栏同样含；周扬直接打开 /reviews 守卫不拦（URL 停在 /reviews，页面渲染而非 403）',
  `罗川含=${luoNavText.includes('日报审阅')} 周扬含=${zhouNavText.includes('日报审阅')}；周扬 /reviews url=${reviewsUrl} loaded=${reviewsLoaded} 403=${reviewsText.includes('无权限') || reviewsText.includes('403')}`,
  luoNavText.includes('日报审阅') &&
    zhouNavText.includes('日报审阅') &&
    reviewsLoaded &&
    reviewsUrl === '/reviews' &&
    !reviewsText.includes('无权限')
);

/* ---------- S3.2：立项审批驳回横幅与重新提交按钮 ---------- */
const fixture = JSON.parse(fs.readFileSync(`${OUT}/browser-fixture.json`, 'utf8'));
await useCookies(luoLogin.cookies);
await go(`/projects/${fixture.projectId}`);
const initiationLoaded = await waitText('立项审批', 20000);
await sleep(800);
const initiationText = await bodyText();
const resubmitBtn = await evalJs(`(() => {
  const node = [...document.querySelectorAll('button')].find((item) => item.innerText.includes('重新提交立项审批'));
  if (!node) return false;
  node.click();
  return true;
})()`);
const initiationRunning = await waitText('立项审批中', 20000);
await sleep(500);
const initiationAfter = await bodyText();
await shot('s32-initiation-banner');
check(
  'B28-initiation',
  '立项审批',
  '项目详情展示立项驳回横幅，负责人可一键重新提交',
  '驳回项目详情出现「立项审批已驳回：预算不足…」横幅与「重新提交立项审批」按钮；点击后横幅转为「立项审批中」并列出审批节点',
  `fixture=${fixture.projectId} loaded=${initiationLoaded} 驳回文案=${initiationText.includes('立项审批已驳回')} 按钮=${resubmitBtn} 转为审批中=${initiationRunning} 节点文案=${/立项审批中：/.test(initiationAfter)}`,
  initiationLoaded &&
    initiationText.includes('立项审批已驳回') &&
    resubmitBtn === true &&
    initiationRunning
);

/* ---------- S3.1：驾驶舱「项目视图」落到看板视图 ---------- */
await go('/operations/portfolio?departmentId=1&includeSub=0');
const portfolioLoaded = await waitText('项目组合', 15000);
await sleep(900);
const clickProjectView = await evalJs(`(() => {
  const node = [...document.querySelectorAll('button, a')].find((item) => item.innerText.trim() === '项目视图');
  if (!node) return false;
  node.click();
  return true;
})()`);
const projectsPath = await waitPath('/projects', 12000);
await sleep(1400);
const projectsSearch = await search();
const boardSections = await evalJs(`document.querySelectorAll('section[aria-label*="个"]').length`);
await shot('s32-projects-board');
check(
  'B29-project-view',
  '项目视图',
  '驾驶舱与工作台的「项目视图」直接打开看板视图',
  '点击驾驶舱「项目视图」跳到 /projects?view=board，页面渲染看板分组（section[aria-label] 数量 > 0）',
  `portfolio loaded=${portfolioLoaded} click=${clickProjectView} path=${projectsPath} search=${projectsSearch} 看板分组=${boardSections}`,
  portfolioLoaded && clickProjectView === true && projectsPath && projectsSearch.includes('view=board') && boardSections > 0
);

/* ---------- S3.1：旧 ?scope=department 周报页的只读提示与经营入口 ---------- */
await go('/reports/weekly?scope=department');
const legacyWeeklyLoaded = await waitText('周报', 15000);
await sleep(900);
const legacyWeeklyText = await bodyText();
const toOperations = await evalJs(`(() => {
  const node = [...document.querySelectorAll('a')].find((item) => item.innerText.includes('前往「经营（部门）· 人员与报表」'));
  if (!node) return false;
  node.click();
  return true;
})()`);
const operationsPath = await waitPath('/operations/people', 12000);
const operationsSearch = await search();
await shot('s32-weekly-legacy-notice');
check(
  'B30-weekly-legacy',
  '入口',
  '旧部门周报链接保留只读提示并给出经营入口，落到人员与报表的周报页签',
  '/reports/weekly?scope=department 出现「视图只读」提示与「前往『经营（部门）· 人员与报表』」链接，点击后进入 /operations/people?view=weekly',
  `loaded=${legacyWeeklyLoaded} 只读提示=${legacyWeeklyText.includes('视图只读')} 链接文案=${legacyWeeklyText.includes('前往「经营（部门）· 人员与报表」')} 点击=${toOperations} 落地=${operationsPath} search=${operationsSearch}`,
  legacyWeeklyLoaded &&
    legacyWeeklyText.includes('视图只读') &&
    legacyWeeklyText.includes('前往「经营（部门）· 人员与报表」') &&
    toOperations === true &&
    operationsPath === true &&
    operationsSearch.includes('view=weekly')
);

/* ================= S3.5：项目详情白屏修复（1440 / 390） ================= */
const setViewport = (width, height) =>
  client.send(
    'Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 1, mobile: width < 600 },
    sessionId
  );
await useCookies(adminLogin.cookies);
const projectsRes = await adminLogin.session.req('GET', '/api/projects');
const projectRows = (projectsRes.json?.projects || projectsRes.json?.items || [])
  .map((row) => ({ id: Number(row.id), name: row.name }))
  .filter((row) => row.id > 0);
if (!projectRows.length) projectRows.push({ id: 1, name: '官网品牌升级' });
const detailAtViewport = async (width, height) => {
  await setViewport(width, height);
  const rows = [];
  for (const project of projectRows) {
    await go(`/projects/${project.id}`);
    await waitText(project.name, 15000);
    await sleep(700);
    const len = await evalJs('document.body.innerText.length');
    const hookErrors = consoleErrors().filter((item) => /React #310|more hooks than/i.test(item.text || ''));
    rows.push({ id: project.id, name: project.name, len, hooks: hookErrors.length });
  }
  return rows;
};
const rows1440 = await detailAtViewport(1440, 900);
await shot('s35-detail-1440');
await go(`/projects/${projectRows[0].id}`);
await setViewport(1440, 900);
await waitText(projectRows[0].name, 15000);
await sleep(700);
await shot('s35-detail-1440-page');
const rows390 = await detailAtViewport(390, 844);
await shot('s35-detail-390');
await go(`/projects/${projectRows[0].id}`);
await setViewport(390, 844);
await waitText(projectRows[0].name, 15000);
await sleep(700);
await shot('s35-detail-390-page');
await client.send('Emulation.clearDeviceMetricsOverride', {}, sessionId);
const viewportOk = (rows) => rows.length > 0 && rows.every((row) => row.len > 200 && row.hooks === 0);
check(
  'B31-detail-1440',
  '详情页',
  '1440 视口下任意项目详情页正常渲染，无 React #310',
  `遍历 ${projectRows.length} 个项目详情：body 文本长度 > 200 且控制台无 React #310/more hooks 异常`,
  `项目=${rows1440.map((row) => `${row.id}:${row.len}/${row.hooks}`).join(' ')}`,
  viewportOk(rows1440)
);
check(
  'B32-detail-390',
  '详情页',
  '390 视口下任意项目详情页正常渲染，无 React #310',
  `遍历 ${projectRows.length} 个项目详情：body 文本长度 > 200 且控制台无 React #310/more hooks 异常`,
  `项目=${rows390.map((row) => `${row.id}:${row.len}/${row.hooks}`).join(' ')}`,
  viewportOk(rows390)
);

/* ================= S3.5：无项目发布单文案 ================= */
const fx = JSON.parse(fs.readFileSync(`${OUT}/browser-fixture.json`, 'utf8'));
await useCookies(adminLogin.cookies);
await go(`/upgrade/releases/${fx.noProjectReleaseId}`);
const noProjectLoaded = await waitText('平台通用软件（无项目）', 20000);
await sleep(600);
const noProjectText = await bodyText();
const releaseProjectLabel = await evalJs(`(() => {
  const dt = [...document.querySelectorAll('dt')].find((node) => node.innerText.trim() === '项目');
  return dt && dt.nextElementSibling ? dt.nextElementSibling.innerText.trim() : '';
})()`);
await shot('s35-release-no-project');
check(
  'B33-release-no-project',
  '文案',
  '无项目归属的发布单详情「项目」字段显示「平台通用软件（无项目）」',
  `发布单 #${fx.noProjectReleaseId} 详情「项目」字段值为「平台通用软件（无项目）」（不再显示「未关联项目」）；门禁说明里保留的「未关联项目，按版本级门禁放行」属说明文案，不影响该字段口径`,
  `loaded=${noProjectLoaded} 项目字段=${releaseProjectLabel} 新文案=${noProjectText.includes('平台通用软件（无项目）')}`,
  fx.noProjectReleaseId > 0 &&
    noProjectLoaded &&
    releaseProjectLabel === '平台通用软件（无项目）'
);

/* ================= S3.5：/reviews 审阅按钮按决策权显示 ================= */
const reviewButtons = () =>
  evalJs(`[...document.querySelectorAll('button')].filter((node) => {
    const text = node.innerText.trim();
    return text === '通过' || text.includes('正常条目全部通过');
  }).length`);
// S3.8 取证缺口修复：补 dailyReportProjects 映射，让今日日报进入审阅分组
const todayStr = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const reviewReports = [];
{
  const db = new DatabaseSync(`${DATA}/pms.db`, { readOnly: true });
  try {
    reviewReports.push(
      ...db.prepare("SELECT id FROM dailyReports WHERE reportDate = ? AND status = 'submitted'").all(todayStr)
    );
  } finally {
    db.close();
  }
}
for (const report of reviewReports) {
  runRow(
    'INSERT INTO dailyReportProjects (reportId, projectId) SELECT ?, 1 WHERE NOT EXISTS (SELECT 1 FROM dailyReportProjects WHERE reportId = ? AND projectId = 1)',
    report.id,
    report.id
  );
  // S3.8：日报正文可见范围按「本人/项目负责人/全局档」收敛，部门经理只看得到自己的日报；
  // 为了让审阅按钮能在浏览器端取证，把当天这份样本报给罗川本人
  runRow("UPDATE dailyReports SET author = '罗川' WHERE id = ?", report.id);
  runRow("UPDATE dailyReportItems SET entryStatus = 'in_progress' WHERE reportId = ?", report.id);
}
await useCookies(luoLogin.cookies);
await go('/reviews');
const waitPendingItems = async (ms = 12000) => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const text = await bodyText().catch(() => '');
    if (/待审\s*[1-9]/.test(text)) return true;
    await sleep(300);
  }
  return false;
};
const luoReviewLoaded = await waitText('日报审阅', 15000);
const luoPendingLoaded = await waitPendingItems();
await sleep(600);
const luoReviewButtons = await reviewButtons();
const luoReviewText = await bodyText();
await shot('s35-reviews-project-task');
// 造一个只有日报查看权（daily:viewDept）、没有 project:task 的角色，验证「看得到但不能审」
const reviewStamp = String(Date.now()).slice(-6);
const viewOnlyRole = await adminLogin.session.req('POST', '/api/system/roles', {
  key: `s35-review-view-${reviewStamp}`,
  label: `S35只读审阅${reviewStamp}`,
  dataScope: 'department',
  permissions: ['daily:viewDept']
});
const viewOnlyRoleId = viewOnlyRole.json?.role?.id;
const viewOnlyName = `S35只读审阅${reviewStamp}`;
const viewOnlyUser = viewOnlyRoleId
  ? await adminLogin.session.req('POST', '/api/system/users', {
      name: viewOnlyName,
      roleId: viewOnlyRoleId,
      departmentId: 1
    })
  : { status: 0, json: {} };
let viewOnlyLogin = null;
if (viewOnlyUser.status === 201 && viewOnlyUser.json?.initialPassword) {
  viewOnlyLogin = await login(viewOnlyName, {
    username: viewOnlyUser.json.user.username,
    password: viewOnlyUser.json.initialPassword
  });
}
if (viewOnlyLogin) await useCookies(viewOnlyLogin.cookies);
await go('/reviews');
const viewOnlyLoaded = await waitText('日报审阅', 15000);
await waitText('待审', 15000);
await sleep(900);
const viewOnlyButtons = await reviewButtons();
await shot('s35-reviews-view-only');
check(
  'B34-reviews-actions',
  '权限',
  '/reviews 审阅按钮按 project:task 或项目负责人显示，只有查看权不显示',
  '部门负责人（罗川，project:task）在当日待审条目上看到「通过」按钮；仅有 daily:viewDept 的自定义角色能进入并看到页面，但没有审阅按钮',
  `罗川 loaded=${luoReviewLoaded} 待审到达=${luoPendingLoaded} 通过按钮=${luoReviewButtons} 待审区=${/待审\s*\d+/.test(luoReviewText)}；只读审阅 loaded=${viewOnlyLoaded} 通过按钮=${viewOnlyButtons}`
      + `；账号=${viewOnlyUser.status === 201 ? '已创建' : viewOnlyUser.status}`,
  luoReviewLoaded && luoPendingLoaded && luoReviewButtons > 0 && Boolean(viewOnlyLogin) && viewOnlyLoaded && viewOnlyButtons === 0
);
// S3.8：全局档只读账号能看到审阅条目，但因无 project:task / 非负责人仍不能审
const allScopeRole = await adminLogin.session.req('POST', '/api/system/roles', {
  key: `s38-review-all-${reviewStamp}`,
  label: `S38全局只读审阅${reviewStamp}`,
  dataScope: 'all',
  permissions: ['daily:viewAll', 'workbench:view']
});
const allScopeRoleId = allScopeRole.json?.role?.id;
const allScopeName = `S38全局只读审阅${reviewStamp}`;
const allScopeUser = allScopeRoleId
  ? await adminLogin.session.req('POST', '/api/system/users', {
      name: allScopeName,
      roleId: allScopeRoleId,
      departmentId: 1
    })
  : { status: 0, json: {} };
let allScopeLogin = null;
if (allScopeUser.status === 201 && allScopeUser.json?.initialPassword) {
  allScopeLogin = await login(allScopeName, {
    username: allScopeUser.json.user.username,
    password: allScopeUser.json.initialPassword
  });
}
if (allScopeLogin) await useCookies(allScopeLogin.cookies);
await go('/reviews');
const allScopeLoaded = await waitText('日报审阅', 15000);
const allScopePendingLoaded = await waitPendingItems();
await sleep(600);
const allScopeButtons = await reviewButtons();
const allScopeText = await bodyText();
await shot('s38-reviews-all-scope');
check(
  'B34b-reviews-all-scope-readonly',
  '权限',
  '全局只读账号能看到审阅条目但不能审阅（无 project:task 且非负责人）',
  'dataScope=all + daily:viewAll 的自定义账号进入 /reviews 能看到当日待审条目（待审数字 > 0），但没有「通过」类按钮',
  `账号=${allScopeUser.status === 201 ? '已创建' : allScopeUser.status} loaded=${allScopeLoaded} 待审到达=${allScopePendingLoaded} 待审=${(allScopeText.match(/待审\s*(\d+)/) || [])[1] || '0'} 通过按钮=${allScopeButtons}`,
  allScopeUser.status === 201 &&
    Boolean(allScopeLogin) &&
    allScopeLoaded &&
    allScopePendingLoaded &&
    /待审\s*[1-9]/.test(allScopeText) &&
    allScopeButtons === 0
);

/* ================= S3.5：重提按钮只在规划中显示 ================= */
await useCookies(luoLogin.cookies);
await go(`/projects/${fx.lockingProjectId}`);
const lockingLoaded = await waitText('立项审批', 20000);
await sleep(800);
const lockingText = await bodyText();
const lockingButton = await evalJs(
  `[...document.querySelectorAll('button')].some((node) => node.innerText.includes('重新提交立项审批'))`
);
await shot('s35-initiation-locking');
check(
  'B35-initiation-planning-only',
  '立项审批',
  '项目离开规划中后仍展示驳回横幅，但不再显示「重新提交立项审批」',
  `已启动（in_progress）且立项被驳回的项目详情出现「立项审批已驳回」横幅，但没有重新提交按钮`,
  `fixture=${fx.lockingProjectId} loaded=${lockingLoaded} 驳回文案=${lockingText.includes('立项审批已驳回')} 按钮=${lockingButton}`,
  fx.lockingProjectId > 0 && lockingLoaded && lockingText.includes('立项审批已驳回') && lockingButton === false
);

/* ================= S3.8：立项流启用 + 无实例项目详情（部门负责人） ================= */
const setFlowEnabled = async (enabled) => {
  const flows = await adminLogin.session.req('GET', '/api/system/flows');
  const flow = (flows.json?.flows || []).find((item) => item.flowKey === 'projectInitiation');
  const before = pickRow("SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'")?.enabled;
  if (flow) {
    const patch = await adminLogin.session.req('PATCH', '/api/system/flows/projectInitiation', {
      enabled,
      steps: flow.steps.map((step) => ({
        stepKey: step.stepKey,
        label: step.label,
        nodeType: step.nodeType,
        candidateSource: step.candidateSource,
        defaultReviewers: step.defaultReviewers,
        requiredPermission: step.requiredPermission,
        skippable: step.skippable,
        checklist: step.checklist,
        evidence: step.evidence
      }))
    });
    if (patch.status === 200) return { ok: true, status: patch.status, before, via: 'api' };
  }
  // projectInitiation 不在 legacy 审批流列表里，直接改测试库开关
  runRow('UPDATE approvalFlows SET enabled = ? WHERE flowKey = ?', enabled ? 1 : 0, 'projectInitiation');
  const after = pickRow("SELECT enabled FROM approvalFlows WHERE flowKey = 'projectInitiation'")?.enabled;
  return { ok: Number(after) === (enabled ? 1 : 0), status: Number(after), before, via: 'db' };
};
const flowOn38 = await setFlowEnabled(true);
const noInstProject = pickRow(
  `SELECT p.id, p.name FROM projects p
   WHERE NOT EXISTS (SELECT 1 FROM approvalInstances a
                     WHERE a.flowKey = 'projectInitiation' AND a.bizType = 'project' AND a.bizId = p.id)
   ORDER BY p.id LIMIT 1`
);
await useCookies(luoLogin.cookies);
await go(`/projects/${noInstProject?.id || 1}`);
const noInstLoaded = await waitText(noInstProject?.name || '项目', 20000);
await sleep(900);
const noInstText = await bodyText();
const noInstErrors = consoleErrors();
await shot('s38-detail-no-instance');
check(
  'B36-detail-no-instance',
  '立项审批',
  '立项流启用且项目无审批实例时，部门负责人详情页正常渲染（S3.7 为 500）',
  '罗川（teamManager，无 system:flow）打开无实例项目详情：项目名渲染成功、正文 > 300 字、无 TypeError/Uncaught/React 异常',
  `flow=${flowOn38.status} via=${flowOn38.via} 项目=${noInstProject?.id} loaded=${noInstLoaded} 长度=${noInstText.length} 异常=${noInstErrors.length}${noInstErrors.length ? ' | ' + noInstErrors.slice(0, 2).map((e) => e.text).join(' | ') : ''}`,
  flowOn38.ok && Boolean(noInstProject) && noInstLoaded && noInstText.length > 300 && noInstErrors.length === 0
);

/* ================= S3.8：负责人无 settings 也可见「启动项目」 ================= */
const chenLogin = await login('陈晨');
const entryStamp = Date.now().toString().slice(-6);
const chenProjectRes = await adminLogin.session.req('POST', '/api/projects', {
  name: `S3.8负责人入口UI-${entryStamp}`,
  owner: '陈晨',
  departmentId: 1
});
const chenProjectId = Number(chenProjectRes.json?.project?.id || 0);
const chenProjectName = chenProjectRes.json?.project?.name || '';
await useCookies(chenLogin.cookies);
await go(`/projects/${chenProjectId}`);
const chenProjectLoaded = chenProjectId ? await waitText(chenProjectName, 20000) : false;
await sleep(900);
const chenStartVisible = await evalJs(
  `[...document.querySelectorAll('button')].some((node) => node.innerText.includes('启动项目'))`
);
const chenHeaderButtons = await evalJs(
  `[...document.querySelectorAll('button')].map((node) => node.innerText.trim()).filter(Boolean).slice(0, 12)`
);
await shot('s38-owner-start-button');
check(
  'B37-owner-start-visible',
  '状态动作',
  '负责人没有 project:settings 也能在规划中项目看到「启动项目」',
  'admin 建项目（owner=陈晨，陈晨为 developer 无 project:settings）：陈晨打开详情能看到「启动项目」页头按钮',
  `项目=${chenProjectId} loaded=${chenProjectLoaded} 启动按钮=${chenStartVisible} 页头按钮=${JSON.stringify(chenHeaderButtons).slice(0, 160)}`,
  chenProjectId > 0 && chenProjectLoaded && chenStartVisible === true
);

/* ================= S3.8：暂停/恢复/结项/中止按 actions 渲染 ================= */
const runningCreated = await adminLogin.session.req('POST', '/api/projects', {
  name: `S3.8动作入口UI-${entryStamp}`,
  owner: '罗川',
  departmentId: 1
});
const runningProjectId = Number(runningCreated.json?.project?.id || 0);
const runningProjectName = runningCreated.json?.project?.name || '';
if (runningProjectId) runRow("UPDATE projects SET status = 'in_progress' WHERE id = ?", runningProjectId);
const runningProject = runningProjectId ? { id: runningProjectId, name: runningProjectName } : null;
const headerActionsOf = () =>
  evalJs(`[...document.querySelectorAll('button')]
    .map((node) => node.innerText.trim())
    .filter((text) => ['暂停项目', '恢复项目', '申请结项', '中止项目'].some((label) => text.includes(label)))`);
await useCookies(luoLogin.cookies);
await go(`/projects/${runningProject?.id || 0}`);
const runningLoaded = runningProject ? await waitText(runningProject.name, 20000) : false;
await sleep(900);
const luoHeaderActions = await headerActionsOf();
await shot('s38-actions-manager');
const memberAdd = await adminLogin.session.req('POST', `/api/projects/${runningProject?.id || 0}/members`, {
  userName: '顾行',
  role: 'member'
});
const guLogin = await login('顾行');
await useCookies(guLogin.cookies);
await go(`/projects/${runningProject?.id || 0}`);
const runningMemberLoaded = runningProject ? await waitText(runningProject.name, 20000) : false;
await sleep(900);
const memberHeaderActions = await headerActionsOf();
await shot('s38-actions-member');
check(
  'B38-actions-by-server',
  '状态动作',
  '暂停/恢复/结项/中止入口按服务端 actions 渲染，普通成员不显示',
  '进行中项目（owner=罗川）：罗川（project:settings）页头出现「暂停项目」「中止项目」；被加为普通成员的顾行（tester，无 project:settings、非负责人）页头不出现任何状态动作入口',
  `项目=${runningProject?.id} 罗川 loaded=${runningLoaded} 动作=${JSON.stringify(luoHeaderActions)}；成员加人=${memberAdd.status} 顾行 loaded=${runningMemberLoaded} 动作=${JSON.stringify(memberHeaderActions)}`,
  Boolean(runningProject) &&
    runningLoaded &&
    luoHeaderActions.some((text) => text.includes('暂停项目')) &&
    luoHeaderActions.some((text) => text.includes('中止项目')) &&
    [200, 201].includes(memberAdd.status) &&
    runningMemberLoaded &&
    memberHeaderActions.length === 0
);

/* ================= 8. 控制台异常 ================= */
const errs = consoleErrors();
check(
  'B14-console',
  '回归',
  '全流程无 React/运行时异常',
  '0 条',
  `${errs.length} 条`,
  errs.length === 0,
  errs.slice(0, 3).map((e) => e.text).join(' | ')
);

fs.writeFileSync(`${OUT}/results-s38-browser.json`, JSON.stringify(results, null, 2));
const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
console.log(`\nS1.4 浏览器走查 ${results.length} 条：PASS ${pass} / FAIL ${fail}`);
await client.send('Target.closeTarget', { targetId }).catch(() => {});
process.exit(fail ? 1 : 0);
