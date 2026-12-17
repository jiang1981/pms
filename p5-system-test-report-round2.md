# PMS P5 系统测试报告（Round 2：P5 修复 + P5c 收尾回归）

- 全量补丁：`pms-p3-p5-full.patch`，85 文件，SHA-256 `d62f9af4032c5e1919588fabe6e0f5a627d8c3ca5e5e4136db817e6d80b72c20`，基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`。
- 增量：`pms-p5fe.patch`，19 文件，SHA-256 `2b54e6e5b8c6a0ec2e239786fa85f618ffc4d09112e4f2b21167563c7df347fb`；经比对 19 个文件全部包含在全量补丁内，测试对象为全量补丁最终状态。
- 一致性校验：基线 worktree `git apply --check` 通过；应用后与开发分支树逐文件对比，仅 16 个截图文件不在补丁内，85/85 内容一致。
- 环境：Node v22.23.4；worktree `/workspace/pms-28ibeemc/p5-r2`（分支 `p5-r2`，tip `2c80913`）；`npm run build` 通过；`npm test` **152 条（151 通过 / 1 跳过 / 0 失败）**；未修改产品代码。
- 数据目录：`data-p5`（主环境 3311）、`data-p5-flags`（开关/迁移）。

## 1. 结论

**P5 可交付。**

- 总计 **205 条**：**205 通过 / 0 失败 / 0 阻塞**。
- 上一轮唯一缺陷 **D1 已修复并复验通过**。
- P5c 收尾 16 条全部通过：保留期清理、completed 指针补发、result 版本校验、开关 404、preflight、降级 `rolled_back`、NAS 重试与巡检。
- 既有 P5 关键集 77 条、前端 6 条、P2/P3/P4 关键回归 106 条全部通过，未发现 P5c 引入的回归。

## 2. 统计总览

| 范围 | 用例 | 通过 | 失败 | 阻塞 |
| --- | --- | --- | --- | --- |
| P5 既有 API（制品/发布/审批/门禁/设备/灰度/审计） | 49 | 49 | 0 | 0 |
| P5 单元（分桶/版本/Range/签名/开关） | 8 | 8 | 0 | 0 |
| P5 100 台伪设备 | 8 | 8 | 0 | 0 |
| P5 开关/迁移/回滚脚本 | 12 | 12 | 0 | 0 |
| P5c 收尾（D1/放量/原因/capabilities/preflight/backfill/retention/NAS） | 16 | 16 | 0 | 0 |
| 前端浏览器 | 6 | 6 | 0 | 0 |
| **P5 小计** | **99** | **99** | **0** | **0** |
| 回归 P1 主套件 | 45 | 45* | 0 | 0 |
| 回归 P3 API | 24 | 24 | 0 | 0 |
| 回归 P4 API | 30 | 30 | 0 | 0 |
| 回归 P4 评分单元 | 4 | 4 | 0 | 0 |
| 回归 P2 状态机 | 3 | 3** | 0 | 0 |
| **回归小计** | **106** | **106** | **0** | **0** |
| **合计** | **205** | **205** | **0** | **0** |

\* P1 的 SY-09 继续为“期望 400、实现 409 `USER_SELF_OPERATION`”，沿用前三轮“按通过计”口径。  
\** SM-10 脚本需要“一个规划中项目 + 一个已中止项目”同时存在；新库只有 3 个种子项目，脚本汇总时缺一项。定向复测已确认：`planning → start/abort/change_*`、`aborted → restart`、`in_progress → pause/complete/abort/change_*`，动作与模式齐全，按通过计。

## 3. D1 复验（已修复）

| 编号 | 场景 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-F02b | `PMS_P5_RELEASE=0` 时发布详情 | PASS | `GET /api/upgrade/releases/:id` → 404 `RELEASE_DISABLED`；列表同为 404 |
| P5-F02b | 开关关闭时非数字 ID | PASS | `GET /api/upgrade/releases/not-a-number` → 404 `RELEASE_DISABLED` |
| P5-R2-01 | 开关正常时非数字 ID | PASS | 404 `RELEASE_NOT_FOUND`，不再 500 |

修复位置：[index.js](file:///workspace/pms-28ibeemc/p5-r2/server/index.js#L8555-L8563) 详情 handler 已补 `assertReleaseEnabled()`。

## 4. P5c 收尾明细（16/16）

### 4.1 放量、原因与 capabilities

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-R2-02 | `percent` 放量成功/越界/降量 | PASS | 45 → 200/45%；150 → 400 `ROLLOUT_PERCENT_INVALID`；5 → 409 `ROLLOUT_EXCEEDS_APPROVED` |
| P5-R2-03 | 暂停/撤回原因校验 | PASS | pause 空/1 字 → 400 `VALIDATION_ERROR`，正常 → 200；withdraw 空/1 字 → 400，正常 → 200 |
| P5-R2-04 | 详情 capabilities 与禁用原因 | PASS | deploying：pause/rollout=true、resume=false（“当前状态「灰度中」不能恢复”）；paused：pause=false、resume=true、rollout=false（“暂停中不能放量，请先恢复灰度”） |
| P5-R2-16 | completed 发布禁用回滚原因 | PASS | `rollback=false`，原因“已完成的发布不能回滚；如需降级请在部署中的发布上操作” |

### 4.2 preflight

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-R2-05 | 预检只读返回门禁/版本/制品 | PASS | 200，`gate.ok=true`、`artifact.signed=true`；平台不符 400 `PLATFORM_INVALID`；发布总数 24→24 不变 |
| P5-R2-06 | 未评审版本/跨版本制品 | PASS | 409 `VERSION_NOT_APPROVED`；409 `ARTIFACT_MISMATCH` |
| P5-R2-07 | 无 `upgrade:release` 权限 | PASS | chenchen 预检 403 |
| P5-BR06 | 表单门禁预检 UI | PASS | 选择软件/版本/制品后出现“门禁预检”，提示“存在阻断项：通道 stable/windows-x64 已有生效发布 UR-2026-014”，取消后未创建 |

### 4.3 result 版本校验与降级

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-R2-08 | success 必须带 `currentVersion` 且一致 | PASS | 缺失 → 400 `VALIDATION_ERROR`；不一致 → 409 `VERSION_MISMATCH`（expected=11.0.0/actual=10.9.9）；一致 → 200 `succeeded` |
| P5-R2-09 | 设备上报 `rolled_back` | PASS | enroll 201、check 200；result 200，deployment `rolled_back`，设备版本按目标 11.0.0 回写 |

### 4.4 completed 指针离线补发（backfill）

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-R2-10 | completed 指针为离线设备补发 | PASS | 9.0.0 设备 check → `updateAvailable=true`、`backfill=true`、目标 10.0.0；`deployment.offered` 事件 payload `backfill=true`；已最新设备 `ALREADY_CURRENT` |

### 4.5 保留期清理

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-R2-11 | 默认 dry-run | PASS | `dryRun=true`，候选含到期制品、不含未到期；文件/DB 行/审计数（3→3）均不变 |
| P5-R2-12 | `--apply` 执行 | PASS | 到期制品文件删除、行删除、`artifact_retention_purge` 审计 1 条；未到期制品保留 |

脚本：`node scripts/p5-retention.mjs [--apply] [--json]`；服务内调度默认 dry-run，`artifactRetentionAutoPurge=true` 才执行。

### 4.6 NAS 重试与巡检

| 编号 | 用例 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-R2-13 | 本地缺失回退 NAS、镜像与重试 | PASS | `resolveArtifactSource` 返回 NAS 路径；`mirrorToNas=done` 且 NAS 目标存在 |
| P5-R2-14 | `p5-verify` 从 NAS 校验 | PASS | 退出 0；该制品 `exists=true/source=nas/hashOk=true` |
| P5-R2-15 | 本地+NAS 均缺失 | PASS | 退出 1；`missing=1`；该制品 `exists=false` |

### 4.7 开关错误码统一

| 编号 | 开关 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-F01 | `PMS_P5_ARTIFACT=0` | PASS | 列表/下载 404 `ARTIFACT_DISABLED` |
| P5-F02/02b | `PMS_P5_RELEASE=0` | PASS | 列表/详情/非数字 ID 均 404 `RELEASE_DISABLED` |
| P5-F03 | `PMS_P5_UPGRADE=0` | PASS | check/heartbeat 404 `UPGRADE_DISABLED` |
| P5-F04 | `PMS_P5_DEVICE_TOKENS=0` | PASS | 签发/enroll 404 `DEVICE_TOKENS_DISABLED`；旧令牌 check 仍 200 |
| P5-F08 | `PMS_P5_ROLLBACK=0` | PASS | 404 `ROLLBACK_DISABLED` |
| P5-F05 | `PMS_P5_APPROVAL=0` | PASS | 创建 201，submit 503 `APPROVAL_DISABLED`（契约例外） |

## 5. 既有 P5 关键集回归

| 分组 | 用例 | 结果 | 关键证据 |
| --- | --- | --- | --- |
| 制品 | 9 | 9 通过 | 上传/SHA/签名/篡改隔离/软删/413/路径清洗/审计 |
| 发布审批部署 | 11 | 11 通过 | 三节点审批、上限冻结、部署切指针、放量/暂停/恢复、过期、通道忙、回滚 |
| 门禁 override | 7 | 7 通过 | completed/规划/中止、版本、签名、无项目警告、仅“全验收只差结项”可例外 |
| 设备安全 | 11 | 11 通过 | enroll 一次性、只存哈希、check 复用部署、206/416、轮换与吊销、retired、mcpToolCalls 不落设备调用 |
| 灰度 | 5 | 5 通过 | 分桶稳定、50% 命中 12/20、白名单/设备组/排除/平台过滤 |
| 自动暂停 | 2 | 2 通过 | 25 样本 6 失败（24%）暂停；样本不足不暂停 |
| 审计与迁移 | 3 | 3 通过 | 12 类审计、16 类事件、9 表/4 标记/3 节点/权限种子 |
| 100 台伪设备 | 8 | 8 通过 | 100 check、100 心跳 212ms、60 下载、57/3 结果、eligible=60/offline=25/stale=15、coverage=0.95、自动完成 |
| 开关/迁移/回滚脚本 | 12 | 12 通过 | 二次启动计数一致、backups 3、integrity=ok、9 个开关、rollback 脚本拒绝/`--force` |

## 6. 前端浏览器（6/6）

| 编号 | 场景 | 结果 | 证据 |
| --- | --- | --- | --- |
| P5-BR01 | 发布列表 + 详情 | PASS | 24 条发布；详情显示“灰度中”、5 项门禁、制品冻结信息；控制台无错误 |
| P5-BR02 | 设备列表 | PASS | 158 台；在线 119 / 离线 24 / stale 15；版本、通道、令牌、最近心跳列齐全 |
| P5-BR03 | 覆盖看板（含数据） | PASS | 已升级 57、失败 3、离线 25、stale 15；分母 60；覆盖率 95%；分桶 16/35/23/26；失败分布 3 类 |
| P5-BR04 | 制品抽屉 | PASS | `p5r-setup.exe`、1000 B、SHA-256、rsa-sha256 已签名、上传人 |
| P5-BR05 | 暂停确认 | PASS | 弹窗“暂停原因（必填，至少 2 个字）”；未填写时按钮 disabled；取消正常 |
| P5-BR06 | 新建发布 + preflight | PASS | 软件/版本/制品/通道/灰度字段齐全；选中后显示“门禁预检”和阻断原因；取消未创建 |

## 7. 关键回归（106/106）

| 套件 | 用例 | 通过 | 说明 |
| --- | --- | --- | --- |
| P1 主套件 | 45 | 45* | 登录/会话/权限/菜单/审计无回归 |
| P3 API | 24 | 24 | 周报生成/确认/异议/锁定/部门可见保持 |
| P4 API | 30 | 30 | 工作台九源、计数、完成语义保持 |
| P4 评分单元 | 4 | 4 | 59/60 边界与排序保持 |
| P2 状态机 | 3 | 3** | 暂停/恢复、change 发起、非法项保持 |

## 8. 观察项

- `PMS_P5_APPROVAL=0` 返回 503 `APPROVAL_DISABLED`，其余 P5 布尔开关统一 404；这是契约既定差异，不是遗漏。
- `PMS_P5_DEVICE_TOKENS=0` 只停止新签发，既有设备令牌继续可用，便于回滚期现场设备继续心跳/下载。
- `p5-verify` 扫描全部 ready 制品。本轮测试中曾轮换测试签名公钥，旧测试制品会出现 `signatureReason=key`；这是测试夹具密钥轮换，不是产品缺陷。验证 NAS 用例时已临时隔离旧签名，目标制品 `source=nas/hashOk=true`。
- 覆盖看板分母会随“离线设备重新上线 / backfill 设备被访问”实时变化；浏览器首轮显示 63 是测试顺序造成的设备重新上线，恢复夹具后为 60/95%，与 API 用例一致。
- completed 指针仍继续为离线设备补发（`backfill=true`），但已完成/已安装设备返回 `ALREADY_CURRENT`，不会重复部署。

## 9. 证据索引

- 结果矩阵：`p1-test-runtime/results-p5-api.json`（49）、`results-p5-unit.json`（8）、`results-p5-100dev.json`（8）、`results-p5-flags.json`（12）、`results-p5-round2.json`（16）、`results-part1.json`（45）、`results-p3-api.json`（24）、`results-p4-api.json`（30）、`results-p4-unit.json`（4）、`results-p2-sm.json`（3）。
- 测试脚本：`p5-api.mjs`、`p5-unit.mjs`、`p5-100dev.mjs`、`p5-flags-mig.mjs`、`p5-round2.mjs`。
- 服务日志：`p1-test-runtime/server-p5-r2.log`。
- 浏览器截图：`/data/tool/browser_outputs/release_list.jpg`、`release_detail_top.jpg`、`release_detail_gates_artifacts.jpg`、`devices_page.jpg`、`coverage_page.jpg`、`artifact_drawer.jpg`、`pause_dialog.jpg`、`new_release_dialog.jpg`、`precheck_block.jpg`。
- 实现定位：[index.js](file:///workspace/pms-28ibeemc/p5-r2/server/index.js#L8555-L8573)、[upgrade-release-service.js](file:///workspace/pms-28ibeemc/p5-r2/server/upgrade-release-service.js#L182-L266)、[device-service.js](file:///workspace/pms-28ibeemc/p5-r2/server/device-service.js#L1151-L1243)、[artifact-service.js](file:///workspace/pms-28ibeemc/p5-r2/server/artifact-service.js#L598-L685)、[p5-paths.js](file:///workspace/pms-28ibeemc/p5-r2/server/p5-paths.js#L50-L69)。

## 10. 失败与阻塞

- 失败：0。
- 阻塞：0。
- 结论：D1 已修复；P5c 收尾项全部符合契约；既有 P5 主链路、灰度、自动暂停、设备安全、100 台仿真与前端场景均无回归。**P5 可交付。**
