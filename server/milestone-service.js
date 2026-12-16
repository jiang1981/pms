import { db } from './db.js';
import { toDateStr, addDays, daysBetween } from './date.js';
import { getConfig } from './work-progress.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { httpError } from './validate.js';
import { inTransaction } from './transaction.js';

/**
 * P2b 里程碑（契约 §4）：
 * - 一级任务默认派生，名称/计划日期跟随任务；
 * - 进度只读，按关联叶子 BAC 加权，不进入项目进度；
 * - 达成 = 关联叶子全部确认 100% + 负责人点检 achieved。
 */

const MILESTONE_STATUSES = ['planned', 'in_progress', 'achieved', 'missed', 'cancelled'];
const CHECKPOINT_RESULTS = ['on_track', 'at_risk', 'achieved', 'missed'];
const CONFIDENCE = ['high', 'medium', 'low'];

function nowIso() {
  return new Date().toISOString();
}

function hoursOf(task, hoursPerDay) {
  const bac = Number(task.bacHours);
  if (Number.isFinite(bac) && bac > 0) return bac;
  const days = Number(task.estimateDays);
  return (Number.isFinite(days) && days > 0 ? days : 1) * hoursPerDay;
}

function confirmedOf(task) {
  const value = Number(task.confirmedProgress);
  if (Number.isFinite(value)) return Math.min(100, Math.max(0, value));
  return Math.min(100, Math.max(0, Number(task.progress) || 0));
}

function tasksOfProject(projectId) {
  return db.prepare('SELECT * FROM tasks WHERE projectId = ? ORDER BY sortOrder, id').all(Number(projectId));
}

function childrenMap(tasks) {
  const map = new Map();
  for (const task of tasks) {
    if (task.parentId) {
      const list = map.get(task.parentId) ?? [];
      list.push(task);
      map.set(task.parentId, list);
    }
  }
  return map;
}

function isLeaf(task, children) {
  return !(children.get(task.id)?.length);
}

function rootIdOf(task, byId) {
  let current = task;
  let guard = 0;
  while (current?.parentId && guard < 20) {
    current = byId.get(current.parentId);
    guard += 1;
  }
  return current?.id ?? task.id;
}

function leavesOf(milestone, tasks, children, byId) {
  return tasks.filter((task) => {
    if (!isLeaf(task, children)) return false;
    const pinned = task.milestoneId == null ? null : Number(task.milestoneId);
    if (pinned !== null) return pinned === Number(milestone.id);
    if (milestone.source !== 'derived' || !milestone.derivedTaskId) return false;
    return rootIdOf(task, byId) === Number(milestone.derivedTaskId);
  });
}

function viewOf(row, tasks, children, byId, hoursPerDay, today = toDateStr()) {
  const leaves = leavesOf(row, tasks, children, byId);
  const totalHours = leaves.reduce((sum, task) => sum + hoursOf(task, hoursPerDay), 0);
  const doneHours = leaves.reduce((sum, task) => sum + (hoursOf(task, hoursPerDay) * confirmedOf(task)) / 100, 0);
  const progress = totalHours > 0 ? Math.round((doneHours / totalHours) * 100) : 0;
  const acceptedCount = leaves.filter((task) => confirmedOf(task) >= 100).length;
  const stored = MILESTONE_STATUSES.includes(row.status) ? row.status : 'planned';
  let status = stored;
  if (!['achieved', 'cancelled'].includes(stored)) {
    if (row.dueDate && row.dueDate < today) status = 'missed';
    else if (progress > 0 || (row.dueDate && row.dueDate <= today)) status = 'in_progress';
    else status = 'planned';
  }
  const lastCheckpoint = db
    .prepare(
      `SELECT checkDate, result, confidence, actor, note FROM milestoneCheckpoints
       WHERE milestoneId = ? ORDER BY checkDate DESC, id DESC LIMIT 1`
    )
    .get(row.id);
  const baseDate = lastCheckpoint?.checkDate || today;
  const checkinDue = toDateStr(addDays(baseDate, 14));
  const nextAction =
    status === 'achieved'
      ? '已达成，可归档'
      : status === 'cancelled'
        ? '已关闭'
        : lastCheckpoint
          ? `${checkinDue.slice(5)} 前点检`
          : `${checkinDue.slice(5)} 前完成首次点检`;
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    description: row.description || '',
    status,
    source: row.source,
    derivedTaskId: row.derivedTaskId ?? null,
    dueDate: row.dueDate || null,
    baselineDate: row.baselineDate || null,
    actualDate: row.actualDate || null,
    owner: row.owner || '',
    weight: Number(row.weight) || 0,
    confidence: row.confidence || 'medium',
    sortOrder: Number(row.sortOrder) || 0,
    progress,
    leafCount: leaves.length,
    acceptedCount,
    leafTasks: leaves.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      assignee: task.assignee || '',
      confirmedProgress: confirmedOf(task),
      dueDate: task.dueDate || null
    })),
    lastCheckpoint: lastCheckpoint || null,
    checkinDue,
    nextAction,
    note: row.note || '',
    achievedAt: row.achievedAt || null,
    achievedBy: row.achievedBy || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function summaryOf(items, today = toDateStr()) {
  const active = items.filter((item) => !['cancelled'].includes(item.status));
  const next = active
    .filter((item) => item.status !== 'achieved' && item.dueDate)
    .sort((left, right) => left.dueDate.localeCompare(right.dueDate))[0];
  return {
    total: active.length,
    achieved: active.filter((item) => item.status === 'achieved').length,
    missed: active.filter((item) => item.status === 'missed').length,
    dueSoon: active.filter(
      (item) =>
        item.status !== 'achieved' &&
        item.dueDate &&
        item.dueDate >= today &&
        daysBetween(today, item.dueDate) <= 7
    ).length,
    nextDueDate: next?.dueDate ?? null,
    nextName: next?.name ?? null
  };
}

