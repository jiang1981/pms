# PMS 前端评审：P0a 登录/会话/菜单 + P0b 部门筛选

## 0. 评审信息

| 项 | 值 |
| --- | --- |
| 评审对象 | 团队仓库 pms，基线 `73ff1a68565c022ff0510e7e5734ba50e06cc979` + `current-changes.patch`（26 文件，+2957/−420） |
| 评审方式 | 静态代码走查（未运行浏览器、未改代码）；补丁已在 `/tmp` 干净克隆上 `git apply --check` 通过并应用 |
| 对照材料 | `frontend-style-guide.md`（下称“风格规范”）、`overall-solution.md` P0/P1.1 契约、`changes.md` |
| 行号口径 | 均为“基线 + 补丁”后的文件行号（仓库相对路径） |
| 结论 | **不建议按当前状态进入 P1**：3 个阻塞项、13 个重要项；会话骨架与菜单下发方向正确，部门范围契约在前端未闭环 |

### 覆盖情况（对应评审重点）

| 重点 | 结论 | 主要条目 |
| --- | --- | --- |
| 1 会话三态 / 401+next / CSRF / 强制改密 / 登出 | 三态与强制改密正确，CSRF 重试链路不成立 | B1、I1、S1、S10 |
| 2 菜单与权限 | 服务端渲染正确，快照授权与排序契约有缺口 | I7、I10、I11、S3 |
| 3 项目列表/看板 | URL 状态与分页完整，部门筛选口径与三态有问题 | B3、I2、I3、I4、I5、I6、S4、S5、S11、S15、S16 |
| 4 风格一致性 | 登录/改密页明显偏离规范 | I8、I12、S12 |
| 5 类型与 API | 五档 dataScope 未落地，若干类型语义失真 | B2、S6、S7、S8、S13、S14 |
| 6 可访问性 | 折叠菜单焦点、字段级错误、对比度需修 | I7、I9、I13、S12 |

### 已确认可用的部分

- 三态：`loading` 整屏校验态、`anonymous` 跳登录、`authenticated` 渲染，未出现“未登录先闪业务页”。
- 401 跳转：非鉴权接口 401 派发 `pms:unauthorized`，`RequireAuth` 用 `pathname+search` 生成 `next`，登录后回跳；`/api/auth/login|me|logout|change-password` 已排除，不会把“密码错误”当成会话失效。
- 强制改密：后端 `PASSWORD_PATHS` 白名单 + 前端 `RequireAuth` 双重拦截，改密成功后轮换会话与 CSRF。
- 登出：清会话、清身份、清花名册角色，并回到登录页。
- 菜单：`menuTreeFor` 按 `visible ∧ roleMenus ∧ permissionKeys` 生成树，空分组被剪枝；前端只渲染服务端菜单，不再内置一套导航。
- 部门筛选：仅 `canViewAll` 渲染，服务端 `assertDepartmentAllowed` 对越权返回 403 `DEPARTMENT_FORBIDDEN`，前端提供“重置筛选”。
- 批量：逐项返回失败原因，未用“整体失败”糊弄。

---

## 1. 阻塞（建议修完再进入 P1）

### B1 [会话/CSRF] CSRF 失败重试无法恢复，长会话下所有写操作 403

- 位置：`src/lib/api.ts:156-160`、`src/lib/api.ts:111-119`；`server/auth.js:249-255`、`server/auth.js:352`；`server/index.js:315-330`
- 问题：登录/改密时下发 `pms_csrf`（Max-Age=空闲时长，默认 8h），但 `touchSession` 只滑动续期会话 Cookie，不续 CSRF；`/api/auth/me` 只把请求里已有的 Cookie 值回显为 `csrfToken`，不会重设 Cookie。前端在 403 `CSRF_FAILED` 时“先请求 `/api/auth/me` 再重试一次”，而这次请求拿不到新令牌。
- 影响：连续使用约 8 小时后（`remember` 为 7 天），会话仍有效但 CSRF 已过期，所有 POST/PUT/DELETE 永久 403；重试必然再失败，用户只能重新登录，表单内容丢失。对“改密、批量操作、日报提交”等核心路径是硬阻断。
- 修复建议：服务端在 `/api/auth/me`（或 `touchSession` 续期时）同步重设 `pms_csrf`，保证会话存活期内 CSRF 始终有效；前端仅在确认拿到新令牌后重试，`CSRF_FAILED` 单独提示“安全令牌已失效，请重新登录”并主动登出，不要盲重试非幂等写请求。

