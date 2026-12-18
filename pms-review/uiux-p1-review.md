# P1b 第五批 UI/UX 复核报告

- 复核时间：2026-12-16
- 复核范围：4 条 UI/UX 阻塞 + 6 条重要项（用户、角色、菜单、审批流、令牌五个系统页）
- 代码基线：工作区当前改动（未提交），`npm run build` 通过，`npm test` 33 通过 / 0 失败 / 2 跳过
- 复核方式：代码走查 + Chrome DevTools 真机交互（1440×980 / 820×980）+ 接口响应核对

## 一、四条阻塞

### B1 保存后整页重挂载

| 项目 | 内容 |
| --- | --- |
| 修复前 | 各页保存后调用 `refresh()`，递增 `SessionProvider.version`，触发会话重新拉取并把 `status` 置为 `loading`；[App.tsx](file:///workspace/pms-7t21qdxu/src/App.tsx#L114-L118) 的 loading 门禁卸载整棵业务树，侧栏重建，页面筛选、搜索、页码、滚动全部丢失 |
| 修复后 | 新增 `refreshSoft()`：[session.tsx](file:///workspace/pms-7t21qdxu/src/lib/session.tsx#L177-L192) 只更新 `user/session/members`，不进入 loading、不递增 version；用户、角色、菜单、审批流保存后统一调用软刷新，`refresh()` 仅保留给确实需要整页重建的场景 |
| 验证 | 用户页搜索“陈”并保存角色变更：保存前后搜索值均为“陈”、行数均为 1，侧栏 DOM 探针属性保留；再次用“启用”页签 + 滚动 260px 保存部门变更：保存后滚动仍为 260、12 行、页签未丢、侧栏未重建 |

证据：[users-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/users-1440.png)

### B2 最后管理员改为服务端全量判定

| 项目 | 内容 |
| --- | --- |
| 修复前 | 前端用当前筛选结果 `users` 统计管理员数量，筛选/搜索后管理员被过滤掉时 `lastAdminId` 变为空，保护状态与“最后管理员”提示随筛选漂移 |
| 修复后 | [system-admin.js](file:///workspace/pms-7t21qdxu/server/system-admin.js#L355-L390) 由 `lastAdminIdOf()` 基于全量启用账号计算，`userItem(row, lastAdminId)` 为每条记录下发 `lastAdmin`；列表、创建、详情、改角色、启停、离职交接响应均带该标记，前端只读 `user.lastAdmin` |
| 验证（接口） | 全量列表 `total=13`，`admin.lastAdmin=true`；按“陈晨”筛选 `total=1`，`陈晨.lastAdmin=false`；按“林一/ admin”筛选仍为 `true`。筛选不再影响判断 |

### B3 一次性明文弹窗与复制兜底

| 项目 | 内容 |
| --- | --- |
| 修复前 | 临时密码/令牌明文弹窗可被遮罩、Esc、右上角关闭；复制直接 `navigator.clipboard.writeText` 后无论成败都提示“已复制” |
| 修复后 | [ui.tsx](file:///workspace/pms-7t21qdxu/src/components/ui.tsx#L413-L455) 新增 `dismissible`，`false` 时拦截 Esc、遮罩点击、外部交互并隐藏关闭按钮；令牌明文与临时密码弹窗均设为 `dismissible={false}`。复制统一走 [clipboard.ts](file:///workspace/pms-7t21qdxu/src/lib/clipboard.ts#L1-L38)：Clipboard API 失败回退 `execCommand`，仍失败返回 `false`，[Tokens.tsx](file:///workspace/pms-7t21qdxu/src/pages/Tokens.tsx#L345-L384) 与 [Users.tsx](file:///workspace/pms-7t21qdxu/src/pages/Users.tsx#L598-L635) 在失败时选中明文并提示手动 Ctrl/Cmd+C |
| 验证 | 签发令牌后派发 Esc + 遮罩 pointerdown/click：`modalStillOpen=true`；禁用 Clipboard 且 `execCommand=false`：选中文本以 `pms_` 开头、错误提示“复制不可用，已选中令牌…”，未出现“已复制”；桩成功写入剪贴板时才出现“令牌已复制” |

证据：[tokens-plaintext-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/tokens-plaintext-1440.png)

### B4 统一 `useUnsavedGuard` + `DirtyBar`

| 项目 | 内容 |
| --- | --- |
| 修复前 | 只有用户页有零散 `beforeunload`；侧栏是普通链接，点侧栏直接离开；脏态条各页样式、文案、位置不一致，用户页同时存在页内提示条与底部悬浮条 |
| 修复后 | 新增 [useUnsavedGuard.tsx](file:///workspace/pms-7t21qdxu/src/hooks/useUnsavedGuard.tsx#L10-L83)：捕获阶段拦截站内 `a[href]` 与 `beforeunload`，确认后导航；`useGuardedClose` 用于弹窗级脏态。`DirtyBar` 统一计数、保存、撤销与提示。覆盖：用户（`useUnsavedGuard` + `DirtyBar`）、角色（`useUnsavedGuard`）、菜单（排序草稿 + 表单 `useGuardedClose`）、审批流（`useUnsavedGuard` + `DirtyBar`）、令牌（签发表单 `useGuardedClose`） |
| 验证 | 角色页改权限后点侧栏“用户管理”：路径仍为 `/system/roles`，弹出“放弃未保存的修改？”；用户页改部门后点侧栏同样拦截；菜单页下移后侧栏顺序不变且出现单一脏态条；令牌签发表单输入名称后按 Esc 弹确认框且原弹窗不关闭 |

证据：[roles-guard-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/roles-guard-1440.png)、[users-guard-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/users-guard-1440.png)、[menus-dirty-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/menus-dirty-1440.png)

## 二、重要项（6 条）

| # | 项目 | 修复前 | 修复后与证据 |
| --- | --- | --- | --- |
| 1 | 权限矩阵默认折叠 + 真实 diff | 默认全部展开，长列表淹没页面；头部只有“已选 N”，无法看出改了哪些 | [system-ui.tsx](file:///workspace/pms-7t21qdxu/src/components/system-ui.tsx#L137-L265) 改为默认全部折叠，角色页传入 `baseline=已保存权限`；头部显示“变更 +N / −M”，每组显示 `+N / −M`。实测初始 0 个权限按钮，展开后 2 个；改 1 项后显示“变更 +0 / −1”。证据：[roles-dirty-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/roles-dirty-1440.png) |
| 2 | 补齐页面指标行 | 用户页缺少指标行，与其他业务页模板不一致 | [Users.tsx](file:///workspace/pms-7t21qdxu/src/pages/Users.tsx#L228-L245) 新增“全部账号 / 启用 / 停用 / 本月新增”四张指标卡；[system-admin.js](file:///workspace/pms-7t21qdxu/server/system-admin.js#L874-L895) 列表响应新增 `counts`（排除服务账号）。截图见用户页；角色、菜单、流程、令牌页原有页头统计继续保留 |
| 3 | 去掉双份脏态条 | 用户页同时有工作表头提示条与底部 sticky 条，计数/操作重复 | 删除两处旧条，统一为一个 `DirtyBar`；角色、菜单、流程页也只保留统一条。证据：[menus-dirty-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/menus-dirty-1440.png) 仅一条“1 项未保存” |
| 4 | 820 宽用户表操作列可见 | 表格最小宽 860，820 视口下右侧操作列被挤出，需横向滚动才能编辑/更多 | [Users.tsx](file:///workspace/pms-7t21qdxu/src/pages/Users.tsx#L325-L335) 用户表最小宽降到 700，数据范围/最近活跃在 ≤900px 隐藏，状态列 `whitespace-nowrap`；820 截图可见“编辑 / 更多”完整操作列。证据：[users-820.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/users-820.png) |
| 5 | 删除流程节点确认 | 点垃圾桶立即删除，误触无法恢复 | [Flows.tsx](file:///workspace/pms-7t21qdxu/src/pages/Flows.tsx#L428-L432) 改为打开确认框，[L459-L484](file:///workspace/pms-7t21qdxu/src/pages/Flows.tsx#L459-L484) 说明“新发起不再经过该节点，在途按快照保留”；实测删除前后节点数均为 3，取消不落库。证据：[flows-delete-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/flows-delete-1440.png) |
| 6 | 令牌 scope 显示中文标签 | 列表直接显示 `project:read` 等英文键 | [Tokens.tsx](file:///workspace/pms-7t21qdxu/src/pages/Tokens.tsx#L91-L96) 用 `tokenScopes` 生成 key→label 映射并传入表格，[L438-L443](file:///workspace/pms-7t21qdxu/src/pages/Tokens.tsx#L438-L443) 显示“项目只读”等中文，`title` 保留原始 key。证据：[tokens-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/tokens-1440.png) |

## 三、五个页面 1440 / 820 截图

| 页面 | 1440 | 820 |
| --- | --- | --- |
| 用户管理 | [users-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/users-1440.png) | [users-820.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/users-820.png) |
| 角色设置 | [roles-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/roles-1440.png) | [roles-820.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/roles-820.png) |
| 菜单管理 | [menus-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/menus-1440.png) | [menus-820.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/menus-820.png) |
| 审批流设置 | [flows-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/flows-1440.png) | [flows-820.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/flows-820.png) |
| API 令牌 | [tokens-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/tokens-1440.png) | [tokens-820.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/tokens-820.png) |

补充证据：角色矩阵 diff [roles-dirty-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/roles-dirty-1440.png)、菜单/角色/用户脏态、用户离开拦截 [users-guard-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/users-guard-1440.png)、令牌明文兜底 [tokens-plaintext-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/tokens-plaintext-1440.png)、令牌表单拦截 [tokens-guard-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/tokens-guard-1440.png)、流程删除确认 [flows-delete-1440.png](computer:///workspace/pms-7t21qdxu/docs/p1b5-shots/flows-delete-1440.png)。

## 四、复核结论与遗留

- 4 条阻塞全部关闭；6 条重要项全部落地，截图与交互记录一致。
- 1440 与 820 两档均无横向错位、无操作列丢失；820 下侧栏收为顶部菜单，表格按优先级隐藏次要列。
- 验证环境剪贴板 API 被浏览器权限禁用，兜底路径实测通过；成功提示路径通过桩写入剪贴板验证，代码只在 `copyText` 返回 `true` 时提示“已复制”。
- 验收过程签发的临时令牌均已吊销，保留吊销审计记录；测试中改动的角色/部门已还原。
- 未纳入本批：P1b 之外的页面指标行扩展、P2 里程碑与验收相关交互。
