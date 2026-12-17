import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RT = '/workspace/pms-28ibeemc/p1-test-runtime';
const CWD = '/workspace/pms-28ibeemc/p4-test';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const cp = (src, dst) => {
  const d = new DatabaseSync(`${src}/pms.db`); d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); d.close();
  fs.rmSync(dst, { recursive: true, force: true }); fs.cpSync(src, dst, { recursive: true });
};
const dbGet = (db, q, ...a) => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbAll = (db, q, ...a) => { const d = new DatabaseSync(db, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const dbRun = (db, q, ...a) => { const d = new DatabaseSync(db); try { return d.prepare(q).run(...a); } finally { d.close(); } };
async function start(port, dataDir, env = {}) {
  const child = spawn('node', ['server/index.js'], { cwd: CWD, env: { ...process.env, HOME: '/tmp/npmhome', PMS_DATA_DIR: dataDir, PORT: String(port), ...env }, stdio: 'ignore' });
  for (let i = 0; i < 80; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).status === 200) return child; } catch {}
  }
  throw new Error(`server ${port} 未就绪`);
}
const stop = async (c) => { c.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 1500)); };
async function login(base, u, p = 'Passw0rd@2026') {
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, cookie: r.headers.getSetCookie().map((x) => x.split(';')[0]).join('; '), csrf: j?.session?.csrfToken || '', json: j };
}
async function api(base, s, m, p, b) {
  const h = { cookie: s.cookie };
  if (b !== undefined) h['content-type'] = 'application/json';
  if (s.csrf && m !== 'GET') h['x-pms-csrf'] = s.csrf;
  const r = await fetch(base + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, json: j, code: j?.code || '' };
}
const sumSrc = (c) => Object.values(c?.bySource || {}).reduce((a, b) => a + Number(b || 0), 0);

/* ---------------- F01 WORKBENCH=0 ---------------- */
cp(`${RT}/data-p4`, `${RT}/data-p4-flags`);
let child = await start(3421, `${RT}/data-p4-flags`, { PMS_P4_WORKBENCH: '0' });
let base = 'http://127.0.0.1:3421';
let admin = await login(base, 'admin', 'Admin@12345');
const offWb = await api(base, admin, 'GET', '/api/workbench');
const offCounts = await api(base, admin, 'GET', '/api/work-items/counts');
const offItems = await api(base, admin, 'GET', '/api/work-items?state=active');
const offOverview = await api(base, admin, 'GET', '/api/overview');
const reportsBefore = dbGet(`${RT}/data-p4-flags/pms.db`, 'SELECT COUNT(*) c FROM weeklyReports').c;
await stop(child);
const flagsDb = `${RT}/data-p4-flags/pms.db`;
const reportsAfter = dbGet(flagsDb, 'SELECT COUNT(*) c FROM weeklyReports').c;
const okF01 = [offWb, offCounts, offItems].every((r) => r.status === 404 && r.code === 'WORKBENCH_DISABLED')
  && offOverview.status === 200 && reportsBefore === reportsAfter;
rec('P4-F01', '开关', 'PMS_P4_WORKBENCH=0 整组 404 且数据保留', ['3421 关闭工作台', 'workbench/counts/items', 'overview 与周报数据'], '三接口 404 WORKBENCH_DISABLED；overview 200；数据不丢', `wb=${offWb.status}/${offWb.code}; counts=${offCounts.status}; items=${offItems.status}; overview=${offOverview.status}; reports=${reportsBefore}→${reportsAfter}`, okF01 ? 'PASS' : 'FAIL');

/* ---------------- F02 STATE=0 ---------------- */
child = await start(3422, `${RT}/data-p4-flags`, { PMS_P4_STATE: '0' });
base = 'http://127.0.0.1:3422';
let chen = await login(base, 'chenchen');
const onWb = await api(base, chen, 'GET', '/api/workbench?view=list');
const key = (onWb.json?.items || [])[0]?.key || 'task:1';
const stSnooze = await api(base, chen, 'POST', `/api/work-items/${encodeURIComponent(key)}/snooze`, { preset: 'tomorrow' });
const stDone = await api(base, chen, 'POST', `/api/work-items/${encodeURIComponent(key)}/done`, {});
const stPatch = await api(base, chen, 'PATCH', `/api/work-items/${encodeURIComponent(key)}/state`, { quadrant: 'q1_do' });
const stBatch = await api(base, chen, 'POST', '/api/work-items/batch', { action: 'move', keys: [key], payload: { quadrant: 'q2_schedule' } });
await stop(child);
const okF02 = onWb.status === 200 && [stSnooze, stDone, stPatch, stBatch].every((r) => r.status === 403 && r.code === 'WORKBENCH_STATE_DISABLED');
rec('P4-F02', '开关', 'PMS_P4_STATE=0 只读', ['3422 关闭状态写', 'GET 仍 200', 'snooze/done/patch/batch'], 'GET 200；四个写接口 403 WORKBENCH_STATE_DISABLED', `get=${onWb.status}; snooze=${stSnooze.status}/${stSnooze.code}; done=${stDone.status}; patch=${stPatch.status}; batch=${stBatch.status}`, okF02 ? 'PASS' : 'FAIL');

