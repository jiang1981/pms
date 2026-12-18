import { Router } from 'express';
import { configValue, db } from './db.js';
import { auditWrite, emitActivity } from './audit-write.js';
import { BUILTIN_ROLES, PERMISSION_GROUPS } from './rbac.js';
import { hashPassword, passwordPolicyError, randomPassword, randomToken, sha256 } from './password.js';
import { provisionAccount, revokeUserSessions } from './auth.js';
import { revokeToken, revokeUserTokens } from './mcp-auth.js';
import { httpError, text } from './validate.js';
import { MEMBERS, assigneeColumns, assigneesOf, safeJson } from './domain.js';
import { assertDepartmentAllowed, departmentSubtree } from './data-scope.js';
import { syncRoleMenus } from './menus.js';
import { channelStatus } from './notification-service.js';

/**
 * P1 系统管理域（契约 pms-p1-system-contract §4/§6，附录 A.2 的 S1–S36）。
 * 只提供路由；鉴权、CSRF、审计上下文由 index.js 的中间件链统一提供。
 * 所有 handler 均为同步实现，异常交给 Express 错误中间件。
 */

const router = Router();

const DAY_MS = 24 * 3600 * 1000;
const TOKEN_MAX_PER_USER = 5;
const TOKEN_DEFAULT_TTL_DAYS = 90;
const TOKEN_MIN_TTL_DAYS = 7;
const TOKEN_MAX_TTL_DAYS = 365;

const nowIso = () => new Date().toISOString();

function listOf(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean);
  const parsed = safeJson(value, []);
  return Array.isArray(parsed) ? parsed.map((item) => String(item || '').trim()).filter(Boolean) : [];
}

function boolOf(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const raw = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  return fallback;
}

function idOf(req, field = 'id') {
  const id = Number(req.params?.[field]);
  if (!Number.isInteger(id) || id <= 0) throw httpError(404, '资源不存在', { code: 'NOT_FOUND' });
  return id;
}

/** 事务包装：写操作与审计、事件同事务，失败整体回滚 */
function withTransaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 保留原始错误 */
    }
    throw error;
  }
}

function pagingOf(query, { defaultSize = 20, maxSize = 100 } = {}) {
  const page = Math.max(1, Number.parseInt(String(query?.page ?? '1'), 10) || 1);
  const rawSize = Number.parseInt(String(query?.pageSize ?? defaultSize), 10);
  const pageSize = Math.min(maxSize, Math.max(1, Number.isFinite(rawSize) ? rawSize : defaultSize));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function boundOf(value, edge) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return edge === 'start' ? `${raw}T00:00:00.000Z` : `${raw}T23:59:59.999Z`;
  return raw;
}

/* ---------------- 权限目录 ---------------- */

/** 契约 §4.2 新增的三个权限码；rbac.js 的目录尚未收录时由本模块补齐 */
const P1_SYSTEM_PERMISSIONS = [
  { key: 'system:menu', label: '菜单管理', hint: '维护导航菜单树、排序与可见性' },
  { key: 'system:token', label: '令牌管理', hint: '查看并吊销全部 API 令牌' },
  { key: 'system:notify', label: '通知管理', hint: '维护通知模板、发件箱与死信' }
];

const PERMISSION_CATALOG = PERMISSION_GROUPS.map((group) =>
  group.key === 'system'
    ? {
        ...group,
        permissions: [
          ...group.permissions,
          ...P1_SYSTEM_PERMISSIONS.filter(
            (permission) => !group.permissions.some((existing) => existing.key === permission.key)
          )
        ]
      }
    : group
);

const ALL_PERMISSION_CODES = PERMISSION_CATALOG.flatMap((group) =>
  group.permissions.map((permission) => permission.key)
);

const PERMISSION_LABELS = {};
PERMISSION_CATALOG.forEach((group) => {
  group.permissions.forEach((permission) => {
    PERMISSION_LABELS[permission.key] = permission.label;
  });
});

const DATA_SCOPES = [
  { key: 'all', label: '全部', hint: '全部项目与全部部门数据' },
  { key: 'departmentAndSub', label: '本部门及下级', hint: '本部门与下级部门，加我负责/参与的部分' },
  { key: 'department', label: '本部门', hint: '本部门数据，加我负责/参与的部分' },
  { key: 'project', label: '项目关系', hint: '我负责或参与的项目' },
  { key: 'self', label: '仅本人负责', hint: '只看我负责的项目' }
];

const LEGACY_SCOPE_MAP = { involved: 'project', owned: 'self' };

function scopeOf(value, fallback = 'project') {
  const raw = String(value || '').trim();
  const mapped = LEGACY_SCOPE_MAP[raw] || raw;
  return DATA_SCOPES.some((scope) => scope.key === mapped) ? mapped : fallback;
}

const TOKEN_SCOPES = [
  { key: 'project:read', label: '项目只读', hint: '读取项目、任务与验收' },
  { key: 'project:write', label: '项目读写', hint: '创建与更新项目、任务' },
  { key: 'requirement:read', label: '需求只读', hint: '读取需求与评审记录' },
  { key: 'requirement:write', label: '需求读写', hint: '录入需求并提交评审' },
  { key: 'issue:read', label: 'Issue 只读', hint: '读取风险、缺陷与阻塞' },
  { key: 'issue:write', label: 'Issue 读写', hint: '登记与处理 Issue' },
  { key: 'software:read', label: '软件台账只读', hint: '读取上位机台账与版本' },
  { key: 'software:write', label: '软件台账读写', hint: '维护台账并登记版本' },
  { key: 'daily:read', label: '日报只读', hint: '读取日报与汇总' },
  { key: 'daily:write', label: '日报读写', hint: '编写并提交日报' },
  { key: 'workspace:create', label: '工作区创建', hint: '创建个人工作区' },
  { key: 'workspace:read', label: '临时工作区只读', hint: '查看工作区、浏览代码与设计稿' },
  { key: 'workspace:write', label: '临时工作区读写', hint: '创建/销毁工作区、克隆代码并提交设计稿草稿' },
  { key: 'approvals:read', label: '审批只读', hint: '只读审批实例与待办，不能做审批决策' },
  { key: 'links:read', label: '链路只读', hint: '读取需求/项目/问题/版本之间的关联链路' },
  { key: 'board:read', label: '部门看板只读', hint: '读取本部门项目看板与问题统计' },
  { key: 'weekly:read', label: '周报只读', hint: '读取项目周报与待确认事项' }
];

const TOKEN_SCOPE_KEYS = TOKEN_SCOPES.map((scope) => scope.key);

/**
 * scope → 必需权限（I8）：逐项显式映射，只读 scope 不能签出写权限。
 * `approvals:read` 只需登录（审批只读不要求审批权限），空数组表示不做权限校验。
 */
const TOKEN_SCOPE_REQUIRED_PERMISSIONS = {
  'project:read': ['project:viewAll', 'project:create', 'project:settings', 'project:task', 'project:checkin', 'project:change', 'project:change:decide', 'team:view'],
  'project:write': ['project:create', 'project:settings', 'project:task', 'project:change'],
  'requirement:read': ['requirement:create', 'requirement:review'],
  'requirement:write': ['requirement:create'],
  'issue:read': ['issue:create', 'issue:update'],
  'issue:write': ['issue:create', 'issue:update'],
  'software:read': ['software:manage', 'software:version', 'software:review', 'software:release'],
  'software:write': ['software:manage', 'software:version'],
  'daily:read': ['daily:write', 'daily:viewAll', 'project:checkin'],
  'daily:write': ['daily:write'],
  'workspace:create': ['project:task', 'project:checkin', 'daily:write'],
  'workspace:read': ['workspace:use'],
  'workspace:write': ['workspace:use'],
  'approvals:read': [],
  'links:read': ['requirement:create', 'project:task', 'project:settings', 'issue:create', 'issue:update'],
  'board:read': ['team:view', 'project:viewAll', 'team:manage'],
  'weekly:read': ['weekly:view', 'daily:viewAll', 'daily:write']
};

const NOTIFICATION_KINDS = [
  { key: 'approval', label: '审批' },
  { key: 'project', label: '项目' },
  { key: 'issue', label: 'Issue' },
  { key: 'daily', label: '日报' },
  { key: 'system', label: '系统' }
];

const NOTIFICATION_CHANNELS = ['inbox', 'im', 'email'];
const OFFBOARD_SCOPES = ['projects', 'tasks', 'approvals', 'departments', 'issues', 'members'];
const CLOSED_PROJECT_STATUSES = ['completed', 'aborted'];

/* ---------------- 权限判定 ---------------- */

function knownPermissions(value) {
  return Array.from(new Set(listOf(value).filter((key) => ALL_PERMISSION_CODES.includes(key))));
}

const PERSONAL_BLOCKED_PERMISSIONS = ['project:viewAll'];

function normalizeExtraPermissions(value) {
  return knownPermissions(value).filter((key) => !PERSONAL_BLOCKED_PERMISSIONS.includes(key));
}

function normalizeRolePermissionList(input, existing = null) {
  const list = knownPermissions(input);
  if (existing && existing.key === 'teamManager') {
    const keptGlobal = knownPermissions(existing.permissions).filter((key) =>
      ['project:viewAll', 'daily:viewAll'].includes(key)
    );
    return Array.from(new Set([...list, ...keptGlobal]));
  }
  return list.filter((key) => !PERSONAL_BLOCKED_PERMISSIONS.includes(key));
}

function mergePermissionList(rolePermissions, extraPermissions) {
  return Array.from(new Set([...knownPermissions(rolePermissions), ...knownPermissions(extraPermissions)]));
}

/**
 * 有效权限集合（契约 §4.5）：角色权限 ∪ 附加权限。
 * 兼容处理：内置 admin 角色按“全部业务权限”对待，避免 rbac.js 目录未收录新权限码时管理员被锁死。
 */
function effectivePermissionSet(req) {
  if (req.__p1Permissions) return req.__p1Permissions;
  const codes = new Set(listOf(req.actor?.permissions));
  const row = req.user
    ? db
        .prepare(
          `SELECT u.status, u.extraPermissions, r.key AS roleKey, r.permissions AS rolePermissions
           FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId WHERE u.id = ?`
        )
        .get(req.user.id)
    : null;
  if (row) {
    for (const code of listOf(row.rolePermissions)) codes.add(code);
    for (const code of listOf(row.extraPermissions)) codes.add(code);
    if (row.status === 'active' && row.roleKey === 'admin') {
      for (const code of ALL_PERMISSION_CODES) codes.add(code);
    }
  }
  req.__p1Permissions = codes;
  return codes;
}

function assertPermission(req, permission) {
  const owned = effectivePermissionSet(req);
  if (owned.has(permission)) return;
  const label = PERMISSION_LABELS[permission] || permission;
  throw httpError(
    403,
    `角色「${req.actor?.roleLabel || '未知'}」没有「${label}」权限，请联系系统管理员在系统设置中调整`,
    { code: 'FORBIDDEN' }
  );
}

function assertAnyPermission(req, permissions) {
  const owned = effectivePermissionSet(req);
  if (permissions.some((permission) => owned.has(permission))) return;
  throw httpError(403, `角色「${req.actor?.roleLabel || '未知'}」无法访问系统设置`, { code: 'FORBIDDEN' });
}

/**
 * 授予型接口的统一约束（B2）：可授予集合 = 操作者自身有效权限；
 * `system:*` 权限额外要求操作者具备 `system:role`。
 */
function assertCanGrantPermissions(req, permissions) {
  const wanted = Array.from(new Set((permissions || []).filter(Boolean)));
  if (!wanted.length) return;
  const owned = effectivePermissionSet(req);
  const outside = wanted.filter((permission) => !owned.has(permission));
  if (outside.length) {
    throw httpError(403, `不能授予自己不具备的权限：${outside.join('、')}`, {
      code: 'PERMISSION_GRANT_FORBIDDEN',
      details: { outside }
    });
  }
  const systemScoped = wanted.filter((permission) => permission.startsWith('system:'));
  if (systemScoped.length && !owned.has('system:role')) {
    throw httpError(403, '只有具备「角色与权限设置」权限的管理员可以授予系统权限', {
      code: 'PERMISSION_GRANT_FORBIDDEN',
      details: { systemScoped }
    });
  }
}

function isAdminPermissionSet(permissions) {
  const set = new Set(permissions);
  return set.has('system:user') && set.has('system:role');
}

/** 当前启用状态的管理员（有效权限含 system:user 与 system:role） */
function adminUserIds(roleOverride = null) {
  const rows = db
    .prepare(
      `SELECT u.id, u.status, u.roleId, u.extraPermissions, r.permissions AS rolePermissions
       FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId`
    )
    .all();
  const ids = [];
  for (const row of rows) {
    if (row.status !== 'active') continue;
    const rolePermissions =
      roleOverride && Number(roleOverride.roleId) === Number(row.roleId)
        ? roleOverride.permissions
        : row.rolePermissions;
    if (isAdminPermissionSet(mergePermissionList(rolePermissions, row.extraPermissions))) ids.push(Number(row.id));
  }
  return ids;
}

/** 单用户操作（停用/降权/删除）后必须仍有管理员 */
function assertKeepsAdminForUser(targetId, staysAdmin) {
  const others = adminUserIds().filter((id) => Number(id) !== Number(targetId)).length;
  if (others + (staysAdmin ? 1 : 0) > 0) return;
  throw httpError(409, '系统需要保留至少一位启用状态的系统管理员，请先为他人开放「角色与权限设置」与「成员账号管理」', {
    code: 'LAST_ADMIN_PROTECTED'
  });
}

/** 角色权限矩阵变更后必须仍有管理员 */
function assertKeepsAdminForRole(roleId, permissions) {
  const remaining = adminUserIds({ roleId, permissions });
  if (remaining.length) return;
  throw httpError(409, '该角色是最后一位系统管理员的权限来源，请先为他人开放「角色与权限设置」与「成员账号管理」', {
    code: 'LAST_ADMIN_PROTECTED'
  });
}

/* ---------------- 审计与事件 ---------------- */

function writeAudit(req, { action, entityType, entityId = '', target = '', detail = '', before = null, after = null }) {
  return auditWrite({
    actor: req.actorName || req.user?.name || 'system',
    actorId: req.user?.id ?? null,
    actorType: 'user',
    action,
    entityType,
    entityId: entityId === undefined || entityId === null ? '' : String(entityId),
    target,
    detail,
    before,
    after,
    requestId: req.auditContext?.requestId || '',
    ip: req.auditContext?.ip || ''
  });
}

function writeEvent(req, { type, scopeId, payload = {} }) {
  return emitActivity({
    scopeType: 'system',
    scopeId,
    type,
    actor: req.actorName || req.user?.name || 'system',
    actorType: 'user',
    payload
  });
}

/* ---------------- 视图构造 ---------------- */

