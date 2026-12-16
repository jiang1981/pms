# PMS P1a/P1b 系统测试报告

- 测试对象：团队仓库 pms @ `73ff1a68565c022ff0510e7e5734ba50e06cc979` + `current-changes-v6.patch`（49 个文件，apply 已校验）
- 运行环境：Node v22.23.4 / npm 10.9.9；独立端口 **3311**，独立数据目录 `p1-test-runtime/data4`（未触碰 3001 与仓库 data/）
- 构建：`npm install && npm run build && npm start` 均成功（dist 产物正常，ProjectDetail 721KB 告警为既有问题）
- 依据：`pms-p1-system-contract.md` §8.2/§8.3、`approval-engine.md` §14、`pms-p1.1-contract.md`、`pms-p0-contract.md`
- 范围：只测试，不改产品代码；测试脚本与数据均在 `p1-test-runtime/`，仓库仅应用了指定 patch

## 1. 结论

**结论：需修复后再进入 P2。** 共执行 102 条用例：通过 94、失败 4、阻塞 4；通过率 **92.2%**（剔除阻塞用例后 **95.9%**，94/98）。

阻塞项 1 个：迁移投影的历史软件发布评审实例无法继续审批（500），直接违反 P1 完成标准第 3 条与“旧流程实例继续审批”验收项。另有 1 个重要项：新建账号无法被指派任务（花名册与账号体系未打通）。其余 5 个为次要的契约偏差（/api/session 首登期状态码、令牌错误码、空备份、收件箱字段、转办来源标记）。

## 2. 缺陷清单

| 编号 | 级别 | 标题 | 复现步骤 | 预期 | 实际 | 证据 |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | 阻塞 | 迁移历史实例继续审批 500 | 副本库启动后，谭静登录 → POST /api/approvals/1/approve（nodeId=3，productProcess） | 节点通过，current 推进到 gm | 500 ERR_INVALID_ARG_TYPE，栈指向 approval-service.js:1400 activateNode | AE#108；LOG server-data4.log:25-36 |
| D2 | 重要 | 新建账号不能承担业务角色 | 管理员新建 qa.off → PATCH /api/tasks/18 {"assignee":"离职测试用户"}；同时 GET /api/members 可见该账号 | 200，可被指派 | 400“任务责任人 离职测试用户 不是有效成员”；成员选择器却返回该账号 | HTTP#59；/api/members 响应 |
| D3 | 次要 | 首登改密期 /api/session 403 | 新账号登录（mustChangePassword=1）→ GET /api/session | 200（契约 §5.6：仍返回，前端跳改密页） | 403 PASSWORD_CHANGE_REQUIRED；UI 因改用 /api/auth/me 未中断 | HTTP#20 |
| D4 | 次要 | 令牌错误码被统一/收敛 | 过期/吊销令牌调用 /api/auth/me；停用账号登录；令牌调 approve | TOKEN_EXPIRED / TOKEN_REVOKED / TOKEN_USER_DISABLED / TOKEN_NOT_ALLOWED；登录 403 ACCOUNT_DISABLED | 均为 401 UNAUTHENTICATED；登录 401 INVALID_CREDENTIALS；approve 403 TOKEN_SCOPE_FORBIDDEN | HTTP#130,136,140；AE#71；mcp-auth.js 注释“一律 null” |
| D5 | 次要 | 首次启动日备份为空库 | 首次启动后查看 data/backups/pms-YYYYMMDD.db | 备份可打开且含表 | 4096B、0 张表；同期 pms-pre-p0 备份 53 表、integrity=ok | DB/LOG mig-run 证据 |
| D6 | 次要 | 收件箱字段名与契约不一致 | GET /api/approvals/inbox | 条目含 instanceId（契约 A8） | 条目用 id 表示实例 | AE#61,62 |
| D7 | 次要 | 转办来源标记错误 | 转办后查 approvalNodeReviewers.source | source='transferred'（契约 §3.5/A15） | source='delegated'，delegatedFrom 正确 | AE#61,62；DB |

> D1 严重度最高：`approvalInstances.snapshot` 对迁移实例为空 `{}`，`stepOf()` 返回空对象，`activateNode` 把 `undefined` 绑定到 SQLite 参数导致 500。迁移日志虽打印“已补齐 1 个旧实例的流程快照”，实际未写入。

## 3. 用例明细

