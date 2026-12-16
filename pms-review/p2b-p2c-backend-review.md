# PMS P2b + P2c 后端评审（累积补丁 v9）

> 评审日期：2026-12-16　范围：P2b（里程碑 + 项目周状态）、P2c（部门看板 + 双周点检）
> 结论：**需先修**。3 个阻塞、12 个重要、10 个次要；阻塞项修完并回归后即可进入 P2d。
> 只读评审，未改动仓库代码；验证脚本与临时库在 `/tmp/review/`（不入仓）。

---

## 0. 评审方法与材料

| 项 | 值 |
| --- | --- |
| 补丁 | `current-changes-v9-full.patch`（1,321,426 B，73 文件，26,367 insertions / 2,407 deletions），基线 `73ff1a6`，干净克隆 `git apply` 通过（0 失败） |
| P2b/P2c 增量 | v8→v9 实测 **29 文件**（新增 `milestone-service.js 552`、`status-updates.js 194`、`status-window.js 74`、`p2b-migration.js 116`、`board-service.js 721`、`management-checkin-service.js 508`、`p2c-migration.js 102`、`p2-flags.js 29`、`scripts/rollback-p2.mjs 84`；`index.js` +约 260、`alerts.js`、`approval-service.js`、`project-state-machine.js`、`project-summary.js`、`rbac.js`、`menus.js`、前端 5 文件、`test/p1.test.mjs`） |
| 测试 | `npm test` → **59 tests / 57 pass / 2 skip / 0 fail**（16.1s），与 `changes-v9.md` 一致 |
| 迁移 | 76 张表；`schemaMeta` 5 条 `p2.*`；同一数据目录重启两次：76→76 表、里程碑 4→4、`schemaMeta` 5→5，重启 642ms |
| 动态环境 | 每个场景独立 `PMS_DATA_DIR` + 真实 HTTP + `node:sqlite` 直连；`alerts/run` 通过 `body.date` 注入日期 |
| 对照 | `pms-p2-contract.md` §3/§4/§5/§7/§10/§12、`department-board.md` §1/§2/§4/§5、附录 A/B |

动态脚本：`/tmp/review/dyn-p2c-1..5.mjs`（看板与 0 差异、点检、里程碑、P2a 回归、开关、提醒、重启迁移）。

---

## 1. 结论摘要

| 级别 | 数量 | 关键项 |
| --- | --- | --- |
| 阻塞 | 3 | B1 新写路径审计失败仍落库；B2 列表缺 15 个 `ProjectSummary` 字段（0 差异不成立）；B3 CSV 导出按泳道截断、413 不可达 |
| 重要 | 12 | 指标不随筛选；BAC 加权与卡片矛盾；锚点前产生未来周期；提醒漏项目负责人 / 缺 due 事件；`expectedVersion` 覆盖不足；手工里程碑无法挂叶子；变更审批路径不同步里程碑；看板 N+1；`window` 无效；幂等重放 409；下钻健康维度恒空；开关不隐藏菜单/前端 |
| 次要 | 10 | 见 §5 |

**已成立的部分**（逐项验证过，不是"看起来对"）：里程碑派生幂等（连跑 2 次 created 4→0）、派生名/日期只读 409、达成缺叶子/缺点检 409、同日重复点检 409、关闭保留点检记录、任务删除联动里程碑、周状态周五 18:00 / 周一 09:00 窗口与同周 `revision+1`、`narrativeState` 不改健康分、看板 `project/self → 403 BOARD_FORBIDDEN`、跨部门 403、部门不存在 404、下钻跨部门 404、`includeSub=0`、`PMS_P2_STATE/MILESTONE/BOARD=0` 的 503/404、迁移单事务与重启幂等、P2a 的 B1/B2 与 I1–I10 基本保持。

但 P2b/P2c 的**写路径事务、列表读模型、导出完整性、指标筛选口径、点检周期与提醒对象**五块与契约不一致，其中三项达到阻塞级别。

---

## 2. 阻塞项

### B1　里程碑点检 / 双周点检 / 周状态：审计失败后业务已落库（无事务）

**位置**
- `server/milestone-service.js:494-535`（先 INSERT checkpoint → UPDATE 里程碑 → `auditMilestone` → `emitMilestone`）
- `server/management-checkin-service.js:317-375`（先 INSERT checkin → `auditWrite` → `emitActivity`）
- `server/status-updates.js:118-192`（先 upsert → `UPDATE projects.lastStatusUpdateAt` → `auditWrite` → `emitActivity`）
- 路由均无事务包裹：`server/index.js:5984-5989`（POST checkin）、`:6090-6110`（POST 周状态）、`:6070-6076`（POST 里程碑点检）

**动态证据**（`dyn-p2c-4.mjs`，对 `systemAuditLogs` 建失败触发器模拟审计不可用）

