# PMS P1 系统管理 + 令牌管理契约

> 版本：v1（2026-12-16）。本轮只写契约，不改代码。
> 配套：[approval-engine.md](./approval-engine.md)（审批引擎表、状态机、21 个接口、迁移与用例）。
> 依赖：P0a 会话/CSRF/密码/`apiTokens`/`mcpToolCalls`；P0b 部门归属；P1 `projectMembers`、`activityEvents`。
> 范围：用户、角色、菜单、权限目录、审批流配置、通知模板/偏好/死信、MCP 令牌；前端五个页面；数据迁移与验收。

---

## 0. 一页结论

P1 把“系统设置”从**界面收敛**升级为**服务端可执行的管理域**：

- **用户**：部门、状态、重置密码、离职交接、停用/删除保护；所有变更即时撤销会话与令牌。
- **角色**：五档 `dataScope` + 权限矩阵；最后管理员按“有效权限”保护，不再按角色 key 硬编码。
- **菜单**：树、排序、可见性、权限码；P0 只读下发升级为 CRUD，保存后会话菜单即时刷新。
- **审批流**：三条旧流程迁入统一引擎，新增立项/验收/上位机发布定义；旧 URL 变门面，页面与交互不变。
- **通知**：模板、个人偏好、发件箱/死信最小闭环；P1 只保证站内 + IM webhook，邮件/信鸿仍“待接入”。
- **令牌**：每用户上限、scope 子集、过期/轮换/吊销、管理员审计；令牌不能做审批写动作。
- **前端**：用户、角色、菜单、审批流、令牌五页，统一页面模板、控件、三态与危险确认。

**接口总量**：57 个新增/变更接口（审批引擎 21 + 系统与令牌 36），另有 18 个旧业务/配置接口改为门面。详见 §6 与附录 A。

---

## 1. 现状与改造边界

