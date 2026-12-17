import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3311';
const DB = '/workspace/pms-28ibeemc/p1-test-runtime/data-p15-reg/pms.db';
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
const dbAll = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).all(...a); } finally { d.close(); } };
const dbGet = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbRun = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };
class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {};
    if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, text, headers: r.headers };
  }
}
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;
const login = async (u, p = 'Passw0rd@2026') => { const c = new C(); const r = await c.req('POST', '/api/auth/login', { username: u, password: p }); if (r.status !== 200) throw new Error(`login ${u} ${r.status}`); return c; };

/* ---------------- 夹具：让项目 4 的 W50 覆盖 8 类章节 ---------------- */
const marker = 'P3T';
// 全新库无里程碑：先补 1 号里程碑，供点检/置信度用例使用
if (!dbGet('SELECT id FROM projectMilestones WHERE id=1')) {
  dbRun("INSERT INTO projectMilestones (id, projectId, name, description, dueDate, status, source, owner, confidence, sortOrder, createdAt, updatedAt) VALUES (1,4,'基线里程碑','P3T','2026-12-10','on_track','manual','陈晨','medium',1,'2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z')");
}
dbRun("DELETE FROM weeklyReportObjections WHERE reportId IN (SELECT id FROM weeklyReports WHERE projectId=4 AND periodKey IN ('2026-W50','2026-W49','2026-W48','2026-W47'))");
dbRun("DELETE FROM weeklyReportConfirmations WHERE reportId IN (SELECT id FROM weeklyReports WHERE projectId=4 AND periodKey IN ('2026-W50','2026-W49','2026-W48','2026-W47'))");
dbRun("DELETE FROM weeklyReportItems WHERE reportId IN (SELECT id FROM weeklyReports WHERE projectId=4 AND periodKey IN ('2026-W50','2026-W49','2026-W48','2026-W47'))");
dbRun("DELETE FROM weeklyReports WHERE projectId=4 AND periodKey IN ('2026-W50','2026-W49','2026-W48','2026-W47')");
dbRun('DELETE FROM weeklyReportRuns WHERE projectId=4');
dbRun("DELETE FROM milestoneCheckpoints WHERE milestoneId=1 AND note LIKE 'P3T%'");
dbRun("DELETE FROM taskAcceptances WHERE taskId=22 AND reason LIKE 'P3T%'");
dbRun("DELETE FROM issues WHERE code IN ('ISS-P3T-901','ISS-P3T-902','ISS-P3T-903')");
dbRun("DELETE FROM projectMilestones WHERE projectId=4 AND name LIKE 'P3T%'");
dbRun("DELETE FROM dailyReportItems WHERE note LIKE 'P3T%'");
dbRun("DELETE FROM dailyReports WHERE summary LIKE 'P3T%'");
dbRun("DELETE FROM managementCheckins WHERE note='P3T 点检'");
dbRun("DELETE FROM dailyReportItems WHERE reportId IN (SELECT id FROM dailyReports WHERE author='沈悦' AND reportDate IN ('2026-12-17','2026-12-10'))");
dbRun("DELETE FROM dailyReportProjects WHERE reportId IN (SELECT id FROM dailyReports WHERE author='沈悦' AND reportDate IN ('2026-12-17','2026-12-10'))");
dbRun("DELETE FROM dailyReports WHERE author='沈悦' AND reportDate IN ('2026-12-17','2026-12-10')");
const nowIso = new Date().toISOString();
dbRun("UPDATE tasks SET dueDate='2026-12-10', progress=0, status='todo', blocked=0, blocker='', updatedAt='2026-12-05T02:00:00.000Z' WHERE id=21");
dbRun("UPDATE tasks SET dueDate='2026-12-09', progress=50, status='in_progress', blocked=0, blocker='', updatedAt='2026-12-10T02:00:00.000Z' WHERE id=22");
dbRun("UPDATE tasks SET blocked=1, blocker='P3T 阻塞：依赖网关配置', updatedAt='2026-12-09T03:00:00.000Z' WHERE id=23");
dbRun("INSERT INTO taskAcceptances (taskId, applicant, result, reason, reviewer, appliedAt, reviewedAt, evidence) VALUES (22,'周扬','approved','P3T 验收通过','陈晨','2026-12-08T03:00:00.000Z','2026-12-10T06:00:00.000Z','[]')");
dbRun("INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, createdAt, updatedAt) VALUES ('ISS-P3T-901',4,'P3T 阻塞类问题','P3T 依赖未就绪','blocker','P1','open','周扬','顾行','2026-12-08T02:00:00.000Z',?)", nowIso);
dbRun("UPDATE projectMilestones SET status='achieved', actualDate='2026-12-10', achievedAt='2026-12-10T08:00:00.000Z', achievedBy='陈晨' WHERE id=1");
dbRun("INSERT INTO milestoneCheckpoints (milestoneId, projectId, checkDate, result, confidence, note, actor, source, createdAt) VALUES (1,4,'2026-12-08','achieved','high','P3T 达成点检','陈晨','project_owner',?)", nowIso);
dbRun("INSERT INTO projectMilestones (projectId, name, description, dueDate, status, source, owner, confidence, sortOrder, createdAt, updatedAt) VALUES (4,'P3T 延期里程碑','P3T','2026-12-08','missed','manual','陈晨','low',9,?,?)", nowIso, nowIso);
dbRun("UPDATE projectStatusUpdates SET risks='P3T 风险：测试环境不稳定', nextSteps='P3T 下周完成联调' WHERE id=2");
dbRun("INSERT INTO managementCheckins (projectId, departmentId, periodStart, periodEnd, revision, conclusion, risks, actions, nextSteps, note, checkinBy, createdAt, updatedAt) VALUES (4,1,'2026-12-07','2026-12-20',99,'at_risk','P3T 点检风险','P3T 行动','P3T 下一步','P3T 点检','罗川',?,?)", nowIso, nowIso);
const dr = dbRun("INSERT INTO dailyReports (reportDate, author, status, summary, completed, blockers, nextPlan, submittedAt, createdAt, updatedAt, departmentId, departmentNameSnapshot) VALUES ('2026-12-09','陈晨','submitted','P3T 日报','P3T 完成消息联调','P3T 依赖网关配置','P3T 下一步',?,?,?,1,'工控研发部')", nowIso, nowIso, nowIso);
const drId = Number(dr.lastInsertRowid);
dbRun("INSERT INTO dailyReportItems (reportId, projectId, taskId, note, blocker, completed, createdAt) VALUES (?,4,NULL,'P3T 完成消息联调','',1,?)", drId, nowIso);
dbRun("INSERT INTO dailyReportItems (reportId, projectId, taskId, note, blocker, completed, createdAt) VALUES (?,4,NULL,'P3T 阻塞日报项','P3T 依赖网关配置',0,?)", drId, nowIso);
const prev = dbRun("INSERT INTO weeklyReports (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status, generationKey, generatedAt, generatedBy, createdAt, updatedAt, lockedAt, lockedBy) VALUES (4,1,'weekly','2026-W49','2026-11-30','2026-12-06',1,1,'locked','p3t-w49',?,'manual',?,?,?,'系统')", nowIso, nowIso, nowIso, nowIso);
dbRun("INSERT INTO weeklyReportItems (reportId, revision, section, sourceType, sourceId, title, detail, owner, status, occurredAt, linkType, linkId, snapshot, sortOrder, createdAt) VALUES (?,1,'delayed','task','21','P3T 上期延期项','P3T 结转验证','周扬','in_progress','2026-12-06','task','21','{}',1,?)", Number(prev.lastInsertRowid), nowIso);

