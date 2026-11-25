import { PmsConfigError } from './errors.js';

export interface PmsRuntimeConfig {
  baseUrl: string;
  actor: string;
  apiKey: string | null;
  timeoutMs: number;
}

/**
 * 身份只来自 MCP server 的进程环境，绝不接受工具参数传入的 actor。
 * - PMS_MCP_API_KEY + PMS_MCP_API_KEYS：API Key → 系统用户名的映射（推荐多用户网关模式）
 * - PMS_MCP_ACTOR：单用户 stdio 模式，直接把进程绑定到某个系统用户名
 * 无论哪种模式，最终都转换成后端现有的 `x-pms-user` 请求头。
 */
export function readConfig(env: NodeJS.ProcessEnv): PmsRuntimeConfig {
  const baseUrl = (env.PMS_API_BASE_URL || 'http://localhost:3001').replace(/\/+$/, '');
  const timeoutRaw = Number(env.PMS_MCP_TIMEOUT_MS || 15000);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 15000;

  const apiKey = (env.PMS_MCP_API_KEY || '').trim() || null;
  const keysRaw = (env.PMS_MCP_API_KEYS || '').trim();

  let mappedActor: string | null = null;
  if (keysRaw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(keysRaw);
    } catch {
      throw new PmsConfigError('PMS_MCP_API_KEYS 必须是 JSON 对象，例如 {"pms_key_x":"陈晨"}。');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new PmsConfigError('PMS_MCP_API_KEYS 必须是 JSON 对象。');
    }
    if (apiKey) {
      const candidate = (parsed as Record<string, unknown>)[apiKey];
      if (typeof candidate === 'string' && candidate.trim()) mappedActor = candidate.trim();
      else throw new PmsConfigError('PMS_MCP_API_KEY 未在 PMS_MCP_API_KEYS 中映射到任何系统用户。');
    }
  }

  const envActor = (env.PMS_MCP_ACTOR || '').trim();
  const actor = mappedActor || envActor;
  if (!actor) {
    throw new PmsConfigError(
      '未配置身份：请设置 PMS_MCP_ACTOR（单用户模式），或同时设置 PMS_MCP_API_KEY 与 PMS_MCP_API_KEYS（Key 映射模式）。'
    );
  }

  return { baseUrl, actor, apiKey, timeoutMs };
}
