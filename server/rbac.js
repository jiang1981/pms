import { MEMBERS, memberOf } from './domain.js';

export const PERMISSION_GROUPS = [
  {
    key: 'requirement',
    label: '需求管理',
    hint: '需求从录入到立项的前半程',
    permissions: [
      { key: 'requirement:create', label: '录入需求', hint: '提交新需求进入评审队列' },
      { key: 'requirement:review', label: '评审需求', hint: '给出通过或驳回结论并留痕' },
      { key: 'requirement:convert', label: '需求转项目', hint: '把已通过的需求立项为项目' }
    ]
  },
  {
    key: 'project',
    label: '项目管理',
    hint: '项目周期、任务分解与进度点检',
    permissions: [
      { key: 'project:create', label: '创建项目', hint: '新建项目并设定周期与负责人' },
      { key: 'project:settings', label: '调整项目设置', hint: '修改阶段、负责人与未锁定时的交付周期' },
      { key: 'project:task', label: '维护任务分解', hint: '增删改任务与子任务' },
      { key: 'project:checkin', label: '提交进度点检', hint: '更新任务进度与阻塞说明' },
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
      { key: 'issue:create', label: '登记 Issue', hint: '上报风险 / 缺陷 / 阻塞 / 依赖' },
      { key: 'issue:update', label: '处理 Issue', hint: '流转状态并填写处理方案' }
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
      { key: 'software:release', label: '确认发布', hint: '将评审通过的版本置为已发布' }
    ]
  },
  {
    key: 'report',
    label: '周报管理',
    hint: '周报草稿、提交与团队汇总',
    permissions: [
      { key: 'report:write', label: '编写周报', hint: '生成草稿并关联项目任务点检' },
      { key: 'report:viewAll', label: '查看团队周报', hint: '查看他人周报与整体汇总' }
    ]
  },
  {
    key: 'system',
    label: '系统设置',
    hint: '角色、成员账号与配置审计',
    permissions: [
      { key: 'system:role', label: '角色与权限设置', hint: '调整角色权限矩阵、新建自定义角色' },
      { key: 'system:user', label: '成员账号管理', hint: '分配角色、启用或停用账号' },
      { key: 'system:flow', label: '审批流设置', hint: '编辑需求评审、项目变更、软件发布的角色链路与证据要求' },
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

/** 全局可见权限：只有室主任与总经理保留，其余角色按「与自己相关」收敛 */
export const GLOBAL_SCOPE_PERMISSIONS = ['project:viewAll', 'report:viewAll'];
export const GLOBAL_SCOPE_ROLE_KEYS = ['roomLead', 'generalManager'];

/** 工作台样式只有三种：经营驾驶舱（全量视角）、游客（提需求/登记问题）、默认（执行视角） */
export const WORKBENCH_FOCI = {
  management: {
    label: '经营驾驶舱',
    description: '先看审批待办与交付风险，再用驾驶舱核对需求漏斗、项目完成比例与周报覆盖。',
    sections: ['todo', 'cockpit', 'approval', 'tasks', 'software', 'risk', 'change', 'report'],
    emphasis: ['cockpit', 'approval']
  },
  guest: {
    label: '游客',
    description: '提出需求、登记问题，然后跟进它们被谁处理、走到了哪一步。',
    sections: ['todo', 'myrequirements', 'requirement', 'project', 'risk'],
    emphasis: ['myrequirements', 'requirement']
  },
  default: {
    label: '默认',
    description: '先清掉自己的任务与评审待办，再看项目、风险与周报。',
    sections: ['todo', 'mytasks', 'myversions', 'verification', 'project', 'risk', 'report'],
    emphasis: ['mytasks', 'myversions']
  }
};

/** 旧关注点目录 → 三种样式，用于存量角色就地改写 */
export const LEGACY_WORKBENCH_FOCI = {
  platform: 'default',
  requirement: 'default',
  delivery: 'default',
  test: 'default',
  process: 'default',
  software: 'default',
  executive: 'management',
  operation: 'guest'
};

export function focusKeyFor(value) {
  if (WORKBENCH_FOCI[value]) return value;
  return LEGACY_WORKBENCH_FOCI[value] || 'default';
}

export const BUILTIN_ROLES = [
  {
    key: 'roomLead',
    label: '室主任',
    description: '主持本室研发排期与版本终审，参与需求评审、立项与项目变更审批，可查看全量数据。',
    focus: 'management',
    permissions: [
      'requirement:create',
      'requirement:review',
      'requirement:convert',
      'project:create',
      'project:settings',
      'project:task',
      'project:checkin',
      'project:change',
      'project:change:decide',
      'project:viewAll',
      'issue:create',
      'issue:update',
      'software:manage',
      'software:version',
      'software:review',
      'software:release',
      'report:write',
      'report:viewAll'
    ]
  },
  {
    key: 'developer',
    label: '开发工程师',
    description: '参与需求技术评审，承接任务分解与进度点检，登记软件版本并在试流、设备安装节点提交结论。',
    focus: 'default',
    permissions: [
      'requirement:create',
      'requirement:review',
      'project:settings',
      'project:task',
      'project:checkin',
      'project:change',
      'issue:create',
      'issue:update',
      'software:version',
      'software:review',
      'report:write'
    ]
  },
  {
    key: 'tester',
    label: '测试工程师',
    description: '参与需求可测试性评审，上传系统测试报告参与版本评审，跟进缺陷与阻塞。',
    focus: 'default',
    permissions: [
      'requirement:create',
      'requirement:review',
      'project:checkin',
      'project:change',
      'issue:create',
      'issue:update',
      'software:review',
      'report:write'
    ]
  },
  {
    key: 'generalManager',
    label: '总经理',
    description: '审阅流程合规与整体交付节奏，给出需求与发布的最终审批结论，可查看全量数据。',
    focus: 'management',
    permissions: [
      'requirement:review',
      'project:change:decide',
      'project:viewAll',
      'issue:update',
      'software:review',
      'software:release',
      'report:viewAll'
    ]
  },
  {
    key: 'guest',
    label: '游客',
    description: '只读浏览与自己相关的需求、项目、Issue 与周报，可登记 Issue、录入需求。',
    focus: 'guest',
    permissions: ['requirement:create', 'issue:create']
  },
  {
    key: 'admin',
    label: '系统管理员',
    description: '维护角色、成员账号与审批流，拥有全部业务操作权限；业务数据默认只看到与自己相关的部分。',
    focus: 'default',
    permissions: ALL_PERMISSIONS.filter((key) => !GLOBAL_SCOPE_PERMISSIONS.includes(key))
  }
];

// 系统角色是唯一的角色词汇，直接决定权限、工作台关注点与人员身份展示
export const MEMBER_ROLE_KEYS = {
  罗川: 'roomLead',
  陈晨: 'developer',
  周扬: 'developer',
  谭静: 'developer',
  邹楠: 'developer',
  吴畏: 'developer',
  顾行: 'tester',
  岑野: 'tester',
  邵宁: 'generalManager',
  沈悦: 'guest',
  苏禾: 'guest',
  林一: 'admin'
};

// 角色默认不含、按账号单独开通的权限
export const MEMBER_EXTRA_PERMISSIONS = {
  陈晨: ['requirement:review', 'requirement:convert', 'project:create', 'project:change:decide']
};

// 角色目录收敛后，旧角色成员的归口
export const LEGACY_ROLE_KEYS = {
  scadaLead: 'roomLead',
  productOwner: 'developer',
  designer: 'guest',
  processEngineer: 'developer',
  equipmentEngineer: 'developer',
  operations: 'guest'
};

export function roleView(role) {
  const permissions = Array.isArray(role.permissions) ? role.permissions : safePermissions(role.permissions);
  const focus = focusKeyFor(role.focus);
  return {
    id: role.id,
    key: role.key,
    label: role.label,
    description: role.description || '',
    scope: role.scope,
    focus,
    focusLabel: WORKBENCH_FOCI[focus].label,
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
      focus: fallback.focus,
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
      focus: role.focus,
      permissions: [],
      accountStatus: 'disabled'
    };
  }
  return {
    name: member.name,
    color: member.color,
    roleKey: role.key,
    roleLabel: role.label,
    focus: role.focus,
    permissions: mergePermissions(role.permissions, account.extraPermissions),
    accountStatus: 'active'
  };
}

export function can(actor, permission) {
  if (!permission) return true;
  return actor.permissions.includes(permission);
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
 * 数据可见范围收敛：撤销非管理者的「查看全部」权限，并把室主任、总经理的工作台焦点
 * 升级为经营驾驶舱（仅在焦点仍是旧目录值时改写，不覆盖管理员的自定义）。
 */
export function convergeVisibilityGrants(db, now = new Date().toISOString()) {
  const roles = db.prepare('SELECT id, key, focus, permissions FROM systemRoles').all();
  const focusUpgrades = { roomLead: ['software', 'executive'], generalManager: ['executive'] };
  const managerRoleIds = new Set();

  for (const role of roles) {
    const isManager = GLOBAL_SCOPE_ROLE_KEYS.includes(role.key);
    if (isManager) managerRoleIds.add(role.id);
    const current = normalizePermissions(role.permissions);
    const kept = current.filter((key) => isManager || !GLOBAL_SCOPE_PERMISSIONS.includes(key));
    const wantedFocus = isManager && focusUpgrades[role.key]?.includes(role.focus) ? 'management' : role.focus;
    if (kept.length === current.length && wantedFocus === role.focus) continue;
    db.prepare('UPDATE systemRoles SET permissions = ?, focus = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(kept),
      wantedFocus,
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

/**
 * 工作台样式收敛为三种：把存量角色的旧关注点就地改写为 management / guest / default。
 * 只改 focus 与 updatedAt，权限、名称、说明等其它列保持原样。
 */
export function convergeWorkbenchFoci(db, now = new Date().toISOString()) {
  const builtinFocus = BUILTIN_ROLES.reduce((map, role) => ({ ...map, [role.key]: role.focus }), {});
  const rows = db.prepare('SELECT id, key, focus FROM systemRoles').all();
  let changed = 0;
  for (const role of rows) {
    if (WORKBENCH_FOCI[role.focus]) continue;
    const wanted = builtinFocus[role.key] || focusKeyFor(role.focus);
    db.prepare('UPDATE systemRoles SET focus = ?, updatedAt = ? WHERE id = ?').run(wanted, now, role.id);
    changed += 1;
  }
  return changed;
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
 * 保留角色同步新的名称/说明/关注点。已是新目录时不做任何改动，避免覆盖管理员的手工调整。
 */
export function alignRoleCatalog(db, now = new Date().toISOString()) {
  const rows = db.prepare('SELECT id, key, label, description, focus FROM systemRoles').all();
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const wantedKeys = BUILTIN_ROLES.map((role) => role.key);
  const legacyKeys = Object.keys(LEGACY_ROLE_KEYS);
  const needsAlign =
    rows.length !== wantedKeys.length ||
    rows.some((row) => !wantedKeys.includes(row.key)) ||
    BUILTIN_ROLES.some((role) => byKey.get(role.key)?.label !== role.label);
  if (!needsAlign) return false;

  db.exec('BEGIN');
  try {
    for (const role of BUILTIN_ROLES) {
      const existing = byKey.get(role.key);
      if (existing) {
        db.prepare('UPDATE systemRoles SET label = ?, description = ?, focus = ?, updatedAt = ? WHERE id = ?').run(
          role.label,
          role.description,
          role.focus,
          now,
          existing.id
        );
        continue;
      }
      const insert = db
        .prepare(
          `INSERT INTO systemRoles (key, label, description, scope, focus, permissions, createdAt, updatedAt)
           VALUES (?, ?, ?, 'system', ?, ?, ?, ?)`
        )
        .run(role.key, role.label, role.description, role.focus, JSON.stringify(normalizePermissions(role.permissions)), now, now);
      byKey.set(role.key, { id: Number(insert.lastInsertRowid), key: role.key });
    }

    const users = db.prepare('SELECT id, name, roleId FROM systemUsers').all();
    for (const user of users) {
      const current = rows.find((row) => row.id === user.roleId);
      if (!current || wantedKeys.includes(current.key)) continue;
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
    INSERT INTO systemRoles (key, label, description, scope, focus, permissions, createdAt, updatedAt)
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
        role.focus,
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
      const employeeId = `PMS-${String(index + 1).padStart(3, '0')}`;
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
