import { ReactNode } from 'react';
import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { ShieldOff } from 'lucide-react';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import Requirements from './pages/Requirements';
import RequirementDetail from './pages/RequirementDetail';
import Projects from './pages/Projects';
import ProjectCreate from './pages/ProjectCreate';
import ProjectDetail from './pages/ProjectDetail';
import Issues from './pages/Issues';
import IssueDetail from './pages/IssueDetail';
import Software from './pages/Software';
import SoftwareDetail from './pages/SoftwareDetail';
import Notifications from './pages/Notifications';
import Reports from './pages/Reports';
import ReportDetail from './pages/ReportDetail';
import ReportEditor from './pages/ReportEditor';
import Roles from './pages/Roles';
import Users from './pages/Users';
import Flows from './pages/Flows';
import TeamCockpit from './pages/TeamCockpit';
import TeamMembers from './pages/TeamMembers';
import DailyReview from './pages/DailyReview';
import AcceptanceReview from './pages/AcceptanceReview';
import ChangeCenter from './pages/ChangeCenter';
import AlertCenter from './pages/AlertCenter';
import ProjectCockpit from './pages/ProjectCockpit';
import TeamHealth from './pages/TeamHealth';
import WorkCalendar from './pages/WorkCalendar';
import QuickReport from './pages/QuickReport';
import Calibration from './pages/Calibration';
import Assistant from './pages/Assistant';
import ProjectRetrospective from './pages/ProjectRetrospective';
import RuleTuning from './pages/RuleTuning';
import { useSession } from './lib/session';
import { EmptyState } from './components/ui';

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

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="requirements" element={<Requirements />} />
        <Route path="requirements/:id" element={<RequirementDetail />} />
        <Route path="projects" element={<Projects />} />
        <Route path="projects/new" element={<ProjectCreate />} />
        <Route path="projects/:id" element={<ProjectDetail />} />
        <Route path="projects/:id/cockpit" element={<ProjectCockpit />} />
        <Route
          path="reviews"
          element={
            <RequirePermission permission={['daily:viewAll', 'project:task']}>
              <DailyReview />
            </RequirePermission>
          }
        />
        <Route
          path="acceptances"
          element={
            <RequirePermission permission="project:task">
              <AcceptanceReview />
            </RequirePermission>
          }
        />
        <Route
          path="changes"
          element={
            <RequirePermission permission={['project:change', 'project:change:decide']}>
              <ChangeCenter />
            </RequirePermission>
          }
        />
        <Route
          path="alerts"
          element={
            <RequirePermission permission={['team:view', 'project:task', 'project:checkin']}>
              <AlertCenter />
            </RequirePermission>
          }
        />
        <Route path="issues" element={<Issues />} />
        <Route path="issues/:id" element={<IssueDetail />} />
        <Route path="software" element={<Software />} />
        <Route path="software/:id" element={<SoftwareDetail />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="daily-reports" element={<Reports />} />
        <Route path="daily-reports/new" element={<ReportEditor />} />
        <Route path="daily-reports/quick" element={<QuickReport />} />
        <Route path="assistant" element={<Assistant />} />
        <Route path="projects/:id/retrospective" element={<ProjectRetrospective />} />
        <Route path="daily-reports/:id" element={<ReportDetail />} />
        <Route path="daily-reports/:id/edit" element={<ReportEditor />} />
        <Route path="reports" element={<Navigate to="/daily-reports" replace />} />
        <Route path="reports/*" element={<Navigate to="/daily-reports" replace />} />
        <Route
          path="team/cockpit"
          element={
            <RequirePermission permission="team:view">
              <TeamCockpit />
            </RequirePermission>
          }
        />
        <Route
          path="team/health"
          element={
            <RequirePermission permission="team:view">
              <TeamHealth />
            </RequirePermission>
          }
        />
        <Route
          path="team/calendar"
          element={
            <RequirePermission permission="team:view">
              <WorkCalendar />
            </RequirePermission>
          }
        />
        <Route
          path="team/calibration"
          element={
            <RequirePermission permission="team:view">
              <Calibration />
            </RequirePermission>
          }
        />
        <Route
          path="team/tuning"
          element={
            <RequirePermission permission="team:view">
              <RuleTuning />
            </RequirePermission>
          }
        />
        <Route
          path="team/members"
          element={
            <RequirePermission permission="team:members">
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
        <Route
          path="system/teams"
          element={
            <RequirePermission permission="system:team">
              <TeamMembers />
            </RequirePermission>
          }
        />
        <Route
          path="system/flows"
          element={
            <RequirePermission permission="system:flow">
              <Flows />
            </RequirePermission>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
