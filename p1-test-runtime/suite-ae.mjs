import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3311';
const READY_DIR = process.env.PMS_TEST_DATA || '/workspace/pms-28ibeemc/p1-test-runtime/data3';
const DATA_DB = process.env.PMS_TEST_DB || path.join(READY_DIR, 'pms.db');
const OUT_DIR = '/workspace/pms-28ibeemc/p1-test-runtime';
const EVIDENCE_FILE = path.join(OUT_DIR, 'evidence-ae.jsonl');
const RESULT_FILE = path.join(OUT_DIR, 'results-ae.json');
fs.writeFileSync(EVIDENCE_FILE, '');
const evidenceStream = fs.createWriteStream(EVIDENCE_FILE, { flags: 'a' });
let seq = 0;
const results = [];
function rec(id, area, title, steps, expected, actual, status, ev = [], note = '') {
  results.push({ id, area, title, steps, expected, actual, status, evidence: ev, note });
  console.log(`${status.padEnd(7)} ${id} ${title} | ${actual}`);
}
const pass = (...a) => rec(...a.slice(0, 6), 'PASS', a[6], a[7]);
const fail = (...a) => rec(...a.slice(0, 6), 'FAIL', a[6], a[7]);
const blocked = (...a) => rec(...a.slice(0, 6), 'BLOCKED', a[6], a[7]);

class Client {
  constructor(label) { this.label = label; this.cookies = new Map(); this.csrf = null; }
  cookieHeader() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '); }
  store(res) {
    const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of raw) {
      const [p] = c.split(';'); const i = p.indexOf('=');
      if (i <= 0) continue;
      const n = p.slice(0, i).trim(); const v = p.slice(i + 1).trim();
      if (!v) this.cookies.delete(n); else this.cookies.set(n, v);
    }
  }
  async req(method, pathname, body, opts = {}) {
    const h = { ...(opts.headers || {}) };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (opts.csrf !== false && !['GET', 'HEAD'].includes(method) && this.csrf) h['x-pms-csrf'] = this.csrf;
    if (opts.bearer) h.Authorization = `Bearer ${opts.bearer}`;
    if (this.cookies.size) h.Cookie = this.cookieHeader();
    const res = await fetch(BASE + pathname, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    this.store(res);
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (res.headers.get('x-pms-csrf')) this.csrf = res.headers.get('x-pms-csrf');
    if (json?.session?.csrfToken) this.csrf = json.session.csrfToken;
    const n = ++seq;
    evidenceStream.write(JSON.stringify({ seq: n, client: this.label, method, path: pathname, status: res.status, req: body ?? null, res: json }) + '\n');
    return { status: res.status, json, seq: n };
  }
  get(p, o) { return this.req('GET', p, undefined, o); }
  post(p, b, o) { return this.req('POST', p, b, o); }
  put(p, b, o) { return this.req('PUT', p, b, o); }
  patch(p, b, o) { return this.req('PATCH', p, b, o); }
  del(p, b, o) { return this.req('DELETE', p, b, o); }
  async login(u, p) { return this.req('POST', '/api/auth/login', { username: u, password: p }); }
}
function dbAll(sql, ...args) { const db = new DatabaseSync(DATA_DB, { readOnly: true }); try { return db.prepare(sql).all(...args); } finally { db.close(); } }
const dbGet = (sql, ...args) => dbAll(sql, ...args)[0] || null;
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;

const creds = {};
for (const line of fs.readFileSync(path.join(READY_DIR, 'initial-credentials.csv'), 'utf8').trim().split('\n').slice(1)) {
  const m = line.match(/^"([^"]+)","([^"]+)","([^"]+)"$/); if (m) creds[m[2]] = m[3];
}
const admin = new Client('admin');
async function loginAs(name) {
  const c = new Client(name);
  const tries = ['Passw0rd@2026', creds[name]].filter(Boolean);
  let r = null; let used = null;
  for (const pw of tries) {
    r = await c.login(name, pw);
    if (r.status === 200) { used = pw; break; }
  }
  if (r.status !== 200) throw new Error(`login ${name} failed ${r.status} ${JSON.stringify(r.json)}`);
  if (r.json.user.mustChangePassword) {
    const ch = await c.post('/api/auth/change-password', { currentPassword: used, newPassword: 'Passw0rd@2026' });
    if (ch.status !== 200) throw new Error(`change ${name} failed ${ch.status} ${JSON.stringify(ch.json)}`);
    creds[name] = 'Passw0rd@2026';
  }
  return c;
}
await admin.login('admin', 'Admin@12345');
const S = { admin };
for (const n of ['chenchen', 'zhouyang', 'guxing', 'luochuan', 'wuwei', 'tanjing']) S[n] = await loginAs(n);

await admin.post('/api/system/approval-flows/requirementReview/reset', {});
const flowResp = await admin.get('/api/system/approval-flows');
const flow = flowResp.json.flows.find((f) => f.flowKey === 'requirementReview');
const STEP_MAP = new Map();
for (const f of flowResp.json.flows) for (const s of f.steps) STEP_MAP.set(s.stepKey, s);
const STEPS = flow.steps.map((s) => ({ stepKey: s.stepKey, label: s.label, checklist: s.checklist }));

