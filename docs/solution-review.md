# PMS 整体方案结构化完整性审查

> 审查日期：2026-12-16。本轮只做审查，不改代码。
> 审查对象：`overall-solution.md`、`requirements-baseline.md`、`manager-model.md`、`progress-update.md`、`pms-p0-contract.md`、`pms-p1-contract.md`；并参考 `pms-mcp-tools-design.md`。
> **前端规范 `frontend-style-guide.md` 未找到**：共享目录与工作区均无该文件。这是一个独立缺口，见 G3。

**判定口径**：
- **已覆盖**：有明确模型/流程/接口或验收口径，可直接开发。
- **部分**：方向已定，但缺字段、状态机、接口、异常或验收细节，开发会卡住。
- **缺失**：方案中找不到对应落地内容。

---

## 1. 需求覆盖矩阵

### 1.1 R1–R8 与两条补充要求

| 条目 | 方案证据 | 阶段 | 结论 | 缺口/说明 |
| --- | --- | --- | --- | --- |
| R1 需求管理 | overall §1.2 需求提报/评审、§3.3 `requirementReview`；requirements-baseline R1 | 已有 + P1 | **已覆盖** | 内部提报、评审、阶段可见已有；**阶段 SLA/催办未落地**，外部提报明确不在范围 |
| R2 系统管理 | overall §1.1 系统管理、§3.1/§3.2、§3.3；pms-p0 §7 菜单、§9 权限改造；P1 | P0/P1 | **部分** | 登录、菜单下发、角色权限有；**菜单 CRUD、审批流配置接口、最后管理员保护、离职交接清单**未写进 overall/P1 契约 |
| R3 项目管理 | overall §1.2、§4、§7；P2；progress-update §2/§4 | 已有 + P2 | **部分** | 任务/双进度已有；**里程碑、点检、项目一句话状态只有表与交互方向，缺 API/状态机/唯一性约束**；`projectMembers` 在 P1 |
| R4 项目看板 | overall §1.1 项目看板、§4、P0b/P2；pms-p0 §12.3/§12.4 | P0b/P2 | **部分** | 部门范围、列表/看板复用已明确；**部门统计聚合、单项目下钻、导出、点检覆盖率**缺接口与字段级契约；PMO 角色未映射 |
| R5 日报管理 | overall §1.2 周报、§4、P3；progress-update §4.2 | P3 | **部分** | 周报表与确认流程有；**日报无 `departmentId`/部门快照**，部门历史查看会漂移；周报生成任务、状态机、幂等、缺报处理未写 |
| R6 问题管理 | overall §1.2 Issue 贯穿、§5.5 通知、P1.5；requirements-baseline R6 | P1.5 | **部分** | 站内/邮件/IM、测试负责人、验证关闭方向有；**Issue 状态机、重开、验证接口、关联字段 API**未在 overall 落地；SLA 规则未定义 |
| R7 工作台 | overall §4 R7 衔接、P4；progress-update §4.3 | P4 | **部分** | 四象限输入与 `workItemStates` 有；**评分公式/权重、待办源字段、管理团队视图**未定义；计数一致性缺验收 |
| R8 上位机 | overall §5.6、P5；requirements-baseline R8 | P5 | **部分** | 升级服务器、审批、灰度、签名、回滚方向有；**通道/设备/部署状态机、设备认证接口、回滚语义、项目完成豁免**未字段级落地 |
| 补充 1 可追溯链路 | overall §1.3、§2.1–§2.3、§7；P2 | P2 | **部分** | 关系表与下钻路径清楚；**`GET /api/entities/:type/:id/links` 缺请求/响应/错误/权限**；历史回填与双读校验未给脚本/验收 |
| 补充 2 Agent MCP | overall §5.7/§5.8、§7；P0a/P2.5 | P0a/P2.5 | **部分** | 工具能力、用户令牌、审计方向有；**P0 契约仍是服务令牌**，`pms-mcp-tools-design.md` 仍是环境变量 actor；工作区“领到需求”的认领/分配未定义 |

### 1.2 已确认的 6 项业务决策

