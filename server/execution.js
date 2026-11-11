import { db, notify } from './db.js';
import { toDateStr } from './date.js';
import { addWorkdays, isWorkday, addDays, workdayCount } from './earned-value.js';
import { auditWork, getConfig, recomputeProject, recomputeTask } from './work-progress.js';

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(number(value) * factor) / factor;
}

function isWorkdayString(date) {
  return isWorkday(date);
}

/** 从某天往前取 n 个工作日（含当天），新到旧 */
export function recentWorkdays(date, count) {
  const dates = [];
  let cursor = date;
  while (dates.length < count && cursor > '2000-01-01') {
    if (isWorkdayString(cursor)) dates.push(cursor);
    cursor = addDays(cursor, -1);
  }
  return dates;
}

export const ANOMALY_META = {
  progress_jump: { label: '进度跳涨', tone: 'danger' },
  remaining_increase: { label: '剩余工时增加', tone: 'warning' },
  long_hours: { label: '超长工时', tone: 'warning' },
  stalled: { label: '耗时无进展', tone: 'warning' },
  stalled_series: { label: '连续耗时无进展', tone: 'danger' },
  blocked: { label: '阻塞', tone: 'danger' },
  unplanned: { label: '计划外工作', tone: 'warning' },
  temp_task: { label: '待审核临时任务', tone: 'info' }
};

/**
 * 单条目异常标记：进度跳涨、剩余上调、超长工时、耗时无进展、阻塞。
 * 连续无进展由 detectSeriesStalled 补齐。
 */
export function detectItemAnomalies(item) {
  const codes = [];
  const spike = number(getConfig('spikeThreshold'), 40);
  const longHours = number(getConfig('longHoursThreshold'), 10);
  const before = number(item.progressBefore);
  const after = number(item.progressAfter);
  if (after - before >= spike) codes.push('progress_jump');
  if (
    item.remainingBefore !== null &&
    item.remainingBefore !== undefined &&
    item.remainingAfter !== null &&
    item.remainingAfter !== undefined &&
    number(item.remainingAfter) > number(item.remainingBefore)
  ) {
    codes.push('remaining_increase');
  }
  if (number(item.hours) > longHours) codes.push('long_hours');
  if (number(item.hours) >= 4 && after === before) codes.push('stalled');
  if (item.entryStatus === 'blocked') codes.push('blocked');
  return codes.map((code) => ({ code, ...ANOMALY_META[code] }));
}

/** 连续 N 个工作日有工时但进度没动 */
export function detectSeriesStalled(taskId, date, progressAfter) {
  const days = number(getConfig('stalledWorkdays'), 3);
  const workdays = recentWorkdays(date, days);
  if (workdays.length < days) return false;
  for (const day of workdays) {
    const row = db
      .prepare(
        `SELECT i.hours, i.progressAfter
         FROM dailyReportItems i
         JOIN dailyReports r ON r.id = i.reportId
         WHERE i.taskId = ? AND r.reportDate = ?
         ORDER BY i.id DESC LIMIT 1`
      )
      .get(taskId, day);
    if (!row) return false;
    if (number(row.hours) <= 0) return false;
    if (number(row.progressAfter) !== number(progressAfter)) return false;
  }
  return true;
}

function evidenceOf(itemId) {
  return db
    .prepare('SELECT id, type, url, meta FROM dailyReportEvidence WHERE itemId = ? ORDER BY id')
    .all(itemId);
}

function tempRequestsOf(reportId) {
  return db
    .prepare('SELECT * FROM tempTaskRequests WHERE reportId = ? ORDER BY id')
    .all(reportId);
}

/**
 * 审阅面板：按项目汇总某日已提交日报，条目带异常标记。
 * 只返回 submitted / reviewed 的日报；草稿不进审阅。
 */
