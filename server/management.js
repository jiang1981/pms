import { db } from './db.js';
import { daysBetween, toDateStr } from './date.js';
import { assigneesOf, leafTasks, safeJson } from './domain.js';
import { dailyWriterNames, isLateReport, localDateOf } from './daily-report.js';
import { nextPendingNode, orderedNodes } from './review-flow.js';

const REQUIREMENT_ORDER = ['draft', 'reviewing', 'approved', 'converted', 'completed', 'rejected', 'withdrawn'];
const PROJECT_ORDER = ['in_progress', 'planning', 'on_hold', 'completed', 'aborted'];
const ISSUE_STATUS_ORDER = ['open', 'in_progress', 'resolved', 'closed'];
const ISSUE_SEVERITY_ORDER = ['P0', 'P1', 'P2', 'P3'];
const ISSUE_TYPE_ORDER = ['risk', 'bug', 'blocker', 'dependency'];
const SOFTWARE_ORDER = ['pending', 'trial', 'published', 'retired'];

function countBy(items, keyFn, order) {
  const counts = new Map(order.map((key) => [key, 0]));
  for (const item of items) {
    const key = keyFn(item);
    if (!counts.has(key)) counts.set(key, 0);
    counts.set(key, counts.get(key) + 1);
  }
  return [...counts.entries()].map(([key, value]) => ({ key, value }));
}

function rate(part, total) {
  return total ? Math.round((part / total) * 100) : 0;
}

function dayPart(value) {
  return value ? String(value).slice(0, 10) : '';
}

function requirementBlock(requirements, today, weekStart) {
  const reviewing = requirements.filter((item) => item.status === 'reviewing');
  const reviewed = requirements.filter((item) => item.reviewedAt);
  const reviewDays = reviewed.map((item) =>
    Math.max(0, daysBetween(dayPart(item.createdAt), dayPart(item.reviewedAt)))
  );
  // 提交评审即发起顺序评审，不再有「待评审」；停滞改看评审中已经多久没有新结论
  const stalled = reviewing
    .map((item) => ({
      id: item.id,
      code: item.code,
      title: item.title,
      proposer: item.proposer,
      priority: item.priority,
      waitingDays: daysBetween(dayPart(item.updatedAt), today)
    }))
    .filter((item) => item.waitingDays >= 7)
    .sort((a, b) => b.waitingDays - a.waitingDays)
    .slice(0, 4);

  return {
    total: requirements.length,
    byStatus: countBy(requirements, (item) => item.status, REQUIREMENT_ORDER),
    reviewing: reviewing.length,
    approved: requirements.filter((item) => item.status === 'approved').length,
    // 「已完成」的需求也是从「已转项目」推进来的，转化率按已立项口径统计
    converted: requirements.filter((item) => item.status === 'converted' || item.status === 'completed').length,
    completed: requirements.filter((item) => item.status === 'completed').length,
    withdrawn: requirements.filter((item) => item.status === 'withdrawn').length,
    rejected: requirements.filter((item) => item.status === 'rejected').length,
    conversionRate: rate(
      requirements.filter((item) => item.status === 'converted' || item.status === 'completed').length,
      requirements.length
    ),
    newThisWeek: requirements.filter((item) => dayPart(item.createdAt) >= weekStart).length,
    avgReviewDays: reviewDays.length
      ? Math.round((reviewDays.reduce((sum, value) => sum + value, 0) / reviewDays.length) * 10) / 10
      : 0,
    stalled
  };
}

