import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RT = '/workspace/pms-28ibeemc/p1-test-runtime';
const CWD = '/workspace/pms-28ibeemc/p2-final2';
const MAIN = 'http://127.0.0.1:3311';
const DB_MAIN = `${RT}/data-p2f2/pms.db`;
const OUT = RT;
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
class C {
  constructor(base = MAIN) { this.base = base; this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {}; if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(this.base + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, text, headers: r.headers };
  }
}
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;
const dbGet = (db, q, ...a) => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbAll = (db, q, ...a) => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const dbRun = (db, q, ...a) => { const d = new DatabaseSync(db); try { return d.prepare(q).run(...a); } finally { d.close(); } };

async function copyDir(src, dst) {
  const d = new DatabaseSync(`${src}/pms.db`); d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); d.close();
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

function insertProjects(db, from, count) {
  const d = new DatabaseSync(db);
  const tpl = d.prepare('SELECT * FROM projects WHERE id = 4').get();
  const now = new Date().toISOString();
  for (let i = 0; i < count; i += 1) {
    const n = from + i;
    d.prepare(
      `INSERT INTO projects (code, name, description, goal, owner, status, priority, startDate, endDate, createdAt, updatedAt, departmentId, version)
       VALUES (?, ?, ?, ?, ?, 'in_progress', 'P2', ?, ?, ?, ?, ?, 1)`
    ).run(`PM-2026-${100 + n}`, `P2 终验 SQL 项目 ${n}`, '', '', tpl.owner, tpl.startDate || '2026-12-01', tpl.endDate || '2027-03-31', now, now, tpl.departmentId);
  }
  const total = d.prepare('SELECT COUNT(*) c FROM projects').get().c;
  d.close();
  return total;
}

async function startServer(port, dataDir, env = {}) {
  const child = spawn('node', ['server/index.js'], {
    cwd: CWD,
    env: { ...process.env, HOME: '/tmp/npmhome', PMS_DATA_DIR: dataDir, PORT: String(port), ...env },
    stdio: 'ignore'
  });
  for (let i = 0; i < 80; i += 1) {
    await new Promise((res) => setTimeout(res, 500));
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).status === 200) return child; } catch {}
  }
  throw new Error(`server ${port} 未就绪`);
}
const stopServer = async (child) => { child.kill('SIGTERM'); await new Promise((res) => setTimeout(res, 1500)); };
const login = async (base, username, password) => { const c = new C(base); const r = await c.req('POST', '/api/auth/login', { username, password }); if (r.status !== 200) throw new Error(`${username} login ${r.status}`); return c; };

/* ---------- P2F-01/02：20 项目真实 SQL ---------- */
const SQL_DB = `${RT}/data-p2f2-sql/pms.db`;
await copyDir(`${RT}/data-p2f2`, `${RT}/data-p2f2-sql`);
const total20 = insertProjects(SQL_DB, 1, 16);
let child = await startServer(3412, `${RT}/data-p2f2-sql`, { PMS_P2_SQL_TRACE: '1' });
let cli = await login('http://127.0.0.1:3412', 'admin', 'Admin@12345');
const l20 = await cli.req('GET', '/api/projects?page=1&size=100');
const b20 = await cli.req('GET', '/api/projects/board');
const meta20 = { summary: l20.json?.meta?.summarySqlCount, request: l20.json?.meta?.requestSqlCount };
const bMeta20 = { summary: b20.json?.meta?.summarySqlCount, request: b20.json?.meta?.requestSqlCount };
const total22 = insertProjects(SQL_DB, 17, 2);
const l22 = await cli.req('GET', '/api/projects?page=1&size=100');
const b22 = await cli.req('GET', '/api/projects/board');
const meta22 = { summary: l22.json?.meta?.summarySqlCount, request: l22.json?.meta?.requestSqlCount };
const bMeta22 = { summary: b22.json?.meta?.summarySqlCount, request: b22.json?.meta?.requestSqlCount };
const listTotal20 = l20.json?.total ?? l20.json?.items?.length;
const okSql1 = l20.status === 200 && total20 === 20 && listTotal20 === 20 && Number(meta20.summary) <= 10 && Number(meta22.summary) <= 10 && meta22.summary === meta20.summary;
rec('P2F-01', '性能', '20 项目列表真实 SQL 装配 ≤10 且不增长', ['20 项目 GET /api/projects', '增至 22 项目复测'], 'summarySqlCount ≤10 且两次相等', `项目=${total20}→${total22}; list total=${listTotal20}; meta20=${JSON.stringify(meta20)}; meta22=${JSON.stringify(meta22)}`, okSql1 ? 'PASS' : 'FAIL', 'requestSqlCount 为整请求固定成本，单独记录');
const okSql2 = b20.status === 200 && Number(bMeta20.summary) <= 10 && Number(bMeta22.summary) <= 10 && bMeta22.summary === bMeta20.summary;
rec('P2F-02', '性能', '看板真实 SQL 装配 ≤10 且不增长', ['20 项目 GET /api/projects/board', '22 项目复测'], 'summarySqlCount ≤10 且两次相等', `board20=${JSON.stringify(bMeta20)}; board22=${JSON.stringify(bMeta22)}`, okSql2 ? 'PASS' : 'FAIL', '');
await stopServer(child);

