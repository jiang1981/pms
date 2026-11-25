# 概览三卡风格统一到「关注事项」收口计划

## Context

任务要求把概览的「项目 Issue」「最近点检」「项目文档」三张卡统一到「关注事项」卡的容器、头部、行节奏与 footer 规格，并与已提交的空态改造（b1d610a）一起收口。

工作区 `src/pages/project-detail.css` 已有未提交的半成品改动，经复核存在 5 个问题，需要在本计划中修正后再验证、提交：

1. 统一块选择器未限定在概览网格内，`project-doc-row` 同时被「项目文档」页签（ProjectDetail.tsx:1860）复用，会被一并加上 `min-height:88px`，造成页签列表行高被意外放大。
2. `recent-checkin-row` 在文件后段仍有两处页面级规则（约 2304、2394 行，`padding: 26px` / `min-height:68px; padding:14px 22px`），同权重且更靠后，直接覆盖统一块，最近点检卡实际没有统一。
3. 760 / 1080 / 560 三处媒体查询仍用 `padding: 12px 16px` / `20px` 重置 `recent-checkin-row`，窄屏会再次破坏统一节奏。
4. `.project-docs-panel { margin-bottom: 0 }` 是无效改动：`.overview-resources > section { margin-bottom: 0 }` 已覆盖，回退以减少无关 diff。
5. `.priority-tag / .issue-type-tag { height:18px }` 是全页作用域，会连带缩小任务分解页签等处的徽标；应只作用于概览网格。

基准（1280 实测，关注事项卡）：卡片 radius 16、padding 0；header 121.9（kicker y=34、title y=62/17px/650、sub y=88.9/10px）；行高 88.1、行内边距 11/9、radius 8、gap 9；列表 padding 6/15/15；footer 42.3（无链接）/52（有链接）、分割线内缩 22。三卡 header/footer 已与基准一致，差异集中在行盒、列表内边距与字号层级。

结论：「上位机版本」同属概览独立卡（overview-resources 网格），一并对齐；「当前任务」内嵌在状态卡中、与卡片同用一条底边，不属于同一族，保留 79px 行高，不参与本次统一。

## 改动文件

仅 `src/pages/project-detail.css`。

### 1. 回退无效改动
`project-docs-panel` 的 `margin-bottom` 恢复为 `16px`（概览网格内已有 `margin-bottom:0` 覆盖）。

### 2. 重写统一块（约 1581–1617 行）

```css
/* 概览网格内的五张列表卡统一到「关注事项」：列表内边距、行盒规格、字号层级与徽标高度。
   行高统一 88px（关注事项内容自然高度 88.1），行内字段结构保持各卡自身业务差异 */
.project-detail-page .project-overview-grid .risk-list,
.project-detail-page .project-overview-grid .proj-issue-list,
.project-detail-page .project-overview-grid .project-doc-list,
.project-detail-page .project-overview-grid .recent-checkin-list,
.project-detail-page .project-overview-grid .project-release-list {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 6px 15px 15px;
}

.project-detail-page .project-overview-grid .risk-row,
.project-detail-page .project-overview-grid .proj-issue-row,
.project-detail-page .project-overview-grid .project-doc-row,
.project-detail-page .project-overview-grid .recent-checkin-row,
.project-detail-page .project-overview-grid .project-release-row {
  min-height: 88px;
  gap: 9px;
  padding: 11px 9px;
  border: 1px solid transparent;
  border-radius: 8px;
}

/* 关注事项行右侧为绝对定位箭头预留「9 内缩 + 22」 */
.project-detail-page .project-overview-grid .risk-row {
  padding-right: calc(var(--list-row-inset) + 22px);
}

.project-detail-page .project-overview-grid .proj-issue-row,
.project-detail-page .project-overview-grid .project-doc-row,
.project-detail-page .project-overview-grid .recent-checkin-row,
.project-detail-page .project-overview-grid .project-release-row {
  align-items: center;
}

/* 徽标高度与关注事项原因标签一致（20 → 18），仅概览网格生效，不动色板与文案 */
.project-detail-page .project-overview-grid .priority-tag,
.project-detail-page .project-overview-grid .issue-type-tag {
  height: 18px;
}
```

说明：3 类选择器权重高于后段 2 类的 `.project-detail-page .recent-checkin-row` 与媒体查询重置，保证统一规格在五档都生效；同时不进入「项目文档」页签。

### 3. 清理被覆盖的重复规则
- 删除 `.project-detail-page .recent-checkin-row { padding-right:26px; padding-left:26px }`（约 2304）。
- 删除 `.project-detail-page .recent-checkin-row { min-height:68px; padding:14px 22px }`（约 2394）。
- 三处媒体查询中的 `recent-checkin-row { padding: 12px 16px }` / `padding-right/left: 20px`：仅删除这些 padding 声明，保留同块内 `progress/avatar` 的隐藏逻辑。

### 4. 刻意保留差异（不动）
- 关注事项行：绝对定位箭头 + 左强调条 hover；其它卡无箭头。
- 最近点检行：只读展示，无 hover、无箭头、无登记语义。
- Issue 行仍保留严重度徽标、类型徽标、责任人/状态、日期字段；文档行保留类型图标、文件信息、打开/删除按钮；点检行保留头像、进度列。
- 头部与 footer 已一致，不改；0 条时 footer 不渲染。

## 验证

1. `npm run build`（tsc + vite）通过。
2. 用 `%TEMP%\pms-visual\card-spec.mjs after 67 陈晨`、`after 4 罗川` 复测：五张卡的列表 padding、行 min-height 88 / padding 11/9 / radius 8、标题 11.5 / 正文 10 / 辅助 9.5、徽标 18、header（kicker y=34 / title y=62 / sub y=88.9）与 footer 高 42.3/52 不变。
3. 核对「项目文档」页签行未被 88px 规则污染（仍为 9px 内边距、内容高度）。
4. 五档 1280/1024/760/480/390：三卡卡高改前/改后数值、`scrollWidth <= clientWidth` 无溢出、截图各一张（存入 `docs/ui-audit/card-style/`）。
5. 单独提交（空态已在 b1d610a 提交，本提交只含卡片规格统一），记录 commit hash，并按任务要求上报基准清单、不一致项与统一结果、保留差异、卡高与规格对照表、五档截图与 hash。
