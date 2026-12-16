# PMS 管理者识别与权限模型建议

> 目标：把「管理者」拆成组织、系统、项目三类，用关系与范围识别，而不是一个 `isManager` 布尔。本轮不改代码。

---

## 1. 结论先行

- **一个 `isManager` 无法表达管理边界**：部门负责人、系统管理员、项目负责人的权限来源、生命周期和失效方式完全不同。
- 推荐模型：**RBAC（岗位权限）+ 关系授权（组织/项目）+ 数据范围（Scope）** 三层组合。
  - 组织管理者：`departments.managerId` / `departmentManagers` 关系识别，权限是「本部门只读 + 流程角色」。
  - 系统管理者：RBAC 的 `system:*` 权限识别，负责账号、角色、菜单、审批流。
  - 项目管理者：`projectMembers.role` 关系识别，权限只在该项目内生效。
- **岗位名称不等于权限**：现有「项目经理 / 室主任 / 部门总经理」是 `teamMembers.position` 文本，不能直接映射权限。
- **审批人来自流程节点角色**，不来自「管理者」身份；部门负责人只有被流程选为节点候选人时才审批。
- 一人可多角色：权限取并集，数据范围取并集，但**项目关系只授予单项目访问，不扩大全局范围**。

---

## 2. 三类管理者：识别、权限、边界

| 类型 | 如何识别 | 权限来源 | 数据范围 | 不应默认拥有 |
| --- | --- | --- | --- | --- |
| **组织管理者**（部门负责人/科室主任） | `departments.managerId` 或 `departmentManagers(departmentId,userId,isPrimary)`；不是角色名 | 基础岗位角色（如 `deptManager`，P0b 暂沿用 `teamManager`）+ 部门范围 + 流程节点候选 | `department` 或 `departmentAndSub`：本部门（及下级）项目的只读；P3 再扩到日报/周报 | 非自己项目的写权限、任务验收、系统配置、跨部门全量数据 |
| **系统管理者**（系统管理员/业务管理员） | RBAC 角色含 `system:user / system:role / system:menu / system:flow` 等 | 全局权限码；建议拆 `systemAdmin` 与 `superAdmin` | 默认 `self` 或 `department`；`superAdmin` 才 `all` | 默认不应自动获得项目验收/审批权；系统管理 ≠ 业务决策 |
| **项目管理者**（项目负责人/项目经理/测试负责人） | `projectMembers(projectId,userId,role)`；`role in (owner,manager,test_lead)`；`projects.owner` 同步 owner 行 | 项目级能力：拆任务、分派、验收、管理成员、查看项目指标 | 仅该项目；不因项目角色获得部门看板或全局列表 | 其他项目、部门报表、系统配置 |

补充：

- **测试负责人**不是全局角色，而是项目成员角色 `test_lead`；可提报/分派/验证 Issue，但不能改项目周期。
- **项目负责人**可以是 `owner`（最终责任）或 `manager`（执行管理）；建议 `owner` 唯一，`manager` 可多人。
- **部门负责人兼项目经理**：两类关系叠加；部门范围只读 + 该项目写权限，不产生其他项目写权限。

---

## 3. 最佳实践依据

1. **RBAC + 数据范围分离**：角色定义「能做什么」，范围定义「对哪些数据做」。Jira 的 global permission scheme + project roles、GitHub 的 org role + repo role、飞书项目/ONES 的部门角色 + 项目角色都是这个结构。
2. **关系授权（ReBAC）**：项目权限来自「我是这个项目的 owner/manager/test_lead」，不是来自「我是经理」。这与 Google Zanzibar 的关系遍历一致，天然支持跨部门协作。
3. **最小权限 + 职责分离**：系统管理员默认不自动获得业务数据；组织管理者默认只读；项目管理者只在项目内写。
4. **岗位与权限解耦**：`position` 是 HR 文本，`role` 是权限包，`managerId` 是组织关系，三者不要互相推断。
5. **一人多角色**：用 `userRoles` 多对多；权限并集、范围并集；高风险组合（如 `system:role` + `project:change:decide`）可配置互斥校验。
6. **代理与兼职**：代理用 `delegations`（带 `validFrom/validTo`、范围、原因），不修改原负责人；兼职用多条组织/项目关系表达。
7. **审批按流程角色**：流程节点定义 `roleKey/candidateSource`；部门负责人、项目负责人只是候选人来源之一，不能因为「是管理者」就自动进入审批链。
8. **离职交接**：禁用账号即撤销会话；负责人关系、项目成员、审批节点必须有转交清单，不能软删除了事。

---

## 4. 现有角色与人员映射

