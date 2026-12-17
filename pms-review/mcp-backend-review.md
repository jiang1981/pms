# MCP 工具扩展 — 后端评审

> 评审日期：2026-12-17　对象：`pms-mcp.patch`（16 文件 / 161,618 B / SHA-256 `56e56763…68e16194c`，基线 `10b32a8` + P1.5）
> 全量：`pms-p3-mcp-full.patch`（114 文件 / 6,277,787 B / SHA-256 `94d880cd…1eb5a58c`）　契约：`pms-mcp-tools-contract.md`
> 方式：静态走查 + 在 `10b32a8` 上应用 P1.5、MCP 两层补丁后的动态验证（独立数据目录、真实 `pms_pat_` 令牌、临时脚本未入库）。本轮**未改任何业务代码**。

## 0. 结论

**需先修。**

26 个工具名称与数量、每用户令牌身份、`scope`/`dataScope`/项目成员裁剪、`confirm` + `expectedUpdatedAt` + 24h 幂等、审计 fail-closed、V2/写开关等主链均已落地，动态 44 项断言中 40 项符合预期，另 2 项以“确认差异”方式暴露写边界问题（§4/I1）。但仍有 3 个会直接影响工作区复用的口子：

| # | 阻塞项 | 动态证据 |
| --- | --- | --- |
| B1 | **服务令牌在服务端可写**：只读仅由 MCP 客户端拦截，服务端守卫不校验 `kind` | 服务令牌 `POST /api/issues` → `201`，Issue 落库 |
| B2 | **`update_issue` 权限矩阵与契约相反**：负责人（非提出人）不能改描述/严重度；提出人反而可改负责人 | 负责人改描述 → `403`；提出人改 owner → `200` |
| B3 | **有 pending 验收时仍可写任务进度** | 插入 pending 验收后 `PATCH /api/tasks/:id/progress` → `200`，剩余工作被改 |

另有 4 项重要问题（写边界服务端兜底、参数/返回偏差、`list_my_tasks` 仍降级、审计字段可伪造）与 10 项次要问题，详见 §4、§5。关闭 B1–B3、I1–I4 后可直接进入工作区联调。

---

## 1. 材料校验与复现

| 项 | 结果 |
| --- | --- |
| `pms-mcp.patch` SHA-256 | `56e56763fddbd81ada876a307b4339e5395a4a2950b6bce676b0e6c68e16194c` ✅（16 段） |
| `pms-p3-mcp-full.patch` SHA-256 | `94d880cd5aaf93505887437456d807cadcfba97ff52078e2c18a8b581eb5a58c` ✅（114 段，含增量全部 16 文件） |
| `changes-mcp.md` / `mcp-test-output.txt` / `mcp-full-test-output.txt` | `82fa22b3…2fdb5f1d` / `3b53a548…0f0d1b71` / `6c4d288a…d5084a4a` ✅ |
| 应用 | `10b32a8` → `git apply pms-p15.patch`（32/32）→ `git apply pms-mcp.patch`（16/16），无冲突；仅有 1 处 EOF 空行告警 |
| 根依赖 | `npm ci` 成功（258 包） |
| 测试复跑 | 根 `npm ci` 后直接跑 `node --test test/*.test.mjs` 会 **166/183**：16 个 MCP 用例因缺 `mcp-server/node_modules`（`@modelcontextprotocol/sdk`）失败；执行 `cd mcp-server && npm ci`（98 包）后复跑为 `# tests 183 / # pass 182 / # fail 0 / # skipped 1`，与交付一致 |
| 动态环境 | Node v22.23.4、TZ Asia/Shanghai、全新 `PMS_DATA_DIR`、`PMS_AUTH_MODE=session`、`PMS_INITIAL_PASSWORD_MODE=random`、关闭审批/SLA/通知扫描 |

> 复现建议写入 README/CI：MCP 测试依赖子包安装，根 `npm test` 前需 `npm --prefix mcp-server ci`，否则 16 个用例必挂。

---

## 2. 工具目录（26）与契约逐项核对

### 2.1 数量与命名

