# P1.5 问题闭环增强 — 后端复评（Round 2）

> 复评日期：2026-12-17　对象：`pms-p15.patch`（32 文件 / 229,432 B / SHA-256 `47a63d08…65c39051`，基线 `10b32a8`）
> 全量：`pms-p3-p15-full.patch`（105 文件 / SHA-256 `7f0ec402…648c6a33`）　契约：`pms-p1.5-contract.md`
> 方式：静态走查 + 在 `10b32a8` 上应用补丁后的动态接口验证（独立数据目录、session 鉴权、SLA 扫描 1s、发件箱扫描 800ms）。本轮**未改任何业务代码**。

## 0. 结论

**可进 MCP。**

Round 1 的 1 项阻塞（B1）与 5 项重要问题在上轮指定的 6 个复核点上**全部关闭**，并有动态证据：

| 复核项 | 结论 | 动态证据 |
| --- | --- | --- |
| 1. B1 默认验证人 | 通过（创建路径） | 无 test_lead 且 reporter=owner → `400 ISSUE_NO_VERIFIER`；加 test_lead 后默认验证人=顾行；管理员重开 resolved/verified 均 200 |
| 2. verify 越权 / 自证 | 通过 | 项目负责人/负责人（非验证人）/普通成员 → `403 ISSUE_FORBIDDEN`；负责人=验证人 → `409 ISSUE_SELF_VERIFY` |
| 3. 证据 20MB / 413 | 通过 | 20MB → 201 且 SHA-256 64 位；20MB+1 → `413 ISSUE_EVIDENCE_TOO_LARGE`；`.exe` → 400 |
| 4. 配置键 / `imWebhookSecret` | 通过 | 4 个键 `PUT /api/config` 200 并即时生效（P0 响应截止实测 45 分钟）；种子密钥可读；非管理员 403 |
| 5. 负责人评论首次响应 | 通过 | 评论前 `firstResponseAt=null`，评论后落时间并写 `issueEvents` |
| 6. resolve 权限 / teamManager / 看板 | 通过 | 非负责人与项目负责人 resolve 403、test_lead 200；teamManager 读 200、写权限位 false、reopen/改信息 403；看板 `open` 仅 `status='open'`、`active` 含 reopened |

遗留 1 项**重要**（历史数据回填可产出「验证人=负责人」，属迁移数据边界，管理员可改派恢复，不阻塞 MCP）与 13 项次要（IM 重试节奏、死信管理员通知、SLA 汇总口径、回滚开关未覆盖创建路径等），详见 §4。

---

## 1. 材料校验与复现

| 项 | 结果 |
| --- | --- |
| `pms-p15.patch` SHA-256 | `47a63d08928cc043adfe35097a10c1cee8b42b8858388ba4cb3f662165c39051` ✅ |
| `pms-p3-p15-full.patch` SHA-256 | `7f0ec402d0b9dba422e95394c12c8d33d776ce0e0055742a30138622648c6a33` ✅（105 段，含增量全部 32 文件） |
| `p15-test-output.txt` SHA-256 | `27681a744e36f154b4a7fdbd24700b20b74705e8e6d46870f138c2b1f651e7e1` ✅ |
| 应用 | 干净克隆 `10b32a8` → `git apply --check` 通过 → 32/32 落地；`npm ci` 成功 |
| 测试复跑 | `node --test --test-concurrency=1 test/*.test.mjs`：`# tests 167 / # pass 166 / # fail 0 / # skipped 1`，与交付一致（跳过项为既有 P2 占位） |
| 动态环境 | Node v22.23.4、TZ Asia/Shanghai、全新 `PMS_DATA_DIR`、`PMS_AUTH_MODE=session`、`PMS_INITIAL_PASSWORD_MODE=random`、`PMS_ISSUE_SLA_SCAN_MS=1000`、`PMS_NOTIFY_SCAN_MS=800` |

