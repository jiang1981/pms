# PMS 项目列表/看板 P1.1 契约

> 版本：v1.1（取代 `pms-p1-contract.md` v1.0 的项目列表/看板部分）。
> 范围：项目列表、看板、「我的」视图、服务端分页/筛选/排序、批量改负责人/优先级/归档、快速创建。
> 不在本轮：项目详情、任务状态机、验收、活动流、时间线、视图收藏。
> 依赖：P0a 会话身份；P0b 部门归属与 `dataScope=department`。P1.1 是 M1 契约的身份与部门回写，不改变 M1 的页面结构。

---

## 0. 不变量

- 任务双进度、确认 90% 封顶、启动确认、基线锁定、变更审批不变。
- 列表/看板共用 `ProjectListItem`；不另建项目数据。
- 「我的」只做筛选，不扩大可见范围。
- 只新增列/表，不重命名、不删除现有字段；迁移启动幂等 + 自动备份。
- `GET /api/projects` 无参数仍保留旧结构一个迭代；新前端始终带 `page` 或 `view`。
- 所有 `/api/**` 身份来自会话或用户 Bearer 令牌；**不再接受 `x-pms-user` 作为长期身份**。

---

## 1. 身份、权限与数据范围

### 1.1 身份

| 场景 | 身份来源 | 说明 |
| --- | --- | --- |
| 浏览器 | `pms_session` Cookie | 登录后由 P0a 设置；写请求带 `x-pms-csrf` |
| MCP/Agent | `Authorization: Bearer pms_pat_...` | 每用户 `apiTokens`；不校验 CSRF；scope 见 P0 契约 |
| `dual` 过渡 | 会话优先；受信网段可 header 兜底 | 仅在 `PMS_ALLOW_HEADER_AUTH=1` 时；新前端不发送 header |
| 缺省身份 | **不存在** | 无会话/无有效令牌一律 401，不再落到 `CURRENT_USER` |

- `GET /api/projects`、`GET /api/projects/board` 允许会话或 `projects:read` 令牌。
- `POST /api/projects/quick` 允许会话或 `projects:write` 令牌（令牌仍需具备 `project:create` 权限）；`POST /api/projects/bulk` 仅会话（批量归档/负责人调整不开放给 Agent）。
- 401/403 由前端统一处理，服务端不 302。

### 1.2 权限与行级规则

| 接口 | 权限键 | 行级规则 |
| --- | --- | --- |
| `GET /api/projects` | 无（需登录） | 按 1.3 可见范围过滤 |
| `GET /api/projects/board` | 无（需登录） | 同上 |
| `POST /api/projects/quick` | `project:create` | 负责人必须是有效成员；部门规则见 5 |
| `POST /api/projects/bulk` | `project:settings` | 每个项目需为负责人，或 `dataScope=all`；逐项校验 |

### 1.3 五档 dataScope

| 规范值 | 项目可见 | 部门筛选 |
| --- | --- | --- |
| `all` | 全部 | 可传任意 `departmentId` |
| `departmentAndSub` | 本部门及下级部门项目 ∪ 我负责/参与的项目 | 只能传本部门或下级；其他 403 |
| `department` | 本部门项目 ∪ 我负责/参与的项目 | 只能省略或传本部门；其他 403 |
| `project` | 我负责 ∪ 我参与（任务/需求/Issue/变更） | 不支持；传 `departmentId` 返回 403 |
| `self` | 我负责的项目 | 不支持；传 `departmentId` 返回 403 |

- 可见性 = `dataScope 范围 ∪ 项目关系`；写权限单独判定，可见不等于可改。
- 旧值映射：`involved → project`、`owned → self`；P0b 过渡期可返回旧值，P1.1 统一返回规范值。
- `canViewAll = dataScope === 'all'`；只有 `all` 为 true。
- 无权限/不可见项目：列表不返回；详情/子资源统一 404 `PROJECT_NOT_FOUND`，不泄露存在性。

---

## 2. 数据模型

### 2.1 `projects` 增量

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `departmentId` | INTEGER NULL | NULL | 项目归属部门；P0b 回填 |
| `archivedAt` | TEXT NULL | NULL | 归档时间 |
| `archivedBy` | TEXT NULL | NULL | 归档操作人 |

索引：`idx_projects_department_status (departmentId, status)`、`idx_projects_archived_status (archivedAt, status)`、`idx_projects_owner (owner)`、`idx_projects_status_updated (status, updatedAt)`。

