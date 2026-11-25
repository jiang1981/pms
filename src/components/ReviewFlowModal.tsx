import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Route, SkipForward, Users } from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER, reviewEvidenceText, roleOf } from '../lib/constants';
import type { ControlSoftware, ReviewConfig, ReviewRoleConfig, SoftwareVersion } from '../lib/types';
import { MemberPicker } from './MemberPicker';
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

  const toggleSkip = (role: ReviewRoleConfig) => {
    setRoles((prev) => {
      const current = prev[role.key];
      return {
        ...prev,
        [role.key]: { ...current, skip: !current.skip, skipReason: current.skip ? '' : current.skipReason }
      };
    });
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
          <div className="mb-[14px] grid gap-[8px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[13px] py-[12px]">
            <div>
              <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[color:var(--ink-400)]">变更内容</span>
              <p className="mt-[3px] text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-700)]">{version.notes || '未填写变更内容'}</p>
            </div>
            <div className="flex flex-wrap gap-[4px_14px] pt-[8px] [border-top:1px_dashed_var(--line)]">
              <span className="text-[length:var(--text-meta)] font-medium tracking-[0] text-[color:var(--ink-500)]">发起人 {CURRENT_USER.name}（{roleOf(CURRENT_USER.name)}）</span>
              <span className="text-[length:var(--text-meta)] font-medium tracking-[0] text-[color:var(--ink-500)]">申请人 {version.operator}</span>
              <span className="text-[length:var(--text-meta)] font-medium tracking-[0] text-[color:var(--ink-500)]">计划发布 {version.releaseDate}</span>
            </div>
          </div>
        )}

        <div className="grid gap-[8px]">
          {config.roles.map((role) => {
            const state = roles[role.key] ?? { reviewers: [], skip: false, skipReason: '' };
            return (
              <div
                key={role.key}
                className={`grid gap-[9px] rounded-[10px] border border-[var(--line)] bg-[var(--surface)] px-[12px] py-[11px] transition-[border-color,background,opacity] duration-[160ms] ease-[ease] hover:border-[var(--line-strong)] ${
                  state.skip ? '!border-dashed !bg-[var(--surface-muted)] opacity-[0.85]' : ''
                }`}
              >
                <div className="grid grid-cols-[20px_minmax(0,1fr)_auto] items-start gap-[9px] max-[761px]:grid-cols-[20px_minmax(0,1fr)]">
                  <span className={`inline-flex h-[20px] w-[20px] items-center justify-center rounded-full bg-[var(--accent-50)] text-[length:var(--text-meta)] font-bold text-[color:var(--accent-700)] ${state.skip ? '!bg-[var(--surface-soft)] !text-[color:var(--ink-400)]' : ''}`}>{role.sequence}</span>
                  <div>
                    <strong className="block text-[11.5px] [font-weight:650] text-[color:var(--ink-900)]">{role.label}</strong>
                    <p className="mt-[2px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]">{role.focus} · 需确认：{role.checklist.join('；')}</p>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-[7px] max-[761px]:col-span-full max-[761px]:justify-start">
                    {reviewEvidenceText(role.evidence) && (
                      <span className="rounded-[5px] border border-[var(--warning-100)] bg-[var(--warning-50)] px-[7px] py-[2px] text-right text-[length:var(--text-meta)] font-semibold text-[color:var(--warning-700)]">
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
                    className="input !text-[length:var(--text-meta)]"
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
                  <div className="flex flex-wrap gap-[6px]">
                    {!role.candidates.length ? (
                      <span className="text-[length:var(--text-meta)] italic text-[color:var(--ink-400)]">该角色还没有可选评审人</span>
                    ) : (
                      <MemberPicker
                        members={role.candidates.map((c) => ({ name: c.name, role: c.role }))}
                        value={state.reviewers}
                        onChange={(v) => {
                          const names = v as string[];
                          // 复用 toggleReviewer 的同一更新逻辑
                          setRoles((prev) => {
                            const current = prev[role.key] ?? { reviewers: [], skip: false, skipReason: '' };
                            return { ...prev, [role.key]: { ...current, reviewers: names } };
                          });
                        }}
                        mode="multi"
                        placeholder={`输入姓名或角色搜索「${role.label}」评审人…`}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-[12px] grid gap-[9px] rounded-[10px] border border-[var(--info-100)] bg-[var(--info-50)] p-[12px]">
          <div className="flex items-center gap-[7px] text-[color:var(--info-700)]">
            <Users size={14} />
            <strong className="text-[11.5px] [font-weight:650]">下发通知人</strong>
            <span className="ml-auto text-[length:var(--text-meta)] text-[color:var(--info-600)]">顺序评审全部通过后，向这些人推送评审结论</span>
          </div>
          <div className="flex flex-wrap gap-[6px]">
            <MemberPicker
              members={config.notifiers.map((p) => ({ name: p.name, role: p.role || roleOf(p.name) }))}
              value={notifiers}
              onChange={(v) => setNotifiers(v as string[])}
              mode="multi"
              placeholder="输入姓名或角色搜索下发通知人…"
            />
          </div>
        </div>

        <div className="mt-[12px] grid gap-[4px] rounded-[10px] border border-dashed border-[var(--line-strong)] bg-[var(--surface-soft)] px-[12px] py-[11px]">
          {activeRoles.length ? (
            <>
              <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[color:var(--ink-400)]">评审顺序</span>
              <strong className="text-[11px] leading-[1.6] [font-weight:650] text-[color:var(--ink-900)]">{activeRoles.map((role) => role.label).join(' → ')}</strong>
              <p className="text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-500)]">
                共 {activeRoles.length} 个节点，同一节点多选评审人时任一人提交结论即可；
                任意节点驳回都会结束流程并通知发起人。
              </p>
            </>
          ) : (
            <strong className="text-[11px] leading-[1.6] [font-weight:650] text-[color:var(--ink-900)]">请至少保留一个评审角色节点</strong>
          )}
        </div>
      </form>
    </Modal>
  );
}
