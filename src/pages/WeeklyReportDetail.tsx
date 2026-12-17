import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  CalendarRange,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Download,
  History,
  Lock,
  MessageSquareWarning,
  Pencil,
  RefreshCw,
  Send,
  ShieldOff,
  Unlock
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  WeeklyObjection,
  WeeklyReportDetailPayload,
  WeeklyReportItem,
  WeeklySection
} from '../lib/types';
import { formatDate, formatDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import {
  WEEKLY_SECTIONS,
  WEEKLY_STATUS_META,
  confirmText,
  periodTypeLabel,
  weeklyItemHref,
  weeklySourceLabel
} from '../lib/weekly';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Modal, ConfirmDialog, EmptyState, LoadingBlock, PageHeader, ProgressBar } from '../components/ui';
import { useToast } from '../components/Toast';

type ActionKind = 'regenerate' | 'reopen' | 'lock' | 'confirm' | 'object' | 'resolve' | 'publish' | null;

/** 版本历史里的生成方式枚举，统一显示中文，不直接暴露后端值 */
const GENERATED_BY_LABEL: Record<string, string> = {
  system: '系统定时生成',
  manual: '人工生成',
  manual_backfill: '人工补生成',
  reopen: '重开后生成'
};

function generatedByLabel(value: string): string {
  // 未知枚举不再直接暴露英文，统一落到可读兜底
  return GENERATED_BY_LABEL[value] || '其他方式';
}

const backLinkClass =
  'inline-flex items-center gap-[5px] text-[11px] font-medium text-[color:var(--ink-500)] no-underline transition-colors duration-150 hover:text-[color:var(--accent-700)]';

const panelHeadClass = 'flex items-start justify-between gap-3 border-b border-[var(--line)] px-[20px] py-[15px]';

function WeeklyStatusBadge({ status, overdue }: { status: WeeklyReportDetailPayload['report']['status']; overdue?: boolean }) {
  const meta = WEEKLY_STATUS_META[status] || WEEKLY_STATUS_META.draft;
  return (
    <span className="inline-flex items-center gap-[6px]">
      <Badge tone={meta.tone} dot>
        {meta.label}
      </Badge>
      {overdue ? <Badge tone="danger">逾期</Badge> : null}
    </span>
  );
}

function SectionIcon({ section }: { section: WeeklySection }) {
  const tone = WEEKLY_SECTIONS.find((item) => item.key === section)?.tone || 'neutral';
  const color =
    tone === 'success'
      ? 'var(--accent-600)'
      : tone === 'warning'
        ? 'var(--warning-600)'
        : tone === 'danger'
          ? 'var(--danger-600)'
          : tone === 'info'
            ? 'var(--info-600)'
            : 'var(--ink-500)';
  return <span className="mt-[5px] h-[7px] w-[7px] flex-none rounded-full" style={{ background: color }} />;
}

