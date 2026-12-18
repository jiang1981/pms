#!/usr/bin/env node
/**
 * P2.5 临时工作区回滚脚本（契约 pms-workspace-contract §9）：
 * 1) 校验 schemaMeta.p2.5.* 是否已落盘；
 * 2) 导出仓库 allowlist、工作区任务与设计稿产物元数据到 data/exports/p25-rollback-*.json；
 * 3) 写 data/p25-flags.json 关闭 PMS_P25_WORKSPACE（接口统一 404，不启清理任务）；
 * 4) 不删除表与已提交的需求附件；活跃任务请执行 scripts/workspace-cleanup.mjs --all；
 * 5) 不影响 P1–P5 与既有 MCP 只读工具。
 * 用法：node scripts/rollback-p25.mjs [--export-only]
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
    console.error(`[rollback-p25] 数据库不存在：${DB_FILE}`);
    process.exit(1);
  }
  const { db, close } = openDatabase();
  let report;
  let versions = [];
  try {
    const meta = db
      .prepare("SELECT key, value FROM schemaMeta WHERE key LIKE 'p2.5.%' ORDER BY key")
      .all()
      .map((row) => ({ key: row.key, value: row.value }));
    versions = meta.filter((row) =>
      ['p2.5.workspace', 'p2.5.repositories', 'p2.5.artifacts'].includes(row.key)
    );
    if (versions.length !== 3) {
      console.error('[rollback-p25] schemaMeta.p2.5.* 不完整，可能尚未升级到 P2.5：', meta);
      process.exit(2);
    }
    const repositories = db.prepare('SELECT * FROM codeRepositories ORDER BY id').all();
    const jobs = db.prepare('SELECT * FROM workspaceJobs ORDER BY id').all();
    const artifacts = db.prepare('SELECT * FROM workspaceArtifacts ORDER BY id').all();
    report = {
      at: new Date().toISOString(),
      database: DB_FILE,
      schemaMeta: meta,
      counts: {
        repositories: repositories.length,
        jobs: jobs.length,
        activeJobs: jobs.filter((row) => ['queued', 'cloning', 'ready', 'submitting'].includes(row.status)).length,
        artifacts: artifacts.length
      },
      repositories,
      jobs,
      artifacts
    };
  } finally {
    close();
  }

  const outDir = path.join(DATA_DIR, 'exports');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `p25-rollback-${report.at.replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));

  const flagsFile = path.join(DATA_DIR, 'p25-flags.json');
  let flags = {};
  if (fs.existsSync(flagsFile)) {
    try {
      flags = JSON.parse(fs.readFileSync(flagsFile, 'utf8'));
    } catch {
      flags = {};
    }
  }
  if (!exportOnly) {
    flags.PMS_P25_WORKSPACE = false;
    fs.writeFileSync(flagsFile, JSON.stringify(flags, null, 2));
  }

  console.log('[rollback-p25] 校验通过：schemaMeta', versions.map((row) => row.key).join(', '));
  console.log('[rollback-p25] 已导出：', file);
  console.log('[rollback-p25] 计数：', JSON.stringify(report.counts));
  if (report.counts.activeJobs) {
    console.log('[rollback-p25] 仍有活跃任务，请执行：node scripts/workspace-cleanup.mjs --all');
  }
  console.log(
    exportOnly
      ? '[rollback-p25] 仅导出，未修改开关'
      : `[rollback-p25] 开关已关闭：${flagsFile}（接口统一 404 FEATURE_DISABLED）`
  );
  console.log('[rollback-p25] 表、已提交的需求附件与审计保留；重新开启后继续生效');
}

main();
