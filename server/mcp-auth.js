import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, dataDir } from './db.js';
import { randomToken, sha256 } from './password.js';

/**
 * Agent / MCP 鉴权与审计（P0a 补丁，按后端评审 B2/B3/B6/I5/I7 修订）。
 *
 * 身份：`Authorization: Bearer <token>`；令牌只以 SHA-256 落库，明文仅在签发时返回一次。
 * 类型：`user`（每用户，权限 = RBAC ∩ scopes）/ `service`（自动化与 stdio MCP，不可登录）。
 * 默认零配置：未配置 PMS_SERVICE_TOKEN 时自动生成 data/mcp-service-token（0600）。
 * 审计：所有 Bearer 请求都写 mcpToolCalls；写操作审计失败时 fail-closed（返回 500）。
 */

const SERVICE_ACTOR_ENV = String(process.env.PMS_SERVICE_ACTOR || '').trim();
export const SERVICE_ACTOR = SERVICE_ACTOR_ENV || 'service:mcp-service';
export const SERVICE_ROLE = (process.env.PMS_SERVICE_ROLE || 'mcpService').trim() || 'mcpService';
export const SERVICE_TOKEN_FILE = process.env.PMS_SERVICE_TOKEN_FILE
  ? path.resolve(process.env.PMS_SERVICE_TOKEN_FILE)
  : path.join(dataDir, 'mcp-service-token');

/** 审计签名密钥：环境变量优先，否则使用 data/mcp-audit-secret（0600，启动自动生成）。 */
export const AUDIT_SECRET_FILE = process.env.PMS_MCP_AUDIT_SECRET_FILE
  ? path.resolve(process.env.PMS_MCP_AUDIT_SECRET_FILE)
  : path.join(dataDir, 'mcp-audit-secret');
let auditSecretCache = null;

