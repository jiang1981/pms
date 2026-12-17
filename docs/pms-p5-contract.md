# PMS P5 上位机升级契约

> 版本：v1（2026-12-17）。本轮只写契约，不改代码。
> 配套：[pms-p2-contract.md](./pms-p2-contract.md)（项目完成/结项门禁）、[approval-engine.md](./approval-engine.md)（`upgradePublish`）、[traceability.md](./traceability.md)（版本/发布链路）。
> 边界：内网私有化、100+ 用户、设备 HTTP 拉包、必须灰度；制品本地磁盘起步 + NAS 备份；设备可吊销令牌；升级服务复用 pms Node 进程，不引入 Docker。
> 目标：制品可验证、发布必审批、灰度可控、设备可追踪、回滚可执行。

---

## 0. 一页结论

- **制品库**：文件不进 SQLite，只存元数据；上传即算 SHA-256，可选 RSA/Ed25519 签名；本地 `data/artifacts` + NAS 镜像，配额与保留策略明确。
- **发布单**：`upgradeReleases` 关联 `softwareVersions`，走 `upgradePublish` 审批（当前默认 disabled，P5 启用）；通道 `stable/beta/canary`；灰度支持百分比/设备组/白名单，按 5%→25%→50%→100% 放量。
- **升级服务器**：复用 pms 进程，提供设备注册、令牌、检查更新、断点下载、心跳、结果上报；设备令牌可吊销、可轮换。
- **项目门禁**：默认要求项目 `completed` 且验收通过、版本评审通过、制品校验通过；未完成项目仅允许 `upgrade:override_gate` 在“任务全部验收、仅差结项”时例外，且仍走审批。
- **审计**：发布、放量、暂停、回滚、令牌吊销、设备离线/失败尖峰全部留痕；Agent 只读，不能发布/回滚。
- **分期**：P5a 制品与发布 → P5b 升级服务与灰度 → P5c 设备追踪与回滚。

**接口总量：32 个新增接口**；另有 4 个既有接口字段扩展（版本详情/发布、软件详情、`/api/overview`、通知摘要）。

---

## 1. 现状与边界