/* ---------- P2F-06：存量进度回填幂等 ---------- */
await copyDir(`${RT}/data-p2f2`, `${RT}/data-p2f2-mig`);
const marker0 = dbGet(`${RT}/data-p2f2-mig/pms.db`, "SELECT value FROM schemaMeta WHERE key='p2.progress.backfill'");
const srcMarker = marker0 ? JSON.parse(marker0.value) : null;
const checksum = (db) => JSON.stringify(dbAll(db, 'SELECT id, progress, acHours, remainingHours FROM tasks ORDER BY id'));
const sum0 = checksum(`${RT}/data-p2f2-mig/pms.db`);
const zeroRows0 = dbGet(`${RT}/data-p2f2-mig/pms.db`, 'SELECT COUNT(*) c FROM tasks WHERE progress > 0 AND COALESCE(acHours,0)=0 AND COALESCE(remainingHours,0)=0 AND COALESCE(acceptanceStatus,\'\')!=\'approved\' AND COALESCE(measureMethod,\'remaining\')=\'remaining\'').c;
child = await startServer(3414, `${RT}/data-p2f2-mig`);
await stopServer(child);
const marker1 = dbGet(`${RT}/data-p2f2-mig/pms.db`, "SELECT value FROM schemaMeta WHERE key='p2.progress.backfill'");
const sum1 = checksum(`${RT}/data-p2f2-mig/pms.db`);
child = await startServer(3414, `${RT}/data-p2f2-mig`);
await stopServer(child);
const marker2 = dbGet(`${RT}/data-p2f2-mig/pms.db`, "SELECT value FROM schemaMeta WHERE key='p2.progress.backfill'");
const sum2 = checksum(`${RT}/data-p2f2-mig/pms.db`);
const m1 = marker1 ? JSON.parse(marker1.value) : null;
const m2 = marker2 ? JSON.parse(marker2.value) : null;
const okBackfill = srcMarker && Number(srcMarker.changed) > 0 && m1 && Number(m2?.changed) === 0 && sum1 === sum2 && zeroRows0 === 0;
rec('P2F-06', '迁移', '存量任务进度回填幂等', ['读取首次回填 marker', '复制主库连续启动两次', '比对 marker 与任务工时'], '首次 changed>0；第二次 changed=0；任务 AC/剩余工时不变', `源 marker=${JSON.stringify(srcMarker)}; 首次=${JSON.stringify(m1)}; 二次=${JSON.stringify(m2)}; 未回填残留=${zeroRows0}; 校验和一致=${sum1 === sum2}`, okBackfill ? 'PASS' : 'FAIL', '');

