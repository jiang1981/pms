# PMS MCP Server 实现说明

> 本文按 `mcp-server/` 当前代码重写，替代此前按设想工具集编写的设计稿。
> 对应实现：`pms-mcp-server@0.1.0`（`mcp-server/src/`，`@modelcontextprotocol/sdk ^1.32.2` + `zod ^4.1.0`）。
> 原则：只描述已经写进代码的行为；尚未拍板的方案统一放在第 11 节「待定项」，不视为已实现。

---

## 1. 实现概况

| 项目 | 现状 |
|---|---|
| 进程入口 | `mcp-server/src/index.ts`，构建产物 `dist/index.js` |
| 语言/构建 | TypeScript strict（`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`），`tsc -p tsconfig.json` |
| 传输 | **stdio**（`StdioServerTransport`），无 HTTP/SSE 入口 |
| 身份 | 进程环境变量绑定，工具参数不能指定操作人 |
| 工具数 | **4 个**：`get_my_workspace`、`list_my_tasks`、`get_project`、`create_issue` |
| resources | **0 个**（未注册） |
| prompts | **0 个**（未注册） |
| 日志 | 仅写 stderr（启动信息与错误），stdout 留给 MCP 协议 |

源码结构：

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 创建 `McpServer`、注册 4 个工具、字段裁剪、成功/失败信封 |
| `src/config.ts` | 读取 `PMS_*` 环境变量并解析身份，配置不合法直接抛错 |
| `src/pmsClient.ts` | 封装 `fetch`：注入身份头、超时、JSON 解析、HTTP 错误转换 |
| `src/errors.ts` | 把 HTTP/网络/配置错误归一为 `kind + retryable + businessCode + hint` |
| `dist/` | 构建产物（`dist/` 已被根 `.gitignore` 忽略，不入库） |

---

## 2. 传输与运行

- 唯一传输方式是 **stdio**：`main()` 里 `new StdioServerTransport()` 后 `server.connect(transport)`；没有监听端口，也没有 `fetch`/SSE 路由。
- 启动失败（配置错误等）打印到 stderr 并 `process.exit(1)`。
- 运行前置：PMS 后端可访问（默认 `http://localhost:3001`）。

```bash
# 构建与启动
cd mcp-server
npm install
npm run build
node dist/index.js
```

客户端配置示例（stdio 子进程，环境变量见第 3 节）：

```json
{
  "mcpServers": {
    "pms": {
      "command": "node",
      "args": ["<repo>/mcp-server/dist/index.js"],
      "env": {
        "PMS_API_BASE_URL": "http://localhost:3001",
        "PMS_MCP_TOKEN": "pms_pat_..."
      }
    }
  }
}
```

---

## 3. 认证与身份

身份**只能**来自每用户 `apiTokens` 的 Bearer 令牌；工具入参中没有 `actor`/`user` 一类字段，也不允许用环境变量直接指定姓名。

| 环境变量 | 必填 | 默认 | 作用 |
|---|---|---|---|
| `PMS_API_BASE_URL` | 否 | `http://localhost:3001` | 后端地址，尾部 `/` 会被剥离 |
| `PMS_MCP_TIMEOUT_MS` | 否 | `15000` | 单次请求超时（`AbortSignal.timeout`） |
| `PMS_MCP_TOKEN` | 是 | 无 | 用户在 PMS 登录后签发的 `pms_pat_...` 明文令牌 |
| `PMS_MCP_TOKEN_FILE` | 否 | 无 | 从 0600 文件读取令牌，优先于 `PMS_MCP_TOKEN` |
| `PMS_MCP_CLIENT_NAME` | 否 | `pms-mcp-server/0.1.0` | 审计用客户端标识 |

规则：

- 启动时必须存在令牌；缺失、格式不对直接 `PmsConfigError` 退出。
- 所有 HTTP 请求由 `PmsClient` 附加：

| 请求头 | 值 |
|---|---|
| `accept` | `application/json` |
| `authorization` | `Bearer <PMS_MCP_TOKEN>` |
| `x-pms-mcp-tool` | 当前工具名，用于后端 `mcpToolCalls` 审计 |
| `x-request-id` | 单次工具调用 ID，便于串联日志 |
| `x-pms-mcp-client` | `PMS_MCP_CLIENT_NAME` |
| `content-type` | `application/json`（仅带 body 时） |

