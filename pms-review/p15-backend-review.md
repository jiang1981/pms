# P1.5 问题闭环增强 — 后端评审

> 评审日期：2026-12-17　评审对象：`pms-p15.patch`（28 文件 / 207,530 B / SHA-256 `88e97bf0…d230c2`，基线 `10b32a8`）
> 全量补丁：`pms-p3-p15-full.patch`（113 文件 / SHA-256 `adce7630…12a058d`）　契约：`pms-p1.5-contract.md`
> 评审方式：静态代码走查 + 在基线树应用补丁后的**动态接口验证**（独立数据目录、session 鉴权、扫描周期缩短到 1–1.2s）
> 测试基线：`p15-test-output.txt` 复跑一致，`# tests 163 / # pass 162 / # fail 0 / # skipped 1`（跳过项为 P2 旧用例「验收流程」，与 P1.5 无关）

## 0. 结论

**需先修。**

- 阻塞 1 项：默认创建路径可把 Issue 永久卡在 `resolved`（验证人回退选中负责人 + 无 `ISSUE_NO_VERIFIER` + `resolved` 不允许 close），连管理员也无法处理。
- 重要 5 项：越权验证错误码错误、证据 20MB 上限不可达、P1.5 配置项无法通过 API 修改、负责人评论不计首次响应、管理员/`issue:reopen` 对 `resolved/verified` 重开无效（与交付说明冲突）。
- 次要 12 项：兼容映射、证据可事后删除、IM 重试节奏、死信不通知管理员、模板 key 与 kind 不一致、SLA 汇总口径、工作台逾期口径、迁移回填噪声、看板读存储 SLA、重开权限放宽、幂等先于鉴权等。

核心链路（六态迁移、`expectedStatus`、禁止自证、证据 SHA/类型/删除权限、SLA 工作日/节假日/80%/逾期/升级/去重/重开重置、IM 真实投递与死信、四开关、回滚导出、计数口径、审计事件）经动态验证**均可用**，问题集中在边界与契约一致性，不在主流程。

---

## 1. 材料校验与复现环境

| 项 | 结果 |
| --- | --- |
| `pms-p15.patch` SHA-256 | `88e97bf0b0eb4f464cb50bcc0dd2ae77f3eb6adf790fb711195d9ee170d230c2` ✅ |
| `pms-p3-p15-full.patch` SHA-256 | `adce763077ca0f0b677c0763b6da41eb4d99deb3cbb682f6e521745bc12a058d` ✅ |
| 应用结果 | `10b32a8` 上 28/28 文件落地，`npm ci` 成功，工作树 28 项变更与补丁清单一致 |
| 迁移 | 首次启动建表/增列/种子/回填成功；二次启动无迁移错误 |
| 动态环境 | Node v22.23.4，全新 `PMS_DATA_DIR`，`PMS_AUTH_MODE=session`，`PMS_INITIAL_PASSWORD_MODE=random`，`PMS_ISSUE_SLA_SCAN_MS=1000~1200`，`PMS_NOTIFY_SCAN_MS=800` |

动态验证脚本（临时目录，未入库）：状态机/权限、证据、SLA、IM、开关、回滚、重启幂等共 **63 项断言**，除下文列出的缺陷外全部通过。

---

## 2. 通过项（以下行为已在动态环境复现）