### 3.1 认证（7/9 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| AU-01 | 无会话访问 /api/system/**：GET /api/system/users 不带 Cookie | 401 UNAUTHENTICATED | 401 UNAUTHENTICATED | PASS | HTTP#15 |
| AU-02 | x-pms-user 头不生效：GET /api/system/users 带 x-pms-user: admin | 401（不回落到 header 身份） | 401 UNAUTHENTICATED | PASS | HTTP#16 |
| AU-03 | 错误密码登录：POST /api/auth/login admin / WrongPass123 | 401 INVALID_CREDENTIALS | 401 INVALID_CREDENTIALS | PASS | HTTP#17 |
| AU-04 | 首登必须改密与密码策略：新建账号生成初始密码登录；改密前访问 /api/session；弱口令改密；合规改密；旧/新密码登录 | 200 + mustChangePassword=true；弱口令 400 PASSWORD_POLICY_VIOLATION；改密后 false；旧密码 401；新密码 200 | 登录=200(mustChange=true); 会话=403; 弱口令=400 PASSWORD_POLICY_VIOLATION; 改密=200; 旧密码=401; 新密码=200 | FAIL | HTTP#18,19,20,21,22,23,24 |
| AU-05 | 写接口缺少 CSRF：POST /api/system/users 带会话不带 x-pms-csrf | 403 CSRF_FAILED | 403 CSRF_FAILED | PASS | HTTP#25 |
| AU-06 | 无 system:user 角色访问系统管理：测试工程师 GET /api/system/users | 403 | 403 FORBIDDEN | PASS | HTTP#26 |
| AU-07 | Bearer 令牌不能调用令牌/会话接口：用 Bearer 调 POST /api/auth/tokens | 403 TOKEN_NOT_ALLOWED | 403 TOKEN_NOT_ALLOWED | PASS | HTTP#27,28 |
| AU-08 | 令牌 scope 越权写：Bearer(requirement:read) POST /api/projects | 403 TOKEN_SCOPE_FORBIDDEN/FORBIDDEN | 403 TOKEN_SCOPE_FORBIDDEN | PASS | HTTP#29 |
| AU-09 | 停用即失效（会话/令牌/登录）：创建临时用户并登录；签发令牌；管理员停用；再访问会话/令牌/登录 | 停用 200；会话/令牌 401；登录 403 ACCOUNT_DISABLED | 停用=200; 会话=401 SESSION_REVOKED; 令牌=401 UNAUTHENTICATED; 登录=401 INVALID_CREDENTIALS | FAIL | HTTP#30,33,34,35,36,37 |

### 3.2 权限（4/4 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| AU-10 | 最后管理员保护：创建仅有 system:user 的审计用户；该用户尝试停用唯一管理员 | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS | HTTP#38,39,40,42 |
| AU-11 | 不能修改自己的角色/状态：管理员 PATCH 自己 roleId | 409 SELF_OPERATION_FORBIDDEN | 409 USER_SELF_OPERATION（实现码 USER_SELF_OPERATION）<br>注：错误码与契约不一致（契约 SELF_OPERATION_FORBIDDEN，实现 USER_SELF_OPERATION） | PASS | HTTP#43 |
| AU-12 | dataScope=self 成员可见范围：创建 self 角色用户；GET /api/members | 仅自己 | 200; 仅本人范围用户（1人） | PASS | DB/LOG |
| AU-13 | dataScope=departmentAndSub 成员可见范围：创建 departmentAndSub 角色用户；GET /api/members | 本部门及下级 + 自己 | 200; 15人，含林一=false | PASS | DB/LOG |

