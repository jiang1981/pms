import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './db.js';

/**
 * P3 回滚开关（契约 §10.3 / 附录 B）：
 * PMS_P3_WEEKLY / PMS_P3_DEPT_DAILY / PMS_P3_SCHEDULER = 1|0，缺省开启。
 * 环境变量优先；运维执行 scripts/rollback-p3.mjs 会写 data/p3-flags.json 作为进程内兜底，
 * 关闭只影响入口与调度，不删除已产生的数据。
 */

const DEFAULTS = {
  weekly: true,
  dept_daily: true,
  scheduler: true
};

const FLAG_ENV = {
  weekly: 'PMS_P3_WEEKLY',
  dept_daily: 'PMS_P3_DEPT_DAILY',
  scheduler: 'PMS_P3_SCHEDULER'
};

function flagFilePath() {
  return path.join(dataDir, 'p3-flags.json');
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

export function p3Flag(name) {
  const key = String(name || '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase();
  const normalized = key === 'deptdaily' || key === 'dept-daily' ? 'dept_daily' : key;
  if (!(normalized in DEFAULTS)) return true;
  const env = process.env[FLAG_ENV[normalized]];
  if (env !== undefined && env !== '') return parseBoolean(env);
  const stored = fileFlags()[FLAG_ENV[normalized]];
  if (stored !== undefined) return parseBoolean(stored);
  return DEFAULTS[normalized];
}

export function p3Switches() {
  return {
    weekly: p3Flag('weekly'),
    deptDaily: p3Flag('dept_daily'),
    scheduler: p3Flag('scheduler')
  };
}

/** 回滚脚本写开关：只写文件，不重启进程；返回写入路径 */
export function writeP3Flags(values) {
  const merged = { ...fileFlags() };
  for (const [name, value] of Object.entries(values || {})) {
    const envKey = FLAG_ENV[name] || FLAG_ENV[String(name).toLowerCase()];
    if (envKey) merged[envKey] = Boolean(value);
  }
  const file = flagFilePath();
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  return file;
}
