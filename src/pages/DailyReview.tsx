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
import './stage2.css';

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
  if (tone === 'danger') return 's2-tag s2-tag-danger';
  if (tone === 'warning') return 's2-tag s2-tag-warning';
  if (tone === 'info') return 's2-tag s2-tag-info';
  return 's2-tag s2-tag-neutral';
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
    can('daily:viewAll') ||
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
      toast(
        action === 'through'
          ? `已通过 ${ids.length} 条`
          : action === 'comment'
            ? `已评论 ${ids.length} 条`
            : `已要求修改 ${ids.length} 条，日报退回草稿`
      );
      setDialog(null);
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

  const normalItems = (group: ReviewBoardGroup) => group.items.filter((item) => !item.isAnomaly);

  /** 与读接口一致：项目负责人或拥有团队日报查看权限的人才能提交审阅结论。 */
  const canReview = (projectOwner?: string | null) =>
    actor ? projectOwner === actor.name || can('daily:viewAll') : false;

  const renderItem = (item: ReviewBoardItem) => {
    const pending = isPending(item);
    const reviewable = pending && canReview(item.projectOwner);
    const anomalies = [...item.anomalies].sort(
      (a, b) => ANOMALY_ORDER.indexOf(a.code) - ANOMALY_ORDER.indexOf(b.code)
    );
    return (
      <div className={`s2-item ${item.isAnomaly ? 'is-anomaly' : ''}`} key={item.id}>
        <div className="s2-item-check">
          {pending && (
            <Checkbox
              checked={selected.includes(item.id)}
              onCheckedChange={() => toggleSelect(item.id)}
              aria-label={`选择 ${item.taskTitle || '条目'}`}
              disabled={!reviewable}
            />
          )}
        </div>
        <div className="s2-item-main">
          <div className="s2-item-title">
            <span>{item.taskTitle || '项目级工作'}</span>
            <span className="is-muted">· {item.author}</span>
            {item.report && <Badge tone="neutral">日报 #{item.report.id}</Badge>}
            {item.entryStatus === 'blocked' && <Badge tone="danger">阻塞</Badge>}
          </div>
          <div className="s2-item-meta">
            <span>工时 {item.hours}h</span>
            <span>
              进度 {item.progressBefore}% → {item.progressAfter}%
            </span>
            <span>
              剩余 {item.remainingBefore ?? '—'}h → {item.remainingAfter ?? '—'}h
            </span>
            {item.taskBac ? <span>BAC {item.taskBac}h</span> : null}
          </div>
          {item.note && <div className="s2-item-note">{item.note}</div>}
          {item.remainingIncreaseReason && (
            <div className="s2-note">剩余上调原因：{item.remainingIncreaseReason}</div>
          )}
          {anomalies.length > 0 && (
            <div className="s2-anomaly-tags">
              {anomalies.map((anomaly) => (
                <span className={anomalyClass(anomaly.tone)} key={anomaly.code}>
                  {anomaly.label}
                </span>
              ))}
            </div>
          )}
          {item.evidence && item.evidence.length > 0 && (
            <div className="s2-item-meta">
              {item.evidence.map((evidence, index) => (
                <a key={evidence.id ?? index} href={evidence.url} target="_blank" rel="noreferrer">
                  证据 {index + 1}
                </a>
              ))}
            </div>
          )}
        </div>
        <div className="s2-item-actions">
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
            <span className="s2-item-result">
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
      Boolean(actor) && (can('daily:viewAll') || group.items.some((item) => item.projectOwner === actor?.name));
    return (
      <section className="panel s2-review-project" key={group.projectId}>
        <div className="s2-review-head">
          <span className="s2-code">{group.projectCode}</span>
          <h3>{group.projectName}</h3>
          <div className="s2-counts">
            <span className={`s2-count-pill ${group.anomalyCount ? 'is-danger' : ''}`}>
              异常 {group.anomalyCount}
            </span>
            <span className={`s2-count-pill ${group.pendingCount ? 'is-warning' : ''}`}>
              待审 {group.pendingCount}
            </span>
            <span className="s2-count-pill">条目 {group.items.length}</span>
            <span className="s2-count-pill">
              日报 {group.reports.length} 份 / {group.reports.reduce((sum, report) => sum + Number(report.totalHours || 0), 0)}h
            </span>
          </div>
        </div>

        {group.items.filter((item) => item.isAnomaly).map(renderItem)}

        {pendingNormal.length > 0 && (
          <div className="s2-review-tools">
            <button
              className="btn btn-ghost btn-sm"
              onClick={() =>
                setExpanded((prev) => ({ ...prev, [group.projectId]: !prev[group.projectId] }))
              }
            >
              {expandedGroup ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              {expandedGroup ? '收起正常条目' : `展开正常条目（${pendingNormal.length} 条待审）`}
            </button>
            <span className="s2-spacer" />
            {reviewGroup && (
              <button
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => decide([...pendingNormal.map((item) => item.id)], 'through')}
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
              <div className="s2-review-tools">
                {reviewGroup && (
                  <>
                    <label>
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
                    <span className="s2-spacer" />
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={busy || groupSelected.length === 0}
                      onClick={() => decide(groupSelected, 'through')}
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
          <div className="s2-sub-block">
            {group.tempTasks.length > 0 && (
              <>
                <h4>待审核临时任务（{group.tempTasks.length}）</h4>
                {group.tempTasks.map((task) => (
                  <div className="s2-sub-row" key={task.id}>
                    <span className="s2-tag s2-tag-info">临时任务</span>
                    <span className="s2-grow">
                      {task.title} · {task.assignee} · 估算 {task.estimateHours}h
                    </span>
                    <span className="s2-tag s2-tag-neutral">等待 {task.waitingWorkdays ?? 0} 个工作日</span>
                  </div>
                ))}
              </>
            )}
            {group.nonProject.length > 0 && (
              <>
                <h4>计划外工作（{group.nonProject.length}）</h4>
                {group.nonProject.map((entry) => (
                  <div className="s2-sub-row" key={entry.id}>
                    <span className="s2-tag s2-tag-warning">计划外</span>
                    <span className="s2-grow">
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

      <div className="s2-toolbar">
        <label className="s2-field">
          <span>审阅日期</span>
          <input
            className="s2-input"
            type="date"
            value={date}
            onChange={(event) => {
              setDate(event.target.value);
              setSelected([]);
            }}
          />
        </label>
        <label className="s2-field">
          <span>项目</span>
          <select
            className="s2-select"
            value={projectId}
            onChange={(event) => {
              setProjectId(event.target.value);
              setSelected([]);
            }}
          >
            <option value="">全部项目</option>
            {(projectData?.projects ?? []).map((project) => (
              <option value={project.id} key={project.id}>
                {project.code} {project.name}
              </option>
            ))}
          </select>
        </label>
        <span className="s2-spacer" />
        {summary && (
          <div className="s2-counts">
            <span className="s2-count-pill">项目 {summary.projects}</span>
            <span className="s2-count-pill">条目 {summary.items}</span>
            <span className="s2-count-pill is-danger">异常 {summary.anomalies}</span>
            <span className="s2-count-pill is-warning">待审 {summary.pending}</span>
            <span className="s2-count-pill">已选 {selected.length}</span>
          </div>
        )}
        {canReviewAny && (
          <button
            className="btn btn-ghost btn-sm"
            disabled={busy || selected.length === 0}
            onClick={() => decide(selected, 'through')}
          >
            批量通过选中
          </button>
        )}
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在汇总当日日报…" />
        </div>
      ) : error || !data ? (
        <ErrorBlock message={error || '暂无数据'} onRetry={reload} />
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
          className="s2-textarea"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          placeholder={dialog?.action === 'request_change' ? '说明需要修改的内容（必填）' : '填写审阅意见'}
        />
      </Modal>
    </div>
  );
}
