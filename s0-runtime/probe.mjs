import fs from 'node:fs';
const BASE = 'http://127.0.0.1:3320';
const DATA = '/workspace/pms-28ibeemc/s0-runtime/data';
const CREDS = new Map();
for (const line of fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) CREDS.set(m[1], { username: m[2], password: m[3] });
}
const adminTxt = fs.readFileSync(`${DATA}/initial-credentials-admin.txt`, 'utf8');
const au = /账号[：:]\s*(\S+)/.exec(adminTxt)?.[1];
const ap = /初始密码[：:]\s*(\S+)/.exec(adminTxt)?.[1];
if (au && ap) { CREDS.set('admin', { username: au, password: ap }); CREDS.set('林一', { username: au, password: ap }); }

class S {
  constructor() { this.c = new Map(); this.csrf = ''; }
  async req(m, p, body) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.c.size) headers.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf && m !== 'GET') headers['x-pms-csrf'] = this.csrf;
    const r = await fetch(BASE + p, { method: m, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let json = null; try { json = t ? JSON.parse(t) : null; } catch { json = t; }
    if (json?.session?.csrfToken) this.csrf = json.session.csrfToken;
    return { status: r.status, json };
  }
}
const sessions = new Map();
async function as(name) {
  if (sessions.has(name)) return sessions.get(name);
  const cred = CREDS.get(name);
  if (!cred) throw new Error('missing ' + name);
  const s = new S();
  let pwd = cred.password;
  let r = await s.req('POST', '/api/auth/login', { username: cred.username, password: pwd });
  if (r.status !== 200) { pwd = pwd + 'z'; r = await s.req('POST', '/api/auth/login', { username: cred.username, password: pwd }); }
  if (r.status !== 200) throw new Error('login ' + name + ' ' + r.status);
  if (r.json?.user?.mustChangePassword) {
    const next = pwd + 'z';
    const ch = await s.req('POST', '/api/auth/change-password', { currentPassword: pwd, newPassword: next });
    if (ch.status !== 200) throw new Error('chpwd ' + name);
    pwd = next; cred.password = next;
  }
  sessions.set(name, s);
  return s;
}

const chen = await as('陈晨');
const cfg = await chen.req('GET', '/api/requirements/review-config');
console.log('REVIEW_CONFIG status', cfg.status);
console.log(JSON.stringify(cfg.json, null, 2).slice(0, 2500));

const sess = await chen.req('GET', '/api/session');
console.log('CHEN SESSION', sess.status, JSON.stringify(sess.json).slice(0, 800));

const luo = await as('罗川');
const lsess = await luo.req('GET', '/api/session');
console.log('LUO SESSION', lsess.status, JSON.stringify(lsess.json).slice(0, 1200));

const ch = await luo.req('GET', '/api/management/changes-risks');
const ov = await luo.req('GET', '/api/management/overview');
const links = [
  ...(ch.json?.baselineChanges || []).map((x) => ['baseline', x.link]),
  ...(ch.json?.tempTasks || []).map((x) => ['temp', x.link]),
  ...(ch.json?.alerts || []).map((x) => ['alert', x.link]),
  ...(ch.json?.issues || []).map((x) => ['issue', x.link]),
  ...(ov.json?.dataQuality?.acceptance?.items || []).map((x) => ['acceptance', x.link])
];
console.log('LINKS', links.length);
console.log(JSON.stringify(links, null, 2));
