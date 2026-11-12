import { useState } from 'react';
import { AlertTriangle, Check, FileCheck2, Paperclip, RotateCcw } from 'lucide-react';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, Modal, PageHeader, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { useApi } from '../hooks/useApi';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDate, formatDateTime, todayLabel } from '../lib/format';
import type { TaskAcceptance } from '../lib/types';
import { Select } from '../components/ui/select';

const toolbarClass = 'mb-4 flex flex-wrap items-center gap-[10px]';
const fieldClass = 'flex flex-col gap-[4px]';
const fieldLabelClass = 'text-[10px] font-medium text-[color:var(--ink-500)]';
const selectTriggerClass = 'h-[34px]! rounded-[8px]! pl-[10px]! text-[12px]!';
const spacerClass = 'flex-1';
const hintClass = 'text-[10px] leading-[1.6] text-[color:var(--ink-400)]';
const tagClass = 'rounded-[5px] px-[7px] py-[2px] text-[9.5px] font-semibold';
const tagToneClass: Record<string, string> = {
  danger: 'bg-[var(--danger-50)] text-[color:var(--danger-700)]',
  warning: 'bg-[var(--warning-50)] text-[color:var(--warning-700)]',
  info: 'bg-[var(--info-50)] text-[color:var(--info-700)]',
  neutral: 'bg-[var(--surface-muted)] text-[color:var(--ink-600)]'
};
const acceptHeadClass =
  'flex flex-wrap items-center gap-2 border-b border-[var(--line-soft)] px-[18px] py-[13px]';
const acceptHeadStrongClass = 'text-[12.5px] font-[650] text-[color:var(--ink-900)]';
const acceptBodyClass =
  'grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] gap-4 px-[18px] pb-4 pt-[14px] max-[761px]:grid-cols-[minmax(0,1fr)]';
const dodClass = 'flex flex-col gap-[6px]';
const dodRowClass = 'flex items-start gap-[7px] text-[11px] leading-[1.55] text-[color:var(--ink-700)]';
const dodMarkClass =
  'mt-px h-[14px] w-[14px] flex-none rounded-[4px] border border-[var(--line-strong)] bg-[var(--surface)] text-center text-[9px] font-bold leading-[12px] text-[color:var(--accent-700)]';
const dodMarkCheckedClass = 'border-[var(--accent-500)]! bg-[var(--accent-50)]!';
const acceptFootClass =
  'flex flex-wrap items-center gap-2 border-t border-[var(--line-soft)] bg-[var(--surface-soft)] px-[18px] py-[11px]';
const acceptGrowClass = 'min-w-[200px] flex-1';
const itemMetaClass = 'mt-1 flex flex-wrap gap-[10px] text-[10px] text-[color:var(--ink-500)]';
const noteClass =
  'mt-2 rounded-r-[7px] border-l-2 border-[var(--line-strong)] bg-[var(--surface-soft)] px-[10px] py-[7px] text-[10.5px] leading-[1.6] text-[color:var(--ink-600)]';

function dodOf(acceptance: TaskAcceptance) {
  const items = acceptance.dodItems?.length ? acceptance.dodItems : acceptance.checklist || [];
  return items.filter((item) => item.isDod !== false);
}

