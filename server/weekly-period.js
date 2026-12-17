/**
 * P3 周报周期计算（契约 §4.3）：
 * - 时区固定 Asia/Shanghai（+08:00，无夏令时），日期存 `YYYY-MM-DD`，时间戳带 +08:00 偏移；
 * - 周周期为自然 ISO 周（周一 00:00 – 周日 24:00），periodKey = `YYYY-Www`；
 * - 双周周期以锚点（默认 2027-01-04，周一）起 14 天滚动，periodKey = `YYYY-Bww`（取周期起始日的 ISO 周）；
 * - 生成：周期结束次日 02:00；确认截止：周期结束次日 09:00。
 */

export const WEEKLY_DEFAULT_ANCHOR = '2027-01-04';
const DAY_MS = 86400000;

function pad(value) {
  return String(value).padStart(2, '0');
}

/** `YYYY-MM-DD` → UTC 零点 Date（只做日期算术，不参与本地时区换算） */
export function toUtcDate(dateStr) {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!matched) return null;
  const date = new Date(Date.UTC(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3])));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(dateStr, days) {
  const date = toUtcDate(dateStr);
  if (!date) return '';
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return formatDate(date);
}

export function diffDays(from, to) {
  const start = toUtcDate(from);
  const end = toUtcDate(to);
  if (!start || !end) return 0;
  return Math.round((end.getTime() - start.getTime()) / DAY_MS);
}

/** 上海本地日期（服务端可能跑在 UTC） */
export function shanghaiDateStr(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

/** 上海本地 `YYYY-MM-DDTHH:mm:ss+08:00` */
export function shanghaiStamp(dateStr, time = '00:00:00') {
  return `${dateStr}T${time}+08:00`;
}

/** 当前上海本地 ISO 时间戳（秒级，固定 +08:00） */
export function shanghaiNowIso(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 19) + '+08:00';
}

/** 当前上海本地时刻 `HH:mm` */
export function shanghaiClock(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(11, 16);
}

/** ISO 8601 周：(年, 周)；跨年周按 ISO 归属年 */
export function isoWeekInfo(dateStr) {
  const date = toUtcDate(dateStr);
  if (!date) return null;
  const weekday = (date.getUTCDay() + 6) % 7;
  const thursday = new Date(date.getTime() + (3 - weekday) * DAY_MS);
  const year = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Weekday = (jan4.getUTCDay() + 6) % 7;
  const week1Monday = new Date(Date.UTC(year, 0, 4 - jan4Weekday));
  const week = Math.floor((thursday.getTime() - week1Monday.getTime()) / (7 * DAY_MS)) + 1;
  return { year, week };
}

/** ISO 周 → 该周周一日期 */
export function isoWeekStart(year, week) {
  const jan4 = new Date(Date.UTC(Number(year), 0, 4));
  const jan4Weekday = (jan4.getUTCDay() + 6) % 7;
  const monday = new Date(
    Date.UTC(Number(year), 0, 4 - jan4Weekday + (Number(week) - 1) * 7)
  );
  return formatDate(monday);
}

/** 自然周周期：包含该日期的周一–周日 */
export function weeklyPeriod(dateStr) {
  const date = toUtcDate(dateStr);
  if (!date) return null;
  const weekday = (date.getUTCDay() + 6) % 7;
  const start = formatDate(new Date(date.getTime() - weekday * DAY_MS));
  const info = isoWeekInfo(start);
  return {
    periodType: 'weekly',
    periodKey: `${info.year}-W${pad(info.week)}`,
    periodStart: start,
    periodEnd: addDays(start, 6)
  };
}

/** 双周周期：以锚点为起点 14 天滚动，支持锚点之前的日期 */
export function biweeklyPeriod(dateStr, anchor = WEEKLY_DEFAULT_ANCHOR) {
  const date = toUtcDate(dateStr);
  const origin = toUtcDate(anchor);
  if (!date || !origin) return null;
  // 锚点不在周一时按所在自然周周一校正，保证周期始终从周一开始
  const originWeekday = (origin.getUTCDay() + 6) % 7;
  const base = formatDate(new Date(origin.getTime() - originWeekday * DAY_MS));
  const offset = Math.floor(diffDays(base, dateStr) / 14);
  const start = addDays(base, offset * 14);
  const info = isoWeekInfo(start);
  return {
    periodType: 'biweekly',
    periodKey: `${info.year}-B${pad(info.week)}`,
    periodStart: start,
    periodEnd: addDays(start, 13)
  };
}

