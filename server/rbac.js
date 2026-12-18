import { MEMBERS, memberOf } from './domain.js';

export const PERMISSION_GROUPS = [
  {
    key: 'requirement',
    label: '需求管理',
    hint: '需求从录入到评审结论',
    permissions: [
      { key: 'requirement:create', label: '录入需求', hint: '提交新需求进入评审队列' },
      { key: 'requirement:review', label: '评审需求', hint: '给出通过或驳回结论并留痕' }
    ]
  },
  {
    key: 'project',
    label: '项目管理',
    hint: '项目周期与任务分解',
    permissions: [
      { key: 'project:create', label: '创建项目', hint: '新建项目并设定周期与负责人，也是把评审通过的需求立项为项目的权限' },
      { key: 'project:settings', label: '调整项目设置', hint: '修改阶段、负责人与未锁定时的交付周期' },
      { key: 'project:task', label: '维护任务分解', hint: '增删改任务与子任务' },
      { key: 'project:checkin', label: '填报任务进度', hint: '在日报中写回任务进度与阻塞说明' },
      { key: 'project:change', label: '发起项目变更', hint: '锁定后申请调整周期或任务分解' },
      { key: 'project:change:decide', label: '审批项目变更', hint: '在变更审批链节点上提交结论' },
      { key: 'project:viewAll', label: '查看全部项目', hint: '不受“自己负责的项目”可见范围限制' }
    ]
  },
  {
    key: 'issue',
    label: 'Issue 管理',
    hint: '风险、缺陷、阻塞与外部依赖',
    permissions: [
      { key: 'issue:view', label: '查看 Issue', hint: '查看数据范围内的 Issue、证据与 SLA（P1.5）' },
      { key: 'issue:create', label: '登记 Issue', hint: '上报风险 / 缺陷 / 阻塞 / 依赖' },
      { key: 'issue:update', label: '处理 Issue', hint: '接单、流转状态并填写处理方案' },
      { key: 'issue:verify', label: '验证 Issue', hint: '验证人确认修复结果（不能验证自己负责的 Issue）' },
      { key: 'issue:close', label: '关闭 Issue', hint: '关闭已验证或不再处理的问题' },
      { key: 'issue:reopen', label: '重开 Issue', hint: '重开已关闭的 Issue（默认 30 天窗口）' }
    ]
  },
  {
    key: 'software',
    label: '工控软件',
    hint: '台账、版本发布与版本评审',
    permissions: [
      { key: 'software:manage', label: '维护软件台账', hint: '新增或编辑工控软件档案' },
      { key: 'software:version', label: '登记新版本', hint: '提交版本变更内容与发布计划' },
      { key: 'software:review', label: '参与版本评审', hint: '在评审节点提交结论与证据' },
      { key: 'software:release', label: '确认发布', hint: '将评审通过的版本登记为已生效' }
    ]
  },
  {
    key: 'upgrade',
    label: '上位机升级',
    hint: '升级制品、发布单与灰度',
    permissions: [
      { key: 'upgrade:view', label: '查看升级', hint: '查看制品、发布单与通道指针' },
      { key: 'upgrade:artifact', label: '维护制品', hint: '上传、校验与删除升级制品' },
      { key: 'upgrade:release', label: '发布升级', hint: '创建、提交、部署、放量与暂停发布' },
      { key: 'upgrade:rollback', label: '回滚版本', hint: '把通道回滚到曾审批通过的制品' },
      { key: 'upgrade:device', label: '管理升级设备', hint: '注册设备、签发与吊销设备令牌（P5b）' },
      { key: 'upgrade:override_gate', label: '项目门禁例外', hint: '在“任务全验收、仅差结项”时允许发布例外' }
    ]
  },
  {
    key: 'daily',
    label: '日报管理',
    hint: '日报草稿、提交与团队汇总',
    permissions: [
      { key: 'daily:write', label: '编写日报', hint: '生成草稿并关联项目任务进展' },
      { key: 'daily:viewAll', label: '查看团队日报', hint: '查看他人日报与整体汇总' },
      { key: 'daily:viewDept', label: '查看本部门日报', hint: '按数据范围只读本部门全员日报与汇总' },
      { key: 'daily:export', label: '导出部门日报', hint: '导出本部门日报 CSV（不含绩效字段）' }
    ]
  },
  {
    key: 'weekly',
    label: '周报管理',
    hint: '周报生成、确认、锁定与部门视图',
    permissions: [
      { key: 'weekly:view', label: '查看周报', hint: '按数据范围查看参与项目的周报' },
      { key: 'weekly:viewDept', label: '查看本部门周报', hint: '查看本部门非草稿周报并可导出' },
      { key: 'weekly:manage', label: '管理周报', hint: '发布、重生成、锁定与催办（项目负责人默认具备）' },
      { key: 'weekly:admin', label: '周报运维', hint: '跨项目锁定/重开与生成运行记录' }
    ]
  },
  {
    key: 'workbench',
    label: '我的工作',
    hint: '统一待办、四象限与个人处理状态',
    permissions: [
      { key: 'workbench:view', label: '进入我的工作', hint: '查看四象限并稍后、完成、移动自己的待办' },
      { key: 'workbench:viewTeam', label: '查看团队工作台', hint: '按部门范围只读查看成员待办与逾期分布' },
      { key: 'workbench:admin', label: '工作台运维', hint: '查看全员完成历史与工作台审计' }
    ]
  },
  {
    key: 'workspace',
    label: '临时工作区',
    hint: 'Agent 只读拉取代码与回传设计稿草稿',
    permissions: [
      { key: 'workspace:use', label: '使用临时工作区', hint: '创建临时工作区、只读浏览代码并提交设计稿草稿（不能执行、构建或提交代码）' }
    ]
  },
  {
    key: 'team',
    label: '团队管理',
    hint: '部门驾驶舱与团队成员维护',
    permissions: [
      { key: 'team:view', label: '查看经营驾驶舱', hint: '按团队成员口径统计需求、项目、任务与日报' },
      { key: 'board:view', label: '查看部门看板', hint: '按部门范围查看项目组合、健康度与双周点检' },
      { key: 'team:members', label: '维护团队成员', hint: '在自己所属部门内建立团队、增减成员并设定岗位' }
    ]
  },
  {
    key: 'system',
    label: '系统设置',
    hint: '角色、成员账号与配置审计',
    permissions: [
      { key: 'system:role', label: '角色与权限设置', hint: '调整角色权限矩阵、新建自定义角色' },
      { key: 'system:user', label: '成员账号管理', hint: '分配角色、启用或停用账号' },
      { key: 'system:team', label: '部门与团队管理', hint: '建立部门、为部门创建团队并跨部门调整归属' },
      { key: 'system:flow', label: '审批流设置', hint: '编辑需求评审、项目变更、软件发布与验收的节点链路与证据要求' },
      { key: 'system:menu', label: '菜单管理', hint: '维护导航树、排序与可见性' },
      { key: 'system:token', label: '令牌管理', hint: '查看并吊销全部用户的 API 令牌' },
      { key: 'system:notify', label: '通知管理', hint: '维护通知模板、偏好与发件箱死信' },
      { key: 'system:audit', label: '查看配置留痕', hint: '查看权限变更历史' }
    ]
  }
];