export function listMilestones(projectId) {
  const tasks = tasksOfProject(projectId);
  const children = childrenMap(tasks);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const hoursPerDay = Number(getConfig('hoursPerDay')) || 8;
  const today = toDateStr();
  const items = db
    .prepare('SELECT * FROM projectMilestones WHERE projectId = ? ORDER BY sortOrder, dueDate IS NULL, dueDate, id')
    .all(Number(projectId))
    .map((row) => viewOf(row, tasks, children, byId, hoursPerDay, today));
  return { items, summary: summaryOf(items, today) };
}

export function milestoneStats(projectId) {
  const raw = db
    .prepare('SELECT * FROM projectMilestones WHERE projectId = ?')
    .all(Number(projectId));
  if (!raw.length) return summaryOf([], toDateStr());
  return summaryOf(listMilestones(projectId).items, toDateStr());
}

/** P2e：批量里程碑读数，口径与 milestoneStats 一致（派生状态按叶子进度与计划日期计算） */
export function milestoneStatsBatch(tasksByProject, rowsByProject, today = toDateStr()) {
  const result = new Map();
  const projectIds = new Set([...tasksByProject.keys(), ...rowsByProject.keys()].map(Number));
  const hoursPerDay = Number(getConfig('hoursPerDay')) || 8;
  for (const projectId of projectIds) {
    const tasks = tasksByProject.get(Number(projectId)) || [];
    const rows = rowsByProject.get(Number(projectId)) || [];
    if (!rows.length) {
      result.set(projectId, summaryOf([], today));
      continue;
    }
    const children = childrenMap(tasks);
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const items = rows.map((row) => {
      const leaves = leavesOf(row, tasks, children, byId);
      const totalHours = leaves.reduce((sum, task) => sum + hoursOf(task, hoursPerDay), 0);
      const doneHours = leaves.reduce(
        (sum, task) => sum + (hoursOf(task, hoursPerDay) * confirmedOf(task)) / 100,
        0
      );
      const progress = totalHours > 0 ? Math.round((doneHours / totalHours) * 100) : 0;
      const stored = MILESTONE_STATUSES.includes(row.status) ? row.status : 'planned';
      let status = stored;
      if (!['achieved', 'cancelled'].includes(stored)) {
        if (row.dueDate && row.dueDate < today) status = 'missed';
        else if (progress > 0 || (row.dueDate && row.dueDate <= today)) status = 'in_progress';
        else status = 'planned';
      }
      return { status, dueDate: row.dueDate || null, name: row.name };
    });
    result.set(projectId, summaryOf(items, today));
  }
  return result;
}

