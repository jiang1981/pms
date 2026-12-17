# PMS P5 整体验收评审（P5a 制品/发布 + P5b 设备/灰度 + P5 前端）

> 评审日期：2026-12-17　范围：P5a → P5b → P5 前端（P5fe）
> 材料：`pms-p3-p5-full.patch`（82 文件，SHA-256 `d027fca7…e76f54c` 实测一致，已含前端）；`pms-p5fe.patch`（18 文件，SHA-256 `5987c070…14ee056` 实测一致，内容为全量补丁的子集，重复应用会冲突，属正常）
> 结论：**P5 可交付**。0 阻塞、0 重要、5 次要；前端与 P5a/P5b 接口契约一致，未发现绕过审批/门禁/上限的入口；P5c 剩余项均不阻断交付。
> 验证：`ccc5519 + 全量补丁`（82/82）→ `npx tsc --noEmit` 0 错、`npm run build` 成功、`npm test` **147 / 146 pass / 1 skip / 0 fail**；P5a/P5b 动态结论沿用前两轮（补丁 SHA 与代码均未变）。

---

## 1. 前端按契约落地

| 项 | 结论 | 证据 |
| --- | --- | --- |
| 页面与路由 | **通过** | `src/App.tsx:207-221` 注册 `software`、`software/:id`、`upgrade-releases`、`upgrade-releases/:id`、`upgrade-devices`、`upgrade-coverage`；页面 `UpgradeReleases 325`、`UpgradeReleaseDetail 702`、`UpgradeDevices 1017`、`UpgradeCoverage 340`、`ArtifactDrawer 344`、`ReleaseFormDrawer 266` |
| 门禁展示 | **通过** | 详情页渲染 `gatePreview`：项目/close-check/制品/错误 `upgrade-gate-list`（`UpgradeReleaseDetail.tsx:335-420`）；提交前服务端复核，覆盖接口无法绕过 |
| 审批冻结 | **通过** | 仅 `draft/rejected/withdrawn` 可编辑（`:104,215`）；已批准显示“通道、平台、制品与灰度上限冻结”（`:442`）；提交后 `PATCH` 由后端 409 兜底 |
| 灰度上限 | **通过（后端二次兜底）** | 滑杆 `max=approvedMaxPercent`、预设 5/25/50/100 超出即禁用（`:502-514`）；“只增不减、不能超过审批上限”提示（`:530`）；后端 `ROLLOUT_EXCEEDS_APPROVED` 仍为最终防线 |
| 设备令牌 | **通过** | 预注册后弹窗“enrollment token（仅显示一次）”（`UpgradeDevices.tsx:431`），不在本地持久化；吊销弹窗带原因（`:140-147`）；列表只显示前缀 |
| 覆盖口径 | **通过** | 页面文案“分母只保留在线且未 stale 的合格设备”，离线/stale 卡标注“不计入分母”（`UpgradeCoverage.tsx:64,138-139,160`）；与 `/coverage` 的 `eligible/offline/stale` 一致 |
| 权限 | **通过** | 设备写操作 `can('upgrade:device')`、发布操作 `can('upgrade:release')`、回滚 `can('upgrade:rollback')`、制品 `can('upgrade:artifact')`；override 复选框仅 `gate.override.allowed`（服务端计算）时出现 |
| 开关 | **通过** | `server/menus.js:127-129`：`upgrade` 关隐藏全部升级菜单，`release` 关再隐藏发布/覆盖；与 `PMS_P5_*` 一致，接口 404 兜底 |

---

## 2. 前后端契约一致性 / 绕过检查

- 前端 API 客户端（`src/lib/api.ts:1274-1359`）逐一对应 P5a/P5b 路由：releases CRUD/submit/deploy/rollout/pause/resume/rollback/withdraw、artifacts verify/delete、devices CRUD/enrollment-token/revoke、groups、coverage；类型在 `src/lib/upgrade-types.ts`。
- **未发现绕过入口**：部署按钮仅在 `status === 'approved'` 出现（`:227`），放量仅在 `deploying/paused`；`submit` 无法跳过审批直接 `deploy`；`rollout` 输入受上限约束且后端复核；override 只能由服务端判定“仅剩审批在途”时开放；设备令牌只能经 enrollment 换取，前端无注入 token 的入口。
- 发现 1 处文案不一致（次要）：回滚确认文案写“需要重新走审批”（`:185`），而 P5a 对“曾审批通过”的目标是直达部署（D7），仅目标未审批时才需审批。
- 发布表单（`ReleaseFormDrawer`）未做门禁预检，需先建草稿再在详情页提交时看到 409；后端安全，属交互体验（次要）。

---

## 3. P5c 剩余范围：是否阻断交付

| 项 | 阻断 P5 交付？ | 说明 |
| --- | --- | --- |
| 设备追踪（详情/事件/最近部署） | 否 | C3 已有列表/详情/事件；巡检视图留 P5c |
| 回滚执行（设备端回滚/自动回滚） | 否 | 发布级回滚已可用（生成新发布 + 指针回退）；设备端执行留 P5c |
| 巡检 | 否 | 未实现，不属 P5 前端验收 |
| NAS 恢复 | 否 | 制品缺失时下载 409 `ARTIFACT_INTEGRITY_FAILED` 并提示恢复，可人工处理 |
| 保留期清理（180 天） | 否（建议 P5c 首项） | 现仅软删 + 硬删保护，长期运行磁盘只增不减；运营可控 |
| 已完成发布对离线设备的补发 | 否 | D12 允许离线不阻断；设备在下一次发布升级，覆盖页已单列离线 |
| ETag 304 协商 | 否 | ETag/sha 已用于校验，重复下载多耗带宽 |
| 错误码口径（开关 401/403 vs 404、非数字 ID 401） | 否 | 不影响安全与主流程 |

**P5c 最小收尾清单**
1. 保留期清理任务（按 `artifactRetentionDays` 清理软删制品与失效部署记录，先 dry-run + 审计）。
2. 离线设备补发：设备恢复在线且指针为 `completed` 时，允许 check 返回该版本（或“待补发”队列）。
3. result `success` 增加 `currentVersion == toVersion` 校验（S2，防未安装计入覆盖）。
4. 错误码统一：`PMS_P5_UPGRADE=0` 设备侧统一 404；非数字部署 ID 404；`DEVICE_TOKENS=0` 专用码。
5. 回滚文案修正；发布表单接入门禁预检。
6. 设备端回滚执行与巡检（契约 P5c 正题）。

---

## 4. 回归与整体可交付性

- 构建：`tsc --noEmit` 0 错；`npm run build` 成功（仅既有 >500KB chunk 警告）。
- 测试：147 项 / 146 通过 / 1 跳过 / 0 失败，覆盖 P1–P5（含 P2 UI 3 项、P3 周报、P4 工作台、P5 27 项）。前两轮动态结论（P5a 制品/发布/门禁/回滚、P5b 设备/令牌/灰度/自动暂停/自动完成/开关/迁移/回滚脚本）在相同代码上成立，本轮补丁未改后端逻辑（仅前端 + 菜单/类型）。
- P1–P4 无回归：测试全绿，菜单按 P3/P4/P5 开关分层隐藏，既有页面路由未变。

**结论：P5 可交付。** 上述 P5c 清单为收尾项，不构成交付阻断。
