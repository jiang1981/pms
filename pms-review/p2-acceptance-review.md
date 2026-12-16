# PMS P2 整体验收评审（P2e + 全阶段收口）

> 评审日期：2026-12-16　范围：P2a 状态机 → P2b 里程碑/周状态 → P2c 看板/点检 → P2d 链路 → P2e 四页签/交付/动态
> 结论：**需修复**。1 个阻塞（聚合 SQL 硬指标不成立且自检计数失真）、6 个重要、9 个次要；其余硬指标与上轮阻塞项均已实测通过。
> 只读评审，未改动仓库代码；验证脚本、临时库与浏览器测量在 `/tmp/review/`（不入仓）。

---

## 0. 评审方法与材料

| 项 | 值 |
| --- | --- |
| 补丁 | `current-changes-p2-full.patch`，基线 `73ff1a6`；SHA-256 实测 `e40d4c90896093d792a3e68a6ce128bdc4a9d6fe3c86ef076adae11794561df7`（与开发提供一致） |
| 应用 | 干净克隆 + `git apply`：**87/87 文件全部落地**（47 新增 / 38 修改，0 失败；仅 2 处 “new blank line at EOF” 警告） |
| 增量 | 与 v9 全量树 `diff -rq`：新增 `entity-links.js 1007`、`p2d-migration.js 271`、`transaction.js 22`、`detail-tabs.ts 64`、`Drawer/EntityLink/ProjectCard/TraceBreadcrumb/TraceLinksPanel/trace-links.css`；`index.js +616`、`project-summary.js +114`、`ProjectDetail.tsx +487`、`board-service.js +22`、`types.ts +198` |
| 依赖/构建 | `npm ci` 通过；`npx tsc --noEmit` **0 错误**；`npm run build`（tsc + vite）**成功**，有 1 条 >500KB chunk 警告 |
| 测试 | `npm test` → **79 tests / 77 pass / 2 skip / 0 fail**（23.8s） |
| 迁移 | 同一数据目录重启两次：表 77→77、`schemaMeta p2.*` 7→7、`projectRequirements` 17→17、`dedupeKey` 重复 0→0，完全一致 |
| 动态环境 | 每场景独立 `PMS_DATA_DIR` + 真实 HTTP 会话（登录/改密/CSRF）；库内校验用 `node:sqlite`；20 个项目 = 4 个种子 + 16 个 SQL 克隆（含任务） |
| 浏览器 | `/opt/google/chrome/chrome --headless=new` + CDP，1440×900，测量概览首屏/总高、页签点击、前进后退、旧 `?tab=` 重定向 |
| SQL 计量 | 在进程内 import `server/db.js` 后包裹 `db.prepare/exec` 计数，再 import `index.js` 发真实请求——统计**实际** SQL，而非代码里的手工埋点 |

对照文档：`pms-p2-contract.md` §3/§4/§6/§7/§10/§11/§12、`department-board.md` §1/§2/§3/§4/§5、`traceability.md`。

---

## 1. 结论摘要

| 级别 | 数量 | 关键项 |
| --- | --- | --- |
| 阻塞 | 1 | B1 聚合 SQL 硬指标不成立：真实 1636→3999 条/请求，自检固定 8，测试断言建立在自证埋点上 |
| 重要 | 6 | I1 详情瘦身在 UI 未落地（永远 `?full=1`，A6 接口 404）；I2 点检 CSV 仍按 100 行截断；I3 `window` 未实现且契约字段被删；I4 动态页缺“只看本链路”+ 部门负责人看不到日报视图；I5 批量验收部分失败不刷新、不报成功数；I6 确认进度取消回落导致存量项目直接归零 |
| 次要 | 9 | 页签 push/replace 与契约文字不符；旧 `daily` 与冲突 `view` 组合；提醒文案；未知 types 静默忽略；日报视图无截断提示；coverage 比率口径未文档化；导出上限改配置但文档仍写 5000；列表/看板包体；回填事件 dedupeKey 为 NULL |

