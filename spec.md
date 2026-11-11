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

---

# 阶段三规格：五维健康度、管理视图、工作日历与集成

> 依据设计文档第六、七章 3/4 节与第十章阶段三。约束：增量迁移、阶段一/二行为不回退、阈值权重全部走 `appConfig`、视觉沿用现有风格、健康度必须可解释可下钻。

## 11. 目标与非目标
### 11.1 目标
- 健康度改为五维加权评分，替换原 `projectHealth` 启发式规则；项目列表、驾驶舱、团队视图统一使用新分数。
- 健康度可解释：分数 → 维度 → 扣分项 → 任务/成员/日报三级下钻；规则、权重、阈值在页面可见。
- 管理视图：团队健康矩阵、资源负荷热力图、工时投向、变更与风险、数据质量。
- 工作日历：节假日/调休与成员请假，驱动可用工时、资源负荷与预计完工排程。
- 集成：证据链接自动识别类型（仅识别归类，不拉取外部平台）；移动端日报快速填报。

### 11.2 非目标
- 不调用 GitLab/飞书/Confluence 等外部 API，不校验外链有效性。
- 不重写阶段二挣值、预警、审阅、变更已有规则；只读取其结果参与评分。
- 不改变任务/日报的既有写入口径。

## 12. 数据模型与迁移（server/db.js）
新增表（`CREATE TABLE IF NOT EXISTS`，随主 `db.exec` 建表）：
- `projectHealthHistories(id, projectId, date, rawLevel, finalLevel, score, rawScore, dimensions TEXT, reasons TEXT, forced TEXT, createdAt, UNIQUE(projectId,date))`
- `projectHealthNotes(projectId PK, deviation, mitigation, updatedBy, updatedAt)`
- `workCalendarDays(date PK, type TEXT 'holiday'|'workday', note, updatedBy, updatedAt)`
- `memberLeaves(id, userName, startDate, endDate, availableHours REAL, reason, createdBy, createdAt)`

新增 `migrateStage3Health()`：marker `.work-health-v1`，首次执行备份数据库；调用 `seedWorkProgressConfig()` 补配置键；无存量回填（历史为空时首日按当日原始等级引导）。迁移幂等，可重复启动。

`appConfig` 新增键（`WORK_PROGRESS_CONFIG`）：
`healthWeightSchedule=30`、`healthWeightMilestone=25`、`healthWeightCost=15`、`healthWeightRisk=15`、`healthWeightData=15`、`healthScores=[100,70,40,0]`、`healthScheduleBands=[1,0.9,0.8]`、`healthMilestoneBands=[3,5,10]`、`healthCostBands=[1,0.9,0.8]`、`healthRiskBands=[2,5,8]`、`healthDataBands=[0.9,0.7,0.5]`、`healthGreenThreshold=80`、`healthYellowThreshold=60`、`healthStabilizeWorkdays=2`、`healthMilestoneRedDays=5`、`healthCriticalBlockDays=3`、`healthReportWindowDays=5`、`healthReportLowRate=0.7`、`healthAcceptanceTimelyDays=3`、`loadIdleRatio=0.7`、`loadHighRatio=1.0`、`loadOverloadRatio=1.2`、`dailyAvailableHours=8`。

## 13. 健康度算法（server/health.js）
`computeProjectHealth(projectId,{date,record=false})` 返回视图；`recordHealth(projectId,date)` UPSERT 当日历史。

### 13.1 五维与四档
权重：进度 SPI 30%、里程碑 25%、成本 CPI 15%、风险 15%、数据可信度 15%。单项分值 `[100,70,40,0]`，区间左闭右开：
- SPI（越高越好，`healthScheduleBands`）：`>=1.0→100`、`[0.9,1.0)→70`、`[0.8,0.9)→40`、`<0.8→0`。
- 里程碑延期工作日（越低越好，`healthMilestoneBands`）：`<3→100`、`[3,5)→70`、`[5,10)→40`、`>=10→0`。延期 = `forecastFinishDate` 对比 `baselineFinishDate`，无基线时对比 `project.endDate`，按工作日计。
- CPI（越高越好，`healthCostBands`）：同 SPI 档位；`AC=0` 时记 100 并标注「尚无实际工时」。
- 风险（越低越好，`healthRiskBands`）：风险暴露值 = 未关闭 Issue（P0=4/P1=3/P2=2/P3=1）+ 阻塞中关键任务×3 + 逾期关键任务×2；`<2→100`、`[2,5)→70`、`[5,8)→40`、`>=8→0`。
- 数据可信度：近 `healthReportWindowDays` 个工作日项目责任人日报提交率（60%）+ 验收及时率（40%）；两项各自按 `[0.9,0.7,0.5]` 四档，加权后四舍五入到四档之一。

### 13.2 合成与颜色
- 合成分 = `Σ(维度分×有效权重)/100`，保留 1 位小数；`>=80` 绿、`60–79` 黄、`<60` 红（阈值走配置）。
- `PV < BAC×10%`（复用 `pvScoreFloor`）时 SPI 与 CPI 不参与评分：两维 `enabled=false`，剩余三维权重按比例放大到合计 100%，页面显式说明。
- 强制规则（在合成色之上生效）：
  1. 里程碑预计延期 > `healthMilestoneRedDays` 个工作日 → 直接红。
  2. 关键路径任务阻塞 > `healthCriticalBlockDays` 个工作日 → 至少黄。
  3. 近 5 个工作日日报提交率 < `healthReportLowRate` → 数据可信度加注「低」，不直接改色。
- 防抖动：当日原始等级与上一工作日历史最终等级不同时，只有上一工作日原始等级也等于当日原始等级（连续 2 个工作日满足）才变色；否则维持上一工作日最终色，并返回 `pendingChange` 说明。历史为空时首日按原始等级引导。
- 趋势：返回最近 10 条历史 `{date, score, finalLevel}`。
- 颜色映射保留既有语义键：绿 `healthy/进展正常/success`，黄 `risk/需关注/warning`，红 `risk/高风险/danger`；`completed/aborted/paused/wrapup` 仍按生命周期返回。