- 服务端按令牌绑定用户；MCP 侧不解析、不传递用户姓名，不能通过工具参数或环境变量覆盖身份。
- 令牌过期、撤销、用户停用分别返回 401；scope 不足返回 403；MCP 统一映射为 `not_found_or_no_access` 或明确错误（见第 6 节）。
- 不再有 `PMS_MCP_ACTOR`、`PMS_MCP_API_KEY`、`PMS_MCP_API_KEYS`，也不再发送 `x-pms-user`。

---

## 4. 工具清单

| 工具 | 类型 | 用途 | 实际调用的后端接口 |
|---|---|---|---|
| `get_my_workspace` | 只读 | 当前身份、角色、数据范围、权限与待办计数 | `GET /api/session`、`GET /api/session/inbox`（并行） |
| `list_my_tasks` | 只读 | 聚合当前用户在各项目中的叶子任务 | `GET /api/projects?status=all` + 逐项目 `GET /api/projects/:id` |
| `get_project` | 只读 | 项目摘要（状态/健康度/任务预览/审批中变更） | `GET /api/projects/:id` |
| `create_issue` | 写 | 登记风险、缺陷、阻塞、外部依赖 | `POST /api/issues` |

工具注解：只读工具统一 `readOnlyHint=true, destructiveHint=false, idempotentHint=true, openWorldHint=false`；`create_issue` 为 `readOnlyHint=false, destructiveHint=false, idempotentHint=false, openWorldHint=false`。

### 4.1 `get_my_workspace`

**入参**：无（`inputSchema: {}`）。

**返回 `structuredContent`**：

| 字段 | 说明 |
|---|---|
| `ok` | 固定 `true` |
| `actor` | `name`、`roleKey`、`roleLabel`、`dataScope`、`accountStatus`、`permissions`、`color` |
| `profile` | 原样透出（可能为 `null`） |
| `workspace` | 仅 `current`、`teams`；无工作空间时为 `null` |
| `inbox.unread` / `inbox.total` | 未读数与待办总数 |
| `inbox.todos[]` | `key`、`label`、`count` |
| `inbox.groups[]` | `key`、`label`、`count` |

**文本内容**：`当前用户：X（角色，数据范围 Y）。未读消息 N 条。待办：…`。

用途：写操作前确认权限；它不返回任何业务明细。

### 4.2 `list_my_tasks`

**入参**：

| 参数 | 类型 | 默认 | 约束 | 说明 |
|---|---|---|---|---|
| `projectId` | number | 无 | 正整数 | 只查某个项目 |
| `includeCompleted` | boolean | `false` | — | 是否包含进度 100% 的任务 |
| `overdueOnly` | boolean | `false` | — | 仅返回已逾期且未完成 |
| `limit` | number | `20` | 1–50 | 返回条数上限 |
| `offset` | number | `0` | ≥0 | 分页偏移 |

**实现方式（重要）**：后端没有「按责任人聚合任务」的读接口，工具用 `GET /api/projects?status=all` 取项目列表，按状态优先级（进行中 → 规划中 → 暂停 → 已完成 → 已终止）排序，最多取 **40 个项目**，每批 4 个并发请求 `GET /api/projects/:id`，拍平任务树后筛选：

- `isLeaf === false` 的分支节点跳过；
- 责任人（`assignees`/`assignee`，支持字符串分隔或对象数组）必须包含当前 `actor`；
- 按 `includeCompleted`、`overdueOnly` 过滤（逾期判定：有截止日期、进度 < 100、截止日早于服务端本地今天）；
- 排序：截止日期升序（无截止日期排最后），同日期按 `P0 → P3`。

**返回 `structuredContent`**：

| 字段 | 说明 |
|---|---|
| `items[]` | 任务精简结构，字段见下表 |
| `page` | `total`、`limit`、`offset`、`hasMore`、`nextOffset` |
| `degraded` | 恒为 `true`（N+1 组合查询的显式标记） |
| `source.strategy` | 固定 `projects+project-detail` |
| `source.projectsScanned` | 实际扫描项目数（≤40） |
| `source.projectsSkipped` | 详情拉取失败或被跳过的项目数 |
| `source.projectsTruncated` | 项目数超过 40 时为 `true` |
| `hint` | 建议后端补 `GET /api/me/tasks` 的提示 |

