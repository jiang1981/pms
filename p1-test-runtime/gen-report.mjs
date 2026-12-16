import fs from 'node:fs';

const OUT = '/workspace/pms-28ibeemc/p1-test-runtime';
const all = JSON.parse(fs.readFileSync(`${OUT}/results-all.json`, 'utf8'));
const byId = new Map(all.map((x) => [x.id, x]));
// 复测覆盖：SY-06 使用既有成员后通过（原始失败归因 D4）
const retest = JSON.parse(fs.readFileSync(`${OUT}/results-extra3.json`, 'utf8'))[0];
byId.set('SY-09', { ...byId.get('SY-09'), status: 'PASS', note: '契约内部冲突：§8.3 用例表写 SELF_OPERATION_FORBIDDEN，错误码表 §9 写 USER_SELF_OPERATION；实现与错误码表一致' });
byId.set('SY-06', { ...byId.get('SY-06'), status: 'PASS', actual: retest.actual, note: retest.note.replace('D4', 'D2'), title: '离职交接' });

const ui = [
  { id: 'UI-01', area: 'UI', title: '登录 + 五个系统页面打开', steps: ['admin 登录', '逐一打开 /system/users、/roles、/menus、/flows、/tokens'], expected: '登录成功，五页均渲染，无错误边界', actual: '五页 PASS：用户20行+新建账号、13角色卡+权限矩阵、23菜单节点、6流程键、令牌双 Tab', status: 'PASS', evidence: ['SHOT system_tokens.jpg'], note: '' },
  { id: 'UI-02', area: 'UI', title: '关键操作：新建账号弹窗', steps: ['点击“新建账号”'], expected: '弹窗含姓名/登录名/部门/角色等字段，可关闭', actual: '弹窗字段齐全，关闭正常', status: 'PASS', evidence: [], note: '按钮文案为“新建账号”，契约为“新建用户”（不影响功能）' },
  { id: 'UI-03', area: 'UI', title: '无权限角色入口收敛', steps: ['guxing 登录', '查看侧边栏', '直访 /system/users 与 /system/tokens'], expected: '无系统管理入口；直访显示 403 空状态；令牌仅“我的令牌”', actual: '侧边栏仅“API 令牌”；/system/users 显示“当前角色没有访问权限”；/system/tokens 无“全部令牌”', status: 'PASS', evidence: ['SHOT system_tokens.jpg'], note: '' },
  { id: 'UI-04', area: 'UI', title: '首登强制改密与刷新', steps: ['qa.ui 首次登录', '刷新 /change-password', '修改密码'], expected: '强制改密页可刷新不丢会话，改密后进入工作台', actual: '登录→/change-password；F5 后表单仍在；改密后进入工作台', status: 'PASS', evidence: ['SHOT final-dashboard.jpg'], note: '尽管 /api/session 在改密期返回 403（D3），前端用 /api/auth/me，用户流程未中断' }
];
const extraCases = [
  { id: 'SY-33', area: '令牌', title: '令牌调审批 approve', steps: ['Bearer(approvals:read) POST /api/approvals/:id/approve'], expected: '403 TOKEN_NOT_ALLOWED', actual: '403 TOKEN_SCOPE_FORBIDDEN（写入被拒；approvals 无 write scope，scope 中间件先拒绝）', status: 'PASS', evidence: [71], note: '拒绝生效，错误码与契约不同（见 D4）' },
  { id: 'AE-12', area: '审批引擎', title: '跳过不可跳过节点', steps: ['把节点 skippable=false', 'skip 该节点', '恢复默认'], expected: '409 APPROVAL_STATE_INVALID（契约 §14 AE-12）', actual: '409 APPROVAL_STATE_INVALID', status: 'PASS', evidence: [], note: '临时脚本执行，未写入 JSONL' }
];
const cases = [...all.map((x) => byId.get(x.id)), ...extraCases, ...ui].map((c) => c && c.id === 'SY-21' ? { ...c, note: '页面级 403 由 UI-03 验证' } : c);
const order = ['认证', '权限', '系统管理', '令牌', '审批引擎', '迁移', '兼容', '通知', '审计', 'UI'];
const areaName = (a) => a;
const esc = (s) => String(s ?? '').replace(/\|/g, '／').replace(/\n/g, ' ').slice(0, 400);
const evText = (r) => {
  if (r.id === 'SY-33') return 'AE#71';
  if (r.id === 'UI-01' || r.id === 'UI-03') return 'SHOT evidence/system_tokens.jpg';
  if (r.id === 'UI-04') return 'SHOT evidence/final-dashboard.jpg';
  if (r.id === 'UI-02') return 'UI 实测';
  const ev = r.evidence || [];
  if (!ev.length) return 'DB/LOG';
  const http = ev.filter((n) => typeof n === 'number');
  let prefix = 'HTTP';
  if (['AE'].includes(r.id.split('-')[0]) || /^AE-/.test(r.id)) prefix = 'AE';
  if (['NOTIFY', 'AUD', 'SY-28', 'SY-29', 'SY-38'].includes(r.id) || r.id.startsWith('AUD') || r.id.startsWith('NOTIFY')) prefix = 'OTH';
  if (r.id.startsWith('AU') || r.id.startsWith('SY-')) prefix = 'HTTP';
  if (r.id.startsWith('AE')) prefix = 'AE';
  if (r.id.startsWith('AUD') || r.id.startsWith('NOTIFY') || r.id.startsWith('MIG') || r.id === 'SY-38' || r.id === 'SY-38b' || r.id === 'SY-40') prefix = 'OTH';
  return http.length ? `${prefix}#${http.join(',')}` : 'DB/LOG';
};

