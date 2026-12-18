import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toDateStr } from '../server/date.js';
import { p5Flag, p5GateMode } from '../server/p5-flags.js';
import {
  assertArtifactFileName,
  sanitizeFileName,
  storedRelativePath,
  verifyArtifactSignature
} from '../server/artifact-storage.js';

/**
 * P5a 制品与发布（契约 pms-p5-contract）：
 * - 制品：流式上传、SHA-256、客户端哈希、类型/平台白名单、配额、签名、校验隔离、软删/硬删、下载；
 * - 发布：创建/提交/审批回写/部署/放量/暂停/恢复/撤回/回滚、审批冻结上限、通道指针；
 * - 门禁：completed / in_progress / planning / aborted、验收未过、结项 error、无项目、override 条件；
 * - 开关与回滚：PMS_P5_ARTIFACT/RELEASE/APPROVAL、rollback-p5 导出与灰度中拦截；
 * - 迁移：schemaMeta、四表、配置、upgradePublish 三节点、权限，重启幂等。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PMS_P5_TEST_PORT || 3404);
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p5-'));
const NOW = new Date();
const ISO = NOW.toISOString();
const TODAY = toDateStr(NOW);

let child = null;
let adminPassword = '';
const cookies = new Map();
let csrfToken = '';

const ids = {};
const credentials = new Map();
const passwordCache = new Map();

function cookieHeader() {
  return [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

function storeCookies(response) {
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = raw.split(';')[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!value) cookies.delete(name);
    else cookies.set(name, value);
  }
  const csrf = cookies.get('pms_csrf');
  if (csrf) csrfToken = csrf;
}

async function request(pathname, { method = 'GET', body, csrf = true, headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookies.size) headers.cookie = cookieHeader();
  if (csrf && !['GET', 'HEAD'].includes(method) && csrfToken) headers['x-pms-csrf'] = csrfToken;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  storeCookies(response);
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json, headers: response.headers };
}

const api = (pathname, options) => request(pathname, options);

/** 流式上传用：multipart 不设 content-type，交给 fetch 生成 boundary */
async function uploadMultipart(pathname, { fields = {}, fileName, content, headers: extra = {} } = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && value !== '') form.append(key, String(value));
  }
  form.append('file', new Blob([content], { type: 'application/octet-stream' }), fileName);
  const headers = { ...extra };
  if (cookies.size) headers.cookie = cookieHeader();
  if (csrfToken) headers['x-pms-csrf'] = csrfToken;
  const response = await fetch(`${BASE}${pathname}`, { method: 'POST', headers, body: form });
  storeCookies(response);
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json, headers: response.headers };
}

function parseAdminPassword(file) {
  const content = fs.readFileSync(file, 'utf8');
  const matched = content.match(/初始密码[：:]\s*(\S+)/);
  if (!matched) throw new Error('未能解析管理员初始密码');
  return matched[1];
}

function seededCredentials() {
  const file = path.join(DATA_DIR, 'initial-credentials.csv');
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const map = new Map();
  for (const line of lines) {
    const matched = line.match(/^"([^"]*)","([^"]*)","([^"]*)"/);
    if (matched) map.set(matched[1], { username: matched[2], password: matched[3] });
  }
  return map;
}

async function loginAs(username, password) {
  // 已改过一次密码就用缓存值，避免每次重启都先用旧密码试错触发 IP 级登录限流
  password = passwordCache.get(username) || password;
  const attempt = async (pwd) => {
    const response = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: pwd })
    });
    const json = await response.json().catch(() => null);
    storeCookies(response);
    return { response, json, pwd };
  };
  let result = await attempt(password);
  if (result.response.status !== 200) result = await attempt(`${password}z`);
  assert.equal(result.response.status, 200, `登录失败：${username} ${JSON.stringify(result.json)}`);
  let effective = result.pwd;
  if (result.json.user.mustChangePassword) {
    const next = `${effective}z`;
    const changed = await api('/api/auth/change-password', {
      method: 'POST',
      body: { currentPassword: effective, newPassword: next }
    });
    assert.equal(changed.status, 200, `首登改密失败：${username}`);
    effective = next;
  }
  passwordCache.set(username, effective);
  return effective;
}

async function withUser(name, run) {
  const fresh = seededCredentials().get(name);
  const cached = passwordCache.get(name);
  if (!fresh && !cached) throw new Error(`缺少账号 ${name} 的凭据`);
  const snapshot = { cookies: new Map(cookies), csrf: csrfToken };
  try {
    cookies.clear();
    csrfToken = '';
    await loginAs(fresh?.username || name, cached || fresh?.password);
    return await run();
  } finally {
    cookies.clear();
    for (const [key, value] of snapshot.cookies) cookies.set(key, value);
    csrfToken = snapshot.csrf;
  }
}

async function querySql(sql) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  const file = path.join(DATA_DIR, 'pms.db');
  if (DatabaseSync) {
    const conn = new DatabaseSync(file, { readOnly: true });
    try {
      return conn.prepare(sql).all();
    } finally {
      conn.close();
    }
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(file);
  try {
    return conn.all(sql);
  } finally {
    conn.close();
  }
}

async function execSql(sql) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  const file = path.join(DATA_DIR, 'pms.db');
  if (DatabaseSync) {
    const conn = new DatabaseSync(file);
    try {
      conn.exec('PRAGMA busy_timeout = 5000;');
      conn.exec(sql);
    } finally {
      conn.close();
    }
    return;
  }
  const wasm = (await import('node-sqlite3-wasm')).default;
  const conn = new wasm.Database(file);
  try {
    conn.exec(sql);
  } finally {
    conn.close();
  }
}

async function waitForHealth(timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`服务提前退出（code=${child.exitCode}）`);
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {
      /* 启动中 */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('等待服务启动超时');
}

function spawnServer(extraEnv = {}) {
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PMS_DATA_DIR: DATA_DIR,
      PMS_AUTH_MODE: 'session',
      PMS_TRUSTED_CIDRS: '',
      PMS_INITIAL_PASSWORD_MODE: 'random',
      PMS_APPROVAL_SCAN_MS: '3600000',
      PMS_P3_SCHEDULER: '0',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.resume();
  child.stderr.resume();
}

async function restartServer(extraEnv = {}) {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  spawnServer(extraEnv);
  await waitForHealth();
}

/* ------------------------------ 单元 ------------------------------ */

test('P5-U1：路径规范化、文件名清洗与类型白名单', () => {
  assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFileName('..\\..\\win.exe'), 'win.exe');
  assert.equal(sanitizeFileName('pms 安装包.exe'), 'pms 安装包.exe');
  assert.equal(
    storedRelativePath({ softwareId: 2, versionId: 3, platform: 'windows-x64', sha256: 'a'.repeat(64), extension: 'exe' }),
    `2/3/windows-x64/${'a'.repeat(64)}.exe`
  );
  assert.equal(assertArtifactFileName('installer', 'pms.exe'), 'exe');
  assert.throws(() => assertArtifactFileName('manifest', 'pms.exe'), /仅支持/);
  assert.equal(sanitizeFileName(''), 'artifact');
});

test('P5-U2：RSA 签名对原始字节验签，篡改与未知密钥失败', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const data = Buffer.from('P5 制品签名内容');
  const file = path.join(os.tmpdir(), `p5-sign-${Date.now()}.bin`);
  fs.writeFileSync(file, data);
  const signature = crypto.sign('RSA-SHA256', data, privateKey).toString('base64');
  const publicKeys = JSON.stringify({ test: publicKey.export({ type: 'spki', format: 'pem' }) });
  const ok = await verifyArtifactSignature({
    filePath: file,
    sizeBytes: data.length,
    signature,
    signatureAlgo: 'rsa-sha256',
    signerKeyId: 'test',
    publicKeys
  });
  assert.equal(ok.ok, true);
  fs.writeFileSync(file, Buffer.from('被篡改的内容'));
  const bad = await verifyArtifactSignature({
    filePath: file,
    sizeBytes: data.length,
    signature,
    signatureAlgo: 'rsa-sha256',
    signerKeyId: 'test',
    publicKeys
  });
  assert.equal(bad.ok, false);
  const unknown = await verifyArtifactSignature({
    filePath: file,
    sizeBytes: data.length,
    signature,
    signatureAlgo: 'rsa-sha256',
    signerKeyId: 'missing',
    publicKeys
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, 'key');
  fs.rmSync(file, { force: true });
});

test('P5-U3：开关环境变量优先且 artifact/artifacts 兼容', () => {
  const before = process.env.PMS_P5_ARTIFACT;
  process.env.PMS_P5_ARTIFACT = '0';
  assert.equal(p5Flag('artifact'), false);
  delete process.env.PMS_P5_ARTIFACT;
  process.env.PMS_P5_ARTIFACTS = '0';
  assert.equal(p5Flag('artifacts'), false);
  if (before === undefined) delete process.env.PMS_P5_ARTIFACT;
  else process.env.PMS_P5_ARTIFACT = before;
  delete process.env.PMS_P5_ARTIFACTS;
  assert.equal(p5Flag('release'), true);
});

test('P5-U3b：门禁模式缺省为 override（仅告警），严格模式必须显式配置', () => {
  const before = process.env.PMS_P5_GATE;
  delete process.env.PMS_P5_GATE;
  assert.equal(p5GateMode(), 'override', '未配置 PMS_P5_GATE 时默认应为告警模式');
  process.env.PMS_P5_GATE = 'strict';
  assert.equal(p5GateMode(), 'strict');
  process.env.PMS_P5_GATE = 'bogus';
  assert.equal(p5GateMode(), 'override', '未知取值回落告警模式，不能意外变成严格');
  if (before === undefined) delete process.env.PMS_P5_GATE;
  else process.env.PMS_P5_GATE = before;
});

test('P5-G1：旧库放宽 upgradeRequireProject 默认值写系统审计', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-p5-g1-'));
  const script = `
    const { db } = await import('./server/db.js');
    const { relaxProjectGateDefault } = await import('./server/p5-migration.js');
    db.prepare("UPDATE appConfig SET value = '1' WHERE key = 'upgradeRequireProject'").run();
    db.prepare("DELETE FROM schemaMeta WHERE key = 'p5.gate.projectDefault'").run();
    relaxProjectGateDefault();
    const value = db.prepare("SELECT value FROM appConfig WHERE key = 'upgradeRequireProject'").get().value;
    const audit = db.prepare("SELECT action, beforeJson, afterJson FROM systemAuditLogs WHERE action = 'config.p5.gate.project_default.relax' ORDER BY id DESC LIMIT 1").get();
    console.log('RESULT:' + JSON.stringify({ value, audit: audit || null }));
  `;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT,
    env: { ...process.env, PMS_DATA_DIR: dir },
    encoding: 'utf8'
  });
  const line = output
    .split('\n')
    .reverse()
    .find((item) => item.startsWith('RESULT:'));
  assert.ok(line, `子进程没有输出结果：${output}`);
  const result = JSON.parse(line.slice('RESULT:'.length));
  assert.equal(result.value, '0', '旧默认 1 应一次性放宽为 0');
  assert.ok(result.audit, '放宽默认值必须写系统审计');
  assert.equal(JSON.parse(result.audit.beforeJson).upgradeRequireProject, '1');
  assert.equal(JSON.parse(result.audit.afterJson).upgradeRequireProject, '0');
  fs.rmSync(dir, { recursive: true, force: true });
});

/* ------------------------------ 准备 ------------------------------ */

