# PMS P4 工作台契约

> 版本：v1（2026-12-17）。本轮只写契约，不改代码。
> 配套：[pms-p2-contract.md](./pms-p2-contract.md)、[pms-p3-contract.md](./pms-p3-contract.md)、[department-board.md](./department-board.md)。
> 依赖：P1 审批引擎/通知/审计；P2 里程碑/点检/部门看板/`ProjectSummary`；P3 周报确认。
> 目标：一屏看清“先做什么”，统一收件箱，消灭多套计数；消息与工作台合并为「我的工作」。

---

## 0. 一页结论

- **一个读模型**：待办实时派生，不落库；只存 `workItemStates`（稍后/完成/象限覆盖/排序）。
- **一个入口**：`/workbench`「我的工作」四象限默认视图；消息降为顶栏收件箱，`/notifications` 保留。
- **一个计数源**：`GET /api/workbench` 与 `GET /api/work-items/counts` 共用同一 `buildWorkItems()`；四象限之和 = 总数 = 各来源之和。
- **八个来源组、九个适配器**：我的任务、待我审批、待我验收、指派给我的 Issue、待我确认的周报、待点检里程碑、部门双周点检、预警与日报提醒（后两者各一个适配器）；同一实体多来源合并。
- **两轴评分**：重要度 × 紧急度，各 0–100；阈值 60 分象限；`score=0.6×重要+0.4×紧急`；支持手动拖拽覆盖。
- **操作安全**：稍后、完成、跳转、批量；审批/验收只跳转不内联，任务“完成”走验收申请，周报“完成”走确认，预警“完成”走处理。
- **个人为主**：默认只看“我的”；管理者视图可选、只读、按部门范围。
- **P4a/P4b 分期**：先后端聚合与状态，再前端四象限与导航合并。

**接口总量：10 个新增接口**，另有 2 个既有接口调整（`/api/overview` 废弃标记、`/api/notifications` 摘要）；`/api/alerts`、任务验收、周报确认接口保持不变，由工作台内部调用。

---

## 1. 现状与改造边界

