#!/usr/bin/env node
/**
 * P5c 保留期清理任务：
 * - 默认 dry-run：只列出保留期已过的软删制品，不删文件、不写审计；
 * - --apply：删除本地与 NAS 文件、删除记录，并逐条写 artifact_retention_purge 审计；
 * - 周期由 appConfig.artifactRetentionSweepHours 控制（服务进程内调度），
 *   自动执行需 artifactRetentionAutoPurge=true。
 * 用法：node scripts/p5-retention.mjs [--apply] [--limit=200] [--json]
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const asJson = args.has('--json');
const limitArg = [...args].find((item) => item.startsWith('--limit='));
const limit = Math.max(1, Number(limitArg?.split('=')[1]) || 200);

async function main() {
  if (!process.env.PMS_DATA_DIR) process.env.PMS_DATA_DIR = path.join(ROOT, 'data');
  const { runArtifactRetention } = await import('../server/artifact-service.js');
  const result = runArtifactRetention({ dryRun: !apply, actor: 'system', ctx: { actorType: 'system' }, limit });
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.dryRun) {
    console.log(`[p5-retention] dry-run：${result.scanned} 个制品已过保留期，共 ${result.bytes} 字节`);
    for (const item of result.candidates) {
      console.log(`  - #${item.id} ${item.fileName}（保留至 ${item.retentionUntil || '—'}）`);
    }
    console.log('[p5-retention] 确认无误后追加 --apply 执行清理');
  } else {
    console.log(`[p5-retention] 已清理 ${result.purged.length} 个制品，共 ${result.bytes} 字节`);
    for (const item of result.purged) {
      console.log(`  - #${item.id} ${item.fileName}`);
    }
  }
}

main().catch((error) => {
  console.error('[p5-retention] 执行失败：', error?.message || error);
  process.exitCode = 1;
});