async function createSoftware(name, version) {
  const created = await api('/api/software', {
    method: 'POST',
    body: { name, currentVersion: version, status: 'published', owner: '罗川' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const detail = created.json.software;
  return { softwareId: detail.id, versionId: detail.versions[0].id, version: detail.versions[0].version };
}

async function insertProject({ code, name, status, leafProgress, leafCount = 1 }) {
  await execSql(`
    INSERT INTO projects (code, name, description, goal, owner, status, priority, createdAt, updatedAt)
    VALUES ('${code}', '${name}', '', '', '罗川', '${status}', 'P2', '${ISO}', '${ISO}');
  `);
  const projectId = Number((await querySql(`SELECT id FROM projects WHERE code = '${code}'`))[0].id);
  for (let index = 0; index < leafCount; index += 1) {
    await execSql(`
      INSERT INTO tasks (projectId, title, assignee, priority, estimateDays, progress, confirmedProgress, status, sortOrder, createdAt, updatedAt)
      VALUES (${projectId}, '${name}-任务${index + 1}', '陈晨', 'P2', 1, ${leafProgress}, ${leafProgress}, '${leafProgress >= 100 ? 'done' : 'doing'}', ${index + 1}, '${ISO}', '${ISO}');
    `);
  }
  const taskIds = (await querySql(`SELECT id FROM tasks WHERE projectId = ${projectId} ORDER BY id`)).map((row) =>
    Number(row.id)
  );
  return { projectId, taskIds };
}

async function linkVersionProject(versionId, projectId) {
  await execSql(`UPDATE softwareVersions SET projectId = ${projectId} WHERE id = ${versionId}`);
}

async function approveUpgradeInstance(instanceId, approver = '罗川') {
  return withUser(approver, async () => {
    for (let round = 0; round < 3; round += 1) {
      const detail = await api(`/api/approvals/${instanceId}`);
      if (detail.status !== 200) return detail;
      if (detail.json.instance.status !== 'running') return detail;
      const node = (detail.json.nodes || []).find((item) => item.status === 'pending' && item.nodeType !== 'notify');
      if (!node) return detail;
      // 节点行的 checklist 由审批引擎快照在流程定义里，实例节点固定为空，这里取定义逐项确认
      const stepRow = await querySql(
        `SELECT checklist FROM approvalFlowSteps WHERE flowKey = 'upgradePublish' AND stepKey = '${node.stepKey}'`
      );
      const checklist = JSON.parse(stepRow[0]?.checklist || '[]');
      const approved = await api(`/api/approvals/${instanceId}/approve`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `p5-approve-${instanceId}-${node.id}-${Date.now()}` },
        body: { nodeId: node.id, note: 'P5 测试审批通过', checklist }
      });
      if (approved.status !== 200) return approved;
    }
    return null;
  });
}

async function createRelease(body) {
  return api('/api/upgrade/releases', { method: 'POST', body });
}

/* ------------------------------ P5b 设备侧辅助 ------------------------------ */

async function deviceRequest(pathname, { method = 'GET', token, body, range } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (range) headers.range = range;
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }
  return { status: response.status, json, headers: response.headers };
}

function bucketOf(deviceKey, releaseId) {
  return Number(BigInt(`0x${crypto.createHash('sha256').update(`${deviceKey}:${releaseId}`).digest('hex')}`) % 100n);
}

async function seedDevice({
  deviceKey,
  softwareId = ids.softwareId,
  channel = 'stable',
  platform = 'windows-x64',
  currentVersion = '',
  lastSeenAt = null,
  status = 'active'
}) {
  await execSql(
    `INSERT INTO upgradeDevices
      (softwareId, deviceKey, name, platform, arch, osVersion, channel, status, currentVersion, lastSeenAt, createdAt, updatedAt)
     VALUES (${softwareId}, '${deviceKey}', '${deviceKey}', '${platform}', 'x64', '', '${channel}', '${status}',
             '${currentVersion}', ${lastSeenAt ? `'${lastSeenAt}'` : 'NULL'}, '${ISO}', '${ISO}')`
  );
  const id = Number((await querySql(`SELECT id FROM upgradeDevices WHERE deviceKey = '${deviceKey}'`))[0].id);
  const token = `pmsd_${id}_${crypto.randomBytes(18).toString('base64url')}`;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  await execSql(
    `INSERT INTO upgradeDeviceTokens
      (deviceId, kind, tokenHash, tokenPrefix, label, status, expiresAt, createdBy, createdAt, updatedAt)
     VALUES (${id}, 'access', '${hash}', '${token.slice(0, 8)}', 'test', 'active',
             '${new Date(Date.now() + 30 * 86400000).toISOString()}', 'test', '${ISO}', '${ISO}')`
  );
  return { id, token };
}

async function seedDeployment({ releaseId, deviceId, artifactId = ids.artifactSigned, status = 'offered', attempt = 1, errorCode = '' }) {
  await execSql(
    `INSERT INTO upgradeDeployments
      (releaseId, deviceId, attempt, fromVersion, toVersion, artifactId, bucket, status, errorCode, createdAt, updatedAt)
     VALUES (${releaseId}, ${deviceId}, ${attempt}, '', '1.0.0', ${artifactId}, 0, '${status}', '${errorCode}', '${ISO}', '${ISO}')`
  );
  return Number(
    (await querySql(`SELECT id FROM upgradeDeployments WHERE releaseId = ${releaseId} AND deviceId = ${deviceId} AND attempt = ${attempt}`))[0].id
  );
}

async function seedRelease({
  code,
  channel,
  rolloutPercent = 100,
  strategy = 'percentage',
  rolloutConfig = {},
  platform = 'windows-x64',
  artifactId = ids.artifactSigned
}) {
  await execSql(
    `INSERT INTO upgradeReleases
      (code, softwareId, versionId, artifactId, platform, channel, kind, allowDowngrade, strategy, rolloutConfig,
       rolloutPercent, approvedMaxPercent, status, mandatory, minVersion, releaseNotes, approvalSnapshot,
       createdBy, createdAt, updatedAt)
     VALUES ('${code}', ${ids.softwareId}, ${ids.versionId}, ${artifactId}, '${platform}', '${channel}',
             'normal', 0, '${strategy}', '${JSON.stringify(rolloutConfig).replace(/'/g, "''")}',
             ${rolloutPercent}, 100, 'deploying', 0, '', '', '{}', 'admin', '${ISO}', '${ISO}')`
  );
  return Number((await querySql(`SELECT id FROM upgradeReleases WHERE code = '${code}'`))[0].id);
}

test.before(async () => {
  spawnServer();
  await waitForHealth();
  adminPassword = parseAdminPassword(path.join(DATA_DIR, 'initial-credentials-admin.txt'));
  await loginAs('admin', adminPassword);

  await insertProject({ code: 'P5-PROJ-DONE', name: 'P5 已完成项目', status: 'completed', leafProgress: 100 });
  await insertProject({ code: 'P5-PROJ-READY', name: 'P5 全验收只差结项', status: 'in_progress', leafProgress: 100 });
  await insertProject({ code: 'P5-PROJ-UNFIN', name: 'P5 任务未完成', status: 'in_progress', leafProgress: 50 });
  await insertProject({ code: 'P5-PROJ-PLAN', name: 'P5 规划中项目', status: 'planning', leafProgress: 0 });
  await insertProject({ code: 'P5-PROJ-ABORT', name: 'P5 已中止项目', status: 'aborted', leafProgress: 100 });
  ids.projects = {
    done: Number((await querySql("SELECT id FROM projects WHERE code = 'P5-PROJ-DONE'"))[0].id),
    ready: Number((await querySql("SELECT id FROM projects WHERE code = 'P5-PROJ-READY'"))[0].id),
    unfinished: Number((await querySql("SELECT id FROM projects WHERE code = 'P5-PROJ-UNFIN'"))[0].id),
    planning: Number((await querySql("SELECT id FROM projects WHERE code = 'P5-PROJ-PLAN'"))[0].id),
    aborted: Number((await querySql("SELECT id FROM projects WHERE code = 'P5-PROJ-ABORT'"))[0].id)
  };
  const unfinishedTask = Number(
    (await querySql(`SELECT id FROM tasks WHERE projectId = ${ids.projects.unfinished} LIMIT 1`))[0].id
  );
  ids.unfinishedTask = unfinishedTask;

  const software = await createSoftware('P5 测试上位机', '1.0.0');
  ids.softwareId = software.softwareId;
  ids.versionId = software.versionId;
  await linkVersionProject(ids.versionId, ids.projects.done);

  // 第二个版本用于回滚目标
  const version2 = await api(`/api/software/${ids.softwareId}/versions`, {
    method: 'POST',
    body: { version: '0.9.0', releaseDate: TODAY, notes: 'P5 回滚基线', operator: '罗川' }
  });
  assert.equal(version2.status, 201, JSON.stringify(version2.json));
  const rows = await querySql(
    `SELECT id FROM softwareVersions WHERE softwareId = ${ids.softwareId} AND version = '0.9.0'`
  );
  ids.versionOld = Number(rows[0].id);
  await execSql(`UPDATE softwareVersions SET status = 'released' WHERE id = ${ids.versionOld}`);
  await linkVersionProject(ids.versionOld, ids.projects.done);
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
});

/* ------------------------------ 迁移 ------------------------------ */

test('P5-M1：迁移落盘、核心表、配置、三节点审批流与权限', async () => {
  const meta = await querySql("SELECT key, value FROM schemaMeta WHERE key LIKE 'p5.%' ORDER BY key");
  assert.deepEqual(
    meta.map((row) => row.key),
    ['p5.artifacts', 'p5.device', 'p5.gate.projectDefault', 'p5.release', 'p5.rollout']
  );
  const tables = await querySql(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('softwareArtifacts','upgradeReleases','upgradeChannelVersions','upgradeEvents')"
  );
  assert.equal(tables.length, 4);
  const flow = await querySql("SELECT enabled, version FROM approvalFlows WHERE flowKey = 'upgradePublish'");
  assert.equal(flow[0].enabled, 1);
  const steps = await querySql(
    "SELECT stepKey, nodeType FROM approvalFlowSteps WHERE flowKey = 'upgradePublish' ORDER BY sequence"
  );
  assert.deepEqual(steps.map((row) => row.stepKey), ['release_owner', 'qa_review', 'release_manager']);
  assert.equal(steps[0].nodeType, 'notify');
  const config = await querySql("SELECT value FROM appConfig WHERE key = 'artifactSignatureMode'");
  assert.equal(config[0].value, 'optional');
  const role = await querySql("SELECT permissions FROM systemRoles WHERE key = 'teamManager'");
  const permissions = JSON.parse(role[0].permissions);
  for (const key of ['upgrade:view', 'upgrade:artifact', 'upgrade:release', 'upgrade:rollback', 'upgrade:override_gate']) {
    assert.ok(permissions.includes(key), `teamManager 缺少 ${key}`);
  }
});

/* ------------------------------ 制品 ------------------------------ */

