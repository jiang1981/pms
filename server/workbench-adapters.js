import { db, configValue } from './db.js';
import { assigneesOf, safeJson } from './domain.js';
import { addDays, toDateStr } from './date.js';
import { can, normalizeDataScope, DEFAULT_DATA_SCOPE } from './rbac.js';
import { relatedProjectMap } from './data-scope.js';
import { p3Flag } from './p3-flags.js';
import { p2Flag } from './p2-flags.js';
import { checkinPeriodAt } from './management-checkin-service.js';
import { dayDiff } from './workbench-scoring.js';

/**
 * P4a 九个待办适配器（契约 §4）：
 * task / approval / acceptance / issue / weekly / milestone / dept_checkin / alert / daily。
 * 每个适配器独立查询、独立异常；单源失败只标记该源 error，不拖垮整页。
 * 适配器只读源数据，不做任何写操作；完成动作由 workbench-service 调源服务执行。
 */

const HEALTH_SQL = `(SELECT h.finalLevel FROM projectHealthHistories h
  WHERE h.projectId = p.id ORDER BY h.date DESC LIMIT 1) AS projectHealth`;

const ISSUE_SEVERITY_LABELS = { P0: 'P0', P1: 'P1', P2: 'P2', P3: 'P3' };
const TASK_PRIORITY_LABELS = {
  urgent: '紧急',
  p0: 'P0',
  high: '高',
  p1: 'P1',
  medium: '中',
  p2: 'P2',
  low: '低',
  p3: 'P3'
};
const FLOW_LABELS = {
  requirement: '需求评审',
  projectInitiation: '立项审批',
  projectChange: '项目变更',
  softwareRelease: '版本发布',
  projectClose: '结项审批',
  projectAbort: '项目中止',
  projectRestart: '项目重启',
  taskAcceptance: '任务验收'
};

function isoDate(value) {
  return value ? String(value).slice(0, 10) : null;
}

function projectOf(row) {
  if (!row.projectId) return null;
  return {
    id: Number(row.projectId),
    code: row.projectCode || '',
    name: row.projectName || '',
    health: row.projectHealth || 'green'
  };
}

function overdueDaysOf(dueAt, today) {
  const due = isoDate(dueAt);
  if (!due) return 0;
  return Math.max(0, dayDiff(due, today));
}

function reasonsOf(base, item) {
  const reasons = [...base];
  if (item.overdueDays > 0) reasons.push(`已逾期 ${item.overdueDays} 天`);
  if (item.project?.health === 'red') reasons.push('项目红灯');
  else if (item.project?.health === 'yellow') reasons.push('项目黄灯');
  return reasons.filter(Boolean);
}

function baseItem(row) {
  return {
    key: '',
    source: '',
    sourceId: '',
    sources: [],
    typeLabel: '',
    title: '',
    subtitle: '',
    project: null,
    owner: '',
    actorRole: '',
    dueAt: null,
    waitingDays: 0,
    priority: null,
    severity: null,
    issueType: null,
    alertLevel: null,
    blocked: false,
    projectHealth: row.projectHealth || 'green',
    roleBonus: true,
    actions: ['open', 'snooze'],
    reasons: [],
    href: '',
    sourceVersion: '',
    createdAt: row.createdAt || '',
    updatedAt: row.updatedAt || row.createdAt || '',
    meta: {}
  };
}

/* ------------------------------ task ------------------------------ */

