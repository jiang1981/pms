import { safeJson } from './domain.js';
import { p2Flag } from './p2-flags.js';
import { p3Flag } from './p3-flags.js';
import { p4Flag } from './p4-flags.js';
import { p5Flag } from './p5-flags.js';

/**
 * 菜单种子。菜单只做导航收敛，不作为安全边界；路由守卫仍按权限码判定。
 * permissionKeys 为空表示所有登录用户可见；permissionMode=any 表示任一命中即可。
 *
 * S1.1 信息架构（architecture-review §8.2 + UI 复评）：
 *   我的工作 / 需求 / 项目 / 问题 / 日报 / 交付（上位机软件、升级发布、升级设备、覆盖看板）
 *   / 报告（周报、日报审阅）/ 经营（部门）（项目组合、人员与报表、健康与负荷、待我审批）/ 系统
 * 「问题」「日报」是开发与测试每天要点的入口，从折叠分组提为一级直达项，保证一次点击可达。
 *
 * legacy 记录这些键在历次种子里的旧值：启动时只有「库里仍等于旧值」的字段才迁移成新值，
 * 管理员改过的名称/排序/父级保持原样，因此迁移可重复执行。只列发生变化的字段。
 * 值可以是标量或数组：数组用于跨代迁移（例如 issues 既有 S1 之前的一级形态，也有 S1 的交付子项形态）。
 */
const MENUS = [
  { key: 'workbench', parentKey: null, label: '我的工作', path: '/workbench', icon: 'LayoutDashboard', groupKey: 'main', sortOrder: 10, permissionKeys: ['workbench:view'] },
  { key: 'requirements', parentKey: null, label: '需求', path: '/requirements', icon: 'Inbox', groupKey: 'main', sortOrder: 20, permissionKeys: [], legacy: { sortOrder: 30 } },
  // 「项目」由分组收敛为直达项：原 projects 分组退休，由 projects-list 承接
  { key: 'projects-list', parentKey: null, label: '项目', path: '/projects', icon: 'FolderKanban', groupKey: 'main', sortOrder: 30, permissionKeys: [], legacy: { parentKey: 'projects', label: '项目列表', icon: 'List', sortOrder: 10 } },
  // 「问题」「日报」是开发/测试的日常入口，直接挂在侧栏一级，不再收进折叠分组
  { key: 'issues', parentKey: null, label: '问题', path: '/issues', icon: 'CircleAlert', groupKey: 'main', sortOrder: 40, permissionKeys: [], legacy: { parentKey: ['delivery', null], label: ['Issue'], sortOrder: [10, 50] } },
  { key: 'daily', parentKey: null, label: '日报', path: '/daily-reports', icon: 'BookOpenText', groupKey: 'main', sortOrder: 50, permissionKeys: [], legacy: { parentKey: ['reports', null], sortOrder: [10, 40] } },
  // 「交付」只剩上位机相关四项，全部是一次性配置型入口，保留为分组
  { key: 'delivery', parentKey: null, label: '交付', path: null, icon: 'Rocket', groupKey: 'main', sortOrder: 60, permissionKeys: [], legacy: { sortOrder: 40 } },
  { key: 'software', parentKey: 'delivery', label: '上位机软件', path: '/software', icon: 'Cpu', groupKey: 'main', sortOrder: 10, permissionKeys: [], legacy: { parentKey: ['delivery', null], label: ['上位机'], sortOrder: [20, 60] } },
  { key: 'upgrade-releases', parentKey: 'delivery', label: '升级发布', path: '/upgrade/releases', icon: 'List', groupKey: 'main', sortOrder: 20, permissionKeys: ['upgrade:view'], legacy: { parentKey: ['delivery', 'upgrade'], sortOrder: [30, 10] } },
  { key: 'upgrade-devices', parentKey: 'delivery', label: '升级设备', path: '/upgrade/devices', icon: 'Cpu', groupKey: 'main', sortOrder: 30, permissionKeys: ['upgrade:view'], legacy: { parentKey: ['delivery', 'upgrade'], sortOrder: [40, 20] } },
  { key: 'upgrade-coverage', parentKey: 'delivery', label: '覆盖看板', path: '/upgrade/coverage', icon: 'BarChart3', groupKey: 'main', sortOrder: 40, permissionKeys: ['upgrade:view'], legacy: { parentKey: ['delivery', 'upgrade'], sortOrder: [50, 30] } },
  { key: 'reports', parentKey: null, label: '报告', path: null, icon: 'ClipboardCheck', groupKey: 'main', sortOrder: 70, permissionKeys: [], legacy: { sortOrder: 60 } },
  { key: 'weekly', parentKey: 'reports', label: '周报', path: '/reports/weekly', icon: 'CalendarRange', groupKey: 'main', sortOrder: 10, permissionKeys: ['weekly:view'], legacy: { parentKey: ['reports', null], sortOrder: [20, 45] } },
  // S3.2：审阅页菜单与路由守卫使用同一组权限键。project:task 保留，
  // 否则开发/测试担任项目负责人时会被挡在审阅入口外（空队列由页面空态解释）。
  { key: 'reviews', parentKey: 'reports', label: '日报审阅', path: '/reviews', icon: 'ClipboardCheck', groupKey: 'main', sortOrder: 20, permissionKeys: ['daily:viewAll', 'daily:viewDept', 'project:task'], legacy: { parentKey: ['reports', 'team'], sortOrder: [30, 40], permissionKeys: '["daily:viewAll","project:task"]' } },
  // 经营（部门）：原「部门看板 / 部门视图 / 驾驶舱 / 健康与负荷」四个入口收敛为一个页面 + 四个页签
  { key: 'operations', parentKey: null, label: '经营（部门）', path: '/operations', icon: 'Gauge', groupKey: 'main', sortOrder: 80, permissionKeys: ['board:view', 'daily:viewDept', 'weekly:viewDept', 'team:view', 'project:change:decide'], legacy: { sortOrder: 50 } },
  { key: 'notifications', parentKey: null, label: '消息', path: '/notifications', icon: 'Bell', groupKey: 'main', sortOrder: 85, permissionKeys: [], legacy: { sortOrder: 70 } },
  { key: 'system', parentKey: null, label: '系统', path: null, icon: 'Settings', groupKey: 'system', sortOrder: 90, permissionKeys: [] },
  { key: 'system-roles', parentKey: 'system', label: '角色设置', path: '/system/roles', icon: 'Settings', groupKey: 'system', sortOrder: 10, permissionKeys: ['system:role'] },
  { key: 'system-users', parentKey: 'system', label: '用户管理', path: '/system/users', icon: 'Users', groupKey: 'system', sortOrder: 20, permissionKeys: ['system:user'] },
  { key: 'team-members', parentKey: 'system', label: '组织与成员', path: '/team/members', icon: 'UsersRound', groupKey: 'system', sortOrder: 30, permissionKeys: ['team:members', 'system:team'], legacy: { parentKey: 'team', label: '团队成员', groupKey: 'main' } },
  { key: 'system-flows', parentKey: 'system', label: '审批流设置', path: '/system/flows', icon: 'GitBranch', groupKey: 'system', sortOrder: 40, permissionKeys: ['system:flow'], legacy: { sortOrder: 30 } },
  { key: 'system-menus', parentKey: 'system', label: '菜单管理', path: '/system/menus', icon: 'ListTree', groupKey: 'system', sortOrder: 50, permissionKeys: ['system:menu'], legacy: { sortOrder: 40 } },
  // 令牌页先给所有登录用户（管理自己的令牌），「全部令牌」页签再按 system:token 收敛
  { key: 'system-tokens', parentKey: 'system', label: 'API 令牌', path: '/system/tokens', icon: 'KeyRound', groupKey: 'system', sortOrder: 60, permissionKeys: [], legacy: { sortOrder: 50 } }
];

