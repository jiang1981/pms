import { safeJson } from './domain.js';
import { p2Flag } from './p2-flags.js';
import { p3Flag } from './p3-flags.js';
import { p4Flag } from './p4-flags.js';
import { p5Flag } from './p5-flags.js';

/**
 * P0a 菜单种子。菜单只做导航收敛，不作为安全边界；路由守卫仍按权限码判定。
 * permissionKeys 为空表示所有登录用户可见；permissionMode=any 表示任一命中即可。
 */
const MENUS = [
  { key: 'workbench', parentKey: null, label: '我的工作', path: '/workbench', icon: 'LayoutDashboard', groupKey: 'main', sortOrder: 10, permissionKeys: ['workbench:view'] },
  { key: 'projects', parentKey: null, label: '项目', path: null, icon: 'FolderKanban', groupKey: 'main', sortOrder: 20, permissionKeys: [] },
  { key: 'projects-list', parentKey: 'projects', label: '项目列表', path: '/projects', icon: 'List', groupKey: 'main', sortOrder: 10, permissionKeys: [] },
  { key: 'project-board', parentKey: 'projects', label: '部门看板', path: '/board', icon: 'Gauge', groupKey: 'main', sortOrder: 20, permissionKeys: ['board:view'] },
  { key: 'requirements', parentKey: null, label: '需求', path: '/requirements', icon: 'Inbox', groupKey: 'main', sortOrder: 30, permissionKeys: [] },
  { key: 'daily', parentKey: null, label: '日报', path: '/daily-reports', icon: 'BookOpenText', groupKey: 'main', sortOrder: 40, permissionKeys: [] },
  { key: 'weekly', parentKey: null, label: '周报', path: '/reports/weekly', icon: 'CalendarRange', groupKey: 'main', sortOrder: 45, permissionKeys: ['weekly:view'] },
  { key: 'department-reports', parentKey: null, label: '部门视图', path: '/reports/department', icon: 'Users', groupKey: 'main', sortOrder: 46, permissionKeys: ['daily:viewDept', 'weekly:viewDept'] },
  { key: 'issues', parentKey: null, label: 'Issue', path: '/issues', icon: 'CircleAlert', groupKey: 'main', sortOrder: 50, permissionKeys: [] },
  { key: 'software', parentKey: null, label: '上位机', path: '/software', icon: 'Cpu', groupKey: 'main', sortOrder: 60, permissionKeys: [] },
  { key: 'upgrade', parentKey: null, label: '升级', path: null, icon: 'Rocket', groupKey: 'main', sortOrder: 65, permissionKeys: [] },
  { key: 'upgrade-releases', parentKey: 'upgrade', label: '升级发布', path: '/upgrade/releases', icon: 'List', groupKey: 'main', sortOrder: 10, permissionKeys: ['upgrade:view'] },
  { key: 'upgrade-devices', parentKey: 'upgrade', label: '升级设备', path: '/upgrade/devices', icon: 'Cpu', groupKey: 'main', sortOrder: 20, permissionKeys: ['upgrade:view'] },
  { key: 'upgrade-coverage', parentKey: 'upgrade', label: '覆盖看板', path: '/upgrade/coverage', icon: 'BarChart3', groupKey: 'main', sortOrder: 30, permissionKeys: ['upgrade:view'] },
  { key: 'notifications', parentKey: null, label: '消息', path: '/notifications', icon: 'Bell', groupKey: 'main', sortOrder: 70, permissionKeys: [] },
  { key: 'team', parentKey: null, label: '团队', path: null, icon: 'UsersRound', groupKey: 'main', sortOrder: 80, permissionKeys: [] },
  { key: 'team-cockpit', parentKey: 'team', label: '驾驶舱', path: '/team/cockpit', icon: 'Gauge', groupKey: 'main', sortOrder: 10, permissionKeys: ['team:view'] },
  { key: 'team-health', parentKey: 'team', label: '健康与负荷', path: '/team/health', icon: 'HeartPulse', groupKey: 'main', sortOrder: 20, permissionKeys: ['team:view'] },
  { key: 'team-members', parentKey: 'team', label: '团队成员', path: '/team/members', icon: 'UsersRound', groupKey: 'main', sortOrder: 30, permissionKeys: ['team:members', 'system:team'] },
  { key: 'reviews', parentKey: 'team', label: '日报审阅', path: '/reviews', icon: 'ClipboardCheck', groupKey: 'main', sortOrder: 40, permissionKeys: ['daily:viewAll', 'project:task'] },
  { key: 'system', parentKey: null, label: '系统', path: null, icon: 'Settings', groupKey: 'system', sortOrder: 90, permissionKeys: [] },
  { key: 'system-roles', parentKey: 'system', label: '角色设置', path: '/system/roles', icon: 'Settings', groupKey: 'system', sortOrder: 10, permissionKeys: ['system:role'] },
  { key: 'system-users', parentKey: 'system', label: '用户管理', path: '/system/users', icon: 'Users', groupKey: 'system', sortOrder: 20, permissionKeys: ['system:user'] },
  { key: 'system-flows', parentKey: 'system', label: '审批流设置', path: '/system/flows', icon: 'GitBranch', groupKey: 'system', sortOrder: 30, permissionKeys: ['system:flow'] },
  { key: 'system-menus', parentKey: 'system', label: '菜单管理', path: '/system/menus', icon: 'ListTree', groupKey: 'system', sortOrder: 40, permissionKeys: ['system:menu'] },
  // 令牌页先给所有登录用户（管理自己的令牌），「全部令牌」页签再按 system:token 收敛
  { key: 'system-tokens', parentKey: 'system', label: 'API 令牌', path: '/system/tokens', icon: 'KeyRound', groupKey: 'system', sortOrder: 50, permissionKeys: [] }
];

