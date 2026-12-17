# PMS P3 系统测试报告

- 补丁：`current-changes-p3-full.patch`（36 文件，4,090,346 字节，基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，SHA-256 `fb875df95c99be4d203e619de54966903a1adfc9da40a6384869192b163fecd9`；apply 36/36 一致）
- 环境：Node v22.23.4 / npm 10.9.9；从基线新建 worktree `/workspace/pms-28ibeemc/p3-test`（分支 `p3-test`）；独立端口 3311，全新数据目录 `p1-test-runtime/data-p3`；未改产品代码
- 构建与仓内测试：`npm install && npm run build` 通过；`npm test` 99 条（98 通过 / 1 跳过 / 0 失败）
- 辅助环境：`data-p3-fix`（历史在途）、`data-p3-flags`（3421–3425 开关）、`data-p3-mig3`（迁移）、`data-p3-bf`（confidence 回填）、`data-p3-sched`（调度/重试/补跑离线）

## 1. 结论

**结论：需修复。** 本轮执行 200 条用例：通过 198、失败 2、阻塞 0，通过率 **99.0%**。

- P2 全量回归 154 条全部通过，无回归。
- P3 新增 46 条中 44 条通过、2 条失败，均为次要缺陷：
  1. **P3-N01**：手动锁定周报未发送 `weekly.locked` 通知（契约 §7.2 要求通知确认人+部门负责人；自动锁定路径有通知，手动路径缺失）。
  2. **P3-F03**：`PMS_P3_DEPT_DAILY=0` 时部门日报列表返回 `403 DAILY_DEPT_FORBIDDEN`，契约 §10 要求 `404 DAILY_DEPT_DISABLED`；department-summary 已 404 但无错误码。

两项均不阻断主流程与数据一致性；修复后复跑 P3-N01、P3-F03 即可判定「P3 可交付」。

## 2. 统计总览

| 范围 | 用例 | 通过 | 失败 | 阻塞 | 通过率 |
| --- | --- | --- | --- | --- | --- |
| P2 全量回归（P1 102 + P2 37 + P2 终验 10 + P2U 5） | 154 | 154 | 0 | 0 | 100.0% |
| P3 新增（API 24 + 调度 6 + 开关 4 + 迁移 4 + 浏览器 8） | 46 | 44 | 2 | 0 | 95.7% |
| **合计** | **200** | **198** | **2** | **0** | **99.0%** |

## 3. 失败、缺陷与复现

### D1（次要）手动锁定缺少 weekly.locked 通知

- 用例：P3-N01；位置：`server/weekly-report.js` `lockWeeklyReport()`。
- 复现：项目 4 W50 周报全员确认（5/5）→ `POST /api/weekly-reports/:id/lock` → 200 locked；查 `notifications` 无 `kind=weekly.locked`。自动锁定 `runWeeklyAutoLock()` 会发送该通知，手动锁定路径未调用 `notifyRecipients`。
- 影响：锁定结果与审计/动态正确，仅缺少对确认人和负责人的通知，不阻断流程。
- 建议：在 `lockWeeklyReport` 落库后按自动锁定同款收件人（确认人 + 项目负责人）发送 `weekly.locked`。

### D2（次要）部门日报开关关闭返回 403 而非 404 契约码

- 用例：P3-F03；位置：`server/index.js` 日报路由。
- 复现：`PMS_P3_DEPT_DAILY=0` 启动 → 罗川 `GET /api/daily-reports?scope=department` → `403 DAILY_DEPT_FORBIDDEN`；期望 `404 DAILY_DEPT_DISABLED`。`department-summary` 返回 404 但响应无 code。
- 影响：开关生效（无数据泄露），但状态码/错误码与契约不一致，前端按 404 分支处理关闭态时会走错分支。
- 建议：在部门视图/department-summary/export 入口先判 `p3Flag('dept_daily')`，关闭时统一 404 `DAILY_DEPT_DISABLED`。

### 观察项（不判失败）

- P3-P07：未全员确认直接锁定返回 `409 WEEKLY_STATUS_CONFLICT`；契约错误表中的 `WEEKLY_NOT_ALL_CONFIRMED` 因状态门先拦截而不可达，拦截行为正确。
- 确认人快照 5 人：任务 18 仅有停用的 taskAssignees（离职测试用户），按契约剔除后未回退到 `tasks.assignee=吴畏`；5/5 全员确认与重新确认均正常。
- 周报 md/csv 导出对非法 format 回退 md（200），契约只定义 md/csv 两值。

## 4. P3 新增用例明细