```
D7 status-update audit down 500 {"code":"ERR_SQLITE_ERROR"}
   rows 0 -> 1   lastStatusUpdateAt 2026-12-16T08:40:42.932Z
D8 checkpoint audit down    500 {"code":"ERR_SQLITE_ERROR"}
   milestoneCheckpoints 0 -> 1
D9 checkin audit down       500 {"code":"ERR_SQLITE_ERROR"}
   managementCheckins 0 -> 1
```

对照：P2a 的状态迁移已修好（`A5 pause with audit down 500` 且 `before/after {status:in_progress, version:1}` 完全一致，事务在 `server/index.js:5844-5872`），说明团队已有正确范式，只是 P2b/P2c 新服务未套用。

**影响**：接口返回 500、前端提示失败，但库里已经多了一条**不可改不可删的里程碑点检**或一条"已点检"的双周记录；周状态还会把 `projects.lastStatusUpdateAt` 改掉。这是 P1 建立的"审计不可用 → 写请求 500 且业务不落库"不变量的回归，且 P2b 点检按契约 append-only，污染只能人工清库。

**修复建议**：三个服务入口统一包 `BEGIN IMMEDIATE`（或抽 `withTransaction`），把"业务写入 + 审计 + 事件"放同一事务；审计抛错回滚。补 3 条用例：审计触发器失败 → 500 且四张表行数不变。

---

### B2　列表项没有并入 `ProjectSummary`：看板/列表/详情"逐字段 0 差异"验收不成立

**位置**
- `server/projects-query.js:414-449`（`toListItem` 只输出 `progress/selfProgress/health/taskStats` 等 P1 字段）
- `server/project-summary.js:95-137`（详情/看板/下钻使用的完整 `summary`）

**动态证据**（同一项目 id=4，管理员）

```
list keys    id,code,name,...,progress,selfProgress,confirmedProgress,expectedProgress,health,taskStats,daysLeft,myRole,...
summary keys id,code,name,owner,departmentId,...,milestoneStats,issueStats,checkin,statusUpdate,acceptance,activeApproval,nextActions,blockers,warnings,actions,version,verdict,...

missing in list (15):
statusLabel, milestoneStats, issueStats, checkin, statusUpdate, acceptance,
activeApproval, nextActions, blockers, warnings, actions, version, verdict,
mergedRequirementIds, isLocked
```

列表项里 `nextActions` 为 `undefined`，看板卡片里是 `{key:'my-tasks'}`；`checkin.status` 列表为 `undefined`，看板/详情为 `due`。

**影响**：契约 §7.1 要求"列表项在 `ProjectSummary` 之上加 capabilities…"、§7.4 要求 `checkin.status`、`nextActions[0].key` 等在列表/看板/详情/下钻完全相等，§12.3 把"逐字段 0 差异"作为 P2 验收项。当前只有"看板↔详情↔下钻"同源（三者都走 `loadProjectSummary`），**列表不是**，P2c 交付说明里的"0 差异"仅覆盖了看板内部。

**修复建议**：`toListItem` 复用 `loadProjectSummary` 的 summary 字段（或把 `summaryOf` 抽成纯函数，列表批量装配），至少补齐 §7.4 点名的 10 个字段；补一条"20 个项目 × 10 字段逐字段比对"用例。

---

### B3　CSV 导出用"泳道已截断的 items"生成：导出行静默缺失，5000 行上限不可达

**位置**
- `server/board-service.js:395-401`（`items: lane.items.slice(0, laneSize)`，默认 20、最大 50）
- `server/board-service.js:633-654`（`projects` 类型 `board.lanes.flatMap(lane => lane.items)`）
- `server/board-service.js:655-683`（`checkins` 类型 `getManagementCheckins({size:100})`，最多 100 行）
- `server/board-service.js:701-703`（截断之后才判断 `rows.length > 5000`）

**动态证据**（`dyn-p2c-3.mjs`，向部门 1 插入 25 个 planning 项目，共 28 个项目）

```
A9  board big 200  28 个项目；lanes [["planning",26,20,true],["in_progress",1,1,false],["completed",1,1,false]]
A10 csv projects   rows 22   （缺 6 个项目；提示行 + 表头 + 22 行）
A11 csv laneSize=50 rows 28  （导出结果取决于渲染参数，而非数据量）
```

**影响**：导出文件首行写着"# 口径：… 28 个项目"，实际只有 22 行，用户无法感知缺失；`EXPORT_TOO_LARGE` 在 `projects` 类型下永远不可能触发（最多 5 泳道 × 50），`checkins` 类型最多 100 行；契约 §12.3"导出 CSV 行数、列、口径说明与页面一致；超限 413"无法通过。属于管理报表的静默数据缺失。

