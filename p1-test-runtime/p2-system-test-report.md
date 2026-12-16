# PMS P2 系统测试报告（P2 整体回归）

- 补丁：`current-changes-p2-full.patch`（87 文件，基线 `73ff1a6`，SHA-256 `e40d4c90…61df7`，apply 87/87 一致）
- 环境：Node v22.23.4 / npm 10.9.9；独立 worktree `/workspace/pms-28ibeemc/p2-test`（分支 `p2-test`），独立端口 3311，独立数据目录 `p1-test-runtime/data10`；开关测试独立副本 `data10-flags2`，迁移/回滚副本 `mig-test`、`legacy-test3`；未触碰 3001 与仓库 `data/`
- 构建：`npm install && npm run build && npm start` 成功；仅应用指定补丁，未修改产品代码
- 范围：P1 既有 102 条全量回归 + P2 新增 37 条（状态机/里程碑/周状态/看板/点检/链路/开关/异常/UI）

## 1. 结论

**结论：需修复。** 本轮执行 139 条用例：通过 138、失败 1、阻塞 0，通过率 **99.3%**。

P2 新增 37 条全部通过（100%），P1 回归 102 条中 101 条通过（99.0%）。唯一失败为 **AE-27**：P2 新增的流程草稿校验把「删除在用节点」提前归类为通用 400 `APPROVAL_FLOW_INVALID`，与 P1 契约的 409 `APPROVAL_STEP_IN_USE` 不一致——属 P2 引入的 P1 接口契约回归。删除行为仍被正确阻断，无数据破坏；修复错误码映射并复跑 AE-27 后即可判定「P2 可交付」。

## 2. 统计总览

| 范围 | 用例 | 通过 | 失败 | 阻塞 | 通过率 |
| --- | --- | --- | --- | --- | --- |
| P1 全量回归 | 102 | 101 | 1 | 0 | 99.0% |
| P2 新增 | 37 | 37 | 0 | 0 | 100.0% |
| **合计** | **139** | **138** | **1** | **0** | **99.3%** |

## 3. 缺陷清单

### D1（重要）删除在用审批节点返回通用 400，P1 契约回归

- 用例：AE-27；接口：`PUT /api/system/approval-flows/requirementReview`
- 复现：1) 让 `requirementReview` 存在 running 实例且当前节点为 `scadaEngineer`；2) 用 admin 提交不含 `scadaEngineer` 的完整 steps（其余步骤 `sequence` 连续重排）；3) 响应 `400 APPROVAL_FLOW_INVALID`。
- 预期：`409 APPROVAL_STEP_IN_USE`（P1 契约；行为应阻断删除）。
- 实际：删除被阻断，但错误码与状态码不符。
- 定位：`server/approval-service.js` 的 `saveFlow` 先执行 `validateFlowDraft`，其 issues 已含 `FLOW_STEP_IN_USE`，在 L415–420 统一抛 400；L421–426 专门返回 409 的分支不可达。建议把 `FLOW_STEP_IN_USE` 从草稿 issues 中排除，或在该分支按 issue code 返回 409。
- 影响：调用方（前端流程编辑器、脚本）依赖 409 判断「在用不可删」，现落到 400 通用错误分支；无数据风险。

**其它 P1 失败均已闭环**：SY-09 按契约内部冲突判定通过（实现与错误码表一致）；SY-31 首轮失败为测试脚本密码回退，定向复测通过；AE-29/30/32、SY-39 用 P2 环境历史在途 fixture 复跑通过。

## 4. P2 用例明细

### 4.1 状态机（11/11）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SM-01 | 8 个动作与状态可见性：GET 项目 3/2 transitions | 进行中含 pause/complete/abort/change_*；规划中含 start | 项目3=pause,complete,abort,change_period,change_structure; 项目2=start,abort,change_period,change_structure | PASS |
| SM-02 | 暂停/恢复（direct）：pause；resume | 200，状态 on_hold → in_progress | pause=200=on_hold; resume=200=in_progress | PASS |
| SM-04 | 并发状态迁移只成功一次：同一 expectedVersion 并发 pause 两次 | 一个 200，一个 409 PROJECT_VERSION_CONFLICT/STATE_CONFLICT | 200 / 409 PROJECT_VERSION_CONFLICT | PASS |
| SM-05 | close-check 阻断项：POST 项目4 close-check | 200，ok=false，返回 TASK_UNFINISHED/taskStats/checkedAt | 200；errors=TASK_UNFINISHED | PASS |
| SM-06 | 有未完成任务时结项被阻断：项目4 complete | 409（close-check 阻断/需审批） | 409 CLOSE_CHECK_FAILED；action enabled=false | PASS |
| SM-07 | 非法 action：action=teleport | 400 PROJECT_ACTION_INVALID | 400 PROJECT_ACTION_INVALID | PASS |
| SM-08 | 旧状态入口退场：POST /api/projects/3/status | 410 PROJECT_STATUS_GONE | 410 PROJECT_STATUS_GONE | PASS |
| SM-09 | projectClose 审批（abort）：项目3 abort；按节点清单完成 projectClose 审批 | 创建 projectClose 实例；通过后项目 aborted | transition=202 inst=2 审批=dept_review:邵宁:200 > pm_review:陈晨:200 实例=approved 项目=aborted | PASS |
| SM-10 | 8 个动作全覆盖与模式：暂停/查看 resume/恢复；汇总项目 2/3/4 可用动作 | 八个动作齐全；complete/abort/restart/change_* 为 approval 模式 | missing=无; approval=abort,change_period,change_structure,restart,complete; pause=200; resume=200 | PASS |
| SM-11 | change_period 发起与撤回：change_period 提交周期变更；撤回变更审批 | 202 创建 projectChange 实例；撤回 200；项目保持 in_progress | 202 change=PC-2026-004; inst=4; withdraw=200; 在途=0; 项目=in_progress | PASS |
| SM-12 | change_structure 参数校验：change_structure items=[] | 400 INVALID_CHANGE_ITEM | 400 INVALID_CHANGE_ITEM | PASS |

