# PMS 项目管理 P1 接口契约与页面改造清单

> **已被 P1.1 取代**：项目列表/看板的当前契约以 `pms-p1.1-contract.md` 为准（会话身份、部门字段、五档 dataScope、canViewAll、批量/快速创建部门规则）。本文件仅作 M1 历史基线，不再作为开发依据。

> 范围：项目列表（列表视图 + 看板视图）、「我的」视图、服务端分页/筛选/排序、批量改负责人/优先级/归档、轻量快速创建。
> 不在 P1：时间线、视图收藏、项目详情改造、任务状态机、验收收件箱、活动流、登录收口。
> 本轮只出契约，不改代码。

---

## 0. 不变量

- 身份仍取请求头 `x-pms-user`（URL 编码），不引入登录。
- 项目可见性仍由角色 `dataScope` 决定；「我的」视图只做筛选，**不扩大可见范围**。
- 状态枚举、任务双进度、确认 90% 封顶、启动确认、基线锁定、变更审批全部不变。
- 只新增表和列，不重命名、不删除现有字段；迁移保持启动幂等 + 自动备份。
- 现有 `GET /api/projects` 无参调用必须保持旧行为（旧前端并行一个迭代）。

---

## 1. 通用约定

### 1.1 请求

- Base：`/api`，`Content-Type: application/json; charset=utf-8`
- 身份：`x-pms-user: <encodeURIComponent(姓名)>`；缺省时沿用现有默认身份（`CURRENT_USER`），P1 不新增 401 行为。
- 日期：`YYYY-MM-DD`；时间戳：ISO 8601（如 `2026-12-15T08:30:00.000Z`）
- 分页：`page` 从 1 开始；`size` 为每页条数。

### 1.2 错误信封

P1 新增/修改的接口统一返回：

```json
{
  "message": "项目已归档，请先恢复",
  "code": "PROJECT_ARCHIVED",
  "field": "ids",
  "details": { "projectId": 26 }
}
```

- `message` 必填，沿用现有前端 `ApiError.message` 读取方式。
- `code` 必填（P1 接口）；`field`、`details` 可选。
- 现有未改造接口保持 `{ message }`，前端 `ApiError.code` 允许为空。

### 1.3 错误码

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `INVALID_ARGUMENT` | 参数缺失/类型错误 |
| 400 | `INVALID_STATUS` / `INVALID_PRIORITY` / `INVALID_HEALTH` / `INVALID_MINE` / `INVALID_VIEW` | 枚举值不合法 |
| 400 | `INVALID_SORT` / `INVALID_ORDER` | 排序字段或方向不合法 |
| 400 | `INVALID_PAGE` / `INVALID_SIZE` | 分页参数越界 |
| 400 | `PROJECT_NAME_REQUIRED` | 快速创建名称为空或长度不在 2–80 |
| 400 | `INVALID_OWNER` | 负责人不是有效成员 |
| 400 | `INVALID_DATE_RANGE` | 结束日期早于开始日期 |
| 400 | `INVALID_TEMPLATE` / `INVALID_TEMPLATE_FIELDS` | 模板不合法 / blank 模板带了日期 |
| 400 | `BULK_LIMIT_EXCEEDED` | 批量 ids 超过 100 |
| 403 | `FORBIDDEN` | 缺少权限键，或不是项目负责人 |
| 404 | `PROJECT_NOT_FOUND` | 项目不存在或不在可见范围 |
| 409 | `PROJECT_LOCKED` | 项目状态不允许该动作（批量改负责人仅限规划中；改优先级不允许终态） |
| 409 | `PROJECT_ARCHIVED` | 已归档项目不允许改负责人或优先级 |
| 409 | `PROJECT_NOT_ARCHIVABLE` | 非终态项目不允许归档 |
| 500 | `INTERNAL_ERROR` | 未预期异常 |

### 1.4 权限

