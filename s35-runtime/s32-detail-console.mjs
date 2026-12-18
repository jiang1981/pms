import fs from 'node:fs';

/**
 * 复现：项目详情页白屏（S3.2 新增 useState 位于提前返回之后，hooks 顺序变化）。
 * 输出：控制台/异常文本 + 截图 + 页面可见文本长度。
 */
const BASE = 'http://127.0.0.1:3378';
const DATA = '/workspace/pms-28ibeemc/s35-runtime/data-s10';
const OUT = '/workspace/pms-28ibeemc/s35-runtime';
const SHOTS = `${OUT}/s35-shots`;
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PWD = JSON.parse(fs.readFileSync(`${OUT}/passwords.json`, 'utf8'));
const CREDS = new Map();
for (const line of fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) CREDS.set(m[1], { username: m[2], password: m[3] });
}

const session = { cookies: new Map(), csrf: '' };
const req = async (method, pathname, body) => {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (session.cookies.size) headers.cookie = [...session.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  if (session.csrf && method !== 'GET') headers['x-pms-csrf'] = session.csrf;
  const r = await fetch(BASE + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  for (const raw of r.headers.getSetCookie()) {
    const [pair] = raw.split(';');
    const i = pair.indexOf('=');
    if (i > 0) session.cookies.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const csrf = session.cookies.get('pms_csrf');
  if (csrf) session.csrf = csrf;
  let json = null;
  try {
    json = await r.json();
  } catch {}
  return { status: r.status, json };
};

const cred = CREDS.get('罗川');
const login = await req('POST', '/api/auth/login', {
  username: cred.username,
  password: PWD['罗川'] || cred.password
});
if (login.status !== 200) throw new Error(`登录失败 ${JSON.stringify(login.json)}`);

const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});
let id = 0;
const pending = new Map();
const logs = [];
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id) {
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    }
    return;
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    logs.push(`[console.${msg.params.type}] ${(msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')}`);
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    logs.push(`[exception] ${msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text}`);
  }
  if (msg.method === 'Log.entryAdded') {
    logs.push(`[log.${msg.params.entry?.level}] ${msg.params.entry?.text}`);
  }
};
const send = (method, params = {}, sessionId) => {
  const mid = ++id;
  return new Promise((res, rej) => {
    pending.set(mid, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id: mid, method, params, sessionId }));
  });
};

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Log.enable', {}, sessionId);
await send('Network.enable', {}, sessionId);
await send('Network.clearBrowserCookies', {}, sessionId);
for (const [name, value] of session.cookies) {
  await send('Network.setCookie', { name, value, url: BASE, path: '/' }, sessionId);
}

const projectId = Number(process.argv[2] || 4);
await send('Page.navigate', { url: `${BASE}/projects/${projectId}` }, sessionId);
await sleep(6000);
const evaluated = await send(
  'Runtime.evaluate',
  { expression: 'JSON.stringify({url: location.pathname, len: document.body.innerText.length, text: document.body.innerText.slice(0, 200)})', returnByValue: true },
  sessionId
);
const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
fs.writeFileSync(`${SHOTS}/s32-detail-blank-${projectId}.png`, Buffer.from(data, 'base64'));
fs.writeFileSync(`${OUT}/s32-detail-console.json`, JSON.stringify({ projectId, page: JSON.parse(evaluated.result.value), logs }, null, 2));
console.log(JSON.stringify({ page: JSON.parse(evaluated.result.value), logs: logs.slice(0, 12) }, null, 2));
await send('Target.closeTarget', { targetId });
process.exit(0);