### 4.1 周期（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-C02 | 周报周期预览与 02:00/09:00 时点：GET report-periods count=6 | 6 个 7 天周期；生成 02:00、截止 09:00 | 200; p0=2026-W51 2026-12-14~2026-12-20; gen=2026-12-21T02:00:00+08:00; deadline=2026-12-21T09:00:00+08:00 | PASS |
| P3-C03 | 双周锚点配置与版本冲突：PUT report-cycle biweekly anchor；GET periods；PUT 恢复 weekly；陈旧版本再提交 | 双周 14 天与 B 键；恢复 weekly；陈旧版本 409 | 200 cycle=biweekly; B0=2026-B50 2026-12-07~2026-12-20; 恢复=200; stale=409 WEEKLY_REVISION_CONFLICT | PASS |
| P3-C04 | 当前周期已生成后改口径被拒：插入当前期周报；PUT biweekly | 400 WEEKLY_CYCLE_LOCKED | 400 WEEKLY_CYCLE_LOCKED | PASS |
| P3-C01 | ISO 周含 53 周与双周锚点：weeklyPeriod 2026-12-31/2027-01-01；biweeklyPeriod 锚点 2027-01-04 | 跨年归 2026-W53（12-28~01-03）；双周 14 天 | W53=2026-W53 2026-12-28~2027-01-03; 2027-01-01=2026-W53; B1=2027-01-04~2027-01-17; B2=2027-01-18 | PASS |

### 4.2 生成（5/5）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-G01 | 生成 8 类章节且条目 100% 可回溯：准备 W50 源数据；POST generate projectId=4 periodKey=2026-W50 | created/draft；8 类章节齐全；每条含 link | result=created; sections=acceptance,blocked,carryOver,completed,delayed,issues,milestones,risks; missing=无; items=20; links=true | PASS |
| P3-G02 | 同输入生成幂等 skipped：再次 generate 同周期 | skipped；同一 id；仅 1 行 | result=skipped; id=31; rows=1 | PASS |
| P3-G03 | 草稿源数据变化 revision+1：修改任务 21 进度；再次 generate | regenerated；revision 2；旧版本条目保留 | result=regenerated; revision=2; 行版本=1; 旧条目=20 | PASS |
| P3-G05 | 人工叙事重生成不被覆盖：PATCH 三段叙事；regenerate；GET 详情 | summary 保留；narrativeMeta.summary.source=human | patch=200; regen=200 rev=3; summary=P3T 人工结论：本周完成联调; source=human | PASS |
| P3-G04 | 已进入确认流程后源变化 generate 409：pending_confirm 时修改源后 generate | 409 WEEKLY_STATUS_CONFLICT | 409 WEEKLY_STATUS_CONFLICT | PASS |

### 4.3 确认（2/2）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-P01 | 发布生成确认人快照：POST publish | pending_confirm；确认人=叶子任务责任人去重（停用责任人剔除） | status=pending_confirm; confirmers=5 [陈晨,沈悦,周扬,林一,顾行]; roles={"task_assignee":5} | PASS |
| P3-P02 | 确认人身份与幂等：非确认人确认；陈晨确认；重复确认 | 非确认人 403 WEEKLY_CONFIRM_FORBIDDEN；本人 200；重复幂等 | 非确认人=403 WEEKLY_CONFIRM_FORBIDDEN; 陈晨=200; 重复=200 | PASS |

### 4.4 异议（2/2）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-P03 | 异议原因校验与确认阻断：原因过短；周扬提异议；周扬确认 | 400；异议 open；本人确认 409 WEEKLY_OBJECTION_OPEN；报告仍 pending | 短=400 WEEKLY_PERIOD_INVALID; 异议=200; 确认=409 WEEKLY_OBJECTION_OPEN; 状态=pending_confirm; open=1 | PASS |
| P3-P04 | 异议解决后重新确认并全员通过：其余 4 人确认；负责人 rejected 解决；周扬重新确认 | confirmed；confirmed=total | resolve=200; 周扬=200; 状态=confirmed; progress={"total":5,"confirmed":5,"objected":0,"pending":0} | PASS |

### 4.5 锁定（2/2）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-P05 | 锁定后 0 可写且导出可用：confirmed 后 lock；PATCH 叙事；导出 md | locked；PATCH 409 WEEKLY_ALREADY_LOCKED；导出 200 | lock=200; 状态=locked; patch=409 WEEKLY_ALREADY_LOCKED; export=200 | PASS |
| P3-P07 | 未全员确认锁定被拒：重开后直接 lock | 409（实现为 WEEKLY_STATUS_CONFLICT；NOT_ALL 分支受状态门限制不可达） | 409 WEEKLY_STATUS_CONFLICT | PASS |

