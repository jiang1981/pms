import { db } from './db.js';
import { shortDate, toDateStr } from './date.js';
import { classifyRow } from './evidence.js';
import {
  assigneesOf,
  isProjectClosed,
  leafTasks,
  projectProgress,
  safeJson,
  taskStats,
  taskView
} from './domain.js';
import { enrichDailyReport } from './daily-department.js';

const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 };

/** 本地日期（与前端展示口径一致），用于按天归档日报与点检。 */
export function localDateOf(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value).slice(0, 10) : toDateStr(date);
}

/** 拥有日报编写权限的账号，用于计算应报人。 */
export function dailyWriterNames() {
  const rows = db
    .prepare(
      `SELECT u.name AS name, r.permissions AS permissions, u.extraPermissions AS extraPermissions
       FROM systemUsers u
       JOIN systemRoles r ON r.id = u.roleId
       WHERE u.status = 'active'`
    )
    .all();
  return new Set(
    rows
      .filter(
        (row) =>
          safeJson(row.permissions, []).includes('daily:write') ||
          safeJson(row.extraPermissions, []).includes('daily:write')
      )
      .map((row) => row.name)
  );
}

function reportProjectIds(reportId) {
  return db
    .prepare('SELECT projectId FROM dailyReportProjects WHERE reportId = ? ORDER BY projectId')
    .all(reportId)
    .map((row) => row.projectId);
}

function reportItems(reportId) {
  return db.prepare('SELECT * FROM dailyReportItems WHERE reportId = ? ORDER BY id').all(reportId);
}

/** 日报提交时间晚于报告日 23:59:59 即为迟报。 */
export function isLateReport(report) {
  return Boolean(
    report.status === 'submitted' &&
      report.submittedAt &&
      localDateOf(report.submittedAt) > report.reportDate
  );
}

export function dailyReportView(report) {
  const items = reportItems(report.id);
  const evidenceRows = db
    .prepare(
      `SELECT e.* FROM dailyReportEvidence e
       JOIN dailyReportItems i ON i.id = e.itemId
       WHERE i.reportId = ? ORDER BY e.id`
    )
    .all(report.id);
  const evidenceByItem = new Map();
  evidenceRows.forEach((row) => {
    const list = evidenceByItem.get(row.itemId) ?? [];
    list.push(classifyRow({ ...row, meta: safeJson(row.meta, {}) }));
    evidenceByItem.set(row.itemId, list);
  });
  const nonProject = db
    .prepare('SELECT * FROM dailyReportNonProject WHERE reportId = ? ORDER BY id')
    .all(report.id);
  const planItems = db
    .prepare('SELECT * FROM dailyReportPlanItems WHERE reportId = ? ORDER BY id')
    .all(report.id);
  const tempTasks = db
    .prepare('SELECT * FROM tempTaskRequests WHERE reportId = ? ORDER BY id')
    .all(report.id);
  const viewItems = items.map((item) => ({
    ...item,
    completed: Boolean(item.completed),
    applied: Boolean(item.applied),
    checkedItemIds: safeJson(item.checkedItemIds, []),
    flags: safeJson(item.flags, []),
    evidence: evidenceByItem.get(item.id) ?? []
  }));
  const totalHours =
    Number(report.totalHours) ||
    viewItems.reduce((sum, item) => sum + (Number(item.hours) || 0), 0) +
      nonProject.reduce((sum, item) => sum + (Number(item.hours) || 0), 0);
  return enrichDailyReport({
    ...report,
    totalHours,
    projectIds: reportProjectIds(report.id),
    items: viewItems,
    nonProject,
    planItems,
    tempTasks,
    itemCount: items.length,
    completedCount: items.filter((item) => item.completed).length,
    late: isLateReport(report)
  });
}

