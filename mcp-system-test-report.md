# MCP 工具扩展系统测试报告

- 日期：2026-12-17
- 基线提交：`ccc5519`
- 被测补丁：`pms-p3-mcp-full.patch`（SHA-256 `94d880cd…5a58c`，114 文件含文档）+ 增量 `pms-mcp.patch`（SHA-256 `56e56763…6194c`，16 文件）
- 校验：两个 SHA-256 与要求一致；增量文件全部包含于全量补丁
- 工作树：`/workspace/pms-28ibeemc/mcp-test`（分支 `mcp-test`，基线 + 全量补丁，未改产品代码）
- 环境：Node v22.23.4；PMS 服务 `PORT=3321`；`mcp-server` 依赖单独安装后运行
- 单元基线：新补丁 `npm test` **201 条 / 200 pass / 1 skip / 0 fail**（首轮旧补丁为 183/182/1）

## 结论：**仍需修复（1 项 P1.5 兼容性回归）**

第二轮新补丁（`pms-mcp.patch` `ee602ef2…786c` / 全量 `fe3726e3…2436`）复验：上轮 2 项 MCP 缺陷与通知死信计数问题均已修复并验证（见「十、复验」）；新发现 1 项 **P1.5 契约回归**——`PATCH /api/issues/:id` 的 `status` 兼容映射被移除，改为 400 `ISSUE_STATUS_VIA_TRANSITION`，与 P1.5 契约「旧 PATCH 的 status 保留一版映射」冲突。其余 77 条 MCP 用例、12 条 SLA 用例、201 条 `npm test` 全部通过。

## 用例统计

| 套件 | 用例 | PASS | FAIL | BLOCKED |
|---|---|---:|---:|---:|
| MCP 工具与权限（A/B/C/D/E/F 六段） | 70 | 68 | 2 | 0 |
| P1.5 收尾回归 `p15-api` | 71 | 69 | 2 | 0 |
| P1.5 SLA 纯函数 `p15-unit` | 12 | 12 | 0 | 0 |
| **合计** | **153** | **149** | **4** | **0** |

补充观察：连续写入超过配额时返回 `MCP_RATE_LIMITED`（写 10 次/分、读 60 次/分），符合契约 §6.3；本轮通过多令牌轮转规避，未计入正式用例。

## 一、26 工具全量调用（19 只读 / 7 写）

- `tools/list` 返回 **26 个**，名称集合与契约一致；`readOnlyHint` 只读 19 / 写 7（A-01/A-02）。
- 无任何工具暴露 `actor/user/operator/onBehalfOf` 参数（A-03）；传递 `actor/user=林一` 后 `reporter` 仍为令牌用户陈晨（D-18）。
- 列表类工具统一 `page/size`：`size.max=50`、`size.default=20`、`page.default=1`（A-04）；`size=51` 被拒（B-22）；`meta.total/nextPage` 可用（B-21）；`status` 过滤 + 第二页正常（B-23）。
- 19 个只读工具逐个成功调用（B-01~B-19），覆盖工作台、需求、项目概览/下一步、任务、Issue、软件版本、升级发布、实体链路、部门看板、周报。
- 7 个写工具全部实际执行成功：草稿创建/更新、任务进度、建 Issue、更新 Issue、评论、验证（D-05/07/10/12/16/17）。

## 二、权限矩阵

| 用例 | 场景 | 结果 |
|---|---|---|
| C-01 | 仅 `project:read` 调 `list_issues` | 403 `MCP_SCOPE_DENIED` |
| C-02 | 纯读令牌调部门看板 | `MCP_SCOPE_DENIED` |
| C-03 | 跨部门非成员项目详情 | **404 `MCP_NOT_FOUND`** |
| C-04 | `list_projects` 列表裁剪 | 不含隐藏项目（3 条可见） |
| C-05 | 隐藏项目内 Issue 详情 | 404 `MCP_NOT_FOUND` |
| C-06 | admin(all) 看跨部门项目 | 陈晨 404 / 林一 ok |
| C-07 | 服务令牌 | 读 ok；写 `MCP_ACTION_FORBIDDEN` |
| C-08 | 伪造 `pms_pat_` | 401 `MCP_TOKEN_INVALID` |
| C-09 | 签发后立即吊销 | 401 `MCP_TOKEN_REVOKED` |
| C-10 | 周报只读 | 项目成员 / 部门两种范围均 ok |
| C-11 | 越权部门 ID | 拒绝（404/403） |

## 三、写安全

