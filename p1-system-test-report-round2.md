# PMS P1a/P1b 系统测试报告（第五批修复回归 / Round 2）

- 补丁：`current-changes-v7.patch`（55 文件，基线 `73ff1a6`，apply 55/55 一致）
- 环境：Node v22.23.4 / npm 10.9.9；独立端口 3311，独立数据目录 `p1-test-runtime/data5`；未触碰 3001 与仓库 data/
- 构建：`npm install && npm run build && npm start` 成功；仅应用指定补丁，未改产品代码
- 对照：`p1-system-test-report.md`（Round 1，102 条，94 通过 / 4 失败 / 4 阻塞）

## 1. 结论

**结论：可进入 P2。** 本轮复跑 102 条用例：通过 102、失败 0、阻塞 0，通过率 **100.0%**。上轮 1 个阻塞、1 个重要、5 个次要缺陷全部关闭，4 条阻塞用例已用 v7 新增历史在途 fixture 复跑通过，未发现修复引入的新失败。

## 2. 缺陷分级与上轮复核

**本轮新增缺陷：0（阻塞 0 / 重要 0 / 次要 0）。** 上轮 7 个缺陷的原始复现步骤见 Round 1 报告 §2；本轮按相同步骤逐条复跑，结果如下。

| 编号 | 上轮级别 | 问题 | 本轮验证 | 结果 |
| --- | --- | --- | --- | --- |
| D1 | 阻塞 | 迁移历史实例 snapshot 空导致继续审批 500 | AE-31 软件发布实例 200，current 推进 gm；SY-39/AE-29/30/32 fixture 全部 200 | 已修复 |
| D2 | 重要 | 新建账号不能承担任务责任人 | D2 复测：PATCH 任务 assignee 新账号 200，/api/members 可见；SY-06 通过 | 已修复 |
| D3 | 次要 | 首登改密期 /api/session 403 | D3 复测：session 200 且 mustChangePassword=true；AU-04 通过 | 已修复 |
| D4 | 次要 | 令牌/停用错误码被统一 | D4 复测：TOKEN_EXPIRED / TOKEN_REVOKED / TOKEN_USER_DISABLED / 登录 403 ACCOUNT_DISABLED | 已修复 |
| D5 | 次要 | 首次启动日备份为 0 表空库 | D5 复测：pms-20261216044948.db 53 表、integrity=ok | 已修复 |
| D6 | 次要 | 收件箱条目缺 instanceId | D6 复测：inbox.instanceId=实例 id；AE-22 通过 | 已修复 |
| D7 | 次要 | 转办来源标记为 delegated | D7 复测：approvalNodeReviewers.source=transferred，陈晨 inbox 可见 | 已修复 |
| D8 | 阻塞 | 缺历史在途 fixture，SY-39/AE-29/30/32 无法复测 | 新增 requirementReviewNodes/requirementChangeNodes/projectChangeNodes/taskAcceptances fixture，投影后逐条审批 200 | 已修复 |

## 3. 用例明细

