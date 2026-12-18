import { NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';

type Tab = { to: string; label: string };

/**
 * S1：经营（部门）一级入口。架构报告 §8.2 把原先四个部门级入口收敛为一个页面 + 四个页签：
 *   项目组合（原 /board 部门看板）/ 人员与报表（原 /reports/department 部门视图）
 *   / 健康与负荷（原 /team/health）/ 待我审批（原分散在旧工作台）
 * 页签按权限与开关收敛，URL 仍是独立路由，旧地址在 App.tsx 里保留重定向。
 *
 * S1.1：页签名与内容对齐——「人员与报表」含部门周报、「健康与负荷」含资源负荷；
 * 四个页签共用同一份 query（departmentId / includeSub 等），切换时不再重置回默认部门。
 */
export function operationsTabs(can: (permission: string) => boolean, features: Record<string, boolean>): Tab[] {
  const boardOn = features?.board !== false;
  const weeklyOn = features?.weekly !== false;
  const deptDailyOn = features?.deptDaily !== false;
  return [
    { to: '/operations/portfolio', label: '项目组合', visible: boardOn && can('board:view') },
    {
      to: '/operations/people',
      label: '人员与报表',
      visible: (deptDailyOn && can('daily:viewDept')) || (weeklyOn && can('weekly:viewDept'))
    },
    { to: '/operations/health', label: '健康与负荷', visible: can('team:view') },
    { to: '/operations/approvals', label: '待我审批', visible: can('project:change:decide') }
  ]
    .filter((tab) => tab.visible)
    .map(({ to, label }) => ({ to, label }));
}

const TAB_BASE =
  'relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-px pt-2 pb-[9px] text-[12.5px] no-underline transition-[color] duration-[160ms]';
const TAB_IDLE = `${TAB_BASE} text-[color:var(--ink-600)] hover:text-[color:var(--ink-800)]`;
const TAB_ACTIVE = `${TAB_BASE} font-semibold text-[color:var(--ink-950)] after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-t-[2px] after:bg-[var(--accent-600)] after:content-['']`;

/**
 * 待我审批徽标：与 ApprovalQueue 同一口径（临时任务 + 非本人发起的基线变更），
 * 让侧栏/页签入口能直接看出还有多少条在自己手上。
 */
function usePendingApprovals(enabled: boolean, actorName: string) {
  const pending = useApi(
    async () => {
      if (!enabled) return 0;
      const [tempRes, baselineRes] = await Promise.all([
        api.getTempTasks({ status: 'pending' }),
        api.getBaselineChanges({ status: 'pending' })
      ]);
      return tempRes.tempTasks.length + baselineRes.changes.filter((row) => row.applicant !== actorName).length;
    },
    [enabled, actorName]
  );
  return enabled ? pending.data ?? 0 : 0;
}

/** 进入 /operations 时落到第一个当前角色可用的页签，并保留查询参数 */
export default function Operations() {
  const { actor, can, features } = useSession();
  const location = useLocation();
  const tabs = operationsTabs(can, features || {});
  const pendingApprovals = usePendingApprovals(can('project:change:decide'), actor?.name || '');

  if (!tabs.length || location.pathname === '/operations' || location.pathname === '/operations/') {
    const target = tabs[0]?.to || '/workbench';
    return <Navigate to={`${target}${location.search}`} replace />;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-[12px] border border-[var(--line)] bg-[var(--surface)] px-4 pt-1 pb-0">
        <nav className="flex items-center gap-[22px] overflow-x-auto [scrollbar-width:none]" aria-label="经营（部门）页签">
          {tabs.map((tab) => (
            <NavLink
              key={tab.to}
              to={{ pathname: tab.to, search: location.search }}
              className={({ isActive }) => (isActive ? TAB_ACTIVE : TAB_IDLE)}
            >
              {tab.label}
              {tab.to === '/operations/approvals' && pendingApprovals > 0 ? (
                <span className="min-w-[18px] rounded-full bg-[var(--danger-600,#b4483c)] px-1.5 py-px text-center text-[11px] font-semibold leading-[16px] text-white">
                  {pendingApprovals > 99 ? '99+' : pendingApprovals}
                </span>
              ) : null}
            </NavLink>
          ))}
        </nav>
      </div>
      <Outlet />
    </div>
  );
}
