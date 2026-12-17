import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { db, nextCode, uploadsDir } from './db.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { assertRequirementVisible, hasGlobalScope } from './data-scope.js';
import { can } from './rbac.js';
import { httpError } from './validate.js';
import { workspaceConfig, workspaceEnabled } from './p25-flags.js';

/**
 * P2.5 临时工作区服务（契约 pms-workspace-contract）：
 * - 一任务一目录 <PMS_WORKSPACE_ROOT>/<jobKey>（0700），repo/ 只读克隆、design/ 唯一可写；
 * - 仓库 allowlist + 固定分支 + 浅克隆（无子模块、无 LFS、无 hooks），出网只允许内网 Git；
 * - TTL 15–60 分钟不可续期；每用户 1 个、全局 4 个；磁盘与文件数配额；
 * - 只读浏览代码、写设计稿；submit_design 只产出需求草稿附件，人工确认后才能提交评审；
 * - 不做 shell、构建、测试、安装依赖、代码提交/推送、任意 HTTP、任意路径；
 * - 清理：定时扫描 + 启动对账；孤儿目录、过期任务、配额超限、服务重启均留审计。
 * 本模块不直接挂路由；workspace-routes.js 负责鉴权、开关与错误映射。
 */

export const WORKSPACE_SERVICE_ACTOR = 'service:workspace';
const ACTIVE_STATUSES = ['queued', 'cloning', 'ready', 'submitting'];
const CLONE_STATUSES = ['queued', 'ready'];
const READ_STATUSES = ['ready', 'submitting'];
const EXCLUDED_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', '__pycache__', '.cache', '.turbo']);
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.webp', '.pdf', '.zip', '.gz', '.7z', '.rar',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.class', '.jar', '.woff', '.woff2', '.ttf', '.otf',
  '.mp3', '.mp4', '.mov', '.avi', '.sqlite', '.db', '.wasm', '.pyc'
]);
const DESIGN_EXTENSIONS = new Set(['.md', '.txt', '.pdf', '.png', '.jpg', '.jpeg', '.json', '.yaml', '.yml']);
const WRITE_EXTENSIONS = new Set(['.md', '.txt', '.json', '.yaml', '.yml']);
const SECRET_NAMES = new Set([
  '.env', '.env.local', '.env.production', '.npmrc', '.git-credentials',
  'id_rsa', 'id_dsa', 'id_ed25519', 'id_ecdsa'
]);
const MIME_TYPES = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
};
const PATH_INPUT_MAX = 512;

let sweepTimer = null;
let sweeping = false;
const activeClones = new Map();

function nowIso() {
  return new Date().toISOString();
}

function fail(status, code, message) {
  throw httpError(status, message, { code });
}

function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function jobView(row) {
  const cfg = workspaceConfig();
  const repo = row.repoId ? db.prepare('SELECT key, name, defaultBranch FROM codeRepositories WHERE id = ?').get(row.repoId) : null;
  const remaining = row.expiresAt ? Math.max(0, Math.ceil((Date.parse(row.expiresAt) - Date.now()) / 1000)) : 0;
  return {
    jobId: row.jobKey,
    status: row.status,
    requirementId: row.requirementId,
    projectId: row.projectId ?? null,
    repo: repo ? { key: repo.key, name: repo.name, defaultBranch: repo.defaultBranch } : null,
    branch: row.branch || '',
    commit: row.commitSha || '',
    expiresAt: row.expiresAt,
    remainingSeconds: Number.isFinite(remaining) ? remaining : 0,
    diskKb: toNumber(row.diskUsedKb),
    fileCount: toNumber(row.fileCount),
    limits: {
      ttlMinutes: cfg.ttlMinutes,
      maxActivePerUser: cfg.maxActivePerUser,
      maxActiveGlobal: cfg.maxActiveGlobal,
      diskMb: cfg.diskMb,
      maxFiles: cfg.maxFiles,
      maxArtifactMb: cfg.maxArtifactMb,
      maxJobArtifactMb: cfg.maxJobArtifactMb
    },
    errorCode: row.errorCode || '',
    errorMessage: row.errorMessage || '',
    createdAt: row.createdAt,
    startedAt: row.startedAt || null,
    finishedAt: row.finishedAt || null,
    destroyedAt: row.destroyedAt || null
  };
}

function assertEnabled() {
  if (!workspaceEnabled()) {
    fail(404, 'FEATURE_DISABLED', '临时工作区未启用（PMS_P25_WORKSPACE=0）');
  }
}

function assertUsePermission(req) {
  if (!req.actor || !can(req.actor, 'workspace:use')) {
    fail(403, 'WORKSPACE_FORBIDDEN', '当前角色没有「使用临时工作区」权限');
  }
}

function mcpRequestId(req) {
  return String(
    req.get?.('x-pms-mcp-request-id') || req.get?.('x-request-id') || req.auditContext?.requestId || ''
  ).slice(0, 80);
}

function audit(action, job, detail, extra = {}) {
  try {
    auditWrite({
      actor: extra.actor || WORKSPACE_SERVICE_ACTOR,
      actorType: extra.actorType || 'service',
      action,
      entityType: 'workspaceJob',
      entityId: job?.jobKey || extra.jobKey || '',
      target: job?.jobKey || extra.jobKey || '',
      detail,
      requestId: extra.requestId || ''
    });
  } catch (error) {
    console.error('[workspace] 审计写入失败：', error instanceof Error ? error.message : String(error));
  }
}

/* ------------------------------ 路径与配额 ------------------------------ */

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function ensureRoot() {
  const root = workspaceConfig().root;
  fs.mkdirSync(root, { recursive: true, mode: 0o711 });
  try {
    fs.chmodSync(root, 0o711);
  } catch {
    /* 文件系统不支持权限位时保持默认 */
  }
  return root;
}

function jobRoot(job) {
  const root = workspaceConfig().root;
  const expected = path.join(root, job.jobKey);
  if (!job.workspacePath) return expected;
  const actual = path.resolve(job.workspacePath);
  if (actual !== expected) {
    fail(403, 'PATH_ESCAPE', '工作区目录不在允许的根目录内');
  }
  return expected;
}

