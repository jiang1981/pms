# P2.5 临时工作区后端评审

> 评审对象：`pms-workspace.patch`（增量）与 `pms-p3-mcp-p25-full.patch`（全量）
> 契约：`pms-workspace-contract.md` v1（2026-12-17）
> 评审方式：静态走查 + 独立重建代码树 + 全量测试复跑 + 真实 HTTP / 真实本地 Git 裸镜像动态验证
> 评审日期：2026-12-17

---

## 0. 结论

**需先修。**

P2.5 的六项重点中，路径安全、仓库 allowlist/浅克隆、TTL/并发/对账、`submit_design` 草稿边界、10 工具/36 工具、开关 404 均已实测通过，实现质量整体好于预期。但仍有 3 个阻塞项：

| # | 阻塞项 | 性质 |
| --- | --- | --- |
| B1 | 项目成员（或任何非提出人）提交设计稿时，新建草稿丢失 `projectId`，且不回链原需求，设计稿脱离“需求→项目”主线 | 本轮新增功能缺陷 |
| B2 | 上一轮 MCP 评审的 B1 未关闭：服务令牌在服务端仍可写；本轮 `changes-p25.md` 所称“服务令牌写一律 403”只在工作区端点由 scope 偶然成立 | 前置门禁未关闭 |
| B3 | 审计未满足契约 §7.3 / §10：`mcpToolCalls` 无 `jobId`/`artifactId` 结构化字段，工作区调用 `entityType/entityId` 为空，`requestId` 与 `workspaceJobs` 不串联 | 验收项未达标 |

另有 4 项重要问题（磁盘配额事后检查、检索同步阻塞事件循环、同机 MVP 与契约部署模型偏差、克隆子进程清理不完整）与 9 项次要问题，见 §5、§6。

放行条件见 §8。

---

## 1. 材料校验与评审环境

### 1.1 材料

| 文件 | 文件数 | SHA-256 | 校验 |
| --- | --- | --- | --- |
| `pms-workspace.patch` | 14 | `e421f18446fb0d588bcc896e72780145f6689c1f127185da6c6302100868edbe` | ✅ 一致 |
| `pms-p3-mcp-p25-full.patch` | 123 | `b8b7fb66e0e4adef824dfe67403f6fa62cb307f1304aab05f409b42095c3282d` | ✅ 一致 |
| `changes-p25.md` | — | — | ✅ 已读 |
| `p25-test-output.txt` | 9 项 | 9 pass | ✅ 与说明一致 |
| `p25-full-test-output.txt` | 192 项 | 191 pass / 0 fail / 1 skip | ✅ 与说明一致 |

增量补丁 14 个文件：`server/workspace-service.js`、`workspace-routes.js`、`p25-flags.js`、`p25-migration.js`、`server/index.js`、`db.js`、`rbac.js`、`system-admin.js`、`mcp-server/src/index.ts`、`pmsClient.ts`、`test/p25.test.mjs`、`test/mcp.test.mjs`、`scripts/rollback-p25.mjs`、`scripts/workspace-cleanup.mjs`。

### 1.2 代码树与测试

- 基线 `10b32a8` + `pms-p15.patch` + `pms-mcp.patch` + `pms-workspace.patch`，增量补丁 `git apply --check` 通过。
- 根依赖与 `mcp-server` 依赖安装完成后，`mcp-server` 必须重新 `npm run build`；补丁不含 `dist/`，未构建会表现为 10 个工具缺失（环境问题，不是产品缺陷）。
- 复跑命令：`CI=true TZ=Asia/Shanghai node --test --test-concurrency=1 test/*.test.mjs`
- 复跑结果：**192 项 / 191 通过 / 0 失败 / 1 跳过**，与提交材料一致；`test/p25.test.mjs` 9/9 通过。

### 1.3 动态验证

自建真实服务（`PMS_P25_WORKSPACE=1`、临时 `PMS_DATA_DIR` / `PMS_WORKSPACE_ROOT` / 本地裸镜像、真实 `pms_pat_` 令牌、真实 Git clone），共 **52 项断言，51 项通过；唯一失败项即 B1**（成员提交派生需求）。证据见各节。

---

## 2. 契约 §10 验收总览

