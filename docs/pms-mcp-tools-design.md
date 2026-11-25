# PMS Agent 工具集（MCP）设计

> 目标：让 agent 通过 MCP 工具真实操作当前 PMS（React + Express + SQLite），而不是把 REST 端点机械包一层。
> 设计基线：`server/index.js`、`server/rbac.js`、`server/data-scope.js`、`server/project-lifecycle.js`、`server/project-change.js`、`server/change-guard.js`、`server/requirement-change.js`。
> 配套骨架：`mcp-server/`（TypeScript + `@modelcontextprotocol/sdk`，strict 模式可编译）。

---

## 0. 现状盘点与约束

### 0.1 路由按业务域归类

| 业务域 | 主要接口（方法 + 路径） | 说明 |
|---|---|---|
| 会话/身份 | `GET /api/session`、`GET /api/session/inbox`、`POST /api/session/workspace` | 身份由 `x-pms-user` 请求头决定；inbox 只有待办计数，没有任务明细 |
| 项目 | `GET/POST /api/projects`、`GET/PATCH /api/projects/:id`、`GET /api/projects/:id/launch-check`、`POST /api/projects/:id/launch`、`POST /api/projects/:id/startup/confirm|reject|remind|withdraw`、`POST /api/projects/:id/status` | `POST /status` 固定返回 405，状态变更必须走项目变更 |
| 项目变更 | `GET /api/projects/change-config`、`POST /api/projects/:id/changes`、`POST /api/projects/changes/:changeId/nodes/:nodeId/decision`、`.../withdraw`、`.../remind` | 顺序审批链；审批期间项目写操作被锁 |
| 任务 | `POST /api/projects/:id/tasks`、`PATCH /api/tasks/:id`、`DELETE /api/tasks/:id`、`POST /api/tasks/:id/checkins`、`POST /api/tasks/:id/remind` | 没有 `GET /api/tasks` 或 `GET /api/tasks/:id`；进度只能通过 checkins 写 |
| 需求 | `GET/POST /api/requirements`、`GET/PATCH /api/requirements/:id`、`POST .../submit`、`POST .../review-flow`、`POST .../review-nodes/:nodeId/decision`、`POST .../withdraw`、`POST .../change`、`POST /api/requirements/changes/:changeId/nodes/:nodeId/decision`、`.../withdraw`、`.../remind`、`GET /api/requirements/review-config` | 草稿提交后进入顺序评审；需求变更评审期间原评审链中止 |
| Issue | `GET/POST /api/issues`、`GET/PATCH /api/issues/:id`、`DELETE /api/issues/:id`、notes/replies | 信息字段只有提出人可改；状态/解决结果需要 `issue:update` |
| 工控软件与版本 | `GET/POST /api/software`、`GET/PATCH/DELETE /api/software/:id`、`POST .../versions`、`POST .../versions/:versionId/review-flow`、`POST /api/software/reviews/:reviewId/nodes/:nodeId/decision`、`POST .../versions/:versionId/publish`、`GET /api/software/review-config`、`GET /api/software/options` | 版本随软件详情返回，没有独立版本列表接口 |
| 周报 | `GET/POST /api/reports`、`POST /api/reports/preview`、`GET/PATCH /api/reports/:id`、`POST /api/reports/:id/publish`、`DELETE /api/reports/:id` | 周报按提出人收敛；发布后不可再编辑 |
| 人员/团队 | `GET /api/team/members`、`GET /api/team/cockpit`、部门/团队/成员增删改 | 团队写操作不属于 agent 场景 |
| 流程配置 | `GET /api/system/flows`、`PATCH /api/system/flows/:flowKey`、`POST /api/system/flows/:flowKey/reset` | 改写会改变所有审批语义，禁止暴露 |
| 文档/附件 | `POST/DELETE /api/projects/:id/documents`、`/api/requirements/attachments/:storedName`、`/api/uploads/:filename` | 二进制上传下载不适合直接交给 agent |
| 审批/通知 | `GET /api/notifications`、`POST /api/notifications/:id/read`、`/read-all` | inbox 聚合待办计数；审批动作在各业务域接口上 |
| 管理/看板 | `GET /api/overview`、`GET /api/dashboard/range`、`GET /api/system/rbac` | 全局统计与权限配置，敏感 |
| 系统 | `GET /api/health`、`GET /api/meta` | meta 提供状态/权限字典，可作为工具枚举的校验源 |

### 0.2 身份、RBAC 与数据范围

- **没有登录/Token**：后端在每个请求上用 `x-pms-user`（URL 编码后的姓名）确定操作人，缺省回落为常量 `CURRENT_USER`。这意味着任何能直连 Express 的人都能伪装身份；MCP 层必须保证自己是唯一可信调用方。
- **权限点**：`assertPermission` 读取角色 `permissions` 数组；权限键包括 `project:create`、`project:settings`、`project:change`、`project:change:decide`、`project:checkin`、`requirement:create`、`requirement:review`、`issue:create`、`issue:update`、`software:version`、`software:release`、`report:write`、`team:view` 等。
- **数据范围四档**：`all` / `owned` / `involved` / `self`。
  - `scopeProjects` 决定项目可见性；`owned` 看自己负责的项目，`involved` 追加自己参与任务的项目，`self` 只看自己负责或参与的项目。
  - `scopeIssues` 跟随项目可见性，未关联项目的 Issue 只对提出人/负责人/全局范围可见。
  - `scopeRequirements` 对 `self` 只保留提出人本人的需求。
  - `scopeSoftware` 对非全局范围按 owner 收敛。
  - `scopeHint(req, domain)` 会返回一句“当前数据范围”的提示，列表响应里已带 `scopeNote`。
- **隐含规则**：`isProjectOwner` 在 `dataScope === 'all'` 时直接返回 true。即全局角色可以像项目负责人一样发起启动确认、项目变更。这是现有实现的事实行为，MCP 不应假设“只有 owner 字段的人能操作”。

### 0.3 项目生命周期与锁定矩阵

- **项目五档状态**：`planning`（规划中）、`in_progress`（进行中）、`on_hold`（挂起）、`completed`（已完成）、`aborted`（已中止）。
- **子状态**：`startup_confirming`（启动确认中）、`change_reviewing`（变更审批中），叠加在 `planning` / `in_progress` 之上展示；另有派生的健康度（`planning`、`healthy`、`risk`、`delayed`、`wrapup`、`paused`、`completed`、`aborted`）。
- **锁定规则**（`PROJECT_LOCKED` / 409）：
  - `planning`：项目结构与任务可编辑；未启动前**不能点检**、不能写进度。
  - `startup_confirming`：子状态叠加在 `in_progress` 上；**点检不可用、项目周期/状态与变更发起被锁**，但项目负责人仍可新增/拆解/删除任务（`isTaskStructureLocked` 对此阶段放行），直到确认完成。
  - `change_reviewing`：项目锁定，所有写操作拒绝；`POST /api/projects/:id/launch` 也会返回 409。
  - `aborted`：终态，不能直接编辑；唯一出口是发起“重启项目”变更（`project_status` → `planning`）。
  - `completed`：终态归档，不能直接编辑，也**禁止发起项目变更**；重启意味着新立项。
- **启动确认**：`POST /launch` 校验项目仍在 `planning`、负责人、无在途变更、启动检查项全部通过；成功后进入 `startup_confirming`，由选定的确认人逐个确认。任一人驳回会退回 `planning`；全部确认后进入 `in_progress`，并自动生成 4 个默认任务（如未提前拆解）。
- **项目变更**：`POST /projects/:id/changes` 在 `planning` / `startup_confirming` / `completed` 被 guard 拦截；仅负责人（或全局范围）可发起；变更必须包含完整顺序审批链和至少一条变更内容；审批期间项目锁定；驳回后可修改重提。
- **需求变更**：同一需求同时只允许一条在途变更；变更评审期间原需求评审链中止；只有提出人本人可发起，且需要 `requirement:create`。

### 0.4 并发与幂等现状

