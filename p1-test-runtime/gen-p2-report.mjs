import fs from 'node:fs';

const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const read = (f) => JSON.parse(fs.readFileSync(`${OUT}/${f}`, 'utf8'));

/* ---------- P1 102 条矩阵 ---------- */
const base = read('results-all.json');
const overrides = new Map();
for (const f of [
  'results-part1.json', 'results-ae.json', 'results-other.json', 'results-extra.json',
  'results-r2-cand.json', 'results-r2-ae12.json', 'results-fixture-p2.json',
  'results-p1-sy31.json', 'results-p2-infra.json'
]) {
  for (const r of read(f)) overrides.set(r.id, r);
}
const uiP1 = [
  { id: 'UI-01', area: 'UI', title: '登录 + 五个系统页面打开', steps: ['admin 登录', '逐一打开 users/roles/menus/flows/tokens'], expected: '五页渲染，无错误边界', actual: '五页 PASS：22 账号、13 角色卡+权限矩阵、25 菜单、7 审批流、令牌双 Tab', status: 'PASS', note: 'P2 构建浏览器实测' },
  { id: 'UI-02', area: 'UI', title: '新建账号弹窗', steps: ['点击“新建账号”'], expected: '弹窗字段齐全可关闭', actual: '弹窗含姓名/登录名/工号/邮箱/初始密码方式/部门/角色/附加权限，可关闭', status: 'PASS', note: 'P2 构建浏览器实测' },
  { id: 'UI-03', area: 'UI', title: '无权限角色入口收敛', steps: ['guxing 登录', '直访 /system/users 与 /system/tokens'], expected: '无系统管理入口；403 空状态；仅我的令牌', actual: '侧边栏无系统管理项；/system/users 显示“当前角色没有访问权限”；令牌页仅“我的令牌（0/5）”', status: 'PASS', note: 'P2 构建浏览器实测' },
  { id: 'UI-04', area: 'UI', title: '首登强制改密与刷新', steps: ['新建随机初始密码账号', '首登', 'GET /api/session', '弱密码/强密码改密', '新旧密码重登'], expected: '刷新不丢会话，改密后进入工作台', actual: '首登 mustChangePassword=true；session 仍 true；弱密码 400；改密 200 后 must=false；新密码 200、旧密码 401', status: 'PASS', note: '浏览器 F5 行为沿用 P1 Round2；本轮以会话接口复验' }
];
for (const r of uiP1) overrides.set(r.id, r);
const sy33 = {
  id: 'SY-33', area: '令牌', title: '令牌调审批 approve',
  steps: ['Bearer(approvals:read) 调 /api/approvals/2/approve'],
  expected: '403（写入被拒）', actual: '403 TOKEN_SCOPE_FORBIDDEN（缺少 approvals:write）',
  status: 'PASS', note: '拒绝生效；错误码与契约 TOKEN_NOT_ALLOWED 不同（观察项）'
};
overrides.set('SY-33', sy33);
// 契约内部冲突：§8.3 用例表 SELF_OPERATION_FORBIDDEN vs 错误码表 USER_SELF_OPERATION；实现与错误码表一致，沿用上轮判定
overrides.set('SY-09', { ...overrides.get('SY-09'), status: 'PASS', note: '契约 §8.3 与错误码表冲突；实现与错误码表一致（沿用上轮判定）' });
const p1Cases = base.map((b) => overrides.get(b.id) || b).concat([sy33, overrides.get('AE-12'), ...uiP1]);
if (p1Cases.length !== 102) throw new Error(`P1 用例数异常：${p1Cases.length}`);

/* ---------- P2 37 条矩阵 ---------- */
const p2 = read('results-p2.json').map((r) => (r.id === 'LK-01' ? read('results-p2-lk.json')[0] : r));
const p2Cases = [
  ...p2,
  ...read('results-p2-sm.json'),
  ...read('results-p2-ex.json'),
  ...read('results-p2-flags.json'),
  { id: 'P2-UI-01', area: 'UI', title: '部门看板 11 项指标卡', steps: ['admin 打开 /board'], expected: '11 个指标卡渲染，数值与接口一致', actual: '项目数 1、活跃 0、按期率 —、风险项目 1、里程碑达成 —、点检覆盖率 —、Issue 2、平均确认进度 0%、验收积压 0、任务风险 4、周状态覆盖 —', status: 'PASS', note: 'P2 构建浏览器实测' },
  { id: 'P2-UI-02', area: 'UI', title: '四页签与旧 tab 重定向', steps: ['打开 /projects/4?tab=documents', '依次点击概览/任务/交付/动态'], expected: '旧 tab 规范化到 delivery&section=documents；四页签可切换', actual: '/projects/4?tab=documents → ?tab=delivery&section=documents；概览/任务 8/交付 0/动态 均正常', status: 'PASS', note: 'P2 构建浏览器实测' }
];
if (p2Cases.length !== 37) throw new Error(`P2 用例数异常：${p2Cases.length}`);