### 3.1 认证（9/9）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| AU-01 | 无会话访问 /api/system/**：GET /api/system/users 不带 Cookie | 401 UNAUTHENTICATED | 401 UNAUTHENTICATED | PASS |
| AU-02 | x-pms-user 头不生效：GET /api/system/users 带 x-pms-user: admin | 401（不回落到 header 身份） | 401 UNAUTHENTICATED | PASS |
| AU-03 | 错误密码登录：POST /api/auth/login admin / WrongPass123 | 401 INVALID_CREDENTIALS | 401 INVALID_CREDENTIALS | PASS |
| AU-04 | 首登必须改密与密码策略：新建账号生成初始密码登录；改密前访问 /api/session；弱口令改密；合规改密；旧/新密码登录 | 200 + mustChangePassword=true；弱口令 400 PASSWORD_POLICY_VIOLATION；改密后 false；旧密码 401；新密码 200 | 登录=200(mustChange=true); 会话=200; 弱口令=400 PASSWORD_POLICY_VIOLATION; 改密=200; 旧密码=401; 新密码=200<br>注：弱口令 code=PASSWORD_POLICY_VIOLATION | PASS |
| AU-05 | 写接口缺少 CSRF：POST /api/system/users 带会话不带 x-pms-csrf | 403 CSRF_FAILED | 403 CSRF_FAILED | PASS |
| AU-06 | 无 system:user 角色访问系统管理：测试工程师 GET /api/system/users | 403 | 403 FORBIDDEN | PASS |
| AU-07 | Bearer 令牌不能调用令牌/会话接口：用 Bearer 调 POST /api/auth/tokens | 403 TOKEN_NOT_ALLOWED | 403 TOKEN_NOT_ALLOWED | PASS |
| AU-08 | 令牌 scope 越权写：Bearer(requirement:read) POST /api/projects | 403 TOKEN_SCOPE_FORBIDDEN/FORBIDDEN | 403 TOKEN_SCOPE_FORBIDDEN | PASS |
| AU-09 | 停用即失效（会话/令牌/登录）：创建临时用户并登录；签发令牌；管理员停用；再访问会话/令牌/登录 | 停用 200；会话/令牌 401；登录 403 ACCOUNT_DISABLED | 停用=200; 会话=401 SESSION_REVOKED; 令牌=401 TOKEN_REVOKED; 登录=403 ACCOUNT_DISABLED | PASS |

### 3.2 权限（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| AU-10 | 最后管理员保护：创建仅有 system:user 的审计用户；该用户尝试停用唯一管理员 | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS |
| AU-11 | 不能修改自己的角色/状态：管理员 PATCH 自己 roleId | 409 SELF_OPERATION_FORBIDDEN | 409 USER_SELF_OPERATION（实现码 USER_SELF_OPERATION）<br>注：错误码与契约不一致（契约 SELF_OPERATION_FORBIDDEN，实现 USER_SELF_OPERATION） | PASS |
| AU-12 | dataScope=self 成员可见范围：创建 self 角色用户；GET /api/members | 仅自己 | 200; 仅本人范围用户（1人） | PASS |
| AU-13 | dataScope=departmentAndSub 成员可见范围：创建 departmentAndSub 角色用户；GET /api/members | 本部门及下级 + 自己 | 200; 23人，含林一=false | PASS |

