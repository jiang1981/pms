# PMS P0a（登录/会话）+ MCP 令牌与审计 + P0b（部门数据范围）后端评审

> 评审对象：`current-changes.patch`（基线 `73ff1a6`，26 文件，+2957/−420）
> 契约基线：`pms-p0-contract.md`、`pms-p1.1-contract.md`（as-built）、`overall-solution.md`
> 方式：静态走查 + 本地起服务实测（Node 22 / node:sqlite，端口 3101/3102）。本轮只评审，未改任何代码。
> 行号均指**打补丁后**的文件内容。

---

## 0. 结论

**修复后合并。**

主体设计方向正确：不透明会话 + 库存 SHA-256、Cookie/CSRF 双提交、`req.actor` 统一来自会话、Bearer 优先、项目可见性收敛为 404、部门档位进入 `dataScope`、迁移幂等（实测二次启动不重发密码、不改角色档位）。已实测通过的项见 §7。

但存在 **6 个阻塞项**，全部集中在"身份是否真正可控/可撤销"这一条主线上：停用不失效、令牌不受 scope 约束、服务身份可覆盖真实用户、代理信任可伪造身份、department 档位被 `daily:viewAll` 绕过、审计可被跳过。这 6 项都属于"上线即成为事故"的类型，且修复面都不大。

### 优先修的 3 项

| 优先级 | 项 | 理由 |
| --- | --- | --- |
| 1 | **B1 + B2：身份失效链**（停用不踢会话、令牌不受 scope 约束、令牌能换出浏览器会话） | 一个"停用/吊销无效"的安全缺口，同时违反 P0a 与 MCP 两份契约的验收条款；实测均已复现 |
| 2 | **B3 + B4：身份可被覆盖**（`PMS_SERVICE_ACTOR` 指向真人 → 覆盖其密码与角色；`trust proxy=true` → `X-Forwarded-For` 伪造 `req.ip`，dual 兜底可被外部冒充） | 前者是启动即破坏数据（实测把 `林一` 的 `passwordHash` 改成 `!`、角色改成 `mcpService`），后者让 IP 频控与受信网段判定同时失效 |
| 3 | **B5：department 档位的日报口径** | P0b 契约 §6.3 明确点名"`department` 档位不得因 `daily:viewAll` 绕过"，当前 5 处仍是旧判定，团队管理可读全部部门日报 |

紧随其后应一并处理 **B6（审计完整性）**——改动量最小，但它是 Agent MCP 的验收红线。

---

## 1. 环境与验证方法

```bash
git clone https://github.com/jiang1981/pms.git /tmp/pms-review
cd /tmp/pms-review && git checkout -b review/p0a-p0b 73ff1a68565c022ff0510e7e5734ba50e06cc979
git apply /trae/shared/.../pms-review/current-changes.patch   # 应用成功
npm install && PORT=3101 node server/index.js                 # 迁移 + 种子成功
```

实测覆盖：登录/改密/CSRF/限流/锁定/令牌鉴权/审计落库/部门筛选与 404/403/迁移幂等/停用后会话可用性。关键观测均写入 §3、§4 的"实测"段，复现命令见 §8。

未覆盖：前端交互、浏览器 Cookie 行为（除 `Set-Cookie` 头）、1000 项目/10000 任务量级压测、并发写。

---

## 2. 阻塞（必须修复后合并）

### B1 停用账号后，已有会话仍然完全可用

- **位置**：`server/auth.js:213-231`（`loadSessionByToken` 只取 `u.id`，不校验 `status`）、`server/auth.js:509-521`（`actorViewFromRow` 硬编码 `accountStatus:'active'`）、`server/index.js:8719-8782`（`PATCH /api/system/users/:id` 改 `status` 后不做任何撤销）
- **问题**：会话解析只查 `authSessions` 与用户是否存在，未检查 `systemUsers.status`；管理员"停用"只改列，既不 `revokeUserSessions`，也不撤销 `apiTokens`。契约 §3「撤销：…管理员停用/重置密码 → 撤销该用户全部会话」与 §5.7.4「停用用户 → 撤销该用户全部 apiTokens」均未实现（`index.js` 全文没有任何 `revokeUserSessions`/`revokeToken` 调用）。
- **影响**：R2「系统管理员维护用户」的核心能力失效。停用一个离职/异常账号后，其浏览器会话仍可按 `dataScope` 读写业务数据，最长可延续到空闲 8h / 绝对 7d（`remember` 则是 30 天）。这是安全事件级别的问题，且不留任何痕迹。
- **实测**：`陈晨` 登录 → 管理员 `PATCH /api/system/users/1 {"status":"disabled"}` 返回 200 → 该会话 `GET /api/auth/me` **200**、`GET /api/projects` **200**。
- **修复**：
  1. `loadSessionByToken` 取 `u.status`，非 `active` 直接返回 `{error:'UNAUTHENTICATED'}`（与 Bearer 分支 `mcp-auth.js:188` 保持一致）；
  2. `PATCH` 检测到 `active→disabled` 时调用 `revokeUserSessions(id)` + 新增 `revokeUserTokens(id)`；
  3. 角色变更可选（当前每请求重查用户行，角色已即时生效，无需失效）；
  4. `actorViewFromRow` 删掉硬编码的 `accountStatus:'active'`，或改为真实值，避免后续误用。

### B2 令牌 scope 完全未落地；Bearer 还能调用会话专属接口并换出浏览器会话

