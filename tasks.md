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
