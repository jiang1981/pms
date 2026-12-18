import { configEntries, db } from './db.js';
import { toDateStr } from './date.js';
import { leafTasks } from './domain.js';
import { pvEvFor } from './earned-value.js';
import { computeProjectHealth } from './health.js';

/**
 * 阶段一进度口径：所有进度均由系统按计量方式计算，人工不直接写百分比。
 * selfProgress（自报）反映执行人填报，confirmedProgress（确认）在验收通过前封顶。
 */

export const DEFAULT_CONFIG = {
  hoursPerDay: 8,
  standardDailyHours: 8,
  maxDailyHours: 12,
  minHoursRatio: 0.8,
  confirmProgressCap: 90,
  checklistWeightTotal: 100,
  leafMinHours: 4,
  leafMaxHours: 40,
  backfillWorkdays: 5,
  spikeThreshold: 40,
  estimateGrowthRatio: 0.3,
  reportEditCutoffHour: 10,
  reviewOverdueWorkdays: 2,
  acceptanceOverdueWorkdays: 3,
  blockOverdueWorkdays: 2,
  missingReportDays: 2,
  overloadRatio: 1.2,
  snapshotHour: 0,
  // 阶段二/三：预警阈值与健康度权重（规则调优会写这些键）
  spiYellow: 0.9,
  spiRed: 0.8,
  cpiYellow: 0.9,
  cpiRed: 0.8,
  milestoneDelayRedDays: 5,
  alertDedupHours: 24,
  healthWeightSchedule: 30,
  healthWeightMilestone: 25,
  healthWeightCost: 15,
  healthWeightRisk: 15,
  healthWeightData: 15,
  // 阶段四：IM 通道
  imWebhookUrl: '',
  imWebhookType: 'generic',
  imTimeoutMs: 3000,
  imWebhookSecret: '',
  // P1.5：Issue SLA / 证据 / 自动关闭（PUT /api/config 可调）
  issueSlaP0ResponseMinutes: 30,
  issueSlaP0ResolveMinutes: 240,
  issueSlaP1ResponseMinutes: 120,
  issueSlaP1ResolveMinutes: 1440,
  issueSlaP2ResponseMinutes: 480,
  issueSlaP2ResolveMinutes: 4320,
  issueSlaP3ResponseMinutes: 1440,
  issueSlaP3ResolveMinutes: 3780,
  issueSlaP0Calendar: 'workday',
  issueSlaWorkStartHour: 9,
  issueSlaWorkEndHour: 18,
  issueSlaAtRiskPercent: 80,
  issueSlaEscalateDeptDays: 1,
  issueSlaEscalateAdminDays: 2,
  issueSlaAutoCloseWorkdays: 3,
  issueSlaReopenWindowDays: 30,
  issueEvidenceMaxBytes: 20971520,
  issueEvidenceMaxCount: 10,
  issueEvidenceTotalBytes: 104857600,
  issueEvidenceAllowArchive: 0,
  // P5 升级门禁：0（默认）= 无项目归属仅告警放行；1 = 严格模式拒绝发布。
  // 契约 §7 规则 4 允许平台通用软件发布，严格拦截只作为可选配置。
  upgradeRequireProject: 0
};

export const MEASURE_METHODS = {
  remaining: '剩余工时法',
  checklist: '检查项法',
  count: '数量法',
  zero100: '零一百法',
  fifty50: '五十五十法'
};

export function configMap() {
  const result = { ...DEFAULT_CONFIG };
  // 优先复用请求级配置快照，避免逐项目整表读取 appConfig
  for (const [key, value] of configEntries()) result[key] = value;
  return result;
}

export function getConfig(key) {
  return configMap()[key] ?? DEFAULT_CONFIG[key];
}