function milestoneOfProject(projectId, milestoneId) {
  const row = db
    .prepare('SELECT * FROM projectMilestones WHERE id = ? AND projectId = ?')
    .get(Number(milestoneId), Number(projectId));
  if (!row) throw httpError(404, '里程碑不存在', { code: 'MILESTONE_NOT_FOUND' });
  return row;
}

function milestoneView(projectId, milestoneId) {
  const tasks = tasksOfProject(projectId);
  const children = childrenMap(tasks);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const hoursPerDay = Number(getConfig('hoursPerDay')) || 8;
  const row = milestoneOfProject(projectId, milestoneId);
  return viewOf(row, tasks, children, byId, hoursPerDay);
}

function auditMilestone(ctx, action, projectId, milestoneId, before, after) {
  auditWrite({
    actor: ctx.actor || 'system',
    actorId: ctx.actorId ?? null,
    actorType: 'user',
    action,
    entityType: 'milestone',
    entityId: milestoneId,
    target: `project:${projectId}`,
    detail: action === 'milestone_checkpoint' ? '里程碑点检' : '里程碑维护',
    before,
    after,
    requestId: ctx.requestId || '',
    ip: ctx.ip || ''
  });
}

function emitMilestone(ctx, projectId, type, payload) {
  emitActivity({
    scopeType: 'project',
    scopeId: String(projectId),
    projectId,
    type,
    actor: ctx.actor || 'system',
    actorType: ctx.actor === 'system' ? 'system' : 'user',
    payload
  });
}

function assertDateRange(project, dueDate) {
  if (!dueDate) return;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    throw httpError(400, '里程碑日期格式不正确', { code: 'MILESTONE_DATE_OUT_OF_RANGE' });
  }
  if (project.startDate && dueDate < project.startDate) {
    throw httpError(400, '里程碑日期不能早于项目开始日期', { code: 'MILESTONE_DATE_OUT_OF_RANGE' });
  }
  if (project.endDate && dueDate > project.endDate) {
    throw httpError(400, '里程碑日期不能晚于项目结束日期', { code: 'MILESTONE_DATE_OUT_OF_RANGE' });
  }
}

function ensureUniqueName(projectId, name, excludeId = null) {
  const row = db
    .prepare('SELECT id FROM projectMilestones WHERE projectId = ? AND name = ? AND id <> ?')
    .get(Number(projectId), name, Number(excludeId ?? 0));
  if (row) throw httpError(409, '同一项目下里程碑名称不能重复', { code: 'MILESTONE_NAME_DUPLICATE' });
}

/** 从一级任务派生（幂等）：已达成/已关闭不重建，名称与计划日期跟随任务 */
export function deriveMilestones(projectId, ctx = {}) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  const tasks = tasksOfProject(projectId);
  const roots = tasks.filter((task) => !task.parentId);
  const hoursPerDay = Number(getConfig('hoursPerDay')) || 8;
  const now = nowIso();
  let created = 0;
  let updated = 0;
  const skipped = [];
  const insert = db.prepare(
    `INSERT INTO projectMilestones
      (projectId, name, description, dueDate, baselineDate, status, source, derivedTaskId, owner, weight,
       confidence, sortOrder, createdAt, updatedAt)
     VALUES (?, ?, '', ?, ?, 'planned', 'derived', ?, ?, ?, 'medium', ?, ?, ?)`
  );
  const update = db.prepare(
    `UPDATE projectMilestones
       SET name = ?, dueDate = ?, baselineDate = COALESCE(baselineDate, ?), owner = CASE WHEN owner = '' THEN ? ELSE owner END,
           weight = ?, updatedAt = ?
     WHERE id = ?`
  );
  for (const [index, root] of roots.entries()) {
    const existing = db
      .prepare('SELECT * FROM projectMilestones WHERE projectId = ? AND derivedTaskId = ?')
      .get(Number(projectId), root.id);
    const owner = String(root.assignee || '').trim();
    if (!existing) {
      const info = insert.run(
        Number(projectId),
        root.title,
        root.dueDate || null,
        root.dueDate || null,
        root.id,
        owner,
        hoursOf(root, hoursPerDay),
        index,
        now,
        now
      );
      created += 1;
      emitMilestone(ctx, Number(projectId), 'milestone.created', {
        milestoneId: Number(info.lastInsertRowid),
        name: root.title,
        dueDate: root.dueDate || null,
        source: 'derived'
      });
      continue;
    }
    if (['achieved', 'cancelled'].includes(existing.status)) {
      skipped.push(existing.id);
      continue;
    }
    if (existing.name !== root.title || existing.dueDate !== (root.dueDate || null)) {
      update.run(root.title, root.dueDate || null, root.dueDate || null, owner, hoursOf(root, hoursPerDay), now, existing.id);
      updated += 1;
      emitMilestone(ctx, Number(projectId), 'milestone.updated', {
        milestoneId: existing.id,
        name: root.title,
        dueDate: root.dueDate || null,
        source: 'derived',
        syncedFromTask: root.id
      });
    }
  }
  // 变更审批删除/合并一级任务后，清理不再对应任何任务的派生里程碑
  const rootIds = new Set(roots.map((root) => Number(root.id)));
  let cancelled = 0;
  for (const row of db
    .prepare(
      `SELECT id, derivedTaskId, name FROM projectMilestones
       WHERE projectId = ? AND source = 'derived' AND derivedTaskId IS NOT NULL
         AND status NOT IN ('achieved', 'cancelled')`
    )
    .all(Number(projectId))) {
    if (rootIds.has(Number(row.derivedTaskId))) continue;
    db.prepare("UPDATE projectMilestones SET status = 'cancelled', updatedAt = ? WHERE id = ?").run(now, row.id);
    cancelled += 1;
    emitMilestone(ctx, Number(projectId), 'milestone.cancelled', {
      milestoneId: row.id,
      name: row.name,
      source: 'derived',
      reason: 'task_removed'
    });
  }
  if (created || updated || cancelled) {
    auditMilestone(ctx, 'milestone_derive', Number(projectId), '', null, { created, updated, cancelled });
  }
  return { created, updated, cancelled, skipped, ...listMilestones(projectId) };
}