**已实测成立的核心项**（不是“看起来对”，均有动态证据）：

- 四页签 URL 单一来源、刷新、**前进/后退逐页签还原**、旧 `documents/journey/daily/changes` 永久重定向并保留筛选、未知 tab 回落概览——浏览器实测见 §3 H1。
- 概览 1440×900 首屏含结论 + 下一步 + 4 读数（结论卡 344–442px，读数 358–427px），整页总高 **1487px ≤ 2000px**。
- **20 个项目 × 11 字段 × 4 端（列表/看板/详情/部门看板）220 次比对，差异 0**；列表顶层旧字段与嵌套 summary 也一致。
- 上轮 3 个阻塞（B1 事务、B2 列表缺字段、B3 项目 CSV 截断）全部修复并复验：审计不可用 → 500 且四张表行数不变；列表/看板并入同一 summary；26 个泳道外项目导出 19 行全量、413 可触发。
- 上轮 13 个重要项中 10 项已修（指标随筛选、BAC 口径统一、锚点前不产生周期、提醒补 owner + `due` 事件、快照摘要替代 `version`、手工里程碑挂叶子、变更审批后同步派生里程碑、下钻 dimensions、开关隐藏菜单），2 项未修（N+1、window），1 项因 close-check 阻断未能复验。

---

## 2. 五个硬指标逐条核验

| # | 硬指标（契约 §12.5/§12.3） | 结论 | 证据 |
| --- | --- | --- | --- |
| H1 | 四页签 URL/刷新/前进后退/旧 `?tab=` 重定向全部正确 | **PASS** | 浏览器：`?tab=tasks&view=milestone` → 点“交付” → `?tab=delivery&view=milestone` → 点“动态” → `?tab=activity&view=milestone`；`history.back()` 两次逐级回到 delivery、tasks 且里程碑视图仍在；`forward` 回 delivery。`?tab=journey` → `?tab=activity`；`?tab=documents&section=documents` → `?tab=delivery&section=documents` 且收件箱渲染；`?tab=bogus` → `location.search=""` 且概览渲染。纯函数 13 组用例全部符合（`src/lib/detail-tabs.ts:14-55`） |
| H2 | 概览 1440×900 首屏见结论 + 下一步 + 4 读数；总高 ≤2000px | **PASS** | CDP 实测：`documentElement.scrollHeight=1487`，结论卡 `340–442`，4 读数 `358–427`，周末状态卡 `456–511`，均在首屏 900 内 |
| H3 | 单页签响应 ≤200KB（20 任务/10 里程碑/20 事件样本） | **PASS（有保留）** | 实测 detail 7.9KB、overview 6.7KB、delivery 0.4KB、activity 6.0KB、`?full=1` 37.4KB，均 ≤200KB。保留意见见 I1：前端首屏实际请求 `?full=1`，瘦身接口未被使用 |
| H4 | 列表请求 SQL ≤10 且不随项目数增长 | **FAIL** | 实测 `GET /api/projects?page=1&size=1` **1636** 条、`size=20` **3999** 条、`/api/projects/board` **4011** 条、部门看板 19 项目 **2167** 条、详情 149 条、概览 155 条、下钻 462 条；而 `PMS_P2_SQL_TRACE=1` 回传 `summarySqlCount=8`（手工埋点），测试据此断言 ≤10。见 B1 |
| H5 | 20 个项目逐字段 0 差异 | **PASS** | 11 字段 × 20 项目 × 4 端 = 220 次比对，`diffs 0`；字段：`status/subState/progress.confirmed/progress.self/health.level/taskStats.done/taskStats.total/milestoneStats.achieved/issueStats.open/checkin.status/nextActions[0].key` |

补充硬项：

- 11 项指标可复算：**部分通过**。筛选后指标已同源（`?health=red` → `total=1`、泳道 1、风险 1；`?status=completed` → `total=1`），但 `window` 维度缺失（I3）。
- CSV 行数与页面一致 + 超限 413：**通过（projects）**。19 张卡 → 21 行（口径行 + 表头 + 19 数据）；`boardExportMaxRows=5` → `413 EXPORT_TOO_LARGE {"rows":19,"limit":5}`；`checkins` 类型仍截断（I2）。
- 沉淀类回归（P2a/P2b/P2c/P2d）：见 §5。