const now = () => new Date().toISOString();

export function seedMenus(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS menus (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      parentKey TEXT,
      label TEXT NOT NULL,
      path TEXT,
      icon TEXT,
      groupKey TEXT NOT NULL DEFAULT 'main',
      sortOrder INTEGER NOT NULL DEFAULT 0,
      permissionKeys TEXT NOT NULL DEFAULT '[]',
      permissionMode TEXT NOT NULL DEFAULT 'any',
      visible INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS roleMenus (
      roleId INTEGER NOT NULL REFERENCES systemRoles(id) ON DELETE CASCADE,
      menuId INTEGER NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
      PRIMARY KEY (roleId, menuId)
    );
    CREATE INDEX IF NOT EXISTS idx_roleMenus_role ON roleMenus(roleId);
  `);

  const stamp = now();
  const findByKey = db.prepare('SELECT id FROM menus WHERE key = ?');
  const insert = db.prepare(
    `INSERT INTO menus (key, parentKey, label, path, icon, groupKey, sortOrder, permissionKeys, permissionMode, visible, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'any', 1, ?, ?)`
  );
  const menuIds = new Map();
  for (const menu of MENUS) {
    const existing = findByKey.get(menu.key);
    if (existing) {
      // B3：种子只在缺失时插入；已存在的行保留管理员改过的名称、路径、父级与排序
      menuIds.set(menu.key, existing.id);
      continue;
    }
    const permissions = JSON.stringify(menu.permissionKeys);
    const result = insert.run(
      menu.key,
      menu.parentKey,
      menu.label,
      menu.path,
      menu.icon,
      menu.groupKey,
      menu.sortOrder,
      permissions,
      stamp,
      stamp
    );
    menuIds.set(menu.key, Number(result.lastInsertRowid));
  }

  // 授权行只追加不删除（INSERT OR IGNORE），让每次启动新建的自定义角色也能看到种子菜单
  const roles = db
    .prepare('SELECT id, key, permissions FROM systemRoles')
    .all()
    .map((role) => ({ ...role, permissionKeys: safeJson(role.permissions, []) }));
  const grant = db.prepare('INSERT OR IGNORE INTO roleMenus (roleId, menuId) VALUES (?, ?)');
  for (const role of roles) {
    if (role.key === 'admin') continue;
    for (const menu of MENUS) {
      const matched =
        menu.permissionKeys.length === 0 ||
        menu.permissionKeys.some((permission) => role.permissionKeys.includes(permission));
      if (!matched) continue;
      grant.run(role.id, menuIds.get(menu.key));
    }
  }
}

/**
 * 角色菜单绑定同步（S0-6）：按角色当前权限补齐 roleMenus 授权行，只追加不回收。
 * 与 seedMenus 的授权口径一致：permissionKeys 为空对全部角色可见，permissionMode=all 需全部命中。
 * 回收交给 menuTreeFor 的权限过滤，避免覆盖管理员在「菜单管理」里做的手工绑定。
 */
export function syncRoleMenus(db, roleId, permissions = []) {
  const role = db.prepare('SELECT id, key FROM systemRoles WHERE id = ?').get(Number(roleId));
  // 管理员在 menuTreeFor 走全量分支，不写 roleMenus
  if (!role || role.key === 'admin') return 0;
  const menus = db
    .prepare(
      "SELECT id, permissionKeys, permissionMode FROM menus WHERE visible = 1 AND (status IS NULL OR status = '' OR status = 'active')"
    )
    .all();
  const granted = new Set(
    db.prepare('SELECT menuId FROM roleMenus WHERE roleId = ?').all(role.id).map((row) => row.menuId)
  );
  const grant = db.prepare('INSERT OR IGNORE INTO roleMenus (roleId, menuId) VALUES (?, ?)');
  let added = 0;
  for (const menu of menus) {
    if (granted.has(menu.id)) continue;
    const keys = safeJson(menu.permissionKeys, []);
    const matched =
      keys.length === 0 ||
      (menu.permissionMode === 'all'
        ? keys.every((key) => permissions.includes(key))
        : keys.some((key) => permissions.includes(key)));
    if (!matched) continue;
    grant.run(role.id, menu.id);
    added += 1;
  }
  return added;
}

function matches(menu, permissions, roleKey) {
  if (menu.visible !== 1) return false;
  // P2 开关关闭时菜单同步隐藏，避免前端出现不可用入口
  if (menu.key === 'project-board' && !p2Flag('board')) return false;
  // P3 开关关闭时隐藏周报与部门视图入口，避免点到 404
  if (menu.key === 'weekly' && !p3Flag('weekly')) return false;
  if (menu.key === 'department-reports' && !p3Flag('weekly') && !p3Flag('dept_daily')) return false;
  // P4b：消息降为顶栏收件箱后，不再保留一级「消息」入口（/notifications 仍可直接访问）
  if (menu.key === 'notifications' && p4Flag('merge_inbox')) return false;
  // P5 开关关闭时隐藏升级入口；发布与覆盖还要求发布开关开启
  if (menu.key === 'upgrade' || menu.key.startsWith('upgrade-')) {
    if (!p5Flag('upgrade')) return false;
    if ((menu.key === 'upgrade-releases' || menu.key === 'upgrade-coverage') && !p5Flag('release')) return false;
    if (menu.key === 'upgrade-devices' && !p5Flag('upgrade')) return false;
  }
  if (roleKey === 'admin') return true;
  const keys = safeJson(menu.permissionKeys, []);
  if (!keys.length) return true;
  if (menu.permissionMode === 'all') return keys.every((key) => permissions.includes(key));
  return keys.some((key) => permissions.includes(key));
}

/**
 * 构建当前用户可见菜单树：visible=1 ∧ 角色授权 ∧ 权限码满足；
 * 父节点没有可见子节点时整体隐藏。管理员绕过 roleMenus。
 */
export function menuTreeFor(db, { roleId, roleKey, permissions = [] } = {}) {
  const granted = new Set(
    db.prepare('SELECT menuId FROM roleMenus WHERE roleId = ?').all(roleId).map((row) => row.menuId)
  );
  const rows = db
    .prepare("SELECT * FROM menus WHERE visible = 1 AND (status IS NULL OR status = '' OR status = 'active') ORDER BY sortOrder, id")
    .all()
    .filter((menu) => roleKey === 'admin' || granted.has(menu.id))
    .filter((menu) => matches(menu, permissions, roleKey));

  const nodes = new Map(
    rows.map((menu) => [
      menu.key,
      {
        key: menu.key,
        parentKey: menu.parentKey || null,
        label: menu.label,
        path: menu.path || null,
        icon: menu.icon || null,
        groupKey: menu.groupKey || 'main',
        sortOrder: menu.sortOrder,
        permissionKeys: safeJson(menu.permissionKeys, []),
        permissionMode: menu.permissionMode || 'any',
        children: []
      }
    ])
  );

  const roots = [];
  for (const node of nodes.values()) {
    if (!node.parentKey) {
      roots.push(node);
      continue;
    }
    const parent = nodes.get(node.parentKey);
    if (parent) parent.children.push(node);
  }
  const prune = (list) =>
    list
      .map((node) => ({ ...node, children: prune(node.children) }))
      .filter((node) => node.path || node.children.length > 0);
  return prune(roots);
}
