export function toDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDate(value) {
  return new Date(`${value}T00:00:00`);
}

export function addDays(value, days) {
  const date = typeof value === 'string' ? parseDate(value) : new Date(value);
  date.setDate(date.getDate() + days);
  return date;
}

export function offsetDate(days) {
  return toDateStr(addDays(new Date(), days));
}

export function offsetIso(days, hour = 10, minute = 0) {
  const date = addDays(new Date(), days);
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

export function startOfWeek(value = new Date()) {
  const date = typeof value === 'string' ? parseDate(value) : new Date(value);
  const day = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - day);
  return toDateStr(date);
}

export function endOfWeek(value = new Date()) {
  const start = startOfWeek(value);
  return toDateStr(addDays(start, 6));
}

export function shiftWeek(weekStart, weeks) {
  return toDateStr(addDays(weekStart, weeks * 7));
}

export function isoWeekNumber(value = new Date()) {
  const date = typeof value === 'string' ? parseDate(value) : new Date(value);
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayNr = (target.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNr + 3);
  const firstThursday = new Date(target.getFullYear(), 0, 4);
  const firstDayNr = (firstThursday.getDay() + 6) % 7;
  firstThursday.setDate(firstThursday.getDate() - firstDayNr + 3);
  return 1 + Math.round((target - firstThursday) / 604800000);
}

export function shortDate(value) {
  if (!value) return '—';
  const date = parseDate(value);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function dateRangeLabel(start, end) {
  if (!start || !end) return '未设置周期';
  const a = parseDate(start);
  const b = parseDate(end);
  return `${a.getMonth() + 1}月${a.getDate()}日 - ${b.getMonth() + 1}月${b.getDate()}日`;
}

export function daysBetween(from, to) {
  return Math.ceil((parseDate(to) - parseDate(from)) / 86400000);
}

export function timeAgo(value) {
  if (!value) return '';
  const diff = Date.now() - new Date(value).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  const date = new Date(value);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function friendlyDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