### B2 [类型/权限] 五档 dataScope 未在前端落地，`department` 档缺失

- 位置：`src/lib/types.ts:1844`、`src/lib/types.ts:609`、`src/lib/types.ts:625`；`src/lib/constants.ts:53-87`；`src/pages/Roles.tsx:289`、`src/pages/Roles.tsx:308`、`src/pages/Roles.tsx:367-370`；服务端 `server/rbac.js:91`、`server/rbac.js:132`
- 问题：服务端 `DATA_SCOPE_KEYS` 已含 `department`，`teamManager` 默认就是 `department`；前端 `DataScope` 仍是四档，`DATA_SCOPE_OPTIONS` 没有“本部门”，`dataScopeLabel('department')` 回退成“我参与的”；同时列表侧又单独定义了五档 `ProjectDataScope`，形成两套真值。
- 影响：角色设置页会把部门经理显示为“我参与的（默认）”，档位卡片没有选中项；用户一旦点选任一档位保存，`department` 会被改成四档之一，部门经理瞬间降级为普通成员范围。这与 P0b/P1.1 契约“五档 + canViewAll 仅 all 为 true”直接冲突，且属于权限配置错误。
- 修复建议：`DataScope` 增加 `'department'`，`DATA_SCOPE_OPTIONS` 增“本部门”档（补 description/impact）；删除 `ProjectDataScope`，统一复用 `DataScope`；`dataScopeLabel` 增加未知档告警；Roles 保存前校验档位是否在合法集合内。

### B3 [列表/看板/快速创建] 负责人/成员仍取硬编码花名册，可跨部门建项目并落到外部门

- 位置：`src/lib/constants.ts:90-103`（`MEMBERS` 固定 12 人）；`src/pages/Projects.tsx:691`；`src/components/ProjectQuickCreateModal.tsx:43`、`:71-78`；`src/components/ProjectFormModal.tsx:367`；服务端 `server/index.js:3229-3245`、`:3302`
- 问题：负责人筛选、负责人选择、任务指派人等仍来自前端常量，不读 `systemUsers`；快速/详细创建都不传 `departmentId`。服务端 `resolveProjectDepartment` 在未显式传参时直接取“负责人部门”，只有显式传参且越权才 403。
- 影响：① P1 新建/停用的账号不会出现在任何负责人/成员选择器里，新账号无法被指派；② 具备 `project:create` 的部门经理可选外部门成员，项目会静默归属到外部门，创建者随后按 `department` 范围看不到自己刚建的项目（也绕过了 `DEPARTMENT_FORBIDDEN`）。这是 P0b 数据范围的实际破口。
- 修复建议：新增只读成员接口（或复用用户列表，返回 name/employeeId/departmentId/status），选择器按“当前用户可见部门 ∪ 项目成员”过滤并排除停用账号；快速/详细创建显式携带 `departmentId`，服务端对 `department` 档强制校验负责人部门；P0b 验收前必须完成。

---

## 2. 重要

### I1 [会话] 会话初始化非 401 失败被静默当成“未登录”

- 位置：`src/lib/session.tsx:92-101`、`src/lib/session.tsx:181`；`src/App.tsx:119-122`；`src/pages/Login.tsx:46-58`
- 问题：`getMe/getSession` 抛 5xx、网络错误或超时时，先 `setError` 再 `clear()`，`status` 变 `anonymous`；`error` 字段没有任何 UI 渲染，`RequireAuth` 直接把用户重定向到 `/login`。
- 影响：后端抖动/代理 502 会被用户理解为“被登出”或“会话被踢”，且登录页无任何原因提示，容易触发重复登录与账号锁定。
- 修复建议：保留独立 `error` 态（或 `authenticated + error`），`RequireAuth` 渲染 `ErrorBlock` + “重试”（复用 `refresh()`）；登录页展示会话加载失败原因，不要与“未登录”混为一谈。

### I2 [列表/看板] 部门筛选对非 `canViewAll` 用户被 URL 静默激活，且缺范围收窄提示

