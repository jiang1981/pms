# 审批引擎幂等约定（P1 / S3.6）

> 适用范围：`POST /api/approvals`、立项创建/重新提交及其它走 `createInstance` 的审批写入口。
> 实现位置：`server/approval-service.js`（`createInstance`、`requestHashOf`）。

## 1. 幂等键

- 写入口必须传 `idempotencyKey`（8–128 位）。立项创建使用 `project-initiation:<projectId>`；
  重新提交支持请求头 `Idempotency-Key` 或 `body.idempotencyKey`，缺省时仍按次数生成兼容键。
- 同一 `flowKey + bizType + bizId + idempotencyKey` 只对应一个审批实例，唯一约束由查询 + 事务内插入保证。
- 客户端约定：**一次业务提交生成一个键**；网络重试复用同一个键，不要每次重试重新生成。

## 2. 重放语义

| 场景 | 服务端行为 |
|---|---|
| 同键同参，实例仍在运行 | 返回已有实例，`201`，不新增节点/动作/通知 |
| 同键同参，实例已通过/驳回/撤回/取消 | **返回旧实例本身**（保持终态），`201`，不重新发起审批 |
| 同键不同参 | `409 APPROVAL_IDEMPOTENCY_CONFLICT` |
| 不同键且已有 running 实例 | `409 APPROVAL_ALREADY_RUNNING` |
| 不同键且无 running 实例 | 正常创建新实例 |

因此“驳回后重提”必须使用**新的**幂等键；继续复用旧键只会拿回已驳回的旧实例，不会产生新审批。

## 3. requestHash 口径

同键重放前会比对 `requestHash`，其输入包括：

- `flowKey / bizType / bizId`
- 每个节点的 `stepKey`、解析后的审批人名单、是否跳过
- 审批原因 `reason`

由此产生两条运维约定：

1. **审批流配置变更（增删节点、改候选来源/默认审批人、改跳过策略）会改变 hash**。
   变更前发起的同键重试会被判为“同键不同参”，返回 `409 APPROVAL_IDEMPOTENCY_CONFLICT`；
   此时应换新键重新提交，而不是无限重试旧键。
2. 候选人解析依赖账号状态与部门负责人；人员停用/改岗同样会改变名单与 hash，属于预期行为。
   排障时先看 `approvalInstances.requestHash` 与当前流程定义是否一致。

## 4. 与业务单据的关系

- 幂等重放不重复执行业务适配器（`onApproved` 等），业务状态只由首次成功流转推进。
- 立项重新提交后的“通过时重建需求关联”以实例快照 `meta.requirementId` 为准；
  同键重放不会再次写 `requirements` / `projectRequirements`。