| 接口 | 权限键 | 行级规则 |
| --- | --- | --- |
| `GET /api/projects` | 无 | 按 `dataScope` 过滤可见项目 |
| `GET /api/projects/board` | 无 | 同上 |
| `POST /api/projects/quick` | `project:create` | 负责人必须是有效成员 |
| `POST /api/projects/bulk` | `project:settings` | 每个项目需为负责人，或 `dataScope=all` |

- 缺少权限键：整请求 403 `FORBIDDEN`。
- 批量中部分项目不满足行级规则：HTTP 200，逐项进入 `failed`。
- 已归档项目只读；由于 P1 只允许终态项目归档，终态本来已只读，不额外改动写接口。

---

## 2. 数据模型变更

### 2.1 新增列（`projects`）

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `archivedAt` | TEXT NULL | NULL | 归档时间；NULL 表示未归档 |
| `archivedBy` | TEXT NULL | NULL | 归档操作人 |

### 2.2 新增索引

- `idx_projects_archived_status (archivedAt, status)`
- `idx_projects_owner (owner)`
- `idx_projects_status_updated (status, updatedAt)`

### 2.3 schema 版本

- 新增 `schemaMeta(key TEXT PRIMARY KEY, value TEXT)`，写入 `projects=2026.12.p1`。
- 迁移只做 `ALTER TABLE ... ADD COLUMN`（列不存在时）与 `CREATE INDEX IF NOT EXISTS`。

---

## 3. `ProjectListItem`（列表与看板共用）

| 字段 | 类型 | 空 | 说明 |
| --- | --- | --- | --- |
| `id` | number | 否 | 项目 ID |
| `code` | string | 否 | 项目编号 |
| `name` | string | 否 | 项目名称 |
| `description` | string | 否 | 项目概述，可为空串 |
| `goal` | string | 否 | 项目目标，可为空串 |
| `owner` | string | 否 | 负责人 |
| `status` | `planning\|in_progress\|on_hold\|aborted\|completed` | 否 | 项目状态 |
| `subState` | `startup_confirming\|change_reviewing\|running\|null` | 是 | 派生子状态 |
| `subStateLabel` | string | 否 | 子状态文案 |
| `subStateTone` | `Tone` | 否 | 子状态色调 |
| `changeReviewing` | boolean | 否 | 是否有在途变更 |
| `priority` | `P0\|P1\|P2\|P3` | 否 | 优先级 |
| `startDate` | string \| null | 是 | 开始日期 |
| `endDate` | string \| null | 是 | 截止日期 |
| `progress` | number | 否 | 确认进度（BAC 加权，0–100） |
| `selfProgress` | number | 否 | 自报进度（0–100） |
| `confirmedProgress` | number | 否 | 与 `progress` 同值，保留旧字段 |
| `expectedProgress` | number | 否 | 时间进度（0–100） |
| `health` | object | 否 | 见 3.1 |
| `taskStats` | object | 否 | `{total,done,inProgress,todo,blocked,overdue}` |
| `daysLeft` | number \| null | 是 | 剩余天数，负数表示逾期 |
| `myRole` | string \| null | 是 | 我与项目的关系文案 |
| `mergedCount` | number | 否 | 合并立项的需求数 |
| `activeChange` | object \| null | 是 | `{id,code,applicant,createdAt,itemCount,currentNode:{roleLabel,waitingDays}\|null}` |
| `pendingForMe` | object \| null | 是 | `{type:'change'\|'startup',label,since,link}`；`link=/projects/{id}?tab=overview` |
| `riskReasons` | string[] | 否 | 风险原因，无风险为空数组 |
| `dailyCoverage` | object \| null | 是 | `{date,expected,submitted,missing,missingNames,late,pending}` |
| `archivedAt` | string \| null | 是 | 归档时间 |
| `createdAt` | string | 否 | 创建时间 |
| `updatedAt` | string | 否 | 更新时间 |
| `capabilities` | object | 否 | `{edit,changeOwner,changePriority,archive,unarchive}` |

`capabilities` 计算口径：

