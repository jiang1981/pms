#!/usr/bin/env node
/**
 * P4a 工作台回滚脚本（契约 §10.4）：
 * 1) 校验 schemaMeta.p4.workbench 是否已落盘；
 * 2) 导出 workItemStates（个人稍后/完成/象限覆盖）到 data/exports/p4-rollback-*.json；
 * 3) 写入 data/p4-flags.json 关闭 PMS_P4_WORKBENCH / PMS_P4_STATE / PMS_P4_MANAGER_VIEW；
 * 4) 保留表与个人状态（不删数据），输出回滚报告。
 * 用法：node scripts/rollback-p4.mjs [--export-only] [--keep-state]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.PMS_DATA_DIR
  ? path.resolve(process.env.PMS_DATA_DIR)
  : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'pms.db');

const args = new Set(process.argv.slice(2));
const exportOnly = args.has('--export-only');
const keepState = args.has('--keep-state');

function openDatabase() {
  let DatabaseSync = null;
  try {
    // eslint-disable-next-line global-require
    DatabaseSync = require('node:sqlite').DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  if (DatabaseSync) return { close: () => {}, db: new DatabaseSync(DB_FILE, { readOnly: true }) };
  const wasm = require('node-sqlite3-wasm').default;
  const db = new wasm.Database(DB_FILE);
  return { close: () => db.close(), db };
}

function main() {
  if (!fs.existsSync(DB_FILE)) {
    console.error(`[rollback-p4] 数据库不存在：${DB_FILE}`);
    process.exit(1);
  }
  const { db, close } = openDatabase();
  let report;
  let versions = [];
  try {
    const meta = db
      .prepare("SELECT key, value FROM schemaMeta WHERE key LIKE 'p4.%' ORDER BY key")
      .all()
      .map((row) => ({ key: row.key, value: row.value }));
    versions = meta.filter((row) => row.key === 'p4.workbench');
    if (versions.length !== 1) {
      console.error('[rollback-p4] schemaMeta.p4.workbench 缺失，可能尚未升级到 P4：', meta);
      process.exit(2);
    }
    const states = db.prepare('SELECT * FROM workItemStates ORDER BY userId, itemKey').all();
    const byState = db
      .prepare('SELECT state, COUNT(*) AS count FROM workItemStates GROUP BY state ORDER BY state')
      .all();
    const byUser = db
      .prepare('SELECT userId, COUNT(*) AS count FROM workItemStates GROUP BY userId ORDER BY userId')
      .all();
    report = {
      at: new Date().toISOString(),
      database: DB_FILE,
      schemaMeta: meta,
      counts: { states: states.length, byState, byUser },
      states
    };
  } finally {
    close();
  }

  const outDir = path.join(DATA_DIR, 'exports');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `p4-rollback-${report.at.replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));

  const flagsFile = path.join(DATA_DIR, 'p4-flags.json');
  let flags = {};
  if (fs.existsSync(flagsFile)) {
    try {
      flags = JSON.parse(fs.readFileSync(flagsFile, 'utf8'));
    } catch {
      flags = {};
    }
  }
  if (!exportOnly) {
    flags.PMS_P4_WORKBENCH = false;
    if (!keepState) flags.PMS_P4_STATE = false;
    flags.PMS_P4_MANAGER_VIEW = false;
    fs.writeFileSync(flagsFile, JSON.stringify(flags, null, 2));
  }

  console.log('[rollback-p4] 校验通过：schemaMeta', versions.map((row) => row.key).join(', '));
  console.log('[rollback-p4] 已导出：', file);
  console.log('[rollback-p4] 计数：', JSON.stringify(report.counts));
  console.log(
    exportOnly
      ? '[rollback-p4] 仅导出，未修改开关'
      : `[rollback-p4] 开关已关闭：${flagsFile}（工作台接口 404、状态写操作禁用、管理者视图隐藏）`
  );
  console.log('[rollback-p4] workItemStates 保留，重新开启后个人状态继续生效；回滚验收见契约 §10.4');
}

main();