### 13.3 解释与下钻
`dimensions[]` 每项含 `key/label/weight/effectiveWeight/score/enabled/value/valueLabel/reason/drill[]`；`drill` 元素 `{type:'task'|'member'|'report'|'project', id, title, detail, link}`，链接分别到项目任务、团队成员、对应日期日报/审阅页。`deductions[]` 按失分 `有效权重×(100-分)/100` 倒序取前 3，含原因与下钻。`forcedRules[]` 返回是否触发、级别、说明。`rules` 返回权重、阈值、档位、防抖天数、配置键清单，供页面展示。

### 13.4 偏差说明
黄/红项目 `notesRequired=true`。`PUT /api/projects/:id/health-note` 保存 `deviation/mitigation/updatedBy`；黄红项目缺失时在总览标红提示。

## 14. 工作日历（server/calendar.js）
- `isCalendarWorkday(date)`：`workCalendarDays` 的 `holiday/workday` 覆盖周末规则，带进程内缓存，CRUD 后失效。
- 修改 `server/earned-value.js` 的 `isWorkday/addWorkdays/workdayCount` 改用 `isCalendarWorkday`，使预计完工与预警工作日口径跟随日历（无覆盖数据时与现状完全一致）。
- `availableHours(userName,date)`：命中请假区间取 `availableHours`（默认 0，可半天），否则 `dailyAvailableHours`。
- `weekCapacity(userName, weekStart)`：7 天可用工时合计。
- 路由：`GET /api/calendar?from&to`、`PUT /api/calendar/day`、`POST /api/calendar/leaves`、`DELETE /api/calendar/leaves/:id`、`GET /api/calendar/capacity?from&to`；写操作需 `team:view` 或 `system:audit`。

## 15. 管理视图（server/management-view.js + 路由）
- `GET /api/management/overview?date=`：项目健康矩阵（按最终等级红置顶、同色按分数升序）、`score/level/rawLevel/pendingChange/dimensions 摘要/notes`；黄红缺说明计数；变更与风险（待审批基线变更、未关闭红色/黄色预警、P0/P1 Issue）；数据质量（提交率、验收及时率、按成员明细）。
- `GET /api/management/resources?from&to`：人员×周热力图。计划工时 = 任务剩余工时按 `max(today,startDate)~dueDate` 的日历工作日均摊到周；可用工时 = `weekCapacity` 扣除请假；`ratio=计划/可用`，四档 `<0.7 空闲`、`[0.7,1.0) 正常`、`[1.0,1.2) 偏高`、`>=1.2 过载`；单元格含任务构成明细。
- `GET /api/management/effort-mix?from&to`：项目工作（有任务工时的日报条目）、非项目工作（`dailyReportNonProject` 非计划外分类）、计划外工作（分类=计划外工作）占比与按成员明细。
- 权限：`team:view`，项目级数据再叠加 `assertProjectVisible`。

## 16. 集成
### 16.1 证据自动识别（server/evidence.js）
`classifyEvidence(url,{type})` → `{kind:'commit'|'doc'|'design'|'issue'|'test'|'attachment'|'other', provider, label}`：
- `github/gitlab/gitee/bitbucket` 的 `/commit/`、`/-/commit/`、`/commits/` → `commit`
- 飞书 `docx/wiki/sheets/slides`、Confluence、Notion、语雀 → `doc`
- Figma/Axure/MasterGo → `design`；Jira/禅道/GitHub issue → `issue`；本地附件/上传 → `attachment`
- 其它 http(s) → `other`。在 `dailyReportView` 证据与验收证据上附加 `classification`，仅识别不拉取，边界在页面标注。

### 16.2 移动端日报快速填报
- `src/pages/QuickReport.tsx`（路由 `/daily-reports/quick`）：按项目折叠卡片，展开后仅保留「工时 / 剩余 / 状态」三个输入；提交复用现有日报保存/提交接口；桌面端保持同一页面可用。
- `GET /api/reports/quick?date=` 返回当前用户当日草稿、项目与任务默认剩余，避免前端另起口径。

## 17. 前端改动
| 文件 | 改动 |
| --- | --- |
| `src/components/HealthScoreCard.tsx` | 分数、等级、趋势、维度/扣分项/强制规则/配置展开，下钻链接，偏差说明表单 |
| `src/pages/TeamHealth.tsx`（`/team/health`） | 团队健康矩阵（红置顶、按分排序、应对措施）、资源负荷热力图（单元格展开）、工时投向、变更与风险、数据质量 |
| `src/pages/WorkCalendar.tsx`（`/team/calendar`） | 月历编辑节假日/调休、请假登记、每日可用工时 |
| `src/pages/QuickReport.tsx`（`/daily-reports/quick`） | 移动端快速填报 |
| `src/pages/ProjectCockpit.tsx` | 驾驶舱顶部接入 `HealthScoreCard` |
| `src/components/Layout.tsx` / `src/App.tsx` | 导航「健康与负荷」「工作日历」「快速日报」与路由 |
| `src/lib/types.ts` / `api.ts` / `pages/stage3.css` | 类型、接口、沿用既有 token 的样式 |

## 18. 验证与验收
1. 迁移：复制主库到 `.verify-stage3\data`，连续启动两次；表/配置齐全、阶段一/二数据行数不变、marker 幂等。
2. 真实项目：输出至少 3 个项目的健康分、五维拆解、强制规则、趋势；记录迁移前旧健康色与迁移后新色对照。
3. 防抖：构造「前一日黄、当日原始红」→ 保持黄并给出 `pendingChange`；再补前一日原始红 → 当日变红。
4. 强制规则：里程碑延期 >5 工作日 → 红；关键任务阻塞 >3 工作日 → 至少黄；提交率 <70% → 数据可信度低标注。
5. PV<10%：确认 SPI/CPI 标记不参与、剩余权重合计 100%、合成分可复算。
6. 资源负荷：输出人员×周计划/可用/比值实测数值，抽查单元格任务构成合计等于计划工时；请假后可用工时为 0 且比值变化。
7. 工时投向：三类占比合计 100%，与日报明细抽查一致。
8. 界面回归：阶段一/二页面（项目、日报、审阅、验收、变更、预警、驾驶舱）无报错；新页面在 1280 与 390 宽度可用。
9. `npm run build` 通过；清理临时脚本；提交并输出提交号、页面清单、实测数据。

