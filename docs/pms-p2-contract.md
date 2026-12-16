# PMS P2 项目管理深化 + 部门看板 + 可追溯链路契约

> 版本：v1.1（2026-12-16）。P2 已三方验收通过；本轮仅回写验收口径，不改代码。
> 配套：[department-board.md](./department-board.md)（部门指标、下钻、双周点检、导出）、[traceability.md](./traceability.md)（关系模型、links 解析、回填）。
> 依赖：P0 会话/部门/`dataScope`；P1 审批引擎、`projectMembers`、`activityEvents`、令牌与审计；P1.1 项目列表/看板契约。
> 范围：项目状态机与统一 transition、里程碑、项目周状态、部门双周点检、部门看板、可追溯链路、项目详情四页签、列表/详情统一口径、P1 六项遗留。
> 不在本轮：周报自动生成与确认（P3）、四象限工作台（P4）、上位机升级通道/设备（P5）、Agent 工作区（P2.5）。

---

## 0. 一页结论

P2 把项目从「一张详情大页 + 前端拼历程」升级为**可执行的状态机 + 可校验的里程碑 + 可追溯的事件链**：

- **状态机**：`planning / in_progress / on_hold / aborted / completed` 五态不变；新增统一 `POST /api/projects/:id/transition`，把散在 5 处的状态判断收成一个动作表。暂停/恢复直达；周期/结构走 `projectChange`；结项/中止/重启走新增 `projectClose`；启动确认仍是确认流程，不是审批。
- **里程碑**：由一级任务派生，进度只读计算，不进项目百分比；达成需“关联任务全部验收 + 负责人点检”。唯一键防重复，点检追加不覆盖。
- **点检**：项目负责人每周一句话状态；部门负责人每双周按项目记录快照。快照由服务端生成，客户不能改数；逾期进看板与工作台。
- **部门看板**：`/board` 一页给部门指标、泳道、下钻抽屉；所有数字与列表/详情同源，支持导出。
- **链路**：`projectRequirements` 成为需求↔项目唯一关系表；Issue 增 `requirementId/taskId/softwareVersionId`；统一 `GET /api/entities/:type/:id/links` 支撑 `EntityLink` 与 `TraceBreadcrumb`。
- **详情**：五页签收敛为四页签（概览/任务/交付/动态），旧 `?tab=` 永久重定向；首屏给结论与下一步。
- **口径**：列表、看板、详情、下钻共用 `ProjectSummary` 服务端聚合；删除逐项目 `computeProjectHealth` 的 N+1。
- **P1 遗留**：审批流保存前校验定位节点为 P2 第一个 PR；DirtyBar/矩阵 diff、后退拦截、账号双口径、行内 Select 高度、菜单图标收敛同批关闭。

**接口总量：30 个新增/变更接口（29 新增 + 1 契约变更）**，另有 8 个既有接口做字段扩展。主契约 17、部门看板 6、可追溯 6、审批校验 1；错误码见 §11.3，事件见附录 B。

**验收状态（2026-12-16）**：架构师 0 阻塞、UI/UX 5/5、测试 154/154；契约冻结，作为 P3 输入。SQL 预算按 §12.5 裁定为“装载层 ≤10 + 整请求列表 ≤40/看板 ≤50/详情 ≤80”。

---

## 1. 现状与改造边界

