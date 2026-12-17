import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Building2,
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

const backLinkClass =
  'inline-flex items-center gap-[5px] text-[11px] font-medium text-[color:var(--ink-500)] no-underline transition-colors duration-150 hover:text-[color:var(--accent-700)]';

const sectionHeadClass =
  'mb-4 flex items-start gap-[13px] [&_h2]:[font-family:var(--font-display)] [&_h2]:text-[17px] [&_h2]:[font-weight:650] [&_h2]:tracking-[-0.025em] [&_h2]:text-[color:var(--ink-950)] [&_p]:mt-[3px] [&_p]:text-[length:var(--text-meta)] [&_p]:text-[color:var(--ink-400)] max-[481px]:[&_h2]:text-[15.5px]';

function ProjectBlock({ section }: { section: DailyReportDetailSection }) {
  const taskItems = section.items.filter((item) => item.taskId);
  const completed = taskItems.filter((item) => item.completed).length;
  const risks = section.items.filter((item) => item.blocker).length;
  return (
    <section className="rounded-[13px] border border-[var(--line)] bg-[var(--surface-soft)] p-[19px_20px] print:break-inside-avoid max-[761px]:p-[15px]">
      <header className="flex items-center justify-between gap-4 max-[761px]:flex-col max-[761px]:items-start max-[761px]:gap-[6px]">
        <div className="flex min-w-0 flex-wrap items-center gap-[9px]">
          <span className="text-[length:var(--text-meta)] tracking-[0.04em] text-[color:var(--ink-400)] [font-family:var(--font-display)] [font-weight:600]">
            {section.code}
          </span>
          <Link
            to={`/projects/${section.projectId}`}
            className="group inline-flex min-w-0 items-center gap-[2px] no-underline"
          >
            <h3 className="overflow-hidden text-ellipsis whitespace-nowrap text-[14.5px] tracking-[-0.02em] text-[color:var(--ink-900)] transition-colors duration-150 [font-family:var(--font-display)] [font-weight:650] group-hover:text-[color:var(--accent-700)]">
              {section.name}
            </h3>
            <ChevronRight
              size={14}
              className="text-[color:var(--ink-300)] transition-all duration-150 group-hover:translate-x-[2px] group-hover:text-[color:var(--accent-600)]"
            />
          </Link>
          <ProjectStatusBadge status={section.status} />
        </div>
        <span className="inline-flex flex-none items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
          <Avatar name={section.owner} size={22} />
          {section.owner}
        </span>
      </header>

      <div className="mt-[13px]">
        <div className="mb-[6px] flex flex-wrap items-baseline gap-[10px] text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
          <span className="text-[15px] tracking-[-0.03em] text-[color:var(--accent-700)] [font-family:var(--font-display)] [font-weight:650]">
            {section.progress}%
          </span>
          <span>
            {section.stats.done}/{section.stats.total} 项任务完成
          </span>
          <span>{taskItems.length} 条当日进展</span>
          {completed > 0 && <span>{completed} 项本次完成</span>}
          {risks > 0 && <span className="text-[color:var(--warning-700)]">{risks} 项带阻塞</span>}
        </div>
        <ProgressBar value={section.progress} height={6} />
      </div>

      {(section.summary || section.plan) && (
        <div className="mt-[13px] grid grid-cols-2 gap-3 rounded-[10px] border border-[var(--line)] bg-[var(--surface)] p-[11px_13px] max-[761px]:grid-cols-1">
          <div>
            <span className="text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-weight:600]">
              项目当日小结
            </span>
            <p className="mt-1 whitespace-pre-line text-[11px] leading-[1.75] text-[color:var(--ink-700)]">
              {section.summary || '未填写'}
            </p>
          </div>
          <div>
            <span className="text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-weight:600]">
              项目次日计划
            </span>
            <p className="mt-1 whitespace-pre-line text-[11px] leading-[1.75] text-[color:var(--ink-700)]">
              {section.plan || '未填写'}
            </p>
          </div>
        </div>
      )}

      {section.items.length ? (
        <div className="mt-[15px] border-x-0 border-b-0 border-t border-dashed border-[var(--line)] pt-[14px]">
          <h4 className="mb-[9px] flex items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--ink-600)] [font-weight:600] [&_span]:ml-auto [&_span]:inline-flex [&_span]:h-4 [&_span]:min-w-4 [&_span]:items-center [&_span]:justify-center [&_span]:rounded-[4px] [&_span]:bg-[var(--surface-muted)] [&_span]:px-1 [&_span]:text-[length:var(--text-meta)] [&_span]:text-[color:var(--ink-400)] [&_svg]:text-[color:var(--accent-500)]">
            <ClipboardCheck size={13} /> 当日任务进展
            <span>{section.items.length} 条</span>
          </h4>
          <div className="flex flex-col gap-2">
            {section.items.map((item) => (
              <div
                className={`rounded-[9px] border border-[var(--line)] border-l-2 p-[10px_12px] ${
                  item.completed
                    ? 'border-l-[var(--accent-600)] bg-[rgba(60,138,113,0.05)]'
                    : 'border-l-[var(--accent-200)] bg-[var(--surface-soft)]'
                }`}
                key={item.id}
              >
                <div className="flex flex-wrap items-center gap-[9px] [&_em]:ml-auto [&_em]:text-[length:var(--text-meta)] [&_em]:not-italic [&_em]:text-[color:var(--ink-300)] [&_strong]:text-[length:var(--text-meta)] [&_strong]:text-[color:var(--ink-800)] [&_strong]:[font-weight:600] max-[761px]:[&_em]:ml-0 max-[761px]:[&_em]:w-full">
                  <strong>{item.taskTitle}</strong>
                  {item.taskId ? (
                    <span className="text-[length:var(--text-meta)] tracking-normal text-[color:var(--accent-700)] [font-family:var(--font-display)] [font-weight:650] [&_i]:not-italic [&_i]:text-[color:var(--ink-300)]">
                      自报 {item.progressBefore}% <i>→</i> {item.progressAfter}%
                      {item.hours ? ` · ${item.hours}h` : ''}
                    </span>
                  ) : (
                    <span className="text-[length:var(--text-meta)] text-[color:var(--accent-700)] [font-family:var(--font-display)] [font-weight:650]">
                      项目级进展
                    </span>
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
                {item.note && (
                  <p className="mt-1 whitespace-pre-line text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-600)]">
                    {item.note}
                  </p>
                )}
                {item.remainingAfter != null && (
                  <p className="mt-1 whitespace-pre-line text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-600)]">
                    剩余工时 {item.remainingBefore ?? '—'}h → {item.remainingAfter}h
                    {item.remainingIncreaseReason ? `（上调原因：${item.remainingIncreaseReason}）` : ''}
                  </p>
                )}
                {(item.blockReason || item.blocker) && (
                  <p className="mt-[5px] flex items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--danger-600)]">
                    <CircleAlert size={12} /> {item.blockParty ? `${item.blockParty}：` : ''}
                    {item.blockReason || item.blocker}
                  </p>
                )}
                {item.evidence?.length ? (
                  <p className="mt-1 whitespace-pre-line text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-600)]">
                    证据：
                    {item.evidence.map((evidence) => (
                      <a
                        key={`${evidence.id}-${evidence.url}`}
                        href={evidence.url}
                        target="_blank"
                        rel="noreferrer"
                        className="mr-[10px]"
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
        <p className="py-[7px] text-[length:var(--text-meta)] text-[color:var(--ink-300)]">
          该日报未填写项目任务进展。
        </p>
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
        result.makeup?.hint
          ? result.makeup.hint
          : changes.length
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
      <div className="page">
        <div className="mb-4 flex items-center">
          <Link to="/daily-reports" className={backLinkClass}>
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
      <div className="page">
        <div className="mb-4 flex items-center">
          <Link to="/daily-reports" className={backLinkClass}>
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
    <div className="page">
      <div className="mb-5 flex items-center justify-between gap-[18px] print:hidden max-[761px]:flex-col max-[761px]:items-start max-[761px]:gap-[11px]">
        <Link to="/daily-reports" className={backLinkClass}>
          <ArrowLeft size={14} /> 返回日报中心
        </Link>
        <div className="flex items-center gap-2 max-[761px]:w-full max-[761px]:flex-wrap max-[761px]:[&_.btn]:flex-1">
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
                onClick={() => navigate(`/daily-reports?editor=${report.id}`)}
              >
                <Pencil size={14} /> 继续编辑
              </button>
            </>
          ) : (
            <>
              <span className="mr-1 inline-flex items-center gap-[5px] text-[length:var(--text-meta)] font-semibold text-[color:var(--accent-600)]">
                <CheckCircle2 size={14} /> 已提交{report.late ? ' · 迟报' : ''}
              </span>
              <button className="btn btn-secondary btn-sm" onClick={() => window.print()}>
                <FileText size={14} /> 打印 / 导出
              </button>
            </>
          )}
        </div>
      </div>

      {report.makeup ? (
        <div className="mb-[16px] flex flex-wrap items-center gap-[8px] rounded-[12px] border border-[var(--info-100)] bg-[var(--info-50)] px-[14px] py-[10px] text-[11.5px] text-[color:var(--info-700)] print:hidden">
          <Clock3 size={14} />
          <span className="min-w-0 flex-1">{report.makeup.hint}</span>
          {report.makeup.href ? (
            <Link to={report.makeup.href} className="font-semibold text-[color:var(--info-700)] underline decoration-dotted">
              查看该期周报
            </Link>
          ) : null}
        </div>
      ) : null}

      <div
        className={`grid items-start gap-5 print:block ${
          sections.length
            ? 'grid-cols-[minmax(0,1fr)_300px] max-[1181px]:grid-cols-[minmax(0,1fr)_272px] max-[901px]:grid-cols-1'
            : 'grid-cols-[minmax(0,1fr)]'
        }`}
      >
        <article className="relative overflow-hidden rounded-[18px] border border-[var(--line)] bg-[var(--surface)] shadow-[0_14px_44px_rgba(25,43,33,0.07)] before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-[3px] before:bg-[linear-gradient(90deg,var(--accent-800),var(--accent-500)_42%,var(--gold-500))] print:border-0 print:shadow-none max-[901px]:shadow-[var(--shadow-card)]">
          <header className="relative border-b border-[var(--line)] bg-[radial-gradient(600px_240px_at_100%_-40%,rgba(194,160,100,0.12),transparent_65%),radial-gradient(460px_200px_at_-10%_0%,rgba(60,138,113,0.08),transparent_70%),linear-gradient(180deg,#fdfdfa,#ffffff)] p-[34px_38px_27px] max-[761px]:p-[26px_20px_21px]">
            <div className="mb-[25px] flex items-center justify-between gap-4 max-[761px]:mb-[19px]">
              <span className="inline-flex items-center gap-2 text-[length:var(--text-meta)] uppercase tracking-[0.16em] text-[color:var(--ink-400)] [font-weight:700] [&_i]:h-px [&_i]:w-[18px] [&_i]:bg-[var(--line-strong)] max-[761px]:text-[length:var(--text-meta)] max-[761px]:tracking-[0.1em]">
                Insight · 项目管理平台 <i /> DAILY REPORT
              </span>
              <ReportStatusBadge status={report.status} />
            </div>
            <span className="mb-[7px] inline-block text-[length:var(--text-meta)] tracking-[0.08em] text-[color:var(--accent-600)] [font-weight:700]">
              {formatDate(report.reportDate, true)}
            </span>
            <h1 className="max-w-[760px] text-[clamp(24px,2.4vw,31px)] leading-[1.28] tracking-[-0.04em] text-[color:var(--ink-950)] [font-family:var(--font-display)] [font-weight:650]">
              {formatDate(report.reportDate, true)} · {report.author}的日报
            </h1>
            <div className="mt-[18px] flex flex-wrap items-center gap-[14px_18px] text-[length:var(--text-meta)] text-[color:var(--ink-500)] [&>span]:inline-flex [&>span]:items-center [&>span]:gap-[5px]">
              <span>
                <CalendarDays size={13} />
                报告日期 {formatDate(report.reportDate, true)}
              </span>
              <span>
                <Avatar name={report.author} size={21} />
                {report.author}
              </span>
              {report.department?.name ? (
                <span>
                  <Building2 size={13} />
                  {report.department.name}
                </span>
              ) : null}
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

          <div className="mx-[38px] mb-[6px] mt-5 grid grid-cols-5 rounded-[12px] border border-[var(--line)] bg-[var(--surface-soft)] [&>div]:flex [&>div]:flex-col [&>div]:gap-[5px] [&>div]:border-r [&>div]:border-[var(--line)] [&>div]:p-[16px_18px] [&>div:last-child]:border-r-0 [&>div>strong]:text-[21px] [&>div>strong]:tracking-[-0.04em] [&>div>strong]:text-[color:var(--ink-950)] [&>div>strong]:[font-family:var(--font-display)] [&>div>strong]:[font-weight:650] max-[761px]:mx-5 max-[761px]:mb-1 max-[761px]:mt-4 max-[761px]:grid-cols-3 max-[761px]:[&>div]:border-b max-[761px]:[&>div]:p-[12px_14px] max-[761px]:[&>div:nth-child(3)]:border-r-0 max-[761px]:[&>div:nth-child(4)]:border-b-0 max-[761px]:[&>div:nth-child(5)]:border-b-0 max-[481px]:grid-cols-2 max-[481px]:[&>div:nth-child(3)]:border-r max-[481px]:[&>div:nth-child(4)]:border-r-0">
            <div>
              <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-weight:600]">
                <Layers size={12} /> 覆盖项目
              </span>
              <strong>{sections.length}</strong>
            </div>
            <div>
              <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-weight:600]">
                <ClipboardCheck size={12} /> 任务进展
              </span>
              <strong>{taskItems.length}</strong>
            </div>
            <div>
              <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-weight:600]">
                <CheckCircle2 size={12} /> 本次完成
              </span>
              <strong>{completedCount}</strong>
            </div>
            <div>
              <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-weight:600]">
                <Clock3 size={12} /> 当日工时
              </span>
              <strong>{report.totalHours ?? 0}h</strong>
            </div>
            <div>
              <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-weight:600]">
                <TrendingUp size={12} /> 平均项目进度
              </span>
              <strong>{averageProgress}%</strong>
            </div>
            <div className={riskCount ? '[&>strong]:!text-[color:var(--danger-600)]' : ''}>
              <span className="inline-flex items-center gap-1 text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-weight:600]">
                <CircleAlert size={12} /> 风险项
              </span>
              <strong>{riskCount}</strong>
            </div>
          </div>

          <div className="px-[38px] pb-3 pt-2 max-[761px]:px-5 max-[761px]:pb-2 max-[761px]:pt-1">
            <section className="border-b border-[var(--line)] py-[25px] print:break-inside-avoid max-[761px]:py-[21px]">
              <header className={sectionHeadClass}>
                <span className="pt-1 text-[length:var(--text-meta)] tracking-[0.08em] text-[color:var(--gold-600)] [font-family:var(--font-display)] [font-weight:700]">
                  01
                </span>
                <div>
                  <h2>当日进展</h2>
                  <p>今天推进的项目与任务整体情况</p>
                </div>
              </header>
              <div className="whitespace-pre-line text-[12.5px] leading-[1.95] text-[color:var(--ink-700)]">
                {report.summary}
              </div>
            </section>

            <section className="border-b border-[var(--line)] py-[25px] print:break-inside-avoid max-[761px]:py-[21px]">
              <header className={sectionHeadClass}>
                <span className="pt-1 text-[length:var(--text-meta)] tracking-[0.08em] text-[color:var(--gold-600)] [font-family:var(--font-display)] [font-weight:700]">
                  02
                </span>
                <div>
                  <h2>项目进展</h2>
                  <p>按项目拆解当日任务进展、完成与阻塞</p>
                </div>
              </header>

              {sections.length ? (
                <div className="flex flex-col gap-4">
                  {sections.map((section) => (
                    <ProjectBlock key={section.projectId} section={section} />
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-3 rounded-[11px] border border-dashed border-[var(--line-strong)] bg-[var(--surface-soft)] p-[17px] text-[color:var(--ink-400)] [&_.btn]:ml-auto [&_p]:mt-[2px] [&_p]:text-[length:var(--text-meta)] [&_p]:text-[color:var(--ink-400)] [&_strong]:text-[11px] [&_strong]:text-[color:var(--ink-700)] max-[761px]:flex-wrap max-[761px]:items-start max-[761px]:[&_.btn]:ml-0">
                  <FolderKanban size={20} />
                  <div>
                    <strong>这份日报还没有关联项目</strong>
                    <p>进入编辑页选择项目并填写当日进展。</p>
                  </div>
                  {isDraft && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => navigate(`/daily-reports?editor=${report.id}`)}
                    >
                      去完善
                    </button>
                  )}
                </div>
              )}
            </section>

            <section className="border-b border-[var(--line)] py-[25px] print:break-inside-avoid max-[761px]:py-[21px]">
              <header className={sectionHeadClass}>
                <span className="pt-1 text-[length:var(--text-meta)] tracking-[0.08em] text-[color:var(--gold-600)] [font-family:var(--font-display)] [font-weight:700]">
                  03
                </span>
                <div>
                  <h2>完成情况</h2>
                  <p>今天收尾的任务与阶段性成果</p>
                </div>
              </header>
              <div className="whitespace-pre-line text-[12.5px] leading-[1.95] text-[color:var(--ink-700)]">
                {report.completed || '今日暂无完成项。'}
              </div>
            </section>

            <section className="border-b border-[var(--line)] py-[25px] print:break-inside-avoid max-[761px]:py-[21px]">
              <header className={sectionHeadClass}>
                <span className="pt-1 text-[length:var(--text-meta)] tracking-[0.08em] text-[color:var(--gold-600)] [font-family:var(--font-display)] [font-weight:700]">
                  04
                </span>
                <div>
                  <h2>阻塞与风险</h2>
                  <p>需要团队协同或管理者支持的事项</p>
                </div>
              </header>
              <div
                className={`whitespace-pre-line rounded-[11px] border p-[15px_17px] text-[12.5px] leading-[1.95] ${
                  report.blockers
                    ? 'border-[var(--warning-100)] bg-[var(--warning-50)] text-[color:var(--warning-700)]'
                    : 'border-[var(--line)] bg-[var(--surface-soft)] text-[color:var(--ink-700)]'
                }`}
              >
                {report.blockers || '今日暂无阻塞或风险。'}
              </div>
            </section>

            <section className="py-[25px] print:break-inside-avoid max-[761px]:py-[21px]">
              <header className={sectionHeadClass}>
                <span className="pt-1 text-[length:var(--text-meta)] tracking-[0.08em] text-[color:var(--gold-600)] [font-family:var(--font-display)] [font-weight:700]">
                  05
                </span>
                <div>
                  <h2>次日计划</h2>
                  <p>明天优先推进的关键任务</p>
                </div>
              </header>
              <div className="whitespace-pre-line text-[12.5px] leading-[1.95] text-[color:var(--ink-700)]">
                {report.nextPlan}
              </div>
            </section>
          </div>

          <footer className="flex items-center justify-between gap-4 border-t border-[var(--line)] bg-[var(--surface-soft)] px-[38px] py-[17px] text-[length:var(--text-meta)] text-[color:var(--ink-400)] [&_span]:inline-flex [&_span]:items-center [&_span]:gap-[5px] [&_svg]:text-[color:var(--gold-600)] max-[761px]:flex-col max-[761px]:items-start max-[761px]:gap-[5px] max-[761px]:p-[14px_20px]">
            <span>
              <Sparkles size={13} /> Insight · 项目管理平台 · 让交付有迹可循
            </span>
            <span>
              {report.submittedAt
                ? `提交于 ${formatShortDateTime(report.submittedAt)} · 已同步任务进度`
                : '日报草稿 · 提交后同步任务与项目进度'}
            </span>
          </footer>
        </article>

        {sections.length > 0 && (
          <aside className="flex flex-col gap-4 print:hidden">
            <section className="panel [&_.panel-header]:p-[18px_19px_15px]">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">关联项目</h2>
                  <p>跳转查看项目实时进度</p>
                </div>
              </div>
              <div className="flex flex-col pb-[7px] pt-1">
                {sections.map((section) => (
                  <Link
                    key={section.projectId}
                    to={`/projects/${section.projectId}`}
                    className="grid grid-cols-[minmax(0,1fr)_auto] gap-[3px_8px] px-[17px] py-[10px] no-underline transition-colors hover:bg-[var(--surface-soft)]"
                  >
                    <span className="col-start-1 text-[length:var(--text-meta)] tracking-[0.03em] text-[color:var(--ink-400)] [font-family:var(--font-display)] [font-weight:600]">
                      {section.code}
                    </span>
                    <strong className="col-start-1 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] text-[color:var(--ink-800)] [font-weight:600]">
                      {section.name}
                    </strong>
                    <span className="col-start-1 flex items-center gap-[7px] [&_.progress-track]:max-w-[120px] [&_em]:text-[length:var(--text-meta)] [&_em]:not-italic [&_em]:text-[color:var(--ink-400)]">
                      <ProgressBar value={section.progress} height={4} />
                      <em>{section.progress}%</em>
                    </span>
                    <ChevronRight
                      size={14}
                      className="col-start-2 row-[1/3] self-center text-[color:var(--ink-300)]"
                    />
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
  return (
    <span
      className="h-[14px] w-[14px] animate-spin rounded-full border-2 border-[rgba(31,61,45,0.2)] border-t-[var(--accent-700)]"
      aria-hidden="true"
    />
  );
}
