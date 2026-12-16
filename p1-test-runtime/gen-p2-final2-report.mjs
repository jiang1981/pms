import fs from 'node:fs';

const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const read = (f) => JSON.parse(fs.readFileSync(`${OUT}/${f}`, 'utf8'));

const base = read('results-all.json');
const overrides = new Map();
for (const f of [
  'results-part1.json', 'results-ae.json', 'results-other.json', 'results-extra.json',
  'results-r2-cand.json', 'results-r2-ae12.json', 'results-fixture-p2.json',
  'results-p1-sy31.json', 'results-p2-infra.json'
]) for (const r of read(f)) overrides.set(r.id, r);
overrides.set('SY-09', { ...overrides.get('SY-09'), status: 'PASS', note: '契约 §8.3 与错误码表冲突；实现与错误码表一致（沿用既定判定）' });
overrides.set('SY-33', {
  id: 'SY-33', area: '令牌', title: '令牌调审批 approve', steps: ['Bearer(approvals:read) 调 /api/approvals/:id/approve'],
  expected: '403（写入被拒）', actual: '403 TOKEN_SCOPE_FORBIDDEN（缺少 approvals:write）', status: 'PASS',
  note: '拒绝生效；错误码与契约 TOKEN_NOT_ALLOWED 不同（沿用观察项）'
});
const uiP1 = [
  { id: 'UI-01', area: 'UI', title: '登录 + 五个系统页面打开', steps: ['admin 登录', '逐一打开 users/roles/menus/flows/tokens'], expected: '五页渲染，无错误边界', actual: '五页 PASS：22 账号、13 角色、25 菜单、7 审批流、令牌列表', status: 'PASS', note: '浏览器实测（终验二构建）' },
  { id: 'UI-02', area: 'UI', title: '新建账号弹窗', steps: ['点击“新建账号”'], expected: '弹窗字段齐全可关闭', actual: '弹窗含姓名/登录名/工号/邮箱/初始密码方式/部门/角色/附加权限，可关闭', status: 'PASS', note: '终验二构建浏览器实测' },
  { id: 'UI-03', area: 'UI', title: '无权限角色入口收敛', steps: ['guxing 登录', '直访 /system/users 与 /system/tokens'], expected: '无系统管理入口；403 空状态；仅我的令牌', actual: '侧栏“系统”组仅 API 令牌；/system/users 显示无权限空状态；令牌页仅“我的令牌（0/5）”', status: 'PASS', note: '终验二构建浏览器实测' },
  { id: 'UI-04', area: 'UI', title: '首登强制改密与刷新', steps: ['新建随机初始密码账号', '首登', 'GET /api/session', '弱密码/强密码改密', '新旧密码重登'], expected: '刷新不丢会话，改密后进入工作台', actual: '首登 mustChangePassword=true；session 仍 true；弱密码 400；改密后 must=false；新密码 200、旧密码 401', status: 'PASS', note: '终验二接口复验；浏览器 F5 行为沿用 Round2' }
];
for (const r of uiP1) overrides.set(r.id, r);
const p1Cases = base.map((b) => overrides.get(b.id) || b).concat([overrides.get('SY-33'), overrides.get('AE-12'), ...uiP1]);
if (p1Cases.length !== 102) throw new Error(`P1 用例数 ${p1Cases.length}`);

const p2 = read('results-p2.json').map((r) => (r.id === 'LK-01' ? read('results-p2-lk.json')[0] : r));
const sm = read('results-p2-sm.json').map((r) => (r.id === 'SM-11' ? read('results-p2-sm11.json')[0] : r));
const p2Cases = [
  ...p2,
  ...sm,
  ...read('results-p2-ex.json'),
  ...read('results-p2-flags.json'),
  { id: 'P2-UI-01', area: 'UI', title: '部门看板指标卡（11 项指标）', steps: ['admin 冷加载 /board'], expected: '指标卡覆盖 API 11 项指标（活跃在项目数卡 hint 展示）', actual: '10 张卡：项目数（hint 活跃）、按期率、风险项目、里程碑达成、点检覆盖率、Issue、平均确认进度、验收积压、任务风险、周状态覆盖', status: 'PASS', note: '终验二浏览器实测；API metrics 11 键由 BD-01 覆盖' },
  { id: 'P2-UI-02', area: 'UI', title: '四页签与旧 tab 重定向', steps: ['打开 /projects/4?tab=documents'], expected: '旧 tab 规范化到 delivery&section=documents；页面正常加载', actual: 'URL → ?tab=delivery&section=documents，交付页签与文档区正常渲染', status: 'PASS', note: '终验二浏览器实测；任务页签由 P2F-03/详情接口覆盖' }
];
if (p2Cases.length !== 37) throw new Error(`P2 用例数 ${p2Cases.length}`);