- **位置**：`server/mcp-auth.js:31-41`（`issueToken` 存 `scopes` 但无人读）、`server/mcp-auth.js:175-191`（`resolveBearerToken` 只返回 `{tokenId,userId,kind}`，无 scope）、`server/auth.js:428-451`（`loadAuthContext` 的 Bearer 分支不落 `req.tokenScopes`）、`server/index.js:333-352`（`/api/auth/change-password` 未拒绝令牌）、`server/index.js:305-313`（`/api/auth/logout` 未拒绝令牌）；`server/auth.js:537-573`（`requireCsrf` 对 Bearer 整体跳过）
- **问题**：
  1. 契约 §6.2「调用时取 scope 与 RBAC 的交集」、§5.7.4「`TOKEN_SCOPE_FORBIDDEN`」没有任何实现，全仓没有 `requireTokenScope`；
  2. 契约 §5.7.4 要求 `change-password`/`tokens`/`logout` 对令牌返回 `403 TOKEN_NOT_ALLOWED`，实际三个接口都不拦；
  3. `change-password` 对 Bearer 请求会走 `setSessionCookie`（`auth.js:401-404`），在令牌请求的响应里下发浏览器会话 Cookie；
  4. 该路径 `sessionId` 为 `undefined`，`revokeUserSessions(row.id, undefined)` 会**撤销该用户全部其他会话**（`auth.js:264-269` 的 `? IS NULL` 分支）。
- **影响**：CLI 签发的令牌（`scopes: []`）等价于"该用户 RBAC 的完整副本"，Agent 拿到即等于拿到人；同时任何一个令牌都能把对应真人的所有设备踢下线，并在响应里给自己种一个可复用的浏览器会话。这与"Agent 只做草稿、查询、非审批类更新"的边界直接冲突。
- **实测**：`node server/token-cli.js issue --user 林一`（`scopes: []`）→ `GET /api/system/rbac` **200**、`POST /api/system/users` **201（成功建号）**；`POST /api/auth/change-password` **200**，响应头含 `Set-Cookie: pms_session=...; pms_csrf=...`；调用后原管理员 Cookie 立即变成 `SESSION_REVOKED`。
- **修复**：
  1. 增加 `requireTokenScope(req, scope)`，在 `requirePermission` 之前执行：Bearer 时按 `apiTokens.scopes` 收敛（`GET` 需 `*:read`，写需 `*:write`），未命中 403 `TOKEN_SCOPE_FORBIDDEN`；`scopes` 为空即拒绝一切业务接口；
  2. 在 `/api/auth/change-password`、`/api/auth/logout`、未来的 `/api/auth/tokens*` 前置 `if (req.authMode==='token') 403 TOKEN_NOT_ALLOWED`；
  3. `changePasswordForUser` 增加守卫：`req.authMode==='token'` 时不得 `setSessionCookie`；
  4. 签发时校验 scopes ⊂ 本人权限、禁 `system:*`（契约 §5.7.1），并落 `expiresAt`（见 I5）。

### B3 `PMS_SERVICE_ACTOR` 可以指向真实用户，启动时覆盖其密码与角色

- **位置**：`server/mcp-auth.js:16-17`（`SERVICE_ACTOR` 直接取环境变量，无校验）、`server/mcp-auth.js:87-109`（`ensureServiceUser` 按 `name` 查人，命中后 `UPDATE systemUsers SET passwordHash='!', roleId=mcpService`）
- **问题**：服务身份用"人类账号表 + 姓名"承载，且启动时无条件把查到的账号改写为服务账号：密码置成不可登录标记 `!`、角色改成 `mcpService`、`mustChangePassword=0`。契约 §8 明确「`PMS_SERVICE_ACTOR`…不可配置成人名」，实现没有任何防线。
- **影响**：运维只要按旧习惯设一个 `PMS_SERVICE_ACTOR=林一`（旧契约默认值就是人名风格 `service:automation`，很容易被写成真人），**重启即造成不可逆事故**：该管理员无法登录（密码哈希被覆盖）、丢失管理员角色，且审计里所有 Agent 操作都记成"林一"。同时破坏 R4/R8 的追溯可信度。
- **实测**：`PMS_DATA_DIR=/tmp/pms-hijack PMS_SERVICE_ACTOR=林一` 启动后查询：`{name:'林一', role:'mcpService', passwordHash:'!', mustChange:0}`。
- **修复**：
  1. `SERVICE_ACTOR` 强制命名空间，如 `service:<name>`，启动时校验不得与任何 `systemUsers.name` 相同，命中即 `throw` 拒绝启动；
  2. 不复用 `passwordHash` 表达"不可登录"，改用独立列或 `status='service'`（至少要区分"未初始化"与"禁用"）；
  3. `ensureServiceUser` 只创建、不改写既有账号的 `roleId/passwordHash`（当前每次启动都重置，人工调整会被抹掉）。

### B4 `trust proxy=true` + 受信网段 header 兜底：`req.ip` 可伪造，身份可被冒充

- **位置**：`server/index.js:238`（`app.set('trust proxy', true)`）、`server/auth.js:103-127`（`isTrustedHeaderSource` 基于 `req.ip`）、`server/auth.js:289-295`（IP 频控基于 `req.ip`）、`server/auth.js:465-487`（header 兜底）
- **问题**：`trust proxy` 设为 `true` 表示"信任任意跳数的 `X-Forwarded-Request`"，Express 直接用 `X-Forwarded-For` 首值作为 `req.ip`。于是：
  1. 受信网段判定（`PMS_TRUSTED_CIDRS` 默认 `127.0.0.1/32,::1/128`）可被外部用 `X-Forwarded-For: 127.0.0.1` 命中，`dual` + `PMS_ALLOW_HEADER_AUTH=1` 的过渡窗口里 `x-pms-user` 可冒充任意用户；
  2. `PMS_AUTH_MODE=header` 下该冒充变为永久；
  3. IP 频控可无限绕过，`loginAttempts.ip` 落的是伪造值，审计失真。
