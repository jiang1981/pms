import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ClipboardCheck, RotateCcw } from 'lucide-react';
import { api } from '../lib/api';
import type { BaselineChange, TempTask } from '../lib/types';
import { useSession } from '../lib/session';
import { useToast } from './Toast';
import { Modal } from './ui';
import { Button } from './ui/button';
import { formatDateTime } from '../lib/format';

type Decision = 'approved' | 'rejected';
type DialogState =
  | { kind: 'temp'; row: TempTask; result: Decision }
  | { kind: 'baseline'; row: BaselineChange; result: Decision };

/**
 * S0-5：基线变更与临时任务两类审批的处理组件。
 * 主入口是「经营（部门）→ 待我审批」（侧栏带待办计数），本组件在「我的工作」里以二级入口出现，
 * 带一条指向主入口的说明，避免两个同名入口无差别并存；
 * 动作与旧工作台一致：通过写回 BAC / 进入 WBS，驳回必须填写原因。
 */
export default function ApprovalQueue({ secondary = false }: { secondary?: boolean }) {
  const { actor, can } = useSession();
  const { toast } = useToast();
  const allowed = can('project:change:decide');
  const actorName = actor?.name || '';

  const [tempTasks, setTempTasks] = useState<TempTask[]>([]);
  const [changes, setChanges] = useState<BaselineChange[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!allowed) return;
    setLoading(true);
    try {
      const [tempRes, baselineRes] = await Promise.all([
        api.getTempTasks({ status: 'pending' }),
        api.getBaselineChanges({ status: 'pending' })
      ]);
      setTempTasks(tempRes.tempTasks);
      // 与旧工作台一致：自己发起的基线变更不进「待我审批」
      setChanges(baselineRes.changes.filter((row) => row.applicant !== actorName));
      setError('');
    } catch (err) {
      setError((err as Error).message || '待审批加载失败');
    } finally {
      setLoading(false);
    }
  }, [allowed, actorName]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!allowed) return null;

  const total = tempTasks.length + changes.length;

  const openDialog = (next: DialogState) => {
    setNote('');
    setDialog(next);
  };

  const submit = async () => {
    if (!dialog) return;
    if (dialog.result === 'rejected' && !note.trim()) {
      toast('驳回需要填写原因', 'error');
      return;
    }
    setBusy(true);
    try {
      if (dialog.kind === 'temp') {
        await api.decideTempTask(dialog.row.id, { result: dialog.result, note: note.trim() });
        setTempTasks((prev) => prev.filter((row) => row.id !== dialog.row.id));
        toast(dialog.result === 'approved' ? '临时任务已通过，进入 WBS 并追加基线' : '临时任务已驳回，归入计划外工作');
      } else {
        await api.decideBaselineChange(dialog.row.id, { result: dialog.result, note: note.trim() });
        setChanges((prev) => prev.filter((row) => row.id !== dialog.row.id));
        toast(dialog.result === 'approved' ? '基线变更已通过，BAC 已更新' : '基线变更已驳回，偏差继续体现在 EAC / CPI');
      }
      setDialog(null);
      setNote('');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mb-3 rounded-[12px] border border-[var(--line)] bg-[var(--surface)] p-3">
      <header className="mb-2 flex flex-wrap items-center gap-2">
        <ClipboardCheck size={15} className="text-[var(--accent-600)]" />
        <h2 className="m-0 text-[13px] font-semibold text-[var(--ink-800)]">待我审批</h2>
        <span className="rounded-full bg-[var(--accent-50)] px-2 py-[1px] text-[length:var(--text-meta)] font-semibold text-[var(--accent-700)]">
          {total}
        </span>
        <span className="text-[length:var(--text-meta)] text-[var(--ink-500)]">
          临时任务与基线变更；通过后分别进入 WBS / 更新 BAC
        </span>
        {secondary ? (
          <Link
            to="/operations/approvals"
            className="text-[length:var(--text-meta)] font-semibold text-[var(--accent-700)] no-underline hover:underline"
          >
            完整清单见「经营（部门）→ 待我审批」→
          </Link>
        ) : null}
        <button
          type="button"
          className="ml-auto rounded-[6px] border border-[var(--line)] bg-transparent px-2 py-[3px] text-[length:var(--text-meta)] text-[var(--ink-600)] hover:border-[var(--accent-200)] hover:text-[var(--accent-800)]"
          onClick={() => void load()}
          disabled={loading}
        >
          {loading ? '加载中…' : '刷新'}
        </button>
      </header>

      {error ? (
        <p className="m-0 text-[length:var(--text-meta)] text-[var(--danger-700)]">{error}</p>
      ) : total === 0 ? (
        <p className="m-0 text-[length:var(--text-meta)] text-[var(--ink-500)]">
          {loading ? '正在加载待审批…' : '当前没有等待你审批的临时任务或基线变更。'}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {tempTasks.map((row) => (
            <li
              key={`temp-${row.id}`}
              className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[var(--line-soft)] bg-[var(--surface-soft)] px-2 py-[7px]"
            >
              <span className="rounded-[4px] bg-[var(--info-50)] px-[6px] py-[1px] text-[length:var(--text-meta)] font-semibold text-[var(--info-700)]">
                临时任务
              </span>
              <strong className="text-[12.5px] text-[var(--ink-800)]">{row.title}</strong>
              <span className="text-[length:var(--text-meta)] text-[var(--ink-500)]">
                {row.projectCode} · 发起人 {row.assignee || '—'} · 估算 {row.estimateHours}h
                {row.waitingWorkdays ? ` · 已等待 ${row.waitingWorkdays} 个工作日` : ''}
              </span>
              <span className="ml-auto flex items-center gap-2">
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => openDialog({ kind: 'temp', row, result: 'approved' })}>
                  <Check size={13} /> 通过并追加基线
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => openDialog({ kind: 'temp', row, result: 'rejected' })}>
                  <RotateCcw size={13} /> 驳回
                </Button>
              </span>
            </li>
          ))}
          {changes.map((row) => {
            const delta = Number(row.bacAfter) - Number(row.bacBefore);
            return (
              <li
                key={`baseline-${row.id}`}
                className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[var(--line-soft)] bg-[var(--surface-soft)] px-2 py-[7px]"
              >
                <span className="rounded-[4px] bg-[var(--warning-50)] px-[6px] py-[1px] text-[length:var(--text-meta)] font-semibold text-[var(--warning-700)]">
                  基线变更
                </span>
                <strong className="text-[12.5px] text-[var(--ink-800)]">
                  {row.taskTitle || `${row.projectName || ''} 项目基线`}
                </strong>
                <span className="text-[length:var(--text-meta)] text-[var(--ink-500)]">
                  {row.projectCode} · BAC {row.bacBefore}h → {row.bacAfter}h（{delta > 0 ? '+' : ''}
                  {Math.round(delta * 100) / 100}h） · 发起人 {row.applicant} · 提交于 {formatDateTime(row.appliedAt)}
                </span>
                <span className="ml-auto flex items-center gap-2">
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => openDialog({ kind: 'baseline', row, result: 'approved' })}>
                    <Check size={13} /> 通过并更新 BAC
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => openDialog({ kind: 'baseline', row, result: 'rejected' })}>
                    <RotateCcw size={13} /> 驳回
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <Modal
        open={Boolean(dialog)}
        onClose={() => setDialog(null)}
        title={
          dialog
            ? `${dialog.result === 'approved' ? '通过' : '驳回'}${dialog.kind === 'temp' ? '临时任务' : '基线变更'}`
            : ''
        }
        subtitle={
          dialog?.kind === 'temp'
            ? '通过后任务进入 WBS，估算工时追加到项目基线；驳回后归入计划外工作。'
            : '通过后 BAC 立即更新；驳回则保持原基线，偏差继续体现在 EAC / CPI。'
        }
        width={520}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)} disabled={busy}>
              取消
            </Button>
            <Button variant={dialog?.result === 'rejected' ? 'secondary' : 'primary'} onClick={submit} disabled={busy}>
              {busy ? '正在提交…' : `确认${dialog?.result === 'approved' ? '通过' : '驳回'}`}
            </Button>
          </>
        }
      >
        <textarea
          className="input min-h-[72px]"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={dialog?.result === 'rejected' ? '填写驳回原因（必填）' : '填写审批意见（可选）'}
        />
      </Modal>
    </section>
  );
}
