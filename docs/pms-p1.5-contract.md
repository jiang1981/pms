# PMS P1.5 问题闭环增强契约

> 版本：v1（2026-12-17）。本轮只写契约，不改代码。
> 依赖：P0 会话/部门/`dataScope`；P1 `projectMembers`（含 `test_lead`）/通知/审计；P2d Issue 三列与 `activityEvents`。
> 目标：Issue 从“提报→处理→解决”补成“提报→处理→解决→验证→关闭/重开”的闭环；测试成员、SLA、证据、真实 IM 投递全部可执行。
> 边界：不改任务进度、验收、项目状态机；Issue 不直接改项目进度，只影响健康度、看板、周报与工作台计数。

---

## 0. 一页结论

- **六态状态机**：`open → in_progress → resolved → verified → closed`，任意非关闭态可 `reopened`；每个动作有明确角色与权限。
- **测试成员**：项目 `projectMembers.role='test_lead'` 负责验证与关闭；Issue 增 `verifier/verifierId`，默认取项目测试负责人，无则提出人。
- **证据与评论**：新增 `issueEvidences`（截图/日志/报告，限类型/大小/SHA-256）；评论继续用 `issueNotes`，支持 @ 与附件。
- **SLA**：按严重度定义响应/解决时限，工作日 09:00–18:00 计算；80% 预警、逾期升级、重开重置。
- **通知**：站内 + IM webhook 真实投递（重试/死信）；邮件模板登记为“待接入”，不伪造成功。
- **口径统一**：工作台、部门看板、周报共用“活跃 / 待验证 / 已验证待关闭 / 逾期”定义，不重复计数。
- **接口**：8 个新增/变更（4 新 + 4 改）；迁移只增列/增表，可回滚。

---

## 1. 现状与改造边界

