# P2.5 临时工作区变更说明

> 契约基线：`pms-workspace-contract.md` v1（2026-12-17）。
> 目标：让 Agent 在低权限临时目录只读拉取代码、阅读、写设计稿，回传需求草稿附件；不执行 shell、不构建、不测试、不提交代码。
> 开关：`PMS_P25_WORKSPACE`（兼容 `PMS_WORKSPACE_ENABLED`）默认 **关闭**；关闭时所有接口 404 `FEATURE_DISABLED`。

## 1. 数据与迁移

新增 `server/p25-migration.js`，随启动迁移事务幂等执行，schemaMeta 写入：

| key | value |
| --- | --- |
| `p2.5.workspace` | `2026.12.p2.5.workspace` |
| `p2.5.repositories` | `2026.12.p2.5.repositories` |
| `p2.5.artifacts` | `2026.12.p2.5.artifacts` |

新增表（契约 §5）：

- `codeRepositories`：仓库 allowlist（key、url、defaultBranch、allowedBranches、authMode/authRef、mirrorPath、maxSizeMb、enabled），索引 `ux_repos_key` / `idx_repos_enabled`。
- `workspaceJobs`：一任务一目录台账（jobKey、requirementId、projectId、userId、serviceActor、repoId、branch、commitSha、status、workspacePath、ttlMinutes、expiresAt、diskUsedKb、fileCount、lastQuotaCheckAt、时间戳、errorCode/errorMessage、requestId），索引 `ux_workspace_jobs_key` / `idx_workspace_jobs_user_status` / `idx_workspace_jobs_expires`。
- `workspaceArtifacts`：设计稿产物（jobId、fileName、mimeType、sizeBytes、sha256、storagePath、status、requirementAttachmentId、createdAt/submittedAt），索引 `idx_workspace_artifacts_job` / `idx_workspace_artifacts_sha`。

迁移同时：

- 新增权限组 `workspace`（`workspace:use`），并给 teamManager / developer / tester 幂等补授权；admin 由 `ALL_PERMISSIONS` 自动覆盖。
- 创建低权限服务角色 `workspaceService`（仅 `workspace:use`、dataScope=involved）与不可登录服务账号 `service:workspace`（status=service）。
- 令牌作用域新增 `workspace:read` / `workspace:write`（保留既有 `workspace:create`），均要求 `workspace:use` 权限。

迁移前备份沿用 `db.js` 既有机制：`pendingSchemaVersions()` 发现 p2.5.* 未落盘时，先 WAL checkpoint + 复制 + 可打开校验到 `data/backups/pms-pre-p0-*.db`；迁移失败整体回滚并拒绝启动。

## 2. 开关、配额与路径

新增 `server/p25-flags.js`：

| 开关 | 默认 | 说明 |
| --- | --- | --- |
| `PMS_P25_WORKSPACE` / `PMS_WORKSPACE_ENABLED` | 0 | 总开关；关闭时接口 404、不启清理任务 |
| `PMS_WORKSPACE_TTL_MINUTES` | 60 | 夹取 15–60，创建后不可续期 |
| `PMS_WORKSPACE_MAX_ACTIVE_PER_USER` | 1 | 每用户活跃任务上限 |
| `PMS_WORKSPACE_MAX_ACTIVE_GLOBAL` | 4 | 全局活跃任务上限 |
| `PMS_WORKSPACE_DISK_MB` | 5120 | 单任务磁盘配额 |
| `PMS_WORKSPACE_MAX_FILES` | 20000 | 单任务文件数配额 |
| `PMS_WORKSPACE_MAX_ARTIFACT_MB` | 10 | 单个设计稿上限 |
| `PMS_WORKSPACE_MAX_JOB_ARTIFACT_MB` | 50 | 单任务设计产物上限 |
| `PMS_WORKSPACE_ROOT` | `/var/lib/pms/workspaces` | 工作区根目录 |
| `PMS_WORKSPACE_REPO_MIRROR_DIR` | `/var/lib/pms/repos` | 本地裸镜像目录 |
| `PMS_WORKSPACE_EGRESS_ALLOWLIST` | 空 | 允许访问的内网 Git 主机（逗号分隔）；为空时只允许本地镜像 |
| `PMS_WORKSPACE_SCAN_MS` | 300000 | 清理扫描周期 |
| `PMS_WORKSPACE_CLONE_TIMEOUT_MS` | 300000 | 克隆超时 |

