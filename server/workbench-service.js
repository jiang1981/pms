import { db, configValue } from './db.js';
import { safeJson } from './domain.js';
import { addDays, toDateStr } from './date.js';
import { can, normalizeDataScope, DEFAULT_DATA_SCOPE } from './rbac.js';
import { departmentSubtree } from './data-scope.js';
import { auditWrite, contextOf, emitActivity } from './audit-write.js';
import { httpError } from './validate.js';
import { assertProjectWritable } from './project-change.js';
import { createAcceptance } from './work-progress.js';
import { confirmWeeklyReport } from './weekly-report.js';
import { handleAlert } from './alerts.js';
import { transitionIssue } from './issue-service.js';
import { p4Flag } from './p4-flags.js';
import {
  DEFAULT_SCORING,
  QUADRANT_DEFS,
  QUADRANT_KEYS,
  applyScoring,
  compareWorkItems
} from './workbench-scoring.js';
import { SOURCE_DEFS, adapterContext, loadSourceItems } from './workbench-adapters.js';

/**
 * P4a 工作台聚合服务（契约 §3–§6）：
 * - buildWorkItems() 是唯一计数源：/api/workbench、/api/work-items、/counts 共用；
 * - 待办实时派生，只读写 workItemStates 存个人状态；
 * - 完成动作按来源分流：任务提交验收、周报本人确认、预警标记处理，其余只跳转。
 */

const SOURCE_LABELS = Object.fromEntries(SOURCE_DEFS.map((def) => [def.key, def.label]));
const SOURCE_KEYS = SOURCE_DEFS.map((def) => def.key);
const DONE_SOURCES = new Set(['task', 'weekly', 'alert']);
const PRESETS = new Set(['1h', 'today', 'tomorrow', 'next_week', 'custom']);
const CLEAR_KEYS = new Set(['done', 'snooze', 'quadrant', 'rank', 'all']);

function configNumber(key, fallback) {
  const value = Number(configValue(key, fallback));
  return Number.isFinite(value) ? value : fallback;
}

function scoringConfig() {
  return {
    thresholds: {
      importantThreshold: configNumber('workbenchImportantThreshold', 60),
      urgentThreshold: configNumber('workbenchUrgentThreshold', 60)
    },
    weights: {
      importanceWeight: configNumber('workbenchImportanceWeight', DEFAULT_SCORING.importanceWeight),
      urgencyWeight: configNumber('workbenchUrgencyWeight', DEFAULT_SCORING.urgencyWeight)
    }
  };
}

function nowIso(now = new Date()) {
  return now.toISOString();
}

function localDate(now) {
  return toDateStr(now);
}

function scopeLabel(scope) {
  return scope === 'self' ? '我的' : scope === 'team' ? '本团队' : '本部门';
}

/** 个人状态：一次读取，按 itemKey 索引 */
function stateMapOf(userId) {
  const rows = db.prepare('SELECT * FROM workItemStates WHERE userId = ?').all(Number(userId));
  const map = new Map();
  for (const row of rows) map.set(row.itemKey, row);
  return map;
}

function stateView(row) {
  if (!row) {
    return { snoozedUntil: null, doneAt: null, note: '', state: 'active', updatedAt: null };
  }
  return {
    snoozedUntil: row.snoozedUntil || null,
    doneAt: row.doneAt || null,
    note: row.note || '',
    state: row.state || 'active',
    updatedAt: row.updatedAt || null
  };
}

function dueDateOf(item) {
  return String(item.dueAt || item.confirmDeadlineAt || '').slice(0, 10);
}

/** 合并预警：同一实体多来源只占一条（契约 §4.2） */
function mergeAlerts(coreItems, alertItems) {
  const byKey = new Map(coreItems.map((item) => [item.key, item]));
  const standalone = [];
  for (const alert of alertItems) {
    const target = alert.mergeKey ? byKey.get(alert.mergeKey) : null;
    if (target) {
      if (!target.sources.includes('alert')) target.sources.push('alert');
      target.reasons = [...target.reasons, `预警：${alert.title}`];
      target.meta.alerts = [...(target.meta.alerts || []), alert.meta.alertId];
      if (alert.alertLevel === 'red') target.meta.alertLevel = 'red';
      continue;
    }
    standalone.push(alert);
  }
  return [...coreItems, ...standalone];
}

