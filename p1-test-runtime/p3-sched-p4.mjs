import fs from 'node:fs';

const DATA = '/workspace/pms-28ibeemc/p1-test-runtime/data-p4-sched';
process.env.PMS_DATA_DIR = DATA;
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};

const { db } = await import('/workspace/pms-28ibeemc/p4-test/server/db.js');
const { runWeeklyReminders, runWeeklyEscalations, runWeeklyAutoLock, retryFailedWeeklyRuns, startupCatchup } = await import('/workspace/pms-28ibeemc/p4-test/server/weekly-report.js');
const period = await import('/workspace/pms-28ibeemc/p4-test/server/weekly-period.js');

/* C01 ISO 53 周与双周锚点 */
const w53 = period.weeklyPeriod ? period.weeklyPeriod('2026-12-31') : null;
const w53b = period.weeklyPeriod ? period.weeklyPeriod('2027-01-01') : null;
const b1 = period.biweeklyPeriod ? period.biweeklyPeriod('2027-01-04', '2027-01-04') : null;
const b2 = period.biweeklyPeriod ? period.biweeklyPeriod('2027-01-18', '2027-01-04') : null;
const okC01 = w53?.periodKey === '2026-W53' && w53b?.periodKey === '2026-W53' && w53?.periodStart === '2026-12-28' && w53?.periodEnd === '2027-01-03'
  && b1?.periodStart === '2027-01-04' && b2?.periodStart === '2027-01-18';
rec('P3-C01', '周期', 'ISO 周含 53 周与双周锚点', ['weeklyPeriod 2026-12-31/2027-01-01', 'biweeklyPeriod 锚点 2027-01-04'], '跨年归 2026-W53（12-28~01-03）；双周 14 天', `W53=${w53?.periodKey} ${w53?.periodStart}~${w53?.periodEnd}; 2027-01-01=${w53b?.periodKey}; B1=${b1?.periodStart}~${b1?.periodEnd}; B2=${b2?.periodStart}`, okC01 ? 'PASS' : 'FAIL');

/* 清理并造提醒/升级/锁定/重试数据 */
const nowIso = new Date().toISOString();
db.exec("DELETE FROM notifications WHERE title LIKE '%2026-W46%'");
db.exec("DELETE FROM activityEvents WHERE projectId=4 AND type IN ('weekly.deadline','weekly.escalated')");
db.exec("DELETE FROM weeklyReportConfirmations WHERE reportId IN (SELECT id FROM weeklyReports WHERE projectId=4 AND periodKey IN ('2026-W46','2026-W45','2026-W44'))");
db.exec("DELETE FROM weeklyReportItems WHERE reportId IN (SELECT id FROM weeklyReports WHERE projectId=4 AND periodKey IN ('2026-W46','2026-W45','2026-W44'))");
db.exec("DELETE FROM weeklyReports WHERE projectId=4 AND periodKey IN ('2026-W46','2026-W45','2026-W44')");
db.exec("DELETE FROM weeklyReportRuns WHERE projectId=4 AND periodKey IN ('2026-W46','2026-W45','2026-W44')");
const insertReport = (key, start, end, status, deadline, extra = {}) => db.prepare(
  `INSERT INTO weeklyReports (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status, generationKey, summary, nextPlan, risksNarrative, narrativeMeta, statsSnapshot, projectVersionSnapshot, confirmDeadlineAt, confirmedAt, lockedAt, lockedBy, reopenReason, createdAt, updatedAt)
   VALUES (4,1,'weekly',?,?,?,1,1,?,'', '', '', '', '{}', '{}', '{}', ?, ?, ?, ?, '', ?, ?)`
).run(key, start, end, status, deadline, extra.confirmedAt || null, extra.lockedAt || null, extra.lockedBy || null, nowIso, nowIso);
const r46 = Number(insertReport('2026-W46', '2026-11-09', '2026-11-15', 'pending_confirm', '2026-11-16T09:00:00+08:00').lastInsertRowid);
for (const [name, st] of [['陈晨', 'confirmed'], ['周扬', 'pending'], ['顾行', 'pending']]) {
  db.prepare("INSERT INTO weeklyReportConfirmations (reportId, revision, userName, role, status, confirmedAt, note, createdAt, updatedAt) VALUES (?,1,?,'task_assignee',?,?, '',?,?)")
    .run(r46, name, st, st === 'confirmed' ? nowIso : null, nowIso, nowIso);
}