/* ---------------- F03 MANAGER_VIEW=1 只读与忽略个人状态 ---------------- */
const chenId = dbGet(`${RT}/data-p4-flags/pms.db`, "SELECT id FROM systemUsers WHERE username='chenchen'").id;
const activeTask = (() => {
  const d = new DatabaseSync(`${RT}/data-p4-flags/pms.db`, { readOnly: true });
  try {
    return d.prepare(`SELECT t.id FROM tasks t JOIN projects p ON p.id=t.projectId
      WHERE (t.assignee='陈晨' OR t.assignees LIKE '%陈晨%') AND t.status='in_progress'
        AND p.status IN ('in_progress','on_hold')
        AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId=t.id)
        AND NOT EXISTS (SELECT 1 FROM taskAcceptances a WHERE a.taskId=t.id AND a.result='pending')
      ORDER BY t.id LIMIT 1`).get();
  } finally { d.close(); }
})();
if (!activeTask) throw new Error('无可用活跃任务');
const snoozeTarget = `task:${activeTask.id}`;
dbRun(`${RT}/data-p4-flags/pms.db`, `INSERT INTO workItemStates (userId,itemKey,source,sourceId,state,snoozedUntil,snoozeCount,createdAt,updatedAt)
  VALUES (?,?,?,?, 'snoozed', ?, 1, ?, ?)
  ON CONFLICT(userId,itemKey) DO UPDATE SET state='snoozed', snoozedUntil=excluded.snoozedUntil, updatedAt=excluded.updatedAt`,
  chenId, snoozeTarget, 'task', String(snoozeTarget).split(':')[1], new Date(Date.now() + 86400000).toISOString(), new Date().toISOString(), new Date().toISOString());
child = await start(3423, `${RT}/data-p4-flags`, { PMS_P4_MANAGER_VIEW: '1' });
base = 'http://127.0.0.1:3423';
const luo = await login(base, 'luochuan');
const shen = await login(base, 'shenyue');
const mgr = await api(base, luo, 'GET', '/api/workbench?scope=department&view=list');
const mgrTeam = await api(base, luo, 'GET', '/api/workbench?scope=team&view=list');
const nonMgr = await api(base, shen, 'GET', '/api/workbench?scope=department');
const mgrCounts = mgr.json?.counts || {};
const invariants = mgrCounts.total === mgrCounts.q1 + mgrCounts.q2 + mgrCounts.q3 + mgrCounts.q4 && mgrCounts.total === sumSrc(mgrCounts);
const chenSelf = await login(base, 'chenchen');
const selfView = await api(base, chenSelf, 'GET', '/api/workbench?view=list');
const mgrHasSnoozed = (mgr.json?.items || []).some((x) => x.key === snoozeTarget);
const selfHasSnoozed = (selfView.json?.items || []).some((x) => x.key === snoozeTarget);
await stop(child);
const okF03 = mgr.status === 200 && mgr.json?.scope?.readOnly === true && mgrTeam.status === 200 && invariants
  && nonMgr.status === 403 && mgrHasSnoozed && !selfHasSnoozed;
rec('P4-F03', '开关', 'PMS_P4_MANAGER_VIEW=1 管理者只读且忽略个人状态', ['罗川 department/team', '沈悦 department', '陈晨已稍后条目'], '200 readOnly；计数不变量；非管理者 403；管理者仍计入成员已稍后条目', `mgr=${mgr.status}; readOnly=${mgr.json?.scope?.readOnly}; team=${mgrTeam.status}; invariant=${invariants}; nonMgr=${nonMgr.status}; key=${snoozeTarget}; mgrIncluded=${mgrHasSnoozed}; selfIncluded=${selfHasSnoozed}`, okF03 ? 'PASS' : 'FAIL');

