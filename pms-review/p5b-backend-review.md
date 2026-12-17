# PMS P5b 后端评审（升级服务 · 设备令牌 · 灰度 · 覆盖）

> 评审日期：2026-12-17　补丁：`pms-p5b.patch`（8 文件，SHA-256 `1c0760b1…00ae5f1` 实测一致）；全量 `pms-p3-p5-full.patch`（71 文件，SHA-256 `b98c2b1b…6c0b034` 实测一致）。
> 基线说明：`77f5c15` / 说明文档中的 `77c5c15` 不在远端，按 `c6f4567 + pms-p5a.patch + pms-p5b.patch` 重建（29 文件 = 26 + 8 − 5 重叠），P5b 补丁自带 P5a I1 修复。
> 结论：**可进 P5 前端**。0 阻塞、0 重要、6 次要；设备/令牌安全、check/download/heartbeat/result、灰度资格、自动暂停/自动完成、迁移/开关/回滚/审计均动态实测成立，P5a 签名修复已复核。
> 只读评审，未改代码；脚本 `b1`–`b8`、数据 `/tmp/review/p5data`。

---

## 1. 五项复验

| # | 项 | 结论 | 证据 |
| --- | --- | --- | --- |
| 1 | 设备/令牌安全 | **通过** | enrollment 一次性：`pmse_…` 入库只存 `sha256(token)`（实测 `tokenHash === sha256(token)`、前缀仅 8 位），首次 enroll 201 返回 `pmsd_1_…`，同一 token 再用 409 `ENROLLMENT_USED`；并发一次性由 `BEGIN IMMEDIATE + UPDATE … WHERE status='active'` 保证。轮换：`immediate` 后旧 token 立即 401 `DEVICE_TOKEN_REVOKED`；管理员吊销后同一 token 401；`disabled/retired` 设备校验失败。设备 Bearer 调用前后 `mcpToolCalls` 行数 **0 → 0**（`mcp-auth.js` 对 `pmsd_/pmse_` 直接跳过） |
| 2 | check/download/heartbeat/result | **通过** | 设备侧全链路：enroll → check 200（`updateAvailable=true`、`deploymentId=1`）→ 重复 check 复用同一 deployment（attempt 不增）→ download 200/4096B + `X-Checksum-Sha256`/`ETag` → `Range: bytes=0-99` 206 且 `Content-Range: bytes 0-99/4096` → 越界 Range 416 `DOWNLOAD_RANGE_INVALID`；heartbeat `installing` + `currentVersion=6.5` 自动置 `succeeded`；result `success` 200，重复 result 200 `idempotent=true`；设备 `currentVersion` 同步 6.5。并发上限按设备 2（`429 DOWNLOAD_RATE_LIMITED`），限速为 chunk 延迟（偏差 4） |
| 3 | 灰度资格 | **通过** | 分桶 `sha256(deviceKey:releaseId)%100` 两次计算一致（78）；百分比 `bucket<percent`；排除名单 `EXCLUDED`；白名单命中/未命中 `NOT_IN_ALLOWLIST`；设备组命中（manual 组 + groupIds）；平台不一致 `PLATFORM_MISMATCH`；停用设备 `DEVICE_NOT_ACTIVE`；放量仍受 P5a `approvedMaxPercent` 约束 |
| 4 | 自动暂停 / 自动完成 / 覆盖分母 | **通过** | 样本 25、失败 5（20%）**不暂停**；失败 6（24%）→ `paused`，同时 `upgradeChannelVersions` 置 paused、写 `release.paused`+`release.failure_spike`+审计+通知。覆盖分母：25 在线 + 3 离线 + 2 stale → `eligible=26`（另含 1 台在线测试机）、`offline=3`、`stale=2`，离线/stale 不入分母。100% 放量且在线 26/26 成功 → 自动 `completed` |
| 5 | 迁移/开关/审计/通知/回滚/P5a 回归 | **通过** | 5 张表 + 4 个 `schemaMeta`（`p5.artifacts|device|release|rollout`）；二次启动 0 变化、无新增备份。`PMS_P5_UPGRADE=0` 设备侧拒绝（无令牌时 401，见 S3）；`PMS_P5_DEVICE_TOKENS=0` 签发 403；`PMS_P5_RANGE=0` 代码走整文件分支。审计 `device_register/device_token_issue/device_token_revoke/release_auto_pause/release_complete/…`，通知 `upgrade_failure_spike/upgrade_release`，事件 14 类。回滚脚本校验 4 键、写 3 个开关、导出快照 1 份、保留表/文件/审计。**P5a I1**：引号 `"required"` 未签名上传 400 `ARTIFACT_SIGNATURE_REQUIRED`，引号 `"none"` 放行 201，恢复 `"optional"` 正常 |
| 6 | 全量测试 | **通过** | `npm test` **147 / 146 pass / 1 skip / 0 fail**（59.1s），与 `p5b-test-output.txt` 一致 |

