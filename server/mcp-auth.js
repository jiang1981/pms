import fs from 'node:fs';
import path from 'node:path';
import { db, dataDir } from './db.js';
import { randomToken, sha256 } from './password.js';

/**
 * Agent / MCP 鉴权与审计（P0a 补丁）。
 *
 * - 身份：`Authorization: Bearer <token>`；令牌只以 SHA-256 落库，明文仅在签发时返回一次。
 * - 令牌类型：`user`（每用户，权限与该用户完全一致）/ `service`（自动化与 stdio MCP）。
 * - 默认零配置：未配置 PMS_SERVICE_TOKEN 时，启动自动生成 data/mcp-service-token（0600），
 *   MCP 客户端读同一文件，因此默认配置下不会再 401。
 * - 审计：带 `x-pms-mcp-tool` 的请求统一写 mcpToolCalls。
 */

export const SERVICE_ACTOR = (process.env.PMS_SERVICE_ACTOR || 'mcp-service').trim() || 'mcp-service';
export const SERVICE_ROLE = (process.env.PMS_SERVICE_ROLE || 'mcpService').trim() || 'mcpService';
export const SERVICE_TOKEN_FILE = process.env.PMS_SERVICE_TOKEN_FILE
  ? path.resolve(process.env.PMS_SERVICE_TOKEN_FILE)
  : path.join(dataDir, 'mcp-service-token');

function nowIso() {
  return new Date().toISOString();
}

function tokenPrefix(kind) {
  return kind === 'service' ? 'pms_svc_' : 'pms_usr_';
}

/** 令牌明文形如 pms_svc_<random>；库里只存整串的 SHA-256。 */
export function issueToken({ userId, name = '', kind = 'user', scopes = [], expiresAt = null, token: provided = null }) {
  const token = provided || `${tokenPrefix(kind)}${randomToken(32)}`;
  const created = nowIso();
  const result = db
    .prepare(
      `INSERT INTO apiTokens (tokenHash, userId, name, kind, scopes, expiresAt, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(sha256(token), Number(userId), String(name || ''), kind, JSON.stringify(scopes), expiresAt, created);
  return { id: Number(result.lastInsertRowid), token, userId: Number(userId), kind, name, scopes, expiresAt, createdAt: created };
}

export function revokeToken(id) {
  db.prepare('UPDATE apiTokens SET revokedAt = ? WHERE id = ? AND revokedAt IS NULL').run(nowIso(), Number(id));
}

export function listTokens() {
  return db
    .prepare(
      `SELECT t.id, t.userId, u.name AS userName, t.name, t.kind, t.scopes, t.expiresAt, t.revokedAt,
              t.lastUsedAt, t.createdAt
       FROM apiTokens t LEFT JOIN systemUsers u ON u.id = t.userId
       ORDER BY t.id DESC`
    )
    .all();
}

/**
 * 服务令牌默认绑定的角色：数据范围 all + 最小权限（仅登记 Issue）。
 * 不新建时用 PMS_SERVICE_ROLE 指向已有角色，权限完全由该角色决定。
 */
function ensureServiceRole() {
  const existing = db.prepare('SELECT id FROM systemRoles WHERE key = ?').get(SERVICE_ROLE);
  if (existing) return existing.id;
  if (SERVICE_ROLE !== 'mcpService') {
    throw new Error(`服务令牌初始化失败：角色 ${SERVICE_ROLE} 不存在`);
  }
  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO systemRoles (key, label, description, scope, dataScope, permissions, createdAt, updatedAt)
       VALUES (?, ?, ?, 'custom', 'all', ?, ?, ?)`
    )
    .run(
      'mcpService',
      'Agent 服务账号',
      '仅供 MCP / 自动化令牌使用：数据范围全部，只开放登记 Issue；不可登录，审批与系统设置仍走人工。',
      JSON.stringify(['issue:create']),
      now,
      now
    );
  console.log('[mcp] 已创建服务角色 mcpService（dataScope=all，仅 issue:create）');
  return Number(result.lastInsertRowid);
}

