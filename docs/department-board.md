# PMS P2 部门看板契约

> 版本：v1（2026-12-16）。本轮只写契约，不改代码。
> 配套：[pms-p2-contract.md](./pms-p2-contract.md)（状态机、里程碑、四页签、统一口径）、[traceability.md](./traceability.md)。
> 目标：部门负责人一页看清本部门交付状态，3 次点击下钻到单项目风险项，双周点检 30 秒完成且留痕可追溯。

---

## 0. 一页结论

- **入口**：项目组二级 `/board`，不是新的一级模块；与项目列表的看板视图共用卡片组件，但固定部门范围与指标头。
- **范围**：`dataScope` 五档 + 部门负责人身份双重判定；`departmentAndSub` 默认含下级，可切“仅本部门”。
- **指标**：11 项，全部服务端计算，口径与列表/详情同源；每个数字可点开看构成。
- **下钻**：右侧抽屉展示项目快照（进度、成熟度、Issue、里程碑、最近 3 次点检、周状态、链路），不离开看板。
- **点检**：双周按项目记录结论、风险、行动项；快照服务端生成，追加不覆盖；逾期提醒进站内与工作台。
- **导出**：部门项目清单 + 点检清单 CSV，带口径说明；超 5000 行拒绝。
- **只读**：看板与点检都不改项目、任务、进度；点检只写快照与事件。

---

## 1. 角色、权限与范围

### 1.1 可见条件

| 条件 | 规则 |
| --- | --- |
| 登录 | 必须 |
| `dataScope` | `all / departmentAndSub / department` 可进；`project / self` 返回 403 `BOARD_FORBIDDEN` |
| 身份 | `departments.managerId = 当前用户`，或持有 `board:view`，或 `dataScope=all` |
| 部门参数 | 缺省取“我负责的部门”；`all` 可取任意；其他档位只能取本部门/下级 |
| 越权 | 其他部门 → 403 `DEPARTMENT_FORBIDDEN`；不可见项目 → 404 |

- `board:view` 建议授予部门负责人角色；不给普通成员，避免部门数据扩散。
- 部门负责人即使不是项目成员，也能看本部门全部项目；但**不能**改项目、任务、进度。
- `departmentAndSub` 的部门集合用递归 CTE 展开，深度上限 8；停用部门不出现，但历史项目仍计入其上级汇总并标注“已停用”。

### 1.2 数据范围口径

| 档位 | 可看部门 | 下钻项目 |
| --- | --- | --- |
| `all` | 全部，可切换 | 全部 |
| `departmentAndSub` | 本部门 + 下级 | 这些部门的项目 ∪ 我负责/参与的项目 |
| `department` | 本部门 | 本部门项目 ∪ 我负责/参与的项目 |
| `project` / `self` | 不支持 | — |

- 范围收窄时页面顶部固定提示条：“当前仅显示本部门及下级（3 个部门）”。
- `canViewAll=false` 时不显示“全部部门”选项。
- 部门筛选与 URL 同步：`?departmentId=2&period=2026-12-07`；刷新/分享保持。

---

## 2. 指标定义（服务端唯一口径）

> 所有指标默认统计窗口为“当前双周”（`periodStart/periodEnd`），另有 `window=30|60|90|custom` 可覆盖时间相关指标。返回 `metrics.generatedAt` 与 `metrics.window`。

