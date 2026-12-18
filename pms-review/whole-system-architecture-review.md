# PMS 整产品评审报告（非代码评审）

- 评审对象：`pms` 仓库，当前工作区 commit `51bb17c`
- 评审视角：系统管理员 / 部门负责人 / 项目负责人 / 任务责任人 / 测试人员 / 普通成员
- 评审范围：全部前端路由与菜单（30 个页面路由）、后端接口分组、权限与数据范围、需求→项目→问题→上位机主线
- 评审方式：静态阅读代码与契约文档，交叉核对「页面入口 → 接口 → 权限断言 → 数据范围 → 统计口径」
- 说明：工作区无 `node_modules`，未启动服务做运行时验证；涉及"点击后表现"的结论均以路由表、组件分支和接口实现为依据，个别 UI 细节标注为"待运行验证"

---

## 0. 结论摘要

整体判断：**业务闭环已经基本成形，问题不在"缺功能"，而在"同一件事有多个入口、多个口径、多个真相源"，以及 P0 身份权限底座在三个管理视图上没有真正落地。**

如果按现状上线，最可能出现的不是功能不可用，而是：

1. 部门负责人打开三个不同的"部门/团队"页面，看到三个不一样的项目进度与日报覆盖率；
2. 部门负责人能看到别的部门的项目、成员、P0 问题（数据范围失效）；
3. 系统管理员在系统设置里看到的待审批变更/预警，点进去是空白或直接被重定向走；
4. 新建一个自定义角色后，该角色用户登录看不到任何菜单。

必须先处理的五件事：

| # | 结论 | 分级 |
|---|---|---|
| 1 | 团队驾驶舱 `/team/cockpit` 只校验 `team:view`，按"全部团队成员"统计，不按部门/`dataScope` 收敛 | 阻塞 |
| 2 | 团队健康 `/team/health` 的项目、人员、日报、变更、预警全部跨部门全量，且多处链接指向已下线路由 | 阻塞 |
| 3 | 基线变更、临时任务两类审批只剩旧工作台可处理，而旧工作台默认不可达，`/changes` 已重定向 | 阻塞 |
| 4 | 新建自定义角色不写任何菜单授权，权限与菜单是两套互不同步的开关 | 阻塞 |
| 5 | 部门视图 / 部门看板 / 团队驾驶舱 / 团队健康职责重叠，入口分散在三个不同分组，且统计口径互不一致 | 重要 |

---

## 1. 现状基线

### 1.1 角色与权限

内置 5 个角色（`server/rbac.js:L210-L303`），没有独立的"项目负责人"角色：

| 角色 | key | dataScope | 说明 |
|---|---|---|---|
| 团队管理（部门负责人） | `teamManager` | `department` | 26 项权限，含 `team:view`、`board:view`、`daily:viewDept`、`weekly:viewDept`、`project:viewAll` |
| 开发工程师（任务责任人） | `developer` | `involved`（映射为 `project`） | 含 `project:settings`、`project:task`、`issue:update` |
| 测试工程师 | `tester` | `involved` | 无 `project:settings`/`project:task`，有 `issue:verify/close/reopen` |
| 游客（普通成员） | `guest` | `involved` | 仅 `requirement:create`、`issue:view/create`、`weekly:view`、`workbench:view` |
| 系统管理员 | `admin` | `all` | 全部权限，绕过菜单授权 |

种子成员：罗川、邵宁为 `teamManager`，林一为 `admin`，5 名开发、2 名测试、2 名需求方（`server/rbac.js:L306-L319`）。

关键事实：

- "项目负责人"是项目字段 `projects.owner`，不是角色。负责人能做什么，取决于他碰巧拥有的角色权限（见问题 I4）。
- 数据范围五档 `all / departmentAndSub / department / project / self`（`server/rbac.js:L143-L144`），项目可见集合由 `relatedProjectMap` 计算（`server/data-scope.js:L91-L159`）。
- 所有 `/api/projects/:id/**` 统一走项目可见性中间件（`server/index.js:L515-L524`），这是全系统做得最扎实的一层。
- 菜单只做导航收敛，不是安全边界（`server/menus.js:L8-L9`），路由守卫按权限码二次判定（`src/App.tsx:L90-L118`）。

### 1.2 菜单结构（决定用户如何理解系统）

| 概念分组 | 菜单 | 路径 | 权限 |
|---|---|---|---|
| — | 我的工作 | `/workbench` | `workbench:view` |
| 项目 | 项目列表 | `/projects` | 无 |
| 项目 | 部门看板 | `/board` | `board:view` |
| — | 需求 | `/requirements` | 无 |
| — | 日报 | `/daily-reports` | 无 |
| — | 周报 | `/reports/weekly` | `weekly:view` |
| — | 部门视图 | `/reports/department` | `daily:viewDept` 或 `weekly:viewDept` |
| — | Issue | `/issues` | 无 |
| — | 上位机 | `/software` | 无 |
| 升级 | 升级发布 / 升级设备 / 覆盖看板 | `/upgrade/*` | `upgrade:view` |
| — | 消息 | `/notifications` | 无 |
| 团队 | 驾驶舱 | `/team/cockpit` | `team:view` |
| 团队 | 健康与负荷 | `/team/health` | `team:view` |
| 团队 | 团队成员 | `/team/members` | `team:members` |
| 团队 | 日报审阅 | `/reviews` | `daily:viewAll` 或 `project:task` |
| 系统 | 角色 / 用户 / 审批流 / 菜单 / API 令牌 | `/system/*` | 各自权限；令牌无门槛 |