export function auditSecret() {
  if (auditSecretCache) return auditSecretCache;
  const envSecret = String(process.env.PMS_MCP_AUDIT_SECRET || '').trim();
  if (envSecret) {
    auditSecretCache = envSecret;
    return auditSecretCache;
  }
  try {
    const saved = fs.readFileSync(AUDIT_SECRET_FILE, 'utf8').trim();
    if (saved) {
      auditSecretCache = saved;
      return auditSecretCache;
    }
  } catch {
    /* 首次启动尚无密钥文件 */
  }
  const generated = randomToken(48);
  fs.writeFileSync(AUDIT_SECRET_FILE, `${generated}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(AUDIT_SECRET_FILE, 0o600);
  } catch {
    /* 文件系统不支持 chmod 时忽略 */
  }
  console.log(`[mcp] 已生成审计签名密钥并写入 ${AUDIT_SECRET_FILE}（0600），MCP 客户端需读取同一密钥`);
  auditSecretCache = generated;
  return auditSecretCache;
}

/** 审计签名字串：toolName\nmethod\npath\nargsDigest\nrequestId（path 不含查询串）。 */
export function auditSignature({ toolName, method, path: pathname, argsDigest, requestId }) {
  return crypto
    .createHmac('sha256', auditSecret())
    .update([toolName, method, pathname, argsDigest, requestId].join('\n'))
    .digest('hex');
}

function sameSignature(left, right) {
  if (!left || !right) return false;
  const a = Buffer.from(String(left), 'utf8');
  const b = Buffer.from(String(right), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const SERVICE_ACTOR_PATTERN = /^service:[a-z0-9][a-z0-9._-]{0,63}$/;
const DAY_MS = 24 * 3600 * 1000;
export const TOKEN_DEFAULT_TTL_DAYS = 90;
export const TOKEN_MAX_TTL_DAYS = 365;
const LAST_USED_THROTTLE_MS = 60 * 1000;
const AUDIT_RETENTION_DAYS = 180;

/** 令牌作用域：<domain>:read / <domain>:write / *；system 域禁止签发给令牌；审批只读 */
export const TOKEN_DOMAINS = [
  'project',
  'issue',
  'requirement',
  'software',
  'daily',
  'workspace',
  'approvals',
  // P1.5/MCP 扩展域：链接、部门看板、周报
  'links',
  'board',
  'weekly'
];

/** 扩展域的 RBAC 权限别名（链接/看板/周报跨多个既有权限前缀） */
const DOMAIN_PERMISSION_ALIASES = {
  links: ['requirement:', 'project:', 'issue:'],
  board: ['team:', 'project:viewAll', 'project:'],
  weekly: ['weekly:', 'daily:']
};
const SCOPE_PATTERN = /^[a-z]+:(read|write)$/;
const READ_ONLY_DOMAINS = new Set(['approvals']);

function nowIso() {
  return new Date().toISOString();
}

function resolveExpiry(expiresAt) {
  const fallback = Date.now() + TOKEN_DEFAULT_TTL_DAYS * DAY_MS;
  if (!expiresAt) return new Date(fallback).toISOString();
  const parsed = Date.parse(expiresAt);
  if (Number.isNaN(parsed)) throw new Error('令牌过期时间不合法');
  const max = Date.now() + TOKEN_MAX_TTL_DAYS * DAY_MS;
  if (parsed <= Date.now()) throw new Error('令牌过期时间必须晚于当前时间');
  return new Date(Math.min(parsed, max)).toISOString();
}

/** scopes 必须落在允许域内，且必须是用户 RBAC 权限的子集（system:* 与通配 * 一律拒绝） */
export function assertScopesAllowed(scopes, permissions = []) {
  const list = Array.isArray(scopes) ? scopes : [];
  for (const scope of list) {
    if (scope === '*') throw new Error('不允许通配作用域 *，请显式列出所需域');
    if (!SCOPE_PATTERN.test(scope)) throw new Error(`令牌作用域不合法：${scope}`);
    const domain = scope.split(':')[0];
    if (!TOKEN_DOMAINS.includes(domain)) throw new Error(`令牌作用域不允许：${scope}`);
    if (READ_ONLY_DOMAINS.has(domain) && !scope.endsWith(':read')) {
      throw new Error(`令牌作用域 ${scope} 不允许：审批只开放只读`);
    }
    const aliases = DOMAIN_PERMISSION_ALIASES[domain];
    const permitted = aliases
      ? permissions.some((permission) => aliases.some((prefix) => permission.startsWith(prefix)))
      : permissions.some((permission) => permission.startsWith(`${domain}:`));
    if (permissions.length && !READ_ONLY_DOMAINS.has(domain) && !permitted) {
      throw new Error(`令牌作用域超出用户权限：${scope}`);
    }
  }
  return list;
}

/** 令牌明文形如 pms_svc_<random>；库里只存整串的 SHA-256。 */
export function issueToken({
  userId,
  name = '',
  kind = 'user',
  scopes = [],
  expiresAt = null,
  permissions = [],
  token: provided = null,
  createdBy = ''
}) {
  // 每用户令牌统一 pms_pat_ 前缀（旧 pms_usr_ 仍可按哈希解析）
  const token = provided || `${kind === 'service' ? 'pms_svc_' : 'pms_pat_'}${randomToken(32)}`;
  const scopeList = assertScopesAllowed(scopes, permissions);
  const created = nowIso();
  const expiry = resolveExpiry(expiresAt);
  const result = db
    .prepare(
      `INSERT INTO apiTokens (tokenHash, tokenPrefix, userId, name, kind, scopes, expiresAt, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      sha256(token),
      token.slice(0, 16),
      Number(userId),
      String(name || '').slice(0, 80),
      kind,
      JSON.stringify(scopeList),
      expiry,
      created
    );
  if (createdBy) {
    db.prepare('UPDATE apiTokens SET revokedBy = ? WHERE id = ?').run(createdBy, Number(result.lastInsertRowid));
  }
  return {
    id: Number(result.lastInsertRowid),
    token,
    tokenPrefix: token.slice(0, 16),
    userId: Number(userId),
    kind,
    name,
    scopes: scopeList,
    expiresAt: expiry,
    createdAt: created
  };
}

export function revokeToken(id, { by = '', reason = '' } = {}) {
  db.prepare(
    'UPDATE apiTokens SET revokedAt = ?, revokedBy = ?, revokeReason = ? WHERE id = ? AND revokedAt IS NULL'
  ).run(nowIso(), String(by || ''), String(reason || ''), Number(id));
}

/** 停用/改密/重置密码时撤销该用户全部令牌（契约 §5.7.4） */
export function revokeUserTokens(userId, { by = '', reason = '' } = {}) {
  const result = db
    .prepare(
      `UPDATE apiTokens SET revokedAt = ?, revokedBy = ?, revokeReason = ?
       WHERE userId = ? AND revokedAt IS NULL`
    )
    .run(nowIso(), String(by || ''), String(reason || ''), Number(userId));
  return Number(result.changes || 0);
}

export function listTokens(userId = null) {
  const where = userId ? 'WHERE t.userId = ?' : '';
  return db
    .prepare(
      `SELECT t.id, t.tokenPrefix, t.userId, u.name AS userName, t.name, t.kind, t.scopes, t.expiresAt,
              t.revokedAt, t.revokedBy, t.revokeReason, t.lastUsedAt, t.createdAt
       FROM apiTokens t LEFT JOIN systemUsers u ON u.id = t.userId
       ${where}
       ORDER BY t.id DESC`
    )
    .all(...(userId ? [Number(userId)] : []));
}

/** 服务令牌默认绑定角色：数据范围 all + 最小权限（仅登记 Issue），不可登录 */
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

/**
 * 服务身份（B3）：
 * - 名称强制 `service:<name>` 命名空间，禁止与真人同名；
 * - 只创建、不改写既有账号的密码与角色；历史 mcp-service 一次性迁移为服务账号；
 * - `status='service'`：不能登录，只能被令牌使用。
 */
function ensureServiceUser() {
  if (!SERVICE_ACTOR_PATTERN.test(SERVICE_ACTOR)) {
    throw new Error(
      `PMS_SERVICE_ACTOR 只接受 service:<name>（当前 "${SERVICE_ACTOR}"），禁止指向真人账号`
    );
  }
  const roleId = ensureServiceRole();
  const existing = db.prepare('SELECT id, name, isService, status FROM systemUsers WHERE name = ?').get(SERVICE_ACTOR);
  if (existing) {
    if (!existing.isService) {
      throw new Error(`服务身份 ${SERVICE_ACTOR} 已被普通账号占用，请更换 PMS_SERVICE_ACTOR`);
    }
    return existing.id;
  }

  // 旧版服务账号（mcp-service，passwordHash='!'）一次性迁移到新命名空间
  const legacy = db
    .prepare("SELECT id FROM systemUsers WHERE name = 'mcp-service' AND COALESCE(isService, 0) = 0 AND passwordHash = '!'")
    .get();
  if (legacy) {
    db.prepare(
      "UPDATE systemUsers SET name = ?, isService = 1, status = 'service', mustChangePassword = 0, roleId = ?, updatedAt = ? WHERE id = ?"
    ).run(SERVICE_ACTOR, roleId, nowIso(), legacy.id);
    console.log(`[mcp] 历史服务账号 mcp-service 已迁移为 ${SERVICE_ACTOR}（status=service）`);
    return legacy.id;
  }

  const now = nowIso();
  const result = db
    .prepare(
      `INSERT INTO systemUsers
       (name, employeeId, email, roleId, extraPermissions, status, isService, mustChangePassword, createdAt, updatedAt)
       VALUES (?, '', '', ?, '[]', 'service', 1, 0, ?, ?)`
    )
    .run(SERVICE_ACTOR, roleId, now, now);
  console.log(`[mcp] 已创建服务身份 ${SERVICE_ACTOR}（status=service，角色 ${SERVICE_ROLE}）`);
  return Number(result.lastInsertRowid);
}

const SERVICE_SCOPES = ['project:read', 'issue:read', 'issue:write'];

function saveServiceToken(token) {
  const userId = ensureServiceUser();
  const hash = sha256(token);
  const existing = db.prepare('SELECT id, expiresAt, scopes FROM apiTokens WHERE tokenHash = ?').get(hash);
  const minExpiry = Date.now() + 7 * DAY_MS;
  if (existing) {
    // 历史服务令牌可能没有作用域：启动时按默认最小作用域补齐，避免"升级后 MCP 全 403"
    const currentScopes = JSON.parse(existing.scopes || '[]');
    db.prepare('UPDATE apiTokens SET expiresAt = ?, revokedAt = NULL, scopes = ? WHERE id = ?').run(
      !existing.expiresAt || Date.parse(existing.expiresAt) < minExpiry ? resolveExpiry(null) : existing.expiresAt,
      JSON.stringify(currentScopes.length ? currentScopes : SERVICE_SCOPES),
      existing.id
    );
    return { id: existing.id, token, userId };
  }
  db.prepare("UPDATE apiTokens SET revokedAt = ?, revokeReason = 'rotated' WHERE kind = 'service' AND name = ? AND revokedAt IS NULL").run(
    nowIso(),
    process.env.PMS_SERVICE_TOKEN ? 'env-service-token' : 'auto-service-token'
  );
  return issueToken({
    userId,
    name: process.env.PMS_SERVICE_TOKEN ? 'env-service-token' : 'auto-service-token',
    kind: 'service',
    scopes: SERVICE_SCOPES,
    token
  });
}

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
    token = `pms_svc_${randomToken(32)}`;
    source = 'generated';
    generated = true;
  }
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