---

## 3. 阻塞项

### B1　聚合 SQL 硬指标不成立：真实 3999 条/请求，自检恒为 8，测试断言失真

**位置**
- `server/project-summary.js:21-25`：`countSql(req)` 手工 `+1`，注释明说“不含健康度子系统内部查询”。
- `server/project-summary.js:260-296`：`loadProjectSummaries` 只在 8 处调用 `countSql`（projects / milestones / tasks / issues / acceptance / checkins / statusUpdates / approvals）。
- `server/project-summary.js:292`：每个项目仍调用 `assembleSummary` → `projectTransitions(req, project)`。
- `server/project-state-machine.js:683-700`：`projectTransitions` 逐项目查 `runningApprovalsOf` / `activeStartupRound` / `tasks` / `closeCheck`。
- `server/index.js:3334-3337`：`summaryQueryMeta` 只在 `PMS_P2_SQL_TRACE=1` 时回传该手工值。
- `test/p1.test.mjs:3521-3541`：断言 `board.json.meta.summarySqlCount <= 10`。

**动态证据**（包裹 `db.prepare` 计数，真实 HTTP 请求）

```
SQL list size=1   status 200 bytes 11862  prepare 1636
SQL list size=20  status 200 bytes 217266 prepare 3999
SQL list size=50  status 200 bytes 217266 prepare 3999
SQL project board 20 status 200 bytes 109171 prepare 4011
SQL dept board 19 status 200 bytes 114677 prepare 2167
SQL detail id=4   status 200 bytes 7576   prepare 149
SQL overview id=4 status 200 bytes 6547   prepare 155
SQL drill  id=4   status 200 bytes 9190   prepare 462

meta（PMS_P2_SQL_TRACE=1）: {"summarySqlCount":8}
```

按 SQL 文本聚类（`size=20`）：`appConfig 逐键读取 2752`、`tasks 257`、`projects 240`、`health 152`、`startup 135`、`changes 119`、`approval 40`、`taskAcceptances 40`、`issues 38`…；详情 149 条里 `appConfig` 74 条。

**口径判断（回答“健康/EVM 内部未计入是否可接受”）**：**不接受**。
1. 即使把 health（152）与 EVM 全部剔掉，仍有 3847 条，且 `appConfig` 单项 2752 条与项目数强相关（`getConfig` 未做请求级缓存），与“≤10、不随项目数增长”相差两个数量级。
2. 增量部分并非健康度：`projectTransitions/closeCheck`（startup 135、changes 119、tasks 257、approval 40、acceptance 40、issues 38）都是 `ProjectSummary` 自身的装配逻辑，被逐项目调用，属于标准 N+1。
3. 更严重的是**度量本身失真**：`summarySqlCount` 是手工 `+1` 的常量，不随真实查询变化；测试 `test/p1.test.mjs:3540` 用它断言 ≤10，等于用自证数据通过验收。这会让后续所有性能回归失去看门狗。

**影响**：100+ 用户、3 个部门场景下，单次列表/看板请求 4000 条 SQL（含 2700 次配置读取），SQLite 单写者下会放大延迟与锁竞争；P2 的“统一读模型、去掉 N+1”目标实际未达成。契约 §7.2/§12.5 是 P2 的硬验收项，当前不成立。

**修复建议**
1. `getConfig` 加请求级缓存（或在 `buildContext` 一次性 `SELECT key,value FROM appConfig` 注入），先砍掉 2700 条。
2. `projectTransitions` 提供批量版：一次取 running approvals、startup confirmations、tasks（已在 `tasksByProjectBatch`）、closeCheck 输入（验收/里程碑/任务计数），`assembleSummary` 只做纯计算；`closeCheck` 不要在 summary 装配里重复跑两次。
3. 把 `summarySqlCount` 换成真实计数：在 `db.prepare` 出口累加（仅测试/Trace 开关下），并让 `test/p1.test.mjs` 断言真实计数；补一条“1 项目 vs 20 项目 SQL 数差 ≤2”的用例。
4. 验收改用“SQL 数 + P95 延迟”双门限，避免只盯计数而忽略包体（列表 217KB）。

