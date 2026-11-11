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
import type { DailyReportDetailSection } from '../lib/types';
import { entryStatusMeta } from '../lib/constants';
import { formatDate, formatDateTime, formatShortDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import {
  Avatar,
  ConfirmDialog,
  ErrorBlock,
  LoadingBlock,
  ProgressBar,
  ProjectStatusBadge,
  ReportStatusBadge
} from '../components/ui';
import { useToast } from '../components/Toast';
import './reports.css';

function ProjectBlock({ section }: { section: DailyReportDetailSection }) {
  const taskItems = section.items.filter((item) => item.taskId);
  const completed = taskItems.filter((item) => item.completed).length;
  const risks = section.items.filter((item) => item.blocker).length;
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
          <span>{taskItems.length} 条当日进展</span>
          {completed > 0 && <span>{completed} 项本次完成</span>}
          {risks > 0 && <span className="report-checkin-miss">{risks} 项带阻塞</span>}
        </div>
        <ProgressBar value={section.progress} height={6} />
      </div>

      {section.items.length ? (
        <div className="report-project-checkins">
          <h4>
            <ClipboardCheck size={13} /> 当日任务进展
            <span>{section.items.length} 条</span>
          </h4>
          <div className="report-checkin-list">
            {section.items.map((item) => (
              <div
                className={`report-checkin-item ${item.completed ? 'is-done' : ''}`}
                key={item.id}
              >
                <div className="report-checkin-head">
                  <strong>{item.taskTitle}</strong>
                  {item.taskId ? (
                    <span className="report-checkin-delta">
                      自报 {item.progressBefore}% <i>→</i> {item.progressAfter}%
                      {item.hours ? ` · ${item.hours}h` : ''}
                    </span>
                  ) : (
                    <span className="report-checkin-delta">项目级进展</span>
                  )}
                  <em>
                    {entryStatusMeta(item.entryStatus).label}
                    {item.acceptanceId ? ' · 已进入验收' : ''}
                    {item.reviewResult === 'approved'
                      ? ' · 验收通过'
                      : item.reviewResult === 'returned'
                        ? ' · 验收退回'
                        : ''}
                  </em>
                </div>
                {item.note && <p className="report-checkin-note">{item.note}</p>}
                {item.remainingAfter != null && (
                  <p className="report-checkin-note">
                    剩余工时 {item.remainingBefore ?? '—'}h → {item.remainingAfter}h
                    {item.remainingIncreaseReason ? `（上调原因：${item.remainingIncreaseReason}）` : ''}
                  </p>
                )}
                {(item.blockReason || item.blocker) && (
                  <p className="report-checkin-blocker">
                    <CircleAlert size={12} /> {item.blockParty ? `${item.blockParty}：` : ''}
                    {item.blockReason || item.blocker}
                  </p>
                )}
                {item.evidence?.length ? (
                  <p className="report-checkin-note">
                    证据：
                    {item.evidence.map((evidence) => (
                      <a
                        key={`${evidence.id}-${evidence.url}`}
                        href={evidence.url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ marginRight: 10 }}
                      >
                        {evidence.url}
                      </a>
                    ))}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="report-col-empty">该日报未填写项目任务进展。</p>
      )}
    </section>
  );
}

export default function ReportDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getDailyReport(id!), [id]);
  const { toast } = useToast();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!data) return;
    setSubmitting(true);
    try {
      const result = await api.submitDailyReport(data.report.id);
      const changes = result.effects.filter((effect) => effect.changed);
      toast(
        changes.length
          ? `日报已提交，${changes
              .map((effect) => `${effect.projectName} ${effect.progressBefore}%→${effect.progressAfter}%`)
              .join('，')}`
          : '日报已提交，任务进度已同步到项目'
      );
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!data) return;
    setDeleteLoading(true);
    try {
      await api.deleteDailyReport(data.report.id);
      toast('日报草稿已删除');
      navigate('/daily-reports');
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
      setDeleteLoading(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="page report-detail-page">
        <div className="report-detail-loading">
          <Link to="/daily-reports" className="report-back">
            <ArrowLeft size={14} /> 返回日报中心
          </Link>
        </div>
        <div className="panel">
          <LoadingBlock label="正在打开日报…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page report-detail-page">
        <div className="report-detail-loading">
          <Link to="/daily-reports" className="report-back">
            <ArrowLeft size={14} /> 返回日报中心
          </Link>
        </div>
        <ErrorBlock message={error || '日报不存在'} onRetry={reload} />
      </div>
    );
  }

  const { report, projects: sections } = data;
  const isDraft = report.status === 'draft';
  const allItems = sections.flatMap((section) => section.items);
  const taskItems = allItems.filter((item) => item.taskId);
  const completedCount = taskItems.filter((item) => item.completed).length;
  const riskCount = allItems.filter((item) => item.blocker).length;
  const averageProgress = sections.length
    ? Math.round(sections.reduce((sum, section) => sum + section.progress, 0) / sections.length)
    : 0;

  return (
    <div className="page report-detail-page">
      <div className="report-detail-topbar">
        <Link to="/daily-reports" className="report-back">
          <ArrowLeft size={14} /> 返回日报中心
        </Link>
        <div className="report-detail-actions">
          {isDraft ? (
            <>
              <button className="btn btn-ghost btn-sm" onClick={() => setDeleteOpen(true)}>
                <Trash2 size={14} /> 删除
              </button>
              <button className="btn btn-secondary btn-sm" onClick={handleSubmit} disabled={submitting}>
                {submitting ? <SpinnerInline /> : <Send size={14} />}
                提交日报
              </button>
              <button
                className="btn btn-primary btn-sm"
                onClick={() => navigate(`/daily-reports/${report.id}/edit`)}
              >
                <Pencil size={14} /> 继续编辑
              </button>
            </>
          ) : (
            <>
              <span className="report-published-note">
                <CheckCircle2 size={14} /> 已提交{report.late ? ' · 迟报' : ''}
              </span>
              <button className="btn btn-secondary btn-sm" onClick={() => window.print()}>
                <FileText size={14} /> 打印 / 导出
              </button>
            </>
          )}
        </div>
      </div>

      <div className={`report-doc-layout ${sections.length ? '' : 'is-single'}`}>
        <article className="report-document">
          <header className="report-masthead">
            <div className="report-masthead-top">
              <span className="report-brandline">
                Insight · PROJECT OS <i /> DAILY REPORT
              </span>
              <ReportStatusBadge status={report.status} />
            </div>
            <span className="report-week-no">{formatDate(report.reportDate, true)}</span>
            <h1>
              {formatDate(report.reportDate, true)} · {report.author}的日报
            </h1>
            <div className="report-masthead-meta">
              <span>
                <CalendarDays size={13} />
                报告日期 {formatDate(report.reportDate, true)}
              </span>
              <span>
                <Avatar name={report.author} size={21} />
                {report.author}
              </span>
              <span>
                <Clock3 size={13} />
                {report.submittedAt
                  ? `${formatDateTime(report.submittedAt)} 提交${report.late ? '（迟报）' : ''}`
                  : '尚未提交'}
              </span>
              <span>
                <FileText size={13} />
                创建于 {formatDateTime(report.createdAt)} · 更新于 {formatDateTime(report.updatedAt)}
              </span>
            </div>
          </header>

          <div className="report-metrics-band">
            <div>
              <span className="report-metric-label">
                <Layers size={12} /> 覆盖项目
              </span>
              <strong>{sections.length}</strong>
            </div>
            <div>
              <span className="report-metric-label">
                <ClipboardCheck size={12} /> 任务进展
              </span>
              <strong>{taskItems.length}</strong>
            </div>
            <div>
              <span className="report-metric-label">
                <CheckCircle2 size={12} /> 本次完成
              </span>
              <strong>{completedCount}</strong>
            </div>
            <div>
              <span className="report-metric-label">
                <Clock3 size={12} /> 当日工时
              </span>
              <strong>{report.totalHours ?? 0}h</strong>
            </div>
            <div>
              <span className="report-metric-label">
                <TrendingUp size={12} /> 平均项目进度
              </span>
              <strong>{averageProgress}%</strong>
            </div>
            <div className={riskCount ? 'report-metric-risk' : ''}>
              <span className="report-metric-label">
                <CircleAlert size={12} /> 风险项
              </span>
              <strong>{riskCount}</strong>
            </div>
          </div>

          <div className="report-doc-body">
            <section className="report-section">
              <header className="report-section-head">
                <span className="report-section-no">01</span>
                <div>
                  <h2>当日进展</h2>
                  <p>今天推进的项目与任务整体情况</p>
                </div>
              </header>
              <div className="report-prose pre-line">{report.summary}</div>
            </section>

            <section className="report-section">
              <header className="report-section-head">
                <span className="report-section-no">02</span>
                <div>
                  <h2>项目进展</h2>
                  <p>按项目拆解当日任务进展、完成与阻塞</p>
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
                    <strong>这份日报还没有关联项目</strong>
                    <p>进入编辑页选择项目并填写当日进展。</p>
                  </div>
                  {isDraft && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => navigate(`/daily-reports/${report.id}/edit`)}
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
                  <h2>完成情况</h2>
                  <p>今天收尾的任务与阶段性成果</p>
                </div>
              </header>
              <div className="report-prose pre-line">{report.completed || '今日暂无完成项。'}</div>
            </section>

            <section className="report-section">
              <header className="report-section-head">
                <span className="report-section-no">04</span>
                <div>
                  <h2>阻塞与风险</h2>
                  <p>需要团队协同或管理者支持的事项</p>
                </div>
              </header>
              <div className={`report-prose report-risk-prose pre-line ${report.blockers ? 'is-risk' : ''}`}>
                {report.blockers || '今日暂无阻塞或风险。'}
              </div>
            </section>

            <section className="report-section report-section-last">
              <header className="report-section-head">
                <span className="report-section-no">05</span>
                <div>
                  <h2>次日计划</h2>
                  <p>明天优先推进的关键任务</p>
                </div>
              </header>
              <div className="report-prose pre-line">{report.nextPlan}</div>
            </section>
          </div>

          <footer className="report-document-footer">
            <span>
              <Sparkles size={13} /> Insight PROJECT OS · 让交付有迹可循
            </span>
            <span>
              {report.submittedAt
                ? `提交于 ${formatShortDateTime(report.submittedAt)} · 已同步任务进度`
                : '日报草稿 · 提交后同步任务与项目进度'}
            </span>
          </footer>
        </article>

        {sections.length > 0 && (
          <aside className="report-detail-aside">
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
          </aside>
        )}
      </div>

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除这份日报草稿？"
        description={`「${formatDate(report.reportDate, true)} 的日报」将被永久删除，删除后无法恢复。`}
        loading={deleteLoading}
      />
    </div>
  );
}

function SpinnerInline() {
  return <span className="report-spinner" aria-hidden="true" />;
}
