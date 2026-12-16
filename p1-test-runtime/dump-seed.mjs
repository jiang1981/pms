import fs from 'node:fs';
const BASE = 'http://127.0.0.1:3311';
class Client {
  constructor() { this.cookies = new Map(); this.csrf = null; }
  cookieHeader() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of raw) { const [p] = c.split(';'); const i = p.indexOf('='); this.cookies.set(p.slice(0, i).trim(), p.slice(i + 1)); }
  }
  async req(method, path, body) {
    const h = {};
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (this.csrf && method !== 'GET') h['x-pms-csrf'] = this.csrf;
    if (this.cookies.size) h['Cookie'] = this.cookieHeader();
    const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    this.store(res);
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (res.headers.get('x-pms-csrf')) this.csrf = res.headers.get('x-pms-csrf');
    return { status: res.status, json };
  }
}
const c = new Client();
await c.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const out = {};
for (const p of ['/api/system/users?pageSize=100', '/api/system/roles', '/api/system/permissions', '/api/system/approval-flows', '/api/system/menus', '/api/requirements?pageSize=5', '/api/projects?pageSize=5', '/api/software', '/api/tasks?pageSize=5', '/api/members']) {
  const r = await c.req('GET', p);
  out[p] = { status: r.status, body: r.json };
}
fs.writeFileSync('/workspace/pms-28ibeemc/p1-test-runtime/seed.json', JSON.stringify(out, null, 2));
console.log(Object.entries(out).map(([k, v]) => `${k} -> ${v.status} ${Array.isArray(v.body) ? 'array' : Object.keys(v.body || {}).join(',')}`).join('\n'));