function projectBlock(projects, today) {
  const open = projects.filter((project) => project.status !== 'completed' && project.status !== 'aborted');
  const running = projects.filter((project) => project.status === 'in_progress');
  const overdue = open.filter((project) => project.endDate && project.endDate < today);
  const dueSoon = open.filter(
    (project) => project.endDate && project.endDate >= today && daysBetween(today, project.endDate) <= 14
  );
  // S2 / I11 + P2-1：对外项目进度唯一口径 = 叶子任务 BAC 加权确认进度（与部门看板、项目详情同源），
  // 人群也统一为「统计范围内全部项目」（含已完成/已终止），不再只看进行中，避免同屏两个同名不同值。
  const confirmedOf = (project) => Number(project.confirmedProgress ?? project.progress ?? 0);
  const weightOf = (project) => Number(project.progressWeight) || 0;
  const weightTotal = projects.reduce((sum, project) => sum + weightOf(project), 0);
  const weightedProgress = weightTotal
    ? Math.round(
        projects.reduce((sum, project) => sum + confirmedOf(project) * weightOf(project), 0) / weightTotal
      )
    : projects.length
      ? Math.round(projects.reduce((sum, project) => sum + confirmedOf(project), 0) / projects.length)
      : 0;
  const pipeline = [...overdue, ...dueSoon]
    .map((project) => ({
      id: project.id,
      code: project.code,
      name: project.name,
      owner: project.owner,
      status: project.status,
      progress: confirmedOf(project),
      endDate: project.endDate,
      daysLeft: project.endDate ? daysBetween(today, project.endDate) : null,
      health: project.health || null
    }))
    .sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999));

  return {
    total: projects.length,
    byStatus: countBy(projects, (project) => project.status, PROJECT_ORDER),
    running: running.length,
    planning: projects.filter((project) => project.status === 'planning').length,
    onHold: projects.filter((project) => project.status === 'on_hold').length,
    completed: projects.filter((project) => project.status === 'completed').length,
    aborted: projects.filter((project) => project.status === 'aborted').length,
    open: open.length,
    completionRate: rate(projects.filter((project) => project.status === 'completed').length, projects.length),
    // 与部门看板 metrics.progress.weighted 同一公式、同一人群：Σ(BAC×确认进度)/ΣBAC
    averageProgress: weightedProgress,
    overdueProjects: overdue.length,
    pipeline: pipeline.slice(0, 6)
  };
}

function taskBlock(tasks, projects, today) {
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const leaves = leafTasks(tasks);
  const unfinished = leaves.filter((task) => Number(task.progress) < 100);
  const overdue = unfinished.filter((task) => task.dueDate && task.dueDate < today);
  const blocked = unfinished.filter((task) => task.blocker);
  const risks = [...overdue, ...blocked.filter((task) => !overdue.includes(task))]
    .map((task) => {
      const project = projectById.get(task.projectId);
      const assignees = assigneesOf(task);
      return {
        id: task.id,
        title: task.title,
        assignee: assignees[0] ?? null,
        assignees,
        progress: Number(task.progress),
        dueDate: task.dueDate,
        overdueDays: task.dueDate && task.dueDate < today ? daysBetween(task.dueDate, today) : 0,
        blocker: task.blocker || '',
        projectId: project?.id ?? null,
        projectCode: project?.code ?? '',
        projectName: project?.name ?? ''
      };
    })
    .sort((a, b) => b.overdueDays - a.overdueDays || a.progress - b.progress)
    .slice(0, 8);

  return {
    total: leaves.length,
    done: leaves.filter((task) => Number(task.progress) >= 100).length,
    inProgress: leaves.filter((task) => Number(task.progress) > 0 && Number(task.progress) < 100).length,
    todo: leaves.filter((task) => Number(task.progress) === 0).length,
    blocked: blocked.length,
    overdue: overdue.length,
    unassigned: unfinished.filter((task) => assigneesOf(task).length === 0).length,
    completionRate: rate(leaves.filter((task) => Number(task.progress) >= 100).length, leaves.length),
    overdueRate: rate(overdue.length, leaves.length),
    risks
  };
}

function issueBlock(issues, weekStart) {
  const active = issues.filter((issue) => issue.status === 'open' || issue.status === 'in_progress');
  const byProject = new Map();
  for (const issue of active) {
    if (!issue.projectName) continue;
    const key = issue.projectCode || issue.projectName;
    const entry = byProject.get(key) || { key, projectName: issue.projectName, active: 0, overdue: 0 };
    entry.active += 1;
    if (issue.isOverdue) entry.overdue += 1;
    byProject.set(key, entry);
  }

  return {
    total: issues.length,
    byStatus: countBy(issues, (issue) => issue.status, ISSUE_STATUS_ORDER),
    bySeverity: countBy(active, (issue) => issue.severity, ISSUE_SEVERITY_ORDER),
    byType: countBy(active, (issue) => issue.type, ISSUE_TYPE_ORDER),
    active: active.length,
    overdue: active.filter((issue) => issue.isOverdue).length,
    critical: active.filter((issue) => issue.severity === 'P0').length,
    resolvedThisWeek: issues.filter((issue) => dayPart(issue.resolvedAt) >= weekStart).length,
    newThisWeek: issues.filter((issue) => dayPart(issue.createdAt) >= weekStart).length,
    resolveRate: rate(
      issues.filter((issue) => issue.status === 'resolved' || issue.status === 'closed').length,
      issues.length
    ),
    hotspots: [...byProject.values()].sort((a, b) => b.active - a.active).slice(0, 4)
  };
}

