import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3313';
const DB = process.env.PMS_TEST_DB || '/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg-reg/pms.db';
const results = [];
const rec = (id, area, title, steps, expected, actual, status) => {
  results.push({ id, area, title, steps, expected, actual, status });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const say = (r) => `${r.status}${r.json?.code ? ' ' + r.json.code : ''}`;
const dbRun = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };
class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {}; if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { j = t; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, text: t };
  }
}
const admin = new C(); await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const luo = new C(); await luo.req('POST', '/api/auth/login', { username: 'luochuan', password: 'Passw0rd@2026' });

const r = await admin.req('GET', '/api/board/departments/1');
const m = r.json?.metrics || {};
const needMetrics = ['projects', 'onTimeRate', 'risk', 'progress', 'milestones', 'checkins', 'issues', 'acceptance', 'statusUpdate', 'tasks', 'freshness'];
const okB = r.status === 200 && needMetrics.every((k) => k in m) && r.json?.scope?.includeSub === true && r.json?.period?.cycle === 'biweekly';
rec('BD-01', '部门看板', '11 项指标与双周期', ['GET board dept1'], 'metrics 含 11 键，scope/period 正确', `missing=${needMetrics.filter((k) => !(k in m)).join(',') || '无'}; period=${r.json?.period?.start}~${r.json?.period?.end}; issues=${JSON.stringify(m.issues)}`, okB ? 'PASS' : 'FAIL');

const b0 = await admin.req('GET', '/api/board/departments/1?includeSub=0');
const b1 = await admin.req('GET', '/api/board/departments/1?includeSub=1');
rec('BD-02', '部门看板', 'departmentAndSub 范围', ['includeSub=0/1'], '两次均 200，scope.includeSub 与 departmentIds 一致', `0=${b0.json?.scope?.includeSub}/${b0.json?.scope?.departmentIds}; 1=${b1.json?.scope?.includeSub}/${b1.json?.scope?.departmentIds}`, b0.status === 200 && b1.status === 200 && b0.json.scope.includeSub === false && b1.json.scope.includeSub === true ? 'PASS' : 'FAIL');

const bLuo = await luo.req('GET', '/api/board/departments/1');
const bLuo2 = await luo.req('GET', '/api/board/departments/2');
rec('BD-03', '部门看板', '跨部门 403', ['罗川看 dept1', '罗川看 dept2'], 'dept1 200，dept2 403', `${bLuo.status} / ${say(bLuo2)}`, bLuo.status === 200 && bLuo2.status === 403 ? 'PASS' : 'FAIL');

const drill = await admin.req('GET', '/api/board/departments/1/projects/4');
const laneItem = (r.json?.lanes || []).flatMap((l) => l.items || []).find((x) => x.id === 4);
const diff = laneItem && drill.json?.project ? JSON.stringify(laneItem.progress) === JSON.stringify(drill.json.project.progress) : false;
rec('BD-04', '部门看板', '列表/下钻进度 0 差异', ['看板 lane 项目4', '下钻项目4'], 'progress 完全一致', `list=${JSON.stringify(laneItem?.progress)}; drill=${JSON.stringify(drill.json?.project?.progress)}; issue=${JSON.stringify(laneItem?.issue)}`, diff ? 'PASS' : 'FAIL');

const ex = await admin.req('GET', '/api/board/departments/1/export?type=projects');
let bom = false; let header = '';
if (ex.status === 200) {
  const raw = await fetch(`${BASE}/api/board/departments/1/export?type=projects`, { headers: { cookie: [...admin.c].map(([k, v]) => `${k}=${v}`).join('; ') } });
  const buf = Buffer.from(await raw.arrayBuffer());
  bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  header = buf.slice(3, 40).toString('utf8').replace(/\n/g, '|');
}
rec('BD-05', '部门看板', 'CSV 导出', ['GET export type=projects'], '200 text/csv，带 BOM 与表头', `status=${ex.status}; bom=${bom}; header=${header}`, ex.status === 200 && bom ? 'PASS' : 'FAIL');

dbRun("INSERT OR REPLACE INTO appConfig (key,value,updatedAt) VALUES ('boardExportMaxRows','1',?)", new Date().toISOString());
const ex2 = await admin.req('GET', '/api/board/departments/1/export?type=projects');
dbRun("INSERT OR REPLACE INTO appConfig (key,value,updatedAt) VALUES ('boardExportMaxRows','5000',?)", new Date().toISOString());
rec('BD-06', '部门看板', '导出超限拒绝', ['boardExportMaxRows=1 后导出项目'], '413 EXPORT_TOO_LARGE', say(ex2), ex2.status === 413 && ex2.json?.code === 'EXPORT_TOO_LARGE' ? 'PASS' : 'FAIL');

fs.writeFileSync('/workspace/pms-28ibeemc/p1-test-runtime/results-p2-board.json', JSON.stringify(results, null, 2));
console.log(`\n完成 ${results.length}：${JSON.stringify(results.reduce((a, x) => ({ ...a, [x.status]: (a[x.status] || 0) + 1 }), {}))}`);
