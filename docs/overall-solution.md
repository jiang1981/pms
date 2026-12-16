# PMS 整体方案（R1–R8 + 链路 + Agent MCP 收拢版）

> 本轮不改代码。汇总 requirements-baseline、manager-model、progress-update、P0/P1 契约与项目模块重构方案，并并入补充需求：业务链路可追溯、Agent MCP 扩展、无 Docker 的 MCP 临时工作区与 P5+ 沙盒。
> 现状：项目列表/看板重构（原 P1）已完成；P0a 登录会话正在实现，**本方案不假设代码已改完**；P0b 及之后未开始。

---

## 0. 一页结论

- **产品**：工作台 + 8 个一级模块；一条端到端主线：需求 → 评审 → 项目 → 任务/里程碑 → 日报 → 周报 → 验收 → 发布 → 上位机升级；Issue 闭环贯穿全过程。
- **链路**：需求 ↔ 项目 ↔ 问题 ↔ 版本/发布 ↔ 升级部署 建立显式关联；详情页、动态、API 都能按链路双向下钻。
- **Agent**：扩展现有 MCP，从 4 个工具扩展到需求/项目/问题/版本/链路；工具调用绑定用户令牌或服务令牌，权限与审计与 UI 同源。设计类任务先用低权限临时工作区（只读代码、回传设计稿）；沙盒执行放 P5+。
- **权限**：RBAC + dataScope + 项目成员；三类管理者分别由组织关系、系统权限、项目关系识别，不用 `isManager`。
- **审批**：一套「固定流程 + 可配顺序节点」的审批服务，覆盖需求评审、项目变更、验收、版本发布、上位机发布；启动确认仍是确认流程，不是审批。Agent 默认只做草稿/提交，不代替审批发布。
- **进度**：保留双进度、90% 封顶、日报唯一人工来源；任务百分比由系统算，里程碑由任务派生，部门双周点检只记录快照，不反向改数。
- **技术**：模块化单体，Express 按领域拆模块；SQLite 在内网 100+ 用户、3 部门下够用，但必须 WAL、短事务、文件/制品出库；升级服务复用 Node 进程，磁盘制品 + 签名 + 灰度 + 回滚。
- **分期**：P0 身份权限 → P1 系统管理与组织权限 → P1.5 问题闭环 → P2 里程碑与部门看板 → P2.5 MCP 临时工作区 → P3 周报 → P4 工作台 → P5 上位机升级 → P5+ 沙盒执行；链路在 P2 成型，MCP 工具随各域逐步开放。
- **命名统一**：为避免与旧「项目模块 P1/P2」混淆，旧切片改称 **M0–M5**；已完成的项目列表/看板是 **M1**，程序阶段 P1 指系统管理。

---

## 1. 信息架构与端到端主流程

### 1.1 导航

**工作台**（首页）+ **8 个一级模块**：

| 模块 | 页面 | 对应需求 |
| --- | --- | --- |
| 需求 | 需求列表、需求详情、评审 | R1 |
| 项目 | 项目列表、项目详情（概览/任务/交付/动态）、立项 | R3 |
| 项目看板 | 部门统计、单项目下钻、双周点检 | R4 |
| 日报/周报 | 我的日报、日报审阅、周报确认/查看 | R5 |
| 问题 | Issue 列表、详情、验证关闭 | R6 |
| 上位机 | 软件台账、版本、发布、升级通道/设备 | R8 |
| 团队/组织 | 部门、团队、成员、负荷 | R2/R4 支撑 |
| 系统管理 | 用户、角色、权限、菜单、审批流、配置、审计 | R2 |

工作台独立于 8 个模块，作为个人行动入口（R7）。

「项目看板」与项目列表的看板视图共用同一套卡片/分组组件；区别是前者固定按部门范围并提供部门统计头与双周点检入口，不另建一套项目数据。

导航由 `menus` 表下发；无权限的菜单不显示，但服务端仍做强校验。

### 1.2 端到端主流程

| 阶段 | 谁 | 系统动作 | 产出/证据 |
| --- | --- | --- | --- |
| 需求提报 | 提报人 | 建草稿、提交评审 | 需求、期望日期、附件 |
| 需求评审 | 流程节点评审人 | 顺序节点、通过/驳回、通知 | 评审结论、意见 |
| 转项目 | 项目负责人/有 `project:create` 的人 | 从需求立项、带出需求与期望日期 | 项目、需求关联 |
| 启动确认 | 任务责任人 | 逐一确认，全部确认后锁基线 | 启动确认记录 |
| WBS/里程碑 | 项目负责人 | 两级任务、里程碑、责任人、BAC | 任务树、里程碑计划 |
| 任务推进 | 任务责任人 | 有变化才更新：剩余/检查项/阻塞/证据 | 日报条目、自报进度 |
| 验收 | 负责人/验收人 | 申请完成 → 通过/退回 | 验收记录、任务 100% |
| 项目状态 | 项目负责人 | 每周一句话状态、里程碑点检 | 状态更新、点检 |
| 部门点检 | 部门负责人 | 双周按项目记录快照 | 点检记录 |
| 周报 | 系统 + 任务责任人 | 自动汇总 → 确认 → 落盘 | 周报、确认记录 |
| 版本发布 | 软件管理员/评审链 | 版本评审 → 发布 | 版本、发布记录 |
| 上位机升级 | 发布人/设备 | 审批 → 部署通道 → 设备拉包 | 制品、升级清单、设备状态 |
| Issue 闭环 | 测试/任何提报人 → 负责人 → 验证人 | 提报 → 推送 → 处理 → 验证关闭 | Issue 事件、处理说明 |

Issue 贯穿方式：