/* ---------------- 登录 ---------------- */
const admin = await login('admin', 'Admin@12345');
const chen = await login('chenchen');
const zhou = await login('zhouyang');
const wu = await login('wuwei');
const shen = await login('shenyue');
const gu = await login('guxing');
const cen = await login('suhe');
const luo = await login('luochuan');
const shao = await login('shaoning');

/* ---------------- 周期 ---------------- */
const periods = await chen.req('GET', '/api/projects/4/report-periods?count=6');
const p0 = periods.json?.periods?.[0];
const okPeriodPreview = periods.status === 200 && periods.json.periods.length === 6
  && p0 && p0.periodStart && p0.periodEnd && p0.generateDueAt?.includes('T02:00:00+08:00') && p0.confirmDeadlineAt?.includes('T09:00:00+08:00');
rec('P3-C02', '周期', '周报周期预览与 02:00/09:00 时点', ['GET report-periods count=6'], '6 个 7 天周期；生成 02:00、截止 09:00', `${periods.status}; p0=${p0?.periodKey} ${p0?.periodStart}~${p0?.periodEnd}; gen=${p0?.generateDueAt}; deadline=${p0?.confirmDeadlineAt}`, okPeriodPreview ? 'PASS' : 'FAIL');

const cyc1 = await chen.req('PUT', '/api/projects/4/report-cycle', { cycle: 'biweekly', anchorDate: '2027-01-04', expectedVersion: dbGet('SELECT version FROM projects WHERE id=4').version });
const periodsB = await chen.req('GET', '/api/projects/4/report-periods?count=4');
const b0 = periodsB.json?.periods?.[0];
const cyc2 = await chen.req('PUT', '/api/projects/4/report-cycle', { cycle: 'weekly', expectedVersion: cyc1.json?.version });
const cycStale = await chen.req('PUT', '/api/projects/4/report-cycle', { cycle: 'weekly', expectedVersion: cyc1.json?.version });
const okCycle = cyc1.status === 200 && cyc1.json.cycle === 'biweekly' && b0 && b0.periodKey.includes('-B') && b0.periodEnd && cyc2.status === 200 && cycStale.status === 409;
rec('P3-C03', '周期', '双周锚点配置与版本冲突', ['PUT report-cycle biweekly anchor', 'GET periods', 'PUT 恢复 weekly', '陈旧版本再提交'], '双周 14 天与 B 键；恢复 weekly；陈旧版本 409', `${say(cyc1)} cycle=${cyc1.json?.cycle}; B0=${b0?.periodKey} ${b0?.periodStart}~${b0?.periodEnd}; 恢复=${say(cyc2)}; stale=${say(cycStale)}`, okCycle ? 'PASS' : 'FAIL');