const rem1 = runWeeklyReminders(new Date('2026-11-16T09:10:00+08:00'));
const rem2 = runWeeklyReminders(new Date('2026-11-16T10:10:00+08:00'));
const remNotes = db.prepare("SELECT COUNT(*) c FROM notifications WHERE kind='weekly.deadline'").get().c;
const remActivity = db.prepare("SELECT COUNT(*) c FROM activityEvents WHERE type='weekly.deadline'").get().c;
rec('P3-S03', '调度', '09:00 截止提醒与当日去重', ['pending 且截止已过 runWeeklyReminders', '同日再跑'], '首次通知未确认人；同日 0 重复', `sent=${rem1.sent}→${rem2.sent}; 通知=${remNotes}; 事件=${remActivity}`, rem1.sent === 2 && rem2.sent === 0 && remNotes === 2 ? 'PASS' : 'FAIL');

const esc1 = runWeeklyEscalations(new Date('2026-11-17T10:10:00+08:00'));
const esc2 = runWeeklyEscalations(new Date('2026-11-17T11:10:00+08:00'));
const escNotes = db.prepare("SELECT COUNT(*) c FROM notifications WHERE kind='weekly.escalated' AND title LIKE '%2026-W46%'").get().c;
const escActivity = db.prepare("SELECT payload FROM activityEvents WHERE type='weekly.escalated' AND json_extract(payload,'$.periodKey')='2026-W46' ORDER BY id DESC LIMIT 1").get();
rec('P3-S04', '调度', '逾期 24h 升级与当日去重', ['截止后 25h runWeeklyEscalations', '同日再跑'], 'stage=24 通知负责人，同日不重复', `sent=${esc1.sent}→${esc2.sent}; 通知=${escNotes}; payload=${escActivity?.payload}`, esc1.sent === 1 && esc2.sent === 0 && escNotes >= 1 ? 'PASS' : 'FAIL');

db.prepare("UPDATE weeklyReports SET status='confirmed', confirmedAt=? WHERE id=?").run(new Date('2026-11-18T10:00:00+08:00').toISOString(), r46);
db.prepare("UPDATE weeklyReportConfirmations SET status='confirmed', confirmedAt=? WHERE reportId=?").run(new Date('2026-11-18T10:00:00+08:00').toISOString(), r46);
const auto = runWeeklyAutoLock(new Date('2026-11-19T11:10:00+08:00'));
const lockedRow = db.prepare('SELECT status, lockedAt FROM weeklyReports WHERE id=?').get(r46);
rec('P3-S05', '调度', 'confirmed 满 24h 自动锁定', ['confirmedAt 置 25h 前', 'runWeeklyAutoLock'], '自动 locked 并写 lockedAt', `result=${JSON.stringify(auto)}; status=${lockedRow?.status}; lockedAt=${lockedRow?.lockedAt}`, lockedRow?.status === 'locked' && Boolean(lockedRow?.lockedAt) ? 'PASS' : 'FAIL');

const runIns = db.prepare("INSERT INTO weeklyReportRuns (periodKey, projectId, trigger, status, attempts, lastError, startedAt, finishedAt, createdAt) VALUES ('2026-W45',4,'schedule','failed',1,'P3S 注入失败',?,?,?)")
  .run('2026-12-17T08:45:00+08:00', '2026-12-17T08:50:00+08:00', nowIso);
const runId = Number(runIns.lastInsertRowid);
const retried = retryFailedWeeklyRuns(new Date('2026-12-17T09:10:00+08:00'));
const runAfter = db.prepare('SELECT status, attempts FROM weeklyReportRuns WHERE id=?').get(runId);
const retryRuns = db.prepare("SELECT COUNT(*) c FROM weeklyReportRuns WHERE projectId=4 AND periodKey='2026-W45' AND trigger='retry'").get().c;
rec('P3-S06', '调度', '失败重试 5 分钟退避', ['失败 run 20 分钟前', 'retryFailedWeeklyRuns'], 'attempts+1 且重试执行（成功则不再新建 retry 行）', `retried=${JSON.stringify(retried)}; attempts=${runAfter?.attempts}; retryRuns=${retryRuns}`, Number(runAfter?.attempts) >= 2 && retried.retried >= 1 ? 'PASS' : 'FAIL');

const catch1 = startupCatchup(new Date('2026-12-17T10:00:00+08:00'));
const catchRuns = db.prepare("SELECT COUNT(*) c FROM weeklyReportRuns WHERE trigger='catchup'").get().c;
const catch2 = startupCatchup(new Date('2026-12-17T13:00:00+08:00'));
rec('P3-S07', '调度', '02:00–12:00 启动补跑', ['10:00 startupCatchup', '13:00 startupCatchup'], '10:00 ran=true 并入队；13:00 ran=false', `10:00=${JSON.stringify(catch1)}; catchupRuns=${catchRuns}; 13:00=${JSON.stringify(catch2)}`, catch1.ran === true && catch2.ran === false && catchRuns > 0 ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p3-sched.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
console.log(`\n完成 ${results.length}：${JSON.stringify(c)}`);
