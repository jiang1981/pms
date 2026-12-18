import fs from 'node:fs';
const BASE = 'http://127.0.0.1:3320';
const DATA = '/workspace/pms-28ibeemc/s0-runtime/data';
const CREDS = new Map();
for (const line of fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) CREDS.set(m[1], { username: m[2], password: m[3] });
}
const adminTxt = fs.readFileSync(`${DATA}/initial-credentials-admin.txt`, 'utf8');
CREDS.set('admin', { username: /账号[：:]\s*(\S+)/.exec(adminTxt)[1], password: /初始密码[：:]\s*(\S+)/.exec(adminTxt)[1] });
class S {
  constructor() { this.c = new Map(); this.csrf = ''; }
  async req(m, p, body) {
    const headers = {}; if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.c.size) headers.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf && m !== 'GET') headers['x-pms-csrf'] = this.csrf;
    const r = await fetch(BASE + p, { method: m, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let json = null; try { json = t ? JSON.parse(t) : null; } catch {}
    return { status: r.status, json };
  }
}
async function login(name) {
  const cred = CREDS.get(name); const s = new S(); let pwd = cred.password;
  let r = await s.req('POST', '/api/auth/login', { username: cred.username, password: pwd });
  if (r.status !== 200) { pwd += 'z'; r = await s.req('POST', '/api/auth/login', { username: cred.username, password: pwd }); }
  if (r.json?.user?.mustChangePassword) { const n = pwd + 'z'; await s.req('POST', '/api/auth/change-password', { currentPassword: pwd, newPassword: n }); cred.password = n; }
  return s;
}
const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
class CDP {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.cb = new Map(); }
  async open() { await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); this.ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id) { const p = this.cb.get(m.id); if (p) { this.cb.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } } }; }
  send(method, params = {}, sessionId) { const id = ++this.id; return new Promise((res, rej) => { this.cb.set(id, { resolve: res, reject: rej }); this.ws.send(JSON.stringify({ id, method, params, sessionId })); }); }
}
const client = new CDP(version.webSocketDebuggerUrl); await client.open();
const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true });
await client.send('Page.enable', {}, sessionId); await client.send('Runtime.enable', {}, sessionId); await client.send('Network.enable', {}, sessionId);
const ev = async (e) => { const r = await client.send('Runtime.evaluate', { expression: e, returnByValue: true }, sessionId); return r.result.value; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function show(name, path) {
  const s = await login(name);
  await client.send('Network.clearBrowserCookies', {}, sessionId);
  for (const [k, v] of s.c) await client.send('Network.setCookie', { name: k, value: v, url: BASE, path: '/' }, sessionId);
  await client.send('Page.navigate', { url: BASE + path }, sessionId);
  await sleep(3500);
  const text = await ev('document.body.innerText');
  const aside = await ev("document.querySelector('aside')?.innerText || document.querySelector('nav')?.innerText || ''");
  console.log(`\n========== ${name} ${path} ==========`);
  console.log('--- ASIDE ---\n' + aside.slice(0, 1500));
  console.log('--- BODY ---\n' + text.slice(0, 4500));
}
await show('罗川', '/team/cockpit');
await show('周扬', '/workbench');
// 周扬会话权限与工作台正文
{
  const s = await login('周扬');
  const sess = await s.req('GET', '/api/session');
  console.log('\nZHOU PERMS', JSON.stringify(sess.json?.actor?.permissions));
}
// 新建只含 issue:view 的角色/账号，检查 /api/menus 与侧栏 nav
{
  const admin = await login('admin');
  const stamp = String(Date.now()).slice(-6);
  const role = await admin.req('POST', '/api/system/roles', { key: `insp-${stamp}`, label: `检查角色${stamp}`, dataScope: 'project', permissions: ['issue:view'] });
  const roleId = role.json?.role?.id;
  const user = await admin.req('POST', '/api/system/users', { name: `检查用户${stamp}`, roleId });
  const s = new S();
  let r = await s.req('POST', '/api/auth/login', { username: user.json?.user?.username, password: user.json?.initialPassword });
  if (r.json?.user?.mustChangePassword) {
    const next = `${user.json.initialPassword}z`;
    await s.req('POST', '/api/auth/change-password', { currentPassword: user.json.initialPassword, newPassword: next });
  }
  const menus = await s.req('GET', '/api/menus');
  console.log('\nNEW USER MENUS', JSON.stringify(menus.json, null, 2).slice(0, 2000));
  await client.send('Network.clearBrowserCookies', {}, sessionId);
  for (const [k, v] of s.c) await client.send('Network.setCookie', { name: k, value: v, url: BASE, path: '/' }, sessionId);
  await client.send('Page.navigate', { url: BASE + '/' }, sessionId);
  await sleep(3500);
  const nav = await ev("document.querySelector('aside nav')?.innerText || ''");
  const side = await ev("document.querySelector('aside')?.innerText || ''");
  console.log('\nNEW USER NAV ---\n' + nav);
  console.log('\nNEW USER ASIDE ---\n' + side);
}
await client.send('Page.close', {}, sessionId).catch(() => {});
process.exit(0);
