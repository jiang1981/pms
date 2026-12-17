# PMS P1.5 前端评审报告

- 评审时间：2026-12-17
- 补丁：
  - 全量 `pms-p3-p15-full.patch`，113 文件，SHA-256 `adce763077ca0f0b677c0763b6da41eb4d99deb3cbb682f6e521745bc12a058d`（与实际文件一致）。
  - 增量 `pms-p15.patch`，28 文件；在 P5 最终态基线上 `git apply` 成功（前端 8 文件，其余为服务端/测试）。
- 构建/测试：`tsc --noEmit` + `vite build` 通过；`CI=true npm test` 163 项 / 162 通过 / 1 跳过 / 0 失败。
- 环境：Chrome 1440×960、820×1180、390×844；种子库 + P1.5 评审数据（8 条 Issue、2 条证据、2 份周报、SLA 时间与状态流转），开关默认开启。
- 评审只做复验：仅应用补丁与准备评审数据，未改实现。

## 一、结论：需修复

| 级别 | 数量 | 摘要 |
| --- | --- | --- |
| 阻塞 | 1 | Issue 列表行内链接覆盖整页：七页签、搜索、筛选、登记按钮的鼠标点击全部跳到 Issue 详情 |
| 重要 | 3 | 开发者可解决他人 Issue；团队管理（部门负责人）出现写动作；看板「活跃/待处理」重复计数 |
| 次要 | 3 | 错误态显示 `Failed to fetch`；关联链路状态显示 `in_progress`；弹窗 Esc 丢弃输入、必填不前置禁用 |

P1.5 的六态闭环、验证人、证据、SLA、看板/工作台/周报口径在功能上均已跑通；但列表页的点击覆盖使本轮核心「七页签」无法用鼠标验收，且权限与计数存在与契约不一致之处，需修复后复验。

## 二、阻塞（1 项）

### B1 Issue 列表行链接覆盖整页，页签/搜索/登记点击失效

