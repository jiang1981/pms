# pms S1 信息架构复评报告

- 评审对象：`fix/whole-system-s0`，HEAD `8622f0e`（父 `4aa6f3c`）
- 构建方式：`npm ci` → `npm run build` → `npm start`，实测 `http://localhost:3001`
- 走查角色：系统管理员（林一）、部门负责人（罗川）、开发工程师/项目负责人（周扬）、测试工程师（顾行）、游客（沈悦）
- 分辨率：1440×980、820×980、390×844
- 证据：`pms-review/s1-shots/`（45 张截图，均为实际运行截取）；未修改任何产品代码
- 说明：分支启动后生成了新的演示库与初始凭据（`data/initial-credentials.csv` 已重新生成），因此周报等演示数据与上一轮不同；走查用密码已在结束后改回初始值，`mustChangePassword` 标记已复原，服务进程已停止。

---

## 0. 结论

**总体结论：需修复。** S1 的信息架构骨架本身基本可交付，但分支整体还不能交付：S0 承诺的“数据范围”修复在实测中仍未生效（阻塞），且驾驶舱收敛后丢失了“周会材料”这一关键产物。

| 维度 | 结论 | 级别 |
| --- | --- | --- |
| 菜单分组与顺序 | 已修复：直达项与分组共用一级排序；“项目”回到“交付”之前；管理员可见项 26 → 21 | 可交付 |
| 四页签收敛 | 方向正确，四个入口收敛为一个“经营（部门）”+ 四页签，旧地址全部可达 | 可交付（有命名/上下文问题） |
| 驾驶舱能力承接 | **部分承接**：项目轴、健康、日报、Issue 都在，但“本期结论/周会材料/需求与软件面板”没有承接 | 需修复 |
| 页签上下文 | 四个页签不共享部门/日期/子视图；从项目组合切到人员与日报会换部门 | 需修复 |
| 旧地址与书签 | 路由可达，但 `/board` 的筛选参数被丢弃，旧书签会显示错误部门 | 需修复 |
| 菜单管理可读性 | 1440 明显改善（一级排序/组内排序分开）；820/390 菜单名逐字换行 | 基本可交付 |
| 数据范围 | 游客仍可见全部 4 个项目、7 个 Issue，API `dataScope=project` 但返回全量（S0 遗留） | **阻塞** |
| 1440 / 820 / 390 | 页签在 820/390 均完整可点；移动端筛选区偏高；无横向溢出 | 可交付 |

问题计数：**阻塞 1 / 重要 6 / 一般 6**。

---

## 1. 变更核实（S1 做对了什么）

### 1.1 侧栏结构与排序

管理员实测侧栏（21 个可见项 = 18 个页面 + 3 个分组）：

```
我的工作
需求
项目
交付 ▾      问题 / 上位机软件 / 升级发布 / 升级设备 / 覆盖看板
经营（部门）
报告 ▾      日报 / 周报 / 日报审阅
系统 ▾      角色设置 / 用户管理 / 组织与成员 / 审批流设置 / 菜单管理 / API 令牌
```

