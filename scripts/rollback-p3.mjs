#!/usr/bin/env node
/**
 * P3 回滚脚本（契约 §10.3）：
 * 1) 校验 schemaMeta.p3.* 是否已落盘；
 * 2) 导出五张周报表与日报新增字段到 data/exports/p3-rollback-*.json；
 * 3) 写入 data/p3-flags.json 关闭 PMS_P3_WEEKLY / PMS_P3_DEPT_DAILY / PMS_P3_SCHEDULER；
 * 4) 保留表与列（不删数据），输出回滚报告。
 * 用法：node scripts/rollback-p3.mjs [--export-only] [--keep-scheduler]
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
const keepScheduler = args.has('--keep-scheduler');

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
    console.error(`[rollback-p3] 数据库不存在：${DB_FILE}`);
    process.exit(1);
  }
  const { db, close } = openDatabase();
  let report;
  let versions = [];
  try {
    const meta = db
      .prepare("SELECT key, value FROM schemaMeta WHERE key LIKE 'p3.%' ORDER BY key")
      .all()
      .map((row) => ({ key: row.key, value: row.value }));
    versions = meta.filter((row) => ['p3.daily', 'p3.weekly', 'p3.scheduler'].includes(row.key));
    if (versions.length !== 3) {
      console.error('[rollback-p3] schemaMeta.p3.* 不完整，可能尚未升级到 P3：', versions);
      process.exit(2);
    }
    const tables = {};
    for (const table of [
      'weeklyReports',
      'weeklyReportItems',
      'weeklyReportConfirmations',
      'weeklyReportObjections',
      'weeklyReportRuns'
    ]) {
      tables[table] = db.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
    }
    tables.dailyReportSnapshots = db
      .prepare(
        `SELECT id, reportDate, author, departmentId, departmentNameSnapshot, lateFlag, makeupForPeriod, revision
         FROM dailyReports WHERE departmentId IS NOT NULL OR makeupForPeriod != '' ORDER BY id`
      )
      .all();
    report = {
      at: new Date().toISOString(),
      database: DB_FILE,
      schemaMeta: meta,
      counts: Object.fromEntries(Object.entries(tables).map(([key, rows]) => [key, rows.length])),
      tables
    };
  } finally {
    close();
  }

  const outDir = path.join(DATA_DIR, 'exports');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `p3-rollback-${report.at.replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));

  const flagsFile = path.join(DATA_DIR, 'p3-flags.json');
  let flags = {};
  if (fs.existsSync(flagsFile)) {
    try {
      flags = JSON.parse(fs.readFileSync(flagsFile, 'utf8'));
    } catch {
      flags = {};
    }
  }
  if (!exportOnly) {
    flags.PMS_P3_WEEKLY = false;
    flags.PMS_P3_DEPT_DAILY = false;
    if (!keepScheduler) flags.PMS_P3_SCHEDULER = false;
    fs.writeFileSync(flagsFile, JSON.stringify(flags, null, 2));
  }

  console.log('[rollback-p3] 校验通过：schemaMeta', versions.map((row) => row.key).join(', '));
  console.log('[rollback-p3] 已导出：', file);
  console.log('[rollback-p3] 计数：', JSON.stringify(report.counts));
  console.log(
    exportOnly
      ? '[rollback-p3] 仅导出，未修改开关'
      : `[rollback-p3] 开关已关闭：${flagsFile}（周报接口 404、部门日报隐藏、调度停止）`
  );
  console.log('[rollback-p3] 表/列保留，重启进程后生效；回滚验收见契约 §10.3');
}

main();
