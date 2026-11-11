import { db, notify } from './db.js';
import { toDateStr } from './date.js';
import {
  addDays,
  isWorkday,
  projectEarnedValue,
  projectLeafTasks,
  remainingOfTask,
  workdayCount
} from './earned-value.js';
import { getConfig } from './work-progress.js';
import { detectSeriesStalled, recentWorkdays } from './execution.js';

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const ALERT_RULES = {
  project_spi: { label: '进度落后', target: 'project' },
  project_cpi: { label: '工时超支', target: 'project' },
  milestone_delay: { label: '里程碑延期', target: 'milestone' },
  task_stalled: { label: '任务停滞', target: 'task' },
  task_overdue: { label: '任务逾期', target: 'task' },
  estimate_bloat: { label: '估算膨胀', target: 'task' },
  task_blocked: { label: '长期阻塞', target: 'task' },
  acceptance_backlog: { label: '验收积压', target: 'acceptance' },
  report_missing: { label: '日报缺失', target: 'member' },
  resource_overload: { label: '资源过载', target: 'member' },
  temp_task_pending: { label: '临时任务待审核', target: 'temp_task' },
  escalate: { label: '预警升级', target: 'project' }
};

export const ALERT_STATUS = {
  open: { label: '待处理', tone: 'warning' },
  handled: { label: '已处理', tone: 'success' },
  accepted: { label: '接受风险', tone: 'info' },
  false_positive: { label: '误报', tone: 'neutral' },
  resolved: { label: '已消除', tone: 'neutral' }
};

const LEVEL_RANK = { yellow: 1, red: 2 };

function workdaysSince(isoString, date) {
  const start = String(isoString || '').slice(0, 10);
  if (!start) return 0;
  return workdayCount(addDays(start, 1), date);
}

function memberUserId(name) {
  const row = db.prepare('SELECT id FROM systemUsers WHERE name = ?').get(name);
  return row ? row.id : 0;
}

function isCritical(task) {
  return Boolean(Number(task.isCritical));
}

function projectOwners(project) {
  const owners = new Set();
  if (project.owner) owners.add(project.owner);
  const rows = db
    .prepare('SELECT assignees, assignee FROM tasks WHERE projectId = ?')
    .all(project.id);
  for (const row of rows) {
    const names = JSON.parse(row.assignees || '[]');
    if (Array.isArray(names)) names.forEach((name) => name && owners.add(name));
    else if (row.assignee) owners.add(row.assignee);
  }
  return [...owners];
}

/**
 * 写入或刷新一条预警：同一对象同一规则只保留一条。
 * 条件仍成立时只更新事实字段（等级/标题/明细/最近触发时间），不覆盖人工处理状态；
 * 已处理的预警不再重复推送；条件消失后再次出现才作为新周期重新打开。
 */
function upsertAlert(alert, recipients, dedupHours) {
  const now = new Date().toISOString();
  const existing = db
    .prepare(
      'SELECT * FROM alerts WHERE targetType = ? AND targetId = ? AND ruleCode = ?'
    )
    .get(alert.targetType, alert.targetId ?? 0, alert.ruleCode);
  const shouldNotify = (row) => {
    if (!row.lastNotifiedAt) return true;
    return Date.now() - new Date(row.lastNotifiedAt).getTime() >= dedupHours * 3600000;
  };

  if (existing && Number(existing.active ?? 1) === 0) {
    // 条件曾消失后再次成立：进入新周期，重置人工处理结论并通知
    const level =
      LEVEL_RANK[alert.level] > LEVEL_RANK[existing.level] ? alert.level : existing.level;
    db.prepare(
      `UPDATE alerts SET level = ?, title = ?, detail = ?, lastAt = ?, active = 1,
              resolvedAt = NULL, status = 'open', firstAt = ?, handledBy = NULL,
              handledAt = NULL, handleNote = '', escalatedAt = NULL, lastNotifiedAt = ?
       WHERE id = ?`
    ).run(level, alert.title, alert.detail, now, now, now, existing.id);
    pushNotifications({ ...alert, level }, recipients);
    return { id: existing.id, created: false, reopened: true, notified: true };
  }

  if (existing) {
    const level =
      LEVEL_RANK[alert.level] > LEVEL_RANK[existing.level] ? alert.level : existing.level;
    // 只更新事实字段；status/handledBy/handledAt/handleNote/firstAt 保持人工结果
    db.prepare(
      `UPDATE alerts SET level = ?, title = ?, detail = ?, lastAt = ?, active = 1 WHERE id = ?`
    ).run(level, alert.title, alert.detail, now, existing.id);
    // 只有仍处于「待处理」的预警才继续按去重窗口推送；已处理/误报不再打扰
    if (existing.status === 'open' && shouldNotify(existing)) {
      db.prepare('UPDATE alerts SET lastNotifiedAt = ? WHERE id = ?').run(now, existing.id);
      pushNotifications({ ...alert, level }, recipients);
      return { id: existing.id, created: false, notified: true };
    }
    return { id: existing.id, created: false, notified: false };
  }

  const inserted = db
    .prepare(
      `INSERT INTO alerts (projectId, targetType, targetId, ruleCode, level, title, detail, status,
                           firstAt, lastAt, lastNotifiedAt, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, 1)`
    )
    .run(
      alert.projectId ?? null,
      alert.targetType,
      alert.targetId ?? 0,
      alert.ruleCode,
      alert.level,
      alert.title,
      alert.detail,
      now,
      now,
      now
    );
  pushNotifications(alert, recipients);
  return { id: Number(inserted.lastInsertRowid), created: true, notified: true };
}