- **影响**：过渡模式（契约 §8 明确会启用一个迭代）等于"无鉴权"；即使不开过渡，单 IP 频控也形同虚设。契约 §3「同时校验 Origin」只能挡住浏览器，挡不住脚本。
- **实测**：同一来源连续 22 次失败登录，逐次更换 `X-Forwarded-For` → **全部 401，无 429**；不带该头时第 21 次即 **429**。说明 `req.ip` 确实取自请求头。
- **修复**：
  1. `app.set('trust proxy', <具体跳数或代理网段>)`，不要用 `true`；
  2. 受信来源判定改用 `req.socket.remoteAddress`（不可伪造），`req.ip` 只用于展示/审计；
  3. `dual` 兜底再叠加"仅本机 + 显式开关 + 每次启动告警"，并设自动过期；
  4. `PMS_TRUSTED_CIDRS` 为空串应表示"禁用"（当前 `auth.js:124` 在 req.ip 存在时仍回落到默认网段）。

### B5 `department` 档位被 `daily:viewAll` 绕过，跨部门日报/预警仍可见

- **位置**：`server/index.js:4804-4808`（`canReadReportContent`）、`server/index.js:7404`（`GET /api/daily-reports` 的 `canViewAll`）、`server/index.js:7452`（项目单日日报 `canReadAll`）、`server/index.js:7549`（`GET /api/daily-reports/:id`）、`server/index.js:5116`（`canReadAlert`）；对照 `server/data-scope.js:23-25`（`canViewAllDaily` 定义了但**全仓无人调用**）
- **问题**：P0b 把 `teamManager` 的 `dataScope` 收紧为 `department`，但角色仍保留 `daily:viewAll`（`rbac.js:175`），上述 5 处仍用 `can(actor,'daily:viewAll')` 当全局开关。契约 §6.3 原文：「旧代码中直接 `can(actor,'daily:viewAll')` 的判断必须替换为 `canViewAllDaily(actor)`」。
- **影响**：P0b 的验收红线（R4「部门负责人按部门范围查看」）被绕过。团队管理角色在日报列表/详情/项目日报/预警里可读**其他两个部门**全部人的日报正文与证据，`canViewAll` 也返回 `true`，前端据此还会显示"全部"语义。这是实际的跨部门数据泄露，不是理论风险。
- **实测**：`罗川`（teamManager，department）`GET /api/daily-reports` → `canViewAll: true`；同账号 `GET /api/projects` → `dataScope:'department'`、`canViewAll:false`，两处口径自相矛盾。
- **修复**：5 处统一改为 `canViewAllDaily(req)`；同时评估是否在 `convergeVisibilityGrants` 里对非 `all` 档位回收 `daily:viewAll`，从权限位层面消除歧义。

### B6 MCP 审计可被跳过：不带头就不落库，写操作审计失败也不阻断

- **位置**：`server/mcp-auth.js:246-248`（无 `x-pms-mcp-tool` 直接 `next()`）、`server/mcp-auth.js:262`（`status` 只有 `ok/error`）、`server/mcp-auth.js:289-291`（`catch` 只 `console.error`，请求已成功）
- **问题**：
  1. 只有带 `x-pms-mcp-tool` 的请求才写 `mcpToolCalls`；契约 §5.7.4 要求"缺失时 `toolName` 记为 `http:<method> <path>` 并告警"；
  2. 缺列：`actorType`、`actorUserId`、`client`、`ip`、`result`、`errorCode`；`status` 用 `ok/error` 而非契约的 `success/failed/denied`，越权被拒与业务失败无法区分；
  3. 审计写失败不 fail-closed（契约 §6.2.1：写操作必须失败关闭）。
- **影响**：审计完整性是 Agent MCP 的验收前提（"权限校验与操作审计必须覆盖"）。任何持有令牌的客户端（改过的 MCP 客户端、`curl`、脚本）只要不带这个头，就能完成写操作且零审计；`denied` 与 `failed` 混为一谈也让越权排查失效。
- **实测**：同一令牌连续两次 `POST /api/issues`，第一次带 `x-pms-mcp-tool`、第二次不带 → `mcpToolCalls` 只有 1 条（`c=2` 含 1 条 `get_project` 404）；不带头的 201 创建完全没有记录。
- **修复**：
  1. 改为"所有 Bearer 请求都审计"，缺失工具名时写 `http:<method> <path>` 并 `console.warn`；
  2. 补 `actorType/actorUserId/client/ip/result/errorCode`，`status` 收敛为 `success/failed/denied`（403 记 `denied`）；
  3. 写方法（POST/PATCH/PUT/DELETE）审计落库失败时返回 500 并回滚业务写入；只读可 fail-open。

---

## 3. 重要（建议本迭代内修复）

### I1 CSRF Cookie 不续期，登录 8 小时后所有写操作 403 且无法自愈

- **位置**：`server/auth.js:86-95`（`setCsrfCookie` 仅在登录/改密调用）、`server/auth.js:233-255`（只续 `pms_session`）、`server/index.js:315-331`（`/api/auth/me` 只回读 Cookie，不 `Set-Cookie`）、`src/lib/api.ts:135-150`（CSRF 失败时 `fetch('/api/auth/me')` 后重试一次）
- **问题**：`pms_session` 每 5 分钟滑动续期（`Max-Age` 重置），`pms_csrf` 只在登录时下发一次、`Max-Age` 固定 8h，且 `touchSession` 从不重发。前端"刷新会话后重试"依赖 `/api/auth/me` 重设 Cookie，而该接口不设任何 Cookie。
- **影响**：连续使用满 8 小时后，会话仍有效（可读），但所有写操作 `403 CSRF_FAILED`，重试一次仍失败，只能重新登录。对"一天到晚开着页面"的内网用户是必现故障，且会被误判为权限问题。
- **实测**：`GET /api/auth/me` 响应 `Set-Cookie` 数量为 **0**；登录时两者 `Max-Age=28799`。`remember=true` 时两者均为 604799（7 天），问题被推迟而非消失。
- **修复**：`touchSession` 续期 Cookie 时同步重发 `pms_csrf`（同 `Max-Age`，令牌值不变即可），或让 `/api/auth/me` 在 CSRF Cookie 缺失时补发。