### 2.2 `ProjectListItem`

| 字段 | 类型 | 空 | 说明 |
| --- | --- | --- | --- |
| `id` | number | 否 | 项目 ID |
| `code` | string | 否 | 项目编号 |
| `name` | string | 否 | 项目名称 |
| `description` | string | 否 | 可为空串 |
| `goal` | string | 否 | 可为空串 |
| `owner` | string | 否 | 负责人姓名 |
| `departmentId` | number \| null | 是 | 归属部门 |
| `departmentName` | string \| null | 是 | 部门名 |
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
| `confirmedProgress` | number | 否 | 与 `progress` 同值，兼容旧字段 |
| `expectedProgress` | number | 否 | 时间进度（0–100） |
| `health` | object | 否 | `{score, level, reasons, source}`，见 2.3 |
| `taskStats` | object | 否 | `{total,done,inProgress,todo,blocked,overdue}` |
| `daysLeft` | number \| null | 是 | 负数表示逾期 |
| `myRole` | string \| null | 是 | 我与项目的关系文案 |
| `mergedCount` | number | 否 | 合并立项需求数 |
| `activeChange` | object \| null | 是 | `{id,code,applicant,createdAt,itemCount,currentNode}` |
| `pendingForMe` | object \| null | 是 | `{type:'change'\|'startup',label,since,link}` |
| `riskReasons` | string[] | 否 | 风险原因，无风险为空数组 |
| `dailyCoverage` | object \| null | 是 | 日报覆盖；P2 前可为 null |
| `archivedAt` | string \| null | 是 | 归档时间 |
| `createdAt` | string | 否 | 创建时间 |
| `updatedAt` | string | 否 | 更新时间 |
| `capabilities` | object | 否 | `{edit,changeOwner,changePriority,archive,unarchive}` |

### 2.3 `health`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `score` | number \| null | 0–100；生命周期态可为 null |
| `level` | `green\|yellow\|red` | 健康档位 |
| `reasons` | string[] | 风险原因 |
| `source` | `auto\|manual` | 自动计算或人工覆盖 |

### 2.4 `capabilities` 计算

- `edit`：未归档、非终态，且为负责人或 `dataScope=all`。
- `changeOwner`：`edit` 且 `status=planning`；非 `all` 时新负责人须与项目同部门。
- `changePriority`：`edit`；终态/归档不可改。
- `archive`：`status in (completed, aborted)`、未归档，且为负责人或 `all`。
- `unarchive`：已归档，且为负责人或 `all`。
- 非 `all` 且项目 `departmentId` 为空：`changeOwner=false`，避免跨部门失控。

---

## 3. `GET /api/projects`

### 3.1 请求参数

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `q` | string | — | 名称/编号/负责人模糊；≤100 字符、≤5 词 |
| `status` | string | — | 逗号分隔；枚举同上 |
| `owner` | string | — | 负责人姓名 |
| `priority` | string | — | `P0/P1/P2/P3` |
| `health` | string | — | `green/yellow/red` |
| `mine` | string | — | `owner/involved/approvals/risk`；`1` 兼容为 `involved` |
| `departmentId` | number | — | 部门筛选；受 1.3 约束 |
| `archived` | `0\|1` | `0` | 默认不含归档 |
| `sort` | string | `attention` | `attention/updatedAt/endDate/progress/priority` |
| `order` | `asc\|desc` | `desc` | — |
| `page` | number | 1 | 从 1 开始 |
| `size` | number | 20 | 1–100 |
| `view` | `list` | `list` | 触发新响应；与 `page` 等效 |

### 3.2 响应 `200`

```json
{
  "items": [ "ProjectListItem" ],
  "projects": [ "ProjectListItem" ],
  "total": 37,
  "page": 1,
  "size": 20,
  "counts": { "all": 37, "planning": 3, "in_progress": 22, "on_hold": 2, "aborted": 1, "completed": 9 },
  "dataScope": "department",
  "canViewAll": false,
  "query": { "q": "", "status": [], "owner": null, "priority": null, "health": null, "mine": null, "departmentId": 2, "archived": 0, "sort": "attention", "order": "desc" }
}
```

