import { db } from './db.js';

/**
 * MCP 工具契约迁移（pms-mcp-tools-contract）：
 * - mcpIdempotency：写工具 Idempotency-Key 24h 去重与结果回放；
 * - schemaMeta mcp.tools。
 * 只增表/索引，幂等。
 */

export const MCP_TOOLS_SCHEMA_VERSIONS = {
  'mcp.tools': '2026.12.mcp.v1'
};

export function runMcpToolsMigrations() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcpIdempotency (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tokenId INTEGER NOT NULL,
      idemKey TEXT NOT NULL,
      toolName TEXT NOT NULL,
      digest TEXT NOT NULL,
      status INTEGER NOT NULL,
      payload TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_mcp_idempotency_key
      ON mcpIdempotency(tokenId, idemKey);
    CREATE INDEX IF NOT EXISTS idx_mcp_idempotency_created
      ON mcpIdempotency(createdAt);
  `);
  for (const [key, value] of Object.entries(MCP_TOOLS_SCHEMA_VERSIONS)) {
    db.prepare(
      `INSERT INTO schemaMeta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(key, value);
  }
}