| 领域 | 复现结果 |
| --- | --- |
| 六态迁移 | `start/resolve/verify/close/reopen` 合法迁移全部 200；`open→verify` 409 `ISSUE_STATUS_CONFLICT`；未知动作 400 `ISSUE_ACTION_INVALID` |
| 并发控制 | `expectedStatus` 不一致 → 409 `ISSUE_STATUS_CONFLICT`；已处于目标态 → 200 `applied=false` 且不重复写事件 |
| 禁止自证 | 负责人 verify → 409 `ISSUE_SELF_VERIFY`（`server/issue-service.js:200-203`） |
| 验证人默认 | 项目有 `test_lead` 时默认取第一人（动态：`verifier=罗川`）；显式指定需为项目内启用账号 |
| 证据 | `.exe` → 400 `ISSUE_EVIDENCE_TYPE`；服务端 SHA-256 与客户端一致；重复 SHA → `duplicate=true` 仍允许；非上传人删除 → 403 `ISSUE_EVIDENCE_FORBIDDEN`；P0 resolve 无证据 → 409 `ISSUE_EVIDENCE_REQUIRED` |
| SLA 计算 | P0 响应截止 = 创建 +30 工作分钟（实测 30.0m）；P3=1440/3780；插入次日节假日 + 周末后 P1（1440m）截止顺延到 12-23 12:31，符合 09–18 工作日口径；`issueSlaP0Calendar=24x7` 生效（+30 自然分钟） |
| SLA 扫描 | 活跃 Issue 过期后落库 `breached`；分别产生 `breach / escalate_dept / escalate_admin` 去重记录（`at_risk` 由独立用例验证）；部门负责人与管理员各收到升级通知；同一天重复扫描提醒数与通知数不变（3→3、5→5） |
| 80% 预警 | 剩余 10 分钟/总 100 分钟 → `at_risk` + `issue_sla_at_risk` 通知 |
| 重开重置 | `responseDueAt=null`、`resolveDueAt` 按当前严重度从重开时刻重算、`reopenCount+1`、`verifiedAt/closedAt` 清空 |
| 自动关闭 | `verified` 满 3 工作日 → `closed`，`closedBy=系统`、`closeReason=fixed`，写 `issue_autoclose` 审计 |
| IM 投递 | 本地 webhook 真实收到 `{"app":"pms","event":"issue_status_changed","issue":{...}}`；outbox `sent/attempts=1`；HMAC `X-PMS-Signature` 与 body 完全匹配（手工写入密钥后） |
| 死信 | 连续失败进入 `dead`（attempts=3），写 `notification.dead_letter` 活动事件；系统管理端可查询/重发 |
| 邮件 | 9 个 email 模板 `enabled=0`，通道 `ready=false`，只计 `waiting`，不伪造“已发送” |
| 口径 | 列表/看板/项目卡/周报/工作台均以 `active={open,in_progress,reopened}`、`pendingVerify=resolved`、`verifiedPendingClose=verified` 为准；`resolved` 不计入已关闭 |
| 开关 | `PMS_P15_ISSUE=0` → transition 404 `ISSUE_FEATURE_DISABLED`，旧 PATCH 四态仍可用；`SLA=0` → `sla.status=not_applicable` 且提醒数不变；`IM=0` → 仅站内、IM 队列不增长；`AUTOCLOSE=0` → 保持 `verified` |
| 回滚 | `scripts/rollback-p15.mjs` 导出六态/证据/提醒 JSON 并写 4 个开关为 false；重启后旧四态 PATCH 正常 |
| 迁移幂等 | 二次启动模板数 42、角色权限、配置值均不变；迁移在 `BEGIN IMMEDIATE` 内（`server/db.js:3294-3314`） |
| 审计 | `systemAuditLogs` 有 `issue_start/verify/close/reopen/evidence_added`；`issueEvents` 有 `status/resolution/verify/close/reopen/evidence`；`activityEvents` 有 `issue.started/resolved/verified/closed/reopened/sla_*` |

---

## 3. 阻塞

### B1　默认路径可把 Issue 永久卡在 `resolved`，管理员也无法处理

**复现（动态）**：项目无 `test_lead`，用提出人身份创建 Issue 且不传 `owner`：

1. `owner` 缺省 = 当前会话用户（`server/index.js:7514-7516`），`verifier` 回退链在“提出人”分支**没有排除负责人**（`server/issue-service.js:154-155`）→ `owner=verifier=reporter`。
2. `start`、`resolve` 均 200，状态到 `resolved`。
3. 负责人执行 `verify` → 409 `ISSUE_SELF_VERIFY`（符合禁止自证）。
4. 管理员执行 `verify` → 409；其他成员执行 `verify` → 409 `ISSUE_SELF_VERIFY`（见 I1）。
5. 提出人/管理员执行 `close` → **409 `ISSUE_STATUS_CONFLICT`**：`close` 的 `from` 不含 `resolved`（`server/issue-service.js:60`）。
6. 管理员执行 `reopen` → 403（见 I5）。
7. 实测结果：`{closeReporter:409, closeAdmin:409, verifyAdmin:409/SELF, verifyOther:409/SELF, reopenAdmin:403}`。