- `items` 为规范字段；`projects` 为 M1 兼容别名，内容相同。
- `counts` 在应用 `q/mine/owner/priority/health/departmentId/archived` 后、`status` 前统计；`all` 为该范围总数。
- `department` 档位传其他部门 → 403 `DEPARTMENT_FORBIDDEN`；`project/self` 传 `departmentId` → 403。
- `all` 档位传不存在部门 → 400 `INVALID_DEPARTMENT`。
- 不可见项目不返回；越权访问详情返回 404。

### 3.3 排序

- `attention`（默认）：健康 `red → yellow → 其他`，再按逾期天数降序，再按 `updatedAt` 降序。
- `updatedAt/endDate/progress/priority`：按字段；`order` 生效。
- 排序稳定追加 `id desc`，避免翻页重复。

### 3.4 旧模式

- 无任何参数（无 `page/view/q/status/...`）→ 返回 M1 旧结构 `{projects, counts, canViewAll}`；仍需登录。
- 新前端始终带 `page` 或 `view` → 新结构。
- 旧结构保留一个迭代，之后只保留新结构。

---

## 4. `GET /api/projects/board`

### 4.1 请求

参数同 3.1，但忽略 `page`；新增：

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `groupBy` | `status` | `status` | 本期只支持状态 |
| `limit` | number | 20 | 每列最多 50 |

### 4.2 响应 `200`

```json
{
  "groups": [
    { "key": "planning", "label": "规划中", "count": 3, "hasMore": false, "items": [ "ProjectListItem" ] },
    { "key": "in_progress", "label": "进行中", "count": 22, "hasMore": true, "items": [ "ProjectListItem" ] }
  ],
  "totals": { "all": 37, "planning": 3, "in_progress": 22, "on_hold": 2, "aborted": 1, "completed": 9 },
  "dataScope": "department",
  "canViewAll": false,
  "query": { "departmentId": 2, "mine": null }
}
```

- 组内 `count` 是该列在当前筛选下的总数，`items` 最多 `limit` 条；`hasMore` 表示是否还有。
- `totals` 与列表 `counts` 同口径。
- 部门范围、`canViewAll` 与列表一致。

---

## 5. `POST /api/projects/quick`

### 5.1 请求

```json
{
  "name": "工控上位机 V3.2",
  "template": "standard",
  "owner": "陈晨",
  "departmentId": 2,
  "priority": "P2",
  "startDate": "2027-01-05",
  "endDate": "2027-03-31",
  "description": ""
}
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 是 | 2–80 |
| `template` | `standard\|blank` | 否 | 默认 `standard`；`standard` 建 4 个模板任务 |
| `owner` | string | 是 | 有效成员 |
| `departmentId` | number | 否 | 默认负责人部门；无则取操作人部门 |
| `priority` | string | 否 | 默认 `P2` |
| `startDate/endDate` | string | 否 | `blank` 模板不接受日期；日期范围校验 |
| `description` | string | 否 | ≤500 |

### 5.2 规则

- 默认部门：负责人 `departmentId` → 操作人 `departmentId` → null。
- 非 `all` 操作人指定其他部门 → 403 `DEPARTMENT_FORBIDDEN`；无部门且非 `all` → 400 `DEPARTMENT_REQUIRED`。
- 负责人不存在/停用 → 400 `INVALID_OWNER`。
- `template=blank` 带日期 → 400 `INVALID_TEMPLATE_FIELDS`。
- 创建成功写 `activityEvents`（`project.created`），返回 201。

### 5.3 响应 `201`

```json
{ "project": { "id": 101, "code": "P-2027-001", "name": "工控上位机 V3.2", "departmentId": 2 }, "tasksCreated": 4 }
```

错误：400 `PROJECT_NAME_REQUIRED`、`INVALID_OWNER`、`INVALID_DATE_RANGE`、`INVALID_TEMPLATE`、`INVALID_TEMPLATE_FIELDS`、`DEPARTMENT_REQUIRED`；403 `FORBIDDEN`、`DEPARTMENT_FORBIDDEN`。

---

## 6. `POST /api/projects/bulk`

### 6.1 请求

```json
{ "action": "set_owner", "ids": [12, 15], "owner": "顾行", "reason": "负责人调整" }
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `action` | `set_owner\|set_priority\|archive\|unarchive` | 是 | — |
| `ids` | number[] | 是 | 1–100，去重 |
| `owner` | string | `set_owner` 必填 | 有效成员 |
| `priority` | string | `set_priority` 必填 | `P0–P3` |
| `reason` | string | 否 | ≤200，写审计 |