### I2 账号锁定可被用于定向 DoS，且成功登录不清零计数窗口

- **位置**：`server/auth.js:301-309`（先判 `lockedUntil` 再验密码）、`server/auth.js:277-287`（`recentFailures` 按 username 全局统计，不分 IP）、`server/auth.js:311-331`（失败后 `COALESCE` 续锁）
- **问题**：账号维度失败计数跨 IP 累计，任意人 5 次错误即可把**任意已知账号**锁 15 分钟，反复请求即持续锁定；`recentFailures` 只统计 `success=0`，"4 次失败 + 1 次成功 + 1 次失败"仍会立即触发锁定，成功登录没有起到清零作用（`failedLoginCount` 清了，窗口没清）。
- **影响**：可以把唯一管理员锁死，造成全系统无人可登录；也会误伤正常用户。
- **实测**：对 `tanjing` 连发 5 次错误密码（每次换 `X-Forwarded-For`）→ 第 5 次即 `423`；紧接着用**正确密码**登录 → 仍 `423 ACCOUNT_LOCKED`。
- **修复**：改滑动窗口（只统计"最近一次成功登录之后"的失败）、失败计数按 `username+ip` 组合、锁定采用指数退避而非固定 15 分钟、并对 `/api/auth/login` 增加账号维度的低阈值告警。

### I3 登录存在账号枚举面（423/403 与 401 可区分）

- **位置**：`server/auth.js:301-309`、`server/auth.js:311-331`、`server/auth.js:333-336`
- **问题**：不存在的账号只会得到 `401 INVALID_CREDENTIALS`，已存在账号在锁定后得到 `423`、停用且密码正确时得到 `403 ACCOUNT_DISABLED`；同时不存在的账号跳过 `scryptSync`，响应时间明显更短。
- **影响**：契约 §4「失败响应统一"用户名或密码错误"，不区分账号是否存在」未达成，枚举后可精准撞库/锁定。
- **修复**：对不存在账号也执行一次等价 scrypt（固定 dummy hash）；锁定态对未知账号同样返回 423 或统一 401。

### I4 缺少"管理员重置密码"；改密/停用不撤销 apiTokens

- **位置**：`server/index.js:8719-8782`（用户 PATCH 只改 employeeId/email/roleId/extraPermissions/status）、`server/auth.js:378-413`（改密只撤销会话）
- **问题**：契约 §4「管理员重置：生成 16 字符临时密码、`mustChangePassword=1`、撤销该用户全部会话；只显示一次」与 §5.7.4「改密、管理员重置密码、停用用户 → 撤销该用户全部 apiTokens」都没有落地。目前"忘记密码"只能靠改库或删号重建。
- **影响**：R2 的账号生命周期不闭环；令牌在改密/停用后仍然有效（除 B1 的会话问题外，写路径无审计），凭证轮换失去意义。
- **修复**：新增 `POST /api/system/users/:id/reset-password`（返回一次性密码、置 `mustChangePassword=1`、撤销会话与令牌）；改密与停用路径补 `revokeUserTokens`。

### I5 令牌永不过期（`expiresAt` 可为 NULL）

- **位置**：`server/mcp-auth.js:31-41`（`expiresAt` 默认 `null`，无上限校验）、`server/mcp-auth.js:175-191`（`if (row.expiresAt && ...)`，NULL 即永久）、`server/token-cli.js:82-105`（不传 `--expires` 就是 NULL）、`server/mcp-auth.js:111-129`（服务令牌同样不设期）
- **问题**：契约 §2.1 规定 `expiresAt` 必填、默认 90 天、最长 365 天，实现允许永久令牌。
- **影响**：服务令牌落在磁盘 `data/mcp-service-token`，一旦泄露即长期有效；契约里"可吊销"退化为"必须人工发现并吊销"。
- **实测**：`SELECT id,kind,name,expiresAt FROM apiTokens` → 两条均 `expiresAt=null`。
- **修复**：`issueToken` 加 90/365 天校验；服务令牌给固定 TTL（如 90 天）并在临近过期时告警；CLI 默认 90 天。

### I6 契约 §5.7.1–5.7.3 的令牌 API 未实现，只有本地 CLI

- **位置**：`server/index.js`（无 `/api/auth/tokens*` 路由）、`server/token-cli.js`（唯一入口，需要服务器本地 DB 权限）
- **问题**：契约要求"本人登录后签发/查看/吊销令牌，管理员可代发"，当前只能由能登上服务器的人执行 CLI，且 CLI 直接 `import db.js` 会顺带触发迁移（见 M8）。
- **影响**：P0a 交付物缺一块；`workspace:*`、scope 子集校验等约束没有落点（也是 B2 无法闭环的原因之一）。
- **修复**：补 `POST/GET/DELETE /api/auth/tokens`，会话 + CSRF 鉴权，`system:user` 可代管他人令牌。

### I7 审计与令牌的写放大：每请求 UPDATE + 无清理 + 无索引 + wasm 分支无 WAL

- **位置**：`server/mcp-auth.js:189`（`resolveBearerToken` 每次请求都 `UPDATE apiTokens SET lastUsedAt`，契约要求 60s 节流）、`server/db.js:85-86`（仅 `node:sqlite` 分支开 WAL，wasm 分支没有）、`server/db.js:2873-2891`（`mcpToolCalls` 只有 `tokenId/createdAt` 两个索引，缺 `actor/entity/status`；无 `actorType/actorUserId/client/ip/result/errorCode` 列）、`server/auth.js:583-597`（清理只覆盖 `authSessions`/`loginAttempts`）
- **问题**：Agent 批量调用时每个请求至少两次写（`lastUsedAt` + 审计行），且 `mcpToolCalls` 无 TTL、无归档；代码注释说明生产运行时为 Node 20（走 wasm 驱动，无 WAL），写锁争用会直接阻塞同步驱动。
- **影响**：100+ 用户、MCP 高频调用的场景下会放大尾延迟；审计表无限增长，最终拖慢整库（同步驱动会阻塞事件循环）。
- **修复**：`lastUsedAt` 加 60s 节流（同 `touchSession` 的写法）；补契约要求的 4 个索引与列；给 `mcpToolCalls` 加保留期（如 180 天）与归档；生产驱动统一到 `node:sqlite` 或显式开 WAL。