export const ALL_PERMISSIONS = PERMISSION_GROUPS.flatMap((group) =>
  group.permissions.map((permission) => permission.key)
);

export const PERMISSION_META = {};
PERMISSION_GROUPS.forEach((group) => {
  group.permissions.forEach((permission) => {
    PERMISSION_META[permission.key] = { ...permission, group: group.key, groupLabel: group.label };
  });
});

/** 角色级数据范围：一个角色一个档位，不支持用户级覆盖（P1 五档） */
export const DATA_SCOPE_KEYS = ['all', 'departmentAndSub', 'department', 'project', 'self'];
export const DEFAULT_DATA_SCOPE = 'project';

/** 旧档位映射：involved→project、owned→self；非法值回落 project */
export const DATA_SCOPE_ALIASES = { involved: 'project', owned: 'self' };

export function normalizeDataScope(input, fallback = DEFAULT_DATA_SCOPE) {
  const value = String(input || '');
  const mapped = DATA_SCOPE_ALIASES[value] || value;
  if (DATA_SCOPE_KEYS.includes(mapped)) return mapped;
  return DATA_SCOPE_KEYS.includes(fallback) ? fallback : DEFAULT_DATA_SCOPE;
}

/** 全局可见权限由内置角色承载，不在可勾选权限清单中展示 */
export const GLOBAL_SCOPE_PERMISSIONS = ['project:viewAll', 'daily:viewAll'];
export const GLOBAL_SCOPE_ROLE_KEYS = ['teamManager'];

