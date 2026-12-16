import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3311';
const DATA_DB = process.env.PMS_TEST_DB || '/workspace/pms-28ibeemc/p1-test-runtime/data5/pms.db';
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
class C {
  constructor(l) { this.l = l; this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {}; if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.Cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const j = await r.json().catch(() => null); if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    return { status: r.status, json: j };
  }
}
const admin = new C('admin');
await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const roles = await admin.req('GET', '/api/system/roles');
const rid = (k) => roles.json.roles.find((x) => x.key === k)?.id;
const mk = async (name, username, roleKey) => {
  const u = await admin.req('POST', '/api/system/users', { name, username, roleId: rid(roleKey), departmentId: 1, passwordMode: 'generate' });
  const c = new C(username);
  await c.req('POST', '/api/auth/login', { username, password: u.json.initialPassword });
  await c.req('POST', '/api/auth/change-password', { currentPassword: u.json.initialPassword, newPassword: 'TierUser@2026' });
  return c;
};
const sub = await mk('下属范围用户', 'qa.sub', 'qa_departmentandsub');
const self = await mk('仅本人范围用户', 'qa.self', 'qa_self');
const subMem = await sub.req('GET', '/api/members?pageSize=100');
const selfMem = await self.req('GET', '/api/members?pageSize=100');
const subNames = (subMem.json.items || []).map((x) => x.name);
const selfNames = (selfMem.json.items || []).map((x) => x.name);
const okSub = subMem.status === 200 && subNames.length > 1 && !subNames.includes('林一');
const okSelf = selfMem.status === 200 && selfNames.length === 1 && selfNames[0] === '仅本人范围用户';
const out = [
  { id: 'AU-12', area: '权限', title: 'dataScope=self 成员可见范围', steps: ['创建 self 角色用户', 'GET /api/members'], expected: '仅自己', actual: `${selfMem.status}; ${selfNames.join('、')}（${selfNames.length}人）`, status: okSelf ? 'PASS' : 'FAIL', evidence: [] },
  { id: 'AU-13', area: '权限', title: 'dataScope=departmentAndSub 成员可见范围', steps: ['创建 departmentAndSub 角色用户', 'GET /api/members'], expected: '本部门及下级 + 自己', actual: `${subMem.status}; ${subNames.length}人，含林一=${subNames.includes('林一')}`, status: okSub ? 'PASS' : 'FAIL', evidence: [] }
];
fs.writeFileSync(path.join(OUT, 'results-extra.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