| 契约验收项 | 结果 | 说明 |
| --- | --- | --- |
| `create_workspace` 校验需求可见/成员；每用户 1、全局 4 | ✅ | 可见性 404、每用户 429 已实测；全局 4 为同一 `activeJobCount()` 逻辑，静态确认 |
| `clone_repo` 只允许 allowlist 仓库/分支；浅克隆、无子模块/LFS、commit 正确 | ✅ | `--depth 1 --single-branch --no-tags --no-recurse-submodules`；`.gitmodules`/`filter=lfs` 拒绝；重复克隆 409 |
| `read/list/search` 不能越出 `repo/`；符号链接/`.git`/密钥/二进制被拒 | ✅ | 绝对路径、`..`、反斜杠、编码穿越、符号链接、`.env`、`id_rsa`、`*.pem`、二进制、>1MB 全部按预期拒绝 |
| `write_file` 只能写 `design/`，扩展名/大小限制生效 | ✅ | `repo/`、`design/../repo`、绝对路径 403；`.exe` 415；重复 create 409；overwrite 生效 |
| `submit_design` 只生成需求草稿；人工确认前不进入评审；SHA-256 正确 | ⚠️ | 草稿边界、SHA、附件可见均通过；但**非提出人提交会新建丢失 `projectId` 的草稿（B1）** |
| TTL 到期自动销毁；重启后孤儿/缺失目录对账；配额超限停止写 | ✅ | TTL `expired` + 目录删除 + `service:workspace` 审计；重启保留活跃任务、清理孤儿、目录缺失 `WORKSPACE_MISSING`；克隆后超配额 413 + 清理 |
| 出网仅 allowlist；无 shell/构建/测试/commit 工具 | ⚠️ | 无 shell/构建/测试工具；远端仅 allowlist 主机；但本地 `mirrorPath` 未约束在镜像目录内（S6），`authRef` 未使用（I3） |
| 每次调用写 `mcpToolCalls`（含 jobId/artifactId）；提交写活动事件 | ⚠️ | 每次 Bearer 调用有审计行；`activityEvents` 有 `requirement.design_submitted`；但 `mcpToolCalls` 无结构化 jobId/artifactId（B3） |
| `PMS_WORKSPACE_ENABLED=0` 时工具禁用且无残留进程/目录 | ✅ | `/api/workspaces/*` 404 `FEATURE_DISABLED`；MCP 归一 `MCP_FEATURE_DISABLED`；关闭时未创建目录 |
| 100+ 用户下 2–4 并发稳定；磁盘/文件数不超配额 | ⚠️ | 并发上限与克隆后配额正确；但克隆期间无 `ulimit`/预检，检索为同步全仓扫描，存在可用性风险（I1、I2） |

---

## 3. 通过项与动态证据

### 3.1 目录隔离与路径安全（重点 1）

实现：`server/workspace-service.js` 的 `resolveWithin`（`:161-175`）、`assertNoSymlink`（`:177-195`）、`jobRoot`（`:150-159`）、`readFile`/`writeFile` 的独立校验。

| 探针 | 结果 |
| --- | --- |
| 任务目录权限 | `0700` |
| `repo/` 与文件权限 | `0555` / `0444`（克隆后只读） |
| `/etc/passwd`（绝对路径） | `403 PATH_ESCAPE` |
| `repo/../../etc/passwd` | `403 PATH_ESCAPE` |
| `repo\..\..\etc\passwd`（反斜杠） | `403 PATH_ESCAPE` |
| URL 编码 `repo/%2e%2e/...`（二次编码） | `404 PATH_NOT_FOUND`（按字面路径处理，未越界） |
| 单次编码 `..%2f..%2fetc` | 解码后 `403 PATH_ESCAPE` |
| `repo/.git/config` | `403 PATH_ESCAPE` |
| `repo/.env` / `repo/id_rsa` / `repo/key.pem` | `403 PATH_ESCAPE` |
| `repo/link-out.txt`（仓库内符号链接） | `403 PATH_ESCAPE` |
| `repo/logo.png`（NUL/二进制） | `415 BINARY_FILE` |
| `repo/big.txt`（1.5MB） | `413 FILE_TOO_LARGE` |
| 正常读取 `repo/src/app.ts` | `200` |
| 写 `repo/hack.md` / `design/../repo/hack.md` / `/tmp/hack.md` | 均 `403 PATH_ESCAPE` |
| 写 `design/a.exe` | `415 UNSUPPORTED_FILE_TYPE` |

补充：`list_files` 跳过 `.git`/`node_modules`/`vendor`/`dist`/二进制；`search_code` 只搜文本、字面匹配、不含 `.env`。

### 3.2 仓库 allowlist、固定分支、浅克隆与出网（重点 2）