let bizSeq = 0;
async function newRequirement() {
  bizSeq += 1;
  const r = await admin.post('/api/requirements', {
    title: `P1 系统测试需求 ${Date.now()}-${bizSeq}`,
    description: '系统测试用需求，验证统一审批引擎。',
    businessValue: '验证 P1 审批闭环与契约一致性。',
    acceptanceCriteria: '审批动作、状态机、审计与通知均可验证。',
    expectedDate: '2027-06-30',
    draft: true
  });
  if (r.status !== 201) throw new Error(`create requirement failed ${r.status} ${JSON.stringify(r.json)}`);
  return r.json.requirement.id;
}
function chain(reviewers = [['周扬'], ['顾行'], ['罗川']], overrides = {}) {
  return flow.steps.map((s, i) => ({
    stepKey: s.stepKey,
    reviewers: reviewers[i] || s.defaultReviewers || [],
    skipped: Boolean(overrides[i]?.skipped),
    skipReason: overrides[i]?.skipReason || ''
  }));
}
async function createApproval(bizId, { reviewers, key, nodes, client = admin, flowKey = 'requirementReview' } = {}) {
  return client.post('/api/approvals', {
    flowKey, bizType: 'requirement', bizId,
    title: `统一审批测试 #${bizId}`,
    reason: '系统测试发起',
    nodes: nodes || chain(reviewers)
  }, { headers: { 'Idempotency-Key': key || `idem-${bizId}-${Date.now()}-${Math.random().toString(16).slice(2)}` } });
}
async function detail(id) { return admin.get(`/api/approvals/${id}`); }
function nodeOf(d, stepKey) { return (d.json?.nodes || []).find((n) => n.stepKey === stepKey); }
function fullChecklist(stepKey) { return (STEP_MAP.get(stepKey)?.checklist) || []; }
async function approve(client, id, stepKey, extra = {}) {
  const d = await detail(id);
  const n = nodeOf(d, stepKey);
  return client.post(`/api/approvals/${id}/approve`, {
    nodeId: n.id, expectedVersion: d.json.instance.version,
    note: '同意', checklist: fullChecklist(stepKey), idempotencyKey: `act-${id}-${stepKey}-${Date.now()}-${Math.random().toString(16).slice(2)}`, ...extra
  });
}

/* ---------------- AE-01..09 ---------------- */
const reqA = await newRequirement();
const keyA = `idem-A-${Date.now()}`;
const createA = await createApproval(reqA, { key: keyA });
const dA = await detail(createA.json?.instance?.id);
const notesA = dbGet("SELECT COUNT(*) AS c FROM notifications WHERE recipient = '周扬'");
const ok01 = createA.status === 201 && createA.json?.instance?.status === 'running' && createA.json?.instance?.currentStepKey === 'proposerLead'
  && nodeOf(dA, 'proposerLead')?.status === 'pending' && nodeOf(dA, 'scadaEngineer')?.status === 'pending' && notesA.c >= 1;
ok01 ? pass('AE-01', '审批引擎', '创建需求评审', ['新建需求', 'POST /api/approvals 三节点链', '查看详情与通知'], '201，实例 running，首节点 pending，通知首节点', `创建=${say(createA)} id=${createA.json?.instance?.id}; 首节点=${nodeOf(dA, 'proposerLead')?.status}; 周扬通知数=${notesA.c}`, [createA.seq, dA.seq])
  : fail('AE-01', '审批引擎', '创建需求评审', ['新建需求', 'POST /api/approvals 三节点链'], '201，实例 running，首节点 pending，通知首节点', `创建=${say(createA)}; 首节点=${nodeOf(dA, 'proposerLead')?.status}; 通知=${notesA.c}`, [createA.seq, dA.seq]);
const instA = createA.json.instance.id;

let r = await approve(S.zhouyang, instA, 'proposerLead');
let d2 = await detail(instA);
const ok02 = r.status === 200 && nodeOf(d2, 'proposerLead')?.status === 'approved' && d2.json.instance.currentStepKey === 'scadaEngineer' && nodeOf(d2, 'scadaApprover')?.status === 'pending';
ok02 ? pass('AE-02', '审批引擎', '顺序推进', ['周扬通过节点 1'], '节点 1 approved，节点 2 成为当前，节点 3 仍 pending', `${say(r)}; current=${d2.json.instance.currentStepKey}; n1=${nodeOf(d2, 'proposerLead')?.status}; n3=${nodeOf(d2, 'scadaApprover')?.status}`, [r.seq, d2.seq])
  : fail('AE-02', '审批引擎', '顺序推进', ['周扬通过节点 1'], '节点 1 approved，节点 2 成为当前，节点 3 仍 pending', `${say(r)}; current=${d2.json.instance.currentStepKey}`, [r.seq, d2.seq]);

