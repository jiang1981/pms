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
import type { WeeklyReport } from '../lib/types';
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
  ReportStatusBadge
} from '../components/ui';
import { useToast } from '../components/Toast';
import './reports.css';

type ReportTab = 'all' | 'draft' | 'published';

const tabs: { key: ReportTab; label: string }[] = [
  { key: 'all', label: '全部周报' },
  { key: 'draft', label: '草稿' },
  { key: 'published', label: '已发布' }
];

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
  const [activeTab, setActiveTab] = useState<ReportTab>('all');
  const [search, setSearch] = useState('');
  const [deleting, setDeleting] = useState<WeeklyReport | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const navigate = useNavigate();
  const { toast } = useToast();

  const reports = data?.reports ?? [];
  const current = data?.currentWeekReport ?? null;

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return reports.filter((report) => {
      if (activeTab !== 'all' && report.status !== activeTab) return false;
      if (!term) return true;
      return [report.title, report.summary, weekLabel(report.weekStart), report.weekStart]
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [reports, activeTab, search]);

  const paging = usePagination(filtered, 6, `${activeTab}|${search}`);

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
                placeholder="搜索周报标题或内容"
                aria-label="搜索周报"
              />
            </div>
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
          ) : (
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