/** 三条审批流当前卡在谁手上、等了多久。只保留我参与的条目：当前轮到我、我在链路里给过结论、或我发起/接收。 */
export function approvalBlock(actorName, today) {
  const items = [];

  // 需求由提出人自己发起评审，所以提出人和链路上的评审人都算参与方
  const involvedWith = (nodes, people) =>
    people.some((name) => name && name === actorName) ||
    nodes.some((node) => node.reviewer === actorName || safeJson(node.reviewers, []).includes(actorName));

  for (const requirement of db
    .prepare("SELECT * FROM requirements WHERE status = 'reviewing' ORDER BY createdAt")
    .all()) {
    const nodes = db
      .prepare('SELECT * FROM requirementReviewNodes WHERE requirementId = ? ORDER BY sequence, id')
      .all(requirement.id);

    const active = nextPendingNode(orderedNodes(nodes));
    if (!active) continue;
    const done = orderedNodes(nodes).filter((node) => node.decision !== 'pending');
    const since = done.length ? dayPart(done[done.length - 1].decidedAt) : dayPart(requirement.createdAt);
    items.push({
      kind: 'requirement',
      id: requirement.id,
      code: requirement.code,
      title: requirement.title,
      applicant: requirement.proposer,
      roleLabel: active.roleLabel,
      sequence: active.sequence,
      totalNodes: nodes.length,
      waitingDays: Math.max(0, daysBetween(since, today)),
      mine: safeJson(active.reviewers, []).includes(actorName),
      reviewers: safeJson(active.reviewers, []),
      involved: involvedWith(nodes, [requirement.proposer]),
      priority: requirement.priority,
      link: `/requirements/${requirement.id}`
    });
  }

  for (const change of db.prepare("SELECT * FROM projectChanges WHERE status = 'reviewing'").all()) {
    const nodes = db
      .prepare('SELECT * FROM projectChangeNodes WHERE changeId = ? ORDER BY sequence, id')
      .all(change.id);
    const active = nextPendingNode(orderedNodes(nodes));
    if (!active) continue;
    const project = db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(change.projectId);
    const done = orderedNodes(nodes).filter((node) => node.decision !== 'pending');
    const since = done.length ? dayPart(done[done.length - 1].decidedAt) : dayPart(change.createdAt);
    items.push({
      kind: 'change',
      id: change.id,
      code: change.code,
      title: project?.name || '项目变更',
      projectCode: project?.code || '',
      applicant: change.applicant,
      reason: change.reason,
      itemCount: db.prepare('SELECT COUNT(*) AS count FROM projectChangeItems WHERE changeId = ?').get(change.id)
        .count,
      roleLabel: active.roleLabel,
      sequence: active.sequence,
      totalNodes: nodes.length,
      waitingDays: Math.max(0, daysBetween(since, today)),
      mine: safeJson(active.reviewers, []).includes(actorName),
      reviewers: safeJson(active.reviewers, []),
      involved: involvedWith(nodes, [change.applicant]),
      link: project ? `/projects/${project.id}` : '/projects'
    });
  }

  // 需求变更走同一条需求评审链，变更本身也进台账
  for (const change of db.prepare("SELECT * FROM requirementChanges WHERE status = 'reviewing' ORDER BY createdAt").all()) {
    const nodes = db
      .prepare('SELECT * FROM requirementChangeNodes WHERE changeId = ? ORDER BY sequence, id')
      .all(change.id);
    const active = nextPendingNode(orderedNodes(nodes));
    if (!active) continue;
    const requirement = db.prepare('SELECT id, code, title, priority FROM requirements WHERE id = ?').get(change.requirementId);
    const done = orderedNodes(nodes).filter((node) => node.decision !== 'pending');
    const since = done.length ? dayPart(done[done.length - 1].decidedAt) : dayPart(change.createdAt);
    items.push({
      kind: 'reqChange',
      id: change.id,
      code: change.code,
      title: `${requirement?.code || ''} ${requirement?.title || '需求变更'}`.trim(),
      requirementCode: requirement?.code || '',
      applicant: change.applicant,
      reason: change.reason,
      summary: change.summary,
      roleLabel: active.roleLabel,
      sequence: active.sequence,
      totalNodes: nodes.length,
      waitingDays: Math.max(0, daysBetween(since, today)),
      mine: safeJson(active.reviewers, []).includes(actorName),
      reviewers: safeJson(active.reviewers, []),
      involved: involvedWith(nodes, [change.applicant]),
      priority: requirement?.priority || '',
      link: requirement ? `/requirements/${requirement.id}` : '/requirements'
    });
  }

  for (const review of db.prepare("SELECT * FROM softwareReviews WHERE status = 'reviewing'").all()) {
    const nodes = db
      .prepare('SELECT * FROM softwareReviewNodes WHERE reviewId = ? ORDER BY sequence, id')
      .all(review.id);
    const active = nextPendingNode(orderedNodes(nodes));
    if (!active) continue;
    const software = db.prepare('SELECT id, code, name FROM controlSoftware WHERE id = ?').get(review.softwareId);
    const version = db.prepare('SELECT version FROM softwareVersions WHERE id = ?').get(review.versionId);
    const done = orderedNodes(nodes).filter((node) => node.decision !== 'pending');
    const since = done.length ? dayPart(done[done.length - 1].decidedAt) : dayPart(review.createdAt);
    items.push({
      kind: 'software',
      id: review.id,
      code: software?.code || '',
      title: `${software?.name || '工控软件'} ${version?.version || ''}`.trim(),
      applicant: review.initiator,
      roleLabel: active.roleLabel,
      sequence: active.sequence,
      totalNodes: nodes.length,
      waitingDays: Math.max(0, daysBetween(since, today)),
      mine: safeJson(active.reviewers, []).includes(actorName),
      reviewers: safeJson(active.reviewers, []),
      involved: involvedWith(nodes, [review.initiator]),
      link: software ? `/software/${software.id}` : '/software'
    });
  }

  const visible = items.filter((item) => item.involved);
  visible.sort(
    (a, b) =>
      Number(b.mine) - Number(a.mine) ||
      b.waitingDays - a.waitingDays ||
      a.kind.localeCompare(b.kind)
  );

  return {
    total: visible.length,
    mine: visible.filter((item) => item.mine).length,
    byKind: {
      requirement: visible.filter((item) => item.kind === 'requirement').length,
      reqChange: visible.filter((item) => item.kind === 'reqChange').length,
      change: visible.filter((item) => item.kind === 'change').length,
      software: visible.filter((item) => item.kind === 'software').length
    },
    avgWaitingDays: visible.length
      ? Math.round((visible.reduce((sum, item) => sum + item.waitingDays, 0) / visible.length) * 10) / 10
      : 0,
    blockedOverWeek: visible.filter((item) => item.waitingDays > 7).length,
    items: visible.slice(0, 12),
    done: finishedApprovals(actorName, today)
  };
}