/** 只能由角色承载、不再允许单独授予个人的附加权限 */
export const PERSONAL_EXTRA_BLOCKED_PERMISSIONS = ['project:viewAll'];

/** 用户附加权限入库前的统一收敛（角色权限不受影响） */
export function normalizeUserExtraPermissions(input) {
  return normalizePermissions(input).filter((key) => !PERSONAL_EXTRA_BLOCKED_PERMISSIONS.includes(key));
}

/**
 * 角色保存时的权限收敛：
 * - 团队管理保留固有全局可见权限，即使前端清单不再展示该项；
 * - 其他角色忽略界面无法授予的权限，避免保存被旧数据/前端残留阻断。
 */
export function normalizeRolePermissions(input, current = null) {
  const permissions = normalizePermissions(input);
  if (!current || !GLOBAL_SCOPE_ROLE_KEYS.includes(current.key)) {
    return permissions.filter((key) => !PERSONAL_EXTRA_BLOCKED_PERMISSIONS.includes(key));
  }
  const existingGlobal = normalizePermissions(current.permissions).filter((key) =>
    GLOBAL_SCOPE_PERMISSIONS.includes(key)
  );
  return Array.from(new Set([...permissions, ...existingGlobal]));
}

/** 首次增加 dataScope 列时执行一次：系统管理员为 all，团队管理为本部门，其余 involved */
export function migrateRoleDataScopes(db, now = new Date().toISOString()) {
  const rows = db.prepare('SELECT id, key, permissions FROM systemRoles').all();
  for (const row of rows) {
    const permissions = normalizePermissions(row.permissions);
    let scope = 'involved';
    if (row.key === 'teamManager') scope = 'department';
    else if (row.key === 'admin' || permissions.includes('project:viewAll')) scope = 'all';
    db.prepare('UPDATE systemRoles SET dataScope = ?, updatedAt = ? WHERE id = ?').run(scope, now, row.id);
  }
}

/** 清理历史上授予个人的全局可见权限，后续只保留角色级授权 */
export function retirePersonalViewAll(db, now = new Date().toISOString()) {
  for (const user of db.prepare('SELECT id, extraPermissions FROM systemUsers').all()) {
    const current = normalizePermissions(user.extraPermissions);
    const kept = current.filter((key) => !PERSONAL_EXTRA_BLOCKED_PERMISSIONS.includes(key));
    if (kept.length === current.length) continue;
    db.prepare('UPDATE systemUsers SET extraPermissions = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(kept),
      now,
      user.id
    );
  }
}