- 位置：`src/pages/Projects.tsx:175`、`:294`、`:724-741`；风格规范 P0b“范围收窄提示条 / 部门筛选一致性”
- 问题：`departmentId` 无条件进入 API 查询，但控件只在 `canViewAll` 时渲染；`hasFilters`/`moreFilterCount` 仍把它计入。
- 影响：部门经理打开带 `departmentId` 的共享/历史链接时，列表被静默收窄且没有可见控件去清除；“更多筛选”徽标显示 1，展开后却找不到对应项；若链接指向外部门则直接整页 403。违反“本部门自动收窄要明示”的要求。
- 修复建议：非 `canViewAll` 时忽略 URL 的 `departmentId`（或强制改写为本部门），并在筛选栏下方显示 `accent-50` 提示条“当前仅显示本部门项目”；`hasFilters`/计数不包含被隐藏的条件。

### I3 [列表/看板] “风险项目”指标不随部门/筛选变化，计数与列表口径不一致

- 位置：`src/pages/Projects.tsx:286`、`:621-627`
- 问题：风险数走独立请求 `getProjects({ page:1, size:1, mine:'risk' })`，不带 `departmentId`、状态、关键词、归档等条件；`all/in_progress/completed` 来自已按部门收敛的 `counts`。
- 影响：管理员筛选某部门后，前三张卡按部门统计，“风险项目”仍是全局值；点击风险卡进入的列表又按部门收窄，数字与列表条数对不上（违反 R4 与风格规范“计数与列表条数一致”）。
- 修复建议：服务端在 `counts` 中补 `risk`，前端直接读；或给风险请求带上与列表相同的 `query`；加载中显示占位而不是 0。

### I4 [列表/看板] 视图切换沿用旧数据，出现错误空态；看板三态用纯文本

- 位置：`src/pages/Projects.tsx:282-294`、`:792-813`；`src/components/ProjectBoard.tsx:87-93`、`:115-119`
- 问题：`useApi` 在切换 `view` 后仍保留上一形态的 `data`，但页面用 `'items' in data` / `'groups' in data` 判别。看板→列表时 `loading && !data` 为 false，直接进入空态分支；列表→看板时 `boardData` 为 null，看板显示纯文本“正在加载看板…”。看板无数据也只是文本“暂无看板数据”。
- 影响：切换视图会闪一下“还没有项目 / 暂无看板数据”，用户误以为数据丢失；这段窗口内导出 CSV 仍使用上一视图的数据。
- 修复建议：`useApi` 返回值记录请求形态（view），形态不匹配时按 loading 处理并清空旧数据；`ProjectBoard` 改用 `LoadingBlock` / `EmptyState`（面板内、带“重置筛选”），与风格规范 §4 一致。

### I5 [批量] 批量部分失败后不刷新，成功项状态滞留

- 位置：`src/components/ProjectBulkBar.tsx:57-66`、`:74-78`
- 问题：只有 `failed.length === 0` 才调用 `onDone()`（触发 `reload`）；存在失败项时只展示结果条，不刷新列表。
- 影响：界面提示“成功 3 项，失败 1 项”，但成功的 3 行状态/负责人仍是旧值，直到用户手动关闭结果条或刷新页面；容易误判操作未生效而重复提交。
- 修复建议：只要 `succeeded.length > 0` 就 `onDone()`；失败明细继续保留，成功项即时更新（可配合行级高亮）。

### I6 [列表/看板] 部门只在列表出现，看板与详情缺失，破坏同一项目的一致性

- 位置：`src/pages/Projects.tsx:896`；`src/components/ProjectBoard.tsx:16-75`；`src/pages/ProjectDetail.tsx`（全文无 `departmentName`）
- 问题：列表行新增部门 `Badge`，看板卡片与项目详情标题卡都没有部门信息。
- 影响：同一项目在不同视图信息不一致；部门经理无法从看板/详情判断“这条为什么在我可见范围”，也无法解释跨部门项目。违反风格规范 P0b“列表/看板/详情对同一项目显示的部门一致”。
- 修复建议：抽 `DepartmentBadge`（沿用 `Badge tone="neutral"`），列表、看板卡片、详情标题卡统一渲染；与 I2 的范围提示条一起构成完整的“范围可解释”。

### I7 [菜单/可访问性] 折叠导航组的子项仍在 Tab 顺序中