- 后端大量使用 409 做业务互斥：重复审批、重复启动确认、已有在途变更、锁定状态、重复版本号。
- checkins 是**追加记录**，重复调用会产生多条点检，不是幂等写。
- `POST /api/projects/:id/changes` 有 guard 单飞保护：已有在途变更时再次调用 409。
- `POST /api/reports/:id/publish` 对已发布周报再次调用会直接返回已发布对象，天然幂等。
- 没有 `Idempotency-Key` 支持，也没有统一业务错误码；错误响应只有 `{ message }`。

---

## 1. 工具集总表

共 **26 个工具**，分 9 组。只覆盖 agent 高频链路，不为 102 个 REST 端点逐一包装。

> 取舍：现有系统里“更新任务进度”和“点检”是同一个写操作（`POST /api/tasks/:id/checkins`），因此合并为一个 `checkin_task`，避免两个工具写同一资源、产生重复点检记录。

| 组 | 工具 name | title | 一句话用途 | R/W | 后端接口 | 所需权限与隐含规则 |
|---|---|---|---|---|---|---|
| 身份/待办 | `get_my_workspace` | 读取我的工作台 | 取当前身份、角色、数据范围、权限与待办计数 | R | `GET /api/session` + `GET /api/session/inbox` | 无；数据范围仅影响返回内容 |
| 身份/待办 | `list_my_tasks` | 查询我的任务 | 聚合当前用户可见项目中的任务 | R | `GET /api/projects` + `GET /api/projects/:id` | 无；依赖 `scopeProjects`，MCP 侧组合查询（见缺口 G2） |
| 项目 | `list_projects` | 查询项目列表 | 按状态/关键词/健康度筛项目 | R | `GET /api/projects` | 无；`scopeProjects` |
| 项目 | `get_project` | 读取项目详情摘要 | 取状态、健康度、任务统计、锁定原因、在途变更与审批节点 | R | `GET /api/projects/:id` | 无；`assertProjectVisible` |
| 项目 | `list_project_tasks` | 查询项目任务 | 扁平/树形读取某项目任务 | R | `GET /api/projects/:id`（取 `project.tasks`） | 无；项目可见即可见全部任务 |
| 项目 | `initiate_project_startup` | 发起启动确认 | 先跑启动检查，再发起确认链 | W | `GET /api/projects/:id/launch-check` + `POST /api/projects/:id/launch` | `project:settings`；负责人（`all` 范围视为负责人）；仅 `planning` 且无在途变更 |
| 项目 | `confirm_project_startup` | 确认项目启动 | 当前用户作为确认人提交启动确认 | W | `POST /api/projects/:id/startup/confirm` | 无权限点；必须是本轮确认人/负责人；仅 `startup_confirming` |
| 项目 | `create_project` | 创建项目/立项 | 从已通过需求立项，可选带初始任务 | W | `POST /api/projects` | `project:create`；`requirementId` 必须在 `convertibleRequirementIds`；MCP 强制 `status=planning` |
| 项目变更 | `create_project_change` | 发起项目变更 | 提交周期/任务/责任人/状态变更申请 | W | `GET /api/projects/change-config` + `POST /api/projects/:id/changes` | `project:change`；负责人（`all` 范围通过）；guard 拦截 `planning/startup_confirming/completed` |
| 项目变更 | `decide_project_change` | 审批项目变更 | 当前审批人通过/驳回当前节点 | W | `POST /api/projects/changes/:changeId/nodes/:nodeId/decision` | `project:change:decide`；必须是该节点选定审批人；必须按 sequence；`reviewer` 固定为当前用户 |
| 需求 | `list_requirements` | 查询需求列表 | 按状态/关键词/优先级筛需求 | R | `GET /api/requirements` | 无；`scopeRequirements` |
| 需求 | `get_requirement` | 读取需求详情 | 取需求正文、评审链、待办节点、变更与转换资格 | R | `GET /api/requirements/:id` | 无；`assertRequirementVisible` |
| 需求 | `create_requirement` | 新建需求 | 建草稿或直接提交评审链 | W | `GET /api/requirements/review-config` + `POST /api/requirements` | `requirement:create`；非草稿必须补齐必填项；MCP 自动补评审链 |
| 需求 | `submit_requirement` | 提交需求草稿 | 把草稿提交进入顺序评审 | W | `POST /api/requirements/:id/submit` | `requirement:create`；仅提出人本人；仅 `draft` |
| 需求 | `decide_requirement_review` | 需求评审通过/驳回 | 当前评审人提交本节点结论 | W | `POST /api/requirements/:id/review-nodes/:nodeId/decision` | `requirement:review`；必须是节点评审人；顺序推进；通过需覆盖 checklist |
| 任务 | `checkin_task` | 登记任务进度/点检 | 写进度、进展说明、阻塞原因 | W | `POST /api/tasks/:id/checkins` | `project:checkin`；任务责任人（`all` 范围视为负责人）；项目已启动且未锁定 |
| Issue | `list_issues` | 查询 Issue 列表 | 按状态/类型/优先级/项目筛 Issue | R | `GET /api/issues` | 无；`scopeIssues`；type/owner 由 MCP 侧过滤 |
| Issue | `create_issue` | 登记 Issue | 登记风险/缺陷/阻塞/外部依赖 | W | `POST /api/issues` | `issue:create`；关联项目必须可见 |
| Issue | `update_issue` | 流转 Issue | 改状态与解决结果 | W | `PATCH /api/issues/:id` | `issue:update`；只允许 status/resolution，信息字段由提出人维护 |
| 工控软件 | `list_software` | 查询工控软件 | 按状态/分类/关键词筛软件 | R | `GET /api/software` | 无；`scopeSoftware` |
| 工控软件 | `get_software` | 读取软件与版本 | 取软件详情与版本列表 | R | `GET /api/software/:id` | 无；`assertSoftwareVisible` |
| 工控软件 | `register_software_version` | 登记软件版本 | 新增版本并进入待评审 | W | `POST /api/software/:id/versions` | `software:version`；软件未停用；版本号唯一；`operator` 固定为当前用户 |
| 周报 | `list_reports` | 查询周报列表 | 按状态/周区间/作者筛周报 | R | `GET /api/reports` | 无；非 `all` 范围只返回本人周报 |
| 周报 | `create_weekly_report` | 生成周报草稿 | 按指定周与项目生成草稿 | W | `POST /api/reports` | `report:write`；作者固定当前用户；项目必须可见 |
| 周报 | `publish_weekly_report` | 发布周报 | 发布草稿并通知团队 | W | `POST /api/reports/:id/publish` | `report:write`；仅作者本人；发布后不可编辑 |
| 团队 | `get_team_cockpit` | 读取团队驾驶舱 | 取本周团队负载、风险、逾期概览 | R | `GET /api/team/cockpit` | `team:view` |

### 1.1 已识别接口缺口与建议

