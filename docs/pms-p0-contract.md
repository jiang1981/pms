# PMS P0 身份与权限底座契约（P0a + P0b）

> 本轮只出契约，不改代码。P0a 先交付登录、会话、服务端鉴权、菜单下发；P0b 再交付部门组织、项目部门归属、列表/看板部门数据范围。

---

## 0. 范围与拆分

| 切片 | 交付内容 | 不包含 |
| --- | --- | --- |
| **P0a** | 登录/登出/当前用户/改密接口、服务端会话、Cookie/CSRF、密码存储与防爆破、鉴权中间件、菜单表与下发、登录页与路由守卫、种子管理员、`x-pms-user` 双轨过渡；**MCP 每用户 `apiTokens` 与 `mcpToolCalls` 审计（P0a 补丁）** | 部门字段、项目部门归属、部门数据范围、菜单管理界面 |
| **P0b** | `systemUsers.departmentId`、`projects.departmentId`、`dataScope=department`、项目可见性解析、P1 列表/看板部门筛选增量、批量与快速创建部门规则 | 菜单管理 UI、组织架构管理 UI、项目成员表 |

P0b 依赖 P0a 的会话身份；P0a 可独立发布。

> **P0a 补丁说明**：每用户 `apiTokens` 与 `mcpToolCalls` 是 P0a 的增量补丁，不改变已完成的登录、会话、CSRF、密码与菜单逻辑；只新增表、Bearer 分支、令牌管理接口与审计。已上线的 P0a 按本节追加迁移即可，不重做登录。

---

## 1. 现状与改造边界