const USER_SELECT = `SELECT u.*, r.key AS roleKey, r.label AS roleLabel, r.dataScope AS roleDataScope,
         r.permissions AS rolePermissions, d.name AS departmentName
  FROM systemUsers u
  JOIN systemRoles r ON r.id = u.roleId
  LEFT JOIN departments d ON d.id = u.departmentId`;

function userItem(row, lastAdminId = null) {
  const extraPermissions = normalizeExtraPermissions(row.extraPermissions);
  return {
    id: row.id,
    name: row.name,
    username: row.username || '',
    employeeId: row.employeeId || '',
    email: row.email || '',
    roleId: row.roleId,
    roleKey: row.roleKey,
    roleLabel: row.roleLabel,
    departmentId: row.departmentId ?? null,
    departmentName: row.departmentName ?? null,
    status: row.status,
    dataScope: scopeOf(row.roleDataScope),
    extraPermissions,
    permissionKeys: mergePermissionList(row.rolePermissions, extraPermissions),
    // B2：最后管理员由服务端按全量启用账号计算，不受当前筛选/分页影响
    lastAdmin: Boolean(lastAdminId) && Number(row.id) === Number(lastAdminId),
    isService: Boolean(row.isService),
    mustChangePassword: Boolean(row.mustChangePassword),
    lastActiveAt: row.lastActiveAt || null,
    lastLoginAt: row.lastLoginAt || null,
    createdAt: row.createdAt,
    offboardedAt: row.offboardedAt || null,
    offboardedBy: row.offboardedBy || '',
    offboardReason: row.offboardReason || '',
    inRoster: MEMBERS.some((member) => member.name === row.name)
  };
}

/** 全量自动范围下的唯一管理员 id；不唯一时返回 null */
function lastAdminIdOf() {
  const ids = adminUserIds();
  return ids.length === 1 ? ids[0] : null;
}

function loadUserById(id) {
  return db.prepare(`${USER_SELECT} WHERE u.id = ?`).get(Number(id)) || null;
}

function roleItem(role) {
  const permissions = knownPermissions(role.permissions);
  return {
    id: role.id,
    key: role.key,
    label: role.label,
    description: role.description || '',
    scope: role.scope,
    dataScope: scopeOf(role.dataScope),
    permissions,
    permissionCount: permissions.length,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt
  };
}

const BUILTIN_ROLE_ORDER = BUILTIN_ROLES.map((role) => role.key);

function roleItemsWithMembers() {
  const roles = db
    .prepare("SELECT * FROM systemRoles ORDER BY CASE scope WHEN 'system' THEN 0 ELSE 1 END, id")
    .all()
    .map(roleItem)
    .sort((left, right) => {
      const leftIndex = BUILTIN_ROLE_ORDER.indexOf(left.key);
      const rightIndex = BUILTIN_ROLE_ORDER.indexOf(right.key);
      if (leftIndex !== -1 && rightIndex !== -1) return leftIndex - rightIndex;
      if (leftIndex !== -1) return -1;
      if (rightIndex !== -1) return 1;
      return left.id - right.id;
    });
  const users = db
    .prepare(
      `SELECT u.name, u.status, r.key AS roleKey
       FROM systemUsers u JOIN systemRoles r ON r.id = u.roleId`
    )
    .all();
  return roles.map((role) => {
    const members = users.filter((user) => user.roleKey === role.key);
    return {
      ...role,
      members,
      memberCount: members.length,
      activeCount: members.filter((member) => member.status === 'active').length
    };
  });
}

function auditItem(row) {
  return {
    id: row.id,
    actor: row.actor,
    actorId: row.actorId ?? null,
    actorType: row.actorType || 'user',
    action: row.action,
    target: row.target || '',
    entityType: row.entityType || '',
    entityId: row.entityId || '',
    detail: row.detail || '',
    before: safeJson(row.beforeJson, {}),
    after: safeJson(row.afterJson, {}),
    ip: row.ip || '',
    requestId: row.requestId || '',
    createdAt: row.createdAt
  };
}

function rbacPayload() {
  return {
    permissionGroups: PERMISSION_CATALOG,
    roles: roleItemsWithMembers(),
    users: db.prepare(`${USER_SELECT} ORDER BY u.id`).all().map(userItem),
    audit: db
      .prepare('SELECT * FROM systemAuditLogs ORDER BY createdAt DESC, id DESC LIMIT 200')
      .all()
      .map(auditItem)
  };
}

function menuRolesOf(menuId) {
  return db
    .prepare(
      `SELECT r.id, r.key, r.label FROM roleMenus rm JOIN systemRoles r ON r.id = rm.roleId
       WHERE rm.menuId = ? ORDER BY r.id`
    )
    .all(Number(menuId));
}

function menuItem(row) {
  const roles = menuRolesOf(row.id);
  return {
    id: row.id,
    key: row.key,
    parentKey: row.parentKey || null,
    label: row.label,
    path: row.path || null,
    icon: row.icon || null,
    groupKey: row.groupKey || 'main',
    type: row.type || (row.path ? 'page' : 'group'),
    permissionKeys: listOf(row.permissionKeys),
    permissionMode: row.permissionMode === 'all' ? 'all' : 'any',
    sortOrder: Number(row.sortOrder) || 0,
    visible: row.visible === undefined ? true : boolOf(row.visible, true),
    status: row.status || 'active',
    roleIds: roles.map((role) => role.id),
    roleKeys: roles.map((role) => role.key),
    roleLabels: roles.map((role) => role.label),
    // 未绑定角色时只有管理员可见（menuTreeFor 对非 admin 要求 roleMenus 授权行）
    bindingHint: roles.length ? '' : '未绑定角色，仅管理员可见',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

/** L6：菜单图标只允许白名单内的 Lucide 图标名；未知值统一存空串，前端回退 Circle */
const MENU_ICON_KEYS = [
  'LayoutDashboard',
  'FolderKanban',
  'Inbox',
  'BookOpenText',
  'CircleAlert',
  'Cpu',
  'Bell',
  'UsersRound',
  'Gauge',
  'HeartPulse',
  'Users',
  'ClipboardCheck',
  'Settings',
  'GitBranch',
  'ListTree',
  'KeyRound',
  'Circle'
];

function normalizeMenuIcon(value) {
  const icon = text(value);
  return MENU_ICON_KEYS.includes(icon) ? icon : '';
}

function menuPayload() {
  const items = db.prepare('SELECT * FROM menus ORDER BY sortOrder, id').all().map(menuItem);
  const nodes = new Map(items.map((item) => [item.key, { ...item, children: [] }]));
  const roots = [];
  for (const node of nodes.values()) {
    if (!node.parentKey) {
      roots.push(node);
      continue;
    }
    const parent = nodes.get(node.parentKey);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sortTree = (list) =>
    list
      .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
      .map((node) => ({ ...node, children: sortTree(node.children) }));
  return { items, tree: sortTree(roots), iconOptions: MENU_ICON_KEYS };
}

/* ---------------- 影响面与交接 ---------------- */

function impactOf(row) {
  const name = row.name;
  const userId = Number(row.id);
  const stamp = nowIso();
  const ownedProjects = db
    .prepare(
      `SELECT id, code, name, status FROM projects
       WHERE owner = ? AND status NOT IN ('completed','aborted') ORDER BY id`
    )
    .all(name)
    .map((project) => ({ id: project.id, code: project.code, name: project.name, status: project.status }));
  const openTasks = db
    .prepare('SELECT COUNT(*) AS count FROM tasks WHERE progress < 100 AND (assignee = ? OR assignees LIKE ?)')
    .get(name, `%${name}%`).count;
  const pendingApprovals = db
    .prepare(
      `SELECT COUNT(*) AS count FROM approvalNodes n
       JOIN approvalNodeReviewers rv ON rv.nodeId = n.id
       JOIN approvalInstances i ON i.id = n.instanceId
       WHERE n.status = 'pending' AND i.status = 'running' AND rv.userName = ?`
    )
    .get(name).count;
  const managedDepartments = db
    .prepare('SELECT id, name FROM departments WHERE managerId = ? ORDER BY id')
    .all(userId);
  const ownedIssues = db
    .prepare("SELECT COUNT(*) AS count FROM issues WHERE owner = ? AND status IN ('open','in_progress')")
    .get(name).count;
  const projectMemberships = db
    .prepare('SELECT COUNT(*) AS count FROM projectMembers WHERE userId = ? OR userName = ?')
    .get(userId, name).count;
  const tokens = db
    .prepare(
      `SELECT COUNT(*) AS count FROM apiTokens
       WHERE userId = ? AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt > ?)`
    )
    .get(userId, stamp).count;
  const sessions = db
    .prepare(
      `SELECT COUNT(*) AS count FROM authSessions
       WHERE userId = ? AND revokedAt IS NULL AND absoluteExpiresAt > ? AND idleExpiresAt > ?`
    )
    .get(userId, stamp, stamp).count;
  const impact = {
    ownedProjects,
    openTasks: Number(openTasks),
    pendingApprovals: Number(pendingApprovals),
    managedDepartments,
    ownedIssues: Number(ownedIssues),
    projectMemberships: Number(projectMemberships),
    tokens: Number(tokens),
    sessions: Number(sessions)
  };
  const blocking =
    ownedProjects.length > 0 ||
    impact.openTasks > 0 ||
    impact.pendingApprovals > 0 ||
    managedDepartments.length > 0 ||
    impact.ownedIssues > 0;
  return { impact, blocking };
}

function revokeSessionsOf(userId) {
  const stamp = nowIso();
  const count = db
    .prepare('SELECT COUNT(*) AS count FROM authSessions WHERE userId = ? AND revokedAt IS NULL')
    .get(Number(userId)).count;
  revokeUserSessions(Number(userId));
  db.prepare('UPDATE systemUsers SET updatedAt = ? WHERE id = ?').run(stamp, Number(userId));
  return Number(count || 0);
}

function resolveTransferUser(value, target) {
  const raw = typeof value === 'number' ? String(value) : text(value);
  if (!raw) return null;
  let row = null;
  if (/^\d+$/.test(raw)) row = loadUserById(Number(raw));
  if (!row) row = db.prepare(`${USER_SELECT} WHERE u.name = ?`).get(raw) || null;
  if (!row) throw httpError(400, '接收人不存在，请重新选择', { code: 'VALIDATION_ERROR', field: 'transferTo' });
  if (row.status !== 'active') {
    throw httpError(400, '接收人账号未启用，无法接收工作', { code: 'VALIDATION_ERROR', field: 'transferTo' });
  }
  if (target && Number(row.id) === Number(target.id)) {
    throw httpError(400, '接收人不能是本人', { code: 'VALIDATION_ERROR', field: 'transferTo' });
  }
  return row;
}

function syncProjectOwnerMember(projectId, toRow, stamp) {
  const ownerRow = db
    .prepare("SELECT id FROM projectMembers WHERE projectId = ? AND role = 'owner'")
    .get(projectId);
  if (!ownerRow) {
    const clash = db
      .prepare('SELECT id FROM projectMembers WHERE projectId = ? AND (userId = ? OR userName = ?)')
      .get(projectId, toRow.id, toRow.name);
    if (clash) {
      db.prepare("UPDATE projectMembers SET role = 'owner', userId = ?, userName = ?, updatedAt = ? WHERE id = ?").run(
        toRow.id,
        toRow.name,
        stamp,
        clash.id
      );
      return;
    }
    db.prepare(
      `INSERT INTO projectMembers (projectId, userId, userName, role, addedBy, createdAt, updatedAt)
       VALUES (?, ?, ?, 'owner', 'offboard', ?, ?)`
    ).run(projectId, toRow.id, toRow.name, stamp, stamp);
    return;
  }
  const clash = db
    .prepare("SELECT id FROM projectMembers WHERE projectId = ? AND role <> 'owner' AND (userId = ? OR userName = ?)")
    .get(projectId, toRow.id, toRow.name);
  if (clash) db.prepare('DELETE FROM projectMembers WHERE id = ?').run(clash.id);
  db.prepare('UPDATE projectMembers SET userId = ?, userName = ?, updatedAt = ? WHERE id = ?').run(
    toRow.id,
    toRow.name,
    stamp,
    ownerRow.id
  );
}

/** 离职交接：一个事务内转移项目/任务/审批节点/部门负责人/Issue/项目成员 */
function transferOwnedWork(fromRow, toRow, scope) {
  const from = fromRow.name;
  const to = toRow.name;
  const stamp = nowIso();
  const result = { projects: 0, tasks: 0, approvals: 0, departments: 0, issues: 0, members: 0 };

  if (scope.includes('projects') || scope.includes('members')) {
    const projects = db.prepare('SELECT id FROM projects WHERE owner = ?').all(from);
    for (const project of projects) {
      if (scope.includes('projects')) {
        db.prepare('UPDATE projects SET owner = ?, updatedAt = ? WHERE id = ?').run(to, stamp, project.id);
        result.projects += 1;
      }
      if (scope.includes('members')) {
        syncProjectOwnerMember(project.id, toRow, stamp);
        result.members += 1;
      }
    }
  }

  if (scope.includes('tasks')) {
    const tasks = db
      .prepare('SELECT id, assignee, assignees FROM tasks WHERE assignee = ? OR assignees LIKE ?')
      .all(from, `%${from}%`);
    for (const task of tasks) {
      const names = assigneesOf(task);
      if (task.assignee !== from && !names.includes(from)) continue;
      const next = Array.from(new Set(names.map((name) => (name === from ? to : name))));
      const columns = assigneeColumns({ assignee: next[0] ?? null, assignees: next });
      db.prepare('UPDATE tasks SET assignee = ?, assignees = ?, updatedAt = ? WHERE id = ?').run(
        columns.assignee,
        columns.assignees,
        stamp,
        task.id
      );
      result.tasks += 1;
    }
  }

  if (scope.includes('departments')) {
    const changes = db
      .prepare('UPDATE departments SET managerId = ?, updatedAt = ? WHERE managerId = ?')
      .run(toRow.id, stamp, fromRow.id);
    result.departments = Number(changes.changes || 0);
  }

  if (scope.includes('issues')) {
    const changes = db
      .prepare("UPDATE issues SET owner = ?, updatedAt = ? WHERE owner = ? AND status IN ('open','in_progress')")
      .run(to, stamp, from);
    result.issues = Number(changes.changes || 0);
  }

  if (scope.includes('approvals')) {
    // I1：决策与收件箱读取不同事实源，交接必须同时改写 approvalNodes.reviewers JSON，
    // 否则新负责人能在收件箱看到待办但点通过会被判定为非候选人。
    let changedNodes = 0;
    const pendingNodes = db
      .prepare("SELECT id, reviewers, delegatedFrom FROM approvalNodes WHERE status = 'pending'")
      .all();
    const updateNode = db.prepare('UPDATE approvalNodes SET reviewers = ?, delegatedFrom = ?, updatedAt = ? WHERE id = ?');
    for (const node of pendingNodes) {
      const reviewers = safeJson(node.reviewers, []);
      if (!reviewers.includes(from)) continue;
      const next = Array.from(new Set(reviewers.map((name) => (name === from ? to : name))));
      const delegatedFrom = safeJson(node.delegatedFrom, {});
      if (delegatedFrom[from] !== undefined && delegatedFrom[to] === undefined) delegatedFrom[to] = delegatedFrom[from];
      updateNode.run(JSON.stringify(next), JSON.stringify(delegatedFrom), stamp, node.id);
      changedNodes += 1;
    }
    db.prepare(
      `INSERT OR IGNORE INTO approvalNodeReviewers (nodeId, userName, source)
       SELECT rv.nodeId, ?, 'transferred' FROM approvalNodeReviewers rv
       JOIN approvalNodes n ON n.id = rv.nodeId
       WHERE rv.userName = ? AND n.status = 'pending'`
    ).run(to, from);
    const removed = db
      .prepare(
        `DELETE FROM approvalNodeReviewers
         WHERE userName = ? AND nodeId IN (SELECT id FROM approvalNodes WHERE status = 'pending')`
      )
      .run(from);
    result.approvals = Math.max(changedNodes, Number(removed.changes || 0));
  }

  if (scope.includes('members')) {
    const rows = db
      .prepare("SELECT id, projectId FROM projectMembers WHERE userName = ? AND role <> 'owner'")
      .all(from);
    for (const row of rows) {
      const clash = db
        .prepare('SELECT id FROM projectMembers WHERE projectId = ? AND (userId = ? OR userName = ?)')
        .get(row.projectId, toRow.id, to);
      if (clash) db.prepare('DELETE FROM projectMembers WHERE id = ?').run(row.id);
      else
        db.prepare('UPDATE projectMembers SET userId = ?, userName = ?, updatedAt = ? WHERE id = ?').run(
          toRow.id,
          to,
          stamp,
          row.id
        );
      result.members += 1;
    }
  }

  return result;
}

/* ---------------- S1–S9 用户 ---------------- */

function resolveDepartmentId(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw httpError(400, 'departmentId 取值不合法', { code: 'VALIDATION_ERROR', field: 'departmentId' });
  }
  const row = db.prepare('SELECT id, name, status FROM departments WHERE id = ?').get(id);
  if (!row) throw httpError(400, '部门不存在，请重新选择', { code: 'VALIDATION_ERROR', field: 'departmentId' });
  if (String(row.status || 'active') !== 'active') {
    throw httpError(400, `部门「${row.name}」已停用，不能分配新用户`, {
      code: 'DEPARTMENT_DISABLED',
      field: 'departmentId'
    });
  }
  return id;
}

function assertNameAvailable(name, excludeId = null) {
  const row = db
    .prepare('SELECT id FROM systemUsers WHERE name = ? AND (? IS NULL OR id <> ?)')
    .get(name, excludeId, excludeId);
  if (row) throw httpError(409, `${name} 已有账号，请直接调整角色或状态`, { code: 'USER_EXISTS', field: 'name' });
}

function assertUsernameAvailable(username, excludeId = null) {
  const row = db
    .prepare('SELECT id FROM systemUsers WHERE lower(username) = lower(?) AND (? IS NULL OR id <> ?)')
    .get(username, excludeId, excludeId);
  if (row) throw httpError(409, `登录名「${username}」已被占用，请更换`, { code: 'USER_EXISTS', field: 'username' });
}

function normalizeUsernameInput(value) {
  const raw = text(value);
  if (!raw) return '';
  if (!/^[A-Za-z][A-Za-z0-9._-]{1,63}$/.test(raw)) {
    throw httpError(400, '登录名需为 2–64 位字母开头的字母、数字、下划线、点或短横线', {
      code: 'VALIDATION_ERROR',
      field: 'username'
    });
  }
  return raw;
}

function roleRowById(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, '请选择角色', { code: 'VALIDATION_ERROR', field: 'roleId' });
  const role = db.prepare('SELECT * FROM systemRoles WHERE id = ?').get(id);
  if (!role) throw httpError(400, '请选择有效角色', { code: 'VALIDATION_ERROR', field: 'roleId' });
  return role;
}

function assertPasswordStrength(password, { username = '', name = '' } = {}) {
  const policyError = passwordPolicyError(password, { username, name });
  if (policyError) {
    throw httpError(400, policyError, { code: 'PASSWORD_POLICY_VIOLATION', field: 'password' });
  }
  return password;
}

router.get('/api/system/users', (req, res) => {
  assertPermission(req, 'system:user');
  const { page, pageSize, offset } = pagingOf(req.query);
  const conditions = [];
  const args = [];

  const keyword = text(req.query.keyword);
  if (keyword) {
    conditions.push('(u.name LIKE ? OR u.username LIKE ? OR u.employeeId LIKE ? OR u.email LIKE ?)');
    const like = `%${keyword}%`;
    args.push(like, like, like, like);
  }
  const roleId = Number(req.query.roleId);
  if (Number.isInteger(roleId) && roleId > 0) {
    conditions.push('u.roleId = ?');
    args.push(roleId);
  }
  const departmentId = Number(req.query.departmentId);
  if (Number.isInteger(departmentId) && departmentId > 0) {
    conditions.push('u.departmentId = ?');
    args.push(departmentId);
  }
  const status = text(req.query.status);
  if (status) {
    if (!['active', 'disabled', 'service'].includes(status)) {
      throw httpError(400, '状态筛选只能是 active、disabled 或 service', {
        code: 'VALIDATION_ERROR',
        field: 'status'
      });
    }
    conditions.push('u.status = ?');
    args.push(status);
  }

  const clause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM systemUsers u ${clause}`).get(...args).count || 0);
  const lastAdminId = lastAdminIdOf();
  const items = db
    .prepare(`${USER_SELECT} ${clause} ORDER BY u.id LIMIT ? OFFSET ?`)
    .all(...args, pageSize, offset)
    .map((row) => userItem(row, lastAdminId));

  const monthStart = `${new Date().toISOString().slice(0, 7)}-01T00:00:00.000Z`;
  const counts = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN status = 'disabled' THEN 1 ELSE 0 END) AS disabled,
         SUM(CASE WHEN roleId IS NOT NULL THEN 1 ELSE 0 END) AS withRole,
         SUM(CASE WHEN roleId IS NULL THEN 1 ELSE 0 END) AS withoutRole,
         SUM(CASE WHEN status = 'active' AND createdAt >= ? THEN 1 ELSE 0 END) AS newThisMonth
       FROM systemUsers WHERE COALESCE(isService, 0) = 0`
    )
    .get(monthStart);

  res.setHeader('Cache-Control', 'no-store');
  res.json({
    items,
    users: items,
    total,
    page,
    pageSize,
    roles: roleItemsWithMembers(),
    permissionGroups: PERMISSION_CATALOG,
    counts: {
      total: Number(counts.total || 0),
      active: Number(counts.active || 0),
      disabled: Number(counts.disabled || 0),
      withRole: Number(counts.withRole || 0),
      withoutRole: Number(counts.withoutRole || 0),
      newThisMonth: Number(counts.newThisMonth || 0)
    }
  });
});