| 决策 | 方案证据 | 阶段 | 结论 | 缺口 |
| --- | --- | --- | --- | --- |
| 本地账号 + 服务端会话，预留 SSO | overall §3.1；pms-p0 §3/§4/§8 | P0a | **已覆盖** | SSO 只写“预留”，无接口边界；可接受 |
| dataScope 加本部门 + 项目成员 | overall §3.1；manager §5.5；pms-p0 §6.3 | P0b/P1 | **部分** | 本部门已落；项目成员 P1；**P1 契约尚未回写** |
| 审批流固定流程 + 可配顺序节点 | overall §3.3；requirements-baseline §3.3 | P1 | **部分** | 5 个 flowKey 有；**流程定义/实例 API、节点候选人解析、旧 3 条流程迁移**未给契约 |
| 项目级周/双周 + 任务责任人全员确认 | overall §4、P3；progress §4.2 | P3 | **部分** | 确认模型有；**确认状态机、全部确认判定、异议/重开、截止时点**未字段级定义 |
| 四象限自动评分 + 手动调整 | overall §4、P4；progress §4.3 | P4 | **部分** | 输入项有；**评分公式、阈值、权重、手动调整落库字段**未定义 |
| 升级服务复用 pms + 磁盘制品 + 签名/回滚 | overall §5.4/§5.6、P5 | P5 | **部分** | 形态有；**制品上传/签名密钥、通道/设备/回滚 API 与状态机**未落地 |

### 1.3 已确认的 5 项管理者模型

| 决策 | 方案证据 | 阶段 | 结论 | 缺口 |
| --- | --- | --- | --- | --- |
| P0b 组织管理者收紧本部门 | manager §2/§6；overall §3.2；pms-p0 §12.3 | P0b | **已覆盖** | `departmentAndSub` 明确 P1，边界清楚 |
| admin 暂保留 all | manager §4；overall §3.1 | P0b | **已覆盖** | P1 拆分 `systemAdmin/superAdmin` 只是方向 |
| 跨部门项目只给项目成员 | manager §4.1/§5.3；overall §3.2 | P0b/P1 | **部分** | P0b 尚无 `projectMembers`，只能靠任务/需求/Issue/变更关系人；与“只给成员”不完全等价 |
| `projectMembers` 放 P1 | manager §6；overall §7 | P1 | **部分** | **requirements-baseline §3.1/P0 行仍写“项目成员”在 P0**，与 overall/manager 冲突 |
| 代理负责人 P1 最小版 | manager §5.4/§7；overall §2.2 | P1 | **部分** | 只有 `delegations` 表；**代理如何进入列表/审批候选人/到期失效**未给接口与验收 |

### 1.4 已确认的 4 项进度模型

| 决策 | 方案证据 | 阶段 | 结论 | 缺口 |
| --- | --- | --- | --- | --- |
| 任务用状态 + 剩余工作，不填百分比 | overall §4；progress §1.2/§1.3 | P2 | **已覆盖** | 保留现有五种计量方式，未新增字段 |
| 项目确认进度 + 自报 + 每周一句话状态 | overall §4；progress §1.2/§2.2 | P2 | **已覆盖** | 状态更新表与入口有 |
| 里程碑由任务派生、不进百分比 | overall §4；progress §1.4 | P2 | **已覆盖** | 明确不双计权；健康度接入方式仍需公式 |
| 任务有变化才更新 + 项目周状态 + 部门双周点检 | overall §4；progress §2.3 | P2 | **已覆盖** | 提醒任务（2 个工作日/点检到期）缺调度与通知模板 |

### 1.5 已确认的 2 项 Agent/MCP 与 3 项技术口径

| 决策 | 方案证据 | 阶段 | 结论 | 缺口 |
| --- | --- | --- | --- | --- |
| Agent 只做草稿/查询/非审批更新，人做审批/发布/回滚 | overall §5.7/§3.3 | P0a | **已覆盖** | 工具边界清楚 |
| 每用户令牌 + `mcpToolCalls` 审计 | overall §5.7 | P0a | **部分** | **pms-p0 §8 只有 `PMS_SERVICE_TOKEN`，无 `apiTokens/mcpToolCalls`**；`pms-mcp-tools-design.md` §3 仍是环境变量 actor |
| 升级设备可吊销令牌 | overall §5.6；P5 | P5 | **已覆盖** | 设备令牌只有一句，缺接口/吊销流程 |
| 制品本地磁盘 + NAS 备份 | overall §5.4；P5 | P5 | **已覆盖** | 目录、备份、校验有方向 |
| 周报次周一 02:00 生成、09:00 前确认 | **未找到** | P3 | **缺失** | overall/requirements/progress 均未写具体时点与调度；需补到 P3 契约 |