| 编号 | 缺口 | 影响 | 建议接口/改造 |
|---|---|---|---|
| G1 | 后端无认证，仅信任 `x-pms-user` | MCP 必须成为唯一可信入口，否则 Header 可伪造 | 增加会话/Token 中间件；或强制 Express 只监听 127.0.0.1 并只允许 MCP 网关访问 |
| G2 | 没有“我的任务”聚合查询 | `list_my_tasks` 只能 N+1 组合，项目多时慢 | `GET /api/me/tasks?status=&projectId=&dueBefore=&limit=&offset=`，服务端按 `assignees` 聚合 |
| G3 | 所有列表接口无分页 | 大数据量返回全量，agent 上下文易爆 | 列表统一支持 `page/pageSize`（或 `limit/offset`）并返回 `total` |
| G4 | 没有 `GET /api/tasks/:id` | 无法单独读任务详情 | `GET /api/tasks/:id`，返回任务、项目、最近点检、子任务 |
| G5 | 需求/Issue 无“我负责/待我审批”筛选 | agent 只能拉全量再本地过滤 | `GET /api/requirements?mine=reviewer`、`GET /api/issues?owner=me` |
| G6 | Issue 列表不支持 `type/severity/owner` 查询参数 | MCP 需在内存过滤，分页语义不准 | 增加对应 query 参数 |
| G7 | 项目变更没有独立读取接口 | 审批节点只能从项目详情里捞 | `GET /api/projects/:id/changes?status=reviewing` 或 `GET /api/project-changes/:id` |
| G8 | 错误响应只有 `message` | 无法稳定区分“未启动/锁定/重复” | 错误体增加 `{ code, message, details }`，如 `PROJECT_LOCKED`、`CHANGE_REVIEWING` |
| G9 | 无 `Idempotency-Key` | agent 重试可能重复点检/重复提交 | 写接口支持 `Idempotency-Key`，服务端落库去重 |
| G10 | 没有统一“我的审批待办”接口 | inbox 只有计数，agent 不知道节点 ID | `GET /api/me/approvals` 返回 `{domain, objectId, nodeId, title, roleLabel}` |
| G11 | 软件版本无独立列表接口 | 版本多时只能整包返回 | `GET /api/software/:id/versions?status=&limit=&offset=` |
| G12 | 部分写接口默认使用 `CURRENT_USER` | 非“陈晨”用户登记版本时操作人会错 | MCP 强制显式传 `operator`/`reviewer`/`applicant`；后端也改为取 `req.actorName` |
| G13 | 数据范围 403 文案泄露存在性 | agent 可能推断“他人项目存在” | 范围外统一返回 404 或通用 403，不区分“存在但不可见” |
| G14 | `isProjectOwner` 对 `all` 范围直接放行 | 全局角色可发起变更/启动确认 | 若业务要求“必须 owner 字段本人”，后端增加严格 owner 判断 |

---

## 2. 工具 inputSchema（完整 JSON Schema）

约定：所有 schema 都是 `type: object`、`additionalProperties: false`；日期为 `YYYY-MM-DD`；分页参数 `limit` 默认 20、最大 50，`offset` 默认 0。未列出的字段不要传。

### 2.1 身份/待办

**get_my_workspace**

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

**list_my_tasks**

```json
{
  "type": "object",
  "properties": {
    "projectId": { "type": "integer", "minimum": 1, "description": "只查某个项目下的任务" },
    "includeCompleted": { "type": "boolean", "default": false, "description": "是否包含进度 100% 的任务" },
    "overdueOnly": { "type": "boolean", "default": false, "description": "仅返回已逾期且未完成的任务" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
    "offset": { "type": "integer", "minimum": 0, "default": 0 }
  },
  "additionalProperties": false
}
```

### 2.2 项目

**list_projects**

```json
{
  "type": "object",
  "properties": {
    "status": {
      "type": "string",
      "enum": ["all", "planning", "in_progress", "on_hold", "completed", "aborted"],
      "default": "all",
      "description": "项目五档状态；all 表示不过滤"
    },
    "q": { "type": "string", "maxLength": 80, "description": "按项目名称/编号/负责人模糊搜索（MCP 侧过滤）" },
    "health": {
      "type": "string",
      "enum": ["all", "planning", "healthy", "risk", "delayed", "wrapup", "paused", "completed", "aborted"],
      "default": "all",
      "description": "派生的健康度筛选"
    },
    "owner": { "type": "string", "description": "按负责人精确过滤（MCP 侧过滤）" },
    "includeStats": { "type": "boolean", "default": true, "description": "是否返回 taskStats/进度摘要" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
    "offset": { "type": "integer", "minimum": 0, "default": 0 }
  },
  "additionalProperties": false
}
```

**get_project**

```json
{
  "type": "object",
  "properties": {
    "projectId": { "type": "integer", "minimum": 1, "description": "项目 ID" },
    "includeTaskPreview": { "type": "boolean", "default": true, "description": "是否返回任务预览（完整任务请用 list_project_tasks）" },
    "taskPreviewLimit": { "type": "integer", "minimum": 1, "maximum": 20, "default": 8 }
  },
  "required": ["projectId"],
  "additionalProperties": false
}
```

**list_project_tasks**

```json
{
  "type": "object",
  "properties": {
    "projectId": { "type": "integer", "minimum": 1 },
    "status": { "type": "string", "enum": ["all", "todo", "in_progress", "done", "blocked"], "default": "all" },
    "mineOnly": { "type": "boolean", "default": false, "description": "只返回当前用户作为责任人的任务" },
    "blockedOnly": { "type": "boolean", "default": false },
    "overdueOnly": { "type": "boolean", "default": false },
    "view": { "type": "string", "enum": ["flat", "tree"], "default": "flat" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
    "offset": { "type": "integer", "minimum": 0, "default": 0 }
  },
  "required": ["projectId"],
  "additionalProperties": false
}
```

**initiate_project_startup**

```json
{
  "type": "object",
  "properties": {
    "projectId": { "type": "integer", "minimum": 1 },
    "dryRun": { "type": "boolean", "default": false, "description": "只执行启动检查（launch-check），不真正发起确认" }
  },
  "required": ["projectId"],
  "additionalProperties": false
}
```

**confirm_project_startup**

```json
{
  "type": "object",
  "properties": {
    "projectId": { "type": "integer", "minimum": 1 }
  },
  "required": ["projectId"],
  "additionalProperties": false
}
```

**create_project**

```json
{
  "type": "object",
  "properties": {
    "name": { "type": "string", "minLength": 2, "maxLength": 80 },
    "description": { "type": "string", "maxLength": 2000, "default": "" },
    "goal": { "type": "string", "maxLength": 1000, "default": "" },
    "owner": { "type": "string", "description": "项目负责人，默认当前用户" },
    "priority": { "type": "string", "enum": ["P0", "P1", "P2", "P3"], "default": "P2" },
    "status": { "type": "string", "enum": ["planning"], "default": "planning", "description": "只允许创建为规划中，禁止跳过生命周期" },
    "startDate": { "type": "string", "format": "date" },
    "endDate": { "type": "string", "format": "date" },
    "requirementId": { "type": "integer", "minimum": 1, "description": "从已通过需求立项" },
    "requirementIds": {
      "type": "array", "items": { "type": "integer", "minimum": 1 }, "maxItems": 3,
      "description": "合并立项的附属需求，必须都可立项"
    },
    "tasks": {
      "type": "array", "maxItems": 30,
      "items": {
        "type": "object",
        "properties": {
          "title": { "type": "string", "minLength": 2, "maxLength": 120 },
          "description": { "type": "string", "maxLength": 1000 },
          "assignees": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
          "priority": { "type": "string", "enum": ["P0", "P1", "P2", "P3"] },
          "estimateDays": { "type": "number", "minimum": 0.5, "maximum": 365 },
          "startDate": { "type": "string", "format": "date" },
          "dueDate": { "type": "string", "format": "date" },
          "parentIndex": { "type": "integer", "minimum": 0, "description": "指向本数组内父任务下标" }
        },
        "required": ["title"],
        "additionalProperties": false
      }
    }
  },
  "required": ["name"],
  "additionalProperties": false
}
```

### 2.3 项目变更（审批类）

**create_project_change**

