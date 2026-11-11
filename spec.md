# PMS 阶段一规格：WBS 结构化执行与进度可信化

> 依据《项目管理 + 日报管理系统设计方案》第十章路线，本规格只覆盖**阶段一 MVP**，并预留阶段二（PV/EV/AC、SPI/CPI、审阅页、变更审批、预警）与阶段三（健康度五维）的字段和计算入口。
> 状态：待用户评审 → 评审通过后进入实现。

## 1. 目标与非目标

### 1.1 目标（阶段一可验证）
1. 任务即 WBS 节点；叶子任务具备负责人、计划日期、BAC、计量方式、DoD/检查项、依赖、交付物。
2. 项目基线可提交并锁定；锁定后计划日期与 BAC 只能走变更流程。
3. 日报条目结构化：工时 + 剩余工时/检查项/数量 + 证据 + 条目状态（进行中/阻塞/申请完成）。
4. 进度由系统按计量方式计算，派生「自报进度」与「确认进度」两套值，任何变化可追溯到日报条目/验收记录。
5. 项目进度按 BAC 加权汇总。
6. 申请完成 → 验收通过/退回闭环。
7. 每日任务快照与项目快照落库。
8. 阈值、权重、时限全部进入配置表，禁止散落硬编码。
9. 存量项目、任务、点检、日报迁移不丢数据；迁移脚本可重复执行。

### 1.2 非目标（阶段一不做）
- PV/EV/AC、SPI/CPI、EAC 预测页、审阅工作台、变更审批增强、预警中心。
- 健康度五维评分替换（阶段一保留现有启发式健康度，仅数据源改为确认进度）。
- 甘特图、资源负荷图重做。

## 2. 数据模型与迁移

### 2.1 迁移原则
- 全部写入 `server/db.js`，使用现有 `ensureColumn` / `CREATE TABLE IF NOT EXISTS`，启动时执行，可重复跑。
- 新增列一律带默认值或可空，保证旧数据可读。
- 回填只在字段为空/零值时执行，避免二次启动覆盖新数据。
- 迁移前自动备份：`data/pms.db` → `data/backups/pms-<yyyyMMddHHmmss>.db`（仅当本次迁移首次执行时）。

### 2.2 `tasks` 扩展列
| 列 | 类型/默认 | 说明 |
| --- | --- | --- |
| `measureMethod` | TEXT NOT NULL DEFAULT 'remaining' | remaining / checklist / count / zero100 / fifty50 |
| `selfProgress` | INTEGER NOT NULL DEFAULT 0 | 自报进度（系统算） |
| `confirmedProgress` | INTEGER NOT NULL DEFAULT 0 | 确认进度（系统算） |
| `bacHours` | REAL NOT NULL DEFAULT 0 | 当前估算总工时 |
| `acHours` | REAL NOT NULL DEFAULT 0 | 已发生工时 |
| `remainingHours` | REAL | 剩余工时 |
| `baselineBacHours` | REAL | 基线锁定时固化的 BAC |
| `baselineStartDate` / `baselineDueDate` | TEXT | 基线锁定时固化的计划日期 |
| `totalCount` / `doneCount` | REAL NOT NULL DEFAULT 0 | count 计量 |
| `dod` | TEXT NOT NULL DEFAULT '' | 完成定义 |
| `deliverableType` / `deliverableUrl` | TEXT NOT NULL DEFAULT '' | 交付物 |
| `isCritical` | INTEGER NOT NULL DEFAULT 0 | 关键路径标记 |
| `source` | TEXT NOT NULL DEFAULT 'plan' | plan / ad_hoc（文档外临时任务） |
| `acceptanceStatus` | TEXT NOT NULL DEFAULT 'none' | none / pending / approved / returned |

`progress` 保留，语义改为 **确认进度的镜像**，仅系统写入，保证旧前端/统计不崩。

### 2.3 `projects` 扩展列
`baselineLockedAt` TEXT、`baselineFinishDate` TEXT、`baselineBacHours` REAL、`forecastFinishDate` TEXT（阶段一只写基线，预测阶段二）。

### 2.4 `dailyReports` 扩展列
`totalHours` REAL NOT NULL DEFAULT 0、`isBackfill` INTEGER NOT NULL DEFAULT 0、`reviewedBy` TEXT、`reviewedAt` TEXT、`reviewNote` TEXT NOT NULL DEFAULT ''。
status 取值扩展：`draft` / `submitted` / `reviewed` / `locked`（旧数据不动）。

