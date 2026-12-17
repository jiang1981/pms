import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.PMS_BASE || 'http://127.0.0.1:3311';
const DATA = process.env.PMS_TEST_DATA || '/workspace/pms-28ibeemc/p1-test-runtime/data-p5';
const DB = `${DATA}/pms.db`;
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
    return { status: r.status, json: j, headers: r.headers, text };
  }
}
const code = (r) => r.json?.code || '';
const say = (r) => (r ? `${r.status}${code(r) ? ' ' + code(r) : ''}` : 'null');
const dbGet = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbRun = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };

const admin = new C(); await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const luo = new C(); await luo.req('POST', '/api/auth/login', { username: 'luochuan', password: 'Passw0rd@2026' });
const gu = new C(); await gu.req('POST', '/api/auth/login', { username: 'guxing', password: 'Passw0rd@2026' });

/* EX-01 驳回后重新提交（projectClose） */
const LOGIN = {
  罗川: 'luochuan', 邵宁: 'shaoning', 陈晨: 'chenchen', 周扬: 'zhouyang', 顾行: 'guxing',
  谭静: 'tanjing', 吴畏: 'wuwei', 邹楠: 'zounan', 沈悦: 'shenyue'
};
let t = await admin.req('GET', '/api/projects/4/transitions');
const existing = dbGet("SELECT id FROM approvalInstances WHERE flowKey='projectClose' AND bizId=4 AND status='running' ORDER BY id DESC LIMIT 1");
let r = existing ? { status: 202, json: { approval: { id: existing.id } } } : await admin.req('POST', '/api/projects/4/transition', { action: 'abort', expectedVersion: t.json.version, reason: 'EX-01 驳回重提：首次提交' });
const inst1 = r.json?.approval?.id || null;
let rej = null; let instAfterRej = null; let projAfterRej = null;
if (inst1) {
  const d = await admin.req('GET', `/api/approvals/${inst1}`);
  const pending = (d.json?.nodes || []).find((n) => n.status === 'pending');
  const reviewer = pending?.reviewers?.[0];
  const uname = LOGIN[reviewer] || null;
  if (uname) {
    const cli = new C();
    const lg = await cli.req('POST', '/api/auth/login', { username: uname, password: 'Passw0rd@2026' });
    if (lg.json?.user?.mustChangePassword) await cli.req('POST', '/api/auth/change-password', { currentPassword: 'Passw0rd@2026', newPassword: 'Passw0rd@2026' });
    rej = await cli.req('POST', `/api/approvals/${inst1}/reject`, { nodeId: pending.id, expectedVersion: d.json.instance.version, note: 'EX-01 材料不足，驳回后补充重提', idempotencyKey: `ex01-reject-${Date.now()}` });
  }
  instAfterRej = (await admin.req('GET', `/api/approvals/${inst1}`)).json?.instance?.status;
  projAfterRej = dbGet('SELECT status FROM projects WHERE id=4').status;
}
t = await admin.req('GET', '/api/projects/4/transitions');
const r2 = await admin.req('POST', '/api/projects/4/transition', { action: 'abort', expectedVersion: t.json.version, reason: 'EX-01 驳回重提：补充材料后二次提交' });
const inst2 = r2.json?.approval?.id || null;
let wd = null;
if (inst2) wd = await admin.req('POST', `/api/approvals/${inst2}/withdraw`, { reason: 'EX-01 测试清理：撤回二次提交', idempotencyKey: `ex01-withdraw-${Date.now()}` });
const okEx1 = Boolean(inst1) && rej?.status === 200 && instAfterRej === 'rejected' && projAfterRej === 'in_progress'
  && r2.status === 202 && inst2 && inst2 !== inst1 && wd?.status === 200
  && dbGet('SELECT status FROM projects WHERE id=4').status === 'in_progress';
rec('EX-01', '异常', '结项审批驳回后重新提交', ['abort 首次提交', '首节点驳回', '再次 abort', '撤回清理'], '驳回后项目保持 in_progress；可再次提交生成新实例 202', `首次=${say(r)}/inst=${inst1}; 驳回=${say(rej)}; 实例=${instAfterRej}; 项目=${projAfterRej}; 重提=${say(r2)}/inst=${inst2}; 撤回=${say(wd)}; 终态=${dbGet('SELECT status FROM projects WHERE id=4').status}`, okEx1 ? 'PASS' : 'FAIL');