/** Bearer 校验：返回 { tokenId, userId, kind, scopes }；无效/过期/吊销/停用一律 null。 */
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
  if (!row) return { error: 'TOKEN_INVALID' };
  if (row.revokedAt) return { error: 'TOKEN_REVOKED' };
  if (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()) return { error: 'TOKEN_EXPIRED' };
  if (!row.userStatus || !['active', 'service'].includes(row.userStatus)) return { error: 'TOKEN_USER_DISABLED' };
  // lastUsedAt 60s 节流，避免每个 Agent 请求都写库
  const last = row.lastUsedAt ? Date.parse(row.lastUsedAt) : 0;
  if (!last || Date.now() - last >= LAST_USED_THROTTLE_MS) {
    db.prepare('UPDATE apiTokens SET lastUsedAt = ? WHERE id = ?').run(nowIso(), row.id);
  }
  let scopes = [];
  try {
    scopes = JSON.parse(row.scopes || '[]');
  } catch {
    scopes = [];
  }
  return { tokenId: row.id, userId: row.userId, kind: row.kind, scopes };
}

/**
 * scope 路径映射白名单（N3）：未列出的路径默认拒绝。
 * 只映射契约 §5.7.1 已有的域；workspace 仅保留给 /api/workspaces。
 */
const PATH_DOMAIN = [
  [/^\/api\/projects(\/|$|\?)/, ['project']],
  [/^\/api\/tasks(\/|$|\?)/, ['project']],
  [/^\/api\/acceptances(\/|$|\?)/, ['project']],
  [/^\/api\/temp-tasks(\/|$|\?)/, ['project']],
  [/^\/api\/issues(\/|$|\?)/, ['issue']],
  [/^\/api\/requirements(\/|$|\?)/, ['requirement']],
  [/^\/api\/reviews(\/|$|\?)/, ['requirement']],
  [/^\/api\/software(\/|$|\?)/, ['software']],
  [/^\/api\/upgrade(\/|$|\?)/, ['software']],
  [/^\/api\/approvals(\/|$|\?)/, ['approvals']],
  [/^\/api\/approval-delegations(\/|$|\?)/, ['approvals']],
  [/^\/api\/daily-reports(\/|$|\?)/, ['daily']],
  [/^\/api\/reports(\/|$|\?)/, ['daily']],
  [/^\/api\/weekly-reports(\/|$|\?)/, ['weekly', 'daily']],
  [/^\/api\/work-items(\/|$|\?)/, ['project', 'workspace']],
  [/^\/api\/workbench(\/|$|\?)/, ['workspace', 'project']],
  [/^\/api\/entities(\/|$|\?)/, ['links', 'requirement', 'project', 'issue']],
  [/^\/api\/board(\/|$|\?)/, ['board', 'project']],
  [/^\/api\/workspaces(\/|$|\?)/, ['workspace']]
];