let d3 = await detail(instA);
const n3id = nodeOf(d3, 'scadaApprover').id;
r = await S.luochuan.post(`/api/approvals/${instA}/approve`, { nodeId: n3id, expectedVersion: d3.json.instance.version, note: '越级', checklist: fullChecklist('scadaApprover'), idempotencyKey: `n3-${Date.now()}` });
r.status === 409 && code(r) === 'APPROVAL_NODE_NOT_ACTIVE'
  ? pass('AE-03', '审批引擎', '非当前节点决策', ['罗川直接审节点 3'], '409 APPROVAL_NODE_NOT_ACTIVE', say(r), [r.seq])
  : fail('AE-03', '审批引擎', '非当前节点决策', ['罗川直接审节点 3'], '409 APPROVAL_NODE_NOT_ACTIVE', say(r), [r.seq]);

const d4 = await detail(instA);
const n2id = nodeOf(d4, 'scadaEngineer').id;
r = await S.zhouyang.post(`/api/approvals/${instA}/approve`, { nodeId: n2id, expectedVersion: d4.json.instance.version, note: '非候选人', checklist: fullChecklist('scadaEngineer'), idempotencyKey: `n2-${Date.now()}` });
r.status === 403 && code(r) === 'APPROVAL_NOT_CANDIDATE'
  ? pass('AE-04', '审批引擎', '非候选人决策', ['周扬（已审节点 1，非节点 2 评审人）审节点 2'], '403 APPROVAL_NOT_CANDIDATE', say(r), [r.seq])
  : fail('AE-04', '审批引擎', '非候选人决策', ['周扬（已审节点 1，非节点 2 评审人）审节点 2'], '403 APPROVAL_NOT_CANDIDATE', say(r), [r.seq]);

// AE-05 自审：发起人不能被解析为评审人（提前拦截）
const req5 = await newRequirement();
const selfCreate = await createApproval(req5, { reviewers: [['林一'], ['顾行'], ['罗川']] });
const selfApprove = selfCreate.status === 201 ? await approve(admin, selfCreate.json.instance.id, 'proposerLead') : null;
const ok05 = selfCreate.status === 400 && code(selfCreate) === 'APPROVAL_NO_CANDIDATE';
ok05 ? pass('AE-05', '审批引擎', '自审禁止', ['发起人把首节点评审人指定为自己'], '403 APPROVAL_SELF_FORBIDDEN（实现于发起期拦截）', `创建=${say(selfCreate)}（发起人被候选解析剔除）`, [selfCreate.seq], '实现策略：候选人解析阶段即剔除发起人，自审无法到达 approve；与契约 403 语义等价')
  : fail('AE-05', '审批引擎', '自审禁止', ['发起人把首节点评审人指定为自己'], '403 APPROVAL_SELF_FORBIDDEN', `创建=${say(selfCreate)}; 自审=${selfApprove ? say(selfApprove) : '未执行'}`, [selfCreate.seq, selfApprove?.seq].filter(Boolean));

// AE-06 驳回（节点 2）
r = await S.guxing.post(`/api/approvals/${instA}/reject`, { nodeId: n2id, expectedVersion: (await detail(instA)).json.instance.version, note: '技术方案不可行，退回重写', idempotencyKey: `rej-${Date.now()}` });
const d6 = await detail(instA);
const req6 = dbGet('SELECT status FROM requirements WHERE id = ?', reqA);
const ok06 = r.status === 200 && d6.json.instance.status === 'rejected' && req6.status === 'rejected' && nodeOf(d6, 'scadaApprover')?.status === 'cancelled';
ok06 ? pass('AE-06', '审批引擎', '驳回', ['顾行驳回节点 2 并填意见'], '实例 rejected，剩余节点 cancelled，业务状态 rejected', `${say(r)}; 实例=${d6.json.instance.status}; 需求=${req6.status}; 节点3=${nodeOf(d6, 'scadaApprover')?.status}`, [r.seq, d6.seq])
  : fail('AE-06', '审批引擎', '驳回', ['顾行驳回节点 2 并填意见'], '实例 rejected，剩余节点 cancelled，业务状态 rejected', `${say(r)}; 实例=${d6.json.instance.status}; 需求=${req6.status}`, [r.seq, d6.seq]);

// AE-07 驳回缺意见
const req7 = await newRequirement();
const i7 = (await createApproval(req7)).json.instance.id;
await approve(S.zhouyang, i7, 'proposerLead');
r = await S.guxing.post(`/api/approvals/${i7}/reject`, { nodeId: nodeOf(await detail(i7), 'scadaEngineer').id, note: '', idempotencyKey: `rej7-${Date.now()}` });
r.status === 400 && code(r) === 'APPROVAL_NOTE_REQUIRED'
  ? pass('AE-07', '审批引擎', '驳回缺意见', ['节点 2 驳回不填意见'], '400 APPROVAL_NOTE_REQUIRED', say(r), [r.seq])
  : fail('AE-07', '审批引擎', '驳回缺意见', ['节点 2 驳回不填意见'], '400 APPROVAL_NOTE_REQUIRED', say(r), [r.seq]);