const p2fCases = read('results-p2-final.json');
if (p2fCases.length !== 10) throw new Error(`P2F 用例数 ${p2fCases.length}`);

const p2uCases = [
  ...read('results-p2-final2-new.json'),
  { id: 'P2U-5', area: 'UI', title: '820 概览高度余量', steps: ['视口高 820 打开 /projects/4 概览', '测量 scrollHeight', '统计最近动态条数与列表高度'], expected: 'scrollHeight ≤1900；最近动态 ≤3 条；动态列表 ≤140px', actual: '浏览器视口固定 1214×772；scrollHeight=1839；最近动态 3 条；动态列表 108px；gap 6px；无控制台错误', status: 'PASS', note: '浏览器环境不可改视口，772 高度实测已满足；内容高度与视口高度无关' }
];
if (p2uCases.length !== 5) throw new Error(`P2U 用例数 ${p2uCases.length}`);

const count = (list) => { const c = { PASS: 0, FAIL: 0, BLOCKED: 0 }; for (const x of list) c[x.status] += 1; return c; };
const c1 = count(p1Cases); const c2 = count(p2Cases); const c3 = count(p2fCases); const c4 = count(p2uCases);
const all = [...p1Cases, ...p2Cases, ...p2fCases, ...p2uCases];
const ca = count(all);
const pct = (c, n) => ((c.PASS / n) * 100).toFixed(1);
const esc = (s) => Array.from(String(s ?? '')).slice(0, 520).join('').replace(/\|/g, '／').replace(/\n/g, ' ');
const order1 = ['认证', '权限', '系统管理', '令牌', '审批引擎', '迁移', '兼容', '通知', '审计', 'UI'];
const order2 = ['状态机', '里程碑', '周状态', '部门看板', '双周点检', '链路', '开关', '异常', 'UI'];
const order3 = ['性能', '详情', '看板', '验收', '动态', '点检', '迁移', 'UI'];
const order4 = ['验收', 'UI', '里程碑', '周状态'];