- 可关联需求、项目、任务、版本；测试人员在任意阶段提报。
- 提报即推送负责人（站内，P1.5 加邮件/IM）；阻塞类 Issue 进入项目健康度与工作台。
- 关闭需提报人或测试负责人验证；开放/超期 Issue 进入部门看板与周报。
- Issue 不直接改任务进度；阻塞影响任务状态标记与风险，不替代验收。

### 1.3 可追溯链路与下钻

**主链**：需求 → 项目 → 问题 → 版本/发布 → 升级部署。

| 关系 | 承载方式 | 说明 |
| --- | --- | --- |
| 需求 ↔ 项目 | `projectRequirements(projectId,requirementId,isPrimary)`；保留 `projects.requirementId/mergedRequirementIds` 兼容 | 支持合并立项；一条需求可对应多个项目，一个项目有主需求与附带需求 |
| 需求 ↔ 版本 | 现有 `requirements.softwareVersionId` | 需求可直接指向目标/修复版本 |
| 项目 ↔ 问题 | 现有 `issues.projectId` | 项目详情直接列出 Issue |
| 项目 ↔ 版本 | 现有 `softwareVersions.projectId` | 项目完成后可登记/发布版本 |
| 问题 ↔ 需求/任务/版本 | 新增 `issues.requirementId / taskId / softwareVersionId`（可空） | 问题可挂到更细的实体，便于定位和统计 |
| 版本 ↔ 审批/制品/部署 | `softwareReviews`、`softwareArtifacts`、`upgradeChannelVersions`、`upgradeDeployments` | 发布审批、制品、灰度、回滚 |
| 事件 ↔ 实体 | `activityEvents(scopeType,scopeId,projectId?,type,payload)` | 事件带目标，动态可点击回到实体 |

**详情页下钻路径**：

- 需求详情：关联项目（主/合并）、相关 Issue、涉及版本；点击进入项目/Issue/版本。
- 项目详情：需求来源、交付版本、Issue 列表、升级部署；概览与交付页各有一个“链路”入口。
- Issue 详情：所属需求/项目/任务/版本；修复后关联的发布版本与升级设备。
- 版本详情：所属项目与需求链、修复的 Issue、审批实例、制品、部署通道/设备。
- 动态：每条事件显示目标实体；支持“只看本链路”过滤。
- 统一组件：`EntityLink` + `TraceBreadcrumb`；统一解析器 `GET /api/entities/:type/:id/links?depth=1..2`，详情响应也可内嵌 `links`。

---

## 2. 领域模型与新增表

### 2.1 共用实体与归属

| 实体 | 归属模块（唯一写入方） | 被谁消费 |
| --- | --- | --- |
| `systemUsers / authSessions / roles / userRoles / menus / roleMenus` | 身份与系统管理 | 全部模块 |
| `departments / teams / teamMembers` | 组织 | 权限、看板、周报、工作台 |
| `requirements / requirementReviewNodes / projectRequirements` | 需求 | 项目、工作台、周报、MCP |
| `projects / projectMembers（P1）` | 项目 | 看板、日报、周报、Issue、版本 |
| `tasks / taskAssignees / taskAcceptances` | 项目/交付 | 进度、EVM、健康度、周报、看板 |
| `projectMilestones / milestoneCheckpoints` | 项目 | 健康度、看板、周报、工作台 |
| `dailyReports / dailyReportItems` | 日报 | 周报、进度、工作台 |
| `weeklyReports / weeklyReportConfirmations` | 报表 | 部门看板、工作台 |
| `issues / issueEvents` | 问题 | 健康度、看板、周报、工作台；关联需求/任务/版本 |
| `software / softwareVersions / softwareArtifacts / upgrade*` | 上位机 | 项目交付、发布、设备、Issue 修复版本 |
| `approvalInstances / approvalNodes` | 审批 | 需求、项目变更、验收、版本、升级 |
| `activityEvents` | 平台 | 项目动态、周报、工作台、审计、链路 |
| `notifications / notificationOutbox` | 平台 | 全部模块 |
| `workItemStates` | 工作台 | 仅工作台；待办本身实时派生 |
| `apiTokens / mcpToolCalls` | 平台/Agent | MCP 身份绑定与调用审计 |
| `codeRepositories / workspaceJobs / workspaceArtifacts` | Agent/平台 | MCP 临时工作区、需求附件、审计 |
| `sandboxWorkers`（P5+） | Agent/平台 | 沙盒执行扩容 |

### 2.2 新增表清单（按域）

| 域 | 新增 |
| --- | --- |
| 身份 | `authSessions`、`loginAttempts`、`menus`、`roleMenus`、`userRoles`、`delegations` |
| 组织 | `departments.managerId / parentId`、`teams.managerId`、`projectMembers`（P1） |
| 需求 | `requirements.departmentId / requesterId`（评审节点已有） |
| 链路 | `projectRequirements`；`issues.requirementId / taskId / softwareVersionId`；复用 `requirements.softwareVersionId`；`upgradeDeployments` |
| 项目 | `projects.departmentId`、`projectMilestones`、`milestoneCheckpoints`、`projectStatusUpdates`、`managementCheckins` |
| 进度/报表 | `weeklyReportPolicies`、`weeklyReports`、`weeklyReportItems`、`weeklyReportConfirmations` |
| 问题 | 复用 `issues / issueEvents`，补关联列、索引与订阅；不另建主表 |
| 交付/升级 | `softwareArtifacts`、`upgradeChannels`、`upgradeChannelVersions`、`upgradeDeployments`、`upgradeDevices`、`upgradeEvents` |
| 审批 | `approvalInstances`、`approvalNodes`（新流程用；旧三条流程先适配） |
| 平台 | `activityEvents`、`notificationOutbox`、`workItemStates`、`savedViews`（P1 可选） |
| Agent | `apiTokens`、`mcpToolCalls`、`codeRepositories`、`workspaceJobs`、`workspaceArtifacts`；P5+ 加 `sandboxWorkers` |

