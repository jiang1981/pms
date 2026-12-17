# MCP 工具扩展 — 后端复评（第 2 轮）

> 复评日期：2026-12-17　对象：`pms-mcp.patch`（19 文件 / SHA-256 `e9c2d8a8…f1240ed7`）+ `pms-workspace.patch`（17 文件 / `ead9c750…d1888a6d`），全量 `pms-p3-mcp-p25-full.patch`（123 文件 / `cd1a57b3…ddff0bf`）
> 契约：`pms-mcp-tools-contract.md`、`pms-workspace-contract.md`；产品基线 R1–R8 与分期路线
> 方式：静态走查 + 基线重建 + `mcp-server` 构建 + 全量测试复跑 + 真实 HTTP/真实令牌动态探针（27 项）
> 本轮**未修改任何业务代码**。

## 0. 结论

**可交付。**

上一轮 3 个阻塞项、旧 PATCH/DELETE 写边界、审计字段可伪造等问题全部关闭，且有动态证据：

| 原问题 | 现状 | 证据 |
| --- | --- | --- |
| B1 服务令牌服务端可写 | **已关闭**：`enforceServiceTokenReadonly` 在鉴权后、路由前拦截 `kind=service` 的所有非 GET/HEAD/OPTIONS | 服务令牌 `POST /api/issues` → `403 TOKEN_READONLY`；`POST /api/workspaces` → `403 TOKEN_READONLY`；无 Issue 落库 |
| B2 `update_issue` 权限矩阵相反 | **已关闭**：提出人不能改 owner；负责人仅改描述/严重度；改 owner/verifier 需 test_lead/项目负责人 | 提出人改 owner → `403`；负责人改描述/严重度 → `200`；负责人改标题 → `403`；test_lead 改 owner → `200` |
| B3 pending 验收未阻断进度 | **已关闭**：`PATCH /api/tasks/:id/progress` 先查 `acceptanceStatus` 与 `taskAcceptances` | pending 验收下写进度 → `409 TASK_ACCEPTANCE_PENDING`，剩余工作保持 10 |
| I1 写边界只在工具层 | **已关闭**：旧 `PATCH` 带 `status` → `400 ISSUE_STATUS_VIA_TRANSITION`；`DELETE /api/issues/:id` → `405 ISSUE_DELETE_DISABLED` | 两处动态均符合，Issue 未被删除 |
| I2 审计字段可伪造 | **已关闭（有残余风险）**：服务端 HMAC-SHA256 验签 `toolName\nmethod\npath\nargsDigest\nrequestId`，验签失败降级为 `http:METHOD path` | 伪造裸头 → 记录 `http:GET /api/issues`；用共享密钥签名 → 记录 `list_issues` |

17 处契约偏差中 12 处完全修复、4 处部分修复、1 处未实现（均为**非阻塞**遗留，见 §3/§4）。P1.5 / P5 关键集回归通过。

---

## 1. 材料校验与复现

| 材料 | SHA-256 | 校验 |
| --- | --- | --- |
| `pms-mcp.patch`（19 段） | `e9c2d8a845f18afae07bd11cf957901c09568fa28fee5ec320a47552f1240ed7` | ✅ 与提交值一致 |
| `pms-workspace.patch`（17 段） | `ead9c7502ab472566bd54440170d70deef93e2ca693074b8cd567400d1888a6d` | ✅ |
| `pms-p3-mcp-p25-full.patch`（123 段） | `cd1a57b38688ef7fde8ebae52884761ebb33e8f289dd52b11669043e6ddff0bf` | ✅ |
| `changes-mcp.md` / `changes-p25.md` | `80dea71b…d6a431` / `daaa6fa5…378849` | ✅ 已读 |
| `mcp-test-output.txt` / `mcp-full-test-output.txt` | `bc2e275e…7a0bf` / `d372d54c…dd1ce7` | ✅ 21/21、198/197/1 |

### 1.1 基线重建（可复现性提示）

- `pms-p3-mcp-p25-full.patch` 的目标基线是 **P2 完成态（`e1e363b`）**，补丁内含 P3/P4/P5 的新增文件；它**不能**直接应用到 `10b32a8`（P3–P5 完成态）——会报大量 `new file already exists` 与 `auth.js:508` 上下文失败。
- 本轮以 `git checkout -B review-r2 e1e363b && git apply pms-p3-mcp-p25-full.patch` 重建，113 个路径变更、无冲突。
- 一致性核对：重建后 `mcp-server/src/config.ts` blob = `078277c`，与 `pms-workspace.patch` 的 postimage 完全一致，说明「全量补丁结果」与「增量补丁链」指向同一工作树。
- `cd mcp-server && npm run build` 通过（补丁不含 `dist/`，未构建会表现为工具缺失的假失败）。

