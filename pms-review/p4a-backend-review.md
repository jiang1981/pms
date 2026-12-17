# PMS P4a 后端评审（工作台聚合：九来源 / 计数 / 评分 / 动作）

> 评审日期：2026-12-17　补丁：`pms-p4a.patch`（P3 之上，11 文件）+ `pms-p3-p4-full.patch`（基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，44 文件）
> SHA-256 实测：p4a `6cb850ae…a621365d60`、full `1bb9193a…81026e47`，均与说明一致；p4a 在「ccc5519 + P3 补丁」树上 `git apply` **11/11** 落地，full 在 ccc5519 上 **44/44** 落地；`server/` 与 p4a 增量逐文件一致（仅 `menus.js` 属 P4b）。
> 结论：**需先修**。无阻塞；2 个重要（`milestone` 源漏「从未点检」、`dept_checkin` 源在锚点前生成未来周期）、6 个次要；其余计数同源、九源合并、评分、动作、权限、迁移/开关/回滚、P3 回归均实测成立。
> 只读评审，未改代码；脚本 `w1`–`w6`、数据 `/tmp/review/p4data`。

---

## 1. 结论摘要

| 级别 | 数量 | 关键项 |
| --- | --- | --- |
| 阻塞 | 0 | 未发现越权、数据破坏或计数不一致 |
| 重要 | 2 | I1 `milestone` 适配器把「从未点检」的基准日取成今天，该类里程碑永远不出现；I2 `dept_checkin` 在锚点尚未开始时生成未来周期（`active:false` 未过滤） |
| 次要 | 6 | 历史 403 无 `code`；周报卡片副标题取未查询字段；`restore` 对 dept_checkin 的存在性映射错误；预警合并不提升分数；90 天保留/清理；管理者视图未做容量验证 |

`npm test`：**118 / 117 pass / 1 skip / 0 fail**（40.7s），与 `p4a-test-output.txt` 一致；P3 的 102 条保持 0 失败。

---

## 2. 七项复验

| # | 项 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 唯一计数源 | **通过** | `GET /api/workbench?scope=self`、`/api/work-items?state=active`、`/api/work-items/counts` 三处 `counts` 完全相等；实测 `total=23`，`q1+q2+q3+q4=23`，`Σ bySource=23`；`sources[]` 各项 count 之和同为 23；`view=quadrants` 时 q1 11/5、q3 9/5（每象限最多 5 条），q2 3/3 |
| 2 | 九适配器与去重 | **部分通过** | 九源齐全（task/approval/acceptance/issue/weekly/milestone/dept_checkin/alert/daily）。taskAcceptance 去重成立：待验收任务 `task:30` 不在 task 源，仅以 `acceptance:2` 出现；预警挂实体成立：`issue:8` 的 `sources=['issue','alert']`、`bySource.alert` 不含它，另 17 条独立 `alert:*`。**单源异常隔离实测成立**：把 `departments.lead` 改名后 `dept_checkin` 返回 `status=error / no such column: lead`，其余源正常，`total=qsum` 仍成立。缺口见 I1/I2 |
| 3 | 评分与象限 | **通过** | 直接调用 `quadrantOf`：59/59→q4、**60/59→q2**、**59/60→q3**、60/60→q1；`scoreOf` 权重 0.6/0.4（100/0→60、0/100→40、50/50→50）；P0 阻塞逾期 Issue 实测 88 分进 q1；手动 `PATCH quadrant=q4` 后 q1 13→q4 1，`restore quadrant` 回 `auto`；列表按分数降序 |
| 4 | 动作语义 | **通过** | Issue `done` → 400 `WORK_ITEM_ACTION_UNSUPPORTED`；任务无证据 → 400 `WORK_ITEM_EVIDENCE_REQUIRED`，带证据 → 200 且生成验收（`acceptanceId=2`，源任务随即从 task 源消失）；周报 `done` → 200，报表转 `confirmed`；预警 `done` → `{status:'handled'}`；`today` 稍后 → total 24、snoozed 1，`restore snooze` 恢复；`custom` 31 天 → 409 `WORK_ITEM_SNOOZE_LIMIT`；批量 51 条 → 400 `WORK_ITEM_BATCH_TOO_LARGE`，51 条以下部分失败返回逐条 `WORK_ITEM_NOT_FOUND` 且不整体回滚 |
| 5 | 权限与范围 | **通过** | `managerView` 默认关：罗川/陈晨 `scope=team` 均 403 `WORKBENCH_SCOPE_FORBIDDEN`；`PMS_P4_MANAGER_VIEW=1` 后罗川 team 200、`readOnly=true`、total 142（self 15），陈晨 team 仍 403，admin `scope=department` 200/只读；查他人历史：陈晨 `?userId=3` 403，admin 200；guest 无 `daily:write` 时 daily 源 `status=disabled`、`bySource.daily=0` 且不计入 total |
| 6 | 迁移/开关/回滚/废弃头 | **通过** | `workItemStates` 17 列 + 4 索引（含 `ux_work_item_user_key`）；`schemaMeta.p4.workbench`；8 个 `workbench*` 配置；角色权限 admin/developer/tester/guest 均含 `workbench:view`；重启后 `states` 与 meta 不变、无新增备份；`PMS_P4_WORKBENCH=0` → workbench/work-items 404、overview 200；`PMS_P4_STATE=0` → snooze 403 `WORKBENCH_STATE_DISABLED`；`rollback-p4.mjs` 校验、导出 `{"states":4,...}`、写三开关，重启后接口 404、overview/日报正常；`/api/overview` 返回 `Deprecation: true` + `Link: </api/workbench>; rel="successor-version"`（契约只要求这两项） |
| 7 | P3 回归 | **可信** | `npm test` 118 条中 P3 102 条全部保持通过，P4 新增 16 条（P4-U1–U4、M1、I1–I11）0 失败；P3 接口（日报/周报/看板）在 P4 树上抽查 200 |

