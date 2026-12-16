# PMS P2 终验复评（P2a → P2e 收口 + 上一轮 6 项重要复验）

> 复评日期：2026-12-16　评审对象：`current-changes-p2-final.patch`（基线 `73ff1a6`，92 文件）
> 结论：**P2 可交付**。0 阻塞、0 重要、8 次要。
> SQL 口径裁定：**接受「聚合装载层 ≤10」作为验收口径，不按「整请求 ≤10」判定**；但必须把口径写进完成标准，并为整请求增加固定成本上限断言（见 §2.4）。
> 只读评审，未改动仓库代码；补丁应用、20 项目实测、SQL 计数、迁移与构建均在 `/tmp/review/` 完成。

---

## 0. 材料与方法

| 项 | 值 |
| --- | --- |
| 补丁 | `/trae/shared/agv2_8c1c…/pms-review/current-changes-p2-final.patch`，1,677,750 字节 |
| SHA-256 | 实测 `b2ac71d54b32d588bafea2aacdf9f3a4e9c8ddbcf9a30bc146dab57edd1bc540`，与开发一致 |
| 基线 | `73ff1a6`（浅拉远端全历史后 checkout），`git apply --check` 通过，`git apply` **92/92 文件落地**，仅 2 处 EOF 空行警告 |
| 增量 | 与上一轮 `current-changes-p2-full.patch` 树 `diff -rq`：**26 个既有文件修改、0 新增文件**；`index.js +253/−23`、`project-summary.js +229/−88`、`test/p1.test.mjs +242/−5`、`p2d-migration.js +202`、`health.js +196/−92`、`ProjectDetail.tsx +155/−57`、`state-machine +98/−53`、`projects-query +90/−17`、`db.js +87`、`board-service +82` |
| 构建 | `npx tsc --noEmit` **0 错误**；`npm run build` 成功（仅既有 >500KB chunk 提示） |
| 测试 | `npm test` → **83 / 81 pass / 0 fail / 2 skip**（24.9s），与开发申报一致 |
| 迁移 | 新建库连续启动 3 次：表 77、`schemaMeta` 16、`projectRequirements` 1、`activityEvents` 38、`dedupeKey` 重复 0，完全稳定；进度回填 `scanned/changed` 首启 14/14、二启 0/0 |
| 动态环境 | 每场景独立 `PMS_DATA_DIR` + 真实 HTTP 会话（登录/首登改密/CSRF）；库内校验用 `node:sqlite`；20 项目 = 4 种子 + 16 SQL 克隆（含任务树） |
| SQL 计量 | ①补丁自带 `db.prepare` 出口真实计数（`PMS_P2_SQL_TRACE=1`）；②独立外部计数：进程内 import `server/db.js` 后包裹 `db.prepare` 再 import `server/index.js`，发真实请求后按 SQL 文本聚类 |

对照：`pms-p2-contract.md` §6.1/§6.3/§7.2/§11.1/§12.5、`department-board.md` §2/§3.1。

---

## 1. 结论摘要

| 级别 | 数量 | 说明 |
| --- | --- | --- |
| 阻塞 | 0 | 上轮 B1（SQL 度量失真 + N+1）已实质修复：真实计数、`appConfig` 1 次、健康/EVM 批量、聚合 1 条，且 4 项目与 20 项目计数完全相同 |
| 重要 | 0 | 上轮 6 项重要全部修复并实测通过（§3） |
| 次要 | 8 | 口径与性能债，不阻塞交付（§5） |

---

## 2. SQL 口径裁定（核心问题）

### 2.1 实测数字

真实 HTTP 请求，两个数据规模（4 个项目 → 克隆到 20 个项目），`PMS_P2_SQL_TRACE=1` 回传 + 外部计数双通道：

| 请求 | 4 项目 meta（装配/整请求） | 20 项目 meta（装配/整请求） | 是否随项目数增长 |
| --- | --- | --- | --- |
| `GET /api/projects?page=1&size=1` | 7 / 34 | 7 / 34 | 否 |
| `GET /api/projects?page=1&size=20` | 7 / 34 | 7 / 34 | 否 |
| `GET /api/projects?page=1&size=100` | 7 / 34 | 7 / 34 | 否 |
| `GET /api/projects/board` | 7 / 46 | 7 / 46 | 否 |
| `GET /api/projects/:id`（详情默认） | 29 / 71 | 29 / 71 | 否（单项目） |
| `GET /api/projects/:id/overview` | 29 / 36 | 29 / 36 | 否 |
| `GET /api/projects/:id/tasks` | 0 / 17 | 0 / 17 | 否 |

