# PMS P0（P0a + MCP + P0b）第二轮后端复评

> 对象：`current-changes-v2.patch`（`73ff1a6..6a9758d`，30 文件，+3931/−444），复评增量 `249961b..6a9758d`（13 文件）
> 方式：`git checkout 6a9758d`（干净克隆）→ `npm install` → `npm test` → 起真实服务逐条实测（默认 `PMS_DATA_DIR` 隔离、端口 3101/3104）。**只复评，未改代码。**
> 行号均为 v2 文件内容。

---

## 0. 结论

**可进入 P1。**

上轮 6 个阻塞项**全部真实闭合**（不只是代码有改动，均实测复现了预期行为）；上轮 12 个重要项中 10 项已修，2 项（列表 N+1、同步 scrypt）确认未动、转入 P1 技术债；本轮未发现新的阻塞项。

但必须带 4 个"生产上线前必修"一起走：迁移前备份实际是空库（N1）、令牌 scope 可被 `*` 整体跳过（N2）、未映射路径默认落到 `workspace` 域导致语义错位（N3）、管理员重置密码未包事务（N4）。这 4 项都不阻塞 P1 开发，但 N1/N4 属于"事故时才暴露"的类型，建议在 P1 第一个迭代内清掉。

---

## 1. 六条阻塞的闭合验证

| # | 上轮问题 | 结论 | 实测证据 |
| --- | --- | --- | --- |
| B1 | 停用不失效会话 | ✅ 闭合 | 停用后旧 Cookie `GET /api/auth/me` → **401 `SESSION_REVOKED`**、`/api/projects` → **401**；同用户令牌 → **401** |
| B2 | 令牌 scope 未落地、可换出会话 | ✅ 闭合 | `project:read` 令牌：`GET /api/projects` **200**、`POST /api/issues` **403 `TOKEN_SCOPE_FORBIDDEN`**；`change-password` **403 `TOKEN_NOT_ALLOWED`** 且**无 `Set-Cookie`**；`logout`/`GET /api/auth/tokens` 均 403 |
| B3 | 服务身份可指向真人 | ✅ 闭合 | `PMS_SERVICE_ACTOR=林一` 启动即抛错退出（`mcp-auth.js:170`）；真人 `林一` 仍 `status=active`、`role=admin`、`passwordHash=scrypt$...`、`isService=0` |
| B4 | `trust proxy=true` 可伪造身份 | ✅ 闭合 | `PMS_TRUST_PROXY=false` 下轮换 `X-Forwarded-For` 22 次 → 第 21 次 **429**；受信来源改用 `req.socket.remoteAddress`（`auth.js:123-130`）；空 `PMS_TRUSTED_CIDRS` 已可禁用 |
| B5 | department 被 `daily:viewAll` 绕过 | ✅ 闭合 | 团队管理 `GET /api/daily-reports` → `canViewAll=false`，与 `/api/projects` 的 `dataScope=department`/`canViewAll=false` 一致；5 处均已改 `canViewAllDaily`（`index.js:4981/5291/7579/7627/7724`） |
| B6 | 审计可跳过、写操作不 fail-closed | ✅ 闭合 | 不带 `x-pms-mcp-tool` 的 Bearer 写 → 落 `toolName=http:POST /api/issues`、`status=success`；越权 → `status=denied`+`errorCode`；`ALTER TABLE mcpToolCalls RENAME` 后写请求 → **500 `AUDIT_UNAVAILABLE`**，`issues` 计数 8→8 不变 |

补充确认（B1 的原子性）：`PATCH /api/system/users` 与 `change-password` 都在 `BEGIN IMMEDIATE` 内完成"改状态/改密码 + 撤销会话 + 撤销令牌"（`index.js:8946-8970`、`auth.js:438-452`），撤销逻辑与凭据变更不再有中间态。

---

## 2. 上轮重要项抽查

