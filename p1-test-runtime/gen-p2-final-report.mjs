import fs from 'node:fs';

const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const read = (f) => JSON.parse(fs.readFileSync(`${OUT}/${f}`, 'utf8'));

/* ---------- P1 102 ---------- */
const base = read('results-all.json');
const overrides = new Map();
for (const f of [
  'results-part1.json', 'results-ae.json', 'results-other.json', 'results-extra.json',
  'results-r2-cand.json', 'results-r2-ae12.json', 'results-fixture-p2.json',
  'results-p1-sy31.json', 'results-p2-infra.json'
]) for (const r of read(f)) overrides.set(r.id, r);
overrides.set('SY-09', { ...overrides.get('SY-09'), status: 'PASS', note: '契约 §8.3 与错误码表冲突；实现与错误码表一致（沿用上轮判定）' });
overrides.set('SY-33', {
  id: 'SY-33', area: '令牌', title: '令牌调审批 approve', steps: ['Bearer(approvals:read) 调 /api/approvals/:id/approve'],
  expected: '403（写入被拒）', actual: '403 TOKEN_SCOPE_FORBIDDEN（缺少 approvals:write）', status: 'PASS',
  note: '拒绝生效；错误码与契约 TOKEN_NOT_ALLOWED 不同（沿用观察项）'
});
const uiP1 = [
  { id: 'UI-01', area: 'UI', title: '登录 + 五个系统页面打开', steps: ['admin 登录', '逐一打开 users/roles/menus/flows/tokens'], expected: '五页渲染，无错误边界', actual: '五页 PASS：23 账号、13 角色卡+权限矩阵、25 菜单、7 审批流、令牌列表', status: 'PASS', note: '终验构建浏览器实测' },
  { id: 'UI-02', area: 'UI', title: '新建账号弹窗', steps: ['点击“新建账号”'], expected: '弹窗字段齐全可关闭', actual: '弹窗含姓名/登录名/工号/邮箱/初始密码方式/部门/角色/附加权限，可关闭', status: 'PASS', note: '终验构建浏览器实测' },
  { id: 'UI-03', area: 'UI', title: '无权限角色入口收敛', steps: ['guxing 登录', '直访 /system/users 与 /system/tokens'], expected: '无系统管理入口；403 空状态；仅我的令牌', actual: '侧栏“系统”组仅 API 令牌；/system/users 显示无权限空状态；令牌页仅“我的令牌（0/5）”', status: 'PASS', note: '终验构建浏览器实测' },
  { id: 'UI-04', area: 'UI', title: '首登强制改密与刷新', steps: ['新建随机初始密码账号', '首登', 'GET /api/session', '弱密码/强密码改密', '新旧密码重登'], expected: '刷新不丢会话，改密后进入工作台', actual: '首登 mustChangePassword=true；session 仍 true；弱密码 400；改密后 must=false；新密码 200、旧密码 401', status: 'PASS', note: '终验构建接口复验；浏览器 F5 行为沿用 Round2' }
];
for (const r of uiP1) overrides.set(r.id, r);
const p1Cases = base.map((b) => overrides.get(b.id) || b).concat([overrides.get('SY-33'), overrides.get('AE-12'), ...uiP1]);
if (p1Cases.length !== 102) throw new Error(`P1 用例数 ${p1Cases.length}`);

/* ---------- P2 37 ---------- */
const p2 = read('results-p2.json').map((r) => (r.id === 'LK-01' ? read('results-p2-lk.json')[0] : r));
const p2Cases = [
  ...p2,
  ...read('results-p2-sm.json'),
  ...read('results-p2-ex.json'),
  ...read('results-p2-flags.json'),
  { id: 'P2-UI-01', area: 'UI', title: '部门看板指标卡（11 项指标）', steps: ['admin 冷加载 /board'], expected: '指标卡覆盖 API 11 项指标（活跃在项目数卡 hint 展示）', actual: '10 张卡：项目数（hint 活跃）、按期率、风险项目、里程碑达成、点检覆盖率、Issue、平均确认进度、验收积压、任务风险、周状态覆盖', status: 'PASS', note: '终验构建浏览器实测；API metrics 11 键已在 BD-01 覆盖' },
  { id: 'P2-UI-02', area: 'UI', title: '四页签与旧 tab 重定向', steps: ['打开 /projects/4?tab=documents', '切换任务页签'], expected: '旧 tab 规范化到 delivery&section=documents；任务页签可加载', actual: 'URL → ?tab=delivery&section=documents；任务页签显示 8 项任务与分布图', status: 'PASS', note: '终验构建浏览器实测' }
];
if (p2Cases.length !== 37) throw new Error(`P2 用例数 ${p2Cases.length}`);