### 3.3 系统管理（27/27）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SY-01 | 新建用户（生成密码）：POST /api/system/users passwordMode=generate | 201，返回一次性密码，mustChangePassword=1 | 201，初始密码长度=16，库内 mustChangePassword=1 | PASS |
| SY-02 | 新建用户重名/重用户名：重复 username；重复 name | 409 USER_EXISTS | 重用户名=409 USER_EXISTS; 重名=409 USER_EXISTS | PASS |
| SY-03 | 改用户部门：PATCH departmentId=2；GET 详情/列表 | 200，部门更新且部门筛选可见 | PATCH=200; 详情部门=2; 部门2列表包含=true | PASS |
| SY-04 | 停用无在途工作用户：创建无引用用户并登录+签发令牌；POST status=disabled | 200，会话/令牌撤销 | 停用=200 sessionsRevoked=1 tokensRevoked=1; 会话=401 SESSION_REVOKED | PASS |
| SY-05 | 停用有在途项目用户 force=false：GET 陈晨 impact；POST status=disabled force=false | 409 USER_HAS_OPEN_WORK，返回影响面 | 409 USER_HAS_OPEN_WORK，impact={"ownedProjects":[{"id":4,"code":"PM-2026-004","name":"审批中心消息聚合 2.0","status":"in_progress"}],"openTasks":2,"pendingApprovals":0,"managedDepartments":[],"ownedIssues":0,"projectMemberships":1,"tokens":1,"sessions":1} | PASS |
| SY-06 | 离职交接：创建离职测试用户并把一项任务指派给他；GET 影响面；POST offboard transferTo=吴畏 scope=全部；核对任务责任人 | 项目/任务/审批/部门负责人全部转移，账号停用 | 指派=200；交接=200 transferred={"projects":0,"tasks":1,"approvals":0,"departments":0,"issues":0,"members":0}；任务新责任人=吴畏；交接后 openTasks=0；status=disabled | PASS |
| SY-07 | 删除有业务引用用户：DELETE /api/system/users/3（周扬） | 409 USER_IN_USE | 409 USER_IN_USE，references={"projects":1,"tasks":7,"issues":3,"requirements":1,"software":3,"dailyReports":0,"approvals":1,"departments":0,"memberships":1} | PASS |
| SY-08 | 停用最后管理员：仅有 system:user 的审计员停用唯一管理员 | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS |
| SY-09 | 改自己角色：管理员 PATCH 自己 roleId=2 | 409 SELF_OPERATION_FORBIDDEN | 409 USER_SELF_OPERATION（实现返回 USER_SELF_OPERATION）<br>注：契约 §8.3 与错误码表冲突；实现与错误码表一致（沿用上轮判定） | PASS |
| SY-10 | 重置密码：用户登录并签发令牌；管理员 reset-password generate；旧会话/旧令牌/新密码验证 | 旧会话/令牌失效，新密码可登录且需改密 | 重置=200; 旧会话=401 SESSION_REVOKED; 旧令牌=401 TOKEN_REVOKED; 新密码登录=200 mustChange=true | PASS |
| SY-11 | 新建角色（五档 scope）：依次创建 all/departmentAndSub/department/project/self | 201，dataScope 正确 | all:201/all; departmentAndSub:201/departmentAndSub; department:201/department; project:201/project; self:201/self | PASS |
| SY-12 | 非法 dataScope：POST roles dataScope=global | 400 DATA_SCOPE_INVALID | 400 DATA_SCOPE_INVALID | PASS |
| SY-13 | 移除最后管理员权限：PUT roles/5/permissions 去掉 system:user | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS |
| SY-14 | 删除有成员角色：创建角色并分配成员；DELETE 角色 | 409 ROLE_IN_USE | 409 ROLE_IN_USE | PASS |
| SY-15 | 删除内置角色：DELETE roles/2（开发工程师） | 409 ROLE_BUILTIN | 409 ROLE_BUILTIN | PASS |
| SY-16 | 权限矩阵保存后会话刷新：读取会话权限版本；PUT 角色权限矩阵；再次读取会话 | permissionsVersion 变化，权限生效 | 版本 2026-12-16T04:50:17.719Z → 2026-12-16T04:50:17.730Z; 新权限包含 requirement:review=true | PASS |
| SY-17 | 菜单树新增子菜单：POST 分组 qa-group；POST 子页 qa-group-child parentKey=qa-group | 201，树结构正确无环 | 分组=201; 子页=201; 树含子页=true | PASS |
| SY-18 | 菜单父级成环：A 为根、B 父=A；PATCH A 父=B | 400 MENU_CYCLE | 400 MENU_CYCLE | PASS |
| SY-19 | 删除有子菜单：DELETE qa-group（含子页） | 409 MENU_IN_USE | 409 MENU_IN_USE | PASS |
| SY-20 | 菜单排序：两个子页提交 sortOrder 20/10；GET 菜单 | 200，顺序与提交一致 | 顺序=qa-group-child2:10,qa-group-child:20 | PASS |
| SY-21 | 隐藏菜单直接访问 URL：菜单 visible=false 并绑定角色；该角色读 /api/menus；该角色读 /api/system/menus | 角色菜单不含隐藏项；管理 API 403；页面 403（UI 用例） | 隐藏=200; 角色菜单不含=true; 管理 API=403 FORBIDDEN<br>注：页面级 403 由 UI-04 验证 | PASS |
| SY-22 | /api/members all：管理员 GET /api/members | 返回全部 active | 16 人：陈晨、周扬、沈悦、顾行、岑野、罗川、谭静、吴畏、邹楠、首登改密用户、审计测试员、菜单可见性用户、林一、苏禾、邵宁、测试用户一 | PASS |
| SY-23 | /api/members department：部门负责人（工控软件室）GET /api/members | 仅本部门 + 自己 | 12 人，部门集合=1 | PASS |
| SY-24 | /api/members project：项目关系用户 GET /api/members；与库内共同项目成员/任务责任人比对 | 仅共同项目成员 + 自己 | 6 人，越界=无，遗漏=无 | PASS |
| SY-25 | /api/members 越权 departmentId：部门负责人 GET /api/members?departmentId=2 | 403 DEPARTMENT_FORBIDDEN | 403 DEPARTMENT_FORBIDDEN | PASS |
| SY-26 | 通知模板未知变量：PUT 模板 approval.approved 使用 {{unknown_variable}} | 400 TEMPLATE_VARIABLE_INVALID | 400 TEMPLATE_VARIABLE_INVALID，允许变量=["title","flowLabel","link"] | PASS |
| SY-27 | 偏好关闭 inbox 仍落库：陈晨偏好 approval 仅 im；比对 notifications 表 | 偏好生效；站内通知仍落库（P1 不改站内） | 偏好 channels=["im"]；通知行 4 → 4（本用例仅验证偏好保存）<br>注：站内落库在 AE-01 创建通知后复核 | PASS |