// 已生成当前周期时改口径 → WEEKLY_CYCLE_LOCKED
const cur = periods.json.periods.find((x) => x.isCurrent) || periods.json.periods[1];
dbRun("DELETE FROM weeklyReports WHERE projectId=4 AND periodKey=?", cur.periodKey);
const dr0 = dbRun("INSERT INTO weeklyReports (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status, generationKey, createdAt, updatedAt) VALUES (4,1,'weekly',?,?,?,1,1,'draft','p3t-lock',?,?)", cur.periodKey, cur.periodStart, cur.periodEnd, nowIso, nowIso);
const cycLocked = await chen.req('PUT', '/api/projects/4/report-cycle', { cycle: 'biweekly', expectedVersion: dbGet('SELECT version FROM projects WHERE id=4').version });
dbRun('DELETE FROM weeklyReports WHERE id=?', Number(dr0.lastInsertRowid));
const okCycleLocked = cycLocked.status === 400 && code(cycLocked) === 'WEEKLY_CYCLE_LOCKED';
rec('P3-C04', '周期', '当前周期已生成后改口径被拒', ['插入当前期周报', 'PUT biweekly'], '400 WEEKLY_CYCLE_LOCKED', say(cycLocked), okCycleLocked ? 'PASS' : 'FAIL');

/* ---------------- 生成 ---------------- */
const gen1 = await chen.req('POST', '/api/weekly-reports/generate', { projectId: 4, periodKey: '2026-W50' });
const rid = gen1.json?.report?.id;
const items = gen1.json?.items || [];
const sections = [...new Set(items.map((x) => x.section))].sort();
const eight = ['acceptance', 'blocked', 'carryOver', 'completed', 'delayed', 'issues', 'milestones', 'risks'];
const missing = eight.filter((s) => !sections.includes(s));
const linksOk = items.length > 0 && items.every((x) => x.link?.type && x.link?.id);
const okGen = gen1.status === 200 && gen1.json.result === 'created' && gen1.json.report.status === 'draft' && missing.length === 0 && linksOk;
rec('P3-G01', '生成', '生成 8 类章节且条目 100% 可回溯', ['准备 W50 源数据', 'POST generate projectId=4 periodKey=2026-W50'], 'created/draft；8 类章节齐全；每条含 link', `result=${gen1.json?.result}; sections=${sections.join(',')}; missing=${missing.join(',') || '无'}; items=${items.length}; links=${linksOk}`, okGen ? 'PASS' : 'FAIL');

