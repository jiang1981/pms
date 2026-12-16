# PMS P2b + P2c 前端与交互评审（v9 全量补丁）

> 评审对象：`current-changes-v9-full.patch`（基线 `73ff1a6`，累积 73 文件 / 26,367 insertions）
> 说明文件：`changes-v9.md`；契约：`pms-p2-contract.md`、`department-board.md`、`traceability.md`；规范：`frontend-style-guide.md`；上轮：`uiux-p1-review.md`、`uiux-p1-review-round2.md`
> 评审方式：只读走查，**未修改任何源码**。截图见 `uiux-p2-shots/`（相对本文件）。

## 0. 结论

**需修复。**

4 项阻塞、14 项重要。P2c 的主体功能（看板聚合、下钻、双周点检、三视图、周状态）跑得通，但存在三类硬伤：

1. **三个抽屉（看板下钻 / 任务 / 里程碑）的定位与无障碍全部失效**——页面滚动后抽屉整体上移、关闭按钮出屏；820 下被顶栏压住；无 Esc、无焦点陷阱。这是新代码自己手写 `fixed` 覆盖层导致的，不是存量问题（全站既有 `Modal` 用 Radix Dialog，不受影响）。
2. **双周点检的数据正确性**：健康原因数组被 `join` 成 `[object Object]` 并写进不可篡改的快照；点检周期落在**未来**（锚点 2027-01-04），看板把未来周期当"本周期"，且允许向未来周期写入；提交成功后卡片与指标不刷新。
3. **看板与既有页面不像同一套产品**：没有 `PageHeader`（标题 20px vs 列表页 36px）、卡片与泳道与「项目列表」看板是两套实现、同一页指标卡有的随筛选变有的不变、页脚出现 `NaN年NaN月NaN日`。

---

## 1. 环境与范围

| 项 | 值 |
| --- | --- |
| 仓库 | `/workspace/pms-25mpraj5`（分支 `p2-uiux-review`，基线 `73ff1a6` + v9-full） |
| 补丁应用 | `git apply --check` 通过；`git apply` 通过；`git status` 71 个变更 |
| 构建 | `npm install` + `npm run build` 通过（6.76s；`ProjectDetail` 751.91 kB，既有 chunk 警告） |
| 运行 | `npm start`，`http://127.0.0.1:3001` |
| 账号 | `admin`（林一，dataScope=all）、`shaoning`（邵宁，团队管理，综合管理室负责人）、`luochuan`（罗川，工控软件室负责人）、`chenchen`（陈晨，开发，dataScope=project） |
| 视口 | 1440×900、820×900；Chrome `/opt/google/chrome/chrome`，Playwright 截图 |
| 参照数据 | 种子 4 个项目 / 2 个部门；评审中按需生成 3 个派生里程碑、1 次里程碑点检、2 次部门点检、1 条周状态（见 §7） |

---

## 2. 阻塞问题（必须修）

### B1 三个抽屉定位与层级失效：滚动后整块上移；820 被顶栏压住；无 Esc / 焦点陷阱

