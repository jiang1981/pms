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

/** 返回指定周偏移（0=本周）的时间窗 */
export function statusUpdateWeekWindow(now = new Date(), offsetWeeks = 0) {
  const start = addDays(startOfWeekDate(now), offsetWeeks * 7);
  const end = addDays(start, 6);
  const expectedAt = isoAt(addDays(start, 4), 18);
  const overdueAt = isoAt(addDays(start, 7), 9);
  return {
    periodStart: toDateStr(start),
    periodEnd: toDateStr(end),
    expectedAt,
    overdueAt,
    due: now.getTime() > new Date(expectedAt).getTime(),
    overdue: now.getTime() > new Date(overdueAt).getTime()
  };
}

/**
 * P2c：周一 09:00 后同时给出“补交上一周期”和“本周”两个窗口，默认补交上一周期。
 * 其他时刻只有本周窗口。
 */
export function statusUpdateWindowOptions(now = new Date()) {
  const thisWeek = statusUpdateWeekWindow(now, 0);
  const previousWeek = statusUpdateWeekWindow(now, -1);
  const mondayAfterNine = now.getDay() === 1 && now.getHours() >= 9;
  const options = mondayAfterNine
    ? [
        { key: 'previous', label: '补交上一周期', ...previousWeek },
        { key: 'current', label: '本周', ...thisWeek }
      ]
    : [{ key: 'current', label: '本周', ...thisWeek }];
  return {
    current: mondayAfterNine ? { ...previousWeek, key: 'previous' } : { ...thisWeek, key: 'current' },
    options
  };
}

/** 返回指定时刻所在周的周期与截止时间 */
export function statusUpdateWindowAt(now = new Date()) {
  return statusUpdateWindowOptions(now).current;
}

export function currentStatusUpdateWindow(now = new Date()) {
  return statusUpdateWindowAt(now);
}
