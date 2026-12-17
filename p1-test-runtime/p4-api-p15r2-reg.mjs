import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3313';
const DB = '/workspace/pms-28ibeemc/p1-test-runtime/data-p15r2-reg/pms.db';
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
const sumSrc = (c) => Object.values(c.bySource || {}).reduce((a, b) => a + Number(b || 0), 0);
const iso = new Date().toISOString();
const today = '2026-12-17';

/* ---------------- 夹具 ---------------- */
const marker = 'P4T';
dbRun("DELETE FROM workItemStates");
dbRun("DELETE FROM alerts WHERE ruleCode LIKE 'p4t%'");
dbRun("DELETE FROM weeklyReportObjections WHERE reportId IN (SELECT id FROM weeklyReports WHERE periodKey IN ('2026-W52','2026-W53'))");
dbRun("DELETE FROM weeklyReportConfirmations WHERE reportId IN (SELECT id FROM weeklyReports WHERE periodKey IN ('2026-W52','2026-W53'))");
dbRun("DELETE FROM weeklyReports WHERE periodKey IN ('2026-W52','2026-W53')");
dbRun("DELETE FROM approvalNodes WHERE instanceId IN (SELECT id FROM approvalInstances WHERE title LIKE 'P4T%')");
dbRun("DELETE FROM approvalInstances WHERE title LIKE 'P4T%'");
dbRun("DELETE FROM issues WHERE code LIKE 'ISS-P4T%'");
dbRun("DELETE FROM taskAcceptances WHERE taskId IN (SELECT id FROM tasks WHERE title LIKE 'P4T%')");
dbRun("DELETE FROM tasks WHERE title LIKE 'P4T%'");
dbRun("DELETE FROM projectMilestones WHERE name LIKE 'P4T%'");
dbRun("DELETE FROM projects WHERE code IN ('P4T-A','P4T-B')");
dbRun("DELETE FROM dailyReports WHERE author='陈晨' AND reportDate=?", today);
dbRun("UPDATE appConfig SET value='2026-11-02' WHERE key='managementCheckinAnchorDate'");
const dept = Number(dbGet("SELECT departmentId FROM systemUsers WHERE username='luochuan'")?.departmentId || 1);
dbRun("UPDATE systemUsers SET departmentId=? WHERE name IN ('陈晨','顾行')", dept);
dbRun("INSERT INTO projects (code,name,description,goal,owner,status,priority,startDate,endDate,createdAt,updatedAt,departmentId) VALUES ('P4T-A','P4 工作台项目 A','','','陈晨','in_progress','P1','2026-12-17','2027-01-16',?,?,?)", iso, iso, dept);
dbRun("INSERT INTO projects (code,name,description,goal,owner,status,priority,startDate,endDate,createdAt,updatedAt,departmentId) VALUES ('P4T-B','P4 工作台项目 B','','','陈晨','in_progress','P2','2026-12-17','2027-01-16',?,?,?)", iso, iso, dept);
const pA = Number(dbGet("SELECT id FROM projects WHERE code='P4T-A'").id);
const pB = Number(dbGet("SELECT id FROM projects WHERE code='P4T-B'").id);
const insTask = (projectId, title, assignee, priority, due, blocked = 0, progress = 20) =>
  Number(dbRun("INSERT INTO tasks (projectId,parentId,title,description,assignee,assignees,priority,estimateDays,startDate,dueDate,progress,status,blocked,createdAt,updatedAt) VALUES (?,NULL,?,?,?,?,?,2,?,?,?, 'in_progress',?,?,?)",
    projectId, title, '', assignee, JSON.stringify([assignee]), priority, today, due, progress, blocked, iso, iso).lastInsertRowid);