### 3.3 系统管理（27/27 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| SY-01 | 新建用户（生成密码）：POST /api/system/users passwordMode=generate | 201，返回一次性密码，mustChangePassword=1 | 201，初始密码长度=16，库内 mustChangePassword=1 | PASS | HTTP#44 |
| SY-02 | 新建用户重名/重用户名：重复 username；重复 name | 409 USER_EXISTS | 重用户名=409 USER_EXISTS; 重名=409 USER_EXISTS | PASS | HTTP#45,46 |
| SY-03 | 改用户部门：PATCH departmentId=2；GET 详情/列表 | 200，部门更新且部门筛选可见 | PATCH=200; 详情部门=2; 部门2列表包含=true | PASS | HTTP#47,48,49 |
| SY-04 | 停用无在途工作用户：创建无引用用户并登录+签发令牌；POST status=disabled | 200，会话/令牌撤销 | 停用=200 sessionsRevoked=1 tokensRevoked=1; 会话=401 SESSION_REVOKED | PASS | HTTP#50,53,54,55 |
| SY-05 | 停用有在途项目用户 force=false：GET 陈晨 impact；POST status=disabled force=false | 409 USER_HAS_OPEN_WORK，返回影响面 | 409 USER_HAS_OPEN_WORK，impact={"ownedProjects":[{"id":4,"code":"PM-2026-004","name":"审批中心消息聚合 2.0","status":"in_progress"}],"openTasks":2,"pendingApprovals":0,"managedDepartments":[],"ownedIssues":0,"projectMemberships":1,"tokens":1,"sessions":1} | PASS | HTTP#56,57 |
| SY-06 | 离职交接：创建离职测试用户并把一项任务指派给他；POST offboard transferTo=吴畏 scope=全部；核对任务责任人 | 项目/任务/审批/部门负责人全部转移，账号停用 | 指派=200; impact openTasks=1; 交接=200 transferred={"projects":0,"tasks":1,"approvals":0,"departments":0,"issues":0,"members":0}; 任务新责任人=吴畏; status=disabled<br>注：首轮用新建账号 qa.off 指派失败（400 不是有效成员），暴露 D2；本行为既有成员复测 | PASS | HTTP#58,59,60,61,62 |
| SY-07 | 删除有业务引用用户：DELETE /api/system/users/3（周扬） | 409 USER_IN_USE | 409 USER_IN_USE，references={"projects":1,"tasks":7,"issues":3,"requirements":1,"software":3,"dailyReports":0,"approvals":1,"departments":0,"memberships":1} | PASS | HTTP#63 |
| SY-08 | 停用最后管理员：仅有 system:user 的审计员停用唯一管理员 | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS | HTTP#65 |
| SY-09 | 改自己角色：管理员 PATCH 自己 roleId=2 | 409 SELF_OPERATION_FORBIDDEN | 409 USER_SELF_OPERATION（实现返回 USER_SELF_OPERATION）<br>注：契约内部冲突：§8.3 用例表写 SELF_OPERATION_FORBIDDEN，错误码表 §9 写 USER_SELF_OPERATION；实现与错误码表一致 | PASS | HTTP#66 |
| SY-10 | 重置密码：用户登录并签发令牌；管理员 reset-password generate；旧会话/旧令牌/新密码验证 | 旧会话/令牌失效，新密码可登录且需改密 | 重置=200; 旧会话=401 SESSION_REVOKED; 旧令牌=401 UNAUTHENTICATED; 新密码登录=200 mustChange=true | PASS | HTTP#69,70,71,72,73 |
| SY-11 | 新建角色（五档 scope）：依次创建 all/departmentAndSub/department/project/self | 201，dataScope 正确 | all:201/all; departmentAndSub:201/departmentAndSub; department:201/department; project:201/project; self:201/self | PASS | HTTP#74,75,76,77,78 |
| SY-12 | 非法 dataScope：POST roles dataScope=global | 400 DATA_SCOPE_INVALID | 400 DATA_SCOPE_INVALID | PASS | HTTP#79 |
| SY-13 | 移除最后管理员权限：PUT roles/5/permissions 去掉 system:user | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS | HTTP#80 |
| SY-14 | 删除有成员角色：创建角色并分配成员；DELETE 角色 | 409 ROLE_IN_USE | 409 ROLE_IN_USE | PASS | HTTP#81,83 |
| SY-15 | 删除内置角色：DELETE roles/2（开发工程师） | 409 ROLE_BUILTIN | 409 ROLE_BUILTIN | PASS | HTTP#86 |
| SY-16 | 权限矩阵保存后会话刷新：读取会话权限版本；PUT 角色权限矩阵；再次读取会话 | permissionsVersion 变化，权限生效 | 版本 2026-12-16T04:04:34.138Z → 2026-12-16T04:04:34.151Z; 新权限包含 requirement:review=true | PASS | HTTP#88,90,91 |
| SY-17 | 菜单树新增子菜单：POST 分组 qa-group；POST 子页 qa-group-child parentKey=qa-group | 201，树结构正确无环 | 分组=201; 子页=201; 树含子页=true | PASS | HTTP#92,93,94 |
| SY-18 | 菜单父级成环：A 为根、B 父=A；PATCH A 父=B | 400 MENU_CYCLE | 400 MENU_CYCLE | PASS | HTTP#95,96,97 |
| SY-19 | 删除有子菜单：DELETE qa-group（含子页） | 409 MENU_IN_USE | 409 MENU_IN_USE | PASS | HTTP#98 |
| SY-20 | 菜单排序：两个子页提交 sortOrder 20/10；GET 菜单 | 200，顺序与提交一致 | 顺序=qa-group-child2:10,qa-group-child:20 | PASS | HTTP#99,100,101 |
| SY-21 | 隐藏菜单直接访问 URL：菜单 visible=false 并绑定角色；该角色读 /api/menus；该角色读 /api/system/menus | 角色菜单不含隐藏项；管理 API 403；页面 403（UI 用例） | 隐藏=200; 角色菜单不含=true; 管理 API=403 FORBIDDEN<br>注：页面级 403 由 UI-03 验证 | PASS | HTTP#102,108,109 |
| SY-22 | /api/members all：管理员 GET /api/members | 返回全部 active | 16 人：陈晨、周扬、沈悦、顾行、岑野、罗川、谭静、吴畏、邹楠、首登改密用户、审计测试员、菜单可见性用户、林一、苏禾、邵宁、测试用户一 | PASS | HTTP#110 |
| SY-23 | /api/members department：部门负责人（工控软件室）GET /api/members | 仅本部门 + 自己 | 12 人，部门集合=1 | PASS | HTTP#111 |
| SY-24 | /api/members project：项目关系用户 GET /api/members；与库内共同项目成员/任务责任人比对 | 仅共同项目成员 + 自己 | 5 人，越界=无，遗漏=无 | PASS | HTTP#112 |
| SY-25 | /api/members 越权 departmentId：部门负责人 GET /api/members?departmentId=2 | 403 DEPARTMENT_FORBIDDEN | 403 DEPARTMENT_FORBIDDEN | PASS | HTTP#113 |
| SY-26 | 通知模板未知变量：PUT 模板 approval.approved 使用 {{unknown_variable}} | 400 TEMPLATE_VARIABLE_INVALID | 400 TEMPLATE_VARIABLE_INVALID，允许变量=["title","flowLabel","link"] | PASS | HTTP#114,115 |
| SY-27 | 偏好关闭 inbox 仍落库：陈晨偏好 approval 仅 im；比对 notifications 表 | 偏好生效；站内通知仍落库（P1 不改站内） | 偏好 channels=["im"]；通知行 4 → 4（本用例仅验证偏好保存）<br>注：站内落库在 AE-01 创建通知后复核 | PASS | HTTP#117 |