| # | 项 | 结论 | 证据 |
| --- | --- | --- | --- |
| I1 | CSRF 续期 | ✅ | `/api/auth/me` 响应含 `Set-Cookie`（实测 1 条）；`touchSession` 同步续期 `pms_csrf`（`auth.js:253-267`） |
| I2 | 锁定防 DoS | ✅ | 按 `(username, ip)` 窗口：同 IP 第 5 次 423；**换 IP 用正确密码 200**，攻击者无法再锁死他人 |
| I3 | 防枚举 | ✅ | 存在账号 `tanjing` 与不存在 `ghostuser2` 同 IP 序列完全一致：`401 401 401 401 423 423`；未知账号走 `dummyHash()` 等价 scrypt |
| I4 | 重置密码 / 撤销令牌 | ✅ | 新增 `POST /api/system/users/:id/reset-password`（`index.js:8997`）：返回一次性密码、撤销会话（实测 `SESSION_REVOKED`）、返回 `revokedTokens`；改密/停用均撤销令牌 |
| I5 | 令牌过期 | ✅ | 新签令牌 `expiresAt=2027-03-16`（90 天）；迁移对历史 `expiresAt IS NULL` 回填 90 天（`db.js:2906`） |
| I6 | 令牌 API | ✅ | `GET/POST/DELETE /api/auth/tokens` 可用；非管理员只能管自己；Bearer 一律 403 |
| I7 | `lastUsedAt` 节流 / 审计清理 | ✅（部分） | 连续两次调用 `lastUsedAt` 不变（60s 节流）；`cleanupMcpArtifacts` 保留 180 天 + 缺的 4 个索引已补 |
| I9 | 迁移事务 + 备份 | ⚠️ | 事务 ✅（`db.js:3090-3106`，失败 `process.exit(1)`）；**备份 ❌ 见 N1** |
| I10 | logout 幂等 / me 的 auth / passwordHash | ✅ | 未登录 logout 已白名单（`auth.js:585-587`）；`/api/auth/me` 令牌分支返回 `auth.mode/tokenId/scopes`；建号响应改白名单字段，`/api/system/rbac` 实测**无 passwordHash**，且新增 `username` |
| I11 | 异步 scrypt / 参数上界 | ❌ 未修 | `server/password.js` 本增量未改动，仍是 `scryptSync`，`verifyPassword` 仍用库内 `N/r/p` |
| I12 | 测试与 CI | ✅（基线） | `npm test`：**4 pass / 2 skip**；`.github/workflows/ci.yml` 含 build+test+MCP 构建 |
| I8 | 列表/批量 N+1 | ❌ 未修 | `server/data-scope.js`、`projects-query.js` 本增量未改动，`relatedProjectMap` 全表扫描 + 逐行 `assertProjectVisible` 仍在 |

---

## 3. 本轮新发现

### 阻塞

无。

### 重要（生产上线前必修）

#### N1 迁移前备份是空库：WAL 未 checkpoint 就 `copyFileSync`

- **位置**：`server/db.js:3078-3088`（`backupBeforeP0Migration`）、`server/db.js:85`（仅 `node:sqlite` 开 WAL）
- **问题**：备份用 `fs.copyFileSync(pms.db)`，但 WAL 模式下建表/回填的页都还在 `pms.db-wal`，主库文件仍是空壳。备份被当作"迁移前可回滚点"，实际不可用。
- **实测**：`/tmp/v2data/backups/pms-pre-p0-2026-12-16T01-52-12-581Z.db` = **4096 字节、0 张表**；同目录 `pms.db` 704 KB + `pms.db-wal` 4.1 MB（59 张表）。既有 `pms-2026...db` 同样是 4096 字节（老问题，但本次把它当成保障对外声明）。
- **影响**：迁移写错数据（如用户名回填、部门回填）时没有可恢复点；上线回滚演练会直接失败。Node 20（wasm，无 WAL）分支不受影响，所以是"环境相关、静默失效"。
- **修复**：备份改为 `PRAGMA wal_checkpoint(TRUNCATE)` 后再复制，或直接 `VACUUM INTO '<path>'`（原子快照）；备份后校验表数量，不一致则拒绝启动并告警。

#### N2 `scopes: ["*"]` 被放行，scope 层可整体跳过

