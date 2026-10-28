import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Check, Route, SkipForward, Users } from 'lucide-react';
import { api } from '../lib/api';
import { reviewEvidenceText, roleOf } from '../lib/constants';
import { formatDate } from '../lib/format';
import { useSession } from '../lib/session';
import type { Member, Requirement, RequirementFlowStep } from '../lib/types';
import { Avatar, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  requirement: Requirement | null;
  steps: RequirementFlowStep[];
  notifierOptions?: Member[];
  onStarted: () => void;
}

interface NodeState {
  reviewers: string[];
  skipped: boolean;
  skipReason: string;
}

function buildState(steps: RequirementFlowStep[], requirement: Requirement | null) {
  const draft = requirement?.reviewDraft ?? [];
  const state: Record<string, NodeState> = {};
  steps.forEach((step) => {
    const allowed = new Set(step.candidates.map((candidate) => candidate.name));
    // 提出人在录入/修改时预设的评审人优先，没有预设才用节点默认候选人
    const preset = (draft.find((item) => item.key === step.key)?.reviewers ?? []).filter((name) =>
      allowed.has(name)
    );
    state[step.key] = {
      reviewers: preset.length ? preset : step.defaultReviewers.filter((name) => allowed.has(name)),
      skipped: false,
      skipReason: ''
    };
  });
  return state;
}

