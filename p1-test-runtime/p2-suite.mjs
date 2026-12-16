import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3311';
const DATA = process.env.PMS_TEST_DATA || '/workspace/pms-28ibeemc/p1-test-runtime/data8';
const DB = `${DATA}/pms.db`;
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}`);
};
class C {
  constructor() { this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {}; if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = text; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, headers: r.headers, text };
  }
}
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;
const dbGet = (q, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(q).get(...a); } finally { d.close(); } };
const dbRun = (q, ...a) => { const d = new DatabaseSync(DB); try { return d.prepare(q).run(...a); } finally { d.close(); } };

const admin = new C(); await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const luo = new C(); await luo.req('POST', '/api/auth/login', { username: 'luochuan', password: 'Passw0rd@2026' });
const chen = new C(); await chen.req('POST', '/api/auth/login', { username: 'chenchen', password: 'Passw0rd@2026' });
const gu = new C(); await gu.req('POST', '/api/auth/login', { username: 'guxing', password: 'Passw0rd@2026' });

/* SM-01 状态机动作 */
let r = await admin.req('GET', '/api/projects/3/transitions');
const acts3 = (r.json?.actions || []).map((x) => x.action);
let r2 = await admin.req('GET', '/api/projects/2/transitions');
const acts2 = (r2.json?.actions || []).map((x) => x.action);
const need1 = ['pause', 'complete', 'abort', 'change_period', 'change_structure'];
const ok1 = r.status === 200 && need1.every((a) => acts3.includes(a)) && acts2.includes('start');
rec('SM-01', '状态机', '8 个动作与状态可见性', ['GET 项目 3/2 transitions'], '进行中含 pause/complete/abort/change_*；规划中含 start', `项目3=${acts3.join(',')}; 项目2=${acts2.join(',')}`, ok1 ? 'PASS' : 'FAIL');

/* SM-02/03 pause/resume */
let t = await admin.req('GET', '/api/projects/3/transitions');
const v0 = t.json.version;
r = await admin.req('POST', '/api/projects/3/transition', { action: 'pause', expectedVersion: v0, reason: 'P2 回归暂停' });
const st1 = dbGet('SELECT status FROM projects WHERE id=3').status;
r2 = await admin.req('POST', '/api/projects/3/transition', { action: 'resume', expectedVersion: (await admin.req('GET', '/api/projects/3/transitions')).json.version });
const st2 = dbGet('SELECT status FROM projects WHERE id=3').status;
rec('SM-02', '状态机', '暂停/恢复（direct）', ['pause', 'resume'], '200，状态 on_hold → in_progress', `pause=${say(r)}=${st1}; resume=${say(r2)}=${st2}`, r.status === 200 && st1 === 'on_hold' && r2.status === 200 && st2 === 'in_progress' ? 'PASS' : 'FAIL');

/* SM-04 并发只成功一次 */
t = await admin.req('GET', '/api/projects/3/transitions');
const v4 = t.json.version;
const [p1, p2] = await Promise.all([
  admin.req('POST', '/api/projects/3/transition', { action: 'pause', expectedVersion: v4, reason: '并发暂停 A' }),
  admin.req('POST', '/api/projects/3/transition', { action: 'pause', expectedVersion: v4, reason: '并发暂停 B' })
]);
const codes4 = [p1.status, p2.status].sort().join(',');
const ok4 = codes4 === '200,409';
rec('SM-04', '状态机', '并发状态迁移只成功一次', ['同一 expectedVersion 并发 pause 两次'], '一个 200，一个 409 PROJECT_VERSION_CONFLICT/STATE_CONFLICT', `${say(p1)} / ${say(p2)}`, ok4 ? 'PASS' : 'FAIL');
await admin.req('POST', '/api/projects/3/transition', { action: 'resume', expectedVersion: (await admin.req('GET', '/api/projects/3/transitions')).json.version });

/* SM-05 close-check */
r = await admin.req('POST', '/api/projects/4/close-check', {});
const cc = r.json || {};
const ok5 = r.status === 200 && cc.ok === false && Array.isArray(cc.errors) && cc.errors.some((e) => e.code === 'TASK_UNFINISHED') && cc.taskStats && cc.checkedAt && cc.project;
rec('SM-05', '状态机', 'close-check 阻断项', ['POST 项目4 close-check'], '200，ok=false，返回 TASK_UNFINISHED/taskStats/checkedAt', `${say(r)}；errors=${(cc.errors || []).map((e) => e.code).join(',')}`, ok5 ? 'PASS' : 'FAIL');

/* SM-06 complete 被阻断 */
t = await admin.req('GET', '/api/projects/4/transitions');
const completeAct = (t.json.actions || []).find((a) => a.action === 'complete');
r = await admin.req('POST', '/api/projects/4/transition', { action: 'complete', expectedVersion: t.json.version });
rec('SM-06', '状态机', '有未完成任务时结项被阻断', ['项目4 complete'], '409（close-check 阻断/需审批）', `${say(r)}；action enabled=${completeAct?.enabled}`, r.status === 409 ? 'PASS' : 'FAIL');

/* SM-07 非法动作 */
r = await admin.req('POST', '/api/projects/3/transition', { action: 'teleport' });
rec('SM-07', '状态机', '非法 action', ['action=teleport'], '400 PROJECT_ACTION_INVALID', say(r), r.status === 400 && code(r) === 'PROJECT_ACTION_INVALID' ? 'PASS' : 'FAIL');

/* SM-08 旧状态入口 */
r = await admin.req('POST', '/api/projects/3/status', { status: 'on_hold' });
rec('SM-08', '状态机', '旧状态入口退场', ['POST /api/projects/3/status'], '410 PROJECT_STATUS_GONE', say(r), r.status === 410 && code(r) === 'PROJECT_STATUS_GONE' ? 'PASS' : 'FAIL');

/* SM-09 projectClose 审批（abort） */
const pcFlow = (await admin.req('GET', '/api/system/approval-flows/projectClose')).json.flow;
const pcChecklist = Object.fromEntries(pcFlow.steps.map((x) => [x.stepKey, x.checklist || []]));
t = await admin.req('GET', '/api/projects/3/transitions');
r = await admin.req('POST', '/api/projects/3/transition', { action: 'abort', expectedVersion: t.json.version, reason: 'P2 回归中止审批' });
let inst9 = r.json?.approval?.id || r.json?.approval?.instanceId || r.json?.instance?.id || r.json?.approvalId || null;
const steps9 = []; let instStatus = null; let projectStatus = null;
if (inst9) {
  instStatus = 'running';
  for (let i = 0; i < 5 && instStatus === 'running'; i += 1) {
    const d9 = await admin.req('GET', `/api/approvals/${inst9}`);
    const pending = (d9.json?.nodes || []).find((n) => n.status === 'pending');
    if (!pending) { instStatus = d9.json?.instance?.status; break; }
    const reviewer = pending.reviewers?.[0];
    const uname = reviewer === '林一' ? 'admin' : ({ 陈晨: 'chenchen', 周扬: 'zhouyang', 顾行: 'guxing', 罗川: 'luochuan', 邵宁: 'shaoning', 沈悦: 'shenyue', 谭静: 'tanjing' }[reviewer] || reviewer);
    const pw = uname === 'admin' ? 'Admin@12345' : 'Passw0rd@2026';
    const cli = new C();
    const lg = await cli.req('POST', '/api/auth/login', { username: uname, password: pw });
    if (lg.status !== 200) { steps9.push(`${reviewer}:login${lg.status}`); break; }
    if (lg.json.user?.mustChangePassword) await cli.req('POST', '/api/auth/change-password', { currentPassword: pw, newPassword: 'Passw0rd@2026' });
    const ap = await cli.req('POST', `/api/approvals/${inst9}/approve`, { nodeId: pending.id, expectedVersion: d9.json.instance.version, note: '中止审批通过', checklist: pcChecklist[pending.stepKey] || [], idempotencyKey: `p2abort-${pending.stepKey}-${Date.now()}` });
    steps9.push(`${pending.stepKey}:${reviewer}:${ap.status}${code(ap) ? '/' + code(ap) : ''}`);
    instStatus = (await admin.req('GET', `/api/approvals/${inst9}`)).json?.instance?.status;
  }
  projectStatus = dbGet('SELECT status FROM projects WHERE id=3').status;
}
const ok9 = Boolean(inst9) && instStatus === 'approved' && projectStatus === 'aborted';
rec('SM-09', '状态机', 'projectClose 审批（abort）', ['项目3 abort', '按节点清单完成 projectClose 审批'], '创建 projectClose 实例；通过后项目 aborted', `transition=${say(r)} inst=${inst9} 审批=${steps9.join(' > ')} 实例=${instStatus} 项目=${projectStatus}`, ok9 ? 'PASS' : 'FAIL');

/* MS-01/02 里程碑派生与权重 */
r = await admin.req('POST', '/api/projects/4/milestones/derive', {});
const created1 = r.json?.created;
r2 = await admin.req('POST', '/api/projects/4/milestones/derive', {});
const list = await admin.req('GET', '/api/projects/4/milestones');
const items = list.json?.items || [];
const wsum = items.reduce((s, x) => s + Number(x.weight || 0), 0);
const ok2 = r.status === 200 && created1 > 0 && r2.status === 200 && r2.json?.created === 0 && items.length === created1 && items.every((x) => Number(x.weight) > 0);
rec('MS-01', '里程碑', '按任务派生且幂等', ['derive 两次'], '首次创建>0，二次创建=0，权重为正且幂等', `首次=${created1}; 二次=${r2.json?.created}; 条数=${items.length}; 权重合计=${wsum}（BAC 小时，不要求 100）`, ok2 ? 'PASS' : 'FAIL');

/* MS-03 加权进度与叶子关联 */
const withLeaf = items.filter((m) => (m.leafTasks || []).length > 0);
const calcWeighted = items.reduce((s2, x) => s2 + Number(x.weight) * Number(x.progress), 0) / (items.reduce((s2, x) => s2 + Number(x.weight), 0) || 1);
const boardNow = await admin.req('GET', '/api/board/departments/1');
const weightedOk = list.status === 200 && withLeaf.length > 0 && items.every((m) => typeof m.progress === 'number') && list.json?.summary && Math.abs(Number(boardNow.json?.metrics?.progress?.weighted || 0) - Number(calcWeighted.toFixed(2))) < 0.02;
rec('MS-02', '里程碑', '加权进度/叶子任务/汇总', ['GET milestones'], '每项含 progress/leafCount，summary 存在', `items=${items.length}; leaf=${withLeaf.length}; summary=${JSON.stringify(list.json?.summary)}`, weightedOk ? 'PASS' : 'FAIL');

/* MS-04 checkpoint */
const ms = items[0];
r = await admin.req('POST', `/api/projects/4/milestones/${ms.id}/checkpoints`, { result: 'on_track', confidence: 'high', note: 'P2 点检' });
r2 = await admin.req('POST', `/api/projects/4/milestones/${ms.id}/checkpoints`, { result: 'on_track', confidence: 'high', note: '重复' });
const r3 = await admin.req('POST', `/api/projects/4/milestones/${ms.id}/checkpoints`, { result: 'achieved', confidence: 'high', note: '未验收达成' });
const okMs4 = r.status === 201 && r2.status === 409 && code(r2) === 'CHECKPOINT_DUPLICATE' && r3.status === 409 && code(r3) === 'MILESTONE_NOT_READY';
rec('MS-03', '里程碑', '点检写入/重复/达成前置', ['checkpoint on_track', '同日重复', 'achieved 未验收'], '201；重复 409 CHECKPOINT_DUPLICATE；达成 409 MILESTONE_NOT_READY', `${say(r)} / ${say(r2)} / ${say(r3)}`, okMs4 ? 'PASS' : 'FAIL');

/* WK-01/02/03 周状态 */
r = await admin.req('POST', '/api/projects/4/status-updates', { state: 'on_track', summary: 'P2 回归：本周按计划推进，重点验证周状态窗口。' });
const latest = await admin.req('GET', '/api/projects/4/status-updates');
r2 = await admin.req('POST', '/api/projects/4/status-updates', { periodStart: '2027-06-07', state: 'on_track', summary: '未来周期写入应当被拒绝，不能落库。' });
const s3 = await admin.req('POST', '/api/projects/4/status-updates', { state: 'on_track', summary: '太短' });
const okW = r.status === 200 && latest.json?.item?.summary?.includes('P2 回归') && r2.status === 409 && code(r2) === 'STATUS_UPDATE_PERIOD_CLOSED' && s3.status === 400 && code(s3) === 'STATUS_UPDATE_REQUIRED';
rec('WK-01', '周状态', '周状态写入/未来周期/长度校验', ['写入本周', 'GET latest', '未来周期', '过短摘要'], '200；未来 409 PERIOD_CLOSED；过短 400 REQUIRED', `${say(r)} / latest=${latest.json?.item?.state} / ${say(r2)} / ${say(s3)}`, okW ? 'PASS' : 'FAIL');

/* BD-01/02/03 看板 */
r = await admin.req('GET', '/api/board/departments/1');
const m = r.json?.metrics || {};
const needMetrics = ['projects', 'onTimeRate', 'risk', 'progress', 'milestones', 'checkins', 'issues', 'acceptance', 'statusUpdate', 'tasks', 'freshness'];
const okB = r.status === 200 && needMetrics.every((k) => k in m) && r.json?.scope?.includeSub === true && r.json?.period?.cycle === 'biweekly';
rec('BD-01', '部门看板', '11 项指标与双周期', ['GET board dept1'], 'metrics 含 11 键，scope/period 正确', `missing=${needMetrics.filter((k) => !(k in m)).join(',') || '无'}; period=${r.json?.period?.start}~${r.json?.period?.end}`, okB ? 'PASS' : 'FAIL');

const b0 = await admin.req('GET', '/api/board/departments/1?includeSub=0');
const b1 = await admin.req('GET', '/api/board/departments/1?includeSub=1');
rec('BD-02', '部门看板', 'departmentAndSub 范围', ['includeSub=0/1'], '两次均 200，scope.includeSub 与 departmentIds 一致', `0=${b0.json?.scope?.includeSub}/${b0.json?.scope?.departmentIds}; 1=${b1.json?.scope?.includeSub}/${b1.json?.scope?.departmentIds}`, b0.status === 200 && b1.status === 200 && b0.json.scope.includeSub === false && b1.json.scope.includeSub === true ? 'PASS' : 'FAIL');

const bLuo = await luo.req('GET', '/api/board/departments/1');
const bLuo2 = await luo.req('GET', '/api/board/departments/2');
rec('BD-03', '部门看板', '跨部门 403', ['罗川看 dept1', '罗川看 dept2'], 'dept1 200，dept2 403（BOARD_FORBIDDEN/DEPARTMENT_FORBIDDEN）', `${bLuo.status} / ${say(bLuo2)}`, bLuo.status === 200 && bLuo2.status === 403 ? 'PASS' : 'FAIL');

/* BD-04 下钻与列表 0 差异 */
const drill = await admin.req('GET', '/api/board/departments/1/projects/4');
const laneItem = (r.json?.lanes || []).flatMap((l) => l.items || []).find((x) => x.id === 4);
const diff = laneItem && drill.json?.project ? JSON.stringify(laneItem.progress) === JSON.stringify(drill.json.project.progress) : false;
rec('BD-04', '部门看板', '列表/下钻进度 0 差异', ['看板 lane 项目4', '下钻项目4'], 'progress 完全一致', `list=${JSON.stringify(laneItem?.progress)}; drill=${JSON.stringify(drill.json?.project?.progress)}`, diff ? 'PASS' : 'FAIL');

/* BD-05/06 导出与超限 */
let ex = await admin.req('GET', '/api/board/departments/1/export?type=projects');
const rawEx = await fetch(BASE + '/api/board/departments/1/export?type=projects', { headers: { cookie: [...admin.c].map(([k, v]) => `${k}=${v}`).join('; ') } });
const exBytes = Buffer.from(await rawEx.arrayBuffer());
const bom = exBytes[0] === 0xef && exBytes[1] === 0xbb && exBytes[2] === 0xbf;
rec('BD-05', '部门看板', 'CSV 导出', ['GET export type=projects'], '200 text/csv，带 BOM 与表头', `status=${ex.status}; bom=${bom}; header=${exBytes.slice(3, 40).toString('utf8').replace(/\n/g, '|')}`, ex.status === 200 && bom ? 'PASS' : 'FAIL');
dbRun("INSERT OR REPLACE INTO appConfig (key,value,updatedAt) VALUES ('boardExportMaxRows','1',?)", new Date().toISOString());
const ex2 = await admin.req('GET', '/api/board/departments/1/export?type=projects');
dbRun("INSERT OR REPLACE INTO appConfig (key,value,updatedAt) VALUES ('boardExportMaxRows','5000',?)", new Date().toISOString());
rec('BD-06', '部门看板', '导出超限拒绝', ['boardExportMaxRows=1 后导出项目'], '413 EXPORT_TOO_LARGE', say(ex2), ex2.status === 413 && code(ex2) === 'EXPORT_TOO_LARGE' ? 'PASS' : 'FAIL');

/* CK-01..04 双周点检 */
dbRun("UPDATE appConfig SET value='2026-11-01', updatedAt=? WHERE key='managementCheckinAnchorDate'", new Date().toISOString());
r = { status: 200 };
const per = await admin.req('GET', '/api/board/departments/1');
const dr = await luo.req('GET', '/api/board/departments/1/projects/4');
const snap = dr.json?.currentSnapshot;
const body = { projectId: 4, expectedVersion: snap?.snapshotRevision, expectedSnapshot: snap?.snapshotVersion, conclusion: 'on_track', risks: '回归风险', actions: '回归行动', nextSteps: '回归下一步', note: 'P2 点检回归' };
const ck1 = await luo.req('POST', '/api/management-checkins', body);
const ck2 = await luo.req('POST', '/api/management-checkins', body);
const ck3 = await luo.req('POST', '/api/management-checkins', { ...body, expectedVersion: 1, expectedSnapshot: 'stale' });
const ck4 = await chen.req('POST', '/api/management-checkins', body);
const okCk = ck1.status === 201 && ck1.json?.checkin?.revision === 1 && ck2.status === 201 && ck2.json?.checkin?.revision === 2 && ck3.status === 409 && code(ck3) === 'CHECKIN_SNAPSHOT_STALE' && ck4.status === 403;
rec('CK-01', '双周点检', '快照 revision/冲突/权限', ['罗川提交点检 2 次', '过期快照', '陈晨越权'], 'revision 1→2；过期 409 SNAPSHOT_STALE；非负责人 403', `cfg=${say(r)} period=${per.json?.period?.start}; ck1=${say(ck1)}/${ck1.json?.checkin?.revision}; ck2=${say(ck2)}/${ck2.json?.checkin?.revision}; stale=${say(ck3)}; chen=${say(ck4)}`, okCk ? 'PASS' : 'FAIL');

/* LK-01..04 链路 */
r = await admin.req('GET', '/api/entities/requirement/2/links?depth=1');
r2 = await admin.req('GET', '/api/entities/requirement/2/links?depth=3');
const link = await admin.req('POST', '/api/entities/project/4/links', { relation: 'projectRequirement', targetType: 'requirement', targetId: 2 });
const after = await admin.req('GET', '/api/entities/project/4/links?depth=1');
const del = await admin.req('DELETE', `/api/entities/project/4/links/${link.json?.linkId || link.json?.id || ''}`);
const tester = await gu.req('GET', '/api/entities/project/4/links?depth=1');
const okL = r.status === 200 && r.json?.root && r2.status === 400 && link.status === 201 && after.json?.total >= 1 && del.status === 204;
rec('LK-01', '链路', '实体链路查询/深度/写删', ['GET depth1', 'depth3', 'POST link', 'DELETE'], '200；depth3 400；创建 201；删除 204', `${say(r)} total=${r.json?.total}; depth3=${say(r2)}; post=${say(link)}; after=${after.json?.total}; del=${del.status}`, okL ? 'PASS' : 'FAIL');
rec('LK-02', '链路', '测试角色权限裁剪', ['guxing GET project4 links'], '200，permissions.canLink=false（只读）', `status=${tester.status}; perms=${JSON.stringify(tester.json?.permissions)}`, tester.status === 200 && tester.json?.permissions?.canLink === false ? 'PASS' : 'FAIL');

const p2d = dbGet("SELECT value FROM schemaMeta WHERE key = 'p2.trace.backfill'");
rec('LK-03', '链路', 'P2d 回填对账记录', ['查 schemaMeta p2.trace.backfill'], '存在回填报告（计数/时间）', p2d ? String(p2d.value).slice(0, 200) : '缺失', p2d ? 'PASS' : 'FAIL');

fs.writeFileSync(`${OUT}/results-p2.json`, JSON.stringify(results, null, 2));
const c = results.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
console.log(`\n完成 ${results.length}：${JSON.stringify(c)}`);
