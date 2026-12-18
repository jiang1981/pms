# S0 整改系统测试复验报告

- 测试对象：分支 `fix/whole-system-s0`，HEAD `4aa6f3c`（基线 `main` `51bb17c`）
- 测试日期：2026-12-18
- 测试方式：独立 worktree（`s0-test`）+ 独立数据目录启动 PMS 服务 + 全量 `npm test` + 接口断言 + 真实 Chrome 浏览器走查（CDP 驱动，同一窗口串行）
- 运行环境：Node 22.23.4；Chrome 157；PMS `PORT=3320`；`PMS_AUTH_MODE=session`；`PMS_INITIAL_PASSWORD_MODE=random`；`PMS_APPROVAL_SCAN_MS=3600000`
- 数据基线：种子数据 + 测试自建夹具（隐藏项目/Issue、评审中与已撤回需求、待审批临时任务/基线变更、新建角色与新账号）

## 一、结论

**可交付。**

用户列出的 6 项复验点全部按预期通过：

| # | 复验项 | 结果 |
| --- | --- | --- |
| 1 | 需求详情白屏 / 各状态 / reviewing 评审决策弹窗 / 无 React #310 | 通过 |
| 2 | 数据范围（承担任务即可见、无关系不可见、`departmentId` 越权 403、SLA 同样受限） | 通过 |
| 3 | 驾驶舱 admin 与罗川分别收敛，部门外成员/项目不出现，指标口径一致 | 通过 |
| 4 | 团队健康按 scope 过滤，返回链接不再指向已重定向路由 | 通过 |
| 5 | 待我审批面板按权限显隐，两类审批可处理、驳回需原因、自提不出现 | 通过（后端 note 强校验列为残留） |
| 6 | 新建角色写 `roleMenus`、新账号菜单非空、追加权限后新菜单出现 | 通过 |

全量测试与构建结果与开发侧一致：`npm test` **206 项 / 205 通过 / 0 失败 / 1 跳过**；`npm run build` 成功（`✓ built in 6.97s`）。

存在 2 项非阻塞残留与 1 项口径说明，见第五节。

## 二、结果总览

| 层级 | 用例数 | 结果 | 证据 |
| --- | --- | --- | --- |
| 全量自动化测试 `npm test` | 206 | 205 PASS / 0 FAIL / 1 SKIP | `s0-npm-test.txt` |
| 生产构建 `npm run build` | 1 | 通过 | `s0-build.log` |
| 接口断言（S0 复验脚本） | 21 | 20 PASS / 1 WARN / 0 FAIL | `s0-results-api.json` |
| 真实浏览器走查 | 17 | 17 PASS / 0 FAIL | `s0-results-browser.json`、`s0-shots/` |

> 说明：跳过项为用例 5「验收流程」（P2 里程碑与验收契约落地后补齐），属预期跳过，与 S0 无关。

## 三、分项证据

### 1. 需求详情白屏与各状态渲染

**接口准备**：以陈晨登录后读取 `/api/requirements/review-config`（3 个流程节点），按默认评审人构造 `chain` 调用 `POST /api/requirements`，创建 `REQ-2026-007`，返回 **201** 且库状态为 `reviewing`；另通过接口创建 `REQ-2026-008` 后调用撤回接口，补出 `withdrawn` 状态。

**浏览器逐状态渲染**（真实 Chrome，逐页打开并采集控制台）：

| 页面 | 身份 | 预期 | 结果 |
| --- | --- | --- | --- |
| `/requirements/2` 草稿（本人） | 林一（admin） | 正常渲染草稿 | PASS |
| `/requirements/1` 他人草稿 | 林一（admin） | 出现「这条需求还在他人草稿中，无法查看」提示，不白屏 | PASS |
| `/requirements/4` 已通过 | 周扬 | 正常渲染 | PASS |
| `/requirements/5` 已驳回 | 苏禾 | 正常渲染 | PASS |
| `/requirements/6` 已转项目 | 苏禾 | 正常渲染 | PASS |
| `/requirements/8` 已撤回 | 陈晨 | 正常渲染「已撤回」 | PASS |
| `/requirements/7` 评审中 | 周扬 | 详情渲染，点击「去评审」弹出「评审 REQ-2026-007」决策弹窗 | PASS |

- 他人草稿提示实际页面文案：「数据加载失败 / 这条需求还在他人草稿中，无法查看」，属正常错误态而非白屏。
- 评审决策弹窗截图：[req-reviewing-modal.png](s0-shots/req-reviewing-modal.png)；弹窗包含需求标题、业务价值、验收标准、通过/驳回、逐项评审要点与评审意见。
- 7 个页面全部采集 `Runtime.consoleAPICalled`、`Runtime.exceptionThrown`、`Log.entryAdded`，**未出现 React #310 / Minified React error / hooks 顺序错误**。
- 相关截图：[req-draft-own.png](s0-shots/req-draft-own.png)、[req-draft-other.png](s0-shots/req-draft-other.png)、[req-approved.png](s0-shots/req-approved.png)、[req-rejected.png](s0-shots/req-rejected.png)、[req-converted.png](s0-shots/req-converted.png)、[req-withdrawn.png](s0-shots/req-withdrawn.png)。