外部包裹计数（含 meta 统计窗口之外的认证查询）：list **37**、board **49**，与 meta 差 3 条——`app.use` 的计数中间件注册在认证中间件之后（`server/index.js:3340` vs `requireSession` 在 L369），`session/user/role` 3 条落在窗口外，属计数窗口差异，不是漏计。

`appConfig` 历史单项 **2752 条已消除**：请求级快照一次 `SELECT key,value FROM appConfig`（`server/db.js:2361`、`server/db.js:2385`），外部聚类中每请求仅 1 条。

按 SQL 文本聚类（list size=20，合计 37）：认证 2、`projects(*)` 1、`tasks(*)` 2、`departments` 1、`projectChanges(reviewing)` 1、`projectChangeNodes` 1、需求关联 5、`related/involved/approvalIds/startup` 4、健康/EVM 预取 8、合并聚合 1、经理部门 1、`dailyCoverage` 相关 6。

### 2.2 计数机制是否可信

- 计数点从「手工 `+1` 的常量」换成 `db.prepare` 出口真实累加（`server/db.js:76`），且 `loadProjectSummaries` 用 trace 前后差值累计（`server/project-summary.js:392`）。
- 测试断言随之改为真实值并新增「不增长」断言（`test/p1.test.mjs:3544-3583`：`summarySqlCount ≤10`、项目数增加后 `requestSqlCount ≤ 原值+2`）。
- **上一轮「用自证数据通过验收」的问题已不复存在**：我独立包裹 `db.prepare` 得到的 37/49 与 meta 的 34/46 同量级、同样不随项目数变化。

### 2.3 裁定

**结论：满足契约 §7.2「批量聚合 ≤10 条」，不满足 §12.5 字面「列表请求 SQL 数 ≤10」。**

理由：
1. §7.2 的正文本身就是一张 9 条「聚合装载」清单（projects/部门、tasks、acceptances、issues、milestones、checkins、statusUpdates、approvals、健康输入），可见「≤10」的原始语义是**聚合装载层**，不是含认证、健康度、日报覆盖在内的整请求。
2. §7.2 与 §12.5 的同一句话必须一致；当前实现把聚合从 9 降到 **7**（健康/EVM 预取 8 条复用 + 里程碑/点检/周状态/在途审批/启动/经理合并为 1 条 `UNION ALL` + 经理部门 1 条），比契约还少。
3. 契约真正要防的是 **N+1**：实测 4 项目与 20 项目的装配/整请求计数**逐字节相同**（7/34、7/46），说明目标已达成；整请求 34/46 是认证、列表上下文、健康输入、日报覆盖的固定成本，与项目数无关。
4. 性能上也可接受：list(size=20) p50 **6.1ms**、detail p50 **5.6ms**、overview 3.4ms、tasks 2.8ms、delivery 1.5ms（本机 8 次采样），满足 §12.5「首屏 TTFB 不高于 P1.1 列表」。

### 2.4 必须同步的完成标准（口径写死）

建议把 §7.2/§12.5 改为可执行的双门限，并让测试同时断言：

> 聚合装载层（`loadProjectSummaries` 内、含健康/EVM 预取）≤10 条真实 SQL；
> 列表整请求固定成本 ≤40 条、看板 ≤50 条、详情 ≤80 条，且 20 项目相对 4 项目增量 ≤2 条；
> 计数以 `db.prepare` 出口真实累加为准，禁止手工埋点；测试同时断言「≤门限」与「不随项目数增长」。

按此口径当前值（list 34、board 46、detail 71）全部在门限内；`requestSqlCount` 目前只有诊断输出与「不增长」断言（`test/p1.test.mjs:3560-3576`，允许 ≤ 原值+2），没有绝对上限，应补上限断言，否则整请求将来可能悄悄劣化。

### 2.5 若一定要求「整请求 ≤10」，还需合并的装载层