回滚兜底：`data/p25-flags.json`（由 `scripts/rollback-p25.mjs` 写入），环境变量优先。

## 3. 服务实现（`server/workspace-service.js`）

- **目录**：`<root>/<jobKey>` 0700；`repo/` 只读克隆，`design/` 唯一可写；根目录 0711；jobKey 为时间戳 + 随机字节，不可猜测。
- **克隆**：仅 allowlist 且 enabled 仓库、固定分支；优先本地裸镜像（`file://<mirrorPath>`），否则仅允许 egress 白名单内的 https/http 主机；`git clone --depth 1 --single-branch --branch <branch> --no-tags --no-recurse-submodules`，禁用 hooks/LFS smudge，`GIT_CONFIG_NOSYSTEM=1`、`GIT_CONFIG_GLOBAL=/dev/null`、`GIT_TERMINAL_PROMPT=0`、`GIT_SSH_COMMAND=false`；检测 `.gitmodules` / `filter=lfs` 直接失败；成功后记录 `commitSha`，递归置只读（目录 0555、文件 0444）；同一任务只允许一次成功克隆。
- **配额**：克隆后立即测量磁盘与文件数；超限 → `quota_exceeded` + 删除目录 + 审计；定时任务对 ready 任务每 60 秒复测。
- **路径安全**：所有输入 `path.posix.normalize` + `path.resolve` + 根前缀校验，拒绝绝对路径、`..`、NUL、反斜杠、>512 字符；逐段 `lstat` 拒绝符号链接与中间非目录；`repo/`、`design/` 之外一律 403 `PATH_ESCAPE`。
- **读取**：`read_file` 拒绝 `.git/`、`.env`/`id_rsa`/`*.pem`/`*.key`、>1MB、含 NUL 的二进制；默认 256KB、最大 1MB，超限 `truncated=true`。`list_files` 跳过 `.git`、node_modules、vendor、dist、二进制，默认深度 2、最多 500 条。`search_code` 只搜文本、按字面匹配（不支持正则），默认 50 条 / 每条 3 行片段、最大 200。
- **写入**：仅 `design/`，扩展名 md/txt/json/yaml，单文件 ≤1MB；默认 `create`，存在 409，覆盖需显式 `mode=overwrite`；设计目录总量受 50MB 约束。
- **设计稿提交**：仅 `design/` 下 md/txt/pdf/png/jpg/jpeg/json/yaml；单文件 ≤10MB、最多 10 个、合计 ≤50MB；逐个计算 SHA-256 并复制到 `data/uploads`；`workspaceArtifacts` 状态 `submitted` 并回填需求备注附件 id。
- **需求草稿边界**：现有需求为 `draft` 且提出人是当前身份 → 追加备注与附件；否则新建 `requirements.status='draft'`、`source='agent_workspace'`。**不调用评审/审批、不改负责人、不改变需求状态**，返回 `draft:true` 与人工确认提示。
- **审计**：所有创建/克隆/写稿/提交/销毁/过期/配额/对账动作写 `systemAuditLogs`（清理动作为 service:workspace）；`submit_design` 另写 `activityEvents` `requirement.design_submitted`（payload 只含 jobId、附件数、SHA-256 列表，不含代码内容）；HTTP 侧由 `mcpCallAudit` 写 `mcpToolCalls`。
- **清理**：定时器每 `PMS_WORKSPACE_SCAN_MS` 扫描 `expiresAt < now` 的活跃任务强杀并删除目录（`expired`）；配额复测超限 → `quota_exceeded`；启动对账：活跃但目录缺失 → `failed`/`WORKSPACE_MISSING`，终态残留目录 → 删除，孤儿目录（DB 无任务且 >1 小时）→ 删除；全部留审计。job 行保留，设计产物按 pms 附件策略保留。
- **不做**：shell、构建、测试、安装依赖、`git commit/push`、任意 HTTP、任意路径、子模块、LFS、Docker、沙盒隔离。