## 19. 风险与回退
- 健康度口径变化会影响项目列表颜色 → 首日历史为空时按原始等级引导，并在汇报中给出前后对照；保留 `legacyProjectHealth` 供比对，不回退数据。
- 日历覆盖若误配会导致排程偏移 → 仅 `team:view/system:audit` 可写，写操作审计；无覆盖时行为与现状一致。
- 资源负荷依赖任务计划日期 → 缺日期时按项目周期/本周兜底并在单元格标注「估算」。

---

# PMS 阶段四规格：持续优化

> 依据设计文档第十章阶段四（估算校准、智能辅助、复盘报告、规则调优），并补齐阶段三「IM 消息提醒」「移动端待办处理」两个缺口。
> 原则：增量迁移、不改阶段一至三已有口径；阈值/权重/时长全部进 `appConfig`；验证只在隔离副本 `.verify-stage4\data` 做。

## 20. 数据与配置（`server/db.js`）

### 20.1 新表
```sql
CREATE TABLE IF NOT EXISTS tuningReviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL UNIQUE,          -- 2026Q4
  snapshot TEXT NOT NULL DEFAULT '[]',  -- 复核时的证据快照
  suggestions TEXT NOT NULL DEFAULT '[]',
  appliedKeys TEXT NOT NULL DEFAULT '[]',
  operator TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL
);
```
不新增校准/复盘/辅助结果表：三者均按需实时计算，避免与既有快照、审计重复存储。

### 20.2 新增配置键（`WORK_PROGRESS_CONFIG`，`INSERT OR IGNORE` 自动补种）
| 键 | 默认 | 用途 |
| --- | --- | --- |
| `calibrationLookbackDays` | 180 | 校准样本回看天数 |
| `calibrationMinSamples` | 3 | 低于该样本数标记「样本不足」 |
| `calibrationPriorHours` | 24 | 向 1.0 收缩的先验工时 |
| `calibrationMinRatio` / `calibrationMaxRatio` | 0.5 / 2 | 系数钳制区间 |
| `assistantEvidenceDays` | 7 | 草稿引用证据的回看天数 |
| `assistantProgressJump` | 30 | 进度跳涨识别阈值（百分点） |
| `assistantHoursNoNote` | 6 | 无说明工时的提示阈值 |
| `tuningReviewDays` | 90 | 季度复核窗口（当期实际天数） |
| `tuningMinDecisions` | 5 | 误报率最少处理样本 |
| `tuningFalsePositiveRate` | 0.3 | 误报率调优触发线 |
| `tuningWeightShareLimit` | 0.4 | 单一维度扣分占比调优线 |
| `imWebhookUrl` | `''` | IM 机器人 webhook，空表示待接入 |
| `imWebhookType` | `generic` | `generic` / `feishu` / `wecom` 报文格式 |
| `imTimeoutMs` | 3000 | 投递超时 |

### 20.3 迁移
- 主建表语句新增 `tuningReviews`；新增 `migrateStage4Tuning()`：首次备份 + marker `.work-tuning-v1` + `seedWorkProgressConfig()`，在主迁移链末尾调用。
- 不新增/不回填业务列，阶段一至三数据行数必须保持不变。

## 21. 估算校准（`server/calibration.js`）

### 21.1 口径
- 样本：叶子任务且满足其一：`acceptanceStatus='approved'` / `status='done'`（实际偏差），或 `baselineBacHours>0` 且未完成（预测偏差，EAC=`acHours+remainingHours`）。
- 单任务比值：实际/预测工时 ÷ `baselineBacHours`；无 `baselineBacHours` 的任务不进入样本（如实标注样本不足，不臆造历史）。
- 聚合：按基线工时加权；`系数 = (Σ实际 + 先验) ÷ (Σ基线 + 先验)`，按 `calibrationMinRatio/MaxRatio` 钳制，保留 2 位。
- 输出三个维度：整体、个人（按 `taskAssignees` 的 AC 份额归集）、任务类型（`deliverableType || measureMethod`）。
- 建议值：`suggestedBac = round(baseHours × 系数, 1)`；不含系数时返回 `null` 并说明原因。

### 21.2 模块导出
`calibrationModel({ lookbackDays, asOf })`、`suggestBac({ hours, userName, taskType })`，均为纯读。

### 21.3 接口与页面
- `GET /api/calibration?lookbackDays=`（登录可见，按数据范围过滤项目）：`{ config, overall, byPerson[], byType[], samples, basis, note }`。
- `src/pages/Calibration.tsx`（`/team/calibration`）：整体/个人/类型三张表，展示样本数、系数、置信度、建议公式；右侧小计算器（基准工时 + 责任人 + 类型 → 建议 BAC）。导航放在「团队管理」。

## 22. 智能辅助（`server/assistant.js`）

### 22.1 日报草稿
`reportDraft({ author, date })`：
- 数据源仅限站内：当日分配给我的叶子任务、当日已有日报条目、我近 `assistantEvidenceDays` 天日报中的证据链接、任务交付物链接。
- 每条给出：任务、项目、已有工时（无则 `null`，不编造）、建议说明（任务标题 + 当前确认进度 + 最近证据），并标注 `reason`。
- 明确边界：不请求 GitHub/飞书等外部平台，不自动提交，只生成建议。

### 22.2 描述与进度不一致
`inconsistencies({ date, projectId })` 规则（全部可解释、带日报下钻）：
1. `note_says_done`：说明含「完成/已完成/done/关闭」但条目状态非 `apply_complete`；
2. `remaining_zero_no_apply`：剩余为 0 但未申请完成；
3. `progress_jump`：进度增量 ≥ `assistantProgressJump` 且无证据；
4. `hours_without_note`：工时 ≥ `assistantHoursNoNote` 且无说明；
5. `blocked_no_reason`：阻塞但无原因；
6. `apply_complete_no_evidence`：申请完成但无证据。

