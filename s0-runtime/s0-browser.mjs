import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3320';
const DATA = '/workspace/pms-28ibeemc/s0-runtime/data';
const OUT = '/workspace/pms-28ibeemc/s0-runtime';
const SHOTS = `${OUT}/shots`;
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const rec = (id, area, title, expected, actual, status, note = '') => {
  results.push({ id, area, title, expected, actual, status, note });
  console.log(`${status.padEnd(5)} ${id} ${actual}${note ? ' | ' + note : ''}`);
};
const check = (id, area, title, expected, actual, ok, note = '') => rec(id, area, title, expected, actual, ok ? 'PASS' : 'FAIL', note);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const one = (q, ...a) => { const d = new DatabaseSync(`${DATA}/pms.db`, { readOnly: true }); try { return d.prepare(q).all(...a)[0] || null; } finally { d.close(); } };
const run = (q, ...a) => { const d = new DatabaseSync(`${DATA}/pms.db`); try { return d.prepare(q).run(...a); } finally { d.close(); } };

/* ---------- HTTP 登录：拿到浏览器要用的 Cookie ---------- */
const CREDS = new Map();
for (const line of fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) CREDS.set(m[1], { username: m[2], password: m[3] });
}
const adminTxt = fs.readFileSync(`${DATA}/initial-credentials-admin.txt`, 'utf8');
const adminUser = /账号[：:]\s*(\S+)/.exec(adminTxt)?.[1];
const adminPwd = /初始密码[：:]\s*(\S+)/.exec(adminTxt)?.[1];
CREDS.set('admin', { username: adminUser, password: adminPwd });

class S {
  constructor() { this.c = new Map(); this.csrf = ''; }
  async req(m, p, body) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.c.size) headers.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf && m !== 'GET') headers['x-pms-csrf'] = this.csrf;
    const r = await fetch(BASE + p, { method: m, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let json = null; try { json = t ? JSON.parse(t) : null; } catch { json = t; }
    if (json?.session?.csrfToken) this.csrf = json.session.csrfToken;
    return { status: r.status, json, cookies: new Map(this.c) };
  }
}
const PWD_FILE = `${OUT}/passwords.json`;
let PWD_STATE = {};
try { PWD_STATE = JSON.parse(fs.readFileSync(PWD_FILE, 'utf8')); } catch { PWD_STATE = {}; }
const savePwd = () => fs.writeFileSync(PWD_FILE, JSON.stringify(PWD_STATE, null, 2));

async function login(name) {
  const cred = CREDS.get(name);
  const s = new S();
  const candidates = [PWD_STATE[name], cred.password, `${cred.password}z`, `${cred.password}zz`].filter(Boolean);
  let r = null;
  let pwd = candidates[0];
  for (const candidate of candidates) {
    r = await s.req('POST', '/api/auth/login', { username: cred.username, password: candidate });
    if (r.status === 200) { pwd = candidate; break; }
    if (r.status === 429) throw new Error(`登录限流 ${name}: 429`);
  }
  if (!r || r.status !== 200) throw new Error(`登录失败 ${name}: ${r?.status}`);
  if (r.json?.user?.mustChangePassword) {
    const next = `${pwd}z`;
    const ch = await s.req('POST', '/api/auth/change-password', { currentPassword: pwd, newPassword: next });
    if (ch.status !== 200) throw new Error(`改密失败 ${name}`);
    pwd = next;
  }
  PWD_STATE[name] = pwd;
  savePwd();
  return { session: s, cookies: new Map(s.c) };
}

const adminLogin = await login('admin');
const chenLogin = await login('陈晨');
const zhouLogin = await login('周扬');
const luoLogin = await login('罗川');
const suLogin = await login('苏禾');

/* ---------- 为审批面板准备新的 pending 夹具 ---------- */
const projectId = Number(one("SELECT id FROM projects WHERE code='PM-2026-002'").id);
const now = new Date().toISOString();
run("DELETE FROM tempTaskRequests WHERE title LIKE 'S0-UI%'");
run("DELETE FROM baselineChanges WHERE reason LIKE 'S0-UI%' OR reason LIKE 'S0-罗川自提%'");
run("INSERT INTO tempTaskRequests (projectId,title,reason,estimateHours,assignee,status,appliedAt) VALUES (?,'S0-UI临时任务C','UI 验收临时任务',4,'陈晨','pending',?)", projectId, now);
run("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual','S0-UI基线变更C',100,112,'pending','陈晨',?)", projectId, now);
run("INSERT INTO baselineChanges (projectId,source,reason,bacBefore,bacAfter,status,applicant,appliedAt) VALUES (?,'manual','S0-罗川自提基线变更',100,105,'pending','罗川',?)", projectId, now);