function pushNotifications(alert, recipients) {
  const unique = [...new Set((recipients || []).filter(Boolean))];
  for (const recipient of unique) {
    notify({
      kind: 'alert',
      title: `【${alert.level === 'red' ? '红' : '黄'}】${alert.title}`,
      body: alert.detail,
      recipient,
      sender: '系统',
      link: alert.projectId ? `/projects/${alert.projectId}/cockpit` : '/alerts'
    });
  }
}

function escalateOpenAlerts(date, dedupHours) {
  const escalateWorkdays = number(getConfig('escalateWorkdays'), 3);
  const aggregateDays = number(getConfig('aggregateYellowDays'), 7);
  const open = db.prepare("SELECT * FROM alerts WHERE status = 'open'").all();
  let escalated = 0;
  for (const alert of open) {
    if (alert.targetType === 'project') {
      const age = Math.floor(
        (Date.now() - new Date(alert.firstAt).getTime()) / 86400000
      );
      if (alert.level === 'yellow' && age >= aggregateDays && !alert.escalatedAt) {
        db.prepare("UPDATE alerts SET level = 'red', escalatedAt = ? WHERE id = ?").run(
          new Date().toISOString(),
          alert.id
        );
        pushNotifications(
          { ...alert, level: 'red', title: `预警升级：${alert.title}` },
          projectOwners(db.prepare('SELECT * FROM projects WHERE id = ?').get(alert.projectId) || {})
        );
        escalated += 1;
      }
      continue;
    }
    const age = workdaysSince(alert.firstAt, date);
    if (age >= escalateWorkdays && !alert.escalatedAt) {
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(alert.projectId);
      if (!project) continue;
      db.prepare("UPDATE alerts SET escalatedAt = ? WHERE id = ?").run(new Date().toISOString(), alert.id);
      upsertAlert(
        {
          projectId: project.id,
          targetType: 'project',
          targetId: project.id,
          ruleCode: 'escalate',
          level: 'red',
          title: `预警升级：${ALERT_RULES[alert.ruleCode]?.label || alert.ruleCode}`,
          detail: `${alert.title} 已超过 ${escalateWorkdays} 个工作日未处理，升级为项目级`
        },
        projectOwners(project),
        dedupHours
      );
      escalated += 1;
    }
  }
  return escalated;
}