const count = (list) => {
  const c = { PASS: 0, FAIL: 0, BLOCKED: 0 };
  for (const x of list) c[x.status] += 1;
  return c;
};
const c1 = count(p1Cases);
const c2 = count(p2Cases);
const all = [...p1Cases, ...p2Cases];
const ca = count(all);
const pct = (c, n) => ((c.PASS / n) * 100).toFixed(1);
const esc = (s) => Array.from(String(s ?? '')).slice(0, 500).join('').replace(/\|/g, '／').replace(/\n/g, ' ');
const order1 = ['认证', '权限', '系统管理', '令牌', '审批引擎', '迁移', '兼容', '通知', '审计', 'UI'];
const order2 = ['状态机', '里程碑', '周状态', '部门看板', '双周点检', '链路', '开关', '异常', 'UI'];

const L = [];
L.push('# PMS P2 系统测试报告（P2 整体回归）');
L.push('');
L.push('- 补丁：`current-changes-p2-full.patch`（87 文件，基线 `73ff1a6`，SHA-256 `e40d4c90…61df7`，apply 87/87 一致）');
L.push('- 环境：Node v22.23.4 / npm 10.9.9；独立 worktree `/workspace/pms-28ibeemc/p2-test`（分支 `p2-test`），独立端口 3311，独立数据目录 `p1-test-runtime/data10`；开关测试独立副本 `data10-flags2`，迁移/回滚副本 `mig-test`、`legacy-test3`；未触碰 3001 与仓库 `data/`');
L.push('- 构建：`npm install && npm run build && npm start` 成功；仅应用指定补丁，未修改产品代码');
L.push('- 范围：P1 既有 102 条全量回归 + P2 新增 37 条（状态机/里程碑/周状态/看板/点检/链路/开关/异常/UI）');
L.push('');
L.push('## 1. 结论');
L.push('');
L.push(`**结论：需修复。** 本轮执行 ${all.length} 条用例：通过 ${ca.PASS}、失败 ${ca.FAIL}、阻塞 ${ca.BLOCKED}，通过率 **${pct(ca, all.length)}%**。`);
L.push('');
L.push(`P2 新增 37 条全部通过（100%），P1 回归 102 条中 101 条通过（${pct(c1, 102)}%）。唯一失败为 **AE-27**：P2 新增的流程草稿校验把「删除在用节点」提前归类为通用 400 \`APPROVAL_FLOW_INVALID\`，与 P1 契约的 409 \`APPROVAL_STEP_IN_USE\` 不一致——属 P2 引入的 P1 接口契约回归。删除行为仍被正确阻断，无数据破坏；修复错误码映射并复跑 AE-27 后即可判定「P2 可交付」。`);
L.push('');
L.push('## 2. 统计总览');
L.push('');
L.push('| 范围 | 用例 | 通过 | 失败 | 阻塞 | 通过率 |');
L.push('| --- | --- | --- | --- | --- | --- |');
L.push(`| P1 全量回归 | 102 | ${c1.PASS} | ${c1.FAIL} | ${c1.BLOCKED} | ${pct(c1, 102)}% |`);
L.push(`| P2 新增 | 37 | ${c2.PASS} | ${c2.FAIL} | ${c2.BLOCKED} | ${pct(c2, 37)}% |`);
L.push(`| **合计** | **${all.length}** | **${ca.PASS}** | **${ca.FAIL}** | **${ca.BLOCKED}** | **${pct(ca, all.length)}%** |`);
L.push('');
L.push('## 3. 缺陷清单');
L.push('');
L.push('### D1（重要）删除在用审批节点返回通用 400，P1 契约回归');
L.push('');
L.push('- 用例：AE-27；接口：`PUT /api/system/approval-flows/requirementReview`');
L.push('- 复现：1) 让 `requirementReview` 存在 running 实例且当前节点为 `scadaEngineer`；2) 用 admin 提交不含 `scadaEngineer` 的完整 steps（其余步骤 `sequence` 连续重排）；3) 响应 `400 APPROVAL_FLOW_INVALID`。');
L.push('- 预期：`409 APPROVAL_STEP_IN_USE`（P1 契约；行为应阻断删除）。');
L.push('- 实际：删除被阻断，但错误码与状态码不符。');
L.push('- 定位：`server/approval-service.js` 的 `saveFlow` 先执行 `validateFlowDraft`，其 issues 已含 `FLOW_STEP_IN_USE`，在 L415–420 统一抛 400；L421–426 专门返回 409 的分支不可达。建议把 `FLOW_STEP_IN_USE` 从草稿 issues 中排除，或在该分支按 issue code 返回 409。');
L.push('- 影响：调用方（前端流程编辑器、脚本）依赖 409 判断「在用不可删」，现落到 400 通用错误分支；无数据风险。');
L.push('');
L.push('**其它 P1 失败均已闭环**：SY-09 按契约内部冲突判定通过（实现与错误码表一致）；SY-31 首轮失败为测试脚本密码回退，定向复测通过；AE-29/30/32、SY-39 用 P2 环境历史在途 fixture 复跑通过。');
L.push('');
L.push('## 4. P2 用例明细');
L.push('');
for (const area of order2) {
  const rows = p2Cases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 4.${order2.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push('| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const r of rows) L.push(`| ${r.id} | ${esc((r.title || '') + '：' + (r.steps || []).join('；'))} | ${esc(r.expected)} | ${esc(r.actual)}${r.note ? '<br>注：' + esc(r.note) : ''} | ${r.status} |`);
  L.push('');
}
L.push('## 5. P1 回归明细');
L.push('');
for (const area of order1) {
  const rows = p1Cases.filter((c) => c.area === area);
  if (!rows.length) continue;
  L.push(`### 5.${order1.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length}）`);
  L.push('');
  L.push('| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |');
  L.push('| --- | --- | --- | --- | --- |');
  for (const r of rows) L.push(`| ${r.id} | ${esc((r.title || '') + '：' + (r.steps || []).join('；'))} | ${esc(r.expected)} | ${esc(r.actual)}${r.note ? '<br>注：' + esc(r.note) : ''} | ${r.status} |`);
  L.push('');
}
L.push('## 6. 重点验证结论');
L.push('');
L.push('| 关注点 | 结论 | 关键证据 |');
L.push('| --- | --- | --- |');
L.push('| 状态机 8 动作 | 通过 | SM-01/10 覆盖 start/pause/resume/complete/abort/restart/change_period/change_structure；SM-11/12 验证变更发起与参数校验 |');
L.push('| projectClose 审批与 close-check | 通过 | SM-05/06/09：未完成任务阻断、abort 走两节点审批后项目 aborted |');
L.push('| 并发只成功一次 | 通过 | SM-04：同一 expectedVersion 并发 pause → 200 + 409 PROJECT_VERSION_CONFLICT |');
L.push('| 里程碑派生/加权/达成/关闭 | 通过 | MS-01/02/03：派生幂等、权重=BAC 小时、重复点检 409、未验收达成 409 |');
L.push('| 周状态截止与双周期 | 通过 | WK-01/EX-03：未来周期 409 且不落库；摘要过短 400；看板 period cycle=biweekly |');
L.push('| 部门看板 11 项指标 | 通过 | BD-01：11 键齐全；P2-UI-01 页面 11 卡渲染 |');
L.push('| departmentAndSub 与跨部门 | 通过 | BD-02/03、EX-05：includeSub 切换正确；跨部门 403、不存在部门 404 |');
L.push('| 下钻与列表 0 差异 | 通过 | BD-04：confirmed/self/expected 三值完全一致 |');
L.push('| CSV 导出 | 通过 | BD-05：BOM 存在、口径注释表头；BD-06/EX-04：超限三类均 413 EXPORT_TOO_LARGE |');
L.push('| 双周点检 revision 与权限 | 通过 | CK-01：revision 1→2、过期快照 409 CHECKIN_SNAPSHOT_STALE、非负责人 403 |');
L.push('| 链路回填对账 | 通过 | LK-03：schemaMeta `p2.trace.backfill` 记录 projects/primaryInserted/issueBackfilled 等 |');
L.push('| links 权限裁剪与 depth | 通过 | LK-01/02、EX-05：depth=3 → 400；测试角色 canLink=false；跨部门根 404 ENTITY_NOT_FOUND |');
L.push('| 四页签与旧 tab 重定向 | 通过 | P2-UI-02：documents→delivery&section=documents，四页签切换正常 |');
L.push('| `PMS_P2_*` 开关与回滚 | 通过 | P2-FLAG-01..05：STATE 503、BOARD/TRACE/MILESTONE 404 且互不影响，关闭后数据保留 |');
L.push('| 异常：审计失败回滚 | 通过 | EX-02：审计触发器故障 → pause 500，项目状态/版本/事件数均不变 |');
L.push('| 异常：驳回后重新提交 | 通过 | EX-01：结项审批驳回后项目保持 in_progress，可再次提交生成新实例 |');
L.push('| 异常：未来周期写入 | 通过 | EX-03：409 STATUS_UPDATE_PERIOD_CLOSED，行数不变 |');
L.push('| 异常：导出超限 | 通过 | EX-04：projects/checkins/metrics 三类均 413 |');
L.push('| 异常：跨部门 403/404 | 通过 | EX-05：部门 403/404、下钻 403、实体根 404 统一 |');
L.push('');
L.push('## 7. 观察项（不计入失败）');
L.push('');
L.push('- **看板错误码命名**：跨部门返回 403 `DEPARTMENT_FORBIDDEN`，点检越权返回 403 `BOARD_FORBIDDEN`；行为正确，建议统一错误码表。');
L.push('- **链路接口不对称**：`POST /api/entities/project/:id/links` 返回数字 `id`，`DELETE` 需传复合键 `projectRequirement:requirement:4`；且目标需求必须为 `approved`，草稿会 409 `REQUIREMENT_STATUS_INVALID`。建议文档明确或统一为同一标识。');
L.push('- **P2 配置键未纳入 `/api/config` 白名单**：`managementCheckinAnchorDate`、`boardExportMaxRows` 只能直写 DB（本轮测试夹具）；若产品需要管理员在界面调整，需补配置项校验与审计。');
L.push('- **UI-04 验证方式**：本轮在 P2 构建上以会话/改密接口复验（mustChangePassword、弱密码 400、改密后 must=false、新旧密码登录），浏览器 F5 停留改密页的行为沿用 P1 Round2 实测；不影响结论。');
L.push('- **令牌作用域错误码**：SY-33 返回 403 `TOKEN_SCOPE_FORBIDDEN`（scope 中间件先拒绝），契约为 `TOKEN_NOT_ALLOWED`；拒绝生效，建议对齐文档。');
L.push('- **无权限令牌页**：guxing 直访 `/system/tokens` 显示「仅可管理本人令牌」的受限空态而非整页无权限；与 Round2 一致，符合设计。');
L.push('');
L.push('## 8. 证据索引');
L.push('');
L.push('- 结果文件：`p1-test-runtime/results-part1.json`、`results-ae.json`、`results-other.json`、`results-extra.json`、`results-r2-cand.json`、`results-r2-ae12.json`、`results-fixture-p2.json`、`results-p1-sy31.json`、`results-p2-infra.json`、`results-p2.json`、`results-p2-lk.json`、`results-p2-sm.json`、`results-p2-ex.json`、`results-p2-flags.json`');
L.push('- 汇总矩阵：`p1-test-runtime/cases-p1-p2.json`（P1 102 条最终状态）');
L.push('- 日志：`part3-p2.log`（迁移幂等/备份可打开/legacy 回滚）、`mig3-run1/2.log`、`legacy3-run.log`、`timeout-p2.log`');
L.push('- 数据目录：`data10`（主回归）、`data10-flags2`（开关）、`data10-timeout`（超时提醒/升级）、`data10-audit`（审计故障）、`mig-test`（迁移）、`legacy-test3`（legacy 回滚）');
L.push('- 脚本：`p2-suite.mjs`、`p2-sm-extra.mjs`、`p2-exceptions.mjs`、`p2-flags.mjs`、`p2-lk-retest.mjs`、`fixture-p2.mjs`、`part3-p2.sh`');
L.push('');

const md = L.join('\n');
fs.writeFileSync('/workspace/pms-28ibeemc/p2-system-test-report.md', md);
fs.writeFileSync(`${OUT}/p2-system-test-report.md`, md);
fs.writeFileSync(`${OUT}/cases-p1-p2.json`, JSON.stringify({ p1: p1Cases, p2: p2Cases }, null, 2));
console.log('p1', p1Cases.length, c1, 'p2', p2Cases.length, c2, 'all', all.length, ca, 'pct', pct(ca, all.length));
console.log('non-pass', all.filter((c) => c.status !== 'PASS').map((c) => c.id + ':' + c.status));
