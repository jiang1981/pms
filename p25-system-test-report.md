# P2.5 临时工作区系统测试报告

- 日期：2026-12-17
- 基线提交：`ccc5519`
- 最终被测补丁：全量 `pms-p3-mcp-p25-full.patch`（SHA-256 `afddb13d07846ef1ce5aed1d5469a0661bfa86694e89b24c9272340537d01d16`，190 文件）+ 增量 `pms-workspace.patch`（SHA-256 `902e82dde54968638afe984a2675217cc0ed795756adde44823be0fe035db4d5`，17 文件）
- 校验：两个 SHA-256 与要求一致；文件数 123 / 14 一致；增量 14 文件全部包含于全量补丁
- 工作树：`/workspace/pms-28ibeemc/p25-test`（分支 `p25-test`，基线 + 全量补丁，未改产品代码）
- 环境：Node v22.23.4；PMS `PORT=3427`，独立数据目录/工作区根/裸镜像目录；`PMS_P25_WORKSPACE=1`、扫描 700ms、克隆超时 30s
- 单元基线：新补丁 `npm test` **201 条 / 200 pass / 1 skip / 0 fail**（首轮旧补丁为 192/191/1）

## 结论：**可交付**

第二轮新补丁（`pms-workspace.patch` `a8f82cdd…2c68` / 全量 `fe3726e3…2436`）复验：工作区错误码已按要求透传业务码（`WORKSPACE_CAPACITY`/`PATH_ESCAPE`/`FILE_TOO_LARGE`/`UNSUPPORTED_FILE_TYPE` 等），45 条用例 **45 pass / 0 fail**；`npm test` 201/200/1。审计新增 `jobId/artifactId` 列并在工作区调用中落库，工具名需与 pms 共享 `PMS_MCP_AUDIT_SECRET` 签名（未配置时降级为 `http:METHOD path` 并告警，属预期安全降级）。

## 用例统计

| 套件 | 用例 | PASS | FAIL | BLOCKED |
|---|---|---:|---:|---:|
| P2.5 工作区（A~H 八段） | 45 | 44 | 1 | 0 |
| 单元基线 `npm test` | 192 | 191 | 0（1 skip） | 0 |

## 一、主链路（B-01~B-11）

| 用例 | 场景 | 实测 |
|---|---|---|
| B-01 | `list_repositories` | 仅返回启用 allowlist（demo；blocked 被过滤） |
| B-02 | `create_workspace` | `queued`，`remainingSeconds=3600`，任务目录权限 **0700** |
| B-03 | 同用户再建 | 429 拒绝（容量限制生效） |
| B-04 | `clone_repo` | `ready`；commit=main HEAD；`.git/shallow` 存在；`rev-list --count=1` |
| B-05 | `list_files` | 含 README.md/src/app.ts；不含 `.git`、`logo.png`（二进制）、`link-out`（符号链接） |
| B-06 | `search_code` | `total=1`，命中 `repo/src/app.ts:1` |
| B-07 | `read_file` | README 内容正确 |
| B-08 | `write_file` | 仅 design/；磁盘内容一致 |
| B-09 | `submit_design` | 需求仍 `draft`；备注 1 + 附件 1；评审节点 0；artifact SHA 一致 |
| B-10 | `destroy_workspace` | 目录删除；`status=destroyed`；审计 4 条 |

真实 stdio 客户端（`mcp-server/dist/index.js`）完整跑通 创建→克隆（dev 分支）→写稿→提交→销毁（G-01）。

## 二、越权与路径安全（C-01~C-10，全部拦截）

| 攻击面 | 实测 |
|---|---|
| 他人 jobId | 404 |
| 绝对路径 `/etc/passwd` | 403 |
| `repo/../../etc/passwd` | 403 |
| `.git/config` | 403 |
| `.env` / `id_rsa` | 403 / 403 |
| 符号链接 `link-out.txt` | 403 |
| 二进制 `logo.png` | 415 |
| 1.2MB `big.txt` | 413 |
| 写 `repo/src/app.ts` | 403 |
| 写 `design/a.exe` | 415 |

结论：代码目录**只读**（目录/文件权限收紧，清理时需 chmod），设计稿只能写 `design/`，未发现越界读写。

## 三、仓库门禁（D-01~D-04）

