import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Bell,
  BellRing,
  BookOpenText,
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  ClipboardCheck,
  Cpu,
  FileCheck2,
  FileDiff,
  FolderKanban,
  Gauge,
  GitBranch,
  HeartPulse,
  Inbox,
  LayoutDashboard,
  Menu,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  TrendingUp,
  Users,
  UsersRound,
  X
} from 'lucide-react';
import { api } from '../lib/api';
import { timeAgo } from '../lib/format';
import { refreshInbox, useInbox } from '../lib/inbox';
import { useSession } from '../lib/session';
import type { WorkspaceTeam } from '../lib/types';
import { Avatar } from './ui';
import './layout.css';

function WorkspaceSwitcher() {
  const { workspace, switchWorkspace } = useSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const current = workspace.current;
  const canSwitch = workspace.teams.length > 1;

  const handleSwitch = async (team: WorkspaceTeam) => {
    if (team.isCurrent || busy) {
      setOpen(false);
      return;
    }
    setBusy(true);
    try {
      await switchWorkspace(team.teamId);
    } finally {
      setBusy(false);
      setOpen(false);
    }
  };

  if (!current) return null;

  return (
    <div className="workspace-switcher" ref={panelRef}>
      <button
        type="button"
        className="workspace-trigger"
        onClick={() => setOpen((o) => !o)}
        disabled={!canSwitch}
        title={canSwitch ? '点击切换团队' : `当前归属：${current.teamName}`}
      >
        <span className="workspace-avatar">{current.teamName.charAt(0)}</span>
        <div>
          <strong>{current.teamName}</strong>
          <span>{current.deptName || '未分配部门'}</span>
        </div>
        {canSwitch && <ArrowUpRight size={14} />}
      </button>

      {open && canSwitch && (
        <div className="workspace-dropdown">
          <div className="workspace-dropdown-head">
            <strong>切换工作团队</strong>
            <span>你同时归属 {workspace.teams.length} 个团队，点击切换当前活动团队</span>
          </div>
          <div className="workspace-list">
            {workspace.teams.map((team) => (
              <button
                key={team.teamId}
                type="button"
                className={`workspace-item ${team.isCurrent ? 'is-current' : ''}`}
                onClick={() => handleSwitch(team)}
                disabled={busy || team.isCurrent}
              >
                <span className="workspace-item-avatar">{team.teamName.charAt(0)}</span>
                <div>
                  <strong>{team.teamName}</strong>
                  <span>
                    {team.deptName || '未分配部门'}
                    {team.position ? ` · ${team.position}` : ''}
                  </span>
                </div>
                {team.isCurrent && <Check size={16} />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

type NavEntry = {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  end?: boolean;
  /** 任一命中即可显示；不填表示所有角色可见 */
  permissions?: string[];
};
type NavGroup = { key: string; label: string; icon: typeof LayoutDashboard; items: NavEntry[] };

const standaloneNav: NavEntry[] = [
  { to: '/', label: '工作台', icon: LayoutDashboard, end: true }
];

const workspaceGroups: NavGroup[] = [
  {
    key: 'scope',
    label: '规划与范围',
    icon: Inbox,
    items: [
      { to: '/requirements', label: '需求管理', icon: Inbox },
      { to: '/projects', label: '项目管理', icon: FolderKanban }
    ]
  },
  {
    key: 'execution',
    label: '执行与日报',
    icon: BookOpenText,
    items: [
      { to: '/daily-reports', label: '日报管理', icon: BookOpenText, end: true },
      { to: '/daily-reports/quick', label: '快速日报', icon: Smartphone },
      { to: '/assistant', label: '智能辅助', icon: Sparkles },
      { to: '/reviews', label: '日报审阅', icon: ClipboardCheck, permissions: ['daily:viewAll', 'project:task'] },
      { to: '/acceptances', label: '验收审核', icon: FileCheck2, permissions: ['project:task'] }
    ]
  },
  {
    key: 'change',
    label: '变更与风险',
    icon: FileDiff,
    items: [
      { to: '/issues', label: 'Issue 管理', icon: CircleAlert },
      { to: '/changes', label: '变更中心', icon: FileDiff, permissions: ['project:change', 'project:change:decide'] },
      { to: '/alerts', label: '预警中心', icon: BellRing, permissions: ['team:view', 'project:task', 'project:checkin'] }
    ]
  },
  {
    key: 'assets',
    label: '资产与协作',
    icon: Cpu,
    items: [
      { to: '/software', label: '工控软件', icon: Cpu },
      { to: '/notifications', label: '通知中心', icon: Bell }
    ]
  }
];

const teamNavigation = [
  { to: '/team/cockpit', label: '驾驶舱', icon: Gauge, permission: 'team:view' },
  { to: '/team/health', label: '健康与负荷', icon: HeartPulse, permission: 'team:view' },
  { to: '/team/calendar', label: '工作日历', icon: CalendarDays, permission: 'team:view' },
  { to: '/team/calibration', label: '估算校准', icon: TrendingUp, permission: 'team:view' },
  { to: '/team/tuning', label: '规则调优', icon: SlidersHorizontal, permission: 'team:view' },
  { to: '/team/members', label: '团队成员', icon: UsersRound, permission: 'team:members' }
];

const teamGroup: NavGroup = {
  key: 'team',
  label: '团队管理',
  icon: UsersRound,
  items: teamNavigation as NavEntry[]
};

const systemNavigation = [
  { to: '/system/roles', label: '角色设置', icon: Settings, permission: 'system:role' },
  { to: '/system/users', label: '用户管理', icon: Users, permission: 'system:user' },
  { to: '/system/teams', label: '团队管理', icon: Building2, permission: 'system:team' },
  { to: '/system/flows', label: '审批流设置', icon: GitBranch, permission: 'system:flow' }
];

const systemGroup: NavGroup = {
  key: 'system',
  label: '系统设置',
  icon: Settings,
  items: systemNavigation as NavEntry[]
};

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <span className="brand-orbit orbit-one" />
      <span className="brand-orbit orbit-two" />
      <span className="brand-core" />
    </span>
  );
}

function NavItem({
  to,
  label,
  icon: Icon,
  end,
  badge,
  dot,
  sub
}: {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  end?: boolean;
  badge?: number;
  dot?: boolean;
  sub?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) => `nav-item ${isActive ? 'active' : ''} ${sub ? 'is-sub' : ''}`}
    >
      <Icon size={18} strokeWidth={1.9} />
      <span>{label}</span>
      {dot && <span className="nav-dot" />}
      {badge ? <span className="nav-badge">{badge > 99 ? '99+' : badge}</span> : null}
    </NavLink>
  );
}

function NavGroupBox({
  group,
  open,
  onToggle,
  activeChild,
  children
}: {
  group: NavGroup;
  open: boolean;
  onToggle: () => void;
  activeChild?: string;
  children: React.ReactNode;
}) {
  const { icon: GroupIcon } = group;
  return (
    <div className={`nav-group ${activeChild ? 'has-active' : ''} ${open ? 'is-open' : ''}`}>
      <button
        type="button"
        className="nav-group-head"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={`${group.label} 导航组`}
      >
        <span className="nav-group-head-icon">
          <GroupIcon size={18} strokeWidth={1.9} />
        </span>
        <span className="nav-group-head-label">{group.label}</span>
        {activeChild && <span className="nav-group-head-dot" />}
        <ChevronDown size={14} className="nav-group-caret" />
      </button>
      <div
        className="nav-group-body"
        style={{ '--nav-group-count': group.items.length } as React.CSSProperties}
      >
        <div className="nav-group-body-inner">{children}</div>
      </div>
    </div>
  );
}

function IdentitySwitcher() {
  const { actor, accounts, identity, switchTo, can, profile, permissionGroups } = useSession();
  const navigate = useNavigate();
  const inbox = useInbox(identity);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'info' | 'switch'>('info');
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const displayName = actor?.name || '未分配账号';
  const displayRole = actor ? actor.roleLabel : '正在读取身份…';
  const unread = inbox?.unread ?? 0;
  const todos = (inbox?.todos ?? []).filter((item) => item.count > 0);
  const todoTotal = todos.reduce((sum, item) => sum + item.count, 0);
  const grantedGroups = permissionGroups
    .map((group) => ({
      label: group.label,
      count: group.permissions.filter((permission) => actor?.permissions.includes(permission.key)).length
    }))
    .filter((group) => group.count > 0);

  const go = (link: string) => {
    setOpen(false);
    navigate(link);
  };

  const openNotification = async (id: number, link: string, read: boolean) => {
    if (!read) {
      try {
        await api.markNotificationRead(id);
      } catch {
        /* 状态刷新失败时仍然跳转 */
      }
    }
    refreshInbox(identity);
    go(link || '/notifications');
  };

  const readAll = async () => {
    try {
      await api.markAllNotificationsRead();
    } finally {
      refreshInbox(identity);
    }
  };

  return (
    <div className="identity-switcher" ref={panelRef}>
      {open && (
        <div className="identity-panel profile-panel">
          <div className="profile-head">
            <Avatar name={displayName} size={40} />
            <div className="profile-id">
              <strong>{displayName}</strong>
              <span>{displayRole}</span>
            </div>
            <button className="profile-close" aria-label="关闭个人信息" onClick={() => setOpen(false)}>
              <X size={15} />
            </button>
          </div>

          <dl className="profile-meta">
            <div>
              <dt>工号</dt>
              <dd>{profile?.employeeId || '未登记'}</dd>
            </div>
            <div>
              <dt>邮箱</dt>
              <dd>{profile?.email || '未登记'}</dd>
            </div>
            <div>
              <dt>权限</dt>
              <dd>{actor ? `${actor.permissions.length} 项` : '—'}</dd>
            </div>
          </dl>

          {grantedGroups.length > 0 && (
            <div className="profile-chips">
              {grantedGroups.map((group) => (
                <span key={group.label}>
                  {group.label} <em>{group.count}</em>
                </span>
              ))}
            </div>
          )}

          <div className="profile-tabs" role="tablist">
            <button
              role="tab"
              aria-selected={tab === 'info'}
              className={tab === 'info' ? 'active' : ''}
              onClick={() => setTab('info')}
            >
              信息与待办
            </button>
            <button
              role="tab"
              aria-selected={tab === 'switch'}
              className={tab === 'switch' ? 'active' : ''}
              onClick={() => setTab('switch')}
            >
              切换身份
            </button>
          </div>

          {tab === 'info' ? (
            <div className="profile-body">
              <section className="profile-section">
                <header>
                  <span>待我处理</span>
                  <em>{todoTotal ? `${todoTotal} 项` : '无'}</em>
                </header>
                {todos.length > 0 ? (
                  <ul className="profile-todos">
                    {todos.slice(0, 4).map((item) => (
                      <li key={item.key}>
                        <button onClick={() => go(item.link)}>
                          <span>{item.label}</span>
                          <em>{item.count}</em>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="profile-empty">评审、审批、逾期任务都不在你名下。</p>
                )}
              </section>

              <section className="profile-section">
                <header>
                  <span>消息分类</span>
                  <em>{unread ? `${unread} 条未读` : '全部已读'}</em>
                </header>
                <div className="profile-groups">
                  {(inbox?.groups ?? []).map((group) => (
                    <button key={group.key} onClick={() => go(group.link)}>
                      <span>{group.label}</span>
                      <em>{group.count}</em>
                    </button>
                  ))}
                </div>
              </section>

              <section className="profile-section">
                <header>
                  <span>最近消息</span>
                  <em>{inbox?.total ?? 0} 条</em>
                </header>
                {inbox?.latest?.length ? (
                  <ul className="profile-latest">
                    {inbox.latest.map((notification) => (
                      <li key={notification.id}>
                        <button onClick={() => openNotification(notification.id, notification.link, notification.read)}>
                          <span className={`profile-dot tone-${notification.kindMeta.tone} ${notification.read ? '' : 'is-unread'}`} />
                          <div>
                            <strong>{notification.title}</strong>
                            <em>
                              {notification.kindMeta.label} · {timeAgo(notification.createdAt)}
                            </em>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="profile-empty">消息中心还没有属于你的动态。</p>
                )}
              </section>

              <div className="profile-actions">
                <button className="profile-primary" onClick={() => go('/notifications')}>
                  <Bell size={14} />
                  进入消息中心
                </button>
                {unread > 0 && (
                  <button className="profile-quiet" onClick={readAll}>
                    <Check size={14} />
                    全部标为已读
                  </button>
                )}
                {can('system:role') && (
                  <Link className="profile-quiet" to="/system/roles" onClick={() => setOpen(false)}>
                    <Settings size={14} />
                    权限设置
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <div className="profile-body">
              <span className="identity-caption">切换身份体验权限</span>
              <div className="identity-list">
                {accounts.map((account) => (
                  <button
                    key={account.name}
                    className={`identity-item ${account.name === (identity || actor?.name) ? 'selected' : ''}`}
                    onClick={() => {
                      switchTo(account.name);
                      setOpen(false);
                    }}
                  >
                    <Avatar name={account.name} size={24} />
                    <div>
                      <strong>{account.name}</strong>
                      <span>{account.roleLabel}</span>
                    </div>
                    {account.name === (identity || actor?.name) && <Check size={15} />}
                  </button>
                ))}
              </div>
              <p className="identity-hint">演示环境以身份切换代替登录，权限与工作台内容会随角色变化。</p>
            </div>
          )}
        </div>
      )}
      <button
        className="user-card"
        aria-expanded={open}
        onClick={() => {
          setTab('info');
          setOpen((value) => !value);
        }}
      >
        <Avatar name={displayName} size={36} />
        <div>
          <strong>{displayName}</strong>
          <span>{displayRole}</span>
        </div>
        {unread > 0 && <span className="user-card-badge">{unread > 99 ? '99+' : unread}</span>}
        <ChevronUp size={15} className={open ? 'identity-caret is-open' : 'identity-caret'} />
      </button>
    </div>
  );
}

export default function Layout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { can, identity } = useSession();
  const inbox = useInbox(identity);
  const unread = inbox?.unread ?? 0;

  // 权限过滤：工作空间、团队 & 系统组
  const workspaceGroupsFiltered = useMemo(
    () =>
      workspaceGroups
        .map((group) => ({
          ...group,
          items: group.items.filter(
            (item) => !item.permissions || item.permissions.some((permission) => can(permission))
          )
        }))
        .filter((group) => group.items.length > 0),
    [can, identity]
  );
  const teamItems = useMemo(
    () => teamNavigation.filter((item) => can(item.permission)) as NavEntry[],
    [can, identity]
  );
  const systemItems = useMemo(
    () => systemNavigation.filter((item) => can(item.permission)) as NavEntry[],
    [can, identity]
  );

  const teamGroupFiltered: NavGroup = useMemo(
    () => ({ ...teamGroup, items: teamItems }),
    [teamItems]
  );
  const systemGroupFiltered: NavGroup = useMemo(
    () => ({ ...systemGroup, items: systemItems }),
    [systemItems]
  );

  // 合并所有分组 + 路由前缀 → group key 映射
  const allGroups: NavGroup[] = useMemo(() => {
    const groups: NavGroup[] = [...workspaceGroupsFiltered];
    if (teamItems.length > 0) groups.push(teamGroupFiltered);
    if (systemItems.length > 0) groups.push(systemGroupFiltered);
    return groups;
  }, [workspaceGroupsFiltered, teamItems, systemItems, teamGroupFiltered, systemGroupFiltered]);

  const [openedGroups, setOpenedGroups] = useState<Set<string>>(() => new Set(['scope', 'execution']));

  // active → group：当前路径前缀命中某个 group 的子项时，自动展开该组
  useEffect(() => {
    const path = location.pathname;
    const matchedKey = allGroups.find((g) => g.items.some((item) => path === item.to || path.startsWith(`${item.to}/`)))?.key;
    if (!matchedKey) return;
    setOpenedGroups((prev) => (prev.has(matchedKey) ? prev : new Set(prev).add(matchedKey)));
  }, [location.pathname, allGroups]);

  // 路由或身份切换时收起移动端抽屉；分组折叠不触发
  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname, identity]);

  const toggleGroup = (key: string) => {
    setOpenedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    refreshInbox(identity);
  }, [location.pathname, identity]);

  return (
    <div className="app-shell">
      <div
        className={`sidebar-backdrop ${mobileOpen ? 'is-visible' : ''}`}
        onClick={() => setMobileOpen(false)}
      />
      <aside className={`sidebar ${mobileOpen ? 'is-open' : ''}`}>
        <div className="sidebar-top">
          <NavLink to="/" className="brand">
            <BrandMark />
            <div className="brand-copy">
              <strong>Insight</strong>
              <span>PROJECT OS</span>
            </div>
          </NavLink>
          <button
            className="mobile-close"
            aria-label="关闭导航"
            onClick={() => setMobileOpen(false)}
          >
            <X size={19} />
          </button>
        </div>

        <WorkspaceSwitcher />

        <nav className="sidebar-nav">
          <span className="nav-caption">工作空间</span>
          {standaloneNav.map((item) => (
            <NavItem
              key={item.to}
              to={item.to}
              label={item.label}
              icon={item.icon}
              end={item.end}
            />
          ))}

          {workspaceGroupsFiltered.map((group) => {
            const activeChild = group.items.find(
              (item) =>
                location.pathname === item.to ||
                (!item.end && location.pathname.startsWith(`${item.to}/`))
            )?.to;
            return (
              <NavGroupBox
                key={group.key}
                group={group}
                open={openedGroups.has(group.key)}
                onToggle={() => toggleGroup(group.key)}
                activeChild={activeChild}
              >
                {group.items.map((item) => (
                  <NavItem
                    key={item.to}
                    to={item.to}
                    label={item.label}
                    icon={item.icon}
                    end={item.end}
                    sub
                    badge={item.to === '/notifications' ? unread : undefined}
                  />
                ))}
              </NavGroupBox>
            );
          })}

          {teamItems.length > 0 && (
            <>
              <span className="nav-caption nav-caption-group">团队管理</span>
              <NavGroupBox
                group={teamGroupFiltered}
                open={openedGroups.has('team')}
                onToggle={() => toggleGroup('team')}
                activeChild={teamGroupFiltered.items.find(
                  (item) =>
                    location.pathname === item.to ||
                    (!item.end && location.pathname.startsWith(`${item.to}/`))
                )?.to}
              >
                {teamGroupFiltered.items.map((item) => (
                  <NavItem key={item.to} to={item.to} label={item.label} icon={item.icon} sub />
                ))}
              </NavGroupBox>
            </>
          )}

          {systemItems.length > 0 && (
            <>
              <span className="nav-caption nav-caption-group">系统设置</span>
              <NavGroupBox
                group={systemGroupFiltered}
                open={openedGroups.has('system')}
                onToggle={() => toggleGroup('system')}
                activeChild={systemGroupFiltered.items.find(
                  (item) =>
                    location.pathname === item.to ||
                    (!item.end && location.pathname.startsWith(`${item.to}/`))
                )?.to}
              >
                {systemGroupFiltered.items.map((item) => (
                  <NavItem key={item.to} to={item.to} label={item.label} icon={item.icon} sub />
                ))}
              </NavGroupBox>
            </>
          )}
        </nav>

        <div className="sidebar-insight">
          <span className="insight-icon">
            <Sparkles size={15} />
          </span>
          <strong>让交付有迹可循</strong>
          <p>从需求评审、任务拆解到日报沉淀，一个工作台完成。</p>
          <button onClick={() => navigate('/projects')}>
            查看项目进展 <ArrowUpRight size={13} />
          </button>
        </div>

        <div className="sidebar-footer">
          <IdentitySwitcher />
        </div>
      </aside>

      <div className="mobile-topbar">
        <NavLink to="/" className="brand brand-mobile">
          <BrandMark />
          <div className="brand-copy">
            <strong>Insight</strong>
            <span>PROJECT OS</span>
          </div>
        </NavLink>
        <button className="mobile-menu" onClick={() => setMobileOpen(true)} aria-label="打开导航">
          <Menu size={22} />
        </button>
      </div>

      <main className="main-content">
        <Outlet key={identity || 'default'} />
      </main>
    </div>
  );
}