- 仓库必须在 `codeRepositories` 且 `enabled=1`；不在列表 `403 REPO_NOT_ALLOWED`。
- 分支必须命中 `allowedBranches`（空则仅默认分支）；`release-x` → `400 BRANCH_NOT_ALLOWED`。
- 克隆参数实测为：`--depth 1 --single-branch --branch <branch> --no-tags --no-recurse-submodules`，并设置 `core.hooksPath=/dev/null`、`submodule.recurse=false`。
- Git 环境：`GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=/dev/null`、`GIT_TERMINAL_PROMPT=0`、`GIT_ASKPASS=/bin/false`、`GIT_SSH_COMMAND=false`、`GIT_LFS_SKIP_SMUDGE=1`。
- 克隆后检测 `.gitmodules` 与 `filter=lfs`；命中则失败并清理。
- 同一任务成功克隆一次；再次克隆 `409 ALREADY_CLONED`。
- 远端 `http(s)` 必须命中 `PMS_WORKSPACE_EGRESS_ALLOWLIST` 主机；否则 403。
- 无 shell、无构建、无测试、无 `git push`/`commit` 工具与代码路径。

### 3.3 TTL、并发、配额、对账与审计（重点 3）

- TTL 默认 60，允许 15–60，不可续期；越界 `400 WORKSPACE_TTL_INVALID`。
- 到期任务：`expired` + 删除目录 + `systemAuditLogs`（`actor=service:workspace`），已实测。
- 每用户活跃 1：第二次创建 `429 WORKSPACE_CAPACITY`，已实测；全局 4 为同一计数函数。
- 克隆后立即 `du`/文件数检查；超限 `413 WORKSPACE_QUOTA_EXCEEDED` + `quota_exceeded` + 删除目录 + 审计，已实测。
- 启动对账：活跃但目录缺失 → `failed/WORKSPACE_MISSING`；终态残留目录删除；孤儿目录（DB 无任务且 >1 小时）删除；测试 6 覆盖并通过。
- 审计动作覆盖创建/克隆/写稿/提交/销毁/过期/配额/对账/孤儿；`submit_design` 另写 `activityEvents`（payload 仅 jobId、附件数、SHA 列表，不含代码内容）。
- HTTP 侧 `mcpCallAudit` 对所有 Bearer 请求落 `mcpToolCalls`，写操作先插 `pending`，审计失败 fail-closed。

### 3.4 `submit_design` 草稿边界与产物（重点 4）

- 返回 `draft:true` 与人工确认提示；需求状态保持 `draft`；未创建评审节点；负责人不变。
- 附件逐个计算 SHA-256，复制到 `data/uploads`，`workspaceArtifacts.status='submitted'`，回填 `requirementAttachmentId`。
- 产物仅允许 `design/` 下 md/txt/pdf/png/jpg/jpeg/json/yaml；单文件 ≤10MB、最多 10 个、合计 ≤50MB；空产物 400，来自 `repo/` 403。
- 实测两个产物 SHA 与写入一致，需求备注附件可见，活动事件与审计落库。

### 3.5 工具、令牌、confirm/幂等、开关（重点 5）

- MCP 工具唯一名称 **36 个**（含既有 4 个兼容工具），其中工作区 10 个：`create_workspace`、`get_workspace`、`destroy_workspace`、`list_repositories`、`clone_repo`、`list_files`、`search_code`、`read_file`、`write_file`、`submit_design`。
- 工作区路由仅接受 Bearer：会话 Cookie → `401 WORKSPACE_TOKEN_REQUIRED`。
- 仅 `workspace:read` 的令牌写 → `403 TOKEN_SCOPE_FORBIDDEN`；仅 `workspace:write`/`read` 均可正常调用。
- 写工具缺 `confirm` → `400 MCP_CONFIRMATION_REQUIRED`；缺/短 `Idempotency-Key` → `400 MCP_IDEMPOTENCY_KEY_REQUIRED`；同键同参 → `idempotent-replayed: true`（实测创建回放）。
- `PMS_MCP_TOOLS_V2=0` 时只注册 4 个旧工具（代码门控）；`PMS_P25_WORKSPACE=0` 时 HTTP 404 `FEATURE_DISABLED`、MCP `MCP_FEATURE_DISABLED`，关闭时未创建目录（实测）。
- 迁移写入 `p2.5.workspace` / `p2.5.repositories` / `p2.5.artifacts`，三表与索引齐全；`developer/teamManager/tester` 幂等补 `workspace:use`；`workspaceService` 角色与 `service:workspace` 账号创建；重启幂等通过。
- 回滚脚本 `rollback-p25.mjs --export-only` 导出元数据；清理脚本 dry-run 通过。

