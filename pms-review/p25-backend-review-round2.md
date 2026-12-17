# P2.5 临时工作区 — 后端复评（第 2 轮）

> 复评日期：2026-12-17　对象：`pms-workspace.patch`（17 文件 / SHA-256 `ead9c750…d1888a6d`）、全量 `pms-p3-mcp-p25-full.patch`（123 文件 / `cd1a57b3…ddff0bf`）
> 契约：`pms-workspace-contract.md` v1；配套 `pms-mcp-tools-contract.md`
> 方式：静态走查 + 基线重建 + 全量测试复跑 + 真实 HTTP / 真实本地裸镜像 / 真实令牌动态探针（27 项）
> 本轮**未修改任何业务代码**。

## 0. 结论

**可交付。**

上一轮 3 个阻塞项全部关闭，4 个重要项全部落地，同机 MVP 的缺口已如实记录、没有夸大实现：

| 原问题 | 现状 | 动态证据 |
| --- | --- | --- |
| B1 成员提交派生脱离项目的孤儿草稿 | **已关闭**：他人 `draft` 需求直接追加设计稿；确需新建时继承 `requirement.projectId ?? job.projectId` | 周扬（项目成员）为陈晨的 draft 需求建工作区并提交 → `requirementId` 仍为原需求、`created=false`、需求总数不变、`projectId` 未丢 |
| B2 服务令牌服务端可写 | **已关闭**：`kind=service` 在鉴权后统一 `403 TOKEN_READONLY` | `POST /api/workspaces` → `403 TOKEN_READONLY`；`POST /api/issues` → `403 TOKEN_READONLY`，无落库 |
| B3 审计无 jobId/artifactId、requestId 不同源 | **已关闭**：`mcpToolCalls` 增列并在响应后回填；`workspaceJobs.requestId` 优先取 `x-pms-mcp-request-id` | `create_workspace` 行 `jobId=jobKey / entityType=job`；`submit_design` 行 `artifactId=1 / entityType=artifact`；job 与工具调用 requestId 完全一致 |
| I1 克隆后才发现超配额、无 ulimit | **已关闭**：克隆前 `statfs` + `507 WORKSPACE_DISK_LOW`；git 以 `ulimit -f` 启动 | 静态核对 + 克隆成功路径实测；低磁盘分支有独立审计动作 |
| I2 `search_code` 同步全仓 | **已关闭**：400ms / 8MB / 2000 文件任一触顶即停并置 `truncated` | 实测 `200`、`truncated=false`、4–5ms |
| I3 同机 MVP 与契约部署模型偏差 | **已如实记录**，未伪装实现 | `changes-p25.md` §8 明确列出 4 项缺口 |
| I4 子进程清理不完整 | **已关闭**：git 以 `detached` 启动，超时/销毁/脚本均按进程组 `kill(-pid)`；脚本扫 `/proc` 兜底 | 代码核对 `workspace-service.js:367-379/413`、`scripts/workspace-cleanup.mjs:23-42` |

全量测试复跑 **198 / 197 pass / 1 skip**；工作区聚焦 10/10 通过。

---

## 1. 材料校验与复现

| 材料 | 校验 |
| --- | --- |
| `pms-workspace.patch`（17 段） | SHA `ead9c7502ab472566bd54440170d70deef93e2ca693074b8cd567400d1888a6d` ✅ |
| `pms-p3-mcp-p25-full.patch`（123 段） | SHA `cd1a57b38688ef7fde8ebae52884761ebb33e8f289dd52b11669043e6ddff0bf` ✅ |
| `pms-mcp.patch`（19 段） | SHA `e9c2d8a8…f1240ed7` ✅（同批复核） |
| `p25-test-output.txt` | 10 项全通过（含「B1/B3 项目成员为他人 draft 需求提交」新用例）✅ |
| `p25-full-test-output.txt` | ⚠️ 仍为上一轮 192 项旧结果，不含本轮新增用例；以 `mcp-full-test-output.txt` 与本轮复跑（198）为准 |

- 基线：全量补丁目标基线为 P2 完成态 `e1e363b`，`git apply` 零冲突；重建后 `mcp-server/src/config.ts` blob `078277c` 与增量补丁 postimage 一致。
- `cd mcp-server && npm run build` 通过；未构建会表现为 10 个工作区工具缺失（环境问题，非产品缺陷）。
- 复跑：`CI=true TZ=Asia/Shanghai node --test --test-concurrency=1 test/*.test.mjs` → `198 / 197 / 0 / 1`。
- 动态：临时 `PMS_DATA_DIR`/`PMS_WORKSPACE_ROOT`/本地裸镜像，真实 `pms_pat_`/`pms_svc_` 令牌，27 项断言全部通过。

---

## 2. 阻塞项复核

### B1 设计稿不再脱离项目

- `server/workspace-service.js:994-999`：需求存在且 `status==='draft'` 时**不再区分提出人**，直接追加备注与附件（成员协作路径不再派生新需求）。
- `:1000-1019`：非 draft 才新建，`projectId = requirement?.projectId ?? job.projectId ?? null`。
- 动态：原需求 `status=draft / proposer=陈晨 / projectId=5` 均未改变，需求总数不变，附件在原需求可见。
- **残余（非阻塞）**：非 draft 场景新建草稿虽继承 `projectId`，但没有显式「来源需求」字段，原需求与新草稿的关联只能靠 `workspaceJobs.requirementId` 与审计 `jobId` 串联；建议后续补 `sourceRequirementId` 或活动事件 payload 记录原需求 id。

### B2 服务令牌只读（服务端强制）

