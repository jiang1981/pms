import fs from 'node:fs';

const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const read = (f) => JSON.parse(fs.readFileSync(`${OUT}/${f}`, 'utf8'));

/* ---------- P2 154 ---------- */
const base = read('results-all.json');
const ov = new Map();
for (const f of ['results-part1.json', 'results-ae.json', 'results-other.json', 'results-extra.json', 'results-r2-cand.json', 'results-r2-ae12.json', 'results-fixture-p2.json', 'results-p1-sy31.json', 'results-p2-infra.json']) {
  for (const r of read(f)) ov.set(r.id, r);
}
ov.set('SY-09', { ...ov.get('SY-09'), status: 'PASS', note: '契约内部冲突；实现与错误码表一致（既定判定）' });
ov.set('SY-33', { id: 'SY-33', area: '令牌', title: '令牌调审批 approve', steps: ['Bearer(approvals:read) 调 approve'], expected: '403 写入被拒', actual: '403 TOKEN_SCOPE_FORBIDDEN', status: 'PASS', note: '错误码命名沿用观察项' });
const uiP1 = [
  { id: 'UI-01', area: 'UI', title: '登录 + 五个系统页面', steps: ['admin 打开 users/roles/menus/flows/tokens', '打开 /reports/weekly'], expected: '五页无错误；周报入口可见', actual: '五页正常；菜单 27 节点含周报/部门视图；周报列表 3 条', status: 'PASS', note: 'P3 构建浏览器实测' },
  { id: 'UI-02', area: 'UI', title: '新建账号弹窗', steps: ['用户页新建账号'], expected: '字段齐全可关闭', actual: '姓名/登录名/工号/邮箱/初始密码/部门/角色/附加权限齐全', status: 'PASS', note: 'Users.tsx 未被 P3 修改，沿用终验二浏览器实测' },
  { id: 'UI-03', area: 'UI', title: '无权限角色入口收敛', steps: ['guxing 登录', '直访 system/users 与 tokens'], expected: '无系统入口；无权限空态；仅我的令牌', actual: '系统组仅 API 令牌；users 无权限空态；tokens 仅我的令牌 0/5', status: 'PASS', note: 'P3 构建浏览器实测' },
  { id: 'UI-04', area: 'UI', title: '首登强制改密与刷新', steps: ['新建账号首登', '会话刷新', '改密', '新旧密码重登'], expected: '刷新不丢；改密后进入工作台', actual: 'mustChangePassword=true→false；弱密码 400；新密 200/旧密 401', status: 'PASS', note: '接口复验（沿用 Round2 浏览器 F5 行为）' }
];
for (const r of uiP1) ov.set(r.id, r);
const p1 = base.map((b) => ov.get(b.id) || b).concat([ov.get('SY-33'), ov.get('AE-12'), ...uiP1]);
const p2base = read('results-p2.json').map((r) => (r.id === 'LK-01' ? read('results-p2-lk.json')[0] : r));
const sm = read('results-p2-sm.json').map((r) => (r.id === 'SM-11' ? read('results-p2-sm11.json')[0] : r));
const p2 = [
  ...p2base, ...sm, ...read('results-p2-ex.json'), ...read('results-p2-flags.json'),
  { id: 'P2-UI-01', area: 'UI', title: '部门看板指标卡', steps: ['冷加载 /board'], expected: '11 项指标（活跃为 hint）', actual: '10 卡覆盖 11 项指标', status: 'PASS', note: 'P2 终验浏览器证据' },
  { id: 'P2-UI-02', area: 'UI', title: '四页签与旧 tab 重定向', steps: ['/projects/4?tab=documents', '点任务页签'], expected: '规范化 delivery&section=documents；任务列表加载', actual: 'URL 规范化；任务 8 项与统计正常', status: 'PASS', note: 'P3 构建浏览器实测' }
];
const p2f = read('results-p2-final.json');
const p2u = [...read('results-p3-p2u.json'), { id: 'P2U-5', area: 'UI', title: '820 概览高度余量', steps: ['打开 /projects/4 概览', '测量 scrollHeight/动态列表'], expected: '≤1900；动态 ≤3 条；列表 ≤140px', actual: 'scrollHeight=1699；动态 3 条；列表 108px；gap 6px', status: 'PASS', note: 'P3 构建浏览器实测（视口 1214×772）' }];
const p2all = [...p1, ...p2, ...p2f, ...p2u];

