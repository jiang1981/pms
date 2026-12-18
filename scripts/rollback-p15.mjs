#!/usr/bin/env node
/**
 * P1.5 问题闭环增强回滚脚本（契约 §11.2）：
 * 1) 校验 schemaMeta.p1.5.* 是否已落盘；
 * 2) 导出 Issue 六态记录、证据元数据与 SLA 提醒到 data/exports/p15-rollback-*.json；
 * 3) 写 data/p15-flags.json 关闭 PMS_P15_ISSUE / SLA / IM / AUTOCLOSE；
 * 4) 不删除列、表、证据文件与审计；重新开启开关即恢复，旧 UI 仍可按四态展示。
 * 用法：node scripts/rollback-p15.mjs [--export-only]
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
const exportOnly = new Set(process.argv.slice(2)).has('--export-only');

function openDatabase() {
  let DatabaseSync = null;
  try {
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
    console.error(`[rollback-p15] 数据库不存在：${DB_FILE}`);
    process.exit(1);
  }
  const { db, close } = openDatabase();
  let report;
  try {
    const meta = db
      .prepare("SELECT key, value FROM schemaMeta WHERE key LIKE 'p1.5.%' ORDER BY key")
      .all()
      .map((row) => ({ key: row.key, value: row.value }));
    if (!meta.length) {
      console.error('[rollback-p15] 未发现 schemaMeta.p1.5.*，可能尚未升级到 P1.5');
      process.exit(2);
    }
    const issues = db
      .prepare(
        `SELECT id, code, title, status, owner, reporter, verifier, severity,
                verifiedAt, closedAt, closeReason, reopenedAt, reopenCount,
                responseDueAt, resolveDueAt, slaStatus
         FROM issues ORDER BY id`
      )
      .all();
    const evidences = db
      .prepare('SELECT id, issueId, kind, fileName, sizeBytes, sha256, uploadedBy, status, createdAt FROM issueEvidences ORDER BY id')
      .all();
    const reminders = db.prepare('SELECT * FROM issueSlaReminders ORDER BY id').all();
    report = {
      at: new Date().toISOString(),
      database: DB_FILE,
      schemaMeta: meta,
      issues,
      evidences,
      reminders,
      counts: {
        issues: issues.length,
        verified: issues.filter((row) => row.status === 'verified').length,
        reopened: issues.filter((row) => row.status === 'reopened').length,
        evidences: evidences.length,
        reminders: reminders.length
      }
    };
  } finally {
    close();
  }

  const outDir = path.join(DATA_DIR, 'exports');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(outDir, `p15-rollback-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`[rollback-p15] 已导出：${file}`);

  if (exportOnly) {
    console.log('[rollback-p15] --export-only：未写开关');
    return;
  }
  const flags = {
    PMS_P15_ISSUE: false,
    PMS_P15_SLA: false,
    PMS_P15_IM: false,
    PMS_P15_AUTOCLOSE: false
  };
  const flagFile = path.join(DATA_DIR, 'p15-flags.json');
  fs.writeFileSync(flagFile, JSON.stringify(flags, null, 2));
  console.log(`[rollback-p15] 已写入开关：${flagFile}（重启进程后生效）`);
  console.log('[rollback-p15] 列/表/证据保留，重新开启开关即恢复');
}

main();
