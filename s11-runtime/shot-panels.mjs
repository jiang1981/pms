import fs from 'node:fs';

/** 补充证据：项目组合页驾驶舱面板的下半屏（五张卡 + 近 7 天写回）。 */
const BASE = 'http://127.0.0.1:3323';
const DATA = '/workspace/pms-28ibeemc/s11-runtime/data-s10';
const OUT = '/workspace/pms-28ibeemc/s11-runtime';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PWD = JSON.parse(fs.readFileSync(`${OUT}/passwords.json`, 'utf8'));
const creds = new Map();
for (const line of fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) creds.set(m[1], { username: m[2], password: m[3] });
}
const luo = creds.get('罗川');
const session = { c: new Map(), csrf: '' };
const req = async (method, path, body) => {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (session.c.size) headers.cookie = [...session.c].map(([k, v]) => `${k}=${v}`).join('; ');
  if (session.csrf && method !== 'GET') headers['x-pms-csrf'] = session.csrf;
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const raw of r.headers.getSetCookie()) {
    const [pair] = raw.split(';');
    const i = pair.indexOf('=');
    if (i > 0) session.c.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const c = session.c.get('pms_csrf');
  if (c) session.csrf = c;
  return { status: r.status };
};
const login = await req('POST', '/api/auth/login', { username: luo.username, password: PWD['罗川'] });
if (login.status !== 200) throw new Error(`登录失败 ${login.status}`);

const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0;
const cb = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && cb.has(msg.id)) { const p = cb.get(msg.id); cb.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
};
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; cb.set(i, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Network.enable', {}, sessionId);
for (const [name, value] of session.c) await send('Network.setCookie', { name, value, url: BASE, path: '/' }, sessionId);
await send('Page.navigate', { url: `${BASE}/operations/portfolio?departmentId=1&includeSub=0` }, sessionId);
await sleep(4500);
// 滚到驾驶舱面板
await send('Runtime.evaluate', { expression: `(() => { const el = [...document.querySelectorAll('h2')].find((h) => h.innerText.trim() === '经营总览'); if (el) el.scrollIntoView({ block: 'start' }); return el ? 'ok' : 'missing'; })()`, returnByValue: true }, sessionId);
await sleep(1200);
const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync(`${OUT}/s11-shots/s11-portfolio-panels.png`, Buffer.from(data, 'base64'));
await sleep(600);
await send('Runtime.evaluate', { expression: `window.scrollBy(0, 900)`, returnByValue: true }, sessionId);
await sleep(900);
const second = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync(`${OUT}/s11-shots/s11-portfolio-writeback.png`, Buffer.from(second.data, 'base64'));
await send('Target.closeTarget', { targetId });
console.log('shots saved');
process.exit(0);
