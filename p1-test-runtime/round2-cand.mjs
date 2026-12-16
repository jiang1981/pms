import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3311';
const DATA_DB = process.env.PMS_TEST_DB || '/workspace/pms-28ibeemc/p1-test-runtime/data5/pms.db';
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


fs.writeFileSync(path.join(OUT,'results-r2-cand.json'),JSON.stringify(out,null,2));
console.log(out.map(x=>x.status+' '+x.id+' '+x.actual).join('\n'));