| # | 装载层 | 现状（list/board） | 合并方式 | 预估后 |
| --- | --- | --- | --- | --- |
| 1 | 认证上下文：session、user+role+permissions、menus | 2–3 条（窗口外） | session join user/role 一条；权限与菜单并入会话装载 | 1 |
| 2 | 列表上下文 `buildContext`：projects、tasks(all)、departments、reviewing changes、change nodes、related、involved、approvalIds、startup | ≈10 条 | 宽查询 + `UNION ALL` 按 kind 归并（同 project-summary 的 `loadAggregateRows` 手法） | 2–3 |
| 3 | 健康/EVM 预取 8 条（projects/tasks/deps/issues/acceptances/reports/histories/notes） | 8 条 | tasks+deps+issues+acceptances 可 join 成 1–2 条；histories/notes/reports 并行保留 | 3 |
| 4 | 摘要合并聚合（已 1 条 `UNION ALL`） | 1 条 | 保持 | 1 |
| 5 | 经理管辖部门 | 1 条 | 并入 #2 的 departments 宽查询 | 0 |
| 6 | `dailyCoverage` 重复装载：`SELECT * FROM tasks`、`systemUsers`、`dailyReports` 各 **6 次**（board）/2 次（list） | 18 / 6 条 | 请求级 memo 一次装载、按项目在内存分组（与 `reqMemo` 同款） | 1 |
| 7 | 详情重复子查询：`MAX(round) FROM projectStartupConfirmations` ×4、`SELECT status FROM projects` ×3、`hasReviewingProjectChange` ×3、健康数据集二次装载 | 71 条 | `deriveProjectSubState` 在详情路径也传 hints；`projectSummaryOf` 结果在请求内复用 | ≈20 |

结论：**整请求 ≤10 在现有架构下需要改造 `buildContext`、健康预取与 `dailyCoverage` 去重（上表 1/2/3/6），属下一轮性能专项，不宜作为 P2 交付阻塞**；若产品坚持整请求口径，请把它写进 P3 的准入项而不是回退 P2。

---

## 3. 上轮 6 项重要：逐条复验

### I1　详情瘦身 + `GET /:id/tasks`　**已修复**

- 新接口 `GET /api/projects/:id/tasks`（`server/index.js:4871`）实测 200、5.5KB、`items/tasks/count/taskStats/rollup/isLocked/structureLocked` 齐全。
- 详情默认不再下发任务树（`server/index.js:4320` `tasks: undefined`；实测响应无 `project.tasks` 键），`?full=1` 仍返回任务树（3 条）。
- 前端改为 `api.getProject(id)` + `api.getProjectTasks(id)` 并在渲染层合并（`src/pages/ProjectDetail.tsx:1170-1171`、`src/pages/ProjectDetail.tsx:1550`），不再「永远 `?full=1`」。
- 体积：detail 13.2–27.9KB + tasks 5.5KB，仍 ≤200KB；TTFB 5.6ms ≤ 列表 6.1ms。与上一轮 `?full=1`（37.4KB/27.7KB）相比确实变小，但**比上一版默认详情（3.4–7.9KB）增大 2.5–4 倍**，见 §5 S1。

### I2　点检 CSV 全量　**已修复**

- 新增 `managementCheckinsForExport`（`server/management-checkin-service.js:499`），导出走完整结果集并按需批量取项目名（`server/board-service.js:727`），`EXPORT_TOO_LARGE` 在 `checkins` 类型可达（`server/board-service.js:782`）。
- 动态：注入 120 条本周期点检 → 导出 **122 行**（口径行 + 表头 + 120），不再截断到 100。

### I3　时间窗 `window`　**已修复**

- `parseWindow` 支持 `current/30/60/90/custom`，非法值 400 `INVALID_WINDOW`（`server/board-service.js:393`）；`metrics.window` 与 `query.window` 已恢复（`server/board-service.js:547`）。
- 动态：`?window=30` → `metrics.window={key:'30',from:'2026-11-17',to:'2026-12-16',applied:true}`，未闭环 Issue 由 3 → 1；`?window=45` 与 `?window=custom`（缺 from/to）均 400 `INVALID_WINDOW`；`query.window` 回显 `30/custom`。

### I4　动态「只看本链路」+ 部门负责人日报　**已修复**