function evaluateProject(project, date, dedupHours, counters) {
  const metrics = projectEarnedValue(project.id, date);
  if (!metrics) return;
  const owners = projectOwners(project);
  const spiYellow = number(getConfig('spiYellow'), 0.9);
  const spiRed = number(getConfig('spiRed'), 0.8);
  const cpiYellow = number(getConfig('cpiYellow'), 0.9);
  const cpiRed = number(getConfig('cpiRed'), 0.8);

  if (metrics.scoreEnabled && metrics.spi !== null && metrics.spi < spiYellow) {
    const result = upsertAlert(
      {
        projectId: project.id,
        targetType: 'project',
        targetId: project.id,
        ruleCode: 'project_spi',
        level: metrics.spi < spiRed ? 'red' : 'yellow',
        title: `${project.name} 进度落后`,
        detail: `SPI ${metrics.spi}（EV ${metrics.ev}h / PV ${metrics.pv}h），低于阈值 ${spiYellow}`
      },
      owners,
      dedupHours
    );
    counters[result.created ? 'created' : 'updated'] += 1;
    if (result.notified) counters.notified += 1;
  }
  if (metrics.scoreEnabled && metrics.cpi !== null && metrics.cpi < cpiYellow) {
    const result = upsertAlert(
      {
        projectId: project.id,
        targetType: 'project',
        targetId: project.id,
        ruleCode: 'project_cpi',
        level: metrics.cpi < cpiRed ? 'red' : 'yellow',
        title: `${project.name} 工时超支`,
        detail: `CPI ${metrics.cpi}（EV ${metrics.ev}h / AC ${metrics.ac}h），低于阈值 ${cpiYellow}`
      },
      owners,
      dedupHours
    );
    counters[result.created ? 'created' : 'updated'] += 1;
    if (result.notified) counters.notified += 1;
  }
  if (metrics.baseline.finishDate && metrics.forecastFinishDate > metrics.baseline.finishDate) {
    const redDays = number(getConfig('milestoneDelayRedDays'), 5);
    const result = upsertAlert(
      {
        projectId: project.id,
        targetType: 'milestone',
        targetId: project.id,
        ruleCode: 'milestone_delay',
        level: metrics.forecastDelayWorkdays > redDays ? 'red' : 'yellow',
        title: `${project.name} 里程碑延期`,
        detail: `预计完工 ${metrics.forecastFinishDate}，基线 ${metrics.baseline.finishDate}，延后 ${metrics.forecastDelayWorkdays} 个工作日`
      },
      owners,
      dedupHours
    );
    counters[result.created ? 'created' : 'updated'] += 1;
    if (result.notified) counters.notified += 1;
  }

  const tasks = projectLeafTasks(project.id);
  const today = date;
  const growth = number(getConfig('estimateGrowthRatio'), 0.3);
  const blockedDays = number(getConfig('blockOverdueWorkdays'), 2);
  const stalledDays = number(getConfig('stalledWorkdays'), 3);
  for (const task of tasks) {
    const assignees = JSON.parse(task.assignees || '[]');
    const recipients = [...owners, ...(Array.isArray(assignees) ? assignees : [])];
    const critical = isCritical(task) ? 'red' : 'yellow';
    const confirmed = number(task.confirmedProgress);
    if (task.dueDate && task.dueDate < today && confirmed < 100) {
      const result = upsertAlert(
        {
          projectId: project.id,
          targetType: 'task',
          targetId: task.id,
          ruleCode: 'task_overdue',
          level: critical,
          title: `任务逾期：${task.title}`,
          detail: `${project.name} · 计划 ${task.dueDate}，当前确认进度 ${confirmed}%`
        },
        recipients,
        dedupHours
      );
      counters[result.created ? 'created' : 'updated'] += 1;
      if (result.notified) counters.notified += 1;
    }
    const bac = number(task.bacHours);
    const remaining = remainingOfTask(task);
    if (bac > 0 && remaining > bac * (1 + growth)) {
      const result = upsertAlert(
        {
          projectId: project.id,
          targetType: 'task',
          targetId: task.id,
          ruleCode: 'estimate_bloat',
          level: 'yellow',
          title: `估算膨胀：${task.title}`,
          detail: `剩余 ${remaining}h 已超过 BAC ${bac}h 的 ${Math.round(growth * 100)}%`
        },
        recipients,
        dedupHours
      );
      counters[result.created ? 'created' : 'updated'] += 1;
      if (result.notified) counters.notified += 1;
    }
    if (Number(task.blocked) && task.blockedAt && workdaysSince(task.blockedAt, date) > blockedDays) {
      const result = upsertAlert(
        {
          projectId: project.id,
          targetType: 'task',
          targetId: task.id,
          ruleCode: 'task_blocked',
          level: critical,
          title: `长期阻塞：${task.title}`,
          detail: `已阻塞 ${workdaysSince(task.blockedAt, date)} 个工作日${task.blocker ? `：${task.blocker}` : ''}`
        },
        recipients,
        dedupHours
      );
      counters[result.created ? 'created' : 'updated'] += 1;
      if (result.notified) counters.notified += 1;
    }
    if (confirmed < 100 && detectSeriesStalled(task.id, date, confirmed)) {
      const result = upsertAlert(
        {
          projectId: project.id,
          targetType: 'task',
          targetId: task.id,
          ruleCode: 'task_stalled',
          level: critical,
          title: `任务停滞：${task.title}`,
          detail: `连续 ${stalledDays} 个工作日有工时但进度无变化`
        },
        recipients,
        dedupHours
      );
      counters[result.created ? 'created' : 'updated'] += 1;
      if (result.notified) counters.notified += 1;
    }
  }

  // 验收积压
  const backlogDays = number(getConfig('acceptanceOverdueWorkdays'), 3);
  const backlog = db
    .prepare(
      `SELECT a.id, a.appliedAt, t.title, t.assignee
       FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId
       WHERE a.result = 'pending' AND t.projectId = ?`
    )
    .all(project.id);
  for (const row of backlog) {
    if (workdaysSince(row.appliedAt, date) < backlogDays) continue;
    const result = upsertAlert(
      {
        projectId: project.id,
        targetType: 'acceptance',
        targetId: row.id,
        ruleCode: 'acceptance_backlog',
        level: 'yellow',
        title: `验收积压：${row.title}`,
        detail: `已等待 ${workdaysSince(row.appliedAt, date)} 个工作日，超过 ${backlogDays} 个工作日的时限`
      },
      [project.owner, row.assignee],
      dedupHours
    );
    counters[result.created ? 'created' : 'updated'] += 1;
    if (result.notified) counters.notified += 1;
  }

  // 待审核临时任务
  const reviewDays = number(getConfig('reviewOverdueWorkdays'), 2);
  const temps = db
    .prepare("SELECT * FROM tempTaskRequests WHERE status = 'pending' AND projectId = ?")
    .all(project.id);
  for (const temp of temps) {
    if (workdaysSince(temp.appliedAt, date) < reviewDays) continue;
    const result = upsertAlert(
      {
        projectId: project.id,
        targetType: 'temp_task',
        targetId: temp.id,
        ruleCode: 'temp_task_pending',
        level: 'yellow',
        title: `临时任务待审核：${temp.title}`,
        detail: `已等待 ${workdaysSince(temp.appliedAt, date)} 个工作日`
      },
      [project.owner, temp.assignee],
      dedupHours
    );
    counters[result.created ? 'created' : 'updated'] += 1;
    if (result.notified) counters.notified += 1;
  }
}

