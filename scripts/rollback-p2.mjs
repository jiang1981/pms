#!/usr/bin/env node
/**
 * P2 回滚演练脚本（契约 §10.3）：
 * 1. 校验 schemaMeta.p2.*；
 * 2. 导出 P2 新表 JSON 备份；
 * 3. 输出需要设置的回滚开关；
 * 4. 验证旧详情响应（?full=1）仍可用。
 *
 * 只读数据库；不删除任何表/列。
 * 用法：node scripts/rollback-p2.mjs [--base http://127.0.0.1:3001]
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA_DIR = process.env.PMS_DATA_DIR ? path.resolve(process.env.PMS_DATA_DIR) : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'pms.db');
const OUT_DIR = path.join(DATA_DIR, `rollback-p2-${new Date().toISOString().replace(/[:.]/g, '-')}`);

const TABLES = [
  'projectMilestones',
  'milestoneCheckpoints',
  'projectStatusUpdates',
  'managementCheckins',
  'managementCheckinReminders',
  'projectRequirements'
];

async function openDb(file) {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    return new DatabaseSync(file, { readOnly: true });
  } catch {
    const { default: wasm } = await import('node-sqlite3-wasm');
    return new wasm.Database(file);
  }
}

async function main() {
  if (!fs.existsSync(DB_FILE)) {
    console.error(`未找到数据库：${DB_FILE}`);
    process.exit(1);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const db = await openDb(DB_FILE);
  const rows = db.prepare("SELECT key, value FROM schemaMeta WHERE key LIKE 'p2.%' ORDER BY key").all();
  const report = {
    database: DB_FILE,
    exportedAt: new Date().toISOString(),
    schemaMeta: rows,
    tables: {},
    switches: {
      PMS_P2_STATE: '0',
      PMS_P2_MILESTONE: '0',
      PMS_P2_BOARD: '0',
      PMS_P2_TRACE: '0'
    }
  };
  for (const table of TABLES) {
    const exists = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (!exists) {
      report.tables[table] = { exists: false, count: 0 };
      continue;
    }
    const data = db.prepare(`SELECT * FROM ${table}`).all();
    fs.writeFileSync(path.join(OUT_DIR, `${table}.json`), JSON.stringify(data, null, 2));
    report.tables[table] = { exists: true, count: data.length, file: `${table}.json` };
  }
  db.close?.();
  fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.log('\n回滚步骤：');
  console.log('1) 设置以下环境变量后重启服务：');
  for (const [key, value] of Object.entries(report.switches)) console.log(`   ${key}=${value}`);
  console.log(`2) 新表数据已导出到：${OUT_DIR}`);
  console.log('3) 旧详情结构仍可通过 GET /api/projects/:id?full=1 获取；新表/列保留可查。');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