`items[]` 字段：`taskId`、`projectId`、`projectCode`、`projectName`、`title`、`status`（由进度推导 `todo`/`in_progress`/`done`）、`progress`、`assignees`、`startDate`、`dueDate`、`priority`、`blocked`、`blocker`、`overdue`、`parentId`、`isLeaf`。

**文本内容**：`共 N 个任务，返回 M 个：` + 每行 `- #id 标题｜项目｜进度%｜截止日期（已逾期）`；无结果时为 `当前没有符合条件的任务。`

### 4.3 `get_project`

**入参**：

| 参数 | 类型 | 默认 | 约束 | 说明 |
|---|---|---|---|---|
| `projectId` | number | — | 正整数、必填 | 项目 ID |
| `includeTaskPreview` | boolean | `true` | — | 是否返回任务预览 |
| `taskPreviewLimit` | number | `8` | 1–20 | 预览条数 |

**返回 `structuredContent`**：

| 字段 | 说明 |
|---|---|
| `project` | 字段裁剪后的摘要：`id/code/name/status/subState/subStateLabel/progress/taskStats/owner/priority/startDate/endDate/daysLeft/description/goal/requirementId/requirementCode/requirementTitle/isLocked/structureLocked/lockHint/nextStatuses/reviewRequiredStatuses/updatedAt`，另加 `healthKey`、`healthLabel` |
| `taskTree` | `totalNodes`、`previewCount`、`truncated` |
| `taskPreview[]` | 与 `list_my_tasks` 相同的任务精简结构 |
| `startup` | 启动确认摘要：`active/round/total/confirmed/pending/rejected/cancelled/pendingNames/initiator/waitingSince/waitingDays/myInvite`，无则为 `null` |
| `activeChange` | `id/code/status/applicant/createdAt/nodeCount/decidedCount`，无则为 `null` |
| `pendingChanges[]` | **仅 `status=reviewing`** 的变更：`changeId/code/status/reason/applicant/createdAt/itemCount/items[]/nodes[]`；`items[]` 含 `id/type/summary`，`nodes[]` 含 `id/sequence/roleKey/roleLabel/reviewers/decision/decidedBy/decidedAt/comment` |
| `changeRoles[]` | `roleKey/roleLabel/nodeType/sequence/defaultReviewers/candidateNames` |
| `links` | 提示下一步可用的工具名（`list_project_tasks`、`list_issues`、`decide_project_change`）——**当前仅有提示文本，这些工具尚未实现** |
| `hint` | 说明项目详情不含完整任务树，审批节点 ID 取自 `pendingChanges.nodes` |

项目不存在时返回 `{ ok: true, project: null }`，文本为 `未找到项目。`。

**文本内容**：`项目名（编号）状态 X，进度 N%，健康度 Y。`，附加锁定原因、审批中变更编号、启动确认状态。

### 4.4 `create_issue`

**入参**：

| 参数 | 类型 | 默认 | 约束 | 说明 |
|---|---|---|---|---|
| `title` | string | — | 2–120 字，必填 | Issue 标题 |
| `description` | string | `''` | ≤2000 字 | 问题描述与影响 |
| `type` | enum | `risk` | `risk`/`bug`/`blocker`/`dependency` | Issue 类型 |
| `severity` | enum | `P1` | `P0`–`P3` | 优先级 |
| `projectId` | number | 无 | 正整数 | 关联项目（可选） |
| `owner` | string | 当前用户 | 非空 | 负责人姓名 |
| `dueDate` | string | 无 | `YYYY-MM-DD` | 目标解决日期 |

**行为**：`POST /api/issues`，提出人固定为当前用户；`owner` 不传时后端按当前用户处理。**没有幂等键**，重复调用会生成多条 Issue。

**返回 `structuredContent.issue`**：`id/code/title/type/severity/status/owner/reporter/projectId/projectName/dueDate/createdAt`。

**文本内容**：`已登记 Issue XXX「标题」，当前状态 open。`

---

## 5. 返回信封

所有工具共享同一套返回结构，成功与失败都同时提供文本与结构化内容：

```jsonc
// 成功
{
  "content": [{ "type": "text", "text": "人类可读摘要" }],
  "structuredContent": { "ok": true, "...": "业务字段" }
}

// 失败
{
  "content": [{ "type": "text", "text": "操作失败：<hint>" }],
  "structuredContent": {
    "ok": false,
    "error": {
      "kind": "conflict",
      "retryable": false,
      "hint": "项目有变更正在审批，写操作被锁定；等审批结束后重试。",
      "httpStatus": 409,
      "businessCode": "CHANGE_REVIEWING",
      "upstreamMessage": "…原始后端提示…"
    }
  },
  "isError": true
}
```

