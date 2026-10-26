import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpenText,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  FileText,
  Pencil,
  Plus,
  Search,
  Send,
  Sparkles,
  Trash2
} from 'lucide-react';
import { api } from '../lib/api';
import type { Project, ProjectStatus, WeeklyReport } from '../lib/types';
import { PROJECT_STATUS_META } from '../lib/constants';
import {
  formatDateRange,
  timeAgo,
  weekLabel
} from '../lib/format';
import { useApi } from '../hooks/useApi';
import { usePagination } from '../lib/usePagination';
import { Pager } from '../components/Pager';
import {
  Avatar,
  ConfirmDialog,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  PageHeader,
  ProgressBar,
  ProjectStatusBadge,
  ReportStatusBadge
} from '../components/ui';
import { useToast } from '../components/Toast';
import './reports.css';

type ReportTab = 'all' | 'draft' | 'published';

type ReportGroupMode = 'week' | 'project' | 'owner' | 'status';

type ReportGroup = {
  key: string;
  title: string;
  owner?: string;
  status?: ProjectStatus;
  reports: WeeklyReport[];
  projects: Project[];
};

const tabs: { key: ReportTab; label: string }[] = [
  { key: 'all', label: '全部周报' },
  { key: 'draft', label: '草稿' },
  { key: 'published', label: '已发布' }
];

const GROUP_MODES: { key: ReportGroupMode; label: string }[] = [
  { key: 'week', label: '按统计周期' },
  { key: 'project', label: '按项目名称' },
  { key: 'owner', label: '按负责人' },
  { key: 'status', label: '按项目状态' }
];

const STATUS_ORDER: ProjectStatus[] = ['planning', 'in_progress', 'on_hold', 'aborted', 'completed'];

const UNKNOWN_GROUP_KEY = 'unknown-project';

function dateParts(value: string) {
  const date = new Date(`${value}T00:00:00`);
  return {
    month: `${date.getMonth() + 1} 月`,
    day: String(date.getDate()).padStart(2, '0'),
    week: weekLabel(value).replace(/^\d+\s*年\s*/, '')
  };
}