/** 所有输入路径先规范化再做前缀校验；拒绝绝对路径、..、NUL、反斜杠 */
function resolveWithin(base, input, { allowRoot = false } = {}) {
  const raw = typeof input === 'string' ? input : '';
  if (raw.length > PATH_INPUT_MAX) fail(400, 'PATH_INVALID', '路径过长');
  if (raw.includes('\0') || raw.includes('\\')) fail(403, 'PATH_ESCAPE', '路径包含非法字符');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) fail(403, 'PATH_ESCAPE', '不允许绝对路径');
  const normalized = path.posix.normalize(raw.replace(/^\.\//, ''));
  if (!allowRoot && (!normalized || normalized === '.')) fail(400, 'PATH_INVALID', '请提供相对路径');
  if (normalized === '..' || normalized.startsWith('../')) fail(403, 'PATH_ESCAPE', '路径不允许越出工作区');
  const absolute = path.resolve(base, normalized || '.');
  if (absolute !== base && !isInside(base, absolute)) {
    fail(403, 'PATH_ESCAPE', '路径不允许越出工作区');
  }
  return { absolute, relative: path.relative(base, absolute).split(path.sep).join('/') };
}

/** 逐段 lstat，拒绝符号链接/硬链接/中间非目录；不存在的尾部交给调用方 */
function assertNoSymlink(base, absolute) {
  if (absolute !== base && !isInside(base, absolute)) fail(403, 'PATH_ESCAPE', '路径不允许越出工作区');
  let current = base;
  const segments = path.relative(base, absolute).split(path.sep).filter(Boolean);
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) fail(403, 'PATH_ESCAPE', '不允许访问符号链接');
    if (!stat.isDirectory() && index < segments.length - 1) {
      fail(403, 'PATH_ESCAPE', '路径中间存在非目录');
    }
  }
}

function measureTree(dirPath) {
  let bytes = 0;
  let files = 0;
  const stack = [dirPath];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const absolute = path.join(current, entry.name);
      let stat;
      try {
        stat = fs.lstatSync(absolute);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) stack.push(absolute);
      else if (stat.isFile()) {
        files += 1;
        bytes += stat.size;
      }
    }
  }
  return { bytes, files, kb: Math.ceil(bytes / 1024) };
}

function removeTree(target) {
  if (!target || !fs.existsSync(target)) return;
  const chmodWalk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) chmodWalk(absolute);
        fs.chmodSync(absolute, entry.isDirectory() ? 0o700 : 0o600);
      } catch {
        /* 尽力而为 */
      }
    }
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      /* 尽力而为 */
    }
  };
  try {
    chmodWalk(target);
  } catch {
    /* 继续删除 */
  }
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 3 });
}

function makeReadOnly(dirPath) {
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) {
          walk(absolute);
          fs.chmodSync(absolute, 0o555);
        } else {
          fs.chmodSync(absolute, 0o444);
        }
      } catch {
        /* 文件系统不支持时保持默认权限 */
      }
    }
  };
  walk(dirPath);
  try {
    fs.chmodSync(dirPath, 0o555);
  } catch {
    /* 尽力而为 */
  }
}

function sanitizeFileName(name) {
  const base = path.basename(String(name || '')).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const safe = base.replace(/[^A-Za-z0-9\u4e00-\u9fa5._-]/g, '_').slice(0, 120);
  return safe && !safe.startsWith('.') ? safe : `design-${Date.now()}`;
}

function extensionOf(fileName) {
  return path.extname(String(fileName || '')).toLowerCase();
}

/* ------------------------------ 仓库与克隆 ------------------------------ */

function repoOf(repoId) {
  return db.prepare('SELECT * FROM codeRepositories WHERE id = ?').get(repoId) || null;
}

function allowedBranchesOf(repo) {
  let list = [];
  try {
    list = JSON.parse(repo.allowedBranches || '[]');
  } catch {
    list = [];
  }
  const branchList = Array.isArray(list) ? list.map((item) => String(item).trim()).filter(Boolean) : [];
  return branchList.length ? branchList : [repo.defaultBranch || 'main'];
}

function validateBranch(repo, branch) {
  const value = String(branch || '').trim();
  if (!value || value.length > 120 || !/^[A-Za-z0-9._/-]+$/.test(value) || value.includes('..')) {
    fail(400, 'BRANCH_NOT_ALLOWED', `分支 ${branch || '(空)'} 不合法`);
  }
  if (!allowedBranchesOf(repo).includes(value)) {
    fail(400, 'BRANCH_NOT_ALLOWED', `分支 ${value} 不在仓库允许列表内`);
  }
  return value;
}

