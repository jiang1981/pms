import crypto from 'node:crypto';
import { db } from './db.js';
import { MEMBERS } from './domain.js';
import { menuTreeFor } from './menus.js';
import {
  hashPassword,
  passwordPolicyError,
  randomPassword,
  randomToken,
  sha256,
  verifyPassword
} from './password.js';
import { mergePermissions } from './rbac.js';
import { cleanupMcpArtifacts, resolveBearerToken, revokeUserTokens } from './mcp-auth.js';
import { httpError } from './validate.js';

export const SESSION_COOKIE = process.env.PMS_SESSION_COOKIE || 'pms_session';
export const CSRF_COOKIE = 'pms_csrf';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const IDLE_MS = 8 * HOUR;
const ABSOLUTE_MS = 7 * DAY;
const REMEMBER_IDLE_MS = 7 * DAY;
const REMEMBER_ABSOLUTE_MS = 30 * DAY;
const TOUCH_INTERVAL_MS = 60 * 1000;
const COOKIE_REFRESH_MS = 5 * 60 * 1000;
const LOCK_WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const MAX_ACCOUNT_FAILURES = 5;
const MAX_IP_FAILURES = 20;
const CLEANUP_AGE_MS = 7 * DAY;
const LOGIN_PATH = '/api/auth/login';
const LOGOUT_PATH = '/api/auth/logout';
const PASSWORD_PATHS = new Set(['/api/auth/me', '/api/auth/change-password', '/api/auth/logout', '/api/session']);

function authMode() {
  const mode = String(process.env.PMS_AUTH_MODE || 'dual').toLowerCase();
  return ['session', 'header', 'dual'].includes(mode) ? mode : 'dual';
}

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      cookies[name] = part.slice(index + 1).trim();
    }
  }
  return cookies;
}