### 22.3 接口与页面
- `GET /api/assistant/report-draft?author=&date=`：本人或 `team:view`。
- `GET /api/assistant/inconsistencies?date=&projectId=`：`team:view` 或 `project:task`，结果按数据范围过滤项目。
- `src/pages/Assistant.tsx`（`/assistant`）：左侧草稿建议（可一键复制文本），右侧不一致清单（按严重度、可下钻日报/任务）。导航放在「工作空间」。

## 23. 复盘报告（`server/retrospective.js`）

`buildRetrospective(projectId, { asOf })` 输出：
- **概览**：项目、负责人、状态、起止、基线锁定时间。
- **偏差**：BAC/AC/EAC/VAC、SPI/CPI、完成率、基线完工 vs 预测 vs 实际完工、延期工作日；任务级偏差 Top 10（基线 BAC − 实际 AC，含比例）。
- **变更**：项目变更、基线变更、临时任务三类的数量与明细，标注「变更是否洗掉偏差」。
- **工时投向**：本项目按成员、按任务类型汇总；项目成员在同期的非项目/计划外工时；三类占比。
- **质量**：验收通过/退回/一次通过率/平均等待工作日；Issue 按状态与类型统计。
- **健康**：期间健康历史趋势、最新五维、偏差说明与应对措施。
- **Markdown**：服务端生成可直接粘贴的复盘正文。

接口：`GET /api/projects/:id/retrospective?asOf=`（`assertProjectVisible`），`?format=markdown` 返回 `text/plain`。

页面：`src/pages/ProjectRetrospective.tsx`（`/projects/:id/retrospective`），卡片式分区 + 打印友好；入口放在项目驾驶舱与项目详情头部，不新增全局导航。

## 24. 规则调优（`server/tuning.js`）

- 周期：`YYYYQn`，默认当前季度；窗口按 `tuningReviewDays` 截断。
- 证据：期内预警按规则/等级/处理结果计数、误报率、平均处理工作日；健康历史等级分布、五维扣分占比、防抖翻转次数。
- 建议（只给建议，不自动改）：
  - 误报率 > `tuningFalsePositiveRate` 且已处理 ≥ `tuningMinDecisions` → 放宽 `spiYellow/spiRed/cpiYellow/cpiRed`（各 0.05，下限 0.7）、`milestoneDelayRedDays +1`、`alertDedupHours +12`；
  - 单一维度扣分占比 > `tuningWeightShareLimit` → 该维度 −5，缺口按比例补给占比最低维度，权重合计保持 100；
  - 证据不足时输出「样本不足，不建议调整」。
- `applySuggestions({ period, keys, operator })`：仅接受本次复核返回的建议键，逐项 `updateConfig`，写 `tuningReviews` 与审计。
- 接口：`GET /api/tuning/quarterly?period=`（`team:view`）、`POST /api/tuning/apply`（`system:audit`）。
- 页面：`src/pages/RuleTuning.tsx`（`/team/tuning`）：周期切换、证据卡片、建议表（当前值→建议值、理由、证据）、应用按钮；无 `system:audit` 时只读。

## 25. 阶段三缺口补齐

### 25.1 IM 消息提醒（`server/notification-service.js`）
- 通道注册表增加 `im`（IM 提醒）；`ready` 动态取决于 `imWebhookUrl` 是否配置。
- 已配置时按 `imWebhookType` 组装 `{msg_type:'text', content:{text}}`（飞书）/ `{msgtype:'text', text:{content}}`（企微）/ `{title, text}`（通用），`fetch` 投递，`imTimeoutMs` 超时，失败不阻断站内通知；记录最近一次投递状态。
- 未配置时返回「待接入」回执，不产生数据。
- `GET /api/notifications/channels` 返回通道与 IM 投递状态；通知中心页面展示 IM 通道卡片与配置提示。
- 边界：只支持 webhook 机器人，不接入企业 IM 应用鉴权与消息回执。

### 25.2 移动端待办处理
- `GET /api/reports/quick` 增加 `todos`：待我验收、待我审阅日报、待我审批（来自通知 kind 计数）、我负责的逾期任务；每项含数量与链接。
- `QuickReport.tsx` 顶部新增「待办处理」卡片，可折叠，点击跳转对应页面；不影响既有快速填报。

## 26. 验证与验收（隔离副本 `.verify-stage4\data`）

1. 复制主库到隔离目录，连续启动两次：新表/新配置齐全，阶段一至三表行数与复制前一致，marker 幂等。
2. 校准：输出整体/个人/类型三组系数、样本数与公式；手工复核至少 1 个人的加权比值。
3. 草稿：对真实成员生成某日草稿，条目均能对应到当日任务与站内证据；无外部平台请求。
4. 不一致：在隔离库构造 1 条「说明写完成但状态进行中」的条目，确认能被识别并下钻；原库不受影响。
5. 复盘：对已结项项目生成报告，核对 BAC/AC/EAC、变更数量、工时投向与验收统计；Markdown 可复制。
6. 调优：当期证据计数与 SQL 抽查一致；应用 1 条建议后配置变更、`tuningReviews` 与应用审计均存在。
7. IM：本地启动临时 HTTP 接收端，配置 `imWebhookUrl` 后触发通知，确认收到报文并记录状态；清空配置后回执「待接入」。
8. 移动端：`/api/reports/quick` 的 `todos` 数量与待验收/待审阅实际数量一致；390 宽度可用。
9. 回归：阶段一至三页面（项目、日报、审阅、验收、变更、预警、健康、日历）无报错；`npm run build` 通过。
10. 清理临时脚本与隔离目录，提交并汇报：做了什么、实测数据、页面/接口清单、提交号。

## 27. 风险与边界
- 历史任务缺 `baselineBacHours` 时校准样本会很少 → 如实展示「样本不足」，不用估算值反推，不伪造系数。
- 复盘依赖日报与验收数据完整性 → 缺失项在报告中标注「数据不足」，不做推断。
- 调优只输出建议并需人工应用 → 避免阈值被自动漂移；每次应用留审计与季度快照。
- IM 仅 webhook 机器人 → 企业 IM 应用鉴权、消息回执、@提醒不在本期范围。

---

# 审计修复批次规格：B1 / B2 / S1 / S3