const t1 = insTask(pA, 'P4T 任务一', '陈晨', 'high', today);
const t2 = insTask(pA, 'P4T 任务二', '陈晨', 'urgent', '2026-12-14', 1);
const tAlert = insTask(pA, 'P4T 预警任务', '陈晨', 'medium', '2026-12-19');
const tAccept = insTask(pA, 'P4T 验收任务', '林一', 'medium', today, 0, 90);
dbRun("INSERT INTO taskAcceptances (taskId,applicant,result,reviewer,appliedAt,evidence) VALUES (?,'林一','pending','陈晨',?,'[]')", tAccept, iso);
const i1 = Number(dbRun("INSERT INTO issues (code,projectId,title,description,type,severity,status,owner,reporter,dueDate,createdAt,updatedAt) VALUES ('ISS-P4T-01',?,'P4T 问题一','','blocker','P0','open','陈晨','顾行',?,?,?)", pA, today, iso, iso).lastInsertRowid);
const i2 = Number(dbRun("INSERT INTO issues (code,projectId,title,description,type,severity,status,owner,reporter,dueDate,createdAt,updatedAt) VALUES ('ISS-P4T-02',?,'P4T 问题二','','bug','P1','in_progress','陈晨','顾行','2026-12-15',?,?)", pB, iso, iso).lastInsertRowid);
const appr = Number(dbRun("INSERT INTO approvalInstances (flowKey,flowVersion,bizType,bizId,bizCode,projectId,departmentId,title,status,currentStepKey,initiator,version,snapshot,createdAt,startedAt) VALUES ('projectChange',1,'projectChange',?,'P4T-A',?,?,'P4T 变更审批','running','review','陈晨',1,'{}',?,?)", pA, pA, dept, iso, iso).lastInsertRowid);
dbRun("INSERT INTO approvalNodes (instanceId,stepKey,sequence,label,nodeType,reviewers,status,createdAt,updatedAt,dueAt) VALUES (?,'review',1,'负责人审批','approval','[\"陈晨\"]','pending',?,?,?)", appr, iso, iso, today);
const apprAcc = Number(dbRun("INSERT INTO approvalInstances (flowKey,flowVersion,bizType,bizId,bizCode,projectId,departmentId,title,status,currentStepKey,initiator,version,snapshot,createdAt,startedAt) VALUES ('taskAcceptance',1,'taskAcceptance',999999,'P4T-A',?,?,'P4T 验收审批（应排除）','running','review','陈晨',1,'{}',?,?)", pA, dept, iso, iso).lastInsertRowid);
dbRun("INSERT INTO approvalNodes (instanceId,stepKey,sequence,label,nodeType,reviewers,status,createdAt,updatedAt,dueAt) VALUES (?,'review',1,'验收审批','approval','[\"陈晨\"]','pending',?,?,?)", apprAcc, iso, iso, today);
const ownerId = Number(dbGet("SELECT id FROM systemUsers WHERE name='陈晨'").id);
const w1 = Number(dbRun("INSERT INTO weeklyReports (projectId,departmentId,periodType,periodKey,periodStart,periodEnd,revision,isCurrent,status,createdAt,updatedAt,confirmDeadlineAt) VALUES (?,?,'weekly','2026-W52','2026-12-14','2026-12-20',1,1,'pending_confirm',?,?,'2026-12-17T09:00:00+08:00')", pA, dept, iso, iso).lastInsertRowid);
dbRun("INSERT INTO weeklyReportConfirmations (reportId,revision,userId,userName,role,status,createdAt,updatedAt) VALUES (?,1,?,'陈晨','task_assignee','pending',?,?)", w1, ownerId, iso, iso);
const w2 = Number(dbRun("INSERT INTO weeklyReports (projectId,departmentId,periodType,periodKey,periodStart,periodEnd,revision,isCurrent,status,createdAt,updatedAt,confirmDeadlineAt) VALUES (?,?,'weekly','2026-W53','2026-12-21','2026-12-27',1,1,'pending_confirm',?,?,'2026-12-17T09:00:00+08:00')", pB, dept, iso, iso).lastInsertRowid);
dbRun("INSERT INTO weeklyReportConfirmations (reportId,revision,userId,userName,role,status,createdAt,updatedAt) VALUES (?,1,?,'陈晨','task_assignee','pending',?,?)", w2, ownerId, iso, iso);
dbRun("INSERT INTO weeklyReportObjections (reportId,revision,raisedBy,raisedById,reason,status,createdAt) VALUES (?,1,'陈晨',?,'P4T 异议未解决','open',?)", w2, ownerId, iso);
const m1 = Number(dbRun("INSERT INTO projectMilestones (projectId,name,description,dueDate,status,source,owner,weight,confidence,sortOrder,createdAt,updatedAt) VALUES (?,'P4T 里程碑','','2026-12-24','planned','manual','陈晨',1,'medium',1,?,?)", pA, iso, iso).lastInsertRowid);
dbRun("INSERT INTO milestoneCheckpoints (milestoneId,projectId,checkDate,result,confidence,progressSnapshot,note,actions,actor,source,createdAt) VALUES (?,?,'2026-12-03','on_track','medium',30,'','','陈晨','project_owner',?)", m1, pA, iso);
const aProject = Number(dbRun("INSERT INTO alerts (projectId,targetType,targetId,ruleCode,level,title,detail,status,active,firstAt,lastAt) VALUES (?,'project',?,'p4t_project','red','P4T 项目红灯','','open',1,?,?)", pA, pA, iso, iso).lastInsertRowid);
const aIssue = Number(dbRun("INSERT INTO alerts (projectId,targetType,targetId,ruleCode,level,title,detail,status,active,firstAt,lastAt) VALUES (?,'issue',?,'p4t_issue','yellow','P4T 问题预警','','open',1,?,?)", pA, i1, iso, iso).lastInsertRowid);
const aTask = Number(dbRun("INSERT INTO alerts (projectId,targetType,targetId,ruleCode,level,title,detail,status,active,firstAt,lastAt) VALUES (?,'task',?,'p4t_task','yellow','P4T 任务预警','','open',1,?,?)", pA, t1, iso, iso).lastInsertRowid);