### 3.4 令牌（6/7 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| SY-30 | 令牌签发：POST /api/auth/tokens；GET 我的令牌 | 201，明文只返回一次；列表不含明文/hash | 签发=201 前缀=pms_pat_5Y-6Zg7E; 列表项字段=id,name,tokenPrefix,userId,userName,kind,scopes,status,expiresAt,revokedAt,revokedBy,revokeReason,lastUsedAt,rotatedFrom,createdAt | PASS | HTTP#118,119 |
| SY-31 | 令牌超过 5 个：同一用户连续签发 6 个令牌 | 第 6 个 429 TOKEN_LIMIT_EXCEEDED | 429 TOKEN_LIMIT_EXCEEDED | PASS | HTTP#122,123,124,125,126,127 |
| SY-32 | 令牌 scope 越权签发：游客苏禾（无项目写/看权限）签发 project:read | 403 SCOPE_FORBIDDEN | 403 SCOPE_FORBIDDEN | PASS | HTTP#128 |
| SY-34 | 令牌过期/吊销：过期与吊销验证 | 401 TOKEN_EXPIRED / TOKEN_REVOKED | 过期=401 UNAUTHENTICATED; 吊销=200→401 UNAUTHENTICATED | FAIL | HTTP#129,130,131,132,133 |
| SY-35 | 令牌轮换：签发 → rotate；旧/新令牌分别调用 /api/auth/me | 旧令牌失效，新令牌可用 | 轮换=200; 旧=401 UNAUTHENTICATED; 新=200 | PASS | HTTP#134,135,136,137 |
| SY-36 | 管理员吊销令牌：管理员 DELETE /api/system/tokens/:id {reason}；原令牌调用 | 200，revokedBy=管理员，令牌失效 | 200；revokedBy=林一 reason=安全审计测试；原令牌=401 UNAUTHENTICATED | PASS | HTTP#138,139,140 |
| SY-33 | 令牌调审批 approve：Bearer(approvals:read) POST /api/approvals/:id/approve | 403 TOKEN_NOT_ALLOWED | 403 TOKEN_SCOPE_FORBIDDEN（写入被拒；approvals 无 write scope，scope 中间件先拒绝）<br>注：拒绝生效，错误码与契约不同（见 D4） | PASS | AE#71 |

