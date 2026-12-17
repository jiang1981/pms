# P3 周报与部门视图 UI/UX 评审报告

- 评审时间：2026-12-17
- 评审对象：P3 full 补丁 `current-changes-p3-full.patch`（36 个文件，4,090,346 字节，SHA-256 `fb875df95c99be4d203e619de54966903a1adfc9da40a6384869192b163fecd9`；基线 `ccc5519207cecca9870f0d7e7651b27f79dda90d`，apply 后 36/36 与工作区一致）
- 代码基线：`p3-review` 分支（基线 + P3 full），`npm run build` 通过，`npm start` 运行于 `127.0.0.1:3001`
- 评审方式：代码走查 + Chrome 真机交互（1440×900 / 820×900，另核 1024）+ 接口响应核对；账号：admin（林一，dataScope=all）、邵宁（部门负责人，综合管理室）、周扬 / 沈悦 / 顾行（确认人）
- 数据：干净库启动自动生成项目 3、4 的 `2026-W50` 草稿；为覆盖补交/迟报与里程碑信心，补充 3 份日报（12-10 / 12-15 / 12-16，均迟报且补交）与 3 个里程碑（high/medium/low）；周报全链路操作至 v4（锁定 → 重开）
- 源码：**未修改任何源码**；`git status` 仍为 P3 补丁的 36 个变更
- 截图：`docs/p3-uiux-shots/`（68 张，1440 / 1024 / 820）

## 一、结论：需修复

| 级别 | 数量 | 摘要 |
| --- | --- | --- |
| 阻塞 | 0 | 默认开关（双开）下 P3 主链路可用，无数据错误或不可用页面 |
| 重要 | 4 | P3 开关未下发导致单开单关时入口断头；列表 ≤1180 隐藏操作列；同名“确认进度”两义；指标卡按当前页计算 |
| 次要 | 8 | 版本历史英文枚举、末位确认 toast 文案、发布无二次确认、新增 10.5px 字号、404/网络错误文案、异议未分组、里程碑先验信心不外显、管理员“本部门”文案 |

周报主链路（生成 → 发布 → 确认 → 异议 → 处理 → 叙事 → 锁定 → 重开 → 重生成 → 导出）实测全部走通，锁定/重开/叙事取消均使用 `ConfirmDialog`，无 `window.confirm`，无新增 hex/rgb，1440/820 均无横向滚动。关卡在“开关关闭”和“列表自适应”两处，需修复后复验。

## 二、评审范围逐项结论

| # | 范围 | 结论 | 关键证据 |
| --- | --- | --- | --- |
| 1 | 周报列表（我的/项目/待我确认/本部门） | 通过 | 四视图均可用，筛选/指标/只读提示条正确；[列表 1440](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-list-1440-current.png)、[项目周报](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-project-1440.png)、[待我确认（周扬，2 条）](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-pending-zhou-current-1440.png)、[本部门](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-department-current-1440.png) |
| 1 | 周报详情（章节、来源回链、确认、异议、叙事、发布/重生成/锁定/重开/版本历史、导出） | 通过 | 9 个章节条目均带“查看来源”；确认 1/4 → 4/4；异议含“针对条目”下拉；叙事内联编辑 + 脏态取消确认；锁定/重开 ConfirmDialog；v1–v4 历史；MD/CSV 均下载成功 |
| 2 | 部门日报/周报视图、3 次点击、只读与导出 | 通过 | 部门日报 4 指标 + 人员覆盖 + 明细；部门周报仅非草稿、只读（无确认/编辑/锁定），逐行 MD 导出 + 部门日报 CSV；路径点击数见 §五 |
| 3 | 日报补交提示、迟报徽标、详情状态条 | 通过 | 列表“迟报/补交”徽标；详情顶部“已提交 · 迟报”+ 补交提示条与“查看该期周报”回链（W50 → `/reports/weekly/4`） |
| 3 | 里程碑信心展示 | 通过（有保留） | 点检后列表显示“2026-12-17 · 正常 · 信心高”；抽屉显示计划信心“信心 低”；未点检里程碑列表只显示“待首次点检”，见次要 m7 |
| 4 | 菜单与开关关闭时的入口/页面处理 | **需修复** | 双关时菜单隐藏、`/reports/weekly` 显示“周报功能未启用”；但“部门日报关闭 + 周报开启”时部门视图默认落地禁用页且无页签，部门周报只能手输 `?view=weekly`，见 I1 |
| 5 | 风格一致性、三态、脏态、Drawer/ConfirmDialog、1440/820、无新增 hex、无 window.confirm | **部分需修复** | 三态齐全、弹窗统一、0 hex/rgb、0 `window.confirm`；但 ≤1180 操作列消失（I2）、字号 10.5px（m4）、列表指标口径（I4） |