/** 服务身份不存在时自动建号（无可用密码，不能走登录，只用于令牌审计身份）。 */
function ensureServiceUser() {
  const existing = db
    .prepare('SELECT id, status, mustChangePassword, passwordHash FROM systemUsers WHERE name = ?')
    .get(SERVICE_ACTOR);
  const roleId = ensureServiceRole();
  if (existing) {
    // 服务账号永远不需要首登改密；passwordHash 用不可用标记，避免被初始密码迁移再次初始化
    db.prepare(
      "UPDATE systemUsers SET mustChangePassword = 0, passwordHash = '!', roleId = ?, updatedAt = ? WHERE id = ?"
    ).run(roleId, nowIso(), existing.id);
    return existing.id;
  }
  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO systemUsers
       (name, employeeId, email, roleId, extraPermissions, status, passwordHash, mustChangePassword, createdAt, updatedAt)
       VALUES (?, '', '', ?, '[]', 'active', '!', 0, ?, ?)`
    )
    .run(SERVICE_ACTOR, roleId, now, now);
  console.log(`[mcp] 已创建服务身份 ${SERVICE_ACTOR}（角色 ${SERVICE_ROLE}），仅用于 Agent 令牌与审计`);
  return Number(result.lastInsertRowid);
}

function saveServiceToken(token) {
  const userId = ensureServiceUser();
  const hash = sha256(token);
  const existing = db.prepare('SELECT id FROM apiTokens WHERE tokenHash = ?').get(hash);
  if (existing) {
    db.prepare("UPDATE apiTokens SET revokedAt = NULL WHERE id = ? AND revokedAt IS NOT NULL").run(existing.id);
    return { id: existing.id, token, userId };
  }
  // 同一来源（自动/环境变量）只保留最近一条有效服务令牌，避免历史令牌长期可用
  db.prepare(
    "UPDATE apiTokens SET revokedAt = ? WHERE kind = 'service' AND name = ? AND revokedAt IS NULL"
  ).run(nowIso(), process.env.PMS_SERVICE_TOKEN ? 'env-service-token' : 'auto-service-token');
  return issueToken({
    userId,
    name: process.env.PMS_SERVICE_TOKEN ? 'env-service-token' : 'auto-service-token',
    kind: 'service',
    token
  });
}

/**
 * 启动自举服务令牌：
 * 1. 有 PMS_SERVICE_TOKEN 用它；
 * 2. 否则读 data/mcp-service-token；
 * 3. 都没有则生成并写文件（0600）。
 * 三种情况都会把令牌登记进 apiTokens，Bearer 校验只有一条路径。
 */
export function ensureServiceToken() {
  const envToken = String(process.env.PMS_SERVICE_TOKEN || '').trim();
  let token = envToken;
  let source = 'env';
  if (!token) {
    try {
      token = fs.readFileSync(SERVICE_TOKEN_FILE, 'utf8').trim();
      source = 'file';
    } catch {
      token = '';
    }
  }
  let generated = false;
  if (!token) {
    token = `${tokenPrefix('service')}${randomToken(32)}`;
    source = 'generated';
    generated = true;
  }
  // 先登记再落盘：任何时刻磁盘上的令牌都已入库，避免进程竞争或中途失败后文件与库不一致
  const saved = saveServiceToken(token);
  if (generated) {
    fs.writeFileSync(SERVICE_TOKEN_FILE, `${token}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(SERVICE_TOKEN_FILE, 0o600);
    } catch {
      /* 文件系统不支持 chmod 时保持默认权限 */
    }
  }
  if (source === 'generated') {
    console.log(`[mcp] 已生成服务令牌并写入 ${SERVICE_TOKEN_FILE}（0600），MCP 客户端默认读取该文件`);
  } else if (source === 'file') {
    console.log(`[mcp] 服务令牌来自 ${SERVICE_TOKEN_FILE}`);
  }
  return { ...saved, source, actor: SERVICE_ACTOR };
}