19 只读 + 7 写 = 26，名称与契约 §4 **完全一致**；既有 4 个工具（`get_my_workspace`、`list_my_tasks`、`get_project`、`create_issue`）保留。`PMS_MCP_TOOLS_V2=0` 时只注册 4 个，测试 `listTools()` 断言通过。

### 2.2 参数 / 返回 / 分页偏差

| 工具 | 契约要求 | 实现 | 影响 |
| --- | --- | --- | --- |
| `list_requirements` | `status? keyword? page? size?`；返回含 `expectedDate` | 关键字参数名为 `q`；返回未 pick `expectedDate` | 中：Agent 按契约传 `keyword` 会被忽略 |
| `list_projects` | `status? departmentId? keyword?` | 无 `departmentId`，`q` 客户端二次过滤 | 中：不能按部门收敛 |
| `list_issues` | `status? severity? overdue?` | 无 `overdue`，`severity` 客户端过滤 | 中：逾期视图不可用 |
| `list_software_versions` | `softwareId? projectId? status?` | 无 `status` | 低 |
| `list_upgrade_releases` | `softwareId? channel? status?` | 无 `channel` 入参（仅返回 `channels`） | 低 |
| `list_weekly_reports` | `projectId? periodKey? status?`；返回确认进度 | 缺 `periodKey`/`status`/确认进度 | 中 |
| `get_entity_links` | `type,id,depth? types? page? size?`；返回 `links/groups` | 仅 `entityType/entityId`；无 depth/types/分页，无 `groups`，`meta.total/nextPage` 缺失 | 中：链路接口不分页、不能限定层数 |
| `get_department_board` | `departmentId? includeSub? metricsOnly?` | 缺 `includeSub`/`metricsOnly`；缺省取 `/api/departments` 第一条 | 低（管理员多部门时默认值任意） |
| `get_weekly_report` | `reportId, revision?` | 无 `revision` | 低 |
| `create_requirement_draft` | `title, description, expectedDate?, priority?, projectId?`；`source='agent'` | 无 `projectId`；服务端 `source` 落 `内部提出`（`server/index.js:2263-2273`） | 中：无法关联项目、无法区分 Agent 来源 |
| `update_requirement_draft` | `fields` 对象；可改关联项目 | 扁平字段；不能改 `projectId` | 低 |
| `get_task` | 任务字段 + 里程碑 + 验收状态 + 最近日报 | 仅任务字段 + 项目摘要 | 中：契约承诺的返回缺失 |
| `get_issue` | 详情 + SLA + 验证人 + 证据 + **事件** | 未返回 `events`（接口已返回，客户端未 pick，`mcp-server/src/index.ts:950-990`） | 低 |
| `get_software_version` | 版本详情 + 评审 + 制品摘要 | 无制品摘要 | 低 |
| 长文本 | 默认截断 500 字 + `truncated:true`；`includeFullText` 最大 5000 | 详情直接返回全文，无截断/开关（§7.3） | 低 |

**分页**：`page/size` 默认 20、上限 50（`mcp-server/src/index.ts:481-484`）与契约 §7.2 一致；`meta.total/nextPage` 由 `withMeta` 提升（`:252-261`），动态验证 `list_requirements` 两页 `nextPage=2/null` 正确。不足：`PMS_MCP_MAX_PAGE_SIZE` 只能收紧（`pageArgs` 用 `config.maxPageSize`，但 zod 已固定 50，配置上限 100 无法放大）；列表均为客户端切片，先拉全量再分页，数据量增长后需服务端分页。

**`list_my_tasks` 仍为降级实现**：`mcp-server/src/index.ts:797-853` 仍按项目扫描（最多 40 个项目）、返回 `degraded=true`，而契约 §1 明确“P4 后改读 `/api/work-items`”。P4 已完成，此处未收口，Agent 的“我的任务”可能漏项。

---

## 3. 身份、scope、dataScope 与 404/403

### 3.1 动态通过项