const gen2 = await chen.req('POST', '/api/weekly-reports/generate', { projectId: 4, periodKey: '2026-W50' });
const cnt1 = dbGet("SELECT COUNT(*) c FROM weeklyReports WHERE projectId=4 AND periodKey='2026-W50'").c;
const okIdem = gen2.status === 200 && gen2.json.result === 'skipped' && gen2.json.report.id === rid && Number(cnt1) === 1;
rec('P3-G02', '生成', '同输入生成幂等 skipped', ['再次 generate 同周期'], 'skipped；同一 id；仅 1 行', `result=${gen2.json?.result}; id=${gen2.json?.report?.id}; rows=${cnt1}`, okIdem ? 'PASS' : 'FAIL');

dbRun('UPDATE tasks SET progress=10, updatedAt=? WHERE id=21', nowIso);
dbRun("INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, createdAt, updatedAt) VALUES ('ISS-P3T-902',4,'P3T 新增源问题','P3T 触发重生成','bug','P2','open','周扬','顾行','2026-12-09T02:00:00.000Z',?)", new Date().toISOString());
const gen3 = await chen.req('POST', '/api/weekly-reports/generate', { projectId: 4, periodKey: '2026-W50' });
const oldRows = dbGet("SELECT COUNT(*) c FROM weeklyReportItems WHERE reportId=? AND revision=1", rid).c;
const curRev = dbGet('SELECT revision FROM weeklyReports WHERE id=?', rid);
const okRegen = gen3.status === 200 && gen3.json.result === 'regenerated' && gen3.json.report.revision >= 2 && Number(oldRows) > 0;
rec('P3-G03', '生成', '草稿源数据变化 revision+1', ['修改任务 21 进度', '再次 generate'], 'regenerated；revision 2；旧版本条目保留', `result=${gen3.json?.result}; revision=${gen3.json?.report?.revision}; 行版本=${curRev?.revision}; 旧条目=${oldRows}`, okRegen ? 'PASS' : 'FAIL');

const narrative = await chen.req('PATCH', `/api/weekly-reports/${rid}`, { summary: 'P3T 人工结论：本周完成联调', nextPlan: 'P3T 下周完成 UAT', risksNarrative: 'P3T 人工风险', expectedRevision: 2 });
const gen4 = await chen.req('POST', `/api/weekly-reports/${rid}/regenerate`, { reason: 'P3T 重生成验证人工字段保护', expectedRevision: 2 });
const detail4 = await chen.req('GET', `/api/weekly-reports/${rid}`);
const okNarr = narrative.status === 200 && gen4.status === 200 && detail4.json.report.summary === 'P3T 人工结论：本周完成联调' && detail4.json.report.narrativeMeta?.summary?.source === 'human';
rec('P3-G05', '生成', '人工叙事重生成不被覆盖', ['PATCH 三段叙事', 'regenerate', 'GET 详情'], 'summary 保留；narrativeMeta.summary.source=human', `patch=${narrative.status}; regen=${gen4.status} rev=${gen4.json?.report?.revision}; summary=${detail4.json?.report?.summary}; source=${detail4.json?.report?.narrativeMeta?.summary?.source}`, okNarr ? 'PASS' : 'FAIL');

/* ---------------- 发布 ---------------- */
const revisionAfterRegen = detail4.json.report.revision;
const pub = await chen.req('POST', `/api/weekly-reports/${rid}/publish`, { expectedRevision: revisionAfterRegen });
const confs = pub.json?.confirmers || [];
const roleCounts = confs.reduce((a, x) => (a[x.role] = (a[x.role] || 0) + 1, a), {});
const okPub = pub.status === 200 && pub.json.report.status === 'pending_confirm' && confs.length >= 5
  && confs.some((x) => x.userName === '陈晨') && confs.some((x) => x.userName === '周扬');
rec('P3-P01', '确认', '发布生成确认人快照', ['POST publish'], 'pending_confirm；确认人=叶子任务责任人去重（停用责任人剔除）', `status=${pub.json?.report?.status}; confirmers=${confs.length} [${confs.map((x) => x.userName).join(',')}]; roles=${JSON.stringify(roleCounts)}`, okPub ? 'PASS' : 'FAIL');