---

## 2. 端到端角色走查

> 每段按「入口 → 出口 → 数据衔接 → 权限 → 通知 → 异常退回」走一遍，最后列断点。

### 2.1 需求提报人

- **入口**：需求列表/新建需求，提交评审。
- **出口**：需求详情看到阶段、节点、结论、等待天数、关联项目。
- **数据衔接**：`requirements`、`requirementReviewNodes`、`projectRequirements`（P2 后）。
- **权限**：`requirement:create`；本人或可见范围。
- **通知**：提交成功、评审通过/驳回、转项目。
- **异常退回**：评审前撤回；驳回后修改再提交。
- **断点**：
  1. 方案没有需求详情页/阶段时间轴的改造清单，默认沿用现有页面；若 P0a 改会话，需求页的身份与附件链接需同步改。
  2. R1 的 SLA/催办在 overall 只有审批引擎“支持催办”，没有“超时自动提醒/升级”的规则与调度。
  3. 外部提报明确不在范围，需在验收时写清“仅内部成员”。

### 2.2 需求评审人

- **入口**：工作台/审批收件箱或需求详情。
- **出口**：通过、驳回、加意见；下一节点或提报人收到通知。
- **数据衔接**：评审节点、审批实例（P1 通用表）、需求状态。
- **权限**：`requirement:review`；节点候选人；不能审批自己发起的单据。
- **通知**：下一评审人、提报人、催办。
- **异常退回**：驳回终止；发起人撤回；评审人代理/请假。
- **断点**：
  1. **审批引擎只有 flowKey 与规则，没有接口/字段契约**：实例创建、节点推进、驳回、撤回、催办、候选人解析都没有请求/响应定义。
  2. 旧 3 条流程如何适配 `approvalService`、是否双写、如何回滚未写。
  3. 需求评审的驳回意见是否必填、附件是否必传，未定义。

### 2.3 项目负责人

- **入口**：待立项需求、快速创建、项目详情。
- **出口**：项目、任务树、里程碑、启动确认、验收、项目状态。
- **数据衔接**：`projectRequirements`、`projects`、`tasks`、`projectMilestones`、`milestoneCheckpoints`、`projectStatusUpdates`。
- **权限**：`project:create`；`projects.owner`；P1 后 `projectMembers.role=owner/manager`。
- **通知**：被指派、启动确认、变更审批、验收退回、里程碑到期、点检到期。
- **异常退回**：变更驳回、验收退回、项目暂停/恢复、负责人离职交接。
- **断点**：
  1. **需求转项目没有幂等/权限/写 `projectRequirements` 的接口契约**；现有 `projects.requirementId` 与新表双写规则未定。
  2. **项目状态机未统一**：`planning/in_progress/on_hold/aborted/completed` 与 `startup_confirming/change_reviewing/running` 的允许动作、谁能改、何时写事件，overall 没有一张表。
  3. 里程碑/点检/项目状态更新只有表和交互，没有 API、唯一性（项目+周期）、状态流转。
  4. 负责人离职只写在 manager 文档，未进入 overall 的上线/迁移流程。

### 2.4 任务责任人

- **入口**：项目任务列表/看板、任务抽屉、工作台、日报。
- **出口**：当日日报条目、任务自报进度、阻塞/证据、完成申请。
- **数据衔接**：`dailyReports/dailyReportItems`、`tasks`、`taskAcceptances`。
- **权限**：任务责任人；`daily:write`；项目可见。
- **通知**：任务指派、临期/逾期、验收退回、日报缺失。
- **异常退回**：阻塞、剩余工时增加、验收退回、无变化沿用。
- **断点**：
  1. **“快速更新写入当日日报”缺少边界规则**：当日日报已提交/已审阅/已锁定后还能否更新？是新建补充条目还是拒绝？未定义。
  2. `add_task_progress` / 行内更新没有接口契约，无法保证与现有日报 API 一致。
  3. “无变化一键沿用”在 progress 文档有交互，但无接口与幂等规则。

### 2.5 测试人员

