# S1 系统测试报告

- 测试对象：分支 `fix/whole-system-s0`，HEAD `8622f0e`（父 `4aa6f3c`）
- 测试日期：2026-12-18
- 测试方式：独立 worktree（`s1-test`）+ **真实升级路径**（先用 S0 代码 `4aa6f3c` 生成旧库，再用 S1 代码 `8622f0e` 启动迁移）+ 全量 `npm test` + 接口断言 + 真实 Chrome 浏览器走查（CDP 驱动，串行）
- 运行环境：Node 22.23.4；Chrome 157；S1 服务 `PORT=3321`；`PMS_AUTH_MODE=session`；`PMS_INITIAL_PASSWORD_MODE=random`；`PMS_APPROVAL_SCAN_MS=3600000`
- 旧库基线：S0 种子 26 个菜单、59 条 `roleMenus` 绑定、2 条 `update_menu` 审计；管理员在旧库中改过 `team-cockpit`、`project-board` 的名称/排序，用于验证迁移不覆盖管理员改动

## 一、结论

**仍需修复。**

用户列出的 6 项复验点中，5 项通过；**1 项升级路径缺陷需要修复**：在 S0 旧库升级到 S1 后，「交付」分组下 `upgrade-releases / upgrade-devices / upgrade-coverage` 的 `sortOrder` 仍保留旧分组的 10/20/30，未随新分组迁移为 30/40/50，导致：

- 升级库侧栏「交付」子项顺序为 **问题 → 升级发布 → 上位机软件 → 升级设备 → 覆盖看板**；
- 全新库顺序为设计值 **问题 → 上位机软件 → 升级发布 → 升级设备 → 覆盖看板**；
- 组内出现重复排序值（`issues` 与 `upgrade-releases` 同为 10，`software` 与 `upgrade-devices` 同为 20），拖拽排序与稳定顺序存在歧义。

该问题只影响「从 S0 升级」的部署，不影响全新安装；不影响数据与接口功能，属于信息架构落地不完整。

全量测试与构建与开发侧一致：`npm test` **210 项 / 209 通过 / 0 失败 / 1 跳过**；`npm run build` 成功（`✓ built in 7.08s`）。

## 二、结果总览

| 层级 | 用例数 | 结果 | 证据 |
| --- | --- | --- | --- |
| 全量自动化测试 `npm test` | 210 | 209 PASS / 0 FAIL / 1 SKIP | `s1-npm-test.txt` |
| 生产构建 `npm run build` | 1 | 通过 | `s1-build.log` |
| 接口 / 迁移断言 | 20 | 19 PASS / 1 FAIL | `s1-results-api.json` |
| 真实浏览器走查 | 16 | 15 PASS / 1 FAIL | `s1-results-browser.json`、`s1-shots/` |

> 两条 FAIL 均为同一根因：升级库「交付」子项 `sortOrder` 未迁移（接口 `IA-2b`、浏览器 `B1-order`）。

## 三、分项证据

### 1. 新 IA：侧栏顺序、分组与权限过滤

**一级顺序（admin）**：接口与浏览器均为
`我的工作(10) / 需求(20) / 项目(30) / 交付(40) / 经营（部门）(50) / 报告(60) / 系统(90)`，按 `sortOrder` 升序，已不再是「所有直达项整体排在分组之前」。

**分组内容**：

- 交付：问题 / 上位机软件 / 升级发布 / 升级设备 / 覆盖看板（5 项）
- 报告：日报 / 周报 / 日报审阅（3 项）
- 经营（部门）：单入口 `/operations`，不再占四个一级项
- 系统：包含「组织与成员」（`team-members` 从团队分组收口）

**不同角色可见性**：

| 角色 | 经营（部门） | 交付子项 | 说明 |
| --- | --- | --- | --- |
| admin / 罗川（teamManager） | 可见 | 5 项 | 有 `board:view`/`team:view`/`daily:viewDept` 等 + `upgrade:view` |
| 周扬（developer） | 不可见 | 5 项 | 无部门级权限，但开发角色本身有 `upgrade:view` |
| 沈悦（guest） | 不可见 | 问题、上位机软件（2 项） | 无 `upgrade:view` |
| 自定义审批角色（仅 `project:change:decide`+`workbench:view`） | 可见 | — | 新角色 `roleMenus` 12 行，`/api/menus` 含经营入口 |

**经营（部门）四页签**（浏览器，罗川）：

