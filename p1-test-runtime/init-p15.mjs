import fs from 'node:fs';

const BASE = 'http://127.0.0.1:3311';
const DATA = '/workspace/pms-28ibeemc/p1-test-runtime/data-p15';
const MEMBER_PW = 'Passw0rd@2026';

class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {};
    if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, text };
  }
}

const csv = fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').trim().split('\n').slice(1);
for (const line of csv) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (!m) continue;
  const [, name, username, temp] = m;
  const c = new C();
  let r = await c.req('POST', '/api/auth/login', { username, password: MEMBER_PW });
  if (r.status === 200) { console.log(`${username} 已是统一密码`); continue; }
  r = await c.req('POST', '/api/auth/login', { username, password: temp });
  if (r.status !== 200) { console.log(`${username} 登录失败 ${r.status} ${r.text.slice(0, 120)}`); continue; }
  if (r.json?.user?.mustChangePassword) {
    r = await c.req('POST', '/api/auth/change-password', { currentPassword: temp, newPassword: MEMBER_PW });
    console.log(`${username} 改密 ${r.status}`);
  } else {
    console.log(`${username} 可登录（未要求改密）`);
  }
}