| 断言 | 结果 |
| --- | --- |
| 每用户 `pms_pat_` 令牌解析为本人，`auth.mode=token` | ✅ `actor=陈晨` |
| 会话 Cookie + `x-pms-mcp-tool`/契约头 | ✅ `401 MCP_TOKEN_INVALID`（`server/mcp-tools.js:80-82`） |
| `x-pms-user`/`x-pms-actor` 覆盖 | ✅ 仍为令牌用户 |
| 令牌调用 `/api/auth/change-password`、令牌管理 | ✅ `403 TOKEN_NOT_ALLOWED` |
| 不可见项目 | ✅ `404 PROJECT_NOT_FOUND` |
| 他人草稿需求 | ✅ `404 MCP_NOT_FOUND`（`server/data-scope.js:278-290`） |
| 缺域 scope（用 `project:read` 令牌读 Issue） | ✅ `403 TOKEN_SCOPE_FORBIDDEN` |
| 部门看板：无 board 权限 / 跨部门 | ✅ `403 BOARD_FORBIDDEN` / `403 DEPARTMENT_FORBIDDEN` |
| `board:read` 且本部门 | ✅ `200` |
| 签发 scope 超权限（developer 申请 `board:read`） | ✅ 签发时 `403 SCOPE_FORBIDDEN` |

`dataScope` 与项目成员均生效：`relatedProjectMap` 纳入 `projectMembers`（`server/data-scope.js:145`），不可见统一走 `invisible()`；项目路径沿用 P0b 的 `PROJECT_NOT_FOUND`，与需求/Issue 的 `MCP_NOT_FOUND` 码不一致，但状态码同为 404，客户端 `errors.ts` 统一映射为 `MCP_NOT_FOUND`，不泄露存在性。

### 3.2 scope 与契约的偏差

- `tasks:* → project:*`、`versions:* → software:*` 属客户端换算（`mcp-server/src/index.ts:146-161`），改动只影响命名，可接受。
- **`verify_issue` 使用 `issues:write`**（`:1632`），契约 §3.2 要求独立 `issues:verify`。P1.5 复评 §6 已建议“新增 `issue:verify` scope 或明确口径”，本轮未处理。当前身份判定仍限制验证人/提出人/test_lead/`issue:verify`，不构成越权，但“验证”能力无法被单独授予或收回。
- `workspace:read` 在 `mcp-auth.js` 的 `TOKEN_DOMAINS` 中合法，但令牌页 `TOKEN_SCOPES` 只有 `workspace:create`（`server/system-admin.js:143`），两套词表不一致；动态签发 `workspace:read` 被 400 拒绝。当前 26 工具未用 workspace scope，暂不影响。

---

## 4. 写边界

### 4.1 通过的边界

| 边界 | 结果 |
| --- | --- |
| 需求草稿：`status=draft`、提出人固定 | ✅ 动态 `201 draft / proposer=陈晨` |
| 草稿之外不可改：非 draft → 409，非提出人 → 403 | ✅ 服务端 `index.js:3321-3328` |
| 任务不能写 0 剩余 / `done` | ✅ 客户端 `MCP_ACTION_FORBIDDEN`；服务端 `TASK_COMPLETION_FORBIDDEN`（动态 `400`） |
| 任务状态白名单 `todo/in_progress/blocked` | ✅ `index.js:7379-7383` |
| `create_issue` 状态固定 `open`、提出人固定 | ✅ 动态 reporter=陈晨、status=open |
| `comment_issue` 1–500 字 | ✅ 服务端 `index.js:9435-9442` |
| `verify_issue` 仅 resolved；非验证人 403；自证 409 | ✅ 动态 403 `ISSUE_FORBIDDEN` / 409 `ISSUE_SELF_VERIFY` / 验证人 200 |
| 审批、发布/回滚、系统配置无工具 | ✅ 26 工具目录中不存在 |
| `update_issue` 工具 schema 无 `status` | ✅ zod 会剥离（但见 I1） |

### 4.2 阻塞项

**B1　服务令牌服务端可写（契约 §3.1“服务令牌只读”、Q6-A）**

