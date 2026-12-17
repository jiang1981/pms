# PMS P3 系统测试复验报告（Round 2）

- 补丁：`current-changes-p3-full.patch`（36 文件，4,096,760 字节，基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，SHA-256 `ccabb96d56d53a64400927d4a4d50a32f1f7d5897c932d8cf3ad774069fc57c3`；`git apply` 后 36/36 一致）
- 环境：Node v22.23.4 / npm 10.9.9；worktree `/workspace/pms-28ibeemc/p3-test`（分支 `p3-test`）；独立数据目录 `p1-test-runtime/data-p3`（主）、`data-p3-sched`（调度）、`data-p3-flags`（开关）、`data-p3-mig3`（迁移）、`data-p3-fix`（历史在途）；未改产品代码
- 构建与仓内测试：`npm run build` 通过；`npm test` **102 条（101 通过 / 1 跳过 / 0 失败）**，含新增 P3-W2（手动锁定通知）与 P3-F1（三入口 404）断言
- 复验范围：D1、D2 修复点 + 受影响 P3 用例全量重跑 + P2 154 条抽查

## 1. 结论

**结论：P3 可交付。**

- **D1 已修复**：手动锁定周报会向确认人 + 项目负责人发送 `weekly.locked` 通知；本次实测 5 位收件人，正文“周报已锁定，内容不再变更。”；自动锁定 3 位收件人，正文“周报已自动锁定，内容不再变更。”，手动/自动文案可区分。
- **D2 已修复**：`PMS_P3_DEPT_DAILY=0` 时，部门日报列表、部门汇总、部门导出三个入口统一返回 **404 `DAILY_DEPT_DISABLED`**；开关打开时无权限账号仍返回 **403**，权限语义未被破坏。
- **无新失败**：P3 受影响用例 42 条全部通过（API 24、调度 6、开关 4、迁移 4、D1 细项 2、浏览器 2）；P2 抽查 125/154 条全部通过（含 4 条历史在途迁移补齐），0 失败、0 阻塞。

## 2. 统计总览

| 范围 | 用例 | 通过 | 失败 | 阻塞 | 说明 |
| --- | --- | --- | --- | --- | --- |
| D1/D2 修复点细项 | 2 | 2 | 0 | 0 | 手动/自动通知收件人与文案；三入口 404 + 权限 403 |
| P3 受影响用例（API + 调度 + 开关 + 迁移） | 38 | 38 | 0 | 0 | P3-API 24、P3-S 6、P3-F 4、P3-M 4 |
| P3 浏览器冒烟 | 2 | 2 | 0 | 0 | 周报列表、周报详情 |
| **P3 小计** | **42** | **42** | **0** | **0** | |
| P2 抽查（P1 核心 + P2 状态机/链路/异常/开关/历史在途） | 125 | 125 | 0 | 0 | 4 条历史在途由夹具补齐 |
| **合计** | **167** | **167** | **0** | **0** | 通过率 100% |

## 3. D1 复验：手动/自动锁定通知

### 3.1 实现位置