/**
 * S1 下线的一级/二级入口：行保留（审计与 rollback 可见），统一 visible=0 不再下发。
 * 这些入口的路由在 src/App.tsx 里保留重定向，旧书签与旧菜单都不会死链。
 */
const RETIRED_MENUS = [
  'projects', // 分组收敛为直达项
  'project-board', // 部门看板 → 经营（部门）· 项目组合
  'upgrade', // 升级分组退休，子项平移到「交付」
  'team', // 团队分组退休
  'team-cockpit', // 驾驶舱并入经营（部门）· 项目组合
  'team-health', // 健康与负荷 → 经营（部门）· 健康与负荷
  'department-reports' // 部门视图 → 经营（部门）· 人员与报表
];

const sameValue = (left, right) => String(left ?? '') === String(right ?? '');

/** legacy 快照可以是标量或数组：数组表示这个字段跨代出现过的多个旧值 */
const legacyMatches = (current, legacyValue) =>
  (Array.isArray(legacyValue) ? legacyValue : [legacyValue]).some((candidate) => sameValue(current, candidate));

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
  const findByKey = db.prepare('SELECT * FROM menus WHERE key = ?');
  const insert = db.prepare(
    `INSERT INTO menus (key, parentKey, label, path, icon, groupKey, sortOrder, permissionKeys, permissionMode, visible, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'any', 1, ?, ?)`
  );
  const menuIds = new Map();
  for (const menu of MENUS) {
    const existing = findByKey.get(menu.key);
    if (existing) {
      // S1：字段级幂等迁移——只有「库里仍等于 legacy 旧值」的字段才跟随新种子，
      // 管理员改过的名称/排序/父级/路径保持原样；迁移后再次启动不会重复改写。
      const patch = {};
      for (const [field, legacyValue] of Object.entries(menu.legacy || {})) {
        if (!legacyMatches(existing[field], legacyValue)) continue;
        if (sameValue(existing[field], menu[field])) continue;
        // permissionKeys 在库里是 JSON 字符串，patch 时必须序列化，避免数组被当成命名参数
        patch[field] = field === 'permissionKeys' ? JSON.stringify(menu[field]) : menu[field];
      }
      const fields = Object.keys(patch);
      if (fields.length) {
        db.prepare(
          `UPDATE menus SET ${fields.map((field) => `${field} = ?`).join(', ')}, updatedAt = ? WHERE id = ?`
        ).run(...fields.map((field) => patch[field]), stamp, existing.id);
      }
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

  // S1 下线入口：隐藏但保留行，避免历史审计与角色绑定丢失
  const retire = db.prepare('UPDATE menus SET visible = 0, updatedAt = ? WHERE id = ?');
  for (const key of RETIRED_MENUS) {
    const row = findByKey.get(key);
    if (!row || Number(row.visible) === 0) continue;
    retire.run(stamp, row.id);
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