### 2.3 共用规则

- **一个实体只有一个写入模块**，其他模块通过 service 读取，禁止跨模块直接改表。
- **事件统一**：原 `projectEvents` 扩展为 `activityEvents(scopeType, scopeId, projectId?, type, actor, payload, createdAt)`；项目、部门点检、周报、Issue、版本共用，不再各建动态表。
- **成员冻结**：`projectMembers` 明确在 **P1** 落地；P0b 只用 `projects.owner` + 现有关系人（任务/需求/Issue/变更参与），不建成员表、不提前做项目角色。
- **密码冻结**：以 P0 已实现的 Node `crypto.scrypt` 为准（`N=16384,r=8,p=1`）；requirements-baseline 中的 bcrypt/argon2 表述作废。
- **待办不落库**：工作台待办实时派生，只存 `workItemStates`（稍后/完成/象限调整）。
- **状态不复制**：项目健康、进度、验收状态只存源头；周报/看板/工作台读取时计算，避免双写。
- **链路单一事实源**：需求—项目用 `projectRequirements`，问题用显式关联列，版本用 `softwareVersions.projectId` + 部署表；不另建“链路表”，读模型按关系聚合。`mergedRequirementIds` 只做历史兼容。
- **Agent 不绕过业务层**：MCP 只调 API/service，不直连数据库；身份、权限、审计与 UI 同一套。

---

## 3. 统一权限与审批

### 3.1 权限模型

```text
有效权限 = RBAC 角色权限并集 ∪ 项目成员能力
数据可见 = dataScope（all / departmentAndSub / department / project / self）
          ∪ 项目关系（负责人/成员/参与人）
```

- 权限码沿用现有 24 个；P1 增加 `system:menu`。
- 数据范围规范为 5 档；旧 `involved → project`、`owned → self`。
- 写权限与可见性分离：可见不代表可改；项目写操作仍要求负责人/项目成员 + 权限码。
- 部门负责人默认对本部门项目只读；项目内写权限 P1 后来自 `projectMembers`，P0b 仍来自 `projects.owner`。
- 系统管理员暂保留 `all`（已确认）；P1 可再拆 `systemAdmin` 与 `superAdmin`。

### 3.2 三类管理者落库

| 类型 | 识别 | 落地 | 权限边界 |
| --- | --- | --- | --- |
| 组织管理者 | `departments.managerId`（P0b）；`departmentManagers`（P1） | P0b 回填；P1 多负责人/代理 | 本部门项目/日报/周报只读 + 流程节点；不改任务 |
| 系统管理者 | RBAC `system:*` | 现有 admin 角色；P1 菜单/流程管理 | 账号、角色、菜单、审批流、配置、审计 |
| 项目管理者 | `projectMembers(role=owner/manager/test_lead)` | P0b 仅 `projects.owner`；P1 完整成员 | 单项目拆任务、分派、验收、成员、指标 |

### 3.3 审批流

**一条审批服务，五个流程键**：

| flowKey | 触发 | 节点 | 结果 |
| --- | --- | --- | --- |
| `requirementReview` | 需求提交 | 需求评审链（可配顺序节点） | 通过/驳回 |
| `projectInitiation` | 需求评审通过后立项（可选） | 立项节点（默认复用需求评审结论，可配 1–3 节点） | 通过后创建项目 |
| `projectChange` | 启动后周期/结构/负责人变更 | 变更评审链 | 通过/驳回 |
| `taskAcceptance` | 任务申请完成 | 默认 1 节点验收（可配） | 通过/退回 |
| `softwareRelease` | 版本提交发布 | 版本评审链 | 通过/驳回 |
| `upgradePublish` | 升级包部署到通道 | 发布审批（复用版本链或独立链） | 通过/驳回 |

- 启动确认是「全员确认」流程，不是审批；不进入审批引擎。
- 立项默认以需求评审通过为准；只有组织要求独立立项审批时，才启用 `projectInitiation`，避免每个项目多一道形式审批。
- 引擎最小能力：顺序节点、任一评审人通过、通知节点自动过、驳回终止、发起人撤回、催办、审计。
- 不做：条件分支、并行网关、会签比例、动态加签。
- 候选人来源：流程角色、部门负责人、项目角色；审批人必须有节点权限，不能审批自己发起的单据。
- 旧的需求/项目变更/版本评审继续用现有实现，通过 `approvalService` 适配；新流程用通用表，避免再造一套。

---

## 4. 进度与报表体系

| 对象 | 口径 | 来源/依赖 | 展示 |
| --- | --- | --- | --- |
| 任务自报 | 剩余工时/检查项/数量/0-100/50-50 | 日报条目；有变化才更新 | 任务抽屉、项目详情 |
| 任务确认 | `min(自报, 90)`；验收通过 100 | 验收 | 主口径 |
| 任务状态 | `todo/in_progress/done` 推导；阻塞独立 | 确认进度 + 验收 | 列表/看板 |
| 里程碑 | 关联叶子任务确认进度加权 | 任务 | 里程碑视图；不参与项目百分比 |
| 项目 | 叶子任务 BAC 加权确认进度；自报同期 | 任务 | 列表/看板/周报 |
| 部门 | 本部门项目聚合 + 双周点检快照 | 项目 + 点检 | 部门看板 |
| 周报 | 日报/任务/里程碑/状态/点检/Issue 的只读汇总 | 上述数据 | 周报页；确认后锁定 |
| EVM/健康 | BAC/AC/剩余 + 五维 | 任务、Issue、日报、里程碑 | 详情/看板 |

关键规则：