- `edit`：未归档、非终态、且为负责人或 `dataScope=all`。
- `changeOwner`：`edit` 且 `status=planning`。
- `changePriority`：`edit`。
- `archive`：`status in (completed, aborted)`、未归档、且为负责人或全局。
- `unarchive`：已归档、且为负责人或全局。

### 3.1 `health` 精简结构

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `score` | number \| null | 0–100；完成/中止/暂停等生命周期态可能为 null |
| `level` | `green\|yellow\|red` | 健康档位 |
| `key` | string | `healthy / risk / paused / wrapup / completed / aborted` 等 |
| `label` | string | 展示文案 |
| `tone` | `Tone` | 色调 |
| `lifecycle` | boolean | 是否生命周期态（完成/中止/暂停/收尾） |
| `notesMissing` | boolean | 黄/红项目是否缺说明 |
| `pendingChange` | object \| null | `{level,retained,since,workdays,message}`；与健康接口同名同义 |

> 列表不返回 `dimensions/forcedRules/rules/trend`，这些只保留在详情健康接口，避免列表 payload 膨胀。

---

## 4. 接口契约

### 4.1 `GET /api/projects`

#### 请求参数

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `page` | number | 1 | 页码；**出现即进入分页模式** |
| `size` | number | 24 | 每页 24/48/100，最大 100 |
| `view` | `summary` | `summary` | 预留，P1 只支持 summary |
| `status` | string | 空 | 逗号分隔：`planning,in_progress,...` |
| `owner` | string | 空 | 负责人精确匹配 |
| `priority` | string | 空 | 逗号分隔：`P0,P1` |
| `health` | string | 空 | 逗号分隔色调：`success,warning,danger,neutral,info` |
| `q` | string | 空 | 关键词；`\|` 分隔多个词，词间 AND，最多 5 个 |
| `mine` | `owner\|involved\|approvals\|risk` | 空 | 「我的」视图；兼容旧链接 `mine=1`（等价 `involved`） |
| `archived` | `0\|1\|all` | `0` | 归档范围 |
| `sort` | `attention\|updatedAt\|createdAt\|dueDate\|progress\|name\|owner\|priority` | `attention` | 排序字段 |
| `order` | `asc\|desc` | 按字段默认 | 排序方向 |

#### 分页模式响应（带 `page` 或任一 P1 新参数）

```json
{
  "items": [ { "id": 26, "code": "PM-2026-026", "name": "客户 360° 视图升级", "...": "..." } ],
  "projects": [ "同上，兼容旧字段" ],
  "page": 1,
  "size": 24,
  "total": 137,
  "counts": { "all": 137, "planning": 3, "in_progress": 20, "on_hold": 1, "aborted": 2, "completed": 111 },
  "canViewAll": false,
  "query": { "page": 1, "size": 24, "sort": "attention", "order": "desc", "archived": "0" }
}
```

#### 旧模式响应（无任何参数）

```json
{ "projects": [ "..." ], "counts": { "all": 25, "planning": 3, "in_progress": 15, "on_hold": 1, "aborted": 1, "completed": 5 }, "canViewAll": false }
```

- 旧模式：全部可见且**未归档**的项目，按 `statusRank` + `updatedAt desc` 排序，不分页。
- 新模式：`projects` 与 `items` 同值，供旧组件过渡。

#### 筛选与计数规则

- `counts` 在可见性 + `q` + `mine` + `owner` + `priority` + `health` + `archived` 之后、`status` 之前计算；`counts.all` 为不分状态的总数。
- `total` 为应用全部筛选后的总数。
- `status`、`priority`、`health` 的多值取 OR；不同参数之间取 AND。
- `q`：对 `name / code / owner / description` 做 `LIKE` 模糊匹配（转义 `%`、`_`），每个词都要命中。
- `mine` 定义：
  - `owner`：`owner = actor`。
  - `involved`：身份关系命中（负责人、任务责任人、需求参与、Issue 参与、变更参与），不受 `dataScope` 影响，但仍需项目可见。
  - `approvals`：存在待我决策的项目变更节点，或存在待我确认的启动确认。
  - `risk`：非终态，且 `health.tone in (warning,danger)` 或 `daysLeft < 0`。
