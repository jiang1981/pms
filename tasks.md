# 阶段一实现任务清单

> 对应 [spec.md](file:///e:/projects/pms/spec.md)。按顺序执行，每项完成后自测再进入下一项。

## T1 迁移与配置种子（server/db.js）
- [x] 顶部 `CREATE TABLE IF NOT EXISTS` 增加 11 张新表（taskAssignees、taskChecklistItems、taskDependencies、dailyReportEvidence、dailyReportNonProject、dailyReportPlanItems、taskAcceptances、taskSnapshots、projectSnapshots、workAuditLogs、appConfig）。
- [x] `ensureColumn` 增加 tasks 14 列、projects 4 列、dailyReports 5 列、dailyReportItems 13 列。
- [x] 新增 `migrateWorkProgress()`：备份 → BAC/AC/剩余/双进度回填 → taskAssignees 均分 → 旧完成项 acceptanceStatus=approved → 种子 appConfig。
- [x] 迁移在现有迁移块末尾调用一次；`appConfig` 用 `INSERT OR IGNORE`。
- 验证：删除迁移标记后连续启动两次，无报错；`SELECT COUNT(*)` 任务/日报数量与迁移前一致；抽查一条旧任务 `ac/(ac+R) == progress`。

## T2 核心计算模块（server/work-progress.js）
- [x] `DEFAULT_CONFIG`、`getConfig/configMap/updateConfig`。
- [x] `leafProgress(task)` 五种计量方式；`confirmedOf(task)` 接入 `confirmProgressCap`。
- [x] `recomputeTask(taskId)` 写 self/confirmed/progress/status/acceptanceStatus。
- [x] `rollupProject(tasks)` 按 BAC 加权，BAC=0 回退 estimateDays；返回 bac/ac/remaining/self/confirmed。
- [x] `applyReportItem(item, operator)`：工时累计到 taskAssignees→tasks；剩余覆盖并校验上调原因；检查项勾选；数量增量；写审计。
- [x] `createAcceptance` / `decideAcceptance`。
- [x] `snapshotDay(date)` UPSERT 两表；`startSnapshotScheduler()`。
- [x] `syncBacFromEstimate(task, oldEstimateDays)`。
- 验证：用 node 脚本对 T1 任务构造 4h/剩 12h，断言 self=25；勾选 1/2 权重 50 → 50；空 remaining 时 100。

## T3 日报后端结构化（server/index.js、server/daily-report.js）
- [x] `normalizeDailyItems` 改为结构化字段校验（叶子任务、工时上限、remaining 必填、上调必须有原因、count 不超总量、checklist id 属于任务）。
- [x] 创建/更新日报：写 items 新字段、证据表、非项目工作、次日计划；禁止客户端 progressBefore/After。
- [x] 提交事务：逐条 `applyReportItem` → `recomputeTask` → 申请完成建验收 → 阻塞写任务与审计 → `recomputeProject` → 标记 applied、totalHours、status=submitted。
- [x] `dailyReportView/listDailyReports/dailyReportDetail` 返回新字段与证据、验收结果。
- 验证：草稿保存→重启→提交；条目进度前后由服务端计算；错误用例（非叶子、缺原因、超 12h）返回 400。

## T4 任务、基线、验收、配置、快照路由（server/index.js）
- [x] 任务创建/更新写新字段 + 检查项/依赖；父节点仅汇总；去掉 progress 入参。
- [x] `POST /api/projects/:id/baseline`；锁定后拒绝改 BAC/日期/estimateDays。
- [x] `POST /api/tasks/:id/apply-complete`、`GET /api/acceptances`、`POST /api/acceptances/:id/decision`。
- [x] `GET/PUT /api/config`、`GET /api/projects/:id/metrics`、`POST /api/snapshots/run`。
- [x] 手动点检接口改 409；项目视图补充双进度/基线/验收摘要/任务新字段。
- [x] `server/project-change.js` 改 estimateDays 后同步 BAC 与汇总。
- 验证：curl 走通基线→申请完成→通过/退回；权限不足返回 403。

## T5 前端类型与 API（src/lib/types.ts、api.ts、constants.ts）
- [x] 补 Task/DailyReportItem/Acceptance/ProjectMetrics/AppConfig 类型。
- [x] 补 baseline/acceptance/config/snapshot/metrics/applyComplete 方法；日报入参改结构化。
- [x] 常量：计量方式、条目状态、验收状态、交付物类型。
- 验证：`npm run build` 类型通过（此步可能因后续页面未改用旧字段而报错，随 T6/T7 收口）。

## T6 任务与项目页（src/components/TaskFormModal.tsx、src/pages/ProjectDetail.tsx）
- [x] 任务弹窗：计量方式、BAC、DoD、检查项、交付物、依赖、关键路径；移除进度输入。
- [x] 项目详情概览：BAC/AC/剩余/自报/确认、基线状态与提交按钮。
- [x] 任务表：计量方式、自报/确认、BAC/AC/R、验收状态；父任务只读汇总。
- [x] 验收待办区：通过/退回（退回必填原因）。
- [x] 「点检」改「写日报」并预选任务；燃尽图优先快照、回退旧点检。
- 验证：浏览器完成 T1 基线；任务编辑无进度项；验收按钮生效。

## T7 日报页面（src/pages/ReportEditor.tsx、ReportDetail.tsx、Reports.tsx、reports.css）
- [x] 条目卡按计量方式渲染控件：工时、剩余、检查项、数量、证据、条目状态、阻塞方/原因、剩余上调原因。
- [x] 移除百分比滑块与 progressAfter；提交前前端校验与后端一致。
- [x] 详情/列表展示 totalHours、条目状态、证据、验收结果。
- 验证：填报→保存草稿→提交→详情显示数值；旧日报只读打开无异常。

## T8 回归与实测
- [x] 按 spec 第 8 节 11 步实测，记录数值。
- [x] `npm run build`；服务端启动无异常。
- [x] 生成差异说明与提交（提交信息：`feat: 阶段一 WBS 执行与结构化日报`）。
- 验证：提交号、实测截图/数值写入阶段汇报。

---

# 阶段三实现任务清单

> 对应 [spec.md](file:///e:/projects/pms/spec.md) 第 11–19 节。增量执行，每个节点自测后再进入下一项。

## S1 迁移与配置（server/db.js）
- [x] 新增 `projectHealthHistories`、`projectHealthNotes`、`workCalendarDays`、`memberLeaves` 四表与索引。
- [x] `WORK_PROGRESS_CONFIG` 补健康度权重/档位/阈值、负荷四档、每日可用工时键。
- [x] 新增 `migrateStage3Health()`：备份、marker `.work-health-v1`、`seedWorkProgressConfig()`，在主迁移链末尾调用。
- 验证：连续启动两次无报错；`appConfig` 键齐全；阶段一/二表行数不变。

## S2 五维健康度（server/health.js）
- [x] `computeProjectHealth` / `recordHealth`：五维四档评分、权重分摊、强制规则、防抖、趋势、解释与下钻。
- [x] 生命周期态（completed/aborted/paused/wrapup）保留旧语义；绿/黄/红映射既有 `key/tone`。
- [x] `/api/health/overview`、`/api/projects/:id/health`、`POST /api/health/run`、`PUT /api/projects/:id/health-note`。
- [x] `snapshotDay` 记录健康历史；`viewProject` 支持 `options.health`，项目/团队/驾驶舱统一新色。
- 验证：真实项目五维可复算；PV<10% 权重合计 100%；防抖与三条强制规则可复现。

## S3 工作日历（server/calendar.js）
- [x] 日历覆盖 + 成员请假 + 可用工时/周容量；缓存失效。
- [x] `earned-value.js` 工作日函数接入日历，默认行为不变。
- [x] 日历 CRUD 路由与权限（team:view / system:audit）、审计。
- 验证：新增节假日/调休后预计完工与预警工作日随之变化；请假后可用工时为 0。

## S4 管理视图（server/management-view.js）
- [x] `GET /api/management/overview`：健康矩阵（红置顶、按分排序）、说明缺失、变更与风险、数据质量。
- [x] `GET /api/management/resources`：人员×周计划/可用/比值四档、任务构成、请假扣减。
- [x] `GET /api/management/effort-mix`：项目/非项目/计划外三类占比与成员明细。
- 验证：负荷单元格任务合计=计划工时；三类占比合计 100%。

## S5 证据识别与快速日报
- [x] `server/evidence.js` 分类器；日报与验收证据附加 `classification`。
- [x] `GET /api/reports/quick`；`src/pages/QuickReport.tsx` 仅工时/剩余/状态，复用现有保存提交。
- 验证：commit/doc/design/issue 链接分类正确；移动端提交后任务与日报数据一致。

## S6 前端页面与入口
- [x] `HealthScoreCard`：分数、维度、扣分项、强制规则、配置、趋势、下钻、偏差说明。
- [x] `TeamHealth`（/team/health）：矩阵、热力图（单元格展开）、工时投向、变更风险、数据质量。
- [x] `WorkCalendar`（/team/calendar）：月历、节假日/调休、请假、可用工时。
- [x] `ProjectCockpit` 接入健康卡；`App.tsx`/`Layout.tsx` 路由与导航；`types.ts`/`api.ts`/`stage3.css`。
- 验证：`npm run build`；1280 与 390 宽度可用；阶段一/二页面回归无报错。

## S7 实测、清理与提交
- [x] `.verify-stage3\data` 隔离库：迁移幂等、五维拆解、防抖、强制规则、PV<10%、负荷、工时投向、颜色前后对照。
- [x] 清理临时脚本与验证目录；`npm run build`；浏览器回归阶段一/二关键页。
- [x] 提交并输出：节点汇报、健康度得分与拆解、规则实测、负荷数值、颜色对照、提交号。

---

# 阶段四实现任务清单

> 对应 [spec.md](file:///e:/projects/pms/spec.md) 第 20–27 节。增量执行，每节点自测后再进入下一项。

## S8 迁移与配置（server/db.js）
- [x] 新增 `tuningReviews` 建表与索引。
- [x] `WORK_PROGRESS_CONFIG` 补校准、辅助、调优、IM 共 14 个键。
- [x] 新增 `migrateStage4Tuning()`：首次备份、marker `.work-tuning-v1`、配置种子，并在主迁移链末尾调用。
- 验证：隔离副本连续启动两次无报错；新表/新键齐全；阶段一至三表行数不变。

## S9 估算校准（server/calibration.js + 页面）
- [x] `calibrationModel`：完成/预测两类样本、按基线工时加权、先验收缩、钳制、个人/类型/整体三组系数。
- [x] `suggestBac`：基准工时 × 系数，样本不足返回 `null` 与原因。
- [x] `GET /api/calibration`（数据范围过滤）。
- [x] `src/pages/Calibration.tsx`（`/team/calibration`）：三张系数表 + 估算计算器。
- 验证：手工复核 1 人加权比值与系数；页面在 1280/390 可用。

## S10 智能辅助（server/assistant.js + 页面）
- [x] `reportDraft`：当日任务、已有条目、近 7 天站内证据、交付物链接生成建议。
- [x] `inconsistencies`：6 条规则，返回严重度、明细与日报下钻。
- [x] `GET /api/assistant/report-draft`、`GET /api/assistant/inconsistencies`。
- [x] `src/pages/Assistant.tsx`（`/assistant`）：草稿复制 + 不一致清单。
- 验证：草稿无编造工时；隔离库构造「说明完成但状态进行中」可被识别。

## S11 复盘报告（server/retrospective.js + 页面）
- [x] `buildRetrospective`：概览、偏差、任务 Top10、变更、工时投向、验收与 Issue、健康、Markdown。
- [x] `GET /api/projects/:id/retrospective`，支持 `format=markdown`。
- [x] `src/pages/ProjectRetrospective.tsx`（`/projects/:id/retrospective`），驾驶舱与项目详情加入口。
- 验证：已结项项目数值与接口/SQL 抽查一致；Markdown 可复制。

## S12 规则调优（server/tuning.js + 页面）
- [x] `quarterlyReview`：预警误报率、健康扣分占比、防抖翻转、证据计数与建议。
- [x] `applySuggestions`：只接受本次建议键，写配置、`tuningReviews` 与审计。
- [x] `GET /api/tuning/quarterly`、`POST /api/tuning/apply`。
- [x] `src/pages/RuleTuning.tsx`（`/team/tuning`）：周期、证据、建议表、应用。
- 验证：证据计数与 SQL 一致；应用 1 条后配置/记录/审计齐全；无权限只读。

## S13 阶段三缺口补齐
- [x] IM 通道：动态 `ready`、三种报文格式、超时、最近投递状态；`GET /api/notifications/channels`。
- [x] 通知中心展示 IM 通道卡片与配置提示。
- [x] `/api/reports/quick` 增加 `todos`；`QuickReport.tsx` 增加「待办处理」卡片。
- 验证：本地 HTTP 接收端收到报文；清空配置回执「待接入」；待办数与实际一致。

## S14 实测、清理与提交
- [x] `.verify-stage4\data` 隔离库：迁移幂等、校准、草稿、不一致、复盘、调优、IM、移动端待办。
- [x] 清理临时脚本与隔离目录；`npm run build`；浏览器回归阶段一至三关键页。
- [x] 提交并输出：节点汇报、实测数据、页面/接口清单、章节覆盖、边界项、提交号。

---

# 审计修复批次任务清单

> 对应 [spec.md](file:///e:/projects/pms/spec.md) 第 28–34 节。顺序固定 B1→B2→S1→S3，每项独立提交与汇报；实测只在 `.verify-audit\data`。

## B1 日报退回重提幂等
- [x] `server/db.js`：新增 `migrateReportReapply()`（备份 + marker `.work-report-reapply-v1`），加 `dailyReports.reapplyPending` 与 `dailyReportItems.applied*` 七列；导出 `dataDir`；回填存量 `applied=1` 快照；迁移链接入。
- [x] `server/execution.js`：`refreshReportReview()` 退回时置 `reapplyPending=1`，不改任务数值；`baselineChangeFromItem()` 按 `sourceItemId + status IN ('pending','approved')` 去重。
- [x] `server/work-progress.js`：`applyReportItem()` 工时改有符号差值（下限 0），数量差值下限 0，审计保留。
- [x] `server/index.js`：submit 改为仅 `draft` 可提交；按 `applied*` 快照计算差值，仅在首次/变更时写回与插 checkin；申请完成按 `acceptanceId` 复用；写回快照并清 `reapplyPending`。
- [x] 新增 `server/repair.js`：按 `checkins` 提交批次识别重复计账，扣减 AC/doneCount、合并重复 pending 验收、写审计；启动时执行一次并输出统计。
- [x] 验证 29.6：原样重提不翻倍、修改后只应用差值、reviewed 再提交早退、历史修复条数可核对。
- [x] 提交 B1 并汇报根因/改法/前后数值/提交号。

## B2 预警处理状态保持
- [x] `server/db.js`：新增 `migrateAlertLifecycle()`（marker `.alert-lifecycle-v1`），加 `alerts.resolvedAt`、`alerts.active`。
- [x] `server/alerts.js`：`upsertAlert()` 只更新事实字段，不覆盖人工状态；已处理不重复通知；条件消失时 `active=0 + resolvedAt`（open 转 resolved）；`handleAlert()` 只允许 open+active。
- [x] `server/alerts.js`：`evaluateAlerts()` 末尾收敛未触达的 `active=1` 预警并返回 `resolved` 计数；`listAlerts` 返回新字段；`alertSummary` 保持口径。
- [x] `server/tuning.js`：证据增加 resolved 计数，误报率口径不变。
- [x] `src/pages/AlertCenter.tsx`：增加「已消除」筛选与消除时间展示。
- [x] 验证 30.6：误报状态连续 3 次巡检不被重置且不重复通知；条件消失后有 `resolvedAt`；误报率不再恒为 0。
- [x] 提交 B2 并汇报。

## S1 blockedAt 写入与清空
- [x] `server/work-progress.js`：进入阻塞写 `blockedAt`（连续阻塞保留首次时间），解除时清空；注释写明规则。
- [x] 验证 31.3：首次/重复/解除/再阻塞四种情况；回拨 4 个工作日后长期阻塞预警触发；`GET /api/projects/:id/health` 强制规则至少判黄。
- [x] 提交 S1 并汇报。

## S3 四页权限收口
- [x] `src/App.tsx`：`RequirePermission` 支持数组（任一命中），四个路由套上权限。
- [x] `src/components/Layout.tsx`：工作空间分组条目支持 `permissions` 过滤，空组隐藏。
- [x] `DailyReview.tsx` / `AcceptanceReview.tsx` / `ChangeCenter.tsx` / `AlertCenter.tsx`：按权限隐藏操作按钮。
- [x] `server/index.js`：`GET /api/reviews` 按作者/项目负责人/`daily:viewAll` 过滤条目；`GET /api/daily-reports/:id` 放开项目负责人并保持其余 403；`GET /api/acceptances` 按申请人/项目负责人/管理权限过滤；`GET /api/alerts` 与 `/summary` 按本人成员预警 + 可见项目统计。
- [x] 验证 32.3：普通成员、项目负责人、管理员三种账号的导航/URL/接口/按钮行为；`npm run build`。
- [x] 提交 S3 并汇报。

## R 回归汇总
- [x] `.verify-audit\data` 连续启动两次，迁移幂等、阶段一至四数据行数不变。
- [x] 阶段一至四关键页面回归；四项实测数据汇总成一次回归报告（含提交号）。

---

# 日报统一界面批次任务清单

> 对应 [spec.md](file:///e:/projects/pms/spec.md) 第 35 节。顺序：下线 → 待办迁移 → 编辑器重构 → 清理 → 实测提交。

## UI1 快速日报下线
- [x] 删除 `src/pages/QuickReport.tsx`。
- [x] `src/App.tsx` 移除 QuickReport 引入与路由，`daily-reports/quick` 重定向到 `/daily-reports`。
- [x] `src/components/Layout.tsx` 移除「快速日报」导航项与 `Smartphone` 引入。
- [x] 全仓检索 `quick` / `快速日报`，确认无残留入口。

## UI2 待办能力迁移
- [x] `server/index.js`：`/api/reports/quick` 改为 `/api/reports/todos`，仅返回 `{ date, todos }`，保留四项计数 SQL。
- [x] `src/lib/types.ts`：删除 `QuickReport*` 类型，新增 `ReportTodo`、`ReportTodosData`。
- [x] `src/lib/api.ts`：删除 `getQuickReport`，新增 `getReportTodos`。
- [x] `src/pages/Reports.tsx`：指标行后新增折叠「待办处理」卡片，四项数量 + 链接，空态不渲染。

## UI3 编辑器三层重构
- [x] `src/pages/ReportEditor.tsx`：页头改为日期切换 + 负责人 + 关联项目 + 当日概览。
- [x] 主体改为按项目分组的任务条目卡；收起态仅任务名/项目/计划/已记/剩余；展开态含全部填写字段。
- [x] 删除右侧 snapshot 卡片区，计划与佐证（当日小结、次日计划、计划外工作）移到主体之后。
- [x] 底部固定操作条：草稿/提交、已记录/合计工时/未填写数、校验清单；错误改为字段下一行。
- [x] 760px 以下单列、条目默认收起、核心字段直出 + 「更多字段」展开；宽屏两列不横向溢出。
- [x] 「清空」关联项目后不再被默认范围自动回填（`defaultScopeApplied` 只生效一次）。

## UI4 样式与类型清理
- [x] `stage3.css` 删除快速日报整段；`stage4.css` 删除 `.quick-todos*`。
- [x] `reports.css` 新增 `.report-shell` / `.report-task-*` / `.report-actionbar` / `.report-todos`；删除仅旧编辑器使用的规则。
- [x] 全仓检索确认删除项无引用；`npm run build` 通过。

## UI5 实测与提交
- [x] 390px：完整填写并提交、无横向溢出、条目卡默认收起、更多字段可展开。
- [x] 1280px：字段齐全、展开表单不撑破。
- [x] 日报列表/编辑/详情回归；`/daily-reports/quick` 重定向；待办数量与接口一致。
- [x] 仅提交相关文件，输出提交号与实测结果。