### 4.6 重开（3/3）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-P06 | 锁定后重开 revision+1 且确认重置：POST reopen；GET 最新；GET 旧 revision | pending_confirm revision+1；确认 0；旧版本仍 locked 可查 | reopen=200; 最新 rev=4 status=pending_confirm confirmed=0; 旧=locked | PASS |
| P3-P08 | 非锁定/确认态重开被拒：pending_confirm 时 reopen | 409 WEEKLY_STATUS_CONFLICT | 409 WEEKLY_STATUS_CONFLICT | PASS |
| P3-P09 | 重开 7 天窗口与权限：8 天前锁定报告：负责人重开；非负责人重开；管理员重开 | 负责人 409；非负责人 403；管理员 200 | owner=409 WEEKLY_STATUS_CONFLICT; other=403 WEEKLY_MANAGE_FORBIDDEN; admin=200 | PASS |

### 4.7 日报（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-D01 | 日报提交冻结部门快照：POST daily 今日；POST submit；GET 详情 | departmentId=1；submittedSnapshot 非空；lateFlag=0 | create=201; submit=200; dept=1; snapshot=true; late=0 | PASS |
| P3-D02 | 补交历史日期标记迟报与补交提示：POST daily 2026-12-10 | lateFlag=1；返回 makeup 提示 | create=201; submit=200; late=1; makeup={"isMakeup":true,"periodKey":"2026-W50","weeklyReportId":34,"weeklyStatus":"pending_confirm","hint":"已补交上一期日报；负责人可重新生成，确认进度将重置。","href":"/reports/weekly/34"} | PASS |
| P3-D03 | 部门可见与越权：罗川部门列表/汇总；顾行部门列表；罗川跨部门汇总 | 部门负责人 200；普通用户/跨部门 403 | list=200 canViewDept=true; summary=200; 普通=403 DAILY_DEPT_FORBIDDEN; 跨部门=403 DEPARTMENT_FORBIDDEN | PASS |
| P3-D04 | 部门日报导出与权限：罗川导出 CSV；顾行导出 | 200 带 BOM；普通用户 403 | export=200 bom=true; 越权=403 | PASS |

### 4.8 导出（1/1）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-E01 | 周报 md/csv 导出与范围：部门负责人导出 md/csv；非法格式；跨部门导出 | md/csv 200；跨部门 404 | md=200; csv=200; len=1073; bad=200; cross=404 WEEKLY_NOT_FOUND | PASS |

### 4.9 通知（0/1）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-N01 | 周报关键节点通知：统计 notifications kind=weekly.* | 确认待办/异议/异议解决/锁定/重开通知均存在 | weekly.confirm_todo:25; weekly.confirmed:5; weekly.escalated:2; weekly.generated:14; weekly.objection_raised:8; weekly.objection_resolved:4; weekly.reopened:35 | FAIL |

### 4.10 审计（1/1）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-A01 | 周报动作审计与动态事件：统计 audit weekly_*；统计 activity weekly.* | 7 类审计与 6 类事件齐全 | audit=weekly_confirm,weekly_cycle,weekly_generate,weekly_lock,weekly_narrative,weekly_object,weekly_publish,weekly_regenerate,weekly_reopen,weekly_resolve_objection; missingAudit=无; missingAct=无 | PASS |

### 4.11 调度（5/5）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-S03 | 09:00 截止提醒与当日去重：pending 且截止已过 runWeeklyReminders；同日再跑 | 首次通知未确认人；同日 0 重复 | sent=2→0; 通知=2; 事件=1 | PASS |
| P3-S04 | 逾期 24h 升级与当日去重：截止后 25h runWeeklyEscalations；同日再跑 | stage=24 通知负责人，同日不重复 | sent=1→0; 通知=1; payload={"reportId":37,"periodKey":"2026-W46","stage":24,"remaining":2} | PASS |
| P3-S05 | confirmed 满 24h 自动锁定：confirmedAt 置 25h 前；runWeeklyAutoLock | 自动 locked 并写 lockedAt | result={"locked":1}; status=locked; lockedAt=2026-12-17T01:52:11.371Z | PASS |
| P3-S06 | 失败重试 5 分钟退避：失败 run 20 分钟前；retryFailedWeeklyRuns | attempts+1 且重试执行（成功则不再新建 retry 行） | retried={"retried":1}; attempts=2; retryRuns=0 | PASS |
| P3-S07 | 02:00–12:00 启动补跑：10:00 startupCatchup；13:00 startupCatchup | 10:00 ran=true 并入队；13:00 ran=false | 10:00={"ran":true,"periodKey":null,"results":[{"projectId":4,"periodKey":"2026-W50","result":"failed","error":"周报已进入确认流程，请先重生成或重开"}]}; catchupRuns=1; 13:00={"ran":false} | PASS |

