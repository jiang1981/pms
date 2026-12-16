#!/usr/bin/env node
/**
 * MCP / Agent 令牌管理 CLI（P0a 补丁；界面留到 P1）。
 *
 *   node server/token-cli.js list
 *   node server/token-cli.js issue --user 陈晨 --name "Cursor Agent" [--expires 2027-06-30]
 *   node server/token-cli.js revoke --id 3
 *   node server/token-cli.js service
 *
 * 令牌明文只在 issue 时打印一次；库里只有 SHA-256。
 */
import { db } from './db.js';
import {
  SERVICE_ACTOR,
  SERVICE_TOKEN_FILE,
  ensureServiceToken,
  issueToken,
  listTokens,
  revokeToken
} from './mcp-auth.js';

function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item.startsWith('--')) {
      const key = item.slice(2);
      const next = argv[index + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        index += 1;
      } else {
        args[key] = true;
      }
    } else {
      args._.push(item);
    }
  }
  return args;
}

function findUser(value) {
  const input = String(value || '').trim();
  if (!input) return null;
  return db
    .prepare('SELECT id, name, username FROM systemUsers WHERE name = ? OR lower(username) = lower(?)')
    .get(input, input);
}

function printHelp() {
  console.log(`用法：
  node server/token-cli.js list
  node server/token-cli.js issue --user <姓名或登录名> [--name 标签] [--expires YYYY-MM-DD]
  node server/token-cli.js revoke --id <令牌ID>
  node server/token-cli.js service`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'help';

  if (command === 'list') {
    const rows = listTokens();
    if (!rows.length) {
      console.log('暂无令牌。');
      return;
    }
    for (const row of rows) {
      console.log(
        `#${row.id} ${row.kind} ${row.userName || '-'} ${row.name || ''} ` +
          `created=${row.createdAt} lastUsed=${row.lastUsedAt || '-'} ` +
          `expires=${row.expiresAt || '-'} ${row.revokedAt ? `revoked=${row.revokedAt}` : 'active'}`
      );
    }
    return;
  }

  if (command === 'issue') {
    const user = findUser(args.user);
    if (!user) {
      console.error(`找不到用户：${args.user || '（未指定 --user）'}`);
      process.exitCode = 1;
      return;
    }
    let expiresAt = null;
    if (args.expires && args.expires !== true) {
      const parsed = new Date(`${args.expires}T23:59:59.000Z`);
      if (Number.isNaN(parsed.getTime())) {
        console.error('--expires 需要 YYYY-MM-DD');
        process.exitCode = 1;
        return;
      }
      expiresAt = parsed.toISOString();
    }
    const issued = issueToken({
      userId: user.id,
      name: args.name === true ? '' : String(args.name || 'mcp-token'),
      kind: 'user',
      scopes: [],
      expiresAt
    });
    console.log(`已为 ${user.name}（${user.username || '-'}）签发令牌 #${issued.id}`);
    console.log(`PMS_MCP_TOKEN=${issued.token}`);
    console.log('令牌只显示一次，请立刻保存；丢失后请吊销并重新签发。');
    return;
  }

  if (command === 'revoke') {
    const id = Number(args.id);
    if (!Number.isInteger(id) || id <= 0) {
      console.error('请指定 --id');
      process.exitCode = 1;
      return;
    }
    revokeToken(id);
    console.log(`已吊销令牌 #${id}`);
    return;
  }

  if (command === 'service') {
    const service = ensureServiceToken();
    console.log(`服务身份：${SERVICE_ACTOR}，令牌文件：${SERVICE_TOKEN_FILE}`);
    console.log(`PMS_SERVICE_TOKEN=${service.token}`);
    return;
  }

  printHelp();
}

main();