| 用例 | 预期 | 实测 |
|---|---|---|
| D-01/02 | 缺 confirm → 400 `MCP_CONFIRMATION_REQUIRED` | 通过（http=400） |
| D-03 | 缺 `expectedUpdatedAt` → 400 `MCP_VALIDATION_ERROR` | 通过 |
| D-04 | 过期 `expectedUpdatedAt` → 409 `MCP_CONFLICT` | 通过 |
| D-05 | 同 key 同参重放 | 两次同一需求 id，库中仅 1 条 |
| D-06 | 同 key 不同参 | 409 `MCP_IDEMPOTENCY_MISMATCH` |
| D-15 | 审计表不可用（改名 `mcpToolCalls`） | 500 `AUDIT_UNAVAILABLE`，Issue 未落库（业务回滚） |
| D-14 | `PMS_MCP_WRITE=0` | 写 403、读正常 |
| D-08 | 建单通知 owner/verifier | owner=顾行 时 1 条 `issue_assigned` 通知（recipient=顾行） |

## 四、边界拒绝

- 任务置 `done`、写 0 剩余 → `MCP_ACTION_FORBIDDEN`（E-01/E-02）。
- `update_issue` 写 `status`/`resolution` → 校验拒绝，状态不变（D-09/E-06）。
- `verify_issue` 对 open Issue → `MCP_CONFLICT`（E-04）。
- 不存在实体 → 404 `MCP_NOT_FOUND`（E-05）。
- 工具目录无审批、发布、回滚、删除、系统配置、状态流转类工具（A-06 关键词 0 命中）。

## 五、旧 4 工具与开关

- `get_my_workspace/list_my_tasks/get_project/create_issue` 结构保持（F-01~F-04）。
- `PMS_MCP_TOOLS_V2=0` 客户端只注册 4 个工具，新工具调用不可用（F-05）。
- 真实 stdio MCP 客户端（JSON-RPC over stdio，`mcp-server/dist/index.js`）成功调用 **15 个工具**（F-06）。

## 六、P1.5 收尾回归（在 MCP 构建上）

- `p15-unit` 12/12：工作日跨周末、24×7、节假日、80% 预警、逾期口径。
- `p15-api` 71 条中 69 通过：状态机、自证拦截（403/409）、证据 20MB 边界、周报结转 link、配置可写与 24×7 生效、口径一致均通过。
- 2 条失败为通知死信口径变化（见缺陷 3）。

## 七、缺陷清单

### 1. `verify_issue` 负责人自证返回 `MCP_SCOPE_DENIED`（应 `MCP_ACTION_FORBIDDEN`）— 中低

- 用例 D-13：陈晨为 Issue 负责人，调用 `verify_issue`。
- 实测：HTTP 403 被拦截（状态保持 `resolved`，安全上未被绕过），但结构化错误为 `MCP_SCOPE_DENIED`，`businessCode=OUT_OF_SCOPE`，提示“目标不存在或不在你的数据范围内”。
- 契约 §4.2/§9：owner 禁止应归为写边界 `MCP_ACTION_FORBIDDEN`；`MCP_SCOPE_DENIED` 专指令牌 scope 不足。
- 影响：Agent 会误判为“需要补 scope”，给出错误自愈建议。
- 建议：`errors.ts` 对 `ISSUE_FORBIDDEN`（403 且业务为自证/越权动作）映射到 `MCP_ACTION_FORBIDDEN`，或由服务端返回 `ISSUE_SELF_VERIFY` 供映射。

### 2. `update_task_progress` 未拦截 pending 验收 — 中

- 用例 E-03：任务存在 `taskAcceptances.result='pending'`，调用 `update_task_progress` 改剩余工时。
- 实测：200 成功写入（remaining=8），未返回 409 `MCP_CONFLICT`。
- 契约 §6.2：“任务有 pending 验收 → 409 `MCP_CONFLICT`”；工具实现只校验 done/0 剩余，未查询验收状态。
- 影响：验收审核期间 Agent 可改动进度，破坏验收快照一致性。
- 建议：写入前 `GET /api/tasks/:id` 检查 `acceptance.result==='pending'` 直接抛 409。

### 3. P1.5 通知死信阈值由 3 次改为 4 次 — 低（口径需确认）

- `p15-api` NT-05/NT-06 失败：实测第 3 次仍 `failed`（attempts=3），第 4 次才 `dead`，死信列表在第 3 次后为空。
- `server/notification-service.js` 注释改为“第 4 次仍不可投递则置 dead”；P1.5 契约 §通知为“重试 3 次（1m/5m/15m）后置 dead”。
- 影响：P1.5 验收口径与实现不一致（初始 1 次 + 重试 3 次 vs 初始 + 重试 4 次）。
- 建议：产品确认最终口径；若保留 4 次，同步更新 P1.5 契约与回归断言。