function loadTask(ctx) {
  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.status, t.progress, t.priority, t.blocked, t.dueDate,
              t.assignee, t.assignees, t.createdAt, t.updatedAt,
              p.id AS projectId, p.code AS projectCode, p.name AS projectName,
              p.owner AS projectOwner, ${HEALTH_SQL}
       FROM tasks t JOIN projects p ON p.id = t.projectId
       WHERE p.status IN ('in_progress', 'on_hold')
         AND (t.assignee = ? OR t.assignees LIKE ?)
         AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)
         AND t.progress < 100
         AND NOT EXISTS (
           SELECT 1 FROM taskAcceptances a WHERE a.taskId = t.id AND a.result = 'pending'
         )
       ORDER BY t.dueDate IS NULL, t.dueDate, t.id`
    )
    .all(ctx.actor.name, `%${ctx.actor.name}%`);
  return rows
    .filter((row) => assigneesOf(row).includes(ctx.actor.name))
    .map((row) => {
      const dueAt = isoDate(row.dueDate);
      const item = baseItem(row);
      Object.assign(item, {
        key: `task:${row.id}`,
        source: 'task',
        sourceId: String(row.id),
        typeLabel: '任务',
        title: row.title,
        subtitle: [row.projectName, row.progress < 100 ? `进度 ${row.progress}%` : ''].filter(Boolean).join(' · '),
        project: projectOf(row),
        owner: ctx.actor.name,
        actorRole: 'assignee',
        dueAt,
        overdueDays: overdueDaysOf(dueAt, ctx.today),
        priority: String(row.priority || '').toLowerCase(),
        blocked: Number(row.blocked) === 1,
        actions: ['open', 'snooze', 'done'],
        href: `/projects/${row.projectId}?task=${row.id}`,
        sourceVersion: `${row.updatedAt}|${row.progress}|${row.status}|${row.blocked}`,
        meta: { taskId: row.id, projectId: row.projectId, projectOwner: row.projectOwner }
      });
      item.reasons = reasonsOf(
        [
          TASK_PRIORITY_LABELS[item.priority] ? `优先级${TASK_PRIORITY_LABELS[item.priority]}` : '',
          item.blocked ? '任务被阻塞' : ''
        ],
        item
      );
      return item;
    });
}

/* ------------------------------ approval ------------------------------ */

function approvalHref(instance) {
  switch (instance.bizType) {
    case 'requirement':
      return `/requirements/${instance.bizId}`;
    case 'softwareRelease':
      return `/software/${instance.bizId}`;
    default:
      return instance.projectId ? `/projects/${instance.projectId}` : '/requirements';
  }
}

function loadApproval(ctx) {
  const rows = db
    .prepare(
      `SELECT i.id, i.flowKey, i.bizType, i.bizId, i.projectId, i.title, i.status, i.currentStepKey,
              i.version, i.createdAt, i.startedAt,
              n.id AS nodeId, n.stepKey, n.label AS nodeLabel, n.reviewers, n.sequence,
              n.dueAt AS nodeDueAt, n.createdAt AS nodeCreatedAt, n.updatedAt AS nodeUpdatedAt,
              p.code AS projectCode, p.name AS projectName, ${HEALTH_SQL}
       FROM approvalInstances i
       JOIN approvalNodes n ON n.instanceId = i.id
       LEFT JOIN projects p ON p.id = i.projectId
       WHERE i.status = 'running' AND n.status = 'pending' AND i.bizType <> 'taskAcceptance'
       ORDER BY i.id, n.sequence`
    )
    .all();
  const seen = new Set();
  const items = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    if (!safeJson(row.reviewers, []).includes(ctx.actor.name)) continue;
    seen.add(row.id);
    const startedAt = row.startedAt || row.createdAt;
    const item = baseItem(row);
    Object.assign(item, {
      key: `approval:${row.id}`,
      source: 'approval',
      sourceId: String(row.id),
      typeLabel: '审批',
      title: row.title || `${FLOW_LABELS[row.bizType] || row.bizType} #${row.bizId}`,
      subtitle: [FLOW_LABELS[row.bizType] || row.bizType, row.projectName].filter(Boolean).join(' · '),
      project: projectOf(row),
      owner: ctx.actor.name,
      actorRole: 'reviewer',
      dueAt: isoDate(row.nodeDueAt),
      waitingDays: Math.max(0, dayDiff(isoDate(startedAt), ctx.today)),
      actions: ['open', 'snooze'],
      href: approvalHref(row),
      sourceVersion: `${row.nodeUpdatedAt}|${row.version}|${row.currentStepKey}`,
      createdAt: startedAt,
      updatedAt: row.nodeUpdatedAt,
      meta: { instanceId: row.id, nodeId: row.nodeId, bizType: row.bizType, bizId: row.bizId }
    });
    item.reasons = reasonsOf([`当前节点：${row.nodeLabel || row.stepKey}`], item);
    items.push(item);
  }
  return items;
}

/* ------------------------------ acceptance ------------------------------ */