router.post('/api/system/users', (req, res) => {
  assertPermission(req, 'system:user');
  const body = req.body || {};
  const name = text(body.name);
  if (name.length < 2) throw httpError(400, '请填写成员姓名', { code: 'VALIDATION_ERROR', field: 'name' });
  const role = roleRowById(body.roleId);
  const departmentId = resolveDepartmentId(body.departmentId);
  const extraPermissions = normalizeExtraPermissions(body.extraPermissions);
  // B2：新建账号时授予额外权限同样受“不得超出自身权限”约束
  if (extraPermissions.length) {
    assertPermission(req, 'system:role');
    assertCanGrantPermissions(req, extraPermissions);
  }
  if (isAdminPermissionSet(knownPermissions(role.permissions)) && !effectivePermissionSet(req).has('system:role')) {
    throw httpError(403, '只有具备「角色与权限设置」权限的管理员可以分配管理员角色', {
      code: 'PERMISSION_GRANT_FORBIDDEN'
    });
  }
  const employeeId = text(body.employeeId);
  const email = text(body.email);

  assertNameAvailable(name);
  const wantedUsername = normalizeUsernameInput(body.username);
  if (wantedUsername) assertUsernameAvailable(wantedUsername);

  const passwordMode = text(body.passwordMode) || 'generate';
  if (!['generate', 'manual'].includes(passwordMode)) {
    throw httpError(400, '密码模式只能是 generate 或 manual', { code: 'VALIDATION_ERROR', field: 'passwordMode' });
  }

  let username = wantedUsername;
  let password = '';
  let passwordHash = '';
  if (passwordMode === 'manual') {
    if (!username) throw httpError(400, '手动设置密码时必须填写登录名', { code: 'VALIDATION_ERROR', field: 'username' });
    password = assertPasswordStrength(typeof body.password === 'string' ? body.password : '', { username, name });
    passwordHash = hashPassword(password);
  } else if (username) {
    password = randomPassword(16);
    passwordHash = hashPassword(password);
  } else {
    const credential = provisionAccount({ name, employeeId });
    username = credential.username;
    password = credential.password;
    passwordHash = credential.passwordHash;
  }

  const stamp = nowIso();
  const created = withTransaction(() => {
    const result = db
      .prepare(
        `INSERT INTO systemUsers
           (name, employeeId, email, roleId, extraPermissions, status, username, passwordHash,
            passwordUpdatedAt, mustChangePassword, departmentId, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 1, ?, ?, ?)`
      )
      .run(
        name,
        employeeId,
        email,
        role.id,
        JSON.stringify(extraPermissions),
        username,
        passwordHash,
        stamp,
        departmentId,
        stamp,
        stamp
      );
    const id = Number(result.lastInsertRowid);
    writeAudit(req, {
      action: 'create_user',
      entityType: 'user',
      entityId: id,
      target: name,
      detail: `分配角色「${role.label}」${departmentId ? ` · 部门 #${departmentId}` : ''}${
        extraPermissions.length ? ` · 附加 ${extraPermissions.length} 项权限` : ''
      }`,
      before: null,
      after: { name, username, roleId: role.id, departmentId, status: 'active', extraPermissions }
    });
    writeEvent(req, { type: 'system.user.created', scopeId: `user:${id}`, payload: { name, username, roleId: role.id } });
    return loadUserById(id);
  });

  res.status(201).json({ user: userItem(created, lastAdminIdOf()), initialPassword: password, ...rbacPayload() });
});

router.get('/api/system/users/:id', (req, res) => {
  assertPermission(req, 'system:user');
  const row = loadUserById(idOf(req));
  if (!row) throw httpError(404, '账号不存在', { code: 'NOT_FOUND' });
  const { impact, blocking } = impactOf(row);
  const audit = db
    .prepare(
      `SELECT * FROM systemAuditLogs
       WHERE (entityType = 'user' AND entityId = ?) OR target = ?
       ORDER BY createdAt DESC, id DESC LIMIT 20`
    )
    .all(String(row.id), row.name)
    .map(auditItem);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ user: userItem(row, lastAdminIdOf()), impact, blocking, audit });
});

router.patch('/api/system/users/:id', (req, res) => {
  assertPermission(req, 'system:user');
  const existing = loadUserById(idOf(req));
  if (!existing) throw httpError(404, '账号不存在', { code: 'NOT_FOUND' });
  if (existing.isService) throw httpError(409, '服务账号由部署配置维护，不能在界面调整', { code: 'CONFLICT' });

  const body = req.body || {};
  const isSelf = Number(existing.id) === Number(req.user.id);
  const role = body.roleId === undefined ? roleRowById(existing.roleId) : roleRowById(body.roleId);
  const status = body.status === undefined ? existing.status : text(body.status);
  if (!['active', 'disabled'].includes(status)) {
    throw httpError(400, '账号状态只能是启用或停用', { code: 'VALIDATION_ERROR', field: 'status' });
  }
  const roleChanged = Number(role.id) !== Number(existing.roleId);
  const statusChanged = status !== existing.status;
  if (isSelf && (roleChanged || statusChanged)) {
    throw httpError(409, '不能调整当前登录账号的角色或状态，请让另一位管理员代为操作', {
      code: 'USER_SELF_OPERATION'
    });
  }

  const name = body.name === undefined ? existing.name : text(body.name);
  if (!name || name.length < 2) throw httpError(400, '请填写成员姓名', { code: 'VALIDATION_ERROR', field: 'name' });
  if (name !== existing.name) assertNameAvailable(name, existing.id);

  const departmentId =
    body.departmentId === undefined ? existing.departmentId ?? null : resolveDepartmentId(body.departmentId);
  // S3.3：主部门是唯一真相源，改主部门时不能绕过团队归属校验，
  // 否则同一人会同时出现在两套部门口径里（团队成员 vs 用户主部门）。
  if (String(existing.departmentId ?? '') !== String(departmentId ?? '')) {
    const conflicts = db
      .prepare(
        `SELECT t.id, t.name, t.departmentId
         FROM teamMembers m JOIN teams t ON t.id = m.teamId
         WHERE m.userId = ? AND t.departmentId IS NOT NULL`
      )
      .all(existing.id)
      .filter((team) => Number(team.departmentId) !== Number(departmentId ?? 0));
    if (conflicts.length) {
      throw httpError(
        409,
        `「${existing.name}」仍归属团队「${conflicts.map((team) => team.name).join('、')}」，其部门与目标主部门不一致；请先调整团队归属或移出团队`,
        {
          code: 'DEPARTMENT_MISMATCH',
          details: {
            teams: conflicts.map((team) => ({
              id: Number(team.id),
              name: team.name,
              departmentId: Number(team.departmentId)
            }))
          }
        }
      );
    }
  }
  const extraPermissions =
    body.extraPermissions === undefined
      ? normalizeExtraPermissions(existing.extraPermissions)
      : normalizeExtraPermissions(body.extraPermissions);
  const beforeExtra = normalizeExtraPermissions(existing.extraPermissions);
  const extraChanged = beforeExtra.join(',') !== extraPermissions.join(',');

  // B2：角色与附加权限属于权限授予，只有 system:role 可改；自改一律禁止（含附加权限）
  if (roleChanged || extraChanged) {
    assertPermission(req, 'system:role');
    if (isSelf) {
      throw httpError(409, '不能调整当前登录账号的角色或权限，请让另一位管理员代为操作', {
        code: 'USER_SELF_OPERATION'
      });
    }
    if (extraChanged) assertCanGrantPermissions(req, extraPermissions.filter((key) => !beforeExtra.includes(key)));
  }

  const staysAdmin =
    status === 'active' && isAdminPermissionSet(mergePermissionList(role.permissions, extraPermissions));
  const wasAdmin =
    existing.status === 'active' &&
    isAdminPermissionSet(mergePermissionList(existing.rolePermissions, existing.extraPermissions));
  if (wasAdmin && !staysAdmin) assertKeepsAdminForUser(existing.id, false);

  const stamp = nowIso();
  let sessionsRevoked = 0;
  let tokensRevoked = 0;
  withTransaction(() => {
    db.prepare(
      `UPDATE systemUsers SET name = ?, employeeId = ?, email = ?, roleId = ?, departmentId = ?,
         extraPermissions = ?, status = ?, offboardedAt = ?, updatedAt = ?
       WHERE id = ?`
    ).run(
      name,
      body.employeeId === undefined ? existing.employeeId : text(body.employeeId),
      body.email === undefined ? existing.email : text(body.email),
      role.id,
      departmentId,
      JSON.stringify(extraPermissions),
      status,
      status === 'active' ? null : existing.offboardedAt || null,
      stamp,
      existing.id
    );
    if (existing.status === 'active' && status !== 'active') {
      sessionsRevoked = revokeSessionsOf(existing.id);
      tokensRevoked = Number(
        revokeUserTokens(existing.id, { by: req.user.name, reason: 'user_disabled' }) || 0
      );
    }
    const beforeExtra = normalizeExtraPermissions(existing.extraPermissions);
    writeAudit(req, {
      action: 'update_user',
      entityType: 'user',
      entityId: existing.id,
      target: name,
      detail: [
        roleChanged ? `角色 ${existing.roleLabel} → ${role.label}` : `角色保持 ${role.label}`,
        statusChanged ? `状态 ${existing.status} → ${status}` : '',
        String(existing.departmentId ?? '') !== String(departmentId ?? '')
          ? `部门 ${existing.departmentId ?? '未分配'} → ${departmentId ?? '未分配'}`
          : '',
        beforeExtra.join(',') !== extraPermissions.join(',') ? `附加权限 ${extraPermissions.length} 项` : ''
      ]
        .filter(Boolean)
        .join(' · '),
      before: {
        name: existing.name,
        employeeId: existing.employeeId,
        email: existing.email,
        roleId: existing.roleId,
        departmentId: existing.departmentId ?? null,
        status: existing.status,
        extraPermissions: beforeExtra
      },
      after: {
        name,
        employeeId: body.employeeId === undefined ? existing.employeeId : text(body.employeeId),
        email: body.email === undefined ? existing.email : text(body.email),
        roleId: role.id,
        departmentId,
        status,
        extraPermissions
      }
    });
    if (statusChanged) {
      writeEvent(req, {
        type: status === 'active' ? 'system.user.enabled' : 'system.user.disabled',
        scopeId: `user:${existing.id}`,
        payload: { name, status, sessionsRevoked, tokensRevoked }
      });
    } else {
      writeEvent(req, {
        type: 'system.user.updated',
        scopeId: `user:${existing.id}`,
        payload: { name, roleId: role.id, departmentId }
      });
    }
  });

  res.json({ ...rbacPayload(), user: userItem(loadUserById(existing.id), lastAdminIdOf()), sessionsRevoked, tokensRevoked });
});

router.post('/api/system/users/:id/reset-password', (req, res) => {
  assertPermission(req, 'system:user');
  const existing = loadUserById(idOf(req));
  if (!existing) throw httpError(404, '账号不存在', { code: 'NOT_FOUND' });
  if (existing.isService) throw httpError(409, '服务账号没有可重置的密码', { code: 'CONFLICT' });

  const body = req.body || {};
  const mode = text(body.mode) || 'generate';
  if (!['generate', 'manual'].includes(mode)) {
    throw httpError(400, '重置方式只能是 generate 或 manual', { code: 'VALIDATION_ERROR', field: 'mode' });
  }
  let password = '';
  if (mode === 'manual') {
    password = assertPasswordStrength(typeof body.password === 'string' ? body.password : '', {
      username: existing.username || '',
      name: existing.name
    });
  } else {
    password = randomPassword(16);
  }

  const stamp = nowIso();
  let sessionsRevoked = 0;
  let tokensRevoked = 0;
  withTransaction(() => {
    db.prepare(
      `UPDATE systemUsers SET passwordHash = ?, passwordUpdatedAt = ?, mustChangePassword = 1,
         failedLoginCount = 0, lockedUntil = NULL, updatedAt = ? WHERE id = ?`
    ).run(hashPassword(password), stamp, stamp, existing.id);
    sessionsRevoked = revokeSessionsOf(existing.id);
    tokensRevoked = Number(revokeUserTokens(existing.id, { by: req.user.name, reason: 'password_reset' }) || 0);
    writeAudit(req, {
      action: 'reset_password',
      entityType: 'user',
      entityId: existing.id,
      target: existing.name,
      detail: `重置临时密码并撤销 ${sessionsRevoked} 个会话与 ${tokensRevoked} 个令牌`,
      before: null,
      after: { mustChangePassword: true, sessionsRevoked, tokensRevoked }
    });
    writeEvent(req, {
      type: 'system.user.password_reset',
      scopeId: `user:${existing.id}`,
      payload: { name: existing.name, sessionsRevoked, tokensRevoked }
    });
  });

  const payload = { ok: true, userId: existing.id, mustChangePassword: true, sessionsRevoked, tokensRevoked };
  if (mode === 'generate') payload.initialPassword = password;
  res.json(payload);
});

router.get('/api/system/users/:id/impact', (req, res) => {
  assertPermission(req, 'system:user');
  const row = loadUserById(idOf(req));
  if (!row) throw httpError(404, '账号不存在', { code: 'NOT_FOUND' });
  const { impact, blocking } = impactOf(row);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ impact, blocking });
});

router.post('/api/system/users/:id/status', (req, res) => {
  assertPermission(req, 'system:user');
  const existing = loadUserById(idOf(req));
  if (!existing) throw httpError(404, '账号不存在', { code: 'NOT_FOUND' });
  if (existing.isService) throw httpError(409, '服务账号由部署配置维护，不能在界面调整', { code: 'CONFLICT' });

  const body = req.body || {};
  const status = text(body.status);
  if (!['active', 'disabled'].includes(status)) {
    throw httpError(400, '账号状态只能是启用或停用', { code: 'VALIDATION_ERROR', field: 'status' });
  }
  const reason = text(body.reason);
  const force = boolOf(body.force, false);

  if (status === 'disabled') {
    if (Number(existing.id) === Number(req.user.id)) {
      throw httpError(409, '不能停用当前登录账号，请让另一位管理员代为操作', { code: 'USER_SELF_OPERATION' });
    }
    const wasAdmin =
      existing.status === 'active' &&
      isAdminPermissionSet(mergePermissionList(existing.rolePermissions, existing.extraPermissions));
    if (wasAdmin) assertKeepsAdminForUser(existing.id, false);

    const transferRow = body.transferTo === undefined ? null : resolveTransferUser(body.transferTo, existing);
    if (!transferRow) {
      const { impact, blocking } = impactOf(existing);
      if (blocking && !force) {
        throw httpError(409, '该账号还有在途工作，请先做离职交接或确认强制停用', {
          code: 'USER_HAS_OPEN_WORK',
          details: { impact }
        });
      }
    }

    const stamp = nowIso();
    let sessionsRevoked = 0;
    let tokensRevoked = 0;
    let transferred = null;
    withTransaction(() => {
      if (transferRow) transferred = transferOwnedWork(existing, transferRow, OFFBOARD_SCOPES.slice());
      db.prepare(
        `UPDATE systemUsers SET status = 'disabled', offboardReason = ?, updatedAt = ? WHERE id = ?`
      ).run(reason || existing.offboardReason || '', stamp, existing.id);
      sessionsRevoked = revokeSessionsOf(existing.id);
      tokensRevoked = Number(revokeUserTokens(existing.id, { by: req.user.name, reason: 'user_disabled' }) || 0);
      writeAudit(req, {
        action: 'update_user_status',
        entityType: 'user',
        entityId: existing.id,
        target: existing.name,
        detail: `停用账号${reason ? ` · 原因：${reason}` : ''}${force && !transferRow ? ' · 强制停用' : ''}${
          transferRow ? ` · 交接给 ${transferRow.name}` : ''
        }`,
        before: { status: existing.status },
        after: { status: 'disabled', reason, transferTo: transferRow?.name || '', sessionsRevoked, tokensRevoked }
      });
      writeEvent(req, {
        type: 'system.user.disabled',
        scopeId: `user:${existing.id}`,
        payload: { name: existing.name, reason, transferTo: transferRow?.name || '', sessionsRevoked, tokensRevoked }
      });
    });
    res.json({
      user: userItem(loadUserById(existing.id), lastAdminIdOf()),
      status: 'disabled',
      sessionsRevoked,
      tokensRevoked,
      transferred
    });
    return;
  }

  const stamp = nowIso();
  withTransaction(() => {
    db.prepare(
      `UPDATE systemUsers SET status = 'active', offboardedAt = NULL, offboardedBy = '', offboardReason = '',
         failedLoginCount = 0, lockedUntil = NULL, updatedAt = ? WHERE id = ?`
    ).run(stamp, existing.id);
    writeAudit(req, {
      action: 'update_user_status',
      entityType: 'user',
      entityId: existing.id,
      target: existing.name,
      detail: '启用账号',
      before: { status: existing.status },
      after: { status: 'active' }
    });
    writeEvent(req, {
      type: 'system.user.enabled',
      scopeId: `user:${existing.id}`,
      payload: { name: existing.name }
    });
  });
  res.json({ user: userItem(loadUserById(existing.id), lastAdminIdOf()), status: 'active' });
});

router.post('/api/system/users/:id/offboard', (req, res) => {
  assertPermission(req, 'system:user');
  const existing = loadUserById(idOf(req));
  if (!existing) throw httpError(404, '账号不存在', { code: 'NOT_FOUND' });
  if (existing.isService) throw httpError(409, '服务账号不能离职交接', { code: 'CONFLICT' });
  if (Number(existing.id) === Number(req.user.id)) {
    throw httpError(409, '不能对当前登录账号做离职交接，请让另一位管理员代为操作', { code: 'USER_SELF_OPERATION' });
  }

  const body = req.body || {};
  const reason = text(body.reason);
  const transferRow = resolveTransferUser(body.transferTo, existing);
  if (!transferRow) {
    throw httpError(400, '请选择在职的接收人', { code: 'VALIDATION_ERROR', field: 'transferTo' });
  }
  const rawScope = Array.isArray(body.scope) && body.scope.length ? body.scope.map(String) : OFFBOARD_SCOPES.slice();
  const unknownScope = rawScope.filter((item) => !OFFBOARD_SCOPES.includes(item));
  if (unknownScope.length) {
    throw httpError(400, `交接范围不支持：${unknownScope.join('、')}`, {
      code: 'VALIDATION_ERROR',
      field: 'scope',
      details: { allowed: OFFBOARD_SCOPES }
    });
  }
  const scope = Array.from(new Set(rawScope));

  const wasAdmin =
    existing.status === 'active' &&
    isAdminPermissionSet(mergePermissionList(existing.rolePermissions, existing.extraPermissions));
  if (wasAdmin) assertKeepsAdminForUser(existing.id, false);

  const stamp = nowIso();
  let transferred = null;
  let sessionsRevoked = 0;
  let tokensRevoked = 0;
  withTransaction(() => {
    transferred = transferOwnedWork(existing, transferRow, scope);
    db.prepare(
      `UPDATE systemUsers SET status = 'disabled', offboardedAt = ?, offboardedBy = ?, offboardReason = ?,
         updatedAt = ? WHERE id = ?`
    ).run(stamp, req.user.name, reason, stamp, existing.id);
    sessionsRevoked = revokeSessionsOf(existing.id);
    tokensRevoked = Number(revokeUserTokens(existing.id, { by: req.user.name, reason: 'user_offboarded' }) || 0);
    writeAudit(req, {
      action: 'offboard_user',
      entityType: 'user',
      entityId: existing.id,
      target: existing.name,
      detail: `离职交接给 ${transferRow.name}（${scope.join('、')}）${reason ? ` · 原因：${reason}` : ''}`,
      before: { status: existing.status, owner: existing.name },
      after: { status: 'disabled', transferTo: transferRow.name, scope, transferred, sessionsRevoked, tokensRevoked }
    });
    writeEvent(req, {
      type: 'system.user.offboarded',
      scopeId: `user:${existing.id}`,
      payload: { name: existing.name, transferTo: transferRow.name, scope, transferred }
    });
  });

  res.json({
    transferred,
    disabled: true,
    sessionsRevoked,
    tokensRevoked,
    user: userItem(loadUserById(existing.id), lastAdminIdOf())
  });
});

router.delete('/api/system/users/:id', (req, res) => {
  assertPermission(req, 'system:user');
  const existing = loadUserById(idOf(req));
  if (!existing) throw httpError(404, '账号不存在', { code: 'NOT_FOUND' });
  if (Number(existing.id) === Number(req.user.id)) {
    throw httpError(409, '不能删除当前登录账号', { code: 'USER_SELF_OPERATION' });
  }
  if (existing.isService) throw httpError(409, '服务账号由部署配置维护，不能删除', { code: 'CONFLICT' });

  const wasAdmin =
    existing.status === 'active' &&
    isAdminPermissionSet(mergePermissionList(existing.rolePermissions, existing.extraPermissions));
  if (wasAdmin) assertKeepsAdminForUser(existing.id, false);

  const references = {
    projects: Number(db.prepare('SELECT COUNT(*) AS count FROM projects WHERE owner = ?').get(existing.name).count),
    tasks: Number(
      db
        .prepare('SELECT COUNT(*) AS count FROM tasks WHERE assignee = ? OR assignees LIKE ?')
        .get(existing.name, `%${existing.name}%`).count
    ),
    issues: Number(
      db
        .prepare('SELECT COUNT(*) AS count FROM issues WHERE owner = ? OR reporter = ?')
        .get(existing.name, existing.name).count
    ),
    requirements: Number(
      db
        .prepare('SELECT COUNT(*) AS count FROM requirements WHERE proposer = ? OR reviewer = ?')
        .get(existing.name, existing.name).count
    ),
    software: Number(
      db.prepare('SELECT COUNT(*) AS count FROM controlSoftware WHERE owner = ?').get(existing.name).count
    ),
    dailyReports: Number(
      db.prepare('SELECT COUNT(*) AS count FROM dailyReports WHERE author = ?').get(existing.name).count
    ),
    approvals: Number(
      db.prepare('SELECT COUNT(*) AS count FROM approvalNodeReviewers WHERE userName = ?').get(existing.name).count
    ),
    departments: Number(
      db.prepare('SELECT COUNT(*) AS count FROM departments WHERE managerId = ?').get(existing.id).count
    ),
    memberships: Number(
      db
        .prepare('SELECT COUNT(*) AS count FROM projectMembers WHERE userId = ? OR userName = ?')
        .get(existing.id, existing.name).count
    )
  };
  const totalReferences = Object.values(references).reduce((sum, value) => sum + value, 0);
  if (totalReferences > 0) {
    throw httpError(409, `${existing.name} 在业务数据中仍有引用，建议改为「停用」以保留流程留痕`, {
      code: 'USER_IN_USE',
      details: { references }
    });
  }

  withTransaction(() => {
    db.prepare('DELETE FROM systemUsers WHERE id = ?').run(existing.id);
    writeAudit(req, {
      action: 'delete_user',
      entityType: 'user',
      entityId: existing.id,
      target: existing.name,
      detail: '删除账号（无业务引用）',
      before: { name: existing.name, username: existing.username, roleId: existing.roleId, status: existing.status },
      after: null
    });
    writeEvent(req, {
      type: 'system.user.deleted',
      scopeId: `user:${existing.id}`,
      payload: { name: existing.name }
    });
  });

  res.json(rbacPayload());
});

/* ---------------- S10–S15 角色与权限 ---------------- */

function assertDataScope(value) {
  const scope = String(value || '').trim();
  if (!DATA_SCOPES.some((item) => item.key === scope)) {
    throw httpError(400, `数据范围只能是 ${DATA_SCOPES.map((item) => item.key).join(' / ')}`, {
      code: 'DATA_SCOPE_INVALID',
      field: 'dataScope'
    });
  }
  return scope;
}

function assertKnownPermissions(input) {
  const raw = listOf(input);
  const unknown = raw.filter((key) => !ALL_PERMISSION_CODES.includes(key));
  if (unknown.length) {
    throw httpError(400, `未知权限码：${unknown.join('、')}`, {
      code: 'PERMISSION_UNKNOWN',
      field: 'permissions',
      details: { unknown }
    });
  }
  return Array.from(new Set(raw));
}

router.get('/api/system/roles', (req, res) => {
  assertPermission(req, 'system:role');
  const roles = roleItemsWithMembers();
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    roles,
    permissionGroups: PERMISSION_CATALOG,
    dataScopes: DATA_SCOPES,
    tokenScopes: TOKEN_SCOPES,
    ...rbacPayload()
  });
});

router.post('/api/system/roles', (req, res) => {
  assertPermission(req, 'system:role');
  const body = req.body || {};
  const label = text(body.label);
  if (label.length < 2) throw httpError(400, '请填写角色名称', { code: 'VALIDATION_ERROR', field: 'label' });
  const dataScope = assertDataScope(body.dataScope ?? 'project');
  assertKnownPermissions(body.permissions);
  const permissions = normalizeRolePermissionList(body.permissions);
  if (!permissions.length) {
    throw httpError(400, '至少需要勾选一项权限', { code: 'VALIDATION_ERROR', field: 'permissions' });
  }
  assertCanGrantPermissions(req, permissions);

  const inputKey = text(body.key);
  let key = inputKey;
  if (!key) key = `custom-${Date.now().toString(36)}`;
  if (!/^[A-Za-z][A-Za-z0-9_-]{1,40}$/.test(key)) {
    throw httpError(400, '角色标识需为 2–41 位字母、数字、下划线或短横线，且以字母开头', {
      code: 'VALIDATION_ERROR',
      field: 'key'
    });
  }
  if (db.prepare('SELECT id FROM systemRoles WHERE key = ?').get(key)) {
    throw httpError(409, `角色标识「${key}」已存在`, { code: 'CONFLICT', field: 'key' });
  }

  const stamp = nowIso();
  const created = withTransaction(() => {
    const result = db
      .prepare(
        `INSERT INTO systemRoles (key, label, description, scope, dataScope, permissions, createdAt, updatedAt)
         VALUES (?, ?, ?, 'custom', ?, ?, ?, ?)`
      )
      .run(key, label, text(body.description), dataScope, JSON.stringify(permissions), stamp, stamp);
    const id = Number(result.lastInsertRowid);
    // S0-6：新角色按权限同步菜单绑定，避免登录后侧栏为空
    const menuCount = syncRoleMenus(db, id, permissions);
    writeAudit(req, {
      action: 'create_role',
      entityType: 'role',
      entityId: id,
      target: label,
      detail: `授予 ${permissions.length} 项权限，数据范围 ${dataScope}，同步 ${menuCount} 个菜单`,
      before: null,
      after: { key, label, dataScope, permissions, menus: menuCount }
    });
    writeEvent(req, {
      type: 'system.role.created',
      scopeId: `role:${id}`,
      payload: { key, label, dataScope, permissionCount: permissions.length, menuCount }
    });
    return roleItem(db.prepare('SELECT * FROM systemRoles WHERE id = ?').get(id));
  });

  res.status(201).json({ role: created, ...rbacPayload() });
});

router.patch('/api/system/roles/:id', (req, res) => {
  assertPermission(req, 'system:role');
  const id = idOf(req);
  const existing = db.prepare('SELECT * FROM systemRoles WHERE id = ?').get(id);
  if (!existing) throw httpError(404, '角色不存在', { code: 'NOT_FOUND' });

  const body = req.body || {};
  const label = body.label === undefined ? existing.label : text(body.label);
  if (label.length < 2) throw httpError(400, '请填写角色名称', { code: 'VALIDATION_ERROR', field: 'label' });
  const dataScope =
    body.dataScope === undefined ? scopeOf(existing.dataScope) : assertDataScope(body.dataScope);
  if (body.permissions !== undefined) assertKnownPermissions(body.permissions);
  const permissions =
    body.permissions === undefined
      ? knownPermissions(existing.permissions)
      : normalizeRolePermissionList(body.permissions, existing);
  if (!permissions.length) {
    throw httpError(400, '角色至少需要保留一项权限', { code: 'VALIDATION_ERROR', field: 'permissions' });
  }

  const before = knownPermissions(existing.permissions);
  const grantedAdminBefore = isAdminPermissionSet(before);
  const grantsAdminAfter = isAdminPermissionSet(permissions);
  if (grantedAdminBefore && !grantsAdminAfter) assertKeepsAdminForRole(existing.id, permissions);

  const added = permissions.filter((key) => !before.includes(key));
  const removed = before.filter((key) => !permissions.includes(key));
  assertCanGrantPermissions(req, added);
  const stamp = nowIso();
  withTransaction(() => {
    db.prepare(
      'UPDATE systemRoles SET label = ?, description = ?, dataScope = ?, permissions = ?, updatedAt = ? WHERE id = ?'
    ).run(
      label,
      body.description === undefined ? existing.description : text(body.description),
      dataScope,
      JSON.stringify(permissions),
      stamp,
      existing.id
    );
    // S0-6：权限变化后补齐菜单绑定（只追加，权限过滤仍由 menuTreeFor 负责）
    const menuCount = syncRoleMenus(db, existing.id, permissions);
    writeAudit(req, {
      action: 'update_role',
      entityType: 'role',
      entityId: existing.id,
      target: label,
      detail: [
        added.length ? `新增 ${added.map((key) => PERMISSION_LABELS[key] || key).join('、')}` : '',
        removed.length ? `移除 ${removed.map((key) => PERMISSION_LABELS[key] || key).join('、')}` : '',
        scopeOf(existing.dataScope) !== dataScope ? `数据范围 ${scopeOf(existing.dataScope)} → ${dataScope}` : '',
        menuCount ? `同步菜单 ${menuCount} 个` : ''
      ]
        .filter(Boolean)
        .join(' · ') || '更新角色名称或说明',
      before: { label: existing.label, dataScope: scopeOf(existing.dataScope), permissions: before },
      after: { label, dataScope, permissions, menus: menuCount }
    });
    writeEvent(req, {
      type: added.length || removed.length ? 'system.role.permissions_changed' : 'system.role.updated',
      scopeId: `role:${existing.id}`,
      payload: { key: existing.key, added, removed, dataScope }
    });
  });

  res.json({ role: roleItem(db.prepare('SELECT * FROM systemRoles WHERE id = ?').get(existing.id)), ...rbacPayload() });
});

router.put('/api/system/roles/:id/permissions', (req, res) => {
  assertPermission(req, 'system:role');
  const id = idOf(req);
  const existing = db.prepare('SELECT * FROM systemRoles WHERE id = ?').get(id);
  if (!existing) throw httpError(404, '角色不存在', { code: 'NOT_FOUND' });

  const body = req.body || {};
  assertKnownPermissions(body.permissions);
  const permissions = normalizeRolePermissionList(body.permissions, existing);
  if (!permissions.length) {
    throw httpError(400, '角色至少需要保留一项权限', { code: 'VALIDATION_ERROR', field: 'permissions' });
  }
  const dataScopeBefore = scopeOf(existing.dataScope);
  const dataScope = body.dataScope === undefined ? dataScopeBefore : assertDataScope(body.dataScope);

  const before = knownPermissions(existing.permissions);
  if (isAdminPermissionSet(before) && !isAdminPermissionSet(permissions)) {
    assertKeepsAdminForRole(existing.id, permissions);
  }

  const added = permissions.filter((key) => !before.includes(key));
  const removed = before.filter((key) => !permissions.includes(key));
  assertCanGrantPermissions(req, added);
  const stamp = nowIso();
  withTransaction(() => {
    db.prepare('UPDATE systemRoles SET permissions = ?, dataScope = ?, updatedAt = ? WHERE id = ?').run(
      JSON.stringify(permissions),
      dataScope,
      stamp,
      existing.id
    );
    // S0-6：权限矩阵保存后同步菜单绑定，保证侧栏与权限一致
    const menuCount = syncRoleMenus(db, existing.id, permissions);
    writeAudit(req, {
      action: 'update_role_permissions',
      entityType: 'role',
      entityId: existing.id,
      target: existing.label,
      detail: [
        added.length ? `新增 ${added.map((key) => PERMISSION_LABELS[key] || key).join('、')}` : '',
        removed.length ? `移除 ${removed.map((key) => PERMISSION_LABELS[key] || key).join('、')}` : '',
        dataScope !== dataScopeBefore ? `数据范围 ${dataScopeBefore} → ${dataScope}` : '',
        menuCount ? `同步菜单 ${menuCount} 个` : ''
      ]
        .filter(Boolean)
        .join(' · ') || '权限矩阵未变化',
      before: { permissions: before, dataScope: dataScopeBefore },
      after: { permissions, dataScope, menus: menuCount }
    });
    writeEvent(req, {
      type: 'system.role.permissions_changed',
      scopeId: `role:${existing.id}`,
      payload: { key: existing.key, added, removed, dataScopeBefore, dataScopeAfter: dataScope }
    });
  });

  res.json({ role: roleItem(db.prepare('SELECT * FROM systemRoles WHERE id = ?').get(existing.id)), ...rbacPayload() });
});

router.delete('/api/system/roles/:id', (req, res) => {
  assertPermission(req, 'system:role');
  const id = idOf(req);
  const existing = db.prepare('SELECT * FROM systemRoles WHERE id = ?').get(id);
  if (!existing) throw httpError(404, '角色不存在', { code: 'NOT_FOUND' });
  if (existing.scope === 'system') {
    throw httpError(409, '内置角色不能删除，可以调整权限或另建自定义角色', { code: 'ROLE_BUILTIN' });
  }
  const memberCount = Number(
    db.prepare('SELECT COUNT(*) AS count FROM systemUsers WHERE roleId = ?').get(existing.id).count || 0
  );
  if (memberCount > 0) {
    throw httpError(409, `「${existing.label}」下还有 ${memberCount} 位成员，请先重新分配`, {
      code: 'ROLE_IN_USE',
      details: { memberCount }
    });
  }
  const permissions = knownPermissions(existing.permissions);
  if (isAdminPermissionSet(permissions)) assertKeepsAdminForRole(existing.id, []);

  withTransaction(() => {
    db.prepare('DELETE FROM systemRoles WHERE id = ?').run(existing.id);
    writeAudit(req, {
      action: 'delete_role',
      entityType: 'role',
      entityId: existing.id,
      target: existing.label,
      detail: '删除自定义角色',
      before: { key: existing.key, label: existing.label, dataScope: scopeOf(existing.dataScope), permissions },
      after: null
    });
    writeEvent(req, {
      type: 'system.role.deleted',
      scopeId: `role:${existing.id}`,
      payload: { key: existing.key, label: existing.label }
    });
  });

  res.json(rbacPayload());
});

router.get('/api/system/permissions', (req, res) => {
  assertAnyPermission(req, ['system:role', 'system:user']);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    groups: PERMISSION_CATALOG,
    permissionGroups: PERMISSION_CATALOG,
    dataScopes: DATA_SCOPES,
    tokenScopes: TOKEN_SCOPES,
    permissions: ALL_PERMISSION_CODES
  });
});

/* ---------------- S16–S20 菜单 ---------------- */

const MENU_KEY_PATTERN = /^[a-z][a-z0-9-]{1,40}$/;

function loadMenu(id) {
  const row = db.prepare('SELECT * FROM menus WHERE id = ?').get(Number(id));
  if (!row) throw httpError(404, '菜单不存在', { code: 'NOT_FOUND' });
  return row;
}

/** 菜单类型与路径规则：group 无路径、page 必须有路径、action 只承载权限码 */
function resolveMenuTypeAndPath(type, path) {
  const value = String(type || '').trim();
  if (!['group', 'page', 'action'].includes(value)) {
    throw httpError(400, '菜单类型只能是 group / page / action', { code: 'VALIDATION_ERROR', field: 'type' });
  }
  const rawPath = String(path || '').trim();
  if (value === 'page') {
    if (!rawPath) throw httpError(400, '页面菜单必须填写路径', { code: 'VALIDATION_ERROR', field: 'path' });
    if (!rawPath.startsWith('/')) {
      throw httpError(400, '页面路径必须以 / 开头', { code: 'VALIDATION_ERROR', field: 'path' });
    }
    return { type: value, path: rawPath };
  }
  if (value === 'group' && rawPath) {
    throw httpError(400, '分组菜单不承载路径，请改用页面类型', { code: 'VALIDATION_ERROR', field: 'path' });
  }
  return { type: value, path: null };
}

function assertMenuPathUnique(path, excludeId = null) {
  if (!path) return;
  const row = db
    .prepare('SELECT id FROM menus WHERE path = ? AND (? IS NULL OR id <> ?)')
    .get(path, excludeId, excludeId);
  if (row) throw httpError(409, `路径「${path}」已被其他菜单占用`, { code: 'MENU_PATH_DUPLICATE', field: 'path' });
}

function menuParentExists(parentKey) {
  if (!parentKey) return;
  const row = db.prepare('SELECT id FROM menus WHERE key = ?').get(parentKey);
  if (!row) throw httpError(400, `父级菜单「${parentKey}」不存在`, { code: 'VALIDATION_ERROR', field: 'parentKey' });
}

/**
 * 菜单角色绑定（B3）：接受 roleIds / roleKeys；
 * 未提交（undefined）返回 null 表示“保持原绑定”，空数组表示“清空绑定”。
 */
function resolveMenuRoleIds(body) {
  const hasIds = body.roleIds !== undefined;
  const hasKeys = body.roleKeys !== undefined;
  if (!hasIds && !hasKeys) return null;
  const raw = hasIds ? listOf(body.roleIds) : [];
  const keys = hasKeys ? listOf(body.roleKeys) : [];
  const ids = new Set();
  for (const value of raw) {
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) {
      throw httpError(400, `角色 #${value} 不合法`, { code: 'VALIDATION_ERROR', field: 'roleIds' });
    }
    const row = db.prepare('SELECT id FROM systemRoles WHERE id = ?').get(id);
    if (!row) throw httpError(400, `角色 #${id} 不存在`, { code: 'VALIDATION_ERROR', field: 'roleIds' });
    ids.add(id);
  }
  for (const key of keys) {
    const row = db.prepare('SELECT id FROM systemRoles WHERE key = ?').get(key);
    if (!row) throw httpError(400, `角色「${key}」不存在`, { code: 'VALIDATION_ERROR', field: 'roleKeys' });
    ids.add(Number(row.id));
  }
  return [...ids];
}

function bindMenuRoles(menuId, roleIds) {
  db.prepare('DELETE FROM roleMenus WHERE menuId = ?').run(Number(menuId));
  const insert = db.prepare('INSERT OR IGNORE INTO roleMenus (roleId, menuId) VALUES (?, ?)');
  for (const roleId of roleIds || []) insert.run(Number(roleId), Number(menuId));
}

/** 用 overrides（key → parentKey）重算父链，检测成环 */
function menusWouldCycle(overrides) {
  const all = db.prepare('SELECT key, parentKey FROM menus').all();
  const parentOf = new Map(all.map((row) => [row.key, row.parentKey || null]));
  for (const [key, parent] of overrides) parentOf.set(key, parent || null);
  for (const key of parentOf.keys()) {
    const seen = new Set();
    let cursor = key;
    while (cursor) {
      if (seen.has(cursor)) return true;
      seen.add(cursor);
      cursor = parentOf.get(cursor) || null;
    }
  }
  return false;
}

router.put('/api/system/menus/order', (req, res) => {
  assertPermission(req, 'system:menu');
  const body = req.body || {};
  if (!Array.isArray(body.items) || !body.items.length) {
    throw httpError(400, '请提交完整的同级顺序', { code: 'VALIDATION_ERROR', field: 'items' });
  }
  const existing = new Map(db.prepare('SELECT * FROM menus').all().map((row) => [row.id, row]));
  const overrides = new Map();
  const ordered = [];
  body.items.forEach((item, index) => {
    const id = Number(item?.id);
    if (!Number.isInteger(id) || !existing.has(id)) {
      throw httpError(400, `菜单 #${item?.id} 不存在`, { code: 'VALIDATION_ERROR', field: 'items' });
    }
    const row = existing.get(id);
    const parentKey =
      item.parentKey === undefined ? row.parentKey || null : String(item.parentKey || '').trim() || null;
    menuParentExists(parentKey);
    overrides.set(row.key, parentKey);
    const sortOrder = Number(item.sortOrder);
    ordered.push({ id, key: row.key, parentKey, sortOrder: Number.isFinite(sortOrder) ? sortOrder : index + 1 });
  });
  if (menusWouldCycle(overrides)) {
    throw httpError(400, '菜单父子关系不能成环', { code: 'MENU_CYCLE', field: 'items' });
  }

  const stamp = nowIso();
  withTransaction(() => {
    for (const item of ordered) {
      db.prepare('UPDATE menus SET parentKey = ?, sortOrder = ?, updatedAt = ? WHERE id = ?').run(
        item.parentKey,
        item.sortOrder,
        stamp,
        item.id
      );
    }
    writeAudit(req, {
      action: 'reorder_menus',
      entityType: 'menu',
      entityId: ordered.map((item) => item.key).join(','),
      target: '菜单排序',
      detail: `重排 ${ordered.length} 个菜单`,
      before: null,
      after: { order: ordered.map((item) => ({ key: item.key, parentKey: item.parentKey, sortOrder: item.sortOrder })) }
    });
    writeEvent(req, {
      type: 'system.menu.reordered',
      scopeId: 'menu:order',
      payload: { count: ordered.length }
    });
  });

  res.json(menuPayload());
});

router.get('/api/system/menus', (req, res) => {
  assertPermission(req, 'system:menu');
  res.setHeader('Cache-Control', 'no-store');
  res.json(menuPayload());
});

router.post('/api/system/menus', (req, res) => {
  assertPermission(req, 'system:menu');
  const body = req.body || {};
  const key = text(body.key);
  if (!MENU_KEY_PATTERN.test(key)) {
    throw httpError(400, '菜单标识需为 2–41 位小写字母、数字或短横线，且以小写字母开头', {
      code: 'VALIDATION_ERROR',
      field: 'key'
    });
  }
  if (db.prepare('SELECT id FROM menus WHERE key = ?').get(key)) {
    throw httpError(409, `菜单标识「${key}」已存在`, { code: 'CONFLICT', field: 'key' });
  }
  const label = text(body.label);
  if (label.length < 2) throw httpError(400, '请填写菜单名称', { code: 'VALIDATION_ERROR', field: 'label' });
  const parentKey = text(body.parentKey) || null;
  menuParentExists(parentKey);
  const shape = resolveMenuTypeAndPath(body.type ?? 'page', body.path);
  assertMenuPathUnique(shape.path);
  const permissionKeys = assertKnownPermissions(body.permissionKeys ?? []);
  const permissionMode = text(body.permissionMode) === 'all' ? 'all' : 'any';
  const sortOrder = Number(body.sortOrder);
  const visible = boolOf(body.visible, true) ? 1 : 0;
  const status = text(body.status) === 'disabled' ? 'disabled' : 'active';
  // B3：新建菜单可直接绑定角色；未绑定则只有管理员可见（bindingHint 提示）
  const roleIds = resolveMenuRoleIds(body);
  const stamp = nowIso();

  const created = withTransaction(() => {
    const result = db
      .prepare(
        `INSERT INTO menus (key, parentKey, label, path, icon, groupKey, sortOrder, permissionKeys,
           permissionMode, visible, type, status, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        key,
        parentKey,
        label,
        shape.path,
        normalizeMenuIcon(body.icon),
        text(body.groupKey) || 'main',
        Number.isFinite(sortOrder) ? sortOrder : 0,
        JSON.stringify(permissionKeys),
        permissionMode,
        visible,
        shape.type,
        status,
        stamp,
        stamp
      );
    const id = Number(result.lastInsertRowid);
    if (roleIds && roleIds.length) bindMenuRoles(id, roleIds);
    writeAudit(req, {
      action: 'create_menu',
      entityType: 'menu',
      entityId: id,
      target: label,
      detail: `新建菜单 ${key}（${shape.type}${shape.path ? ` · ${shape.path}` : ''}${
        roleIds && roleIds.length ? ` · 绑定 ${roleIds.length} 个角色` : ' · 未绑定角色'
      }）`,
      before: null,
      after: { key, parentKey, label, type: shape.type, path: shape.path, permissionKeys, visible, roleIds: roleIds || [] }
    });
    writeEvent(req, { type: 'system.menu.created', scopeId: `menu:${id}`, payload: { key, label } });
    return menuItem(db.prepare('SELECT * FROM menus WHERE id = ?').get(id));
  });

  res.status(201).json({ menu: created, ...menuPayload() });
});

router.patch('/api/system/menus/:id', (req, res) => {
  assertPermission(req, 'system:menu');
  const existing = loadMenu(idOf(req));
  const body = req.body || {};
  if (body.key !== undefined && text(body.key) !== existing.key) {
    throw httpError(400, '菜单标识不允许修改，如需更换请新建菜单', { code: 'VALIDATION_ERROR', field: 'key' });
  }
  if (body.label !== undefined && text(body.label).length < 2) {
    throw httpError(400, '请填写菜单名称', { code: 'VALIDATION_ERROR', field: 'label' });
  }
  const label = body.label === undefined ? existing.label : text(body.label);
  const parentKey =
    body.parentKey === undefined ? existing.parentKey || null : String(body.parentKey || '').trim() || null;
  if (parentKey === existing.key) {
    throw httpError(400, '父级菜单不能是自身', { code: 'MENU_CYCLE', field: 'parentKey' });
  }
  menuParentExists(parentKey);
  const type = body.type === undefined ? existing.type || (existing.path ? 'page' : 'group') : body.type;
  const rawPath = body.path === undefined ? existing.path : body.path;
  const shape = resolveMenuTypeAndPath(type, rawPath);
  assertMenuPathUnique(shape.path, existing.id);
  const permissionKeys =
    body.permissionKeys === undefined ? listOf(existing.permissionKeys) : assertKnownPermissions(body.permissionKeys);
  const permissionMode =
    body.permissionMode === undefined
      ? existing.permissionMode === 'all'
        ? 'all'
        : 'any'
      : text(body.permissionMode) === 'all'
        ? 'all'
        : 'any';
  const sortOrderRaw = Number(body.sortOrder);
  const sortOrder = body.sortOrder === undefined || !Number.isFinite(sortOrderRaw) ? existing.sortOrder : sortOrderRaw;
  const visible = body.visible === undefined ? existing.visible : boolOf(body.visible, true) ? 1 : 0;
  const status =
    body.status === undefined ? existing.status || 'active' : text(body.status) === 'disabled' ? 'disabled' : 'active';

  if (parentKey && menusWouldCycle(new Map([[existing.key, parentKey]]))) {
    throw httpError(400, '菜单父子关系不能成环', { code: 'MENU_CYCLE', field: 'parentKey' });
  }
  const roleIds = resolveMenuRoleIds(body);

  const stamp = nowIso();
  const updated = withTransaction(() => {
    db.prepare(
      `UPDATE menus SET parentKey = ?, label = ?, path = ?, icon = ?, groupKey = ?, sortOrder = ?,
         permissionKeys = ?, permissionMode = ?, visible = ?, type = ?, status = ?, updatedAt = ?
       WHERE id = ?`
    ).run(
      parentKey,
      label,
      shape.path,
      body.icon === undefined ? existing.icon : normalizeMenuIcon(body.icon),
      body.groupKey === undefined ? existing.groupKey : text(body.groupKey) || 'main',
      sortOrder,
      JSON.stringify(permissionKeys),
      permissionMode,
      visible,
      shape.type,
      status,
      stamp,
      existing.id
    );
    if (roleIds) bindMenuRoles(existing.id, roleIds);
    writeAudit(req, {
      action: 'update_menu',
      entityType: 'menu',
      entityId: existing.id,
      target: label,
      detail: [
        existing.parentKey !== parentKey ? `父级 ${existing.parentKey || '根'} → ${parentKey || '根'}` : '',
        (existing.path || '') !== (shape.path || '') ? `路径 ${existing.path || '无'} → ${shape.path || '无'}` : '',
        (existing.type || '') !== shape.type ? `类型 ${existing.type || '未设置'} → ${shape.type}` : '',
        Number(existing.visible ? 1 : 0) !== visible ? `可见 ${visible ? '开启' : '关闭'}` : '',
        (existing.status || 'active') !== status ? `状态 → ${status}` : ''
      ]
        .filter(Boolean)
        .join(' · ') || '更新菜单字段',
      before: {
        parentKey: existing.parentKey || null,
        label: existing.label,
        path: existing.path || null,
        type: existing.type || null,
        permissionKeys: listOf(existing.permissionKeys),
        visible: Boolean(existing.visible),
        status: existing.status || 'active'
      },
      after: {
        parentKey,
        label,
        path: shape.path,
        type: shape.type,
        permissionKeys,
        visible: Boolean(visible),
        status
      }
    });
    writeEvent(req, {
      type: 'system.menu.updated',
      scopeId: `menu:${existing.id}`,
      payload: { key: existing.key, label, status }
    });
    return menuItem(db.prepare('SELECT * FROM menus WHERE id = ?').get(existing.id));
  });

  res.json({ menu: updated, ...menuPayload() });
});

router.delete('/api/system/menus/:id', (req, res) => {
  assertPermission(req, 'system:menu');
  const existing = loadMenu(idOf(req));
  const children = db.prepare('SELECT COUNT(*) AS count FROM menus WHERE parentKey = ?').get(existing.key).count;
  const bindings = db.prepare('SELECT COUNT(*) AS count FROM roleMenus WHERE menuId = ?').get(existing.id).count;
  if (Number(children) > 0 || Number(bindings) > 0) {
    throw httpError(409, '该菜单还有子菜单或角色绑定，建议改为「停用」', {
      code: 'MENU_IN_USE',
      details: { children: Number(children), roleMenus: Number(bindings) }
    });
  }

  withTransaction(() => {
    db.prepare('DELETE FROM menus WHERE id = ?').run(existing.id);
    writeAudit(req, {
      action: 'delete_menu',
      entityType: 'menu',
      entityId: existing.id,
      target: existing.label,
      detail: `删除菜单 ${existing.key}`,
      before: { key: existing.key, label: existing.label, path: existing.path || null },
      after: null
    });
    writeEvent(req, {
      type: 'system.menu.deleted',
      scopeId: `menu:${existing.id}`,
      payload: { key: existing.key, label: existing.label }
    });
  });

  res.json(menuPayload());
});

/* ---------------- S21 成员目录 ---------------- */

/** 与我在同一项目（负责人/成员/任务责任人）的用户 */
function projectCompanionIds(actorName) {
  const projectIds = new Set();
  for (const row of db.prepare('SELECT projectId FROM projectMembers WHERE userName = ?').all(actorName)) {
    projectIds.add(row.projectId);
  }
  for (const row of db.prepare('SELECT id FROM projects WHERE owner = ?').all(actorName)) projectIds.add(row.id);
  for (const row of db
    .prepare('SELECT DISTINCT projectId FROM tasks WHERE assignee = ? OR assignees LIKE ?')
    .all(actorName, `%${actorName}%`)) {
    projectIds.add(row.projectId);
  }
  const ids = new Set();
  const names = new Set([actorName]);
  for (const projectId of projectIds) {
    for (const row of db.prepare('SELECT userId, userName FROM projectMembers WHERE projectId = ?').all(projectId)) {
      if (row.userId) ids.add(Number(row.userId));
      if (row.userName) names.add(row.userName);
    }
    for (const row of db.prepare('SELECT assignee, assignees FROM tasks WHERE projectId = ?').all(projectId)) {
      for (const name of assigneesOf(row)) names.add(name);
    }
  }
  return { ids, names };
}

router.get('/api/members', (req, res) => {
  const includeInactive = boolOf(req.query.includeInactive, false);
  if (includeInactive) assertPermission(req, 'system:user');
  const departmentId = assertDepartmentAllowed(req, req.query.departmentId);
  const { page, pageSize, offset } = pagingOf(req.query);
  const keyword = text(req.query.keyword).toLowerCase();
  const scope = scopeOf(req.actor?.dataScope, 'project');
  const selfId = Number(req.user.id);

  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.username, u.status, u.departmentId, d.name AS departmentName,
              r.key AS roleKey, r.label AS roleLabel
       FROM systemUsers u
       JOIN systemRoles r ON r.id = u.roleId
       LEFT JOIN departments d ON d.id = u.departmentId
       WHERE COALESCE(u.isService, 0) = 0
       ORDER BY u.departmentId, u.id`
    )
    .all();

  let allowedDepartmentIds = null;
  if (scope === 'department' || scope === 'departmentAndSub') {
    const mine = req.user.departmentId ?? null;
    if (mine === null) allowedDepartmentIds = new Set();
    else if (scope === 'department') allowedDepartmentIds = new Set([Number(mine)]);
    else allowedDepartmentIds = new Set(departmentSubtree(mine).map((row) => Number(row.id)));
  }
  const companions = scope === 'project' ? projectCompanionIds(req.actorName) : null;

  const filtered = rows.filter((row) => {
    if (!includeInactive && row.status !== 'active') return false;
    if (departmentId !== null && Number(row.departmentId ?? 0) !== Number(departmentId)) return false;
    if (keyword) {
      const name = String(row.name || '').toLowerCase();
      const username = String(row.username || '').toLowerCase();
      if (!name.includes(keyword) && !username.includes(keyword)) return false;
    }
    const isSelf = Number(row.id) === selfId;
    if (scope === 'self') return isSelf;
    if (allowedDepartmentIds) return isSelf || allowedDepartmentIds.has(Number(row.departmentId ?? 0));
    if (companions) return isSelf || companions.ids.has(Number(row.id)) || companions.names.has(row.name);
    return true;
  });

  const capped = filtered.slice(0, 500);
  const items = capped.slice(offset, offset + pageSize).map((row) => ({
    id: row.id,
    name: row.name,
    username: row.username || '',
    departmentId: row.departmentId ?? null,
    departmentName: row.departmentName ?? null,
    roleKey: row.roleKey,
    roleLabel: row.roleLabel,
    role: row.roleLabel,
    status: row.status
  }));

  res.setHeader('Cache-Control', 'no-store');
  res.json({ members: items, items, total: capped.length, page, pageSize });
});

/* ---------------- S22–S29 通知 ---------------- */

function templateItem(row) {
  return {
    key: row.key,
    label: row.label,
    channel: row.channel,
    subject: row.subject,
    body: row.body,
    variables: listOf(row.variables),
    enabled: boolOf(row.enabled, true),
    updatedBy: row.updatedBy || '',
    updatedAt: row.updatedAt
  };
}

function templateVariablesIn(value) {
  const pattern = /\{\{\s*([A-Za-z0-9_.]+)\s*\}\}/g;
  const found = new Set();
  const text = String(value || '');
  let matched = pattern.exec(text);
  while (matched) {
    found.add(matched[1]);
    matched = pattern.exec(text);
  }
  return found;
}

function preferenceItemsOf(userId) {
  const rows = db.prepare('SELECT * FROM notificationPreferences WHERE userId = ?').all(Number(userId));
  const byKind = new Map(rows.map((row) => [row.kind, row]));
  return NOTIFICATION_KINDS.map((kind) => {
    const row = byKind.get(kind.key);
    return {
      kind: kind.key,
      label: kind.label,
      channels: row ? listOf(row.channels) : ['inbox'],
      quietHoursStart: row?.quietHoursStart || null,
      quietHoursEnd: row?.quietHoursEnd || null,
      enabled: row ? boolOf(row.enabled, true) : true,
      updatedAt: row?.updatedAt || null
    };
  });
}

function outboxItem(row) {
  return {
    id: row.id,
    channel: row.channel,
    recipient: row.recipient,
    templateKey: row.templateKey,
    payload: safeJson(row.payload, {}),
    status: row.status,
    attempts: Number(row.attempts || 0),
    lastError: row.lastError || '',
    nextRetryAt: row.nextRetryAt || null,
    createdAt: row.createdAt,
    sentAt: row.sentAt || null
  };
}

router.get('/api/system/notification-templates', (req, res) => {
  assertPermission(req, 'system:notify');
  const items = db.prepare('SELECT * FROM notificationTemplates ORDER BY key').all().map(templateItem);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items, templates: items, total: items.length });
});

router.put('/api/system/notification-templates/:key', (req, res) => {
  assertPermission(req, 'system:notify');
  const key = text(req.params.key);
  const existing = db.prepare('SELECT * FROM notificationTemplates WHERE key = ?').get(key);
  if (!existing) throw httpError(404, '通知模板不存在', { code: 'NOT_FOUND' });
  const body = req.body || {};
  const subject = body.subject === undefined ? existing.subject : String(body.subject ?? '');
  const bodyText = body.body === undefined ? existing.body : String(body.body ?? '');
  const enabled = body.enabled === undefined ? boolOf(existing.enabled, true) : boolOf(body.enabled, true);

  const allowed = new Set(listOf(existing.variables));
  const used = new Set([...templateVariablesIn(subject), ...templateVariablesIn(bodyText)]);
  const unknown = [...used].filter((name) => !allowed.has(name));
  if (unknown.length) {
    throw httpError(400, `模板变量不在可用清单内：${unknown.join('、')}`, {
      code: 'TEMPLATE_VARIABLE_INVALID',
      field: 'body',
      details: { unknown, variables: [...allowed] }
    });
  }

  const stamp = nowIso();
  const updated = withTransaction(() => {
    db.prepare(
      'UPDATE notificationTemplates SET subject = ?, body = ?, enabled = ?, updatedBy = ?, updatedAt = ? WHERE key = ?'
    ).run(subject, bodyText, enabled ? 1 : 0, req.user.name, stamp, key);
    writeAudit(req, {
      action: 'update_notification_template',
      entityType: 'notification',
      entityId: key,
      target: existing.label || key,
      detail: `更新通知模板${enabled ? '' : '（已停用）'}`,
      before: { subject: existing.subject, body: existing.body, enabled: boolOf(existing.enabled, true) },
      after: { subject, body: bodyText, enabled }
    });
    writeEvent(req, {
      type: 'notification.template_updated',
      scopeId: `notification:${key}`,
      payload: { templateKey: key, enabled }
    });
    return templateItem(db.prepare('SELECT * FROM notificationTemplates WHERE key = ?').get(key));
  });

  res.json({ template: updated, items: db.prepare('SELECT * FROM notificationTemplates ORDER BY key').all().map(templateItem) });
});

router.get('/api/me/notification-preferences', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: preferenceItemsOf(req.user.id) });
});

