import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Check, Route, SkipForward, Users } from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER, reviewEvidenceText, roleOf } from '../lib/constants';
import type { ControlSoftware, ReviewConfig, ReviewRoleConfig, SoftwareVersion } from '../lib/types';
import { Avatar, Modal, Spinner } from './ui';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  software: ControlSoftware;
  version: SoftwareVersion | null;
  config: ReviewConfig;
  onStarted: (software: ControlSoftware) => void;
}

interface NodeState {
  reviewers: string[];
  skip: boolean;
  skipReason: string;
}

function initialState(roles: ReviewRoleConfig[]) {
  const state: Record<string, NodeState> = {};
  roles.forEach((role) => {
    const allowed = new Set(role.candidates.map((candidate) => candidate.name));
    state[role.key] = {
      reviewers: role.defaultReviewers.filter((name) => allowed.has(name)),
      skip: false,
      skipReason: ''
    };
  });
  return state;
}

export default function ReviewFlowModal({
  open,
  onClose,
  software,
  version,
  config,
  onStarted
}: Props) {
  const [roles, setRoles] = useState(() => initialState(config.roles));
  const [notifiers, setNotifiers] = useState<string[]>(() =>
    Array.from(new Set([version?.operator ?? CURRENT_USER.name, software.owner]))
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    setRoles(initialState(config.roles));
    setNotifiers(Array.from(new Set([version?.operator ?? CURRENT_USER.name, software.owner])));
    setError('');
  }, [open, config, version, software]);

  const activeRoles = useMemo(
    () => config.roles.filter((role) => !roles[role.key]?.skip),
    [config.roles, roles]
  );

  const toggleReviewer = (role: ReviewRoleConfig, name: string) => {
    setRoles((prev) => {
      const current = prev[role.key] ?? { reviewers: [], skip: false, skipReason: '' };
      const next = current.reviewers.includes(name)
        ? current.reviewers.filter((item) => item !== name)
        : [...current.reviewers, name];
      return { ...prev, [role.key]: { ...current, reviewers: next } };
    });
  };

  const toggleSkip = (role: ReviewRoleConfig) => {
    setRoles((prev) => {
      const current = prev[role.key];
      return {
        ...prev,
        [role.key]: { ...current, skip: !current.skip, skipReason: current.skip ? '' : current.skipReason }
      };
    });
  };

  const toggleNotifier = (name: string) => {
    setNotifiers((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]
    );
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!version) return;
    setError('');

    const skippedRoles = config.roles.filter((role) => roles[role.key]?.skip);
    for (const role of skippedRoles) {
      if ((roles[role.key]?.skipReason ?? '').trim().length < 2) {
        setError(`跳过「${role.label}」需要写明原因`);
        return;
      }
    }
    for (const role of activeRoles) {
      if (!roles[role.key].reviewers.length) {
        setError(`请为「${role.label}」选择至少一位评审人，或跳过该角色`);
        return;
      }
    }
    if (!activeRoles.length) {
      setError('至少需要保留一个评审角色节点');
      return;
    }
    if (!notifiers.length) {
      setError('请至少选择一位下发通知人');
      return;
    }

    setSubmitting(true);
    try {
      const result = await api.startReviewFlow(software.id, version.id, {
        initiator: CURRENT_USER.name,
        notifiers,
        nodes: config.roles.map((role) => ({
          roleKey: role.key,
          reviewers: roles[role.key]?.reviewers ?? [],
          skip: Boolean(roles[role.key]?.skip),
          skipReason: roles[role.key]?.skipReason ?? ''
        }))
      });
      toast(
        `已发起 ${version.version} 的多角色评审，第一节点：${activeRoles[0].label}（${activeRoles
          .map((role) => role.label)
          .join(' → ')}）`
      );
      onStarted(result.software);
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
      title={`发起版本评审 ${version?.version ?? ''}`}
      subtitle={`${software.name} · 按审批流定义的节点顺序评审；已带出各节点的默认候选人，可改选或加选，评审人任一人提交结论即可`}
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="review-flow-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Route size={14} />}
            发起评审
          </button>
        </>
      }
    >
      <form id="review-flow-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        {version && (
          <div className="review-flow-brief">
            <div>
              <span>变更内容</span>
              <p>{version.notes || '未填写变更内容'}</p>
            </div>
            <div className="review-flow-brief-meta">
              <span>发起人 {CURRENT_USER.name}（{roleOf(CURRENT_USER.name)}）</span>
              <span>申请人 {version.operator}</span>
              <span>计划发布 {version.releaseDate}</span>
            </div>
          </div>
        )}

        <div className="review-flow-roles">
          {config.roles.map((role) => {
            const state = roles[role.key] ?? { reviewers: [], skip: false, skipReason: '' };
            return (
              <div
                key={role.key}
                className={`review-flow-role ${state.skip ? 'is-skip' : ''}`}
              >
                <div className="review-flow-role-head">
                  <span className="review-flow-seq">{role.sequence}</span>
                  <div className="review-flow-role-title">
                    <strong>{role.label}</strong>
                    <p>{role.focus} · 需确认：{role.checklist.join('；')}</p>
                  </div>
                  <div className="review-flow-role-tools">
                    {reviewEvidenceText(role.evidence) && (
                      <span className="review-flow-required">
                        {reviewEvidenceText(role.evidence)}
                      </span>
                    )}
                    <button
                      type="button"
                      className={`btn btn-sm ${state.skip ? 'btn-secondary' : 'btn-ghost'}`}
                      onClick={() => toggleSkip(role)}
                    >
                      <SkipForward size={13} />
                      {state.skip ? '已跳过' : '跳过该角色'}
                    </button>
                  </div>
                </div>

                {state.skip ? (
                  <input
                    className="input review-flow-skip-reason"
                    value={state.skipReason}
                    onChange={(event) =>
                      setRoles((prev) => ({
                        ...prev,
                        [role.key]: { ...prev[role.key], skipReason: event.target.value }
                      }))
                    }
                    placeholder={`填写跳过「${role.label}」的原因，将记入评审留痕`}
                  />
                ) : (
                  <div className="review-flow-people">
                    {role.candidates.map((candidate) => {
                      const checked = state.reviewers.includes(candidate.name);
                      return (
                        <button
                          type="button"
                          key={candidate.name}
                          className={`review-person-chip ${checked ? 'is-on' : ''}`}
                          title={
                            role.defaultReviewers.includes(candidate.name)
                              ? `${candidate.role} · 该节点默认候选人`
                              : candidate.role
                          }
                          onClick={() => toggleReviewer(role, candidate.name)}
                        >
                          <Avatar name={candidate.name} size={20} />
                          <span>{candidate.name}</span>
                          {checked && <Check size={12} />}
                        </button>
                      );
                    })}
                    {!role.candidates.length && (
                      <span className="review-flow-no-candidate">该角色还没有可选评审人</span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="review-flow-notify">
          <div className="review-flow-notify-head">
            <Users size={14} />
            <strong>下发通知人</strong>
            <span>顺序评审全部通过后，向这些人推送评审结论</span>
          </div>
          <div className="review-flow-people">
            {config.notifiers.map((person) => {
              const checked = notifiers.includes(person.name);
              return (
                <button
                  type="button"
                  key={person.name}
                  className={`review-person-chip ${checked ? 'is-on' : ''}`}
                  onClick={() => toggleNotifier(person.name)}
                  title={roleOf(person.name)}
                >
                  <Avatar name={person.name} size={20} />
                  <span>{person.name}</span>
                  {checked && <Check size={12} />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="review-flow-summary">
          {activeRoles.length ? (
            <>
              <span className="review-flow-summary-label">评审顺序</span>
              <strong>{activeRoles.map((role) => role.label).join(' → ')}</strong>
              <p>
                共 {activeRoles.length} 个节点，同一节点多选评审人时任一人提交结论即可；
                任意节点驳回都会结束流程并通知发起人。
              </p>
            </>
          ) : (
            <strong>请至少保留一个评审角色节点</strong>
          )}
        </div>
      </form>
    </Modal>
  );
}
