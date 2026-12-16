# PMS 审批引擎契约（P1）

> 版本：v1（2026-12-16）。本轮只写契约，不改代码。
> 配套文件：[pms-p1-system-contract.md](./pms-p1-system-contract.md)（系统管理、令牌、前端五页、总验收）。
> 依赖：P0 会话身份、`apiTokens`、`activityEvents`；P1 `projectMembers`、`departments.managerId/parentId`。
> 目标：一套「固定流程 + 可配顺序节点」引擎，覆盖需求评审、立项、项目变更、验收、版本发布、上位机发布；旧三条固定流程平滑迁移，旧 URL 继续可用。

---

## 0. 不变量

1. **启动确认不是审批**。启动确认继续走 `projectStartupConfirmations`，不进入审批引擎。
2. **审批只做结论，不改业务数据**。业务字段由业务适配器在实例终态后写入；引擎只维护实例、节点、动作、通知与事件。
3. **流程定义只影响新实例**。发起时把流程与节点配置快照到实例/节点；后续改配置不改变在途流程。
4. **一条业务单据同一 flowKey 最多一个 `running` 实例**。驳回/撤回/取消后方可重新发起。
5. **顺序节点、逐节点决策**。只有当前节点可操作；通知节点到达即自动完成。
6. **不允许自审**。默认发起人不能作为自己单据的审批人；流程级 `allowSelfApprove=1` 才放开。
7. **人做审批**。用户 Bearer 令牌不能调用任何审批写动作（approve/reject/skip/withdraw/cancel/transfer）。
8. **所有状态变化必须留痕**：`approvalActions` + `systemAuditLogs` + `activityEvents` 同一事务写入。
9. **旧表只读保留一个版本**。`requirementReviewNodes`、`requirementChangeNodes`、`projectChangeNodes`、`softwareReviewNodes`、`taskAcceptances` 迁移后不再写入，作为历史与回滚依据。

---

## 1. 现状与改造边界