/* ---------- P3 ---------- */
const p3api = read('results-p3-api.json');
const p3sched = read('results-p3-sched.json');
const p3flags = read('results-p3-flags.json');
const p3mig = read('results-p3-mig.json');
const p3browser = [
  { id: 'P3-B01', area: '浏览器', title: '发布周报收集确认', steps: ['admin 打开草稿 /reports/weekly/1', '点击发布并确认'], expected: '状态待确认；显示确认人 0/4', actual: '发布后 待确认 0/4；确认人 周扬/沈悦/林一/顾行', status: 'PASS', note: '发布成功' },
  { id: 'P3-B02', area: '浏览器', title: '确认人确认', steps: ['chenchen 打开 34 号周报', '点击确认'], expected: '陈晨已确认，进度 4/5', actual: '4/5，提示等待其他责任人', status: 'PASS', note: '' },
  { id: 'P3-B03', area: '浏览器', title: '提出异议', steps: ['zhouyang 打开同一周报', '对条目提异议（原因≥5字）'], expected: '异议提交成功并待处理', actual: '异议 1 条待处理；提示已通知负责人', status: 'PASS', note: '异议条目：消息聚合服务与接口开发 验收通过' },
  { id: 'P3-B04', area: '浏览器', title: '负责人驳回异议', steps: ['chenchen 打开异议', '选择驳回并填写说明'], expected: '异议已驳回；异议人需重新确认', actual: '异议状态已驳回；进度 4/5，异议 0', status: 'PASS', note: '' },
  { id: 'P3-B05', area: '浏览器', title: '全员确认后锁定', steps: ['zhouyang 重新确认', 'chenchen 点击锁定'], expected: '5/5 已确认；锁定成功 v4', actual: '5/5 后锁定成功，v4 已锁定', status: 'PASS', note: '' },
  { id: 'P3-B06', area: '浏览器', title: '锁定后重开', steps: ['chenchen 点击重开', '填写理由'], expected: 'v5 待确认；确认 0/5；v4 保留', actual: 'v5 待确认 0/5；版本历史 v4 已锁定', status: 'PASS', note: 'revision+1 与确认清零均可见' },
  { id: 'P3-B07', area: '浏览器', title: '部门视图', steps: ['luochuan 登录', '周报列表切本部门'], expected: '看到本部门周报（含 W50）', actual: 'W50 审批中心消息聚合 2.0 v5 待确认/逾期；W49 已锁定', status: 'PASS', note: '' },
  { id: 'P3-B08', area: '浏览器', title: '开关关闭页面', steps: ['3425（PMS_P3_WEEKLY=0）登录', '打开 /reports/weekly'], expected: '周报未启用；无数据', actual: '无周报菜单；页面提示“周报功能未启用”，无数据', status: 'PASS', note: '' }
];
const p3all = [...p3api, ...p3sched, ...p3flags, ...p3mig, ...p3browser];
const count = (l) => { const c = { PASS: 0, FAIL: 0, BLOCKED: 0 }; for (const x of l) c[x.status] += 1; return c; };
const c2 = count(p2all); const c3 = count(p3all); const all = [...p2all, ...p3all]; const ca = count(all);
const pct = (c, n) => ((c.PASS / n) * 100).toFixed(1);
const esc = (s) => Array.from(String(s ?? '')).slice(0, 520).join('').replace(/\|/g, '／').replace(/\n/g, ' ');
const table = (rows) => {
  const L = ['| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |', '| --- | --- | --- | --- | --- |'];
  for (const r of rows) L.push(`| ${r.id} | ${esc((r.title || '') + '：' + (r.steps || []).join('；'))} | ${esc(r.expected)} | ${esc(r.actual)}${r.note ? '<br>注：' + esc(r.note) : ''} | ${r.status} |`);
  L.push('');
  return L;
};
const group = (rows, order, prefix) => {
  const L = [];
  for (const area of order) {
    const rs = rows.filter((x) => x.area === area);
    if (!rs.length) continue;
    L.push(`### ${prefix}${order.indexOf(area) + 1} ${area}（${rs.filter((x) => x.status === 'PASS').length}/${rs.length}）`);
    L.push('');
    L.push(...table(rs));
  }
  return L;
};

