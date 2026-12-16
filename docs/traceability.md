# PMS P2 可追溯链路契约

> 版本：v1（2026-12-16）。本轮只写契约，不改代码。
> 配套：[pms-p2-contract.md](./pms-p2-contract.md)、[department-board.md](./department-board.md)。
> 目标：需求 → 项目 → 问题 → 版本/发布 形成可双向下钻、可权限裁剪、可分页的显式链路；历史数据可回填、可对账。

---

## 0. 一页结论

- **关系落表**：需求↔项目从 `projects.requirementId + mergedRequirementIds` 升级为 `projectRequirements` 关系表；Issue 增 `requirementId / taskId / softwareVersionId`。
- **统一解析**：`GET /api/entities/:type/:id/links` 由注册表按实体类型解析相邻关系，支持 `depth=1|2`、分页、方向、类型过滤、权限裁剪。
- **统一交互**：`EntityLink`（行内实体链接）与 `TraceBreadcrumb`（链路面包屑/胶囊）两个组件；详情右侧“关系”栏与动态“只看本链路”共用。
- **不建通用边表**：关系类型有限且各有业务语义，注册表 + 现有外键即可；新增关系只加 resolver。
- **回填可验收**：旧列 100% 对账；Issue 仅在项目唯一需求时回填；历史事件按 `dedupeKey` 幂等回填。
- **权限不泄露**：根不可见 404；相邻实体不可见则不返回、不计数；`links` 不返回敏感字段。

**接口：6 个**（通用 links 3 + 项目需求关系 3）。

---

## 1. 现状与问题