- **入口**：项目详情/版本详情提 Issue。
- **出口**：Issue 推给负责人；处理完由提报人或测试负责人验证关闭。
- **数据衔接**：`issues`、`issueEvents`、`issues.requirementId/taskId/softwareVersionId`。
- **权限**：`issue:create/update`；P1 `projectMembers.role=test_lead`。
- **通知**：提报即通知负责人；超期升级；验证结果通知。
- **异常退回**：负责人转派、驳回、重开、超期。
- **断点**：
  1. **Issue 状态机未在 overall 落地**：`open → in_progress → resolved → closed`、重开、验证失败分别由谁触发、写什么事件，未定义。
  2. 关联字段只有列名，没有 Issue 创建/更新接口的字段与校验。
  3. 邮件/IM 只有 outbox 方向，缺通道配置、模板、失败重试/死信；SLA 阈值未定义。
  4. “项目测试人员”在 P1 才落 `test_lead`；P1.5 前只能靠内置 `tester` 角色，和“项目级”不完全一致。

### 2.6 部门负责人

- **入口**：项目看板/部门统计。
- **出口**：双周点检记录、部门项目下钻、部门日报/周报（P3）。
- **数据衔接**：`projects.departmentId`、`managementCheckins`、`weeklyReports`、`dailyReports`。
- **权限**：`dataScope=department`；本部门只读；不改任务。
- **通知**：点检到期/逾期、部门周报可查看。
- **异常退回**：点检“无变化”、代理负责人、项目跨部门。
- **断点**：
  1. **部门看板缺聚合接口/字段**：健康分布、进度 vs 计划、里程碑按期率、点检覆盖率、Issue 状态都没有响应结构；P1 列表契约只有项目行。
  2. **导出未落地**：requirements-baseline R4 验收要求“可导出”，overall/P1 没有导出接口或前端入口。
  3. **部门日报/周报缺数据基础**：`dailyReports` 没有 `departmentId` 或部门快照；用户调部门后历史统计会变。
  4. 批量点检、“无变化”批量确认没有接口与幂等规则；点检周期到期计算未定义。

### 2.7 系统管理员

- **入口**：系统管理（用户/角色/菜单/权限/审批流/配置/审计）。
- **出口**：账号、角色、菜单、流程配置即时生效；审计可查。
- **数据衔接**：`systemUsers`、`userRoles`、`menus/roleMenus`、`approvalInstances/nodes`、`systemAuditLogs`。
- **权限**：`system:*`；`admin` 暂 `all`。
- **通知**：账号创建/重置、权限变更、流程变更。
- **异常退回**：最后一个管理员、停用有在途项目/审批的用户、误配菜单。
- **断点**：
  1. **最后管理员保护**只在 requirements-baseline 出现，overall/P1 契约没有规则与错误码。
  2. **菜单 CRUD 与审批流配置接口缺失**：P0 只读下发，P1 只说“管理界面”，没有路径、字段、权限、审计。
  3. **停用/离职交接清单**未进入 overall：负责人、项目成员、审批待办、部门负责人如何转移，未定义。
  4. 审计只提 `systemAuditLogs` 与 `mcpToolCalls`，没有统一“角色/菜单/流程变更”的事件字段。

### 2.8 Agent

- **入口**：MCP 客户端带每用户令牌，读取被指派/可见需求。
- **出口**：临时工作区中的设计稿，`submit_design` 回传需求草稿/附件。
- **数据衔接**：`apiTokens`、`workspaceJobs`、`workspaceArtifacts`、`mcpToolCalls`、`attachments`。
- **权限**：令牌 scope；需求可见/可编辑；项目成员；不接收 `actor` 覆盖。
- **通知**：提交后通知需求提报人/负责人确认；失败/超时通知发起人。
- **异常退回**：令牌吊销、TTL 到期、仓库不可达、产物超限、设计稿被拒。
- **断点**：
  1. **P0 契约与 overall 冲突**：P0 只有服务令牌，没有 `apiTokens` 和 `mcpToolCalls`；按 P0 实施会直接违背已确认的“每用户令牌 + 审计”。
  2. `pms-mcp-tools-design.md` 仍规定身份只来自 `PMS_MCP_ACTOR/PMS_MCP_API_KEYS`，请求头 `x-pms-user`，与令牌方案冲突。
  3. **“Agent 领到需求”没有认领/分配模型**：是需求指派人、项目成员，还是任意可见用户都能建工作区？未定义。
  4. `submit_design` 只写“草稿、人工确认”，没有确认人、确认界面、拒绝退回、附件状态。
  5. 工作区失败/超时/产物超限的错误码与重试策略未定义。

