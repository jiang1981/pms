import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  X
} from 'lucide-react';
import { api } from '../lib/api';
import { menuIconOf } from '../lib/menuIcons';
import { timeAgo } from '../lib/format';
import { refreshInbox, useInbox } from '../lib/inbox';
import { useSession } from '../lib/session';
import type { MenuNode, WorkspaceTeam } from '../lib/types';
import { Avatar } from './ui';
import TopBar from './TopBar';

/** 侧栏细滚动条：6px、透明底、半透明白滑块 */
const THIN_SCROLL =
  '[scrollbar-width:thin] [scrollbar-color:rgba(255,255,255,0.18)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-0 [&::-webkit-scrollbar-thumb]:bg-[rgba(255,255,255,0.16)] [&::-webkit-scrollbar-thumb]:[background-clip:content-box] [&::-webkit-scrollbar-thumb:hover]:bg-[rgba(255,255,255,0.28)]';

/* 基础样式不再内置 hover 字色：激活项是浅底深字，任何 hover 亮色都会让它变成白底白字 */
const NAV_ITEM_BASE =
  'relative flex items-center gap-[11px] rounded-[10px] px-3 no-underline transition-[background,color,transform] duration-[180ms]';

/** 一级项 / 子项两套口径；子项激活标记左移 24px，挂在一级项下时贴左 0 */
function navItemClass(active: boolean, sub: boolean, stacked: boolean) {
  if (sub) {
    return `${NAV_ITEM_BASE} ml-1.5 min-h-[38px] rounded-l-none rounded-r-[8px] border-y-0 border-l border-r-0 border-solid border-[rgba(255,255,255,0.08)] text-[12.5px] [font-weight:450] [@media(max-height:820px)]:min-h-[30px] [@media(max-height:820px)]:text-[12px] ${
      active
        ? `bg-[#e7eee9]! font-semibold! text-[#10251f]! after:absolute after:h-[22px] after:w-[3px] after:rounded-r-[3px] after:bg-[#d8bb7e] after:content-[''] ${stacked ? 'after:left-0' : 'after:left-[-24px]'}`
        : 'text-[#8da59b]! hover:bg-[rgba(255,255,255,0.04)]! hover:text-[#eaf0ec]!'
    }`;
  }
  return `${NAV_ITEM_BASE} min-h-[43px] text-[13px] font-medium [@media(max-height:820px)]:min-h-[34px] ${
    active
      ? `bg-[#e7eee9]! font-semibold! text-[#10251f]! shadow-[0_7px_16px_rgba(4,15,11,0.18)] after:absolute after:left-[-18px] after:h-[18px] after:w-[3px] after:rounded-r-[3px] after:bg-[#d8bb7e] after:content-['']`
      : 'text-[#a8bbb2]! hover:bg-[rgba(255,255,255,0.055)] hover:text-[#f3f7f4]!'
  }`;
}

/** 通知分类的圆点取色 */
const PROFILE_DOT_TONE: Record<string, string> = {
  warning: 'bg-[#d9a95f]',
  success: 'bg-[#6dbf96]',
  danger: 'bg-[#d97b7b]',
  info: 'bg-[#79aec7]'
};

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
    <div className="relative mx-1 mt-[30px] mb-[22px]" ref={panelRef}>
      <button
        type="button"
        className="flex w-full items-center gap-2.5 rounded-xl border border-solid border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.045)] p-2.5 text-left transition-[background,border-color] duration-150 enabled:hover:border-[rgba(255,255,255,0.14)] enabled:hover:bg-[rgba(255,255,255,0.08)] disabled:cursor-default"
        onClick={() => setOpen((o) => !o)}
        disabled={!canSwitch}
        title={canSwitch ? '点击切换团队' : `当前归属：${current.teamName}`}
      >
        <span className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[linear-gradient(135deg,var(--accent-500),var(--accent-600))] font-[family-name:var(--font-display)] text-sm font-bold text-white">
          {current.teamName.charAt(0)}
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <strong className="text-xs font-semibold text-[#eef3f0]">{current.teamName}</strong>
          <span className="text-[length:var(--text-meta)] text-[#8ea49a]">{current.deptName || '未分配部门'}</span>
        </div>
        {canSwitch && <ArrowUpRight size={14} className="ml-auto shrink-0 text-[#71897d]" />}
      </button>

      {open && canSwitch && (
        <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 rounded-[10px] border border-solid border-[rgba(255,255,255,0.1)] bg-[#1e2a25] p-2 shadow-[0_8px_24px_rgba(0,0,0,0.3)]">
          <div className="mb-1.5 border-x-0 border-b border-t-0 border-solid border-[rgba(255,255,255,0.06)] px-1.5 pt-1 pb-2.5">
            <strong className="block text-xs font-semibold text-[#eef3f0]">切换工作团队</strong>
            <span className="mt-0.5 block text-[length:var(--text-meta)] text-[#8ea49a]">
              你同时归属 {workspace.teams.length} 个团队，点击切换当前活动团队
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            {workspace.teams.map((team) => (
              <button
                key={team.teamId}
                type="button"
                className={`flex w-full items-center gap-2.5 rounded-[8px] border border-solid p-2 text-left transition-[background,border-color] duration-[120ms] disabled:cursor-default ${
                  team.isCurrent
                    ? 'border-[rgba(61,139,111,0.3)] bg-[rgba(61,139,111,0.15)]'
                    : 'border-transparent bg-transparent enabled:hover:bg-[rgba(255,255,255,0.06)]'
                }`}
                onClick={() => handleSwitch(team)}
                disabled={busy || team.isCurrent}
              >
                <span
                  className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[13px] font-semibold ${
                    team.isCurrent
                      ? 'bg-[rgba(61,139,111,0.3)]! text-[#7ee4c5]!'
                      : 'bg-[rgba(255,255,255,0.08)] text-[#c4d6cd]'
                  }`}
                >
                  {team.teamName.charAt(0)}
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <strong className="text-xs font-semibold text-[#eef3f0]">{team.teamName}</strong>
                  <span className="text-[length:var(--text-meta)] text-[#8ea49a]">
                    {team.deptName || '未分配部门'}
                    {team.position ? ` · ${team.position}` : ''}
                  </span>
                </div>
                {team.isCurrent && <Check size={16} className="shrink-0 text-[#3d8b6f]" />}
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
  /** 导航缩写 / 黑话的解释，作为 title 与读屏补充说明 */
  hint?: string;
  children?: NavEntry[];
};
type NavGroup = { key: string; label: string; icon: typeof LayoutDashboard; items: NavEntry[] };

