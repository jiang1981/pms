/**
 * S1：部门级旧入口（团队驾驶舱 / 团队健康 / 部门视图）并入「经营（部门）」四个页签。
 * 旧书签里的 departmentId / includeSub / view 等 query 必须原样带到新地址，
 * 否则重定向会静默切回默认部门或默认页签（S1.1 系统测试反馈）。
 * 单独抽成纯函数，便于回归测试覆盖三条旧路由的 query 透传。
 */
export const LEGACY_OPERATIONS_ROUTES: Record<string, string> = {
  '/team/cockpit': '/operations/portfolio',
  '/team/health': '/operations/health',
  '/reports/department': '/operations/people'
};

/** 返回旧地址对应的新地址（保留原始 query）；不是这三个旧入口时返回 null */
export function legacyOperationsTarget(pathname: string, search = ''): string | null {
  const base = LEGACY_OPERATIONS_ROUTES[String(pathname || '').replace(/\/+$/, '')];
  if (!base) return null;
  return `${base}${search || ''}`;
}