---

## 4. 重要项

### I1　详情瘦身在 UI 未落地：前端永远请求 `?full=1`，契约 A6 `GET /:id/tasks` 返回 404

**证据**
- `src/pages/ProjectDetail.tsx:1169`：`api.getProject(id!, true)`；`src/lib/api.ts:790-791`：`full=true` 即拼 `?full=1`。
- 动态：`GET /api/projects/3` → 7.9KB（头 + summary）；`GET /api/projects/3?full=1` → 37.4KB（任务树、Issue、版本、文档、日报全量）；`GET /api/projects/3/tasks` → **404**。
- 契约 §6.1/§11.1 A6 明确要求 `GET /:id/tasks?view=list|board|milestone`；当前任务页依赖 `?full=1` 里的 `project.tasks`。

**影响**：`?full=1` 从“保留一个迭代的兼容通道”变成了**唯一主通道**，P2a 的“详情瘦身 + 四页签按需”在真实页面未生效；一个迭代后想删 `?full=1` 会直接打断任务页。包体目前 37KB 尚可，但随任务/里程碑/事件增长会线性膨胀，且与 H3 的“单页签 ≤200KB”基线脱钩（full 不属于任何页签，无人度量）。

**建议**：补 A6 接口（复用 `projectPayload` 的任务部分 + `view` 过滤），前端任务页改调 A6；`?full=1` 仅留给旧链接与 MCP，并在发布说明标注下线批次。

### I2　点检清单 CSV 仍按 100 行硬截断，`EXPORT_TOO_LARGE` 在 `checkins` 类型不可达

**位置**：`server/board-service.js:675-683`（`getManagementCheckins({ departmentId, periodStart, page: 1, size: 100 })`）、`server/management-checkin-service.js:471`（`size` 上限 100）。

**证据**：`projects` 类型已改为 `board.allRows`（`board-service.js:516-519`、`:652-671`），19 个项目导出 19 行；但 `checkins` 类型仍是 `size:100`，一个双周周期内某部门超过 100 条点检（多项目 × revision）时静默丢行，且永远不会触发 413。上轮 B3 只修了三分之二。

**建议**：`checkins` 用游标分页取全量或先 `COUNT` 预检上限；补“120 条点检 → 120 行 / 5001 条 → 413”用例。

### I3　看板 `window` 参数未实现，且契约字段 `metrics.window` / `query.window` 被删除

**位置**：`server/board-service.js:499-500`（改为 `basis:'filtered'`、`filtered:boolean`，去掉 `window`）、`:510-515`（`query` 不再回显 `window`）；全文件已无 `window` 逻辑。契约 `department-board §2` 要求“`window=30|60|90|custom` 覆盖时间相关指标，返回 `metrics.generatedAt` 与 `metrics.window`”，§3.1 也列了 `window` 筛选。

**证据**：`GET /api/board/departments/1?window=30` 与不带参数返回完全相同的指标；响应中 `metrics.window` 不存在（`'window' in metrics === false`），`query.window` 也不存在。

**影响**：里程碑“14 天内到期”、Issue 逾期等时间指标无法按窗口调整；任何依赖 `metrics.window` 展示口径的前端/导出会拿到 `undefined`（本次导出已把“窗口”列整列删除）。属于契约字段回退。

**建议**：实现 `window` 对 M5/M7 的时间过滤；恢复 `metrics.window`（或明确在契约里改写为 `basis/filtered` 并同步导出列）。二者选一，但文档与代码必须一致。

### I4　动态页缺“只看本链路”；部门负责人看不到本项目日报视图

