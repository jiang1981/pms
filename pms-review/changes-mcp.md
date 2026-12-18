# MCP 工具扩展 + P1.5 收尾变更说明

日期：2026-12-17
契约：`pms-requirements/pms-mcp-tools-contract.md`
基线：HEAD（P1.5 完成态）；本轮补丁 `pms-mcp.patch`，全量补丁 `pms-p3-mcp-full.patch`

## 1. 结论

- MCP 由 4 个工具扩展为 **26 个（19 只读 + 7 写）**，既有 `get_my_workspace`、`list_my_tasks`、`get_project`、`create_issue` 名称与语义保持兼容。
- 身份只认每用户 `pms_pat_*` Bearer；工具参数不能覆盖操作人；裁剪为 `token.scopes ∩ 用户权限 ∩ dataScope ∩ 项目成员`。
- 写边界严格限制在需求草稿、任务剩余/状态、Issue 信息/评论/验证；审批、发布/回滚、删除、系统配置、任意 SQL/HTTP 全部不开放。
- 写安全：`confirm=true` + `expectedUpdatedAt` + `Idempotency-Key`（24h 回放）；写审计失败 fail-closed；每次调用写 `mcpToolCalls`。
- MCP 只调用 HTTP API，不直连 SQLite；错误码稳定映射；分页统一为 `page/size` + `meta.total/nextPage`。
- 顺带完成 P1.5 架构复评遗留 7 项。

## 2. 工具目录（26）

只读 19：`get_my_workspace`、`list_requirements`、`get_requirement`、`list_projects`、`get_project`、`get_project_summary`、`get_project_next_actions`、`list_my_tasks`、`get_task`、`list_issues`、`get_issue`、`list_software_versions`、`get_software_version`、`list_upgrade_releases`、`get_upgrade_release`、`get_entity_links`、`get_department_board`、`list_weekly_reports`、`get_weekly_report`。

写 7：`create_requirement_draft`、`update_requirement_draft`、`update_task_progress`、`create_issue`、`update_issue`、`comment_issue`、`verify_issue`。

scope 映射（客户端换算为既有令牌域）：
`requirements:*`、`projects:*`、`tasks:* → project:*`、`issues:*`、`versions:* → software:*`、`links:read`、`board:read`、`weekly:read`、`workspace:read`。
`verify_issue` 使用 `issues:write`，同时由服务端按验证人/提出人/test_lead/`issue:verify` 身份判定。

不可见实体（项目/需求/Issue/软件）对令牌身份统一 404 `MCP_NOT_FOUND`，scope 不足 403 `MCP_SCOPE_DENIED`，不通过 403/404 差异泄露存在性。

## 3. 写安全

| 项 | 实现 |
| --- | --- |
| confirm | 缺失/非 true → 400 `MCP_CONFIRMATION_REQUIRED`（schema 保持可选，避免 zod 提前拦截） |
| 乐观锁 | `update_*` 必须带 `expectedUpdatedAt`；缺失 400 `MCP_VALIDATION_ERROR`；不一致 409 `MCP_CONFLICT`（返回 `currentUpdatedAt`）；服务端守卫按表当前 `updatedAt` 校验，覆盖 `/api/tasks/:id/progress` 与 `/api/issues/:id/transition` |
| 幂等 | `Idempotency-Key` 8–128 位；同键同参 24h 回放（`idempotent-replayed: true`）；同键不同参 409 `MCP_IDEMPOTENCY_MISMATCH`；`mcpIdempotency` 表随清理任务删除 24h 前记录 |
| 审计 | 写操作先落 `mcpToolCalls`（`pending`），失败返回 500 `AUDIT_UNAVAILABLE` 并拒绝业务写入；响应结束回填身份、令牌、实体、结果、耗时 |
| 边界 | 任务不能写 0 剩余或 `done`（400 `MCP_ACTION_FORBIDDEN`，服务端 `TASK_COMPLETION_FORBIDDEN` 兜底）；`update_issue` schema 不含 status，状态只走 transition；服务令牌只读 |

## 4. 服务端改动