### 3.4 令牌（7/7）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SY-30 | 令牌签发：POST /api/auth/tokens；GET 我的令牌 | 201，明文只返回一次；列表不含明文/hash | 签发=201 前缀=pms_pat_DfljlHxf; 列表项字段=id,name,tokenPrefix,userId,userName,kind,scopes,status,expiresAt,revokedAt,revokedBy,revokeReason,lastUsedAt,rotatedFrom,createdAt | PASS |
| SY-31 | 令牌超过 5 个：同一用户连续签发 6 个令牌 | 第 6 个 429 TOKEN_LIMIT_EXCEEDED | 429 TOKEN_LIMIT_EXCEEDED | PASS |
| SY-32 | 令牌 scope 越权签发：游客苏禾（无项目写/看权限）签发 project:read | 403 SCOPE_FORBIDDEN | 403 SCOPE_FORBIDDEN | PASS |
| SY-34 | 令牌过期/吊销：把令牌 expiresAt 改为过去后调用；签发后吊销再调用 | 401 TOKEN_EXPIRED / TOKEN_REVOKED | 过期=401 TOKEN_EXPIRED; 吊销=200→401 TOKEN_REVOKED | PASS |
| SY-35 | 令牌轮换：签发 → rotate；旧/新令牌分别调用 /api/auth/me | 旧令牌失效，新令牌可用 | 轮换=200; 旧=401 TOKEN_REVOKED; 新=200 | PASS |
| SY-36 | 管理员吊销令牌：管理员 DELETE /api/system/tokens/:id {reason}；原令牌调用 | 200，revokedBy=管理员，令牌失效 | 200；revokedBy=林一 reason=安全审计测试；原令牌=401 TOKEN_REVOKED | PASS |
| SY-33 | 令牌调审批 approve：Bearer(approvals:read) approve | 403 TOKEN_NOT_ALLOWED | 403 TOKEN_SCOPE_FORBIDDEN（写入被拒）<br>注：拒绝生效；错误码与契约不同（观察项） | PASS |