**修复建议**：导出走独立查询（按筛选条件直接 `SELECT` 全量列表，不受 `laneSize` 限制），在组装 `rows` 之前判断 5000；`checkins` 用分页游标取全量或 `COUNT` 预检。补一条"26 个项目导出 26 行 + 5001 行 → 413"用例。

---

## 3. 重要项

### I1　11 项指标里 6 项用未筛选集合，与泳道/风险/Issue 口径分裂

**位置**：`server/board-service.js:403-407`（`active/inProgress/overdueActive/statusCounts` 取 `baseSummaries`）、`:467-476`（`projects.total/各状态` 取 `baseSummaries`）、`:438-442`（`checkinCoverage/statusUpdateCoverage` 取 `baseSummaries`）、`:477-481`（`onTimeRate/risk` 取 `inProgress/filtered`）、`:436-442`（里程碑/Issue/验收/任务用 `filtered`）。

**动态证据**（`dyn-p2c-1.mjs`，部门 1 共 3 个项目）

```
?health=red
  metrics.projects = {total:3, planning:1, in_progress:1, completed:1, active:2}   # 未筛选
  metrics.risk     = {red:1, yellow:0, top:[项目4]}                                # 已筛选
  lanes.count      = [1]                                                          # 已筛选
  metrics.issues.open = 2                                                          # 已筛选
?status=completed
  metrics.projects.total = 3   lanes = [["completed",1]]
```

**影响**：契约 department-board §2 规则"所有计数在应用筛选（部门/负责人/状态/健康/时间窗）后计算，`total` 为当前范围总数"。现在同一响应内 `total=3` 而泳道只有 1 张卡、风险只有 1 个项目；M1/M2/M6/M9 与 M3/M5/M7/M8/M10 两套分母，指标卡与筛选结果互相矛盾。M6 点检覆盖率、M9 周状态覆盖率也会把被筛掉的项目算进分母。

**修复建议**：明确"指标是否随筛选变化"（契约口径是随筛选），统一用 `filtered`（点检覆盖率若需全部门口径，单独返回 `scopeTotal`）；补"筛选后指标可复算"用例。

---

### I2　M4 平均确认进度与卡片/分段自相矛盾：BAC 加权=0%，卡片 7%/39%

**位置**
- `server/board-service.js:152-163`（`bacTotals` 只按 `tasks.confirmedProgress` 加权）
- `server/board-service.js:409-424`（`progress.weighted` 用 `bacTotals`，`buckets` 用 `item.progress.confirmed`）
- `server/projects-query.js:366-378`（`progressOf`：`rollup.confirmedProgress > 0 ? rollup : viewed.progress` 回落）

**动态证据**（`dyn-p2c-1.mjs` / `dyn-p2c-4.mjs`）

```
B1 metrics.progress = {"weighted":0,"buckets":[1,1,0,0,1]}
   同一响应卡片确认进度 = 7%（项目2）、39%（项目4）
D5 叶子任务 confirmedProgress 全 0；项目进度回落 task.progress 后 = 39
```

**影响**：契约 §2 M4"Σ项目已确认BAC / Σ项目BAC"与 §7.1 `progress.confirmed` 必须是同一口径。现在"平均确认进度 0%"与"3 个项目分别 7/39/100%"同时出现；`buckets` 也按卡片值分档，加权值却为 0。根因是 `rollup` 为 0 时列表回落到旧 `projectProgress(task.progress)`，而看板指标和里程碑只认 `confirmedProgress`。

**修复建议**：统一 `progress.confirmed` 的回落规则（要么都回落、要么都不回落），M4 直接对 `filtered[].progress.confirmed` 按项目 BAC 加权，不再单独写 SQL；补"指标加权 = 卡片加权"断言。

---

### I3　锚点（2027-01-04）之前就产生"未来周期"，点检写入未来周期且立刻算"已点检"

**位置**：`server/management-checkin-service.js:77-96`（`index = Math.max(0, floor(offset/14))`，早于锚点归入第 0 期）、`:161-195`（`status = latest ? done : overdue ? ... : due`）、`:304`（`const period = checkinPeriodAt()`）、`:314-343`（按该期 INSERT）。

**动态证据**（今天 2026-12-16，`dyn-p2c-1.mjs` / `dyn-p2c-2.mjs`）

```
B1 period = {"start":"2027-01-04","end":"2027-01-17","checkinDue":"2027-01-20","overdue":false}
B1 metrics.checkins = {"coverage":0,"done":0,"due":2,"overdue":0,"total":2}
C3 创建点检 201 {"rev":1,"period":"2027-01-04","periodEnd":"2027-01-17"}
C5 库内行 periodStart=2027-01-04 revision=1/2
C9 看板卡片 [[2,"done","罗川","2027-01-20"],[4,"due",null,"2027-01-20"],...]
C1 alerts/run（真实今天）= {"managementCheckins":{"reminders":0,...}}   # 但看板显示 2 个项目"待点检"
```