router.put('/api/me/notification-preferences', (req, res) => {
  const body = req.body || {};
  const kind = text(body.kind);
  if (!NOTIFICATION_KINDS.some((item) => item.key === kind)) {
    throw httpError(400, `通知类型只能是 ${NOTIFICATION_KINDS.map((item) => item.key).join(' / ')}`, {
      code: 'VALIDATION_ERROR',
      field: 'kind'
    });
  }
  if (body.channels !== undefined && !Array.isArray(body.channels)) {
    throw httpError(400, 'channels 必须是数组', { code: 'VALIDATION_ERROR', field: 'channels' });
  }
  const channels = Array.from(new Set(listOf(body.channels)));
  if (!channels.length) {
    throw httpError(400, '至少选择一个通知通道', { code: 'VALIDATION_ERROR', field: 'channels' });
  }
  const unknownChannels = channels.filter((channel) => !NOTIFICATION_CHANNELS.includes(channel));
  if (unknownChannels.length) {
    throw httpError(400, `不支持的通道：${unknownChannels.join('、')}`, {
      code: 'VALIDATION_ERROR',
      field: 'channels',
      details: { allowed: NOTIFICATION_CHANNELS }
    });
  }
  const quietOf = (value, field) => {
    if (value === undefined || value === null || String(value).trim() === '') return null;
    const raw = String(value).trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) {
      throw httpError(400, `${field} 需为 HH:MM 格式`, { code: 'VALIDATION_ERROR', field });
    }
    return raw;
  };
  const quietHoursStart = quietOf(body.quietHoursStart, 'quietHoursStart');
  const quietHoursEnd = quietOf(body.quietHoursEnd, 'quietHoursEnd');
  const enabled = boolOf(body.enabled, true);
  const stamp = nowIso();

  db.prepare(
    `INSERT INTO notificationPreferences (userId, kind, channels, quietHoursStart, quietHoursEnd, enabled, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(userId, kind) DO UPDATE SET channels = excluded.channels, quietHoursStart = excluded.quietHoursStart,
       quietHoursEnd = excluded.quietHoursEnd, enabled = excluded.enabled, updatedAt = excluded.updatedAt`
  ).run(Number(req.user.id), kind, JSON.stringify(channels), quietHoursStart, quietHoursEnd, enabled ? 1 : 0, stamp);

  writeAudit(req, {
    action: 'update_notification_preference',
    entityType: 'notification',
    entityId: `${req.user.id}:${kind}`,
    target: req.user.name,
    detail: `通知偏好 ${kind}：${channels.join('/')}${enabled ? '' : '（已关闭）'}`,
    before: null,
    after: { kind, channels, quietHoursStart, quietHoursEnd, enabled }
  });

  res.json({ items: preferenceItemsOf(req.user.id) });
});

