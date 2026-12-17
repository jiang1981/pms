import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toDateStr } from '../server/date.js';
import { p5Flag } from '../server/p5-flags.js';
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

test('P5-M1：迁移落盘、四表、配置、三节点审批流与权限', async () => {
  const meta = await querySql("SELECT key, value FROM schemaMeta WHERE key LIKE 'p5.%' ORDER BY key");
  assert.deepEqual(
    meta.map((row) => row.key),
    ['p5.artifacts', 'p5.release']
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

  // 无项目归属：允许发布但带 warning
  await linkVersionProject(ids.versionId, null);
  const noProject = await createRelease({
    softwareId: ids.softwareId,
    versionId: ids.versionId,
    artifactId: ids.artifactMain,
    channel: 'beta'
  });
  const warnings = noProject.json.release.projectGate.warnings || [];
  assert.ok(warnings.some((item) => item.code === 'PROJECT_MISSING'));
  const submitted = await api(`/api/upgrade/releases/${noProject.json.release.id}/submit`, {
    method: 'POST',
    body: {}
  });
  assert.equal(submitted.status, 202, JSON.stringify(submitted.json));
  ids.releaseNoProject = noProject.json.release.id;

  // 恢复关联，避免影响后续回滚
  await linkVersionProject(ids.versionId, ids.projects.done);
});

test('P5-R4：override 仅在 override 模式 + 全验收只差结项时生效，且仍走审批', async () => {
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

  // 未验收的项目即使有权限也不能 override：先释放 beta 通道
  const withdrawn = await api(`/api/upgrade/releases/${ids.releaseNoProject}/withdraw`, {
    method: 'POST',
    body: { reason: '腾出 beta 通道用于门禁测试' }
  });
  assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.json));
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