**证据**
- 契约 §6.5 要求列表顶部有“类型 chips + 时间范围 + **只看本链路**”。实现只支持 `types/range/person/page/size`：`GET /api/projects/4/activity?trace=1&size=5` 与不带 `trace` 返回同一 `total=40`，参数被忽略。
- 日报视图权限：`server/index.js:5146` 用 `canViewAllDaily(req) || hasGlobalScope(req) || isProjectOwner(req, projectId)`，而 `server/data-scope.js:23-25` 的 `canViewAllDaily` 只认 `dataScope==='all'`。部门 1 负责人罗川（`teamManager`，`dataScope=department`）请求 `?view=daily` 得到 `days=0`，页面显示“暂无日报记录”；同一角色在日报管理侧（`server/index.js:5810`，`team:view` 放行）可见本部门日报。

**影响**：R5“部门管理员可查看本部门所有人的日报”在项目动态页不成立，且与日报管理页口径冲突；负责人会误判为“团队没写日报”。“只看本链路”缺失使 P2d 的链路价值在动态页无法体现。

**建议**：日报视图改为与 5810 行同一判定（`team:view` + 部门范围，且被查看项目属于其部门）；补 `chain=1`（沿 `projectRequirements/issue.*` 关系过滤）或在契约中降级该项。

### I5　批量验收是前端串行循环：部分失败不刷新、不报告成功数，重复决策 409 无错误码

**位置**：`src/pages/ProjectDetail.tsx:1336-1358`（`for (const acceptanceId of ids) await api.decideAcceptance(...)`）；catch 只 `toast` 后 `finally`，**没有** `delivery.reload()/reload()`。

**证据**：两条 pending 验收时逐条调用；第一条 `200`、第二条若已被他人处理返回 `409 {"message":"该验收已处理"}`（**`code` 为空**，不符合契约 §11.3 错误信封），此时页面仍显示两条“待验收”，用户再点会继续 409。`GET /api/projects/4/delivery` 的实际计数已是 `{"pending":0,"returned":1,"approved":1}`，与界面不一致。

**影响**：P2e 主打的“批量通过/退回”在并发验收（本就常见）下会给出一致性错误的状态，且用户无法知道“哪几条成功”。

**建议**：改为服务端批量接口（单事务、逐条返回 `{id, result, code}`，部分成功 207/200 + `failures[]`），或前端 `Promise.allSettled` 并在 `finally` 强制 `reload()` + toast 成功/失败数；重复决策补 `code:'ACCEPTANCE_ALREADY_DECIDED'`。

### I6　确认进度取消回落：存量项目从“旧 progress”直接归零，无迁移与提示

**位置**：`server/projects-query.js:366-376`（`confirmed = rollup.confirmedProgress`，删除 `>0 ? rollup : viewed.progress` 回落）。

**证据**：改造前项目 4 卡片确认进度 39%（回落自 `task.progress`），改造后列表/看板/详情一致为 **0%**，`metrics.progress.weighted=0`、`buckets=[19,0,0,0,0]`。口径本身符合契约（确认进度只认 `confirmedProgress`），上轮 I2 的“加权=0 而卡片 39%”矛盾已消除。

**影响**：对没有走“确认”流程的历史项目，上线后所有进度显示 0、进度分布全员落在 0–25 档，容易被业务方当成数据丢失；部门看板 M4 也会整体塌到 0。

**建议**：在发布说明中明确“确认进度只统计叶子任务已确认值”；提供一次性迁移/回填脚本（把历史 `progress` 或验收状态折算为 `confirmedProgress`，写入审计），或在前端对“无确认数据”显示“—/未确认”而不是 0%。

---

## 5. 次要项