现有内置角色（[rbac.js:160-235](/workspace/pms-pohu81ja/server/rbac.js#L160-L235)）：

| 现有 | 建议定位 | 迁移后 |
| --- | --- | --- |
| `admin`（林一） | 系统管理者 | 保留；默认 `all`（小团队可接受），P1 可拆 `superAdmin` |
| `teamManager`（罗川、邵宁） | 组织管理者 + 业务权限包 | **保留 key `teamManager`**，展示名改为「部门负责人」；`dataScope` 从 `all` 改为 `department`；忽略 `project:viewAll` 的跨部门效果 |
| `developer`（陈晨等） | 项目成员/执行者 | 保留；陈晨的「项目经理」是岗位文本，项目级管理靠 `projectMembers.role=manager/owner` |
| `tester`（顾行、岑野） | 项目测试成员 | 保留；项目级测试负责人用 `projectMembers.role=test_lead` |
| `guest` | 只读/需求方 | 保留；按项目关系只读 |

现有数据：

- `departments.lead` 是文本（工控软件室=罗川，综合管理室=邵宁），需回填为 `managerId`。
- `teams.lead` 同理；P0b 只处理部门，团队负责人 P1 再纳入。
- `projects.owner` 是姓名文本，仍作为负责人；P1 增加 `projectMembers` 后同步 owner 行。
- 当前**没有 `projectManager` 角色**；`陈晨` 的「项目经理」是 `teamMembers.position`，不是 RBAC 角色。

### 4.1 回填规则

1. `departments.managerId`：按 `departments.lead` 匹配 `systemUsers.name`；匹配失败写入报告，不猜。
2. `teamManager` 角色若同时是某部门 `managerId` → 保留 `teamManager` key，展示名改为「部门负责人」+ `department` 范围。
3. `teamManager` 但不是任何部门负责人 → 降为 `project` 范围（或按实际岗位另配角色），避免“角色名=管理者”的误判。
4. `admin` 保持 `all`；其他自定义角色若 `dataScope=all`，逐一审计，默认收紧到 `department/project`。
5. 跨部门可见性：
   - 部门负责人只看本部门 + 自己负责/参与的项目；
   - 其他部门项目需被加入 `projectMembers`（P1）或走代理；
   - 不再用 `project:viewAll` 让 `deptManager` 跨部门。

### 4.2 对罗川、邵宁的实际影响

| 方案 | 罗川（工控软件室） | 邵宁（综合管理室） |
| --- | --- | --- |
| 现状 | 看全部项目/日报 | 看全部项目/日报 |
| 推荐（B） | 看本部门项目 + 自己负责/参与的项目；可看本部门日报/周报；不能改非自己项目 | 同上，范围换成综合管理室 |
| 保留全局（A） | 继续看全部 | 继续看全部，但不符合最小权限 |

> 注意：罗川同时是「工控软件组」团队负责人；P0b 只落部门负责人，团队负责人不影响项目可见性。

---

## 5. 数据模型与字段

### 5.1 组织

```text
departments
  id, name, parentId, managerId, lead(旧文本), status, createdAt, updatedAt
departmentManagers
  departmentId, userId, isPrimary, validFrom, validTo
teams
  id, departmentId, name, managerId, lead(旧文本)
```

- `managerId` 是主负责人，便于查询；`departmentManagers` 支持多人/代理历史。
- `parentId` 支持 `departmentAndSub`；递归查询需防环。
- 保留 `lead` 文本一个迭代，用于兼容和人工核对，之后只读。

### 5.2 账号与角色

```text
systemUsers
  id, name, username, departmentId, status, ...
userRoles
  userId, roleId, source(primary/extra/delegated), validFrom, validTo
roles
  id, key, label, dataScope, ...
rolePermissions
  roleId, permissionKey
```

- 从 `systemUsers.roleId` 单角色迁移到 `userRoles` 多角色；`roleId` 保留为主角色兼容字段。
- `dataScope` 仍放角色，但一个用户多角色时取**并集后的最宽范围**；项目关系不参与范围并集，只做单项目授权。
- P1 将角色权限从 JSON 拆到 `rolePermissions`，P0 不改。

### 5.3 项目

```text
projectMembers
  projectId, userId, role(owner/manager/test_lead/member/viewer),
  validFrom, validTo, createdAt
projects
  owner, departmentId, ...
```

- `owner` 唯一且必须有一条 `projectMembers.role=owner`；P1 用触发器/服务层同步。
- `manager` 可多人；`test_lead` 负责 Issue 分派与验证；`member` 默认执行；`viewer` 只读。
- 跨部门协作只加成员，不改项目部门。

### 5.4 代理

```text
delegations
  id, fromUserId, toUserId, scopeType(department/project), scopeId,
  permissionKeys, validFrom, validTo, reason, status, createdAt
```

- 代理只叠加权限，不改变 `managerId`；到期自动失效；审计记录代理来源。
- 审批节点解析候选人时，可把有效代理人加入候选人，但需在节点上显示“代理”。

### 5.5 数据范围

建议收敛为 5 个规范值（兼容旧值映射）：

| 规范值 | 含义 | 旧值映射 |
| --- | --- | --- |
| `all` | 全部 | `all` |
| `departmentAndSub` | 本部门及下级部门 | 新增 |
| `department` | 本部门 | P0b 新增 |
| `project` | 我负责/参与的项目 | `involved` |
| `self` | 仅我负责的记录/项目 | `owned`、`self` |

> 项目关系授权独立于范围：即使范围是 `self`，被加入项目成员后也能看该项目。范围只决定列表/统计的默认查询边界。

---

## 6. P0b 与 P1 落地分工

| 能力 | P0b | P1 |
| --- | --- | --- |
| `departments.managerId` | ✅ 建列 + 回填 | 维护界面 |
| `departments.parentId` | ✅ 建列（暂不启用） | `departmentAndSub` 生效 |
| `projects.departmentId` | ✅ 建列 + 回填 | 调整归属界面 |
| `dataScope=department` | ✅ 生效；`teamManager` 迁移 | 自定义角色可选 |
| `departmentAndSub` | ❌ | ✅ |
| `userRoles` 多角色 | ❌（保留单角色 + 附加权限） | ✅ |
| `projectMembers` | ❌（项目管理者仍由 `projects.owner` 表达） | ✅ owner/manager/test_lead |
| `departmentManagers` 多人 | ❌（先用 `managerId`） | ✅ |
| `delegations` 代理 | ❌ | ✅ |
| 审批节点按流程角色 | 维持现状 | 候选人支持部门负责人/项目角色 |
| 菜单管理 | 菜单下发 | 菜单 CRUD + `system:menu` |

P0b 的最小闭环：**部门负责人关系 + 项目部门归属 + 本部门只读范围**；P1 再补项目成员与多角色，避免 P0 范围膨胀。

---

## 7. 边界情况

| 场景 | 处理 |
| --- | --- |
| 部门负责人兼项目经理 | 两类关系叠加：部门范围只读 + 该项目写权限；其他项目仍只读。 |
| 跨部门项目 | 项目归属负责人部门；其他部门成员通过 `projectMembers` 获得单项目访问；对方部门负责人**不自动**看到该项目。若需部门级协作，P2 增加 `projectDepartments` 参与部门。 |
| 代理负责人 | 用 `delegations` 带有效期；不修改 `managerId`；审批/列表显示代理标识；到期自动失效。 |
| 多个部门负责人 | `departmentManagers` 支持多人，指定 `isPrimary`；审批节点默认取 primary，或流程显式配置多人会签（P1 不做会签）。 |
| 离职/交接 | 禁用账号立即撤销会话；先转移 `projects.owner`、`projectMembers`、审批待办、部门负责人；未转移则阻止禁用（可强制并留审计）。 |
| 部门合并/拆分 | 项目 `departmentId` 不自动跟随；提供批量调整工具，历史周报/统计保留原部门快照。 |
| 负责人不在系统账号中 | 迁移报告列出；先补账号再启用部门范围，不能用文本姓名做权限判断。 |
| 管理员兼部门负责人 | 权限并集：`all` + 部门；审计记录双来源。 |
| 项目 owner 离职但项目进行中 | 必须转移 owner；转移前项目进入“待交接”提示，不自动改历史数据。 |

---

## 8. 可选方案与建议

### 方案 A：角色标签中心（现状扩展）

- 做法：继续用单角色 + `isManager`/角色名判断；部门负责人在代码里按 `roleKey=teamManager` 识别。
- 优点：改动最小。
- 缺点：无法表达“部门负责人只看本部门”“项目经理只管本项目”“一人多角色”；跨部门、代理、兼职都会写死。
- 对罗川/邵宁：继续看全部项目，权限过大。
- 结论：不推荐。

### 方案 B：关系 + 范围（推荐）

- 做法：`departments.managerId` + `projectMembers` + `userRoles` + 5 档 scope；权限 = RBAC ∪ 项目关系；范围 = 角色范围并集；无 `isManager`。
- 优点：符合 RBAC/ReBAC 主流实践；支持兼职、代理、跨部门；权限可解释、可审计。
- 代价：P0b 要回填部门与项目归属；P1 要建项目成员与多角色；需要一次权限收紧沟通。
- 对罗川/邵宁：本部门 + 自己负责/参与；不再默认全局。
- 结论：**建议采用**。

### 方案 C：策略引擎（ABAC）

- 做法：用策略表达式描述部门、项目类型、时间、金额等条件；运行时求值。
- 优点：最灵活，适合复杂组织。
- 缺点：对当前 2 个部门、十余人规模明显过度设计；策略编写/测试/排障成本高。
- 对罗川/邵宁：可按策略精确配置，但收益不足以抵消成本。
- 结论：暂不采用；若未来部门层级和多业务线复杂化再评估。

---

## 9. 需要拍板的点

1. **组织管理者是否按「本部门」收紧**：建议 P0b 即收紧为 `department`，罗川/邵宁不再看全部；`departmentAndSub` 放到 P1。
2. **系统管理员是否默认看全部业务数据**：建议小团队保留 `admin=all`；P1 再拆 `systemAdmin`（系统配置）与 `superAdmin`（全局数据），避免系统权限=业务全量。
3. **跨部门项目如何可见**：建议只给项目成员，不自动给双方部门负责人；若需要部门级协作，P2 加“参与部门”。
4. **项目管理者何时落地**：建议 P1 建 `projectMembers`，P0b 仍只用 `projects.owner`；陈晨的“项目经理”岗位在 P1 手工映射为项目 `manager`。
5. **代理负责人是否 P1 必做**：建议 P1 做最小版（部门/项目两种范围、带有效期），避免用共享账号。