### 2. 数据范围

| 用例 | 实际结果 | 结论 |
| --- | --- | --- |
| 沈悦（p1 负责人，p2/p3/p4 任务承担人）列表 | `projects=4 / issues=7 / requirements=0` | PASS，与产品确认口径一致 |
| 沈悦看不到无关项目/Issue | 隐藏项目 `S0-UNRELATED`、隐藏 Issue `S0-ISS-UNRELATED` 均不在列表 | PASS |
| 每个可见项目均有直接关系 | `tasks/projectMembers/issues/owner` 交叉核对，无关系项目 0 个；`canViewAll=false` | PASS |
| 无关系用户 邵宁 / 苏禾 | 均看不到隐藏项目、隐藏 Issue 与沈悦负责项目 | PASS |
| `?departmentId=2` 越权筛选 | `projects`、`issues`、`/api/issues/sla/summary` 三接口均 **403 `DEPARTMENT_FORBIDDEN`** | PASS |
| 罗川 `?departmentId=1` 本部门筛选 | 200 | PASS |

补充：`/api/issues?departmentId=2` 与 `/api/issues/sla/summary?departmentId=2` 的 403 响应体 code 均为 `DEPARTMENT_FORBIDDEN`，证明 SLA 汇总没有绕过部门越权校验。

### 3. 驾驶舱收敛与口径一致

| 指标 | admin（林一） | 罗川（dept1） |
| --- | --- | --- |
| `scope.memberCount` | 12 | 10 |
| `scope.teamCount` | 2 | 1 |
| `management.projects.total` | 5 | 3 |
| `dataScope` | `all` | `department`，`departmentIds=[1]` |

- 罗川 `pipeline` 内项目负责人全部属于 dept1 团队；`reports.missing` 不含邵宁、苏禾。
- 同页口径一致：驾驶舱 `projects.total/issues.total = 3/4`，与 `/api/projects`、`/api/issues` 列表返回 `3/4` 完全一致。
- 浏览器视觉复核：罗川驾驶舱显示「共 1 个团队 / 10 名成员」，不出现 dept2 项目「客户 360° 视图升级」与邵宁、苏禾；admin 驾驶舱可见该项目。截图：[cockpit-luo.png](s0-shots/cockpit-luo.png)、[cockpit-admin.png](s0-shots/cockpit-admin.png)。

### 4. 团队健康过滤与链接

- 罗川 `/api/health/overview` 返回项目 2 个，与 `/api/management/overview` 的 `health.projects` 数量一致；不含 `departmentId=2` 的项目；admin 视角项目数更多。
- `/api/management/changes-risks` + `dataQuality.acceptance` 共 15 条链接：
  - 以 `/changes`、`/alerts`、`/acceptances` 开头的链接 **0 条**；
  - 全部为有效路由：`/workbench`、`/projects/:id`、`/issues/:id`；
  - 其中 2 条 Issue 链接为 `/issues/2`、`/issues/3`（有效详情页，不属于被重定向的旧路由）。
- 浏览器打开 `/team/health`（罗川）正常渲染「健康与负荷」，页面不出现 dept2 项目与邵宁、苏禾。截图：[team-health-luo.png](s0-shots/team-health-luo.png)。

### 5. 待我审批

**权限口径**：周扬（developer，无 `project:change:decide`）/ 罗川（teamManager，有该权限）。接口 `/api/session` 权限列表核对通过。

| 用例 | 实际结果 | 结论 |
| --- | --- | --- |
| 无权限用户是否显示面板 | 周扬工作台无 `h2「待我审批」` 面板 | PASS |
| 有权限用户显示面板 | 罗川工作台出现「待我审批」，含临时任务与基线变更 | PASS |
| 自己发起的基线变更 | 接口返回 `applicant=罗川` 的行，但面板不显示（前端按 `applicant !== actorName` 过滤） | PASS |
| 临时任务/基线变更可审批 | 通过后行消失，数据库状态 `approved` | PASS |
| 驳回需原因 | 空原因点击「确认驳回」→ toast「驳回需要填写原因」，弹窗保持打开；填写原因后驳回成功 | PASS（UI 层） |

- 面板截图：[workbench-luo.png](s0-shots/workbench-luo.png)；空原因拦截：[workbench-reject-empty.png](s0-shots/workbench-reject-empty.png)。
- 无权限用户工作台截图：[workbench-zhou.png](s0-shots/workbench-zhou.png)。