function cookieAttributes(req, maxAgeSeconds, httpOnly) {
  const parts = ['Path=/', `Max-Age=${maxAgeSeconds}`, 'SameSite=Lax'];
  if (httpOnly) parts.unshift('HttpOnly');
  const forwarded = String(req.get('x-forwarded-proto') || '').toLowerCase();
  const secure =
    req.secure || forwarded === 'https' || String(process.env.PMS_COOKIE_SECURE || '').trim() === '1';
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function appendCookie(res, cookie) {
  const existing = res.getHeader('Set-Cookie');
  const list = existing ? (Array.isArray(existing) ? existing : [existing]) : [];
  list.push(cookie);
  res.setHeader('Set-Cookie', list);
}

function setSessionCookie(req, res, token, maxAgeSeconds) {
  appendCookie(
    res,
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${cookieAttributes(req, maxAgeSeconds, true)}`
  );
}

function clearSessionCookie(req, res) {
  appendCookie(res, `${SESSION_COOKIE}=; ${cookieAttributes(req, 0, true)}`);
}

function setCsrfCookie(req, res, token, maxAgeSeconds) {
  appendCookie(
    res,
    `${CSRF_COOKIE}=${encodeURIComponent(token)}; ${cookieAttributes(req, maxAgeSeconds, false)}`
  );
}

function clearCsrfCookie(req, res) {
  appendCookie(res, `${CSRF_COOKIE}=; ${cookieAttributes(req, 0, false)}`);
}

function normalizeIp(value) {
  return String(value || '')
    .replace(/^::ffff:/, '')
    .trim();
}

/** `PMS_TRUSTED_CIDRS` 只用于 dual/header 兜底：支持 IPv4 网段与 ::1 */
function ipInCidrs(ip, cidrs) {
  const address = normalizeIp(ip);
  for (const entry of String(cidrs || '').split(',')) {
    const cidr = entry.trim();
    if (!cidr) continue;
    const [network, bitsRaw] = cidr.split('/');
    const bits = Number(bitsRaw ?? (network.includes(':') ? 128 : 32));
    if (network === '::1') {
      if (address === '::1' || address === '0:0:0:0:0:0:0:1') return true;
      continue;
    }
    const toLong = (value) =>
      value.split('.').reduce((sum, part) => (sum << 8) + Number(part || 0), 0) >>> 0;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((toLong(address) & mask) === (toLong(network) & mask)) return true;
  }
  return false;
}

function isTrustedHeaderSource(req) {
  // B4：来源判定只信 socket 地址（不可伪造）；PMS_TRUSTED_CIDRS 显式空串表示禁用兜底
  const configured = process.env.PMS_TRUSTED_CIDRS;
  const cidrs = configured === undefined ? '127.0.0.1/32,::1/128' : String(configured).trim();
  if (!cidrs) return false;
  const address = req.socket?.remoteAddress || req.ip;
  return ipInCidrs(address, cidrs);
}

export function csrfTokenOf(req) {
  return parseCookies(req.get('cookie'))[CSRF_COOKIE] || '';
}

/** 会话/鉴权统一用户视图：带角色、数据范围与主部门名称（P0b） */
const USER_ROW_SQL = `SELECT u.*, r.key AS roleKey, r.label AS roleLabel, r.dataScope,
         r.permissions AS rolePermissions, d.name AS departmentName
  FROM systemUsers u
  JOIN systemRoles r ON r.id = u.roleId
  LEFT JOIN departments d ON d.id = u.departmentId`;

export function userRowById(id) {
  return db.prepare(`${USER_ROW_SQL} WHERE u.id = ?`).get(id);
}

export function userRowByName(name) {
  return db.prepare(`${USER_ROW_SQL} WHERE u.name = ?`).get(name);
}

function userRowByUsername(username) {
  return db.prepare(`${USER_ROW_SQL} WHERE lower(u.username) = lower(?)`).get(username);
}

/** 对外用户视图：不包含密码哈希与会话令牌 */
export function userPayload(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    username: row.username || '',
    roleKey: row.roleKey,
    roleLabel: row.roleLabel,
    dataScope: row.dataScope,
    permissions: mergePermissions(row.rolePermissions, row.extraPermissions),
    departmentId: row.departmentId ?? null,
    departmentName: row.departmentName ?? null,
    mustChangePassword: Boolean(row.mustChangePassword)
  };
}

export function menusFor(row) {
  return menuTreeFor(db, {
    roleId: row.roleId,
    roleKey: row.roleKey,
    permissions: mergePermissions(row.rolePermissions, row.extraPermissions)
  });
}

function nowIso() {
  return new Date().toISOString();
}

function createSession(req, row, remember) {
  const id = randomToken(32);
  const token = randomToken(32);
  const created = Date.now();
  const idleMs = remember ? REMEMBER_IDLE_MS : IDLE_MS;
  const absoluteMs = remember ? REMEMBER_ABSOLUTE_MS : ABSOLUTE_MS;
  const idleExpiresAt = new Date(created + idleMs).toISOString();
  const absoluteExpiresAt = new Date(created + absoluteMs).toISOString();
  db.prepare(
    `INSERT INTO authSessions (id, tokenHash, userId, createdAt, lastSeenAt, lastRenewedAt, idleExpiresAt, absoluteExpiresAt, ip, userAgent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    sha256(token),
    row.id,
    new Date(created).toISOString(),
    new Date(created).toISOString(),
    new Date(created).toISOString(),
    idleExpiresAt,
    absoluteExpiresAt,
    normalizeIp(req.ip),
    String(req.get('user-agent') || '').slice(0, 255)
  );
  return {
    id,
    token,
    remember: Boolean(remember),
    createdAt: new Date(created).toISOString(),
    idleExpiresAt,
    absoluteExpiresAt
  };
}

function loadSessionByToken(token) {
  const row = db
    .prepare(
      `SELECT s.id AS sessionId, s.tokenHash, s.createdAt AS sessionCreatedAt, s.lastSeenAt,
              s.lastRenewedAt, s.idleExpiresAt, s.absoluteExpiresAt, s.revokedAt, u.id AS id, u.status AS userStatus
       FROM authSessions s JOIN systemUsers u ON u.id = s.userId
       WHERE s.tokenHash = ?`
    )
    .get(sha256(token));
  if (!row) return { error: 'UNAUTHENTICATED' };
  if (row.revokedAt) return { error: 'SESSION_REVOKED' };
  const now = Date.now();
  if (now >= Date.parse(row.absoluteExpiresAt) || now >= Date.parse(row.idleExpiresAt)) {
    return { error: 'SESSION_EXPIRED' };
  }
  // 停用账号立即失效（B1）：已签发的 Cookie 不再可用
  if (row.userStatus !== 'active') return { error: 'UNAUTHENTICATED' };
  const user = userRowById(row.id);
  if (!user) return { error: 'UNAUTHENTICATED' };
  return { session: row, user };
}

function touchSession(req, res, session) {
  const now = Date.now();
  const absolute = Date.parse(session.absoluteExpiresAt);
  const isRemember = absolute - Date.parse(session.sessionCreatedAt) >= REMEMBER_ABSOLUTE_MS;
  const idleMs = isRemember ? REMEMBER_IDLE_MS : IDLE_MS;
  const nextIdle = Math.min(now + idleMs, absolute);
  const lastSeen = Date.parse(session.lastSeenAt) || 0;
  // lastSeenAt 只做活跃节流；Cookie 续期用独立的 lastRenewedAt（R-I3），
  // 否则持续活跃时 now-lastSeen 永远小于 5 分钟，Cookie 不续期，8 小时后被整体登出。
  const lastRenewed = Date.parse(session.lastRenewedAt) || 0;
  const renewDue = now - lastRenewed >= COOKIE_REFRESH_MS;
  if (now - lastSeen >= TOUCH_INTERVAL_MS || renewDue) {
    db.prepare(
      'UPDATE authSessions SET lastSeenAt = ?, idleExpiresAt = ?, lastRenewedAt = ? WHERE id = ?'
    ).run(
      new Date(now).toISOString(),
      new Date(nextIdle).toISOString(),
      renewDue ? new Date(now).toISOString() : session.lastRenewedAt || '',
      session.sessionId
    );
    session.lastSeenAt = new Date(now).toISOString();
    session.idleExpiresAt = new Date(nextIdle).toISOString();
    if (renewDue) session.lastRenewedAt = new Date(now).toISOString();
  }
  if (renewDue) {
    const cookies = parseCookies(req.get('cookie'));
    const maxAge = Math.max(1, Math.floor((nextIdle - now) / 1000));
    if (cookies[SESSION_COOKIE]) {
      setSessionCookie(req, res, cookies[SESSION_COOKIE], maxAge);
    }
    // CSRF Cookie 与会话同寿命（F1）：续期会话时同步续期 CSRF，避免 8 小时后写操作永久 403
    const csrf = cookies[CSRF_COOKIE] || csrfForSession(session);
    setCsrfCookie(req, res, csrf, maxAge);
  }
}

/** 派生稳定的 CSRF 令牌：同一会话多标签页/并发补发拿到同一个值，避免互相覆盖（R-I1） */
function csrfForSession(session) {
  if (!session?.tokenHash) return randomToken(32);
  return crypto.createHash('sha256').update(`${session.tokenHash}|csrf`).digest('base64url').slice(0, 43);
}

/** 确保当前会话的 CSRF Cookie 存在且与会话同寿命；返回可用的 CSRF 令牌 */
export function ensureCsrfCookie(req, res, session) {
  const cookies = parseCookies(req.get('cookie'));
  const existing = cookies[CSRF_COOKIE] || '';
  const token = existing || csrfForSession(session);
  const idle = session?.idleExpiresAt ? Date.parse(session.idleExpiresAt) : Date.now() + IDLE_MS;
  const maxAge = Math.max(60, Math.floor((idle - Date.now()) / 1000));
  setCsrfCookie(req, res, token, maxAge);
  return token;
}

export function revokeSession(sessionId) {
  db.prepare('UPDATE authSessions SET revokedAt = ? WHERE id = ? AND revokedAt IS NULL').run(
    nowIso(),
    sessionId
  );
}

export function revokeUserSessions(userId, exceptSessionId) {
  db.prepare(
    `UPDATE authSessions SET revokedAt = ?
     WHERE userId = ? AND revokedAt IS NULL AND (? IS NULL OR id <> ?)`
  ).run(nowIso(), userId, exceptSessionId ?? null, exceptSessionId ?? null);
}

function recordAttempt(username, ip, success, reason) {
  db.prepare(
    'INSERT INTO loginAttempts (username, ip, success, reason, createdAt) VALUES (?, ?, ?, ?, ?)'
  ).run(String(username || '').toLowerCase(), normalizeIp(ip), success ? 1 : 0, reason, nowIso());
}

function recentFailures({ username, ip }) {
  const cutoff = new Date(Date.now() - LOCK_WINDOW_MS).toISOString();
  const key = String(username || '').toLowerCase();
  const address = normalizeIp(ip);
  // 只统计该「账号+来源」在上一次成功登录之后的失败，成功登录即清零窗口（I2）
  return db
    .prepare(
      `SELECT COUNT(*) AS count FROM loginAttempts
       WHERE username = ? AND ip = ? AND success = 0 AND createdAt >= ?
         AND createdAt > COALESCE(
           (SELECT MAX(createdAt) FROM loginAttempts WHERE username = ? AND ip = ? AND success = 1),
           '1970-01-01T00:00:00.000Z')`
    )
    .get(key, address, cutoff, key, address).count;
}

function countIpFailures(ip) {
  const cutoff = new Date(Date.now() - LOCK_WINDOW_MS).toISOString();
  return db
    .prepare('SELECT COUNT(*) AS count FROM loginAttempts WHERE ip = ? AND success = 0 AND createdAt >= ?')
    .get(normalizeIp(ip), cutoff).count;
}

function assertIpNotThrottled(ip) {
  if (countIpFailures(ip) < MAX_IP_FAILURES) return;
  throw httpError(429, '尝试次数过多，请稍后再试', {
    code: 'TOO_MANY_ATTEMPTS',
    headers: { 'Retry-After': '900' }
  });
}

let dummyPasswordHash = null;
/** 未知账号也做一次等价 scrypt，抹平响应时间差（I3 防枚举） */
function dummyHash() {
  if (!dummyPasswordHash) dummyPasswordHash = hashPassword(randomToken(16));
  return dummyPasswordHash;
}

function accountLockedError() {
  const retryAfter = Math.ceil(LOCK_MS / 1000);
  return httpError(423, '登录尝试过多，请稍后再试', {
    code: 'ACCOUNT_LOCKED',
    details: { retryAfter },
    headers: { 'Retry-After': String(retryAfter) }
  });
}

export function login({ username, password, remember, req }) {
  const rawUsername = String(username || '').trim();
  const key = rawUsername.toLowerCase();
  const ip = normalizeIp(req.ip);
  assertIpNotThrottled(ip);

  // 账号+来源 5 次失败锁定 15 分钟；未知账号同样计数并返回 423，避免定向 DoS 与账号枚举
  if (recentFailures({ username: key, ip }) >= MAX_ACCOUNT_FAILURES) {
    recordAttempt(rawUsername, ip, false, 'locked');
    throw accountLockedError();
  }

  const account = userRowByUsername(rawUsername);
  const storedHash =
    account?.passwordHash && account.passwordHash.startsWith('scrypt$') ? account.passwordHash : dummyHash();
  const matched = verifyPassword(String(password ?? ''), storedHash);
  const verified = Boolean(account?.passwordHash) && matched;

  if (!verified) {
    recordAttempt(rawUsername, ip, false, account ? 'bad_password' : 'unknown_user');
    if (account) {
      db.prepare('UPDATE systemUsers SET failedLoginCount = failedLoginCount + 1, updatedAt = ? WHERE id = ?').run(
        nowIso(),
        account.id
      );
    }
    if (recentFailures({ username: key, ip }) >= MAX_ACCOUNT_FAILURES) throw accountLockedError();
    throw httpError(401, '用户名或密码错误', { code: 'INVALID_CREDENTIALS' });
  }

  if (account.status !== 'active') {
    recordAttempt(rawUsername, ip, false, account.status === 'service' ? 'service_account' : 'disabled');
    // D4：停用账号按契约返回 403 ACCOUNT_DISABLED，便于前端给出明确提示
    throw httpError(403, '账号已停用，请联系系统管理员', { code: 'ACCOUNT_DISABLED' });
  }

  db.prepare(
    'UPDATE systemUsers SET failedLoginCount = 0, lockedUntil = NULL, lastLoginAt = ?, updatedAt = ? WHERE id = ?'
  ).run(nowIso(), nowIso(), account.id);
  recordAttempt(rawUsername, ip, true, 'ok');

  const session = createSession(req, account, remember);
  const fresh = userRowById(account.id);
  return { session, user: fresh };
}

export function startSession(req, res, { session, user }) {
  const maxAge = Math.floor((Date.parse(session.idleExpiresAt) - Date.now()) / 1000);
  setSessionCookie(req, res, session.token, maxAge);
  const csrfToken = randomToken(32);
  setCsrfCookie(req, res, csrfToken, maxAge);
  res.setHeader('Cache-Control', 'no-store');
  return {
    user: userPayload(user),
    session: {
      expiresAt: session.absoluteExpiresAt,
      idleExpiresAt: session.idleExpiresAt,
      csrfToken
    },
    menus: menusFor(user),
    workspace: null
  };
}

export function endSession(req, res) {
  const cookies = parseCookies(req.get('cookie'));
  const token = cookies[SESSION_COOKIE];
  if (token) {
    const row = db.prepare('SELECT id FROM authSessions WHERE tokenHash = ?').get(sha256(token));
    if (row) revokeSession(row.id);
  }
  clearSessionCookie(req, res);
  clearCsrfCookie(req, res);
  res.setHeader('Cache-Control', 'no-store');
}

export function changePasswordForUser(row, { currentPassword, newPassword, req, res, sessionId }) {
  // 调用改密的身份只能来自浏览器会话，令牌不得换出 Cookie 会话（B2）
  if (req?.authMode === 'token') {
    throw httpError(403, '令牌不能调用改密接口', { code: 'TOKEN_NOT_ALLOWED' });
  }
  if (!row.passwordHash || !verifyPassword(currentPassword, row.passwordHash)) {
    throw httpError(401, '当前密码不正确', { code: 'INVALID_CREDENTIALS' });
  }
  if (String(currentPassword) === String(newPassword)) {
    throw httpError(400, '新密码不能与当前密码相同', { code: 'PASSWORD_POLICY_VIOLATION', field: 'newPassword' });
  }
  const policyError = passwordPolicyError(newPassword, { username: row.username, name: row.name });
  if (policyError) {
    throw httpError(400, policyError, { code: 'PASSWORD_POLICY_VIOLATION', field: 'newPassword' });
  }
  const now = nowIso();
  // B1：改密与撤销会话/令牌在同一事务，避免"密码已改但旧会话仍可用"的中间态
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(
      `UPDATE systemUsers SET passwordHash = ?, passwordUpdatedAt = ?, mustChangePassword = 0,
         failedLoginCount = 0, lockedUntil = NULL, updatedAt = ? WHERE id = ?`
    ).run(hashPassword(newPassword), now, now, row.id);
    revokeUserSessions(row.id, sessionId ?? null);
    // 改密后旧令牌必须失效（契约 §5.7.4）
    revokeUserTokens(row.id, { by: row.name, reason: 'password_changed' });
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }

  // 轮换当前会话：旧令牌立即失效，避免改密前的 Cookie 继续可用
  const fresh = createSession(req, row, false);
  if (sessionId) {
    db.prepare('UPDATE authSessions SET revokedAt = ? WHERE id = ?').run(now, sessionId);
  }
  const maxAge = Math.floor((Date.parse(fresh.idleExpiresAt) - Date.now()) / 1000);
  setSessionCookie(req, res, fresh.token, maxAge);
  const csrfToken = randomToken(32);
  setCsrfCookie(req, res, csrfToken, maxAge);
  return {
    user: userPayload(userRowById(row.id)),
    session: {
      expiresAt: fresh.absoluteExpiresAt,
      idleExpiresAt: fresh.idleExpiresAt,
      csrfToken
    }
  };
}

/** 用户管理新建账号：生成登录名与一次性初始密码，首次登录强制改密 */
export function provisionAccount({ name, employeeId }) {
  const base = String(employeeId || name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
  let username = base || `user-${randomToken(4)}`;
  const exists = db.prepare('SELECT id FROM systemUsers WHERE username = ?').get(username);
  if (exists) username = `${base}-${randomToken(3)}`;
  const password = randomPassword(16);
  return { username, password, passwordHash: hashPassword(password) };
}

function loadAuthContext(req, res) {
  const cookies = parseCookies(req.get('cookie'));
  const token = cookies[SESSION_COOKIE];
  const mode = authMode();
  let sessionError = null;

  // Bearer（MCP/脚本）优先于 Cookie：工具调用只认令牌绑定的身份，不接受任何显示名覆盖
  const authorization = String(req.get('authorization') || '');
  // P5b 设备令牌不走会话/API 令牌解析，由设备鉴权中间件单独校验
  if (/^bearer\s+/i.test(authorization)) {
    const deviceBearer = authorization.replace(/^bearer\s+/i, '').trim();
    if (/^pms[de]_/i.test(deviceBearer)) {
      req.authMode = 'device';
      req.deviceToken = deviceBearer;
      return;
    }
  }
  if (mode !== 'header' && /^bearer\s+/i.test(authorization)) {
    const bearer = authorization.replace(/^bearer\s+/i, '').trim();
    const resolved = resolveBearerToken(bearer);
    if (!resolved || resolved.error) {
      const code = resolved?.error || 'TOKEN_INVALID';
      const message =
        code === 'TOKEN_EXPIRED'
          ? 'API 令牌已过期，请轮换或重新签发'
          : code === 'TOKEN_REVOKED'
            ? 'API 令牌已吊销，请重新签发'
            : code === 'TOKEN_USER_DISABLED'
              ? 'API 令牌绑定的账号已停用'
              : 'API 令牌无效，请重新签发';
      throw httpError(401, message, { code });
    }
    const user = userRowById(resolved.userId);
    if (!user || !['active', 'service'].includes(user.status)) {
      throw httpError(401, 'API 令牌绑定的账号已停用', { code: 'TOKEN_USER_DISABLED' });
    }
    req.user = user;
    req.session = null;
    req.tokenId = resolved.tokenId;
    req.tokenKind = resolved.kind === 'service' ? 'service' : 'user';
    req.tokenScopes = resolved.scopes;
    req.authMode = 'token';
    return;
  }

  if (token && mode !== 'header') {
    const result = loadSessionByToken(token);
    if (result.user) {
      req.user = result.user;
      req.session = result.session;
      req.authMode = 'session';
      touchSession(req, res, result.session);
      return;
    }
    sessionError = result.error;
  }

  const headerAllowed =
    (mode === 'header' || (mode === 'dual' && String(process.env.PMS_ALLOW_HEADER_AUTH || '0') === '1')) &&
    isTrustedHeaderSource(req);
  if (headerAllowed) {
    const raw = String(req.get('x-pms-user') || '').trim();
    let name = '';
    try {
      name = decodeURIComponent(raw);
    } catch {
      name = raw;
    }
    if (name) {
      const user = userRowByName(name);
      if (!user || user.status !== 'active') {
        throw httpError(401, '身份无效', { code: 'UNAUTHENTICATED' });
      }
      req.user = user;
      req.session = null;
      req.authMode = 'header';
      console.warn(`[auth] header 兜底登录：${name} from ${normalizeIp(req.ip)}`);
      return;
    }
  }

  req.authMode = null;
  req.authError = sessionError;
}

/** 请求上下文：会话优先，dual/header 模式下允许受限 header 兜底 */
export function authContext(req, res, next) {
  try {
    loadAuthContext(req, res);
    if (req.user) {
      req.actorName = req.user.name;
      req.actor = actorViewFromRow(req.user);
    }
    next();
  } catch (error) {
    next(error);
  }
}

const MEMBER_COLORS = new Map(MEMBERS.map((member) => [member.name, member.color]));

function actorViewFromRow(row) {
  return {
    name: row.name,
    color: MEMBER_COLORS.get(row.name) || '#3c8a71',
    roleKey: row.roleKey,
    roleLabel: row.roleLabel,
    dataScope: row.dataScope,
    departmentId: row.departmentId ?? null,
    departmentName: row.departmentName ?? null,
    permissions: mergePermissions(row.rolePermissions, row.extraPermissions),
    accountStatus: row.status || 'active'
  };
}

const DEVICE_SIDE_PATHS = [
  /^\/api\/upgrade\/check$/,
  /^\/api\/upgrade\/download\/\d+$/,
  /^\/api\/upgrade\/heartbeat$/,
  /^\/api\/upgrade\/deployments\/\d+\/result$/,
  /^\/api\/upgrade\/token\/rotate$/
];

export function requireSession(req, res, next) {
  const path = req.originalUrl.split('?')[0];
  if (path === '/api/health' || path === LOGIN_PATH || path === LOGOUT_PATH) return next();
  // 设备侧 enroll 只需 enrollment token，不要求浏览器会话
  if (path === '/api/upgrade/enroll') return next();
  if (req.authMode === 'device') {
    if (DEVICE_SIDE_PATHS.some((pattern) => pattern.test(path))) return next();
    return next(httpError(401, '设备令牌不能调用管理接口', { code: 'DEVICE_TOKEN_INVALID' }));
  }
  if (req.user) return next();
  const code = req.authError || 'UNAUTHENTICATED';
  const message =
    code === 'SESSION_EXPIRED'
      ? '会话已过期，请重新登录'
      : code === 'SESSION_REVOKED'
        ? '会话已失效，请重新登录'
        : '请先登录';
  next(httpError(401, message, { code }));
}

export function requireCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // Bearer 令牌不是浏览器环境凭据（无自动携带 Cookie），不适用双提交 CSRF
  if (req.authMode === 'token' || /^bearer\s+/i.test(String(req.get('authorization') || ''))) return next();
  const path = req.originalUrl.split('?')[0];
  if (path === LOGIN_PATH) return next();
  // 设备 enroll 以一次性 enrollment token 作为凭据，不依赖浏览器 Cookie
  if (path === '/api/upgrade/enroll') return next();
  if (path === LOGOUT_PATH && !req.user) return next();

  const site = String(req.get('sec-fetch-site') || '').toLowerCase();
  if (site === 'cross-site') {
    return next(httpError(403, '跨站请求已被拒绝', { code: 'CSRF_FAILED' }));
  }
  const origin = req.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (originHost !== req.get('host')) {
        return next(httpError(403, '请求来源校验失败', { code: 'CSRF_FAILED' }));
      }
    } catch {
      return next(httpError(403, '请求来源校验失败', { code: 'CSRF_FAILED' }));
    }
  }

  const cookies = parseCookies(req.get('cookie'));
  const cookieToken = cookies[CSRF_COOKIE] || '';
  const headerToken = String(req.get('x-pms-csrf') || '');
  const valid =
    cookieToken.length > 0 &&
    headerToken.length > 0 &&
    cookieToken.length === headerToken.length &&
    crypto.timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken));
  if (!valid) {
    return next(httpError(403, 'CSRF 校验失败，请刷新页面后重试', { code: 'CSRF_FAILED' }));
  }
  next();
}

export function requirePasswordChanged(req, res, next) {
  if (!req.user?.mustChangePassword) return next();
  const path = req.originalUrl.split('?')[0];
  if (PASSWORD_PATHS.has(path)) return next();
  next(httpError(403, '首次登录请先修改密码', { code: 'PASSWORD_CHANGE_REQUIRED' }));
}

/** 每小时清理过期会话与撤销超过 7 天的记录，避免会话表无限增长 */
export function startSessionCleanup() {
  const run = () => {
    const now = new Date().toISOString();
    const stale = new Date(Date.now() - CLEANUP_AGE_MS).toISOString();
    db.prepare('DELETE FROM authSessions WHERE absoluteExpiresAt < ? OR (revokedAt IS NOT NULL AND revokedAt < ?)').run(
      now,
      stale
    );
    const attemptCutoff = new Date(Date.now() - 30 * DAY).toISOString();
    db.prepare('DELETE FROM loginAttempts WHERE createdAt < ?').run(attemptCutoff);
    cleanupMcpArtifacts();
  };
  run();
  const timer = setInterval(run, HOUR);
  timer.unref?.();
}
