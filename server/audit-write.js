import crypto from 'node:crypto';
import { db } from './db.js';
import { safeJson } from './domain.js';

/**
 * P1 审计与平台事件（契约 §5.2/§5.3）：
 * - 审计只由服务层在业务事务内显式调用，不自动为每个请求落库；
 * - actorType 只有 user / service / system 三个值，`service:<name>` 只出现在 actor；
 * - 事件统一写 activityEvents，审批事件带业务实体 scope 与 projectId。
 */

function nowIso() {
  return new Date().toISOString();
}

function summary(value) {
  if (value === undefined || value === null) return '{}';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return '{}';
  }
}

/** 审计上下文只 enrich，不落库（契约 §5.3） */
export function auditContext(req, res, next) {
  const headerId = String(req.get('x-request-id') || '').trim();
  req.auditContext = {
    requestId: (headerId || crypto.randomUUID()).slice(0, 80),
    ip: String(req.ip || '').slice(0, 64),
    actorId: req.user?.id ?? null,
    // 令牌审计按令牌类型区分：服务令牌写 service，个人令牌写 user
    actorType: req.authMode === 'token' ? (req.user?.isService ? 'service' : 'user') : req.user ? 'user' : 'system',
    actor: req.actorName || req.user?.name || 'system'
  };
  next();
}

/** 从请求里取审计上下文；定时任务/系统动作没有请求时回落到 system */
export function contextOf(req, overrides = {}) {
  const base = req?.auditContext || {
    requestId: '',
    ip: '',
    actorId: req?.user?.id ?? null,
    actorType: 'user',
    actor: req?.actorName || req?.user?.name || 'system'
  };
  return { ...base, ...overrides };
}

/**
 * 写 systemAuditLogs，同时保留旧列 actor/action/target/detail。
 * 返回写入行 id；失败直接抛错，由调用方事务回滚（fail closed）。
 */
export function auditWrite({
  actor = '',
  actorId = null,
  actorType = 'user',
  action,
  entityType = '',
  entityId = '',
  target = '',
  detail = '',
  before = null,
  after = null,
  requestId = '',
  ip = '',
  createdAt = ''
}) {
  const type = ['user', 'service', 'system'].includes(actorType) ? actorType : 'user';
  const result = db
    .prepare(
      `INSERT INTO systemAuditLogs
        (actor, action, target, detail, createdAt, actorId, actorType, entityType, entityId, requestId, ip, beforeJson, afterJson)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      String(actor || 'system').slice(0, 120),
      String(action || '').slice(0, 80),
      String(target || '').slice(0, 200),
      String(detail || '').slice(0, 2000),
      createdAt || nowIso(),
      actorId ?? null,
      type,
      String(entityType || '').slice(0, 40),
      String(entityId ?? '').slice(0, 80),
      String(requestId || '').slice(0, 80),
      String(ip || '').slice(0, 64),
      summary(before),
      summary(after)
    );
  return Number(result.lastInsertRowid);
}

/** 平台事件：审批写业务实体 scope；系统管理写 system/<实体:ID> */
export function emitActivity({
  scopeType = 'system',
  scopeId = '',
  projectId = null,
  type,
  actor = 'system',
  actorType = 'system',
  payload = {},
  createdAt = '',
  dedupeKey = ''
}) {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO activityEvents (scopeType, scopeId, projectId, type, actor, actorType, payload, createdAt, dedupeKey)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      String(scopeType || 'system').slice(0, 40),
      String(scopeId ?? '').slice(0, 80),
      projectId === null || projectId === undefined ? null : Number(projectId),
      String(type || '').slice(0, 60),
      String(actor || 'system').slice(0, 120),
      ['user', 'service', 'system'].includes(actorType) ? actorType : 'system',
      summary(payload),
      createdAt || nowIso(),
      dedupeKey ? String(dedupeKey).slice(0, 120) : null
    );
  return Number(result.lastInsertRowid);
}

/** 读取事件（详情/动态页复用），payload 反序列化 */
export function listActivity({ scopeType, scopeId, type, projectId = null, limit = 100 } = {}) {
  const where = [];
  const args = [];
  if (scopeType) {
    where.push('scopeType = ?');
    args.push(scopeType);
  }
  if (scopeId !== undefined && scopeId !== null && scopeId !== '') {
    where.push('scopeId = ?');
    args.push(String(scopeId));
  }
  if (type) {
    where.push('type = ?');
    args.push(type);
  }
  if (projectId !== null) {
    where.push('projectId = ?');
    args.push(Number(projectId));
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(`SELECT * FROM activityEvents ${clause} ORDER BY createdAt DESC, id DESC LIMIT ?`)
    .all(...args, Math.min(Math.max(Number(limit) || 100, 1), 500))
    .map((row) => ({ ...row, payload: safeJson(row.payload, {}) }));
}