---

## 3. 过程漏点清单

> 优先级：**P0 = 开工/下一阶段前必须补**；**P1 = 进入对应阶段前必须补**；**P2 = 可随阶段完善**。

| 优先级 | 编号 | 漏点 | 证据 | 补法 | 目标 |
| --- | --- | --- | --- | --- | --- |
| P0 | G1 | P0 契约没有每用户 MCP 令牌与调用审计 | pms-p0 §8 只有 `PMS_SERVICE_TOKEN`；overall §5.7 要求 `apiTokens/mcpToolCalls` | 在 P0 契约增加 `apiTokens`、`mcpToolCalls` 表与 `/api/auth/tokens` 或管理端接口；MCP 客户端改 Bearer；补回归用例 | P0a |
| P0 | G2 | P1.1 没有成文，P1 契约仍是 header 身份 | pms-p1 §0/§1 明确 `x-pms-user`；overall §7.1 只说“回写” | 发布 P1.1 全文：会话、`departmentId`、`dataScope`、`canViewAll`、批量/快速创建部门规则、401/403；P0 §12.4 合并进去 | P0b 前 |
| P0 | G3 | 前端规范缺失 | 共享目录/工作区均无 `frontend-style-guide.md` | 先产出 token、控件规则、页面模板、加载/空/错状态；每期加一致性走查 | P0a/P0b |
| P0 | G4 | 事件模型、成员阶段与密码算法冲突 | overall §2.3 用 `activityEvents`；progress §4.4 仍用 `projectEvents`；requirements-baseline §3.1 P0 含 `projectMembers`，overall/manager 放 P1；requirements-baseline §3.2 写 bcrypt/argon2，P0 §4 用 scrypt | 统一为 `activityEvents` 并回写 progress；冻结 `projectMembers` 到 P1；密码以 P0 的 scrypt 为准回写 baseline | P0 开工前 |
| P0 | G5 | 迁移回退与质量门禁未闭合 | overall §6 只有“只增不删、备份”；无每期回退脚本/开关；无 CI/冒烟门禁 | 每期一张迁移/回退卡；P0a 起补登录/权限/列表/详情/验收/周报六条冒烟；设阶段准入 | P0/P1 |
| P1 | G6 | 审批引擎只有规则，没有接口与状态机 | overall §3.3；无 `approvalInstances/nodes` 字段、端点、旧流程迁移 | 定义实例/节点字段、创建/推进/驳回/撤回/催办 API、候选人解析、验收 1 节点、版本/升级流程；旧 3 条流程适配与回退 | P1 |
| P1 | G7 | 系统管理缺最后管理员、菜单 CRUD、离职交接 | requirements-baseline R2 验收；overall §3.2/P1 只有方向 | 增加最后管理员校验与错误码；菜单 CRUD 字段/权限/审计；停用前交接清单与强制转移 | P1 |
| P1 | G8 | 项目状态机、里程碑/点检/状态更新/部门看板缺接口 | overall §1.2/§4；progress §4.1；无 API/唯一键 | 明确项目状态迁移表；`projectMilestones/milestoneCheckpoints/projectStatusUpdates/managementCheckins` 字段、唯一键（项目+周期）、端点、权限、事件 | P2 |
| P1 | G9 | 部门日报/周报缺数据快照；周报状态机/生成任务缺失 | overall §4/P3；requirements-baseline R5 | `dailyReports` 增 `departmentId` 或部门快照；定义周报 `draft/generated/confirming/locked/reopened`、生成幂等、缺报/异议、02:00/09:00 调度 | P3 |
| P1 | G10 | Issue 状态机/验证/重开/关联 API 缺失 | overall §1.2/§5.5/P1.5；requirements-baseline R6 | 定义 `open/in_progress/resolved/closed` 与重开规则；`verify_issue` 权限；`requirementId/taskId/softwareVersionId` 请求字段；SLA 与通知模板 | P1.5 |
| P1 | G11 | 工作区“领到需求”、提交确认、错误码缺失 | overall §5.8；无认领/分配模型 | 明确需求指派人或项目成员才能建工作区；`submit_design` 生成草稿并通知确认人；定义拒绝/重试/超限错误码 | P2.5 |
| P1 | G12 | 通知只有 outbox，缺模板/偏好/死信 | overall §5.5 | 定义通知类型、模板变量、用户偏好、SMTP/IM 配置、重试与死信；审批/验收/Issue/点检/周报逐项映射 | P1.5/P3 |
| P1 | G13 | 升级通道/设备/回滚缺状态机与接口 | overall §5.6；requirements-baseline R8 | 定义 `upgradeChannels/ChannelVersions/Deployments/Devices/Events` 字段、设备认证/吊销、灰度比例、暂停/回滚语义、项目完成豁免 | P5 |
| P1 | G14 | 四象限评分与待办源契约缺失 | overall §4/P4；progress §4.3 | 定义紧急/重要输入、权重、阈值、手动覆盖、`workItemStates` 字段；逐项列待办源与计数口径 | P4 |
| P2 | G15 | R1 SLA/催办、外部提报 | requirements-baseline R1；overall 仅“催办” | 增加阶段 SLA 配置、超时提醒/升级；外部提报若需要，单独立项 | P2+ |
| P2 | G16 | R8 离线升级、制品保留/高可用 | requirements-baseline §3.4；overall §5.6 | 明确离线包、制品保留期、NAS 故障降级、下载限流；按现场需要启用 | P5+ |
| P2 | G17 | 前端一致性与视觉验收未纳入阶段门禁 | 最新规范要求；当前无 style guide | 每期结束做页面/控件/状态一致性走查；建立截图或清单验收 | 全程 |

