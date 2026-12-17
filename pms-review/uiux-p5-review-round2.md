# P5 前端评审复验报告（Round 2）

- 复验时间：2026-12-17
- 补丁：
  - 全量 `pms-p3-p5-full.patch`，85 文件，SHA-256 `d62f9af4032c5e1919588fabe6e0f5a627d8c3ca5e5e4136db817e6d80b72c20`（SHA 已核对）。
  - 前端增量 `pms-p5fe.patch`，19 文件，SHA-256 `2b54e6e5b8c6a0ec2e239786fa85f618ffc4d09112e4f2b21167563c7df347fb`；在当前 P5a+P5b 工作区 `git apply` 成功。
- 构建/测试：`npm run build` 通过；`npm test` 152 项 / 151 通过 / 1 跳过 / 0 失败。
- 环境：Chrome 1440×960、390×844；P5 测试夹具库（18 发布、14 设备、7 制品）；`p5-flags.json` 临时切换后已删除。
- 源码未修改。

## 一、结论：需修复

| 级别 | 数量 | 摘要 |
| --- | --- | --- |
| 阻塞 | 0 | 放量、审批、能力原因、四类开关、脏态、错误文案、枚举、三项次要均已修复 |
| 重要 | 1 | `PMS_P5_RANGE` 语义用错：该开关是“下载忽略 Range”，却用来隐藏灰度连续滑块 |
| 次要 | 2 | 两个抽屉 footer“关闭/取消”绕过脏态确认；门禁错误仍含 `in_progress` |

放量从 70%→80% 成功、失败不再显示假值；暂停/撤回原因必填；待审批显示当前节点与审批人；暂停态/完成态按钮按 capabilities 禁用并给原因；ROLLBACK/DEVICE_TOKENS/RELEASE 开关已收敛。唯一重要问题是 RANGE 开关映射错误，需修复后交付。

## 二、重要（1 项）

### I1 `PMS_P5_RANGE` 被错误用于隐藏灰度连续滑块