**影响**：①上线首月（12-16 ~ 01-03）所有活跃项目在看板显示"待点检"、覆盖率恒 0；②部门负责人现在点"记录点检"会把记录写进 2027-01-04 周期，并让该周期在真正到来时显示"已点检"，等于跳过一次真实点检；③提醒在锚点前永不触发（`today < periodEnd` 直接返回），页面状态与提醒行为矛盾；④`GET /api/management-checkins` 默认也落在未来周期。

**修复建议**：早于锚点时返回"无当前周期"（`not_required`/`period:null`），`POST` 在无周期时 409 `CHECKIN_PERIOD_CLOSED`；或把锚点配置改为"首个已开始周期"，并在迁移里给一个不晚于今天的默认值。补"今天 < 锚点 → 不出现 due、不允许写入"用例。

---

### I4　点检提醒只发部门负责人，漏项目负责人；due 提醒不写 `activityEvents`

**位置**：`server/management-checkin-service.js:496-505`（常规提醒 `notify({recipient: manager})` 只发部门负责人）、`:476-495`（升级只发 `system:audit` 名单）。

**动态证据**（默认锚点，`POST /api/alerts/run {date:'2027-01-17'}`）

```
reminders: 项目2/3/4 kind=due
notifications: management_checkin_todo → 邵宁（部门2）、罗川（部门1）×2
项目 owner：项目2=周扬、项目3=林一、项目4=陈晨 —— 均未收到 management_checkin_*
升级 2027-01-27：management_checkin_overdue → 林一 ×3（仅审计管理员）
activityEvents：无 management_checkin.due 记录（只有 escalate 分支的 overdue）
```

**影响**：契约 department-board §4.4"站内通知部门负责人 **+ 项目负责人**"，pms-p2-contract §5.2"给部门负责人 + 项目负责人发站内通知，写 `management_checkin.due/overdue` 事件"。项目负责人不知道要被点检，P4 工作台也无法消费"待点检"事件；事件字典附录 B 明确列出 `management_checkin.due/overdue`。

**修复建议**：常规提醒 `notify` 部门负责人 + 项目负责人（项目负责人按 `projects.owner` 或 `projectMembers.role=manager` 解析）；`due` 分支补 `emitActivity('management_checkin.due')`，升级分支同时抄送部门负责人。

---

### I5　`expectedVersion` 只覆盖 `projects.version`，任务/Issue 变化不触发 409：快照 stale 保护形同虚设

**位置**：`server/management-checkin-service.js:307-312`（只比较 `projects.version`）；`projects.version` 只在状态迁移时 +1（`server/project-state-machine.js:384-386`、`:435-446`），任务 PATCH/日报/Issue 都不递增（`server/index.js:6201-6310` 等）。

**动态证据**（`dyn-p2c-5.mjs`）

```
项目2 version=1；把叶子任务 confirmedProgress 25 → 80 后
POST /api/management-checkins {expectedVersion:1} → 201
快照 confirmed=21（用户打开抽屉时看到的是 7%）
```

**影响**：契约 §4.3 的卖点是"提交时服务端重算；与 `expectedVersion` 不一致 → 409 `CHECKIN_SNAPSHOT_STALE`，返回最新快照与差异"。现在只有项目状态迁移会让它 409；任务进度、验收、Issue 变化都不会，用户可能在自己没看过的数字上落一条"已点检"快照，且快照与抽屉里展示的数值不一致（无差异提示）。

**修复建议**：给项目引入"数据版本"（如 `MAX(tasks.updatedAt, issues.updatedAt, projects.version)` 的指纹或 `projects.dataVersion`，任务/验收/Issue 写入时递增），`expectedVersion` 比较该指纹；或在返回里带 `snapshotAt` 与差异字段供前端二次确认。

---

### I6　手工里程碑无法挂叶子任务：没有写 `tasks.milestoneId` 的接口

**位置**：`server/milestone-service.js:65-73`（`leavesOf` 仅认 `tasks.milestoneId = milestone.id` 或派生根任务）；`server/index.js:6201-6275`（任务 PATCH 可写字段里没有 `milestoneId`）；`:6031-6038` 建里程碑也不接收任务列表。

**动态证据**（`dyn-p2c-4.mjs`）

```
D6 POST /api/tasks/{leaf} {milestoneId:5,title:'叶子任务改名'} → 200
   返回 task.milestoneId = null（被忽略）
   GET /projects/4/milestones → 手工里程碑B leaves=0，达成必然 409 MILESTONE_NOT_READY
```

**影响**：契约 §4.2.5"手工里程碑：`source=manual`，可自由命名/改期；任务通过 `tasks.milestoneId` 挂入"，§4.4 B3/B4 也假定可挂。当前手工里程碑永远 0 进度、无法达成，只能当"装饰品"；前端若提供"关联任务"入口，会静默无效。