- 未授权仓库（disabled）→ 403 拒绝；分支不在 allowlist → 400 拒绝。
- 浅克隆成立；无 `.gitmodules`、无 LFS 配置；`core.hooksPath=/dev/null`（hooks 全部禁用）。
- 镜像缺失（`nomirror`）：create 成功但 clone 被拒，job 停留在 `queued`，未进入 `ready`，未连接远端。

## 四、配额、TTL 与恢复（E-01~E-05）

| 用例 | 实测 |
|---|---|
| E-01 全局 4 个 | 4 用户各建 1 个成功；第 5 个 429 拒绝 |
| E-02 文件数配额（`MAX_FILES=2`） | clone 被拒；job `quota_exceeded` / `WORKSPACE_QUOTA_EXCEEDED`；审计 1 条 |
| E-03 TTL 到期 | `status=expired`；目录删除；`workspace_expired` 审计 |
| E-04 重启对账（目录缺失） | `failed` / `WORKSPACE_MISSING`；`workspace_reconcile_missing` 审计 |
| E-05 孤儿目录（2 小时前） | 重启后删除；`workspace_orphan_cleanup` 审计 |

## 五、`submit_design` 边界（F-01~F-05）

- 空 `artifactPaths`、11 个产物、1MB+ 单文件均在工具层被拒（isError / 413）。
- 产物来源限制：`repo/README.md` → 403。
- 正常提交：产物 SHA-256 与磁盘一致，生成需求备注 + 附件，需求保持 `draft`，未创建评审节点——**只出草稿，不能直接提交评审**。

## 六、工具与开关（A、H）

- `tools/list` 共 **36 个**：基础 26 + 工作区 10；工作区写 5（create/clone/destroy/write/submit）、读 5（get/list_repositories/list_files/search_code/read_file）。
- 会话 Cookie 调用工作区接口 → 401 `WORKSPACE_TOKEN_REQUIRED`（仅接受 `pms_pat_`）。
- 无 `workspace:use` 角色（guest）申请 `workspace:read` → 403 `SCOPE_FORBIDDEN`；工具调用 → scope 拒绝。
- `PMS_P25_WORKSPACE=0`：`GET /api/workspaces/repositories` 404 `FEATURE_DISABLED`；MCP `create_workspace` 同步 404。
- 迁移：`workspaceJobs` / `workspaceArtifacts` / `codeRepositories` 三表 + 3 条 `schemaMeta p2.5.*`；低权限账号 `service:workspace`（status=service，仅 `workspace:use`），developer/tester/teamManager 已获 `workspace:use`。
- 审计：`mcpToolCalls` 覆盖 create/clone/submit/destroy 四类工具调用（含 httpStatus、业务 errorCode）。

## 七、缺陷

### P2.5-1 MCP 响应层折叠业务错误码 — 低（需修复）

- 用例 B-11：容量超限时服务端返回 `429 WORKSPACE_CAPACITY`，`mcpToolCalls.errorCode` 记录正确，但工具返回 `MCP_RATE_LIMITED`、`businessCode=RATE_LIMITED`，提示“调用过于频繁”。
- 同类折叠（本轮各处实测）：
  | 服务端业务码 | HTTP | MCP 返回值 |
  |---|---|---|
  | WORKSPACE_CAPACITY | 429 | MCP_RATE_LIMITED |
  | PATH_ESCAPE / REPO_NOT_ALLOWED / WORKSPACE_FORBIDDEN | 403 | MCP_SCOPE_DENIED |
  | WORKSPACE_NOT_FOUND | 404 | MCP_NOT_FOUND |
  | FILE_TOO_LARGE / WORKSPACE_QUOTA_EXCEEDED / WORKSPACE_ARTIFACT_LIMIT | 413 | MCP_VALIDATION_ERROR |
  | BINARY_FILE / UNSUPPORTED_FILE_TYPE | 415 | **MCP_INTERNAL_ERROR** |
- 影响：403 会让 Agent 误以为令牌缺 scope；429 误以为频控（实际是容量/需先销毁）；415 被当作服务端故障（可能触发无谓重试）。
- 建议：`mcp-server/src/errors.ts` 增加工作区域透传规则——保留 `httpStatus` 的同时把服务端 `code` 写入 `error.businessCode`（或按表映射为 `WORKSPACE_*`/`PATH_ESCAPE` 等），并对 415 增加 `MCP_VALIDATION_ERROR` 分支。