### I8 列表与批量接口的 O(行数 × 全表扫描)

- **位置**：`server/data-scope.js:72-130`（`relatedProjectMap` 每次调用都 `SELECT * FROM tasks` 全表 + 逐行 `assigneesOf` JSON 解析，另扫 `projectChanges`/`projectChangeNodes`/`issues`/`requirements`/`requirementReviewNodes`/`requirementChanges`）、`server/index.js:4646`（`/api/acceptances` 在 `filter` 里逐行 `assertProjectVisible`）、`server/index.js:3420`（`bulk` 逐项 `isProjectVisibleTo`）、`server/index.js:4999/5042/5109`（临时任务/基线变更/预警同样逐行）、`server/projects-query.js:287/298/317`（一次列表构建调用 `relatedProjectMap` 两次 + 全量 tasks + 全量 changes + 全量 departments）
- **问题**：可见性解析没有缓存，也没有下推到 SQL；列表类接口把"逐行判定"与"全表扫描"乘在一起：批量 100 项 = 100 次全表扫描，验收列表 N 行 = N 次全表扫描，项目详情页的 22 个子路由各算一次。
- **影响**：契约 §13.6 要求"1,000 项目/10,000 任务下列表 P95 不超过基线 1.2 倍"，当前实现很难达标；批量与验收页在数据量上来后会出现秒级卡顿（同步驱动 = 全站卡顿）。
- **修复**：① 请求级缓存（`req._visibleProjects`），批量/列表只算一次；② 把"我参与"关系改为 SQL `EXISTS`（tasks.assignees 已冗余 `assignee` 列可用），或在 `projectMembers` 落地后走索引；③ `relatedProjectMap` 接收可选 `projectIds` 只解析相关行。

### I9 迁移无事务、无备份、失败不原子

- **位置**：`server/db.js:2694`（`migrateAuthFoundation`）、`server/db.js:2857`（`migrateMcpAuth`）、`server/db.js:2909`（`migrateDepartmentsAndScope`）；对照既有约定 `server/db.js:2316-2340`（`migrateWorkProgress` 先备份 + marker）
- **问题**：三个新迁移都在模块加载期顺序执行，每条都是裸 DDL/DML，没有 `BEGIN/COMMIT`，也没有先备份；`ux_systemUsers_username` 在回填后立即创建（`db.js:2769`），一旦历史数据有异常值就抛错，此时密码哈希已写入、`schemaMeta p0a` 未写。
- **影响**：契约 §2.3 要求"任一步失败：整体回滚事务，服务拒绝启动并打印失败步骤"。现状是半成品状态 + 崩溃退出；下次启动因 `passwordHash` 已存在而**不再重新生成初始密码**，可能造成全员拿不到密码且无凭据文件。
- **修复**：把三段迁移放进单个事务；首启前按既有约定复制 `data/backups/pms-*.db`；`schemaMeta` 与数据变更同事务；失败时打印明确步骤并退出。

### I10 会话/错误码细节与契约不一致

- **位置**：`server/auth.js:523-535`（`/api/auth/logout` 未进白名单 → 未登录 401）、`server/index.js:315-331`（`/api/auth/me` 不返回 `auth.mode/tokenId/scopes`）、`server/index.js:8706-8714`（建号响应 `user` 来自 `SELECT *`）、`server/index.js:8547` 的 `rbacPayload`（用户列表不含 `username`）
- **问题**：
  1. 契约 §5.2「无有效会话时也清 Cookie 并返回 200（幂等）」，实际 401；
  2. 契约 §5.3「Bearer 调用时返回 `auth.mode='token'`、`tokenId`、`scopes`」，实际没有 `auth` 字段；
  3. `POST /api/system/users` 响应回显 `passwordHash`（`SELECT *`）；
  4. 用户管理列表不返回 `username`，管理员无法把登录名告知成员（初始凭据只写 CSV）。
- **影响**：①会导致前端登出偶发 401 噪音；②MCP 客户端无法自证身份/scope；③密码哈希外泄给任何 `system:user` 持有者（虽为 scrypt，但不应暴露）；④落地首日运维成本。
- **实测**：建号响应体含 `"passwordHash":"scrypt$16384$8$1$..."`；`/api/system/rbac` 的 user 键集合无 `username`。
- **修复**：logout 路由改为在 `authContext` 后可访问但不受 `requireSession` 限制；`/api/auth/me` 补 `auth` 对象；建号响应改用白名单字段 + `initialPassword`；rbac 列表补 `username`。

### I11 密码模块：同步 scrypt + 校验使用库内参数

- **位置**：`server/password.js:10-18`（`crypto.scryptSync`）、`server/password.js:20-36`（`N/r/p` 从存储串解析后直接使用，无 `maxmem`/上界校验）
- **问题**：①登录/改密/迁移都在事件循环里做 ~16MB 内存、约几十毫秒的同步计算，批量建号（11 人）与并发登录会阻塞全站；②参数来自数据库，若 `passwordHash` 被写入恶意值（如 `N=2^20`）会拖垮进程；③没有参数升级/重哈希机制（契约要求"后续调参不影响存量校验"，当前只能兼容旧值、无法平滑升级）。
- **影响**：登录高峰卡顿；DB 写权限 = DoS 能力；未来调参无路径。
- **修复**：改 `crypto.scrypt` 异步版；对 `N/r/p` 加白名单与 `maxmem`；`verifyPassword` 成功后比较参数与当前默认值，不一致则重哈希。