/** Bearer 校验：返回 { token, userId }；无效/过期/吊销/账号停用一律 null。 */
export function resolveBearerToken(token) {
  const value = String(token || '').trim();
  if (!value) return null;
  const row = db
    .prepare(
      `SELECT t.*, u.status AS userStatus FROM apiTokens t
       LEFT JOIN systemUsers u ON u.id = t.userId
       WHERE t.tokenHash = ?`
    )
    .get(sha256(value));
  if (!row) return null;
  if (row.revokedAt) return null;
  if (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()) return null;
  if (row.userStatus && row.userStatus !== 'active') return null;
  db.prepare('UPDATE apiTokens SET lastUsedAt = ? WHERE id = ?').run(nowIso(), row.id);
  return { tokenId: row.id, userId: row.userId, kind: row.kind };
}

const ENTITY_PATHS = [
  ['projects', 'project'],
  ['issues', 'issue'],
  ['requirements', 'requirement'],
  ['tasks', 'task'],
  ['daily-reports', 'daily-report'],
  ['software', 'software']
];

function detectEntity(req, payload) {
  const pathMatch = String(req.originalUrl || '').match(/^\/api\/([a-z-]+)\/(\d+)/);
  if (pathMatch) {
    const hit = ENTITY_PATHS.find(([segment]) => segment === pathMatch[1]);
    if (hit) return { entityType: hit[1], entityId: pathMatch[2] };
  }
  if (payload && typeof payload === 'object') {
    for (const [key, type] of [
      ['project', 'project'],
      ['issue', 'issue'],
      ['requirement', 'requirement'],
      ['task', 'task']
    ]) {
      const value = payload[key];
      if (value && typeof value === 'object' && value.id !== undefined) {
        return { entityType: type, entityId: String(value.id) };
      }
    }
    for (const [key, type] of [
      ['projectId', 'project'],
      ['issueId', 'issue'],
      ['taskId', 'task']
    ]) {
      if (payload[key] !== undefined && payload[key] !== null) {
        return { entityType: type, entityId: String(payload[key]) };
      }
    }
  }
  return { entityType: '', entityId: '' };
}

function digestArgs(body) {
  if (body === undefined || body === null) return '';
  try {
    return sha256(JSON.stringify(body)).slice(0, 32);
  } catch {
    return '';
  }
}

/**
 * MCP 工具调用审计中间件：只在请求带 `x-pms-mcp-tool` 时落库，
 * 普通浏览器请求完全不受影响。参数只存摘要，不存业务正文。
 */
export function mcpCallAudit(req, res, next) {
  const toolName = String(req.get('x-pms-mcp-tool') || '').trim().slice(0, 80);
  if (!toolName) return next();

  const startedAt = process.hrtime.bigint();
  const requestId = String(req.get('x-pms-mcp-request-id') || '').trim().slice(0, 80) || randomToken(8);
  const argsDigest = String(req.get('x-pms-mcp-args-digest') || '').trim().slice(0, 64) || digestArgs(req.body);
  let payload = null;
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    payload = body;
    return originalJson(body);
  };

  res.on('finish', () => {
    const durationMs = Number((process.hrtime.bigint() - startedAt) / 1_000_000n);
    const status = res.statusCode < 400 ? 'ok' : 'error';
    const entity = detectEntity(req, payload);
    const error =
      status === 'error' && payload && typeof payload === 'object'
        ? String(payload.message || payload.error || '').slice(0, 300)
        : '';
    try {
      db.prepare(
        `INSERT INTO mcpToolCalls
         (requestId, toolName, actor, tokenId, argsDigest, entityType, entityId, method, path, status, httpStatus, durationMs, error, createdAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        requestId,
        toolName,
        req.user?.name || 'anonymous',
        req.tokenId ?? null,
        argsDigest,
        entity.entityType,
        entity.entityId,
        req.method,
        String(req.originalUrl || '').split('?')[0].slice(0, 200),
        status,
        res.statusCode,
        durationMs,
        error,
        nowIso()
      );
    } catch (auditError) {
      console.error('[mcp] 写入 mcpToolCalls 失败：', auditError instanceof Error ? auditError.message : String(auditError));
    }
  });

  next();
}