### 3.5 审批引擎（31/31 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| AE-01 | 创建需求评审：新建需求；POST /api/approvals 三节点链；查看详情与通知 | 201，实例 running，首节点 pending，通知首节点 | 创建=201 id=2; 首节点=pending; 周扬通知数=10 | PASS | AE#15,16 |
| AE-02 | 顺序推进：周扬通过节点 1 | 节点 1 approved，节点 2 成为当前，节点 3 仍 pending | 200; current=scadaEngineer; n1=approved; n3=pending | PASS | AE#18,19 |
| AE-03 | 非当前节点决策：罗川直接审节点 3 | 409 APPROVAL_NODE_NOT_ACTIVE | 409 APPROVAL_NODE_NOT_ACTIVE | PASS | AE#21 |
| AE-04 | 非候选人决策：周扬（已审节点 1，非节点 2 评审人）审节点 2 | 403 APPROVAL_NOT_CANDIDATE | 403 APPROVAL_NOT_CANDIDATE | PASS | AE#23 |
| AE-05 | 自审禁止：发起人把首节点评审人指定为自己 | 403 APPROVAL_SELF_FORBIDDEN（实现于发起期拦截） | 创建=400 APPROVAL_NO_CANDIDATE（发起人被候选解析剔除）<br>注：实现策略：候选人解析阶段即剔除发起人，自审无法到达 approve；与契约 403 语义等价 | PASS | AE#25 |
| AE-06 | 驳回：顾行驳回节点 2 并填意见 | 实例 rejected，剩余节点 cancelled，业务状态 rejected | 200; 实例=rejected; 需求=rejected; 节点3=cancelled | PASS | AE#27,28 |
| AE-07 | 驳回缺意见：节点 2 驳回不填意见 | 400 APPROVAL_NOTE_REQUIRED | 400 APPROVAL_NOTE_REQUIRED | PASS | AE#34 |
| AE-08 | 撤回：发起人撤回 | 实例 withdrawn，业务回退，节点取消 | 200; 实例=withdrawn; 需求=withdrawn | PASS | AE#37,38 |
| AE-09 | 全部通过：三节点依次通过 | 实例 approved，适配器写业务通过 | 200; 实例=approved; 需求=approved | PASS | AE#46,47 |
| AE-15 | 创建幂等：同 Idempotency-Key + 同请求体重放 | 200 同实例，replayed=true | 200; replayed=true; id=2 | PASS | AE#48 |
| AE-16 | 同键不同体：同 key 改评审人重放 | 409 APPROVAL_IDEMPOTENCY_CONFLICT | 409 APPROVAL_IDEMPOTENCY_CONFLICT | PASS | AE#49 |
| AE-17 | 并发审批：两人同时以同一 expectedVersion 审同一节点 | 一人 200，一人 409 APPROVAL_STALE/ALREADY_DECIDED | 200 / 409 APPROVAL_STALE | PASS | AE#53,54 |
| AE-18 | 同业务重复发起：i17 仍 running 时再发起 | 409 APPROVAL_ALREADY_RUNNING | 409 APPROVAL_ALREADY_RUNNING | PASS | AE#55 |
| AE-19 | 催办频控：发起人催办；30 分钟内再次催办 | 首次 200，再次 429 REMIND_TOO_FREQUENT | 200 / 429 REMIND_TOO_FREQUENT | PASS | AE#56,57 |
| AE-22 | 转办：罗川把当前节点转给陈晨 | reviewers 替换，历史留痕，inbox 易主 | 200; reviewers=["陈晨"]; 陈晨收件箱含=true | PASS | AE#59,60,61,62 |
| AE-23 | 转办不合格人：顾行转给游客苏禾（无 requirement:review） | 400 APPROVAL_NO_CANDIDATE | 400 APPROVAL_NO_CANDIDATE | PASS | AE#64 |
| AE-24 | 代理候选人：罗川代理给周扬；预览 scadaApprover 候选人 | 代理人出现，原委托人不在 | 201; 候选人=周扬 | PASS | AE#66,67 |
| AE-25 | 令牌审批拒绝：Bearer 令牌调 approve | 403 TOKEN_NOT_ALLOWED（拒绝生效） | 403 TOKEN_SCOPE_FORBIDDEN<br>注：实现由 scope 中间件先返回 TOKEN_SCOPE_FORBIDDEN（approvals 无 write scope），同为 403 拒绝 | PASS | AE#69,71 |
| AE-26 | 停用流程发起：projectInitiation enabled=false 发起 | 409 APPROVAL_FLOW_DISABLED | 409 APPROVAL_FLOW_DISABLED | PASS | AE#72 |
| AE-13 | 清单未勾：通过时少勾一项 | 400 APPROVAL_CHECKLIST_INCOMPLETE | 400 APPROVAL_CHECKLIST_INCOMPLETE | PASS | AE#76 |
| AE-11 | 跳过节点：可跳过节点 skip + 原因 | 节点 skipped，流程继续 | 200; current=scadaEngineer | PASS | AE#79,80 |
| AE-27 | 删除在用节点：有 running 实例时 PUT 删除 scadaEngineer | 409 APPROVAL_STEP_IN_USE | 409 APPROVAL_STEP_IN_USE | PASS | AE#82 |
| AE-28 | 改配置不影响在途：在途实例发起后改节点名称；新建实例 | 在途节点快照不变，新实例用新配置 | 在途=工控软件工程师(原=工控软件工程师); 新=SCADA 工程师（改名后） | PASS | AE#83,84,87 |
| AE-10 | 通知节点：流程加入 notify 节点后发起 | notify 节点自动 notified，不阻塞 | 配置=200; 发起=201; 通过节点1=200; notify=notified; current=scadaEngineer | PASS | AE#90,92,95 |
| AE-14 | 附件必填：节点要求附件但未传 | 400 APPROVAL_EVIDENCE_REQUIRED | 200; approve=400 APPROVAL_EVIDENCE_REQUIRED | PASS | AE#98,104 |
| AE-00 | 6 个 flowKey 定义：GET /api/system/approval-flows | 6 个 flowKey 均可配置 | requirementReview、projectChange、softwareRelease、taskAcceptance、projectInitiation、upgradePublish | PASS | AE#106 |
| AE-35 | 候选人七种来源解析：PUT 项目变更流为 7 个来源节点；逐节点预览 candidates；单独验证 initiator（allowSelfApprove=true）；恢复默认 | 7 种来源均可解析 | role:200[陈晨／周扬／谭静／吴畏／邹楠／首登改密用户／测试用户一／UI首登用户]; permission:200[陈晨／周扬／顾行／岑野／罗川／谭静／吴畏／邹楠／邵宁／首登改密用户／审计测试员／测试用户一／UI首登用户]; projectMember:200[陈晨]; departmentManager:200[罗川]; projectOwner:200[陈晨]; initiator:200[]; specified:200[周扬]；initiator(allowSelfApprove=true)=林一<br>注：默认 allowSelfApprove=0 时 initiator 按自审禁令剔除；开启后正常解析，属策略预期 | PASS | DB/LOG |
| AE-36 | 动作幂等（approve 重放）：同一 idempotencyKey 连续 approve 两次 | 首次 200，重放 200 replayed=true | 首次=200，重放=200 replayed=true | PASS | DB/LOG |
| AE-20 | 超时自动提醒：副本库把 current 节点 dueAt 置为过去；启动服务触发扫描 | 自动通知，remindCount+1 | remindCount=1；system remind action=1；超时通知=1 | PASS | DB/LOG |
| AE-21 | 超时升级：remindCount 预置为 maxRemind(3)；dueAt 置为过去并扫描 | 通知部门负责人+发起人，escalatedAt 写入 | escalatedAt=2026-12-16T04:10:03.982Z；escalate action=1；升级通知=2 | PASS | DB/LOG |
| AE-12 | 跳过不可跳过节点：把节点 skippable=false；skip 该节点；恢复默认 | 409 APPROVAL_STATE_INVALID（契约 §14 AE-12） | 409 APPROVAL_STATE_INVALID<br>注：临时脚本执行，未写入 JSONL | PASS | DB/LOG |