export const BUILTIN_ROLES = [
  {
    key: 'teamManager',
    label: '团队管理',
    dataScope: 'department',
    description: '维护本部门团队与成员岗位，主持本室研发排期与版本终审，参与需求评审、立项与项目变更审批，并查看本部门口径的经营驾驶舱。',
    permissions: [
      'requirement:create',
      'requirement:review',
      'project:create',
      'project:settings',
      'project:task',
      'project:checkin',
      'project:change',
      'project:change:decide',
      'project:viewAll',
      'issue:view',
      'issue:create',
      'software:manage',
      'software:version',
      'software:review',
      'software:release',
      'daily:write',
      'daily:viewAll',
      'daily:viewDept',
      'daily:export',
      'weekly:view',
      'weekly:viewDept',
      'workbench:view',
      'workbench:viewTeam',
      'team:view',
      'board:view',
      'team:members',
      // S3b / I15：升级域必须有角色承载，否则只有 admin 能看发布、设备与覆盖
      'upgrade:view',
      'upgrade:artifact',
      'upgrade:release',
      'upgrade:rollback',
      'upgrade:device',
      'upgrade:override_gate'
    ]
  },
  {
    key: 'developer',
    label: '开发工程师',
    dataScope: 'involved',
    description: '参与需求技术评审，承接任务分解与日报进度写回，登记软件版本并在试流、设备安装节点提交结论。',
    permissions: [
      'requirement:create',
      'requirement:review',
      'project:settings',
      'project:task',
      'project:checkin',
      'project:change',
      'issue:view',
      'issue:create',
      'issue:update',
      'software:version',
      'software:review',
      'daily:write',
      'weekly:view',
      'workbench:view',
      'upgrade:view'
    ]
  },
  {
    key: 'tester',
    label: '测试工程师',
    dataScope: 'involved',
    description: '参与需求可测试性评审，上传系统测试报告参与版本评审，跟进缺陷与阻塞。',
    permissions: [
      'requirement:create',
      'requirement:review',
      'project:checkin',
      'project:change',
      'issue:view',
      'issue:create',
      'issue:update',
      'issue:verify',
      'issue:close',
      'issue:reopen',
      'software:review',
      'daily:write',
      'weekly:view',
      'workbench:view',
      'upgrade:view'
    ]
  },
  {
    key: 'guest',
    label: '游客',
    dataScope: 'involved',
    description: '只读浏览与自己相关的需求、项目、Issue 与日报，可登记 Issue、录入需求。',
    permissions: ['requirement:create', 'issue:view', 'issue:create', 'weekly:view', 'workbench:view']
  },
  {
    key: 'admin',
    label: '系统管理员',
    dataScope: 'all',
    description: '维护角色、成员账号、部门与团队和审批流，拥有全部业务操作权限；数据范围默认全部可见。',
    permissions: ALL_PERMISSIONS.filter((key) => !GLOBAL_SCOPE_PERMISSIONS.includes(key))
  }
];

// 系统角色是唯一的角色词汇，直接决定权限与人员身份展示
export const MEMBER_ROLE_KEYS = {
  罗川: 'teamManager',
  陈晨: 'developer',
  周扬: 'developer',
  谭静: 'developer',
  邹楠: 'developer',
  吴畏: 'developer',
  顾行: 'tester',
  岑野: 'tester',
  邵宁: 'teamManager',
  沈悦: 'guest',
  苏禾: 'guest',
  林一: 'admin'
};

// 角色默认不含、按账号单独开通的权限
export const MEMBER_EXTRA_PERMISSIONS = {
  陈晨: ['requirement:review', 'project:create', 'project:change:decide']
};

/** 首次建库时的团队划分：岗位是团队内的分工，与系统角色相互独立 */
export const MEMBER_TEAMS = [
  {
    name: '工控软件组',
    lead: '罗川',
    description: '上位机开发、系统测试与现场试制支持',
    members: {
      罗川: '室主任',
      陈晨: '项目经理',
      周扬: '上位机开发',
      谭静: '产品工艺',
      邹楠: '现场支持',
      吴畏: '上位机开发',
      顾行: '系统测试',
      岑野: '系统测试',
      沈悦: '需求方'
    }
  },
  {
    name: '部门经营组',
    lead: '邵宁',
    description: '部门经营、流程审批与系统管理',
    members: {
      邵宁: '部门总经理',
      林一: '系统管理员',
      苏禾: '需求方'
    }
  }
];

/** 首次建库时的部门划分：团队归属部门，部门只由系统管理员维护 */
export const MEMBER_DEPARTMENTS = [
  {
    name: '工控软件室',
    lead: '罗川',
    description: '上位机研发、系统测试与现场试制支持',
    teams: ['工控软件组']
  },
  {
    name: '综合管理室',
    lead: '邵宁',
    description: '部门经营、流程审批与系统管理',
    teams: ['部门经营组']
  }
];

