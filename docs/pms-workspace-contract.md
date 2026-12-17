# PMS MCP 临时工作区契约

> 版本：v1（2026-12-17）。本轮只写契约，不改代码。
> 依赖：P0a `apiTokens`/`mcpToolCalls`；P1 权限与项目成员；P2.5 临时工作区；P5+ 才考虑沙盒执行。
> 定位：Agent 领到需求后，在低权限临时目录只读拉取代码、阅读、写设计稿，回传需求草稿/附件；**不执行 shell、不构建、不测试、不提交代码**。
> 边界：内网、无 Docker；工作区服务可跑在普通工作节点/构建机，不要求独立 VM。

---

## 0. 一页结论

- **一任务一目录**：`/var/lib/pms/workspaces/<jobId>`，权限 `0700`，TTL 60 分钟，结束删除，不复用。
- **低权限**：OS 账号 `pms-workspace`；pms 服务账号 `service:workspace`；无 DB/审批/发布/令牌权限。
- **只读代码**：仓库 allowlist、分支固定、浅克隆、无子模块、无 LFS、无 push。
- **只写设计**：仅 `design/` 文本文件；产物 md/txt/pdf/png/jpg，单文件 10MB、单任务 50MB。
- **草稿回传**：`submit_design` 只创建/追加需求草稿附件，人工确认后才进入评审；Agent 不能提交评审。
- **10 个工具**：create/get/destroy workspace、list_repositories、clone_repo、list_files、search_code、read_file、write_file、submit_design。
- **可清理**：定时器 + 启动对账；孤儿目录、过期任务、配额超限、服务重启都可恢复。
- **明确不做**：shell、构建、测试、安装依赖、代码提交/推送、任意 HTTP、任意路径。

---

## 1. 现状与边界

| 现状 | 位置 | 问题 | P2.5 |
| --- | --- | --- | --- |
| MCP 只有 4 个工具 | `mcp-server/src/index.ts` | 不能拉码/读码/回传设计 | 新增 10 个工作区工具 |
| 无工作区表 | — | 无 job/配额/TTL/审计 | 新增 3 张表 |
| 无低权限服务账号 | — | Agent 直接读仓库有风险 | 独立 OS 账号 + 服务令牌 |
| 无仓库 allowlist | — | 任意 Git 地址可拉 | `codeRepositories` |
| 无清理机制 | — | 临时目录/令牌残留 | 定时 + 启动对账 |

**不做（P5+ 才考虑）**：`nsjail/cgroups`、独立 worker VM、`run_build/run_test/submit_patch`、Docker。P2.5 只做“读代码 + 写设计稿”。

---

## 2. 核心决策

| # | 决策 | 理由 | 影响 |
| --- | --- | --- | --- |
| D1 | 一任务一目录，任务结束删除 | 防止跨任务串数据 | jobId 目录 |
| D2 | 低权限 OS 账号 + pms 服务账号 | 最小权限 | `pms-workspace` / `service:workspace` |
| D3 | 仓库 allowlist + 固定分支 + 浅克隆 | 防任意拉取/供应链 | `codeRepositories` |
| D4 | 只读代码，写只进 `design/` | 防改代码/注入 | 路径规则 |
| D5 | 设计稿只出需求草稿 | 人工确认边界 | `submit_design` 不提交评审 |
| D6 | TTL 60 分钟，不可续期 | 控制资源与泄漏 | 到期销毁 |
| D7 | 配额 5GB/20k 文件，单用户 1 个、全局 4 个 | 100+ 用户够用 | 拒绝而非排队 |
| D8 | 无 shell/构建/测试/提交 | 不需要沙盒 | 工具目录固定 |
| D9 | 仓库内容视为不可信 | 提示注入风险 | 无密钥、人工确认 |
| D10 | 所有工具调用写 `mcpToolCalls` | 可追溯 | 带 jobId/artifactId |

---

## 3. 部署与账号

### 3.1 形态

```
pms Node 进程 ──(service token)──► workspace service（同机/工作节点）
                                      │
                                      ├─ /var/lib/pms/workspaces/<jobId>
                                      ├─ /var/lib/pms/repos/<repoKey>.git（可选裸镜像）
                                      └─ 只读 Git / pms 上传端点
```

- 工作区服务独立进程，不监听公网；仅 localhost 或内网管理网。
- 与 pms 同机时产物走 localhost；不同机时仅放行 pms API 上传端点。
- 不注入 pms DB、会话、审批、制品、设备令牌。

### 3.2 账号