export function createMilestone(projectId, body = {}, ctx = {}) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  const name = String(body.name || '').trim();
  if (name.length < 2 || name.length > 60) throw httpError(400, '里程碑名称需 2–60 字', { code: 'VALIDATION_ERROR' });
  ensureUniqueName(projectId, name);
  const dueDate = body.dueDate ? String(body.dueDate) : null;
  assertDateRange(project, dueDate);
  const confidence = CONFIDENCE.includes(body.confidence) ? body.confidence : 'medium';
  const now = nowIso();
  const weight = Number(body.weight);
  const sortOrder = db
    .prepare('SELECT COALESCE(MAX(sortOrder), 0) + 1 AS next FROM projectMilestones WHERE projectId = ?')
    .get(Number(projectId)).next;
  const info = db
    .prepare(
      `INSERT INTO projectMilestones
        (projectId, name, description, dueDate, baselineDate, status, source, derivedTaskId, owner, weight,
         confidence, sortOrder, note, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, 'planned', 'manual', NULL, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Number(projectId),
      name,
      String(body.description || '').slice(0, 500),
      dueDate,
      dueDate,
      String(body.owner || ctx.actor || '').trim(),
      Number.isFinite(weight) && weight >= 0 ? weight : 0,
      confidence,
      sortOrder,
      String(body.note || '').slice(0, 500),
      now,
      now
    );
  const milestoneId = Number(info.lastInsertRowid);
  auditMilestone(ctx, 'milestone_create', Number(projectId), milestoneId, null, { name, dueDate });
  emitMilestone(ctx, Number(projectId), 'milestone.created', { milestoneId, name, dueDate, source: 'manual' });
  return milestoneView(projectId, milestoneId);
}

export function updateMilestone(projectId, milestoneId, body = {}, ctx = {}) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  const row = milestoneOfProject(projectId, milestoneId);
  if (['achieved', 'cancelled'].includes(row.status)) {
    throw httpError(409, '里程碑已达成或已关闭，不能再修改', { code: 'MILESTONE_ACHIEVED_LOCKED' });
  }
  const nextName = body.name !== undefined ? String(body.name).trim() : row.name;
  const nextDue = body.dueDate !== undefined ? (body.dueDate ? String(body.dueDate) : null) : row.dueDate;
  if (row.source === 'derived' && (nextName !== row.name || nextDue !== row.dueDate)) {
    throw httpError(409, '派生里程碑的名称与日期跟随一级任务，不能直接修改', {
      code: 'MILESTONE_DERIVED_READONLY'
    });
  }
  if (nextName.length < 2 || nextName.length > 60) throw httpError(400, '里程碑名称需 2–60 字', { code: 'VALIDATION_ERROR' });
  ensureUniqueName(projectId, nextName, row.id);
  assertDateRange(project, nextDue);
  const confidence = CONFIDENCE.includes(body.confidence) ? body.confidence : row.confidence;
  const weight = body.weight !== undefined ? Number(body.weight) : Number(row.weight);
  const now = nowIso();
  db.prepare(
    `UPDATE projectMilestones
       SET name = ?, description = ?, dueDate = ?, owner = ?, weight = ?, confidence = ?, note = ?, updatedAt = ?
     WHERE id = ?`
  ).run(
    nextName,
    body.description !== undefined ? String(body.description).slice(0, 500) : row.description,
    nextDue,
    body.owner !== undefined ? String(body.owner).trim() : row.owner,
    Number.isFinite(weight) && weight >= 0 ? weight : Number(row.weight),
    confidence,
    body.note !== undefined ? String(body.note).slice(0, 500) : row.note,
    now,
    row.id
  );
  auditMilestone(ctx, 'milestone_update', Number(projectId), row.id, { name: row.name, dueDate: row.dueDate, owner: row.owner }, {
    name: nextName,
    dueDate: nextDue,
    owner: body.owner !== undefined ? String(body.owner).trim() : row.owner
  });
  emitMilestone(ctx, Number(projectId), 'milestone.updated', {
    milestoneId: row.id,
    name: nextName,
    dueDate: nextDue,
    source: row.source
  });
  return milestoneView(projectId, row.id);
}

export function deleteMilestone(projectId, milestoneId, ctx = {}) {
  const row = milestoneOfProject(projectId, milestoneId);
  const checkpoints = db
    .prepare('SELECT COUNT(*) AS count FROM milestoneCheckpoints WHERE milestoneId = ?')
    .get(row.id).count;
  const now = nowIso();
  if (checkpoints > 0 || row.status === 'achieved') {
    db.prepare("UPDATE projectMilestones SET status = 'cancelled', updatedAt = ? WHERE id = ?").run(now, row.id);
    db.prepare('UPDATE tasks SET milestoneId = NULL WHERE milestoneId = ?').run(row.id);
    auditMilestone(ctx, 'milestone_cancel', Number(projectId), row.id, { status: row.status }, { status: 'cancelled' });
    emitMilestone(ctx, Number(projectId), 'milestone.cancelled', {
      milestoneId: row.id,
      name: row.name,
      dueDate: row.dueDate,
      source: row.source,
      reason: 'has_checkpoints_or_achieved'
    });
    return { deleted: false, milestone: milestoneView(projectId, row.id) };
  }
  db.prepare('DELETE FROM projectMilestones WHERE id = ?').run(row.id);
  db.prepare('UPDATE tasks SET milestoneId = NULL WHERE milestoneId = ?').run(row.id);
  auditMilestone(ctx, 'milestone_delete', Number(projectId), row.id, { name: row.name, dueDate: row.dueDate }, null);
  emitMilestone(ctx, Number(projectId), 'milestone.cancelled', {
    milestoneId: row.id,
    name: row.name,
    dueDate: row.dueDate,
    source: row.source,
    deleted: true
  });
  return { deleted: true, milestone: null };
}

export function listCheckpoints(projectId, milestoneId, { page = 1, size = 20 } = {}) {
  milestoneOfProject(projectId, milestoneId);
  const limit = Math.min(Math.max(Number(size) || 20, 1), 100);
  const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
  const total = db
    .prepare('SELECT COUNT(*) AS count FROM milestoneCheckpoints WHERE milestoneId = ?')
    .get(Number(milestoneId)).count;
  const items = db
    .prepare(
      `SELECT * FROM milestoneCheckpoints WHERE milestoneId = ?
       ORDER BY checkDate DESC, id DESC LIMIT ? OFFSET ?`
    )
    .all(Number(milestoneId), limit, offset);
  return { items, total, page: Math.max(Number(page) || 1, 1), size: limit };
}

export function appendCheckpoint(projectId, milestoneId, body = {}, ctx = {}) {
  return inTransaction(() => appendCheckpointLocked(projectId, milestoneId, body, ctx));
}

function appendCheckpointLocked(projectId, milestoneId, body = {}, ctx = {}) {
  const row = milestoneOfProject(projectId, milestoneId);
  if (row.status === 'achieved') {
    throw httpError(409, '里程碑已达成，点检已冻结', { code: 'MILESTONE_ACHIEVED_LOCKED' });
  }
  const result = CHECKPOINT_RESULTS.includes(body.result) ? body.result : 'on_track';
  const confidence = CONFIDENCE.includes(body.confidence) ? body.confidence : row.confidence || 'medium';
  const checkDate = toDateStr();

  const tasks = tasksOfProject(projectId);
  const children = childrenMap(tasks);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const hoursPerDay = Number(getConfig('hoursPerDay')) || 8;
  const leaves = leavesOf(row, tasks, children, byId);
  const progress = viewOf(row, tasks, children, byId, hoursPerDay).progress;
  if (result === 'achieved') {
    if (!leaves.length) {
      throw httpError(409, '里程碑还没有关联叶子任务，不能标记达成', {
        code: 'MILESTONE_NOT_READY',
        details: { leafCount: 0 }
      });
    }
    const pending = leaves.filter((task) => confirmedOf(task) < 100);
    if (pending.length) {
      throw httpError(409, `还有 ${pending.length} 个关联叶子任务未验收，不能标记达成`, {
        code: 'MILESTONE_NOT_READY',
        details: { pending: pending.map((task) => ({ id: task.id, title: task.title })) }
      });
    }
  }
  const duplicate = db
    .prepare('SELECT id FROM milestoneCheckpoints WHERE milestoneId = ? AND checkDate = ? AND actor = ?')
    .get(row.id, checkDate, ctx.actor || 'system');
  if (duplicate) throw httpError(409, '今天已经点检过该里程碑', { code: 'CHECKPOINT_DUPLICATE' });
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO milestoneCheckpoints
        (milestoneId, projectId, checkDate, result, confidence, progressSnapshot, note, actions, actor, actorId, source, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.id,
      Number(projectId),
      checkDate,
      result,
      confidence,
      progress,
      String(body.note || '').slice(0, 500),
      String(body.actions || '').slice(0, 800),
      ctx.actor || 'system',
      ctx.actorId ?? null,
      ['project_owner', 'department_manager', 'system'].includes(body.source) ? body.source : 'project_owner',
      now
    );
  if (result === 'achieved') {
    db.prepare(
      `UPDATE projectMilestones
         SET status = 'achieved', actualDate = ?, achievedAt = ?, achievedBy = ?, confidence = ?, updatedAt = ?
       WHERE id = ?`
    ).run(checkDate, now, ctx.actor || 'system', confidence, now, row.id);
  } else if (result === 'missed') {
    db.prepare("UPDATE projectMilestones SET status = 'missed', confidence = ?, updatedAt = ? WHERE id = ?").run(
      confidence,
      now,
      row.id
    );
  } else {
    // 点检结果同步里程碑「信心」字段（at_risk 等），否则详情读数不更新
    db.prepare('UPDATE projectMilestones SET confidence = ?, updatedAt = ? WHERE id = ?').run(
      confidence,
      now,
      row.id
    );
  }
  const checkpoint = db.prepare('SELECT * FROM milestoneCheckpoints WHERE id = ?').get(Number(info.lastInsertRowid));
  auditMilestone(ctx, 'milestone_checkpoint', Number(projectId), row.id, null, {
    checkpointId: checkpoint.id,
    result,
    confidence,
    progressSnapshot: progress
  });
  emitMilestone(ctx, Number(projectId), 'milestone.checkpoint', {
    milestoneId: row.id,
    result,
    confidence,
    progressSnapshot: progress
  });
  if (result === 'achieved') {
    const delayDays = row.dueDate ? Math.max(0, daysBetween(row.dueDate, checkDate)) : 0;
    emitMilestone(ctx, Number(projectId), 'milestone.achieved', {
      milestoneId: row.id,
      actualDate: checkDate,
      delayDays
    });
  }
  if (result === 'missed') {
    emitMilestone(ctx, Number(projectId), 'milestone.missed', {
      milestoneId: row.id,
      actualDate: null,
      delayDays: row.dueDate ? Math.max(0, daysBetween(row.dueDate, checkDate)) : 0
    });
  }
  return { checkpoint, milestone: milestoneView(projectId, row.id) };
}