**修复建议**：任务 PATCH/POST 增 `milestoneId`（校验同项目、一个任务一个里程碑、无跨项目），或新增 `PUT /api/projects/:id/milestones/:mid/tasks`；补"手工里程碑挂 2 个叶子 → 进度=叶子 BAC 加权、可达成"用例。

---

### I7　变更审批生效路径不同步/不清理派生里程碑；删除任务只保护了直连删除

**位置**：`server/project-change.js:444-470`（审批生效时改任务标题/日期/删除任务，无任何 `projectMilestones` 处理）；对照 `server/index.js:6276-6295`（直连任务 PATCH 才同步名称/日期）。

**影响**：契约 §4.2.3"任务改名/改期 **在审批通过后同步**"、§4.2.4"派生任务删除 → 无点检的派生里程碑删除；有点检/已达成 → cancelled 保留"。走 `change_structure` 审批改名/改期/删除根任务时，里程碑保持旧名称/旧日期；删除根任务时 `derivedTaskId ON DELETE SET NULL` 让派生里程碑变成孤儿（`leafCount=0`、永远 planned），`derive` 也不会重建（按 `derivedTaskId` upsert）。直连 PATCH 已实现，反而让"审批路径更不安全"。

**修复建议**：把 `index.js:6276-6295` 与删除联动抽成 `syncDerivedMilestoneForTask(task)`，在 `project-change.js` 的 update/delete 分支同样调用；补"通过变更审批改名/删除根任务"用例。

---

### I8　看板 N+1：逐项目 `loadProjectSummary`，契约"≤10 条聚合 SQL、不随项目数增长"不成立

**位置**：`server/board-service.js:379-383`（`for (const row of projectRows) loadProjectSummary(req, row.id)`）；单项目内部又含 `milestoneStats`（`server/milestone-service.js:175-181` → `listMilestones` → 每条里程碑一次 `lastCheckpoint` 查询 `:88-93`）、`managementCheckinSummary`（`:161-196`，2 条）、`statusUpdateSummary`（`server/status-updates.js:42-67`，1–2 条）、`issueStats/acceptanceStats`（`server/project-summary.js:16-39`，2 条）、`projectListItem`（`server/projects-query.js:646-653` → `buildContext` 每次全量加载 tasks/departments/changes/approvals）。

**动态证据**：28 个项目 54ms（本机、无并发、任务少），说明单机尚可，但查询数与项目数线性相关；项目 4（10 任务/4 里程碑）单项目内部已 >15 条 SQL。

**影响**：契约 §7.2 明确"查询数不随项目数增长：单请求 ≤10 条聚合 SQL（验收断言）"，§12.5 也要求"列表请求 SQL 数 ≤10、不随项目数增长"。100+ 用户、3 个部门、单部门 20–30 个项目时，一次看板会把几百条 SQL 串在同一个请求里，且每个项目重复加载全量 tasks。

**修复建议**：实现契约里的 `loadProjectSummaries(ids)` 批量聚合（一次 tasks、一次 acceptance、一次 issue、一次 milestone、一次 checkin、一次 statusUpdate、一次 approval，健康批算），看板/列表/详情头共用；先加一个"SQL 计数 ≤10"的测试钩子。

---

### I9　`window=30|60|90|custom` 被接受但完全不生效

**位置**：`server/board-service.js:489`、`:499`（仅回显 `query.window`）；`milestoneTotals`（`:196-220`）、`issueTotals`（`:165-181`）没有任何时间窗参数。

**动态证据**：`?window=30` 与 `?window=current` 的 `metrics.milestones/issue/overdue` 完全一致（同一请求两次结果相同，脚本未打印差异）；代码中 `window` 未参与任何过滤条件。

**影响**：契约 department-board §2"另有 `window=30|60|90|custom` 可覆盖时间相关指标"、§3.1 筛选表。前端给了时间窗选择器，用户切换后数字不变，属于"假筛选"。

**修复建议**：把 `window` 落到 M5/M7/M8 的 `dueDate`/`createdAt` 区间；`custom` 走 `from/to` 校验；未实现的窗口先不暴露给前端。

---

### I10　审批类 transition 的幂等重放被"在途审批"守卫挡住：同键重复提交返回 409 而非同一审批

**位置**：`server/project-state-machine.js:503`（`if (running.close) throw 409 APPROVAL_IN_PROGRESS`，位于 `createInstance` 之前）、`:518-521`（默认键每次随机）；`server/approval-service.js:1329-1337`（`running` 命中会返回同一实例）。

**动态证据**（`dyn-p2c-3.mjs`）

