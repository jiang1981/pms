import { lazy, ReactNode, Suspense } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import Layout from './components/Layout';
import Login from './pages/Login';
import ChangePassword from './pages/ChangePassword';
import { useSession } from './lib/session';
import { legacyOperationsTarget } from './lib/legacy-redirect';
import { EmptyState, LoadingBlock } from './components/ui';

/* 路由级代码分割：图表与该页专属逻辑只在访问对应页面时下载，
   避免首屏把 ECharts 与全部页面一起塞进单个 1.7MB 的包。 */
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Workbench = lazy(() => import('./pages/Workbench'));
const Requirements = lazy(() => import('./pages/Requirements'));
const RequirementDetail = lazy(() => import('./pages/RequirementDetail'));
const Projects = lazy(() => import('./pages/Projects'));
const ProjectDetail = lazy(() => import('./pages/ProjectDetail'));
const Issues = lazy(() => import('./pages/Issues'));
const IssueDetail = lazy(() => import('./pages/IssueDetail'));
const Software = lazy(() => import('./pages/Software'));
const SoftwareDetail = lazy(() => import('./pages/SoftwareDetail'));
const UpgradeReleases = lazy(() => import('./pages/UpgradeReleases'));
const UpgradeReleaseDetail = lazy(() => import('./pages/UpgradeReleaseDetail'));
const UpgradeDevices = lazy(() => import('./pages/UpgradeDevices'));
const UpgradeCoverage = lazy(() => import('./pages/UpgradeCoverage'));
const Notifications = lazy(() => import('./pages/Notifications'));
const Reports = lazy(() => import('./pages/Reports'));
const ReportDetail = lazy(() => import('./pages/ReportDetail'));
const WeeklyReports = lazy(() => import('./pages/WeeklyReports'));
const WeeklyReportDetail = lazy(() => import('./pages/WeeklyReportDetail'));
const DepartmentReports = lazy(() => import('./pages/DepartmentReports'));
const Operations = lazy(() => import('./pages/Operations'));
const OperationsPortfolio = lazy(() => import('./pages/OperationsPortfolio'));
const OperationsApprovals = lazy(() => import('./pages/OperationsApprovals'));
const Roles = lazy(() => import('./pages/Roles'));
const Users = lazy(() => import('./pages/Users'));
const Flows = lazy(() => import('./pages/Flows'));
const Menus = lazy(() => import('./pages/Menus'));
const Tokens = lazy(() => import('./pages/Tokens'));
const TeamMembers = lazy(() => import('./pages/TeamMembers'));const DailyReview = lazy(() => import('./pages/DailyReview'));
const TeamHealth = lazy(() => import('./pages/TeamHealth'));
const ProjectRetrospective = lazy(() => import('./pages/ProjectRetrospective'));

function NotFound() {
  return (
    <div className="page not-found-page">
      <span className="not-found-code">404</span>
      <h1>这条航线上还没有页面</h1>
      <p>你访问的地址不存在，返回工作台继续查看团队进展。</p>
      <Link to="/" className="btn btn-primary">
        返回工作台
      </Link>
    </div>
  );
}

/** 新建项目已改为列表页弹窗：旧链接保留 query 参数并自动打开弹窗 */
function LegacyProjectCreate() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const next = new URLSearchParams();
  const requirementIds = params.get('requirementIds');
  const requirementId = params.get('requirementId');
  if (requirementIds) next.set('requirementIds', requirementIds);
  if (requirementId) next.set('requirementId', requirementId);
  next.set('new', '1');
  return <Navigate to={`/projects?${next.toString()}`} replace />;
}

/** 日报填写已改为列表页弹窗：旧的新建/编辑链接保留参数并自动打开对应弹窗 */
function LegacyReportEditor() {
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const next = new URLSearchParams();
  const editing = pathname.match(/^\/daily-reports\/(\d+)\/edit\/?$/);
  next.set('editor', editing ? editing[1] : 'new');
  const projectId = params.get('projectId');
  const taskId = params.get('taskId');
  if (projectId) next.set('projectId', projectId);
  if (taskId) next.set('taskId', taskId);
  return <Navigate to={`/daily-reports?${next.toString()}`} replace />;
}

/** 项目驾驶舱已并入项目详情首个页签「项目概览」，旧链接重定向到合并后的页签 */
function LegacyProjectCockpit() {
  const { id } = useParams();
  return <Navigate to={`/projects/${id}`} replace />;
}

