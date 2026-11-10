import { dateRangeLabel, shortDate, toDateStr } from './date.js';
import { assigneesOf, isProjectClosed, leafTasks, projectProgress, taskStats } from './domain.js';

const TASK_STATUS_RANK = { in_progress: 0, todo: 1, done: 2 };
const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 };

function taskSnapshot(task, weekCheckin) {
  const progress = Math.min(100, Math.max(0, Math.round(Number(task.progress) || 0)));
  const status = progress >= 100 ? 'done' : progress > 0 ? 'in_progress' : 'todo';
  return {
    id: task.id,
    title: task.title,
    assignee: task.assignee || null,
    assignees: assigneesOf(task),
    priority: task.priority,
    estimateDays: task.estimateDays,
    dueDate: task.dueDate || null,
    progress,
    status,
    blocked: Boolean(task.blocked) && status !== 'done',
    blocker: status === 'done' ? '' : task.blocker || '',
    isOverdue: Boolean(task.dueDate && task.dueDate < toDateStr() && status !== 'done'),
    checkin: weekCheckin
      ? {
          id: weekCheckin.id,
          progress: weekCheckin.progress,
          previousProgress: weekCheckin.previousProgress,
          note: weekCheckin.note,
          blocker: weekCheckin.blocker || '',
          author: weekCheckin.author,
          createdAt: weekCheckin.createdAt
        }
      : null
  };
}

function inRange(value, startMs, endMs) {
  if (!value) return false;
  const time = new Date(value).getTime();
  return time >= startMs && time <= endMs;
}