| 现状 | 位置 | 问题 | P4 处理 |
| --- | --- | --- | --- |
| `/api/overview` 单接口算全部 | [index.js](../server/index.js#L872-L1320) | 一次算需求/项目/任务/Issue/版本/日报/团队负荷；无周报、里程碑、点检 | 新 `/api/workbench` 聚合；`/overview` 保留一版 |
| 前端二次拼待办 | [Dashboard.tsx](../src/pages/Dashboard.tsx#L789-L830) | 额外拉 Issue/预警/临时任务/基线变更，`pendingTodoCount` 本地相加 | 服务端统一收件箱；前端不再拼计数 |
| 多套计数并存 | [Dashboard.tsx](../src/pages/Dashboard.tsx#L400-L455)、[index.js](../server/index.js#L1280-L1300) | 统计卡、折叠组、右栏各算一套；口径不一致 | 一个 `counts`，所有徽标同源 |
| 六组折叠 + 五张右栏卡 | [Dashboard.tsx](../src/pages/Dashboard.tsx#L1160-L1520) | 1440 宽约 2628px；待办藏在折叠里 | 四象限 + 列表切换；图表移到项目/看板 |
| 无统一待办模型 | `workItemStates` 仅在方案中 | 无稍后/完成/象限覆盖；刷新即丢 | 新建 `workItemStates`，只存状态 |
| 无周报/里程碑/点检待办 | P3/P2 新增能力 | 责任人不知道要确认/点检 | 三个适配器接入 |
| 审批块按旧三流程手写 | [management.js](../server/management.js#L185-L320) | P1 统一引擎后仍读旧节点表 | 改读 `approvalInstances/approvalNodes` |
| 消息占一级菜单 | 导航配置 | 消息只是通知流水，不是待办 | 降为顶栏收件箱；一级让位「我的工作」 |
| 预警独立模块 | [db.js](../server/db.js#L764-L782)、[index.js](../server/index.js#L4682-L4725) | 预警与 Issue/任务重复提醒 | 能挂实体的预警合并进对应待办，其余独立 |
| 通知只有流水 | [db.js](../server/db.js#L448-L460)、[index.js](../server/index.js#L6295-L6340) | 未读数与待办数混用 | 未读单独计数，不并入工作台总数 |

**不改**：任务进度/验收、审批结论、周报确认、点检快照、Issue 状态机、预警规则。工作台只读源数据 + 写个人状态；`done` 触发的源动作仍走原接口。

---

## 2. 核心决策

| # | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D1 | 待办不落库，只存 `workItemStates` | 避免双写与漂移；源状态变化即时反映 | 一张表、按 `userId+itemKey` 唯一 |
| D2 | 一个聚合接口 + 一个计数接口，共用 `buildWorkItems()` | 消灭多套计数 | 前端 0 本地相加 |
| D3 | 八个来源组（九个适配器）统一为 `WorkItem`，同一实体合并 | 预警/逾期不重复占两条 | `sources[]` + `primarySource` |
| D4 | 两轴评分：重要度、紧急度各 0–100 | 可解释、可调参、可手改 | 阈值 60，权重 0.6/0.4 |
| D5 | 手动拖拽覆盖自动象限，带“手动”徽标 | 人比公式懂上下文 | `quadrantOverride` 优先 |
| D6 | 完成语义按来源区分，不伪造完成 | 审批/验收不能绕过清单与证据 | 动作矩阵见 §6.2 |
| D7 | 审批/验收只跳转，不内联、不批量 | 保持 P1/P2 的清单、证据、权限 | 工作台不成为第二套审批 UI |
| D8 | 任务“完成”= 提交验收申请，不直接写 100% | 沿用验收即 100% | 退回后待办重现 |
| D9 | 周报“完成”= 本人确认；有异议只能跳转 | 与 P3 确认/异议一致 | 不代替他人确认 |
| D10 | 预警可挂实体则合并，否则独立 | 减少重复；保留规则语义 | `alert:<id>` 或并入 `issue/task` |
| D11 | 消息与工作台分开计数；消息降顶栏 | 通知≠待办；未读≠要做 | 顶栏徽标单独 |
| D12 | 管理者视图只读，不能代做 | 避免越权与个人状态泄露 | `workbench:viewTeam` |
| D13 | 个人状态不进 `activityEvents` | 稍后/完成是个人视图，不是项目动态 | 只写 `systemAuditLogs` |
| D14 | `done` 只抑制到 `sourceVersion` 变化 | 源未真正完成时待办应重现 | 版本比对 + 重新出现提示 |
| D15 | `/api/overview` 保留一版并标记废弃 | 前端灰度/回滚 | `Deprecation` 响应头 |

---

## 3. 四象限与评分

### 3.1 两轴定义

| 轴 | 含义 | 主要因子 |
| --- | --- | --- |
| 重要度 `importance` | 不做会造成多大后果 | 来源类型、优先级/严重度、项目健康、阻塞、角色 |
| 紧急度 `urgency` | 多快必须做 | 截止/逾期、等待天数、确认截止、SLA、预警等级 |

### 3.2 重要度

基础分：

| 来源 | 基础 | 加成 |
| --- | --- | --- |
| 待我审批 | 65 | 当前节点审批人 +10 |
| 待我验收 | 65 | 验收人/项目负责人 +10 |
| 指派给我的 Issue | 55 | P0 +35、P1 +25、P2 +10；`type=blocker` +10 |
| 我的任务 | 45 | 优先级 urgent +25、high +18、medium +8；阻塞 +15 |
| 待我确认周报 | 60 | 确认人 +5 |
| 待点检里程碑 | 55 | 负责人/项目负责人 +5 |
| 部门双周点检 | 55 | 部门负责人 +10 |
| 预警 | 50 | red +15、yellow +5 |
| 日报提醒 | 40 | — |

通用加成：项目健康 `red +15`、`yellow +8`。上限 100。

### 3.3 紧急度

基础分取“最强截止信号”，不叠加同类：

| 条件 | 分数 |
| --- | --- |
| 逾期 ≥3 天 | 80 + min(逾期天数×2, 20) |
| 逾期 1–2 天 | 70 |
| 今天到期 | 60 |
| 明天–2 天 | 50 |
| 3–7 天 | 35 |
| 8–14 天 | 20 |
| >14 天 | 10 |
| 无截止 | 0 |

修正（可叠加，封顶 100）：

- 审批/验收等待：`min(等待天数×2, 20)`；
- 周报确认 24 小时内截止 `+25`，已过截止 `+35`；
- 部门点检逾期 `+30`；
- 预警 red `+20`；
- 日报 18:00 后 `+20`。

### 3.4 象限与排序

| 象限 | key | 条件 | 文案 |
| --- | --- | --- | --- |
| Q1 | `q1_do` | 重要 ≥60 且 紧急 ≥60 | 现在做 |
| Q2 | `q2_schedule` | 重要 ≥60 且 紧急 <60 | 计划做 |
| Q3 | `q3_quick` | 重要 <60 且 紧急 ≥60 | 尽快清掉 |
| Q4 | `q4_later` | 重要 <60 且 紧急 <60 | 有空再看 |

- `score = round(0.6×importance + 0.4×urgency)`。
- 排序：象限 → `score DESC` → 截止日升序 → 等待天数降序 → 创建时间升序。
- 手动 `rankOverride` 在该象限内优先；无覆盖用自动排序。
- 边界 59/60 按 `<60` / `≥60` 判定，测试必须覆盖。

配置（`appConfig`，修改需 `system:audit`）：

| key | 默认 | 说明 |
| --- | --- | --- |
| `workbenchImportantThreshold` | 60 | 重要度阈值 |
| `workbenchUrgentThreshold` | 60 | 紧急度阈值 |
| `workbenchImportanceWeight` | 0.6 | 综合分权重 |
| `workbenchUrgencyWeight` | 0.4 | 综合分权重 |
| `workbenchTopPerQuadrant` | 5 | 首屏每象限条数 |
| `workbenchSnoozeMaxDays` | 30 | 最长稍后 |
| `workbenchDoneRetentionDays` | 90 | 完成历史保留 |
| `workbenchRefreshSeconds` | 60 | 前端轮询 |

### 3.5 手动调整

- 拖到其他象限：写 `quadrantOverride`，显示“手动”徽标；自动分数仍计算并展示在详情。
- 象限内拖动：写 `rankOverride`（整数，间隔 10，便于插入）。
- “恢复自动”：清空两个覆盖。
- 覆盖在源实体关闭/删除后保留 30 天用于历史，之后清理。
- 同一用户同一 `itemKey` 只有一条状态；跨设备一致。

### 3.6 示例

| 待办 | 重要 | 紧急 | 象限 |
| --- | --- | --- | --- |
| P0 Issue 今天到期，项目红 | 55+35+10+15=100 | 60 | Q1 |
| 待我审批，等待 5 天，无截止 | 65+10=75 | 10+10=20 | Q2 |
| 日报提醒，18:30 未交 | 40 | 0+20=20 | Q4 |
| 周报确认，今天 09:00 截止 | 60+5=65 | 60+25=85 | Q1 |

---

## 4. 待办来源与适配器

### 4.1 来源总表（9 个适配器 / 8 组）

| source | itemKey | 条件 | 截止 | 动作 | 完成语义 |
| --- | --- | --- | --- | --- | --- |
| `task` | `task:<id>` | 叶子任务、我是责任人、项目 `in_progress/on_hold`、确认进度 <100、无 pending 验收 | `dueDate` | 打开任务抽屉 | 提交验收申请（`apply-complete`） |
| `approval` | `approval:<instanceId>` | P1 实例 `running`，当前节点 `pending`，我在 `reviewers` | 节点 `dueAt` | 打开审批 | 不支持，跳转 |
| `acceptance` | `acceptance:<id>` | `taskAcceptances.status='pending'`，`reviewer=我`；`reviewer` 为空时我是项目负责人 | 创建 + `acceptanceDueDays`（默认 3 天） | 打开验收 | 不支持，跳转 |
| `issue` | `issue:<id>` | `owner=我`，`status∈{open,in_progress}` | `dueDate` | 打开 Issue | 不支持，跳转 |
| `weekly` | `weekly:<reportId>` | P3 `pending_confirm`，我的确认行 `pending` | `confirmDeadlineAt` | 打开周报 | 本人确认（无未解决异议） |
| `milestone` | `milestone:<id>` | P2 未达成/未取消，我是负责人或项目负责人，`checkinDue≤今天+3` 或已逾期 | `checkinDue` | 打开里程碑抽屉 | 不支持，跳转 |
| `dept_checkin` | `dept_checkin:<deptId>:<projectId>:<periodStart>` | P2 当前双周缺记录，我是部门负责人，项目 active | `periodEnd+宽限` | 打开看板抽屉 | 不支持，跳转 |
| `alert` | `alert:<id>` 或并入实体 | `status=open`，在我范围 | 规则时间 | 打开/内联处理 | 标记已处理 |
| `daily` | `daily:<date>` | 今天无日报、我有 `daily:write` | 今天 18:00 | 打开日报编辑器 | 不支持，提交后消失 |

> 说明：`task` 不含 `planning` 项目（未启动不产生执行待办）；`on_hold` 任务保留但紧急度降一档。`approval` 覆盖需求、立项、变更、验收、版本、结项/中止/重启；`acceptance` 只覆盖任务验收。

### 4.2 合并与去重

- 预警 `targetType=issue` 且目标 Issue 已是待办 → 并入 `issue:<id>`，`sources=['issue','alert']`，`alert` 作为原因；不单独计数。
- 预警 `targetType=task` 同理并入 `task:<id>`。
- 预警只挂项目或无实体 → 独立 `alert:<id>`。
- 任务逾期 + 任务待办 → 一条，`reasons` 含“已逾期 3 天”。
- 周报确认 + 项目预警 → 两条（动作不同），不合并。
- `primarySource` 优先级：`issue > task > approval > acceptance > weekly > milestone > dept_checkin > alert > daily`。
- `counts.bySource` 按 `primarySource` 计数；合并后的 `sources` 只用于展示。
- **验收去重**：P1 审批引擎中 `bizType='taskAcceptance'` 的实例由 `acceptance` 适配器负责，`approval` 适配器必须排除，避免同一验收出现两条。

### 4.3 来源可用性

- 每个适配器独立查询、独立超时（默认 800ms）、独立异常；单源失败不拖垮整页。
- 失败源在 `sources[]` 标 `status='error'`，页面显示“该来源暂不可用，稍后重试”，不静默少条。
- 未启用/无权限的源标 `status='disabled'`，不计入总数。
- 来源清单与顺序固定，前端不自行推断。

---

## 5. 统一收件箱与计数

### 5.1 不变量

```
counts.total = q1 + q2 + q3 + q4
counts.total = Σ counts.bySource[primarySource]
counts.total = 当前用户可见、未稍后、未完成的待办数
```

- `overdue`、`dueToday` 是 `total` 的子集，不另加。
- `snoozed`、`doneToday` 单独字段，不计入 `total`。
- 消息未读 `unreadNotifications` 单独字段，不计入 `total`。
- 任一页面徽标、象限角标、顶栏“待办”都读同一 `counts`。

### 5.2 `WorkItem` 结构

```json
{
  "key": "issue:88",
  "source": "issue",
  "sourceId": 88,
  "sources": ["issue", "alert"],
  "typeLabel": "问题",
  "title": "登录超时",
  "subtitle": "客户 360 视图升级 · P1 · 已逾期 2 天",
  "project": { "id": 12, "code": "PM-2026-012", "name": "客户 360 视图升级", "health": "yellow" },
  "owner": "顾行",
  "actorRole": "assignee",
  "dueAt": "2026-12-15",
  "overdueDays": 2,
  "waitingDays": 0,
  "priority": null,
  "severity": "P1",
  "importance": 80,
  "urgency": 74,
  "score": 78,
  "quadrant": "q1_do",
  "quadrantSource": "auto",
  "rank": null,
  "reasons": ["逾期 2 天", "P1", "项目黄灯"],
  "actions": ["open", "snooze"],
  "href": "/issues/88",
  "sourceVersion": "2026-12-16T09:00:00Z|open",
  "state": { "snoozedUntil": null, "doneAt": null, "note": "" },
  "updatedAt": "2026-12-16T09:00:00Z"
}
```

### 5.3 聚合响应

`GET /api/workbench?scope=self&view=quadrants`：

```json
{
  "scope": { "key": "self", "label": "我的", "readOnly": false },
  "counts": {
    "total": 18, "q1": 4, "q2": 6, "q3": 3, "q4": 5,
    "overdue": 3, "dueToday": 2, "snoozed": 2, "doneToday": 5,
    "unreadNotifications": 7,
    "bySource": { "task": 5, "approval": 2, "acceptance": 1, "issue": 4, "weekly": 2, "milestone": 2, "dept_checkin": 1, "alert": 1, "daily": 0 }
  },
  "quadrants": [
    { "key": "q1_do", "label": "现在做", "count": 4, "items": [/* 最多 5 条 WorkItem */] },
    { "key": "q2_schedule", "label": "计划做", "count": 6, "items": [] },
    { "key": "q3_quick", "label": "尽快清掉", "count": 3, "items": [] },
    { "key": "q4_later", "label": "有空再看", "count": 5, "items": [] }
  ],
  "sources": [
    { "key": "task", "label": "我的任务", "count": 5, "status": "ok", "error": null },
    { "key": "weekly", "label": "待我确认周报", "count": 2, "status": "ok", "error": null }
  ],
  "generatedAt": "2026-12-17T10:00:00+08:00"
}
```

- `items` 每象限最多 5 条；完整列表走 `GET /api/work-items`。
- `view=list` 时 `quadrants` 改为扁平 `items`（仍带 `quadrant` 字段），供列表切换。
- `scope=team|department` 时 `counts` 为范围聚合，`items` 只读；`readOnly=true`。

---

## 6. 操作

### 6.1 稍后（snooze）

| preset | until |
| --- | --- |
| `1h` | 当前 +1 小时 |
| `today` | 今天 18:00 |
| `tomorrow` | 明天 09:00 |
| `next_week` | 下周一 09:00 |
| `custom` | 指定时间，最长 30 天 |

- 只写个人状态，不改源实体；从象限/计数消失，进“已稍后”。
- 到期自动回到原象限；`snoozeCount` 可观测，连续 3 次显示“多次稍后”提示。
- 同一待办重复稍后覆盖原时间；`note` 可选 ≤200。

### 6.2 完成矩阵

| source | `done` 行为 | 前置校验 | 失败 |
| --- | --- | --- | --- |
| `task` | 调 `POST /api/tasks/:id/apply-complete` | 项目可写、无 pending 验收、叶子任务 | 409 保持待办 |
| `weekly` | 调 `POST /api/weekly-reports/:id/confirm` | 我是确认人、无未解决异议、revision 匹配 | 409 跳详情 |
| `alert` | 调 `POST /api/alerts/:id/handle` | `status=open` | 409 刷新 |
| `approval` / `acceptance` / `issue` / `milestone` / `dept_checkin` / `daily` | 不支持 | — | 400 `WORK_ITEM_ACTION_UNSUPPORTED` |

- 不支持 `done` 的来源，前端只显示“打开”；不显示灰色“完成”按钮，避免误导。
- `done` 成功后写 `workItemStates` + `systemAuditLogs`，并保存 `titleSnapshot/sourceSnapshot` 供历史。
- 源实体真正完成后，待办自然消失；`done` 状态仅用于“我已处理，但源还未同步”的窗口。

### 6.3 跳转

- `open` 统一用服务端 `href`，前端不拼路由。
- 跳转前记录 `lastOpenedAt`（可选），不改状态。
- 从详情返回工作台保留象限滚动与筛选。

### 6.4 批量

- 支持动作：`snooze`、`move`、`restore`、`done`（仅 task/weekly/alert）。
- 单次最多 50 条；逐条执行，返回 `{succeeded:[], failed:[{key,code,message}]}`；HTTP 200，不因单条失败回滚全部。
- 审批/验收/Issue/里程碑/点检/日报不进入批量完成；批量移动只影响个人象限。
- 批量需二次确认；显示“成功 x / 失败 y”。

### 6.5 恢复

- `restore` 清 `done/snooze/quadrant/rank` 中指定项或全部。
- 源实体已关闭 → 409 `WORK_ITEM_SOURCE_CLOSED`；历史仍可查。
- 完成后 30 天内可恢复；超过只保留历史，不恢复到象限。

### 6.6 冲突与并发

- 状态写入带 `expectedUpdatedAt`；不一致返回 409 `WORK_ITEM_STATE_CONFLICT`，前端刷新该条。
- 源数据在操作前变化：`sourceVersion` 不一致 → 409 `WORK_ITEM_STALE`，刷新后重试。
- 同一条目重复 `done` 幂等：已 done 返回当前状态。

### 6.7 审计

| 动作 | audit action | 内容 |
| --- | --- | --- |
| 稍后 | `work_item_snooze` | itemKey、until、note |
| 完成 | `work_item_done` | itemKey、source、结果 |
| 恢复 | `work_item_restore` | 清除项 |
| 移动象限 | `work_item_move` | from/to、auto/manual |
| 批量 | `work_item_batch` | 动作、总数、成功/失败 |

- 只写 `systemAuditLogs`（`entityType='work_item'`），不写 `activityEvents`。
- `done` 触发的源动作各自写源审计/事件（如周报确认）。

### 6.8 历史

- “已完成”保留 90 天；“已稍后”实时。
- 历史项显示 `titleSnapshot`、完成时间、来源、结果；源实体删除仍可读。
- 历史读取 `workItemStates`（当前状态）+ `systemAuditLogs`（每次 done/snooze/restore 记录）合并；重复完成/恢复不丢历史。
- 管理员可按用户/时间查审计；普通用户只看自己。

---

## 7. 与消息中心、现有工作台的关系

### 7.1 导航

| 现状 | P4 |
| --- | --- |
| 一级「工作台」 | 改名「我的工作」，路由 `/workbench`；`/` 与 `/dashboard` 重定向 |
| 一级「消息」 | 从一级移除；顶栏收件箱图标 + 未读徽标；`/notifications` 保留 |
| 一级模块顺序 | 我的工作 / 需求 / 项目 / 日报·周报 / 问题 / 上位机 / 团队 / 系统 |

- 菜单仍由 P1 `menus` 下发；`workbench` 菜单项 `permissionKey=workbench:view`。
- 顶栏收件箱显示最近 5 条未读 + “全部通知”；点击标记已读（沿用现有接口）。
- 未读数与待办数分开显示，不合并为“消息 18”。

### 7.2 现有内容去向

| 现有块 | P4 去向 |
| --- | --- |
| 5 张统计卡 | 合并为顶部 4 个计数（总数/逾期/今天/待确认） |
| “今天先做”3 条 | 由 Q1 顶部 3 条承担，不再单独一块 |
| 6 个折叠待办组 | 拆入四象限与来源筛选 |
| 右栏项目进展/风险与问题 | 移到项目列表/部门看板；工作台只留个人待办 |
| 团队负荷 | 移到部门看板（管理者视图可选） |
| 我提交的需求/版本 | 放“我发起的”二级标签，不参与评分 |
| 需求评审队列 | 拆为“待我审批”来源；队列总览留在需求页 |

### 7.3 管理者视图（可选）

- `scope=team|department`，需 `workbench:viewTeam` + `dataScope∈{department,departmentAndSub,all}`。
- 只读：看范围内成员待办数、逾期数、来源分布、项目健康；不能看别人的稍后/完成备注。
- **忽略成员个人状态**：管理者视图按源数据重新派生，不应用成员的稍后/完成/象限覆盖，避免个人选择影响管理口径。
- 不能代确认/代审批/代验收；点击条目只跳转。
- `PMS_P4_MANAGER_VIEW` 默认 0，P4b 后评估开启。

---

## 8. 接口

### 8.1 新增（10）

| # | 方法/路径 | 类型 | 说明 |
| --- | --- | --- | --- |
| P4-1 | `GET /api/workbench?scope=self\|team\|department&view=quadrants\|list` | 新增 | 聚合：计数 + 四象限 + 来源状态 |
| P4-2 | `GET /api/work-items?quadrant=&source=&state=active\|snoozed\|done&q=&page=&size=` | 新增 | 完整列表/筛选/搜索；默认 50，最大 200 |
| P4-3 | `GET /api/work-items/counts?scope=` | 新增 | 仅计数；顶栏/轮询用 |
| P4-4 | `GET /api/work-items/history?state=done\|snoozed&from=&to=&page=` | 新增 | 个人历史 |
| P4-5 | `POST /api/work-items/:key/snooze` | 新增 | `{preset,until?,note?}` |
| P4-6 | `POST /api/work-items/:key/done` | 新增 | `{note?,expectedVersion?}`；按矩阵执行源动作 |
| P4-7 | `POST /api/work-items/:key/restore` | 新增 | `{clear:'done'\|'snooze'\|'quadrant'\|'all'}` |
| P4-8 | `PATCH /api/work-items/:key/state` | 新增 | `{quadrant?,rank?,expectedUpdatedAt?}` |
| P4-9 | `POST /api/work-items/batch` | 新增 | `{action,keys[],payload}`；≤50 |
| P4-10 | `GET /api/workbench/sources` | 新增 | 来源目录/状态/错误/最后聚合时间 |

### 8.2 既有接口

| 接口 | 处理 |
| --- | --- |
| `GET /api/overview` | 保留一版；`Deprecation: true` + `Link: /api/workbench`；前端 P4 不再调用 |
| `GET /api/notifications` | 增 `limit`、`summary=1`（未读数/最近 5 条）；`/notifications` 页沿用 |
| `GET /api/alerts`、`/api/alerts/:id/handle` | 不变；工作台 `done` 内部调用 |
| `POST /api/tasks/:id/apply-complete`、`/api/weekly-reports/:id/confirm` | 不变；工作台内部调用 |

### 8.3 错误码

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `WORK_ITEM_ACTION_UNSUPPORTED` | 该来源不支持 done |
| 400 | `WORK_ITEM_BATCH_TOO_LARGE` | 超过 50 条 |
| 403 | `WORKBENCH_SCOPE_FORBIDDEN` | 管理者视图越权 |
| 404 | `WORK_ITEM_NOT_FOUND` | key 不存在/不可见 |
| 409 | `WORK_ITEM_STALE` | `sourceVersion` 变化 |
| 409 | `WORK_ITEM_STATE_CONFLICT` | 个人状态并发 |
| 409 | `WORK_ITEM_SOURCE_CLOSED` | 源已关闭，不能恢复 |
| 409 | `WORK_ITEM_ALREADY_DONE` | 幂等返回当前状态 |
| 409 | `WORK_ITEM_SNOOZE_LIMIT` | 超过 30 天 |
| 503 | `WORKBENCH_SOURCE_DEGRADED` | 关键来源全部失败 |

---

## 9. 权限、范围与通知

### 9.1 权限与范围

| 权限码 | 用途 | 默认 |
| --- | --- | --- |
| `workbench:view` | 进入我的工作 | 全部登录用户 |
| `workbench:viewTeam` | 管理者视图（只读） | 部门负责人 |
| `workbench:admin` | 查看全员历史/审计 | `system:audit` |

- 个人操作（稍后/完成/移动/恢复）只需登录 + 源实体权限；不额外设权限码。
- 源动作权限仍由原模块校验：审批节点、验收人、周报确认人、Issue 负责人、任务责任人。
- `scope=self` 永远只返回本人；`scope=team/department` 只读，且需要 `workbench:viewTeam`。
- MCP：`get_my_workspace` 只读本人；不支持 snooze/done（个人视图操作留给 UI，避免 Agent 代做）。

### 9.2 通知

- **不新增待办类通知模板**：审批、验收、Issue、周报、点检、预警沿用各域已有通知；工作台只消费，不重复推送。
- 顶栏收件箱读现有 `notifications`：未读数、最近 5 条、全部通知页；点击标记已读并跳转。
- 通知与待办分开计数：`unreadNotifications` 不并入 `counts.total`；同一事项“有新通知”不等于“待办未完成”。
- 通知深链到工作台时带 `?item=issue:88` 定位并高亮；源已关闭则提示“该事项已处理”。
- 可选每日摘要 `workbench.daily_digest`（默认关闭）：08:30 汇总“今天到期/待确认/逾期”，走 P1 通知偏好与静默时段；P4c 评估。

---

## 10. 数据模型、迁移、开关、回滚

### 10.1 `workItemStates`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `userId` | INTEGER | `systemUsers.id` |
| `itemKey` | TEXT | 如 `task:41` |
| `source` | TEXT | 主来源快照 |
| `sourceId` | TEXT | 源 ID |
| `state` | TEXT | `active/snoozed/done` |
| `quadrantOverride` | TEXT NULL | `q1_do/q2_schedule/q3_quick/q4_later` |
| `rankOverride` | INTEGER NULL | 象限内排序 |
| `snoozedUntil` | TEXT NULL | — |
| `snoozeCount` | INTEGER | 0 |
| `doneAt` / `doneBy` | TEXT | — |
| `note` | TEXT | ≤200 |
| `sourceVersion` | TEXT | 操作时源版本 |
| `titleSnapshot` | TEXT | 历史展示 |
| `sourceSnapshot` | TEXT(JSON) | 历史展示 |
| `createdAt` / `updatedAt` | TEXT | — |

索引与唯一键：

- `ux_work_item_user_key (userId, itemKey)`
- `idx_work_items_user_state (userId, state, snoozedUntil)`
- `idx_work_items_user_quadrant (userId, quadrantOverride, rankOverride)`
- `idx_work_items_done (userId, doneAt DESC)`

### 10.2 迁移

1. 建 `workItemStates` 与索引。
2. 种子权限码 `workbench:view`、`workbench:viewTeam`、`workbench:admin`，并挂到对应菜单/角色。
3. 不预置待办数据；首次访问按自动评分生成。
4. 写 `schemaMeta.p4.workbench=2026.12.p4.workbench`。
5. 失败回滚，不阻塞启动（工作台可降级到 `/api/overview`）。

### 10.3 开关

| 开关 | 默认 | 0 时 |
| --- | --- | --- |
| `PMS_P4_WORKBENCH` | 1 | `/workbench` 与 `/api/workbench` 404，前端回旧工作台 |
| `PMS_P4_STATE` | 1 | 只读：snooze/done/move 返回 403，仍可看四象限 |
| `PMS_P4_MANAGER_VIEW` | 0 | 隐藏团队/部门视图 |
| `PMS_P4_MERGE_INBOX` | 1 | 保留一级「消息」菜单，不显示顶栏收件箱 |

### 10.4 回滚

- 停用 `PMS_P4_WORKBENCH`，恢复 `/api/overview` + 旧 Dashboard 组件；`workItemStates` 保留。
- 回滚不清个人状态；重新开启后继续生效。
- 回滚验收：旧工作台可加载；消息一级菜单恢复；P1–P3 无 500；`/api/overview` 字段不变。

---

## 11. 前端

### 11.1 页面

```
/workbench
  Header（我的工作 + 日期 + 刷新 + 视图切换 四象限/列表）
  CountStrip（总数 / 逾期 / 今天 / 待确认；点击筛选）
  QuadrantGrid（2×2）
    Q1 现在做（count + top 5 + 查看全部）
    Q2 计划做
    Q3 尽快清掉
    Q4 有空再看
  Tabs（进行中 / 已稍后 / 已完成）
  Drawer（待办详情 + 来源上下文 + 操作）
```

- 默认四象限；列表视图保留筛选/排序/批量。
- 顶部计数与象限角标来自同一 `counts`；不在前端重算。
- 每条卡片：类型徽标、标题、项目/编号、截止/逾期、分数原因、主按钮、更多菜单。
- 抽屉：来源实体摘要、为什么在这里（评分原因）、操作（打开/稍后/完成）、最近动态链接。

### 11.2 交互

- 拖拽：跨象限写覆盖；象限内排序；拖到“已稍后”= 明天 09:00。
- 键盘：`1–4` 移到象限、`S` 稍后、`D` 完成（支持时）、`Enter` 打开、`/` 搜索。
- 批量：框选/Shift 多选，底部操作条；显示成功/失败。
- 移动端：四象限纵向堆叠，拖拽降级为“移动到…”菜单。
- 轮询：页面可见每 60 秒刷新 `counts`；操作后局部更新，不整页刷新。
- 空态：单象限空给“本象限已清空”；全部空给“今天没有待办”，不隐藏象限。

### 11.3 状态

| 状态 | 呈现 |
| --- | --- |
| 加载 | 计数条 + 四象限各自 skeleton |
| 空 | 象限级空态；全部空态带“写日报/看项目”入口 |
| 错 | 单源降级条 + 其他象限正常；全错给重试 |
| 无权限 | 管理者视图 403 → 提示 + 回到“我的” |
| 冲突 | 409 保留卡片，提示“状态已变化，已刷新” |
| 完成中 | 按钮 loading 保持宽度；成功后卡片淡出 + toast + 计数减一 |

### 11.4 规范

- 新代码 0 处 hex/rgb、0 处 `window.confirm`；稍后/完成用统一 `Menu`/`DangerConfirm`。
- 卡片、徽标、空态、Drawer、批量条全部复用前端规范组件。
- 首屏 1440×900 四象限均可见；不出现横向滚动。

---

## 12. 测试与完成标准

### 12.1 单元

- 评分：每个来源的基础分、加成、封顶；59/60 边界；权重与排序。
- 象限：自动分类、手动覆盖优先、恢复自动、rank 插入。
- 合并：alert+issue、alert+task、任务逾期+任务；`primarySource` 计数。
- 状态：稍后到期回归、重复稍后、完成/恢复、30 天限制。
- 完成矩阵：task/weekly/alert 成功；其余 400。
- `sourceVersion` 变化导致重现；已关闭源不可恢复。
- 计数不变量：`total = q1+q2+q3+q4 = Σ bySource`。

### 12.2 集成

- 九个适配器各造 2 条，四象限与来源筛选一致。
- 审批/验收/周报权限：非确认人不能确认；非验收人不能验收。
- 任务 done → 验收申请；退回后待办重现。
- 周报 done → 确认；有异议时 409 并跳转。
- 预警 done → 已处理；合并条目只减一条。
- 批量 50 条部分失败，返回逐条结果。
- 源实体删除后历史仍可读。
- 管理者视图只读、范围正确、无个人备注泄露。

### 12.3 性能

- `/api/workbench` 500 条待办 p95 ≤300ms；`/counts` ≤150ms。
- 每个适配器 1 条聚合 SQL；查询数不随待办数增长。
- 首屏 1 个聚合请求 + 可选通知摘要；不逐条请求。

### 12.4 UI

- 1440×900 四象限全可见；计数与列表一致。
- 拖拽、键盘、移动端移动菜单可用。
- 批量、稍后、完成、恢复三态正确。
- 消息降顶栏后，`/notifications` 仍可用；未读与待办分开。
- 空/错/降级/无权限/冲突五态齐全。

### 12.5 回归

- P1 审批、P2 看板/详情、P3 周报关键用例全通过；P2 154 条、P3 用例 0 失败。
- 旧 `/api/overview` 与旧工作台在开关关闭时可用。

### 12.6 P4 完成标准（一句话）

**用户打开「我的工作」即看到四象限与唯一计数；八个来源组、九个适配器无遗漏、无重复；稍后/完成/跳转/批量可用且留痕；消息降为顶栏收件箱；管理者视图可选只读；刷新与跨页计数始终一致。**

硬指标：

- [ ] 九个适配器覆盖率 100%，同一实体重复计数 0。
- [ ] `total = q1+q2+q3+q4 = Σ bySource`，自动化对账 0 误差。
- [ ] 首屏四象限全可见；≤3 次点击处理任一待办。
- [ ] 审批/验收 0 内联写操作；任务完成 100% 走验收申请。
- [ ] 稍后/完成/恢复/移动审计 100%。
- [ ] 旧工作台回滚可用；P1–P3 回归 0 失败。

---

## 13. 待拍板

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | 象限阈值与权重 | A 60/60、0.6/0.4；B 50/50；C 可配多套 | **A**：先固定，配置进 appConfig，后续再调 |
| Q2 | 手动覆盖生命周期 | A 一直保留到手动恢复；B 源变化即恢复自动 | **A**：人比公式懂上下文；源关闭 30 天后清理 |
| Q3 | 任务“完成”语义 | A 提交验收申请；B 只跳转；C 直接 100% | **A**：不破坏验收即 100%；C 禁止 |
| Q4 | 审批/验收是否内联 | A 只跳转；B 内联通过/退回 | **A**：清单、证据、权限不应被工作台绕过 |
| Q5 | 消息是否合并 | A 降顶栏、`/notifications` 保留；B 保持一级菜单 | **A**：通知≠待办 |
| Q6 | 管理者视图 | A 默认关闭、P4b 后评估；B 默认开启 | **A**：先保证个人体验与权限边界 |
| Q7 | 我提交的需求/版本 | A “我发起的”二级标签，不评分；B 作为来源进象限 | **A**：跟踪不等于要做，避免污染象限 |
| Q8 | 预警合并 | A 能挂实体就合并；B 永远独立 | **A**：减少重复提醒 |
| Q9 | 完成历史保留 | A 90 天；B 永久；C 30 天 | **A**：够用且可控；审计另行保留 |
| Q10 | 刷新方式 | A 60 秒轮询；B SSE 实时 | **A**：实现简单、100+ 用户足够；SSE 后评估 |
| Q11 | 默认落地页 | A `/workbench`；B 保持 `/` 旧页 | **A**：P4 目标就是一屏看清 |

---

## 14. 分期

| 批次 | 内容 | 出口 |
| --- | --- | --- |
| **P4a 后端聚合** | `workItemStates`；八适配器；评分/象限；`/api/workbench`、`/api/work-items`、counts/history/snooze/done/restore/state/batch/sources；`/api/overview` 废弃标记；单元/集成测试 | 接口可用、计数 0 误差；旧工作台可回滚 |
| **P4b 前端** | `/workbench` 四象限；拖拽/键盘/批量；顶栏收件箱；导航合并；旧 Dashboard 下线；移动端；UI 验收 | 四象限上线、消息降级、P4 完成标准达成 |
| **P4c 可选** | 管理者视图；每日摘要；保存视图；SSE | 视 P4b 反馈决定 |

顺序理由：先统一数据与计数，前端才不会把多套口径带进新页面；导航合并放最后，避免灰度期用户找不到入口。

---

## 附录 A：接口清单（10）

| 组 | 编号 |
| --- | --- |
| 聚合 | P4-1 `/api/workbench`、P4-3 `/api/work-items/counts`、P4-10 `/api/workbench/sources` |
| 列表/历史 | P4-2 `/api/work-items`、P4-4 `/api/work-items/history` |
| 操作 | P4-5 snooze、P4-6 done、P4-7 restore、P4-8 state、P4-9 batch |

## 附录 B：来源与动作矩阵

| source | 进象限 | 稍后 | 完成 | 批量完成 |
| --- | --- | --- | --- | --- |
| task | ✓ | ✓ | 提交验收 | ✓ |
| approval | ✓ | ✓ | — | — |
| acceptance | ✓ | ✓ | — | — |
| issue | ✓ | ✓ | — | — |
| weekly | ✓ | ✓ | 确认 | ✓ |
| milestone | ✓ | ✓ | — | — |
| dept_checkin | ✓ | ✓ | — | — |
| alert | ✓ | ✓ | 处理 | ✓ |
| daily | ✓ | ✓ | — | — |

## 附录 C：`PMS_P4_*` 开关

| 开关 | 默认 | 0 时 |
| --- | --- | --- |
| `PMS_P4_WORKBENCH` | 1 | 工作台接口/页面 404，回旧版 |
| `PMS_P4_STATE` | 1 | 只读四象限，禁用稍后/完成/移动 |
| `PMS_P4_MANAGER_VIEW` | 0 | 隐藏团队/部门视图 |
| `PMS_P4_MERGE_INBOX` | 1 | 保留一级「消息」，不显示顶栏收件箱 |