| 现状 | 位置 | 问题 | P5 处理 |
| --- | --- | --- | --- |
| 版本台账只有元数据 | [db.js](../server/db.js#L244-L260) | 无制品、无文件、无校验和 | 新增 `softwareArtifacts` |
| 版本状态 `pending/reviewing/approved/rejected/released` | [index.js](../server/index.js#L288-L294) | 只到“台账发布”，无部署/灰度 | 发布单独立状态机 |
| 现有发布只改 `currentVersion` | [index.js](../server/index.js#L6341-L6375) | 没有设备、通道、灰度、回滚 | P5 发布单 + 通道指针 |
| 版本评审表 | [db.js](../server/db.js#L261-L293) | 只管评审，不管部署 | 保留；`upgradePublish` 另走审批引擎 |
| `upgradePublish` 已登记但 disabled | [approval-engine.md](./approval-engine.md) §2.1 | 无发布入口 | P5 启用并绑定发布单 |
| 无设备/令牌/心跳/部署表 | — | 无法灰度、无法追踪 | 新增 8 张表 |
| 项目完成门禁未落到发布 | P2 §3.2 | 未完成项目也可能发布 | 发布单强制 gate |
| 制品附件只有 10MB 路径 | [index.js](../server/index.js#L5818-L5840) | 升级包可能到 GB 级 | 独立流式上传 + 配额 |
| 无 NAS/备份状态 | — | 本地盘单点 | 异步镜像 + 校验状态 |

**不改**：`softwareVersions` 现有字段与评审流程、`controlSoftware.currentVersion` 语义、P2 项目结项规则、P1 审批引擎。P5 只新增制品、发布、设备、部署。

---

## 2. 核心决策

| # | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D1 | 制品文件与 DB 分离，DB 只存路径/哈希/签名 | SQLite 不适合大文件；备份可分开 | `softwareArtifacts` |
| D2 | 发布单独立于版本台账 | 同一版本可多次部署/回滚；台账只记版本事实 | `upgradeReleases` |
| D3 | 发布必须 `upgradePublish` 审批通过后才能部署 | R8 要求；与 P1 引擎一致 | `enabled=1`，审批快照 |
| D4 | 通道指针单独存 `upgradeChannelVersions` | `check` 只读指针，避免扫发布单 | 每软件/通道/平台唯一 active |
| D5 | 灰度按设备稳定哈希分桶 | 同一设备同一发布不跳桶；放量可复现 | `sha256(deviceKey+releaseId)` |
| D6 | 放量上限在审批时冻结 | 防止审批后私自扩到 100% | `approvedMaxPercent` |
| D7 | 回滚到“曾审批通过”的制品可直达；否则重新审批 | 安全与恢复速度平衡 | `upgrade:rollback` |
| D8 | 设备令牌只存哈希，可吊销/轮换 | 防泄漏；离职/报废即失效 | `upgradeDeviceTokens` |
| D9 | 设备拉包，不推送 | 内网、离线现场现实 | `check` + `download` |
| D10 | 心跳只报状态，不触发升级 | 避免服务端远程执行 | `heartbeat`/`result` |
| D11 | 项目门禁默认严格，例外需权限 + 原因 + 审批 | 防止未验收先发布 | `upgrade:override_gate` |
| D12 | 设备离线不删除、不阻断放量 | 现场可能长期断网 | 覆盖率剔除 stale |
| D13 | 制品删除软删 + 保留期，不物理删活跃制品 | 回滚需要旧包 | 引用检查 + 180 天 |
| D14 | 升级服务复用 pms 进程，单写 SQLite | 无 Docker、100+ 用户足够 | 短事务、流式下载 |
| D15 | Agent 只读升级状态，不能发布/回滚 | 沿用人工边界 | MCP 只读工具 |

---

## 3. 制品库

### 3.1 存储与配额

| 项 | 默认 | 说明 |
| --- | --- | --- |
| 本地目录 | `data/artifacts` | 可用 `PMS_ARTIFACT_DIR` 覆盖 |
| NAS 目录 | 空 | `PMS_ARTIFACT_NAS_DIR`；为空则只本地 |
| 临时目录 | `data/artifacts/.tmp` | 上传中文件，完成后原子移动 |
| 单文件上限 | 2 GiB | `artifactMaxBytes` |
| 单软件配额 | 50 GiB | `artifactQuotaBytesPerSoftware` |
| 全局配额 | 500 GiB | `artifactQuotaBytesGlobal` |
| 磁盘水位 | 85% | 超过拒绝上传 507 |
| 保留 | 已发布 3 年；未引用 180 天 | `artifactRetentionDays` |

路径：

```
<artifactsDir>/<softwareId>/<versionId>/<platform>/<sha256>.<ext>
<artifactsDir>/.tmp/<uploadId>.part
<nasDir>/<softwareId>/<versionId>/<platform>/<sha256>.<ext>
```

- DB 只存相对路径与 `storageTier/nasPath`；不存绝对路径。
- 上传完成：临时文件 → 计算 SHA-256 → 校验 → `fs.rename` 原子落盘 → 异步复制 NAS → 更新 `backupStatus`。
- NAS 复制失败不回滚本地制品；`backupStatus='failed'`，页面提示，重试任务处理。

### 3.2 `softwareArtifacts`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `softwareId` / `versionId` | INTEGER | FK；版本必须属于软件 |
| `platform` | TEXT | `windows-x64/windows-x86/linux-x64/linux-arm64` |
| `artifactType` | TEXT | `installer/zip/patch/manifest` |
| `fileName` | TEXT | 原始文件名 |
| `storedPath` | TEXT | 相对路径 |
| `nasPath` | TEXT | NAS 相对路径，可空 |
| `storageTier` | TEXT | `local/nas/both` |
| `sizeBytes` | INTEGER | — |
| `sha256` | TEXT | 服务端计算 |
| `clientSha256` | TEXT | 客户端声明，可空；不一致拒绝 |
| `signature` | TEXT | detached base64，可空 |
| `signatureAlgo` | TEXT | `none/rsa-sha256/ed25519` |
| `signerKeyId` | TEXT | 密钥标识 |
| `status` | TEXT | `uploading/ready/quarantined/deleted` |
| `scanStatus` | TEXT | `skipped/passed/failed`（P5 默认 skipped） |
| `backupStatus` | TEXT | `none/pending/done/failed` |
| `uploadedBy` / `uploadedAt` | TEXT | — |
| `verifiedAt` | TEXT | 最近校验 |
| `deletedAt` / `retentionUntil` | TEXT | — |
| `downloadCount` | INTEGER | 0 |
| `createdAt` / `updatedAt` | TEXT | — |

唯一键：`ux_artifact_version_platform_type (versionId, platform, artifactType)`；索引 `idx_artifacts_software (softwareId, versionId)`、`idx_artifacts_sha (sha256)`、`idx_artifacts_status (status, backupStatus)`。

### 3.3 上传、校验、签名

`POST /api/software/:id/versions/:versionId/artifacts`：

- `multipart/form-data`：`file`、`platform`、`artifactType`、`clientSha256?`、`signature?`、`signatureAlgo?`、`signerKeyId?`。
- 版本必须 `pending/reviewing/approved/released`；`rejected` 需先重新提交评审；软件未停用；版本属于该软件。
- 流式写临时文件，边写边算 SHA-256；超过单文件上限立即 413 并删除临时文件。
- 若带 `clientSha256` 且不一致 → 400 `ARTIFACT_CHECKSUM_MISMATCH`，删除临时文件。
- 若签名要求（`stable` 或 `artifactSignatureMode=required`）且无签名 → 400 `ARTIFACT_SIGNATURE_REQUIRED`；签名验证失败 → 400 `ARTIFACT_SIGNATURE_INVALID`。
- 同一 `(versionId,platform,artifactType)` 已存在 `ready` → 409 `ARTIFACT_EXISTS`；需先删除或换类型。
- 成功后返回制品元数据 + `sha256` + `backupStatus`，`201`。

签名：

- `artifactSignatureMode`：`none/optional/required`，默认 `optional`；`optional` 下 `stable` 仍要求签名，`beta/canary` 可无签名；`none` 全局关闭（仅调试）；`required` 全通道强制。
- 支持 `rsa-sha256`、`ed25519`；公钥配置 `artifactSigningPublicKeys`（按 `signerKeyId`）。
- 签名对“文件原始字节”计算，非哈希字符串；服务端用公钥验签。
- 签名信息随 `check` 清单下发，设备可二次校验。

`POST /api/artifacts/:id/verify`：

- 重新读取文件计算 SHA-256，与 DB 比对；带签名则重验。
- 不一致 → `quarantined`，禁止下载，告警；返回 409 `ARTIFACT_INTEGRITY_FAILED`。
- 写审计 `artifact_verify`。

### 3.4 完整性与巡检

- 下载响应带 `ETag=<sha256>`、`X-Checksum-Sha256`；设备下载后必须校验，失败上报 `CHECKSUM_MISMATCH`。
- 每周低峰抽样巡检（默认 10%），每月全量；发现不一致置 `quarantined` 并通知管理员。
- NAS 恢复：`POST /api/artifacts/:id/verify` 前若本地缺失且 NAS 有副本，可自动回拷；P5 只做手动重试。
- 巡检任务写 `upgradeEvents`（`artifact.scrub`），不写项目动态。

### 3.5 删除与保留

| 场景 | 规则 |
| --- | --- |
| 被 `deploying/paused` 发布引用 | 禁止删除 409 `ARTIFACT_IN_USE` |
| 有未完成 deployment 引用 | 只允许软删，保留本地文件至全部终态 + 24h |
| 被 `approved` 发布引用且 30 天内 | 禁止删除 |
| 已发布版本制品 | 保留 3 年；到期转 `deleted` |
| 未引用制品 | 180 天后可硬删 |
| 软删 | `status='deleted'`，停止下载；本地文件在 NAS 备份确认后删除 |
| 硬删 | 仅 `deleted` 且超过保留期；删除 DB 行与 NAS 副本；写审计 |
| 回滚需要 | 旧版本制品不得提前清理；发布单 `rollbackOf` 引用时延长保留 |

`DELETE /api/artifacts/:id` 默认软删；`?hard=1` 仅管理员且满足条件。

### 3.6 制品接口 A1–A5

| # | 方法/路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| A1 | `GET /api/software/:id/versions/:versionId/artifacts` | `upgrade:view` | 列表 + 配额/备份状态 |
| A2 | `POST /api/software/:id/versions/:versionId/artifacts` | `upgrade:artifact` | 流式上传 |
| A3 | `POST /api/artifacts/:id/verify` | `upgrade:artifact` | 重算哈希/验签 |
| A4 | `DELETE /api/artifacts/:id` | `upgrade:artifact` | 软删；`hard=1` 管理员 |
| A5 | `GET /api/artifacts/:id/download` | `upgrade:view` | 管理端下载；会话鉴权 |

---

## 4. 版本与发布

### 4.1 与 `softwareVersions` 关联

- 发布单 `versionId` 必须存在，且 `status ∈ {approved, released}`；`pending/reviewing/rejected` 不可发布。
- 制品 `versionId` 必须与发布单一致；`platform` 必须与发布单一致。
- 版本已 `released` 仍可创建新发布单（例如补发/回滚/换通道），但同一软件/通道/平台只能有一个 active 发布。
- 发布完成时：若版本仍 `approved`，置 `released`；`controlSoftware.currentVersion` 更新为目标版本。回滚时恢复为回滚目标版本。
- 版本详情增 `artifacts`、`releases`、`channelPointers` 摘要。

### 4.2 `upgradeReleases`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `code` | TEXT UNIQUE | `UR-2026-001` |
| `softwareId` / `versionId` / `artifactId` | INTEGER | 关联 |
| `platform` | TEXT | 与制品一致 |
| `channel` | TEXT | `stable/beta/canary` |
| `kind` | TEXT | `normal/rollback` |
| `allowDowngrade` | INTEGER | 0；回滚发布置 1 |
| `strategy` | TEXT | `percentage/device_group/allowlist` |
| `rolloutConfig` | TEXT(JSON) | `{groupIds,deviceIds,excludeDeviceIds,platforms}` |
| `rolloutPercent` | INTEGER | 当前百分比 0–100 |
| `approvedMaxPercent` | INTEGER | 审批冻结上限 |
| `status` | TEXT | 见 §4.4 |
| `projectId` | INTEGER NULL | 来自版本或显式指定 |
| `projectGate` | TEXT(JSON) | 门禁结果快照 |
| `mandatory` | INTEGER | 是否强制 |
| `minVersion` | TEXT | 最低可升级版本，可空 |
| `releaseNotes` | TEXT | 发布说明 |
| `approvalInstanceId` | INTEGER NULL | P1 实例 |
| `approvalSnapshot` | TEXT(JSON) | 审批时冻结的制品/通道/灰度 |
| `approvalExpiresAt` | TEXT NULL | 审批有效期，默认 7 天 |
| `scheduledAt` | TEXT NULL | 计划开始 |
| `startedAt` / `completedAt` | TEXT | — |
| `pausedAt` / `pauseReason` | TEXT | — |
| `rollbackOf` | INTEGER NULL | 回滚来源发布 |
| `createdBy` | TEXT | — |
| `createdAt` / `updatedAt` | TEXT | — |

索引：

- `ux_release_active (softwareId, channel, platform) WHERE status IN ('approved','deploying','paused')`
- `idx_release_software (softwareId, createdAt DESC)`
- `idx_release_status (status, scheduledAt)`
- `idx_release_version (versionId)`

### 4.3 `upgradeChannelVersions`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `softwareId` | INTEGER | — |
| `channel` / `platform` | TEXT | — |
| `releaseId` / `versionId` / `artifactId` | INTEGER | 当前指针 |
| `status` | TEXT | `active/superseded/paused` |
| `activatedAt` / `supersededAt` | TEXT | — |
| `createdBy` | TEXT | — |

唯一键 `ux_channel_active (softwareId, channel, platform) WHERE status='active'`；索引 `idx_channel_release (releaseId)`。

- `deploy` 时把该软件/通道/平台指针切到当前发布，旧指针 `superseded`。
- `check` 只读 active 指针；指针无发布 → `updateAvailable=false`。
- 回滚时指针切到回滚目标；旧发布 `rolled_back`。

### 4.4 发布状态机

```
draft ──submit──► pending_approval ──approved──► approved ──deploy──► deploying
  ▲                    │                              │                 │
  │                    ├─rejected──► rejected         └─withdraw──► withdrawn
  │                    └─withdraw──► withdrawn                          ├─pause──► paused
  └──edit──────────────┘                                                │           │
                                                                        │◄─resume───┘
                                                                        ├─rollback──► rolled_back
                                                                        └─100%+覆盖──► completed
```

| 当前 | 动作 | 目标 | 权限 | 条件 |
| --- | --- | --- | --- | --- |
| `draft` | `submit` | `pending_approval` | `upgrade:release` | 门禁通过或已审批例外；制品 ready；审批实例创建成功 |
| `pending_approval` | 审批通过 | `approved` | 审批节点 | P1 适配器写回 |
| `pending_approval` | 审批驳回 | `rejected` | 审批节点 | — |
| `pending_approval` | `withdraw` | `withdrawn` | 创建人/管理员 | — |
| `approved` | `deploy` | `deploying` | `upgrade:release` | 审批未过期；门禁仍通过；无其他 active |
| `approved` | `withdraw` | `withdrawn` | 创建人/管理员 | 未 deploy |
| `deploying` | `rollout` | `deploying` | `upgrade:release` | 新比例 ≤ `approvedMaxPercent` |
| `deploying` | `pause` | `paused` | `upgrade:release` | 原因必填 |
| `paused` | `resume` | `deploying` | `upgrade:release` | 无阻断错误 |
| `deploying/paused` | `rollback` | `rolled_back` | `upgrade:rollback` | 目标制品已审批或重新审批 |
| `deploying` | 自动完成 | `completed` | 系统 | 100% 且达到覆盖阈值 |

- `pending_approval` 期间禁止改制品、通道、灰度、项目；修改需先撤回。
- `approved` 有效期 7 天；过期需重新审批（`approvalExpiresAt`）。
- `completed` 后可查看覆盖与失败，不可再改灰度；新发布重新创建。

### 4.5 审批绑定

- `flowKey=upgradePublish`，`bizType=upgradeRelease`，`bizId=release.id`。
- 默认节点：`release_owner`（通知）→ `qa_review`（`software:review` 或指定人）→ `release_manager`（`software:release`/`upgrade:release`）；`allowSelfApprove=0`。
- 提交时写 `approvalSnapshot`：artifactId/sha256/signature/channel/platform/strategy/rolloutPercent/projectGate。
- 审批通过后部署只能使用快照内制品与配置；换制品需重新提交。
- 审批驳回 → `rejected`；可编辑后重新提交，生成新审批实例。
- 回滚且目标制品曾审批通过：不新建审批，`upgrade:rollback` 直接执行；否则创建 `upgradePublish` 审批。

### 4.6 灰度策略

| 策略 | 规则 | 适用 |
| --- | --- | --- |
| `percentage` | `bucket = sha256(deviceKey + ':' + releaseId) % 100`；`bucket < rolloutPercent` | 默认 |
| `device_group` | 设备属于 `rolloutConfig.groupIds` | 试点/现场分组 |
| `allowlist` | 设备 ID 在 `rolloutConfig.deviceIds` | 单点验证 |

通用过滤：

- `excludeDeviceIds` 永远排除；
- `rolloutConfig.platforms` 限定平台；
- 设备 `status='active'`，未 retired；
- 设备通道 = 发布通道；
- `currentVersion != version`；低于 `minVersion` 时提示先升到基线（P5 不做增量包）；
- 设备当前版本高于目标且非回滚 → 不下发；
- `mandatory` 只影响设备提示，不改变拉取模型。

稳定分桶：

- 同设备同发布 `bucket` 固定；放量只改阈值，不重排。
- 降量不强制已下载设备回退；只停止新 offer。
- 百分比记录为整数；默认步骤 5/25/50/100。

### 4.7 放量、暂停、恢复

- `POST /:id/rollout`：`{percent}`；必须 ≥ 当前值且 ≤ `approvedMaxPercent`；超出 → 409 `ROLLOUT_EXCEEDS_APPROVED`。
- 每次放量写 `upgradeEvents` + 审计；页面显示“审批上限 50%，当前 25%”。
- `pause`：立即停止新 `check` offer；已下载/安装中的设备可选择继续（`upgradePauseBlocksDownload=0` 默认）。
- `resume`：恢复 offer；不重置已成功设备。
- 自动暂停：失败率 > `upgradeFailureRateThreshold`（默认 20%）且样本 ≥ `upgradeMinSample`（默认 20）→ `paused` + 告警；需人工 resume。
- 失败率 = `failed / (succeeded + failed)`，只统计当前 release 的终态 deployment；`downloading/installing` 不计分母。
- 覆盖阈值：`upgradeCompleteCoverage`（默认 95%）且 100% 放量 → 可 `completed`。

配置（`appConfig`，修改需 `system:audit`）：

| key | 默认 | 说明 |
| --- | --- | --- |
| `artifactSignatureMode` | `optional` | `none/optional/required`；optional 下 stable 必签 |
| `upgradeApprovalExpiresDays` | 7 | 审批有效期 |
| `upgradeFailureRateThreshold` | 20 | 失败率百分比 |
| `upgradeMinSample` | 20 | 自动暂停最小样本 |
| `upgradeCompleteCoverage` | 95 | 完成覆盖阈值 |
| `upgradeRollbackCoverage` | 90 | 回滚完成阈值 |
| `deviceOfflineMinutes` | 15 | 离线判定 |
| `deviceStaleDays` | 7 | 覆盖率剔除 |
| `upgradePauseBlocksDownload` | 0 | 暂停是否阻断已开始下载 |
| `upgradeBlockOnP0Issues` | 0 | 开放 P0 是否阻断发布（默认只警告） |

### 4.8 回滚

- 目标：`targetReleaseId` 或 `targetArtifactId`；默认上一个 `completed/deploying` 发布。
- 校验：目标制品 `ready`、签名有效、平台一致、曾审批通过（或本次新建审批）。
- 动作：
  1. 当前发布 `paused` 或直接 `rolled_back`；
  2. 创建 `kind='rollback'` 的发布单（`rollbackOf=当前`），`allowDowngrade=1`；
  3. 通道指针切到回滚目标；
  4. 设备 `check` 得到回滚清单，可下载旧包；
  5. 记录 `upgrade.deployment.rolled_back`。
- 范围：`all`（默认）或 `deviceIds` 指定；百分比回滚不支持，避免半回滚歧义。
- 回滚完成条件：目标版本覆盖率 ≥ `upgradeRollbackCoverage`（默认 90%）或管理员手动完成。
- 回滚不删除坏版本制品；保留用于分析。

### 4.9 设备组

`upgradeDeviceGroups`：

| 列 | 说明 |
| --- | --- |
| `id/key/name/description` | 标识 |
| `ruleType` | `manual/rule` |
| `ruleJson` | 规则：platform/location/projectId/departmentId |
| `createdBy/createdAt/updatedAt` | — |

`upgradeDeviceGroupMembers(groupId,deviceId)` 复合主键。

- `manual`：显式成员；
- `rule`：按字段匹配，成员在查询时计算，不落成员表（避免漂移）；页面显示“动态组”。
- 组只用于灰度，不用于权限。

---

## 5. 升级服务器

升级服务不另起进程：在 pms Node 进程内挂载 `/api/upgrade/*` 路由，复用现有 SQLite、通知、审计与配置；大文件走流式 I/O，不把整包读入内存。

### 5.1 `upgradeDevices`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `softwareId` | INTEGER | 设备运行的上位机软件；P5 单软件设备 |
| `deviceKey` | TEXT UNIQUE | 设备稳定标识（现场登记） |
| `name` | TEXT | 展示名 |
| `platform` / `arch` | TEXT | 与制品平台匹配 |
| `osVersion` | TEXT | 心跳更新 |
| `channel` | TEXT | `stable/beta/canary`，默认 stable |
| `location` | TEXT | 现场/产线 |
| `projectId` / `departmentId` | INTEGER NULL | 归属 |
| `groupId` | INTEGER NULL | 手动组 |
| `status` | TEXT | `active/disabled/retired` |
| `currentVersion` | TEXT | 心跳更新 |
| `currentArtifactId` | INTEGER NULL | 最近成功制品 |
| `lastSeenAt` | TEXT | 心跳 |
| `enrolledAt` / `enrolledBy` | TEXT | 注册 |
| `notes` | TEXT | — |
| `createdAt` / `updatedAt` | TEXT | — |

索引：`idx_devices_status (status,lastSeenAt)`、`idx_devices_channel (channel,platform)`、`idx_devices_project (projectId)`。

### 5.2 `upgradeDeviceTokens`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `deviceId` | INTEGER | FK CASCADE |
| `kind` | TEXT | `enrollment/access` |
| `tokenHash` | TEXT UNIQUE | SHA-256，不存明文 |
| `tokenPrefix` | TEXT | 前 8 位展示 |
| `label` | TEXT | — |
| `status` | TEXT | `active/revoked/expired/used` |
| `expiresAt` | TEXT | enrollment 24h；access 365 天 |
| `lastUsedAt` | TEXT | 节流更新 |
| `revokedAt` / `revokedBy` | TEXT | — |
| `createdBy` / `createdAt` | TEXT | — |

索引：`idx_device_tokens_device (deviceId,status)`。

规则：

- 明文只在签发响应出现一次；DB 只存哈希。
- 每设备最多 2 个 active access token；轮换旧 token 可保留 24h 宽限或立即吊销。
- 吊销立即生效：鉴权每次查 DB/内存索引，不使用长缓存。
- 设备 `retired/disabled` → 所有 token 失效。
- 令牌格式 `pmsd_<deviceId>_<32base64url>`；enrollment `pmse_<32base64url>`。

### 5.3 注册与 enroll

管理员预注册：

`POST /api/upgrade/devices` `{deviceKey,name,softwareId,platform,arch,channel,location,projectId,departmentId,groupId}` → 设备 `active`。

`POST /api/upgrade/devices/:id/enrollment-token` → 返回一次性 `enrollmentToken`（24h），可打印/下发。

设 enroll：

`POST /api/upgrade/enroll`（无需会话，带 enrollment token）：

```json
{
  "enrollmentToken": "pmse_...",
  "deviceKey": "LINE-03-PC",
  "platform": "windows-x64",
  "arch": "x64",
  "osVersion": "Windows 10 22H2"
}
```

- 校验 token `kind=enrollment`、`active`、未过期、未使用；`deviceKey/platform` 与预注册一致。
- 成功后 token 置 `used`，签发 access token；返回 `{deviceId, deviceToken, expiresAt, channel, currentVersion}`。
- 重复 enroll → 409 `ENROLLMENT_USED`；设备已 retired → 409 `DEVICE_RETIRED`。
- 失败次数限流（每 IP 10/分钟）。

令牌轮换：`POST /api/upgrade/token/rotate`（设备 token）→ 新 token，旧 token 24h 后失效或立即失效（`immediate` 参数，默认宽限）。

### 5.4 检查更新

`GET /api/upgrade/check`，Header `Authorization: Bearer <deviceToken>`；`?softwareId=` 可选，传入时必须与设备绑定软件一致。

流程：

1. 鉴权、设备 `active`；
2. 取设备绑定的 `softwareId` + `channel` + `platform`，查 `upgradeChannelVersions` active；
3. 发布 `deploying`（`paused` 不 offer）；
4. 制品 `ready`、哈希/签名有效；
5. 灰度资格（§4.6）；
6. 版本比较：同版本/更高版本（非回滚）→ 无更新；
7. 复用或创建 `upgradeDeployments`（`offered`）；
8. 返回清单。

响应：

```json
{
  "updateAvailable": true,
  "releaseId": 12,
  "deploymentId": 501,
  "channel": "stable",
  "version": "3.2.0",
  "artifactId": 7,
  "fileName": "pms-hmi-3.2.0-x64.exe",
  "sizeBytes": 123456789,
  "sha256": "...",
  "signature": "...",
  "signatureAlgo": "rsa-sha256",
  "mandatory": false,
  "minVersion": "3.0.0",
  "releaseNotes": "修复登录超时",
  "downloadUrl": "/api/upgrade/download/7",
  "expiresAt": "2026-12-24T10:00:00+08:00"
}
```

- 无更新返回 `{updateAvailable:false, currentVersion, channel}`。
- 同一设备同一发布重复 check 返回同一 `deploymentId`，不重复建行。
- `downloadUrl` 相对路径；设备用同一 token 请求，不把 token 放 URL。
- 响应 `Cache-Control: no-store`。

### 5.5 下载

`GET /api/upgrade/download/:artifactId`，设备 token。

- 校验 artifact `ready`、未被软删、属于 active/rollback 发布、设备有未完成 deployment（或 allowlist 预下载）。
- 支持 `Range: bytes=start-end` → `206`；非法 `416`；无 Range → `200`。
- 响应头：`Content-Length`、`Content-Range`、`Accept-Ranges: bytes`、`ETag=<sha256>`、`X-Checksum-Sha256`、`Content-Disposition`。
- 限速可选：`upgradeDownloadRateBytesPerSec`（0 不限）；按设备并发上限 2。
- 暂停发布：默认允许已开始的 deployment 继续下载；`upgradePauseBlocksDownload=1` 时 409 `RELEASE_PAUSED`。
- 失败/中断不影响 DB；设备下次 Range 续传。
- 下载完成不自动判定成功；以 `result`/心跳为准。

### 5.6 心跳与结果

`POST /api/upgrade/heartbeat`（设备 token）：

```json
{
  "currentVersion": "3.1.9",
  "osVersion": "Windows 10 22H2",
  "arch": "x64",
  "deploymentId": 501,
  "stage": "downloading|installing|idle",
  "metrics": { "diskFreeMb": 20480, "lastError": "" }
}
```

- 更新 `lastSeenAt/currentVersion/osVersion`；`stage` 非终态。
- 若 `currentVersion == 目标版本` 且存在 open deployment → 置 `succeeded`。
- 心跳不改变发布状态；失败尖峰由 result 驱动。
- 心跳间隔建议 5 分钟；离线阈值 `deviceOfflineMinutes=15`。

`POST /api/upgrade/deployments/:id/result`（设备 token）：

```json
{ "result": "success|failed|rolled_back", "errorCode": "INSTALL_MSI_1603", "errorMessage": "安装失败", "logHash": "sha256:..." }
```

- 校验 deployment 属于该设备；终态幂等。
- `failed` 更新发布失败计数；达到阈值自动暂停。
- 写 `upgradeEvents`（`deployment.failed/succeeded`），不写项目动态。
- 设备重试：同一 release 新 `attempt` 行；旧失败保留。

### 5.7 `upgradeDeployments` / `upgradeEvents`

`upgradeDeployments`：

| 列 | 说明 |
| --- | --- |
| `id/releaseId/deviceId/attempt` | 唯一 `(releaseId,deviceId,attempt)` |
| `fromVersion/toVersion/artifactId` | 快照 |
| `bucket` | 灰度桶 |
| `status` | `offered/downloading/installing/succeeded/failed/rolled_back/cancelled` |
| `errorCode/errorMessage` | 失败 |
| `startedAt/finishedAt` | — |
| `createdAt/updatedAt` | — |

`upgradeEvents`：

| 列 | 说明 |
| --- | --- |
| `id/entityType/entityId/type` | `release/device/deployment/artifact` |
| `actorType/actor` | `user/device/system` |
| `payload` JSON | 事件数据 |
| `createdAt` | — |

索引：`idx_deployments_release (releaseId,status)`、`idx_deployments_device (deviceId,createdAt DESC)`、`idx_upgrade_events_entity (entityType,entityId,createdAt DESC)`。

### 5.8 离线设备

- `lastSeenAt` 超过 15 分钟 → 计算状态“离线”；超过 7 天 → `stale`。
- 离线设备仍保留资格；重新上线后 `check` 可拿到当前通道最新发布。
- 覆盖率分母：`eligible && lastSeenAt > now-7d`；离线/stale 单列，不计入分母，避免长期拉低。
- 管理端可 `PATCH status=disabled/retired`；retired 立即吊销 token、停止 offer。
- 离线设备不删除历史 deployment；重新上线可继续/重试。

### 5.9 设备侧接口 E1–E6

| # | 方法/路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| E1 | `POST /api/upgrade/enroll` | enrollment token | 一次性注册，返回 access token |
| E2 | `GET /api/upgrade/check` | device token | 检查更新 |
| E3 | `GET /api/upgrade/download/:artifactId` | device token | 断点下载 |
| E4 | `POST /api/upgrade/heartbeat` | device token | 心跳/当前版本 |
| E5 | `POST /api/upgrade/deployments/:id/result` | device token | 结果上报 |
| E6 | `POST /api/upgrade/token/rotate` | device token | 轮换 access token |

---

## 6. 权限、审计、通知

### 6.1 权限

| 权限码 | 用途 | 默认 |
| --- | --- | --- |
| `upgrade:view` | 查看制品/发布/设备/覆盖 | 软件与项目相关角色 |
| `upgrade:artifact` | 上传/校验/删除制品 | 软件管理员 |
| `upgrade:release` | 创建/提交/部署/放量/暂停/恢复/撤回 | 发布负责人 |
| `upgrade:rollback` | 回滚 | 发布负责人 + 管理员 |
| `upgrade:device` | 设备注册/编辑/签发/吊销 | 运维管理员 |
| `upgrade:override_gate` | 项目门禁例外 | 管理员/质量负责人 |

- 审批动作仍由 P1 节点候选人决定；`upgrade:release` 不自动获得审批权。
- 设备侧接口只认设备 token，不认会话；会话不能调用 check/download。
- Agent：`list_upgrade_deployments`、`get_upgrade_device_status` 只读；不能发布/放量/回滚/吊销。

### 6.2 审计与事件

| 动作 | audit action | 事件 |
| --- | --- | --- |
| 上传制品 | `artifact_upload` | `artifact.uploaded` |
| 校验/隔离 | `artifact_verify` | `artifact.verified/quarantined` |
| 删除制品 | `artifact_delete` | `artifact.deleted` |
| 创建/提交发布 | `release_create/submit` | `release.created/submitted` |
| 审批通过/驳回 | `release_approve/reject` | `release.approved/rejected` |
| 部署/放量 | `release_deploy/rollout` | `release.deployed/rolled_out` |
| 暂停/恢复 | `release_pause/resume` | `release.paused/resumed` |
| 回滚 | `release_rollback` | `release.rolled_back` |
| 设备注册 | `device_register` | `device.registered` |
| 令牌签发/吊销 | `device_token_issue/revoke` | `device.token_issued/revoked` |
| 设备离线/上线 | 系统 | `device.offline/online` |
| 下载/结果 | 设备 | `deployment.downloaded/succeeded/failed` |

- 用户动作写 `systemAuditLogs` + `activityEvents`（项目/软件范围）；设备高频事件只写 `upgradeEvents`，避免刷项目动态。
- 审计带 `releaseId/deviceId/artifactId/sha256/before/after`。

### 6.3 通知

| 模板 | 触发 | 收件人 |
| --- | --- | --- |
| `upgrade.release.submitted` | 提交审批 | 审批节点 |
| `upgrade.release.approved/rejected` | 审批结论 | 创建人 |
| `upgrade.release.deployed` | 开始灰度 | 发布负责人/运维 |
| `upgrade.release.paused` | 手动/自动暂停 | 发布负责人/管理员 |
| `upgrade.release.rolled_back` | 回滚 | 相关项目负责人/管理员 |
| `upgrade.release.completed` | 完成 | 发布负责人/项目负责人 |
| `upgrade.device.offline` | 离线 > 阈值 | 运维 |
| `upgrade.failure_spike` | 失败率超阈值 | 发布负责人/管理员 |
| `upgrade.token.revoked` | 令牌吊销 | 设备负责人 |

- 复用 P1 `notificationTemplates/Preferences/Outbox`；站内必达，IM 可选。
- 去重键 `upgrade:<releaseId>:<template>:<userId>:<date>`。

---

## 7. 项目完成门禁

发布提交和部署前均执行 `evaluateUpgradeGate(release)`：

| 条件 | 默认 | 失败码 | 可覆盖 |
| --- | --- | --- | --- |
| 软件未停用 | 必须 | `SOFTWARE_RETIRED` | 否 |
| 版本 `approved/released` | 必须 | `VERSION_NOT_APPROVED` | 否 |
| 制品 `ready` + SHA-256 | 必须 | `ARTIFACT_NOT_READY` | 否 |
| 签名（stable 必填；required 全通道） | 必须 | `ARTIFACT_SIGNATURE_REQUIRED` | 否 |
| 项目存在 | 建议 | `PROJECT_MISSING`（warning） | 是 |
| 项目 `completed` | 必须 | `PROJECT_NOT_COMPLETED` | 条件式 |
| 叶子任务全部验收 | 必须 | `ACCEPTANCE_PENDING` | 条件式 |
| 结项检查无 error（P2 `close-check`） | 必须 | `CLOSE_CHECK_FAILED` | 条件式 |
| 项目 `aborted` | 禁止 | `PROJECT_ABORTED` | 否 |
| 开放 P0 Issue（可选） | 默认警告 | `P0_ISSUES_OPEN` | 是 |
| 同通道/平台无 active 发布 | 必须 | `CHANNEL_BUSY` | 否 |

规则：

1. **默认严格**：`projects.status !== 'completed'` → 阻止提交；提示“项目未完成，不能发布”。
2. **例外**：仅当项目 `in_progress/on_hold`、全部叶子任务确认 100% 且 `close-check` 仅 warning 时，持有 `upgrade:override_gate` 的人可 `override=true + reason`；发布仍须 `upgradePublish` 审批，审批页展示例外原因。
3. **禁止例外**：`planning/aborted`、存在未验收叶子、结项 error、制品/签名不合法。
4. **无项目归属**：平台通用软件允许发布，但 `projectGate.warning='无项目归属'`，审批人可见。
5. 门禁结果写入 `release.projectGate`；部署前重算，变化则阻止并要求重新提交。
6. 回滚到曾审批版本不受“项目完成”限制（安全恢复优先），但仍校验制品/签名/平台。

---

## 8. 接口清单（32）

### 8.1 制品（5）

| # | 方法/路径 |
| --- | --- |
| A1 | `GET /api/software/:id/versions/:versionId/artifacts` |
| A2 | `POST /api/software/:id/versions/:versionId/artifacts` |
| A3 | `POST /api/artifacts/:id/verify` |
| A4 | `DELETE /api/artifacts/:id` |
| A5 | `GET /api/artifacts/:id/download` |

### 8.2 发布（11）

| # | 方法/路径 |
| --- | --- |
| B1 | `GET /api/upgrade/releases` |
| B2 | `GET /api/upgrade/releases/:id` |
| B3 | `POST /api/upgrade/releases` |
| B4 | `PATCH /api/upgrade/releases/:id` |
| B5 | `POST /api/upgrade/releases/:id/submit` |
| B6 | `POST /api/upgrade/releases/:id/deploy` |
| B7 | `POST /api/upgrade/releases/:id/rollout` |
| B8 | `POST /api/upgrade/releases/:id/pause` |
| B9 | `POST /api/upgrade/releases/:id/resume` |
| B10 | `POST /api/upgrade/releases/:id/rollback` |
| B11 | `POST /api/upgrade/releases/:id/withdraw` |

### 8.3 设备与组（9）

| # | 方法/路径 |
| --- | --- |
| C1 | `GET /api/upgrade/devices` |
| C2 | `POST /api/upgrade/devices` |
| C3 | `GET /api/upgrade/devices/:id` |
| C4 | `PATCH /api/upgrade/devices/:id` |
| C5 | `POST /api/upgrade/devices/:id/enrollment-token` |
| C6 | `POST /api/upgrade/devices/:id/tokens/revoke` |
| D1 | `GET /api/upgrade/device-groups` |
| D2 | `POST /api/upgrade/device-groups` |
| D3 | `PATCH /api/upgrade/device-groups/:id` |

### 8.4 设备侧（6）

| # | 方法/路径 |
| --- | --- |
| E1 | `POST /api/upgrade/enroll` |
| E2 | `GET /api/upgrade/check` |
| E3 | `GET /api/upgrade/download/:artifactId` |
| E4 | `POST /api/upgrade/heartbeat` |
| E5 | `POST /api/upgrade/deployments/:id/result` |
| E6 | `POST /api/upgrade/token/rotate` |

### 8.5 覆盖（1）

| # | 方法/路径 |
| --- | --- |
| F1 | `GET /api/upgrade/releases/:id/coverage` |

`F1` 响应：

```json
{
  "release": { "id": 12, "version": "3.2.0", "channel": "stable", "status": "deploying", "rolloutPercent": 25 },
  "summary": {
    "eligible": 120, "offered": 48, "downloading": 3, "installing": 2,
    "succeeded": 30, "failed": 4, "offline": 6, "stale": 2,
    "coverage": 0.25, "successRate": 0.88
  },
  "buckets": [{ "range": "0-24", "devices": 30 }, { "range": "25-99", "devices": 90 }],
  "failures": [{ "errorCode": "INSTALL_MSI_1603", "count": 3, "lastMessage": "安装失败" }],
  "devices": [{ "deviceId": 8, "deviceKey": "LINE-03-PC", "status": "failed", "attempt": 1, "lastSeenAt": "2026-12-17T09:40:00+08:00" }]
}
```

### 8.6 既有接口扩展（不计入 32）

| 接口 | 扩展 |
| --- | --- |
| `GET /api/software/:id` | 版本增 `artifacts/releases/channelPointer` 摘要 |
| `GET /api/software/:id/versions/:versionId` | 同上 |
| `POST /api/software/:id/versions/:versionId/publish` | 仍只做台账发布；提示“正式部署请创建升级发布” |
| `GET /api/overview` / `/api/workbench` | 增“待我审批的升级发布”“升级失败”计数（P4 来源可选） |

---

## 9. 错误码

| HTTP | code | 触发 |
| --- | --- | --- |
| 400 | `ARTIFACT_CHECKSUM_MISMATCH` | 客户端哈希不一致 |
| 400 | `ARTIFACT_SIGNATURE_REQUIRED` / `ARTIFACT_SIGNATURE_INVALID` | 签名 |
| 400 | `ARTIFACT_TYPE_INVALID` / `PLATFORM_INVALID` | 参数 |
| 403 | `UPGRADE_FORBIDDEN` / `GATE_OVERRIDE_FORBIDDEN` | 权限 |
| 404 | `ARTIFACT_NOT_FOUND` / `RELEASE_NOT_FOUND` / `DEVICE_NOT_FOUND` / `DEPLOYMENT_NOT_FOUND` | 不存在/不可见 |
| 409 | `ARTIFACT_EXISTS` / `ARTIFACT_IN_USE` / `ARTIFACT_DELETED` | 制品冲突 |
| 409 | `ARTIFACT_INTEGRITY_FAILED` | 复算不一致 |
| 409 | `VERSION_NOT_APPROVED` / `ARTIFACT_MISMATCH` | 版本/制品 |
| 409 | `PROJECT_NOT_COMPLETED` / `ACCEPTANCE_PENDING` / `CLOSE_CHECK_FAILED` / `PROJECT_ABORTED` / `CHANNEL_BUSY` | 门禁 |
| 409 | `RELEASE_STATUS_CONFLICT` / `APPROVAL_REQUIRED` / `APPROVAL_EXPIRED` | 发布状态 |
| 409 | `ROLLOUT_EXCEEDS_APPROVED` / `RELEASE_PAUSED` / `NO_ACTIVE_RELEASE` | 灰度 |
| 409 | `DEVICE_KEY_DUPLICATE` / `DEVICE_RETIRED` / `ENROLLMENT_USED` / `ENROLLMENT_INVALID` | 设备 |
| 401 | `DEVICE_TOKEN_INVALID` / `DEVICE_TOKEN_REVOKED` / `DEVICE_TOKEN_EXPIRED` | 设备鉴权 |
| 413 | `ARTIFACT_TOO_LARGE` / `ARTIFACT_QUOTA_EXCEEDED` | 大小/配额 |
| 416 | `DOWNLOAD_RANGE_INVALID` | 断点 |
| 429 | `DEVICE_RATE_LIMITED` / `DOWNLOAD_RATE_LIMITED` | 限速/频控 |
| 500 | `ARTIFACT_STORAGE_ERROR` | 磁盘/NAS |
| 507 | `ARTIFACT_STORAGE_FULL` | 水位超限 |

---

## 10. 数据迁移、开关、回滚

### 10.1 新增表（9）

| 表 | 说明 |
| --- | --- |
| `softwareArtifacts` | §3.2 |
| `upgradeReleases` | §4.2 |
| `upgradeChannelVersions` | §4.3 |
| `upgradeDevices` | §5.1 |
| `upgradeDeviceTokens` | §5.2 |
| `upgradeDeviceGroups` | §4.9 |
| `upgradeDeviceGroupMembers` | §4.9 |
| `upgradeDeployments` | §5.7 |
| `upgradeEvents` | §5.7 |

### 10.2 迁移顺序

1. 备份 DB + `data/uploads`。
2. 建 9 表/索引。
3. 启用 `upgradePublish` 流程定义（P1 已插入 disabled，P5 置 `enabled=1`，补默认 3 节点）。
4. 种子权限码 `upgrade:view/artifact/release/rollback/device/override_gate`，挂到软件管理员/发布负责人/运维角色。
5. 回填：不伪造制品；对已 `released` 版本标记 `artifactMissing=true`（派生字段）并在页面提示“历史版本无制品”。
6. 写 `schemaMeta`：`p5.artifacts=2026.12.p5.artifacts`、`p5.release`、`p5.upgrade`。
7. 创建 `data/artifacts` 与 `.tmp` 目录，检查写权限与磁盘水位。
8. 失败整体回滚；不启动半套表。

### 10.3 开关

| 开关 | 默认 | 0 时 |
| --- | --- | --- |
| `PMS_P5_ARTIFACTS` | 1 | 制品接口 404，版本页隐藏制品区 |
| `PMS_P5_RELEASE` | 1 | 发布单接口 404，只保留台账发布 |
| `PMS_P5_UPGRADE` | 1 | 设备侧接口 404，设备心跳停止受理 |
| `PMS_P5_DEVICE_TOKENS` | 1 | 停止新 enroll/签发；已有 token 继续有效 |
| `PMS_P5_ROLLBACK` | 1 | 回滚接口 403，只允许人工改通道指针 |
| `PMS_P5_APPROVAL` | 1 | 发布提交直接 503，禁止绕过审批 |
| `PMS_P5_RANGE` | 1 | 下载忽略 Range，返回全文件 |
| `PMS_P5_AUTO_PAUSE` | 1 | 失败率超阈值只告警，不自动暂停 |
| `PMS_P5_GATE` | `strict` | `override` 允许有权限者例外；`off` 关闭项目门禁（仅调试） |

### 10.4 回滚

- 停 `PMS_P5_UPGRADE` → 设备停止 check/download，现有设备保持当前版本。
- 停 `PMS_P5_RELEASE` → 禁止新发布/放量/回滚；已 deploying 发布先 `pause`。
- 停 `PMS_P5_ARTIFACTS` → 保留下载只读？默认全部 404；管理端仍可看元数据。
- 表与文件不删除；重新开启后继续。
- `scripts/rollback-p5.mjs`：校验 `schemaMeta.p5.*` → 若有 `deploying` 发布拒绝执行（除非 `--force` 先暂停）→ 关闭开关 → 输出报告。
- 回滚验收：服务可启动；版本台账/评审/项目详情无 500；设备 check 404；已下载设备不受影响；审计保留。

---

## 11. 测试与 P5 完成标准

### 11.1 单元

- 制品：SHA-256 计算、客户端哈希不一致、签名验签、平台/类型校验、配额、软删/硬删条件。
- 版本比较：semver、同版本、降级、`minVersion`、回滚允许降级。
- 灰度：稳定分桶（同设备同发布固定）、百分比边界 0/100、组/白名单/排除、平台过滤。
- 门禁：completed/in_progress/aborted、验收未过、结项 error、无项目、override 条件。
- 状态机：draft→…→completed/rolled_back 全部合法/非法迁移；审批过期。
- 设备令牌：哈希、过期、吊销、轮换宽限、retired 全失效。
- Range 解析：0–、-N、越界 416。

### 11.2 集成

- 上传→校验→NAS 备份→创建发布→审批→部署→check→download→heartbeat→result 全链路。
- 审批驳回/撤回后不能部署；审批通过后改制品被拒绝。
- 灰度 5%→25%→50%→100%，覆盖率与设备列表一致；暂停后新 check 不再 offer。
- 失败率 20% 自动暂停；样本不足不触发。
- 回滚到上一版本：通道指针切换、设备 check 得到旧版本、覆盖率统计正确。
- 项目未完成阻止发布；override 留原因并进入审批。
- 设备 token 吊销后立即 401；轮换宽限期内旧 token 可用、过期后 401。
- 离线设备 15 分钟标记、7 天 stale、不计覆盖率；重新上线可升级。
- 断点下载：中断后续传，最终 SHA-256 一致。

### 11.3 安全

- 令牌只存哈希，日志不出现明文。
- 设备 token 不能调用管理端接口；会话不能调用设备侧接口。
- 未审批发布不能部署；未签名/签名错误在 required 模式被拒。
- 路径穿越：文件名/路径规范化，禁止 `..`。
- 下载越权：设备只能下载 active/rollback 发布且自己 eligible 的制品。
- 审计覆盖发布、放量、暂停、回滚、令牌吊销。

### 11.4 性能与运维

- 500 台设备、每 5 分钟心跳：写入不锁库，P95 心跳 ≤100ms。
- `check` P95 ≤150ms；下载支持 50 并发限速不 OOM。
- 2 GiB 上传流式处理，内存占用 ≤100MB。
- 磁盘水位 85% 拒绝上传；NAS 失败可见可重试。
- 备份：DB + 制品元数据 + 本地目录 + NAS；恢复后校验抽样通过。

### 11.5 UI

- 软件详情：版本→制品→发布→通道指针一屏可看；无制品明确提示。
- 发布向导：版本/制品/通道/策略/门禁/审批 6 步；门禁失败定位到原因。
- 灰度看板：百分比、覆盖、成功/失败、离线、失败原因 Top 5。
- 设备列表：在线/离线/stale、当前版本、通道、最近心跳、令牌状态。
- 暂停/回滚/吊销危险操作二次确认 + 原因。
- 空/加载/错误/无权限/降级五态齐全。

### 11.6 P5 完成标准（一句话）

**一个版本从制品上传、审批、灰度到 100% 完成可全程追溯；未审批不能发布、未完成项目默认不能发布、失败率超阈值自动暂停、回滚 5 分钟内可执行；设备可注册/吊销/断点下载/上报结果；500 台设备心跳与覆盖率准确。**

硬指标：

- [ ] 制品 SHA-256 校验 100%，required 模式签名校验 100%。
- [ ] 发布 100% 经 `upgradePublish` 审批；绕过尝试 0 成功。
- [ ] 灰度百分比与设备命中一致；同设备同发布桶稳定。
- [ ] 暂停后新 offer 0；回滚后目标版本覆盖 ≥90%。
- [ ] 设备令牌吊销立即生效；明文令牌 0 落库/0 入日志。
- [ ] 项目门禁：未完成项目默认 0 发布；override 100% 留原因与审批。
- [ ] P1–P4 回归 0 失败。

---

## 12. 待拍板

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | 制品签名是否强制 | A optional，stable 强制；B 全部 required；C 不做 | **A**：兼容存量，稳定通道收紧 |
| Q2 | 回滚是否重新审批 | A 目标曾审批则直达；B 一律审批；C 一律直达 | **A**：恢复速度与安全平衡 |
| Q3 | 灰度放量上限 | A 审批冻结 `approvedMaxPercent`；B 审批后可到 100% | **A**：防止审批后被放大 |
| Q4 | 项目门禁例外 | A 仅“任务全验收、仅差结项”可 override；B 任何未完成都可；C 无例外 | **A** |
| Q5 | 设备注册方式 | A 管理员预注册 + 一次性 enrollment；B 设备自助注册；C 预置共享密钥 | **A**：内网可管控，令牌可吊销 |
| Q6 | 设备 token 有效期/轮换 | A 365 天 + 90 天建议轮换；B 永久；C 30 天 | **A**：平衡运维与安全 |
| Q7 | 发布通道默认 | A stable；B beta | **A** |
| Q8 | 失败率自动暂停 | A 20% + 样本 20；B 10%；C 不自动 | **A**：先告警再收紧 |
| Q9 | 覆盖率分母是否含离线 | A 剔除 7 天 stale；B 全部；C 只算在线 | **A**：避免长期离线拉低 |
| Q10 | 是否做增量包 | A P5 只做全量；B 做差分 | **A**：先稳定全量，差分后评估 |
| Q11 | 制品保留期 | A 已发布 3 年、未引用 180 天；B 永久；C 1 年 | **A**：回滚与审计需要 |
| Q12 | 下载限速 | A 默认不限，可按现场开启；B 固定 10MB/s | **A**：内网优先吞吐 |

---

## 13. 分期

| 批次 | 内容 | 出口 |
| --- | --- | --- |
| **P5a 制品与发布** | `softwareArtifacts`；上传/校验/签名/配额/删除；`upgradeReleases`、通道指针、`upgradePublish` 审批、项目门禁；发布列表/详情 UI | 制品可验证；发布必须审批；门禁生效 |
| **P5b 升级服务与灰度** | 设备/令牌/设备组；enroll/check/download/heartbeat/result；百分比/组/白名单灰度；放量/暂停/恢复；设备列表与灰度看板 | 设备可拉包；灰度可放量/暂停；令牌可吊销 |
| **P5c 设备追踪与回滚** | 覆盖率、离线/stale、失败尖峰自动暂停、回滚、审计/通知、巡检与 NAS 恢复 | 覆盖准确；回滚可执行；P5 完成标准达成 |

顺序理由：先有可验证制品和审批发布，设备侧才有安全输入；灰度与设备服务一起上线；追踪/回滚最后补齐运营闭环。

---

## 附录 A：状态与通道

| 对象 | 状态 |
| --- | --- |
| 制品 | `uploading/ready/quarantined/deleted` |
| 发布 | `draft/pending_approval/approved/rejected/withdrawn/deploying/paused/completed/rolled_back` |
| 设备 | `active/disabled/retired` |
| 部署 | `offered/downloading/installing/succeeded/failed/rolled_back/cancelled` |
| 通道 | `stable/beta/canary` |

## 附录 B：`PMS_P5_*` 开关

见 §10.3；默认全部开启，`PMS_P5_GATE=strict`、`PMS_P5_DEVICE_TOKENS=1`、`PMS_P5_RANGE=1`。