/* EX-02 审计失败整体回滚 */
const ev0 = dbGet('SELECT COUNT(*) c FROM activityEvents WHERE projectId=4').c;
const st0 = dbGet('SELECT status, version FROM projects WHERE id=4');
let pause = { status: 0 }; let st1 = st0; let ev1 = ev0; let trigger = false;
try {
  dbRun("CREATE TRIGGER ex02_audit_fail BEFORE INSERT ON systemAuditLogs BEGIN SELECT RAISE(ABORT, 'audit down'); END");
  trigger = true;
  pause = await admin.req('POST', '/api/projects/4/transition', { action: 'pause', expectedVersion: st0.version, reason: 'EX-02 审计故障注入' });
  st1 = dbGet('SELECT status, version FROM projects WHERE id=4');
  ev1 = dbGet('SELECT COUNT(*) c FROM activityEvents WHERE projectId=4').c;
} finally {
  if (trigger) dbRun('DROP TRIGGER IF EXISTS ex02_audit_fail');
}
const okEx2 = pause.status === 500 && st1.status === st0.status && Number(st1.version) === Number(st0.version) && ev1 === ev0;
rec('EX-02', '异常', '审计写入失败整体回滚', ['登录后建审计失败触发器', 'pause 项目4', '核对状态/版本/事件'], '500；项目状态与版本不变；无新增事件', `pause=${say(pause)}; 状态=${st0.status}→${st1.status}; 版本=${st0.version}→${st1.version}; 事件=${ev0}→${ev1}`, okEx2 ? 'PASS' : 'FAIL');

/* EX-03 未来周期写入拒绝（不落库） */
const cnt0 = dbGet('SELECT COUNT(*) c FROM projectStatusUpdates WHERE projectId=4').c;
const fut = await admin.req('POST', '/api/projects/4/status-updates', { periodStart: '2028-01-03', state: 'on_track', summary: 'EX-03 未来周期：应被拒绝且不落库。' });
const cnt1 = dbGet('SELECT COUNT(*) c FROM projectStatusUpdates WHERE projectId=4').c;
const okEx3 = fut.status === 409 && code(fut) === 'STATUS_UPDATE_PERIOD_CLOSED' && cnt1 === cnt0;
rec('EX-03', '异常', '未来周期写入拒绝且不落库', ['POST periodStart=2028-01-03', '核对计数'], '409 STATUS_UPDATE_PERIOD_CLOSED；计数不变', `${say(fut)}; 行数=${cnt0}→${cnt1}`, okEx3 ? 'PASS' : 'FAIL');

/* EX-04 导出超限（三种类型） */
dbRun("INSERT OR REPLACE INTO appConfig (key,value,updatedAt) VALUES ('boardExportMaxRows','1',?)", new Date().toISOString());
const e1 = await admin.req('GET', '/api/board/departments/1/export?type=projects');
const e2 = await admin.req('GET', '/api/board/departments/1/export?type=checkins');
const e3 = await admin.req('GET', '/api/board/departments/1/export?type=metrics');
dbRun("INSERT OR REPLACE INTO appConfig (key,value,updatedAt) VALUES ('boardExportMaxRows','5000',?)", new Date().toISOString());
const okEx4 = [e1, e2, e3].every((x) => x.status === 413 && code(x) === 'EXPORT_TOO_LARGE');
rec('EX-04', '异常', 'CSV 导出超限拒绝', ['上限=1 后导出 projects/checkins/metrics'], '三类均 413 EXPORT_TOO_LARGE', `${say(e1)} / ${say(e2)} / ${say(e3)}`, okEx4 ? 'PASS' : 'FAIL');

/* EX-05 跨部门 403/404 */
const nf = await luo.req('GET', '/api/board/departments/999');
const crossDept = await luo.req('GET', '/api/board/departments/2');
const crossDrill = await luo.req('GET', '/api/board/departments/2/projects/4');
const missingProject = await admin.req('GET', '/api/entities/project/9999/links?depth=1');
const luoProj3 = await luo.req('GET', '/api/entities/project/3/links?depth=1');
const okEx5 = nf.status === 404 && code(nf) === 'DEPARTMENT_NOT_FOUND'
  && crossDept.status === 403 && code(crossDept) === 'DEPARTMENT_FORBIDDEN'
  && crossDrill.status === 403
  && missingProject.status === 404
  && luoProj3.status === 404 && code(luoProj3) === 'ENTITY_NOT_FOUND';
rec('EX-05', '异常', '跨部门与不存在实体 403/404', ['罗川看 dept999', '罗川看 dept2', '罗川下钻 dept2/project4', 'entity project9999', '罗川 entity project3（跨部门）'], '404 DEPARTMENT_NOT_FOUND；403 DEPARTMENT_FORBIDDEN；404 链路根不可见/不存在', `${say(nf)} / ${say(crossDept)} / drift=${say(crossDrill)} / ${say(missingProject)} / luo3=${say(luoProj3)}`, okEx5 ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p2-ex.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
console.log(`\n完成 ${results.length}：${JSON.stringify(c)}`);