| 现状 | 位置 | 问题 | P1.5 处理 |
| --- | --- | --- | --- |
| 四态 `open/in_progress/resolved/closed` | [index.js](../server/index.js#L274-L279) | 无 `verified`、无 `reopened`；解决即关闭 | 六态状态机 + 统一 transition |
| 状态通过 PATCH 任意写 | [index.js](../server/index.js#L5414-L5550) | 谁能改、从哪到哪无约束；可自审 | 动作表 + 角色校验 |
| 无验证人字段 | [db.js](../server/db.js#L209-L225) | 只有 owner/reporter；测试成员无落点 | `verifier/verifierId` |
| 无项目测试角色消费 | P1 `projectMembers.role` | `test_lead` 只存不用 | 验证/关闭/重开授权 |
| 证据仅备注附件 | [index.js](../server/index.js#L6417-L6500) | 附件与备注耦合；无 SHA-256/证据类型 | `issueEvidences` |
| 无 SLA | — | 只有手填 `dueDate`；无响应/解决时限 | SLA 字段 + 定时扫描 |
| IM 通道已有 webhook | [notification-service.js](../server/notification-service.js) | Issue 事件未全覆盖；无死信可观测 | 模板 + outbox 重试 |
| 工作台/看板/周报口径不一 | P2/P3/P4 | `open+in_progress`、`open`、`active` 各写一套 | 统一计数定义 |
| 现有 `isOverdue` 只看 dueDate | [index.js](../server/index.js#L310-L321) | 与 SLA 脱节 | `isOverdue = dueDate 过期 或 SLA breach` |

**不改**：Issue 编号、项目关联、备注/回复能力、@提及、附件上限（备注仍 5×10MB）；不把 Issue 做成审批流。

---

## 2. 核心决策

| # | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D1 | 六态状态机，动作统一走 `POST /:id/transition` | 权限与准入唯一，前端不拼 | 旧 PATCH 状态字段仅兼容一版 |
| D2 | 验证人默认项目 `test_lead`，无则提出人 | 测试提报、测试验证 | `verifier` 可改派 |
| D3 | 处理人不能验证自己的修复 | 防止自证 | owner=verifier 时回退 |
| D4 | `verified` 后 3 个工作日自动关闭 | 减少挂起 | 可配置/可重开 |
| D5 | 重开重置解决 SLA，响应 SLA 不再计 | 重开是新处理周期 | `reopenCount+1` |
| D6 | P0 也按工作日口径，可配置 24×7 | 与用户确认的“工作日口径”一致 | `issueSlaP0Calendar` |
| D7 | 证据与评论分离 | 证据用于验证，评论用于沟通 | 新表 |
| D8 | 邮件只登记、不投递；IM 必须真实送达 | 避免“假成功” | outbox 状态可见 |
| D9 | 计数唯一口径：活跃=open+in_progress+reopened | 工作台/看板/周报同源 | 见 §7 |
| D10 | 部门负责人只读 | 与 P2 看板一致 | 不改 Issue |

---

## 3. Issue 状态机

### 3.1 状态

| status | 文案 | 是否活跃 | 说明 |
| --- | --- | --- | --- |
| `open` | 待处理 | 是 | 新建/重开后待接单 |
| `in_progress` | 处理中 | 是 | 负责人已接单 |
| `resolved` | 已解决 | 否 | 待验证 |
| `verified` | 已验证 | 否 | 待关闭 |
| `closed` | 已关闭 | 否 | 终态 |
| `reopened` | 已重开 | 是 | 需重新处理 |

### 3.2 动作与权限

| 当前 | action | 目标 | 谁可以做 | 必填 |
| --- | --- | --- | --- | --- |
| `open` | `start` | `in_progress` | 负责人、`test_lead`、`issue:update` | — |
| `open` | `close` | `closed` | 提出人、`test_lead`、管理员 | `closeReason` |
| `reopened` | `start` | `in_progress` | 负责人、`test_lead` | — |
| `reopened` | `close` | `closed` | 提出人、`test_lead`、管理员 | `closeReason` |
| `in_progress` | `resolve` | `resolved` | 负责人、`test_lead` | `resolution`；P0/P1 需证据 |
| `in_progress` | `close` | `closed` | 提出人、`test_lead`、管理员 | `closeReason` |
| `resolved` | `verify` | `verified` | 验证人、提出人、`test_lead`；**不能是负责人** | 可选 `note` |
| `resolved` | `reopen` | `reopened` | 验证人、提出人、`test_lead` | `reason` |
| `verified` | `close` | `closed` | 验证人、提出人、`test_lead`、项目负责人 | — |
| `verified` | `reopen` | `reopened` | 验证人、提出人、`test_lead`（30 天内） | `reason` |
| `closed` | `reopen` | `reopened` | 提出人、`test_lead`（30 天内）；管理员不限 | `reason` |
| 任意 | `assign`（走 PATCH） | 不变 | 提出人、`test_lead`、项目负责人 | `owner` |

规则：

- `close` 原因枚举：`fixed/duplicate/wontfix/invalid`；`verified→closed` 默认 `fixed`，可空。
- `resolve` 必须有 `resolution`；P0/P1 至少 1 条证据（截图/日志/报告），否则 409 `ISSUE_EVIDENCE_REQUIRED`。
- `verify` 必须由“非负责人”执行；负责人=验证人时，自动回退提出人；仍冲突则 `test_lead`；无可用人 → 409 `ISSUE_NO_VERIFIER`。
- `reopen` 后 `resolveDueAt` 按当前严重度重算，`reopenCount+1`，写事件；响应 SLA 不再考核。
- `closed` 重开窗口 30 天；超期仅管理员；重开必须原因。
- 旧 PATCH 的 `status` 字段保留一版：映射到对应动作；非法迁移 409 `ISSUE_STATUS_CONFLICT`，提示用 transition。

### 3.3 字段

`issues` 增：

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `ownerId` | INTEGER NULL | 负责人 `systemUsers.id`，按姓名匹配 |
| `verifier` | TEXT | 验证人姓名；默认项目 `test_lead`，无则 reporter |
| `verifierId` | INTEGER NULL | 验证人 ID |
| `verifiedAt` / `verifiedBy` | TEXT | 验证时间/人 |
| `closedAt` / `closedBy` | TEXT | 关闭时间/人 |
| `closeReason` | TEXT | `fixed/duplicate/wontfix/invalid` |
| `reopenedAt` / `reopenedBy` | TEXT | 最近重开 |
| `reopenCount` | INTEGER | 0 |
| `responseDueAt` / `resolveDueAt` | TEXT | SLA 截止 |
| `firstResponseAt` | TEXT | 首次响应 |
| `slaStatus` | TEXT | `ok/at_risk/breached/paused` |
| `slaPausedAt` | TEXT | 非活跃状态暂停 |
| `lastSlaRemindAt` | TEXT | 提醒去重 |
| `evidenceCount` | INTEGER | 0 |

P2d 三列（`requirementId/taskId/softwareVersionId`）已存在则复用；不存在由本迁移幂等补列。

### 3.4 `issueEvidences`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `issueId` | INTEGER | FK CASCADE |
| `kind` | TEXT | `screenshot/log/report/other` |
| `fileName` | TEXT | 原文件名，净化 |
| `storedName` | TEXT | 附件区文件名 |
| `mimeType` | TEXT | — |
| `sizeBytes` | INTEGER | ≤20MB |
| `sha256` | TEXT | 服务端计算 |
| `note` | TEXT | ≤200 |
| `uploadedBy` / `createdAt` | TEXT | — |
| `status` | TEXT | `active/deleted` |

索引 `idx_issue_evidences_issue (issueId, createdAt DESC)`、`idx_issue_evidences_sha (sha256)`。

限制：单 Issue 最多 10 条、每条 ≤20MB、总 ≤100MB；仅 `md/txt/log/pdf/png/jpg/jpeg`；可执行文件/脚本/压缩包/SVG 拒绝（压缩日志需管理员开启 `issueEvidenceAllowArchive=1` 后再评估）。

---

## 4. 项目测试成员与验证人

- `projectMembers.role='test_lead'` 为项目测试负责人，可有多个。
- `verifier` 解析顺序：
  1. 创建时显式指定且是项目成员；
  2. 项目 `test_lead` 中第一个启用用户；
  3. 提出人（reporter）；
  4. 项目负责人（仅当提出人不可用）。
- 验证权限：`verifier` 本人、reporter、任一 `test_lead`；仍需 `issue:verify` 或项目成员身份。
- 负责人不能被自动选为验证人；`resolve` 时若 owner=verifier，提示改派验证人。
- 转派验证人：`PATCH /api/issues/:id {verifier}`，提出人/`test_lead`/项目负责人可操作；写事件。
- 测试成员离职：P1 离职交接把 `verifier` 转移给其他 `test_lead`；无则 reporter。

---

## 5. SLA

### 5.1 策略

| 严重度 | 响应 | 解决 |
| --- | --- | --- |
| P0 | 30 分钟 | 4 小时 |
| P1 | 2 小时 | 24 小时 |
| P2 | 8 小时 | 72 小时 |
| P3 | 24 小时 | 7 个工作日 |

- 工作日：周一–周五 09:00–18:00（Asia/Shanghai），法定节假日读 `workCalendarHolidays`。
- `issueSlaP0Calendar=workday|24x7`，默认 `workday`；P0 可单独切 24×7。
- 响应时钟：创建 → 首次 `start`/负责人评论/`resolve`，取最早；写入 `firstResponseAt`。
- 解决时钟：创建 → `resolved`；`resolved/verified/closed` 暂停；`reopen` 重置为新周期全量解决时限。
- `at_risk`：已用时间 ≥ 80% 时限；`breached`：超过截止且仍活跃。
- `dueDate` 仍为用户手填目标日；SLA 截止独立；`isOverdue = dueDate < today || slaStatus='breached'`。

### 5.2 计算与扫描

- 创建/严重度变更/重开时计算 `responseDueAt/resolveDueAt`。
- 每 10 分钟扫描活跃 Issue，更新 `slaStatus`；写 `issueEvents` 仅在状态变化时。
- 提醒：
  - 80%：提醒负责人 + 验证人；
  - 逾期：提醒负责人、提出人、`test_lead`、项目负责人；
  - 逾期 1 个工作日：升级部门负责人；
  - 逾期 2 个工作日：抄送 `system:audit` 管理员；
  - P0 逾期立即升级。
- 去重：同一 Issue + 级别 + 日期最多 1 次；`lastSlaRemindAt`。
- 暂停：`resolved/verified/closed` 不再提醒；重开恢复。

---

## 6. 通知

### 6.1 事件与模板

| 模板 key | 触发 | 收件人 |
| --- | --- | --- |
| `issue.assigned` | 新建/改派 | 负责人 |
| `issue.status_changed` | start/resolve/verify/close/reopen | reporter、owner、verifier |
| `issue.commented` | 评论/@ | 被 @ 人 + owner |
| `issue.evidence_added` | 证据上传 | verifier、owner |
| `issue.sla_at_risk` | 80% | owner、verifier |
| `issue.sla_breach` | 逾期 | owner、reporter、test_lead、项目负责人 |
| `issue.sla_escalated` | 1/2 工作日 | 部门负责人/管理员 |
| `issue.verified` | 验证通过 | reporter、owner |
| `issue.reopened` | 重开 | owner、verifier、test_lead |

### 6.2 投递

- 站内：`notifications` 落库，必达。
- IM：`notificationOutbox` 异步 POST `imWebhookUrl`；JSON：
  ```json
  {"app":"pms","event":"issue.sla_breach","text":"...","issue":{"id":88,"code":"ISS-2026-088","title":"登录超时","severity":"P1","status":"in_progress","url":"/issues/88"}}
  ```
- 重试 3 次（1m/5m/15m）；仍失败置 `dead` + 管理员通知；可查询死信。
- 可选 HMAC：`X-PMS-Signature: sha256=<hmac>`，密钥 `imWebhookSecret`。
- 邮件：模板 `channel=email`、`enabled=0`，状态 `pending_integration`；页面显示“邮件待接入”，不写“已发送”。
- 偏好：沿用 P1 `notificationPreferences`；SLA 升级不受静默时段影响（安全类必达）。

---

## 7. 计数口径（工作台 / 看板 / 周报）

| 指标 | 定义 | 消费方 |
| --- | --- | --- |
| 活跃 Issue | `status ∈ {open,in_progress,reopened}` | 工作台、看板、周报结转 |
| 待验证 | `status='resolved'` | 验证人工作台、看板 |
| 已验证待关闭 | `status='verified'` | 看板、周报 |
| 逾期 | `isOverdue`（dueDate 或 SLA） | 看板、周报、工作台 |
| P0/P1 活跃 | 活跃且 `severity∈{P0,P1}` | 看板、周报 |
| 本期新增/解决/验证/关闭/重开 | 按事件时间 | 周报 |

- 工作台 `issue` 来源：
  - 负责人：活跃 Issue；
  - 验证人：`resolved` 待验证；
  - 提出人：`verified` 待关闭（可关闭）。
  - P4 动作矩阵增量：`issue` 在 `resolved` 且我是验证人时允许 `done=verify`；其余仍只跳转。
- 部门看板 M7 增量：`open` 改为“活跃”，新增 `pendingVerify/verified/breached`；不重复计 `resolved`。
- 周报 `issues` 段：本期新增/解决/验证/关闭/重开 + 结转活跃/待验证；不把 `resolved` 算“已关闭”。

---

## 8. 接口

### 8.1 新增/变更（8）

| # | 方法/路径 | 类型 | 说明 |
| --- | --- | --- | --- |
| I1 | `GET /api/issues` | 变更 | 增 `verified/reopened`、`verifier`、`slaStatus`、`departmentId`、`overdue` 过滤；counts 按 §7 |
| I2 | `GET /api/issues/:id` | 变更 | 返回证据、SLA、验证人、可执行 actions、链路 |
| I3 | `POST /api/issues` | 变更 | 增 `verifier`、三列关联、证据 ID；默认验证人 |
| I4 | `PATCH /api/issues/:id` | 变更 | 信息/负责人/验证人；`status` 仅兼容映射 |
| I5 | `POST /api/issues/:id/transition` | 新增 | 统一 `start/resolve/verify/close/reopen` |
| I6 | `POST /api/issues/:id/evidences` | 新增 | 上传证据；multipart 或 base64 |
| I7 | `DELETE /api/issues/:id/evidences/:evidenceId` | 新增 | 软删；仅上传人/管理员 |
| I8 | `GET /api/issues/sla/summary` | 新增 | 按部门/项目/严重度统计响应/解决/逾期 |

### 8.2 transition

请求：

```json
{
  "action": "verify",
  "expectedStatus": "resolved",
  "note": "已在现场复现通过",
  "resolution": "",
  "closeReason": "",
  "evidenceIds": [12, 13]
}
```

响应：

```json
{
  "issue": { "id": 88, "status": "verified", "verifiedAt": "...", "slaStatus": "ok" },
  "applied": true,
  "effects": ["已通知提出人与负责人"],
  "actions": ["close", "reopen"]
}
```

- `expectedStatus` 不一致 → 409 `ISSUE_STATUS_CONFLICT`。
- 幂等：重复动作返回当前状态，不重复写事件。
- 所有动作写 `issueEvents` + `systemAuditLogs` + `activityEvents`。

### 8.3 证据

`POST /api/issues/:id/evidences`：

- `multipart/form-data`：`file`、`kind`、`note`；或 JSON `{fileName,data(base64),kind,note}`。
- 校验类型/大小/数量；计算 SHA-256；文件名净化；重复 SHA 可提示但允许。
- 响应 `201 {evidence}`；写 `issue.evidence_added`。
- 删除软删 `status='deleted'`，文件保留到 Issue 关闭后 180 天。

### 8.4 SLA summary

`GET /api/issues/sla/summary?departmentId=&projectId=&severity=`：

```json
{
  "counts": { "active": 18, "resolved": 4, "verified": 2, "breached": 3, "p0p1": 5 },
  "response": { "avgMinutes": 42, "breached": 2, "rate": 0.89 },
  "resolve": { "avgHours": 9.6, "breached": 3, "rate": 0.83 },
  "bySeverity": [{ "severity": "P0", "active": 2, "breached": 1 }],
  "topOverdue": [{ "id": 88, "code": "ISS-2026-088", "title": "登录超时", "owner": "顾行", "slaStatus": "breached" }]
}
```

---

## 9. 权限

| 权限码 | 用途 | 默认 |
| --- | --- | --- |
| `issue:view` | 查看 Issue（新增） | 有项目可见性的角色 |
| `issue:create` | 提报 | 现有 |
| `issue:update` | 接单/处理/改派 | 现有 |
| `issue:verify` | 验证通过/重开（验证人） | 测试负责人/提出人 |
| `issue:close` | 关闭（含 verified 关闭） | 测试负责人/提出人/项目负责人 |
| `issue:reopen` | 重开 | 提出人/测试负责人；管理员不限 |

- 部门负责人有 `issue:view` + `dataScope`，只读。
- 验证人本人即使无 `issue:verify` 也可验证（身份优先）；但 token scope 仍需 `issues:verify`。
- Agent 只能 `verify_issue`（见 MCP 契约），不能关闭/重开。

---

## 10. 审计与事件

| 动作 | issueEvents.action | activityEvents.type |
| --- | --- | --- |
| 创建 | `create` | `issue.created` |
| 接单 | `status` | `issue.started` |
| 解决 | `resolution` + `status` | `issue.resolved` |
| 验证 | `verify` | `issue.verified` |
| 关闭 | `close` | `issue.closed` |
| 重开 | `reopen` | `issue.reopened` |
| 改派 | `owner` | `issue.assigned` |
| 证据 | `evidence` | `issue.evidence_added` |
| SLA 预警/逾期 | `sla_remind/sla_breach` | `issue.sla_at_risk/sla_breach` |

- `systemAuditLogs`：`entityType='issue'`，带 before/after、requestId。
- 关闭/重开/验证必须留操作人、时间、原因。

---

## 11. 迁移与回滚

### 11.1 迁移

1. 备份 DB。
2. `issues` 增列（§3.3）；P2d 三列不存在则一并补。
3. 建 `issueEvidences` 与索引。
4. 回填：
   - `verifier`：项目 `test_lead` 第一人 → reporter；
   - `verifierId/ownerId`：按姓名匹配 `systemUsers`，匹配不到留空报告；
   - `responseDueAt/firstResponseAt/resolveDueAt`：按 `createdAt` 与严重度计算；
   - 现有 `resolved` 保持 `resolved`，不自动 `verified`；`closed` 保持；
   - `evidenceCount` 统计历史备注附件（可选，标记 `source='note_attachment'`）。
5. 角色补 `issue:view/verify/close/reopen`；测试负责人角色默认授予 verify/close。
6. 种子 9 个通知模板；IM webhook 若已配置立即生效。
7. 写 `schemaMeta.p1.5.issue=2026.12.p1.5`。
8. 失败整体回滚。

### 11.2 开关与回滚

| 开关 | 默认 | 0 时 |
| --- | --- | --- |
| `PMS_P15_ISSUE` | 1 | transition 404；保留旧 PATCH 四态 |
| `PMS_P15_SLA` | 1 | 不计算/不提醒；`slaStatus` 返回 `not_applicable` |
| `PMS_P15_IM` | 1 | 只站内；IM 队列不投递 |
| `PMS_P15_AUTOCLOSE` | 1 | verified 不自动关闭 |

- 回滚保留列/表/证据；`verified/reopened` 记录只读，旧 UI 映射为 `resolved/open` 展示。
- 回滚验收：旧四态流转可用；无 500；历史事件不丢。

---

## 12. 验收

- [ ] 六态全部合法迁移；非法迁移 409；旧 PATCH 映射正确。
- [ ] 负责人不能验证自己的修复；无验证人时回退/报错正确。
- [ ] P0/P1 resolve 无证据被拒；证据类型/大小/数量限制生效；SHA-256 正确。
- [ ] SLA 按工作日计算（含午休/节假日）；80%/逾期/升级提醒各 1 次；重开重置。
- [ ] IM webhook 真实收到；失败重试/死信可见；邮件显示“待接入”。
- [ ] 工作台/看板/周报计数逐项对账 0 差异；`resolved` 不计入已关闭。
- [ ] 部门负责人只读；越权 403。
- [ ] 迁移后历史 Issue 可打开；回滚开关可用。

---

## 13. 待拍板

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | P0 SLA 是否 24×7 | A 工作日；B 24×7 | **B**：P0 线上阻塞，按自然时钟更合理；默认可配 |
| Q2 | verified 自动关闭 | A 3 个工作日；B 手动；C 立即 | **A**：留重开窗口 |
| Q3 | 证据强制范围 | A P0/P1；B 全部；C 不强制 | **A** |
| Q4 | 验证人默认 | A 项目 test_lead；B 提出人；C 项目经理 | **A** |
| Q5 | 关闭权限 | A 提出人+test_lead+项目负责人；B 仅 test_lead | **A** |
| Q6 | 重开窗口 | A 30 天；B 永久；C 7 天 | **A** |
| Q7 | 逾期升级 | A 1 天部门、2 天管理员；B 仅管理员 | **A** |
| Q8 | 邮件通道 | A 保持待接入；B P1.5 接入 SMTP | **A**：按已确认边界 |
