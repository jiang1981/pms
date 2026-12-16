import { db } from './db.js';
import { currentStatusUpdateWindow, statusUpdateWindowOptions } from './status-window.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { httpError } from './validate.js';
import { inTransaction } from './transaction.js';

/**
 * P2b 项目周状态（契约 §5.1）：
 * - 负责人每周写一句叙事状态，同一周覆盖并递增 revision；
 * - 只做叙事，不覆盖健康分；
 * - 截止：周五 18:00 期望、下周一 09:00 逾期（status-window.js）。
 */

const STATES = ['on_track', 'at_risk', 'off_track'];

function latestRow(projectId) {
  return db
    .prepare('SELECT * FROM projectStatusUpdates WHERE projectId = ? ORDER BY periodStart DESC, revision DESC LIMIT 1')
    .get(Number(projectId));
}

function viewOf(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.projectId,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    state: row.state,
    summary: row.summary,
    risks: row.risks || '',
    nextSteps: row.nextSteps || '',
    healthSource: row.healthSource || 'manual',
    narrativeState: row.narrativeState || row.state,
    actor: row.actor,
    revision: Number(row.revision) || 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/** 详情/列表摘要用：最新一条 + 当前周期是否已更新、是否逾期 */
export function statusUpdateSummary(projectId, now = new Date()) {
  const window = currentStatusUpdateWindow(now);
  const options = statusUpdateWindowOptions(now).options;
  const row = latestRow(projectId);
  const current = row && row.periodStart === window.periodStart ? row : null;
  const latest = viewOf(row);
  return {
    latestState: current?.state ?? null,
    latestSummary: current?.summary ?? '',
    updatedAt: current?.updatedAt ?? null,
    due: !current && window.due,
    overdue: !current && window.overdue,
    periodStart: window.periodStart,
    periodEnd: window.periodEnd,
    expectedAt: window.expectedAt,
    options,
    latest: latest
      ? {
          state: latest.state,
          summary: latest.summary,
          periodStart: latest.periodStart,
          updatedAt: latest.updatedAt
        }
      : null
  };
}

/**
 * P2e：批量周状态摘要；查询方式与 statusUpdateSummary 一致，一次取最新 revision。
 * prefetched 由调用方批量预取（Map<projectId, row>），用于把多条聚合压进同一次请求。
 */
export function statusUpdateSummaryBatch(projectIds, now = new Date(), prefetched = null) {
  const list = Array.from(
    new Set((projectIds || []).map((value) => Number(value)).filter((value) => Number.isInteger(value) && value > 0))
  );
  const window = currentStatusUpdateWindow(now);
  const options = statusUpdateWindowOptions(now).options;
  const rowsByProject = new Map();
  if (prefetched) {
    for (const [key, row] of prefetched) {
      if (row) rowsByProject.set(Number(key), row);
    }
  } else if (list.length) {
    const rows = db
      .prepare(
        `SELECT * FROM projectStatusUpdates
         WHERE projectId IN (${list.map(() => '?').join(',')})
         ORDER BY projectId, periodStart DESC, revision DESC`
      )
      .all(...list);
    for (const row of rows) {
      if (!rowsByProject.has(Number(row.projectId))) rowsByProject.set(Number(row.projectId), row);
    }
  }
  const result = new Map();
  for (const projectId of list) {
    const row = rowsByProject.get(projectId) || null;
    const current = row && row.periodStart === window.periodStart ? row : null;
    const latest = viewOf(row);
    result.set(projectId, {
      latestState: current?.state ?? null,
      latestSummary: current?.summary ?? '',
      updatedAt: current?.updatedAt ?? null,
      due: !current && window.due,
      overdue: !current && window.overdue,
      periodStart: window.periodStart,
      periodEnd: window.periodEnd,
      expectedAt: window.expectedAt,
      options,
      latest: latest
        ? {
            state: latest.state,
            summary: latest.summary,
            periodStart: latest.periodStart,
            updatedAt: latest.updatedAt
          }
        : null
    });
  }
  return result;
}

export function getStatusUpdates(projectId, { scope = 'latest', page = 1, size = 10 } = {}) {  const window = currentStatusUpdateWindow();
  if (scope === 'history') {
    const limit = Math.min(Math.max(Number(size) || 10, 1), 50);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;
    const total = db
      .prepare('SELECT COUNT(*) AS count FROM projectStatusUpdates WHERE projectId = ?')
      .get(Number(projectId)).count;
    const items = db
      .prepare(
        'SELECT * FROM projectStatusUpdates WHERE projectId = ? ORDER BY periodStart DESC, revision DESC LIMIT ? OFFSET ?'
      )
      .all(Number(projectId), limit, offset)
      .map(viewOf);
    return { items, total, page: Math.max(Number(page) || 1, 1), size: limit, window };
  }
  return { item: viewOf(latestRow(projectId)), window, summary: statusUpdateSummary(projectId) };
}

export function upsertStatusUpdate(projectId, body = {}, ctx = {}) {
  return inTransaction(() => upsertStatusUpdateLocked(projectId, body, ctx));
}

function upsertStatusUpdateLocked(projectId, body = {}, ctx = {}) {
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(projectId));
  if (!project) throw httpError(404, '项目不存在', { code: 'PROJECT_NOT_FOUND' });
  const window = currentStatusUpdateWindow();
  const options = statusUpdateWindowOptions().options;
  const requested = body.periodStart ? String(body.periodStart) : window.periodStart;
  const chosen = options.find((option) => option.periodStart === requested);
  if (!chosen) {
    throw httpError(409, '只能更新当前或待补交周期的项目周状态', {
      code: 'STATUS_UPDATE_PERIOD_CLOSED',
      details: { periodStart: window.periodStart, options: options.map((option) => ({ key: option.key, periodStart: option.periodStart })) }
    });
  }
  const periodStart = chosen.periodStart;
  const state = STATES.includes(body.state) ? body.state : '';
  if (!state) throw httpError(400, '请选择项目周状态', { code: 'STATUS_UPDATE_REQUIRED' });
  const summary = String(body.summary || '').trim();
  if (summary.length < 10) {
    throw httpError(400, '一句话状态至少 10 字', { code: 'STATUS_UPDATE_REQUIRED' });
  }
  if (summary.length > 200) {
    throw httpError(400, '一句话状态最多 200 字', { code: 'STATUS_UPDATE_TOO_LONG' });
  }
  const risks = String(body.risks || '').slice(0, 500);
  const nextSteps = String(body.nextSteps || '').slice(0, 500);
  const now = new Date().toISOString();
  const existing = db
    .prepare('SELECT * FROM projectStatusUpdates WHERE projectId = ? AND periodStart = ?')
    .get(Number(projectId), periodStart);
  let row;
  if (existing) {
    db.prepare(
      `UPDATE projectStatusUpdates
         SET periodEnd = ?, state = ?, summary = ?, risks = ?, nextSteps = ?, healthSource = ?,
             narrativeState = ?, actor = ?, actorId = ?, revision = revision + 1, updatedAt = ?
       WHERE id = ?`
    ).run(
      chosen.periodEnd,
      state,
      summary,
      risks,
      nextSteps,
      'manual',
      state,
      ctx.actor || 'system',
      ctx.actorId ?? null,
      now,
      existing.id
    );
    row = db.prepare('SELECT * FROM projectStatusUpdates WHERE id = ?').get(existing.id);
  } else {
    const info = db
      .prepare(
        `INSERT INTO projectStatusUpdates
          (projectId, periodStart, periodEnd, state, summary, risks, nextSteps, healthSource, narrativeState,
           actor, actorId, revision, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, 1, ?, ?)`
      )
      .run(
        Number(projectId),
        periodStart,
        chosen.periodEnd,
        state,
        summary,
        risks,
        nextSteps,
        state,
        ctx.actor || 'system',
        ctx.actorId ?? null,
        now,
        now
      );
    row = db.prepare('SELECT * FROM projectStatusUpdates WHERE id = ?').get(Number(info.lastInsertRowid));
  }
  db.prepare('UPDATE projects SET lastStatusUpdateAt = ? WHERE id = ?').run(now, Number(projectId));
  auditWrite({
    actor: ctx.actor || 'system',
    actorId: ctx.actorId ?? null,
    actorType: 'user',
    action: 'project_status_update',
    entityType: 'project',
    entityId: Number(projectId),
    target: project.code,
    detail: `更新项目周状态：${state} · ${summary.slice(0, 80)}`,
    before: existing ? { state: existing.state, summary: existing.summary, revision: existing.revision } : null,
    after: { state, summary, revision: row.revision },
    requestId: ctx.requestId || '',
    ip: ctx.ip || ''
  });
  emitActivity({
    scopeType: 'project',
    scopeId: String(projectId),
    projectId: Number(projectId),
    type: 'project.status_update',
    actor: ctx.actor || 'system',
    actorType: ctx.actor === 'system' ? 'system' : 'user',
    payload: {
      periodStart,
      state,
      summary,
      before: existing ? { state: existing.state, summary: existing.summary } : null,
      after: { state, summary },
      revision: Number(row.revision)
    }
  });
  return { item: viewOf(row), window, summary: statusUpdateSummary(projectId) };
}