test('P5-A1：上传 → 列表 → 下载 → 校验（SHA-256 与 ETag）', async () => {
  const content = Buffer.from('P5-INSTALLER-BYTES-1');
  const sha = crypto.createHash('sha256').update(content).digest('hex');
  const uploaded = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'windows-x64', artifactType: 'installer' },
    fileName: 'pms-setup.exe',
    content
  });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.json));
  assert.equal(uploaded.json.artifact.sha256, sha);
  assert.equal(uploaded.json.artifact.status, 'ready');
  ids.artifactMain = uploaded.json.artifact.id;
  const filePath = path.join(
    DATA_DIR,
    'artifacts',
    String(ids.softwareId),
    String(ids.versionId),
    'windows-x64',
    `${sha}.exe`
  );
  assert.ok(fs.existsSync(filePath), '制品应落盘到 data/artifacts');

  const list = await api(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`);
  assert.equal(list.status, 200);
  assert.ok(list.json.artifacts.some((item) => item.id === ids.artifactMain));
  assert.equal(list.json.quota.softwareId, ids.softwareId);

  const download = await fetch(`${BASE}/api/artifacts/${ids.artifactMain}/download`, {
    headers: { cookie: cookieHeader() }
  });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('x-checksum-sha256'), sha);
  assert.equal(download.headers.get('etag'), `"${sha}"`);
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.equal(bytes.toString(), content.toString());

  const verified = await api(`/api/artifacts/${ids.artifactMain}/verify`, { method: 'POST', body: {} });
  assert.equal(verified.status, 200, JSON.stringify(verified.json));
  assert.ok(verified.json.artifact.verifiedAt);
});

test('P5-A2：客户端哈希不一致、重复、平台/类型白名单', async () => {
  const content = Buffer.from('P5-INSTALLER-BYTES-2');
  const wrong = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: {
      platform: 'windows-x64',
      artifactType: 'installer',
      clientSha256: 'f'.repeat(64)
    },
    fileName: 'pms-setup.exe',
    content
  });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.json.code, 'ARTIFACT_CHECKSUM_MISMATCH');

  const duplicate = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'windows-x64', artifactType: 'installer' },
    fileName: 'pms-setup.exe',
    content
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.code, 'ARTIFACT_EXISTS');

  const badPlatform = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'solaris-sparc', artifactType: 'installer' },
    fileName: 'pms-setup.exe',
    content
  });
  assert.equal(badPlatform.status, 400);
  assert.equal(badPlatform.json.code, 'PLATFORM_INVALID');

  const badExt = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'windows-x86', artifactType: 'installer' },
    fileName: 'pms-setup.zip',
    content
  });
  assert.equal(badExt.status, 400);
  assert.equal(badExt.json.code, 'ARTIFACT_TYPE_INVALID');
});

test('P5-A3：签名 required 强制、RSA 验签通过与校验接口', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  await execSql(
    `UPDATE appConfig SET value = 'required' WHERE key = 'artifactSignatureMode';
     UPDATE appConfig SET value = '${JSON.stringify({ test: pem }).replace(/'/g, "''")}' WHERE key = 'artifactSigningPublicKeys';`
  );
  const content = Buffer.from('P5-SIGNED-PATCH');
  const unsigned = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'windows-x64', artifactType: 'patch' },
    fileName: 'pms-hot.patch',
    content
  });
  assert.equal(unsigned.status, 400);
  assert.equal(unsigned.json.code, 'ARTIFACT_SIGNATURE_REQUIRED');

  const signature = crypto.sign('RSA-SHA256', content, privateKey).toString('base64');
  const signed = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: {
      platform: 'windows-x64',
      artifactType: 'patch',
      signature,
      signatureAlgo: 'rsa-sha256',
      signerKeyId: 'test'
    },
    fileName: 'pms-hot.patch',
    content
  });
  assert.equal(signed.status, 201, JSON.stringify(signed.json));
  assert.equal(signed.json.artifact.signatureAlgo, 'rsa-sha256');
  ids.artifactSigned = signed.json.artifact.id;

  const badSignature = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: {
      platform: 'linux-x64',
      artifactType: 'installer',
      signature: Buffer.from('not-a-signature').toString('base64'),
      signatureAlgo: 'rsa-sha256',
      signerKeyId: 'test'
    },
    fileName: 'pms.bin',
    content
  });
  assert.equal(badSignature.status, 400);
  assert.equal(badSignature.json.code, 'ARTIFACT_SIGNATURE_INVALID');

  await execSql(
    `UPDATE appConfig SET value = 'optional' WHERE key = 'artifactSignatureMode';`
  );
});

test('P5-A3b：配置值带 JSON 引号时按标量解析', async () => {
  const content = Buffer.from('P5-QUOTED-CONFIG-PATCH');
  await execSql(`UPDATE appConfig SET value = '"required"' WHERE key = 'artifactSignatureMode'`);
  const required = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'linux-x64', artifactType: 'patch' },
    fileName: 'pms-quoted.patch',
    content
  });
  assert.equal(required.status, 400, JSON.stringify(required.json));
  assert.equal(required.json.code, 'ARTIFACT_SIGNATURE_REQUIRED');

  await execSql(`UPDATE appConfig SET value = '"none"' WHERE key = 'artifactSignatureMode'`);
  const none = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'linux-x64', artifactType: 'patch' },
    fileName: 'pms-quoted.patch',
    content
  });
  assert.equal(none.status, 201, JSON.stringify(none.json));

  await execSql(`UPDATE appConfig SET value = 'optional' WHERE key = 'artifactSignatureMode'`);
});

test('P5-A4：单文件上限、配额与 413', async () => {
  await execSql("UPDATE appConfig SET value = '8' WHERE key = 'artifactMaxBytes'");
  const tooLarge = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'windows-x86', artifactType: 'installer' },
    fileName: 'big.exe',
    content: Buffer.alloc(64, 1)
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.json.code, 'ARTIFACT_TOO_LARGE');
  await execSql("UPDATE appConfig SET value = '2147483648' WHERE key = 'artifactMaxBytes'");

  const used = await querySql(
    `SELECT COALESCE(SUM(sizeBytes),0) AS total FROM softwareArtifacts WHERE softwareId = ${ids.softwareId} AND status != 'deleted'`
  );
  await execSql(
    `UPDATE appConfig SET value = '${Number(used[0].total) + 1}' WHERE key = 'artifactQuotaBytesPerSoftware'`
  );
  const quota = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'windows-x86', artifactType: 'manifest' },
    fileName: 'manifest.json',
    content: Buffer.from('{"version":"1.0.0"}')
  });
  assert.equal(quota.status, 413);
  assert.equal(quota.json.code, 'ARTIFACT_QUOTA_EXCEEDED');
  await execSql("UPDATE appConfig SET value = '53687091200' WHERE key = 'artifactQuotaBytesPerSoftware'");

  const zip = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'windows-x64', artifactType: 'zip' },
    fileName: 'pms-bundle.zip',
    content: Buffer.from('ZIP-BUNDLE-BYTES')
  });
  assert.equal(zip.status, 201, JSON.stringify(zip.json));
  ids.artifactZip = zip.json.artifact.id;
});

test('P5-A5：校验发现篡改则隔离、软删后不可下载、保留期阻止硬删', async () => {
  const content = Buffer.from('P5-CORRUPT-ME');
  const uploaded = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
    fields: { platform: 'linux-arm64', artifactType: 'installer' },
    fileName: 'pms-arm.bin',
    content
  });
  assert.equal(uploaded.status, 201, JSON.stringify(uploaded.json));
  const artifact = uploaded.json.artifact;
  const sha = artifact.sha256;
  const filePath = path.join(
    DATA_DIR,
    'artifacts',
    String(ids.softwareId),
    String(ids.versionId),
    'linux-arm64',
    `${sha}.bin`
  );
  fs.writeFileSync(filePath, Buffer.from('TAMPERED'));
  const verified = await api(`/api/artifacts/${artifact.id}/verify`, { method: 'POST', body: {} });
  assert.equal(verified.status, 409);
  assert.equal(verified.json.code, 'ARTIFACT_INTEGRITY_FAILED');
  const row = await querySql(`SELECT status FROM softwareArtifacts WHERE id = ${artifact.id}`);
  assert.equal(row[0].status, 'quarantined');
  const download = await api(`/api/artifacts/${artifact.id}/download`);
  assert.equal(download.status, 409);
  assert.equal(download.json.code, 'ARTIFACT_NOT_READY');

  const soft = await api(`/api/artifacts/${ids.artifactZip}`, { method: 'DELETE' });
  assert.equal(soft.status, 200, JSON.stringify(soft.json));
  assert.equal(soft.json.artifact.status, 'deleted');
  const afterDelete = await api(`/api/artifacts/${ids.artifactZip}/download`);
  assert.equal(afterDelete.status, 404);
  const hard = await api(`/api/artifacts/${ids.artifactZip}?hard=1`, { method: 'DELETE' });
  assert.equal(hard.status, 409);
  assert.equal(hard.json.code, 'ARTIFACT_IN_USE');
});

test('P5-A6：并发上传同一版本/平台/类型只成功一次', async () => {
  const upload = () =>
    uploadMultipart(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`, {
      fields: { platform: 'linux-x64', artifactType: 'installer' },
      fileName: 'pms-linux.bin',
      content: Buffer.from('LINUX-CONCURRENT-BYTES')
    });
  const results = await Promise.all([upload(), upload()]);
  const statuses = results.map((item) => item.status).sort();
  assert.deepEqual(statuses, [201, 409]);
  const winner = results.find((item) => item.status === 201);
  ids.artifactLinux = winner.json.artifact.id;
});

/* ------------------------------ 发布 ------------------------------ */

test('P5-R1：创建 → 提交 → 审批通过冻结上限 → 部署切通道指针', async () => {
  // stable 通道必须签名（optional 模式下 stable 仍收紧）
  const unsignedDraft = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'stable'
  });
  assert.equal(unsignedDraft.status, 201, JSON.stringify(unsignedDraft.json));
  const unsignedSubmit = await api(`/api/upgrade/releases/${unsignedDraft.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(unsignedSubmit.status, 409);
  assert.equal(unsignedSubmit.json.code, 'ARTIFACT_SIGNATURE_REQUIRED');
  await execSql(`UPDATE upgradeReleases SET status = 'withdrawn' WHERE id = ${unsignedDraft.json.release.id}`);

  const created = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactSigned,
    channel: 'stable',
    rolloutPercent: 10,
    rolloutConfig: { maxPercent: 50 },
    releaseNotes: 'P5 首个升级发布'
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.release.status, 'draft');
  assert.equal(created.json.release.projectGate.ok, true, JSON.stringify(created.json.release.projectGate));
  ids.release1 = created.json.release.id;

  const submitted = await api(`/api/upgrade/releases/${ids.release1}/submit`, {
    method: 'POST',
    body: { reason: 'P5 发布审批' }
  });
  assert.equal(submitted.status, 202, JSON.stringify(submitted.json));
  assert.equal(submitted.json.release.status, 'pending_approval');
  const instanceId = submitted.json.approval.id;
  assert.ok(instanceId);

  const nodes = await querySql(
    `SELECT stepKey, nodeType, status FROM approvalNodes WHERE instanceId = ${instanceId} ORDER BY sequence`
  );
  assert.deepEqual(nodes.map((row) => row.stepKey), ['release_owner', 'qa_review', 'release_manager']);

  const approved = await approveUpgradeInstance(instanceId, '罗川');
  assert.ok(approved && approved.status === 200, JSON.stringify(approved?.json));
  const afterApprove = await api(`/api/upgrade/releases/${ids.release1}`);
  assert.equal(afterApprove.json.release.status, 'approved');
  assert.equal(afterApprove.json.release.approvedMaxPercent, 50, '审批冻结灰度上限');
  assert.ok(afterApprove.json.release.approvalExpiresAt);

  const deployed = await api(`/api/upgrade/releases/${ids.release1}/deploy`, { method: 'POST', body: {} });
  assert.equal(deployed.status, 200, JSON.stringify(deployed.json));
  assert.equal(deployed.json.release.status, 'deploying');
  assert.equal(deployed.json.channelPointer.channel, 'stable');
  assert.equal(deployed.json.channelPointer.releaseId, ids.release1);
  const software = await querySql(
    `SELECT currentVersion FROM controlSoftware WHERE id = ${ids.softwareId}`
  );
  assert.equal(software[0].currentVersion, '1.0.0');
  const version = await querySql(`SELECT status FROM softwareVersions WHERE id = ${ids.versionId}`);
  assert.equal(version[0].status, 'released');
});

test('P5-R2：放量上限、暂停/恢复、重复提交 CHANNEL_BUSY、撤回', async () => {
  const rollout = await api(`/api/upgrade/releases/${ids.release1}/rollout`, {
    method: 'POST',
    body: { percent: 30 }
  });
  assert.equal(rollout.status, 200, JSON.stringify(rollout.json));
  assert.equal(rollout.json.release.rolloutPercent, 30);
  const exceeds = await api(`/api/upgrade/releases/${ids.release1}/rollout`, {
    method: 'POST',
    body: { percent: 80 }
  });
  assert.equal(exceeds.status, 409);
  assert.equal(exceeds.json.code, 'ROLLOUT_EXCEEDS_APPROVED');
  const down = await api(`/api/upgrade/releases/${ids.release1}/rollout`, {
    method: 'POST',
    body: { percent: 20 }
  });
  assert.equal(down.status, 409);

  const badPause = await api(`/api/upgrade/releases/${ids.release1}/pause`, { method: 'POST', body: {} });
  assert.equal(badPause.status, 400);
  const paused = await api(`/api/upgrade/releases/${ids.release1}/pause`, {
    method: 'POST',
    body: { reason: '现场反馈异常，先暂停' }
  });
  assert.equal(paused.status, 200, JSON.stringify(paused.json));
  assert.equal(paused.json.release.status, 'paused');
  const pausedPointer = await querySql(
    `SELECT status FROM upgradeChannelVersions WHERE releaseId = ${ids.release1}`
  );
  assert.equal(pausedPointer[0].status, 'paused');
  const resumed = await api(`/api/upgrade/releases/${ids.release1}/resume`, { method: 'POST', body: {} });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json));
  assert.equal(resumed.json.release.status, 'deploying');

  const second = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'stable',
    rolloutConfig: { maxPercent: 100 }
  });
  assert.equal(second.status, 201, JSON.stringify(second.json));
  ids.release2 = second.json.release.id;
  const busy = await api(`/api/upgrade/releases/${ids.release2}/submit`, { method: 'POST', body: {} });
  assert.equal(busy.status, 409);
  assert.equal(busy.json.code, 'CHANNEL_BUSY');

  // 草稿不能撤回（撤回只对审批中/待部署生效），审批中撤回在 P5-R4 覆盖
  const draftWithdraw = await api(`/api/upgrade/releases/${ids.release2}/withdraw`, {
    method: 'POST',
    body: { reason: '重复发布，撤回' }
  });
  assert.equal(draftWithdraw.status, 409);
  assert.equal(draftWithdraw.json.code, 'RELEASE_STATUS_CONFLICT');
});