export default function AcceptanceReview() {
  const { toast } = useToast();
  const { can } = useSession();
  const [status, setStatus] = useState('pending');
  const [returning, setReturning] = useState<TaskAcceptance | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const { data, loading, error, reload } = useApi(() => api.getAcceptances({ status }), [status]);

  const decide = async (acceptance: TaskAcceptance, result: 'approved' | 'returned', text?: string) => {
    if (result === 'returned' && !String(text || '').trim()) {
      toast('退回必须填写原因', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.decideAcceptance(acceptance.id, { result, reason: text });
      toast(result === 'approved' ? '验收已通过，任务进入完成状态' : '已退回，任务回到进行中');
      setReturning(null);
      setReason('');
      reload();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const acceptances = data?.acceptances ?? [];
  const waiting = acceptances.filter((row) => row.result === 'pending').length;
  const missing = acceptances.filter((row) => row.missingEvidence).length;

  return (
    <div className="page">
      <PageHeader
        eyebrow={todayLabel()}
        title="验收审核"
        description="按 DoD 逐项核对交付物，证据缺失标红；退回必须填写原因。列表按缺失证据与等待天数排序。"
        actions={
          <button className="btn btn-secondary" onClick={reload}>
            <FileCheck2 size={15} />
            刷新
          </button>
        }
      />

      <div className="metric-row">
        <div className="metric is-static">
          <span className="metric-icon icon-info">
            <FileCheck2 size={17} />
          </span>
          <div>
            <span>当前列表</span>
            <strong>{acceptances.length}</strong>
            <span className="metric-note">验收申请</span>
          </div>
        </div>
        <div className="metric is-static is-warning">
          <span className="metric-icon icon-warning">
            <RotateCcw size={17} />
          </span>
          <div>
            <span>待验收</span>
            <strong className="text-[color:var(--warning-700)]!">{waiting}</strong>
            <span className="metric-note">等待审核</span>
          </div>
        </div>
        <div className="metric is-static is-danger">
          <span className="metric-icon icon-danger">
            <AlertTriangle size={17} />
          </span>
          <div>
            <span>证据缺失</span>
            <strong className="text-[color:var(--danger-700)]!">{missing}</strong>
            <span className="metric-note">无法直接通过</span>
          </div>
        </div>
      </div>

      <div className={toolbarClass}>
        <label className={fieldClass}>
          <span className={fieldLabelClass}>状态</span>
          <Select
            value={status}
            options={[
              { value: 'pending', label: '待验收' },
              { value: 'all', label: '全部' },
              { value: 'approved', label: '已通过' },
              { value: 'returned', label: '已退回' }
            ]}
            onChange={(value) => setStatus(value)}
            ariaLabel="按状态筛选"
            triggerClassName={selectTriggerClass}
          />
        </label>
        <span className={spacerClass} />
        <span className={hintClass}>排序：证据缺失优先，其次按等待天数从长到短。</span>
      </div>

      {loading && !data ? (
        <div className="panel">
          <LoadingBlock label="正在读取验收申请…" />
        </div>
      ) : error || !data ? (
        <ErrorBlock message={error || '暂无数据'} onRetry={reload} />
      ) : acceptances.length === 0 ? (
        <div className="panel">
          <EmptyState
            title="没有待验收任务"
            description="任务完成并提交交付物后，会出现在这里等待负责人验收。"
            tone="accent"
          />
        </div>
      ) : (
        acceptances.map((acceptance) => {
          const dod = dodOf(acceptance);
          const evidence = acceptance.evidence || [];
          const pending = acceptance.result === 'pending';
          return (
            <section className="panel mb-3 overflow-hidden" key={acceptance.id}>
              <div className={acceptHeadClass}>
                <strong className={acceptHeadStrongClass}>{acceptance.taskTitle || `任务 #${acceptance.taskId}`}</strong>
                <span className={`${tagClass} ${tagToneClass.neutral}`}>{acceptance.projectCode || '—'}</span>
                {acceptance.projectName && (
                  <span className={`${tagClass} ${tagToneClass.info}`}>{acceptance.projectName}</span>
                )}
                <span className={`${tagClass} ${tagToneClass.neutral}`}>申请人 {acceptance.applicant}</span>
                <span className={`${tagClass} ${acceptance.daysWaiting && acceptance.daysWaiting >= 3 ? tagToneClass.danger : tagToneClass.warning}`}>
                  等待 {acceptance.daysWaiting ?? 0} 天
                </span>
                {acceptance.isCritical ? <span className={`${tagClass} ${tagToneClass.danger}`}>关键任务</span> : null}
                <span className={spacerClass} />
                {pending ? (
                  <Badge tone={acceptance.missingEvidence ? 'danger' : 'warning'} dot>
                    {acceptance.missingEvidence ? '证据缺失' : '待验收'}
                  </Badge>
                ) : (
                  <Badge tone={acceptance.result === 'approved' ? 'success' : 'danger'} dot>
                    {acceptance.result === 'approved' ? '已通过' : '已退回'}
                  </Badge>
                )}
              </div>

              <div className={acceptBodyClass}>
                <div>
                  {dod.length > 0 ? (
                    <div className={dodClass}>
                      {dod.map((item) => (
                        <div className={dodRowClass} key={item.id}>
                          <span className={`${dodMarkClass} ${item.checked ? dodMarkCheckedClass : ''}`}>
                            {item.checked ? '✓' : ''}
                          </span>
                          <span>
                            {item.name}
                            <span className={hintClass}> · 权重 {item.weight}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className={hintClass}>该任务没有配置 DoD 检查项。</div>
                  )}
                  <div className={itemMetaClass}>
                    <span>估算 {acceptance.bacHours ?? '—'}h</span>
                    <span>剩余 {acceptance.remainingHours ?? '—'}h</span>
                    <span>申请 {formatDateTime(acceptance.appliedAt)}</span>
                  </div>
                </div>
                <div className="evidence-stack">
                  {acceptance.missingEvidence ? (
                    <div className="evidence-link tone-danger">
                      <AlertTriangle size={12} /> 缺少交付证据，不能直接通过；可退回要求补充或说明。
                    </div>
                  ) : evidence.length === 0 ? (
                    <div className={hintClass}>该验收未附证据链接。</div>
                  ) : (
                    evidence.map((item, index) => (
                      <a key={item.id ?? index} className="evidence-link" href={item.url} target="_blank" rel="noreferrer">
                        <Paperclip size={11} /> <span className="evidence-url">{item.url}</span>
                      </a>
                    ))
                  )}
                  {acceptance.result !== 'pending' && acceptance.reason && (
                    <div className={noteClass}>
                      {acceptance.result === 'approved' ? '验收意见' : '退回原因'}：{acceptance.reason}
                    </div>
                  )}
                  {acceptance.reviewedAt && (
                    <div className={hintClass}>
                      由 {acceptance.reviewer || '—'} 于 {formatDate(acceptance.reviewedAt)} 处理
                    </div>
                  )}
                </div>
              </div>

              {pending && can('project:task') && (
                <div className={acceptFootClass}>
                  <span className={`${acceptGrowClass} ${hintClass}`}>
                    DoD 共 {dod.length} 项，已勾选 {dod.filter((item) => item.checked).length} 项；
                    证据 {acceptance.evidenceCount ?? evidence.length} 条。
                  </span>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={busy || Boolean(acceptance.missingEvidence)}
                    onClick={() => decide(acceptance, 'approved')}
                  >
                    <Check size={13} />
                    通过验收
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => {
                      setReason('');
                      setReturning(acceptance);
                    }}
                  >
                    <RotateCcw size={13} />
                    退回
                  </button>
                </div>
              )}
            </section>
          );
        })
      )}

      <Modal
        open={Boolean(returning)}
        onClose={() => setReturning(null)}
        title="退回验收"
        subtitle="退回后任务回到进行中，必须填写原因并会通知申请人。"
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setReturning(null)} disabled={busy}>
              取消
            </button>
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={() => returning && decide(returning, 'returned', reason)}
            >
              {busy && <Spinner size={14} />}
              确认退回
            </button>
          </>
        }
      >
        <textarea
          className="min-h-[68px] resize-y rounded-[8px]! px-[10px] py-[8px]! text-[12px]! leading-[1.6]"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder="填写退回原因（必填）"
        />
      </Modal>
    </div>
  );
}