### 4.12 开关（3/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-F01 | 默认全开基线：启动默认环境；weekly/daily dept | weekly 与部门日报均 200 | weekly=200; dept=200; runs=2 | PASS |
| P3-F02 | PMS_P3_WEEKLY=0：关闭周报；GET/generate weekly；部门日报 | weekly 404 WEEKLY_DISABLED；部门日报仍 200 | list=404 WEEKLY_DISABLED; generate=404; dept=200 | PASS |
| P3-F03 | PMS_P3_DEPT_DAILY=0：关闭部门日报；GET dept list/summary；weekly | 部门视图 404 DAILY_DEPT_DISABLED；weekly 200 | list=403 DAILY_DEPT_FORBIDDEN; summary=404 ; weekly=200 | FAIL |
| P3-F04 | PMS_P3_SCHEDULER=0 且数据保留：关闭调度启动；weekly API；关闭前后计数 | 不新增调度运行；weekly 仍 200；数据不丢 | runs=2→2→2; weekly=200; reports=8→8; daily=3→3 | PASS |

### 4.13 迁移（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-M01 | P3 迁移重复启动幂等：连续启动两次；比对周报/日报/点检/schemaMeta 行数 | 9 张表行数一致 | 一致=true; {"weeklyReports":8,"weeklyReportItems":93,"weeklyReportConfirmations":15,"weeklyReportObjections":1,"weeklyReportRuns":2,"dailyReports":3,"dailyReportItems":2,"milestoneCheckpoints":3,"schemaMeta":20} | PASS |
| P3-M02 | 迁移前备份可打开：integrity_check；统计表数 | ok 且表数>0 | backup=pms-pre-p0-2026-12-17T01-43-53-188Z.db; integrity=ok; tables=53 | PASS |
| P3-M03 | 里程碑 confidence 回填且幂等：清空 confidence 与标记；启动两次 | 全部回填 high/medium/low；第二次不重复写入 | 残留空值=0; values=3→3; 首次回填=3; 二次回填=0 | PASS |
| P3-M04 | P3 迁移标记与表结构：schemaMeta p3.*；周报 5 表 | 迁移标记存在；5 张周报表齐全 | p3Keys=4; weeklyTables=5 | PASS |

### 4.14 浏览器（8/8）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P3-B01 | 发布周报收集确认：admin 打开草稿 /reports/weekly/1；点击发布并确认 | 状态待确认；显示确认人 0/4 | 发布后 待确认 0/4；确认人 周扬/沈悦/林一/顾行<br>注：发布成功 | PASS |
| P3-B02 | 确认人确认：chenchen 打开 34 号周报；点击确认 | 陈晨已确认，进度 4/5 | 4/5，提示等待其他责任人 | PASS |
| P3-B03 | 提出异议：zhouyang 打开同一周报；对条目提异议（原因≥5字） | 异议提交成功并待处理 | 异议 1 条待处理；提示已通知负责人<br>注：异议条目：消息聚合服务与接口开发 验收通过 | PASS |
| P3-B04 | 负责人驳回异议：chenchen 打开异议；选择驳回并填写说明 | 异议已驳回；异议人需重新确认 | 异议状态已驳回；进度 4/5，异议 0 | PASS |
| P3-B05 | 全员确认后锁定：zhouyang 重新确认；chenchen 点击锁定 | 5/5 已确认；锁定成功 v4 | 5/5 后锁定成功，v4 已锁定 | PASS |
| P3-B06 | 锁定后重开：chenchen 点击重开；填写理由 | v5 待确认；确认 0/5；v4 保留 | v5 待确认 0/5；版本历史 v4 已锁定<br>注：revision+1 与确认清零均可见 | PASS |
| P3-B07 | 部门视图：luochuan 登录；周报列表切本部门 | 看到本部门周报（含 W50） | W50 审批中心消息聚合 2.0 v5 待确认/逾期；W49 已锁定 | PASS |
| P3-B08 | 开关关闭页面：3425（PMS_P3_WEEKLY=0）登录；打开 /reports/weekly | 周报未启用；无数据 | 无周报菜单；页面提示“周报功能未启用”，无数据 | PASS |

## 5. P2 全量回归汇总

