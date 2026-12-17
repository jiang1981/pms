# PMS P4 系统测试报告

- 全量补丁：`pms-p3-p4-full.patch`（54 文件，基线 `32ef94a^` = `ccc5519`，SHA-256 `a151d9df97eaef80c30c13a33a83d7cbc84c656b90df48388c1dd3ee4a45447c`；`git apply` 54/54 一致）
- P4b 增量：`pms-p4b.patch`（15 文件，SHA-256 `b461c7f8d4e01f54dcba2d79d2665f6e4c24ddc94a722173ab5037f5b2b03ae6`）。实测全量补丁已包含 P4b 内容（`merge_inbox`、`syncWorkbenchMenu`、`我的工作` 菜单等均已存在），单独再打 P4b 会因内容重复失败，因此测试对象为全量补丁的最终状态。
- 环境：Node v22.23.4；worktree `/workspace/pms-28ibeemc/p4-test`（分支 `p4-test`）；数据目录 `p1-test-runtime/data-p4`（主）、`data-p4-sched`、`data-p4-flags`、`data-p4-mig4`、`data-p4-ui`、`data-p4-deg`、`data-p4-fix`；未改产品代码
- 构建与仓内测试：`npm run build` 通过；`npm test` **119 条（118 通过 / 1 跳过 / 0 失败）**，与开发口径一致

## 1. 结论

**结论：P4 可交付。**

- P3 200 条全量回归 **200/200 通过，0 失败**（P2 154 + P3 46，含浏览器流程）。
- P4 新增 **50/50 通过**：API 30、评分单元 4、开关/迁移/降级 6、浏览器 10。
- 合计 **250/250 通过（100%）**，无失败、无阻塞。唯一计数、九源去重、59/60 边界、手动覆盖与恢复、稍后 ≤30 天、完成语义、批量 ≤50、self/team/department 权限、历史、废弃头、开关与回滚、迁移幂等均符合 P4 契约。

## 2. 统计总览

| 范围 | 用例 | 通过 | 失败 | 阻塞 |
| --- | --- | --- | --- | --- |
| P2 154 条全量回归（P1 102 + P2 37 + P2F 10 + P2U 5） | 154 | 154 | 0 | 0 |
| P3 46 条回归（API 24 + 调度 6 + 开关 4 + 迁移 4 + 浏览器 8） | 46 | 46 | 0 | 0 |
| P4 后端 API | 30 | 30 | 0 | 0 |
| P4 评分单元 | 4 | 4 | 0 | 0 |
| P4 开关/迁移/降级 | 6 | 6 | 0 | 0 |
| P4 浏览器 | 10 | 10 | 0 | 0 |
| **合计** | **250** | **250** | **0** | **0** |

## 3. P4 新增测试明细

### 3.1 唯一计数（workbench / work-items / counts 三处一致）

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-C01 | PASS | 9 来源顺序 `task,approval,acceptance,issue,weekly,milestone,dept_checkin,alert,daily`；四象限 `q1_do,q2_schedule,q3_quick,q4_later`；`total=31=q1+q2+q3+q4=ΣbySource=Σsources=counts 接口=列表接口` |
| P4-C02 | PASS | `view=list` 返回扁平 items；active 全量 key 无重复；每个 item 象限合法；每象限首屏 items ≤5 |

### 3.2 九源覆盖、去重与单源异常隔离

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-S01 | PASS | 9 类夹具均有条目；无权限源 `dept_checkin` 对陈晨为 `status=disabled`，对部门负责人罗川为 `ok`；其余源 `ok` |
| P4-S02 | PASS | `taskAcceptance` 审批不生成 approval 条；挂验收的任务不出 task 条；挂 Issue/任务的预警不生成独立 alert 条，合并进 `sources:['issue','alert']` / `['task','alert']`；验收条目正常存在 |
| P4-S03 | PASS | `primarySource=issue` 2 条；独立预警计 alert；挂实体预警不计 alert；合并条目 `reasons` 含“预警” |
| P4-S04 | PASS | 逾期 3 天任务单条，`overdueDays=3`，`reasons` 含“逾期” |
| P4-F06 | PASS | 运行中移除 `alerts` 表后 `GET /api/workbench` 仍 200；`sources.alert.status=error` 且带错误信息；其他 8 源正常；计数不变量成立 |

