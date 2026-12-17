# PMS P5 系统测试报告

- 全量补丁：`pms-p3-p5-full.patch`，82 文件，SHA-256 `d027fca72e1b9ef261aaf13ae14199a2195b0d154a4284a8b27c90421e76f54c`，基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`。
- 增量：`pms-p5fe.patch`（16 文件）经比对全部包含在全量补丁内，单独再打会重复失败；测试对象为全量补丁最终状态。
- 一致性校验：在基线 worktree 上 `git apply --check` 通过；应用后与 P5 开发分支树逐文件对比，仅 16 个截图文件不在补丁内，其余内容完全一致（82/82）。
- 环境：Node v22.23.4；worktree `/workspace/pms-28ibeemc/p5-test`（分支 `p5-test`）；`npm run build` 通过；`npm test` **147 条（146 通过 / 1 跳过 / 0 失败）**，与开发口径一致；未修改产品代码。
- 数据目录：`data-p5`（主环境 3311）、`data-p5-flags`（开关/迁移）、`data-p5-ui`（开关 UI）。

## 1. 结论

**P5 可交付。**

- P5 新增 **84 条**：**83 通过 / 1 失败 / 0 阻塞**。
- 关键回归 **106 条全部通过**；P5 未破坏 P2/P3/P4 关键路径。
- 唯一失败为**低危开关偏差 D1**：`PMS_P5_RELEASE=0` 时发布详情接口仍返回 200，而列表与所有写接口已正确 404/拒绝。该问题只读、不绕过审批与写权限，建议随下个补丁修复，不阻塞 P5 交付。

## 2. 统计总览

| 范围 | 用例 | 通过 | 失败 | 阻塞 |
| --- | --- | --- | --- | --- |
| P5 制品 | 9 | 9 | 0 | 0 |
| P5 发布/审批/部署/回滚 | 11 | 11 | 0 | 0 |
| P5 门禁与 override | 7 | 7 | 0 | 0 |
| P5 设备与安全 | 11 | 11 | 0 | 0 |
| P5 灰度策略 | 5 | 5 | 0 | 0 |
| P5 自动暂停与覆盖 | 3 | 3 | 0 | 0 |
| P5 审计与迁移 | 3 | 3 | 0 | 0 |
| P5 单元（分桶/版本/Range/签名） | 8 | 8 | 0 | 0 |
| P5 100 台伪设备 | 8 | 8 | 0 | 0 |
| P5 开关/迁移/回滚脚本 | 12 | 11 | 1 | 0 |
| P5 浏览器 | 7 | 7 | 0 | 0 |
| **P5 小计** | **84** | **83** | **1** | **0** |
| 回归 P1 主套件 | 45 | 45* | 0 | 0 |
| 回归 P3 API | 24 | 24 | 0 | 0 |
| 回归 P4 API | 30 | 30 | 0 | 0 |
| 回归 P4 评分单元 | 4 | 4 | 0 | 0 |
| 回归 P2 状态机 | 3 | 3 | 0 | 0 |
| **关键回归小计** | **106** | **106** | **0** | **0** |
| **合计** | **190** | **189** | **1** | **0** |

\* P1 的 SY-09 依旧为“期望 400、实现 409 `USER_SELF_OPERATION`”，沿用前三轮“按通过计”口径，非 P5 新增问题。

## 3. P5 新增测试明细

### 3.1 制品（9/9）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-A01 | 上传/SHA-256/列表/管理端下载 | PASS | 201 ready；列表 200；下载 200；`ETag="<sha256>"`；380 字节一致 |
| P5-A02 | 校验接口重算哈希与签名 | PASS | 200；`verifiedAt` 写入 |
| P5-A03 | 哈希不一致/重复/平台与类型白名单 | PASS | 400 `ARTIFACT_CHECKSUM_MISMATCH`；409 `ARTIFACT_EXISTS`；400 `PLATFORM_INVALID`/`ARTIFACT_TYPE_INVALID` |
| P5-A04 | RSA 签名无效被拒绝 | PASS | 400 `ARTIFACT_SIGNATURE_INVALID` |
| P5-A05 | 篡改检测隔离并禁止下载 | PASS | 409 `ARTIFACT_INTEGRITY_FAILED`；`status=quarantined`；下载 409 |
| P5-A06 | 软删除后停止下载且幂等 | PASS | DELETE 200；下载 404；再次 DELETE 200 |
| P5-A07 | 文件名路径穿越清洗 | PASS | `../../evil.zip` → `evil.zip`；落盘 `12/37/windows-x64/<sha256>.zip`，无 `..` |
| P5-A08 | 单文件上限 413 | PASS | `artifactMaxBytes=20` 上传 64B → 413 `ARTIFACT_TOO_LARGE` |
| P5-A09 | 上传/校验/隔离审计与事件 | PASS | `artifact_upload=28`、`artifact_verify=8`、`artifact.uploaded=28`、`artifact.quarantined=4` |

### 3.2 发布/审批/部署/回滚（11/11）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-B01 | 创建发布单与门禁快照 | PASS | 201 draft；`projectGate.ok=true`；发布号 39 |
| P5-B02 | 提交进入 `upgradePublish` 三节点审批并冻结快照 | PASS | 202 pending；节点 `release_owner,qa_review,release_manager`；快照 `maxPercent=50`、`sha256` 一致 |
| P5-B03 | 三节点审批后 approved 且上限冻结 | PASS | 三次 `approve` 200；`approvedMaxPercent=50`；`approvalExpiresAt` 存在 |
| P5-B04 | 部署并切通道指针 | PASS | `deploying`；指针 `active/releaseId=39`；版本 `released`；软件 `currentVersion=9.0.0` |
| P5-B05 | 放量不超审批上限且不可降量 | PASS | 30% → 200；80% → 409 `ROLLOUT_EXCEEDS_APPROVED`；20% → 409 |
| P5-B06 | 暂停需原因、指针 paused、恢复 | PASS | 无原因 400；暂停 200/`paused`/指针 `paused`；恢复 200/`deploying`/指针 `active` |
| P5-B07 | 未审批发布不能部署 | PASS | 409 `RELEASE_STATUS_CONFLICT` |
| P5-B08 | 审批冻结与撤回 | PASS | pending 时 PATCH 409；withdraw 200/`withdrawn` |
| P5-B09 | 审批过期阻止部署 | PASS | 回拨 `approvalExpiresAt` 后 409 `APPROVAL_EXPIRED` |
| P5-B10 | 同通道同平台 active 冲突 | PASS | 409 `CHANNEL_BUSY` |
| P5-B11 | 回滚到曾审批版本 | PASS | 原发布 `rolled_back`；新 `rollback/deploying/allowDowngrade=1`；指针指向 8.0.0 |

### 3.3 门禁与 override（7/7）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-C01 | 未完成项目阻止发布 | PASS | 409 `PROJECT_NOT_COMPLETED`；门禁明细含 `ACCEPTANCE_PENDING` |
| P5-C02 | 规划中项目阻止发布 | PASS | 409 `PROJECT_NOT_COMPLETED` |
| P5-C03 | 已中止项目禁止发布 | PASS | 409 `PROJECT_ABORTED` |
| P5-C04 | 未评审版本阻止创建发布 | PASS | 创建即 409 `VERSION_NOT_APPROVED` |
| P5-C05 | stable 未签名阻止提交 | PASS | 409 `ARTIFACT_SIGNATURE_REQUIRED` |
| P5-C06 | 无项目归属放行并警告 | PASS | 201；`PROJECT_MISSING` warning；提交 202 |
| P5-C07 | override 仅允许“全验收只差结项” | PASS | 未完成项目 override → 403 `GATE_OVERRIDE_FORBIDDEN`；READY 项目 override → 202，`applied=true` 且原因留痕 |

### 3.4 设备与安全（11/11）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-D01 | 预注册设备与 deviceKey 唯一 | PASS | 201 active；重复 409 `DEVICE_KEY_DUPLICATE` |
| P5-D02 | enrollment 一次性 | PASS | 签发 201；enroll 201 返回 `pmsd_` 令牌；重复 409 `ENROLLMENT_USED` |
| P5-D03 | 设备令牌只存哈希 | PASS | `tokenHash=sha256(token)`（64 位）；明文行 0；前缀正确 |
| P5-D04 | check 清单与重复 check 复用 deployment | PASS | 200；两次 `deploymentId=27`；分桶 23 与公式一致 |
| P5-D05 | Range/ETag/校验头与 416 | PASS | 206 `bytes 0-9/19`、10 字节；全量 200 字节一致；越界 416 `DOWNLOAD_RANGE_INVALID` |
| P5-D06 | 无 deployment 设备不能下载 | PASS | 403 `UPGRADE_FORBIDDEN` |
| P5-D07 | heartbeat 与 result 成功推进 | PASS | heartbeat 200；result 200/`succeeded`；重复 result `idempotent=true`；设备版本更新 |
| P5-D08 | 令牌轮换宽限与立即吊销 | PASS | 宽限期旧/新令牌均 200；`immediate` 后旧令牌 401 `DEVICE_TOKEN_REVOKED` |
| P5-D09 | 吊销后立即 401 | PASS | revoke 200；check 401 `DEVICE_TOKEN_REVOKED` |
| P5-D10 | 会话/设备令牌边界与 retired | PASS | 会话调设备侧 401；设备令牌调管理端 401；retired 后 401 |
| P5-D11 | 设备 Bearer 不写 `mcpToolCalls` | PASS | 调用前后计数 9→9；设备来源行 0 |

### 3.5 灰度策略（5/5）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-E01 | 百分比分桶命中与稳定 | PASS | 20 台 50% 发布：命中 12 = `bucket<50` 12；重复 check 分桶不变 |
| P5-E02 | 白名单 | PASS | 名单内 `updateAvailable=true`；名单外 `NOT_IN_ALLOWLIST` |
| P5-E03 | 设备组 | PASS | manual 组内更新；组外 `NOT_IN_GROUP` |
| P5-E04 | 排除设备优先 | PASS | 100% + `excludeDeviceIds` → `EXCLUDED` |
| P5-E05 | `rolloutConfig.platforms` 过滤 | PASS | `PLATFORM_FILTERED` |

### 3.6 自动暂停与覆盖（3/3）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-F01 | 失败率超阈值且样本≥20 自动暂停 | PASS | 25 样本 6 失败（24%）→ `paused`；原因“自动暂停：失败率 24.0%（6/25，阈值 20%，样本 25）” |
| P5-F02 | 样本不足不暂停 | PASS | 1 样本 100% → `autoPaused=false`，保持 `deploying` |
| P5-F03 | 覆盖率汇总与分母 | PASS | 200；`eligible/succeeded/pending/offline/stale` 与 `buckets` 四段齐全 |

### 3.7 审计与迁移（3/3）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-G01 | 12 类审计动作覆盖 | PASS | 无缺失（`artifact_*`、`release_*`、`device_*` 共 17 类出现） |
| P5-G02 | `upgradeEvents` 16 类事件覆盖 | PASS | 无缺失；部署/设备事件未混入项目动态语义 |
| P5-G03 | 9 表/4 标记/3 节点/权限种子 | PASS | 9 表；`p5.artifacts/p5.device/p5.release/p5.rollout`；流程 enabled；`admin/teamManager` 6 项 upgrade 权限 |

### 3.8 单元（8/8）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-U01 | 同设备同发布稳定分桶与分布 | PASS | 重复值 7；跨发布 8；200 台 50% 命中率 0.555 |
| P5-U02 | 百分比 0/100 边界 | PASS | 0 `OUTSIDE_PERCENT`；100 命中 |
| P5-U03 | 白名单/排除/平台/通道/设备组 | PASS | 六种 reason 全部符合契约 |
| P5-U04 | 版本比较 | PASS | `0,1,1,-1,-1`（补零、多段、空版本） |
| P5-U05 | Range 解析 | PASS | `0-9`、`-10`、`90-`、越界 invalid、倒序 invalid、空 null |
| P5-U06 | 文件名/相对路径/扩展名白名单 | PASS | 三项断言均 true |
| P5-U07 | 哈希与 RSA 原始字节验签 | PASS | 正确 true；篡改 false；未知 keyId `reason=key` |
| P5-U08 | 开关环境变量优先 | PASS | 0→false；1→true |

### 3.9 100 台伪设备（8/8）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-S01 | 100 台并发 check | PASS | 100/100 命中；100 个唯一 deployment |
| P5-S02 | 100 台并发心跳 | PASS | 100/100 200；总耗时 222ms |
| P5-S03 | 60 台在线并发下载 64KB | PASS | 60/60 200；SHA-256 全部一致 |
| P5-S04 | 57 成功 / 3 失败结果 | PASS | 60/60 200；`succeeded=57, failed=3, offered=40` |
| P5-S05 | 覆盖率分母剔除 offline/stale | PASS | `eligible=60`、`offline=25`、`stale=15`、`coverage=0.95`、返回设备 60 台、分桶 `16/35/23/26` 合计 100 |
| P5-S06 | 95% 覆盖自动完成 | PASS | 发布 `completed`，`completedAt` 写入 |
| P5-S07 | 离线设备重新上线进入分母 | PASS | offline 25→24；eligible 60→61；coverage 0.934 |
| P5-S08 | completed 后不再 offer | PASS | `updateAvailable=false`，`RELEASE_NOT_DEPLOYING` |

### 3.10 开关、迁移与回滚脚本（11/12，1 失败）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-M01 | 二次启动迁移幂等 | PASS | 两次计数完全一致；`meta=4`；9 表；备份 3 份；`integrity_check=ok` |
| P5-F01 | `PMS_P5_ARTIFACT=0` | PASS | 列表/下载均 404 `ARTIFACT_DISABLED` |
| P5-F02 | `PMS_P5_RELEASE=0` 列表 | PASS | 404 `RELEASE_DISABLED` |
| **P5-F02b** | **`PMS_P5_RELEASE=0` 详情** | **FAIL** | **详情 200 返回完整数据，应为 404 `RELEASE_DISABLED`（见缺陷 D1）** |
| P5-F03 | `PMS_P5_UPGRADE=0` | PASS | check/heartbeat 404 `UPGRADE_DISABLED` |
| P5-F04 | `PMS_P5_DEVICE_TOKENS=0` | PASS | 签发/enroll 403；旧令牌 check 仍 200 |
| P5-F05 | `PMS_P5_APPROVAL=0` | PASS | 创建 201；submit 503 `APPROVAL_DISABLED` |
| P5-F06 | `PMS_P5_RANGE=0` | PASS | 带 Range 仍 200，`Content-Length=65536`，无 `Content-Range` |
| P5-F07 | `PMS_P5_AUTO_PAUSE=0` | PASS | 28.6% 失败仍 `deploying`；`autoPaused=false`；`release.failure_spike` 事件 1 条 |
| P5-F08 | `PMS_P5_ROLLBACK=0` | PASS | 403 `UPGRADE_FORBIDDEN` |
| P5-F09 | `PMS_P5_GATE=off` | PASS | 未完成项目创建 201、门禁 errors 空、submit 202 |
| P5-R01 | 回滚脚本 | PASS | 有灰度发布时退出码 3；`--force` 退出 0；导出 1 份；flags 关闭 ARTIFACT/RELEASE/UPGRADE |

### 3.11 浏览器（7/7）

| 编号 | 场景 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-BR01 | 发布列表 + 详情 | PASS | 22 条发布、6 列齐全；P5S-UR-1 详情显示“已完成/已发布”、门禁结果、审批区、制品冻结信息 |
| P5-BR02 | 设备列表 | PASS | 154 台；在线 115 / 离线 24 / stale 15；当前版本、通道/平台、令牌、最近心跳列齐全 |
| P5-BR03 | 覆盖看板 | PASS | 已升级 57、失败 3、失败率 5%、离线 24、stale 15；分母 61；覆盖率 93.4%；分桶四段与失败分布 |
| P5-BR04 | 暂停确认弹窗 | PASS | “暂停灰度？”弹窗含原因输入、“取消/暂停灰度”；取消后状态不变 |
| P5-BR05 | 只读降级 | PASS | chenchen（仅 `upgrade:view`）可读列表/详情；无新建/放量/暂停/回滚/撤回按钮，灰度按钮 disabled |
| P5-BR06 | 开关占位与菜单 | PASS | `PMS_P5_RELEASE=0` 时菜单仅保留“升级设备”；直达发布页显示“升级发布未启用”占位，无白屏 |
| P5-BR07 | 制品抽屉 + 发布表单 | PASS | 软件详情版本行显示“制品 1 · 已签名 1 · 64.0 KB / 发布 1”；抽屉含 SHA-256、签名、下载；新建发布抽屉字段齐全，取消正常 |

## 4. 回归关键集

| 套件 | 用例 | 通过 | 失败 | 结论 |
| --- | --- | --- | --- | --- |
| P1 主套件 `suite.mjs` | 45 | 45* | 0 | 登录/会话/权限/菜单/审计未受 P5 影响 |
| P3 API `p3-api` | 24 | 24 | 0 | 周报生成/确认/异议/锁定/部门可见全部保持 |
| P4 API `p4-api` | 30 | 30 | 0 | 工作台九源、计数、覆盖、完成语义保持 |
| P4 评分单元 `p4-unit` | 4 | 4 | 0 | 59/60 边界与优先级保持 |
| P2 状态机 `p2-sm-extra` | 3 | 3 | 0 | 暂停/恢复/非法项保持 |
| **合计** | **106** | **106** | **0** | **无 P5 引入回归** |

补充观察（不计入 P5 回归失败）：在全新数据库上复跑 P2 主套件 22 条，18 通过，4 条（MS-01/MS-02/CK-01/LK-01）依赖上一轮历史夹具 ID/快照；P2 异常套件 5 条中 EX-04 依赖旧导出上限夹具。均与本轮 P5 改动无关，P5 改动未触及这些路径。

## 5. 缺陷与观察

### D1（低危，唯一失败）：`PMS_P5_RELEASE=0` 时发布详情未 404

- 复现：`PMS_P5_RELEASE=0` 启动，`GET /api/upgrade/releases/:id`。
- 期望：404 `RELEASE_DISABLED`（契约 §10.3“发布单接口 404”）。
- 实际：200，返回完整发布详情。
- 原因：列表接口在 [index.js](file:///workspace/pms-28ibeemc/p5-test/server/index.js#L8534-L8542) 调用 `listReleases`（内部 `assertReleaseEnabled`），而详情接口 [index.js](file:///workspace/pms-28ibeemc/p5-test/server/index.js#L8544-L8551) 只做权限与可见性校验，未调用 `assertReleaseEnabled`。
- 影响：开关关闭/回滚期间只读详情仍可见；写接口全部已正确拒绝，不存在绕过审批或篡改风险。
- 建议：在详情 handler 首行补 `assertReleaseEnabled()`，并补一条开关契约测试。

### 观察项

- 自动暂停阈值为“样本 ≥20 且失败率 >20%”，实测 24%（6/25）暂停、1 样本不暂停；恰好 20% 的场景因只在失败上报时评估，无法在纯 API 路径构造“评估但不暂停”，已用单元/代码核对确认比较符为 `>`。
- `PMS_P5_DEVICE_TOKENS=0` 只停止新签发，既有设备令牌继续可用（与契约一致，便于回滚期现场设备继续工作）。
- `PMS_P5_ARTIFACT=0` 时管理端下载同样 404，说明下载路径有独立开关校验，不会泄露制品。
- `PMS_P5_RANGE=0` 返回 200 全文件且不带 `Content-Range`，设备侧需回退全量下载，符合契约。
- 100 台仿真中离线/stale 设备仍可 check 生成 offered 部署，但覆盖分母正确剔除，未造成指标虚高。

## 6. 证据索引

- 结果矩阵：`p1-test-runtime/results-p5-api.json`（49）、`results-p5-unit.json`（8）、`results-p5-100dev.json`（8）、`results-p5-flags.json`（12）、`results-part1.json`（45）、`results-p3-api.json`（24）、`results-p4-api.json`（30）、`results-p4-unit.json`（4）、`results-p2-sm.json`（3）。
- 测试脚本：`p1-test-runtime/p5-api.mjs`、`p5-unit.mjs`、`p5-100dev.mjs`、`p5-flags-mig.mjs`。
- 服务日志：`p1-test-runtime/server-p5.log`、`server-p5-ui.log`。
- 浏览器截图（沙盒路径）：`/data/tool/browser_outputs/release_list.jpg`、`release_detail.jpg`、`release_detail_bottom.jpg`、`devices_page.jpg`、`coverage_page.jpg`、`release_detail_paused_cancelled.jpg`、`release_list_chenchen.jpg`、`release_detail_chenchen.jpg`、`upgrade_menu_expanded.jpg`、`upgrade_releases_disabled.jpg`、`software_detail_page.jpg`、`artifact_drawer.jpg`、`release_form_drawer.jpg`。
- 实现定位：[upgrade-release-service.js](file:///workspace/pms-28ibeemc/p5-test/server/upgrade-release-service.js)、[device-service.js](file:///workspace/pms-28ibeemc/p5-test/server/device-service.js)、[upgrade-gate.js](file:///workspace/pms-28ibeemc/p5-test/server/upgrade-gate.js)、[artifact-service.js](file:///workspace/pms-28ibeemc/p5-test/server/artifact-service.js)、[p5-migration.js](file:///workspace/pms-28ibeemc/p5-test/server/p5-migration.js)。

## 7. 失败与阻塞

- 失败：1 条（D1，低危开关偏差）。
- 阻塞：0。
- 建议：P5 主链路、灰度、设备安全、门禁、审计、迁移与前端均已验证通过，可交付；D1 建议随下个补丁修复并补契约用例。