**影响**：Issue 停在 `resolved` 后无任何出口；工作台还会给该负责人生成“待验证”待办（`server/workbench-adapters.js:271-298` 的 `i.verifier=? AND resolved` + `canVerify=true`），点击必然失败。转派验证人可解，但 `PATCH verifier` 要求目标已是项目成员（`server/index.js:7775-7783`，实测非成员 400），需要先加成员再转派，普通用户难以自救。

**与契约冲突**：
- §4「负责人不能被自动选为验证人」——`resolveVerifier` 的 reporter 分支违反。
- §3.2 规则「负责人=验证人时，自动回退提出人；仍冲突则 `test_lead`；无可用人 → 409 `ISSUE_NO_VERIFIER`」——`ISSUE_NO_VERIFIER` 全仓库不存在（grep 0 命中），创建/resolve 阶段也不阻断。

**建议**：
1. `resolveVerifier` 的 reporter 分支排除 `owner`，再回退项目负责人；仍无可用人时创建/resolve 返回 409 `ISSUE_NO_VERIFIER`。
2. 或允许 `resolved` 由提出人/管理员 `close`（契约 §3.2 未列，但可作为兜底，需同步契约）。
3. 工作台 `canVerify` 增加“非负责人”判定，避免生成不可完成待办。

---

## 4. 重要

### I1　越权 `verify` 返回 409 `ISSUE_SELF_VERIFY`，应为 403

`server/issue-service.js:427-428`：

```js
const code = verdict.code || (action === 'verify' ? 'ISSUE_SELF_VERIFY' : 'ISSUE_FORBIDDEN');
throw httpError(code === 'ISSUE_SELF_VERIFY' ? 409 : 403, verdict.reason, { code });
```

任何“非验证人/非提出人/非 test_lead”的 verify（`verdict.code` 为空）都会落到 `ISSUE_SELF_VERIFY` → 409。动态：管理员与其他成员对 `resolved` Issue 验证均返回 `409 ISSUE_SELF_VERIFY`，消息却是“只有验证人、提出人或测试负责人可以验证”。

**影响**：契约 §12 要求“越权 403”；MCP 的 `verify_issue` 会把权限失败误映射为状态冲突，Agent 可能重试或误判并发。**建议**：verify 仅在 `facts.isOwner` 时给 `ISSUE_SELF_VERIFY/409`，其余禁止一律 403 `ISSUE_FORBIDDEN`。

### I2　证据 20MB 上限不可达，13MB 即 413

- 证据配置单条 20MB（`server/p15-migration.js:37`，`issueEvidenceMaxBytes=20971520`）。
- 但全局 `express.json({ limit: '16mb' })`（`server/index.js:467`），base64 膨胀 4/3。
- 动态：11MB → 201；13MB → **413 `{"message":"request entity too large"}`**；20MB → 413。有效原始上限约 11.9MB。

**影响**：契约 §3.4 的 20MB 无法兑现，且错误不是 `ISSUE_EVIDENCE_TOO_LARGE`，前端无法给出正确提示。**建议**：证据路由单独挂更大的 body 限制（≥28MB），或改 multipart/流式；至少把 413 映射为 `ISSUE_EVIDENCE_TOO_LARGE`。

### I3　P1.5 配置项无法通过 API 修改，`imWebhookSecret` 未种子

`updateConfig` 只接受 `DEFAULT_CONFIG` 内的键（`server/work-progress.js:68-72`），而 `DEFAULT_CONFIG`（`server/work-progress.js:12-47`）没有 `issueSla*`、`issueEvidence*`、`imWebhookSecret`。

