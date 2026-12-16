# 项目管理模块重构方案 v1

> 本轮只出方案、不改代码。目标是在现有系统上分步落地，不推倒重来。
>
> **事件表已统一**：本文件中的 `projectEvents` 一律以 `activityEvents(scopeType, scopeId, projectId?, type, actor, payload, createdAt)` 为准；`projectEvents` 仅作历史别名，不再新增独立表。

## 0. 一页结论

现状的核心矛盾不是"功能少"，而是**一页同时承担管理驾驶舱和执行工作台**，导致：

1. **管理层信息过载**：项目详情概览有 10+ 个区块，EVM、燃尽、健康度、预警、日报、文档、版本、Issue 全部平铺，真正要处理的任务被挤到第二个页签。
2. **执行层路径断裂**：任务不能行内编辑、不能直接改状态、填日报要跳离项目页；验收退回靠 `window.prompt`，没有证据预览与批量。
3. **状态与权限判定分散**：同一个"项目能不能推进/暂停/结项"在前后端 5 处各判断一次；任务状态由日报和验收推导，但界面没有解释，也没有显式动作。

重构主线：

> **双视图分层（管理结论 / 执行工作台）+ 单一状态机（下一步动作）+ 任务抽屉 + 验收收件箱 + 真实事件流。**

必须保留的差异化资产：**双进度（自报/确认）、确认进度 90% 封顶、启动确认、基线锁定、EVM 与健康度、日报是进度的唯一来源**。这些是治理能力，不是包袱。

落地拆成 5 个必做切片：P0 安全网与拆壳 → P1 列表升级 → P2 详情分层与任务抽屉 → P3 状态机与权限收口 → P4 活动流与视图收藏；P5 度量增强为可选项。

---

## 1. 现状诊断

### 1.1 模块地图