| 账号 | 用途 | 限制 |
| --- | --- | --- |
| OS `pms-workspace` | 运行工作区服务/`git` | 无 sudo、无登录 shell、home 只读 |
| pms `service:workspace` | 调 pms API 记录 job/提交草稿 | 仅 `workspace:*`、`repo:read`、`requirement:write_draft` |
| 仓库 token | 拉取远端 | 只读、单 job、TTL ≤ job TTL |

OS 加固建议：systemd `NoNewPrivileges=true`、`PrivateTmp=true`、`ProtectSystem=strict`、`ProtectHome=true`、`ReadWritePaths=/var/lib/pms/workspaces`、`RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`、文件句柄/进程数上限。

### 3.3 目录

```
/var/lib/pms/workspaces/<jobId>/          0700
/var/lib/pms/workspaces/<jobId>/repo/     只读克隆
/var/lib/pms/workspaces/<jobId>/design/   唯一可写
/var/lib/pms/repos/<repoKey>.git          可选裸镜像
```

- 目录创建用 `mkdir 0700`；父目录 `0711`（可进入不可列）。
- 不使用用户可猜测路径；jobId 为随机 UUID/ULID。
- 所有路径经 `realpath` + 前缀校验。

---

## 4. 工具目录（10）

| # | 工具 | 作用 | 关键参数 | 返回 |
| --- | --- | --- | --- | --- |
| 1 | `create_workspace` | 为需求创建临时工作区 | `requirementId, repoKey, branch?, ttlMinutes?` | `jobId,status,expiresAt,repo` |
| 2 | `get_workspace` | 查看状态/剩余/配额 | `jobId` | 状态、剩余秒、磁盘/文件数、commit |
| 3 | `destroy_workspace` | 主动销毁并清理 | `jobId` | `destroyed:true` |
| 4 | `list_repositories` | 列出 allowlist 仓库 | — | `key,name,defaultBranch,branches` |
| 5 | `clone_repo` | 浅克隆指定分支 | `jobId, repoKey, branch` | `commit,fileCount,diskKb` |
| 6 | `list_files` | 浏览目录 | `jobId, path?, depth?, limit?` | 目录/文件列表 |
| 7 | `search_code` | 关键词检索 | `jobId, query, glob?, maxResults?` | 匹配文件/行/片段 |
| 8 | `read_file` | 读取文本文件 | `jobId, path, maxBytes?` | 内容、编码、截断标记 |
| 9 | `write_file` | 写设计文档 | `jobId, path, content, mode?` | `path,size,sha256` |
| 10 | `submit_design` | 回传设计稿草稿 | `jobId, title, summary, artifactPaths[]` | `requirementId,draft:true,attachments` |

### 4.1 工具语义

`create_workspace`

- 校验需求可见、用户是提出人/项目成员、仓库 allowlist、无活跃 job（每用户 1 个）。
- 检查全局 4 个上限；不足返回 429 `WORKSPACE_CAPACITY`。
- 插入 `workspaceJobs`（`queued`），创建目录，返回 `jobId/expiresAt`。
- `ttlMinutes` 只允许 15–60；默认 60；不可延长。

`clone_repo`

- 仅 `queued/ready`；repoKey 必须在 allowlist 且启用；branch 必须在允许列表。
- 优先本地裸镜像 `git clone --local`；否则 `git clone --depth 1 --single-branch --branch <branch> <url>`。
- 禁用子模块、hooks、LFS；`GIT_CONFIG_NOSYSTEM=1`、`GIT_TERMINAL_PROMPT=0`。
- 克隆后 `du`/文件数检查；超配额 → `failed` + 清理。
- 记录 `commitSha`；同一 job 只允许一次成功 clone；失败可清空 `repo/` 后重试，成功后重复调用 409 `ALREADY_CLONED`。

`list_files`

- 根限定 `repo/` 或 `design/`；默认深度 2、最多 500 条。
- 跳过 `.git`、`node_modules`、`vendor`、`dist`、二进制；不跟随符号链接。
- 返回相对路径、类型、大小、修改时间。

`search_code`

- 只搜文本文件，排除 `.git`/二进制/>1MB；`glob` 仅后缀/相对路径模式。
- 默认最多 50 条、每条 3 行片段；最大 200。
- 查询长度 2–100；不支持正则（防回溯），按字面匹配。

`read_file`

- 仅 `repo/` 或 `design/` 内文本文件；默认 256KB、最大 1MB；UTF-8。
- 二进制（NUL）拒绝 415；超限截断并 `truncated=true`。
- 禁止 `.git/`、密钥文件（`.env`、`id_rsa`、`*.pem`、`*.key`）、>1MB 文件。

