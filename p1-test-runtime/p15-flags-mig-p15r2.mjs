import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const CWD = '/workspace/pms-28ibeemc/p15-r2';
const RT = '/workspace/pms-28ibeemc/p1-test-runtime';
const SRC = `${RT}/data-p15r2`;
const DATA = `${RT}/data-p15r2-flags`;
const DATA_ROLLBACK = `${RT}/data-p15r2-rollback`;
const DATA_UPGRADE = `${RT}/data-p15r2-upgrade`;
const DB = `${DATA}/pms.db`;
const results = [];
const rec = (id, area, title, steps, expected, actual, status, note = '') => {
  results.push({ id, area, title, steps, expected, actual, status, note });
  console.log(`${status.padEnd(7)} ${id} ${actual}${note ? ` | ${note}` : ''}`);
};
const check = (id, area, title, steps, expected, actual, ok, note) => rec(id, area, title, steps, expected, actual, ok ? 'PASS' : 'FAIL', note);

const ro = (file) => { const d = new DatabaseSync(file, { readOnly: true }); return d; };
const q = (file, sql, ...x) => { const d = ro(file); try { return d.prepare(sql).all(...x); } finally { d.close(); } };
const one = (file, sql, ...x) => q(file, sql, ...x)[0] || null;
const run = (file, sql, ...x) => { const d = new DatabaseSync(file); try { return d.prepare(sql).run(...x); } finally { d.close(); } };
const checkpoint = (file) => { const d = new DatabaseSync(file); try { d.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } finally { d.close(); } };
const copyData = (src, dst) => {
  checkpoint(`${src}/pms.db`);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
};

class C {
  constructor(port) { this.port = port; this.c = new Map(); this.s = null; }
  async req(m, p, b) {
    const h = {};
    if (b !== undefined) h['content-type'] = 'application/json';
    if (this.c.size) h.cookie = [...this.c].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.s && m !== 'GET') h['x-pms-csrf'] = this.s;
    const r = await fetch(`http://127.0.0.1:${this.port}${p}`, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
    for (const raw of r.headers.getSetCookie()) { const [x] = raw.split(';'); const i = x.indexOf('='); if (i > 0) this.c.set(x.slice(0, i), x.slice(i + 1)); }
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
    if (j?.session?.csrfToken) this.s = j.session.csrfToken;
    const hs = r.headers.get('x-pms-csrf'); if (hs) this.s = hs;
    return { status: r.status, json: j, text: t };
  }
}
const code = (r) => r.json?.code || '';
const say = (r) => `${r.status}${code(r) ? ' ' + code(r) : ''}`;

