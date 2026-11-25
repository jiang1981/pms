export function parseLocalDate(value: string) {
  return new Date(`${value}T00:00:00`);
}

export function toDateInput(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(value: string | Date, days: number) {
  const date = typeof value === 'string' ? parseLocalDate(value) : new Date(value);
  date.setDate(date.getDate() + days);
  return date;
}

export function startOfWeek(value: string | Date = new Date()) {
  const date = typeof value === 'string' ? parseLocalDate(value) : new Date(value);
  const day = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - day);
  return toDateInput(date);
}

export function endOfWeek(value: string | Date = new Date()) {
  return toDateInput(addDays(startOfWeek(value), 6));
}

export function formatDate(value?: string | null, withYear = false) {
  if (!value) return '未设置';
  const date = parseLocalDate(value);
  const showYear = withYear || date.getFullYear() !== new Date().getFullYear();
  return showYear
    ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
    : `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function formatDateRange(start?: string | null, end?: string | null) {
  if (!start && !end) return '周期未设置';
  if (!start) return `截至 ${formatDate(end)}`;
  if (!end) return `${formatDate(start)} 开始`;
  return `${formatDate(start)} - ${formatDate(end)}`;
}

/** 时间统一口径：今年只写「11月25日 14:30」，跨年补年份，避免出现 2026.11.25 / 11/25 等多种写法 */
export function formatDateTime(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  const pad = (number: number) => String(number).padStart(2, '0');
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  const prefix = date.getFullYear() === new Date().getFullYear() ? '' : `${date.getFullYear()}年`;
  return `${prefix}${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 紧凑时间（列表行内）：固定不带年份，与 formatDateTime 同一「月日 时:分」写法 */
export function formatShortDateTime(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  const pad = (number: number) => String(number).padStart(2, '0');
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function timeAgo(value?: string | null) {
  if (!value) return '';
  const diff = Date.now() - new Date(value).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return formatDate(toDateInput(new Date(value)));
}

export function greeting() {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 12) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

export function todayLabel() {
  const date = new Date();
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return `${date.getMonth() + 1}月${date.getDate()}日 · ${weekdays[date.getDay()]}`;
}

export function weekLabel(date: string) {
  const parsed = parseLocalDate(date);
  return `${parsed.getFullYear()} 年第 ${isoWeekNumber(parsed)} 周`;
}

export function isoWeekNumber(date: Date) {
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayNr = (target.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNr + 3);
  const firstThursday = new Date(target.getFullYear(), 0, 4);
  const firstDayNr = (firstThursday.getDay() + 6) % 7;
  firstThursday.setDate(firstThursday.getDate() - firstDayNr + 3);
  return 1 + Math.round((target.getTime() - firstThursday.getTime()) / 604800000);
}

export function remainingLabel(daysLeft: number | null, endDate: string | null) {
  if (!endDate) return '周期未设置';
  if (daysLeft === null) return formatDate(endDate);
  if (daysLeft < 0) return `已逾期 ${Math.abs(daysLeft)} 天`;
  if (daysLeft === 0) return '今天截止';
  return `剩余 ${daysLeft} 天`;
}

/** 头像首字：中文取第一个字，英文/拼音取首字母大写，空值或纯符号回退为 ? */
export function avatarInitial(name?: string | null) {
  const cleaned = (name ?? '').trim().replace(/^[^\p{L}\p{N}]+/u, '');
  const first = Array.from(cleaned)[0];
  return first ? first.toUpperCase() : '?';
}

export function percent(value: number) {
  return `${Math.round(value)}%`;
}

export function pluralProjects(count: number) {
  return `${count} 个项目`;
}