/** 令牌 scope 与 RBAC 取交集（B2）：Bearer 请求按域读/写收敛，越权 403 TOKEN_SCOPE_FORBIDDEN */
export function enforceTokenScopes(req, res, next) {
  if (req.authMode !== 'token') return next();
  const path = req.originalUrl.split('?')[0];
  const alwaysAllowed = [
    '/api/health',
    '/api/auth/me',
    '/api/session',
    '/api/session/inbox',
    '/api/menus',
    '/api/departments',
    '/api/members'
  ];
  if (alwaysAllowed.includes(path)) return next();
  if (path === '/api/auth/change-password' || path === '/api/auth/logout' || path.startsWith('/api/auth/tokens')) {
    return next(httpErrorForToken('令牌不能调用会话/令牌管理接口', 'TOKEN_NOT_ALLOWED'));
  }
  const scopes = Array.isArray(req.tokenScopes) ? req.tokenScopes : [];
  if (!scopes.length) return next(httpErrorForToken('令牌未授予任何作用域'));
  const hit = PATH_DOMAIN.find(([pattern]) => pattern.test(path));
  if (!hit) {
    return next(httpErrorForToken(`路径 ${path} 不在令牌作用域白名单`));
  }
  const domains = Array.isArray(hit[1]) ? hit[1] : [hit[1]];
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const allowed = domains.some(
    (domain) =>
      scopes.includes(`${domain}:write`) || (!write && scopes.includes(`${domain}:read`))
  );
  if (!allowed) {
    return next(
      httpErrorForToken(`令牌缺少 ${domains[0]}:${write ? 'write' : 'read'} 作用域`, 'TOKEN_SCOPE_FORBIDDEN')
    );
  }
  next();
}

