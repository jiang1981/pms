import fs from 'node:fs';

const BASE = 'http://127.0.0.1:3313';
const CSV = '/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg/initial-credentials.csv';
const TARGET = 'Passw0rd@2026';

const rows = fs.readFileSync(CSV, 'utf8').trim().split('\n').slice(1).map((line) => {
  const m = line.match(/^"([^"]*)","([^"]*)","([^"]*)"$/);
  return m ? { name: m[1], username: m[2], temp: m[3] } : null;
}).filter(Boolean);

class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {};
    if (b !== undefined) h['content-type'] = 'application/json';
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j };
  }
}

for (const row of rows) {
  if (row.username === 'admin') continue;
  const c = new C();
  let r = await c.req('POST', '/api/auth/login', { username: row.username, password: TARGET });
  if (r.status === 200) { console.log(`SKIP  ${row.username} 已是目标密码`); continue; }
  r = await c.req('POST', '/api/auth/login', { username: row.username, password: row.temp });
  if (r.status !== 200) { console.log(`FAIL  ${row.username} 临时密码登录 ${r.status}`); continue; }
  if (r.json?.mustChangePassword || r.json?.user?.mustChangePassword) {
    const c2 = await c.req('POST', '/api/auth/change-password', { currentPassword: row.temp, newPassword: TARGET });
    console.log(`${c2.status === 200 ? 'OK  ' : 'FAIL'}  ${row.username} 改密 ${c2.status}`);
  } else {
    console.log(`INFO  ${row.username} 无需改密`);
  }
}
