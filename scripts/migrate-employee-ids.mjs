import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const dbPath = path.join(rootDir, 'data', 'pms.db');
const backupDir = path.join(rootDir, 'data', 'backups');

// 花名册姓名 → 姓名拼音全拼、小写、无分隔
const PINYIN_BY_NAME = {
  陈晨: 'chenchen',
  林一: 'linyi',
  周扬: 'zhouyang',
  沈悦: 'shenyue',
  顾行: 'guxing',
  苏禾: 'suhe',
  岑野: 'cenye',
  罗川: 'luochuan',
  谭静: 'tanjing',
  吴畏: 'wuwei',
  邹楠: 'zounan',
  邵宁: 'shaoning'
};

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');

function pad(value) {
  return String(value).padStart(2, '0');
}

function backupDatabase() {
  fs.mkdirSync(backupDir, { recursive: true });
  const now = new Date();
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let target = path.join(backupDir, `pms-before-employee-id-migration-${stamp}.db`);
  let suffix = 1;
  while (fs.existsSync(target)) {
    target = path.join(backupDir, `pms-before-employee-id-migration-${stamp}-${suffix}.db`);
    suffix += 1;
  }
  db.exec(`VACUUM INTO '${target.replace(/\\/g, '/').replace(/'/g, "''")}'`);
  return target;
}

const columns = db.prepare('PRAGMA table_info(systemUsers)').all();
const hasUserId = columns.some((column) => column.name === 'userId');
const users = db
  .prepare('SELECT id, name, employeeId FROM systemUsers ORDER BY id')
  .all();

const backupPath = backupDatabase();
console.log(`数据库已备份：${path.relative(rootDir, backupPath)}`);
console.log(`systemUsers.userId 列：${hasUserId ? '已存在（本次不改动）' : '不存在（本次不新增）'}`);

// 先占用未映射用户现有的账号，避免新值与其冲突
const used = new Set(
  users
    .filter((user) => !PINYIN_BY_NAME[user.name])
    .map((user) => user.employeeId)
    .filter(Boolean)
);

const plans = [];
const unmapped = [];
for (const user of users) {
  const base = PINYIN_BY_NAME[user.name];
  if (!base) {
    unmapped.push(user);
    continue;
  }
  let target = base;
  let suffix = 2;
  while (used.has(target)) {
    target = `${base}${suffix}`;
    suffix += 1;
  }
  used.add(target);
  plans.push({
    id: user.id,
    name: user.name,
    before: user.employeeId,
    target,
    changed: user.employeeId !== target
  });
}

const changes = plans.filter((plan) => plan.changed);
db.exec('BEGIN');
try {
  const update = db.prepare('UPDATE systemUsers SET employeeId = ? WHERE id = ?');
  for (const plan of changes) {
    update.run(plan.target, plan.id);
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

console.log('== employeeId 对照 ==');
console.table(
  plans.map((plan) => ({
    id: plan.id,
    name: plan.name,
    before: plan.before,
    after: plan.target,
    changed: plan.changed ? '是' : '否（已是最新）'
  }))
);
if (unmapped.length) {
  console.log('未在拼音映射中的用户（保持原值）：', unmapped.map((user) => `${user.name}=${user.employeeId}`).join(', '));
}

const duplicates = db
  .prepare(
    `SELECT employeeId, COUNT(*) AS count
     FROM systemUsers
     WHERE employeeId <> ''
     GROUP BY employeeId
     HAVING COUNT(*) > 1`
  )
  .all();
console.log(`执行结果：更新 ${changes.length} 人；employeeId 重复值 ${duplicates.length} 组`);
if (!changes.length) console.log('没有需要变更的 employeeId，脚本已幂等退出。');

db.close();
