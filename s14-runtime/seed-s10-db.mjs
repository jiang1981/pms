import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * 用 S1.0（8622f0e）代码生成一个「S1.0 已上线运行过」的库，供 S1.1 升级迁移复验。
 * - 启动两次：第一次落种子，第二次让 roleMenus 补授权收敛，接近真实已运行部署
 * - 管理员在 S1.0 里改过名/改过排序，用于验证升级不覆盖人工调整
 * - 产出 menus / roleMenus / audit 快照，供升级后 diff
 */
const ROOT = '/workspace/pms-28ibeemc/s10-test';
const DATA = '/workspace/pms-28ibeemc/s14-runtime/data-s10';
const OUT = '/workspace/pms-28ibeemc/s14-runtime';
const PORT = 3326;
const BASE = `http://127.0.0.1:${PORT}`;
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = null;
const env = {
  ...process.env,
  PORT: String(PORT),
  PMS_DATA_DIR: DATA,
  PMS_AUTH_MODE: 'session',
  PMS_TRUSTED_CIDRS: '',
  PMS_INITIAL_PASSWORD_MODE: 'random',
  PMS_APPROVAL_SCAN_MS: '3600000'
};
async function start() {
  child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.resume();
  child.stderr.resume();
  for (let i = 0; i < 400; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    if (child.exitCode !== null) throw new Error('S1.0 服务提前退出');
    await sleep(150);
  }
  throw new Error('等待 S1.0 服务启动超时');
}
async function stop() {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
  child = null;
}

const cookies = new Map();
let csrf = '';
const req = async (method, pathname, body) => {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  if (csrf && method !== 'GET') headers['x-pms-csrf'] = csrf;
  const r = await fetch(BASE + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const raw of r.headers.getSetCookie()) {
    const [pair] = raw.split(';');
    const i = pair.indexOf('=');
    if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
  }
  const c = cookies.get('pms_csrf');
  if (c) csrf = c;
  let json = null;
  try { json = await r.json(); } catch {}
  return { status: r.status, json };
};

try {
  await start();
  const adminTxt = fs.readFileSync(path.join(DATA, 'initial-credentials-admin.txt'), 'utf8');
  const username = /账号[：:]\s*(\S+)/.exec(adminTxt)[1];
  const initial = /初始密码[：:]\s*(\S+)/.exec(adminTxt)[1];
  const login = await req('POST', '/api/auth/login', { username, password: initial });
  if (login.status !== 200) throw new Error(`管理员登录失败 ${login.status} ${JSON.stringify(login.json)}`);
  let password = initial;
  if (login.json.user.mustChangePassword) {
    password = `${initial}z`;
    const ch = await req('POST', '/api/auth/change-password', { currentPassword: initial, newPassword: password });
    if (ch.status !== 200) throw new Error(`管理员改密失败 ${ch.status}`);
  }

  const menuList = await req('GET', '/api/system/menus');
  const rows = menuList.json.items;
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const pick = (key) => {
    const row = byKey.get(key);
    if (!row) throw new Error(`S1.0 库缺少菜单 ${key}`);
    return row;
  };

  // 前置校验：这确实是 S1.0 形态（问题在交付组、日报在报告组、经营 50 / 报告 60）
  const shape = ['issues', 'daily', 'software', 'upgrade-devices', 'reports', 'operations', 'notifications']
    .map((key) => `${key}:${pick(key).parentKey}:${pick(key).sortOrder}`)
    .join('|');
  if (pick('issues').parentKey !== 'delivery' || pick('daily').parentKey !== 'reports') {
    throw new Error(`不是 S1.0 菜单形态：${shape}`);
  }

  // 管理员改动 1：改名（升级不得覆盖）
  const rename = await req('PATCH', `/api/system/menus/${pick('daily').id}`, { label: '日报（管理员改名）' });
  if (rename.status !== 200) throw new Error(`改日报名称失败 ${rename.status} ${JSON.stringify(rename.json)}`);
  // 管理员改动 2：调排序（升级不得覆盖）
  const resort = await req('PATCH', `/api/system/menus/${pick('upgrade-devices').id}`, { sortOrder: 25 });
  if (resort.status !== 200) throw new Error(`改升级设备排序失败 ${resort.status} ${JSON.stringify(resort.json)}`);

  // 第二次启动：S1.0 已上线运行过一次，roleMenus 补授权收敛
  await stop();
  await start();

  const shot = (file, sql) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return db.prepare(sql).all(); } finally { db.close(); }
  };
  const dbFile = path.join(DATA, 'pms.db');
  const menus = shot(dbFile, 'SELECT id,key,parentKey,label,path,icon,groupKey,sortOrder,permissionKeys,permissionMode,visible FROM menus ORDER BY sortOrder,key');
  const roleMenus = shot(dbFile, 'SELECT rm.roleId,r.key AS roleKey,m.key AS menuKey FROM roleMenus rm JOIN menus m ON m.id=rm.menuId JOIN systemRoles r ON r.id=rm.roleId ORDER BY rm.roleId,m.key');
  const audits = shot(dbFile, "SELECT id,action,entityType,entityId,target FROM systemAuditLogs WHERE action='update_menu' ORDER BY id");
  const snapshot = {
    generatedAt: new Date().toISOString(),
    source: 'S1.0 8622f0e（已运行两次）',
    menuCount: menus.length,
    menus,
    roleMenuCount: roleMenus.length,
    roleMenus,
    audits
  };
  fs.writeFileSync(`${OUT}/s10-snapshot.json`, JSON.stringify(snapshot, null, 2));
  fs.writeFileSync(`${OUT}/passwords.json`, JSON.stringify({ admin: password }, null, 2));
  console.log('S1.0 db seeded:', JSON.stringify({ shape, menuCount: menus.length, roleMenuCount: roleMenus.length, audits: audits.length }));
  console.log('roots:', menus.filter((m) => !m.parentKey).map((m) => `${m.key}:${m.sortOrder}`).join(','));
} finally {
  await stop();
}
process.exit(0);
