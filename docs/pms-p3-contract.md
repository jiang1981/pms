# PMS P3 周报契约

> 版本：v1（2026-12-16）。本轮只写契约，不改代码。
> 配套：[pms-p2-contract.md](./pms-p2-contract.md)（里程碑、点检、统一聚合、事件）、[department-board.md](./department-board.md)、[traceability.md](./traceability.md)。
> 依赖：P0 会话/部门/`dataScope`；P1 通知模板/发件箱/审计；P2 `ProjectSummary`、里程碑、点检、`activityEvents`、`projectRequirements`。
> 目标：周报是**只读汇总 + 责任人确认**，不是第二张填报表；部门管理员可看本部门全员日报与周报；生成幂等、确认可追踪、锁定可重开。

---

## 0. 一页结论

- **日报先补底座**：`dailyReports` 增 `departmentId` 与 `submittedSnapshot`，提交时冻结部门、项目、条目、任务进度变化；部门管理员按 `dataScope` 只读本部门全员日报。
- **周报新建，不复活旧表**：旧 `weeklyReports` 已被迁移删除（[db.js](../server/db.js#L2188-L2207)），P3 建 `weeklyReports / weeklyReportItems / weeklyReportConfirmations / weeklyReportObjections / weeklyReportRuns` 五张表。
- **状态机**：`draft → pending_confirm → confirmed → locked`；异议留在 `pending_confirm`；重开回到 `pending_confirm` 并 `revision+1`，历史版本保留。
- **自动汇总**：从日报、任务/验收、里程碑、Issue、风险、项目周状态生成结构化条目；人工叙事单独字段，重生成不覆盖。
- **全员确认**：截止时项目内所有叶子任务责任人逐一确认；有异议必须解决并由异议人重新确认；全员确认后 `confirmed`，24 小时内自动 `locked` 或负责人手动锁定。
- **调度**：次周一 02:00 生成、09:00 截止确认；项目可配周/双周；失败可重试、可补跑、可在运维页看见。
- **部门可见**：部门负责人看本部门全员日报/周报（周报只读、非草稿），范围提示与 P2 看板一致。
- **P2 两个小遗留**：历史里程碑点检回填 `confidence`；补交上一期日报成功后给明确状态提示。

**接口总量：21 个新增/变更（19 新增 + 2 契约变更）**，另有 5 个日报既有接口字段扩展。

---

## 1. 现状与改造边界

| 现状 | 位置 | 问题 | P3 处理 |
| --- | --- | --- | --- |
| 日报按人按天唯一 | [db.js](../server/db.js#L170-L183) | 无 `departmentId`；`submittedAt` 只有时间，无提交时快照 | 增列 + 快照 JSON |
| 日报条目写回任务 | [db.js](../server/db.js#L195-L207)、[index.js](../server/index.js#L7179-L7245) | 提交即应用任务进度；无“迟报/补交”状态 | 保留写回；增补交标记与状态提示 |
| 日报列表只有本人/`daily:viewAll` | [index.js](../server/index.js#L6944-L6967) | 部门管理员看不到本部门全员 | 增 `scope=department` + `daily:viewDept` |
| 旧周报表被删 | [db.js](../server/db.js#L2188-L2207) | 无周报实体、无历史数据 | 新建五表；不恢复旧表；历史期按需生成 |
| 无周报 API/页面 | — | R5 只有日报；周报确认、锁定、部门查看全缺 | 21 个接口 + 周报列表/详情/确认收件箱 |
| 项目周状态、里程碑、点检已在 P2 | [pms-p2-contract.md](./pms-p2-contract.md) | 周报没有消费这些输入 | 作为只读来源写入条目 |
| 通知只有落库 + IM | [notification-service.js](../server/notification-service.js) | 周报待确认/逾期/升级无模板 | 复用 P1 模板/偏好/发件箱；补 11 个模板 |
| 审计有实体/请求 ID | P1 | 周报生成/确认/重开无审计 | 统一 `auditWrite()` + `activityEvents` |

**不改**：日报“提交才写回任务进度”、双进度、90% 封顶、验收即 100%、项目进度算法、P2 里程碑与点检口径。周报不写任务、不改项目、不重算进度。

---

## 2. 核心决策

| # | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D1 | 周报是只读汇总，唯一人工输入是叙事字段 | 防止二次填表；数据以源实体为准 | 条目不可编辑，只能重生成/异议 |
| D2 | 新建五表，不复用已删旧表 | 旧表无数据、字段不符；避免兼容层 | 迁移只建新表 |
| D3 | 周期按项目配置 `weekly/biweekly`，默认周 | R5 要求项目级可配 | 项目设置 + 周期预览接口 |
| D4 | 生成幂等键 `(projectId, periodKey, revision)` + `generationKey` | 调度重试、手动重跑不重复 | 唯一索引 + `INSERT OR IGNORE` |
| D5 | 截止时全部叶子任务责任人确认；无责任人时负责人确认 | 与“任务责任人全员确认”一致 | 确认人从 `taskAssignees` 派生 |
| D6 | 全员确认 → `confirmed`；24 小时自动或手动 `locked` | “确认后落盘” | 定时锁定 + 负责人手动 |
| D7 | 异议不阻断整份周报，但阻断确认完成 | 先讨论后确认 | `pending_confirm` + 异议表 |
| D8 | 重开 `revision+1`，确认全部重置，历史只读 | 留痕、可对比 | 旧 revision 永久保留 |
| D9 | 人工叙事 `summary/nextPlan/risks` 重生成不覆盖 | 保留人的判断 | `narrativeMeta.source` |
| D10 | 迟报可触发重生成，但仅在锁定前 | 平衡及时与准确 | 锁定后不改变已落盘周报 |
| D11 | 部门管理员只看非草稿周报；日报可看全部状态 | 周报草稿是工作稿；日报是已提交事实 | 部门视图 `status != draft` |
| D12 | 周报确认不是审批，不进入审批引擎 | 确认是事实核对，不是批准 | 无审批实例、无节点 |
| D13 | 调度固定 Asia/Shanghai；02:00 生成、09:00 截止 | 与已确认口径一致 | 启动补跑 + 重试 |
| D14 | 提交快照不可变，补交只追加新日报 | 历史可解释 | `submittedSnapshot` 只写一次 |
| D15 | 周报不含财务/绩效字段 | 避免敏感数据扩散 | 导出同样裁剪 |

---

## 3. 日报部门化

### 3.1 表变更

`dailyReports` 增：

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `departmentId` | INTEGER NULL | NULL | 提交时作者主部门快照 |
| `departmentNameSnapshot` | TEXT | `''` | 部门名快照 |
| `submittedSnapshot` | TEXT(JSON) | `{}` | 提交时冻结，见 §3.2 |
| `lateFlag` | INTEGER | 0 | 提交时 `reportDate < today` |
| `makeupForPeriod` | TEXT | `''` | 补交所属周报周期键，可空 |
| `revision` | INTEGER | 1 | 草稿修订；提交后冻结 |

索引：`idx_daily_department_date (departmentId, reportDate DESC)`、`idx_daily_author_date (author, reportDate DESC)`。

- `departmentId` 取提交时 `systemUsers.departmentId`；为空时取作者在项目 `projectMembers` 中最近部门的快照；仍为空允许提交，但部门视图标注“未归属部门”。
- 部门变更不影响历史日报：历史按快照归属，不随人迁移。

### 3.2 `submittedSnapshot`

```json
{
  "schemaVersion": 1,
  "submittedAt": "2026-12-14T18:30:00+08:00",
  "author": { "id": 42, "name": "顾行" },
  "department": { "id": 2, "name": "工控研发部" },
  "projects": [{ "id": 12, "code": "PM-2026-012", "name": "客户 360 视图升级" }],
  "items": { "count": 3, "taskCount": 2, "withProgress": 2, "withEvidence": 1 },
  "progress": [{ "taskId": 41, "before": 60, "after": 72 }],
  "blockers": 1,
  "status": "submitted",
  "late": false,
  "makeupForPeriod": "",
  "backfilled": false
}
```

- 提交事务内写入，之后不可改；`reviewed/locked` 不重写。
- 补交（`reportDate` 早于今天）写 `late=true`、`makeupForPeriod=<上一期 periodKey>`，并返回 §3.4 的状态提示。
- 历史日报回填：`departmentId` 按作者当前部门；`submittedSnapshot` 用 `submittedAt/updatedAt` 与当前条目重建，`backfilled=true`。

### 3.3 部门可见

| 能力 | 条件 |
| --- | --- |
| 看本部门全员日报 | `daily:viewDept` + `dataScope ∈ {department,departmentAndSub,all}` + 部门在范围 |
| 看下级部门 | 仅 `departmentAndSub/all`，递归深度 ≤8 |
| 导出 | `daily:viewDept` + `daily:export`（新增） |
| 编辑/提交他人日报 | 永远不允许 |
| 审阅状态 | 沿用 `daily:viewAll` 的审阅能力，不因部门视图扩大 |

部门视图只读：可看 `draft`（本人草稿仅本人可见；部门视图不显示他人草稿）、`submitted/reviewed/locked`；缺报按“应报人”统计，不展示草稿内容。

### 3.4 补交状态提示（P2 遗留）

`POST /api/daily-reports/:id/submit` 响应增：

```json
{
  "report": { "id": 901, "reportDate": "2026-12-13", "late": true, "makeupForPeriod": "2026-W50" },
  "makeup": {
    "isMakeup": true,
    "periodKey": "2026-W50",
    "weeklyReportId": 77,
    "weeklyStatus": "pending_confirm",
    "hint": "已补交上一期日报；该期周报尚未锁定，负责人可重新生成纳入。",
    "href": "/reports/weekly/77"
  }
}
```

| 周报状态 | 提示 |
| --- | --- |
| 不存在 | “已补交上一期日报；该期周报尚未生成，生成时会纳入。” |
| `draft/pending_confirm` | “已补交上一期日报；负责人可重新生成，确认进度将重置。” |
| `confirmed/locked` | “已补交上一期日报；该期周报已锁定，不会写入，可在下一期‘上期结转’查看。” |

前端：成功 toast + 日报列表行连续 7 天显示“补交”徽标；周报详情顶部显示迟报补充条。禁止只 toast“提交成功”。

### 3.5 日报接口

| # | 方法/路径 | 类型 | 说明 |
| --- | --- | --- | --- |
| P3-D1 | `GET /api/daily-reports?scope=mine\|review\|department` | 变更 | 增部门范围、`department` 元信息、`canViewDept` |
| P3-D2 | `GET /api/daily-reports/:id` | 变更 | 返回 `department`、`submittedSnapshot`、`makeup` |
| P3-D3 | `GET /api/daily-reports/department-summary?departmentId=&from=&to=` | 新增 | 按人统计应报/已交/迟报/缺报 |
| P3-D4 | `GET /api/daily-reports/export?departmentId=&from=&to=` | 新增 | CSV，列含日期/姓名/部门/项目/状态/迟报 |

`department-summary` 响应：

```json
{
  "department": { "id": 2, "name": "工控研发部" },
  "from": "2026-12-01", "to": "2026-12-14",
  "people": [
    { "userId": 42, "name": "顾行", "expectedDays": 10, "submitted": 10, "late": 1, "missing": 0, "lastSubmittedAt": "2026-12-14T18:30:00+08:00" }
  ],
  "summary": { "people": 12, "expectedDays": 120, "submitted": 108, "late": 6, "missing": 12, "coverage": 0.9 }
}
```

- 应报人 = 部门内启用用户且至少有一个 active 项目任务/成员关系；无项目人员不计，避免“全员缺报”噪音。
- 口径与日报列表 `coverage` 同源；部门负责人可导出。

---

## 4. 周报实体与状态机

### 4.1 表

#### `weeklyReports`

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `id` | INTEGER PK | — | — |
| `projectId` | INTEGER | — | FK `projects(id)` CASCADE |
| `departmentId` | INTEGER | — | 生成时项目部门快照 |
| `periodType` | TEXT | `weekly` | `weekly/biweekly` |
| `periodKey` | TEXT | — | `2026-W51` / `2026-B51` |
| `periodStart` / `periodEnd` | TEXT | — | 本地日期 |
| `revision` | INTEGER | 1 | 重开/重生成 +1，每次新建一行 |
| `isCurrent` | INTEGER | 1 | 1=当前版本；旧版本置 0 只读 |
| `status` | TEXT | `draft` | `draft/pending_confirm/confirmed/locked` |
| `generationKey` | TEXT | — | 生成输入摘要 SHA-256 |
| `generatedAt` / `generatedBy` | TEXT | — | `system/manual/backfill` |
| `sourceCutoffAt` | TEXT | — | `periodEnd 23:59:59 +08:00` |
| `generateDueAt` | TEXT | — | 应生成时间 |
| `confirmDeadlineAt` | TEXT | — | 应确认截止 |
| `summary` | TEXT | `''` | 人工叙事：本周结论 |
| `nextPlan` | TEXT | `''` | 人工叙事：下周计划 |
| `risksNarrative` | TEXT | `''` | 人工叙事：风险说明 |
| `narrativeMeta` | TEXT(JSON) | `{}` | 每字段来源/编辑人/时间 |
| `statsSnapshot` | TEXT(JSON) | `{}` | 进度、任务、验收、Issue、里程碑计数 |
| `projectVersionSnapshot` | INTEGER | 0 | 生成时项目版本 |
| `publishedAt` / `publishedBy` | TEXT | — | 进入 `pending_confirm` |
| `confirmedAt` | TEXT | — | 全员确认时间 |
| `lockedAt` / `lockedBy` | TEXT | — | 落盘 |
| `reopenedAt` / `reopenedBy` / `reopenReason` | TEXT | — | 最近重开 |
| `createdAt` / `updatedAt` | TEXT | — | UTC ISO |

索引与唯一键：

- `ux_weekly_project_period_rev (projectId, periodKey, revision)`
- `ux_weekly_project_period_current (projectId, periodKey) WHERE isCurrent=1`
- `idx_weekly_dept_period (departmentId, periodKey, status)`
- `idx_weekly_status_deadline (status, confirmDeadlineAt)`
- `idx_weekly_project_period (projectId, periodStart DESC)`

版本规则：每次重生成/重开创建 `revision+1` 新行，旧行 `isCurrent=0`；条目与确认按 `revision` 保留，列表默认 `isCurrent=1`，详情可切历史。

#### `weeklyReportItems`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `reportId` | INTEGER | FK CASCADE |
| `revision` | INTEGER | 所属版本 |
| `section` | TEXT | `completed/delayed/blocked/acceptance/issues/milestones/risks/carryOver` |
| `sourceType` | TEXT | `task/acceptance/issue/milestone/dailyReport/checkin/statusUpdate/health/manual` |
| `sourceId` | TEXT | 源实体 ID |
| `title` | TEXT | 条目 |
| `detail` | TEXT | 摘要 |
| `owner` | TEXT | 责任人 |
| `status` | TEXT | 源状态快照 |
| `occurredAt` | TEXT | 发生/截止时间 |
| `linkType` / `linkId` | TEXT | 回溯目标 |
| `snapshot` | TEXT(JSON) | 生成时字段快照 |
| `sortOrder` | INTEGER | 稳定排序 |
| `createdAt` | TEXT | — |

唯一键 `ux_weekly_items_report_rev_source (reportId, revision, section, sourceType, sourceId)`；索引 `idx_weekly_items_report (reportId, revision, sortOrder)`。

#### `weeklyReportConfirmations`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `reportId` / `revision` | INTEGER | — |
| `userId` / `userName` | INTEGER/TEXT | 确认人 |
| `role` | TEXT | `task_assignee/project_owner/fallback` |
| `status` | TEXT | `pending/confirmed/objected` |
| `confirmedAt` | TEXT | — |
| `objectionId` | INTEGER NULL | 当前异议 |
| `note` | TEXT | — |
| `createdAt` / `updatedAt` | TEXT | — |

唯一键 `ux_weekly_confirm_report_rev_user (reportId, revision, userId)`；索引 `idx_weekly_confirm_pending (userId, status)`。

#### `weeklyReportObjections`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `reportId` / `revision` | INTEGER | — |
| `itemId` | INTEGER NULL | 针对条目的异议；空=整份 |
| `raisedBy` / `raisedById` | TEXT/INTEGER | — |
| `reason` | TEXT | 必填 5–500 |
| `status` | TEXT | `open/resolved/rejected` |
| `resolvedBy` / `resolution` | TEXT | — |
| `createdAt` / `resolvedAt` | TEXT | — |

索引 `idx_weekly_objections_report (reportId, revision, status)`。

#### `weeklyReportRuns`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `periodKey` | TEXT | — |
| `projectId` | INTEGER | — |
| `trigger` | TEXT | `schedule/manual/retry/catchup` |
| `status` | TEXT | `queued/running/success/skipped/failed` |
| `attempts` | INTEGER | 0 |
| `lastError` | TEXT | — |
| `startedAt` / `finishedAt` | TEXT | — |
| `createdAt` | TEXT | — |

唯一键 `ux_weekly_runs_period_project (periodKey, projectId)`；索引 `idx_weekly_runs_status (status, createdAt DESC)`。

### 4.2 状态机

```
draft ──publish──► pending_confirm ──全员确认──► confirmed ──lock/24h──► locked
  ▲                     │  ▲                         │                     │
  │                     │  └────────reopen───────────┴─────────────────────┘
  └──regenerate─────────┘        （revision+1，确认重置）
```

| 当前 | 动作 | 目标 | 触发者 | 条件 |
| --- | --- | --- | --- | --- |
| `draft` | `regenerate` | `draft` | 负责人/管理员/调度 | 未发布；`revision+1` |
| `draft` | `publish` | `pending_confirm` | 负责人/`weekly:manage` | 至少 1 条内容或叙事非空；生成确认人 |
| `pending_confirm` | `confirm` | `pending_confirm` | 确认人 | 无未解决异议 |
| `pending_confirm` | `object` | `pending_confirm` | 确认人 | 原因必填 |
| `pending_confirm` | `resolve` | `pending_confirm` | 负责人 | 异议关闭；异议人重新确认 |
| `pending_confirm` | `regenerate` | `pending_confirm` | 负责人 | 原因必填；`revision+1`；确认重置 |
| `pending_confirm` | 全员确认且无 open 异议 | `confirmed` | 系统 | 自动 |
| `confirmed` | `lock` | `locked` | 负责人/管理员 | 手动 |
| `confirmed` | 24h 到期 | `locked` | 系统 | 自动落盘 |
| `confirmed/locked` | `reopen` | `pending_confirm` | 负责人（7 天内）/管理员 | 原因必填；`revision+1`；确认重置 |
| `locked` | 其他写动作 | — | — | 409 `WEEKLY_ALREADY_LOCKED` |

- `confirmed` 仍可重开/重生成；`locked` 只能重开。
- 重开不删除旧 revision 的条目与确认记录；页面默认最新，历史可切。
- 项目 `aborted` 后未锁定周报可 `cancel`（新增状态? 不新增；由管理员重开/删除草稿；`aborted` 项目不再自动生成）。

### 4.3 周期与时间

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `weeklyReportDefaultCycle` | `weekly` | 项目未配置时 |
| `weeklyReportGenerateHour` | `02:00` | 次周一生成 |
| `weeklyReportConfirmHour` | `09:00` | 确认截止 |
| `weeklyReportAutoLockHours` | `24` | `confirmed` 后自动锁定 |
| `weeklyReportReopenWindowDays` | `7` | 负责人可重开窗口 |
| `weeklyReportRetentionYears` | `3` | 归档保留 |
| `weeklyReportMaxConfirmers` | `50` | 超过告警，不阻断 |

- 周报：周一 00:00–周日 24:00；`periodKey=ISO 周（periodStart）`。
- 双周：锚点 `2027-01-04`（周一），14 天；`periodKey=YYYY-B<ISO 周>`。
- `generateDueAt = periodEnd + 1 天 02:00`；`confirmDeadlineAt = periodEnd + 1 天 09:00`。
- 时区固定 `Asia/Shanghai`；存储日期用 `YYYY-MM-DD`，时间戳用 UTC ISO。
- 跨年周按 ISO 8601（含第 53 周）计算；双周周期不跨年截断，允许 `2026-B53`。

### 4.4 自动汇总规则

生成窗口：`periodStart 00:00:00` – `periodEnd 23:59:59`（+08:00）。`sourceCutoffAt` 固定为 `periodEnd 23:59:59`。

| section | 来源 | 规则 |
| --- | --- | --- |
| `completed` | `taskAcceptances`、`tasks`、`dailyReportItems` | 本期验收通过的任务；本期确认进度到 100 的任务；日报“完成”条目去重合并 |
| `delayed` | `tasks`、`projectMilestones`、`projects` | 本期到期未完成/未验收的任务；`missed/dueSoon` 里程碑；项目 `endDate` 风险 |
| `blocked` | `tasks`、`dailyReportItems.blocker`、`issues` | `blocked=1` 任务；日报阻塞项；未关闭 `type=blocker` Issue |
| `acceptance` | `taskAcceptances` | 本期新申请/退回/待验收；按状态计数 + 明细 |
| `issues` | `issues`、`issueEvents` | 本期新增/关闭/逾期；P0/P1 单独标记 |
| `milestones` | `projectMilestones`、`milestoneCheckpoints` | 本期达成/延期/下次到期；最近点检结论 |
| `risks` | `health`、`managementCheckins`、`projectStatusUpdates`、`issues` | 健康 `reasons` + 点检风险 + 周状态风险 + open P0/P1，去重 |
| `carryOver` | 上一期周报 | 上期未解决 `delayed/blocked` 条目结转，标注来源期 |
| 统计块 | `ProjectSummary` | `progress {confirmed,self,expected}`、任务、验收、Issue、里程碑计数 |

规则：

- **只读源数据**：生成过程不写任务、项目、Issue；只写周报五表与事件。
- **确定性**：同一 `generationKey` 生成结果字节级一致；排序 `section → occurredAt DESC → sourceId`。
- **去重**：同一 `sourceType+sourceId+section` 只保留一条；日报条目合并进任务条目，保留日报引用。
- **缺失数据**：某 section 无数据不建空条目；页面显示“本期无”。
- **生成失败**：任一源查询异常 → 整份失败，不落半份；`weeklyReportRuns` 记 `failed` + 原因。
- **无数据**：项目本期无任务/日报/Issue/里程碑 → 仍生成报告（`draft`），`statsSnapshot.empty=true`，页面提示“本期无数据，可补充叙事后发布”。
- **健康/进度**：直接读 P2 `ProjectSummary`，不重算；`projectVersionSnapshot` 记录生成时版本，重开后若项目版本变化，页面提示“源数据已更新”。

### 4.5 幂等与版本

- `generationKey = sha256(projectId|periodKey|periodStart|periodEnd|cycle|sourceCutoffAt|sorted(sourceIds+updatedAt))`。
- `POST /generate`：
  - 已存在同 `periodKey` 且 `generationKey` 相同 → `skipped`，返回现有报告；
  - 存在 `draft` 且输入变化 → 新建 `revision+1` 行（旧行 `isCurrent=0`），返回 `regenerated`；
  - 存在 `pending_confirm/confirmed/locked` → 不自动改；返回 409 `WEEKLY_STATUS_CONFLICT`，需显式 `regenerate/reopen`。
- `POST /:id/regenerate`：仅 `draft/pending_confirm`；新建 `revision+1` 行；保留人工叙事；确认记录按新 revision 重建（旧的保留）。
- `weeklyReportRuns` 唯一键保证调度重复触发只跑一次；`running` 超过 30 分钟视为僵死，可重试。

### 4.6 人工叙事

| 字段 | 预填 | 可编辑者 | 重生成 |
| --- | --- | --- | --- |
| `summary` | 项目周状态 `summary` | 负责人 | 不覆盖 `source=human` |
| `nextPlan` | 周状态 `nextSteps` | 负责人 | 同上 |
| `risksNarrative` | 健康 `reasons` + 点检风险 | 负责人 | 同上 |

- `narrativeMeta = {summary:{source:'auto_prefill|human',updatedBy,updatedAt}, ...}`。
- 首次生成写 `auto_prefill`；负责人编辑后写 `human`；重生成只刷新 `auto_prefill` 字段。
- 确认人不能改叙事，只能确认或提异议；异议理由进入 `weeklyReportObjections`，解决后可要求重生成。

---

## 5. 确认、异议、锁定与重开

### 5.1 确认人

- 截止时项目内所有**叶子任务责任人**（`taskAssignees` 去重，排除停用/离职）；任务无责任人时用 `tasks.owner`。
- 去重后为空 → 项目负责人为唯一确认人（`role=fallback`）。
- 确认人 > `weeklyReportMaxConfirmers`（50）→ 生成告警事件，仍逐一确认。
- 确认人与负责人可为同一人；负责人不因身份自动“已确认”。

### 5.2 确认

`POST /api/weekly-reports/:id/confirm`：

```json
{ "revision": 2, "note": "已核对本周交付与延期项" }
```

- 仅 `pending_confirm`；仅本人确认行；`revision` 必须匹配。
- 存在本人未解决异议 → 409 `WEEKLY_OBJECTION_OPEN`。
- 成功后写 `weekly.confirmed` 事件 + 审计；全部确认 → 报告 `confirmed`，通知负责人。
- 幂等：重复确认返回当前状态，不重复写事件。

### 5.3 异议

`POST /api/weekly-reports/:id/object`：

```json
{ "revision": 2, "itemId": 318, "reason": "「接口联调」实际未完成，验收记录缺失" }
```

- 原因 5–500 字；`itemId` 可空（整份异议）。
- 确认人行置 `objected`；报告保持 `pending_confirm`；通知负责人 + 相关条目 owner。
- 负责人 `resolve`：
  - `accepted`：修正叙事或 `regenerate`；异议置 `resolved`；异议人确认行回到 `pending`，需重新确认。
  - `rejected`：填写理由；异议置 `rejected`；异议人确认行回到 `pending`，仍需重新确认（不能绕过）。
- 未解决异议存在时，报告不能进入 `confirmed`。

### 5.4 锁定与重开

- `confirmed` 后 24 小时自动 `locked`；负责人可提前 `POST /lock`。
- `locked` 后条目、叙事、确认记录全部只读；导出可用。
- 重开：
  - 负责人：`lockedAt` 后 7 天内；管理员：不限。
  - `reason` 5–300 字；新建 `revision+1` 当前行，旧行 `isCurrent=0` 只读；状态 `pending_confirm`；确认全部重置。
  - `regenerate=true` 时按最新源数据重生成条目；否则保留原条目，仅允许改叙事/补条目说明。
  - 写 `weekly.reopened` 事件 + 审计 + 通知全部确认人。

### 5.5 提醒与升级

| 时点 | 对象 | 动作 |
| --- | --- | --- |
| 生成后 02:05 | 全部确认人 | `weekly.confirm_todo` 站内通知 |
| 截止 09:00 | 未确认人 | `weekly.deadline` 提醒 |
| 09:05 / 14:00 | 未确认人 | 逾期提醒（每模板每天 1 次） |
| 截止 +24h | 项目负责人 | `weekly.escalated`：`x/y 已确认` |
| 截止 +48h | 部门负责人 | 升级抄送 |
| 截止 +72h | `system:audit` 管理员 | 升级抄送 |
| 异议创建 | 负责人 + 条目 owner | `weekly.objection_raised` |
| 异议解决 | 异议人 | `weekly.objection_resolved` |
| 锁定/重开 | 全部确认人 + 部门负责人 | `weekly.locked/reopened` |

- 复用 P1 `notificationTemplates/notificationPreferences/notificationOutbox`；站内必达，IM 可选。
- 去重键：`weekly:<reportId>:<revision>:<template>:<userId>:<date>`。

---

## 6. 调度

### 6.1 时点

| 任务 | 时间 | 说明 |
| --- | --- | --- |
| 生成 | 次周一 02:00 | 为上周/上双周所有 active 项目生成 |
| 确认提醒 | 02:05 | 待确认人 |
| 截止提醒 | 09:00 | 未确认人 |
| 逾期提醒 | 09:05、14:00 | 未确认人 |
| 自动锁定 | 每小时 | `confirmed` 超过 24h |
| 补跑 | 启动时 + 每小时 | 近 24h 缺失/失败任务 |

### 6.2 执行

- 单进程内定时器（生产单 Node 进程），`weeklyReportRuns` 唯一键做分布式锁占位；`running` 超 30 分钟可抢占。
- 批量按项目串行，每项目一个事务；单批 ≤200 项目；避免长事务锁库。
- 失败重试 3 次（5/15/30 分钟）；仍失败 → `failed` + `weekly.generation_failed` 通知管理员；页面可手动重试。
- 启动补跑：若当天 02:00–12:00 之间且当天 `schedule` 运行缺失，入队 `catchup`。
- 手动生成：负责人可对单项目触发；管理员可对部门/全量触发；`trigger=manual`。
- 历史期：允许手动生成最近 12 周内任意周期；`generatedBy=manual_backfill`，页面标注“补生成”。

### 6.3 可观测

`GET /api/weekly-reports/runs` 返回运行记录：周期、项目、触发、状态、尝试次数、错误、耗时。页面“周报生成运行”仅管理员可见。

---

## 7. 接口

### 7.1 日报（4）

| # | 方法/路径 | 类型 | 权限 |
| --- | --- | --- | --- |
| P3-D1 | `GET /api/daily-reports?scope=mine\|review\|department` | 变更 | `daily:write` / `daily:viewAll` / `daily:viewDept` |
| P3-D2 | `GET /api/daily-reports/:id` | 变更 | 本人/`daily:viewAll`/`daily:viewDept` |
| P3-D3 | `GET /api/daily-reports/department-summary` | 新增 | `daily:viewDept` |
| P3-D4 | `GET /api/daily-reports/export` | 新增 | `daily:viewDept` + `daily:export` |

### 7.2 周报（14）

| # | 方法/路径 | 说明 |
| --- | --- | --- |
| P3-W1 | `GET /api/weekly-reports?scope=mine\|project\|department&projectId=&departmentId=&periodKey=&status=&page=&size=` | 列表；部门仅非草稿 |
| P3-W2 | `GET /api/weekly-reports/:id?revision=` | 详情：条目、确认进度、异议、叙事、统计、可回溯链接 |
| P3-W3 | `POST /api/weekly-reports/generate` | 单项目/批量生成；幂等；`{projectId?,periodKey?,periodStart?,force?}` |
| P3-W4 | `POST /api/weekly-reports/:id/regenerate` | 重生成；`{reason,expectedRevision}` |
| P3-W5 | `PATCH /api/weekly-reports/:id` | 仅叙事；`{summary,nextPlan,risksNarrative,expectedRevision}` |
| P3-W6 | `POST /api/weekly-reports/:id/publish` | `draft→pending_confirm`；生成确认人 |
| P3-W7 | `POST /api/weekly-reports/:id/confirm` | 本人确认 |
| P3-W8 | `POST /api/weekly-reports/:id/object` | 提异议 |
| P3-W9 | `POST /api/weekly-reports/:id/objections/:objectionId/resolve` | 负责人解决异议 |
| P3-W10 | `POST /api/weekly-reports/:id/lock` | `confirmed→locked` |
| P3-W11 | `POST /api/weekly-reports/:id/reopen` | 重开；`revision+1` |
| P3-W12 | `GET /api/weekly-reports/pending-confirmations` | 待我确认收件箱 |
| P3-W13 | `POST /api/weekly-reports/:id/remind` | 负责人/管理员催办；每天 1 次 |
| P3-W14 | `GET /api/weekly-reports/:id/export?format=md\|csv` | 导出；部门负责人可导出 |

### 7.3 周期配置与运维（3）

| # | 方法/路径 | 说明 |
| --- | --- | --- |
| P3-C1 | `PUT /api/projects/:id/report-cycle` | `{cycle:'weekly'\|'biweekly',anchorDate?,expectedVersion}`；只影响未来周期 |
| P3-C2 | `GET /api/projects/:id/report-periods?count=6` | 周期预览：起止、生成时间、截止、当前状态 |
| P3-C3 | `GET /api/weekly-reports/runs?status=&periodKey=&page=` | 生成运行记录；管理员 |

### 7.4 关键响应

`GET /api/weekly-reports/:id`：

```json
{
  "report": {
    "id": 77, "projectId": 12, "projectCode": "PM-2026-012", "projectName": "客户 360 视图升级",
    "department": { "id": 2, "name": "工控研发部" },
    "periodType": "weekly", "periodKey": "2026-W50", "periodStart": "2026-12-07", "periodEnd": "2026-12-13",
    "revision": 2, "status": "pending_confirm",
    "summary": "本周完成接口联调，UAT 延后 3 天", "nextPlan": "12-20 前完成 UAT",
    "risksNarrative": "测试环境不稳定",
    "narrativeMeta": { "summary": { "source": "human", "updatedBy": "顾行", "updatedAt": "2026-12-14T10:00:00+08:00" } },
    "statsSnapshot": { "progress": { "confirmed": 72, "self": 80 }, "tasks": { "done": 8, "total": 12 }, "acceptance": { "pending": 2 }, "issues": { "open": 6, "p0p1": 1 }, "milestones": { "achieved": 3, "total": 5 } },
    "confirmProgress": { "total": 6, "confirmed": 4, "objected": 1, "pending": 1 },
    "generateDueAt": "2026-12-14T02:00:00+08:00", "confirmDeadlineAt": "2026-12-14T09:00:00+08:00",
    "lockedAt": null
  },
  "items": [
    { "id": 318, "section": "completed", "title": "接口联调完成", "owner": "顾行", "status": "accepted",
      "link": { "type": "task", "id": 41, "label": "接口联调" }, "occurredAt": "2026-12-11" },
    { "id": 319, "section": "delayed", "title": "UAT 通过延后 3 天", "owner": "顾行", "status": "in_progress",
      "link": { "type": "milestone", "id": 3, "label": "UAT 通过" }, "occurredAt": "2026-12-28" }
  ],
  "confirmations": [
    { "userId": 42, "userName": "顾行", "role": "task_assignee", "status": "confirmed", "confirmedAt": "2026-12-14T09:12:00+08:00" },
    { "userId": 51, "userName": "陈晨", "role": "task_assignee", "status": "objected", "objectionId": 9 }
  ],
  "objections": [
    { "id": 9, "itemId": 319, "raisedBy": "陈晨", "reason": "UAT 实际尚未开始", "status": "open", "createdAt": "2026-12-14T10:20:00+08:00" }
  ],
  "capabilities": { "canEditNarrative": true, "canPublish": false, "canRegenerate": true, "canLock": false, "canReopen": false, "canConfirm": false, "canObject": false, "canExport": true },
  "links": { "project": { "id": 12, "code": "PM-2026-012" }, "dailyReports": 9, "milestones": 5 }
}
```

`GET /api/weekly-reports/pending-confirmations`：

```json
{
  "items": [
    { "id": 77, "projectCode": "PM-2026-012", "projectName": "客户 360 视图升级", "periodKey": "2026-W50",
      "status": "pending_confirm", "deadline": "2026-12-14T09:00:00+08:00", "overdue": false,
      "remainingConfirmers": 2, "objections": 1, "href": "/reports/weekly/77" }
  ],
  "summary": { "pending": 3, "overdue": 1, "objected": 1 }
}
```

### 7.5 错误码

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `WEEKLY_PERIOD_INVALID` | 周期键/起止不合法 |
| 400 | `WEEKLY_CYCLE_LOCKED` | 周期已开始后改配置 |
| 403 | `WEEKLY_CONFIRM_FORBIDDEN` | 非确认人 |
| 403 | `DAILY_DEPT_FORBIDDEN` | 部门不在范围 |
| 404 | `WEEKLY_NOT_FOUND` | 不存在/不可见 |
| 409 | `WEEKLY_STATUS_CONFLICT` | 状态不允许该动作 |
| 409 | `WEEKLY_REVISION_CONFLICT` | 版本不匹配 |
| 409 | `WEEKLY_ALREADY_LOCKED` | 锁定后写 |
| 409 | `WEEKLY_OBJECTION_OPEN` | 有未解决异议 |
| 409 | `WEEKLY_NO_CONFIRMERS` | 无确认人（项目无任务/成员） |
| 409 | `WEEKLY_NOT_ALL_CONFIRMED` | 未全员确认却锁定 |
| 409 | `WEEKLY_PERIOD_NOT_CLOSED` | 周期未结束就生成 |
| 422 | `WEEKLY_GENERATION_NO_SOURCE` | 源数据全空且叙事为空，不能发布 |
| 500 | `WEEKLY_GENERATION_FAILED` | 生成异常；`runId` 可重试 |
| 429 | `WEEKLY_REMIND_LIMITED` | 催办频控 |

---

## 8. 权限、通知、审计

### 8.1 权限

| 权限码 | 用途 | 默认授予 |
| --- | --- | --- |
| `daily:viewDept` | 部门日报列表/汇总 | 部门负责人 |
| `daily:export` | 部门日报导出 | 部门负责人 |
| `weekly:view` | 查看周报 | 全部登录用户（按范围） |
| `weekly:viewDept` | 部门周报列表/导出 | 部门负责人 |
| `weekly:manage` | 发布/重生成/锁定/催办 | 项目负责人 |
| `weekly:admin` | 跨项目锁定/重开/运行记录 | `system:audit` 管理员 |

- 数据范围：`project/self` 只能看自己参与的项目；`department/departmentAndSub` 可看本部门（含下级）非草稿周报；`all` 全部。
- 确认/提异议是身份能力，不依赖权限码；非确认人 403。
- 部门负责人不能发布/锁定/重开，只能查看与导出（`weekly:admin` 除外）。
- MCP：Agent 只读周报、只能以本人身份确认；不能发布/锁定/重开（沿用 P1 人工边界）。

### 8.2 通知模板

| key | 触发 | 收件人 |
| --- | --- | --- |
| `weekly.generated` | 生成成功 | 负责人 |
| `weekly.confirm_todo` | 待确认 | 确认人 |
| `weekly.deadline` | 09:00 截止 | 未确认人 |
| `weekly.overdue` | 09:05/14:00 | 未确认人 |
| `weekly.escalated` | 24/48/72h | 负责人/部门负责人/管理员 |
| `weekly.objection_raised` | 异议 | 负责人 + 条目 owner |
| `weekly.objection_resolved` | 异议解决 | 异议人 |
| `weekly.confirmed` | 全员确认 | 负责人 |
| `weekly.locked` | 锁定 | 确认人 + 部门负责人 |
| `weekly.reopened` | 重开 | 确认人 + 部门负责人 |
| `weekly.generation_failed` | 生成失败 | 负责人 + 管理员 |

### 8.3 事件与审计

| 动作 | activity type | 审计 action |
| --- | --- | --- |
| 生成 | `weekly.generated` | `weekly_generate` |
| 重生成 | `weekly.regenerated` | `weekly_regenerate` |
| 发布 | `weekly.published` | `weekly_publish` |
| 确认 | `weekly.confirmed` | `weekly_confirm` |
| 异议 | `weekly.objection` | `weekly_object` |
| 异议解决 | `weekly.objection_resolved` | `weekly_resolve_objection` |
| 锁定 | `weekly.locked` | `weekly_lock` |
| 重开 | `weekly.reopened` | `weekly_reopen` |
| 催办 | `weekly.reminded` | `weekly_remind` |
| 生成失败 | `weekly.generation_failed` | `weekly_generation_failed` |
| 导出 | `weekly.exported` | `weekly_export` |
| 日报部门快照 | `daily.department_snapshot` | `daily_snapshot` |

- 事件带 `projectId/departmentId/reportId/revision`；动态页可按“周报”筛选。
- 审计写 `beforeJson/afterJson`（状态、revision、确认进度）。

---

## 9. 前端

### 9.1 路由与导航

| 页面 | 路由 | 入口 |
| --- | --- | --- |
| 周报列表 | `/reports/weekly` | 日报组二级 |
| 周报详情 | `/reports/weekly/:id` | 列表/收件箱/项目动态 |
| 待我确认 | `/reports/weekly?scope=pending` | 收件箱/工作台（P4） |
| 部门日报 | `/reports?scope=department` | 日报页视图切换 |
| 部门周报 | `/reports/weekly?scope=department` | 周报页视图切换 |

- 日报页保留 `/reports`（旧 `/daily-reports` 301 重定向）。
- 周报页默认“我的项目”；部门负责人多一个“本部门”视图，带范围提示条。
- 项目详情“动态”按类型筛选含周报；交付页不重复放周报。

### 9.2 周报列表

- 页头：周期选择（本周/上周/自定义，按项目周期显示周/双周）、项目筛选、状态筛选、生成状态。
- 列表列：周期、项目、状态、确认进度 `x/y`、异议数、截止/逾期、更新时间。
- 状态徽标：草稿/待确认/已确认/已锁定；逾期红色。
- 空态：本周未生成 → “生成周报”按钮（负责人）；生成中 → skeleton + 进度；失败 → 原因 + 重试。
- 批量：负责人可对多个项目“生成/发布”；部门负责人只读。

### 9.3 周报详情

```
Header（项目 + 周期 + 状态 + 截止 + 操作）
StatsStrip（进度 / 完成 / 延期 / 阻塞 / 验收 / Issue / 里程碑）
Narrative（summary / nextPlan / risks，负责人可编辑，其余只读）
Sections（完成 / 延期 / 阻塞 / 验收 / Issue / 里程碑 / 风险 / 上期结转）
ConfirmPanel（x/y、确认人列表、异议列表、确认/提异议）
History（revision 切换、重开记录）
```

- 条目只读；每条显示来源图标 + `EntityLink`，点击回日报/任务/验收/Issue/里程碑。
- 异议行内展开，负责人可“接受并重生成/驳回并说明”。
- 锁定后所有编辑隐藏，顶部“已落盘”条；有权限者显示“重开”。
- 旧 revision 只读；顶部“查看历史版本”。

### 9.4 确认收件箱

- 行：项目、周期、截止、剩余确认人数、异议数、主按钮“去确认”。
- 逾期排序优先；`objected` 单独分组。
- 详情内确认后即时更新 `x/y`；全部完成弹“已确认，等待锁定”。

### 9.5 三态与规范

- 加载：列表/详情/确认面板独立 `LoadingBlock`；不整页 spinner。
- 空：未生成 / 本期无数据 / 无待确认，三种文案不同。
- 错：生成失败给 `runId`、原因、重试；确认冲突提示刷新。
- 无权限：部门视图 403 → `EmptyState` + 角色说明，不显示数据。
- 新代码 0 处 hex/rgb、0 处 `window.confirm`；危险操作（重开/锁定）走 `DangerConfirm`。
- 周期选择、状态徽标、确认进度条复用全站 token。

---

## 10. 数据迁移与回滚

### 10.1 新增/变更

| 表 | 类型 | 说明 |
| --- | --- | --- |
| `weeklyReports` | 新增 | §4.1 |
| `weeklyReportItems` | 新增 | §4.1 |
| `weeklyReportConfirmations` | 新增 | §4.1 |
| `weeklyReportObjections` | 新增 | §4.1 |
| `weeklyReportRuns` | 新增 | §4.1 |
| `dailyReports` | 增列 | `departmentId,departmentNameSnapshot,submittedSnapshot,lateFlag,makeupForPeriod,revision` |
| `projects` | 增列 | `reportCycle,reportCycleAnchor` |
| `milestoneCheckpoints` | 回填 | `confidence`（P2 遗留） |

索引：见各表；另 `idx_projects_report_cycle (reportCycle, status)`。

### 10.2 迁移顺序

1. 启动备份。
2. 建五表/列/索引。
3. 回填 `dailyReports.departmentId`：作者 `systemUsers.departmentId` → 作者项目成员部门 → NULL 报告。
4. 回填 `submittedSnapshot`：仅 `submitted/reviewed/locked` 日报；`backfilled=true`。
5. 回填 `projects.reportCycle='weekly'`（未配置项目）。
6. 回填 `milestoneCheckpoints.confidence`（§10.4）。
7. 种子 11 个通知模板与默认偏好。
8. 写 `schemaMeta`：`p3.daily=2026.12.p3.daily`、`p3.weekly`、`p3.scheduler`。
9. 失败整体回滚，服务拒绝启动并打印步骤。

### 10.3 开关与回滚

- `PMS_P3_WEEKLY=1|0`：0 时周报接口 404、菜单隐藏、调度停止。
- `PMS_P3_DEPT_DAILY=1|0`：0 时部门日报视图隐藏，`scope=department` 返回 403。
- `PMS_P3_SCHEDULER=1|0`：0 时只允许手动生成。
- 回滚脚本 `scripts/rollback-p3.mjs`：校验 `schemaMeta.p3.*` → 导出周报数据 → 关闭开关 → 保留表/列 → 输出报告。
- 回滚验收：服务可启动；日报原有列表/提交/审阅无 500；周报菜单消失；P2 接口无回归。
- 旧周报表不恢复；历史周报不伪造。

### 10.4 P2 两个小遗留

| # | 项 | 做法 | 验收 |
| --- | --- | --- | --- |
| P2-L1 | 旧里程碑点检 `confidence` 为空 | 一次性回填：`achieved→high`、`on_track→medium`、`at_risk/missed→low`、未知→`medium`；只填空值，不覆盖已有；写审计 `backfill_p2_checkpoint_confidence`；幂等 | 回填后无空值；重复运行更新 0 行；P2 里程碑接口/看板信心字段正常 |
| P2-L2 | 补交上一期成功后的状态提示 | 日报提交响应加 `makeup` 对象（§3.4）；前端 toast + 行内“补交”徽标 7 天 + 周报详情提示条；区分未生成/待确认/已锁定三态 | 补交上一期日报，三态提示正确；周报状态与提示一致；不出现“提交成功但无下文” |

---

## 11. 测试与验收

### 11.1 单元

- 周期计算：周/双周、跨月、跨年 ISO 第 53 周、锚点对齐。
- 生成幂等：同输入 3 次，报告数与条目数不变；`generationKey` 稳定。
- 快照不可变：提交后改日报条目，`submittedSnapshot` 不变。
- 确认 quorum：部分确认、全员确认、异议阻断、异议解决后重新确认。
- 锁定/重开：24h 自动锁定、7 天窗口、revision+1、确认重置、旧版本只读。
- 迟报：锁定前重生成纳入、锁定后不改变。
- 叙事保护：`human` 字段重生成不覆盖；`auto_prefill` 刷新。
- 日期窗口：`periodEnd 23:59:59` 边界、时区固定。

### 11.2 集成

- 调度：02:00 生成、09:00 截止、失败重试 3 次、启动补跑、`running` 僵死抢占。
- 批量：200 项目串行、单项目事务失败不影响其他项目。
- 权限：部门五档、确认人越权 403、部门负责人只读、MCP 只读/本人确认。
- 通知：11 模板、去重、偏好/静默时段、升级链路。
- 审计/事件：生成/发布/确认/异议/锁定/重开全部留痕。
- 回归：P2 154 条 + P1/P1.1 关键用例全通过。

### 11.3 数据与回填

- 日报 `departmentId` 回填率报告；`submittedSnapshot` 可重建。
- 部门汇总与日报列表 `coverage` 一致。
- `milestoneCheckpoints.confidence` 回填幂等。
- 历史周报不回填；手动补生成 12 周内可用。

### 11.4 UI

- 项目负责人 5 分钟内完成 1 份含 1 条异议的周报（生成→改叙事→发布→异议→解决→确认→锁定）。
- 周报条目回溯成功率 100%。
- 部门负责人 3 次点击内看到本部门任一成员日报/周报。
- 生成中/失败/无数据/空/无权限五态齐全。
- 锁定后无编辑入口；重开需原因确认。

### 11.5 P3 完成标准（一句话）

**次周一 02:00 自动生成、09:00 前可确认；项目负责人在 5 分钟内完成 1 份含 1 条异议的周报并落盘；周报条目 100% 可回溯到日报/任务/验收/Issue/里程碑；部门负责人 3 次点击内查看本部门全员日报与周报；生成幂等、失败可重试、全程留痕。**

硬指标：

- [ ] 自动生成成功率 ≥99%（失败可见、可重试、可补跑）。
- [ ] 确认人覆盖 100%（截止时全部叶子任务责任人）。
- [ ] 锁定后 0 可写入口；重开 100% 留原因。
- [ ] 周报条目来源链接有效率 100%。
- [ ] 部门日报/周报范围与 P2 看板一致，越权 0。
- [ ] P2 154 条回归 0 失败；P3 新增用例全通过。

---

## 12. 待拍板

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | 确认人范围 | A 截止时全部叶子任务责任人；B 仅本期有产出的责任人；C 全体项目成员 | **A**：与“任务责任人全员确认”一致；B 会漏掉未更新但仍在推进的人 |
| Q2 | `confirmed` 与 `locked` 是否分开 | A 分开，24h 自动锁定；B 确认即锁定 | **A**：留出负责人复核叙事与异议处理窗口 |
| Q3 | 部门负责人能否看周报草稿 | A 只看非草稿；B 全部 | **A**：草稿是工作稿，避免误读 |
| Q4 | 迟报是否自动重生成 | A 仅负责人手动触发；B 系统自动 | **A**：重生成会重置确认，需人判断 |
| Q5 | 锁定后补交日报如何处理 | A 不改变已锁定周报，进下一期“上期结转”；B 自动开新 revision | **A**：落盘不可变；B 会让锁定失去意义 |
| Q6 | 双周锚点 | A `2027-01-04` 起 14 天；B 自然月双周 | **A**：与 P2 点检锚点一致 |
| Q7 | 历史期补生成窗口 | A 最近 12 周；B 不限；C 不允许 | **A**：够用且可控 |
| Q8 | 叙事编辑权 | A 仅负责人；B 负责人 + 确认人 | **A**：确认人通过异议表达，避免多人并发改稿 |
| Q9 | 异议被驳回后是否仍需确认 | A 需要；B 视为已确认 | **A**：确认是个人事实核对，不能被代替 |
| Q10 | 超过 50 名确认人 | A 告警但继续逐一确认；B 自动改为负责人 + 组长确认 | **A**：不改变“全员”语义；B 作为后续优化 |

---

## 附录 A：接口清单（21）

| 组 | 数量 | 编号 |
| --- | --- | --- |
| 日报 | 4（2 新 + 2 变更） | P3-D1–D4 |
| 周报 | 14 新 | P3-W1–W14 |
| 周期/运维 | 3 新 | P3-C1–C3 |

另有 5 个日报既有接口字段扩展：创建、更新、提交、催报、项目日报；响应增 `department/submittedSnapshot/makeup`，不改变原字段。

## 附录 B：`PMS_P3_*` 开关

| 开关 | 默认 | 0 时行为 |
| --- | --- | --- |
| `PMS_P3_WEEKLY` | 1 | 周报接口 404、菜单隐藏、调度停止 |
| `PMS_P3_DEPT_DAILY` | 1 | 部门日报视图隐藏，`scope=department` 403 |
| `PMS_P3_SCHEDULER` | 1 | 停自动生成/提醒/锁定，仅手动生成 |

## 附录 C：周报状态与权限矩阵

| 动作 | 确认人 | 负责人 | 部门负责人 | 管理员 |
| --- | --- | --- | --- | --- |
| 查看 | 本人项目 | 本项目 | 本部门非草稿 | 全部 |
| 编辑叙事 | — | ✓ | — | — |
| 生成/重生成 | — | ✓ | — | ✓ |
| 发布 | — | ✓ | — | ✓ |
| 确认/异议 | ✓ | 若为确认人 | — | — |
| 解决异议 | — | ✓ | — | ✓ |
| 锁定 | — | ✓ | — | ✓ |
| 重开 | — | 7 天内 | — | ✓ |
| 导出 | — | ✓ | ✓ | ✓ |
| 运行记录 | — | — | — | ✓ |
