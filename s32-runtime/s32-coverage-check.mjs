import fs from 'node:fs';

/** 快速对比 dept1 四处「应报人数」口径，定位 B4c 差异来源 */
const BASE = 'http://127.0.0.1:3368';
const DATA = '/workspace/pms-28ibeemc/s32-runtime/data-s10';
const OUT = '/workspace/pms-28ibeemc/s32-runtime';
const PWD = JSON.parse(fs.readFileSync(`${OUT}/passwords.json`, 'utf8'));
const CREDS = new Map();
for (const line of fs.readFileSync(`${DATA}/initial-credentials.csv`, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);
  if (m) CREDS.set(m[1], { username: m[2], password: m[3] });
}
const s = { cookies: new Map(), csrf: '' };
const req = async (method, pathname, body) => {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (s.cookies.size) headers.cookie = [...s.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  if (s.csrf && method !== 'GET') headers['x-pms-csrf'] = s.csrf;
  const r = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const raw of r.headers.getSetCookie()) {
    const [pair] = raw.split(';');
    const i = pair.indexOf('=');
    if (i > 0) s.cookies.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const csrf = s.cookies.get('pms_csrf');
  if (csrf) s.csrf = csrf;
  let json = null;
  try { json = await r.json(); } catch {}
  return { status: r.status, json };
};
const cred = CREDS.get('罗川');
await req('POST', '/api/auth/login', { username: cred.username, password: PWD['罗川'] || cred.password });

const dept = 1;
const cockpit = await req('GET', `/api/team/cockpit?departmentId=${dept}&includeSub=0`);
const summary = await req('GET', `/api/daily-reports/department-summary?departmentId=${dept}&includeSub=0`);
const quality = await req('GET', `/api/management/data-quality?departmentId=${dept}&includeSub=0`);
const reports = await req('GET', `/api/daily-reports?scope=department&departmentId=${dept}&includeSub=0`);
const writers = cockpit.json?.management?.reports?.writers;
const missing = cockpit.json?.management?.reports?.missing || [];
console.log(JSON.stringify({
  cockpitWriters: writers,
  cockpitMissing: missing,
  summaryCoverage: summary.json?.coverage,
  qualityMembers: quality.json?.daily?.members ?? quality.json?.members,
  reportsCoverage: reports.json?.coverage
}, null, 2));