function httpErrorForToken(message, code = 'TOKEN_SCOPE_FORBIDDEN') {
  return Object.assign(new Error(message), {
    status: 403,
    code,
    expose: true
  });
}

/**
 * 服务令牌只读（契约 §12 Q6）：`kind=service` 的令牌对所有写接口一律 403 TOKEN_READONLY。
 * 该判定必须在路由与 MCP 契约守卫之前，不能依赖 MCP 客户端自行拦截。
 */
export function enforceServiceTokenReadonly(req, res, next) {
  if (req.authMode !== 'token' || req.tokenKind !== 'service') return next();
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  next(httpErrorForToken('服务令牌为只读，不能调用写接口；写操作请使用每用户 pms_pat_ 令牌', 'TOKEN_READONLY'));
}

const ENTITY_PATHS = [
  ['projects', 'project'],
  ['issues', 'issue'],
  ['requirements', 'requirement'],
  ['tasks', 'task'],
  ['daily-reports', 'daily-report'],
  ['software', 'software']
];

/** 工作区审计串联：jobId 来自路径，artifactId 优先取响应里的首个产物。 */
function workspaceAuditTarget(req, payload) {
  const path = String(req.originalUrl || '').split('?')[0];
  const matched = path.match(/^\/api\/workspaces\/([^/]+)/);
  const record = payload && typeof payload === 'object' ? payload : {};
  let jobId = matched && matched[1] !== 'repositories' ? decodeURIComponent(matched[1]).slice(0, 80) : '';
  if (!jobId) {
    // create_workspace 的 jobKey 只在响应里，按响应回填以便串联
    const job = record.job && typeof record.job === 'object' ? record.job : {};
    const fromPayload = job.jobId ?? record.jobId;
    if (fromPayload !== undefined && fromPayload !== null && fromPayload !== '') {
      jobId = String(fromPayload).slice(0, 80);
    }
  }
  if (!jobId) return { jobId: '', artifactId: null };
  let artifactId = null;
  const attachments = Array.isArray(record.attachments) ? record.attachments : [];
  const first = attachments.find((item) => item && typeof item === 'object' && item.artifactId !== undefined);
  if (first) artifactId = Number(first.artifactId) || null;
  else if (record.artifactId !== undefined) artifactId = Number(record.artifactId) || null;
  return { jobId, artifactId };
}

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

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function auditStatus(httpStatus) {
  if (httpStatus === 401 || httpStatus === 403) return 'denied';
  if (httpStatus >= 400) return 'failed';
  return 'success';
}