/* ---------------- 登录 ---------------- */
const admin = await login('admin', 'Admin@12345');
const chen = await login('chenchen');
const luo = await login('luochuan');
const shen = await login('shenyue');
const chenId = Number(chen.jsonId || (await chen.req('GET', '/api/auth/me')).json?.user?.id);

/* ---------------- 计数与来源 ---------------- */
const wb = await chen.req('GET', '/api/workbench?scope=self&view=quadrants');
const wbList = await chen.req('GET', '/api/workbench?scope=self&view=list');
const countR = await chen.req('GET', '/api/work-items/counts');
const listR = await chen.req('GET', '/api/work-items?state=active&size=200');
const counts = wb.json?.counts || {};
const srcKeys = (wb.json?.sources || []).map((s) => s.key);
const quadKeys = (wb.json?.quadrants || []).map((q) => q.key);
const sumQ = (wb.json?.quadrants || []).reduce((a, q) => a + q.count, 0);
const sumSourceC = (wb.json?.sources || []).reduce((a, s) => a + Number(s.count || 0), 0);
const okC01 = wb.status === 200 && countR.status === 200 && listR.status === 200
  && srcKeys.join(',') === 'task,approval,acceptance,issue,weekly,milestone,dept_checkin,alert,daily'
  && quadKeys.join(',') === 'q1_do,q2_schedule,q3_quick,q4_later'
  && counts.total === sumQ && counts.total === sumSrc(counts) && counts.total === sumSourceC
  && counts.total === countR.json.counts.total && counts.total === listR.json.counts.total;
rec('P4-C01', '计数', '三处唯一计数与不变量', ['GET workbench quadrants', 'GET work-items/counts', 'GET work-items list'], '9 来源；total=q1+q2+q3+q4=ΣbySource=counts=列表', `total=${counts.total}; q=${sumQ}; src=${sumSrc(counts)}; sources=${sumSourceC}; counts=${countR.json?.counts?.total}; list=${listR.json?.counts?.total}; by=${JSON.stringify(counts.bySource)}`, okC01 ? 'PASS' : 'FAIL');

const listItems = listR.json?.items || [];
const keys = listItems.map((x) => x.key);
const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
const topOk = (wb.json?.quadrants || []).every((q) => q.items.length <= 5);
const okC02 = wbList.status === 200 && Array.isArray(wbList.json?.items) && dup.length === 0
  && listItems.every((x) => quadKeys.includes(x.quadrant)) && topOk;
rec('P4-C02', '计数', '列表视图、无重复 key、首屏每象限 ≤5', ['view=list 扁平条目', 'active 全量 size=200', '象限 items 长度'], '扁平 items；key 唯一；每象限 ≤5', `viewList=${Array.isArray(wbList.json?.items)}; dup=${dup.join(',') || '无'}; top<=5=${topOk}; n=${listItems.length}`, okC02 ? 'PASS' : 'FAIL');

