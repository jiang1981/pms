import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RT = '/workspace/pms-28ibeemc/p1-test-runtime';
const CWD = '/workspace/pms-28ibeemc/p4-test';
const results = [];
const migResults = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const recMig = (id, area, title, steps, expected, actual, status, note = '') => {
  migResults.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const dbGet = (db, q, ...a) => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbRun = (db, q, ...a) => { const d = new DatabaseSync(db); try { return d.prepare(q).run(...a); } finally { d.close(); } };
const checkpoint = (db) => { const d = new DatabaseSync(db); d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); d.close(); };
const copyDir = (src, dst) => { checkpoint(`${src}/pms.db`); fs.rmSync(dst, { recursive: true, force: true }); fs.cpSync(src, dst, { recursive: true }); };
async function start(port, dataDir, env = {}) {
  const child = spawn('node', ['server/index.js'], { cwd: CWD, env: { ...process.env, HOME: '/tmp/npmhome', PMS_DATA_DIR: dataDir, PORT: String(port), ...env }, stdio: 'ignore' });
  for (let i = 0; i < 80; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).status === 200) return child; } catch {}
  }
  throw new Error(`server ${port} 未就绪`);
}
const stop = async (c) => { c.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 1500)); };
async function login(base, u, p) {
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
  let j = null; try { j = await r.json(); } catch {}
  return { ok: r.status === 200, cookie: r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; '), csrf: j?.session?.csrfToken || r.headers.get('x-pms-csrf') || '' };
}
const get = async (base, cookie, path) => {
  const r = await fetch(base + path, { headers: { cookie } });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, code: j?.code || '', json: j };
};

/* ---------------- P3 开关 ---------------- */
copyDir(`${RT}/data-p4`, `${RT}/data-p4-flags`);
const FDB = `${RT}/data-p4-flags/pms.db`;
const before = {
  reports: dbGet(FDB, 'SELECT COUNT(*) c FROM weeklyReports').c,
  runs: dbGet(FDB, 'SELECT COUNT(*) c FROM weeklyReportRuns').c,
  daily: dbGet(FDB, 'SELECT COUNT(*) c FROM dailyReports').c
};
let child = await start(3421, `${RT}/data-p4-flags`);
let base = 'http://127.0.0.1:3421';
let admin = await login(base, 'admin', 'Admin@12345');
let luo = await login(base, 'luochuan', 'Passw0rd@2026');
const onWeekly = await get(base, admin.cookie, '/api/weekly-reports');
const onDept = await get(base, luo.cookie, '/api/daily-reports?scope=department');
const onRun = dbGet(FDB, 'SELECT COUNT(*) c FROM weeklyReportRuns').c;
// 开关打开时权限不足仍 403（三个部门日报入口）
const gu = await login(base, 'guxing', 'Passw0rd@2026');
const guList = await get(base, gu.cookie, '/api/daily-reports?scope=department');
const guSummary = await get(base, gu.cookie, '/api/daily-reports/department-summary?departmentId=1');
const guExport = await get(base, gu.cookie, '/api/daily-reports/export?departmentId=1');
await stop(child);
rec('P3-F01', '开关', '默认全开基线', ['启动默认环境', 'weekly/daily dept', '无权限账号三入口'], 'weekly 与部门日报均 200；无权限 403', `weekly=${onWeekly.status}; dept=${onDept.status}; runs=${onRun}; gu=${guList.status}/${guList.code},${guSummary.status}/${guSummary.code},${guExport.status}/${guExport.code}`, onWeekly.status === 200 && onDept.status === 200 && [guList, guSummary, guExport].every((r) => r.status === 403) ? 'PASS' : 'FAIL');

child = await start(3422, `${RT}/data-p4-flags`, { PMS_P3_WEEKLY: '0' });
base = 'http://127.0.0.1:3422';
admin = await login(base, 'admin', 'Admin@12345');
luo = await login(base, 'luochuan', 'Passw0rd@2026');
const offList = await get(base, admin.cookie, '/api/weekly-reports');
const offGen = await fetch(`${base}/api/weekly-reports/generate`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: admin.cookie, 'x-pms-csrf': admin.csrf }, body: JSON.stringify({ projectId: 4, periodKey: '2026-W50' }) });
const offDept = await get(base, luo.cookie, '/api/daily-reports?scope=department');
await stop(child);
rec('P3-F02', '开关', 'PMS_P3_WEEKLY=0', ['关闭周报', 'GET/generate weekly', '部门日报'], 'weekly 404 WEEKLY_DISABLED；部门日报仍 200', `list=${offList.status} ${offList.code}; generate=${offGen.status}; dept=${offDept.status}`, offList.status === 404 && offList.code === 'WEEKLY_DISABLED' && offGen.status === 404 && offDept.status === 200 ? 'PASS' : 'FAIL');

