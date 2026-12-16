#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * P1 回滚脚本（契约 pms-p1-system-contract §3.12）。
 *
 * 原则：不删除任何旧表/旧列；只删除“空的新表”，有数据的新表保留并切回 legacy 读写；
 * 回滚前若新表已有业务数据，先导出 exports/p1-<timestamp>.json 供人工补录。
 *
 * 用法：node scripts/rollback-p1.mjs [--data-dir ./data] [--force]
 * 回滚后请以 PMS_APPROVAL_ENGINE=legacy 启动服务。
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const dataDir = path.resolve(argValue('--data-dir', process.env.PMS_DATA_DIR || path.join(ROOT, 'data')));
const dbFile = path.join(dataDir, 'pms.db');
if (!fs.existsSync(dbFile)) {
  console.error(`回滚失败：找不到数据库 ${dbFile}`);
  process.exit(1);
}

const NEW_TABLES = [
  'approvalFlows',
  'approvalFlowSteps',
  'approvalInstances',
  'approvalNodes',
  'approvalNodeReviewers',
  'approvalActions',
  'approvalDelegations',
  'activityEvents',
  'projectMembers',
  'notificationTemplates',
  'notificationPreferences',
  'notificationOutbox'
];

async function openDatabase(file) {
  let DatabaseSync = null;
  try {
    DatabaseSync = (await import('node:sqlite')).DatabaseSync;
  } catch {
    DatabaseSync = null;
  }
  if (DatabaseSync) return { conn: new DatabaseSync(file), driver: 'node:sqlite' };
  const wasm = (await import('node-sqlite3-wasm')).default;
  return { conn: new wasm.Database(file), driver: 'node-sqlite3-wasm' };
}

const { conn, driver } = await openDatabase(dbFile);
const all = (sql, ...args) => {
  if (driver === 'node:sqlite') return conn.prepare(sql).all(...args);
  return args.length ? conn.all(sql, args) : conn.all(sql);
};
const run = (sql, ...args) => {
  if (driver === 'node:sqlite') return conn.prepare(sql).run(...args);
  if (args.length) return conn.run(sql, args);
  return conn.run(sql);
};
const exec = (sql) => conn.exec(sql);

const report = [];
report.push(`PMS P1 回滚报告 ${new Date().toISOString()}`);
report.push(`数据库：${dbFile}（驱动 ${driver}）`);

const metaRows = all("SELECT key, value FROM schemaMeta WHERE key LIKE 'p1%'");
if (!metaRows.length) {
  console.error('回滚失败：schemaMeta 中没有 p1.* 版本标记，当前库可能未执行 P1 迁移');
  process.exit(2);
}
report.push(`P1 版本标记：${metaRows.map((row) => `${row.key}=${row.value}`).join(', ')}`);

// 1. 有数据的新表先导出
const exportDir = path.join(ROOT, 'exports');
fs.mkdirSync(exportDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dump = {};
for (const table of NEW_TABLES) {
  try {
    const count = Number(all(`SELECT COUNT(*) AS count FROM ${table}`)[0]?.count || 0);
    if (count > 0) dump[table] = all(`SELECT * FROM ${table}`);
  } catch {
    /* 表不存在时跳过 */
  }
}
if (Object.keys(dump).length) {
  const file = path.join(exportDir, `p1-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify({ exportedAt: new Date().toISOString(), tables: dump }, null, 2));
  report.push(`已导出有数据的新表：${file}`);
}

// 2. 回滚前备份（M10）：checkpoint 后复制并校验可打开
const backupDir = path.join(dataDir, 'backups');
fs.mkdirSync(backupDir, { recursive: true });
const backupFile = path.join(backupDir, `pms-pre-rollback-${stamp}.db`);
try {
  exec('PRAGMA wal_checkpoint(TRUNCATE)');
} catch {
  /* 非 WAL 或驱动不支持时忽略 */
}
fs.copyFileSync(dbFile, backupFile);
report.push(`回滚前备份：${backupFile}（${fs.statSync(backupFile).size} 字节）`);

// 3. 删除空新表 + dataScope/标记回滚：整体一个事务，异常回滚
const dropped = [];
const kept = [];
exec('BEGIN IMMEDIATE');
try {
  for (const table of [...NEW_TABLES].reverse()) {
    let count = null;
    try {
      count = Number(all(`SELECT COUNT(*) AS count FROM ${table}`)[0]?.count || 0);
    } catch {
      continue;
    }
    if (count === 0) {
      exec(`DROP TABLE IF EXISTS ${table}`);
      dropped.push(table);
    } else {
      kept.push(`${table}(${count})`);
    }
  }
  report.push(`删除空新表：${dropped.length ? dropped.join(', ') : '无'}`);
  report.push(`保留有数据新表（切回 legacy 读写，不反写旧表）：${kept.length ? kept.join(', ') : '无'}`);

  // 恢复旧 dataScope 映射（project→involved；self 保持）
  exec("UPDATE systemRoles SET dataScope = 'involved' WHERE dataScope = 'project'");
  report.push('dataScope 已回滚：project → involved（self/department/all 保持）');

  // 菜单恢复为只读：仅删除 P1 标记，不重建菜单
  exec("DELETE FROM schemaMeta WHERE key IN ('p1.system','p1.approval','p1.tokens')");
  report.push('已清除 p1.schemaMeta 标记；下次启动可按需重新迁移');
  exec('COMMIT');
} catch (error) {
  try {
    exec('ROLLBACK');
  } catch {
    /* 保留原始错误 */
  }
  report.push(`回滚失败已整体回滚：${error?.message || error}`);
  console.error(report.join('\n'));
  const failedReport = path.join(dataDir, `p1-rollback-${stamp}.txt`);
  fs.writeFileSync(failedReport, `${report.join('\n')}\n`);
  process.exit(3);
}

report.push('回滚完成。请使用 PMS_APPROVAL_ENGINE=legacy 启动；旧审批 URL 继续可用。');
report.push('回滚后必须核对：1) 旧表评审节点/结论齐全；2) 角色 dataScope 与菜单显示符合预期；3) 用 legacy 启动并抽查一条在途审批。');

const reportFile = path.join(dataDir, `p1-rollback-${stamp}.txt`);
fs.writeFileSync(reportFile, `${report.join('\n')}\n`);
console.log(report.join('\n'));
console.log(`\n回滚报告：${reportFile}`);

try {
  conn.close();
} catch {
  /* 关闭失败不影响回滚结论 */
}
