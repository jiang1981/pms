import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3321';
const DATA = '/workspace/pms-28ibeemc/s1-runtime/data-old';
const OUT = '/workspace/pms-28ibeemc/s1-runtime';
const SHOTS = `${OUT}/shots`;
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const rec = (id, area, title, expected, actual, status, note = '') => {
  results.push({ id, area, title, expected, actual, status, note });
  console.log(`${status.padEnd(5)} ${id} ${actual}${note ? ' | ' + note : ''}`);
};
const check = (id, area, title, expected, actual, ok, note = '') => rec(id, area, title, expected, actual, ok ? 'PASS' : 'FAIL', note);

/* ---------- 登录 ---------- */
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
async function login(name) {
  const cred = CREDS.get(name);
  const candidates = [PWD[name], cred.password, `${cred.password}z`, `${cred.password}zz`].filter(Boolean);
  const s = new S();
  let r = null;
  let pwd = candidates[0];
  for (const candidate of candidates) {
    r = await s.req('POST', '/api/auth/login', { username: cred.username, password: candidate });
    if (r.status === 200) { pwd = candidate; break; }
    if (r.status === 429) throw new Error(`登录限流 ${name}`);
  }
  if (!r || r.status !== 200) throw new Error(`登录失败 ${name}: ${r?.status} ${JSON.stringify(r?.json)}`);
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
const zhouLogin = await login('周扬');
const shenLogin = await login('沈悦');

/* ---------- 审批角色账号 ---------- */
const roleRes = await adminLogin.session.req('POST', '/api/system/roles', {
  key: `s1-browser-${Date.now()}`,
  label: `S1 浏览器审批${String(Date.now()).slice(-5)}`,
  dataScope: 'project',
  permissions: ['project:change:decide', 'workbench:view']
});
const roleId = roleRes.json?.role?.id;
const userName = `S1浏览审批${String(Date.now()).slice(-5)}`;
const userRes = roleId
  ? await adminLogin.session.req('POST', '/api/system/users', { name: userName, roleId })
  : { status: 0, json: {} };
const approverUsername = userRes.json?.user?.username;
const approverInitial = userRes.json?.initialPassword;
let approverLogin = null;
if (approverUsername && approverInitial) {
  const s = new S();
  let r = await s.req('POST', '/api/auth/login', { username: approverUsername, password: approverInitial });
  if (r.status === 200 && r.json?.user?.mustChangePassword) {
    await s.req('POST', '/api/auth/change-password', { currentPassword: approverInitial, newPassword: `${approverInitial}z` });
  }
  approverLogin = { session: s, cookies: new Map(s.c) };
  fs.writeFileSync(`${OUT}/approver-account.json`, JSON.stringify({ name: userName, username: approverUsername, password: `${approverInitial}z`, roleKey: roleRes.json?.role?.key }, null, 2));
}

/* ---------- UI 审批夹具 ---------- */
const pid = Number((() => { const d = new DatabaseSync(`${DATA}/pms.db`, { readOnly: true }); try { return d.prepare("SELECT id FROM projects WHERE code='PM-2026-002'").get().id; } finally { d.close(); } })());
const stamp = new Date().toISOString();
{
  const d = new DatabaseSync(`${DATA}/pms.db`);
  try {
    d.exec('PRAGMA busy_timeout = 5000;');
    d.prepare("DELETE FROM tempTaskRequests WHERE title LIKE 'S1-UI%'").run();
    d.prepare("DELETE FROM baselineChanges WHERE reason LIKE 'S1-UI%'").run();
    d.prepare("INSERT INTO tempTaskRequests (projectId,title,reason,estimateHours,assignee,status,appliedAt) VALUES (?,?,?,?,?,'pending',?)").run(pid, 'S1-UI临时任务-驳回', 'S1 前端驳回校验', 4, '陈晨', stamp);
    d.prepare("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual',?,?,?,'pending',?,?)").run(pid, 'S1-UI基线变更-通过', 100, 112, '陈晨', stamp);
  } finally { d.close(); }
}

/* ---------- 项目组合 API 期望值 ---------- */
const luoSession = luoLogin.session;
const boardRes = await luoSession.req('GET', '/api/board/departments/1');
const metrics = boardRes.json?.metrics || {};
const expected = {
  projects: Number(metrics.projects?.total || 0),
  risk: Number(metrics.risk?.red || 0) + Number(metrics.risk?.yellow || 0),
  issues: Number(metrics.issues?.active ?? metrics.issues?.open ?? 0)
};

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
client.on('Runtime.consoleAPICalled', (p) => consoleBuf.push({ type: p.type, text: (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ') }));
client.on('Runtime.exceptionThrown', (p) => consoleBuf.push({ type: 'exception', text: p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '' }));
client.on('Log.entryAdded', (p) => consoleBuf.push({ type: 'log', level: p.entry?.level, text: p.entry?.text || '' }));

const evalJs = async (expression) => {
  const r = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
  return r.result.value;
};
const bodyText = () => evalJs('document.body ? document.body.innerText : ""');
const pathname = () => evalJs('location.pathname');
const search = () => evalJs('location.search');
const waitText = async (text, ms = 12000) => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const t = await bodyText().catch(() => '');
    if (t.includes(text)) return true;
    await sleep(250);
  }
  return false;
};
const waitPath = async (target, ms = 9000) => {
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
  await client.send('Page.navigate', { url: BASE + path }, sessionId);
  await sleep(900);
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
const tabLabels = () => evalJs(`[...document.querySelectorAll('nav[aria-label="经营（部门）页签"] a')].map((a) => a.innerText.trim())`);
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
const navText = () => evalJs("document.querySelector('aside nav')?.innerText || ''");
const deliveryLinks = () => evalJs(`(() => {
  const known = ['问题', '上位机软件', '升级发布', '升级设备', '覆盖看板'];
  return [...document.querySelectorAll('aside nav a')].map((a) => a.innerText.trim()).filter((text) => known.includes(text));
})()`);
const clickRowButton = (rowText, buttonText) => evalJs(`(() => {
  const li = [...document.querySelectorAll('li')].find((node) => node.textContent.includes(${JSON.stringify(rowText)}));
  if (!li) return 'no-row';
  const btn = [...li.querySelectorAll('button')].find((node) => node.innerText.includes(${JSON.stringify(buttonText)}));
  if (!btn) return 'no-button';
  btn.click();
  return 'clicked';
})()`);

/* ================= 1. 侧栏 IA ================= */
await useCookies(adminLogin.cookies);
await go('/');
await waitText('我的工作');
const adminTop = await topLabels();
check(
  'B1-admin',
  '新 IA',
  'admin 侧栏一级顺序',
  '我的工作/需求/项目/交付/经营（部门）/报告/系统',
  `labels=${adminTop.join('/')}`,
  JSON.stringify(adminTop) === JSON.stringify(['我的工作', '需求', '项目', '交付', '经营（部门）', '报告', '系统'])
);
const expand = await expandGroup('交付');
await sleep(400);
const adminDelivery = await deliveryLinks();
await shot('s1-admin-sidebar');
rec(
  'B1-order',
  '新 IA',
  '升级库侧栏「交付」子项顺序',
  '设计顺序：问题/上位机软件/升级发布/升级设备/覆盖看板',
  `expand=${expand} links=${adminDelivery.join('/')}`,
  JSON.stringify(adminDelivery) === JSON.stringify(['问题', '上位机软件', '升级发布', '升级设备', '覆盖看板']) ? 'PASS' : 'FAIL',
  '升级库 upgrade-* 的 sortOrder 未迁移，与 fresh 库顺序不一致'
);

await useCookies(zhouLogin.cookies);
await go('/');
await waitText('我的工作');
const zhouTop = await topLabels();
await shot('s1-zhou-sidebar');
check('B2-zhou', '新 IA', '周扬侧栏不含经营（部门）', '侧栏无经营（部门）', `hasOps=${zhouTop.includes('经营（部门）')}; labels=${zhouTop.join('/')}`, !zhouTop.includes('经营（部门）'));

await useCookies(shenLogin.cookies);
await go('/');
await waitText('我的工作');
const shenTop = await topLabels();
const shenExpand = await expandGroup('交付');
await sleep(400);
const shenDelivery = await deliveryLinks();
await shot('s1-shen-sidebar');
check(
  'B2-shen',
  '新 IA',
  '沈悦按权限看到更少的交付子项',
  '无经营（部门）；交付仅问题/上位机软件',
  `hasOps=${shenTop.includes('经营（部门）')}; expand=${shenExpand}; delivery=${shenDelivery.join('/')}`,
  !shenTop.includes('经营（部门）') && JSON.stringify(shenDelivery) === JSON.stringify(['问题', '上位机软件'])
);

/* ================= 2. 经营（部门）四页签 ================= */
await useCookies(luoLogin.cookies);
await go('/operations');
const landed = await waitPath('/operations/portfolio');
await waitText('项目组合');
const tabs = await tabLabels();
const portfolioText = await bodyText();
await shot('s1-operations-portfolio');
const projectMatch = portfolioText.match(/项目数\s+(\d+)/);
const riskMatch = portfolioText.match(/风险项目\s+(\d+)/);
const issueMatch = portfolioText.match(/活跃 Issue\s+(\d+)/);
const metricLabels = ['项目数', '按期率', '风险项目', '里程碑达成', '点检覆盖率', '活跃 Issue', '平均确认进度', '验收积压', '任务风险', '周状态覆盖'];
const missingMetric = metricLabels.filter((label) => !portfolioText.includes(label));
check(
  'B3-portfolio',
  '经营（部门）',
  '项目组合页签渲染与指标完整',
  '从 /operations 落到项目组合，四页签齐全，指标卡完整，汇总与接口一致',
  `landed=${landed}; tabs=${tabs.join('/')}; project=${projectMatch?.[1]}/${expected.projects}; risk=${riskMatch?.[1]}/${expected.risk}; issue=${issueMatch?.[1]}/${expected.issues}; missing=${missingMetric.join(',') || '无'}`,
  landed &&
    JSON.stringify(tabs) === JSON.stringify(['项目组合', '人员与日报', '健康与预警', '待我审批']) &&
    missingMetric.length === 0 &&
    Number(projectMatch?.[1]) === expected.projects &&
    Number(riskMatch?.[1]) === expected.risk &&
    Number(issueMatch?.[1]) === expected.issues &&
    !portfolioText.includes('客户 360° 视图升级')
);

const peopleClick = await clickText('人员与日报');
const peoplePath = await waitPath('/operations/people');
const peopleLoaded = await waitText('人员与日报只读');
const peopleText = await bodyText();
await shot('s1-operations-people');
check(
  'B4-people',
  '经营（部门）',
  '人员与日报页签',
  '页签可访问，部门数据渲染，无部门外成员',
  `click=${peopleClick}; path=${peoplePath}; loaded=${peopleLoaded}; 邵宁=${peopleText.includes('邵宁')}; 苏禾=${peopleText.includes('苏禾')}`,
  peopleClick === 'clicked' && peoplePath && peopleLoaded && !peopleText.includes('邵宁') && !peopleText.includes('苏禾')
);

const healthClick = await clickText('健康与预警');
const healthPath = await waitPath('/operations/health');
const healthLoaded = await waitText('团队健康矩阵');
const healthText = await bodyText();
await shot('s1-operations-health');
check(
  'B5-health',
  '经营（部门）',
  '健康与预警页签',
  '页签可访问，健康矩阵渲染，无部门外项目/成员',
  `click=${healthClick}; path=${healthPath}; loaded=${healthLoaded}; dept2=${healthText.includes('客户 360° 视图升级')}; 邵宁=${healthText.includes('邵宁')}`,
  healthClick === 'clicked' && healthPath && healthLoaded && !healthText.includes('客户 360° 视图升级') && !healthText.includes('邵宁')
);

const approvalClick = await clickText('待我审批');
const approvalPath = await waitPath('/operations/approvals');
const approvalLoaded = await waitText('S1-UI临时任务-驳回');
const approvalText = await bodyText();
await shot('s1-operations-approvals');
check(
  'B6-approvals',
  '经营（部门）',
  '待我审批页签',
  '页签可访问，审批面板含临时任务与基线变更',
  `click=${approvalClick}; path=${approvalPath}; loaded=${approvalLoaded}; temp=${approvalText.includes('S1-UI临时任务-驳回')}; base=${approvalText.includes('112h')}`,
  approvalClick === 'clicked' && approvalPath && approvalLoaded && approvalText.includes('S1-UI临时任务-驳回') && approvalText.includes('112h')
);

const rejectClick = await clickRowButton('S1-UI临时任务-驳回', '驳回');
const rejectModal = await waitText('驳回临时任务');
const confirmClick = await clickText('确认驳回');
await sleep(500);
const afterReject = await bodyText();
await shot('s1-reject-empty');
check(
  'B7-reject',
  'R-1',
  '前端驳回空原因提示与后端一致',
  'toast「驳回需要填写原因」，弹窗保持打开',
  `row=${rejectClick}; modal=${rejectModal}; confirm=${confirmClick}; toast=${afterReject.includes('驳回需要填写原因')}; open=${afterReject.includes('驳回临时任务')}`,
  rejectClick === 'clicked' && rejectModal && confirmClick === 'clicked' && afterReject.includes('驳回需要填写原因') && afterReject.includes('驳回临时任务')
);

/* ================= 3. 仅审批权限：单页签 ================= */
if (approverLogin) {
  await useCookies(approverLogin.cookies);
  await go('/operations');
  const approverLanded = await waitPath('/operations/approvals');
  const approverTabs = await tabLabels();
  const approverText = await bodyText();
  await shot('s1-approver-operations');
  check(
    'B8-approver',
    '经营（部门）',
    '仅审批权限只显示待我审批页签',
    '/operations 落到 approvals，页签仅待我审批',
    `landed=${approverLanded}; tabs=${approverTabs.join('/')}; panel=${approverText.includes('临时任务与基线变更')}`,
    approverLanded && JSON.stringify(approverTabs) === JSON.stringify(['待我审批']) && approverText.includes('临时任务与基线变更')
  );
  await go('/operations/portfolio');
  await sleep(1500);
  const deniedText = await bodyText();
  await shot('s1-approver-denied');
  check(
    'B9-denied',
    '经营（部门）',
    '无权限页签直连被拦住',
    '直接访问项目组合显示无权限提示，不白屏',
    `len=${deniedText.length}; deny=${deniedText.includes('没有访问权限')}; blank=${deniedText.trim().length < 30}`,
    deniedText.length > 50 && deniedText.includes('没有访问权限') && !deniedText.includes('404')
  );
}

/* ================= 4. 旧路由重定向 ================= */
await useCookies(luoLogin.cookies);
const redirectCases = [
  { from: '/board', to: '/operations/portfolio', text: '项目组合', shot: 's1-redirect-board' },
  { from: '/team/cockpit', to: '/operations/portfolio', text: '项目组合', shot: 's1-redirect-cockpit' },
  { from: '/team/health', to: '/operations/health', text: '团队健康矩阵', shot: 's1-redirect-health' },
  { from: '/reports/department?view=weekly', to: '/operations/people', text: '人员与日报', shot: 's1-redirect-people' }
];
for (const item of redirectCases) {
  await go(item.from);
  const okPath = await waitPath(item.to);
  const okText = await waitText(item.text, 15000);
  const text = await bodyText();
  const errors = consoleErrors();
  const blank = text.trim().length < 80;
  const notFound = /页面不存在|404|Not Found/.test(text);
  await shot(item.shot);
  check(
    `B10-${item.from.replace(/[^a-z]/gi, '')}`,
    '旧路由',
    `${item.from} 重定向`,
    `最终地址 ${item.to}，页面正常渲染，无 404/白屏`,
    `path=${okPath}; text=${okText}; len=${text.length}; search=${await search()}; errors=${errors.length}; notFound=${notFound}; blank=${blank}`,
    okPath && okText && !notFound && !blank && errors.length === 0,
    errors.map((e) => e.text).join(' | ')
  );
  if (item.from.includes('?view=weekly')) {
    const q = await search();
    check('B10-query', '旧路由', '旧部门视图 view 参数保留', '?view=weekly 带入新页签', `search=${q}`, q.includes('view=weekly'));
  }
}

/* ================= 汇总 ================= */
fs.writeFileSync(`${OUT}/results-s1-browser.json`, JSON.stringify(results, null, 2));
const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
console.log(`\nS1 浏览器走查完成 ${results.length} 条，PASS ${pass} / FAIL ${fail}`);
await client.send('Page.close', {}, sessionId).catch(() => {});
process.exit(fail ? 1 : 0);