| # | 指标 | 公式 | 说明 |
| --- | --- | --- | --- |
| M1 | 项目数 | 按状态计数：`planning/in_progress/on_hold/completed/aborted`；`active = planning + in_progress + on_hold` | 与列表 `counts` 同源 |
| M2 | 按期率 | `1 - overdueActive / inProgress`；`overdueActive = endDate < today && status=in_progress` | `on_hold` 不计分母；无进行中返回 `null` |
| M3 | 风险项目 | `red = health.level='red'`；`yellow` 同；附前 5 个项目 | 健康分由统一批算 |
| M4 | 平均确认进度 | `Σ项目已确认BAC / Σ项目BAC`；无任务项目不计 | 同时返回分段分布：`0–25/26–50/51–75/76–99/100` |
| M5 | 里程碑达成 | `achieved / (achieved + missed)`；`dueSoon = dueDate ∈ [today, today+14] && 未达成`；`missed` 含“到期未达成” | 仅统计窗口内有 `dueDate` 的里程碑 |
| M6 | 点检覆盖率 | `有本周期点检的项目 / active 项目`；`overdue = 本周期已逾期未点检` | 分子按最新 `revision` 去重 |
| M7 | Issue | `open = status∈{open,in_progress}`；`p0p1 = open && severity∈{P0,P1}`；`overdue = open && dueDate<today`；`blocking = type='blocker' && open` | 与 Issue 列表计数同源 |
| M8 | 验收积压 | `pending` 验收数；受影响项目数 | 来自 `taskAcceptances` |
| M9 | 周状态覆盖率 | `本周有 status_update 的 active 项目 / active` | 周一 09:00 后统计上周 |
| M10 | 任务风险 | `overdue`（到期未完成）、`blocked`（`blocked=1`）任务数 | 仅 active 项目 |
| M11 | 数据新鲜度 | 各来源最大 `updatedAt`：项目、任务、Issue、点检 | 页脚展示“数据截至 …” |

规则：

- 所有计数在应用筛选（部门/负责人/状态/健康/时间窗）后计算，`total` 为当前范围总数。
- 指标卡可点：M1→按状态筛选；M3→健康筛选；M5→里程碑延期列表；M6→待点检清单；M7→Issue 列表（带部门参数）。
- 分母为 0 时返回 `null`，前端显示“—”，不显示 0%。
- `on_hold` 项目：计入项目数与风险，不计按期率分母，不计“逾期任务”分子。

---

## 3. 页面结构

```
PageHeader（部门 + 当前双周 + 导出）
ScopeNotice（范围收窄提示条，按需）
DeptStats（6 卡：项目数 / 按期率 / 风险项目 / 里程碑达成 / 点检覆盖率 / 未闭环 Issue）
SecondaryStats（4 项：平均进度 / 验收积压 / 任务风险 / 周状态覆盖率）
FilterBar（部门 | 负责人 | 状态 | 健康 | 时间窗 | 只看我需要点检 | 搜索）
LaneBoard（按状态或负责人泳道 + 项目卡）
Drawer（项目快照 + 最近点检 + 记录点检 + 跳转详情）
Footer（口径说明 + 数据截至 + Pager）
```

### 3.1 筛选

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `departmentId` | number | 我的部门 | 受 §1.2 约束；`all` 可切“全部部门” |
| `includeSub` | 0\|1 | 1 | `departmentAndSub` 可关 |
| `owner` | string | — | 负责人 |
| `status` | csv | — | 五态 |
| `health` | `green/yellow/red` | — | — |
| `window` | `30/60/90/custom` | 当前双周 | 影响里程碑/Issue 时间指标 |
| `mineCheckin` | 0\|1 | 0 | 只看我需要点检 |
| `q` | string | — | 项目名/编号 |
| `groupBy` | `status/owner` | `status` | 泳道 |
| `sort` | `attention/dueDate/progress/updatedAt` | `attention` | 同列表 attention 规则 |
| `page/size` | number | 1/20 | 泳道内分页 |

### 3.2 项目卡

| 字段 | 说明 |
| --- | --- |
| 名称 + 编号 + 部门徽标 | 三处统一 `DepartmentBadge` |
| 负责人 | 头像 + 姓名 |
| 进度 | `确认 72% / 自报 80%`；逾期红字 |
| 健康 | 分数 + 档位色 |
| 里程碑 | `3/5 达成 · 下次 12-28` |
| 最近点检 | `12-14 顾行 · 正常` / `待点检` / `逾期 2 天` |
| Issue | `未闭环 6 · P0 1` |
| 下一步 | 一条，来自 `summary.nextActions[0]` |
| 交互 | 点击开抽屉；`Enter` 打开；`O` 进详情；右键同抽屉 |

### 3.3 下钻抽屉

区块顺序：

