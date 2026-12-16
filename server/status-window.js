import { toDateStr } from './date.js';

/**
 * 项目周状态的时间窗（契约 §5.1）：
 * - 周期：周一 00:00 至周日 24:00；
 * - 期望：本周五 18:00 前更新；
 * - 逾期：下周一 09:00 仍未更新。
 * 纯函数，不触碰数据库；接口与测试共用同一口径。
 */

function startOfWeekDate(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(`${value}T00:00:00`);
  const day = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - day);
  date.setHours(0, 0, 0, 0);
  return date;
}

function addDays(date, days) {
  const next = new Date(date.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

function isoAt(date, hour) {
  const next = new Date(date.getTime());
  next.setHours(hour, 0, 0, 0);
  return next.toISOString();
}

/** 返回指定时刻所在周的周期与截止时间 */
export function statusUpdateWindowAt(now = new Date()) {
  let start = startOfWeekDate(now);
  // 周一 09:00 起，上一周期的周状态进入逾期提醒；此时以“待补交周期”为窗口
  if (now.getDay() === 1 && now.getHours() >= 9) {
    start = addDays(start, -7);
  }
  const end = addDays(start, 6);
  const expectedAt = isoAt(addDays(start, 4), 18);
  const overdueAt = isoAt(addDays(start, 7), 9);
  const time = now.getTime();
  return {
    periodStart: toDateStr(start),
    periodEnd: toDateStr(end),
    expectedAt,
    overdueAt,
    due: time > new Date(expectedAt).getTime(),
    overdue: time > new Date(overdueAt).getTime()
  };
}

export function currentStatusUpdateWindow(now = new Date()) {
  return statusUpdateWindowAt(now);
}
