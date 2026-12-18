import { configValue, db } from './db.js';
import { addDays, formatDate, parseDate } from './earned-value.js';
import { isCalendarWorkday, weekCapacity } from './calendar.js';
import { computeProjectHealth, acceptanceTimeliness } from './health.js';
import { dailyScope } from './daily-department.js';
import { rollupProject } from './work-progress.js';

/**
 * 阶段三管理视图聚合：团队健康矩阵、资源负荷、工时投向、变更与风险、数据质量。
 * 只读聚合，不改变阶段一/二写入口径。
 */

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(number(value) * factor) / factor;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function weekStartOf(date) {
  const cursor = parseDate(date);
  const weekday = cursor.getUTCDay();
  const delta = weekday === 0 ? -6 : 1 - weekday;
  return formatDate(new Date(cursor.getTime() + delta * 86400000));
}

function weeksBetween(from, to) {
  const result = [];
  let cursor = weekStartOf(from);
  let guard = 0;
  while (cursor <= to && guard < 60) {
    const end = addDays(cursor, 6);
    result.push({ weekStart: cursor, weekEnd: end, label: `${cursor.slice(5)}~${end.slice(5)}` });
    cursor = addDays(cursor, 7);
    guard += 1;
  }
  return result;
}

/** projectIds 为 null 表示全局（管理员）；Set 表示只统计收敛后的可见项目（S0-4） */
function activeProjects(projectIds = null) {
  const rows = db
    .prepare(`SELECT * FROM projects WHERE status IN ('planning', 'in_progress', 'on_hold') ORDER BY id`)
    .all();
  if (!projectIds) return rows;
  return rows.filter((project) => projectIds.has(Number(project.id)));
}

/** 人员过滤：names 为 null 表示不过滤；空集合表示无可见人员 */
function nameFilter(names) {
  if (!names) return () => true;
  const set = names instanceof Set ? names : new Set(names);
  return (name) => set.has(name);
}

export function teamHealthOverview(date = today(), { projectIds = null } = {}) {
  const projects = activeProjects(projectIds);
  const rows = projects.map((project) => {
    const health = computeProjectHealth(project.id, { date });
    const notes = db.prepare('SELECT * FROM projectHealthNotes WHERE projectId = ?').get(project.id) || null;
    // S2 / I11：经营视图项目进度与看板、项目详情同口径（叶子任务 BAC 加权确认进度）；
    // EVM 的 EV/BAC 仍在 health.earned 内保留，仅用于健康度计算与解释。
    const progress = rollupProject(
      db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(project.id)
    ).confirmedProgress;
    return {
      projectId: project.id,
      code: project.code,
      name: project.name,
      owner: project.owner,
      status: project.status,
      priority: project.priority,
      startDate: project.startDate,
      endDate: project.endDate,
      progress,
      score: health?.score ?? 0,
      level: health?.level || 'yellow',
      rawLevel: health?.rawLevel || 'yellow',
      label: health?.label || '',
      tone: health?.tone || 'neutral',
      key: health?.key || 'risk',
      lifecycle: Boolean(health?.lifecycle),
      pendingChange: health?.pendingChange || null,
      forcedRules: (health?.forcedRules || []).filter((rule) => rule.triggered),
      dimensions: (health?.dimensions || []).map((dim) => ({
        key: dim.key,
        label: dim.label,
        score: dim.score,
        weight: dim.effectiveWeight,
        enabled: dim.enabled,
        valueLabel: dim.valueLabel
      })),
      deductions: health?.deductions || [],
      notes,
      notesMissing: Boolean(health?.notesMissing),
      dataLow: Boolean(health?.dataLow),
      earned: health?.earned || null,
      trend: (health?.trend || []).slice(-7)
    };
  });
  const rank = { red: 0, yellow: 1, green: 2 };
  rows.sort((a, b) => {
    const aRank = a.lifecycle ? 9 : rank[a.level] ?? 9;
    const bRank = b.lifecycle ? 9 : rank[b.level] ?? 9;
    const levelDiff = aRank - bRank;
    if (levelDiff !== 0) return levelDiff;
    return a.score - b.score || a.projectId - b.projectId;
  });
  const scoreRows = rows.filter((row) => !row.lifecycle);
  const summary = {
    total: rows.length,
    red: scoreRows.filter((row) => row.level === 'red').length,
    yellow: scoreRows.filter((row) => row.level === 'yellow').length,
    green: scoreRows.filter((row) => row.level === 'green').length,
    lifecycle: rows.length - scoreRows.length,
    notesMissing: scoreRows.filter((row) => row.notesMissing).length,
    dataLow: scoreRows.filter((row) => row.dataLow).length
  };
  return { date, summary, projects: rows };
}