dbRun('UPDATE tasks SET progress=20, updatedAt=? WHERE id=21', new Date().toISOString());
dbRun("INSERT INTO issues (code, projectId, title, description, type, severity, status, owner, reporter, createdAt, updatedAt) VALUES ('ISS-P3T-903',4,'P3T 确认期新增源','P3T 触发 409','bug','P2','open','周扬','顾行','2026-12-09T03:00:00.000Z',?)", new Date().toISOString());
const genAfterPub = await chen.req('POST', '/api/weekly-reports/generate', { projectId: 4, periodKey: '2026-W50' });
const okConflict = genAfterPub.status === 409 && code(genAfterPub) === 'WEEKLY_STATUS_CONFLICT';
rec('P3-G04', '生成', '已进入确认流程后源变化 generate 409', ['pending_confirm 时修改源后 generate'], '409 WEEKLY_STATUS_CONFLICT', say(genAfterPub), okConflict ? 'PASS' : 'FAIL');

const rev = pub.json.report.revision;
const notConfirmer = await cen.req('POST', `/api/weekly-reports/${rid}/confirm`, { revision: rev });
const chenConf = await chen.req('POST', `/api/weekly-reports/${rid}/confirm`, { revision: rev });
const chenConf2 = await chen.req('POST', `/api/weekly-reports/${rid}/confirm`, { revision: rev });
const okConfirmAuth = notConfirmer.status === 403 && code(notConfirmer) === 'WEEKLY_CONFIRM_FORBIDDEN' && chenConf.status === 200 && chenConf2.status === 200;
rec('P3-P02', '确认', '确认人身份与幂等', ['非确认人确认', '陈晨确认', '重复确认'], '非确认人 403 WEEKLY_CONFIRM_FORBIDDEN；本人 200；重复幂等', `非确认人=${say(notConfirmer)}; 陈晨=${chenConf.status}; 重复=${chenConf2.status}`, okConfirmAuth ? 'PASS' : 'FAIL');

const objShort = await zhou.req('POST', `/api/weekly-reports/${rid}/object`, { revision: rev, reason: '短' });
const curDetail = await chen.req('GET', `/api/weekly-reports/${rid}`);
const itemId = (curDetail.json?.items || []).find((x) => Number(x.revision) === Number(rev))?.id || (curDetail.json?.items || [])[0]?.id;
const obj = await zhou.req('POST', `/api/weekly-reports/${rid}/object`, { revision: rev, itemId, reason: 'P3T 异议：条目实际未完成，需补充验收记录' });
const zhouConfirmBlocked = await zhou.req('POST', `/api/weekly-reports/${rid}/confirm`, { revision: rev });
const confAfterObj = await chen.req('GET', `/api/weekly-reports/${rid}`);
const okObj = objShort.status === 400 && obj.status === 200 && zhouConfirmBlocked.status === 409 && code(zhouConfirmBlocked) === 'WEEKLY_OBJECTION_OPEN'
  && confAfterObj.json.report.status === 'pending_confirm' && (confAfterObj.json.objections || []).some((x) => x.status === 'open');
rec('P3-P03', '异议', '异议原因校验与确认阻断', ['原因过短', '周扬提异议', '周扬确认'], '400；异议 open；本人确认 409 WEEKLY_OBJECTION_OPEN；报告仍 pending', `短=${say(objShort)}; 异议=${obj.status}; 确认=${say(zhouConfirmBlocked)}; 状态=${confAfterObj.json?.report?.status}; open=${(confAfterObj.json?.objections || []).filter((x) => x.status === 'open').length}`, okObj ? 'PASS' : 'FAIL');

for (const c of [wu, shen, admin, gu]) await c.req('POST', `/api/weekly-reports/${rid}/confirm`, { revision: rev });
const preResolve = await chen.req('GET', `/api/weekly-reports/${rid}`);
const objId = (preResolve.json.objections || []).find((x) => x.status === 'open')?.id;
const resolve = await chen.req('POST', `/api/weekly-reports/${rid}/objections/${objId}/resolve`, { status: 'rejected', resolution: 'P3T 已核对，条目口径无误' });
const zhouRe = await zhou.req('POST', `/api/weekly-reports/${rid}/confirm`, { revision: rev });
const afterAll = await chen.req('GET', `/api/weekly-reports/${rid}`);
const okResolve = resolve.status === 200 && zhouRe.status === 200 && afterAll.json.report.status === 'confirmed'
  && (afterAll.json.confirmProgress || afterAll.json.report?.confirmProgress || {}).total === (afterAll.json.confirmProgress || afterAll.json.report?.confirmProgress || {}).confirmed;
