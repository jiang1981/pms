# PMS P5a 后端评审（制品库 + 发布单 + 门禁）

> 评审日期：2026-12-17　补丁：`pms-p5a.patch`（基线 `c6f4567`，26 文件，SHA-256 `50ab9e10…3b93f7` 实测一致，`git apply` **26/26**）；全量 `pms-p3-p5-full.patch` 68 文件 SHA-256 `36448a01…bcf6ccf` 实测一致。
> 结论：**需先修**。0 阻塞，**1 重要**（`artifactSignatureMode` 的 JSON 值与裸值比较不一致，`required` 静默失效、`none` 无法关闭），6 次要；制品、发布状态机、三节点审批与冻结、门禁与 override、通道指针、回滚、权限、审计、开关/回滚脚本、迁移幂等均实测成立。
> 只读评审，未改代码；脚本 `t1`–`t16`、数据 `/tmp/review/p5data`。

---

## 1. 结论摘要

| 级别 | 数量 | 关键项 |
| --- | --- | --- |
| 阻塞 | 0 | 未发现越权、路径穿越、重复发布或数据破坏 |
| 重要 | 1 | I1 `p5Config` 返回带引号的 JSON 字符串，`=== 'required'/'none'` 永不成立：签名强制模式无法开启、也无法关闭（stable 门禁靠 `!== 'none'` 侥幸生效） |
| 次要 | 6 | 保留期删除误用 `ARTIFACT_IN_USE`；`PMS_P5_ROLLBACK=0` 返回通用码；升级计数口径混用；回滚不强制门禁/目标判据偏宽；multipart 无总时长限制；`failedDeployments` 固定 0（偏差） |

`npm test`：**139 / 138 pass / 1 skip / 0 fail**（51.6s），与 `p5a-test-output.txt` 一致（138 pass + 1 skip = 139）。

---

## 2. 六项复验

| # | 项 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 制品上传/校验/签名/配额/软删/下载/路径安全 | **基本通过（I1 除外）** | 上传 201 → `ready`；重复 409 `ARTIFACT_EXISTS`；客户端哈希不符 400 `ARTIFACT_CHECKSUM_MISMATCH`；非法平台 400 `PLATFORM_INVALID`、扩展名 400 `TYPE_INVALID`；RSA-SHA256 验签通过、坏签名 400；落盘篡改后 `verify` 409 `INTEGRITY_FAILED` 且 `status=quarantined`、下载被拒；下载 200 带 `ETag` 与 sha 头；软删后同版本/平台/类型可重传；硬删普通账号 403、admin 命中保留期 409。路径安全：文件名 `basename` 清洗、落盘路径仅由 `softwareId/versionId/sha` 组成，下载按制品 ID 取文件并做根目录包含校验（`p5-paths.js`）。**签名模式失效见 I1** |
| 2 | 发布单状态机 / 三节点 / 冻结 / 并发 | **通过** | `create 201` → `submit 202 pending_approval`；重复 submit 409、`PATCH` 409（状态机不可编辑）；实例节点 `release_owner(notify) → qa_review → release_manager` 三节点，审批需 checklist + `idempotencyKey`；批准后 `approvedMaxPercent=30`、`approvalExpiresAt` 落库、`approvalSnapshot` 冻结通道/平台/灰度上限；同通道存在 `pending_approval` 时再提交 409 `CHANNEL_BUSY`（比契约更严，偏差 3） |
| 3 | 门禁矩阵与 override | **通过** | `completed` 项目 + 已批版本 + ready 制品 → `gate.ok=true` 可提交；`in_progress` 项目 → 409，错误 `PROJECT_NOT_COMPLETED + ACCEPTANCE_PENDING`；**override 需“仅剩审批在途”才可**：不满足时 admin 也 403 `GATE_OVERRIDE_FORBIDDEN`，developer 直接 403；`stable` 通道未签名制品 → `ARTIFACT_SIGNATURE_REQUIRED`（fatal，阻止提交） |
| 4 | 通道指针 / 版本台账 / 回滚 | **通过** | 部署 release 3（v6.5）→ 状态 `deploying`、`upgradeChannelVersions` 指针 6.5、`controlSoftware.currentVersion=6.5`；回滚到已完成 release 1（v6.1）→ 生成 `kind=rollback` 新发布、指针与 `currentVersion` 同步回 6.1；放量 50% > 批准上限 30% → 409 `ROLLOUT_EXCEEDS_APPROVED`，20% → 200；暂停/恢复 `paused → deploying` 正常；首次发布无历史目标时回滚返回无可回退（P5b 前属预期） |
| 5 | 权限/审计/事件/开关/回滚/迁移 | **通过** | developer 可读 200、创建 403；guest 全 403；非本部门可见的软件创建 403（`assertSoftwareVisible`）。审计：`systemAuditLogs` 记录 `artifact_upload 2 / release_create 3 / release_submit 2 / release_deploy / rollout / pause / resume / rollback`；`upgradeEvents` 8 类事件齐全。开关：`PMS_P5_ARTIFACT/RELEASE=0` → 制品与发布 404、`/api/software/1` 仍 200；`PMS_P5_ROLLBACK=0` → 回滚 403。回滚脚本：存在灰度中发布时 exit 3 并提示先 pause 或 `--force`；`--force` 写 `p5-flags.json`、导出快照、保留表/文件/审计；重启后制品/发布 404、软件与概览 200。迁移：`softwareArtifacts/upgradeReleases/upgradeChannelVersions/upgradeEvents/upgradeDevices` 与 5 个唯一索引、`schemaMeta.p5.artifacts|p5.release`、10 个配置项；二次启动数据与 meta 不变、无新增备份 |
| 6 | 偏差 1–10 | **可接受** | 见 §4 |