### I12 缺测试：P0a/P0b 全部靠手工验收

- **位置**：仓库无 `test/`、无 CI、无 lint（既有现状）；本次补丁也未新增任何测试
- **问题**：本轮 6 个阻塞项里有 4 个（B1、B2、B3、B6）都能被 3 行断言覆盖——`停用后用旧 Cookie 请求应 401`、`scopes=[] 的令牌请求应 403`、`SERVICE_ACTOR=真人名应拒绝启动`、`不带 tool 头的写请求也应落审计`。
- **影响**：这类"权限矩阵"回归靠人眼，几乎必然在下一次改动中复发；契约 §13 的验收清单目前只能手工逐条点。
- **修复**：先用 `node:test` + 临时 `PMS_DATA_DIR` 建最小冒烟（登录→改密→CSRF→令牌→停用→部门可见性），再补 CI。

---

## 4. 次要

| # | 位置 | 问题 | 建议 |
| --- | --- | --- | --- |
| M1 | `server/data-scope.js:53-59` | 先查部门是否存在（404）再判越权（403），department 档位可枚举部门 id | 先判 scope，未知部门对非 `all` 一律 403；或统一 404 |
| M2 | `server/password.js:39-50`、`69-82` | 弱口令表 61 条（契约"内置 100 条"）；`randomPassword` 用 `byte>=248` 截断，248 不是 56 的倍数，存在取模偏差 | 补表；改用拒绝采样（`256 - 256 % 56`） |
| M3 | `server/auth.js:239-254` | `touchSession` 用更新前的 `lastSeen` 判断是否重发 Cookie，实际每次滑动都会重发一次；且续期只续会话不续 CSRF | 统一"5 分钟一次"的节流变量；与 I1 一并处理 |
| M4 | `server/auth.js:583-597` | 清理只删绝对过期/撤销 7 天的会话与 30 天前的登录尝试；过期 `apiTokens`、`mcpToolCalls` 无清理 | 补令牌过期清理与审计保留策略 |
| M5 | `server/db.js:3000-3035` + `server/index.js:8924-8926` | P0b 报告在 `ensureServiceToken()` 之前生成，`mcp-service` 等服务账号不在"无部门用户"统计里（实测报告 0、实际 2） | 服务账号建号后再出报告，或报告注明排除规则 |
| M6 | `server/menus.js:87-101` | `seedMenus` 每次启动按角色权限 `INSERT OR IGNORE` 重发 `roleMenus`，P1 菜单 CRUD 上线后人工调整会被回滚 | 加 `schemaMeta` 一次性门闩，或改为"只补不撤"的显式迁移 |
| M7 | `server/data-scope.js:182-186` | `isProjectOwner` 对 `dataScope=all` 恒真（既有语义），文档写权限因此等于"全局可写"；该函数首行挤在一起，可读性差 | 拆分 `isProjectOwner` 与 `canManageProject`，避免语义复用 |
| M8 | `server/token-cli.js:16-24` | CLI `import db.js` 会执行全部迁移并可能生成初始密码/凭据文件，纯运维命令带副作用 | db.js 拆出 `runMigrations()`，CLI 只读连接 |
| M9 | `server/index.js:2992-3001` | `GET /api/uploads/:filename` 仅要求登录，无归属/可见性校验（既有问题，但旧身份模型下同样存在） | 反查引用表后按资源可见性校验（参考 `projects/attachments` 的写法） |
| M10 | `server/index.js:8857-8878` | `/api` 兜底 404 无 `code`；JSON 解析失败返回 Express 默认文案 | 统一 `{message, code:'NOT_FOUND'}`，并接住 `entity.parse.failed` |
| M11 | `server/auth.js:271-275`、`333-336` | 登录失败只写 `loginAttempts`（不含 UA），`activityEvents` 只有成功登录；锁定/停用事件无告警 | 失败写审计并带上 UA；锁定触发告警 |
| M12 | `server/auth.js:124`、`289-299` | `PMS_TRUSTED_CIDRS=''` 无法显式禁用兜底；`assertIpNotThrottled` 在查库之后才执行（每次登录多一次查询） | 空串即禁用；限流前置 |
| M13 | `server/projects-query.js:148-154` + `server/data-scope.js:47-60` | `departmentId` 被解析两次（1..1000000 与 404/403 判定分离），`queryEcho` 里又转成字符串，与响应 `item.departmentId:number` 类型不一致 | 合并为一次解析，统一 number |
| M14 | `server/db.js:2814-2839` | CSV 合并用正则逐列解析（姓名含逗号/换行会错行）；临时密码长期明文留存，无过期提示 | 用成熟 CSV 库或固定转义；凭据文件加"首登后删除"提示与到期提醒 |
| M15 | `server/auth.js:35`、`575-580` | `PASSWORD_PATHS` 不含 `/api/session`，首登状态下任何直连 `/api/session` 的脚本都拿到 403（契约 §5.6 写的是"仍返回，前端跳改密页"） | 把 `/api/session` 加入白名单，或在契约里把该行为写实 |

---

## 5. 契约符合性对照

### 5.1 P0a 认证