export function updateConfig(key, value, operator) {
  if (!(key in DEFAULT_CONFIG)) {
    const error = new Error(`未知配置项：${key}`);
    error.status = 400;
    throw error;
  }
  const before = getConfig(key);
  db.prepare(
    `INSERT INTO appConfig (key, value, updatedAt) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`
  ).run(key, JSON.stringify(value), new Date().toISOString());
  auditWork('config', null, key, before, value, operator, '配置调整');
  return { key, value };
}

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clampProgress(value) {
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function bacWeight(task) {
  const bac = number(task?.bacHours);
  if (bac > 0) return bac;
  return Math.max(1, number(task?.estimateDays, 1));
}

/** 任务当前剩余工时：显式剩余优先，否则用 BAC-AC 兜底。 */
export function remainingOf(task) {
  if (task?.remainingHours == null) {
    return Math.max(0, number(task?.bacHours) - number(task?.acHours));
  }
  return Math.max(0, number(task.remainingHours));
}

function checklistProgress(taskId) {
  const items = db
    .prepare('SELECT weight, checked FROM taskChecklistItems WHERE taskId = ? ORDER BY sortOrder, id')
    .all(taskId);
  const total = items.reduce((sum, item) => sum + number(item.weight), 0);
  if (total <= 0) return 0;
  const done = items
    .filter((item) => Number(item.checked) === 1)
    .reduce((sum, item) => sum + number(item.weight), 0);
  return clampProgress((done / total) * 100);
}

/** 自报进度：按计量方式计算，不考虑确认封顶。 */
export function selfProgressOf(task) {
  if (!task) return 0;
  if (task.acceptanceStatus === 'approved') return 100;
  const method = task.measureMethod || 'remaining';
  if (method === 'checklist') return checklistProgress(task.id);
  if (method === 'count') {
    const total = number(task.totalCount);
    if (total <= 0) return 0;
    return clampProgress((number(task.doneCount) / total) * 100);
  }
  if (method === 'zero100') return 0;
  if (method === 'fifty50') return number(task.acHours) > 0 ? 50 : 0;
  const ac = number(task.acHours);
  const remaining = remainingOf(task);
  if (ac + remaining <= 0) return ac > 0 ? 100 : 0;
  return clampProgress((ac / (ac + remaining)) * 100);
}

/** 确认进度：验收通过才 100，未验收按配置封顶。 */
export function confirmedProgressOf(task, cap = getConfig('confirmProgressCap')) {
  if (!task) return 0;
  if (task.acceptanceStatus === 'approved') return 100;
  const method = task.measureMethod || 'remaining';
  if (method === 'zero100') return 0;
  if (method === 'fifty50') return number(task.acHours) > 0 ? 50 : 0;
  return Math.min(selfProgressOf(task), Number(cap) || 90);
}

/**
 * 按 BAC 加权汇总一组叶子任务，BAC 为 0 时退回 estimateDays 权重。
 * 对外项目进度唯一口径：确认进度 = Σ(叶子任务确认进度 × BAC) / ΣBAC（S2 / I11）。
 * weight 为聚合权重，供多项目再汇总时复用，避免页面各自简单平均。
 */
export function rollupProject(tasks) {
  const leaves = leafTasks(tasks || []);
  if (!leaves.length) {
    return { total: 0, bac: 0, ac: 0, remaining: 0, weight: 0, selfProgress: 0, confirmedProgress: 0 };
  }
  let weightTotal = 0;
  let selfWeighted = 0;
  let confirmedWeighted = 0;
  let bac = 0;
  let ac = 0;
  let remaining = 0;
  for (const task of leaves) {
    const weight = bacWeight(task);
    weightTotal += weight;
    selfWeighted += selfProgressOf(task) * weight;
    confirmedWeighted += confirmedProgressOf(task) * weight;
    bac += number(task.bacHours);
    ac += number(task.acHours);
    remaining += remainingOf(task);
  }
  return {
    total: leaves.length,
    bac: Math.round(bac * 100) / 100,
    ac: Math.round(ac * 100) / 100,
    remaining: Math.round(remaining * 100) / 100,
    weight: Math.round(weightTotal * 100) / 100,
    selfProgress: weightTotal > 0 ? clampProgress(selfWeighted / weightTotal) : 0,
    confirmedProgress: weightTotal > 0 ? clampProgress(confirmedWeighted / weightTotal) : 0
  };
}

/**
 * 任务完成时点：优先取状态变更/验收审批审计，其次验收记录、日快照状态，最后用日报点检兜底。
 * 每条来源都按项目全量叶子任务聚合，不再受“最近 N 条点检”截断影响。
 */
export function projectTaskCompletions(projectId) {
  const leaves = db
    .prepare(
      `SELECT t.id, t.progress, t.status
       FROM tasks t
       WHERE t.projectId = ? AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)`
    )
    .all(projectId);
  if (!leaves.length) {
    return { total: 0, done: 0, dated: 0, undated: 0, events: [], sources: {} };
  }

  const collect = (rows) => {
    const map = new Map();
    rows.forEach((row) => {
      const date = row.date ? toDateStr(new Date(row.date)) : null;
      if (date && !map.has(row.taskId)) map.set(row.taskId, date);
    });
    return map;
  };

  const auditStatus = collect(
    db
      .prepare(
        `SELECT w.entityId AS taskId, MIN(w.createdAt) AS date
         FROM workAuditLogs w JOIN tasks t ON t.id = w.entityId
         WHERE t.projectId = ? AND w.entity = 'task' AND w.field = 'status' AND w.newValue = 'done'
           AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)
         GROUP BY w.entityId`
      )
      .all(projectId)
  );
  const auditAcceptance = collect(
    db
      .prepare(
        `SELECT w.entityId AS taskId, MIN(w.createdAt) AS date
         FROM workAuditLogs w JOIN tasks t ON t.id = w.entityId
         WHERE t.projectId = ? AND w.entity = 'task' AND w.field = 'acceptanceStatus' AND w.newValue = 'approved'
           AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)
         GROUP BY w.entityId`
      )
      .all(projectId)
  );
  const acceptance = collect(
    db
      .prepare(
        `SELECT a.taskId, MIN(a.reviewedAt) AS date
         FROM taskAcceptances a JOIN tasks t ON t.id = a.taskId
         WHERE t.projectId = ? AND a.result = 'approved' AND a.reviewedAt IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)
         GROUP BY a.taskId`
      )
      .all(projectId)
  );
  const snapshot = collect(
    db
      .prepare(
        `SELECT s.taskId, MIN(s.snapshotDate) AS date
         FROM taskSnapshots s JOIN tasks t ON t.id = s.taskId
         WHERE t.projectId = ? AND s.status = 'done'
           AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parentId = t.id)
         GROUP BY s.taskId`
      )
      .all(projectId)
  );
  const checkin = collect(
    db
      .prepare(
        `SELECT c.taskId, MIN(c.createdAt) AS date
         FROM checkins c JOIN tasks t ON t.id = c.taskId
         WHERE t.projectId = ? AND c.progress = 100
           AND NOT EXISTS (SELECT 1 FROM tasks c2 WHERE c2.parentId = t.id)
         GROUP BY c.taskId`
      )
      .all(projectId)
  );

  const events = [];
  const sources = { auditStatus: 0, auditAcceptance: 0, acceptance: 0, snapshot: 0, checkin: 0 };
  leaves.forEach((task) => {
    const hit =
      (auditStatus.has(task.id) && ['auditStatus', auditStatus.get(task.id)]) ||
      (auditAcceptance.has(task.id) && ['auditAcceptance', auditAcceptance.get(task.id)]) ||
      (acceptance.has(task.id) && ['acceptance', acceptance.get(task.id)]) ||
      (snapshot.has(task.id) && ['snapshot', snapshot.get(task.id)]) ||
      (checkin.has(task.id) && ['checkin', checkin.get(task.id)]) ||
      null;
    if (!hit) return;
    sources[hit[0]] += 1;
    events.push({ taskId: task.id, date: hit[1], source: hit[0] });
  });

  const done = leaves.filter((task) => Number(task.progress) >= 100).length;
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.taskId - b.taskId));
  return { total: leaves.length, done, dated: events.length, undated: Math.max(0, done - events.length), events, sources };
}