// 角色目录收敛后，旧角色成员的归口
export const LEGACY_ROLE_KEYS = {
  roomLead: 'teamManager',
  generalManager: 'teamManager',
  scadaLead: 'teamManager',
  productOwner: 'developer',
  designer: 'guest',
  processEngineer: 'developer',
  equipmentEngineer: 'developer',
  operations: 'guest'
};

export function roleView(role) {
  const permissions = Array.isArray(role.permissions) ? role.permissions : safePermissions(role.permissions);
  return {
    id: role.id,
    key: role.key,
    label: role.label,
    description: role.description || '',
    scope: role.scope,
    dataScope: normalizeDataScope(role.dataScope),
    permissions,
    permissionCount: permissions.length,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt
  };
}

export function normalizePermissions(input) {
  const list = Array.isArray(input) ? input : safePermissions(input);
  return Array.from(new Set(list.filter((key) => ALL_PERMISSIONS.includes(key))));
}

function safePermissions(value) {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function mergePermissions(rolePermissions, extraPermissions) {
  return Array.from(new Set([...normalizePermissions(rolePermissions), ...normalizePermissions(extraPermissions)]));
}

export function actorView(db, name) {
  const member = memberOf(name);
  const account = db
    .prepare('SELECT u.status, u.extraPermissions, r.* FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId WHERE u.name = ?')
    .get(name);
  if (!account) {
    const fallback = BUILTIN_ROLES.find((role) => role.key === 'developer') || BUILTIN_ROLES[0];
    return {
      name: member.name,
      color: member.color,
      roleKey: fallback.key,
      roleLabel: `${fallback.label}（未分配账号）`,
      dataScope: normalizeDataScope(fallback.dataScope),
      permissions: fallback.permissions.slice(),
      accountStatus: 'unassigned'
    };
  }
  const role = roleView(account);
  if (account.status !== 'active') {
    return {
      name: member.name,
      color: member.color,
      roleKey: role.key,
      roleLabel: `${role.label}（账号已停用）`,
      dataScope: role.dataScope,
      permissions: [],
      accountStatus: 'disabled'
    };
  }
  return {
    name: member.name,
    color: member.color,
    roleKey: role.key,
    roleLabel: role.label,
    dataScope: role.dataScope,
    permissions: mergePermissions(role.permissions, account.extraPermissions),
    accountStatus: 'active'
  };
}

export function can(actor, permission) {
  if (!permission) return true;
  return actor.permissions.includes(permission);
}

/** 项目级管理判定：负责人或全局数据范围；供批量操作逐项校验复用。 */
export function canManageProject(actor, project) {
  if (!actor || !project) return false;
  if (normalizeDataScope(actor.dataScope, DEFAULT_DATA_SCOPE) === 'all') return true;
  return project.owner === actor.name;
}

export function upgradeRbacGrants(db) {
  const desired = BUILTIN_ROLES.reduce((map, role) => ({ ...map, [role.key]: role.permissions }), {});
  const rows = db.prepare("SELECT id, key, permissions FROM systemRoles WHERE scope = 'system'").all();
  const now = new Date().toISOString();
  for (const row of rows) {
    const extra = desired[row.key];
    if (!extra) continue;
    const current = normalizePermissions(row.permissions);
    const missing = normalizePermissions(extra).filter((key) => !current.includes(key));
    if (!missing.length) continue;
    db.prepare('UPDATE systemRoles SET permissions = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify([...current, ...missing]),
      now,
      row.id
    );
  }

  // 花名册成员的角色外附加权限同样只补齐、不回收
  const userRows = db.prepare('SELECT id, name, extraPermissions FROM systemUsers').all();
  for (const user of userRows) {
    const wanted = MEMBER_EXTRA_PERMISSIONS[user.name];
    if (!wanted) continue;
    const current = normalizePermissions(user.extraPermissions);
    const missing = normalizePermissions(wanted).filter((key) => !current.includes(key));
    if (!missing.length) continue;
    db.prepare('UPDATE systemUsers SET extraPermissions = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify([...current, ...missing]),
      now,
      user.id
    );
  }
}

/**
 * 数据可见范围收敛：撤销非管理者的「查看全部」权限，只保留团队管理角色的全局口径。
 */
export function convergeVisibilityGrants(db, now = new Date().toISOString()) {
  const roles = db.prepare('SELECT id, key, permissions FROM systemRoles').all();
  const managerRoleIds = new Set();

  for (const role of roles) {
    const isManager = GLOBAL_SCOPE_ROLE_KEYS.includes(role.key);
    if (isManager) managerRoleIds.add(role.id);
    const current = normalizePermissions(role.permissions);
    const kept = current.filter((key) => isManager || !GLOBAL_SCOPE_PERMISSIONS.includes(key));
    if (kept.length === current.length) continue;
    db.prepare('UPDATE systemRoles SET permissions = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(kept),
      now,
      role.id
    );
  }

  const users = db.prepare('SELECT id, name, roleId, extraPermissions FROM systemUsers').all();
  for (const user of users) {
    if (managerRoleIds.has(user.roleId)) continue;
    const current = normalizePermissions(user.extraPermissions);
    const kept = current.filter((key) => !GLOBAL_SCOPE_PERMISSIONS.includes(key));
    if (kept.length === current.length) continue;
    db.prepare('UPDATE systemUsers SET extraPermissions = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(kept),
      now,
      user.id
    );
  }
}

/**
 * 需求评审链加入开发工程师、测试工程师节点后，为这两个角色补上「需求 · 参与评审」权限。
 * 只追加不覆盖，保留管理员在角色设置里的其它手工调整。
 */
export function grantRequirementReview(db, now = new Date().toISOString()) {
  const roles = db.prepare("SELECT id, key, permissions FROM systemRoles WHERE key IN ('developer', 'tester')").all();
  for (const role of roles) {
    const current = normalizePermissions(role.permissions);
    if (current.includes('requirement:review')) continue;
    db.prepare('UPDATE systemRoles SET permissions = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(normalizePermissions([...current, 'requirement:review'])),
      now,
      role.id
    );
  }
}

/** 退役权限键：「需求转项目」并入「创建项目」口径，存量角色与账号附加权限里残留的一律清除。 */
export const RETIRED_PERMISSIONS = ['requirement:convert'];

export function retirePermissions(db, now = new Date().toISOString()) {
  for (const table of ['systemRoles', 'systemUsers']) {
    const column = table === 'systemRoles' ? 'permissions' : 'extraPermissions';
    for (const row of db.prepare(`SELECT id, ${column} AS granted FROM ${table}`).all()) {
      const current = normalizePermissions(row.granted);
      const stale = safePermissions(row.granted).filter((key) => !current.includes(key));
      if (!stale.length) continue;
      db.prepare(`UPDATE ${table} SET ${column} = ?, updatedAt = ? WHERE id = ?`).run(
        JSON.stringify(current),
        now,
        row.id
      );
    }
  }
}

/** 花名册岗位列退役，人员身份只由系统角色决定。 */
export function dropMemberRoleColumn(db) {
  const columns = db.prepare('PRAGMA table_info(systemUsers)').all().map((column) => column.name);
  if (!columns.includes('memberRole')) return false;
  db.exec('ALTER TABLE systemUsers DROP COLUMN memberRole');
  return true;
}

/**
 * 角色目录收敛：旧角色成员按 LEGACY_ROLE_KEYS 归口后删除废弃角色，
 * 保留角色同步新的名称/说明。已是新目录时不做任何改动，避免覆盖管理员的手工调整。
 */
export function alignRoleCatalog(db, now = new Date().toISOString()) {
  const rows = db.prepare('SELECT id, key, label, description, scope FROM systemRoles').all();
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const wantedKeys = BUILTIN_ROLES.map((role) => role.key);
  const legacyKeys = Object.keys(LEGACY_ROLE_KEYS);
  const needsAlign =
    BUILTIN_ROLES.some((role) => !byKey.has(role.key)) ||
    rows.some((row) => legacyKeys.includes(row.key)) ||
    BUILTIN_ROLES.some((role) => byKey.get(role.key)?.label !== role.label);
  if (!needsAlign) return false;

  db.exec('BEGIN');
  try {
    for (const role of BUILTIN_ROLES) {
      const existing = byKey.get(role.key);
      if (existing) {
        db.prepare('UPDATE systemRoles SET label = ?, description = ?, updatedAt = ? WHERE id = ?').run(
          role.label,
          role.description,
          now,
          existing.id
        );
        continue;
      }
      const insert = db
        .prepare(
          `INSERT INTO systemRoles (key, label, description, scope, dataScope, permissions, createdAt, updatedAt)
           VALUES (?, ?, ?, 'system', ?, ?, ?, ?)`
        )
        .run(
          role.key,
          role.label,
          role.description,
          normalizeDataScope(role.dataScope),
          JSON.stringify(normalizePermissions(role.permissions)),
          now,
          now
        );
      byKey.set(role.key, { id: Number(insert.lastInsertRowid), key: role.key });
    }

    const users = db.prepare('SELECT id, name, roleId FROM systemUsers').all();
    for (const user of users) {
      const current = rows.find((row) => row.id === user.roleId);
      if (!current) continue;
      if (wantedKeys.includes(current.key) || current.scope === 'custom') continue;
      const target = MEMBER_ROLE_KEYS[user.name] || LEGACY_ROLE_KEYS[current.key] || 'developer';
      const role = byKey.get(target);
      if (!role) continue;
      db.prepare('UPDATE systemUsers SET roleId = ?, updatedAt = ? WHERE id = ?').run(role.id, now, user.id);
    }

    const extraByUser = db.prepare('SELECT id, name, extraPermissions FROM systemUsers').all();
    for (const user of extraByUser) {
      const wanted = MEMBER_EXTRA_PERMISSIONS[user.name];
      if (!wanted || normalizePermissions(user.extraPermissions).length) continue;
      db.prepare('UPDATE systemUsers SET extraPermissions = ? WHERE id = ?').run(
        JSON.stringify(normalizePermissions(wanted)),
        user.id
      );
    }

    for (const legacy of legacyKeys) {
      const role = byKey.get(legacy);
      if (!role) continue;
      const remaining = db
        .prepare('SELECT COUNT(*) AS count FROM systemUsers WHERE roleId = ?')
        .get(role.id).count;
      if (remaining > 0) continue;
      db.prepare('DELETE FROM systemRoles WHERE id = ?').run(role.id);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return true;
}

export function seedRbac(db, now = new Date().toISOString()) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM systemRoles').get().count;
  if (existing > 0) return;

  const insertRole = db.prepare(`
    INSERT INTO systemRoles (key, label, description, scope, dataScope, permissions, createdAt, updatedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const roleIds = {};
  db.exec('BEGIN');
  try {
    for (const role of BUILTIN_ROLES) {
      insertRole.run(
        role.key,
        role.label,
        role.description,
        'system',
        normalizeDataScope(role.dataScope),
        JSON.stringify(normalizePermissions(role.permissions)),
        now,
        now
      );
      roleIds[role.key] = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
    }

    const insertUser = db.prepare(`
      INSERT INTO systemUsers (name, employeeId, email, roleId, extraPermissions, status, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
    `);
    MEMBERS.forEach((member, index) => {
      const roleKey = MEMBER_ROLE_KEYS[member.name] || 'developer';
      const roleId = roleIds[roleKey] ?? roleIds.admin;
      const employeeId = member.employeeId || `user-${String(index + 1).padStart(2, '0')}`;
      insertUser.run(
        member.name,
        employeeId,
        `${employeeId.toLowerCase()}@shixiang.tech`,
        roleId,
        JSON.stringify(normalizePermissions(MEMBER_EXTRA_PERMISSIONS[member.name] || [])),
        now,
        now
      );
    });

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