- **位置**：`server/mcp-auth.js:48-57`（`assertScopesAllowed` 对 `*` 直接 `continue`）、`server/mcp-auth.js:337-338`（`if (scopes.includes('*')) return next()`）
- **问题**：契约 §5.7.1 的 scope 表里没有 `*`，且要求"scopes 必须是本人权限的子集、不得含 `system:*`"。实现允许客户端自行签发 `*` 令牌，`enforceTokenScopes` 见 `*` 直接放行，等于把 B2 新建的收敛层变成可关掉的开关。
- **实测**：管理员 `POST /api/auth/tokens {"scopes":["*"]}` → **201**；该令牌 `GET /api/system/rbac` **200**、`POST /api/system/users` **201（成功建号）**。guest 也能签发 `*`，但仍受 RBAC 约束（`system/rbac` 403），说明**无提权，但 scope 完全失效**。
- **影响**：Agent 侧"只做草稿/查询"的边界从"服务端强制"退化为"客户端自觉"；一旦有调用方按文档试 `*`，就会拿到与人等价的令牌。
- **修复**：`assertScopesAllowed` 拒绝 `*`（或仅允许 `PMS_SERVICE_*` 内部使用）；对 `system:*` 域已拒绝，建议同时禁止把 `*` 写进 `apiTokens.scopes`，并对历史 `*` 行迁移为显式域集合。

#### N3 未映射路径默认落到 `workspace` 域，语义两侧都不对

- **位置**：`server/mcp-auth.js:302-312`（`PATH_DOMAIN` 只覆盖 8 类前缀）、`server/mcp-auth.js:333`（`const domain = hit ? hit[1] : 'workspace'`）
- **问题**：`/api/overview`、`/api/management/*`、`/api/team/*`、`/api/alerts`、`/api/reviews`、`/api/temp-tasks`、`/api/baseline-changes`、`/api/config`、`/api/snapshots/*` 全部落到 `workspace` 域。而 `workspace:*` 在 API 签发路径上**永远签不出来**（`assertScopesAllowed` 要求 `permissions` 里有 `workspace:` 前缀的权限，权限目录里不存在），CLI 却能签。
- **实测**：服务令牌（`SERVICE_SCOPES` 含 `workspace:read`）`GET /api/overview` → **200**、`GET /api/alerts` → **200**；同一服务令牌 `GET /api/team/cockpit` → 403（RBAC 拦住）。用户令牌访问 `/api/overview` → 403（同域缺失）。
- **影响**：① 服务令牌靠一个语义为"临时工作区"的 scope 读到了看板与预警，超出"最小权限"；② 用户令牌对这些接口无路可走，P2.5 工作区工具上线时会踩坑；③ scope 表与路径映射不在同一份契约里，后续容易继续漏。
- **修复**：改为**默认拒绝**，并把 `overview/management/team/alerts/reviews/temp-tasks/baseline-changes` 显式映射到契约里的域（或新增 `portfolio:read` 等）；`workspace` 只保留给 `/api/workspaces*`。

#### N4 管理员重置密码未包事务，与 B1 的原子性目标不一致

- **位置**：`server/index.js:8997-9018`
- **问题**：`UPDATE systemUsers`（改密码）→ `revokeUserSessions` → `revokeUserTokens` 三条独立语句，无 `BEGIN`。进程在中间崩溃/抛错时，会留下"密码已换但旧会话、旧令牌仍有效"的状态——正是 B1 要消除的中间态。同为凭证变更的 `change-password`、`PATCH user` 都已包事务，此处遗漏。
- **影响**：低概率，但属于安全路径上的不一致；审计里也只会留下"已重置"的记录。
- **修复**：按 `auth.js:438-452` 的写法包 `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`；`reset-password` 与 `DELETE user` 一并统一。

### 次要

| # | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| M1 | `mcp-auth.js:412-450` | `mcpCallAudit` 挂在 `authContext` **之前**，写请求在鉴权前就插审计行：实测 3 次伪造 Bearer 的 `POST /api/issues`（全 401）→ `mcpToolCalls` 19→22 | 审计插入移到 `authContext` 之后（或校验令牌可解析后再插），保留"无效令牌 401"记为 `denied` 的能力但避免匿名放大表 |
| M2 | `mcp-auth.js` 的 `actorType` 赋值 | 取值 `token/header/anonymous`，契约 §2.1 要求 `user/service`；服务令牌实测 `actorType=token` | 按 `kind` 映射 `user/service`，另设 `authMode` 列 |
| M3 | `index.js:434-447` | `tokenView` 不含 `userId/userName`，管理员用 `?userId=` 查他人令牌时无法确认归属 | 管理员视图补 `userId/userName` |
| M4 | `index.js:463-500` | 无 20 个有效令牌上限（契约 409 `TOKEN_LIMIT_EXCEEDED`）；`scopes` 缺省被填默认值（契约要求必填 + 400） | 补上限校验；缺省改为 400，或回写契约 |
| M5 | `index.js:481-489` | `issueToken` 的所有异常都映射为 400 `TOKEN_SCOPE_FORBIDDEN`（TTL 非法也报 scope） | 区分 `INVALID_TOKEN_TTL` / `INVALID_TOKEN_SCOPE` |
| M6 | `index.js:468-473` | 非管理员传 `body.userId` 被**静默忽略**（实测 guest 带 `userId:1` → 201，实际签给自己） | 显式 403，避免调用方误判 |
| M7 | `mcp-auth.js:217` | `JSON.parse(existing.scopes \|\| '[]')` 无 try/catch，脏数据会让启动直接失败 | 加兜底解析 |
| M8 | `db.js:2790-2810` | 凭据 CSV/管理员初始密码文件在迁移事务**内**写盘，回滚后文件残留且与库不一致 | 事务提交后再落盘，或失败时删除本次生成的凭据文件 |
| M9 | `index.js:8701-8715` | `rbacPayload` 新增的 `dataScope: row.dataScope` 未在 SQL 中取该列 → JSON 中字段被丢弃（实测 users[0] 无 `dataScope`） | 查询补 `r.dataScope`，否则删掉该字段 |
| M10 | `index.js:400-418` | `/api/members` 对任意登录用户（含 guest）返回全部成员的 `email/employeeId` | 只返回姓名/部门/角色，邮箱按需鉴权 |
| M11 | `index.js:248-264` | `PMS_TRUST_PROXY` 默认 `loopback`：本机其他进程仍可伪造 `XFF`；若反向代理不在 loopback，则全部用户共用代理 IP，20 次失败会锁死所有人 | 部署文档写清"代理必须同机/设 `PMS_TRUST_PROXY=1`"；对共享 IP 的 429 加二级判定（账号维度优先） |
| M12 | `mcp-auth.js:517-524` | `cleanupMcpArtifacts` 删除 30 天前已撤销令牌 → 审计行 `tokenId` 悬空，追溯断链 | 令牌改为软删（保留行，仅清敏感列），或审计行冗余 `tokenPrefix` |
| M13 | `auth.js:381-384` | 停用账号登录返回 `401 INVALID_CREDENTIALS`（契约写 `403 ACCOUNT_DISABLED`），属刻意的防枚举取舍 | 回写契约 §5.1，避免验收时对不上 |
| M14 | `index.js:3391-3404` | `department` 档位且操作人无部门时 `Number(null)=0`，任何创建都 403 | 明确返回"请先在用户管理中设置主部门" |
| M15 | `test/smoke.test.mjs` | 4 条真实用例覆盖登录/CSRF/scope/列表/404，但 **B1/B3/B6 这三类阻塞没有回归断言**，`*` 与 workspace 映射也没有 | 补 4 条：停用后 401、`SERVICE_ACTOR=真人` 拒绝启动、审计 fail-closed、跨部门创建 403 |

---

## 4. 修复引入的专项风险（本轮重点）

**会话撤销原子性**：`PATCH user` 与 `change-password` 已原子（实测停用后立即 401），但 `reset-password` 未包事务（N4）；另外 `change-password` 在 `COMMIT` 之后才轮换当前会话，若 `createSession` 抛错，用户会被登出但密码已生效——可接受，建议把"撤销当前会话 + 建新会话"也移入同一事务。

**令牌接口权限**：`requireSessionOnly` + `enforceTokenScopes` 双保险，Bearer 无法触碰 `/api/auth/tokens`（实测 403）；非管理员只能操作本人令牌（越权查询返回 404，不泄露存在性）。剩余问题是 `*`（N2）与非管理员 `userId` 被静默忽略（M6）。

**迁移回滚**：事务与失败退出已到位（`db.js:3090-3106`），失败即 `ROLLBACK` + `process.exit(1)`；但"备份"不可用（N1），且备份只在 `schemaMeta.p0b` 缺失时做一次——**已部署 v1 的环境升级到 v2 时不会备份**（v2 新增 `isService`、`apiTokens.tokenPrefix/revokedBy/revokeReason` 等列）。建议改为按 `schemaMeta` 版本号判断。