/** 只允许本地裸镜像或内网 Git 白名单主机；不接受用户提供的任意 URL */
function resolveGitSource(repo) {
  const mirror = String(repo.mirrorPath || '').trim();
  if (mirror) {
    const absolute = path.resolve(mirror);
    if (fs.existsSync(absolute)) return { source: `file://${absolute}`, mode: 'local' };
  }
  const url = String(repo.url || '').trim();
  if (!url) fail(409, 'REPO_SOURCE_MISSING', '仓库未配置可用的镜像或地址');
  if (/^file:\/\//i.test(url) || path.isAbsolute(url)) {
    const target = path.resolve(url.replace(/^file:\/\//i, ''));
    const mirrorRoot = workspaceConfig().mirrorDir;
    if (!isInside(mirrorRoot, target) && target !== mirrorRoot) {
      fail(403, 'REPO_NOT_ALLOWED', '本地仓库只允许放在镜像目录内');
    }
    return { source: url, mode: 'local' };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail(403, 'REPO_NOT_ALLOWED', '仓库地址不合法');
  }
  if (!['https:', 'http:'].includes(parsed.protocol)) {
    fail(403, 'REPO_NOT_ALLOWED', '只允许 https/http 内网 Git 地址');
  }
  const host = parsed.hostname.toLowerCase();
  if (!workspaceConfig().egressAllowlist.includes(host)) {
    fail(403, 'REPO_NOT_ALLOWED', `Git 主机 ${host} 不在出网白名单`);
  }
  return { source: url, mode: 'remote' };
}

function killProcessGroup(child, signal = 'SIGKILL') {
  if (!child || !child.pid) return;
  try {
    // detached 启动后子进程是进程组组长，负 pid 可连同 git 派生的子进程一起杀掉
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* 进程可能已退出 */
    }
  }
}

function runGit(args, { cwd, timeoutMs, onSpawn }) {
  return new Promise((resolve, reject) => {
    // ulimit -f 限制单文件大小（POSIX 512 字节块），防止异常大仓写满磁盘
    const fileLimitBlocks = Math.max(1024, Math.floor((workspaceConfig().diskMb * 1024 * 1024) / 512));
    const child = spawn(
      '/bin/sh',
      ['-c', `ulimit -f ${fileLimitBlocks} 2>/dev/null || true; exec git "$@"`, 'git-workspace', ...args],
      {
        cwd,
        detached: true,
        env: {
          PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
          HOME: cwd,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
          GIT_ASKPASS: '/bin/false',
          GIT_LFS_SKIP_SMUDGE: '1',
          GIT_SSH_COMMAND: 'false',
          LANG: 'C',
          LC_ALL: 'C'
        },
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
    let stdout = '';
    let stderr = '';
    let settled = false;
    if (onSpawn) onSpawn(child);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessGroup(child);
      reject(Object.assign(new Error('git 操作超时'), { code: 'CLONE_TIMEOUT' }));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout = (stdout + chunk).slice(-4000);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(Object.assign(error, { code: 'CLONE_FAILED' }));
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else {
        reject(
          Object.assign(new Error(stderr.trim() || `git 退出码 ${code}`), {
            code: /authentication|permission denied|could not read/i.test(stderr) ? 'CLONE_AUTH_FAILED' : 'CLONE_FAILED'
          })
        );
      }
    });
  });
}

function containsUnsupportedGitFeatures(repoDir) {
  if (fs.existsSync(path.join(repoDir, '.gitmodules'))) return 'SUBMODULE_UNSUPPORTED';
  const attributes = path.join(repoDir, '.gitattributes');
  try {
    if (fs.existsSync(attributes) && /filter=lfs/i.test(fs.readFileSync(attributes, 'utf8'))) {
      return 'LFS_UNSUPPORTED';
    }
  } catch {
    /* 读不到属性文件时按无 LFS 处理 */
  }
  return '';
}

/* ------------------------------ 任务 CRUD ------------------------------ */

function findJob(req, jobKey) {
  const key = String(jobKey || '').trim();
  if (!key) fail(400, 'WORKSPACE_JOB_REQUIRED', '请提供工作区任务 ID');
  const row = db.prepare('SELECT * FROM workspaceJobs WHERE jobKey = ?').get(key);
  if (!row || Number(row.userId) !== Number(req.user?.id)) {
    fail(404, 'WORKSPACE_NOT_FOUND', '工作区不存在、已销毁或不属于当前身份');
  }
  return row;
}

function activeJobCount(where = '', params = []) {
  const placeholders = ACTIVE_STATUSES.map(() => '?').join(',');
  return toNumber(
    db
      .prepare(`SELECT COUNT(*) AS count FROM workspaceJobs WHERE status IN (${placeholders})${where}`)
      .get(...ACTIVE_STATUSES, ...params)?.count
  );
}

function newJobKey() {
  return `${Date.now().toString(36).toUpperCase().padStart(10, '0')}${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

export function createWorkspace(req, { requirementId, repoKey, branch, ttlMinutes } = {}) {
  assertEnabled();
  assertUsePermission(req);
  const cfg = workspaceConfig();
  const id = Number(requirementId);
  if (!Number.isInteger(id) || id <= 0) fail(400, 'VALIDATION_FAILED', 'requirementId 不合法');
  const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(id);
  if (!requirement) fail(404, 'MCP_NOT_FOUND', '需求不存在或不可见');
  assertRequirementVisible(req, id);

  const member =
    requirement.projectId && req.user?.id
      ? db
          .prepare('SELECT 1 AS ok FROM projectMembers WHERE projectId = ? AND (userId = ? OR userName = ?) LIMIT 1')
          .get(requirement.projectId, req.user.id, req.actorName)
      : null;
  if (requirement.proposer !== req.actorName && !member && !hasGlobalScope(req)) {
    fail(404, 'MCP_NOT_FOUND', '需求不存在或不在你的数据范围内');
  }

  const repo = db.prepare('SELECT * FROM codeRepositories WHERE key = ? AND enabled = 1').get(String(repoKey || '').trim());
  if (!repo) fail(403, 'REPO_NOT_ALLOWED', '仓库不在 allowlist 或未启用');
  const targetBranch = validateBranch(repo, branch || repo.defaultBranch || 'main');

  let ttl = cfg.ttlMinutes;
  if (ttlMinutes !== undefined && ttlMinutes !== null && ttlMinutes !== '') {
    const parsed = Number(ttlMinutes);
    if (!Number.isFinite(parsed) || parsed < 15 || parsed > 60) {
      fail(400, 'WORKSPACE_TTL_INVALID', 'ttlMinutes 只允许 15–60 分钟，且不可续期');
    }
    ttl = Math.round(parsed);
  }

  if (activeJobCount(' AND userId = ?', [req.user.id]) >= cfg.maxActivePerUser) {
    fail(429, 'WORKSPACE_CAPACITY', `每个用户同时只能有 ${cfg.maxActivePerUser} 个活跃工作区，请先销毁旧任务`);
  }
  if (activeJobCount() >= cfg.maxActiveGlobal) {
    fail(429, 'WORKSPACE_CAPACITY', `全局活跃工作区已达 ${cfg.maxActiveGlobal} 个上限，请稍后再试`);
  }

  const root = ensureRoot();
  const jobKey = newJobKey();
  const jobDir = path.join(root, jobKey);
  fs.mkdirSync(jobDir, { recursive: false, mode: 0o700 });
  try {
    fs.chmodSync(jobDir, 0o700);
  } catch {
    /* 保持默认 */
  }
  fs.mkdirSync(path.join(jobDir, 'repo'), { mode: 0o700 });
  fs.mkdirSync(path.join(jobDir, 'design'), { mode: 0o700 });

  const now = nowIso();
  const expiresAt = new Date(Date.now() + ttl * 60 * 1000).toISOString();
  db.prepare(
    `INSERT INTO workspaceJobs
     (jobKey, requirementId, projectId, userId, serviceActor, repoId, branch, commitSha, status,
      workspacePath, ttlMinutes, expiresAt, diskUsedKb, fileCount, createdAt, requestId)
     VALUES (?, ?, ?, ?, ?, ?, ?, '', 'queued', ?, ?, ?, 0, 0, ?, ?)`
  ).run(
    jobKey,
    id,
    requirement.projectId ?? null,
    req.user.id,
    WORKSPACE_SERVICE_ACTOR,
    repo.id,
    targetBranch,
    jobDir,
    ttl,
    expiresAt,
    now,
    mcpRequestId(req)
  );

  const job = db.prepare('SELECT * FROM workspaceJobs WHERE jobKey = ?').get(jobKey);
  audit('workspace_create', job, `创建临时工作区：需求 #${id}，仓库 ${repo.key}@${targetBranch}，TTL ${ttl} 分钟`, {
    actor: req.actorName,
    actorType: 'user',
    requestId: mcpRequestId(req)
  });
  return jobView(job);
}

export function getWorkspace(req, jobKey) {
  assertEnabled();
  const job = findJob(req, jobKey);
  return jobView(job);
}