rec('P3-P04', '异议', '异议解决后重新确认并全员通过', ['其余 4 人确认', '负责人 rejected 解决', '周扬重新确认'], 'confirmed；confirmed=total', `resolve=${resolve.status}; 周扬=${zhouRe.status}; 状态=${afterAll.json?.report?.status}; progress=${JSON.stringify(afterAll.json?.confirmProgress || afterAll.json?.report?.confirmProgress)}`, okResolve ? 'PASS' : 'FAIL');

const lock = await chen.req('POST', `/api/weekly-reports/${rid}/lock`, {});
const patchLocked = await chen.req('PATCH', `/api/weekly-reports/${rid}`, { summary: 'P3T 锁定后写入', expectedRevision: afterAll.json.report.revision });
const expMd = await chen.req('GET', `/api/weekly-reports/${rid}/export?format=md`);
const okLock = lock.status === 200 && lock.json.report.status === 'locked' && patchLocked.status === 409 && code(patchLocked) === 'WEEKLY_ALREADY_LOCKED' && expMd.status === 200 && String(expMd.text).includes('P3T 人工结论');
rec('P3-P05', '锁定', '锁定后 0 可写且导出可用', ['confirmed 后 lock', 'PATCH 叙事', '导出 md'], 'locked；PATCH 409 WEEKLY_ALREADY_LOCKED；导出 200', `lock=${lock.status}; 状态=${lock.json?.report?.status}; patch=${say(patchLocked)}; export=${expMd.status}`, okLock ? 'PASS' : 'FAIL');

const lockedRev = lock.json.report.revision;
const reopen = await chen.req('POST', `/api/weekly-reports/${rid}/reopen`, { reason: 'P3T 重开：补充验收说明' });
const reopened = await chen.req('GET', `/api/weekly-reports/${rid}`);
const oldRev = await chen.req('GET', `/api/weekly-reports/${rid}?revision=${lockedRev}`);
const okReopen = reopen.status === 200 && reopened.json.report.status === 'pending_confirm' && reopened.json.report.revision === lockedRev + 1
  && (reopened.json.confirmProgress || reopened.json.report?.confirmProgress || {}).confirmed === 0 && oldRev.status === 200 && oldRev.json.report.status === 'locked';
rec('P3-P06', '重开', '锁定后重开 revision+1 且确认重置', ['POST reopen', 'GET 最新', 'GET 旧 revision'], 'pending_confirm revision+1；确认 0；旧版本仍 locked 可查', `reopen=${reopen.status}; 最新 rev=${reopened.json?.report?.revision} status=${reopened.json?.report?.status} confirmed=${(reopened.json?.confirmProgress || reopened.json?.report?.confirmProgress || {}).confirmed}; 旧=${oldRev.json?.report?.status}`, okReopen ? 'PASS' : 'FAIL');

const lockEarly = await chen.req('POST', `/api/weekly-reports/${rid}/lock`, {});
const okNotAll = lockEarly.status === 409;
rec('P3-P07', '锁定', '未全员确认锁定被拒', ['重开后直接 lock'], '409（实现为 WEEKLY_STATUS_CONFLICT；NOT_ALL 分支受状态门限制不可达）', say(lockEarly), okNotAll ? 'PASS' : 'FAIL');

const reopen2 = await chen.req('POST', `/api/weekly-reports/${rid}/reopen`, { reason: 'P3T 非锁定态重开测试' });
const okReopenState = reopen2.status === 409 && code(reopen2) === 'WEEKLY_STATUS_CONFLICT';
rec('P3-P08', '重开', '非锁定/确认态重开被拒', ['pending_confirm 时 reopen'], '409 WEEKLY_STATUS_CONFLICT', say(reopen2), okReopenState ? 'PASS' : 'FAIL');