### 6.2 逐项规则

- 通用：项目必须可见；不可见 → `PROJECT_NOT_FOUND`；无权限 → `FORBIDDEN`。
- `set_owner`：仅 `status=planning`；非 `all` 时新负责人必须与项目同部门；项目无部门 → `PROJECT_DEPARTMENT_MISSING`；终态/归档 → `PROJECT_LOCKED`/`PROJECT_ARCHIVED`。
- `set_priority`：终态/归档不可改；非 `all` 仅本部门或我负责/参与。
- `archive`：仅 `completed/aborted` 且未归档；否则 `PROJECT_NOT_ARCHIVABLE`。
- `unarchive`：仅已归档；否则 `PROJECT_NOT_ARCHIVED`。
- 部分失败不阻断其他项，返回 200。

### 6.3 响应 `200`

```json
{
  "requested": 3, "changed": 2, "unchanged": 0,
  "succeeded": [ { "id": 12, "code": "P-2027-001" } ],
  "failed": [ { "id": 15, "code": "P-2027-002", "errorCode": "DEPARTMENT_FORBIDDEN", "message": "新负责人不在项目部门" } ]
}
```

整请求错误：400 `BULK_LIMIT_EXCEEDED`、`INVALID_ARGUMENT`、`INVALID_OWNER`、`INVALID_PRIORITY`；403 `FORBIDDEN`。

---

## 7. 错误码

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `INVALID_ARGUMENT`、`INVALID_STATUS`、`INVALID_PRIORITY`、`INVALID_HEALTH`、`INVALID_MINE`、`INVALID_VIEW`、`INVALID_SORT`、`INVALID_ORDER`、`INVALID_PAGE`、`INVALID_SIZE`、`INVALID_DEPARTMENT` | 参数/枚举/分页非法 |
| 400 | `PROJECT_NAME_REQUIRED`、`INVALID_OWNER`、`INVALID_DATE_RANGE`、`INVALID_TEMPLATE`、`INVALID_TEMPLATE_FIELDS`、`DEPARTMENT_REQUIRED` | 快速创建 |
| 400 | `BULK_LIMIT_EXCEEDED` | 批量超过 100 |
| 401 | `UNAUTHENTICATED`、`SESSION_EXPIRED`、`SESSION_REVOKED`、`TOKEN_INVALID`、`TOKEN_EXPIRED`、`TOKEN_REVOKED`、`TOKEN_USER_DISABLED` | 未登录/令牌无效 |
| 403 | `FORBIDDEN`、`CSRF_FAILED`、`DEPARTMENT_FORBIDDEN`、`TOKEN_SCOPE_FORBIDDEN` | 权限/部门/令牌 scope |
| 404 | `PROJECT_NOT_FOUND`、`TOKEN_NOT_FOUND` | 不可见/不存在 |
| 409 | `PROJECT_LOCKED`、`PROJECT_ARCHIVED`、`PROJECT_NOT_ARCHIVABLE`、`PROJECT_NOT_ARCHIVED`、`PROJECT_DEPARTMENT_MISSING` | 状态冲突 |
| 500 | `INTERNAL_ERROR` | 未预期 |

错误信封：`{ message, code, field?, details? }`。

---

## 8. 前端改造点

### 8.1 `src/lib/api.ts`

- 删除 `x-pms-user` 注入；`credentials: 'include'`。
- 写请求从 `pms_csrf` Cookie 取 `x-pms-csrf`。
- `ApiError` 增加 `code/details/retryAfter`。
- 401 派发 `pms:unauthorized`，SessionProvider 清空并跳 `/login?next=...`；登录接口自身 401 不跳。
- 403 `CSRF_FAILED` 刷新会话后重试一次；其他 403 保留页面并展示权限空状态。
- 下载链接删除 `?user=`，依赖同源 Cookie。

### 8.2 `src/pages/Projects.tsx`

