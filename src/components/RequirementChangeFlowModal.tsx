import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Route, Users } from 'lucide-react';
import { roleOf } from '../lib/constants';
import { useSession } from '../lib/session';
import type { Member, Requirement, RequirementFlowStep } from '../lib/types';
import type { RequirementChangeDraft } from './RequirementChangeModal';
import { Modal, Spinner } from './ui';
import ReviewerFilterPicker from './ReviewerFilterPicker';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  requirement: Requirement | null;
  /** 变更内容弹窗「提交变更评审」交出来的草稿 */
  draft: RequirementChangeDraft | null;
  steps: RequirementFlowStep[];
  notifierOptions: Member[];
  /** 由调用方把内容与链路一起提交接口，弹窗只做人员选择 */
  onStart: (input: { chain: { reviewers: string[] }[]; notifiers: string[] }) => Promise<unknown>;
}

function defaultState(steps: RequirementFlowStep[]) {
  return steps.reduce<Record<string, string[]>>((acc, step) => {
    const allowed = new Set(step.candidates.map((candidate) => candidate.name));
    acc[step.key] = step.defaultReviewers.filter((name) => allowed.has(name));
    return acc;
  }, {});
}

/** 变更评审链录入：与提交需求评审同一口径——内容先提交，评审人在这里点名，确认后才落库 */
export default function RequirementChangeFlowModal({
  open,
  onClose,
  requirement,
  draft,
  steps,
  notifierOptions,
  onStart
}: Props) {
  const { actor } = useSession();
  const { toast } = useToast();
  const [state, setState] = useState<Record<string, string[]>>({});
  const [notifiers, setNotifiers] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setState(defaultState(steps));
    setNotifiers([]);
    setError('');
  }, [open, steps]);

  if (!requirement || !draft) return null;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    for (const step of steps) {
      if (!(state[step.key] ?? []).length) {
        setError(`请为「${step.label}」节点选择至少一位评审人`);
        return;
      }
    }
    setSubmitting(true);
    try {
      await onStart({ chain: steps.map((step) => ({ reviewers: state[step.key] ?? [] })), notifiers });
      toast(`已发起 ${requirement.code} 需求变更评审：${steps.map((step) => step.label).join(' → ')}`);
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
      title={`变更评审链 ${requirement.code}`}
      subtitle="按审批流定义的节点顺序评审；已带出各节点的默认候选人，可改选或加选，末节点通过后差异才会写回需求"
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            返回修改内容
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-change-flow-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Route size={14} />}
            提交变更评审
          </button>
        </>
      }
    >
      <form id="requirement-change-flow-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="req-flow-brief">
          <div>
            <span>变更原因</span>
            <p>{draft.reason}</p>
          </div>
          <div className="req-flow-brief-meta">
            <span>发起人 {actor?.name ?? ''}</span>
            <span>提出人 {requirement.proposer}</span>
            <span>{draft.changedCount} 项改动</span>
          </div>
        </div>

        <div className="req-flow-steps">
          {steps.map((step) => {
            const reviewers = state[step.key] ?? [];
            return (
              <div key={step.key} className="req-flow-step">
                <div className="req-flow-step-head">
                  <span className="req-flow-seq">{step.sequence}</span>
                  <div className="req-flow-step-title">
                    <strong>{step.label}</strong>
                    <p>{step.duty || step.focus || '给出通过或驳回结论'}</p>
                  </div>
                </div>
                {step.candidates.length ? (
                  <ReviewerFilterPicker
                    members={step.candidates}
                    value={reviewers}
                    placeholder="输入姓名或系统角色搜索该节点候选人"
                    onChange={(names) => setState((prev) => ({ ...prev, [step.key]: names }))}
                  />
                ) : (
                  <span className="req-flow-no-candidate">花名册中暂无具备评审权限的可选评审人</span>
                )}
              </div>
            );
          })}
        </div>

        <div className="req-flow-notify">
          <div className="req-flow-notify-head">
            <Users size={14} />
            <strong>结论知会人</strong>
            <span>变更生效后一并推送最终结论</span>
          </div>
          <ReviewerFilterPicker
            members={notifierOptions.map((member) => ({ name: member.name, role: roleOf(member.name) }))}
            value={notifiers}
            placeholder="输入姓名或系统角色搜索知会人"
            onChange={setNotifiers}
          />
        </div>

        <div className="req-flow-summary">
          <span className="req-flow-summary-label">评审顺序</span>
          <strong>{steps.map((step) => step.label).join(' → ')}</strong>
          <p>共 {steps.length} 个节点，任意节点驳回都会结束本次变更，需求保持原内容。</p>
          <p>{draft.projectNote}</p>
        </div>
      </form>
    </Modal>
  );
}
