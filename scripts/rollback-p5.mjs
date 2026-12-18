#!/usr/bin/env node
/**
 * P5a 制品与发布回滚脚本（契约 §10.4）：
 * 1) 校验 schemaMeta.p5.artifacts / p5.release / p5.device / p5.rollout 是否已落盘；
 * 2) 若有 deploying 发布且未 --force，拒绝执行（先人工 pause 更安全）；
 * 3) 导出制品元数据、发布单、通道指针到 data/exports/p5-rollback-*.json；
 * 4) 写 data/p5-flags.json 关闭 PMS_P5_ARTIFACT / PMS_P5_RELEASE / PMS_P5_UPGRADE；
 * 5) 不删除表、制品文件与审计，重新开启后继续。
 * 用法：node scripts/rollback-p5.mjs [--export-only] [--force] [--keep-deploying]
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
const force = args.has('--force');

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
    console.error(`[rollback-p5] 数据库不存在：${DB_FILE}`);
    process.exit(1);
  }
  const { db, close } = openDatabase();
  let report;
  let versions = [];
  let deploying = [];
  try {
    const meta = db
      .prepare("SELECT key, value FROM schemaMeta WHERE key LIKE 'p5.%' ORDER BY key")
      .all()
      .map((row) => ({ key: row.key, value: row.value }));
    versions = meta.filter((row) => ['p5.artifacts', 'p5.release', 'p5.device', 'p5.rollout'].includes(row.key));
    if (versions.length !== 4) {
      console.error('[rollback-p5] schemaMeta.p5.* 不完整，可能尚未升级到 P5b：', meta);
      process.exit(2);
    }
    deploying = db
      .prepare("SELECT id, code, softwareId, channel, platform FROM upgradeReleases WHERE status = 'deploying'")
      .all();
    if (deploying.length && !force && !exportOnly) {
      console.error(
        '[rollback-p5] 仍有灰度中的发布，请先 pause 或使用 --force：',
        deploying.map((row) => row.code).join(', ')
      );
      process.exit(3);
    }
    const artifacts = db.prepare('SELECT * FROM softwareArtifacts ORDER BY id').all();
    const releases = db.prepare('SELECT * FROM upgradeReleases ORDER BY id').all();
    const pointers = db.prepare('SELECT * FROM upgradeChannelVersions ORDER BY id').all();
    const events = db.prepare('SELECT COUNT(*) AS count FROM upgradeEvents').get();
    const devices = db.prepare('SELECT * FROM upgradeDevices ORDER BY id').all();
    const groups = db.prepare('SELECT * FROM upgradeDeviceGroups ORDER BY id').all();
    const deployments = db.prepare('SELECT * FROM upgradeDeployments ORDER BY id').all();
    report = {
      at: new Date().toISOString(),
      database: DB_FILE,
      schemaMeta: meta,
      counts: {
        artifacts: artifacts.length,
        releases: releases.length,
        channelPointers: pointers.length,
        upgradeEvents: Number(events?.count || 0),
        devices: devices.length,
        deviceGroups: groups.length,
        deployments: deployments.length,
        deploying: deploying.length
      },
      deploying,
      artifacts,
      releases,
      channelPointers: pointers,
      devices,
      deviceGroups: groups,
      deployments
    };
  } finally {
    close();
  }

  const outDir = path.join(DATA_DIR, 'exports');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `p5-rollback-${report.at.replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));

  const flagsFile = path.join(DATA_DIR, 'p5-flags.json');
  let flags = {};
  if (fs.existsSync(flagsFile)) {
    try {
      flags = JSON.parse(fs.readFileSync(flagsFile, 'utf8'));
    } catch {
      flags = {};
    }
  }
  if (!exportOnly) {
    flags.PMS_P5_ARTIFACT = false;
    flags.PMS_P5_RELEASE = false;
    flags.PMS_P5_UPGRADE = false;
    fs.writeFileSync(flagsFile, JSON.stringify(flags, null, 2));
  }

  console.log('[rollback-p5] 校验通过：schemaMeta', versions.map((row) => row.key).join(', '));
  console.log('[rollback-p5] 已导出：', file);
  console.log('[rollback-p5] 计数：', JSON.stringify(report.counts));
  if (deploying.length) {
    console.log('[rollback-p5] 注意：仍有灰度中发布，已按 --force 继续；建议人工暂停并记录原因');
  }
  console.log(
    exportOnly
      ? '[rollback-p5] 仅导出，未修改开关'
      : `[rollback-p5] 开关已关闭：${flagsFile}（制品/发布接口 404，设备侧升级停止）`
  );
  console.log('[rollback-p5] 表、制品文件与审计保留；重新开启后继续生效');
}

main();