## 4. 接口与 MCP 工具

新增 `server/workspace-routes.js`，挂载 `/api/workspaces`，只接受 Bearer 令牌身份（会话访问 401），令牌域 `workspace:read/write` 由 `enforceTokenScopes` 裁剪：

| 方法 | 路径 | MCP 工具 |
| --- | --- | --- |
| GET | `/api/workspaces/repositories` | `list_repositories` |
| POST | `/api/workspaces` | `create_workspace` |
| GET | `/api/workspaces/:jobKey` | `get_workspace` |
| DELETE | `/api/workspaces/:jobKey` | `destroy_workspace` |
| POST | `/api/workspaces/:jobKey/clone` | `clone_repo` |
| GET | `/api/workspaces/:jobKey/files` | `list_files` |
| GET | `/api/workspaces/:jobKey/search` | `search_code` |
| GET | `/api/workspaces/:jobKey/file` | `read_file` |
| PUT | `/api/workspaces/:jobKey/file` | `write_file` |
| POST | `/api/workspaces/:jobKey/submit-design` | `submit_design` |

MCP 侧（`mcp-server/src`）：

- 工具总数 26 → 36，既有 4 个兼容工具与 26 个契约工具名称/语义不变。
- 写工具（create/clone/destroy/write/submit）沿用 `confirm=true` + `Idempotency-Key`，身份只来自每用户 `pms_pat_` 令牌；服务令牌写一律 403。
- 不可见/非本人任务统一 404；其他身份访问他人 job 返回 `WORKSPACE_NOT_FOUND`。
- 关闭 `PMS_MCP_TOOLS_V2=0` 时仍只注册 4 个旧工具；工作区总开关关闭时 10 个工具返回 `MCP_FEATURE_DISABLED`。

## 5. 脚本

- `scripts/rollback-p25.mjs [--export-only]`：校验 schemaMeta p2.5.*，导出仓库/任务/产物元数据到 `data/exports/p25-rollback-*.json`，写 `data/p25-flags.json` 关闭 `PMS_P25_WORKSPACE`；不删表、不删已提交附件。
- `scripts/workspace-cleanup.mjs [--all] [--json]`：默认 dry-run 列出活跃任务；`--all` 终止克隆进程、删除全部活跃任务目录并置 `destroyed`，逐条审计；保留表与附件。

回滚顺序：设 `PMS_P25_WORKSPACE=0` → 停止服务 → `workspace-cleanup.mjs --all` → 保留三张表与已提交附件 → 恢复 MCP 只读工具；不影响 P1–P5。

## 6. 测试

新增 `test/p25.test.mjs`（真实 HTTP + 每用户令牌 + stdio MCP + 真实本地 Git 裸镜像），覆盖：

1. 10 个工具注册；创建 → 克隆 → 列文件 → 检索 → 读文件；任务目录 0700。
2. 写设计稿 SHA-256、重复 create 409、写 `repo/` 403；`submit_design` 只生成需求草稿附件，`requirements.status` 仍为 draft，备注附件可见，`workspaceArtifacts` 为 submitted，活动事件与审计落库。
3. 他人任务 404；`../../etc/passwd`、`.env`、符号链接均 403 `PATH_ESCAPE`；二进制 415；仓库不在 allowlist 403；TTL 越界 400。
4. 分支不允许 400；销毁后目录删除、状态 destroyed。
5. TTL 到期自动 `expired` 并删除目录（审计 actor=service:workspace）；重启后活跃任务保留；重启对账清理孤儿目录；目录缺失 → failed/WORKSPACE_MISSING。
6. 文件数配额超限 → 413 `WORKSPACE_QUOTA_EXCEEDED`、`quota_exceeded`、目录清理、审计。
7. 总开关关闭 → 404 `FEATURE_DISABLED`、MCP `MCP_FEATURE_DISABLED`、不创建目录。
8. schemaMeta p2.5.*、三张表、developer/workspaceService 授权、service:workspace 账号；回滚导出脚本与清理 dry-run。