---

## 4. 阶段交接检查

| 阶段 | 前置依赖 | 交付/出口 | 交接物 | 检查结论 |
| --- | --- | --- | --- | --- |
| **P0a** | 无 | 登录/登出/会话/CSRF/改密/菜单/401/403；MCP 令牌与审计 | P0a 契约、迁移、回归清单、初始凭据流程 | **主体可开工，但不能按现契约宣称完成**：G1 未补；G3 影响登录页/菜单一致性 |
| **P0b** | P0a；P1.1 | 部门字段、项目部门、department 范围、teamManager 收紧 | P0b 迁移报告、P1.1 契约、列表/看板回归 | **P1.1 未成文**；requirements-baseline 的 `projectMembers` 阶段冲突需先冻结 |
| **P1** | P0a/P0b | 用户/角色/菜单/权限/审批流管理；多角色、projectMembers、代理、apiTokens | 系统管理契约、审批流配置、权限矩阵 | **审批流配置 API、菜单 CRUD、最后管理员保护缺**（G6/G7） |
| **P1.5** | P0/P1 | 项目测试成员、Issue 推送/SLA/验证关闭、MCP Issue 工具 | Issue 状态机、通知模板、SLA 配置 | **Issue 状态机/关联 API 缺**（G10）；通知配置缺（G12） |
| **P2** | P0b/P1 | 里程碑、快速更新、项目状态、部门双周点检、部门看板、详情分层、链路 | P2 接口契约、事件字典、迁移/回填、详情页改造 | **状态机/表唯一键/聚合接口/导出缺**（G8）；事件模型冲突（G4） |
| **P2.5** | P0a/P1 | 临时工作区、拉码、读代码、写设计稿、submit_design | 工作区契约、仓库 allowlist、配额/TTL、审计 | **认领/提交确认/错误码缺**（G11）；不影响 M1 列表 |
| **P3** | P2 | 周报自动汇总、确认、落盘、部门查看 | 周报状态机、生成任务、部门快照、通知 | **部门日报字段/快照、周报生成幂等、02:00/09:00 缺失**（G9） |
| **P4** | P3 | 四象限工作台、稍后/完成、深链 | 评分规则、待办源清单、计数口径 | **评分公式/权重/管理团队视图缺**（G14） |
| **P5** | P1/P2 | 制品库、升级服务、灰度、设备、回滚 | 升级 API、设备认证、通道/部署状态机、签名 | **通道/设备/回滚/豁免缺**（G13） |
| **P5+** | P2.5 | 沙盒执行：代码、构建、测试、补丁 | 沙盒契约、隔离验收、资源扩容 | 与 P5 解耦正确；不阻塞前序 |