router.get('/api/system/notification-preferences/:userId', (req, res) => {
  assertPermission(req, 'system:notify');
  const userId = Number(req.params.userId);
  const user = Number.isInteger(userId) && userId > 0 ? loadUserById(userId) : null;
  if (!user) throw httpError(404, '用户不存在', { code: 'NOT_FOUND' });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ userId: user.id, userName: user.name, items: preferenceItemsOf(user.id) });
});

router.get('/api/system/notification-outbox', (req, res) => {
  assertPermission(req, 'system:notify');
  const { page, pageSize, offset } = pagingOf(req.query);
  const conditions = [];
  const args = [];
  const status = text(req.query.status);
  if (status) {
    if (!['pending', 'sending', 'sent', 'failed', 'dead'].includes(status)) {
      throw httpError(400, '状态筛选不合法', { code: 'VALIDATION_ERROR', field: 'status' });
    }
    conditions.push('status = ?');
    args.push(status);
  }
  const channel = text(req.query.channel);
  if (channel) {
    conditions.push('channel = ?');
    args.push(channel);
  }
  const recipient = text(req.query.recipient);
  if (recipient) {
    conditions.push('recipient LIKE ?');
    args.push(`%${recipient}%`);
  }
  const from = boundOf(req.query.from, 'start');
  if (from) {
    conditions.push('createdAt >= ?');
    args.push(from);
  }
  const to = boundOf(req.query.to, 'end');
  if (to) {
    conditions.push('createdAt <= ?');
    args.push(to);
  }
  const clause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM notificationOutbox ${clause}`).get(...args).count || 0);
  const items = db
    .prepare(`SELECT * FROM notificationOutbox ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...args, pageSize, offset)
    .map(outboxItem);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items, total, page, pageSize });
});