---

## 3. 重要项

### I1　`milestone` 源漏掉「从未点检」的里程碑

**位置**：`server/workbench-adapters.js:375-377`
```js
const baseDate = row.lastCheckDate ? isoDate(row.lastCheckDate) : ctx.today;
const checkinDue = toDateStr(addDays(baseDate, 14));
if (checkinDue > horizon) continue;   // horizon = 今天 + 3
```
`lastCheckDate` 为空时基准日取「今天」，`checkinDue` 恒为「今天 +14」，永远大于「今天 +3」，因此**没有点检记录的里程碑永远不会进入工作台**。

**动态证据**
```text
项目 4（in_progress）：
  milestone:1 最近点检 2026-12-05 -> due 2026-12-19 -> 出现在待办（score 65，q2）
  milestone:2 创建于 2026-11-01、无任何点检 -> 不在待办；sources.milestone 计数仍为 1
```
**影响**：九源中的 milestone 实际只对「已点检过」的里程碑生效；新项目/新里程碑在最需要提醒的首个 14 天窗口内完全静默，与契约「P2 未达成/未取消、`checkinDue≤今天+3` 或已逾期」的意图相反。

**建议**：`baseDate` 改为 `lastCheckDate || 里程碑 createdAt（或所属项目启动日）`；补一条「创建 30 天、无点检 → 出现且 overdueDays≥16」的用例。

### I2　`dept_checkin` 在点检锚点之前生成「未来周期」待办

**位置**：`server/workbench-adapters.js:412-414`（`const period = checkinPeriodAt(ctx.today)`，未判断 `period.active`）；`server/management-checkin-service.js:78-85`（`index = max(0, floor(offset/14))`，今天早于锚点时被钳到 0）。

**动态证据**
```text
checkinPeriodAt('2026-12-17') -> { periodStart:'2027-01-04', periodEnd:'2027-01-17', checkinDue:'2027-01-20', active:false }

罗川（部门 1 负责人）工作台：
  dept_checkin:1:4:2027-01-04  due=2027-01-20  (“工控软件室 · 2027-01-04 ~ 2027-01-17”)
```
今天是 2026-12-17，该周期尚未开始（`active:false`），但工作台已给所有部门负责人下发一条「本周期尚未点检」的待办，且截止日在一个月后；与此同时，锚点之前真正不存在的周期无法区分「未开始」与「缺记录」。契约要求的是「P2 **当前**双周缺记录」。

**建议**：`if (!period.active) return { status:'ok', items: [] }`（或改用最近一个已结束周期）；补「锚点在未来 → 0 条、锚点为过去且缺记录 → 1 条」用例。

---

## 4. 次要项

- **S1 历史越权 403 无 `code`**：`GET /api/work-items/history?userId=3` 普通账号返回 403，响应无 `code`（仅 message），与 P3 的错误信封不统一。
- **S2 周报卡片副标题取未查询字段**：`workbench-adapters.js` 的 weekly 项 `subtitle` 使用 `row.periodName`，但查询未选该列，实测副标题退化为「待我确认」，丢失周期信息。
- **S3 `restore` 的存在性判断对 dept_checkin 映射错误**：`sourceEntityExists` 对 `dept_checkin:<deptId>:<projectId>:<periodStart>` 取 `split(':')[1]`（部门 ID）去查 `projects` 表，属于两套 ID 混用；当前仅在「源已关闭」分支触发，影响小。
- **S4 预警合并只加原因、不加分**：`issue:8` 合并红色预警后 `reasons` 含预警、`meta.alertLevel` 有值，但 importance 未因级别提升；契约 §4.2 只要求并入与展示，若产品期望「红灯提升紧急度」需补。
- **S5 保留与清理**：`workItemStates` 只按 `workbenchDoneRetentionDays` 过滤历史，无定时清理；snooze 过期行靠读取时判断（与偏差 6 一致）。
- **S6 管理者视图容量**：team 视图按部门成员逐人派生（200 人上限），未做 100+ 用户压测（偏差 3，留 P4c）。

---

## 5. 偏差 1–7 判定

| 偏差 | 判定 |
| --- | --- |
| 1 菜单 `permissionKey` 留到 P4b | **可接受**（P4a 不动导航，P4b 必须补） |
| 2 任务 `done` 必须带证据 | **可接受**，与源接口一致；P4b 完成按钮需收集证据或跳验收弹窗 |
| 3 管理者视图默认关、未压测 | **可接受**（当前为开关内的只读能力，P4c 评估） |
| 4 预警只取 `open AND active=1` | **可接受**（自动 resolve 的不占待办） |
| 5 个人状态不进 `activityEvents` | **可接受**（D13；源动作仍有各自审计/事件） |
| 6 无 30 天清理任务 | **可接受**（数据保留、读取时过滤） |
| 7 深链映射到业务详情 | **可接受**（P4b 统一定位） |

---

## 6. 修复清单（进 P4b 前）

1. **I1**：`milestone` 无点检时基准日改 `createdAt`，补用例。
2. **I2**：`dept_checkin` 过滤 `period.active === false`，补锚点前/后两条用例。
3. S1/S2 顺手修（`code` 补齐、周报副标题取 `periodKey`）。
4. S3–S6 可随 P4b/P4c 处理。

两项重要修复均为个位数行改动，不涉及接口契约与数据迁移；修完即可进 P4b。