### 4. 观察项（不计缺陷）

- 创建 Issue 时为“自建自派”（reporter=owner）不发通知，仅 owner 与 reporter 不同才发 `issue_assigned`；契约“通知 owner/verifier”未强制 verifier 也收到，建议后续明确是否给验证人补发。
- 令牌上限 5 个/用户，测试脚本需轮转令牌；已在脚本中处理。

## 八、证据

工作区 `/workspace/pms-28ibeemc/mcp-runtime/`（同步共享 `pms-review/mcp-evidence/`）：

- `results-mcp.json`（70 条：68 pass / 2 fail）
- `results-p15-api.json`（71 条：69 / 2）、`results-p15-unit.json`（12 / 0）
- `r2-npm-test.txt` → `npm test` 183/182/1
- 脚本：`mcp-suite.mjs`、`p15-api-mcp.mjs`、`p15-unit-mcp.mjs`、`probe-tools.mjs`
- 夹具：项目 4、隐藏项目（部门 2，无成员）、任务（进行中/已完/待验收）、Issue（open/resolved/负责人自证）、需求草稿、升级发布、W50 周报

## 十、复验（2026-12-17，新补丁）

- 补丁：`pms-mcp.patch` SHA-256 `ee602ef237bbdad42d8587721ff8c7c006f08c04b8853b0fc27b1b495943786c`（19 文件）；全量 `pms-p3-mcp-p25-full.patch` SHA-256 `fe3726e30f920ed8309fbb084008662f913215043ac8fe85fecf85e1dd7e2436`（190 文件）。本仓无 `e1e363b/4e0193f/9343b39` 对象，按 P2 完成态等价基线 `ccc5519` 以 `git apply --3way` 应用，成功 137 文件（另排除 10 个 uiux 截图删除项，均为文档）。
- `npm test`：**201 条 / 200 pass / 1 skip / 0 fail**。
- MCP 套件：**77 条 / 77 pass / 0 fail**（新增 7 条契约细节用例）。

| 复验点 | 实测 |
|---|---|
| 1 负责人自证 | 403 `MCP_ACTION_FORBIDDEN`，`businessCode=ISSUE_FORBIDDEN`，状态保持 resolved |
| 2 pending 验收下改进度 | 409 `MCP_CONFLICT`，`businessCode=TASK_ACCEPTANCE_PENDING`，`remainingHours` 不变 |
| 3 工作区错误透传 | 429 → `MCP_RATE_LIMITED` + `businessCode=WORKSPACE_CAPACITY`；403 `PATH_ESCAPE` → `MCP_ACTION_FORBIDDEN` + `PATH_ESCAPE`；413 → `businessCode=FILE_TOO_LARGE`；415 → `businessCode=BINARY_FILE/UNSUPPORTED_FILE_TYPE`（详见 P2.5 报告） |
| 4 死信计数 | 首投 1 + 重试 3（1/5/15）= 4 次：第 2/3 次 `failed/2`、`failed/3`，第 4 次 `dead/4` 并写 `notification.dead_letter`；死信列表可查（NT-05/06 通过） |
| 5 契约细节 | `list_my_tasks` 返回工作项口径（taskId/status/progress/assignees/overdue）；`get_software_version` 含 `artifacts`；详情工具默认截断 500（`data.truncated=true`）、`includeFullText=true` 返回 1200 字且 `truncated=false`；`list_weekly_reports` 含 `confirmProgress/objections/overdue`；`update_task_progress` schema 仅 todo/in_progress/blocked（无 done） |

### 新缺陷（1 项）

**MCP-2 旧 PATCH `status` 兼容映射被移除 — 中**

- 用例 SM-07/SM-08：`PATCH /api/issues/:id {status}` 返回 400 `ISSUE_STATUS_VIA_TRANSITION`，5 次迁移均被拒，Issue 保持 open。
- 契约：P1.5 §D1/§94/§I4/§380 明确「旧 PATCH 的 status 字段保留一版：映射到对应动作；非法迁移 409 `ISSUE_STATUS_CONFLICT`」。
- 影响：按旧接口对接的前端/脚本一版兼容被破坏；P1.5 回归 69/71。
- 建议：恢复一版映射（或经产品确认后同步修订 P1.5 契约并在发布说明标注 breaking change）。