- 不新增手工项目百分比；任务百分比永远是计算结果。
- 里程碑不双计权；项目完成仍以全部叶子任务验收通过为准。
- 部门点检只读快照，写入 `managementCheckins` 与 `activityEvents`，不反向改任务。
- 周报只确认不重写；任务责任人确认，项目负责人发布，部门负责人查看。
- 更新节奏：任务有变化才更新；项目每周一次状态；部门每双周点检；周报按项目周/双周。
- 防虚报：双进度、90% 封顶、验收证据、剩余增加必填原因、点检复核、人工健康覆盖需原因。

与 R4/R5/R7 的衔接：

- **R4**：部门层看健康分布、确认 vs 计划、里程碑按期率、点检覆盖率、逾期/阻塞、Issue 状态；下钻单项目看进度、成熟度、EVM、里程碑、Issue、最近状态与点检。
- **R5**：自动生成周报草稿，包含完成/延期/阻塞/验收/Issue 变化；确认后落盘。
- **R7**：四象限由截止/逾期/SLA + 优先级/严重度/健康/里程碑信心生成；待更新、待验收、待确认、待点检均可内联处理。

---

## 5. 技术架构

### 5.1 模块化单体

`server/index.js` 只保留应用装配；按领域拆：

```text
server/modules/
  auth/ org/ requirements/ projects/ tasks/ milestones/
  reports/ issues/ software/ upgrade/ approvals/ workbench/
  traceability/ notifications/ platform/
```

- 每个模块：router + service + repository；跨模块只调 service，不直接写对方表。
- `db.js` 只负责连接、迁移、备份；迁移版本化。
- 先行为不变地拆项目路由，再改业务；避免“拆文件+改逻辑”同时进行。

### 5.2 前端分层

- **统一规范**：所有页面与控件遵循 `/trae/shared/agv2_06e0c700e4376f897d9ebb1c389b6482a276a3dd/pms-requirements/frontend-style-guide.md` 的 token、控件规则、页面模板与加载/空/错状态；每期结束做一致性走查。
- App Shell：会话、菜单、路由守卫、错误边界。
- Pages：按 8 模块；Page 只编排，不写业务计算。
- Feature Components：任务抽屉、里程碑、验收、周报、点检、升级通道。
- Shared：UI 组件、图表、API client、权限 hooks、格式化。
- 重页面继续路由级代码分割；`ProjectDetail` 拆概览/任务/交付/动态/抽屉，目标详情包 gzip < 250KB。

### 5.3 SQLite（100+ 用户、3 部门）

- 开启 WAL、`busy_timeout=5000`、外键；写事务短小；批量任务放低峰。
- 会话、菜单、列表、看板走索引；列表先分页再算健康度，避免逐项目 N+1。
- 附件、升级包不进 SQLite；数据库只存元数据与校验和。
- 每日备份 + 迁移前备份；保留 30 天；定期 `VACUUM`/快照。
- 100+ 用户主要是读，单写足够；若出现持续写锁等待或 P95 明显恶化，再评估 PostgreSQL，不提前拆库。
- 清理两套 SQLite 驱动，统一一套。

### 5.4 文件与制品

- 普通附件：`data/uploads`，DB 存路径、原名、大小、哈希；下载走会话或短时签名 URL。
- 升级制品：`data/artifacts` 或 NFS；按 `softwareId/version/platform` 分层；DB 存 `sha256/signature/size`。
- 备份：数据库 + 上传目录 + 制品目录分开备份；制品可重建校验。

### 5.5 通知

- 站内通知沿用现有 `notifications`；新增 `notificationOutbox` 做异步投递。
- 邮件 SMTP、IM Webhook 由 outbox worker 重试；失败不阻塞业务事务。
- 用户可配置通知偏好；审批、验收、Issue 指派、点检到期、周报确认默认开启。
- 内网私有化，不依赖外部 SaaS。

### 5.6 升级服务器

- 复用 pms Node 进程：`GET /api/upgrade/check`、`GET /api/upgrade/download/:artifactId`、`POST /api/upgrade/heartbeat`。
- 清单：版本、通道、是否强制、最低版本、URL、sha256、签名、发布说明。
- 通道：stable/beta；灰度按设备哈希百分比或设备分组；支持暂停、回滚到上一版本。
- 设备令牌认证；心跳记录当前版本、升级结果、失败原因；管理端可查看覆盖率。
- 发布门禁：项目完成 + 版本审批通过 + 制品签名校验；回滚也留审计。

### 5.7 Agent MCP

**定位**：现有 `mcp-server`（stdio）继续作为 Agent 入口，只调用 PMS HTTP API；不直连 SQLite，不复制业务逻辑。

**现有 4 个工具**（保留名称与语义）：

| 工具 | 作用 |
| --- | --- |
| `get_my_workspace` | 读取我的工作台 |
| `list_my_tasks` | 查询我的任务 |
| `get_project` | 读取项目详情摘要（P2 增加链路链接） |
| `create_issue` | 登记 Issue |

**与现有工具的关系**：不重命名、不改变已有入参语义；`get_project` 只新增可选 `links` 字段，`create_issue` 只新增可选 `requirementId/taskId/softwareVersionId`；旧调用保持可用。

**新增工具能力清单**（只列作用）：

| 域 | 读工具 | 写工具 |
| --- | --- | --- |
| 需求 | `list_requirements`、`get_requirement` | `create_requirement`、`update_requirement_draft`、`submit_requirement` |
| 项目 | `list_projects`、`get_project`、`get_project_timeline`、`get_project_health` | `create_project`、`update_project`（不含审批类状态） |
| 任务/进度 | `list_project_tasks`、`get_task` | `create_task`、`update_task`、`add_task_progress`（写入当日日报条目） |
| 问题 | `list_issues`、`get_issue` | `create_issue`、`update_issue`、`verify_issue` |
| 版本/发布 | `list_software_versions`、`get_software_version` | `create_software_version`、`submit_version_review` |
| 链路 | `get_entity_links`（需求/项目/问题/版本/部署） | 无 |
| 部门/周报/工作台 | `get_department_board`（P2）、`list_weekly_reports`、`get_weekly_report`（P3）、`get_my_workspace` | `confirm_weekly_report`（P3，本人） |
| 升级 | `list_upgrade_deployments`、`get_upgrade_device_status`（P5） | 无；发布/回滚仍走 UI 审批 |