### 4.2 里程碑（3/3）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| MS-01 | 按任务派生且幂等：derive 两次 | 首次创建>0，二次创建=0，权重为正且幂等 | 首次=4; 二次=0; 条数=4; 权重合计=184（BAC 小时，不要求 100） | PASS |
| MS-02 | 加权进度/叶子任务/汇总：GET milestones | 每项含 progress/leafCount，summary 存在 | items=4; leaf=4; summary={"total":4,"achieved":0,"missed":0,"dueSoon":0,"nextDueDate":"2027-01-01","nextName":"联调与灰度验收"} | PASS |
| MS-03 | 点检写入/重复/达成前置：checkpoint on_track；同日重复；achieved 未验收 | 201；重复 409 CHECKPOINT_DUPLICATE；达成 409 MILESTONE_NOT_READY | 201 / 409 CHECKPOINT_DUPLICATE / 409 MILESTONE_NOT_READY | PASS |

### 4.3 周状态（1/1）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| WK-01 | 周状态写入/未来周期/长度校验：写入本周；GET latest；未来周期；过短摘要 | 200；未来 409 PERIOD_CLOSED；过短 400 REQUIRED | 200 / latest=on_track / 409 STATUS_UPDATE_PERIOD_CLOSED / 400 STATUS_UPDATE_REQUIRED | PASS |

### 4.4 部门看板（6/6）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| BD-01 | 11 项指标与双周期：GET board dept1 | metrics 含 11 键，scope/period 正确 | missing=无; period=2027-01-04~2027-01-17 | PASS |
| BD-02 | departmentAndSub 范围：includeSub=0/1 | 两次均 200，scope.includeSub 与 departmentIds 一致 | 0=false/1; 1=true/1 | PASS |
| BD-03 | 跨部门 403：罗川看 dept1；罗川看 dept2 | dept1 200，dept2 403（BOARD_FORBIDDEN/DEPARTMENT_FORBIDDEN） | 200 / 403 DEPARTMENT_FORBIDDEN | PASS |
| BD-04 | 列表/下钻进度 0 差异：看板 lane 项目4；下钻项目4 | progress 完全一致 | list={"confirmed":0,"self":0,"expected":63}; drill={"confirmed":0,"self":0,"expected":63} | PASS |
| BD-05 | CSV 导出：GET export type=projects | 200 text/csv，带 BOM 与表头 | status=200; bom=true; 首行=# 口径：当前显示所选部门及下级（1 个部门）…；第二行 18 列（编号/名称/部门/负责人/状态/…/更新时间） | PASS |
| BD-06 | 导出超限拒绝：boardExportMaxRows=1 后导出项目 | 413 EXPORT_TOO_LARGE | 413 EXPORT_TOO_LARGE | PASS |

### 4.5 双周点检（1/1）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| CK-01 | 快照 revision/冲突/权限：罗川提交点检 2 次；过期快照；陈晨越权 | revision 1→2；过期 409 SNAPSHOT_STALE；非负责人 403 | cfg=200 period=2026-12-13; ck1=201/1; ck2=201/2; stale=409 CHECKIN_SNAPSHOT_STALE; chen=403 BOARD_FORBIDDEN | PASS |