| 契约条款 | 状态 | 备注 |
| --- | --- | --- |
| 会话令牌 32B base64url、库存 SHA-256 | ✅ | `auth.js:181-211` |
| 空闲 8h / 绝对 7d；remember 7d/30d | ✅ | 实测 `Max-Age=28799` / `604799` |
| Cookie `HttpOnly; Path=/; SameSite=Lax; Secure(https)` | ✅ | HTTP 下不加 `Secure` 符合契约 |
| 续期：`lastSeenAt` 节流 + Cookie ≤5 分钟一次 | ⚠️ | 会话有，CSRF 无（I1） |
| 撤销：登出/改密/停用/重置 → 撤销全部会话 | ❌ | 停用/重置缺失（B1/I4） |
| 每小时清理过期会话 | ✅ | `auth.js:583-597` |
| CSRF 双提交 + `timingSafeEqual` | ✅ | `auth.js:561-571` |
| Origin 同源 + `Sec-Fetch-Site` 拒绝 | ✅ | 但依赖 `trust proxy` 正确定义（B4） |
| 登录错误码 400/401/403/423/429 | ✅ | 实测齐全，含 `Retry-After` |
| 不区分账号是否存在 | ⚠️ | 423/403 与 401 可区分（I3） |
| 单账号 5 次锁 15 分钟、单 IP 20 次 429 | ⚠️ | 逻辑在，但计数窗口与 IP 伪造有缺陷（I2/B4） |
| 首登只放行 me/change-password/logout | ✅ | `auth.js:575-580`，`/api/session` 例外见 M15 |
| 管理员重置密码 | ❌ | 未实现（I4） |
| `x-pms-user` 双轨 + 受信网段 | ⚠️ | 逻辑在，来源判定可伪造（B4） |
| 种子管理员 + 凭据文件 0600 + 幂等 | ✅ | 实测二次启动不重发、CSV 未变（md5 一致） |

### 5.2 MCP 令牌与审计

| 契约条款 | 状态 | 备注 |
| --- | --- | --- |
| 令牌只存 SHA-256、明文仅一次 | ✅ | `mcp-auth.js:31-41` |
| `apiTokens` 列（`tokenPrefix/revokedBy/revokeReason`） | ❌ | 缺 3 列（`db.js:2859-2870`） |
| `expiresAt` 必填、90/365 天 | ❌ | 可 NULL 永久（I5，实测） |
| 吊销/过期/停用 → 401 | ✅ | `resolveBearerToken`（但无 `TOKEN_EXPIRED/REVOKED` 细分码） |
| Bearer 优先于 Cookie | ✅ | `auth.js:436-451`，实测 |
| 令牌不校验 CSRF | ✅ | 合理 |
| `change-password/tokens/logout` 拒绝令牌（`TOKEN_NOT_ALLOWED`） | ❌ | 未拦，且能换出会话（B2） |
| token scope 与 RBAC 取交集 | ❌ | 完全未实现（B2） |
| 每用户签发/查看/吊销 API（5.7.1-5.7.3） | ❌ | 只有 CLI（I6） |
| `lastUsedAt` 60s 节流 | ❌ | 每请求写（I7） |
| 改密/停用撤销令牌 | ❌ | 未实现（I4） |
| 按令牌/工具限流（`TOKEN_RATE_LIMITED`） | ❌ | 契约已注明"留 P1"，可接受 |
| `mcpToolCalls` 全字段 + `success/failed/denied` | ⚠️ | 缺 6 列、状态值不符（B6） |
| 每个 MCP 调用必落审计 | ❌ | 不带头即不落（B6） |
| 写操作审计 fail-closed | ❌ | 当前 fail-open（B6） |
| 服务令牌审计为 `service:<name>` | ❌ | 落的是用户名（B3） |

### 5.3 P0b 部门数据范围

| 契约条款 | 状态 | 备注 |
| --- | --- | --- |
| `systemUsers/projects.departmentId` + 索引 | ✅ | `db.js:2911-2925` |
| 部门回填（activeTeam → 最早团队）、项目按负责人 | ✅ | 实测报告：无部门用户 0、冲突 0 |
| `dataScope=department`（本部门 ∪ 负责 ∪ 参与） | ✅ | 列表实测 `total=3`、`canViewAll=false` |
| `canViewAll` 仅 `all` 为 true（项目域） | ✅ | `projects-query.js:604-606` |
| department 档位不得因权限位绕过（项目） | ✅ | `canViewAllProjects` 只看 dataScope |
| department 档位不得因权限位绕过（日报） | ❌ | 5 处仍是 `daily:viewAll`（B5） |
| `departmentId` 筛选：all 任意、其他仅本部门 403 | ✅ | 实测 403 `DEPARTMENT_FORBIDDEN` |
| 部门不存在 → 404 | ✅ | 实测 404，但顺序可探测（M1） |
| 列表/看板 item 携带部门字段 | ✅ | `departmentId/departmentName` |
| `counts/totals` 先按部门统计 | ✅ | `countsOf` 在部门过滤之后 |
| 项目详情与子路由统一 404 | ✅ | `index.js:264-275` 覆盖 22 个 `/api/projects/:id/**` 路由；`/api/projects/changes/:changeId/**` 走 `assertChangeVisible` |
| 快速创建默认负责人部门、跨部门 403 | ✅ | 实测 403 |
| 批量 `set_owner` 同部门校验 | ✅ | `index.js:3435-3443`（`departmentId` 为 NULL 的历史项目跳过，M-级） |
| 移除"缺失身份回落默认用户" | ✅ | `auth.js:428-491`，仅 `CURRENT_USER` 用于通知落款（`index.js:618/6746`，建议后续清理） |

---

## 6. 专项评估

### 6.1 迁移

- **幂等**：✅ 实测重启后不再打印初始凭据、`initial-credentials.csv` md5 不变、`roleId` 不被改写、`teamManager.dataScope=department` 保持。
- **回填**：✅ 部门回填逻辑与契约 §12.1 一致；冲突候选有报告。
- **schemaMeta**：✅ `p0a`、`p0a.mcp`、`p0b` 三键齐全（多出一个 `p0a.mcp` 键，契约未定义，可接受但应写进契约）。
- **失败处理**：❌ 无事务、无备份（I9）。
- **对已有数据的破坏风险**：`ensureServiceUser` 覆盖 `roleId/passwordHash`（B3）；`migrateRoleDataScopes` 在"dataScope 列首次创建"时按 `project:viewAll` 推 `all`，随后 P0b 只收紧 `teamManager`——**自定义角色只要历史上有 `project:viewAll` 就会保持 `all`**，建议在报告中列出这类角色供人工确认。
- **索引**：`apiTokens.expiresAt`、`mcpToolCalls.actor/entity/status` 未建（I7）。

