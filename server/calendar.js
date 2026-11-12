import { configValue } from './db.js';

/**
 * 工作日口径：仅按周一至周五，不再支持节假日/调休覆盖与成员请假。
 * 预计完工、延期工作日、里程碑延期、预警起算与健康度统一走这里。
 */

const DAY = 86400000;

function parse(value) {
  const [year, month, day] = String(value).split('-').map(Number);
  return new Date(Date.UTC(year, (month || 1) - 1, day || 1));
}

function format(date) {
  return date.toISOString().slice(0, 10);
}

function weekdayOf(value) {
  return parse(value).getUTCDay();
}

export function isCalendarWorkday(value) {
  const weekday = weekdayOf(value);
  return weekday >= 1 && weekday <= 5;
}

/** 某成员当天可用工时：非工作日 0，工作日取每日标准可用工时。 */
export function availableHours(date) {
  if (!isCalendarWorkday(date)) return 0;
  return Math.max(0, Number(configValue('dailyAvailableHours', 8)) || 0);
}

/** 一周可用工时，用于资源负荷分母。 */
export function weekCapacity(weekStart) {
  let total = 0;
  const start = parse(weekStart);
  for (let index = 0; index < 7; index += 1) {
    total += availableHours(format(new Date(start.getTime() + index * DAY)));
  }
  return Math.round(total * 100) / 100;
}