- 实测 `PMS_P5_RANGE=0` 后，发布详情隐藏连续滑块，并显示“连续滑块已关闭（PMS_P5_RANGE=0），仅支持预设值”。证据：[RANGE 关闭](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/09-range-off.png)
- 但契约明确 `PMS_P5_RANGE=0` 的语义是“下载忽略 Range，返回全文件”（[pms-p5-contract.md L814](file:///workspace/pms-25mpraj5/docs/pms-p5-contract.md#L814)），与灰度滑块无关。
- 前端把 `features.upgradeRange` 绑定到滑块（[UpgradeReleaseDetail.tsx L111-L114](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L111-L114)、[L544-L555](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L544-L555)）。
- 影响：运维为兼容下载代理关闭 Range 时，会连带失去 1% 粒度的灰度调节能力，且页面提示的原因不真实。
- 建议：移除滑块对 `PMS_P5_RANGE` 的依赖；如需提示，应在制品下载处显示“当前为全文件下载（未启用 Range）”，而不是改动发布详情。

## 三、次要（2 项）

### M1 两个抽屉 footer 的“关闭/取消”绕过脏态确认

- 脏态检测本身已覆盖：制品抽屉选择文件后按 Esc 会弹“放弃未上传的制品？”；发布抽屉只改初始灰度后按 Esc 会弹“放弃未保存的发布单？”。证据：[制品脏态确认](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/13-artifact-dirty-escape.png)
- 但 footer 主按钮直接调用 `close()`，不经过 `onBeforeClose`：制品“关闭”与发布“取消”会立即关闭，实测 `drawer 0 / confirm 0`。证据：[ArtifactDrawer.tsx L193-L197](file:///workspace/pms-25mpraj5/src/components/upgrade/ArtifactDrawer.tsx#L193-L197)、[ReleaseFormDrawer.tsx L197-L199](file:///workspace/pms-25mpraj5/src/components/upgrade/ReleaseFormDrawer.tsx#L197-L199)
- 建议：footer 关闭/取消改为调用 `requestClose`，或把按钮文案明确为“放弃并关闭”，保持所有退出路径一致。

### M2 门禁错误仍显示 `in_progress`

- 详情门禁行仍出现“项目状态为「in_progress」，未完成不能发布”；其余审批、发布、制品、设备枚举均已中文化。证据：[待审批详情](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/03-approval-node.png)
- 该文案来自后端门禁错误字符串，前端仅原样展示；建议后端返回中文状态或前端对错误详情做枚举替换。

## 四、复验通过项

### 1. 放量

- 70%→80% 成功，toast“灰度比例已调整为 80%”，页面比例与后端一致。证据：[放量成功](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/01-rollout-success.png)
- 强制接口失败时，页面保持 80%，不显示未生效的 90%，并提示“请求失败，请稍后重试”。证据：[放量失败不回写](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/02-rollout-fail-no-fake.png)
- 请求体已改为 `percent`（[UpgradeReleaseDetail.tsx L160-L163](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L160-L163)）。

### 2. 暂停/撤回与审批流

- 暂停弹窗标注“暂停原因（必填，至少 2 个字）”，空原因时“暂停灰度”禁用；撤回同样提示并禁用“撤回发布”。
- 待审批详情显示“审批中 · 有效期至 —”“审批状态 · 审批中 · 当前节点「质量评审」 · 审批人 …”“审批实例 · #4 · 发起人 林一”，不再出现“尚未发起”。证据：[审批节点](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/03-approval-node.png)

### 3. 能力原因

- 暂停态：连续滑块 `disabled`，“应用灰度比例”禁用，title 为“暂停中不能放量，请先恢复灰度”。证据：[暂停态禁用](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/05-paused-disabled.png)
- 已完成：回滚按钮保留但禁用，title 为“已完成的发布不能回滚；如需降级请在部署中的发布上操作”。证据：[完成态回滚禁用](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/06-completed-rollback.png)
- 暂停/撤回确认按钮在原因不足 2 字时禁用（[UpgradeReleaseDetail.tsx L651-L662](file:///workspace/pms-25mpraj5/src/pages/UpgradeReleaseDetail.tsx#L651-L662)）。

### 4. 开关

- `PMS_P5_ROLLBACK=0`：回滚按钮 0 个。证据：[回滚关闭](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/07-rollback-off.png)
- `PMS_P5_DEVICE_TOKENS=0`：预注册 0 个、重签 0 个，页面出现令牌关闭提示。证据：[令牌关闭](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/08-tokens-off.png)
- `PMS_P5_RELEASE=0`：详情写操作按钮 0 个，仅保留提示与只读信息。证据：[发布关闭详情](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/10-release-off-detail.png)
- `PMS_P5_RANGE=0` 动作虽隐藏，但语义问题见 I1。

### 5. 脏态、错误态、枚举

- 脏态检测覆盖文件、签名、平台/类型、通道、策略、初始比例；Esc/遮罩会弹确认（footer 问题见 M1）。
- 发布列表接口失败显示“网络异常，请检查连接后重试”，无 `Failed to fetch`。证据：[错误态中文](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/12-error-cn.png)
- 列表审批列已显示“审批中/已批准/已撤回”；制品状态/签名模式、设备事件与令牌类型均已中文化；仅门禁错误残留 `in_progress`（M2）。证据：[列表本地化](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/11-releases-localized.png)

### 6. 三项次要

- 只读制品抽屉不再显示“上传新制品”空卡（`upload card false`），仅保留配额与下载列表。证据：[只读制品](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/15-artifact-readonly-r2.png)
- 390 发布/设备表格操作列 `position: sticky; right: 0`，并显示“表格可左右滑动，操作列固定在右侧”；实测滚动容器 640/358，页面无横向溢出。证据：[390 表格吸附](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/17-releases-390-table.png)
- 发布统计卡补齐“已完成 4 / 已回滚 1”，共 8 个状态；390 下 2 列排列。证据：[状态卡](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/16-releases-390-sticky.png)

## 五、证据截图

- [放量成功](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/01-rollout-success.png)
- [放量失败不回写](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/02-rollout-fail-no-fake.png)
- [审批节点](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/03-approval-node.png)
- [暂停原因必填](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/04-pause-required.png)
- [暂停态禁用](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/05-paused-disabled.png)
- [完成态回滚禁用](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/06-completed-rollback.png)
- [回滚开关关闭](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/07-rollback-off.png)
- [令牌开关关闭](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/08-tokens-off.png)
- [RANGE 关闭](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/09-range-off.png)
- [发布关闭详情](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/10-release-off-detail.png)
- [列表本地化](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/11-releases-localized.png)
- [错误态中文](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/12-error-cn.png)
- [制品脏态确认](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/13-artifact-dirty-escape.png)
- [只读制品](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/15-artifact-readonly-r2.png)
- [390 状态卡](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/16-releases-390-sticky.png)
- [390 操作列吸附](computer:///workspace/pms-25mpraj5/docs/p5r2-uiux-shots/17-releases-390-table.png)

## 六、环境与数据说明

- 工作区基于 P5a+P5b，应用 `pms-p5fe.patch` 19 文件修复增量；全量补丁 SHA 已核对。
- 为复验重新生成 P5 测试夹具库；将软件 7 负责人临时改为周扬以验证只读制品；放量 `UR-2026-012` 从 70% 调至 80%。
- `data/p5-flags.json` 已删除；源码未改。