export default function WeeklyReportDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { toast } = useToast();
  const { features, user } = useSession();
  const revisionParam = Number(searchParams.get('revision')) || undefined;
  const { data, loading, error, errorCode, reload } = useApi(
    () => api.getWeeklyReport(id!, revisionParam),
    [id, revisionParam]
  );

  const [action, setAction] = useState<ActionKind>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [resolution, setResolution] = useState('');
  const [resolveStatus, setResolveStatus] = useState<'accepted' | 'rejected'>('accepted');
  const [resolveTarget, setResolveTarget] = useState<WeeklyObjection | null>(null);
  const [objectItemId, setObjectItemId] = useState('');
  const [confirmNote, setConfirmNote] = useState('');
  const [regenerateOnReopen, setRegenerateOnReopen] = useState(false);
  const [narrativeDraft, setNarrativeDraft] = useState<{
    summary: string;
    nextPlan: string;
    risksNarrative: string;
  } | null>(null);
  const [cancelNarrativeOpen, setCancelNarrativeOpen] = useState(false);
  const [exporting, setExporting] = useState<'md' | 'csv' | null>(null);

  const report = data?.report;
  const capabilities = data?.capabilities;
  const itemsBySection = useMemo(() => {
    const map = new Map<WeeklySection, WeeklyReportItem[]>();
    (data?.items ?? []).forEach((item) => {
      const list = map.get(item.section) ?? [];
      list.push(item);
      map.set(item.section, list);
    });
    return map;
  }, [data]);
  const openObjections = (data?.objections ?? []).filter((item) => item.status === 'open');
  const myConfirmation = useMemo(() => {
    if (!data) return null;
    return data.confirmations.find((row) => row.userId === user?.id) ?? null;
  }, [data, user?.id]);

  const narrative = narrativeDraft ?? {
    summary: report?.summary || '',
    nextPlan: report?.nextPlan || '',
    risksNarrative: report?.risksNarrative || ''
  };
  const narrativeDirty =
    Boolean(narrativeDraft) &&
    Boolean(report) &&
    (narrative.summary !== (report?.summary || '') ||
      narrative.nextPlan !== (report?.nextPlan || '') ||
      narrative.risksNarrative !== (report?.risksNarrative || ''));

  const setRevision = (revision?: number) => {
    const next = new URLSearchParams(searchParams);
    if (revision) next.set('revision', String(revision));
    else next.delete('revision');
    setSearchParams(next, { replace: true });
    setNarrativeDraft(null);
  };

  const closeAction = () => {
    if (busy) return;
    setAction(null);
    setReason('');
    setResolution('');
    setResolveTarget(null);
    setObjectItemId('');
    setConfirmNote('');
    setRegenerateOnReopen(false);
  };

  const run = async (task: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await task();
      toast(success);
      closeAction();
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  /** 末位确认后周报转入 confirmed：提示改为「等待锁定」，避免误以为还要等别人 */
  const confirmNow = async () => {
    if (!report) return;
    setBusy(true);
    try {
      const result = await api.confirmWeeklyReport(report.id, {
        revision: report.revision,
        note: confirmNote.trim() || undefined
      });
      toast(
        result.report.status === 'confirmed'
          ? '已确认，等待锁定'
          : '已确认，等待其他责任人完成确认'
      );
      closeAction();
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveNarrative = () => {
    if (!report) return;
    // 只提交改动字段：未改字段保持 auto_prefill，重生成时仍可自动刷新
    const patch: { summary?: string; nextPlan?: string; risksNarrative?: string; expectedRevision: number } = {
      expectedRevision: report.revision
    };
    if (narrative.summary !== (report.summary || '')) patch.summary = narrative.summary;
    if (narrative.nextPlan !== (report.nextPlan || '')) patch.nextPlan = narrative.nextPlan;
    if (narrative.risksNarrative !== (report.risksNarrative || '')) patch.risksNarrative = narrative.risksNarrative;
    if (Object.keys(patch).length === 1) {
      setNarrativeDraft(null);
      return;
    }
    setBusy(true);
    api
      .updateWeeklyNarrative(report.id, patch)
      .then(() => {
        toast('叙事已保存');
        setNarrativeDraft(null);
        reload();
      })
      .catch((requestError: Error) => toast(requestError.message, 'error'))
      .finally(() => setBusy(false));
  };

  const exportReport = async (format: 'md' | 'csv') => {
    if (!report) return;
    setExporting(format);
    try {
      await api.exportWeeklyReport(report.id, format, `${report.projectCode}-${report.periodKey}.${format}`);
      toast(`周报已导出 ${format.toUpperCase()}`);
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setExporting(null);
    }
  };

  if (features?.weekly === false || errorCode === 'WEEKLY_DISABLED') {
    return (
      <div className="page">
        <PageHeader eyebrow={<><CalendarRange size={13} /> WEEKLY REPORT</>} title="周报" />
        <div className="panel">
          <EmptyState
            icon={ShieldOff}
            title="周报功能未启用"
            description="当前环境关闭了 P3 周报入口，页面不会读取或写入周报数据。"
            action={<Link to="/daily-reports" className="btn btn-secondary btn-sm">返回日报</Link>}
          />
        </div>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="page">
        <div className="mb-4 flex items-center">
          <Link to="/reports/weekly" className={backLinkClass}>
            <ArrowLeft size={14} /> 返回周报列表
          </Link>
        </div>
        <div className="panel">
          <LoadingBlock label="正在打开周报…" />
        </div>
      </div>
    );
  }

  if (error || !data || !report) {
    return (
      <div className="page">
        <div className="mb-4 flex items-center">
          <Link to="/reports/weekly" className={backLinkClass}>
            <ArrowLeft size={14} /> 返回周报列表
          </Link>
        </div>
        <div className="panel">
          <EmptyState
            icon={ShieldOff}
            title={errorCode === 'WEEKLY_NOT_FOUND' ? '周报不存在或不可见' : '周报加载失败'}
            description={
              errorCode === 'WEEKLY_NOT_FOUND'
                ? '该周报可能已重开为新版本或已删除；返回列表查看当前版本。'
                : errorCode
                  ? error || '请稍后重试，或联系项目负责人确认数据范围。'
                  : '无法连接服务，请检查网络后重试。'
            }
            action={
              errorCode === 'WEEKLY_NOT_FOUND' ? (
                <Link to="/reports/weekly" className="btn btn-secondary btn-sm">
                  返回周报列表
                </Link>
              ) : (
                <Button size="sm" variant="secondary" onClick={reload}>
                  重新加载
                </Button>
              )
            }
          />
        </div>
      </div>
    );
  }

  const stats = report.statsSnapshot || {};
  const isLocked = report.status === 'locked';
  const isPending = report.status === 'pending_confirm';
  // 契约：确认后按钮消失而非禁用；后端 capabilities 只看是否有确认行，这里再按本人状态收口
  const canConfirmNow = Boolean(capabilities?.canConfirm) && myConfirmation?.status === 'pending';
  const canObjectNow =
    Boolean(capabilities?.canObject) && ['pending', 'objected'].includes(myConfirmation?.status || '');
  const confirmProgress = report.confirmProgress;
  const progressPercent = confirmProgress.total
    ? Math.round((confirmProgress.confirmed / confirmProgress.total) * 100)
    : 0;
  const currentVersion = data.versions.find((row) => row.isCurrent);
  const isHistory = !report.isCurrent || Boolean(revisionParam && revisionParam !== currentVersion?.revision);
  const overdue =
    report.status === 'pending_confirm' &&
    Boolean(report.confirmDeadlineAt) &&
    new Date(report.confirmDeadlineAt as string).getTime() < Date.now();

  return (
    <div className="page">
      <div className="mb-4 flex items-center justify-between gap-[16px] max-[761px]:flex-col max-[761px]:items-start">
        <Link to="/reports/weekly" className={backLinkClass}>
          <ArrowLeft size={14} /> 返回周报列表
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" disabled={exporting !== null} onClick={() => void exportReport('md')}>
            <Download size={13} /> {exporting === 'md' ? '导出中…' : '导出 MD'}
          </Button>
          <Button size="sm" variant="ghost" disabled={exporting !== null} onClick={() => void exportReport('csv')}>
            <Download size={13} /> {exporting === 'csv' ? '导出中…' : '导出 CSV'}
          </Button>
          {capabilities?.canPublish ? (
            <Button size="sm" disabled={busy} onClick={() => setAction('publish')}>
              <Send size={13} /> 发布并收集确认
            </Button>
          ) : null}
          {capabilities?.canRegenerate ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAction('regenerate')}>
              <RefreshCw size={13} /> 重新生成
            </Button>
          ) : null}
          {isPending && capabilities?.canEditNarrative ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => run(() => api.remindWeeklyReport(report.id), '已提醒未确认责任人')}>
              <Clock3 size={13} /> 催办
            </Button>
          ) : null}
          {capabilities?.canLock ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAction('lock')}>
              <Lock size={13} /> 锁定
            </Button>
          ) : null}
          {capabilities?.canReopen ? (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAction('reopen')}>
              <Unlock size={13} /> 重开
            </Button>
          ) : null}
        </div>
      </div>

      {isHistory ? (
        <div className="mb-[16px] flex flex-wrap items-center gap-[8px] rounded-[12px] border border-[var(--info-100)] bg-[var(--info-50)] px-[14px] py-[10px] text-[11.5px] text-[color:var(--info-700)]">
          <History size={14} />
          正在查看历史版本 v{report.revision}，内容只读；切换到当前版本可继续处理。
          {data.versions.find((row) => row.isCurrent) ? (
            <button
              className="ml-auto text-[11.5px] font-semibold text-[color:var(--info-700)] underline decoration-dotted"
              onClick={() => setRevision(undefined)}
            >
              查看当前版本
            </button>
          ) : null}
        </div>
      ) : null}

      {isLocked ? (
        <div className="mb-[16px] flex flex-wrap items-center gap-[8px] rounded-[12px] border border-[var(--accent-100)] bg-[var(--accent-50)] px-[14px] py-[10px] text-[11.5px] text-[color:var(--accent-800)]">
          <Lock size={14} /> 已落盘：条目、叙事与确认记录均只读；如需修正由负责人重开并重新确认。
        </div>
      ) : null}

      {/*
        迟报补充条：本期条目若来自补交日报，生成时的 snapshot.late 会保留下来。
        这里只提示，不改写任何条目。
      */}
      {data.items.some((item) => item.snapshot && (item.snapshot as { late?: boolean }).late) ? (
        <div className="mb-[16px] flex flex-wrap items-center gap-[8px] rounded-[12px] border border-[var(--warning-100)] bg-[var(--warning-50)] px-[14px] py-[10px] text-[11.5px] text-[color:var(--warning-700)]">
          <CircleAlert size={14} /> 本期包含补交日报产生的条目；如已锁定，补交内容不会写入，可在下一期「上期结转」查看。
        </div>
      ) : null}

      <article className="mb-[18px] overflow-hidden rounded-[18px] border border-[var(--line)] bg-[var(--surface)] shadow-[var(--shadow-card)]">
        <header className="border-b border-[var(--line)] bg-[var(--surface-soft)] px-[24px] py-[22px]">
          <div className="flex flex-wrap items-start justify-between gap-[14px]">
            <div className="min-w-0">
              <div className="mb-[7px] flex flex-wrap items-center gap-[8px]">
                <span className="eyebrow">
                  {periodTypeLabel(report.periodType)}报 · {report.periodKey} · v{report.revision}
                </span>
                <WeeklyStatusBadge status={report.status} overdue={overdue} />
              </div>
              <h1 className="m-0 flex flex-wrap items-baseline gap-[9px] text-[22px] font-[650] leading-[1.25] tracking-[-0.035em] text-[color:var(--ink-950)] [font-family:var(--font-display)]">
                {report.projectName}
                <Link
                  to={`/projects/${report.projectId}`}
                  className="text-[11.5px] font-medium text-[color:var(--accent-700)] no-underline hover:underline"
                >
                  查看项目 <ArrowRight size={12} className="inline" />
                </Link>
              </h1>
              <p className="m-0 mt-[7px] flex flex-wrap items-center gap-x-[14px] gap-y-[4px] text-[11.5px] text-[color:var(--ink-500)]">
                <span>{report.projectCode || '—'}</span>
                <span>{report.department?.name || '未归属部门'}</span>
                <span>{formatDate(report.periodStart, true)} ~ {formatDate(report.periodEnd, true)}</span>
                <span>负责人 {report.projectOwner || '—'}</span>
                <span>截止确认 {report.confirmDeadlineAt ? formatDateTime(report.confirmDeadlineAt) : '—'}</span>
              </p>
            </div>
            <div className="min-w-[220px] rounded-[12px] border border-[var(--line)] bg-[var(--surface)] p-[12px_14px]">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11px] font-semibold text-[color:var(--ink-500)]">责任人确认</span>
                <strong className="text-[16px] font-[650] text-[color:var(--ink-900)] [font-family:var(--font-display)]">
                  {confirmText(confirmProgress)}
                </strong>
              </div>
              <div className="mt-[7px]">
                <ProgressBar value={progressPercent} height={5} tone={progressPercent === 100 ? 'accent' : 'info'} />
              </div>
              <span className="mt-[6px] block text-[11px] text-[color:var(--ink-400)]">
                已确认 {confirmProgress.confirmed} · 待确认 {confirmProgress.pending} · 异议 {confirmProgress.objected}
              </span>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-6 border-b border-[var(--line)] [&>div]:border-r [&>div]:border-[var(--line)] [&>div]:px-[15px] [&>div]:py-[13px] [&>div:last-child]:border-r-0 max-[901px]:grid-cols-3 max-[481px]:grid-cols-2">
          {[
            ['项目进度', stats.progress?.confirmed != null ? `${stats.progress.confirmed}%` : '—', '已确认进度'],
            ['自报进度', stats.progress?.self != null ? `${stats.progress.self}%` : '—', '任务自报'],
            ['任务完成', stats.tasks ? `${stats.tasks.done ?? 0}/${stats.tasks.total ?? 0}` : '—', '本期'],
            ['待验收', stats.acceptance?.pending ?? 0, '条'],
            ['Issue', stats.issues ? `${stats.issues.open ?? 0} / P0P1 ${stats.issues.p0p1 ?? 0}` : '—', '未关闭'],
            ['里程碑', stats.milestones ? `${stats.milestones.achieved ?? 0}/${stats.milestones.total ?? 0}` : '—', '已达成']
          ].map(([label, value, hint]) => (
            <div className="flex flex-col gap-[3px]" key={String(label)}>
              <span className="text-[11px] font-semibold tracking-[0.03em] text-[color:var(--ink-400)]">{label}</span>
              <strong className="text-[17px] font-[650] tracking-[-0.03em] text-[color:var(--ink-950)] [font-family:var(--font-display)]">{value}</strong>
              <span className="text-[11px] text-[color:var(--ink-400)]">{hint}</span>
            </div>
          ))}
        </div>

        <section className="border-b border-[var(--line)] px-[24px] py-[20px]">
          <div className="mb-[12px] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="m-0 text-[16px] font-[650] tracking-[-0.015em] text-[color:var(--ink-950)]">本周叙事</h2>
              <p className="m-0 mt-1 text-[11px] text-[color:var(--ink-400)]">
                自动预填来自项目周状态与健康度；负责人编辑后重生成不覆盖。
              </p>
            </div>
            {capabilities?.canEditNarrative ? (
              narrativeDraft ? (
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setCancelNarrativeOpen(true)}>
                    取消
                  </Button>
                  <Button size="sm" disabled={busy || !narrativeDirty} onClick={saveNarrative}>
                    保存叙事
                  </Button>
                </div>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => setNarrativeDraft({ summary: report.summary || '', nextPlan: report.nextPlan || '', risksNarrative: report.risksNarrative || '' })}>
                  <Pencil size={13} /> 编辑叙事
                </Button>
              )
            ) : null}
          </div>
          <div className="grid grid-cols-3 gap-[14px] max-[901px]:grid-cols-1">
            {[
              ['summary', '本周结论', '本周完成与整体判断'],
              ['nextPlan', '下周计划', '下周优先推进'],
              ['risksNarrative', '风险说明', '需要协同或支持']
            ].map(([field, label, hint]) => (
              <div key={field}>
                <div className="mb-[5px] flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">{label}</span>
                  <span className="text-[11px] text-[color:var(--ink-400)]">
                    {report.narrativeMeta?.[field as 'summary']?.source === 'human' ? '人工' : '预填'}
                  </span>
                </div>
                {narrativeDraft ? (
                  <textarea
                    className="textarea min-h-[92px]"
                    value={narrative[field as 'summary']}
                    onChange={(event) =>
                      setNarrativeDraft({ ...narrative, [field]: event.target.value } as typeof narrative)
                    }
                    placeholder={hint}
                  />
                ) : (
                  <p className="m-0 min-h-[62px] whitespace-pre-line rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[12px] py-[10px] text-[12px] leading-[1.8] text-[color:var(--ink-700)]">
                    {narrative[field as 'summary'] || <span className="text-[color:var(--ink-300)]">未填写</span>}
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>

        <div className="grid grid-cols-[minmax(0,1.55fr)_minmax(280px,0.9fr)] max-[1181px]:grid-cols-1">
          <div>
            {WEEKLY_SECTIONS.map((section) => {
              const rows = itemsBySection.get(section.key) ?? [];
              if (!rows.length) return null;
              return (
                <section className="border-b border-[var(--line)] px-[24px] py-[17px] last:border-b-0" key={section.key}>
                  <div className="mb-[10px] flex items-center gap-[8px]">
                    <SectionIcon section={section.key} />
                    <h3 className="m-0 text-[13px] font-[650] text-[color:var(--ink-900)]">{section.label}</h3>
                    <Badge tone={section.tone}>{rows.length}</Badge>
                    <span className="ml-auto text-[11px] text-[color:var(--ink-400)]">{section.hint}</span>
                  </div>
                  <div className="flex flex-col gap-[7px]">
                    {rows.map((item) => (
                      <div
                        className="rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[12px] py-[9px]"
                        key={item.id}
                      >
                        <div className="flex flex-wrap items-baseline gap-x-[8px] gap-y-[3px]">
                          <strong className="text-[12px] font-semibold text-[color:var(--ink-800)]">{item.title}</strong>
                          <span className="text-[11px] text-[color:var(--ink-400)]">{weeklySourceLabel(item.link?.type)}</span>
                          {item.owner ? <span className="text-[11px] text-[color:var(--ink-500)]">· {item.owner}</span> : null}
                          {item.occurredAt ? <span className="text-[11px] text-[color:var(--ink-400)]">· {formatDate(item.occurredAt)}</span> : null}
                          {item.link ? (
                            <Link
                              to={weeklyItemHref(item.link.type, item.link.id, report.projectId)}
                              className="ml-auto text-[11px] font-semibold text-[color:var(--accent-700)] no-underline hover:underline"
                            >
                              查看来源 <ArrowRight size={11} className="inline" />
                            </Link>
                          ) : null}
                        </div>
                        {item.detail ? (
                          <p className="m-0 mt-[4px] whitespace-pre-line text-[11px] leading-[1.65] text-[color:var(--ink-600)]">
                            {item.detail}
                          </p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </section>
              );
            })}
            {!data.items.length ? (
              <div className="border-b border-[var(--line)] px-[24px] py-[24px]">
                <EmptyState
                  compact
                  icon={CalendarRange}
                  title="本期无数据"
                  description="项目本期没有任务、日报、Issue 或里程碑变化，可补充叙事后发布。"
                />
              </div>
            ) : null}
          </div>

          <aside className="border-l border-[var(--line)] max-[1181px]:border-l-0 max-[1181px]:border-t">
            <section className="border-b border-[var(--line)] px-[20px] py-[16px]">
              <div className="mb-[10px] flex items-center justify-between gap-2">
                <h3 className="m-0 text-[13px] font-[650] text-[color:var(--ink-900)]">确认与异议</h3>
                <span className="text-[11px] text-[color:var(--ink-400)]">{confirmText(confirmProgress)}</span>
              </div>
              {canConfirmNow || canObjectNow ? (
                <div className="mb-[10px] flex flex-wrap gap-2">
                  {canConfirmNow ? (
                    <Button size="sm" onClick={() => setAction('confirm')} disabled={busy}>
                      <CheckCircle2 size={13} /> 确认
                    </Button>
                  ) : null}
                  {canObjectNow ? (
                    <Button size="sm" variant="secondary" onClick={() => setAction('object')} disabled={busy}>
                      <MessageSquareWarning size={13} /> 提异议
                    </Button>
                  ) : null}
                </div>
              ) : myConfirmation?.status === 'confirmed' ? (
                <p className="m-0 mb-[10px] flex items-center gap-[5px] text-[11px] text-[color:var(--accent-700)]">
                  <CheckCircle2 size={12} /> 你已确认本版周报
                </p>
              ) : null}
              <div className="flex flex-col gap-[6px]">
                {data.confirmations.length ? (
                  data.confirmations.map((row) => (
                    <div className="flex items-center gap-[8px] text-[11px]" key={`${row.userId}-${row.userName}`}>
                      <span className="min-w-0 flex-1 truncate text-[color:var(--ink-700)]">{row.userName}</span>
                      <Badge tone={row.status === 'confirmed' ? 'success' : row.status === 'objected' ? 'warning' : 'neutral'}>
                        {row.status === 'confirmed' ? '已确认' : row.status === 'objected' ? '有异议' : '待确认'}
                      </Badge>
                    </div>
                  ))
                ) : (
                  <p className="m-0 text-[11px] text-[color:var(--ink-400)]">尚未生成确认人；发布后按项目任务责任人逐一确认。</p>
                )}
              </div>
            </section>

            <section className="border-b border-[var(--line)] px-[20px] py-[16px]">
              <div className="mb-[10px] flex items-center justify-between gap-2">
                <h3 className="m-0 text-[13px] font-[650] text-[color:var(--ink-900)]">异议</h3>
                {openObjections.length ? <Badge tone="warning">{openObjections.length} 未解决</Badge> : null}
              </div>
              {data.objections.length ? (
                <div className="flex flex-col gap-[12px]">
                  {[
                    { key: 'report', label: '整份异议', rows: data.objections.filter((row) => !row.itemId) },
                    { key: 'item', label: '条目异议', rows: data.objections.filter((row) => row.itemId) }
                  ].map((group) =>
                    group.rows.length ? (
                      <div className="flex flex-col gap-[8px]" key={group.key}>
                        <span className="text-[11px] font-semibold tracking-[0.03em] text-[color:var(--ink-500)]">
                          {group.label} · {group.rows.length}
                        </span>
                        {group.rows.map((objection) => {
                          const item = data.items.find((row) => row.id === objection.itemId);
                          return (
                            <div className="rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-[8px]" key={objection.id}>
                              <div className="flex flex-wrap items-center gap-[6px]">
                                <strong className="text-[11px] text-[color:var(--ink-800)]">{objection.raisedBy}</strong>
                                <Badge tone={objection.status === 'open' ? 'warning' : objection.status === 'rejected' ? 'danger' : 'success'}>
                                  {objection.status === 'open' ? '待处理' : objection.status === 'rejected' ? '已驳回' : '已解决'}
                                </Badge>
                                <span className="ml-auto text-[11px] text-[color:var(--ink-400)]">{formatDateTime(objection.createdAt)}</span>
                              </div>
                              {item ? <p className="m-0 mt-[3px] text-[11px] text-[color:var(--ink-500)]">条目：{item.title}</p> : null}
                              <p className="m-0 mt-[4px] whitespace-pre-line text-[11px] leading-[1.65] text-[color:var(--ink-700)]">{objection.reason}</p>
                              {objection.resolution ? (
                                <p className="m-0 mt-[4px] text-[11px] leading-[1.6] text-[color:var(--ink-500)]">
                                  处理：{objection.resolution}
                                </p>
                              ) : null}
                              {objection.status === 'open' && capabilities?.canEditNarrative ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="mt-[6px]"
                                  onClick={() => {
                                    setResolveTarget(objection);
                                    setResolveStatus('accepted');
                                    setResolution('');
                                    setAction('resolve');
                                  }}
                                >
                                  处理异议
                                </Button>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ) : null
                  )}
                </div>
              ) : (
                <p className="m-0 text-[11px] text-[color:var(--ink-400)]">暂无异议。</p>
              )}
            </section>

            <section className="px-[20px] py-[16px]">
              <h3 className="m-0 mb-[9px] text-[13px] font-[650] text-[color:var(--ink-900)]">版本历史</h3>
              <div className="flex flex-col gap-[5px]">
                {data.versions.map((version) => (
                  <button
                    key={version.id}
                    className={`flex items-center gap-2 rounded-[7px] border px-[8px] py-[6px] text-left text-[11px] ${
                      version.revision === report.revision
                        ? 'border-[var(--accent-200)] bg-[var(--accent-50)] text-[color:var(--accent-800)]'
                        : 'border-[var(--line)] bg-[var(--surface)] text-[color:var(--ink-600)] hover:bg-[var(--surface-soft)]'
                    }`}
                    onClick={() => setRevision(version.isCurrent ? undefined : version.revision)}
                  >
                    <span className="font-semibold">v{version.revision}</span>
                    <span>{WEEKLY_STATUS_META[version.status]?.label || version.status}</span>
                    <span className="ml-auto text-[11px] text-[color:var(--ink-400)]">{version.isCurrent ? '当前' : formatDateTime(version.createdAt)}</span>
                  </button>
                ))}
              </div>
              <div className="mt-[10px] flex flex-col gap-[4px] text-[11px] text-[color:var(--ink-400)]">
                <span>生成：{generatedByLabel(report.generatedBy)} · {report.generatedAt ? formatDateTime(report.generatedAt) : '—'}</span>
                {report.lockedAt ? <span>锁定：{formatDateTime(report.lockedAt)}</span> : null}
                {report.reopenedAt ? <span>重开：{formatDateTime(report.reopenedAt)} · {report.reopenReason}</span> : null}
              </div>
            </section>
          </aside>
        </div>
      </article>

      <ConfirmDialog
        open={action === 'publish'}
        onClose={closeAction}
        onConfirm={() =>
          run(() => api.publishWeeklyReport(report.id, report.revision), '周报已发布，等待责任人确认')
        }
        title={`发布「${report.projectName} ${report.periodKey}」周报并收集确认？`}
        description="发布后进入待确认状态，按项目任务责任人逐一收集确认；发布动作会通知全部确认人，请先核对条目与叙事。"
        confirmText="发布并收集确认"
        loading={busy}
      />

      <ConfirmDialog
        open={action === 'lock'}
        onClose={closeAction}
        onConfirm={() => run(() => api.lockWeeklyReport(report.id, report.revision), '周报已锁定并落盘')}
        title={`锁定「${report.projectName} ${report.periodKey}」周报？`}
        description="锁定后条目、叙事与确认记录全部只读；如需修正必须重开并重新确认。"
        confirmText="锁定周报"
        loading={busy}
      />

      <ConfirmDialog
        open={cancelNarrativeOpen}
        onClose={() => setCancelNarrativeOpen(false)}
        onConfirm={() => {
          setCancelNarrativeOpen(false);
          setNarrativeDraft(null);
        }}
        title="放弃未保存的叙事修改？"
        description="取消后本次编辑内容不会保存，已保存的内容不受影响。"
        confirmText="放弃修改"
      />

      <Modal
        open={action === 'confirm'}
        onClose={closeAction}
        title="确认本版周报"
        subtitle="确认是事实核对，不是审批；确认后按钮消失，如需修改请提异议。"
        width={520}
        footer={
          <>
            <Button variant="ghost" onClick={closeAction} disabled={busy}>取消</Button>
            <Button disabled={busy} onClick={() => void confirmNow()}>
              确认周报
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-[7px]">
          <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">备注（可选）</span>
          <textarea
            className="textarea min-h-[84px]"
            value={confirmNote}
            onChange={(event) => setConfirmNote(event.target.value)}
            placeholder="例如：已核对本周交付与延期项"
            maxLength={200}
          />
        </label>
      </Modal>

      <Modal
        open={action === 'object'}
        onClose={closeAction}
        title="提交周报异议"
        subtitle="异议不阻断整份周报，但会阻断确认完成；负责人处理后你需要重新确认。"
        width={560}
        footer={
          <>
            <Button variant="ghost" onClick={closeAction} disabled={busy}>取消</Button>
            <Button
              variant="danger"
              disabled={busy || reason.trim().length < 5}
              onClick={() =>
                run(
                  () =>
                    api.objectWeeklyReport(report.id, {
                      revision: report.revision,
                      itemId: objectItemId ? Number(objectItemId) : null,
                      reason: reason.trim()
                    }),
                  '异议已提交，已通知负责人'
                )
              }
            >
              提交异议
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-[15px]">
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">针对条目（可选）</span>
            <select className="input" value={objectItemId} onChange={(event) => setObjectItemId(event.target.value)}>
              <option value="">整份周报</option>
              {WEEKLY_SECTIONS.flatMap((section) =>
                (itemsBySection.get(section.key) ?? []).map((item) => (
                  <option value={item.id} key={item.id}>
                    {section.label} · {item.title}
                  </option>
                ))
              )}
            </select>
          </label>
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">
              异议原因 <em className="not-italic text-[color:var(--danger-600)]">*</em>
            </span>
            <textarea
              className="textarea min-h-[100px]"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="请写清事实差异，5–500 字，例如：「接口联调」实际未完成，验收记录缺失"
              maxLength={500}
            />
            <span className="text-[11px] text-[color:var(--ink-400)]">
              {reason.trim().length}/500，至少 5 字
            </span>
          </label>
        </div>
      </Modal>

      <Modal
        open={action === 'regenerate'}
        onClose={closeAction}
        title="重新生成周报？"
        subtitle="将按最新源数据生成新版本，人工叙事保留；责任人确认全部重置。"
        width={520}
        footer={
          <>
            <Button variant="ghost" onClick={closeAction} disabled={busy}>取消</Button>
            <Button
              disabled={busy || reason.trim().length < 5}
              onClick={() =>
                run(
                  () => api.regenerateWeeklyReport(report.id, { reason: reason.trim(), expectedRevision: report.revision }),
                  '已生成新版本，责任人确认已重置'
                )
              }
            >
              重新生成
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-[7px]">
          <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">原因（5–300 字）</span>
          <textarea
            className="textarea min-h-[90px]"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：补交了上一期日报，需要纳入本周汇总"
            maxLength={300}
          />
        </label>
      </Modal>

      <Modal
        open={action === 'reopen'}
        onClose={closeAction}
        title="重开这份周报？"
        subtitle="重开会新建 revision，确认全部重置；旧版本保留为历史只读。"
        width={560}
        footer={
          <>
            <Button variant="ghost" onClick={closeAction} disabled={busy}>取消</Button>
            <Button
              variant="danger"
              disabled={busy || reason.trim().length < 5}
              onClick={() =>
                run(
                  () =>
                    api.reopenWeeklyReport(report.id, {
                      reason: reason.trim(),
                      regenerate: regenerateOnReopen
                    }),
                  '周报已重开，等待责任人重新确认'
                )
              }
            >
              重开周报
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-[15px]">
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">重开原因（5–300 字）</span>
            <textarea
              className="textarea min-h-[90px]"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="例如：延期条目状态有误，需要按最新数据修正"
              maxLength={300}
            />
          </label>
          <label className="flex items-center gap-[8px] text-[11.5px] text-[color:var(--ink-700)]">
            <input
              type="checkbox"
              checked={regenerateOnReopen}
              onChange={(event) => setRegenerateOnReopen(event.target.checked)}
            />
            同时按最新源数据重生成条目（不勾选则保留原条目）
          </label>
        </div>
      </Modal>

      <Modal
        open={action === 'resolve' && Boolean(resolveTarget)}
        onClose={closeAction}
        title="处理周报异议"
        subtitle={resolveTarget ? `${resolveTarget.raisedBy}：${resolveTarget.reason}` : ''}
        width={560}
        footer={
          <>
            <Button variant="ghost" onClick={closeAction} disabled={busy}>取消</Button>
            <Button
              variant={resolveStatus === 'rejected' ? 'danger' : 'primary'}
              disabled={busy || resolution.trim().length < 5}
              onClick={() => {
                if (!resolveTarget) return;
                void run(
                  () =>
                    api.resolveWeeklyObjection(report.id, resolveTarget.id, {
                      status: resolveStatus,
                      resolution: resolution.trim()
                    }),
                  resolveStatus === 'accepted' ? '异议已接受，请通知异议人重新确认' : '异议已驳回，异议人仍需重新确认'
                );
              }}
            >
              {resolveStatus === 'accepted' ? '接受并处理' : '驳回并说明'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-[15px]">
          <div className="flex flex-wrap gap-2">
            {[
              ['accepted', '接受：修正叙事或重生成'],
              ['rejected', '驳回：说明事实依据']
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={`rounded-[8px] border px-[11px] py-[7px] text-[11.5px] font-semibold ${
                  resolveStatus === value
                    ? 'border-[var(--accent-500)] bg-[var(--accent-50)] text-[color:var(--accent-800)]'
                    : 'border-[var(--line)] bg-[var(--surface)] text-[color:var(--ink-600)]'
                }`}
                onClick={() => setResolveStatus(value as 'accepted' | 'rejected')}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-[7px]">
            <span className="text-[11.5px] font-semibold text-[color:var(--ink-700)]">处理说明（5–500 字）</span>
            <textarea
              className="textarea min-h-[100px]"
              value={resolution}
              onChange={(event) => setResolution(event.target.value)}
              placeholder="写清已核对的事实、修正动作或驳回依据"
              maxLength={500}
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}