**明确不开放**（MVP）：

- 用户、角色、菜单、权限、审批流配置等系统管理工具。
- 代替人做审批决策、发布、回滚、删除、批量归档。
- 任意 SQL、任意 HTTP 代理、绕过 service 的写表工具。

**鉴权**：

- 推荐每用户 `apiTokens`：`tokenHash、userId、scopes、expiresAt、revokedAt、lastUsedAt`；Agent 用 `PMS_MCP_TOKEN` 传入，服务端解析为用户身份。
- 兼容服务令牌：`PMS_SERVICE_TOKEN` → `service:<name>` 审计身份，权限由绑定角色决定，仅用于自动化/CI。
- `x-pms-user` 只在 `PMS_AUTH_MODE=dual` 且受信网段可用，不作为长期 Agent 身份。
- 工具不接受 `actor` 参数覆盖身份；所有权限校验复用 HTTP 的 `requirePermission`、dataScope、项目成员。
- Token 只显示一次，支持吊销、到期、按域 scope（如 `requirements:read`、`issues:write`）。

**审计**：

- 新增 `mcpToolCalls`：`id, requestId, toolName, actor, tokenId, argsDigest, entityType, entityId, status, durationMs, createdAt`。
- 参数只存摘要/脱敏后的关键字段，不存完整敏感内容；写操作同时写业务审计与 `activityEvents`。
- 按 token + 工具限流；写工具单独配额；异常/越权调用记录失败原因。
- 链路工具只返回调用者可见的实体，避免通过 Agent 枚举全量数据。

### 5.8 MCP 临时工作区与沙盒执行

**结论**：MVP 只需要「临时工作区」，不需要沙盒。沙盒执行是 P5+ 的独立项，只有要跑代码、构建、测试、生成补丁时才引入。

#### 5.8.1 临时工作区（P2.5，MVP）

**定位**：Agent 领到需求后，在低权限临时目录拉取代码、阅读、写设计稿，再回传需求草稿/附件。只读代码、只写文档，**不执行 shell、构建、测试，不提交代码**。

**后端形态**：

- 跑在 **一个普通工作节点或现有构建机** 上即可，不要求独立 worker VM，不要求 `nsjail/cgroups`。
- 低权限服务账号 `pms-workspace`；每任务独立临时目录 `/var/lib/pms/workspaces/<jobId>`，权限 `0700`，任务结束删除，不复用。
- 仓库：本地 **裸镜像** 优先；必须走远端时用 **短期只读令牌/部署密钥**，仓库 allowlist、分支固定。
- 出网：默认拒绝，只放行内网 Git；工作区服务与 pms API 同机时产物走 localhost，不同机时仅额外放行 pms 上传端点；不监听公网端口。
- 配额：单任务磁盘 5 GB、文件数 20,000、TTL 60 分钟；每用户 1 个活跃工作区，全局 2–4 个；超时/超额直接终止。
- 清理：定时器 + 启动对账；删目录、清临时文件、吊销令牌；产物只留在 pms 附件区。

**最低配置建议**：4 vCPU / 8 GB 内存 / 100 GB 可用磁盘，2–4 并发；可与构建机复用，但构建任务忙时让路。100+ 用户、3 部门下按每天 10–20 个设计任务足够，不需要为 MVP 采购新机器。

**新增表**：

- `codeRepositories`：仓库 allowlist、地址、默认分支、认证引用（不存明文）、启用状态。
- `workspaceJobs`：需求/项目、发起人、token、仓库/分支/commit、状态、工作目录、配额、TTL、错误码。
- `workspaceArtifacts`：job、文件名、MIME、大小、SHA-256、存储路径、对应 `attachments`。
- `mcpToolCalls` 增加 `workspaceJobId/artifactId` 目标；`sandboxWorkers` 只在 P5+ 引入。

**MCP 工具（只列能力）**：

| 工具 | 作用 |
| --- | --- |
| `create_workspace` | 为某需求创建临时工作区，绑定发起人、仓库、TTL |
| `get_workspace` | 查看状态、剩余时间、磁盘/文件数 |
| `destroy_workspace` | 主动销毁并清理 |
| `list_repositories` | 列出 allowlist 仓库 |
| `clone_repo` | 从镜像/内网 Git 拉取指定分支 |
| `list_files` / `search_code` | 浏览目录、按关键词检索代码 |
| `read_file` | 读取工作区文本文件（限大小/路径） |
| `write_file` | 仅写设计文档/笔记（文本，限大小） |
| `submit_design` | 提交设计稿与附件到需求，生成草稿 |

**安全要点**：

- 工具只认每用户 `apiTokens`，不接收 `actor` 覆盖；`create_workspace` 校验需求可见性与项目成员关系；scope 至少 `workspace:create/read/write/submit`、`repo:read`。
- 无任意 shell、无任意 HTTP 代理、无公网；`clone_repo` 只允许 allowlist；`read_file/write_file` 禁止路径穿越与符号链接逃逸。
- 不注入 pms 数据库、会话、审批或制品密钥；仓库令牌按 job 发放、只读、短 TTL。
- 产物仅 `md/txt/pdf/png/jpg`，单文件 10 MB、单任务 50 MB；禁止可执行文件与压缩炸弹；文件名净化并计算 SHA-256。
- 审计：每次工具调用写 `mcpToolCalls`；`workspaceJobs` 记录仓库、commit、起止、磁盘/文件数、退出原因；`submit_design` 校验需求可编辑后写附件与 `activityEvents`。
- 仓库内容是**不可信输入**：可能有提示注入；工作区无密钥，设计稿必须人工确认后才可成为需求正式附件。

