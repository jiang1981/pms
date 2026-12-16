import { configValue, db } from './db.js';
import { toDateStr } from './date.js';
import { isCalendarWorkday } from './calendar.js';

const DAY = 86400000;

/** 统一按 UTC 解析 YYYY-MM-DD，避免时区把工作日算偏 */
export function parseDate(value) {
  const [year, month, day] = String(value).split('-').map(Number);
  return new Date(Date.UTC(year, (month || 1) - 1, day || 1));
}

export function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(value, days) {
  return formatDate(new Date(parseDate(value).getTime() + days * DAY));
}

/** 工作日口径：周一至周五，不再支持节假日/调休覆盖 */
export function isWorkday(value) {
  return isCalendarWorkday(value);
}

/** 含首尾的工作日天数；start > end 返回 0 */
export function workdayCount(start, end) {
  if (!start || !end || start > end) return 0;
  let count = 0;
  for (let cursor = parseDate(start); formatDate(cursor) <= end; cursor = new Date(cursor.getTime() + DAY)) {
    if (isCalendarWorkday(formatDate(cursor))) count += 1;
  }
  return count;
}

export function addWorkdays(value, days) {
  let cursor = parseDate(value);
  let left = Math.max(0, days);
  while (left > 0) {
    cursor = new Date(cursor.getTime() + DAY);
    if (isCalendarWorkday(formatDate(cursor))) left -= 1;
  }
  return formatDate(cursor);
}