```
A1 complete#1           202 {"mode":"approval","id":2}   (Idempotency-Key: fixed-key-1)
A2 complete#2 同 key    409 {"code":"APPROVAL_IN_PROGRESS"}   # 期望 202 + id 2
A3 驳回后无 key 重提    202 {"id":3,"same":false}              # B1 修复有效
```

**影响**：契约 §12.1"`Idempotency-Key` 重复返回同一审批"未满足。审批服务本身已实现重放，状态机的 `running.close` 守卫在它之前短路；前端网络重试/双击会看到 409，需要额外容错（虽然不会产生重复审批）。

**修复建议**：先查幂等键命中（`running` 则直接返回该实例 202），再判断 `running` 冲突；或在 `createInstance` 前把 `running.close` 改成"仅当幂等键不同才 409"。

---

### I11　下钻抽屉的 `health.dimensions` 恒为空数组

**位置**：`server/board-service.js:579-584`（`dimensions: summary.health?.dimensions || []`）；`server/project-summary.js:116`（`health: item.health`）；`server/projects-query.js:326-349`（`slimHealth` 不含 `dimensions`）。

**动态证据**

```
GET /api/board/departments/1/projects/4
health = {score:52, level:"red", reasons:[...], dimensions:[]}
```

**影响**：契约 department-board §3.3 抽屉区块 1"健康分与维度"、§5.2 响应示例带 `dimensions:[{key:'schedule',...},{key:'milestone',...}]`。抽屉里维度图/列表永远空，健康解释力退化为一个分数。

**修复建议**：下钻时调用 `computeProjectHealth(id, {withDimensions:true})`（或让 `loadProjectSummary` 支持 `withDimensions`，契约 §7.2 已设计该参数）。

---

### I12　开关只关接口，不关菜单/前端视图；`PMS_P2_TRACE` 无消费方

**位置**：`server/index.js:5905-5912`（board/checkins 404）、`:5992-5999`（milestone/status-updates 404）、`:5829-5831`（state 503）；`server/menus.js:11`（`project-board` 菜单无条件种子，`permissionKeys:['board:view']`）；`server/p2-flags.js:7-20`（trace 默认 true）；全仓 `grep p2Flag('trace')` 0 命中。

**动态证据**：`PMS_P2_BOARD=0` 时 `/api/board` 404，但菜单树仍下发 `/board`；`PMS_P2_MILESTONE=0` 时详情前端不知道开关，仍渲染里程碑视图（服务端无 `flags` 下发）。

**影响**：契约 §10.3"`PMS_P2_BOARD=0`（0：`/board` 菜单隐藏，接口 404）"、"`PMS_P2_MILESTONE=0`（0：里程碑接口 404，详情隐藏里程碑视图）"。当前回滚后会留下"可点但 404"的入口；`PMS_P2_TRACE` 属于 P2d，但开关文件已声称支持，需明确未实现。

**修复建议**：菜单下发按 `p2Flag('board')` 过滤；`GET /api/session` 或 `/api/meta` 返回 `p2Switches()`，前端按开关隐藏页签/视图；`p2-flags.js` 注释里标注 trace 未接线。

---

## 4. 次要项