export function auditWork(entity, entityId, field, oldValue, newValue, operator, reason = '') {
  db.prepare(
    `INSERT INTO workAuditLogs (entity, entityId, field, oldValue, newValue, operator, reason, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entity,
    entityId ?? null,
    field || '',
    oldValue == null ? '' : String(oldValue),
    newValue == null ? '' : String(newValue),
    operator || '',
    reason || '',
    new Date().toISOString()
  );
}

function assigneeRows(taskId) {
  return db.prepare('SELECT * FROM taskAssignees WHERE taskId = ? ORDER BY id').all(taskId);
}

/**
 * 任务级剩余工时被编辑后同步到责任人分摊，保证 recomputeTask 汇总不丢失这次调整。
 * 差额落在首位责任人身上，其余人分摊不变。
 */
export function alignAssigneeRemaining(taskId, remainingHours) {
  const rows = assigneeRows(taskId);
  if (!rows.length) return;
  const sum = rows.reduce((total, row) => total + number(row.remainingHours), 0);
  const delta = number(remainingHours) - sum;
  if (Math.abs(delta) < 0.001) return;
  db.prepare('UPDATE taskAssignees SET remainingHours = ? WHERE id = ?').run(
    Math.max(0, number(rows[0].remainingHours) + delta),
    rows[0].id
  );
}

/** 重新计算单个任务的 AC/剩余/双进度，并回写 tasks.progress 镜像。 */
export function recomputeTask(taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!task) return null;
  const rows = assigneeRows(taskId);
  let ac = number(task.acHours);
  let remaining = task.remainingHours == null ? null : number(task.remainingHours);
  if (rows.length) {
    ac = rows.reduce((sum, row) => sum + number(row.acHours), 0);
    remaining = rows.reduce((sum, row) => sum + number(row.remainingHours), 0);
  }
  const merged = { ...task, acHours: ac, remainingHours: remaining };
  const self = selfProgressOf(merged);
  const confirmed = confirmedProgressOf(merged);
  let status = confirmed >= 100 ? 'done' : ac > 0 || self > 0 ? 'in_progress' : 'todo';
  if (task.acceptanceStatus === 'pending' || task.acceptanceStatus === 'returned') {
    status = 'in_progress';
  }
  db.prepare(
    `UPDATE tasks
       SET acHours = ?, remainingHours = ?, selfProgress = ?, confirmedProgress = ?,
           progress = ?, status = ?, updatedAt = ?
     WHERE id = ?`
  ).run(
    Math.round(ac * 100) / 100,
    remaining == null ? null : Math.round(remaining * 100) / 100,
    self,
    confirmed,
    confirmed,
    status,
    new Date().toISOString(),
    taskId
  );
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
}

export function recomputeProject(projectId) {
  const tasks = db.prepare('SELECT * FROM tasks WHERE projectId = ?').all(projectId);
  return rollupProject(tasks);
}

function ensureAssigneeRow(task, operator) {
  const existing = db
    .prepare('SELECT * FROM taskAssignees WHERE taskId = ? AND userName = ?')
    .get(task.id, operator);
  if (existing) return existing;
  const row = {
    id: null,
    taskId: task.id,
    userName: operator,
    acHours: 0,
    remainingHours: remainingOf(task)
  };
  const info = db
    .prepare(
      `INSERT INTO taskAssignees (taskId, userName, role, acHours, remainingHours, lastReportDate)
       VALUES (?, ?, 'owner', 0, ?, NULL)`
    )
    .run(task.id, operator, row.remainingHours);
  return { ...row, id: Number(info.lastInsertRowid) };
}

/**
 * 应用一条日报条目：工时归集、剩余工时、检查项、数量增量。
 * 返回应用前后的任务进度，供条目 progressBefore/progressAfter 留痕。
 */
export function applyReportItem({
  taskId,
  hours = 0,
  remainingAfter = null,
  remainingIncreaseReason = '',
  checkedItemIds = [],
  countDelta = 0,
  entryStatus = 'in_progress',
  blockReason = '',
  blockParty = '',
  operator,
  reportId = null,
  itemId = null,
  reportDate = toDateStr()
}) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!task) {
    const error = new Error('任务不存在');
    error.status = 404;
    throw error;
  }
  const before = {
    selfProgress: number(task.selfProgress),
    confirmedProgress: number(task.confirmedProgress),
    acHours: number(task.acHours),
    remainingHours: task.remainingHours == null ? null : number(task.remainingHours)
  };
  const method = task.measureMethod || 'remaining';
  // 有符号差值：首次应用即全量，重提时只传与 appliedHours 的差额（允许负数更正）
  const deltaHours = number(hours);
  const isRemaining = method === 'remaining' || method === 'fifty50';

  let rows = assigneeRows(taskId);
  if (!rows.length) {
    ensureAssigneeRow(task, operator);
    rows = assigneeRows(taskId);
  }
  const target = rows.find((row) => row.userName === operator) || ensureAssigneeRow(task, operator);

  // 工时归集到填报人名下
  if (deltaHours !== 0) {
    const nextAc = Math.max(0, number(target.acHours) + deltaHours);
    db.prepare(
      `UPDATE taskAssignees SET acHours = ?, lastReportDate = ? WHERE id = ?`
    ).run(nextAc, reportDate, target.id);
    auditWork(
      'task',
      taskId,
      'acHours',
      target.acHours,
      nextAc,
      operator,
      `日报 #${reportId ?? '-'} 条目 #${itemId ?? '-'} 工时 ${deltaHours > 0 ? '+' : ''}${deltaHours}`
    );
  }

  // 检查项勾选
  const ids = Array.isArray(checkedItemIds) ? checkedItemIds.map(Number).filter(Boolean) : [];
  if (ids.length) {
    const now = new Date().toISOString();
    const update = db.prepare(
      `UPDATE taskChecklistItems SET checked = 1, checkedAt = ?, checkedBy = ?
       WHERE id = ? AND taskId = ? AND checked = 0`
    );
    for (const id of ids) {
      const info = update.run(now, operator, id, taskId);
      if (Number(info.changes) > 0) {
        auditWork('task', taskId, 'checklist', 0, 1, operator, `勾选检查项 #${id}`);
      }
    }
  }

  // 数量增量
  if (number(countDelta) !== 0) {
    const total = number(task.totalCount);
    const nextDone = Math.max(0, Math.min(total || number(task.doneCount) + number(countDelta), number(task.doneCount) + number(countDelta)));
    db.prepare('UPDATE tasks SET doneCount = ? WHERE id = ?').run(nextDone, taskId);
    auditWork('task', taskId, 'doneCount', task.doneCount, nextDone, operator, `日报 #${reportId ?? '-'} 数量增量 ${countDelta}（幂等v2）`);
  }

  // 剩余工时：remainingAfter 为任务级剩余，落在填报人名下
  if (isRemaining && remainingAfter != null && remainingAfter !== '') {
    rows = assigneeRows(taskId);
    const others = rows
      .filter((row) => row.id !== target.id)
      .reduce((sum, row) => sum + number(row.remainingHours), 0);
    const nextRemaining = Math.max(0, number(remainingAfter) - others);
    const previous = number(target.remainingHours);
    db.prepare('UPDATE taskAssignees SET remainingHours = ? WHERE id = ?').run(nextRemaining, target.id);
    if (nextRemaining > previous + 0.001) {
      if (!remainingIncreaseReason.trim()) {
        const error = new Error('剩余工时上调必须填写原因');
        error.status = 400;
        throw error;
      }
      auditWork('task', taskId, 'remainingHours', previous, nextRemaining, operator, remainingIncreaseReason.trim());
    }
  }

  if (entryStatus === 'blocked') {
    const now = new Date().toISOString();
    // 连续阻塞以首次进入时间为准：重复日报不重置 blockedAt；解除后再次阻塞重新计时
    const firstBlock = Number(task.blocked) !== 1 || !task.blockedAt;
    db.prepare(
      `UPDATE tasks SET blocked = 1, blocker = ?,
              blockedAt = CASE WHEN blocked = 0 OR blockedAt IS NULL THEN ? ELSE blockedAt END
       WHERE id = ?`
    ).run(`${blockParty ? `${blockParty}：` : ''}${blockReason || '日报标记阻塞'}`, now, taskId);
    auditWork(
      'task',
      taskId,
      'blocked',
      Number(task.blocked) === 1 ? 1 : 0,
      1,
      operator,
      firstBlock ? '日报标记阻塞（开始计时）' : `日报标记阻塞（保留首次时间 ${task.blockedAt}）`
    );
  } else if (entryStatus === 'in_progress' || entryStatus === 'apply_complete') {
    if (Number(task.blocked) === 1) {
      db.prepare("UPDATE tasks SET blocked = 0, blocker = '', blockedAt = NULL WHERE id = ?").run(taskId);
      auditWork('task', taskId, 'blocked', 1, 0, operator, '日报解除阻塞（清空 blockedAt）');
    }
  }

  const after = recomputeTask(taskId);
  return {
    before,
    after: {
      selfProgress: number(after?.selfProgress),
      confirmedProgress: number(after?.confirmedProgress),
      acHours: number(after?.acHours),
      remainingHours: after?.remainingHours == null ? null : number(after.remainingHours)
    }
  };
}

