# P4 UI/UX 评审复验报告（Round 2）

- 复验时间：2026-12-17
- 补丁：`pms-p3-p5-full.patch`，68 文件，SHA-256 `36448a01737d310870c1b818688fda967257087c15791288e1df7a721bcf6ccf`；基线 `ccc5519`（P3 起点），`git apply` 成功。
- 构建/测试：`npm run build` 通过；`npm test` 139 项 / 138 通过 / 1 跳过 / 0 失败，与提交口径一致。
- 复验方式：Chrome 1440×960；重点看 P4 页面与开关，源码不改，仅应用补丁、写入测试数据与截图。
- 数据：新库自动种子；为逾期周报复验，以陈晨身份生成并发布项目 4 的 `2026-W50` 周报（仍为待确认）；测试产生的稍后状态已恢复；`data/p4-flags.json` 已删除。

## 一、结论：可交付

| 级别 | 数量 | 说明 |
| --- | --- | --- |
| 阻塞 | 0 | 原批量条/撤销条裁切、覆盖筛选栏问题已修复 |
| 重要 | 0 | 成员区分、只读提示、状态开关、错误文案、逾期周报均已修复 |
| 次要 | 0 必须修 | 8 项抽查全部通过；仅“待处理通知”解释文案可再精确，属交付后可选优化 |

原报告 1 阻塞 + 5 重要 + 8 次要均已定点复验通过，未发现新增阻塞/重要问题。

## 二、阻塞项复验（B1）

### 批量条/撤销条 portal 后定位正确