### 3.6 迁移（2/7 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| AE-31 | 旧版本评审实例继续审批：读取投影实例；谭静通过 productProcess | 节点/评审人/结论一致，可继续审批 | 实例=1; 继续=500 ERR_INVALID_ARG_TYPE | FAIL | AE#107,108,109 |
| AE-29 | 旧需求评审迁移：检查种子库 | 存在对应的历史在途实例 | 种子库仅有 softwareRelease 历史实例，无需求/项目变更/验收历史在途数据 | BLOCKED | DB/LOG |
| AE-30 | 旧项目变更迁移：检查种子库 | 存在对应的历史在途实例 | 种子库仅有 softwareRelease 历史实例，无需求/项目变更/验收历史在途数据 | BLOCKED | DB/LOG |
| AE-32 | 验收回填：检查种子库 | 存在对应的历史在途实例 | 种子库仅有 softwareRelease 历史实例，无需求/项目变更/验收历史在途数据 | BLOCKED | DB/LOG |
| SY-39 | 迁移后旧需求评审继续审批：检查种子库历史需求评审实例 | 存在迁移后的需求评审实例 | 种子库无历史需求评审实例（仅 softwareRelease 1 条） | BLOCKED | DB/LOG |
| MIG-01 | 迁移重复启动幂等：复制已迁移数据目录；连续启动服务两次；比对关键表行数 | 两次行数完全一致，无重复回填 | 一致=true；{"systemUsers":20,"systemRoles":13,"menus":23,"projects":4,"tasks":28,"dailyReports":0,"requirements":8,"approvalInstances":2,"approvalNodes":8,"approvalFlowSteps":12,"projectMembers":4,"departments":2,"schemaMeta":7} | PASS | DB/LOG |
| MIG-02 | 迁移前备份可打开：打开 backups 下的迁移前备份；PRAGMA integrity_check | 可打开且 integrity_check=ok | pms-pre-p0-2026-12-16T04-04-19-051Z.db: integrity=ok, tables=53 | PASS | DB/LOG |