export function createAcceptance({ taskId, reportId = null, itemId = null, applicant, evidence = [] }) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!task) {
    const error = new Error('任务不存在');
    error.status = 404;
    throw error;
  }
  const pending = db
    .prepare("SELECT * FROM taskAcceptances WHERE taskId = ? AND result = 'pending' ORDER BY id DESC")
    .get(taskId);
  if (pending) return pending;
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO taskAcceptances (taskId, reportId, itemId, applicant, result, reason, appliedAt, evidence)
       VALUES (?, ?, ?, ?, 'pending', '', ?, ?)`
    )
    .run(taskId, reportId, itemId, applicant, now, JSON.stringify(evidence || []));
  db.prepare("UPDATE tasks SET acceptanceStatus = 'pending', status = 'in_progress', updatedAt = ? WHERE id = ?").run(
    now,
    taskId
  );
  auditWork('task', taskId, 'acceptanceStatus', task.acceptanceStatus, 'pending', applicant, '申请完成');
  recomputeTask(taskId);
  return db.prepare('SELECT * FROM taskAcceptances WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function decideAcceptance(id, { result, reason = '', reviewer }) {
  const acceptance = db.prepare('SELECT * FROM taskAcceptances WHERE id = ?').get(id);
  if (!acceptance) {
    const error = new Error('验收记录不存在');
    error.status = 404;
    throw error;
  }
  if (acceptance.result !== 'pending') {
    const error = new Error('该验收已处理');
    error.status = 409;
    error.code = 'ACCEPTANCE_ALREADY_DECIDED';
    throw error;
  }
  if (!['approved', 'returned'].includes(result)) {
    const error = new Error('验收结果只能是通过或退回');
    error.status = 400;
    throw error;
  }
  if (result === 'returned' && !String(reason || '').trim()) {
    const error = new Error('退回必须填写原因');
    error.status = 400;
    throw error;
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE taskAcceptances SET result = ?, reason = ?, reviewer = ?, reviewedAt = ? WHERE id = ?`
  ).run(result, String(reason || '').trim(), reviewer, now, id);

  if (result === 'approved') {
    db.prepare(
      `UPDATE tasks SET acceptanceStatus = 'approved', remainingHours = 0, updatedAt = ? WHERE id = ?`
    ).run(now, acceptance.taskId);
    db.prepare('UPDATE taskAssignees SET remainingHours = 0 WHERE taskId = ?').run(acceptance.taskId);
    const task = db.prepare('SELECT totalCount FROM tasks WHERE id = ?').get(acceptance.taskId);
    if (number(task?.totalCount) > 0) {
      db.prepare('UPDATE tasks SET doneCount = totalCount WHERE id = ?').run(acceptance.taskId);
    }
    auditWork('task', acceptance.taskId, 'acceptanceStatus', 'pending', 'approved', reviewer, '验收通过');
  } else {
    db.prepare("UPDATE tasks SET acceptanceStatus = 'returned', status = 'in_progress', updatedAt = ? WHERE id = ?").run(
      now,
      acceptance.taskId
    );
    auditWork('task', acceptance.taskId, 'acceptanceStatus', 'pending', 'returned', reviewer, reason);
  }

  if (acceptance.itemId) {
    db.prepare('UPDATE dailyReportItems SET reviewResult = ? WHERE id = ?').run(result, acceptance.itemId);
  }
  recomputeTask(acceptance.taskId);
  return db.prepare('SELECT * FROM taskAcceptances WHERE id = ?').get(id);
}