---

## 3. 重要项

### I1　签名模式配置不生效：JSON 字符串与裸值比较

**位置**：`server/artifact-service.js:32-35`（`p5Config` 直接返回 `appConfig.value`）、`:215-218`（`signatureMode === 'required'`）；`server/upgrade-gate.js:41-45`（`=== 'none' / === 'required'`）。

**证据**
```text
appConfig（迁移种子与常规 JSON 写入格式）：
  artifactSignatureMode = "required"      ← 带引号
  其余数值型（artifactMaxBytes 等）为裸值，configNumber 正常

/required 写入后：
  GET /api/software/1/versions/1/artifacts  signatureMode = "\"required\""
  上传未签名 installer（windows-x64）      -> 201 ready   ← 应为 400 ARTIFACT_SIGNATURE_REQUIRED

同一份代码用裸值 'required'（用例 557 行 SQL）才生效：
  未签名上传 -> 400 ARTIFACT_SIGNATURE_REQUIRED（P5a 测试因此通过）
```
**影响**：`required` 无法通过迁移种子/常规配置写入开启（静默失效）；同理 `"none"` 不等于 `'none'`，无法关闭 stable 的签名要求。stable 门禁目前靠 `signatureMode !== 'none'` 侥幸拦截，但「所有通道强制签名」这一契约能力实际不可用，属于安全策略名义存在、实际不生效。

**建议**：`p5Config` 与 `getConfig` 对齐（`JSON.parse` 失败回落裸值），或迁移统一写裸值；补一条**用种子格式**（带引号）设置的用例，避免只测裸值 SQL。

---

## 4. 次要项

- **S1 保留期删除错误码**：admin 对软删制品硬删返回 409 `ARTIFACT_IN_USE`，实际原因是保留期/被引用，语义混淆（建议 `ARTIFACT_RETENTION`）。
- **S2 开关错误码**：`PMS_P5_ROLLBACK=0` → 403 `UPGRADE_FORBIDDEN`，与「开关关闭」不可区分（制品/发布开关为 404，符合 §10.3）。
- **S3 升级计数口径混用**：`pendingApproval` 只统计「我作为待审人」的实例（admin 发起但非审批人时计 0），而 `pendingReleases/activeReleases/activeChannels` 为全局；跨部门仅泄露计数，建议文档化或按可见范围收敛。
- **S4 回滚与门禁**：回滚只记录 `projectGate` 结果、不强制 `gate.ok`（符合 D7「曾审批通过可直达」），但显式 `targetReleaseId` 的判据为「状态不在 completed/deploying/rolled_back 且有 `approvalExpiresAt`」，会放行 `pending_approval` 目标；建议收紧为 `approved/completed/rolled_back`。
- **S5 multipart 无总时长限制**：仅按单文件大小与解析增量控制，慢速上传依赖 Node 默认请求超时；NAS 为同步复制、失败只置 `backupStatus=failed`（偏差 5）。
- **S6 计数与设备侧**：`failedDeployments` 固定 0、无设备表（偏差 7/8，P5b 处理）。

---

## 5. 偏差 1–10 判定

| 偏差 | 判定 |
| --- | --- |
| 1 只建 4 张表（设备/令牌/部署留 P5b） | 可接受 |
| 2 制品部分唯一索引，软删后可重传 | 可接受（已验证） |
| 3 `pending_approval` 也占用通道 | 可接受，比契约更严，避免双审批撞唯一索引 |
| 4 门禁只校验签名存在，不逐字节复验 | 可接受（A3 复验入口存在，Ed25519 上限 256MB） |
| 5 NAS 同步复制、无重试 | 可接受（失败可见，P5b 补任务） |
| 6 回滚不支持 `targetArtifactId` | 可接受（契约主路径为 `targetReleaseId`） |
| 7 `failedDeployments=0` | 可接受（无部署表） |
| 8 设备侧/自动暂停开关先定义 | 可接受（P5b） |
| 9 版本删除保护 409 | 可接受，已验证有制品/单据时 409 |
| 10 无前端/无设备拉包 | 可接受（P5a 范围） |

---

## 6. 进 P5b 前

1. **I1**：`p5Config` 解析 JSON（或迁移写裸值），补种子格式用例。
2. S1/S2 顺手改错误码；S3/S4 至少在文档写明口径。
3. 其余可随 P5b 处理。

I1 为个位数行修复，不涉及表结构；修完即可进 P5b。