export function cloneRepo(req, jobKey, { repoKey, branch } = {}) {
  assertEnabled();
  assertUsePermission(req);
  const job = findJob(req, jobKey);
  if (!CLONE_STATUSES.includes(job.status)) {
    fail(409, 'WORKSPACE_STATE_INVALID', `工作区当前为 ${job.status}，不能克隆`);
  }
  if (job.commitSha) fail(409, 'ALREADY_CLONED', '同一工作区只允许成功克隆一次');
  const repo = db.prepare('SELECT * FROM codeRepositories WHERE key = ? AND enabled = 1').get(String(repoKey || '').trim());
  if (!repo) fail(403, 'REPO_NOT_ALLOWED', '仓库不在 allowlist 或未启用');
  if (Number(repo.id) !== Number(job.repoId)) {
    fail(403, 'REPO_NOT_ALLOWED', '工作区创建时已绑定仓库，不能切换');
  }
  const targetBranch = validateBranch(repo, branch || job.branch || repo.defaultBranch);
  const source = resolveGitSource(repo);
  const root = jobRoot(job);
  const repoDir = path.join(root, 'repo');
  const cfg = workspaceConfig();

  // 克隆前磁盘配额：至少预留 2 倍单任务上限，避免大仓库写满磁盘
  try {
    const stats = fs.statfsSync(root);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const requiredBytes = cfg.diskMb * 1024 * 1024 * 2;
    if (Number.isFinite(freeBytes) && freeBytes < requiredBytes) {
      db.prepare("UPDATE workspaceJobs SET status = 'failed', finishedAt = ?, errorCode = 'WORKSPACE_DISK_LOW', errorMessage = ? WHERE id = ?").run(
        nowIso(),
        `剩余磁盘 ${Math.round(freeBytes / 1024 / 1024)}MB，低于克隆所需 ${Math.round(requiredBytes / 1024 / 1024)}MB`,
        job.id
      );
      audit('workspace_disk_low', job, '克隆前磁盘配额不足，任务已终止', {
        actor: req.actorName,
        actorType: 'user',
        requestId: mcpRequestId(req)
      });
      fail(507, 'WORKSPACE_DISK_LOW', '服务器磁盘空间不足，暂时不能创建工作区仓库');
    }
  } catch {
    /* statfs 不可用时退化为克隆后配额检查 */
  }

  db.prepare("UPDATE workspaceJobs SET status = 'cloning', branch = ?, startedAt = COALESCE(startedAt, ?), errorCode = '', errorMessage = '' WHERE id = ?").run(
    targetBranch,
    nowIso(),
    job.id
  );
  if (fs.existsSync(repoDir)) removeTree(repoDir);
  fs.mkdirSync(repoDir, { recursive: true, mode: 0o700 });

  const args = [
    'clone',
    '--depth',
    '1',
    '--single-branch',
    '--branch',
    targetBranch,
    '--no-tags',
    '--no-recurse-submodules',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'submodule.recurse=false',
    '-c',
    'protocol.file.allow=always',
    source.source,
    repoDir
  ];

  let child = null;
  const promise = runGit(args, {
    cwd: root,
    timeoutMs: cfg.cloneTimeoutMs,
    onSpawn: (spawned) => {
      child = spawned;
      activeClones.set(job.id, spawned);
    }
  });

  return promise
    .then(async () => {
      activeClones.delete(job.id);
      const unsupported = containsUnsupportedGitFeatures(repoDir);
      if (unsupported) {
        const error = Object.assign(new Error('仓库包含子模块或 LFS，P2.5 不支持'), { code: unsupported });
        throw error;
      }
      const head = await runGit(['-C', repoDir, 'rev-parse', 'HEAD'], { cwd: root, timeoutMs: cfg.cloneTimeoutMs });
      const commit = head.stdout.trim();
      makeReadOnly(repoDir);
      const measured = measureTree(repoDir);
      const diskKb = measured.kb;
      const tooLarge = diskKb > cfg.diskMb * 1024;
      const tooManyFiles = measured.files > cfg.maxFiles;
      const now = nowIso();
      if (tooLarge || tooManyFiles) {
        db.prepare(
          `UPDATE workspaceJobs SET status = 'quota_exceeded', commitSha = ?, diskUsedKb = ?, fileCount = ?,
             lastQuotaCheckAt = ?, finishedAt = ?, errorCode = 'WORKSPACE_QUOTA_EXCEEDED',
             errorMessage = ? WHERE id = ?`
        ).run(commit, diskKb, measured.files, now, now, `磁盘 ${diskKb}KB / 文件 ${measured.files} 个超出配额`, job.id);
        removeTree(root);
        audit('workspace_quota_exceeded', { ...job, commitSha: commit }, '克隆后超配额，已停止并删除目录', {
          actor: WORKSPACE_SERVICE_ACTOR,
          actorType: 'service'
        });
        fail(413, 'WORKSPACE_QUOTA_EXCEEDED', '仓库超出工作区磁盘或文件数配额，任务已终止');
      }
      db.prepare(
        `UPDATE workspaceJobs SET status = 'ready', commitSha = ?, diskUsedKb = ?, fileCount = ?,
           lastQuotaCheckAt = ?, finishedAt = NULL, errorCode = '', errorMessage = '' WHERE id = ?`
      ).run(commit, diskKb, measured.files, now, job.id);
      audit('workspace_clone', { ...job, commitSha: commit }, `浅克隆 ${repo.key}@${targetBranch} → ${commit.slice(0, 12)}，${measured.files} 个文件 / ${diskKb}KB`, {
        actor: req.actorName,
        actorType: 'user'
      });
      return { commit, fileCount: measured.files, diskKb };
    })
    .catch((error) => {
      activeClones.delete(job.id);
      // 配额超限已在 then 中落库并删除目录，catch 只负责原样抛出
      if (error?.code === 'WORKSPACE_QUOTA_EXCEEDED') throw error;
      const code = error?.code && /^(CLONE_|SUBMODULE_|LFS_)/.test(error.code) ? error.code : 'CLONE_FAILED';
      const now = nowIso();
      db.prepare(
        "UPDATE workspaceJobs SET status = 'failed', finishedAt = ?, errorCode = ?, errorMessage = ? WHERE id = ?"
      ).run(now, code, String(error?.message || '').slice(0, 500), job.id);
      removeTree(root);
      audit('workspace_clone_failed', job, `克隆失败：${code} ${String(error?.message || '').slice(0, 200)}`, {
        actor: req.actorName,
        actorType: 'user'
      });
      if (code === 'CLONE_TIMEOUT') fail(504, code, '克隆超时，任务已终止');
      if (code === 'CLONE_AUTH_FAILED') fail(502, code, '克隆认证失败，任务已终止');
      if (code === 'SUBMODULE_UNSUPPORTED' || code === 'LFS_UNSUPPORTED') {
        fail(400, code, '仓库包含子模块或 LFS，P2.5 不支持');
      }
      fail(502, code, '克隆失败，任务已终止');
    });
}