#### 5.8.2 沙盒执行（P5+，独立项）

- **触发条件**：只有需要运行代码、构建、测试、生成补丁/MR 草稿时才做；MVP 不做。
- **隔离升级**：引入 `nsjail/bubblewrap` 或 cgroups v2 + `rlimit`，必要时专用 worker VM；仍无 Docker。
- **部署边界**：worker VM 不与 pms 同机；每任务独立系统用户/目录；网络默认 deny，只放行内网 Git/制品端点；TTL 与资源上限更严格；构建类默认 1 VM 同时 1 个 job。
- **表与工具**：新增 `sandboxWorkers`，`workspaceJobs` 增加 `mode=sandbox`；新增 `run_build`、`run_test`、`submit_patch` 等工具；仍不自动合并、不自动发布。
- **扩容**：P5+ 再按实际构建任务评估 2 台 8 vCPU/16 GB/200 GB 级别的 worker；MVP 不预留。

#### 5.8.3 分期与降级

- **P0a 必须先完成 `apiTokens` + `mcpToolCalls`**；没有身份与审计，不开放工作区。
- **P2.5**：临时工作区 + 设计稿回传；不改 M1 列表和链路模型。
- **P5+**：沙盒执行独立立项，不与 P5 升级捆绑。
- 无本地镜像：内网 Git 用 HTTPS + 短期只读令牌；不支持则用只读部署密钥；自签证书导入工作节点 CA。
- 无配额工具：定时 `du`/文件数检查 + 超限终止，不依赖 cgroups。
- P5+ 无 `nsjail/bubblewrap`：降级 `systemd-run` + cgroups；再不行一台 VM 只跑 1 个 job，靠 VM 快照/重装隔离。

---

## 6. 数据迁移与上线

### 6.1 顺序

1. 备份数据库与文件目录。
2. **P0a**：建认证/会话/菜单表，生成初始凭据，`PMS_AUTH_MODE=dual` 上线；前端切会话；MCP 改用用户令牌并记录调用审计。
3. 观察 header 兜底流量，切 `session`；移除默认用户回退。
4. **P0b**：部门字段、项目部门、`teamManager` 收紧、列表/看板部门范围。
5. P1：多角色、项目成员、菜单/审批流管理。
6. **P2.5**：在普通工作节点/构建机部署临时工作区服务，只开设计闭环；P5+ 再评估沙盒执行与独立 worker。
7. P3–P5 按阶段推进。

### 6.2 兼容

- 旧路由：`/projects/new`、`/projects/:id/cockpit`、`?tab=documents|journey|daily`、`/acceptances` 保留重定向/别名。
- 旧接口：P1 列表无参保持旧结构；新接口并行一个迭代。
- 身份：`x-pms-user` 只在 `dual` 且受信网段可用；附件 `?user=` 在会话模式忽略；MCP 改用户令牌（`apiTokens`），自动化用服务令牌。
- 部门回填：`departments.lead → managerId`；`systemUsers.departmentId` 从 activeTeam/teamMembers；`projects.departmentId` 按负责人部门；无部门/冲突出报告。
- 链路回填：`projects.requirementId` 与 `mergedRequirementIds` 拆入 `projectRequirements`（主需求 `isPrimary=1`，其余 0，去重）；Issue 的历史 `projectId` 保留，`requirementId/taskId/softwareVersionId` 允许为空、后续人工补挂；版本补 `projectId` 后再进入链路。
- 迁移只增不删；归档/删除改软删；每阶段可回退（保留旧接口/旧字段一个迭代）。

### 6.3 P0a 进行中的注意事项

- 本方案不假设 P0a 已完成；若实际实现的表名/字段与 P0 契约不同，以契约为准回写，不另起一套。
- P0a 未完成前，P0b 的部门可见性不能上线；P1.1 也只能先写契约，不能按会话身份改列表实现。
- 现有 M1 列表仍按 header 身份运行；P0a 完成后由 P1.1 统一切换。
- MCP 必须在 P0a 内完成令牌绑定；否则 session 模式一切换，Agent 工具立即 401。P0a 若已在实现中，追加 `apiTokens/mcpToolCalls` 与鉴权分支，不改变已完成部分。
- P0a 只做令牌/审计，不包含工作区或沙盒；临时工作区在 P2.5 部署在普通节点，P5+ 才评估沙盒隔离。

---

## 7. 分期与统一验收