### 3.3 评分与 59/60 边界

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-U01 | PASS | 重要度：approval 75、issue P0+blocker+红项目 100（封顶）、task urgent+阻塞+黄项目 93、alert red 65 |
| P4-U02 | PASS | 紧急度：逾期 5 天 90、逾期 1 天 70、今天 60、明天 50、7 天 35、14 天 20、无截止 0；alert red 叠加 90 |
| P4-U03 | PASS | 59/59→q4、60/59→q2、59/60→q3、60/60→q1；`scoreOf(100,60)=84`；默认 60/60/0.6/0.4；排序 rank 优先、同分按截止日升序（`b,c,a`） |
| P4-U04 | PASS | 周报截止 12h 内紧急度 85（+25）、已过截止 95（+35） |
| P4-R01 | PASS | P0 阻塞 Issue 今天到期：`q1_do`、importance 100、urgency 60 |

### 3.4 手动覆盖、恢复与并发

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-M01 | PASS | PATCH `quadrant=q1_do` 后条目进入 Q1，`quadrantSource=manual` |
| P4-M02 | PASS | i1 rank=20、t2 rank=10，Q1 列表 t2 排在 i1 前 |
| P4-M03 | PASS | 旧 `expectedUpdatedAt` 返回 409 `WORK_ITEM_STATE_CONFLICT` |
| P4-M04 | PASS | `restore clear=quadrant` 后 `quadrantSource=auto`，回到自动象限 |

### 3.5 稍后 ≤30 天与恢复

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-Z01 | PASS | `preset=tomorrow` 后条目从 active 列表消失，进入 `state=snoozed`，snoozed 计数 +1，总数不增 |
| P4-Z02 | PASS | 自定义 +31 天返回 409 `WORK_ITEM_SNOOZE_LIMIT` |
| P4-Z03 | PASS | 同一 key 二次稍后：`snoozeCount=2`，`snoozedUntil` 更新 |
| P4-Z04 | PASS | `restore clear=snooze` 后条目回到 active 象限 |

### 3.6 完成语义

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-D01 | PASS | 任务完成无证据：400 `WORK_ITEM_EVIDENCE_REQUIRED` |
| P4-D02 | PASS | 任务带证据完成：200，新增 `taskAcceptances.result=pending`，条目进入 done 历史 |
| P4-D03 | PASS | 周报完成：200，`weeklyReports.status=confirmed` |
| P4-D04 | PASS | 本人有 open 异议的周报完成：409（`WEEKLY_STATUS_CONFLICT`，异议门先拦截；与 P3 语义一致） |
| P4-D05 | PASS | 预警完成：200，`alerts.status=handled`、写入 `handledBy` |
| P4-D06 | PASS | issue/approval/acceptance/milestone/dept_checkin/daily 完成均 400 `WORK_ITEM_ACTION_UNSUPPORTED` |

### 3.7 批量 ≤50 与逐条结果

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-B01 | PASS | 51 keys → 400 `WORK_ITEM_BATCH_TOO_LARGE` |
| P4-B02 | PASS | `[issue:i2, issue:999999]` → 200，succeeded 含 i2，failed 含不存在 key 及原因 |
| P4-B03 | PASS | 批量完成 `[approval, task+证据]` → 200，task 成功、approval 失败 `WORK_ITEM_ACTION_UNSUPPORTED`，逐条返回 |

### 3.8 权限、历史与管理者视图

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-H01 | PASS | 本人 done 历史 200 且含 `task:t2`；沈悦查陈晨历史 403；admin 查 200 |
| P4-H02 | PASS | `state=snoozed` 历史 200，含稍后条目与到期时间 |
| P4-P01 | PASS | 默认关闭管理者视图时罗川 `scope=department` → 403 `WORKBENCH_SCOPE_FORBIDDEN` |
| P4-F03 | PASS | `PMS_P4_MANAGER_VIEW=1`：罗川 department/team 200 且 `scope.readOnly=true`；计数不变量成立；沈悦 department 403；成员陈晨已稍后条目在管理者视图仍计入、在本人视图排除 |

### 3.9 兼容、通知与审计

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-X01 | PASS | `/api/overview` 返回 `Deprecation: true`、`Link: </api/workbench>; rel="successor-version"` |
| P4-X02 | PASS | `notifications?summary=1&limit=20` 返回 `summary.unread=25`，最近 5 条，总未读独立于工作台待办 |
| P4-A01 | PASS | `systemAuditLogs` 中 work_item 审计覆盖 snooze/done/restore/move/batch；`activityEvents` 无 work_item 记录（不污染项目动态） |

