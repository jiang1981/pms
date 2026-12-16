# PMS P2 终验 UI/UX 复评

> 评审对象：`current-changes-p2-final.patch`（基线 `73ff1a6`，92 文件，SHA-256 `b2ac71d5…1bc540`）
> 范围：只复验上轮 **1 个阻塞 + 11 项重要**，并检查新回归。
> 方式：**只读走查，未改任何源码**。截图见 `uiux-p2-shots-final/`（相对本文件）。
> 日期：2026-12-16；视口 1440×900、820×900。

## 0. 结论

**需修复。**

上轮阻塞 **已关闭**：`.drawer-*` 已进入全局 CSS，`/board` 冷加载（不经过项目详情）时下钻抽屉贴右、有遮罩、Esc/焦点陷阱正常，820 为底部面板（证据见 §2）。

11 项重要中 **7 项通过、2 项未通过、2 项部分通过**。卡住交付的是 **批量验收确认的新回归**：勾选 2 条后确认弹窗可以打开，但点「通过 2 项」后弹窗不关闭、不发请求、列表不变——`ConfirmDialog` 的 `onConfirm` 重新调回 `decideAcceptances`，后者在 `ids.length>1` 时又打开一次确认，形成自循环。单条「通过」正常，批量 >1 完全不可用。

另一项未通过：里程碑点检保存后详情「信心」仍旧值（服务端未持久化 `confidence`）。两项部分通过：项目详情 X 已拦截脏态，**看板抽屉 X 仍直接关闭**；「补交上一期」入口可以显示，但保存 409。

---

## 1. 环境与验证口径

| 项 | 值 |
| --- | --- |
| 仓库 / 分支 | `/workspace/pms-25mpraj5`，`p2-final`（`73ff1a6` + p2-final） |
| 补丁 | `git apply --check` / `git apply` 通过；`git status -uall` 92 个变更 |
| 构建 / 运行 | `npm install`、`npm run build` 通过；`npm start`，`http://127.0.0.1:3001` |
| 账号 | `admin`（林一，dataScope=all）、`shaoning`（邵宁，综合管理室负责人） |
| 关键验证 | 冷加载 `/board`；直接读取 CSS 规则；确认弹窗网络请求计数；DB checkpoint 与 API confidence 对照 |
| 测试数据 | 3 个派生里程碑、2 次里程碑点检、多轮验收（通过/退回）、1 条任务更新事件、1 条上期周状态（直接入库用于展示） |

---

## 2. 上轮阻塞：已关闭

### B1 `/board` 冷加载抽屉样式缺失 → 已修复

**验证**：新开浏览器上下文，直接 `goto('/board')`，**不经过任何项目详情页**。