| 层 | 入口/文件 | 规模 | 说明 |
| --- | --- | --- | --- |
| 路由 | [App.tsx](/workspace/pms-pohu81ja/src/App.tsx#L110-L200) | 1 个列表页 + 1 个详情页 | 旧路由已做重定向兼容 |
| 项目列表 | [Projects.tsx](/workspace/pms-pohu81ja/src/pages/Projects.tsx) | 591 行 | 单表格视图 |
| 项目详情 | [ProjectDetail.tsx](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx) | 3933 行 | 5 页签 + 概览 10+ 区块 |
| 创建项目 | [ProjectFormModal.tsx](/workspace/pms-pohu81ja/src/components/ProjectFormModal.tsx) | 1112 行 | 两步向导 |
| 任务表单 | [TaskFormModal.tsx](/workspace/pms-pohu81ja/src/components/TaskFormModal.tsx) | 455 行 | 12+ 字段全量弹窗 |
| 项目变更 | [ProjectChangeModal.tsx](/workspace/pms-pohu81ja/src/components/ProjectChangeModal.tsx) | 730 行 | 6 类变更 + 审批链 |
| 服务端 | [index.js](/workspace/pms-pohu81ja/server/index.js) | 8455 行 / 约 135 个路由声明 | 权限、SQL、业务混写 |
| 状态机 | [project-lifecycle.js](/workspace/pms-pohu81ja/server/project-lifecycle.js) | 823 行 | 状态迁移、启动确认、自动结项 |
| 变更与互斥 | [project-change.js](/workspace/pms-pohu81ja/server/project-change.js)、[change-guard.js](/workspace/pms-pohu81ja/server/change-guard.js) | 476 + 116 行 | 基线锁定、审批链、同项目单变更 |
| 进度与验收 | [work-progress.js](/workspace/pms-pohu81ja/server/work-progress.js) | 704 行 | 自报/确认双进度、验收 |
| 权限 | [rbac.js](/workspace/pms-pohu81ja/server/rbac.js) | 634 行 | 7 个项目权限 |
| 类型 | [types.ts](/workspace/pms-pohu81ja/src/lib/types.ts) | 2496 行 | 前后端共享契约 |

### 1.2 问题清单

#### A. 列表与入口

| 编号 | 现象 | 位置 | 影响 |
| --- | --- | --- | --- |
| L1 | 只有表格一个视图，无看板/时间线、无保存视图、无批量选择 | [Projects.tsx:497-522](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L497-L522) | 周会看组合进展只能靠筛状态逐个点；跨项目调整只能逐个进详情 |
| L2 | 全量项目下发，筛选/排序/分页全在前端 | [Projects.tsx:356-377](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L356-L377)、[index.js:3035-3062](/workspace/pms-pohu81ja/server/index.js#L3035-L3062) | 项目/任务增长后首屏变慢；无法服务端深链分页 |
| L3 | 列表逐项目计算健康度与任务统计 | [index.js:679](/workspace/pms-pohu81ja/server/index.js#L679)、[index.js:3040-3056](/workspace/pms-pohu81ja/server/index.js#L3040-L3056) | N+1 查询，列表延迟随项目数线性增长 |
| L4 | 单行最多 7 类信号：状态、子状态、健康、缺报、合并需求、我的角色、逾期 | [Projects.tsx:99-137](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L99-L137)、[Projects.tsx:160-223](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L160-L223) | 风险信号失焦，用户要逐枚读徽标 |
| L5 | 指标卡不可点击，"风险项目"前端另算一套口径 | [Projects.tsx:458-495](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L458-L495)、[Projects.tsx:381-389](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L381-L389) | 口径漂移，看到数字点不进去 |
| L6 | 创建只有全量两步向导；第二步要求至少保留 1 个任务（服务端对显式空数组同样拒绝） | [ProjectFormModal.tsx:946-1050](/workspace/pms-pohu81ja/src/components/ProjectFormModal.tsx#L946-L1050)、[index.js:3114-3116](/workspace/pms-pohu81ja/server/index.js#L3114-L3116) | 试点项目、临时项目创建成本过高 |
| L7 | 没有归档，没有批量改负责人/优先级；导出 CSV 是唯一"批量" | [Projects.tsx:405-423](/workspace/pms-pohu81ja/src/pages/Projects.tsx#L405-L423) | 负责人变更、项目清理只能逐条操作 |

#### B. 详情与执行

| 编号 | 现象 | 位置 | 影响 |
| --- | --- | --- | --- |
| D1 | 概览 10+ 个区块：决策摘要、今日待办、进度绩效、待验收、审批状态、文档、团队、版本、Issue、风险、关注列表 | [ProjectDetail.tsx:2554-3124](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L2554-L3124)、[ProjectDetail.tsx:3125-3423](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L3125-L3423) | 首屏看不到任务；"处理任务"只是切页签按钮 |
| D2 | 5 页签中 3 个偏查看；任务页是只读表格，编辑只能开 455 行全量弹窗 | [ProjectDetail.tsx:2541-2549](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L2541-L2549)、[ProjectDetail.tsx:3423-3606](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L3423-L3606) | 高频操作路径长，理解成本高 |
| D3 | 任务状态不可直接改（由工时/验收推导），但界面没有解释，也没有"开始/阻塞/申请完成"动作入口 | [work-progress.js:321-355](/workspace/pms-pohu81ja/server/work-progress.js#L321-L355) | 用户以为系统"不能改"，绕到日报页试错 |
| D4 | 填日报跳离项目页，任务上下文丢失 | [ProjectDetail.tsx:1166-1167](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L1166-L1167) | 填完要手动返回并重新定位任务 |
| D5 | 跨页签定位靠 `querySelector` + `scrollIntoView` | [ProjectDetail.tsx:1497-1541](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L1497-L1541) | 脆弱、不可深链、可访问性差 |
| D6 | 验收只看待验收列表；退回用 `window.prompt`；无证据预览、无批量、无超时提示 | [ProjectDetail.tsx:2888-2931](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L2888-L2931)、[ProjectDetail.tsx:1198-1222](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L1198-L1222) | 退回原因不可结构化统计；验收积压无人感知（`acceptanceOverdueWorkdays` 配置已存在） |
| D7 | 删除任务用 `window.confirm`，无撤销 | [ProjectDetail.tsx:2144-2153](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L2144-L2153) | 误删不可恢复 |
| D8 | "已暂停 → 恢复"在规则表里标注无需评审，但实际仍只能走变更审批；前端也只给"发起项目变更" | [ProjectDetail.tsx:2317-2361](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L2317-L2361)、[project-change.js:100-106](/workspace/pms-pohu81ja/server/project-change.js#L100-L106)、[index.js:5078-5083](/workspace/pms-pohu81ja/server/index.js#L5078-L5083) | 简单动作被包装成重流程，"无需评审"的规则实际未生效 |
| D9 | 项目历程是前端拼接；初始任务用"创建后 10 分钟内创建"推断 | [ProjectDetail.tsx:1878-2111](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L1878-L2111)、[ProjectDetail.tsx:1893-1896](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L1893-L1896) | 历程会漏、会错，无法作为审计依据 |
| D10 | 详情首屏 4 个请求并发，payload 含 100 条 checkins、全量变更/文档/验收/Issue/版本 | [ProjectDetail.tsx:1138-1145](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L1138-L1145)、[index.js:3578-3657](/workspace/pms-pohu81ja/server/index.js#L3578-L3657) | 弱网分块闪烁；详情包体大 |
| D11 | 项目周期不能直接改，由任务日期重算；但创建向导让用户填"交付周期" | [index.js:4765-4777](/workspace/pms-pohu81ja/server/index.js#L4765-L4777)、[ProjectFormModal.tsx:1003-1050](/workspace/pms-pohu81ja/src/components/ProjectFormModal.tsx#L1003-L1050) | 心智不一致，改期要绕 |

#### C. 状态、权限与接口

| 编号 | 现象 | 位置 | 影响 |
| --- | --- | --- | --- |
| S1 | 项目状态判定分散在 5 处：迁移表、派生子状态、评审准入、变更互斥、前端 flowLabel | [project-lifecycle.js:15-106](/workspace/pms-pohu81ja/server/project-lifecycle.js#L15-L106)、[change-guard.js:75-104](/workspace/pms-pohu81ja/server/change-guard.js#L75-L104)、[ProjectDetail.tsx:1732-1757](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L1732-L1757) | 改一个状态要改 5 处，容易出现"前端能点、后端 409" |
| S2 | `POST /api/projects/:id/status` 直接 405，所有状态变更只能走变更 | [index.js:5078-5083](/workspace/pms-pohu81ja/server/index.js#L5078-L5083) | 暂停/恢复/结项这类轻动作也被重流程包住 |
| S3 | 任务状态是 `recomputeTask` 覆盖写字段，没有动作接口与动作审计 | [work-progress.js:335-338](/workspace/pms-pohu81ja/server/work-progress.js#L335-L338) | 无法表达"谁在什么时候把任务标记为阻塞/申请完成" |
| S4 | 权限有 5 套写法：`assertPermission`、`isProjectOwner`、`assertProjectOwned`、dataScope、前端 `can()`；前端还重算项目经理 | [index.js:4103-4115](/workspace/pms-pohu81ja/server/index.js#L4103-L4115)、[ProjectDetail.tsx:1578-1585](/workspace/pms-pohu81ja/src/pages/ProjectDetail.tsx#L1578-L1585) | 角色语义漂移，同一人前后端结论可能不同 |
| S5 | 错误只返回中文 message，没有业务 code | 全模块 | 前端只能 toast 原文，无法给出恢复动作 |
| S6 | 缺批量、分页、归档 API；列表与详情各算一套进度/健康 | [index.js:3035-3062](/workspace/pms-pohu81ja/server/index.js#L3035-L3062) vs [index.js:3578-3657](/workspace/pms-pohu81ja/server/index.js#L3578-L3657) | 体验和性能都被单文件接口形态限制 |
| S7 | `checkins` 同时承担进度镜像与活动流水 | `server/db.js` / `work-progress.js` | 活动流只能靠拼接审计日志，语义混杂 |
| S8 | 52 张表无 schema 版本；项目路由与权限/SQL 混在 8455 行单文件 | [index.js](/workspace/pms-pohu81ja/server/index.js) | 后续任何切片都要先划边界，否则越改越乱 |

### 1.3 保留资产（不要动）

- 双进度与确认封顶：自报进度来自日报，确认进度验收前最高 90%，验收通过才 100%（[work-progress.js:124-151](/workspace/pms-pohu81ja/server/work-progress.js#L124-L151)）。
- 启动确认：按任务责任人逐一确认，全部确认才锁基线（[project-lifecycle.js:442-536](/workspace/pms-pohu81ja/server/project-lifecycle.js#L442-L536)）。
- 基线锁定与变更审批：启动后周期/结构/责任人调整走审批（[project-change.js:22-28](/workspace/pms-pohu81ja/server/project-change.js#L22-L28)）。
- 健康度、EVM、燃尽、预警：已有独立模块与配置项，重构只改呈现方式，不改算法。
- "禁止手填百分比"：阶段一验收清单已固化，是数据可信度的基础。

---

## 2. 对标：主流产品怎么做，我们取什么

| 能力 | 主流做法 | 本项目取舍 | 落地要点 |
| --- | --- | --- | --- |
| 多视图 | Linear / Jira / Asana / 飞书项目：列表、看板、时间线自由切换，视图可保存 | **引入**：列表 + 看板（P1），只读时间线（P5） | 视图状态进 URL；保存视图落库 |
| 快速创建 | Linear 行内创建 + Cmd+K；Asana 快速加任务；模板 | **引入**：轻量创建 + 模板 + 命令入口 | 保留现有两步向导作为"详细创建" |
| 状态流转 | Linear 明确状态与转移；Jira workflow | **引入**显式"下一步"与状态动作；**不引入**流程设计器 | 状态表代码化，阈值仍走 appConfig |
| 批量操作 | Jira bulk edit；Asana 多选；Monday 批量 | **引入**：项目、任务两级批量 | 服务端批量接口逐项鉴权，返回成功/失败明细 |
| 任务详情 | Linear / Jira 侧边抽屉，字段行内编辑，活动内嵌 | **引入**：抽屉 + 行内编辑 + 活动 | 替代 455 行全量弹窗，保留上下文 |
| 活动流 | Basecamp 项目动态；Linear 项目更新 | **引入**：真实事件表 + 项目动态页 | 不做评论和富文本 |
| 健康度呈现 | Asana 项目状态更新；Jira Sprint health；Linear 项目更新 | **引入**："健康 + 一句话状态更新 + 下钻" | 现状 10 个指标卡降为 1 个结论 + 折叠分析 |
| 验收/评审 | TAPD / ONES / 飞书项目：评审节点与任务状态解耦 | **保留并产品化**：验收收件箱 | 证据预览、结构化退回原因、SLA、批量 |
| 路线图 | Jira timeline；Asana timeline | **暂缓**：先只读时间线，不做拖拽排期 | 拖拽会与基线锁定/变更审批冲突 |
| 移动端 | 各家全功能或审批优先 | **只做**只读 + 验收/审批动作 | 不与 PC 对齐全功能 |

**明确不做**（引入成本 > 收益）：

- 自定义工作流设计器 / 脚本自动化：团队约 12 人，规则集中在 appConfig，维护成本不划算。
- Epic / Portfolio / Program 多层级：现有"需求 → 项目 → 两级任务"已够，增加层级会放大迁移与认知成本。
- 评论线程与富文本文档：日报、Issue、项目文档已覆盖，先不叠加。
- 资源排期、计费、预算：EVM 已经偏重，暂不扩展。
- 甘特拖拽自动重排依赖：与基线锁定、变更审批直接冲突。
- 外部协作者 / 客户门户：当前无登录体系。

---

## 3. 目标信息架构与关键 UX 流程

### 3.1 信息架构

一级导航保持不变。项目模块收敛为"一个列表 + 一个工作区"：

```
项目
├─ 项目列表（列表 / 看板 / 时间线 + 我的视图 + 批量）
└─ 项目详情
   ├─ 概览      结论 · 下一步 · 今日待办 · 最近动态
   ├─ 任务      列表/看板 · 两级树 · 任务抽屉 · 批量
   ├─ 交付      验收收件箱 · 文档 · 上位机版本
   └─ 动态      统一事件流 · 项目日报（二级视图）
```

| 页面 | 回答的问题 | 首屏三件事 |
| --- | --- | --- |
| 项目列表 | 我该看哪些项目？ | 视图切换、我的视图、异常优先排序 |
| 概览 | 这个项目要不要我介入？ | 健康结论、唯一下一步、今日待办 |
| 任务 | 今天推进什么？ | 我的任务、看板/列表、任务抽屉 |
| 交付 | 有什么等我验收？ | 待验收队列、证据、超时提示 |
| 动态 | 最近发生了什么？ | 事件流、按类型/人筛选、日报 |

### 3.2 项目列表

- 头部：标题 + 主按钮"新建项目"（下拉：空白创建 / 从需求立项 / 从模板）。
- 视图：列表（默认）、看板、时间线；选择记忆在 URL。
- 我的视图（预置筛选，可保存）：我负责、我参与、待我审批、有风险、本周到期、已归档。
- 筛选条：状态、负责人、优先级、健康、时间范围、关键词；全部 URL 同步，可另存为视图。
- 列表列：项目（编号/名称/优先级）、负责人、周期与剩余、进度（确认 + 计划对照）、健康、下一步动作、更新于；列可配置。
- 批量：勾选后浮出操作条——改负责人、改优先级、归档；逐项鉴权，失败项给出原因。
- 看板：按项目状态分列，卡片展示负责人、截止、健康、阻塞/逾期；**拖拽只映射合法动作**（见 4.1）。
- 时间线：按开始/结束画条，今天线与里程碑；本期只读。

### 3.3 项目详情

**头部**：编号、名称、流程状态、健康徽标、负责人、周期、剩余；右侧只放一个主操作（"下一步"）+ "更多"菜单（编辑、复制链接、归档、结项复盘）。

**概览（只保留 3 块）**

1. 结论条：健康结论 + 一句话原因 + 主行动按钮。
2. 今日需你处理：启动确认、变更审批、待验收、逾期/阻塞，直接可操作（不切页签、不滚屏找锚点）。
3. 进度与风险摘要：双环 + 3 个关键指标 + 最近 5 条动态；EVM、燃尽、健康度明细收进"展开分析"。

**任务**

- 工具条：列表/看板切换、按阶段/责任人分组、筛选（我的、逾期、阻塞、待验收）、搜索、新建、批量。
- 列表：两级树，父级汇总；行内可改负责人、日期、优先级、阻塞；状态列显示"待开始/进行中/待验收/已完成"并由系统推导。
- 抽屉：任务全量信息（说明、DoD、检查项、证据、依赖、工时/进度）+ 内嵌日报填报 + 活动；不再跳页。
- 看板：待开始 / 进行中 / 待验收 / 已完成；拖拽触发对应动作弹窗（见 4.1），不允许"拖一下就完成"。

**交付**

- 验收收件箱：待验收 / 全部；每行展示申请人、任务、证据数、等待天数；抽屉里预览证据与 DoD、检查项。
- 通过 / 退回：退回必须填结构化原因（分类 + 说明），替换 `window.prompt`；支持批量，二次确认。
- 文档与上位机版本沿用现有能力，仅调整位置。

**动态**

- 统一事件流：项目创建、状态变更、启动确认、任务增删改、验收、变更审批、日报提交；支持按类型/人/时间筛选。
- 项目日报作为动态下的二级视图（按日期切换），不再与任务、文档并列成一级页签。

### 3.4 主路径

| 阶段 | 路径 | 关键变化 |
| --- | --- | --- |
| 进入 | 工作台"我的项目/待办" → 列表预筛；需求详情"立项" → 创建弹窗预填 | 所有入口都落到带筛选的列表，而不是全量列表 |
| 浏览 | 切视图 → 选"我负责/有风险" → 打开项目 → 概览给结论 | 2 步内定位；列表与详情共用同一套健康口径 |
| 处理任务 | 任务页筛"我的" → 打开抽屉 → 填日报 / 标记阻塞 / 申请完成 | 不离开项目页；状态随动作自动变化并解释原因 |
| 验收 | 交付页收件箱 → 看证据/DoD → 通过或退回 | 结构化原因、批量、超时提示；最后一条通过自动结项 |
| 推进 | 概览"下一步"：发起启动确认 → 暂停/恢复 → 结项检查 → 发起变更 | 按状态机只给一个主动作，变更只在需要时出现 |
| 追溯 | 动态页看事件流与日报 → 复盘页复用同一数据 | 事件来自真实事件表，不再前端推断 |

### 3.5 交互约定（摘要）

- 快捷键：`/` 搜索、`c` 新建、`j/k` 上下移动、`Enter` 打开、`Esc` 关闭抽屉。
- 写操作统一 toast；可撤销的（任务删除、批量改负责人）提供 5 秒撤销。
- 空状态一律给"下一步建议 + 主按钮"，不复用同一句占位文案。
- 错误统一 `code + message`，前端按 code 给恢复动作（如 `BASELINE_LOCKED` → "发起变更"）。
- 窄屏：列表降级为卡片，详情头部吸顶，抽屉全屏。

---

## 4. 逻辑与数据影响

### 4.1 状态机

**项目状态（目标态）**

| 当前 | 动作 | 目标 | 触发角色 | 审批 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 规划中 | 发起启动确认 | 进行中 · 启动确认中 | 项目负责人 | 否 | 先跑启动检测；发起即进入进行中 |
| 启动确认中 | 全部责任人确认 | 进行中 | 系统 | 否 | 自动锁基线、通知成员 |
| 启动确认中 | 拒绝 / 撤回 | 规划中 | 责任人 / 负责人 | 否 | 记录原因，终止本轮 |
| 进行中 | 暂停 | 已暂停 | 负责人 | 否（建议） | 直接生效 + 审计；现状需走变更 |
| 已暂停 | 恢复 | 进行中 | 负责人 | 否（建议） | 规则表已标注无需评审，实际未生效，建议补直达入口 |
| 进行中 / 已暂停 | 结项 | 已完成 | 负责人 | 是（自动结项除外） | 全部叶子验收通过时系统自动结项；手动结项走审批 + 检查清单 |
| 进行中 / 已暂停 | 中止 | 已中止 | 负责人 | 是 | 保留变更审批 |
| 已中止 | 重启 | 规划中 | 负责人 | 是 | 保留变更审批 |
| 任意非终态 | 周期/结构/责任人调整 | 状态不变 + 变更审批中 | 负责人 | 是 | 基线锁定后；同项目仅一个在途变更 |

> 现状差异：`POST /api/projects/:id/status` 固定 405，所有状态变化都只能走变更审批；`statusChangeRequiresReview` 只用于生成提示，没有真正放行"无需评审"的迁移。目标态把"暂停/恢复"改为直达，其余保留审批。

实现方式：新增 `POST /api/projects/:id/transition`，请求体 `{ action, reason, payload }`；后端用同一张迁移表校验，前端按钮由 `capabilities.nextActions` 生成，删除前端 5 处状态分支。

**任务状态**

- 对外三态：待开始 / 进行中 / 已完成（由 `selfProgress`、`confirmedProgress` 推导，保持现状）。
- 验收四态叠加：无需验收 / 待验收 / 已验收 / 已退回。
- 阻塞是独立标记，不占状态位。
- 显式命令：开始（首条日报）、标记阻塞、解除阻塞、申请完成（必须证据）、验收通过、退回、重新打开。
- 禁止手填百分比；看板拖拽只映射命令：
  - 待开始 → 进行中：打开日报抽屉。
  - 进行中 → 待验收：打开"申请完成"（必须证据）。
  - 待验收 → 已完成：仅验收人可操作，否则提示"请先验收"。
  - 任何 → 待开始：不支持（避免抹掉工时/验收记录）。

### 4.2 权限

- 新增统一解析：`projectRole(actor, project)` → `owner | manager | member | viewer`，输出 `capabilities`：
  `canEditProject / canEditTasks / canCheckin / canAccept / canCreateChange / canApproveChange / nextActions`。
- 服务端在列表和详情返回 `capabilities`，前端不再重算 `isProjectManager`。
- 批量接口逐项鉴权，返回 `succeeded / failed` 明细，不做"全有或全无"。
- 本轮继续使用 `x-pms-user` 身份；登录收口单独立项，不与本次重构绑定。
- 项目成员来源仍是 owner + 任务责任人 + 需求参与人；是否建显式成员表见拍板项 D4。

### 4.3 接口调整

| 目标 | 现状 | 做法 | 兼容 |
| --- | --- | --- | --- |
| 列表分页/筛选/排序 | 全量返回 | `GET /api/projects?view=summary&page&size&sort&status&owner&health&q` | 无参时保持旧结构一个版本 |
| 详情核心 | 一次返回全部 | `GET /api/projects/:id` 只回核心 + capabilities；任务树、交付、动态按需 | 旧字段先保留，按 `include` 逐步下线 |
| 任务树 | 内嵌详情 | `GET /api/projects/:id/tasks?view=tree` | 新接口，旧字段并行 |
| 交付 | 内嵌详情 | `GET /api/projects/:id/delivery`（文档 + 版本 + 验收） | 新接口 |
| 动态 | 无 | `GET /api/projects/:id/activity?cursor` | 新表 + 审计回填 |
| 状态推进 | `POST /status` 405 | `POST /api/projects/:id/transition` | 旧接口保留 405 提示一个版本 |
| 批量 | 无 | `POST /api/projects/bulk`、`POST /api/tasks/bulk` | 新接口 |
| 验收 | 全局接口默认只查 pending；项目内只看待验收 | `GET /api/projects/:id/acceptances?status=all`、`POST /api/acceptances/bulk-decision` | 保留旧接口 |
| 视图收藏 | 无 | `/api/saved-views` CRUD | 新接口 |
| 归档 | 无 | `POST /api/projects/:id/archive`（软归档） | 新接口 |
| 错误码 | 纯中文 message | 增加 `code` 字段（如 `PROJECT_LOCKED`、`BASELINE_LOCKED`、`TASK_NOT_ASSIGNABLE`） | message 不变，前端渐进使用 |

### 4.4 数据模型

- 新增表：
  - `activityEvents(scopeType, scopeId, projectId?, type, actor, payload, createdAt)`：项目/部门点检/周报/Issue/版本动态的统一来源。
  - `savedViews(id, owner, scope, name, query, isDefault)`：列表视图收藏。
  - `projectStatusUpdates(id, projectId, health, note, actor, createdAt)`：每周一句话进展（拍板项 D10）。
- 新增索引：`projects(status, updatedAt)`、`tasks(projectId, status)`、`taskAcceptances(result, appliedAt)`、`activityEvents(projectId, createdAt)`。
- 事件回填：从 `systemAuditLogs`、`workAuditLogs`、`taskAcceptances`、`projectChanges` 单向、幂等回填；没有来源的事件不造。
- 状态枚举、`tasks.status`、双进度字段不动；只新增，不重命名、不删列。
- 增加 `schemaMeta(version)`，迁移仍保持启动幂等 + 自动备份。
- `checkins` 语义拆分渐进进行：先让动态只读 `activityEvents`，进度仍由 `checkins`/工时驱动。

### 4.5 兼容与过渡

- 旧路由：`/projects/new`、`/projects/:id/cockpit` 保留重定向；`?tab=documents|journey|daily` 映射到新页签；`/acceptances` 由"回首页"改为"验收收件箱"（拍板项 D6）。
- 旧字段：`subState`、`subStateLabel`、`nextStatuses`、`tasks` 在详情响应中保留一个迭代；新前端按需取。
- 旧行为：启动确认、审批链、确认 90% 封顶、基线锁定全部不变。
- 发布：新旧接口并行至少一个迭代；每个切片可独立回滚（路由级开关或前端版本），不做一次性切换。
- 数据：只新增表和索引；删除类操作改软删（`archivedAt`），保证可回滚。

### 4.6 性能与拆分

- 列表：SQL 聚合健康度、任务统计、日报覆盖，避免逐项目 `computeProjectHealth`；目标 1k 项目/1w 任务下 P95 < 300ms。
- 详情：首屏 1 个核心请求 + 概览；任务树、交付、动态懒加载；去掉 100 条 checkins 的默认返回。
- 前端：`ProjectDetail` 拆为 `Overview / Tasks / Delivery / Activity / TaskDrawer / AcceptanceInbox`；EVM 与燃尽独立 chunk；目标详情包 gzip < 250KB。
- 服务端：项目路由迁到 `server/routes/projects.js` + service 层，`index.js` 只保留装配；作为 P0 的行为不变重构。

---

## 5. 分期落地计划

| 期 | 内容 | 用户能感知到什么 | 验收口径 | 主要风险 |
| --- | --- | --- | --- | --- |
| **P0 安全网与拆壳** | 5 条冒烟测试（列表/详情/任务/验收/启动）+ 接口契约快照；项目路由搬家；前端组件拆分，行为不变 | 首屏更快、页面更稳（主观感知弱） | 新旧页面截图一致；关键接口返回逐字段一致 | 纯重构回归；靠契约快照兜底 |
| **P1 列表升级** | 服务端分页/筛选/排序；我的视图；列精简；快速创建 + 模板；批量改负责人/优先级/归档；看板视图 | 3 步内找到项目；周会直接看看板；批量调整负责人 | 1k 项目下列表 P95 < 300ms；批量失败项有原因 | 看板拖拽与状态机冲突，先只做"打开动作" |
| **P2 详情分层与任务抽屉** | 5 页签 → 4 页签；概览 3 块；任务列表/看板 + 抽屉 + 行内编辑；日报内嵌；验收收件箱（证据、结构化退回、批量） | 处理任务不跳页；退回有记录；验收能批量 | 任务操作 0 次跳页；退回原因可统计 | 老用户习惯迁移；保留旧 tab 别名 |
| **P3 状态机与权限收口** | transition 接口；"下一步"CTA；暂停/恢复直达；结项检查；capabilities；错误码；批量鉴权 | 少走变更审批；按钮明确下一步；越权入口消失 | 所有状态动作只经一个接口；前后端结论一致 | 触及审批逻辑，必须配回归清单 |
| **P4 活动流与视图收藏** | `activityEvents` 建表与回填；动态页；日报二级视图；保存视图；项目状态周更新 | 历程可信、可按人筛选；每周一句话进展 | 动态与审计对账一致；无凭空事件 | 回填口径与历史数据缺口 |
| **P5 度量增强（可选）** | 健康度下钻解释；EVM 预测卡；只读时间线/路线图；复盘复用 | 风险有原因、路线图可汇报 | 指标与现有接口同源同值 | 算法不动，只改呈现 |

发布策略：P1、P2 串行发布（P2 依赖 P1 的列表与视图基础）；P3 依赖 P2 的按钮落点；P4 可与 P3 并行开发、P3 之后发布。每期结束都能独立交付，不做大爆炸切换。

---

## 6. 需要拍板的取舍点

| 编号 | 取舍点 | 选项 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| D1 | 视图范围 | A 列表 + 看板；B 再加只读时间线；C 完整甘特拖拽 | C 需要处理依赖、基线与审批冲突，成本最高 | **B**（P1 做 A，P5 补 B） |
| D2 | 任务状态是否可直接改 | A 保持推导 + 显式动作；B 允许手填百分比/直接完成 | B 破坏 EVM、确认口径与历史可比性 | **A** |
| D3 | 审批强度 | A 全量审批（现状）；B 分级（暂停/恢复直达，周期/结构/结项/中止走审批）；C 仅基线变更审批 | B 最贴合团队节奏；C 管控偏松 | **B** |
| D4 | 项目成员模型 | A 隐式推导（owner + 任务责任人 + 需求参与人）；B 新增 `projectMembers` 与角色 | B 权限更准，但要迁移与维护界面 | 本轮 **A**，下一阶段再评估 B |
| D5 | 身份收口 | A 继续 `x-pms-user`；B 同步接入登录/SSO | B 会阻断所有切片 | **A**，登录单独立项 |
| D6 | 验收入口 | A 项目内收件箱 + 恢复 `/acceptances` 全局页；B 仅项目内 | A 跨项目验收效率高，需恢复一个旧路由 | **A** |
| D7 | 动态数据来源 | A 新建 `activityEvents` 并回填；B 继续读审计日志前端拼装 | A 需一次回填与双写期；B 会持续不准 | **A** |
| D8 | 兼容策略 | A 新旧接口并行一个迭代；B 直接替换 | A 成本高但可回滚；B 适合内部工具快速切换 | **A**（若接受短窗口可 B） |
| D9 | 日报位置 | A 动态内二级视图；B 保留独立一级页签 | A 减页签、聚合动态；B 改动小 | **A** |
| D10 | 项目周更新（一句话进展） | A 做；B 不做 | A 让健康度有叙事，新增一张表和一个编辑入口 | **A** |
| D11 | 任务删除 | A 软删 + 撤销；B 保持硬删 | A 更安全，需加归档字段与列表过滤 | **A** |
| D12 | 移动端范围 | A 只读 + 验收/审批；B 全功能对齐 | B 成本高、收益低 | **A** |

---

## 附：本轮明确不做

- 不改代码，不动需求、日报、Issue、上位机模块。
- 不做登录/SSO，不做多租户。
- 不做甘特自动排期、资源排期、计费预算。
- 不做评论、富文本、实时协同。
- 不迁移 52 张表结构，只新增表、索引与 schema 版本表。
