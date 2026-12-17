import { configValue, db } from './db.js';
import { toDateStr } from './date.js';
import { p15Flag } from './p15-flags.js';

/**
 * P1.5 SLA 计算（契约 §5）：
 * - 工作日 09:00–18:00（Asia/Shanghai），周末与 workCalendarHolidays 跳过；
 * - P0 可按 issueSlaP0Calendar 切 24×7；
 * - 响应时钟：创建 → 首次响应；解决时钟：创建/重开 → resolved；
 * - at_risk = 已用 ≥ issueSlaAtRiskPercent（默认 80%）。
 * 本模块只做纯计算，不写库（扫描器负责落库与提醒）。
 */

export const ACTIVE_ISSUE_STATUSES = ['open', 'in_progress', 'reopened'];

export const SEVERITIES = ['P0', 'P1', 'P2', 'P3'];

export const SLA_DEFAULTS = {
  P0: { response: 30, resolve: 240 },
  P1: { response: 120, resolve: 1440 },
  P2: { response: 480, resolve: 4320 },
  // 7 个工作日 × 9 小时
  P3: { response: 1440, resolve: 3780 }
};

function cfgNumber(key, fallback) {
  const value = Number(configValue(key, fallback));
  return Number.isFinite(value) ? value : fallback;
}

export function workHours() {
  const start = Math.min(23, Math.max(0, cfgNumber('issueSlaWorkStartHour', 9)));
  const end = Math.min(24, Math.max(start + 1, cfgNumber('issueSlaWorkEndHour', 18)));
  return { start, end };
}

export function isHoliday(dateStr) {
  try {
    return Boolean(db.prepare('SELECT 1 FROM workCalendarHolidays WHERE date = ?').get(dateStr));
  } catch {
    return false;
  }
}