> 来源：独立审计四项确认问题。执行顺序固定 **B1→B2→S1→S3**，每项单独汇报（根因、改法、实测前后对比、提交号），四项完成后统一回归。
> 约束：暂停第 11/12 章新功能；不破坏阶段一至四既有行为；只做增量迁移；实测只在隔离副本 `.verify-audit\data` 进行；写接口已有权限校验保持不动（除 B2/S1 内部状态机）。

## 28. 全局原则

1. 迁移全部走 `server/db.js` 的 `ensureColumn`，每批新增一个 marker 与首次备份，可重复启动。
2. 任何状态回滚/重算都必须可追溯：写 `workAuditLogs`，报告中给出核对 SQL 与受影响条数。
3. 不改既有接口的请求/响应字段语义，只新增字段；前端缺字段时按旧值渲染。
4. 验证基线：复制 `data/` 到 `.verify-audit/data/`，用 `PMS_DATA_DIR` 启动；主库只读备份，不在主库上跑修复。

## 29. B1：日报退回重提二次计账

### 29.1 根因
- `server/execution.js` `refreshReportReview()` 退回时只把 `dailyReports.status` 改回 `draft`，已写回任务的 AC、`doneCount`、`remainingHours`、检查项均未处理。
- `server/index.js` `POST /api/daily-reports/:id/submit` 仅当 `status === 'submitted'` 才早退；重提时对全部条目无条件 `applyReportItem`，未读 `item.applied`，而 AC 与 `doneCount` 都是加量，导致重复计账；同时重复插入 `checkins`、重复调用 `createAcceptance`。

### 29.2 数据模型（增量）
`server/db.js` 新增 `migrateReportReapply()`（marker `.work-report-reapply-v1`，首次备份后执行）：

| 表 | 列 | 定义 | 用途 |
| --- | --- | --- | --- |
| `dailyReports` | `reapplyPending` | `INTEGER NOT NULL DEFAULT 0` | 退回后标记「待重算」，提交成功清零 |
| `dailyReportItems` | `appliedHours` | `REAL NOT NULL DEFAULT 0` | 已写回的工时增量 |
| `dailyReportItems` | `appliedCountDelta` | `REAL NOT NULL DEFAULT 0` | 已写回的数量增量 |
| `dailyReportItems` | `appliedCheckedIds` | `TEXT NOT NULL DEFAULT '[]'` | 已勾选的检查项 |
| `dailyReportItems` | `appliedRemainingAfter` | `REAL` | 已写回的剩余工时目标值 |
| `dailyReportItems` | `appliedEntryStatus` | `TEXT NOT NULL DEFAULT ''` | 已写回的条目状态 |
| `dailyReportItems` | `appliedAt` | `TEXT` | 最近一次写回时间 |

迁移同时导出 `dataDir`（`export const dataDir`）供修复脚本定位 marker。迁移末尾对存量 `applied=1` 条目回填快照：`appliedHours=hours`、`appliedCountDelta=countDelta`、`appliedCheckedIds=checkedItemIds`、`appliedRemainingAfter=remainingAfter`、`appliedEntryStatus=entryStatus`、`appliedAt=COALESCE(appliedAt, createdAt)`。

### 29.3 退回语义：标记待重算，不回滚

`refreshReportReview()` 在存在 `reviewResult='returned'` 时执行：

```sql
UPDATE dailyReports
SET status='draft', reviewedBy=NULL, reviewedAt=NULL, reapplyPending=1
WHERE id=?
```

**理由（写入代码注释与本批次汇报）**：
- `remainingHours` 是绝对值，退回后可能已有后续日报调整过同一任务；直接回滚会覆盖后续填报，产生新的错账。
- AC 与 `doneCount` 是增量，保留已写回快照并按差值重放即可幂等，不需要回滚。
- 因此选择「标记待重算 + 差异应用」，而不是「退回即回滚」。

### 29.4 重提差异应用（`POST /api/daily-reports/:id/submit`）

1. 幂等门：`if (report.status !== 'draft') return { report, effects: [], autoCompleted: null }`（覆盖 submitted / reviewed / locked，重复调用不再写库）。
2. 每条有 `taskId` 的条目读取 `appliedHours/appliedCountDelta/appliedCheckedIds/appliedRemainingAfter/appliedEntryStatus`，计算：
   - `hoursDelta = Number(item.hours) - appliedHours`（可负，用于更正少报）
   - `countDiff = Number(item.countDelta) - appliedCountDelta`
   - `newCheckedIds = checkedItemIds - appliedCheckedIds`（只补新增，不取消）
   - `remainingChanged = String(item.remainingAfter ?? '') !== String(appliedRemainingAfter ?? '')`
   - `statusChanged = (item.entryStatus||'in_progress') !== (appliedEntryStatus || '')`
   - `firstApply = !item.applied`
   - `changed = firstApply || hoursDelta!==0 || countDiff!==0 || newCheckedIds.length>0 || remainingChanged || statusChanged`
3. `changed === false`：跳过 `applyReportItem`、跳过 checkin，不重复建验收。
4. `changed === true`：调用 `applyReportItem`，入参改为差值（`hours: hoursDelta`、`countDelta: countDiff`、`checkedItemIds: newCheckedIds`、`remainingAfter` 仍为绝对值、`entryStatus` 为当前值），并只插入 1 条 checkin。
5. `server/work-progress.js` `applyReportItem` 的 `hours` 改为有符号增量：`nextAc = Math.max(0, target.acHours + deltaHours)`，非 0 即审计；`countDelta` 结果同样下限 0。既有正数调用行为不变。
6. 「申请完成」：
   - 若 `item.acceptanceId` 对应记录存在且 `result` 为 `pending` 或 `approved` → 复用，不新建；
   - 若为 `returned` 且本次 `changed` → 允许新建一条 pending（复审场景）；
   - 若为 `returned` 且未变更 → 不新建。
7. 写回条目：`progressBefore` 在已应用时保留原值、`progressAfter` 更新为最新；`applied=1`；同步写 `applied*` 快照；提交成功 `reapplyPending=0`。
8. 基线变更幂等：`server/execution.js` `baselineChangeFromItem()` 的重复判断从「仅 pending」改为「同 `sourceItemId` 且 `status IN ('pending','approved')` 即复用」，避免重提重复生成变更申请。