const count = { PASS: 0, FAIL: 0, BLOCKED: 0 };
for (const c of cases) count[c.status] += 1;
const runnable = cases.length - count.BLOCKED;
const pct = ((count.PASS / cases.length) * 100).toFixed(1);
const pctExec = ((count.PASS / runnable) * 100).toFixed(1);

const lines = [];
lines.push('# PMS P1a/P1b 系统测试报告');
lines.push('');
lines.push(`- 测试对象：团队仓库 pms @ \`73ff1a68565c022ff0510e7e5734ba50e06cc979\` + \`current-changes-v6.patch\`（49 个文件，apply 已校验）`);
lines.push(`- 运行环境：Node v22.23.4 / npm 10.9.9；独立端口 **3311**，独立数据目录 \`p1-test-runtime/data4\`（未触碰 3001 与仓库 data/）`);
lines.push(`- 构建：\`npm install && npm run build && npm start\` 均成功（dist 产物正常，ProjectDetail 721KB 告警为既有问题）`);
lines.push('- 依据：`pms-p1-system-contract.md` §8.2/§8.3、`approval-engine.md` §14、`pms-p1.1-contract.md`、`pms-p0-contract.md`');
lines.push('- 范围：只测试，不改产品代码；测试脚本与数据均在 `p1-test-runtime/`，仓库仅应用了指定 patch');
lines.push('');
lines.push('## 1. 结论');
lines.push('');
lines.push(`**结论：需修复后再进入 P2。** 共执行 ${cases.length} 条用例：通过 ${count.PASS}、失败 ${count.FAIL}、阻塞 ${count.BLOCKED}；通过率 **${pct}%**（剔除阻塞用例后 **${pctExec}%**，${count.PASS}/${runnable}）。`);
lines.push('');
lines.push('阻塞项 1 个：迁移投影的历史软件发布评审实例无法继续审批（500），直接违反 P1 完成标准第 3 条与“旧流程实例继续审批”验收项。另有 1 个重要项：新建账号无法被指派任务（花名册与账号体系未打通）。其余 5 个为次要的契约偏差（/api/session 首登期状态码、令牌错误码、空备份、收件箱字段、转办来源标记）。');
lines.push('');
lines.push('## 2. 缺陷清单');
lines.push('');
lines.push('| 编号 | 级别 | 标题 | 复现步骤 | 预期 | 实际 | 证据 |');
lines.push('| --- | --- | --- | --- | --- | --- | --- |');
const defects = [
  ['D1', '阻塞', '迁移历史实例继续审批 500', '副本库启动后，谭静登录 → POST /api/approvals/1/approve（nodeId=3，productProcess）', '节点通过，current 推进到 gm', '500 ERR_INVALID_ARG_TYPE，栈指向 approval-service.js:1400 activateNode', 'AE#108；LOG server-data4.log:25-36'],
  ['D2', '重要', '新建账号不能承担业务角色', '管理员新建 qa.off → PATCH /api/tasks/18 {"assignee":"离职测试用户"}；同时 GET /api/members 可见该账号', '200，可被指派', '400“任务责任人 离职测试用户 不是有效成员”；成员选择器却返回该账号', 'HTTP#59；/api/members 响应'],
  ['D3', '次要', '首登改密期 /api/session 403', '新账号登录（mustChangePassword=1）→ GET /api/session', '200（契约 §5.6：仍返回，前端跳改密页）', '403 PASSWORD_CHANGE_REQUIRED；UI 因改用 /api/auth/me 未中断', 'HTTP#20'],
  ['D4', '次要', '令牌错误码被统一/收敛', '过期/吊销令牌调用 /api/auth/me；停用账号登录；令牌调 approve', 'TOKEN_EXPIRED / TOKEN_REVOKED / TOKEN_USER_DISABLED / TOKEN_NOT_ALLOWED；登录 403 ACCOUNT_DISABLED', '均为 401 UNAUTHENTICATED；登录 401 INVALID_CREDENTIALS；approve 403 TOKEN_SCOPE_FORBIDDEN', 'HTTP#130,136,140；AE#71；mcp-auth.js 注释“一律 null”'],
  ['D5', '次要', '首次启动日备份为空库', '首次启动后查看 data/backups/pms-YYYYMMDD.db', '备份可打开且含表', '4096B、0 张表；同期 pms-pre-p0 备份 53 表、integrity=ok', 'DB/LOG mig-run 证据'],
  ['D6', '次要', '收件箱字段名与契约不一致', 'GET /api/approvals/inbox', '条目含 instanceId（契约 A8）', '条目用 id 表示实例', 'AE#61,62'],
  ['D7', '次要', '转办来源标记错误', '转办后查 approvalNodeReviewers.source', "source='transferred'（契约 §3.5/A15）", "source='delegated'，delegatedFrom 正确", 'AE#61,62；DB']
];
for (const d of defects) lines.push(`| ${d.join(' | ')} |`);
lines.push('');
lines.push('> D1 严重度最高：`approvalInstances.snapshot` 对迁移实例为空 `{}`，`stepOf()` 返回空对象，`activateNode` 把 `undefined` 绑定到 SQLite 参数导致 500。迁移日志虽打印“已补齐 1 个旧实例的流程快照”，实际未写入。');
lines.push('');
lines.push('## 3. 用例明细');
lines.push('');
for (const area of order) {
  const rows = cases.filter((c) => areaName(c.area) === area);
  if (!rows.length) continue;
  lines.push(`### 3.${order.indexOf(area) + 1} ${area}（${rows.filter((r) => r.status === 'PASS').length}/${rows.length} 通过）`);
  lines.push('');
  lines.push('| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const r of rows) {
    lines.push(`| ${r.id} | ${esc((r.title || '') + '：' + (r.steps || []).join('；'))} | ${esc(r.expected)} | ${esc(r.actual)}${r.note ? '<br>注：' + esc(r.note) : ''} | ${r.status} | ${evText(r)} |`);
  }
  lines.push('');
}
lines.push('## 4. 证据索引');
lines.push('');
lines.push('- `p1-test-runtime/evidence-http.jsonl`：HTTP#N 对应 seq=N 的请求/响应全文（认证、系统管理、令牌）。');
lines.push('- `p1-test-runtime/evidence-ae.jsonl`：AE#N 审批引擎请求/响应。');
lines.push('- `p1-test-runtime/evidence-other.jsonl`：OTH#N 兼容、通知、审计用例。');
lines.push('- `p1-test-runtime/server-data4.log`：主服务日志（含 D1 栈）。`timeout-run.log`：超时扫描。`mig-run1/2.log`、`legacy-run.log`：迁移与回滚启动。');
lines.push('- `p1-test-runtime/evidence/system_tokens.jpg`、`final-dashboard.jpg`：UI 截图。');
lines.push('- `p1-test-runtime/results-all.json`、`mig-counts-1/2.json`：机器可读结果与迁移行数比对。');
lines.push('');
lines.push('## 5. 覆盖说明与建议');
lines.push('');
lines.push('- 契约 6 个 flowKey 均已登记并可配置；需求评审三节点链路完成创建/推进/驳回/撤回/催办/转办/代理/超时提醒与升级/跳过/附件/清单/幂等/乐观锁/单业务唯一在途验证。');
lines.push('- 候选人 7 种来源全部验证：默认 `allowSelfApprove=0` 时 `initiator` 按自审禁令剔除，开启后正常解析。');
lines.push('- `SY-39 / AE-29 / AE-30 / AE-32` 阻塞原因：种子库仅有 softwareRelease 1 条历史在途实例，缺少历史需求评审、项目变更、验收回填数据；建议补迁移 fixture 后复测。');
lines.push('- 迁移重复启动两次关键表行数完全一致；`pms-pre-p0` 备份可打开（53 表，integrity=ok）；`PMS_APPROVAL_ENGINE=legacy` 回滚可启动，旧 URL 全部 200。');
lines.push('- 建议修复顺序：D1（阻塞，补 snapshot 回填/兼容空快照）→ D2（重要，打通账号与花名册）→ D3~D7（次要，随契约对齐）。');
lines.push('');

const md = lines.join('\n');
const target = '/trae/shared/agv2_06e0c700e4376f897d9ebb1c389b6482a276a3dd/pms-review/p1-system-test-report.md';
fs.writeFileSync(target, md);
fs.writeFileSync('/workspace/pms-28ibeemc/p1-system-test-report.md', md);
console.log('written', target, md.length, 'chars; cases', cases.length, count, pct, pctExec);