export function reviewBoard(date = toDateStr(), projectId = null) {
  const params = [date];
  let sql = `SELECT i.*, r.author, r.status AS reportStatus, r.submittedAt,
                    p.code AS projectCode, p.name AS projectName, p.owner AS projectOwner,
                    t.title AS taskTitle, t.measureMethod, t.bacHours AS taskBac
             FROM dailyReportItems i
             JOIN dailyReports r ON r.id = i.reportId
             JOIN projects p ON p.id = i.projectId
             LEFT JOIN tasks t ON t.id = i.taskId
             WHERE r.reportDate = ? AND r.status IN ('submitted', 'reviewed')`;
  if (projectId) {
    sql += ' AND i.projectId = ?';
    params.push(projectId);
  }
  sql += ' ORDER BY p.id, i.id';
  const items = db.prepare(sql).all(...params).map((row) => {
    const anomalies = detectItemAnomalies(row);
    if (row.taskId && detectSeriesStalled(row.taskId, date, row.progressAfter)) {
      anomalies.push({ code: 'stalled_series', ...ANOMALY_META.stalled_series });
    }
    return {
      ...row,
      anomalies,
      isAnomaly: anomalies.length > 0,
      evidence: evidenceOf(row.id)
    };
  });

  const nonProject = db
    .prepare(
      `SELECT n.*, r.author, p.code AS projectCode, p.name AS projectName, p.id AS projectId
       FROM dailyReportNonProject n
       JOIN dailyReports r ON r.id = n.reportId
       JOIN projects p ON p.id = (
         SELECT dp.projectId FROM dailyReportProjects dp
         WHERE dp.reportId = r.id ORDER BY dp.projectId LIMIT 1
       )
       WHERE r.reportDate = ? AND r.status IN ('submitted', 'reviewed')`
    )
    .all(date)
    .map((row) => ({
      ...row,
      anomalies: [{ code: 'unplanned', ...ANOMALY_META.unplanned }],
      isAnomaly: true
    }));

  const reportRows = db
    .prepare(
      `SELECT r.id, dp.projectId, r.author, r.status, r.totalHours, r.reviewNote, r.reviewedBy, r.reviewedAt,
              p.code AS projectCode, p.name AS projectName
       FROM dailyReports r
       JOIN dailyReportProjects dp ON dp.reportId = r.id
       JOIN projects p ON p.id = dp.projectId
       WHERE r.reportDate = ? AND r.status IN ('submitted', 'reviewed')
       ${projectId ? 'AND dp.projectId = ?' : ''}
       ORDER BY dp.projectId, r.id`
    )
    .all(...(projectId ? [date, projectId] : [date]));

  const tempTasks = db
    .prepare(
      `SELECT t.*, p.code AS projectCode, p.name AS projectName
       FROM tempTaskRequests t
       JOIN projects p ON p.id = t.projectId
       WHERE t.status = 'pending' ${projectId ? 'AND t.projectId = ?' : ''}
       ORDER BY t.id`
    )
    .all(...(projectId ? [projectId] : []));

  const groups = new Map();
  for (const report of reportRows) {
    const key = report.projectId;
    if (!groups.has(key)) {
      groups.set(key, {
        projectId: key,
        projectCode: report.projectCode,
        projectName: report.projectName,
        reports: [],
        items: [],
        nonProject: [],
        tempTasks: [],
        anomalyCount: 0,
        pendingCount: 0
      });
    }
    const group = groups.get(key);
    group.reports.push({
      id: report.id,
      author: report.author,
      status: report.status,
      totalHours: report.totalHours,
      reviewNote: report.reviewNote,
      reviewedBy: report.reviewedBy,
      reviewedAt: report.reviewedAt
    });
  }
  for (const item of items) {
    const group = groups.get(item.projectId);
    if (!group) continue;
    group.items.push({ ...item, report: group.reports.find((report) => report.id === item.reportId) });
    if (item.isAnomaly) group.anomalyCount += 1;
    if (!item.reviewResult || item.reviewResult === 'pending') group.pendingCount += 1;
  }
  for (const entry of nonProject) {
    const group = groups.get(entry.projectId);
    if (!group) continue;
    group.nonProject.push(entry);
    group.anomalyCount += 1;
  }
  for (const task of tempTasks) {
    const group = groups.get(task.projectId);
    if (!group) continue;
    group.tempTasks.push(task);
    group.anomalyCount += 1;
  }
  const list = [...groups.values()].sort(
    (a, b) => b.anomalyCount - a.anomalyCount || a.projectCode.localeCompare(b.projectCode)
  );
  return {
    date,
    groups: list,
    summary: {
      projects: list.length,
      items: items.length,
      anomalies: list.reduce((sum, group) => sum + group.anomalyCount, 0),
      pending: list.reduce((sum, group) => sum + group.pendingCount, 0)
    }
  };
}