export function generateReportDraft(db, { weekStart, weekEnd, projectIds = [] }) {
  const startMs = new Date(`${weekStart}T00:00:00`).getTime();
  const endMs = new Date(`${weekEnd}T23:59:59.999`).getTime();
  const allProjects = db.prepare('SELECT * FROM projects ORDER BY id').all();
  const allTasks = db.prepare('SELECT * FROM tasks').all();
  const allCheckins = db.prepare('SELECT * FROM checkins ORDER BY createdAt').all();
  const projectMap = new Map(allProjects.map((project) => [project.id, project]));
  const requestedIds = projectIds.map(Number);
  const projects = requestedIds.length
    ? allProjects.filter((project) => requestedIds.includes(project.id))
    : allProjects.filter((project) => !isProjectClosed(project.status));

  const sections = projects.map((project) => {
    const tasks = allTasks.filter((task) => task.projectId === project.id);
    const leaves = leafTasks(tasks);
    const taskIds = new Set(tasks.map((task) => task.id));
    const weekCheckins = allCheckins.filter(
      (checkin) => taskIds.has(checkin.taskId) && inRange(checkin.createdAt, startMs, endMs)
    );
    const latestCheckinByTask = new Map(
      weekCheckins.map((checkin) => [checkin.taskId, checkin])
    ); // weekCheckins 按时间升序，后写入者即为本周最新一次点检
    const completedIds = new Set(
      weekCheckins.filter((checkin) => checkin.progress >= 100).map((checkin) => checkin.taskId)
    );
    const completedTasks = leaves.filter((task) => completedIds.has(task.id));
    const ongoingTasks = leaves.filter((task) => task.progress > 0 && task.progress < 100);
    const pendingTasks = leaves.filter((task) => task.progress <= 0);
    const blockedTasks = leaves.filter((task) => task.blocked && task.progress < 100);
    const overdueTasks = leaves.filter(
      (task) => task.dueDate && task.dueDate < toDateStr() && task.progress < 100
    );
    const taskRows = leaves
      .map((task) => taskSnapshot(task, latestCheckinByTask.get(task.id)))
      .sort(
        (a, b) =>
          TASK_STATUS_RANK[a.status] - TASK_STATUS_RANK[b.status] ||
          Number(Boolean(b.checkin)) - Number(Boolean(a.checkin)) ||
          (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) ||
          (a.dueDate || '9999').localeCompare(b.dueDate || '9999') ||
          a.id - b.id
      );
    const progress = projectProgress(tasks);
    const stats = taskStats(tasks);

    const summaryParts = [`当前整体进度 ${progress}%`];
    if (completedTasks.length) summaryParts.push(`本周完成 ${completedTasks.length} 项任务`);
    if (ongoingTasks.length) summaryParts.push(`${ongoingTasks.length} 项任务正在推进`);
    if (blockedTasks.length) summaryParts.push(`${blockedTasks.length} 项存在阻塞`);

    return {
      projectId: project.id,
      code: project.code,
      name: project.name,
      owner: project.owner,
      status: project.status,
      progress,
      checkinCount: weekCheckins.length,
      checkedTasks: taskRows.filter((task) => task.checkin).length,
      tasks: taskRows,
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
      pendingCount: pendingTasks.length,
      blockers: blockedTasks.map((task) => ({
        id: task.id,
        title: task.title,
        note: task.blocker || '存在未解决的阻塞项'
      })),
      overdueTasks: overdueTasks.map((task) => task.title),
      stats,
      summary: `${summaryParts.join('，')}。`
    };
  });

  const completedCount = sections.reduce((sum, section) => sum + section.completedTasks.length, 0);
  const checkinCount = sections.reduce((sum, section) => sum + section.checkinCount, 0);
  const averageProgress = sections.length
    ? Math.round(sections.reduce((sum, section) => sum + section.progress, 0) / sections.length)
    : 0;
  const blockedCount = sections.reduce((sum, section) => sum + section.blockers.length, 0);
  const overdueCount = sections.reduce((sum, section) => sum + section.overdueTasks.length, 0);
  const tasksTotal = sections.reduce((sum, section) => sum + section.tasks.length, 0);
  const tasksCheckedIn = sections.reduce((sum, section) => sum + section.checkedTasks, 0);

  const range = dateRangeLabel(weekStart, weekEnd);
  let summary = `本周（${range}）共推进 ${sections.length} 个项目，覆盖 ${tasksTotal} 项细分任务，其中 ${tasksCheckedIn} 项完成进度点检、${completedCount} 项任务本周收尾。当前项目平均进度为 ${averageProgress}%`;
  summary += blockedCount || overdueCount
    ? `，同时有 ${blockedCount + overdueCount} 项任务需要重点关注。`
    : '，整体推进节奏平稳。';

  const selectedIds = projects.map((project) => project.id);
  const openTasks = allTasks
    .filter(
      (task) =>
        selectedIds.includes(task.projectId) &&
        task.progress < 100 &&
        leafTasks(allTasks.filter((item) => item.projectId === task.projectId)).some(
          (leaf) => leaf.id === task.id
        )
    )
    .sort((a, b) => {
      const priorityRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
      return (
        (priorityRank[a.priority] ?? 9) - (priorityRank[b.priority] ?? 9) ||
        (a.dueDate || '9999').localeCompare(b.dueDate || '9999')
      );
    })
    .slice(0, 6);

  const nextPlanLines = openTasks.map((task) => {
    const project = projectMap.get(task.projectId);
    const due = task.dueDate ? `，计划 ${shortDate(task.dueDate)} 完成` : '';
    return `${task.title}（${project?.name || '项目'}${due}）`;
  });

  const riskLines = [];
  const openIssues = db
    .prepare(`SELECT * FROM issues WHERE status IN ('open', 'in_progress') ORDER BY severity, dueDate`)
    .all();
  sections.forEach((section) => {
    section.blockers.forEach((blocker) => {
      riskLines.push(`${section.name} · ${blocker.title}：${blocker.note}`);
    });
    section.overdueTasks.forEach((taskTitle) => {
      riskLines.push(`${section.name} · ${taskTitle}：已超过计划完成时间`);
    });
    const unchecked = section.tasks.filter((task) => task.status === 'in_progress' && !task.checkin);
    if (unchecked.length) {
      riskLines.push(
        `${section.name} · ${unchecked.length} 项进行中任务本周尚无进度点检`
      );
    }
    openIssues
      .filter((issue) => issue.projectId === section.projectId)
      .forEach((issue) => {
        const due = issue.dueDate ? `，目标 ${shortDate(issue.dueDate)} 解决` : '';
        riskLines.push(`${section.name} · Issue ${issue.code}（${issue.severity}）：${issue.title}${due}`);
      });
  });

  return {
    weekStart,
    weekEnd,
    summary,
    nextPlan: nextPlanLines.length
      ? nextPlanLines.map((line, index) => `${index + 1}. ${line}`).join('\n')
      : '本周暂无待推进的开放任务。',
    risks: riskLines.length
      ? riskLines.map((line) => `• ${line}`).join('\n')
      : '本周暂无阻塞或逾期风险。',
    snapshot: {
      version: 2,
      generatedAt: new Date().toISOString(),
      metrics: {
        projects: sections.length,
        tasksCompleted: completedCount,
        checkins: checkinCount,
        averageProgress,
        blockedCount,
        overdueCount,
        tasksTotal,
        tasksCheckedIn
      },
      projects: sections
    }
  };
}