/* ---------------- F04 MERGE_INBOX ---------------- */
child = await start(3424, `${RT}/data-p4-flags`, { PMS_P4_MERGE_INBOX: '0' });
base = 'http://127.0.0.1:3424';
admin = await login(base, 'admin', 'Admin@12345');
const menusOff = await api(base, admin, 'GET', '/api/menus');
await stop(child);
const mergeBase = 'http://127.0.0.1:3311';
const admin2 = await login(mergeBase, 'admin', 'Admin@12345');
const menusOn = await api(mergeBase, admin2, 'GET', '/api/menus');
const hasNotif = (r) => (r.json?.menus || []).some((m) => m.key === 'notifications');
const okF04 = menusOff.status === 200 && hasNotif(menusOff) && !hasNotif(menusOn);
rec('P4-F04', '开关', 'PMS_P4_MERGE_INBOX=0 保留一级消息', ['3424 merge_inbox=0', '默认 3311'], '关闭时菜单含 notifications；默认隐藏', `off=${menusOff.status}/${hasNotif(menusOff)}; on=${menusOn.status}/${hasNotif(menusOn)}`, okF04 ? 'PASS' : 'FAIL');

/* ---------------- F05 迁移幂等与备份 ---------------- */
cp(`${RT}/data-p4`, `${RT}/data-p4-mig4`);
const MDB = `${RT}/data-p4-mig4/pms.db`;
const meta = dbGet(MDB, "SELECT value FROM schemaMeta WHERE key='p4.workbench'");
const table = dbGet(MDB, "SELECT name FROM sqlite_master WHERE type='table' AND name='workItemStates'");
const idx = dbAll(MDB, "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='workItemStates'").map((x) => x.name);
const cfg = dbAll(MDB, "SELECT key,value FROM appConfig WHERE key LIKE 'workbench%' ORDER BY key");
const devRole = JSON.parse(dbGet(MDB, "SELECT permissions FROM systemRoles WHERE key='developer'").permissions);
const mgrRole = JSON.parse(dbGet(MDB, "SELECT permissions FROM systemRoles WHERE key='teamManager'").permissions);
const backups = fs.readdirSync(`${RT}/data-p4-mig4/backups`).filter((f) => f.startsWith('pms-pre-p0-'));
const beforeCounts = dbGet(MDB, 'SELECT COUNT(*) c FROM workItemStates').c;
child = await start(3425, `${RT}/data-p4-mig4`);
await stop(child);
const afterCounts = dbGet(MDB, 'SELECT COUNT(*) c FROM workItemStates').c;
const cfg2 = dbAll(MDB, "SELECT key,value FROM appConfig WHERE key LIKE 'workbench%' ORDER BY key");
const okF05 = meta?.value === '2026.12.p4.workbench' && Boolean(table) && idx.includes('ux_work_item_user_key')
  && cfg.length >= 8 && cfg2.length === cfg.length && devRole.includes('workbench:view') && mgrRole.includes('workbench:viewTeam')
  && backups.length >= 1 && beforeCounts === afterCounts;
rec('P4-F05', '迁移', '迁移落盘、权限、配置与幂等备份', ['schemaMeta/workItemStates/索引', '角色权限', '两次启动计数'], 'meta=2026.12.p4.workbench；唯一索引；配置 8；权限齐全；二次启动计数一致', `meta=${meta?.value}; table=${Boolean(table)}; ux=${idx.includes('ux_work_item_user_key')}; cfg=${cfg.length}; roles=${devRole.includes('workbench:view')}/${mgrRole.includes('workbench:viewTeam')}; backups=${backups.length}; states=${beforeCounts}→${afterCounts}`, okF05 ? 'PASS' : 'FAIL');

/* ---------------- F06 单源异常隔离 ---------------- */
cp(`${RT}/data-p4`, `${RT}/data-p4-deg`);
const DDB = `${RT}/data-p4-deg/pms.db`;
child = await start(3426, `${RT}/data-p4-deg`);
dbRun(DDB, 'ALTER TABLE alerts RENAME TO alerts_p4t_hidden');
base = 'http://127.0.0.1:3426';
chen = await login(base, 'chenchen');
const deg = await api(base, chen, 'GET', '/api/workbench?view=list');
const degSources = deg.json?.sources || [];
const alertSrc = degSources.find((s) => s.key === 'alert');
const otherOk = degSources.filter((s) => s.key !== 'alert').every((s) => s.status !== 'error');
const degCounts = deg.json?.counts || {};
const degInv = degCounts.total === degCounts.q1 + degCounts.q2 + degCounts.q3 + degCounts.q4 && degCounts.total === sumSrc(degCounts);
await stop(child);
const okF06 = deg.status === 200 && alertSrc?.status === 'error' && Boolean(alertSrc?.error) && otherOk && degInv;
rec('P4-F06', '降级', '单源异常隔离不拖垮整页', ['3426 隐藏 alerts 表', 'GET workbench'], '200；alert status=error；其他源正常；计数不变量', `status=${deg.status}; alert=${alertSrc?.status}/${alertSrc?.error}; otherOk=${otherOk}; invariant=${degInv}; total=${degCounts.total}`, okF06 ? 'PASS' : 'FAIL');

fs.writeFileSync(`${RT}/results-p4-flags.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('完成', results.length, JSON.stringify(c));
