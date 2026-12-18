import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * S3b / I5：部门负责人单一真相源（departments.managerId）迁移复验。
 * 场景：lead 无法匹配账号时拒绝启动；PMS_ORG_MIGRATION_LENIENT=1 降级为告警；
 *      回填后 lead 不被改写；二次启动幂等；schemaMeta 标记落盘。
 */
const ROOT = '/workspace/pms-28ibeemc/s32-test';
const SRC = '/workspace/pms-28ibeemc/s32-runtime/data-s10';
const DATA = '/workspace/pms-28ibeemc/s32-runtime/data-org';
const OUT = '/workspace/pms-28ibeemc/s32-runtime';
const PORT = 3369;
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(DATA, 'pms.db');

const results = [];
const check = (id, title, expected, actual, ok, note = '') => {
  results.push({ id, area: 'I5 组织迁移', title, expected, actual, status: ok ? 'PASS' : 'FAIL', note });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id} ${actual}`);
};
const dbAll = (sql, ...args) => {
  const db = new DatabaseSync(DB);
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
};
const dbRun = (sql, ...args) => {
  const db = new DatabaseSync(DB);
  try { db.exec('PRAGMA busy_timeout = 5000;'); return db.prepare(sql).run(...args); } finally { db.close(); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(DATA, { recursive: true, force: true });
fs.cpSync(SRC, DATA, { recursive: true });

let child = null;
let log = '';
function start(extraEnv = {}) {
  log = '';
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PMS_DATA_DIR: DATA,
      PMS_AUTH_MODE: 'session',
      PMS_TRUSTED_CIDRS: '',
      PMS_INITIAL_PASSWORD_MODE: 'random',
      PMS_APPROVAL_SCAN_MS: '3600000',
      ...extraEnv
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (buf) => { log += buf.toString(); });
  child.stderr.on('data', (buf) => { log += buf.toString(); });
}
async function waitHealth(ms = 30000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (child.exitCode !== null) return { ok: false, exit: child.exitCode };
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return { ok: true };
    } catch {}
    await sleep(200);
  }
  return { ok: false, exit: 'timeout' };
}
async function waitExit(ms = 30000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (child.exitCode !== null) return child.exitCode;
    await sleep(200);
  }
  return 'timeout';
}
async function stop() {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }
  child = null;
}

try {
  // 前置：确认基线已回填
  const baseline = dbAll('SELECT id, name, lead, managerId FROM departments ORDER BY id');
  dbRun("UPDATE departments SET managerId = NULL, lead = '查无此人' WHERE id = 1");
  dbRun('UPDATE departments SET managerId = NULL WHERE id = 2');

  // 1) 默认模式：lead 无法匹配 → 拒绝启动
  start();
  const failure = await waitExit();
  const afterFailure = dbAll('SELECT lead, managerId FROM departments WHERE id = 1')[0];
  check(
    'I5-1',
    'lead 无法匹配账号时拒绝启动',
    '进程退出码非 0，日志含「部门负责人迁移失败」，失败后 managerId 仍为空（事务回滚）',
    `exit=${failure} 日志命中=${/部门负责人迁移失败/.test(log)} managerId=${afterFailure.managerId ?? 'null'} lead=${afterFailure.lead}`,
    failure !== 0 && failure !== 'timeout' && /部门负责人迁移失败/.test(log) && !afterFailure.managerId
  );
  await stop();

  // 2) 降级：PMS_ORG_MIGRATION_LENIENT=1 启动成功，能匹配的部门照常回填，lead 不变
  start({ PMS_ORG_MIGRATION_LENIENT: '1' });
  const lenient = await waitHealth();
  const afterLenient = dbAll('SELECT id, lead, managerId FROM departments ORDER BY id');
  await stop();
  check(
    'I5-2',
    'LENIENT=1 降级为告警',
    '服务健康；工控室 managerId 仍空（lead=查无此人），综合室 managerId=12；两个部门的 lead 原值保留',
    `health=${lenient.ok} 工控=${afterLenient[0].managerId ?? 'null'}/${afterLenient[0].lead} 综合=${afterLenient[1].managerId ?? 'null'}/${afterLenient[1].lead}`,
    lenient.ok &&
      !afterLenient[0].managerId &&
      afterLenient[0].lead === '查无此人' &&
      Number(afterLenient[1].managerId) === 12 &&
      afterLenient[1].lead === baseline[1].lead
  );

  // 3) 修正 lead 后回填 + 二次启动幂等
  dbRun("UPDATE departments SET lead = '罗川' WHERE id = 1");
  start();
  const first = await waitHealth();
  const afterFirst = dbAll('SELECT lead, managerId FROM departments WHERE id = 1')[0];
  await stop();
  start();
  const second = await waitHealth();
  const afterSecond = dbAll('SELECT lead, managerId FROM departments WHERE id = 1')[0];
  const marker = dbAll("SELECT value FROM schemaMeta WHERE key = 'org.manager'")[0]?.value;
  await stop();
  check(
    'I5-3',
    '回填与幂等',
    'lead=罗川 回填 managerId=8，lead 不被改写；二次启动 managerId 不变；schemaMeta org.manager=2026.12.s3b',
    `首次 health=${first.ok} managerId=${afterFirst.managerId ?? 'null'} lead=${afterFirst.lead}；二次 health=${second.ok} managerId=${afterSecond.managerId ?? 'null'}；标记=${marker}`,
    first.ok &&
      second.ok &&
      Number(afterFirst.managerId) === 8 &&
      Number(afterSecond.managerId) === 8 &&
      afterFirst.lead === '罗川' &&
      afterSecond.lead === '罗川' &&
      marker === '2026.12.s3b'
  );

  fs.writeFileSync(`${OUT}/results-s32-org.json`, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
  const failed = results.filter((r) => r.status !== 'PASS').length;
  console.log(`S3 I5 组织迁移：${results.length - failed}/${results.length} 通过`);
  process.exitCode = failed ? 1 : 0;
} catch (error) {
  console.error('FATAL', error);
  await stop();
  process.exitCode = 1;
}