- 位置：`src/components/Layout.tsx:307-315`
- 问题：折叠态只是 `max-h-0 + overflow-hidden + opacity-0 + pointer-events-none`，子项 DOM 与可聚焦性都保留，没有 `hidden`/`inert`/`aria-hidden`/`tabIndex=-1`。
- 影响：键盘用户 Tab 会进入完全不可见的菜单项，焦点“消失”；读屏会读出被折叠的导航，与 `aria-expanded` 状态矛盾。属于 WCAG 2.4.3/2.4.7 问题。
- 修复建议：折叠时给容器加 `hidden`/`inert`（或仅 `open` 时渲染子项），过渡用 `visibility` 控制；保留现有 `aria-expanded`。

### I8 [风格] 登录/首登改密页大量字面量色值与非规范控件

- 位置：`src/pages/Login.tsx:17-24`、`:100-107`、`:119-177`、`:180-186`；`src/pages/ChangePassword.tsx:48-55`、`:69`、`:79-131`、`:152-154`
- 问题：新增页面出现大量 hex/rgb 字面量（`#173e31`、`#19261f`、`#415148`、`#a6423c`、`#6b8378`、`#f6f9f6` 等）、自定义阴影 `0 18px 48px`、硬编码 `text-[20px]`/`text-[22px]`；表单用 `.btn`/`.input` 旧类，未使用 `<Button>`/`<Input>`/`FormField`。
- 影响：违反风格规范 §1.1/§1.2/§1.5、§2 与阶段清单第 1/2/3/7 条；换主题、深色或品牌色时登录页不跟随；新老控件两套行为（焦点、disabled、错误态）继续分叉。
- 修复建议：字面量替换为 `--accent-*`/`--ink-*`/`--danger-text-on-tint`/`--brand-*`；字号落到 1.2 档位（20→22 或 16）；阴影用 `--shadow-card`/`--modal`；控件改 `<Button>`/`<Input>` + `FormField`。

### I9 [可访问性] 表单错误只在底部一条，未关联到字段

- 位置：`src/pages/ChangePassword.tsx:21-35`、`:89-112`、`:114-121`；`src/pages/Login.tsx:111-177`
- 问题：两次密码不一致、密码策略不符、凭据错误都输出到表单级 `role="alert"`，出错字段没有 `aria-invalid`/`aria-describedby`，也没有 `field-error` 描边；服务端已返回 `field`（如 `newPassword`）但前端未使用。
- 影响：视觉用户要自己猜哪个字段错；读屏用户只听到一条摘要，无法定位输入框。风格规范要求“字段级 inline 报错，不弹 toast 代替”。
- 修复建议：用 `FormField` + `field-error`，把 `ApiError.field` 映射到具体输入；`aria-invalid` + `aria-describedby` 指向错误文案；表单级只保留无法归属的错误。

### I10 [菜单/权限] `roleMenus` 启动时快照，运行期权限变更会与菜单不一致

- 位置：`server/menus.js:87-101`、`server/menus.js:104-125`；`src/components/Layout.tsx:662-664`
- 问题：`seedMenus` 只在启动时按“当时的角色权限”写一次 `roleMenus`；`menuTreeFor` 读取时再用实时 `permissions` 过滤。前端完全信任 `menus`，不再用 `can()` 兜底。
- 影响：运行期给角色新增权限后，权限码已生效（路由 `RequirePermission` 放行）但 `roleMenus` 没有对应行 → 菜单不出现，只能靠手输 URL；新建角色在下次重启前可能整块菜单缺失。P1“权限变更后菜单即时刷新”会直接踩坑。
- 修复建议：`menuTreeFor` 以权限码为主计算可见性（`roleMenus` 仅作可选显隐覆盖），或在角色/权限变更时重算 `roleMenus`；前端 Layout 保留 `can()` 兜底过滤，并提供权限变更后重拉菜单的入口。

### I11 [菜单] 前端忽略 `groupKey` 与 `sortOrder`，菜单管理排序不会生效

