import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './db.js';

/**
 * P5 制品与发布回滚开关（契约 pms-p5-contract §10.3）：
 * PMS_P5_ARTIFACT / PMS_P5_RELEASE / PMS_P5_UPGRADE / PMS_P5_DEVICE_TOKENS /
 * PMS_P5_ROLLBACK / PMS_P5_APPROVAL / PMS_P5_RANGE / PMS_P5_AUTO_PAUSE / PMS_P5_GATE。
 * 环境变量优先；运维执行 scripts/rollback-p5.mjs 会写 data/p5-flags.json 作为进程内兜底。
 * 关闭只影响入口与写操作，不删除表、制品文件与既有发布。
 */

const DEFAULTS = {
  artifact: true,
  release: true,
  upgrade: true,
  device_tokens: true,
  rollback: true,
  approval: true,
  range: true,
  auto_pause: true
};

const ENV_NAMES = {
  artifact: ['PMS_P5_ARTIFACT', 'PMS_P5_ARTIFACTS'],
  release: ['PMS_P5_RELEASE'],
  upgrade: ['PMS_P5_UPGRADE'],
  device_tokens: ['PMS_P5_DEVICE_TOKENS'],
  rollback: ['PMS_P5_ROLLBACK'],
  approval: ['PMS_P5_APPROVAL'],
  range: ['PMS_P5_RANGE'],
  auto_pause: ['PMS_P5_AUTO_PAUSE']
};

const GATE_MODES = ['strict', 'override', 'off'];

function flagFilePath() {
  return path.join(dataDir, 'p5-flags.json');
}

function fileFlags() {
  try {
    const parsed = JSON.parse(fs.readFileSync(flagFilePath(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function parseBoolean(value) {
  if (typeof value === 'boolean') return value;
  return !['0', 'false', 'off', 'no'].includes(String(value).trim().toLowerCase());
}

function normalizeName(name) {
  const key = String(name || '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/-/g, '_');
  if (key === 'artifacts') return 'artifact';
  if (key === 'devicetokens') return 'device_tokens';
  if (key === 'autopause') return 'auto_pause';
  return key;
}

/** 布尔开关：未知开关按开启处理，避免误伤 */
export function p5Flag(name) {
  const key = normalizeName(name);
  if (!(key in DEFAULTS)) return true;
  const envNames = ENV_NAMES[key] || [];
  for (const envName of envNames) {
    const env = process.env[envName];
    if (env !== undefined && env !== '') return parseBoolean(env);
  }
  const stored = fileFlags();
  for (const envName of envNames) {
    if (stored[envName] !== undefined) return parseBoolean(stored[envName]);
  }
  return DEFAULTS[key];
}

/**
 * 门禁模式：override（默认，门禁不通过按 warning 处理，可覆盖错误需权限+原因）/
 * strict（显式配置后才启用，任何可覆盖错误都必须 upgrade:override_gate）/ off（仅调试）。
 * 与契约 §7 的「默认告警、严格需显式开启」保持一致。
 */
export function p5GateMode() {
  const env = process.env.PMS_P5_GATE;
  const stored = fileFlags();
  const raw = env !== undefined && env !== '' ? env : stored.PMS_P5_GATE;
  const value = String(raw ?? 'override')
    .trim()
    .toLowerCase();
  return GATE_MODES.includes(value) ? value : 'override';
}

export function p5Switches() {
  return {
    artifact: p5Flag('artifact'),
    release: p5Flag('release'),
    upgrade: p5Flag('upgrade'),
    deviceTokens: p5Flag('device_tokens'),
    rollback: p5Flag('rollback'),
    approval: p5Flag('approval'),
    range: p5Flag('range'),
    autoPause: p5Flag('auto_pause'),
    gate: p5GateMode()
  };
}

/** 回滚脚本写开关：只写文件，不重启进程；返回写入路径 */
export function writeP5Flags(values) {
  const merged = { ...fileFlags() };
  for (const [name, value] of Object.entries(values || {})) {
    const key = normalizeName(name);
    if (key === 'gate') {
      merged.PMS_P5_GATE = GATE_MODES.includes(String(value)) ? String(value) : 'override';
      continue;
    }
    const envName = (ENV_NAMES[key] || [])[0];
    if (envName) merged[envName] = Boolean(value);
  }
  const file = flagFilePath();
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  return file;
}