动态断言共 **70 项，全部通过**（脚本在临时目录，未入库）；另做 1 组历史数据回填复现（见 §4 I1）。

---

## 2. 六项复核（逐条）

### 2.1 B1 默认验证人与管理员重开

- 解析链已全程排除负责人：`server/issue-service.js:139-169`；reporter 分支显式要求 `reporter !== owner`，无可用人抛 `400 ISSUE_NO_VERIFIER`。
- 动态：项目无 `test_lead`、以负责人身份提报且不传 owner → `400 ISSUE_NO_VERIFIER`；`POST /api/projects/:id/members {role:'test_lead'}` 后重建 → 201，`verifier=顾行`。
- `server/issue-service.js:236-256`：管理员对 `resolved/verified` 重开直接放行；`issue:reopen` 持有人在非 `closed` 状态同样放行；`closed` 仍受 30 天窗口（管理员不限）。
- 动态：resolved → 管理员 reopen 200（reopened）；verified → 管理员 reopen 200（reopened）。
- 仍保留：`close` 的 `from` 不含 `resolved`（`server/issue-service.js:60`），与契约 §3.2 一致；因此历史数据一旦停在 `resolved` 且无人可验证，仍无 close 出口（见 §4 I1）。

### 2.2 verify 越权与自证

`server/issue-service.js:208-226` 区分了两种“负责人不可验证”：

- `owner === verifier` → `ISSUE_SELF_VERIFY`（409）；
- 负责人但非验证人 → `ISSUE_FORBIDDEN`（403）；其他非验证人/非提出人/非 test_lead 一律 403。

动态：项目负责人周扬 403、负责人陈晨（非验证人）403、普通成员吴畏 403、验证人顾行 200；显式把验证人设为负责人后 verify → 409 `ISSUE_SELF_VERIFY`；管理员改派验证人后 200。错误码映射见 `:445-449`，verify 不再误用 SELF。

### 2.3 证据 20MB 与 413 业务码

- 路由级解析器先于全局 16MB 生效：`server/index.js:467-475`（`POST /api/issues/:id/evidences` 使用 64MB JSON）。
- 业务上限 20MB、超限 413：`server/issue-service.js:672-677`。

动态：20MB → 201（`sizeBytes=20971520`，SHA-256 64 位）；20MB+1 → 413 且 `code=ISSUE_EVIDENCE_TOO_LARGE`；`.exe` → 400 `ISSUE_EVIDENCE_TYPE`；非上传人删除 403、上传人删除 200。

### 2.4 配置键与 `imWebhookSecret`

- 19 个 P1.5 键已并入 `DEFAULT_CONFIG`（`server/work-progress.js:48-68`），`updateConfig` 白名单随之放行（`:90-103`）；迁移种子 `imWebhookSecret`（`server/p15-migration.js:41`）。
- 动态（admin）：`PUT /api/config` 一次提交 `issueSlaP0ResponseMinutes=45 / issueSlaP1ResolveMinutes=600 / issueSlaP0Calendar=24x7 / imWebhookSecret=s3cret` → 200；随后创建 P0 Issue，`responseDueAt-createdAt=45.0 分钟`（配置真实生效）；非管理员 PUT → 403。
- 配置为请求级快照（`server/db.js:2352-2375`），PUT 后下一请求即生效，无需重启。

### 2.5 负责人评论计首次响应

- `server/index.js:9390-9401`：`issue.owner === actor && !firstResponseAt` 时写 `firstResponseAt` 并补 `issueEvents(field=firstResponseAt)`。
- 动态：评论前 `firstResponseAt=null` → 评论 201 → 详情 `firstResponseAt=2026-12-17T08:06:13.119Z`，事件 1 条。
- 说明：该写入不更新存储列 `slaStatus`，但列表/详情用实时 `slaView`，看板用扫描列，最多滞后一个扫描周期（见 §4 N5）。

### 2.6 resolve 权限、teamManager 只读、看板 open/active