1. **项目快照**：状态/子状态、三进度、健康分与维度、EVM 摘要、剩余天数。
2. **问题构成**：按状态/严重度分布 + 最近 5 条。
3. **里程碑**：最近 5 条（名称、计划、达成、信心、最近点检）。
4. **最近点检**：最近 3 次（周期、结论、点检人、时间、风险摘要）。
5. **周状态**：最新一句话 + 更新时间 + 是否逾期。
6. **链路**：需求、版本、Issue 数量，点击跳实体。
7. **动作**：`记录点检`（主）、`打开项目`（次）、`查看全部点检`。

抽屉不发额外请求：下钻接口一次返回以上数据。

---

## 4. 双周点检

### 4.1 周期

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `managementCheckinCycleDays` | 14 | 双周 |
| `managementCheckinAnchorDate` | `2027-01-04` | 周一；周期起点 |
| `managementCheckinGraceDays` | 3 | 周期结束后宽限 |
| `managementCheckinRemindHour` | 09:00 | 每日提醒时间 |

- `periodStart = anchor + 14×n`；`periodEnd = periodStart + 13`。
- `checkinDue = periodEnd + grace`；`overdue = today > checkinDue && 本周期无记录`。
- 状态：`done / due / overdue / not_required`（`completed/aborted` 项目为 `not_required`）。

### 4.2 30 秒流程

1. 抽屉内点“记录点检”。
2. 只填 4 项：
   - 结论：`正常推进 / 需要关注 / 存在风险`（三选一，必填）；
   - 风险：默认带出健康度 `reasons`，可删改；
   - 行动项 / 下一步：各一行，可空；
   - 备注：可空。
3. 其余只读快照（进度、健康、里程碑、Issue）由服务端生成。
4. 提交后卡片即时变 `done`，toast + 事件；不刷新整页。
5. “无变化”快捷：结论默认 `正常推进`、风险为空，一键提交。

### 4.3 快照字段

| 快照 | 字段 | 来源 |
| --- | --- | --- |
| `progressSnapshot` | `confirmed,self,expected,taskDone,taskTotal,projectVersion` | `ProjectSummary` |
| `healthSnapshot` | `score,level,reasons,source` | 统一健康批算 |
| `milestoneSnapshot` | `total,achieved,missed,nextDueDate,confidence` | 里程碑聚合 |
| `issueSnapshot` | `open,blocking,overdue` | Issue 聚合 |

- 客户端只传 `conclusion/risks/actions/nextSteps/note/expectedVersion`。
- 提交时服务端重算；与 `expectedVersion` 不一致 → 409 `CHECKIN_SNAPSHOT_STALE`，返回最新快照与差异字段；前端展示“数据已更新”并允许一键用最新快照重提。
- 同周期修正 → `revision+1` 追加；历史保留，列表取最新 revision。
- 不可改、不可删；管理员作废需原因并写审计。

### 4.4 提醒与升级

| 时机 | 动作 |
| --- | --- |
| 周期结束日 09:00 | 站内通知部门负责人 + 项目负责人：`待点检 N 个项目` |
| 逾期第 1 天 09:00 | 再提醒一次，标签“已逾期” |
| 逾期第 7 天 | 抄送 `system:audit` 管理员；事件 `management_checkin.overdue` |
| 点检完成 | 停止提醒；事件 `management_checkin.created` |

- 每 `(departmentId, projectId, periodStart)` 最多 2 次常规提醒 + 1 次升级。
- 提醒进工作台（P4 消费），不单独刷消息流。

---

## 5. 接口

### 5.1 `GET /api/board/departments/:departmentId`

请求参数：§3.1（除 `page` 外均生效；泳道内部分页用 `laneSize`）。

响应 `200`：