---

## 4. 阻塞项

### B1　项目成员提交设计稿会派生“脱离项目”的重复需求

**契约依据**：§7.2“现有需求 `status=draft` 且用户可编辑 → 追加附件与说明；否则新建”，以及产品基线“需求 → 项目 → 问题 → 版本可追溯”。

**代码位置**：
- `server/workspace-service.js:938-960` `ensureDraftRequirement`：只有 `requirement.status==='draft' && requirement.proposer===req.actorName` 才追加；否则新建。
- 新建 SQL `server/workspace-service.js:950-955` 只写 `code/title/description/category/priority/source/proposer/...`，**没有写 `projectId`**，也没有任何“来源需求”字段。
- `create_workspace` 明确允许项目成员（`:471-479`），因此“成员为他人需求建工作区”是受支持路径。

**动态证据**（真实 HTTP）：
- 需求 #8：`proposer=陈晨`、`projectId=PM-P25-DYN`、`status=draft`；周扬为该项目的 `projectMembers`。
- 周扬创建并克隆工作区 → 写 `design/member.md` → `submit_design`：`200`、`created=true`、`requirementId=9`。
- 新需求 #9：`projectId=null`、`proposer=周扬`、`source=agent_workspace`；原需求 #8 仍为 `draft`，未被追加附件。
- 结果：设计稿挂在一个不属于任何项目的新草稿上，需求详情页看不到，项目链路断开。

**影响**：这是“Agent 产出设计稿 → 需求草稿”的核心出口；在项目成员协作场景（create_workspace 明确支持）会稳定产生重复、脱离项目的草稿，直接破坏需求→项目可追溯性。

**修复建议**：
1. 新建草稿时写入 `projectId: job.projectId`；
2. 增加来源关联（如 `sourceRequirementId` 或备注/活动 payload 记录原需求 id）；
3. 明确“可编辑”的判定：提出人、项目负责人、具备 `requirement:create` 的项目成员是否可追加；若允许追加，应直接复用原需求而不是派生新草稿；
4. 补一条“项目成员提交”的集成测试。

---

### B2　上一轮 MCP 阻塞项 B1 未关闭：服务令牌服务端仍可写

**背景**：上一轮 `mcp-backend-review.md` 的放行条件是“B1–B3 与 I1–I4 关闭后复评即可放行工作区”。本轮增量补丁未触及 `server/mcp-auth.js` / `server/mcp-tools.js` 的相关逻辑，`changes-p25.md` 却声明“服务令牌写一律 403”。

**代码位置**：
- 服务令牌 scope 含 `issue:write`：`server/mcp-auth.js:236`。
- 服务端 scope 守卫只做域匹配，不判断 `kind`：`server/mcp-auth.js:357-390`；`mcpContractGuard` 只判断 `authMode==='token' && tokenId`（`server/mcp-tools.js:79-82`）。
- 只读拦截仅在 MCP 客户端：`mcp-server/src/index.ts:337-344`（`tokenKind !== 'pat'`）。

**动态证据**：
- 服务令牌 `GET /api/workspaces/repositories` → `403 TOKEN_SCOPE_FORBIDDEN`（工作区端点因无 `workspace:*` scope 而安全）。
- 同一服务令牌 + 契约头 + `confirm` + 幂等键 `POST /api/issues` → **`201`**，Issue #8 落库，`reporter=service:mcp-service`。
- 即：`changes-p25.md` 的表述只在 `/api/workspaces` 由 scope 偶然成立，并非服务端按令牌类型拒绝写。

**影响**：
- 上一轮门禁未关闭，按既定放行条件不应进入工作区阶段；
- 契约 §3.1/§3.2 预期工作区服务使用服务令牌（未来 `service:workspace`）。若拆分时沿用“客户端拦截 + scope”模式，任何拿到服务令牌的进程都可绕过 MCP 直接写业务；
- `service:workspace` 账号目前没有签发令牌的入口，也没有 `/internal/*` 端点（见 I3）。

**修复建议**：在 `enforceTokenScopes`（或独立的 `tokenKindGuard`）对 `kind==='service'` 的非 GET/HEAD 请求统一返回 `403 MCP_ACTION_FORBIDDEN`，白名单仅保留契约明确允许的服务写（当前无）；补服务端测试。

---

### B3　审计未满足契约 §7.3 / 验收 §10 的 jobId/artifactId 串联