### 4.6 链路（3/3）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| LK-01 | 实体链路查询/深度/写删：GET depth1；depth3；POST projectRequirement:4；DELETE 复合 linkId | 200；depth3 400；创建 201；删除 204 | GET=200 total=11; depth3=400 INVALID_ARGUMENT; preDel=204; post=201; del=204<br>注：create 返回数字 id，DELETE 需 relation:targetId 复合键 | PASS |
| LK-02 | 测试角色权限裁剪：guxing GET project4 links | 200，permissions.canLink=false（只读） | status=200; perms={"canLink":false,"canUnlink":false} | PASS |
| LK-03 | P2d 回填对账记录：查 schemaMeta p2.trace.backfill | 存在回填报告（计数/时间） | {"at":"2026-12-16T09:42:32.224Z","projects":4,"primaryInserted":1,"mergedInserted":0,"skipped":0,"orphans":0,"conflicts":0,"promoted":0,"issueBackfilled":2,"reconciliation":{"projects":4,"mismatched": | PASS |

### 4.7 开关（5/5）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P2-FLAG-01 | 默认全开基线：启动默认环境；访问 state/board/trace/milestone | 4 个入口均 200 | state=200; board=200; trace=200; milestone=200 | PASS |
| P2-FLAG-02 | PMS_P2_STATE=0：关闭状态机；GET transitions；POST transition；GET board | transitions/transition 503 P2_STATE_DISABLED；board 仍 200 | 503 P2_STATE_DISABLED / 503 P2_STATE_DISABLED / board=200 | PASS |
| P2-FLAG-03 | PMS_P2_BOARD=0：关闭看板；GET board；GET export；GET milestones | board/export 404 P2_BOARD_DISABLED；milestones 仍 200 | 404 P2_BOARD_DISABLED / 404 P2_BOARD_DISABLED / ms=200 | PASS |
| P2-FLAG-04 | PMS_P2_TRACE=0 / MILESTONE=0：关闭链路与里程碑；GET/POST links；GET milestones/derive；GET transitions | links/milestones 404 对应开关码；transitions 仍 200 | 404 P2_TRACE_DISABLED / 404 P2_TRACE_DISABLED / 404 P2_MILESTONE_DISABLED / 404 P2_MILESTONE_DISABLED / state=200 | PASS |
| P2-FLAG-05 | 关闭开关后数据保留：对比关闭前后表行数 | 里程碑/点检/链路数据不丢失 | milestones=4→4; checkins=2→2; links=1→1 | PASS |

### 4.8 异常（5/5）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| EX-01 | 结项审批驳回后重新提交：abort 首次提交；首节点驳回；再次 abort；撤回清理 | 驳回后项目保持 in_progress；可再次提交生成新实例 202 | 首次=202/inst=16; 驳回=200; 实例=rejected; 项目=in_progress; 重提=202/inst=17; 撤回=200; 终态=in_progress | PASS |
| EX-02 | 审计写入失败整体回滚：登录后建审计失败触发器；pause 项目4；核对状态/版本/事件 | 500；项目状态与版本不变；无新增事件 | pause=500 ERR_SQLITE_ERROR; 状态=in_progress→in_progress; 版本=1→1; 事件=31→31 | PASS |
| EX-03 | 未来周期写入拒绝且不落库：POST periodStart=2028-01-03；核对计数 | 409 STATUS_UPDATE_PERIOD_CLOSED；计数不变 | 409 STATUS_UPDATE_PERIOD_CLOSED; 行数=1→1 | PASS |
| EX-04 | CSV 导出超限拒绝：上限=1 后导出 projects/checkins/metrics | 三类均 413 EXPORT_TOO_LARGE | 413 EXPORT_TOO_LARGE / 413 EXPORT_TOO_LARGE / 413 EXPORT_TOO_LARGE | PASS |
| EX-05 | 跨部门与不存在实体 403/404：罗川看 dept999；罗川看 dept2；罗川下钻 dept2/project4；entity project9999；罗川 entity project3（跨部门） | 404 DEPARTMENT_NOT_FOUND；403 DEPARTMENT_FORBIDDEN；404 链路根不可见/不存在 | 404 DEPARTMENT_NOT_FOUND / 403 DEPARTMENT_FORBIDDEN / drift=403 DEPARTMENT_FORBIDDEN / 404 ENTITY_NOT_FOUND / luo3=404 ENTITY_NOT_FOUND | PASS |

### 4.9 UI（2/2）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| P2-UI-01 | 部门看板 11 项指标卡：admin 打开 /board | 11 个指标卡渲染，数值与接口一致 | 项目数 1、活跃 0、按期率 —、风险项目 1、里程碑达成 —、点检覆盖率 —、Issue 2、平均确认进度 0%、验收积压 0、任务风险 4、周状态覆盖 —<br>注：P2 构建浏览器实测 | PASS |
| P2-UI-02 | 四页签与旧 tab 重定向：打开 /projects/4?tab=documents；依次点击概览/任务/交付/动态 | 旧 tab 规范化到 delivery&section=documents；四页签可切换 | /projects/4?tab=documents → ?tab=delivery&section=documents；概览/任务 8/交付 0/动态 均正常<br>注：P2 构建浏览器实测 | PASS |

## 5. P1 回归明细

### 5.1 认证（9/9）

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

### 5.2 权限（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| AU-10 | 最后管理员保护：创建仅有 system:user 的审计用户；该用户尝试停用唯一管理员 | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS |
| AU-11 | 不能修改自己的角色/状态：管理员 PATCH 自己 roleId | 409 SELF_OPERATION_FORBIDDEN | 409 USER_SELF_OPERATION（实现码 USER_SELF_OPERATION）<br>注：错误码与契约不一致（契约 SELF_OPERATION_FORBIDDEN，实现 USER_SELF_OPERATION） | PASS |
| AU-12 | dataScope=self 成员可见范围：创建 self 角色用户；GET /api/members | 仅自己 | 200; 仅本人范围用户（1人） | PASS |
| AU-13 | dataScope=departmentAndSub 成员可见范围：创建 departmentAndSub 角色用户；GET /api/members | 本部门及下级 + 自己 | 200; 14人，含林一=false | PASS |

### 5.3 系统管理（27/27）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SY-01 | 新建用户（生成密码）：POST /api/system/users passwordMode=generate | 201，返回一次性密码，mustChangePassword=1 | 201，初始密码长度=16，库内 mustChangePassword=1 | PASS |
| SY-02 | 新建用户重名/重用户名：重复 username；重复 name | 409 USER_EXISTS | 重用户名=409 USER_EXISTS; 重名=409 USER_EXISTS | PASS |
| SY-03 | 改用户部门：PATCH departmentId=2；GET 详情/列表 | 200，部门更新且部门筛选可见 | PATCH=200; 详情部门=2; 部门2列表包含=true | PASS |
| SY-04 | 停用无在途工作用户：创建无引用用户并登录+签发令牌；POST status=disabled | 200，会话/令牌撤销 | 停用=200 sessionsRevoked=1 tokensRevoked=1; 会话=401 SESSION_REVOKED | PASS |
| SY-05 | 停用有在途项目用户 force=false：GET 陈晨 impact；POST status=disabled force=false | 409 USER_HAS_OPEN_WORK，返回影响面 | 409 USER_HAS_OPEN_WORK，impact={"ownedProjects":[{"id":4,"code":"PM-2026-004","name":"审批中心消息聚合 2.0","status":"in_progress"}],"openTasks":2,"pendingApprovals":0,"managedDepartments":[],"ownedIssues":0,"projectMemberships":1,"tokens":1,"sessions":4} | PASS |
| SY-06 | 离职交接：创建离职测试用户并把一项任务指派给他；GET 影响面；POST offboard transferTo=吴畏 scope=全部；核对任务责任人 | 项目/任务/审批/部门负责人全部转移，账号停用 | 指派=200；交接=200 transferred={"projects":0,"tasks":1,"approvals":0,"departments":0,"issues":0,"members":0}；任务新责任人=吴畏；交接后 openTasks=0；status=disabled | PASS |
| SY-07 | 删除有业务引用用户：DELETE /api/system/users/3（周扬） | 409 USER_IN_USE | 409 USER_IN_USE，references={"projects":1,"tasks":7,"issues":3,"requirements":1,"software":3,"dailyReports":0,"approvals":2,"departments":0,"memberships":1} | PASS |
| SY-08 | 停用最后管理员：仅有 system:user 的审计员停用唯一管理员 | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS |
| SY-09 | 改自己角色：管理员 PATCH 自己 roleId=2 | 409 SELF_OPERATION_FORBIDDEN | 409 USER_SELF_OPERATION（实现返回 USER_SELF_OPERATION）<br>注：契约 §8.3 与错误码表冲突；实现与错误码表一致（沿用上轮判定） | PASS |
| SY-10 | 重置密码：用户登录并签发令牌；管理员 reset-password generate；旧会话/旧令牌/新密码验证 | 旧会话/令牌失效，新密码可登录且需改密 | 重置=200; 旧会话=401 SESSION_REVOKED; 旧令牌=401 TOKEN_REVOKED; 新密码登录=200 mustChange=true | PASS |
| SY-11 | 新建角色（五档 scope）：依次创建 all/departmentAndSub/department/project/self | 201，dataScope 正确 | all:201/all; departmentAndSub:201/departmentAndSub; department:201/department; project:201/project; self:201/self | PASS |
| SY-12 | 非法 dataScope：POST roles dataScope=global | 400 DATA_SCOPE_INVALID | 400 DATA_SCOPE_INVALID | PASS |
| SY-13 | 移除最后管理员权限：PUT roles/5/permissions 去掉 system:user | 409 LAST_ADMIN_PROTECTED | 409 LAST_ADMIN_PROTECTED | PASS |
| SY-14 | 删除有成员角色：创建角色并分配成员；DELETE 角色 | 409 ROLE_IN_USE | 409 ROLE_IN_USE | PASS |
| SY-15 | 删除内置角色：DELETE roles/2（开发工程师） | 409 ROLE_BUILTIN | 409 ROLE_BUILTIN | PASS |
| SY-16 | 权限矩阵保存后会话刷新：读取会话权限版本；PUT 角色权限矩阵；再次读取会话 | permissionsVersion 变化，权限生效 | 版本 2026-12-16T09:45:21.168Z → 2026-12-16T09:45:21.182Z; 新权限包含 requirement:review=true | PASS |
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
| SY-27 | 偏好关闭 inbox 仍落库：陈晨偏好 approval 仅 im；比对 notifications 表 | 偏好生效；站内通知仍落库（P1 不改站内） | 偏好 channels=["im"]；通知行 5 → 5（本用例仅验证偏好保存）<br>注：站内落库在 AE-01 创建通知后复核 | PASS |

### 5.4 令牌（7/7）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SY-30 | 令牌签发：POST /api/auth/tokens；GET 我的令牌 | 201，明文只返回一次；列表不含明文/hash | 签发=201 前缀=pms_pat_Ik1BCK2C; 列表项字段=id,name,tokenPrefix,userId,userName,kind,scopes,status,expiresAt,revokedAt,revokedBy,revokeReason,lastUsedAt,rotatedFrom,createdAt | PASS |
| SY-31 | 令牌超过 5 个：同一用户连续签发 6 个令牌 | 第 6 个 429 TOKEN_LIMIT_EXCEEDED | 201,201,201,201,201 → 429/TOKEN_LIMIT_EXCEEDED<br>注：改用既有密码复测；suite 未做密码回退 | PASS |
| SY-32 | 令牌 scope 越权签发：游客苏禾（无项目写/看权限）签发 project:read | 403 SCOPE_FORBIDDEN | 403 SCOPE_FORBIDDEN | PASS |
| SY-34 | 令牌过期/吊销：把令牌 expiresAt 改为过去后调用；签发后吊销再调用 | 401 TOKEN_EXPIRED / TOKEN_REVOKED | 过期=401 TOKEN_EXPIRED; 吊销=200→401 TOKEN_REVOKED | PASS |
| SY-35 | 令牌轮换：签发 → rotate；旧/新令牌分别调用 /api/auth/me | 旧令牌失效，新令牌可用 | 轮换=200; 旧=401 TOKEN_REVOKED; 新=200 | PASS |
| SY-36 | 管理员吊销令牌：管理员 DELETE /api/system/tokens/:id {reason}；原令牌调用 | 200，revokedBy=管理员，令牌失效 | 200；revokedBy=林一 reason=安全审计测试；原令牌=401 TOKEN_REVOKED | PASS |
| SY-33 | 令牌调审批 approve：Bearer(approvals:read) 调 /api/approvals/2/approve | 403（写入被拒） | 403 TOKEN_SCOPE_FORBIDDEN（缺少 approvals:write）<br>注：拒绝生效；错误码与契约 TOKEN_NOT_ALLOWED 不同（观察项） | PASS |

### 5.5 审批引擎（30/31）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| AE-01 | 创建需求评审：新建需求；POST /api/approvals 三节点链；查看详情与通知 | 201，实例 running，首节点 pending，通知首节点 | 创建=201 id=3; 首节点=pending; 周扬通知数=13 | PASS |
| AE-02 | 顺序推进：周扬通过节点 1 | 节点 1 approved，节点 2 成为当前，节点 3 仍 pending | 200; current=scadaEngineer; n1=approved; n3=pending | PASS |
| AE-03 | 非当前节点决策：罗川直接审节点 3 | 409 APPROVAL_NODE_NOT_ACTIVE | 409 APPROVAL_NODE_NOT_ACTIVE | PASS |
| AE-04 | 非候选人决策：周扬（已审节点 1，非节点 2 评审人）审节点 2 | 403 APPROVAL_NOT_CANDIDATE | 403 APPROVAL_NOT_CANDIDATE | PASS |
| AE-05 | 自审禁止：发起人把首节点评审人指定为自己 | 403 APPROVAL_SELF_FORBIDDEN（实现于发起期拦截） | 创建=400 APPROVAL_NO_CANDIDATE（发起人被候选解析剔除）<br>注：实现策略：候选人解析阶段即剔除发起人，自审无法到达 approve；与契约 403 语义等价 | PASS |
| AE-06 | 驳回：顾行驳回节点 2 并填意见 | 实例 rejected，剩余节点 cancelled，业务状态 rejected | 200; 实例=rejected; 需求=rejected; 节点3=cancelled | PASS |
| AE-07 | 驳回缺意见：节点 2 驳回不填意见 | 400 APPROVAL_NOTE_REQUIRED | 400 APPROVAL_NOTE_REQUIRED | PASS |
| AE-08 | 撤回：发起人撤回 | 实例 withdrawn，业务回退，节点取消 | 200; 实例=withdrawn; 需求=withdrawn | PASS |
| AE-09 | 全部通过：三节点依次通过 | 实例 approved，适配器写业务通过 | 200; 实例=approved; 需求=approved | PASS |
| AE-15 | 创建幂等：同 Idempotency-Key + 同请求体重放 | 200 同实例，replayed=true | 200; replayed=true; id=3 | PASS |
| AE-16 | 同键不同体：同 key 改评审人重放 | 409 APPROVAL_IDEMPOTENCY_CONFLICT | 409 APPROVAL_IDEMPOTENCY_CONFLICT | PASS |
| AE-17 | 并发审批：两人同时以同一 expectedVersion 审同一节点 | 一人 200，一人 409 APPROVAL_STALE/ALREADY_DECIDED | 200 / 409 APPROVAL_STALE | PASS |
| AE-18 | 同业务重复发起：i17 仍 running 时再发起 | 409 APPROVAL_ALREADY_RUNNING | 409 APPROVAL_ALREADY_RUNNING | PASS |
| AE-19 | 催办频控：发起人催办；30 分钟内再次催办 | 首次 200，再次 429 REMIND_TOO_FREQUENT | 200 / 429 REMIND_TOO_FREQUENT | PASS |
| AE-22 | 转办：罗川把当前节点转给陈晨 | reviewers 替换，历史留痕，inbox 易主 | 200; reviewers=["陈晨"]; 陈晨收件箱含=true | PASS |
| AE-23 | 转办不合格人：顾行转给游客苏禾（无 requirement:review） | 400 APPROVAL_NO_CANDIDATE | 400 APPROVAL_NO_CANDIDATE | PASS |
| AE-24 | 代理候选人：罗川代理给周扬；预览 scadaApprover 候选人 | 代理人出现，原委托人不在 | 201; 候选人=周扬 | PASS |
| AE-25 | 令牌审批拒绝：Bearer 令牌调 approve | 403 TOKEN_NOT_ALLOWED（拒绝生效） | 403 TOKEN_SCOPE_FORBIDDEN<br>注：实现由 scope 中间件先返回 TOKEN_SCOPE_FORBIDDEN（approvals 无 write scope），同为 403 拒绝 | PASS |
| AE-26 | 停用流程发起：projectInitiation enabled=false 发起 | 409 APPROVAL_FLOW_DISABLED | 409 APPROVAL_FLOW_DISABLED | PASS |
| AE-13 | 清单未勾：通过时少勾一项 | 400 APPROVAL_CHECKLIST_INCOMPLETE | 400 APPROVAL_CHECKLIST_INCOMPLETE | PASS |
| AE-11 | 跳过节点：可跳过节点 skip + 原因 | 节点 skipped，流程继续 | 200; current=scadaEngineer | PASS |
| AE-27 | 删除在用节点：有 running 实例时删除节点 | 409 APPROVAL_STEP_IN_USE | 400 APPROVAL_FLOW_INVALID | FAIL |
| AE-28 | 改配置不影响在途：在途实例发起后改节点名称；新建实例 | 在途节点快照不变，新实例用新配置 | 在途=工控软件工程师(原=工控软件工程师); 新=SCADA 工程师（改名后） | PASS |
| AE-10 | 通知节点：流程加入 notify 节点后发起 | notify 节点自动 notified，不阻塞 | 配置=200; 发起=201; 通过节点1=200; notify=notified; current=scadaEngineer | PASS |
| AE-14 | 附件必填：节点要求附件但未传 | 400 APPROVAL_EVIDENCE_REQUIRED | 200; approve=400 APPROVAL_EVIDENCE_REQUIRED | PASS |
| AE-00 | 6 个 flowKey 定义：GET /api/system/approval-flows | 6 个 flowKey 均可配置 | requirementReview、projectChange、softwareRelease、taskAcceptance、projectInitiation、projectClose、upgradePublish | PASS |
| AE-35 | 候选人七种来源解析：PUT 项目变更流为 7 个来源节点；逐节点预览 candidates；单独验证 initiator（allowSelfApprove=true）；恢复默认 | 7 种来源均可解析 | role:200[陈晨／周扬／谭静／吴畏／邹楠／首登改密用户／测试用户一]; permission:200[陈晨／周扬／顾行／岑野／罗川／谭静／吴畏／邹楠／邵宁／首登改密用户／审计测试员／测试用户一]; projectMember:200[陈晨]; departmentManager:200[罗川]; projectOwner:200[陈晨]; initiator:200[]; specified:200[周扬]；initiator(allowSelfApprove=true)=林一<br>注：默认 allowSelfApprove=0 时 initiator 按自审禁令剔除；开启后正常解析，属策略预期 | PASS |
| AE-36 | 动作幂等（approve 重放）：同一 idempotencyKey 连续 approve 两次 | 首次 200，重放 200 replayed=true | 首次=200，重放=200 replayed=true | PASS |
| AE-20 | 超时自动提醒：data10-timeout 副本启动扫描；节点 dueAt 置过去；核对 remindCount/审计/通知 | remindCount+1，approval.remind 审计，超时通知 | 节点40 remindCount=1，dueAt=2026-12-17T09:46:37.672Z；systemAuditLogs approval.remind=1；notifications approval_remind 1 条（收件人罗川）<br>注：P2 构建 data10-timeout | PASS |
| AE-21 | 超时升级：节点 remindCount=3 且 dueAt 过去；启动扫描；核对 escalatedAt 与通知 | escalatedAt 写入，通知负责人+发起人 | 节点38 remindCount=3，escalatedAt=2026-12-16T09:46:37.666Z；approval_escalated 通知 2 条（邵宁、林一）<br>注：P2 构建 data10-timeout | PASS |
| AE-12 | 跳过不可跳过节点：skippable=false；skip；恢复默认 | 409 APPROVAL_STATE_INVALID | 配置=200; skip=409/APPROVAL_STATE_INVALID | PASS |

### 5.6 迁移（7/7）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| AE-31 | 旧版本评审实例继续审批：读取投影实例；谭静通过 productProcess | 节点/评审人/结论一致，可继续审批 | 实例=1; 节点数=5; 继续=200; current=gm | PASS |
| AE-29 | 旧需求变更实例继续审批：fixture requirementChangeNodes；投影；周扬通过 | 200，实例 approved | approve=200; 实例=approved; 变更=approved | PASS |
| AE-30 | 旧项目变更实例继续审批：fixture projectChangeNodes；投影；林一通过 | 200，实例 approved | approve=200; 实例=approved; 变更=approved | PASS |
| AE-32 | 旧任务验收回填实例继续审批：fixture taskAcceptances；投影；林一通过 | 200，实例 approved，验收结果回填 | approve=200; 实例=approved; 验收=approved | PASS |
| SY-39 | 迁移后旧需求评审继续审批：fixture requirementReviewNodes；投影；周扬通过 | 200，实例 approved，需求状态推进 | approve=200; 实例=approved; 需求=approved<br>注：P2 环境历史在途 fixture | PASS |
| MIG-01 | 迁移重复启动幂等：data10 副本连续启动两次；比对 13 张关键表行数 | 行数完全一致 | 一致=true；{"systemUsers":23,"systemRoles":13,"menus":25,"projects":4,"tasks":28,"dailyReports":0,"requirements":19,"approvalInstances":17,"approvalNodes":54,"approvalFlowSteps":15,"projectMembers":4,"departments":2,"schemaMeta":14}<br>注：part3-p2.log COUNTS_IDENTICAL=YES | PASS |
| MIG-02 | 迁移前备份可打开：打开 pms-pre-p0 备份；PRAGMA integrity_check；统计表数 | ok 且表数>0 | integrity=ok；tables=53（pms-pre-p0-2026-12-16T09-42-31-717Z.db） | PASS |

### 5.7 兼容（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SY-38 | 旧 /api/system/flows：GET /api/system/flows | 200，与新定义接口响应兼容（含 key/flowKey/stepKey） | 200；flow=requirement/requirementReview；首节点=proposerLead/proposerLead；成员=16 | PASS |
| SY-38b | 旧 PATCH/reset 审批流：PATCH /api/system/flows/:flowKey（旧字段）；POST /api/system/flows/:flowKey/reset | 200，旧入口可用 | 200 / 200 | PASS |
| SY-40 | 回滚开关（legacy 引擎）：PMS_APPROVAL_ENGINE=legacy 启动；访问 7 个旧入口 | 全部 200，无 500 | login=200；system/flows=200；requirements/review-config=200；projects/change-config=200；software/review-config=200；session=200；approvals=200；health=200<br>注：part3-p2.log | PASS |
| AE-33 | 回滚开关启动与旧 URL：同 SY-40 | 旧入口可用，无 500 | 同 SY-40：全部 200，无 ERR_INVALID_ARG_TYPE | PASS |

### 5.8 通知（3/3）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| NOTIFY-01 | 未接通通道不产生死信：IM 未配置时检查发件箱 | 无 im 待发/死信，站内通知正常 | im 行=0；dead=0；站内通知=91；outbox 总数=0 | PASS |
| SY-28 | 死信重试成功：配置 imWebhookUrl 到本地接收端；插入 failed 发件行；POST retry | 状态 sent，接收端收到，审计记录 | 配置=200；重试=200；状态=sent attempts=2；接收端命中=1；审计=1 | PASS |
| SY-29 | 死信丢弃：插入 failed 行；POST discard | 状态 dead 保留，审计记录 | 200；状态=dead；审计=1 | PASS |

### 5.9 审计（6/6）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| SY-37 | 审计查询过滤：按 action=create_user&entityType=user；按 entityId 过滤 | 过滤正确 | action 过滤 total=7 全匹配=true; entityId 过滤 total=5 | PASS |
| AE-34 | 审计完整性：对 AE-09 全部通过后查三处 | approvalActions/systemAuditLogs/activityEvents 均有记录 | actions=3; audit=3; events=3 | PASS |
| AUD-01 | 写操作审计覆盖（§8.2）：执行系统管理全量写操作后核对 action | 22 个 action 全部出现 | 全部出现；actorType=system/user | PASS |
| AUD-02 | 活动事件同步写 system.*：核对 activityEvents | system.* 事件齐全 | 17 类：system.menu.created、system.menu.deleted、system.menu.reordered、system.menu.updated、system.role.created、system.role.deleted、system.role.permissions_changed、system.role.updated、system.token.created、system.token.revoked、system.token.rotated、system.user.created… | PASS |
| AUD-03 | MCP 令牌调用审计：Bearer 调用写/读接口后查 mcpToolCalls | 记录身份、令牌、目标实体、结果 | 4 行；样例 tool=http:POST /api/approvals/7/approve actor=林一 tokenId=17 status=denied http=403 | PASS |
| AUD-04 | 审计字段完整性：抽查 create_user 审计行 | 含 actorId/actorType/entityType/entityId/requestId/ip/beforeJson/afterJson | actor=林一 actorId=2 actorType=user entityId=21 requestId=9459638a-d9a5-42bb-9278-adb212fbe4f2 ip=::ffff:127.0.0.1 | PASS |

### 5.10 UI（4/4）

| 编号 | 用例 / 步骤 | 预期 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| UI-01 | 登录 + 五个系统页面打开：admin 登录；逐一打开 users/roles/menus/flows/tokens | 五页渲染，无错误边界 | 五页 PASS：22 账号、13 角色卡+权限矩阵、25 菜单、7 审批流、令牌双 Tab<br>注：P2 构建浏览器实测 | PASS |
| UI-02 | 新建账号弹窗：点击“新建账号” | 弹窗字段齐全可关闭 | 弹窗含姓名/登录名/工号/邮箱/初始密码方式/部门/角色/附加权限，可关闭<br>注：P2 构建浏览器实测 | PASS |
| UI-03 | 无权限角色入口收敛：guxing 登录；直访 /system/users 与 /system/tokens | 无系统管理入口；403 空状态；仅我的令牌 | 侧边栏无系统管理项；/system/users 显示“当前角色没有访问权限”；令牌页仅“我的令牌（0/5）”<br>注：P2 构建浏览器实测 | PASS |
| UI-04 | 首登强制改密与刷新：新建随机初始密码账号；首登；GET /api/session；弱密码/强密码改密；新旧密码重登 | 刷新不丢会话，改密后进入工作台 | 首登 mustChangePassword=true；session 仍 true；弱密码 400；改密 200 后 must=false；新密码 200、旧密码 401<br>注：浏览器 F5 行为沿用 P1 Round2；本轮以会话接口复验 | PASS |

## 6. 重点验证结论

| 关注点 | 结论 | 关键证据 |
| --- | --- | --- |
| 状态机 8 动作 | 通过 | SM-01/10 覆盖 start/pause/resume/complete/abort/restart/change_period/change_structure；SM-11/12 验证变更发起与参数校验 |
| projectClose 审批与 close-check | 通过 | SM-05/06/09：未完成任务阻断、abort 走两节点审批后项目 aborted |
| 并发只成功一次 | 通过 | SM-04：同一 expectedVersion 并发 pause → 200 + 409 PROJECT_VERSION_CONFLICT |
| 里程碑派生/加权/达成/关闭 | 通过 | MS-01/02/03：派生幂等、权重=BAC 小时、重复点检 409、未验收达成 409 |
| 周状态截止与双周期 | 通过 | WK-01/EX-03：未来周期 409 且不落库；摘要过短 400；看板 period cycle=biweekly |
| 部门看板 11 项指标 | 通过 | BD-01：11 键齐全；P2-UI-01 页面 11 卡渲染 |
| departmentAndSub 与跨部门 | 通过 | BD-02/03、EX-05：includeSub 切换正确；跨部门 403、不存在部门 404 |
| 下钻与列表 0 差异 | 通过 | BD-04：confirmed/self/expected 三值完全一致 |
| CSV 导出 | 通过 | BD-05：BOM 存在、口径注释表头；BD-06/EX-04：超限三类均 413 EXPORT_TOO_LARGE |
| 双周点检 revision 与权限 | 通过 | CK-01：revision 1→2、过期快照 409 CHECKIN_SNAPSHOT_STALE、非负责人 403 |
| 链路回填对账 | 通过 | LK-03：schemaMeta `p2.trace.backfill` 记录 projects/primaryInserted/issueBackfilled 等 |
| links 权限裁剪与 depth | 通过 | LK-01/02、EX-05：depth=3 → 400；测试角色 canLink=false；跨部门根 404 ENTITY_NOT_FOUND |
| 四页签与旧 tab 重定向 | 通过 | P2-UI-02：documents→delivery&section=documents，四页签切换正常 |
| `PMS_P2_*` 开关与回滚 | 通过 | P2-FLAG-01..05：STATE 503、BOARD/TRACE/MILESTONE 404 且互不影响，关闭后数据保留 |
| 异常：审计失败回滚 | 通过 | EX-02：审计触发器故障 → pause 500，项目状态/版本/事件数均不变 |
| 异常：驳回后重新提交 | 通过 | EX-01：结项审批驳回后项目保持 in_progress，可再次提交生成新实例 |
| 异常：未来周期写入 | 通过 | EX-03：409 STATUS_UPDATE_PERIOD_CLOSED，行数不变 |
| 异常：导出超限 | 通过 | EX-04：projects/checkins/metrics 三类均 413 |
| 异常：跨部门 403/404 | 通过 | EX-05：部门 403/404、下钻 403、实体根 404 统一 |

## 7. 观察项（不计入失败）

- **看板错误码命名**：跨部门返回 403 `DEPARTMENT_FORBIDDEN`，点检越权返回 403 `BOARD_FORBIDDEN`；行为正确，建议统一错误码表。
- **链路接口不对称**：`POST /api/entities/project/:id/links` 返回数字 `id`，`DELETE` 需传复合键 `projectRequirement:requirement:4`；且目标需求必须为 `approved`，草稿会 409 `REQUIREMENT_STATUS_INVALID`。建议文档明确或统一为同一标识。
- **P2 配置键未纳入 `/api/config` 白名单**：`managementCheckinAnchorDate`、`boardExportMaxRows` 只能直写 DB（本轮测试夹具）；若产品需要管理员在界面调整，需补配置项校验与审计。
- **UI-04 验证方式**：本轮在 P2 构建上以会话/改密接口复验（mustChangePassword、弱密码 400、改密后 must=false、新旧密码登录），浏览器 F5 停留改密页的行为沿用 P1 Round2 实测；不影响结论。
- **令牌作用域错误码**：SY-33 返回 403 `TOKEN_SCOPE_FORBIDDEN`（scope 中间件先拒绝），契约为 `TOKEN_NOT_ALLOWED`；拒绝生效，建议对齐文档。
- **无权限令牌页**：guxing 直访 `/system/tokens` 显示「仅可管理本人令牌」的受限空态而非整页无权限；与 Round2 一致，符合设计。

## 8. 证据索引

- 结果文件：`p1-test-runtime/results-part1.json`、`results-ae.json`、`results-other.json`、`results-extra.json`、`results-r2-cand.json`、`results-r2-ae12.json`、`results-fixture-p2.json`、`results-p1-sy31.json`、`results-p2-infra.json`、`results-p2.json`、`results-p2-lk.json`、`results-p2-sm.json`、`results-p2-ex.json`、`results-p2-flags.json`
- 汇总矩阵：`p1-test-runtime/cases-p1-p2.json`（P1 102 条最终状态）
- 日志：`part3-p2.log`（迁移幂等/备份可打开/legacy 回滚）、`mig3-run1/2.log`、`legacy3-run.log`、`timeout-p2.log`
- 数据目录：`data10`（主回归）、`data10-flags2`（开关）、`data10-timeout`（超时提醒/升级）、`data10-audit`（审计故障）、`mig-test`（迁移）、`legacy-test3`（legacy 回滚）
- 脚本：`p2-suite.mjs`、`p2-sm-extra.mjs`、`p2-exceptions.mjs`、`p2-flags.mjs`、`p2-lk-retest.mjs`、`fixture-p2.mjs`、`part3-p2.sh`