### 29.5 历史重复计账修复（`server/repair.js`）

新增 `repairDuplicateReportApplications()`，marker `.repair-report-double-count-v1`，由 `server/index.js` 启动时调用（只执行一次，返回统计并 `console.log`）。

- 识别口径：`checkins WHERE source='daily_report' AND dailyReportId IS NOT NULL`，按 `(dailyReportId, taskId)` 统计 `COUNT(DISTINCT createdAt)` = 提交批次 `n`；`n>1` 即为重复写回，重复次数 `n-1`。
- 扣减口径：取该 `(reportId, taskId)` 最新一条 `dailyReportItems` 的 `hours` 与 `countDelta`，`extraHours=(n-1)*hours`、`extraCount=(n-1)*countDelta`。
- 执行：
  1. `taskAssignees` 中该任务、`userName=report.author` 的 `acHours = MAX(0, acHours-extraHours)`；
  2. `tasks.doneCount = MAX(0, doneCount-extraCount)`；
  3. `recomputeTask(taskId)`；
  4. 写 `workAuditLogs`：entity=`task`、field=`acHours|doneCount`、reason=`修复日报 #X 重复计账（n 次提交，扣减 n-1 次）`。
- 验收重复：同一 `taskId` 存在多条 `result='pending'` 时，保留最新一条，其余置 `result='returned'`、`reason='历史重复申请已合并'`、`reviewer='系统'`、`reviewedAt=now`。
- 不删除 `checkins` 历史（保留审计原貌），数值以扣减后的任务/分摊行为准；报告中说明该取舍。
- 输出统计：受影响日报数、任务数、扣减 AC 合计、回退数量合计、合并验收数；并附核对 SQL。

### 29.6 B1 验证
1. 隔离库新建任务 T（remaining，BAC 16h）与日报：工时 4、剩余 12、数量 +2、勾选 1 项、申请完成。
2. 提交 → 记录 AC/剩余/doneCount/checkin 数/验收数。
3. 审阅「要求修改」→ 日报回 draft、`reapplyPending=1`、任务数值不变。
4. 原样重提 → AC 与 doneCount 不变、checkin 不新增、pending 验收不新增、`reapplyPending=0`。
5. 改为工时 6、数量 +3、再勾 1 项后重提 → AC 只再 +2、doneCount 只再 +1、检查项累计 2 项、checkin 只多 1 条、验收仍为同一条。
6. 对 reviewed 状态再次调用 submit → 直接早退，数值不变。
7. 历史修复：在隔离库构造「提交→退回→重提」旧数据，跑修复脚本，核对扣减前后数值与统计条数。

## 30. B2：预警处理结果被每小时巡检重置

### 30.1 根因
`server/alerts.js` `upsertAlert()` 对已存在预警无条件 `status='open'`，并在 `reopen` 时清空 `handledBy/handledAt/handleNote`；每小时 `startAlertScheduler()` 全量评估后，人工「已处理/接受风险/误报」被冲掉，且已处理预警会再次推送，`tuning.js` 误报率因此恒为 0。当前也没有「条件消失 → resolved」的收敛逻辑。

### 30.2 数据模型
`server/db.js` 新增 `migrateAlertLifecycle()`（marker `.alert-lifecycle-v1`，首次备份）：
- `alerts.resolvedAt TEXT`
- `alerts.active INTEGER NOT NULL DEFAULT 1`

### 30.3 `upsertAlert` 新语义
- 已存在且 `active=1`：只更新事实字段 `level=MAX(level, new)`、`title`、`detail`、`lastAt`；**不修改** `status/handledBy/handledAt/handleNote/firstAt`。
- 已存在且 `active=0`（条件曾消失后再次出现）：视为新周期，重置 `status='open'`、`handledBy/handledAt/handleNote` 清空、`firstAt=now`、`active=1`、`resolvedAt=NULL`。
- 通知：仅当 `status='open'`（含新建、重新打开）且距 `lastNotifiedAt` 超过 `alertDedupHours` 时推送；`handled/accepted/false_positive` 条件仍成立时不推送。
- 新建：`status='open'`、`active=1`。

### 30.4 条件消失收敛
`evaluateAlerts()`：
1. 记录 `runAt = now`；
2. 跑完 `evaluateProject` / `evaluateMembers` / `escalateOpenAlerts` 后执行：
   ```sql
   UPDATE alerts
   SET status = CASE WHEN status='open' THEN 'resolved' ELSE status END,
       active = 0, resolvedAt = ?
   WHERE active = 1 AND lastAt < ?
   ```
3. 返回 `resolved` 计数；`listAlerts` 增加 `resolvedAt/active` 字段。
- 人工处理过的预警条件消失时保留其处理标签（`handled/accepted/false_positive`）并写 `resolvedAt`、`active=0`，从而既满足「记录消除时间」，又让误报率统计保持真实。
- `handleAlert()` 仅允许 `active=1 AND status='open'` 的记录处理，重复处理返回 409，避免覆盖已有结论。

### 30.5 前端与统计
- `src/pages/AlertCenter.tsx`：状态筛选增加「已消除（resolvedAt 非空）」，列表显示消除时间；已处理预警不再出现在「待处理」默认页签。
- `server/tuning.js` 误报率口径保持 `false_positive / (handled+accepted+false_positive)`，因不再重置状态，调优结果能反映真实处理；证据快照增加 resolved 计数。

### 30.6 B2 验证
1. 构造一条必然成立的预警（如任务逾期），跑一次 `evaluateAlerts`。
2. 人工标记「误报」并填说明；连续跑 3 次 `evaluateAlerts`：`status` 仍为 `false_positive`、`handledBy/handleNote` 不变、`lastNotifiedAt` 不更新、`resolvedAt` 为空。
3. 消除触发条件（改任务日期/关闭）后再跑一次：`active=0`、`resolvedAt` 有值，状态保留 `false_positive`。
4. 新建一条 open 预警后消除：状态变 `resolved`。
5. `GET /api/tuning/quarterly` 的误报率与 SQL 抽查一致（不再恒为 0）。

