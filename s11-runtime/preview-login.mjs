import fs from 'node:fs';

/** 给桌面预览标签页注入 admin 会话，便于打开即看到项目组合与待我审批。 */
const BASE = 'http://127.0.0.1:3323';
const DATA = '/workspace/pms-28ibeemc/s11-runtime/data-s10';
const OUT = '/workspace/pms-28ibeemc/s11-runtime';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PWD = JSON.parse(fs.readFileSync(`${OUT}/passwords.json`, 'utf8'));
const adminTxt = fs.readFileSync(`${DATA}/initial-credentials-admin.txt`, 'utf8');
const username = /账号[：:]\s*(\S+)/.exec(adminTxt)[1];
const password = PWD.admin;
if (!password) throw new Error('passwords.json 缺少 admin');
const cookies = new Map();
let csrf = '';
const req = async (method, path, body) => {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  if (csrf && method !== 'GET') headers['x-pms-csrf'] = csrf;
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const raw of r.headers.getSetCookie()) {
    const [pair] = raw.split(';');
    const i = pair.indexOf('=');
    if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const c = cookies.get('pms_csrf');
  if (c) csrf = c;
  return r.status;
};
const status = await req('POST', '/api/auth/login', { username, password });
if (status !== 200) throw new Error(`admin 登录失败 ${status}`);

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

const targets = (await (await fetch('http://127.0.0.1:9222/json')).json()).filter((t) => t.type === 'page' && t.url.startsWith(BASE));
for (const target of targets) {
  const { sessionId } = await send('Target.attachToTarget', { targetId: target.id, flatten: true });
  await send('Network.enable', {}, sessionId);
  await send('Network.clearBrowserCookies', {}, sessionId);
  for (const [name, value] of cookies) {
    await send('Network.setCookie', { name, value, url: BASE, path: '/' }, sessionId);
  }
  await send('Page.enable', {}, sessionId);
  await send('Page.reload', { ignoreCache: true }, sessionId);
  await sleep(1200);
  console.log('prepared', target.url);
  await send('Target.detachFromTarget', { sessionId });
}
console.log('done');
process.exit(0);
