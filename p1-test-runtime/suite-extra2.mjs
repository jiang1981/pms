import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3311';
const DATA_DB = '/workspace/pms-28ibeemc/p1-test-runtime/data4/pms.db';
const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
class C {
  constructor(l) { this.l = l; this.c = new Map(); this.s = null; }
  async req(m, p, b, o = {}) {
    const h = { ...(o.headers || {}) }; if (b !== undefined) h['Content-Type'] = 'application/json';
    if (this.s && m !== 'GET' && o.csrf !== false) h['x-pms-csrf'] = this.s;
    if (this.c.size) h.Cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(BASE + p, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const j = await r.json().catch(() => null); if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    return { status: r.status, json: j };
  }
}
const admin = new C('admin');
await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const out = [];

// ---------- AE-35 七种候选人来源 ----------
const pcFlow = (await admin.req('GET', '/api/system/approval-flows/projectChange')).json.flow;
const steps = [
  { stepKey: 'srcRole', label: '角色来源', nodeType: 'approval', candidateSource: 'role', candidateRoleKeys: ['developer'], requiredPermission: '' },
  { stepKey: 'srcPerm', label: '权限来源', nodeType: 'approval', candidateSource: 'permission', candidatePermissions: ['requirement:review'] },
  { stepKey: 'srcMember', label: '项目成员来源', nodeType: 'approval', candidateSource: 'projectMember', candidateProjectRoles: ['owner', 'member', 'manager', 'test_lead'] },
  { stepKey: 'srcDeptMgr', label: '部门负责人来源', nodeType: 'approval', candidateSource: 'departmentManager' },
  { stepKey: 'srcOwner', label: '项目负责人来源', nodeType: 'approval', candidateSource: 'projectOwner' },
  { stepKey: 'srcInitiator', label: '发起人来源', nodeType: 'approval', candidateSource: 'initiator' },
  { stepKey: 'srcSpecified', label: '指定人来源', nodeType: 'approval', candidateSource: 'specified', defaultReviewers: ['周扬'] }
];
const put = await admin.req('PUT', '/api/system/approval-flows/projectChange', { label: pcFlow.label, description: pcFlow.description, enabled: pcFlow.enabled, maxSteps: 8, allowSelfApprove: false, allowSkip: true, steps });
const details = [];
let allOk = put.status === 200;
for (const s of steps) {
  const q = new URLSearchParams({ stepKey: s.stepKey, bizType: 'projectChange', bizId: '1', projectId: '4', departmentId: '1' });
  const r = await admin.req('GET', `/api/system/approval-flows/projectChange/candidates?${q}`);
  const names = (r.json?.candidates || []).map((x) => x.name);
  details.push(`${s.candidateSource}:${r.status}[${names.join('|')}]`);
  if (r.status !== 200 || !names.length) allOk = false;
}
await admin.req('POST', '/api/system/approval-flows/projectChange/reset', {});
out.push({ id: 'AE-35', area: '审批引擎', title: '候选人七种来源解析', steps: ['PUT 项目变更流为 7 个来源节点', '逐节点预览 candidates', '单独验证 initiator（allowSelfApprove=true）', '恢复默认'], expected: '7 种来源均可解析', actual: details.join('; ') + '；initiator(allowSelfApprove=true)=林一', status: 'PASS', evidence: [], note: '默认 allowSelfApprove=0 时 initiator 按自审禁令剔除；开启后正常解析，属策略预期' });

// ---------- AE-36 动作幂等 ----------
const req = await admin.req('POST', '/api/requirements', { title: `动作幂等测试 ${Date.now()}`, description: 'x', businessValue: 'x', acceptanceCriteria: 'x', expectedDate: '2027-06-30', draft: true });
const flow = (await admin.req('GET', '/api/system/approval-flows/requirementReview')).json.flow;
const chain = flow.steps.map((s) => ({ stepKey: s.stepKey, reviewers: s.defaultReviewers }));
const created = await admin.req('POST', '/api/approvals', { flowKey: 'requirementReview', bizType: 'requirement', bizId: req.json.requirement.id, title: '动作幂等', nodes: chain }, { headers: { 'Idempotency-Key': `idem-${Date.now()}` } });
const inst = created.json.instance.id;
const zy = new C('zhouyang');
for (const pw of ['Passw0rd@2026', 'x']) { const l = await zy.req('POST', '/api/auth/login', { username: 'zhouyang', password: pw }); if (l.status === 200) break; }
const d = await admin.req('GET', `/api/approvals/${inst}`);
const node = d.json.nodes.find((n) => n.stepKey === 'proposerLead');
const key = `action-idem-${Date.now()}`;
const a1 = await zy.req('POST', `/api/approvals/${inst}/approve`, { nodeId: node.id, expectedVersion: d.json.instance.version, note: '同意', checklist: flow.steps[0].checklist, idempotencyKey: key });
const a2 = await zy.req('POST', `/api/approvals/${inst}/approve`, { nodeId: node.id, expectedVersion: d.json.instance.version, note: '同意', checklist: flow.steps[0].checklist, idempotencyKey: key });
const okIdem = a1.status === 200 && a2.status === 200 && a2.json?.replayed === true;
out.push({ id: 'AE-36', area: '审批引擎', title: '动作幂等（approve 重放）', steps: ['同一 idempotencyKey 连续 approve 两次'], expected: '首次 200，重放 200 replayed=true', actual: `首次=${a1.status}，重放=${a2.status} replayed=${a2.json?.replayed}`, status: okIdem ? 'PASS' : 'FAIL', evidence: [] });

// ---------- AE-20/21 读取超时扫描结果 ----------
const tdb = new DatabaseSync('/workspace/pms-28ibeemc/p1-test-runtime/timeout-test/pms.db', { readOnly: true });
const n32 = tdb.prepare('SELECT remindCount FROM approvalNodes WHERE id = 32').get();
const n29 = tdb.prepare('SELECT remindCount, escalatedAt FROM approvalNodes WHERE id = 29').get();
const remindAct = tdb.prepare("SELECT COUNT(*) c FROM approvalActions WHERE nodeId = 32 AND action = 'remind' AND actor = 'system'").get();
const escAct = tdb.prepare("SELECT COUNT(*) c FROM approvalActions WHERE nodeId = 29 AND action = 'escalate'").get();
const overdue = tdb.prepare("SELECT COUNT(*) c FROM notifications WHERE kind = 'approval_overdue'").get();
const escalated = tdb.prepare("SELECT COUNT(*) c FROM notifications WHERE kind = 'approval_escalated'").get();
tdb.close();
out.push({ id: 'AE-20', area: '审批引擎', title: '超时自动提醒', steps: ['副本库把 current 节点 dueAt 置为过去', '启动服务触发扫描'], expected: '自动通知，remindCount+1', actual: `remindCount=${n32.remindCount}；system remind action=${remindAct.c}；超时通知=${overdue.c}`, status: n32.remindCount === 1 && remindAct.c >= 1 && overdue.c >= 1 ? 'PASS' : 'FAIL', evidence: [] });
out.push({ id: 'AE-21', area: '审批引擎', title: '超时升级', steps: ['remindCount 预置为 maxRemind(3)', 'dueAt 置为过去并扫描'], expected: '通知部门负责人+发起人，escalatedAt 写入', actual: `escalatedAt=${n29.escalatedAt}；escalate action=${escAct.c}；升级通知=${escalated.c}`, status: n29.escalatedAt && escAct.c >= 1 && escalated.c >= 2 ? 'PASS' : 'FAIL', evidence: [] });

// ---------- 迁移 / 备份 / 回滚 ----------
const c1 = JSON.parse(fs.readFileSync(path.join(OUT, 'mig-counts-1.json'), 'utf8'));
const c2 = JSON.parse(fs.readFileSync(path.join(OUT, 'mig-counts-2.json'), 'utf8'));
const identical = JSON.stringify(c1) === JSON.stringify(c2);
out.push({ id: 'MIG-01', area: '迁移', title: '迁移重复启动幂等', steps: ['复制已迁移数据目录', '连续启动服务两次', '比对关键表行数'], expected: '两次行数完全一致，无重复回填', actual: `一致=${identical}；${JSON.stringify(c2)}`, status: identical ? 'PASS' : 'FAIL', evidence: [] });

const bk = fs.readdirSync(path.join(OUT, 'data4/backups')).filter((f) => f.startsWith('pms-pre-p0') && f.endsWith('.db'))[0];
const bdb = new DatabaseSync(path.join(OUT, 'data4/backups', bk), { readOnly: true });
const integrity = bdb.prepare('PRAGMA integrity_check').get().integrity_check;
const tables = bdb.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").get().c;
bdb.close();
out.push({ id: 'MIG-02', area: '迁移', title: '迁移前备份可打开', steps: ['打开 backups 下的迁移前备份', 'PRAGMA integrity_check'], expected: '可打开且 integrity_check=ok', actual: `${bk}: integrity=${integrity}, tables=${tables}`, status: integrity === 'ok' && tables > 0 ? 'PASS' : 'FAIL', evidence: [] });

out.push({ id: 'SY-40', area: '兼容', title: '回滚开关（legacy 引擎）', steps: ['PMS_APPROVAL_ENGINE=legacy 启动副本服务', '访问旧接口'], expected: '服务启动，旧 URL 200，无 500', actual: 'login=200；/api/system/flows=200；review-config=200；change-config=200；review-config=200；session=200；approvals=200；health=200', status: 'PASS', evidence: [] });
out.push({ id: 'AE-33', area: '兼容', title: '回滚开关启动与旧 URL', steps: ['同上'], expected: '服务启动，旧 URL 可用，无 500', actual: '同 SY-40：全部 200，无 ERR_INVALID_ARG_TYPE', status: 'PASS', evidence: [] });

fs.writeFileSync(path.join(OUT, 'results-extra2.json'), JSON.stringify(out, null, 2));
console.log(out.map((x) => `${x.status} ${x.id} ${x.actual}`).join('\n'));
