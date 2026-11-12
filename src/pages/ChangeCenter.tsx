import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowRight, Check, FileDiff, Plus, RotateCcw, X } from 'lucide-react';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, Modal, PageHeader, Spinner } from '../components/ui';
import { useToast } from '../components/Toast';
import { useApi } from '../hooks/useApi';
import { api } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDate, formatDateTime, todayLabel } from '../lib/format';
import type { BaselineChange, TempTask } from '../lib/types';
import { Select } from '../components/ui/select';

type Tab = 'temp' | 'baseline';

const toolbarClass = 'mb-4 flex flex-wrap items-center gap-[10px]';
const tabsClass =
  'inline-flex rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] p-[3px]';
const tabButtonClass =
  'h-[30px] rounded-[7px] border-0 bg-transparent px-[13px] text-[11px] font-semibold text-[color:var(--ink-500)]';
const tabButtonActiveClass =
  'bg-[var(--surface)]! text-[color:var(--accent-700)]! shadow-[var(--shadow-sm)]';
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
const rowCardClass = 'border-b border-[var(--line-soft)] px-[18px] py-[14px] last:border-b-0';
const rowTopClass = 'flex flex-wrap items-center gap-2';
const rowTopStrongClass = 'text-[12.5px] font-[650] text-[color:var(--ink-900)]';
const rowBodyClass =
  'mt-2 grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-x-[14px] gap-y-[8px] rounded-[9px] bg-[var(--surface-soft)] px-[11px] py-[9px]';
const rowBodyLabelClass = 'block text-[9px] text-[color:var(--ink-400)]';
const rowBodyValueClass = 'mt-px block text-[11.5px] font-semibold text-[color:var(--ink-800)]';
const rowReasonClass = 'mt-2 text-[11px] leading-[1.65] text-[color:var(--ink-700)]';
const rowActionsClass = 'mt-[10px] flex flex-wrap gap-[6px]';
const noteClass =
  'mt-2 rounded-r-[7px] border-l-2 border-[var(--line-strong)] bg-[var(--surface-soft)] px-[10px] py-[7px] text-[10.5px] leading-[1.6] text-[color:var(--ink-600)]';
const inlineFormClass =
  'grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-[10px] pt-1';
const textareaClass = 'min-h-[68px] resize-y rounded-[8px]! px-[10px] py-[8px]! text-[12px]! leading-[1.6]';

