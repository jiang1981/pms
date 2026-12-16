import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = 'http://127.0.0.1:3311';
const READY_DIR = process.env.PMS_TEST_DATA || '/workspace/pms-28ibeemc/p1-test-runtime/data4';
const DATA_DB = process.env.PMS_TEST_DB || path.join(READY_DIR, 'pms.db');
const OUT_DIR = '/workspace/pms-28ibeemc/p1-test-runtime';
const EVIDENCE_FILE = path.join(OUT_DIR, 'evidence-other.jsonl');
const RESULT_FILE = path.join(OUT_DIR, 'results-other.json');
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
    for (const c of raw) { const [p] = c.split(';'); const i = p.indexOf('='); if (i <= 0) continue; const n = p.slice(0, i).trim(); const v = p.slice(i + 1).trim(); if (!v) this.cookies.delete(n); else this.cookies.set(n, v); }
  }
  async req(method, pathname, body, opts = {}) {
    const h = { ...(opts.headers || {}) };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (opts.csrf !== false && !['GET', 'HEAD'].includes(method) && this.csrf) h['x-pms-csrf'] = this.csrf;
    if (opts.bearer) h.Authorization = `Bearer ${opts.bearer}`;
    if (this.cookies.size) h.Cookie = this.cookieHeader();
    const res = await fetch(BASE + pathname, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    this.store(res); const text = await res.text();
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
  login(u, p) { return this.req('POST', '/api/auth/login', { username: u, password: p }); }
}
function dbAll(sql, ...args) { const db = new DatabaseSync(DATA_DB, { readOnly: true }); try { return db.prepare(sql).all(...args); } finally { db.close(); } }
const dbGet = (sql, ...args) => dbAll(sql, ...args)[0] || null;
function dbRun(sql, ...args) { const db = new DatabaseSync(DATA_DB); try { return db.prepare(sql).run(...args); } finally { db.close(); } }
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;

const admin = new Client('admin');
await admin.login('admin', 'Admin@12345');

/* ---------- SY-38 旧审批流接口兼容 ---------- */
let r = await admin.get('/api/system/flows');
const f0 = r.json?.flows?.[0];
const ok38 = r.status === 200 && Array.isArray(r.json?.flows) && f0 && f0.key && f0.flowKey && Array.isArray(f0.steps) && f0.steps[0]?.key && f0.steps[0]?.stepKey;
ok38 ? pass('SY-38', '兼容', '旧 /api/system/flows', ['GET /api/system/flows'], '200，与新定义接口响应兼容（含 key/flowKey/stepKey）', `${say(r)}；flow=${f0.key}/${f0.flowKey}；首节点=${f0.steps[0].key}/${f0.steps[0].stepKey}；成员=${r.json?.members?.length}`, [r.seq])
  : fail('SY-38', '兼容', '旧 /api/system/flows', ['GET /api/system/flows'], '200，与新定义接口兼容', say(r), [r.seq]);

// 旧 PATCH 接口：用当前定义回写（不改语义），验证旧入口可用
const newDef = (await admin.get('/api/system/approval-flows/requirementReview')).json.flow;
const oldPayload = { steps: newDef.steps.map((s) => ({ key: s.stepKey, stepKey: s.stepKey, label: s.label, nodeType: s.nodeType, candidateSource: s.candidateSource, defaultReviewers: s.defaultReviewers, requiredPermission: s.requiredPermission, skippable: s.skippable, checklist: s.checklist, evidence: s.evidence })) };
const oldPut = await admin.patch('/api/system/flows/requirementReview', oldPayload);
const oldReset = await admin.post('/api/system/flows/requirementReview/reset', {});
(oldPut.status === 200 && oldReset.status === 200)
  ? pass('SY-38b', '兼容', '旧 PATCH/reset 审批流', ['PATCH /api/system/flows/:flowKey（旧字段）', 'POST /api/system/flows/:flowKey/reset'], '200，旧入口可用', `${say(oldPut)} / ${say(oldReset)}`, [oldPut.seq, oldReset.seq])
  : fail('SY-38b', '兼容', '旧 PATCH/reset 审批流', ['旧 PATCH/reset'], '200', `${say(oldPut)} / ${say(oldReset)}`, [oldPut.seq, oldReset.seq]);

/* ---------- 审计字典补齐（写操作 fixture） ---------- */
// delete_user：新建无引用账号后删除
const tmpU = await admin.post('/api/system/users', { name: '删除留痕用户', username: 'qa.delete', roleId: 2, departmentId: 1, passwordMode: 'generate' });
const delU = await admin.del(`/api/system/users/${tmpU.json.user.id}`);
// delete_role：新建角色后删除
const tmpR = await admin.post('/api/system/roles', { key: 'qa_delete_role', label: '删除测试角色', dataScope: 'self', permissions: ['issue:create'] });
const updR = await admin.patch(`/api/system/roles/${tmpR.json.role.id}`, { label: '删除测试角色（改名）' });
const delR = await admin.del(`/api/system/roles/${tmpR.json.role.id}`);
// delete_menu：新建后删除
const tmpM = await admin.post('/api/system/menus', { key: 'qa-delete-menu', label: '删除测试菜单', type: 'page', path: '/qa-delete-menu' });
const delM = await admin.del(`/api/system/menus/${tmpM.json.menu.id}`);
// update_notification_template：合法变量
const tpls = await admin.get('/api/system/notification-templates');
const tpl0 = tpls.json.items[0];
const tplUpd = await admin.put(`/api/system/notification-templates/${tpl0.key}`, { subject: tpl0.subject || '通知', body: tpl0.body, enabled: true });

/* ---------- 通知：N1 未接通通道不产生死信 ---------- */
const imRows = dbGet("SELECT COUNT(*) AS c FROM notificationOutbox WHERE channel = 'im'");
const deadRows = dbGet("SELECT COUNT(*) AS c FROM notificationOutbox WHERE status = 'dead'");
const notesBefore = dbGet('SELECT COUNT(*) AS c FROM notifications');
const ch = await admin.get('/api/system/notification-outbox?pageSize=100');
(Number(imRows.c) === 0 && Number(deadRows.c) === 0)
  ? pass('NOTIFY-01', '通知', '未接通通道不产生死信', ['IM 未配置时检查发件箱'], '无 im 待发/死信，站内通知正常', `im 行=${imRows.c}；dead=${deadRows.c}；站内通知=${notesBefore.c}；outbox 总数=${ch.json?.total}`, [ch.seq])
  : fail('NOTIFY-01', '通知', '未接通通道不产生死信', ['IM 未配置时检查发件箱'], '无 im 待发/死信', `im 行=${imRows.c}；dead=${deadRows.c}`, [ch.seq]);

/* ---------- SY-28 死信重试成功 ---------- */
let hits = 0;
const hook = http.createServer((req, res) => { hits += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
await new Promise((resolve) => hook.listen(3320, '127.0.0.1', resolve));
const cfg = await admin.put('/api/config', { key: 'imWebhookUrl', value: 'http://127.0.0.1:3320/hook' });
const now = new Date().toISOString();
const insRetry = dbRun("INSERT INTO notificationOutbox (channel, recipient, templateKey, payload, status, attempts, lastError, nextRetryAt, createdAt) VALUES ('im','陈晨','approval_todo',?, 'failed', 1, '测试失败', ?, ?)", JSON.stringify({ title: '重试测试', text: '审批待办', link: '' }), now, now);
const retryId = Number(insRetry.lastInsertRowid);
const retry = await admin.post(`/api/system/notification-outbox/${retryId}/retry`, {});
const retryRow = dbGet('SELECT status, attempts, lastError FROM notificationOutbox WHERE id = ?', retryId);
const retryAudit = dbGet("SELECT COUNT(*) AS c FROM systemAuditLogs WHERE action = 'retry_outbox' AND entityId = ?", String(retryId));
const ok28 = cfg.status === 200 && retry.status === 200 && retry.json?.ok === true && retryRow?.status === 'sent' && retryRow?.attempts === 2 && hits >= 1 && retryAudit.c >= 1;
ok28 ? pass('SY-28', '通知', '死信重试成功', ['配置 imWebhookUrl 到本地接收端', '插入 failed 发件行', 'POST retry'], '状态 sent，接收端收到，审计记录', `配置=${say(cfg)}；重试=${say(retry)}；状态=${retryRow?.status} attempts=${retryRow?.attempts}；接收端命中=${hits}；审计=${retryAudit.c}`, [cfg.seq, retry.seq])
  : fail('SY-28', '通知', '死信重试成功', ['配置 imWebhookUrl', '插入 failed 行并 retry'], '状态 sent，审计记录', `配置=${say(cfg)}；重试=${say(retry)}；状态=${retryRow?.status}；接收端=${hits}；审计=${retryAudit.c}`, [cfg.seq, retry.seq]);

/* ---------- SY-29 死信丢弃 ---------- */
const insDead = dbRun("INSERT INTO notificationOutbox (channel, recipient, templateKey, payload, status, attempts, lastError, nextRetryAt, createdAt) VALUES ('email','陈晨','approval_todo','{}', 'failed', 3, '通道待接入', ?, ?)", now, now);
const deadId = Number(insDead.lastInsertRowid);
const discard = await admin.post(`/api/system/notification-outbox/${deadId}/discard`, {});
const deadRow = dbGet('SELECT status FROM notificationOutbox WHERE id = ?', deadId);
const deadAudit = dbGet("SELECT COUNT(*) AS c FROM systemAuditLogs WHERE action = 'discard_outbox' AND entityId = ?", String(deadId));
const ok29 = discard.status === 200 && deadRow?.status === 'dead' && deadAudit.c >= 1;
ok29 ? pass('SY-29', '通知', '死信丢弃', ['插入 failed 行', 'POST discard'], '状态 dead 保留，审计记录', `${say(discard)}；状态=${deadRow?.status}；审计=${deadAudit.c}`, [discard.seq])
  : fail('SY-29', '通知', '死信丢弃', ['插入 failed 行', 'POST discard'], '状态 dead 保留，审计记录', `${say(discard)}；状态=${deadRow?.status}`, [discard.seq]);
hook.close();
await admin.put('/api/config', { key: 'imWebhookUrl', value: '' });

/* ---------- 审计与事件覆盖 ---------- */
const requiredActions = ['create_user', 'update_user', 'reset_password', 'update_user_status', 'offboard_user', 'delete_user', 'create_role', 'update_role', 'delete_role', 'update_role_permissions', 'create_menu', 'update_menu', 'delete_menu', 'reorder_menus', 'update_flow', 'reset_flow', 'create_token', 'rotate_token', 'revoke_token', 'update_notification_template', 'retry_outbox', 'discard_outbox'];
const present = new Set(dbAll('SELECT DISTINCT action FROM systemAuditLogs').map((x) => x.action));
const missing = requiredActions.filter((a) => !present.has(a));
const actorTypes = dbAll('SELECT DISTINCT actorType FROM systemAuditLogs').map((x) => x.actorType);
const auditRequiredFields = dbGet("SELECT COUNT(*) AS c FROM systemAuditLogs WHERE requestId = '' OR ip = '' OR beforeJson IS NULL AND afterJson IS NULL");
missing.length === 0
  ? pass('AUD-01', '审计', '写操作审计覆盖（§8.2）', ['执行系统管理全量写操作后核对 action'], '22 个 action 全部出现', `全部出现；actorType=${actorTypes.join('/')}`, [])
  : fail('AUD-01', '审计', '写操作审计覆盖（§8.2）', ['核对系统管理写操作 action'], '22 个 action 全部出现', `缺失：${missing.join('、')}；actorType=${actorTypes.join('/')}`, []);

const evtTypes = dbAll("SELECT DISTINCT type FROM activityEvents WHERE type LIKE 'system.%' ORDER BY type").map((x) => x.type);
evtTypes.length >= 10
  ? pass('AUD-02', '审计', '活动事件同步写 system.*', ['核对 activityEvents'], 'system.* 事件齐全', `${evtTypes.length} 类：${evtTypes.slice(0, 12).join('、')}…`, [])
  : fail('AUD-02', '审计', '活动事件同步写 system.*', ['核对 activityEvents'], 'system.* 事件齐全', evtTypes.join('、'), []);

const mcp = dbGet("SELECT COUNT(*) AS c FROM mcpToolCalls WHERE actorType = 'token' AND tokenId IS NOT NULL AND toolName LIKE 'http:%'");
const mcpSample = dbGet("SELECT * FROM mcpToolCalls WHERE actorType = 'token' ORDER BY id DESC LIMIT 1");
mcp.c >= 1
  ? pass('AUD-03', '审计', 'MCP 令牌调用审计', ['Bearer 调用写/读接口后查 mcpToolCalls'], '记录身份、令牌、目标实体、结果', `${mcp.c} 行；样例 tool=${mcpSample.toolName} actor=${mcpSample.actor} tokenId=${mcpSample.tokenId} status=${mcpSample.status} http=${mcpSample.httpStatus}`, [])
  : fail('AUD-03', '审计', 'MCP 令牌调用审计', ['Bearer 调用后查 mcpToolCalls'], '有审计行', '无', []);

// 审计必含字段抽查
const auditSample = dbGet("SELECT * FROM systemAuditLogs WHERE action = 'create_user' ORDER BY id DESC LIMIT 1");
const fieldsOk = auditSample && auditSample.actor && auditSample.actorType && auditSample.entityType && auditSample.entityId !== '' && auditSample.requestId && auditSample.ip && auditSample.afterJson;
fieldsOk
  ? pass('AUD-04', '审计', '审计字段完整性', ['抽查 create_user 审计行'], '含 actorId/actorType/entityType/entityId/requestId/ip/beforeJson/afterJson', `actor=${auditSample.actor} actorId=${auditSample.actorId} actorType=${auditSample.actorType} entityId=${auditSample.entityId} requestId=${auditSample.requestId} ip=${auditSample.ip}`, [])
  : fail('AUD-04', '审计', '审计字段完整性', ['抽查 create_user 审计行'], '字段齐全', JSON.stringify(auditSample).slice(0, 300), []);

/* ---------- SY-39 旧需求评审迁移（无种子数据） ---------- */
blocked('SY-39', '迁移', '迁移后旧需求评审继续审批', ['检查种子库历史需求评审实例'], '存在迁移后的需求评审实例', '种子库无历史需求评审实例（仅 softwareRelease 1 条）', []);

fs.writeFileSync(RESULT_FILE, JSON.stringify(results, null, 2));
console.log(`\n完成 ${results.length} 条，PASS ${results.filter((x) => x.status === 'PASS').length} / FAIL ${results.filter((x) => x.status === 'FAIL').length} / BLOCKED ${results.filter((x) => x.status === 'BLOCKED').length}`);
process.exit(0);