- `server/mcp-tools.js`（新增）：契约守卫 `mcpContractGuard`——令牌身份校验、V2/写开关、读 60/分写 10/分限流、confirm、幂等、乐观锁、成功结果包装。
- `server/mcp-tools-migration.js`（新增）：`mcpIdempotency` 表与索引、`schemaMeta['mcp.tools']='2026.12.mcp.v1'`，接入启动幂等迁移。
- `server/mcp-auth.js`：令牌域新增 `links/board/weekly` 及 RBAC 别名；`PATH_DOMAIN` 支持多域与 `upgrade/weekly-reports/work-items/workbench/entities/board`；用户令牌前缀 `pms_pat_`；清理 24h 幂等记录。
- `server/system-admin.js`：可选 scope 增加 `links:read`、`board:read`、`weekly:read` 及权限映射。
- `server/data-scope.js`：令牌身份下需求/Issue/软件不可见统一 404 `MCP_NOT_FOUND`（会话仍 403）。
- `server/index.js`：新增 `GET /api/tasks/:id`、`PATCH /api/tasks/:id/progress`（负责人/责任人、复用 recompute、写 checkins(source='mcp')、活动流水、审计）；注册契约守卫；P1.5 关闭时不强制验证人。
- `server/db.js`：并入 MCP 迁移版本。
- `server/issue-service.js`：`response.breached` 只统计响应逾期；`issueSlaEscalateDeptDays` 生效并进入升级文案；verify 身份判定保持验证人/提出人/test_lead/`issue:verify`，负责人自证 409。
- `server/notification-service.js`：IM 重试 1/5/15/20 四次；死信写平台事件并站内通知管理员。
- `server/p15-migration.js`：回填验证人不再产出 `verifier=owner`；历史 resolved/verified 无可用验证人时幂等写「请改派验证人」事件与 `report.reassignHint`。

## 5. 客户端改动（mcp-server）

- `config.ts`：`PMS_MCP_TOOLS_V2`、`PMS_MCP_WRITE`、`PMS_MCP_MAX_PAGE_SIZE`（默认 50，上限 100）。
- `pmsClient.ts`：统一 `send`，附带工具名/请求 ID/参数摘要；V2 开启才声明 `x-pms-mcp-contract: v2`；写请求带 confirm/幂等/版本头。
- `errors.ts`：稳定 `mcpCode`（令牌/scope/405→404/冲突/限流/校验/5xx/审计/功能开关）。
- `index.ts`：26 工具注册；V2=0 时只注册 4 个 legacy 工具（`create_issue` 回到旧行为）；身份只来自令牌；分页 `page/size` 输出 `meta.total/nextPage`；错误信封同时给出 `code` 与 `mcpCode`。

## 6. 测试

- 新增 `test/mcp.test.mjs`（16 项）：真实 HTTP 后端 + 真实 `pms_pat_` 令牌 + stdio MCP 进程。
  - 26 工具清单与 7 个写工具；
  - 令牌身份、legacy 结构、参数不能覆盖 actor；
  - scope 403、不可见 404、分页 meta；
  - 缺 confirm / 缺 expectedUpdatedAt、乐观锁 409、幂等回放不重复写、同键异参 409；
  - 任务 0 剩余/done 拒绝（工具层 + 服务端兜底）；
  - Issue 提出人固定、`update_issue` 不改状态、验证人验证；
  - 审计 fail-closed 且业务回滚；
  - 服务令牌写 403、`PMS_MCP_WRITE=0`、`PMS_MCP_TOOLS_V2=0`（客户端仅 4 工具、服务端 404 `MCP_FEATURE_DISABLED`）。
- 更新 `test/p15.test.mjs` 的死信用例：按 1/5/15/20 重试策略调整 attempts，并断言管理员站内死信通知。
- 串行执行：`npm run build`（tsc + vite）通过；`npm test` 共 **183** 项，**182 通过 / 1 跳过 / 0 失败**。

## 7. 验证与回滚

- `pms-mcp.patch` 应用于 HEAD 后与当前工作树逐文件一致。
- `pms-p3-mcp-full.patch` 由 P3 基线（反向应用 `pms-p3-p15-full.patch` 重建）应用后与当前工作树逐文件一致。
- 回滚：`PMS_MCP_TOOLS_V2=0` 回到 4 工具；`PMS_MCP_WRITE=0` 只读可用；令牌/审计表不动。

## 8. 架构复评修复（2026-12-17）

### 阻塞项