const APPROVAL_RESULT = {
  approved: 'approved',
  converted: 'approved',
  completed: 'approved',
  rejected: 'rejected',
  withdrawn: 'withdrawn'
};

/** 已审结的审批：只看我参与过的链路，按结论时间倒序 */
function finishedApprovals(actorName, today) {
  const rows = [];

  const collect = ({ kind, id, code, title, applicant, createdAt, nodes, result, finishedAt, link, ...extra }) => {
    const ordered = orderedNodes(nodes);
    const decided = ordered.filter((node) => node.decision !== 'pending');
    const mineNode = ordered.find((node) => node.reviewer === actorName);
    const candidateNode = ordered.find((node) => safeJson(node.reviewers, []).includes(actorName));
    const initiated = applicant === actorName;
    if (!mineNode && !candidateNode && !initiated) return;
    const lastDecidedAt = decided.length ? decided[decided.length - 1].decidedAt : finishedAt;
    rows.push({
      kind,
      id,
      code,
      title,
      applicant,
      result,
      createdAt,
      decidedAt: lastDecidedAt || finishedAt || '',
      durationDays: Math.max(0, daysBetween(dayPart(createdAt), dayPart(lastDecidedAt || finishedAt || ''))),
      totalNodes: ordered.length,
      decidedCount: decided.length,
      // 我在链路里的位置：给过结论的节点 > 被指派的节点 > 只是发起人
      myRoleLabel: mineNode?.roleLabel || candidateNode?.roleLabel || '',
      myDecision: mineNode ? mineNode.decision : '',
      // 流程在我提交结论之前就结束了（多为下游节点被驳回截断）
      queued: Boolean(candidateNode && !mineNode && candidateNode.decision === 'pending'),
      link,
      ...extra
    });
  };

  for (const requirement of db
    .prepare("SELECT * FROM requirements WHERE status IN ('approved', 'converted', 'completed', 'rejected', 'withdrawn')")
    .all()) {
    collect({
      kind: 'requirement',
      id: requirement.id,
      code: requirement.code,
      title: requirement.title,
      applicant: requirement.proposer,
      createdAt: requirement.createdAt,
      nodes: db.prepare('SELECT * FROM requirementReviewNodes WHERE requirementId = ?').all(requirement.id),
      result: APPROVAL_RESULT[requirement.status] || 'approved',
      finishedAt: requirement.reviewedAt || requirement.updatedAt,
      priority: requirement.priority,
      link: `/requirements/${requirement.id}`
    });
  }

  for (const change of db
    .prepare("SELECT * FROM projectChanges WHERE status IN ('approved', 'rejected', 'withdrawn')")
    .all()) {
    const project = db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(change.projectId);
    collect({
      kind: 'change',
      id: change.id,
      code: change.code,
      title: project?.name || '项目变更',
      applicant: change.applicant,
      createdAt: change.createdAt,
      nodes: db.prepare('SELECT * FROM projectChangeNodes WHERE changeId = ?').all(change.id),
      result: APPROVAL_RESULT[change.status] || 'approved',
      finishedAt: change.finishedAt,
      itemCount: db.prepare('SELECT COUNT(*) AS count FROM projectChangeItems WHERE changeId = ?').get(change.id)
        .count,
      link: project ? `/projects/${project.id}` : '/projects'
    });
  }

  for (const change of db
    .prepare("SELECT * FROM requirementChanges WHERE status IN ('approved', 'rejected', 'withdrawn')")
    .all()) {
    const requirement = db.prepare('SELECT id, code, title, priority FROM requirements WHERE id = ?').get(change.requirementId);
    collect({
      kind: 'reqChange',
      id: change.id,
      code: change.code,
      title: `${requirement?.code || ''} ${requirement?.title || '需求变更'}`.trim(),
      applicant: change.applicant,
      createdAt: change.createdAt,
      nodes: db.prepare('SELECT * FROM requirementChangeNodes WHERE changeId = ?').all(change.id),
      result: APPROVAL_RESULT[change.status] || 'approved',
      finishedAt: change.finishedAt,
      summary: change.summary,
      priority: requirement?.priority || '',
      link: requirement ? `/requirements/${requirement.id}` : '/requirements'
    });
  }

  for (const review of db
    .prepare("SELECT * FROM softwareReviews WHERE status IN ('approved', 'rejected')")
    .all()) {
    const software = db.prepare('SELECT id, code, name FROM controlSoftware WHERE id = ?').get(review.softwareId);
    const version = db.prepare('SELECT version FROM softwareVersions WHERE id = ?').get(review.versionId);
    collect({
      kind: 'software',
      id: review.id,
      code: software?.code || '',
      title: `${software?.name || '工控软件'} ${version?.version || ''}`.trim(),
      applicant: review.initiator,
      createdAt: review.createdAt,
      nodes: db.prepare('SELECT * FROM softwareReviewNodes WHERE reviewId = ?').all(review.id),
      result: APPROVAL_RESULT[review.status] || 'approved',
      finishedAt: review.finishedAt,
      link: software ? `/software/${software.id}` : '/software'
    });
  }

  rows.sort((a, b) => String(b.decidedAt).localeCompare(String(a.decidedAt)));
  return rows;
}