/* ---------- P2F-03：详情瘦身与任务接口 ---------- */
const admin = await login(MAIN, 'admin', 'Admin@12345');
const slim = await admin.req('GET', '/api/projects/4');
const full = await admin.req('GET', '/api/projects/4?full=1');
const tasksApi = await admin.req('GET', '/api/projects/4/tasks');
const slimTasks = Array.isArray(slim.json?.project?.tasks) ? slim.json.project.tasks.length : null;
const flatCount = (arr) => (arr || []).reduce((n, x) => n + 1 + (Array.isArray(x.children) ? flatCount(x.children) : 0), 0);
const fullTasks = Array.isArray(full.json?.project?.tasks) ? flatCount(full.json.project.tasks) : null;
const apiCount = tasksApi.json?.count ?? tasksApi.json?.items?.length;
const apiFlat = flatCount(tasksApi.json?.items);
const okDetail = slim.status === 200 && slim.json?.full === false && slimTasks === null && fullTasks > 0 && tasksApi.status === 200 && apiCount === fullTasks && apiFlat === fullTasks;
rec('P2F-03', '详情', '详情默认瘦身 + 任务页签独立接口', ['GET /api/projects/4', 'GET ?full=1', 'GET /:id/tasks'], '默认无任务树；full=1 与 tasks 接口任务总数一致', `slim.full=${slim.json?.full} slimTasks=${slimTasks}; full 树任务=${fullTasks}; api count=${apiCount}; api 树任务=${apiFlat}`, okDetail ? 'PASS' : 'FAIL', '');

/* ---------- P2F-07：window 时间窗 ---------- */
const winCurrent = await admin.req('GET', '/api/board/departments/1?window=current');
const win30 = await admin.req('GET', '/api/board/departments/1?window=30');
const win90 = await admin.req('GET', '/api/board/departments/1?window=90');
const winCustom = await admin.req('GET', '/api/board/departments/1?window=custom&from=2026-11-01&to=2026-11-30');
const winBad = await admin.req('GET', '/api/board/departments/1?window=abc');
const winBadCustom = await admin.req('GET', '/api/board/departments/1?window=custom&from=2026-12-01&to=2026-11-01');
const wOf = (r) => r.json?.metrics?.window || r.json?.window || null;
const wCurrent = wOf(winCurrent); const w30 = wOf(win30); const wCustom = wOf(winCustom);
const okWin = winCurrent.status === 200 && win30.status === 200 && win90.status === 200 && winCustom.status === 200
  && winBad.status === 400 && code(winBad) === 'INVALID_WINDOW' && winBadCustom.status === 400 && code(winBadCustom) === 'INVALID_WINDOW'
  && wCurrent && wCurrent.key === 'current' && w30 && w30.applied === true && wCustom && wCustom.from === '2026-11-01' && wCustom.to === '2026-11-30';
rec('P2F-07', '看板', 'window 时间窗 current/30/60/90/custom', ['GET board window=current/30/90/custom', 'window=abc', 'custom 反向区间'], '合法 200 且回显 window；非法 400 INVALID_WINDOW', `current=${JSON.stringify(wCurrent)}; 30=${JSON.stringify(w30)}; custom=${JSON.stringify(wCustom)}; bad=${say(winBad)}; badCustom=${say(winBadCustom)}`, okWin ? 'PASS' : 'FAIL', '');

