import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3313';
const DB = '/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg/pms.db';
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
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
const dbGet = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbRun = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };
const code = (r) => r.json?.code || '';
const say = (r) => (r ? `${r.status}${code(r) ? ' ' + code(r) : ''}` : 'null');
const admin = new C();
await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });

/* SM-10 八个动作覆盖 */
const leftover = dbGet("SELECT id FROM projectChanges WHERE projectId=4 AND status='reviewing' ORDER BY id DESC LIMIT 1");
if (leftover) await admin.req('POST', `/api/projects/changes/${leftover.id}/withdraw`, {});
const proj0 = dbGet('SELECT status FROM projects WHERE id=4').status;
if (proj0 === 'on_hold') {
  const th = await admin.req('GET', '/api/projects/4/transitions');
  await admin.req('POST', '/api/projects/4/transition', { action: 'resume', expectedVersion: th.json.version });
}
let t = await admin.req('GET', '/api/projects/4/transitions');
const pause = await admin.req('POST', '/api/projects/4/transition', { action: 'pause', expectedVersion: t.json.version, reason: 'SM-10 动作覆盖：暂停' });
const tHold = await admin.req('GET', '/api/projects/4/transitions');
const resumeAct = (tHold.json.actions || []).find((a) => a.action === 'resume');
const resume = await admin.req('POST', '/api/projects/4/transition', { action: 'resume', expectedVersion: tHold.json.version });
const lists = {};
// SM-10 前提：restart 仅在 aborted 项目上可用，补一个 aborted 项目做夹具
const isoNow = new Date().toISOString();
const abortedId = Number(dbRun(
  `INSERT INTO projects (code,name,description,goal,owner,status,priority,startDate,endDate,departmentId,createdAt,updatedAt)
   VALUES ('P2SM-ABORTED','SM-10 aborted 夹具','','','陈晨','aborted','P3','2026-12-01','2027-03-31',1,?,?)`,
  isoNow, isoNow
).lastInsertRowid);
const loopIds = [2, 3, 4, abortedId];
for (const id of loopIds) lists[id] = (await admin.req('GET', `/api/projects/${id}/transitions`)).json.actions || [];
const union = new Set(Object.values(lists).flat().map((a) => a.action));
if (resumeAct) union.add('resume');
const need = ['start', 'pause', 'resume', 'complete', 'abort', 'restart', 'change_period', 'change_structure'];
const missing = need.filter((a) => !union.has(a));
const approveActions = new Set(Object.values(lists).flat().filter((a) => a.mode === 'approval').map((a) => a.action));
const ok10 = pause.status === 200 && resume.status === 200 && missing.length === 0
  && ['complete', 'abort', 'restart', 'change_period', 'change_structure'].every((a) => approveActions.has(a));
rec('SM-10', '状态机', '8 个动作全覆盖与模式', ['暂停/查看 resume/恢复', '汇总项目 2/3/4 可用动作'], '八个动作齐全；complete/abort/restart/change_* 为 approval 模式',
  `missing=${missing.join(',') || '无'}; approval=${[...approveActions].join(',')}; pause=${say(pause)}; resume=${say(resume)}`, ok10 ? 'PASS' : 'FAIL');

/* SM-11 change_period 发起 */
const stale = dbGet("SELECT id FROM projectChanges WHERE projectId=4 AND status='reviewing' ORDER BY id DESC LIMIT 1");
if (stale) await admin.req('POST', `/api/projects/changes/${stale.id}/withdraw`, {});
t = await admin.req('GET', '/api/projects/4/transitions');
const cp = await admin.req('POST', '/api/projects/4/transition', {
  action: 'change_period',
  expectedVersion: t.json.version,
  reason: 'SM-11 周期变更：P2 回归验证发起链路',
  payload: { startDate: '2026-12-01', endDate: '2027-12-31' }
});
const changeId = cp.json?.change?.id || null;
const chg = changeId ? dbGet('SELECT id,status FROM projectChanges WHERE id=?', changeId) : null;
const wd = changeId ? await admin.req('POST', `/api/projects/changes/${changeId}/withdraw`, {}) : null;
const afterChg = dbGet("SELECT COUNT(*) c FROM projectChanges WHERE projectId=4 AND status='reviewing'").c;
const ok11 = cp.status === 202 && chg?.status === 'reviewing' && wd?.status === 200 && afterChg === 0
  && dbGet('SELECT status FROM projects WHERE id=4').status === 'in_progress';
rec('SM-11', '状态机', 'change_period 发起与撤回', ['change_period 提交周期变更', '撤回变更审批'], '202 创建 projectChange 实例；撤回 200；项目保持 in_progress',
  `${say(cp)} change=${cp.json?.change?.code}; inst=${chg?.id}; withdraw=${say(wd)}; 在途=${afterChg}; 项目=${dbGet('SELECT status FROM projects WHERE id=4').status}`, ok11 ? 'PASS' : 'FAIL');

/* SM-12 change_structure 参数校验 */
const cs = await admin.req('POST', '/api/projects/4/transition', {
  action: 'change_structure',
  reason: 'SM-12 结构调整：空 items 应被拒绝',
  items: []
});
const ok12 = cs.status === 400 && code(cs) === 'INVALID_CHANGE_ITEM';
rec('SM-12', '状态机', 'change_structure 参数校验', ['change_structure items=[]'], '400 INVALID_CHANGE_ITEM', say(cs), ok12 ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p2-sm.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
console.log(`\n完成 ${results.length}：${JSON.stringify(c)}`);