export function listFiles(req, jobKey, { path: input = '', depth = 2, limit = 500 } = {}) {
  assertEnabled();
  const job = findJob(req, jobKey);
  if (!READ_STATUSES.includes(job.status)) fail(409, 'WORKSPACE_STATE_INVALID', '工作区尚未就绪');
  const root = jobRoot(job);
  const maxDepth = Math.min(20, Math.max(1, Math.round(toNumber(depth, 2))));
  const maxEntries = Math.min(500, Math.max(1, Math.round(toNumber(limit, 500))));
  let start;
  let startRelative;
  if (!input) {
    start = root;
    startRelative = '';
  } else {
    const resolved = resolveWithin(root, input);
    assertNoSymlink(root, resolved.absolute);
    const top = resolved.relative.split('/')[0];
    if (!['repo', 'design'].includes(top)) {
      fail(403, 'PATH_ESCAPE', '只能浏览 repo/ 或 design/ 目录');
    }
    start = resolved.absolute;
    startRelative = resolved.relative;
  }
  let stat;
  try {
    stat = fs.lstatSync(start);
  } catch {
    fail(404, 'PATH_NOT_FOUND', '目录不存在');
  }
  if (stat.isSymbolicLink()) fail(403, 'PATH_ESCAPE', '不允许访问符号链接');
  if (!stat.isDirectory()) fail(400, 'PATH_INVALID', '目标不是目录');

  const entries = [];
  let truncated = false;
  const queue = [{ dir: start, relative: startRelative, level: 0 }];
  while (queue.length && entries.length < maxEntries) {
    const current = queue.shift();
    let children = [];
    try {
      children = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (entries.length >= maxEntries) {
        truncated = true;
        break;
      }
      const childRelative = current.relative ? `${current.relative}/${child.name}` : child.name;
      const childAbsolute = path.join(current.dir, child.name);
      if (child.isSymbolicLink()) continue;
      if (child.isDirectory()) {
        if (EXCLUDED_DIRS.has(child.name)) continue;
        entries.push({ path: childRelative, type: 'dir', size: 0, modifiedAt: null });
        if (current.level + 1 < maxDepth) {
          queue.push({ dir: childAbsolute, relative: childRelative, level: current.level + 1 });
        }
        continue;
      }
      if (!child.isFile()) continue;
      if (BINARY_EXTENSIONS.has(extensionOf(child.name))) continue;
      let fileStat;
      try {
        fileStat = fs.lstatSync(childAbsolute);
      } catch {
        continue;
      }
      entries.push({
        path: childRelative,
        type: 'file',
        size: fileStat.size,
        modifiedAt: new Date(fileStat.mtimeMs).toISOString()
      });
    }
  }
  if (queue.length) truncated = true;
  return { path: startRelative || '/', depth: maxDepth, total: entries.length, truncated, entries };
}

function globToRegExp(glob) {
  const escaped = String(glob)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

export function searchCode(req, jobKey, { query, glob, maxResults } = {}) {
  assertEnabled();
  const job = findJob(req, jobKey);
  if (!READ_STATUSES.includes(job.status)) fail(409, 'WORKSPACE_STATE_INVALID', '工作区尚未就绪');
  const needle = String(query || '').trim();
  if (needle.length < 2 || needle.length > 100) {
    fail(400, 'VALIDATION_FAILED', '检索词长度必须在 2–100 之间');
  }
  const limit = Math.min(200, Math.max(1, Math.round(toNumber(maxResults, 50))));
  const matcher = glob ? globToRegExp(glob) : null;
  const root = jobRoot(job);
  const matches = [];
  let truncated = false;
  const lowerNeedle = needle.toLowerCase();
  // 同步检索的硬上限：时间/扫描字节/文件数任一触顶即停止，避免阻塞事件循环
  const deadline = Date.now() + 400;
  let scannedBytes = 0;
  let visited = 0;
  const exceeded = () => Date.now() > deadline || scannedBytes > 8 * 1024 * 1024 || visited > 2000;

  const walk = (dir) => {
    if (matches.length >= limit || exceeded()) {
      truncated = true;
      return;
    }
    let children = [];
    try {
      children = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      if (matches.length >= limit || exceeded()) {
        truncated = true;
        return;
      }
      if (child.isSymbolicLink()) continue;
      const absolute = path.join(dir, child.name);
      if (child.isDirectory()) {
        if (EXCLUDED_DIRS.has(child.name)) continue;
        walk(absolute);
        continue;
      }
      if (!child.isFile()) continue;
      if (BINARY_EXTENSIONS.has(extensionOf(child.name))) continue;
      const relative = path.relative(root, absolute).split(path.sep).join('/');
      if (matcher && !matcher.test(relative) && !matcher.test(child.name)) continue;
      let stat;
      try {
        stat = fs.lstatSync(absolute);
      } catch {
        continue;
      }
      if (stat.size > 1024 * 1024) continue;
      visited += 1;
      scannedBytes += stat.size;
      if (scannedBytes > 8 * 1024 * 1024 || visited > 2000 || Date.now() > deadline) {
        truncated = true;
        return;
      }
      let buffer;
      try {
        buffer = fs.readFileSync(absolute);
      } catch {
        continue;
      }
      if (buffer.subarray(0, 8192).includes(0)) continue;
      const lines = buffer.toString('utf8').split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        if (matches.length >= limit || (index % 2000 === 0 && Date.now() > deadline)) {
          truncated = true;
          return;
        }
        if (!lines[index].toLowerCase().includes(lowerNeedle)) continue;
        matches.push({
          path: relative,
          line: index + 1,
          text: lines[index].trim().slice(0, 300),
          snippet: lines
            .slice(Math.max(0, index - 1), Math.min(lines.length, index + 2))
            .map((line) => line.trim().slice(0, 300))
            .join('\n')
        });
      }
    }
  };

  for (const top of ['repo', 'design']) {
    const dir = path.join(root, top);
    if (fs.existsSync(dir)) walk(dir);
  }
  return { query: needle, total: matches.length, truncated, matches };
}

export function readFile(req, jobKey, { path: input, maxBytes } = {}) {
  assertEnabled();
  const job = findJob(req, jobKey);
  if (!READ_STATUSES.includes(job.status)) fail(409, 'WORKSPACE_STATE_INVALID', '工作区尚未就绪');
  const root = jobRoot(job);
  const resolved = resolveWithin(root, input);
  const top = resolved.relative.split('/')[0];
  if (!['repo', 'design'].includes(top)) fail(403, 'PATH_ESCAPE', '只能读取 repo/ 或 design/ 目录');
  const segments = resolved.relative.split('/');
  if (segments.includes('.git')) fail(403, 'PATH_ESCAPE', '不允许读取 .git 目录');
  const baseName = segments[segments.length - 1].toLowerCase();
  if (SECRET_NAMES.has(baseName) || /\.(pem|key|p12|pfx)$/i.test(baseName)) {
    fail(403, 'PATH_ESCAPE', '不允许读取密钥或凭据文件');
  }
  assertNoSymlink(root, resolved.absolute);
  let stat;
  try {
    stat = fs.lstatSync(resolved.absolute);
  } catch {
    fail(404, 'PATH_NOT_FOUND', '文件不存在');
  }
  if (stat.isSymbolicLink()) fail(403, 'PATH_ESCAPE', '不允许访问符号链接');
  if (!stat.isFile()) fail(400, 'PATH_INVALID', '目标不是普通文件');
  if (stat.size > 1024 * 1024) fail(413, 'FILE_TOO_LARGE', '文件超过 1MB，不能通过 read_file 读取');
  const limit = Math.min(1024 * 1024, Math.max(1, Math.round(toNumber(maxBytes, 256 * 1024))));
  const buffer = fs.readFileSync(resolved.absolute);
  const slice = buffer.subarray(0, limit);
  if (slice.subarray(0, 8192).includes(0)) fail(415, 'BINARY_FILE', '二进制文件不能按文本读取');
  return {
    path: resolved.relative,
    encoding: 'utf-8',
    size: buffer.length,
    truncated: buffer.length > limit,
    content: slice.toString('utf8')
  };
}