| # | 项 | 证据 / 位置 | 建议 |
| --- | --- | --- | --- |
| M1 | 页签切换用 `push`，契约写“切页签 `replace`” | `ProjectDetail.tsx:1182-1190` 调 `setSearchParams(params)`；浏览器实测每次切页签新增历史项（这正是前进后退可用的原因） | 以实现为准修订契约文字；否则“前进后退还原页签”与“replace”自相矛盾 |
| M2 | 旧 `?tab=daily&view=board` 冲突时不会进日报视图 | `detail-tabs.ts:35-37` 仅在 `view` 缺失时补 `daily`；实测 `?tab=daily&view=board` → `?tab=activity&view=board`，落到事件流 | 旧链路重定向时强制覆盖 `view`；未知 tab 同时清掉 `view` |
| M3 | 点检提醒正文对项目负责人仍写“请部门负责人记录” | `management-checkin-service.js:576-583`（收件人已含 owner，正文未分角色） | 按收件角色区分文案 |
| M4 | 未知 `types` 分组被静默忽略，等同“全部” | `GET /activity?types=report` → `total=40`（与不带参数一致） | 返回 400 或提示“不支持的类型” |
| M5 | 日报视图取数 `dailyLimit*8` 再 `slice(*4)`，且无截断提示 | `index.js` activity daily 分支（`dailyLimit` 默认 14，`keep = visibleReports.slice(0, dailyLimit*4)`） | 明确“最近 N 天/最多 M 条”，响应加 `truncated` |
| M6 | `metrics.checkins.coverage` 为 0–1 比率，接口未标注 | 实测 `coverage=0.06`（1/18）；前端 `pct()` 乘 100 显示 6% | 契约标注为比率或统一返回百分数 |
| M7 | 导出上限改为 `appConfig.boardExportMaxRows`，契约仍写死 5000 | `board-service.js:640-646`、`:701-714` | 同步契约与运维文档 |
| M8 | 列表 20 项目 217KB、看板 109KB，未纳入任何体积基线 | 实测 LIST bytes 217266 / BOARD 109171 | 若前端只渲染表格列，考虑列表默认不带完整 `summary`（或按需字段投影） |
| M9 | `activity.backfilled` 的 `dedupeKey` 为 NULL，唯一索引实际不生效 | 库内 2 条 `activity.backfilled` 均 `dedupeKey=null`；幂等靠“changed=0 不写事件”兜底（`p2d-migration.js:87-150`） | 回填事件写 `dedupeKey=backfilled:<table>:<id>`，兑现 §12.4 |

---

## 6. 上轮 3 阻塞 + 12 重要项复验

### 6.1 阻塞（全部修复，实测）

| # | 上轮问题 | 结论 | 复验证据 |
| --- | --- | --- | --- |
| B1 | 里程碑点检/双周点检/周状态审计失败仍落库 | **已修** | 三处入口改用 `inTransaction`（`status-updates.js:137`、`milestone-service.js:517`、`management-checkin-service.js:339`，`transaction.js:8-22`）。建 `systemAuditLogs` 失败触发器后：周状态 500 `ERR_SQLITE_ERROR`（`lastStatusUpdateAt` 仍 null）、里程碑点检 500、双周点检 500，`projectStatusUpdates/milestoneCheckpoints/managementCheckins` 行数 0→0、1→1，全部不落库；去掉触发器后 200/201 正常写入 |
| B2 | 列表项缺 15 个 `ProjectSummary` 字段（0 差异不成立） | **已修** | `index.js:3345-3352` 给每个列表项挂 `summary`（同一 `loadProjectSummaries`）；`index.js:3406-3415` 看板同源。220 次逐字段比对差异 0；列表顶层旧字段（`progress/health/taskStats`）与 summary 也一致 |
| B3 | CSV 按泳道截断、413 不可达 | **部分修复** | `projects`：19 卡 → 19 行 + 口径/表头；`boardExportMaxRows=5` → 413。`checkins` 仍 `size:100`（见 I2） |

### 6.2 重要（10 修 / 2 未修 / 1 未复验）