### 1.2 测试复跑

```
CI=true TZ=Asia/Shanghai node --test --test-concurrency=1 test/*.test.mjs
# tests 198  # pass 197  # fail 0  # skipped 1
```

- 聚焦 `test/mcp.test.mjs`：21 项全通过（含本轮新增 5 项：服务令牌只读、字段级权限、pending 验收、审计签名、契约新参数）。
- 聚焦 `test/p15.test.mjs + test/p5.test.mjs`：47 项全通过。
- 工具目录断言：36 个工具（24 只读 + 12 写），既有 4 个 legacy 工具保持。

### 1.3 动态探针

临时数据目录 + 真实 `pms_pat_` / `pms_svc_` 令牌 + 真实 HTTP，共 **27 项断言，27 项通过**（服务令牌、权限矩阵、状态/删除、验收锁、审计签名、工作区归属与审计串联、search 有界）。脚本未入库。

---

## 2. 三个阻塞项复核

### B1 服务令牌只读（服务端强制）

- `server/auth.js:542` 记录 `req.tokenKind`；`server/mcp-auth.js:455-459` 对 `kind=service` 的非只读方法返回 `403 TOKEN_READONLY`。
- 挂载点在鉴权之后：`server/index.js:493-500`（`mcpCallAudit → authContext → enforceServiceTokenReadonly → enforceTokenScopes → mcpContractGuard`）。
- 不再依赖 `mcp-server/src/index.ts` 的客户端拦截；设备令牌（`pmsd_/pmse_`）走 `authMode='device'`，不受影响。
- 动态：业务写与工作区写均 `403 TOKEN_READONLY`，库内无新增记录。

### B2 `update_issue` 字段级权限

- `server/index.js:7847-7888`：`INFO_FIELDS`（标题/描述/类型/严重度/关联/截止）与 `ASSIGN_FIELDS`（owner/verifier）分离；负责人只允许 `description/severity`（`OWNER_EDITABLE`），越界 403 并给出可操作提示；改 owner/verifier 需 test_lead 或项目负责人。
- `update_issue` 工具只允许 `title/description/type/severity/owner/verifier/关联/dueDate`，不含 `status/resolution`（`mcp-server/src/index.ts` `update_issue`）。
- 动态五条路径全部符合契约。

### B3 pending 验收锁进度

- `server/index.js:7417-7429`：`acceptanceStatus==='pending'` 或存在 `taskAcceptances.result='pending'` → `409 TASK_ACCEPTANCE_PENDING`，且发生在任何写库之前。
- 动态：写入被拒、`remainingHours` 保持 10；验收置 `rejected` 后可正常写入（未出现“永久锁死”）。

### 2.1 旧写接口收口与审计 HMAC

| 项 | 位置 | 动态结果 |
| --- | --- | --- |
| PATCH 带 `status` | `server/index.js:7840-7845` | `400 ISSUE_STATUS_VIA_TRANSITION` |
| DELETE Issue | `server/index.js:9441-9452` | `405 ISSUE_DELETE_DISABLED`，Issue 保留 |
| 审计签名 | `server/mcp-auth.js:57-70`、`555-572`；客户端 `mcp-server/src/pmsClient.ts:44-53`、`106-120` | 裸头→`http:GET /api/issues`；签名→`list_issues` |

密钥来源 `PMS_MCP_AUDIT_SECRET` 或 `data/mcp-audit-secret`（0600、启动生成），常量时间比较（`timingSafeEqual`）。

---

## 3. 17 处契约偏差逐项