| 现状 | 位置 | 问题 | P1 处理 |
| --- | --- | --- | --- |
| 三条流程定义存 `systemFlowSteps`，flowKey=`requirement/projectChange/softwareRelease` | [flow-config.js](../server/flow-config.js#L13-L35) | 只覆盖三条；验收、立项无定义；无超时字段 | 新建 `approvalFlows/approvalFlowSteps`，旧表迁入后保留只读 |
| 需求评审实例 `requirementReviewNodes` | [db.js](../server/db.js#L533-L549) | 仅需求；无实例头、无版本、无动作流水 | 迁入 `approvalInstances/approvalNodes` |
| 需求变更实例 `requirementChangeNodes` | [db.js](../server/db.js#L354-L369) | 与需求评审共用 `requirement` 链，但单独一套表 | 统一为 flowKey=`requirementReview`、bizType=`requirementChange` |
| 项目变更实例 `projectChangeNodes` | [db.js](../server/db.js#L309-L323) | 同上 | flowKey=`projectChange` |
| 版本评审 `softwareReviews/softwareReviewNodes` | [db.js](../server/db.js#L261-L293) | 评审头与节点分离，状态字段在版本上 | flowKey=`softwareRelease`，版本状态由适配器写回 |
| 验收 `taskAcceptances` | [db.js](../server/db.js#L659-L673) | 直接 `pending→approved/returned`，无节点、无催办、无超时 | flowKey=`taskAcceptance`，单节点或可配顺序节点 |
| 催办散落四套 | [index.js](../server/index.js#L2067-L2147)、[index.js](../server/index.js#L4042-L4090) | 频控键、模板、权限各写一套 | 统一 `POST /api/approvals/:id/remind`，旧路径转调 |
| 通知只有 `notifications` 落库 + IM webhook | [notification-service.js](../server/notification-service.js) | 无模板、无偏好、无死信 | P1 在系统契约补最小版 |
| 审计 `systemAuditLogs` 只有 actor/action/target/detail | [db.js](../server/db.js#L551-L558) | 无实体、无请求 ID、无前后值 | P1 扩列 |

**不重写**：业务页面的评审时间线、节点卡片、跳过/清单交互保留，只把数据源换成新表。

---

## 2. 流程清单与业务绑定

### 2.1 flowKey 总表

| flowKey | 名称 | bizType / bizId | 触发入口 | 通过后 | 驳回后 | 撤回后 |
| --- | --- | --- | --- | --- | --- | --- |
| `requirementReview` | 需求评审 | `requirement` / `requirements.id` | `POST /api/requirements/:id/review-flow` | `requirements.status='approved'` | `status='rejected'` | `status='withdrawn'` |
| `requirementReview` | 需求变更评审 | `requirementChange` / `requirementChanges.id` | `POST /api/requirements/:id/change` | 应用变更、需求回到原状态 | `requirementChanges.status='rejected'` | `status='withdrawn'` |
| `projectInitiation` | 立项审批 | `project` / `projects.id` | 需求转项目或 `POST /api/approvals` | `projects.initiationApprovedAt` 写入，进入启动确认 | 项目保持 `planning`，可重新发起 | 同驳回 |
| `projectChange` | 项目变更 | `projectChange` / `projectChanges.id` | `POST /api/projects/:id/changes` | 应用变更项 | `status='rejected'` | `status='withdrawn'` |
| `taskAcceptance` | 任务验收 | `taskAcceptance` / `taskAcceptances.id` | `POST /api/tasks/:id/apply-complete` | 任务 100%、项目自动结项检查 | `taskAcceptances.result='returned'` | `result='withdrawn'` |
| `softwareRelease` | 工控软件版本发布 | `softwareVersion` / `softwareVersions.id` | `POST /api/software/:id/versions/:versionId/review-flow` | 版本 `approved`，可发布 | 版本 `rejected` | 版本回 `pending` |
| `upgradePublish` | 上位机发布审批 | `upgradeRelease` / P5 表 | P5 发布入口 | 允许创建部署通道/灰度 | 发布单 `rejected` | 发布单 `withdrawn` |

> `upgradePublish` 在 P1 只登记定义与表结构，`enabled=0`；P5 打开。`projectInitiation` 是否启用由系统配置 `projectInitiationRequired` 决定，默认 `0`（P1 先建能力，不强制改变现有立项体验）。

### 2.2 业务适配器接口

引擎不直接写业务表，调用适配器：

```ts
interface ApprovalAdapter {
  bizType: string;
  load(bizId: number): object;                         // 校验存在与可见
  onStart(instance, biz): void;                        // 可选：写业务“审批中”
  onApproved(instance, biz, lastNode): void;
  onRejected(instance, biz, node, note): void;
  onWithdrawn(instance, biz, reason): void;
  onCancelled(instance, biz, reason): void;
  link(instance, biz): string;                         // 通知跳转地址
}
```

约束：

- 适配器方法在引擎事务内执行；任一抛错 → 整个动作回滚。
- 适配器只能改自己实体的状态/时间戳，不得写其他流程实例。
- 适配器写业务事件时统一调 `emitActivity()`，不直接 INSERT。

### 2.3 发起入口与旧 URL 关系

| 业务 | 业务入口（保留） | 内部行为 |
| --- | --- | --- |
| 需求评审 | `POST /api/requirements/:id/review-flow` | 校验 → 构造 `chain` → `approvalService.create()` |
| 需求变更 | `POST /api/requirements/:id/change` | 同上，bizType=`requirementChange` |
| 项目变更 | `POST /api/projects/:id/changes` | 同上 |
| 版本评审 | `POST /api/software/:id/versions/:versionId/review-flow` | 同上 |
| 验收 | `POST /api/tasks/:id/apply-complete` | 创建实例并落 `taskAcceptances` 影子行（兼容旧查询） |
| 立项 | `POST /api/approvals` 或转项目接口 | 由业务侧调用；P1 默认不自动发起 |

业务入口的请求/响应保持现有字段；新增 `approvalId`、`approvalStatus`、`currentNode`，旧字段不改。

---

## 3. 数据模型

### 3.1 `approvalFlows`

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `id` | INTEGER PK | — | — |
| `flowKey` | TEXT UNIQUE | — | 上表 6 个值 + 历史别名 |
| `label` | TEXT | — | 名称 |
| `description` | TEXT | `''` | 说明 |
| `bizType` | TEXT | — | 主业务类型；一个 flow 可服务多个 bizType |
| `version` | INTEGER | 1 | 每次保存 +1 |
| `enabled` | INTEGER | 1 | 0=停用，禁止新发起 |
| `maxSteps` | INTEGER | 8 | 节点上限 |
| `allowSelfApprove` | INTEGER | 0 | 是否允许发起人审批 |
| `allowSkip` | INTEGER | 1 | 是否允许跳过节点 |
| `createdBy` | TEXT | `''` | 创建人 |
| `createdAt` / `updatedAt` | TEXT | — | ISO 时间 |

### 3.2 `approvalFlowSteps`

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `id` | INTEGER PK | — | — |
| `flowId` | INTEGER | — | FK `approvalFlows(id)` ON DELETE CASCADE |
| `flowKey` | TEXT | — | 冗余，便于查询 |
| `stepKey` | TEXT | — | 流程内唯一，`^[a-zA-Z][a-zA-Z0-9_-]{1,40}$` |
| `label` | TEXT | — | 节点名 |
| `sequence` | INTEGER | — | 1..N，连续 |
| `nodeType` | TEXT | `approval` | `approval`/`notify` |
| `candidateSource` | TEXT | `specified` | 见 §4 |
| `candidateRoleKeys` | TEXT(JSON) | `[]` | `role` 来源使用 |
| `candidatePermissions` | TEXT(JSON) | `[]` | `permission` 来源使用 |
| `candidateProjectRoles` | TEXT(JSON) | `[]` | `projectMember` 来源使用，值 `owner/manager/member/test_lead` |
| `defaultReviewers` | TEXT(JSON) | `[]` | 默认候选人姓名 |
| `requiredPermission` | TEXT | `''` | 决策时还需持有的业务权限 |
| `approvalMode` | TEXT | `any` | P1 只实现 `any`；`all` 预留 |
| `skippable` | INTEGER | 0 | 是否允许跳过 |
| `checklist` | TEXT(JSON) | `[]` | 通过前逐项确认 |
| `evidence` | TEXT(JSON) | `{}` | `{attachmentRequired,trial}` |
| `timeoutHours` | INTEGER | 48 | 到期提醒；0=不提醒 |
| `remindIntervalHours` | INTEGER | 24 | 重复提醒间隔 |
| `maxRemind` | INTEGER | 3 | 自动提醒上限 |
| `active` | INTEGER | 1 | 0=停用；有在途实例时禁止删除 |
| `createdAt` / `updatedAt` | TEXT | — | — |

索引：`ux_approvalSteps_flow_step (flowKey, stepKey)`、`ux_approvalSteps_flow_seq (flowId, sequence)`、`idx_approvalSteps_flow (flowKey, active, sequence)`。

### 3.3 `approvalInstances`

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `id` | INTEGER PK | — | — |
| `flowKey` | TEXT | — | — |
| `flowVersion` | INTEGER | — | 发起时定义版本 |
| `bizType` | TEXT | — | 见 §2.1 |
| `bizId` | INTEGER | — | 业务主键 |
| `bizCode` | TEXT | `''` | 展示编号（需求号/项目号/变更号） |
| `projectId` | INTEGER NULL | NULL | 便于项目动态/权限 |
| `departmentId` | INTEGER NULL | NULL | 发起时快照，部门看板用 |
| `title` | TEXT | — | 实例标题 |
| `status` | TEXT | `running` | `draft/running/approved/rejected/withdrawn/cancelled` |
| `currentStepKey` | TEXT NULL | NULL | 当前审批节点 |
| `initiator` | TEXT | — | 发起人姓名 |
| `initiatorId` | INTEGER | — | `systemUsers.id` |
| `idempotencyKey` | TEXT | — | 创建幂等键 |
| `requestHash` | TEXT | — | 创建请求摘要 SHA-256 |
| `version` | INTEGER | 1 | 乐观锁；每次状态变化 +1 |
| `snapshot` | TEXT(JSON) | `{}` | 流程/节点配置快照 |
| `legacyTable` | TEXT NULL | NULL | 迁移来源表 |
| `legacyId` | INTEGER NULL | NULL | 迁移来源 ID |
| `createdAt` | TEXT | — | — |
| `startedAt` | TEXT NULL | — | 首个节点生效时间 |
| `finishedAt` | TEXT NULL | — | 终态时间 |
| `finishedBy` | TEXT NULL | — | 最后决策人/系统 |
| `finishNote` | TEXT | `''` | 结论说明 |
| `withdrawnAt` | TEXT NULL | — | — |
| `withdrawReason` | TEXT | `''` | — |
| `cancelledAt` | TEXT NULL | — | — |
| `cancelReason` | TEXT | `''` | — |

索引：

- `ux_approvalInstances_idem (flowKey, bizType, bizId, idempotencyKey)`
- `ux_approvalInstances_running (flowKey, bizType, bizId) WHERE status='running'`
- `idx_approvalInstances_biz (bizType, bizId)`
- `idx_approvalInstances_initiator (initiator, status, createdAt DESC)`
- `idx_approvalInstances_project (projectId, status)`
- `idx_approvalInstances_dept (departmentId, status, createdAt DESC)`

### 3.4 `approvalNodes`

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `id` | INTEGER PK | — | — |
| `instanceId` | INTEGER | — | FK CASCADE |
| `stepKey` | TEXT | — | — |
| `sequence` | INTEGER | — | — |
| `label` | TEXT | — | 快照 |
| `nodeType` | TEXT | `approval` | 快照 |
| `candidateSource` | TEXT | — | 快照 |
| `reviewers` | TEXT(JSON) | `[]` | 解析后的有效候选人 |
| `delegatedFrom` | TEXT(JSON) | `{}` | `{effectiveUser: originalUser}` |
| `status` | TEXT | `pending` | `pending/approved/rejected/skipped/notified/cancelled` |
| `decision` | TEXT | `''` | `approve/reject/skip/notify` |
| `decidedBy` | TEXT NULL | — | — |
| `decidedAt` | TEXT NULL | — | — |
| `note` | TEXT | `''` | 结论/跳过原因 |
| `checklist` | TEXT(JSON) | `[]` | 实际勾选结果 |
| `evidence` | TEXT(JSON) | `{}` | 附件/试流等证据 |
| `dueAt` | TEXT NULL | — | 到期时间 |
| `remindedAt` | TEXT NULL | — | 最近提醒 |
| `remindCount` | INTEGER | 0 | 已提醒次数 |
| `escalatedAt` | TEXT NULL | — | 升级时间 |
| `createdAt` / `updatedAt` | TEXT | — | — |

索引：`idx_approvalNodes_instance (instanceId, sequence)`、`idx_approvalNodes_status_due (status, dueAt)`、`idx_approvalNodes_decided (decidedBy, decidedAt DESC)`。

### 3.5 `approvalNodeReviewers`

为收件箱与权限查询建关系表，避免 JSON 扫描。

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `nodeId` | INTEGER | FK `approvalNodes(id)` CASCADE |
| `userName` | TEXT | 有效候选人 |
| `source` | TEXT | `resolved/delegated/default/transferred` |
| `delegatedFrom` | TEXT NULL | 代理来源 |
| PRIMARY KEY (`nodeId`,`userName`) |

索引：`idx_approvalNodeReviewers_user (userName, nodeId)`。

### 3.6 `approvalActions`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `instanceId` | INTEGER | FK CASCADE |
| `nodeId` | INTEGER NULL | — |
| `action` | TEXT | `create/approve/reject/skip/withdraw/cancel/remind/transfer/notify/expire/escalate` |
| `actor` | TEXT | 姓名或 `system` |
| `actorType` | TEXT | `user/service/system` |
| `note` | TEXT | 说明 |
| `payload` | TEXT(JSON) | 前后状态、候选变化等 |
| `requestId` | TEXT | 幂等/追踪 |
| `ip` | TEXT | 来源 IP |
| `createdAt` | TEXT | — |

索引：`idx_approvalActions_instance (instanceId, createdAt)`、`ux_approvalActions_request (instanceId, requestId) WHERE requestId <> ''`（`requestId` 非空时唯一）。

### 3.7 `approvalDelegations`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `delegator` | TEXT | 委托人 |
| `delegate` | TEXT | 代理人 |
| `flowKey` | TEXT NULL | 空=全部流程 |
| `startAt` / `endAt` | TEXT | 生效区间 |
| `reason` | TEXT | 必填 |
| `active` | INTEGER | 1 |
| `createdBy` / `createdAt` / `updatedAt` | TEXT | — |

索引：`idx_approvalDelegations_delegator (delegator, active, startAt, endAt)`、`idx_approvalDelegations_delegate (delegate, active)`。

约束：`delegator <> delegate`；同一 `delegator+flowKey` 同一时间只允许一个有效代理；代理人必须是 active 用户且具备节点所需权限。

### 3.8 `activityEvents`（P1 新建，平台级）

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `scopeType` | TEXT | `requirement/project/task/issue/version/software/system/approval` |
| `scopeId` | TEXT | 实体 ID |
| `projectId` | INTEGER NULL | 项目动态过滤 |
| `type` | TEXT | 事件类型，见 §13 |
| `actor` | TEXT | 操作人 |
| `actorType` | TEXT | `user/service/system` |
| `payload` | TEXT(JSON) | 事件载荷 |
| `createdAt` | TEXT | — |

索引：`idx_activity_scope (scopeType, scopeId, createdAt DESC)`、`idx_activity_project (projectId, createdAt DESC)`、`idx_activity_type (type, createdAt DESC)`。

---

## 4. 候选人解析

### 4.1 来源

| `candidateSource` | 解析规则 | 空结果处理 |
| --- | --- | --- |
| `role` | `systemRoles.key IN candidateRoleKeys` 且用户 `status='active'` | 400 `APPROVAL_NO_CANDIDATE` |
| `permission` | 角色权限 ∪ 用户附加权限 命中 `candidatePermissions` 任一 | 400 |
| `projectMember` | `projectMembers(projectId, role IN candidateProjectRoles)`；无成员时回退 `projects.owner` | 400 |
| `departmentManager` | `departments.managerId`；为空回退 `departments.lead` 对应账号 | 400 |
| `projectOwner` | `projects.owner` 对应账号 | 400 |
| `initiator` | 实例发起人 | 400 |
| `specified` | 发起请求 `nodes[].reviewers`；必须 active 且满足 `requiredPermission` | 400 |

### 4.2 统一后处理

1. 去重、去空、去停用账号；不在 `systemUsers` 的姓名剔除。
2. 默认排除发起人；`approvalFlows.allowSelfApprove=1` 时保留。业务适配器可传 `excluding` 追加排除（例如需求变更评审同时排除原需求提出人，保持与现状一致）。
3. 应用代理：命中 `approvalDelegations` 的有效记录时，把 `delegator` 替换为 `delegate`，并在 `delegatedFrom` 记录；原委托人不再出现在有效候选人。
4. 节点人数上限 20；超过截断并记录告警事件。
5. 审批节点结果不能为空；通知节点结果不能为空。
6. 解析结果写入 `approvalNodes.reviewers` 与 `approvalNodeReviewers` 快照；后续角色/部门变化不影响在途节点。
7. 候选人预览接口与创建接口必须调用同一个 `resolveCandidates()`，禁止前端自行拼人。

函数签名固定为：

```ts
resolveCandidates(flowKey, step, {
  bizType, bizId, projectId, initiator, excluding: string[]
}): { name, role, departmentName, source, delegatedFrom }[]
```

### 4.3 指定人校验

- `specified` 节点必须显式传 `reviewers`；缺失即 400，不回退默认人。
- 传入人必须在 `systemUsers` 且 `status='active'`。
- 若节点配置 `requiredPermission`，传入人必须拥有该权限。
- 通知节点不校验 `requiredPermission`，但必须是有效账号。

---

## 5. 状态机

### 5.1 实例

```
draft ──submit──> running
running ──last approval approved──> approved
running ──any approval rejected──> rejected
running ──initiator withdraw──> withdrawn
running ──business void/admin cancel──> cancelled
```

终态不可再变；重新发起 = 新实例（`attempt+1` 记录在 `snapshot.attempt`），旧实例保留。

### 5.2 节点

```
pending ──approve──> approved
pending ──reject───> rejected
pending ──skip─────> skipped
pending ──withdraw/cancel──> cancelled
pending(notify) ──reach──> notified
```

- `notify` 节点不产生审批结论，到达即 `notified`。
- 只有 `sequence` 最小的非终态审批节点可操作；其前面的通知节点自动完成。
- 多评审人节点 P1 为 `any`：任一人决策即节点终态；`all` 模式 P2 再开。
- 驳回终止整条实例，后续节点保持 `pending` 但不再可达；实例终态时统一把剩余 `pending` 节点置 `cancelled`（保留 `note='流程终止'`）。

### 5.3 允许动作矩阵

| 角色 | approve | reject | skip | withdraw | cancel | remind | transfer |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 当前节点评审人 | ✅ | ✅ | ✅（可跳过时） | ❌ | ❌ | ✅ | ✅（转给自己之外） |
| 发起人 | ❌ | ❌ | ❌ | ✅（running） | ❌ | ✅ | ❌ |
| 部门负责人 | ❌ | ❌ | ❌ | ❌ | ❌ | ✅（本部门） | ❌ |
| `system:flow` | ❌ | ❌ | ❌ | ✅（管理员代撤） | ✅ | ✅ | ❌ |
| 业务适配器/系统 | ❌ | ❌ | ❌ | ❌ | ✅（业务作废） | ❌ | ❌ |
| Bearer 令牌 | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |

---

## 6. 推进算法

`advance(instanceId, nodeId, decision, payload)`：

```
BEGIN IMMEDIATE
  instance = SELECT ... WHERE id=? AND status='running'
  node = SELECT ... WHERE id=? AND instanceId=? AND status='pending'
  assert node is current approval node
  assert actor in node.reviewers
  assert requiredPermission
  assert checklist/evidence
  UPDATE approvalNodes SET status=?,decision=?,... WHERE id=? AND status='pending'
  if changes=0 -> 409 APPROVAL_ALREADY_DECIDED
  INSERT approvalActions
  if decision=reject:
     UPDATE instance status='rejected', version=version+1, finishedAt
     cancel remaining pending nodes
     adapter.onRejected()
     emitActivity(approval.rejected)
  else:
     settleNotifyNodes(instance)          // 连续通知节点
     next = first pending approval node
     if next:
        instance.currentStepKey=next.stepKey, version=version+1
        set next.dueAt = now + step.timeoutHours
        notify(next.reviewers)
        emitActivity(approval.node.approved)
     else:
        instance.status='approved', version=version+1, finishedAt
        adapter.onApproved()
        emitActivity(approval.approved)
  INSERT systemAuditLogs
COMMIT
```

`settleNotifyNodes`：按 sequence 依次把 `notify` 节点置 `notified`，写 `notify` 动作与事件，遇到 `approval` 节点停止。

---

## 7. 幂等与并发

### 7.1 创建幂等

- 请求头 `Idempotency-Key` 必填（1–80 字符）；缺省 400 `IDEMPOTENCY_KEY_REQUIRED`。
- 唯一键：`ux_approvalInstances_idem(flowKey,bizType,bizId,idempotencyKey)`。
- `requestHash = sha256(canonical(flowKey,bizType,bizId,chain,reviewers,reason))`。
- 命中已有记录：
  - hash 相同 → `200` 返回已有实例（`replayed=true`）。
  - hash 不同 → `409 APPROVAL_IDEMPOTENCY_CONFLICT`。
- 业务入口未带 `Idempotency-Key` 时，由业务侧生成稳定键：`<bizType>:<bizId>:<业务动作>:<业务版本>`，保证重复点击不重复建实例。

### 7.2 动作幂等

- 写动作请求头 `Idempotency-Key` 必填；写入 `approvalActions.requestId`。
- `ux_approvalActions_request(instanceId, requestId)` 冲突时：
  - 同一动作、同一节点、同一结论 → `200` 返回当前实例。
  - 不同结论 → `409 APPROVAL_IDEMPOTENCY_CONFLICT`。

### 7.3 并发控制

- `approvalInstances.version` 乐观锁；所有状态更新 `WHERE id=? AND status='running' AND version=?`。
- 节点更新 `WHERE id=? AND status='pending'`。
- `BEGIN IMMEDIATE` 短事务；`busy_timeout=5000`。
- 失败返回 `409 APPROVAL_STALE`，响应带最新 `instance`、`nodes`，前端提示“已被他人处理，已刷新”。
- 单业务唯一 running 索引兜底并发创建；冲突时回读并返回已有实例。

---

## 8. 超时、催办、升级

### 8.1 时间参数

| 参数 | 默认 | 配置位置 |
| --- | --- | --- |
| 节点超时 | 48 小时 | `approvalFlowSteps.timeoutHours` |
| 自动提醒间隔 | 24 小时 | `remindIntervalHours` |
| 自动提醒上限 | 3 次 | `maxRemind` |
| 人工催办频控 | 30 分钟/节点 | `reminderThrottle` |
| 升级对象 | 部门负责人 + 发起人 | `departments.managerId` |
| 扫描周期 | 10 分钟 | `PMS_APPROVAL_SCAN_MS`，默认 600000 |

### 8.2 提醒流程

1. 节点成为当前节点时写 `dueAt = now + timeoutHours`。
2. 每 10 分钟扫描 `status='pending' AND dueAt <= now AND remindCount < maxRemind`。
3. 发 `approval.overdue` 站内通知 + 已接通渠道；写 `approvalActions(action='remind', actorType='system')`，`remindCount+1`，`remindedAt=now`，下一次 `dueAt = now + remindIntervalHours`。
4. 达到 `maxRemind` 后发一次 `approval.escalated` 给部门负责人与发起人，写 `escalatedAt`；之后不再自动提醒，但人工催办仍可用。
5. 不自动通过、不自动驳回。

### 8.3 人工催办

- 权限：发起人、当前节点评审人、本部门负责人、`system:flow`。
- 频控：同节点 30 分钟一次；超限 429 `REMIND_TOO_FREQUENT`。
- 请求可带 `channels`（`inbox/im`），未接通渠道只回执“待接入”。
- 每次催办写 `approvalActions(action='remind')`；自动提醒与人工提醒分开计数。

### 8.4 日历口径

P1 按自然小时计算，不区分工作日；若后续需要“仅工作时间”，在 `appConfig` 增加 `approvalBusinessHoursOnly`，引擎读取同一时钟函数，不改表。

---

## 9. 权限与审计

### 9.1 查看

| 对象 | 可见人 |
| --- | --- |
| 流程定义 | `system:flow`、`system:role`、`system:user` |
| 实例详情 | 发起人、节点评审人（含历史）、业务实体可见人、`system:flow`、部门负责人（本部门） |
| 实例列表 | 本人相关；部门负责人按部门；`system:flow` 全部 |
| 动作流水 | 与实例详情同权 |

不可见统一 404 `APPROVAL_NOT_FOUND`，不泄露存在性。

### 9.2 决策

- 必须是当前节点 `approvalNodeReviewers` 中的有效用户。
- 必须满足节点 `requiredPermission`（若配置）。
- 非当前节点 → 409 `APPROVAL_NODE_NOT_ACTIVE`。
- 非候选人 → 403 `APPROVAL_NOT_CANDIDATE`。
- 发起人自审 → 403 `APPROVAL_SELF_FORBIDDEN`（`allowSelfApprove=1` 除外）。
- 驳回必须填 `note`（≥2 字）；跳过必须填原因；附件/试流按节点 `evidence` 校验。

### 9.3 审计

每个写动作同时写：

1. `approvalActions`：动作流水（含系统提醒/升级）。
2. `systemAuditLogs`：`action='approval.approve'` 等，`entityType='approval'`，`entityId=instanceId`，`detail` 含前后状态摘要。
3. `activityEvents`：见 §13。
4. `mcpToolCalls`：仅当调用来自 Bearer 令牌（P1 令牌只能读，仍记 `denied`）。

审计写失败：写动作整体回滚（fail closed）；只读调用不受影响。

---

## 10. 旧流程迁移

### 10.1 定义迁移

1. 读取 `systemFlowSteps` 三条链。
2. `requirement → requirementReview`、`projectChange → projectChange`、`softwareRelease → softwareRelease`。
3. `candidateSource` 映射：
   - `member` + `defaultReviewers` → `specified`，`defaultReviewers` 原样保留。
   - `projectOwner` → `projectOwner`。
4. `checklist/evidence/skippable/nodeType/requiredPermission` 原样复制。
5. `timeoutHours/remindIntervalHours/maxRemind` 用默认值。
6. 新增 `projectInitiation`（单节点：部门负责人 + `project:create`；`enabled=0`）、`taskAcceptance`（单节点：项目负责人或 `project:task`；`enabled=1`）、`upgradePublish`（默认链；`enabled=0`）。

### 10.2 实例回填

| 旧表 | flowKey | bizType | 状态映射 |
| --- | --- | --- | --- |
| `requirementReviewNodes` | `requirementReview` | `requirement` | 父需求 `reviewing→running`、`approved→approved`、`rejected→rejected`、`withdrawn→withdrawn` |
| `requirementChangeNodes` | `requirementReview` | `requirementChange` | 父变更 `reviewing→running`、`approved→approved`、`rejected→rejected`、`withdrawn→withdrawn` |
| `projectChangeNodes` | `projectChange` | `projectChange` | 父变更同上 |
| `softwareReviewNodes` | `softwareRelease` | `softwareVersion` | 父评审 `reviewing→running`、其余按版本/评审状态 |
| `taskAcceptances` | `taskAcceptance` | `taskAcceptance` | `pending→running`、`approved→approved`、`returned→rejected` |

回填规则：

- 每个父单据生成一个实例，`legacyTable/legacyId` 记录来源。
- 节点 `reviewers` 取旧 `reviewers` JSON；同步写 `approvalNodeReviewers`。
- 旧 `decision`：`pending→pending`、`approved→approved`、`rejected→rejected`、`skipped→skipped`、`notified→notified`。
- `decidedBy/decidedAt/note/checklist` 原样复制。
- 实例 `currentStepKey` 取最小 `pending` 审批节点；没有则按父状态置终态。
- `createdAt` 用旧节点最早时间；`startedAt` 同；终态 `finishedAt` 用最后决策时间。
- 回填在单个事务内完成；失败整体回滚并拒绝启动。

### 10.3 双读与写入切换

| 阶段 | 写 | 读 | 说明 |
| --- | --- | --- | --- |
| M1 迁移前 | 旧表 | 旧表 | 现状 |
| M2 迁移后（灰度） | 新表 | 新表；旧表只读历史 | `PMS_APPROVAL_ENGINE=unified` |
| M3 回滚 | 旧表 | 旧表 | `PMS_APPROVAL_ENGINE=legacy`；新表保留不回写 |
| M4 稳定后（P2） | 新表 | 新表 | 删除旧表或改成只读视图 |

- 灰度窗口内旧 URL 全部走新引擎；响应结构不变。
- 回滚前提：迁移后没有新实例产生。若已产生，回滚脚本把新终态实例导出为 CSV/JSON，供人工补录；不自动反向写旧表，避免双写冲突。
- 旧表在 P2 前不删除；`schemaMeta` 标记 `p1.approval`。

### 10.4 验收口径

- 迁移前后同一需求/变更/版本的节点数、顺序、评审人、结论、时间一致。
- 在途实例可在新页面继续审批；旧 URL 决策成功。
- 历史实例不出现在“待我审批”；只出现在时间线。
- 回滚开关切换后服务可启动，无 500。

---

## 11. API 契约

### 11.0 通用约定

- 身份：浏览器会话 Cookie；MCP Bearer 仅读。
- 写请求：`Content-Type: application/json`；`x-pms-csrf`（会话）；`Idempotency-Key`（创建/动作）。
- 时间：ISO 8601；分页：`page`（1 起）、`pageSize`（默认 20，最大 100）。
- 错误体：`{ "code": "...", "message": "...", "details": {...} }`。
- 列表响应：`{ items, total, page, pageSize }`。
- 响应统一带 `instance` 与 `nodes`（详情/动作），避免前端二次请求。

### 11.1 流程定义（5）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| A1 | `GET /api/system/approval-flows` | `system:flow` 或 `system:role`/`system:user` | 全部流程 + 节点 + 运行中数量 |
| A2 | `GET /api/system/approval-flows/:flowKey` | 同上 | 单个流程 + 默认/当前对比 |
| A3 | `PUT /api/system/approval-flows/:flowKey` | `system:flow` | 全量替换节点；版本 +1 |
| A4 | `POST /api/system/approval-flows/:flowKey/reset` | `system:flow` | 恢复默认链 |
| A5 | `GET /api/system/approval-flows/:flowKey/candidates` | `system:flow` | 解析候选人预览 |

A1 响应：

```json
{
  "flows": [{
    "flowKey": "requirementReview",
    "label": "需求评审流程",
    "version": 3,
    "enabled": true,
    "modified": true,
    "steps": [{
      "id": 11, "stepKey": "proposerLead", "label": "需求提出人室主任",
      "sequence": 1, "nodeType": "approval", "candidateSource": "specified",
      "candidateRoleKeys": [], "candidatePermissions": [], "candidateProjectRoles": [],
      "defaultReviewers": ["周扬"], "requiredPermission": "requirement:review",
      "approvalMode": "any", "skippable": true,
      "checklist": ["需求背景与现状问题属实"],
      "evidence": {"attachmentRequired": "", "trial": "none"},
      "timeoutHours": 48, "remindIntervalHours": 24, "maxRemind": 3,
      "active": true, "running": 2
    }]
  }],
  "permissionOptions": [{"key": "", "label": "不限（全员可选）"}],
  "members": [{"name": "周扬", "role": "开发工程师"}]
}
```

A3 请求：

```json
{
  "label": "需求评审流程",
  "description": "…",
  "enabled": true,
  "maxSteps": 8,
  "allowSelfApprove": false,
  "allowSkip": true,
  "steps": [{ "stepKey": "proposerLead", "label": "…", "nodeType": "approval", "candidateSource": "specified", "defaultReviewers": ["周扬"], "requiredPermission": "requirement:review", "skippable": true, "checklist": ["…"], "evidence": {"attachmentRequired": "", "trial": "none"}, "timeoutHours": 48, "remindIntervalHours": 24, "maxRemind": 3 }]
}
```

校验：

- `steps` 1–`maxSteps`（≤8）；`stepKey` 唯一且合法；`sequence` 服务端重排。
- 至少一个 `nodeType='approval'`。
- `notify` 节点不得配置 `requiredPermission/skippable/checklist/evidence`。
- 有在途实例的节点不可删除（409 `APPROVAL_STEP_IN_USE`）；可改标签/候选人/超时，后续实例生效。
- 保存事务内递增 `version`；写 `systemAuditLogs(action='update_flow')` 与 `activityEvents(type='approval.flow.updated')`。

A4：恢复默认链，已有在途实例保留快照。
A5：`?stepKey=&nodeType=&projectId=&bizType=&bizId=`，返回 `{ candidates: [{name, role, departmentName, source, delegatedFrom}] }`；与创建使用同一解析器。

### 11.2 实例（16）

| ID | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| A6 | `POST /api/approvals` | 业务权限 + 登录 | 创建实例 |
| A7 | `GET /api/approvals` | 登录 | 实例列表（本人/部门/全部） |
| A8 | `GET /api/approvals/inbox` | 登录 | 待我审批 |
| A9 | `GET /api/approvals/:id` | 可见性 | 实例详情 |
| A10 | `POST /api/approvals/:id/approve` | 当前评审人 | 通过 |
| A11 | `POST /api/approvals/:id/reject` | 当前评审人 | 驳回 |
| A12 | `POST /api/approvals/:id/skip` | 当前评审人 + 可跳过 | 跳过 |
| A13 | `POST /api/approvals/:id/withdraw` | 发起人/`system:flow` | 撤回 |
| A14 | `POST /api/approvals/:id/remind` | 发起人/当前评审人/部门负责人/`system:flow` | 催办 |
| A15 | `POST /api/approvals/:id/transfer` | 当前评审人 | 转办当前节点 |
| A16 | `POST /api/approvals/:id/cancel` | `system:flow`/系统 | 业务作废取消 |
| A17 | `GET /api/approvals/by-business/:bizType/:bizId` | 业务可见性 | 按业务实体查实例（含历史） |
| A18 | `GET /api/approvals/:id/events` | 实例可见性 | 动作流水 |
| A19 | `GET /api/approval-delegations` | 登录 | 我的代理设置 |
| A20 | `POST /api/approval-delegations` | 登录 | 新建代理 |
| A21 | `DELETE /api/approval-delegations/:id` | 本人/`system:flow` | 取消代理 |

#### A6 创建

请求：

```json
{
  "flowKey": "requirementReview",
  "bizType": "requirement",
  "bizId": 1024,
  "title": "REQ-2026-018 产线数据看板",
  "reason": "提交评审",
  "projectId": null,
  "nodes": [
    {"stepKey": "proposerLead", "reviewers": ["周扬"], "skipped": false, "skipReason": ""},
    {"stepKey": "scadaEngineer", "reviewers": ["顾行"], "skipped": false, "skipReason": ""}
  ],
  "notifiers": ["林一"]
}
```

响应 `201`：

```json
{
  "instance": {"id": 88, "flowKey": "requirementReview", "bizType": "requirement", "bizId": 1024, "status": "running", "currentStepKey": "proposerLead", "version": 1, "replayed": false},
  "nodes": [{"id": 301, "stepKey": "proposerLead", "status": "pending", "reviewers": ["周扬"], "dueAt": "2026-12-18T09:00:00.000Z"}]
}
```

规则：

- `flowKey+bizType+bizId` 已有 `running` → 409 `APPROVAL_ALREADY_RUNNING`。
- 定义 `enabled=0` → 409 `APPROVAL_FLOW_DISABLED`。
- 节点必须覆盖定义中全部 `active` 节点（顺序一致）；少/多/重复 → 400 `APPROVAL_CHAIN_MISMATCH`。
- `skipped=true` 需要 `skipReason`，且节点 `skippable=1`。
- 适配器 `load()` 校验业务存在与可见；不可见 404。

#### A7/A8 列表

查询参数：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `status` | string | 逗号分隔；默认 `running` |
| `flowKey` | string | 可选 |
| `bizType` | string | 可选 |
| `projectId` | number | 可选 |
| `departmentId` | number | `all` 可传；其他档位越权 403 |
| `mine` | `initiator\|reviewer` | 我发起/待我处理 |
| `keyword` | string | 标题/编号 |
| `page/pageSize` | number | 分页 |

`inbox` 额外过滤：`approvalNodes.status='pending'`、`approvalNodeReviewers.userName=当前用户`、节点为当前节点、实例 `running`。响应 items 含 `instanceId, flowLabel, title, bizType, bizId, bizCode, initiator, currentNode{stepKey,label,sequence}, dueAt, overdue, waitingHours, actions[]`。

#### A9 详情

响应：

```json
{
  "instance": {"id": 88, "flowKey": "requirementReview", "status": "running", "currentStepKey": "scadaEngineer", "version": 4, "initiator": "陈晨", "bizType": "requirement", "bizId": 1024, "bizCode": "REQ-2026-018", "departmentId": 2, "projectId": null, "dueAt": "2026-12-18T09:00:00.000Z", "overdue": false},
  "nodes": [{"id": 301, "stepKey": "proposerLead", "label": "需求提出人室主任", "sequence": 1, "status": "approved", "decision": "approve", "decidedBy": "周扬", "decidedAt": "2026-12-16T08:00:00.000Z", "reviewers": ["周扬"], "checklist": ["…"], "note": "同意", "dueAt": null}, {"id": 302, "stepKey": "scadaEngineer", "status": "pending", "reviewers": ["顾行"], "dueAt": "2026-12-18T09:00:00.000Z"}],
  "actions": [{"action": "approve", "actor": "周扬", "createdAt": "2026-12-16T08:00:00.000Z"}],
  "capabilities": {"approve": false, "reject": false, "skip": false, "withdraw": true, "remind": true, "transfer": false}
}
```

#### A10-A12 决策

统一请求：

```json
{
  "nodeId": 302,
  "expectedVersion": 4,
  "note": "同意，按计划推进",
  "checklist": ["需求背景与现状问题属实", "业务收益可验证"],
  "evidence": {"attachments": [{"name": "测试报告.pdf", "storedName": "..."}], "trial": {}},
  "reason": ""
}
```

- `approve`：`note` 可选；`checklist` 必须覆盖节点全部项；`evidence` 按配置校验。
- `reject`：`note` 必填 ≥2 字。
- `skip`：`reason` 必填 ≥2 字；节点 `skippable=1`。
- 成功 `200` 返回 `{instance,nodes,actions}`；版本不匹配 409 `APPROVAL_STALE`；已决策 409 `APPROVAL_ALREADY_DECIDED`。
- 令牌调用 403 `TOKEN_NOT_ALLOWED`。

#### A13 撤回

请求：`{ "reason": "需求内容需要重写" }`；`reason` ≥2 字。
规则：仅 `running`；发起人本人或 `system:flow`；已全部通过/已驳回 409 `APPROVAL_STATE_INVALID`。
响应：实例 `withdrawn`，剩余节点 `cancelled`，业务适配器回退。

#### A14 催办

请求：`{ "note": "请今天给出结论", "channels": ["inbox", "im"] }`。
响应：`{ reviewers, channels, notified, pendingChannels, nextAllowedAt }`。
30 分钟频控；超限 429 `REMIND_TOO_FREQUENT`。

#### A15 转办

请求：`{ "nodeId": 302, "to": "岑野", "reason": "出差，转交测试负责人" }`。
规则：

- 本人必须是当前节点有效评审人。
- `to` 必须是有效账号、满足 `requiredPermission`、不是发起人（除非允许自审）。
- 转办后 `reviewers` 只保留 `to`，`delegatedFrom[to]=原评审人`，写 `action='transfer'`。
- 同一节点只能转办一次；再次转办 409 `APPROVAL_TRANSFER_LIMIT`。

#### A16 取消

请求：`{ "reason": "业务单据已作废" }`；仅 `system:flow` 或系统适配器；实例 `cancelled`，业务适配器 `onCancelled`。

#### A17 按业务查询

`GET /api/approvals/by-business/requirement/1024?includeHistory=true`
响应：`{ items: [instance...], running: instance|null }`；按 `createdAt DESC`。

#### A18 动作流水

响应：`{ actions: [{id, action, actor, actorType, note, payload, createdAt}] }`。

#### A19-A21 代理

A20 请求：

```json
{
  "delegate": "岑野",
  "flowKey": "taskAcceptance",
  "startAt": "2026-12-20T00:00:00.000Z",
  "endAt": "2026-12-27T23:59:59.000Z",
  "reason": "休假"
}
```

- 委托人=当前用户；不能代理给自己；同一 `flowKey` 时间不重叠。
- 代理只影响候选人解析与收件箱，不改变历史节点已决策人。
- 取消：`DELETE /api/approval-delegations/:id`，本人或 `system:flow`；软取消 `active=0`。

---

## 12. 错误码

| code | HTTP | 触发 |
| --- | --- | --- |
| `APPROVAL_FLOW_NOT_FOUND` | 404 | flowKey 不存在 |
| `APPROVAL_FLOW_DISABLED` | 409 | 流程停用 |
| `APPROVAL_FLOW_INVALID` | 400 | 节点配置非法 |
| `APPROVAL_STEP_IN_USE` | 409 | 删除有在途实例的节点 |
| `APPROVAL_CHAIN_MISMATCH` | 400 | 发起节点与定义不一致 |
| `APPROVAL_NO_CANDIDATE` | 400 | 候选人解析为空 |
| `APPROVAL_NOT_FOUND` | 404 | 实例不存在/不可见 |
| `APPROVAL_STATE_INVALID` | 409 | 当前状态不允许该动作 |
| `APPROVAL_NODE_NOT_ACTIVE` | 409 | 非当前节点 |
| `APPROVAL_NOT_CANDIDATE` | 403 | 非节点评审人 |
| `APPROVAL_SELF_FORBIDDEN` | 403 | 自审 |
| `APPROVAL_ALREADY_DECIDED` | 409 | 节点已决策 |
| `APPROVAL_ALREADY_RUNNING` | 409 | 同业务已有在途实例 |
| `APPROVAL_STALE` | 409 | 版本/状态并发冲突 |
| `APPROVAL_IDEMPOTENCY_CONFLICT` | 409 | 同键不同请求 |
| `APPROVAL_TRANSFER_LIMIT` | 409 | 节点重复转办 |
| `APPROVAL_CHECKLIST_INCOMPLETE` | 400 | 清单未逐项确认 |
| `APPROVAL_EVIDENCE_REQUIRED` | 400 | 缺少附件/试流证据 |
| `APPROVAL_NOTE_REQUIRED` | 400 | 驳回/跳过/撤回缺原因 |
| `REMIND_TOO_FREQUENT` | 429 | 催办频控 |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | 缺少幂等键 |
| `TOKEN_NOT_ALLOWED` | 403 | 令牌调用审批写动作 |
| `FORBIDDEN` | 403 | 权限不足 |
| `NOT_FOUND` | 404 | 业务实体不存在 |

---

## 13. 事件

统一写 `activityEvents`：

| type | scopeType/scopeId | payload |
| --- | --- | --- |
| `approval.created` | 业务实体 | `{instanceId,flowKey,currentStepKey,initiator}` |
| `approval.node.approved` | 业务实体 | `{instanceId,nodeId,stepKey,stepLabel,actor,nextStepKey}` |
| `approval.node.rejected` | 业务实体 | `{instanceId,nodeId,stepKey,stepLabel,actor,note}` |
| `approval.node.skipped` | 业务实体 | `{instanceId,nodeId,stepKey,actor,reason}` |
| `approval.node.notified` | 业务实体 | `{instanceId,nodeId,stepKey,reviewers}` |
| `approval.reminded` | 业务实体 | `{instanceId,nodeId,actor,actorType,channels}` |
| `approval.escalated` | 业务实体 | `{instanceId,nodeId,to,overdueHours}` |
| `approval.transferred` | 业务实体 | `{instanceId,nodeId,from,to,reason}` |
| `approval.approved` | 业务实体 | `{instanceId,flowKey,finishedAt}` |
| `approval.rejected` | 业务实体 | `{instanceId,flowKey,nodeId,note}` |
| `approval.withdrawn` | 业务实体 | `{instanceId,flowKey,reason}` |
| `approval.cancelled` | 业务实体 | `{instanceId,flowKey,reason}` |
| `approval.flow.updated` | `system/flowKey` | `{version,before,after}` |
| `approval.flow.reset` | `system/flowKey` | `{version}` |
| `approval.delegation.created` | `system/delegator` | `{delegate,flowKey,startAt,endAt}` |

事件在引擎事务内写；业务适配器的业务事件（如 `requirement.approved`）由适配器另写，避免重复。

---

## 14. 验收用例（引擎部分）

| ID | 场景 | 步骤 | 预期 |
| --- | --- | --- | --- |
| AE-01 | 创建需求评审 | 发起 3 节点链 | 201，实例 running，首节点 pending，通知首节点 |
| AE-02 | 顺序推进 | 节点 1 通过 | 节点 1 approved，节点 2 成为当前，节点 3 仍 pending |
| AE-03 | 非当前节点决策 | 直接审节点 2 | 409 `APPROVAL_NODE_NOT_ACTIVE` |
| AE-04 | 非候选人决策 | 他人审节点 2 | 403 `APPROVAL_NOT_CANDIDATE` |
| AE-05 | 自审 | 发起人审首节点 | 403 `APPROVAL_SELF_FORBIDDEN` |
| AE-06 | 驳回 | 节点 2 驳回并填意见 | 实例 rejected，剩余节点 cancelled，业务状态 rejected |
| AE-07 | 驳回缺意见 | 节点 2 驳回不填 | 400 `APPROVAL_NOTE_REQUIRED` |
| AE-08 | 撤回 | 发起人撤回 | 实例 withdrawn，业务回退，节点取消 |
| AE-09 | 全部通过 | 最后节点通过 | 实例 approved，适配器写业务通过 |
| AE-10 | 通知节点 | 链中 notify 节点 | 到达自动 notified，不阻塞，下一审批节点收到通知 |
| AE-11 | 跳过节点 | 可跳过节点 skip + 原因 | 节点 skipped，流程继续 |
| AE-12 | 跳过不可跳过节点 | skippable=0 | 409 `APPROVAL_STATE_INVALID` |
| AE-13 | 清单未勾 | 通过时少勾一项 | 400 `APPROVAL_CHECKLIST_INCOMPLETE` |
| AE-14 | 附件必填 | 节点要求附件但未传 | 400 `APPROVAL_EVIDENCE_REQUIRED` |
| AE-15 | 重复创建 | 同 Idempotency-Key 重放 | 200 同实例，`replayed=true` |
| AE-16 | 同键不同体 | 改评审人后重放 | 409 `APPROVAL_IDEMPOTENCY_CONFLICT` |
| AE-17 | 并发审批 | 两人同时审同一节点 | 一人 200，一人 409 `APPROVAL_STALE`/`ALREADY_DECIDED` |
| AE-18 | 同业务重复发起 | 已有 running 再发起 | 409 `APPROVAL_ALREADY_RUNNING` |
| AE-19 | 催办 | 发起人催办 | 通知当前评审人，写 action，30 分钟内再次 429 |
| AE-20 | 超时提醒 | 把 dueAt 调到过去并扫描 | 自动通知，remindCount+1 |
| AE-21 | 升级 | 达到 maxRemind | 通知部门负责人 + 发起人，escalatedAt 写入 |
| AE-22 | 转办 | 当前评审人转给合格人 | reviewers 替换，历史留痕， inbox 易主 |
| AE-23 | 转办不合格人 | 转给无权限用户 | 400 `APPROVAL_NO_CANDIDATE` |
| AE-24 | 代理 | 设置代理后解析候选人 | 代理人出现在候选人，原委托人不在 |
| AE-25 | 令牌审批 | Bearer 调 approve | 403 `TOKEN_NOT_ALLOWED` |
| AE-26 | 停用流程 | enabled=0 发起 | 409 `APPROVAL_FLOW_DISABLED` |
| AE-27 | 删除在用节点 | 有 running 实例时删节点 | 409 `APPROVAL_STEP_IN_USE` |
| AE-28 | 改配置不影响在途 | 在途实例发起后改节点 | 实例节点快照不变，新实例用新配置 |
| AE-29 | 需求评审迁移 | 迁移后打开旧需求 | 节点/评审人/结论/时间一致，可继续审批 |
| AE-30 | 项目变更迁移 | 迁移后继续审批 | 通过后变更项生效，旧 URL 成功 |
| AE-31 | 版本评审迁移 | 迁移后继续审批 | 版本状态正确，发布入口可用 |
| AE-32 | 验收回填 | 历史 pending 验收 | 实例 running，待我审批可见 |
| AE-33 | 回滚开关 | `PMS_APPROVAL_ENGINE=legacy` 重启 | 服务启动，旧 URL 可用，无 500 |
| AE-34 | 审计完整性 | 任一动作后查三处 | `approvalActions`/`systemAuditLogs`/`activityEvents` 均有记录 |

---

## 15. 需要拍板的点（引擎）

| # | 问题 | 建议默认 | 影响 |
| --- | --- | --- | --- |
| E1 | 多评审人节点是任一通过还是全部通过 | P1 `any`，`all` 预留 | 决定表字段与 UI 文案；`all` 会增加等待与超时复杂度 |
| E2 | 发起人能否在已有节点通过后撤回 | 允许，但必须填原因并通知已审人 | 与现有需求撤回一致；财务/发布类可配置禁止 |
| E3 | 验收是否真的走多节点审批 | P1 单节点（项目负责人/`project:task`），保留可配 | 多节点会改变当前验收体验与 SLA |
| E4 | 立项审批是否默认启用 | 默认 `0`，先建能力 | 启用会改变“需求通过→直接建项目”的现状 |
| E5 | 超时按自然小时还是工作时间 | 自然小时 | 工作时间需要日历与节假日配置 |
| E6 | 驳回后是否允许“修改再提交同一实例” | 不允许；新建实例 | 同实例重开会让状态机与审计复杂 |
| E7 | 旧表保留多久 | 保留到 P2，之后只读视图 | 影响回滚与磁盘 |
| E8 | 代理是否允许跨流程 | 允许 `flowKey=null`，但同流程不可重叠 | 影响候选人解析与审计 |