**契约依据**：§7.3“每次 `submit_design` 写 `mcpToolCalls`（`workspaceJobId/artifactId`）+ `systemAuditLogs`”；§10“每次调用写 `mcpToolCalls`（含 jobId/artifactId）”。

**代码位置**：
- `mcpToolCalls` 表结构无 jobId/artifactId 列：`server/db.js:2987-3009`。
- `detectEntity` 只识别数字 id 的 `/api/(projects|issues|requirements|tasks|daily-reports|software)/(\d+)`：`server/mcp-auth.js:410-431`；`/api/workspaces/<jobKey>/...` 不匹配，payload 也不识别 `jobId`，因此 `entityType/entityId` 恒为空。
- `workspaceJobs.requestId` 取 `x-request-id` 或 `auditContext.requestId`（`server/workspace-service.js:532`），而 MCP 客户端发送的是 `x-pms-mcp-request-id`（`mcp-server/src/pmsClient.ts:96`）；`auditContext` 只读 `x-request-id`（`server/audit-write.js:27-30`），两套 requestId 不相等。
- `systemAuditLogs` 的提交记录只写“附件数”，不写 artifactId（`server/workspace-service.js:1088-1098`）。

**动态证据**：
- 工作区调用审计行示例：`toolName=create_workspace, path=/api/workspaces, entityType='', entityId=''`。
- `submit_design` 调用行同样 `entityType/entityId` 为空；jobKey 只出现在 `path` 中；`workspaceArtifacts` 有 artifact id，但审计行无对应字段。

**影响**：Agent 的“哪个 job、提交了哪些附件”需要人工按 `path` + 时间 + `workspaceArtifacts` 反查，不能按契约一键串联；`workspaceJobs.requestId` 与 `mcpToolCalls.requestId` 也不能 join。

**修复建议**：
1. 审计实体识别支持 `/api/workspaces/:jobKey`（`entityType='workspaceJob'`，`entityId=jobKey`），`submit_design` 响应/请求补充 artifactId 列表；
2. `mcpToolCalls` 增加 `workspaceJobId`/`artifactId` 或在 `result` 中结构化写入；
3. `auditContext` 兼容 `x-pms-mcp-request-id`，保证 `workspaceJobs.requestId` 与 `mcpToolCalls.requestId` 同源；
4. 补一条审计串联断言。

---

## 5. 重要问题（放行前需有明确结论）

### I1　磁盘配额是“克隆后检查”，克隆期间无硬上限

- `clone` 完成并 `makeReadOnly` 后才 `measureTree` 检查 5GB/2 万文件（`server/workspace-service.js:617-634`）；`runGit` 未设置 `ulimit -f`/cgroup（`:361-378`）。
- `codeRepositories.maxSizeMb`（迁移 `server/p25-migration.js:105`）只展示，未参与任何校验（`grep` 仅见迁移、视图、MCP pick）。
- 契约 §6.4 明确“不做 cgroups；用 `du`/`find` + 进程 `ulimit`，超限终止”。当前在“克隆完成后”才终止，一个超大仓库可在 5 分钟克隆窗口内写满磁盘；pms 的 SQLite、上传目录、日志同盘，可能连带主服务不可用。
- 建议：克隆前用镜像 `du` 预检；对 git 子进程设置 `ulimit -f`（按任务配额折算）；或把工作区根放到独立配额卷。

### I2　`search_code` / `measureTree` 同步阻塞事件循环

- `searchCode` 递归 `readdirSync` + `readFileSync` 全仓扫描（`server/workspace-service.js:755-837`），只限制命中数（默认 50/最大 200），**没有扫描字节数/时间上限**；无命中时会读完整个仓库（配额上限 5GB）。
- `measureTree`（`:197-226`）、`makeReadOnly`（`:260-288`）同样是同步递归。
- 同机 MVP 下，这些同步操作与 pms 的 Express/SSE/前端请求共享事件循环；一个 5GB 仓库的检索可能让整个 PMS 卡住数秒到数十秒。
- 契约 §10 要求“100+ 用户下 2–4 并发稳定”，当前测试仓库很小，未覆盖该场景。
- 建议：给检索加“最大扫描字节/文件数/耗时”上限并提前返回 `truncated`；将扫描放入 `worker_threads` 或独立工作节点；至少加请求级超时。

### I3　同机 MVP 与契约部署/账号模型的偏差

契约 §3.1/§3.2 的模型是“独立工作区服务进程 + OS 账号 `pms-workspace` + `service:workspace` 服务令牌 + `/internal/*` 端点 + 仓库 token”。当前实现：