const TEMP_STATUS: Record<string, { label: string; tone: 'warning' | 'success' | 'danger' }> = {
  pending: { label: '待审核', tone: 'warning' },
  approved: { label: '已通过', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' }
};

const CHANGE_STATUS: Record<string, { label: string; tone: 'warning' | 'success' | 'danger' }> = {
  pending: { label: '待审批', tone: 'warning' },
  approved: { label: '已通过', tone: 'success' },
  rejected: { label: '已驳回', tone: 'danger' }
};

export default function ChangeCenter() {
  const { toast } = useToast();
  const { can } = useSession();
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(searchParams.get('tab') === 'baseline' ? 'baseline' : 'temp');
  const [status, setStatus] = useState(searchParams.get('status') || 'pending');
  const [dialog, setDialog] = useState<
    | { kind: 'temp'; row: TempTask; result: 'approved' | 'rejected' }
    | { kind: 'baseline'; row: BaselineChange; result: 'approved' | 'rejected' }
    | null
  >(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ projectId: '', reason: '', bacAfter: '' });

  const temp = useApi(() => api.getTempTasks({ status }), [status]);
  const baseline = useApi(() => api.getBaselineChanges({ status }), [status]);
  const { data: projectData } = useApi(() => api.getProjects(), []);

  const active = tab === 'temp' ? temp : baseline;

  const submit = async () => {
    if (!dialog) return;
    setBusy(true);
    try {
      if (dialog.kind === 'temp') {
        await api.decideTempTask(dialog.row.id, { result: dialog.result, note });
        toast(
          dialog.result === 'approved'
            ? '临时任务已通过，进入 WBS 并追加基线'
            : '临时任务已驳回，归入计划外工作'
        );
      } else {
        await api.decideBaselineChange(dialog.row.id, { result: dialog.result, note });
        toast(
          dialog.result === 'approved'
            ? '基线变更已通过，BAC 已更新'
            : '基线变更已驳回，偏差继续体现在 EAC / CPI'
        );
      }
      setDialog(null);
      setNote('');
      temp.reload();
      baseline.reload();
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const createBaseline = async () => {
    const projectId = Number(form.projectId);
    const bacAfter = Number(form.bacAfter);
    if (!projectId) {
      toast('请选择项目', 'error');
      return;
    }
    if (!form.reason.trim()) {
      toast('请填写变更原因', 'error');
      return;
    }
    if (!Number.isFinite(bacAfter) || bacAfter < 0) {
      toast('请填写变更后 BAC', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.createBaselineChange({ projectId, reason: form.reason.trim(), bacAfter });
      toast('基线变更申请已提交，等待审批');
      setCreateOpen(false);
      setForm({ projectId: '', reason: '', bacAfter: '' });
      baseline.reload();
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow={todayLabel()}
        title="变更中心"
        description="临时任务审核、基线变更申请与审批集中在这里；只有审批通过的基线变更才改 BAC。"
        actions={
          can('project:change') ? (
            <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              <Plus size={15} />
              发起基线变更
            </button>
          ) : undefined
        }
      />

      <div className={toolbarClass}>
        <div className={tabsClass}>
          <button
            className={`${tabButtonClass} ${tab === 'temp' ? tabButtonActiveClass : ''}`}
            onClick={() => setTab('temp')}
          >
            临时任务
          </button>
          <button
            className={`${tabButtonClass} ${tab === 'baseline' ? tabButtonActiveClass : ''}`}
            onClick={() => setTab('baseline')}
          >
            基线变更
          </button>
        </div>
        <label className={fieldClass}>
          <span className={fieldLabelClass}>状态</span>
          <Select
            value={status}
            options={[
              { value: 'pending', label: '待处理' },
              { value: 'approved', label: '已通过' },
              { value: 'rejected', label: '已驳回' },
              { value: 'all', label: '全部' }
            ]}
            onChange={(value) => setStatus(value)}
            ariaLabel="按状态筛选"
            triggerClassName={selectTriggerClass}
          />
        </label>
        <span className={spacerClass} />
        <span className={hintClass}>
          临时任务通过后自动生成任务并追加项目基线；驳回则归入计划外工作。
        </span>
        <button className="btn btn-ghost btn-sm" onClick={active.reload}>
          刷新
        </button>
      </div>

      {active.loading && !active.data ? (
        <div className="panel">
          <LoadingBlock label={tab === 'temp' ? '正在读取临时任务…' : '正在读取基线变更…'} />
        </div>
      ) : active.error || !active.data ? (
        <ErrorBlock message={active.error || '暂无数据'} onRetry={active.reload} />
      ) : tab === 'temp' ? (
        temp.data?.tempTasks.length ? (
          <div className="panel">
            {temp.data.tempTasks.map((row) => (
              <TempTaskRow
                key={row.id}
                row={row}
                busy={busy}
                onDecide={(result) => {
                  setNote('');
                  setDialog({ kind: 'temp', row, result });
                }}
              />
            ))}
          </div>
        ) : (
          <div className="panel">
            <EmptyState
              title="没有临时任务"
              description="填报人在日报里提交的临时任务会进入这里，等待项目负责人审核。"
              tone="accent"
            />
          </div>
        )
      ) : baseline.data?.changes.length ? (
        <div className="panel">
          {baseline.data.changes.map((row) => (
            <BaselineChangeRow
              key={row.id}
              row={row}
              busy={busy}
              onDecide={(result) => {
                setNote('');
                setDialog({ kind: 'baseline', row, result });
              }}
            />
          ))}
        </div>
      ) : (
        <div className="panel">
          <EmptyState
            title="没有基线变更"
            description="日报里剩余工时上调且原因涉及需求 / 范围变更时，会自动生成基线变更申请。"
            tone="accent"
          />
        </div>
      )}

      <Modal
        open={Boolean(dialog)}
        onClose={() => setDialog(null)}
        title={
          dialog?.result === 'approved'
            ? dialog?.kind === 'temp'
              ? '通过临时任务'
              : '通过基线变更'
            : dialog?.kind === 'temp'
              ? '驳回临时任务'
              : '驳回基线变更'
        }
        subtitle={
          dialog?.kind === 'temp'
            ? '通过后任务进入 WBS，估算工时追加到项目基线；驳回后归入计划外工作。'
            : '通过后 BAC 立即更新；驳回则保持原基线，偏差继续体现在 EAC / CPI。'
        }
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setDialog(null)} disabled={busy}>
              取消
            </button>
            <button
              className={`btn ${dialog?.result === 'approved' ? 'btn-primary' : 'btn-danger'}`}
              disabled={busy}
              onClick={submit}
            >
              {busy && <Spinner size={14} />}
              确认{dialog?.result === 'approved' ? '通过' : '驳回'}
            </button>
          </>
        }
      >
        <textarea
          className={textareaClass}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="填写审核意见（可选）"
        />
      </Modal>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="发起基线变更"
        subtitle="项目级 BAC 调整，提交后由具备「变更审批」权限的人员审批。"
        width={560}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setCreateOpen(false)} disabled={busy}>
              取消
            </button>
            <button className="btn btn-primary" onClick={createBaseline} disabled={busy}>
              {busy && <Spinner size={14} />}
              提交申请
            </button>
          </>
        }
      >
        <div className={inlineFormClass}>
          <label className={fieldClass}>
            <span className={fieldLabelClass}>项目</span>
            <Select
              value={form.projectId}
              options={[
                { value: '', label: '选择项目' },
                ...(projectData?.projects ?? []).map((project) => ({
                  value: String(project.id),
                  label: `${project.code} ${project.name}`
                }))
              ]}
              onChange={(value) => setForm((prev) => ({ ...prev, projectId: value }))}
              ariaLabel="选择项目"
              triggerClassName={selectTriggerClass}
            />
          </label>
          <label className={fieldClass}>
            <span className={fieldLabelClass}>变更后 BAC（工时）</span>
            <input
              type="number"
              min={0}
              value={form.bacAfter}
              onChange={(event) => setForm((prev) => ({ ...prev, bacAfter: event.target.value }))}
            />
          </label>
          <label className={`${fieldClass} col-span-2`}>
            <span className={fieldLabelClass}>变更原因</span>
            <textarea
              className={textareaClass}
              value={form.reason}
              onChange={(event) => setForm((prev) => ({ ...prev, reason: event.target.value }))}
              placeholder="说明范围变化、需求变更或估算调整的依据"
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}

function TempTaskRow({
  row,
  busy,
  onDecide
}: {
  row: TempTask;
  busy: boolean;
  onDecide: (result: 'approved' | 'rejected') => void;
}) {
  const meta = TEMP_STATUS[row.status] || TEMP_STATUS.pending;
  const pending = row.status === 'pending';
  const { can } = useSession();
  return (
    <div className={rowCardClass}>
      <div className={rowTopClass}>
        <Badge tone={meta.tone} dot>
          {meta.label}
        </Badge>
        <strong className={rowTopStrongClass}>{row.title}</strong>
        <span className={`${tagClass} ${tagToneClass.neutral}`}>{row.projectCode}</span>
        {row.status === 'pending' && (
          <span className={`${tagClass} ${tagToneClass.warning}`}>等待 {row.waitingWorkdays ?? 0} 个工作日</span>
        )}
      </div>
      <div className={rowBodyClass}>
        <div>
          <span className={rowBodyLabelClass}>申请人 / 责任人</span>
          <strong className={rowBodyValueClass}>{row.assignee || '—'}</strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>估算工时</span>
          <strong className={rowBodyValueClass}>{row.estimateHours}h</strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>计划日期</span>
          <strong className={rowBodyValueClass}>{row.planDate ? formatDate(row.planDate) : '—'}</strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>来源日报</span>
          <strong className={rowBodyValueClass}>{row.reportDate ? formatDate(row.reportDate) : '手工提交'}</strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>申请时间</span>
          <strong className={rowBodyValueClass}>{formatDateTime(row.appliedAt)}</strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>审核人</span>
          <strong className={rowBodyValueClass}>{row.reviewer || '—'}</strong>
        </div>
      </div>
      {row.reason && <div className={rowReasonClass}>申请原因：{row.reason}</div>}
      {row.reviewNote && <div className={noteClass}>审核意见：{row.reviewNote}</div>}
      {row.status !== 'pending' && (
        <div className={noteClass}>
          {row.status === 'approved'
            ? `已生成任务 #${row.taskId ?? '—'}，估算工时已追加到项目基线。`
            : '已驳回，工时归入计划外工作。'}
        </div>
      )}
      {pending && can('project:change:decide') && (
        <div className={rowActionsClass}>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => onDecide('approved')}>
            <Check size={13} />
            通过并追加基线
          </button>
          <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => onDecide('rejected')}>
            <X size={13} />
            驳回归入计划外
          </button>
        </div>
      )}
    </div>
  );
}

