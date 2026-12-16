import fs from 'node:fs';
const BASE = 'http://127.0.0.1:3311';
const DIR = '/workspace/pms-28ibeemc/p1-test-runtime/data-p2f2';
const pw = (fs.readFileSync(`${DIR}/initial-credentials-admin.txt`, 'utf8').match(/初始密码[：:]\s*(\S+)/) || [])[1];
let cookies = new Map();
let csrf = null;
async function req(method, path, body) {
  const h = {};
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (csrf && !['GET', 'HEAD'].includes(method)) h['x-pms-csrf'] = csrf;
  if (cookies.size) h.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie?.() || []) {
    const [pair] = c.split(';'); const i = pair.indexOf('=');
    if (i > 0) cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  if (res.headers.get('x-pms-csrf')) csrf = res.headers.get('x-pms-csrf');
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  if (json?.session?.csrfToken) csrf = json.session.csrfToken;
  return { status: res.status, json };
}
const out = [];
const rec = (id, actual, ok) => { out.push({ id, area: '状态机', title: 'change_period 发起与撤回（API 复测）', steps: ['GET transitions', 'POST transition change_period', 'GET 项目变更', 'POST withdraw'], expected: '202 创建 reviewing；撤回 200；项目 in_progress；无在途', actual, status: ok ? 'PASS' : 'FAIL' }); console.log(ok ? 'PASS' : 'FAIL', id, actual); };

let login = await req('POST', '/api/auth/login', { username: 'admin', password: pw });
if (login.status !== 200) login = await req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
if (login.status !== 200) { console.log('LOGIN FAIL', login.status, login.json); process.exit(1); }
const t = await req('GET', '/api/projects/4/transitions');
const cp = await req('POST', '/api/projects/4/transition', {
  action: 'change_period',
  expectedVersion: t.json.version,
  reason: 'SM-11 复测：周期变更发起与撤回',
  payload: { startDate: '2026-12-01', endDate: '2027-12-31' }
});
const changeId = cp.json?.change?.id;
const detail = changeId ? await req('GET', '/api/projects/4') : null;
const row = (detail?.json?.changes || []).find((c) => Number(c.id) === Number(changeId));
const before = row?.status || cp.json?.change?.status || null;
const wd = changeId ? await req('POST', `/api/projects/changes/${changeId}/withdraw`, {}) : null;
const after = await req('GET', '/api/projects/4');
const still = (after.json?.changes || []).filter((c) => c.status === 'reviewing').length;
const ok = cp.status === 202 && before === 'reviewing' && wd.status === 200 && after.json?.project?.status === 'in_progress' && still === 0;
rec('SM-11', `POST=${cp.status} change=${cp.json?.change?.code}; before=${before}; withdraw=${wd.status}; 在途=${still}; 项目=${after.json?.project?.status}`, ok);
fs.writeFileSync('/workspace/pms-28ibeemc/p1-test-runtime/results-p2-sm11.json', JSON.stringify(out, null, 2));