```json
{
  "type": "object",
  "properties": {
    "projectId": { "type": "integer", "minimum": 1 },
    "reason": { "type": "string", "minLength": 4, "maxLength": 1000 },
    "impact": { "type": "string", "maxLength": 1000 },
    "requirementChangeId": { "type": "integer", "minimum": 1, "description": "由已通过的需求变更触发时关联" },
    "notifiers": {
      "type": "array", "items": { "type": "string" }, "minItems": 1, "maxItems": 20,
      "description": "变更通知人；省略时默认当前用户"
    },
    "nodes": {
      "type": "array", "minItems": 1, "maxItems": 6,
      "description": "审批链；省略时由 MCP 按 change-config 自动补全，reviewers 空数组表示用默认审批人",
      "items": {
        "type": "object",
        "properties": {
          "roleKey": { "type": "string", "description": "取自 get_project.changeRoles[].roleKey" },
          "reviewers": { "type": "array", "items": { "type": "string" } }
        },
        "required": ["roleKey"],
        "additionalProperties": false
      }
    },
    "items": {
      "type": "array", "minItems": 1, "maxItems": 20,
      "items": {
        "oneOf": [
          {
            "type": "object",
            "properties": {
              "type": { "const": "project_period" },
              "payload": {
                "type": "object",
                "properties": {
                  "startDate": { "type": "string", "format": "date" },
                  "endDate": { "type": "string", "format": "date" }
                },
                "additionalProperties": false
              }
            },
            "required": ["type", "payload"],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "type": { "const": "project_status" },
              "payload": {
                "type": "object",
                "properties": {
                  "status": { "type": "string", "enum": ["planning", "in_progress", "on_hold", "completed", "aborted"] }
                },
                "required": ["status"],
                "additionalProperties": false
              }
            },
            "required": ["type", "payload"],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "type": { "const": "project_owner" },
              "payload": {
                "type": "object",
                "properties": { "owner": { "type": "string" } },
                "required": ["owner"],
                "additionalProperties": false
              }
            },
            "required": ["type", "payload"],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "type": { "const": "task_add" },
              "payload": {
                "type": "object",
                "properties": {
                  "parentId": { "type": "integer", "minimum": 1 },
                  "title": { "type": "string", "minLength": 2, "maxLength": 120 },
                  "description": { "type": "string", "maxLength": 1000 },
                  "assignees": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
                  "priority": { "type": "string", "enum": ["P0", "P1", "P2", "P3"] },
                  "estimateDays": { "type": "number", "minimum": 0.5, "maximum": 365 },
                  "startDate": { "type": "string", "format": "date" },
                  "dueDate": { "type": "string", "format": "date" }
                },
                "required": ["title"],
                "additionalProperties": false
              }
            },
            "required": ["type", "payload"],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "type": { "const": "task_update" },
              "payload": {
                "type": "object",
                "properties": {
                  "taskId": { "type": "integer", "minimum": 1 },
                  "patch": {
                    "type": "object",
                    "properties": {
                      "title": { "type": "string", "minLength": 2, "maxLength": 120 },
                      "description": { "type": "string", "maxLength": 1000 },
                      "assignees": { "type": "array", "items": { "type": "string" } },
                      "priority": { "type": "string", "enum": ["P0", "P1", "P2", "P3"] },
                      "estimateDays": { "type": "number", "minimum": 0.5, "maximum": 365 },
                      "startDate": { "type": "string", "format": "date" },
                      "dueDate": { "type": "string", "format": "date" }
                    },
                    "additionalProperties": false
                  }
                },
                "required": ["taskId", "patch"],
                "additionalProperties": false
              }
            },
            "required": ["type", "payload"],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "type": { "const": "task_delete" },
              "payload": {
                "type": "object",
                "properties": { "taskId": { "type": "integer", "minimum": 1 } },
                "required": ["taskId"],
                "additionalProperties": false
              }
            },
            "required": ["type", "payload"],
            "additionalProperties": false
          }
        ]
      }
    },
    "confirm": {
      "type": "boolean",
      "const": true,
      "description": "必须显式为 true：表示已确认要发起变更（可能包含删除任务/中止项目等破坏性内容）"
    }
  },
  "required": ["projectId", "reason", "items", "confirm"],
  "additionalProperties": false
}
```

**decide_project_change**

```json
{
  "type": "object",
  "properties": {
    "changeId": { "type": "integer", "minimum": 1 },
    "nodeId": { "type": "integer", "minimum": 1, "description": "取自 get_project.pendingChanges[].nodes[].id" },
    "decision": { "type": "string", "enum": ["approve", "reject"] },
    "note": { "type": "string", "maxLength": 1000, "description": "驳回时至少 4 个字符" },
    "confirm": { "type": "boolean", "description": "通过包含破坏性条目的变更时必须为 true" }
  },
  "required": ["changeId", "nodeId", "decision"],
  "additionalProperties": false
}
```

### 2.4 需求

**list_requirements**

```json
{
  "type": "object",
  "properties": {
    "status": {
      "type": "string",
      "enum": ["all", "draft", "reviewing", "approved", "rejected", "converted", "completed", "withdrawn"],
      "default": "all"
    },
    "q": { "type": "string", "maxLength": 80 },
    "priority": { "type": "string", "enum": ["all", "P0", "P1", "P2", "P3"], "default": "all" },
    "mineOnly": { "type": "boolean", "default": false, "description": "只返回当前用户提出的需求" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
    "offset": { "type": "integer", "minimum": 0, "default": 0 }
  },
  "additionalProperties": false
}
```

**get_requirement**

```json
{
  "type": "object",
  "properties": {
    "requirementId": { "type": "integer", "minimum": 1 }
  },
  "required": ["requirementId"],
  "additionalProperties": false
}
```

**create_requirement**

```json
{
  "type": "object",
  "properties": {
    "title": { "type": "string", "minLength": 2, "maxLength": 120 },
    "description": { "type": "string", "maxLength": 3000 },
    "businessValue": { "type": "string", "maxLength": 2000 },
    "acceptanceCriteria": { "type": "string", "maxLength": 2000 },
    "category": { "type": "string", "enum": ["业务需求", "产品优化", "技术需求"], "default": "业务需求" },
    "source": { "type": "string", "enum": ["客户反馈", "内部提出", "市场调研", "运营反馈"], "default": "内部提出" },
    "priority": { "type": "string", "enum": ["P0", "P1", "P2", "P3"], "default": "P2" },
    "expectedDate": { "type": "string", "format": "date", "description": "不得早于今天；draft=true 时可空" },
    "docUrl": { "type": "string", "format": "uri", "maxLength": 500 },
    "softwareVersionId": { "type": "integer", "minimum": 1, "description": "关联工控软件版本" },
    "draft": { "type": "boolean", "default": false, "description": "true 只存草稿，不进入评审" },
    "chain": {
      "type": "array", "maxItems": 6,
      "description": "评审链；省略时 MCP 自动按 review-config 补全",
      "items": {
        "type": "object",
        "properties": {
          "reviewers": { "type": "array", "items": { "type": "string" } },
          "skipped": { "type": "boolean" },
          "skipReason": { "type": "string", "maxLength": 200 }
        },
        "additionalProperties": false
      }
    }
  },
  "required": ["title"],
  "allOf": [
    {
      "if": {
        "properties": { "draft": { "type": "boolean", "enum": [false] } }
      },
      "then": { "required": ["description", "businessValue", "acceptanceCriteria", "expectedDate"] }
    }
  ],
  "additionalProperties": false
}
```

**submit_requirement**

```json
{
  "type": "object",
  "properties": {
    "requirementId": { "type": "integer", "minimum": 1 },
    "chain": {
      "type": "array", "maxItems": 6,
      "description": "省略时 MCP 自动补全",
      "items": {
        "type": "object",
        "properties": {
          "reviewers": { "type": "array", "items": { "type": "string" } },
          "skipped": { "type": "boolean" },
          "skipReason": { "type": "string", "maxLength": 200 }
        },
        "additionalProperties": false
      }
    },
    "notifiers": { "type": "array", "items": { "type": "string" }, "maxItems": 20 }
  },
  "required": ["requirementId"],
  "additionalProperties": false
}
```

**decide_requirement_review**

```json
{
  "type": "object",
  "properties": {
    "requirementId": { "type": "integer", "minimum": 1 },
    "nodeId": { "type": "integer", "minimum": 1, "description": "取自 get_requirement.reviewNodes[].id" },
    "decision": { "type": "string", "enum": ["approved", "rejected"] },
    "note": { "type": "string", "maxLength": 1000, "description": "驳回时至少 2 个字符" },
    "checklist": {
      "type": "array", "items": { "type": "string" }, "maxItems": 20,
      "description": "通过时必须逐项覆盖该节点的评审要点"
    }
  },
  "required": ["requirementId", "nodeId", "decision"],
  "additionalProperties": false
}
```

### 2.5 任务