### 6.2 数据范围

- 可见性并集语义正确（`department` = 本部门 ∪ 负责 ∪ 任务 ∪ 需求/变更/Issue 参与），`self` 不因参与扩展，符合契约 §6.3。
- 统一 404 不泄露项目存在性 ✅；但"部门 404 vs 403"泄露部门存在性（M1）。
- 写权限与可见性分离基本到位：`assertProjectOwned`/`canManageProject` 仍要求负责人或 `all` ✅。
- 残留：`PATCH /api/tasks/:id`（`index.js:5630`）、`DELETE /api/tasks/:id`（`index.js:5712`）未显式 `assertProjectVisible`，目前靠"负责人/责任人"兜底，建议补一行防御（不构成越权）。

### 6.3 工程

- **SQL 注入**：未发现。所有用户输入走 `?` 占位；`IN (${placeholders})` 只拼占位符数量；排序字段有白名单（`SORT_KEYS`）；`ensureColumn` 插值的表/列名全部来自内部常量。
- **同步驱动阻塞**：`node:sqlite`/wasm 全程同步，叠加 `scryptSync`（I11）与逐行全表扫描（I8），高峰期是"整站卡顿"而非单请求变慢。
- **错误处理**：`route()` 包住同步 handler，异常统一进错误中间件；`error.headers` 已支持 `Retry-After` ✅。缺 fail-closed（B6）与 404 兜底的 `code`（M10）。
- **日志**：header 兜底有 `console.warn` 带来源 ✅；缺结构化字段（requestId/userId/tokenId/route），与 `mcpToolCalls` 无法串联；登录失败无日志。
- **测试**：零覆盖（I12）。

---

## 7. 已验证通过（本轮实测）

1. 登录成功下发 `pms_session(HttpOnly)` + `pms_csrf`，`Cache-Control: no-store`。
2. 缺 CSRF 的 POST → `403 CSRF_FAILED`；带正确 CSRF → 201（`/api/projects/quick`）。
3. 改密成功且**立即轮换会话**：旧 Cookie 变 `SESSION_REVOKED`，新 Cookie 可用。
4. `mustChangePassword=1` 时 `/api/session` 返回 `403 PASSWORD_CHANGE_REQUIRED`，`/api/auth/me` 可用（前端据此跳改密页，逻辑自洽）。
5. `remember=true` 时 Cookie `Max-Age=604799`。
6. Bearer 令牌鉴权、吊销后 401、审计落库（带 `x-pms-mcp-tool` 时 actor/tokenId/entity/status/durationMs 正确）。
7. 部门范围：teamManager `dataScope=department`、`total=3`；跨部门筛选 `403`；其他部门项目详情与 `/health` 均 `404 PROJECT_NOT_FOUND`；本部门 `200`。
8. 跨部门快速创建 `403 DEPARTMENT_FORBIDDEN`；部门不存在 `404 DEPARTMENT_NOT_FOUND`。
9. 迁移幂等（见 6.1）。
10. 无 SQL 注入面（静态走查）。

---

## 8. 附录：关键复现命令

```bash
# 停用后会话仍可用（B1）
curl -s -c cc.jar -X POST :3101/api/auth/login -d '{"username":"chenchen","password":"..."}'
curl -s -b admin.jar -X PATCH :3101/api/system/users/1 -H "x-pms-csrf: $ACF" -d '{"status":"disabled"}'
curl -s -b cc.jar :3101/api/auth/me -o /dev/null -w '%{http_code}\n'          # 200
curl -s -b cc.jar :3101/api/projects -o /dev/null -w '%{http_code}\n'         # 200

# 令牌 scope 未生效 + 令牌换会话（B2）
T=$(node server/token-cli.js issue --user 林一 --name scope-test | sed -n 's/^PMS_MCP_TOKEN=//p')
curl -s -H "Authorization: Bearer $T" :3101/api/system/rbac -o /dev/null -w '%{http_code}\n'   # 200
curl -s -D - -o /dev/null -H "Authorization: Bearer $T" -X POST :3101/api/auth/change-password \
     -H 'content-type: application/json' -d '{"currentPassword":"...","newPassword":"..."}'    # 200 + Set-Cookie

# 服务身份覆盖真人（B3）
PMS_DATA_DIR=/tmp/pms-hijack PMS_SERVICE_ACTOR=林一 node -e "import('./server/mcp-auth.js').then(m=>m.ensureServiceToken())"
# 结果：林一 role=mcpService, passwordHash='!'

# 代理信任伪造（B4）
for i in $(seq 1 22); do curl -o /dev/null -w '%{http_code} ' -X POST :3101/api/auth/login \
  -H "X-Forwarded-For: 10.9.9.$i" -d '{"username":"ghost","password":"x"}'; done   # 全 401，无 429

# 账号锁定 DoS（I2）
for i in 1 2 3 4 5; do curl -o /dev/null -X POST :3101/api/auth/login \
  -H "X-Forwarded-For: 172.16.0.$i" -d '{"username":"tanjing","password":"wrong123"}'; done
curl -X POST :3101/api/auth/login -H 'X-Forwarded-For: 172.16.1.9' \
  -d '{"username":"tanjing","password":"<正确密码>"}' -w ' %{http_code}\n'          # 423

# 审计可跳过（B6）
curl -H "Authorization: Bearer $T" -H 'x-pms-mcp-tool: create_issue' -X POST :3101/api/issues -d '{...}'  # 落库
curl -H "Authorization: Bearer $T" -X POST :3101/api/issues -d '{...}'                                    # 不落库
```