child = await start(3423, `${RT}/data-p4-flags`, { PMS_P3_DEPT_DAILY: '0' });
base = 'http://127.0.0.1:3423';
admin = await login(base, 'admin', 'Admin@12345');
luo = await login(base, 'luochuan', 'Passw0rd@2026');
const dList = await get(base, luo.cookie, '/api/daily-reports?scope=department');
const dSummary = await get(base, luo.cookie, '/api/daily-reports/department-summary?departmentId=1');
const dExport = await get(base, luo.cookie, '/api/daily-reports/export?departmentId=1');
// 开关关闭优先于权限：无权限账号三入口同样 404
const guOff = await login(base, 'guxing', 'Passw0rd@2026');
const gList = await get(base, guOff.cookie, '/api/daily-reports?scope=department');
const gSummary = await get(base, guOff.cookie, '/api/daily-reports/department-summary?departmentId=1');
const gExport = await get(base, guOff.cookie, '/api/daily-reports/export?departmentId=1');
const wList = await get(base, admin.cookie, '/api/weekly-reports');
await stop(child);
const offAll404 = [dList, dSummary, dExport, gList, gSummary, gExport].every((r) => r.status === 404 && r.code === 'DAILY_DEPT_DISABLED');
rec('P3-F03', '开关', 'PMS_P3_DEPT_DAILY=0', ['关闭部门日报', 'GET dept list/summary/export', '无权限账号三入口', 'weekly'], '三个入口统一 404 DAILY_DEPT_DISABLED；weekly 200', `list=${dList.status} ${dList.code}; summary=${dSummary.status} ${dSummary.code}; export=${dExport.status} ${dExport.code}; gu=${gList.status}/${gList.code},${gSummary.status}/${gSummary.code},${gExport.status}/${gExport.code}; weekly=${wList.status}`, offAll404 && wList.status === 200 ? 'PASS' : 'FAIL');

child = await start(3424, `${RT}/data-p4-flags`, { PMS_P3_SCHEDULER: '0' });
base = 'http://127.0.0.1:3424';
await new Promise((r) => setTimeout(r, 2500));
const runsOff = dbGet(FDB, 'SELECT COUNT(*) c FROM weeklyReportRuns').c;
const wOff = await get(base, (await login(base, 'admin', 'Admin@12345')).cookie, '/api/weekly-reports');
await stop(child);
const after = {
  reports: dbGet(FDB, 'SELECT COUNT(*) c FROM weeklyReports').c,
  runs: dbGet(FDB, 'SELECT COUNT(*) c FROM weeklyReportRuns').c,
  daily: dbGet(FDB, 'SELECT COUNT(*) c FROM dailyReports').c
};
rec('P3-F04', '开关', 'PMS_P3_SCHEDULER=0 且数据保留', ['关闭调度启动', 'weekly API', '关闭前后计数'], '不新增调度运行；weekly 仍 200；数据不丢', `runs=${onRun}→${runsOff}→${after.runs}; weekly=${wOff.status}; reports=${before.reports}→${after.reports}; daily=${before.daily}→${after.daily}`, wOff.status === 200 && runsOff === onRun && before.reports === after.reports && before.daily === after.daily ? 'PASS' : 'FAIL');

/* ---------------- 迁移幂等/备份/confidence ---------------- */
copyDir(`${RT}/data-p4`, `${RT}/data-p4-mig3`);
const MDB = `${RT}/data-p4-mig3/pms.db`;
const TABLES = ['weeklyReports', 'weeklyReportItems', 'weeklyReportConfirmations', 'weeklyReportObjections', 'weeklyReportRuns', 'dailyReports', 'dailyReportItems', 'milestoneCheckpoints', 'schemaMeta'];
const counts = () => { const d = new DatabaseSync(MDB, { readOnly: true }); const o = {}; for (const t of TABLES) { try { o[t] = d.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c; } catch { o[t] = 'ERR'; } } d.close(); return JSON.stringify(o); };
child = await start(3332, `${RT}/data-p4-mig3`); await stop(child);
const c1 = counts();
child = await start(3332, `${RT}/data-p4-mig3`); await stop(child);
const c2 = counts();
recMig('P3-M01', '迁移', 'P3 迁移重复启动幂等', ['连续启动两次', '比对周报/日报/点检/schemaMeta 行数'], '9 张表行数一致', `一致=${c1 === c2}; ${c1}`, c1 === c2 ? 'PASS' : 'FAIL');