| 现状 | 位置 | 问题 | P1 处理 |
| --- | --- | --- | --- |
| 用户只有新建/改角色/启停/删除 | [index.js](../server/index.js#L8210-L8334) | 无部门、无重置密码、无离职交接、无影响面 | 扩 9 个接口 + 部门字段 |
| 角色有 `scope/permissions/dataScope` | [db.js](../server/db.js#L462-L471)、[rbac.js](../server/rbac.js#L90-L96) | `dataScope` 仅 `all/owned/involved/self` | 升五档；旧值映射；新增 `system:menu/system:token/system:notify` |
| 最后管理员按 `role.key='admin'` | [index.js](../server/index.js#L257-L265) | 自定义管理员角色不受保护；改权限矩阵可绕过 | 按有效权限判定 |
| 菜单 P0 只读下发 | P0 契约 | 无 CRUD、无排序、无可见性维护 | 新增 5 个菜单接口 |
| 审批流只有三条 | [flow-config.js](../server/flow-config.js#L13-L35) | 无立项/验收/上位机；无超时 | 迁入统一引擎，见 approval-engine |
| 通知只有落库 + IM webhook | [notification-service.js](../server/notification-service.js) | 无模板/偏好/死信 | 新增 8 个接口 + 3 张表 |
| 令牌 P0 已签发/列表/吊销 | P0 契约 §5.7 | 无上限、无轮换、无管理员视图、无 scope 收紧 | 新增 6 个接口 + 配额/轮换 |
| 审计只有 actor/action/target/detail | [db.js](../server/db.js#L551-L558) | 无实体、无请求 ID、无前后值 | 扩列 + 中间件 enrich |
| `/api/members` 不存在；成员来自 `MEMBERS` 常量 | `domain.js` | 无法按 dataScope 裁剪，候选人可能越权 | 新增接口，统一裁剪 |

**不改**：登录、会话、CSRF、scrypt、`mcpToolCalls` 字段；P0a 已实现部分只做增量。P0 业务接口路径不变。

---

## 2. 核心决策

| # | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D1 | 审批配置与运行分开：`/api/system/approval-flows` 管定义，`/api/approvals` 管实例 | 配置权限与业务权限分离；前端两页职责清晰 | 旧 `/api/system/flows` 变别名 |
| D2 | 流程定义全量替换 + 版本号；实例快照 | 避免增量 patch 产生半套链路；在途不受影响 | `approvalFlows.version` |
| D3 | 一条业务单据一个 `running` 实例 | 防止重复审批、重复写业务 | 唯一部分索引 |
| D4 | 创建/动作强制 `Idempotency-Key` + 乐观锁 `version` | 双击、网络重试、并发审批可控 | 409 需前端刷新 |
| D5 | 候选人七种来源，统一 `resolveCandidates()` | 角色/成员/部门负责人/指定人可配；前端不再拼人 | 新增 `approvalNodeReviewers` |
| D6 | 默认禁止自审；P1 多评审人 `any` | 满足内控；`all` 留 P2 | `allowSelfApprove`、`approvalMode` |
| D7 | 旧三条流程迁移后旧表只读保留到 P2 | 可回滚、可比对、历史时间线不丢 | 旧表不删；`PMS_APPROVAL_ENGINE` 开关 |
| D8 | 最后管理员按“有效权限同时含 `system:user` + `system:role`”判定 | 自定义管理员角色也受保护 | 角色矩阵/用户状态/删除三处校验 |
| D9 | 用户主部门唯一，`teamMembers` 保留团队分工 | 避免多部门统计漂移；团队仍可跨部门项目 | `systemUsers.departmentId` |
| D10 | 离职交接先转移再停用；未转移需 `force=true` + 审计 | 防止项目/审批失去负责人 | 影响面接口 |
| D11 | 菜单软删除优先；硬删除需无子节点、无角色绑定 | 防止导航断链 | `menus.status` |
| D12 | 令牌上限 5 个/用户，scope 必须是本人权限子集，禁止审批写 | 降低泄漏面；Agent 只做草稿/查询 | 429/403 错误码 |
| D13 | 审计中间件只 enrich，不自动写每条请求；服务层显式 `auditWrite()` | 避免日志噪音；业务语义在服务层 | `req.auditContext` |
| D14 | `SessionData.permissions` 明确为“有效权限码数组” | 消除“权限目录/权限码”歧义 | `/api/session` 契约 |
| D15 | `actorType` 统一 `user/service/system`；`service:<name>` 只出现在 `actor` | 三套审计表口径一致 | `systemAuditLogs`/`approvalActions`/`mcpToolCalls` |

---

## 3. 数据模型与迁移

### 3.1 新增/变更总表

| 表 | 类型 | 说明 |
| --- | --- | --- |
| `approvalFlows` / `approvalFlowSteps` | 新增 | 流程定义，见 approval-engine §3.1/3.2 |
| `approvalInstances` / `approvalNodes` / `approvalNodeReviewers` / `approvalActions` | 新增 | 实例与流水，见 approval-engine §3.3–3.6 |
| `approvalDelegations` | 新增 | 代理，见 approval-engine §3.7 |
| `activityEvents` | 新增 | 平台事件，见 approval-engine §3.8 |
| `projectMembers` | 新增 | 项目成员/角色，P1 落地 |
| `notificationTemplates` | 新增 | 通知模板 |
| `notificationPreferences` | 新增 | 个人偏好 |
| `notificationOutbox` | 新增 | 外发队列/死信 |
| `departments` | 增列 | `managerId,parentId,code,status,sortOrder` |
| `systemUsers` | 增列 | `departmentId,offboardedAt,offboardedBy`（P0 已有 username/password 列） |
| `systemRoles` | 增列/归一 | `dataScope` 五档；`scope` 保留内置/自定义 |
| `menus` | 增列 | `type,status`；P0 已有 `permissionKeys/permissionMode/sortOrder/visible` |
| `systemAuditLogs` | 增列 | `actorId,actorType,entityType,entityId,requestId,ip,beforeJson,afterJson` |
| `schemaMeta` | 新增 | 版本标记 |

### 3.2 `projectMembers`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `projectId` | INTEGER | FK `projects(id)` CASCADE |
| `userId` | INTEGER | FK `systemUsers(id)` |
| `userName` | TEXT | 冗余姓名，兼容旧数据 |
| `role` | TEXT | `owner/manager/member/test_lead` |
| `addedBy` | TEXT | 操作人 |
| `createdAt` / `updatedAt` | TEXT | — |

索引：

- `ux_projectMembers_project_user (projectId, userId)`
- `ux_projectMembers_owner (projectId) WHERE role='owner'`
- `idx_projectMembers_user (userId, role)`

规则：

- `projects.owner` 变更时，服务层同步 owner 行；不允许两个 owner。
- 非 `all` 档位创建/调整成员时，被加入人必须与项目同部门，或由 `dataScope=all` 显式加入并写审计。
- `projectMembers` 只授予单项目可见/管理能力，不扩大部门看板。

### 3.3 `departments` 增列

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `managerId` | INTEGER NULL | NULL | 部门负责人 `systemUsers.id`；候选人 `departmentManager` 来源 |
| `parentId` | INTEGER NULL | NULL | 上级部门；`departmentAndSub` 用递归 CTE |
| `code` | TEXT | `''` | 部门编码，便于导入/展示 |
| `status` | TEXT | `active` | `active/disabled` |
| `sortOrder` | INTEGER | 0 | 展示顺序 |

索引：`idx_departments_parent (parentId)`、`idx_departments_manager (managerId)`。

约束：`parentId` 不得成环；递归查询深度上限 8；停用部门不可分配新用户/新项目，历史数据保留。

### 3.4 `systemUsers` 增列

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `departmentId` | INTEGER NULL | NULL | 主部门（P0b 已建则复用） |
| `offboardedAt` | TEXT NULL | NULL | 离职时间 |
| `offboardedBy` | TEXT | `''` | 操作人 |
| `offboardReason` | TEXT | `''` | 原因 |

索引：`idx_systemUsers_department (departmentId)`、`idx_systemUsers_status (status)`。

### 3.5 `menus` 增列

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `type` | TEXT | `page` | `group/page/action` |
| `status` | TEXT | `active` | `active/disabled` |

P0 字段沿用：`key UNIQUE,parentKey,label,path,icon,groupKey,sortOrder,permissionKeys,permissionMode,visible`。

### 3.6 `systemAuditLogs` 增列

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `actorId` | INTEGER NULL | NULL | `systemUsers.id` |
| `actorType` | TEXT | `user` | `user/service/system` |
| `entityType` | TEXT | `''` | `user/role/menu/flow/token/approval/notification` |
| `entityId` | TEXT | `''` | 实体 ID |
| `requestId` | TEXT | `''` | 请求追踪 |
| `ip` | TEXT | `''` | 来源 IP |
| `beforeJson` | TEXT(JSON) | `{}` | 变更前摘要（避免 `before` 关键字） |
| `afterJson` | TEXT(JSON) | `{}` | 变更后摘要 |

保留旧列 `actor/action/target/detail/createdAt`；新代码写全，旧查询不受影响。
索引：`idx_audit_entity (entityType, entityId, createdAt DESC)`、`idx_audit_actor (actorId, createdAt DESC)`、`idx_audit_action (action, createdAt DESC)`。

### 3.7 `notificationTemplates`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `key` | TEXT PK | 模板键 |
| `label` | TEXT | 名称 |
| `channel` | TEXT | `inbox/im/email` |
| `subject` | TEXT | 标题模板 |
| `body` | TEXT | 正文模板 |
| `variables` | TEXT(JSON) | 可用变量 |
| `enabled` | INTEGER | 1 |
| `updatedBy` / `updatedAt` | TEXT | — |

种子键：`approval.todo`、`approval.overdue`、`approval.escalated`、`approval.approved`、`approval.rejected`、`approval.withdrawn`、`system.user.created`、`system.user.reset`、`system.role.changed`、`system.flow.changed`、`token.created`、`token.revoked`、`notification.dead_letter`。

### 3.8 `notificationPreferences`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `userId` | INTEGER | PK 之一 |
| `kind` | TEXT | PK 之一；`approval/project/issue/daily/system` |
| `channels` | TEXT(JSON) | 默认 `["inbox"]` |
| `quietHoursStart` / `quietHoursEnd` | TEXT | `22:00/08:00`，可空 |
| `enabled` | INTEGER | 1 |
| `updatedAt` | TEXT | — |

PRIMARY KEY (`userId`,`kind`)；索引 `idx_notificationPrefs_user (userId)`。

### 3.9 `notificationOutbox`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `channel` | TEXT | `im/email` |
| `recipient` | TEXT | 收件人 |
| `templateKey` | TEXT | 模板键 |
| `payload` | TEXT(JSON) | 渲染变量 |
| `status` | TEXT | `pending/sending/sent/failed/dead` |
| `attempts` | INTEGER | 0 |
| `lastError` | TEXT | `''` |
| `nextRetryAt` | TEXT NULL | 下次重试 |
| `createdAt` / `sentAt` | TEXT | — |

索引：`idx_outbox_status (status, nextRetryAt)`、`idx_outbox_recipient (recipient, createdAt DESC)`。

重试：1m/5m/15m 三次；仍失败置 `dead` 并写 `notification.dead_letter` 审计。站内通知不进 outbox。

### 3.10 `schemaMeta`

| key | value |
| --- | --- |
| `p0a` | `2026.12.p0a` |
| `p0b` | `2026.12.p0b` |
| `p1.system` | `2026.12.p1.system` |
| `p1.approval` | `2026.12.p1.approval` |
| `p1.tokens` | `2026.12.p1.tokens` |

### 3.11 迁移顺序

1. 备份数据库（沿用启动备份）。
2. 建 P1 新表/列/索引（含审批、通知、`projectMembers`、`activityEvents`）。
3. 迁移流程定义：`systemFlowSteps` → `approvalFlows/approvalFlowSteps`，补三条新流程定义（见 approval-engine §10.1）。
4. 回填审批实例：四张旧节点表 + `taskAcceptances` → `approvalInstances/approvalNodes`（见 approval-engine §10.2）。
5. 回填 `projectMembers`：每个项目一条 owner；任务责任人可选写 `member`，默认不写，输出报告。
6. 回填 `departments.managerId`：按 `departments.lead` 匹配 `systemUsers.name`；匹配不到留空并报告。
7. 回填 `systemUsers.departmentId`：`activeTeamId → teams.departmentId`；否则最早 `teamMembers` 的部门；否则 NULL 报告。
8. 归一并 `systemRoles.dataScope`：`all→all`、`involved→project`、`owned→self`；`teamManager` 按 P0b 结果保留 `department`；其余非法值回 `project` 报告。
9. 补 `menus.type/status`；补 `systemAuditLogs` 新列。
10. 种子通知模板与默认偏好。
11. 写 `schemaMeta`。
12. 任一步失败：事务回滚，服务拒绝启动并打印步骤；不带着半套表运行。

### 3.12 回滚

- 旧表、旧列全部保留；P1 不删除、不重命名任何现有字段。
- 开关：
  - `PMS_APPROVAL_ENGINE=legacy|unified`（默认灰度期 `unified`，回滚改 `legacy`）。
  - `PMS_SYSTEM_V2=1|0`（0 时关闭菜单 CRUD/通知模板/令牌管理新接口，返回 404 或只读）。
- 回滚脚本 `scripts/rollback-p1.mjs`（P1 实现时提供）：
  1. 校验 `schemaMeta.p1.*`；
  2. 若新表已有业务数据，先导出 `exports/p1-<timestamp>.json`；
  3. 只删除“空的新表”；有数据的新表保留，切换到 legacy 读写；
  4. 恢复 `dataScope` 旧值映射与菜单只读；
  5. 输出回滚报告。
- 回滚验收：切换后服务可启动，P0/P1.1 接口无 500，旧审批 URL 可用；已在统一引擎产生的终态实例不自动反向写旧表，需人工补录。

### 3.13 与 `activityEvents` 集成

| 域 | 事件 |
| --- | --- |
| 审批 | `approval.*`，见 approval-engine §13 |
| 用户 | `system.user.created/updated/disabled/enabled/password_reset/offboarded/deleted` |
| 角色 | `system.role.created/updated/deleted/permissions_changed` |
| 菜单 | `system.menu.created/updated/deleted/reordered` |
| 流程 | `approval.flow.updated/reset` |
| 令牌 | `system.token.created/rotated/revoked` |
| 通知 | `notification.template_updated`、`notification.dead_letter` |

事件写 `scopeType='system'`、`scopeId=<实体类型:ID>`，不写 `projectId`；审批事件写业务实体 scope + `projectId`。

---

## 4. 系统管理域

### 4.1 用户

**字段**：`id,name,username,employeeId,email,roleId,departmentId,status,extraPermissions,lastActiveAt,createdAt,offboardedAt`。

**规则**：

- `username` 唯一、大小写不敏感；`name` 唯一（现有约束）。
- `departmentId` 必须是 `active` 部门；停用部门 400 `DEPARTMENT_DISABLED`。
- 新建用户：`passwordMode='generate'`（默认，返回一次性初始密码）或 `'manual'`（≥10 位，符合 P0 密码策略）。
- 重置密码：撤销该用户全部会话与令牌，`mustChangePassword=1`，返回一次性临时密码；写审计。
- 停用：撤销会话/令牌；若有在途项目/审批，返回影响面，需 `transferTo` 或 `force=true`（`system:user` + 审计）。
- 删除：仅允许无业务引用的账号；有引用 409 `USER_IN_USE`，建议停用。不能删除自己；最后管理员保护。
- 离职交接：一个事务内转移 `projects.owner`、`tasks.assignee/assignees`、`projectMembers`、`departments.managerId`、待审批节点、开放 Issue 负责人；完成后停用并撤销会话/令牌。
- 用户调部门不回溯历史项目/日报；只影响新数据与可见范围。

**影响面字段**：`ownedProjects,openTasks,pendingApprovals,managedDepartments,ownedIssues,projectMemberships,tokens,sessions`。

### 4.2 角色与权限矩阵

**五档 `dataScope`**：

| 值 | 含义 | 项目可见 | 部门筛选 |
| --- | --- | --- | --- |
| `all` | 全部 | 全部 | 任意 |
| `departmentAndSub` | 本部门及下级 | 本部门+下级 ∪ 我负责/参与 | 本部门/下级 |
| `department` | 本部门 | 本部门 ∪ 我负责/参与 | 仅本部门 |
| `project` | 项目关系 | 我负责 ∪ 我参与 | 不支持 |
| `self` | 仅本人负责 | 我负责 | 不支持 |

- 旧值映射：`involved→project`、`owned→self`；P1 统一返回新值。
- `canViewAll = dataScope==='all'`；`project:viewAll` 权限位不再单独扩大范围。
- 一个角色一个档位；不支持用户级覆盖（P1 保持）。
- 权限矩阵按 `PERMISSION_GROUPS` 分组；新增权限码：
  - `system:menu`（菜单管理）
  - `system:token`（管理员查看/吊销全部令牌）
  - `system:notify`（通知模板/发件箱）
- 内置角色 `scope='system'` 不可删除；可改权限但受最后管理员保护。
- 删除角色：有成员 409 `ROLE_IN_USE`；内置 409 `ROLE_BUILTIN`。
- 修改权限矩阵后：所有持有该角色的会话在下一次请求重新计算权限；前端 `/api/session` 的 `permissionsVersion` 变化时刷新菜单。

### 4.3 菜单

**字段**：`id,key,parentKey,label,path,icon,groupKey,type,permissionKeys,permissionMode,sortOrder,visible,status`。

**规则**：

- `key` 唯一、`^[a-z][a-z0-9-]{1,40}$`；`parentKey` 必须存在且不能成环。
- `type=group` 无 `path`；`type=page` 有 `path`；`type=action` 只承载权限码，不出现在导航。
- `permissionKeys` 为空 = 所有登录用户可见；`permissionMode=any|all`。
- 排序：`PUT /api/system/menus/order` 全量提交同级顺序；服务端重排 `sortOrder`，检测环。
- 可见性：`visible=0` 只隐藏导航，不改变 API 权限。
- 删除：优先 `status='disabled'`；硬删除需无子节点、无 `roleMenus` 绑定，否则 409 `MENU_IN_USE`。
- 保存后清除菜单缓存；下一次 `GET /api/menus` 与 `/api/session` 即时生效。

### 4.4 权限码目录

`GET /api/system/permissions` 返回：

```json
{
  "groups": [{"key": "system", "label": "系统设置", "permissions": [{"key": "system:menu", "label": "菜单管理", "hint": "…"}]}],
  "dataScopes": [{"key": "all", "label": "全部"}, {"key": "departmentAndSub", "label": "本部门及下级"}],
  "tokenScopes": [{"key": "approvals:read", "label": "审批只读"}]
}
```

权限码只增不删；废弃权限保留目录但标记 `deprecated:true`，前端不展示，服务端不再校验新数据。

### 4.5 最后管理员保护

判定：系统至少保留 **1 个 `status='active'` 用户**，其有效权限（角色权限 ∪ 附加权限）同时包含 `system:user` 与 `system:role`。

触发拦截：

- 停用/删除用户；
- 把用户改成不含上述权限的角色；
- 从角色移除 `system:user` 或 `system:role`；
- 删除仍授予上述权限的角色（有成员时已拦截）。

错误：409 `LAST_ADMIN_PROTECTED`，message 指明“至少保留一位启用状态的系统管理员”。

### 4.6 审批流配置

配置接口见 approval-engine §11.1；系统管理页只做定义维护，不处理实例审批。

- 权限：查看 `system:flow`/`system:role`/`system:user`；保存/重置 `system:flow`。
- 有在途实例的节点不可删除；可改标签、候选人、超时、清单，后续实例生效。
- 保存写 `approvalFlows.version+1`，写审计与 `activityEvents`。

### 4.7 通知模板 / 偏好 / 死信（最小版）

| 能力 | 规则 |
| --- | --- |
| 模板 | 键固定；`subject/body` 支持 `{{var}}`；保存时校验变量在 `variables` 内；未知变量 400 `TEMPLATE_VARIABLE_INVALID` |
| 偏好 | 用户按 `kind` 选通道；`inbox` 默认开；`im` 依赖 webhook；`email` 未接通只保存不投递 |
| 静默时段 | 只影响外发（im/email），站内照常落库 |
| 发件箱 | `pending→sending→sent/failed/dead`；管理员可重试/丢弃 |
| 死信 | `dead` 状态；保留 30 天；重试成功回 `sent`；丢弃写审计 |
| 通道状态 | `GET /api/notifications/channels` 沿用；返回 `ready` 与最近一次 IM 投递 |

P1 不实现邮件服务器、不实现信鸿 SDK；模板与偏好先落库，通道接通后无需改表。

### 4.8 令牌管理

| 项 | 规则 |
| --- | --- |
| 数量上限 | 每用户最多 5 个有效令牌（`apiTokenMaxPerUser`，默认 5）；超出 429 `TOKEN_LIMIT_EXCEEDED` |
| 名称 | 同一用户内唯一，1–64 字符 |
| scope | 必须是本人当前权限的子集；禁止 `system:*`、审批决策、发布/回滚、删除、批量归档 |
| 有效期 | 7–365 天，默认 90；过期即 401 `TOKEN_EXPIRED` |
| 轮换 | `POST /api/auth/tokens/:id/rotate`：旧令牌立即失效，返回新明文一次；保留 `rotatedFrom` 审计 |
| 吊销 | 本人或 `system:token`；写 `revokedAt/revokedBy/revokeReason`；已吊销再用 401 `TOKEN_REVOKED` |
| 管理员视图 | `GET /api/system/tokens` 可按用户/状态/过期筛选；不返回明文与 hash |
| 使用审计 | 每次调用写 `mcpToolCalls`；`lastUsedAt` 最多每 5 分钟更新一次 |
| 禁止面 | 令牌不能调改密、令牌管理、登出、审批写动作；403 `TOKEN_NOT_ALLOWED` |
| 服务令牌 | 只来自 `PMS_SERVICE_TOKEN`，不能通过 API 创建；审计 `actorType='service'` |

新增 token scope：`approvals:read`（只读审批实例/待办）；不新增 `approvals:write`。

### 4.9 `/api/members` 按 dataScope 裁剪

`GET /api/members` 是所有选人器（任务责任人、评审人、通知人、项目成员）的统一来源。

| dataScope | 返回 |
| --- | --- |
| `all` | 全部 active 用户 |
| `departmentAndSub` | 本部门及下级部门用户 + 自己 |
| `department` | 本部门用户 + 自己 |
| `project` | 与我在同一项目（我是 owner/manager/member/test_lead 或任务责任人）的用户 + 自己 |
| `self` | 仅自己 |

规则：

- 默认 `includeInactive=false`；`true` 需 `system:user`。
- 返回 `id,name,username,departmentId,departmentName,roleKey,roleLabel,status`；不返回邮箱/工号，避免通讯录泄漏。
- `keyword` 模糊匹配姓名/用户名；`departmentId` 可选，越权 403 `DEPARTMENT_FORBIDDEN`。
- 上限 500 条；超出分页 `page/pageSize`。
- 候选人解析（审批）不使用该接口，服务端直接走 `resolveCandidates()`，避免前端伪造。

---

## 5. 会话与命名收口

### 5.1 `GET /api/session` 增量

```json
{
  "user": {"id": 12, "name": "林一", "username": "admin", "roleKey": "admin", "roleLabel": "系统管理员", "dataScope": "all", "departmentId": 2, "departmentName": "综合管理室", "mustChangePassword": false},
  "permissions": ["system:user", "system:role", "system:menu"],
  "permissionGroups": [{"key": "system", "label": "系统设置", "permissions": []}],
  "menus": [{"key": "projects", "label": "项目", "path": "/projects", "children": []}],
  "permissionsVersion": "2026-12-16T10:00:00.000Z",
  "csrfToken": "…"
}
```

- `permissions` = **有效权限码数组**（角色 ∪ 附加），不再与 `permissionGroups`（目录）混用。
- 删除 `accounts`（P0 已要求）；成员选择改走 `/api/members`。
- `permissionsVersion` = 该用户角色/附加权限/菜单绑定最近更新时间；前端据此刷新菜单与权限态。
- `menus` 与 `GET /api/menus` 同源；菜单 CRUD 后立即变化。

### 5.2 `actorType` 统一

| 值 | 使用 |
| --- | --- |
| `user` | 浏览器会话、用户令牌 |
| `service` | `PMS_SERVICE_TOKEN` 自动化 |
| `system` | 定时任务、超时提醒、系统取消 |

`actor` 字段：用户为姓名；服务为 `service:<name>`；系统为 `system`。不再出现 `mcp`/`agent`/`cron` 等自由值。

### 5.3 审计中间件位置

```
loadAuthContext
  → requireSession
  → requireCsrf
  → auditContext（生成 requestId、记录 ip/actorId/actorType，挂 req.auditContext）
  → requirePermission / requireDataScope
  → route/service
       → auditWrite(action, entityType, entityId, before, after, detail)
```

- 中间件**不自动落库**，避免 GET 与高频写产生噪音。
- `auditWrite()` 统一写 `systemAuditLogs`；业务服务在事务内调用。
- `mcpToolCalls` 仍由 MCP 调用包装层写，二者不互相替代。
- 审计失败：写操作回滚；只读不影响。

---

## 6. API 契约

### 6.0 通用约定

- 身份：会话 Cookie；`/api/system/**` 不接受 `x-pms-user`。
- 写请求：`x-pms-csrf`；`Content-Type: application/json`。
- 分页：`page`（默认 1）、`pageSize`（默认 20，最大 100）。
- 列表：`{ items, total, page, pageSize }`。
- 错误：`{ code, message, details }`；403/404 不泄露资源存在性。
- 所有写接口写 `systemAuditLogs` + `activityEvents`；不再逐接口说明。
- 路由注册顺序：静态路径先于参数路径，例如 `/api/approvals/inbox`、`/api/approvals/by-business/...` 必须在 `/api/approvals/:id` 之前；`/api/system/menus/order` 必须在 `/api/system/menus/:id` 之前，避免被参数路由吞掉。
- 接口总表见附录 A；错误码见附录 B。

### 6.1 用户（9）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| S1 | `GET /api/system/users` | `system:user` | 列表；`keyword/roleId/departmentId/status/page` |
| S2 | `POST /api/system/users` | `system:user` | 新建；返回一次性初始密码 |
| S3 | `GET /api/system/users/:id` | `system:user` | 详情 + 影响面摘要 + 最近审计 |
| S4 | `PATCH /api/system/users/:id` | `system:user` | 改姓名/工号/邮箱/角色/部门/附加权限/状态 |
| S5 | `POST /api/system/users/:id/reset-password` | `system:user` | 重置；撤销会话/令牌 |
| S6 | `POST /api/system/users/:id/status` | `system:user` | 启用/停用；停用需影响面确认 |
| S7 | `GET /api/system/users/:id/impact` | `system:user` | 离职/停用影响面 |
| S8 | `POST /api/system/users/:id/offboard` | `system:user` | 离职交接 + 停用 |
| S9 | `DELETE /api/system/users/:id` | `system:user` | 仅无引用账号；最后管理员保护 |

S2 请求：

```json
{
  "name": "陈晨",
  "username": "chenchen",
  "employeeId": "E1024",
  "email": "chenchen@example.com",
  "roleId": 3,
  "departmentId": 2,
  "extraPermissions": ["requirement:review"],
  "passwordMode": "generate"
}
```

S2 响应 `201`：`{ user, initialPassword, ...rbacPayload }`；`initialPassword` 只返回一次。
S4 规则：不能改自己的角色/状态；`departmentId` 必须 active；角色/部门变更写审计；`extraPermissions` 不得包含 `project:viewAll`。
S5 请求：`{ "mode": "generate" }` 或 `{ "mode": "manual", "password": "…" }`；响应 `{ userId, mustChangePassword:true, initialPassword? }`。
S6 请求：`{ "status": "disabled", "reason": "离职", "transferTo": "周扬", "force": false }`；有未转移事项且 `force=false` → 409 `USER_HAS_OPEN_WORK`，`details.impact` 返回影响面。
S7 响应：

```json
{
  "impact": {
    "ownedProjects": [{"id":1,"code":"P-001","name":"…","status":"in_progress"}],
    "openTasks": 12,
    "pendingApprovals": 3,
    "managedDepartments": [{"id":2,"name":"工控软件室"}],
    "ownedIssues": 2,
    "projectMemberships": 4,
    "tokens": 2,
    "sessions": 1
  },
  "blocking": true
}
```

S8 请求：`{ "transferTo": "周扬", "reason": "离职", "scope": ["projects","tasks","approvals","departments","issues","members"] }`；`transferTo` 必须 active 且具备对应权限；响应 `{ transferred, disabled:true, sessionsRevoked, tokensRevoked }`。
S9 有引用 → 409 `USER_IN_USE`；最后管理员 → 409 `LAST_ADMIN_PROTECTED`。

### 6.2 角色与权限（6）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| S10 | `GET /api/system/roles` | `system:role` | 列表 + `memberCount` + `dataScope` |
| S11 | `POST /api/system/roles` | `system:role` | 新建自定义角色 |
| S12 | `PATCH /api/system/roles/:id` | `system:role` | 改名称/说明/数据范围 |
| S13 | `DELETE /api/system/roles/:id` | `system:role` | 内置/有成员拦截 |
| S14 | `PUT /api/system/roles/:id/permissions` | `system:role` | 全量权限矩阵 + 数据范围 |
| S15 | `GET /api/system/permissions` | `system:role` 或 `system:user` | 权限码目录 + 数据范围 + token scope |

S11 请求：`{ "key": "pm", "label": "项目经理", "description": "…", "dataScope": "project", "permissions": ["project:create", "project:task"] }`。
S14 请求：`{ "permissions": ["project:create"], "dataScope": "department" }`。
规则：

- `dataScope` 必须是五档之一；非法 400 `DATA_SCOPE_INVALID`。
- 权限码必须在目录内；未知 400 `PERMISSION_UNKNOWN`。
- 不能移除内置角色最后的管理权限；触发 409 `LAST_ADMIN_PROTECTED`。
- 保存后更新 `systemRoles.updatedAt`，会话 `permissionsVersion` 变化。

### 6.3 菜单（5）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| S16 | `GET /api/system/menus` | `system:menu` | 全量树（含停用） |
| S17 | `POST /api/system/menus` | `system:menu` | 新建 |
| S18 | `PATCH /api/system/menus/:id` | `system:menu` | 改字段/停用 |
| S19 | `DELETE /api/system/menus/:id` | `system:menu` | 硬删除；有子/绑定拦截 |
| S20 | `PUT /api/system/menus/order` | `system:menu` | 同级排序/移动 |

S17 请求：

```json
{
  "key": "system-tokens",
  "parentKey": "system",
  "label": "令牌管理",
  "path": "/system/tokens",
  "icon": "KeyRound",
  "groupKey": "system",
  "type": "page",
  "permissionKeys": [],
  "permissionMode": "any",
  "sortOrder": 40,
  "visible": true
}
```

S20 请求：`{ "items": [{"id": 12, "parentKey": "system", "sortOrder": 1}, {"id": 13, "parentKey": "system", "sortOrder": 2}] }`。
校验：`parentKey` 存在且非自身/后代；`path` 在 page 内唯一；`group` 不允许 `path`；删除有子/绑定 → 409 `MENU_IN_USE`。
响应均返回完整树，便于前端一次刷新。

### 6.4 成员（1）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| S21 | `GET /api/members` | 登录 | 按 dataScope 裁剪的选人列表 |

查询：`keyword,departmentId,includeInactive,page,pageSize`。响应见 §4.9。
越权 `departmentId` → 403 `DEPARTMENT_FORBIDDEN`；`includeInactive=true` 无 `system:user` → 403。

### 6.5 通知（8）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| S22 | `GET /api/system/notification-templates` | `system:notify` | 模板列表 |
| S23 | `PUT /api/system/notification-templates/:key` | `system:notify` | 更新模板 |
| S24 | `GET /api/me/notification-preferences` | 登录 | 我的偏好 |
| S25 | `PUT /api/me/notification-preferences` | 登录 | 更新我的偏好 |
| S26 | `GET /api/system/notification-preferences/:userId` | `system:notify` | 查看指定用户偏好 |
| S27 | `GET /api/system/notification-outbox` | `system:notify` | 发件箱/死信 |
| S28 | `POST /api/system/notification-outbox/:id/retry` | `system:notify` | 重试 |
| S29 | `POST /api/system/notification-outbox/:id/discard` | `system:notify` | 丢弃 |

S23 请求：`{ "subject": "待审批：{{title}}", "body": "{{initiator}} 提交了 {{flowLabel}}，请处理：{{link}}", "enabled": true }`。
S25 请求：`{ "kind": "approval", "channels": ["inbox","im"], "quietHoursStart": "22:00", "quietHoursEnd": "08:00", "enabled": true }`。
S27 查询：`status,channel,recipient,from,to,page`；响应 `{ items, total }`，item 含 `attempts,lastError,nextRetryAt`。

### 6.6 令牌（6）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| S30 | `GET /api/auth/tokens` | 登录 | 我的令牌 |
| S31 | `POST /api/auth/tokens` | 登录 | 签发；明文只返回一次 |
| S32 | `DELETE /api/auth/tokens/:id` | 本人 | 吊销 |
| S33 | `POST /api/auth/tokens/:id/rotate` | 本人 | 轮换 |
| S34 | `GET /api/system/tokens` | `system:token` | 管理员列表 |
| S35 | `DELETE /api/system/tokens/:id` | `system:token` | 管理员吊销 |

S31 请求：

```json
{
  "name": "设计稿 Agent",
  "scopes": ["requirements:read", "requirements:write", "workspace:create"],
  "expiresInDays": 90
}
```

S31 响应 `201`：

```json
{
  "token": {"id": 9, "name": "设计稿 Agent", "tokenPrefix": "pms_pat_ab12", "scopes": ["requirements:read"], "expiresAt": "2027-03-16T00:00:00.000Z"},
  "plaintext": "pms_pat_ab12_…",
  "warning": "该令牌只显示一次，请立即保存"
}
```

规则：

- `scopes` 非空、去重、必须是本人权限子集；含禁止 scope → 403 `SCOPE_FORBIDDEN`。
- 有效令牌数 ≥5 → 429 `TOKEN_LIMIT_EXCEEDED`。
- 名称重复 → 409 `TOKEN_NAME_DUPLICATE`。
- `expiresInDays` 7–365，默认 90。
- 吊销/轮换撤销该令牌，不影响其他令牌；轮换返回新明文。
- Bearer 调这些接口 → 403 `TOKEN_NOT_ALLOWED`。
- `system:token` 列表不返回明文/hash；可按 `userId,status,expiringInDays` 过滤。

### 6.7 审计（1）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| S36 | `GET /api/system/audit-logs` | `system:audit` | 审计查询 |

查询：`actorId,action,entityType,entityId,from,to,page,pageSize`。响应 item：`id,actor,actorId,actorType,action,entityType,entityId,detail,before,after,ip,requestId,createdAt`（`before/after` 由 `beforeJson/afterJson` 反序列化）。
只读；导出 CSV 复用前端导出，不在 P1 新增导出接口。

### 6.8 兼容与门面

| 旧接口 | P1 行为 |
| --- | --- |
| `GET /api/system/flows` | 转调 `GET /api/system/approval-flows`，响应补 `flowKey` |
| `PATCH /api/system/flows/:flowKey` | 转调 `PUT /api/system/approval-flows/:flowKey` |
| `POST /api/system/flows/:flowKey/reset` | 转调定义 reset |
| `GET /api/system/rbac` | 保留，返回 `roles/users/permissions/dataScopes`；内部走新查询 |
| `POST/PATCH/DELETE /api/system/roles|users` | 保留，字段兼容；新字段可选 |
| 需求/变更/版本/验收旧 URL | 转调审批引擎，响应保留旧字段 + `approvalId` |
| `/api/requirements/review-config`、`/api/projects/change-config`、`/api/software/review-config` | 保留；候选人统一走 `resolveCandidates()` |
| `GET /api/menus` | 保留；P1 返回与 `/api/session.menus` 同源 |
| `/api/notifications/channels` | 保留；增加 `outbox` 摘要 |

旧 URL 在 P1 不删除；P2 再评估下线。

---

## 7. 前端五页

### 7.1 路由与权限

| 路由 | 页面 | 守卫 | 菜单 |
| --- | --- | --- | --- |
| `/system/users` | 用户管理 | `system:user` | 系统管理 → 用户 |
| `/system/roles` | 角色与权限 | `system:role` | 系统管理 → 角色 |
| `/system/menus` | 菜单管理 | `system:menu` | 系统管理 → 菜单 |
| `/system/flows` | 审批流配置 | `system:flow` | 系统管理 → 审批流 |
| `/system/tokens` | 令牌管理 | 登录即可；管理 Tab 需 `system:token` | 系统管理 → 令牌（所有登录用户可见） |

- `RequirePermission` 仍是唯一页面级守卫来源；无权限显示 `EmptyState`（ShieldOff + 角色说明 + 返回）。
- 令牌页两个 Tab：`我的令牌`（所有登录用户）、`全部令牌`（`system:token` 才渲染）。
- 菜单管理变更后，调用 `session.refresh()` 重新拉 `/api/session`，侧栏即时更新。

### 7.2 页面结构

#### 用户管理 `/system/users`

- `PageHeader`：标题 + 说明 + 主按钮“新建用户”。
- 指标行 4 卡：总账号、启用、停用、本月新增。
- `FilterBar`：关键词、角色、部门、状态；清空筛选。
- `ListPanel` + `<Table>`：成员（头像/姓名/用户名/工号）、部门、角色、数据范围、状态、最近活跃、操作。
- 行操作最多 2 个图标：编辑、更多（重置密码/启停/离职交接/删除）。
- 新建/编辑 `Modal` 宽度 640；字段两列；部门/角色 `Select` 高 32；密码模式单选；inline 校验。
- 离职交接 `Modal` 720：影响面分组（项目/任务/审批/部门/Issue），选择接收人，确认后停用。
- 危险：停用、删除、重置密码 → `DangerConfirm`，正文写后果与影响条数。

#### 角色与权限 `/system/roles`

- 左侧角色列表（内置/自定义 Badge、成员数）；右侧详情。
- 顶部：角色名/说明/数据范围 `Select`（五档，带说明 popover）。
- 权限矩阵：按 `PERMISSION_GROUPS` 分组，`Badge` 标权限码；勾选即时 dirty。
- 底部：保存、重置为默认、删除角色（危险）。
- 角色删除/重置权限 → `DangerConfirm`；有成员时禁用删除并提示。
- 宽度：角色编辑 720；权限说明 popover 不新造弹窗。

#### 菜单管理 `/system/menus`

- 树表：展开/收起、缩进、类型 Badge（分组/页面/动作）、路径、权限码、可见开关、排序。
- 工具条：新增根菜单、新增子菜单、展开全部、保存排序。
- 行内：可见性 `Switch`、上移/下移、编辑、删除。
- 新增/编辑 `Modal` 640：父级、类型、名称、key、路径、图标、权限码多选、permissionMode、排序、可见。
- 删除：有子/有角色绑定 → 提示改为停用；硬删除走 `DangerConfirm`。
- 操作后刷新树与 `session.refresh()`。

#### 审批流配置 `/system/flows`

- 顶部 Tabs：6 个 flowKey；`enabled=0` 显示“未启用”Badge。
- 流程摘要：链路胶囊 + 修改标记 + 运行中数量。
- 节点卡：序号、名称、类型（审批/通知）、候选人来源、默认候选人、所需权限、清单、证据、超时/提醒、跳过开关。
- 操作：新增审批节点/通知节点、上移/下移、删除、恢复默认、保存。
- 保存前校验：至少一个审批节点、节点数 ≤8、通知节点不配审批字段；错误定位到节点卡 inline。
- 运行中节点删除 → 409 提示“还有 N 个进行中流程”；页面保留原节点。
- 危险：恢复默认、删除节点 → `DangerConfirm`。

#### 令牌管理 `/system/tokens`

- `我的令牌` Tab：列表（名称、前缀、scope、过期、最近使用、状态）；主按钮“签发令牌”。
- 签发 `Modal` 520：名称、scope 多选（分组，禁用系统/审批写）、有效期；提交后展示明文 + 复制按钮 + 一次性警告。
- 行操作：轮换、吊销；均 `DangerConfirm`。
- `全部令牌` Tab（`system:token`）：筛选用户/状态/即将过期；不显示明文；吊销需原因。
- 空态：无令牌 → `EmptyState` + 签发；无匹配 → 清空筛选。
- 过期/吊销状态用 `Badge`：`success/warning/danger/neutral`。

### 7.3 三态、无权限、危险操作

| 状态 | 呈现 | 位置 |
| --- | --- | --- |
| 加载 | `LoadingBlock`（min-h 220） | 内容面板内 |
| 局部加载 | 15px spinner | 行内/按钮内 |
| 空 | `EmptyState` + 创建主按钮 | 面板内 |
| 无匹配 | `EmptyState` + 清空筛选 | 面板内 |
| 错误 | `ErrorBlock` + 重新加载 | 面板内 |
| 401 | 跳登录 | 全局 |
| 无权限 | 页面级 `EmptyState`（ShieldOff） | 页面 |
| 动作无权限 | 不渲染按钮 | 行内 |

危险操作必须 `ConfirmDialog`：删除用户、停用、重置密码、离职交接、删除角色、重置权限、删除菜单、恢复默认流程、删除节点、吊销/轮换令牌。禁止 `window.confirm`。

### 7.4 风格规范一致性清单（P1）

按 `frontend-style-guide.md` §6 P1 清单逐项打勾：

- [ ] Users / Roles / Menus / Flows / Tokens 统一 `ListPanel` + `<Table>`/`ListRow`，行内 Select 高 32。
- [ ] 角色/权限用 `Badge` 语义，不新造胶囊。
- [ ] 删除角色、重置权限、吊销令牌走 `DangerConfirm`。
- [ ] 弹窗宽度只用 520/640/720，消除 620。
- [ ] 校验 inline（`field-error`），提交中禁用。
- [ ] 权限/菜单变更后侧栏与页面权限态即时刷新。
- [ ] 新增代码 0 处 hex/rgb 字面量；字号只取 token 档位。
- [ ] 空/错/无权限三态位置一致，Pager 使用 `flush`。

---

## 8. 验收

### 8.1 接口与权限验收

| 检查 | 口径 |
| --- | --- |
| 身份 | 无会话/无令牌访问 `/api/system/**` 一律 401；不再回落默认用户 |
| 权限 | 每个接口至少一条 403 用例；动作级按钮不渲染 |
| 最后管理员 | 停用/删除/降权最后管理员均 409 `LAST_ADMIN_PROTECTED` |
| 自我操作 | 不能改自己角色/状态/删除自己 |
| 部门越权 | `department` 档位传其他 `departmentId` → 403 `DEPARTMENT_FORBIDDEN` |
| 令牌 | 上限、scope、过期、吊销、轮换、审批写拒绝逐项验证 |
| 菜单 | CRUD 后 `/api/session.menus` 即时变化；隐藏菜单不能 URL 越权 |
| 通知 | 模板变量校验；偏好只影响外发；死信可重试/丢弃 |
| 审批 | 见 approval-engine §14 的 34 条用例 |

### 8.2 审计事件

每个写操作必须能查到：

| 操作 | action | entityType |
| --- | --- | --- |
| 新建用户 | `create_user` | `user` |
| 修改用户 | `update_user` | `user` |
| 重置密码 | `reset_password` | `user` |
| 停用/启用 | `update_user_status` | `user` |
| 离职交接 | `offboard_user` | `user` |
| 删除用户 | `delete_user` | `user` |
| 新建/改/删角色 | `create_role/update_role/delete_role` | `role` |
| 权限矩阵 | `update_role_permissions` | `role` |
| 菜单 CRUD/排序 | `create_menu/update_menu/delete_menu/reorder_menus` | `menu` |
| 审批流保存/重置 | `update_flow/reset_flow` | `flow` |
| 令牌签发/轮换/吊销 | `create_token/rotate_token/revoke_token` | `token` |
| 通知模板/死信 | `update_notification_template/retry_outbox/discard_outbox` | `notification` |

`systemAuditLogs` 必含 `actorId,actorType,entityType,entityId,requestId,ip,beforeJson,afterJson`；`activityEvents` 同步写对应 `system.*` 事件。

### 8.3 测试用例清单

| ID | 场景 | 预期 |
| --- | --- | --- |
| SY-01 | 新建用户（生成密码） | 201，返回一次性密码，`mustChangePassword=1` |
| SY-02 | 新建用户重名/重用户名 | 409 `USER_EXISTS` |
| SY-03 | 改用户部门 | 200，列表部门更新，新数据可见范围变化 |
| SY-04 | 停用无在途工作用户 | 200，会话/令牌撤销 |
| SY-05 | 停用有在途项目用户且 `force=false` | 409 `USER_HAS_OPEN_WORK`，返回影响面 |
| SY-06 | 离职交接 | 项目/任务/审批/部门负责人全部转移，账号停用 |
| SY-07 | 删除有业务引用用户 | 409 `USER_IN_USE` |
| SY-08 | 停用最后管理员 | 409 `LAST_ADMIN_PROTECTED` |
| SY-09 | 改自己角色 | 409 `SELF_OPERATION_FORBIDDEN` |
| SY-10 | 重置密码 | 旧会话/令牌失效，新密码可登录 |
| SY-11 | 新建角色（五档 scope） | 201，`dataScope` 正确 |
| SY-12 | 非法 dataScope | 400 `DATA_SCOPE_INVALID` |
| SY-13 | 移除最后管理员权限 | 409 `LAST_ADMIN_PROTECTED` |
| SY-14 | 删除有成员角色 | 409 `ROLE_IN_USE` |
| SY-15 | 删除内置角色 | 409 `ROLE_BUILTIN` |
| SY-16 | 权限矩阵保存后会话刷新 | `permissionsVersion` 变化，菜单更新 |
| SY-17 | 菜单树新增子菜单 | 201，树结构正确，无环 |
| SY-18 | 菜单父级成环 | 400 `MENU_CYCLE` |
| SY-19 | 删除有子菜单 | 409 `MENU_IN_USE` |
| SY-20 | 菜单排序 | 200，顺序与提交一致 |
| SY-21 | 隐藏菜单直接访问 URL | 页面 403 空态；API 仍按权限 403 |
| SY-22 | `/api/members` all | 返回全部 active |
| SY-23 | `/api/members` department | 仅本部门 + 自己 |
| SY-24 | `/api/members` project | 仅共同项目成员 + 自己 |
| SY-25 | `/api/members` 越权 departmentId | 403 `DEPARTMENT_FORBIDDEN` |
| SY-26 | 通知模板未知变量 | 400 `TEMPLATE_VARIABLE_INVALID` |
| SY-27 | 偏好关闭 inbox | 站内通知仍落库（P1 不改站内），外发按偏好 |
| SY-28 | 死信重试成功 | 状态 `sent`，审计记录 |
| SY-29 | 死信丢弃 | 状态 `dead` 保留，审计记录 |
| SY-30 | 令牌签发 | 201，明文只返回一次 |
| SY-31 | 令牌超过 5 个 | 429 `TOKEN_LIMIT_EXCEEDED` |
| SY-32 | 令牌 scope 越权 | 403 `SCOPE_FORBIDDEN` |
| SY-33 | 令牌调审批 approve | 403 `TOKEN_NOT_ALLOWED` |
| SY-34 | 令牌过期/吊销 | 401 `TOKEN_EXPIRED`/`TOKEN_REVOKED` |
| SY-35 | 令牌轮换 | 旧令牌失效，新令牌可用 |
| SY-36 | 管理员吊销令牌 | 200，`revokedBy` 为管理员 |
| SY-37 | 审计查询 | 按实体/人/时间过滤正确 |
| SY-38 | 旧 `/api/system/flows` | 与新定义接口响应兼容 |
| SY-39 | 迁移后旧需求评审 | 节点/结论/时间一致，可继续审批 |
| SY-40 | 回滚开关 | 服务启动，旧 URL 可用，无 500 |

### 8.4 P1 完成标准

P1 视为完成，必须同时满足：

1. **迁移可重复**：P1 表/列/索引幂等创建；重复启动不重复回填；`schemaMeta` 五个键正确；备份与回滚脚本可执行。
2. **审批统一**：6 个 flowKey 定义可配；需求评审、需求变更、项目变更、版本评审、验收全部走统一引擎；旧 URL 响应兼容。
3. **在途迁移**：迁移前在途实例迁移后节点数/顺序/评审人/结论/时间一致，可继续审批；历史实例只出现在时间线。
4. **并发与幂等**：创建/动作幂等、乐观锁、单业务唯一 running 全部有测试；409 返回可刷新状态。
5. **系统管理闭环**：用户 CRUD/部门/状态/重置/离职交接；角色五档 + 权限矩阵；菜单 CRUD/排序/可见性；最后管理员保护；全部有 403/409 用例。
6. **令牌闭环**：签发/列表/轮换/吊销/过期/上限/scope/管理员视图；令牌不能做审批写；`mcpToolCalls` 审计完整。
7. **通知最小闭环**：模板/偏好/发件箱/死信可查可重试；通道未接通有明确“待接入”回执。
8. **前端五页**：路由/权限码/三态/危险确认/style guide 清单全部通过；无 `window.confirm`；菜单变更即时刷新。
9. **审计可追溯**：每个写操作在 `systemAuditLogs` + `activityEvents` 可查；`actorType` 只有 `user/service/system`。
10. **无回归**：P0 登录/会话/CSRF/令牌 Bearer、P1.1 列表/看板/批量/快速创建、现有项目详情/日报/Issue/软件流程冒烟通过。
11. **质量门禁**：至少一份可执行冒烟脚本（HTTP 级）覆盖 §8.3 的 40 条；构建 `npm run build` 通过；无新增 lint 错误（若引入 lint）。
12. **文档同步**：`overall-solution.md`、`requirements-baseline.md`、`solution-review.md` 的 P1 状态与本文一致；共享目录同名文件哈希一致。

---

## 9. 需要拍板的点

| # | 问题 | 建议默认 | 不决影响 |
| --- | --- | --- | --- |
| P1 | `system:notify` 是否新增，还是复用 `system:flow`/`system:audit` | 新增 `system:notify` | 决定权限目录与角色矩阵 |
| P2 | 令牌页放在 `/system/tokens` 还是个人设置 `/settings/tokens` | `/system/tokens` 双 Tab | 影响导航与路由守卫 |
| P3 | 角色五档是否允许用户级覆盖 | 不允许，P1 角色级 | 影响 `systemUsers` 字段与候选人 |
| P4 | 菜单删除是硬删还是只停用 | 默认停用；硬删需无子/无绑定 | 影响历史导航与审计 |
| P5 | 离职交接未转移是否允许 `force=true` 停用 | 允许，需 `system:user` + 原因 + 审计 | 影响账号治理与业务连续性 |
| P6 | 初始密码/重置密码是生成还是管理员手填 | 默认生成，手填可选 | 影响凭据分发与弱口令 |
| P7 | 部门负责人单值 `managerId` 还是多负责人表 | P1 单值 + `lead` 兜底 | 多负责人需新表与候选人解析 |
| P8 | 通知偏好关闭站内是否真的不落库 | P1 仍落库，只影响外发 | 关闭站内会影响待办可见性 |
| P9 | 旧审批表保留到 P2 还是 P1 结束即删 | 保留到 P2 | 影响回滚与磁盘 |
| P10 | `/api/members` 是否返回邮箱/工号 | 不返回 | 返回会增加通讯录泄漏面 |
| P11 | `departmentAndSub` 是否 P1 启用 | 启用，但仅项目域 | 需递归 CTE 与部门树维护 |
| P12 | 令牌上限是否对管理员例外 | 不例外，统一 5 个 | 例外会削弱审计一致性 |

---

## 10. 复评遗留对照

| 遗留项 | 本文落点 | 结论 |
| --- | --- | --- |
| `/api/members` 按 dataScope 裁剪 | §4.9、S21 | 五档规则；默认不含停用；不返回邮箱/工号 |
| 用户部门维护 | §4.1、S4 | `systemUsers.departmentId` 主部门；停用部门不可分配；不回溯历史 |
| 令牌数量上限 | §4.8、S31 | 每用户 5 个有效令牌；超限 429 |
| `actorType` 统一 user/service | §5.2 | 增加 `system`；`service:<name>` 只出现在 `actor` |
| 审计中间件位置 | §5.3 | 鉴权/CSRF 之后 enrich；服务层显式 `auditWrite()`；不自动写 GET |
| `SessionData.permissions` 命名 | §5.1 | `permissions` = 有效权限码数组；`permissionGroups` = 目录；删除 `accounts` |

---

## 附录 A：接口总表（57）

### A.1 审批引擎（21）

| # | 方法 | 路径 |
| --- | --- | --- |
| A1 | GET | `/api/system/approval-flows` |
| A2 | GET | `/api/system/approval-flows/:flowKey` |
| A3 | PUT | `/api/system/approval-flows/:flowKey` |
| A4 | POST | `/api/system/approval-flows/:flowKey/reset` |
| A5 | GET | `/api/system/approval-flows/:flowKey/candidates` |
| A6 | POST | `/api/approvals` |
| A7 | GET | `/api/approvals` |
| A8 | GET | `/api/approvals/inbox` |
| A9 | GET | `/api/approvals/:id` |
| A10 | POST | `/api/approvals/:id/approve` |
| A11 | POST | `/api/approvals/:id/reject` |
| A12 | POST | `/api/approvals/:id/skip` |
| A13 | POST | `/api/approvals/:id/withdraw` |
| A14 | POST | `/api/approvals/:id/remind` |
| A15 | POST | `/api/approvals/:id/transfer` |
| A16 | POST | `/api/approvals/:id/cancel` |
| A17 | GET | `/api/approvals/by-business/:bizType/:bizId` |
| A18 | GET | `/api/approvals/:id/events` |
| A19 | GET | `/api/approval-delegations` |
| A20 | POST | `/api/approval-delegations` |
| A21 | DELETE | `/api/approval-delegations/:id` |

### A.2 系统与令牌（36）

| # | 方法 | 路径 |
| --- | --- | --- |
| S1 | GET | `/api/system/users` |
| S2 | POST | `/api/system/users` |
| S3 | GET | `/api/system/users/:id` |
| S4 | PATCH | `/api/system/users/:id` |
| S5 | POST | `/api/system/users/:id/reset-password` |
| S6 | POST | `/api/system/users/:id/status` |
| S7 | GET | `/api/system/users/:id/impact` |
| S8 | POST | `/api/system/users/:id/offboard` |
| S9 | DELETE | `/api/system/users/:id` |
| S10 | GET | `/api/system/roles` |
| S11 | POST | `/api/system/roles` |
| S12 | PATCH | `/api/system/roles/:id` |
| S13 | DELETE | `/api/system/roles/:id` |
| S14 | PUT | `/api/system/roles/:id/permissions` |
| S15 | GET | `/api/system/permissions` |
| S16 | GET | `/api/system/menus` |
| S17 | POST | `/api/system/menus` |
| S18 | PATCH | `/api/system/menus/:id` |
| S19 | DELETE | `/api/system/menus/:id` |
| S20 | PUT | `/api/system/menus/order` |
| S21 | GET | `/api/members` |
| S22 | GET | `/api/system/notification-templates` |
| S23 | PUT | `/api/system/notification-templates/:key` |
| S24 | GET | `/api/me/notification-preferences` |
| S25 | PUT | `/api/me/notification-preferences` |
| S26 | GET | `/api/system/notification-preferences/:userId` |
| S27 | GET | `/api/system/notification-outbox` |
| S28 | POST | `/api/system/notification-outbox/:id/retry` |
| S29 | POST | `/api/system/notification-outbox/:id/discard` |
| S30 | GET | `/api/auth/tokens` |
| S31 | POST | `/api/auth/tokens` |
| S32 | DELETE | `/api/auth/tokens/:id` |
| S33 | POST | `/api/auth/tokens/:id/rotate` |
| S34 | GET | `/api/system/tokens` |
| S35 | DELETE | `/api/system/tokens/:id` |
| S36 | GET | `/api/system/audit-logs` |

### A.3 旧接口门面（18，不计入 57）

需求 4：`POST /api/requirements/:id/review-flow`、`POST /api/requirements/:id/review-nodes/:nodeId/decision`、`POST /api/requirements/:id/withdraw`、`POST /api/requirements/:id/remind`。

项目变更 4：`POST /api/projects/:id/changes`、`POST /api/projects/changes/:changeId/nodes/:nodeId/decision`、`POST /api/projects/changes/:changeId/withdraw`、`POST /api/projects/changes/:changeId/remind`。

版本/验收 4：`POST /api/software/:id/versions/:versionId/review-flow`、`POST /api/software/reviews/:reviewId/nodes/:nodeId/decision`、`POST /api/tasks/:id/apply-complete`、`POST /api/acceptances/:id/decision`。

配置/别名 6：`GET /api/requirements/review-config`、`GET /api/projects/change-config`、`GET /api/software/review-config`、`GET /api/system/flows`、`PATCH /api/system/flows/:flowKey`、`POST /api/system/flows/:flowKey/reset`。

---

## 附录 B：错误码总表

| code | HTTP | 场景 |
| --- | --- | --- |
| `AUTH_REQUIRED` | 401 | 无会话/令牌 |
| `FORBIDDEN` | 403 | 权限不足 |
| `NOT_FOUND` | 404 | 资源不存在 |
| `VALIDATION_ERROR` | 400 | 参数校验失败 |
| `CONFLICT` | 409 | 通用冲突 |
| `USER_EXISTS` | 409 | 姓名/用户名重复 |
| `USER_IN_USE` | 409 | 有业务引用，不能删除 |
| `USER_HAS_OPEN_WORK` | 409 | 停用前有未转移事项 |
| `USER_SELF_OPERATION` | 409 | 改自己角色/状态/删除自己 |
| `LAST_ADMIN_PROTECTED` | 409 | 最后管理员保护 |
| `ROLE_IN_USE` | 409 | 角色有成员 |
| `ROLE_BUILTIN` | 409 | 内置角色删除 |
| `PERMISSION_UNKNOWN` | 400 | 权限码不存在 |
| `DATA_SCOPE_INVALID` | 400 | 数据范围非法 |
| `DEPARTMENT_DISABLED` | 400 | 部门停用 |
| `DEPARTMENT_FORBIDDEN` | 403 | 跨部门/越权部门 |
| `MENU_CYCLE` | 400 | 菜单父子成环 |
| `MENU_IN_USE` | 409 | 有子菜单/角色绑定 |
| `MENU_PATH_DUPLICATE` | 409 | 页面路径重复 |
| `TEMPLATE_VARIABLE_INVALID` | 400 | 模板变量非法 |
| `OUTBOX_STATE_INVALID` | 409 | 死信状态不允许重试/丢弃 |
| `TOKEN_LIMIT_EXCEEDED` | 429 | 令牌数量超限 |
| `TOKEN_NAME_DUPLICATE` | 409 | 令牌名称重复 |
| `TOKEN_EXPIRED` | 401 | 令牌过期 |
| `TOKEN_REVOKED` | 401 | 令牌吊销 |
| `TOKEN_NOT_ALLOWED` | 403 | 令牌调用禁止接口 |
| `SCOPE_FORBIDDEN` | 403 | scope 越权/含禁止项 |
| `RATE_LIMITED` | 429 | 通用频控 |
| `APPROVAL_*` | 400/403/404/409 | 见 approval-engine §12 |

---

## 附录 C：审计与事件字典

| 域 | action/type | 关键 payload |
| --- | --- | --- |
| 用户 | `create_user/update_user/reset_password/update_user_status/offboard_user/delete_user` | `{targetUserId,before,after,reason,transferTo}` |
| 角色 | `create_role/update_role/delete_role/update_role_permissions` | `{roleId,added,removed,dataScopeBefore,dataScopeAfter}` |
| 菜单 | `create_menu/update_menu/delete_menu/reorder_menus` | `{menuKey,before,after,order}` |
| 流程 | `update_flow/reset_flow` | `{flowKey,version,before,after}` |
| 令牌 | `create_token/rotate_token/revoke_token` | `{tokenId,userId,scopes,expiresAt,revokedBy}` |
| 通知 | `update_notification_template/retry_outbox/discard_outbox` | `{templateKey,outboxId,status}` |
| 审批 | `approval.*` | 见 approval-engine §13 |

审计不存密码、令牌明文、完整附件正文；`before/after` 只存关键字段摘要。