```json
{
  "department": { "id": 2, "name": "工控研发部", "parentId": 1, "manager": "林一", "status": "active" },
  "scope": { "dataScope": "departmentAndSub", "departmentIds": [2, 3], "includeSub": true, "canViewAll": false,
    "note": "当前仅显示本部门及下级（2 个部门）" },
  "period": { "start": "2026-12-07", "end": "2026-12-20", "cycle": "biweekly", "checkinDue": "2026-12-23" },
  "metrics": {
    "projects": { "total": 24, "planning": 3, "in_progress": 16, "on_hold": 2, "completed": 2, "aborted": 1, "active": 21 },
    "onTimeRate": 0.81,
    "risk": { "red": 3, "yellow": 5, "top": [{ "id": 12, "code": "PM-2026-012", "name": "客户 360", "level": "red", "score": 48 }] },
    "progress": { "weighted": 63, "buckets": [2, 3, 6, 4, 1] },
    "milestones": { "achieved": 9, "missed": 3, "rate": 0.75, "dueSoon": 4 },
    "checkins": { "coverage": 0.71, "done": 15, "due": 4, "overdue": 2 },
    "issues": { "open": 38, "p0p1": 4, "overdue": 7, "blocking": 2 },
    "acceptance": { "pending": 12, "projects": 5 },
    "statusUpdate": { "coverage": 0.62 },
    "tasks": { "overdue": 9, "blocked": 3 },
    "generatedAt": "2026-12-16T10:30:00+08:00"
  },
  "lanes": [
    { "key": "in_progress", "label": "进行中", "count": 16, "hasMore": false,
      "items": [
        { "id": 12, "code": "PM-2026-012", "name": "客户 360 视图升级", "departmentId": 2, "departmentName": "工控研发部",
          "owner": "顾行", "status": "in_progress", "subState": "running",
          "progress": { "confirmed": 72, "self": 80, "expected": 78 },
          "health": { "score": 58, "level": "yellow" },
          "milestone": { "total": 5, "achieved": 3, "nextDueDate": "2026-12-28", "nextName": "UAT 通过" },
          "checkin": { "status": "due", "lastAt": "2026-12-02", "lastBy": "林一", "due": "2026-12-23" },
          "issue": { "open": 6, "p0p1": 1, "overdue": 2 },
          "statusUpdate": { "state": "at_risk", "updatedAt": "2026-12-11", "due": false },
          "nextAction": { "key": "milestone_checkpoint", "label": "12-28 前点检 UAT" },
          "daysLeft": 24, "updatedAt": "2026-12-16T09:12:00+08:00" }
      ] }
  ],
  "query": { "departmentId": 2, "includeSub": true, "status": [], "health": null, "owner": null, "window": "current", "mineCheckin": 0, "q": "", "groupBy": "status", "sort": "attention" },
  "generatedAt": "2026-12-16T10:30:00+08:00"
}
```

规则：

- `lanes[].count` 为当前筛选下该组总数；`items` 最多 `laneSize`（默认 20，最大 50）。
- `metrics` 与 `lanes` 同一请求内同一份聚合结果，禁止两次查询口径漂移。
- 不可见项目不返回；部门不存在 404 `DEPARTMENT_NOT_FOUND`。

### 5.2 `GET /api/board/departments/:departmentId/projects/:projectId`

下钻抽屉，一次返回：

```json
{
  "project": { "id": 12, "code": "PM-2026-012", "name": "客户 360 视图升级", "owner": "顾行", "status": "in_progress",
    "subState": "running", "progress": { "confirmed": 72, "self": 80, "expected": 78 }, "daysLeft": 24 },
  "health": { "score": 58, "level": "yellow", "reasons": ["里程碑「UAT 通过」预计延期 6 天"], "source": "auto",
    "dimensions": [{ "key": "schedule", "label": "进度", "score": 40 }, { "key": "milestone", "label": "里程碑", "score": 55 }] },
  "evm": { "bac": 320, "ac": 210, "pv": 240, "ev": 198, "spi": 0.83, "cpi": 0.94 },
  "issues": { "counts": { "open": 6, "in_progress": 2, "resolved": 1, "closed": 9, "p0p1": 1, "overdue": 2 },
    "recent": [{ "id": 88, "code": "IS-2026-088", "title": "登录超时", "severity": "P1", "status": "open" }] },
  "milestones": { "summary": { "total": 5, "achieved": 3, "missed": 0, "nextDueDate": "2026-12-28" },
    "items": [{ "id": 3, "name": "UAT 通过", "dueDate": "2026-12-28", "status": "in_progress", "confidence": "medium", "progress": 68 }] },
  "checkins": { "status": "due", "due": "2026-12-23",
    "recent": [{ "id": 41, "periodStart": "2026-11-23", "conclusion": "on_track", "checkinBy": "林一", "createdAt": "2026-12-02T10:00:00+08:00", "risks": "接口联调延后" }] },
  "statusUpdate": { "state": "at_risk", "summary": "接口联调延后 5 天，本周补测", "updatedAt": "2026-12-11", "due": false },
  "links": { "requirements": [{ "id": 1024, "code": "REQ-2026-024", "title": "客户 360", "isPrimary": true }],
    "versions": [{ "id": 7, "version": "V3.2.0", "status": "approved" }],
    "issues": { "count": 18 } },
  "capabilities": { "recordCheckin": true, "openProject": true }
}
```