- `server/mcp-tools.js:79-82` 只判断 `authMode==='token' && tokenId`，未判断 `kind==='service'`。
- 服务角色权限含 `issue:create`（`server/mcp-auth.js:183`），服务令牌 scope 含 `issue:write`（`:236`），`PATH_DOMAIN` 对 `/api/issues` 放行。
- 只读仅由客户端 `writeRequest` 拦截（`mcp-server/src/index.ts:337-344`），绕过客户端即失效。
- 动态：服务令牌 + 契约头 + `confirm` + 幂等键 `POST /api/issues` → `201`，Issue 实际落库。
- 影响：工作区服务正是服务令牌的预期使用者（契约 §3.1），进入工作区前必须在服务端按 `kind` 拒绝全部写方法。

**B2　`update_issue` 权限矩阵与契约相反（契约 §6.2）**

- 服务端把 `title/description/type/severity/owner/projectId/...` 全部归为 `INFO_FIELDS`，仅提出人可改（`server/index.js:7830-7848`）；验证人另走“提出人/test_lead/项目负责人”通道（`:7862-7875`）。
- 契约要求：“owner 可改描述/严重度；改 owner/verifier 需 test_lead 或项目负责人”。
- 动态：负责人周扬改描述 → `403`；提出人陈晨改负责人 → `200`。两条路径与契约正好相反。
- MCP 工具描述未提示“仅提出人”（`mcp-server/src/index.ts:1536-1537`），Agent 会持续收到 403。

**B3　pending 验收未阻断任务进度（契约 §6.2“有 pending 验收 → 409”）**

- `PATCH /api/tasks/:id/progress`（`server/index.js:7350-7475`）只校验项目负责人/责任人、项目终态、剩余工作与状态白名单，未查询 `taskAcceptances`。
- 动态：插入 `result='pending'` 验收后写入 `remainingHours=7` → `200`，进度被改。
- 影响：验收评审期间任务进度可被 Agent 改动，验收结论与 BAC/进度口径可能不一致。

---

## 5. confirm、乐观锁、幂等与审计

### 5.1 动态通过

| 断言 | 结果 |
| --- | --- |
| 缺 `confirm` | `400 MCP_CONFIRMATION_REQUIRED` |
| 缺 `expectedUpdatedAt`（带 `x-pms-mcp-require-version:1`） | `400 MCP_VALIDATION_ERROR` |
| 版本过期 | `409 MCP_CONFLICT` + `currentUpdatedAt` |
| 同键同参重放 | `idempotent-replayed: true`，`checkins` 0→1 不重复写 |
| 同键异参 | `409 MCP_IDEMPOTENCY_MISMATCH` |
| 幂等键 8–128 位 | `400 MCP_IDEMPOTENCY_KEY_REQUIRED` |
| 审计字段完整性 | 写调用含 `actor/actorType/actorUserId/tokenId/entityType/entityId/status/result/durationMs`；读调用、`denied`、`failed` 均有记录 |
| 审计 fail-closed | 套件用例：改名 `mcpToolCalls` 后写工具返回 `500`，业务未落库；客户端归一为 `MCP_AUDIT_UNAVAILABLE` |

实现要点与契约一致：写操作先插 `pending` 审计（`server/mcp-auth.js:488-513`），业务成功后回填（`:515-565`）；幂等表 `tokenId+idemKey` 唯一（`server/mcp-tools-migration.js:14-36`），每次写清理 24h 前记录（`mcp-tools.js:168-170`）；`schemaMeta['mcp.tools']` 已写。

### 5.2 重要问题

**I1　写边界只在工具层，服务端未兜底**

- `PATCH /api/issues/:id` 在 P1.5 开启时仍接受 `status` 并映射到 `transition`（`server/index.js:7773-7810`）。动态：契约头 + `confirm` + 幂等键下 `status: in_progress` → `200`，`open → in_progress`。
- `DELETE /api/issues/:id` 仍按“提出人可删”放行（`server/index.js:9419-9433`）。动态：`issue:write` 令牌删除自己提报的 Issue → `200`，行被删除。
- 契约 §5 把“状态变更（走 transition）”与“删除”列入永不开放；MCP 工具虽未暴露，但令牌可直接走 HTTP，守卫未按方法/路径/字段拒绝。建议在 `mcpContractGuard` 对 `PATCH /api/issues/:id` 的 `status/resolution` 与 `DELETE` 返回 `MCP_ACTION_FORBIDDEN`，与任务的 `TASK_COMPLETION_FORBIDDEN` 兜底对齐。