function loadAcceptance(ctx) {
  const rows = db
    .prepare(
      `SELECT a.id, a.taskId, a.applicant, a.result, a.reviewer, a.appliedAt,
              t.title AS taskTitle, t.projectId,
              p.code AS projectCode, p.name AS projectName, p.owner AS projectOwner, ${HEALTH_SQL}
       FROM taskAcceptances a
       JOIN tasks t ON t.id = a.taskId
       JOIN projects p ON p.id = t.projectId
       WHERE a.result = 'pending'
       ORDER BY a.appliedAt, a.id`
    )
    .all();
  const dueDays = Number(configValue('acceptanceOverdueWorkdays', 3)) || 3;
  return rows
    .filter(
      (row) =>
        (row.reviewer && row.reviewer === ctx.actor.name) ||
        (!row.reviewer && row.projectOwner === ctx.actor.name)
    )
    .map((row) => {
      const appliedAt = isoDate(row.appliedAt);
      const dueAt = appliedAt ? toDateStr(addDays(appliedAt, dueDays)) : null;
      const item = baseItem(row);
      Object.assign(item, {
        key: `acceptance:${row.id}`,
        source: 'acceptance',
        sourceId: String(row.id),
        typeLabel: '验收',
        title: row.taskTitle,
        subtitle: [row.projectName, row.applicant ? `申请人 ${row.applicant}` : ''].filter(Boolean).join(' · '),
        project: projectOf(row),
        owner: row.reviewer || ctx.actor.name,
        actorRole: row.reviewer ? 'reviewer' : 'projectOwner',
        dueAt,
        waitingDays: Math.max(0, dayDiff(appliedAt, ctx.today)),
        actions: ['open', 'snooze'],
        href: `/projects/${row.projectId}?acceptance=${row.id}`,
        sourceVersion: `${row.appliedAt}|${row.result}`,
        createdAt: row.appliedAt,
        updatedAt: row.appliedAt,
        meta: { acceptanceId: row.id, taskId: row.taskId, projectId: row.projectId }
      });
      item.reasons = reasonsOf([row.reviewer ? '我是验收人' : '我是项目负责人（兜底验收）'], item);
      return item;
    });
}

/* ------------------------------ issue ------------------------------ */

function loadIssue(ctx) {
  const rows = db
    .prepare(
      `SELECT i.id, i.code, i.title, i.type, i.severity, i.status, i.owner, i.reporter, i.verifier,
              i.dueDate, i.resolveDueAt, i.createdAt, i.updatedAt,
              p.id AS projectId, p.code AS projectCode, p.name AS projectName, ${HEALTH_SQL}
       FROM issues i LEFT JOIN projects p ON p.id = i.projectId
       WHERE (i.owner = ? AND i.status IN ('open', 'in_progress', 'reopened'))
          OR (i.verifier = ? AND i.status = 'resolved')
          OR (i.reporter = ? AND i.status = 'verified')
       ORDER BY i.dueDate IS NULL, i.dueDate, i.id`
    )
    .all(ctx.actor.name, ctx.actor.name, ctx.actor.name);
  return rows.map((row) => {
    const dueAt = isoDate(row.dueDate || row.resolveDueAt);
    const item = baseItem(row);
    // P1.5：负责人看活跃、验证人看待验证、提出人看已验证待关闭
    const actorRole =
      row.status === 'resolved' && row.verifier === ctx.actor.name
        ? 'verifier'
        : row.status === 'verified' && row.reporter === ctx.actor.name
          ? 'reporter'
          : 'assignee';
    const canVerify = row.status === 'resolved' && row.verifier === ctx.actor.name;
    Object.assign(item, {
      key: `issue:${row.id}`,
      source: 'issue',
      sourceId: String(row.id),
      typeLabel: row.status === 'resolved' ? '待验证问题' : row.status === 'verified' ? '待关闭问题' : '问题',
      title: row.title,
      subtitle: [row.projectName, row.code, ISSUE_SEVERITY_LABELS[row.severity] || row.severity]
        .filter(Boolean)
        .join(' · '),
      project: projectOf(row),
      owner: row.owner,
      actorRole,
      dueAt,
      overdueDays: overdueDaysOf(dueAt, ctx.today),
      priority: String(row.severity || '').toLowerCase(),
      severity: row.severity,
      issueType: row.type,
      actions: canVerify ? ['open', 'done', 'snooze'] : ['open', 'snooze'],
      href: `/issues/${row.id}`,
      sourceVersion: `${row.updatedAt}|${row.status}`,
      meta: { issueId: row.id, projectId: row.projectId, canVerify, verifyAction: canVerify ? 'verify' : null }
    });
    item.reasons = reasonsOf(
      [
        row.severity ? `严重度 ${row.severity}` : '',
        row.type === 'blocker' ? '阻塞类问题' : '',
        canVerify ? '等待你验证' : row.status === 'verified' ? '等待你关闭' : ''
      ],
      item
    );
    return item;
  });
}