| # | 项 | 位置 | 说明 |
| --- | --- | --- | --- |
| S1 | 周状态"到期"从周五 18:00 起算 | `server/status-window.js:35-43`、`server/status-updates.js:52-54` | 契约 §5.1 是"周一 09:00 未更新 → `statusUpdateDue=true`"；实现 `due` 周五 18:01 就为真，`overdue` 才对齐周一 09:00。看板 M9 不受影响，但工作台提示会提前 2.5 天 |
| S2 | 补交窗口只有周一 09:00–24:00 | `server/status-window.js:51-65` | 契约 §5.1/§4.5 字面是"周一 09:00 后"，测试 `P2c-B3` 也把周日断为单周期。若用户周一没上线，上一周永远补不了；建议"周一 09:00 之后整周可补" |
| S3 | `management_checkin.created` payload 缺字段 | `server/management-checkin-service.js:360-375` | 附录 B 要求 `{checkinId,departmentId,periodStart,conclusion,progressSnapshot}`；实际 `{projectId,periodStart,periodEnd,revision,conclusion,checkinBy}`，`checkinId/departmentId/progressSnapshot` 缺失 |
| S4 | M11 数据新鲜度不含点检 | `server/board-service.js:444-454` | 契约 department-board §2 M11"项目、任务、Issue、点检"四源取最大 `updatedAt`，SQL 只 UNION 前三张表 |
| S5 | CSV `metrics` 只有 10 行 | `server/board-service.js:688-699` | 契约 11 项指标，缺"里程碑临期/任务风险/数据新鲜度"等；导出的"口径"与页面 10 卡不完全对应 |
| S6 | 里程碑 `missed` 手写状态会被读取派生覆盖 | `server/milestone-service.js:81-87`、`:520-522` | 点检 `result=missed` 写库 `status='missed'`，但 `viewOf` 只要 `dueDate>=today` 就重算为 `in_progress/planned`；详情显示与库内状态不一致 |
| S7 | 看板默认部门取"用户所在部门"而非"我负责的部门" | `server/board-service.js:69` | 契约 §1.1"缺省取我负责的部门"；`departmentIdOf(actorName, user.departmentId)` 在"跨部门管理者"场景会打开错误部门 |
| S8 | 部门负责人不能点检下级部门项目 | `server/management-checkin-service.js:262-269` | 契约 §5.2"只能点检本部门（**含下级**）项目"；实现要求 `managerId` 严格等于项目所在部门负责人，父部门负责人对子部门项目 403 |
| S9 | `GET /api/board/.../checkins` 与 §5.3 结构不符 | `server/index.js:5934-5949`、`server/management-checkin-service.js:385-416` | 契约 §5.3 返回"每项目 status/lastCheckin/snapshotDiff + summary"；实现返回 §5.5 的原始记录列表，`status/owner` 参数被忽略，`includeSub` 未生效（只用 `access.department.id`）。前端当前未调用，影响有限 |
| S10 | 导出审计的 requestId/IP 恒空 | `server/board-service.js:717-718` | 使用了不存在的 `req.context`，应为 `req.auditContext`；审计里 requestId/ip 为空，难追溯 |
| S11 | 卡片内嵌整份 `summary`，响应膨胀 | `server/board-service.js:340` | 3 张卡响应 15,614B，去掉 `card.summary` 为 3,870B（75% 是重复）；20 卡/泳道时约 100KB+，契约 §12.5 的 200KB 约束虽针对详情，但看板会先撞上 |
| S12 | 迁移直接改种子菜单路径 | `server/p2c-migration.js:98-99` | `UPDATE menus SET path=NULL WHERE key='projects' AND path='/projects'` 与 P1 B3"种子只插不改"的原则冲突；一次性、可重复执行，但会覆盖管理员改过的父菜单路径。建议改为"仅当子菜单不存在时"迁移 |

---

## 5. P2a 修复复验

| P2a 项 | 结果 | 证据 |
| --- | --- | --- |
| B1 驳回后重提返回旧实例 | **已修** | `A3 resubmit after reject 202 → id 3 (same=false)`；默认键改为随机（`project-state-machine.js:518-521`），审批服务对非 running 实例派生 `#retry` 键（`approval-service.js:1327-1338`） |
| B2 状态动作与审计不同事务 | **已修（状态机）** | `A5 pause with audit down → 500`，`projects` 前后均 `in_progress/version 1`；事务在 `index.js:5844-5872`；审批动作走 `createInstance` 内部事务 + `afterCreate`（`approval-service.js:1352,1451`）。**但 P2b/P2c 新写路径复发了同类问题，见 B1** |
| I1 capabilities 与 actions 两套判定 | **已修** | `capabilities` 由 actions 派生（`project-state-machine.js:807-846`，`enabledOf`） |
| I2 abort 缺"项目属于其部门" | **已修** | `isDepartmentManagerOf` 改为 `departments.managerId` 精确匹配（`project-state-machine.js:251-258`） |
| I3 自动完成回落绕过门槛 | **已修** | `escalateAutoClose` 失败抛 409 `AUTO_CLOSE_APPROVAL_UNAVAILABLE`（`index.js:4958-4968`）；`syncProjectAutoComplete` 有阻塞/里程碑门槛并写 `version+1` 与 `project.closed`（`project-lifecycle.js:802-839`） |
| I4 暂停未静音提醒 | **已修** | `evaluateAlerts` 只选 `planning/in_progress`（`alerts.js:477-479`）；用例 `P2a-F4` 通过 |
| I5 L1 指定评审人空候选 | **已修** | `approval-service.js:279-284` 对 `specified` 报 `FLOW_REVIEWER_EMPTY` |
| I6 L6 图标白名单 | **已修** | `system-admin.js:526-527` 已含 `ListTree/KeyRound` |
| I7 P2 开关/回滚脚本 | **部分修复** | `P2_STATE=0 → 503`、`P2_MILESTONE/BOARD=0 → 404`（`index.js:5905-5912,5992-5999`）；`rollback-p2.mjs` 存在并导出 5 张新表；仍缺 `p2.trace` 与菜单/前端隐藏（见 I12） |
| I8 双结论来源 | **已修** | 前端只读 `brief.verdict`（`src/pages/ProjectDetail.tsx:1951-1957`） |
| I9 自动完成缺版本/事件 | **已修** | `project-lifecycle.js:827-839`（`version+1`、`statusChangedAt`、`project.closed`） |
| I10 令牌审计 actorType | **已修** | `audit-write.js:34`（token + service → `service`） |