- resolve 收紧为负责人 / test_lead / 管理员，移除 `issue:update` 旁路：`server/issue-service.js:204-207`。
- teamManager：内置角色仅 `issue:view`（`server/rbac.js:204-235`），迁移再撤销 `issue:update/verify/close/reopen`（`server/p15-migration.js:384-387`）。
- 看板：`open` 只统计 `status='open'`，新增 `active`、`pendingVerify`、`verified`、`breached`（`server/board-service.js:188-205` 汇总、`:596-614` 下钻）。

动态：

- resolve：普通成员 403、项目负责人（非 test_lead）403、test_lead 200。
- teamManager：详情 200；`permissions['issue:update']=false`；reopen 403；改标题 403；创建 Issue 201（见 §4 N9）。
- 看板钻取：`open=2`（仅 open）、`active=2`、`pendingVerify=1`、`verified=2`，与 SQL 逐状态计数一致；列表 `counts`：`active=open+in_progress+reopened`、`pendingVerify=resolved`、`verifiedPendingClose=verified`。

---

## 3. 回归抽查（确认上轮已通过项未退化）

| 域 | 动态结果 |
| --- | --- |
| 并发/幂等 | `expectedStatus` 不符 → 409 `ISSUE_STATUS_CONFLICT`；重复动作 → 200 `applied=false`，不重复写事件 |
| 旧 PATCH 映射 | `status=resolved` → 200 resolved；`status=in_progress`（从 resolved）→ 200，实际落 `reopened`（见 §4 N1） |
| 证据 | 类型/大小/数量/SHA/软删权限均按契约；P0/P1 无证据 resolve → 409 `ISSUE_EVIDENCE_REQUIRED`（全量用例覆盖） |
| SLA 扫描 | 截止置为 1 小时前 → 1s 内落库 `breached`，详情实时 `breached`；`issueSlaReminders` 生成 breach 级记录；站内提醒 18 条后再次扫描不增长（同日去重） |
| 自动关闭 | `verified` 且 verifiedAt=8 天前 → 自动 `closed`、`closedBy=系统`、`closeReason=fixed` |
| IM | 本地 webhook 收到 `{"app":"pms","event":"issue_verified","issue":{…}}`；`X-PMS-Signature` 与 body 的 HMAC-SHA256 完全匹配；outbox `sent/attempts=1` |
| 死信 | webhook 返回 500 连续失败 → `dead/attempts=3`，写 `notification.dead_letter` 活动事件 |
| 迁移幂等 | 二次启动模板/角色/配置不重复；`p1.5.issue/sla/notify` 稳定；`p1.5.backfill` 每次启动重写时间戳（§4 N7） |
| 开关 | 全量用例覆盖 `PMS_P15_ISSUE=0`（transition 404）、SLA=0、IM=0、AUTOCLOSE=0；回滚脚本导出正常 |

---

## 4. 遗留问题

### 重要（1）

**I1　迁移回填仍可能产生「验证人=负责人」，历史 `resolved` 无 close 出口**

- 回填链 `server/p15-migration.js:317-323`：`test_lead（排除 owner）→ reporter`，**reporter 分支未排除 owner**；当项目无 test_lead 且 reporter=owner 时，回填结果 `verifier=owner`。
- 动态（历史数据模拟：项目无 test_lead，插入 `status=resolved`、owner=reporter=陈晨、verifier 空后重启）：

```text
迁移回填 verifier => {"verifier":"陈晨","verifierId":1,"status":"resolved"}
提出人 close resolved      => 409 ISSUE_STATUS_CONFLICT
负责人(=回填验证人) verify  => 409 ISSUE_SELF_VERIFY
管理员 close resolved      => 409 ISSUE_STATUS_CONFLICT
管理员 reopen resolved     => 200 reopened
管理员改派验证人(顾行)      => 200
改派后验证                 => 200 verified
```