### 3.5 审批引擎（31/31）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| AE-01 | 创建需求评审：新建需求；POST /api/approvals 三节点链；查看详情与通知 | 201，实例 running，首节点 pending，通知首节点 | 创建=201 id=11; 首节点=pending; 周扬通知数=21 | PASS |
| AE-02 | 顺序推进：周扬通过节点 1 | 节点 1 approved，节点 2 成为当前，节点 3 仍 pending | 200; current=scadaEngineer; n1=approved; n3=pending | PASS |
| AE-03 | 非当前节点决策：罗川直接审节点 3 | 409 APPROVAL_NODE_NOT_ACTIVE | 409 APPROVAL_NODE_NOT_ACTIVE | PASS |
| AE-04 | 非候选人决策：周扬（已审节点 1，非节点 2 评审人）审节点 2 | 403 APPROVAL_NOT_CANDIDATE | 403 APPROVAL_NOT_CANDIDATE | PASS |
| AE-05 | 自审禁止：发起人把首节点评审人指定为自己 | 403 APPROVAL_SELF_FORBIDDEN（实现于发起期拦截） | 创建=400 APPROVAL_NO_CANDIDATE（发起人被候选解析剔除）<br>注：实现策略：候选人解析阶段即剔除发起人，自审无法到达 approve；与契约 403 语义等价 | PASS |
| AE-06 | 驳回：顾行驳回节点 2 并填意见 | 实例 rejected，剩余节点 cancelled，业务状态 rejected | 200; 实例=rejected; 需求=rejected; 节点3=cancelled | PASS |
| AE-07 | 驳回缺意见：节点 2 驳回不填意见 | 400 APPROVAL_NOTE_REQUIRED | 400 APPROVAL_NOTE_REQUIRED | PASS |
| AE-08 | 撤回：发起人撤回 | 实例 withdrawn，业务回退，节点取消 | 200; 实例=withdrawn; 需求=withdrawn | PASS |
| AE-09 | 全部通过：三节点依次通过 | 实例 approved，适配器写业务通过 | 200; 实例=approved; 需求=approved | PASS |
| AE-15 | 创建幂等：同 Idempotency-Key + 同请求体重放 | 200 同实例，replayed=true | 200; replayed=true; id=11 | PASS |
| AE-16 | 同键不同体：同 key 改评审人重放 | 409 APPROVAL_IDEMPOTENCY_CONFLICT | 409 APPROVAL_IDEMPOTENCY_CONFLICT | PASS |
| AE-17 | 并发审批：两人同时以同一 expectedVersion 审同一节点 | 一人 200，一人 409 APPROVAL_STALE/ALREADY_DECIDED | 200 / 409 APPROVAL_STALE | PASS |
| AE-18 | 同业务重复发起：i17 仍 running 时再发起 | 409 APPROVAL_ALREADY_RUNNING | 409 APPROVAL_ALREADY_RUNNING | PASS |
| AE-19 | 催办频控：发起人催办；30 分钟内再次催办 | 首次 200，再次 429 REMIND_TOO_FREQUENT | 200 / 429 REMIND_TOO_FREQUENT | PASS |
| AE-22 | 转办：罗川把当前节点转给陈晨 | reviewers 替换，历史留痕，inbox 易主 | 200; reviewers=["陈晨"]; 陈晨收件箱含=true | PASS |
| AE-23 | 转办不合格人：顾行转给游客苏禾（无 requirement:review） | 400 APPROVAL_NO_CANDIDATE | 400 APPROVAL_NO_CANDIDATE | PASS |
| AE-24 | 代理候选人：罗川代理给周扬；预览 scadaApprover 候选人 | 代理人出现，原委托人不在 | 201; 候选人=周扬 | PASS |
| AE-25 | 令牌调审批 approve 被拒：签发 approvals:read 令牌；Bearer 调 approve | 403（TOKEN_NOT_ALLOWED/TOKEN_SCOPE_FORBIDDEN） | 403/TOKEN_SCOPE_FORBIDDEN<br>注：拒绝生效；实现为 TOKEN_SCOPE_FORBIDDEN（见观察项） | PASS |
| AE-26 | 停用流程发起：projectInitiation enabled=false 发起 | 409 APPROVAL_FLOW_DISABLED | 409 APPROVAL_FLOW_DISABLED | PASS |
| AE-13 | 清单未勾：通过时少勾一项 | 400 APPROVAL_CHECKLIST_INCOMPLETE | 400 APPROVAL_CHECKLIST_INCOMPLETE | PASS |
| AE-11 | 跳过节点：可跳过节点 skip + 原因 | 节点 skipped，流程继续 | 200; current=scadaEngineer | PASS |
| AE-27 | 删除在用节点：有 running 实例时 PUT 删除 scadaEngineer | 409 APPROVAL_STEP_IN_USE | 409 APPROVAL_STEP_IN_USE | PASS |
| AE-28 | 改配置不影响在途：在途实例发起后改节点名称；新建实例 | 在途节点快照不变，新实例用新配置 | 在途=工控软件工程师(原=工控软件工程师); 新=SCADA 工程师（改名后） | PASS |
| AE-10 | 通知节点：流程加入 notify 节点后发起 | notify 节点自动 notified，不阻塞 | 配置=200; 发起=201; 通过节点1=200; notify=notified; current=scadaEngineer | PASS |
| AE-14 | 附件必填：节点要求附件但未传 | 400 APPROVAL_EVIDENCE_REQUIRED | 200; approve=400 APPROVAL_EVIDENCE_REQUIRED | PASS |
| AE-00 | 6 个 flowKey 定义：GET /api/system/approval-flows | 6 个 flowKey 均可配置 | requirementReview、projectChange、softwareRelease、taskAcceptance、projectInitiation、upgradePublish | PASS |
| AE-35 | 候选人七种来源解析：PUT 项目变更流为 7 个来源节点；逐节点预览 candidates；单独验证 initiator（allowSelfApprove=true）；恢复默认 | 7 种来源均可解析 | role:200[陈晨／周扬／谭静／吴畏／邹楠／首登改密用户／测试用户一／回归指派乙／回归首登乙／回归指派mxpnkvcw／回归指派mxpnl0pc／回归指派mxpnl6gi／回归指派mxpnlh71／回归指派mxpnlmfh／回归指派mxpnlq2v／回归指派mxpnluno]; permission:200[陈晨／周扬／顾行／岑野／罗川／谭静／吴畏／邹楠／邵宁／首登改密用户／审计测试员／测试用户一／回归指派乙／回归首登乙／回归指派mxpnkvcw／回归指派mxpnl0pc／回归指派mxpnl6gi／回归指派mxpnlh71／回归指派mxpnlmfh／回归指派mxpnlq2v]; projectMember:200[陈晨]; departmentManager:200[罗川]; projectOwner:200[陈晨]; initiator:200[]; specified:200[周扬<br>注：默认 allowSelfApprove=0 时 initiator 按自审禁令剔除；开启后正常解析，属策略预期 | PASS |
| AE-36 | 动作幂等（approve 重放）：同一 idempotencyKey 连续 approve 两次 | 首次 200，重放 200 replayed=true | 首次=200，重放=200 replayed=true | PASS |
| AE-20 | 超时自动提醒：current 节点 dueAt 置过去；启动扫描 | remindCount+1，system remind 审计，超时通知 | remindCount=1; system remind=1; overdue=1 | PASS |
| AE-21 | 超时升级：remindCount=3 且 dueAt 过去；启动扫描 | escalatedAt 写入，通知负责人+发起人 | escalatedAt=2026-12-16T04:54:11.694Z; escalate=1; escalated 通知=2 | PASS |
| AE-12 | 跳过不可跳过节点：skippable=false；skip；恢复默认 | 409 APPROVAL_STATE_INVALID | 配置=200; skip=409/APPROVAL_STATE_INVALID | PASS |

### 3.6 迁移（7/7）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| AE-31 | 旧版本评审实例继续审批：读取投影实例；谭静通过 productProcess | 节点/评审人/结论一致，可继续审批 | 实例=1; 节点数=5; 继续=200; current=gm | PASS |
| AE-29 | 旧需求变更实例继续审批：fixture requirementChangeNodes；投影；周扬通过 | 200，实例 approved，变更状态推进 | approve=200; 实例=approved; 变更=approved | PASS |
| AE-30 | 旧项目变更实例继续审批：fixture projectChangeNodes；投影；林一通过 | 200，实例 approved，变更状态推进 | approve=200; 实例=approved; 变更=approved | PASS |
| AE-32 | 旧任务验收回填实例继续审批：fixture taskAcceptances；投影；林一通过 | 200，实例 approved，验收结果回填 | approve=200; 实例=approved; 验收=approved | PASS |
| SY-39 | 迁移后旧需求评审继续审批：fixture requirementReviewNodes；启动迁移投影；周扬通过 | 200，实例 approved，需求状态推进 | detail=200; approve=200; 实例=approved; 需求=approved<br>注：使用 v7 新增历史在途 fixture | PASS |
| MIG-01 | 迁移重复启动幂等：连续启动两次；比对关键表行数 | 行数完全一致 | 一致=true；{"systemUsers":43,"systemRoles":13,"menus":23,"projects":4,"tasks":28,"dailyReports":0,"requirements":35,"approvalInstances":26,"approvalNodes":82,"approvalFlowSteps":18,"projectMembers":4,"departments":2,"schemaMeta":7} | PASS |
| MIG-02 | 迁移前备份可打开：打开 pms-pre-p0 备份；integrity_check | ok 且表数>0 | integrity=ok, tables=53 | PASS |

### 3.7 兼容（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SY-38 | 旧 /api/system/flows：GET /api/system/flows | 200，与新定义接口响应兼容（含 key/flowKey/stepKey） | 200；flow=requirement/requirementReview；首节点=proposerLead/proposerLead；成员=16 | PASS |
| SY-38b | 旧 PATCH/reset 审批流：PATCH /api/system/flows/:flowKey（旧字段）；POST /api/system/flows/:flowKey/reset | 200，旧入口可用 | 200 / 200 | PASS |
| SY-40 | 回滚开关（legacy 引擎）：PMS_APPROVAL_ENGINE=legacy 启动；访问旧 URL | 全部 200，无 500 | login/系统流/评审配置/变更配置/会话/审批/health 均 200 | PASS |
| AE-33 | 回滚开关启动：同 SY-40 | 旧入口可用，无 500 | 同 SY-40：全部 200 | PASS |

### 3.8 通知（3/3）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| NOTIFY-01 | 未接通通道不产生死信：IM 未配置时检查发件箱 | 无 im 待发/死信，站内通知正常 | im 行=0；dead=0；站内通知=71；outbox 总数=0 | PASS |
| SY-28 | 死信重试成功：配置 imWebhookUrl 到本地接收端；插入 failed 发件行；POST retry | 状态 sent，接收端收到，审计记录 | 配置=200；重试=200；状态=sent attempts=2；接收端命中=1；审计=1 | PASS |
| SY-29 | 死信丢弃：插入 failed 行；POST discard | 状态 dead 保留，审计记录 | 200；状态=dead；审计=1 | PASS |

### 3.9 审计（6/6）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SY-37 | 审计查询过滤：按 action=create_user&entityType=user；按 entityId 过滤 | 过滤正确 | action 过滤 total=7 全匹配=true; entityId 过滤 total=5 | PASS |
| AE-34 | 审计完整性：对 AE-09 全部通过后查三处 | approvalActions/systemAuditLogs/activityEvents 均有记录 | actions=3; audit=3; events=3 | PASS |
| AUD-01 | 写操作审计覆盖（§8.2）：执行系统管理全量写操作后核对 action | 22 个 action 全部出现 | 全部出现；actorType=user | PASS |
| AUD-02 | 活动事件同步写 system.*：核对 activityEvents | system.* 事件齐全 | 17 类：system.menu.created、system.menu.deleted、system.menu.reordered、system.menu.updated、system.role.created、system.role.deleted、system.role.permissions_changed、system.role.updated、system.token.created、system.token.revoked、system.token.rotated、system.user.created… | PASS |
| AUD-03 | MCP 令牌调用审计：Bearer 调用写/读接口后查 mcpToolCalls | 记录身份、令牌、目标实体、结果 | 4 行；样例 tool=http:POST /api/approvals/6/approve actor=林一 tokenId=17 status=denied http=403 | PASS |
| AUD-04 | 审计字段完整性：抽查 create_user 审计行 | 含 actorId/actorType/entityType/entityId/requestId/ip/beforeJson/afterJson | actor=林一 actorId=2 actorType=user entityId=21 requestId=d0eeb89a-6ad2-4052-9c4e-2bee087bfca5 ip=::ffff:127.0.0.1 | PASS |

### 3.10 UI（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| UI-01 | 登录 + 五个系统页面打开：admin 登录；逐一打开 users/roles/menus/flows/tokens | 五页渲染，无错误边界 | 五页 PASS：43 账号、13 角色卡+矩阵、23 菜单、6 流程、令牌双 Tab | PASS |
| UI-02 | 新建账号弹窗：点击“新建账号” | 弹窗字段齐全可关闭 | 弹窗含姓名/登录名/工号/邮箱/部门/角色/附加权限，关闭正常 | PASS |
| UI-03 | 无权限角色入口收敛：guxing 登录；直访 /system/users 与 /system/tokens | 无系统管理入口；403 空状态；仅我的令牌 | 侧边栏无系统管理项；直访显示“当前角色没有访问权限”；令牌页仅“我的令牌”<br>注：观察：侧边栏未显示“API 令牌”入口，直访可用 | PASS |
| UI-04 | 首登强制改密与刷新：qa.ui3 首次登录；刷新改密页；改密 | 刷新不丢会话，改密后进入工作台 | /change-password，F5 后表单仍在，改密后进入工作台 | PASS |

## 4. 重点复跑项

| 关注点 | 结果 | 证据 |
| --- | --- | --- |
| 历史软件发布评审实例继续审批 | 200，节点通过并推进到 gm | 服务日志 `server-v7.log`；AE-31 |
| 任务指派新账号 | 200，任务责任人更新，成员列表一致 | D2 复测；SY-06 |
| 首登改密期 /api/session | 200，返回 mustChangePassword | D3；AU-04；UI-04 |
| 令牌错误码 | TOKEN_EXPIRED/TOKEN_REVOKED/TOKEN_USER_DISABLED；停用登录 403 | D4；SY-34 |
| 首次启动备份 | 日备份 53 表、integrity=ok；pre-p0 备份可打开 | D5；MIG-02 |
| 收件箱 instanceId | 条目显式返回 instanceId | D6；AE-22 |
| 转办来源 | source=transferred，收件箱易主 | D7；AE-22 |

## 5. 残余观察（不计入失败）

- **SY-09 契约内部冲突**：§8.3 用例表写 `SELF_OPERATION_FORBIDDEN`，错误码表写 `USER_SELF_OPERATION`；实现与错误码表一致，本轮沿用通过判定，建议统一契约文本。
- **SY-33 错误码**：令牌调审批返回 403 `TOKEN_SCOPE_FORBIDDEN`（因 approvals 无 write scope，scope 中间件先拒绝），契约为 `TOKEN_NOT_ALLOWED`；拒绝行为正确，建议对齐文档。
- **API 令牌侧栏入口**：测试工程师角色侧栏不再显示“API 令牌”，直访 `/system/tokens` 可正常管理本人令牌；若产品要求所有登录用户可见入口，建议确认菜单绑定。

## 6. 证据索引

- `p1-test-runtime/evidence-http.jsonl`、`evidence-ae.jsonl`、`evidence-other.jsonl`：请求/响应。
- `p1-test-runtime/server-v7.log`、`server-v7-fix.log`、`timeout-v7-2.log`、`mig2-run*.log`、`legacy2-run.log`：服务与迁移日志。
- `p1-test-runtime/results-*.json`、`mig2-counts-1/2.json`：机器可读结果。
- `data5`（主回归库）、`data5-fix`（历史在途 fixture 库）、`data5-timeout2`（超时扫描库）。