## 三、重要问题（4 条）

### I1 P3 开关未下发到前端 `features`，单开单关时入口与页签错乱

| 项目 | 内容 |
| --- | --- |
| 证据（代码） | 会话只下发 P2 四个开关：[server/index.js](file:///workspace/pms-25mpraj5/server/index.js#L10256-L10261) 的 `features` 仅含 `state/board/trace/milestone`；而前端按 `features.weekly` / `features.deptDaily` 判定：[DepartmentReports.tsx](file:///workspace/pms-25mpraj5/src/pages/DepartmentReports.tsx#L47-L51)、[WeeklyReports.tsx](file:///workspace/pms-25mpraj5/src/pages/WeeklyReports.tsx#L91)、[WeeklyReportDetail.tsx](file:///workspace/pms-25mpraj5/src/pages/WeeklyReportDetail.tsx#L206)。P3 字段永远 `undefined`，这三处前端门禁是死代码 |
| 证据（实测） | `data/p3-flags.json` 设 `PMS_P3_DEPT_DAILY=false`（热生效，无需重启）：侧栏仍保留“部门视图”，默认进入后显示“部门日报视图未启用”，且禁用分支在 Tabs 之前 return（[L147-L165](file:///workspace/pms-25mpraj5/src/pages/DepartmentReports.tsx#L147-L165) 早于 [L192-L200](file:///workspace/pms-25mpraj5/src/pages/DepartmentReports.tsx#L192-L200)），**页面没有任何页签**，部门周报只能手工拼 `?view=weekly`。截图：[dept-daily-off-entry](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-daily-off-entry-1440.png) |
| 证据（反向） | `PMS_P3_WEEKLY=false` 时菜单已隐藏“周报”，但部门视图仍显示“部门周报”页签，点入是“周报功能未启用”的整页空态；日报页“部门视图”按钮直达 `?view=daily`，同样落在无页签的禁用页。截图：[dept-weekly-off-entry](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-weekly-off-entry-1440.png)、[weekly-disabled](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-disabled-1440.png)、[dept-daily-disabled](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-daily-disabled-1440.png) |
| 影响 | 契约附录 B 的回滚开关在“只关一个”的运维场景不可用：关部门日报会连带把部门周报隐藏成死路；关周报仍暴露不可用页签。双开默认态不受影响 |
| 建议 | `features` 增加 `weekly/deptDaily/scheduler`；`canDept*` 恢复由 `features` 判定；关闭时页签同步隐藏，并在默认视图不可用时回落到仍开启的视图（或直接隐藏“部门视图”入口） |

### I2 周报列表在 ≤1180 隐藏“操作”列，1024/820 既无导出也无显式查看入口

| 项目 | 内容 |
| --- | --- |
| 证据（代码） | 表头与数据行都使用 `max-[1181px]:[&>*:nth-child(7)]:hidden` 隐藏第 7 列：[WeeklyReports.tsx L406](file:///workspace/pms-25mpraj5/src/pages/WeeklyReports.tsx#L406)、[L419](file:///workspace/pms-25mpraj5/src/pages/WeeklyReports.tsx#L419)；该列正是“导出 / 继续|查看”按钮组 [L461-L484](file:///workspace/pms-25mpraj5/src/pages/WeeklyReports.tsx#L461-L484) |
| 证据（实测） | 1024 宽：页面可见按钮只有“生成周报”和 4 个 scope、2 个 Select，`导出` 按钮数 = 0；820 宽同样为 0。整行 `role=button`、`cursor:pointer`、Enter 可进入详情，但卡片上无箭头/按钮/焦点样式。截图：[1024](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-list-1024.png)、[820](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-list-820-current.png) |
| 影响 | 1024–1180 的笔记本/分屏用户丢失列表导出；820 触屏用户没有可见的可点击 affordance，整行高度约 270px 全为只读信息 |
| 建议 | 901–1180 保留操作列（可只留图标 + `aria-label`）；≤900 在卡片底部固定“查看 / 导出”一行，或至少在标题右侧加 chevron 与 `:focus-visible` 描边。部门视图的图标导出按钮已有 `title` + `aria-label`，可复用该做法 |

### I3 同一屏出现两个“确认进度”，含义不同

| 项目 | 内容 |
| --- | --- |
| 证据（代码） | 头部进度卡：[WeeklyReportDetail.tsx L378-L381](file:///workspace/pms-25mpraj5/src/pages/WeeklyReportDetail.tsx#L378-L381) 显示责任人确认 `x/y`；同一页 StatsStrip：[L397](file:///workspace/pms-25mpraj5/src/pages/WeeklyReportDetail.tsx#L397) 又显示“确认进度 60% / 实际确认”（项目确认进度快照） |
| 证据（实测） | 同一屏同时出现“确认进度 4/4”和“确认进度 60%”：[weekly-all-confirmed](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-all-confirmed-1440.png)；820 堆叠后更紧邻：[weekly-detail-820](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-detail-820-current.png) |
| 影响 | 用户容易把 60% 误读为“60% 责任人已确认”，与真实 4/4 冲突；周报的核心是责任人确认，这个歧义会直接影响判断 |
| 建议 | 头部卡改为“责任人确认”或“确认情况”，统计条保留“确认进度（项目）”；或在统计条 hint 明确“项目口径” |

### I4 列表指标卡按“当前页 20 条”计算，与“周报总数”口径不一致（潜在）

| 项目 | 内容 |
| --- | --- |
| 证据（代码） | [WeeklyReports.tsx L136-L152](file:///workspace/pms-25mpraj5/src/pages/WeeklyReports.tsx#L136-L152)：“周报总数”用 `total`，而“待确认 / 逾期 / 未解决异议”用 `items.filter(...)`（`size=20`，仅当前页）；列表接口只返回当页，不返回汇总：[weekly-report.js L308-L357](file:///workspace/pms-25mpraj5/server/weekly-report.js#L308-L357) |
| 影响 | 当前数据只有 2 条，视觉正确；一旦某视图超过 20 条（周报按周累积，3 个部门、多项目很快达到），“周报总数 25 / 待确认 1”这类组合会失真，且无任何提示 |
| 建议 | 列表接口按当前 where 返回 `summary{pending,overdue,objections}`，或前端单独请求计数；不要用当页 items 代表全局 |

## 四、次要问题（8 条）

| # | 问题 | 证据 | 建议 |
| --- | --- | --- | --- |
| m1 | 版本历史直接显示内部枚举：`生成：reopen / manual / manual_backfill` | [WeeklyReportDetail.tsx L634](file:///workspace/pms-25mpraj5/src/pages/WeeklyReportDetail.tsx#L634)；实测 v1–v4 显示 `manual_backfill`、`reopen`、`manual`；[locked](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-locked-1440.png) | `generatedBy` 映射中文（手动 / 重开 / 历史回填） |
| m2 | 最后一位确认人完成后 toast 仍是“已确认，等待其他责任人完成确认” | [L679](file:///workspace/pms-25mpraj5/src/pages/WeeklyReportDetail.tsx#L679)；实测 4/4 时仍显示该文案；契约 §9.4 要求“已确认，等待锁定” | 按 `confirmProgress.pending === 0` 分支文案 |
| m3 | “发布并收集确认”无二次确认，点击即进入待确认并通知全部责任人 | [L292](file:///workspace/pms-25mpraj5/src/pages/WeeklyReportDetail.tsx#L292)；实测点击后 `[role=dialog]` 数量为 0，直接 `0/5 待确认`；[published-direct](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-published-direct-1440.png) | 契约只强制锁定/重开走 `DangerConfirm`；建议发布也用轻量 ConfirmDialog（说明“将通知 5 位责任人”） |
| m4 | 新增 `10.5px`（16 处）与 `10px`（2 处）字号，低于 token 阶梯 11px | `grep text-\[10.5px\]` 全部落在 P3 三个页面；[WeeklyReportDetail.tsx L446](file:///workspace/pms-25mpraj5/src/pages/WeeklyReportDetail.tsx#L446) 等 | 统一回 `11px`（`--text-meta`），保持全站字号阶梯 |
| m5 | 404 详情标题与描述重复“周报不存在或不可见”，且仍给“重新加载”；网络错误显示英文 `Failed to fetch` | [L246-L250](file:///workspace/pms-25mpraj5/src/pages/WeeklyReportDetail.tsx#L246-L250)；[404](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-detail-404-1440.png)、[error](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-detail-error-1440.png) | 404 用“返回周报列表”；未知错误文案中文化（“网络异常，请稍后重试”） |
| m6 | 待确认收件箱未把“已提异议”单独分组（契约 §9.2/§9.4） | 仅行内 `已提异议` 徽标，[WeeklyReports.tsx L637](file:///workspace/pms-25mpraj5/src/pages/WeeklyReports.tsx#L637)；逾期排序已按 `confirmDeadlineAt` 生效 | 增加“有异议”分组并置顶，或至少 tab 计数分列 |
| m7 | 里程碑列表只显示“最近点检”的信心；未点检里程碑的 medium/low 先验信心不外显 | [ProjectDetail.tsx L4387-L4400](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4387-L4400) 只读 `lastCheckpoint`；抽屉 [L4962](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4962) 才回落 `milestone.confidence`；[列表 820](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/milestone-confidence-820.png) vs [抽屉低信心](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/milestone-drawer-low-1440.png) | 未点检时在“最近点检”列显示“计划信心：低/中/高”，或并入状态徽标 |
| m8 | `dataScope=all` 的管理员在“本部门”视图看到跨部门数据，但提示条仍写“本部门”；只关周报时该视图仍显示“部门周报”页签 | 提示条 [WeeklyReports.tsx L250-L256](file:///workspace/pms-25mpraj5/src/pages/WeeklyReports.tsx#L250-L256)，实测 admin 在“本部门”同时看到综合管理室与工控软件室；[截图](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-department-current-1440.png) | 按 `dataScope` 切换为“全部部门/本部门”；与 I1 一并修页签显隐 |

补充观察（不计级）：契约 §9.2 的“批量生成/发布”未实现，当前只能单项目生成；周报关闭页文案直接暴露 `PMS_P3_WEEKLY` 与“P3”给业务用户，与部门视图的用户化文案不一致。

## 五、通过项与证据索引

### 5.1 3 次点击可达

| 目标 | 路径 | 点击数 |
| --- | --- | --- |
| 周报详情（负责人） | 侧栏“周报” → 行内“查看/继续” | 2 |
| 待我确认详情 | 侧栏“周报” → “待我确认” → “去确认” | 3 |
| 部门周报详情 | 侧栏“部门视图” → “部门周报” → “查看” | 3 |
| 部门日报详情 | 侧栏“部门视图” → “查看” | 2 |

### 5.2 周报全链路（实测顺序）

| 环节 | 结果 | 证据 |
| --- | --- | --- |
| 草稿详情 | 章节/叙事/确认人 | [draft](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-detail-draft-1440.png) |
| 发布并收集确认 | 直接进入待确认，0/4 | [published](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-detail-published-1440.png) |
| 确认 | Modal 含可选备注，确认后 1/4 | [confirm](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-confirm-one-1440.png)、[confirmed-one](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-confirmed-one-1440.png) |
| 提异议 | Modal 含“针对条目（整份 + 9 条）”与 5–500 字原因 | [objection modal](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-objection-modal-1440.png)、[raised](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-objection-raised-1440.png) |
| 处理异议 | 接受/驳回 + 处理说明 | [resolve](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-objection-resolve-1440.png)、[resolved](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-objection-resolved-1440.png) |
| 叙事 | 页内三块编辑 + 人工标记 + 脏态取消确认 | [editing](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-narrative-editing-1440.png)、[cancel guard](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-narrative-cancel-guard-1440.png) |
| 锁定 | ConfirmDialog + 危险按钮，锁定后仅“重开” | [lock confirm](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-lock-confirm-1440.png)、[locked](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-locked-1440.png) |
| 重开 | 原因 5–300 字 + 可选重生成，生成 v4 且确认重置 | [reopen](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-reopen-confirm-1440.png)、[v4](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-reopened-v4-1440.png) |
| 重新生成 | 原因必填，生成 v3 并提示“确认进度已重置” | [regenerate](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-regenerate-modal-1440.png)、[regenerated](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-regenerated-1440.png) |
| 导出 | MD / CSV 均下载，文件名 `PM-2026-003-2026-W50.md/.csv` | 详情操作区 |
| 催办 | toast“已提醒未确认责任人” | — |

### 5.3 部门视图 / 日报补交 / 里程碑

| 场景 | 结果 | 证据 |
| --- | --- | --- |
| 部门日报（有数据） | 应报 1 人 / 10 人次、提交 3、迟报 3、覆盖率 30%、缺报 7；覆盖表与明细一致 | [1440](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-daily-data-1440.png)、[820](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-daily-data-820.png) |
| 部门日报（空区间） | 指标归零 + “所选区间没有日报” | [empty](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-daily-empty-1440.png) |
| 部门周报 | 仅非草稿、只读、逐行导出 + 查看；详情无确认/编辑/锁定 | [列表](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-weekly-current-1440.png)、[详情](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-weekly-detail-1440.png)、[820](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/dept-weekly-820-current.png) |
| 日报迟报/补交 | 列表“迟报 + 补交”徽标；详情“已提交 · 迟报”与补交提示条、周报回链 | [list](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/daily-list-late-1440.png)、[detail](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/daily-detail-makeup-1440.png) |
| 里程碑信心 | 点检后列表显示“信心高”；抽屉对未点检里程碑显示计划“信心 低” | [1440](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/milestone-confidence-1440.png)、[820](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/milestone-confidence-820.png)、[drawer](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/milestone-drawer-low-1440.png) |

### 5.4 三态与断点

| 页面 | 加载 | 空 | 错 |
| --- | --- | --- | --- |
| 周报列表 | [loading](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-loading-1440.png) | [empty（筛选无结果）](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-empty-1440.png) | [error](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-error-1440.png) |
| 周报详情 | [loading](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-detail-loading-1440.png) | [404](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-detail-404-1440.png) | [error](computer:///workspace/pms-25mpraj5/docs/p3-uiux-shots/weekly-detail-error-1440.png) |

- 820 实测 `scrollWidth = clientWidth`：周报列表 820、详情 2346 高、部门日报 1474 高、部门周报 963 高，均无横向滚动。
- 风格审计：P3 三个页面 + 改动 diff **0 处新增 hex/rgb**；`src/` **0 处 `window.confirm`**；Badge 单行 ≤3；筛选 Select 统一 34px（与日报/Issue 页一致）；Button 复用 31/38；Modal / ConfirmDialog / Tabs / Pager 全部复用既有组件。

## 六、环境与限制

- 评审用本地数据仅写入 `data/pms.db`：3 份迟报/补交日报、3 个里程碑、周报 v1–v4 与确认/异议记录；`data/p3-flags.json` 在评审后已恢复为双开并删除。未改源码。
- 未覆盖：双周周期 UI（现有 4 个项目均为 weekly，`YYYY-Bww` 与双周锚点未做页面实测）、项目动态中的周报事件、工作台四象限（P4）。建议 P3 复验时补一个 `reportCycle=biweekly` 项目，确认周期文案/筛选/生成弹窗一致。
- 复验建议顺序：I1（开关组合）→ I2（1024/820 操作列）→ I3（文案）→ I4（指标汇总），其余次要项可随修复批次处理。
