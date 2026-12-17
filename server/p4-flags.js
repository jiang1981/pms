import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './db.js';

/**
 * P4 工作台回滚开关（契约 §10.3 / 附录 C）：
 * PMS_P4_WORKBENCH / PMS_P4_STATE / PMS_P4_MANAGER_VIEW / PMS_P4_MERGE_INBOX = 1|0。
 * 环境变量优先；运维执行 scripts/rollback-p4.mjs 会写 data/p4-flags.json 作为进程内兜底。
 * 关闭只影响入口与写操作，不删除 workItemStates 与源数据。
 */

const DEFAULTS = {
  workbench: true,
  state: true,
  manager_view: false,
  merge_inbox: true
};

const FLAG_ENV = {
  workbench: 'PMS_P4_WORKBENCH',
  state: 'PMS_P4_STATE',
  manager_view: 'PMS_P4_MANAGER_VIEW',
  merge_inbox: 'PMS_P4_MERGE_INBOX'
};

function flagFilePath() {
  return path.join(dataDir, 'p4-flags.json');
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

export function p4Flag(name) {
  const key = String(name || '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/-/g, '_');
  const normalized = key === 'managerview' ? 'manager_view' : key === 'mergeinbox' ? 'merge_inbox' : key;
  if (!(normalized in DEFAULTS)) return true;
  const env = process.env[FLAG_ENV[normalized]];
  if (env !== undefined && env !== '') return parseBoolean(env);
  const stored = fileFlags()[FLAG_ENV[normalized]];
  if (stored !== undefined) return parseBoolean(stored);
  return DEFAULTS[normalized];
}

export function p4Switches() {
  return {
    workbench: p4Flag('workbench'),
    state: p4Flag('state'),
    managerView: p4Flag('manager_view'),
    mergeInbox: p4Flag('merge_inbox')
  };
}

/** 回滚脚本写开关：只写文件，不重启进程；返回写入路径 */
export function writeP4Flags(values) {
  const merged = { ...fileFlags() };
  for (const [name, value] of Object.entries(values || {})) {
    const envKey = FLAG_ENV[name] || FLAG_ENV[String(name).toLowerCase()];
    if (envKey) merged[envKey] = Boolean(value);
  }
  const file = flagFilePath();
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
  return file;
}
