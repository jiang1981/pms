import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = '/workspace/pms-28ibeemc/s1-test';
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-s1-fresh-'));
const PORT = 3322;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const child = spawn(process.execPath, ['server/index.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    PMS_DATA_DIR: DATA,
    PMS_AUTH_MODE: 'session',
    PMS_TRUSTED_CIDRS: '',
    PMS_INITIAL_PASSWORD_MODE: 'random',
    PMS_APPROVAL_SCAN_MS: '3600000'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
child.stdout.resume();
child.stderr.resume();
try {
  for (let i = 0; i < 400; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) break; } catch {}
    await sleep(150);
  }
  const txt = fs.readFileSync(path.join(DATA, 'initial-credentials-admin.txt'), 'utf8');
  const username = /账号[：:]\s*(\S+)/.exec(txt)[1];
  const initial = /初始密码[：:]\s*(\S+)/.exec(txt)[1];
  const cookies = new Map();
  let csrf = '';
  const req = async (method, p, body) => {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (csrf && method !== 'GET') headers['x-pms-csrf'] = csrf;
    const r = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const raw of r.headers.getSetCookie()) { const [pair] = raw.split(';'); const i = pair.indexOf('='); if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1)); }
    const c = cookies.get('pms_csrf'); if (c) csrf = c;
    let json = null; try { json = await r.json(); } catch {}
    return { status: r.status, json };
  };
  const login = await req('POST', '/api/auth/login', { username, password: initial });
  if (login.json?.user?.mustChangePassword) {
    await req('POST', '/api/auth/change-password', { currentPassword: initial, newPassword: `${initial}z` });
  }
  const menus = await req('GET', '/api/menus');
  const delivery = (menus.json?.menus || []).find((n) => n.key === 'delivery');
  const children = (delivery?.children || []).map((n) => ({ key: n.key, label: n.label, sortOrder: Number(n.sortOrder) }));
  const out = { fresh: true, dataDir: DATA, delivery: children, order: children.map((c) => c.label) };
  fs.writeFileSync('/workspace/pms-28ibeemc/s1-runtime/fresh-menu-check.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
} finally {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
  fs.rmSync(DATA, { recursive: true, force: true });
}
process.exit(0);