- 位置：`src/components/Layout.tsx:661-664`、`:711-738`；`server/menus.js:8-24`
- 问题：渲染逻辑是“所有一级直达项按原顺序排在前，所有分组排在后”，统一塞进一个 `<nav>`；`groupKey`（main/system）完全未使用。
- 影响：服务端菜单表已按 `groupKey + sortOrder` 建模，P1 管理员调顺序/分组后前端不跟随；一旦把业务菜单排到系统组之后也不会生效。属于契约与实现不一致。
- 修复建议：先按 `groupKey` 分组，再按 `sortOrder` 排序渲染；或明确“P1 仅支持一级平铺”并从表和类型里去掉 `groupKey`，避免给管理员错误预期。

### I12 [批量/危险操作] 批量期间未冻结筛选，行内归档无二次确认

- 位置：`src/pages/Projects.tsx:300-302`、`:1000-1009`、`:239-262`、`:418-433`；风格规范 §4“批量操作 / 危险操作”
- 问题：勾选后改筛选/搜索会触发 `setSelected([])`，批量条静默消失；批量期间筛选与搜索仍可操作。行菜单的“归档”点击即执行，而批量归档走 `Modal` 确认，两处口径不一致。
- 影响：用户以为选择被保留，实际已清空并可能对错误结果集操作；行内误触归档无确认（虽可恢复），危险操作体验不一致。
- 修复建议：有选中项时禁用筛选/搜索（或变更前 `ConfirmDialog`），清空选择时 toast 说明；行内归档统一走 `DangerConfirm`（含项目名与“可恢复”说明），或明确两处都不强制确认但保持一致。

### I13 [可访问性] 浅灰小字对比度低于规范下限

- 位置：`src/pages/Login.tsx:101`、`:186`；`src/pages/ChangePassword.tsx:98`、`:152`
- 问题：`#6b8378` 用于 11–11.5px 文案，白底对比度约 4.1:1，低于 WCAG AA 4.5:1，也低于风格规范“灰阶文字下限 5.3:1”。
- 影响：低亮屏、弱视用户阅读困难；与 `base.css` 已压深的灰阶体系不一致。
- 修复建议：改用 `--ink-500`（`#56665e`，约 6:1）或更深；`#7c8f86` 仅用于装饰图标。

---

## 3. 次要

### S1 [会话] 登录成功后 `<Navigate>` 与 `navigate()` 竞争
- 位置：`src/pages/Login.tsx:56-58`、`:81`
- 问题：`login()` 已把 `status` 置为 `authenticated`，组件会渲染 `<Navigate to={next}>`；`handleSubmit` 又显式 `navigate(mustChangePassword ? '/change-password' : next)`。
- 影响：首登场景多一次 replace 跳转（`/`→`/change-password`），极端情况下 `next` 指向 `/login` 会原地循环。
- 建议：`authenticated` 分支直接 `Navigate` 到 `mustChangePassword ? '/change-password' : next`，`handleSubmit` 不再二次导航。

### S2 [会话] `safeNext` 未限定站内已知路由
- 位置：`src/pages/Login.tsx:8-12`
- 问题：只校验 `startsWith('/')` 且非 `//`，允许 `next=/login`、不存在的路径。
- 影响：登录后落到 404 或再次停在登录页。
- 建议：排除 `/login`、`/change-password`，或对已知路由做白名单，非法值回落 `/`。

### S3 [权限] `RequirePermission` 在 `actor` 为空时放行
- 位置：`src/App.tsx:86-106`
- 问题：`if (actor && !allowed)` —— `actor` 为 null 时直接渲染 children（fail-open）。
- 影响：当前被 `RequireAuth` 兜住，但属于潜在越权模式；后续若出现“已登录但 actor 未就绪”的窗口会短暂渲染受限页。
- 建议：`actor` 为空时渲染 `LoadingBlock` 或重定向，而不是放行。

### S4 [列表] `departmentId` 未做客户端格式校验
- 位置：`src/pages/Projects.tsx:155`、`:175`
- 问题：`readState` 原样取字符串，`Number('abc')=NaN` 会以 `"NaN"` 发给服务端，靠 400 `INVALID_ARGUMENT` 兜底。
- 影响：非法/手工链接进入整页错误态，而不是按“无该筛选”降级。
- 建议：与 `page`/`size` 一样校验正整数，非法值直接丢弃。

### S5 [列表] 部门字典加载失败被吞掉
- 位置：`src/pages/Projects.tsx:287`、`:731`
- 问题：`departmentOptions` 的 `error` 未使用；失败时下拉只剩“全部部门”，无提示、无重试。
- 影响：管理员以为系统只有一个部门，或无法按部门筛选。
- 建议：下拉内展示“部门加载失败，重试”，复用 `useApi.reload`。