export default function RequirementReviewFlowModal({
  open,
  onClose,
  requirement,
  steps,
  notifierOptions,
  onStarted
}: Props) {
  const { actor } = useSession();
  const initiator = actor?.name ?? '';
  const defaultNotifiers = Array.from(
    new Set([requirement?.proposer, requirement?.recipient].filter((name): name is string => Boolean(name)))
  );
  const [state, setState] = useState(() => buildState(steps, requirement));
  const [notifiers, setNotifiers] = useState<string[]>(defaultNotifiers);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    setState(buildState(steps, requirement));
    setNotifiers(defaultNotifiers);
    setError('');
  }, [open, steps, requirement]);

  const activeSteps = useMemo(
    () => steps.filter((step) => !state[step.key]?.skipped),
    [steps, state]
  );

  const toggleReviewer = (step: RequirementFlowStep, name: string) => {
    setState((prev) => {
      const current = prev[step.key] ?? { reviewers: [], skipped: false, skipReason: '' };
      const reviewers = current.reviewers.includes(name)
        ? current.reviewers.filter((item) => item !== name)
        : [...current.reviewers, name];
      return { ...prev, [step.key]: { ...current, reviewers } };
    });
  };

  const toggleSkip = (step: RequirementFlowStep) => {
    setState((prev) => {
      const current = prev[step.key];
      return { ...prev, [step.key]: { ...current, skipped: !current.skipped } };
    });
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!requirement) return;
    setError('');

    for (const step of steps) {
      const item = state[step.key];
      if (step.skippable && item?.skipped) {
        if (item.skipReason.trim().length < 2) {
          setError(`跳过「${step.label}」节点需要写明原因`);
          return;
        }
        continue;
      }
      if (!item?.reviewers.length) {
        setError(`请为「${step.label}」节点选择至少一位评审人${step.skippable ? '，或跳过该节点' : ''}`);
        return;
      }
    }
    if (!activeSteps.length) {
      setError('至少需要保留一个评审节点');
      return;
    }

    setSubmitting(true);
    try {
      await api.startRequirementReviewFlow(requirement.id, {
        chain: steps.map((step) => ({
          reviewers: state[step.key]?.reviewers ?? [],
          skipped: step.skippable && Boolean(state[step.key]?.skipped),
          skipReason: state[step.key]?.skipReason ?? ''
        })),
        notifiers
      });
      toast(
        `已发起 ${requirement.code} 的顺序评审：${activeSteps.map((step) => step.label).join(' → ')}`
      );
      onStarted();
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
      title={`发起需求评审 ${requirement?.code ?? ''}`}
      subtitle={
        requirement?.reviewDraft?.length
          ? '按审批流定义的节点顺序评审；已带出提出人预设的各节点评审人，可改选或加选，评审人任一人提交结论即可'
          : '按审批流定义的节点顺序评审；已带出各节点的默认候选人，可改选或加选，评审人任一人提交结论即可'
      }
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-flow-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Route size={14} />}
            发起评审
          </button>
        </>
      }
    >
      <form id="requirement-flow-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        {requirement && (
          <div className="req-flow-brief">
            <div>
              <span>需求背景</span>
              <p>{requirement.description || '未填写需求背景'}</p>
            </div>
            <div className="req-flow-brief-meta">
              <span>发起人 {initiator}</span>
              <span>提出人 {requirement.proposer}</span>
              <span>
                {requirement.category} · {requirement.priority}
                {requirement.expectedDate ? ` · 期望 ${formatDate(requirement.expectedDate)}` : ''}
              </span>
            </div>
          </div>
        )}

        <div className="req-flow-steps">
          {steps.map((step) => {
            const item = state[step.key] ?? { reviewers: [], skipped: false, skipReason: '' };
            return (
              <div key={step.key} className={`req-flow-step ${item.skipped ? 'is-skip' : ''}`}>
                <div className="req-flow-step-head">
                  <span className="req-flow-seq">{step.sequence}</span>
                  <div className="req-flow-step-title">
                    <strong>{step.label}</strong>
                    <p>{step.duty || step.focus || '给出通过或驳回结论'}</p>
                  </div>
                  <div className="req-flow-step-tools">
                    {reviewEvidenceText(step.evidence) && (
                      <span className="req-flow-required">{reviewEvidenceText(step.evidence)}</span>
                    )}
                    {step.skippable && (
                      <button
                        type="button"
                        className={`btn btn-sm ${item.skipped ? 'btn-secondary' : 'btn-ghost'}`}
                        onClick={() => toggleSkip(step)}
                      >
                        <SkipForward size={13} />
                        {item.skipped ? '已跳过' : '跳过该节点'}
                      </button>
                    )}
                  </div>
                </div>

                {item.skipped ? (
                  <input
                    className="input req-flow-skip-reason"
                    value={item.skipReason}
                    onChange={(event) =>
                      setState((prev) => ({
                        ...prev,
                        [step.key]: { ...prev[step.key], skipReason: event.target.value }
                      }))
                    }
                    placeholder={`填写跳过「${step.label}」的原因，将记入评审留痕`}
                  />
                ) : (
                  <div className="req-flow-people">
                    {step.candidates.map((candidate) => {
                      const checked = item.reviewers.includes(candidate.name);
                      return (
                        <button
                          type="button"
                          key={candidate.name}
                          className={`req-person-chip ${checked ? 'is-on' : ''}`}
                          onClick={() => toggleReviewer(step, candidate.name)}
                          title={
                            step.defaultReviewers.includes(candidate.name)
                              ? `${candidate.role} · 该节点默认候选人`
                              : candidate.role
                          }
                        >
                          <Avatar name={candidate.name} size={20} />
                          <span>{candidate.name}</span>
                          {checked && <Check size={12} />}
                        </button>
                      );
                    })}
                    {!step.candidates.length && (
                      <span className="req-flow-no-candidate">
                        {step.candidateSource === 'projectOwner'
                          ? '未找到该项目的负责人，请确认负责人已开通账号'
                          : '花名册中暂无具备评审权限的可选评审人，请在系统设置中调整账号权限'}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {(notifierOptions ?? []).length > 0 && (
          <div className="req-flow-notify">
            <div className="req-flow-notify-head">
              <Users size={14} />
              <strong>结论知会人</strong>
              <span>评审链路走完后，向这些人推送最终结论</span>
            </div>
            <div className="req-flow-people">
              {(notifierOptions ?? []).map((member) => {
                const checked = notifiers.includes(member.name);
                return (
                  <button
                    type="button"
                    key={member.name}
                    className={`req-person-chip ${checked ? 'is-on' : ''}`}
                    onClick={() =>
                      setNotifiers((prev) =>
                        prev.includes(member.name)
                          ? prev.filter((item) => item !== member.name)
                          : [...prev, member.name]
                      )
                    }
                    title={roleOf(member.name)}
                  >
                    <Avatar name={member.name} size={20} />
                    <span>{member.name}</span>
                    {checked && <Check size={12} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="req-flow-summary">
          {activeSteps.length ? (
            <>
              <span className="req-flow-summary-label">评审顺序</span>
              <strong>{activeSteps.map((step) => step.label).join(' → ')}</strong>
              <p>
                共 {activeSteps.length} 个节点，任意节点驳回都会结束流程并通知提出人。
              </p>
            </>
          ) : (
            <strong>请至少保留一个评审节点</strong>
          )}
        </div>
      </form>
    </Modal>
  );
}
