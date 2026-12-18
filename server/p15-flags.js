import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './db.js';

/**
 * P1.5 回滚开关（契约 §11.2）：
 * PMS_P15_ISSUE / PMS_P15_SLA / PMS_P15_IM / PMS_P15_AUTOCLOSE = 1|0，缺省开启。
 * 环境变量优先；scripts/rollback-p15.mjs 会写 data/p15-flags.json 作为进程内兜底。
 * 关闭只影响入口与调度，不删除已产生的数据（列、表、证据均保留）。
 */

const DEFAULTS = {
  issue: true,
  sla: true,
  im: true,
  autoclose: true
};

const FLAG_ENV = {
  issue: 'PMS_P15_ISSUE',
  sla: 'PMS_P15_SLA',
  im: 'PMS_P15_IM',
  autoclose: 'PMS_P15_AUTOCLOSE'
};

function flagFilePath() {
  return path.join(dataDir, 'p15-flags.json');
}

function fileFlags() {
  try {
    const raw = fs.readFileSync(flagFilePath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function parseBoolean(value) {
  if (typeof value === 'boolean') return value;
  return !['0', 'false', 'off', 'no'].includes(String(value).trim().toLowerCase());
}

export function p15Flag(name) {
  const normalized = String(name || '').toLowerCase();
  if (!(normalized in DEFAULTS)) return true;
  const env = process.env[FLAG_ENV[normalized]];
  if (env !== undefined && env !== '') return parseBoolean(env);
  const stored = fileFlags()[FLAG_ENV[normalized]];
  if (stored !== undefined) return parseBoolean(stored);
  return DEFAULTS[normalized];
}

export function p15Switches() {
  return {
    issue: p15Flag('issue'),
    sla: p15Flag('sla'),
    im: p15Flag('im'),
    autoclose: p15Flag('autoclose')
  };
}

/** 回滚脚本写开关：只写文件，不重启进程；返回写入路径 */
export function writeP15Flags(values) {
  const merged = { ...fileFlags() };
  for (const [name, value] of Object.entries(values || {})) {
    const envKey = FLAG_ENV[name] || FLAG_ENV[String(name).toLowerCase()];
    if (envKey) merged[envKey] = Boolean(value);
  }
  const file = flagFilePath();
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  return file;
}