let child = null;
async function start(port, dataDir, env = {}) {
  if (child) { child.kill('SIGTERM'); await new Promise((r) => { child.once('exit', r); setTimeout(r, 2000); }); }
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: CWD,
    env: { ...process.env, PMS_DATA_DIR: dataDir, PORT: String(port), PMS_P3_SCHEDULER: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume(); child.stderr.resume();
  for (let i = 0; i < 300; i += 1) {
    if (child.exitCode !== null) throw new Error(`server exit ${child.exitCode}`);
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) break; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return new C(port);
}
async function stop() {
  if (child) { child.kill('SIGTERM'); await new Promise((r) => { child.once('exit', r); setTimeout(r, 2000); }); }
  child = null;
}

/* ---------------- MG-01 迁移结构与种子 ---------------- */
copyData(SRC, DATA);
let admin = await start(3411, DATA);
const login = await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
if (login.status !== 200) throw new Error(`login ${login.status}`);
const chenEarly = new C(3411);
await chenEarly.req('POST', '/api/auth/login', { username: 'chenchen', password: 'Passw0rd@2026' });
const cols = q(DB, 'PRAGMA table_info(issues)').map((x) => x.name);
const needCols = ['ownerId', 'verifier', 'verifierId', 'verifiedAt', 'verifiedBy', 'closedAt', 'closedBy', 'closeReason', 'reopenedAt', 'reopenedBy', 'reopenReason', 'reopenCount', 'responseDueAt', 'resolveDueAt', 'firstResponseAt', 'slaStatus', 'slaPausedAt', 'lastSlaRemindAt', 'evidenceCount'];
const missingCols = needCols.filter((x) => !cols.includes(x));
const tables = q(DB, "SELECT name FROM sqlite_master WHERE type='table'").map((x) => x.name);
const indexes = q(DB, "SELECT name FROM sqlite_master WHERE type='index'").map((x) => x.name);
const meta = Object.fromEntries(q(DB, "SELECT key,value FROM schemaMeta WHERE key LIKE 'p1.5.%'").map((x) => [x.key, x.value]));
const inboxTpl = q(DB, "SELECT key,enabled FROM notificationTemplates WHERE channel='inbox' AND key LIKE 'issue.%'");
const emailTpl = q(DB, "SELECT key,enabled FROM notificationTemplates WHERE channel='email' AND key LIKE 'issue.%.email'");
const rolePerms = Object.fromEntries(q(DB, "SELECT key,permissions FROM systemRoles WHERE key IN ('admin','teamManager','tester','developer','guest')").map((x) => [x.key, JSON.parse(x.permissions || '[]')]));
const cfg = q(DB, "SELECT key,value FROM appConfig WHERE key LIKE 'issueSla%' OR key LIKE 'issueEvidence%'");
check('MG-01', '迁移', 'p1.5 迁移结构完整', ['PRAGMA/sqlite_master/schemaMeta'], '19 列、3 表、3 索引、4 schemaMeta、9+9 模板、角色权限码', `缺列=${missingCols.join(',') || '无'}; 表=${['issueEvidences', 'issueSlaReminders', 'workCalendarHolidays'].every((t) => tables.includes(t))}; 索引=${['idx_issue_evidences_issue', 'idx_issue_evidences_sha', 'ux_issue_sla_reminders'].every((t) => indexes.includes(t))}; meta=${Object.keys(meta).length}; inbox=${inboxTpl.length}; email=${emailTpl.length}; cfg=${cfg.length}`,
  missingCols.length === 0 && ['issueEvidences', 'issueSlaReminders', 'workCalendarHolidays'].every((t) => tables.includes(t)) && ['idx_issue_evidences_issue', 'idx_issue_evidences_sha', 'ux_issue_sla_reminders'].every((t) => indexes.includes(t)) && Object.keys(meta).length === 4 && inboxTpl.length === 9 && emailTpl.length === 9 && Number(meta['p1.5.issue']?.startsWith('2026.12')) === 1);
check('MG-02', '迁移', '权限码与邮件待接入', ['读取 systemRoles/notificationTemplates'], 'tester 有 verify/close/reopen；teamManager 只读（无写权限码）；developer/guest 有 view；email enabled=0', `tm=${rolePerms.teamManager?.filter((x) => x.startsWith('issue:')).join(',')}; dev=${rolePerms.developer?.filter((x) => x.startsWith('issue:')).join(',')}; email0=${emailTpl.filter((x) => Number(x.enabled) === 0).length}`,
  ['issue:verify', 'issue:close', 'issue:reopen'].every((p) => rolePerms.tester?.includes(p)) && ['issue:verify', 'issue:close', 'issue:reopen', 'issue:update'].every((p) => !rolePerms.teamManager?.includes(p)) && rolePerms.teamManager?.includes('issue:view') && rolePerms.developer?.includes('issue:view') && rolePerms.guest?.includes('issue:view') && emailTpl.every((x) => Number(x.enabled) === 0));
check('MG-03', '迁移', 'SLA/证据配置种子', ['读取 appConfig'], '四档响应/解决、80%、24x7 开关、证据四项上限（20 项）', `keys=${cfg.map((x) => x.key).join(',')}; calendar=${cfg.find((x) => x.key === 'issueSlaP0Calendar')?.value}`, cfg.length === 20 && cfg.some((x) => x.key === 'issueSlaP0Calendar' && String(x.value).replace(/"/g, '') === 'workday'));

/* ---------------- MG-04 回填 ---------------- */
const backfill = JSON.parse(meta['p1.5.backfill'] || '{}');
const issueTotal = Number(one(DB, 'SELECT COUNT(*) c FROM issues').c);
const noVerifier = Number(one(DB, "SELECT COUNT(*) c FROM issues WHERE COALESCE(verifier,'')=''").c);
const noSla = Number(one(DB, "SELECT COUNT(*) c FROM issues WHERE responseDueAt IS NULL OR resolveDueAt IS NULL").c);
const closedNoTime = Number(one(DB, "SELECT COUNT(*) c FROM issues WHERE status='closed' AND closedAt IS NULL").c);
check('MG-04', '迁移', '历史 Issue 回填验证人与 SLA', ['读取 p1.5.backfill 与 issues'], `issues=${issueTotal}；无验证人=0；无 SLA=0；closed 无 closedAt=0`, `backfill=${JSON.stringify(backfill)}; issues=${issueTotal}; noVerifier=${noVerifier}; noSla=${noSla}; closedNoTime=${closedNoTime}`, backfill.issues === issueTotal && noVerifier === 0 && noSla === 0 && closedNoTime === 0);
const evIssue = await chenEarly.req('POST', '/api/issues', { title: 'P15T-证据文件', description: '迁移证据文件校验', severity: 'P2', projectId: Number(one(DB, "SELECT id FROM projects WHERE code='P15T-MAIN'")?.id || 17), owner: '顾行' });
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63fcffff3f0300050001a5f645400000000049454e44ae426082', 'hex');
const upEv = await chenEarly.req('POST', `/api/issues/${evIssue.json?.issue?.id}/evidences`, { fileName: 'mig.png', kind: 'screenshot', data: png.toString('base64') });
const evCount = Number(one(DB, 'SELECT COUNT(*) c FROM issueEvidences').c);
const evMissing = q(DB, "SELECT storedName FROM issueEvidences").filter((x) => !fs.existsSync(path.join(DATA, 'uploads', x.storedName))).length;
check('MG-05', '迁移', '证据元数据与文件对齐', ['上传证据后校验 issueEvidences 与 uploads'], '证据行有记录、文件存在、evidenceCount 对齐', `upload=${say(upEv)}; 证据=${evCount}; 缺文件=${evMissing}; count=${one(DB, 'SELECT evidenceCount c FROM issues WHERE id=?', evIssue.json?.issue?.id)?.c}`, upEv.status === 201 && evCount >= 1 && evMissing === 0);

/* ---------------- MG-06 迁移幂等 ---------------- */
const snapshot = () => ({
  cols: q(DB, 'PRAGMA table_info(issues)').length,
  tables: Number(one(DB, "SELECT COUNT(*) c FROM sqlite_master WHERE type='table'").c),
  tpl: Number(one(DB, 'SELECT COUNT(*) c FROM notificationTemplates').c),
  perms: q(DB, 'SELECT key,permissions FROM systemRoles ORDER BY id').map((x) => `${x.key}:${x.permissions}`).join('|'),
  cfg: Number(one(DB, "SELECT COUNT(*) c FROM appConfig WHERE key LIKE 'issue%'").c),
  meta: q(DB, "SELECT key,value FROM schemaMeta WHERE key NOT LIKE '%.backfill' ORDER BY key").map((x) => `${x.key}=${x.value}`).join('|')
});
const s1 = snapshot();
await stop();
admin = await start(3411, DATA);
const s2 = snapshot();
check('MG-06', '迁移', '重复启动迁移幂等', ['同一数据目录启动两次并比对'], '列/表/模板/权限/配置/schemaMeta 完全一致', `before=${JSON.stringify(s1)}; after=${JSON.stringify(s2)}`, JSON.stringify(s1) === JSON.stringify(s2));

/* ---------------- MG-07 AUTOCLOSE 开关 ---------------- */
const chen = new C(3411);
await chen.req('POST', '/api/auth/login', { username: 'chenchen', password: 'Passw0rd@2026' });
const gu = new C(3411);
await gu.req('POST', '/api/auth/login', { username: 'guxing', password: 'Passw0rd@2026' });
const created = await chen.req('POST', '/api/issues', { title: 'P15T-AUTOCLOSE', description: '自动关闭开关', severity: 'P2', projectId: Number(one(DB, "SELECT id FROM projects WHERE code='P15T-MAIN'")?.id || 4), owner: '顾行' });
const issueId = created.json?.issue?.id;
await gu.req('POST', `/api/issues/${issueId}/transition`, { action: 'start' });
await gu.req('POST', `/api/issues/${issueId}/transition`, { action: 'resolve', resolution: '已修复' });
const verifier = created.json?.issue?.verifier;
const vc = new C(3411);
await vc.req('POST', '/api/auth/login', { username: verifier === '谭静' ? 'tanjing' : 'chenchen', password: 'Passw0rd@2026' });
const verified = await vc.req('POST', `/api/issues/${issueId}/transition`, { action: 'verify' });
const fourDaysAgo = new Date(Date.now() - 4 * 86400000).toISOString();
run(DB, 'UPDATE issues SET verifiedAt=? WHERE id=?', fourDaysAgo, issueId);
process.env.PMS_DATA_DIR = DATA;
const svc = await import('../p15-r2/server/issue-service.js');
fs.writeFileSync(`${DATA}/p15-flags.json`, JSON.stringify({ PMS_P15_AUTOCLOSE: false }));
svc.scanIssueSla(new Date());
const stillVerified = one(DB, 'SELECT status FROM issues WHERE id=?', issueId)?.status;
fs.rmSync(`${DATA}/p15-flags.json`, { force: true });
svc.scanIssueSla(new Date());
const afterOn = one(DB, 'SELECT status FROM issues WHERE id=?', issueId)?.status;
check('MG-07', '开关', 'PMS_P15_AUTOCLOSE=0 不自动关闭，开启后关闭', ['verified 回拨 4 工作日', '先关后开扫描'], '关闭时 verified；开启后 closed', `verify=${say(verified)}; OFF=${stillVerified}; ON=${afterOn}`, verified.status === 200 && stillVerified === 'verified' && afterOn === 'closed');

/* ---------------- MG-08 回滚脚本 ---------------- */
copyData(DATA, DATA_ROLLBACK);
const rb = spawnSync(process.execPath, ['scripts/rollback-p15.mjs'], { cwd: CWD, env: { ...process.env, PMS_DATA_DIR: DATA_ROLLBACK }, encoding: 'utf8' });
const exportsDir = `${DATA_ROLLBACK}/exports`;
const exportFile = fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir).find((x) => x.startsWith('p15-rollback-')) : null;
const flagFile = `${DATA_ROLLBACK}/p15-flags.json`;
const flags = fs.existsSync(flagFile) ? JSON.parse(fs.readFileSync(flagFile, 'utf8')) : {};
const exportJson = exportFile ? JSON.parse(fs.readFileSync(path.join(exportsDir, exportFile), 'utf8')) : {};
check('MG-08', '回滚', 'rollback-p15 导出六态/证据/提醒并写开关', ['node scripts/rollback-p15.mjs'], '退出码 0；导出 JSON 含 issues/evidences/reminders/schemaMeta；四个开关 false', `exit=${rb.status}; export=${exportFile}; issues=${exportJson.issues?.length}; evidences=${exportJson.evidences?.length}; reminders=${exportJson.reminders?.length}; flags=${JSON.stringify(flags)}`,
  rb.status === 0 && Boolean(exportFile) && Array.isArray(exportJson.issues) && flags.PMS_P15_ISSUE === false && flags.PMS_P15_SLA === false && flags.PMS_P15_IM === false && flags.PMS_P15_AUTOCLOSE === false);

/* ---------------- MG-09 回滚后旧四态可用 ---------------- */
await stop();
admin = await start(3412, DATA_ROLLBACK);
const login2 = await admin.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
const old = await admin.req('POST', '/api/issues', { title: 'P15T-旧四态', description: '回滚后旧 PATCH', severity: 'P3', projectId: 1, owner: '林一' });
const oid = old.json?.issue?.id;
const t404 = await admin.req('POST', `/api/issues/${oid}/transition`, { action: 'start' });
const listOk = await admin.req('GET', '/api/issues');
const p1 = await admin.req('PATCH', `/api/issues/${oid}`, { status: 'in_progress' });
const p2 = await admin.req('PATCH', `/api/issues/${oid}`, { status: 'resolved', resolution: '旧流程解决' });
const p3 = await admin.req('PATCH', `/api/issues/${oid}`, { status: 'closed', resolution: '旧流程关闭' });
const detail = await admin.req('GET', `/api/issues/${oid}`);
check('MG-09', '回滚', 'PMS_P15_ISSUE=0：transition 404，旧 PATCH 四态可用', ['回滚后创建 Issue', 'transition', 'PATCH open→in_progress→resolved→closed'], 'transition 404；列表 200；旧 PATCH 全部 200 且 closed；sla=not_applicable', `create=${say(old)}; transition=${say(t404)}; list=${listOk.status}; patch=${say(p1)}/${say(p2)}/${say(p3)}; status=${detail.json?.issue?.status}; sla=${detail.json?.sla?.status}`,
  old.status === 201 && t404.status === 404 && listOk.status === 200 && [p1, p2, p3].every((x) => x.status === 200) && detail.json?.issue?.status === 'closed' && detail.json?.sla?.status === 'not_applicable');

/* ---------------- MG-10 回滚 --export-only ---------------- */
const DATA_EXPORT = `${RT}/data-p15r2-export-only`;
copyData(SRC, DATA_EXPORT);
fs.rmSync(`${DATA_EXPORT}/p15-flags.json`, { force: true });
const rb2 = spawnSync(process.execPath, ['scripts/rollback-p15.mjs', '--export-only'], { cwd: CWD, env: { ...process.env, PMS_DATA_DIR: DATA_EXPORT }, encoding: 'utf8' });
check('MG-10', '回滚', '--export-only 不写开关', ['rollback-p15 --export-only'], '退出码 0；导出文件存在；无 p15-flags.json', `exit=${rb2.status}; export=${fs.existsSync(`${DATA_EXPORT}/exports`)}; flags=${fs.existsSync(`${DATA_EXPORT}/p15-flags.json`)}`, rb2.status === 0 && fs.existsSync(`${DATA_EXPORT}/exports`) && !fs.existsSync(`${DATA_EXPORT}/p15-flags.json`));

/* ---------------- MG-11 从 P5 库升级 ---------------- */
if (fs.existsSync(`${RT}/data-p5base/pms.db`)) {
  const preIssues = Number(one(`${RT}/data-p5base/pms.db`, 'SELECT COUNT(*) c FROM issues').c);
  copyData(`${RT}/data-p5base`, DATA_UPGRADE);
  await stop();
  const up = await start(3413, DATA_UPGRADE);
  const adminPwFile = `${DATA_UPGRADE}/initial-credentials-admin.txt`;
  const initialPw = fs.existsSync(adminPwFile)
    ? (fs.readFileSync(adminPwFile, 'utf8').match(/初始密码[：:]\s*(\S+)/) || [])[1]
    : null;
  let upLogin = await up.req('POST', '/api/auth/login', { username: 'admin', password: initialPw || 'Admin@12345' });
  if (upLogin.status === 401) upLogin = await up.req('POST', '/api/auth/login', { username: 'admin', password: 'Admin@12345' });
  if (upLogin.status === 200 && upLogin.json?.user?.mustChangePassword) {
    upLogin = await up.req('POST', '/api/auth/change-password', { currentPassword: initialPw, newPassword: 'Admin@12345' });
  }
  const upCols = q(`${DATA_UPGRADE}/pms.db`, 'PRAGMA table_info(issues)').map((x) => x.name);
  const upMeta = Object.fromEntries(q(`${DATA_UPGRADE}/pms.db`, "SELECT key,value FROM schemaMeta WHERE key LIKE 'p1.5.%'").map((x) => [x.key, x.value]));
  const upIssues = Number(one(`${DATA_UPGRADE}/pms.db`, 'SELECT COUNT(*) c FROM issues').c);
  const upNoVerifier = Number(one(`${DATA_UPGRADE}/pms.db`, "SELECT COUNT(*) c FROM issues WHERE COALESCE(verifier,'')=''").c);
  const upNoSla = Number(one(`${DATA_UPGRADE}/pms.db`, 'SELECT COUNT(*) c FROM issues WHERE responseDueAt IS NULL OR resolveDueAt IS NULL').c);
  const upList = await up.req('GET', '/api/issues');
  const upBackfill = JSON.parse(upMeta['p1.5.backfill'] || '{}');
  check('MG-11', '迁移', 'P5 旧库升级到 P1.5', ['P5 基线库（无 p1.5）启动 P1.5'], '补齐列/schemaMeta；历史 Issue 回填验证人与 SLA；列表可打开', `login=${upLogin.status}(mustChange=${upLogin.json?.user?.mustChangePassword}); 缺列=${needCols.filter((x) => !upCols.includes(x)).length}; meta=${Object.keys(upMeta).length}; issues=${preIssues}→${upIssues}; 无验证人=${upNoVerifier}; 无SLA=${upNoSla}; backfill.issues=${upBackfill.issues}; list=${upList.status}/${upList.json?.issues?.length}`,
    upLogin.status === 200 && needCols.every((x) => upCols.includes(x)) && Object.keys(upMeta).length === 4 && preIssues === upIssues && upNoVerifier === 0 && upNoSla === 0 && upBackfill.issues === upIssues && upList.status === 200 && upList.json?.issues?.length === upIssues);
} else {
  rec('MG-11', '迁移', 'P5 旧库升级到 P1.5', ['P5 基线库'], '可执行', '缺少 data-p5base 基线库', 'BLOCKED');
}

await stop();
fs.writeFileSync(`${RT}/results-p15-flags.json`, JSON.stringify(results, null, 2));
console.log(`\n完成 ${results.length} 条，PASS ${results.filter((x) => x.status === 'PASS').length} / FAIL ${results.filter((x) => x.status === 'FAIL').length} / BLOCKED ${results.filter((x) => x.status === 'BLOCKED').length}`);