- 工作区逻辑直接跑在 pms 进程内，`workspace-service.js:5-10` 直接 import `db`、`audit-write`、`data-scope`、`rbac`；路由挂在 `/api/workspaces`（`server/index.js:504`）。
- 未创建/使用低权限 OS 账号；`git` 以 pms 进程身份运行，拥有 DB、审批、制品、令牌同权限。
- 未实现 `/internal/workspaces/*`；`service:workspace` 账号（`server/p25-migration.js:56-91`）已建但无令牌签发入口、无调用方。
- `authMode/authRef`（`p25-migration.js:102-103`）未参与克隆；私有仓库无法认证，契约 §3.2“仓库 token 只读、单 job、TTL、销毁时吊销”未实现。
- `changes-p25.md` §7 已声明这是“同机 MVP，后续按契约拆分”，属于**已知偏差**，不是隐藏缺陷。

**风险**：仓库内容是不可信输入，`git`/文件解析与主服务同权限；一旦 git 或解析链出现 RCE，攻击面等于 pms 主进程。当前补偿控制是“不执行 shell/构建”、hooks 关闭、路径隔离、只读克隆。对内部可信仓库 + 灰度启用可接受，但生产启用前应至少：独立 OS 账号 + systemd 加固（`NoNewPrivileges`/`ProtectSystem`/`ProtectHome`/`ReadWritePaths`），或按 I3 拆出独立节点。详见 §7。

### I4　克隆子进程只杀父进程，清理脚本无法杀运行中服务的 git

- `runGit` 超时/销毁时 `child.kill('SIGKILL')`（`server/workspace-service.js:383-391`、`:1128-1137`），只杀 `git` 父进程，未按进程组杀 `git-remote-*`/`index-pack` 等子进程。
- `scripts/workspace-cleanup.mjs:37` 在独立进程调用 `destroyAllWorkspaces`，其 `activeClones` 为空，**无法终止 pms 服务进程内的克隆子进程**；脚本注释“终止克隆进程”只在同进程成立。
- 影响：回滚脚本建议“先停服务再清理”时无问题；若在线执行，克隆可能继续写入已删除目录，留下孤儿 git 进程/磁盘占用，依赖后续对账。
- 建议：`spawn(..., { detached: true })` + `process.kill(-pid)`，或记录并清理子进程；清理脚本在服务运行时改为调用管理端点。

---

## 6. 次要问题

| # | 问题 | 位置 | 建议 |
| --- | --- | --- | --- |
| S1 | `workspaceArtifacts` 直接写 `submitted`，未走契约 §7.2 的 `draft → submitted`，`rejected` 状态无入口 | `server/workspace-service.js:1039-1063` | 明确是否需要人工拒绝流转；若不需要，契约同步收敛 |
| S2 | 配额复测按 `scanMs`（默认 5 分钟）执行，契约 §6.4 写“每 60 秒” | `server/p25-flags.js:91`、`workspace-service.js:1182-1191` | 调低扫描周期或在契约中改为 5 分钟；克隆后已立即检查，风险有限 |
| S3 | 令牌作用域 UI 保留 `workspace:create`，但 `SCOPE_PATTERN` 只认 `read/write`，`PATH_DOMAIN` 也只认 `workspace:read/write`；该选项签出的令牌实测访问工作区 `403 TOKEN_SCOPE_FORBIDDEN` | `server/system-admin.js:143`、`server/mcp-auth.js:50,72` | 删除该死选项，或将其映射为 `workspace:write` |
| S4 | `list_files` 无 `path` 时从 job 根开始，而非严格 `repo/`/`design/`；当前根下只有服务自建目录，风险低 | `server/workspace-service.js:677-689` | 改为默认列出 `repo/` 与 `design/` 两个根 |
| S5 | 只拒绝符号链接，未拒绝硬链接（契约 §6.1 写“符号链接/硬链接”） | `server/workspace-service.js:177-195` | `lstat.nlink > 1` 拒绝；git 克隆场景风险低 |
| S6 | 配置的 `mirrorPath` 未校验必须位于 `PMS_WORKSPACE_REPO_MIRROR_DIR` 内；管理员可指向任意本地 git 仓库 | `server/workspace-service.js:329-344` | 与 `repo.url` 的本地分支一样做镜像根校验 |
| S7 | `submit_design` 允许 pdf/png/jpg，但 `write_file` 只能写 md/txt/json/yaml，二进制设计稿实际无法通过工具产出 | `workspace-service.js:33-34` | 明确 P2.5 只支持文本产物，或补受控上传 |
| S8 | `submit_design` 可重复调用，重复生成备注/附件；仅 MCP 幂等键可防同键重放 | `workspace-service.js:962-1124` | 增加“同一 job 只提交一次”或按 SHA 去重 |
| S9 | `systemAuditLogs` 写入失败只 `console.error`，不阻断业务；仅 `mcpToolCalls` fail-closed | `workspace-service.js:115-130` | 若契约要求“所有动作审计”，应改为 fail-closed 或至少告警指标 |
| S10 | `create_workspace` 不限制需求状态，已完成/已关闭需求也可建工作区 | `workspace-service.js:461-499` | 明确允许范围（建议 draft/reviewing/approved） |
| S11 | `workspace:create` 旧 scope 的“保留”只在 UI/后端常量，实际不可用（同 S3） | — | 与 S3 一并处理 |

