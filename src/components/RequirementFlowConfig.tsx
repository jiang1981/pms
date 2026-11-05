import { forwardRef, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { AlertCircle, SkipForward, Users } from 'lucide-react';
import { reviewEvidenceText, roleOf } from '../lib/constants';
import { useSession } from '../lib/session';
import type { Member, RequirementFlowStep } from '../lib/types';
import type { RequirementFlowStartInput } from '../lib/api';
import { MemberPicker } from './MemberPicker';

export interface RequirementFlowBrief {
  code?: string;
  title?: string;
  description: string;
  category: string;
  priority: string;
  expectedDate?: string;
  proposer: string;
}

export interface RequirementFlowConfigHandle {
  validate: () => RequirementFlowStartInput | null;
}

interface NodeState {
  reviewers: string[];
  skipped: boolean;
  skipReason: string;
}

function buildState(steps: RequirementFlowStep[]): Record<string, NodeState> {
  return steps.reduce<Record<string, NodeState>>((state, step) => {
    const allowed = new Set(step.candidates.map((candidate) => candidate.name));
    state[step.key] = {
      reviewers: step.defaultReviewers.filter((name) => allowed.has(name)),
      // 通知节点不做跳过选择，到达即自动完成
      skipped: false,
      skipReason: ''
    };
    return state;
  }, {});
}

export interface RequirementFlowConfigProps {
  steps: RequirementFlowStep[];
  notifierOptions?: Member[];
  /** 默认知会人；不传时回退到提出人 */
  notifierDefaults?: string[];
  /** 是否允许跳过节点（变更场景不允许 skip） */
  allowSkip?: boolean;
  /** 顶部展示的需求/变更摘要 */
  brief?: RequirementFlowBrief | null;
  /** 外部强制重置 key：变化时重建内部状态 */
  resetKey?: string | number;
}

const RequirementFlowConfig = forwardRef<RequirementFlowConfigHandle, RequirementFlowConfigProps>(
  ({ steps, notifierOptions, notifierDefaults, allowSkip = true, brief, resetKey }, ref) => {
    const { actor } = useSession();
    const initiator = actor?.name ?? '';
    const defaultNotifiers = useMemo(
      () => notifierDefaults ?? (brief?.proposer ? [brief.proposer] : []),
      [notifierDefaults, brief?.proposer]
    );

    const [state, setState] = useState<Record<string, NodeState>>(() => buildState(steps));
    const [notifiers, setNotifiers] = useState<string[]>(defaultNotifiers);
    const [error, setError] = useState('');

    // steps 加载完成、resetKey 变更、或默认知会人变化时重建内部状态
    useEffect(() => {
      setState(buildState(steps));
      setNotifiers(defaultNotifiers);
      setError('');
    }, [steps, resetKey, defaultNotifiers]);

    const activeSteps = useMemo(
      () => steps.filter((step) => (allowSkip ? !state[step.key]?.skipped : true)),
      [steps, state, allowSkip]
    );

    const toggleSkip = (step: RequirementFlowStep) => {
      setState((prev) => {
        const current = prev[step.key];
        return { ...prev, [step.key]: { ...current, skipped: !current.skipped } };
      });
    };

    useImperativeHandle(ref, () => ({
      validate: () => {
        for (const step of steps) {
          const item = state[step.key];
          if (step.nodeType === 'notify') {
            if (!item?.reviewers.length) {
              setError(`请为通知节点「${step.label}」选择至少一位通知对象`);
              return null;
            }
            continue;
          }
          if (allowSkip && step.skippable && item?.skipped) {
            if (item.skipReason.trim().length < 2) {
              setError(`跳过「${step.label}」节点需要写明原因`);
              return null;
            }
            continue;
          }
          if (!item?.reviewers.length) {
            setError(`请为「${step.label}」节点选择至少一位评审人${allowSkip && step.skippable ? '，或跳过该节点' : ''}`);
            return null;
          }
        }
        if (allowSkip && !activeSteps.some((step) => step.nodeType !== 'notify')) {
          setError('至少需要保留一个审批节点');
          return null;
        }
        setError('');
        return {
          chain: steps.map((step) => ({
            reviewers: state[step.key]?.reviewers ?? [],
            skipped: allowSkip && step.skippable && Boolean(state[step.key]?.skipped),
            skipReason: state[step.key]?.skipReason ?? ''
          })),
          notifiers
        };
      }
    }));

    return (
      <div className="req-flow-config">
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        {brief && (
          <div className="req-flow-brief">
            <div>
              <span>{brief.title ? '需求标题' : '需求背景'}</span>
              <p>{brief.title || brief.description || '未填写需求背景'}</p>
            </div>
            <div className="req-flow-brief-meta">
              <span>发起人 {initiator}</span>
              <span>提出人 {brief.proposer}</span>
              <span>
                {brief.category} · {brief.priority}
                {brief.expectedDate ? ` · 期望 ${brief.expectedDate}` : ''}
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
                    <p>
                      {step.nodeType === 'notify'
                        ? '到达即自动通知，不阻塞流程、无需决策'
                        : step.duty || step.focus || '给出通过或驳回结论'}
                    </p>
                  </div>
                  <div className="req-flow-step-tools">
                    {step.nodeType === 'notify' ? (
                      <span className="req-flow-required">通知节点</span>
                    ) : null}
                    {step.nodeType !== 'notify' && reviewEvidenceText(step.evidence) && (
                      <span className="req-flow-required">{reviewEvidenceText(step.evidence)}</span>
                    )}
                    {step.nodeType !== 'notify' && allowSkip && step.skippable && (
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
                ) : step.candidates.length ? (
                  <MemberPicker
                    members={step.candidates}
                    value={item.reviewers}
                    placeholder={
                      step.nodeType === 'notify'
                        ? '选择通知对象，流程到达该节点时自动通知'
                        : '输入姓名或系统角色搜索该节点候选人'
                    }
                    onChange={(names) =>
                      setState((prev) => ({
                        ...prev,
                        [step.key]: { ...prev[step.key], reviewers: names as string[] }
                      }))
                    }
                  />
                ) : (
                  <span className="req-flow-no-candidate">
                    {step.nodeType === 'notify'
                      ? '花名册中暂无可选通知对象，请先在系统设置中维护成员'
                      : step.candidateSource === 'projectOwner'
                        ? '未找到该项目的负责人，请确认负责人已开通账号'
                        : '花名册中暂无具备评审权限的可选评审人，请在系统设置中调整账号权限'}
                  </span>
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
            <MemberPicker
              members={(notifierOptions ?? []).map((member) => ({ name: member.name, role: roleOf(member.name) }))}
              value={notifiers}
              placeholder="输入姓名或系统角色搜索知会人"
              onChange={(names) => setNotifiers(names as string[])}
            />
          </div>
        )}

        <div className="req-flow-summary">
          {activeSteps.length ? (
            <>
              <span className="req-flow-summary-label">评审顺序</span>
              <strong>
                {activeSteps.map((step) => (step.nodeType === 'notify' ? `通知 · ${step.label}` : step.label)).join(' → ')}
              </strong>
              <p>
                共 {activeSteps.length} 个节点，任意审批节点驳回都会结束流程并通知提出人；通知节点到达即自动完成并推进。
              </p>
            </>
          ) : (
            <strong>请至少保留一个评审节点</strong>
          )}
        </div>
      </div>
    );
  }
);

RequirementFlowConfig.displayName = 'RequirementFlowConfig';

export default RequirementFlowConfig;