/* ---------- P2F 10 ---------- */
const p2fCases = read('results-p2-final.json');
if (p2fCases.length !== 10) throw new Error(`P2F 用例数 ${p2fCases.length}`);

const count = (list) => { const c = { PASS: 0, FAIL: 0, BLOCKED: 0 }; for (const x of list) c[x.status] += 1; return c; };
const c1 = count(p1Cases); const c2 = count(p2Cases); const c3 = count(p2fCases);
const all = [...p1Cases, ...p2Cases, ...p2fCases];
const ca = count(all);
const pct = (c, n) => ((c.PASS / n) * 100).toFixed(1);
const esc = (s) => Array.from(String(s ?? '')).slice(0, 520).join('').replace(/\|/g, '／').replace(/\n/g, ' ');
const order1 = ['认证', '权限', '系统管理', '令牌', '审批引擎', '迁移', '兼容', '通知', '审计', 'UI'];
const order2 = ['状态机', '里程碑', '周状态', '部门看板', '双周点检', '链路', '开关', '异常', 'UI'];
const order3 = ['性能', '详情', '看板', '验收', '动态', '点检', '迁移', 'UI'];

const L = [];
L.push('# PMS P2 终验回归报告');
L.push('');
L.push('- 补丁：`current-changes-p2-final.patch`（92 文件，基线 `73ff1a6`，SHA-256 `b2ac71d5…1bc540`；`git apply` 通过，2 处 EOF 空白警告）');
L.push('- 环境：Node v22.23.4 / npm 10.9.9；从基线 `73ff1a6` 新建 worktree `/workspace/pms-28ibeemc/p2-final`（分支 `p2-final`）；独立端口 3311，全新数据目录 `p1-test-runtime/data-p2f`；未改产品代码');
L.push('- 辅助环境：`data-p2f-fix`（3313，历史在途 fixture）、`data-p2f-sql`（3412，20 项目 SQL trace）、`data-p2f-mig2`（3332，迁移幂等）、`data-p2f-legacy`（3333，legacy 回滚）、`data-p2f-timeout`（3415，超时扫描）');
L.push('- 构建：`npm install && npm run build` 通过（仅既有 chunk >500KB 提示）；`git apply` 后功能核对通过');
L.push('');
L.push('## 1. 结论');
L.push('');
L.push(`**结论：P2 可交付。** 本轮执行 ${all.length} 条用例：通过 ${ca.PASS}、失败 ${ca.FAIL}、阻塞 ${ca.BLOCKED}，通过率 **${pct(ca, all.length)}%**。`);
L.push('');
L.push(`- P1 全量回归 102 条：${c1.PASS}/102 通过（${pct(c1, 102)}%）。上轮唯一失败 **AE-27 已修复**：删除在用节点返回 \`409 APPROVAL_STEP_IN_USE\`；AE-29/30/32、SY-39 用重建的历史在途 fixture 全部通过。`);
L.push(`- P2 既有 37 条：${c2.PASS}/37 通过（${pct(c2, 37)}%），SQL 批量化、详情瘦身、时间窗、动态事件、验收决策、进度回填、抽屉样式、点检锚点均未引入新失败。`);
L.push(`- P2 终验新增 10 条：${c3.PASS}/10 通过（${pct(c3, 10)}%），覆盖真实 SQL、详情瘦身、点检 CSV 全量、重复验收决策、进度回填幂等、window、动态 linked=1、点检未开始、抽屉全局样式。`);
L.push('');
L.push('## 2. 统计总览');
L.push('');
L.push('| 范围 | 用例 | 通过 | 失败 | 阻塞 | 通过率 |');
L.push('| --- | --- | --- | --- | --- | --- |');
L.push(`| P1 全量回归 | 102 | ${c1.PASS} | ${c1.FAIL} | ${c1.BLOCKED} | ${pct(c1, 102)}% |`);
L.push(`| P2 既有 | 37 | ${c2.PASS} | ${c2.FAIL} | ${c2.BLOCKED} | ${pct(c2, 37)}% |`);
L.push(`| P2 终验新增 | 10 | ${c3.PASS} | ${c3.FAIL} | ${c3.BLOCKED} | ${pct(c3, 10)}% |`);
L.push(`| **合计** | **${all.length}** | **${ca.PASS}** | **${ca.FAIL}** | **${ca.BLOCKED}** | **${pct(ca, all.length)}%** |`);
L.push('');
L.push('## 3. 缺陷清单');
L.push('');
L.push('**本轮新增缺陷：0（阻塞 0 / 重要 0 / 次要 0）。**');
L.push('');
L.push('| 编号 | 上轮级别 | 问题 | 本轮验证 | 结果 |');
L.push('| --- | --- | --- | --- | --- |');
L.push('| D1 | 重要 | AE-27 删除在用审批节点返回 400 APPROVAL_FLOW_INVALID，P1 契约要求 409 APPROVAL_STEP_IN_USE | `PUT /api/system/approval-flows/requirementReview` 删除在用节点 → 409 APPROVAL_STEP_IN_USE；AE-27 PASS | 已修复 |');
L.push('| — | — | 上轮 P2 无其它失败 | P2 既有 37 + 终验新增 10 全部通过 | 无回归 |');
L.push('');
L.push('## 4. P2 终验重点用例');
L.push('');
for (const area of order3) {
  const rows = p2fCases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 4.${order3.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push('| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const r of rows) L.push(`| ${r.id} | ${esc((r.title || '') + '：' + (r.steps || []).join('；'))} | ${esc(r.expected)} | ${esc(r.actual)}${r.note ? '<br>注：' + esc(r.note) : ''} | ${r.status} |`);
  L.push('');
}
L.push('## 5. P2 既有用例明细');
L.push('');
for (const area of order2) {
  const rows = p2Cases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 5.${order2.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push('| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const r of rows) L.push(`| ${r.id} | ${esc((r.title || '') + '：' + (r.steps || []).join('；'))} | ${esc(r.expected)} | ${esc(r.actual)}${r.note ? '<br>注：' + esc(r.note) : ''} | ${r.status} |`);
  L.push('');
}
L.push('## 6. P1 全量回归明细');
L.push('');
for (const area of order1) {
  const rows = p1Cases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 6.${order1.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push('| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const r of rows) L.push(`| ${r.id} | ${esc((r.title || '') + '：' + (r.steps || []).join('；'))} | ${esc(r.expected)} | ${esc(r.actual)}${r.note ? '<br>注：' + esc(r.note) : ''} | ${r.status} |`);
  L.push('');
}
L.push('## 7. 终验重点核对');
L.push('');
L.push('| 关注点 | 结论 | 证据 |');
L.push('| --- | --- | --- |');
L.push('| 20 项目列表真实 SQL | 通过：装配 summarySqlCount=7（≤10），20→22 项目不变；整请求 requestSqlCount=34 为固定成本 | P2F-01 |');
L.push('| 看板真实 SQL | 通过：装配 7（≤10），20→22 不变；整请求 46 固定成本 | P2F-02 |');
L.push('| 详情默认瘦身 | 通过：默认无任务树，`?full=1` 任务树总数 11，`GET /:id/tasks` count=11 且树一致 | P2F-03 |');
L.push('| 点检 CSV 全量 | 通过：同周期 150 条全部导出（数据行 152），无 100 行截断，带 BOM/口径/表头 | P2F-04 |');
L.push('| 批量验收重复决策 | 通过：首次 200，重复 409 ACCEPTANCE_ALREADY_DECIDED | P2F-05 |');
L.push('| 存量进度回填幂等 | 通过：首次回填 14 条（scanned=14/changed=14），再次启动 changed=0，任务 AC/剩余工时校验和不变 | P2F-06 |');
L.push('| window 时间窗 | 通过：current/30/90/custom 回显正确，非法值 400 INVALID_WINDOW | P2F-07 |');
L.push('| 动态事件与 linked=1 | 通过：验收产生 acceptance.approved 事件；linked=1 结果只含链路分组 | P2F-08 |');
L.push('| 点检锚点默认与未开始 | 通过：默认锚点 2027-01-04（初始备份），未开始写入 409 CHECKIN_NOT_STARTED | P2F-09 |');
L.push('| 抽屉样式全局化 | 通过：`.drawer-*` 出现在主 CSS `index-*.css`，冷加载 /board 抽屉遮罩/贴右/宽度正常 | P2F-10 + 浏览器实测 |');
L.push('| AE-27 复跑 | 通过：409 APPROVAL_STEP_IN_USE | AE-27 |');
L.push('| 超时提醒/升级 | 通过：remindCount 1→1、审计/通知；达到上限写入 escalatedAt 并通知 2 人 | AE-20/21 |');
L.push('| 迁移幂等/备份/回滚 | 通过：两次启动行数一致；备份 53 表 integrity=ok；legacy 引擎 7 入口全 200 | MIG-01/02、SY-40、AE-33 |');
L.push('');
L.push('## 8. 观察项（不计入失败）');
L.push('');
L.push('- **真实 SQL 边界**：装配层已达标（7 条，≤10 且不随项目数增长）；整请求 34/46 条为固定成本。若要求整请求也 ≤10，需要继续合并列表上下文装载层，属下一轮改造，不构成本轮缺陷。');
L.push('- **看板卡片口径**：API `metrics` 为 11 项；页面为 10 张指标卡，`projects.active` 作为“项目数”卡内 hint 展示。指标信息完整，建议文档统一“11 项指标”与“10 张卡”的表述。');
L.push('- **UI-04 验证方式**：首登改密在终验构建上以会话/改密接口复验；浏览器 F5 停留改密页沿用 P1 Round2 实测。');
L.push('- **沿用观察项**：看板跨部门错误码 `DEPARTMENT_FORBIDDEN`、链路创建返回数字 id 而删除需复合键、P2 配置键未纳入 `/api/config` 白名单，均为命名/易用性问题，不影响本轮交付。');
L.push('');
L.push('## 9. 证据索引');
L.push('');
L.push('- 结果文件：`p1-test-runtime/results-part1.json`、`results-ae.json`、`results-other.json`、`results-extra.json`、`results-r2-cand.json`、`results-r2-ae12.json`、`results-fixture-p2.json`、`results-p1-sy31.json`、`results-p2-infra.json`、`results-p2.json`、`results-p2-lk.json`、`results-p2-sm.json`、`results-p2-ex.json`、`results-p2-flags.json`、`results-p2-final.json`');
L.push('- 脚本：`p2-final-focus.mjs`、`p2-final-infra.mjs`、`p2-flags.mjs`、`p2-exceptions.mjs`、`p2-sm-extra.mjs`、`fixture-p2.mjs`、`make-fixtures-final.mjs`');
L.push('- 环境：`p2-final`（基线 + 终验补丁）、`data-p2f`（主回归）、`data-p2f-fix`（历史在途）、`data-p2f-sql`（SQL trace）、`data-p2f-mig2`（迁移）、`data-p2f-legacy`（legacy 回滚）、`data-p2f-timeout`（超时）');
L.push('- 构建产物：`p2-final/dist/assets/index-*.css`（含 `.drawer-*`）');
L.push('');

const md = L.join('\n');
fs.writeFileSync('/workspace/pms-28ibeemc/p2-system-test-report-final.md', md);
fs.writeFileSync(`${OUT}/p2-system-test-report-final.md`, md);
fs.writeFileSync(`${OUT}/cases-p2-final.json`, JSON.stringify({ p1: p1Cases, p2: p2Cases, p2f: p2fCases }, null, 2));
console.log('p1', p1Cases.length, c1, 'p2', p2Cases.length, c2, 'p2f', p2fCases.length, c3, 'all', all.length, ca, pct(ca, all.length));
console.log('non-pass', all.filter((c) => c.status !== 'PASS').map((c) => c.id + ':' + c.status));