/* ---------- 为角色菜单走查新建角色与新账号 ---------- */
const stamp = String(Date.now()).slice(-6);
const roleRes = await adminLogin.session.req('POST', '/api/system/roles', {
  key: `s0-ui-${stamp}`,
  label: `S0 UI 角色 ${stamp}`,
  dataScope: 'project',
  permissions: ['issue:view']
});
const roleId = roleRes.json?.role?.id;
const userRes = await adminLogin.session.req('POST', '/api/system/users', { name: `S0UI用户${stamp}`, roleId });
const uiUsername = userRes.json?.user?.username;
const uiInitial = userRes.json?.initialPassword;
// 该账号不在 CSV 里，手工登录一次
let uiSession = null;
if (uiUsername && uiInitial) {
  const s = new S();
  let r = await s.req('POST', '/api/auth/login', { username: uiUsername, password: uiInitial });
  if (r.status === 200 && r.json?.user?.mustChangePassword) {
    const next = `${uiInitial}z`;
    const ch = await s.req('POST', '/api/auth/change-password', { currentPassword: uiInitial, newPassword: next });
    if (ch.status !== 200) throw new Error('UI 角色账号改密失败');
  }
  uiSession = s;
}

/* ---------- CDP 客户端 ---------- */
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
client.on('Runtime.consoleAPICalled', (p) => consoleBuf.push({ kind: 'console', type: p.type, text: (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ') }));
client.on('Runtime.exceptionThrown', (p) => consoleBuf.push({ kind: 'exception', text: p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || '' }));
client.on('Log.entryAdded', (p) => consoleBuf.push({ kind: 'log', level: p.entry?.level, text: p.entry?.text || '' }));

const evalJs = async (expression) => {
  const r = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
  return r.result.value;
};
const bodyText = () => evalJs('document.body ? document.body.innerText : ""');
const hasPanelHeading = () => evalJs(`[...document.querySelectorAll('h2')].some((h) => h.textContent.trim() === '待我审批')`);
const waitText = async (text, ms = 9000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const t = await bodyText().catch(() => '');
    if (t.includes(text)) return true;
    await sleep(250);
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
  await sleep(600);
  await waitText('', 1000);
  await sleep(1200);
};
const shot = async (name) => {
  const { data } = await client.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  fs.writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
};
const has310 = () => consoleBuf.filter((x) => /310|Minified React error|Rendered more hooks|more hooks than/i.test(x.text || ''));
const clickInRow = async (rowText, buttonText) => evalJs(`(() => {
  const lis = [...document.querySelectorAll('li')];
  const li = lis.find((el) => el.textContent.includes(${JSON.stringify(rowText)}));
  if (!li) return 'no-row';
  const btn = [...li.querySelectorAll('button')].find((b) => b.textContent.includes(${JSON.stringify(buttonText)}));
  if (!btn) return 'no-button';
  btn.click();
  return 'clicked';
})()`);
const clickText = async (text) => evalJs(`(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().includes(${JSON.stringify(text)}));
  if (!btn) return 'no-button';
  btn.click();
  return 'clicked';
})()`);

/* ================= 走查 1：需求详情各状态 ================= */
const reqCases = [
  { id: 2, user: 'admin', login: adminLogin, name: '草稿（本人）', expect: '移动端审批流体验优化', file: 'req-draft-own' },
  { id: 1, user: 'admin', login: adminLogin, name: '他人草稿提示', expect: '这条需求还在他人草稿中', file: 'req-draft-other' },
  { id: 4, user: '周扬', login: zhouLogin, name: '已通过', expect: '项目工时统计与成本分析', file: 'req-approved' },
  { id: 5, user: '苏禾', login: suLogin, name: '已驳回', expect: '客户门户多语言支持', file: 'req-rejected' },
  { id: 6, user: '苏禾', login: suLogin, name: '已转项目', expect: '审批中心消息聚合 2.0', file: 'req-converted' },
  { id: 8, user: '陈晨', login: chenLogin, name: '已撤回', expect: 'S0 已撤回需求（浏览器验证）', file: 'req-withdrawn' }
];
const reqFindings = [];
for (const c of reqCases) {
  await useCookies(c.login.cookies);
  await go(`/requirements/${c.id}`);
  const okText = await waitText(c.expect, 9000);
  const text = await bodyText();
  const err310 = has310();
  await shot(c.file);
  const rendered = text.length > 200 && !/Something went wrong|应用出错|白屏/.test(text);
  reqFindings.push({ ...c, okText, length: text.length, errors: err310.map((e) => e.text) });
  check(`B1-${c.id}`, '需求详情', `需求详情渲染：${c.name}`, `页面出现「${c.expect}」且无 React #310`, `text=${okText} len=${text.length} react310=${err310.length}`, okText && rendered && err310.length === 0, err310.map((e) => e.text).join(' | '));
}

/* --- reviewing：打开评审决策弹窗 --- */
await useCookies(zhouLogin.cookies);
await go('/requirements/7');
const reviewLoaded = await waitText('去评审', 9000);
const clickReview = reviewLoaded ? await clickText('去评审') : 'no-button';
const modalShown = await waitText('评审 REQ-2026-007', 5000);
const modalText = await bodyText();
const review310 = has310();
await shot('req-reviewing-modal');
check(
  'B1-reviewing',
  '需求详情',
  'reviewing 需求打开「评审决策」弹窗',
  '详情渲染并出现「去评审」，点击后弹窗标题为「评审 REQ-2026-007」',
  `loaded=${reviewLoaded} click=${clickReview} modal=${modalShown} react310=${review310.length}`,
  reviewLoaded && clickReview === 'clicked' && modalShown && review310.length === 0,
  review310.map((e) => e.text).join(' | ')
);
// 关闭弹窗，避免影响后续
await clickText('取消').catch(() => {});

/* ================= 走查 2：驾驶舱 / 团队健康（部门收敛） ================= */
const cockpitCases = [
  { user: 'admin', login: adminLogin, must: ['客户 360° 视图升级'], mustNot: [], file: 'cockpit-admin' },
  { user: '罗川', login: luoLogin, must: [], mustNot: ['客户 360° 视图升级', '邵宁', '苏禾'], file: 'cockpit-luo' }
];
for (const c of cockpitCases) {
  await useCookies(c.login.cookies);
  await go('/team/cockpit');
  const loaded = await waitText('团队驾驶舱', 9000);
  const text = await bodyText();
  const err310 = has310();
  await shot(c.file);
  const mustOk = c.must.every((m) => text.includes(m));
  const leaks = c.mustNot.filter((m) => text.includes(m));
  check(`B3-${c.user}`, '驾驶舱', `${c.user} 打开团队驾驶舱`, '页面渲染；部门外成员/项目不出现', `loaded=${loaded} must=${mustOk} leaks=${leaks.join(',') || '无'} react310=${err310.length}`, loaded && mustOk && leaks.length === 0 && err310.length === 0, err310.map((e) => e.text).join(' | '));
}
await useCookies(luoLogin.cookies);
await go('/team/health');
const healthLoaded = await waitText('健康与负荷', 12000);
const healthText = await bodyText();
const health310 = has310();
await shot('team-health-luo');
const healthLeaks = ['客户 360° 视图升级', '邵宁', '苏禾'].filter((m) => healthText.includes(m));
check('B4-luo', '团队健康', '罗川 打开健康与负荷', '页面渲染；部门外成员/项目不出现', `loaded=${healthLoaded} leaks=${healthLeaks.join(',') || '无'} react310=${health310.length}`, healthLoaded && healthLeaks.length === 0 && health310.length === 0, health310.map((e) => e.text).join(' | '));

/* ================= 走查 3：待我审批面板 ================= */
// 周扬（无 project:change:decide）
await useCookies(zhouLogin.cookies);
await go('/workbench');
const zhouWbLoaded = await waitText('我的工作', 9000);
const zhouText = await bodyText();
const zhouPanel = await hasPanelHeading();
const zhou310 = has310();
await shot('workbench-zhou');
check(
  'B5-zhou',
  '待我审批',
  '无 project:change:decide 的用户不显示审批面板',
  '工作台可见，但不含「待我审批」面板',
  `loaded=${zhouWbLoaded} panel=${zhouPanel} react310=${zhou310.length}`,
  zhouWbLoaded && !zhouPanel && zhou310.length === 0,
  zhou310.map((e) => e.text).join(' | ')
);

// 罗川（有 project:change:decide）
await useCookies(luoLogin.cookies);
await go('/workbench');
const luoWbLoaded = await waitText('S0-UI临时任务C', 9000);
let luoText = await bodyText();
const luoPanel = await hasPanelHeading();
const luo310 = has310();
await shot('workbench-luo');
const hasTemp = luoText.includes('S0-UI临时任务C');
const hasBase = luoText.includes('112h');
const hasSelf = luoText.includes('S0-罗川自提基线变更');
check('B5-luo', '待我审批', '有权限用户显示面板且两类审批可处理', '面板出现，含临时任务与基线变更，不含自己发起的基线变更', `loaded=${luoWbLoaded} panel=${luoPanel} temp=${hasTemp} base=${hasBase} self=${hasSelf} react310=${luo310.length}`, luoWbLoaded && luoPanel && hasTemp && hasBase && !hasSelf && luo310.length === 0, luo310.map((e) => e.text).join(' | '));

// 驳回空原因：前端拦截
const rejectClick = await clickInRow('S0-UI临时任务C', '驳回');
const rejectModal = await waitText('驳回临时任务', 4000);
await sleep(300);
const beforeNote = await clickText('确认驳回');
await sleep(500);
let afterRejectText = await bodyText();
const toastBlocked = afterRejectText.includes('驳回需要填写原因');
const stillModal = afterRejectText.includes('驳回临时任务');
await shot('workbench-reject-empty');
check('B5-reject-empty', '待我审批', '驳回未填原因被拦截', 'toast「驳回需要填写原因」，弹窗保持打开', `click=${rejectClick} modal=${rejectModal} confirm=${beforeNote} toast=${toastBlocked} stillOpen=${stillModal}`, rejectClick === 'clicked' && rejectModal && beforeNote === 'clicked' && toastBlocked && stillModal);

// 填写原因后驳回成功
await evalJs(`(() => {
  const ta = document.querySelector('textarea');
  if (!ta) return 'no-textarea';
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(ta, 'S0 UI 走查驳回原因');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return 'typed';
})()`);
await clickText('确认驳回');
const tempGone = await (async () => { for (let i = 0; i < 20; i++) { const t = await bodyText(); if (!t.includes('S0-UI临时任务C')) return true; await sleep(250); } return false; })();
const afterReject = await bodyText();
check('B5-reject-ok', '待我审批', '填写原因后驳回成功', '临时任务行消失', `gone=${tempGone} self=${afterReject.includes('S0-罗川自提基线变更')}`, tempGone && !afterReject.includes('S0-罗川自提基线变更'));

// 通过基线变更
const approveClick = await clickInRow('112h', '通过并更新 BAC');
const approveModal = await waitText('通过基线变更', 4000);
const confirmApprove = await clickText('确认通过');
const baseGone = await (async () => { for (let i = 0; i < 24; i++) { const t = await bodyText(); if (!t.includes('112h')) return true; await sleep(250); } return false; })();
const finalWb = await bodyText();
const final310 = has310();
await shot('workbench-after-decisions');
check('B5-approve', '待我审批', '基线变更有原因/无原因可审批', '通过后行消失，页面无异常', `click=${approveClick} modal=${approveModal} confirm=${confirmApprove} gone=${baseGone} self=${finalWb.includes('S0-罗川自提基线变更')} react310=${final310.length}`, approveClick === 'clicked' && approveModal && confirmApprove === 'clicked' && baseGone && !finalWb.includes('S0-罗川自提基线变更') && final310.length === 0);

/* ================= 走查 4：角色菜单 ================= */
if (!uiSession) {
  check('B6-menu', '角色菜单', '新建角色账号侧栏菜单', '侧栏非空；追加 workbench:view 后出现「我的工作」', 'UI 账号创建失败', false);
} else {
  await useCookies(uiSession.c);
  await go('/');
  await sleep(1500);
  const beforeNav = await evalJs("document.querySelector('aside nav')?.innerText || ''");
  const beforeHasWorkbench = beforeNav.includes('我的工作');
  const beforeHasIssue = beforeNav.includes('Issue');
  await shot('menu-before');
  await adminLogin.session.req('PATCH', `/api/system/roles/${roleId}`, { permissions: ['issue:view', 'workbench:view'] });
  await go('/');
  await sleep(1800);
  const afterNav = await evalJs("document.querySelector('aside nav')?.innerText || ''");
  const afterHasWorkbench = afterNav.includes('我的工作');
  const menu310 = has310();
  await shot('menu-after');
  check(
    'B6-menu',
    '角色菜单',
    '新建角色账号侧栏菜单与追加权限',
    '追加前侧栏有 Issue 且不含「我的工作」，追加后侧栏出现「我的工作」',
    `before[issue=${beforeHasIssue} workbench=${beforeHasWorkbench}] after[workbench=${afterHasWorkbench}] react310=${menu310.length}`,
    beforeHasIssue && !beforeHasWorkbench && afterHasWorkbench && menu310.length === 0,
    menu310.map((e) => e.text).join(' | ')
  );
}

/* ---------- 控制台汇总 ---------- */
const all310 = results.filter((r) => r.id.startsWith('B')).flatMap((r) => (r.note && /310/.test(r.note) ? [r.note] : []));
rec('B7', '控制台', '走查页面无 React #310', '所有页面控制台无 React #310 / hooks 顺序错误', all310.length ? all310.join(' | ') : '无 310 记录', all310.length === 0 ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-s0-browser.json`, JSON.stringify(results, null, 2));
const pass = results.filter((x) => x.status === 'PASS').length;
const fail = results.filter((x) => x.status === 'FAIL').length;
console.log(`\nS0 浏览器走查完成 ${results.length} 条，PASS ${pass} / FAIL ${fail}`);
await client.send('Page.close', {}, sessionId).catch(() => {});
process.exit(0);
