import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RT = '/workspace/pms-28ibeemc/p1-test-runtime';
const CWD = '/workspace/pms-28ibeemc/p2-final';
const OUT = RT;
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const dbGet = (db, q, ...a) => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbAll = (db, q, ...a) => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const dbRun = (db, q, ...a) => { const d = new DatabaseSync(db); try { return d.prepare(q).run(...a); } finally { d.close(); } };
const copyDir = (src, dst) => {
  const d = new DatabaseSync(`${src}/pms.db`); d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); d.close();
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
};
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
async function login(base, username, password) {
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  return { status: r.status, cookie: r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ') };
}

/* ---------- AE-20 / AE-21 超时提醒与升级 ---------- */
copyDir(`${RT}/data-p2f2`, `${RT}/data-p2f2-timeout`);
const TDB = `${RT}/data-p2f2-timeout/pms.db`;
const pending = dbAll(
  TDB,
  `SELECT n.id, n.instanceId, n.stepKey, i.snapshot
   FROM approvalNodes n JOIN approvalInstances i ON i.id=n.instanceId
   WHERE i.status='running' AND n.status='pending' AND n.nodeType='approval'
     AND n.stepKey = i.currentStepKey AND n.dueAt IS NOT NULL AND i.legacyTable IS NULL
   ORDER BY n.id`
);
const maxRemindOf = (row) => {
  try { const snap = JSON.parse(row.snapshot || '{}'); const step = (snap.steps || []).find((s) => s.stepKey === row.stepKey); return Number(step?.maxRemind) || 3; } catch { return 3; }
};
const remindNode = pending[0];
const escalateNode = pending.find((x) => x.id !== remindNode.id) || pending[1];
dbRun(TDB, "UPDATE approvalNodes SET remindCount=0, dueAt='2020-01-01T00:00:00.000Z' WHERE id=?", remindNode.id);
const escMax = maxRemindOf(escalateNode);
dbRun(TDB, "UPDATE approvalNodes SET remindCount=?, escalatedAt=NULL, dueAt='2020-01-01T00:00:00.000Z' WHERE id=?", escMax, escalateNode.id);
let child = await startServer(3415, `${RT}/data-p2f2-timeout`);
await new Promise((res) => setTimeout(res, 2500));
await stopServer(child);
const reminded = dbGet(TDB, 'SELECT remindCount, dueAt FROM approvalNodes WHERE id=?', remindNode.id);
const escalated = dbGet(TDB, 'SELECT remindCount, escalatedAt FROM approvalNodes WHERE id=?', escalateNode.id);
const remindAudit = dbGet(TDB, "SELECT COUNT(*) c FROM systemAuditLogs WHERE action='approval.remind'").c;
const remindNotes = dbGet(TDB, "SELECT COUNT(*) c FROM notifications WHERE kind='approval_remind'").c;
const escalateNotes = dbGet(TDB, "SELECT COUNT(*) c FROM notifications WHERE kind='approval_escalated'").c;
const ok20 = Number(reminded.remindCount) === 1 && reminded.dueAt > '2026-12-16';
rec('AE-20', '审批引擎', '超时自动提醒', ['节点 dueAt 置过去', '启动扫描', '核对 remindCount/审计/通知'], 'remindCount+1，approval.remind 审计，超时通知', `node=${remindNode.id} remindCount=${reminded.remindCount}; dueAt=${reminded.dueAt}; audit=${remindAudit}; 通知=${remindNotes}`, ok20 ? 'PASS' : 'FAIL', '');
const ok21 = Boolean(escalated.escalatedAt) && Number(escalated.remindCount) === escMax && escalateNotes >= 2;
rec('AE-21', '审批引擎', '超时升级', ['节点 remindCount=maxRemind 且 dueAt 过去', '启动扫描', '核对 escalatedAt/通知'], 'escalatedAt 写入，通知负责人+发起人', `node=${escalateNode.id} step=${escalateNode.stepKey} remindCount=${escalated.remindCount}/${escMax}; escalatedAt=${escalated.escalatedAt}; 升级通知=${escalateNotes}`, ok21 ? 'PASS' : 'FAIL', '');

/* ---------- MIG-01 / MIG-02 ---------- */
copyDir(`${RT}/data-p2f2`, `${RT}/data-p2f2-mig2`);
const MDB = `${RT}/data-p2f2-mig2/pms.db`;
const TABLES = ['systemUsers', 'systemRoles', 'menus', 'projects', 'tasks', 'dailyReports', 'requirements', 'approvalInstances', 'approvalNodes', 'approvalFlowSteps', 'projectMembers', 'departments', 'schemaMeta'];
const counts = () => {
  const d = new DatabaseSync(MDB, { readOnly: true });
  const o = {};
  for (const t of TABLES) { try { o[t] = d.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c; } catch { o[t] = 'ERR'; } }
  d.close();
  return JSON.stringify(o);
};
const c1 = (child = await startServer(3332, `${RT}/data-p2f2-mig2`), await new Promise((r) => setTimeout(r, 2500)), await stopServer(child), counts());
const c2 = (child = await startServer(3332, `${RT}/data-p2f2-mig2`), await new Promise((r) => setTimeout(r, 2500)), await stopServer(child), counts());
rec('MIG-01', '迁移', '迁移重复启动幂等', ['连续启动两次', '比对 13 张关键表行数'], '行数完全一致', `一致=${c1 === c2}; ${c1}`, c1 === c2 ? 'PASS' : 'FAIL', '');
const backup = fs.readdirSync(`${RT}/data-p2f2/backups`).find((f) => /^pms-pre-p0-.*\.db$/.test(f) && !f.includes('-wal') && !f.includes('-shm'));
const bdb = new DatabaseSync(`${RT}/data-p2f2/backups/${backup}`, { readOnly: true });
const integrity = bdb.prepare('PRAGMA integrity_check').get().integrity_check;
const tableCount = bdb.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c;
bdb.close();
rec('MIG-02', '迁移', '迁移前备份可打开', ['打开 pms-pre-p0 备份', 'integrity_check', '统计表数'], 'ok 且表数>0', `backup=${backup}; integrity=${integrity}; tables=${tableCount}`, integrity === 'ok' && tableCount > 0 ? 'PASS' : 'FAIL', '');

/* ---------- SY-40 / AE-33 legacy 回滚 ---------- */
copyDir(`${RT}/data-p2f2`, `${RT}/data-p2f2-legacy`);
child = await startServer(3333, `${RT}/data-p2f2-legacy`, { PMS_APPROVAL_ENGINE: 'legacy' });
const lg = await login('http://127.0.0.1:3333', 'admin', 'Admin@12345');
const paths = ['/api/system/flows', '/api/requirements/review-config', '/api/projects/change-config', '/api/software/review-config', '/api/session', '/api/approvals?status=running', '/api/health'];
const statuses = {};
for (const p of paths) {
  const r = await fetch(`http://127.0.0.1:3333${p}`, { headers: { cookie: lg.cookie } });
  statuses[p] = r.status;
}
await stopServer(child);
const all200 = lg.status === 200 && Object.values(statuses).every((s) => s === 200);
const detail = `login=${lg.status}; ` + Object.entries(statuses).map(([p, s]) => `${p}=${s}`).join('; ');
rec('SY-40', '兼容', '回滚开关（legacy 引擎）', ['PMS_APPROVAL_ENGINE=legacy 启动', '访问 7 个旧入口'], '全部 200，无 500', detail, all200 ? 'PASS' : 'FAIL', '');
rec('AE-33', '兼容', '回滚开关启动与旧 URL', ['同 SY-40'], '旧入口可用，无 500', '同 SY-40：全部 200', all200 ? 'PASS' : 'FAIL', '');

fs.writeFileSync(`${OUT}/results-p2-infra.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
console.log(`\n完成 ${results.length}：${JSON.stringify(c)}`);