来源：[menus.js](file:///workspace/pms-0o3p2be0/server/menus.js#L12-L38)

注意：上表"概念分组"是评审归类，**实际 `groupKey` 只有 `main` 和 `system` 两组**（`menus.js:L22-L38`），视觉上是 11 个业务一级项 + "系统"分组，其中只有项目、升级、团队、系统有二级。这直接导致"部门"这个概念被拆在三个位置——部门看板挂在"项目"下、部门视图独立、团队驾驶舱/健康挂在"团队"下；同一个部门负责人要在三个位置找同一件事。这是后文 I1 和 G9 的根因。

### 1.3 管理视图清单（这是本系统最大的结构问题）

除个人页面外，面向管理者的聚合视图有 8 个：

| # | 入口 | 统计对象 | 数据范围 | 主要能力 | 证据 |
|---|---|---|---|---|---|
| 1 | `/board` 部门看板 | 部门项目组合 | `department` / `all`，强校验 | 健康、进度、里程碑、点检、Issue、导出 | `board-service.js:L59-L116` |
| 2 | `/reports/department` 部门视图 | 本部门全员日报/周报 | 日报要求部门档，周报只要求权限 | 应报/缺报/迟报、周报只读 | `daily-department.js:L165-L177`、`weekly-report.js:L344-L360` |
| 3 | `/team/cockpit` 团队驾驶舱 | 全部团队成员名下数据 | **无部门、无 dataScope** | 需求/项目/任务/Issue/日报/软件/交付大盘 | `index.js:L11451-L11501` |
| 4 | `/team/health` 健康与负荷 | 全公司 | **无任何过滤** | 健康矩阵、资源负荷、工时投向、数据质量、变更风险 | `index.js:L1224-L1267`、`management-view.js:L45-L49` |
| 5 | `/workbench?scope=team` 团队工作台 | 本部门成员待办 | 按 `departmentId` 收敛 | 只读四象限、逾期分布 | `workbench-service.js:L287-L324` |
| 6 | `/projects?view=board` 项目看板 | 我可见项目 | `dataScope` | 状态泳道 | `Projects.tsx:L109-L177` |
| 7 | `/dashboard` 旧工作台 | 全量（部分 scope） | 部分收敛 | 需求队列、预警、基线变更、临时任务 | `index.js:L1318-L1345` |
| 8 | `/projects/:id` 项目概览 | 单项目 | 项目可见性 | 结论、下一步、健康、EVM、风险、动态 | `ProjectDetail.tsx:L2934-L2937` |

其中 1、3、4 是同一个"部门经营"问题的三个答案；5 是第四个答案（但它的 scope 实现是正确的）。

---

## 2. 角色 × 页面逐项结论

符号：✓ 合理　△ 有问题（可保留但需改）　✕ 建议合并或删除

### 2.1 角色 × 关键页面矩阵

| 页面 | 系统管理员 | 部门负责人 | 项目负责人 | 任务责任人 | 测试人员 | 普通成员 |
|---|---|---|---|---|---|---|
| 我的工作 `/workbench` | ✓ | ✓（团队只读） | ✓ | ✓ | ✓ | ✓（仅本人） |
| 需求列表/详情 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓（仅参与） |
| 项目列表/详情 | ✓ | ✓ | ✓ | △ | △ | △ |
| 部门看板 `/board` | ✓ | ✓ | ✕（无权） | ✕ | ✕ | ✕ |
| 部门视图 `/reports/department` | ✓ | △ | ✕ | ✕ | ✕ | ✕ |
| 团队驾驶舱 `/team/cockpit` | ✓ | ✕ 越权 | ✕ | ✕ | ✕ | ✕ |
| 健康与负荷 `/team/health` | ✓ | ✕ 越权 | ✕ | ✕ | ✕ | ✕ |
| 日报/周报 | ✓ | ✓ | ✓ | ✓ | ✓ | △ |
| 日报审阅 `/reviews` | ✓ | ✓ | ✓ | △（空队列） | △（空队列） | ✕ |
| Issue 列表/详情 | ✓ | ✓ | ✓ | ✓ | ✓ | △ |
| 工控软件 `/software` | ✓ | ✓ | △ | △（多为空） | ✓ | ✕（空列表） |
| 升级发布/设备/覆盖 | ✓ | ✓ | ✕ | ✕ | ✕ | ✕ |
| 系统设置 | ✓ | ✕ | ✕ | ✕ | ✕ | △（仅令牌） |

注：项目负责人一列的 △ 指"是否可操作取决于其角色是否带 `project:settings` / `project:task`"，详见 I4。

### 2.2 系统管理员视角

走查路径：登录 → 用户管理 → 角色设置 → 审批流 → 菜单管理 → 令牌 → 部门视图/驾驶舱。

| 页面 | 结论 | 依据与问题 |
|---|---|---|
| `/system/users` | △ | 账号、角色、部门、状态、重置密码、离职交接齐全（`Users.tsx:L212-L213`）。但"部门"在这里改，团队归属在 `/team/members` 改，两处不联动（I5）。 |
| `/system/roles` | ✕ 需修 | 权限矩阵、数据范围、自定义角色都在（`Roles.tsx:L146-L147`）。**新建自定义角色只写 `systemRoles`，不写 `roleMenus`**（`system-admin.js:L1542-L1565`），新角色用户登录后侧栏为空；也没有"按权限同步菜单"的按钮。 |
| `/system/flows` | △ | 7 条审批流可配节点、证据、超时（`Flows.tsx:L229-L230`）。但 `projectInitiation` 只有目录定义，项目创建流程从未创建实例（`approval-flow-catalog.js:L63-L87`；`index.js:L3932-L3970` 无 `createInstance`），管理员以为开启即生效（I8）。 |
| `/system/menus` | △ | 菜单树、排序、可见性、角色绑定齐全（`Menus.tsx:L225-L226`）。它是第二套"谁能看到什么"的开关，与角色权限矩阵并列，二者不同步（B4）。 |
| `/system/tokens` | ✓ | 我的令牌 + 全部令牌分页签，作用域不超本人权限、审批只读、轮换/吊销（`Tokens.tsx:L120-L123`；`mcp-auth.js:L117-L135`）。仅位置不直观（G7）。 |
| `/reports/department` | △ | 管理员 `dataScope=all` 时标题会收敛成"全部部门"（`DepartmentReports.tsx:L77-L92`），但周报口径实际是"与我相关的项目"（`weekly-report.js:L344-L360`），跨部门时"全部"并不全。 |
| `/team/cockpit` `/team/health` | ✕ | 管理员看没有问题，但这正是它们没有做范围收敛的证据（B1/B2）。 |

**系统管理员视角的核心问题**：系统设置页给了一套完整的"权限 + 菜单 + 审批流"控制面板，但三者在运行时并不完全接线：角色建了没菜单、立项流开了不生效、菜单与权限要分别维护。管理员会频繁做出"看起来配置成功、实际不生效"的操作。

### 2.3 部门负责人视角

走查路径：登录 → 我的工作（团队范围）→ 部门看板 → 双周点检 → 部门视图（日报/周报覆盖）→ 驾驶舱/健康 → 需求评审/立项 → 项目变更/结项审批。

| 页面 | 结论 | 依据与问题 |
|---|---|---|
| `/workbench`（本团队） | ✓ | 按 `departmentId` 收敛、只读、九个来源统一（`workbench-service.js:L287-L324`）。这是全系统最正确的"部门范围"实现，应作为其他视图的参照。 |
| `/board` | ✓（自身） | 部门范围强校验、六项指标同源、下钻抽屉含点检快照与 revision（`board-service.js:L59-L116`；`Board.tsx:L692-L700`）。问题不在页面本身，而在它和另外三个视图重复。 |
| 双周点检 | △ | 只有 `departments.managerId` 能提交（`management-checkin-service.js:L327-L331`），但工作台待办按 `departments.lead` 生成（`workbench-adapters.js:L430`），团队管理页改的是 `lead` 而不是 `managerId`（`index.js:L11258-L11281`）。换负责人后：新人看不到待办，旧人还能点检（I5）。 |
| `/reports/department` | △ | 日报覆盖算法清晰（应报人 = 有进行中项目任务的启用账号，工作日为分母，`daily-department.js:L192-L295`），但周报页签与 `/reports/weekly?scope=department` 重复（I2）。 |
| `/team/cockpit` | ✕ | 能打开，但数据是**全部团队**：`teamMemberNames()` 取 `teamMembers` 全表（`index.js:L11116-L11121`），`scope.teamCount` 取 `teams` 全表（`index.js:L11487`）。罗川会看到综合管理室的项目、需求、软件、日报。同一响应里 Issue 又走了 `scopeIssues`（`index.js:L11472-L11477`），导致"项目数含别人部门、问题数只含自己范围"的畸形比例。 |
| `/team/health` | ✕ | 项目健康矩阵、资源负荷、工时投向、数据质量全部是全公司（`management-view.js:L45-L49`、`L344-L353`）；下方"变更与风险"直接查全库（`L432-L516`）。更严重的是这些链接：基线变更 → `/changes?tab=baseline`、临时任务 → `/changes?tab=temp`、预警 → `/alerts?...`、验收超时 → `/acceptances?...`，全部指向已下线并重定向到 `/` 的路由（`App.tsx:L200-L204`；`management-view.js:L426`、`L448`、`L464`、`L483`）。 |
| 需求评审/立项 | △ | 需求评审链、变更、转项目都有（`RequirementDetail.tsx`）。但"谁能立项"被限定为"在这条需求审批流里给过结论的人"（`index.js:L1960-L1975`、`L3968-L3970`），部门负责人若不在该需求的评审链上就无法立项；默认链硬编码为周扬/顾行/罗川（`flow-config.js:L102-L147`），对综合管理室的需求不成立（G3）。 |
| 项目变更/结项审批 | ✓ | 统一审批引擎、发起权限白名单、令牌禁止审批（`index.js:L11741-L11768`、`L11735-L11739`）。 |
| 基线变更/临时任务审批 | ✕ | 唯一处理入口在旧工作台（`Dashboard.tsx:L623-L631`），而 `/dashboard` 在默认开关下重定向到 `/workbench`（`App.tsx:L139-L149`），`/changes` 也重定向（`L201-L202`）。待审批数据会永久积压。 |
| 上位机升级域 | ✕ | `teamManager` 有 `software:release`（`rbac.js:L231`），却没有 `upgrade:view`/`upgrade:release`/`upgrade:device`，菜单看不到升级发布/设备/覆盖（`menus.js:L24-L27`）；这些接口全部要求 `upgrade:*`（`index.js:L9122`、`L9215`、`L9363`），实际只有 admin 能用。部门负责人"能确认版本发布，却看不到现场发布"。 |

**部门负责人视角的核心问题**：他的"经营视图"被拆成三个页面，其中两个越权、一个半残（周报口径不对），点检权限还依赖一个不会随页面更新的字段。

### 2.4 项目负责人视角

走查路径：立项 → 启动确认 → 任务分解 → 里程碑/点检 → 验收 → 变更/结项 → 复盘。

| 功能 | 结论 | 依据与问题 |
|---|---|---|
| 立项 | △ | 只能从"评审通过且我给过结论"的需求发起，支持合并立项（`index.js:L3932-L3975`）；规则清晰但强耦合个人评审记录。 |
| 启动确认 | △ | 有 `launch-check` / `confirm` / `reject`、按任务责任人逐一确认（`index.js:L6473-L6499`）。但接口同时要求 `project:settings` 且调用 `requireEditableProject`（负责人或 `all` 档），见 I4。 |
| 任务分解 | △ | 一级任务限负责人，子任务可由任务负责人拆分（`index.js:L7052-L7061`），规则合理。但同样叠加 `project:task` 权限：负责人若是 `tester`/`guest`，连一级任务都建不了。 |
| 里程碑 | △ | 支持从一级任务派生、手工新建、信心、点检、达成联动（`milestone-service.js:L8-L17`；`ProjectDetail.tsx:L4400-L4426`）。派生与手工并存时同一一级任务可能出现两条里程碑，指标会重复计数。 |
| 项目详情概览 | △ | 信息很全：结论、下一步、4 个读数、今日待办、最近动态、健康、EVM、风险、决策摘要（`ProjectDetail.tsx:L2953-L3213`）。但 5321 行的单文件、同时承担"概览/看板/驾驶舱"三件事，与部门看板、团队健康大量重复（G6）。 |
| 交付页签 | ✓ | 验收收件箱、文档、上位机版本三块独立取数（`index.js:L5284-L5314`；`ProjectDetail.tsx:L4431-L4654`），批量验收可用。版本卡只读展示，不能直达发布单。 |
| 变更/结项 | ✓ | 状态机与 `projectClose` 审批、结项检查、中止/重启齐全（`project-state-machine.js:L17-L105`）。 |
| 复盘 | ✓ | 独立页面 + Markdown 导出（`ProjectRetrospective.tsx`；`index.js:L1270-L1284`），但入口藏在项目详情深链，不在菜单。 |
| 数据范围 | ✓ | `/api/projects/:id/**` 全局中间件统一 404，不泄露存在性（`index.js:L515-L524`）。 |

**项目负责人视角的核心问题**：页面能力足够，但"负责人"不是一个可授权的身份，而是一个字段。他的操作权限取决于自己碰巧拥有的角色。测试工程师当负责人是现实场景（小项目由测试牵头），当前会直接卡死。

### 2.5 任务责任人（开发工程师）视角

| 功能 | 结论 | 依据与问题 |
|---|---|---|
| 我的工作 | ✓ | 任务、审批、验收、Issue、周报确认、里程碑点检、部门点检、预警、日报九个来源，单源失败隔离（`workbench-adapters.js:L606-L617`）。四象限评分 + 手动调整 + 稍后/完成/恢复 + 乐观锁（`workbench-service.js:L755-L818`）。 |
| 日报填报 | ✓ | 按任务聚合，填工时/剩余/状态/证据，提交后写回任务进度与项目进度（`ReportEditorModal.tsx`；`index.js:L10078-L10118`）。符合"状态 + 剩余工作、不强制百分比"的确认口径（`TaskFormModal.tsx:L64`、`L270-L279`）。 |
| 任务进度 | ✓ | 任务表行内更新剩余工时与阻塞（`ProjectDetail.tsx:L1046-L1068`），与日报同源。 |
| 项目设置 | ✕ | 权限矩阵里有 `project:settings`（`rbac.js:L253`），会让开发以为自己能改项目；实际接口还要求负责人（`index.js:L6350-L6353` + `requireWritableProject`）。权限展示与运行时规则叠加，容易产生误解（I12）。 |
| 日报审阅 | △ | 菜单对 `project:task` 开放（`menus.js:L31`），但正文可见性只给本人/全局/项目负责人（`index.js:L5942-L5956`）；普通开发进去基本是空队列。 |
| 工控软件 | △ | 有 `software:version` 可登记版本，但列表只显示"我负责/我登记过/我评审过"的软件（`data-scope.js:L346-L371`），多数开发看到空列表。 |

### 2.6 测试人员视角

| 功能 | 结论 | 依据与问题 |
|---|---|---|
| Issue 提报与闭环 | ✓ | 这是全系统质量最高的业务闭环：负责人/验证人/提出人三角色分离，负责人不能自验（`issue-service.js:L208-L226`），验证人按测试负责人→提出人→项目负责人兜底（`L139-L169`），重开有 30 天窗口（`L236-L256`），状态流转全部发通知（`L584-L620`）。 |
| Issue 列表/详情 | ✓ | 列表与详情都走 `relatedIssueIds`，项目可见性一致（`data-scope.js:L308-L338`）。 |
| 验证 Issue | ✓ | 工作台可直接"验证通过"，其余动作进详情（`workbench-service.js:L776-L789`）。 |
| 版本评审 | ✓ | `software:review` 可在版本评审节点提交结论（`index.js:L8745`）。 |
| 当项目负责人 | ✕ | 无 `project:settings` / `project:task`，若被指定为负责人，无法编辑项目、发起启动确认、建一级任务（I4）。 |
| 工控软件列表 | ✓ | 作为评审人可见（`data-scope.js:L356-L369`）。 |
| 部门/团队视图 | ✕ | 无 `team:view`、`board:view`，符合预期。 |

### 2.7 普通成员（guest）视角

| 功能 | 结论 | 依据与问题 |
|---|---|---|
| 我的工作 | ✓ | 只有本人待办；日报提醒、周报确认按本人。 |
| 需求提报 | ✓ | 可录入、可看自己提报需求的阶段与评审时间线（`RequirementDetail.tsx:L511-L568`、`L653-L706`），R1 成立。 |
| 项目浏览 | △ | 只能看"我参与"的项目；`self` 档还不支持（内置角色无 `self`），但自定义角色可设。 |
| Issue | △ | 可登记、可看自己提出或项目内的问题（`data-scope.js:L308-L326`），合理。 |
| 上位机 | ✕ | 菜单对所有登录用户可见（`menus.js:L21`），但 `relatedSoftwareIds` 对 guest 基本为空（`data-scope.js:L346-L371`），点进去是空列表，属于死入口。 |
| 系统 → API 令牌 | △ | 令牌页对所有人可见（`menus.js:L38`），但 guest 的"系统"分组只有这一项，信息架构别扭（G7）。 |
| 周报 | △ | 只能看自己参与项目的周报；作为任务责任人会收到确认待办，链路是通的。 |

---

## 3. 页面逐项总表

"必要性"是在整个系统里判断，不是单页判断。

| 页面/路由 | 主要用户 | 必要性 | 结论 | 关键证据 |
|---|---|---|---|---|
| `/login` `/change-password` | 全部 | 必要 | ✓ 合理 | `App.tsx:L165-L173` |
| `/workbench` | 全部 | 必要 | ✓ 合理（团队只读范围实现正确） | `workbench-service.js:L397-L401` |
| `/dashboard` | 管理员（回滚） | 不必要 | ✕ 建议删除或明确标注"仅回滚" | `App.tsx:L139-L149` |
| `/requirements` | 全部 | 必要 | ✓ 合理 | `index.js:L2085-L2157` |
| `/requirements/:id` | 全部（参与方） | 必要 | ✓ 合理（阶段可见 + 追溯栏） | `RequirementDetail.tsx:L1608-L1612` |
| `/projects` | 全部 | 必要 | ✓ 合理（列表/看板双视图） | `Projects.tsx:L109-L177` |
| `/projects/:id` | 参与方 | 必要 | △ 过重，概览与看板/驾驶舱职责重叠 | `ProjectDetail.tsx:L2934-L3213` |
| `/board` | 部门负责人 | 必要 | △ 保留，但应成为"部门经营"的唯一项目页签 | `board-service.js:L59-L116` |
| `/reviews` | 项目负责人/部门负责人 | 必要 | △ 菜单对开发开放但内容为空 | `menus.js:L31`、`index.js:L5942-L5956` |
| `/issues` `/issues/:id` | 全部 | 必要 | ✓ 合理 | `issue-service.js:L196-L261` |
| `/software` | 开发/测试/部门负责人 | 必要 | △ 对全员可见但多数为空；"发布"语义与升级发布冲突 | `menus.js:L21`、`Software.tsx:L177-L178` |
| `/software/:id` | 同上 | 必要 | △ 版本/评审/制品/发布混在一页；制品权限来自 `upgrade:artifact` | `SoftwareDetail.tsx:L677` |
| `/upgrade/releases` | 发布相关角色 | 必要 | ✓ 合理 | `index.js:L9212-L9249` |
| `/upgrade/releases/:id` | 同上 | 必要 | ✓ 合理（门禁、审批快照、部署/放量/回滚） | `UpgradeReleaseDetail.tsx:L327-L452` |
| `/upgrade/devices` | 设备管理员 | 必要 | ✓ 合理（一次性注册令牌、吊销、设备组） | `UpgradeDevices.tsx:L160-L161` |
| `/upgrade/coverage` | 发布/运维 | 必要 | ✓ 合理（分母只算在线且未 stale） | `UpgradeCoverage.tsx:L70-L71` |
| `/notifications` | 全部 | 可合并 | △ 顶栏收件箱 + 身份浮层 + 独立页三处入口 | `Layout.tsx:L821-L825`、`App.tsx:L241` |
| `/daily-reports` `/daily-reports/:id` | 全部 | 必要 | ✓ 合理 | `index.js:L10078-L10118` |
| `/reports/weekly` | 全部/负责人 | 必要 | △ department 页签与部门视图重复 | `WeeklyReports.tsx:L75-L77`、`L314` |
| `/reports/weekly/:id` | 参与方 | 必要 | ✓ 合理（确认/异议/锁定/重生成/催办） | `WeeklyReportDetail.tsx` |
| `/reports/department` | 部门负责人 | 可合并 | △ 应作为"部门经营"的日报页签 | `DepartmentReports.tsx:L201-L209` |
| `/team/cockpit` | 部门负责人 | 不必要 | ✕ 建议合并后删除独立入口 | `index.js:L11451-L11501` |
| `/team/health` | 部门负责人 | 可合并 | ✕ 建议作为"部门经营"的健康页签并加范围 | `management-view.js:L45-L49` |
| `/team/members` | 部门负责人/管理员 | 必要 | △ 组织归属与用户管理双写 | `index.js:L11258-L11281`、`L11381-L11401` |
| `/system/roles` | 管理员 | 必要 | △ 新角色无菜单 | `system-admin.js:L1542-L1565` |
| `/system/users` | 管理员 | 必要 | △ 与团队成员页双写部门 | `Users.tsx:L212-L213` |
| `/system/flows` | 管理员 | 必要 | △ 立项流未接线 | `approval-flow-catalog.js:L63-L87` |
| `/system/menus` | 管理员 | 必要 | △ 第二套权限开关 | `menus.js:L142-L150` |
| `/system/tokens` | 全部/管理员 | 必要 | ✓ 合理 | `Tokens.tsx:L120-L123` |
| `/projects/:id/retrospective` | 项目负责人/部门 | 必要 | ✓ 合理，但入口过深 | `index.js:L1270-L1284` |
| 404 | 全部 | 必要 | ✓ 合理 | `App.tsx:L44-L55` |

---

## 4. 功能重复与职责重叠

### 4.1 四个"部门/团队经营"视图（核心重复）

| 维度 | 部门看板 `/board` | 部门视图 `/reports/department` | 团队驾驶舱 `/team/cockpit` | 团队健康 `/team/health` |
|---|---|---|---|---|
| 主要回答 | 项目组合健康不健康 | 人有没有交日报/周报 | 团队产出了什么 | 人累不累、数据质量如何 |
| 数据范围 | 部门（强校验） | 日报部门档 / 周报"相关项目" | 全部团队 | 全公司 |
| 项目进度 | BAC 加权确认进度 | 不展示 | estimateDays 加权 task.progress | 健康分/EVM |
| 日报覆盖 | 不展示 | 应报人 = 有项目任务 | 有 `daily:write` 的全部账号 | 全部启用账号 |
| 点检 | 有（唯一写动作） | 无 | 无（只显示交付活动） | 无 |
| 入口分组 | 项目 | 顶级 | 团队 | 团队 |

结论：

- `/board` 与 `/team/health` 的"项目健康 / 风险 / 里程碑"高度重叠；
- `/reports/department` 与 `/team/health` 的"日报数据质量"完全重叠；
- `/team/cockpit` 与 `/board` 的"项目/Issue/交付"重叠；
- 四者的项目进度、日报覆盖口径互不相同（见 I9/I11）。

建议：保留一个"部门经营"入口（可以是 `/board` 升级），下设四个页签：**项目组合 / 人员与日报 / 健康与预警 / 待我审批**；`/team/cockpit`、`/team/health`、`/reports/department` 作为页签并入，不再独立挂菜单。

### 4.2 三套周报部门视图

- `/reports/weekly?scope=department`（周报页签，`WeeklyReports.tsx:L314`）
- `/reports/department?view=weekly`（部门视图页签，`DepartmentReports.tsx:L65-L68`、`L345-L408`）
- `/team/health` 的"数据质量"（日报，不含周报）

前两者列表字段、导出能力几乎一致，属于同一职责的两个入口。建议只保留部门视图中的周报页签，周报页去掉 department scope。

### 4.3 四个项目"看板"

- `/projects?view=board`：个人可见项目的状态泳道（`Projects.tsx:L132`）
- `/board`：部门项目组合泳道 + 健康 + 点检
- `/projects/:id` 任务页"看板"视图：任务状态泳道（`ProjectDetail.tsx:L4054-L4061`）
- `/workbench` 团队范围：成员待办分布

前两者名字都叫"看板"，一个是个人的、一个是部门的，用户无法从菜单名判断差异。建议：个人项目看板改名为"项目视图"，部门看板保留"看板"。

### 4.4 两套"发布"

- 工控软件台账的"确认发布"：把版本状态从 `approved` 改为 `released`，更新软件当前版本（`index.js:L9016-L9058`）；
- 升级发布单的"部署/放量"：真正把制品推到设备（`upgrade-release-service.js:L797-L892`）。

代码注释自己也承认这是两步（`index.js:L9054-L9057`），但界面都叫"发布"，且软件列表页写"评审通过后才能发布到现场"（`Software.tsx:L177-L178`），与实际"现场部署必须再走升级发布审批"不一致（I7）。

### 4.5 两套 UI 组件体系

- 旧 barrel：`src/components/ui.tsx`（647 行），34 个文件在用；
- 新 primitives：`src/components/ui/{button,badge,table,select,dialog,tabs,checkbox,toast}.tsx`，26 个文件在用；
- `src/components/ui/toast.tsx` 没有任何页面引用，实际用的是 `src/components/Toast.tsx`；
- 指标卡至少有 4 份本地实现：`Board.tsx:L56-L82`、`DepartmentReports.tsx:L259-L274`、`TeamHealth.tsx:L600-L612`、`ManagementCockpit.tsx` 内部。

这与"各页面与控件必须风格一致"的验收要求直接冲突（I10）。

---

## 5. 权限与数据范围自洽性核查

### 5.1 做得正确的部分

| 项 | 证据 |
|---|---|
| 项目全子资源统一可见性，404 不泄露存在性 | `index.js:L515-L524` |
| 需求可见性覆盖草稿、评审人、知会人、变更、反向项目补全 | `data-scope.js:L224-L300` |
| Issue 可见性按项目 + 提出人收敛 | `data-scope.js:L308-L338` |
| 软件可见性按负责人/登记人/评审人收敛 | `data-scope.js:L346-L383` |
| 令牌作用域 ⊆ 用户 RBAC，审批只读，禁止 `*` | `mcp-auth.js:L117-L135` |
| 审批引擎发起权限白名单、令牌禁批、自审拦截（可按流配置） | `index.js:L11741-L11768`；`approval-service.js:L1859-L1867` |
| MCP 写操作 confirm + 幂等键 + 乐观锁 + 限流 + 调用审计 | `mcp-tools.js:L74-L147` |
| 令牌不能执行审批写动作 | `index.js:L11735-L11739` |
| 批量项目操作逐项校验 owner/all | `index.js:L3843`、`rbac.js:L464-L469` |
| 升级发布按软件可见集合过滤，详情二次校验 | `index.js:L9212-L9229` |

### 5.2 不自洽或被绕过的点

| # | 问题 | 证据 | 影响 |
|---|---|---|---|
| P1 | 团队驾驶舱只校验 `team:view`，成员集合取全部 `teamMembers` | `index.js:L11451-L11499`、`L11116-L11121` | 部门负责人跨部门可见 |
| P2 | 团队健康所有 `/api/management/*` 只校验 `team:view`/`system:audit`，SQL 无部门条件 | `index.js:L1164-L1167`、`L1224-L1267`；`management-view.js:L45-L49`、`L344-L353`、`L432-L516` | 跨部门项目、成员、日报、P0 Issue、预警全量 |
| P3 | 同页混用：驾驶舱的 Issue 走 `scopeIssues`，项目/需求/软件不走 | `index.js:L11460-L11480` | 指标互相矛盾 |
| P4 | 部门周报只校验 `weekly:viewDept`，不要求部门数据档；过滤条件用"我相关的项目" | `index.js:L10748`；`weekly-report.js:L344-L360` | 非部门角色可进入，看到的是"我的项目"却标成"本部门" |
| P5 | 部门负责人字段双写：`departments.lead` 用于待办，`departments.managerId` 用于点检授权，团队页只改 `lead` | `index.js:L11258-L11281`；`management-checkin-service.js:L327-L331`；`workbench-adapters.js:L430` | 换人后待办与权限错位 |
| P6 | 用户主部门与团队所属部门双写，加入团队不更新 `systemUsers.departmentId` | `index.js:L11381-L11401`；`data-scope.js:L28-L33` | 同一人两套部门归属，数据范围与统计口径分裂 |
| P7 | 新角色不授菜单 | `system-admin.js:L1542-L1565`；`menus.js:L142-L150` | 自定义角色用户侧栏为空 |
| P8 | `project:settings` 在角色矩阵中授予 developer，但接口还要求 owner | `rbac.js:L253`；`index.js:L6350-L6353` | 权限展示误导 |
| P9 | 项目负责人若为 tester/guest，无法编辑项目/启动/建任务 | `rbac.js:L267-L295`；`index.js:L6476`、`L7058-L7060` | 负责人被角色卡死 |
| P10 | 旧 `/api/overview` 任务与 checkins 未按 scope 过滤 | `index.js:L1341-L1366` | 旧工作台指标跨范围（默认关闭，但回滚即暴露） |

---

## 6. 主线链路与断点清单

主线：需求 → 项目 → 问题 → 上位机版本/发布 → 设备。

### 6.1 链路现状

| 环节 | 连接方式 | 结论 |
|---|---|---|
| 需求 → 项目 | `requirements.projectId`、`converted` 状态、项目详情血缘下拉、需求详情追溯栏、项目动态事件 | 通 |
| 项目 → 需求 | `/api/projects/:id/requirements`、TraceLinksPanel | 通 |
| 项目 → Issue | Issue 的 `projectId`、项目详情风险区、项目动态 | 通 |
| Issue → 项目/需求/任务/版本 | `TraceLinksPanel type=issue types="project,requirement,task,version"`（`IssueDetail.tsx:L1208`） | 通 |
| 项目 → 版本 | 交付页"上位机版本"卡、版本 `projectId` | 部分通（深链参数错，见 B/I6） |
| 版本 → 发布单 | 软件详情版本行的"发布 N"、发布单选择版本 | 通（但需先进软件页） |
| 发布单 → 项目 | 发布详情"项目"链接、`projectGate` 快照 | 通 |
| 发布 → 设备 | 发布单部署/放量、设备注册令牌、覆盖看板 | 通 |
| 需求阶段可见 | 需求详情状态条 + 评审时间线 | 通 |

### 6.2 断点清单

| # | 断点 | 证据 | 分级 |
|---|---|---|---|
| D1 | 基线变更/临时任务无处理入口：唯一 UI 在旧工作台，旧工作台默认不可达，`/changes` 重定向 | `Dashboard.tsx:L623-L631`；`App.tsx:L139-L149`、`L201-L202` | 阻塞 |
| D2 | 预警无列表/处理页：`/alerts` 重定向；只能在"我的工作"里逐条"完成"，或从团队健康点进去被弹回首页 | `App.tsx:L203-L204`；`management-view.js:L483` | 重要 |
| D3 | 团队健康的"验收超时"链接指向 `/acceptances`，该路由已下线 | `management-view.js:L426`；`App.tsx:L200` | 重要 |
| D4 | 项目详情"登记版本"使用 `?projectId=`，软件页读取 `?project=`，过滤失效 | `ProjectDetail.tsx:L4615`、`L4645`；`Software.tsx:L66-L71` | 重要 |
| D5 | 版本可不关联项目创建；升级门禁对"无项目归属"只给 warning 不拦截 | `VersionFormModal.tsx:L17-L18`；`upgrade-gate.js:L116-L133` | 重要 |
| D6 | 立项审批流可配置但从不触发 | `approval-flow-catalog.js:L63-L87`；`index.js:L3932-L3970` | 重要 |
| D7 | 发布单不在实体链路图中：`EntityType` 无 `release`，项目交付卡也无法直达发布单 | `TraceLinksPanel.tsx:L16-L36`；`ProjectDetail.tsx:L4610-L4612` | 一般 |
| D8 | "只有评审人可立项"：部门负责人不在评审链时无法立项 | `index.js:L1960-L1975`、`L3968-L3970` | 重要 |
| D9 | 需求默认评审链硬编码个人姓名，跨部门不适用 | `flow-config.js:L102-L147` | 一般 |
| D10 | 临时工作区（Agent 拉代码/回传设计稿）只有 MCP 工具，无任何页面入口 | `mcp-server/src/index.ts:L1900-L2210`；`App.tsx` 无 workspace 路由 | 一般 |

---

## 7. 问题分级清单

### 阻塞（上线前必须处理）

| # | 问题 | 证据 | 建议 |
|---|---|---|---|
| B1 | 团队驾驶舱无部门/dataScope 收敛，且同页口径混用 | `index.js:L11451-L11499` | 二选一：按 `departmentId` 收敛（复用 `workbench-service.js:L287-L324` 的写法），或定位为"仅 admin 的全公司经营总览"并把菜单权限收到 `system:audit` |
| B2 | 团队健康全量 + 多个死链 | `management-view.js:L45-L49`、`L426`、`L448`、`L464`、`L483` | 加部门范围；把"待审批变更/验收超时/预警"改为跳转到新入口或暂时隐藏 |
| B3 | 基线变更/临时任务审批断头 | `Dashboard.tsx:L623-L631`、`App.tsx:L139-L149`、`L201-L202` | 二选一：迁到 `projectChange` 审批流；或在项目详情/工作台补审批收件箱 |
| B4 | 新建角色不授菜单 | `system-admin.js:L1542-L1565`、`menus.js:L142-L150` | 保存角色时按 `permissionKeys` 自动补 `roleMenus`；或彻底改为"菜单由权限推导" |

### 重要（影响角色可用性/可信度，需排期）

| # | 问题 | 证据 |
|---|---|---|
| I1 | 部门视图 / 部门看板 / 驾驶舱 / 健康 四视图职责重叠、入口分散 | `menus.js:L15`、`L19`、`L28-L29`；`index.js:L11451`、`L1224` |
| I2 | 部门周报两个入口 | `WeeklyReports.tsx:L314`；`DepartmentReports.tsx:L345-L408` |
| I3 | 四个"项目看板"同名不同义 | `Projects.tsx:L132`；`menus.js:L15`；`ProjectDetail.tsx:L4058` |
| I4 | 项目负责人不是角色，权限取决于角色 | `rbac.js:L267-L295`；`index.js:L6476`、`L7058-L7060` |
| I5 | 组织归属双写（用户部门 / 团队部门 / lead / managerId） | `index.js:L11258-L11281`、`L11381-L11401`；`management-checkin-service.js:L327-L331` |
| I6 | 项目→软件深链参数错，导致版本可脱离项目 | `ProjectDetail.tsx:L4615`；`Software.tsx:L67`；`upgrade-gate.js:L116-L133` |
| I7 | 两套"发布"同名，现场部署与台账发布混淆 | `index.js:L9016-L9058`；`Software.tsx:L177-L178`；`UpgradeReleases.tsx:L110-L111` |
| I8 | 立项审批流未接线 | `approval-flow-catalog.js:L63-L87`；`index.js:L3932-L3970` |
| I9 | 日报覆盖率至少四套分母 | `daily-department.js:L192-L295`；`management-view.js:L344-L353`；`management.js:L460-L499` |
| I10 | 两套 UI 组件体系 + 四份指标卡实现 | `ui.tsx`、`components/ui/*`；`Board.tsx:L56-L82`、`DepartmentReports.tsx:L259-L274` |
| I11 | 项目进度双公式（estimateDays×progress vs BAC×confirmed） | `domain.js:L130-L137`、`L220-L224`；`project-summary.js:L322-L327`；`index.js:L11469-L11471` |
| I12 | 部门周报不要求部门档 | `weekly-report.js:L344-L360` vs `daily-department.js:L165-L169` |
| I13 | 日报审阅菜单对开发开放但队列为空 | `menus.js:L31`；`index.js:L5942-L5956` |
| I14 | 上位机菜单对全员可见但多数为空 | `menus.js:L21`；`data-scope.js:L346-L371` |
| I15 | 升级域（发布/设备/覆盖）没有角色承载，实际只有 admin 可用；部门负责人有 `software:release` 却无 `upgrade:view` | `rbac.js:L216-L243`；`index.js:L9122`、`L9215`、`L9363` |

### 一般（体验/一致性问题，可随迭代清理）

| # | 问题 | 证据 |
|---|---|---|
| G1 | `/daily-reports` 与 `/reports/*` 两套命名并存，旧链接组件保留 | `App.tsx:L242-L253`、`L57-L88` |
| G2 | 旧工作台整套保留，含独有写操作 | `Dashboard.tsx`；`index.js:L1318` |
| G3 | 需求默认评审链硬编码姓名 | `flow-config.js:L102-L147` |
| G4 | 里程碑派生与手工并存，可能重复 | `milestone-service.js:L8-L17`；`ProjectDetail.tsx:L1467` |
| G5 | 通知三处入口（顶栏/身份浮层/独立页） | `Layout.tsx:L821-L825`、`L432-L543` |
| G6 | 项目详情 5321 行，概览承担决策摘要/健康/EVM/风险/动态 | `ProjectDetail.tsx:L3178`、`ProjectDetail.tsx` 总行数 |
| G7 | API 令牌放在"系统"分组，普通成员只有一个孤立项 | `menus.js:L32-L38` |
| G8 | 需求变更审批通过会覆盖 `reviewedAt`，原始评审通过时间不留痕（前端注释已自认） | `index.js:L2913`；`RequirementDetail.tsx:L666-L669` |
| G9 | 一级导航 11 项 + 系统，缺业务域分组；"部门/团队/交付"三个概念被拆散 | `menus.js:L12-L38` |

---

## 8. 整体判断与收敛建议

### 8.1 整体判断

1. **业务纵深足够**：需求评审、任务分解、日报写回、验收、里程碑、周报确认、Issue 闭环、升级门禁这条链条是完整的，且不少地方做得比一般内部系统扎实（Issue 三角色分离、点检快照、审批防自审、令牌作用域、MCP 审计）。
2. **横向治理不足**：同一业务事实有多个聚合入口和多个口径，权限底座在"管理视图"这一层没有统一收口。P0 身份权限本身（登录、会话、服务端鉴权、项目可见性）是过关的，但 P0b 的"组织管理者收紧本部门"没有贯彻到团队驾驶舱/团队健康。
3. **配置与运行脱节**：系统设置页展示的配置能力（新角色、菜单、立项流）有三处没有真正接线，管理员会持续制造"配了但没生效"的困惑。
4. **遗留层没有清理完**：旧工作台、基线变更、临时任务、预警中心、两套 UI 组件，属于"为了回滚保留"却没有明确下线计划的部分，正在侵蚀产品一致性。

一句话：**这是一个 80 分业务、60 分信息架构、50 分横向权限一致性的系统。** 下一步的重点不是继续加功能，而是"收敛"。

### 8.2 目标信息架构（建议）

```
我的工作        个人四象限、日报提醒、周报确认、待我审批
需求            列表 / 详情（阶段、评审、变更、追溯）
项目            列表 / 详情（概览、任务、交付、动态）
交付            Issue / 工控软件与版本 / 升级发布 / 升级设备 / 覆盖看板
经营（部门）    页签：项目组合（现部门看板）/ 人员与日报（现部门视图）/
                     健康与预警（现团队健康）/ 待我审批（变更、验收、预警）
系统            角色 / 用户 / 组织与团队 / 审批流 / 菜单 / 令牌 / 审计
```

对应动作：

- 合并/删除：`/team/cockpit` 独立页、`/team/health` 独立页、`/reports/department` 独立页、`/reports/weekly?scope=department`、`/dashboard`、`/notifications` 一级菜单。
- 保留并升级：`/board` 作为"经营 → 项目组合"。
- 改名的看板：`/projects?view=board` → "项目视图"，避免与部门看板撞名。
- 合并"发布"叙事：软件详情写"版本评审通过 → 登记制品 → 创建升级发布（现场部署）"，把"发布"一词只留给升级发布。

### 8.3 权限与数据范围收敛（优先级最高）

1. **统一部门范围函数**：以 `workbench-service.js:L287-L324` 为模板抽出 `scopeMemberDepartments(actor)`，所有管理读接口（驾驶舱、健康、部门视图、周报部门档）必须经过它；`team:view` 只决定"能不能看经营视图"，不决定"看多大范围"。
2. **组织真相源单一化**：`teams.departmentId` 为团队归属唯一来源，用户主部门由团队推导或显式覆盖时校验一致；`departments.lead` 退役，只保留 `managerId`，团队管理页改负责人即改 `managerId`。
3. **角色与菜单合并**：角色保存时按权限自动同步 `roleMenus`，或在 `menuTreeFor` 中让 `permissionKeys` 成为唯一判据，`roleMenus` 只作为额外显式授权。
4. **负责人身份显式化**：给项目负责人一个运行时能力集（`ownerCapabilities`），或把 `project:settings`/`project:task` 的判定改为"owner 或 权限"，避免负责人被角色卡死。
5. **口径单一化**：
   - 项目进度统一为"叶子任务 BAC 加权 × 确认进度"；
   - 日报应报人统一为"本部门启用账号 + 有进行中项目任务/成员关系"；
   - 经营视图的每个指标标明"分子/分母/时间窗"，并在页脚展示（部门看板已有类似做法，可复制）。

### 8.4 建议的推进顺序（按依赖，不按时间）

| 阶段 | 内容 | 验收 |
|---|---|---|
| S0 止血 | B1/B2 数据范围；B3 审批断头；B4 角色菜单；D3/D4 死链与深链 | 部门负责人只能看到本部门；管理员能审批完所有待办；新建角色登录有菜单 |
| S1 收敛入口 | 合并经营视图四页签；去掉重复周报页签；改"看板"命名；下线 `/dashboard` | 菜单项（含父节点）从 26 个收敛到 18 个左右，同一指标只在一个地方出现 |
| S2 统一口径 | 进度/覆盖率/验收及时率单一实现；页面标注口径 | 同一项目在经营视图与项目详情显示同一进度 |
| S3 清理遗留 | 旧审批表写路径迁移、旧 UI 组件统一、需求默认链去人名 | 代码中不再出现两套组件/两套审批写路径 |

### 8.5 验收走查清单（建议直接复用）

- 系统管理员：新建角色 → 分配用户 → 该用户登录能看到菜单；开启立项审批 → 立项时真的产生审批单。
- 部门负责人：只看到本部门项目/成员/日报/预警；改团队负责人后，新负责人收到双周点检待办，旧负责人失去点检按钮。
- 项目负责人（测试工程师担任）：能编辑项目、发起启动确认、建一级任务、验收。
- 任务责任人：日报写回后，项目详情、部门看板、经营视图三处进度一致。
- 测试人员：提报 Issue → 负责人收到通知 → 修复 → 验证人不能是负责人 → 关闭/重开窗口正确。
- 发布负责人（非 admin）：能看到升级发布/设备/覆盖，能发起发布审批，审批人能在待办里终审；部门负责人能确认版本发布并看到现场覆盖。
- 普通成员：看不到空的上位机/系统菜单；能看到自己提报需求的阶段与追溯。
- 主线：需求 → 立项 → 任务 → Issue → 版本 → 发布单 → 设备覆盖，每一步都能从上一实体一键到达，且回到项目详情。

---

## 9. 评审边界与待确认

- 本次未启动服务，未做点击级验证；"空列表/死链"的判断基于路由重定向与接口返回结构，建议在 S0 修复后用真实账号复验。
- 种子数据中两个部门负责人（罗川/邵宁）与默认评审链（周扬/顾行/罗川）是演示配置，生产初始化若沿用会放大 G3。
- 未展开评审的次要模块：`/api/workspace*`（Agent 工作区，无前端）、`/api/notifications/channels`、健康度五维权重细节、EVM 计算细节；这些不影响本次结构性结论。
- 行号均以当前工作区 commit `51bb17c` 为准，后续改动需重新定位。