export function writeFile(req, jobKey, { path: input, content, mode } = {}) {
  assertEnabled();
  assertUsePermission(req);
  const job = findJob(req, jobKey);
  if (job.status !== 'ready') fail(409, 'WORKSPACE_STATE_INVALID', '工作区尚未就绪，不能写入设计稿');
  const cfg = workspaceConfig();
  const root = jobRoot(job);
  const resolved = resolveWithin(root, input);
  if (!resolved.relative.startsWith('design/')) {
    fail(403, 'PATH_ESCAPE', '只能写入 design/ 目录');
  }
  const extension = extensionOf(resolved.relative);
  if (!WRITE_EXTENSIONS.has(extension)) {
    fail(415, 'UNSUPPORTED_FILE_TYPE', `write_file 只支持 ${[...WRITE_EXTENSIONS].join(' / ')}`);
  }
  if (typeof content !== 'string') fail(400, 'VALIDATION_FAILED', 'content 必须是文本');
  const buffer = Buffer.from(content, 'utf8');
  if (buffer.length > 1024 * 1024) fail(413, 'FILE_TOO_LARGE', '单个设计文件不能超过 1MB');
  const writeMode = mode === 'overwrite' ? 'overwrite' : 'create';
  assertNoSymlink(root, resolved.absolute);
  if (fs.existsSync(resolved.absolute)) {
    const stat = fs.lstatSync(resolved.absolute);
    if (stat.isSymbolicLink()) fail(403, 'PATH_ESCAPE', '不允许写入符号链接');
    if (!stat.isFile()) fail(400, 'PATH_INVALID', '目标不是普通文件');
    if (writeMode !== 'overwrite') {
      fail(409, 'FILE_EXISTS', '文件已存在；如需覆盖请显式传 mode=overwrite');
    }
  }
  const designDir = path.join(root, 'design');
  const usage = measureTree(designDir);
  const previous = fs.existsSync(resolved.absolute) ? fs.statSync(resolved.absolute).size : 0;
  if (usage.bytes - previous + buffer.length > cfg.maxJobArtifactMb * 1024 * 1024) {
    fail(413, 'WORKSPACE_QUOTA_EXCEEDED', `单任务设计产物上限 ${cfg.maxJobArtifactMb}MB`);
  }
  fs.mkdirSync(path.dirname(resolved.absolute), { recursive: true, mode: 0o700 });
  const parent = path.dirname(resolved.absolute);
  if (!parent.startsWith(designDir + path.sep) && parent !== designDir) {
    fail(403, 'PATH_ESCAPE', '只能写入 design/ 目录');
  }
  fs.writeFileSync(resolved.absolute, buffer, { mode: 0o600 });
  try {
    fs.chmodSync(resolved.absolute, 0o600);
  } catch {
    /* 保持默认 */
  }
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  db.prepare('UPDATE workspaceJobs SET lastQuotaCheckAt = ? WHERE id = ?').run(nowIso(), job.id);
  audit('workspace_write_design', job, `写入设计稿 ${resolved.relative}（${buffer.length} 字节）`, {
    actor: req.actorName,
    actorType: 'user'
  });
  return { path: resolved.relative, size: buffer.length, sha256 };
}

function storeUpload(fileName, buffer) {
  fs.mkdirSync(uploadsDir, { recursive: true });
  const storedName = `ws-${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${sanitizeFileName(fileName)}`;
  const absolute = path.join(uploadsDir, storedName);
  fs.writeFileSync(absolute, buffer, { mode: 0o600 });
  return { storedName, relative: path.join('uploads', storedName).split(path.sep).join('/'), absolute };
}

function ensureDraftRequirement(req, job, { title, summary }) {
  const requirement = db.prepare('SELECT * FROM requirements WHERE id = ?').get(job.requirementId);
  if (requirement && requirement.status === 'draft') {
    // 本人草稿直接完善；他人草稿也不另建孤儿草稿，直接把设计稿追加到原需求，保持项目/链路归属
    return { requirement, created: false };
  }
  if (!can(req.actor, 'requirement:create')) {
    fail(403, 'WORKSPACE_FORBIDDEN', '当前角色没有「录入需求」权限，无法生成需求草稿');
  }
  const now = nowIso();
  const code = nextCode('requirements', 'REQ', new Date().getFullYear());
  // 继承原需求 / 工作区的项目归属，避免产生 projectId=null 的孤儿草稿
  const projectId = requirement?.projectId ?? job.projectId ?? null;
  const result = db
    .prepare(
      `INSERT INTO requirements
       (code, title, description, category, priority, source, proposer, businessValue,
        acceptanceCriteria, projectId, status, createdAt, updatedAt)
       VALUES (?, ?, ?, '业务需求', 'P2', 'agent_workspace', ?, '', '', ?, 'draft', ?, ?)`
    )
    .run(code, title, summary || '', req.actorName, projectId, now, now);
  return {
    requirement: db.prepare('SELECT * FROM requirements WHERE id = ?').get(result.lastInsertRowid),
    created: true
  };
}

