import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Clock3,
  FileText,
  FolderKanban,
  Layers,
  Pencil,
  Send,
  Sparkles,
  Trash2,
  TrendingUp
} from 'lucide-react';
import { api } from '../lib/api';
import type { ReportProjectSection } from '../lib/types';
import {
  formatDate,
  formatDateRange,
  formatDateTime,
  formatShortDateTime,
  weekLabel
} from '../lib/format';
import { useApi } from '../hooks/useApi';
import {
  Avatar,
  ConfirmDialog,
  ErrorBlock,
  LoadingBlock,
  ProgressBar,
  ProjectStatusBadge,
  ReportStatusBadge,
  TaskOwnersChip
} from '../components/ui';
import { useToast } from '../components/Toast';
import './reports.css';

function ProjectBlock({ section }: { section: ReportProjectSection }) {
  const risks = section.blockers.length + section.overdueTasks.length;
  const sectionTasks = section.tasks ?? [];
  const checkins = sectionTasks.flatMap((task) =>
    task.checkin ? [{ task, checkin: task.checkin }] : []
  );
  const uncheckedWorking = sectionTasks.filter(
    (task) => task.status === 'in_progress' && !task.checkin
  ).length;
  return (
    <section className="report-project-block">
      <header className="report-project-head">
        <div className="report-project-title">
          <span className="report-project-code">{section.code}</span>
          <Link to={`/projects/${section.projectId}`} className="report-project-link">
            <h3>{section.name}</h3>
            <ChevronRight size={14} />
          </Link>
          <ProjectStatusBadge status={section.status} />
        </div>
        <span className="report-project-owner">
          <Avatar name={section.owner} size={22} />
          {section.owner}
        </span>
      </header>

      <div className="report-project-progress">
        <div className="report-project-progress-head">
          <span className="report-project-progress-value">{section.progress}%</span>
          <span>
            {section.stats.done}/{section.stats.total} 项任务完成
          </span>
          <span>{section.checkinCount} 条进度点检</span>
          {sectionTasks.length > 0 && (
            <span>
              任务点检 {checkins.length}/{sectionTasks.length}
            </span>
          )}
          {uncheckedWorking > 0 && (
            <span className="report-checkin-miss">{uncheckedWorking} 项进行中任务未点检</span>
          )}
          {section.pendingCount > 0 && <span>{section.pendingCount} 项待开始</span>}
        </div>
        <ProgressBar value={section.progress} height={6} />
      </div>

      <p className="report-project-summary">{section.summary}</p>

      <div className="report-project-columns">
        <div className="report-project-col">
          <h4>
            <CheckCircle2 size={13} /> 本周完成
            <span>{section.completedTasks.length}</span>
          </h4>
          {section.completedTasks.length ? (
            <ul>
              {section.completedTasks.map((task) => (
                <li key={task.id}>
                  <CheckCircle2 size={13} />
                  <span>{task.title}</span>
                  <TaskOwnersChip task={task} size={19} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="report-col-empty">本周暂无完成项</p>
          )}
        </div>

        <div className="report-project-col">
          <h4>
            <TrendingUp size={13} /> 持续推进
            <span>{section.ongoingTasks.length}</span>
          </h4>
          {section.ongoingTasks.length ? (
            <ul>
              {section.ongoingTasks.map((task) => (
                <li key={task.id} className="report-ongoing-item">
                  <span className="report-ongoing-title">
                    <span>{task.title}</span>
                    <TaskOwnersChip task={task} size={19} />
                  </span>
                  <span className="report-ongoing-bar">
                    <ProgressBar value={task.progress} height={4} />
                    <em>{task.progress}%</em>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="report-col-empty">暂无进行中的任务</p>
          )}
        </div>

        <div className={`report-project-col report-risk-col ${risks ? 'has-risk' : ''}`}>
          <h4>
            <CircleAlert size={13} /> 风险关注
            <span>{risks}</span>
          </h4>
          {risks ? (
            <ul>
              {section.blockers.map((blocker) => (
                <li key={blocker.id} className="report-risk-item">
                  <span>{blocker.title}</span>
                  <em>{blocker.note}</em>
                </li>
              ))}
              {section.overdueTasks.map((title) => (
                <li key={title} className="report-risk-item">
                  <span>{title}</span>
                  <em>已超过计划完成时间</em>
                </li>
              ))}
            </ul>
          ) : (
            <p className="report-col-empty">没有阻塞与逾期任务</p>
          )}
        </div>
      </div>

      {checkins.length > 0 && (
        <div className="report-project-checkins">
          <h4>
            <ClipboardCheck size={13} /> 本周任务点检
            <span>{checkins.length} 项</span>
          </h4>
          <div className="report-checkin-list">
            {checkins.map(({ task, checkin }) => (
              <div
                className={`report-checkin-item ${task.status === 'done' ? 'is-done' : ''}`}
                key={task.id}
              >
                <div className="report-checkin-head">
                  <strong>{task.title}</strong>
                  <span className="report-checkin-delta">
                    {checkin.previousProgress}% <i>→</i> {checkin.progress}%
                  </span>
                  <span className="report-checkin-owner">
                    <Avatar name={checkin.author} size={18} />
                    {checkin.author}
                  </span>
                  <em>{formatShortDateTime(checkin.createdAt)}</em>
                </div>
                <p className="report-checkin-note">{checkin.note}</p>
                {checkin.blocker && (
                  <p className="report-checkin-blocker">
                    <CircleAlert size={12} /> {checkin.blocker}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export default function ReportDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getReport(id!), [id]);
  const { toast } = useToast();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const handlePublish = async () => {
    if (!data) return;
    setPublishing(true);
    try {
      await api.publishReport(data.report.id);
      toast('周报已发布，内容与数据快照已归档');
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setPublishing(false);
    }
  };

  const handleDelete = async () => {
    if (!data) return;
    setDeleteLoading(true);
    try {
      await api.deleteReport(data.report.id);
      toast('周报已删除');
      navigate('/reports');
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
      setDeleteLoading(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="page report-detail-page">
        <div className="report-detail-loading">
          <Link to="/reports" className="report-back">
            <ArrowLeft size={14} /> 返回周报中心
          </Link>
        </div>
        <div className="panel">
          <LoadingBlock label="正在打开周报…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page report-detail-page">
        <div className="report-detail-loading">
          <Link to="/reports" className="report-back">
            <ArrowLeft size={14} /> 返回周报中心
          </Link>
        </div>
        <ErrorBlock message={error || '周报不存在'} onRetry={reload} />
      </div>
    );
  }

  const { report } = data;
  const snapshot = report.snapshot;
  const metrics = snapshot?.metrics;
  const sections = snapshot?.projects ?? [];
  const isDraft = report.status === 'draft';
  const riskCount = (metrics?.blockedCount ?? 0) + (metrics?.overdueCount ?? 0);

  return (
    <div className="page report-detail-page">
      <div className="report-detail-topbar">
        <Link to="/reports" className="report-back">
          <ArrowLeft size={14} /> 返回周报中心
        </Link>
        <div className="report-detail-actions">
          {isDraft ? (
            <>
              <button className="btn btn-ghost btn-sm" onClick={() => setDeleteOpen(true)}>
                <Trash2 size={14} /> 删除
              </button>
              <button className="btn btn-secondary btn-sm" onClick={handlePublish} disabled={publishing}>
                {publishing ? <SpinnerInline /> : <Send size={14} />}
                发布周报
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => navigate(`/reports/${report.id}/edit`)}
              >
                <Pencil size={14} /> 继续编辑
              </button>
            </>
          ) : (
            <>
              <span className="report-published-note">
                <CheckCircle2 size={14} /> 已发布归档
              </span>
              <button className="btn btn-secondary btn-sm" onClick={() => setDeleteOpen(true)}>
                <Trash2 size={14} /> 删除
              </button>
            </>
          )}
        </div>
      </div>

      <div className="report-doc-layout">
        <article className="report-document">
          <header className="report-masthead">
            <div className="report-masthead-top">
              <span className="report-brandline">
                航序 · PROJECT OS <i /> WEEKLY REPORT
              </span>
              <ReportStatusBadge status={report.status} />
            </div>
            <span className="report-week-no">{weekLabel(report.weekStart)}</span>
            <h1>{report.title}</h1>
            <div className="report-masthead-meta">
              <span>
                <CalendarDays size={13} />
                {formatDateRange(report.weekStart, report.weekEnd)}
              </span>
              <span>
                <Avatar name={report.author} size={21} />
                {report.author}
              </span>
              <span>
                <Clock3 size={13} />
                {snapshot ? `${formatDateTime(snapshot.generatedAt)} 生成` : '未生成数据快照'}
              </span>
              <span>
                <FileText size={13} />
                更新于 {formatDateTime(report.updatedAt)}
              </span>
            </div>
          </header>

          {snapshot && metrics ? (
            <div className="report-metrics-band">
              <div>
                <span className="report-metric-label">
                  <Layers size={12} /> 覆盖项目
                </span>
                <strong>{metrics.projects}</strong>
              </div>
              <div>
                <span className="report-metric-label">
                  <CheckCircle2 size={12} /> 完成任务
                </span>
                <strong>{metrics.tasksCompleted}</strong>
              </div>
              <div>
                <span className="report-metric-label">
                  <ClipboardCheck size={12} /> 进度点检
                </span>
                <strong>{metrics.checkins}</strong>
              </div>
              <div>
                <span className="report-metric-label">
                  <TrendingUp size={12} /> 平均进度
                </span>
                <strong>{metrics.averageProgress}%</strong>
              </div>
              <div className={riskCount ? 'report-metric-risk' : ''}>
                <span className="report-metric-label">
                  <CircleAlert size={12} /> 风险项
                </span>
                <strong>{riskCount}</strong>
              </div>
            </div>
          ) : null}

          <div className="report-doc-body">
            <section className="report-section">
              <header className="report-section-head">
                <span className="report-section-no">01</span>
                <div>
                  <h2>本周综述</h2>
                  <p>团队本周的整体推进情况与关键结论</p>
                </div>
              </header>
              <div className="report-prose pre-line">{report.summary}</div>
            </section>

            <section className="report-section">
              <header className="report-section-head">
                <span className="report-section-no">02</span>
                <div>
                  <h2>项目进展</h2>
                  <p>按项目拆解本周完成、持续推进与风险事项</p>
                </div>
              </header>

              {sections.length ? (
                <div className="report-projects">
                  {sections.map((section) => (
                    <ProjectBlock key={section.projectId} section={section} />
                  ))}
                </div>
              ) : (
                <div className="report-empty-snapshot">
                  <FolderKanban size={20} />
                  <div>
                    <strong>这份周报没有项目数据快照</strong>
                    <p>可以进入编辑页重新选择项目并生成自动汇总。</p>
                  </div>
                  {isDraft && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => navigate(`/reports/${report.id}/edit`)}
                    >
                      去完善
                    </button>
                  )}
                </div>
              )}
            </section>

            <section className="report-section">
              <header className="report-section-head">
                <span className="report-section-no">03</span>
                <div>
                  <h2>下周计划</h2>
                  <p>下一阶段优先推进的关键任务</p>
                </div>
              </header>
              <div className="report-prose pre-line">{report.nextPlan}</div>
            </section>

            <section className="report-section report-section-last">
              <header className="report-section-head">
                <span className="report-section-no">04</span>
                <div>
                  <h2>风险与关注</h2>
                  <p>需要团队协同或管理者支持的事项</p>
                </div>
              </header>
              <div className={`report-prose report-risk-prose pre-line ${riskCount ? 'is-risk' : ''}`}>
                {report.risks}
              </div>
            </section>
          </div>

          <footer className="report-document-footer">
            <span>
              <Sparkles size={13} /> 航序 PROJECT OS · 让交付有迹可循
            </span>
            <span>
              {snapshot
                ? `数据快照 v${snapshot.version} · ${formatDate(report.weekStart, true)} - ${formatDate(
                    report.weekEnd,
                    true
                  )}`
                : `生成于 ${formatDate(report.createdAt.slice(0, 10), true)}`}
            </span>
          </footer>
        </article>

        <aside className="report-detail-aside">
          <section className="panel report-side-card">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">周报信息</h2>
                <p>本份周报的归档状态</p>
              </div>
            </div>
            <div className="report-side-body">
              <div className="report-side-status">
                <ReportStatusBadge status={report.status} />
                <span>{isDraft ? '发布后内容将被锁定' : '已同步给团队成员'}</span>
              </div>
              <dl className="report-side-meta">
                <div>
                  <dt>统计周期</dt>
                  <dd>{formatDateRange(report.weekStart, report.weekEnd)}</dd>
                </div>
                <div>
                  <dt>撰写人</dt>
                  <dd className="report-side-author">
                    <Avatar name={report.author} size={20} /> {report.author}
                  </dd>
                </div>
                <div>
                  <dt>关联项目</dt>
                  <dd>{report.projectIds.length} 个</dd>
                </div>
                <div>
                  <dt>创建时间</dt>
                  <dd>{formatDateTime(report.createdAt)}</dd>
                </div>
                <div>
                  <dt>最近更新</dt>
                  <dd>{formatDateTime(report.updatedAt)}</dd>
                </div>
              </dl>
              <div className="report-side-actions">
                {isDraft ? (
                  <>
                    <button
                      className="btn btn-primary btn-block"
                      onClick={() => navigate(`/reports/${report.id}/edit`)}
                    >
                      <Pencil size={14} /> 继续完善
                    </button>
                    <button
                      className="btn btn-secondary btn-block"
                      onClick={handlePublish}
                      disabled={publishing}
                    >
                      {publishing ? <SpinnerInline /> : <Send size={14} />} 发布周报
                    </button>
                  </>
                ) : (
                  <button
                    className="btn btn-secondary btn-block"
                    onClick={() => window.print()}
                  >
                    <FileText size={14} /> 打印 / 导出
                  </button>
                )}
              </div>
            </div>
          </section>

          {sections.length > 0 && (
            <section className="panel report-side-card">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">关联项目</h2>
                  <p>跳转查看项目实时进度</p>
                </div>
              </div>
              <div className="report-side-projects">
                {sections.map((section) => (
                  <Link
                    key={section.projectId}
                    to={`/projects/${section.projectId}`}
                    className="report-side-project"
                  >
                    <span className="side-project-code">{section.code}</span>
                    <strong>{section.name}</strong>
                    <span className="side-project-progress">
                      <ProgressBar value={section.progress} height={4} />
                      <em>{section.progress}%</em>
                    </span>
                    <ChevronRight size={14} />
                  </Link>
                ))}
              </div>
            </section>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除这份周报？"
        description={`「${report.title}」及其数据快照将被永久删除，删除后无法恢复。`}
        loading={deleteLoading}
      />
    </div>
  );
}

function SpinnerInline() {
  return <span className="report-spinner" aria-hidden="true" />;
}
