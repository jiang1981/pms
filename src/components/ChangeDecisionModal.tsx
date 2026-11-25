import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER, roleOf } from '../lib/constants';
import { getIdentity } from '../lib/identity';
import type { ChangeNode, ProjectChange } from '../lib/types';
import { Avatar, Modal, Spinner } from './ui';
import { MemberPicker } from './MemberPicker';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  change: ProjectChange | null;
  node: ChangeNode | null;
  onDecided: () => void;
}

export default function ChangeDecisionModal({ open, onClose, change, node, onDecided }: Props) {
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [reviewer, setReviewer] = useState(() => getIdentity() || CURRENT_USER.name);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    const me = getIdentity() || CURRENT_USER.name;
    setDecision('approve');
    setReviewer(node?.reviewers.includes(me) ? me : node?.reviewers[0] ?? '');
    setNote('');
    setError('');
  }, [open, node]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!change || !node) return;
    setError('');
    if (!reviewer) {
      setError('请选择提交审批结论的人');
      return;
    }
    if (decision === 'reject' && note.trim().length < 4) {
      setError('驳回变更需要写明原因，便于发起人调整后重新提交');
      return;
    }

    setSubmitting(true);
    try {
      await api.decideChangeNode(change.id, node.id, {
        decision,
        reviewer,
        note: note.trim()
      });
      toast(
        decision === 'approve'
          ? `「${node.roleLabel}」已通过 ${change.code}，${
              change.decidedCount + 1 < change.nodeCount ? '已进入下一节点' : '变更已审批'
            }`
          : `已驳回 ${change.code}，发起人会收到通知`
      );
      onDecided();
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  if (!change || !node) return null;

  // 审批人只能是当前节点选定的评审人
  const reviewerOptions = node.reviewers.map((name) => ({ name, role: roleOf(name) }));
  if (reviewer && !reviewerOptions.some((member) => member.name === reviewer)) {
    reviewerOptions.unshift({ name: reviewer, role: roleOf(reviewer) });
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`审批 ${change.code}`}
      subtitle={`第 ${node.sequence} 节点：${node.roleLabel} · 发起人 ${change.applicant}`}
      width={620}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="change-decision-form" disabled={submitting}>
            {submitting ? <Spinner /> : <ShieldCheck size={14} />}
            提交审批结论
          </button>
        </>
      }
    >
      <form id="change-decision-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="grid gap-2 mb-3.5 px-[13px] py-3 border border-solid border-[var(--line)] rounded-[10px] bg-[var(--surface-soft)]">
          <div className="grid gap-1">
            <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[var(--ink-400)]">变更原因</span>
            <p className="mt-[3px] text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-700)]">{change.reason}</p>
          </div>
          {change.impact && (
            <div className="grid gap-1">
              <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[var(--ink-400)]">影响评估</span>
              <p className="mt-[3px] text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-700)]">{change.impact}</p>
            </div>
          )}
          <div className="grid gap-1 pt-2 border-x-0 border-b-0 border-t border-dashed border-[var(--line)]">
            <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[var(--ink-400)]">变更内容 {change.items.length} 条</span>
            {change.items.map((item) => (
              <p
                className="grid grid-cols-[auto_minmax(0,1fr)] gap-[7px] mt-[3px] text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-600)] max-[761px]:grid-cols-1"
                key={item.id}
              >
                <em className="not-italic font-[650] text-[var(--accent-700)]">{item.typeLabel}</em>
                {item.summary}
              </p>
            ))}
          </div>
          <p className="mt-[3px] border-y-0 border-l-2 border-r-0 border-solid border-[var(--warning-100)] rounded-r-[7px] bg-[var(--warning-50)] px-[10px] py-[7px] text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-700)]">{node.roleDuty}</p>
        </div>

        <div className="grid gap-3 mb-3.5">
          <div className="segmented justify-self-start">
            <button
              type="button"
              className={decision === 'approve' ? 'active' : ''}
              onClick={() => setDecision('approve')}
            >
              <CheckCircle2 size={13} /> 通过
            </button>
            <button
              type="button"
              className={decision === 'reject' ? 'active' : ''}
              onClick={() => setDecision('reject')}
            >
              <XCircle size={13} /> 驳回
            </button>
          </div>

          <div className="form-field">
            <span className="field-label">审批人</span>
            <MemberPicker
              members={reviewerOptions}
              value={reviewer}
              onChange={(value) => setReviewer(value as string)}
              mode="single"
              placeholder="输入姓名或角色搜索审批人…"
            />
          </div>

          <label className="form-field change-decision-note">
            <span
              className={`field-label ${
                decision === 'reject' ? "text-[var(--danger-600)]! after:content-['_*']" : ''
              }`}
            >
              {decision === 'approve' ? '审批意见' : '驳回原因'}
            </span>
            <textarea
              className="textarea"
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={
                decision === 'approve'
                  ? '可留空；通过后进入下一节点，最后一个节点通过后自动生效'
                  : '写明驳回原因，流程会结束并通知发起人'
              }
            />
          </label>

          <div className="flex items-center gap-2 px-[11px] py-[9px] border border-solid border-[var(--line)] rounded-[9px] bg-[var(--surface-soft)] text-[length:var(--text-meta)] leading-[1.6] text-[var(--ink-500)]">
            <Avatar name={reviewer} size={24} />
            <span>
              以「{node.roleLabel}」节点身份提交；
              {decision === 'approve'
                ? change.decidedCount + 1 === change.nodeCount
                  ? '这是最后一个节点，通过后将立即生效。'
                  : `通过后将流转给「${change.nodes[ node.sequence]?.roleLabel ?? '下一节点'}」。`
                : '驳回后本次变更不会生效。'}
            </span>
          </div>
        </div>
      </form>
    </Modal>
  );
}
