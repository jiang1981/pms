import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = '/workspace/pms-28ibeemc/s0-old';
const DATA = '/workspace/pms-28ibeemc/s1-runtime/data-old';
const PORT = 3319;
const BASE = `http://127.0.0.1:${PORT}`;
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const child = spawn(process.execPath, ['server/index.js'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    PMS_DATA_DIR: DATA,
    PMS_AUTH_MODE: 'session',
    PMS_TRUSTED_CIDRS: '',
    PMS_INITIAL_PASSWORD_MODE: 'random',
    PMS_APPROVAL_SCAN_MS: '3600000'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
child.stdout.resume();
child.stderr.resume();
const stop = async () => {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
};
try {
  for (let i = 0; i < 400; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch {}
    if (child.exitCode !== null) throw new Error('S0 服务提前退出');
    await sleep(150);
  }
  const adminTxt = fs.readFileSync(path.join(DATA, 'initial-credentials-admin.txt'), 'utf8');
  const username = /账号[：:]\s*(\S+)/.exec(adminTxt)[1];
  const initial = /初始密码[：:]\s*(\S+)/.exec(adminTxt)[1];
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
  const cockpit = rows.find((row) => row.key === 'team-cockpit');
  const board = rows.find((row) => row.key === 'project-board');
  const patched = await req('PATCH', `/api/system/menus/${cockpit.id}`, { label: '驾驶舱（旧库审计）' });
  if (patched.status !== 200) throw new Error(`旧菜单改名失败 ${patched.status} ${JSON.stringify(patched.json)}`);
  const patched2 = await req('PATCH', `/api/system/menus/${board.id}`, { label: '部门看板（旧库审计）', sortOrder: 99 });
  if (patched2.status !== 200) throw new Error(`旧菜单改排序失败 ${patched2.status}`);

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
    menuCount: menus.length,
    menuKeys: menus.map((m) => m.key),
    menus,
    roleMenuCount: roleMenus.length,
    roleMenus,
    audits
  };
  fs.writeFileSync('/workspace/pms-28ibeemc/s1-runtime/old-db-snapshot.json', JSON.stringify(snapshot, null, 2));
  fs.writeFileSync('/workspace/pms-28ibeemc/s1-runtime/passwords.json', JSON.stringify({ admin: password }, null, 2));
  console.log('old db seeded:', JSON.stringify({ menuCount: menus.length, roleMenuCount: roleMenus.length, audits: audits.length, cockpitId: cockpit.id, boardId: board.id }));
  console.log('old root keys:', menus.filter((m) => !m.parentKey).map((m) => `${m.key}:${m.sortOrder}`).join(','));
} finally {
  await stop();
}
process.exit(0);