动态（admin）：
- `PUT /api/config {issueSlaP1ResolveMinutes:600}` → **400 未知配置项**
- `PUT /api/config {issueSlaP0Calendar:'24x7'}` → **400 未知配置项**
- `PUT /api/config {imWebhookSecret:'s3cret'}` → **400 未知配置项**

**影响**：契约 §5（可配置 P0 日历/阈值）、§11（证据限制）、§6.2（HMAC 密钥）只能直接改库；`imWebhookSecret` 连迁移都不种子，签名功能实际不可启用（手工插库后签名验证通过，说明实现本身正确）。**建议**：把 P1.5 键加入 `DEFAULT_CONFIG`（或提供独立配置白名单），并种子空密钥。

### I4　负责人评论不计入首次响应，响应 SLA 会误报逾期

契约 §5.1：响应时钟“创建 → 首次 `start`/负责人评论/`resolve`，取最早”。实现只在 `start`/`resolve` 写 `firstResponseAt`（`server/issue-service.js:466,473`）；备注接口（`server/index.js:9302-9362`）未更新 `firstResponseAt`。

**影响**：负责人在 SLA 内回复但未点“开始”，仍会触发响应逾期提醒与升级，口径失真。**建议**：备注落库后若 `issue.owner === req.actorName && !firstResponseAt`，补写并重算 `slaStatus`。

### I5　管理员/`issue:reopen` 对 `resolved/verified` 重开无效（与交付说明冲突）

`server/issue-service.js:216-236`：`issue:reopen`/admin 的直通分支只对 `closed` 生效；`resolved/verified` 只认 verifier/reporter/test_lead。

动态：管理员对 `verified` 执行 reopen → **403 `ISSUE_FORBIDDEN`**；对 `closed` 执行 reopen → 200（不限窗口，符合契约）。

**影响**：
- 契约 §3.2 矩阵确实只在 `closed` 行写“管理员不限”，`resolved/verified` 行只列三种身份；
- 但契约 §9 权限表写 `issue:reopen` 用途“重开”、管理员不限，`changes-p15.md §3` 矩阵明确写 `resolved/verified → issue:reopen`。
- 结果：`issue:reopen` 权限码对 `resolved/verified` 是死权限，管理员无法介入未关闭问题（与 B1 叠加）。

**建议**：二选一并同步文档——(a) `resolved/verified` 允许 `issue:reopen`/管理员；(b) 修改 §9 与交付说明，明确仅 `closed` 可管理员重开。

---

## 5. 次要