| 阶段 | 内容 | 用户可感知 | 验收口径 | 依赖 |
| --- | --- | --- | --- | --- |
| **P0a**（进行中） | 登录/会话/CSRF/密码/菜单下发/种子账号；MCP 令牌绑定与调用审计（现有 4 工具） | 登录页、按角色菜单、401/403；Agent 仍可安全工作 | 登录/登出/锁定/改密/会话过期；无 header 默认用户；菜单与权限一致；MCP 无匿名调用 | 无 |
| **P0b** | 部门、项目部门、department 范围、teamManager 收紧 | 部门负责人只看到本部门 + 自己负责/参与 | 部门回填报告；列表/看板/详情一致；跨部门拒绝 | P0a |
| **P1** | 用户/角色/菜单/权限/审批流；多角色、projectMembers、代理最小版、`apiTokens` | 管理员可配角色/菜单/流程；项目内可设经理/测试负责人；可发 Agent 令牌 | 权限变更免发版；一人多角色；项目成员边界正确；令牌可吊销 | P0 |
| **P1.5** | 问题闭环：测试成员、邮件/IM 推送、SLA、验证关闭；MCP Issue 工具 | 提报即通知；超期升级；提报人可验证；Agent 可查/建/更新问题 | 通知可达；SLA 生效；Issue 事件完整；Agent 越权被拒 | P0 |
| **P2** | 里程碑、任务快速更新、项目状态、部门双周点检、部门看板、详情分层；链路关系与 `get_entity_links` | 任务 1 分钟更新；项目经理每周一句话；部门双周点检；看板可下钻；详情可沿链跳转 | 双进度/90% 不变；里程碑不双计权；点检留痕；详情 4 页签；链路双向可达 | P0b/P1 |
| **P2.5** | MCP 临时工作区：低权限账号、临时目录、拉码、阅读、写设计稿、回传需求附件 | Agent 可在临时目录读代码并产出设计稿；人工确认后入需求 | 无沙盒/无 Docker；只读代码；无 shell/构建；配额/TTL/审计生效 | P0a/P1 |
| **P3** | 周报自动汇总、责任人确认、落盘、部门查看；MCP 周报工具 | 周报自动生成，确认后锁定；Agent 可读/本人确认 | 周报可回溯日报/任务/验收；确认记录完整 | P2 |
| **P4** | 四象限工作台；MCP 工作台工具 | 一屏看清先做什么，可内联处理 | 待办来源齐全；计数一致；稍后/完成可用 | P3 |
| **P5** | 制品库、升级服务、灰度、设备心跳、回滚；MCP 升级只读工具 | 审批通过后正式推送；可灰度/回滚；Agent 可查部署状态 | 签名校验；灰度比例；设备版本可追踪 | P1/P2 |
| **P5+** | 沙盒执行：改代码、构建/测试、补丁/MR 草稿（单独立项） | Agent 可在隔离沙盒完成可验证改动，但不自动合并/发布 | 隔离生效；构建可复现；无密钥；补丁需人工评审 | P2.5 |

### 7.1 与已完成 M1、进行中 P0a 的衔接

- 已完成的是 **M1 项目列表/看板**（原 P1 契约）；程序阶段 P1 指系统管理，两者不是同一层。
- M1 契约升级为 **P1.1（M1 契约 v1.1）**，全文见 `/trae/shared/agv2_06e0c700e4376f897d9ebb1c389b6482a276a3dd/pms-p1/pms-p1.1-contract.md`，回写：
  - 身份从 `x-pms-user` 改为会话（`dual` 过渡）；
  - 列表/看板增加 `departmentId` 字段与筛选、`dataScope`、`canViewAll` 语义；
  - 快速创建默认负责人部门；批量跨部门逐项拒绝；
  - 401/403 与错误码；
  - 旧无参列表接口仍保留一个迭代。
- P0b 落地前，M1 继续按 header 身份运行；P0b 后不改页面结构，只切换身份与范围。

### 7.2 项目模块切片映射（旧编号改称 M）

| 旧称 | 新称 | 内容 |
| --- | --- | --- |
| 原 P1 | **M1** | 项目列表/看板/我的视图/批量/快速创建（已完成） |
| 原 P2 | **M2** | 详情分层、任务抽屉、验收收件箱（并入程序 P2） |
| 原 P3 | **M3** | 状态机与权限收口（并入 P0b/P1） |
| 原 P4 | **M4** | 活动流与视图收藏（并入 P2/P3） |
| 原 P5 | **M5** | 度量增强（并入 P2/P4） |

### 7.3 链路与 MCP 的增量影响

- **P0a（进行中）**：MCP 令牌绑定与 `mcpToolCalls` 审计应并入 P0a；否则会话切换后现有 4 个工具会 401。若 P0a 已提交但未含 MCP，作为 P0a 的补丁，不另起阶段。
- **P1.1（M1 契约）**：只回写会话身份、`departmentId`、`dataScope`、批量/快速创建部门规则、401/403；**不**把链路字段塞进列表契约。MCP 通过独立接口，不影响 M1 列表结构。
- **M1**：列表/看板不变；`get_project` 摘要的链路扩展放 P2，避免 M1 返工。
- **P2**：建 `projectRequirements`、Issue 关联列、版本/部署关联；补历史数据回填；上线 `get_entity_links` 与详情页链路入口；`get_project` 返回 `links`。
- **P2.5**：MCP 临时工作区，不改 M1 列表和链路模型；只新增 `codeRepositories/workspaceJobs/workspaceArtifacts` 与设计稿附件；依赖 P0a 的令牌与审计，不需要独立 VM。
- **P3/P5**：周报与升级的 MCP 工具按域开放；审批、发布、回滚仍只允许 UI 人工操作。
- **P5+**：沙盒执行独立立项，不与 P5 升级捆绑；只有跑代码/构建/测试/补丁时才引入隔离。

### 7.4 本轮收口与待补

**本轮已收口**：

- P0 契约新增每用户 `apiTokens`、`mcpToolCalls`、令牌签发/吊销/过期与 Bearer 鉴权；服务令牌只给自动化。
- MCP 实现说明改为 Bearer 令牌，不再使用 `PMS_MCP_ACTOR` / `x-pms-user`。
- 冻结 `activityEvents`（`projectEvents` 只作历史别名）、`projectMembers` 放 P1、密码哈希用 scrypt。
- 新写 P1.1 项目列表/看板契约，合并会话身份、部门字段、五档 dataScope、`canViewAll`、批量与快速创建部门规则、401/403。
- 前端规范已产出：`/trae/shared/agv2_06e0c700e4376f897d9ebb1c389b6482a276a3dd/pms-requirements/frontend-style-guide.md`。

**本轮未收口（下阶段前必须补）**：