## 31. S1：blockedAt 只读不写

### 31.1 根因
`server/work-progress.js` `applyReportItem()` 进入阻塞时只写 `blocked=1/blocker`，未写 `blockedAt`；解除时只清 `blocked/blocker`，未清 `blockedAt`。`server/alerts.js` 长期阻塞规则与 `server/health.js` 关键任务阻塞强制规则都依赖 `blockedAt`，因此永不触发；解除后残留的旧时间还会导致误报。

### 31.2 规则
- 进入阻塞：`blockedAt = CASE WHEN blocked=0 OR blockedAt IS NULL THEN now ELSE blockedAt END` → **连续阻塞以首次进入时间为准，重复日报不重置**。
- 解除阻塞：`blocked=0, blocker='', blockedAt=NULL`。
- 再次进入阻塞（中间解除过）：重新取当前时间。
- 规则写入 `applyReportItem` 注释，并同步覆盖唯一写入点（当前仅此一处设置 `blocked=1`）。

### 31.3 验证
1. 隔离库选一个关键叶子任务，日报标记阻塞 → 查 `tasks.blocked=1`、`blockedAt` 非空。
2. 两个工作日后再次标记阻塞 → `blockedAt` 不变。
3. 提交 `in_progress` 日报 → `blocked=0`、`blockedAt=NULL`。
4. 再次标记阻塞 → `blockedAt` 为新时间。
5. 将 `blockedAt` 回拨 4 个工作日，调用 `POST /api/alerts/run` → 出现长期阻塞预警（`alerts.js` 的 `evaluateProject` 阻塞规则）。
6. 同一任务 `blockedAt` 超 `healthCriticalBlockDays`，调用 `GET /api/projects/:id/health` → 强制规则命中、最终等级至少黄，`forcedRules` 可解释。

## 32. S3：审阅 / 验收 / 变更 / 预警权限收口

### 32.1 路由与导航
- `src/App.tsx`：`RequirePermission` 扩展为 `permission: string | string[]`（任一命中即通过）；四个路由改为：
  - `/reviews`：`['daily:viewAll','project:task']`
  - `/acceptances`：`['project:task','daily:viewAll']`
  - `/changes`：`['project:change','project:change:decide','project:viewAll']`
  - `/alerts`：`['daily:write','team:view']`
- `src/components/Layout.tsx`：工作空间四组（scope/execution/change/assets）的 `items` 支持 `permissions` 数组，按 `can` 任一命中过滤；组内全部不可见时隐藏整组；工作台固定保留。团队/系统组沿用现有单权限过滤。
- 前端按钮：
  - `DailyReview.tsx`：通过/评论/要求修改仅在 `can('daily:viewAll') || can('project:task')` 时渲染。
  - `AcceptanceReview.tsx`：通过/退回仅在 `can('project:task') || can('daily:viewAll')` 时渲染。
  - `ChangeCenter.tsx`：发起按钮需 `project:change`；审批/应用按钮需 `project:change:decide`。
  - `AlertCenter.tsx`：项目预警处理需 `project:task` 或项目负责人；成员预警仅本人或 `team:view` 显示处理按钮。
- 后端权限仍是最终闸门，前端隐藏只是减少误触。

### 32.2 读接口按角色收紧
- `GET /api/reviews`：计算 `canViewAll = hasGlobalScope(req) || can(req.actor,'daily:viewAll')`；组内条目仅保留 `report.author === req.actorName`、`isProjectOwner(req, projectId)` 或 `canViewAll` 的项，并重算 `summary`。这样同项目普通成员不再看到他人日报正文与证据。
- `GET /api/daily-reports/:id`：允许作者、该日报任一关联项目的负责人、`daily:viewAll`、全局范围；其余 403（证据随详情一并受限）。
- `GET /api/acceptances`：仅保留 `applicant === req.actorName`、`isProjectOwner(req, row.projectId)`、`can(req.actor,'project:task')` 或 `daily:viewAll/全局` 的记录；验收材料随记录一起过滤。
- `GET /api/alerts`：成员级（`targetType='member'`）仅保留 `targetId === 当前 systemUsers.id`、`team:view` 或全局；项目级继续按 `assertProjectVisible` 过滤。

- `GET /api/alerts/summary`：改为基于与 `GET /api/alerts` 相同的可见集合统计，避免通过汇总数字泄露全员预警。
- 写接口（审阅决策、验收决策、预警处理）保持现有校验，不改。

### 32.3 S3 验证
1. 用普通开发成员（无 `daily:viewAll`、非项目负责人）登录：导航不出现审阅/验收/变更（按权限）；直接访问 URL 显示无权限页；`GET /api/reviews` 只返回本人条目；`GET /api/daily-reports/:id` 访问他人日报返回 403。
2. 项目负责人登录：可在审阅页看到本项目全部条目；验收页只看到本项目记录；变更中心可见。
3. 成员 A 登录：`GET /api/alerts` 不含成员 B 的缺报/过载预警；汇总数字只统计本人 + 可见项目。
4. 管理员/团队管理：四个页面与数据完整；写操作仍按既有校验成功。
5. 前端 `npm run build` 通过；四页按钮在无权限账号下不渲染。

## 33. 验证与验收

- 隔离副本：`.verify-audit\data`，由主库复制；四项修复均在副本上复现前后对比，主库不动。
- 每项完成即执行对应 29.6/30.6/31.3/32.3，并记录：
  - 根因与改动文件/函数；
  - 实测前后数值（AC、doneCount、预警状态/通知次数、blockedAt、接口返回条数）；
  - 历史修复统计（B1）；
  - 提交号。
- 四项完成后统一回归：阶段一至四关键页面（项目、项目详情、日报、审阅、验收、变更、预警、健康、日历、调优、复盘）、`npm run build`、隔离副本连续启动两次迁移幂等。
- 提交按 B1、B2、S1、S3 四个独立 commit，最后不额外合并。

## 34. 风险与回退