const backup = fs.readdirSync(`${RT}/data-p4/backups`).filter((x) => /^pms-pre-p0-.*\.db$/.test(x)).sort().pop();
const bdb = new DatabaseSync(`${RT}/data-p4/backups/${backup}`, { readOnly: true });
const integrity = bdb.prepare('PRAGMA integrity_check').get().integrity_check;
const tableCount = bdb.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c;
bdb.close();
recMig('P3-M02', '迁移', '迁移前备份可打开', ['integrity_check', '统计表数'], 'ok 且表数>0', `backup=${backup}; integrity=${integrity}; tables=${tableCount}`, integrity === 'ok' && tableCount > 0 ? 'PASS' : 'FAIL');

copyDir(`${RT}/data-p4`, `${RT}/data-p4-bf`);
const BDB = `${RT}/data-p4-bf/pms.db`;
const target = dbGet(BDB, "SELECT id FROM milestoneCheckpoints WHERE confidence IS NOT NULL ORDER BY id LIMIT 1");
dbRun(BDB, "UPDATE milestoneCheckpoints SET confidence=''");
dbRun(BDB, "DELETE FROM schemaMeta WHERE key='p3.backfill'");
child = await start(3334, `${RT}/data-p4-bf`); await stop(child);
const nulls1 = dbGet(BDB, "SELECT COUNT(*) c FROM milestoneCheckpoints WHERE confidence IS NULL OR TRIM(confidence)=''").c;
const vals1 = dbGet(BDB, "SELECT COUNT(*) c FROM milestoneCheckpoints WHERE confidence IN ('high','medium','low')").c;
const marker1 = dbGet(BDB, "SELECT value FROM schemaMeta WHERE key='p3.backfill'");
child = await start(3334, `${RT}/data-p4-bf`); await stop(child);
const marker2 = dbGet(BDB, "SELECT value FROM schemaMeta WHERE key='p3.backfill'");
const vals2 = dbGet(BDB, "SELECT COUNT(*) c FROM milestoneCheckpoints WHERE confidence IN ('high','medium','low')").c;
const b1 = marker1 ? JSON.parse(marker1.value) : null;
const b2 = marker2 ? JSON.parse(marker2.value) : null;
recMig('P3-M03', '迁移', '里程碑 confidence 回填且幂等', ['清空 confidence 与标记', '启动两次'], '全部回填 high/medium/low；第二次不重复写入', `残留空值=${nulls1}; values=${vals1}→${vals2}; 首次回填=${b1?.confidence}; 二次回填=${b2?.confidence}`, nulls1 === 0 && vals1 > 0 && vals1 === vals2 && Number(b1?.confidence) > 0 && Number(b2?.confidence) === 0 ? 'PASS' : 'FAIL');

const p3keys = dbGet(MDB, "SELECT COUNT(*) c FROM schemaMeta WHERE key LIKE 'p3.%'").c;
const weeklySchema = dbGet(MDB, "SELECT COUNT(*) c FROM sqlite_master WHERE type='table' AND name IN ('weeklyReports','weeklyReportItems','weeklyReportConfirmations','weeklyReportObjections','weeklyReportRuns')").c;
recMig('P3-M04', '迁移', 'P3 迁移标记与表结构', ['schemaMeta p3.*', '周报 5 表'], '迁移标记存在；5 张周报表齐全', `p3Keys=${p3keys}; weeklyTables=${weeklySchema}`, p3keys >= 1 && weeklySchema === 5 ? 'PASS' : 'FAIL');

fs.writeFileSync(`${RT}/results-p3-flags.json`, JSON.stringify(results, null, 2));
fs.writeFileSync(`${RT}/results-p3-mig.json`, JSON.stringify(migResults, null, 2));
console.log('完成 flags', results.length, 'mig', migResults.length);