- `server/mcp-auth.js:451-459` + `server/index.js:496-497`，位于鉴权之后、路由与契约守卫之前；覆盖 `/api/workspaces` 与全部业务写接口。
- 动态：工作区创建、Issue 创建均 `403 TOKEN_READONLY`；服务令牌读 Issue 仍 `200`，只读语义保留。

### B3 审计串联

- 表结构：`server/db.js:3024-3026` 新增 `jobId TEXT DEFAULT ''`、`artifactId INTEGER`。
- 取值：`server/mcp-auth.js:470-491`（路径 `jobKey` 优先、`create_workspace` 用响应 `job.jobId`、`submit_design` 取首个产物 `artifactId`），`574/615-635` 写库与回填；`entityType` 区分 `job` / `artifact`。
- 同源：`server/workspace-service.js:115-117` 的 `mcpRequestId()` 优先 `x-pms-mcp-request-id`，创建任务时写入 `workspaceJobs.requestId`（`:541-562`）。
- 动态：`workspaceJobs.requestId === x-pms-mcp-request-id`；`create_workspace` 审计 `jobId=jobKey`、`submit_design` 审计 `jobId+artifactId=1`，可按 requestId 串起「工具调用 → job → artifact」。
- 附带确认：未签名的工具调用仍会被记录，只是 `toolName` 降级为 `http:METHOD path`，`jobId` 照常回填（实测 clone/write 行）。

---

## 3. 重要项复核

| 项 | 实现 | 结论 |
| --- | --- | --- |
| 克隆前磁盘检查 | `:592-612` `fs.statfsSync`，可用空间 < 2×单任务上限 → 任务 `failed/WORKSPACE_DISK_LOW` + 审计 + `507`，git 不启动；`statfs` 不可用时退化为克隆后配额 | ✅ |
| git 资源限制 | `:381-405` 以 `/bin/sh -c 'ulimit -f <blocks>; exec git "$@"'` 启动，限制单文件大小；保留超时与 `du`/文件数复核 | ✅（仅文件大小，CPU/内存需独立节点 cgroup） |
| 进程组清理 | `:367-379` `detached:true` + `process.kill(-pid)`；超时路径 `:410-415`；销毁路径同样按组杀 | ✅ |
| `/proc` 兜底清理 | `scripts/workspace-cleanup.mjs:23-42` 扫描 `/proc/*/cmdline`，命中工作区根目录的 git 进程按组强杀，再销毁活跃任务 | ✅（仅同机同账号可见进程，已在文档标注） |
| `search_code` 有界 | `server/workspace-service.js:800+`：`deadline=now+400ms`、`scannedBytes>8MB`、`visited>2000` 任一触顶即停并 `truncated=true`；仍为同步实现 | ✅（异步化留待独立工作节点） |

TTL（15–60 分钟、不可续期）、每用户 1 / 全局 4 并发、克隆后配额、启动对账与孤儿清理逻辑未改动，测试 7/8/9 覆盖并通过。

---

## 4. MVP 缺口记录核对

`changes-p25.md` §8 明确列出且与代码一致，未发现「声称已实现但实际没有」的表述：

1. 低权限 OS 账号（`pms-workspace`）隔离：**未实现**，当前仍以 pms 进程账号运行，依赖 0700 与路径校验。
2. `/internal/*` 端点、独立 `service:workspace` 服务身份、`authRef` 令牌交换：**未实现**（代码中 `authRef` 仅建表，无使用）。
3. cgroup/nsjail/VM 级 CPU/内存/IO 隔离：**未实现**，仅 `ulimit` + 超时 + 磁盘配额。
4. 跨机/跨账号清理：**未实现**，在线脚本仅清理本机同账号 git 进程。

补充：`pms-workspace-contract.md` 的「独立工作节点」部署形态与当前同机进程实现存在差异，文档已如实说明，属既定分期边界。

---

## 5. 残留风险与次要项（非阻塞）

| # | 问题 | 位置 | 说明 |
| --- | --- | --- | --- |
| N1 | `repo.mirrorPath` 未约束在 `PMS_WORKSPACE_REPO_MIRROR_DIR` 内 | `server/workspace-service.js:335-349` | `file://` 形式的 `url` 已限制在镜像目录；`mirrorPath` 仍可由管理员配置为任意可读路径，属后台配置面风险 |
| N2 | `statfs` 失败静默降级 | `:610-612` | 仅剩克隆后配额兜底，极端情况下可能先写盘再失败 |
| N3 | `ulimit -f` 以单任务磁盘上限换算 | `:384` | 单文件上限＝5GB（默认配额），对异常大文件有保护，但对仓库总量仍靠克隆后 `du` |
| N4 | 同步检索最长占用事件循环 400ms | `searchCode` | 已设硬上限，100+ 用户并发下限流与队列仍建议在独立节点补齐 |
| N5 | `/proc` 清理按「cmdline 含工作区根」匹配 | `workspace-cleanup.mjs:31-33` | 同根多任务时会一并终止，属回滚场景可接受 |
| N6 | `p25-full-test-output.txt` 为旧 192 项结果 | 交付材料 | 与本轮 198 项不一致，建议重新生成，避免验收对不上 |

---

## 6. 回归结果与结论

- 全量：**198 项 / 197 通过 / 0 失败 / 1 跳过**（历史既有跳过），与 `changes-*.md` 声明一致。
- 工作区聚焦：`test/p25.test.mjs` 10/10，通过项包含 B1/B3 新用例、TTL 强杀与重启对账、配额终止、开关 404、迁移与回滚脚本。
- MCP 聚焦：21/21；P1.5 + P5 聚焦：47/47。

**结论：可交付。**

阻塞项与重要项均已关闭并有动态证据，MVP 缺口如实记录，未发现新的越权、路径逃逸或审计断链。上述 N1–N6 建议纳入下一迭代（独立工作节点拆分时一并处理），不构成放行阻碍。