/** 日报提交率：names 为应报人集合（dailyScope）；null 时回退到有日报权限的账号 */
function reportBlock(today = toDateStr(), names = null) {
  // S1.2：应报人由 dailyScope 提供，与部门日报汇总共用同一分母（不再二次按 daily:write 过滤）
  const writers = names ? [...names] : [...dailyWriterNames()];
  const reports = db
    .prepare("SELECT id, reportDate, author, status, submittedAt FROM dailyReports")
    .all()
    .filter((row) => !names || names.has(row.author));
  const submittedToday = reports.filter(
    (row) => row.reportDate === today && row.status === 'submitted'
  );
  const draftsToday = reports.filter(
    (row) => row.reportDate === today && row.status === 'draft'
  );
  const submittedNames = new Set(submittedToday.map((row) => row.author));
  const series = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const cursor = new Date(`${today}T00:00:00`);
    cursor.setDate(cursor.getDate() - offset);
    const date = toDateStr(cursor);
    const dayReports = reports.filter((row) => row.reportDate === date);
    const daySubmitted = dayReports.filter((row) => row.status === 'submitted');
    const submittedAuthors = new Set(daySubmitted.map((row) => row.author));
    series.push({
      date,
      label: date.slice(5),
      submitted: submittedAuthors.size,
      drafts: dayReports.filter((row) => row.status === 'draft').length,
      late: daySubmitted.filter((row) => localDateOf(row.submittedAt) > date).length,
      coverage: rate(submittedAuthors.size, writers.length)
    });
  }

  return {
    date: today,
    writers: writers.length,
    submitted: submittedToday.length,
    drafts: draftsToday.length,
    coverage: rate(submittedNames.size, writers.length),
    late: submittedToday.filter((row) => isLateReport(row)).length,
    missing: writers.filter((name) => !submittedNames.has(name)),
    series
  };
}