/* ------------------------------ weekly ------------------------------ */

function loadWeekly(ctx) {
  const rows = db
    .prepare(
      `SELECT r.id, r.projectId, r.periodKey, r.periodStart, r.periodEnd, r.revision, r.status,
              r.confirmDeadlineAt, r.createdAt, r.updatedAt,
              c.status AS confirmStatus, c.objectionId,
              p.code AS projectCode, p.name AS projectName, ${HEALTH_SQL}
       FROM weeklyReportConfirmations c
       JOIN weeklyReports r ON r.id = c.reportId
       JOIN projects p ON p.id = r.projectId
       WHERE c.userId = ? AND c.status IN ('pending', 'objected')
         AND r.status = 'pending_confirm' AND r.isCurrent = 1
       ORDER BY r.confirmDeadlineAt, r.id`
    )
    .all(Number(ctx.actor.id ?? -1));
  return rows.map((row) => {
    const item = baseItem(row);
    const objected = row.confirmStatus === 'objected';
    Object.assign(item, {
      key: `weekly:${row.id}`,
      source: 'weekly',
      sourceId: String(row.id),
      typeLabel: '周报',
      title: `${row.projectName} ${row.periodKey} 周报`,
      subtitle: [row.periodName || '', '待我确认'].filter(Boolean).join(' · '),
      project: projectOf(row),
      owner: ctx.actor.name,
      actorRole: 'confirmer',
      dueAt: isoDate(row.confirmDeadlineAt),
      confirmDeadlineAt: row.confirmDeadlineAt,
      overdueDays: overdueDaysOf(isoDate(row.confirmDeadlineAt), ctx.today),
      actions: objected ? ['open', 'snooze'] : ['open', 'snooze', 'done'],
      href: `/reports/weekly/${row.id}`,
      sourceVersion: `${row.revision}|${row.status}|${row.confirmDeadlineAt}|${row.confirmStatus}`,
      meta: { reportId: row.id, revision: row.revision, objected }
    });
    item.reasons = reasonsOf([objected ? '我有未解决异议' : '我是确认人'], item);
    return item;
  });
}

/* ------------------------------ milestone ------------------------------ */

function loadMilestone(ctx) {
  const rows = db
    .prepare(
      `SELECT m.id, m.projectId, m.name, m.status, m.dueDate, m.owner, m.confidence,
              m.createdAt, m.updatedAt, dt.startDate AS planStartDate,
              p.code AS projectCode, p.name AS projectName, p.owner AS projectOwner, ${HEALTH_SQL},
              (SELECT MAX(c.checkDate) FROM milestoneCheckpoints c WHERE c.milestoneId = m.id) AS lastCheckDate
       FROM projectMilestones m JOIN projects p ON p.id = m.projectId
       LEFT JOIN tasks dt ON dt.id = m.derivedTaskId
       WHERE m.status NOT IN ('achieved', 'cancelled')
         AND p.status IN ('in_progress', 'on_hold')
         AND (m.owner = ? OR p.owner = ?)
       ORDER BY m.dueDate IS NULL, m.dueDate, m.id`
    )
    .all(ctx.actor.name, ctx.actor.name);
  const horizon = toDateStr(addDays(ctx.today, 3));
  const items = [];
  for (const row of rows) {
    // 从未点检时以计划开始日（派生任务开始日）为基准，缺省回退创建日；
    // 不能取今天，否则历史里程碑永远不会进入待办。
    const baseDate = row.lastCheckDate
      ? isoDate(row.lastCheckDate)
      : row.planStartDate
        ? isoDate(row.planStartDate)
        : isoDate(row.createdAt);
    const checkinDue = toDateStr(addDays(baseDate, 14));
    if (checkinDue > horizon) continue;
    const item = baseItem(row);
    Object.assign(item, {
      key: `milestone:${row.id}`,
      source: 'milestone',
      sourceId: String(row.id),
      typeLabel: '里程碑',
      title: row.name,
      subtitle: [row.projectName, `点检截止 ${checkinDue}`].filter(Boolean).join(' · '),
      project: projectOf(row),
      owner: row.owner || row.projectOwner,
      actorRole: row.owner === ctx.actor.name ? 'owner' : 'projectOwner',
      dueAt: checkinDue,
      overdueDays: overdueDaysOf(checkinDue, ctx.today),
      actions: ['open', 'snooze'],
      href: `/projects/${row.projectId}?milestone=${row.id}`,
      sourceVersion: `${row.updatedAt}|${row.status}|${row.lastCheckDate || ''}`,
      meta: { milestoneId: row.id, projectId: row.projectId, checkinDue }
    });
    item.reasons = reasonsOf(
      [row.owner === ctx.actor.name ? '我是里程碑负责人' : '我是项目负责人', `信心 ${row.confidence || 'medium'}`],
      item
    );
    items.push(item);
  }
  return items;
}