function taskWorkdays(start, due) {
  const days = [];
  if (!start || !due || start > due) return days;
  let cursor = start;
  let guard = 0;
  while (cursor <= due && guard < 400) {
    if (isCalendarWorkday(cursor)) days.push(cursor);
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  return days;
}

export function resourceLoad({ from, to, names = null, projectIds = null } = {}) {
  const start = from || today();
  const end = to || addDays(start, 27);
  const weeks = weeksBetween(start, end);
  const projects = activeProjects(projectIds);
  const projectMap = new Map(projects.map((project) => [project.id, project]));
  const tasks = db
    .prepare(
      `SELECT t.*, p.code AS projectCode FROM tasks t
       JOIN projects p ON p.id = t.projectId
       WHERE p.status IN ('planning', 'in_progress', 'on_hold')`
    )
    .all()
    .filter((task) => !projectIds || projectIds.has(Number(task.projectId)))
    .filter((task) => !db.prepare('SELECT 1 FROM tasks child WHERE child.parentId = ? LIMIT 1').get(task.id));
  const assignmentRows = db
    .prepare('SELECT taskId, userName, remainingHours FROM taskAssignees')
    .all();
  const assignments = new Map();
  for (const row of assignmentRows) {
    const list = assignments.get(row.taskId) || [];
    list.push(row);
    assignments.set(row.taskId, list);
  }

  const restricted = Array.isArray(names) || names instanceof Set;
  const memberNames = new Set(restricted ? names : []);
  if (!restricted) {
    for (const task of tasks) {
      const rows = assignments.get(task.id) || [];
      if (rows.length) rows.forEach((row) => memberNames.add(row.userName));
      else if (task.assignee) memberNames.add(task.assignee);
    }
  }
  const members = [...memberNames].filter(Boolean).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const weekIndex = new Map(weeks.map((week, index) => [week.weekStart, index]));

  const memberRows = members.map((name) => {
    const cells = weeks.map((week) => ({
      weekStart: week.weekStart,
      weekEnd: week.weekEnd,
      label: week.label,
      plannedHours: 0,
      availableHours: 0,
      ratio: 0,
      band: 'idle',
      estimated: false,
      tasks: []
    }));
    for (const task of tasks) {
      const rows = assignments.get(task.id) || [];
      const mine = rows.find((row) => row.userName === name);
      if (!mine && task.assignee !== name) continue;
      const remaining = Math.max(
        0,
        mine ? number(mine.remainingHours) : number(task.remainingHours, number(task.bacHours) - number(task.acHours))
      );
      if (remaining <= 0) continue;
      const rawStart = task.startDate || projectMap.get(task.projectId)?.startDate || start;
      const rawDue = task.dueDate || projectMap.get(task.projectId)?.endDate || addDays(rawStart, 13);
      const estimate = !task.startDate && !task.dueDate;
      const effectiveStart = rawStart < start ? start : rawStart;
      const days = taskWorkdays(effectiveStart, rawDue);
      if (!days.length) {
        let fallback = effectiveStart;
        let guard = 0;
        while (!isCalendarWorkday(fallback) && guard < 30) {
          fallback = addDays(fallback, 1);
          guard += 1;
        }
        days.push(fallback);
      }
      const perDay = days.length ? remaining / days.length : remaining;
      for (const day of days) {
        if (day < start || day > end) continue;
        const cell = cells[weekIndex.get(weekStartOf(day))];
        if (!cell) continue;
        cell.plannedHours += perDay;
        cell.estimated = cell.estimated || estimate;
        const entry = cell.tasks.find((item) => item.taskId === task.id);
        if (entry) entry.hours += perDay;
        else
          cell.tasks.push({
            taskId: task.id,
            title: task.title,
            projectId: task.projectId,
            projectCode: task.projectCode,
            hours: perDay,
            estimated: estimate,
            dueDate: task.dueDate || null
          });
      }
    }
    for (const cell of cells) {
      cell.plannedHours = round(cell.plannedHours, 1);
      cell.tasks = cell.tasks
        .map((item) => ({ ...item, hours: round(item.hours, 1) }))
        .sort((a, b) => b.hours - a.hours);
      cell.availableHours = weekCapacity(cell.weekStart);
      cell.ratio = cell.availableHours > 0 ? round(cell.plannedHours / cell.availableHours, 2) : cell.plannedHours > 0 ? 9.99 : 0;
      const idle = number(configValue('loadIdleRatio', 0.7));
      const high = number(configValue('loadHighRatio', 1));
      const overload = number(configValue('loadOverloadRatio', 1.2));
      cell.band = cell.ratio < idle ? 'idle' : cell.ratio < high ? 'normal' : cell.ratio < overload ? 'high' : 'over';
    }
    const totalPlanned = round(cells.reduce((sum, cell) => sum + cell.plannedHours, 0), 1);
    const totalAvailable = round(cells.reduce((sum, cell) => sum + cell.availableHours, 0), 1);
    return {
      userName: name,
      cells,
      totalPlanned,
      totalAvailable,
      totalRatio: totalAvailable > 0 ? round(totalPlanned / totalAvailable, 2) : 0
    };
  });

  return {
    from: start,
    to: end,
    weeks,
    bands: {
      idle: '<0.7 空闲',
      normal: '0.7~1.0 正常',
      high: '1.0~1.2 偏高',
      over: '≥1.2 过载'
    },
    members: memberRows.sort((a, b) => b.totalRatio - a.totalRatio)
  };
}

export function effortMix({ from, to, names = null } = {}) {
  const end = to || today();
  const start = from || addDays(end, -29);
  const allowName = nameFilter(names);
  const reports = db
    .prepare(
      `SELECT * FROM dailyReports
       WHERE submittedAt IS NOT NULL AND reportDate >= ? AND reportDate <= ?`
    )
    .all(start, end)
    .filter((report) => allowName(report.author));
  const reportIds = reports.map((report) => report.id);
  const byMember = new Map();
  const ensure = (name) => {
    if (!byMember.has(name)) {
      byMember.set(name, { userName: name, projectHours: 0, nonProjectHours: 0, unplannedHours: 0, totalHours: 0 });
    }
    return byMember.get(name);
  };
  const reportAuthor = new Map(reports.map((report) => [report.id, report.author]));
  for (const report of reports) ensure(report.author);

  if (reportIds.length) {
    const placeholders = reportIds.map(() => '?').join(',');
    const items = db
      .prepare(`SELECT * FROM dailyReportItems WHERE reportId IN (${placeholders})`)
      .all(...reportIds);
    for (const item of items) {
      const member = ensure(reportAuthor.get(item.reportId));
      member.projectHours += number(item.hours);
    }
    const nonProject = db
      .prepare(`SELECT * FROM dailyReportNonProject WHERE reportId IN (${placeholders})`)
      .all(...reportIds);
    for (const item of nonProject) {
      const member = ensure(reportAuthor.get(item.reportId));
      if (String(item.category).includes('计划外')) member.unplannedHours += number(item.hours);
      else member.nonProjectHours += number(item.hours);
    }
  }

  const rows = [...byMember.values()].map((row) => {
    const total = row.projectHours + row.nonProjectHours + row.unplannedHours;
    return {
      ...row,
      projectHours: round(row.projectHours, 1),
      nonProjectHours: round(row.nonProjectHours, 1),
      unplannedHours: round(row.unplannedHours, 1),
      totalHours: round(total, 1),
      projectRatio: total > 0 ? round(row.projectHours / total, 3) : 0,
      nonProjectRatio: total > 0 ? round(row.nonProjectHours / total, 3) : 0,
      unplannedRatio: total > 0 ? round(row.unplannedHours / total, 3) : 0
    };
  });
  const totals = rows.reduce(
    (sum, row) => ({
      projectHours: sum.projectHours + row.projectHours,
      nonProjectHours: sum.nonProjectHours + row.nonProjectHours,
      unplannedHours: sum.unplannedHours + row.unplannedHours
    }),
    { projectHours: 0, nonProjectHours: 0, unplannedHours: 0 }
  );
  const totalHours = round(totals.projectHours + totals.nonProjectHours + totals.unplannedHours, 1);
  return {
    from: start,
    to: end,
    totals: {
      ...totals,
      projectHours: round(totals.projectHours, 1),
      nonProjectHours: round(totals.nonProjectHours, 1),
      unplannedHours: round(totals.unplannedHours, 1),
      totalHours,
      projectRatio: totalHours > 0 ? round(totals.projectHours / totalHours, 3) : 0,
      nonProjectRatio: totalHours > 0 ? round(totals.nonProjectHours / totalHours, 3) : 0,
      unplannedRatio: totalHours > 0 ? round(totals.unplannedHours / totalHours, 3) : 0
    },
    members: rows.sort((a, b) => b.totalHours - a.totalHours)
  };
}

export function dataQuality(date = today(), { names = null, projectIds = null, departmentIds = null } = {}) {
  const windowDays = Math.max(1, number(configValue('healthReportWindowDays', 5)));
  const days = [];
  let cursor = date;
  let guard = 0;
  while (days.length < windowDays && guard < 40) {
    if (isCalendarWorkday(cursor)) days.push(cursor);
    cursor = addDays(cursor, -1);
    guard += 1;
  }
  days.reverse();
  // S2 / I9：日报提交率与驾驶舱、人员与报表共用 dailyScope 分母：
  // 部门范围取「部门内启用账号且至少参与一个进行中项目」，全局取全量同口径，项目档取可见参与人。
  const reporterNames = departmentIds?.length
    ? dailyScope(departmentIds).names
    : names
      ? new Set(names)
      : dailyScope(null).names;
  const activeNames = new Set(
    db
      .prepare("SELECT name FROM systemUsers WHERE status = 'active'")
      .all()
      .map((row) => row.name)
  );
  const members = [...reporterNames].filter((name) => activeNames.has(name)).sort();
  const reports = db
    .prepare(
      `SELECT author, reportDate FROM dailyReports
       WHERE submittedAt IS NOT NULL AND reportDate >= ? AND reportDate <= ?`
    )
    .all(days[0], days[days.length - 1])
    .filter((row) => reporterNames.has(row.author));
  const submitted = new Set(reports.map((row) => `${row.author}|${row.reportDate}`));
  const rows = members.map((name) => {
    const submittedDays = days.filter((day) => submitted.has(`${name}|${day}`)).length;
    return {
      userName: name,
      expectedDays: days.length,
      submittedDays,
      rate: days.length ? round(submittedDays / days.length, 3) : 0,
      missingDates: days.filter((day) => !submitted.has(`${name}|${day}`))
    };
  });

  const acceptances = db
    .prepare(
      `SELECT a.*, t.projectId, t.title FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId`
    )
    .all()
    .filter((item) => !projectIds || projectIds.has(Number(item.projectId)));
  // S2 / I9：验收及时率与健康度「数据」维度共用 health.acceptanceTimeliness，单一实现
  const acceptance = acceptanceTimeliness(acceptances, {
    date,
    timelyDays: configValue('healthAcceptanceTimelyDays', 3)
  });
  const overduePending = acceptance.late.filter((entry) => entry.kind === 'pending');
  const totalSubmitted = rows.reduce((sum, row) => sum + row.submittedDays, 0);
  const totalExpected = rows.reduce((sum, row) => sum + row.expectedDays, 0);
  return {
    date,
    windowDays,
    days,
    submission: {
      rate: totalExpected > 0 ? round(totalSubmitted / totalExpected, 3) : 0,
      submitted: totalSubmitted,
      expected: totalExpected,
      members: rows.sort((a, b) => a.rate - b.rate)
    },
    acceptance: {
      timelyDays: acceptance.timelyDays,
      decided: acceptance.decided,
      timely: acceptance.timely,
      rate: acceptance.rate === null ? null : round(acceptance.rate, 3),
      overduePending: overduePending.length,
      items: overduePending
        .sort((a, b) => b.days - a.days)
        .slice(0, 8)
        .map(({ item, days: waiting }) => ({
          id: item.id,
          taskId: item.taskId,
          projectId: item.projectId,
          title: item.title,
          waiting,
          applicant: item.applicant,
          // S0-4：/acceptances 已下线，验收处理回到项目详情的「待验收」区块
          link: `/projects/${item.projectId}`
        }))
    }
  };
}

export function changesAndRisks({ projectIds = null, names = null } = {}) {
  const allowProject = (projectId) =>
    !projectIds || (projectId !== null && projectId !== undefined && projectIds.has(Number(projectId)));
  const allowName = nameFilter(names);
  const memberIds = names
    ? new Set(
        db
          .prepare('SELECT id, name FROM systemUsers')
          .all()
          .filter((row) => allowName(row.name))
          .map((row) => Number(row.id))
      )
    : null;
  const baselineChanges = db
    .prepare(
      `SELECT b.*, p.code AS projectCode, p.name AS projectName FROM baselineChanges b
       JOIN projects p ON p.id = b.projectId
       WHERE b.status = 'pending'
       ORDER BY b.appliedAt`
    )
    .all()
    .filter((row) => allowProject(row.projectId))
    .map((row) => ({
      id: row.id,
      projectId: row.projectId,
      projectCode: row.projectCode,
      projectName: row.projectName,
      reason: row.reason,
      createdAt: row.appliedAt,
      // S0-4/S0-5：/changes 已下线，审批入口统一到新工作台的待审批区
      link: '/workbench'
    }));
  const tempTasks = db
    .prepare(
      `SELECT t.*, p.code AS projectCode FROM tempTaskRequests t
       JOIN projects p ON p.id = t.projectId
       WHERE t.status = 'pending'
       ORDER BY t.appliedAt`
    )
    .all()
    .filter((row) => allowProject(row.projectId))
    .map((row) => ({
      id: row.id,
      projectId: row.projectId,
      projectCode: row.projectCode,
      title: row.title,
      createdAt: row.appliedAt,
      link: '/workbench'
    }));
  const alerts = db
    .prepare(
      `SELECT a.*, p.code AS projectCode FROM alerts a
       LEFT JOIN projects p ON p.id = a.projectId
       WHERE a.status = 'open' AND a.level IN ('red', 'yellow')
       ORDER BY CASE a.level WHEN 'red' THEN 0 ELSE 1 END, a.lastAt DESC`
    )
    .all()
    .filter((row) =>
      row.projectId !== null && row.projectId !== undefined
        ? allowProject(row.projectId)
        : memberIds
          ? row.targetType === 'member' && memberIds.has(Number(row.targetId))
          : !projectIds
    )
    .map((row) => ({
      id: row.id,
      projectId: row.projectId,
      projectCode: row.projectCode,
      level: row.level,
      title: row.title,
      detail: row.detail,
      ruleCode: row.ruleCode,
      lastAt: row.lastAt,
      // S0-4：/alerts 已下线，项目预警回到项目详情；成员预警回到工作台
      link: row.projectId ? `/projects/${row.projectId}` : '/workbench'
    }));
  const issues = db
    .prepare(
      `SELECT i.*, p.code AS projectCode FROM issues i
       LEFT JOIN projects p ON p.id = i.projectId
       WHERE i.status IN ('open', 'in_progress') AND i.severity IN ('P0', 'P1')
       ORDER BY CASE i.severity WHEN 'P0' THEN 0 ELSE 1 END, i.updatedAt DESC`
    )
    .all()
    .filter((row) => allowProject(row.projectId))
    .map((row) => ({
      id: row.id,
      projectId: row.projectId,
      projectCode: row.projectCode,
      title: row.title,
      severity: row.severity,
      status: row.status,
      owner: row.owner,
      dueDate: row.dueDate,
      link: `/issues/${row.id}`
    }));
  return {
    counts: {
      baselineChanges: baselineChanges.length,
      tempTasks: tempTasks.length,
      alerts: alerts.length,
      issues: issues.length
    },
    baselineChanges,
    tempTasks,
    alerts,
    issues
  };
}

export function managementOverview(date = today(), scope = {}) {
  return {
    date,
    health: teamHealthOverview(date, scope),
    dataQuality: dataQuality(date, scope),
    changes: changesAndRisks(scope)
  };
}