- 批量条父节点已变为 `BODY`：`{ parent: "BODY", top: 891, bottom: 942, vh: 960, position: "fixed" }`，底部距视口 18px，完整可见、不再裁切。证据：[批量条 1440](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/01-batch-1440.png)
- 短列表撤销条：`{ parent: "BODY", top: 835, bottom: 886 }`，筛选栏 `{ top: 369, bottom: 429 }`，`overlap: false`；固定在视口底部 74px，不再盖住搜索/来源/象限筛选行。证据：[撤销条 1440](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/02-undo-list-1440.png)
- 代码：`createPortal` 用于批量条与撤销条（[Workbench.tsx L845-L900](file:///workspace/pms-25mpraj5/src/pages/Workbench.tsx#L845-L900)），浮层回归视口定位。

## 三、重要项复验（I1–I5）

### I1 部门视图显示成员，同名待办可区分（通过）

- 本部门 49 条待办，第一象限 3 张同名预警副标题分别为“客户 360° 视图升级 · 红色预警 · 林一 / 苏禾 / 邵宁”，可直接区分责任人。证据：[部门视图](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/03-manager-dept-1440.png)
- 代码：[WorkItemCard.tsx L135](file:///workspace/pms-25mpraj5/src/components/workbench/WorkItemCard.tsx#L135) 在成员存在时追加 `· 成员名`。

### I2 只读提示正确，抽屉不误报开关（通过）

- 页头说明改为“管理者视图为只读…”，页头下新增整行提示“管理者视图 · 只读：可以查看「本部门」范围内的待办，但不能代替成员稍后、完成或移动”；不再宣传 1–4/S/D 快捷键。证据：[部门视图只读提示](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/03-manager-dept-1440.png)
- 抽屉徽标为“管理者视图 · 只读”，提示为“管理者视图只读：可以查看范围内的待办，但不能代替成员稍后、完成或移动”，已无 `PMS_P4_STATE=0` 字样；底部仅“打开来源 / 关闭”。证据：[只读抽屉](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/04-manager-drawer-1440.png)
- 只读卡片复选框 0、操作图标 0、拖拽手柄 0、`draggable=false`；开关提示条件为 `!readOnly && !stateEnabled`（[WorkItemDrawer.tsx L169-L175](file:///workspace/pms-25mpraj5/src/components/workbench/WorkItemDrawer.tsx#L169-L175)）。

### I3 状态开关关闭时禁勾选与批量（通过）

- `PMS_P4_STATE=false` 实测：复选框 0、批量条 0、卡片操作 0、`draggable=false`；批量条渲染条件已加 `stateEnabled`（[Workbench.tsx L845-L847](file:///workspace/pms-25mpraj5/src/pages/Workbench.tsx#L845-L847)）。证据：[状态开关关闭](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/05-state-off.png)
- 抽屉内保留“状态操作已停用（PMS_P4_STATE=0）”提示，与真实原因一致。

### I4 错误态中文（通过）

- 拦截 `/api/workbench` 后显示“数据加载失败 / 网络异常，请检查连接后重试。/ 重新加载”，不再出现 `Failed to fetch`。证据：[错误态中文](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/06-error-cn.png)
- 代码：[workbench.ts L150-L185](file:///workspace/pms-25mpraj5/src/lib/workbench.ts#L150-L185)。

### I5 逾期周报标逾期（通过）

- 周报确认截止 `2026-12-14`，当前 `2026-12-17`：卡片显示“待我确认 · 已逾期 3 天”，综合分 88，排到“现在做”首位；“已逾期”计数由 1 变 2。证据：[逾期周报卡片](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/08-weekly-overdue.png)
- 抽屉显示“截止 2026-12-14 · 已逾期 3 天”，原因标签含“已逾期 3 天”。证据：[逾期周报抽屉](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/11-weekly-drawer-overdue.png)
- 代码：[workbench-adapters.js L344-L347](file:///workspace/pms-25mpraj5/server/workbench-adapters.js#L344-L347) 已按 `confirmDeadlineAt` 计算 `overdueDays`。

## 四、次要 8 项抽查（全部通过）

| # | 复验结果 | 证据/位置 |
| --- | --- | --- |
| M1 撤销说明 | 通过：稍后撤销条显示“会重新回到四象限”；完成撤销文案为“只清除完成标记，不回滚来源动作”，toast 为“已清除完成标记，来源动作不会回滚” | [撤销条](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/10-undo-hint.png)；[Workbench.tsx L91-L97](file:///workspace/pms-25mpraj5/src/pages/Workbench.tsx#L91-L97)、[L439](file:///workspace/pms-25mpraj5/src/pages/Workbench.tsx#L439) |
| M2 面包屑 | 通过：`/notifications` 顶栏为“工作空间 / 通知中心”；工作台关闭时 `/` 兜底为“工作台” | [通知页面包屑](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/07-notifications-breadcrumb.png)；[TopBar.tsx L109-L112](file:///workspace/pms-25mpraj5/src/components/TopBar.tsx#L109-L112) |
| M3 只读手柄 | 通过：只读卡片拖拽手柄数量 0，显示空占位；仅可选中时显示复选框、可拖拽时显示手柄 | [部门视图](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/03-manager-dept-1440.png)；[WorkItemCard.tsx L90-L108](file:///workspace/pms-25mpraj5/src/components/workbench/WorkItemCard.tsx#L90-L108) |
| M4 徽标语义 | 通过：列表行徽标统一中性色，不再按预警红/任务绿着色；来源保留在副标题 | [列表徽标](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/09-list-badge.png)；[Workbench.tsx L1423](file:///workspace/pms-25mpraj5/src/pages/Workbench.tsx#L1423) |
| M5 移动端 token | 通过：铃铛徽标边框改为 `border-[color:var(--ink-950)]`，不再新增 hex | [Layout.tsx L845](file:///workspace/pms-25mpraj5/src/components/Layout.tsx#L845) |
| M6 待办口径 | 通过：统计改名为“待处理通知”，并新增“不含工作台待办”说明；0 与顶栏 23 的口径差异已可解释 | [通知页](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/07-notifications-breadcrumb.png)；[Notifications.tsx L166-L176](file:///workspace/pms-25mpraj5/src/pages/Notifications.tsx#L166-L176)。可选：把“仅统计未读通知”细化为“仅统计评审/变更/指派等需处理类型的未读通知”，避免“未读 12 / 待处理 0”的瞬时疑惑 |
| M7 11px | 通过：Workbench、TopBar、workbench 组件内 `text-[11px]`/`text-[11.5px]` 字面量计数为 0，字号走 token | 代码检索结果 0 |
| M8 aria | 通过：范围切换、四象限/列表、快捷筛选、进行中/已稍后/已完成均带 `aria-pressed`，DOM 实测状态正确；计数卡也为可切换按钮 | [Workbench.tsx L655-L678](file:///workspace/pms-25mpraj5/src/pages/Workbench.tsx#L655-L678)、[L982](file:///workspace/pms-25mpraj5/src/pages/Workbench.tsx#L982)、[L1258](file:///workspace/pms-25mpraj5/src/pages/Workbench.tsx#L1258) |

## 五、回归确认

- 四象限/列表、稍后/完成/恢复、拖拽与 1–4/S/D/Enter 键盘、60 秒轮询未受 portal 改动影响。
- 只读部门视图卡片无复选框/操作/手柄，抽屉仅“打开来源 / 关闭”。
- `/notifications`、收件箱、`/` 与 `/dashboard` 重定向保持正常。
- 1440×960 实测批量条与撤销条均在视口内且不与筛选栏相交。
- 未发现新增 `window.confirm`；P4 新增文件无 hex。

## 六、证据截图

- [批量条完整显示](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/01-batch-1440.png)
- [撤销条不覆盖筛选栏](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/02-undo-list-1440.png)
- [部门视图成员名与只读提示](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/03-manager-dept-1440.png)
- [只读抽屉](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/04-manager-drawer-1440.png)
- [状态开关关闭](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/05-state-off.png)
- [错误态中文](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/06-error-cn.png)
- [通知页面包屑](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/07-notifications-breadcrumb.png)
- [逾期周报卡片](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/08-weekly-overdue.png)
- [列表徽标](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/09-list-badge.png)
- [撤销说明](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/10-undo-hint.png)
- [逾期周报抽屉](computer:///workspace/pms-25mpraj5/docs/p4r2-uiux-shots/11-weekly-drawer-overdue.png)

## 七、复验数据说明

- 生成并发布项目 4 `2026-W50` 周报 1 份（确认截止 12-14），用于验证逾期展示；未执行确认，未锁定/重开。
- 为测量撤销条曾短暂稍后 1 条待办，测量后已通过接口恢复；当前无遗留稍后项。
- 测试开关已恢复默认，临时 `data/p4-flags.json` 已删除；源码未改动，工作区为补丁的 68 文件 + 本报告与截图目录。