- 含 `drawer-overlay` 规则的样式表数量 = **1**（`dist/assets/index-*.css`，不再是 `TraceLinksPanel-*.css`）。
- 打开下钻后：`.drawer-overlay` `position: fixed`、`z-index: 70`；面板 560×900、`top: 0`、贴右。
- Esc 关闭、Tab 焦点不出抽屉、焦点进入关闭按钮，均正常。
- 820×900：面板 771×828、`top: 72`，顶栏不被覆盖。
- 代码：`.drawer-*` 已在 [base.css#L1658](file:///workspace/pms-25mpraj5/src/styles/base.css#L1658)；构建产物只在入口 CSS 出现，不再依赖懒加载 chunk。

![冷加载 /board 下钻](uiux-p2-shots-final/board-drawer-1440.png)
![820 底部面板](uiux-p2-shots-final/board-drawer-820.png)

**结论：关闭。**

---

## 3. 未通过 / 部分通过项

### B2（本轮新回归，阻塞）批量通过确认弹窗自循环，>1 条永远无法提交

**位置**：[ProjectDetail.tsx#L1346-L1361](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L1346-L1361)、[#L5253-L5263](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L5253-L5263)。

```ts
if (result === 'approved' && ids.length > 1) {
  setConfirmDialog({
    title: `通过 ${ids.length} 项验收？`,
    onConfirm: () => decideAcceptances(ids, result, reason)   // ← 又走回本分支
  });
  return;
}
```

`ConfirmDialog` 的确认回调调用 `decideAcceptances(ids, 'approved')`，`ids.length>1` 又进入同一个确认分支，于是弹窗关闭后立即重开。

**实测**：勾选 2 条 → 「批量通过 2」→ 弹窗「通过 2 项验收？」→ 点「通过 2 项」：

- `[role=dialog]` 仍为 1，弹窗不关闭；
- 无 `POST /api/acceptances/:id/decision` 请求；
- 列表仍「待验收 2」，选中仍为 2；
- 单条行内「通过」返回 200 并立即更新，证明不是接口问题。

**影响**：验收页最核心的批量入口（≥2 条）完全不可用；用户会反复点击确认，无法完成批量验收。

**改法**：把「弹确认」和「执行」拆开，例如 `decideAcceptances(ids, result, reason, { confirmed: true })`，确认回调调用 `confirmed: true` 的路径；或在 `ConfirmDialog` 里直接调用一个不经过确认分支的 `runDecideAcceptances`。

![确认后弹窗仍停留](uiux-p2-shots-final/pd-delivery-after-approve-1440.png)
![确认弹窗本身正确](uiux-p2-shots-final/pd-delivery-batch-confirm-1440.png)

---

### I2 里程碑点检保存成功，但「信心」不更新（服务端未持久化）

**位置**：[milestone-service.js#L575-L583](file:///workspace/pms-25mpraj5/server/milestone-service.js#L575-L583)、[ProjectDetail.tsx#L1431-L1443](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L1431-L1443)。

前端已按说明在保存后重新拉取里程碑并 `setMilestoneDrawer(refreshed)`；但服务端只在 `achieved / missed` 时更新 `projectMilestones`，`at_risk + confidence=low` 只写 `milestoneCheckpoints`，不写里程碑的 `confidence`。

**实测**（里程碑「数据底座与标签体系」，当日无历史点检）：

- 选择「有风险 / 信心 低」保存 → toast「点检已记录」；
- 点检历史立即出现 `2026-12-16 有风险 · 林一`；
- 上方详情仍是「信心 中」；刷新抽屉/重新打开仍为「中」；
- `GET /api/projects/3/milestones` 返回该里程碑 `confidence: "medium"`；DB checkpoint 为 `confidence: "low"`。

**影响**：点检结论与详情自相矛盾；用户会认为点检没保存，或在同日重复提交（第二次会报「今天已经点检过该里程碑」）。

**改法**：`addMilestoneCheckpoint` 对非 achieved/missed 也更新 `projectMilestones.confidence = ?`（以及需要时的 `lastCheckpoint` 摘要）；前端刷新逻辑可保留。

![保存成功、历史已出现、详情仍信心中](uiux-p2-shots-final/pd-milestone-saved-clean-1440.png)

---

### I3「补交上一期」入口可显示，但提交 409

**位置**：[ProjectDetail.tsx#L3020-L3037](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L3020-L3037)、[status-updates.js#L155](file:///workspace/pms-25mpraj5/server/status-updates.js#L155)。

当前周期没有周状态、但存在上一期时，卡片正确显示「补交上一期 2026-12-07：…」。点击后弹窗带入上一期摘要；点「保存周状态」→ 409「只能更新当前或待补交周期的项目周状态」，弹窗不关闭。

**根因**：周三的 `statusUpdate.options` 只有当前期（12-14~12-20），而按钮无条件把 `periodStart` 设为上一期；服务端只接受 current / 待补交周期。

**影响**：入口存在但不可提交；用户无法判断“补交”到底是不是可用，也看不到当前保存的是哪个周期（弹窗无周期字段）。

**改法**：只在 `options` 包含上一期时显示「补交上一期」；或允许上一期在宽限期内补交；弹窗增加只读周期显示。

![上一期展示](uiux-p2-shots-final/pd-weekly-prev-1440.png)
![补交保存 409](uiux-p2-shots-final/pd-weekly-prev-save-1440.png)

---

### I4（部分通过）看板抽屉 X 仍绕过脏态确认

**位置**：[Board.tsx#L235-L236](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L235-L236)。

`Drawer` 的 Esc / 遮罩已统一走 `onBeforeClose`；项目详情的任务、里程碑 X 已改为 `requestClose*`。但看板抽屉右上角仍是：

```tsx
<button className="icon-button" onClick={onClose} aria-label="关闭">
```

**实测**：临时把锚点改为已开始周期，在点检表单填写内容后点 X：抽屉立即关闭，`[role=dialog]` 为 0，页面没有「放弃未提交的改动？」。

**改法**：给 `Drawer` 增加统一 `closeButton` / `onRequestClose`，所有 X 与底部关闭都走同一个 `requestClose`。

![项目详情 X 已能拦截](uiux-p2-shots-final/pd-milestone-dirty-x-1440.png)

---

## 4. 复验结果（含未通过项）

下表第 1 行为上轮阻塞，第 2–12 行为 11 项重要。

| # | 项目 | 结果 | 证据 / 说明 |
| --- | --- | --- | --- |
| 1 | `/board` 冷加载下钻 | **通过** | 直接 `goto /board`，样式表规则 1 份、`fixed`、右侧 560、`z 70`；820 底部面板；Esc/焦点陷阱正常 |
| 2 | 点检「尚未开始」与锚点配置 | **通过（带运维前提）** | 默认锚点 `2027-01-04`，页头「双周点检将于 2027-01-04 开始」，抽屉「本周期尚未点检」且不渲染表单；带快照版本的 POST 返回 **409 `CHECKIN_NOT_STARTED`**；`appConfig` 有 anchor/cycle/grace/remind 四键。当前日期早于锚点，所以仍无“当前周期”，需运维改锚点后才能点检 |
| 3 | 退回验收不可点通过 | **通过** | 退回行只显示「退回待改 / 退回原因」，无「通过 / 退回」按钮；可勾选框只属于 pending |
| 4 | 批量验收确认 | **未通过（阻塞）** | 见 B2 |
| 5 | 动态事件补齐 | **通过** | 事件流出现 `task.updated`、`acceptance.applied/approved/returned`、`issue.created/closed`、`milestone.*`；API 28 条/38 条随视图变化；任务筛选可见 1 条新更新事件 |
| 6 | 里程碑保存刷新 | **未通过** | 见 I2 |
| 7 | X / 关闭脏态 | **部分通过** | 项目详情任务/里程碑 X 已弹确认；看板抽屉 X 仍直关（I4） |
| 8 | 卡片宽度 | **通过** | 项目列表看板泳道 290 / 卡片 272；部门看板泳道 288 / 卡片 270；1440 无横向页面滚动 |
| 9 | 空态文案 | **通过** | `?status=aborted` 显示「没有符合条件的项目」+「清空筛选」，点击清空恢复卡片；不再误报「本部门还没有项目」 |
| 10 | 字号收敛 | **通过** | 渲染 DOM 审计：`/board` 仅 11/11.5/12/13/16/22/36；详情四页签无 14/15/24；看板抽屉无 10；任务/里程碑抽屉无越界。仅存量 104px 水印与 hero 34px 保留 |
| 11 | 周状态上一期 | **部分通过** | 卡片展示上期摘要、入口、预填均正确；提交 409（I3） |
| 12 | 页签语义 | **通过** | 概览/任务/交付/动态切换后，激活 tab 的 `aria-controls` 均能找到目标，`[role=tabpanel]` 为 1，`aria-labelledby` 指回 tab；旧深链仍全部重定向 |

补充证据：

![未开始周期：不渲染点检表单](uiux-p2-shots-final/board-checkin-notstarted-1440.png)
![已开始周期（临时改锚点）：表单与中文风险预填](uiux-p2-shots-final/board-checkin-1440.png)
![退回项只剩「退回待改」](uiux-p2-shots-final/pd-delivery-returned-1440.png)
![里程碑 820 内联标签](uiux-p2-shots-final/pd-milestone-820.png)
![820 概览 1989 高](uiux-p2-shots-final/pd-overview-820.png)
![看板空态](uiux-p2-shots-final/board-filtered-empty-1440.png)
![看板冷加载与卡片宽度](uiux-p2-shots-final/board-cold-1440.png)
![项目列表看板 272px 卡片](uiux-p2-shots-final/projects-listboard-1440.png)
![动态事件流](uiux-p2-shots-final/pd-activity-1440.png)
![任务事件筛选](uiux-p2-shots-final/pd-activity-task-1440.png)
![日报视图仍正常](uiux-p2-shots-final/pd-activity-daily-1440.png)

---

## 5. 其他观察（次要，不改变结论）

| # | 位置 | 观察 | 建议 |
| --- | --- | --- | --- |
| M1 | 概览 820 | 加入上一期周状态与 5 条动态后总高 **1989**，距 2000 只剩 11px；再多一条事件或待办即超 | 820 下最近动态限 3 条或默认折叠 |
| M2 | 看板抽屉「问题构成」 | 仍是 6 枚 Badge + `open/in_progress/resolved/closed/p0p1/overdue` 英文键名 | 收 `+N` 并中文化（上轮 I12 未覆盖项） |
| M3 | 动态日报视图 | 切到日报视图后仍显示「项目动态 38 条」与事件类型 chips；计数与筛选语义属于事件流 | 日报视图隐藏类型 chips，标题改「日报 N 条」 |
| M4 | 看板筛选条 | 「负责人」是无标签 110px input，搜索在第二行右对齐，留大片空白；时间窗已补齐 | 统一 `FilterBar` + SearchChips |
| M5 | 周状态弹窗 | 没有周期字段；补交时用户不知道保存的是哪一期 | 增加只读周期行 |
| M6 | 点检锚点 | appConfig 四个键已入库，但系统设置页没有入口，只能运维改库 | P2.5 或运维文档补入口 |
| M7 | 项目列表看板 | 5 个状态泳道固定 288px，1440 下需横向滚动才能看到最后两列 | 空泳道收窄或加“横向滚动”提示 |
| M8 | 里程碑脏态文案 | X 确认框写「行内改动需要写入当日项目日报后才会生效」，与里程碑点检语境不符 | 按抽屉类型生成文案 |

---

## 6. 新回归检查

- **新增阻塞**：批量通过确认自循环（B2）。
- **新功能未闭环**：「补交上一期」展示有了，提交仍被窗口规则拒绝（I3）。
- **声称修复但实际未生效**：里程碑保存后刷新——前端刷新了，服务端 `confidence` 没写（I2）。
- **旧问题残留**：看板抽屉 X 仍绕过脏态（I4）；问题构成 6 Badge / 英文枚举；日报视图事件计数。
- **无构建/运行回归**：`npm run build` 通过；四页签、旧深链、交付收件箱、日报视图、里程碑 820 内联标签均未回退；1440/820 无页面级横向滚动；控制台无 pageerror。

---

## 7. 优先修复（按顺序）

1. **批量确认自循环**：拆分 confirm 与执行，验收「勾 2 条 → 确认 → 200 ×2 → 弹窗关闭 → 列表刷新」。
2. **里程碑 confidence 持久化**：`at_risk/on_track` 也写 `projectMilestones.confidence`。
3. **补交上一期**：只在可补交窗口显示并允许保存，或明确禁用 + 原因；弹窗显示周期。
4. **看板抽屉 X**：统一走 `requestClose`，与 Esc/遮罩一致。
5. **820 概览余量**：1989 已贴线，压缩最近动态/待办条数。

## 8. 复评清单

- [ ] 勾选 ≥2 条验收 → 确认 → 网络 2 个 200，弹窗关闭，待验收数量下降。
- [ ] 里程碑选「有风险 / 信心 低」保存 → 抽屉与重新打开均为「信心 低」。
- [ ] 周三点击「补交上一期」→ 要么可提交并落到 12-07 期，要么按钮不出现/disabled。
- [ ] 看板点检表单输入后点 X → 出现脏态确认。
- [ ] 820 概览在新增 1 条动态/待办后仍 ≤2000。
- [ ] 批量退回仍只作用于 pending，退回项无「通过」。
- [ ] 动态任务筛选在本周有任务更新时能看到事件。

---

## 9. 测试数据说明

- 验收：多次申请/通过/退回，当前收件箱含 pending 与 returned 两类，用于验证按钮与批量过滤；因批量确认死循环，最新一批 pending 仍保留。
- 里程碑：派生 3 个；里程碑 1 与 2 各有 1 次当日点检，用于对照 `confidence` 持久化。
- 周状态：直接向 `projectStatusUpdates` 插入 1 条 2026-12-07~12-13 的上一期记录，用于验证「补交上一期」展示与提交。
- 点检：为验证「可点检」表单，临时把 `managementCheckinAnchorDate` 设为 `2026-12-07`，截图后已恢复 `"2027-01-04"`。
- 任务：对任务 11 做 1 次 `remainingHours` 更新，产生 `task.updated` 事件。
- 截图：`uiux-p2-shots-final/`（21 张，1440 / 820 实拍）。

---

## 10. 结论

**需修复。**

上轮阻塞已关闭，11 项重要中 7 项通过、2 项未通过、2 项部分通过。批量验收确认是新引入的阻塞级回归；里程碑信心、补交上一期、看板 X 脏态仍需修复。修完 §7 的 1–4 后按 §8 窄口径复评，即可给出「P2 可交付」。