1. **服务令牌服务端只读**：`server/auth.js` 记录 `req.tokenKind`；`server/mcp-auth.js` 新增 `enforceServiceTokenReadonly`，在鉴权后、路由/契约守卫前拦截 `kind=service` 的所有非 GET/HEAD/OPTIONS 请求，返回 403 `TOKEN_READONLY`。已用服务令牌直接 HTTP 建 Issue 验证 403，不再依赖 MCP 客户端。（同时覆盖 P2.5 工作区写接口。）
2. **update_issue 字段级权限**：Issue 提出人可编辑信息但不能改 `owner`；负责人仅可改 `description/severity`；改 `owner/verifier` 仅 `test_lead` 或项目负责人。`server/index.js` 的 `PATCH /api/issues/:id` 按字段判定，不再使用「仅提出人」的一刀切规则。
3. **pending 验收锁进度**：`PATCH /api/tasks/:id/progress` 在 `acceptanceStatus='pending'` 或存在 pending `taskAcceptances` 时返回 409 `TASK_ACCEPTANCE_PENDING`。
4. **旧 Issue 写接口收口**：`PATCH /api/issues/:id` 出现 `status` 时先按兼容映射处理（后续 §10 已按 P1.5 契约恢复，非法迁移 409 `ISSUE_STATUS_CONFLICT`）；`DELETE /api/issues/:id` 返回 405 `ISSUE_DELETE_DISABLED`，关闭统一走 transition；前端 Issue 详情移除删除按钮。
5. **审计字段不可伪造**：服务端以 `PMS_MCP_AUDIT_SECRET` 或 `data/mcp-audit-secret`（0600，启动生成）对 `toolName\nmethod\npath\nargsDigest\nrequestId` 做 HMAC-SHA256，校验头 `x-pms-mcp-audit-signature`；验签失败仍放行但 `toolName` 降级为 `http:METHOD path` 并告警，裸头不再被当作工具调用。MCP 客户端 `pmsClient.ts` 自动读取同一密钥并签名，测试环境通过 `PMS_DATA_DIR` 共享密钥文件。
6. **契约参数/返回修正（17 处）**：
   - `list_requirements`：`keyword`；
   - `list_projects`：`departmentId/keyword`，分页交由服务端，`all` 不再下发；
   - `list_my_tasks`：移除 `degraded`；
   - `get_task`：补 `milestones/acceptance/recentDailyReports`；
   - `list_issues`：`overdue`；
   - `get_issue`：返回 `events`；
   - `list_software_versions`：`status`；
   - `get_software_version`：`softwareId` 可选，可在可见上位机内按版本定位；
   - `list_upgrade_releases`：`channel`，功能关闭返回空列表 + `featureDisabled`；
   - `get_entity_links`：`type/id/depth/types`（保留 `entityType/entityId` 兼容）；
   - `get_department_board`：`includeSub/metricsOnly`；
   - `list_weekly_reports`：`periodKey/status`；
   - `get_weekly_report`：`revision`；
   - `create_requirement_draft`：`projectId`（后端需求创建/更新同步支持关联项目）；
   - `update_requirement_draft`、`update_issue`：支持 `fields` 对象；
   - `update_task_progress`：状态枚举移除 `done`，完成只能走验收。

### 审计串联（配合工作区复评 B3）

- `mcpToolCalls` 新增 `jobId/artifactId`；`/api/workspaces/*` 审计 `entityType/entityId` 记为 `job/<jobKey>`，`submit_design` 记为 `artifact/<artifactId>`；`workspaceJobs.requestId` 与 `x-pms-mcp-request-id` 同源。

### 测试

- `test/mcp.test.mjs` 新增：服务令牌直写 403、Issue 权限矩阵、status 拒绝与 DELETE 405、pending 验收 409、审计裸头降级、契约新参数。
- `test/smoke.test.mjs`：审计 fail-closed 改用每用户 PAT（服务令牌已只读），并断言服务令牌写 403 `TOKEN_READONLY`。
- `test/p15.test.mjs`：旧 PATCH status 改为断言 400，改验证人改由 test_lead 执行。
- 串行执行：`npm run build`、`cd mcp-server && npm run build` 通过；全量 `npm test` 198 项，197 通过，0 失败，1 跳过。

## 9. 系统测试复验收口（2026-12-17 第二轮）

### MCP 行为修正

- **`verify_issue` 负责人自证**：服务端仍返回 403（`ISSUE_FORBIDDEN`）；`errors.ts` 将 `ISSUE_FORBIDDEN/ISSUE_SELF_VERIFY` 映射为 `MCP_ACTION_FORBIDDEN`，不再落到 `MCP_SCOPE_DENIED`，`businessCode` 保留服务端码。
- **`update_task_progress` 待验收**：写前读取 `/api/tasks/:id` 的 `acceptance`，存在 `result=pending`（或任务 `acceptanceStatus=pending`）直接返回 409 `MCP_CONFLICT`，`businessCode=TASK_ACCEPTANCE_PENDING`；HTTP 侧 `TASK_ACCEPTANCE_PENDING` 映射保持不变。
- **工作区错误码透传**：`errors.ts` 统一提取服务端 `code` 写入 `businessCode`；新增 413/415 分支（415 → `MCP_VALIDATION_ERROR`）。`PATH_ESCAPE` → `MCP_ACTION_FORBIDDEN`，`WORKSPACE_QUOTA_EXCEEDED/WORKSPACE_FILE_TOO_LARGE/UNSUPPORTED_FILE_TYPE` → `MCP_VALIDATION_ERROR`，`WORKSPACE_CAPACITY` 保持 `MCP_RATE_LIMITED`，`businessCode` 不再被通用码覆盖。