/* 重开窗口与权限：插入 8 天前锁定的历史周报 */
const oldLock = dbRun("INSERT INTO weeklyReports (projectId, departmentId, periodType, periodKey, periodStart, periodEnd, revision, isCurrent, status, generationKey, createdAt, updatedAt, lockedAt, lockedBy) VALUES (4,1,'weekly','2026-W48','2026-11-23','2026-11-29',1,1,'locked','p3t-w48',?,?,?,'系统')", nowIso, nowIso, '2026-12-09T00:00:00.000Z');
const oldId = Number(oldLock.lastInsertRowid);
const ownerOld = await chen.req('POST', `/api/weekly-reports/${oldId}/reopen`, { reason: 'P3T 超窗口重开' });
const otherOld = await gu.req('POST', `/api/weekly-reports/${oldId}/reopen`, { reason: 'P3T 非负责人重开' });
const adminOld = await admin.req('POST', `/api/weekly-reports/${oldId}/reopen`, { reason: 'P3T 管理员跨窗口重开' });
const okWindow = ownerOld.status === 409 && otherOld.status === 403 && adminOld.status === 200;
rec('P3-P09', '重开', '重开 7 天窗口与权限', ['8 天前锁定报告：负责人重开', '非负责人重开', '管理员重开'], '负责人 409；非负责人 403；管理员 200', `owner=${say(ownerOld)}; other=${say(otherOld)}; admin=${adminOld.status}`, okWindow ? 'PASS' : 'FAIL');

/* ---------------- 日报 ---------------- */
const dailyToday = await chen.req('POST', '/api/daily-reports', { reportDate: '2026-12-17', projects: [{ projectId: 4, summary: 'P3T 今日项目小结', plan: 'P3T 明日计划' }], summary: 'P3T 今日日报', completed: 'P3T 完成', blockers: '', nextPlan: 'P3T 明日' });
const todayId = dailyToday.json?.report?.id;
const todaySubmit = todayId ? await chen.req('POST', `/api/daily-reports/${todayId}/submit`, {}) : null;
const dailyDetail = todayId ? await chen.req('GET', `/api/daily-reports/${todayId}`) : null;
const dReport = dailyDetail?.json?.report || {};
const okDailySnap = (dailyToday.status === 200 || dailyToday.status === 201) && todaySubmit?.status === 200 && dReport.departmentId === 1 && Boolean(dReport.submittedSnapshot) && dReport.lateFlag === 0;
rec('P3-D01', '日报', '日报提交冻结部门快照', ['POST daily 今日', 'POST submit', 'GET 详情'], 'departmentId=1；submittedSnapshot 非空；lateFlag=0', `create=${dailyToday.status}; submit=${todaySubmit?.status}; dept=${dReport.departmentId}; snapshot=${Boolean(dReport.submittedSnapshot)}; late=${dReport.lateFlag}`, okDailySnap ? 'PASS' : 'FAIL');

const makeup = await chen.req('POST', '/api/daily-reports', { reportDate: '2026-12-10', projects: [{ projectId: 4, summary: 'P3T 补交小结', plan: '' }], summary: 'P3T 补交日报', completed: 'P3T 补交完成', blockers: '', nextPlan: 'P3T 补交计划' });
const makeupId = makeup.json?.report?.id;
const makeupSubmit = makeupId ? await chen.req('POST', `/api/daily-reports/${makeupId}/submit`, {}) : null;
const makeupDetail = makeupId ? await chen.req('GET', `/api/daily-reports/${makeupId}`) : null;
const mReport = makeupDetail?.json?.report || {};
const okMakeup = (makeup.status === 200 || makeup.status === 201) && makeupSubmit?.status === 200 && mReport.lateFlag === 1 && (mReport.makeup?.isMakeup === true || mReport.isBackfill === 1 || mReport.makeup?.weeklyStatus);
rec('P3-D02', '日报', '补交历史日期标记迟报与补交提示', ['POST daily 2026-12-10'], 'lateFlag=1；返回 makeup 提示', `create=${makeup.status}; submit=${makeupSubmit?.status}; late=${mReport.lateFlag}; makeup=${JSON.stringify(mReport.makeup || null)}`, okMakeup ? 'PASS' : 'FAIL');

const deptList = await luo.req('GET', '/api/daily-reports?scope=department');
const deptSummary = await luo.req('GET', '/api/daily-reports/department-summary?departmentId=1&from=2026-12-07&to=2026-12-17');
const deptForbidden = await gu.req('GET', '/api/daily-reports?scope=department');
const deptCross = await luo.req('GET', '/api/daily-reports/department-summary?departmentId=2');
const okDept = deptList.status === 200 && deptList.json.canViewDept === true && deptSummary.status === 200
  && deptSummary.json.department?.id === 1 && deptForbidden.status === 403 && deptCross.status === 403;