function decorateItem(item, stateRow, now) {
  const sources = item.sources && item.sources.length ? item.sources : [item.source];
  const scored = applyScoring(
    {
      ...item,
      sources,
      quadrantOverride: stateRow?.quadrantOverride || null,
      rankOverride: Number.isInteger(stateRow?.rankOverride) ? stateRow.rankOverride : null
    },
    { today: localDate(now), now, ...scoringConfig() }
  );
  const state = stateRow?.state || 'active';
  let suppressed = false;
  let snoozedUntil = null;
  let reappeared = false;
  if (state === 'done') {
    if (stateRow.sourceVersion && stateRow.sourceVersion === scored.sourceVersion) suppressed = true;
    else reappeared = true;
  } else if (state === 'snoozed' && stateRow.snoozedUntil) {
    const until = new Date(stateRow.snoozedUntil);
    if (!Number.isNaN(until.getTime()) && until.getTime() > now.getTime()) {
      suppressed = true;
      snoozedUntil = stateRow.snoozedUntil;
    }
  }
  return {
    ...scored,
    suppressed,
    snoozedUntil,
    reappeared,
    state: stateView(stateRow)
  };
}

function itemView(item) {
  return {
    key: item.key,
    source: item.source,
    sourceId: item.sourceId,
    sources: item.sources,
    typeLabel: item.typeLabel,
    title: item.title,
    subtitle: item.subtitle,
    project: item.project,
    owner: item.owner,
    actorRole: item.actorRole,
    dueAt: item.dueAt,
    overdueDays: item.overdueDays || 0,
    waitingDays: item.waitingDays || 0,
    priority: item.priority || null,
    severity: item.severity || null,
    importance: item.importance,
    urgency: item.urgency,
    score: item.score,
    quadrant: item.quadrant,
    autoQuadrant: item.autoQuadrant,
    quadrantSource: item.quadrantSource,
    rank: item.rank,
    reasons: item.reasons,
    actions: item.actions,
    href: item.href,
    sourceVersion: item.sourceVersion,
    state: item.state,
    reappeared: Boolean(item.reappeared),
    ...(item.member ? { member: item.member } : {}),
    meta: item.meta || {},
    updatedAt: item.updatedAt || null
  };
}

function countUnread(userName) {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM notifications WHERE read = 0 AND recipient = ?')
    .get(userName);
  return Number(row?.count || 0);
}

function emptyBySource() {
  return Object.fromEntries(SOURCE_KEYS.map((key) => [key, 0]));
}

function summarize(items, { userName = null, now = new Date(), states = null, readOnly = false } = {}) {
  const counts = {
    total: items.length,
    q1: 0,
    q2: 0,
    q3: 0,
    q4: 0,
    overdue: 0,
    dueToday: 0,
    snoozed: 0,
    doneToday: 0,
    unreadNotifications: userName ? countUnread(userName) : 0,
    bySource: emptyBySource()
  };
  const today = localDate(now);
  for (const item of items) {
    if (item.quadrant === 'q1_do') counts.q1 += 1;
    else if (item.quadrant === 'q2_schedule') counts.q2 += 1;
    else if (item.quadrant === 'q3_quick') counts.q3 += 1;
    else counts.q4 += 1;
    if (Number(item.overdueDays) > 0) counts.overdue += 1;
    if (dueDateOf(item) === today) counts.dueToday += 1;
    counts.bySource[item.source] = (counts.bySource[item.source] || 0) + 1;
  }
  if (states) {
    const startOfToday = new Date(`${today}T00:00:00+08:00`).getTime();
    for (const row of states.values()) {
      if (row.state === 'snoozed' && row.snoozedUntil) {
        const until = new Date(row.snoozedUntil);
        if (!Number.isNaN(until.getTime()) && until.getTime() > now.getTime()) counts.snoozed += 1;
      }
      if (row.state === 'done' && row.doneAt) {
        const doneAt = new Date(row.doneAt);
        if (!Number.isNaN(doneAt.getTime()) && doneAt.getTime() >= startOfToday) counts.doneToday += 1;
      }
    }
  }
  return counts;
}

/**
 * 唯一计数源：派生全部待办、应用个人状态、评分并合并预警。
 * @param {object} actor 请求身份 {id,name,departmentId,dataScope,permissions}
 * @param {{scope?:string, now?:Date, visibleProjectIds?:Set|null, ignoreStates?:boolean, readOnly?:boolean}} options
 */