const keySet = new Set(keys);
const need = [`task:${t1}`, `task:${t2}`, `approval:${appr}`, `acceptance:${dbGet("SELECT id FROM taskAcceptances WHERE taskId=?", tAccept).id}`, `issue:${i1}`, `issue:${i2}`, `weekly:${w1}`, `milestone:${m1}`, `alert:${aProject}`, `daily:${today}`];
const missing = need.filter((k) => !keySet.has(k));
const luoWb = await luo.req('GET', '/api/workbench?view=list');
const deptKey = (luoWb.json?.items || []).some((x) => x.source === 'dept_checkin');
const chenDeptStatus = (wb.json?.sources || []).find((s) => s.key === 'dept_checkin')?.status;
const luoDeptStatus = (luoWb.json?.sources || []).find((s) => s.key === 'dept_checkin')?.status;
const okS01 = missing.length === 0 && deptKey && (wb.json?.sources || []).every((s) => ['ok', 'disabled'].includes(s.status))
  && chenDeptStatus === 'disabled' && luoDeptStatus === 'ok';
rec('P4-S01', '来源', '九源覆盖与来源状态', ['9 类夹具', '陈晨 workbench', '罗川 dept_checkin'], '9 源齐全；无权限源 disabled、部门负责人 dept_checkin=ok', `missing=${missing.join(',') || '无'}; dept=${deptKey}; 陈晨dept=${chenDeptStatus}; 罗川dept=${luoDeptStatus}; status=${(wb.json?.sources || []).map((s) => s.status).join(',')}`, okS01 ? 'PASS' : 'FAIL');

const accItemKey = `acceptance:${dbGet("SELECT id FROM taskAcceptances WHERE taskId=?", tAccept).id}`;
const taskAccItem = listItems.find((x) => x.key === `task:${tAccept}`);
const issue1 = listItems.find((x) => x.key === `issue:${i1}`);
const task1 = listItems.find((x) => x.key === `task:${t1}`);
const okS02 = !keySet.has(`approval:${apprAcc}`) && !taskAccItem && !keySet.has(`alert:${aIssue}`) && !keySet.has(`alert:${aTask}`)
  && issue1?.sources?.includes('alert') && task1?.sources?.includes('alert') && keySet.has(accItemKey);
rec('P4-S02', '来源', '验收去重与预警合并', ['taskAcceptance 审批不出条', '挂 Issue/任务预警并入', '验收条目存在'], '无 taskAcceptance 审批、无 alert 独立条；sources 含 alert', `apprAcc=${keySet.has(`approval:${apprAcc}`)}; taskDup=${Boolean(taskAccItem)}; alertIssue=${keySet.has(`alert:${aIssue}`)}; alertTask=${keySet.has(`alert:${aTask}`)}; issueSrc=${issue1?.sources}; taskSrc=${task1?.sources}`, okS02 ? 'PASS' : 'FAIL');

const issuePrimary = listItems.filter((x) => x.source === 'issue').length;
const alertPrimary = listItems.filter((x) => x.source === 'alert').length;
const okS03 = issuePrimary === 2 && alertPrimary >= 1 && counts.bySource?.alert === alertPrimary && issue1?.reasons?.some((r) => r.includes('预警'));
rec('P4-S03', '来源', 'primarySource 计数与合并原因', ['primarySource=issue 2', '独立预警计 alert', '挂实体预警不计 alert'], 'issue 2；alert=独立预警数；合并条目含预警原因', `issue=${issuePrimary}; alert=${alertPrimary}; byAlert=${counts.bySource?.alert}; reasons=${issue1?.reasons?.join('|')}`, okS03 ? 'PASS' : 'FAIL');

const t2Item = listItems.find((x) => x.key === `task:${t2}`);
const okS04 = t2Item?.reasons?.some((r) => r.includes('逾期')) && t2Item?.overdueDays >= 3;
rec('P4-S04', '来源', '逾期任务单条与原因', ['任务 due -3 天'], '单条；reasons 含逾期', `item=${Boolean(t2Item)}; overdue=${t2Item?.overdueDays}; reasons=${t2Item?.reasons?.join('|')}`, okS04 ? 'PASS' : 'FAIL');

const okR01 = issue1?.quadrant === 'q1_do' && issue1?.importance === 100 && issue1?.urgency === 60;
rec('P4-R01', '评分', 'P0 阻塞 Issue 今天到期进 Q1', ['issue P0 blocker 今天'], 'q1_do；重要 100、紧急 60', `q=${issue1?.quadrant}; imp=${issue1?.importance}; urg=${issue1?.urgency}; score=${issue1?.score}`, okR01 ? 'PASS' : 'FAIL');