`error` 字段：

| 字段 | 说明 |
|---|---|
| `kind` | 9 类之一，见第 6 节 |
| `retryable` | 是否建议重试 |
| `hint` | 面向 agent/用户的中文处置建议 |
| `httpStatus` | 对应 HTTP 状态码；配置/网络错误为 `null` |
| `businessCode` | 稳定业务码（由状态码与后端中文提示推导） |
| `upstreamMessage` | 后端原始提示；数据范围类 403 会置空以避免泄露 |

---

## 6. 错误映射

| 场景 | kind | retryable | businessCode |
|---|---|---|---|
| 配置非法（身份缺失、映射 Key 不存在、JSON 非法） | `config_error` | 否 | `MCP_CONFIG_INVALID` |
| 无法连接后端 / 超时 | `upstream_unavailable` | 是 | `UPSTREAM_UNREACHABLE` |
| 401 | `auth_required` | 否 | `UNAUTHENTICATED` |
| 403（提示含「没有「xx」权限」） | `missing_permission` | 否 | `MISSING_PERMISSION` |
| 403（其余，按数据范围处理并模糊化提示） | `not_found_or_no_access` | 否 | `OUT_OF_SCOPE` |
| 404 | `not_found_or_no_access` | 否 | `NOT_FOUND` |
| 409 | `conflict` | 否 | 见下表 |
| 429 | `rate_limited` | 是 | `RATE_LIMITED` |
| 400 / 422 | `validation` | 否 | 见下表 |
| ≥500 | `server_error` | 是 | `UPSTREAM_SERVER_ERROR` |
| 其它未识别错误 | `server_error` | 否 | `UNEXPECTED_HTTP_STATUS`；内部异常为 `MCP_INTERNAL_ERROR` |

409 的业务码由后端中文提示正则推导（后端目前没有稳定 `code` 字段）：

| 提示关键词 | businessCode | hint 摘要 |
|---|---|---|
| 尚未启动 / 未启动 | `PROJECT_NOT_STARTED` | 先走启动确认流程 |
| 启动确认 | `STARTUP_CONFIRMING` | 项目锁定，等确认结束 |
| 变更审批中 / 变更评审中 / 正在做…变更 | `CHANGE_REVIEWING` | 变更审批期间禁止写入 |
| 终态 / 已中止 / 已归档 | `PROJECT_TERMINAL` | 终态需走项目变更 |
| 锁定 / 不能直接修改 / 需发起…变更 | `PROJECT_LOCKED` | 结构锁定，需变更审批 |
| 按角色顺序 / 按评审链路顺序 / 请先完成 | `FLOW_SEQUENCE` | 只能处理当前待办节点 |
| 已存在 / 重复 / 已有审批结论 | `DUPLICATE` | 先读最新状态 |
| 其它 | `BUSINESS_CONFLICT` | 刷新对象状态后重试 |

400/422 的 `businessCode`：`REQUIRED_FIELD_MISSING`（必填缺失）、`INVALID_MEMBER`（非成员/评审人）、`INVALID_DATE`（日期）、`OUT_OF_RANGE`（范围/超出）、兜底 `VALIDATION_FAILED`。

维护注意：409/400 的分类依赖后端中文提示文本，后端文案变化会直接影响 `businessCode`，改动后端提示时需同步 `src/errors.ts`。

---

## 7. 分页

| 场景 | 分页方式 |
|---|---|
| `list_my_tasks` | 唯一真正分页的工具：`limit`（1–50，默认 20）+ `offset`（≥0），返回 `page.total/limit/offset/hasMore/nextOffset`，在 MCP 侧对聚合结果切片 |
| `get_project` | `taskPreviewLimit`（1–20，默认 8）只是**预览截断**，`taskTree.truncated` 标记是否还有更多；不是分页 |
| `get_my_workspace` | 不分页：`inbox.todos`/`groups` 按后端聚合结果全量返回 |
| `create_issue` | 不分页 |

其它页面级列表（项目、需求、Issue、日报、软件等）目前没有对应工具，因此也谈不上分页策略；是否补齐见第 11 节。

---

## 8. resources 与 prompts 现状