**I2　审计字段可由调用方伪造**

- `toolName` 直接取 `x-pms-mcp-tool`，`argsDigest` 优先取 `x-pms-mcp-args-digest`（`server/mcp-auth.js:466-477`），`requestId` 取 `x-pms-mcp-request-id`；服务端只在缺省时才用 body 计算摘要。
- 任何持有令牌的进程都可以把写调用标成 `list_projects`、伪造参数摘要。审计“有记录”但不“可信”，与契约 §8“argsDigest=排序 JSON 的 SHA-256”不符。
- 建议：服务端按 `req.method + path + body` 自行计算摘要，工具名与路径做白名单映射（或双写服务端推导值），客户端值仅作参考。

**I3　写边界参数/返回缺口**（见 §2.2）：`create_requirement_draft` 未写 `source='agent'`、无 `projectId`，链路追溯与“需求→项目”关联无法由 Agent 建立。

**I4　`list_my_tasks` 未按契约切到 `/api/work-items`**（见 §2.2），仍 `degraded=true` 且最多扫描 40 个项目。

### 5.3 次要

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| N1 | 幂等只缓存 2xx | `server/mcp-tools.js:150-172` | 失败调用不落幂等，重试可换参；契约“同键不同参 409”仅对成功调用成立 |
| N2 | 幂等重放计入写限流 | `server/mcp-tools.js:93-95` | 限流先于幂等判断，同一令牌第 11 次写即 `429`，网络重试可能被限流 |
| N3 | 审计错误码与契约不一致 | `server/mcp-auth.js:510`、`mcp-server/src/errors.ts:283` | 实际 `MCP_AUDIT_UNAVAILABLE`，契约 §9 为 `MCP_AUDIT_FAILED` |
| N4 | 幂等键错误码未入契约表 | `server/mcp-tools.js:105` | `MCP_IDEMPOTENCY_KEY_REQUIRED`，契约只有 `MCP_VALIDATION_ERROR` |
| N5 | 405 未映射 | `mcp-server/src/errors.ts:273-296` | `changes-mcp.md §5` 声称“405→404”，实现无 405 分支 |
| N6 | 服务端 `TASK_COMPLETION_FORBIDDEN` 映射为校验错 | `errors.ts:294` | 绕过客户端时 Agent 看到 `MCP_VALIDATION_ERROR` 而非 `MCP_ACTION_FORBIDDEN` |
| N7 | 项目 404 业务码不统一 | `server/data-scope.js:283`、`index.js` 项目可见性 | 项目 `PROJECT_NOT_FOUND`，需求/Issue `MCP_NOT_FOUND`；客户端归一，无泄露 |
| N8 | V2=0 + WRITE=0 时 legacy `create_issue` 仍可写 | `mcp-server/src/index.ts:1493-1530` | legacy 不发送契约头，服务端守卫整体跳过；仅回滚组合下出现 |
| N9 | `workspace:read`/`workspace:create` 词表不一致 | `server/system-admin.js:143`、`mcp-auth.js:30-42` | 令牌页拒绝 `workspace:read`，当前工具未用 |
| N10 | 根 `npm ci` 不足以跑 MCP 测试 | `test/mcp.test.mjs:390-392` | 缺 `mcp-server/node_modules` 时 16 个用例外失败，交付计数不可直接复现 |

---

## 6. 兼容、开关与错误码

