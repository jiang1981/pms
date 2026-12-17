import { p5Config, runArtifactRetention } from './artifact-service.js';
import { p5Flag } from './p5-flags.js';

/**
 * P5c 保留期清理调度：
 * - 默认 dry-run，只统计到期候选并打日志，不删文件/不写审计；
 * - artifactRetentionAutoPurge=true 时才真正执行（逐条写审计）；
 * - 周期由 artifactRetentionSweepHours 配置（默认 24 小时，0/负数表示关闭）。
 */

const HOUR_MS = 3600000;
const TICK_MS = Math.max(Number(process.env.PMS_P5_RETENTION_SCAN_MS) || 10 * 60000, 5000);

let timer = null;
let lastRun = 0;
let running = false;

function sweepHours() {
  const value = Number(p5Config('artifactRetentionSweepHours', 24));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function autoPurge() {
  const value = String(p5Config('artifactRetentionAutoPurge', 'false')).trim().toLowerCase();
  return value === 'true' || value === '1' || value === 'yes';
}

export function runRetentionSweep({ now = new Date(), force = false } = {}) {
  if (!p5Flag('artifact')) return { skipped: 'ARTIFACT_DISABLED' };
  const hours = sweepHours();
  if (!hours) return { skipped: 'SWEEP_DISABLED' };
  if (!force && Date.now() - lastRun < hours * HOUR_MS) return { skipped: 'NOT_DUE' };
  lastRun = Date.now();
  const dryRun = !autoPurge();
  const result = runArtifactRetention({ dryRun, actor: 'system', ctx: { actorType: 'system' }, now });
  if (result.scanned) {
    console.log(
      `[p5-retention] ${dryRun ? 'dry-run' : '已清理'} ${result.scanned} 个到期制品（${result.bytes} 字节）`
    );
  }
  return result;
}

export function startP5RetentionScheduler() {
  if (timer) return timer;
  const hours = sweepHours();
  if (!hours) {
    console.log('[p5-retention] 未配置保留期清理周期，任务关闭');
    return null;
  }
  timer = setInterval(() => {
    if (running) return;
    running = true;
    try {
      runRetentionSweep();
    } catch (error) {
      console.error('[p5-retention] 清理失败：', error?.message || error);
    } finally {
      running = false;
    }
  }, TICK_MS);
  timer.unref?.();
  // 启动 5 秒后补跑一次（受周期去重，不会每小时重复）
  setTimeout(() => {
    try {
      const result = runRetentionSweep();
      if (result?.scanned) console.log(`[p5-retention] 启动扫描完成：${result.scanned} 个候选`);
    } catch (error) {
      console.error('[p5-retention] 启动扫描失败：', error?.message || error);
    }
  }, 5000).unref?.();
  console.log(`[p5-retention] 保留期清理已启动（每 ${hours} 小时，${autoPurge() ? '执行' : 'dry-run'}）`);
  return timer;
}

export function stopP5RetentionScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