---

## 7. 同机 MVP 的边界与独立节点拆分风险（重点 6）

### 7.1 当前边界内已经做到的隔离

- **文件系统**：一任务一目录、`0700`、`repo/` 只读、`design/` 唯一可写、路径 normalize+resolve+根前缀+逐段 lstat、绝对路径/`..`/反斜杠/NUL/符号链接/密钥/二进制/超限全部拒绝。
- **Git**：allowlist、固定分支、浅克隆、无子模块/LFS/hooks、无 push/commit、无 shell/构建/测试。
- **资源**：TTL、每用户 1/全局 4、克隆后磁盘/文件数配额、定时清理、启动对账、孤儿清理。
- **身份**：仅 Bearer 令牌；scope `workspace:read/write` ∩ RBAC `workspace:use`；他人 job 统一 404；confirm + 幂等。
- **出口**：`submit_design` 只产草稿，不提交评审、不改负责人。

### 7.2 同机 MVP 没有隔离的部分

| 维度 | 现状 | 风险 |
| --- | --- | --- |
| 进程权限 | git/文件遍历与 pms 同进程同用户 | 不可信仓库解析漏洞 = 主服务权限 |
| 数据 | 直接 import `db`，可直接读写 SQLite | 工作区代码缺陷可影响主库 |
| 身份 | 无 `service:workspace` 令牌、无 `/internal/*` | 拆分时需新增内部鉴权面 |
| 制品 | `submit_design` 直接写 `data/uploads` | 拆分后需跨节点上传/校验 |
| 清理 | 进程内定时器 + 启动对账 | 多实例/独立节点需分布式锁与对账 |
| 审计 | `mcpToolCalls` 与 `workspaceJobs` requestId 不同源 | 拆分后链路更难关联（B3） |

### 7.3 拆到独立工作节点的前置清单

1. **内部端点**：按契约 §5.4 增加 `/internal/workspaces/*`，仅接受 `service:workspace` 令牌；现有 `/api/workspaces` 保留为面向 Agent 的用户令牌门面，内部转发。
2. **服务令牌**：为 `service:workspace` 增加签发/轮换/吊销入口，scope 仅 `workspace:read/write`；服务端按 `kind` 拒绝非白名单写（B2）。
3. **身份传递**：内部请求需携带“发起用户 id/actorName/requestId”，工作节点只信服务令牌，不直接信任用户令牌；`assertRequirementVisible`/`hasGlobalScope` 改为调用 pms 内部校验接口或由 pms 预校验后下发。
4. **制品回传**：工作节点不能直接写 `data/uploads`；改为 pms 上传端点（multipart/流式 + SHA 校验 + 大小限制），或共享只写投递目录。
5. **清理与对账**：工作节点负责本地目录与 git 进程组；pms 负责 DB 状态；需要心跳/租约，避免两边同时清理；清理脚本改为调用内部管理端点。
6. **审计串联**：`mcpToolCalls` 增加 jobId/artifactId，`requestId` 全链路同源（B3）。
7. **OS 加固**：`pms-workspace` 账号、systemd `NoNewPrivileges/PrivateTmp/ProtectSystem/ProtectHome/ReadWritePaths`、进程/文件句柄上限；仓库凭据只读、单 job、TTL、销毁吊销。
8. **出网**：仅 allowlist Git 主机 + pms 上传端点；固定 IP/证书校验，禁止任意 HTTP。

**结论**：当前实现可以支撑“同机、可信仓库、灰度启用”的 MVP，但**不能**直接作为契约 §3.1 的独立工作区服务交付；拆分不是“换个进程”，而是需要补齐内部鉴权、身份传递、制品回传、分布式清理与审计串联五块。