`write_file`

- 仅 `design/`；扩展名 `.md/.txt/.json/.yaml`；单文件 ≤1MB；UTF-8。
- 默认 `mode=create`，存在则 409；`overwrite` 需显式。
- 不做模板渲染/执行；内容不写入 repo。

`submit_design`

- 读取 `artifactPaths`（仅 `design/` 下），校验类型/大小/数量/SHA-256。
- 若 `requirementId` 可编辑（draft）→ 追加附件；否则创建新需求草稿（`source='agent_workspace'`）。
- 需求状态保持 `draft`；不提交评审、不改变负责人。
- 返回 `draft:true` 与“需人工确认后提交评审”。
- 写 `activityEvents` `requirement.design_submitted` + 审计。

---

## 5. 表结构

### 5.1 `codeRepositories`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `key` | TEXT UNIQUE | `pms-server` |
| `name` | TEXT | 展示名 |
| `url` | TEXT | 内网 Git 地址（https） |
| `defaultBranch` | TEXT | `main` |
| `allowedBranches` | TEXT(JSON) | 白名单；空=仅默认分支 |
| `authMode` | TEXT | `none/pat/deploy_key` |
| `authRef` | TEXT | 密钥引用名，不存明文 |
| `mirrorPath` | TEXT | 可选裸镜像路径 |
| `maxSizeMb` | INTEGER | 默认 2048 |
| `enabled` | INTEGER | 1 |
| `createdAt` / `updatedAt` | TEXT | — |

索引：`ux_repos_key (key)`、`idx_repos_enabled (enabled)`。

### 5.2 `workspaceJobs`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `jobKey` | TEXT UNIQUE | ULID |
| `requirementId` | INTEGER | 需求 |
| `projectId` | INTEGER NULL | 项目 |
| `userId` | INTEGER | 发起人 |
| `serviceActor` | TEXT | `service:workspace` |
| `repoId` | INTEGER | FK |
| `branch` | TEXT | 固定分支 |
| `commitSha` | TEXT | 克隆后写入 |
| `status` | TEXT | `queued/cloning/ready/submitting/destroyed/failed/expired/quota_exceeded` |
| `workspacePath` | TEXT | 绝对路径（仅服务内部） |
| `ttlMinutes` | INTEGER | 60 |
| `expiresAt` | TEXT | — |
| `diskUsedKb` | INTEGER | 0 |
| `fileCount` | INTEGER | 0 |
| `lastQuotaCheckAt` | TEXT | — |
| `createdAt/startedAt/finishedAt/destroyedAt` | TEXT | — |
| `errorCode/errorMessage` | TEXT | 失败 |
| `requestId` | TEXT | 串联 |

索引：`ux_workspace_jobs_key (jobKey)`、`idx_workspace_jobs_user_status (userId,status)`、`idx_workspace_jobs_expires (status,expiresAt)`。

### 5.3 `workspaceArtifacts`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `jobId` | INTEGER | FK CASCADE |
| `fileName` | TEXT | 净化后 |
| `mimeType` | TEXT | — |
| `sizeBytes` | INTEGER | ≤10MB |
| `sha256` | TEXT | 服务端计算 |
| `storagePath` | TEXT | pms 附件相对路径 |
| `status` | TEXT | `draft/submitted/rejected` |
| `requirementAttachmentId` | INTEGER NULL | 入需求后关联 |
| `createdAt/submittedAt` | TEXT | — |

索引：`idx_workspace_artifacts_job (jobId, status)`、`idx_workspace_artifacts_sha (sha256)`。

### 5.4 内部服务端点

| 方法 | 路径 | 对应工具 |
| --- | --- | --- |
| POST | `/internal/workspaces` | create_workspace |
| GET | `/internal/workspaces/:jobKey` | get_workspace |
| DELETE | `/internal/workspaces/:jobKey` | destroy_workspace |
| GET | `/internal/repositories` | list_repositories |
| POST | `/internal/workspaces/:jobKey/clone` | clone_repo |
| GET | `/internal/workspaces/:jobKey/files` | list_files |
| GET | `/internal/workspaces/:jobKey/search` | search_code |
| GET | `/internal/workspaces/:jobKey/file` | read_file |
| PUT | `/internal/workspaces/:jobKey/file` | write_file |
| POST | `/internal/workspaces/:jobKey/submit-design` | submit_design |

端点只接受 `service:workspace` 令牌；不暴露给浏览器。