### 6. 角色菜单

- `POST /api/system/roles`（`permissions=['issue:view']`）→ `roleMenus` 绑定 **11** 行；`POST /api/system/users` 建号成功；新账号 `GET /api/menus` 返回 **6** 个菜单（非空）。
- `PATCH /api/system/roles/:id` 追加 `workbench:view` → `roleMenus` 由 **11 → 12**，`/api/menus` 出现 `workbench` 入口。
- 浏览器复核新账号：
  - 追加前侧栏含「Issue/需求/日报…」等 6 个入口，**不含「我的工作」**；
  - 追加 `workbench:view` 后侧栏出现「我的工作」，页面可正常打开。
- 截图：[menu-before.png](s0-shots/menu-before.png)、[menu-after.png](s0-shots/menu-after.png)。

## 四、复现命令

```bash
# 1) 准备 worktree（已在本次测试完成）
git worktree add s0-test -b s0-test 4aa6f3c
cd s0-test && npm install && npm ci --prefix mcp-server

# 2) 全量测试与构建
npm test          # 206 tests / 205 pass / 0 fail / 1 skipped
npm run build     # ✓ built

# 3) 启动被测服务（独立数据目录）
PORT=3320 PMS_DATA_DIR=/workspace/pms-28ibeemc/s0-runtime/data \
PMS_AUTH_MODE=session PMS_TRUSTED_CIDRS='' \
PMS_INITIAL_PASSWORD_MODE=random PMS_APPROVAL_SCAN_MS=3600000 \
node server/index.js

# 4) 接口断言 + 浏览器走查
node s0-runtime/s0-verify.mjs
node s0-runtime/s0-browser.mjs
```

## 五、残留问题与口径说明

### R-1（中）驳回原因仅前端强校验，后端未强制

`POST /api/temp-tasks/:id/decision` 与 `POST /api/baseline-changes/:id/decision` 只校验 `result ∈ {approved,rejected}`，`note` 由 `text(req.body?.note)` 读取，允许为空。接口直接提交 `{result:'rejected'}` 返回 200 并落库；UI 的 `ApprovalQueue` 会 toast 拦截空原因。

- 影响：绕过 UI 直接调用接口可以产生「无原因驳回」，与「驳回需原因」的业务约束不一致。
- 建议：在两处 decision handler 中增加 `if (result==='rejected' && !text(req.body?.note)) throw httpError(400,'请填写驳回原因')`。

### R-2（低）事项链接包含 Issue 详情

管理视图返回的 15 条链接中有 2 条指向 `/issues/:id`。它们不是被重定向的旧路由（`/changes`、`/alerts`、`/acceptances` 已清零），可正常打开；但与「应指向 `/workbench` 或项目详情」的严格措辞存在差异。若验收要求只允许两类目标，可改为指向所属项目详情。

### R-3（说明）罗川驾驶舱出现 dept2 成员「林一」

林一（系统管理员，`departmentId=2`）同时是 dept1 项目 `PM-2026-001`、`PM-2026-004` 的任务承担人，也是 `ISS-2026-005` 的负责人。`managementScope` 会把「部门内项目的负责人/成员/任务承担人」纳入人员口径，因此林一出现在罗川驾驶舱的成员与日报缺失名单中。

- 该行为符合已确认的 `dataScope = 本部门 + 项目成员` 口径，不属于越权；
- 若按「严格部门成员」解释，则会表现为部门外成员出现，需要产品再次确认口径。

### R-4（低）审批列表接口未按权限拦截读取

`GET /api/temp-tasks?status=pending`、`GET /api/baseline-changes?status=pending` 对无 `project:change:decide` 的用户也返回 200（仅按项目可见性过滤），面板显隐完全依赖前端 `can('project:change:decide')`。真正的决策接口已分别由 `assertProjectReviewer` / `assertPermission('project:change:decide')` 保护，且后端会拒绝「审批自己发起的基线变更」。

- 影响：无权限用户可读取待审批列表数据，但不能审批；
- 建议：如需收紧，给两个 GET 接口补同样的权限断言。

### R-5（说明）跳过用例

`npm test` 中 1 条跳过为「验收流程」（P2 里程碑与验收契约落地后补齐），与 S0 无关。

## 六、证据文件

- 全量测试日志：`s0-npm-test.txt`
- 构建日志：`s0-build.log`
- 接口断言明细：`s0-results-api.json`
- 浏览器走查明细：`s0-results-browser.json`
- 浏览器截图：`s0-shots/`（16 张）

> 以上文件均位于本次测试工作区 `/workspace/pms-28ibeemc/` 下；被测代码 worktree 为 `/workspace/pms-28ibeemc/s0-test`（分支 `s0-test`，HEAD `4aa6f3c`），未修改任何产品代码。
