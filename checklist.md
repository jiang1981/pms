# 阶段一验收清单

- [x] 增量迁移可重复执行：旧库（35 表 / 161 任务 / 67 点检）首次启动建表到 48 表，任务与点检数量不变，连续启动两次 `ac/remaining/self/confirmed` 汇总完全一致（AC 1696.96、剩余 4175.04、双进度合计 4515，与迁移前 progress 合计一致）。
- [x] 迁移不丢原有日报：旧 `dailyReports` / `dailyReportItems` 保留，详情页可正常打开（自报 0% → 25% · 4h）。
- [x] 叶子任务具备负责人、计划日期、BAC、计量方式、检查项、依赖、交付物、DoD 字段，父任务只汇总。
- [x] 进度由系统计算：checklist 权重、count 完成比、remaining 反推、zero100/fifty50 生效；自报与确认分离，确认进度受 `confirmProgressCap` 限制。
- [x] BAC 加权汇总：项目自报 90%、确认 86%、BAC 40h、AC 32h、剩余 8h（与任务明细逐项可复算）。
- [x] 基线提交后锁定：项目记录 baselineLockedAt/baselineBacHours；锁定后修改计划日期或 BAC 返回 409 并提示走变更流程。
- [x] 结构化日报：工时上限 12h、剩余必填、上调必须有原因、检查项归属校验、申请完成必须有证据；服务端计算进度前后。
- [x] 验收流：申请完成 → self=100/confirmed=90 → 通过后 confirmed=100 且任务完成；退回后保持 in_progress 并记录原因，可再次申请。
- [x] 每日快照：任务快照 170 条、项目快照 1 条，重复运行 UPSERT 不重复；每小时调度启动即执行一次。
- [x] 人工进度入口下线：旧点检接口返回 409 `MANUAL_PROGRESS_DISABLED`；任务 PATCH 携带 progress 被忽略。
- [x] 阈值/权重/时限集中在 `appConfig`（18 项），PUT 需管理员权限（system:audit），普通成员 403。
- [x] 页面：项目详情「执行与基线」+ 任务分解（计量方式、自报/确认、BAC/AC/剩余、日报入口）；日报编辑结构化控件；日报详情展示自报变化/工时/状态/证据；工作台与列表无报错。
- [x] `npm run build` 通过；服务端启动无异常。
- [x] 产品对外显示名统一为「Insight」：标签标题、侧边栏品牌、日报打印头/页脚，无残留「航序」。

# 阶段四验收清单

- [x] 增量迁移可重复执行：隔离副本连续启动两次无报错；`tuningReviews` 与新配置键齐全；`tasks=167 / reports=2 / items=4 / projects=25` 与复制前一致。
- [x] 估算校准：基线任务加权比值、先验收缩与钳制生效；整体与个人系数 1.00（80h/80h），类型 remaining 4 样本、checklist 2 样本并标注样本不足。
- [x] 智能辅助草稿只读站内数据：作者陈晨生成 40 条建议，工时取自已有条目，无编造；不一致规则返回当日 3 条条目、4 处 warning 并可下钻日报。
- [x] 复盘报告：PM-2026-025 的 BAC 40 / AC 20 / EAC 40 / SPI 0.643 / CPI 1.2 与接口/SQL 一致；任务偏差 Top3、工时 20h、验收 1、健康 1 天；Markdown 以 `text/markdown; charset=utf-8` 返回。
- [x] 规则调优：2026Q4 窗口 2026-10-03~2026-12-31，预警 34 条、健康 13 天、翻转 0；建议 healthWeightSchedule/Cost 两条；应用后权重 25/25/20/15/15=100，`tuningReviews` 1 行、审计 2 条。
- [x] IM 通道：feishu 报文成功投递本地接收端（`ok=true,status=200`），清空配置后 `ready=false` 并显示待接入；站内通知不受失败阻塞。
- [x] 移动端待办：`/api/reports/quick` 的 `todos` 为 0/0/4/10，与 SQL 交叉核对一致；390px 宽度无横向溢出。
- [x] 页面回归：`/assistant`、`/team/calibration`、`/team/tuning`、`/projects/26/retrospective` 正常；阶段一至三九页（项目、项目详情、日报、审阅、验收、预警、健康、日历、通知）无错误块。
- [x] `npm run build` 通过；临时验证脚本与 `.verify-stage4` 已清理。