---

## 6. 安全规则

### 6.1 路径

- 所有输入路径 `path.resolve(root, input)` 后必须 `startsWith(root + sep)`。
- 拒绝绝对路径、`..`、NUL、反斜杠、URL 编码绕过。
- 逐段 `lstat`，拒绝符号链接/硬链接；`repo/` 只读。
- 文件名净化：去控制字符、限制 120 字符、禁止前导点。
- 最大路径 512、最大深度 20。

### 6.2 网络

- 默认出网 deny；仅 allowlist：内网 Git 主机、pms API 上传端点。
- 不使用用户提供的 URL；`repoKey` 映射 allowlist。
- 禁止任意 HTTP 代理、DNS 重绑定；Git 主机固定 IP/证书校验。
- 工作区服务不监听公网；管理端点仅内网。

### 6.3 内容

- 仓库内容不可信，可能含提示注入；工具返回只做文本，不执行指令。
- 不读取 `.env`、密钥、证书、`.git/config` 中的凭据。
- 不执行 shell、不调用包管理器、不运行构建/测试、不 `git commit/push`。
- 不把仓库内容写入 pms 数据库，除非用户 `submit_design`。

### 6.4 配额

| 项 | 默认 | 超限 |
| --- | --- | --- |
| 单任务磁盘 | 5 GB | `quota_exceeded`，停止写，10 分钟后销毁 |
| 单任务文件数 | 20,000 | 同上 |
| 单用户活跃 | 1 | 429 `WORKSPACE_CAPACITY` |
| 全局活跃 | 4 | 429 |
| 单设计文件 | 10 MB | 413 |
| 单任务设计产物 | 50 MB / 10 个 | 413 |
| TTL | 60 分钟 | `expired`，销毁 |

- 每 60 秒 `du` + 文件数；克隆后立即检查一次。
- 不做 cgroups；用 `du`/`find` + 进程 `ulimit`，超限终止。

---

## 7. 设计稿

### 7.1 产物类型

| 类型 | 扩展名 | 说明 |
| --- | --- | --- |
| 文档 | `.md/.txt` | 设计说明、接口草案 |
| 报告 | `.pdf` | 原型/评审材料 |
| 图片 | `.png/.jpg/.jpeg` | 界面草图/流程图 |
| 结构化 | `.json/.yaml` | 仅文本，≤1MB |

禁止：可执行文件、脚本、压缩包、SVG、Office 宏、>10MB。

### 7.2 提交

- `submit_design` 只创建/追加 **需求草稿**：
  - 现有需求 `status=draft` 且用户可编辑 → 追加附件与说明；
  - 否则新建 `requirements.status='draft'`、`source='agent_workspace'`。
- 人工在需求详情确认、编辑、提交评审；Agent 不能调用评审/审批。
- 附件计算 SHA-256，复制到 pms 附件区；工作区产物保留到 job 销毁。
- `workspaceArtifacts.status`：`draft → submitted`；人工拒绝 → `rejected`（不删除文件，保留审计）。

### 7.3 审计

- 每次 `submit_design` 写 `mcpToolCalls`（`workspaceJobId/artifactId`）+ `systemAuditLogs`。
- `activityEvents`：`requirement.design_submitted`（需求范围），payload 含 jobId、artifact 数、SHA-256 列表。
- 不把仓库文件内容写入事件。

---

## 8. 生命周期与清理

### 8.1 状态

```
queued → cloning → ready → submitting → destroyed
   │        │         │          │
   └────────┴─────────┴──────────┴──► failed / expired / quota_exceeded
```

- `queued`：已建目录，未克隆。
- `cloning`：克隆中，超时 5 分钟。
- `ready`：可读/可写设计。
- `submitting`：提交设计稿。
- `destroyed`：目录删除、token 吊销。
- `failed/expired/quota_exceeded`：保留原因，目录按清理策略删除。

### 8.2 清理

- 定时器每 5 分钟：扫描 `expiresAt < now` 的活跃 job → 销毁；扫描配额。
- 启动对账：
  - 目录存在但 DB 无 job → 孤儿，>1 小时删除；
  - DB 活跃但目录缺失 → `failed`；
  - `destroyed` 但目录残留 → 删除；
  - 过期仓库 token → 吊销。
- 销毁步骤：杀 `git`/子进程 → 删除目录 → 吊销仓库 token → 更新 job → 写审计。
- job 行保留 30 天；设计产物按 pms 附件保留策略。

### 8.3 失败