/** 按项目周期配置取包含该日期的周期 */
export function periodAt(dateStr, { cycle = 'weekly', anchor = WEEKLY_DEFAULT_ANCHOR } = {}) {
  return cycle === 'biweekly' ? biweeklyPeriod(dateStr, anchor) : weeklyPeriod(dateStr);
}

/** 解析 periodKey；与项目周期不匹配或不对齐时返回 null */
export function periodByKey(periodKey, { cycle = 'weekly', anchor = WEEKLY_DEFAULT_ANCHOR } = {}) {
  const matched = /^(\d{4})-([WB])(\d{2})$/.exec(String(periodKey || '').trim());
  if (!matched) return null;
  const kind = matched[2] === 'B' ? 'biweekly' : 'weekly';
  if (kind !== (cycle === 'biweekly' ? 'biweekly' : 'weekly')) return null;
  const year = Number(matched[1]);
  const week = Number(matched[3]);
  if (week < 1 || week > 53) return null;
  const start = isoWeekStart(year, week);
  if (kind === 'weekly') {
    const period = weeklyPeriod(start);
    return period?.periodKey === periodKey ? period : null;
  }
  const period = biweeklyPeriod(start, anchor);
  // 双周周期必须与锚点对齐，且起始日 ISO 周与 key 一致
  return period?.periodKey === periodKey ? period : null;
}

/** 当前周期（今天所在周期） */
export function currentPeriod(now = new Date(), options = {}) {
  return periodAt(shanghaiDateStr(now), options);
}

/** 上一个完整周期：周期结束日必须早于今天（周一 02:00 取刚结束的自然周） */
export function lastCompletedPeriod(now = new Date(), options = {}) {
  const today = shanghaiDateStr(now);
  let period = periodAt(addDays(today, -1), options);
  if (period && period.periodEnd >= today) period = previousPeriod(period, options);
  return period;
}

export function previousPeriod(period, options = {}) {
  if (!period) return null;
  return periodAt(addDays(period.periodStart, -1), options);
}

export function nextPeriod(period, options = {}) {
  if (!period) return null;
  return periodAt(addDays(period.periodEnd, 1), options);
}

/** 周期时间窗：源数据截止、应生成时间、应确认截止 */
export function periodWindow(period) {
  if (!period) return null;
  const nextDay = addDays(period.periodEnd, 1);
  return {
    sourceCutoffAt: shanghaiStamp(period.periodEnd, '23:59:59'),
    generateDueAt: shanghaiStamp(nextDay, '02:00:00'),
    confirmDeadlineAt: shanghaiStamp(nextDay, '09:00:00')
  };
}

/** 周期是否已结束（结束日当天仍算未结束，与日报 cutoff 口径一致） */
export function isPeriodClosed(period, now = new Date()) {
  if (!period) return false;
  return shanghaiDateStr(now) > period.periodEnd;
}

/**
 * 周期预览：默认包含当前周期在内的 count 个（向前回溯），
 * 便于负责人补生成历史期；按 periodStart 倒序返回当前期在首位。
 */
export function periodOptions(now = new Date(), options = {}, count = 6) {
  const size = Math.min(Math.max(Number(count) || 6, 1), 26);
  const today = shanghaiDateStr(now);
  const list = [];
  let cursor = periodAt(today, options);
  for (let index = 0; index < size && cursor; index += 1) {
    const window = periodWindow(cursor);
    list.push({
      ...cursor,
      ...window,
      isCurrent: cursor.periodKey === periodAt(today, options)?.periodKey,
      closed: isPeriodClosed(cursor, now)
    });
    cursor = previousPeriod(cursor, options);
  }
  return list;
}

/** 周期键比较（按起始日排序） */
export function comparePeriods(left, right) {
  return String(left?.periodStart || '').localeCompare(String(right?.periodStart || ''));
}

/** 补交日报的所属周期：按报告日所在周期（上一期）计算 */
export function periodKeyOfDate(dateStr, options = {}) {
  return periodAt(dateStr, options)?.periodKey || '';
}

export function normalizeCycle(value, fallback = 'weekly') {
  if (value === 'biweekly') return 'biweekly';
  if (value === 'weekly') return 'weekly';
  return fallback === 'biweekly' ? 'biweekly' : 'weekly';
}