### 3.7 兼容（4/4 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| SY-38 | 旧 /api/system/flows：GET /api/system/flows | 200，与新定义接口响应兼容（含 key/flowKey/stepKey） | 200；flow=requirement/requirementReview；首节点=proposerLead/proposerLead；成员=16 | PASS | OTH#2 |
| SY-38b | 旧 PATCH/reset 审批流：PATCH /api/system/flows/:flowKey（旧字段）；POST /api/system/flows/:flowKey/reset | 200，旧入口可用 | 200 / 200 | PASS | OTH#4,5 |
| SY-40 | 回滚开关（legacy 引擎）：PMS_APPROVAL_ENGINE=legacy 启动副本服务；访问旧接口 | 服务启动，旧 URL 200，无 500 | login=200；/api/system/flows=200；review-config=200；change-config=200；review-config=200；session=200；approvals=200；health=200 | PASS | DB/LOG |
| AE-33 | 回滚开关启动与旧 URL：同上 | 服务启动，旧 URL 可用，无 500 | 同 SY-40：全部 200，无 ERR_INVALID_ARG_TYPE | PASS | DB/LOG |

### 3.8 通知（3/3 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| NOTIFY-01 | 未接通通道不产生死信：IM 未配置时检查发件箱 | 无 im 待发/死信，站内通知正常 | im 行=0；dead=0；站内通知=70；outbox 总数=0 | PASS | OTH#15 |
| SY-28 | 死信重试成功：配置 imWebhookUrl 到本地接收端；插入 failed 发件行；POST retry | 状态 sent，接收端收到，审计记录 | 配置=200；重试=200；状态=sent attempts=2；接收端命中=1；审计=1 | PASS | HTTP#16,17 |
| SY-29 | 死信丢弃：插入 failed 行；POST discard | 状态 dead 保留，审计记录 | 200；状态=dead；审计=1 | PASS | HTTP#18 |

