import fs from 'node:fs';

const BASE = 'http://127.0.0.1:3311';
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {}; if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j };
  }
}
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const admin = new C();
await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const uname = `qa.ui.p2.${Date.now().toString().slice(-6)}`;
const created = await admin.req('POST', '/api/system/users', { name: 'P2 首登改密', username: uname, roleId: 2, departmentId: 1, passwordMode: 'generate' });
const pw = created.json?.initialPassword;
const first = new C();
const login = await first.req('POST', '/api/auth/login', { username: uname, password: pw });
const s1 = await first.req('GET', '/api/session');
const weak = await first.req('POST', '/api/auth/change-password', { currentPassword: pw, newPassword: 'weak123' });
const strong = await first.req('POST', '/api/auth/change-password', { currentPassword: pw, newPassword: 'FirstUser@2026' });
const s2 = await first.req('GET', '/api/session');
const reLogin = await new C().req('POST', '/api/auth/login', { username: uname, password: 'FirstUser@2026' });
const oldLogin = await new C().req('POST', '/api/auth/login', { username: uname, password: pw });
const ok = login.status === 200 && login.json?.user?.mustChangePassword === true
  && s1.status === 200 && s1.json?.user?.mustChangePassword === true
  && weak.status === 400 && strong.status === 200
  && s2.status === 200 && s2.json?.user?.mustChangePassword === false
  && reLogin.status === 200 && oldLogin.status === 401;
rec('UI-04', 'UI', '首登强制改密与会话保持', ['新建随机初始密码账号', '首登', 'GET /api/session（等价刷新）', '弱密码', '强密码改密', '新密码重登', '旧密码重登'], '首登 mustChangePassword=true；刷新会话不丢；弱密码 400；改密 200；新密码可登、旧密码 401', `创建=${created.status} 首登=${login.status}/must=${login.json?.user?.mustChangePassword}; session=${s1.status}/must=${s1.json?.user?.mustChangePassword}; weak=${weak.status}; change=${strong.status}; session2.must=${s2.json?.user?.mustChangePassword}; 新密=${reLogin.status}; 旧密=${oldLogin.status}`, ok ? 'PASS' : 'FAIL',
  '浏览器 F5 停留改密页的行为沿用 P1 Round2 实测；本轮 P2 构建以会话接口复验');
fs.writeFileSync(`${OUT}/results-p1-ui04.json`, JSON.stringify(results, null, 2));
console.log('done');