- `riskReasons` 生成：
  - `health.tone=warning/danger` → `health.label` 或扣分维度前 2 条；
  - `daysLeft < 0` → `已逾期 N 天`；
  - 无 → `[]`。

#### 排序规则

| `sort` | 规则 |
| --- | --- |
| `attention`（默认） | 健康 tone：danger 0、warning 1、其他 2；再 `daysLeft` 升序（空值最后）；再 `updatedAt desc` |
| `updatedAt` / `createdAt` | 时间倒序（默认），`order=asc` 时正序 |
| `dueDate` | `endDate` 升序（默认，空值最后），可 `desc` |
| `progress` | `confirmedProgress` 降序，可 `asc` |
| `name` | 本地化升序（服务端 `localeCompare('zh')`） |
| `owner` | 负责人本地化升序 |
| `priority` | P0→P3 升序 |

#### 可见性与权限

- 复用 `scopeProjects`：`dataScope=all` 全量；其他按 `relatedProjectMap`。
- `mine` 不扩大范围：先可见，后筛选。

#### 错误

- `INVALID_STATUS/PRIORITY/HEALTH/MINE/VIEW/SORT/ORDER/PAGE/SIZE` → 400。
- `INVALID_ARGUMENT`：`q` 超过 100 字符或词数超过 5。

---

### 4.2 `GET /api/projects/board`

#### 请求参数

与 4.1 相同，但**忽略** `page`；新增：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `groupBy` | `status` | `status` | P1 只支持按状态分组 |
| `limit` | number | 20 | 每列最多返回条数，最大 50 |

#### 响应

```json
{
  "groups": [
    { "key": "planning", "label": "规划中", "count": 3, "hasMore": false, "items": [ "ProjectListItem" ] },
    { "key": "in_progress", "label": "进行中", "count": 20, "hasMore": true, "items": [ "ProjectListItem" ] },
    { "key": "on_hold", "label": "已暂停", "count": 1, "hasMore": false, "items": [ "ProjectListItem" ] },
    { "key": "aborted", "label": "已中止", "count": 2, "hasMore": false, "items": [ "ProjectListItem" ] },
    { "key": "completed", "label": "已完成", "count": 111, "hasMore": true, "items": [ "ProjectListItem" ] }
  ],
  "totals": { "all": 137, "planning": 3, "in_progress": 20, "on_hold": 1, "aborted": 2, "completed": 111 },
  "canViewAll": false,
  "query": { "groupBy": "status", "limit": 20, "sort": "attention" }
}
```

- 固定返回 5 个分组，空分组也返回（`items: []`）。
- 组内排序同 4.1；`hasMore = count > items.length`。
- 「查看全部」跳回列表并带 `status=<key>`，不做无限滚动。
- P1 看板不支持拖拽；卡片点击进入详情。

---

### 4.3 `POST /api/projects/quick`

轻量快速创建：一个请求完成项目 + 可选标准任务模板。

#### 请求

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `name` | string | 是 | — | 2–80 字符 |
| `owner` | string | 否 | 当前操作人 | 必须是有效成员 |
| `priority` | `P0\|P1\|P2\|P3` | 否 | `P2` | 优先级 |
| `description` | string | 否 | `''` | 最多 500 字符 |
| `goal` | string | 否 | `''` | 最多 500 字符 |
| `template` | `standard\|blank` | 否 | `standard` | `standard` 建 4 个默认任务；`blank` 不建任务 |
| `startDate` | string | 否 | null | 仅 `standard` 可传 |
| `endDate` | string | 否 | null | 仅 `standard` 可传，且不早于开始 |

#### 行为