/* ---------- P2F-04：点检 CSV 全量 ---------- */
const period = (await admin.req('GET', '/api/board/departments/1')).json?.period;
const pStart = period?.start || '2026-12-13';
const pEnd = period?.end || '2026-12-26';
dbRun(DB_MAIN, 'DELETE FROM managementCheckins WHERE note LIKE ?', 'P2F-04%');
const maxRev = Number(dbGet(DB_MAIN, 'SELECT COALESCE(MAX(revision),0) m FROM managementCheckins WHERE projectId=4 AND periodStart=?', pStart)?.m || 0);
const dIns = new DatabaseSync(DB_MAIN);
const now = new Date().toISOString();
for (let i = 1; i <= 150; i += 1) {
  dIns.prepare(
    `INSERT INTO managementCheckins (projectId, departmentId, periodStart, periodEnd, revision, conclusion, risks, actions, nextSteps, note, checkinBy, createdAt, updatedAt)
     VALUES (4, 1, ?, ?, ?, 'on_track', 'P2F-04 风险', 'P2F-04 行动', 'P2F-04 下一步', ?, '罗川', ?, ?)`
  ).run(pStart, pEnd, maxRev + i, `P2F-04 批量点检 ${i}`, now, now);
}
dIns.close();
const exp = await admin.req('GET', `/api/board/departments/1/export?type=checkins&periodStart=${pStart}`);
const lines = String(exp.text || '').replace(/^\uFEFF/, '').split('\n').filter((x) => x.trim());
const dataRows = Math.max(0, lines.length - 2);
const okCsv = exp.status === 200 && dataRows >= 150 && lines[0].startsWith('# 口径') && lines[1].includes('revision');
rec('P2F-04', '看板', '点检 CSV 导出全量（>100 行不截断）', ['插入 150 条同周期点检', 'GET export type=checkins'], '200；导出行数 ≥150；首行口径、次行表头', `status=${exp.status}; 数据行=${dataRows}; header=${lines[1]?.slice(0, 40)}`, okCsv ? 'PASS' : 'FAIL', `period=${pStart}~${pEnd}`);
dbRun(DB_MAIN, 'DELETE FROM managementCheckins WHERE note LIKE ?', 'P2F-04%');

/* ---------- P2F-05：验收重复决策 409 ---------- */
const pendingBefore = await admin.req('GET', '/api/acceptances?status=pending');
let accId = (pendingBefore.json?.acceptances || []).find((x) => x.taskId === 18)?.id;
if (!accId) {
  dbRun(DB_MAIN, "DELETE FROM taskAcceptances WHERE taskId=18 AND result='pending'");
  const dd = new DatabaseSync(DB_MAIN);
  const r = dd.prepare("INSERT INTO taskAcceptances (taskId, applicant, result, reason, reviewer, appliedAt, evidence) VALUES (18,'周扬','pending','P2F-05 验收重复决策','林一',?,'[]')").run(new Date().toISOString());
  accId = Number(r.lastInsertRowid); dd.close();
}
const dec1 = await admin.req('POST', `/api/acceptances/${accId}/decision`, { result: 'approved', reason: 'P2F-05 首次通过' });
const dec2 = await admin.req('POST', `/api/acceptances/${accId}/decision`, { result: 'approved', reason: 'P2F-05 重复通过' });
const okAcc = dec1.status === 200 && dec2.status === 409 && code(dec2) === 'ACCEPTANCE_ALREADY_DECIDED';
rec('P2F-05', '验收', '重复验收决策 409', ['首次 approved', '再次 approved'], '首次 200；重复 409 ACCEPTANCE_ALREADY_DECIDED', `${say(dec1)} / ${say(dec2)}；acceptance=${accId}`, okAcc ? 'PASS' : 'FAIL', '');

/* ---------- P2F-08：动态事件与 linked=1 ---------- */
const act = await admin.req('GET', '/api/projects/4/activity?linked=1&size=100');
const items = act.json?.items || act.json?.events || [];
const linkedGroups = new Set(['requirement', 'project', 'change', 'approval', 'issue', 'acceptance', 'version']);
const badGroups = [...new Set(items.map((x) => x.group).filter((g) => !linkedGroups.has(g)))];
const hasAcc = items.some((x) => String(x.type).startsWith('acceptance.'));
const dbAcc = dbGet(DB_MAIN, "SELECT COUNT(*) c FROM activityEvents WHERE projectId=4 AND type='acceptance.approved'").c;
const okAct = act.status === 200 && items.length > 0 && badGroups.length === 0 && hasAcc && dbAcc >= 1;
rec('P2F-08', '动态', '验收事件实时落库与 linked=1 链路筛选', ['验收通过后查 activityEvents', 'GET activity?linked=1'], '存在 acceptance.approved；linked 结果只含链路分组', `items=${items.length}; 非链路组=${badGroups.join(',') || '无'}; acceptance 事件=${dbAcc}`, okAct ? 'PASS' : 'FAIL', '');