### S6 [类型/API] `SessionData.permissions` 与服务端语义不符
- 位置：`server/index.js:8365`；`src/lib/types.ts:1945`
- 问题：服务端下发的是 `ALL_PERMISSIONS`（全部权限定义），类型却命名为 `permissions: string[]` 暗示“当前用户权限”。
- 影响：后续页面若误用 `session.permissions` 判断权限会全部放行；当前 `session.tsx` 用 `user.permissions` 才没出事。
- 建议：删除该字段，或改名 `permissionCatalog` 并在类型里注明“仅权限定义”；`can()` 只信 `user.permissions`。

### S7 [类型] `Actor` 缺部门字段
- 位置：`src/lib/types.ts:1846-1854`
- 问题：服务端 `actorViewFromRow` 已返回 `departmentId/departmentName`，前端 `Actor` 类型未声明。
- 影响：详情页等无法在类型安全前提下展示“项目/我的部门”，只能另取 `user`/`profile`。
- 建议：`Actor` 补 `departmentId: number | null`、`departmentName: string | null`。

### S8 [会话] 切换工作空间后部门信息不更新
- 位置：`src/lib/session.tsx:177-180`；`src/components/Layout.tsx:586-589`
- 问题：`switchWorkspace` 只更新 `session.workspace`，不更新 `user.departmentName`/`profile.departmentName`。
- 影响：无主部门的用户切换团队后，账号面板“部门”仍是旧值（服务端 `/auth/me` 会按当前团队回填，前端未同步）。
- 建议：切换成功后重拉 `/api/auth/me`，或用返回值一并更新 user/profile。

### S9 [批量] 失败明细直接展示内部错误码
- 位置：`src/components/ProjectBulkBar.tsx:130`
- 问题：`{item.message}（{item.errorCode}）` 把 `FORBIDDEN/PROJECT_NOT_FOUND` 等内部码暴露给业务用户。
- 影响：文案不可读，且暴露实现细节。
- 建议：错误码映射中文说明，原始码只在开发环境或 `title` 中保留。

### S10 [会话] 登出失败处理与跳转存在竞争
- 位置：`src/components/Layout.tsx:610-619`；`src/lib/session.tsx:142-148`
- 问题：`logout()` 失败时异常继续向上抛，`Layout` 的 `try/finally` 会执行但产生未捕获 rejection；`clear()` 触发的 `RequireAuth` 跳转（带 `next`）与显式 `navigate('/login')`（不带 `next`）竞争。
- 影响：控制台报错；登出后是否保留回跳地址不确定。
- 建议：`logout` 内部 `catch` 并提示；登出统一走 `navigate('/login', {replace:true})`，不要依赖守卫二次跳转。

### S11 [列表] 空态未区分“本部门暂无”与“无匹配”
- 位置：`src/pages/Projects.tsx:499-518`；风格规范 P0b“空态区分本部门暂无与无匹配”
- 问题：只按 `mine/archived/hasFilters` 分支，未读取 `dataScope`。
- 影响：部门经理看到“还没有项目”，无法判断是部门确实没有还是范围问题。
- 建议：`dataScope==='department'` 且无筛选时用“本部门暂无项目，可联系部门管理员”，并保留“查看我参与的项目”入口。

### S12 [可访问性] Select 外层 `<label>` 未建立关联；账号面板 tab 语义不完整
- 位置：`src/pages/Projects.tsx:725-740`；`src/components/Layout.tsx:435-456`
- 问题：`<label>` 包住 Radix `Select` 渲染的 `<button>`，点击“部门”文字不会聚焦/展开；`role="tab"` 没有 `tablist` 方向键与 `aria-controls`。
- 影响：鼠标用户点击标签无响应；键盘/读屏 tab 行为与原生 Tabs 不一致。
- 建议：Select 用 `id` + `label htmlFor`（或 `FormField`）；账号面板改用 `Tabs` 组件或补齐 tablist 键盘语义。