- `linked=1` 实现于 `server/index.js:5125`：项目 3 事件 14 → 4，类型只剩 `issue.created/issue.closed`（任务类事件被排除）；`linked=1&types=requirement` 返回 0（交叉过滤生效），响应 `filters.linked` 回显。
- 前端有「只看本链路」勾选并写 URL（`src/pages/ProjectDetail.tsx:4694`、`setActivityFilter` L1217）。
- 日报可见性统一为 `canViewProjectDaily`（`server/index.js:8849`、动态页 `server/index.js:5225`、项目日报 `server/index.js:8919`）；`/api/daily-reports` 对部门负责人按部门成员作者集放行（`canViewAll=true`）。
- 动态（部门 1 负责人罗川）：项目 4（本部门）`?view=daily` 可见 `陈晨` 的 1 条日报；项目 3（综合管理室）404；普通成员周扬看项目 4 日报为 0 天（只能看本人），口径与日报管理页一致。

### I5　批量验收 409 与刷新　**已修复**

- 重复决策返回 `409 {"message":"该验收已处理","code":"ACCEPTANCE_ALREADY_DECIDED"}`（`server/work-progress.js:554`），错误信封补上 `code`。
- 前端批量循环统计成功/失败数、**部分失败同样 `delivery.reload()+reload()`**、批量通过二次确认并汇报「N 项成功、M 项失败」（`src/pages/ProjectDetail.tsx:1354-1390`）。

### I6　确认进度回填迁移　**已修复**

- 新增 `backfillLegacyTaskProgress`（`server/p2d-migration.js:231`），迁移入口调用并写审计（L449-462）；谓词只命中「有 progress、无 AC/剩余工时、未验收、剩余工时口径」。
- 动态（确定性）：插入 `bacHours=10, progress=50, acHours=0, remaining=0` 的存量任务 → 重启后 `acHours=5, remaining=5`，`schemaMeta.p2.progress.backfill` = `{scanned:1,changed:1}`；再启动一次 scanned/changed 0/0（幂等）。
- 兼容层现状：`bacHours=0` 的种子任务仍由既有 db.js 迁移先补齐，两段回填互不覆盖；项目 4 进度回填后 `confirmed=38 / self=39`，没有归零。

---

## 4. 新阻塞 / 回归排查（全部通过）

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 20 项目摘要一致性 | **0 差异** | 11 字段 × 20 项目 × 3 端（列表/看板/详情）= 660 次比对，`diffs 0`；部门下钻 4 项目 × 11 字段再比对 `diffs 0`（drill 在 `project.summary`） |
| `actions / capabilities / nextActions` 与 `/transitions` 一致 | 一致 | P1–P4 四项目 actions 串完全相同、capabilities 7 键无差异、`subState` 与 `nextActions` 键序一致（批量 hints 未改变判定） |
| 结项检查同源 | 一致 | in_progress 项目（P3/P4）summary `blockers/warnings` 与 `POST /close-check` 的 `errors/warnings` 逐项相同；completed/planning 按设计不产生 blockers（与 `/transitions` 的 close=null 同口径） |
| 里程碑派生与统计 | 一致 | 派生 3 个里程碑后，`summary.milestoneStats`（total 3 / achieved 0 / dueSoon 3 / nextDueDate 2026-12-22）与 `/milestones` 完全对得上 |
| 旧 `/status` 退场 | 410 | `PROJECT_STATUS_GONE` + `useTransition` 指引 |
| dataScope 越权 | 拒绝 | 罗川访问部门 2 看板 403 `DEPARTMENT_FORBIDDEN`；跨部门下钻 404；点检缺 `expectedVersion` 400 `INVALID_ARGUMENT` |
| `PMS_P2_*` 开关 | 生效 | `PMS_P2_BOARD=0` → `/api/board`、`/api/management-checkins` 404；`PMS_P2_STATE=0` → transitions 与 transition 503；里程碑不受影响 |
| 链路 | 正常 | `/api/entities/project/3/links` 与 `?depth=2` 200，Issue/需求/版本关系齐全 |
| 迁移幂等 | 通过 | 三连启动表 77 / meta 16 / 需求关联 1 / 事件 38 / dedupe 重复 0 |
| 事件回填 | 幂等 | 28 条 `task.created` + 验收/Issue 历史事件，`dedupeKey` 唯一索引生效，重复启动不新增 |
| 构建/测试 | 通过 | tsc 0 错、build 成功、83/81/0/2 |

---

## 5. 次要项（不阻塞交付）

