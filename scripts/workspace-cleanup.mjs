#!/usr/bin/env node
/**
 * P2.5 临时工作区清理脚本（契约 pms-workspace-contract §9 回滚步骤 3）：
 * - 默认 dry-run：列出活跃任务与目录，不做修改；
 * - --all：终止克隆进程、删除全部活跃任务目录，状态置 destroyed，逐条写审计；
 * - 已提交的需求附件与表数据保留；不依赖服务进程，可在停机或回滚时执行。
 * 用法：node scripts/workspace-cleanup.mjs [--all] [--json]
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const apply = args.has('--all');
const asJson = args.has('--json');

async function main() {
  if (!process.env.PMS_DATA_DIR) process.env.PMS_DATA_DIR = path.join(ROOT, 'data');
  const { db } = await import('../server/db.js');
  const { destroyAllWorkspaces } = await import('../server/workspace-service.js');
  const active = db
    .prepare(
      "SELECT jobKey, status, workspacePath, expiresAt FROM workspaceJobs WHERE status IN ('queued','cloning','ready','submitting') ORDER BY id"
    )
    .all();
  if (!apply) {
    const report = { dryRun: true, active: active.length, jobs: active };
    if (asJson) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`[workspace-cleanup] dry-run：${active.length} 个活跃任务`);
      for (const job of active) console.log(`  - ${job.jobKey} ${job.status} ${job.workspacePath}`);
      console.log('[workspace-cleanup] 确认后追加 --all 执行清理');
    }
    return;
  }
  const result = destroyAllWorkspaces({ status: 'destroyed', reason: '回滚脚本清理活跃工作区' });
  if (asJson) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`[workspace-cleanup] 已销毁 ${result.destroyed} 个活跃工作区`);
    for (const jobId of result.jobs) console.log(`  - ${jobId}`);
    console.log('[workspace-cleanup] 表数据、已提交附件与审计保留');
  }
}

main().catch((error) => {
  console.error('[workspace-cleanup] 执行失败：', error?.message || error);
  process.exitCode = 1;
});