- 身份入口：[index.js:218-230](/workspace/pms-pohu81ja/server/index.js#L218-L230) 从 `x-pms-user` 取值，缺失时回落 `CURRENT_USER`；附件用 `?user=`（[index.js:235-243](/workspace/pms-pohu81ja/server/index.js#L235-L243)）。
- 会话响应：[index.js:7880-7917](/workspace/pms-pohu81ja/server/index.js#L7880-L7917) 返回当前 actor、工作区、权限目录与**全部账号**（供前端切换身份）。
- 前端请求：[api.ts:87-105](/workspace/pms-pohu81ja/src/lib/api.ts#L87-L105) 注入 `x-pms-user`；[identity.ts](/workspace/pms-pohu81ja/src/lib/identity.ts) 用 localStorage 保存身份；[Layout.tsx:600-640](/workspace/pms-pohu81ja/src/components/Layout.tsx#L600-L640) 提供身份切换。
- 权限：[rbac.js:386-390](/workspace/pms-pohu81ja/server/rbac.js#L386-L390) 的 `can()` 只检查权限数组；`actorView` 对无账号成员回退 developer（[rbac.js:346-384](/workspace/pms-pohu81ja/server/rbac.js#L346-L384)）。
- 菜单：导航硬编码在 [Layout.tsx:171-247](/workspace/pms-pohu81ja/src/components/Layout.tsx#L171-L247)，按 `permissions` 前端过滤；无菜单表。
- 组织：`departments`、`teams`、`teamMembers` 已存在（[db.js:482-504](/workspace/pms-pohu81ja/server/db.js#L482-L504)），但 `systemUsers` 无 `departmentId`，`projects` 无部门字段。
- 边界：P0 不改业务规则、任务状态机、日报/验收/EVM；只改变“谁在操作”和“能看到哪些数据”。

---

## 2. 数据模型与迁移

### 2.1 P0a 新增/变更

#### `systemUsers` 增列

| 列 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `username` | TEXT | NULL | 登录名；唯一索引；迁移后回填 |
| `passwordHash` | TEXT | NULL | 密码哈希；NULL 表示未初始化 |
| `passwordUpdatedAt` | TEXT | NULL | 最近改密时间 |
| `mustChangePassword` | INTEGER | 0 | 1=首次登录/重置后强制改密 |
| `failedLoginCount` | INTEGER | 0 | 连续失败次数；成功登录清零 |
| `lockedUntil` | TEXT | NULL | 锁定截止时间 |
| `lastLoginAt` | TEXT | NULL | 最近成功登录 |

索引：`ux_systemUsers_username (username)`。

#### `authSessions`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | TEXT PK | 会话 ID（随机 32 字节 base64url） |
| `tokenHash` | TEXT UNIQUE | Cookie 中令牌的 SHA-256，不存明文 |
| `userId` | INTEGER | FK `systemUsers(id)` |
| `createdAt` | TEXT | 创建时间 |
| `lastSeenAt` | TEXT | 最近活跃（节流更新） |
| `idleExpiresAt` | TEXT | 空闲过期 |
| `absoluteExpiresAt` | TEXT | 绝对过期 |
| `revokedAt` | TEXT | 撤销时间 |
| `ip` | TEXT | 登录 IP |
| `userAgent` | TEXT | 登录 UA |

索引：`idx_authSessions_user (userId, revokedAt)`、`idx_authSessions_expiry (idleExpiresAt)`。

#### `loginAttempts`

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `username` | TEXT | 尝试登录名（可空） |
| `ip` | TEXT | 来源 IP |
| `success` | INTEGER | 0/1 |
| `reason` | TEXT | `ok / bad_password / unknown_user / locked / disabled` |
| `createdAt` | TEXT | 时间 |

索引：`idx_loginAttempts_user (username, createdAt)`、`idx_loginAttempts_ip (ip, createdAt)`。

#### `apiTokens`（P0a 补丁）

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `userId` | INTEGER | FK `systemUsers(id)`；令牌绑定的真实用户 |
| `name` | TEXT | 令牌名称，1–64，便于用户识别 |
| `tokenPrefix` | TEXT | 展示用前缀（如 `pms_pat_ab12`），不用于校验 |
| `tokenHash` | TEXT UNIQUE | 明文令牌的 SHA-256；不存明文 |
| `scopes` | TEXT(JSON) | 权限域数组，见 6.2；默认最小集 |
| `expiresAt` | TEXT | 必填；默认 90 天，最长 365 天 |
| `lastUsedAt` | TEXT | 最近调用时间；节流更新 |
| `revokedAt` | TEXT | 撤销时间；NULL 表示有效 |
| `revokedBy` | TEXT | 撤销人；本人或管理员 |
| `revokeReason` | TEXT | 可选 |
| `createdAt` | TEXT | 创建时间 |

索引：`ux_apiTokens_hash (tokenHash)`、`idx_apiTokens_user (userId, revokedAt)`、`idx_apiTokens_expiry (expiresAt)`。

#### `mcpToolCalls`（P0a 补丁）

| 列 | 类型 | 说明 |
| --- | --- | --- |
| `id` | INTEGER PK | — |
| `requestId` | TEXT | 请求 ID，便于串联同一次 Agent 调用 |
| `toolName` | TEXT | MCP 工具名 |
| `actor` | TEXT | 审计身份：用户名或 `service:<name>` |
| `actorType` | TEXT | `user` / `service` |
| `actorUserId` | INTEGER | 用户令牌时必填；服务令牌为空 |
| `tokenId` | INTEGER | `apiTokens.id`；服务令牌为空 |
| `argsDigest` | TEXT | 参数摘要/脱敏后的关键字段，不存完整敏感内容 |
| `entityType` | TEXT | 目标实体类型：requirement/project/issue/version/workspace 等 |
| `entityId` | TEXT | 目标实体 ID |
| `status` | TEXT | `success / failed / denied` |
| `result` | TEXT | 结果摘要（成功返回的关键 ID/计数；失败错误信息），不存完整敏感正文 |
| `errorCode` | TEXT | 失败码；成功为空 |
| `durationMs` | INTEGER | 调用耗时 |
| `client` | TEXT | MCP 客户端标识/版本 |
| `ip` | TEXT | 来源 IP |
| `createdAt` | TEXT | 调用时间 |

索引：`idx_mcpToolCalls_actor (actorUserId, createdAt)`、`idx_mcpToolCalls_token (tokenId, createdAt)`、`idx_mcpToolCalls_entity (entityType, entityId)`、`idx_mcpToolCalls_status (status, createdAt)`。

#### `menus` / `roleMenus`

| 表 | 列 |
| --- | --- |
| `menus` | `id, key UNIQUE, parentKey, label, path, icon, groupKey, sortOrder, permissionKeys TEXT(JSON), permissionMode ('any'\|'all'), visible INTEGER, createdAt, updatedAt` |
| `roleMenus` | `roleId, menuId, PRIMARY KEY(roleId, menuId)`，FK 到 `systemRoles` / `menus` |

菜单种子（`key / path / permissionKeys`）：

- `workbench / /`、`projects / /projects`、`requirements / /requirements`、`daily / /daily-reports`、`issues / /issues`、`software / /software`、`notifications / /notifications`
- `team / 团队组`，子项：`team-cockpit /team/cockpit [team:view]`、`team-health /team/health [team:view]`、`team-members /team/members [team:members, system:team]`、`reviews /reviews [daily:viewAll, project:task]`
- `system / 系统组`，子项：`system-roles /system/roles [system:role]`、`system-users /system/users [system:user]`、`system-flows /system/flows [system:flow]`

`permissionMode` 默认 `any`；空 `permissionKeys` 表示所有登录用户可见。

#### `schemaMeta`

写入 `p0a = 2026.12.p0a`；P0b 再写 `p0b = 2026.12.p0b`。

### 2.2 P0b 新增/变更

| 变更 | 说明 |
| --- | --- |
| `systemUsers.departmentId` | 主部门；一个用户一个主部门 |
| `projects.departmentId` | 项目归属部门；可空 |
| 索引 | `idx_projects_department_status (departmentId, status)`、`idx_systemUsers_department (departmentId)`、`idx_teamMembers_user (userId)` |

暂不新增 `projectMembers`：P0b 的“项目成员可见”复用现有关系（负责人、任务责任人、需求参与人、Issue 参与人、变更参与人）。

### 2.3 迁移顺序与幂等

1. 备份数据库（沿用现有启动备份）。
2. 建 P0a 表/列/索引（含 `authSessions`、`loginAttempts`、`apiTokens`、`mcpToolCalls`）；回填 `username`。
3. 为所有 `systemUsers` 生成初始密码哈希（`passwordHash IS NULL` 时）；写凭据文件（见 11）。
4. 种子菜单 + 按角色生成 `roleMenus`。
5. 建 P0b 列/索引；回填部门；输出冲突报告。
6. 写 `schemaMeta`。
7. 任一步失败：整体回滚事务，服务拒绝启动并打印失败步骤。

`username` 回填规则：`employeeId` 非空且唯一 → 小写 `employeeId`；否则用 `name`；冲突时追加 `-<id>`。登录名大小写不敏感（ASCII 部分）。

---

## 3. 会话与 Cookie

| 项 | 约定 |
| --- | --- |
| 令牌 | 随机 32 字节 base64url；Cookie 存明文，库中只存 SHA-256 |
| Cookie 名 | `pms_session`（可用 `PMS_SESSION_COOKIE` 覆盖） |
| 属性 | `HttpOnly; Path=/; SameSite=Lax; Secure`（HTTPS 或 `PMS_COOKIE_SECURE=1` 时） |
| 空闲过期 | 默认 8 小时；`remember=true` 时 7 天 |
| 绝对过期 | 默认 7 天；`remember=true` 时 30 天 |
| 续期 | 请求命中会话时更新 `lastSeenAt`；`idleExpiresAt = min(now+idle, absolute)`；Set-Cookie 最多每 5 分钟一次 |
| 撤销 | 登出、改密、管理员停用/重置密码 → 撤销该用户全部会话 |
| 并发 | 允许多设备会话；P0 不做“退出所有设备”入口（接口预留） |
| 清理 | 每小时清理过期/撤销超过 7 天的会话 |

CSRF：

- 登录成功设置 `pms_csrf`（非 HttpOnly，`SameSite=Lax`，32 字节随机）。
- 所有 `POST/PUT/PATCH/DELETE` 必须带 `x-pms-csrf`，并与 Cookie 做 `timingSafeEqual`；`/api/auth/login`、`/api/auth/logout` 豁免。
- 同时校验 `Origin`（存在时必须与 `Host` 同源）；`Sec-Fetch-Site: cross-site` 直接拒绝。
- 失败：403 `CSRF_FAILED`，前端刷新会话后重试一次。

代理与 HTTPS：`trust proxy` 开启；`req.secure || x-forwarded-proto=https` 时加 `Secure`。本地 HTTP 开发不加。

---

## 4. 密码存储与登录防爆破

- 哈希：Node `crypto.scrypt`，`N=16384, r=8, p=1`，32 字节盐，64 字节输出；存储格式 `scrypt$16384$8$1$<saltB64>$<hashB64>`；校验用 `timingSafeEqual`。
- 策略：长度 10–72；不得等于用户名/姓名；至少包含字母与数字；拒绝常见弱口令表（内置 100 条即可）。
- 首登/重置：`mustChangePassword=1`，登录后只允许 `/api/auth/me`、`/api/auth/change-password`、`/api/auth/logout`。
- 防爆破：
  - 单账号：15 分钟内连续 5 次失败 → 锁定 15 分钟（`lockedUntil`）；成功登录清零。
  - 单 IP：15 分钟内 20 次失败 → 429，`Retry-After: 900`。
  - 失败响应统一“用户名或密码错误”，不区分账号是否存在。
  - 记录 `loginAttempts`，不记录明文密码。
- 管理员重置：生成 16 字符临时密码，`mustChangePassword=1`，撤销该用户全部会话；只显示一次。

---

## 5. 接口契约

### 5.1 `POST /api/auth/login`（公开）

请求：

```json
{ "username": "admin", "password": "********", "remember": false }
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `username` | string | 是 | 1–64，去空格 |
| `password` | string | 是 | 1–72 |
| `remember` | boolean | 否 | 默认 false |

响应 `200`（`Cache-Control: no-store`，设置 `pms_session` + `pms_csrf`）：

```json
{
  "user": {
    "id": 12, "name": "林一", "username": "admin",
    "roleKey": "admin", "roleLabel": "系统管理员",
    "dataScope": "all", "departmentId": 2, "departmentName": "综合管理室",
    "permissions": ["system:user", "system:role"],
    "mustChangePassword": false
  },
  "session": { "expiresAt": "2026-12-23T08:00:00.000Z", "idleExpiresAt": "2026-12-16T16:00:00.000Z", "csrfToken": "..." },
  "menus": [ { "key": "workbench", "label": "工作台", "path": "/", "children": [] } ],
  "workspace": { "current": null, "teams": [] }
}
```

错误：

| HTTP | code | 说明 |
| --- | --- | --- |
| 400 | `CREDENTIALS_REQUIRED` | 用户名/密码缺失 |
| 401 | `INVALID_CREDENTIALS` | 账号或密码错误 |
| 403 | `ACCOUNT_DISABLED` | 账号停用 |
| 423 | `ACCOUNT_LOCKED` | 锁定；带 `Retry-After` 与 `details.retryAfter` |
| 429 | `TOO_MANY_ATTEMPTS` | IP 频控；带 `Retry-After` |

### 5.2 `POST /api/auth/logout`

- 需要 CSRF；无有效会话时也清 Cookie 并返回 200（幂等）。
- 撤销当前会话、清 Cookie；幂等。
- 响应 `200 { "ok": true }`。

### 5.3 `GET /api/auth/me`

- 需要会话（`mustChangePassword` 时也允许）。
- 响应：

```json
{
  "user": { "id": 12, "name": "林一", "username": "admin", "roleKey": "admin", "roleLabel": "系统管理员", "dataScope": "all", "departmentId": 2, "departmentName": "综合管理室", "permissions": [], "mustChangePassword": false },
  "session": { "expiresAt": "...", "idleExpiresAt": "...", "csrfToken": "..." }
}
```

- 无会话 → 401 `UNAUTHENTICATED`；过期 → 401 `SESSION_EXPIRED`；撤销 → 401 `SESSION_REVOKED`。
- Bearer 令牌调用时返回 `auth.mode='token'`、`tokenId`、`scopes`，不返回 `csrfToken`。

### 5.4 `POST /api/auth/change-password`

请求：`{ "currentPassword": "...", "newPassword": "..." }`

- 校验当前密码、策略、不得与旧密码相同。
- 成功后：`mustChangePassword=0`、撤销其他会话、轮换当前会话、重设 Cookie。
- 响应 `200 { "ok": true, "user": {...}, "session": {...} }`。
- 错误：400 `PASSWORD_POLICY_VIOLATION`、401 `INVALID_CREDENTIALS`、403 `CSRF_FAILED`。

### 5.5 `GET /api/menus`

- 需要会话。
- 响应：

```json
{
  "menus": [
    { "key": "workbench", "parentKey": null, "label": "工作台", "path": "/", "icon": "LayoutDashboard", "groupKey": "main", "sortOrder": 10, "permissionKeys": [], "permissionMode": "any", "children": [] },
    { "key": "team", "label": "团队", "icon": "UsersRound", "children": [ { "key": "team-cockpit", "label": "驾驶舱", "path": "/team/cockpit", "permissionKeys": ["team:view"], "children": [] } ] }
  ]
}
```

- 只返回 `visible=1` 且当前角色 `roleMenus` 包含、且 `permissionKeys` 满足的节点；父节点无可见子节点时也不返回。
- 管理员（`roleKey=admin`）返回全部可见菜单，不受 `roleMenus` 限制。

### 5.6 `GET /api/session`（增量）

保留：`actor / profile / workspace / permissionGroups / permissions`。

新增：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `menus` | MenuNode[] | 同 5.5 |
| `auth` | object | `{mode:'session'\|'header', expiresAt, idleExpiresAt}` |
| `profile.departmentId` | number \| null | 主部门 |
| `profile.departmentName` | string \| null | 部门名 |

移除：`accounts`（不再向前端下发全部账号）。

无会话 → 401；`mustChangePassword=true` 时仍返回，但前端跳改密页。

### 5.7 令牌管理（P0a 补丁）

> 令牌用于 MCP/Agent，不替代浏览器会话；**必须用会话 + CSRF 签发**，不能用令牌给自己签发新令牌。服务令牌只给自动化/CI，见 8。

#### 5.7.1 `POST /api/auth/tokens`

- 认证：`pms_session` + `pms_csrf`；`mustChangePassword=1` 时拒绝。
- 请求：

```json
{ "name": "Claude 设计助手", "scopes": ["requirements:read", "workspace:create", "workspace:submit"], "expiresInDays": 90 }
```

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 是 | 1–64；同名允许，但每人最多 20 个有效令牌 |
| `scopes` | string[] | 是 | 非空；只能是 6.2 列出的 token scope，不能含 `system:*` |
| `expiresInDays` | number | 否 | 默认 90；1–365 |

- 响应 `201`（`Cache-Control: no-store`）：

```json
{
  "token": "pms_pat_...",
  "tokenInfo": {
    "id": 7, "name": "Claude 设计助手", "tokenPrefix": "pms_pat_ab12",
    "scopes": ["requirements:read", "workspace:create", "workspace:submit"],
    "expiresAt": "2027-03-16T08:00:00.000Z", "createdAt": "2026-12-16T08:00:00.000Z"
  }
}
```

- **明文 `token` 只返回这一次**；服务端只存 SHA-256。令牌格式：`pms_pat_` + 32 字节 base64url。
- `workspace:*` scope 在 P2.5 临时工作区上线前不可签发；P0 只开放需求/项目/任务/Issue/周报/升级只读等数据域 scope。
- 错误：400 `TOKEN_NAME_REQUIRED`、`INVALID_TOKEN_SCOPE`、`INVALID_TOKEN_TTL`；403 `FORBIDDEN`（scope 超出本人权限）、`CSRF_FAILED`；409 `TOKEN_LIMIT_EXCEEDED`。

#### 5.7.2 `GET /api/auth/tokens`

- 认证：会话；返回本人令牌，不含 `tokenHash` 与明文。
- 响应 `200`：

```json
{
  "tokens": [
    { "id": 7, "name": "Claude 设计助手", "tokenPrefix": "pms_pat_ab12", "scopes": ["requirements:read"], "expiresAt": "...", "revokedAt": null, "lastUsedAt": "...", "createdAt": "..." }
  ]
}
```

- 默认只返回未撤销且未过期；`includeRevoked=1` 可查历史。

#### 5.7.3 `DELETE /api/auth/tokens/:id`

- 认证：会话 + CSRF；只能撤销本人令牌；`system:user` 可撤销任意令牌。
- 行为：写 `revokedAt/revokedBy/revokeReason`，立即失效；幂等，重复撤销返回 200。
- 响应 `200 { "ok": true }`。
- 错误：404 `TOKEN_NOT_FOUND`；403 `FORBIDDEN`。

#### 5.7.4 令牌认证与过期

- 请求头：`Authorization: Bearer pms_pat_...`；不接受 `x-pms-user` 与 `?user=`。
- 服务端：SHA-256 查 `apiTokens` → 校验 `revokedAt IS NULL`、`expiresAt > now`、用户 `status=active` → 加载 `req.user/req.actor`，`req.authType='token'`、`req.tokenId`。
- 令牌请求**不校验 CSRF**（无 Cookie 语义），但只允许数据 API；`/api/auth/change-password`、`/api/auth/tokens`、`/api/auth/logout` 拒绝令牌，返回 403 `TOKEN_NOT_ALLOWED`。
- MCP 调用需带 `x-pms-mcp-tool`（工具名）、`x-request-id`、`x-pms-mcp-client`；服务端据此写 `mcpToolCalls`。缺失时 `toolName` 记为 `http:<method> <path>` 并告警。
- `lastUsedAt` 每 60 秒最多更新一次；过期/撤销令牌不刷新。
- 改密、管理员重置密码、停用用户 → 撤销该用户全部 `apiTokens`（写 `revokedAt/revokedBy`）。
- 每个令牌按工具/分钟限流；超限 429 `TOKEN_RATE_LIMITED`。
- 写操作仍走 `requirePermission`、dataScope、项目成员校验；scope 只做第一层收敛，不替代业务权限。

### 5.8 错误码汇总

| HTTP | code |
| --- | --- |
| 400 | `CREDENTIALS_REQUIRED`、`PASSWORD_POLICY_VIOLATION`、`TOKEN_NAME_REQUIRED`、`INVALID_TOKEN_SCOPE`、`INVALID_TOKEN_TTL` |
| 401 | `UNAUTHENTICATED`、`SESSION_EXPIRED`、`SESSION_REVOKED`、`INVALID_CREDENTIALS`、`TOKEN_INVALID`、`TOKEN_EXPIRED`、`TOKEN_REVOKED`、`TOKEN_USER_DISABLED` |
| 403 | `ACCOUNT_DISABLED`、`CSRF_FAILED`、`FORBIDDEN`、`DEPARTMENT_FORBIDDEN`、`TOKEN_SCOPE_FORBIDDEN`、`TOKEN_NOT_ALLOWED` |
| 404 | `PROJECT_NOT_FOUND`、`TOKEN_NOT_FOUND` 等业务码（沿用） |
| 409 | `TOKEN_LIMIT_EXCEEDED` |
| 423 | `ACCOUNT_LOCKED` |
| 429 | `TOO_MANY_ATTEMPTS`、`TOKEN_RATE_LIMITED` |
| 500 | `INTERNAL_ERROR` |

错误信封沿用 P1：`{ message, code, field?, details? }`。

---

## 6. 鉴权中间件与权限映射

### 6.1 请求链路

```
Cookie / Bearer / (dual: x-pms-user)
  → loadAuthContext：会话或 apiTokens → 用户 → 角色 → 部门 → req.user / req.actor
  → requireSession（白名单除外）
  → requireCsrf（仅 Cookie 会话的非 GET）
  → requireTokenScope（Bearer 时）
  → requirePermission / requireDataScope / requireProjectVisible
  → 业务 route
```

- `req.actorName = req.user.name`；`req.actor = actorView(db, req.user.name)`；`req.sessionId`（Cookie）或 `req.tokenId`（Bearer）。
- Bearer 不读 Cookie、不校验 CSRF；同一请求同时带 Cookie 和 Bearer 时以 Bearer 为准，`authType='token'`。
- `route()` 不再调用旧的 `actorName(req)`；[index.js:218-230](/workspace/pms-pohu81ja/server/index.js#L218-L230) 删除或改为会话读取。
- `requireSession` 白名单：`GET /api/health`、`POST /api/auth/login`、静态资源；其余 `/api/**` 全部需要会话或令牌。
- `requireCsrf` 白名单：`POST /api/auth/login`、`POST /api/auth/logout`；Bearer 请求整体跳过。
- 服务端不返回 302；401/403 由前端处理。

### 6.2 权限码

复用现有 24 个权限码（[rbac.js:3-96](/workspace/pms-pohu81ja/server/rbac.js#L3-L96)）：

| 组 | 权限码 |
| --- | --- |
| 需求 | `requirement:create`、`requirement:review` |
| 项目 | `project:create`、`project:settings`、`project:task`、`project:checkin`、`project:change`、`project:change:decide`、`project:viewAll` |
| Issue | `issue:create`、`issue:update` |
| 软件 | `software:manage`、`software:version`、`software:review`、`software:release` |
| 日报 | `daily:write`、`daily:viewAll` |
| 团队 | `team:view`、`team:members` |
| 系统 | `system:role`、`system:user`、`system:team`、`system:flow`、`system:audit` |

P1 再增加 `system:menu`。P0 不改权限码，只把判定身份换成会话。

中间件签名：

- `requirePermission(key)` → `can(req.actor, key)`，无权限 403 `FORBIDDEN`。
- `requireAnyPermission(keys)` → 任一命中。
- `requireDataScope('all'|'department'|'involved'|'owned'|'self')` → 角色档位满足。
- `requireProjectVisible(projectId)` → 按 P0b 规则；不可见返回 404 `PROJECT_NOT_FOUND`（不泄露存在性）。
- `requireRequirementVisible` / `requireIssueVisible` / `requireDailyReportVisible` → 复用同一套 dataScope + 关系人判定，避免各路由自行拼装。
- `requireProjectRole(projectId, roles)` → P0 只用于 owner/成员写操作，后续 P2 扩展。

`project:viewAll` 语义：仅对 `dataScope=all` 生效；`department` 档位不得借此跨部门。

**Token scope（P0a 补丁）**：只做 API 域收敛，不替代 RBAC/项目成员。

| scope | 允许 |
| --- | --- |
| `requirements:read` / `requirements:write` | 需求读取 / 草稿与提交 |
| `projects:read` / `projects:write` | 项目读取 / 非审批类更新 |
| `tasks:read` / `tasks:write` | 任务读取 / 更新与进度 |
| `issues:read` / `issues:write` | Issue 读取 / 创建与更新 |
| `weekly:read` / `weekly:confirm` | 周报读取 / 本人确认 |
| `upgrade:read` | 升级部署与设备状态只读 |
| `workspace:create/read/write/submit` | 临时工作区生命周期、读写、提交设计稿 |
| `repo:read` | 读取 allowlist 仓库 |

- 不允许 `system:*`、审批决策、发布/回滚、删除、批量归档进入 token scope。
- 签发时 scopes 必须是本人当前权限的子集；调用时取 scope 与 RBAC 的交集。
- 服务令牌的 scope 由环境变量固定，不能通过 API 创建。

### 6.2.1 令牌审计写入

每个 MCP 工具调用（成功、失败、越权）必须写一条 `mcpToolCalls`：

- `toolName`、`actor`、`actorType`、`actorUserId`、`tokenId`；
- `entityType/entityId`（需求/项目/Issue/版本/工作区）；
- `argsDigest`（参数名与关键值摘要，不存完整正文/密钥）；
- `status`（success/failed/denied）、`result`、`errorCode`、`durationMs`、`requestId`、`client`、`ip`；
- 写操作同时写业务审计与 `activityEvents`；审计失败不阻断只读调用，但写操作必须失败关闭（fail closed）。

### 6.3 数据范围（P0b）

| dataScope | 项目可见 |
| --- | --- |
| `all` | 全部项目 |
| `department` | 本部门项目 ∪ 我是负责人 ∪ 我是项目关系人（任务责任人/需求参与/Issue 参与/变更参与） |
| `involved` | 我是负责人 ∪ 项目关系人 |
| `owned` | 我是负责人 |
| `self` | 我是负责人（项目域与 owned 同义，保留历史值） |

写权限与可见性分离：可见不等于可改；写操作仍需权限码 + 负责人/全局判定。

> 旧值兼容：P0b 可继续返回 `involved/owned`；P1.1 起统一为 `project/self`，`involved→project`、`owned→self`。`departmentAndSub` 在 P1 启用。

旧代码中直接 `can(actor,'project:viewAll')` / `can(actor,'daily:viewAll')` 的判断必须替换为 `canViewAllProjects(actor)` / `canViewAllDaily(actor)`；后者要求 `dataScope=all`，`department` 档位不得因权限位绕过。

---

## 7. 菜单与角色

- 菜单可见 = `menus.visible=1` ∧ `roleMenus` 包含 ∧ `permissionKeys` 满足（`any/all`）。
- 管理员：全部可见菜单；其他角色按 `roleMenus`。
- 迁移时按角色现有权限生成 `roleMenus`：空权限菜单对所有角色可见；有权限菜单按 `any` 命中；`system` 组只给持有对应 `system:*` 的角色。
- 前端路由守卫仍按权限码判定；菜单隐藏只是导航收敛，不作为安全边界。
- P0 不做菜单 CRUD；`/api/menus` 只读。P1 增加 `system:menu` 与菜单管理页。

---

## 8. `x-pms-user` 兼容过渡与切换

环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PMS_AUTH_MODE` | `dual` | `dual`=会话优先、允许 header 兜底；`session`=只认会话；`header`=只认 header（仅本地） |
| `PMS_ALLOW_HEADER_AUTH` | `0` | `dual` 下是否允许 header 兜底；首日过渡窗口可临时设 `1` |
| `PMS_TRUSTED_CIDRS` | `127.0.0.1/32,::1/128` | header 兜底允许的来源网段 |
| `PMS_COOKIE_SECURE` | `auto` | `auto/1/0`；auto 按 HTTPS 判断 |
| `PMS_ALLOW_IDENTITY_SWITCH` | `0` | 是否保留前端身份切换（仅开发） |
| `PMS_SERVICE_TOKEN` | 空 | **仅自动化/CI** 的 Bearer 令牌；不代表具体用户 |
| `PMS_SERVICE_ACTOR` | `service:automation` | 服务令牌映射的审计身份；不可配置成人名 |

规则：

- `dual`：有有效会话 → 会话；无会话且 `PMS_ALLOW_HEADER_AUTH=1` 且来源为环回/受信网段 → header；否则 401。
- `session`：忽略 `x-pms-user` 与 `?user=`；无会话 401。
- `header`：仅本地开发；仍校验用户存在且 `status=active`。
- **立即移除**“缺失身份回落 `CURRENT_USER`”的行为，任何模式都不再默认成某个人。
- 附件/下载：会话模式下浏览器自动带 Cookie，`?user=` 忽略；跨域场景用短时签名 URL（P1）。
- MCP：`Authorization: Bearer <用户 apiTokens 明文>`；按令牌绑定用户，审计写 `actor/tokenId`。服务令牌只给自动化/CI，审计为 `service:<name>`，不能冒充具体用户。
- 令牌必须由本人在登录后签发（5.7）；管理员可在 P1 用户管理中代发/吊销；P0 至少支持本人签发与吊销。
- 切换节奏：P0a 部署 `dual` + 前端改用会话 → 观察 header 兜底日志一个迭代 → 切 `session` → 删除 header 代码。
- 前端 `localStorage['pms.identity']` 在登录成功后清空；身份切换 UI 默认隐藏。

---

## 9. 现有接口改造清单

**所有 `/api/**` 业务接口的 `req.actor` 必须来自会话或用户令牌**，不再从请求头解析。按模块：

| 模块 | 路由数 | 代表路径 | 权限/说明 |
| --- | --- | --- | --- |
| 健康 | 3 | `/api/health` | GET 公开；`overview/run` 需 `team:view` 或 `system:audit` |
| 元数据 | 1 | `/api/meta` | 会话即可 |
| 总览/驾驶舱 | 6 | `/api/overview`、`/api/dashboard/*`、`/api/management/*` | `team:view` / 管理员 |
| 需求 | 18 | `/api/requirements*` | `requirement:create/review`；可见性按 dataScope |
| 项目 | 29 | `/api/projects*` | `project:*`；详情及子资源需 `requireProjectVisible` |
| 任务 | 3 | `/api/tasks/*` | `project:task/checkin` + 任务所属项目可见 |
| 验收 | 2 | `/api/acceptances*` | 负责人/验收权限 + 项目可见 |
| 日报 | 8 | `/api/daily-reports*` | `daily:write/viewAll`；本人/项目/部门范围 |
| 日报审阅 | 2 | `/api/reviews*` | `daily:viewAll` 或 `project:task` |
| 临时任务/基线变更 | 5 | `/api/temp-tasks*`、`/api/baseline-changes*` | 对应项目权限 + 可见 |
| Issue | 8 | `/api/issues*` | `issue:create/update`；本人/负责人/可见 |
| 软件/版本 | 13 | `/api/software*` | `software:*` |
| 团队/部门 | 11 | `/api/team*` | `team:view/members`、`system:team` |
| 系统设置 | 10 | `/api/system/*` | `system:role/user/flow/audit` |
| 通知/预警 | 8 | `/api/notifications*`、`/api/alerts*` | 本人 / `team:view` |
| 配置/快照 | 3 | `/api/config`、`/api/snapshots/run` | `system:audit` 等 |
| 会话 | 3 | `/api/session*` | 会话；移除 `accounts` |
| 上传/附件 | 1+ | `/api/uploads/:filename`、项目文档下载 | 会话 Cookie；移除 `?user=` |

例外：

- `GET /api/health` 公开（存活探针）。
- `/api/auth/*` 公开或仅需会话。
- 未来的 `/api/upgrade/*` 用设备令牌，不用会话（P5）。
- MCP/Agent 用用户 `apiTokens`；自动化/CI 用 `PMS_SERVICE_TOKEN`。

---

## 10. 前端改造

### 10.1 登录页与路由守卫

- 新增 `/login`，放在 `Layout` 之外；新增 `/change-password`（强制改密）。
- [App.tsx:107](/workspace/pms-pohu81ja/src/App.tsx#L107) 增加 `RequireAuth` 包裹现有 `<Route element={<Layout />}>`；未登录重定向 `/login?next=<当前路径>`。
- `next` 仅接受以 `/` 开头且不以 `//` 开头的站内路径；否则回 `/`。
- 登录成功后若 `mustChangePassword` → `/change-password`，否则回 `next`。
- [main.tsx](/workspace/pms-pohu81ja/src/main.tsx) 保持 `SessionProvider` 在最外层；Provider 内区分 `loading / authenticated / anonymous`。

### 10.2 API 客户端

- [api.ts:87-105](/workspace/pms-pohu81ja/src/lib/api.ts#L87-L105)：
  - 删除 `x-pms-user` 注入，改为 `credentials: 'include'`。
  - 写方法附带 `x-pms-csrf`（从 `pms_csrf` Cookie 读取）。
  - `ApiError` 增加 `code`、`details`、`retryAfter`。
  - 401：派发 `pms:unauthorized`，由 SessionProvider 清空并跳登录；登录接口自身的 401 不跳。
  - 403 `CSRF_FAILED`：刷新 `/api/auth/me` 后重试一次；仍失败则提示。
  - 403 其他：保留当前页，展示权限空状态或 toast。
- 下载链接去掉 `?user=`（[api.ts:956](/workspace/pms-pohu81ja/src/lib/api.ts#L956)），依赖同源 Cookie。

### 10.3 Session / Layout

- [session.tsx](/workspace/pms-pohu81ja/src/lib/session.tsx)：
  - 删除 `identity / switchTo / subscribeIdentity` 依赖。
  - 暴露 `user / menus / auth / login / logout / changePassword`。
  - 登录后重新拉 `/api/session`；登出后清空并跳 `/login`。
- [Layout.tsx:171-247](/workspace/pms-pohu81ja/src/components/Layout.tsx#L171-L247)：导航改为渲染 `session.menus`；保留 `icon` 字符串到 lucide 组件的映射表。
- [Layout.tsx:600-640](/workspace/pms-pohu81ja/src/components/Layout.tsx#L600-L640)：身份切换改为用户菜单（姓名/角色/部门/改密/退出）。
- 同时移除 `accounts / setAccountRoles / accountRoles` 依赖（[constants.ts:289-300](/workspace/pms-pohu81ja/src/lib/constants.ts#L289-L300)）；`useInbox(identity)` 改为当前用户；`<Outlet key={identity}>` 改为用户 id 或移除。
- 404/403 页面保留；403 显示当前角色缺少的权限码与联系管理员提示。

### 10.4 401/403 约定

| 场景 | 前端行为 |
| --- | --- |
| 任意接口 401 `UNAUTHENTICATED/SESSION_EXPIRED/SESSION_REVOKED` | 清会话，跳 `/login?next=当前路径`；并发 401 只跳一次 |
| 登录接口 401 `INVALID_CREDENTIALS` | 留在登录页，显示“用户名或密码错误” |
| 403 `ACCOUNT_DISABLED` | 登录页提示账号停用 |
| 423 `ACCOUNT_LOCKED` | 登录页显示剩余锁定时间 |
| 429 `TOO_MANY_ATTEMPTS` | 登录页显示“尝试过多，请稍后” |
| 403 `FORBIDDEN` | 当前页权限空状态，不跳登录 |
| 403 `CSRF_FAILED` | 刷新会话后重试一次，再失败提示刷新页面 |
| 403 `DEPARTMENT_FORBIDDEN` | 提示“无权查看其他部门”，重置部门筛选 |

---

## 11. 种子管理员与初始凭据

- 环境变量：
  - `PMS_ADMIN_USERNAME` 默认 `admin`
  - `PMS_ADMIN_INITIAL_PASSWORD` 可选；未设置则生成 20 位随机密码
  - `PMS_INITIAL_PASSWORD_MODE`：`random`（默认）/`env`/`none`
- 启动迁移：
  1. 找到 `roleKey=admin` 的最低 id 用户（当前种子为林一）；没有则创建 `name='系统管理员'`。
  2. 若无 `passwordHash`：设置 `username=admin`（冲突则 `admin-<id>`）、随机密码、`mustChangePassword=1`。
  3. 控制台只打印一次：账号 + 初始密码；生产环境写入 `data/initial-credentials-admin.txt`（0600）。
- 其他现有用户：
  - `random` 模式：为每个 `status=active` 且无密码的用户生成 16 位随机密码，写入 `data/initial-credentials.csv`（0600，含 name/username/tempPassword），全部 `mustChangePassword=1`。
  - `env` 模式：统一用 `PMS_INITIAL_PASSWORD`，仍强制改密（仅建议内网首日）。
  - `none`：不生成，管理员在用户管理中重置（P1 前不推荐）。
- 凭据文件不提交仓库；首次登录后提示删除。迁移幂等：已有 `passwordHash` 不覆盖。

---

## 12. P0b 部门回填与可见性

### 12.1 回填

`systemUsers.departmentId`：

1. 优先 `activeTeamId` 对应 `teams.departmentId`；
2. 否则任取 `teamMembers` 中该用户最早团队的 `departmentId`；
3. 都没有 → NULL，写入报告。
4. 多部门冲突：保留主部门，报告 `userId/name/候选部门` 供人工确认。

`projects.departmentId`：

1. 负责人 `systemUsers.departmentId`；
2. 否则负责人所在团队的部门；
3. 否则 NULL，写入报告。

输出迁移报告：无部门用户数、无部门项目数、多部门冲突数、按部门项目数。

### 12.2 新建与变更

- 快速创建/详细创建：默认 `departmentId = 负责人.departmentId`，负责人无部门时取操作人部门；`dataScope=all` 可显式指定；其他角色指定其他部门 → 403 `DEPARTMENT_FORBIDDEN`。
- 项目负责人变更后，项目部门**不自动跟随**；需要显式“调整归属”（P1/P2），避免历史统计跳变。
- 用户调部门不回溯已建项目。

### 12.3 可见性

按 6.3 表。列表、看板、详情、子资源、导出、批量全部复用同一解析器，禁止各接口自行拼 SQL。

边界：P0b 只给**项目**加部门维度；需求、日报、Issue 的部门字段与部门可见性分别在 P2/P3 交付，P0b 不提前改它们的列表口径。

### 12.4 对 P1 列表/看板契约的增量

以 `/trae/shared/agv2_06e0c700e4376f897d9ebb1c389b6482a276a3dd/pms-p1/pms-p1-contract.md` 为基线，P0b 修改如下：

| 位置 | 增量 |
| --- | --- |
| 身份前提 | “身份取 `x-pms-user`”改为“会话身份；`dual` 模式可临时 header 兜底” |
| `GET /api/projects` 请求 | 增加 `departmentId`（number，可选）；`department` 档位只能省略或传本部门，否则 403 `DEPARTMENT_FORBIDDEN`；`all` 档位可传任意 |
| `GET /api/projects` 响应 item | 增加 `departmentId: number\|null`、`departmentName: string\|null` |
| 响应顶层 | 增加 `dataScope`；P0b 沿用旧值，P1.1 统一为 `all/departmentAndSub/department/project/self`（`involved→project`、`owned→self`）；`canViewAll` 仅在 `all` 时为 true |
| `counts`/`total` | 先应用部门范围，再统计 |
| `mine` | 不变；“我参与”跨部门项目仍可见（关系人） |
| 看板 | 同样支持 `departmentId`；`totals` 按部门范围 |
| 快速创建 | 新增 `departmentId?`；默认 actor 部门；越权 403 |
| 批量 `set_owner` | 非 `all` 档位的新负责人必须与项目同部门，否则逐项 `FORBIDDEN` |
| 批量优先级/归档 | 非 `all` 档位仅能操作本部门（或我负责/参与）项目 |
| 错误码 | 新增 `DEPARTMENT_FORBIDDEN` |

P1 其余字段、分页、排序、`attention`、`mine` 语义不变。

---

## 13. 回归验证清单

### 13.1 P0a 认证

- [ ] 正确账号密码登录成功，Cookie `HttpOnly/SameSite=Lax`，HTTPS 下 `Secure`。
- [ ] 错误密码 5 次锁定 15 分钟；IP 20 次 429；成功登录清零。
- [ ] 停用账号登录 403；锁定账号 423；不存在账号与错误密码响应一致。
- [ ] 登出后旧 Cookie 失效；改密后其他设备会话失效。
- [ ] 空闲 8 小时过期；`remember` 7 天；绝对过期生效。
- [ ] 缺少/错误 CSRF 的 POST 被 403；Origin 跨站被拒。
- [ ] 未登录访问任意 `/api/**` 返回 401（`/api/health` 与登录除外）。
- [ ] 迁移后所有用户有用户名与初始密码；凭据文件权限 0600；重复启动不覆盖密码。
- [ ] `mustChangePassword=1` 时只能访问 me/change-password/logout。

### 13.2 身份与兼容

- [ ] `dual` 模式：无 Cookie + 受信 header 可用；无 Cookie 无 header → 401（不再落到默认用户）。
- [ ] `session` 模式：header/`?user=` 完全忽略。
- [ ] 附件/文档下载带 Cookie 成功，不再依赖 `?user=`。
- [ ] 用户令牌签发后只显示一次；Bearer 调用成功，`mcpToolCalls` 记录 actor/tokenId/目标实体/结果/耗时。
- [ ] 令牌过期、撤销、用户停用、scope 不足分别返回 401/403，且审计记录失败码。
- [ ] 服务令牌仅能用于自动化，审计为 `service:<name>`，不能冒充具体用户。
- [ ] 令牌不能调用改密、签发/吊销令牌、登出接口（403 `TOKEN_NOT_ALLOWED`）。
- [ ] 旧 localStorage 身份被清空；身份切换 UI 隐藏。

### 13.3 菜单与权限

- [ ] 管理员看到全部菜单；开发/测试/游客/团队管理菜单树符合权限。
- [ ] 直接访问无权限路由显示 403 空状态；直接调用无权限 API 返回 403。
- [ ] 隐藏菜单仍无法通过 URL/API 越权。
- [ ] `/api/session` 不再返回 `accounts`；`menus` 与 `/api/menus` 一致。
- [ ] 菜单表清空/异常时前端有兜底错误页，不白屏。

### 13.4 业务接口

- [ ] 需求列表/详情/评审/转项目：按会话身份与 dataScope 可见。
- [ ] 项目列表/看板/详情/任务/验收/日报/Issue/软件/团队/系统设置逐模块冒烟。
- [ ] 项目详情所有子资源（健康、变更、文档、任务、快照）执行 `requireProjectVisible`，不可见返回 404。
- [ ] 日报/Issue/软件下载等文件类接口不再依赖查询参数身份。
- [ ] 通知、预警、驾驶舱、快照任务使用会话身份，无匿名可调用入口。

### 13.5 P0b 部门

- [ ] `systemUsers.departmentId` 回填正确；多部门/无部门报告可读。
- [ ] `projects.departmentId` 回填正确；无负责人部门的项目列入报告。
- [ ] `dataScope=department` 用户只看到本部门 + 自己负责/参与项目；详情直接 URL 也受限。
- [ ] `all` 用户可按部门筛选；`department` 用户传其他部门返回 403。
- [ ] 列表/看板 `counts/total` 与筛选一致；`canViewAll` 仅 all 为 true。
- [ ] 批量跨部门操作逐项失败并给出 `FORBIDDEN`；快速创建默认部门正确。
- [ ] P1 既有功能（分页、排序、mine、attention、批量）无回归。

### 13.6 安全与运维

- [ ] 日志无明文密码/令牌；登录审计包含 IP/UA/结果。
- [ ] 会话表定期清理；过期会话不可用。
- [ ] 备份/迁移可回滚；`schemaMeta` 版本正确。
- [ ] 1,000 项目/10,000 任务下列表 P95 不超过 P1 基线 1.2 倍。
- [ ] 服务重启后会话仍有效（SQLite 持久化）。

---

## 14. 风险与注意

1. **一次切换会锁死所有人**：必须先完成凭据生成与分发；建议先用 `dual` 模式上线，确认所有人都能登录后再关 header。
2. **`teamManager` 范围收紧**：P0b 将其 `dataScope` 从 `all` 改为 `department`，罗川/邵宁将只看到本部门项目；其负责/参与的其他部门项目仍可见。上线前用迁移报告核对，避免“项目消失”投诉。
3. **详情子资源漏加可见性**：项目、需求、日报、Issue 的详情与导出接口必须统一走 `requireProjectVisible`/资源级可见性，否则列表收敛了、详情仍可越权。
4. **附件与图片**：`<a href>`/`<img src>` 会带 Cookie，但跨域或新窗口场景需签名 URL；P0 先保证同源，P1 补签名。
5. **MCP 断裂**：必须同步改 `mcp-server/src/pmsClient.ts` 使用用户 Bearer 令牌；服务令牌只给自动化。否则会话模式切换后工具全部 401。
6. **SQLite 单进程假设**：会话存 SQLite 可支持重启；若将来多实例，需改为共享存储或粘性会话。
7. **本地开发 HTTPS/Cookie**：HTTP 下不能加 `Secure`；用环境变量区分，避免本地登录后 Cookie 不生效。
8. **无账号成员会突然无法登录**：`actorView` 对未分配账号成员的回退必须移除；迁移时把所有 `MEMBERS` 补齐为 `systemUsers`，无法补齐的列入报告并由管理员创建，不能再用默认 developer 身份。
9. **P1 契约回写**：已新写 `pms-p1.1-contract.md`（会话身份、部门字段、五档 `dataScope`、`canViewAll`、批量/快速创建规则）；P0b 落地后按 P1.1 验收，旧 P1 仅作历史基线。