/**
 * MCP 审计（B6）：
 * - 所有 Bearer 请求都落库（设备令牌 pmsd_/pmse_ 除外），缺失工具名记为 `http:<METHOD> <path>` 并告警；
 * - 写操作先插入审计行（失败即 500，fail-closed），响应结束后更新结果；
 * - 只读请求在响应结束后插入（fail-open）。
 */
export function mcpCallAudit(req, res, next) {
  const authorization = String(req.get('authorization') || '');
  const headerTool = String(req.get('x-pms-mcp-tool') || '').trim();
  const isBearer = /^bearer\s+/i.test(authorization);
  if (!isBearer && !headerTool) return next();
  // 设备令牌属于设备侧高频调用，只进 upgradeEvents，不写 MCP 工具调用审计
  if (/^bearer\s+pms[de]_/i.test(authorization)) return next();

  const path = String(req.originalUrl || '').split('?')[0];
  const method = req.method;
  const requestId = String(req.get('x-pms-mcp-request-id') || '').trim().slice(0, 80) || randomToken(8);
  const argsDigest = String(req.get('x-pms-mcp-args-digest') || '').trim().slice(0, 64) || digestArgs(req.body);
  // 审计字段不可伪造：toolName/argsDigest/requestId 必须由 MCP 服务端用共享密钥签名。
  // 验签失败不阻断业务，但审计工具名降级为 `http:METHOD path` 并告警，避免出现伪造的工具名。
  let toolName = `http:${method} ${path}`.slice(0, 80);
  if (headerTool) {
    const claimed = headerTool.slice(0, 80);
    const expected = auditSignature({ toolName: claimed, method, path, argsDigest, requestId });
    if (sameSignature(String(req.get('x-pms-mcp-audit-signature') || '').trim(), expected)) {
      toolName = claimed;
    } else {
      console.warn(`[mcp] 审计签名缺失或无效，按 ${toolName} 记录（声称工具 ${claimed}）`);
    }
  } else {
    console.warn(`[mcp] 工具调用缺少 x-pms-mcp-tool，按 ${toolName} 记录`);
  }
  const isWrite = WRITE_METHODS.has(method);
  const workspace = workspaceAuditTarget(req, null);
  const startedAt = process.hrtime.bigint();
  let auditId = null;
  let payload = null;
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    payload = body;
    return originalJson(body);
  };

  if (isWrite) {
    try {
      const inserted = db
        .prepare(
          `INSERT INTO mcpToolCalls
           (requestId, toolName, actor, actorType, actorUserId, tokenId, client, ip, argsDigest,
            entityType, entityId, jobId, artifactId, method, path, status, result, httpStatus, errorCode, durationMs, error, createdAt)
           VALUES (?, ?, '', '', NULL, NULL, ?, ?, ?, '', '', ?, NULL, ?, ?, 'pending', '', NULL, '', 0, '', ?)`
        )
        .run(
          requestId,
          toolName,
          String(req.get('x-pms-mcp-client') || req.get('user-agent') || '').slice(0, 120),
          String(req.ip || ''),
          argsDigest,
          workspace.jobId,
          method,
          path.slice(0, 200),
          nowIso()
        );
      auditId = Number(inserted.lastInsertRowid);
    } catch (error) {
      console.error('[mcp] 审计写入失败，写操作已拒绝：', error instanceof Error ? error.message : String(error));
      res.status(500).json({ message: '审计不可用，写操作已拒绝', code: 'AUDIT_UNAVAILABLE' });
      return;
    }
  }

  res.on('finish', () => {
    const durationMs = Number((process.hrtime.bigint() - startedAt) / 1_000_000n);
    const status = auditStatus(res.statusCode);
    const workspaceAfter = workspaceAuditTarget(req, payload);
    const entity = workspaceAfter.jobId
      ? workspaceAfter.artifactId
        ? { entityType: 'artifact', entityId: String(workspaceAfter.artifactId) }
        : { entityType: 'job', entityId: workspaceAfter.jobId }
      : detectEntity(req, payload);
    const errorCode = String(payload?.code || '').slice(0, 60);
    const resultText =
      status === 'success' ? 'success' : String(payload?.message || errorCode || `HTTP ${res.statusCode}`).slice(0, 200);
    const fields = [
      req.user?.name || 'anonymous',
      req.tokenId ? 'token' : req.authMode === 'header' ? 'header' : 'anonymous',
      req.user?.id ?? null,
      req.tokenId ?? null,
      String(req.get('x-pms-mcp-client') || req.get('user-agent') || '').slice(0, 120),
      String(req.ip || ''),
      argsDigest,
      entity.entityType,
      entity.entityId,
      workspaceAfter.jobId,
      workspaceAfter.artifactId,
      status,
      resultText,
      res.statusCode,
      errorCode,
      durationMs,
      status === 'success' ? '' : String(payload?.message || '').slice(0, 300)
    ];
    try {
      if (auditId) {
        db.prepare(
          `UPDATE mcpToolCalls SET actor = ?, actorType = ?, actorUserId = ?, tokenId = ?, client = ?, ip = ?,
             argsDigest = ?, entityType = ?, entityId = ?, jobId = ?, artifactId = ?, status = ?, result = ?,
             httpStatus = ?, errorCode = ?, durationMs = ?, error = ? WHERE id = ?`
        ).run(...fields, auditId);
      } else {
        db.prepare(
          `INSERT INTO mcpToolCalls
           (requestId, toolName, actor, actorType, actorUserId, tokenId, client, ip, argsDigest,
            entityType, entityId, jobId, artifactId, method, path, status, result, httpStatus, errorCode,
            durationMs, error, createdAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          requestId,
          toolName,
          ...fields.slice(0, 11),
          method,
          path.slice(0, 200),
          ...fields.slice(11),
          nowIso()
        );
      }
    } catch (auditError) {
      console.error('[mcp] 写入 mcpToolCalls 失败：', auditError instanceof Error ? auditError.message : String(auditError));
    }
  });

  next();
}

/** 审计与过期令牌清理：保留 180 天，随会话清理一起跑 */
export function cleanupMcpArtifacts() {
  const auditCutoff = new Date(Date.now() - AUDIT_RETENTION_DAYS * DAY_MS).toISOString();
  db.prepare('DELETE FROM mcpToolCalls WHERE createdAt < ?').run(auditCutoff);
  db.prepare(
    "DELETE FROM apiTokens WHERE revokedAt IS NOT NULL AND revokedAt < ?"
  ).run(new Date(Date.now() - 30 * DAY_MS).toISOString());
  try {
    db.prepare('DELETE FROM mcpIdempotency WHERE createdAt < ?').run(
      new Date(Date.now() - DAY_MS).toISOString()
    );
  } catch {
    /* 表可能尚未迁移 */
  }
}