export function buildWorkItems(actor, options = {}) {
  const now = options.now || new Date();
  const scope = options.scope || 'self';
  const ignoreStates = options.ignoreStates === true;
  const ctx = adapterContext(actor, { today: localDate(now), now });
  if (options.visibleProjectIds !== undefined) ctx.visibleProjectIds = options.visibleProjectIds;
  const adapterResults = loadSourceItems(ctx);
  const states = ignoreStates ? new Map() : stateMapOf(actor.id);

  const core = [];
  const alerts = [];
  for (const result of adapterResults) {
    if (result.status === 'disabled') continue;
    for (const item of result.items) {
      const decorated = decorateItem(item, states.get(item.key), now);
      if (decorated.suppressed) continue;
      const view = itemView(decorated);
      if (item.source === 'alert') alerts.push({ ...item, ...view, mergeKey: item.mergeKey });
      else core.push(view);
    }
  }
  const items = mergeAlerts(core, alerts).map((item) => {
    // 合并后按主来源重新计分原因，并把 sources 补齐
    const sources = item.sources.includes(item.source) ? item.sources : [item.source, ...item.sources];
    return { ...item, sources };
  });

  items.sort(compareWorkItems);

  const counts = summarize(items, {
    userName: ignoreStates ? null : actor.name,
    now,
    states: ignoreStates ? null : states
  });
  const sources = adapterResults.map((result) => ({
    key: result.key,
    label: result.label,
    count: counts.bySource[result.key] || 0,
    status: result.status,
    error: result.error
  }));

  return {
    scope: { key: scope, label: scopeLabel(scope), readOnly: scope !== 'self' },
    items,
    counts,
    sources,
    generatedAt: nowIso(now)
  };
}

/** 管理者视图：按部门范围逐人派生，忽略成员个人状态（契约 §7.3） */
export function buildScopedWorkItems(manager, scope, { now = new Date() } = {}) {
  const dataScope = normalizeDataScope(manager.dataScope, DEFAULT_DATA_SCOPE);
  let departmentIds = null;
  if (dataScope === 'departmentAndSub' && manager.departmentId) {
    departmentIds = departmentSubtree(manager.departmentId).map((row) => Number(row.id));
  } else if (manager.departmentId) {
    departmentIds = [Number(manager.departmentId)];
  }
  const placeholders = departmentIds ? departmentIds.map(() => '?').join(',') : '';
  const users = departmentIds
    ? db
        .prepare(
          `SELECT u.id, u.name, u.departmentId, r.permissions AS rolePermissions, u.extraPermissions
           FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
           WHERE u.status = 'active' AND COALESCE(u.isService, 0) = 0
             AND u.departmentId IN (${placeholders})
           ORDER BY u.id`
        )
        .all(...departmentIds)
    : db
        .prepare(
          `SELECT u.id, u.name, u.departmentId, r.permissions AS rolePermissions, u.extraPermissions
           FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId
           WHERE u.status = 'active' AND COALESCE(u.isService, 0) = 0
           ORDER BY u.id`
        )
        .all();

  const visibleProjectIds = departmentIds
    ? new Set(
        db
          .prepare(
            `SELECT id FROM projects WHERE departmentId IN (${departmentIds.map(() => '?').join(',')})`
          )
          .all(...departmentIds)
          .map((row) => Number(row.id))
      )
    : null;

  const items = [];
  const bySource = emptyBySource();
  const counts = {
    total: 0,
    q1: 0,
    q2: 0,
    q3: 0,
    q4: 0,
    overdue: 0,
    dueToday: 0,
    snoozed: 0,
    doneToday: 0,
    unreadNotifications: 0,
    bySource
  };
  const sourceStatus = new Map(
    SOURCE_DEFS.map((def) => [def.key, { key: def.key, label: def.label, status: 'ok', error: null }])
  );
  const today = localDate(now);

  for (const user of users.slice(0, 200)) {
    const actor = {
      id: user.id,
      name: user.name,
      departmentId: user.departmentId ?? null,
      dataScope: 'self',
      permissions: [
        ...safeJson(user.rolePermissions, []),
        ...safeJson(user.extraPermissions, [])
      ]
    };
    const built = buildWorkItems(actor, {
      scope: 'self',
      now,
      ignoreStates: true,
      visibleProjectIds
    });
    for (const item of built.items) {
      items.push({ ...item, member: { id: user.id, name: user.name } });
      counts.total += 1;
      counts[item.quadrant === 'q1_do' ? 'q1' : item.quadrant === 'q2_schedule' ? 'q2' : item.quadrant === 'q3_quick' ? 'q3' : 'q4'] += 1;
      if (Number(item.overdueDays) > 0) counts.overdue += 1;
      if (dueDateOf(item) === today) counts.dueToday += 1;
      bySource[item.source] = (bySource[item.source] || 0) + 1;
    }
    for (const source of built.sources) {
      const current = sourceStatus.get(source.key);
      if (source.status === 'error') {
        sourceStatus.set(source.key, { ...current, status: 'error', error: source.error });
      } else if (source.status === 'disabled' && current.status !== 'error') {
        sourceStatus.set(source.key, { ...current, status: 'disabled' });
      }
    }
  }

  items.sort(compareWorkItems);
  const sources = [...sourceStatus.values()].map((source) => ({
    ...source,
    count: bySource[source.key] || 0
  }));
  return {
    scope: { key: scope, label: scopeLabel(scope), readOnly: true },
    items,
    counts,
    sources,
    generatedAt: nowIso(now)
  };
}

/* ------------------------------ 读接口 ------------------------------ */