### 2.5 `dailyReportItems` 扩展列
`hours` REAL NOT NULL DEFAULT 0、`remainingBefore` REAL、`remainingAfter` REAL、`remainingIncreaseReason` TEXT NOT NULL DEFAULT ''、`checkedItemIds` TEXT NOT NULL DEFAULT '[]'、`countDelta` REAL NOT NULL DEFAULT 0、`entryStatus` TEXT NOT NULL DEFAULT 'in_progress'、`blockReason` TEXT NOT NULL DEFAULT ''、`blockParty` TEXT NOT NULL DEFAULT ''、`flags` TEXT NOT NULL DEFAULT '[]'、`reviewResult` TEXT NOT NULL DEFAULT ''、`acceptanceId` INTEGER。
`progressBefore` / `progressAfter` 保留展示，但改为服务端计算，不再接受客户端传入。

### 2.6 新表
```sql
taskAssignees(id, taskId, userName, role, acHours REAL DEFAULT 0, remainingHours REAL, lastReportDate TEXT,
              UNIQUE(taskId, userName))
taskChecklistItems(id, taskId, name, weight REAL DEFAULT 0, isDod INTEGER DEFAULT 0,
                   checked INTEGER DEFAULT 0, checkedAt TEXT, checkedBy TEXT, sortOrder INTEGER DEFAULT 0)
taskDependencies(id, taskId, dependsOnId, type TEXT DEFAULT 'FS', createdAt, UNIQUE(taskId, dependsOnId))
dailyReportEvidence(id, itemId, type TEXT, url TEXT, meta TEXT DEFAULT '{}', createdAt)
dailyReportNonProject(id, reportId, category TEXT, hours REAL DEFAULT 0, note TEXT DEFAULT '')
dailyReportPlanItems(id, reportId, taskId, planHours REAL DEFAULT 0, note TEXT DEFAULT '')
taskAcceptances(id, taskId, reportId, itemId, applicant, result TEXT DEFAULT 'pending',
                reason TEXT DEFAULT '', reviewer TEXT, appliedAt, reviewedAt, evidence TEXT DEFAULT '[]')
taskSnapshots(id, taskId, snapshotDate, bacHours, acHours, remainingHours, selfProgress,
              confirmedProgress, status, UNIQUE(taskId, snapshotDate))
projectSnapshots(id, projectId, snapshotDate, bacTotal, selfProgress, confirmedProgress, acHours,
                 remainingHours, healthKey, healthLabel, UNIQUE(projectId, snapshotDate))
workAuditLogs(id, entity, entityId, field, oldValue, newValue, operator, reason, createdAt)
appConfig(key PRIMARY KEY, value TEXT, updatedAt)
```

### 2.7 存量回填（幂等）
1. `bacHours = MAX(1, estimateDays) * hoursPerDay(8)`（仅 bacHours=0 时）。
2. `acHours = bacHours * progress / 100`；`remainingHours = bacHours - acHours`；`selfProgress = confirmedProgress = progress`。
3. `taskAssignees`：按 `assigneesOf(task)` 均分 ac/remaining，余数给主责任人；仅当该任务无记录时插入。
4. 旧任务 `progress = 100` → `acceptanceStatus='approved'`，避免历史完成项进入验收待办。
5. `measureMethod` 全部保持 `remaining`，保证旧数字不变。
6. 不自动锁定基线；由项目负责人在 UI 提交基线。

## 3. 进度计算规则（唯一口径）

配置项 `hoursPerDay=8`、`confirmProgressCap=90`、`checklistWeightTotal=100`。

| 计量方式 | 自报进度 self | 确认进度 confirmed |
| --- | --- | --- |
| remaining | `ac / (ac + remaining)`，`remaining=0` 时为 100 | 验收通过 100；否则 `min(self, cap)` |
| checklist | `已勾选权重和 / 权重总和`（满 100） | 同上 |
| count | `doneCount / totalCount` | 同上 |
| zero100 | 0（除非验收通过） | 验收通过 100，否则 0 |
| fifty50 | 有工时即 50，验收通过 100 | 验收通过 100，否则 50 |