- 筛选区新增「部门」选择：仅 `all/departmentAndSub/department` 显示；`project/self` 不显示。
- 顶部显示 `dataScope` 对应文案；`canViewAll=false` 时不显示「全部部门」。
- URL 同步 `departmentId`；刷新/分享保持筛选。
- 快速创建弹窗：部门默认负责人部门，`all` 可选其他部门；非 `all` 只读/隐藏。
- 批量操作结果：展示 `succeeded/failed` 明细；`DEPARTMENT_FORBIDDEN`/`PROJECT_LOCKED` 逐项提示，不只弹一句失败。
- 空状态区分：无数据 / 无权限 / 部门无项目；403 不显示“新建”误导按钮。
- 列表/看板卡片增加部门徽标；看板列计数用 `groups.count`，不用当前渲染条数。
- 归档视图：`archived=1`；归档项目只读，操作按钮按 `capabilities` 隐藏。

### 8.3 Session / Layout

- `SessionProvider` 暴露 `user.departmentId/departmentName`、`auth.mode`。
- `Layout` 导航渲染服务端菜单；不再显示身份切换。
- 401 后清空 `localStorage['pms.identity']`。

### 8.4 前端规范一致性

所有改动遵循：

`/trae/shared/agv2_06e0c700e4376f897d9ebb1c389b6482a276a3dd/pms-requirements/frontend-style-guide.md`

每期结束按该规范走查：

- 颜色/字号/间距只用 token，不新增一次性色值。
- 按钮、输入、选择、页签、表格、卡片、徽标使用统一原语。
- 页面模板统一：标题区 + 筛选区 + 内容区 + 分页/空态。
- 加载用 skeleton；空态分「无数据/无权限/筛选无结果」；错误可重试。
- 键盘焦点、禁用态、只读态、移动端只读一致。

---

## 9. 验收清单

### 9.1 身份与权限

- [ ] 未登录访问列表/看板 → 401；前端跳登录并带 `next`。
- [ ] `session` 模式忽略 `x-pms-user` 与 `?user=`；`dual` 仅受信网段可 header。
- [ ] `department` 用户只看到本部门 + 自己负责/参与；直接 URL 详情 404。
- [ ] `department` 传其他 `departmentId` → 403 `DEPARTMENT_FORBIDDEN`。
- [ ] `all` 用户 `canViewAll=true`；其他档位 false。
- [ ] Bearer `projects:read` 可读；无 scope → 403 `TOKEN_SCOPE_FORBIDDEN`。

### 9.2 列表/看板

- [ ] `counts/totals` 与筛选一致；先部门/关键词/我的，再按状态计数。
- [ ] 默认 `attention` 排序；翻页稳定无重复。
- [ ] 看板 `limit` 截断、`hasMore`、`count` 正确。
- [ ] 归档项目默认不出现；`archived=1` 可查。
- [ ] 旧无参请求仍返回旧结构；新请求返回新结构。

### 9.3 快速创建/批量

- [ ] 快速创建默认负责人部门；非 `all` 指定其他部门 403。
- [ ] `standard` 建 4 个任务，`blank` 0 个；`blank` 带日期 400。
- [ ] 批量改负责人仅 `planning`；跨部门逐项 `DEPARTMENT_FORBIDDEN`。
- [ ] 批量归档仅终态；非终态逐项 `PROJECT_NOT_ARCHIVABLE`。
- [ ] 部分失败仍 200，明细完整；审计记录操作人/原因。

### 9.4 前端一致性

- [ ] 颜色/字号/控件符合 frontend-style-guide。
- [ ] 加载/空/无权限/错误四态都有；无白屏。
- [ ] 部门筛选与 URL 同步；刷新后保持。
- [ ] 批量失败明细可读，不吞错误。

---

## 10. 兼容与上线

- P1.1 取代 M1 契约的列表/看板部分；`pms-p1-contract.md` 只作历史基线，不再作为开发依据。
- P0b 可先按 P0 契约 §12.4 返回旧 `dataScope`；P1.1 前端上线时统一为五档，旧值映射 `involved→project`、`owned→self`。
- 旧无参列表保留一个迭代；新前端始终带 `page/view`。
- `dual` 模式只用于 P0a 迁移窗口；P1.1 验收必须在 `session` 模式通过。
- 回退：保留旧列表响应一个迭代；出问题切回旧前端，不删新列。

---

## 11. 本轮未收口

- P1 前：审批引擎实例/节点 API、菜单 CRUD、审批流配置、最后管理员保护、离职交接。
- P2 前：项目状态机、里程碑/点检/项目状态更新/部门看板接口。
- P3 前：日报部门快照、周报状态机/生成幂等/02:00 与 09:00 调度。
- P5 前：升级通道/设备/回滚状态机、设备认证、项目完成豁免。