| # | 问题 | 位置 | 说明/建议 |
| --- | --- | --- | --- |
| N1 | PATCH 兼容映射：`resolved → in_progress` 被映射为 `reopen` | `server/index.js:7646-7653` | 无 `reason` 时 400，带 `reason` 时返回 `reopened` 而非 `in_progress`；建议非法/未定义方向直接 409，不做隐式映射 |
| N2 | 证据在 resolve 后仍可由上传人软删 | `server/issue-service.js:728-747` | 实测 P0 resolve 后删除成功、`evidenceCount=0`，强制证据可被事后抹除（仅审计留元数据）；建议 resolve 后锁定，删除需管理员 |
| N3 | 证据只校验扩展名，不校验 magic bytes；下载无 Issue 级可见性 | `server/issue-service.js:632-640`、`server/index.js:3291-3300` | 下载走 `res.download`（attachment）风险可控；建议补文件头校验，并在下载前按 `storedName` 反查 Issue 做可见性校验 |
| N4 | IM 重试节奏与契约不一致 | `server/notification-service.js:11-12,75-85,202-238` | 首次立即投递即计 attempts=1，之后 5m/15m，共 3 次；契约要求 1m/5m/15m 三次重试（共 4 次）。实测序列 `failed/1 → failed/2 → dead/3` |
| N5 | 死信不通知管理员 | `server/notification-service.js:93-118` | 只写 `notification.dead_letter` 活动事件；契约 §6.2 要求“dead + 管理员通知”。查询/重发已有系统管理端接口 |
| N6 | 通知模板 key 与实际 kind 不一致 | `server/p15-migration.js:52-116` vs `issue-service.js` 的 `issue_status_changed` 等 | `notify()` 不读模板，标题/正文硬编码，模板自定义无实际效果；建议统一 key 或让模板参与渲染 |
| N7 | SLA summary 口径偏差 | `server/issue-service.js:834-843` | `response.breached = responseBreached + resolveBreached`，把解决逾期混入响应逾期；`rate` 只按活跃数计算；建议分开统计 |
| N8 | 工作台逾期不识别响应 SLA | `server/workbench-adapters.js:300-310` | `overdueDays` 只按 `dueDate || resolveDueAt`，响应已逾期但解决未到期时不计逾期，与 §7 `isOverdue` 不完全一致 |
| N9 | 迁移每次启动重写 `p1.5.backfill` 时间戳 | `server/p15-migration.js:352` | 内容仅数量、不含匹配失败名单；其余键与模板稳定。建议 only-if-changed 或另存首次回填报告 |
| N10 | 看板/项目卡读存储 `slaStatus`，列表/详情读实时 `slaView` | `server/board-service.js:194,599` vs `server/index.js:697` | 扫描间隔 10 分钟，短时会出现看板与列表 SLA 口径不一致；P0 管理员升级需 2 工作日（契约“P0 逾期立即升级”可解读为同时升级） |
| N11 | `closed` 重开额外允许 verifier | `server/issue-service.js:220-232` | 契约 `closed` 行只列提出人/test_lead；实测 verifier 可重开，属放宽，建议确认 |
| N12 | 幂等判断先于权限校验 | `server/issue-service.js:409-417` | 任意登录用户对已 `verified` 的 Issue 调 verify 得 200 `applied=false`（无写入但绕过权限语义）；建议先鉴权再幂等 |
| N13 | PATCH 改派不写 `issue.assigned` 活动、无 `systemAuditLogs` | `server/index.js:7908-7921,7970-7996` | 只写 `issueEvents` + `issue.updated`；契约 §10 期望 `issue.assigned`，建议补齐 |

---

## 6. 偏差 1–10 判定

| # | 偏差 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | 证据仅 JSON base64 | ✅ 接受 | 契约允许二选一；但必须同时修 I2（16MB body 限制），否则 20MB 承诺落空 |
| 2 | `evidenceIds` 未用于创建 | ✅ 接受 | 创建时确无证据；建议后续把 resolve 关联的证据 ID 持久化，增强可追溯 |
| 3 | 邮件仅登记模板 | ✅ 接受 | 明确 `enabled=0`、通道 `ready=false`，不伪造成功，符合 D8 |
| 4 | P0 默认工作日、P3=3780 | ✅ 接受 | 与已确认口径一致；可配置能力受 I3 限制，需先修 |
| 5 | 重开不考核响应 SLA | ✅ 接受 | 与 D5 一致，动态验证 `responseDueAt=null` |
| 6 | 工作台仅“验证人+resolved”可完成验证 | ✅ 接受 | 契约 §7 P4 动作矩阵明确如此；需配合 B1 修 `canVerify` |
| 7 | 看板沿用 `open` 键但语义改为活跃 | ✅ 接受 | 定义已在 `active` 同步；需前端文案/图例同步（UI 评审另列） |
| 8 | 自动关闭按 3×9 工作小时 | ✅ 接受 | 与“3 个工作日”一致，实测按工作日累计 |
| 9 | `test/p1.test.mjs` 断言收敛到 `p1.*` | ✅ 接受 | 仅测试断言，避免 `p1%` 误匹配 `p1.5.*`；无业务改动 |
| 10 | 不做 MCP/工作区 | ✅ 接受 | 明确边界；本报告结论即面向 MCP 前置 |

---

## 7. 计数口径对账