- 权限：`project:create`。
- `template=standard`：
  - 创建 4 个一级任务：`项目立项 / 方案设计 / 代码开发 / 集成测试`；
  - 责任人 = `owner`，优先级 = 项目优先级，`estimateDays=1`；
  - 若传了日期，4 个任务的 `startDate/dueDate` 均取同一区间；未传则日期为 null；
  - 项目日期由任务日期重算（`recalcProjectDates`）。
- `template=blank`：
  - 不创建任务；项目 `startDate/endDate` 为 null；
  - 若传了 `startDate/endDate` → 400 `INVALID_TEMPLATE_FIELDS`。
- 不接收 `requirementIds`；需求转立项仍走原 `POST /api/projects`（详细向导）。
- 名称允许重复；不做唯一约束。

#### 响应 `201`

```json
{
  "project": { "id": 27, "code": "PM-2026-027", "name": "现场试点", "status": "planning", "progress": 0, "health": { "score": 100, "level": "green", "key": "healthy", "label": "进展正常", "tone": "success", "lifecycle": false, "notesMissing": false, "pendingChange": null }, "capabilities": { "edit": true, "changeOwner": true, "changePriority": true, "archive": false, "unarchive": false } },
  "createdTasks": 4,
  "redirect": "/projects/27"
}
```

- `project` 使用 `ProjectListItem`。
- `createdTasks` 为 4 或 0。

#### 错误

- 403 `FORBIDDEN`（无 `project:create`）
- 400 `PROJECT_NAME_REQUIRED` / `INVALID_OWNER` / `INVALID_DATE_RANGE` / `INVALID_TEMPLATE` / `INVALID_TEMPLATE_FIELDS` / `INVALID_ARGUMENT`

---

### 4.4 `POST /api/projects/bulk`

#### 请求