/* ---------------- 手动覆盖 ---------------- */
const beforeState = dbGet("SELECT * FROM workItemStates WHERE userId=? AND itemKey=?", chenId, `issue:${i2}`);
const patch1 = await chen.req('PATCH', `/api/work-items/${encodeURIComponent(`issue:${i2}`)}/state`, { quadrant: 'q1_do', expectedUpdatedAt: beforeState?.updatedAt });
const afterList = await chen.req('GET', '/api/work-items?state=active&size=200');
const i2Item = (afterList.json?.items || []).find((x) => x.key === `issue:${i2}`);
const okM01 = patch1.status === 200 && i2Item?.quadrant === 'q1_do' && i2Item?.quadrantSource === 'manual';
rec('P4-M01', '手动', '拖拽覆盖象限与手动标记', ['PATCH state quadrant=q1_do'], '200；quadrant=q1_do；source=manual', `patch=${say(patch1)}; q=${i2Item?.quadrant}; src=${i2Item?.quadrantSource}`, okM01 ? 'PASS' : 'FAIL');

const patchR1 = await chen.req('PATCH', `/api/work-items/${encodeURIComponent(`issue:${i1}`)}/state`, { rank: 20 });
const patchR2 = await chen.req('PATCH', `/api/work-items/${encodeURIComponent(`task:${t2}`)}/state`, { rank: 10 });
const listRank = await chen.req('GET', '/api/work-items?state=active&size=200&quadrant=q1_do');
const q1Order = (listRank.json?.items || []).map((x) => x.key);
const okM02 = patchR1.status === 200 && patchR2.status === 200 && q1Order.indexOf(`task:${t2}`) < q1Order.indexOf(`issue:${i1}`);
rec('P4-M02', '手动', '象限内 rank 排序', ['i1 rank=20', 't2 rank=10'], 't2 排在 i1 前', `order=${q1Order.join(',')}`, okM02 ? 'PASS' : 'FAIL');

