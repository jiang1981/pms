import fs from 'node:fs';
import {
  computeImportance,
  computeUrgency,
  scoreOf,
  quadrantOf,
  compareWorkItems,
  DEFAULT_SCORING
} from '../p15-test/server/workbench-scoring.js';

const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const today = '2026-12-17';

/* P4-U01 重要度基础分/加成/封顶 */
const impApproval = computeImportance({ source: 'approval' });
const impIssueP0 = computeImportance({ source: 'issue', priority: 'P0', issueType: 'blocker', projectHealth: 'red' });
const impTaskUrgent = computeImportance({ source: 'task', priority: 'urgent', blocked: true, projectHealth: 'yellow' });
const impAlertRed = computeImportance({ source: 'alert', alertLevel: 'red' });
const impCap = computeImportance({ source: 'issue', priority: 'P0', issueType: 'blocker', projectHealth: 'red' }) <= 100;
const okImp = impApproval === 75 && impIssueP0 === 100 && impTaskUrgent === 93 && impAlertRed === 65 && impCap;
rec('P4-U01', '评分', '重要度基础分、加成与封顶', ['approval 基础 65+10', 'issue P0 blocker 红项目', 'task urgent 阻塞 黄项目', 'alert red'], '75 / 100 / 93 / 65，封顶 100', `approval=${impApproval}; issueP0=${impIssueP0}; taskUrgent=${impTaskUrgent}; alertRed=${impAlertRed}; cap=${impCap}`, okImp ? 'PASS' : 'FAIL');

/* P4-U02 紧急度截止信号与修正 */
const urgOverdue5 = computeUrgency({ source: 'issue', dueAt: '2026-12-12' }, { today });
const urgOverdue1 = computeUrgency({ source: 'issue', dueAt: '2026-12-16' }, { today });
const urgToday = computeUrgency({ source: 'task', dueAt: today }, { today });
const urgTomorrow = computeUrgency({ source: 'task', dueAt: '2026-12-18' }, { today });
const urg7 = computeUrgency({ source: 'task', dueAt: '2026-12-24' }, { today });
const urg14 = computeUrgency({ source: 'task', dueAt: '2026-12-31' }, { today });
const urgNone = computeUrgency({ source: 'task' }, { today });
const urgAlertRedOverdue = computeUrgency({ source: 'alert', alertLevel: 'red', dueAt: '2026-12-16' }, { today });
const okUrg = urgOverdue5 === 90 && urgOverdue1 === 70 && urgToday === 60 && urgTomorrow === 50 && urg7 === 35 && urg14 === 20 && urgNone === 0 && urgAlertRedOverdue === 90;
rec('P4-U02', '评分', '紧急度截止信号与修正封顶', ['逾期5天/1天/今天/明天/7天/14天/无截止', 'alert red 叠加'], '90/70/60/50/35/20/0；alert 90', `o5=${urgOverdue5}; o1=${urgOverdue1}; today=${urgToday}; tomorrow=${urgTomorrow}; d7=${urg7}; d14=${urg14}; none=${urgNone}; alert=${urgAlertRedOverdue}`, okUrg ? 'PASS' : 'FAIL');

/* P4-U03 59/60 边界、权重与排序 */
const q59_59 = quadrantOf(59, 59);
const q60_59 = quadrantOf(60, 59);
const q59_60 = quadrantOf(59, 60);
const q60_60 = quadrantOf(60, 60);
const score845 = scoreOf(100, 60);
const scoreDefault = `${DEFAULT_SCORING.importantThreshold}/${DEFAULT_SCORING.urgentThreshold}/${DEFAULT_SCORING.importanceWeight}/${DEFAULT_SCORING.urgencyWeight}`;
const sorted = [
  { key: 'a', quadrant: 'q1_do', rank: null, score: 80, dueAt: '2026-12-20', waitingDays: 0, createdAt: '2026-12-01T00:00:00Z' },
  { key: 'b', quadrant: 'q1_do', rank: 10, score: 70, dueAt: '2026-12-21', waitingDays: 1, createdAt: '2026-12-02T00:00:00Z' },
  { key: 'c', quadrant: 'q1_do', rank: null, score: 80, dueAt: '2026-12-18', waitingDays: 0, createdAt: '2026-12-03T00:00:00Z' }
].sort(compareWorkItems).map((x) => x.key).join(',');
const okBoundary = q59_59 === 'q4_later' && q60_59 === 'q2_schedule' && q59_60 === 'q3_quick' && q60_60 === 'q1_do' && score845 === 84 && sorted === 'b,c,a' && scoreDefault === '60/60/0.6/0.4';
rec('P4-U03', '评分', '59/60 边界、权重与排序', ['quadrantOf 59/60 四组合', 'scoreOf(100,60)', 'rank 优先 + 截止日升序'], 'q4/q2/q3/q1；84；b,c,a；60/60/0.6/0.4', `q=${q59_59},${q60_59},${q59_60},${q60_60}; score=${score845}; order=${sorted}; cfg=${scoreDefault}`, okBoundary ? 'PASS' : 'FAIL');

/* P4-U04 周报 24h/逾期修正 */
const now = new Date('2026-12-17T08:00:00+08:00');
const urgWeeklySoon = computeUrgency({ source: 'weekly', confirmDeadlineAt: '2026-12-17T20:00:00+08:00' }, { today, now });
const urgWeeklyPast = computeUrgency({ source: 'weekly', confirmDeadlineAt: '2026-12-17T07:00:00+08:00' }, { today, now });
const okWeeklyUrg = urgWeeklySoon === 85 && urgWeeklyPast === 95;
rec('P4-U04', '评分', '周报确认 24h 内 +25、已过截止 +35', ['deadline 12h 后', 'deadline 1h 前'], '85 / 95', `soon=${urgWeeklySoon}; past=${urgWeeklyPast}`, okWeeklyUrg ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p4-unit.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('完成', results.length, JSON.stringify(c));
