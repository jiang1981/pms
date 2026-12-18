import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, ChevronRight, ClipboardCheck, MessageSquare, RotateCcw } from 'lucide-react';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, Modal, PageHeader, Spinner } from '../components/ui';
import { Checkbox } from '../components/ui/checkbox';
import { useToast } from '../components/Toast';
import { useApi } from '../hooks/useApi';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDate, toDateInput, todayLabel } from '../lib/format';
import type { ReviewAction, ReviewBoardGroup, ReviewBoardItem } from '../lib/types';
import { Select } from '../components/ui/select';

const toolbarClass = 'mb-4 flex flex-wrap items-center gap-[10px]';
const fieldClass = 'flex flex-col gap-[4px]';
const fieldLabelClass = 'text-[length:var(--text-meta)] font-medium text-[color:var(--ink-500)]';
const selectTriggerClass = 'h-[34px]! rounded-[8px]! pl-[10px]! text-[12px]!';
const spacerClass = 'flex-1';
const countsClass = 'ml-auto flex flex-wrap gap-[6px]';
const countPillClass =
  'rounded-[999px] bg-[var(--surface-muted)] px-[8px] py-[3px] text-[length:var(--text-meta)] text-[color:var(--ink-600)]';
const countPillDangerClass = 'bg-[var(--danger-50)]! text-[color:var(--danger-700)]!';
const countPillWarningClass = 'bg-[var(--warning-50)]! text-[color:var(--warning-700)]!';
const tagClass = 'rounded-[5px] px-[7px] py-[2px] text-[length:var(--text-meta)] font-semibold';
const tagToneClass: Record<string, string> = {
  danger: 'bg-[var(--danger-50)] text-[color:var(--danger-700)]',
  warning: 'bg-[var(--warning-50)] text-[color:var(--warning-700)]',
  info: 'bg-[var(--info-50)] text-[color:var(--info-700)]',
  neutral: 'bg-[var(--surface-muted)] text-[color:var(--ink-600)]'
};
const noteClass =
  'mt-2 rounded-r-[7px] border-l-2 border-[var(--line-strong)] bg-[var(--surface-soft)] px-[10px] py-[7px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-600)]';
const itemClass =
  'grid grid-cols-[26px_minmax(0,1fr)_auto] gap-[10px] border-b border-[var(--line-soft)] px-[18px] py-3 last:border-b-0 max-[761px]:grid-cols-[24px_minmax(0,1fr)]';
const itemAnomalyClass = 'bg-[linear-gradient(90deg,var(--danger-50),transparent_68%)]';
const itemActionsClass =
  'flex max-w-[190px] flex-wrap items-start justify-end gap-[6px] max-[761px]:col-start-2 max-[761px]:max-w-none max-[761px]:justify-start';
const itemTitleClass =
  'flex flex-wrap items-center gap-[6px] text-[12px] font-semibold text-[color:var(--ink-900)]';
const itemMetaClass =
  'mt-1 flex flex-wrap gap-[10px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const reviewHeadClass =
  'flex items-center gap-[10px] border-b border-[var(--line-soft)] bg-[var(--surface-soft)] px-[18px] py-[14px]';
const reviewToolsClass =
  'flex items-center gap-2 border-b border-[var(--line-soft)] px-[18px] py-[10px]';
const reviewToolsLabelClass =
  'inline-flex cursor-pointer items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]';
const subBlockClass =
  'border-x-0 border-b-0 border-t border-dashed border-[var(--line)] bg-[var(--surface-soft)] px-[18px] pb-[14px] pt-[10px]';
const subRowClass =
  'flex flex-wrap items-center gap-2 py-[5px] text-[12px] text-[color:var(--ink-700)]';
const subTitleClass =
  'mb-2 text-[length:var(--text-meta)] font-[650] tracking-[0.02em] text-[color:var(--ink-600)]';
const subGrowClass = 'min-w-[160px] flex-1';

const ANOMALY_ORDER = [
  'blocked',
  'stalled_series',
  'progress_jump',
  'remaining_increase',
  'long_hours',
  'stalled',
  'unplanned',
  'temp_task'
];

function anomalyClass(tone: string) {
  return `${tagClass} ${tagToneClass[tone] || tagToneClass.neutral}`;
}

function resultLabel(result: string) {
  if (result === 'approved') return '已通过';
  if (result === 'commented') return '已评论';
  if (result === 'returned') return '已要求修改';
  return '';
}

function isPending(item: ReviewBoardItem) {
  return !item.reviewResult || item.reviewResult === 'pending';
}

