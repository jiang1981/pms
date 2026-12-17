import crypto from 'node:crypto';
import { db } from './db.js';

/**
 * MCP 工具契约守卫（pms-mcp-tools-contract §9）：
 * - 开关：PMS_MCP_TOOLS_V2（默认开）/ PMS_MCP_WRITE（默认开）；V2 关闭时只保留既有 4 个工具；
 * - 只认令牌身份：会话/header 身份带工具头一律 401；
 * - 写工具必须 confirm=true（x-pms-mcp-confirmed: true）并带 Idempotency-Key；
 * - update_* 带 x-pms-mcp-require-version: 1 时校验 expectedUpdatedAt 乐观锁；
 * - 令牌维度限流：读 60/分钟、写 10/分钟；
 * - 幂等结果 24h 回放，参数摘要不一致 409。
 * 审计由 mcpCallAudit 在更早的中间件中完成（写操作先落审计、失败即拒绝）。
 */

const LEGACY_TOOLS = new Set(['get_my_workspace', 'list_my_tasks', 'get_project', 'create_issue']);
const CONTRACT_VERSION = 'v2';
const IDEMPOTENCY_TTL_MS = 24 * 3600 * 1000;
const READ_LIMIT = 60;
const WRITE_LIMIT = 10;
const WINDOW_MS = 60 * 1000;
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const buckets = new Map();

function flag(name, fallback = true) {
  const value = process.env[name];
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'off', 'no'].includes(String(value).trim().toLowerCase());
}

function fail(res, status, code, message, extra = {}) {
  res.status(status).json({ message, code, ...extra });
}

function digestOf(tool, method, path, body) {
  try {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify({ tool, method, path, body: body ?? null }))
      .digest('hex');
  } catch {
    return '';
  }
}

function rateLimited(key, limit) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((stamp) => now - stamp < WINDOW_MS);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return true;
  }
  hits.push(now);
  buckets.set(key, hits);
  return false;
}

function parsePathEntity(path) {
  // 任务进度 /api/tasks/:id/progress、Issue 流转 /api/issues/:id/transition 同样需要乐观锁
  const matched = path.match(/^\/api\/(requirements|tasks|issues)\/(\d+)(?:\/(?:progress|transition))?$/);
  if (!matched) return null;
  return { table: matched[1], id: Number(matched[2]) };
}

function currentUpdatedAt(entity) {
  try {
    const row = db.prepare(`SELECT updatedAt FROM ${entity.table} WHERE id = ?`).get(entity.id);
    return row?.updatedAt || null;
  } catch {
    return null;
  }
}

export function mcpContractGuard(req, res, next) {
  const tool = String(req.get('x-pms-mcp-tool') || '').trim();
  if (!tool) return next();
  if (String(req.get('x-pms-mcp-contract') || '').trim() !== CONTRACT_VERSION) return next();

  // 只认每用户/服务令牌身份，不接受会话或 header 覆盖
  if (req.authMode !== 'token' || !req.tokenId) {
    return fail(res, 401, 'MCP_TOKEN_INVALID', 'MCP 工具只接受 Bearer 令牌身份，请使用 pms_pat_ 令牌');
  }

  if (!flag('PMS_MCP_TOOLS_V2', true) && !LEGACY_TOOLS.has(tool)) {
    return fail(res, 404, 'MCP_FEATURE_DISABLED', 'MCP 工具契约未启用（PMS_MCP_TOOLS_V2=0）');
  }

  const write = WRITE_METHODS.has(req.method);
  if (write && !flag('PMS_MCP_WRITE', true)) {
    return fail(res, 403, 'MCP_ACTION_FORBIDDEN', 'MCP 写工具未启用（PMS_MCP_WRITE=0）');
  }

  if (rateLimited(`${req.tokenId}:${write ? 'w' : 'r'}`, write ? WRITE_LIMIT : READ_LIMIT)) {
    return fail(res, 429, 'MCP_RATE_LIMITED', '工具调用过于频繁，请稍后重试');
  }

  if (!write) return next();

  if (String(req.get('x-pms-mcp-confirmed') || '').trim() !== 'true') {
    return fail(res, 400, 'MCP_CONFIRMATION_REQUIRED', '写工具必须显式传 confirm=true');
  }

  const idemKey = String(req.get('idempotency-key') || '').trim();
  if (idemKey.length < 8 || idemKey.length > 128) {
    return fail(res, 400, 'MCP_IDEMPOTENCY_KEY_REQUIRED', '写工具必须携带 8–128 位 Idempotency-Key');
  }

  const path = String(req.originalUrl || '').split('?')[0];
  const digest = digestOf(tool, req.method, path, req.body);
  let existing = null;
  try {
    existing = db
      .prepare('SELECT * FROM mcpIdempotency WHERE tokenId = ? AND idemKey = ?')
      .get(Number(req.tokenId), idemKey);
  } catch {
    existing = null;
  }
  if (existing) {
    if (existing.digest !== digest) {
      return fail(res, 409, 'MCP_IDEMPOTENCY_MISMATCH', '同一 Idempotency-Key 的参数不一致，请换新 key');
    }
    try {
      res.setHeader('idempotent-replayed', 'true');
      return res.status(Number(existing.status)).json(JSON.parse(existing.payload));
    } catch {
      return fail(res, 500, 'MCP_IDEMPOTENCY_CORRUPTED', '幂等结果损坏，请换新 Idempotency-Key 重试');
    }
  }

  // 乐观锁：仅 update_* 显式声明需要版本校验时启用
  if (String(req.get('x-pms-mcp-require-version') || '').trim() === '1') {
    const entity = parsePathEntity(path);
    if (!entity) {
      return fail(res, 400, 'MCP_VALIDATION_ERROR', '无法识别需要版本校验的实体路径');
    }
    const expected = String(req.body?.expectedUpdatedAt || '').trim();
    if (!expected) {
      return fail(res, 400, 'MCP_VALIDATION_ERROR', 'update_* 必须携带 expectedUpdatedAt');
    }
    const current = currentUpdatedAt(entity);
    if (!current) return fail(res, 404, 'MCP_NOT_FOUND', '目标不存在或不可见');
    if (current !== expected) {
      return fail(res, 409, 'MCP_CONFLICT', '目标已被他人更新，请重新读取后再提交', {
        currentUpdatedAt: current
      });
    }
  }

  const originalJson = res.json.bind(res);
  res.json = (payload) => {
    try {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const text = JSON.stringify(payload ?? null);
        if (text.length <= 256 * 1024) {
          db.prepare(
            `INSERT OR REPLACE INTO mcpIdempotency
             (tokenId, idemKey, toolName, digest, status, payload, createdAt)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).run(
            Number(req.tokenId),
            idemKey,
            tool,
            digest,
            res.statusCode,
            text,
            new Date().toISOString()
          );
          db.prepare('DELETE FROM mcpIdempotency WHERE createdAt < ?').run(
            new Date(Date.now() - IDEMPOTENCY_TTL_MS).toISOString()
          );
        }
      }
    } catch (error) {
      console.error('[mcp] 幂等结果写入失败：', error instanceof Error ? error.message : String(error));
    }
    return originalJson(payload);
  };

  next();
}
