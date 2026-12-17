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