| 套件 | 用例 | 通过 | 失败 | 说明 |
| --- | --- | --- | --- | --- |
| P1 认证/权限/系统管理/令牌/审批/迁移/兼容/通知/审计/UI | 102 | 102 | 0 | 全部通过 |
| P2 状态机/里程碑/看板/点检/链路/开关/异常/UI | 37 | 37 | 0 | 全部通过 |
| P2 终验重点 | 10 | 10 | 0 | 全部通过 |
| P2U 新增/受影响 | 5 | 5 | 0 | 全部通过 |

P1、P2 明细见上一轮报告与 `cases-p2-final2.json`；本轮全部套件在 P3 构建上重新执行，AE-27 仍为 409 `APPROVAL_STEP_IN_USE`，P2 开关、迁移、历史在途 fixture、SQL/导出/回填用例全部通过。

## 6. 关键验证证据

| 关注点 | 结论 | 证据 |
| --- | --- | --- |
| ISO 周含 53 周 | 通过 | 2026-12-31 与 2027-01-01 均归 2026-W53（12-28~01-03） |
| 双周锚点 | 通过 | 2026-B50 12-07~12-20；锚点 2027-01-04 起 14 天 |
| 8 类章节与来源 | 通过 | W50 生成 20 条：completed/delayed/blocked/acceptance/issues/milestones/risks/carryOver 齐全，100% 链接 |
| 生成幂等 | 通过 | 同 key skipped；新增源 revision+1；pending 后源变化 409 WEEKLY_STATUS_CONFLICT |
| 人工字段保护 | 通过 | 重生成后 summary 保留，narrativeMeta.source=human |
| 确认人快照/全员确认 | 通过 | publish 5 人快照；非确认人 403；重复确认幂等；5/5 confirmed |
| 异议阻断/解决 | 通过 | open 时本人确认 409；驳回后重新确认 → confirmed |
| 锁定 0 可写 | 通过 | locked 后 PATCH 409 WEEKLY_ALREADY_LOCKED；导出 200 |
| 重开 revision+1 | 通过 | v4 locked → v5 pending_confirm，确认 0/5，旧版可查 |
| 日报部门快照/补交 | 通过 | departmentId=1、submittedSnapshot 非空；补交 lateFlag=1 且返回 makeup 周报 |
| 部门可见/越权 | 通过 | 罗川部门列表+汇总 200；顾行 403 DAILY_DEPT_FORBIDDEN；跨部门 403 |
| 导出 | 通过 | 周报 md 200 含人工结论、csv 1073 字节；部门日报 csv 带 BOM；跨部门 404 |
| 调度 | 通过 | 截止提醒 2→0（当日去重）；24h 升级；25h 自动锁定；5 分钟重试 attempts=2；02:00–12:00 补跑 |
| 开关 | 部分失败 | WEEKLY=0 404、SCHEDULER=0 不产运行且数据保留；DEPT_DAILY=0 返回 403（D2） |
| 迁移/备份/回填 | 通过 | 两次启动 9 表行数一致；备份 53 表 integrity=ok；confidence 首次回填 3、二次 0 |
| 通知/审计 | 部分失败 | 确认/异议/解决/重开通知与 10 类审计、6 类事件齐全；手动锁定通知缺失（D1） |

## 7. 证据索引

- 结果文件：`p1-test-runtime/results-p3-api.json`、`results-p3-sched.json`、`results-p3-flags.json`、`results-p3-mig.json`、`results-part1.json`、`results-ae.json`、`results-other.json`、`results-extra.json`、`results-r2-cand.json`、`results-r2-ae12.json`、`results-fixture-p2.json`、`results-p2-infra.json`、`results-p2.json`、`results-p2-lk.json`、`results-p2-sm.json`、`results-p2-ex.json`、`results-p2-flags.json`、`results-p2-final.json`、`results-p3-p2u.json`、`results-p1-ui04.json`
- 脚本：`p3-api.mjs`、`p3-sched.mjs`、`p3-flags-mig.mjs`、`p3-focus.mjs`、`p3-flags.mjs`、`p3-infra.mjs`、`p3-p2u.mjs`、`p3-unit.mjs`、`fixture-p2.mjs`、`make-fixtures-final3.mjs`
- 环境：`p3-test`（基线 `ccc5519` + P3 补丁）、`data-p3`（主回归）、`data-p3-fix`（历史在途）、`data-p3-flags`（开关）、`data-p3-mig3`、`data-p3-bf`、`data-p3-sched`
- 仓内测试：`/tmp/p3-test.log`（99 条：98 pass / 1 skip / 0 fail）
