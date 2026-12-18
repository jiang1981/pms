import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './db.js';

/**
 * P2.5 临时工作区开关与配额（契约 pms-workspace-contract §9）：
 * - 总开关 PMS_P25_WORKSPACE（兼容 PMS_WORKSPACE_ENABLED），默认关闭；
 * - 关闭时所有 /api/workspaces 接口返回 404 FEATURE_DISABLED，不建目录、不启清理任务；
 * - 环境变量优先，运维执行 scripts/rollback-p25.mjs 写 data/p25-flags.json 作为进程内兜底；
 * - TTL 固定 15–60 分钟，不可续期；其余配额按契约默认值。
 */

const MASTER_ENVS = ['PMS_P25_WORKSPACE', 'PMS_WORKSPACE_ENABLED'];

function flagFilePath() {
  return path.join(dataDir, 'p25-flags.json');
}

function fileFlags() {
  try {
    const parsed = JSON.parse(fs.readFileSync(flagFilePath(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return !['0', 'false', 'off', 'no'].includes(String(value).trim().toLowerCase());
}

function envValue(names) {
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

function numberEnv(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = true } = {}) {
  const raw = process.env[name];
  const parsed = Number(raw);
  if (raw === undefined || raw === '' || !Number.isFinite(parsed)) return fallback;
  const value = integer ? Math.round(parsed) : parsed;
  return Math.min(max, Math.max(min, value));
}

export function workspaceEnabled() {
  const env = envValue(MASTER_ENVS);
  if (env !== undefined) return parseBoolean(env, false);
  const stored = fileFlags();
  for (const name of MASTER_ENVS) {
    if (stored[name] !== undefined) return parseBoolean(stored[name], false);
  }
  return false;
}

/** 工作区根目录：测试与本地通过 PMS_WORKSPACE_ROOT 指向临时目录 */
export function workspaceRoot() {
  const configured = String(process.env.PMS_WORKSPACE_ROOT || '').trim();
  return configured ? path.resolve(configured) : '/var/lib/pms/workspaces';
}

export function workspaceMirrorDir() {
  const configured = String(process.env.PMS_WORKSPACE_REPO_MIRROR_DIR || '').trim();
  return configured ? path.resolve(configured) : '/var/lib/pms/repos';
}

/** 出网白名单：逗号分隔的主机名；为空表示只允许本地裸镜像，不连远端 */
export function workspaceEgressAllowlist() {
  return String(process.env.PMS_WORKSPACE_EGRESS_ALLOWLIST || '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function workspaceConfig() {
  return {
    enabled: workspaceEnabled(),
    root: workspaceRoot(),
    mirrorDir: workspaceMirrorDir(),
    ttlMinutes: numberEnv('PMS_WORKSPACE_TTL_MINUTES', 60, { min: 15, max: 60 }),
    maxActivePerUser: numberEnv('PMS_WORKSPACE_MAX_ACTIVE_PER_USER', 1, { min: 1, max: 20 }),
    maxActiveGlobal: numberEnv('PMS_WORKSPACE_MAX_ACTIVE_GLOBAL', 4, { min: 1, max: 50 }),
    diskMb: numberEnv('PMS_WORKSPACE_DISK_MB', 5120, { min: 1, max: 1024 * 1024 }),
    maxFiles: numberEnv('PMS_WORKSPACE_MAX_FILES', 20000, { min: 1 }),
    maxArtifactMb: numberEnv('PMS_WORKSPACE_MAX_ARTIFACT_MB', 10, { min: 1, max: 1024 }),
    maxJobArtifactMb: numberEnv('PMS_WORKSPACE_MAX_JOB_ARTIFACT_MB', 50, { min: 1, max: 4096 }),
    scanMs: numberEnv('PMS_WORKSPACE_SCAN_MS', 5 * 60 * 1000, { min: 500 }),
    cloneTimeoutMs: numberEnv('PMS_WORKSPACE_CLONE_TIMEOUT_MS', 5 * 60 * 1000, { min: 1000 }),
    egressAllowlist: workspaceEgressAllowlist()
  };
}

/** 回滚脚本写开关：只写文件，不重启进程；返回写入路径 */
export function writeWorkspaceFlags(values) {
  const merged = { ...fileFlags() };
  for (const [name, value] of Object.entries(values || {})) {
    if (MASTER_ENVS.includes(name)) merged[name] = Boolean(value);
  }
  const file = flagFilePath();
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  return file;
}