构建与测试串行执行：`npm run build`（tsc + vite）→ `cd mcp-server && npm run build` → `npm test`（`--test-concurrency=1`）。

本地结果：

- `npm run build` 通过（tsc --noEmit + vite build）。
- `mcp-server` TypeScript 构建通过。
- 全量 `npm test`：192 项，191 通过，0 失败，1 跳过（历史既有跳过）。
- 聚焦 `test/p25.test.mjs`：9 项全部通过。


## 7. 兼容性与部署注意

- MCP 工具数从 26 增至 36，`test/mcp.test.mjs` 的工具目录断言同步更新。
- 令牌作用域在系统管理页新增“临时工作区只读/读写”，旧 `workspace:create` 保留。
- 工作区默认关闭：需显式设置 `PMS_P25_WORKSPACE=1` 并配置 `PMS_WORKSPACE_ROOT` / 仓库 allowlist 后启用。
- 容器/服务启动账号需对工作区根目录有读写权限；生产建议按契约使用独立 `pms-workspace` OS 账号、systemd 加固与本地裸镜像。
- 本实现为同机 MVP：工作区服务逻辑随 pms 进程运行，MCP 只调 HTTP API、不直连 SQLite；独立工作节点与 `service:workspace` 内部端点可在后续阶段按契约拆分。
- 设计稿写入 `data/uploads` 并关联需求备注附件；人工确认、编辑、提交评审仍走既有需求详情页。

## 8. 复评修复（2026-12-17）

### 阻塞项

- **B1 设计稿不再脱离项目**：`ensureDraftRequirement` 遇到他人 `draft` 需求时不再新建草稿，直接把设计稿追加到原需求备注附件；确需新建时继承 `requirement.projectId ?? job.projectId`，从源头消除 `projectId=null` 的孤儿草稿。新增用例「项目成员为他人 draft 需求建工作区并提交」，断言原需求 `projectId/proposer/status` 不变、无孤儿草稿、附件可在原需求查看。
- **B2 服务令牌只读（与 MCP 修复同批）**：`kind=service` 的令牌在所有 `/api` 写方法（POST/PUT/PATCH/DELETE）于鉴权后、路由前统一返回 403 `TOKEN_READONLY`，覆盖工作区与全部业务写接口；MCP 客户端拦截仅作提示，不作为安全边界。
- **B3 审计串联**：`mcpToolCalls` 新增 `jobId`（TEXT）与 `artifactId`（INTEGER）；工作区调用 `entityType/entityId` 记为 `job/<jobKey>`，`submit_design` 记为 `artifact/<artifactId>`；`workspaceJobs.requestId` 改为优先取 `x-pms-mcp-request-id`，与 MCP 工具调用同一请求 ID，可按 `requestId` 串起「工具调用 → job → artifact」。

### 重要项

- **克隆前磁盘检查**：读取 `statfs`，可用空间低于单任务上限 2 倍时任务置 `failed/WORKSPACE_DISK_LOW` 并返回 507，不启动 git。
- **git 资源限制**：克隆以 `/bin/sh -c 'ulimit -f …; exec git "$@"'` 启动，限制单文件大小；保留超时与克隆后磁盘/文件数配额复核。cgroup 需独立节点接入。
- **进程组清理**：git 以 `detached: true` 启动，超时、销毁与在线清理脚本均按进程组 `kill(-pid)`，可终止 pms 进程内派生的 git 子进程；`scripts/workspace-cleanup.mjs` 会扫描 `/proc` 中仍指向工作区根目录的 git 进程并强杀。
- **search_code 有界执行**：时间 400ms、扫描 8MB、文件 2000 个任一触顶即停止并置 `truncated=true`，避免同步遍历阻塞事件循环；异步化留待独立工作节点。