function startOfDay(date) {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function isWorkday(date) {
  const weekday = date.getDay();
  return weekday >= 1 && weekday <= 5 && !isHoliday(toDateStr(date));
}

function nextWorkdayStart(date) {
  const cursor = startOfDay(date);
  const { start } = workHours();
  for (let guard = 0; guard < 800; guard += 1) {
    if (isWorkday(cursor)) {
      cursor.setHours(start, 0, 0, 0);
      return cursor;
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  return cursor;
}

function asDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? new Date() : new Date(value);
  if (!value) return new Date();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** 在 workday / 24x7 日历上相加分钟数 */
export function addBusinessMinutes(from, minutes, calendar = 'workday') {
  const amount = Math.max(0, Number(minutes) || 0);
  const origin = asDate(from);
  if (calendar === '24x7') return new Date(origin.getTime() + amount * 60000);
  const { start, end } = workHours();
  let cursor = new Date(origin);
  let remaining = amount;
  for (let guard = 0; guard < 800; guard += 1) {
    const minutesOfDay = cursor.getHours() * 60 + cursor.getMinutes();
    if (!isWorkday(cursor) || minutesOfDay < start * 60) {
      cursor = nextWorkdayStart(cursor);
      continue;
    }
    const dayEnd = new Date(cursor);
    dayEnd.setHours(end, 0, 0, 0);
    if (cursor >= dayEnd) {
      const next = startOfDay(cursor);
      next.setDate(next.getDate() + 1);
      cursor = nextWorkdayStart(next);
      continue;
    }
    const available = (dayEnd.getTime() - cursor.getTime()) / 60000;
    if (remaining <= available) return new Date(cursor.getTime() + remaining * 60000);
    remaining -= available;
    const next = startOfDay(dayEnd);
    next.setDate(next.getDate() + 1);
    cursor = nextWorkdayStart(next);
  }
  return cursor;
}

/** 两个时间点之间的有效工作分钟数（b 早于 a 时返回 0） */
export function businessMinutesBetween(from, to, calendar = 'workday') {
  const startDate = asDate(from);
  const endDate = asDate(to);
  if (endDate <= startDate) return 0;
  if (calendar === '24x7') return (endDate.getTime() - startDate.getTime()) / 60000;
  const { start, end } = workHours();
  let cursor = new Date(startDate);
  let total = 0;
  for (let guard = 0; guard < 800 && cursor < endDate; guard += 1) {
    if (!isWorkday(cursor)) {
      cursor = nextWorkdayStart(new Date(startOfDay(cursor).getTime() + 86400000));
      continue;
    }
    const dayStart = new Date(cursor);
    dayStart.setHours(start, 0, 0, 0);
    const dayEnd = new Date(cursor);
    dayEnd.setHours(end, 0, 0, 0);
    const segmentStart = cursor > dayStart ? cursor : dayStart;
    if (segmentStart >= dayEnd) {
      cursor = nextWorkdayStart(new Date(startOfDay(cursor).getTime() + 86400000));
      continue;
    }
    const segmentEnd = endDate < dayEnd ? endDate : dayEnd;
    if (segmentEnd > segmentStart) total += (segmentEnd.getTime() - segmentStart.getTime()) / 60000;
    if (segmentEnd >= endDate) break;
    cursor = nextWorkdayStart(new Date(startOfDay(cursor).getTime() + 86400000));
  }
  return total;
}

export function calendarOf(severity) {
  const p0Calendar = String(configValue('issueSlaP0Calendar', 'workday') || 'workday');
  return severity === 'P0' && p0Calendar === '24x7' ? '24x7' : 'workday';
}

export function slaPolicy(severity) {
  // 注意：迁移期可能处于循环导入的半初始化状态，这里只用字面量，避免 TDZ
  const level = ['P0', 'P1', 'P2', 'P3'].includes(severity) ? severity : 'P1';
  const fallback = {
    P0: { response: 30, resolve: 240 },
    P1: { response: 120, resolve: 1440 },
    P2: { response: 480, resolve: 4320 },
    P3: { response: 1440, resolve: 3780 }
  }[level];
  return {
    severity: level,
    calendar: calendarOf(level),
    responseMinutes: cfgNumber(`issueSla${level}ResponseMinutes`, fallback.response),
    resolveMinutes: cfgNumber(`issueSla${level}ResolveMinutes`, fallback.resolve)
  };
}

/** 创建/严重度变更/重开时重算两个截止时间 */
export function computeSlaDeadlines({ createdAt, severity, from = null }) {
  const policy = slaPolicy(severity);
  const origin = asDate(from || createdAt);
  return {
    calendar: policy.calendar,
    responseMinutes: policy.responseMinutes,
    resolveMinutes: policy.resolveMinutes,
    responseDueAt: addBusinessMinutes(origin, policy.responseMinutes, policy.calendar).toISOString(),
    resolveDueAt: addBusinessMinutes(origin, policy.resolveMinutes, policy.calendar).toISOString()
  };
}

function parseTime(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * 实时 SLA 视图：返回 status（ok/at_risk/breached/paused/not_applicable）、
 * 截止时间、剩余工作分钟与是否逾期。列表/详情/看板共用。
 */
export function slaView(issue, now = new Date()) {
  const enabled = p15Flag('sla');
  const policy = slaPolicy(issue?.severity);
  const responseDue = parseTime(issue?.responseDueAt);
  const resolveDue = parseTime(issue?.resolveDueAt);
  const base = {
    status: 'ok',
    label: '正常',
    calendar: policy.calendar,
    responseDueAt: issue?.responseDueAt || null,
    resolveDueAt: issue?.resolveDueAt || null,
    firstResponseAt: issue?.firstResponseAt || null,
    responseRemainingMinutes: null,
    resolveRemainingMinutes: null
  };
  if (!enabled) return { ...base, status: 'not_applicable', label: '未启用' };
  const active = ['open', 'in_progress', 'reopened'].includes(String(issue?.status || ''));
  if (!active) {
    return { ...base, status: 'paused', label: '已暂停' };
  }
  const responseRemaining = issue?.firstResponseAt || !responseDue
    ? null
    : (responseDue.getTime() - now.getTime()) / 60000;
  const resolveRemaining = resolveDue ? (resolveDue.getTime() - now.getTime()) / 60000 : null;
  const breached =
    (responseRemaining !== null && responseRemaining < 0) ||
    (resolveRemaining !== null && resolveRemaining < 0);
  if (breached) {
    return {
      ...base,
      status: 'breached',
      label: '已逾期',
      responseRemainingMinutes: responseRemaining === null ? null : Math.round(responseRemaining),
      resolveRemainingMinutes: resolveRemaining === null ? null : Math.round(resolveRemaining)
    };
  }
  const threshold = Math.min(0.95, Math.max(0.5, cfgNumber('issueSlaAtRiskPercent', 80) / 100));
  const responseRisk =
    responseRemaining !== null &&
    policy.responseMinutes > 0 &&
    (policy.responseMinutes - businessMinutesBetween(now, responseDue, policy.calendar)) /
      policy.responseMinutes >=
      threshold;
  const resolveRisk =
    resolveRemaining !== null &&
    policy.resolveMinutes > 0 &&
    (policy.resolveMinutes - businessMinutesBetween(now, resolveDue, policy.calendar)) /
      policy.resolveMinutes >=
      threshold;
  return {
    ...base,
    status: responseRisk || resolveRisk ? 'at_risk' : 'ok',
    label: responseRisk || resolveRisk ? '接近超时' : '正常',
    responseRemainingMinutes: responseRemaining === null ? null : Math.round(responseRemaining),
    resolveRemainingMinutes: resolveRemaining === null ? null : Math.round(resolveRemaining)
  };
}

/** 统一逾期口径：手填目标日已过，或 SLA 已逾期（契约 §5.1/§7） */
export function isIssueOverdue(issue, now = new Date()) {
  if (!['open', 'in_progress', 'reopened'].includes(String(issue?.status || ''))) return false;
  const today = toDateStr(now);
  if (issue?.dueDate && issue.dueDate < today) return true;
  return slaView(issue, now).status === 'breached';
}