**位置**：[Board.tsx#L242-L244](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L242-L244)（看板下钻）、[ProjectDetail.tsx#L4295](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4295)（任务抽屉）、[ProjectDetail.tsx#L4385](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4385)（里程碑抽屉）。

**问题**：三处都是手写 `fixed inset-0 z-40` 覆盖层，且直接渲染在页面树里：

- 项目详情页根节点 `.page` 带 `animation: page-in .38s ease both`（[base.css#L190-L194](file:///workspace/pms-25mpraj5/src/styles/base.css#L190-L194)），动画结束后 `transform: translateY(0)` 仍生效，使 `.page` 成为 `position: fixed` 的包含块。页面滚动 `scrollY=400` 时，任务抽屉 `y=-362`、里程碑抽屉 `y=-311`（1440 与 820 均复现）。
- ≤901px 时布局切换到移动端：顶栏 `sticky z-50`（[Layout.tsx#L794](file:///workspace/pms-25mpraj5/src/components/Layout.tsx#L794)）压在抽屉 `z-40` 之上，看板抽屉顶部 63px 被盖住，`PROJECT SNAPSHOT` + 项目名 + 关闭按钮全部不可见。
- 三个抽屉都没有 Esc 关闭（实测按键后仍为 1 个 dialog）、没有把焦点移入、没有焦点陷阱（Tab 会跑到遮罩后的项目卡、`导出点检` 等），看板抽屉还没有 `aria-modal`；点检表单/里程碑抽屉输入到一半点遮罩即丢。

**影响**：用户在项目页往下滚一点再点任务/里程碑，抽屉标题与关闭按钮直接出屏，只能点左侧遮罩关闭；820 下看板抽屉只能盲点遮罩。属于流程中断级问题。

**改法**：统一改为 Radix `Dialog`（`Modal` 的底层，自动 portal 到 body、Esc、焦点陷阱、`aria-modal`），抽屉形态用 `DialogContent` + `slide-in` 变体；z-index 提到 60 以上（高于顶栏 50）；补 body 滚动锁；三处共用同一 `Drawer` 组件，宽度按规范 480/560 二选一。

**证据**：
![滚动后任务抽屉整体上移](uiux-p2-shots/task-drawer-scrolled-1440.png)
![820 看板抽屉标题与关闭被顶栏覆盖](uiux-p2-shots/board-drawer-820.png)

---

### B2 点检「风险」预填 `[object Object]`，并被提交固化为不可篡改快照

**位置**：[Board.tsx#L164-L169](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L164-L169)。

```ts
risks: (drill.health.reasons || []).slice(0, 3).join('；')
```

`health.reasons` 是对象数组（`{ code, label, count, message, href }`），`join` 得到 `[object Object]`。

**影响**：表单默认带出乱码；不删就提交，`risks` 原样入库。实测已产生 2 条 revision，抽屉「最近点检」永久显示「风险：[object Object]」（点检不可改不可删，只能追加 revision，等于把乱码固化进历史）。这是用户可见的数据污染，且发生在"服务端生成快照、客户端只传叙事"的字段上。

**改法**：`map((r) => r.message || r.label).join('；')`；同时给 `reasons` 定义类型，避免再被当字符串。已污染数据建议提供一次管理端作废/追加修正。

**证据**：
![点检表单风险预填 object Object](uiux-p2-shots/board-drawer-shaoning-deptmanager.png)
![点检历史与表单中的乱码](uiux-p2-shots/checkin-history-1440.png)

---

### B3 点检周期落在未来：看板把"未来双周"当本周期，且允许写入

**位置**：[management-checkin-service.js#L77-L84](file:///workspace/pms-25mpraj5/server/management-checkin-service.js#L77-L84)（`index = Math.max(0, floor(offset / cycleDays))`）+ 看板页头 [Board.tsx#L454](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L454)。

系统日期 2026-12-16，锚点 `managementCheckinAnchorDate = 2027-01-04`，`today < anchor` 时 `index` 被夹到 0，于是「本周期」= 2027-01-04 ~ 2027-01-17，`checkinDue = 2027-01-20`，`active = false`。

**影响**：
- 看板页头显示「双周点检截至 2027-01-20」、所有项目「待点检」、覆盖率 0%——对当下（12 月）没有任何管理含义；
- `capabilities.recordCheckin` 只看项目状态，不看 `period.active`，部门负责人可以给**尚未开始**的周期写点检（本次评审即写入 2027-01-04 期两条 revision），未来周期的历史被污染；
- 契约 §4.1 的 `due / overdue / not_required` 语义在这段时间内全部失真。

**改法**：周期计算在 `today < anchor` 时回退到"最近一个已开始的周期"（`index = floor(offset/cycleDays)` 允许负值，或用过去锚点）；未开始周期在看板显示「下期 01-04 开始」并禁用「记录点检」；接口侧同样拒绝 `period.active === false` 的写入（服务端为准）。

**证据**：
![页头与本周期为 2027-01-04~01-17](uiux-p2-shots/board-1440.png)

---

### B4 提交点检后卡片与指标不刷新（契约要求"即时变 done"）

**位置**：[Board.tsx#L170-L187](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L170-L187)（`onDone` 只 `drill.reload(); onClose()`）、[Board.tsx#L351](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L351)。

**影响**：提交成功、toast 提示「点检已记录，快照已留痕」，但泳道卡片仍是「待点检」、指标卡「点检覆盖率 0% 0/1」不变，必须手动点「刷新」。用户会以为没写成功而重复提交（本次评审就产生了 revision 2）。契约 §4.2 第 4 条明确要求「提交后卡片即时变 done」。

**改法**：`CheckinForm` 成功后调用 `board.reload()`（并可保留抽屉打开以展示最新 revision）；`expectedVersion` 变化后同步刷新。

**证据**：
![提交后仍显示待点检、覆盖率 0%](uiux-p2-shots/board-after-checkin-1440.png)

---

## 3. 重要问题（影响可用性与一致性，P2d 前应处理）

### I1 部门看板没有页面头模板：标题 20px vs 全站 36px

**位置**：[Board.tsx#L450-L468](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L450-L468)。未使用 `PageHeader`，根节点用未定义的 `.page-shell`（样式表中不存在），H1 为 `text-[20px] font-[680]`，无 eyebrow，右上按钮 `btn btn-secondary h-8`（32px）。

实测：`/projects` 的 H1 = **36px**、`.page-header`、eyebrow「交付中心」；`/board` 的 H1 = **20px**、无 `.page-header`。规范 §3 页面模板、§1.2 页面标题 `clamp(27px,2.7vw,36px)` 都不满足。

**改法**：改用 `PageHeader`（eyebrow 如「交付中心 · 部门视角」、title「部门看板」、description 放范围与周期），按钮换 `Button`（38/31 档），根节点 `.page`。

**证据**：
![看板页头 20px](uiux-p2-shots/board-1440.png)
![项目列表页头 36px + eyebrow](uiux-p2-shots/projects-board-1440.png)

### I2 看板卡片/泳道与「项目列表 · 看板」是两套设计，未共用组件

契约 §0 / §3.2 要求「与项目列表的看板视图共用卡片组件」。实际：

| 项 | 项目列表 · 看板 | 部门看板 |
| --- | --- | --- |
| 泳道容器 | `panel`（圆角 16、白底、空态「暂无项目」） | 灰底 `surface-muted`、圆角 10、无空态 |
| 卡片宽度 | 固定 248 | `flex-1`，**单泳道时拉满 1202px** |
| 健康 | 「高风险」文字徽标 | 「46 · 风险」数值徽标 |
| 进度 | 右侧百分比 | 右侧「确认 65%」+ 顶部进度条 |
| 附加信息 | 起止日期、剩余天数、负责人头像 | 里程碑、点检、Issue、下一步 |

**影响**：同一批项目在两个相邻入口呈现两种卡片，用户无法建立"同一实体"的认知；单泳道时卡片被拉成通栏，信息间距过大（见 B4 截图）。

**改法**：抽 `ProjectCard`（列表看板/部门看板共用，部门看板按需追加 `extra` 行），泳道容器复用列表看板的 `panel`；泳道固定 `w-[248px]` + 横向滚动，或按 `minmax(280px,1fr)` 但限制最大宽度。

### I3 指标卡口径不一致：同一排有的随筛选变，有的不变

**位置**：[board-service.js#L365-L500](file:///workspace/pms-25mpraj5/server/board-service.js#L365-L500)。

- 不受筛选（用 `baseSummaries`）：`projects.total/planning/.../active`、`onTimeRate`、`checkins`、`statusUpdate`；
- 受筛选（用 `filtered`）：`risk`、`progress`、`milestones`、`issues`、`acceptance`、`tasks`。

实测 `?status=aborted`：`metrics.projects.total = 1`，而 `lanes = []`，页面显示「没有符合条件的项目」但「项目数 1」。契约 §2「所有计数在应用筛选后计算」未满足。

**改法**：明确口径并在页面标注——建议指标区固定为「部门全量」并在筛选时加一行「当前筛选：N 个项目」；或全部按筛选计算；二者择一，且 `lanes[].count` 合计必须等于 `metrics.projects.total`。

### I4 筛选器缺项且不符合 FilterBar 规范

**位置**：[Board.tsx#L476-L521](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L476-L521)。

- 缺 `负责人`、`时间窗（window）`、`排序（sort）` 三个契约 §3.1 参数（URL 支持，界面无入口）；`window` 服务端也仅回显、未参与计算。
- 筛选条是裸 `div`：圆角 9、`px-3 py-2`、select 高 30px；规范要求 `panel` 圆角 12 / `px13 py10`、紧凑 select 只允许 26 或 32。
- 没有 `SearchChips`、没有"清空筛选"、没有当前条件回显；搜索只能回车触发、无清除按钮。
- 「只看待点检」文案与参数 `mineCheckin` 语义（我需要点检的项目）可读但不完整。

**改法**：按规范改用统一 `FilterBar`（左 segmented 状态 + 右 SearchChips/Select），补齐负责人/时间窗/排序，selected 条件以可删除标签内嵌并带「清空」。

### I5 页脚「数据截至 NaN年NaN月NaN日」

**位置**：[Board.tsx#L547-L550](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L547-L550)。`metrics.freshness` 是 ISO 时间串（`2026-12-16T08:36:35.826Z`），`formatDate` 按 `YYYY-MM-DD` 解析 → `NaN`。

同一页项目详情「数据截至 12月16日」正常，两个页面直接对照即可看出问题。

**改法**：`formatDateTime`（或先 `slice(0,10)`），并与 CSV 首行的口径行保持一致。

**证据**：
![页脚 NaN](uiux-p2-shots/board-820.png)

### I6 三态与权限态：加载/错误裸放，403 给"重新加载"

**位置**：[Board.tsx#L523-L528](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L523-L528)。

- 加载/错误直接放在筛选条下方，不在内容面板内、没有页头上下文（规范 §4 要求"面板内 + 保留页头"）；
- 其他部门的 403 显示「数据加载失败 / 无权查看其他部门的项目 / 重新加载」——权限问题给重试按钮，点多少次都不会成功；
- `dataScope=project` 的开发账号访问 `/board` 时整页替换为 `EmptyState`，没有页头、没有返回路径（侧栏也不显示入口，只能靠浏览器后退）；
- 错误态下「导出 CSV」仍可点击，会导出一份空/错数据。

**改法**：403/404 用 `EmptyState`（ShieldOff + 说明 + 返回部门看板/项目列表动作），仅 5xx 用 `ErrorBlock` + 重试；三态放进内容面板；错误态禁用导出。

**证据**：
![403 部门](uiux-p2-shots/board-403-dept-1440.png)
![错误态](uiux-p2-shots/board-error-1440.png)
![筛选空态](uiux-p2-shots/board-filtered-empty-1440.png)

### I7 抽屉缺 Esc / 焦点管理 / aria-modal，脏态直接丢失

- 看板抽屉：无 `aria-modal`、Esc 无效、焦点留在卡片上，Tab 顺序跑到遮罩后的卡片与页脚链接（实测：`["审批中心…","官网品牌升级…","导出点检","导出指标","打开项目详情",…]`）。
- 任务/里程碑抽屉有 `aria-modal`，但同样无 Esc、无焦点移入；打开后 `document.activeElement` 仍是 `BODY`。
- 点检表单、周状态弹窗输入到一半按 Esc/点遮罩直接关闭，无二次确认（`Modal` 支持 `dismissible`，这里没用）。

**改法**：随 B1 一起改为统一 `Drawer`；脏态用现有 `useUnsavedGuard` 思路做遮罩/Esc 拦截（或至少 `confirm`）。

### I8 行内更新：「保存」不保存，值不带入日报

**位置**：[ProjectDetail.tsx#L1145-L1164](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L1145-L1164)（行内表单）、[ProjectDetail.tsx#L1267-L1278](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L1267-L1278)（`quickUpdateTask`）、[ProjectDetail.tsx#L4343-L4349](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L4343-L4349)（抽屉提示）。

- 行内「保存」实际是"丢弃输入 + 打开抽屉"，提示语却说"已带入任务抽屉"；
- 抽屉只把「剩余 3h」渲染成一句只读提示，没有输入框；点「写日报」打开的编辑器里该任务剩余工时为空（`当前 —`），需要重新输入；
- toast 还会盖住编辑器右下角的提交按钮（3.6s）。

**影响**：用户被迫两次录入，且第一次录入的 3h 丢失；"减少第二进度来源"的目标只做了一半。

**改法**：要么行内直接写入（P2c 有意不做），要么把 `remainingHours/blocked/blocker` 作为 `ReportEditorModal` 的 `presetItems` 注入并滚动定位到该任务；按钮文案改为「去日报更新」，避免"保存"歧义；toast 改到左上或在弹窗打开时跳过。

**证据**：
![行内更新面板](uiux-p2-shots/task-inline-edit-1440.png)
![日报编辑器未预填](uiux-p2-shots/report-modal-from-drawer-1440.png)

### I9 周状态卡忽略「上一期」，逾后期叙事不可见

**位置**：[ProjectDetail.tsx#L2794-L2810](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L2794-L2810)；服务端已在 `statusUpdate.latest` 返回上期内容（[status-updates.js#L43-L70](file:///workspace/pms-25mpraj5/server/status-updates.js#L43-L70)），前端只读 `latestState/latestSummary`。

实测：上周写过「主视图联调完成…」后（把记录周期改到 2026-12-07~12-13），本周卡片变成「本周待更新」+ 占位文案，上期内容完全消失，也没有"上期：…"的入口。`getStatusUpdates(scope=history)` 在 `api.ts` 里已实现但**全站无调用**。

**改法**：`latestState` 为空但 `latest` 存在时，卡片显示「上期（12-07~12-13）：…」灰字 + 「补交本周」；周状态弹窗选「补交上一周期」时用 `latest` 预填 summary；概览或动态页补一个「周状态历史」。

**证据**：
![本周待更新但上期内容不可见](uiux-p2-shots/weekly-card-stale-1440.png)
![双周期选择可用，默认补交](uiux-p2-shots/weekly-modal-two-periods-1440.png)

### I10 新增写动作在「项目历程」完全不可见

本次评审产生了 `milestone.created ×3`、`milestone.checkpoint ×1`、`management_checkin.created ×2`、`project.status_update ×1`（`activityEvents` 已入库），但 `/projects/3?tab=journey` 仍只有 2 条（任务结构变更、项目创建）。

**影响**：契约附录 B「动态页纳入里程碑、点检、周报事件」未落地；"可追溯链路"在详情页断掉，用户只能回看板抽屉看最近 3 条点检。

**改法**：历程投影补这四类事件（含操作人、项目、周期、结论），并让「最近点检」可点跳到历程对应条目。

### I11 导出「点检 / 指标」实际导出的是项目清单

**位置**：[Board.tsx#L431-L442](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L431-L442) 生成 `type=projects`，页脚 [Board.tsx#L578-L579](file:///workspace/pms-25mpraj5/src/pages/Board.tsx#L578-L579) 追加 `&type=checkins` / `&type=metrics`。

实际 href：

```
/api/board/departments/1/export?type=projects&...&type=checkins
/api/board/departments/1/export?type=projects&...&type=metrics
```

服务端 `String(query.type)` 得到 `"projects,checkins"` → 不在白名单 → 回落 `projects`。三个按钮产出同一份项目 CSV（已用 curl 验证，点检/指标导出正常）。另外导出未带 `mineCheckin`，与当前筛选口径不一致。

**改法**：`exportUrl` 改成 `exportUrlFor(type)`（用 `URLSearchParams.set`），页脚两个链接各自生成；补齐 `mineCheckin`。

### I12 字号/控件越出规范（新增代码集中出现）

diff 统计（相对 `73ff1a6`，仅新增行）：

| 文件 | 越界项 |
| --- | --- |
| `Board.tsx` | `text-[10.5px]` ×11、`text-[15px]` ×1、`h-8` ×4、`h-[30px]` ×1 |
| `ProjectDetail.tsx`（新增段落） | `text-[10.5px]` ×17、`text-[15px]` ×2 |

规范 §1.2「只允许上表档位，14/15 一律归并」「微排版 11px」；§2 Button 38/31/43、Select 39 或紧凑 26/32。看板指标数字 24px（规范指标数字 22px）。另外：看板抽屉「问题构成」一行 6 枚 Badge（规范 ≤3，超出收 `+N`）；任务三视图用手写 segmented（28 高、11.5px）承担"内容分区"，规范要求内容分区用 `page` tabs，且禁止手写 segmented。

**改法**：10.5→11、15→16（抽屉标题）或 13、24→22；按钮/选择器回到 31/38 与 32；Badge 收 `+N`；三视图改用 `Tabs` 的 `panel` 变体。

### I13 里程碑三处体验问题

1. **未验收仍可选「达成」**：0/2 验收时选「达成」提交 → 409，仅 toast「还有 2 个关联叶子任务未验收，不能标记达成」。规范要求"存在但不可操作 → disabled + title"。
2. **保存后抽屉头部不更新**：提交「有风险 / 信心 低」后，头部仍显示「未开始 / 信心 中」（`milestoneDrawer` 是打开时的快照）。
3. **820 列表丢表头**：`max-[901px]:hidden` 隐藏了表头，行内容变成无标签堆叠（`12月22日` 不知道是计划日期，`周扬` 不知道是负责人）。

**证据**：
![820 里程碑无表头](uiux-p2-shots/milestone-view-820.png)
![1440 里程碑列表](uiux-p2-shots/milestone-view-1440.png)

### I14 四页签未落地；EntityLink/TraceBreadcrumb 未上线（导航与既有链接一致）

- 详情仍是 **5 页签**（概览/任务/文档/历程/日报），契约 §0 要求的「四页签（概览/任务/交付/动态）」未随 P2b/P2c 上线（[ProjectDetail.tsx#L2717-L2728](file:///workspace/pms-25mpraj5/src/pages/ProjectDetail.tsx#L2717-L2728) 与基线一致）。
- 旧深链 `?tab=changes` → `journey` 正常；`?tab=documents/daily/tasks/overview` 均有效；`RequirementDetail` 跳 `?tab=journey`、`nextActions` 跳 `?tab=overview|tasks` 全部命中，**导航与既有链接本身一致**。
- `EntityLink` / `TraceBreadcrumb` 组件不存在；下钻抽屉「需求/版本/Issue」只有数量 Badge，不可点，契约 §3.3「链路：点击跳实体」未实现。

**影响**：若 P2d 验收按契约走，四页签与链路组件是前置；本期先以"链接不回归"通过。

---

## 4. 次要问题

| # | 位置 | 问题 | 改法 |
| --- | --- | --- | --- |
| M1 | Board 页头 / 页脚 | 周期用 `2027-01-04 ~ 2027-01-17`（ISO），点检截止用 `2027年1月20日`，同页两种日期格式 | 统一 `formatDate` + 区间组件 |
| M2 | Board 范围提示 | 无下级部门时仍写「本部门及下级（1 个部门）」 | 按 `departmentIds.length` 与父子关系生成文案 |
| M3 | 指标卡 | 全部不可点；契约 M1/M3/M5/M6/M7 要求可点下钻 | 卡片加 `<button>` + 目标筛选/清单 |
| M4 | 泳道 | 无独立分页，只有「还有更多，请收窄筛选」（`laneSize` 固定 20） | 泳道脚加「查看全部 N」或分页 |
| M5 | 点检表单 | 缺「备注」（API 有 `note`）；无「无变化」快捷；`note/actions/nextSteps` 三个 textarea 无字数提示 | 补备注、加"无变化一键提交"、加计数 |
| M6 | 下钻抽屉 | 缺「查看全部点检」动作；`api.getManagementCheckins` 全站未调用；最近点检只 3 条且无日期格式化 | 补动作 + 历史列表（可复用同一抽屉切换视图） |
| M7 | 看板卡片 | 「待点检 / 已点检 · 邵宁」缺日期与结论（契约示例为「12-14 顾行 · 正常」） | 补最近点检日期与结论文案 |
| M8 | 里程碑徽标 | 页面「7 天内 3」，契约看板 `dueSoon` 为 14 天；`nextAction` 写「12-30 前完成首次点检」而计划日期是 12-22 | 统一窗口口径；`nextAction` 文案不要带与计划冲突的日期 |
| M9 | 看板导出 | 错误态/无数据时仍可导出；CSV 首行「数据截至」是 ISO 串 | 禁用 + 格式化 |
| M10 | 空态 | "没有符合条件的项目"没有「清空筛选」按钮 | 给 action |
| M11 | 任务抽屉 | 「今日日报 · 本项目」实际是项目日报；加载只有 11px 文本无骨架 | 文案对齐；加 `LoadingBlock` |
| M12 | 里程碑空态 | 空态与页头各有一个「从一级任务生成」 | 只留一处 |
| M13 | 三视图 | `role="tablist"` 无方向键切换；切视图不重置滚动位置 | 用 `Tabs` 组件或补键盘行为 |
| M14 | 看板抽屉 | 问题构成用英文枚举键 `open / in_progress / resolved / closed / p0p1 / overdue` | 中文标签 + 顺序固定 |

---

## 5. 六项重点走查结果

### 5.1 部门看板（1440 / 820）

| 检查点 | 结果 |
| --- | --- |
| 指标卡 | 10 张（6+4）布局正常；1440 六列、820 三列/两列；数值 24px、标签 11px；但口径混用（I3）、不可点（M3）、页脚 NaN（I5） |
| 筛选 | 部门/含下级/状态/健康/分组/只看待点检/搜索可用；缺负责人、时间窗、排序（I4）；select 30px、容器非 panel |
| 泳道 | 1440 三泳道各 357px；单泳道会拉满 1202px（I2）；820 横向滚动、第三列被裁无滚动提示 |
| 空态/错态 | 两种空态文案区分正确（部门无项目 / 筛选无结果）；错误裸放 + 403 给重试（I6） |
| 导出 | 项目 CSV 正常（BOM + 口径行）；点检/指标按钮失效（I11） |
| includeSub | 勾选写入 URL 并触发重新请求；本环境无下级部门，数值不变（可接受）；范围提示文案 M2 |
| 单项目下钻 | 快照/问题构成/里程碑/最近点检/周状态/链路都在；点检表单 B2、B3、B4；抽屉 B1；Issue 英文键 M14 |

### 5.2 任务页三视图

- 列表 / 看板 / 里程碑切换正常，`?tab=tasks&view=board|milestone` 可刷新、可回退；看板列宽 248，820 横向滚动无提示。
- 行内更新：面板字段齐全，但「保存」= 打开抽屉（I8）。
- 任务抽屉：内嵌「今日日报 · 本项目」+ 写日报入口可用；`aria-modal` 有、Esc/焦点/滚动定位无（B1/I7）。
- 里程碑点检：结论/信心/说明/行动可用，历史可追溯；「达成」不可用无提示、头部不刷新（I13）。
- 820：列表正常（隐藏责任人与截止列），行内 3 个操作按钮仍全部外露。

![任务页列表视图 1440](uiux-p2-shots/tasks-list-1440.png)
![任务页看板视图 1440](uiux-p2-shots/tasks-看板-1440.png)

### 5.3 概览周状态卡与双周期

- 卡片 55px 单行，位于结论卡与决策摘要之间，层级可接受；「填写/更新周状态」按钮正确。
- 逾期：无本期记录且逾期时显示「本周未更新 · 已逾期」（danger）。
- 双周期：周一 09:00 后出现「更新周期」下拉，默认「补交上一周期」，可切「本周」——符合契约。
- 缺陷：上期叙事不可见（I9）；弹窗 Esc 丢内容（I7）。

### 5.4 部门双周点检表单与历史

- 表单：结论三选一默认「正常推进」、风险预填、行动项、下一步；提交即关闭抽屉 + toast。
- 历史：抽屉内最近 3 条（周期、结论、点检人、revision、风险）。无全量历史入口（M6）。
- 阻塞：B2、B3、B4；缺备注与"无变化"（M5）。

### 5.5 四页签导航与既有链接

- 详情仍五页签（I14）；旧 `?tab=changes` 重定向 `journey` 生效；全站深链无失效。
- `EntityLink/TraceBreadcrumb` 未上线；下钻抽屉链路为不可点计数。
- 侧栏：项目组下新增「项目列表 / 部门看板」，`/board` 高亮正确；开发角色看不到「部门看板」（权限正确）。

### 5.6 风格一致性 / 三态 / 脏态 / 键盘 / 对比度

| 项 | 结果 |
| --- | --- |
| token | 颜色全部走变量，无裸色值；对比度实测最低 4.66:1（10.5px `ink-500` 于 `surface-muted`），通过 AA 正文；无对比度阻塞 |
| 字号/控件 | 新增 10.5px ×28、15px ×3、32px 按钮、28px segmented、24px 指标数（I12） |
| 三态 | 看板加载/错误裸放；里程碑视图三态在面板内（好）；任务抽屉日报为空文案（好） |
| 脏态 | 三处均无拦截（I7）；行内取消静默丢失 |
| 键盘 | 页签/三视图/泳道卡片可 Tab + Enter；抽屉无 Esc/焦点陷阱（B1）；搜索框仅 placeholder 无标签 |
| 视觉一致 | 页头（I1）、卡片（I2）、筛选条（I4）、抽屉（B1）四处与既有页面不一致；里程碑/看板视图内部自洽 |

---

## 6. 优先修复 5 项（建议顺序）

1. **B1 抽屉统一**：Radix Dialog / portal + `z-60` + Esc + 焦点陷阱 + 滚动锁，三处共用。这一步同时解决 I7。
2. **B2/B3 点检数据**：`reasons.map(r => r.message)`；周期计算在 `today < anchor` 时回退到已开始周期，`period.active=false` 时禁用并拒绝提交；清理已写入的 `[object Object]` 与未来周期快照。
3. **B4 点检后刷新**：成功后 `board.reload()`（保留抽屉看最新 revision）。
4. **I3/I5 指标口径与页脚**：指标统一口径（全量或筛选，二选一并标注），`freshness` 用 `formatDateTime`。
5. **I1/I2 视觉收口**：看板接 `PageHeader`；卡片/泳道抽 `ProjectCard` 与列表看板共用；同期修 10.5px/15px/24px/32px 与 Badge 6 枚（I12）。

## 7. 结论

**需修复。**

P2c 的功能骨架、服务端聚合与权限模型基本成立（`dataScope=project` 403、`board:view` 菜单隐藏、下钻同源、导出 BOM 均验证通过），但上述 4 项阻塞会让部门负责人在真实使用中"点检写不对、点完看不到、抽屉关不掉"，且其中两项会污染不可篡改的历史快照，建议修复后做一次**窄口径复评**（只验 B1–B4 + I1–I3 + I5 + I11），通过即可继续 P2d。

复评清单：
- [ ] 项目页滚动 400px 后打开任务/里程碑抽屉，标题与关闭按钮在视口内；820 下不被顶栏遮挡；Esc 可关；Tab 不出抽屉。
- [ ] 点检表单风险预填为「N 个叶子任务确认进度未达 100%」等中文，提交后历史无 `[object Object]`。
- [ ] 看板页头周期包含今天；未开始周期显示「下期开始」且不能提交。
- [ ] 提交点检后卡片「已点检」、覆盖率即时变化，无需刷新。
- [ ] 看板页头与 `/projects` 一致（36px + eyebrow）；单泳道卡片不再拉满。
- [ ] 页脚「数据截至 2026-12-16 16:36」，无 NaN。
- [ ] 「导出点检 / 导出指标」下载的 CSV 表头分别为点检、指标。

---

### 附：评审过程中产生的数据（便于复现/清理）

| 数据 | 内容 |
| --- | --- |
| 账号 | `admin` 密码改为 `PmsReview2026x`；`shaoning`/`luochuan` 完成首次改密（同密码） |
| 里程碑 | 项目 3 由一级任务派生 3 条；里程碑 1 记录 1 次「有风险/信心低」点检 |
| 部门点检 | 项目 3 在周期 `2027-01-04~2027-01-17` 写入 revision 1、2（`risks="[object Object]"`） |
| 周状态 | 项目 3 写入 1 条后，DB 改为 `2026-12-07~2026-12-13`（用于验证上期不可见） |
| 未改代码 | 仅执行安装、构建、运行；源码零改动 |