export default function Reports() {
  const { data, loading, error, reload } = useApi(() => api.getReports(), []);
  const { data: projectData } = useApi(() => api.getProjects(), []);
  const [activeTab, setActiveTab] = useState<ReportTab>('all');
  const [groupMode, setGroupMode] = useState<ReportGroupMode>('week');
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState<WeeklyReport | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const navigate = useNavigate();
  const { toast } = useToast();

  const reports = data?.reports ?? [];
  const current = data?.currentWeekReport ?? null;
  const projects = useMemo(() => projectData?.projects ?? [], [projectData]);
  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects]
  );
  const relatedProjects = (report: WeeklyReport) =>
    report.projectIds
      .map((id) => projectById.get(id))
      .filter((project): project is Project => Boolean(project));

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return reports.filter((report) => {
      if (activeTab !== 'all' && report.status !== activeTab) return false;
      if (!term) return true;
      const related = report.projectIds
        .map((id) => projectById.get(id))
        .map((project) => (project ? `${project.name} ${project.code} ${project.owner}` : ''))
        .join(' ');
      return [report.title, report.summary, weekLabel(report.weekStart), report.weekStart, related]
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [reports, activeTab, search, projectById]);

  const groups = useMemo(() => {
    if (groupMode === 'week') return [];
    const bucket = new Map<string, ReportGroup>();
    const push = (key: string, seed: Omit<ReportGroup, 'reports' | 'projects'>, report: WeeklyReport, project?: Project) => {
      let group = bucket.get(key);
      if (!group) {
        group = { ...seed, reports: [], projects: [] };
        bucket.set(key, group);
      }
      if (!group.reports.some((item) => item.id === report.id)) group.reports.push(report);
      if (project && !group.projects.some((item) => item.id === project.id)) group.projects.push(project);
    };
    const unknown = (report: WeeklyReport) =>
      push(UNKNOWN_GROUP_KEY, { key: UNKNOWN_GROUP_KEY, title: '未关联可见项目' }, report);

    for (const report of filtered) {
      const related = relatedProjects(report);
      if (!related.length) {
        unknown(report);
        continue;
      }
      if (groupMode === 'project') {
        for (const project of related) {
          push(`project-${project.id}`, {
            key: `project-${project.id}`,
            title: project.name,
            owner: project.owner,
            status: project.status
          }, report, project);
        }
      } else if (groupMode === 'owner') {
        for (const project of related) {
          push(`owner-${project.owner}`, {
            key: `owner-${project.owner}`,
            title: project.owner,
            owner: project.owner
          }, report, project);
        }
      } else {
        for (const project of related) {
          push(`status-${project.status}`, {
            key: `status-${project.status}`,
            title: PROJECT_STATUS_META[project.status].label,
            status: project.status
          }, report, project);
        }
      }
    }

    const list = [...bucket.values()];
    const statusRank = (status?: ProjectStatus) =>
      status ? STATUS_ORDER.indexOf(status) : STATUS_ORDER.length;
    list.sort((a, b) => {
      if (groupMode === 'owner') return b.reports.length - a.reports.length || a.title.localeCompare(b.title, 'zh');
      const rank = statusRank(a.status) - statusRank(b.status);
      if (groupMode === 'status') return rank || b.reports.length - a.reports.length;
      return (
        rank ||
        a.title.localeCompare(b.title, 'zh') ||
        (a.key === UNKNOWN_GROUP_KEY ? 1 : b.key === UNKNOWN_GROUP_KEY ? -1 : 0)
      );
    });
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, groupMode, projectById]);

  const paging = usePagination(filtered, 6, `${activeTab}|${search}|${groupMode}`);

  const publishedCount = data?.counts.published ?? 0;
  const totalCount = data?.counts.all ?? 0;
  const publishRate = totalCount ? Math.round((publishedCount / totalCount) * 100) : 0;

  const handleDelete = async () => {
    if (!deleting) return;
    setDeleteLoading(true);
    try {
      await api.deleteReport(deleting.id);
      toast('周报已删除');
      setDeleting(null);
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setDeleteLoading(false);
    }
  };

  return (
    <div className="page reports-page">
      <PageHeader
        eyebrow="周报中心"
        title="周报管理"
        description={
          data && !data.canViewAll
            ? '按角色可见范围，这里只列出你本人提交的周报；需要查看团队全部周报，请在系统设置中为角色开通「周报 · 查看全部」。'
            : '自动汇总项目进度、点检记录与风险，把一周的推进沉淀为可回溯的团队档案。'
        }
        actions={
          <button className="btn btn-primary" onClick={() => navigate('/reports/new')}>
            <Plus size={16} />
            编写周报
          </button>
        }
      />

      <div className="report-metric-row">
        <div className="report-metric">
          <span className="report-metric-icon metric-neutral">
            <BookOpenText size={16} />
          </span>
          <div>
            <span>全部周报</span>
            <strong>{totalCount}</strong>
          </div>
        </div>
        <div className="report-metric">
          <span className="report-metric-icon metric-success">
            <Send size={16} />
          </span>
          <div>
            <span>已发布</span>
            <strong>{publishedCount}</strong>
          </div>
          <em>同步团队</em>
        </div>
        <div className="report-metric">
          <span className="report-metric-icon metric-warning">
            <Pencil size={16} />
          </span>
          <div>
            <span>草稿待完善</span>
            <strong>{data?.counts.draft ?? 0}</strong>
          </div>
        </div>
        <div className="report-metric">
          <span className="report-metric-icon metric-info">
            <CheckCircle2 size={16} />
          </span>
          <div>
            <span>发布率</span>
            <strong>{publishRate}%</strong>
          </div>
          <em>
            {publishedCount}/{totalCount} 已发布
          </em>
        </div>
      </div>

      <section className="report-current">
        <span className="report-current-accent" />
        <div className="report-current-main">
          <span className="report-current-kicker">
            <Sparkles size={13} /> 本周聚焦 · {weekLabel(new Date().toISOString().slice(0, 10))}
          </span>
          {current ? (
            <>
              <div className="report-current-title-line">
                <h2>{current.title}</h2>
                <ReportStatusBadge status={current.status} />
              </div>
              <p className="report-current-summary">{current.summary}</p>
              <div className="report-current-meta">
                <span>
                  <CalendarDays size={12} />
                  {formatDateRange(current.weekStart, current.weekEnd)}
                </span>
                <span>
                  <Avatar name={current.author} size={20} />
                  {current.author}
                </span>
                <span>
                  <Clock3 size={12} />
                  {timeAgo(current.updatedAt)}更新
                </span>
              </div>
            </>
          ) : (
            <>
              <h2>本周的项目沉淀，还差一份周报</h2>
              <p className="report-current-summary">
                选择统计周期与项目，系统会自动汇总本周完成的任务、进度点检与风险，再补充你的判断即可。
              </p>
            </>
          )}
        </div>
        <div className="report-current-side">
          {current?.snapshot && (
            <div className="report-current-stats">
              <div>
                <strong>{current.snapshot.metrics.tasksCompleted}</strong>
                <span>完成任务</span>
              </div>
              <div>
                <strong>
                  {current.snapshot.metrics.tasksTotal
                    ? `${current.snapshot.metrics.tasksCheckedIn ?? 0}/${
                        current.snapshot.metrics.tasksTotal
                      }`
                    : current.snapshot.metrics.checkins}
                </strong>
                <span>
                  {current.snapshot.metrics.tasksTotal ? '任务点检' : '点检记录'}
                </span>
              </div>
              <div>
                <strong>{current.snapshot.metrics.averageProgress}%</strong>
                <span>平均进度</span>
              </div>
            </div>
          )}
          <button
            className="btn btn-dark"
            onClick={() =>
              navigate(
                current
                  ? current.status === 'draft'
                    ? `/reports/${current.id}/edit`
                    : `/reports/${current.id}`
                  : '/reports/new'
              )
            }
          >
            {current ? (current.status === 'draft' ? '继续完善' : '查看本周周报') : '生成本周周报'}
            <ArrowRight size={14} />
          </button>
        </div>
      </section>

      <div className="reports-layout">
        <div className="reports-main">
          <div className="panel reports-toolbar">
            <div className="segmented">
              {tabs.map((tab) => (
                <button
                  key={tab.key}
                  className={activeTab === tab.key ? 'active' : ''}
                  onClick={() => setActiveTab(tab.key)}
                >
                  {tab.label}
                  <span className="count">{data?.counts[tab.key] ?? 0}</span>
                </button>
              ))}
            </div>
            <div className="input-icon-wrap report-search">
              <Search size={15} />
              <input
                className="input"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索标题、内容或项目"
                aria-label="搜索周报"
              />
            </div>
            <select
              className="select reports-group-select"
              value={groupMode}
              onChange={(event) => setGroupMode(event.target.value as ReportGroupMode)}
              aria-label="周报展示维度"
              title="切换周报的展示维度"
            >
              {GROUP_MODES.map((mode) => (
                <option key={mode.key} value={mode.key}>
                  {mode.label}
                </option>
              ))}
            </select>
          </div>

          {loading && !data ? (
            <div className="panel">
              <LoadingBlock label="正在加载周报档案…" />
            </div>
          ) : error ? (
            <ErrorBlock message={error} onRetry={reload} />
          ) : filtered.length === 0 ? (
            <div className="panel">
              <EmptyState
                icon={FileText}
                title={search ? '没有找到匹配的周报' : '这个分类下还没有周报'}
                description={
                  search
                    ? '换一个关键词，或切换到全部周报查看。'
                    : '从本周开始沉淀团队进展，把过程变成可复用的经验。'
                }
                action={
                  search ? (
                    <button className="btn btn-secondary btn-sm" onClick={() => setSearch('')}>
                      清空搜索
                    </button>
                  ) : (
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => navigate('/reports/new')}
                    >
                      <Plus size={14} /> 编写周报
                    </button>
                  )
                }
              />
            </div>
          ) : groupMode === 'week' ? (
            <div className="panel report-list-panel">
              <div className="report-list-head">
                <span>统计周期</span>
                <span>周报内容</span>
                <span>数据快照</span>
                <span />
              </div>
              <div className="report-list">
                {paging.items.map((report) => {
                  const parts = dateParts(report.weekStart);
                  const isCurrent = current?.id === report.id;
                  return (
                    <div
                      key={report.id}
                      className="report-row"
                      role="link"
                      tabIndex={0}
                      onClick={() => navigate(`/reports/${report.id}`)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') navigate(`/reports/${report.id}`);
                      }}
                    >
                      <div className="report-date-block">
                        <span>{parts.month}</span>
                        <strong>{parts.day}</strong>
                        <em>{parts.week}</em>
                        {isCurrent && <i>本周</i>}
                      </div>
                      <div className="report-row-main">
                        <div className="report-row-top">
                          <ReportStatusBadge status={report.status} />
                          <span className="report-range">
                            {formatDateRange(report.weekStart, report.weekEnd)}
                          </span>
                        </div>
                        <h3>{report.title}</h3>
                        <p>{report.summary}</p>
                        <div className="report-row-meta">
                          <span className="owner-chip">
                            <Avatar name={report.author} size={20} />
                            {report.author}
                          </span>
                          <span>
                            <CheckCircle2 size={11} />
                            {report.snapshot?.metrics.tasksCompleted ?? 0} 项完成
                          </span>
                          <span>
                            <ClipboardCheck size={11} />
                            {report.snapshot?.metrics.checkins ?? 0} 条点检
                          </span>
                          <span className="report-updated">{timeAgo(report.updatedAt)}更新</span>
                        </div>
                      </div>
                      <div className="report-row-side">
                        <div className="report-row-progress">
                          <strong>{report.snapshot?.metrics.averageProgress ?? 0}%</strong>
                          <span>平均进度</span>
                          <ProgressBar
                            value={report.snapshot?.metrics.averageProgress ?? 0}
                            height={4}
                          />
                        </div>
                        <div
                          className="report-row-actions"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <button
                            className="link-button"
                            onClick={() =>
                              navigate(
                                report.status === 'draft'
                                  ? `/reports/${report.id}/edit`
                                  : `/reports/${report.id}`
                              )
                            }
                          >
                            {report.status === 'draft' ? '继续编辑' : '查看周报'}
                            <ArrowUpRight size={12} />
                          </button>
                          <button
                            className="icon-button report-delete"
                            aria-label="删除周报"
                            onClick={() => setDeleting(report)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="report-list-footer">
                <span>每一次复盘，都是下一次交付的起点</span>
                <Pager state={paging} unit="份周报" sizes={[6, 12, 24]} />
              </div>
            </div>
          ) : (
            <div className="panel report-group-panel">
              {groups.map((group) => (
                <section className="report-group" key={group.key}>
                  <header className="report-group-title">
                    {group.owner && groupMode !== 'status' ? <Avatar name={group.owner} size={22} /> : null}
                    {groupMode === 'status' && group.status ? (
                      <span className={`report-group-dot tone-${group.status}`} />
                    ) : null}
                    <h3>{group.title}</h3>
                    {group.status && groupMode === 'project' ? (
                      <ProjectStatusBadge status={group.status} />
                    ) : null}
                    <span className="report-group-count">
                      {group.projects.length ? `${group.projects.length} 个项目 · ` : ''}
                      {group.reports.length} 份周报
                    </span>
                  </header>
                  <div className="report-group-list">
                    {group.reports.map((report) => {
                      const parts = dateParts(report.weekStart);
                      const related = relatedProjects(report);
                      const scoped = group.projects.filter((project) =>
                        report.projectIds.includes(project.id)
                      );
                      return (
                        <div
                          className="report-group-row"
                          key={`${group.key}-${report.id}`}
                          role="link"
                          tabIndex={0}
                          onClick={() => navigate(`/reports/${report.id}`)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') navigate(`/reports/${report.id}`);
                          }}
                        >
                          <div className="report-group-week">
                            <strong>
                              {parts.month} {parts.day}
                            </strong>
                            <span>{parts.week}</span>
                          </div>
                          <div className="report-group-main">
                            <h4>{report.title}</h4>
                            <p>{report.summary}</p>
                            <div className="report-group-projects">
                              {groupMode === 'project' ? (
                                <span className="project-tag is-count">
                                  共 {Math.max(related.length, 1)} 个关联项目
                                </span>
                              ) : scoped.length ? (
                                scoped.map((project) => (
                                  <span
                                    className={`project-tag tone-${project.status}`}
                                    key={project.id}
                                  >
                                    {project.name}
                                  </span>
                                ))
                              ) : (
                                <span className="project-tag is-unknown">未关联可见项目</span>
                              )}
                            </div>
                          </div>
                          <div className="report-group-right">
                            <ReportStatusBadge status={report.status} />
                            <span className="owner-chip">
                              <Avatar name={report.author} size={20} />
                              {report.author}
                            </span>
                            <strong className="report-group-progress">
                              {report.snapshot?.metrics.averageProgress ?? 0}%
                            </strong>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
              <p className="report-group-note">
                {GROUP_MODES.find((mode) => mode.key === groupMode)?.label} · 同一份周报覆盖多个项目时，会同时出现在相关分组中。
              </p>
            </div>
          )}
        </div>

        <aside className="reports-aside">
          <section className="panel report-overview">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">汇报概览</h2>
                <p>周报发布与沉淀情况</p>
              </div>
            </div>
            <div className="report-overview-body">
              <div className="report-rate">
                <div className="report-rate-head">
                  <span>发布完成度</span>
                  <strong>{publishRate}%</strong>
                </div>
                <ProgressBar value={publishRate} height={7} />
                <p>
                  {publishedCount} 份已发布 / {totalCount} 份周报
                </p>
              </div>
              <div className="report-overview-rows">
                <div>
                  <span className="overview-dot dot-success" />
                  <span>已发布归档</span>
                  <strong>{publishedCount}</strong>
                </div>
                <div>
                  <span className="overview-dot dot-warning" />
                  <span>草稿待完善</span>
                  <strong>{data?.counts.draft ?? 0}</strong>
                </div>
                <div>
                  <span className="overview-dot dot-neutral" />
                  <span>覆盖项目</span>
                  <strong>
                    {new Set(reports.flatMap((report) => report.projectIds)).size}
                  </strong>
                </div>
              </div>
            </div>
          </section>

          <section className="report-tips">
            <span className="report-tips-icon">
              <BookOpenText size={16} />
            </span>
            <h3>写一份有用的周报</h3>
            <ul>
              <li>用数字描述进展，例如完成任务数与点检次数。</li>
              <li>把阻塞写清楚，附上影响范围与需要的支持。</li>
              <li>下周计划聚焦可交付结果，而不是动作清单。</li>
            </ul>
            <button className="btn btn-soft btn-sm btn-block" onClick={() => navigate('/reports/new')}>
              <Plus size={14} /> 开始撰写
            </button>
          </section>
        </aside>
      </div>

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={handleDelete}
        title="删除这份周报？"
        description={
          deleting
            ? `「${deleting.title}」及其数据快照将被永久删除，删除后无法恢复。`
            : ''
        }
        loading={deleteLoading}
      />
    </div>
  );
}