export function listDailyReports({ actorName, canViewAll, authors = null }) {
  const rows = db
    .prepare(
      `SELECT r.*,
              (SELECT COUNT(*) FROM dailyReportItems i WHERE i.reportId = r.id) AS itemCount,
              (SELECT COUNT(*) FROM dailyReportItems i WHERE i.reportId = r.id AND i.completed = 1) AS completedCount,
              (SELECT ROUND(AVG(i.progressAfter)) FROM dailyReportItems i WHERE i.reportId = r.id AND i.taskId IS NOT NULL) AS averageProgress
       FROM dailyReports r
       ORDER BY r.reportDate DESC, r.id DESC`
    )
    .all();
  const scoped = canViewAll
    ? rows
    : rows.filter((row) => row.author === actorName || Boolean(authors?.has(row.author)));
  const links = db
    .prepare('SELECT reportId, projectId FROM dailyReportProjects ORDER BY projectId')
    .all();
  const byReport = new Map();
  links.forEach((link) => {
    const list = byReport.get(link.reportId) ?? [];
    list.push(link.projectId);
    byReport.set(link.reportId, list);
  });
  return scoped.map((row) => ({
    ...row,
    department: row.departmentId
      ? { id: Number(row.departmentId), name: row.departmentNameSnapshot || '' }
      : null,
    projectIds: byReport.get(row.id) ?? [],
    completedCount: Number(row.completedCount) || 0,
    itemCount: Number(row.itemCount) || 0,
    averageProgress: Number(row.averageProgress) || 0,
    late: isLateReport(row)
  }));
}

function taskRowsForProject(tasks, checkinByTask) {
  return leafTasks(tasks)
    .map((task) => {
      const view = taskView(task);
      const checkin = checkinByTask.get(task.id);
      return {
        ...view,
        checklist: db
          .prepare('SELECT * FROM taskChecklistItems WHERE taskId = ? ORDER BY sortOrder, id')
          .all(task.id)
          .map((item) => ({ ...item, checked: Boolean(item.checked), isDod: Boolean(item.isDod) })),
        checkin: checkin
          ? {
              id: checkin.id,
              progress: checkin.progress,
              previousProgress: checkin.previousProgress,
              note: checkin.note,
              blocker: checkin.blocker || '',
              author: checkin.author,
              createdAt: checkin.createdAt
            }
          : null
      };
    })
    .sort(
      (a, b) =>
        (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) ||
        (a.dueDate || '9999').localeCompare(b.dueDate || '9999') ||
        a.id - b.id
    );
}