function refreshReportReview(reportId, reviewer) {
  const rows = db.prepare('SELECT id, reviewResult FROM dailyReportItems WHERE reportId = ?').all(reportId);
  const report = db.prepare('SELECT id, status, author FROM dailyReports WHERE id = ?').get(reportId);
  if (!report) return;
  const returned = rows.some((row) => row.reviewResult === 'returned');
  if (returned) {
    // 退回只标记待重算，不回滚任务数值：剩余工时是绝对值，回滚会覆盖后续日报的调整；
    // 工时与数量是增量，保留 applied* 快照在重提时按差值幂等应用。
    db.prepare(
      `UPDATE dailyReports
       SET status = 'draft', reviewedBy = NULL, reviewedAt = NULL, reapplyPending = 1
       WHERE id = ?`
    ).run(reportId);
    return;
  }
  const allApproved = rows.length > 0 && rows.every((row) => row.reviewResult === 'approved');
  if (allApproved && report.status === 'submitted') {
    db.prepare('UPDATE dailyReports SET status = ?, reviewedBy = ?, reviewedAt = ? WHERE id = ?').run(
      'reviewed',
      reviewer,
      new Date().toISOString(),
      reportId
    );
  }
}

/**
 * 审阅动作：through / comment / request_change。
 * 要求修改会把日报退回草稿并解锁条目编辑，同时通知填报人。
 */