**回归结论**：P2a 的修复没有被 P2b/P2c 破坏；但 B2 的事务不变量没有被新服务继承，这是本轮最需要警惕的"范式回退"。

---

## 6. 契约验收对照（§12.2 / §12.3）

| 验收项 | 结果 | 说明 |
| --- | --- | --- |
| `derive` 幂等，连跑 3 次数不增 | ✅ | `M1/M2`：created 4→0，total 4 |
| 一级任务改名/改期同步 | ⚠️ | 直连 PATCH 同步（`D2`：改名后里程碑名即时变化），**变更审批路径不同步**（I7） |
| 里程碑进度与叶子 BAC 加权一致 | ✅ | `M3` 与手算一致（`confirmedProgress` 全 0 → 0） |
| 生成前后项目进度差 0 | ⚠️ | 生成不改项目进度，成立；但项目进度回落 `task.progress` 导致与里程碑 0% 并存（I2） |
| 达成缺验收/缺点检 409 | ✅ | `M5` `MILESTONE_NOT_READY`；`M9` 无叶子 409 |
| 达成后 `actualDate/achievedBy` | ✅ | `M6` 写 `achieved`；同键重复 409 `CHECKPOINT_DUPLICATE`（`M7`） |
| 快照一致 + 并发修改 409 | ⚠️ | 项目状态迁移会 409（`C2`）；任务/Issue 变化不会（I5，`E4` 201） |
| 逾期提醒每周期 ≤2 次、点检后停止 | ✅ | `P2c-B2` 用例 + `C2/C4` 去重；但提醒对象缺项目负责人（I4） |
| 11 指标可复算、与列表/详情 0 差异 | ❌ | 指标不随筛选（I1）、加权矛盾（I2）、列表缺字段（B2）、下钻维度空（I11） |
| `dataScope` 五档、跨部门 403、不可见 404 | ✅ | `B3`：`BOARD_FORBIDDEN`/`DEPARTMENT_FORBIDDEN`/`DEPARTMENT_NOT_FOUND`/`PROJECT_NOT_FOUND` 全部符合 |
| 指标 → 卡 → 抽屉 ≤3 次点击、空态/提示条 | ⚠️ | 后端具备；指标卡点击下钻未接线（`changes-v9.md` 已列为遗留） |
| 导出列/行/口径一致、超限 413 | ❌ | 导出按 `laneSize` 截断、413 不可达（B3） |
| 迁移/回滚演练 | ⚠️ | 迁移单事务、重启幂等（E1/E2 ✅）；回滚脚本只导出+打印开关，未校验 `schemaMeta.p2.*` 是否存在（`rollback-p2.mjs:46-58`），`p2.trace` 未实现 |

---

## 7. 建议修复顺序（进入 P2d 前）

1. **B1**：三个服务包事务；补审计失败用例（半天量级，风险最低、收益最大）。
2. **B3**：导出改独立全量查询 + 先判 5000；补 26 行与 5001 行用例。
3. **B2**：`toListItem` 复用 `ProjectSummary` 批量装配，补齐 §7.4 字段；加 20 项目 × 10 字段比对。
4. **I3**：锚点前返回无周期；补"今天 < 锚点"用例。
5. **I1 + I2**：统一筛选口径与 `progress.confirmed` 回落规则，指标由同一 `filtered` 集合复算。
6. **I4 + I5**：提醒对象与事件；`expectedVersion` 换数据指纹。
7. **I6 + I7**：`tasks.milestoneId` 写入口；变更审批路径同步/清理里程碑。
8. **I8**：批量 `loadProjectSummaries` + SQL 计数断言（可与 P2d 的读模型一起做）。
9. 其余重要/次要随 P2d 收口。

其中 1–3 修完即可认为 P2b/P2c 达到"可继续 P2d"；4–8 建议在 P2d 首个 PR 一并处理，避免 P2d 的链路接口继续复用有偏差的读模型。

---

## 8. 附：动态验证脚本索引

| 脚本 | 覆盖 |
| --- | --- |
| `/tmp/review/dyn-p2c-0.mjs` | 启动、种子、`p2.*` schema、菜单/权限、配置 |
| `/tmp/review/dyn-p2c-1.mjs` | 看板指标、泳道、过滤口径、0 差异、403/404、CSV |
| `/tmp/review/dyn-p2c-2.mjs` | 周状态窗口/revision/409、双周点检快照/revision/403、里程碑派生/达成/关闭 |
| `/tmp/review/dyn-p2c-3.mjs` | P2a 幂等/审计事务回归、开关 404/503、导出截断、提醒去重与升级 |
| `/tmp/review/dyn-p2c-4.mjs` | 里程碑同步、审计失败三接口、手工里程碑挂任务、看板响应体积 |
| `/tmp/review/dyn-p2c-5.mjs` | 重启迁移幂等、任务变更后的 stale 检测、点检列表 revision |