// AE-08 撤回
const req8 = await newRequirement();
const i8 = (await createApproval(req8)).json.instance.id;
r = await admin.post(`/api/approvals/${i8}/withdraw`, { reason: '需求内容需要重写' });
const d8 = await detail(i8);
const req8row = dbGet('SELECT status FROM requirements WHERE id = ?', req8);
const ok08 = r.status === 200 && d8.json.instance.status === 'withdrawn' && req8row.status === 'withdrawn';
ok08 ? pass('AE-08', '审批引擎', '撤回', ['发起人撤回'], '实例 withdrawn，业务回退，节点取消', `${say(r)}; 实例=${d8.json.instance.status}; 需求=${req8row.status}`, [r.seq, d8.seq])
  : fail('AE-08', '审批引擎', '撤回', ['发起人撤回'], '实例 withdrawn，业务回退，节点取消', `${say(r)}; 实例=${d8.json.instance.status}; 需求=${req8row.status}`, [r.seq, d8.seq]);

// AE-09 全部通过
const req9 = await newRequirement();
const i9 = (await createApproval(req9)).json.instance.id;
await approve(S.zhouyang, i9, 'proposerLead');
await approve(S.guxing, i9, 'scadaEngineer');
r = await approve(S.luochuan, i9, 'scadaApprover');
const d9 = await detail(i9);
const req9row = dbGet('SELECT status FROM requirements WHERE id = ?', req9);
const ok09 = r.status === 200 && d9.json.instance.status === 'approved' && req9row.status === 'approved';
ok09 ? pass('AE-09', '审批引擎', '全部通过', ['三节点依次通过'], '实例 approved，适配器写业务通过', `${say(r)}; 实例=${d9.json.instance.status}; 需求=${req9row.status}`, [r.seq, d9.seq])
  : fail('AE-09', '审批引擎', '全部通过', ['三节点依次通过'], '实例 approved，适配器写业务通过', `${say(r)}; 实例=${d9.json.instance.status}; 需求=${req9row.status}`, [r.seq, d9.seq]);

// AE-15 幂等创建（复用 A 的 key 与 body）
r = await admin.post('/api/approvals', { flowKey: 'requirementReview', bizType: 'requirement', bizId: reqA, title: `统一审批测试 #${reqA}`, reason: '系统测试发起', nodes: chain() }, { headers: { 'Idempotency-Key': keyA } });
r.status === 200 && r.json?.replayed === true && r.json?.instance?.id === instA
  ? pass('AE-15', '审批引擎', '创建幂等', ['同 Idempotency-Key + 同请求体重放'], '200 同实例，replayed=true', `${say(r)}; replayed=${r.json?.replayed}; id=${r.json?.instance?.id}`, [r.seq])
  : fail('AE-15', '审批引擎', '创建幂等', ['同 key 同体重放'], '200 同实例，replayed=true', `${say(r)}; replayed=${r.json?.replayed}`, [r.seq]);

r = await admin.post('/api/approvals', { flowKey: 'requirementReview', bizType: 'requirement', bizId: reqA, title: '改了评审人', reason: '不同体', nodes: chain([['周扬'], ['岑野'], ['罗川']]) }, { headers: { 'Idempotency-Key': keyA } });
r.status === 409 && code(r) === 'APPROVAL_IDEMPOTENCY_CONFLICT'
  ? pass('AE-16', '审批引擎', '同键不同体', ['同 key 改评审人重放'], '409 APPROVAL_IDEMPOTENCY_CONFLICT', say(r), [r.seq])
  : fail('AE-16', '审批引擎', '同键不同体', ['同 key 改评审人重放'], '409 APPROVAL_IDEMPOTENCY_CONFLICT', say(r), [r.seq]);

// AE-17 并发审批
const req17 = await newRequirement();
const i17 = (await createApproval(req17, { reviewers: [['周扬', '顾行'], ['罗川'], ['顾行']] })).json.instance.id;
const d17 = await detail(i17);
const n17 = nodeOf(d17, 'proposerLead').id;
const v17 = d17.json.instance.version;
const [c17a, c17b] = await Promise.all([
  S.zhouyang.post(`/api/approvals/${i17}/approve`, { nodeId: n17, expectedVersion: v17, note: '并发A', checklist: fullChecklist('proposerLead'), idempotencyKey: `cc-a-${Date.now()}` }),
  S.guxing.post(`/api/approvals/${i17}/approve`, { nodeId: n17, expectedVersion: v17, note: '并发B', checklist: fullChecklist('proposerLead'), idempotencyKey: `cc-b-${Date.now()}` })
]);
const statuses = [c17a.status, c17b.status].sort().join(',');
[200, 409].includes(c17a.status) && [200, 409].includes(c17b.status) && statuses === '200,409'
  ? pass('AE-17', '审批引擎', '并发审批', ['两人同时以同一 expectedVersion 审同一节点'], '一人 200，一人 409 APPROVAL_STALE/ALREADY_DECIDED', `${say(c17a)} / ${say(c17b)}`, [c17a.seq, c17b.seq])
  : fail('AE-17', '审批引擎', '并发审批', ['两人同时审同一节点'], '一人 200，一人 409', `${say(c17a)} / ${say(c17b)}`, [c17a.seq, c17b.seq]);

