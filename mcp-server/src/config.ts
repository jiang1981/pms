import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PmsConfigError } from './errors.js';

export interface PmsRuntimeConfig {
  baseUrl: string;
  token: string;
  timeoutMs: number;
}

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** 令牌文件候选：环境变量指定 → 当前工作目录 data/ → 仓库 data/ */
function tokenFileCandidates(env: NodeJS.ProcessEnv): string[] {
  const candidates: string[] = [];
  if (env.PMS_MCP_TOKEN_FILE) candidates.push(path.resolve(env.PMS_MCP_TOKEN_FILE));
  candidates.push(path.join(process.cwd(), 'data', 'mcp-service-token'));
  candidates.push(path.resolve(MODULE_DIR, '..', '..', 'data', 'mcp-service-token'));
  return Array.from(new Set(candidates));
}

function readTokenFile(env: NodeJS.ProcessEnv): string {
  for (const file of tokenFileCandidates(env)) {
    try {
      const value = fs.readFileSync(file, 'utf8').trim();
      if (value) return value;
    } catch {
      /* 继续尝试下一个候选路径 */
    }
  }
  return '';
}

/**
 * 身份只来自进程环境的 Bearer 令牌，工具参数不能指定/覆盖操作人。
 * - PMS_MCP_TOKEN：每用户令牌（推荐，权限与本人完全一致）
 * - PMS_SERVICE_TOKEN：服务令牌（自动化/CI，审计身份为 mcp-service）
 * - 都没配时读 data/mcp-service-token（后端首次启动自动生成，零配置可用）
 */
export function readConfig(env: NodeJS.ProcessEnv): PmsRuntimeConfig {
  const baseUrl = (env.PMS_API_BASE_URL || 'http://localhost:3001').replace(/\/+$/, '');
  const timeoutRaw = Number(env.PMS_MCP_TIMEOUT_MS || 15000);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 15000;

  const token = (env.PMS_MCP_TOKEN || '').trim() || (env.PMS_SERVICE_TOKEN || '').trim() || readTokenFile(env);
  if (!token) {
    throw new PmsConfigError(
      '未配置 Agent 令牌：设置 PMS_MCP_TOKEN（每用户令牌），或先启动 PMS 后端生成 data/mcp-service-token，' +
        '也可执行 node server/token-cli.js service 查看服务令牌。'
    );
  }

  return { baseUrl, token, timeoutMs };
}