- 影响：升级前已存在的 `resolved` Issue 仍会“卡住”，但**不再是死锁**——管理员可 `reopen` → 改派验证人 → 验证；或直接改派验证人。相比 Round 1 的 B1（连管理员都无出口）已实质缓解。
- 与契约：§11.1 回填顺序本身写的是 `test_lead → reporter`，与 §4「负责人不能被自动选为验证人」冲突；§4 另要求「resolve 时若 owner=verifier，提示改派验证人」，当前 `resolve` 未做该校验（`server/issue-service.js:489-494`），显式把验证人指派为负责人时同样可制造 `resolved` 卡点（动态 2b 已复现，靠管理员改派恢复）。
- 建议（MCP 前或随 MCP 一并处理，不阻塞）：
  1. 回填与 `resolveVerifier` 的 reporter 分支统一排除 owner；无可用人时留空并在 `p1.5.backfill` 报告 `unresolved` 名单；
  2. 或允许提出人/管理员 `close` `resolved`（需同步契约 §3.2）；
  3. `resolve` 增加 `owner===verifier` 的提示/阻断（契约 §4 原文）。

### 次要（13）

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| N1 | `PATCH status=in_progress`（从 resolved）映射为 `reopen`，返回 `reopened` | `server/index.js:7650-7676` | 动态实测落 `reopened`；建议未定义方向直接 409，不做隐式映射 |
| N2 | 证据在 verify/resolve 后仍可由上传人删除 | `server/issue-service.js:748-767` | 动态：verified Issue 删除成功、`evidenceCount=0`；建议 verified 后锁定，删除需管理员 |
| N3 | 证据下载无 Issue 级可见性；仅扩展名校验 | `server/index.js:3300-3308`、`server/issue-service.js:650-660` | `/api/uploads/:filename` 仅需登录；建议按 `storedName` 反查 Issue 后走 `assertIssueVisible`，并补 magic bytes |
| N4 | IM 重试节奏与契约不一致 | `server/notification-service.js:11-12,214-233` | 首次立即投递，失败后间隔 5/15 分钟，共 3 次；契约要求 1/5/15 分钟重试共 4 次 |
| N5 | 死信不通知管理员 | `server/notification-service.js:93-118` | 只写 `notification.dead_letter` 活动事件；契约 §6.2 要求 dead + 管理员通知（动态查通知表无对应记录） |
| N6 | SLA 汇总把解决逾期混入响应逾期 | `server/issue-service.js:854-858` | `response.breached = responseBreached + resolveBreached`；`rate` 仅按活跃数。MCP 若直接消费该汇总会口径失真 |
| N7 | `p1.5.backfill` 每次启动重写时间戳 | `server/p15-migration.js:372` | 动态确认值变化；建议 only-if-changed，避免迁移审计噪声 |
| N8 | 看板/项目卡读存储 `slaStatus`，列表/详情读实时 | `server/board-service.js:194,599` | 扫描间隔 10 分钟内可能不一致；建议看板也用 `slaView` 或缩短扫描 |
| N9 | teamManager 仍可创建 Issue | `server/rbac.js:219`；动态 201 | 与契约 D10“部门负责人只读”不一致，但 `changes-p15.md §1` 又写“保留 issue:view/create”，需拍板并统一文档 |
| N10 | `PMS_P15_ISSUE=0` 时创建仍强制验证人并写 SLA 列 | `server/index.js:7527-7533` | 创建路由未受开关保护；回滚后旧客户端可能因 `ISSUE_NO_VERIFIER` 无法建单，回滚不彻底 |
| N11 | `issue:verify` 权限码未参与判定 | `server/issue-service.js:196-261` | verify 只认身份（验证人/提出人/test_lead），权限码形同虚设；与契约 §9「验证人本人即使无 issue:verify 也可验证」可解释，但应删除或显式说明 |
| N12 | 幂等判断先于鉴权 | `server/issue-service.js:429-437` | 任意登录用户对已 `verified` Issue 调 verify 得 200 `applied=false`（无写入但绕过权限语义） |
| N13 | 升级阈值 `issueSlaEscalateDeptDays` 未被使用 | `server/issue-service.js:986` | 部门升级硬编码 540 分钟（P0 为 0）；配置键已种子但读取的是字面量。另 `scanNotificationOutbox` 的 `retried/dead` 计数恒为 0，可观测性偏弱 |