- 父任务不存进度，由叶子按 `bacHours` 加权实时汇总（BAC 为 0 时退回 `MAX(1,estimateDays)` 权重）。
- 项目 `selfProgress` / `confirmedProgress` 均按叶子 BAC 加权；`progress`=confirmed（兼容旧字段）。
- 申请完成：`entryStatus='apply_complete'` 生成 `taskAcceptances(result='pending')`，任务 `acceptanceStatus='pending'`、状态 `in_progress`。
- 验收通过：`approved` + self/confirmed=100 + remaining=0 + 任务 done，写审计。
- 验收退回：`returned` + 任务回 `in_progress` + 保留 self，confirmed=`min(self, cap)`，写审计与退回理由。
- 剩余工时上调：必须填 `remainingIncreaseReason`，写审计；无理由拒绝提交。

## 4. 后端改动

### 4.1 新增 `server/work-progress.js`
导出：
- `getConfig(key)` / `configMap()` / `updateConfig(key,value)`：读写 `appConfig`，带默认值表 `DEFAULT_CONFIG`。
- `bacWeight(task)` / `leafProgress(task)` / `rollupProject(tasks)`：纯计算。
- `recomputeTask(taskId)`：按计量方式回写 self/confirmed/progress/status/acceptanceStatus。
- `recomputeProject(projectId)`：汇总并返回 `{bac, ac, remaining, selfProgress, confirmedProgress}`。
- `applyReportItem(item, operator)`：应用工时、剩余、检查项、数量，返回 `{before, after}`。
- `createAcceptance({taskId, reportId, itemId, applicant, evidence})`。
- `decideAcceptance(id, {result, reason, reviewer})`。
- `snapshotDay(date)`：写 `taskSnapshots` + `projectSnapshots`（UPSERT）。
- `startSnapshotScheduler()`：启动时补当天快照，之后每小时检查一次，按本地日期去重。
- `syncBacFromEstimate(task, oldEstimateDays)`：项目变更改 estimateDays 时同步 BAC/审计。

### 4.2 `server/index.js` 路由
- 新增 `GET /api/config`（登录可见）、`PUT /api/config`（`system` 权限）。
- 新增 `POST /api/projects/:id/baseline`：校验全部叶子有 BAC>0 与日期；写 `baselineLockedAt/baselineFinishDate/baselineBacHours`，任务固化 baseline 字段，审计。重复提交返回 409。
- 新增 `POST /api/tasks/:id/apply-complete`：仅责任人；需证据；创建验收。
- 新增 `GET /api/acceptances?status=pending&projectId=`、`POST /api/acceptances/:id/decision`（项目负责人或 `project:task` 权限）。
- 新增 `POST /api/snapshots/run`（`system`）与 `GET /api/projects/:id/metrics`（阶段一只返回 bac/ac/remaining/self/confirmed）。
- 改造 `GET /api/projects/:id`：返回 `selfProgress`、`confirmedProgress`、`bacHours`、`acHours`、`remainingHours`、`baseline`、`acceptanceSummary`；任务节点带新字段与 `checklist`、`dependencies`。
- 改造 `POST/PATCH /api/daily-reports`：条目校验改为结构化字段；禁止客户端传 `progressBefore/After`；提交时逐条 `applyReportItem`，写证据、非项目工作、次日计划、审计；提交后 `recomputeProject`。
- 改造 `POST /api/tasks/:id/checkins`：返回 409 + `{code:'MANUAL_PROGRESS_DISABLED', hint}`，不再写库；保留 `GET /api/tasks/:id/checkins` 历史。
- 改造 `PATCH /api/tasks/:id`：不接受 `progress`；基线锁定后拒绝修改 `bacHours/startDate/dueDate/estimateDays`（提示走项目变更）。
- 改造 `POST /api/projects/:id/tasks`：新任务写入 `measureMethod`、`bacHours`、`remainingHours`、`dod`、交付物、检查项、依赖；父任务仅作汇总节点。
- `server/project-change.js` 应用变更后调用 `syncBacFromEstimate` 与 `recomputeProject`。

### 4.3 权限
- 复用现有 key，不新增：基线=`project:settings`；验收决策=`project:task` 且须项目负责人；配置=`system`；快照=`system`。
- 日报条目工时/证据沿用 `daily:write`。

## 5. 前端改动