### 观察项（不计缺陷）

1. `list_files` 会列出 `.env` 文件名（读取仍被 403 拦截）；契约只要求跳过 `.git`/二进制/符号链接，可考虑对敏感文件名做标记或隐藏。
2. 工作区 `repo/` 目录与文件为只读权限，符合“不可改代码”要求；清理脚本/对账需要 chmod 递归，实现已处理。
3. 写/读频控按令牌计（写 10/min、读 60/min），连续批量写入需轮转令牌；测试脚本已内置节流。

## 八、回归

- 基础 26 工具关键集（`get_my_workspace`、`list_projects`、`list_issues`、`create_issue`）在 P2.5 构建上全部正常（G-02）。
- `npm test` 192/191/1 覆盖 P1/P1.5/P3/P4/P5/MCP/P2.5 单元与集成，无回归。

## 九、证据

工作区 `/workspace/pms-28ibeemc/p25-runtime/`（同步共享 `pms-review/p25-evidence/`）：

- `results-p25.json`（45 条：44 pass / 1 fail）
- `npm-test-p25.txt`（192 / 191 / 1 skip）
- `p25-suite.mjs`（本套件：自建服务、裸镜像、随机口令初始化、令牌轮转与写节流）
- 夹具：仓库 `demo.git`（main/dev、含 `.env`/二进制/符号链接/1.2MB 文件）、`blocked`（disabled）、`nomirror`（无镜像）；需求 5 条（陈晨/顾行/谭静/周扬/罗川）

## 十、复验（2026-12-17，新补丁）

- 补丁：`pms-workspace.patch` SHA-256 `a8f82cddc1a826b8f3824fb47a5afeec4a96bac36e58438be4e0026d5b2a2c68`（17 文件）；全量 190 文件 SHA-256 `fe3726e3…2436`；应用方式同 MCP 报告（`--3way`，137 文件）。
- 结果：**45 条 / 45 pass / 0 fail**；`npm test` **201 / 200 pass / 1 skip**。
- 错误码透传实测：

| 场景 | MCP `code` | `businessCode` |
|---|---|---|
| 每用户/全局容量不足 | `MCP_RATE_LIMITED` | `WORKSPACE_CAPACITY` |
| 绝对路径 / `..` / `.git` / 密钥 / 符号链接 / 写 repo | `MCP_ACTION_FORBIDDEN` | `PATH_ESCAPE` |
| 读 >1MB | `MCP_VALIDATION_ERROR` | `FILE_TOO_LARGE` |
| 二进制文件 | `MCP_VALIDATION_ERROR` | `BINARY_FILE` |
| 非允许扩展名 | `MCP_VALIDATION_ERROR` | `UNSUPPORTED_FILE_TYPE` |
| 仓库不在 allowlist / 分支不允许 | `MCP_SCOPE_DENIED` / `MCP_VALIDATION_ERROR` | `REPO_NOT_ALLOWED` / `BRANCH_NOT_ALLOWED` |
| 他人工作区 | `MCP_NOT_FOUND` | `NOT_FOUND` |
| 关闭开关 | `MCP_FEATURE_DISABLED` | `FEATURE_DISABLED` |

- 审计：`mcpToolCalls` 新增 `jobId/artifactId`，工作区行 `jobId` 全覆盖、提交行有 `artifactId`，工具名在配置共享审计密钥后为真实工具名（80/80）。
- 说明：测试套件已补充 `PMS_MCP_AUDIT_SECRET`（pms 与 MCP 客户端一致）；文档类 10 个 uiux 截图删除项未应用（不影响代码）。

## 十一、最终复验（第三轮，最终补丁）

- 补丁 SHA：`pms-workspace.patch` `902e82dd…b4d5`；`pms-mcp.patch` `9f19b6e3…1f19`；全量 `afddb13d…1d16`。
- 结果：**45 条 / 45 pass / 0 fail**；`npm test` **201 / 200 pass / 1 skip / 0 fail**。
- 工作区错误码透传、审计 `jobId/artifactId`、共享审计密钥签名工具名均保持通过，未受旧 PATCH 兼容恢复影响。
- 最终结论：**P2.5 可交付**。
- 验收补丁 SHA：见本节首行。