- `/operations` 自动落到 `/operations/portfolio`；
- 页签：项目组合 / 人员与日报 / 健康与预警 / 待我审批；
- 项目组合：项目数 3、风险项目 2、活跃 Issue 3，与 `/api/board/departments/1` 汇总一致；10 个指标卡齐全（项目数、按期率、风险项目、里程碑达成、点检覆盖率、活跃 Issue、平均确认进度、验收积压、任务风险、周状态覆盖）；
- 人员与日报：部门日报视图正常，页面无不属于 dept1 的邵宁、苏禾；
- 健康与预警：「团队健康矩阵」正常渲染，无 dept2 项目「客户 360° 视图升级」；
- 待我审批：面板显示临时任务与基线变更，页面正常。
- 仅审批权限账号：`/operations` 落到 `/operations/approvals`，页签只剩「待我审批」；直接访问 `/operations/portfolio` 显示无权限提示，不白屏。

截图：[s1-admin-sidebar.png](s1-shots/s1-admin-sidebar.png)、[s1-shen-sidebar.png](s1-shots/s1-shen-sidebar.png)、[s1-zhou-sidebar.png](s1-shots/s1-zhou-sidebar.png)、[s1-operations-portfolio.png](s1-shots/s1-operations-portfolio.png)、[s1-operations-people.png](s1-shots/s1-operations-people.png)、[s1-operations-health.png](s1-shots/s1-operations-health.png)、[s1-operations-approvals.png](s1-shots/s1-operations-approvals.png)、[s1-approver-operations.png](s1-shots/s1-approver-operations.png)、[s1-approver-denied.png](s1-shots/s1-approver-denied.png)。

**本节缺陷（IA-2b / B1-order）**：

| 环境 | 交付子项顺序 | sortOrder |
| --- | --- | --- |
| S0 旧库升级到 S1 | 问题 / 升级发布 / 上位机软件 / 升级设备 / 覆盖看板 | 10 / 10 / 20 / 20 / 30 |
| 全新 S1 库 | 问题 / 上位机软件 / 升级发布 / 升级设备 / 覆盖看板 | 10 / 20 / 30 / 40 / 50 |

根因：`server/menus.js` 中 `upgrade-releases`、`upgrade-devices`、`upgrade-coverage` 的 `legacy` 只声明了 `parentKey: 'upgrade'`，没有声明旧 `sortOrder`（10/20/30），因此字段级迁移不会更新排序；父级迁到 `delivery` 后与 `issues`、`software` 的排序值冲突。

修复建议：为这三个条目补 `legacy.sortOrder`（仅当库里仍等于旧种子值时迁移），或把新 `delivery` 子项排序整体上调以避免与旧值冲突；并补一条升级库断言。

### 2. 旧路由与旧菜单键

**旧路由重定向**（浏览器实测，最终地址正确、页面正常、控制台 0 异常、无 404/白屏）：

| 旧地址 | 最终地址 | 结果 |
| --- | --- | --- |
| `/board` | `/operations/portfolio` | PASS |
| `/team/cockpit` | `/operations/portfolio` | PASS |
| `/team/health` | `/operations/health` | PASS |
| `/reports/department?view=weekly` | `/operations/people?view=weekly` | PASS，`view=weekly` 参数保留 |

截图：[s1-redirect-board.png](s1-shots/s1-redirect-board.png)、[s1-redirect-cockpit.png](s1-shots/s1-redirect-cockpit.png)、[s1-redirect-health.png](s1-shots/s1-redirect-health.png)、[s1-redirect-people.png](s1-shots/s1-redirect-people.png)。

**旧菜单键下线但不断链**：

- `projects`、`project-board`、`upgrade`、`team`、`team-cockpit`、`team-health`、`department-reports` 共 7 行仍保留在 `menus` 表，`visible=0`，不再出现在 `/api/menus`；
- 旧库 `roleMenus` 59 条绑定在升级后全部仍存在（当前 97 条，`lost=0`）；
- 旧库 2 条 `update_menu` 审计仍存在，`entityId`（17、4）可解析到保留行，`target` 仍是管理员改名后的名称；
- 管理员改过名称/排序的旧行未被迁移覆盖：`team-cockpit` 名称仍为「驾驶舱（旧库审计）」，`project-board` 名称「部门看板（旧库审计）」、`sortOrder=99`。

### 3. 迁移幂等

- 首次启动完成迁移后，连续两次重启，全部菜单字段快照 diff 均为 **0**；
- 管理员通过接口把「上位机软件」改名为「上位机软件（管理员改名）」并把 `sortOrder` 改为 25，重启后仍保留；未改过的父级继续为 `delivery`；
- 同一轮重启后 `issues` 仍为「问题 / 10 / delivery」，未被重复改写；
- 二次重启后管理员改动仍保留。

证据：`s1-results-api.json` 的 `MIG-1` ~ `MIG-6`；旧库快照 `s1-old-db-snapshot.json`；全新库对照 `s1-fresh-menu-check.json`。

> 注意：MIG-6 验证的是「管理员改动不被覆盖」，与 IA-2b 的「旧默认排序未被迁移」是两个不同问题；前者通过，后者失败。

### 4. R-1：驳回必须填写原因