| # | 上轮问题 | 结论 | 证据 |
| --- | --- | --- | --- |
| I1 | 11 项指标用未筛选集合 | **已修** | `board-service.js:408-500` 统一 `filtered`，新增 `basis:'filtered'`；`?health=red` → total 1 / 泳道 1 / risk 1；`?status=completed` → total 1 |
| I2 | M4 加权 0% 与卡片 39% 矛盾 | **已修（口径统一为 0）** | `projects-query.js:372` 去回落 + `board-service.js:152-172` `bacTotalsBatch` 只认 `confirmedProgress`；同一响应 weighted=0、buckets=[19,0,0,0,0]、卡片 0% |
| I3 | 锚点前产生“未来周期”，可提前写点检 | **已修** | `management-checkin-service.js:183/226` 增 `not_started`；`:371-372` 无周期 `409 CHECKIN_NOT_STARTED`（部门负责人实测 409，管理员 403 `BOARD_FORBIDDEN`）；看板 `period.active=false`、`checkins.due=0` |
| I4 | 提醒漏项目负责人、缺 `due` 事件 | **已修** | `:576-583` 收件人 = 部门负责人 ∪ 项目负责人（实测 罗川 18、陈晨 17、周扬 1、林一 1、邵宁 1）；`:584-594` 写 `management_checkin.due`（19 条） |
| I5 | `expectedVersion` 只覆盖 `projects.version` | **已修** | `:320` 生成内容指纹 `snapshotVersion` + `snapshotRevision`，下钻 `board-service.js:619` 回传 `currentSnapshot`；错误快照 → `409 CHECKIN_SNAPSHOT_STALE` 并回带最新版本；正确快照 → 201 |
| I6 | 手工里程碑无法挂叶子任务 | **已修（静态）** | `index.js:6746-6784` 任务 PATCH 支持 `milestoneId`，校验里程碑存在/未取消/任务为叶子，变更写 `milestone.task_linked/unlinked` 事件 |
| I7 | 变更审批路径不同步里程碑 | **已修（静态）** | `index.js:4662-4669` 审批生效后 `deriveMilestones(...)` |
| I8 | 看板 N+1 | **未修** | 见 B1：summary 装配仍逐项目 `projectTransitions/closeCheck`，真实 SQL 3999 |
| I9 | `window` 无效 | **未修且退化** | 见 I3：参数仍无效，且 `metrics.window`/`query.window` 被删除 |
| I10 | 同键重放 409 | **未复验** | 本次 `complete` 被 `close-check` 拦截（`TASK_UNFINISHED`），无法走到审批创建；代码路径见 `project-state-machine.js:568-595`、`index.js:9808/9876`，建议补一条“同键两次 → 同一 approval.id”用例 |
| I11 | 下钻 health.dimensions 恒空 | **已修** | `board-service.js:593-596` 兜底 `computeProjectHealth`；实测下钻 `dimensions=5`、`evm` 存在 |
| I12 | 开关不隐藏菜单/前端 | **基本修复** | `menus.js:107-110` 关闭 board 时隐藏 `project-board`；`index.js:9610-9618` 下发 `features{state,board,trace,milestone}`，详情按 `trace/milestone` 隐藏区块；实测 `features` 四项均为 true、菜单含 `project-board` |

---

## 7. 全阶段回归（P2a/P2b/P2c/P2d 未被互相破坏）

| 阶段 | 复验项 | 结果 |
| --- | --- | --- |
| P2a 状态机 | 旧 `/status` 410；`pause` 200 direct + version+1；`resume` 200；非法 `resume` 409 `PROJECT_STATE_CONFLICT`；错误 `expectedVersion` 409 `PROJECT_VERSION_CONFLICT`；并发两次 `pause` → 200 + 409（只成功一次）；`close-check` 与 `complete` 结论一致（`TASK_UNFINISHED`）；跨部门详情/下钻 404；他部门看板 403 | **通过** |
| P2b 里程碑/周状态 | `derive` 连跑两次 created 4→0；点检 201；周状态 200 且周期 2026-12-14~12-20；审计失败回滚 | **通过** |
| P2c 看板/点检 | 11 指标随筛选；`departmentAndSub`；跨部门 403/404；`not_started`；快照 409；点检 201；提醒去重与 owner 覆盖；`coverage` 0.06（1/18）| **通过**（除 I2/I3 残留） |
| P2d 链路 | `GET /api/entities/project/4/links?depth=2` → 27 节点/31 边/`truncated=false`；不可见项目 404 `ENTITY_NOT_FOUND`；跨部门 404；`projectRequirements` 17 条、重启不增；回填报告写入 | **通过**（M9 次要） |
| 全局 | `npm test` 79/77/2/0；`tsc --noEmit` 0；`vite build` 成功；迁移重启幂等（77 表 / 7 个 `p2.*`）；`rollback-p2.mjs` 可运行并导出新表 + 输出 4 个开关 | **通过** |

