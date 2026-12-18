import fs from 'node:fs';
const BASE = 'http://127.0.0.1:3320';
const DATA = '/workspace/pms-28ibeemc/s0-runtime/data';
const pwdMap = JSON.parse(fs.readFileSync('/workspace/pms-28ibeemc/s0-runtime/passwords.json', 'utf8'));
const rows = fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').split(/\r?\n/);
const chen = rows.map((l) => l.match(/^"([^"]+)","([^"]+)"/)).find((m) => m && m[1] === '陈晨');
const username = chen[2];
const cls = class {
  constructor() { this.c = new Map(); this.csrf = ''; }
  async req(m, p, body) {
    const h = {}; if (body !== undefined) h['content-type'] = 'application/json';
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf && m !== 'GET') h['x-pms-csrf'] = this.csrf;
    const r = await fetch(BASE + p, { method: m, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let json = null; try { json = t ? JSON.parse(t) : null; } catch { json = t; }
    const csrfCookie = this.c.get('pms_csrf');
    if (csrfCookie) this.csrf = csrfCookie;
    const csrfHeader = r.headers.get('x-pms-csrf');
    if (csrfHeader) this.csrf = csrfHeader;
    return { status: r.status, json };
  }
};
const s = new cls();
let r = await s.req('POST', '/api/auth/login', { username, password: pwdMap['陈晨'] });
if (r.status !== 200) throw new Error('login ' + r.status);
const cfg = await s.req('GET', '/api/requirements/review-config');
const chain = (cfg.json.steps || []).map((step) => ({ reviewers: step.defaultReviewers?.length ? step.defaultReviewers : (step.candidates || []).slice(0, 1).map((c) => c.name) }));
const created = await s.req('POST', '/api/requirements', {
  title: 'S0 已撤回需求（浏览器验证）', description: '验证 withdrawn 状态渲染', businessValue: '覆盖撤回状态', acceptanceCriteria: '撤回后详情可打开',
  category: '业务需求', priority: 'P3', source: '内部提出', expectedDate: '2026-12-31', chain
});
const id = created.json?.requirement?.id;
const wd = id ? await s.req('POST', `/api/requirements/${id}/withdraw`, { note: 'S0 撤回状态验证' }) : { status: 0, json: {} };
fs.writeFileSync('/workspace/pms-28ibeemc/s0-runtime/withdrawn-requirement.json', JSON.stringify({ id, create: created.status, withdraw: wd.status, error: wd.status >= 400 ? wd.json : null }, null, 2));
console.log('created', created.status, 'id', id, 'withdraw', wd.status, JSON.stringify(wd.json).slice(0, 200));