export function workbenchPayload(actor, { scope = 'self', view = 'quadrants', manager = null, now = new Date() } = {}) {
  const built =
    scope === 'self'
      ? buildWorkItems(actor, { scope: 'self', now })
      : buildScopedWorkItems(manager || actor, scope, { now });
  const top = Math.max(1, Math.min(20, configNumber('workbenchTopPerQuadrant', 5)));
  const payload = {
    scope: built.scope,
    counts: built.counts,
    sources: built.sources,
    generatedAt: built.generatedAt
  };
  if (view === 'list') {
    payload.items = built.items;
  } else {
    payload.quadrants = QUADRANT_DEFS.map((def) => {
      const items = built.items.filter((item) => item.quadrant === def.key);
      return { key: def.key, label: def.label, count: items.length, items: items.slice(0, top) };
    });
  }
  return payload;
}

export function countsPayload(actor, { scope = 'self', manager = null, now = new Date() } = {}) {
  const built =
    scope === 'self'
      ? buildWorkItems(actor, { scope: 'self', now })
      : buildScopedWorkItems(manager || actor, scope, { now });
  return { scope: built.scope, counts: built.counts, generatedAt: built.generatedAt };
}

export function sourcesPayload(actor, { now = new Date() } = {}) {
  const built = buildWorkItems(actor, { scope: 'self', now });
  return { sources: built.sources, counts: built.counts, generatedAt: built.generatedAt };
}

export function listWorkItems(actor, query = {}) {
  const now = new Date();
  const state = ['active', 'snoozed', 'done'].includes(String(query.state)) ? String(query.state) : 'active';
  const size = Math.max(1, Math.min(200, Number(query.size) || 50));
  const page = Math.max(1, Number(query.page) || 1);
  const built = buildWorkItems(actor, { scope: 'self', now });
  let items = built.items;
  if (state === 'active') {
    items = built.items.filter((item) => {
      if (query.quadrant && item.quadrant !== query.quadrant) return false;
      if (query.source && !item.sources.includes(query.source)) return false;
      if (query.q) {
        const keyword = String(query.q).trim().toLowerCase();
        if (keyword && !`${item.title} ${item.subtitle}`.toLowerCase().includes(keyword)) return false;
      }
      return true;
    });
  } else {
    const states = stateMapOf(actor.id);
    items = [...states.values()]
      .filter((row) => row.state === state)
      .filter((row) => {
        if (state === 'snoozed' && row.snoozedUntil && new Date(row.snoozedUntil).getTime() <= now.getTime()) {
          return false;
        }
        if (query.source && row.source !== query.source) return false;
        if (query.q) {
          const keyword = String(query.q).trim().toLowerCase();
          if (keyword && !`${row.titleSnapshot} ${row.itemKey}`.toLowerCase().includes(keyword)) return false;
        }
        return true;
      })
      .map((row) => historyItemView(row));
  }
  const total = items.length;
  return {
    items: items.slice((page - 1) * size, (page - 1) * size + size),
    page,
    size,
    total,
    state,
    counts: built.counts
  };
}

function historyItemView(row) {
  const snapshot = safeJson(row.sourceSnapshot, {});
  return {
    key: row.itemKey,
    source: row.source,
    sourceId: row.sourceId,
    sources: [row.source],
    typeLabel: snapshot.typeLabel || SOURCE_LABELS[row.source] || row.source,
    title: row.titleSnapshot || row.itemKey,
    subtitle: snapshot.subtitle || '',
    project: snapshot.project || null,
    dueAt: snapshot.dueAt || null,
    href: snapshot.href || '',
    note: row.note || '',
    state: stateView(row),
    doneAt: row.doneAt || null,
    snoozedUntil: row.snoozedUntil || null,
    updatedAt: row.updatedAt || null
  };
}

export function workItemHistory(actor, query = {}) {
  const state = query.state === 'snoozed' ? 'snoozed' : 'done';
  const size = Math.max(1, Math.min(200, Number(query.size) || 20));
  const page = Math.max(1, Number(query.page) || 1);
  const userId = Number.isInteger(Number(query.userId)) && Number(query.userId) > 0
    ? Number(query.userId)
    : Number(actor.id);
  const retentionDays = configNumber('workbenchDoneRetentionDays', 90);
  const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
  const args = [userId, state];
  let sql = 'SELECT * FROM workItemStates WHERE userId = ? AND state = ?';
  if (state === 'done') {
    sql += ' AND doneAt >= ?';
    args.push(cutoff);
    if (query.from) {
      sql += ' AND doneAt >= ?';
      args.push(String(query.from));
    }
    if (query.to) {
      sql += ' AND doneAt <= ?';
      args.push(`${String(query.to)}T23:59:59.999Z`);
    }
  } else if (query.from) {
    sql += ' AND snoozedUntil >= ?';
    args.push(String(query.from));
  }
  sql += ' ORDER BY updatedAt DESC, id DESC';
  const rows = db.prepare(sql).all(...args);
  const total = rows.length;
  return {
    state,
    items: rows.slice((page - 1) * size, (page - 1) * size + size).map(historyItemView),
    page,
    size,
    total,
    retentionDays
  };
}