test('P5-R3：门禁矩阵（未完成/未验收/规划/中止/无项目）', async () => {
  await linkVersionProject(ids.versionId, ids.projects.unfinished);
  const unfinished = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'beta'
  });
  assert.equal(unfinished.status, 201, JSON.stringify(unfinished.json));
  assert.equal(unfinished.json.release.projectGate.ok, false);
  const blocked = await api(`/api/upgrade/releases/${unfinished.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, 'PROJECT_NOT_COMPLETED');

  await linkVersionProject(ids.versionId, ids.projects.planning);
  const planning = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'canary'
  });
  const planningBlocked = await api(`/api/upgrade/releases/${planning.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(planningBlocked.status, 409);
  assert.equal(planningBlocked.json.code, 'PROJECT_NOT_COMPLETED');

  await linkVersionProject(ids.versionId, ids.projects.aborted);
  const aborted = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'beta'
  });
  const abortedBlocked = await api(`/api/upgrade/releases/${aborted.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(abortedBlocked.status, 409);
  assert.equal(abortedBlocked.json.code, 'PROJECT_ABORTED');

  // S3.2 / 契约 §7 规则 4：无项目归属默认仅告警放行，严格模式（配置=1）才 409
  await linkVersionProject(ids.versionId, null);
  const noProject = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'beta'
  });
  assert.equal(noProject.status, 201, JSON.stringify(noProject.json));
  const gateErrors = noProject.json.release.projectGate.errors || [];
  const gateWarnings = noProject.json.release.projectGate.warnings || [];
  assert.equal(gateErrors.length, 0, '默认模式无项目归属不得阻断');
  assert.ok(
    gateWarnings.some((item) => item.code === 'PROJECT_MISSING'),
    '默认模式必须保留无项目归属告警'
  );
  const relaxedSubmit = await api(`/api/upgrade/releases/${noProject.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(relaxedSubmit.status, 202, JSON.stringify(relaxedSubmit.json));
  await api(`/api/approvals/${relaxedSubmit.json.approval.id}/withdraw`, {
    method: 'POST',
    body: { reason: '切换到严格模式验证' }
  });

  const strictOn = await api('/api/config', {
    method: 'PUT',
    body: { key: 'upgradeRequireProject', value: 1 }
  });
  assert.equal(strictOn.status, 200, JSON.stringify(strictOn.json));
  const strictSubmit = await api(`/api/upgrade/releases/${noProject.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(strictSubmit.status, 409, JSON.stringify(strictSubmit.json));
  assert.equal(strictSubmit.json.code, 'PROJECT_MISSING');
  await api('/api/config', { method: 'PUT', body: { key: 'upgradeRequireProject', value: 0 } });
  ids.releaseNoProject = noProject.json.release.id;

  // 恢复关联，避免影响后续回滚
  await linkVersionProject(ids.versionId, ids.projects.done);
});

test('P5-R4：override 仅在 override 模式 + 全验收只差结项时生效，且仍走审批', async () => {
  // S3.3：门禁默认是 override（告警）模式，严格模式必须显式配置。
  await restartServer({ PMS_P5_GATE: 'strict' });
  await loginAs('admin', adminPassword);
  await linkVersionProject(ids.versionId, ids.projects.ready);
  const created = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'canary'
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const releaseId = created.json.release.id;

  const strictDenied = await api(`/api/upgrade/releases/${releaseId}/submit`, {
    method: 'POST',
    body: { override: true, reason: '任务已全验收，仅差结项' }
  });
  assert.equal(strictDenied.status, 403);
  assert.equal(strictDenied.json.code, 'GATE_OVERRIDE_FORBIDDEN');

  await restartServer({ PMS_P5_GATE: 'override' });
  await loginAs('admin', adminPassword);
  const noReason = await api(`/api/upgrade/releases/${releaseId}/submit`, {
    method: 'POST',
    body: { override: true }
  });
  assert.equal(noReason.status, 403);

  const allowed = await api(`/api/upgrade/releases/${releaseId}/submit`, {
    method: 'POST',
    body: { override: true, reason: '任务已全验收，仅差结项审批' }
  });
  assert.equal(allowed.status, 202, JSON.stringify(allowed.json));
  assert.equal(allowed.json.release.status, 'pending_approval');
  assert.equal(allowed.json.release.projectGate.override.applied, true);
  ids.releaseOverride = releaseId;

  // 未验收的项目即使有权限也不能 override（无项目发布单停在草稿，不占用 beta 通道）
  await linkVersionProject(ids.versionId, ids.projects.unfinished);
  const blockedRelease = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'beta'
  });
  assert.equal(blockedRelease.status, 201, JSON.stringify(blockedRelease.json));
  const rejected = await api(`/api/upgrade/releases/${blockedRelease.json.release.id}/submit`, {
    method: 'POST',
    body: { override: true, reason: '想跳过验收' }
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.json.code, 'GATE_OVERRIDE_FORBIDDEN');
  await linkVersionProject(ids.versionId, ids.projects.done);
  await restartServer();
  await loginAs('admin', adminPassword);
});

test('P5-R7：结项检查有 error 阻止发布；PMS_P5_GATE=off 只跳过项目门禁', async () => {
  const closeProject = await insertProject({
    code: 'P5-PROJ-CLOSE',
    name: 'P5 结项在途项目',
    status: 'in_progress',
    leafProgress: 100
  });
  await execSql(`
    INSERT INTO approvalInstances
      (flowKey, flowVersion, bizType, bizId, bizCode, projectId, departmentId, title, status, currentStepKey,
       initiator, version, snapshot, createdAt, startedAt)
    VALUES ('projectClose', 1, 'projectClose', ${closeProject.projectId}, 'P5-CLOSE', ${closeProject.projectId},
      NULL, 'P5 结项在途审批', 'running', 'pm_review', '罗川', 1, '{}', '${ISO}', '${ISO}');
  `);
  await linkVersionProject(ids.versionId, closeProject.projectId);
  const created = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactSigned,
    channel: 'beta'
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const codes = (created.json.release.projectGate.errors || []).map((item) => item.code);
  assert.ok(codes.includes('CLOSE_CHECK_FAILED'), JSON.stringify(created.json.release.projectGate));
  const blocked = await api(`/api/upgrade/releases/${created.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(blocked.status, 409);
  assert.ok(['PROJECT_NOT_COMPLETED', 'CLOSE_CHECK_FAILED'].includes(blocked.json.code));
  assert.ok(
    (blocked.json.details?.errors || []).some((item) => item.code === 'CLOSE_CHECK_FAILED'),
    JSON.stringify(blocked.json)
  );

  // 调试开关 off：只关闭项目门禁，制品/签名/通道检查仍然生效
  await restartServer({ PMS_P5_GATE: 'off' });
  await loginAs('admin', adminPassword);
  const bypassed = await api(`/api/upgrade/releases/${created.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(bypassed.status, 202, JSON.stringify(bypassed.json));
  assert.equal(bypassed.json.release.status, 'pending_approval');
  await restartServer();
  await loginAs('admin', adminPassword);

  await execSql(
    `UPDATE approvalInstances SET status = 'cancelled', finishedAt = '${ISO}', currentStepKey = NULL
     WHERE flowKey = 'projectClose' AND projectId = ${closeProject.projectId} AND status = 'running'`
  );
  await linkVersionProject(ids.versionId, ids.projects.done);
});

test('P5-R5：审批后改制品与审批过期阻止部署', async () => {
  // 复用 R1 流程创建第三个发布前先释放 stable：R1 标记 completed（模拟 100% 覆盖）
  await execSql(
    `UPDATE upgradeReleases SET status = 'completed', completedAt = '${ISO}' WHERE id = ${ids.release1}`
  );
  const created = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactSigned,
    channel: 'stable',
    rolloutPercent: 5
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  ids.release3 = created.json.release.id;
  const submitted = await api(`/api/upgrade/releases/${ids.release3}/submit`, { method: 'POST', body: {} });
  assert.equal(submitted.status, 202, JSON.stringify(submitted.json));
  const instanceId = submitted.json.approval.id;
  const approved = await approveUpgradeInstance(instanceId, '罗川');
  assert.equal(approved.status, 200, JSON.stringify(approved.json));

  await execSql(`UPDATE upgradeReleases SET artifactId = ${ids.artifactLinux} WHERE id = ${ids.release3}`);
  const mismatch = await api(`/api/upgrade/releases/${ids.release3}/deploy`, { method: 'POST', body: {} });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.json.code, 'ARTIFACT_MISMATCH');
  await execSql(`UPDATE upgradeReleases SET artifactId = ${ids.artifactSigned} WHERE id = ${ids.release3}`);

  await execSql(
    `UPDATE upgradeReleases SET approvalExpiresAt = '${new Date(Date.now() - 86400000).toISOString()}' WHERE id = ${ids.release3}`
  );
  const expired = await api(`/api/upgrade/releases/${ids.release3}/deploy`, { method: 'POST', body: {} });
  assert.equal(expired.status, 409);
  assert.equal(expired.json.code, 'APPROVAL_EXPIRED');

  await execSql(
    `UPDATE upgradeReleases SET approvalExpiresAt = '${new Date(Date.now() + 7 * 86400000).toISOString()}' WHERE id = ${ids.release3}`
  );
  const deployed = await api(`/api/upgrade/releases/${ids.release3}/deploy`, { method: 'POST', body: {} });
  assert.equal(deployed.status, 200, JSON.stringify(deployed.json));
  assert.equal(deployed.json.release.status, 'deploying');
});

test('P5-R6：回滚到曾审批版本，通道指针与当前版本恢复', async () => {
  const rolled = await api(`/api/upgrade/releases/${ids.release3}/rollback`, {
    method: 'POST',
    body: { targetReleaseId: ids.release1 }
  });
  assert.equal(rolled.status, 200, JSON.stringify(rolled.json));
  assert.equal(rolled.json.release.kind, 'rollback');
  assert.equal(rolled.json.release.rollbackOf, ids.release3);
  assert.equal(rolled.json.channelPointer.releaseId, rolled.json.release.id);
  const source = await querySql(`SELECT status FROM upgradeReleases WHERE id = ${ids.release3}`);
  assert.equal(source[0].status, 'rolled_back');

  const current = await querySql(`SELECT currentVersion FROM controlSoftware WHERE id = ${ids.softwareId}`);
  assert.equal(current[0].currentVersion, '1.0.0');

  const notApproved = await api(`/api/upgrade/releases/${rolled.json.release.id}/rollback`, {
    method: 'POST',
    body: { targetReleaseId: ids.release2 }
  });
  assert.equal(notApproved.status, 409);
  assert.equal(notApproved.json.code, 'APPROVAL_REQUIRED');
});

test('P5-R6b：回滚门禁参与决策——不可覆盖错误拦截，可覆盖需原因且受权限约束', async () => {
  const pointer = await querySql(
    `SELECT releaseId FROM upgradeChannelVersions
     WHERE softwareId = ${ids.softwareId} AND channel = 'stable' AND platform = 'windows-x64' AND status = 'active'`
  );
  const currentId = Number(pointer[0]?.releaseId);
  assert.ok(currentId, 'stable 通道应有 active 发布');

  // 1. 项目已中止是 fatal 错误：不能借「默认告警」连带跳过，回滚必须 409 且不落新发布单
  await execSql(`UPDATE upgradeReleases SET projectId = ${ids.projects.aborted} WHERE id = ${ids.release1}`);
  const beforeBlocked = await querySql('SELECT COUNT(*) AS count FROM upgradeReleases');
  const blocked = await api(`/api/upgrade/releases/${currentId}/rollback`, {
    method: 'POST',
    body: { targetReleaseId: ids.release1, reason: '项目已中止仍要回滚' }
  });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.json));
  assert.equal(blocked.json.code, 'GATE_BLOCKED');
  const afterBlocked = await querySql('SELECT COUNT(*) AS count FROM upgradeReleases');
  assert.equal(
    Number(afterBlocked[0].count),
    Number(beforeBlocked[0].count),
    '不可覆盖的门禁错误不得插入新的 deploying 发布单'
  );

  // 2. 可覆盖错误（项目仅差结项）：缺原因必须 400，不能被空 reason 绕过
  await execSql(`UPDATE upgradeReleases SET projectId = ${ids.projects.ready} WHERE id = ${ids.release1}`);
  const noReason = await api(`/api/upgrade/releases/${currentId}/rollback`, {
    method: 'POST',
    body: { targetReleaseId: ids.release1 }
  });
  assert.equal(noReason.status, 400, JSON.stringify(noReason.json));
  assert.equal(noReason.json.code, 'GATE_REASON_REQUIRED');

  // 3. 默认 override 模式 + 原因 + 权限：放行并把原始错误降级为告警，原因写入快照与审计
  const reason = '目标项目仅差结项审批，先回滚恢复稳定版本';
  const relaxed = await api(`/api/upgrade/releases/${currentId}/rollback`, {
    method: 'POST',
    body: { targetReleaseId: ids.release1, reason }
  });
  assert.equal(relaxed.status, 200, JSON.stringify(relaxed.json));
  const snapshot = relaxed.json.release.projectGate;
  assert.ok(
    (snapshot.warnings || []).some((item) => item.code === 'PROJECT_NOT_COMPLETED' && item.overridden),
    '默认模式应把可覆盖的门禁错误降级为告警'
  );
  assert.ok(snapshot.rollbackBypass, '快照需记录门禁旁路');
  assert.equal(snapshot.rollbackBypass.reason, reason, '门禁旁路原因不能恒空');
  assert.equal(snapshot.rollbackBypass.reasonProvided, true);
  const bypassAudit = await querySql(
    "SELECT id, detail FROM systemAuditLogs WHERE action = 'release_rollback_gate_bypass' ORDER BY id DESC LIMIT 1"
  );
  assert.ok(bypassAudit.length, '门禁旁路必须写审计');
  assert.ok(String(bypassAudit[0].detail || '').includes(reason), '审计必须记录旁路原因');

  // 4. 严格模式 + 撤销 override_gate 权限：必须 409，且不得插入新的 deploying 发布单
  // 注意：管理员权限由迁移在启动时补齐，必须在服务重启后再撤销，才能构造「无权限」场景。
  const [adminRole] = await querySql("SELECT id, permissions FROM systemRoles WHERE key = 'admin'");
  const permissions = JSON.parse(adminRole.permissions || '[]');
  try {
    await restartServer({ PMS_P5_GATE: 'strict' });
    await loginAs('admin', adminPassword);
    const stripped = permissions.filter((item) => item !== 'upgrade:override_gate');
    await execSql(
      `UPDATE systemRoles SET permissions = '${JSON.stringify(stripped)}' WHERE id = ${adminRole.id}`
    );
    const nextPointer = await querySql(
      `SELECT releaseId FROM upgradeChannelVersions
       WHERE softwareId = ${ids.softwareId} AND channel = 'stable' AND platform = 'windows-x64' AND status = 'active'`
    );
    const beforeCount = await querySql('SELECT COUNT(*) AS count FROM upgradeReleases');
    const denied = await api(
      `/api/upgrade/releases/${Number(nextPointer[0].releaseId)}/rollback`,
      { method: 'POST', body: { targetReleaseId: ids.release1, reason: '严格模式无权限' } }
    );
    assert.equal(denied.status, 409, JSON.stringify(denied.json));
    assert.equal(denied.json.code, 'GATE_OVERRIDE_FORBIDDEN');
    const afterCount = await querySql('SELECT COUNT(*) AS count FROM upgradeReleases');
    assert.equal(
      Number(afterCount[0].count),
      Number(beforeCount[0].count),
      '门禁拒绝时不得插入 deploying 发布单或切换通道'
    );
  } finally {
    await execSql(
      `UPDATE systemRoles SET permissions = '${JSON.stringify(permissions)}' WHERE id = ${adminRole.id}`
    );
    await execSql(`UPDATE upgradeReleases SET projectId = ${ids.projects.done} WHERE id = ${ids.release1}`);
  }
  await restartServer();
  await loginAs('admin', adminPassword);
});

test('P5-R6c：回滚旁路不覆盖版本未评审、签名缺失、软件停用等不可覆盖错误', async () => {
  const pointer = await querySql(
    `SELECT releaseId FROM upgradeChannelVersions
     WHERE softwareId = ${ids.softwareId} AND channel = 'stable' AND platform = 'windows-x64' AND status = 'active'`
  );
  const sourceId = Number(pointer[0]?.releaseId);
  assert.ok(sourceId, 'stable 通道应有 active 发布作为回滚来源');
  const [target] = await querySql(
    `SELECT id, versionId, artifactId FROM upgradeReleases WHERE id = ${ids.release1}`
  );
  assert.ok(target, '缺少回滚目标发布单');
  const [versionRow] = await querySql(
    `SELECT id, status FROM softwareVersions WHERE id = ${target.versionId}`
  );
  const [artifactRow] = await querySql(
    `SELECT id, signature FROM softwareArtifacts WHERE id = ${target.artifactId}`
  );
  const [softwareRow] = await querySql(
    `SELECT id, status FROM controlSoftware WHERE id = ${ids.softwareId}`
  );
  const sqlValue = (value) =>
    value === null || value === undefined ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`;
  const rollback = () =>
    api(`/api/upgrade/releases/${sourceId}/rollback`, {
      method: 'POST',
      body: { targetReleaseId: ids.release1, reason: '不可覆盖错误仍尝试旁路回滚' }
    });
  try {
    // 1. 版本未评审：VERSION_NOT_APPROVED 属 fatal，不能被默认告警或 override 权限带走
    await execSql(`UPDATE softwareVersions SET status = 'reviewing' WHERE id = ${versionRow.id}`);
    const versionBlocked = await rollback();
    assert.equal(versionBlocked.status, 409, JSON.stringify(versionBlocked.json));
    assert.equal(versionBlocked.json.code, 'GATE_BLOCKED');
    const versionCodes =
      versionBlocked.json.details?.details?.errors || versionBlocked.json.details?.errors || [];
    assert.ok(
      versionCodes.includes('VERSION_NOT_APPROVED'),
      `应指出版本错误：${JSON.stringify(versionBlocked.json)}`
    );
    await execSql(
      `UPDATE softwareVersions SET status = ${sqlValue(versionRow.status)} WHERE id = ${versionRow.id}`
    );

    // 2. 签名缺失：stable 通道要求签名，回滚入口本身即拦截
    await execSql(`UPDATE softwareArtifacts SET signature = '' WHERE id = ${artifactRow.id}`);
    const signatureBlocked = await rollback();
    assert.equal(signatureBlocked.status, 409, JSON.stringify(signatureBlocked.json));
    assert.equal(signatureBlocked.json.code, 'ARTIFACT_SIGNATURE_REQUIRED');
    await execSql(
      `UPDATE softwareArtifacts SET signature = ${sqlValue(artifactRow.signature)} WHERE id = ${artifactRow.id}`
    );

    // 3. 软件停用：SOFTWARE_RETIRED 同样不可覆盖
    await execSql(`UPDATE controlSoftware SET status = 'retired' WHERE id = ${softwareRow.id}`);
    const retiredBlocked = await rollback();
    assert.equal(retiredBlocked.status, 409, JSON.stringify(retiredBlocked.json));
    assert.equal(retiredBlocked.json.code, 'GATE_BLOCKED');
    const retiredCodes =
      retiredBlocked.json.details?.details?.errors || retiredBlocked.json.details?.errors || [];
    assert.ok(
      retiredCodes.includes('SOFTWARE_RETIRED'),
      `应指出软件停用：${JSON.stringify(retiredBlocked.json)}`
    );
  } finally {
    await execSql(
      `UPDATE softwareVersions SET status = ${sqlValue(versionRow.status)} WHERE id = ${versionRow.id}`
    );
    await execSql(
      `UPDATE softwareArtifacts SET signature = ${sqlValue(artifactRow.signature)} WHERE id = ${artifactRow.id}`
    );
    await execSql(
      `UPDATE controlSoftware SET status = ${sqlValue(softwareRow.status)} WHERE id = ${softwareRow.id}`
    );
  }
});

/* ------------------------------ P5b 设备与灰度 ------------------------------ */
test('P5b-D1：设备注册、一次性 enroll、令牌哈希/轮换/吊销', async () => {
  // R6 回滚后 stable 通道的 active 指针指向新的回滚发布；P5b 设备流程以该发布为当前灰度对象
  const pointer = await querySql(
    `SELECT releaseId FROM upgradeChannelVersions
     WHERE softwareId = ${ids.softwareId} AND channel = 'stable' AND platform = 'windows-x64' AND status = 'active'`
  );
  assert.ok(pointer.length, 'stable 通道应有 active 指针');
  ids.release3 = Number(pointer[0].releaseId);
  await execSql(
    `UPDATE upgradeReleases SET status = 'deploying', completedAt = NULL, pausedAt = NULL, pauseReason = '',
       statusReason = '', rolloutPercent = 70, strategy = 'percentage', rolloutConfig = '{}'
     WHERE id = ${ids.release3}`
  );
  let deviceKey = 'P5B-LINE-01';
  let n = 1;
  while (bucketOf(deviceKey, ids.release3) >= 70) {
    n += 1;
    deviceKey = `P5B-LINE-${String(n).padStart(2, '0')}`;
  }
  ids.deviceAKey = deviceKey;
  const created = await api('/api/upgrade/devices', {
    method: 'POST',
    body: { softwareId: ids.softwareId, deviceKey, name: 'P5b 产线设备 A', platform: 'windows-x64', channel: 'stable' }
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  ids.deviceA = created.json.device.id;
  assert.equal(created.json.device.status, 'active');

  const duplicate = await api('/api/upgrade/devices', {
    method: 'POST',
    body: { softwareId: ids.softwareId, deviceKey, platform: 'windows-x64' }
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.code, 'DEVICE_KEY_DUPLICATE');

  const enrollment = await api(`/api/upgrade/devices/${ids.deviceA}/enrollment-token`, { method: 'POST', body: {} });
  assert.equal(enrollment.status, 201, JSON.stringify(enrollment.json));
  const enrollmentToken = enrollment.json.enrollmentToken;
  assert.match(enrollmentToken, /^pmse_/);
  const stored = await querySql(
    `SELECT tokenHash, tokenPrefix FROM upgradeDeviceTokens WHERE deviceId = ${ids.deviceA} AND kind = 'enrollment'`
  );
  assert.equal(stored[0].tokenHash, crypto.createHash('sha256').update(enrollmentToken).digest('hex'));
  assert.equal(stored[0].tokenPrefix, enrollmentToken.slice(0, 8));
  assert.notEqual(stored[0].tokenHash, enrollmentToken, '明文令牌不得落库');

  const enrolled = await deviceRequest('/api/upgrade/enroll', {
    method: 'POST',
    body: { enrollmentToken, deviceKey, platform: 'windows-x64', arch: 'x64', osVersion: 'Windows 10 22H2' }
  });
  assert.equal(enrolled.status, 201, JSON.stringify(enrolled.json));
  assert.match(enrolled.json.deviceToken, /^pmsd_/);
  assert.equal(enrolled.json.deviceId, ids.deviceA);
  let token = enrolled.json.deviceToken;

  const reused = await deviceRequest('/api/upgrade/enroll', {
    method: 'POST',
    body: { enrollmentToken, deviceKey, platform: 'windows-x64' }
  });
  assert.equal(reused.status, 409);
  assert.equal(reused.json.code, 'ENROLLMENT_USED');

  const check = await deviceRequest('/api/upgrade/check', { token });
  assert.equal(check.status, 200, JSON.stringify(check.json));
  assert.equal(check.json.updateAvailable, true, JSON.stringify(check.json));

  // 会话不能调用设备侧接口
  const sessionOnly = await api('/api/upgrade/check');
  assert.equal(sessionOnly.status, 401);
  assert.equal(sessionOnly.json.code, 'DEVICE_TOKEN_INVALID');

  const rotated = await deviceRequest('/api/upgrade/token/rotate', { method: 'POST', token, body: { immediate: true } });
  assert.equal(rotated.status, 200, JSON.stringify(rotated.json));
  const oldToken = token;
  token = rotated.json.deviceToken;
  const oldCheck = await deviceRequest('/api/upgrade/check', { token: oldToken });
  assert.equal(oldCheck.status, 401);
  assert.equal(oldCheck.json.code, 'DEVICE_TOKEN_REVOKED');
  const newCheck = await deviceRequest('/api/upgrade/check', { token });
  assert.equal(newCheck.status, 200);

  const revoked = await api(`/api/upgrade/devices/${ids.deviceA}/tokens/revoke`, {
    method: 'POST',
    body: { reason: 'P5b 测试吊销' }
  });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
  assert.ok(revoked.json.revoked >= 1);
  const afterRevoke = await deviceRequest('/api/upgrade/check', { token });
  assert.equal(afterRevoke.status, 401);
  assert.equal(afterRevoke.json.code, 'DEVICE_TOKEN_REVOKED');

  // 重新签发一个 access token 供后续用例使用
  const enrollment2 = await api(`/api/upgrade/devices/${ids.deviceA}/enrollment-token`, { method: 'POST', body: {} });
  const enrolled2 = await deviceRequest('/api/upgrade/enroll', {
    method: 'POST',
    body: { enrollmentToken: enrollment2.json.enrollmentToken, deviceKey, platform: 'windows-x64' }
  });
  assert.equal(enrolled2.status, 201, JSON.stringify(enrolled2.json));
  ids.deviceAToken = enrolled2.json.deviceToken;

  const mcpRows = await querySql(
    "SELECT COUNT(*) AS count FROM mcpToolCalls WHERE path LIKE '/api/upgrade/%' AND toolName LIKE 'http:%'"
  );
  assert.equal(Number(mcpRows[0].count), 0, '设备高频调用不得写入 mcpToolCalls');
});

test('P5b-D2：稳定分桶、重复 check 复用部署与百分比/白名单/设备组/排除', async () => {
  const first = await deviceRequest('/api/upgrade/check', { token: ids.deviceAToken });
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.equal(first.json.updateAvailable, true);
  assert.equal(first.json.bucket, bucketOf(ids.deviceAKey, ids.release3));
  ids.deploymentA = first.json.deploymentId;
  const second = await deviceRequest('/api/upgrade/check', { token: ids.deviceAToken });
  assert.equal(second.json.deploymentId, ids.deploymentA, '重复 check 不得新建部署');

  let outsideKey = 'P5B-LINE-90';
  let n = 90;
  while (bucketOf(outsideKey, ids.release3) < 70) {
    n += 1;
    outsideKey = `P5B-LINE-${n}`;
  }
  const deviceB = await seedDevice({ deviceKey: outsideKey, lastSeenAt: ISO });
  ids.deviceB = deviceB.id;
  ids.deviceBToken = deviceB.token;
  const outside = await deviceRequest('/api/upgrade/check', { token: deviceB.token });
  assert.equal(outside.json.updateAvailable, false);
  assert.equal(outside.json.reason, 'OUTSIDE_PERCENT');

  await execSql(
    `UPDATE upgradeReleases SET strategy = 'allowlist',
       rolloutConfig = '${JSON.stringify({ deviceIds: [deviceB.id] }).replace(/'/g, "''")}' WHERE id = ${ids.release3}`
  );
  const notAllowlisted = await deviceRequest('/api/upgrade/check', { token: ids.deviceAToken });
  assert.equal(notAllowlisted.json.updateAvailable, false);
  assert.equal(notAllowlisted.json.reason, 'NOT_IN_ALLOWLIST');
  const allowlisted = await deviceRequest('/api/upgrade/check', { token: deviceB.token });
  assert.equal(allowlisted.json.updateAvailable, true);

  const group = await api('/api/upgrade/device-groups', {
    method: 'POST',
    body: { key: 'p5b-pilot', name: 'P5b 试点组', ruleType: 'manual' }
  });
  assert.equal(group.status, 201, JSON.stringify(group.json));
  const groupId = group.json.group.id;
  const patched = await api(`/api/upgrade/devices/${deviceB.id}`, { method: 'PATCH', body: { groupId } });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  await execSql(
    `UPDATE upgradeReleases SET strategy = 'device_group',
       rolloutConfig = '${JSON.stringify({ groupIds: [groupId] }).replace(/'/g, "''")}' WHERE id = ${ids.release3}`
  );
  const grouped = await deviceRequest('/api/upgrade/check', { token: deviceB.token });
  assert.equal(grouped.json.updateAvailable, true);
  const notGrouped = await deviceRequest('/api/upgrade/check', { token: ids.deviceAToken });
  assert.equal(notGrouped.json.updateAvailable, false);
  assert.equal(notGrouped.json.reason, 'NOT_IN_GROUP');

  await execSql(
    `UPDATE upgradeReleases SET strategy = 'percentage', rolloutPercent = 70,
       rolloutConfig = '${JSON.stringify({ excludeDeviceIds: [deviceB.id] }).replace(/'/g, "''")}' WHERE id = ${ids.release3}`
  );
  const excluded = await deviceRequest('/api/upgrade/check', { token: deviceB.token });
  assert.equal(excluded.json.updateAvailable, false);
  assert.equal(excluded.json.reason, 'EXCLUDED');

  await execSql(
    `UPDATE upgradeReleases SET strategy = 'percentage', rolloutPercent = 70, rolloutConfig = '{}' WHERE id = ${ids.release3}`
  );
});

test('P5b-D3：设备下载 Range/ETag/断点与越权', async () => {
  const check = await deviceRequest('/api/upgrade/check', { token: ids.deviceAToken });
  assert.equal(check.json.updateAvailable, true);
  const deploymentId = check.json.deploymentId;
  const artifactId = check.json.artifactId;
  const artifact = await querySql(`SELECT sha256, sizeBytes FROM softwareArtifacts WHERE id = ${artifactId}`);

  const partial = await deviceRequest(`/api/upgrade/download/${artifactId}`, {
    token: ids.deviceAToken,
    range: 'bytes=0-3'
  });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 0-3/${artifact[0].sizeBytes}`);
  assert.equal(partial.headers.get('etag'), `"${artifact[0].sha256}"`);
  assert.equal(partial.headers.get('accept-ranges'), 'bytes');

  const suffix = await deviceRequest(`/api/upgrade/download/${artifactId}`, {
    token: ids.deviceAToken,
    range: 'bytes=-4'
  });
  assert.equal(suffix.status, 206);

  const invalid = await deviceRequest(`/api/upgrade/download/${artifactId}`, {
    token: ids.deviceAToken,
    range: 'bytes=99999-'
  });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.json.code, 'DOWNLOAD_RANGE_INVALID');

  const fullResponse = await fetch(`${BASE}/api/upgrade/download/${artifactId}`, {
    headers: { authorization: `Bearer ${ids.deviceAToken}` }
  });
  assert.equal(fullResponse.status, 200);
  const bytes = Buffer.from(await fullResponse.arrayBuffer());
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), artifact[0].sha256);

  const sessionOnly = await api(`/api/upgrade/download/${artifactId}`);
  assert.equal(sessionOnly.status, 401);
  assert.equal(sessionOnly.json.code, 'DEVICE_TOKEN_INVALID');

  const deployment = await querySql(`SELECT status FROM upgradeDeployments WHERE id = ${deploymentId}`);
  assert.ok(['downloading', 'installing'].includes(deployment[0].status), '首次下载应推进为 downloading');
});

test('P5b-D4：heartbeat/result 推进成功与覆盖统计', async () => {
  const check = await deviceRequest('/api/upgrade/check', { token: ids.deviceAToken });
  const deploymentId = check.json.deploymentId;
  const heartbeat = await deviceRequest('/api/upgrade/heartbeat', {
    method: 'POST',
    token: ids.deviceAToken,
    body: { deploymentId, stage: 'installing', currentVersion: '', osVersion: 'Windows 10 22H2' }
  });
  assert.equal(heartbeat.status, 200, JSON.stringify(heartbeat.json));
  assert.equal(heartbeat.json.deployment.status, 'installing');

  const result = await deviceRequest(`/api/upgrade/deployments/${deploymentId}/result`, {
    method: 'POST',
    token: ids.deviceAToken,
    body: { result: 'success', currentVersion: check.json.version }
  });
  assert.equal(result.status, 200, JSON.stringify(result.json));
  assert.equal(result.json.deployment.status, 'succeeded');
  const device = await querySql(`SELECT currentVersion FROM upgradeDevices WHERE id = ${ids.deviceA}`);
  assert.equal(device[0].currentVersion, '1.0.0');

  const replay = await deviceRequest(`/api/upgrade/deployments/${deploymentId}/result`, {
    method: 'POST',
    token: ids.deviceAToken,
    body: { result: 'success', currentVersion: check.json.version }
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.idempotent, true);

  const coverage = await api(`/api/upgrade/releases/${ids.release3}/coverage`);
  assert.equal(coverage.status, 200, JSON.stringify(coverage.json));
  assert.ok(coverage.json.summary.succeeded >= 1);
  assert.ok(coverage.json.summary.coverage > 0);
  assert.ok(coverage.json.devices.some((item) => item.deviceId === ids.deviceA && item.status === 'succeeded'));
  assert.equal(coverage.json.release.status, 'deploying', '70% 放量不得自动完成');
});

test('P5b-D5：失败率超阈值自动暂停（样本保护）', async () => {
  const releaseId = await seedRelease({ code: 'P5B-AUTO', channel: 'beta', rolloutPercent: 100 });
  const devices = [];
  for (let index = 1; index <= 4; index += 1) {
    const seeded = await seedDevice({
      deviceKey: `P5B-AUTO-${index}`,
      channel: 'beta',
      lastSeenAt: ISO
    });
    await seedDeployment({ releaseId, deviceId: seeded.id });
    devices.push(seeded);
  }
  await execSql("UPDATE appConfig SET value = '20' WHERE key = 'upgradeMinSample'");
  for (const device of devices.slice(0, 2)) {
    const failed = await deviceRequest(`/api/upgrade/deployments/${(await querySql(
      `SELECT id FROM upgradeDeployments WHERE releaseId = ${releaseId} AND deviceId = ${device.id}`
    ))[0].id}/result`, { method: 'POST', token: device.token, body: { result: 'failed', errorCode: 'INSTALL_MSI_1603' } });
    assert.equal(failed.status, 200, JSON.stringify(failed.json));
  }
  const successDeployment = await querySql(
    `SELECT id FROM upgradeDeployments WHERE releaseId = ${releaseId} AND deviceId = ${devices[2].id}`
  );
  await deviceRequest(`/api/upgrade/deployments/${successDeployment[0].id}/result`, {
    method: 'POST',
    token: devices[2].token,
    body: { result: 'success', currentVersion: '1.0.0' }
  });
  let release = await querySql(`SELECT status FROM upgradeReleases WHERE id = ${releaseId}`);
  assert.equal(release[0].status, 'deploying', '样本 3 < 20 不应自动暂停');

  await execSql("UPDATE appConfig SET value = '3' WHERE key = 'upgradeMinSample'");
  const lastDeployment = await querySql(
    `SELECT id FROM upgradeDeployments WHERE releaseId = ${releaseId} AND deviceId = ${devices[3].id}`
  );
  const fourth = await deviceRequest(`/api/upgrade/deployments/${lastDeployment[0].id}/result`, {
    method: 'POST',
    token: devices[3].token,
    body: { result: 'failed', errorCode: 'INSTALL_MSI_1603', errorMessage: '安装失败' }
  });
  assert.equal(fourth.status, 200, JSON.stringify(fourth.json));
  assert.equal(fourth.json.autoPaused, true, JSON.stringify(fourth.json));
  release = await querySql(`SELECT status, pauseReason FROM upgradeReleases WHERE id = ${releaseId}`);
  assert.equal(release[0].status, 'paused');
  assert.match(release[0].pauseReason, /自动暂停/);
  const spike = await querySql(
    `SELECT type, payload FROM upgradeEvents WHERE entityType = 'release' AND entityId = ${releaseId} AND type = 'release.failure_spike'`
  );
  assert.ok(spike.length >= 1);
  const notice = await querySql("SELECT kind FROM notifications WHERE kind = 'upgrade_failure_spike'");
  assert.ok(notice.length >= 1);
  await execSql("UPDATE appConfig SET value = '20' WHERE key = 'upgradeMinSample'");
});

test('P5b-D6：覆盖分母剔除 stale、通道分布与 100% 自动完成', async () => {
  const releaseId = await seedRelease({ code: 'P5B-COVER', channel: 'canary', rolloutPercent: 100 });
  const online = await seedDevice({ deviceKey: 'P5B-COVER-ONLINE', channel: 'canary', lastSeenAt: ISO });
  const staleAt = new Date(Date.now() - 8 * 86400000).toISOString();
  const stale = await seedDevice({ deviceKey: 'P5B-COVER-STALE', channel: 'canary', lastSeenAt: staleAt });
  const offlineAt = new Date(Date.now() - 20 * 60000).toISOString();
  const offline = await seedDevice({ deviceKey: 'P5B-COVER-OFFLINE', channel: 'canary', lastSeenAt: offlineAt });
  await seedDeployment({ releaseId, deviceId: online.id });
  await seedDeployment({ releaseId, deviceId: stale.id });
  await seedDeployment({ releaseId, deviceId: offline.id });

  const deployment = await querySql(
    `SELECT id FROM upgradeDeployments WHERE releaseId = ${releaseId} AND deviceId = ${online.id}`
  );
  const succeeded = await deviceRequest(`/api/upgrade/deployments/${deployment[0].id}/result`, {
    method: 'POST',
    token: online.token,
    body: { result: 'success', currentVersion: '1.0.0' }
  });
  assert.equal(succeeded.status, 200, JSON.stringify(succeeded.json));
  assert.equal(succeeded.json.release.status, 'completed', '100% + 覆盖阈值应自动完成');

  const coverage = await api(`/api/upgrade/releases/${releaseId}/coverage`);
  assert.equal(coverage.status, 200, JSON.stringify(coverage.json));
  assert.equal(coverage.json.summary.stale, 1);
  assert.equal(coverage.json.summary.offline, 1, '离线设备单列');
  assert.equal(coverage.json.summary.eligible, 1, '离线/stale 不计入分母');
  assert.equal(coverage.json.summary.succeeded, 1);
  assert.equal(coverage.json.summary.coverage, 1);
  assert.equal(coverage.json.summary.successRate, 1);
  assert.ok(coverage.json.channels.some((item) => item.channel === 'canary' && item.devices === 3));
});

test('P5b-D7：UPGRADE/DEVICE_TOKENS/RANGE/AUTO_PAUSE 开关', async () => {
  await restartServer({ PMS_P5_UPGRADE: '0' });
  await loginAs('admin', adminPassword);
  const checkOff = await deviceRequest('/api/upgrade/check', { token: ids.deviceAToken });
  assert.equal(checkOff.status, 404);
  assert.equal(checkOff.json.code, 'UPGRADE_DISABLED');
  const enrollOff = await deviceRequest('/api/upgrade/enroll', {
    method: 'POST',
    body: { enrollmentToken: 'pmse_invalid', deviceKey: ids.deviceAKey, platform: 'windows-x64' }
  });
  assert.equal(enrollOff.status, 404);
  assert.equal(enrollOff.json.code, 'UPGRADE_DISABLED');

  await restartServer({ PMS_P5_DEVICE_TOKENS: '0' });
  await loginAs('admin', adminPassword);
  const issueOff = await api(`/api/upgrade/devices/${ids.deviceA}/enrollment-token`, { method: 'POST', body: {} });
  assert.equal(issueOff.status, 404, JSON.stringify(issueOff.json));
  assert.equal(issueOff.json.code, 'DEVICE_TOKENS_DISABLED');
  const existingToken = await deviceRequest('/api/upgrade/check', { token: ids.deviceAToken });
  assert.equal(existingToken.status, 200, '关闭签发不应影响已有 access token');

  // 给设备 B 准备一个未完成部署，验证 Range 关闭时返回全文件
  const artifactId = ids.artifactSigned;
  await seedDeployment({ releaseId: ids.release3, deviceId: ids.deviceB, status: 'offered', attempt: 2 });
  await restartServer({ PMS_P5_RANGE: '0' });
  await loginAs('admin', adminPassword);
  const rangeIgnored = await deviceRequest(`/api/upgrade/download/${artifactId}`, {
    token: ids.deviceBToken,
    range: 'bytes=0-3'
  });
  assert.equal(rangeIgnored.status, 200, 'PMS_P5_RANGE=0 时忽略 Range');

  const pauseRelease = await seedRelease({ code: 'P5B-NOPAUSE', channel: 'canary', rolloutPercent: 100 });
  const noPauseDevices = [];
  for (let index = 1; index <= 2; index += 1) {
    const seeded = await seedDevice({ deviceKey: `P5B-NOPAUSE-${index}`, channel: 'canary', lastSeenAt: ISO });
    await seedDeployment({ releaseId: pauseRelease, deviceId: seeded.id });
    noPauseDevices.push(seeded);
  }
  await execSql("UPDATE appConfig SET value = '2' WHERE key = 'upgradeMinSample'");
  await restartServer({ PMS_P5_AUTO_PAUSE: '0' });
  await loginAs('admin', adminPassword);
  for (const device of noPauseDevices) {
    const deployment = await querySql(
      `SELECT id FROM upgradeDeployments WHERE releaseId = ${pauseRelease} AND deviceId = ${device.id}`
    );
    const failed = await deviceRequest(`/api/upgrade/deployments/${deployment[0].id}/result`, {
      method: 'POST',
      token: device.token,
      body: { result: 'failed', errorCode: 'INSTALL_MSI_1603' }
    });
    assert.equal(failed.status, 200, JSON.stringify(failed.json));
    assert.equal(failed.json.autoPaused, false);
  }
  const notPaused = await querySql(`SELECT status FROM upgradeReleases WHERE id = ${pauseRelease}`);
  assert.equal(notPaused[0].status, 'deploying', 'PMS_P5_AUTO_PAUSE=0 只告警不暂停');
  const alert = await querySql(
    `SELECT payload FROM upgradeEvents WHERE entityType = 'release' AND entityId = ${pauseRelease} AND type = 'release.failure_spike'`
  );
  assert.ok(alert.length >= 1);

  await execSql("UPDATE appConfig SET value = '20' WHERE key = 'upgradeMinSample'");
  await restartServer();
  await loginAs('admin', adminPassword);
});

/* ------------------------------ P5c 收尾 ------------------------------ */

async function seedPointer({
  releaseId,
  versionId = ids.versionId,
  artifactId = ids.artifactSigned,
  channel = 'stable',
  platform = 'windows-x64',
  status = 'active'
}) {
  await execSql(
    `INSERT INTO upgradeChannelVersions
      (softwareId, channel, platform, releaseId, versionId, artifactId, status, activatedAt, createdAt, updatedAt, createdBy)
     VALUES (${ids.softwareId}, '${channel}', '${platform}', ${releaseId}, ${versionId}, ${artifactId}, '${status}',
             '${ISO}', '${ISO}', '${ISO}', 'admin')`
  );
}

test('P5c-E1：保留期清理默认 dry-run，--apply 删除文件并写审计', async () => {
  const versionId = ids.versionId;
  const uploadA = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${versionId}/artifacts`, {
    fields: { platform: 'linux-x64', artifactType: 'zip' },
    fileName: 'retention-a.zip',
    content: Buffer.from('retention-a')
  });
  assert.equal(uploadA.status, 201, JSON.stringify(uploadA.json));
  const uploadB = await uploadMultipart(`/api/software/${ids.softwareId}/versions/${versionId}/artifacts`, {
    fields: { platform: 'linux-arm64', artifactType: 'zip' },
    fileName: 'retention-b.zip',
    content: Buffer.from('retention-b')
  });
  assert.equal(uploadB.status, 201, JSON.stringify(uploadB.json));
  const aId = uploadA.json.artifact.id;
  const bId = uploadB.json.artifact.id;
  const removed = await api(`/api/artifacts/${aId}`, { method: 'DELETE' });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  const removedB = await api(`/api/artifacts/${bId}`, { method: 'DELETE' });
  assert.equal(removedB.status, 200, JSON.stringify(removedB.json));
  const past = new Date(Date.now() - 86400000).toISOString();
  const future = new Date(Date.now() + 30 * 86400000).toISOString();
  await execSql(`UPDATE softwareArtifacts SET retentionUntil = '${past}' WHERE id = ${aId}`);
  await execSql(`UPDATE softwareArtifacts SET retentionUntil = '${future}' WHERE id = ${bId}`);
  const storedPath = (await querySql(`SELECT storedPath FROM softwareArtifacts WHERE id = ${aId}`))[0].storedPath;
  const absolute = path.join(DATA_DIR, 'artifacts', storedPath);
  assert.ok(fs.existsSync(absolute), '软删不立即删文件');

  const dry = JSON.parse(
    execFileSync(process.execPath, ['scripts/p5-retention.mjs', '--json'], {
      cwd: ROOT,
      env: { ...process.env, PMS_DATA_DIR: DATA_DIR },
      encoding: 'utf8'
    })
  );
  assert.equal(dry.dryRun, true);
  assert.equal(dry.scanned, 1, '只包含保留期已过的制品');
  assert.equal(dry.candidates[0].id, aId);
  assert.ok(fs.existsSync(absolute), 'dry-run 不得删文件');
  assert.equal(
    (await querySql(`SELECT COUNT(*) AS count FROM systemAuditLogs WHERE action = 'artifact_retention_purge'`))[0].count,
    0,
    'dry-run 不写审计'
  );

  execFileSync(process.execPath, ['scripts/p5-retention.mjs', '--apply', '--json'], {
    cwd: ROOT,
    env: { ...process.env, PMS_DATA_DIR: DATA_DIR },
    encoding: 'utf8'
  });
  assert.equal(fs.existsSync(absolute), false, '执行后本地文件被清理');
  const after = await querySql(`SELECT COUNT(*) AS count FROM softwareArtifacts WHERE id IN (${aId}, ${bId})`);
  assert.equal(after[0].count, 1, '只清理到期制品');
  const audits = await querySql(
    `SELECT entityId FROM systemAuditLogs WHERE action = 'artifact_retention_purge' AND entityId = '${aId}'`
  );
  assert.equal(audits.length, 1, '执行清理必须写审计');
});

test('P5c-D8：completed 指针继续为离线设备补发，已完成发布禁止回滚', async () => {
  const releaseId = await seedRelease({
    code: 'P5C-BACKFILL',
    channel: 'beta',
    rolloutPercent: 100,
    platform: 'linux-x64',
    artifactId: ids.artifactLinux
  });
  await execSql(
    `UPDATE upgradeReleases SET status = 'completed', completedAt = '${ISO}', approvedMaxPercent = 100 WHERE id = ${releaseId}`
  );
  await seedPointer({
    releaseId,
    channel: 'beta',
    platform: 'linux-x64',
    artifactId: ids.artifactLinux
  });
  const offlineAt = new Date(Date.now() - 30 * 60000).toISOString();
  const device = await seedDevice({
    deviceKey: 'P5C-BACKFILL-1',
    channel: 'beta',
    platform: 'linux-x64',
    lastSeenAt: offlineAt
  });

  const check = await deviceRequest('/api/upgrade/check', { token: device.token });
  assert.equal(check.status, 200, JSON.stringify(check.json));
  assert.equal(check.json.updateAvailable, true, 'completed 指针应继续下发');
  assert.equal(check.json.backfill, true, '标记补发');
  assert.equal(check.json.version, '1.0.0');

  const detail = await api(`/api/upgrade/releases/${releaseId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.json));
  assert.equal(detail.json.capabilities.rollback, false);
  assert.match(detail.json.capabilities.reasons.rollback, /已完成/);
  assert.equal(detail.json.capabilities.rollout, false);
});

test('P5c-D9：result=success 校验 currentVersion 与 toVersion 一致', async () => {
  const releaseId = await seedRelease({
    code: 'P5C-RESULT',
    channel: 'canary',
    rolloutPercent: 100,
    platform: 'linux-x64',
    artifactId: ids.artifactLinux
  });
  const device = await seedDevice({
    deviceKey: 'P5C-RESULT-1',
    channel: 'canary',
    platform: 'linux-x64',
    lastSeenAt: ISO
  });
  const deploymentId = await seedDeployment({ releaseId, deviceId: device.id, artifactId: ids.artifactLinux });

  const missing = await deviceRequest(`/api/upgrade/deployments/${deploymentId}/result`, {
    method: 'POST',
    token: device.token,
    body: { result: 'success' }
  });
  assert.equal(missing.status, 400, JSON.stringify(missing.json));
  assert.equal(missing.json.code, 'VALIDATION_ERROR');

  const mismatch = await deviceRequest(`/api/upgrade/deployments/${deploymentId}/result`, {
    method: 'POST',
    token: device.token,
    body: { result: 'success', currentVersion: '0.8.0' }
  });
  assert.equal(mismatch.status, 409, JSON.stringify(mismatch.json));
  assert.equal(mismatch.json.code, 'VERSION_MISMATCH');

  const ok = await deviceRequest(`/api/upgrade/deployments/${deploymentId}/result`, {
    method: 'POST',
    token: device.token,
    body: { result: 'success', currentVersion: '1.0.0' }
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.deployment.status, 'succeeded');
});

test('P5c-D10：回滚发布支持降级包下发与 result=rolled_back', async () => {
  await execSql(
    `INSERT INTO upgradeReleases
      (code, softwareId, versionId, artifactId, platform, channel, kind, allowDowngrade, strategy, rolloutConfig,
       rolloutPercent, approvedMaxPercent, status, mandatory, minVersion, releaseNotes, approvalSnapshot,
       startedAt, createdBy, createdAt, updatedAt)
     VALUES ('P5C-ROLLBACK', ${ids.softwareId}, ${ids.versionOld}, ${ids.artifactLinux}, 'linux-x64', 'stable',
             'rollback', 1, 'percentage', '{"maxPercent":100}', 100, 100, 'deploying', 0, '', '回滚降级', '{}',
             '${ISO}', 'admin', '${ISO}', '${ISO}')`
  );
  const releaseId = Number((await querySql("SELECT id FROM upgradeReleases WHERE code = 'P5C-ROLLBACK'"))[0].id);
  await seedPointer({ releaseId, versionId: ids.versionOld, channel: 'stable', platform: 'linux-x64', artifactId: ids.artifactLinux });
  const device = await seedDevice({
    deviceKey: 'P5C-ROLLBACK-1',
    channel: 'stable',
    platform: 'linux-x64',
    currentVersion: '1.0.0',
    lastSeenAt: ISO
  });

  const check = await deviceRequest('/api/upgrade/check', { token: device.token });
  assert.equal(check.status, 200, JSON.stringify(check.json));
  assert.equal(check.json.updateAvailable, true, '通道指针回退后应下发降级包');
  assert.equal(check.json.version, '0.9.0');
  assert.equal(check.json.allowDowngrade, true);

  const rolled = await deviceRequest(`/api/upgrade/deployments/${check.json.deploymentId}/result`, {
    method: 'POST',
    token: device.token,
    body: { result: 'rolled_back', currentVersion: '0.9.0' }
  });
  assert.equal(rolled.status, 200, JSON.stringify(rolled.json));
  assert.equal(rolled.json.deployment.status, 'rolled_back');
  const current = await querySql(`SELECT currentVersion FROM upgradeDevices WHERE id = ${device.id}`);
  assert.equal(current[0].currentVersion, '0.9.0', '回滚结果应更新设备当前版本');
});

test('P5c-E2：门禁预检只读、非数字 ID 404、回滚开关 404 专用码', async () => {
  const preflight = await api('/api/upgrade/releases/preflight', {
    method: 'POST',
    body: { softwareId: ids.softwareId, versionId: ids.versionId, artifactId: ids.artifactSigned, channel: 'stable' }
  });
  assert.equal(preflight.status, 200, JSON.stringify(preflight.json));
  assert.ok(preflight.json.gate && Array.isArray(preflight.json.gate.errors));
  assert.equal(typeof preflight.json.gate.ok, 'boolean');
  assert.ok(preflight.json.artifact && preflight.json.version, '预检返回版本与制品摘要');

  const before = await querySql('SELECT COUNT(*) AS count FROM upgradeReleases');
  const badId = await api('/api/upgrade/releases/not-a-number');
  assert.equal(badId.status, 404, JSON.stringify(badId.json));
  assert.equal(badId.json.code, 'RELEASE_NOT_FOUND');
  const badDevice = await api('/api/upgrade/devices/not-a-number');
  assert.equal(badDevice.status, 404, JSON.stringify(badDevice.json));
  assert.equal(badDevice.json.code, 'DEVICE_NOT_FOUND');
  const after = await querySql('SELECT COUNT(*) AS count FROM upgradeReleases');
  assert.equal(before[0].count, after[0].count, '预检不得落库');

  await restartServer({ PMS_P5_ROLLBACK: '0' });
  await loginAs('admin', adminPassword);
  const rollbackOff = await api(`/api/upgrade/releases/${ids.release3}/rollback`, {
    method: 'POST',
    body: { targetReleaseId: ids.release2 }
  });
  assert.equal(rollbackOff.status, 404, JSON.stringify(rollbackOff.json));
  assert.equal(rollbackOff.json.code, 'ROLLBACK_DISABLED');

  await restartServer({ PMS_P5_RELEASE: '0' });
  await loginAs('admin', adminPassword);
  const detailOff = await api(`/api/upgrade/releases/${ids.release3}`);
  assert.equal(detailOff.status, 404, JSON.stringify(detailOff.json));
  assert.equal(detailOff.json.code, 'RELEASE_DISABLED');

  await restartServer();
  await loginAs('admin', adminPassword);
});

/* ------------------------------ 开关与回滚 ------------------------------ */

test('P5-S1：PMS_P5_ARTIFACT / PMS_P5_RELEASE / PMS_P5_APPROVAL 关闭生效', async () => {
  await restartServer({ PMS_P5_ARTIFACT: '0' });
  await loginAs('admin', adminPassword);
  const artifactList = await api(`/api/software/${ids.softwareId}/versions/${ids.versionId}/artifacts`);
  assert.equal(artifactList.status, 404);
  assert.equal(artifactList.json.code, 'ARTIFACT_DISABLED');
  const releaseList = await api('/api/upgrade/releases');
  assert.equal(releaseList.status, 200, '只关制品时发布仍可用');

  await restartServer({ PMS_P5_RELEASE: '0' });
  await loginAs('admin', adminPassword);
  const releases = await api('/api/upgrade/releases');
  assert.equal(releases.status, 404);
  assert.equal(releases.json.code, 'RELEASE_DISABLED');

  await restartServer({ PMS_P5_APPROVAL: '0' });
  await loginAs('admin', adminPassword);
  await execSql(`UPDATE upgradeReleases SET status = 'draft' WHERE id = ${ids.release2}`);
  const submit = await api(`/api/upgrade/releases/${ids.release2}/submit`, { method: 'POST', body: {} });
  assert.equal(submit.status, 503);
  assert.equal(submit.json.code, 'APPROVAL_DISABLED');

  await restartServer();
  await loginAs('admin', adminPassword);
  const meta = await querySql("SELECT COUNT(*) AS count FROM upgradeReleases");
  assert.ok(Number(meta[0].count) >= 5, '重启不得清空发布单');
});

test('P5-S2：rollback-p5 导出、灰度中拦截与开关文件', async () => {
  const exportOnly = execFileSync(process.execPath, ['scripts/rollback-p5.mjs', '--export-only'], {
    cwd: ROOT,
    env: { ...process.env, PMS_DATA_DIR: DATA_DIR },
    encoding: 'utf8'
  });
  assert.match(exportOnly, /校验通过/);
  const exportsDir = path.join(DATA_DIR, 'exports');
  const files = fs.readdirSync(exportsDir).filter((name) => name.startsWith('p5-rollback-'));
  assert.ok(files.length >= 1);
  const report = JSON.parse(fs.readFileSync(path.join(exportsDir, files[files.length - 1]), 'utf8'));
  assert.ok(report.counts.artifacts >= 3);
  assert.ok(report.counts.releases >= 5);

  let blocked = null;
  try {
    execFileSync(process.execPath, ['scripts/rollback-p5.mjs'], {
      cwd: ROOT,
      env: { ...process.env, PMS_DATA_DIR: DATA_DIR },
      encoding: 'utf8',
      stdio: 'pipe'
    });
  } catch (error) {
    blocked = error;
  }
  assert.ok(blocked, '仍有灰度中发布时应拒绝执行');
  assert.equal(blocked.status, 3);

  const forced = execFileSync(process.execPath, ['scripts/rollback-p5.mjs', '--force'], {
    cwd: ROOT,
    env: { ...process.env, PMS_DATA_DIR: DATA_DIR },
    encoding: 'utf8'
  });
  assert.match(forced, /开关已关闭/);
  const flags = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'p5-flags.json'), 'utf8'));
  assert.equal(flags.PMS_P5_ARTIFACT, false);
  assert.equal(flags.PMS_P5_RELEASE, false);
  assert.equal(flags.PMS_P5_UPGRADE, false);
});