- 项目必须属于该部门（含下级）且在调用者范围；否则 404 `PROJECT_NOT_FOUND`。
- 抽屉只读；`recordCheckin` 为唯一写动作，走 C4。

### 5.3 `GET /api/board/departments/:departmentId/checkins`

参数：`periodStart`（默认当前周期）、`status=done|due|overdue|all`、`projectId`、`owner`、`page/size`。

响应：

```json
{
  "period": { "start": "2026-12-07", "end": "2026-12-20", "due": "2026-12-23" },
  "items": [
    { "projectId": 12, "code": "PM-2026-012", "name": "客户 360", "owner": "顾行",
      "status": "due", "lastCheckin": { "id": 41, "periodStart": "2026-11-23", "conclusion": "on_track", "checkinBy": "林一", "createdAt": "2026-12-02T10:00:00+08:00" },
      "snapshotDiff": { "confirmed": 5, "healthScore": -8 } }
  ],
  "summary": { "total": 21, "done": 15, "due": 4, "overdue": 2 },
  "page": 1, "size": 20
}
```

- `snapshotDiff` 为“上次点检 → 当前”的差值，用于快速判断变化；无历史时为 `null`。

### 5.4 `POST /api/management-checkins`

```json
{
  "projectId": 12,
  "expectedVersion": 12,
  "conclusion": "at_risk",
  "risks": "接口联调延后 5 天",
  "actions": "测试环境本周补齐",
  "nextSteps": "12-23 前完成 UAT",
  "note": ""
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `projectId` | 是 | 项目必须属于部门且在范围 |
| `expectedVersion` | 是 | 项目版本，防快照过期 |
| `conclusion` | 是 | `on_track/at_risk/off_track` |
| `risks/actions/nextSteps` | 否 | 各 ≤800 |
| `note` | 否 | ≤500 |

响应 `201`：

```json
{ "checkin": { "id": 42, "periodStart": "2026-12-07", "periodEnd": "2026-12-20", "revision": 1,
  "conclusion": "at_risk", "progressSnapshot": { "confirmed": 72, "self": 80, "expected": 78, "taskDone": 18, "taskTotal": 25, "projectVersion": 12 },
  "healthSnapshot": { "score": 58, "level": "yellow", "reasons": ["..."], "source": "auto" },
  "milestoneSnapshot": { "total": 5, "achieved": 3, "missed": 0, "nextDueDate": "2026-12-28", "confidence": "medium" },
  "issueSnapshot": { "open": 6, "blocking": 2, "overdue": 2 },
  "checkinBy": "林一", "createdAt": "2026-12-16T10:40:00+08:00" },
  "revision": 1, "next": { "status": "done", "due": "2026-12-23" } }