### 契约细节

- `list_my_tasks` 改读 `/api/work-items?state=active&source=task`，输出 `source.strategy=work-items`，移除 `degraded`；待验收任务由工作项适配器自然排除。
- `get_software_version` 返回 `version.artifacts`（制品数量/签名数/字节数/缺失标记）。
- `get_requirement/get_task/get_issue/get_weekly_report` 增加 `includeFullText`：默认长文本截断 500 字、最多 5000 字，返回 `truncated`。
- `list_weekly_reports` 增加 `confirmProgress/objections/overdue`。
- `update_task_progress` schema 仅 `todo/in_progress/blocked`，`done` 不可入参；完成只能走验收。

### 通知重试口径（不改代码）

- P1.5 契约“重试 3 次”= 首投 1 次 + 重试 3 次，间隔 1m/5m/15m，共 4 次尝试；当前实现与死信管理员通知符合该口径，记录备查。

### 测试

- 新增：负责人自证 403 `MCP_ACTION_FORBIDDEN`、待验收 409 `MCP_CONFLICT` + `TASK_ACCEPTANCE_PENDING`、`list_my_tasks` 工作项口径、工作区 `PATH_ESCAPE`/415 `businessCode` 透传。
- `test/mcp.test.mjs` 24 项、`test/p25.test.mjs` 10 项；全量 `npm test` **201 项，200 通过，0 失败，1 跳过**（较上轮新增 3 项复验断言），详见 `p25-full-test-output.txt`。

## 10. 兼容性回归修复（2026-12-17 第三轮）

上轮将 `PATCH /api/issues/:id {status}` 直接拒绝为 400，违反 P1.5 契约 D1/I4 与 §380「旧 PATCH 映射正确」。现恢复一版兼容映射：

- `PATCH {status}` 不再直接写库，内部调用与 `POST /api/issues/:id/transition` 相同的 `transitionIssue`，复用动作表、角色准入、证据要求、事件、SLA、通知与审计副作用。
- 非法迁移返回 409 `ISSUE_STATUS_CONFLICT`，message 提示改用 `/transition`。
- `PMS_P15_ISSUE=0` 时 transition 保持 404，旧四态 `open/in_progress/resolved/closed` 通过 PATCH 直接更新，旧客户端可用。
- `DELETE /api/issues/:id` 仍为 405 `ISSUE_DELETE_DISABLED`，不随本次调整。
- MCP 写工具 `update_issue` 的 schema 仍不接受 `status`，只能走 `resolve/verify/close/reopen` 等工具，不受影响。

### 旧 PATCH status 映射表

| 当前状态 | PATCH 目标 status | 内部 action | 结果状态 | 说明 |
| --- | --- | --- | --- | --- |
| open | in_progress | start | in_progress | 负责人/test_lead/issue:update |
| open | closed | close | closed | 需 closeReason |
| reopened | in_progress | start | in_progress | 重新开始处理 |
| reopened | closed | close | closed | 需 closeReason |
| in_progress | resolved | resolve | resolved | 需 resolution；P0/P1 需证据 |
| in_progress | closed | close | closed | 需 closeReason |
| resolved | verified | verify | verified | 验证人/提出人/test_lead，且不能是负责人 |
| resolved | open / reopened | reopen | reopened | 需 reason |
| verified | closed | close | closed | 验证人/提出人/test_lead/项目负责人 |
| verified | open / reopened | reopen | reopened | 30 天内，需 reason |
| closed | open / reopened | reopen | reopened | 30 天内；管理员不限 |
| 任意 | 与当前相同 | 无 | 不变 | 返回 applied=false |
| 任意 | 其他组合 | 无 | 不变 | 409 ISSUE_STATUS_CONFLICT，提示 transition |

测试：`test/p15.test.mjs` 15/15 通过（含旧 PATCH 映射、非法迁移 409、PMS_P15_ISSUE=0 旧四态）；`test/mcp.test.mjs` 仍 24/24。