export function previousWorkday(value) {
  let cursor = parseDate(value);
  do {
    cursor = new Date(cursor.getTime() - DAY);
  } while (!isCalendarWorkday(formatDate(cursor)));
  return formatDate(cursor);
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

/** 项目叶子任务：父节点只做汇总，不参与挣值 */
export function projectLeafTasks(projectId) {
  const rows = db
    .prepare('SELECT * FROM tasks WHERE projectId = ? ORDER BY sortOrder, id')
    .all(projectId);
  const parentIds = new Set(rows.filter((task) => task.parentId).map((task) => task.parentId));
  return rows.filter((task) => !parentIds.has(task.id));
}

/** 计划完成比例：按基线计划日期（缺基线时用当前计划）在工作日上线性折算 */
export function plannedRatio(task, date) {
  const start = task.baselineStartDate || task.startDate;
  const due = task.baselineDueDate || task.dueDate;
  if (!start || !due) return 0;
  const total = workdayCount(start, due);
  if (total <= 0) return date >= due ? 1 : 0;
  if (date <= start) return 0;
  if (date >= due) return 1;
  return Math.min(1, Math.max(0, workdayCount(start, date) / total));
}

/** 任务剩余工时：优先显式剩余，其次按 BAC 与确认进度反推 */
export function remainingOfTask(task) {
  if (task.remainingHours !== null && task.remainingHours !== undefined) {
    return Math.max(0, Number(task.remainingHours));
  }
  const bac = Number(task.bacHours) || 0;
  return Math.max(0, bac - (bac * (Number(task.confirmedProgress) || 0)) / 100);
}

function dependenciesOf(projectId) {
  return db
    .prepare(
      `SELECT d.taskId, d.dependsOnId
       FROM taskDependencies d
       JOIN tasks t ON t.id = d.taskId
       WHERE t.projectId = ?`
    )
    .all(projectId);
}

/**
 * 按关键路径剩余工时与依赖排程，估算完成日期。
 * 每个任务按 hoursPerDay 折算工作日工期，前置任务完成后次日开工。
 */
export function forecastCompletionFrom(tasks, deps, date = toDateStr(), hoursPerDayInput = null) {
  const hoursPerDay = Number(hoursPerDayInput ?? configValue('hoursPerDay', 8)) || 8;
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  const durationOf = (task) =>
    remainingOfTask(task) > 0 ? Math.max(1, Math.ceil(remainingOfTask(task) / hoursPerDay)) : 0;

  const finishMemo = new Map();
  const visiting = new Set();
  const resolveFinish = (taskId) => {
    if (finishMemo.has(taskId)) return finishMemo.get(taskId);
    const task = taskMap.get(taskId);
    if (!task) return date;
    if (visiting.has(taskId)) return date;
    visiting.add(taskId);
    const predecessors = deps.filter((dep) => dep.taskId === taskId);
    let start = date;
    for (const dep of predecessors) {
      if (!taskMap.has(dep.dependsOnId)) continue;
      const predecessorFinish = resolveFinish(dep.dependsOnId);
      const earliest = addWorkdays(predecessorFinish, 1);
      if (earliest > start) start = earliest;
    }
    const finish = addWorkdays(start, durationOf(task) - 1);
    visiting.delete(taskId);
    finishMemo.set(taskId, finish);
    return finish;
  };

  let finishDate = date;
  tasks.forEach((task) => {
    const finish = resolveFinish(task.id);
    if (finish > finishDate) finishDate = finish;
  });

  // 关键路径：按依赖链累计剩余工期最长的一条
  const chainMemo = new Map();
  const resolveChain = (taskId) => {
    if (chainMemo.has(taskId)) return chainMemo.get(taskId);
    const task = taskMap.get(taskId);
    if (!task) return { hours: 0, ids: [] };
    let best = { hours: 0, ids: [] };
    for (const dep of deps.filter((item) => item.taskId === taskId)) {
      const branch = resolveChain(dep.dependsOnId);
      if (branch.hours > best.hours) best = branch;
    }
    const result = {
      hours: best.hours + remainingOfTask(task),
      ids: [task.id, ...best.ids]
    };
    chainMemo.set(taskId, result);
    return result;
  };
  let critical = { hours: 0, ids: [] };
  tasks.forEach((task) => {
    const chain = resolveChain(task.id);
    if (chain.hours > critical.hours) critical = chain;
  });

  return {
    finishDate,
    criticalTaskIds: critical.ids,
    criticalRemainingHours: round(critical.hours, 2)
  };
}

export function forecastCompletion(projectId, date = toDateStr()) {
  return forecastCompletionFrom(projectLeafTasks(projectId), dependenciesOf(projectId), date);
}

/** 单个任务的 PV/EV 分量 */
export function taskEarnedValues(tasks, date) {
  let bac = 0;
  let pv = 0;
  let ev = 0;
  let ac = 0;
  let remaining = 0;
  for (const task of tasks) {
    const taskBac = Number(task.bacHours) || 0;
    const confirmed = Math.min(100, Math.max(0, Number(task.confirmedProgress) || 0));
    bac += taskBac;
    pv += taskBac * plannedRatio(task, date);
    ev += (taskBac * confirmed) / 100;
    ac += Number(task.acHours) || 0;
    remaining += remainingOfTask(task);
  }
  return { bac, pv, ev, ac, remaining };
}

/**
 * 挣值指标：PV/EV/AC、SPI/CPI、EAC、预计完工日期。
 * PV 不足总 BAC 的 10% 时只展示、不参与评分（scoreEnabled=false）。
 */
export function earnedValueFrom(project, tasksInput, deps, date = toDateStr()) {
  if (!project) return null;
  const parentIds = new Set(tasksInput.filter((task) => task.parentId).map((task) => task.parentId));
  const tasks = tasksInput.filter((task) => !parentIds.has(task.id));
  const base = taskEarnedValues(tasks, date);
  const forecast = forecastCompletionFrom(tasks, deps || [], date);
  const spi = base.pv > 0 ? round(base.ev / base.pv, 3) : null;
  const cpi = base.ac > 0 ? round(base.ev / base.ac, 3) : null;
  const pvScoreFloor = Number(configValue('pvScoreFloor', 0.1));
  const scoreEnabled = base.bac > 0 && base.pv >= base.bac * pvScoreFloor;
  const eac = round(base.ac + base.remaining, 2);
  const baselineFinishDate = project.baselineFinishDate || null;
  const delayWorkdays =
    baselineFinishDate && forecast.finishDate > baselineFinishDate
      ? workdayCount(addDays(baselineFinishDate, 1), forecast.finishDate)
      : 0;
  return {
    projectId: project.id,
    date,
    baseline: {
      lockedAt: project.baselineLockedAt || null,
      finishDate: baselineFinishDate,
      bacHours: project.baselineBacHours ?? null
    },
    actualDates: { startDate: project.startDate || null, endDate: project.endDate || null },
    bac: round(base.bac, 2),
    pv: round(base.pv, 2),
    ev: round(base.ev, 2),
    ac: round(base.ac, 2),
    remaining: round(base.remaining, 2),
    spi,
    cpi,
    scoreEnabled,
    pvRatio: base.bac > 0 ? round(base.pv / base.bac, 3) : 0,
    percentComplete: base.bac > 0 ? round(base.ev / base.bac, 3) : 0,
    eac,
    etc: round(base.remaining, 2),
    vac: round(base.bac - eac, 2),
    forecastFinishDate: forecast.finishDate,
    forecastDelayWorkdays: delayWorkdays,
    criticalRemainingHours: forecast.criticalRemainingHours,
    criticalTaskIds: forecast.criticalTaskIds
  };
}

export function projectEarnedValue(projectId, date = toDateStr()) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) return null;
  return earnedValueFrom(project, projectLeafTasks(projectId), dependenciesOf(projectId), date);
}