| 现状 | 位置 | 问题 | P2 处理 |
| --- | --- | --- | --- |
| 需求→项目单列 + 合并 ID JSON | [db.js](../server/db.js#L107-L121) | 只能项目查需求，不能需求查项目；JSON 无法索引 | `projectRequirements`；旧列双写一迭代 |
| 需求完成同步靠遍历 JSON | [project-lifecycle.js](../server/project-lifecycle.js#L708-L757) | 逻辑耦合；多项目/多需求难追溯 | 关系表读取；同步逻辑保持 |
| Issue 只有 `projectId` | [db.js](../server/db.js#L209-L225) | 详情显示“关联需求：未记录”；无法定位任务/版本 | 增 3 列 + 索引 |
| 版本只挂项目/软件 | [db.js](../server/db.js#L244-L260) | 需求、Issue 与版本无显式关系 | Issue 增 `softwareVersionId`；需求保留 `softwareVersionId` |
| 详情关系栏缺失 | [ProjectDetail.tsx](../src/pages/ProjectDetail.tsx)、RequirementDetail/IssueDetail | 每页各写一套跳转；无统一解析 | `EntityLink` + `TraceBreadcrumb` + links API |
| 动态无目标实体 | [ProjectDetail.tsx](../src/pages/ProjectDetail.tsx#L1878-L2111) | 事件无法回到实体；无“只看本链路” | `activityEvents.payload.target`；links 过滤 |
| 历史 Issue 无归属 | 数据 | 多数只有项目，无法判断需求 | 唯一需求项目回填；其余留空 |

---

## 2. 关系模型

### 2.1 主链与方向

```
需求 ──projectRequirements── 项目 ──issues.projectId── 问题
  │                              │                        │
  │ requirements.softwareVersionId│ softwareVersions.projectId│ issues.softwareVersionId
  ▼                              ▼                        ▼
版本 ◄──────────────────────── 版本 ◄────────────────── 版本
  │
  └─ softwareReviews / approvalInstances / softwareArtifacts / upgrade*
```

### 2.2 关系矩阵

| From | To | 承载 | 方向 | 说明 |
| --- | --- | --- | --- | --- |
| requirement | project | `projectRequirements` | 双向 | `isPrimary` 标记主需求 |
| requirement | issue | `issues.requirementId` | 双向 | 问题可挂需求 |
| requirement | version | `requirements.softwareVersionId` | 双向 | 目标/修复版本 |
| requirement | approval | `approvalInstances(bizType='requirement')` | 双向 | 评审实例 |
| project | requirement | `projectRequirements` + 旧列 | 双向 | 旧列兼容 |
| project | issue | `issues.projectId` | 双向 | 现有 |
| project | version | `softwareVersions.projectId` | 双向 | 现有 |
| project | milestone | `projectMilestones.projectId` | 双向 | P2 |
| project | task | `tasks.projectId` | 双向 | 现有 |
| project | approval | `approvalInstances.projectId` | 双向 | P1 |
| project | member | `projectMembers` | 双向 | P1 |
| task | issue | `issues.taskId` | 双向 | P2 |
| task | milestone | `tasks.milestoneId` | 双向 | P2 |
| task | acceptance | `taskAcceptances.taskId` | 双向 | 现有 |
| issue | version | `issues.softwareVersionId` | 双向 | P2 |
| version | software | `softwareVersions.softwareId` | 双向 | 现有 |
| version | approval | `approvalInstances(bizType='softwareVersion')` | 双向 | P1 |
| version | artifact/deployment | P5 表 | 双向 | P5 实现 |
| milestone | checkpoint | `milestoneCheckpoints` | 双向 | P2 |

### 2.3 实体类型与路由

| `:type` | 表 | 详情路由 | 权限入口 |
| --- | --- | --- | --- |
| `requirement` | `requirements` | `/requirements/:id` | `requirement:view` + 范围 |
| `project` | `projects` | `/projects/:id` | `assertProjectVisible` |
| `task` | `tasks` | `/projects/:projectId?tab=tasks&task=:id` | 项目可见 |
| `issue` | `issues` | `/issues/:id` | `assertIssueVisible` |
| `version` | `softwareVersions` | `/software/:softwareId?version=:id` | `software:view` |
| `milestone` | `projectMilestones` | `/projects/:projectId?tab=tasks&view=milestone&milestone=:id` | 项目可见 |
| `software` | `controlSoftware` | `/software/:id` | `software:view` |
| `approval` | `approvalInstances` | `/approvals/:id` | 实例可见性 |

未知类型 → 400 `LINK_TYPE_INVALID`。

---

## 3. `projectRequirements`

### 3.1 表结构

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `projectId` | INTEGER | FK `projects(id)` CASCADE |
| `requirementId` | INTEGER | FK `requirements(id)` CASCADE |
| `isPrimary` | INTEGER | 1=主需求；项目最多 1 条 |
| `linkedBy` | TEXT | 操作人 |
| `note` | TEXT | ≤200 |
| `createdAt` | TEXT | — |

索引与唯一键：

- `ux_project_requirements (projectId, requirementId)`
- `ux_project_requirements_primary (projectId) WHERE isPrimary=1`
- `idx_project_requirements_requirement (requirementId, createdAt DESC)`

### 3.2 规则

1. **唯一关系源**：新代码只读写关系表；`projects.requirementId/mergedRequirementIds` 双写一个迭代，之后只读。
2. **可关联状态**：需求 `status ∈ {approved, converted, completed}`；评审中/驳回不可关联；已关联项目不影响需求状态。
3. **主需求**：一个项目最多 1 条 `isPrimary=1`；更换主需求需显式 `setPrimary`，旧主降为 0。
4. **解除**：解除主需求前必须先指定新主需求，否则 409 `PRIMARY_REQUIREMENT_REQUIRED`；项目已 `completed` 时禁止解除（409 `PROJECT_CLOSED`）。
5. **部门**：项目有 `departmentId` 时，关联不校验需求部门（需求可跨部门提出）；写审计记录操作人与来源。
6. **需求完成同步**：项目 `completed` 时遍历关系表（替代 JSON），只把 `converted` 需求推进为 `completed`；行为与现有 [project-lifecycle.js](../server/project-lifecycle.js#L708-L757) 一致。
7. **合并立项**：创建项目时可一次关联多条；第一条为 `isPrimary=1`；事务内写入，任一条非法则整体回滚。

### 3.3 接口

| # | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| D4 | `GET /api/projects/:id/requirements` | 项目可见 | 列表含主需求标记、需求状态、提出人、期望日期 |
| D5 | `POST /api/projects/:id/requirements` | 负责人/`project:settings` | 关联需求；`{requirementId,isPrimary,note}`；重复 409 |
| D6 | `DELETE /api/projects/:id/requirements/:requirementId` | 同上 | 解除；主需求需先转移 |

`GET` 响应：

```json
{
  "items": [
    { "requirementId": 1024, "code": "REQ-2026-024", "title": "客户 360 视图升级", "status": "converted",
      "isPrimary": true, "proposer": "陈晨", "expectedDate": "2027-01-15", "linkedBy": "系统", "createdAt": "2026-11-20T10:00:00+08:00" },
    { "requirementId": 1031, "code": "REQ-2026-031", "title": "导出中心", "status": "approved",
      "isPrimary": false, "proposer": "顾行", "expectedDate": null, "linkedBy": "顾行", "createdAt": "2026-12-01T09:00:00+08:00" }
  ],
  "primaryRequirementId": 1024,
  "legacy": { "requirementId": 1024, "mergedRequirementIds": [1031], "inSync": true }
}
```

`legacy.inSync` 用于对账：关系表与旧列不一致时为 `false`，前端提示“数据待修复”，迁移脚本报告。

---

## 4. Issue 关联字段

### 4.1 增列

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `requirementId` | INTEGER NULL | NULL | FK `requirements(id)` ON DELETE SET NULL |
| `taskId` | INTEGER NULL | NULL | FK `tasks(id)` ON DELETE SET NULL |
| `softwareVersionId` | INTEGER NULL | NULL | FK `softwareVersions(id)` ON DELETE SET NULL |

索引：`idx_issues_requirement (requirementId)`、`idx_issues_task (taskId)`、`idx_issues_version (softwareVersionId)`。

### 4.2 校验与自动补全

| 场景 | 规则 |
| --- | --- |
| 只传 `taskId` | 自动补 `projectId = task.projectId`；任务必须可见 |
| 只传 `requirementId` | 不自动补 `projectId`（需求可能对应多项目）；要求调用方显式给 `projectId` 或后续在 UI 里选 |
| 传 `projectId + requirementId` | 需求必须已关联该项目，否则 400 `ISSUE_LINK_PROJECT_MISMATCH` |
| 传 `projectId + taskId` | 任务必须属于该项目，否则 400 `ISSUE_LINK_PROJECT_MISMATCH` |
| 传 `softwareVersionId` | 版本存在且可见；版本所属项目与 `projectId` 不一致时仅 warning，不阻断（跨项目修复） |
| 更新 | 任一关联字段变更写 `issue.linked/unlinked` 事件与审计 |
| 删除实体 | FK `SET NULL`；写 `issue.linked` 的 `unlinkedByCascade=true` 事件 |

### 4.3 视图

`issueView()` 增：

```json
{
  "links": {
    "requirement": { "id": 1024, "code": "REQ-2026-024", "title": "客户 360", "status": "converted" },
    "task": { "id": 41, "title": "接口联调", "status": "in_progress" },
    "version": { "id": 7, "version": "V3.2.0", "status": "approved" }
  }
}
```

- 列表行只返回 `links` 摘要（code/title），不返回完整实体。
- 详情页“关联”区展示三项，每项可点；为空时显示“去关联”而不是“未记录”。
- 提报弹窗：项目必填；任务/需求/版本可选，按项目过滤。

---

## 5. 统一 links 接口

### 5.1 `GET /api/entities/:type/:id/links`

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `depth` | 1\|2 | 1 | 1=直接相邻；2=两跳（图） |
| `direction` | `out/in/both` | `both` | 出边/入边/双向 |
| `types` | csv | — | 过滤目标类型，如 `requirement,issue` |
| `page/size` | number | 1/20 | `depth=1` 分页；`size` 最大 100 |
| `includeCounts` | 0\|1 | 1 | 是否返回分组计数 |

响应 `depth=1`：

```json
{
  "root": { "type": "project", "id": 12, "code": "PM-2026-012", "title": "客户 360 视图升级", "status": "in_progress", "href": "/projects/12" },
  "links": [
    { "relation": "projectRequirement", "direction": "out", "role": "primary",
      "type": "requirement", "id": 1024, "code": "REQ-2026-024", "title": "客户 360 视图升级",
      "status": "converted", "href": "/requirements/1024", "meta": { "isPrimary": true } },
    { "relation": "projectIssue", "direction": "out", "role": null,
      "type": "issue", "id": 88, "code": "IS-2026-088", "title": "登录超时",
      "status": "open", "href": "/issues/88", "meta": { "severity": "P1" } }
  ],
  "groups": [ { "type": "requirement", "count": 2 }, { "type": "issue", "count": 18 }, { "type": "version", "count": 1 } ],
  "truncated": false,
  "permissions": { "canLink": true, "canUnlink": true },
  "generatedAt": "2026-12-16T10:30:00+08:00"
}
```

响应 `depth=2`：

```json
{
  "root": { "type": "requirement", "id": 1024, "code": "REQ-2026-024", "title": "客户 360", "status": "converted" },
  "nodes": [ { "type": "project", "id": 12, "code": "PM-2026-012", "title": "客户 360 视图升级", "depth": 1 },
             { "type": "issue", "id": 88, "code": "IS-2026-088", "title": "登录超时", "depth": 2 } ],
  "edges": [ { "from": "requirement:1024", "to": "project:12", "relation": "projectRequirement" },
             { "from": "project:12", "to": "issue:88", "relation": "projectIssue" } ],
  "truncated": false,
  "limits": { "maxNodes": 50, "maxEdges": 100 }
}
```

规则：

- 根实体不可见 → 404 `ENTITY_NOT_FOUND`，不区分“不存在/无权限”。
- 相邻实体按各自可见性过滤；不可见的不出现在 `links/nodes`，也不计入 `groups`。
- `depth=2` 超限截断：按关系优先级（需求→项目→问题→版本）与 `updatedAt` 保留，`truncated=true`。
- 只返回摘要字段（code/title/status/id/href），不返回描述、附件、财务字段。
- 单请求最多 200 条边；分页只对 `depth=1` 生效。
- 缓存：请求级 memo；不跨请求缓存。

### 5.2 `POST /api/entities/:type/:id/links`

```json
{ "targetType": "requirement", "targetId": 1031, "relation": "projectRequirement", "note": "合并立项" }
```

允许的关系对（白名单）：

| From → To | relation | 写入 |
| --- | --- | --- |
| project → requirement | `projectRequirement` | `projectRequirements` |
| issue → requirement | `issueRequirement` | `issues.requirementId` |
| issue → task | `issueTask` | `issues.taskId` |
| issue → version | `issueVersion` | `issues.softwareVersionId` |
| requirement → version | `requirementVersion` | `requirements.softwareVersionId` |

- 未在白名单 → 400 `LINK_NOT_ALLOWED`。
- 需同时具备源/目标写权限；任一不可见 → 404。
- 重复 → 409 `LINK_EXISTS`；返回现有 `linkId`。
- 成功写审计 + `activityEvents`（`*.requirement_linked` / `issue.linked`）；返回 `201`。
- 不允许通过 links 建立“项目↔Issue”（用 Issue 的 `projectId` 字段）、“项目↔版本”（用版本表单）。

### 5.3 `DELETE /api/entities/:type/:id/links/:linkId`

- `linkId` 编码为 `<relation>:<targetType>:<targetId>` 或关系表主键；服务端按 relation 分派。
- 主需求解除规则同 §3.2；项目已完成后禁止 → 409 `PROJECT_CLOSED`。
- 幂等：不存在返回 204。
- 写审计 + `*.unlinked` 事件。

---

## 6. `EntityLink` 与 `TraceBreadcrumb`

### 6.1 `EntityLink`

| 属性 | 说明 |
| --- | --- |
| `type` / `id` / `code` / `title` | 必填 |
| `status` | 可选，渲染状态徽标 |
| `href` | 统一路由生成，不在调用方拼 |
| `variant` | `inline`（行内）/ `chip`（胶囊）/ `block`（关系卡） |
| `onRemove` | 有解除权限时显示 `×`，走 `DangerConfirm` |

规则：

- 行内只显示 `code + title`，超长省略；`chip` 显示 `type` 图标 + `code`；`block` 显示状态与关键元信息。
- 不可见实体不渲染；不使用禁用态暴露存在性。
- 颜色/字号走 token；类型图标统一 `iconMap`。

### 6.2 `TraceBreadcrumb`

- 输入：`root` + `links`（`depth=2` 的 `nodes/edges`）或手工路径。
- 形态：`需求 REQ-2026-024 › 项目 PM-2026-012 › 问题 IS-2026-088`，每段可点；末段为当前实体。
- 右侧“链路”胶囊：按类型计数（需求 2 / 问题 18 / 版本 1），点击展开关系栏。
- 只在详情页使用；列表不用面包屑，避免噪音。
- 移动端折叠为“链路（21）”按钮 + 抽屉。

### 6.3 页面接入

| 页面 | 关系栏内容 | 数据 |
| --- | --- | --- |
| 需求详情 | 关联项目（含进度）、合并需求、相关 Issue、目标版本、评审审批 | `links?types=project,issue,version,approval` |
| 项目详情 | 需求（主/合并）、Issue 计数与最近 5 条、版本、里程碑、成员、审批 | `links?types=requirement,issue,version,milestone,member,approval` |
| 任务抽屉 | 所属项目、里程碑、相关 Issue、验收实例 | `links?types=project,milestone,issue,approval` |
| Issue 详情 | 项目、需求、任务、修复版本 | `links?types=project,requirement,task,version` |
| 版本详情 | 软件、项目、需求、修复 Issue、发布审批、制品/通道（P5） | `links?types=software,project,requirement,issue,approval` |
| 里程碑抽屉 | 项目、关联任务、点检 | `links?types=project,task` + checkpoints |
| 动态 | 每条事件 `target` 渲染 `EntityLink`；“只看本链路”加 `links=project:12` | activity + links |

### 6.4 动态“只看本链路”

- `GET /api/projects/:id/activity?trace=1` 只返回 `payload` 中目标实体属于本链路（需求/项目/任务/Issue/版本/里程碑）的事件。
- 事件行 `target` 由服务端补全 `{type,id,code,title,href}`，前端不再按 payload 猜。
- 无法解析目标的历史事件：不显示链接，保留文本；不隐藏事件。

---

## 7. 回填与对账

### 7.1 回填步骤（迁移内执行，幂等）

| 步 | 内容 | 输出 |
| --- | --- | --- |
| 1 | `projects.requirementId` → `projectRequirements(isPrimary=1)` | 插入数、跳过数（已存在/需求不存在） |
| 2 | `projects.mergedRequirementIds` → `isPrimary=0` | 同上；重复 ID 去重 |
| 3 | 主需求冲突（同项目多条） | 保留 `requirementId` 那条，其余降级并报告 |
| 4 | 需求不存在/已删除 | 跳过并报告 `orphanProjectRequirement` |
| 5 | `issues.requirementId`：项目仅 1 条关联需求时写入 | 更新数、跳过数（0 或多需求） |
| 6 | 旧列与新表对账 | `inSync` 报告：项目 ID、旧值、新值、差异类型 |
| 7 | `activityEvents` 历史回填（见 §7.2） | 各类型事件数、去重数 |

- 回填不改需求状态、不改项目状态、不触发通知。
- 迁移失败整体回滚；报告写入 `exports/p2-backfill-<timestamp>.json` 并打印摘要。

### 7.2 历史事件回填

| 来源 | 事件 type | `dedupeKey` |
| --- | --- | --- |
| `projectStartupConfirmations` | `project.startup` | `startup:<round>:<owner>` |
| `projectChanges` | `project.change` | `change:<id>:<status>` |
| `taskAcceptances` | `task.acceptance` | `acceptance:<id>:<result>` |
| `checkins` | `task.progress` | `checkin:<id>` |
| `dailyReports` | `daily.submitted` | `daily:<id>` |
| `issues` / `issueEvents` | `issue.created/status` | `issue:<id>:<eventId>` |
| `softwareVersions` | `version.created/reviewed/published` | `version:<id>:<status>` |
| `projectRequirements` | `project.requirement_linked` | `preq:<projectId>:<requirementId>` |

- `activityEvents` 增 `dedupeKey TEXT NULL` + 部分唯一索引；重复运行 `INSERT OR IGNORE`。
- `payload.backfilled=true`；`createdAt` 用来源时间，不用迁移时间。
- `actor` 缺失时写 `系统`、`actorType=system`；不伪造人名。
- 回填事件在动态页显示“历史回填”弱标记；可按 `includeBackfilled=0` 过滤。

### 7.3 对账验收

| 检查 | 通过标准 |
| --- | --- |
| 关系表 vs 旧列 | 每个项目 `inSync=true`；差异 0 |
| 主需求唯一 | 每项目 `isPrimary=1` 数量 ≤1 |
| 需求反向 | 每条 `converted/completed` 需求至少 1 个项目（除手工关闭） |
| Issue 回填 | 更新数与报告一致；多需求项目 0 误填 |
| 事件去重 | 连跑 3 次回填，事件总数不变 |
| 删除级联 | 删除项目/需求/任务/版本后无悬挂关系（FK + 对账） |

---

## 8. 验收清单

- [ ] 需求详情 1 次点击进入关联项目；项目详情 1 次点击进入需求/Issue/版本。
- [ ] `links` 对 8 种实体类型均可用；未知类型 400；不可见根 404。
- [ ] `depth=2` 在 50 节点/100 边内正确，超限 `truncated=true` 且按优先级保留。
- [ ] 相邻实体不可见时不返回、不计数、不泄露标题。
- [ ] `POST/DELETE links` 白名单外 400；重复 409；主需求解除 409；完成后解除 409。
- [ ] Issue 创建带 `taskId` 自动补项目；跨项目关联 400；详情“关联”三项可点。
- [ ] 回填报告：关系 100% 对账；Issue 回填数与规则一致；事件 3 次运行不增。
- [ ] 动态“只看本链路”只保留链路事件；历史事件无目标时不崩。
- [ ] `EntityLink` 三种变体样式一致；`TraceBreadcrumb` 在窄屏折叠。
- [ ] 删除实体后详情不再返回悬挂链接。

---

## 9. 需要拍板的点

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| T1 | 是否建通用 `entityLinks` 边表 | A 不建，注册表解析；B 建通用边表 | **A**：关系有限、权限语义各异，边表会变成第二套真相 |
| T2 | 旧列保留多久 | A 双写一迭代后只读；B 立即停写 | **A**：可回滚、可对账 |
| T3 | 主需求是否强制 | A 项目必须有 1 条主需求；B 允许无主需求 | **B**：手工创建项目可以没有需求来源 |
| T4 | Issue 需求回填 | A 仅唯一需求项目；B 按主需求；C 不回填 | **A** |
| T5 | `depth=2` 上限 | A 50 节点/100 边；B 不限 | **A**：防止大项目图爆炸 |
| T6 | 历史事件是否回填 | A 回填核心 8 类；B 不回填 | **A**：否则老项目动态空白 |
| T7 | links 是否内嵌详情 | A 详情响应内嵌摘要 + 单独接口兜底；B 只单独接口 | **A**：首屏少一次请求 |

---

## 附录 A：错误码

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `LINK_TYPE_INVALID` | `:type` 不支持 |
| 400 | `LINK_NOT_ALLOWED` | 关系对不在白名单 |
| 400 | `ISSUE_LINK_PROJECT_MISMATCH` | Issue 关联实体与项目不一致 |
| 400 | `INVALID_ARGUMENT` | `depth/types/page` 非法 |
| 403 | `FORBIDDEN` | 无写权限 |
| 404 | `ENTITY_NOT_FOUND` | 根实体不存在/不可见 |
| 404 | `LINK_TARGET_NOT_FOUND` | 目标不存在/不可见 |
| 409 | `LINK_EXISTS` | 重复关系 |
| 409 | `PRIMARY_REQUIREMENT_REQUIRED` | 解除主需求未指定新主 |
| 409 | `PROJECT_CLOSED` | 已结项/中止后解除关系 |
| 409 | `REQUIREMENT_STATUS_INVALID` | 需求状态不允许关联 |

## 附录 B：事件与审计

| 动作 | activity type | 审计 action |
| --- | --- | --- |
| 关联需求 | `project.requirement_linked` | `link_project_requirement` |
| 解除需求 | `project.requirement_unlinked` | `unlink_project_requirement` |
| 设置主需求 | `project.requirement_primary_changed` | `set_primary_requirement` |
| Issue 关联 | `issue.linked` | `link_issue_entity` |
| Issue 解除 | `issue.unlinked` | `unlink_issue_entity` |
| 需求↔版本 | `requirement.version_linked/unlinked` | `link_requirement_version` |
| 历史回填 | `activity.backfilled` | `backfill_p2_links` |