/** L6：图标白名单集中到 lib/menuIcons，未知值回退 Circle */
function iconOf(menu: MenuNode) {
  return menuIconOf(menu.icon);
}

function isGroup(menu: MenuNode) {
  return menu.children.length > 0;
}

function BrandMark({ className = '' }: { className?: string }) {
  return (
    <span
      className={`relative inline-flex h-9 w-9 items-center justify-center overflow-hidden rounded-[11px] bg-[linear-gradient(145deg,#e8eee4,#bdd8c9)] shadow-[0_7px_20px_rgba(0,0,0,0.22)] ${className}`}
      aria-hidden="true"
    >
      <span className="absolute h-6 w-6 rotate-[26deg] scale-x-[0.55] rounded-full border border-solid border-[#315d4e]" />
      <span className="absolute h-6 w-6 rotate-[-32deg] scale-x-[0.55] rounded-full border border-solid border-[#315d4e]" />
      <span className="h-[7px] w-[7px] rounded-full bg-[#173e31] shadow-[0_0_0_3px_rgba(23,62,49,0.12)]" />
    </span>
  );
}

function NavItem({
  to,
  label,
  icon: Icon,
  end,
  hint,
  badge,
  dot,
  sub,
  stacked
}: {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  end?: boolean;
  hint?: string;
  badge?: number;
  dot?: boolean;
  sub?: boolean;
  stacked?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      title={hint ? `${label}：${hint}` : undefined}
      aria-label={hint ? `${label}，${hint}` : undefined}
      className={({ isActive }) => navItemClass(isActive, !!sub, !!stacked)}
    >
      {({ isActive }) => (
        <>
          <Icon size={18} strokeWidth={1.9} className={isActive ? 'text-[#245746]' : undefined} />
          <span>{label}</span>
          {dot && <span className="ml-auto h-[5px] w-[5px] rounded-full bg-[#d9b66d]" />}
          {badge ? (
            <span className="ml-auto min-w-[20px] rounded-full bg-[var(--danger-600,#b4483c)] px-1.5 py-px text-center text-[11px] font-semibold leading-[17px] text-white">
              {badge > 99 ? '99+' : badge}
            </span>
          ) : null}
        </>
      )}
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
    <div className="relative my-0.5">
      <button
        type="button"
        className={`flex min-h-[40px] w-full items-center gap-[11px] rounded-[10px] border-none bg-transparent px-3 text-left text-xs transition-[background,color] duration-[180ms] hover:bg-[rgba(255,255,255,0.045)] hover:text-[#eaf0ec] [@media(max-height:820px)]:min-h-[34px] ${
          activeChild
            ? 'bg-[rgba(255,255,255,0.06)]! font-semibold! text-[#f3f7f4]!'
            : 'text-[#9db3a9] [font-weight:550]'
        }`}
        onClick={onToggle}
        aria-expanded={open}
        aria-label={`${group.label} 导航组`}
      >
        <span className="inline-flex w-[18px] shrink-0 items-center justify-center">
          <GroupIcon size={18} strokeWidth={1.9} />
        </span>
        <span className="min-w-0 flex-1 truncate">{group.label}</span>
        {activeChild && (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#d9bd85] shadow-[0_0_0_3px_rgba(217,189,133,0.14)]" />
        )}
        <ChevronDown
          size={14}
          className={`shrink-0 text-[#728b80] transition-transform duration-[220ms] ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <div
        className={`overflow-hidden [transition:max-height_0.26s_ease,padding_0.2s_ease,opacity_0.18s_ease] ${
          open
            ? 'max-h-[calc(var(--nav-group-count,6)*40px+12px)] pl-[18px] opacity-100'
            : 'pointer-events-none max-h-0 pl-0 pr-0 opacity-0'
        }`}
        style={{ '--nav-group-count': group.items.length } as React.CSSProperties}
      >
        <div className="flex flex-col gap-0.5 pt-1 pb-0.5">{children}</div>
      </div>
    </div>
  );
}

function IdentitySwitcher() {
  const { actor, user, can, profile, permissionGroups, logout } = useSession();
  const navigate = useNavigate();
  const identity = user?.name || '';
  const inbox = useInbox(identity);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'info' | 'account'>('info');
  const [signingOut, setSigningOut] = useState(false);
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
    <div className="relative" ref={panelRef}>
      {open && (
        <div
          className={`fixed bottom-[14px] left-[14px] z-[5] max-h-[min(620px,calc(100vh-34px))] w-[min(326px,calc(100vw-28px))] overflow-y-auto rounded-[14px] border border-solid border-[rgba(255,255,255,0.1)] bg-[#16302a] p-3 shadow-[0_20px_44px_rgba(4,15,11,0.44)] ${THIN_SCROLL}`}
        >
          <div className="flex items-center gap-2.5 border-x-0 border-b border-t-0 border-solid border-[rgba(255,255,255,0.08)] pb-[11px]">
            <Avatar name={displayName} size={40} />
            <div className="flex min-w-0 flex-col gap-0.5">
              <strong className="text-sm font-[650] tracking-[-0.02em] text-[#f2f7f4]">{displayName}</strong>
              <span className="text-[length:var(--text-meta)] text-[#8fa79c]">{displayRole}</span>
            </div>
            <button
              className="ml-auto grid h-[26px] w-[26px] place-items-center rounded-[8px] border-none bg-[rgba(255,255,255,0.06)] p-0 text-[#a9beb5] hover:bg-[rgba(255,255,255,0.12)] hover:text-[var(--accent-50)]"
              aria-label="关闭个人信息"
              onClick={() => setOpen(false)}
            >
              <X size={15} />
            </button>
          </div>

          <dl className="m-0 mt-3 grid grid-cols-2 gap-x-3 gap-y-[9px]">
            <div>
              <dt className="text-[length:var(--text-meta)] font-semibold tracking-[0.1em] text-[#7c948a]">工号</dt>
              <dd className="mt-0.5 truncate text-[11px] text-[#dbe6e0]">{profile?.employeeId || '未登记'}</dd>
            </div>
            <div>
              <dt className="text-[length:var(--text-meta)] font-semibold tracking-[0.1em] text-[#7c948a]">邮箱</dt>
              <dd className="mt-0.5 truncate text-[11px] text-[#dbe6e0]">{profile?.email || '未登记'}</dd>
            </div>
            <div>
              <dt className="text-[length:var(--text-meta)] font-semibold tracking-[0.1em] text-[#7c948a]">权限</dt>
              <dd className="mt-0.5 truncate text-[11px] text-[#dbe6e0]">
                {actor ? `${actor.permissions.length} 项` : '—'}
              </dd>
            </div>
          </dl>

          {grantedGroups.length > 0 && (
            <div className="mt-[11px] flex flex-wrap gap-[5px]">
              {grantedGroups.map((group) => (
                <span
                  key={group.label}
                  className="inline-flex items-center gap-1 rounded-[7px] border border-solid border-[rgba(217,189,133,0.28)] bg-[rgba(217,189,133,0.1)] px-[7px] py-[3px] text-[length:var(--text-meta)] font-semibold text-[#dcc79b]"
                >
                  {group.label} <em className="not-italic text-[#f0e3c4]">{group.count}</em>
                </span>
              ))}
            </div>
          )}

          <div className="my-3 grid grid-cols-2 gap-1 rounded-[9px] bg-[rgba(255,255,255,0.05)] p-[3px]" role="tablist">
            <button
              role="tab"
              aria-selected={tab === 'info'}
              className={`rounded-[7px] border-none py-1.5 text-[length:var(--text-meta)] font-semibold transition-[background,color] duration-[160ms] ${
                tab === 'info' ? 'bg-[#1f3d35]! text-[var(--accent-50)]!' : 'bg-transparent text-[#93aa9f]'
              }`}
              onClick={() => setTab('info')}
            >
              信息与待办
            </button>
            <button
              role="tab"
              aria-selected={tab === 'account'}
              className={`rounded-[7px] border-none py-1.5 text-[length:var(--text-meta)] font-semibold transition-[background,color] duration-[160ms] ${
                tab === 'account' ? 'bg-[#1f3d35]! text-[var(--accent-50)]!' : 'bg-transparent text-[#93aa9f]'
              }`}
              onClick={() => setTab('account')}
            >
              账号与安全
            </button>
          </div>

          {tab === 'info' ? (
            <div className="flex flex-col gap-[13px]">
              <section>
                <header className="mb-[7px] flex items-baseline justify-between gap-2">
                  <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.12em] text-[#c3d4cc]">待我处理</span>
                  <em className="text-[length:var(--text-meta)] not-italic text-[#8aa298]">{todoTotal ? `${todoTotal} 项` : '无'}</em>
                </header>
                {todos.length > 0 ? (
                  <ul className="m-0 flex list-none flex-col gap-[3px] p-0">
                    {todos.slice(0, 4).map((item) => (
                      <li key={item.key}>
                        <button
                          className="flex w-full items-center gap-2 rounded-[8px] border-none bg-[rgba(255,255,255,0.04)] px-2 py-1.5 text-left text-[#dbe6e0] transition-[background] duration-[160ms] hover:bg-[rgba(255,255,255,0.1)]"
                          onClick={() => go(item.link)}
                        >
                          <span className="min-w-0 flex-1 truncate text-[11px]">{item.label}</span>
                          <em className="shrink-0 text-[11.5px] font-bold not-italic text-[#f0d3a0]">{item.count}</em>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 rounded-[8px] bg-[rgba(255,255,255,0.035)] px-[9px] py-2 text-[length:var(--text-meta)] leading-[1.6] text-[#87a096]">
                    评审、审批、逾期任务都不在你名下。
                  </p>
                )}
              </section>

              <section>
                <header className="mb-[7px] flex items-baseline justify-between gap-2">
                  <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.12em] text-[#c3d4cc]">消息分类</span>
                  <em className="text-[length:var(--text-meta)] not-italic text-[#8aa298]">{unread ? `${unread} 条未读` : '全部已读'}</em>
                </header>
                <div className="grid grid-cols-2 gap-[5px]">
                  {(inbox?.groups ?? []).map((group) => (
                    <button
                      key={group.key}
                      className="flex items-center justify-between gap-1.5 rounded-[9px] border border-solid border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-[9px] py-[7px] text-[length:var(--text-meta)] text-[#cfdbd5] transition-[background,border-color] duration-[160ms] hover:border-[rgba(217,189,133,0.34)] hover:bg-[rgba(255,255,255,0.08)]"
                      onClick={() => go(group.link)}
                    >
                      <span>{group.label}</span>
                      <em className="text-[11px] font-bold not-italic text-[#e7c98f]">{group.count}</em>
                    </button>
                  ))}
                </div>
              </section>

              <section>
                <header className="mb-[7px] flex items-baseline justify-between gap-2">
                  <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.12em] text-[#c3d4cc]">最近消息</span>
                  <em className="text-[length:var(--text-meta)] not-italic text-[#8aa298]">{inbox?.total ?? 0} 条</em>
                </header>
                {inbox?.latest?.length ? (
                  <ul className="m-0 flex list-none flex-col gap-[3px] p-0">
                    {inbox.latest.map((notification) => (
                      <li key={notification.id}>
                        <button
                          className="flex w-full items-start gap-2 rounded-[8px] border-none bg-[rgba(255,255,255,0.04)] px-2 py-1.5 text-left text-[#dbe6e0] transition-[background] duration-[160ms] hover:bg-[rgba(255,255,255,0.1)]"
                          onClick={() => openNotification(notification.id, notification.link, notification.read)}
                        >
                          <span
                            className={`mt-1 h-[7px] w-[7px] shrink-0 rounded-full ${
                              PROFILE_DOT_TONE[notification.kindMeta.tone] ?? 'bg-[#5f7a70]'
                            } ${notification.read ? '' : 'shadow-[0_0_0_3px_rgba(217,189,133,0.16)]'}`}
                          />
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <strong className="truncate text-[11px] font-semibold text-[var(--accent-100)]">
                              {notification.title}
                            </strong>
                            <em className="text-[length:var(--text-meta)] not-italic text-[#87a096]">
                              {notification.kindMeta.label} · {timeAgo(notification.createdAt)}
                            </em>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="m-0 rounded-[8px] bg-[rgba(255,255,255,0.035)] px-[9px] py-2 text-[length:var(--text-meta)] leading-[1.6] text-[#87a096]">
                    消息中心还没有属于你的动态。
                  </p>
                )}
              </section>

              <div className="flex flex-wrap gap-1.5 pt-[3px]">
                <button
                  className="inline-flex items-center gap-[5px] rounded-[8px] border-none bg-[#d9bd85] px-2.5 py-[7px] text-[length:var(--text-meta)] font-semibold text-[#15221c] no-underline transition-[background,color] duration-[160ms] hover:bg-[#e7cd9b]"
                  onClick={() => go('/notifications')}
                >
                  <Bell size={14} />
                  进入消息中心
                </button>
                {unread > 0 && (
                  <button
                    className="inline-flex items-center gap-[5px] rounded-[8px] border border-solid border-[rgba(255,255,255,0.12)] bg-transparent px-2.5 py-[7px] text-[length:var(--text-meta)] font-semibold text-[#bcd0c7]! no-underline transition-[background,color] duration-[160ms] hover:bg-[rgba(255,255,255,0.07)] hover:text-[var(--accent-50)]!"
                    onClick={readAll}
                  >
                    <Check size={14} />
                    全部标为已读
                  </button>
                )}
                {can('system:role') && (
                  <Link
                    className="inline-flex items-center gap-[5px] rounded-[8px] border border-solid border-[rgba(255,255,255,0.12)] bg-transparent px-2.5 py-[7px] text-[length:var(--text-meta)] font-semibold text-[#bcd0c7]! no-underline transition-[background,color] duration-[160ms] hover:bg-[rgba(255,255,255,0.07)] hover:text-[var(--accent-50)]!"
                    to="/system/roles"
                    onClick={() => setOpen(false)}
                  >
                    <Settings size={14} />
                    权限设置
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-[13px]">
              <span className="mb-[9px] block text-[length:var(--text-meta)] font-semibold tracking-[0.14em] text-[#8fa79c]">
                账号与安全
              </span>
              <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-[9px]">
                <div>
                  <dt className="text-[length:var(--text-meta)] font-semibold tracking-[0.1em] text-[#7c948a]">登录账号</dt>
                  <dd className="mt-0.5 truncate text-[11px] text-[#dbe6e0]">{user?.username || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[length:var(--text-meta)] font-semibold tracking-[0.1em] text-[#7c948a]">角色</dt>
                  <dd className="mt-0.5 truncate text-[11px] text-[#dbe6e0]">{user?.roleLabel || '—'}</dd>
                </div>
                <div>
                  <dt className="text-[length:var(--text-meta)] font-semibold tracking-[0.1em] text-[#7c948a]">部门</dt>
                  <dd className="mt-0.5 truncate text-[11px] text-[#dbe6e0]">
                    {profile?.departmentName || '未分配'}
                  </dd>
                </div>
                <div>
                  <dt className="text-[length:var(--text-meta)] font-semibold tracking-[0.1em] text-[#7c948a]">会话</dt>
                  <dd className="mt-0.5 truncate text-[11px] text-[#dbe6e0]">已登录</dd>
                </div>
              </dl>
              <div className="flex flex-col gap-[5px]">
                <button
                  className="flex w-full items-center gap-2 rounded-[9px] border border-solid border-[rgba(255,255,255,0.12)] bg-transparent px-3 py-2 text-left text-[11.5px] font-semibold text-[#cddad4] transition-[background] duration-[160ms] hover:bg-[rgba(255,255,255,0.07)] hover:text-[var(--accent-50)]"
                  onClick={() => {
                    setOpen(false);
                    navigate('/change-password');
                  }}
                >
                  <KeyRound size={15} />
                  修改密码
                </button>
                <button
                  className="flex w-full items-center gap-2 rounded-[9px] border-none bg-[rgba(217,123,123,0.14)] px-3 py-2 text-left text-[11.5px] font-semibold text-[#f0c9c9] transition-[background] duration-[160ms] hover:bg-[rgba(217,123,123,0.24)]"
                  disabled={signingOut}
                  onClick={async () => {
                    setSigningOut(true);
                    try {
                      await logout();
                    } finally {
                      setSigningOut(false);
                      setOpen(false);
                      navigate('/login', { replace: true });
                    }
                  }}
                >
                  <LogOut size={15} />
                  {signingOut ? '正在退出…' : '退出登录'}
                </button>
              </div>
              <p className="mt-1 text-[length:var(--text-meta)] leading-[1.6] text-[#728b80]">
                身份由服务端会话确定，权限与工作台内容随账号角色变化。
              </p>
            </div>
          )}
        </div>
      )}
      <button
        className="flex w-full items-center gap-2.5 rounded-[10px] border-none bg-transparent p-[7px_8px] text-left text-inherit transition-[background] duration-[180ms] hover:bg-[rgba(255,255,255,0.05)]"
        aria-expanded={open}
        onClick={() => {
          setTab('info');
          setOpen((value) => !value);
        }}
      >
        <Avatar name={displayName} size={36} />
        <div className="flex flex-col gap-0.5">
          <strong className="text-xs font-semibold text-[#e6ede9]">{displayName}</strong>
          <span className="text-[length:var(--text-meta)] text-[#829a8f]">{displayRole}</span>
        </div>
        <ChevronUp
          size={15}
          className={`ml-1.5 shrink-0 text-[#728b80] transition-transform duration-[180ms] ${open ? 'rotate-180' : ''}`}
        />
      </button>
    </div>
  );
}

export default function Layout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const { menus, identity, features, can } = useSession();
  const inbox = useInbox(identity);
  const unread = inbox?.unread ?? 0;

  const mergeInbox = features?.mergeInbox !== false;
  const workbenchEnabled = features?.workbench !== false;

  // 导航合并：工作台改「我的工作」指向 /workbench；开关关闭时回旧工作台。
  // 菜单仍由服务端下发，这里只做入口归一与开关收敛，不作为安全边界。
  const normalizedMenus = useMemo(() => {
    const mapNode = (menu: MenuNode): MenuNode => ({
      ...menu,
      label: menu.key === 'workbench' ? (workbenchEnabled ? '我的工作' : '工作台') : menu.label,
      path: menu.key === 'workbench' ? (workbenchEnabled ? '/workbench' : '/') : menu.path,
      children: menu.children.map(mapNode)
    });
    return menus
      .filter((menu) => {
        if (menu.key === 'notifications' && mergeInbox) return false;
        if (menu.key === 'workbench' && workbenchEnabled && !can('workbench:view')) return false;
        return true;
      })
      .map(mapNode);
  }, [menus, workbenchEnabled, mergeInbox, can]);

  // 导航完全由服务端菜单下发：一级项按 sortOrder 顺序渲染，带子项的一级项渲染为可折叠分组。
  // S1：直达项与分组必须共用同一份一级排序，不能把所有直达项整体提到分组之前，
  // 否则「项目」「交付」等分组会被排到后面的直达项之后。
  const topMenus = useMemo(() => normalizedMenus.filter((menu) => !menu.parentKey), [normalizedMenus]);
  const groupMenus = useMemo(() => topMenus.filter(isGroup), [topMenus]);

  const [openedGroups, setOpenedGroups] = useState<Set<string>>(() => new Set<string>());

  // active → group：当前路径命中某个分组的子项时，自动展开该组
  useEffect(() => {
    const path = location.pathname;
    const matched = groupMenus.find((group) =>
      group.children.some(
        (child) => child.path && (path === child.path || path.startsWith(`${child.path}/`))
      )
    );
    if (!matched) return;
    setOpenedGroups((prev) => (prev.has(matched.key) ? prev : new Set(prev).add(matched.key)));
  }, [location.pathname, groupMenus]);

  // 路由变化时收起移动端抽屉；分组折叠不触发
  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  // 移动抽屉打开时支持 Esc 关闭，焦点不会停在画布外的菜单项上
  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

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

  const badgeOf = (path: string | null) => (path === '/notifications' ? unread : undefined);

  const renderDirect = (menu: MenuNode) => {
    if (!menu.path) return null;
    return (
      <NavItem
        key={menu.key}
        to={menu.path}
        label={menu.label}
        icon={iconOf(menu)}
        end={menu.path === '/'}
        badge={badgeOf(menu.path)}
      />
    );
  };

  const renderGroup = (menu: MenuNode) => {
    const children = menu.children.filter((child) => child.path);
    if (!children.length) return null;
    const group: NavGroup = {
      key: menu.key,
      label: menu.label,
      icon: iconOf(menu),
      items: children.map((child) => ({
        to: child.path as string,
        label: child.label,
        icon: iconOf(child),
        end: child.path === '/'
      }))
    };
    const activeChild = group.items.find(
      (item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)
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
            badge={badgeOf(item.to)}
          />
        ))}
      </NavGroupBox>
    );
  };

  // 单子项分组直接拍平成一级直达项：少一层无意义的展开，窄屏（820/390）也更省高度
  const renderMenu = (menu: MenuNode) => {
    if (isGroup(menu)) {
      const children = menu.children.filter((child) => child.path);
      if (children.length === 1) return renderDirect(children[0]);
      return renderGroup(menu);
    }
    return renderDirect(menu);
  };

  return (
    <div className="min-h-screen bg-[var(--page-surface)]">
      <div
        className={`fixed inset-0 z-[70] hidden bg-[rgba(6,18,13,0.55)] backdrop-blur-[2px] transition-opacity duration-[250ms] max-[901px]:block ${
          mobileOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={() => setMobileOpen(false)}
      />
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[var(--sidebar-width)] flex-col overflow-hidden border-y-0 border-r border-l-0 border-solid border-[rgba(255,255,255,0.04)] bg-[#10231d] [background:radial-gradient(circle_at_22%_12%,rgba(91,145,124,0.17),transparent_30%),radial-gradient(circle_at_85%_86%,rgba(199,167,104,0.08),transparent_24%),#10231d] px-[18px] pt-[25px] pb-4 text-[#d6e0db] [@media(max-height:820px)]:pt-[18px] [@media(max-height:820px)]:pb-2.5 [&>*]:relative [&>*]:z-[1] [&>*]:shrink-0 after:pointer-events-none after:absolute after:inset-0 after:bg-[url("data:image/svg+xml,%3Csvg%20viewBox='0%200%20180%20180'%20xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter%20id='n'%3E%3CfeTurbulence%20type='fractalNoise'%20baseFrequency='.9'%20numOctaves='2'%20stitchTiles='stitch'/%3E%3C/filter%3E%3Crect%20width='100%25'%20height='100%25'%20filter='url(%23n)'%20opacity='.25'/%3E%3C/svg%3E")] after:opacity-15 after:content-[''] max-[901px]:z-[80] max-[901px]:w-[260px] max-[901px]:transition-transform max-[901px]:duration-[250ms] ${
          mobileOpen ? 'max-[901px]:translate-x-0' : 'max-[901px]:-translate-x-full max-[901px]:invisible'
        } print:hidden!`}
      >
        <div className="flex items-center justify-between px-2">
          <NavLink to="/" className="inline-flex items-center gap-[11px] text-[#f2f6f3]! no-underline">
            <BrandMark />
            <div className="flex flex-col gap-px leading-none">
              <strong className="[font-family:var(--font-display)] text-[19px] font-bold tracking-[0.08em]">
                Insight
              </strong>
              <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.22em] text-[#8fa79c]">项目管理平台</span>
            </div>
          </NavLink>
          <button
            className="hidden h-8 w-8 items-center justify-center rounded-[8px] border-none bg-[rgba(255,255,255,0.08)] text-[#d7e1dc] max-[901px]:inline-flex"
            aria-label="关闭导航"
            onClick={() => setMobileOpen(false)}
          >
            <X size={19} />
          </button>
        </div>

        <WorkspaceSwitcher />

        <nav
          className={`-ml-[18px] mr-[-8px] flex min-h-0 flex-1 flex-col gap-[5px] overflow-y-auto overscroll-contain pl-[18px] pr-2 [@media(max-height:820px)]:gap-0.5 ${THIN_SCROLL}`}
        >
          <span className="mb-1.5 px-3 text-[length:var(--text-meta)] font-semibold tracking-[0.16em] text-[#728b80] [@media(max-height:820px)]:mb-0.5 [@media(max-height:760px)]:hidden">
            工作空间
          </span>
          {topMenus.length ? (
            <>{topMenus.map((menu) => renderMenu(menu))}</>
          ) : (
            // 菜单接口异常时的兜底：至少保留工作台入口，避免整栏空白
            <NavItem
              to={workbenchEnabled ? '/workbench' : '/'}
              label={workbenchEnabled ? '我的工作' : '工作台'}
              icon={LayoutDashboard}
              end={!workbenchEnabled}
            />
          )}
        </nav>

        <div className="border-x-0 border-t border-b-0 border-solid border-[rgba(255,255,255,0.075)] px-1 pt-3.5 [@media(max-height:820px)]:pt-2">
          <IdentitySwitcher />
        </div>
      </aside>

      {mergeInbox && (
        <div className="ml-[var(--sidebar-width)] max-[901px]:hidden">
          <TopBar />
        </div>
      )}

      <div className="sticky top-0 z-50 hidden items-center justify-between border-x-0 border-b border-t-0 border-solid border-[rgba(255,255,255,0.06)] bg-[#10231d] px-5 py-[13px] max-[901px]:flex print:hidden!">
        <NavLink to="/" className="inline-flex items-center gap-[11px] text-[#f2f6f3] no-underline">
          <BrandMark className="h-[30px]! w-[30px]! rounded-[9px]!" />
          <div className="flex flex-col gap-px leading-none">
            <strong className="[font-family:var(--font-display)] text-[16px]! font-bold tracking-[0.08em]">
              Insight
            </strong>
            <span className="text-[length:var(--text-meta)]! font-semibold tracking-[0.22em] text-[#8fa79c]">项目管理平台</span>
          </div>
        </NavLink>
        <div className="flex items-center gap-2">
          {mergeInbox && (
            <Link
              to="/notifications"
              className="inbox-button border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.04)] text-[#dce6e0]"
              aria-label={unread ? `消息中心，${unread} 条未读` : '消息中心'}
            >
              <Bell size={18} />
              {unread > 0 && <span className="inbox-badge border-[color:var(--ink-950)]">{unread > 99 ? '99+' : unread}</span>}
            </Link>
          )}
          <button
            className="inline-flex h-9 w-9 items-center justify-center rounded-[9px] border border-solid border-[rgba(255,255,255,0.12)] bg-[rgba(255,255,255,0.04)] text-[#dce6e0]"
            onClick={() => setMobileOpen(true)}
            aria-label="打开导航"
          >
            <Menu size={22} />
          </button>
        </div>
      </div>

      <main
        className="ml-[var(--sidebar-width)] min-h-screen max-w-[1640px] px-[clamp(28px,4vw,58px)] pt-[38px] pb-[60px] max-[1101px]:px-7 max-[1101px]:pt-8 max-[1101px]:pb-[50px] max-[901px]:ml-0 max-[901px]:px-5 max-[901px]:pt-[26px] max-[901px]:pb-[50px] max-[561px]:px-[15px] max-[561px]:pt-5 max-[561px]:pb-11 print:p-0!"
      >
        <Outlet key={identity || 'default'} />
      </main>
    </div>
  );
}