/** 趋势：PV 按基线计划折算，EV/AC 与燃尽均取当日叶子任务快照（父任务只做汇总，避免重复计入） */
export function projectSeries(projectId, from, to) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  const tasks = projectLeafTasks(projectId);
  const rows = db
    .prepare(
      `SELECT ts.snapshotDate,
              SUM(ts.bacHours) AS bac,
              SUM(ts.bacHours * ts.confirmedProgress / 100.0) AS ev,
              SUM(ts.acHours) AS ac,
              SUM(COALESCE(ts.remainingHours, ts.bacHours - ts.bacHours * ts.confirmedProgress / 100.0)) AS remaining
       FROM taskSnapshots ts
       JOIN tasks t ON t.id = ts.taskId
       WHERE t.projectId = ? AND ts.snapshotDate BETWEEN ? AND ?
         AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)
       GROUP BY ts.snapshotDate`
    )
    .all(projectId, from, to);
  const snapshotMap = new Map(rows.map((row) => [row.snapshotDate, row]));
  const points = [];
  for (
    let cursor = parseDate(from);
    formatDate(cursor) <= to;
    cursor = new Date(cursor.getTime() + DAY)
  ) {
    const date = formatDate(cursor);
    const planned = tasks.reduce(
      (sum, task) => sum + (Number(task.bacHours) || 0) * plannedRatio(task, date),
      0
    );
    const snapshot = snapshotMap.get(date);
    points.push({
      date,
      pv: round(planned, 2),
      ev: snapshot ? round(Number(snapshot.ev) || 0, 2) : null,
      ac: snapshot ? round(Number(snapshot.ac) || 0, 2) : null,
      remaining: snapshot ? round(Number(snapshot.remaining) || 0, 2) : null
    });
  }
  return {
    projectId,
    from,
    to,
    baselineFinishDate: project?.baselineFinishDate || null,
    points
  };
}

/**
 * 燃尽全周期窗口：
 * - 起点取叶子任务最早开始、项目开始日、创建日三者最早；
 * - 终点取计划终点（最晚任务截止/项目结束/需求期望日期）；
 * - 再延伸到今天或最后一个完成时点（数据末日），已完工/逾期项目也能看到
 *   计划线落到 0 之后的数据，不会只剩收尾后的零线。
 */
export function projectBurnWindow(project, tasks, completions = [], today = toDateStr()) {
  const starts = tasks.map((task) => task.startDate).filter(Boolean).sort();
  const dues = tasks.map((task) => task.dueDate).filter(Boolean).sort();
  const createdDay = project?.createdAt ? String(project.createdAt).slice(0, 10) : '';
  const from = [starts[0], project?.startDate, createdDay, today].filter(Boolean).sort()[0] || today;
  const planEnd = [dues[dues.length - 1], project?.endDate, project?.requirementExpectedDate]
    .filter(Boolean)
    .sort()
    .pop();
  const lastEvent = completions
    .map((item) => item.date)
    .filter(Boolean)
    .sort()
    .pop();
  const to = [planEnd, lastEvent, today].filter(Boolean).sort().pop() || from;
  return { from, to: to < from ? from : to };
}

/** 快照写入用：只算 PV/EV/AC，不做排程 */
export function pvEvFor(projectId, date) {
  const tasks = projectLeafTasks(projectId);
  const base = taskEarnedValues(tasks, date);
  return {
    pv: round(base.pv, 2),
    ev: round(base.ev, 2),
    ac: round(base.ac, 2),
    bac: round(base.bac, 2),
    remaining: round(base.remaining, 2)
  };
}
