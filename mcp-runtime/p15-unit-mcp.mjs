import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const DATA = process.env.PMS_TEST_DATA || '/workspace/pms-28ibeemc/p1-test-runtime/../../mcp-runtime/datar2';
process.env.PMS_DATA_DIR = DATA;
const DB = `${DATA}/pms.db`;
const sla = await import('../mcp-test/server/issue-sla.js');
const svc = await import('../mcp-test/server/issue-service.js');

const results = [];
const rec = (id, area, title, steps, expected, actual, status) => {
  results.push({ id, area, title, steps, expected, actual, status });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const check = (id, area, title, steps, expected, actual, ok) => rec(id, area, title, steps, expected, actual, ok ? 'PASS' : 'FAIL');
const dbRun = (q, ...x) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...x); } finally { d.close(); } };
const iso = (d) => d.toISOString();
const local = (y, m, d, hh, mm) => new Date(y, m - 1, d, hh, mm, 0, 0);

/* UN-01 周五 17:30 +60 工作分钟 → 下周一 09:30 */
{
  const from = local(2026, 12, 18, 17, 30); // 周五
  const due = sla.addBusinessMinutes(from, 60, 'workday');
  check('UN-01', 'SLA 纯函数', '工作日跨周末：周五 17:30 + 60m', ['addBusinessMinutes(Fri 17:30, 60)'], '周一 09:30', due.toString(), due.getDay() === 1 && due.getHours() === 9 && due.getMinutes() === 30);
}
/* UN-02 P0 4h 跨日 */
{
  const from = local(2026, 12, 17, 17, 0); // 周四 17:00
  const due = sla.addBusinessMinutes(from, 240, 'workday');
  check('UN-02', 'SLA 纯函数', 'P0 解决 4h 跨日：周四 17:00 +240m', ['addBusinessMinutes'], '周五 12:00（当日 60m + 次日 180m）', due.toString(), due.getDay() === 5 && due.getHours() === 12 && due.getMinutes() === 0);
}
/* UN-03 24x7 */
{
  const from = local(2026, 12, 18, 17, 30);
  const due = sla.addBusinessMinutes(from, 240, '24x7');
  const mins = (due - from) / 60000;
  check('UN-03', 'SLA 纯函数', '24×7 自然时钟', ['addBusinessMinutes(..., 240, 24x7)'], '相差 240 分钟（跨周末）', `${due.toString()} (${mins}m)`, mins === 240);
}
/* UN-04 周末不计时 */
{
  const from = local(2026, 12, 19, 10, 0); // 周六
  const due = sla.addBusinessMinutes(from, 30, 'workday');
  check('UN-04', 'SLA 纯函数', '周末起点顺延到周一', ['addBusinessMinutes(Sat 10:00, 30)'], '周一 09:30', due.toString(), due.getDay() === 1 && due.getHours() === 9 && due.getMinutes() === 30);
}
/* UN-05 法定节假日跳过 */
{
  dbRun("INSERT OR REPLACE INTO workCalendarHolidays (date,name) VALUES ('2026-12-21','测试假日')");
  const from = local(2026, 12, 18, 17, 30);
  const due = sla.addBusinessMinutes(from, 60, 'workday');
  dbRun("DELETE FROM workCalendarHolidays WHERE date='2026-12-21'");
  check('UN-05', 'SLA 纯函数', '法定节假日跳过', ['12-21 设为假日，周五 17:30 +60m'], '周二 09:30', due.toString(), due.getDay() === 2 && due.getHours() === 9 && due.getMinutes() === 30);
}
/* UN-06 businessMinutesBetween 周末为 0 */
{
  const fri = local(2026, 12, 18, 18, 0);
  const mon = local(2026, 12, 21, 9, 0);
  const mins = sla.businessMinutesBetween(fri, mon, 'workday');
  const mins24 = sla.businessMinutesBetween(fri, mon, '24x7');
  check('UN-06', 'SLA 纯函数', 'businessMinutesBetween 周末/非工作时段为 0', ['Fri18:00→Mon09:00'], 'workday=0；24x7=3780', `workday=${mins}; 24x7=${mins24}`, mins === 0 && mins24 === 3780);
}
/* UN-07 at_risk 80% 边界 */
{
  const now = local(2026, 12, 17, 10, 0);
  const issueAtRisk = { status: 'in_progress', severity: 'P1', firstResponseAt: iso(now), responseDueAt: null, resolveDueAt: iso(sla.addBusinessMinutes(now, 1440 * 0.15, 'workday')) };
  const issueOk = { status: 'in_progress', severity: 'P1', firstResponseAt: iso(now), responseDueAt: null, resolveDueAt: iso(sla.addBusinessMinutes(now, 1440 * 0.3, 'workday')) };
  const v1 = sla.slaView(issueAtRisk, now);
  const v2 = sla.slaView(issueOk, now);
  check('UN-07', 'SLA 纯函数', 'at_risk 80% 边界', ['已用 85%', '已用 70%'], '85% → at_risk；70% → ok', `${v1.status} / ${v2.status}`, v1.status === 'at_risk' && v2.status === 'ok');
}
/* UN-08 逾期口径 */
{
  const now = local(2026, 12, 17, 10, 0);
  const byDate = { status: 'open', severity: 'P3', dueDate: '2026-12-16', responseDueAt: null, resolveDueAt: iso(sla.addBusinessMinutes(now, 100, 'workday')) };
  const bySla = { status: 'open', severity: 'P3', dueDate: null, responseDueAt: null, resolveDueAt: new Date(now.getTime() - 60000).toISOString() };
  const settled = { ...bySla, status: 'resolved' };
  check('UN-08', 'SLA 纯函数', 'isOverdue = dueDate 过期 或 SLA breached，非活跃不算', ['dueDate 过期', 'SLA 过期', 'resolved'], 'true/true/false', `${sla.isIssueOverdue(byDate, now)}/${sla.isIssueOverdue(bySla, now)}/${sla.isIssueOverdue(settled, now)}`, sla.isIssueOverdue(byDate, now) && sla.isIssueOverdue(bySla, now) && !sla.isIssueOverdue(settled, now));
}
/* UN-09 计数口径 */
{
  const now = local(2026, 12, 17, 10, 0);
  const rows = [
    { status: 'open', severity: 'P0' },
    { status: 'in_progress', severity: 'P1' },
    { status: 'reopened', severity: 'P2' },
    { status: 'resolved', severity: 'P1' },
    { status: 'verified', severity: 'P2' },
    { status: 'closed', severity: 'P3' }
  ];
  const c = svc.issueCountsOf(rows, now);
  check('UN-09', 'SLA 纯函数', 'issueCountsOf 唯一口径', ['构造六态各 1 条'], 'active=3，pendingVerify=1，verifiedPendingClose=1，closed 不含 resolved', JSON.stringify(c), c.active === 3 && c.pendingVerify === 1 && c.verifiedPendingClose === 1 && c.closed === 1 && c.active === c.open + c.in_progress + c.reopened);
}
/* UN-10 slaView 暂停/未启用 */
{
  const now = local(2026, 12, 17, 10, 0);
  const resolved = { status: 'resolved', severity: 'P2', responseDueAt: iso(now), resolveDueAt: iso(now), firstResponseAt: iso(now) };
  const paused = sla.slaView(resolved, now);
  fs.writeFileSync(`${DATA}/p15-flags.json`, JSON.stringify({ PMS_P15_SLA: false }));
  const off = sla.slaView({ ...resolved, status: 'in_progress' }, now);
  fs.rmSync(`${DATA}/p15-flags.json`, { force: true });
  check('UN-10', 'SLA 纯函数', 'slaView 暂停与未启用', ['resolved', 'PMS_P15_SLA=0'], 'paused / not_applicable', `${paused.status} / ${off.status}`, paused.status === 'paused' && off.status === 'not_applicable');
}
/* UN-11 P3 7 个工作日 */
{
  const from = local(2026, 12, 14, 9, 0);
  const due = sla.addBusinessMinutes(from, 3780, 'workday');
  const mins = sla.businessMinutesBetween(from, due, 'workday');
  check('UN-11', 'SLA 纯函数', 'P3 解决时限 7×9 工作小时', ['周一 09:00 +3780m'], '正好 3780 工作分钟（下周二 18:00）', `${due.toString()} (${mins}m)`, mins === 3780 && due.getDay() === 2 && due.getHours() === 18);
}
/* UN-12 工作日计算不含午休配置（连续 9 小时） */
{
  const from = local(2026, 12, 17, 9, 0);
  const due = sla.addBusinessMinutes(from, 540, 'workday');
  check('UN-12', 'SLA 纯函数', '单个工作日容量=9h（09:00–18:00 连续）', ['09:00 +540m'], '当日 18:00', due.toString(), due.getHours() === 18 && due.getMinutes() === 0 && due.getDate() === 17);
}

fs.writeFileSync('/workspace/pms-28ibeemc/p1-test-runtime/results-p15-unit.json', JSON.stringify(results, null, 2));
console.log(`\n完成 ${results.length} 条，PASS ${results.filter((x) => x.status === 'PASS').length} / FAIL ${results.filter((x) => x.status === 'FAIL').length}`);
