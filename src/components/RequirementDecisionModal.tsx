import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { getMember, reviewEvidenceText } from '../lib/constants';
import { useSession } from '../lib/session';
import type { Requirement, RequirementFlowStep, RequirementReviewNode } from '../lib/types';
import { Avatar, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  requirement: Requirement | null;
  node: RequirementReviewNode | null;
  steps: RequirementFlowStep[];
  onDecided: () => void;
}

export default function RequirementDecisionModal({
  open,
  onClose,
  requirement,
  node,
  steps,
  onDecided
}: Props) {
  const { actor } = useSession();
  const [decision, setDecision] = useState<'approved' | 'rejected'>('approved');
  const [checked, setChecked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  const step = useMemo(
    () => steps.find((item) => item.key === node?.roleKey) ?? null,
    [steps, node]
  );

  useEffect(() => {
    if (!open) return;
    setDecision('approved');
    setChecked([]);
    setNote('');
    setError('');
  }, [open, node]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!requirement || !node) return;
    setError('');

    if (decision === 'approved' && step && step.checklist.length && checked.length < step.checklist.length) {
      setError('通过前需逐项确认本节点的评审要点');
      return;
    }
    if (decision === 'rejected' && note.trim().length < 2) {
      setError('驳回需求需要写明原因，便于提出人调整后重新提交');
      return;
    }

    setSubmitting(true);
    try {
      await api.decideRequirementReviewNode(requirement.id, node.id, {
        decision,
        note: note.trim(),
        checklist: decision === 'approved' && step ? step.checklist.filter((item) => checked.includes(item)) : []
      });
      toast(
        decision === 'approved'
          ? `「${node.roleLabel}」已通过 ${requirement.code}`
          : `已驳回 ${requirement.code}，提出人会收到通知`
      );
      onDecided();
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  if (!requirement || !node) return null;

  const reviewerName = actor?.name ?? '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`评审 ${requirement.code}`}
      subtitle={`第 ${node.sequence} 节点：${node.roleLabel} · 提出人 ${requirement.proposer}`}
      width={620}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-decision-form" disabled={submitting}>
            {submitting ? <Spinner /> : <ShieldCheck size={14} />}
            提交评审结论
          </button>
        </>
      }
    >
      <form id="requirement-decision-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="req-decision-context">
          <div>
            <span>需求标题</span>
            <p>{requirement.title}</p>
          </div>
          {requirement.businessValue && (
            <div>
              <span>业务价值</span>
              <p>{requirement.businessValue}</p>
            </div>
          )}
          <div>
            <span>验收标准</span>
            <p>{requirement.acceptanceCriteria || '未填写'}</p>
          </div>
          <p className="req-decision-duty">
            {node.roleDuty || step?.duty || '给出通过或驳回结论'}
            {step && reviewEvidenceText(step.evidence) ? ` · ${reviewEvidenceText(step.evidence)}` : ''}
          </p>
        </div>

        <div className="req-decision-body">
          <div className="segmented req-decision-toggle">
            <button
              type="button"
              className={decision === 'approved' ? 'active' : ''}
              onClick={() => setDecision('approved')}
            >
              <CheckCircle2 size={13} /> 通过
            </button>
            <button
              type="button"
              className={decision === 'rejected' ? 'active' : ''}
              onClick={() => setDecision('rejected')}
            >
              <XCircle size={13} /> 驳回
            </button>
          </div>

          {decision === 'approved' && step && step.checklist.length > 0 && (
            <div className="req-decision-checklist">
              <span className="field-label">评审要点（全部确认后才能通过）</span>
              {step.checklist.map((item) => {
                const on = checked.includes(item);
                return (
                  <button
                    type="button"
                    key={item}
                    className={`req-check-item ${on ? 'is-on' : ''}`}
                    onClick={() =>
                      setChecked((prev) => (prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item]))
                    }
                  >
                    <span className="req-check-box">{on && <CheckCircle2 size={11} />}</span>
                    {item}
                  </button>
                );
              })}
            </div>
          )}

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
                  ? '可留空；通过后流转给下一节点，最后一个节点通过后需求进入待立项池'
                  : '写明驳回原因与后续建议，流程会结束并通知提出人'
              }
            />
          </label>

          <div className="req-decision-foot">
            <Avatar name={reviewerName} size={24} />
            <span>
              以「{node.roleLabel}」节点评审人 <strong>{reviewerName}</strong>（
              {getMember(reviewerName).role}）身份提交；
              {decision === 'approved' ? '通过后自动进入下一节点。' : '驳回后本次评审结束。'}
            </span>
          </div>
        </div>
      </form>
    </Modal>
  );
}