/** 按日期与项目生成日报草稿：当天点检、完成情况、阻塞和次日计划。 */
export function generateDailyDraft({ reportDate, projectIds }) {
  const projects = db.prepare('SELECT * FROM projects ORDER BY id').all();
  const requested = projectIds.map(Number);
  const selected = requested.length
    ? projects.filter((project) => requested.includes(project.id))
    : projects.filter((project) => !isProjectClosed(project.status));
  const allTasks = db.prepare('SELECT * FROM tasks').all();
  const allCheckins = db.prepare('SELECT * FROM checkins ORDER BY createdAt').all();

  const sections = selected.map((project) => {
    const tasks = allTasks.filter((task) => task.projectId === project.id);
    const leaves = leafTasks(tasks);
    const taskIds = new Set(tasks.map((task) => task.id));
    const dayCheckins = allCheckins.filter(
      (checkin) => taskIds.has(checkin.taskId) && localDateOf(checkin.createdAt) === reportDate
    );
    const latestByTask = new Map(dayCheckins.map((checkin) => [checkin.taskId, checkin]));
    const completedTasks = leaves.filter((task) => {
      const checkin = latestByTask.get(task.id);
      return checkin ? checkin.progress >= 100 : false;
    });
    const ongoingTasks = leaves.filter((task) => task.progress > 0 && task.progress < 100);
    const blockedTasks = leaves.filter((task) => task.blocked && task.progress < 100);
    const overdueTasks = leaves.filter(
      (task) => task.dueDate && task.dueDate < toDateStr() && task.progress < 100
    );
    const progress = projectProgress(tasks);
    const rows = taskRowsForProject(tasks, latestByTask);
    const items = rows
      .filter((task) => task.checkin)
      .map((task) => ({
        taskId: task.id,
        projectId: project.id,
        taskTitle: task.title,
        progressBefore: task.checkin.previousProgress,
        progressAfter: task.checkin.progress,
        note: task.checkin.note,
        blocker: task.checkin.blocker,
        completed: task.checkin.progress >= 100
      }));

    const summaryParts = [`当前整体进度 ${progress}%`];
    if (completedTasks.length) summaryParts.push(`今日完成 ${completedTasks.length} 项任务`);
    if (ongoingTasks.length) summaryParts.push(`${ongoingTasks.length} 项任务正在推进`);
    if (blockedTasks.length) summaryParts.push(`${blockedTasks.length} 项存在阻塞`);

    return {
      projectId: project.id,
      code: project.code,
      name: project.name,
      owner: project.owner,
      status: project.status,
      progress,
      stats: taskStats(tasks),
      tasks: rows,
      items,
      completedTasks: completedTasks.map((task) => ({
        id: task.id,
        title: task.title,
        assignee: task.assignee,
        assignees: assigneesOf(task)
      })),
      ongoingTasks: ongoingTasks.map((task) => ({
        id: task.id,
        title: task.title,
        assignee: task.assignee,
        assignees: assigneesOf(task),
        progress: task.progress
      })),
      pendingCount: leaves.filter((task) => task.progress <= 0).length,
      blockers: blockedTasks.map((task) => ({
        id: task.id,
        title: task.title,
        note: task.blocker || '存在未解决的阻塞项'
      })),
      overdueTasks: overdueTasks.map((task) => task.title),
      summary: `${summaryParts.join('，')}。`
    };
  });

  const totalTasks = sections.reduce((sum, section) => sum + section.tasks.length, 0);
  const completed = sections.reduce((sum, section) => sum + section.completedTasks.length, 0);
  const checkedIn = sections.reduce(
    (sum, section) => sum + section.tasks.filter((task) => task.checkin).length,
    0
  );
  const averageProgress = sections.length
    ? Math.round(sections.reduce((sum, section) => sum + section.progress, 0) / sections.length)
    : 0;
  const riskCount = sections.reduce(
    (sum, section) => sum + section.blockers.length + section.overdueTasks.length,
    0
  );

  const summary = `今日推进 ${sections.length} 个项目，覆盖 ${totalTasks} 项细分任务，其中 ${checkedIn} 项更新了进展${
    completed ? `、${completed} 项任务收尾` : ''
  }。当前项目平均进度为 ${averageProgress}%${
    riskCount ? `，有 ${riskCount} 项风险需要关注。` : '，整体推进节奏平稳。'
  }`;

  const completedLines = sections.flatMap((section) =>
    section.completedTasks.map((task) => `${section.name} · ${task.title}`)
  );
  const riskLines = [];
  sections.forEach((section) => {
    section.blockers.forEach((blocker) => {
      riskLines.push(`${section.name} · ${blocker.title}：${blocker.note}`);
    });
    section.overdueTasks.forEach((taskTitle) => {
      riskLines.push(`${section.name} · ${taskTitle}：已超过计划完成时间`);
    });
  });
  const selectedIds = new Set(sections.map((section) => section.projectId));
  db.prepare(`SELECT * FROM issues WHERE status IN ('open', 'in_progress', 'reopened') ORDER BY severity, dueDate`)
    .all()
    .filter((issue) => selectedIds.has(issue.projectId))
    .forEach((issue) => {
      const project = sections.find((section) => section.projectId === issue.projectId);
      riskLines.push(`${project?.name || '项目'} · Issue ${issue.code}（${issue.severity}）：${issue.title}`);
    });

  const openTasks = allTasks
    .filter((task) => selectedIds.has(task.projectId) && task.progress < 100)
    .filter((task) => {
      const siblings = allTasks.filter((item) => item.projectId === task.projectId);
      return leafTasks(siblings).some((leaf) => leaf.id === task.id);
    })
    .sort(
      (a, b) =>
        (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) ||
        (a.dueDate || '9999').localeCompare(b.dueDate || '9999')
    )
    .slice(0, 6);
  const projectMap = new Map(projects.map((project) => [project.id, project]));
  const nextPlanLines = openTasks.map((task) => {
    const project = projectMap.get(task.projectId);
    const due = task.dueDate ? `，计划 ${shortDate(task.dueDate)} 完成` : '';
    return `${task.title}（${project?.name || '项目'}${due}）`;
  });

  return {
    reportDate,
    summary,
    completed: completedLines.length
      ? completedLines.map((line) => `• ${line}`).join('\n')
      : '今日暂无完成项。',
    blockers: riskLines.length
      ? riskLines.map((line) => `• ${line}`).join('\n')
      : '今日暂无阻塞或风险。',
    nextPlan: nextPlanLines.length
      ? nextPlanLines.map((line, index) => `${index + 1}. ${line}`).join('\n')
      : '今日暂无待推进的开放任务。',
    sections
  };
}