- B1 差异应用依赖 `applied*` 快照：存量已应用条目在迁移时回填；无法回填的异常条目按 `firstApply` 全量应用一次，并在修复统计中列出。
- B1 历史修复不删除 checkin，只调数值；如核对发现某任务被后续手工调整过，以 `workAuditLogs` 记录扣减明细，便于人工复核。
- B2 已处理预警不再通知是有意为之；若条件升级为更高等级也不重复推送，避免骚扰，等级仍会更新。
- S1 连续阻塞以首次时间为准；若业务改为「每次阻塞重置」，只需调整 CASE 条件，不影响数据结构。
- S3 仅用既有权限键组合，不新增权限、不改角色数据；若团队成员角色缺少 `project:task` 导致审阅入口不可见，由管理员在角色设置中补齐，属于预期行为。

## 35. 日报统一界面：快速日报下线 + 编辑器三层重构

### 35.1 目标
- 全站只保留一个日报入口：日报管理列表 + 统一编辑器；快速日报 `/daily-reports/quick` 下线。
- 编辑器按「一份日报，三层信息」重构呈现，不改变 `dailyReports/dailyReportItems/tempTasks` 数据模型与保存/提交接口。
- 保留快速日报「待办处理」能力，迁移到日报列表顶部。

### 35.2 快速日报下线
- 删除 `src/pages/QuickReport.tsx`。
- `src/App.tsx`：删除 QuickReport 引入与路由；`daily-reports/quick` 改为 `<Navigate to="/daily-reports" replace />`，旧链接不出现 404。
- `src/components/Layout.tsx`：移除「快速日报」导航项与 `Smartphone` 图标引入（移动端复用同一侧边栏，无第二份入口）。
- 后端：`GET /api/reports/quick` 改为 `GET /api/reports/todos?date=`，只返回 `{ date, todos }`（待验收 / 待审阅日报 / 待审批处理 / 我负责的逾期任务），复用原计数 SQL；删除任务、项目、草稿载荷。
- `src/lib/api.ts`：删除 `getQuickReport`，新增 `getReportTodos(date?)`。
- `src/lib/types.ts`：删除 `QuickReportTask/QuickReportProject/QuickReportData`；`QuickReportTodo` 收敛为 `ReportTodo`，新增 `ReportTodosData`。
- `src/pages/Reports.tsx`：新增折叠式「待办处理」卡片，位置在指标行之后、今日日报卡之前；数据源 `api.getReportTodos()`，四项待办带数量与链接；空待办不渲染。

### 35.3 编辑器信息结构（三层）
1. **页头（上下文）**：日期切换（前一天 / 今天 / 后一天）、负责人、当天关联项目（已选 chip + 「调整范围」展开全部可选项目）、当天概览（关联项目数、已记条目、合计工时、未填写任务数）。
2. **主体（按任务聚合）**：
   - 按项目分组，每个任务一张条目卡，全页仅一个 `.report-shell` 卡片容器，内部用分隔线分区，不再嵌套 `editor-card`，删除右侧 snapshot 卡片区。
   - 收起态只展示：任务名、项目、计划工时（`bacHours`）、已记工时（`acHours`）、剩余工时（`remainingHours`），以及「已记录/阻塞」状态标记。
   - 展开态字段：本次工时、剩余工时（remaining/fifty50 时必填）、检查项（checklist）、完成数量增量（count）、条目状态、阻塞原因 + 阻塞方（blocked 时）、证据链接（申请完成必填）、今日进展说明。
   - 同一任务只有一个条目与一个展开区，不出现重复入口。
3. **计划与佐证（主体之后）**：当日小结（当日进展 / 完成情况 / 阻塞与风险）、次日计划、计划外工作（临时任务申请 + 已审核结果）；证据只挂在任务条目内，不另设入口。
4. **底部操作条**：固定在视口底部（内容区留出等量内边距），左侧显示「已记录 N 项 · 合计 Xh · 未填写 M 项」及校验清单摘要，右侧「保存草稿 / 提交日报」。
5. **校验清单**：提交前检查缺工时、缺剩余、阻塞未写原因、申请完成无证据；沿用既有必填规则（当日进展、次日计划）并在清单中一行展示；错误只显示在字段下方一行，不使用整块彩色告警。

### 35.4 响应式规则
- 760px 以下：单列；条目卡默认收起；展开后核心字段（本次工时、剩余、状态）直接可见，其余字段通过「更多字段」展开。
- 宽屏：条目卡默认收起，展开后字段两列排布，`minmax(0, …)` 约束防止横向撑破；不出现横向滚动。
- 一套组件、一份状态：折叠/展开、范围调整、校验清单均由同一组件内的 state 控制，不做桌面/移动两套 JSX。

### 35.5 样式清理
- `src/pages/stage3.css`：删除「快速日报」整段（`.page-quick`、`.quick-*`）及 760px 下对应规则。
- `src/pages/stage4.css`：删除 `.quick-todos*` / `.quick-todo*` 规则，迁移为 `reports.css` 中的 `.report-todos*`。
- `src/pages/reports.css`：新增 `.report-shell`、`.report-task-*`、`.report-actionbar`、`.report-todos` 等规则；删除检索确认仅旧编辑器使用、重构后无引用的规则（`.editor-card*`、`.checkin-inline-*`、`.snapshot-*` 中确认无其他页面引用的部分），共用规则保留。
- 删除前对每个选择器做全仓检索，确认无引用再删。

### 35.6 验证
1. `npm run build` 通过，TypeScript 无新增错误。
2. 390px：从选项目到填写工时/剩余/状态、展开更多字段、保存草稿、提交日报全流程可用；`document.documentElement.scrollWidth === clientWidth`，无横向溢出；条目卡默认收起。
3. 1280px：字段齐全（工时、剩余、检查项/数量、阻塞方与原因、证据、计划外工作、次日计划）；展开表单不撑破容器。
4. 回归：日报列表、编辑器（新建/编辑）、日报详情正常；`/daily-reports/quick` 自动跳转 `/daily-reports`；侧边栏与移动端无「快速日报」入口。
5. 待办卡片：四项数量与 `/api/reports/todos`、SQL 抽查一致；点击链接落到对应页面。
6. 仅提交本次相关文件，输出提交号。