router.post('/api/system/notification-outbox/:id/retry', async (req, res, next) => {
  try {
    assertPermission(req, 'system:notify');
    const id = idOf(req);
    const row = db.prepare('SELECT * FROM notificationOutbox WHERE id = ?').get(id);
    if (!row) throw httpError(404, '发件记录不存在', { code: 'NOT_FOUND' });
    if (!['failed', 'dead'].includes(row.status)) {
      throw httpError(409, `当前状态（${row.status}）不允许重试`, { code: 'OUTBOX_STATE_INVALID', details: { status: row.status } });
    }
    const attempts = Number(row.attempts || 0) + 1;
    const channels = channelStatus();
    const im = channels.im || {};
    const pendingNote =
      row.channel === 'im'
        ? 'IM 通道未配置（待接入）：配置 imWebhookUrl 后可重试'
        : `${row.channel} 通道待接入，P1 暂不支持投递`;

    let delivered = false;
    let error = pendingNote;
    if (row.channel === 'im' && im.configured) {
      const url = String(configValue('imWebhookUrl', '') || '').trim();
      const payload = safeJson(row.payload, {});
      const content = [payload.title, payload.text || payload.body, payload.link ? `链接：${payload.link}` : '']
        .filter(Boolean)
        .join('\n');
      const type = String(im.type || 'generic');
      const body =
        type === 'feishu'
          ? { msg_type: 'text', content: { text: content } }
          : type === 'wecom'
            ? { msgtype: 'text', text: { content } }
            : { title: payload.title || '', text: content, kind: row.templateKey || '' };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Number(im.timeoutMs) || 3000);
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal
        });
        delivered = response.ok;
        error = response.ok ? '' : `HTTP ${response.status}`;
      } catch (fetchError) {
        delivered = false;
        error = fetchError?.name === 'AbortError' ? '投递超时' : String(fetchError?.message || fetchError);
      } finally {
        clearTimeout(timer);
      }
    }

    const stamp = nowIso();
    const nextStatus = delivered ? 'sent' : 'failed';
    const nextRetryAt = delivered ? null : new Date(Date.now() + 5 * 60 * 1000).toISOString();
    withTransaction(() => {
      db.prepare(
        'UPDATE notificationOutbox SET status = ?, attempts = ?, lastError = ?, nextRetryAt = ?, sentAt = ? WHERE id = ?'
      ).run(nextStatus, attempts, error, nextRetryAt, delivered ? stamp : row.sentAt || null, row.id);
      writeAudit(req, {
        action: 'retry_outbox',
        entityType: 'notification',
        entityId: row.id,
        target: row.templateKey || row.channel,
        detail: delivered ? `重试成功（第 ${attempts} 次）` : `重试失败（第 ${attempts} 次）：${error}`,
        before: { status: row.status, attempts: Number(row.attempts || 0) },
        after: { status: nextStatus, attempts, lastError: error }
      });
    });

    res.json({
      ok: delivered,
      pending: !delivered,
      note: delivered ? '已投递' : error,
      item: outboxItem(db.prepare('SELECT * FROM notificationOutbox WHERE id = ?').get(row.id))
    });
  } catch (error) {
    next(error);
  }
});