/* ------------------------------ 写接口 ------------------------------ */

function assertStateEnabled() {
  if (!p4Flag('state')) {
    throw httpError(403, '工作台状态操作已停用', { code: 'WORKBENCH_STATE_DISABLED' });
  }
}

function stateRowOf(userId, key) {
  return db.prepare('SELECT * FROM workItemStates WHERE userId = ? AND itemKey = ?').get(Number(userId), String(key));
}

function findActiveItem(actor, key) {
  const built = buildWorkItems(actor, { scope: 'self' });
  return built.items.find((item) => item.key === key) || null;
}

function snapshotOf(item) {
  return {
    typeLabel: item.typeLabel,
    subtitle: item.subtitle,
    project: item.project,
    dueAt: item.dueAt,
    href: item.href
  };
}

function upsertState(userId, key, fields) {
  const stamp = fields.updatedAt || new Date().toISOString();
  const existing = stateRowOf(userId, key);
  if (!existing) {
    db.prepare(
      `INSERT INTO workItemStates
        (userId, itemKey, source, sourceId, state, quadrantOverride, rankOverride, snoozedUntil,
         snoozeCount, doneAt, doneBy, note, sourceVersion, titleSnapshot, sourceSnapshot, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      Number(userId),
      String(key),
      fields.source || '',
      fields.sourceId || '',
      fields.state || 'active',
      fields.quadrantOverride ?? null,
      fields.rankOverride ?? null,
      fields.snoozedUntil ?? null,
      Number(fields.snoozeCount) || 0,
      fields.doneAt ?? null,
      fields.doneBy ?? null,
      String(fields.note || '').slice(0, 200),
      fields.sourceVersion || '',
      fields.titleSnapshot || '',
      JSON.stringify(fields.sourceSnapshot || {}),
      stamp,
      stamp
    );
    return stateRowOf(userId, key);
  }
  db.prepare(
    `UPDATE workItemStates SET
       source = ?, sourceId = ?, state = ?, quadrantOverride = ?, rankOverride = ?,
       snoozedUntil = ?, snoozeCount = ?, doneAt = ?, doneBy = ?, note = ?,
       sourceVersion = ?, titleSnapshot = ?, sourceSnapshot = ?, updatedAt = ?
     WHERE id = ?`
  ).run(
    fields.source ?? existing.source,
    fields.sourceId ?? existing.sourceId,
    fields.state ?? existing.state,
    fields.quadrantOverride !== undefined ? fields.quadrantOverride : existing.quadrantOverride,
    fields.rankOverride !== undefined ? fields.rankOverride : existing.rankOverride,
    fields.snoozedUntil !== undefined ? fields.snoozedUntil : existing.snoozedUntil,
    fields.snoozeCount !== undefined ? Number(fields.snoozeCount) || 0 : existing.snoozeCount,
    fields.doneAt !== undefined ? fields.doneAt : existing.doneAt,
    fields.doneBy !== undefined ? fields.doneBy : existing.doneBy,
    String(fields.note !== undefined ? fields.note : existing.note).slice(0, 200),
    fields.sourceVersion ?? existing.sourceVersion,
    fields.titleSnapshot ?? existing.titleSnapshot,
    fields.sourceSnapshot !== undefined ? JSON.stringify(fields.sourceSnapshot) : existing.sourceSnapshot,
    stamp,
    existing.id
  );
  return stateRowOf(userId, key);
}

function writeAudit(req, actor, action, key, detail, after) {
  auditWrite({
    ...contextOf(req, { actor: actor.name, actorId: actor.id ?? null }),
    action,
    entityType: 'work_item',
    entityId: String(key),
    target: String(key),
    detail,
    after
  });
}

function parseUntil(preset, until, now) {
  const maxDays = configNumber('workbenchSnoozeMaxDays', 30);
  const at = (dateStr, hour = 9) => new Date(`${dateStr}T${String(hour).padStart(2, '0')}:00:00+08:00`);
  if (preset === '1h') return new Date(now.getTime() + 3600000);
  if (preset === 'today') {
    const today = localDate(now);
    const target = at(today, 18);
    return target.getTime() > now.getTime() ? target : at(toDateStr(addDays(today, 1)), 9);
  }
  if (preset === 'tomorrow') return at(toDateStr(addDays(localDate(now), 1)), 9);
  if (preset === 'next_week') {
    const today = localDate(now);
    const day = new Date(`${today}T00:00:00+08:00`).getDay();
    const days = ((8 - day) % 7) || 7;
    return at(toDateStr(addDays(today, days)), 9);
  }
  if (preset === 'custom') {
    if (!until) throw httpError(400, '自定义稍后需要 until', { code: 'INVALID_ARGUMENT', field: 'until' });
    const target = /^\d{4}-\d{2}-\d{2}$/.test(String(until)) ? at(String(until), 9) : new Date(until);
    if (Number.isNaN(target.getTime())) {
      throw httpError(400, 'until 取值不合法', { code: 'INVALID_ARGUMENT', field: 'until' });
    }
    if (target.getTime() > now.getTime() + maxDays * 86400000) {
      throw httpError(409, `稍后最长 ${maxDays} 天`, { code: 'WORK_ITEM_SNOOZE_LIMIT' });
    }
    if (target.getTime() <= now.getTime()) {
      throw httpError(400, '稍后时间必须晚于当前时间', { code: 'INVALID_ARGUMENT', field: 'until' });
    }
    return target;
  }
  throw httpError(400, 'preset 取值不合法', { code: 'INVALID_ARGUMENT', field: 'preset' });
}

export function snoozeItem(actor, key, body = {}, req = null) {
  assertStateEnabled();
  const preset = String(body.preset || '');
  if (!PRESETS.has(preset)) throw httpError(400, 'preset 取值不合法', { code: 'INVALID_ARGUMENT', field: 'preset' });
  const note = String(body.note || '').slice(0, 200);
  const now = new Date();
  const item = findActiveItem(actor, key);
  const existing = stateRowOf(actor.id, key);
  if (!item && !existing) throw httpError(404, '待办不存在或不在你的可见范围', { code: 'WORK_ITEM_NOT_FOUND' });
  const until = parseUntil(preset, body.until, now);
  const row = upsertState(actor.id, key, {
    source: item?.source || existing.source,
    sourceId: item?.sourceId || existing.sourceId,
    state: 'snoozed',
    snoozedUntil: until.toISOString(),
    snoozeCount: (Number(existing?.snoozeCount) || 0) + 1,
    doneAt: null,
    doneBy: null,
    note,
    sourceVersion: item?.sourceVersion || existing.sourceVersion,
    titleSnapshot: item?.title || existing.titleSnapshot || key,
    sourceSnapshot: item ? snapshotOf(item) : safeJson(existing.sourceSnapshot, {}),
    updatedAt: now.toISOString()
  });
  writeAudit(req, actor, 'work_item_snooze', key, `稍后至 ${until.toISOString()}${note ? `：${note}` : ''}`, {
    snoozedUntil: row.snoozedUntil,
    snoozeCount: row.snoozeCount
  });
  return { key, state: stateView(row) };
}

function assertTaskCompletion(actor, item, evidence) {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(item.meta.taskId));
  if (!task) throw httpError(404, '任务不存在', { code: 'WORK_ITEM_NOT_FOUND' });
  if (db.prepare('SELECT 1 FROM tasks WHERE parentId = ? LIMIT 1').get(task.id)) {
    throw httpError(409, '只有叶子任务可以提交验收', { code: 'WORK_ITEM_SOURCE_CONFLICT' });
  }
  const assignees = safeJson(task.assignees, []);
  if (task.assignee) assignees.unshift(task.assignee);
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.projectId);
  if (!assignees.includes(actor.name) && project?.owner !== actor.name) {
    throw httpError(403, '只有任务负责人或项目负责人可以申请完成', { code: 'FORBIDDEN' });
  }
  assertProjectWritable(project, '申请完成');
  const pending = db
    .prepare("SELECT id FROM taskAcceptances WHERE taskId = ? AND result = 'pending' LIMIT 1")
    .get(task.id);
  if (pending) throw httpError(409, '该任务已有待处理验收', { code: 'WORK_ITEM_SOURCE_CONFLICT' });
  if (!Array.isArray(evidence) || !evidence.some((entry) => entry?.url)) {
    throw httpError(400, '申请完成必须提供证据链接', { code: 'WORK_ITEM_EVIDENCE_REQUIRED' });
  }
  const acceptance = createAcceptance({
    taskId: task.id,
    applicant: actor.name,
    evidence: evidence.map((entry) => ({ type: String(entry?.type || 'link'), url: String(entry?.url) }))
  });
  emitActivity({
    scopeType: 'project',
    scopeId: String(task.projectId),
    projectId: task.projectId,
    type: 'acceptance.applied',
    actor: actor.name,
    actorType: 'user',
    payload: {
      acceptanceId: acceptance.id,
      taskId: task.id,
      taskTitle: task.title,
      name: task.title,
      summary: `提交完成申请「${task.title}」`
    }
  });
  return { acceptanceId: acceptance.id, taskId: task.id };
}

function assertAlertCompletion(actor, item) {
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(Number(item.meta.alertId));
  if (!alert) throw httpError(404, '预警不存在', { code: 'WORK_ITEM_NOT_FOUND' });
  if (Number(alert.active ?? 1) === 0 || alert.status !== 'open') {
    throw httpError(409, '该预警已处理，不能重复处理', { code: 'WORK_ITEM_SOURCE_CLOSED' });
  }
  if (alert.projectId) {
    const project = db.prepare('SELECT owner FROM projects WHERE id = ?').get(alert.projectId);
    if (project?.owner !== actor.name && !can(actor, 'project:task')) {
      throw httpError(403, '没有处理该项目预警的权限', { code: 'FORBIDDEN' });
    }
  }
  return alert;
}

export function doneItem(actor, key, body = {}, req = null) {
  assertStateEnabled();
  const now = new Date();
  const item = findActiveItem(actor, key);
  const existing = stateRowOf(actor.id, key);
  if (!item) {
    if (existing?.state === 'done') {
      throw httpError(409, '该待办已完成', { code: 'WORK_ITEM_ALREADY_DONE', state: stateView(existing) });
    }
    throw httpError(404, '待办不存在或不在你的可见范围', { code: 'WORK_ITEM_NOT_FOUND' });
  }
  if (!DONE_SOURCES.has(item.source) && item.source !== 'issue') {
    throw httpError(400, '该来源不支持在工作台直接完成，请打开处理', { code: 'WORK_ITEM_ACTION_UNSUPPORTED' });
  }
  if (body.expectedVersion && body.expectedVersion !== item.sourceVersion) {
    throw httpError(409, '源数据已变化，请刷新后重试', { code: 'WORK_ITEM_STALE' });
  }
  const note = String(body.note || '').slice(0, 200);
  let result;
  if (item.source === 'task') {
    result = assertTaskCompletion(actor, item, body.evidence);
  } else if (item.source === 'issue') {
    // P1.5：验证人可在工作台直接「验证通过」，其余 Issue 动作仍需进入详情
    if (!item.meta?.canVerify) {
      throw httpError(400, '该问题当前不可在工作台验证，请打开处理', { code: 'WORK_ITEM_ACTION_UNSUPPORTED' });
    }
    const issue = db.prepare('SELECT * FROM issues WHERE id = ?').get(Number(item.meta.issueId));
    if (!issue) throw httpError(404, 'Issue 不存在', { code: 'WORK_ITEM_NOT_FOUND' });
    result = transitionIssue({
      issue,
      action: 'verify',
      body: { expectedStatus: 'resolved', note },
      req,
      actorName: actor.name
    });
  } else if (item.source === 'weekly') {
    result = confirmWeeklyReport(item.meta.reportId, {
      revision: item.meta.revision,
      note,
      req
    });
  } else {
    assertAlertCompletion(actor, item);
    result = handleAlert(item.meta.alertId, { action: 'handled', note, actor: actor.name });
  }
  const row = upsertState(actor.id, key, {
    source: item.source,
    sourceId: item.sourceId,
    state: 'done',
    snoozedUntil: null,
    doneAt: now.toISOString(),
    doneBy: actor.name,
    note,
    sourceVersion: item.sourceVersion,
    titleSnapshot: item.title,
    sourceSnapshot: snapshotOf(item),
    updatedAt: now.toISOString()
  });
  writeAudit(req, actor, 'work_item_done', key, `完成 ${item.title}`, {
    source: item.source,
    result,
    doneAt: row.doneAt
  });
  return { key, state: stateView(row), result };
}

const SOURCE_TABLES = {
  task: 'tasks',
  weekly: 'weeklyReports',
  alert: 'alerts',
  issue: 'issues',
  approval: 'approvalInstances',
  acceptance: 'taskAcceptances',
  milestone: 'projectMilestones',
  dept_checkin: 'projects'
};

function sourceEntityExists(key) {
  const source = String(key).split(':')[0];
  const id = Number(String(key).split(':')[1]);
  const table = SOURCE_TABLES[source];
  if (!table) return true;
  if (!Number.isInteger(id)) return true;
  return Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
}

export function restoreItem(actor, key, body = {}, req = null) {
  assertStateEnabled();
  const clear = CLEAR_KEYS.has(String(body.clear)) ? String(body.clear) : 'all';
  const existing = stateRowOf(actor.id, key);
  if (!existing) throw httpError(404, '待办状态不存在', { code: 'WORK_ITEM_NOT_FOUND' });
  const clearsDone = clear === 'done' || clear === 'all';
  if (clearsDone && !sourceEntityExists(key)) {
    throw httpError(409, '源实体已关闭，不能恢复', { code: 'WORK_ITEM_SOURCE_CLOSED' });
  }
  const stamp = new Date().toISOString();
  if (clear === 'all') {
    db.prepare('DELETE FROM workItemStates WHERE id = ?').run(existing.id);
  } else {
    const fields = { updatedAt: stamp };
    if (clear === 'done') {
      fields.state = 'active';
      fields.doneAt = null;
      fields.doneBy = null;
    } else if (clear === 'snooze') {
      fields.state = 'active';
      fields.snoozedUntil = null;
    } else if (clear === 'quadrant') {
      fields.quadrantOverride = null;
    } else if (clear === 'rank') {
      fields.rankOverride = null;
    }
    upsertState(actor.id, key, fields);
  }
  writeAudit(req, actor, 'work_item_restore', key, `恢复：${clear}`, { clear });
  return { key, cleared: clear, state: clear === 'all' ? stateView(null) : stateView(stateRowOf(actor.id, key)) };
}

export function patchItemState(actor, key, body = {}, req = null) {
  assertStateEnabled();
  const item = findActiveItem(actor, key);
  if (!item) throw httpError(404, '待办不存在或不在你的可见范围', { code: 'WORK_ITEM_NOT_FOUND' });
  const existing = stateRowOf(actor.id, key);
  if (body.expectedUpdatedAt && existing && body.expectedUpdatedAt !== existing.updatedAt) {
    throw httpError(409, '个人状态已变化，请刷新后重试', { code: 'WORK_ITEM_STATE_CONFLICT' });
  }
  let quadrantOverride = existing?.quadrantOverride ?? null;
  let rankOverride = existing?.rankOverride ?? null;
  if ('quadrant' in body) {
    if (body.quadrant === null) quadrantOverride = null;
    else if (QUADRANT_KEYS.includes(String(body.quadrant))) quadrantOverride = String(body.quadrant);
    else throw httpError(400, 'quadrant 取值不合法', { code: 'INVALID_ARGUMENT', field: 'quadrant' });
  }
  if ('rank' in body) {
    if (body.rank === null) rankOverride = null;
    else if (Number.isInteger(Number(body.rank))) rankOverride = Number(body.rank);
    else throw httpError(400, 'rank 必须是整数', { code: 'INVALID_ARGUMENT', field: 'rank' });
  }
  const row = upsertState(actor.id, key, {
    source: item.source,
    sourceId: item.sourceId,
    state: existing?.state === 'snoozed' ? 'snoozed' : 'active',
    quadrantOverride,
    rankOverride,
    sourceVersion: item.sourceVersion,
    titleSnapshot: item.title,
    sourceSnapshot: snapshotOf(item),
    updatedAt: new Date().toISOString()
  });
  writeAudit(
    req,
    actor,
    'work_item_move',
    key,
    `象限 ${item.quadrant} → ${quadrantOverride || 'auto'}${rankOverride !== null ? `，排序 ${rankOverride}` : ''}`,
    { from: item.quadrant, to: quadrantOverride, rank: rankOverride, auto: item.autoQuadrant }
  );
  return {
    key,
    state: stateView(row),
    quadrant: quadrantOverride || item.autoQuadrant,
    quadrantSource: quadrantOverride ? 'manual' : 'auto'
  };
}

export function batchItems(actor, body = {}, req = null) {
  assertStateEnabled();
  const action = String(body.action || '');
  const keys = Array.isArray(body.keys) ? body.keys.map(String) : [];
  if (!keys.length) throw httpError(400, 'keys 不能为空', { code: 'INVALID_ARGUMENT', field: 'keys' });
  if (keys.length > 50) throw httpError(400, '单次批量最多 50 条', { code: 'WORK_ITEM_BATCH_TOO_LARGE' });
  if (!['snooze', 'move', 'restore', 'done'].includes(action)) {
    throw httpError(400, 'action 取值不合法', { code: 'INVALID_ARGUMENT', field: 'action' });
  }
  const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
  const succeeded = [];
  const failed = [];
  for (const key of keys) {
    try {
      if (action === 'snooze') snoozeItem(actor, key, payload, req);
      else if (action === 'move') patchItemState(actor, key, payload, req);
      else if (action === 'restore') restoreItem(actor, key, payload, req);
      else doneItem(actor, key, payload, req);
      succeeded.push(key);
    } catch (error) {
      failed.push({ key, code: error?.code || 'WORK_ITEM_ACTION_FAILED', message: error?.message || '处理失败' });
    }
  }
  writeAudit(
    req,
    actor,
    'work_item_batch',
    `${action}`,
    `批量 ${action}：成功 ${succeeded.length} / 失败 ${failed.length}`,
    { action, total: keys.length, succeeded: succeeded.length, failed: failed.length }
  );
  return { action, total: keys.length, succeeded, failed };
}
