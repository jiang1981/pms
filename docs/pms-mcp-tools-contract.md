# PMS MCP 工具契约

> 版本：v1（2026-12-17）。本轮只写契约，不改代码。
> 现状：`pms-mcp-server@0.1.0`，stdio，4 个工具（`get_my_workspace`、`list_my_tasks`、`get_project`、`create_issue`）。实现说明见 [pms-mcp-tools-design.md](./pms-mcp-tools-design.md)；本文是目标态契约，不是现状描述。
> 依赖：P0a `apiTokens`/`mcpToolCalls`；P1 `projectMembers`/权限；P1.5 Issue 六态；P2 `ProjectSummary`/links；P3 周报；P4 工作台；P5 升级只读。
> 目标：把 MCP 从 4 个工具扩到 26 个，身份绑定每用户令牌，权限/`dataScope`/项目成员三重裁剪，写操作有确认与幂等，所有调用可审计。

---

## 0. 一页结论

- **身份**：只用每用户 `pms_pat_*` Bearer 令牌；删除 `PMS_MCP_ACTOR`/`x-pms-user` 作为身份来源（仅 dual 过渡可读）；工具参数不能指定 actor。
- **工具 26 个**：需求 4、项目 4、任务 3、Issue 6、版本/发布 4、链路 1、部门看板 1、周报 2、工作台 1；其中只读 19、写 7。
- **写边界**：只做草稿、非审批类更新、Issue 验证；不审批、不发布/回滚、不删除、不配系统。
- **裁剪**：`token.scopes ∩ 用户权限 ∩ dataScope ∩ 项目成员`；不可见返回 404，scope 不足返回 403。
- **审计**：每次调用写 `mcpToolCalls`（成功/失败/拒绝），参数只存摘要，写操作与业务审计同事务。
- **确认**：写工具默认 `dryRun=false`，需 `confirm=true` + `expectedUpdatedAt`；`Idempotency-Key` 24 小时防重。
- **分页**：`page/size`，默认 20、最大 50；返回 `total/nextPage`；不提供任意过滤 SQL。

---

## 1. 现状与差距