router.post('/api/system/notification-outbox/:id/discard', (req, res) => {
  assertPermission(req, 'system:notify');
  const id = idOf(req);
  const row = db.prepare('SELECT * FROM notificationOutbox WHERE id = ?').get(id);
  if (!row) throw httpError(404, '发件记录不存在', { code: 'NOT_FOUND' });
  if (['sent'].includes(row.status)) {
    throw httpError(409, `当前状态（${row.status}）不允许丢弃`, { code: 'OUTBOX_STATE_INVALID', details: { status: row.status } });
  }

  withTransaction(() => {
    db.prepare("UPDATE notificationOutbox SET status = 'dead', nextRetryAt = NULL WHERE id = ?").run(row.id);
    writeAudit(req, {
      action: 'discard_outbox',
      entityType: 'notification',
      entityId: row.id,
      target: row.templateKey || row.channel,
      detail: '手动丢弃为死信',
      before: { status: row.status, attempts: Number(row.attempts || 0) },
      after: { status: 'dead' }
    });
    writeEvent(req, {
      type: 'notification.dead_letter',
      scopeId: `notification:${row.id}`,
      payload: { outboxId: row.id, channel: row.channel, recipient: row.recipient, templateKey: row.templateKey }
    });
  });

  res.json({ ok: true, item: outboxItem(db.prepare('SELECT * FROM notificationOutbox WHERE id = ?').get(row.id)) });
});