export function dailyReportDetail(reportId) {
  const report = db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(reportId);
  if (!report) return null;
  const view = dailyReportView(report);
  const projects = db.prepare('SELECT * FROM projects').all();
  const tasks = db.prepare('SELECT * FROM tasks').all();
  const projectMap = new Map(projects.map((project) => [project.id, project]));
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  const notes = new Map(
    db
      .prepare('SELECT projectId, summary, plan FROM dailyReportProjects WHERE reportId = ?')
      .all(report.id)
      .map((row) => [row.projectId, row])
  );
  const sections = view.projectIds
    .map((projectId) => {
      const project = projectMap.get(projectId);
      if (!project) return null;
      const note = notes.get(projectId);
      const projectTasks = tasks.filter((task) => task.projectId === projectId);
      const items = view.items
        .filter((item) => item.projectId === projectId)
        .map((item) => ({
          ...item,
          taskTitle: item.taskId ? taskMap.get(item.taskId)?.title || '任务已删除' : '项目级进展'
        }));
      return {
        projectId: project.id,
        code: project.code,
        name: project.name,
        owner: project.owner,
        status: project.status,
        summary: note?.summary || '',
        plan: note?.plan || '',
        progress: projectProgress(projectTasks),
        stats: taskStats(projectTasks),
        items
      };
    })
    .filter(Boolean);
  return { report: view, projects: sections };
}

const ACTIVE_REPORT_STATUSES = new Set(['in_progress', 'on_hold']);

function requiresDailyReport(project) {
  return Boolean(project) && ACTIVE_REPORT_STATUSES.has(project.status);
}

/** 项目应报人：项目负责人 + 未完成叶子任务责任人，且具备日报编写权限。 */
export function expectedReporters(project, tasks, writerNames) {
  if (!requiresDailyReport(project)) return [];
  const names = new Set();
  if (project.owner) names.add(project.owner);
  leafTasks(tasks)
    .filter((task) => Number(task.progress) < 100)
    .forEach((task) => assigneesOf(task).forEach((name) => names.add(name)));
  return [...names].filter((name) => writerNames.has(name));
}

function dateRange(from, to) {
  const days = [];
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return days;
  for (let cursor = new Date(start); cursor <= end; cursor.setDate(cursor.getDate() + 1)) {
    days.push(toDateStr(cursor));
  }
  return days;
}

export function projectDailyCoverage(projectId, from, to) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) return null;
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(projectId);
  const writers = dailyWriterNames();
  const expected = expectedReporters(project, tasks, writers);
  const reports = db
    .prepare(
      `SELECT r.id, r.reportDate, r.author, r.submittedAt
       FROM dailyReports r
       JOIN dailyReportProjects p ON p.reportId = r.id
       WHERE p.projectId = ? AND r.status = 'submitted' AND r.reportDate BETWEEN ? AND ?
       ORDER BY r.reportDate, r.author`
    )
    .all(projectId, from, to);
  const today = toDateStr();
  const days = dateRange(from, to).map((date) => {
    const dayReports = reports.filter((report) => report.reportDate === date);
    const submitted = dayReports.map((report) => ({
      reportId: report.id,
      author: report.author,
      late: localDateOf(report.submittedAt) > date
    }));
    const submittedNames = new Set(submitted.map((item) => item.author));
    const missing = expected.filter((name) => !submittedNames.has(name));
    return {
      date,
      expected,
      submitted,
      missing,
      late: submitted.filter((item) => item.late).map((item) => item.author),
      pending: date === today && missing.length > 0,
      complete: missing.length === 0 && expected.length > 0
    };
  });
  return {
    projectId,
    from,
    to,
    expected,
    days,
    summary: {
      expected: expected.length,
      submittedToday: days.find((day) => day.date === today)?.submitted.length ?? 0,
      missingToday: days.find((day) => day.date === today)?.missing.length ?? 0,
      lateToday: days.find((day) => day.date === today)?.late.length ?? 0
    }
  };
}

/** 项目列表用：一次算出多个项目在指定日期的应报/已报/缺报。 */
export function projectCoverageMap(projects, date = toDateStr()) {
  const writers = dailyWriterNames();
  const tasks = db.prepare('SELECT * FROM tasks').all();
  const reports = db
    .prepare(
      `SELECT r.id, r.author, r.submittedAt, p.projectId
       FROM dailyReports r
       JOIN dailyReportProjects p ON p.reportId = r.id
       WHERE r.status = 'submitted' AND r.reportDate = ?`
    )
    .all(date);
  const map = new Map();
  projects.forEach((project) => {
    const projectTasks = tasks.filter((task) => task.projectId === project.id);
    const expected = expectedReporters(project, projectTasks, writers);
    const submitted = reports
      .filter((report) => report.projectId === project.id)
      .map((report) => ({
        reportId: report.id,
        author: report.author,
        late: localDateOf(report.submittedAt) > date
      }));
    const submittedNames = new Set(submitted.map((item) => item.author));
    const missing = expected.filter((name) => !submittedNames.has(name));
    map.set(project.id, {
      date,
      expected: expected.length,
      submitted: submitted.length,
      missing: missing.length,
      missingNames: missing,
      late: submitted.filter((item) => item.late).length,
      pending: date === toDateStr() && missing.length > 0
    });
  });
  return map;
}