| 现状 | 位置 | 问题 | 本契约 |
| --- | --- | --- | --- |
| 4 个工具 | [index.ts](../mcp-server/src/index.ts#L262-L560) | 只覆盖工作台/任务/项目/建 Issue | 扩到 26 个 |
| 身份取 `PMS_MCP_ACTOR` + `x-pms-user` | [config.ts](../mcp-server/src/config.ts)、[pmsClient.ts](../mcp-server/src/pmsClient.ts) | 与 P0a 令牌模式冲突；进程绑定单人 | 改 Bearer；每用户令牌 |
| 无 scope 校验 | — | 有令牌即可调所有工具 | scope→权限映射 |
| 无写确认/幂等 | — | Agent 重试可能重复创建/改错 | `confirm` + `Idempotency-Key` |
| 审计只有部分 | `mcpToolCalls` P0a | 新工具未覆盖 | 每次调用统一包装 |
| `list_my_tasks` 组合查询 | [index.ts](../mcp-server/src/index.ts#L314-L368) | 后端缺聚合，返回 `degraded=true` | P4 后改读 `/api/work-items` |
| 无版本/看板/周报/链路工具 | — | Agent 只能做早期任务 | 新增只读工具 |

**不做**：resources/prompts 仍为 0；不引入 HTTP/SSE 传输；不改变 stdio 启动方式。

---

## 2. 核心决策

| # | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D1 | 每用户令牌，禁止 actor 参数 | 权限与审计可归因 | 删除环境变量身份模式 |
| D2 | 工具按域拆分，读写分离 | 权限最小化、返回字段可控 | 26 个工具 |
| D3 | 只读工具不写业务；写工具只做草稿/更新/验证 | Agent 不代替审批与发布 | 禁止清单见 §4 |
| D4 | 三重裁剪：scope、权限、数据范围/成员 | 防越权 | 统一 `resolveAccess()` |
| D5 | 写操作 `confirm=true` + 乐观锁 | 防误改/并发覆盖 | 缺参 400 |
| D6 | 幂等键 24h，参数变化 409 | 网络重试安全 | `mcpIdempotency` 表/缓存 |
| D7 | 返回字段裁剪，不返回整棵任务树/全量日志 | 控制上下文与泄露 | 每工具字段表 |
| D8 | 不可见 404，scope 不足 403 | 不泄露存在性 | 错误码 |
| D9 | 审计失败则写操作回滚（fail closed） | 审计是硬要求 | 事务 |
| D10 | Agent 不能确认周报、不能审批/发布/回滚 | 沿用人工边界 | 周报只读 |
| D11 | `verify_issue` 允许，但必须本人是验证人且 `confirm` | 验证是事实核对，不是审批 | 独立 scope |
| D12 | 版本/发布只读，未启用返回 `FEATURE_DISABLED` | P5 可渐进 | 不伪造空数据 |

---

## 3. 身份、令牌与裁剪

### 3.1 令牌

| 项 | 规则 |
| --- | --- |
| 来源 | `PMS_MCP_TOKEN` 或 `PMS_MCP_TOKEN_FILE`（0600），二选一 |
| 格式 | `pms_pat_<prefix>_<secret>` |
| 传递 | `Authorization: Bearer <token>` |
| 解析 | 服务端哈希匹配 `apiTokens`，校验未吊销/未过期/用户启用 |
| 身份 | `actorUserId/actor` 来自令牌，工具参数不得覆盖 |
| 服务令牌 | 仅工作区服务使用；不能调用用户写工具 |
| 过渡 | `PMS_AUTH_MODE=dual` 时兼容 `x-pms-user`，但 MCP 默认关闭 |

### 3.2 Scope → 权限

| scope | 需要的权限 | 工具 |
| --- | --- | --- |
| `requirements:read` | `requirement:view` | `list_requirements`、`get_requirement` |
| `requirements:write` | `requirement:create` / `requirement:update` | `create_requirement_draft`、`update_requirement_draft` |
| `projects:read` | `project:view` | `list_projects`、`get_project`、`get_project_summary`、`get_project_next_actions` |
| `tasks:read` | `project:view` | `list_my_tasks`、`get_task` |
| `tasks:write` | `project:task` 或任务责任人 | `update_task_progress` |
| `issues:read` | `issue:view` | `list_issues`、`get_issue` |
| `issues:write` | `issue:create` / `issue:update` | `create_issue`、`update_issue`、`comment_issue` |
| `issues:verify` | `issue:verify` 或验证人身份 | `verify_issue` |
| `versions:read` | `software:view` | `list_software_versions`、`get_software_version`、`list_upgrade_releases`、`get_upgrade_release` |
| `links:read` | 根实体可见 | `get_entity_links` |
| `board:read` | `board:view` + 部门范围 | `get_department_board` |
| `weekly:read` | `weekly:view` (+ `weekly:viewDept` 部门) | `list_weekly_reports`、`get_weekly_report` |
| `workspace:*` | P2.5 工作区契约 | 工作区 10 工具 |

规则：

- **scope 只收窄，不授权**：最终权限 = 令牌 scopes ∩ 用户有效权限；任一为空 → 403 `MCP_SCOPE_DENIED`。
- `dataScope` 五档继续生效；`project/self` 只能看参与项目。
- `projectMembers.role`：
  - `member` 可读项目/任务/Issue；
  - `owner/manager` 可改项目内 Issue；
  - `test_lead` 可验证/重开 Issue；
  - 非成员且非部门范围 → 404。
- 部门看板：`dataScope ∈ {department,departmentAndSub,all}` + `board:view`；否则 403。
- 周报部门范围：`weekly:viewDept`；否则只看自己参与项目。
- 不可见实体统一 404 `MCP_NOT_FOUND`，不返回 403 暴露存在性。
- 令牌 scope 是签发时用户权限子集（P1）；权限后续被收回，令牌同步失效对应能力。

### 3.3 调用包装

所有工具经统一 `withTool()`：

1. 解析令牌 → `actor`；
2. 校验 `tool → requiredScope`；
3. 校验 token scope ∩ 权限；
4. 校验 `dataScope/项目成员`；
5. 执行（读/写）；
6. 写 `mcpToolCalls`；
7. 返回信封。

---

## 4. 工具目录（26）

### 4.1 只读（19）

| # | 工具 | 关键参数 | 返回 |
| --- | --- | --- | --- |
| 1 | `get_my_workspace` | 无 | 身份、角色、`dataScope`、权限、待办计数摘要（优先 `/api/work-items/counts`） |
| 2 | `list_requirements` | `status? keyword? page? size?` | 需求摘要：id/code/title/status/proposer/expectedDate/updatedAt |
| 3 | `get_requirement` | `requirementId` | 需求详情 + 关联项目/Issue/版本摘要 |
| 4 | `list_projects` | `status? departmentId? keyword? page? size?` | 项目摘要（P2 `ProjectSummary` 裁剪） |
| 5 | `get_project` | `projectId` | 状态、健康、进度、任务统计、锁定原因、变更摘要 |
| 6 | `get_project_summary` | `projectId` | 概览读数：进度/健康/里程碑/Issue/验收/下一步 |
| 7 | `get_project_next_actions` | `projectId` | `nextActions[]` + `capabilities`（只读） |
| 8 | `list_my_tasks` | `projectId? includeCompleted? page? size?` | 我的叶子任务；P4 后读 `/api/work-items` |
| 9 | `get_task` | `taskId` | 任务字段、里程碑、验收状态、最近日报 |
| 10 | `list_issues` | `projectId? status? severity? overdue? page? size?` | Issue 摘要 + counts（P1.5 口径） |
| 11 | `get_issue` | `issueId` | 详情、SLA、验证人、证据摘要、事件 |
| 12 | `list_software_versions` | `softwareId? projectId? status? page? size?` | 版本摘要 |
| 13 | `get_software_version` | `versionId` | 版本详情、评审状态、制品摘要（P5） |
| 14 | `list_upgrade_releases` | `softwareId? channel? status? page? size?` | 发布摘要；P5 未启用返回空 + `featureDisabled` |
| 15 | `get_upgrade_release` | `releaseId` | 发布详情、灰度/覆盖摘要（只读） |
| 16 | `get_entity_links` | `type,id,depth? types? page? size?` | `links/groups`；depth 1/2；权限裁剪 |
| 17 | `get_department_board` | `departmentId?, includeSub?, metricsOnly?` | 指标 + 泳道摘要；不返回导出 |
| 18 | `list_weekly_reports` | `projectId? periodKey? status? page? size?` | 周报摘要 + 确认进度 |
| 19 | `get_weekly_report` | `reportId, revision?` | 周报条目、异议、确认人；只读 |

### 4.2 写（7）

| # | 工具 | 关键参数 | 返回 | 边界 |
| --- | --- | --- | --- | --- |
| 20 | `create_requirement_draft` | `title, description, expectedDate?, priority?, projectId?` | `draft` 需求 | 只建草稿，不提交评审 |
| 21 | `update_requirement_draft` | `requirementId, fields, expectedUpdatedAt, confirm` | 更新后草稿 | 仅 `draft`；不改状态 |
| 22 | `update_task_progress` | `taskId, remainingHours?, status?, note?, expectedUpdatedAt, confirm` | 任务摘要 | 状态限 `todo/in_progress/blocked`；不写 100%/不验收 |
| 23 | `create_issue` | `title, description, projectId?, type?, severity?, owner?, verifier?, requirementId?, taskId?, softwareVersionId?` | Issue | 状态固定 `open` |
| 24 | `update_issue` | `issueId, fields, expectedUpdatedAt, confirm` | Issue 摘要 | 改信息/负责人/验证人；不改状态/解决说明 |
| 25 | `comment_issue` | `issueId, content` | 评论 | 文本 1–500 字；不传附件 |
| 26 | `verify_issue` | `issueId, note?, expectedUpdatedAt, confirm` | Issue 摘要 | 仅 `resolved`；本人是验证人/reporter/test_lead；非 owner |

---

## 5. 不开放清单

以下能力**永不**通过 MCP 开放：

- 审批决策：approve/reject/skip/withdraw/cancel/transfer，催办。
- 发布与回滚：创建/提交/部署/放量/暂停/恢复/回滚发布，制品上传/删除。
- 删除：需求/项目/任务/Issue/评论/证据/用户/角色/菜单/令牌。
- 系统配置：用户、角色、菜单、权限、审批流、通知模板、`appConfig`。
- 任意 SQL、任意 HTTP、任意 URL 抓取、任意文件系统路径。
- 令牌管理：签发/轮换/吊销他人令牌。
- 批量写：一次调用只能改一个实体。
- 周报确认/异议：周报只读。
- 工作区 shell/构建/测试/代码提交：见工作区契约，明确不做。

---

## 6. 写操作语义

### 6.1 确认与幂等

| 项 | 规则 |
| --- | --- |
| `confirm` | 写工具必填 `true`；`false`/缺失 → 400 `MCP_CONFIRMATION_REQUIRED` |
| `dryRun` | 可选；`true` 时只校验并返回 `preview`（before/after/diff），不写 |
| `expectedUpdatedAt` | `update_*` 必填；不一致 → 409 `MCP_CONFLICT` |
| `Idempotency-Key` | 写工具必填；服务端保存 `key + argsDigest` 24h |
| 幂等冲突 | 同 key 不同参数 → 409 `MCP_IDEMPOTENCY_MISMATCH` |
| 重复调用 | 同 key 同参数 → 返回首次结果，不重复写 |
| 审计失败 | 写操作回滚，返回 500 `MCP_AUDIT_FAILED` |

### 6.2 各写工具

`create_requirement_draft`

```json
{
  "title": "客户 360 视图升级",
  "description": "……",
  "expectedDate": "2027-01-15",
  "priority": "high",
  "projectId": 12,
  "idempotencyKey": "..."
}
```

- 创建 `requirements.status='draft'`、`source='agent'`；不提交评审。
- 返回 `draft:true` 与 `requirementId`；提示“需人工提交评审”。

`update_requirement_draft`

- 只允许 `draft`；字段限制标题/描述/期望日期/优先级/关联项目。
- 不允许改 `status`、评审节点、编号。

`update_task_progress`

```json
{
  "taskId": 41,
  "remainingHours": 6,
  "status": "in_progress",
  "note": "接口联调完成 60%",
  "expectedUpdatedAt": "2026-12-17T09:00:00Z",
  "confirm": true,
  "idempotencyKey": "..."
}
```

- 权限：任务责任人、项目负责人或 `project:task`。
- `status` 仅 `todo/in_progress/blocked`；`done`/100% 走验收，工具拒绝 400 `MCP_ACTION_FORBIDDEN`。
- 有 pending 验收 → 409 `MCP_CONFLICT`。
- 写进度走与日报相同的服务，不另造通道；`note` 进入当日日报条目（若已提交则只更新任务并提示）。

`create_issue`

- 状态 `open`；`owner` 默认当前用户；`verifier` 默认项目 `test_lead` 或 reporter。
- 关联 `requirementId/taskId/softwareVersionId` 必须可见且与项目一致（P2 规则）。
- 立即通知 owner/verifier（站内 + IM）。

`update_issue`

- 允许：title/description/type/severity/owner/verifier/dueDate/三列关联。
- 禁止：status/resolution/closeReason/verifiedAt（走 transition/UI）。
- 改负责人/验证人需 `test_lead` 或项目负责人；普通负责人只能改描述/严重度？定义：owner 可改描述/严重度；改 owner/verifier 需更高权限。

`comment_issue`

- 1–500 字；支持 @姓名；不支持附件（附件走 UI）。
- 评论会重置响应 SLA（若尚未响应）。

`verify_issue`

- 仅 `resolved → verified`；`confirm=true`。
- 身份：verifier/reporter/test_lead；owner 禁止；无 `issue:verify` 但为 verifier 可通过身份。
- 不支持 close/reopen；提示去 UI。

---

## 7. 参数与返回规范

### 7.1 信封

成功：

```json
{
  "ok": true,
  "data": {},
  "meta": {
    "tool": "list_issues",
    "requestId": "mcp_...",
    "durationMs": 42,
    "scope": "department",
    "degraded": false,
    "nextPage": 2
  }
}
```

失败：

```json
{
  "ok": false,
  "error": {
    "code": "MCP_SCOPE_DENIED",
    "message": "令牌 scope 不足：issues:write",
    "retryable": false,
    "hint": "请在 PMS 令牌页补充 scope 或改用只读工具"
  }
}
```

### 7.2 分页

- 入参 `page`（从 1）、`size`（默认 20，最大 50）。
- 返回 `data.items`、`meta.total`、`meta.nextPage`（无下一页为 `null`）。
- 列表只返回摘要字段；详情才返回完整字段。
- 排序固定：更新时间倒序 / 严重度 / 截止日，不接受任意排序字段。

### 7.3 字段裁剪

- 不返回密码、令牌、hash、内部路径、完整描述列表、附件二进制。
- 长文本默认截断 500 字，返回 `truncated:true`；详情可 `includeFullText=true`（最大 5000 字）。
- 关联只返回 `{id,code,title,status}`，不递归展开。

---

## 8. 审计

每次调用写 `mcpToolCalls`（P0a 字段）：

| 字段 | 内容 |
| --- | --- |
| `requestId` | 调用 ID |
| `toolName` | 工具名 |
| `actor/actorType/actorUserId` | 令牌用户 |
| `tokenId` | 令牌 |
| `argsDigest` | 排序 JSON 的 SHA-256 + 关键字段摘要；不存正文 |
| `entityType/entityId` | 目标实体 |
| `status` | `success/failed/denied` |
| `result` | 结果摘要（ID/计数/状态） |
| `errorCode` | 失败码 |
| `durationMs/client/ip/createdAt` | — |

- 写操作与业务审计同事务；`mcpToolCalls` 写失败 → 回滚。
- 读调用审计失败不阻断返回，但记录 stderr 并计数告警。
- `token.lastUsedAt` 最多每 5 分钟更新一次。
- 敏感参数（description/comment）只存长度与前 20 字摘要。

---

## 9. 错误码

| 错误 | 触发 |
| --- | --- |
| `MCP_TOKEN_MISSING` | 无 Bearer |
| `MCP_TOKEN_INVALID` | 哈希不匹配 |
| `MCP_TOKEN_EXPIRED` / `MCP_TOKEN_REVOKED` | 过期/吊销 |
| `MCP_USER_DISABLED` | 用户停用/离职 |
| `MCP_SCOPE_DENIED` | scope 不足 |
| `MCP_TOOL_UNKNOWN` | 工具不存在 |
| `MCP_VALIDATION_ERROR` | 参数不合法 |
| `MCP_NOT_FOUND` | 不存在/不可见 |
| `MCP_CONFLICT` | 乐观锁/状态冲突 |
| `MCP_CONFIRMATION_REQUIRED` | 缺 `confirm` |
| `MCP_IDEMPOTENCY_MISMATCH` | 幂等键参数不一致 |
| `MCP_ACTION_FORBIDDEN` | 写边界外（如 done/100%） |
| `MCP_RATE_LIMITED` | 读 60/min、写 10/min |
| `MCP_FEATURE_DISABLED` | P5/工作区未启用 |
| `MCP_UPSTREAM_ERROR` | PMS API 5xx |
| `MCP_AUDIT_FAILED` | 审计写失败（写操作回滚） |

---

## 10. 迁移与开关

- MCP server 配置改 Bearer：`PMS_MCP_TOKEN`/`PMS_MCP_TOKEN_FILE`；移除 `PMS_MCP_ACTOR`/`PMS_MCP_API_KEYS` 默认路径（保留 dual 兼容开关 `PMS_MCP_LEGACY_IDENTITY=1`）。
- 新工具按域逐步注册；未实现域返回 `MCP_FEATURE_DISABLED`，不返回空数组冒充成功。
- 开关：
  - `PMS_MCP_TOOLS_V2=1|0`（0：只保留原 4 工具）
  - `PMS_MCP_WRITE=1|0`（0：写工具 403，只读可用）
  - `PMS_MCP_RATE_LIMIT=1|0`
- 回滚：关闭 V2 即回 4 工具；令牌/审计表不动。
- 验收：原 4 工具行为不回归；新工具按 scope/范围正确；审计全量；写确认/幂等生效。

---

## 11. 验收

- [ ] 无令牌/伪造/过期/吊销均 401 对应码；工具参数不能改 actor。
- [ ] 26 个工具按 scope 正确放行/拒绝；越权 403，不可见 404。
- [ ] `dataScope` 与项目成员裁剪：跨部门/非成员列表不出现、详情 404。
- [ ] 写工具缺 `confirm` 400；乐观锁冲突 409；幂等重放不重复写。
- [ ] `update_task_progress` 不能写 100%/done；有 pending 验收拒绝。
- [ ] `verify_issue` 仅验证人/reporter/test_lead 且非 owner；跨状态拒绝。
- [ ] 周报/发布只读；审批/发布/回滚/删除工具不存在。
- [ ] 每次调用均有 `mcpToolCalls`；写操作审计失败回滚。
- [ ] 分页/字段裁剪/长文本截断符合契约；`degraded` 正确标注。
- [ ] 原 4 工具回归通过；`PMS_MCP_TOOLS_V2=0` 可回滚。

---

## 12. 待拍板

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | 是否保留 `x-pms-user` 过渡 | A 仅 dual 且默认关；B 完全移除 | **A**：灰度期兼容 |
| Q2 | `verify_issue` 是否开放 | A 开放且需 confirm；B 只读 | **A**：用户明确列入目录 |
| Q3 | 任务进度写回是否进日报 | A 是；B 只改任务 | **A**：沿用唯一进度来源 |
| Q4 | 列表分页上限 | A 50；B 100 | **A**：控制上下文 |
| Q5 | 长文本默认截断 | A 500 字；B 1000 字 | **A** |
| Q6 | 服务令牌能否读 | A 只读；B 全部禁止 | **A**：工作区服务需要读 |
| Q7 | 写频率限制 | A 10/min/token；B 30/min | **A** |