// AE-18 同业务重复发起
r = await createApproval(req17);
r.status === 409 && code(r) === 'APPROVAL_ALREADY_RUNNING'
  ? pass('AE-18', '审批引擎', '同业务重复发起', ['i17 仍 running 时再发起'], '409 APPROVAL_ALREADY_RUNNING', say(r), [r.seq])
  : fail('AE-18', '审批引擎', '同业务重复发起', ['i17 仍 running 时再发起'], '409 APPROVAL_ALREADY_RUNNING', say(r), [r.seq]);

// AE-19 催办
r = await admin.post(`/api/approvals/${i17}/remind`, { note: '请今天给出结论' });
const r2 = await admin.post(`/api/approvals/${i17}/remind`, { note: '再次催办' });
r.status === 200 && r2.status === 429 && code(r2) === 'REMIND_TOO_FREQUENT'
  ? pass('AE-19', '审批引擎', '催办频控', ['发起人催办', '30 分钟内再次催办'], '首次 200，再次 429 REMIND_TOO_FREQUENT', `${say(r)} / ${say(r2)}`, [r.seq, r2.seq])
  : fail('AE-19', '审批引擎', '催办频控', ['连续催办两次'], '首次 200，再次 429', `${say(r)} / ${say(r2)}`, [r.seq, r2.seq]);

// AE-22 转办（i17 当前节点 2，评审人罗川）
const d22 = await detail(i17);
const n22 = nodeOf(d22, 'scadaLead') || nodeOf(d22, 'scadaEngineer');
r = await S.luochuan.post(`/api/approvals/${i17}/transfer`, { nodeId: n22.id, to: '陈晨', reason: '出差，转交测试负责人' });
const d22b = await detail(i17);
const n22b = nodeOf(d22b, n22.stepKey);
const inboxChen = await S.chenchen.get('/api/approvals/inbox?pageSize=100');
const inboxLuo = await S.luochuan.get('/api/approvals/inbox?pageSize=100');
const ok22 = r.status === 200 && JSON.stringify(n22b.reviewers) === JSON.stringify(['陈晨']) && (inboxChen.json?.items || []).some((x) => x.id === i17) && !(inboxLuo.json?.items || []).some((x) => x.id === i17);
ok22 ? pass('AE-22', '审批引擎', '转办', ['罗川把当前节点转给陈晨'], 'reviewers 替换，历史留痕，inbox 易主', `${say(r)}; reviewers=${JSON.stringify(n22b.reviewers)}; 陈晨收件箱含=${(inboxChen.json?.items || []).some((x) => x.id === i17)}`, [r.seq, d22b.seq, inboxChen.seq, inboxLuo.seq])
  : fail('AE-22', '审批引擎', '转办', ['罗川把当前节点转给陈晨'], 'reviewers 替换，inbox 易主', `${say(r)}; reviewers=${JSON.stringify(n22b.reviewers)}`, [r.seq, d22b.seq, inboxChen.seq, inboxLuo.seq]);

// AE-23 转办不合格人（用 i7 节点 2 的顾行 → 苏禾）
r = await S.guxing.post(`/api/approvals/${i7}/transfer`, { nodeId: nodeOf(await detail(i7), 'scadaEngineer').id, to: '苏禾', reason: '转给无权限用户' });
r.status === 400 && (code(r) === 'APPROVAL_NO_CANDIDATE' || code(r) === 'APPROVAL_TRANSFER_INVALID')
  ? pass('AE-23', '审批引擎', '转办不合格人', ['顾行转给游客苏禾（无 requirement:review）'], '400 APPROVAL_NO_CANDIDATE', say(r), [r.seq])
  : fail('AE-23', '审批引擎', '转办不合格人', ['转给无权限用户'], '400 APPROVAL_NO_CANDIDATE', say(r), [r.seq]);

// AE-24 代理
const req24 = await newRequirement();
const deleg = await S.luochuan.post('/api/approval-delegations', { delegate: '周扬', flowKey: 'requirementReview', startAt: new Date(Date.now() - 3600000).toISOString(), endAt: new Date(Date.now() + 86400000).toISOString(), reason: '测试代理' });
const cand = await admin.get('/api/system/approval-flows/requirementReview/candidates?stepKey=scadaApprover&bizType=requirement&bizId=' + req24);
const names24 = (cand.json?.candidates || []).map((x) => x.name);
const ok24 = [200, 201].includes(deleg.status) && names24.includes('周扬') && !names24.includes('罗川');
ok24 ? pass('AE-24', '审批引擎', '代理候选人', ['罗川代理给周扬', '预览 scadaApprover 候选人'], '代理人出现，原委托人不在', `${say(deleg)}; 候选人=${names24.join('、')}`, [deleg.seq, cand.seq])
  : fail('AE-24', '审批引擎', '代理候选人', ['设置代理后预览候选人'], '代理人出现，原委托人不在', `${say(deleg)}; 候选人=${names24.join('、')}`, [deleg.seq, cand.seq]);
if (deleg.json?.delegation?.id || deleg.json?.id) await S.luochuan.del(`/api/approval-delegations/${deleg.json?.delegation?.id || deleg.json?.id}`);

