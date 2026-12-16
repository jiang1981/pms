import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RT = '/workspace/pms-28ibeemc/p1-test-runtime';
const SRC = `${RT}/data-p2f2`;
const DATA = `${RT}/data-p2f2-flags`;
const OUT = RT;
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
if (!fs.existsSync(DATA)) fs.cpSync(SRC, DATA, { recursive: true });
const db = new DatabaseSync(`${DATA}/pms.db`, { readOnly: true });
const before = {
  milestones: db.prepare('SELECT COUNT(*) c FROM projectMilestones').get().c,
  checkins: db.prepare('SELECT COUNT(*) c FROM managementCheckins').get().c,
  links: db.prepare('SELECT COUNT(*) c FROM projectRequirements').get().c
};
db.close();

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
let BASE = '';
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;

async function start(port, env) {
  BASE = `http://127.0.0.1:${port}`;
  const child = spawn('node', ['server/index.js'], {
    cwd: '/workspace/pms-28ibeemc/p2-final2',
    env: { ...process.env, PMS_DATA_DIR: DATA, PORT: String(port), ...env },
    stdio: 'ignore'
  });
  for (let i = 0; i < 60; i += 1) {
    await new Promise((res) => setTimeout(res, 500));
    try { const h = await fetch(`${BASE}/api/health`); if (h.status === 200) return child; } catch {}
  }
  throw new Error(`server ${port} 未就绪`);
}
async function stop(child) {
  child.kill('SIGTERM');
  await new Promise((res) => setTimeout(res, 1200));
}
async function loginAdmin() {
  const c = new C();
  const r = await c.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
  if (r.status !== 200) throw new Error(`admin login ${r.status}`);
  return c;
}

/* 全开基线 */
let child = await start(3341, {});
let admin = await loginAdmin();
const baseState = await admin.req('GET', '/api/projects/4/transitions');
const baseBoard = await admin.req('GET', '/api/board/departments/1');
const baseTrace = await admin.req('GET', '/api/entities/project/4/links?depth=1');
const baseMs = await admin.req('GET', '/api/projects/4/milestones');
await stop(child);
rec('P2-FLAG-01', '开关', '默认全开基线', ['启动默认环境', '访问 state/board/trace/milestone'], '4 个入口均 200',
  `state=${baseState.status}; board=${baseBoard.status}; trace=${baseTrace.status}; milestone=${baseMs.status}`,
  baseState.status === 200 && baseBoard.status === 200 && baseTrace.status === 200 && baseMs.status === 200 ? 'PASS' : 'FAIL');

/* PMS_P2_STATE=0 */
child = await start(3342, { PMS_P2_STATE: '0' });
admin = await loginAdmin();
const s1 = await admin.req('GET', '/api/projects/4/transitions');
const s2 = await admin.req('POST', '/api/projects/4/transition', { action: 'pause' });
const s3 = await admin.req('GET', '/api/board/departments/1');
await stop(child);
rec('P2-FLAG-02', '开关', 'PMS_P2_STATE=0', ['关闭状态机', 'GET transitions', 'POST transition', 'GET board'], 'transitions/transition 503 P2_STATE_DISABLED；board 仍 200',
  `${say(s1)} / ${say(s2)} / board=${s3.status}`,
  s1.status === 503 && code(s1) === 'P2_STATE_DISABLED' && s2.status === 503 && s3.status === 200 ? 'PASS' : 'FAIL');

/* PMS_P2_BOARD=0 */
child = await start(3343, { PMS_P2_BOARD: '0' });
admin = await loginAdmin();
const b1 = await admin.req('GET', '/api/board/departments/1');
const b2 = await admin.req('GET', '/api/board/departments/1/export?type=projects');
const b3 = await admin.req('GET', '/api/projects/4/milestones');
await stop(child);
rec('P2-FLAG-03', '开关', 'PMS_P2_BOARD=0', ['关闭看板', 'GET board', 'GET export', 'GET milestones'], 'board/export 404 P2_BOARD_DISABLED；milestones 仍 200',
  `${say(b1)} / ${say(b2)} / ms=${b3.status}`,
  b1.status === 404 && code(b1) === 'P2_BOARD_DISABLED' && b2.status === 404 && b3.status === 200 ? 'PASS' : 'FAIL');

/* PMS_P2_TRACE=0 + PMS_P2_MILESTONE=0 */
child = await start(3344, { PMS_P2_TRACE: '0', PMS_P2_MILESTONE: '0' });
admin = await loginAdmin();
const t1 = await admin.req('GET', '/api/entities/project/4/links?depth=1');
const t2 = await admin.req('POST', '/api/entities/project/4/links', { relation: 'projectRequirement', targetType: 'requirement', targetId: 4 });
const m1 = await admin.req('GET', '/api/projects/4/milestones');
const m2 = await admin.req('POST', '/api/projects/4/milestones/derive', {});
const s4 = await admin.req('GET', '/api/projects/4/transitions');
await stop(child);
rec('P2-FLAG-04', '开关', 'PMS_P2_TRACE=0 / MILESTONE=0', ['关闭链路与里程碑', 'GET/POST links', 'GET milestones/derive', 'GET transitions'], 'links/milestones 404 对应开关码；transitions 仍 200',
  `${say(t1)} / ${say(t2)} / ${say(m1)} / ${say(m2)} / state=${s4.status}`,
  t1.status === 404 && code(t1) === 'P2_TRACE_DISABLED' && t2.status === 404 && m1.status === 404 && code(m1) === 'P2_MILESTONE_DISABLED' && m2.status === 404 && s4.status === 200 ? 'PASS' : 'FAIL');

/* 数据保留 */
const db2 = new DatabaseSync(`${DATA}/pms.db`, { readOnly: true });
const after = {
  milestones: db2.prepare('SELECT COUNT(*) c FROM projectMilestones').get().c,
  checkins: db2.prepare('SELECT COUNT(*) c FROM managementCheckins').get().c,
  links: db2.prepare('SELECT COUNT(*) c FROM projectRequirements').get().c
};
db2.close();
rec('P2-FLAG-05', '开关', '关闭开关后数据保留', ['对比关闭前后表行数'], '里程碑/点检/链路数据不丢失',
  `milestones=${before.milestones}→${after.milestones}; checkins=${before.checkins}→${after.checkins}; links=${before.links}→${after.links}`,
  before.milestones === after.milestones && before.checkins === after.checkins && before.links === after.links ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p2-flags.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
console.log(`\n完成 ${results.length}：${JSON.stringify(c)}`);