function evaluateMembers(date, dedupHours, counters) {
  const missingDays = number(getConfig('missingReportDays'), 2);
  const overloadRatio = number(getConfig('overloadRatio'), 1.2);
  const weeklyCapacity = number(getConfig('weeklyCapacityHours'), 40);
  const members = db
    .prepare(
      `SELECT DISTINCT u.id, u.name FROM systemUsers u
       JOIN tasks t ON t.assignee = u.name
       JOIN projects p ON p.id = t.projectId
       WHERE p.status IN ('planning', 'in_progress', 'on_hold')`
    )
    .all();
  const completedDays = recentWorkdays(addDays(date, -1), missingDays);
  for (const member of members) {
    const missing = completedDays.every((day) => {
      const row = db
        .prepare(
          "SELECT COUNT(*) AS count FROM dailyReports WHERE author = ? AND reportDate = ? AND status IN ('submitted', 'reviewed', 'locked')"
        )
        .get(member.name, day);
      return row.count === 0;
    });
    if (missing && completedDays.length >= missingDays) {
      const result = upsertAlert(
        {
          projectId: null,
          targetType: 'member',
          targetId: member.id,
          ruleCode: 'report_missing',
          level: 'yellow',
          title: `日报缺失：${member.name}`,
          detail: `连续 ${missingDays} 个工作日未提交日报`
        },
        [member.name],
        dedupHours
      );
      counters[result.created ? 'created' : 'updated'] += 1;
      if (result.notified) counters.notified += 1;
    }

    const load = db
      .prepare(
        `SELECT t.remainingHours, t.bacHours, t.confirmedProgress, t.projectId
         FROM tasks t
         JOIN projects p ON p.id = t.projectId
         WHERE t.assignee = ? AND p.status IN ('planning', 'in_progress', 'on_hold')`
      )
      .all(member.name)
      .reduce((sum, task) => sum + remainingOfTask(task), 0);
    const capacity = weeklyCapacity * 2 * overloadRatio;
    if (load > capacity) {
      const result = upsertAlert(
        {
          projectId: null,
          targetType: 'member',
          targetId: member.id,
          ruleCode: 'resource_overload',
          level: 'yellow',
          title: `资源过载：${member.name}`,
          detail: `未来两周计划负荷约 ${Math.round(load)}h，超过可用 ${weeklyCapacity * 2}h 的 ${Math.round(
            (load / (weeklyCapacity * 2)) * 100
          )}%`
        },
        [member.name],
        dedupHours
      );
      counters[result.created ? 'created' : 'updated'] += 1;
      if (result.notified) counters.notified += 1;
    }
  }
}