/** S1：部门看板并入「经营（部门）」· 项目组合；S1.1：旧书签的 departmentId/includeSub 等参数原样带到新地址 */
function LegacyBoard() {
  const { search } = useLocation();
  return <Navigate to={`/operations/portfolio${search}`} replace />;
}

/** S1：团队驾驶舱并入「经营（部门）」· 项目组合；旧书签的 departmentId/includeSub 等参数原样带到新地址 */
function LegacyCockpit() {
  const { pathname, search } = useLocation();
  return <Navigate to={legacyOperationsTarget(pathname, search) || '/operations/portfolio'} replace />;
}

/** S1：团队健康并入「经营（部门）」· 健康与负荷，同样保留旧书签 query */
function LegacyTeamHealth() {
  const { pathname, search } = useLocation();
  return <Navigate to={legacyOperationsTarget(pathname, search) || '/operations/health'} replace />;
}

/** S1：部门视图并入「经营（部门）」· 人员与报表，保留 view 页签选择与 departmentId/includeSub */
function LegacyDepartmentView() {
  const { pathname, search } = useLocation();
  return <Navigate to={legacyOperationsTarget(pathname, search) || '/operations/people'} replace />;
}

function RequirePermission({
  permission,
  children
}: {
  permission: string | string[];
  children: ReactNode;
}) {
  const { actor, can } = useSession();
  const allowed = Array.isArray(permission)
    ? permission.some((item) => can(item))
    : can(permission);
  if (actor && !allowed) {
    return (
      <div className="page">
        <EmptyState
          icon={ShieldOff}
          title="当前角色没有访问权限"
          description={`「${actor.roleLabel}」不包含该页面所需的权限，请联系系统管理员在角色设置中开放。`}
          action={
            <Link to="/" className="btn btn-secondary">
              返回工作台
            </Link>
          }
        />
      </div>
    );
  }
  return <>{children}</>;
}