| 文件 | 改动 |
| --- | --- |
| `src/lib/types.ts` | Task 新字段、DailyReportItem 结构化字段、Acceptance、ProjectMetrics、AppConfig |
| `src/lib/api.ts` | 新接口：config、baseline、applyComplete、acceptances、decision、snapshots、metrics；日报入参改结构化 |
| `src/lib/constants.ts` | 计量方式、条目状态、验收状态、交付物类型标签 |
| `src/components/TaskFormModal.tsx` | 计量方式、BAC（与 estimateDays 联动）、DoD、检查项编辑、交付物、依赖、关键路径；去掉进度输入 |
| `src/pages/ReportEditor.tsx` | 条目卡改为：工时、剩余工时（remaining）/检查项勾选（checklist）/数量增量（count）、证据链接、条目状态、阻塞方与原因；去掉百分比滑块 |
| `src/pages/ReportDetail.tsx` | 展示工时、条目状态、证据、剩余变化原因、验收结果；提交人可撤回/编辑规则不变 |
| `src/pages/ProjectDetail.tsx` | 概览新增 BAC/AC/剩余/自报/确认与基线状态；任务表新增计量方式、自报/确认、BAC/AC/R；基线提交按钮；验收待办区；原「点检」按钮改为「写日报」并预选任务；燃尽图优先用快照，旧数据退回点检 |
| `src/pages/reports.css` / `project-detail.css` | 复用现有卡片、Badge、表格样式，仅补结构化条目布局 |

## 6. 移除人工进度入口的影响面
- 任务编辑弹窗与任务详情不再有进度字段；`PATCH /api/tasks/:id` 忽略 `progress`。
- 项目详情「点检」按钮改为跳转日报；手动点检接口返回 409。历史 `checkins` 只读展示。
- 健康度保持现有算法，但输入改为确认进度；阶段三再替换为五维评分。
- 修改 `estimateDays` 在基线锁定后需走项目变更，避免绕过 BAC。

## 7. 配置项（appConfig 默认值）
`hoursPerDay=8`、`standardDailyHours=8`、`maxDailyHours=12`、`minHoursRatio=0.8`、`confirmProgressCap=90`、`checklistWeightTotal=100`、`leafMinHours=4`、`leafMaxHours=40`、`backfillWorkdays=5`、`spikeThreshold=40`、`estimateGrowthRatio=0.3`、`reportEditCutoffHour=10`、`reviewOverdueWorkdays=2`、`acceptanceOverdueWorkdays=3`、`blockOverdueWorkdays=2`、`missingReportDays=2`、`overloadRatio=1.2`、`snapshotHour=0`。阶段二/三权重与阈值一并建键，阶段一仅生效前 6 项。

## 8. 验证步骤（阶段一完成必须实测并留数）
1. 备份并启动 `node server/index.js` 两次，确认迁移无报错、表/列齐全、任务与日报行数不变。
2. 新建项目 `P1`，叶子任务：T1 BAC 16h（remaining）、T2 BAC 8h（checklist 两项各 50）、T3 BAC 16h（remaining）。
3. 提交基线，确认项目锁定、任务固化 baseline 字段。
4. 提交日报（作者=责任人）：T1 工时 4、剩余 12；T2 勾选 1 项；T3 工时 16、剩余 0、条目状态「申请完成」+证据。
5. 核对：T1 self=25、confirmed=25；T2 self=50、confirmed=50；T3 self=100、confirmed=90、验收待办 1 条。
6. 项目 confirmed = (25×16 + 50×8 + 90×16) / 40 = **56%**；self 同为 56%。
7. 验收通过 T3 → confirmed=100，项目 confirmed = **60%**；任务 T3 变 done。
8. 新建 T4 再走「申请完成 → 退回」，确认 confirmed 回到 90、状态回进行中、审计与退回理由可见。
9. 触发 `POST /api/snapshots/run`，核对当天 `taskSnapshots` 4 行、`projectSnapshots` 1 行，数值与接口一致。
10. 手动点检接口返回 409；任务 PATCH 无法改进度；基线锁定后改日期被拒。
11. 前端回归：项目详情、日报列表/编辑/详情、驾驶舱无报错；旧日报可打开；旧燃尽图仍显示。

## 9. 验收标准
- 上述 11 条全部通过，且迁移重复执行不报错。
- `npm run build` 通过（前端类型/构建无错）。
- 阶段一完成后提交一次 commit，并在汇报中给出提交号、页面清单、实测数值、与原实现差异。

## 10. 风险与回退
- 风险：日报结构变化影响历史草稿 → 兼容读取，旧条目按 remaining 解释，缺字段取默认值。
- 风险：BAC 回填改变权重口径 → 采用 `MAX(1,estimateDays)` 与旧权重一致，验证项目进度与迁移前一致。
- 回退：保留数据库备份；接口层保留 `tasks.progress` 镜像，前端可回退展示。
