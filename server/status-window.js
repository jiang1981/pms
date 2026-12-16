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
 * P2c/P2 终验：始终给出“本周”和“补交上一周期”两个窗口，默认补交上一周期仅在
 * 周一 09:00 后成立；其它时刻默认本周，但允许补交上一周期（详情页入口可能随时出现）。
 */
export function statusUpdateWindowOptions(now = new Date()) {
  const thisWeek = statusUpdateWeekWindow(now, 0);
  const previousWeek = statusUpdateWeekWindow(now, -1);
  const mondayAfterNine = now.getDay() === 1 && now.getHours() >= 9;
  const currentOption = { key: 'current', label: '本周', ...thisWeek };
  const previousOption = { key: 'previous', label: '补交上一周期', ...previousWeek };
  const options = mondayAfterNine ? [previousOption, currentOption] : [currentOption, previousOption];
  return {
    current: mondayAfterNine ? previousOption : currentOption,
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