### 4.1 P1.1 与 M1 回写一致性

**结论：不一致，尚未完成回写。**

- 已完成的是 **M1**（项目列表/看板），其契约 `pms-p1-contract.md` 仍写着：
  - 身份取 `x-pms-user`，缺省落到默认身份（§0、§1.1）；
  - `ProjectListItem` 没有 `departmentId/departmentName`（§3）；
  - 可见性仅按 `dataScope`，没有部门档位（§1.4、§4.1）；
  - 响应没有 `dataScope`，`canViewAll` 语义未按 `all` 收紧（§4.1）。
- overall §7.1 要求 P1.1 回写，但只在 `pms-p0-contract.md §12.4` 有一张增量表，**没有形成 P1.1 全文**，也没有更新 P1 的验收清单。
- 因此：P0b 开发不能直接按 P1 契约实现，否则会继续用 header；必须先把 §12.4 合并成 P1.1，并补：
  - `departmentId/departmentName` 字段；
  - `dataScope` 顶层；
  - `canViewAll` 仅 `all`；
  - 快速创建/批量跨部门规则；
  - 401/403 与 `DEPARTMENT_FORBIDDEN`；
  - 列表/看板/详情的部门范围一致性用例。

---

## 5. 结论

### 5.1 是否可以开工

**可以开工 P0a 的登录/会话/菜单/鉴权主体；不能按现有文档直接开工 P0a 的 MCP 部分，也不能直接进入 P1/P2。**

理由：

- 登录、会话、CSRF、密码、菜单下发、服务端鉴权在 P0 契约中已字段级定义，具备开工条件。
- MCP 的“每用户令牌 + `mcpToolCalls`”只在 overall 中，P0 契约仍是服务令牌；按现有契约做，会与已确认决策冲突。
- P1.1 未成文，M1 契约仍是 header；P0b 的列表/看板部门范围没有可执行的契约。
- 前端规范缺失，无法满足“各页面与控件风格一致”的验收要求。
- 审批引擎、状态机、周报、点检、升级等过程仍是方向级，进入对应阶段前会卡住。

### 5.2 下一阶段前必须补齐

**P0a 完成前（阻断）**：
1. **G1**：P0 契约补 `apiTokens`、`mcpToolCalls`，MCP 客户端改 Bearer；否则会话切换即 401。
2. **G3**：产出 `frontend-style-guide.md`，至少覆盖 token、按钮/表单/表格/空错状态、登录页与菜单。
3. **G4**：冻结 `activityEvents` 与 `projectMembers` 阶段，回写 progress/requirements-baseline，避免两套事件/两套成员。

**P0b 开工前（阻断）**：
4. **G2**：P1.1 全文合并并替换 M1 契约中的 header 假设；补部门字段、`dataScope`、批量/快速创建规则与 401/403。

**P1 开工前（阻断）**：
5. **G6/G7**：审批流配置 API/实例状态机、菜单 CRUD、最后管理员保护、离职交接清单。
6. **G12**：通知模板/偏好/死信；至少覆盖审批、验收、Issue、点检、周报。

**P2/P3/P5 前（按阶段）**：
7. **G8/G9/G13**：项目状态机与里程碑/点检/部门看板契约、部门日报快照与周报状态机、升级通道/设备/回滚状态机。

### 5.3 总体评价

- **方向完整**：8 条需求、两条补充、已确认决策都能在 overall 中找到落点，分层（权限、进度、审批、链路、MCP）是自洽的。
- **工程契约未闭合**：P0 MCP、P1.1、审批引擎、状态机、周报/点检、升级接口仍是“方向级”，不足以直接排期开发。
- **最大风险不是功能，而是文档冲突**：`projectEvents/activityEvents`、`projectMembers` 阶段、P0 MCP 令牌、P1.1 四处冲突会直接导致不同开发按不同假设实现。
- **建议**：先做 P0a 主体 + 补 G1/G2/G3/G4，再开 P0b；P1 前补审批与系统管理契约；P2 前补状态机/点检/看板；P3 前补部门快照与周报状态机；P5 前补升级状态机。