- “项目”已从分组收敛为直达项，且位置正确。
- “交付/报告/系统”三个分组与直达项按统一 sortOrder 交错渲染，修复了上一轮“项目组掉到上位机之后”的问题（[Layout.tsx](file:///workspace/pms-a067wyiz/src/components/Layout.tsx#L656-L660)）。
- 管理员 21 项、部门负责人 14 项、开发/测试/游客 12 项，数量与声明一致。
- 证据：[项目组合页侧栏](s1-shots/admin-operations_portfolio-1440.png)、[部门负责人](s1-shots/luochuan-operations_portfolio-1440.png)。

### 1.2 旧地址重定向

| 旧地址 | 实测落点 | 结果 |
| --- | --- | --- |
| `/board` | `/operations/portfolio` | 可达 |
| `/team/cockpit` | `/operations/portfolio` | 可达 |
| `/team/health` | `/operations/health` | 可达 |
| `/reports/department` | `/operations/people` | 可达 |
| `/reports/department?view=weekly` | `/operations/people?view=weekly` | 视图参数保留 |
| `/operations` | `/operations/portfolio`（第一个可用页签） | 可达 |
| `/team/members` | 原路由不变，菜单移到系统组 | 可达 |

- 四个旧入口均不会 404；菜单注册表里下线入口不再下发（DB 22 个节点，侧栏 21 项，差 1 为合并进铃铛的“消息”）。
- 直接访问 `/operations` 对无权限角色（开发/测试/游客）显示统一无权限页，而不是空白或错页（[guxing-operations-1440.png](s1-shots/guxing-operations-1440.png)）。

### 1.3 角色与权限门

| 角色 | 经营入口 | 页签 |
| --- | --- | --- |
| 系统管理员 | 可见 | 项目组合 / 人员与日报 / 健康与预警 / 待我审批 |
| 部门负责人（罗川） | 可见 | 四项全部可见 |
| 开发/测试/游客 | 不可见；直接访问给无权限页 | — |

- 罗川的项目组合为 3 个项目（工控软件室），健康页为 2 个非结项项目，范围正确（[luochuan-operations_portfolio-1440.png](s1-shots/luochuan-operations_portfolio-1440.png)）。
- 上一轮白屏的需求详情已修复：`/requirements/2` 正常渲染“需求概览 / 需求历程”，可提交评审（[admin-requirements_2-1440.png](s1-shots/admin-requirements_2-1440.png)）。

### 1.4 菜单管理可读性

- 表格把原来的裸 `排序 20` 改成两层语义：
  - 一级：`一级排序 10/20/30…`
  - 子项：`组内排序 10 · 父级「交付」`
- 编辑弹窗提示也按层级切换（[Menus.tsx](file:///workspace/pms-a067wyiz/src/pages/Menus.tsx#L317-L330)）。
- 1440 下 22 个节点可读，交付组层级清楚（[admin-system_menus-1440.png](s1-shots/admin-system_menus-1440.png)）。
- 遗留：820/390 下菜单名逐字换行（“升级发/布”“覆盖看/板”，390 下“我的工作”竖排），见 §6。

---

## 2. 四个页签逐项

| 页签 | 首屏内容 | 信息密度 | 切换成本 | 结论 |
| --- | --- | --- | --- | --- |
| 项目组合 | 10 个筛选控件 + 10 个指标 + 项目卡 | 高（可扫读） | 切走即丢部门筛选 | 承接项目轴，但缺周会汇总 |
| 人员与日报 | 只读提示 + 4 个指标 + 人员覆盖表 + 明细 | 中 | 页签内再嵌“部门日报/部门周报” | 内容对，名称与范围不符 |
| 健康与预警 | 6 个指标 + 健康矩阵 + 负荷热力图 | 高 | 切走即丢展开状态 | 能力在，名称漏了“负荷” |
| 待我审批 | 单卡片空态 | 低 | 无计数徽标，需点开才知道 | 与工作台“待我审批”重名 |

### 2.1 项目组合

- 首屏结构完整：部门/含下级/状态/健康/时间窗/分组/排序/只看待点检/负责人/搜索 → 10 个指标 → 状态分栏项目卡；底部另有两个导出（点检、指标）。
- 与旧部门看板相比，改名后标题、面包屑、无权限文案都统一为“项目组合”，没有残留“部门看板”（[Board.tsx](file:///workspace/pms-a067wyiz/src/pages/Board.tsx#L498-L505)）。
- 问题：
  1. 没有“本期结论”，也没有驾驶舱的 21 项指标 CSV（详见 §3）。
  2. 筛选区在 390 占约 300px 高度，指标要滚动才看到（[390 截图](s1-shots/admin-operations_portfolio-390.png)）。
  3. 页头同时出现“经营（部门）”（页签条）、“经营（部门）· 项目组合”（eyebrow）、“项目组合”（H1），同一概念重复三次。

![项目组合 1440](s1-shots/admin-operations_portfolio-1440.png)

### 2.2 人员与日报

- 内容完整：只读说明、部门日报/部门周报、日期区间、应报/提交/迟报/覆盖率、人员覆盖表、日报明细；对部门负责人是刚需。
- 问题：
  1. **名称只写“日报”，页内却有“部门周报”页签**；找部门周报的人不会想到点“人员与日报”。
  2. 管理员从项目组合切换过来时，部门从“工控软件室”重置为“综合管理室”（实测见 §4.2），页内又没有部门选择器。
  3. 双层页签（4 个一级 + 2 个二级）在 390 下形成两行，切换成本增加。
  4. 管理员在 `?view=weekly` 下页面文案变成“全部部门”，与日报视图的“综合管理室”不一致，且无说明。

![人员与日报 1440](s1-shots/admin-operations_people-1440.png)

### 2.3 健康与预警

- 五维健康矩阵、红色置顶、偏差说明、资源负荷热力图都在，确实承接了原“健康与负荷”。
- 行尾链接已从“驾驶舱”改为“项目详情”，旧 `/projects/:id/cockpit` 不再作为主入口（[TeamHealth.tsx](file:///workspace/pms-a067wyiz/src/pages/TeamHealth.tsx#L359)）。
- 问题：页签名“健康与预警”把“负荷”删掉了，而页面主体之一就是资源负荷热力图；用户找“负荷/过载”时很难命中。建议改为“健康与负荷”，或“健康·负荷·预警”。

![健康与预警 1440](s1-shots/admin-operations_health-1440.png)

### 2.4 待我审批

- 复用 `ApprovalQueue`，有明确空态与口径说明（临时任务/基线变更，通过后进入 WBS/更新 BAC）。
- 问题：
  1. 与工作台过滤条里的“待我审批”同名，两处入口、两套范围（个人 vs 部门），只在页面说明里区分；用户会重复点击。
  2. 页签没有待办数量徽标，0 与 12 在视觉上完全一样，容易漏审批。
  3. 对管理员而言该页签当前为空且信息量极低，占据四分之一页签宽度。

![待我审批 1440](s1-shots/admin-operations_approvals-1440.png)

---

## 3. “项目组合”是否真正承接驾驶舱（周会材料）

**结论：只承接了项目轴，跨域总览与周会材料没有承接。**

| 驾驶舱原有能力 | S1 现状 | 结论 |
| --- | --- | --- |
| 项目组合/完成率/临期逾期项目 | 项目组合指标卡 + 项目卡（剩余天数） | 基本承接 |
| 任务风险（逾期/阻塞） | 项目组合“任务风险”指标 | 承接 |
| 健康与负荷 | 健康与预警页签 | 承接 |
| 日报覆盖/今日未交名单/近 7 天写回 | 人员与日报（4 个指标 + 明细），**没有 7 天写回图** | 部分承接 |
| 需求状态与评审效率 | 无汇总入口（只能去需求模块） | **丢失** |
| 工控软件与授权 | 无汇总入口（只能去上位机软件页） | **丢失** |
| 审批台账 | 待我审批页签（仅待办，不是台账） | 部分承接 |
| 本期结论（“优先处理 1 个严重 Issue、10 人未交日报”） | 无 | **丢失** |
| 单文件 `团队驾驶舱-YYYY-MM-DD.csv`（21 项指标） | 无 | **丢失** |

实测证据：

- 项目组合页只有三份导出：`/api/board/departments/2/export?type=projects`、`type=checkins`、`type=metrics`；`metrics` 只有 10 个项目/Issue 指标，不含日报覆盖率、软件授权、交付节奏（[board-service.js](file:///workspace/pms-a067wyiz/server/board-service.js#L781-L796)）。
- 页面内不存在“周会/会议/驾驶舱”字样；`本期结论`、`团队驾驶舱-*.csv` 只存在于 `ManagementCockpit.tsx`，而该组件已无任何页面引用（死代码）。
- 旧的“导出 CSV”是 21 项管理摘要，现在需要：项目组合导出 + 点检导出 + 指标导出 + 人员与日报导出，共 4 个文件、跨 2 个页签。

**判断**：如果产品决定“周会材料”改为多页签自助组合，需要明确写进交接；否则应补一个“经营总览/周会材料”入口（可放在项目组合顶部）和一份单文件摘要导出。

---

## 4. 页签上下文与旧地址

### 4.1 旧地址参数被丢弃（重要）

| 旧地址实测 | 最终 URL | 结果 |
| --- | --- | --- |
| `/board?departmentId=1&includeSub=0&status=in_progress` | `/operations/portfolio` | **部门重置为 2（综合管理室）**，筛选全丢 |
| `/reports/department?view=weekly&startDate=2026-12-01&endDate=2026-12-15` | `/operations/people?view=weekly` | 视图保留，**日期区间丢失** |
| `/team/cockpit?range=30d` | `/operations/portfolio` | 参数丢失（旧页不支持该参数，无影响） |
| `/team/health?projectId=2` | `/operations/health` | 参数丢失（旧页未使用，无影响） |

`/board` 原本支持 `departmentId/includeSub/status/health/owner/window/groupBy/sort` 等 URL 参数（[Board.tsx](file:///workspace/pms-a067wyiz/src/pages/Board.tsx#L408-L441)）。重定向写死到 `/operations/portfolio`，管理员收藏的“工控软件室 + 进行中”会变成“综合管理室 + 全部”，属于**静默错数据**，比 404 更危险。

### 4.2 四页签不共享上下文（重要）

实测：先在 `/operations/portfolio?departmentId=1` 看到“工控软件室”，点击“人员与日报”后：

```
/operations/people  →  页头：综合管理室
```

- 部门、日期、人员与日报内部的 `view=daily|weekly` 都不会在页签切换时传递；页签链接是固定路径（[Operations.tsx](file:///workspace/pms-a067wyiz/src/pages/Operations.tsx#L16-L27)）。
- 对“一个经营页面”的心智模型是破坏性的：用户会以为在看同一个部门，实际三个页签可能对应三个口径。

---

## 5. 入口效率：高频任务反而变深了

| 任务 | S1 之前 | S1 之后 | 变化 |
| --- | --- | --- | --- |
| 写日报（开发/测试/游客） | 侧栏“日报”1 击 | 报告 ▾ → 日报 = **2 击** | 回退（且分组默认收起） |
| 登记/查看问题（测试） | 侧栏“Issue”1 击 | 交付 ▾ → 问题 = **2 击** | 回退（“交付”不含问题语义） |
| 看部门项目（负责人） | 部门看板 1 击 | 经营 → 项目组合 = **2 击** | 可接受（四页签收益） |
| 看部门报表（负责人） | 部门视图 1 击 | 经营 → 人员与日报 = **2 击** | 可接受 |
| 审批 | 工作台过滤 1 击 | 工作台 1 击，或经营 → 待我审批 2 击 | 出现重复入口 |

分组默认不展开、展开状态不持久化（[Layout.tsx](file:///workspace/pms-a067wyiz/src/components/Layout.tsx#L662)）。对每天写日报、每天提 Issue 的角色，S1 的“收敛”是用两次点击换来的。

---

## 6. 响应式（1440 / 820 / 390）

| 区域 | 1440 | 820 | 390 |
| --- | --- | --- | --- |
| 侧栏 | 238px，7 个一级项 | 抽屉，主区满宽 | 抽屉，可见项可滚 |
| 经营四页签 | 单行，全部可见 | 单行，全部可见 | 单行四页签刚好放下 |
| 人员与日报双层页签 | 单行 | 单行 | 两行（一级 + 二级），可用但拥挤 |
| 项目组合筛选 | 两行 10 控件 | 折成四行 | 约 300px 高，指标需滚动 |
| 指标卡 | 6 + 4 两行 | 3 + 3 + 2 列 | 2 列 |
| 健康矩阵/热力图 | 可读 | 可读 | 卡片堆叠，热力图需横向滚动 |
| 菜单管理 | 可读，列齐全 | 隐藏权限/角色列，菜单名开始换行 | 菜单名逐字竖排，操作列不可见 |
| 横向溢出 | 无 | 无 | 无（容器内滚动） |

- 四页签在 390 仍可一屏放下，是本次 IA 收敛的正面结果。
- 菜单管理在 820/390 的可读性明显下降：`升级发布`→“升级发/布”、`覆盖看板`→“覆盖看/板”，390 下中文名一列一字。建议菜单名列 `min-width` + `white-space: nowrap`，窄屏改卡片。

证据：[项目组合 820](s1-shots/admin-operations_portfolio-820.png)、[人员与日报 390](s1-shots/admin-operations_people-390.png)、[菜单管理 820](s1-shots/admin-system_menus-820.png)、[菜单管理 390](s1-shots/admin-system_menus-390.png)。

---

## 7. 问题分级

### 7.1 阻塞（1）

**B-01 数据范围仍未生效（S0 遗留，不是 S1 引入）**

- 游客沈悦只拥有 PM-2026-001（`projectMembers` 仅 4 条 owner 记录），实测 `/projects` 仍显示 4 个项目，`/issues` 显示“全部 7”。
- API 实测：登录返回 `roleKey=guest, dataScope=project`；`/api/projects` 返回 4 条，`canViewAll=false`。
- 这与 S0 的“数据范围整改”声明不符，也直接破坏“我负责/我参与”的范围语义。
- 证据：[shenyue-projects-1440.png](s1-shots/shenyue-projects-1440.png)、[shenyue-issues-1440.png](s1-shots/shenyue-issues-1440.png)。
- 建议：在合并前修服务端 scope；S1 的菜单/页签验收应建立在正确范围之上。

### 7.2 重要（6）

| ID | 问题 | 证据 | 建议 |
| --- | --- | --- | --- |
| I-01 | 驾驶舱的“本期结论 + 21 项指标 CSV + 需求/软件/交付面板”未承接，周会材料需 4 个导出、跨 2 页签 | §3；[portfolio](s1-shots/admin-operations_portfolio-1440.png)；`ManagementCockpit` 无引用 | 增加“经营总览/周会材料”区块与单文件摘要导出，或明确产品决策 |
| I-02 | 四页签不共享 departmentId/date/view，切换后部门从工控软件室变综合管理室 | §4.2 | 页签链接透传 scope；人员与日报补部门选择器 |
| I-03 | `/board` 旧书签丢弃筛选参数，`departmentId=1` 被重置为 2，静默展示错部门 | §4.1；[redirect 截图](s1-shots/redirect-_board_departmentId_1_includeSub_0_status_in_progr.png) | 重定向保留 query，并映射旧参数名 |
| I-04 | 高频任务下沉：日报进“报告”、问题进“交付”，分组默认收起，测试/开发每天多一次点击 | §5；[guxing-operations-1440.png](s1-shots/guxing-operations-1440.png) | 日报/问题保留直达，或分组默认展开并记忆状态 |
| I-05 | 页签名与内容不符：“人员与日报”含部门周报；“健康与预警”含资源负荷 | [people](s1-shots/admin-operations_people-1440.png)、[health](s1-shots/admin-operations_health-1440.png) | 改为“人员与报表”“健康与负荷” |
| I-06 | 工作台“待我审批”与经营“待我审批”同名不同范围，且页签无计数徽标 | [workbench](s1-shots/admin-workbench-1440.png)、[approvals](s1-shots/admin-operations_approvals-1440.png) | 统一队列或改名为“部门审批”；页签加数字徽标 |

### 7.3 一般（6）

| ID | 问题 | 建议 |
| --- | --- | --- |
| G-01 | 菜单管理 820/390 菜单名逐字换行，操作列不可见 | 名称列 nowrap + 最小宽；窄屏卡片化 |
| G-02 | 经营页同屏 3 次“经营（部门）”（页签条、eyebrow、面包屑），面包屑不区分四个页签 | 只保留页签条与 H1；面包屑加页签名 |
| G-03 | “项目”菜单对应 H1“项目管理”、kicker“交付中心”，与新“交付”组语义撞车 | 统一为“项目”/“项目列表”，kicker 改“项目” |
| G-04 | 菜单已叫“问题”，页面按钮仍是“登记 Issue”，列头仍是 Issue | 统一为“问题”或明确“问题（Issue）” |
| G-05 | 开发/测试/游客的“系统”组仍只有“API 令牌”一个子项 | 单子项拍平，或令牌移入个人菜单 |
| G-06 | 项目列表的“看板”视图仍与“项目组合”并存，两个“看板”职责未在页面上说明 | 合并或明确二者差异（项目列表=全量维护，项目组合=部门经营） |

---

## 8. 建议修复顺序

1. **合并前必须**：修 B-01 数据范围；补 `/board` 重定向参数（I-03）。
2. **S1 验收前建议**：页签上下文透传 + 人员与日报补部门选择器（I-02）；明确周会材料方案（I-01）。
3. **下一迭代**：日报/问题入口效率（I-04）；页签命名（I-05）；审批入口去重与徽标（I-06）。
4. **收尾**：菜单管理窄屏可读性（G-01）、命名统一（G-02~G-04）、单子项分组（G-05）、项目列表看板重复（G-06）。

### 逐项结论

| 评审项 | 结论 |
| --- | --- |
| 侧栏分组与命名 | 基本清晰；“经营（部门）”偏术语、括号化，建议“部门经营” |
| 新重复入口 | 有：待我审批（工作台 vs 经营）；项目列表看板 vs 项目组合（旧） |
| 断点 | 无新白屏/404；旧 `/board` 参数丢失是“软断点” |
| 四页签密度与切换 | 项目组合/健康偏密但仍可扫读；切换丢上下文是主要成本 |
| 旧地址与书签 | 路由可达；带参书签不可靠 |
| 菜单管理 | 1440 可读性明显提升；820/390 仍需修 |
| 1440/820/390 | 三档均可完成主要操作；390 下菜单管理最弱 |
| 驾驶舱承接/周会材料 | 项目轴承接；周会材料与跨域总览未承接 |

---

## 附录 A 关键截图

| 主题 | 文件 |
| --- | --- |
| 侧栏与项目组合 | `s1-shots/admin-operations_portfolio-1440.png` |
| 人员与日报 | `s1-shots/admin-operations_people-1440.png`、`s1-shots/admin-operations_people-390.png` |
| 健康与预警 | `s1-shots/admin-operations_health-1440.png` |
| 待我审批 | `s1-shots/admin-operations_approvals-1440.png` |
| 菜单管理三档 | `s1-shots/admin-system_menus-1440.png`、`-820.png`、`-390.png` |
| 部门负责人 | `s1-shots/luochuan-operations_portfolio-1440.png`、`luochuan-operations_people-1440.png` |
| 无权限门 | `s1-shots/guxing-operations-1440.png` |
| 范围失效 | `s1-shots/shenyue-projects-1440.png`、`s1-shots/shenyue-issues-1440.png` |
| 重定向 | `s1-shots/redirect-_board_departmentId_1_includeSub_0_status_in_progr.png`、`redirect-_reports_department_view_weekly_startDate_2026_12_.png` |

## 附录 B 复现

```bash
npm ci
npm run build
npm start          # http://localhost:3001
```

- 分支：`fix/whole-system-s0` @ `8622f0e`（父 `4aa6f3c`）
- 初始账号：见启动日志与 `data/initial-credentials.csv`（首次登录强制改密）
- 关键复现：
  - `/board?departmentId=1&includeSub=0` → 落到 `/operations/portfolio`，部门显示“综合管理室”
  - `/operations/portfolio?departmentId=1` → 点“人员与日报” → 部门变“综合管理室”
  - 游客登录 → `/projects` 仍为 4 条
  - `/operations/portfolio` → 仅 projects/checkins/metrics 三个导出，无周会摘要