| 场景 | 状态/错误 |
| --- | --- |
| 仓库不在 allowlist | 403 `REPO_NOT_ALLOWED` |
| 分支不允许 | 400 `BRANCH_NOT_ALLOWED` |
| 克隆超时/认证失败 | `failed` `CLONE_TIMEOUT/CLONE_AUTH_FAILED` |
| 子模块/LFS | `failed` `SUBMODULE_UNSUPPORTED/LFS_UNSUPPORTED` |
| 配额超限 | `quota_exceeded` |
| 路径穿越/符号链接 | 403 `PATH_ESCAPE`，不终止 job |
| 二进制/超大文件 | 415/413 |
| 服务重启 | 启动对账恢复/失败 |

---

## 9. 开关与回滚

| 开关 | 默认 | 说明 |
| --- | --- | --- |
| `PMS_WORKSPACE_ENABLED` | 0 | 0 时工具返回 `FEATURE_DISABLED` |
| `PMS_WORKSPACE_TTL_MINUTES` | 60 | 15–60 |
| `PMS_WORKSPACE_MAX_ACTIVE_PER_USER` | 1 | — |
| `PMS_WORKSPACE_MAX_ACTIVE_GLOBAL` | 4 | — |
| `PMS_WORKSPACE_DISK_MB` | 5120 | — |
| `PMS_WORKSPACE_MAX_FILES` | 20000 | — |
| `PMS_WORKSPACE_MAX_ARTIFACT_MB` | 10 | — |
| `PMS_WORKSPACE_MAX_JOB_ARTIFACT_MB` | 50 | — |
| `PMS_WORKSPACE_ROOT` | `/var/lib/pms/workspaces` | — |
| `PMS_WORKSPACE_REPO_MIRROR_DIR` | `/var/lib/pms/repos` | — |
| `PMS_WORKSPACE_EGRESS_ALLOWLIST` | 内网 Git + pms | 逗号分隔 |

回滚：

1. 设 `PMS_WORKSPACE_ENABLED=0`；
2. 停止工作区服务；
3. 销毁所有活跃 job（脚本 `scripts/workspace-cleanup.mjs --all`）；
4. 保留 `codeRepositories/workspaceJobs/workspaceArtifacts` 与已提交附件；
5. 恢复 MCP 4 工具或只读工具；不影响 P1–P5。

---

## 10. 验收

- [ ] `create_workspace` 校验需求可见/成员；每用户 1 个、全局 4 个上限生效。
- [ ] `clone_repo` 只允许 allowlist 仓库/分支；浅克隆、无子模块/LFS、commit 记录正确。
- [ ] `read_file/list_files/search_code` 不能越出 `repo/`；符号链接/`.git`/密钥/二进制被拒。
- [ ] `write_file` 只能写 `design/`，扩展名/大小限制生效。
- [ ] `submit_design` 只生成需求草稿；人工确认前不进入评审；附件 SHA-256 正确。
- [ ] TTL 到期自动销毁；重启后孤儿目录/缺失目录对账正确；配额超限停止写。
- [ ] 出网仅 allowlist；无 shell/构建/测试/commit 工具。
- [ ] 每次调用写 `mcpToolCalls`（含 jobId/artifactId）；提交设计稿写活动事件。
- [ ] `PMS_WORKSPACE_ENABLED=0` 时工具禁用且无残留进程/目录。
- [ ] 100+ 用户下 2–4 并发稳定；磁盘/文件数不超配额。

---

## 11. 待拍板

| # | 问题 | 选项 | 建议 |
| --- | --- | --- | --- |
| Q1 | 默认启用 | A P2.5 部署后开；B 默认关、手工开 | **B**：先灰度 |
| Q2 | TTL 是否可续 | A 固定 60 分钟；B 可续 30 分钟 | **A**：防长期占用 |
| Q3 | 仓库镜像 | A 优先本地裸镜像；B 只连远端 | **A**：快且可控 |
| Q4 | 设计稿格式 | A md/txt/pdf/png/jpg/json/yaml；B 仅 md | **A**：够用且可审 |
| Q5 | 单任务产物上限 | A 50MB/10 个；B 100MB | **A** |
| Q6 | 失败 job 目录保留 | A 10 分钟取日志后删；B 保留 1 小时 | **A** |
| Q7 | 工作区服务部署 | A 与 pms 同机；B 独立工作节点 | **B**：隔离更好，MVP 可同机 |
| Q8 | 仓库 token 模式 | A 短期 PAT；B 只读部署密钥 | **A**：可按仓库选 |