/** 项目变更调整 estimateDays 后同步 BAC 与剩余工时，避免绕过基线。 */
export function syncBacFromEstimate(taskId, oldEstimateDays, operator) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!task) return null;
  const hoursPerDay = Number(getConfig('hoursPerDay')) || 8;
  const nextBac = Math.max(1, number(task.estimateDays, 1)) * hoursPerDay;
  const ac = number(task.acHours);
  const nextRemaining = Math.max(0, nextBac - ac);
  db.prepare('UPDATE tasks SET bacHours = ?, remainingHours = ? WHERE id = ?').run(
    nextBac,
    nextRemaining,
    taskId
  );
  const rows = assigneeRows(taskId);
  if (rows.length === 1) {
    db.prepare('UPDATE taskAssignees SET remainingHours = ? WHERE id = ?').run(nextRemaining, rows[0].id);
  }
  auditWork('task', taskId, 'bacHours', task.bacHours, nextBac, operator, `估算从 ${oldEstimateDays ?? '-'} 天调整为 ${task.estimateDays} 天`);
  return recomputeTask(taskId);
}

/** 写入某一天的任务与项目快照（幂等 UPSERT）。 */
export function snapshotDay(date = toDateStr()) {
  const tasks = db.prepare('SELECT * FROM tasks').all();
  const taskStatement = db.prepare(
    `INSERT INTO taskSnapshots
       (taskId, snapshotDate, bacHours, acHours, remainingHours, selfProgress, confirmedProgress, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(taskId, snapshotDate) DO UPDATE SET
       bacHours = excluded.bacHours,
       acHours = excluded.acHours,
       remainingHours = excluded.remainingHours,
       selfProgress = excluded.selfProgress,
       confirmedProgress = excluded.confirmedProgress,
       status = excluded.status`
  );
  for (const task of tasks) {
    const remaining = task.remainingHours == null ? null : number(task.remainingHours);
    taskStatement.run(
      task.id,
      date,
      number(task.bacHours),
      number(task.acHours),
      remaining,
      number(task.selfProgress),
      number(task.confirmedProgress),
      task.status
    );
  }

  const projects = db.prepare('SELECT * FROM projects').all();
  const projectStatement = db.prepare(
    `INSERT INTO projectSnapshots
       (projectId, snapshotDate, bacTotal, selfProgress, confirmedProgress, acHours, remainingHours, pvHours, evHours, healthKey, healthLabel)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(projectId, snapshotDate) DO UPDATE SET
       bacTotal = excluded.bacTotal,
       selfProgress = excluded.selfProgress,
       confirmedProgress = excluded.confirmedProgress,
       acHours = excluded.acHours,
       remainingHours = excluded.remainingHours,
       pvHours = excluded.pvHours,
       evHours = excluded.evHours,
       healthKey = excluded.healthKey,
       healthLabel = excluded.healthLabel`
  );
  for (const project of projects) {
    const projectTasks = tasks.filter((task) => task.projectId === project.id);
    const rollup = rollupProject(projectTasks);
    const health = computeProjectHealth(project.id, { date, record: true });
    const earned = pvEvFor(project.id, date);
    projectStatement.run(
      project.id,
      date,
      rollup.bac,
      rollup.selfProgress,
      rollup.confirmedProgress,
      rollup.ac,
      rollup.remaining,
      earned.pv,
      earned.ev,
      health.key,
      health.label
    );
  }
  return { date, tasks: tasks.length, projects: projects.length };
}

let snapshotTimer = null;

/** 启动时补当天快照，之后每小时检查一次；同日 UPSERT，不会产生重复行。 */
export function startSnapshotScheduler() {
  if (snapshotTimer) return;
  const run = () => {
    try {
      snapshotDay();
    } catch (error) {
      console.error('[snapshot] 写入快照失败：', error.message);
    }
  };
  run();
  snapshotTimer = setInterval(run, 60 * 60 * 1000);
}