export default function DailyReview() {
  const { toast } = useToast();
  const { actor, can } = useSession();
  const [searchParams] = useSearchParams();
  const [date, setDate] = useState(searchParams.get('date') || toDateInput(new Date()));
  const [projectId, setProjectId] = useState(searchParams.get('projectId') || '');
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const [selected, setSelected] = useState<number[]>([]);
  const [dialog, setDialog] = useState<{ ids: number[]; action: ReviewAction } | null>(null);
  const [confirmBatch, setConfirmBatch] = useState<{ ids: number[]; scope: string } | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  const { data, loading, error, reload } = useApi(
    () => api.getReviewBoard({ date, projectId: projectId || undefined }),
    [date, projectId]
  );
  const { data: projectData } = useApi(() => api.getProjects(), []);

  const summary = data?.summary;
  const groups = useMemo(() => data?.groups ?? [], [data]);
  const canReviewAny =
    can('project:task') ||
    (Boolean(actor) && groups.some((group) => group.items.some((item) => item.projectOwner === actor?.name)));

  const decide = async (ids: number[], action: ReviewAction, text?: string) => {
    if (!ids.length) {
      toast('请先选择条目', 'error');
      return;
    }
    if (action === 'request_change' && !String(text || '').trim()) {
      toast('要求修改需要填写说明', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.decideReviewItems({ itemIds: ids, action, comment: text });
      const remaining = Math.max(0, (summary?.pending ?? ids.length) - ids.length);
      toast(
        action === 'through'
          ? `已通过 ${ids.length} 条，剩余 ${remaining} 条待审`
          : action === 'comment'
            ? `已评论 ${ids.length} 条`
            : `已要求修改 ${ids.length} 条，日报退回草稿`
      );
      setDialog(null);
      setConfirmBatch(null);
      setComment('');
      setSelected([]);
      reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleSelect = (id: number) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  /** 单条通过直接生效；两条及以上先确认，避免一次误点批量通过整批日报 */
  const requestThrough = (ids: number[], scope: string) => {
    if (!ids.length) {
      toast('请先选择条目', 'error');
      return;
    }
    if (ids.length === 1) {
      void decide(ids, 'through');
      return;
    }
    setConfirmBatch({ ids, scope });
  };

  const normalItems = (group: ReviewBoardGroup) => group.items.filter((item) => !item.isAnomaly);

  /** 与决策接口一致：项目负责人或持有 project:task 的人才能提交审阅结论（S3.5/I8）。 */
  const canReview = (projectOwner?: string | null) =>
    actor ? projectOwner === actor.name || can('project:task') : false;

  const renderItem = (item: ReviewBoardItem) => {
    const pending = isPending(item);
    const reviewable = pending && canReview(item.projectOwner);
    const anomalies = [...item.anomalies].sort(
      (a, b) => ANOMALY_ORDER.indexOf(a.code) - ANOMALY_ORDER.indexOf(b.code)
    );
    return (
      <div className={`${itemClass} ${item.isAnomaly ? itemAnomalyClass : ''}`} key={item.id}>
        <div className="pt-[2px]">
          {pending && (
            <Checkbox
              checked={selected.includes(item.id)}
              onCheckedChange={() => toggleSelect(item.id)}
              aria-label={`选择 ${item.taskTitle || '条目'}`}
              disabled={!reviewable}
            />
          )}
        </div>
        <div className="min-w-0">
          <div className={itemTitleClass}>
            <span>{item.taskTitle || '项目级工作'}</span>
            <span className="font-medium text-[color:var(--ink-500)]">· {item.author}</span>
            {item.report && <Badge tone="neutral">日报 #{item.report.id}</Badge>}
            {item.entryStatus === 'blocked' && <Badge tone="danger">阻塞</Badge>}
          </div>
          <div className={itemMetaClass}>
            <span>工时 {item.hours}h</span>
            <span>
              进度 {item.progressBefore}% → {item.progressAfter}%
            </span>
            <span>
              剩余 {item.remainingBefore ?? '—'}h → {item.remainingAfter ?? '—'}h
            </span>
            {item.taskBac ? <span>BAC {item.taskBac}h</span> : null}
          </div>
          {item.note && (
            <div className="mt-[6px] whitespace-pre-wrap text-[12px] leading-[1.65] text-[color:var(--ink-700)]">
              {item.note}
            </div>
          )}
          {item.remainingIncreaseReason && (
            <div className={noteClass}>剩余上调原因：{item.remainingIncreaseReason}</div>
          )}
          {anomalies.length > 0 && (
            <div className="mt-[6px] flex flex-wrap gap-[5px]">
              {anomalies.map((anomaly) => (
                <span className={anomalyClass(anomaly.tone)} key={anomaly.code}>
                  {anomaly.label}
                </span>
              ))}
            </div>
          )}
          {item.evidence && item.evidence.length > 0 && (
            <div className={itemMetaClass}>
              {item.evidence.map((evidence, index) => (
                <a key={evidence.id ?? index} href={evidence.url} target="_blank" rel="noreferrer">
                  证据 {index + 1}
                </a>
              ))}
            </div>
          )}
        </div>
        <div className={itemActionsClass}>
          {pending ? (
            reviewable ? (
              <>
                <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => decide([item.id], 'through')}>
                  <Check size={13} />
                  通过
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setComment('');
                    setDialog({ ids: [item.id], action: 'comment' });
                  }}
                >
                  <MessageSquare size={13} />
                  评论
                </button>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => {
                    setComment('');
                    setDialog({ ids: [item.id], action: 'request_change' });
                  }}
                >
                  <RotateCcw size={13} />
                  要求修改
                </button>
              </>
            ) : null
          ) : (
            <span className="self-center whitespace-nowrap text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
              {resultLabel(item.reviewResult)} · {item.reviewedBy || '—'}
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderGroup = (group: ReviewBoardGroup) => {
    const pendingNormal = normalItems(group).filter(isPending);
    const expandedGroup = Boolean(expanded[group.projectId]);
    const groupSelected = pendingNormal.filter((item) => selected.includes(item.id)).map((item) => item.id);
    const reviewGroup =
      Boolean(actor) && (can('project:task') || group.items.some((item) => item.projectOwner === actor?.name));
    return (
      <section className="panel mb-[14px] overflow-hidden" key={group.projectId}>
        <div className={reviewHeadClass}>
          <span className="tracking-[0.02em] text-[length:var(--text-meta)] text-[color:var(--ink-400)] [font-family:var(--font-display)]">
            {group.projectCode}
          </span>
          <h3 className="text-[12.5px] font-[650] text-[color:var(--ink-900)]">{group.projectName}</h3>
          <div className={countsClass}>
            <span className={`${countPillClass} ${group.anomalyCount ? countPillDangerClass : ''}`}>
              异常 {group.anomalyCount}
            </span>
            <span className={`${countPillClass} ${group.pendingCount ? countPillWarningClass : ''}`}>
              待审 {group.pendingCount}
            </span>
            <span className={countPillClass}>条目 {group.items.length}</span>
            <span className={countPillClass}>
              日报 {group.reports.length} 份 / {group.reports.reduce((sum, report) => sum + Number(report.totalHours || 0), 0)}h
            </span>
          </div>
        </div>

        {group.items.filter((item) => item.isAnomaly).map(renderItem)}

        {pendingNormal.length > 0 && (
          <div className={reviewToolsClass}>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() =>
                setExpanded((prev) => ({ ...prev, [group.projectId]: !prev[group.projectId] }))
              }
            >
              {expandedGroup ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {expandedGroup ? '收起正常条目' : `展开正常条目（${pendingNormal.length} 条待审）`}
            </button>
            <span className={spacerClass} />
            {reviewGroup && (
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => requestThrough(pendingNormal.map((item) => item.id), `${group.projectName} 正常条目`)}
              >
                <ClipboardCheck size={13} />
                正常条目全部通过
              </button>
            )}
          </div>
        )}

        {expandedGroup && (
          <>
            {normalItems(group).length > 0 && (
              <div className={reviewToolsClass}>
                {reviewGroup && (
                  <>
                    <label className={reviewToolsLabelClass}>
                      <Checkbox
                        checked={groupSelected.length === pendingNormal.length && pendingNormal.length > 0}
                        onCheckedChange={() =>
                          setSelected((prev) =>
                            groupSelected.length === pendingNormal.length
                              ? prev.filter((id) => !groupSelected.includes(id))
                              : [...new Set([...prev, ...pendingNormal.map((item) => item.id)])]
                          )
                        }
                      />
                      选中本组 {pendingNormal.length} 条
                    </label>
                    <span className={spacerClass} />
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={busy || groupSelected.length === 0}
                      onClick={() => requestThrough(groupSelected, `${group.projectName} 已选条目`)}
                    >
                      批量通过选中（{groupSelected.length}）
                    </button>
                  </>
                )}
              </div>
            )}
            {normalItems(group).map(renderItem)}
          </>
        )}

        {(group.nonProject.length > 0 || group.tempTasks.length > 0) && (
          <div className={subBlockClass}>
            {group.tempTasks.length > 0 && (
              <>
                <h4 className={subTitleClass}>待审核临时任务（{group.tempTasks.length}）</h4>
                {group.tempTasks.map((task) => (
                  <div className={subRowClass} key={task.id}>
                    <span className={`${tagClass} ${tagToneClass.info}`}>临时任务</span>
                    <span className={subGrowClass}>
                      {task.title} · {task.assignee} · 估算 {task.estimateHours}h
                    </span>
                    <span className={`${tagClass} ${tagToneClass.neutral}`}>等待 {task.waitingWorkdays ?? 0} 个工作日</span>
                  </div>
                ))}
              </>
            )}
            {group.nonProject.length > 0 && (
              <>
                <h4 className={subTitleClass}>计划外工作（{group.nonProject.length}）</h4>
                {group.nonProject.map((entry) => (
                  <div className={subRowClass} key={entry.id}>
                    <span className={`${tagClass} ${tagToneClass.warning}`}>计划外</span>
                    <span className={subGrowClass}>
                      {entry.note} · {entry.hours}h
                    </span>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow={todayLabel()}
        title="日报审阅"
        description="按项目汇总当日已提交日报，异常条目默认展开；正常条目折叠后可批量通过。"
        actions={
          <button className="btn btn-secondary" onClick={reload}>
            <ClipboardCheck size={15} />
            刷新
          </button>
        }
      />

      <div className={toolbarClass}>
        <label className={fieldClass}>
          <span className={fieldLabelClass}>审阅日期</span>
          <input
            type="date"
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
              setSelected([]);
            }}
          />
        </label>
        <label className={fieldClass}>
          <span className={fieldLabelClass}>项目</span>
          <Select
            value={projectId}
            options={[
              { value: '', label: '全部项目' },
              ...(projectData?.projects ?? []).map((project) => ({
                value: String(project.id),
                label: `${project.code} ${project.name}`
              }))
            ]}
            onChange={(value) => {
              setProjectId(value);
              setSelected([]);
            }}
            ariaLabel="按项目筛选"
            triggerClassName={selectTriggerClass}
          />
        </label>
        <span className={spacerClass} />
        {summary && (
          <div className={countsClass}>
            <span className={countPillClass}>项目 {summary.projects}</span>
            <span className={countPillClass}>条目 {summary.items}</span>
            <span className={`${countPillClass} ${countPillDangerClass}`}>异常 {summary.anomalies}</span>
            <span className={`${countPillClass} ${countPillWarningClass}`}>待审 {summary.pending}</span>
            <span className={countPillClass}>已选 {selected.length}</span>
          </div>
        )}
        {canReviewAny && (
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || selected.length === 0}
            onClick={() => requestThrough(selected, '跨项目已选条目')}
          >
            批量通过选中
          </button>
        )}
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在汇总当日日报…" />
        </div>
      ) : error ? (
        <ErrorBlock message={error} onRetry={reload} />
      ) : groups.length === 0 ? (
        <div className="panel">
          <EmptyState
            title={`${formatDate(date)} 没有待审阅日报`}
            description="只汇总已提交或已审阅的日报，草稿不会进入审阅队列。"
            tone="accent"
          />
        </div>
      ) : (
        groups.map(renderGroup)
      )}

      <Modal
        open={Boolean(dialog)}
        onClose={() => setDialog(null)}
        title={dialog?.action === 'request_change' ? '要求修改' : '添加评论'}
        subtitle={
          dialog?.action === 'request_change'
            ? '填写修改要求后会通知填报人，日报退回草稿重新编辑。'
            : '评论只记录审阅意见，不改变条目结论。'
        }
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setDialog(null)} disabled={busy}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => dialog && decide(dialog.ids, dialog.action, comment)}
            >
              {busy && <Spinner size={14} />}
              确认
            </button>
          </>
        }
      >
        <textarea
          className="min-h-[68px] resize-y rounded-[8px]! px-[10px] py-[8px]! text-[12px]! leading-[1.6]"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          placeholder={dialog?.action === 'request_change' ? '说明需要修改的内容（必填）' : '填写审阅意见'}
        />
      </Modal>

      <Modal
        open={Boolean(confirmBatch)}
        onClose={() => {
          if (!busy) setConfirmBatch(null);
        }}
        title="确认批量通过"
        subtitle="批量结论提交后立即生效并通知填报人。"
        width={480}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setConfirmBatch(null)} disabled={busy}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => confirmBatch && decide(confirmBatch.ids, 'through')}
            >
              {busy && <Spinner size={14} />}
              确认通过 {confirmBatch?.ids.length ?? 0} 条
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-2 text-[12px] leading-[1.7] text-[color:var(--ink-700)]">
          <p className="m-0">
            范围：{confirmBatch?.scope}，共 <strong>{confirmBatch?.ids.length ?? 0}</strong> 条。
          </p>
          <p className="m-0">
            异常条目不会被这组操作选中；如果尚未逐条核对，建议先用「展开正常条目」检查再提交。
          </p>
        </div>
      </Modal>
    </div>
  );
}