**审计写入性能**：每次 Bearer 写 = 1 次 `pending` INSERT + 1 次 UPDATE，读 = 1 次 INSERT（实测 15 次写 0.51s ≈ 34ms/次，15 次会话读 0.44s ≈ 29ms/次，增量约 3–5ms），当前规模可接受。真正要注意的是：审计表小时级 `DELETE ... WHERE createdAt < ?`（有索引 ✅）与写请求同步落库在 wasm 驱动（无 WAL）下会与业务写竞争；建议 MCP 高频场景先压测再定保留期。

---

## 5. 测试与 CI

- `npm test`：**4 pass / 2 skip**，用例真实拉起子进程 + 临时数据目录，断言覆盖"首登强制改密、未登录 401、CSRF 403、scope 读/写、`TOKEN_NOT_ALLOWED`、吊销后 401、列表部门字段、详情 404"。
- CI（`.github/workflows/ci.yml`）：`npm ci` → `npm run build` → `npm test` → MCP 构建，顺序合理。
- 缺口见 M15：本次修复的 3 个阻塞没有对应断言，回归保护不足。

---

## 6. 遗留（转入 P1 技术债）

| 项 | 说明 |
| --- | --- |
| 列表/批量 N+1（上轮 I8） | `relatedProjectMap` 每次请求全表扫 tasks/issues/requirements/changes；`/api/acceptances`、`bulk`、`temp-tasks`、`alerts` 逐行调用。数据量上来后是全站卡顿（同步驱动）。建议请求级缓存 + SQL 下推 |
| 同步 scrypt（上轮 I11） | `scryptSync` 阻塞事件循环；建议改异步版并加参数白名单/重哈希 |
| 部门 404/403 顺序（上轮 M1） | department 档位仍可探测部门是否存在 |
| `/api/uploads/:filename` 无归属校验（上轮 M9） | 任意登录用户可按文件名下载任意附件 |
| 令牌/审计 UI、令牌限流、`upgrade:*` scope | 契约已注明留到 P1/P5 |

---

## 7. 附录：关键复现

```bash
# B1 停用即失效（会话 + 令牌）
curl -c cc.jar -X POST :3101/api/auth/login -d '{"username":"chenchen","password":"..."}'
TC=$(curl -b cc.jar -X POST :3101/api/auth/tokens -H "x-pms-csrf: $C" -d '{"scopes":["issue:write"]}' | jq -r .token)
curl -b a.jar -X PATCH :3101/api/system/users/1 -H "x-pms-csrf: $A" -d '{"status":"disabled"}'   # 200
curl -b cc.jar :3101/api/auth/me -w '%{http_code}'          # 401 SESSION_REVOKED
curl -H "Authorization: Bearer $TC" :3101/api/projects -w '%{http_code}'   # 401

# B2 scope / TOKEN_NOT_ALLOWED
curl -H "Authorization: Bearer $T1" :3101/api/projects                      # 200 (project:read)
curl -H "Authorization: Bearer $T1" -X POST :3101/api/issues -d '{...}'     # 403 TOKEN_SCOPE_FORBIDDEN
curl -D - -H "Authorization: Bearer $T1" -X POST :3101/api/auth/change-password   # 403，无 Set-Cookie

# N2 通配作用域
curl -b a.jar -X POST :3101/api/auth/tokens -H "x-pms-csrf: $A" -d '{"scopes":["*"]}'   # 201
curl -H "Authorization: Bearer $STAR" -X POST :3101/api/system/users -d '{...}'         # 201（scope 未拦截）

# N3 workspace 落点
curl -H "Authorization: Bearer $SVC" :3101/api/overview -w '%{http_code}'   # 200（SERVICE_SCOPES 只有 workspace:read）

# B6 fail-closed
sqlite3 data/pms.db "ALTER TABLE mcpToolCalls RENAME TO mcpToolCalls_off"
curl -H "Authorization: Bearer $SVC" -X POST :3101/api/issues -d '{...}'    # 500 AUDIT_UNAVAILABLE，issues 计数不变

# N1 备份不可用
ls -l data/pms.db data/pms.db-wal data/backups/pms-pre-p0-*.db               # 704K / 4.1M / 4096B
sqlite3 data/backups/pms-pre-p0-*.db "SELECT COUNT(*) FROM sqlite_master WHERE type='table'"   # 0
```