```

错误：

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `INVALID_ARGUMENT` | 枚举/长度非法 |
| 403 | `BOARD_FORBIDDEN`、`DEPARTMENT_FORBIDDEN` | 非本部门/无权限 |
| 404 | `PROJECT_NOT_FOUND` | 不存在/不可见 |
| 409 | `CHECKIN_SNAPSHOT_STALE` | `expectedVersion` 过期，返回最新快照 |
| 409 | `CHECKIN_PERIOD_CLOSED` | 周期已关闭（超过 2 个周期） |
| 409 | `CHECKIN_REVISION_CONFLICT` | 并发提交，客户端需带最新 revision 重试 |

### 5.5 `GET /api/management-checkins`

参数：`departmentId`、`projectId`、`periodStart`、`page/size`。返回按 `revision DESC` 的全部记录，供“查看全部点检”与项目动态。

### 5.6 `GET /api/board/departments/:departmentId/export`

| 参数 | 说明 |
| --- | --- |
| `type` | `projects`（默认）/`checkins`/`metrics` |
| `format` | `csv`（默认，UTF-8 BOM） |
| 其余 | 同 §3.1 筛选 |

- 文件名：`board-<department>-<yyyyMMdd>.csv`。
- `projects` 列：编号、名称、部门、负责人、状态、子状态、确认进度、自报进度、计划进度、健康分、健康档、任务完成/总数、里程碑达成/总数、最近点检状态、Issue 未闭环、P0/P1、剩余天数、更新时间。
- `checkins` 列：项目编号、项目名称、周期起、周期止、结论、健康分、确认进度、里程碑达成、Issue 未闭环、风险、行动项、下一步、点检人、点检时间、revision。
- `metrics` 列：指标键、名称、值、口径、窗口。
- 首行 `# 口径：<部门范围>，数据截至 <时间>；本文件由 PMS 导出`；第二行表头。
- 行数 >5000 → 413 `EXPORT_TOO_LARGE`，提示收窄筛选。
- 导出写审计 `board_export`（部门、类型、筛选、行数）。

---

## 6. 三态与交互

| 状态 | 呈现 |
| --- | --- |
| 加载 | 指标卡 skeleton + 泳道独立 `LoadingBlock`；不整页 spinner |
| 空（部门无项目） | `EmptyState`：“本部门还没有项目” + 去项目列表 |
| 空（筛选无结果） | `EmptyState`：“没有符合条件的项目” + 清空筛选 |
| 无权限 | 页面级 `EmptyState`（ShieldOff + 角色说明），不显示指标与导出 |
| 错误 | 指标区与泳道各自 `ErrorBlock` + 重试；一个失败不拖垮另一个 |
| 视图切换 | 保留旧数据 + 局部 loading，禁止闪空态 |
| 点检中 | 提交按钮 loading 保持宽度；成功后卡片高亮 2 秒 |

键盘：

- `←/→` 切泳道，`↑/↓` 移卡片，`Enter` 开抽屉，`O` 进详情，`C` 记录点检，`/` 搜索。
- 抽屉 `Esc` 关闭；有未提交点检时二次确认。

手机/窄屏：

- 指标 6 卡降为 2×3；泳道横向滚动；卡片降级为单列；只保查看与点检。

---

## 7. 验收清单

- [ ] `dataScope` 五档：`project/self` 403；`department` 传其他部门 403；`all` 可切部门。
- [ ] 11 项指标可用页面数据复算，与列表/详情同项目字段 0 差异。
- [ ] 筛选后 `metrics` 与 `lanes.count` 同源；`count` 不等于当前渲染条数。
- [ ] 指标 → 项目卡 → 抽屉/详情 ≤3 次点击；抽屉一次请求。
- [ ] 点检 30 秒内完成；快照只读；并发修改返回 409 并给最新快照。
- [ ] 同周期修正生成 `revision=2`，历史可查。
- [ ] 逾期提醒每周期最多 2 次，7 天升级；点检后停止。
- [ ] 导出三种类型列完整、口径行存在；5001 行返回 413。
- [ ] 加载/空/无权限/错误四态齐全；视图切换不闪空。
- [ ] 部门徽标、进度条、健康色、点检时间线与全站一致。

---

## 8. 需要拍板的点

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| B1 | 默认是否含下级部门 | A 含下级可切；B 仅本部门 | **A** |
| B2 | 平均进度算法 | A BAC 加权；B 简单平均 | **A**：与项目主口径一致 |
| B3 | 点检周期锚点 | A `2027-01-04` 起 14 天；B 自然月 | **A**：跨月稳定 |
| B4 | 点检权限 | A `board:view` + 部门负责人；B 所有 `department` 档位 | **A**：避免部门数据扩散 |
| B5 | 导出格式 | A CSV（BOM）；B XLSX | **A**：无新依赖，Excel 可直接打开 |
| B6 | 逾期升级 | A 7 天抄送管理员；B 不升级 | **A**：点检是管理动作，需要兜底 |