export function submitDesign(req, jobKey, { title, summary, artifactPaths } = {}) {
  assertEnabled();
  assertUsePermission(req);
  const job = findJob(req, jobKey);
  if (job.status !== 'ready') fail(409, 'WORKSPACE_STATE_INVALID', '工作区尚未就绪，不能提交设计稿');
  const cfg = workspaceConfig();
  const cleanTitle = String(title || '').trim();
  if (cleanTitle.length < 2 || cleanTitle.length > 120) {
    fail(400, 'VALIDATION_FAILED', '请提供 2–120 字的标题');
  }
  const cleanSummary = String(summary || '').trim().slice(0, 500);
  const paths = Array.isArray(artifactPaths) ? artifactPaths.map((item) => String(item || '').trim()).filter(Boolean) : [];
  if (!paths.length) fail(400, 'VALIDATION_FAILED', 'artifactPaths 至少包含一个设计稿');
  if (paths.length > 10) fail(413, 'WORKSPACE_ARTIFACT_LIMIT', '单任务最多提交 10 个设计稿产物');

  const root = jobRoot(job);
  const designRoot = path.join(root, 'design');
  const prepared = [];
  let totalBytes = 0;
  for (const item of paths) {
    const resolved = resolveWithin(root, item);
    if (!resolved.relative.startsWith('design/')) fail(403, 'PATH_ESCAPE', '设计稿只能来自 design/ 目录');
    const extension = extensionOf(resolved.relative);
    if (!DESIGN_EXTENSIONS.has(extension)) {
      fail(415, 'UNSUPPORTED_FILE_TYPE', `${resolved.relative} 不是允许的设计稿格式`);
    }
    assertNoSymlink(root, resolved.absolute);
    let stat;
    try {
      stat = fs.lstatSync(resolved.absolute);
    } catch {
      fail(404, 'PATH_NOT_FOUND', `设计稿 ${resolved.relative} 不存在`);
    }
    if (stat.isSymbolicLink()) fail(403, 'PATH_ESCAPE', '不允许提交符号链接');
    if (!stat.isFile()) fail(400, 'PATH_INVALID', `${resolved.relative} 不是普通文件`);
    if (stat.size > cfg.maxArtifactMb * 1024 * 1024) {
      fail(413, 'FILE_TOO_LARGE', `${resolved.relative} 超过单文件 ${cfg.maxArtifactMb}MB 限制`);
    }
    totalBytes += stat.size;
    if (totalBytes > cfg.maxJobArtifactMb * 1024 * 1024) {
      fail(413, 'WORKSPACE_QUOTA_EXCEEDED', `单任务设计产物上限 ${cfg.maxJobArtifactMb}MB`);
    }
    const buffer = fs.readFileSync(resolved.absolute);
    prepared.push({
      relative: resolved.relative,
      fileName: path.basename(resolved.relative),
      extension,
      mimeType: MIME_TYPES[extension] || 'application/octet-stream',
      size: buffer.length,
      sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
      buffer
    });
  }

  // 产物复制到 pms 附件区；工作区内的原件保留到任务销毁
  const stored = prepared.map((item) => ({ ...item, ...storeUpload(item.fileName, item.buffer) }));
  db.prepare("UPDATE workspaceJobs SET status = 'submitting' WHERE id = ?").run(job.id);
  const now = nowIso();
  let requirementId = job.requirementId;
  let createdNew = false;
  let noteId = null;
  const attachments = [];
  try {
    db.exec('BEGIN');
    const { requirement, created } = ensureDraftRequirement(req, job, { title: cleanTitle, summary: cleanSummary });
    requirementId = requirement.id;
    createdNew = created;
    const content = (cleanSummary ? `${cleanTitle}：${cleanSummary}` : `${cleanTitle}（Agent 临时工作区提交的设计稿）`).slice(0, 500);
    const noteResult = db
      .prepare('INSERT INTO requirementNotes (requirementId, content, mentionedNames, author, createdAt) VALUES (?, ?, ?, ?, ?)')
      .run(requirementId, content, '[]', req.actorName, now);
    noteId = Number(noteResult.lastInsertRowid);
    const attachmentInsert = db.prepare(
      `INSERT INTO requirementNoteAttachments (noteId, name, storedName, size, mimeType, createdAt)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const artifactInsert = db.prepare(
      `INSERT INTO workspaceArtifacts
       (jobId, fileName, mimeType, sizeBytes, sha256, storagePath, status, requirementAttachmentId, createdAt, submittedAt)
       VALUES (?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?)`
    );
    for (const item of stored) {
      const attachmentResult = attachmentInsert.run(
        noteId,
        sanitizeFileName(item.fileName),
        item.storedName,
        item.size,
        item.mimeType,
        now
      );
      const attachmentId = Number(attachmentResult.lastInsertRowid);
      const artifactResult = artifactInsert.run(
        job.id,
        item.fileName.slice(0, 200),
        item.mimeType,
        item.size,
        item.sha256,
        item.relative,
        attachmentId,
        now,
        now
      );
      attachments.push({
        name: item.fileName,
        sizeBytes: item.size,
        sha256: item.sha256,
        mimeType: item.mimeType,
        attachmentId,
        artifactId: Number(artifactResult.lastInsertRowid)
      });
    }
    db.prepare("UPDATE workspaceJobs SET status = 'ready', lastQuotaCheckAt = ? WHERE id = ?").run(now, job.id);
    emitActivity({
      scopeType: 'requirement',
      scopeId: String(requirementId),
      projectId: job.projectId ?? null,
      type: 'requirement.design_submitted',
      actor: req.actorName,
      actorType: 'user',
      payload: {
        jobId: job.jobKey,
        artifactCount: attachments.length,
        sha256: attachments.map((item) => item.sha256),
        draft: true
      },
      createdAt: now
    });
    auditWrite({
      actor: req.actorName,
      actorId: req.user?.id ?? null,
      actorType: 'user',
      action: 'workspace_submit_design',
      entityType: 'requirement',
      entityId: String(requirementId),
      target: job.jobKey,
      detail: `提交设计稿 ${attachments.length} 个为需求草稿附件（job ${job.jobKey}）`,
      requestId: req.auditContext?.requestId || ''
    });
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    for (const item of stored) {
      try {
        fs.rmSync(item.absolute, { force: true });
      } catch {
        /* 清理失败不影响错误返回 */
      }
    }
    db.prepare("UPDATE workspaceJobs SET status = 'ready' WHERE id = ?").run(job.id);
    throw error;
  }
  return {
    requirementId,
    draft: true,
    created: createdNew,
    noteId,
    attachments,
    hint: '已生成需求草稿附件，需人工在需求详情确认后才能提交评审'
  };
}

/* ------------------------------ 销毁与清理 ------------------------------ */

function destroyInternal(job, { status = 'destroyed', reason = '', actor = WORKSPACE_SERVICE_ACTOR, actorType = 'service' } = {}) {
  const child = activeClones.get(job.id);
  if (child) {
    killProcessGroup(child);
    activeClones.delete(job.id);
  }
  let root = '';
  try {
    root = jobRoot(job);
  } catch {
    root = path.join(workspaceConfig().root, job.jobKey);
  }
  try {
    removeTree(root);
  } catch (error) {
    console.error('[workspace] 删除目录失败：', error instanceof Error ? error.message : String(error));
  }
  const now = nowIso();
  db.prepare(
    `UPDATE workspaceJobs SET status = ?, destroyedAt = ?, finishedAt = COALESCE(finishedAt, ?),
       errorMessage = CASE WHEN ? <> '' THEN ? ELSE errorMessage END WHERE id = ?`
  ).run(status, now, now, reason, reason.slice(0, 500), job.id);
  audit(
    status === 'expired' ? 'workspace_expired' : status === 'quota_exceeded' ? 'workspace_quota_destroy' : 'workspace_destroy',
    job,
    reason || `工作区销毁（${status}）`,
    { actor, actorType }
  );
  return { destroyed: true, jobId: job.jobKey, status };
}

export function destroyWorkspace(req, jobKey, { reason = '用户主动销毁' } = {}) {
  assertEnabled();
  const job = findJob(req, jobKey);
  if (job.status === 'destroyed') return { destroyed: true, jobId: job.jobKey, status: 'destroyed' };
  return destroyInternal(job, { status: 'destroyed', reason, actor: req.actorName, actorType: 'user' });
}

function expireJobs() {
  const now = nowIso();
  const rows = db
    .prepare(
      `SELECT * FROM workspaceJobs WHERE status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})
       AND expiresAt <= ?`
    )
    .all(...ACTIVE_STATUSES, now);
  for (const row of rows) destroyInternal(row, { status: 'expired', reason: 'TTL 到期，强制销毁' });
  return rows.length;
}

function quotaJobs() {
  const cfg = workspaceConfig();
  const cutoff = new Date(Date.now() - 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT * FROM workspaceJobs WHERE status = 'ready'
       AND (lastQuotaCheckAt IS NULL OR lastQuotaCheckAt <= ?)`
    )
    .all(cutoff);
  let changed = 0;
  for (const row of rows) {
    let root;
    try {
      root = jobRoot(row);
    } catch {
      continue;
    }
    if (!fs.existsSync(root)) {
      db.prepare(
        "UPDATE workspaceJobs SET status = 'failed', finishedAt = ?, errorCode = 'WORKSPACE_MISSING', errorMessage = '工作区目录缺失' WHERE id = ?"
      ).run(nowIso(), row.id);
      audit('workspace_missing', row, '扫描发现目录缺失，标记失败');
      changed += 1;
      continue;
    }
    const measured = measureTree(root);
    db.prepare('UPDATE workspaceJobs SET diskUsedKb = ?, fileCount = ?, lastQuotaCheckAt = ? WHERE id = ?').run(
      measured.kb,
      measured.files,
      nowIso(),
      row.id
    );
    if (measured.kb > cfg.diskMb * 1024 || measured.files > cfg.maxFiles) {
      destroyInternal(row, {
        status: 'quota_exceeded',
        reason: `配额超限：磁盘 ${measured.kb}KB / 文件 ${measured.files} 个`
      });
      changed += 1;
    }
  }
  return changed;
}

