import crypto from 'node:crypto';
import { PmsHttpError, PmsUnreachableError } from './errors.js';
import type { PmsRuntimeConfig } from './config.js';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface PmsRequestOptions {
  tool?: string;
  /** 写工具确认标记（服务端要求 x-pms-mcp-confirmed: true） */
  confirmed?: boolean;
  /** 写工具幂等键（24h 回放） */
  idempotencyKey?: string;
  /** update_* 乐观锁：服务端校验 expectedUpdatedAt */
  requireVersion?: boolean;
}

function payloadMessage(payload: unknown, fallback: string): string {
  if (typeof payload === 'string' && payload.trim()) return payload.trim();
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of ['message', 'error', 'hint']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return fallback;
}

function digest(value: unknown): string {
  try {
    return crypto.createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex').slice(0, 32);
  } catch {
    return '';
  }
}

/** 与服务端 mcp-auth.auditSignature 保持一致：toolName\nmethod\npath\nargsDigest\nrequestId */
function auditSignature(
  secret: string,
  toolName: string,
  method: HttpMethod,
  pathname: string,
  argsDigest: string,
  requestId: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update([toolName, method, pathname, argsDigest, requestId].join('\n'))
    .digest('hex');
}

/**
 * PMS HTTP 客户端：只走 API，不直连数据库。
 * 身份固定为 Bearer 令牌（服务端解析为对应用户），并附带 MCP 工具名与参数摘要，
 * 由服务端写入 mcpToolCalls 审计。
 */
export class PmsClient {
  private readonly config: PmsRuntimeConfig;
  private actorCache: string | null = null;

  constructor(config: PmsRuntimeConfig) {
    this.config = config;
  }

  /** 审计身份以服务端会话为准，不依赖本地配置的显示名。 */
  async actorName(): Promise<string> {
    if (this.actorCache) return this.actorCache;
    const session = await this.get<Record<string, unknown>>('/api/session', 'resolve_identity');
    const actor = session?.actor as Record<string, unknown> | undefined;
    const name = typeof actor?.name === 'string' ? actor.name : '';
    this.actorCache = name || 'unknown';
    return this.actorCache;
  }

  async get<T = unknown>(path: string, tool = ''): Promise<T> {
    return this.send<T>('GET', path, undefined, { tool });
  }

  async post<T = unknown>(path: string, body: unknown, options: string | PmsRequestOptions = {}): Promise<T> {
    const opts = typeof options === 'string' ? { tool: options } : options;
    return this.send<T>('POST', path, body, opts);
  }

  async patch<T = unknown>(path: string, body: unknown, options: string | PmsRequestOptions = {}): Promise<T> {
    const opts = typeof options === 'string' ? { tool: options } : options;
    return this.send<T>('PATCH', path, body, opts);
  }

  async delete<T = unknown>(path: string, options: string | PmsRequestOptions = {}): Promise<T> {
    const opts = typeof options === 'string' ? { tool: options } : options;
    return this.send<T>('DELETE', path, undefined, opts);
  }

  async send<T = unknown>(
    method: HttpMethod,
    path: string,
    body: unknown,
    options: PmsRequestOptions = {}
  ): Promise<T> {
    const tool = options.tool || '';
    const url = `${this.config.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${this.config.token}`,
      'x-pms-mcp-client': 'pms-mcp-server/0.2.0'
    };
    if (tool) {
      const requestId = crypto.randomUUID();
      const argsDigest = digest(body ?? { path });
      headers['x-pms-mcp-tool'] = tool;
      headers['x-pms-mcp-request-id'] = requestId;
      headers['x-pms-mcp-args-digest'] = argsDigest;
      // 审计字段签名：服务端验签失败会把工具名降级为 http:METHOD 并告警
      if (this.config.auditSecret) {
        headers['x-pms-mcp-audit-signature'] = auditSignature(
          this.config.auditSecret,
          tool,
          method,
          path.split('?')[0] ?? path,
          argsDigest,
          requestId
        );
      }
      // V2 关闭时回到旧工具通道：不声明契约头，服务端不做写确认/幂等校验
      if (this.config.toolsV2) headers['x-pms-mcp-contract'] = 'v2';
    }
    if (options.confirmed) headers['x-pms-mcp-confirmed'] = 'true';
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    if (options.requireVersion) headers['x-pms-mcp-require-version'] = '1';
    if (body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this.config.timeoutMs) };
      if (body !== undefined) init.body = JSON.stringify(body);
      response = await fetch(url, init);
    } catch (error) {
      throw new PmsUnreachableError(
        `请求 PMS 失败：${method} ${url} - ${error instanceof Error ? error.message : String(error)}`
      );
    }

    const raw = await response.text();
    let payload: unknown = null;
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = raw;
      }
    }

    if (!response.ok) {
      const message = payloadMessage(payload, `HTTP ${response.status} ${response.statusText}`);
      throw new PmsHttpError(response.status, payload, message);
    }

    return payload as T;
  }
}

export function queryString(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}
