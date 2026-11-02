import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { roleOf } from '../lib/constants';
import { useSession } from '../lib/session';
import type { Requirement, RequirementChange, RequirementChangeNode } from '../lib/types';
import { Avatar, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  requirement: Requirement | null;
  change: RequirementChange | null;
  node: RequirementChangeNode | null;
  onDecided: () => void;
}

/** 需求变更的节点评审：看差异给结论，最后一个节点通过后差异才写回需求 */
export default function RequirementChangeDecisionModal({
  open,
  onClose,
  requirement,
  change,
  node,
  onDecided
}: Props) {
  const { actor } = useSession();
  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    setDecision('approved');
    setNote('');
    setError('');
  }, [open, node]);

  if (!requirement || !change || !node) return null;

  const reviewerName = actor?.name ?? '';
  const isLastNode = node.sequence === change.nodes.length;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (decision === 'rejected' && note.trim().length < 2) {
      setError('驳回需求变更需要写明原因，便于提出人调整后重新发起');
      return;
    }
    setSubmitting(true);
    try {
      await api.decideRequirementChangeNode(change.id, node.id, {
        decision,
        note: note.trim()
      });
      toast(
        decision === 'approved'
          ? isLastNode
            ? `「${node.roleLabel}」已通过 ${change.code}，变更内容已写回需求`
            : `「${node.roleLabel}」已通过 ${change.code}，流转给下一节点`
          : `已驳回 ${change.code}，需求保持变更前的内容`
      );
      onDecided();
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`评审需求变更 ${change.code}`}
      subtitle={`第 ${node.sequence} 节点：${node.roleLabel} · 变更发起人 ${change.applicant}`}
      width={640}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="req-change-decision-form" disabled={submitting}>
            {submitting ? <Spinner /> : <ShieldCheck size={14} />}
            提交评审结论
          </button>
        </>
      }
    >
      <form id="req-change-decision-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="req-decision-context">
          <div>
            <span>需求</span>
            <p>
              {requirement.code} {requirement.title}
            </p>
          </div>
          <div>
            <span>变更原因</span>
            <p>{change.reason}</p>
          </div>
        </div>

        <div className="req-change-section">
          <h3>本次变更内容</h3>
          <ul className="req-change-diff">
            {change.diff.map((item) => (
              <li key={item.key}>
                <span>{item.label}</span>
                <p className="is-from">{item.from}</p>
                <p className="is-to">{item.to}</p>
              </li>
            ))}
          </ul>
        </div>

        <div className="req-decision-body">
          <div className="segmented req-decision-toggle">
            <button
              type="button"
              className={decision === 'approved' ? 'active' : ''}
              onClick={() => setDecision('approved')}
            >
              通过
            </button>
            <button
              type="button"
              className={decision === 'rejected' ? 'active' : ''}
              onClick={() => setDecision('rejected')}
            >
              驳回
            </button>
          </div>

          <label className="form-field req-decision-note">
            <span className={`field-label ${decision === 'rejected' ? 'required' : ''}`}>
              {decision === 'approved' ? '评审意见' : '驳回原因'}
            </span>
            <textarea
              className="textarea"
              rows={3}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={
                decision === 'approved'
                  ? '可留空；通过后流转给下一节点，最后一个节点通过后变更写回需求'
                  : '写明驳回原因，本次变更结束，需求保持原内容'
              }
            />
          </label>

          <div className="req-decision-foot">
            <Avatar name={reviewerName} size={24} />
            <span>
              以「{node.roleLabel}」节点评审人 <strong>{reviewerName}</strong>（{roleOf(reviewerName)}）身份提交；
              {decision === 'approved'
                ? isLastNode
                  ? '这是最后一个节点，通过后变更立即生效。'
                  : '通过后自动进入下一节点。'
                : '驳回后本次变更结束。'}
            </span>
          </div>
        </div>
      </form>
    </Modal>
  );
}
