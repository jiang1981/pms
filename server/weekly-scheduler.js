import { p3Flag } from './p3-flags.js';
import {
  retryFailedWeeklyRuns,
  runWeeklyAutoLock,
  runWeeklyEscalations,
  runWeeklyReminders,
  startupCatchup
} from './weekly-report.js';
import { shanghaiClock, shanghaiDateStr } from './weekly-period.js';

/**
 * P3 周报调度（契约 §6）：
 * - 次周一 02:00 生成上一期周报；02:05 待确认提醒；09:00 截止提醒；09:05/14:00 逾期提醒；
 * - 每小时自动锁定 confirmed 超过 24 小时的周报；
 * - 启动时 02:00–12:00 补跑当天缺失的生成；
 * - PMS_P3_SCHEDULER=0 时全部停止，只保留手动生成。
 */

const TICK_MS = Math.max(Number(process.env.PMS_WEEKLY_SCAN_MS) || 60000, 5000);
let timer = null;
let running = false;
const lastFired = new Map();

function dueOnce(key, clock, target, now) {
  if (clock < target) return false;
  // I1：按上海自然日去重，避免同一小时后每小时重复整批生成/提醒
  const dayKey = `${key}:${shanghaiDateStr(now)}`;
  if (lastFired.get(key) === dayKey) return false;
  lastFired.set(key, dayKey);
  return true;
}

function tick() {
  if (running || !p3Flag('scheduler') || !p3Flag('weekly')) return;
  running = true;
  try {
    const now = new Date();
    const clock = shanghaiClock(now);
    // 02:00 之后首次心跳触发生成，避免非整点启动错过窗口
    if (dueOnce('generate', clock, '02:00', now)) {
      try {
        startupCatchup(now);
      } catch (error) {
        console.error('[weekly] 生成失败：', error.message);
      }
    }
    if (dueOnce('confirm-todo', clock, '02:05', now)) {
      try {
        runWeeklyReminders(now, { stage: 'deadline' });
      } catch (error) {
        console.error('[weekly] 待确认提醒失败：', error.message);
      }
    }
    if (dueOnce('deadline', clock, '09:00', now)) {
      try {
        runWeeklyReminders(now, { stage: 'deadline' });
      } catch (error) {
        console.error('[weekly] 截止提醒失败：', error.message);
      }
    }
    if (dueOnce('overdue-morning', clock, '09:05', now)) {
      try {
        runWeeklyReminders(now, { stage: 'overdue' });
      } catch (error) {
        console.error('[weekly] 逾期提醒失败：', error.message);
      }
    }
    if (dueOnce('overdue-afternoon', clock, '14:00', now)) {
      try {
        runWeeklyReminders(now, { stage: 'overdue' });
      } catch (error) {
        console.error('[weekly] 逾期提醒失败：', error.message);
      }
    }
    // 自动锁定每小时执行一次（查询本身只扫 confirmed 行，代价可控）
    try {
      runWeeklyAutoLock(now);
    } catch (error) {
      console.error('[weekly] 自动锁定失败：', error.message);
    }
    try {
      runWeeklyEscalations(now);
    } catch (error) {
      console.error('[weekly] 升级提醒失败：', error.message);
    }
    try {
      retryFailedWeeklyRuns(now);
    } catch (error) {
      console.error('[weekly] 失败重试失败：', error.message);
    }
  } finally {
    running = false;
  }
}

export function startWeeklyScheduler() {
  if (timer || !p3Flag('scheduler') || !p3Flag('weekly')) return null;
  timer = setInterval(tick, TICK_MS);
  if (typeof timer.unref === 'function') timer.unref();
  // 启动即做一次补跑检查（02:00–12:00 且当天缺失才实际生成）；
  // 与首个心跳共用 dueOnce，避免同一生成窗口被启动补跑和 tick 各执行一次
  setTimeout(() => {
    try {
      if (!p3Flag('scheduler') || !p3Flag('weekly')) return;
      const now = new Date();
      if (dueOnce('generate', shanghaiClock(now), '02:00', now)) startupCatchup(now);
    } catch (error) {
      console.error('[weekly] 启动补跑失败：', error.message);
    }
  }, 2000).unref?.();
  console.log('[weekly] 周报调度已启动');
  return timer;
}

export function stopWeeklyScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
