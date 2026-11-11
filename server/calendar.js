import { configValue, db } from './db.js';

/**
 * 阶段三工作日历：节假日/调休覆盖 + 成员请假。
 * 日历覆盖只影响工作日判定；没有任何覆盖数据时与「周一至周五」完全一致。
 */

const DAY = 86400000;

let exceptionCache = null;

function loadExceptions() {
  if (exceptionCache) return exceptionCache;
  const rows = db.prepare('SELECT date, type, note FROM workCalendarDays').all();
  exceptionCache = new Map(rows.map((row) => [row.date, row]));
  return exceptionCache;
}

export function invalidateCalendarCache() {
  exceptionCache = null;
}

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
  const override = loadExceptions().get(String(value).slice(0, 10));
  if (override) return override.type === 'workday';
  const weekday = weekdayOf(value);
  return weekday >= 1 && weekday <= 5;
}

export function calendarDayInfo(value) {
  const date = String(value).slice(0, 10);
  const override = loadExceptions().get(date);
  return {
    date,
    isWorkday: isCalendarWorkday(date),
    overrideType: override?.type || '',
    note: override?.note || ''
  };
}

export function calendarDays(from, to) {
  const result = [];
  if (!from || !to || from > to) return result;
  for (let cursor = parse(from); format(cursor) <= to; cursor = new Date(cursor.getTime() + DAY)) {
    result.push(calendarDayInfo(format(cursor)));
  }
  return result;
}

export function listCalendarDays(from, to) {
  const days = calendarDays(from, to);
  const leaves = listLeaves({ from, to });
  const byDate = new Map();
  for (const leave of leaves) {
    for (let cursor = parse(leave.startDate); format(cursor) <= leave.endDate; cursor = new Date(cursor.getTime() + DAY)) {
      const date = format(cursor);
      if (date < from || date > to) continue;
      const list = byDate.get(date) || [];
      list.push({
        id: leave.id,
        userName: leave.userName,
        availableHours: Number(leave.availableHours),
        reason: leave.reason
      });
      byDate.set(date, list);
    }
  }
  return days.map((day) => ({ ...day, leaves: byDate.get(day.date) || [] }));
}

export function listLeaves({ from = null, to = null, userName = null } = {}) {
  const params = [];
  let sql = 'SELECT * FROM memberLeaves WHERE 1 = 1';
  if (userName) {
    sql += ' AND userName = ?';
    params.push(userName);
  }
  if (to) {
    sql += ' AND startDate <= ?';
    params.push(to);
  }
  if (from) {
    sql += ' AND endDate >= ?';
    params.push(from);
  }
  sql += ' ORDER BY startDate, id';
  return db.prepare(sql).all(...params);
}

/** 某成员当天可用工时：非工作日 0；命中请假取请假可用工时；否则取每日标准可用工时。 */
export function availableHours(userName, date) {
  if (!isCalendarWorkday(date)) return 0;
  const rows = db
    .prepare(
      `SELECT availableHours FROM memberLeaves
       WHERE userName = ? AND startDate <= ? AND endDate >= ?
       ORDER BY availableHours ASC`
    )
    .all(userName, date, date);
  if (rows.length) return Math.max(0, Number(rows[0].availableHours) || 0);
  return Math.max(0, Number(configValue('dailyAvailableHours', 8)) || 0);
}

/** 一周可用工时（含请假扣减），用于资源负荷分母。 */
export function weekCapacity(userName, weekStart) {
  let total = 0;
  const start = parse(weekStart);
  for (let index = 0; index < 7; index += 1) {
    total += availableHours(userName, format(new Date(start.getTime() + index * DAY)));
  }
  return Math.round(total * 100) / 100;
}

export function upsertCalendarDay({ date, type, note = '', operator }) {
  const normalized = String(date || '').slice(0, 10);
  if (!normalized) throw new Error('请选择日期');
  if (!['holiday', 'workday'].includes(type)) throw new Error('日期类型只能是节假日或调休上班');
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO workCalendarDays (date, type, note, updatedBy, updatedAt)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET
       type = excluded.type, note = excluded.note,
       updatedBy = excluded.updatedBy, updatedAt = excluded.updatedAt`
  ).run(normalized, type, String(note || ''), operator || '', now);
  invalidateCalendarCache();
  return calendarDayInfo(normalized);
}

export function removeCalendarDay(date, operator) {
  const normalized = String(date || '').slice(0, 10);
  const info = db.prepare('DELETE FROM workCalendarDays WHERE date = ?').run(normalized);
  invalidateCalendarCache();
  return { date: normalized, removed: Number(info.changes) > 0, operator };
}

export function createLeave({ userName, startDate, endDate, availableHours: hours = 0, reason = '', operator }) {
  const name = String(userName || '').trim();
  const start = String(startDate || '').slice(0, 10);
  const end = String(endDate || start).slice(0, 10);
  if (!name) throw new Error('请选择请假成员');
  if (!start) throw new Error('请选择请假开始日期');
  if (end < start) throw new Error('请假结束日期不能早于开始日期');
  const available = Math.max(0, Number(hours) || 0);
  if (available > 24) throw new Error('每日可用工时不能超过 24 小时');
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO memberLeaves (userName, startDate, endDate, availableHours, reason, createdBy, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(name, start, end, available, String(reason || ''), operator || '', now);
  return db.prepare('SELECT * FROM memberLeaves WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function deleteLeave(id) {
  const info = db.prepare('DELETE FROM memberLeaves WHERE id = ?').run(Number(id));
  return { id: Number(id), removed: Number(info.changes) > 0 };
}

export function capacityRange(from, to, names = null) {
  const members = names?.length
    ? names
    : db
        .prepare(
          `SELECT DISTINCT u.name FROM systemUsers u
           JOIN taskAssignees ta ON ta.userName = u.name
           WHERE u.status = 'active'`
        )
        .all()
        .map((row) => row.name);
  const days = calendarDays(from, to);
  return members.map((name) => {
    let hours = 0;
    let workdays = 0;
    const leaves = [];
    for (const day of days) {
      const available = availableHours(name, day.date);
      hours += available;
      if (day.isWorkday) workdays += 1;
      const leave = db
        .prepare(
          `SELECT id, availableHours, reason FROM memberLeaves
           WHERE userName = ? AND startDate <= ? AND endDate >= ?`
        )
        .get(name, day.date, day.date);
      if (leave) leaves.push({ date: day.date, ...leave });
    }
    return {
      userName: name,
      workdays,
      availableHours: Math.round(hours * 100) / 100,
      leaves
    };
  });
}