/* ---------------- S30–S35 令牌 ---------------- */

function assertSessionOnly(req) {
  if (req.authMode === 'token' || /^bearer\s+/i.test(String(req.get('authorization') || ''))) {
    throw httpError(403, '令牌不能调用令牌管理接口，请使用浏览器会话', { code: 'TOKEN_NOT_ALLOWED' });
  }
}

function tokenStatusOf(row) {
  if (row.revokedAt) return 'revoked';
  if (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()) return 'expired';
  return 'active';
}

function tokenItem(row) {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix || '',
    userId: row.userId,
    userName: row.userName || '',
    kind: row.kind || 'user',
    scopes: listOf(row.scopes),
    status: tokenStatusOf(row),
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt || null,
    revokedBy: row.revokedBy || '',
    revokeReason: row.revokeReason || '',
    lastUsedAt: row.lastUsedAt || null,
    rotatedFrom: row.rotatedFrom ?? null,
    createdAt: row.createdAt
  };
}

const TOKEN_SELECT = `SELECT t.id, t.tokenPrefix, t.userId, u.name AS userName, t.name, t.kind, t.scopes,
         t.expiresAt, t.revokedAt, t.revokedBy, t.revokeReason, t.lastUsedAt, t.rotatedFrom, t.createdAt
  FROM apiTokens t LEFT JOIN systemUsers u ON u.id = t.userId`;

function activeTokenCount(userId) {
  return Number(
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM apiTokens
         WHERE userId = ? AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt > ?)`
      )
      .get(Number(userId), nowIso()).count || 0
  );
}

function validateTokenScopes(input, req) {
  if (!Array.isArray(input) || !input.length) {
    throw httpError(400, '请至少选择一个令牌作用域', { code: 'VALIDATION_ERROR', field: 'scopes' });
  }
  const scopes = Array.from(new Set(input.map((item) => String(item || '').trim()).filter(Boolean)));
  if (!scopes.length) throw httpError(400, '请至少选择一个令牌作用域', { code: 'VALIDATION_ERROR', field: 'scopes' });
  const owned = Array.from(effectivePermissionSet(req));
  for (const scope of scopes) {
    if (scope === '*' || scope.startsWith('system:')) {
      // 契约附录 B：通配/系统域属于“scope 不合法”，返回 400 而非越权 403
      throw httpError(400, `令牌作用域不允许：${scope}`, { code: 'TOKEN_SCOPE_FORBIDDEN', field: 'scopes' });
    }
    if (!TOKEN_SCOPE_KEYS.includes(scope)) {
      throw httpError(400, `未知令牌作用域：${scope}`, { code: 'TOKEN_SCOPE_FORBIDDEN', field: 'scopes' });
    }
    const required = TOKEN_SCOPE_REQUIRED_PERMISSIONS[scope] || [];
    const allowed = !required.length || required.some((permission) => owned.includes(permission));
    if (!allowed) {
      throw httpError(403, `令牌作用域超出本人权限：${scope}`, { code: 'SCOPE_FORBIDDEN', field: 'scopes' });
    }
  }
  return scopes;
}

function tokenTtlDaysOf(value) {
  if (value === undefined || value === null || String(value).trim() === '') return TOKEN_DEFAULT_TTL_DAYS;
  const days = Number(value);
  if (!Number.isFinite(days) || days < TOKEN_MIN_TTL_DAYS || days > TOKEN_MAX_TTL_DAYS) {
    throw httpError(400, `有效期需在 ${TOKEN_MIN_TTL_DAYS}–${TOKEN_MAX_TTL_DAYS} 天之间`, {
      code: 'VALIDATION_ERROR',
      field: 'expiresInDays'
    });
  }
  return Math.round(days);
}

function issueUserToken({ userId, name, scopes, ttlDays, rotatedFrom = null }) {
  const plaintext = `pms_pat_${randomToken(32)}`;
  const stamp = nowIso();
  const expiresAt = new Date(Date.now() + ttlDays * DAY_MS).toISOString();
  const result = db
    .prepare(
      `INSERT INTO apiTokens (tokenHash, tokenPrefix, userId, name, kind, scopes, expiresAt, createdAt, rotatedFrom)
       VALUES (?, ?, ?, ?, 'user', ?, ?, ?, ?)`
    )
    .run(sha256(plaintext), plaintext.slice(0, 16), Number(userId), name, JSON.stringify(scopes), expiresAt, stamp, rotatedFrom);
  return { id: Number(result.lastInsertRowid), plaintext, tokenPrefix: plaintext.slice(0, 16), expiresAt, scopes };
}

router.get('/api/auth/tokens', (req, res) => {
  assertSessionOnly(req);
  const items = db
    .prepare(`${TOKEN_SELECT} WHERE t.userId = ? ORDER BY t.id DESC`)
    .all(Number(req.user.id))
    .map(tokenItem);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items, tokens: items });
});

router.post('/api/auth/tokens', (req, res) => {
  assertSessionOnly(req);
  const body = req.body || {};
  const name = text(body.name);
  if (!name || name.length > 64) {
    throw httpError(400, '令牌名称需为 1–64 个字符', { code: 'VALIDATION_ERROR', field: 'name' });
  }
  const duplicate = db
    .prepare('SELECT id FROM apiTokens WHERE userId = ? AND name = ? AND revokedAt IS NULL')
    .get(Number(req.user.id), name);
  if (duplicate) {
    throw httpError(409, `已存在同名令牌「${name}」，请更换名称`, { code: 'TOKEN_NAME_DUPLICATE', field: 'name' });
  }
  const scopes = validateTokenScopes(body.scopes, req);
  if (activeTokenCount(req.user.id) >= TOKEN_MAX_PER_USER) {
    throw httpError(429, `每位用户最多保留 ${TOKEN_MAX_PER_USER} 个有效令牌，请先吊销不用的令牌`, {
      code: 'TOKEN_LIMIT_EXCEEDED'
    });
  }
  const ttlDays = tokenTtlDaysOf(body.expiresInDays);

  const issued = withTransaction(() => {
    const created = issueUserToken({ userId: req.user.id, name, scopes, ttlDays });
    writeAudit(req, {
      action: 'create_token',
      entityType: 'token',
      entityId: created.id,
      target: name,
      detail: `签发令牌 ${created.tokenPrefix}（${scopes.join('、')}）`,
      before: null,
      after: { tokenId: created.id, userId: req.user.id, scopes, expiresAt: created.expiresAt }
    });
    writeEvent(req, {
      type: 'system.token.created',
      scopeId: `token:${created.id}`,
      payload: { tokenId: created.id, name, scopes, expiresAt: created.expiresAt }
    });
    return created;
  });

  res.status(201).json({
    ok: true,
    id: issued.id,
    token: {
      id: issued.id,
      name,
      tokenPrefix: issued.tokenPrefix,
      scopes: issued.scopes,
      expiresAt: issued.expiresAt
    },
    plaintext: issued.plaintext,
    warning: '该令牌只显示一次，请立即保存；丢失后只能重新签发',
    note: '令牌明文只显示一次，请立即保存'
  });
});

router.delete('/api/auth/tokens/:id', (req, res) => {
  assertSessionOnly(req);
  const id = idOf(req);
  const row = db.prepare(`${TOKEN_SELECT} WHERE t.id = ?`).get(id);
  const isOwn = row && Number(row.userId) === Number(req.user.id);
  const canManageAll = effectivePermissionSet(req).has('system:token');
  if (!row || (!isOwn && !canManageAll)) {
    throw httpError(404, '令牌不存在', { code: 'NOT_FOUND' });
  }
  withTransaction(() => {
    revokeToken(id, { by: req.user.name, reason: 'user_revoked' });
    writeAudit(req, {
      action: 'revoke_token',
      entityType: 'token',
      entityId: id,
      target: row.name,
      detail: `吊销令牌 ${row.tokenPrefix}`,
      before: { revokedAt: row.revokedAt || null },
      after: { revokedAt: nowIso(), revokedBy: req.user.name, revokeReason: 'user_revoked' }
    });
    writeEvent(req, {
      type: 'system.token.revoked',
      scopeId: `token:${id}`,
      payload: { tokenId: id, name: row.name, revokedBy: req.user.name }
    });
  });
  res.json({ ok: true, id });
});

router.post('/api/auth/tokens/:id/rotate', (req, res) => {
  assertSessionOnly(req);
  const id = idOf(req);
  const row = db.prepare(`${TOKEN_SELECT} WHERE t.id = ?`).get(id);
  if (!row || Number(row.userId) !== Number(req.user.id)) {
    throw httpError(404, '令牌不存在', { code: 'NOT_FOUND' });
  }
  if (row.revokedAt) {
    throw httpError(409, '令牌已吊销，不能轮换，请重新签发', { code: 'CONFLICT' });
  }
  const body = req.body || {};
  const scopes = listOf(row.scopes);
  let ttlDays = TOKEN_DEFAULT_TTL_DAYS;
  if (body.expiresInDays !== undefined) {
    ttlDays = tokenTtlDaysOf(body.expiresInDays);
  } else {
    const remaining = Date.parse(row.expiresAt) - Date.now();
    ttlDays = Number.isFinite(remaining) && remaining > 0
      ? Math.min(TOKEN_MAX_TTL_DAYS, Math.max(TOKEN_MIN_TTL_DAYS, Math.ceil(remaining / DAY_MS)))
      : TOKEN_DEFAULT_TTL_DAYS;
  }

  const issued = withTransaction(() => {
    revokeToken(id, { by: req.user.name, reason: 'rotated' });
    const created = issueUserToken({
      userId: req.user.id,
      name: row.name,
      scopes,
      ttlDays,
      rotatedFrom: id
    });
    writeAudit(req, {
      action: 'rotate_token',
      entityType: 'token',
      entityId: created.id,
      target: row.name,
      detail: `轮换令牌 #${id} → #${created.id}`,
      before: { tokenId: id, expiresAt: row.expiresAt, scopes },
      after: { tokenId: created.id, expiresAt: created.expiresAt, scopes }
    });
    writeEvent(req, {
      type: 'system.token.rotated',
      scopeId: `token:${created.id}`,
      payload: { rotatedFrom: id, tokenId: created.id, name: row.name, scopes }
    });
    return created;
  });

  res.json({
    ok: true,
    rotatedFrom: id,
    token: {
      id: issued.id,
      name: row.name,
      tokenPrefix: issued.tokenPrefix,
      scopes: issued.scopes,
      expiresAt: issued.expiresAt
    },
    plaintext: issued.plaintext,
    warning: '旧令牌已立即失效，新令牌只显示一次，请立即保存'
  });
});

router.get('/api/system/tokens', (req, res) => {
  assertPermission(req, 'system:token');
  const { page, pageSize, offset } = pagingOf(req.query);
  const userId = Number(req.query.userId);
  const status = text(req.query.status);
  const expiringInDays = Number(req.query.expiringInDays);
  const hasExpiry = Number.isFinite(expiringInDays) && expiringInDays > 0;

  let rows = db.prepare(`${TOKEN_SELECT} ORDER BY t.id DESC`).all();
  if (Number.isInteger(userId) && userId > 0) rows = rows.filter((row) => Number(row.userId) === userId);
  if (status) {
    if (!['active', 'expired', 'revoked'].includes(status)) {
      throw httpError(400, '状态筛选只能是 active、expired 或 revoked', { code: 'VALIDATION_ERROR', field: 'status' });
    }
    rows = rows.filter((row) => tokenStatusOf(row) === status);
  }
  if (hasExpiry) {
    const limit = Date.now() + expiringInDays * DAY_MS;
    rows = rows.filter(
      (row) =>
        tokenStatusOf(row) === 'active' && row.expiresAt && Date.parse(row.expiresAt) <= limit
    );
  }
  const total = rows.length;
  const items = rows.slice(offset, offset + pageSize).map(tokenItem);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items, total, page, pageSize });
});

router.delete('/api/system/tokens/:id', (req, res) => {
  assertPermission(req, 'system:token');
  const id = idOf(req);
  const row = db.prepare(`${TOKEN_SELECT} WHERE t.id = ?`).get(id);
  if (!row) throw httpError(404, '令牌不存在', { code: 'NOT_FOUND' });
  const body = req.body || {};
  const reason = text(body.reason) || text(req.query.reason);
  if (!reason) {
    throw httpError(400, '请填写吊销原因', { code: 'VALIDATION_ERROR', field: 'reason' });
  }
  withTransaction(() => {
    revokeToken(id, { by: req.user.name, reason });
    writeAudit(req, {
      action: 'revoke_token',
      entityType: 'token',
      entityId: id,
      target: row.name || row.tokenPrefix,
      detail: `管理员吊销令牌 ${row.tokenPrefix} · 原因：${reason}`,
      before: { revokedAt: row.revokedAt || null, userId: row.userId },
      after: { revokedAt: nowIso(), revokedBy: req.user.name, revokeReason: reason }
    });
    writeEvent(req, {
      type: 'system.token.revoked',
      scopeId: `token:${id}`,
      payload: { tokenId: id, userId: row.userId, name: row.name, revokedBy: req.user.name, reason }
    });
  });
  res.json({ ok: true, id, item: tokenItem(db.prepare(`${TOKEN_SELECT} WHERE t.id = ?`).get(id)) });
});

/* ---------------- S36 审计 ---------------- */

router.get('/api/system/audit-logs', (req, res) => {
  assertPermission(req, 'system:audit');
  const { page, pageSize, offset } = pagingOf(req.query);
  const conditions = [];
  const args = [];

  const actorId = Number(req.query.actorId);
  if (Number.isInteger(actorId) && actorId > 0) {
    conditions.push('actorId = ?');
    args.push(actorId);
  }
  const action = text(req.query.action);
  if (action) {
    conditions.push('action = ?');
    args.push(action);
  }
  const entityType = text(req.query.entityType);
  if (entityType) {
    conditions.push('entityType = ?');
    args.push(entityType);
  }
  const entityId = text(req.query.entityId);
  if (entityId) {
    conditions.push('entityId = ?');
    args.push(entityId);
  }
  const from = boundOf(req.query.from, 'start');
  if (from) {
    conditions.push('createdAt >= ?');
    args.push(from);
  }
  const to = boundOf(req.query.to, 'end');
  if (to) {
    conditions.push('createdAt <= ?');
    args.push(to);
  }
  const clause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM systemAuditLogs ${clause}`).get(...args).count || 0);
  const items = db
    .prepare(`SELECT * FROM systemAuditLogs ${clause} ORDER BY createdAt DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...args, pageSize, offset)
    .map(auditItem);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items, total, page, pageSize });
});

/* ---------------- 兼容入口：旧系统设置页 ---------------- */

router.get('/api/system/rbac', (req, res) => {
  assertAnyPermission(req, ['system:role', 'system:user']);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ...rbacPayload(),
    actor: req.actor,
    dataScopes: DATA_SCOPES,
    tokenScopes: TOKEN_SCOPES
  });
});

export default router;