export function decideReviewItems({ itemIds, action, comment, reviewer }) {
  const ids = Array.isArray(itemIds) ? itemIds.map(Number).filter(Boolean) : [];
  if (!ids.length) throw new Error('请选择要处理的条目');
  const items = db
    .prepare(`SELECT * FROM dailyReportItems WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids);
  if (!items.length) throw new Error('条目不存在');
  const now = new Date().toISOString();
  const resultMap = { through: 'approved', comment: 'commented', request_change: 'returned' };
  const reviewResult = resultMap[action];
  if (!reviewResult) throw new Error('不支持的审阅动作');
  if (action === 'request_change' && !String(comment || '').trim()) {
    throw new Error('要求修改需要填写说明');
  }
  const update = db.prepare(
    'UPDATE dailyReportItems SET reviewResult = ?, reviewNote = ?, reviewedBy = ?, reviewedAt = ? WHERE id = ?'
  );
  db.exec('BEGIN');
  try {
    for (const item of items) {
      update.run(reviewResult, String(comment || ''), reviewer, now, item.id);
    }
    const reportIds = [...new Set(items.map((item) => item.reportId))];
    for (const reportId of reportIds) refreshReportReview(reportId, reviewer);
    if (action === 'request_change') {
      const report = db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(reportIds[0]);
      db.prepare('UPDATE dailyReports SET reviewNote = ? WHERE id = ?').run(String(comment || ''), reportIds[0]);
      if (report) {
        notify({
          kind: 'daily_report',
          title: '日报被要求修改',
          body: `${report.reportDate} 的日报需要修改：${comment}`,
          recipient: report.author,
          sender: reviewer,
          link: `/daily-reports/${report.id}/edit`
        });
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { updated: ids.length, action, reviewResult };
}

/** 保存日报里的临时任务申请（仅替换未审核的） */
export function replaceTempTasks(reportId, list) {
  const rows = Array.isArray(list) ? list : [];
  const report = db.prepare('SELECT * FROM dailyReports WHERE id = ?').get(reportId);
  if (!report) return;
  const fallbackProjectId =
    db
      .prepare('SELECT projectId FROM dailyReportProjects WHERE reportId = ? ORDER BY projectId LIMIT 1')
      .get(reportId)?.projectId || report.projectId;
  db.exec('BEGIN');
  try {
    db.prepare("DELETE FROM tempTaskRequests WHERE reportId = ? AND status = 'pending'").run(reportId);
    const insert = db.prepare(
      `INSERT INTO tempTaskRequests (reportId, projectId, title, reason, estimateHours, assignee, planDate, status, appliedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    );
    const now = new Date().toISOString();
    for (const row of rows) {
      const title = String(row.title || '').trim();
      if (!title) continue;
      insert.run(
        reportId,
        number(row.projectId) || fallbackProjectId,
        title,
        String(row.reason || '').trim(),
        Math.max(0, number(row.estimateHours)),
        String(row.assignee || report.author),
        row.planDate || report.reportDate,
        now
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function listTempTasks({ status = 'pending', projectId = null } = {}) {
  const params = [];
  let sql = `SELECT t.*, p.code AS projectCode, p.name AS projectName, r.reportDate
             FROM tempTaskRequests t
             JOIN projects p ON p.id = t.projectId
             LEFT JOIN dailyReports r ON r.id = t.reportId
             WHERE 1 = 1`;
  if (status && status !== 'all') {
    sql += ' AND t.status = ?';
    params.push(status);
  }
  if (projectId) {
    sql += ' AND t.projectId = ?';
    params.push(projectId);
  }
  sql += ' ORDER BY CASE t.status WHEN \'pending\' THEN 0 ELSE 1 END, t.id DESC';
  const today = toDateStr();
  return db.prepare(sql).all(...params).map((row) => ({
    ...row,
    waitingWorkdays: row.appliedAt
      ? workdayCount(addDays(String(row.appliedAt).slice(0, 10), 1), today)
      : 0
  }));
}

/**
 * 临时任务审核：通过则进入 WBS 并追加基线；驳回则归入计划外工作。
 */
export function decideTempTask(id, payload) {
  db.exec('BEGIN');
  try {
    const result = decideTempTaskInner(id, payload);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function decideTempTaskInner(id, { result, note, reviewer }) {
  const request = db.prepare('SELECT * FROM tempTaskRequests WHERE id = ?').get(id);
  if (!request) throw new Error('临时任务不存在');
  if (request.status !== 'pending') throw new Error('该临时任务已审核');
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(request.projectId);
  const now = new Date().toISOString();
  if (result === 'approved') {
    const hoursPerDay = number(getConfig('hoursPerDay'), 8);
    const estimateHours = Math.max(1, number(request.estimateHours));
    const startDate = request.planDate || toDateStr();
    const days = Math.max(1, Math.ceil(estimateHours / hoursPerDay));
    const dueDate = addWorkdays(startDate, days - 1);
    const sortOrder =
      (db.prepare('SELECT MAX(sortOrder) AS maxOrder FROM tasks WHERE projectId = ?').get(project.id)?.maxOrder ||
        0) + 10;
    const inserted = db
      .prepare(
        `INSERT INTO tasks (projectId, parentId, title, description, assignee, assignees, priority, estimateDays,
                            startDate, dueDate, progress, status, blocked, blocker, sortOrder, createdAt, updatedAt)
         VALUES (?, NULL, ?, ?, ?, ?, 'P2', ?, ?, ?, 0, 'todo', 0, '', ?, ?, ?)`
      )
      .run(
        project.id,
        request.title,
        request.reason,
        request.assignee || null,
        JSON.stringify(request.assignee ? [request.assignee] : []),
        days,
        startDate,
        dueDate,
        sortOrder,
        now,
        now
      );
    const taskId = Number(inserted.lastInsertRowid);
    db.prepare(
      `UPDATE tasks SET measureMethod = 'remaining', bacHours = ?, baselineBacHours = ?, remainingHours = ?,
                        selfProgress = 0, confirmedProgress = 0, source = 'temp', acceptanceStatus = 'none',
                        baselineStartDate = ?, baselineDueDate = ?, totalCount = 0, doneCount = 0,
                        dod = '', deliverableType = '', deliverableUrl = '', isCritical = 0
       WHERE id = ?`
    ).run(estimateHours, estimateHours, estimateHours, startDate, dueDate, taskId);
    if (request.assignee) {
      db.prepare(
        'INSERT INTO taskAssignees (taskId, userName, role, acHours, remainingHours) VALUES (?, ?, \'owner\', 0, ?)'
      ).run(taskId, request.assignee, estimateHours);
    }
    const bacBefore = Number(project.baselineBacHours) || 0;
    const bacAfter = bacBefore + estimateHours;
    db.prepare('UPDATE projects SET baselineBacHours = ? WHERE id = ?').run(bacAfter, project.id);
    db.prepare(
      `INSERT INTO baselineChanges
         (projectId, taskId, source, reason, bacBefore, bacAfter, remainingBefore, remainingAfter,
          finishBefore, finishAfter, status, applicant, approver, reviewNote, appliedAt, decidedAt)
       VALUES (?, ?, 'temp_task', ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)`
    ).run(
      project.id,
      taskId,
      `临时任务追加基线：${request.title}`,
      bacBefore,
      bacAfter,
      0,
      estimateHours,
      project.baselineFinishDate || null,
      dueDate,
      request.assignee || '系统',
      reviewer,
      String(note || ''),
      now,
      now
    );
    db.prepare(
      "UPDATE tempTaskRequests SET status = 'approved', reviewer = ?, reviewNote = ?, taskId = ?, decidedAt = ? WHERE id = ?"
    ).run(reviewer, String(note || ''), taskId, now, id);
    auditWork('task', taskId, 'temp_task_approved', 'pending', 'approved', reviewer, request.title);
    recomputeProject(project.id);
    notify({
      kind: 'project',
      title: '临时任务已通过',
      body: `${project.name} 的临时任务「${request.title}」已进入 WBS 并追加基线`,
      recipient: request.assignee || project.owner,
      sender: reviewer,
      link: `/projects/${project.id}`
    });
    return { status: 'approved', taskId };
  }

  if (result === 'rejected') {
    db.prepare(
      "UPDATE tempTaskRequests SET status = 'rejected', reviewer = ?, reviewNote = ?, decidedAt = ? WHERE id = ?"
    ).run(reviewer, String(note || ''), now, id);
    if (request.reportId && request.itemId) {
      const item = db.prepare('SELECT * FROM dailyReportItems WHERE id = ?').get(request.itemId);
      db.prepare(
        'INSERT INTO dailyReportNonProject (reportId, category, hours, note) VALUES (?, ?, ?, ?)'
      ).run(
        request.reportId,
        '计划外工作',
        number(item?.hours),
        `${request.title}${note ? `：${note}` : ''}`
      );
    }
    notify({
      kind: 'project',
      title: '临时任务被驳回',
      body: `${project.name} 的临时任务「${request.title}」已归入计划外工作`,
      recipient: request.assignee || project.owner,
      sender: reviewer,
      link: `/changes`
    });
    return { status: 'rejected' };
  }
  throw new Error('审核结果只能是通过或驳回');
}

/** 从日报条目生成基线变更申请（剩余工时上调且原因为需求变更时） */
export function baselineChangeFromItem(item, applicant) {
  if (!item?.taskId) return null;
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(item.taskId);
  if (!task) return null;
  const reason = String(item.remainingIncreaseReason || '');
  if (!/需求|变更|范围/.test(reason)) return null;
  const delta = number(item.remainingAfter) - number(item.remainingBefore);
  if (delta <= 0) return null;
  const bacBefore = number(task.bacHours);
  const pending = db
    .prepare(
      `SELECT id FROM baselineChanges
       WHERE sourceItemId = ? AND status IN ('pending', 'approved')`
    )
    .get(item.id);
  if (pending) return { id: pending.id, created: false };
  const now = new Date().toISOString();
  const inserted = db
    .prepare(
      `INSERT INTO baselineChanges
         (projectId, taskId, sourceItemId, source, reason, bacBefore, bacAfter, remainingBefore, remainingAfter,
          finishBefore, finishAfter, status, applicant, appliedAt)
       VALUES (?, ?, ?, 'daily_report', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    )
    .run(
      task.projectId,
      task.id,
      item.id,
      reason,
      bacBefore,
      bacBefore + delta,
      number(item.remainingBefore),
      number(item.remainingAfter),
      task.baselineDueDate || task.dueDate || null,
      addWorkdays(task.baselineDueDate || task.dueDate || toDateStr(), Math.ceil(delta / 8)),
      applicant,
      now
    );
  return { id: Number(inserted.lastInsertRowid), created: true };
}

export function createBaselineChange({
  projectId,
  taskId = null,
  reason,
  bacAfter,
  remainingAfter = null,
  applicant
}) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) throw new Error('项目不存在');
  const task = taskId ? db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) : null;
  const bacBefore = task ? number(task.bacHours) : number(project.baselineBacHours);
  const target = Math.max(0, number(bacAfter));
  if (!String(reason || '').trim()) throw new Error('请填写变更原因');
  if (target === bacBefore) throw new Error('变更后 BAC 与当前一致');
  const inserted = db
    .prepare(
      `INSERT INTO baselineChanges
         (projectId, taskId, source, reason, bacBefore, bacAfter, remainingBefore, remainingAfter,
          finishBefore, finishAfter, status, applicant, appliedAt)
       VALUES (?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    )
    .run(
      projectId,
      taskId,
      String(reason).trim(),
      bacBefore,
      target,
      task ? number(task.remainingHours) : null,
      remainingAfter === null ? (task ? number(task.remainingHours) : null) : number(remainingAfter),
      task ? task.baselineDueDate || task.dueDate || null : project.baselineFinishDate || null,
      project.baselineFinishDate || null,
      applicant,
      new Date().toISOString()
    );
  return Number(inserted.lastInsertRowid);
}

export function listBaselineChanges({ status = 'pending', projectId = null } = {}) {
  const params = [];
  let sql = `SELECT b.*, p.code AS projectCode, p.name AS projectName, t.title AS taskTitle
             FROM baselineChanges b
             JOIN projects p ON p.id = b.projectId
             LEFT JOIN tasks t ON t.id = b.taskId
             WHERE 1 = 1`;
  if (status && status !== 'all') {
    sql += ' AND b.status = ?';
    params.push(status);
  }
  if (projectId) {
    sql += ' AND b.projectId = ?';
    params.push(projectId);
  }
  sql += " ORDER BY CASE b.status WHEN 'pending' THEN 0 ELSE 1 END, b.id DESC";
  const today = toDateStr();
  return db.prepare(sql).all(...params).map((row) => ({
    ...row,
    waitingWorkdays: row.appliedAt
      ? workdayCount(addDays(String(row.appliedAt).slice(0, 10), 1), today)
      : 0
  }));
}

/**
 * 基线变更审批：通过才改 BAC（任务与项目基线同步），驳回保持原值，
 * 偏差继续体现在 EAC/CPI 上。
 */
export function decideBaselineChange(id, { result, note, approver }) {
  const change = db.prepare('SELECT * FROM baselineChanges WHERE id = ?').get(id);
  if (!change) throw new Error('变更申请不存在');
  if (change.status !== 'pending') throw new Error('该变更已处理');
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(change.projectId);
  const now = new Date().toISOString();
  if (result === 'approved') {
    db.exec('BEGIN');
    try {
      if (change.taskId) {
        const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(change.taskId);
        const delta = number(change.bacAfter) - number(change.bacBefore);
        db.prepare(
          'UPDATE tasks SET bacHours = ?, baselineBacHours = ? WHERE id = ?'
        ).run(change.bacAfter, change.bacAfter, change.taskId);
        if (!task?.baselineBacHours) {
          db.prepare('UPDATE tasks SET baselineBacHours = ? WHERE id = ?').run(change.bacAfter, change.taskId);
        }
        db.prepare('UPDATE projects SET baselineBacHours = ? WHERE id = ?').run(
          Math.max(0, number(project.baselineBacHours) + delta),
          change.projectId
        );
      } else {
        db.prepare('UPDATE projects SET baselineBacHours = ? WHERE id = ?').run(
          change.bacAfter,
          change.projectId
        );
      }
      db.prepare(
        "UPDATE baselineChanges SET status = 'approved', approver = ?, reviewNote = ?, decidedAt = ? WHERE id = ?"
      ).run(approver, String(note || ''), now, id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    auditWork(
      'project',
      change.projectId,
      'baseline_change',
      String(change.bacBefore),
      String(change.bacAfter),
      approver,
      change.reason
    );
    if (change.taskId) recomputeTask(change.taskId);
    recomputeProject(change.projectId);
    notify({
      kind: 'project',
      title: '基线变更已通过',
      body: `${project?.name || ''} 的基线变更已生效：BAC ${change.bacBefore}h → ${change.bacAfter}h`,
      recipient: change.applicant,
      sender: approver,
      link: `/projects/${change.projectId}`
    });
    return { status: 'approved' };
  }
  if (result === 'rejected') {
    db.prepare(
      "UPDATE baselineChanges SET status = 'rejected', approver = ?, reviewNote = ?, decidedAt = ? WHERE id = ?"
    ).run(approver, String(note || ''), now, id);
    notify({
      kind: 'project',
      title: '基线变更被驳回',
      body: `${project?.name || ''} 的基线变更申请被驳回，偏差继续体现在 EAC/CPI`,
      recipient: change.applicant,
      sender: approver,
      link: `/projects/${change.projectId}`
    });
    return { status: 'rejected' };
  }
  throw new Error('审批结果只能是通过或驳回');
}