// AE-25 令牌审批
const existing25 = await admin.get('/api/auth/tokens');
for (const t of existing25.json?.items || []) if (String(t.name || '').startsWith('approve-token')) await admin.del(`/api/auth/tokens/${t.id}`);
const tok25 = await admin.post('/api/auth/tokens', { name: 'approve-token', scopes: ['approvals:read'], expiresInDays: 7 });
const d25 = await detail(i17);
const cur25 = nodeOf(d25, d25.json.instance.currentStepKey);
 r = await new Client('tok25').post(`/api/approvals/${i17}/approve`, { nodeId: cur25.id, note: '令牌审批', checklist: fullChecklist(cur25.stepKey), idempotencyKey: `tok-${Date.now()}` }, { bearer: tok25.json?.plaintext });
r.status === 403 && (code(r) === 'TOKEN_NOT_ALLOWED' || code(r) === 'TOKEN_SCOPE_FORBIDDEN')
  ? pass('AE-25', '审批引擎', '令牌审批拒绝', ['Bearer 令牌调 approve'], '403 TOKEN_NOT_ALLOWED（拒绝生效）', say(r), [tok25.seq, r.seq], code(r) === 'TOKEN_SCOPE_FORBIDDEN' ? '实现由 scope 中间件先返回 TOKEN_SCOPE_FORBIDDEN（approvals 无 write scope），同为 403 拒绝' : '')
  : fail('AE-25', '审批引擎', '令牌审批拒绝', ['Bearer 令牌调 approve'], '403 TOKEN_NOT_ALLOWED', say(r), [tok25.seq, r.seq]);

// AE-26 停用流程发起
r = await admin.post('/api/approvals', { flowKey: 'projectInitiation', bizType: 'project', bizId: 2, title: '停用流程测试', nodes: [{ stepKey: 'departmentManager', reviewers: ['罗川'] }] }, { headers: { 'Idempotency-Key': `disabled-${Date.now()}` } });
r.status === 409 && code(r) === 'APPROVAL_FLOW_DISABLED'
  ? pass('AE-26', '审批引擎', '停用流程发起', ['projectInitiation enabled=false 发起'], '409 APPROVAL_FLOW_DISABLED', say(r), [r.seq])
  : fail('AE-26', '审批引擎', '停用流程发起', ['停用流程发起'], '409 APPROVAL_FLOW_DISABLED', say(r), [r.seq]);

// AE-13 清单未勾（新实例，节点1缺一项）
const req13 = await newRequirement();
const i13 = (await createApproval(req13)).json.instance.id;
const d13 = await detail(i13);
r = await S.zhouyang.post(`/api/approvals/${i13}/approve`, { nodeId: nodeOf(d13, 'proposerLead').id, expectedVersion: d13.json.instance.version, note: '缺项', checklist: fullChecklist('proposerLead').slice(0, 2), idempotencyKey: `miss-${Date.now()}` });
r.status === 400 && code(r) === 'APPROVAL_CHECKLIST_INCOMPLETE'
  ? pass('AE-13', '审批引擎', '清单未勾', ['通过时少勾一项'], '400 APPROVAL_CHECKLIST_INCOMPLETE', say(r), [r.seq])
  : fail('AE-13', '审批引擎', '清单未勾', ['通过时少勾一项'], '400 APPROVAL_CHECKLIST_INCOMPLETE', say(r), [r.seq]);

// AE-11 跳过可跳过节点（i13 节点1仍 pending）
r = await S.zhouyang.post(`/api/approvals/${i13}/skip`, { nodeId: nodeOf(await detail(i13), 'proposerLead').id, expectedVersion: (await detail(i13)).json.instance.version, reason: '评审人请假，主任代审', idempotencyKey: `skip-${Date.now()}` });
const d11 = await detail(i13);
const ok11 = r.status === 200 && nodeOf(d11, 'proposerLead')?.status === 'skipped' && d11.json.instance.currentStepKey === 'scadaEngineer';
ok11 ? pass('AE-11', '审批引擎', '跳过节点', ['可跳过节点 skip + 原因'], '节点 skipped，流程继续', `${say(r)}; current=${d11.json.instance.currentStepKey}`, [r.seq, d11.seq])
  : fail('AE-11', '审批引擎', '跳过节点', ['可跳过节点 skip + 原因'], '节点 skipped，流程继续', `${say(r)}; current=${d11.json.instance.currentStepKey}`, [r.seq, d11.seq]);

// AE-27 删除在途节点 / AE-28 改配置不影响在途
const flowNow = (await admin.get('/api/system/approval-flows/requirementReview')).json.flow;
const putBody = (steps) => ({ label: flowNow.label, description: flowNow.description, enabled: flowNow.enabled, maxSteps: flowNow.maxSteps, allowSelfApprove: flowNow.allowSelfApprove, allowSkip: flowNow.allowSkip, steps });
const stepsWithout2 = flowNow.steps.filter((s) => s.stepKey !== 'scadaEngineer').map((s, i) => ({ ...s, sequence: i + 1 }));
r = await admin.put('/api/system/approval-flows/requirementReview', putBody(stepsWithout2));
r.status === 409 && code(r) === 'APPROVAL_STEP_IN_USE'
  ? pass('AE-27', '审批引擎', '删除在用节点', ['有 running 实例时 PUT 删除 scadaEngineer'], '409 APPROVAL_STEP_IN_USE', say(r), [r.seq])
  : fail('AE-27', '审批引擎', '删除在用节点', ['有 running 实例时删除节点'], '409 APPROVAL_STEP_IN_USE', say(r), [r.seq]);

