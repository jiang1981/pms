const BASE = 'http://127.0.0.1:3311';

class Client {
  constructor(label) { this.label = label; this.cookies = new Map(); this.csrf = null; }
  cookieHeader() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of raw) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
  }
  async req(method, path, body, headers = {}) {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (this.csrf && method !== 'GET') h['x-pms-csrf'] = this.csrf;
    if (this.cookies.size) h['Cookie'] = this.cookieHeader();
    const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    this.store(res);
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    const csrf = res.headers.get('x-pms-csrf');
    if (csrf) this.csrf = csrf;
    if (json && json.session && json.session.csrfToken) this.csrf = json.session.csrfToken;
    return { status: res.status, json, headers: res.headers };
  }
  async login(username, password) {
    const r = await this.req('POST', '/api/auth/login', { username, password });
    if (r.json?.session?.csrfToken) this.csrf = r.json.session.csrfToken;
    return r;
  }
}

const admin = new Client('admin');
let r = await admin.login('admin', 'rdMuDTsXZueVXJankN3m');
console.log('login', r.status, JSON.stringify(r.json?.user), 'csrf', admin.csrf?.slice(0, 10));
r = await admin.req('POST', '/api/auth/change-password', { currentPassword: 'rdMuDTsXZueVXJankN3m', newPassword: 'Admin@12345' });
console.log('change-password', r.status, JSON.stringify(r.json).slice(0, 300));
r = await admin.req('GET', '/api/session');
console.log('session', r.status, JSON.stringify(r.json?.profile || r.json).slice(0, 500));
for (const p of ['/api/system/users?pageSize=100', '/api/system/roles', '/api/system/departments', '/api/system/approval-flows', '/api/system/menus']) {
  r = await admin.req('GET', p);
  console.log(p, r.status, JSON.stringify(r.json).slice(0, 600));
}