- 实测 1440 下，把鼠标移到「已验证」页签中心，`elementFromPoint` 命中的是 `<a href="/issues/3">…</a>`；真实点击后 URL 变为 `/issues/3`。同样点击搜索框、`登记 Issue` 按钮也都会跳到 `/issues/3`。证据：[点页签后落到详情](computer:///workspace/pms-25mpraj5/docs/p15-shots/42-tab-click-lands-detail.png)
- 根因：行容器用了 `group` 网格但**没有 `position: relative`**（[Issues.tsx L392-L415](file:///workspace/pms-25mpraj5/src/pages/Issues.tsx#L392-L415)），行内 `Link` 的 `after:absolute after:inset-0` 覆盖层（[L415](file:///workspace/pms-25mpraj5/src/pages/Issues.tsx#L415)）于是相对初始包含块铺满整页；实测行 `position: static`，`offsetParent` 为空。对照需求列表的行容器带 `relative`（[Requirements.tsx L67](file:///workspace/pms-25mpraj5/src/pages/Requirements.tsx#L67)）表现正常。
- 影响：鼠标无法切页签（只能键盘 Enter，[键盘切换生效](computer:///workspace/pms-25mpraj5/docs/p15-shots/33-tab-verified-keyboard.png)）、无法输入搜索、无法打开登记弹窗；等于 Issue 列表整页不可用。
- 说明：该行结构在 P1.5 补丁前已存在（存量缺陷，非本轮引入），但直接阻断本轮「七页签」验收，按阻塞处理。

## 三、重要（3 项）

### I1 开发者可对他人 Issue 执行「标记已解决」

- 实测「周扬（开发工程师，非负责人/提出人/测试负责人）」打开 ISS-2026-001，仍出现 `标记已解决`。证据：[开发者看到解决按钮](computer:///workspace/pms-25mpraj5/docs/p15-shots/30-permission-zhou.png)
- 原因：`resolve` 准入额外放行 `issue:update`（[issue-service.js L196-L199](file:///workspace/pms-25mpraj5/server/issue-service.js#L196-L199)），而 developer 角色默认带 `issue:update`（[rbac.js L253-L255](file:///workspace/pms-25mpraj5/server/rbac.js#L253-L255)）；契约 §3.2 规定 `resolve` 仅「负责人、test_lead」。
- 前端按 `actions` 渲染，因此动作直接暴露；建议后端收口（`issue:update` 不再等于可解决他人 Issue），前端无需改。

### I2 团队管理（部门负责人）不是只读，出现接单/解决/关闭

- 实测「罗川（团队管理，部门 1）」在 ISS-2026-004 上看到 `标记已解决`、`关闭`。证据：[团队管理出现写动作](computer:///workspace/pms-25mpraj5/docs/p15-shots/45-permission-team-manager.png)
- 原因：teamManager 默认权限含 `issue:update/verify/close/reopen`（[rbac.js L211-L218](file:///workspace/pms-25mpraj5/server/rbac.js#L211-L218)），与契约 §9「部门负责人有 `issue:view` + `dataScope`，只读」冲突。
- 建议：teamManager 仅保留 `issue:view`（如需协作另开角色），前端随后自然收敛。

### I3 部门看板「问题构成」同时显示活跃与待处理，计数自相矛盾

- 实测项目下钻显示「活跃 3 · 待处理 3 · 处理中 2 · 已重开 0 · 待验证 0 · 已验证待关闭 0 · 已关闭 1」，分状态相加 5 ≠ 活跃 3。证据：[看板问题构成](computer:///workspace/pms-25mpraj5/docs/p15-shots/08-board-drill.png)
- 原因：服务端把历史键 `open` 复用为「活跃」（[board-service.js L596-L610](file:///workspace/pms-25mpraj5/server/board-service.js#L596-L610)），前端又把 `open` 标成「待处理」（[Board.tsx L269-L289](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L269-L289)），于是同一数字出现两次且语义错误。
- 建议：前端不渲染 legacy `open` 键（或服务端不再返回），只保留「活跃 + 各状态 + 待验证 + 已验证待关闭 + 逾期/SLA 逾期」。

## 四、次要（3 项）

### M1 列表错误态出现英文 `Failed to fetch`

- 断开 `/api/issues` 后页面显示「数据加载失败 / Failed to fetch / 重新加载」。证据：[错误态](computer:///workspace/pms-25mpraj5/docs/p15-shots/34-error-state.png)
- 文案直接透传 `error`（[Issues.tsx L338](file:///workspace/pms-25mpraj5/src/pages/Issues.tsx#L338)），建议与 P5 一致改为中文网络错误提示；重试按钮本身可用。

### M2 关联链路状态显示原始枚举 `in_progress`

- Issue 详情「关联」区块的项目状态渲染为 `in_progress`，未本地化。证据：[链路枚举](computer:///workspace/pms-25mpraj5/docs/p15-shots/44-trace-enum.png)
- 来源：`TraceLinksPanel` 直接下传 `item.status`（[TraceLinksPanel.tsx L98](file:///workspace/pms-25mpraj5/src/components/TraceLinksPanel.tsx#L98)），`EntityLink` 原样输出（[EntityLink.tsx L124](file:///workspace/pms-25mpraj5/src/components/EntityLink.tsx#L124)）。建议在 EntityLink 统一走 `statusLabel`。

### M3 解决/验证/关闭/重开弹窗：Esc 直接丢弃输入，必填项不前置禁用

- 解决弹窗输入内容后按 Esc 直接关闭，再次打开草稿为空；「确认解决」「确认重开」在必填为空时仍可点击，仅靠服务端返回「请填写解决说明后再标记已解决」「请填写重开原因」。证据：[解决弹窗](computer:///workspace/pms-25mpraj5/docs/p15-shots/38-resolve-dirty.png)
- 位置：[IssueDetail.tsx L1220-L1261](file:///workspace/pms-25mpraj5/src/pages/IssueDetail.tsx#L1220-L1261)（解决）、[L1335-L1371](file:///workspace/pms-25mpraj5/src/pages/IssueDetail.tsx#L1335-L1371)（重开）；验证/关闭弹窗同构。
- 建议：弹窗补脏态确认（与制品抽屉一致），必填不足时禁用提交按钮。

## 五、复验通过项

### 1. Issue 列表（渲染与口径）

- 七页签齐全且计数正确：全部 8 / 待处理 3 / 处理中 3 / 待验证 1 / 已验证 0 / 已关闭 1 / 已重开 0；流转后为 8 / 2 / 2 / 1 / 1 / 1 / 1，分项之和始终等于全部。证据：[列表 1440](computer:///workspace/pms-25mpraj5/docs/p15-shots/01-issues-list-1440.png)、[流转后](computer:///workspace/pms-25mpraj5/docs/p15-shots/21-issues-list-after.png)
- 「接近超时」徽标（ISS-2026-002）与「已逾期」（ISS-2026-001/003/007）同时可见；行内显示「验证 顾行/陈晨」。键盘切换「已验证」可正确筛出 ISS-2026-005。证据：[接近超时详情](computer:///workspace/pms-25mpraj5/docs/p15-shots/23-issue2-at-risk.png)
- 三态：加载「正在加载 Issue 列表…」、空态「没有找到匹配的 Issue / 清空筛选」均正常；错误态见 M1。证据：[加载态](computer:///workspace/pms-25mpraj5/docs/p15-shots/35-loading-state.png)、[空态](computer:///workspace/pms-25mpraj5/docs/p15-shots/36-empty-state.png)

### 2. Issue 详情（闭环）

- 五步状态条「登记问题 → 处理中 → 已解决 → 已验证 → 关闭归档」按当前状态高亮/置灰；已验证态显示「已验证 沈悦 待关闭」，已关闭态第 5 步完成。证据：[步骤条](computer:///workspace/pms-25mpraj5/docs/p15-shots/37-step-bar.png)、[已验证](computer:///workspace/pms-25mpraj5/docs/p15-shots/14-issue5-verified.png)、[已重开](computer:///workspace/pms-25mpraj5/docs/p15-shots/16-issue6-reopened.png)
- 动作严格按 `actions`：验证人沈悦仅见「验证通过/重新打开」；管理员关闭态见「重新打开」；非提出人看不到「编辑信息/删除」，非上传人看不到证据删除按钮（沈悦在 #1 仍有解决/关闭，属 I2 同类权限问题）。证据：[验证人动作](computer:///workspace/pms-25mpraj5/docs/p15-shots/12-issue5-verify-action.png)、[非提出人视图](computer:///workspace/pms-25mpraj5/docs/p15-shots/22-permission-guest.png)
- 四类弹窗可用：解决（解决说明）、验证（可选说明 + 关闭 3 工作日提示）、关闭（原因四选一）、重开（原因必填）；解决/验证/关闭/重开调用后状态与 toast 正确。证据：[验证弹窗](computer:///workspace/pms-25mpraj5/docs/p15-shots/13-verify-dialog.png)、[关闭弹窗](computer:///workspace/pms-25mpraj5/docs/p15-shots/17-close-dialog.png)、[解决弹窗](computer:///workspace/pms-25mpraj5/docs/p15-shots/19-resolve-dialog.png)
- 证据：上传（类型/说明/上传按钮）、下载 `200`、软删除仅上传人/管理员可见并生效；P0 解决前至少 1 条的提示在位。证据：[证据区](computer:///workspace/pms-25mpraj5/docs/p15-shots/04-issue-evidence.png)、[上传后](computer:///workspace/pms-25mpraj5/docs/p15-shots/05-issue-evidence-after.png)
- SLA 徽标：`已逾期 + SLA 已逾期` / `接近超时` 分别对应 breached / at_risk；历程页含「验证通过」等 P1.5 事件。证据：[SLA 徽标](computer:///workspace/pms-25mpraj5/docs/p15-shots/23-issue2-at-risk.png)、[历程](computer:///workspace/pms-25mpraj5/docs/p15-shots/43-issue-journey.png)

### 3. 项目测试负责人与默认验证人

- 项目概览显示「TEST LEAD 沈悦 · Issue 默认验证人：沈悦」，可添加/取消；新建 Issue（项目 3）未指定验证人时接口返回 `verifier=沈悦`。证据：[测试负责人卡片](computer:///workspace/pms-25mpraj5/docs/p15-shots/06-project-testlead.png)

### 4. 看板 / 工作台 / 项目卡 / 周报口径

- 部门看板下钻「问题构成」已中文化（活跃、待处理、处理中、已重开、待验证、已验证待关闭、已关闭、P0/P1、逾期、SLA 逾期），其中「活跃/待处理」重复见 I3。
- 工作台：验证人沈悦出现「待验证问题 ISS-2026-008」，「待关闭问题 ISS-2026-005」（提出人视角）；验证后 ISS-005 从待验证转为待关闭。证据：[工作台待办](computer:///workspace/pms-25mpraj5/docs/p15-shots/11-workbench-verifier.png)、[验证后](computer:///workspace/pms-25mpraj5/docs/p15-shots/46-workbench-after-verify.png)
- 项目卡：`活跃 Issue 3 · P0/P1 2 · 待验证 1`；周报「结转：活跃 3 · 待验证 1」，`resolved` 只记「已解决」不计入已关闭，与看板/工作台一致。证据：[周报详情](computer:///workspace/pms-25mpraj5/docs/p15-shots/41-weekly-detail-final.png)、[周报列表](computer:///workspace/pms-25mpraj5/docs/p15-shots/09-weekly-list.png)

### 5. 响应式、字号与权限可见性

- 1440 / 820 / 390 下 Issue 列表、Issue 详情、部门看板均无页面级横向溢出（`scrollWidth-clientWidth = 0`）；390 列表页签换行两排、详情动作纵向排列、证据区不溢出。证据：[390 列表](computer:///workspace/pms-25mpraj5/docs/p15-shots/28-issues-390.png)、[390 详情](computer:///workspace/pms-25mpraj5/docs/p15-shots/29-issue-detail-390.png)、[820 列表](computer:///workspace/pms-25mpraj5/docs/p15-shots/28-issues-820.png)
- 详情页可见文本最小字号 11px，未发现 10px 及以下；中文枚举除 M1/M2 外均已本地化。

## 六、其他观察（不计入问题数）

- 已重开 Issue 的第 3 步显示「已解决 / 尚未解决」，与「处理结论」中保留的历史解决说明并存，建议后续区分「历史已解决」与「当前重开周期」。
- 详情头部同时出现「已逾期」与「SLA 已逾期」两枚徽标，语义重复但信息一致，可按需合并。

## 七、证据截图

- [列表 1440](computer:///workspace/pms-25mpraj5/docs/p15-shots/01-issues-list-1440.png)
- [详情头部](computer:///workspace/pms-25mpraj5/docs/p15-shots/03-issue-detail-top.png)
- [证据区](computer:///workspace/pms-25mpraj5/docs/p15-shots/04-issue-evidence.png)
- [证据上传后](computer:///workspace/pms-25mpraj5/docs/p15-shots/05-issue-evidence-after.png)
- [项目测试负责人](computer:///workspace/pms-25mpraj5/docs/p15-shots/06-project-testlead.png)
- [部门看板](computer:///workspace/pms-25mpraj5/docs/p15-shots/07-board-1440.png)
- [看板问题构成](computer:///workspace/pms-25mpraj5/docs/p15-shots/08-board-drill.png)
- [周报列表](computer:///workspace/pms-25mpraj5/docs/p15-shots/09-weekly-list.png)
- [工作台验证人待办](computer:///workspace/pms-25mpraj5/docs/p15-shots/11-workbench-verifier.png)
- [验证弹窗](computer:///workspace/pms-25mpraj5/docs/p15-shots/13-verify-dialog.png)
- [已验证状态](computer:///workspace/pms-25mpraj5/docs/p15-shots/14-issue5-verified.png)
- [重开弹窗](computer:///workspace/pms-25mpraj5/docs/p15-shots/15-reopen-dialog.png)
- [已重开状态](computer:///workspace/pms-25mpraj5/docs/p15-shots/16-issue6-reopened.png)
- [关闭弹窗](computer:///workspace/pms-25mpraj5/docs/p15-shots/17-close-dialog.png)
- [解决弹窗](computer:///workspace/pms-25mpraj5/docs/p15-shots/19-resolve-dialog.png)
- [流转后列表](computer:///workspace/pms-25mpraj5/docs/p15-shots/21-issues-list-after.png)
- [非提出人视图](computer:///workspace/pms-25mpraj5/docs/p15-shots/22-permission-guest.png)
- [接近超时详情](computer:///workspace/pms-25mpraj5/docs/p15-shots/23-issue2-at-risk.png)
- [390 列表](computer:///workspace/pms-25mpraj5/docs/p15-shots/28-issues-390.png)
- [390 详情](computer:///workspace/pms-25mpraj5/docs/p15-shots/29-issue-detail-390.png)
- [820 列表](computer:///workspace/pms-25mpraj5/docs/p15-shots/28-issues-820.png)
- [开发者越权动作](computer:///workspace/pms-25mpraj5/docs/p15-shots/30-permission-zhou.png)
- [键盘切换页签](computer:///workspace/pms-25mpraj5/docs/p15-shots/33-tab-verified-keyboard.png)
- [错误态](computer:///workspace/pms-25mpraj5/docs/p15-shots/34-error-state.png)
- [加载态](computer:///workspace/pms-25mpraj5/docs/p15-shots/35-loading-state.png)
- [空态](computer:///workspace/pms-25mpraj5/docs/p15-shots/36-empty-state.png)
- [五步状态条](computer:///workspace/pms-25mpraj5/docs/p15-shots/37-step-bar.png)
- [解决弹窗脏态](computer:///workspace/pms-25mpraj5/docs/p15-shots/38-resolve-dirty.png)
- [周报口径](computer:///workspace/pms-25mpraj5/docs/p15-shots/41-weekly-detail-final.png)
- [点页签落到详情](computer:///workspace/pms-25mpraj5/docs/p15-shots/42-tab-click-lands-detail.png)
- [Issue 历程](computer:///workspace/pms-25mpraj5/docs/p15-shots/43-issue-journey.png)
- [链路枚举](computer:///workspace/pms-25mpraj5/docs/p15-shots/44-trace-enum.png)
- [团队管理写动作](computer:///workspace/pms-25mpraj5/docs/p15-shots/45-permission-team-manager.png)
- [验证后工作台](computer:///workspace/pms-25mpraj5/docs/p15-shots/46-workbench-after-verify.png)

## 八、环境与数据说明

- 工作区已应用 `pms-p15.patch`（28 文件）并用 `PMS_DATA_DIR` 默认库启动；种子数据之外为评审准备：新建 1 条 P1 Issue、上传 4 条证据（删除 1 条）、调整 2 条 Issue 的 SLA 截止时间、为项目 3 添加测试负责人、生成并重生成周报、执行验证/关闭/重开/解决各 1 次。
- 为多账号走查，重置了 `admin`、`shenyue`、`suhe`、`zhouyang`、`luochuan` 的测试密码并清理限流记录；未修改产品代码与权限配置。
- 补丁 SHA 已与提供值核对一致；`npm test` 结果与提供值一致（163 / 162 / 1）。