---

## 8. 结论与建议顺序

**结论：需修复。** P2 的功能面已经可用且四页签、0 差异、概览首屏、旧链接重定向、点检与链路等核心验收项均实测通过；上轮 3 个阻塞全部修复。但“聚合 SQL ≤10”这一硬指标实测差两个数量级，且支撑它的自检值（8）与测试断言是自证数据，不能作为验收依据；另有 6 个重要项（详情瘦身未落地、点检导出截断、`window` 契约回退、动态页链路/日报可见性、批量验收部分失败、确认进度归零无迁移）需要处理或在契约中正式降级。

建议修复顺序：

1. **B1**：`getConfig` 请求级缓存 + `projectTransitions/closeCheck` 批量化 + 真实 SQL 计数替代手工埋点，重写 `test/p1.test.mjs:3521-3541` 断言。
2. **I5**：批量验收改服务端批量接口（或前端 `allSettled` + 强制刷新），补重复决策错误码。
3. **I1**：补 A6 `GET /:id/tasks`，前端任务页切过去，`?full=1` 标记弃用批次。
4. **I4**：日报视图权限对齐 `team:view`；补“只看本链路”或契约降级。
5. **I3 + I2**：实现或正式移除 `window`（同步契约与导出列）；`checkins` 导出改全量/预检。
6. **I6 + 次要项**：确认进度口径发布说明/回填脚本；M1–M9 随下个补丁清理。

复审只需针对上述 6 项 + B1 的真实计数用例，无需重跑全量。

---

## 附录：动态证据索引

| 编号 | 场景 | 脚本 |
| --- | --- | --- |
| d1 / probe | 种子、账号、角色、表结构 | `/tmp/review/d1.mjs`、`probe.mjs` |
| d2 | 20 项目 × 11 字段 0 差异；四页签/体积；`/tasks` 404 | `/tmp/review/d2.mjs` |
| d3 / d3b | 真实 SQL 计数与文本聚类 | `/tmp/review/d3.mjs`、`d3b.mjs` |
| d4 | 指标随筛选、CSV 行数/413、锚点前周期、提醒对象与事件 | `/tmp/review/d4.mjs` |
| d5 | 审计失败回滚、状态机回归、并发、链路、验收重复决策 | `/tmp/review/d5.mjs` |
| d6 | 页签解析 13 组纯函数用例 | `/tmp/review/d6.mjs`（esbuild 编译 `detail-tabs.ts`） |
| d7 | 下钻 dimensions、动态事件流/筛选、概览一致性、`?full=1` | `/tmp/review/d7.mjs` |
| d8 | 日报创建/提交 → `view=daily` 分组；部门负责人可见性 | `/tmp/review/d8.mjs` |
| d9 | 重启迁移/回填幂等 | `/tmp/review/d9.mjs` |
| d10/d11 | Chrome CDP：概览总高 1487px、首屏元素位置、旧 tab 重定向 | `/tmp/review/d10.mjs`、`d11.mjs` |
| d12/d13 | 页签点击写 URL、前进/后退、筛选保留 | `/tmp/review/d12.mjs`、`d13.mjs` |
| d14 | 快照 409、点检 201、审计失败不落库、覆盖率 1/18 | `/tmp/review/d14.mjs` |
| d15 | 跨部门 403/404、`features`、菜单隐藏 | `/tmp/review/d15.mjs` |
