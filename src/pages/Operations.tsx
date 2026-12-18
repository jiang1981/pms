import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useSession } from '../lib/session';

type Tab = { to: string; label: string };

/**
 * S1：经营（部门）一级入口。架构报告 §8.2 把原先四个部门级入口收敛为一个页面 + 四个页签：
 *   项目组合（原 /board 部门看板）/ 人员与日报（原 /reports/department 部门视图）
 *   / 健康与预警（原 /team/health）/ 待我审批（原分散在旧工作台）
 * 页签按权限与开关收敛，URL 仍是独立路由，旧地址在 App.tsx 里保留重定向。
 */
export function operationsTabs(can: (permission: string) => boolean, features: Record<string, boolean>): Tab[] {
  const boardOn = features?.board !== false;
  const weeklyOn = features?.weekly !== false;
  const deptDailyOn = features?.deptDaily !== false;
  return [
    { to: '/operations/portfolio', label: '项目组合', visible: boardOn && can('board:view') },
    {
      to: '/operations/people',
      label: '人员与日报',
      visible: (deptDailyOn && can('daily:viewDept')) || (weeklyOn && can('weekly:viewDept'))
    },
    { to: '/operations/health', label: '健康与预警', visible: can('team:view') },
    { to: '/operations/approvals', label: '待我审批', visible: can('project:change:decide') }
  ]
    .filter((tab) => tab.visible)
    .map(({ to, label }) => ({ to, label }));
}

const TAB_BASE =
  'relative inline-flex shrink-0 items-center whitespace-nowrap px-px pt-2 pb-[9px] text-[12.5px] no-underline transition-[color] duration-[160ms]';
const TAB_IDLE = `${TAB_BASE} text-[color:var(--ink-600)] hover:text-[color:var(--ink-800)]`;
const TAB_ACTIVE = `${TAB_BASE} font-semibold text-[color:var(--ink-950)] after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-t-[2px] after:bg-[var(--accent-600)] after:content-['']`;

/** 进入 /operations 时落到第一个当前角色可用的页签 */
export default function Operations() {
  const { can, features } = useSession();
  const location = useLocation();
  const tabs = operationsTabs(can, features || {});

  if (!tabs.length || location.pathname === '/operations' || location.pathname === '/operations/') {
    return <Navigate to={tabs[0]?.to || '/workbench'} replace />;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[12px] border border-[var(--line)] bg-[var(--surface)] px-4 pt-1 pb-0">
        <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.12em] text-[color:var(--ink-500)]">
          经营（部门）
        </span>
        <nav className="flex items-center gap-[22px] overflow-x-auto [scrollbar-width:none]" aria-label="经营（部门）页签">
          {tabs.map((tab) => (
            <NavLink key={tab.to} to={tab.to} className={({ isActive }) => (isActive ? TAB_ACTIVE : TAB_IDLE)}>
              {tab.label}
            </NavLink>
          ))}
        </nav>
      </div>
      <Outlet />
    </div>
  );
}