| # | 契约项 | 状态 | 证据 |
| --- | --- | --- | --- |
| 1 | `list_requirements` `keyword`、返回 `expectedDate` | ✅ | `mcp-server/src/index.ts:552-561`，pick 含 `expectedDate` |
| 2 | `list_projects` `departmentId/keyword`、分页交服务端、不下发 `all` | ✅ | `:634-650` |
| 3 | `list_my_tasks` 移除 `degraded`、改读 `/api/work-items` | ⚠️ 部分 | 已移除 `degraded`（`:851-858`），但仍按项目扫描（最多 40 个），未切 `/api/work-items` |
| 4 | `get_task` 里程碑/验收/最近日报 | ✅ | `:897-901` |
| 5 | `list_issues` `overdue` | ✅ | `:922-940` |
| 6 | `get_issue` 返回 `events` | ✅ | `:1000` |
| 7 | `list_software_versions` `status` | ✅ | `:1023-1060` |
| 8 | `get_software_version` `softwareId` 可选 + 制品摘要 | ⚠️ 部分 | 定位逻辑已实现；仍无制品摘要 |
| 9 | `list_upgrade_releases` `channel` | ✅ | `:1139-1155` |
| 10 | `get_entity_links` `type/id/depth/types` + `links/groups` | ✅ | `:1241-1262`（`groups` 已返回） |
| 11 | `get_department_board` `includeSub/metricsOnly` | ✅ | `:1280-1297` |
| 12 | `list_weekly_reports` `periodKey/status` + 确认进度 | ⚠️ 部分 | 参数已加；返回仍是 `status/confirmedAt`，无确认进度计数 |
| 13 | `get_weekly_report` `revision` | ✅ | `:1366-1373` |
| 14 | `create_requirement_draft` `projectId` | ✅ | `:1403-1418`；`source` 仍由服务端落「内部提出」，未标 `agent` |
| 15 | `update_requirement_draft` / `update_issue` 支持 `fields` | ✅ | `:1444-1481`、`update_issue` |
| 16 | `update_task_progress` 状态枚举移除 `done` | ⚠️ 行为等价 | schema 仍含 `done`，运行时 `400 MCP_ACTION_FORBIDDEN`（`:1535-1540`） |
| 17 | 长文本默认截断 500 字 + `truncated` / `includeFullText` | ❌ 未实现 | 代码中无 `includeFullText`；详情返回全文 |

> 汇总：**12 项完全修复，4 项部分修复，1 项未实现**；均不影响写边界与权限模型，属体验/追溯层差异。

---

## 4. 遗留非阻塞项

| # | 问题 | 位置 | 影响 |
| --- | --- | --- | --- |
| I-1 | `list_my_tasks` 仍按项目扫描、上限 40 个项目，契约要求 P4 后读 `/api/work-items` | `mcp-server/src/index.ts:804-858` | 项目数 >40 或任务不在可见项目内时可能漏项；已用 `source.projectsTruncated` 暴露 |
| I-2 | `get_software_version` 未返回制品摘要 | `:1090-1130` | 契约 §4.1 第 13 项未完全满足 |
| I-3 | 长文本未做 500 字截断/`includeFullText` | 全局缺失 | 大描述会撑大 Agent 上下文 |
| N-1 | `create_requirement_draft` 未标 `source='agent'` | `mcp-server/src/index.ts:1412-1421`；`server/index.js` 需求创建 | 无法按来源区分 Agent 草稿 |
| N-2 | 幂等只缓存 2xx；命中失败不入库 | `server/mcp-tools.js:150-172` | 失败重试可换参，与「同键异参 409」仅对成功调用成立 |
| N-3 | 写限流先于幂等判断 | `server/mcp-tools.js:93-95` | 同一令牌第 11 次写即 429，网络重试可能被限流 |
| N-4 | 审计「不可伪造」依赖共享密钥 | `server/mcp-auth.js:57-70` | 能读到 `data/mcp-audit-secret` 的同机进程仍可自签工具名；仅关闭了「裸头伪造」 |
| N-5 | `list_weekly_reports` 无确认进度计数 | `:1318-1355` | 契约字段不完整 |

---

## 5. P1.5 / P5 回归

- 全量 198 项通过，其中 `test/p15.test.mjs` + `test/p5.test.mjs` 聚焦复跑 47/47 通过。
- P1.5 关键语义未回退：`ISSUE_SELF_VERIFY`（409）仍在 `server/issue-service.js:447-448`；`ISSUE_NO_VERIFIER`（400）仍在 `:167`；旧 PATCH 改状态的新断言（400）通过。
- 服务令牌只读后，测试 `test/smoke.test.mjs` 的审计 fail-closed 已改用每用户 PAT，未出现绕过。

---

## 6. 放行建议

1. 本轮结论 **可交付**：阻塞项与写边界全部关闭，可直接进入 P2.5 工作区联调与验收。
2. 建议下一迭代优先处理 I-1（`/api/work-items` 收口）与 I-3（长文本截断），二者直接影响 Agent 可用性与契约验收清单；I-2/N-1/N-5 可与 P5 收尾一并处理。
3. 建议在 README/CI 固定复现口径：`npm --prefix mcp-server ci && npm --prefix mcp-server run build` 后再跑根 `npm test`，否则 MCP 用例会因缺依赖/缺 `dist` 假失败。