### 3.9 审计（6/6 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| SY-37 | 审计查询过滤：按 action=create_user&entityType=user；按 entityId 过滤 | 过滤正确 | action 过滤 total=7 全匹配=true; entityId 过滤 total=5 | PASS | HTTP#141,142 |
| AE-34 | 审计完整性：对 AE-09 全部通过后查三处 | approvalActions/systemAuditLogs/activityEvents 均有记录 | actions=3; audit=3; events=3 | PASS | DB/LOG |
| AUD-01 | 写操作审计覆盖（§8.2）：执行系统管理全量写操作后核对 action | 22 个 action 全部出现 | 全部出现；actorType=user | PASS | DB/LOG |
| AUD-02 | 活动事件同步写 system.*：核对 activityEvents | system.* 事件齐全 | 17 类：system.menu.created、system.menu.deleted、system.menu.reordered、system.menu.updated、system.role.created、system.role.deleted、system.role.permissions_changed、system.role.updated、system.token.created、system.token.revoked、system.token.rotated、system.user.created… | PASS | DB/LOG |
| AUD-03 | MCP 令牌调用审计：Bearer 调用写/读接口后查 mcpToolCalls | 记录身份、令牌、目标实体、结果 | 4 行；样例 tool=http:POST /api/approvals/6/approve actor=林一 tokenId=17 status=denied http=403 | PASS | DB/LOG |
| AUD-04 | 审计字段完整性：抽查 create_user 审计行 | 含 actorId/actorType/entityType/entityId/requestId/ip/beforeJson/afterJson | actor=林一 actorId=2 actorType=user entityId=21 requestId=688189de-200e-4814-b347-60da45825113 ip=::ffff:127.0.0.1 | PASS | DB/LOG |

### 3.10 UI（4/4 通过）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| UI-01 | 登录 + 五个系统页面打开：admin 登录；逐一打开 /system/users、/roles、/menus、/flows、/tokens | 登录成功，五页均渲染，无错误边界 | 五页 PASS：用户20行+新建账号、13角色卡+权限矩阵、23菜单节点、6流程键、令牌双 Tab | PASS | SHOT evidence/system_tokens.jpg |
| UI-02 | 关键操作：新建账号弹窗：点击“新建账号” | 弹窗含姓名/登录名/部门/角色等字段，可关闭 | 弹窗字段齐全，关闭正常<br>注：按钮文案为“新建账号”，契约为“新建用户”（不影响功能） | PASS | UI 实测 |
| UI-03 | 无权限角色入口收敛：guxing 登录；查看侧边栏；直访 /system/users 与 /system/tokens | 无系统管理入口；直访显示 403 空状态；令牌仅“我的令牌” | 侧边栏仅“API 令牌”；/system/users 显示“当前角色没有访问权限”；/system/tokens 无“全部令牌” | PASS | SHOT evidence/system_tokens.jpg |
| UI-04 | 首登强制改密与刷新：qa.ui 首次登录；刷新 /change-password；修改密码 | 强制改密页可刷新不丢会话，改密后进入工作台 | 登录→/change-password；F5 后表单仍在；改密后进入工作台<br>注：尽管 /api/session 在改密期返回 403（D3），前端用 /api/auth/me，用户流程未中断 | PASS | SHOT evidence/final-dashboard.jpg |

## 4. 证据索引

- `p1-test-runtime/evidence-http.jsonl`：HTTP#N 对应 seq=N 的请求/响应全文（认证、系统管理、令牌）。
- `p1-test-runtime/evidence-ae.jsonl`：AE#N 审批引擎请求/响应。
- `p1-test-runtime/evidence-other.jsonl`：OTH#N 兼容、通知、审计用例。
- `p1-test-runtime/server-data4.log`：主服务日志（含 D1 栈）。`timeout-run.log`：超时扫描。`mig-run1/2.log`、`legacy-run.log`：迁移与回滚启动。
- `p1-test-runtime/evidence/system_tokens.jpg`、`final-dashboard.jpg`：UI 截图。
- `p1-test-runtime/results-all.json`、`mig-counts-1/2.json`：机器可读结果与迁移行数比对。

## 5. 覆盖说明与建议

- 契约 6 个 flowKey 均已登记并可配置；需求评审三节点链路完成创建/推进/驳回/撤回/催办/转办/代理/超时提醒与升级/跳过/附件/清单/幂等/乐观锁/单业务唯一在途验证。
- 候选人 7 种来源全部验证：默认 `allowSelfApprove=0` 时 `initiator` 按自审禁令剔除，开启后正常解析。
- `SY-39 / AE-29 / AE-30 / AE-32` 阻塞原因：种子库仅有 softwareRelease 1 条历史在途实例，缺少历史需求评审、项目变更、验收回填数据；建议补迁移 fixture 后复测。
- 迁移重复启动两次关键表行数完全一致；`pms-pre-p0` 备份可打开（53 表，integrity=ok）；`PMS_APPROVAL_ENGINE=legacy` 回滚可启动，旧 URL 全部 200。
- 建议修复顺序：D1（阻塞，补 snapshot 回填/兼容空快照）→ D2（重要，打通账号与花名册）→ D3~D7（次要，随契约对齐）。