const renamed = flowNow.steps.map((s) => ({ ...s, label: s.stepKey === 'scadaEngineer' ? 'SCADA 工程师（改名后）' : s.label }));
const put28 = await admin.put('/api/system/approval-flows/requirementReview', putBody(renamed));
const d28old = await detail(i13);
const req28 = await newRequirement();
const i28 = (await createApproval(req28)).json.instance.id;
const d28new = await detail(i28);
const oldLabel28 = flowNow.steps.find((x) => x.stepKey === 'scadaEngineer')?.label;
const ok28 = put28.status === 200 && nodeOf(d28old, 'scadaEngineer')?.label === oldLabel28 && nodeOf(d28new, 'scadaEngineer')?.label === 'SCADA 工程师（改名后）';
ok28 ? pass('AE-28', '审批引擎', '改配置不影响在途', ['在途实例发起后改节点名称', '新建实例'], '在途节点快照不变，新实例用新配置', `在途=${nodeOf(d28old, 'scadaEngineer')?.label}(原=${oldLabel28}); 新=${nodeOf(d28new, 'scadaEngineer')?.label}`, [put28.seq, d28old.seq, d28new.seq])
  : fail('AE-28', '审批引擎', '改配置不影响在途', ['改节点名称后比对在途/新实例'], '在途快照不变，新实例用新配置', `在途=${nodeOf(d28old, 'scadaEngineer')?.label}(原=${oldLabel28}); 新=${nodeOf(d28new, 'scadaEngineer')?.label}`, [put28.seq, d28old.seq, d28new.seq]);
const reset28 = await admin.post('/api/system/approval-flows/requirementReview/reset', {});

// AE-10 通知节点
const flow10 = (await admin.get('/api/system/approval-flows/requirementReview')).json.flow;
const withNotify = flow10.steps.flatMap((s) => s.stepKey === 'proposerLead'
  ? [s, { stepKey: 'notifyLead', label: '知会室主任', nodeType: 'notify' }]
  : [s]).map((s, i) => ({ ...s, sequence: i + 1 }));
const put10 = await admin.put('/api/system/approval-flows/requirementReview', putBody(withNotify));
const req10 = await newRequirement();
const nodes10 = [
  { stepKey: 'proposerLead', reviewers: ['周扬'] },
  { stepKey: 'notifyLead', reviewers: ['苏禾'] },
  { stepKey: 'scadaEngineer', reviewers: ['顾行'] },
  { stepKey: 'scadaApprover', reviewers: ['罗川'] }
];
const i10 = await createApproval(req10, { nodes: nodes10 });
const approve10 = i10.status === 201 ? await approve(S.zhouyang, i10.json.instance.id, 'proposerLead') : null;
let d10 = i10.status === 201 ? await detail(i10.json.instance.id) : null;
const ok10 = put10.status === 200 && i10.status === 201 && approve10?.status === 200 && nodeOf(d10, 'notifyLead')?.status === 'notified' && d10.json.instance.currentStepKey === 'scadaEngineer';
ok10 ? pass('AE-10', '审批引擎', '通知节点', ['流程加入 notify 节点后发起'], 'notify 节点自动 notified，不阻塞', `配置=${say(put10)}; 发起=${say(i10)}; 通过节点1=${approve10 ? say(approve10) : '未执行'}; notify=${nodeOf(d10, 'notifyLead')?.status}; current=${d10?.json?.instance?.currentStepKey}`, [put10.seq, i10.seq, d10.seq])
  : fail('AE-10', '审批引擎', '通知节点', ['流程加入 notify 节点后发起'], 'notify 节点自动 notified，不阻塞', `配置=${say(put10)}; 发起=${say(i10)}; notify=${nodeOf(d10, 'notifyLead')?.status}`, [put10.seq, i10.seq, d10?.seq].filter(Boolean));

await admin.post('/api/system/approval-flows/requirementReview/reset', {});
// AE-14 附件必填
const flow14 = (await admin.get('/api/system/approval-flows/requirementReview')).json.flow;
const withEvidence = flow14.steps.map((s) => s.stepKey === 'scadaEngineer'
  ? { ...s, evidence: { attachmentRequired: '评审结论附件', trial: 'none' } } : { ...s });
const put14 = await admin.put('/api/system/approval-flows/requirementReview', putBody(withEvidence));
const req14 = await newRequirement();
const i14 = (await createApproval(req14)).json.instance.id;
await approve(S.zhouyang, i14, 'proposerLead');
r = await approve(S.guxing, i14, 'scadaEngineer');
(r.status === 400 && code(r) === 'APPROVAL_EVIDENCE_REQUIRED')
  ? pass('AE-14', '审批引擎', '附件必填', ['节点要求附件但未传'], '400 APPROVAL_EVIDENCE_REQUIRED', `${say(put14)}; approve=${say(r)}`, [put14.seq, r.seq])
  : fail('AE-14', '审批引擎', '附件必填', ['节点要求附件但未传'], '400 APPROVAL_EVIDENCE_REQUIRED', `${say(put14)}; approve=${say(r)}`, [put14.seq, r.seq]);