> 说明：N4/N5/N6/N7/N8 属 Round 1 已记录项，本轮确认仍未处理；不影响六态主流程与 MCP 工具封装，但 N5/N6 建议在 MCP 统计工具上线前修掉。

---

## 5. 交付说明中的偏差 1–7 判定

| # | 偏差 | 判定 | 说明 |
| --- | --- | --- | --- |
| 1 | 证据仅 JSON base64 | ✅ 接受 | 契约 §8.3 允许二选一；64MB 路由解析已使 20MB 可达 |
| 2 | 创建时 `evidenceIds` 未使用 | ✅ 接受 | 新 Issue 尚无证据，resolve 时关联即可 |
| 3 | 邮件只登记不投递 | ✅ 接受 | 契约 D8 明确“不伪造” |
| 4 | P0 默认工作日（可配 24x7）；P3 解决 3780 分钟 | ✅ 接受 | 与契约 §5.1 及已确认口径一致 |
| 5 | 工作台仅验证人 + resolved 可 `done=verify` | ✅ 接受 | 与契约 §7 增量一致；动态权限位正确 |
| 6 | 自动关闭按 3×9 工作小时 | ✅ 接受 | 契约写“3 个工作日”，按工作日口径实现正确 |
| 7 | 补丁基线以 P5 树重建校验 | ✅ 接受 | 本轮已在真实 `10b32a8` 上 `git apply` 32/32 通过，SHA 一致 |

---

## 6. 进 MCP 的前置建议

六态状态机、动作权限、`expectedStatus`、证据、SLA、通知与计数口径已具备被 MCP 工具复用的稳定性；`transitionIssue` 的 403/409 语义清晰，便于 `verify_issue` 等工具做错误映射。建议在 MCP 实现前对齐 4 点：

1. **令牌 scope 命名**：现网为 `issue:read` / `issue:write`（`server/mcp-auth.js:31,212`），而契约 §9 与 MCP 契约示例使用 `issues:verify` / `issues:write`。verify 目前是“身份优先”，scope 无法单独表达“可验证”，需新增 `issue:verify` scope 或在 MCP 契约中明确 verify 复用 `issue:write`。
2. **证据下载可见性**（N3）：MCP 若返回证据链接，必须先做 Issue 级可见性校验，避免仅凭 URL 越权取文件。
3. **SLA 汇总口径**（N6）：`sla_summary` 类工具上线前修正 `response.breached`，否则 Agent 会拿到自相矛盾的响应/解决逾期数。
4. **历史数据清理**（I1）：MCP 前跑一次数据体检脚本，列出 `verifier=owner` 或 `verifier` 为空且 `status in (resolved,verified)` 的 Issue，由管理员改派；同时给 `verify_issue` 返回可执行的 `hint`。

---

## 7. 动态断言清单（摘要）

- 验证人/状态机/权限：1a–1c、2a–2b、6a–6b 共 24 项
- 证据：3a–3d 共 7 项
- 配置：4a–4c 共 6 项
- 首次响应：5a–5d 共 4 项
- 看板/列表口径：7a–7b 共 7 项
- 并发/兼容：8a–8d 共 4 项
- SLA/自动关闭/回填：9a–9g 共 10 项
- IM/HMAC/死信：10a–10f 共 8 项

合计 70 项，`PASS 70 / FAIL 0`；另有历史数据回填复现 1 组（§4 I1）与全量用例 167 项复跑一致。