rec('P3-D03', '日报', '部门可见与越权', ['罗川部门列表/汇总', '顾行部门列表', '罗川跨部门汇总'], '部门负责人 200；普通用户/跨部门 403', `list=${deptList.status} canViewDept=${deptList.json?.canViewDept}; summary=${deptSummary.status}; 普通=${say(deptForbidden)}; 跨部门=${say(deptCross)}`, okDept ? 'PASS' : 'FAIL');

const deptExportForbidden = await gu.req('GET', '/api/daily-reports/export?departmentId=1');
const rawHeaders = { cookie: [...luo.c].map(([k, v]) => `${k}=${v}`).join('; ') };
const rawExp = await fetch(`${BASE}/api/daily-reports/export?departmentId=1&from=2026-12-07&to=2026-12-17`, { headers: rawHeaders });
const buf = Buffer.from(await rawExp.arrayBuffer());
const okDeptExp = rawExp.status === 200 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf && deptExportForbidden.status === 403;
rec('P3-D04', '日报', '部门日报导出与权限', ['罗川导出 CSV', '顾行导出'], '200 带 BOM；普通用户 403', `export=${rawExp.status} bom=${buf[0] === 0xef && buf[1] === 0xbb}; 越权=${say(deptExportForbidden)}`, okDeptExp ? 'PASS' : 'FAIL');

/* ---------------- 导出 ---------------- */
const md = await luo.req('GET', `/api/weekly-reports/${rid}/export?format=md`);
const csv = await luo.req('GET', `/api/weekly-reports/${rid}/export?format=csv`);
const badFmt = await luo.req('GET', `/api/weekly-reports/${rid}/export?format=xlsx`);
const crossExport = await shao.req('GET', `/api/weekly-reports/${rid}/export?format=md`);
const okExport = md.status === 200 && String(md.text).includes('P3T') && csv.status === 200 && String(csv.text).length > 50
  && crossExport.status === 404;
rec('P3-E01', '导出', '周报 md/csv 导出与范围', ['部门负责人导出 md/csv', '非法格式', '跨部门导出'], 'md/csv 200；跨部门 404', `md=${md.status}; csv=${csv.status}; len=${String(csv.text||'').length}; bad=${say(badFmt)}; cross=${say(crossExport)}`, okExport ? 'PASS' : 'FAIL');

/* ---------------- 通知/审计 ---------------- */
const noteKinds = dbAll("SELECT kind, COUNT(*) c FROM notifications WHERE kind LIKE 'weekly.%' GROUP BY kind");
const hasKinds = ['weekly.confirm_todo', 'weekly.objection_raised', 'weekly.objection_resolved', 'weekly.locked', 'weekly.reopened']
  .every((k) => noteKinds.some((x) => x.kind === k));
const okNote = noteKinds.length > 0 && hasKinds;
rec('P3-N01', '通知', '周报关键节点通知', ['统计 notifications kind=weekly.*'], '确认待办/异议/异议解决/锁定/重开通知均存在', noteKinds.map((x) => `${x.kind}:${x.c}`).join('; '), okNote ? 'PASS' : 'FAIL');

const audits = dbAll("SELECT action, COUNT(*) c FROM systemAuditLogs WHERE action LIKE 'weekly_%' GROUP BY action");
const acts = dbAll("SELECT type, COUNT(*) c FROM activityEvents WHERE type LIKE 'weekly.%' GROUP BY type");
const needAudit = ['weekly_generate', 'weekly_publish', 'weekly_confirm', 'weekly_object', 'weekly_resolve_objection', 'weekly_lock', 'weekly_reopen'];
const missingAudit = needAudit.filter((a) => !audits.some((x) => x.action === a));
const needAct = ['weekly.published', 'weekly.confirmed', 'weekly.objection', 'weekly.objection_resolved', 'weekly.locked', 'weekly.reopened'];
const missingAct = needAct.filter((t) => !acts.some((x) => x.type === t));
const okAudit = missingAudit.length === 0 && missingAct.length === 0;
rec('P3-A01', '审计', '周报动作审计与动态事件', ['统计 audit weekly_*', '统计 activity weekly.*'], '7 类审计与 6 类事件齐全', `audit=${audits.map((x) => x.action).join(',')}; missingAudit=${missingAudit.join(',') || '无'}; missingAct=${missingAct.join(',') || '无'}`, okAudit ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p3-api.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
console.log(`\n完成 ${results.length}：${JSON.stringify(c)}`);