- **resources：未实现。** 代码中没有 `registerResource`，客户端不会看到 `resources/list`、`resources/templates/list` 能力；项目、任务、Issue 只能通过上述 4 个工具读取。
- **prompts：未实现。** 没有 `registerPrompt`，也没有内置提示词模板。
- SDK 版本（`@modelcontextprotocol/sdk ^1.32.2`）本身支持这两类能力，但当前实现未使用；如需提供（例如「项目周报模板」「Issue 分诊提示词」），属于新增能力。
- 也没有 sampling、elicitation、roots 等其它 MCP 能力的使用。

---

## 9. 依赖的后端接口

当前实现**没有新增或修改任何后端接口**，全部复用现有 REST：

| 接口 | 使用方 | 读取内容 |
|---|---|---|
| `GET /api/session` | `get_my_workspace` | `actor`、`profile`、`workspace` |
| `GET /api/session/inbox` | `get_my_workspace` | `unread`、`total`、`todos`、`groups` |
| `GET /api/projects?status=all` | `list_my_tasks` | `projects[]`（id/name/code/status） |
| `GET /api/projects/:id` | `list_my_tasks`、`get_project` | `project`（含 `tasks` 树、`health`）、`startup`、`changes`、`changeRoles` |
| `POST /api/issues` | `create_issue` | 创建结果 `issue` |

---

## 10. 已知缺口（实现层面）

1. **缺「我的任务」聚合接口**：`list_my_tasks` 只能项目列表 + 项目详情组合查询，存在 N+1 请求、40 个项目上限，并显式返回 `degraded: true`。建议后端新增 `GET /api/me/tasks?status=&projectId=&limit=&offset=`。
2. **后端 409 无稳定错误码**：只能按中文提示正则归类，文案调整会弱化映射准确性。
3. **工具覆盖窄**：仅 4 个工具；项目变更审批、需求评审、日报/点检、软件版本发布等写操作都没有暴露。
4. **`get_project.links` 指向尚未实现的工具**（`list_project_tasks`、`list_issues`、`decide_project_change`），当前只是提示文本，调用会失败。
5. **`create_issue` 无幂等键**：重复调用会产生多条记录。
6. **MCP 侧审计与限流**：后端已规划 `mcpToolCalls`（身份、tokenId、目标实体、参数摘要、结果、耗时）；MCP 侧需传 `requestId` 与客户端标识，并遵守后端限流。
7. **无 resources/prompts**：见第 8 节。

---

## 11. 待定项（尚未拍板）

以下议题均有讨论，但**没有做出决定**，代码也**没有**按任一方向实现；阅读时不要当作既定方案。

| # | 议题 | 现状 | 备选方向与影响 | 状态 |
|---|---|---|---|---|
| 1 | 认证方式是否改为 PAT | **已确认**：每用户 `apiTokens` + Bearer；P0 契约 §5.7、§8 已更新 | 令牌签发/吊销/过期、scope 与审计由 PMS 负责；MCP 不再用 `x-pms-user` | 已确认 |
| 2 | 传输是否改为 Streamable HTTP | 仅 stdio，单机子进程 | 改 HTTP 需增加会话管理、鉴权入口、多用户隔离与部署形态调整；客户端接入方式随之变化 | 待定 |
| 3 | 工具集是否扩到「只读 11 个 + 草稿 2 个」 | 只读 3 个 + 写入 1 个 | 需逐项定义入参/出参、权限映射、错误码与分页，并明确哪些写操作只生成草稿、何时提交 | 待定 |
| 4 | `checkin_task` 是否要做 | **未实现**（代码中不存在） | 若要写任务进度，需要点检语义、进度回写规则与幂等设计；与项目锁定/变更审批的冲突处理也要定 | 待定 |
| 5 | `create_issue` 是否保留或删除 | **已实现**并注册为唯一写工具 | 保留需补幂等与确认策略；删除则工具集回到纯只读，但失去唯一的写入入口 | 待定 |

> 说明：`checkin_task` 目前只出现在早期设想中，源码与工具注册里都没有它；`create_issue` 则是已上线的实际工具。

---

## 12. 维护约定

- 本文与 `mcp-server/src/` 同步维护：新增/删除工具、调整入参出参、修改错误映射或分页策略时，同步更新第 4、5、6、7 节。
- 待定项一旦落定，应移入正文并按实现更新，而不是继续留在第 11 节。
- 本文只描述 MCP 侧；后端路由、RBAC、数据范围与项目生命周期语义以 `server/` 实现为准。