function softwareBlock(visibleSoftware) {
  return {
    total: visibleSoftware.length,
    byStatus: countBy(visibleSoftware, (item) => item.status, SOFTWARE_ORDER),
    licenseAlerts: visibleSoftware.filter(
      (item) => item.status !== 'retired' && (item.licenseExpired || item.licenseExpiring)
    ).length,
    versions: visibleSoftware.reduce((sum, item) => sum + (item.versionCount || 0), 0)
  };
}

function deliveryBlock(checkins, today) {
  const windowStart = new Date(`${today}T00:00:00`);
  windowStart.setDate(windowStart.getDate() - 6);
  const windowLabel = toDateStr(windowStart);
  const recent = checkins.filter((checkin) => dayPart(checkin.createdAt) >= windowLabel);
  const days = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const cursor = new Date(`${today}T00:00:00`);
    cursor.setDate(cursor.getDate() - offset);
    const key = toDateStr(cursor);
    days.push({
      date: key,
      checkins: recent.filter((checkin) => dayPart(checkin.createdAt) === key).length,
      completed: recent.filter(
        (checkin) => dayPart(checkin.createdAt) === key && Number(checkin.progress) >= 100
      ).length
    });
  }
  return {
    weekCheckins: recent.length,
    weekCompleted: recent.filter((checkin) => Number(checkin.progress) >= 100).length,
    activeAuthors: new Set(recent.map((checkin) => checkin.author).filter(Boolean)).size,
    days
  };
}

/** 驾驶舱只做部门整体统计，审批台账由 /api/dashboard 用 approvalBlock 单独按人下发 */
export function managementOverview({
  requirements,
  projects,
  tasks,
  issues,
  visibleSoftware,
  checkins,
  weekStart,
  weekEnd,
  today = toDateStr(),
  names = null,
  // S1.2：日报应到/未交口径由 dailyScope 提供，与部门日报汇总共用同一分母
  reportNames = names
}) {
  return {
    requirements: requirementBlock(requirements, today, weekStart),
    projects: projectBlock(projects, today),
    tasks: taskBlock(tasks, projects, today),
    issues: issueBlock(issues, weekStart),
    reports: reportBlock(today, reportNames),
    software: softwareBlock(visibleSoftware),
    delivery: deliveryBlock(checkins, today)
  };
}
