import { PmsHttpError, PmsUnreachableError } from './errors.js';
import type { PmsRuntimeConfig } from './config.js';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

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

export class PmsClient {
  private readonly config: PmsRuntimeConfig;

  constructor(config: PmsRuntimeConfig) {
    this.config = config;
  }

  get actor(): string {
    return this.config.actor;
  }

  async get<T = unknown>(path: string): Promise<T> {
    return this.request<T>('GET', path, undefined);
  }

  async post<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  async patch<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.request<T>('PATCH', path, body);
  }

  private async request<T>(method: HttpMethod, path: string, body: unknown): Promise<T> {
    const url = `${this.config.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-pms-user': encodeURIComponent(this.config.actor),
      'x-pms-mcp-client': 'pms-mcp-server/0.1.0'
    };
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