/** 日报列表顶部：按人汇总当天应报、已报、待提交/缺报、迟报。 */
export function dailyCoverageSummary(date, projects) {
  const writers = dailyWriterNames();
  const tasks = db.prepare('SELECT * FROM tasks').all();
  const expected = new Set();
  projects
    .filter((project) => requiresDailyReport(project))
    .forEach((project) => {
      expectedReporters(
        project,
        tasks.filter((task) => task.projectId === project.id),
        writers
      ).forEach((name) => expected.add(name));
    });
  const reports = db
    .prepare("SELECT id, author, submittedAt FROM dailyReports WHERE reportDate = ? AND status = 'submitted'")
    .all(date);
  const submittedNames = new Set(reports.map((report) => report.author));
  const names = [...expected];
  return {
    date,
    expected: names.length,
    submitted: names.filter((name) => submittedNames.has(name)).length,
    pending: date === toDateStr() ? names.filter((name) => !submittedNames.has(name)).length : 0,
    missing: date < toDateStr() ? names.filter((name) => !submittedNames.has(name)).length : 0,
    late: reports.filter((report) => localDateOf(report.submittedAt) > date).length,
    expectedNames: names,
    missingNames: date <= toDateStr() ? names.filter((name) => !submittedNames.has(name)) : [],
    lateNames: reports
      .filter((report) => localDateOf(report.submittedAt) > date)
      .map((report) => report.author)
  };
}

/** 项目维度单日日报：当天成员提交的日报及其项目级小结/计划。 */
export function projectDailyReports(projectId, date) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) return null;
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(projectId);
  const expected = requiresDailyReport(project)
    ? expectedReporters(project, tasks, dailyWriterNames())
    : [];
  const rows = db
    .prepare(
      `SELECT r.id, r.author, r.status, r.submittedAt, r.summary, r.completed, r.blockers, r.nextPlan, r.totalHours,
              p.summary AS projectSummary, p.plan AS projectPlan
       FROM dailyReports r
       JOIN dailyReportProjects p ON p.reportId = r.id
       WHERE p.projectId = ? AND r.reportDate = ? AND r.status = 'submitted'
       ORDER BY r.author`
    )
    .all(projectId, date);
  const itemStats = new Map();
  if (rows.length) {
    const stats = db
      .prepare(
        `SELECT reportId,
                COUNT(*) AS itemCount,
                SUM(CASE WHEN progressAfter >= 100 THEN 1 ELSE 0 END) AS completedCount
         FROM dailyReportItems
         WHERE reportId IN (${rows.map(() => '?').join(',')}) AND projectId = ?
         GROUP BY reportId`
      )
      .all(...rows.map((row) => row.id), projectId);
    stats.forEach((row) => itemStats.set(row.reportId, row));
  }
  const submittedNames = new Set(rows.map((row) => row.author));
  const missing = expected.filter((name) => !submittedNames.has(name));
  return {
    date,
    projectId,
    projectName: project.name,
    projectStatus: project.status,
    expected,
    missing,
    late: rows.filter((row) => localDateOf(row.submittedAt) > date).map((row) => row.author),
    pending: date === toDateStr() && missing.length > 0,
    reports: rows.map((row) => ({
      id: row.id,
      author: row.author,
      submittedAt: row.submittedAt,
      late: localDateOf(row.submittedAt) > date,
      summary: row.projectSummary || '',
      plan: row.projectPlan || '',
      globalSummary: row.summary,
      completed: row.completed,
      blockers: row.blockers,
      nextPlan: row.nextPlan,
      totalHours: Number(row.totalHours) || 0,
      itemCount: Number(itemStats.get(row.id)?.itemCount) || 0,
      completedCount: Number(itemStats.get(row.id)?.completedCount) || 0
    }))
  };
}