接口（罗川，`project:change:decide`）：

| 场景 | 实际结果 |
| --- | --- |
| 临时任务 `rejected` + `note=""` | 400，`驳回临时任务需要填写原因` |
| 临时任务 `rejected` + `note="   "` | 400 |
| 临时任务 `rejected` 不带 note | 400 |
| 临时任务 `rejected` + 正常原因 | 200，库状态 `rejected` |
| 基线变更 `rejected` + `note=""` / 空白 / 缺省 | 均 400，`驳回基线变更需要填写原因` |
| 基线变更 `rejected` + 正常原因 | 200，库状态 `rejected` |
| 通过审批不填意见 | 均 200（未被过度校验） |

前端（浏览器，经营（部门）· 待我审批）：点击「驳回」不填原因点「确认驳回」，出现 toast「驳回需要填写原因」，弹窗保持打开，与后端提示语义一致。截图：[s1-reject-empty.png](s1-shots/s1-reject-empty.png)。

### 5. 驾驶舱能力合并后的回归

以罗川（dept1，department scope）实测：

- 指标完整性：`projects / onTimeRate / risk / progress / milestones / checkins / issues / acceptance / statusUpdate / tasks / generatedAt / window / basis / freshness` 全部存在；
- 项目组合汇总与列表接口一致：`projects.total=3`，`/api/projects?departmentId=1` 总数 3；状态计数求和 3；`risk red+yellow=2`，项目列表 health 统计 2；
- Issue 汇总一致：`/api/issues?departmentId=1` 中活跃（open/in_progress/reopened）3、open 2，与看板 `issues.active=3 / open=2` 一致；
- 权限范围：罗川访问 `/api/board/departments/2` 与 `/api/projects?departmentId=2` 均 403 `DEPARTMENT_FORBIDDEN`；dept1 看板泳道不含 dept2 项目 `PM-2026-003`；`scope.dataScope='department'`。

### 6. 全量测试与浏览器走查

- `npm test`：210 项，209 通过，0 失败，1 跳过（跳过项为 P2 验收流程，与 S1 无关）；
- `npm run build`：通过；
- 浏览器走查 16 条：15 PASS / 1 FAIL（仅交付排序一项）；旧路由 4 条全部无 404/白屏/控制台异常。

## 四、复现命令

```bash
# 1) S1 worktree
git worktree add s1-test -b s1-test 8622f0e
cd s1-test && npm install && npm ci --prefix mcp-server
npm test && npm run build

# 2) 用 S0 代码生成旧库（另建 s0-old worktree，HEAD 4aa6f3c）
git worktree add s0-old -b s0-old 4aa6f3c
# seed-old-db.mjs：启动 S0 服务、管理员改两个旧菜单名/排序、写入审计、生成快照

# 3) 用 S1 代码升级旧库并做接口/迁移断言
node s1-runtime/s1-verify.mjs

# 4) 浏览器走查（S1 服务 3321）
node s1-runtime/s1-browser.mjs
```

## 五、残留问题与建议

### R-1（本次阻塞项）：升级库「交付」子项排序未迁移

- 影响：从 S0 升级的部署侧栏顺序与全新库/设计不一致，且组内 `sortOrder` 重复；
- 范围：仅升级库；全新库正确；
- 建议：在 `server/menus.js` 为 `upgrade-releases`、`upgrade-devices`、`upgrade-coverage` 增加 `legacy.sortOrder: 10/20/30`（保持「管理员改过则不覆盖」的字段级迁移规则），或统一上调 `delivery` 子项排序；
- 回归建议：在 `test/s1.test.mjs` 增加「旧库升级后交付子项顺序与 sortOrder 唯一递增」断言。

### 其他观察（非阻塞）

- 服务端 `/api/team/cockpit` 仍保留，但新 UI 已不再使用（页面 `TeamCockpit.tsx` 删除）；旧 API 不影响功能，可作为后续清理项。
- 旧菜单行与旧 `roleMenus` 绑定保留策略符合「不断链」预期；`roleMenus` 从 59 增至 97 属于新菜单授权追加，不是旧绑定丢失。
- `npm test` 的 1 条跳过为 P2 验收流程，属预期。

## 六、证据文件

- 全量测试日志：`s1-npm-test.txt`
- 构建日志：`s1-build.log`
- 接口 / 迁移明细：`s1-results-api.json`
- 浏览器走查明细：`s1-results-browser.json`
- 旧库快照：`s1-old-db-snapshot.json`
- 全新库对照：`s1-fresh-menu-check.json`
- 浏览器截图：`s1-shots/`（14 张）

> 以上文件位于 `/workspace/pms-28ibeemc/`；被测代码 worktree 为 `/workspace/pms-28ibeemc/s1-test`（分支 `s1-test`，HEAD `8622f0e`），未修改任何产品代码。