| 现状 | 位置 | 问题 | P2 处理 |
| --- | --- | --- | --- |
| 状态枚举与允许迁移 | [project-lifecycle.js](../server/project-lifecycle.js#L15-L21) | 只有 `planning→in_progress→{on_hold,aborted,completed}`；无 `restart` | 补 `aborted→planning`；所有动作收口到 transition |
| 状态判断散在 5 处 | [project-lifecycle.js](../server/project-lifecycle.js#L140-L149)、[project-change.js](../server/project-change.js#L100-L113)、[change-guard.js](../server/change-guard.js#L85-L116)、[index.js](../server/index.js#L4743-L4756) | 页面、变更、启动、审批各判一套，文案与准入不一致 | 单一 `projectStateMachine` + `prepareTransition()` |
| `POST /api/projects/:id/status` 直接 405 | [index.js](../server/index.js#L5079-L5084) | 前端只能拼“发起变更”；暂停/恢复也被迫走审批 | 新 transition 取代；旧路径保留 410 提示 |
| 暂停/恢复走变更审批 | [project-change.js](../server/project-change.js#L101-L106) | 恢复已不评审，暂停仍要评审，口径分裂 | 暂停/恢复直达并留痕；不生成变更单 |
| 周期/结构变更 | [project-change.js](../server/project-change.js#L37-L44)、[project-change.js](../server/project-change.js#L326-L476) | 已有 item 类型与审批，但入口与状态机脱节 | 统一由 transition 的 `change_period/change_structure` 创建 `projectChange` |
| 无里程碑表 | — | 健康度只有“预计延期”指标（[health.js](../server/health.js#L534-L564)），无里程碑实体、无点检 | 新增 `projectMilestones/milestoneCheckpoints` + `tasks.milestoneId` |
| `checkins` 被复用 | [db.js](../server/db.js#L158-L166)、[index.js](../server/index.js#L661-L676) | 任务进度流水当项目活动流；无部门点检 | 保留 `checkins` 原义；新增 `managementCheckins` 与 `activityEvents` |
| 详情 5 页签 | [ProjectDetail.tsx](../src/pages/ProjectDetail.tsx#L117-L125) | 概览 + 文档 + 历程 + 日报碎片化；1440 宽约 3790px | 四页签；概览首屏结论 + 下一步 |
| 项目历程前端拼 | [ProjectDetail.tsx](../src/pages/ProjectDetail.tsx#L1878-L2111) | 大量“操作人未留痕”；启动/验收/版本/点检缺失 | 服务端 `activityEvents`；历史回填见 traceability |
| 列表逐项目算健康 | [index.js](../server/index.js#L3035-L3062) | `projectWithContext` 内 `computeProjectHealth`，N+1 | 批量聚合 `ProjectSummary`；健康纯函数批算 |
| 详情返回全量 | [index.js](../server/index.js#L3578-L3650) | 一次返回任务树、Issue、版本、文档、日报，包体大 | 头 + 四页签按需；`?full=1` 保留一迭代 |
| Issue 无链路字段 | [db.js](../server/db.js#L209-L225) | 详情显示“关联需求：未记录” | 增 3 列；详情与列表显示可点链路 |
| 需求↔项目只有单列 | [db.js](../server/db.js#L107-L121)、[project-lifecycle.js](../server/project-lifecycle.js#L708-L757) | `requirementId + mergedRequirementIds` 无法双向查询 | `projectRequirements` 关系表；旧列双写一迭代 |

**不改**：任务双进度、确认 90% 封顶（[work-progress.js](../server/work-progress.js#L144-L150)）、BAC 加权（[work-progress.js](../server/work-progress.js#L154-L181)）、EVM、启动确认、基线锁定、验收即 100%、日报唯一人工来源。P2 只增加“读模型与状态编排”，不重写算法。

---

## 2. 核心决策

| # | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D1 | 状态动作统一走 `POST /:id/transition`，返回 `mode=direct\|approval` | 前端只渲染服务端给的 actions；准入与文案唯一 | 旧 `/status` 410；`/changes` 变门面 |
| D2 | 暂停/恢复直达；结项/中止/重启走新增 `projectClose`；周期/结构走 `projectChange` | 三类动作的审批人不同；暂停不该占用变更单 | P1 流程配置新增 1 个 flowKey |
| D3 | 启动确认不是审批，`start` 只发起确认 | 保持现有责任人逐一确认语义 | `start` 不创建 approval |
| D4 | 里程碑由一级任务默认派生，只读名字/日期；可关闭派生 | 避免手工维护两套；防止里程碑与任务漂移 | `source=derived/manual` |
| D5 | 里程碑进度只读计算，不进入项目进度与 EVM | 防止双计权 | 只进健康、看板、概览 |
| D6 | 达成 = 关联叶子全部验收 + 负责人点检 `achieved` | 完成必须有证据与人工确认 | 缺一 409 |
| D7 | 点检与周状态都是快照，追加/版本化，服务端生成指标 | 历史可解释，客户不能改数 | 快照字段只读 |
| D8 | 项目周状态是“叙事”，不覆盖健康分 | 避免人工改判污染健康度 | `narrativeState` 与 `health` 并列 |
| D9 | 列表/看板/详情/下钻共用 `ProjectSummary`；健康批算 | 0 差异是验收硬指标 | 请求级批量加载，无跨请求缓存 |
| D10 | `GET /api/projects/:id` 瘦身为头 + summary；`?full=1` 保留一迭代 | 详情包体与首屏时间 | 前端四页签按需拉取 |
| D11 | `projectRequirements` 为唯一关系源，旧列双写一迭代 | 支持一需求多项目、合并立项双向查 | 回填 + 对账报告 |
| D12 | links 用注册表解析，不建通用边表 | 关系类型有限且各有权限语义 | 新增关系只加 resolver |
| D13 | 历史里程碑不回填，提供“从任务生成”按钮 | 历史项目结构质量参差，自动生成会制造噪音 | 只回填关系与事件 |
| D14 | Issue 的 `requirementId` 仅在项目唯一需求时回填 | 多需求项目无法判断归属 | 其余留空，UI 提示“去关联” |
| D15 | 部门看板只读；点检不改项目/任务数据 | 防止部门负责人成为“远程改进度” | 点检写快照 + 事件 |

---

## 3. 项目状态机与统一 transition

### 3.1 状态与动作总表

状态不变：`planning / in_progress / on_hold / aborted / completed`。`subState` 继续由启动确认与在途变更派生（[project-lifecycle.js](../server/project-lifecycle.js#L44-L106)）。

| 当前 | action | 目标 | 模式 | 审批 flowKey | 说明 |
| --- | --- | --- | --- | --- | --- |
| `planning` | `start` | `in_progress`（启动确认中） | direct | — | 走启动确认；全部确认后转 `running` |
| `planning` | `abort` | `aborted` | approval | `projectClose` | 立项后未启动也可中止 |
| `planning` | `change_period` / `change_structure` | 不变 | direct | — | 未锁定，走现有 PATCH/任务接口；transition 返回 `PROJECT_NOT_LOCKED` 指路 |
| `in_progress` | `pause` | `on_hold` | direct | — | 原因必填；启动确认中禁止 |
| `in_progress` | `complete` | `completed` | approval | `projectClose` | 结项检查通过才可提交 |
| `in_progress` | `abort` | `aborted` | approval | `projectClose` | 级联见 §3.6 |
| `in_progress` | `change_period` / `change_structure` | 不变 | approval | `projectChange` | 已锁基线，必须审批 |
| `on_hold` | `resume` | `in_progress` | direct | — | 有在途审批时 409 |
| `on_hold` | `complete` | `completed` | approval | `projectClose` | 同上 |
| `on_hold` | `abort` | `aborted` | approval | `projectClose` | — |
| `on_hold` | `change_period` / `change_structure` | 不变 | approval | `projectChange` | — |
| `completed` | — | — | — | — | 只能归档；重启视为新立项 |
| `aborted` | `restart` | `planning` | approval | `projectClose` | 保留任务与周期，解锁基线 |
| `aborted` | `archive` | — | — | — | P1.1 批量归档，不在 transition |

动作枚举固定 8 个：`start / pause / resume / complete / abort / restart / change_period / change_structure`。

### 3.2 准入与出口

| action | 准入（全部满足） | 成功出口 | 典型错误 |
| --- | --- | --- | --- |
| `start` | `planning`；无在途启动确认；`launchCheck.ok`（日期齐全、≥1 任务、责任人存在、叶子日期不越界）；负责人或 `project:settings` | 创建新一轮启动确认；项目 `in_progress`；`subState=startup_confirming` | 409 `STARTUP_IN_PROGRESS`、`LAUNCH_CHECK_FAILED` |
| `pause` | `in_progress`；`subState != startup_confirming`；无在途 `projectClose`；`reason` 5–200 字；负责人或 `project:settings` | `on_hold`；写 `pauseReason/pausedAt`；停止逾期提醒 | 409 `PROJECT_STATE_CONFLICT`、`APPROVAL_IN_PROGRESS` |
| `resume` | `on_hold`；无在途 `projectChange/projectClose`；负责人或 `project:settings` | `in_progress`；`subState` 重新派生；恢复提醒 | 409 `APPROVAL_IN_PROGRESS` |
| `complete` | `in_progress/on_hold`；全部叶子任务确认进度 100%；无 `pending` 验收；无在途 `projectChange/projectClose`；`close-check` 无 error | 创建 `projectClose` 实例；通过后写 `completed` | 409 `CLOSE_CHECK_FAILED`、`ACCEPTANCE_PENDING` |
| `abort` | `planning/in_progress/on_hold`；`reason` 必填 5–300 字；无在途 `projectClose` | 创建 `projectClose`；通过后 `aborted` + 级联 | 409 `PROJECT_STATE_CONFLICT` |
| `restart` | `aborted`；`reason` 必填；无在途 `projectClose` | 创建 `projectClose`；通过后 `planning`，清基线锁 | 409 `PROJECT_STATE_CONFLICT` |
| `change_period` | `in_progress/on_hold`；新周期覆盖全部任务日期；无在途 `projectChange`；负责人或 `project:settings` | 创建 `projectChange`（item `project_period`） | 409 `CHANGE_IN_PROGRESS`、`INVALID_DATE_RANGE` |
| `change_structure` | `in_progress/on_hold`；items 1–50；任务属于本项目；无在途 `projectChange` | 创建 `projectChange`（`task_add/update/delete`、`project_owner`） | 409 `CHANGE_IN_PROGRESS`、`INVALID_CHANGE_ITEM` |

补充规则：

- `planning` 直接改任务/周期沿用现有接口；transition 返回 409 `PROJECT_NOT_LOCKED`，body 带 `directEdit` 指路。
- `on_hold` 期间任务仍可更新，但不计入部门看板“按期率”分母，逾期提醒静音；恢复后重新计算。
- `completed/aborted` 为终态，`assertProjectWritable` 继续拦截写操作（[project-change.js](../server/project-change.js#L88-L94)）。

### 3.3 `POST /api/projects/:id/transition`

请求：

```json
{
  "action": "complete",
  "reason": "全部任务验收通过，交付物已归档",
  "expectedStatus": "in_progress",
  "expectedVersion": 12,
  "payload": {}
}
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `action` | enum | 是 | §3.1 八动作 |
| `reason` | string | 视动作 | `pause/abort/restart` 必填；`complete` 可空 |
| `expectedStatus` | string | 否 | 与当前不一致 → 409 `PROJECT_STATE_CONFLICT` |
| `expectedVersion` | number | 否 | 乐观锁；不一致 → 409 `PROJECT_VERSION_CONFLICT` |
| `payload` | object | 视动作 | `change_period` 传 `{startDate,endDate}`；`change_structure` 传 `{items}`；`start` 可传 `{dryRun}` |

响应 `200`（direct）或 `202`（approval）：

```json
{
  "mode": "approval",
  "action": "complete",
  "project": { "id": 12, "code": "PM-2026-012", "status": "in_progress", "subState": "running", "version": 13 },
  "approval": { "id": 501, "flowKey": "projectClose", "status": "running", "currentNode": "dept_review", "version": 1, "href": "/approvals/501" },
  "effects": [],
  "warnings": ["里程碑「UAT 通过」未达成"],
  "nextActions": [],
  "version": 13
}
```

- `direct`：`approval=null`，`effects` 列实际写入（如“项目进入启动确认，待确认 4 人”）。
- `approval`：业务状态不变，直到审批适配器在终态写回；前端跳审批抽屉或原地刷新 actions。
- `Idempotency-Key` 对 approval 类动作必填；同键重复返回同一 `approval.id`。direct 类动作按目标态幂等。
- 所有动作写 `systemAuditLogs`（action=`project_transition`）与 `activityEvents`（`project.transition` / `project.paused` / `project.resumed` / `project.closed` / `project.aborted` / `project.restarted`），同一事务。

### 3.4 `GET /api/projects/:id/transitions`

返回当前可用动作、准入原因与下一步，供页面直接渲染，不要求前端复刻规则。

```json
{
  "status": "in_progress",
  "subState": "running",
  "version": 12,
  "actions": [
    { "action": "pause", "label": "暂停项目", "targetStatus": "on_hold", "mode": "direct", "enabled": true,
      "requiredPermissions": ["project:settings"], "confirm": { "title": "暂停项目", "body": "暂停后任务可继续更新，但不再计入部门按期率", "danger": false } },
    { "action": "complete", "label": "申请结项", "targetStatus": "completed", "mode": "approval", "enabled": false,
      "reason": "还有 2 个任务未验收", "blockers": [{ "code": "ACCEPTANCE_PENDING", "count": 2 }],
      "approval": { "flowKey": "projectClose", "estimatedNodes": 2 } }
  ],
  "blockers": [{ "code": "ACCEPTANCE_PENDING", "label": "待验收任务", "count": 2, "href": "?tab=delivery" }],
  "warnings": [{ "code": "MILESTONE_UNMET", "label": "里程碑未达成", "count": 1, "href": "?tab=tasks&view=milestone" }],
  "nextActions": [
    { "key": "acceptance", "label": "验收 2 个任务", "href": "?tab=delivery", "tone": "warning" }
  ],
  "capabilities": {
    "view": true, "editSettings": true, "editPlan": false, "manageTasks": true, "manageMilestones": true,
    "start": false, "pause": true, "resume": false, "complete": false, "abort": true, "restart": false,
    "changePeriod": true, "changeStructure": true, "recordStatus": true, "archive": false
  }
}
```

`nextActions` 最多 3 条，排序：阻塞类（验收/启动确认/审批）→ 里程碑点检/状态更新 → 常规维护。

### 3.5 审批引擎绑定

| 业务 | flowKey | bizType / bizId | 适配器写回 |
| --- | --- | --- | --- |
| 结项 | `projectClose`（P2 新增） | `projectClose` / `projects.id` | `status=completed`、`completedAt`、需求完成同步、版本提示 |
| 中止 | `projectClose` | `projectClose` / `projects.id`（payload `kind=abort`） | `status=aborted`、级联取消 |
| 重启 | `projectClose` | `projectClose` / `projects.id`（payload `kind=restart`） | `status=planning`、清基线锁 |
| 周期/结构 | `projectChange`（P1 已有） | `projectChange` / `projectChanges.id` | `applyChangeItems()` 现有逻辑 |
| 启动 | — | 不走审批 | 启动确认完成 → `performProjectLaunch()` |

约束：

- `projectClose` 定义默认 2 节点：`owner_submit`（通知节点）→ `dept_review`（部门负责人）→ `pm_review`（`project:settings` 或指定人）。可在系统管理调整；`allowSelfApprove=0`。
- 一条项目同一时间最多一个 `running` 的 `projectClose`；与 `projectChange` 互斥（`APPROVAL_IN_PROGRESS`）。
- 适配器在引擎事务内执行；`applyChangeItems` 抛错则整个审批动作回滚。
- 在途旧 `projectChange`（`project_status` item）继续生效；P2 只停止新入口，不迁移在途实例。

### 3.6 副作用与级联

| 动作 | 通过后必须做 |
| --- | --- |
| `pause` | `pausedAt/pauseReason`；取消未发出的逾期提醒；事件 `project.paused` |
| `resume` | 清 `pausedAt/pauseReason`；重算健康与逾期；事件 `project.resumed` |
| `complete` | 取消同项目其他 `running` 审批；`taskAcceptances` 不应有 pending；同步需求完成（沿用 [project-lifecycle.js](../server/project-lifecycle.js#L708-L757)）；无版本时发发布提示；事件 `project.closed` |
| `abort` | 取消在途启动确认（`cancelled`）；取消其他 `running` 审批；`pending` 验收置 `cancelled` 并留原因；Issue 保持打开；需求保持 `converted`；通知负责人/成员/部门负责人；事件 `project.aborted` |
| `restart` | `status=planning`；`baselineLockedAt/baselineFinishDate/baselineBacHours` 清空（历史基线保留在事件 `payload.baseline`）；任务/周期保留；必须重新发起启动确认；事件 `project.restarted` |

### 3.7 并发与权限

- 动作在 `BEGIN IMMEDIATE` 内完成“校验 → 写状态/创建审批 → 写审计/事件”。
- `projects.status` 更新带 `WHERE id=? AND status=?`，影响行数 0 → 409 `PROJECT_STATE_CONFLICT`。
- 权限：`start/pause/resume/complete/abort/restart/change_*` 需负责人或 `project:settings`；`abort` 额外允许部门负责人（`dataScope∈{department,departmentAndSub,all}` 且项目属于其部门）。
- 令牌：`projects:write` 可调用 direct 动作；approval 类动作仅会话（人工审批原则），令牌调用 403 `TOKEN_NOT_ALLOWED`。

---

## 4. 里程碑

### 4.1 `projectMilestones`

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `id` | INTEGER PK | — | — |
| `projectId` | INTEGER | — | FK `projects(id)` CASCADE |
| `name` | TEXT | — | 2–60 字 |
| `description` | TEXT | `''` | ≤500 |
| `dueDate` | TEXT | — | 计划日期 |
| `baselineDate` | TEXT | — | 创建时计划，用于延期判断 |
| `actualDate` | TEXT NULL | — | 达成日期 |
| `status` | TEXT | `planned` | `planned/in_progress/achieved/missed/cancelled` |
| `source` | TEXT | `manual` | `manual/derived` |
| `derivedTaskId` | INTEGER NULL | — | 派生来源一级任务 |
| `owner` | TEXT | `''` | 负责人 |
| `weight` | REAL | 0 | 权重，默认一级任务 BAC |
| `confidence` | TEXT | `medium` | `high/medium/low` |
| `sortOrder` | INTEGER | 0 | — |
| `achievedAt` / `achievedBy` | TEXT NULL | — | 点检达成留痕 |
| `note` | TEXT | `''` | — |
| `createdAt` / `updatedAt` | TEXT | — | — |

索引与唯一键：

- `ux_milestones_project_name (projectId, name)`
- `ux_milestones_project_task (projectId, derivedTaskId) WHERE derivedTaskId IS NOT NULL`
- `idx_milestones_project_due (projectId, dueDate, status)`
- `idx_milestones_project_status (projectId, status, sortOrder)`

`tasks` 增列 `milestoneId INTEGER NULL REFERENCES projectMilestones(id) ON DELETE SET NULL`，索引 `idx_tasks_milestone (milestoneId)`。

### 4.2 派生规则

1. **一级任务即里程碑**：`parentId IS NULL` 的任务在项目首次 `start` 或调用 `POST /milestones/derive` 时生成 `source=derived` 行；`name=task.title`、`dueDate=task.dueDate`、`baselineDate=dueDate`、`owner=首个责任人`、`weight=task BAC`。
2. **叶子归属**：叶子任务通过 `tasks.milestoneId` 显式归属；为空时读取“最近的一级祖先”的派生里程碑，不写库。
3. **同步**：派生里程碑的 `name/dueDate` 跟随任务（任务改名/改期在审批通过后同步）；`owner/weight/confidence/note` 可独立编辑。PATCH 改 `name/dueDate` → 409 `MILESTONE_DERIVED_READONLY`。
4. **删除**：派生任务删除 → 无点检记录的派生里程碑删除；有点检/已达成 → `cancelled` 保留。
5. **手工里程碑**：`source=manual`，可自由命名/改期；任务通过 `tasks.milestoneId` 挂入，一个任务只能属于一个里程碑。
6. **幂等**：`derive` 按 `(projectId, derivedTaskId)` upsert；已达成/已取消的不重建。

### 4.3 进度与达成口径

| 指标 | 公式 | 说明 |
| --- | --- | --- |
| 里程碑进度 | `Σ(叶子.bacHours × 叶子.confirmedProgress) / Σ bacHours`；BAC 全 0 时用 `estimateDays` | 只读；不进入项目进度 |
| 达成率 | `已验收叶子数 / 关联叶子数` | 概览与看板展示 |
| 状态派生 | `achieved` 冻结；`missed` = `dueDate < today` 且未达成；`in_progress` = 有进度或已到今天；否则 `planned` | 每次读取计算 |
| 达成条件 | 关联叶子全部验收（确认 100%）且存在 `result=achieved` 的点检 | 缺一 409 `MILESTONE_NOT_READY` |
| 延期天数 | `today - dueDate`（工作日） | 进健康度“里程碑”维度 |

- 项目总进度仍由叶子任务 BAC 加权（[work-progress.js](../server/work-progress.js#L154-L181)）；生成里程碑前后必须相等，作为回归断言。
- 结项检查把 `missed` 与“到期 7 天内未点检”的里程碑列为 warning；不阻断自动完成，但阻断手工结项审批提交？**不阻断**，由审批人判断；只在 `close-check` 返回 warning。

### 4.4 接口

| # | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| B1 | `GET /api/projects/:id/milestones` | 项目可见 | 列表含计算进度、叶子统计、最近点检、`checkinDue` |
| B2 | `POST /api/projects/:id/milestones` | 负责人/`project:settings` | 手工新建；`planned/in_progress/on_hold` 可建 |
| B3 | `PATCH /api/projects/:id/milestones/:milestoneId` | 同上 | 改 owner/weight/confidence/note；derived 的名字/日期只读 |
| B4 | `DELETE /api/projects/:id/milestones/:milestoneId` | 同上 | 无点检硬删；有记录或已达成 → `cancelled` |
| B5 | `POST /api/projects/:id/milestones/:milestoneId/checkpoints` | 负责人/`project:settings`/部门负责人（只读部门点检不写里程碑） | 里程碑点检；append-only |
| B6 | `GET /api/projects/:id/milestones/:milestoneId/checkpoints` | 项目可见 | 分页历史 |
| B7 | `POST /api/projects/:id/milestones/derive` | 负责人/`project:settings` | 从一级任务生成/修复派生里程碑；幂等 |

`GET /milestones` 响应：

```json
{
  "items": [
    { "id": 3, "name": "UAT 通过", "status": "in_progress", "source": "derived", "derivedTaskId": 41,
      "dueDate": "2027-02-15", "baselineDate": "2027-02-15", "owner": "顾行", "confidence": "medium",
      "progress": 68, "leafCount": 5, "acceptedCount": 3,
      "lastCheckpoint": { "checkDate": "2026-12-14", "result": "on_track", "confidence": "medium", "actor": "顾行" },
      "checkinDue": "2026-12-28", "nextAction": "12-28 前点检" }
  ],
  "summary": { "total": 4, "achieved": 1, "missed": 0, "dueSoon": 1, "nextDueDate": "2026-12-28" }
}
```

`milestoneCheckpoints`：

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `milestoneId` / `projectId` | INTEGER | FK CASCADE |
| `checkDate` | TEXT | 点检日 |
| `result` | TEXT | `on_track/at_risk/achieved/missed` |
| `confidence` | TEXT | `high/medium/low` |
| `progressSnapshot` | REAL | 服务端写入 |
| `note` | TEXT | 结论 |
| `actions` | TEXT | 行动项 |
| `actor` / `actorId` | TEXT/INTEGER | 点检人 |
| `source` | TEXT | `project_owner/department_manager/system` |
| `createdAt` | TEXT | — |

唯一键 `ux_checkpoints_milestone_date_actor (milestoneId, checkDate, actor)`；不可改、不可删（仅管理员可逻辑作废，写审计）。

---

## 5. 项目周状态与部门双周点检

### 5.1 `projectStatusUpdates`（项目负责人，每周一次）

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `projectId` | INTEGER | FK CASCADE |
| `periodStart` / `periodEnd` | TEXT | 周一/周日 |
| `state` | TEXT | `on_track/at_risk/off_track` |
| `summary` | TEXT | 一句话，10–200 字，必填 |
| `risks` / `nextSteps` | TEXT | 各 ≤500 |
| `healthSource` | TEXT | `auto/manual`（仅标注，不改健康分） |
| `narrativeState` | TEXT | 与健康分并列展示 |
| `actor` / `actorId` | TEXT/INTEGER | — |
| `revision` | INTEGER | 同周期内更新 +1 |
| `createdAt` / `updatedAt` | TEXT | — |

- 唯一键 `ux_status_updates_project_period (projectId, periodStart)`；更新为覆盖同一行 + `revision+1`，每次写 `activityEvents` 的 `project.status_update`（含 before/after）。
- 周期：周一 00:00–周日 24:00；期望周五 18:00 前更新；周一 09:00 未更新 → `statusUpdateDue=true`，进看板与工作台（P4 消费）。
- 权限：负责人、`projectMembers.role=manager`、`project:settings`；部门负责人只读。
- 不强制：未更新不阻断任何状态迁移，但结项审批页显示“最近周状态缺失”。

### 5.2 `managementCheckins`（部门负责人，每双周）

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `departmentId` / `projectId` | INTEGER | FK；项目必须属于该部门 |
| `periodStart` / `periodEnd` | TEXT | 双周区间 |
| `cycle` | TEXT | 固定 `biweekly` |
| `revision` | INTEGER | 同周期修正 +1，追加不覆盖 |
| `conclusion` | TEXT | `on_track/at_risk/off_track` |
| `progressSnapshot` | TEXT(JSON) | `{confirmed,self,expected,taskDone,taskTotal,projectVersion}` |
| `healthSnapshot` | TEXT(JSON) | `{score,level,reasons,source}` |
| `milestoneSnapshot` | TEXT(JSON) | `{total,achieved,missed,nextDueDate,confidence}` |
| `issueSnapshot` | TEXT(JSON) | `{open,blocking,overdue}` |
| `risks` / `actions` / `nextSteps` | TEXT | 各 ≤800 |
| `note` | TEXT | ≤500 |
| `checkinBy` / `checkinById` | TEXT/INTEGER | 点检人 |
| `createdAt` | TEXT | — |

- 唯一键 `ux_checkins_dept_project_period_rev (departmentId, projectId, periodStart, revision)`；索引 `idx_checkins_dept_period (departmentId, periodStart)`、`idx_checkins_project (projectId, periodStart DESC)`。
- 快照只读：请求只传 `conclusion/risks/actions/nextSteps/note/expectedVersion`；服务端计算三个 snapshot。`expectedVersion` 与当前项目版本不一致 → 409 `CHECKIN_SNAPSHOT_STALE`，返回最新快照。
- 周期锚点：`managementCheckinAnchorDate=2027-01-04`（周一），`managementCheckinCycleDays=14`，宽限 `managementCheckinGraceDays=3`；`periodStart = anchor + 14×n`，服务端计算，客户端不能传。
- `checkinDue`：当前周期 `periodEnd + 宽限`；`overdue`：`today > due` 且无本周期记录。
- 提醒：每日 09:00 扫描，给部门负责人 + 项目负责人发站内通知，写 `management_checkin.due/overdue` 事件；按 `(departmentId, projectId, periodStart)` 去重，每周期最多 2 次（到期、逾期）。
- 权限：`dataScope∈{department,departmentAndSub,all}` + 部门负责人或 `board:view`；只能点检本部门（含下级）项目；点检不改项目/任务/进度。

### 5.3 接口

| # | 方法/路径 | 说明 |
| --- | --- | --- |
| A9 | `POST /api/projects/:id/status-updates` | upsert 本周一句话状态；返回最新与 `revision` |
| A10 | `GET /api/projects/:id/status-updates?scope=latest\|history&page=&size=` | 最新 + 历史 |
| C4 | `POST /api/management-checkins` | 创建双周点检（快照服务端生成） |
| C5 | `GET /api/management-checkins?departmentId=&projectId=&periodStart=&status=` | 点检历史/清单 |

详见 [department-board.md](./department-board.md) §5。

---

## 6. 项目详情四页签

### 6.1 页签与 URL

| 页签 | key | 内容 | 数据接口 |
| --- | --- | --- | --- |
| 概览 | `overview`（默认） | 结论、下一步、4 读数、今日待办、最近动态、折叠的进度/EVM、资源与风险 | `GET /:id` + `GET /:id/overview` |
| 任务 | `tasks` | 列表/看板/里程碑三视图、行内编辑、任务抽屉、里程碑抽屉 | `GET /:id/tasks?view=` |
| 交付 | `delivery` | 验收收件箱、文档、版本 | `GET /:id/delivery` |
| 动态 | `activity` | 统一事件流、类型筛选、日报二级视图、只看本链路 | `GET /:id/activity?view=` |

- 页签进 URL：`?tab=overview|tasks|delivery|activity`；切页签 `replace`，进详情 `push`；刷新/前进后退还原。
- 永久重定向：
  - `?tab=documents`（含 `section`）→ `?tab=delivery&section=documents`
  - `?tab=journey` → `?tab=activity`
  - `?tab=daily` → `?tab=activity&view=daily`
  - `?tab=changes` → `?tab=activity&types=change`
  - 未知 `tab` → `overview`，不报错。
- 页签吸顶；切换保留头部与标题卡，只替换内容区；不整页 spinner。

### 6.2 概览

顺序固定（自上而下）：

1. **结论条**：一句定性判断（复用 [ProjectDetail.tsx](../src/pages/ProjectDetail.tsx#L145-L190) 的 verdict 逻辑，但数据来自服务端 `summary.verdict`），tone 三档。
2. **下一步**：≤3 条，来自 `summary.nextActions`，每条一个主按钮（验收/启动确认/点检/更新状态/审批）。
3. **关键读数**：确认/自报进度、健康分、里程碑 `achieved/total`、未闭环 Issue（P0/P1 高亮）。
4. **今日待办**：≤5 条，合并验收、点检、状态更新、我的任务。
5. **最近动态**：5 条，来自 `activityEvents`，可点目标实体。
6. **进度与 EVM**、**资源与风险**：默认折叠；展开后仍是现有图表与口径。

- 首屏（1440×900）必须看到 1–3；概览总高 ≤2000px。
- 所有读数来自 `ProjectSummary`，不在前端二次计算。

### 6.3 任务页

- 三视图：`list`（现有任务树）/ `board`（按状态：待开始/进行中/阻塞/待验收/已完成）/ `milestone`（时间轴 + 达成状态 + 最近点检）。
- 行内编辑：剩余工时、状态（进行中/阻塞）、证据；提交写当日日报条目（沿用 [work-progress.js](../server/work-progress.js#L387-L521)），不新增进度通道。
- 任务抽屉：字段、日报、活动、验收记录；`Enter` 打开，`N` 新建。
- 看板拖拽：`todo ↔ in_progress` 直接改；拖到 `done` 触发“申请验收”，不直接写 100。
- 里程碑视图行：名称 / 计划 / 实际 / 达成率 / 负责人 / 信心 / 最近点检；点击开抽屉（关联任务、点检历史、风险、记录点检）。
- 锁定态：基线锁定后任务结构只读，横幅给“发起变更”。

### 6.4 交付页

- **验收收件箱**：`pending`（待我验收）、`returned`（退回待改）；支持批量通过/退回，退回必须结构化原因；沿用 `taskAcceptances`。
- **文档**：现有项目文档（设计/评审/交付物），上传/下载/删除权限不变。
- **版本**：关联 `softwareVersions`（[db.js](../server/db.js#L244-L260)）；`completed` 且无版本时显示“登记版本”主 CTA；版本行显示评审状态、发布时间、制品校验占位（P5）。
- 每块独立三态；无数据时给下一步（去任务页验收/上传文档/登记版本）。

### 6.5 动态页

- 统一事件流：里程碑、点检、周状态、任务更新、验收、Issue、版本、审批、需求关联、项目状态迁移。
- 顶部筛选：类型 chips（全部/里程碑/点检/周报·周状态/任务/验收/Issue/版本/审批）+ 时间范围 + “只看本链路”。
- 行：时间 / 类型徽标 / 标题 / actor / 目标实体链接 / 摘要；点击进实体。
- **日报二级视图**：`view=daily` 按日期分组，显示每人日报条目与任务进度变化；`view=all` 只保留“日报已提交”摘要事件，避免刷屏。
- 历史项目：`backfilled=true` 的事件显示“历史回填”弱标记；无事件时给“暂无动态”，不回退到前端拼装。

### 6.6 加载与状态

- 头部先到先渲染；四个页签各自 `LoadingBlock` / `EmptyState` / `ErrorBlock`，互不拖垮。
- 无权限：项目不可见 → 404 页面；页签级权限不足（如交付需 `project:settings` 才能批量验收）→ 动作隐藏，区块只读。
- 409（版本冲突/状态变化）：保留页面，顶部 warning 条 + “刷新最新状态”，不丢当前页签。

---

## 7. 列表与详情口径统一

### 7.1 `ProjectSummary`（唯一读模型）

| 字段 | 说明 |
| --- | --- |
| `id/code/name/owner/departmentId/departmentName` | 基础 |
| `status/subState/subStateLabel/subStateTone` | 状态与派生子状态 |
| `priority/startDate/endDate/daysLeft` | 计划 |
| `progress {confirmed,self,expected}` | 三进度；确认为主口径 |
| `health {score,level,reasons,source,dimensions?}` | 健康；列表不带 `dimensions`，详情/下钻带 |
| `taskStats {total,done,inProgress,todo,blocked,overdue}` | 任务 |
| `milestoneStats {total,achieved,missed,dueSoon,nextDueDate,nextName}` | 里程碑 |
| `issueStats {open,blocking,overdue,p0p1}` | Issue |
| `checkin {lastAt,lastBy,periodStart,periodEnd,status:'done\|due\|overdue\|not_required'}` | 部门点检 |
| `statusUpdate {latestState,latestSummary,updatedAt,due}` | 周状态 |
| `acceptance {pending,returned}` | 验收 |
| `activeApproval {type,id,currentNode}` | 在途审批 |
| `nextActions[]` | ≤3 |
| `version` | 项目版本（乐观锁） |
| `updatedAt` | — |

- 列表项在此之上加 `capabilities`、`activeChange`、`dailyCoverage`、`archivedAt`（P1.1 字段保留）。
- **禁止**前端用任务数组重算进度/健康/下一步；所有派生值以服务端为准。

### 7.2 批量聚合

- `loadProjectSummaries(ids, {date, withDimensions})`：
  1. 一次 `projects` + 部门；
  2. 一次 `tasks`（按 projectId 分组）；
  3. 一次 `taskAcceptances` 聚合；
  4. 一次 `issues` 聚合；
  5. 一次 `projectMilestones` 聚合；
  6. 一次 `managementCheckins` 取每项目最新；
  7. 一次 `projectStatusUpdates` 取当前周期；
  8. 一次 `approvalInstances` 取 running；
  9. 健康输入一次取数，纯函数批算。
- 查询预算分两层，均不随项目数增长：
  - 聚合装载层 ≤10 条 SQL；
  - 整请求固定成本上限：列表 ≤40、看板 ≤50、详情 ≤80（含权限、计数、审计与序列化前查询）。
- 测试辅助 `requestSqlCount` 为**断言**而非诊断：超过预算即失败，并打印分项（装载/权限/计数/其他）。
- `GET /api/projects`、`GET /api/projects/board`、`GET /api/projects/:id`、`GET /api/projects/:id/overview`、部门看板/下钻全部调用同一函数。
- 健康度：新增 `scoreProjectHealth(input)` 纯函数；`computeProjectHealth(id)` 变薄壳。现有 [health.js](../server/health.js#L400-L564) 的维度、阈值、强制规则不变。

### 7.3 缓存

- P2 只用请求级 memo；不做跨请求缓存，避免 100+ 用户下的失效复杂度。
- 若压测不达标，再加 30 秒 TTL + 写操作按键失效；作为 P2 可选项，不进入首版。

### 7.4 详情与列表一致性验收

同一项目在列表、看板、详情头、部门看板、下钻抽屉中，以下字段必须完全相等：`status/subState/progress.confirmed/progress.self/health.level/taskStats.done/taskStats.total/milestoneStats.achieved/issueStats.open/checkin.status/nextActions[0].key`。用脚本对 20 个项目逐字段比对，差异 0。

---

## 8. P1 遗留纳入 P2

| # | 项 | 现状 | P2 做法 | 验收 | 顺序 |
| --- | --- | --- | --- | --- | --- |
| L1 | 审批流保存前校验并定位节点 | 保存后才报错；页面不知道哪个节点错 | 新增 `POST /api/system/approval-flows/:flowKey/validate`，返回 `issues[{stepKey,sequence,field,code,message}]`；前端保存前调用，滚动并聚焦首个错误节点 | 构造 6 类错误（空节点/通知节点配审批字段/运行中节点删除/序号断档/候选人空/超时非法），全部定位到节点 | **P2 第一个 PR** |
| L2 | DirtyBar 与权限矩阵 diff 口径 | 双份脏态条；矩阵显示全量，看不出改了什么 | 单一 `diffDraft(baseline,draft)`；DirtyBar 只显示“域 + 变更数”；矩阵默认“只看变更”，可切全量；重置回基线 | 任一改动只出现一条 DirtyBar；diff 数与实际保存差异一致 | 随 L1 |
| L3 | 浏览器后退拦截 | 仅 `beforeunload`，站内后退直接丢改动 | `useUnsavedGuard` 增加 `popstate` 拦截：有脏态时 `pushState` 回原位并弹确认；保存成功后 `replace` | 前进/后退/刷新三路径都不静默丢改动 | 随 L2 |
| L4 | 账号数双口径 | 页面同时出现“成员数/账号数/启用数”，口径不一 | 用户列表响应增 `counts {total,active,disabled,withRole,withoutRole}`；页面只显示“账号总数 / 启用”；其他口径进 tooltip | 三个页面数字与接口一致；无前端自行过滤计数 | 随 L2 |
| L5 | 行内 Select 高度 | 表格内 Select 32/36 混用 | 统一 `--control-h-sm=28px`（表格内）/`--control-h=32px`（表单内）；行内编辑只用 `sm` | Users/Roles/Flows/任务行内 Select 高度一致，无自定义 padding | 随 L1 |
| L6 | 菜单行图标收敛 | Lucide/emoji/自绘混用，尺寸不一 | `menus.icon` 只允许 `iconMap` 白名单；未知值回退 `Circle`；行图标统一 16px | 菜单管理里选不到非法图标；侧栏与树表图标同尺寸 | 随 L1 |

L1 的校验规则与错误码：

| code | 触发 |
| --- | --- |
| `FLOW_NO_APPROVAL_NODE` | 只有通知节点 |
| `FLOW_SEQUENCE_GAP` | 序号不连续/重复 |
| `FLOW_NOTIFY_FIELDS` | 通知节点配了候选人/权限/清单 |
| `FLOW_REVIEWER_EMPTY` | 审批节点候选人为空 |
| `FLOW_STEP_IN_USE` | 删除有在途实例的节点 |
| `FLOW_CANDIDATE_INVALID` | 角色/项目角色取值不存在 |
| `FLOW_TIMEOUT_INVALID` | `timeoutHours<0` 或 `remindIntervalHours<=0` |

校验为只读，不写库；`PUT` 保存仍执行同一校验，防止绕过前端。

---

## 9. 前端规范

按共享需求目录 `.../pms-requirements/frontend-style-guide.md` 与 `.../pms-requirements/uiux-review.md` §5 P2：

- 四页签统一 `Tabs(page)`，进 URL，吸顶。
- 里程碑视图复用任务行规格与状态徽标，不新造表格。
- 点检记录统一 `JourneyList`/`Timeline` 择一，不两套。
- 双进度共用 `ProgressBar/ProgressRing`；健康色只用 token。
- 看板下钻后的计数与列表同源；空列统一空态。
- 新代码 0 处 hex/rgb；0 处 `window.confirm`；危险操作走 `DangerConfirm`。
- 加载/空/错/无权限统一 `LoadingBlock/EmptyState/ErrorBlock/RequirePermission`，放内容面板内。
- 筛选 `FilterBar`、分页 `Pager(flush)`、表单 `FormField`。

P2 专项检查：

- 概览首屏 ≤2000px；1 屏内可见结论 + 下一步 + 4 读数。
- 任务行内更新 ≤3 次点击；里程碑抽屉可见关联任务与点检。
- 部门看板指标 → 项目卡 → 抽屉/详情 ≤3 次点击。
- 详情/看板/列表的部门徽标 `DepartmentBadge` 同一组件。

---

## 10. 数据迁移与回滚

### 10.1 新增/变更

| 表 | 类型 | 说明 |
| --- | --- | --- |
| `projectMilestones` / `milestoneCheckpoints` | 新增 | §4.1 |
| `projectStatusUpdates` | 新增 | §5.1 |
| `managementCheckins` | 新增 | §5.2 |
| `projectRequirements` | 新增 | 见 [traceability.md](./traceability.md) §3 |
| `projects` | 增列 | `pausedAt,pauseReason,statusChangedAt,statusReason,lastStatusUpdateAt` |
| `tasks` | 增列 | `milestoneId` |
| `issues` | 增列 | `requirementId,taskId,softwareVersionId` |
| `activityEvents` | 增列 | `dedupeKey TEXT NULL`、`visibility TEXT DEFAULT 'project'` |
| `taskAcceptances` | 增枚举 | `result` 增 `cancelled`（项目中止） |
| `systemFlowSteps` / `approvalFlows` | 增定义 | `projectClose` |

索引：

- `idx_projects_status_changed (status, statusChangedAt)`
- `idx_status_updates_project_period (projectId, periodStart DESC)`
- `idx_checkins_dept_period (departmentId, periodStart)`
- `idx_activity_dedupe (dedupeKey) WHERE dedupeKey IS NOT NULL`
- `idx_issues_requirement (requirementId)`、`idx_issues_task (taskId)`、`idx_issues_version (softwareVersionId)`
- `idx_tasks_milestone (milestoneId)`

### 10.2 迁移顺序

1. 启动备份（沿用现有幂等迁移）。
2. 建表/列/索引。
3. 注册 `projectClose` 流程定义（2 节点默认值，`enabled=1`）。
4. 回填 `projectRequirements`：`projects.requirementId` → `isPrimary=1`；`mergedRequirementIds` → `isPrimary=0`；去重；输出对账。
5. 回填 `issues.requirementId`：项目仅 1 条关联需求时写入；否则留空并报告。
6. 回填 `activityEvents`：启动确认、项目变更、验收、版本、Issue、日报、任务进度（`checkins`）生成历史事件，`dedupeKey=<type>:<table>:<id>`，`payload.backfilled=true`。
7. 回填 `projects.lastStatusUpdateAt`（无则 NULL）；`managementCheckins` 不回填。
8. 里程碑**不回填**；前端对存量项目显示“从任务生成里程碑”。
9. 写 `schemaMeta`：`p2.state=2026.12.p2.state`、`p2.milestone`、`p2.board`、`p2.trace`、`p2.events`。
10. 任一步失败：事务回滚，服务拒绝启动并打印步骤。

### 10.3 回滚

- 只增不删：所有表/列保留。
- 开关：
  - `PMS_P2_STATE=1|0`（0：transition 返回 503，旧 `/status` 仍 410）
  - `PMS_P2_MILESTONE=1|0`（0：里程碑接口 404，详情隐藏里程碑视图）
  - `PMS_P2_BOARD=1|0`（0：`/board` 菜单隐藏，接口 404）
  - `PMS_P2_TRACE=1|0`（0：links 接口 404，详情不渲染关系栏）
- 回滚脚本 `scripts/rollback-p2.mjs`：校验 `schemaMeta.p2.*` → 导出新表 JSON → 关闭开关 → 恢复旧详情响应（`?full=1` 已具备）→ 输出报告。
- 回滚验收：服务可启动；项目列表/详情/需求/Issue/版本无 500；旧 `?tab=` 仍可访问；新表数据保留可查。

---

## 11. 接口总表

### 11.1 新增/变更（30）

| 组 | # | 方法/路径 | 文档 |
| --- | --- | --- | --- |
| 状态与详情 | A1 | `POST /api/projects/:id/transition` | 本文 §3.3 |
| | A2 | `GET /api/projects/:id/transitions` | §3.4 |
| | A3 | `POST /api/projects/:id/close-check` | §3.2 |
| | A4 | `GET /api/projects/:id`（瘦身，`?full=1` 旧结构） | §6、§7 |
| | A5 | `GET /api/projects/:id/overview` | §6.2 |
| | A6 | `GET /api/projects/:id/tasks?view=list\|board\|milestone` | §6.3 |
| | A7 | `GET /api/projects/:id/delivery` | §6.4 |
| | A8 | `GET /api/projects/:id/activity?view=all\|daily` | §6.5 |
| | A9 | `POST /api/projects/:id/status-updates` | §5.3 |
| | A10 | `GET /api/projects/:id/status-updates` | §5.3 |
| 里程碑 | B1–B7 | 见 §4.4 | §4 |
| 部门看板 | C1–C6 | 见 department-board §5 | department-board |
| 可追溯 | D1–D6 | 见 traceability §5 | traceability |
| 审批配置 | E1 | `POST /api/system/approval-flows/:flowKey/validate` | §8 L1 |

### 11.2 既有接口扩展（不计入 30）

| 接口 | 扩展 |
| --- | --- |
| `GET /api/projects` | 列表项并入 `ProjectSummary` 字段；`counts` 与筛选同源；批量健康 |
| `POST /api/projects/:id/changes` | 门面转调 transition；响应加 `mode/approval` |
| `GET/POST/PATCH /api/issues` | 增 3 个关联字段与 `links[]` |
| `GET /api/issues/:id` | 详情带关联实体与事件 |
| `GET /api/requirements/:id` | 内嵌关联项目/Issue/版本 |
| `GET /api/software/:id`、版本详情 | 内嵌项目/需求/Issue 链路 |
| `GET /api/tasks/:id` | 带 `milestone` |
| `GET /api/dashboard` | 点检/周状态待办占位（P4 消费） |

### 11.3 错误码

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `PROJECT_ACTION_INVALID` | action 不在枚举 |
| 400 | `INVALID_DATE_RANGE`、`INVALID_CHANGE_ITEM`、`MILESTONE_DATE_OUT_OF_RANGE` | 参数 |
| 400 | `STATUS_UPDATE_REQUIRED`、`STATUS_UPDATE_TOO_LONG` | 周状态字段 |
| 403 | `FORBIDDEN`、`DEPARTMENT_FORBIDDEN`、`TOKEN_NOT_ALLOWED`、`BOARD_FORBIDDEN` | 权限 |
| 404 | `PROJECT_NOT_FOUND`、`MILESTONE_NOT_FOUND`、`CHECKPOINT_NOT_FOUND` | 不存在/不可见 |
| 409 | `PROJECT_STATE_CONFLICT`、`PROJECT_VERSION_CONFLICT`、`PROJECT_ACTION_NOT_ALLOWED` | 状态/并发 |
| 409 | `PROJECT_NOT_LOCKED`、`APPROVAL_IN_PROGRESS`、`STARTUP_IN_PROGRESS` | 前置冲突 |
| 409 | `CLOSE_CHECK_FAILED`、`ACCEPTANCE_PENDING`、`CHANGE_IN_PROGRESS` | 结项/变更 |
| 409 | `MILESTONE_NAME_DUPLICATE`、`MILESTONE_DERIVED_READONLY`、`MILESTONE_NOT_READY`、`MILESTONE_ACHIEVED_LOCKED` | 里程碑 |
| 409 | `CHECKPOINT_DUPLICATE`、`CHECKIN_SNAPSHOT_STALE`、`CHECKIN_PERIOD_CLOSED` | 点检 |
| 409 | `STATUS_UPDATE_PERIOD_CLOSED` | 周状态跨周期改 |
| 413 | `EXPORT_TOO_LARGE` | 导出超 5000 行 |
| 429 | `RATE_LIMITED` | 催办/导出频控 |

错误信封沿用 `{message, code, field?, details?}`。

---

## 12. 验收与 P2 完成标准

### 12.1 接口与状态机

- [ ] 8 个 action 的 direct/approval 路径全部覆盖；非法迁移返回 409 且文案含当前态与可选动作。
- [ ] `POST /:id/status` 不再 405，返回 410 + `useTransition` 指路；`/changes` 与 transition 结果一致。
- [ ] `complete` 缺验收/缺里程碑点检/有在途审批分别被拦截；`close-check` 与 transition 结论一致。
- [ ] `abort` 通过后：启动确认取消、其他审批取消、pending 验收 `cancelled`；Issue/版本不变。
- [ ] `restart` 后基线解锁、任务保留、可重新发起启动确认。
- [ ] 乐观锁：并发两次 `pause` 只成功一次；`Idempotency-Key` 重复返回同一审批。

### 12.2 里程碑与点检

- [ ] `derive` 幂等：连跑 3 次，里程碑数不增；一级任务改名/改期同步。
- [ ] 里程碑进度与关联叶子 BAC 加权一致；生成前后项目进度差 0。
- [ ] 达成缺“全部验收”或缺点检 → 409；达成后 `actualDate/achievedBy` 正确。
- [ ] 点检快照与提交时项目数据一致；并发修改项目后提交 → 409 `CHECKIN_SNAPSHOT_STALE`。
- [ ] 逾期提醒每周期最多 2 次；点检后停止。

### 12.3 部门看板

- [ ] 11 个指标口径按 department-board §2 可复算；与列表/详情逐字段 0 差异。
- [ ] `dataScope` 五档范围正确；跨部门 403；不可见项目不出现在下钻。
- [ ] 指标 → 项目卡 → 抽屉/详情 ≤3 次点击；空态/范围提示条齐全。
- [ ] 导出 CSV 行数、列、口径说明与页面一致；超限 413。

### 12.4 可追溯

- [ ] 需求/项目/任务/Issue/版本/里程碑详情均返回 `links`；相邻实体 1 次点击可达。
- [ ] `depth=2` 节点 ≤50、边 ≤100，超限截断并给 `truncated`。
- [ ] 回填后：旧 `requirementId/mergedRequirementIds` 与新表 100% 对账；Issue 回填数与报告一致。
- [ ] 无权限链接不返回且不泄露计数；根实体不可见 404。
- [ ] 历史事件回填 `dedupeKey` 唯一，重复运行不重复插入。

### 12.5 详情与口径

- [ ] 四页签 URL/刷新/前进后退/旧 `?tab=` 重定向全部正确。
- [ ] 概览 1440×900 首屏可见结论 + 下一步 + 4 读数；总高 ≤2000px。
- [ ] 单页签响应 ≤200KB（20 任务/10 里程碑/20 事件样本）；首屏 TTFB 不高于 P1.1 列表。
- [ ] 聚合装载层 SQL ≤10；整请求固定成本上限：列表 ≤40、看板 ≤50、详情 ≤80；三者均不随项目数增长。
- [ ] `requestSqlCount` 为断言：列表/看板/详情分别超过 40/50/80，或装载层超过 10，即测试失败并打印分项。
- [ ] 20 个项目逐字段一致性差异 0。
- [ ] 任务行内更新 ≤3 次点击；里程碑抽屉含关联任务与点检。

### 12.6 P1 遗留与回归

- [ ] L1–L6 全部关闭，审批流 6 类错误均能定位到节点。
- [ ] P1 102 条系统用例、P1.1 列表/看板用例全部回归通过。
- [ ] 无 `window.confirm`、无新增 hex/rgb、四态齐全。
- [ ] 迁移/回滚演练：全新库、P1 存量库、回滚后启动三种场景通过。

### 12.7 P2 完成标准（一句话）

**部门负责人从部门指标 3 次点击内下钻到单项目风险项；项目负责人 30 秒完成双周点检、1 分钟更新周状态；任一实体详情可 1 次点击跳到相邻实体；列表/看板/详情/下钻对同一项目 0 差异；P1 六项遗留全部关闭。**

### 12.8 P2 验收记录（2026-12-16）

| 项 | 结论 |
| --- | --- |
| 架构评审 | 0 阻塞 |
| UI/UX 走查 | 5/5 通过 |
| 自动化测试 | 154/154 通过 |
| 契约状态 | P2 契约冻结，作为 P3 输入 |
| SQL 预算裁定 | 聚合装载层 ≤10；整请求固定成本上限：列表 ≤40、看板 ≤50、详情 ≤80；均不随项目数增长 |
| 测试口径 | `requestSqlCount` 由诊断改为断言，超预算即失败 |

验收结论：§12.1–§12.6 全部通过；§12.7 完成标准达成。后续阶段以此为回归基线。

---

## 13. 分期建议

| 批次 | 内容 | 依赖 | 出口 |
| --- | --- | --- | --- |
| **P2a 状态机 + P1 遗留** | L1–L6；`projectClose` 流程；transition/transitions/close-check；详情头 + 概览骨架；`GET /:id` 瘦身 + `?full=1` | P1 审批引擎 | 状态动作可执行；旧 `/status` 退场；结项/中止可审批 |
| **P2b 里程碑与节奏** | 里程碑表/派生/点检；任务页三视图；周状态；活动事件接入 | P2a | 里程碑可派生、可点检；周状态可写 |
| **P2c 部门看板** | `/board`、指标、泳道、下钻、双周点检、导出、逾期提醒 | P2b（依赖里程碑/点检数据） | 部门负责人可看、可下钻、可点检、可导出 |
| **P2d 可追溯** | `projectRequirements`、Issue 三列、links 解析、`EntityLink/TraceBreadcrumb`、回填与对账 | P2a（详情头） | 全链路可双向跳转；回填对账 100% |
| **P2e 详情收口** | 四页签合并、旧 `?tab=` 重定向、交付页、动态页日报二级视图、统一口径验收 | P2b/P2c/P2d | 四页签上线；0 差异；P2 完成标准达成 |

顺序理由：状态机是其余一切动作的入口；里程碑/点检是看板的数据源；链路先有表再有 UI；最后一次性收口页签与口径，避免中途反复改导航。

---

## 14. 需要拍板的点

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | 结项/中止/重启用新 `projectClose` 还是复用 `projectChange` | A 新 flowKey；B 复用 `projectChange` + `project_status` item | **A**：审批人不同，配置页更清晰；在途旧实例继续生效 |
| Q2 | 自动完成是否保留 | A 保留，但“有未达成里程碑/阻塞 Issue”时转结项审批；B 一律走审批；C 一律自动 | **A**：不打断现有交付节奏，同时给人工兜底 |
| Q3 | 里程碑派生粒度 | A 一级任务默认派生、可关闭；B 手工勾选任务生成；C 全部任务派生 | **A**：零配置可用，又不制造噪音 |
| Q4 | 周状态截止时间 | A 周五 18:00，周一 09:00 逾期；B 周日晚；C 不设截止 | **A**：与周会节奏一致 |
| Q5 | 双周点检锚点/宽限 | A 2027-01-04 起、14 天、宽限 3 天；B 自然月双周；C 不设宽限 | **A**：跨月稳定、可解释 |
| Q6 | 部门看板默认范围 | A `departmentAndSub` 含下级，可切“仅本部门”；B 仅本部门 | **A**：3 个部门两层结构更常用 |
| Q7 | 历史项目是否回填里程碑 | A 不回填，提供“从任务生成”；B 全部自动生成 | **A**：避免脏数据；事件与关系仍回填 |
| Q8 | `GET /api/projects/:id` 瘦身 | A 接受，`?full=1` 保留一迭代；B 保持全量，另加轻量接口 | **A**：直接解决包体问题，回滚有开关 |
| Q9 | Issue 需求回填 | A 仅项目唯一需求时回填；B 按主需求回填；C 不回填 | **A**：不制造错误归属 |

---

## 附录 A：权限码

| 权限码 | 用途 | 归属 |
| --- | --- | --- |
| `board:view` | 部门看板与菜单可见 | P2 新增 |
| `board:export` | 部门看板导出 | P2 新增 |
| `project:settings` | transition/里程碑/周状态/结项 | 复用 P1 |
| `project:task` | 任务结构 | 复用 |
| `project:viewAll` | 全公司项目视图（仅 `all` 档位） | 复用 |
| `issue:create/update` | Issue 关联 | 复用 |
| `system:flow` | 流程定义与校验 | 复用 P1 |

## 附录 B：事件字典

| type | scope | payload |
| --- | --- | --- |
| `project.transition` | project | `{action,from,to,mode,reason,approvalId}` |
| `project.paused` / `project.resumed` | project | `{reason,at}` |
| `project.closed` / `project.aborted` / `project.restarted` | project | `{reason,approvalId,baseline?}` |
| `project.status_update` | project | `{periodStart,state,summary,before,after,revision}` |
| `milestone.created/updated/cancelled` | project | `{milestoneId,name,dueDate,source}` |
| `milestone.checkpoint` | project | `{milestoneId,result,confidence,progressSnapshot}` |
| `milestone.achieved` / `milestone.missed` | project | `{milestoneId,actualDate,delayDays}` |
| `management_checkin.created` | project/department | `{checkinId,departmentId,periodStart,conclusion,progressSnapshot}` |
| `management_checkin.due/overdue` | department | `{projectId,periodStart,checkinBy}` |
| `project.requirement_linked/unlinked` | project | `{requirementId,isPrimary}` |
| `issue.linked/unlinked` | issue/project | `{field,entityType,entityId}` |
| `project.status_changed` | project | `{from,to,source}` |
| `activity.backfilled` | — | `{sourceTable,sourceId}`（仅回填标记） |

事件统一由 `emitActivity()` 写入；`dedupeKey` 仅回填与幂等重试使用。