### S13 [类型] `CURRENT_USER` 继承 `MEMBERS[0]` 的头像色与工号
- 位置：`src/lib/constants.ts:110-116`
- 问题：只覆写 `name` getter，`color`/`employeeId` 仍是陈晨的值；登出后 `getIdentity()` 为空还会回落到 `MEMBERS[0].name`。
- 影响：当前调用点主要用 `name` 暂未出错，但一旦有人用 `CURRENT_USER.employeeId/color` 就会显示成别人。
- 建议：按当前身份从花名册查找 color/employeeId，找不到时给中性默认值；不要在匿名态回落成某个人。

### S14 [API] `getMenus` 死代码；`refresh()` 会把已登录态打成整屏 loading
- 位置：`src/lib/api.ts:968`；`src/lib/session.tsx:72-106`、`:181`
- 问题：`getMenus` 无调用；`refresh()` 触发初始化 effect，`status` 从 `authenticated` 变 `loading`，`RequireAuth` 整屏 loading 并卸载 Layout。
- 影响：若按 I10 建议用 `refresh()` 做“权限变更后刷新”，会丢失当前页面与表单状态。
- 建议：删除未用的 `getMenus`；提供 `refreshSession({silent:true})` 只更新 session 数据、不改 `status`。

### S15 [列表] 分页越界不回退
- 位置：`src/pages/Projects.tsx:394-407`
- 问题：URL `page` 大于总页数时（外部链接、数据减少）服务端返回空 items，`pageCount` 由 total 计算，Pager 可能显示越界页码。
- 影响：用户看到空列表但不知道应回第一页。
- 建议：数据返回后若 `page > pageCount`，`setPage(pageCount)`（replace）或提示并回退。

### S16 [列表] 筛选切换无局部 loading，导出使用旧数据
- 位置：`src/pages/Projects.tsx:393-407`、`:444-461`
- 问题：`useApi` 在重新请求时保留旧 `data`，页面没有行内/筛选条 loading；导出直接用当前 `pageItems`。
- 影响：筛选后短暂导出的还是上一条件的结果；用户无法判断是否已刷新。
- 建议：请求期间在筛选栏或面板头部显示 15px spinner，导出按钮在 `loading` 时禁用；或导出改走服务端“当前筛选全量”。

---

## 4. 结论

P0a 的会话骨架（三态、401+next、强制改密、登出、服务端菜单）方向正确，P0b 的部门筛选前端改动也保持了既有列表结构，没有引入新的页面级风格。但当前实现有三处会直接影响验收：

1. **CSRF 续期链路断裂**：长会话下写操作全部失败，且现有“重试一次”无法恢复；
2. **五档数据范围没有在前端落地**：`department` 档在类型、常量、角色页三处缺失，部门经理会被误显示/误配置；
3. **成员数据仍是演示花名册**：真实账号不可选，跨部门建项目可绕开 `DEPARTMENT_FORBIDDEN` 并落在外部门。

在此基础上，列表/看板的“部门口径不一致、视图切换错误空态、风险计数不同步、批量部分失败不刷新”会持续制造数据可信度问题；菜单的快照授权与排序契约、折叠菜单焦点、登录页风格与对比度则需要在进入 P1 前一并处理。

### 优先修的 3 项

1. **B1**：服务端在会话续期时同步续 `pms_csrf`（`/api/auth/me` 或 `touchSession`），前端只在拿到新令牌时重试，`CSRF_FAILED` 明确提示并引导重新登录。
2. **B2**：`DataScope`/`DATA_SCOPE_OPTIONS` 补齐 `department` 档并删除 `ProjectDataScope` 双真值，角色页正确显示与保存“本部门”。
3. **B3**：以 `systemUsers` 生成只读成员目录替换 `MEMBERS`，选择器按可见部门过滤，创建接口显式带 `departmentId` 并强制校验。

修完以上三项后，建议按 I2 → I3 → I4 → I5 的顺序收敛列表/看板口径与三态，再处理 I7/I8/I9/I13 的可访问性与风格问题。

---

## 5. 评审边界

- 未运行浏览器走查与自动化测试；未验证真实账号、跨部门数据与 8 小时长会话，B1/B3 结论基于服务端代码路径推导（`server/auth.js`、`server/index.js`、`server/data-scope.js`）。
- 未评审 MCP 令牌、审计表、迁移脚本与后端 SQL 细节；仅在“前端契约依赖”处引用服务端实现。
- 未修改任何代码；评审工作区为临时克隆，团队仓库与交付工作区保持干净。