function BaselineChangeRow({
  row,
  busy,
  onDecide
}: {
  row: BaselineChange;
  busy: boolean;
  onDecide: (result: 'approved' | 'rejected') => void;
}) {
  const meta = CHANGE_STATUS[row.status] || CHANGE_STATUS.pending;
  const pending = row.status === 'pending';
  const { can } = useSession();
  const delta = Number(row.bacAfter) - Number(row.bacBefore);
  return (
    <div className={rowCardClass}>
      <div className={rowTopClass}>
        <Badge tone={meta.tone} dot>
          {meta.label}
        </Badge>
        <strong className={rowTopStrongClass}>{row.taskTitle || `${row.projectName} 项目基线`}</strong>
        <span className={`${tagClass} ${tagToneClass.neutral}`}>{row.projectCode}</span>
        <span className={`${tagClass} ${tagToneClass.info}`}>{row.source === 'temp_task' ? '临时任务追加' : row.source === 'daily_report' ? '日报剩余上调' : '手工申请'}</span>
        {row.status === 'pending' && (
          <span className={`${tagClass} ${tagToneClass.warning}`}>等待 {row.waitingWorkdays ?? 0} 个工作日</span>
        )}
      </div>
      <div className={rowBodyClass}>
        <div>
          <span className={rowBodyLabelClass}>BAC 变化</span>
          <strong className={rowBodyValueClass}>
            {row.bacBefore}h <ArrowRight size={11} /> {row.bacAfter}h（{delta > 0 ? '+' : ''}
            {Math.round(delta * 100) / 100}h）
          </strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>剩余工时</span>
          <strong className={rowBodyValueClass}>
            {row.remainingBefore ?? '—'}h → {row.remainingAfter ?? '—'}h
          </strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>基线完工</span>
          <strong className={rowBodyValueClass}>
            {row.finishBefore ? formatDate(row.finishBefore) : '—'} → {row.finishAfter ? formatDate(row.finishAfter) : '—'}
          </strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>申请人</span>
          <strong className={rowBodyValueClass}>{row.applicant}</strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>申请时间</span>
          <strong className={rowBodyValueClass}>{formatDateTime(row.appliedAt)}</strong>
        </div>
        <div>
          <span className={rowBodyLabelClass}>审批人</span>
          <strong className={rowBodyValueClass}>{row.approver || '—'}</strong>
        </div>
      </div>
      <div className={rowReasonClass}>
        <FileDiff size={12} /> 变更原因：{row.reason}
      </div>
      {row.reviewNote && <div className={noteClass}>审批意见：{row.reviewNote}</div>}
      {row.status === 'rejected' && (
        <div className={noteClass}>已驳回，BAC 保持 {row.bacBefore}h，偏差继续体现在 EAC / CPI。</div>
      )}
      {pending && can('project:change:decide') && (
        <div className={rowActionsClass}>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => onDecide('approved')}>
            <Check size={13} />
            通过并更新 BAC
          </button>
          <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => onDecide('rejected')}>
            <RotateCcw size={13} />
            驳回
          </button>
        </div>
      )}
    </div>
  );
}