- **S1 详情默认包体增大**：detail 3.4KB→13.2KB（P1）、7.9KB→27.9KB（P3），因为默认响应由 `model.head` 换成了「`projectPayload` 去掉 tasks」，仍随文档/版本/变更/验收/日报覆盖一起下发（前端确实用到 `data.changes/pendingAcceptances/dailyCoverage`）。D10「瘦身为头 + summary」未字面达成。建议：把交付页已独立取数的 `documents/releaseVersions/changes` 移出默认详情，或在契约里改写成「头 + summary + 概览轻量块，任务树除外」。
- **S2 `GET /:id/tasks?view=` 未实现**：`view=list|board|milestone` 返回同一 payload（实测 `?view=board` 与默认同为 5 条扁平任务），契约 A6 写了该参数。建议在契约标注「由前端分组」或服务端按 view 过滤。
- **S3 `summarySqlCount` 语义随端点变化**：list/board 7，detail/overview 29（多次调用装配累计），meta 同名易误读；建议改名 `summaryAggregateSql` 并在契约写清「每次装配调用累计」。
- **S4 配置快照生命周期**：只挂 `res.on('finish')`（`server/index.js:3358`），未挂 `close`；客户端中断时快照滞留到下一次成功响应（可自愈，但配置变更会延迟生效）。建议 `res.on('close', close)`。
- **S5 里程碑聚合列裁剪过窄**：`json_object` 只带 `id/name/dueDate/status/sortOrder`（`server/project-summary.js:56`），缺 `source/derivedTaskId`；`milestoneStatsBatch → leavesOf` 依赖这两列，派生里程碑当前因 `summaryOf` 只用 status/dueDate 而未暴露差异（实测一致），但后续若在摘要里算里程碑进度会静默归零。建议补齐两列。
- **S6 `nextActions` 验收提示口径变化**：`close=null`（规划中/已完成）时直接置 0，不再回查 `pendingAcceptanceCount`（`server/project-state-machine.js:874-882`）；边界场景（已完成项目仍有待验收）不再提示。
- **S7 `dailyCoverage` 重复装载**：看板一次请求 `SELECT * FROM tasks`、`systemUsers`、`dailyReports` 各 6 次（5 个泳道组 + 汇总），列表 2 次；固定成本但可请求级 memo 一次装载。见 §2.5 第 6 项。
- **S8 配置解析行为变化**：`configValue` 在 JSON 解析失败时改为返回裸字符串（`server/db.js:2389`），对锚点日期是修复，但其他数值键若被写成非 JSON 文本会从「取默认值」变成「返回字符串」。建议仅对已知字符串键放行。

（另有 2 条观察未计入：动态筛选项经浏览器前进/后退不回填 chip 状态，URL 与刷新正确；`activity.backfilled` 汇总事件不在 `ACTIVITY_GROUP_TYPES`，当前 scopeType 不进入项目事件流。）

---

## 6. 回归结果

- `npm test`：83 条，81 通过，0 失败，2 跳过（P3 周报、P5 里程碑契约占位），与开发申报一致。
- `npx tsc --noEmit`：0 错误；`npm run build`：成功（既有 chunk 体积提示）。
- 迁移：三连启动计数完全稳定；进度回填与事件回填均幂等。
- P2a 状态机：`/transitions` 下发 5 个动作、`pause/abort/change_*` 与 summary 一致；旧 `/status` 410；`PMS_P2_STATE=0` 时 503。
- P2b 里程碑/周状态：派生、统计一致；周状态窗口与 `statusUpdateSummaryBatch` 未改口径。
- P2c 看板/点检：11 项指标可复算、`window` 生效、部门范围 403、下钻与详情 0 差异、CSV 全量。
- P2d 链路：`/api/entities/:type/:id/links` 与 `depth=2` 正常，事件回填补齐 task/acceptance/issue。

---

## 7. 放行结论

**P2 可交付。**

前置条件（文档与测试口径，不需改业务代码）：
1. 按 §2.4 更新 `pms-p2-contract.md` §7.2/§12.5 与完成标准：聚合装载层 ≤10 + 整请求固定成本上限（列表 ≤40、看板 ≤50、详情 ≤80）+ 「不随项目数增长」双断言；`requestSqlCount` 从诊断改为断言。
2. 在发布说明标注 `?full=1` 的下线批次，以及 `GET /:id/tasks` 为任务页签唯一入口。

建议随 P3 或性能专项清理 §5 的 8 条次要项，其中 S1（详情按页签裁剪）与 S7（`dailyCoverage` 去重）性价比最高。