/** 每日/手动执行一次：计算全部规则，去重通知并处理升级；本轮未再命中的预警转为已消除 */
export function evaluateAlerts({ date = toDateStr() } = {}) {
  const runAt = new Date().toISOString();
  const dedupHours = number(getConfig('alertDedupHours'), 24);
  const counters = { created: 0, updated: 0, notified: 0 };
  const projects = db
    .prepare("SELECT * FROM projects WHERE status IN ('planning', 'in_progress', 'on_hold')")
    .all();
  for (const project of projects) {
    evaluateProject(project, date, dedupHours, counters);
  }
  evaluateMembers(date, dedupHours, counters);
  const escalated = escalateOpenAlerts(date, dedupHours);
  // 条件消失：本轮未被 upsert 触达（lastAt 早于 runAt）的 active 预警收敛。
  // 已人工处理的保留处理标签，只记录 resolvedAt；待处理的转 resolved。
  const resolvedRow = db
    .prepare(
      `UPDATE alerts
       SET status = CASE WHEN status = 'open' THEN 'resolved' ELSE status END,
           active = 0, resolvedAt = ?
       WHERE active = 1 AND lastAt < ?`
    )
    .run(runAt, runAt);
  return { date, ...counters, escalated, resolved: Number(resolvedRow.changes || 0) };
}

export function listAlerts({ status = 'open', projectId = null, level = null } = {}) {
  const params = [];
  let sql = `SELECT a.*, p.code AS projectCode, p.name AS projectName,
                    t.title AS taskTitle, u.name AS memberName
             FROM alerts a
             LEFT JOIN projects p ON p.id = a.projectId
             LEFT JOIN tasks t ON a.targetType = 'task' AND t.id = a.targetId
             LEFT JOIN systemUsers u ON a.targetType = 'member' AND u.id = a.targetId
             WHERE 1 = 1`;
  if (status === 'resolved') {
    sql += ' AND a.active = 0';
  } else if (status === 'open') {
    sql += " AND a.status = 'open' AND a.active = 1";
  } else if (status && status !== 'all') {
    sql += ' AND a.status = ?';
    params.push(status);
  }
  if (projectId) {
    sql += ' AND a.projectId = ?';
    params.push(projectId);
  }
  if (level) {
    sql += ' AND a.level = ?';
    params.push(level);
  }
  sql += " ORDER BY CASE a.level WHEN 'red' THEN 0 ELSE 1 END, a.lastAt DESC";
  return db
    .prepare(sql)
    .all(...params)
    .map((row) => ({
      ...row,
      ruleLabel: ALERT_RULES[row.ruleCode]?.label || row.ruleCode,
      statusMeta: ALERT_STATUS[Number(row.active) === 0 ? 'resolved' : row.status] || ALERT_STATUS.open,
      waitingWorkdays: workdaysSince(row.firstAt, toDateStr())
    }));
}

export function handleAlert(id, { action, note, actor }) {
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(id);
  if (!alert) throw new Error('预警不存在');
  if (Number(alert.active ?? 1) === 0) {
    const error = new Error('该预警已消除，不能重复处理');
    error.status = 409;
    throw error;
  }
  if (alert.status !== 'open') {
    const error = new Error('该预警已处理，不能重复处理');
    error.status = 409;
    throw error;
  }
  const statusMap = { handled: 'handled', accepted: 'accepted', false_positive: 'false_positive' };
  const status = statusMap[action];
  if (!status) throw new Error('处理结果只能是我已处理 / 接受风险 / 误报');
  if ((action === 'accepted' || action === 'false_positive') && !String(note || '').trim()) {
    throw new Error('接受风险或标记误报需要填写说明');
  }
  db.prepare(
    'UPDATE alerts SET status = ?, handleNote = ?, handledBy = ?, handledAt = ? WHERE id = ?'
  ).run(status, String(note || ''), actor, new Date().toISOString(), id);
  return { id, status };
}

export function alertSummary() {
  const rows = db
    .prepare('SELECT level, status, COUNT(*) AS count FROM alerts WHERE active = 1 GROUP BY level, status')
    .all();
  const summary = { red: 0, yellow: 0, open: 0 };
  for (const row of rows) {
    if (row.status === 'open') {
      summary.open += row.count;
      if (row.level === 'red') summary.red += row.count;
      else summary.yellow += row.count;
    }
  }
  return summary;
}

let alertTimer = null;

/** 启动后先跑一次，之后每小时评估（同日重复触发由 24 小时去重兜底） */
export function startAlertScheduler() {
  if (alertTimer) return alertTimer;
  try {
    evaluateAlerts();
  } catch (error) {
    console.error('[alerts] 首次评估失败', error);
  }
  alertTimer = setInterval(() => {
    try {
      evaluateAlerts();
    } catch (error) {
      console.error('[alerts] 定时评估失败', error);
    }
  }, 3600000);
  alertTimer.unref?.();
  return alertTimer;
}

export { isWorkday };