/* ------------------------------ dept_checkin ------------------------------ */

function loadDeptCheckin(ctx) {
  // S3b / I5：部门负责人只认 departments.managerId（lead 已退役），
  // 否则换负责人后旧负责人仍收到双周点检待办、新负责人看不到。
  const departments = db
    .prepare(
      `SELECT id, name FROM departments
        WHERE managerId = ? OR (managerId IS NULL AND lead = ?)`
    )
    .all(Number(ctx.actor?.id) || -1, ctx.actor?.name || '');
  if (!departments.length) {
    return { status: 'disabled', items: [], error: null };
  }
  const period = checkinPeriodAt(ctx.today);
  if (!period.active) {
    return { status: 'ok', items: [], error: null };
  }
  const items = [];
  const seen = new Set();
  for (const department of departments) {
    const rows = db
      .prepare(
        `SELECT p.id AS projectId, p.code AS projectCode, p.name AS projectName, p.owner, ${HEALTH_SQL},
                d.id AS departmentId, d.name AS departmentName
         FROM projects p JOIN departments d ON d.id = p.departmentId
         WHERE p.departmentId = ? AND p.status IN ('in_progress', 'on_hold')
           AND NOT EXISTS (
             SELECT 1 FROM managementCheckins c
             WHERE c.projectId = p.id AND c.periodStart = ?
           )
         ORDER BY p.id`
      )
      .all(department.id, period.periodStart);
    for (const row of rows) {
      const key = `dept_checkin:${department.id}:${row.projectId}:${period.periodStart}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const item = baseItem(row);
      Object.assign(item, {
        key,
        source: 'dept_checkin',
        sourceId: `${row.projectId}:${period.periodStart}`,
        typeLabel: '双周点检',
        title: `${row.projectName} 双周点检`,
        subtitle: `${department.name} · ${period.periodStart} ~ ${period.periodEnd}`,
        project: projectOf(row),
        owner: ctx.actor.name,
        actorRole: 'departmentLead',
        dueAt: period.checkinDue,
        overdueDays: overdueDaysOf(period.checkinDue, ctx.today),
        deptOverdue: ctx.today > period.checkinDue,
        actions: ['open', 'snooze'],
        href: `/board?departmentId=${department.id}&projectId=${row.projectId}`,
        sourceVersion: `${period.periodStart}|missing`,
        meta: {
          departmentId: department.id,
          projectId: row.projectId,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd
        }
      });
      item.reasons = reasonsOf(['我是部门负责人', '本周期尚未点检'], item);
      items.push(item);
    }
  }
  return { status: 'ok', items, error: null };
}

/* ------------------------------ alert ------------------------------ */

function loadAlert(ctx) {
  const rows = db
    .prepare(
      `SELECT a.id, a.projectId, a.targetType, a.targetId, a.ruleCode, a.level, a.title,
              a.detail, a.status, a.active, a.firstAt, a.lastAt,
              p.code AS projectCode, p.name AS projectName, ${HEALTH_SQL}
       FROM alerts a LEFT JOIN projects p ON p.id = a.projectId
       WHERE a.status = 'open' AND a.active = 1
       ORDER BY CASE a.level WHEN 'red' THEN 0 ELSE 1 END, a.lastAt DESC, a.id`
    )
    .all();
  const items = [];
  for (const row of rows) {
    const visible =
      !row.projectId ||
      ctx.visibleProjectIds === null ||
      ctx.visibleProjectIds.has(Number(row.projectId)) ||
      (row.targetType === 'member' && Number(row.targetId) === Number(ctx.actor.id));
    if (!visible) continue;
    const item = baseItem(row);
    const mergeKey =
      row.targetType === 'issue'
        ? `issue:${row.targetId}`
        : row.targetType === 'task'
          ? `task:${row.targetId}`
          : null;
    Object.assign(item, {
      key: `alert:${row.id}`,
      source: 'alert',
      sourceId: String(row.id),
      typeLabel: '预警',
      title: row.title,
      subtitle: [row.projectName, row.level === 'red' ? '红色预警' : '黄色预警'].filter(Boolean).join(' · '),
      project: projectOf(row),
      owner: ctx.actor.name,
      actorRole: 'watcher',
      dueAt: isoDate(row.lastAt || row.firstAt),
      alertLevel: row.level,
      actions: ['open', 'snooze', 'done'],
      href: row.projectId
        ? `/projects/${row.projectId}?alert=${row.id}`
        : row.targetType === 'issue'
          ? `/issues/${row.targetId}`
          : '/notifications',
      sourceVersion: `${row.lastAt}|${row.status}`,
      createdAt: row.firstAt,
      updatedAt: row.lastAt || row.firstAt,
      mergeKey,
      meta: { alertId: row.id, ruleCode: row.ruleCode, targetType: row.targetType, targetId: row.targetId }
    });
    item.reasons = reasonsOf(
      [row.level === 'red' ? '红色预警' : '黄色预警', row.detail || ''].filter(Boolean),
      item
    );
    items.push(item);
  }
  return items;
}

/* ------------------------------ daily ------------------------------ */

function loadDaily(ctx) {
  if (!can(ctx.actor, 'daily:write')) {
    return { status: 'disabled', items: [], error: null };
  }
  const today = ctx.today;
  const report = db
    .prepare('SELECT id, status FROM dailyReports WHERE author = ? AND reportDate = ?')
    .get(ctx.actor.name, today);
  if (report && report.status === 'submitted') return [];
  const item = baseItem({ createdAt: `${today}T00:00:00+08:00`, updatedAt: `${today}T00:00:00+08:00` });
  Object.assign(item, {
    key: `daily:${today}`,
    source: 'daily',
    sourceId: today,
    typeLabel: '日报',
    title: report ? '日报草稿待提交' : '填写今天的日报',
    subtitle: today,
    owner: ctx.actor.name,
    actorRole: 'author',
    dueAt: today,
    actions: ['open', 'snooze'],
    href: report ? `/daily-reports/${report.id}/edit` : '/daily-reports/new',
    sourceVersion: `${today}|${report ? report.status : 'missing'}`,
    reasons: ['今天还没有提交日报']
  });
  return [item];
}

/* ------------------------------ registry ------------------------------ */

function wrap(key, label, loader, ctx) {
  try {
    const result = loader(ctx);
    if (Array.isArray(result)) {
      return { key, label, status: 'ok', error: null, items: result };
    }
    return {
      key,
      label,
      status: result.status === 'disabled' ? 'disabled' : 'ok',
      error: null,
      items: result.items || []
    };
  } catch (error) {
    return {
      key,
      label,
      status: 'error',
      error: String(error?.message || error).slice(0, 200),
      items: []
    };
  }
}

/** 来源清单与顺序固定（契约 §4.1/§4.3） */
export const SOURCE_DEFS = [
  { key: 'task', label: '我的任务', loader: loadTask },
  { key: 'approval', label: '待我审批', loader: loadApproval },
  { key: 'acceptance', label: '待我验收', loader: loadAcceptance },
  { key: 'issue', label: '指派给我的问题', loader: loadIssue },
  { key: 'weekly', label: '待我确认周报', loader: loadWeekly, flag: () => p3Flag('weekly') },
  { key: 'milestone', label: '待点检里程碑', loader: loadMilestone, flag: () => p2Flag('milestone') },
  { key: 'dept_checkin', label: '部门双周点检', loader: loadDeptCheckin },
  { key: 'alert', label: '预警', loader: loadAlert },
  { key: 'daily', label: '日报提醒', loader: loadDaily }
];

/** 构建上下文：可见项目集合只算一次，供预警范围过滤复用 */
export function adapterContext(actor, { today, now = new Date() } = {}) {
  const scope = normalizeDataScope(actor?.dataScope, DEFAULT_DATA_SCOPE);
  let visibleProjectIds = null;
  if (scope !== 'all') {
    visibleProjectIds = new Set(
      [...relatedProjectMap(actor.name, scope, actor.departmentId ?? null).keys()].map(Number)
    );
  }
  return { actor, today, now, visibleProjectIds };
}

/** 运行全部适配器；单源失败独立返回 error 状态 */
export function loadSourceItems(ctx) {
  return SOURCE_DEFS.map((def) => {
    if (def.flag && !def.flag()) {
      return { key: def.key, label: def.label, status: 'disabled', error: null, items: [] };
    }
    return wrap(def.key, def.label, def.loader, ctx);
  });
}