| 项 | 结果 |
| --- | --- |
| 旧 4 工具结构与语义 | ✅ `test/mcp.test.mjs` 16/16；动态 `get_my_workspace` 返回旧结构 |
| `PMS_MCP_TOOLS_V2=0`（客户端） | ✅ 仅注册 4 个工具，新工具调用报 unknown |
| `PMS_MCP_TOOLS_V2=0`（服务端） | ✅ 新工具 `404 MCP_FEATURE_DISABLED`，legacy 工具 200 |
| `PMS_MCP_WRITE=0` | ✅ V2 写请求 `403 MCP_ACTION_FORBIDDEN`；只读可用 |
| 服务令牌只读 | ❌ 客户端通过、服务端失败（B1） |
| 错误码映射 | 401/403/404/409/429/400/5xx ✅；405、审计码、幂等键码、服务端完成拒绝码 ❌（N3–N6） |
| `PMS_MCP_MAX_PAGE_SIZE` | ⚠️ 仅能收紧（zod 固定 50），配置上限 100 不生效 |

错误映射总体稳定：`TOKEN_SCOPE_FORBIDDEN→MCP_SCOPE_DENIED`、`ISSUE_SELF_VERIFY→MCP_CONFLICT`、`*_DISABLED→MCP_FEATURE_DISABLED`（`errors.ts:273-300`），Agent 可分支。

---

## 7. P1.5 收尾回归

本轮 MCP 附带修复的 7 项均已在代码中确认，且全量 183 项测试未回归：

| 项 | 证据 |
| --- | --- |
| 回填验证人排除负责人 | `server/p15-migration.js:317-323`（`reporterUsable` 排除 `owner`），无可用人写“请改派验证人”事件与 `report.reassignHint` |
| SLA 响应逾期口径 | `server/issue-service.js:854-858`：`response.breached` 只统计未首次响应 |
| 部门升级天数生效 | `server/issue-service.js:987` 读取 `issueSlaEscalateDeptDays` |
| IM 重试 1/5/15/20 + 死信 | `server/notification-service.js:11-12`、`:214-245` |
| 死信站内通知管理员 | `server/notification-service.js:111-134` |
| `PMS_P15_ISSUE=0` 创建不强制验证人 | `server/index.js:7655-7658`（仍写 SLA 列，回滚残留，无功能影响） |
| verify 自证 409 / 越权 403 | 动态复现通过；`server/issue-service.js:208-226` |

Round 2 遗留问题（沿用该报告编号）中，PATCH 状态兼容映射、证据 verify 后可删、附件下载仅登录、teamManager 仍可建 Issue、幂等判断先于鉴权**仍未处理**；这些不影响 26 工具主链，但会影响 MCP 场景下的错误语义（见 §3.2、§5）。

---

## 8. 进入工作区前的修复清单

**必须（阻塞）**

1. `mcpContractGuard` 对 `kind==='service'` 拒绝一切非 GET 请求，并补充服务端用例（当前仅客户端断言）。
2. `update_issue` 按契约重排权限：owner 可改描述/严重度；改 owner/verifier 需 test_lead/项目负责人；同步工具描述与测试。
3. `PATCH /api/tasks/:id/progress` 增加 pending 验收检查，返回 `409 MCP_CONFLICT`。

**重要（建议同批）**

4. 契约头下拒绝 `PATCH /api/issues/:id` 携带 `status/resolution` 与 `DELETE /api/issues/:id`，返回 `MCP_ACTION_FORBIDDEN`。
5. 服务端自行计算 `argsDigest`/`toolName` 映射，避免审计自报。
6. 补齐 §2.2 的入参与返回；`list_my_tasks` 改读 `/api/work-items`。
7. `create_requirement_draft` 写 `source='agent'` 并支持 `projectId`。

**次要**：N1–N10 可排入工作区迭代；其中 N5/N3 建议顺手统一错误码，避免 Agent 分支差异化。

---

## 9. 动态断言汇总

44 项断言：40 项符合预期，4 项未达契约预期（B1/B2/B3/I3）。其中 I1 的 `PATCH status` 与 `DELETE` 以“确认差异”方式记录为通过（断言本身即期望复现该行为），结论同样是写边界未在服务端兜底。

```text
身份与 scope        6/6
404/403             8/8
写边界              6/10（4 项未达契约预期；另 2 项 PASS 本身即差异确认）
confirm/幂等        6/6
verify              3/3
审计                4/4
只读功能            3/3
开关回滚            3/3
限流                1/1
```

结论：**需先修**；B1–B3 与 I1–I4 关闭后复评即可放行工作区。