### 同机 MVP 明确未实现（独立工作节点前置，不假装已具备）

- 低权限 OS 账号（`pms-workspace`）隔离：当前仍以 pms 进程账号运行，依赖 0700 目录与路径校验。
- `/internal/*` 内部端点、独立 `service:workspace` 服务身份、`authRef` 令牌交换：当前工作区与管理 API 同进程、同 Bearer 令牌体系。
- cgroup/nsjail 级 CPU/内存/IO 隔离、独立 VM 或容器：当前仅 `ulimit` + 超时 + 磁盘配额。
- 在线清理脚本只能清理本机同账号可见的 git 进程；跨机/跨账号需工作节点上报与集中回收。

### 复评验证

- `npm run build`、`cd mcp-server && npm run build` 通过。
- 全量 `npm test`：198 项，197 通过，0 失败，1 跳过。
- `test/p25.test.mjs`：10 项全部通过（含 B1/B3 新用例）。

## 9. 系统测试复验（2026-12-17 第二轮）

- **响应层错误码透传**：工作区服务端审计与响应已保留 `WORKSPACE_CAPACITY`、`PATH_ESCAPE`、`WORKSPACE_QUOTA_EXCEEDED`、`BINARY_FILE` 等业务码；MCP 响应层 `errors.ts` 统一把服务端 `code` 写入 `businessCode`，不再折叠为通用码。
- **415 分支**：新增 4xx 415 处理，`read_file` 命中二进制返回 `MCP_VALIDATION_ERROR` + `businessCode=BINARY_FILE` + `httpStatus=415`。
- **403 路径越界**：`PATH_ESCAPE` 映射为 `MCP_ACTION_FORBIDDEN`（仍保留 403），不再误报 scope 不足。
- 新增 `p25.test.mjs` 断言：MCP `write_file` 越界与 `read_file` 二进制响应码；`test/p25.test.mjs` 10 项全部通过。

## 10. 补丁基线与应用顺序

| 补丁 | 基线 | 说明 |
| --- | --- | --- |
| `pms-mcp.patch` | P3 完成态 `3bb844` | P3 → 当前，含 MCP 扩展与三轮复评修复；仅 MCP/后端相关文件 |
| `pms-workspace.patch` | MCP 完成态 `9343b39`（本工作分支提交，等价于 P2.5 交付前树） | MCP → 当前，含 P2.5 全部文件与三轮复评修复 |
| `pms-p3-mcp-p25-full.patch` | P2 完成态 `e1e363b` | **全量且唯一推荐**：P2 → P1.5 → P3 → MCP → P2.5 |

应用顺序：

1. 全新环境从 P2 完成态 `e1e363b` 开始，直接应用 `pms-p3-mcp-p25-full.patch`（全量，包含后续所有阶段）。
2. `pms-mcp.patch` 与 `pms-workspace.patch` 是**独立评审用增量**，各自基于不同阶段基线，且共享文件（`server/index.js` 等）存在重叠，**不要串行叠加**；需要完整交付时只用全量补丁。
3. `10b32a8` 是 P2 之后的阶段提交，**不能再应用全量补丁**，否则会因重复变更冲突；请回到 `e1e363b` 或使用对应阶段的增量补丁。

全量补丁校验：在 `e1e363b` 的干净树上 `git apply --binary` 后与当前工作树逐文件一致（排除 `.git/node_modules/data/dist/pms-review/.uploads`）；`pms-mcp.patch` 在 `3bb844`、`pms-workspace.patch` 在 `9343b39` 等价树上同样校验通过。

当前测试口径：全量 `npm test` **201 项，200 通过，0 失败，1 跳过**；其中 `test/mcp.test.mjs` 24 项、`test/p25.test.mjs` 10 项。相较之前 198 项，新增 3 项复验断言（负责人自证、待验收锁进度、`list_my_tasks` 工作项口径）。