**checkin_task**

```json
{
  "type": "object",
  "properties": {
    "taskId": { "type": "integer", "minimum": 1 },
    "progress": { "type": "integer", "minimum": 0, "maximum": 100 },
    "note": { "type": "string", "minLength": 2, "maxLength": 1000 },
    "blocker": { "type": "string", "maxLength": 500, "description": "解除阻塞时传空字符串" },
    "idempotencyKey": { "type": "string", "minLength": 8, "maxLength": 120, "description": "用于 MCP 进程内短期去重；后端无原生幂等" }
  },
  "required": ["taskId", "progress", "note"],
  "additionalProperties": false
}
```

### 2.6 Issue

**list_issues**

```json
{
  "type": "object",
  "properties": {
    "status": { "type": "string", "enum": ["all", "open", "in_progress", "resolved", "closed"], "default": "all" },
    "type": { "type": "string", "enum": ["all", "risk", "bug", "blocker", "dependency"], "default": "all" },
    "severity": { "type": "string", "enum": ["all", "P0", "P1", "P2", "P3"], "default": "all" },
    "projectId": { "type": "integer", "minimum": 1 },
    "q": { "type": "string", "maxLength": 80 },
    "owner": { "type": "string", "description": "按负责人过滤（MCP 侧）" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
    "offset": { "type": "integer", "minimum": 0, "default": 0 }
  },
  "additionalProperties": false
}
```

**create_issue**

```json
{
  "type": "object",
  "properties": {
    "title": { "type": "string", "minLength": 2, "maxLength": 120 },
    "description": { "type": "string", "maxLength": 2000, "default": "" },
    "type": { "type": "string", "enum": ["risk", "bug", "blocker", "dependency"], "default": "risk" },
    "severity": { "type": "string", "enum": ["P0", "P1", "P2", "P3"], "default": "P1" },
    "projectId": { "type": "integer", "minimum": 1 },
    "owner": { "type": "string", "description": "负责人，默认当前用户" },
    "dueDate": { "type": "string", "format": "date" }
  },
  "required": ["title"],
  "additionalProperties": false
}
```

**update_issue**

```json
{
  "type": "object",
  "properties": {
    "issueId": { "type": "integer", "minimum": 1 },
    "status": { "type": "string", "enum": ["open", "in_progress", "resolved", "closed"] },
    "resolution": { "type": "string", "maxLength": 1000, "description": "resolved/closed 时必填" }
  },
  "required": ["issueId", "status"],
  "additionalProperties": false
}
```

### 2.7 工控软件

**list_software**

```json
{
  "type": "object",
  "properties": {
    "status": { "type": "string", "enum": ["all", "pending", "trial", "published", "retired"], "default": "all" },
    "category": { "type": "string", "enum": ["all", "SCADA", "HMI", "PLC 编程", "组态软件", "DCS", "工业数据"], "default": "all" },
    "q": { "type": "string", "maxLength": 80 },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
    "offset": { "type": "integer", "minimum": 0, "default": 0 }
  },
  "additionalProperties": false
}
```

**get_software**

```json
{
  "type": "object",
  "properties": {
    "softwareId": { "type": "integer", "minimum": 1 },
    "includeVersions": { "type": "boolean", "default": true },
    "versionStatus": {
      "type": "string",
      "enum": ["all", "pending", "reviewing", "approved", "rejected", "released"],
      "default": "all"
    },
    "versionLimit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 10 }
  },
  "required": ["softwareId"],
  "additionalProperties": false
}
```

**register_software_version**

```json
{
  "type": "object",
  "properties": {
    "softwareId": { "type": "integer", "minimum": 1 },
    "version": { "type": "string", "minLength": 1, "maxLength": 40, "description": "同一软件内唯一，如 V2.3.1" },
    "notes": { "type": "string", "minLength": 4, "maxLength": 2000, "description": "版本说明/变更点" },
    "releaseDate": { "type": "string", "format": "date" },
    "risk": { "type": "string", "maxLength": 1000 },
    "rollback": { "type": "string", "maxLength": 1000 },
    "projectId": { "type": "integer", "minimum": 1, "description": "关联项目" }
  },
  "required": ["softwareId", "version", "notes"],
  "additionalProperties": false
}
```

### 2.8 周报

**list_reports**

```json
{
  "type": "object",
  "properties": {
    "status": { "type": "string", "enum": ["all", "draft", "published"], "default": "all" },
    "author": { "type": "string", "description": "按作者过滤；非 all 数据范围只能查自己" },
    "weekStart": { "type": "string", "format": "date" },
    "weekEnd": { "type": "string", "format": "date" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
    "offset": { "type": "integer", "minimum": 0, "default": 0 }
  },
  "additionalProperties": false
}
```

**create_weekly_report**

```json
{
  "type": "object",
  "properties": {
    "weekStart": { "type": "string", "format": "date" },
    "weekEnd": { "type": "string", "format": "date" },
    "projectIds": { "type": "array", "items": { "type": "integer", "minimum": 1 }, "minItems": 1, "maxItems": 20 },
    "title": { "type": "string", "maxLength": 120 },
    "summary": { "type": "string", "maxLength": 3000 },
    "nextPlan": { "type": "string", "maxLength": 3000 },
    "risks": { "type": "string", "maxLength": 2000 }
  },
  "required": ["weekStart", "weekEnd", "projectIds"],
  "additionalProperties": false
}
```

**publish_weekly_report**

```json
{
  "type": "object",
  "properties": {
    "reportId": { "type": "integer", "minimum": 1 }
  },
  "required": ["reportId"],
  "additionalProperties": false
}
```

### 2.9 团队

**get_team_cockpit**