- P1 前：审批引擎实例/节点 API 与状态机；系统管理的菜单 CRUD、审批流配置、最后管理员保护、离职交接。
- P2 前：项目状态机；里程碑/点检/项目状态更新/部门看板的接口、唯一键与聚合字段。
- P3 前：日报部门快照；周报状态机、生成幂等、02:00/09:00 调度、异议/重开。
- P5 前：升级通道/设备/回滚状态机；设备认证与项目完成豁免。
- 全程：迁移回退卡、阶段冒烟/CI 门禁、前端一致性走查。

---

## 8. 风险、冲突统一与剩余确认

### 8.1 前序文档冲突的统一结论

| 冲突 | 统一结论 |
| --- | --- |
| 旧项目方案 P1/P2 与程序 P0–P5 重名 | 旧切片改称 M0–M5；M1=已完成的列表/看板；程序 P1=系统管理 |
| `projectEvents` 只服务项目，部门点检/周报也要用 | 统一为 `activityEvents`；`projectEvents` 只作历史别名或删除，新写入一律 `activityEvents` |
| P0 契约 `department` 与 P1 契约 `canViewAll` 两套 | P1.1 统一五档 `dataScope`，`canViewAll` 仅 all 为 true；P0b 旧值 `involved/owned` 映射 `project/self` |
| 项目成员表何时建 | 冻结在 P1；P0b 只用 owner + 关系人，不建 `projectMembers` |
| 密码哈希算法 | 以 P0 已实现的 `crypto.scrypt` 为准；bcrypt/argon2 表述作废 |
| P1 契约仍是 header 身份 | 已新写 P1.1 全文，替换 `x-pms-user` 与缺省身份假设；M1 旧契约只作历史基线 |
| `teamManager` 是否改名 | 保留 key，展示名「部门负责人」；不重命名，避免破坏种子与权限 |
| 部门负责人能否看日报/周报 | P0b/P2 只做项目范围；日报/周报部门范围在 P3 |
| 验收是否走审批引擎 | 默认 1 节点，复用审批服务；不建独立验收引擎 |
| 项目状态更新 vs 周报 | 状态更新是输入，周报是只读汇总，不重复录入 |
| 项目点检 vs 部门点检 | 项目负责人周状态、部门负责人双周点检，两级记录分开 |
| 需求—项目是单字段还是多对多 | 新增 `projectRequirements`；保留 `projects.requirementId/mergedRequirementIds` 只做兼容 |
| MCP 继续用 header 还是令牌 | 用户 `apiTokens` 为主；服务令牌用于自动化；header 仅在 `dual` 过渡 |
| P0 契约 MCP 只有服务令牌 | 已更新为 P0a 补丁：每用户 `apiTokens` + `mcpToolCalls`；服务令牌只给自动化 |
| Agent 能否代替人审批/发布 | 已确认不允许；只做草稿、提交、查询、非审批类更新 |
| 沙盒是否用 Docker | MVP 不做沙盒，只用临时工作区；P5+ 才引入 `nsjail/cgroups` 或独立 VM，仍不用 Docker |

### 8.2 主要风险

1. **SQLite 写并发**：100+ 用户读为主可控；写锁等待恶化时再迁 PostgreSQL，不提前拆。
2. **凭据分发**：P0a 全员初始密码必须可控分发；否则上线即全员锁死。
3. **部门范围收紧**：罗川/邵宁从全局变本部门，需提前沟通并用迁移报告核对。
4. **详情与子资源越权**：项目/需求/日报/Issue 的详情、导出、附件都要统一可见性校验。
5. **MCP/脚本断裂**：header 切会话后需用户令牌/服务令牌；双轨窗口要有监控。
6. **升级安全**：制品签名、设备令牌、灰度与回滚必须同时上线，不能只做下载。
7. **周报变成二次填表**：必须自动草稿，只让责任人确认；否则前功尽弃。
8. **无自动化测试**：P0a 起至少补登录/权限/列表/详情/验收/周报六条冒烟；否则多期叠加回归风险高。
9. **链路数据漂移**：合并立项/补录 Issue/版本回填若只写 JSON 或只写新表，会出现“详情看得到、动态点不到”；必须迁移 + 双读校验。
10. **Agent 越权/令牌泄露**：MCP 令牌按用户、可吊销、限流；高危动作默认关闭；审计要能还原“谁通过哪个 Agent 做了什么”。
11. **工作区目录逃逸**：`read_file/write_file` 必须防路径穿越与符号链接；工作区使用独立低权限账号与 `0700` 目录，不执行代码。
12. **仓库令牌与提示注入**：令牌按 job、只读、短 TTL；仓库内容视为不可信，工作区无密钥，设计稿人工确认后才入需求。
13. **清理失败与磁盘耗尽**：TTL 终止 + 定时对账；每用户/全局并发上限；磁盘/文件数配额，孤儿 job 告警，避免占满工作节点。
14. **P5+ 沙盒风险**：一旦执行代码，逃逸、内核漏洞、构建资源耗尽风险显著上升；必须独立立项、独立验收，不与 MVP 混做。

### 8.3 剩余需要确认的问题

业务与技术拍板已确认（含 Agent 边界、每用户令牌、设备令牌、制品本地盘 + NAS、周报时点）。仅临时工作区实施口径待确认：

1. **MVP 工作节点最低配置与放置**：建议 4 vCPU/8 GB/100 GB 可用磁盘，2–4 并发；可复用现有构建机，不需要独立 VM；影响并发与构建机排期。
2. **内网 Git 认证**：优先 HTTPS + 短期只读令牌；不支持则用只读部署密钥；影响 clone 实现与密钥管理。
3. **设计稿是否直接入需求**：建议 `submit_design` 只生成草稿，需人工确认后转为正式附件；影响 Agent 产出责任。

如无异议，按 P0a → P0b → P1 推进，P1.1 契约与 P0a 实际实现同步回写。