| 消费方 | 活跃 | 待验证 | 已验证待关闭 | 逾期 | 结论 |
| --- | --- | --- | --- | --- | --- |
| `GET /api/issues` counts | `open+in_progress+reopened` | `resolved` | `verified` | `isIssueOverdue`（dueDate 或 SLA） | ✅ 同源；counts 分母是“可见范围”，不受 projectId 等过滤影响 |
| 部门看板 | 同左 | `resolved` | `verified` | `dueDate<today` 或存储 `slaStatus='breached'` | ✅ 定义一致；存储值最多滞后 10 分钟（N10） |
| 项目卡 `project-summary` | 同左 | `resolved` | `verified` | 同看板 | ✅ |
| 周报 | 结转 `open+in_progress+reopened` | 结转 `resolved` | 验证/关闭分别记账 | — | ✅ `resolved` 不再等同已关闭 |
| 工作台 | 负责人看活跃 | 验证人看 `resolved` | 提出人看 `verified` | 仅按目标日（N8） | ⚠️ 定义基本一致，逾期口径缺 SLA |
| 项目状态机/健康度 | 阻塞 Issue 计活跃（含 reopened） | — | — | — | ✅ |

动态对账：`status=pendingVerify` 只返回 `resolved` 且数量等于 `counts.pendingVerify`；项目 4 的 `active/pendingVerify/verified` 与库内一致；部门看板正常返回 `pendingVerify` 与项目卡。

---

## 8. 迁移、回滚、开关与审计

- **迁移**：`p15-migration.js` 在 `BEGIN IMMEDIATE` 中执行（`server/db.js:3294-3314`），失败整体回滚并拒绝启动；启动前仍有备份与备份可用性校验。
- **schemaMeta**：`p1.5.issue=2026.12.p1.5`、`p1.5.sla`、`p1.5.notify`、`p1.5.backfill` 四项齐备；`p1.5.backfill` 每次启动重写（N9）。
- **回填**：验证人、`ownerId/verifierId`、SLA 截止、`closedAt`、证据计数可重复执行；报告只有数量，没有“匹配不到名单”，排障信息不足。
- **权限**：`issue:view/verify/close/reopen` 入目录；admin/teamManager/tester 拿到 verify/close/reopen，developer/guest 只加 view，实测角色权限串符合预期。
- **回滚**：`scripts/rollback-p15.mjs` 读 `schemaMeta.p1.5.*`，导出 `data/exports/p15-rollback-*.json`，写 `data/p15-flags.json` 关闭四开关；实测导出文件生成、开关落盘、重启后 transition 404、旧 PATCH 仍可用。
- **开关**：四个开关均实测生效，关闭只影响入口/调度，不删数据。
- **审计**：状态动作写 `issueEvents + systemAuditLogs + activityEvents`；SLA 扫描写 `sla_remind` 事件与 `issue.sla_*` 活动；证据增删有审计；自动关闭写 `issue_autoclose`。改派缺 `issue.assigned`（N13）。

---

## 9. 进入 MCP 的前置

P1.5 后端已具备可被 Agent 调用的稳定主流程，但 MCP 会直接暴露 `verify_issue`/`update_issue`，建议按以下顺序收口后再复评：

1. **B1**（必须）：修验证人回退与 `ISSUE_NO_VERIFIER`，或允许 `resolved` 兜底关闭；同时修工作台 `canVerify`。
2. **I1**（必须）：越权验证返回 403，避免 MCP 把权限失败映射为状态冲突。
3. **I2 + I3**（强烈建议同批）：证据上限与配置可写，否则 MCP/运维无法按契约调整 SLA 与上传大证据。
4. **I4/I5**：SLA 首次响应口径、重开权限矩阵与契约二选一对齐。
5. MCP 专项：`expectedStatus` 必传（建议工具层默认带当前状态）、IM/邮件结果不承诺“已送达”、审计带 `mcpToolCalls` 身份与令牌（后续 MCP 阶段验收）。

---

## 10. 复评建议

修复后只需复验：B1 的默认创建→resolve→verify→close 全链路、I1 的 403 语义、I2 的 13MB/20MB 证据、I3 的 `PUT /api/config` 三个键、I4 的负责人评论停止响应时钟、I5 的 `resolved/verified` 管理员重开；其余次要项可列入 P1.5 补丁或 MCP 阶段一并处理。

**最终结论：需先修（修完 B1、I1 后复评；I2–I5 建议同批）。**