```json
{
  "ids": [26, 27, 31],
  "action": "set_owner",
  "owner": "林一"
}
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `ids` | number[] | 是 | 1–100 个，重复自动去重 |
| `action` | `set_owner\|set_priority\|archive\|unarchive` | 是 | 批量动作 |
| `owner` | string | `set_owner` 必填 | 新负责人，必须是有效成员 |
| `priority` | `P0\|P1\|P2\|P3` | `set_priority` 必填 | 新优先级 |

#### 逐项规则

| action | 允许条件 | 拒绝码 |
| --- | --- | --- |
| `set_owner` | `status=planning`、未归档；新负责人有效性在整请求校验 | `PROJECT_LOCKED` / `PROJECT_ARCHIVED` / `FORBIDDEN` |
| `set_priority` | 非终态、未归档 | `PROJECT_LOCKED` / `PROJECT_ARCHIVED` / `FORBIDDEN` |
| `archive` | `status in (completed, aborted)`、未归档 | `PROJECT_NOT_ARCHIVABLE` / `FORBIDDEN` |
| `unarchive` | 已归档 | `FORBIDDEN` |

- 值未变化（如负责人相同、优先级相同、重复归档/恢复）：`succeeded` 中返回 `changed=false`。
- 逐项检查顺序：存在/可见（404）→ 行级权限（403）→ 已归档（409）→ 状态（409）→ 值是否变化。
- 每个项目独立事务；部分失败不回滚已成功项。
- 终态定义：`completed`、`aborted`。
- 批量改负责人只允许规划中项目：已启动项目的负责人变更属于项目变更，走审批；避免批量接口成为绕过审批的新通道（单项目 `PATCH` 的收紧放在 P3）。
- 归档只允许终态，避免隐藏进行中项目影响健康度与日报覆盖统计。

#### 响应 `200`

```json
{
  "action": "set_owner",
  "requested": 3,
  "changed": 2,
  "unchanged": 0,
  "succeeded": [
    { "id": 26, "projectCode": "PM-2026-026", "name": "客户 360° 视图升级", "changed": true },
    { "id": 27, "projectCode": "PM-2026-027", "name": "现场试点", "changed": true }
  ],
  "failed": [
    { "id": 31, "projectCode": "PM-2026-031", "name": "旧产线改造", "errorCode": "PROJECT_LOCKED", "message": "项目已启动，调整负责人请发起项目变更" }
  ]
}
```

#### 整请求错误

- 403 `FORBIDDEN`：缺少 `project:settings`。
- 400 `INVALID_ARGUMENT`：`ids` 为空/非数组/含非法值，或 action 缺参数。
- 400 `INVALID_OWNER` / `INVALID_PRIORITY`：新负责人或优先级不合法（整请求失败）。
- 400 `BULK_LIMIT_EXCEEDED`：去重后超过 100。
- 404 `PROJECT_NOT_FOUND`：不整体报错，进入 `failed`。
- 不可见项目统一按 `PROJECT_NOT_FOUND` 处理，避免泄露存在性。

---

## 5. 兼容与路由顺序

- `GET /api/projects`：
  - 无任何参数 → 完全旧行为（旧前端并行一个迭代）。
  - 新前端始终带 `page` 或 `view` → 分页结构。
  - `mine=1` 视为 `mine=involved`，兼容工作台旧链接。
- 新静态路由必须声明在 `app.get('/api/projects/:id')`（[index.js:4095](/workspace/pms-pohu81ja/server/index.js#L4095)）之前，否则 `board` 会被 `:id` 捕获：
  - `GET /api/projects/board`
  - `POST /api/projects/quick`
  - `POST /api/projects/bulk`
- `POST /api/projects`（详细创建）与 `ProjectFormModal` 不改。
- 旧字段 `projects/counts/canViewAll` 保留；新字段全部增量。
- 归档只新增列与过滤，不改详情查询；归档项目详情仍可打开（只读）。

---

## 6. 页面改造清单

### 6.1 文件与行为差异

| 文件 | 改动前 | 改动后 |
| --- | --- | --- |
| [Projects.tsx](/workspace/pms-pohu81ja/src/pages/Projects.tsx) | 一次拉全量，前端筛选/排序/分页（[L356-377](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L356-L377)） | 服务端查询；每次筛选/翻页发请求；URL 可还原 |
| 同上 | 指标卡静态，风险数前端另算（[L458-495](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L458-L495)） | 指标卡可点击切换筛选；数字取 `counts` |
| 同上 | 只有状态页签 + 搜索（[L497-522](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L497-L522)） | 状态页签 +「我的」视图 + 视图切换 + 负责人/优先级/健康筛选 |
| 同上 | 单表格；行内 7 类徽标（[L99-137](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L99-L137)） | 表格列精简；健康单列；新增「下一步」列与行菜单；勾选列 |
| 同上 | 客户端分页 24/48（[L573-582](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L573-L582)） | 服务端分页；总数与页码来自响应 |
| 同上 | 只有详细的 `ProjectFormModal`（[L586-588](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L586-L588)） | 「新建项目」拆分为「快速创建 / 详细创建 / 从需求立项」 |
| [api.ts](/workspace/pms-pohu81ja/src/lib/api.ts#L544-L554) | `getProjects(status?)` | `getProjects(query?)`、`getProjectBoard`、`quickCreateProject`、`bulkProjects` |
| [types.ts](/workspace/pms-pohu81ja/src/lib/types.ts#L399-L469) | `Project` 单类型 | 新增 `ProjectListItem` 等增量类型，`Project` 不动 |
| [index.js](/workspace/pms-pohu81ja/server/index.js#L3035-L3063) | 全量查询 + 逐项目健康度 | 新查询层：筛选/排序/分页/聚合健康度 |
| [db.js](/workspace/pms-pohu81ja/server/db.js) | 无归档列 | 迁移新增 `archivedAt/archivedBy` + 索引 + `schemaMeta` |

### 6.2 `Projects.tsx` 区块级改造

1. **数据与 URL 状态**
   - 删除 `filtered / useSort / usePagination` 的项目内计算，改为 `useApi(() => api.getProjects(query))`。
   - URL 参数：`view,page,size,sort,order,status,q,mine,owner,priority,health,archived`。
   - 切换筛选时 `page` 重置为 1；筛选/排序变化时清空已选项目。
   - 请求竞态：用请求序号或 AbortController，只应用最后一次响应。

2. **指标卡（L458-495）**
   - 「全部项目 / 进行中 / 风险项目 / 已完成」改为按钮：分别设置 `status=all`、`status=in_progress`、`mine=risk`、`status=completed`。
   - `风险项目` 使用 `counts` 或 `mine=risk` 的 `total`，不再前端过滤。

3. **筛选区（L497-522）**
   - 第一行：视图切换（列表/看板）+「我的」视图分段控件（全部/我负责/我参与/待我审批/有风险）。
   - 第二行：状态页签保留；搜索框保留（提交后写 `q`，支持 `|` 多词）。
   - 「更多筛选」浮层：负责人、优先级、健康、归档（默认隐藏已归档）。
   - 未使用 `SearchChips` 的标签能力保留：每个关键词仍可单独移除。

4. **表格（L556-584）**
   - 列：勾选 / 项目（编号、名称、优先级、合并标识）/ 负责人 / 周期与剩余 / 进度（确认 + 计划）/ 健康 / 下一步 / 更新于 / 行菜单。
   - 删除行内状态/子状态/健康/缺报/合并/角色混排；状态改为「下一步」列的一部分（如「启动项目」「等 2 人确认」「暂停中」「已归档」）。
   - 缺报、阻塞、逾期改为项目名下方的次级提示，最多 2 条，超出收进 `+N`。
   - 行菜单：编辑（跳详情）、复制链接、归档/恢复（满足条件时）。
   - 已归档行置灰并显示「已归档」徽标。

5. **批量操作**
   - 表头全选当前页；选中后底部浮出 `ProjectBulkBar`。
   - 操作：改负责人（MemberPicker）、改优先级、归档、恢复。
   - 提交前确认；结果 toast：`成功 N 项，失败 M 项`，失败可展开查看原因。
   - 无权限的项仍可勾选，但提交后逐项返回失败原因。

6. **看板（新增视图）**
   - 5 列固定顺序：规划中 / 进行中 / 已暂停 / 已中止 / 已完成。
   - 卡片：编号、名称、负责人、截止/逾期、确认进度条、健康徽标、阻塞/逾期计数。
   - 列头显示 `count`；`hasMore` 时底部「查看全部（N）」跳到列表并带 `status`。
   - P1 不支持拖拽，避免与推导式任务状态冲突。

7. **快速创建**
   - 主按钮默认「快速创建」；下拉包含「详细创建」「从需求立项」。
   - `ProjectQuickCreateModal` 字段：名称（自动聚焦）、负责人（默认我）、优先级、模板（标准/空白）、日期（仅标准模板显示）。
   - 成功后 toast + 跳转 `/projects/{id}`；失败按 `field` 定位到输入框。
   - `?new=1` 仍打开详细向导，保持旧链接兼容；`?new=quick` 打开快速创建。

8. **空/加载/错误状态**
   - 列表空：区分「无项目」「筛选无结果」「我的视图为空」「无已归档项目」，分别给主按钮。
   - 看板空列：列内提示「暂无项目」，不隐藏整列。
   - 错误：按 `code` 提示；筛选参数非法时提供「重置筛选」。

### 6.3 新增组件

| 文件 | 职责 |
| --- | --- |
| `src/components/ProjectBoard.tsx` | 5 列看板、卡片、列内加载更多入口 |
| `src/components/ProjectQuickCreateModal.tsx` | 快速创建表单与模板切换 |
| `src/components/ProjectBulkBar.tsx` | 批量操作条、确认弹窗、结果摘要 |
| `src/components/ProjectHealthCell.tsx` | 健康徽标 + `riskReasons` tooltip |
| `src/components/ProjectNextAction.tsx` | 由状态/子状态/`pendingForMe` 派生「下一步」文案与跳转 |

### 6.4 服务端改造

| 文件 | 改动 |
| --- | --- |
| `server/projects-query.js`（新增） | 查询参数校验、SQL 构造、排序、计数、看板分组、`ProjectListItem` 装配、`mine` 子查询 |
| `server/health.js` | 新增 `computeProjectHealthBatch(projectIds, date)`：一次取任务/预警/快照后内存计算，供 `mine=risk` 与 `sort=attention` 使用 |
| `server/data-scope.js` | 复用 `relatedProjectMap`，导出 `isProjectVisibleTo(actor, projectId)` 供批量逐项校验 |
| `server/index.js` | 替换列表路由；新增 board/quick/bulk；错误中间件附加 `code`（未知异常映射 `INTERNAL_ERROR`） |
| `server/db.js` | 迁移：`archivedAt/archivedBy`、索引、`schemaMeta` |
| `server/rbac.js` | 不新增权限键；新增 `canManageProject(actor, project)` 复用 owner/dataScope 判定 |

### 6.5 明确不改

- `ProjectDetail.tsx`、任务接口、验收接口、启动确认、变更审批、日报、Issue、上位机。
- `ProjectFormModal.tsx` 详细创建流程不变。
- 旧 `GET /api/projects` 无参行为不变。
- 时间线、保存视图、拖拽、评论均不做。

---

## 7. 验收清单

### 7.1 功能

- [ ] 列表默认 24 条；翻页、页大小 24/48/100 生效；刷新/复制链接还原筛选与页码。
- [ ] 状态、负责人、优先级、健康、关键词、归档筛选两两组合结果正确；计数与列表一致。
- [ ] 四个「我的」视图：
  - 我负责：仅 `owner=我`；
  - 我参与：包含任务责任人/需求参与/Issue/变更参与，且不越权；
  - 待我审批：只含待我决策的变更节点或待我确认的启动；
  - 有风险：`warning/danger` 或逾期，终态不出现在风险视图。
- [ ] 看板 5 列计数 = 列表按状态计数；`hasMore` 正确；点击「查看全部」落到带状态筛选的列表。
- [ ] 批量改负责人/优先级：成功与失败逐项返回；终态/归档项目被拒；重复值 `changed=false`。
- [ ] 批量归档：仅终态可归档；归档后默认列表不可见；`archived=1` 可见；恢复后回到默认列表。
- [ ] 快速创建标准模板生成 4 个任务；空白模板 0 个任务；日期与模板互斥校验生效。
- [ ] 旧前端无参 `GET /api/projects` 返回结构不变。

### 7.2 权限

- [ ] 无 `project:create` 不可快速创建。
- [ ] 无 `project:settings` 批量整请求 403；仅有部分项目所有权时其余项 `FORBIDDEN`。
- [ ] 非全局数据范围用户不会因 `mine=involved` 看到范围外项目。
- [ ] 不可见项目在批量中返回 `PROJECT_NOT_FOUND`，不泄露名称。

### 7.3 性能与稳定性

- [ ] 1,000 项目 / 10,000 任务（可用种子数据）下，列表 P95 < 300ms，看板 P95 < 500ms。
- [ ] 列表只对当前页计算完整健康度；`risk` 过滤与 `attention` 排序走批量健康计算。
- [ ] 迁移连续启动两次无报错，行数与归档列默认值一致。
- [ ] 快速创建/批量操作失败时无半写入（逐项事务）。

---

## 8. 交接说明

- 先做数据库迁移与服务端查询层，再做前端列表切换；看板与批量可在列表稳定后并行。
- 新字段只增不改；旧响应字段至少保留一个迭代。
- 所有 P1 接口错误必须带 `code`；前端不要解析中文文案做逻辑。
- 若实现中发现 `mine=involved` 与 `dataScope` 冲突，以「可见性优先」为准，并在 `query` 中回显实际生效的筛选。