/* ---------- P2F-09：点检锚点默认与未开始 ---------- */
const backupDb = (() => {
  const dir = `${RT}/data-p2f2/backups`;
  const file = fs.readdirSync(dir).filter((x) => /^pms-pre-p0-.*\.db$/.test(x)).sort().pop();
  return file ? `${dir}/${file}` : '';
})();
const anchorRaw = fs.existsSync(backupDb) ? dbGet(backupDb, "SELECT value FROM appConfig WHERE key='managementCheckinAnchorDate'")?.value : null;
let anchorBackup = null;
try { anchorBackup = anchorRaw ? JSON.parse(anchorRaw) : null; } catch { anchorBackup = anchorRaw; }
dbRun(DB_MAIN, "INSERT OR REPLACE INTO appConfig (key,value,updatedAt) VALUES ('managementCheckinAnchorDate','2027-01-04',?)", new Date().toISOString());
const boardNotStarted = await admin.req('GET', '/api/board/departments/1');
const luo = new C(MAIN);
await luo.req('POST', '/api/auth/login', { username: 'luochuan', password: 'Passw0rd@2026' });
const drill = await admin.req('GET', '/api/board/departments/1/projects/4');
const snap = drill.json?.currentSnapshot || {};
const ckNotStarted = await luo.req('POST', '/api/management-checkins', { projectId: 4, expectedVersion: snap.snapshotRevision, expectedSnapshot: snap.snapshotVersion, conclusion: 'on_track', risks: '', actions: '', nextSteps: '', note: 'P2F-09 未来周期' });
dbRun(DB_MAIN, "INSERT OR REPLACE INTO appConfig (key,value,updatedAt) VALUES ('managementCheckinAnchorDate','2026-11-01',?)", new Date().toISOString());
const okAnchor = anchorBackup === '2027-01-04' && boardNotStarted.status === 200 && ckNotStarted.status === 409 && code(ckNotStarted) === 'CHECKIN_NOT_STARTED';
rec('P2F-09', '点检', '点检锚点默认值与未开始拒绝', ['读取初始备份 appConfig', '锚点=2027-01-04 时提交点检'], '默认锚点 2027-01-04；未开始提交 409 CHECKIN_NOT_STARTED', `默认=${anchorBackup}; board=${say(boardNotStarted)} period=${boardNotStarted.json?.period?.start}; 提交=${say(ckNotStarted)}`, okAnchor ? 'PASS' : 'FAIL', '测试后已恢复锚点 2026-11-01');

/* ---------- P2F-10：抽屉样式全局化 ---------- */
const assets = fs.readdirSync(`${CWD}/dist/assets`);
const cssFiles = assets.filter((x) => x.endsWith('.css'));
const drawerIn = cssFiles.filter((f) => fs.readFileSync(`${CWD}/dist/assets/${f}`, 'utf8').includes('.drawer-'));
const mainCss = cssFiles.find((f) => /^index-/.test(f));
const okCss = Boolean(mainCss) && drawerIn.includes(mainCss);
rec('P2F-10', 'UI', '抽屉样式进入全局 base.css', ['检查构建产物 CSS 选择器'], '主 CSS（index-*.css）包含 .drawer-*', `css=${cssFiles.join(',')}; 含 drawer 的=${drawerIn.join(',')}`, okCss ? 'PASS' : 'FAIL', '');

fs.writeFileSync(`${OUT}/results-p2-final.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
console.log(`\n完成 ${results.length}：${JSON.stringify(c)}`);