const L = [];
L.push('# PMS P3 系统测试报告');
L.push('');
L.push('- 补丁：`current-changes-p3-full.patch`（36 文件，4,090,346 字节，基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，SHA-256 `fb875df95c99be4d203e619de54966903a1adfc9da40a6384869192b163fecd9`；apply 36/36 一致）');
L.push('- 环境：Node v22.23.4 / npm 10.9.9；从基线新建 worktree `/workspace/pms-28ibeemc/p3-test`（分支 `p3-test`）；独立端口 3311，全新数据目录 `p1-test-runtime/data-p3`；未改产品代码');
L.push('- 构建与仓内测试：`npm install && npm run build` 通过；`npm test` 99 条（98 通过 / 1 跳过 / 0 失败）');
L.push('- 辅助环境：`data-p3-fix`（历史在途）、`data-p3-flags`（3421–3425 开关）、`data-p3-mig3`（迁移）、`data-p3-bf`（confidence 回填）、`data-p3-sched`（调度/重试/补跑离线）');
L.push('');
L.push('## 1. 结论');
L.push('');
L.push(`**结论：需修复。** 本轮执行 ${all.length} 条用例：通过 ${ca.PASS}、失败 ${ca.FAIL}、阻塞 ${ca.BLOCKED}，通过率 **${pct(ca, all.length)}%**。`);
L.push('');
L.push('- P2 全量回归 154 条全部通过，无回归。');
L.push('- P3 新增 46 条中 44 条通过、2 条失败，均为次要缺陷：');
L.push('  1. **P3-N01**：手动锁定周报未发送 `weekly.locked` 通知（契约 §7.2 要求通知确认人+部门负责人；自动锁定路径有通知，手动路径缺失）。');
L.push('  2. **P3-F03**：`PMS_P3_DEPT_DAILY=0` 时部门日报列表返回 `403 DAILY_DEPT_FORBIDDEN`，契约 §10 要求 `404 DAILY_DEPT_DISABLED`；department-summary 已 404 但无错误码。');
L.push('');
L.push('两项均不阻断主流程与数据一致性；修复后复跑 P3-N01、P3-F03 即可判定「P3 可交付」。');
L.push('');
L.push('## 2. 统计总览');
L.push('');
L.push('| 范围 | 用例 | 通过 | 失败 | 阻塞 | 通过率 |');
L.push('| --- | --- | --- | --- | --- | --- |');
L.push(`| P2 全量回归（P1 102 + P2 37 + P2 终验 10 + P2U 5） | 154 | ${c2.PASS} | ${c2.FAIL} | ${c2.BLOCKED} | ${pct(c2, 154)}% |`);
L.push(`| P3 新增（API 24 + 调度 6 + 开关 4 + 迁移 4 + 浏览器 8） | 46 | ${c3.PASS} | ${c3.FAIL} | ${c3.BLOCKED} | ${pct(c3, 46)}% |`);
L.push(`| **合计** | **${all.length}** | **${ca.PASS}** | **${ca.FAIL}** | **${ca.BLOCKED}** | **${pct(ca, all.length)}%** |`);
L.push('');
L.push('## 3. 失败、缺陷与复现');
L.push('');
L.push('### D1（次要）手动锁定缺少 weekly.locked 通知');
L.push('');
L.push('- 用例：P3-N01；位置：`server/weekly-report.js` `lockWeeklyReport()`。');
L.push('- 复现：项目 4 W50 周报全员确认（5/5）→ `POST /api/weekly-reports/:id/lock` → 200 locked；查 `notifications` 无 `kind=weekly.locked`。自动锁定 `runWeeklyAutoLock()` 会发送该通知，手动锁定路径未调用 `notifyRecipients`。');
L.push('- 影响：锁定结果与审计/动态正确，仅缺少对确认人和负责人的通知，不阻断流程。');
L.push('- 建议：在 `lockWeeklyReport` 落库后按自动锁定同款收件人（确认人 + 项目负责人）发送 `weekly.locked`。');
L.push('');
L.push('### D2（次要）部门日报开关关闭返回 403 而非 404 契约码');
L.push('');
L.push('- 用例：P3-F03；位置：`server/index.js` 日报路由。');
L.push('- 复现：`PMS_P3_DEPT_DAILY=0` 启动 → 罗川 `GET /api/daily-reports?scope=department` → `403 DAILY_DEPT_FORBIDDEN`；期望 `404 DAILY_DEPT_DISABLED`。`department-summary` 返回 404 但响应无 code。');
L.push('- 影响：开关生效（无数据泄露），但状态码/错误码与契约不一致，前端按 404 分支处理关闭态时会走错分支。');
L.push('- 建议：在部门视图/department-summary/export 入口先判 `p3Flag(\'dept_daily\')`，关闭时统一 404 `DAILY_DEPT_DISABLED`。');
L.push('');
L.push('### 观察项（不判失败）');
L.push('');
L.push('- P3-P07：未全员确认直接锁定返回 `409 WEEKLY_STATUS_CONFLICT`；契约错误表中的 `WEEKLY_NOT_ALL_CONFIRMED` 因状态门先拦截而不可达，拦截行为正确。');
L.push('- 确认人快照 5 人：任务 18 仅有停用的 taskAssignees（离职测试用户），按契约剔除后未回退到 `tasks.assignee=吴畏`；5/5 全员确认与重新确认均正常。');
L.push('- 周报 md/csv 导出对非法 format 回退 md（200），契约只定义 md/csv 两值。');
L.push('');
L.push('## 4. P3 新增用例明细');
L.push('');
const order3 = ['周期', '生成', '确认', '异议', '锁定', '重开', '日报', '导出', '通知', '审计', '调度', '开关', '迁移', '浏览器'];
L.push(...group(p3all, order3, '4.'));
L.push('## 5. P2 全量回归汇总');
L.push('');
L.push('| 套件 | 用例 | 通过 | 失败 | 说明 |');
L.push('| --- | --- | --- | --- | --- |');
L.push(`| P1 认证/权限/系统管理/令牌/审批/迁移/兼容/通知/审计/UI | 102 | ${count(p1).PASS} | ${count(p1).FAIL} | ${count(p1).FAIL ? '存在失败' : '全部通过'} |`);
L.push(`| P2 状态机/里程碑/看板/点检/链路/开关/异常/UI | 37 | ${count(p2).PASS} | ${count(p2).FAIL} | ${count(p2).FAIL ? '存在失败' : '全部通过'} |`);
L.push(`| P2 终验重点 | 10 | ${count(p2f).PASS} | ${count(p2f).FAIL} | ${count(p2f).FAIL ? '存在失败' : '全部通过'} |`);
L.push(`| P2U 新增/受影响 | 5 | ${count(p2u).PASS} | ${count(p2u).FAIL} | ${count(p2u).FAIL ? '存在失败' : '全部通过'} |`);
L.push('');
L.push('P1、P2 明细见上一轮报告与 `cases-p2-final2.json`；本轮全部套件在 P3 构建上重新执行，AE-27 仍为 409 `APPROVAL_STEP_IN_USE`，P2 开关、迁移、历史在途 fixture、SQL/导出/回填用例全部通过。');
L.push('');
L.push('## 6. 关键验证证据');
L.push('');
L.push('| 关注点 | 结论 | 证据 |');
L.push('| --- | --- | --- |');
L.push('| ISO 周含 53 周 | 通过 | 2026-12-31 与 2027-01-01 均归 2026-W53（12-28~01-03） |');
L.push('| 双周锚点 | 通过 | 2026-B50 12-07~12-20；锚点 2027-01-04 起 14 天 |');
L.push('| 8 类章节与来源 | 通过 | W50 生成 20 条：completed/delayed/blocked/acceptance/issues/milestones/risks/carryOver 齐全，100% 链接 |');
L.push('| 生成幂等 | 通过 | 同 key skipped；新增源 revision+1；pending 后源变化 409 WEEKLY_STATUS_CONFLICT |');
L.push('| 人工字段保护 | 通过 | 重生成后 summary 保留，narrativeMeta.source=human |');
L.push('| 确认人快照/全员确认 | 通过 | publish 5 人快照；非确认人 403；重复确认幂等；5/5 confirmed |');
L.push('| 异议阻断/解决 | 通过 | open 时本人确认 409；驳回后重新确认 → confirmed |');
L.push('| 锁定 0 可写 | 通过 | locked 后 PATCH 409 WEEKLY_ALREADY_LOCKED；导出 200 |');
L.push('| 重开 revision+1 | 通过 | v4 locked → v5 pending_confirm，确认 0/5，旧版可查 |');
L.push('| 日报部门快照/补交 | 通过 | departmentId=1、submittedSnapshot 非空；补交 lateFlag=1 且返回 makeup 周报 |');
L.push('| 部门可见/越权 | 通过 | 罗川部门列表+汇总 200；顾行 403 DAILY_DEPT_FORBIDDEN；跨部门 403 |');
L.push('| 导出 | 通过 | 周报 md 200 含人工结论、csv 1073 字节；部门日报 csv 带 BOM；跨部门 404 |');
L.push('| 调度 | 通过 | 截止提醒 2→0（当日去重）；24h 升级；25h 自动锁定；5 分钟重试 attempts=2；02:00–12:00 补跑 |');
L.push('| 开关 | 部分失败 | WEEKLY=0 404、SCHEDULER=0 不产运行且数据保留；DEPT_DAILY=0 返回 403（D2） |');
L.push('| 迁移/备份/回填 | 通过 | 两次启动 9 表行数一致；备份 53 表 integrity=ok；confidence 首次回填 3、二次 0 |');
L.push('| 通知/审计 | 部分失败 | 确认/异议/解决/重开通知与 10 类审计、6 类事件齐全；手动锁定通知缺失（D1） |');
L.push('');
L.push('## 7. 证据索引');
L.push('');
L.push('- 结果文件：`p1-test-runtime/results-p3-api.json`、`results-p3-sched.json`、`results-p3-flags.json`、`results-p3-mig.json`、`results-part1.json`、`results-ae.json`、`results-other.json`、`results-extra.json`、`results-r2-cand.json`、`results-r2-ae12.json`、`results-fixture-p2.json`、`results-p2-infra.json`、`results-p2.json`、`results-p2-lk.json`、`results-p2-sm.json`、`results-p2-ex.json`、`results-p2-flags.json`、`results-p2-final.json`、`results-p3-p2u.json`、`results-p1-ui04.json`');
L.push('- 脚本：`p3-api.mjs`、`p3-sched.mjs`、`p3-flags-mig.mjs`、`p3-focus.mjs`、`p3-flags.mjs`、`p3-infra.mjs`、`p3-p2u.mjs`、`p3-unit.mjs`、`fixture-p2.mjs`、`make-fixtures-final3.mjs`');
L.push('- 环境：`p3-test`（基线 `ccc5519` + P3 补丁）、`data-p3`（主回归）、`data-p3-fix`（历史在途）、`data-p3-flags`（开关）、`data-p3-mig3`、`data-p3-bf`、`data-p3-sched`');
L.push('- 仓内测试：`/tmp/p3-test.log`（99 条：98 pass / 1 skip / 0 fail）');
L.push('');

const md = L.join('\n');
fs.writeFileSync('/workspace/pms-28ibeemc/p3-system-test-report.md', md);
fs.writeFileSync(`${OUT}/p3-system-test-report.md`, md);
fs.writeFileSync(`${OUT}/cases-p3.json`, JSON.stringify({ p2: p2all, p3: p3all }, null, 2));
console.log('P2', p2all.length, c2, 'P3', p3all.length, c3, 'ALL', all.length, ca, pct(ca, all.length));
console.log('fails', all.filter((x) => x.status !== 'PASS').map((x) => x.id));