const staleState = dbGet("SELECT * FROM workItemStates WHERE userId=? AND itemKey=?", chenId, `issue:${i2}`);
const conflict = await chen.req('PATCH', `/api/work-items/${encodeURIComponent(`issue:${i2}`)}/state`, { quadrant: 'q2_schedule', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' });
const okM03 = conflict.status === 409 && code(conflict) === 'WORK_ITEM_STATE_CONFLICT';
rec('P4-M03', '手动', '个人状态并发冲突', ['expectedUpdatedAt 置旧值'], '409 WORK_ITEM_STATE_CONFLICT', say(conflict), okM03 ? 'PASS' : 'FAIL');

const restoreQ = await chen.req('POST', `/api/work-items/${encodeURIComponent(`issue:${i2}`)}/restore`, { clear: 'quadrant' });
const listAuto = await chen.req('GET', '/api/work-items?state=active&size=200');
const i2Auto = (listAuto.json?.items || []).find((x) => x.key === `issue:${i2}`);
const okM04 = restoreQ.status === 200 && i2Auto?.quadrantSource === 'auto';
rec('P4-M04', '手动', '恢复自动象限', ['restore clear=quadrant'], 'quadrantSource=auto', `restore=${say(restoreQ)}; src=${i2Auto?.quadrantSource}; q=${i2Auto?.quadrant}`, okM04 ? 'PASS' : 'FAIL');

/* ---------------- 稍后 ---------------- */
const totalBeforeSnooze = (await chen.req('GET', '/api/work-items/counts')).json?.counts?.total;
const sn1 = await chen.req('POST', `/api/work-items/${encodeURIComponent(`task:${t1}`)}/snooze`, { preset: 'tomorrow', note: 'P4T 稍后' });
const countsAfterSnooze = (await chen.req('GET', '/api/work-items/counts')).json?.counts;
const snoozedList = await chen.req('GET', '/api/work-items?state=snoozed&size=50');
const activeAfterSnooze = await chen.req('GET', '/api/work-items?state=active&size=200');
const t1StillActive = (activeAfterSnooze.json?.items || []).some((x) => x.key === `task:${t1}`);
const okZ01 = sn1.status === 200 && sn1.json?.state?.snoozedUntil && !t1StillActive
  && countsAfterSnooze.total <= totalBeforeSnooze && countsAfterSnooze.snoozed >= 1
  && (snoozedList.json?.items || []).some((x) => x.key === `task:${t1}`);
rec('P4-Z01', '稍后', '稍后移出象限与计数', ['snooze tomorrow', 'counts', 'state=snoozed'], 'active 消失；snoozed+1；列表可见', `sn=${say(sn1)}; total=${totalBeforeSnooze}→${countsAfterSnooze.total}; active=${t1StillActive}; snoozed=${countsAfterSnooze.snoozed}; until=${sn1.json?.state?.snoozedUntil}`, okZ01 ? 'PASS' : 'FAIL');

const future = new Date(Date.now() + 31 * 86400000).toISOString();
const snLimit = await chen.req('POST', `/api/work-items/${encodeURIComponent(`issue:${i1}`)}/snooze`, { preset: 'custom', until: future });
const okZ02 = snLimit.status === 409 && code(snLimit) === 'WORK_ITEM_SNOOZE_LIMIT';
rec('P4-Z02', '稍后', '稍后超过 30 天被拒', ['custom +31 天'], '409 WORK_ITEM_SNOOZE_LIMIT', say(snLimit), okZ02 ? 'PASS' : 'FAIL');

const sn2 = await chen.req('POST', `/api/work-items/${encodeURIComponent(`task:${t1}`)}/snooze`, { preset: 'today' });
const hSnooze = await chen.req('GET', '/api/work-items/history?state=snoozed');
const rowT1 = dbGet("SELECT snoozeCount,state,snoozedUntil FROM workItemStates WHERE userId=? AND itemKey=?", chenId, `task:${t1}`);
const okZ03 = sn2.status === 200 && rowT1.snoozeCount >= 2 && rowT1.state === 'snoozed';
rec('P4-Z03', '稍后', '重复稍后覆盖并计数', ['同一 key 二次 snooze'], 'snoozeCount=2；state=snoozed', `count=${rowT1.snoozeCount}; until=${rowT1.snoozedUntil}`, okZ03 ? 'PASS' : 'FAIL');

const rs1 = await chen.req('POST', `/api/work-items/${encodeURIComponent(`task:${t1}`)}/restore`, { clear: 'snooze' });
const activeAfterRestore = await chen.req('GET', '/api/work-items?state=active&size=200');
const okZ04 = rs1.status === 200 && (activeAfterRestore.json?.items || []).some((x) => x.key === `task:${t1}`);
rec('P4-Z04', '稍后', '恢复稍后回到象限', ['restore clear=snooze'], '200；active 列表重现', `restore=${say(rs1)}; active=${(activeAfterRestore.json?.items || []).some((x) => x.key === `task:${t1}`)}`, okZ04 ? 'PASS' : 'FAIL');

/* ---------------- 完成语义 ---------------- */
const dNoEv = await chen.req('POST', `/api/work-items/${encodeURIComponent(`task:${t2}`)}/done`, {});
const okD01 = dNoEv.status === 400 && code(dNoEv) === 'WORK_ITEM_EVIDENCE_REQUIRED';
rec('P4-D01', '完成', '任务完成必须提供证据', ['task done 无 evidence'], '400 WORK_ITEM_EVIDENCE_REQUIRED', say(dNoEv), okD01 ? 'PASS' : 'FAIL');

const dTask = await chen.req('POST', `/api/work-items/${encodeURIComponent(`task:${t2}`)}/done`, { evidence: [{ type: 'link', url: '/files/p4t-evidence.txt' }] });
const accRow = dbGet("SELECT id,result FROM taskAcceptances WHERE taskId=? ORDER BY id DESC LIMIT 1", t2);
const doneList = await chen.req('GET', '/api/work-items?state=done&size=50');
const okD02 = dTask.status === 200 && accRow?.result === 'pending' && (doneList.json?.items || []).some((x) => x.key === `task:${t2}`);
rec('P4-D02', '完成', '任务完成走验收申请', ['task done + evidence'], '200；新增 pending 验收；state=done', `done=${say(dTask)}; acc=${accRow?.id}/${accRow?.result}; history=${(doneList.json?.items || []).some((x) => x.key === `task:${t2}`)}`, okD02 ? 'PASS' : 'FAIL');

const dWeek = await chen.req('POST', `/api/work-items/${encodeURIComponent(`weekly:${w1}`)}/done`, {});
const w1Row = dbGet('SELECT status FROM weeklyReports WHERE id=?', w1);
const okD03 = dWeek.status === 200 && w1Row?.status === 'confirmed';
rec('P4-D03', '完成', '周报完成即本人确认', ['weekly done'], '200；周报 confirmed', `done=${say(dWeek)}; status=${w1Row?.status}`, okD03 ? 'PASS' : 'FAIL');

const dWeekObj = await chen.req('POST', `/api/work-items/${encodeURIComponent(`weekly:${w2}`)}/done`, {});
const okD04 = dWeekObj.status === 409 && ['WEEKLY_OBJECTION_OPEN', 'WEEKLY_STATUS_CONFLICT'].includes(code(dWeekObj));
rec('P4-D04', '完成', '有未解决异议的周报不可完成', ['weekly with open objection done'], '409 异议/状态拦截', say(dWeekObj), okD04 ? 'PASS' : 'FAIL');

const dAlert = await chen.req('POST', `/api/work-items/${encodeURIComponent(`alert:${aProject}`)}/done`, { note: 'P4T 已处理' });
const alertRow = dbGet('SELECT status,handledBy FROM alerts WHERE id=?', aProject);
const okD05 = dAlert.status === 200 && alertRow?.status === 'handled';
rec('P4-D05', '完成', '预警完成即标记已处理', ['alert done'], '200；alerts.status=handled', `done=${say(dAlert)}; status=${alertRow?.status}; by=${alertRow?.handledBy}`, okD05 ? 'PASS' : 'FAIL');

const unSup = [];
for (const k of [`issue:${i1}`, `approval:${appr}`, `acceptance:${accItemKey.split(':')[1]}`, `milestone:${m1}`]) {
  const r = await chen.req('POST', `/api/work-items/${encodeURIComponent(k)}/done`, {});
  unSup.push(`${k.split(':')[0]}=${r.status}/${code(r)}`);
}
const deptItem = (luoWb.json?.items || []).find((x) => x.source === 'dept_checkin');
const rDept = deptItem ? await luo.req('POST', `/api/work-items/${encodeURIComponent(deptItem.key)}/done`, {}) : { status: 0 };
const rDaily = await chen.req('POST', `/api/work-items/${encodeURIComponent(`daily:${today}`)}/done`, {});
const okD06 = unSup.every((x) => x.endsWith('400/WORK_ITEM_ACTION_UNSUPPORTED')) && rDept.status === 400 && rDaily.status === 400;
rec('P4-D06', '完成', '不支持来源完成返回 400', ['issue/approval/acceptance/milestone/dept_checkin/daily done'], '均为 400 WORK_ITEM_ACTION_UNSUPPORTED', `${unSup.join('; ')}; dept=${rDept.status}/${code(rDept)}; daily=${rDaily.status}/${code(rDaily)}`, okD06 ? 'PASS' : 'FAIL');

/* ---------------- 批量 ---------------- */
const many = Array.from({ length: 51 }, (_, i) => `task:${900000 + i}`);
const b51 = await chen.req('POST', '/api/work-items/batch', { action: 'move', keys: many, payload: { quadrant: 'q1_do' } });
const okB01 = b51.status === 400 && code(b51) === 'WORK_ITEM_BATCH_TOO_LARGE';
rec('P4-B01', '批量', '批量超过 50 条被拒', ['51 keys'], '400 WORK_ITEM_BATCH_TOO_LARGE', say(b51), okB01 ? 'PASS' : 'FAIL');

const bMix = await chen.req('POST', '/api/work-items/batch', { action: 'move', keys: [`issue:${i2}`, 'issue:999999'], payload: { quadrant: 'q3_quick' } });
const okB02 = bMix.status === 200 && (bMix.json?.succeeded || []).includes(`issue:${i2}`) && (bMix.json?.failed || []).some((x) => x.key === 'issue:999999');
rec('P4-B02', '批量', '批量逐条结果与部分失败', ['move i2 + 不存在 key'], '200；成功 1、失败 1', `status=${bMix.status}; ok=${JSON.stringify(bMix.json?.succeeded)}; fail=${JSON.stringify(bMix.json?.failed)}`, okB02 ? 'PASS' : 'FAIL');

const bDone = await chen.req('POST', '/api/work-items/batch', { action: 'done', keys: [`approval:${appr}`, `task:${tAlert}`], payload: { evidence: [{ type: 'link', url: '/files/p4t-batch.txt' }] } });
const okB03 = bDone.status === 200 && (bDone.json?.succeeded || []).includes(`task:${tAlert}`) && (bDone.json?.failed || []).some((x) => x.key === `approval:${appr}` && x.code === 'WORK_ITEM_ACTION_UNSUPPORTED');
rec('P4-B03', '批量', '批量完成仅支持 task/weekly/alert', ['approval + task(带证据)'], '200；task 成功、approval 失败 UNSUPPORTED', `ok=${JSON.stringify(bDone.json?.succeeded)}; fail=${JSON.stringify(bDone.json?.failed)}`, okB03 ? 'PASS' : 'FAIL');

/* ---------------- 历史与权限 ---------------- */
const hSelf = await chen.req('GET', '/api/work-items/history?state=done');
const hOther = await shen.req('GET', `/api/work-items/history?state=done&userId=${chenId}`);
const hAdmin = await admin.req('GET', `/api/work-items/history?state=done&userId=${chenId}`);
const okH01 = hSelf.status === 200 && (hSelf.json?.items || []).some((x) => x.key === `task:${t2}`)
  && hOther.status === 403 && hAdmin.status === 200;
rec('P4-H01', '历史', '本人历史可查、他人历史需管理员', ['self history', '沈悦查陈晨 403', 'admin 查 200'], '本人 200 含已完成；他人 403；管理员 200', `self=${hSelf.status}/${hSelf.json?.total}; other=${say(hOther)}; admin=${hAdmin.status}/${hAdmin.json?.total}`, okH01 ? 'PASS' : 'FAIL');

const okH02 = hSnooze.status === 200 && (hSnooze.json?.items || []).some((x) => x.key === `task:${t1}`);
rec('P4-H02', '历史', '稍后历史可查', ['state=snoozed'], '200 含 task:t1 快照', `status=${hSnooze.status}; total=${hSnooze.json?.total}; keys=${(hSnooze.json?.items || []).map((x) => x.key).join(',')}`, okH02 ? 'PASS' : 'FAIL');

const mgrOff = await luo.req('GET', '/api/workbench?scope=department');
const okP01 = mgrOff.status === 403 && code(mgrOff) === 'WORKBENCH_SCOPE_FORBIDDEN';
rec('P4-P01', '权限', '管理者视图默认关闭', ['罗川 scope=department'], '403 WORKBENCH_SCOPE_FORBIDDEN', say(mgrOff), okP01 ? 'PASS' : 'FAIL');

/* ---------------- 废弃与通知 ---------------- */
const ov = await chen.req('GET', '/api/overview');
const okX01 = ov.status === 200 && ov.headers.get('deprecation') === 'true' && String(ov.headers.get('link') || '').includes('/api/workbench');
rec('P4-X01', '兼容', 'overview 废弃头', ['GET /api/overview'], 'Deprecation: true；Link=/api/workbench', `status=${ov.status}; dep=${ov.headers.get('deprecation')}; link=${ov.headers.get('link')}`, okX01 ? 'PASS' : 'FAIL');

const nt = await chen.req('GET', '/api/notifications?summary=1&limit=20');
const okX02 = nt.status === 200 && typeof nt.json?.summary?.unread === 'number' && (nt.json?.notifications || []).length <= 5;
rec('P4-X02', '兼容', '通知摘要与未读独立计数', ['GET notifications?summary=1&limit=20'], 'summary.unread 数值；最近 ≤5 条', `status=${nt.status}; unread=${nt.json?.summary?.unread}; latest=${(nt.json?.notifications || []).length}; total=${nt.json?.total}`, okX02 ? 'PASS' : 'FAIL');

/* ---------------- 审计 ---------------- */
const audits = dbAll("SELECT action, COUNT(*) c FROM systemAuditLogs WHERE entityType='work_item' GROUP BY action");
const auditMap = Object.fromEntries(audits.map((x) => [x.action, x.c]));
const acts = dbAll("SELECT COUNT(*) c FROM activityEvents WHERE type LIKE 'work_item%'")[0].c;
const needAudits = ['work_item_snooze', 'work_item_done', 'work_item_restore', 'work_item_move', 'work_item_batch'];
const missingAudit = needAudits.filter((a) => !auditMap[a]);
const okA01 = missingAudit.length === 0 && acts === 0;
rec('P4-A01', '审计', '个人状态审计且不进项目动态', ['systemAuditLogs entityType=work_item', 'activityEvents work_item*'], '5 类审计齐全；活动 0 条', `audit=${JSON.stringify(auditMap)}; missing=${missingAudit.join(',') || '无'}; activity=${acts}`, okA01 ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p4-api.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => ((a[x.status] = (a[x.status] || 0) + 1), a), {});
console.log('完成', results.length, JSON.stringify(c));