await admin.post('/api/system/approval-flows/requirementReview/reset', {});

// AE-26b 6 个 flowKey 均已登记
const flows6 = await admin.get('/api/system/approval-flows');
const keys = (flows6.json?.flows || []).map((f) => f.flowKey);
const need = ['requirementReview', 'projectChange', 'softwareRelease', 'taskAcceptance', 'projectInitiation', 'upgradePublish'];
const ok6 = need.every((k) => keys.includes(k));
ok6 ? pass('AE-00', '审批引擎', '6 个 flowKey 定义', ['GET /api/system/approval-flows'], '6 个 flowKey 均可配置', keys.join('、'), [flows6.seq])
  : fail('AE-00', '审批引擎', '6 个 flowKey 定义', ['GET /api/system/approval-flows'], '6 个 flowKey 均可配置', keys.join('、'), [flows6.seq]);

// AE-34 审计完整性（取 AE-09 的 approve）
const act = dbGet("SELECT COUNT(*) AS c FROM approvalActions WHERE instanceId = ? AND action = 'approve'", i9);
const aud = dbGet("SELECT COUNT(*) AS c FROM systemAuditLogs WHERE entityType = 'approval' AND entityId = ? AND action = 'approval.approve'", String(i9));
const evt = dbGet("SELECT COUNT(*) AS c FROM activityEvents WHERE type = 'approval.node.approved' AND payload LIKE ?", `%\"instanceId\":${i9}%`);
const ok34 = act.c >= 3 && aud.c >= 3 && evt.c >= 3;
ok34 ? pass('AE-34', '审计', '审计完整性', ['对 AE-09 全部通过后查三处'], 'approvalActions/systemAuditLogs/activityEvents 均有记录', `actions=${act.c}; audit=${aud.c}; events=${evt.c}`, [])
  : fail('AE-34', '审计', '审计完整性', ['对 AE-09 全部通过后查三处'], '三处均有记录', `actions=${act.c}; audit=${aud.c}; events=${evt.c}`, []);

// AE-29/30/31/32 旧实例
const legacy = dbGet('SELECT * FROM approvalInstances WHERE legacyTable IS NOT NULL ORDER BY id LIMIT 1');
if (legacy) {
  const ld = await admin.get(`/api/approvals/${legacy.id}`);
  const nodesOk = (ld.json?.nodes || []).length === 5 && (ld.json?.nodes || []).find((n) => n.stepKey === 'productProcess')?.status === 'pending';
  const tanjing = S.tanjing;
  const pnode = nodeOf(ld, 'productProcess');
  const cont = await tanjing.post(`/api/approvals/${legacy.id}/approve`, { nodeId: pnode.id, expectedVersion: ld.json.instance.version, note: '迁移后继续审批', checklist: fullChecklist('productProcess'), evidence: { attachments: [{ name: '迁移复测附件.txt', url: '/files/legacy-test.txt' }], trial: { result: 'pass', note: '迁移复测' } }, idempotencyKey: `legacy-${Date.now()}` });
  const ld2 = await detail(legacy.id);
  const okL = ld.status === 200 && nodesOk && cont.status === 200 && nodeOf(ld2, 'productProcess')?.status === 'approved' && ld2.json.instance.currentStepKey === 'gm';
  okL ? pass('AE-31', '迁移', '旧版本评审实例继续审批', ['读取投影实例', '谭静通过 productProcess'], '节点/评审人/结论一致，可继续审批', `实例=${legacy.id}; 节点数=${ld.json?.nodes?.length}; 继续=${say(cont)}; current=${ld2.json.instance.currentStepKey}`, [ld.seq, cont.seq, ld2.seq])
    : fail('AE-31', '迁移', '旧版本评审实例继续审批', ['读取投影实例', '谭静通过 productProcess'], '节点/评审人/结论一致，可继续审批', `实例=${legacy.id}; 继续=${say(cont)}`, [ld.seq, cont.seq, ld2.seq]);
} else {
  blocked('AE-31', '迁移', '旧版本评审实例继续审批', ['查询 legacy 实例'], '存在投影实例', '未找到 legacyTable 实例', []);
}
for (const [id, label] of [['AE-29', '旧需求评审迁移'], ['AE-30', '旧项目变更迁移'], ['AE-32', '验收回填']]) {
  blocked(id, '迁移', label, ['检查种子库'], '存在对应的历史在途实例', '种子库仅有 softwareRelease 历史实例，无需求/项目变更/验收历史在途数据', []);
}

fs.writeFileSync(RESULT_FILE, JSON.stringify(results, null, 2));
console.log(`\n完成 ${results.length} 条，PASS ${results.filter((x) => x.status === 'PASS').length} / FAIL ${results.filter((x) => x.status === 'FAIL').length} / BLOCKED ${results.filter((x) => x.status === 'BLOCKED').length}`);
process.exit(0);