```json
{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

---

## 3. 身份与权限

### 3.1 身份如何进入 MCP

MCP 不允许在工具参数里出现 `actor` / `user`。身份必须由 transport 层绑定：

1. **stdio 单用户模式（本地开发）**
   - MCP 客户端启动 server 时注入 `PMS_MCP_ACTOR=陈晨`。
   - MCP server 把它转成 `x-pms-user: %E9%99%88%E6%99%A8` 调用 Express。
2. **API Key 映射模式（团队共享 / HTTP 网关）**
   - 客户端带 `Authorization: Bearer pms_xxx` 连到 MCP HTTP 网关。
   - 网关用 `PMS_MCP_API_KEYS='{"pms_xxx":"陈晨"}'` 映射成系统用户名，再注入 `PMS_MCP_ACTOR` 启动/转发给 stdio server。
   - 映射表只存在于服务端，agent 无法指定或伪造。
3. **生产建议**
   - 现有后端没有认证，`x-pms-user` 可被任意客户端伪造。MCP 只能降低风险：让 Express 只监听 `127.0.0.1`，由 MCP 网关唯一访问；或在 Express 增加 Token 中间件，MCP 用服务账号调用并携带真实用户身份。

### 3.2 复用现有 data-scope，而不是重写

- MCP **不做权限过滤**，只透传身份；所有项目/需求/Issue/软件/周报的可见性由 `scopeProjects`、`scopeRequirements`、`scopeIssues`、`scopeSoftware` 决定。
- MCP 只在已授权的返回结果上做**分页、字段裁剪、排序**，不改变可见集合。
- 列表响应保留后端 `scopeNote`，并在 MCP 的 `structuredContent` 里增加 `scope: {dataScope, note}`，让 agent 知道“不是没有数据，而是当前范围看不到”。
- 写操作只透传，不预判业务规则；后端 `assertPermission` / guard 仍是最终裁决。

### 3.3 无权限/越权的表达

| 情况 | HTTP | MCP kind | 文案 |
|---|---|---|---|
| 角色缺少权限点 | 403 | `missing_permission` | 当前角色不具备该操作权限，请让有权限的同事执行 |
| 对象不在数据范围 | 403 | `not_found_or_no_access` | 目标不存在或不在你的数据范围内（**不暴露对象是否存在**） |
| 对象不存在 | 404 | `not_found_or_no_access` | 目标不存在，或已被删除 |
| 不是指定审批人 | 403 | `missing_permission` | 你不是当前节点的审批人 |
| 未登录/身份缺失 | 401 | `auth_required` | MCP 会话未绑定有效用户身份 |

- 对 403 的“数据范围”类错误，MCP **丢弃后端原文**（后端会写“该项目不在你的数据范围内”，泄露存在性），只返回统一模糊文案。
- `upstreamMessage` 仅在 `missing_permission` 时保留，因为权限点名称不泄露业务对象。

---

## 4. 审批类操作设计

原则：**提交与审批分离；agent 不能代替他人审批；只推进当前用户自己的待办节点。**

### 4.1 启动确认

- `initiate_project_startup(projectId, dryRun)`
  - `dryRun=true` 时只调 `GET /launch-check`，返回 `{checks, passed, blockers}`，不改变状态。
  - 真正发起时先跑 check，全部通过才 `POST /launch`。
  - 返回：
    ```json
    {
      "projectId": 12,
      "status": "startup_confirming",
      "startup": { "round": 1, "pendingReviewers": ["王敏", "李强"], "myActionRequired": false },
      "nextAction": "等待王敏、李强确认；当前用户不是确认人，不能代为确认"
    }
    ```
- `confirm_project_startup(projectId)`
  - 无 `reviewer` 参数；后端按当前用户判定。
  - 只有 `startup.pendingReviewers` 包含当前用户时才允许；否则返回 `missing_permission`。
  - 成功后返回剩余待确认人和 `myActionRequired=false`。

### 4.2 项目变更

- `create_project_change` 返回审批链，而不是“已生效”：
  ```json
  {
    "change": { "changeId": 88, "code": "PC-0088", "status": "reviewing" },
    "projectLocked": true,
    "nodes": [
      { "nodeId": 201, "sequence": 1, "roleLabel": "技术负责人", "reviewers": ["李强"], "decision": "pending" },
      { "nodeId": 202, "sequence": 2, "roleLabel": "项目经理", "reviewers": ["王敏"], "decision": "pending" }
    ],
    "myActionRequired": false,
    "waitingOn": ["李强"]
  }
  ```
- `decide_project_change(changeId, nodeId, decision, note)`
  - 不接受 `reviewer` 参数；MCP 固定传 `reviewer = 当前用户`。
  - 只允许当前 pending 节点；`nodeId` 必须来自 `get_project.pendingChanges[].nodes`。
  - `approve` 会应用变更；`reject` 必须写原因（≥4 字）。
  - 返回 `{changeStatus, nextNode: {nodeId, roleLabel, reviewers} | null, applied: boolean}`。

### 4.3 需求评审

- `get_requirement` 返回 `reviewNodes`（按 `sequence` 排序，含 `decision/reviewers/checklist`），agent 必须先读再决定。
- `decide_requirement_review`
  - `approved` 时如果该节点配置了 checklist，必须逐项传入；否则后端 400。
  - `rejected` 直接终止整条评审链，`note` 至少 2 字。
- 变更评审期间，原需求评审会返回 409 `CHANGE_REVIEWING`；agent 应转去处理需求变更链（当前版本未暴露该工具，见第 10 节路线图）。

### 4.4 禁止事项

- 不提供 `reviewer` / `decidedBy` / `applicant` 入参。
- 不提供“批量审批”“跳过节点”“退回上一节点”。
- 不在一次调用里既提交又审批；提交接口只返回节点与待办人。
- 审批类工具全部 `readOnlyHint=false`、`idempotentHint=false`；重复调用由后端 409 兜底。

---

## 5. 写操作的安全设计

### 5.1 注解（annotations）

| 工具 | readOnlyHint | destructiveHint | idempotentHint | 说明 |
|---|---|---|---|---|
| `get_my_workspace` / `list_*` / `get_*` | true | false | true | 只读 |
| `initiate_project_startup` | false | false | false | 改变生命周期；重复调用 409 |
| `confirm_project_startup` | false | false | false | 单人单次；重复确认 409 |
| `create_project` | false | false | false | 创建；需求会被标记已转项目 |
| `create_project_change` | false | **true** | false | 可包含删除任务、中止/完成项目、换负责人 |
| `decide_project_change` | false | **true** | false | 通过后应用破坏性条目 |
| `create_requirement` / `submit_requirement` | false | false | false | 提交进入评审 |
| `decide_requirement_review` | false | false | false | 结论不可撤回 |
| `checkin_task` | false | false | false | 追加点检记录，不幂等 |
| `create_issue` / `update_issue` | false | false | false | 流转会通知相关人 |
| `register_software_version` | false | false | false | 版本号唯一，重复 409 |
| `create_weekly_report` | false | false | false | 生成草稿 |
| `publish_weekly_report` | false | false | true | 发布后不可编辑；重复调用返回已发布对象 |

### 5.2 显式确认

- `create_project_change` 的 `confirm` 是 **const true 且 required**：模型必须显式表达“确认发起变更”，不能默认。
- `decide_project_change` 的 `confirm` 在以下情况必须为 true：
  - 变更包含 `task_delete`；
  - 变更包含 `project_status` 且目标为 `aborted` / `completed`；
  - 变更包含 `project_owner`。
  MCP 在调用前读取 `get_project.pendingChanges` 判断条目类型，不满足则本地拒绝，避免“审批顺手删任务”。
- 删除项目/需求/任务、撤回变更、驳回启动确认等**破坏性工具不暴露**（见第 8 节）。

### 5.3 幂等性

| 操作 | 幂等？ | 处理 |
|---|---|---|
| `checkin_task` | 否（追加记录） | 入参 `idempotencyKey`；MCP 进程内 10 分钟缓存（key = actor + taskId + progress + key），命中返回 `deduplicated=true`。重启失效；后端无原生幂等（G9） |
| `create_issue` | 否 | 不做去重；重复提交会产生两条 Issue，agent 应先 `list_issues` 查重 |
| `register_software_version` | 半幂等 | 版本号唯一，重复返回 409 `DUPLICATE` |
| `create_project_change` | 半幂等 | 在途变更 guard：重复返回 409 `CHANGE_REVIEWING` |
| `submit_requirement` | 半幂等 | 已提交返回 409 `DUPLICATE` |
| `decide_*` | 否 | 节点已有结论返回 409；重试前先读取节点 |
| `publish_weekly_report` | 是 | 已发布直接返回对象 |
| `initiate_project_startup` | 半幂等 | 处于启动确认/变更审批时 409 |

### 5.4 审计与留痕

- 现有留痕：`systemAuditLogs`（`audit(actor, action, target, detail)`）覆盖启动确认、需求提交/撤回、变更发起/审批、版本发布等关键动作；Issue 有 `issueEvents`；点检有 `taskCheckins`；通知有 `notifications`。
- MCP 侧统一附加 `x-pms-mcp-client: pms-mcp-server/0.1.0`，但后端目前不读取。
- 建议（不在本次改业务代码范围内）：
  - Express 增加中间件，把 `x-pms-mcp-client`、工具名、调用耗时写入 `systemAuditLogs`；
  - MCP 网关日志记录 `actor/tool/argsHash/status/businessCode`，不记录需求正文等敏感内容；
  - 写操作日志保留 `businessCode`，便于回溯 409 原因。

---

## 6. 返回结构与分页

### 6.1 统一信封

成功：

```json
{
  "content": [{ "type": "text", "text": "人类可读的中文摘要" }],
  "structuredContent": {
    "ok": true,
    "data": { },
    "page": { "total": 12, "limit": 20, "offset": 0, "hasMore": false, "nextOffset": null },
    "scope": { "dataScope": "involved", "note": "当前数据范围：我负责或参与的项目" }
  }
}
```

失败：

```json
{
  "content": [{ "type": "text", "text": "操作失败：项目有变更正在审批，写操作被锁定。" }],
  "structuredContent": {
    "ok": false,
    "error": {
      "kind": "conflict",
      "retryable": false,
      "hint": "项目有变更正在审批，写操作被锁定；等审批结束后重试。",
      "httpStatus": 409,
      "businessCode": "CHANGE_REVIEWING",
      "upstreamMessage": "项目有变更正在审批，暂不能修改任务"
    }
  },
  "isError": true
}
```

`content` 永远是中文摘要，`structuredContent` 才是机器字段；agent 优先解析后者。

### 6.2 列表分页

- `list_projects`、`list_requirements`、`list_issues`、`list_reports`、`list_software`、`list_my_tasks`、`list_project_tasks` 统一返回 `page`。
- 后端目前不分页（G3），MCP 先取全量再切片；`total` 是**当前数据范围内过滤后的总数**。
- `hasMore=true` 时 agent 用 `nextOffset` 继续；不要一次把 `limit` 调到 50 以上。
- `list_my_tasks` 额外返回：
  ```json
  {
    "degraded": true,
    "source": { "strategy": "projects+project-detail", "projectsScanned": 18, "projectsSkipped": 0, "projectsTruncated": false }
  }
  ```
  明确告诉模型这是组合查询，不是后端原生能力。

### 6.3 字段裁剪

| 工具 | 返回字段 | 明确不返回 |
|---|---|---|
| `list_projects` | id/code/name/status/health/progress/owner/priority/startDate/endDate/taskStats/updatedAt | 任务树、变更条目、checkins |
| `get_project` | 上述摘要 + `taskPreview`（≤8 条）+ `pendingChanges`（节点）+ `changeRoles` + `startup` | 完整 `tasks` 树、全部历史变更、全部 checkins |
| `list_project_tasks` | taskId/title/status/progress/assignees/dates/priority/blocked/overdue/parentId | 任务描述全文、点检历史 |
| `list_requirements` | id/code/title/status/priority/proposer/proposerMember/expectedDate/projectCode/updatedAt | 正文、评审链、变更 |
| `get_requirement` | 正文 + `reviewNodes` + `activeChange` + `canConvert/canChange` + 最近 notes | 附件二进制、全部历史变更条目 |
| `list_issues` | id/code/title/type/severity/status/owner/reporter/projectName/dueDate/isOverdue/updatedAt | notes、事件流全文 |
| `list_software` | id/code/name/category/status/owner/latestVersion/versionCount/updatedAt | 版本明细、附件 |
| `get_software` | 软件摘要 + 版本数组（默认 10 条，按 `versionLimit`） | 版本评审节点全文（默认只给 `reviewStatus`） |
| `list_reports` | id/weekStart/weekEnd/title/status/author/summaryPreview/projectCount/updatedAt | 周报正文全文 |

### 6.4 大对象的组合调用路径

- **查项目进展**：`get_my_workspace` → `list_projects` → `get_project`（摘要 + 锁定 + 在途变更）→ `list_project_tasks`（需要任务明细时）→ `list_issues(projectId)`（风险）。
- **查我的任务**：`get_my_workspace` → `list_my_tasks`（默认未完成）→ 需要上下文时 `get_project`。
- **更新进度**：`list_my_tasks` → `checkin_task`；如返回 `autoCompleted`，再 `get_project` 确认项目完成。
- **发起启动确认**：`get_project`（确认 planning 且无变更）→ `initiate_project_startup(dryRun=true)` → 检查通过后 `initiate_project_startup()`。
- **审批项目变更**：`get_project`（`pendingChanges[].nodes`）→ `decide_project_change` → 再次 `get_project` 看下一节点。
- **需求评审**：`get_requirement`（`reviewNodes` + checklist）→ `decide_requirement_review`。
- **Issue 流转**：`list_issues` → `create_issue` / `update_issue`。
- **软件版本**：`list_software` → `get_software`（版本 + 评审状态）；登记用 `register_software_version`。

---

## 7. 错误映射

后端只有 `{ message }`，MCP 用 HTTP 状态 + 中文关键词推导稳定业务码（G8 是建议后端补齐 `code`）。

| HTTP | MCP kind | businessCode 示例 | retryable | 建议 hint |
|---|---|---|---|---|
| 401 | `auth_required` | `UNAUTHENTICATED` | false | 检查 MCP 身份绑定 |
| 403（角色） | `missing_permission` | `MISSING_PERMISSION` | false | 当前角色不能执行，请换有权限的人 |
| 403（范围） | `not_found_or_no_access` | `OUT_OF_SCOPE` | false | 目标不存在或不在你的数据范围内 |
| 404 | `not_found_or_no_access` | `NOT_FOUND` | false | 目标不存在或已删除 |
| 409 未启动 | `conflict` | `PROJECT_NOT_STARTED` | false | 先走启动确认 |
| 409 启动确认中 | `conflict` | `STARTUP_CONFIRMING` | false | 等确认结束 |
| 409 变更审批中 | `conflict` | `CHANGE_REVIEWING` | false | 等审批结束 |
| 409 终态 | `conflict` | `PROJECT_TERMINAL` | false | 走项目变更/重启 |
| 409 结构锁定 | `conflict` | `PROJECT_LOCKED` | false | 需发起项目变更 |
| 409 顺序错误 | `conflict` | `FLOW_SEQUENCE` | false | 先处理上一个节点 |
| 409 重复 | `conflict` | `DUPLICATE` | false | 先读最新状态 |
| 400/422 | `validation` | `REQUIRED_FIELD_MISSING` / `INVALID_MEMBER` / `INVALID_DATE` | false | 按 hint 修正参数 |
| 429 | `rate_limited` | `RATE_LIMITED` | true | 稍后重试 |
| 5xx | `server_error` | `UPSTREAM_SERVER_ERROR` | true | 稍后重试/联系管理员 |
| 网络失败 | `upstream_unavailable` | `UPSTREAM_UNREACHABLE` | true | 检查后端与 baseUrl |
| 配置错误 | `config_error` | `MCP_CONFIG_INVALID` | false | 补 `PMS_MCP_ACTOR` / Key 映射 |

要点：

- `retryable=true` 只用于 429、5xx、网络失败；业务 409 一律不重试，否则 agent 会陷入循环。
- 保留后端原文到 `upstreamMessage`，但 403 范围错误除外。
- 快照/版本号冲突没有专门错误码，统一落到 `DUPLICATE` / `BUSINESS_CONFLICT`。

---

## 8. 不建议暴露给 agent 的能力

| 能力 | 相关接口 | 理由 |
|---|---|---|
| 角色/权限配置 | `GET/POST/PATCH/DELETE /api/system/roles` | 可直接提权；一次错误配置影响全系统 |
| 用户增删改/停用 | `POST/PATCH/DELETE /api/system/users` | 身份与审计主体不可由 agent 改动 |
| 流程定义改写/重置 | `PATCH/POST /api/system/flows/:key` | 改变审批链语义，绕过既有治理 |
| 直接改项目状态 | `POST /api/projects/:id/status`（已 405） | 必须走项目变更审批；不提供任何绕过入口 |
| 删除项目/需求/任务 | `DELETE /api/tasks/:id`、`DELETE /api/issues/:id`、`DELETE /api/software/:id`、`DELETE /api/reports/:id` | 破坏性强、难回滚；任务删除只能作为已审批变更的一个条目 |
| 撤回/驳回启动确认、撤回变更 | `startup/withdraw`、`changes/:id/withdraw` | 影响多人流程；应由人判断 |
| 审批他人节点 | 所有 `decision` 接口 | 违背职责分离；MCP 固定 `reviewer=当前用户` |
| 软件版本发布/删除/评审链配置 | `.../publish`、`DELETE .../versions/:id`、`/api/software/review-config` | 生产发布风险高；评审链配置属治理 |
| 附件/文档上传下载 | `/api/uploads/:filename`、attachments | 二进制与大小限制；可能泄露文件内容 |
| 通知群发/催办 | `/api/notifications`、`.../remind` | 易造成骚扰；有 429 限流 |
| 管理看板/RBAC 读取 | `/api/overview`、`/api/system/rbac` | 全局敏感信息；普通业务工具无需 |
| 周报编辑/删除 | `PATCH/DELETE /api/reports/:id` | 发布后不可改；编辑草稿可由人在前端完成 |
| 团队/部门/成员写操作 | `/api/team/*` | 组织架构变更不属于业务执行链路 |

---

## 9. 可运行 TypeScript MCP Server 骨架

位置：`mcp-server/`。已实现 5 个代表性工具：

| 工具 | 覆盖链路 | 后端调用 |
|---|---|---|
| `get_my_workspace` | 身份 + 待办 | `GET /api/session` + `/api/session/inbox` |
| `list_my_tasks` | 查我的任务（含缺口降级） | `GET /api/projects` + 每个项目 `GET /api/projects/:id` |
| `get_project` | 查项目进展/锁定/审批节点 | `GET /api/projects/:id` |
| `checkin_task` | 更新进度 / 点检 | `POST /api/tasks/:id/checkins` |
| `create_issue` | 登记 Issue | `POST /api/issues` |

### 9.1 目录与命令

```
mcp-server/
  package.json
  tsconfig.json          # strict + noUncheckedIndexedAccess + exactOptionalPropertyTypes
  src/
    config.ts            # 身份解析（API Key 映射 / PMS_MCP_ACTOR）
    errors.ts            # 401/403/404/409/422 → kind + retryable + hint
    pmsClient.ts         # fetch 封装，透传 x-pms-user
    index.ts             # McpServer + 5 个工具 + 分页/裁剪/幂等缓存
```

```powershell
cd e:\projects\pms\mcp-server
npm install
npm run typecheck   # tsc --noEmit，strict
npm run build
npm start
```

### 9.2 关键实现片段

```ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer(
  { name: 'pms-mcp-server', version: '0.1.0' },
  { instructions: '身份由服务端环境绑定；工具参数不能指定操作人。' }
);

server.registerTool(
  'checkin_task',
  {
    title: '登记任务进度/点检',
    description: '写进度、进展说明、阻塞原因；项目未启动/锁定/终态时后端拒绝。',
    inputSchema: {
      taskId: z.number().int().positive(),
      progress: z.number().int().min(0).max(100),
      note: z.string().min(2).max(1000),
      blocker: z.string().max(500).optional(),
      idempotencyKey: z.string().min(8).max(120).optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  },
  async (args) => guarded(async () => {
    const raw = await pms.post(`/api/tasks/${args.taskId}/checkins`, {
      progress: args.progress,
      note: args.note,
      blocker: args.blocker ?? ''
    });
    return okResult({ ... }, '已登记进度。');
  })
);
```

### 9.3 MCP 客户端配置

Claude Desktop / Trae 的 `mcpServers` 片段（stdio）：

```json
{
  "mcpServers": {
    "pms": {
      "command": "node",
      "args": ["e:/projects/pms/mcp-server/dist/index.js"],
      "env": {
        "PMS_API_BASE_URL": "http://localhost:3001",
        "PMS_MCP_ACTOR": "陈晨",
        "PMS_MCP_TIMEOUT_MS": "15000"
      }
    }
  }
}
```

API Key 映射模式（推荐给多人共用网关）：

```json
{
  "mcpServers": {
    "pms": {
      "command": "node",
      "args": ["e:/projects/pms/mcp-server/dist/index.js"],
      "env": {
        "PMS_API_BASE_URL": "http://127.0.0.1:3001",
        "PMS_MCP_API_KEY": "pms_dev_chenchen",
        "PMS_MCP_API_KEYS": "{\"pms_dev_chenchen\":\"陈晨\"}"
      }
    }
  }
}
```

### 9.4 Agent 调用示例

查我的工作台与任务：

```jsonl
{ "name": "get_my_workspace", "arguments": {} }
{ "name": "list_my_tasks", "arguments": { "includeCompleted": false, "limit": 10 } }
```

查项目并点检：

```jsonl
{ "name": "get_project", "arguments": { "projectId": 12, "taskPreviewLimit": 8 } }
{ "name": "checkin_task", "arguments": { "taskId": 320, "progress": 60, "note": "完成接口联调，等待现场验证", "idempotencyKey": "chat-20261109-task320-60" } }
```

登记 Issue：

```json
{ "name": "create_issue", "arguments": { "title": "PLC 采集偶发丢包", "description": "现场 5 分钟出现 3 次采集超时", "type": "risk", "severity": "P1", "projectId": 12, "dueDate": "2026-11-15" } }
```

### 9.5 骨架的行为边界

- `list_my_tasks` 是组合查询：只保留叶子任务（避免父任务汇总行重复），最多扫描 40 个可见项目、并发 4 个项目详情；单项目 403/404 会跳过并在 `source.projectsSkipped` 计数；返回 `degraded=true`。
- `get_project` 不返回完整任务树；审批节点从 `pendingChanges[].nodes` 取。
- `checkin_task` 的幂等缓存只在单进程内有效，重启后丢失；不要把它当成后端幂等。
- 未实现审批类工具（`initiate_project_startup`、`decide_*`、`create_project_change`）的代码，仅在本文档给出 schema 与调用契约；骨架先验证身份透传与只读/低风险写链路。

---

## 10. 落地顺序建议

### 阶段 P0：只读验证（1 周内）

1. `get_my_workspace`、`pmsClient` 身份透传、401/403 映射。
2. `list_projects`、`get_project`、`list_project_tasks`：验证数据范围与字段裁剪。
3. `list_requirements`、`get_requirement`、`list_issues`、`list_software`、`get_software`、`list_reports`、`get_team_cockpit`。
4. `list_my_tasks` 先按组合查询上线，标注 `degraded=true`，同时推动 G2 后端接口。

**通过标准**：不同数据范围账号（all/owned/involved/self）看到的数据集合与 Web 端一致；403 不泄露对象存在性；单次返回体积可控（建议 < 30KB）。

### 阶段 P1：低风险写操作

1. `checkin_task`：只对已完成启动的项目开放；先小范围用户试用，观察重复点检。
2. `create_issue`、`update_issue`：验证项目可见性校验与通知。
3. `create_weekly_report`、`publish_weekly_report`：发布前要求 agent 展示摘要并等待人确认（客户端交互层做，不由工具强制）。
4. `register_software_version`：验证 `operator=当前用户`，避免默认 `CURRENT_USER`。

**回滚方式**：MCP 侧按 `PMS_MCP_TOOLSET=readonly|p1|p2` 注册工具集；出问题切回 `readonly` 并重启 server，业务数据不受影响。

### 阶段 P2：审批与生命周期写操作

1. `initiate_project_startup`（先只开 `dryRun`）→ 再开真正发起。
2. `confirm_project_startup`。
3. `create_project_change`（先只允许 `project_period`/`task_update`，再逐步放开 `task_delete`、`project_status`）。
4. `decide_project_change`、`decide_requirement_review`。
5. `create_project`、`create_requirement`、`submit_requirement`（依赖 review-config 自动补链）。

**风险点**：

- **权限放大**：`all` 范围账号的 `isProjectOwner` 放行；建议先修 G14 再开放变更/启动工具。
- **审批误操作**：`decide_*` 不可撤销；工具返回必须包含“下一步是谁”，客户端需二次确认。
- **重复写入**：checkin 追加记录；agent 重试要带 `idempotencyKey`，并推动 G9。
- **上下文爆炸**：`get_project` 只给预览；`list_*` 上限 50，禁止 agent 自行放大。
- **身份错配**：软件版本等接口默认 `CURRENT_USER`；工具必须显式覆盖，后端修 G12。

**监控**：记录 `actor/tool/status/businessCode/latency/argsHash`；对 409 按 code 统计（`PROJECT_LOCKED`、`CHANGE_REVIEWING` 高发说明 agent 未先读状态）；对 403 统计权限缺口，反哺角色配置。

**建议后续工具（本版未暴露）**：需求变更发起/审批、任务新增/编辑/删除（作为变更条目）、软件版本评审与发布、Issue notes、项目文档读取、统一 `get_my_approvals`（依赖 G10）。