---

## 2. 次要项

- **S1 完成后的离线设备只会等下一次发布**：自动完成按“在线分母”计算，之后 `check` 对 `completed` 发布返回 `RELEASE_NOT_DEPLOYING`。D12/契约允许离线不阻断，但这类设备不会补发本次版本（下个版本才能升）。建议 P5c 在设备恢复在线时对“上次完成但未升级”的设备补发或在覆盖页单列。
- **S2 `result` 成功不校验 `currentVersion`**：设备可在未下载的情况下直接上报 success，即被计入覆盖；heartbeat 路径有版本比对。建议 success 要求 `currentVersion==toVersion` 或至少要求部署已进入 downloading/installing。
- **S3 开关关闭时的错误码**：`PMS_P5_UPGRADE=0` 且无令牌时先被 `requireSession` 拦截为 **401 UNAUTHENTICATED**，持令牌才 404 `UPGRADE_DISABLED`；文档写“统一 404”，口径不一。`PMS_P5_DEVICE_TOKENS=0` 返回 403 `UPGRADE_FORBIDDEN`，建议专用码。
- **S4 非数字部署 ID 返回 401**：`/api/upgrade/deployments/undefined/result` 未匹配豁免正则 `\d+`，被会话中间件拒绝为 401（应 404）。建议路由参数校验前置。
- **S5 ETag 只写不协商**：带 `If-None-Match` 仍返回 200；契约未要求 304，可接受，但重复下载无带宽节省。
- **S6 轮换宽限与 2 令牌上限相交**：第二次轮换时旧令牌被“最多 2 个 active”规则立即吊销，宽限期对最旧一枚不生效。建议宽限期内允许 3 枚或把被挤出的令牌标记为 grace 而非 revoked。

---

## 3. 偏差 1–6 判定

| 偏差 | 判定 |
| --- | --- |
| 1 覆盖分母同时剔除 offline/stale | 可接受（D12 与 §5.8；离线单列可见） |
| 2 自动暂停/覆盖/自动完成并入 P5b | 可接受（按要求提前） |
| 3 离线为派生值、5 分钟扫描只告警一次 | 可接受（已验证 `setInterval` 与去重） |
| 4 限速按 chunk 延迟、每设备 2 并发 | 可接受（非令牌桶，内网场景足够） |
| 5 轮换默认 24h 宽限、每设备 2 个 active | 可接受（S6 为边界提示） |
| 6 无前端/巡检/回滚执行/NAS 恢复 | 可接受（P5 前端与 P5c） |

---

## 4. 结论

**可进 P5 前端**。P5a 唯一重要项（签名模式 JSON 解析）已在本补丁修复并有带引号用例；P5b 主链路、安全边界与运维开关均实测成立，无阻塞/重要项。建议把 S1、S2 排入 P5c（设备恢复补发、成功需版本核对），其余为口径与体验优化。