/** 定时清理：过期任务强杀 + 配额扫描；全部写审计 */
export function sweepWorkspaces({ force = false } = {}) {
  if (!workspaceEnabled()) return { skipped: 'FEATURE_DISABLED' };
  if (sweeping) return { skipped: 'BUSY' };
  sweeping = true;
  try {
    const expired = expireJobs();
    const quota = quotaJobs();
    return { expired, quota };
  } finally {
    sweeping = false;
  }
}

/**
 * 启动对账：
 * - DB 活跃但目录缺失 → failed；
 * - destroyed/expired/quota_exceeded 目录残留 → 删除；
 * - 目录存在但 DB 无任务（孤儿）且超过 1 小时 → 删除；
 * - 全部留审计，服务重启可恢复。
 */
export function reconcileWorkspaces() {
  if (!workspaceEnabled()) return { skipped: 'FEATURE_DISABLED' };
  const root = ensureRoot();
  const jobs = db.prepare('SELECT * FROM workspaceJobs').all();
  const known = new Set();
  let failed = 0;
  let cleaned = 0;
  for (const job of jobs) {
    known.add(job.jobKey);
    const dir = path.join(root, job.jobKey);
    const exists = fs.existsSync(dir);
    if (ACTIVE_STATUSES.includes(job.status) && !exists) {
      db.prepare(
        "UPDATE workspaceJobs SET status = 'failed', finishedAt = ?, errorCode = 'WORKSPACE_MISSING', errorMessage = '服务重启对账：工作区目录缺失' WHERE id = ?"
      ).run(nowIso(), job.id);
      audit('workspace_reconcile_missing', job, '服务重启对账：目录缺失，标记失败');
      failed += 1;
      continue;
    }
    if (exists && !ACTIVE_STATUSES.includes(job.status)) {
      let stale = true;
      if (job.status === 'failed') {
        try {
          stale = Date.now() - fs.statSync(dir).mtimeMs > 10 * 60 * 1000;
        } catch {
          stale = true;
        }
      }
      if (stale) {
        removeTree(dir);
        audit('workspace_reconcile_cleanup', job, `服务重启对账：清理 ${job.status} 任务残留目录`);
        cleaned += 1;
      }
    }
  }
  let orphans = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || known.has(entry.name)) continue;
    const dir = path.join(root, entry.name);
    let mtime = Date.now();
    try {
      mtime = fs.statSync(dir).mtimeMs;
    } catch {
      continue;
    }
    if (Date.now() - mtime <= 3600 * 1000) continue;
    removeTree(dir);
    audit('workspace_orphan_cleanup', null, `服务重启对账：删除孤儿目录 ${entry.name}`, { jobKey: entry.name });
    orphans += 1;
  }
  if (failed || cleaned || orphans) {
    console.log(`[workspace] 启动对账：缺失 ${failed}，残留清理 ${cleaned}，孤儿目录 ${orphans}`);
  }
  return { failed, cleaned, orphans };
}

export function startWorkspaceScheduler() {
  if (!workspaceEnabled()) {
    console.log('[workspace] 临时工作区未启用（PMS_P25_WORKSPACE=0）');
    return null;
  }
  if (sweepTimer) return sweepTimer;
  try {
    reconcileWorkspaces();
  } catch (error) {
    console.error('[workspace] 启动对账失败：', error instanceof Error ? error.message : String(error));
  }
  try {
    sweepWorkspaces({ force: true });
  } catch (error) {
    console.error('[workspace] 启动清理失败：', error instanceof Error ? error.message : String(error));
  }
  const { scanMs } = workspaceConfig();
  sweepTimer = setInterval(() => {
    try {
      sweepWorkspaces();
    } catch (error) {
      console.error('[workspace] 定时清理失败：', error instanceof Error ? error.message : String(error));
    }
  }, scanMs);
  sweepTimer.unref?.();
  console.log(`[workspace] 临时工作区清理已启动（每 ${Math.round(scanMs / 1000)} 秒）`);
  return sweepTimer;
}

export function stopWorkspaceScheduler() {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}

/** 回滚脚本：销毁全部活跃任务（含目录），保留表与已提交附件 */
export function destroyAllWorkspaces({ status = 'destroyed', reason = '回滚清理' } = {}) {
  const rows = db
    .prepare(`SELECT * FROM workspaceJobs WHERE status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`)
    .all(...ACTIVE_STATUSES);
  const results = rows.map((row) => destroyInternal(row, { status, reason }));
  return { destroyed: results.length, jobs: results.map((item) => item.jobId) };
}

/** 供路由复用的仓库视图 */
export function repositoryView(row) {
  return {
    key: row.key,
    name: row.name,
    defaultBranch: row.defaultBranch,
    branches: allowedBranchesOf(row),
    authMode: row.authMode,
    enabled: Boolean(row.enabled),
    maxSizeMb: row.maxSizeMb
  };
}
