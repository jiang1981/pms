# P1b 第五批系统测试复核报告（D1–D7 + 迁移 fixture）

- 复核时间：2026-12-16
- 范围：D1–D7 七项缺陷、历史在途数据迁移 fixture（SY-39、AE-29/30/32 复测数据）、既有 4 条 UI/UX 阻塞回归
- 环境：Node 22.23.4、SQLite（node:sqlite / node-sqlite3-wasm）、测试临时数据目录、测试端口 3401
- 结论：D1–D7 全部修复并通过自动化复跑；历史在途 fixture 可重复投影；`npm run build`、`npm test` 通过；4 条 UI 阻塞回归通过

## 一、构建与测试

```text
$ npm run build
> tsc --noEmit && vite build
✓ built in 6.94s

$ npm test
# tests 35
# pass 33
# fail 0
# cancelled 0
# skipped 2
# duration_ms 13150.121898
```

跳过的 2 条为既定未进入本批的契约：`5. 验收流程`（SKIP P2 里程碑与验收契约落地后补齐）、`6. 周报生成与确认`（SKIP P3 周报契约落地后补齐）。其余 33 条全部通过。

## 二、D1–D7 修复明细

| 编号 | 缺陷 | 根因 | 修复 | 复跑结果 |
| --- | --- | --- | --- | --- |
| D1 | 历史软件发布评审实例 `snapshot={}` 继续审批 500 | 旧投影实例快照为空，`snapshotSteps()` 返回空数组，节点定义取不到；后续激活节点把 `undefined` 写入 SQL 参数 | 三层修复：① [approval-legacy.js](file:///workspace/pms-7t21qdxu/server/approval-legacy.js#L499-L532) 投影时用当前流程定义生成快照，更新/新建实例都回填，已有快照不覆盖（[L541-L590](file:///workspace/pms-7t21qdxu/server/approval-legacy.js#L541-L590)）；② [approval-service.js](file:///workspace/pms-7t21qdxu/server/approval-service.js#L1510-L1515) 快照为空时回退当前流程步骤；③ [L1398-L1403](file:///workspace/pms-7t21qdxu/server/approval-service.js#L1398-L1403) 激活节点前防御空节点 | `D1` 通过：迁移回填快照含 `d1a`；手工改回 `'{}'` 后详情 200、审批 200、实例 `approved` |
| D2 | 任务指派使用静态 `MEMBERS`，新建账号无法指派 | [domain.js](file:///workspace/pms-7t21qdxu/server/domain.js#L98-L110) 的成员校验读死静态名单 | 新增 `setMemberNameSource()`，[index.js](file:///workspace/pms-7t21qdxu/server/index.js#L288-L296) 启动时注入“启用且非服务账号”的 `systemUsers` 名单，与 `/api/members` 同源 | `D2` 通过：新账号“新指派甲”创建任务 201；不存在的成员返回 400“不是有效成员” |
| D3 | 首登改密期 `/api/session` 返回 403 | 强制改密中间件只放行 me/改密/登出，没有放行会话摘要接口 | [auth.js](file:///workspace/pms-7t21qdxu/server/auth.js#L35) 的 `PASSWORD_PATHS` 加入 `/api/session` | `D3` 通过：改密期登录后 `/api/session` 200，`user.mustChangePassword=true` |
| D4 | 令牌过期/吊销/停用统一 `UNAUTHENTICATED`；停用登录不符合契约 | [mcp-auth.js](file:///workspace/pms-7t21qdxu/server/mcp-auth.js#L285-L292) 统一返回 `null`，鉴权层只能给一个错误码 | 令牌解析返回 `TOKEN_INVALID / TOKEN_REVOKED / TOKEN_EXPIRED / TOKEN_USER_DISABLED`；[auth.js](file:///workspace/pms-7t21qdxu/server/auth.js#L511-L525) 映射为 401 契约错误码；停用账号登录改为 403 `ACCOUNT_DISABLED`（[L387-L393](file:///workspace/pms-7t21qdxu/server/auth.js#L387-L393)） | `D4` 通过：过期 401 `TOKEN_EXPIRED`、吊销 401 `TOKEN_REVOKED`、停用登录 403 `ACCOUNT_DISABLED` |
| D5 | 首次启动产生 0 表空备份 | 迁移前无条件复制 `pms.db`，全新库此时没有业务表 | [db.js](file:///workspace/pms-7t21qdxu/server/db.js#L3106-L3130) 新增 `databaseHasUserTables()` 与受控的 `backupExistingDatabase()`，所有迁移备份改走该入口；[L3163-L3172](file:///workspace/pms-7t21qdxu/server/db.js#L3163-L3172) 全量迁移前同样跳过空库 | `D5` 通过：全新数据目录启动后 `backups/` 无 `.db` 文件；若存在备份，断言其 >4096 字节且包含业务表 |
| D6 | 收件箱条目缺少 `instanceId` | 条目只透出 `id` | [approval-service.js](file:///workspace/pms-7t21qdxu/server/approval-service.js#L2257-L2264) 每条收件箱项显式补充 `instanceId`，保留 `id` 兼容 | `D6` 通过：交接后新负责人的待办项 `instanceId` 等于实例 id |
| D7 | 转办来源被标为 `delegated`/旧来源，待办被排除 | 转办插入评审人时未写 `transferred`；收件箱旧条件排除 `transferred` 行 | [approval-service.js](file:///workspace/pms-7t21qdxu/server/approval-service.js#L2026-L2033) 转办写 `source='transferred'`；收件箱移除排除条件；[system-admin.js](file:///workspace/pms-7t21qdxu/server/system-admin.js#L725-L730) 离职交接同步写 `transferred` | `D7` 通过：交接后评审人行 `source='transferred'`，新负责人收件箱可见并可审批 |
| 附 | 历史需求/变更/验收在途数据无法复测 | 缺少可重复的迁移 fixture | [test/p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1653-L1694) 增加 `D8`：插入 `requirementChanges + requirementChangeNodes`、`projectChanges + projectChangeNodes`、`taskAcceptances` 在途数据，重启迁移后校验三类旧表均投影为 `running` 实例且带 `snapshot.steps` | `D8` 通过；覆盖 SY-39、AE-29/30/32 对应的历史需求、需求变更、项目变更、任务验收在途数据 |

## 三、复跑清单与断言位置

| 用例 | 测试位置 | 关键断言 | 结果 |
| --- | --- | --- | --- |
| D1 历史实例空快照继续审批 | [p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1482-L1531) | 迁移回填快照；`{}` 快照下详情 200、审批 200、终态 `approved` | 通过 |
| D2 新账号可指派 | [p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1533-L1558) | 新账号任务 201；无效成员 400 | 通过 |
| D3 首登会话 200 | [p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1560-L1575) | `/api/session` 200 且 `mustChangePassword=true` | 通过 |
| D4 令牌错误码 / 停用登录 | [p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1577-L1616) | `TOKEN_EXPIRED`、`TOKEN_REVOKED`、`ACCOUNT_DISABLED` | 通过 |
| D5 空备份 | [p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1618-L1651) | 新目录 `backups/` 不存在 0 表空备份 | 通过 |
| D6 收件箱 `instanceId` | [p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1422-L1428) | `handoverItem.instanceId === instanceId` | 通过 |
| D7 转办来源 | [p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1404-L1418) | 交接评审人 `source='transferred'` | 通过 |
| D8 历史在途 fixture | [p1.test.mjs](file:///workspace/pms-7t21qdxu/test/p1.test.mjs#L1653-L1694) | 三类旧表投影 `running` 且快照含 `steps` | 通过 |

## 四、4 条 UI/UX 阻塞回归

| 阻塞 | 复跑方式 | 结果 |
| --- | --- | --- |
| 保存后整页重挂载 | 用户页带搜索/页签/滚动 260px 保存角色与部门变更 | 通过：搜索、12 行、滚动 260、侧栏 DOM 探针均保留 |
| 最后管理员服务端判定 | 全量、单行筛选、管理员筛选三次接口对比 | 通过：全量为 true，非管理员筛选行为 false，管理员筛选仍为 true |
| 一次性明文不可关闭 + 复制兜底 | 签发令牌后派发 Esc/遮罩；禁用剪贴板与 `execCommand`；桩成功写入 | 通过：弹窗不关闭；失败选中明文并报错；成功才提示“已复制” |
| 统一未保存拦截 | 角色/用户/菜单/令牌四处制造脏态后离开或关闭 | 通过：均出现统一确认框，取消后停留，放弃后离开 |

逐条前后对比与截图见 [uiux-p1-review.md](computer:///workspace/pms-7t21qdxu/pms-review/uiux-p1-review.md)。

## 五、遗留与说明

- 本批未进入 P2/P3：验收流程与周报生成仍为既定 SKIP，不计入失败。
- 验证期间签发的临时令牌均已吊销，测试中修改的角色/部门已还原；保留吊销与审计记录便于追溯。
- 构建仅出现既有的 chunk >500kB 提示，无 TypeScript 错误。
- D1 的修复同时覆盖“历史迁移回填”和“运行时防御”，即使遇到未被迁移覆盖的空快照实例也不会再 500。