---

## 8. 放行条件

### 8.1 必须修复（阻塞）

1. **B1**：`submit_design` 新建草稿写入 `job.projectId`，并回链原需求；明确“可编辑”判定；补项目成员提交测试。
2. **B2**：服务端按 `kind==='service'` 拒绝非白名单写；修正 `changes-p25.md` 表述；补服务端测试。
3. **B3**：`mcpToolCalls` 支持 `workspaceJobId/artifactId`（或结构化 result）；`requestId` 与 `workspaceJobs` 同源；补审计串联断言。

### 8.2 上一轮 MCP 门禁

上一轮 `mcp-backend-review.md` 要求 B1–B3、I1–I4 关闭后放行工作区。本轮增量补丁未触及对应代码段，B1 已动态复现；B2/B3/I1–I4 未逐条复测，但按文件清单判断仍未关闭。建议在 P2.5 复评前先完成 MCP 轮次的修复与回归，否则工作区阶段仍建立在未关闭的写边界/审计缺陷上。

### 8.3 放行前需给出结论（重要）

- **I1**：克隆前预检 + git 子进程 `ulimit`/独立配额卷，或书面接受“可信仓库 + 磁盘监控”。
- **I2**：检索扫描上限 + worker/超时，或书面接受“大仓库可能拖慢主服务”。
- **I3**：生产启用前至少独立 OS 账号 + systemd 加固；独立节点按 §7.3 拆分。
- **I4**：进程组清理或在线清理改用管理端点。

### 8.4 复评建议用例

1. 项目成员为他人 draft 需求提交设计稿 → 原需求追加附件，`projectId` 不变，不新增需求。
2. 非 draft 需求提交 → 新草稿带 `projectId` 且记录来源需求。
3. 服务令牌 POST `/api/issues`、`/api/workspaces` → 均 403（服务端）。
4. `submit_design` 审计按 jobKey/artifactId 可 join 到 `workspaceJobs`/`workspaceArtifacts`。
5. 大仓库（如 2GB/1 万文件）检索与克隆：事件循环延迟、磁盘峰值、超时与清理。
6. 在线执行 `workspace-cleanup.mjs --all`：无残留 git 子进程，目录与状态一致。

---

## 9. 动态证据索引

| 场景 | 命令/入口 | 结果 |
| --- | --- | --- |
| 全量测试 | `node --test --test-concurrency=1 test/*.test.mjs` | 192 / 191 pass / 0 fail / 1 skip |
| P2.5 聚焦 | `test/p25.test.mjs` | 9/9 pass |
| 动态探针 | 自建 52 项 HTTP 断言 | 51 pass；1 fail = B1（成员提交派生需求 #9，`projectId=null`） |
| 路径安全 | 绝对路径、`..`、反斜杠、编码、`.git`、`.env`、`id_rsa`、`*.pem`、符号链接、二进制、1.5MB | 403/415/413 均符合预期 |
| 克隆 | 本地裸镜像 + 固定分支 | commit 40 位、34 文件、`repo/ 0555`、文件 `0444`、重复 409 |
| 配额 | `PMS_WORKSPACE_MAX_FILES=3` | 413 `WORKSPACE_QUOTA_EXCEEDED`，目录删除，审计落库 |
| TTL | 手动置过期 + 600ms 扫描 | `expired`，目录删除，`actor=service:workspace` |
| 开关 | `PMS_P25_WORKSPACE=0` | 404 `FEATURE_DISABLED`，无目录；MCP `MCP_FEATURE_DISABLED` |
| 服务令牌 | 工作区 403；`POST /api/issues` | 工作区 403；Issue **201**（B2） |
| 审计 | `mcpToolCalls` 工作区行 | `entityType=''`、`entityId=''`，jobKey 仅在 `path`（B3） |

---

## 10. 评审结论

**需先修。**

P2.5 的安全底座（目录/路径/克隆/配额/TTL/草稿边界/工具目录/开关）已经达到可联调水平，且动态验证覆盖较扎实。阻塞点集中在“出口数据正确性（B1）”与“前置门禁/审计（B2、B3）”，都不是需要重写架构的问题：B1 是一处 INSERT 字段与编辑权限判定，B3 是审计字段与 requestId 对齐，B2 是服务端一个令牌类型守卫。

修复 B1–B3、关闭上一轮 MCP 门禁，并对 I1–I4 给出实施或书面接受结论后，可复评为「可交付」。