function RequireAuth({ children }: { children: ReactNode }) {  const { status, user } = useSession();
  const location = useLocation();
  if (status === 'loading') {
    return (
      <div className="grid min-h-screen place-items-center bg-[var(--page-surface)]">
        <LoadingBlock label="正在校验登录状态…" />
      </div>
    );
  }
  if (status === 'anonymous') {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  if (user?.mustChangePassword && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }
  return <>{children}</>;
}

/** P4b：默认落地页改为「我的工作」；PMS_P4_WORKBENCH=0 时保留旧工作台用于回滚 */
function HomeRoute() {
  const { features } = useSession();
  if (features?.workbench === false) return <Dashboard />;
  return <Navigate to="/workbench" replace />;
}

function DashboardRoute() {
  const { features } = useSession();
  return <Navigate to={features?.workbench === false ? '/' : '/workbench'} replace />;
}

function WorkbenchRoute() {
  const { features } = useSession();
  if (features?.workbench === false) return <Navigate to="/" replace />;
  return (
    <RequirePermission permission="workbench:view">
      <Workbench />
    </RequirePermission>
  );
}

export default function App() {
  return (
    <Suspense fallback={<div className="page"><LoadingBlock label="正在加载页面…" /></div>}>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/change-password"
        element={
          <RequireAuth>
            <ChangePassword />
          </RequireAuth>
        }
      />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<HomeRoute />} />
        <Route path="dashboard" element={<DashboardRoute />} />
        <Route path="workbench" element={<WorkbenchRoute />} />
        <Route path="requirements" element={<Requirements />} />
        <Route path="requirements/:id" element={<RequirementDetail />} />
        <Route path="projects" element={<Projects />} />
        {/* S1：部门看板并入「经营（部门）」· 项目组合，旧地址保留重定向（带 query） */}
        <Route path="board" element={<LegacyBoard />} />
        <Route path="projects/new" element={<LegacyProjectCreate />} />
        <Route path="projects/:id" element={<ProjectDetail />} />
        <Route path="projects/:id/cockpit" element={<LegacyProjectCockpit />} />
        {/* S3.2：守卫与 menus.js 的 reviews.permissionKeys 保持一致 */}
        <Route
          path="reviews"
          element={
            <RequirePermission permission={['daily:viewAll', 'daily:viewDept', 'project:task']}>
              <DailyReview />
            </RequirePermission>
          }
        />
        {/* 验收审核已下线，验收处理统一回到项目详情的待验收列表 */}
        <Route path="acceptances" element={<Navigate to="/" replace />} />
        {/* 变更中心已并入工作台待办分组，旧链接统一回到工作台 */}
        <Route path="changes" element={<Navigate to="/" replace />} />
        {/* 预警中心已并入工作台待办分组，旧链接统一回到工作台 */}
        <Route path="alerts" element={<Navigate to="/" replace />} />
        <Route path="issues" element={<Issues />} />
        <Route path="issues/:id" element={<IssueDetail />} />
        <Route path="software" element={<Software />} />
        <Route path="software/:id" element={<SoftwareDetail />} />
        <Route
          path="upgrade/releases"
          element={
            <RequirePermission permission="upgrade:view">
              <UpgradeReleases />
            </RequirePermission>
          }
        />
        <Route
          path="upgrade/releases/:id"
          element={
            <RequirePermission permission="upgrade:view">
              <UpgradeReleaseDetail />
            </RequirePermission>
          }
        />
        <Route
          path="upgrade/devices"
          element={
            <RequirePermission permission="upgrade:view">
              <UpgradeDevices />
            </RequirePermission>
          }
        />
        <Route
          path="upgrade/coverage"
          element={
            <RequirePermission permission="upgrade:view">
              <UpgradeCoverage />
            </RequirePermission>
          }
        />
        <Route path="notifications" element={<Notifications />} />
        <Route path="daily-reports" element={<Reports />} />
        <Route path="daily-reports/new" element={<LegacyReportEditor />} />
        <Route path="daily-reports/quick" element={<Navigate to="/daily-reports" replace />} />
        <Route path="projects/:id/retrospective" element={<ProjectRetrospective />} />
        <Route path="daily-reports/:id" element={<ReportDetail />} />
        <Route path="daily-reports/:id/edit" element={<LegacyReportEditor />} />
        {/* P3：/reports 保留为日报入口并承接 ?scope=department；周报与部门视图各自独立路由 */}
        <Route path="reports" element={<Reports />} />
        <Route path="reports/weekly" element={<WeeklyReports />} />
        <Route path="reports/weekly/:id" element={<WeeklyReportDetail />} />
        {/* S1：部门视图并入「经营（部门）」· 人员与报表，旧地址带 view 参数一起重定向 */}
        <Route path="reports/department" element={<LegacyDepartmentView />} />
        <Route path="reports/*" element={<Navigate to="/daily-reports" replace />} />
        <Route
          path="operations"
          element={
            <RequirePermission permission={['board:view', 'daily:viewDept', 'weekly:viewDept', 'team:view', 'project:change:decide']}>
              <Operations />
            </RequirePermission>
          }
        >
          <Route
            path="portfolio"
            element={
              <RequirePermission permission="board:view">
                <OperationsPortfolio />
              </RequirePermission>
            }
          />
          <Route
            path="people"
            element={
              <RequirePermission permission={['daily:viewDept', 'weekly:viewDept']}>
                <DepartmentReports />
              </RequirePermission>
            }
          />
          <Route
            path="health"
            element={
              <RequirePermission permission="team:view">
                <TeamHealth />
              </RequirePermission>
            }
          />
          <Route
            path="approvals"
            element={
              <RequirePermission permission="project:change:decide">
                <OperationsApprovals />
              </RequirePermission>
            }
          />
        </Route>
        {/* S1：团队驾驶舱/健康与负荷并入经营（部门），旧地址保留重定向并透传 query */}
        <Route path="team/cockpit" element={<LegacyCockpit />} />
        <Route path="team/health" element={<LegacyTeamHealth />} />
        {/* 工作日历已下线，工作日统一按周一至周五，旧链接回到工作台 */}
        <Route path="team/calendar" element={<Navigate to="/" replace />} />
        <Route
          path="team/members"
          element={
            <RequirePermission permission={['team:members', 'system:team']}>
              <TeamMembers />
            </RequirePermission>
          }
        />
        <Route
          path="system/roles"
          element={
            <RequirePermission permission="system:role">
              <Roles />
            </RequirePermission>
          }
        />
        <Route
          path="system/users"
          element={
            <RequirePermission permission="system:user">
              <Users />
            </RequirePermission>
          }
        />
        <Route path="system/teams" element={<Navigate to="/team/members" replace />} />
        <Route
          path="system/flows"
          element={
            <RequirePermission permission="system:flow">
              <Flows />
            </RequirePermission>
          }
        />
        <Route
          path="system/menus"
          element={
            <RequirePermission permission="system:menu">
              <Menus />
            </RequirePermission>
          }
        />
        <Route path="system/tokens" element={<Tokens />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
    </Suspense>
  );
}