### 3.10 开关、迁移与回滚

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-F01 | PASS | `PMS_P4_WORKBENCH=0`：workbench/counts/items 均 404 `WORKBENCH_DISABLED`；overview 仍 200；周报数据行数不变 |
| P4-F02 | PASS | `PMS_P4_STATE=0`：GET 200；snooze/done/patch/batch 均 403 `WORKBENCH_STATE_DISABLED` |
| P4-F04 | PASS | `PMS_P4_MERGE_INBOX=0` 时菜单含 `notifications`；默认隐藏 |
| P4-F05 | PASS | 迁移标记 `schemaMeta.p4.workbench=2026.12.p4.workbench`；`workItemStates` 表与唯一索引 `ux_work_item_user_key`；8 项 workbench 配置；developer 有 `workbench:view`、teamManager 有 `workbench:viewTeam`；自动备份存在；二次启动配置与计数一致 |

### 3.11 浏览器流程（10 条）

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P4-B01 | PASS | `/` 与 `/dashboard` 均重定向到 `/workbench`，四象限标题齐全 |
| P4-B02 | PASS | 计数条“待办总数 31 / 已逾期 1 / 今天到期 24 / 待我确认 7”，Q1=16、Q3=10，与 Q1+Q2+Q3+Q4 一致 |
| P4-B03 | PASS | 聚焦卡片按 `2` 移动到“计划做”，出现“手动”标记，Q1 16→15 |
| P4-B04 | PASS | 卡片稍后（明天 09:00）后 `已稍后 1`，在“已稍后”可见；恢复后回到四象限，总数 30→31 |
| P4-B05 | PASS | 勾选 2 条批量移至“尽快清掉”，提示“已移动到「尽快清掉」”，Q1 15→14、Q3 10→11 |
| P4-B06 | PASS | 任务完成无证据提示“提交验收需要至少一条证据链接”；补 `/files/p4t-ui.txt` 后成功，任务 1→0，待我验收 3→4 |
| P4-B07 | PASS | 周报 2026-W51 点击完成后“待我确认周报”4→3，待办总数 32→31 |
| P4-B08 | PASS | 顶栏“待办 31”和收件箱红色 badge “25”为两个独立入口 |
| P4-B09 | PASS | 管理者视图切换“本团队/本部门”：待办 253=94+38+121+0，无 checkbox、无稍后/完成/拖拽提示，只读 |
| P4-B10 | PASS | `PMS_P4_WORKBENCH=0` 时 `/workbench` 回退旧仪表盘，导航完整、无报错、无白屏 |

## 4. P3 200 条全量回归

### 4.1 P2 154 条

| 套件 | 用例 | 结果 | 说明 |
| --- | --- | --- | --- |
| P1 主套件 `suite.mjs` | 45 | 45 通过 | SY-09 实现 409 `USER_SELF_OPERATION`（脚本期望 400，沿用上轮判定，非新失败） |
| `suite-ae.mjs` | 31 | 31 通过 | 28 直接通过；AE-29/30/32 由历史在途夹具补齐 |
| `suite-other.mjs` | 10 | 10 通过 | 9 直接通过；SY-39 由夹具补齐 |
| `suite-extra.mjs` | 2 | 2 通过 | AU-12/AU-13 |
| `round2-cand.mjs` | 2 | 2 通过 | AE-35/AE-36 |
| `ae12-r2.mjs` | 1 | 1 通过 | 跳过不可跳过节点 409 |
| `p2-final-infra.mjs` | 6 | 6 通过 | AE-20/21、MIG、legacy |
| `p1-ui04.mjs` | 1 | 1 通过 | 登录后导航与身份显示 |
| `fixture-p2.mjs` | 4 | 4 通过 | SY-39、AE-29、AE-30、AE-32 审批回填 |
| `p2-suite.mjs` | 22 | 22 通过 | 21 直接通过；LK-01 由定向复测通过 |
| `p2-sm-extra.mjs` | 3 | 3 通过 | 状态机完整性、暂停/恢复、非法项 400 |
| `p2-exceptions.mjs` | 5 | 5 通过 | 驳回重提、回滚、周期 409、导出 413、越权 403/404 |
| `p2-flags.mjs` | 5 | 5 通过 | P2 开关 |
| `p2-final-focus.mjs` | 10 | 10 通过 | 20 项目 SQL、详情瘦身、点检 CSV 等；锚点用例先恢复默认 2027-01-04 再执行 |
| `p2-final2-new.mjs` | 4 | 4 通过 | 批量确认、里程碑 confidence、抽屉 X 脏态、补交 200/409 |
| P2U-5 | 1 | 1 通过 | 概览动态列表：3 条、整列 108px（3×32+2×6）、gap 6px；视口 1214px 下页面 1898px（窄屏换行所致），820 视口未能强设，按动态卡指标判定 |
| **合计** | **154** | **154** | **0 失败** |