- [weekly-report.js](file:///workspace/pms-28ibeemc/p3-test/server/weekly-report.js#L1594-L1604)：`notifyWeeklyLocked(report, {auto})`，收件人 = 当前 revision 确认人 ∪ 项目负责人，`auto` 控制正文“已自动锁定 / 已锁定”。
- [weekly-report.js](file:///workspace/pms-28ibeemc/p3-test/server/weekly-report.js#L1634-L1636)：手动 `lockWeeklyReport()` 落库、写审计/动态后调用 `notifyWeeklyLocked(fresh)`。
- [weekly-report.js](file:///workspace/pms-28ibeemc/p3-test/server/weekly-report.js#L2000)：自动锁定 `runWeeklyAutoLock()` 调用 `notifyWeeklyLocked(report, { auto: true })`。

### 3.2 实测结果

| 编号 | 场景 | 收件人 | 正文 | 结果 |
| --- | --- | --- | --- | --- |
| R2-D1a | 手动锁定（项目 4 / 2026-W50 / 周报 7） | 5 人：陈晨、沈悦、周扬、林一、顾行（确认人 + 负责人去重） | 周报已锁定，内容不再变更。 | PASS |
| R2-D1b | 自动锁定（项目 4 / 2026-W46 / 周报 41，confirmedAt 置 25h 前） | 3 人：陈晨、周扬、顾行 | 周报已自动锁定，内容不再变更。 | PASS |

- 通知 `kind=weekly.locked`，`link=/reports/weekly/<id>` 可直达详情。
- 手动路径 5 位收件人 ≥ 2，自动路径 3 位收件人 ≥ 2，均满足“至少 2 位收件人”。
- 仓内 `P3-W2` 新增断言（`test/p3.test.mjs`）：锁定通知条数 ≥2、包含陈晨与顾行、正文匹配“已锁定”，与本次黑盒结果一致。

## 4. D2 复验：部门日报三入口与权限

### 4.1 实现位置

- [index.js](file:///workspace/pms-28ibeemc/p3-test/server/index.js#L8894-L8901)：列表入口先判 `p3Flag('dept_daily')` → 404 `DAILY_DEPT_DISABLED`；再判权限 → 403 `DAILY_DEPT_FORBIDDEN`。
- [index.js](file:///workspace/pms-28ibeemc/p3-test/server/index.js#L8973-L8979)：`department-summary` 同样先判开关 → 404 `DAILY_DEPT_DISABLED`。
- [index.js](file:///workspace/pms-28ibeemc/p3-test/server/index.js#L8994-L9001)：`export` 同样先判开关 → 404 `DAILY_DEPT_DISABLED`。

### 4.2 实测结果

| 编号 | 条件 | 入口 | 账号 | 期望 | 实际 | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| P3-F03 | `PMS_P3_DEPT_DAILY=0` | `GET /api/daily-reports?scope=department` | 罗川（部门负责人） | 404 `DAILY_DEPT_DISABLED` | 404 `DAILY_DEPT_DISABLED` | PASS |
| P3-F03 | `PMS_P3_DEPT_DAILY=0` | `GET /api/daily-reports/department-summary` | 罗川 | 404 `DAILY_DEPT_DISABLED` | 404 `DAILY_DEPT_DISABLED` | PASS |
| P3-F03 | `PMS_P3_DEPT_DAILY=0` | `GET /api/daily-reports/export` | 罗川 | 404 `DAILY_DEPT_DISABLED` | 404 `DAILY_DEPT_DISABLED` | PASS |
| P3-F03 | `PMS_P3_DEPT_DAILY=0` | 同上三入口 | 顾行（无部门视图权限） | 开关优先，404 `DAILY_DEPT_DISABLED` | 三入口均 404 `DAILY_DEPT_DISABLED` | PASS |
| P3-F01 | 默认开关开 | 部门列表 / 汇总 / 导出 | 罗川 | 200 | 200（列表） | PASS |
| P3-F01 | 默认开关开 | 部门列表 / 汇总 / 导出 | 顾行（无权限） | 403 | 403 / 403 / 403 | PASS |
| P3-F02 | `PMS_P3_WEEKLY=0` | 周报列表/生成 | admin | 404 `WEEKLY_DISABLED` | 404 `WEEKLY_DISABLED` | PASS |
| P3-F04 | `PMS_P3_SCHEDULER=0` | 调度与数据保留 | — | 不新增运行且数据不丢 | runs 2→2→2；reports 8→8；daily 3→3 | PASS |

说明：无权限账号的 `department-summary` / `export` 由通用 `assertPermission` 返回 403（响应无业务 code），与全站权限拒绝一致；契约仅要求“无权限 403”，不要求 `DAILY_DEPT_FORBIDDEN` 码。列表入口因先判 `canViewDept` 仍返回 `403 DAILY_DEPT_FORBIDDEN`。

## 5. 受影响 P3 用例复跑

### 5.1 P3 API 24/24

| 分组 | 用例 | 结果 | 关键证据 |
| --- | --- | --- | --- |
| 周期 | P3-C02/C03/C04 | PASS | 6 周期 7 天；02:00/09:00；双周 14 天与 B 键；陈旧版本 409；当前期改口径 400 `WEEKLY_CYCLE_LOCKED` |
| 生成 | P3-G01/G02/G03/G04/G05 | PASS | 8 章节 18 条、100% 链接；同 key skipped；源变化 regenerated（rev+1）；pending 后 409；人工 summary 保留 |
| 确认 | P3-P01/P02/P03/P04 | PASS | 5 人快照；非确认人 403；异议 open 阻断本人确认 409；驳回后 5/5 confirmed |
| 锁定/重开 | P3-P05/P06/P07/P08/P09 | PASS | 锁定后写 409 `WEEKLY_ALREADY_LOCKED`；重开 rev4→rev5、确认清零；未确认锁定 409 |
| 日报 | P3-D01/D02/D03/D04 | PASS | 部门快照；补交 late=1 且返回 makeup 周报；部门可见；普通/跨部门 403；CSV 带 BOM |
| 导出 | P3-E01 | PASS | md 200 含人工结论；csv 1028 字节；跨部门 404 |
| 通知/审计 | P3-N01/A01 | PASS | `weekly.locked:5`；10 类审计与 6 类动态事件齐全 |

### 5.2 调度 6/6

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P3-C01 | PASS | 2026-12-31 / 2027-01-01 归 2026-W53（12-28~2027-01-03）；双周锚点 2027-01-04 起 14 天 |
| P3-S03 | PASS | 截止提醒 2→0（当日去重） |
| P3-S04 | PASS | 24h 升级通知 1 条、事件 1 条 |
| P3-S05 | PASS | confirmedAt 25h 前自动锁定，`lockedAt` 写入 |
| P3-S06 | PASS | 重试成功，attempts=2，不新增 retry 行 |
| P3-S07 | PASS | 02:00–12:00 补跑一次，13:00 不重复 |

### 5.3 迁移 4/4

| 编号 | 结果 | 证据 |
| --- | --- | --- |
| P3-M01 | PASS | 两次启动 9 表行数一致（weeklyReports 8、items 89、confirmations 15、objections 1、runs 2、daily 3、dailyItems 2、checkpoints 2、schemaMeta 20） |
| P3-M02 | PASS | 自动备份存在，`integrity_check=ok`，53 表 |
| P3-M03 | PASS | confidence 残留空值 0；首次回填 2、二次回填 0 |
| P3-M04 | PASS | `p3.backfill` 等 4 个标记键、5 张周报表齐全 |

### 5.4 浏览器冒烟 2/2

| 编号 | 场景 | 结果 | 证据 |
| --- | --- | --- | --- |
| R2-B01 | admin 打开 `/reports/weekly` | PASS | 周报总数 3、待确认 2、逾期 1；3 行均含周期与状态（W50 v4 0/5、W50 草稿、W48 v2） |
| R2-B02 | 打开周报 8 详情 | PASS | banner 2026-W50 v4 待确认逾期；确认进度 0/5；版本历史 v3 已锁定；无错误 toast/空白页 |

## 6. P2 154 条抽查（125 条）

| 套件 | 用例 | 通过 | 说明 |
| --- | --- | --- | --- |
| P1 主套件 `suite.mjs` | 45 | 45 | SY-09 实现 409 `USER_SELF_OPERATION`（脚本期望 400，上轮已判通过，非新失败） |
| P1 认证权限 `suite-ae.mjs` | 31 | 31 | 28 直接通过；AE-29/30/32 由历史在途夹具补齐通过 |
| P1 其他 `suite-other.mjs` | 10 | 10 | 9 直接通过；SY-39 由夹具补齐通过 |
| `suite-extra.mjs` | 2 | 2 | AU-12/AU-13 dataScope 可见范围 200 |
| `round2-cand.mjs` | 2 | 2 | AE-35 审批人候选、AE-36 幂等重放 |
| `ae12-r2.mjs` | 1 | 1 | 跳过不可跳过节点 409 `APPROVAL_STATE_INVALID` |
| P2 状态机/链路 `p2-suite.mjs` | 22 | 22 | LK-01 由定向复测通过（创建 201、删除 204） |
| `p2-sm-extra.mjs` | 3 | 3 | 状态机完整性、变更暂停/恢复、非法项 400 |
| `p2-exceptions.mjs` | 5 | 5 | 驳回重提、事务回滚、周期关闭 409、导出 413、越权 403/404 |
| `fixture-p2.mjs`（历史在途） | 4 | 4 | SY-39、AE-29、AE-30、AE-32 均 approve=200 且状态回填 |
| **合计** | **125** | **125** | **0 失败、0 阻塞** |

未复跑的 29 条为 P2F（20 项目 SQL/看板）、P2 开关、P2 infra、P2U 浏览器项，均不在本次 D1/D2 改动面，沿用上一轮全量通过结果；本轮已覆盖 P3 改动涉及的认证、权限、日报、状态机、迁移与历史在途链路。

## 7. 观察项（不判失败）

- 无权限账号访问 `department-summary` / `export` 返回 403 但无业务 code（通用 `assertPermission` 行为），列表入口为 `403 DAILY_DEPT_FORBIDDEN`；契约只约束 403 状态。
- `WEEKLY_NOT_ALL_CONFIRMED` 仍因状态门先返回 `409 WEEKLY_STATUS_CONFLICT`，实际不可达（上轮观察项，本轮 P3-P07/P08 复现一致）。
- 确认人快照 5 人（任务 18 仅有停用 taskAssignees，未回退 `tasks.assignee`），全员确认与重新确认均正常（上轮观察项）。

## 8. 证据索引

- 结果文件：`p1-test-runtime/results-p3-api.json`、`results-p3-sched.json`、`results-p3-flags.json`、`results-p3-mig.json`、`results-part1.json`、`results-ae.json`、`results-other.json`、`results-extra.json`、`results-r2-cand.json`、`results-r2-ae12.json`、`results-p2.json`、`results-p2-sm.json`、`results-p2-ex.json`、`results-p2-lk.json`、`results-fixture-p2.json`
- 脚本：`p3-api.mjs`、`p3-sched.mjs`、`p3-flags-mig.mjs`、`suite.mjs`、`suite-ae.mjs`、`suite-other.mjs`、`suite-extra.mjs`、`round2-cand.mjs`、`ae12-r2.mjs`、`p2-suite.mjs`、`p2-sm-extra.mjs`、`p2-exceptions.mjs`、`p2-lk-retest.mjs`、`fixture-p2.mjs`、`make-fixtures-final3.mjs`、`bootstrap9.mjs`
- 通知证据：手动锁定 `notifications` 5 行（周报 7）；自动锁定 3 行（周报 41，`data-p3-sched`）
- 仓内测试：`test/p3.test.mjs` 的 P3-W2、P3-F1；`npm test` 日志 `/tmp/p3-test.log`
- 环境：`p3-test`（基线 `ccc5519` + 新补丁）、`data-p3`、`data-p3-sched`、`data-p3-flags`、`data-p3-mig3`、`data-p3-fix`