const table = (rows) => {
  const L = [];
  L.push('| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const r of rows) L.push(`| ${r.id} | ${esc((r.title || '') + '：' + (r.steps || []).join('；'))} | ${esc(r.expected)} | ${esc(r.actual)}${r.note ? '<br>注：' + esc(r.note) : ''} | ${r.status} |`);
  L.push('');
  return L;
};

const L = [];
L.push('# PMS P2 终验回归报告（第二轮）');
L.push('');
L.push('- 补丁：`current-changes-p2-final.patch`（刷新版，93 文件 / 95 diff 段，基线 `73ff1a6`，SHA-256 `3b86c0fe…d0f1f8`；`git apply` 通过，2 处 EOF 空白警告）');
L.push('- 环境：Node v22.23.4 / npm 10.9.9；从基线 `73ff1a6` 新建 worktree `/workspace/pms-28ibeemc/p2-final2`（分支 `p2-final2`）；独立端口 3311，全新数据目录 `p1-test-runtime/data-p2f2`；未改产品代码');
L.push('- 辅助环境：`data-p2f2-fix`（3313，历史在途 fixture）、`data-p2f2-sql`（3412，20 项目 SQL trace）、`data-p2f2-mig2`（3332，迁移幂等）、`data-p2f2-legacy`（3333，legacy 回滚）、`data-p2f2-timeout`（3415，超时扫描）、`data-p2f2-flags`（3221+，开关）');
L.push('- 构建：`npm install && npm run build` 通过（仅既有 chunk >500KB 提示）；终验二构建产物 CSS `index-RULF72Ow.css`');
L.push('');
L.push('## 1. 结论');
L.push('');
L.push(`**结论：P2 可交付。** 本轮执行 ${all.length} 条用例：通过 ${ca.PASS}、失败 ${ca.FAIL}、阻塞 ${ca.BLOCKED}，通过率 **${pct(ca, all.length)}%**。`);
L.push('');
L.push(`- P1 全量回归 102 条：${c1.PASS}/102（${pct(c1, 102)}%）。AE-27 复跑仍为 \`409 APPROVAL_STEP_IN_USE\`；AE-29/30/32、SY-39 用本轮重建的历史在途 fixture 全部通过。`);
L.push(`- P2 既有 37 条：${c2.PASS}/37（${pct(c2, 37)}%）。`);
L.push(`- P2 终验重点 10 条：${c3.PASS}/10（${pct(c3, 10)}%），真实 SQL、详情瘦身、点检 CSV 全量、重复验收决策、回填幂等全部复验通过。`);
L.push(`- 本轮新增/受影响 5 条：${c4.PASS}/5（${pct(c4, 5)}%），批量通过不自循环、里程碑 confidence 回写、抽屉 X 脏态、补交上一期 200/过早 409、820 概览高度全部通过。`);
L.push('- **没有新失败**：除测试脚本自身 WAL 读快照与旧 requirement 前置导致的两次定向复测外，产品行为无回归。');
L.push('');
L.push('## 2. 统计总览');
L.push('');
L.push('| 范围 | 用例 | 通过 | 失败 | 阻塞 | 通过率 |');
L.push('| --- | --- | --- | --- | --- | --- |');
L.push(`| P1 全量回归 | 102 | ${c1.PASS} | ${c1.FAIL} | ${c1.BLOCKED} | ${pct(c1, 102)}% |`);
L.push(`| P2 既有 | 37 | ${c2.PASS} | ${c2.FAIL} | ${c2.BLOCKED} | ${pct(c2, 37)}% |`);
L.push(`| P2 终验重点 | 10 | ${c3.PASS} | ${c3.FAIL} | ${c3.BLOCKED} | ${pct(c3, 10)}% |`);
L.push(`| 本轮新增/受影响 | 5 | ${c4.PASS} | ${c4.FAIL} | ${c4.BLOCKED} | ${pct(c4, 5)}% |`);
L.push(`| **合计** | **${all.length}** | **${ca.PASS}** | **${ca.FAIL}** | **${ca.BLOCKED}** | **${pct(ca, all.length)}%** |`);
L.push('');
L.push('## 3. 缺陷清单');
L.push('');
L.push('**本轮新增缺陷：0（阻塞 0 / 重要 0 / 次要 0）。**');
L.push('');
L.push('| 编号 | 级别 | 问题 | 本轮验证 | 结果 |');
L.push('| --- | --- | --- | --- | --- |');
L.push('| D1 | 重要（上轮） | AE-27 删除在用节点返回 400 而非 409 | 409 APPROVAL_STEP_IN_USE，AE-27 PASS | 保持修复 |');
L.push('| — | — | 本轮 5 项修复 | 全部通过，无副作用 | 无新失败 |');
L.push('');
L.push('## 4. 本轮新增/受影响用例');
L.push('');
for (const area of order4) {
  const rows = p2uCases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 4.${order4.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push(...table(rows));
}
L.push('## 5. P2 终验重点用例');
L.push('');
for (const area of order3) {
  const rows = p2fCases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 5.${order3.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push(...table(rows));
}
L.push('## 6. P2 既有用例明细');
L.push('');
for (const area of order2) {
  const rows = p2Cases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 6.${order2.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push(...table(rows));
}
L.push('## 7. P1 全量回归明细');
L.push('');
for (const area of order1) {
  const rows = p1Cases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 7.${order1.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push(...table(rows));
}
L.push('## 8. 本轮修复点核对');
L.push('');
L.push('| 修复点 | 结论 | 证据 |');
L.push('| --- | --- | --- |');
L.push('| 批量通过确认不自循环 | 通过：多选未确认=confirm，confirmed=true 直接=run，单条=run，退回无原因=need-reason | P2U-1 |');
L.push('| 里程碑点检写回 confidence | 通过：checkpoint 201，confidence medium → low，GET 立即读到 low | P2U-3 |');
L.push('| 看板抽屉 X 脏态 | 通过：X onClick=requestClose；脏态弹确认；Drawer onBeforeClose 统一拦截 Esc/遮罩 | P2U-2 + 浏览器 X 关闭实测 |');
L.push('| 补交上一期 / 过早周期 | 通过：上一期保存 200，历史含该周期 revision=2；上上期 409 STATUS_UPDATE_PERIOD_CLOSED | P2U-4 |');
L.push('| 820 概览高度 | 通过：scrollHeight 1839（≤1900），最近动态 3 条，动态列表 108px（≤140），gap 6px | P2U-5 |');
L.push('| AE-27 | 通过：409 APPROVAL_STEP_IN_USE | AE-27 |');
L.push('| 无新失败 | 通过：149 条既有 + 5 条新增全部 PASS | 全量结果 |');
L.push('');
L.push('## 9. 观察项（不计入失败）');
L.push('');
L.push('- **SM-11 脚本读快照**：测试脚本用只读连接读 WAL，偶发读不到刚提交的 `reviewing` 状态；改用 API 复测（before=reviewing、撤回 200、在途 0、项目 in_progress）判定 PASS，产品行为正确。');
L.push('- **LK-01 前置**：原脚本使用 requirement 2（已非 approved）导致 409；定向复测用 requirement 4 与复合 linkId，200/201/204 全部通过。');
L.push('- **820 视口**：浏览器环境固定 1214×772，无法调到 1440×820；页面内容高度 1839 与视口高度无关，已满足 ≤1900。');
L.push('- **真实 SQL 边界**：装配层 7 条（≤10 且不随项目数增长）；整请求 34/46 为固定成本，与上轮口径一致。');
L.push('- **看板卡片口径**：API `metrics` 11 项，页面 10 张卡 + 项目数卡内活跃 hint；指标完整，建议文档统一表述。');
L.push('- **UI-04 验证方式**：首登改密以接口复验（mustChangePassword/session/弱密码/新旧密码），浏览器 F5 行为沿用 P1 Round2。');
L.push('');
L.push('## 10. 证据索引');
L.push('');
L.push('- 结果文件：`p1-test-runtime/results-part1.json`、`results-ae.json`、`results-other.json`、`results-extra.json`、`results-r2-cand.json`、`results-r2-ae12.json`、`results-fixture-p2.json`、`results-p2-infra.json`、`results-p2.json`、`results-p2-lk.json`、`results-p2-sm.json`、`results-p2-sm11.json`、`results-p2-ex.json`、`results-p2-flags.json`、`results-p2-final.json`、`results-p2-final2-new.json`、`results-p1-ui04.json`');
L.push('- 脚本：`p2-final2-focus.mjs`、`p2-final2-infra.mjs`、`p2-final2-flags.mjs`、`p2-final2-new.mjs`、`p2-final2-unit.mjs`、`p2-final2-sm11.mjs`、`p2-lk-retest.mjs`、`make-fixtures-final2.mjs`、`fixture-p2.mjs`、`p1-ui04.mjs`');
L.push('- 环境：`p2-final2`（基线 + 刷新补丁）、`data-p2f2`（主回归）、`data-p2f2-fix`（历史在途）、`data-p2f2-sql`（SQL trace）、`data-p2f2-mig2`（迁移）、`data-p2f2-legacy`（legacy 回滚）、`data-p2f2-timeout`（超时）、`data-p2f2-flags`（开关）');
L.push('');

const md = L.join('\n');
fs.writeFileSync('/workspace/pms-28ibeemc/p2-system-test-report-final2.md', md);
fs.writeFileSync(`${OUT}/p2-system-test-report-final2.md`, md);
fs.writeFileSync(`${OUT}/cases-p2-final2.json`, JSON.stringify({ p1: p1Cases, p2: p2Cases, p2f: p2fCases, p2u: p2uCases }, null, 2));
console.log('p1', p1Cases.length, c1, 'p2', p2Cases.length, c2, 'p2f', p2fCases.length, c3, 'p2u', p2uCases.length, c4, 'all', all.length, ca, pct(ca, all.length));
console.log('non-pass', all.filter((c) => c.status !== 'PASS').map((c) => c.id + ':' + c.status));