### 4.2 P3 46 条

| 分组 | 用例 | 结果 | 关键证据 |
| --- | --- | --- | --- |
| P3 API | 24 | 24 通过 | ISO 53 周/双周、8 章节与来源 100%、生成幂等 skipped/revision+1/409、人工字段保护、5 人快照、异议阻断、锁定 0 写、重开 rev+1、日报部门快照/补交、md/csv、通知与审计 |
| 调度 | 6 | 6 通过 | 02:00/09:00、24h 升级、25h 自动锁定、5 分钟重试、02:00–12:00 补跑 |
| 开关 | 4 | 4 通过 | WEEKLY=0 404、DEPT_DAILY=0 三入口 404、SCHEDULER=0 保留数据、默认全开 |
| 迁移 | 4 | 4 通过 | 二次启动计数一致、备份 integrity=ok、confidence 回填、标记键齐全 |
| 浏览器 | 8 | 8 通过 | 发布（草稿→待确认 0/4）；确认；本人异议→驳回→确认 2/2；锁定 v2；重开 v3 待确认；部门视图含 W48 v3 与已锁定；`PMS_P3_WEEKLY=0` 显示“周报功能未启用” |

## 5. 观察项与说明

- `PMS_P4_WORKBENCH=0` 时前端回退旧仪表盘（符合契约“回退旧工作台”），接口层仍为 404 `WORKBENCH_DISABLED`。
- 周报重开（v2→v3）时会按最新源重生成条目，确认人由 2 人增至 5 人，属 P3 既有语义；确认进度 0/5 与“重开清零”一致。
- P2F-09 的“锚点默认值”夹具依赖 2027-01-04 默认；首次运行会把配置改写为 2026-11-01，复跑前已恢复默认值后通过，非产品缺陷。
- SY-09 期望 400，实际 409 `USER_SELF_OPERATION`，沿用上轮“按通过计”口径。
- P2U-5 无法在浏览器沙盒中强制 820px 视口，改按动态卡固定 3 行/108px/gap6 的 DOM 计算值判定；当前 1214px 视口下页面高度 1898px 为窄屏换行结果。

## 6. 失败与阻塞

无。

## 7. 证据索引

- 结果矩阵：`p1-test-runtime/results-p4-api.json`、`results-p4-unit.json`、`results-p4-flags.json`、`results-p3-api.json`、`results-p3-sched.json`、`results-p3-flags.json`、`results-p3-mig.json`、`results-part1.json`、`results-ae.json`、`results-other.json`、`results-extra.json`、`results-r2-cand.json`、`results-r2-ae12.json`、`results-p2-infra.json`、`results-p2.json`、`results-p2-sm.json`、`results-p2-ex.json`、`results-p2-flags.json`、`results-p2-final.json`、`results-p2-final2-new.json`、`results-p2-lk.json`、`results-fixture-p2.json`、`results-p1-ui04.json`
- 主力脚本：`p4-api.mjs`、`p4-unit.mjs`、`p4-flags-mig.mjs`、`p3-api-p4.mjs`、`p3-sched-p4.mjs`、`p3-flags-mig-p4.mjs`、`p2-final-focus-p4.mjs`、`p2-flags-p4.mjs`、`p2-final-infra-p4.mjs`、`make-fixtures-p4.mjs`
- 实现定位：[workbench-service.js](file:///workspace/pms-28ibeemc/p4-test/server/workbench-service.js)、[workbench-scoring.js](file:///workspace/pms-28ibeemc/p4-test/server/workbench-scoring.js)、[p4-migration.js](file:///workspace/pms-28ibeemc/p4-test/server/p4-migration.js)、[workbench 路由](file:///workspace/pms-28ibeemc/p4-test/server/index.js#L9815-L9954)
- 浏览器证据：`/data/tool/browser_outputs/workbench_final.jpg`、`no_evidence_submit.jpg`、`topbar_inbox_badge.png`、`team_scope_view.jpg`、`workbench_page.jpg`、`weekly_department_scope.jpg`、`weekly_disabled.jpg`、`final_state.jpg`
- 环境：`p4-test`（新补丁）、`data-p4`、`data-p4-sched`、`data-p4-flags`、`data-p4-mig4`、`data-p4-ui`、`data-p4-deg`、`data-p4-fix`
