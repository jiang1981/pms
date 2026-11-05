import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  GitBranch,
  ListChecks,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2
} from 'lucide-react';
import { api, type FlowStepInput } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { MemberPicker } from '../components/MemberPicker';
import type { FlowStep, FlowView } from '../lib/types';
import { Badge, ErrorBlock, FormField, LoadingBlock, Modal, PageHeader } from '../components/ui';
import './system.css';

type DraftStep = FlowStep & { keyDraft: string };

function toDraft(flow: FlowView): DraftStep[] {
  return flow.steps.map((step) => ({
    ...step,
    checklist: [...step.checklist],
    defaultReviewers: [...step.defaultReviewers],
    keyDraft: step.key
  }));
}

function toInput(steps: DraftStep[]): FlowStepInput[] {
  return steps.map((step, index) => ({
    key: step.keyDraft.trim(),
    label: step.label.trim(),
    sequence: index + 1,
    duty: step.duty,
    candidateSource: step.candidateSource,
    requiredPermission: step.requiredPermission,
    defaultReviewers: step.defaultReviewers,
    skippable: step.skippable,
    active: true,
    nodeType: step.nodeType,
    checklist: step.checklist.map((item) => item.trim()).filter(Boolean),
    evidence: {
      attachmentRequired: step.evidence.attachmentRequired.trim(),
      trial: step.evidence.trial
    }
  }));
}

function permissionLabel(options: { key: string; label: string }[], key: string) {
  if (!key) return '不限';
  return options.find((option) => option.key === key)?.label || key;
}

const MAX_DEFAULT_REVIEWERS = 5;

export default function Flows() {
  const { can } = useSession();
  const { toast } = useToast();
  const { data, loading, error, reload } = useApi(() => api.getFlows(), []);
  const [activeKey, setActiveKey] = useState('requirement');
  const [draft, setDraft] = useState<DraftStep[]>([]);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState<FlowView | null>(null);

  const flows = data?.flows || [];
  const flow = useMemo(
    () => flows.find((item) => item.key === activeKey) || flows[0] || null,
    [flows, activeKey]
  );
  const flowSignature = flow ? JSON.stringify(flow.steps) : '';

  useEffect(() => {
    if (!flow) return;
    if (flow.key !== activeKey) setActiveKey(flow.key);
    setDraft(toDraft(flow));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowSignature]);

  const editable = can('system:flow');

  if (loading) return <LoadingBlock label="正在读取审批流配置…" />;
  if (error) return <ErrorBlock message={error} onRetry={reload} />;
  if (!flow) return <ErrorBlock message="暂无可编辑的审批流" />;

  const dirty =
    JSON.stringify(toInput(draft)) !== JSON.stringify(toInput(toDraft(flow)));

  const update = (index: number, patch: Partial<DraftStep>) => {
    setDraft((current) => current.map((step, position) => (position === index ? { ...step, ...patch } : step)));
  };

  const move = (index: number, delta: number) => {
    setDraft((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const remove = (index: number) => {
    setDraft((current) => current.filter((_, position) => position !== index));
  };

  const addStep = (nodeType: FlowStep['nodeType']) => {
    const stamp = Date.now().toString(36);
    const notifyNode = nodeType === 'notify';
    setDraft((current) => [
      ...current,
      {
        key: `step${stamp}`,
        keyDraft: `step${stamp}`,
        label: notifyNode ? '新通知节点' : '新评审节点',
        sequence: current.length + 1,
        duty: '',
        candidateSource: 'member',
        requiredPermission: '',
        defaultReviewers: [],
        skippable: notifyNode ? false : true,
        active: true,
        nodeType,
        checklist: [],
        evidence: { attachmentRequired: '', trial: 'none' }
      }
    ]);
  };

  const save = async () => {
    setSaving(true);
    try {
      const result = await api.updateFlow(flow.key, toInput(draft));
      await reload();
      setDraft(toDraft(result.flow));
      toast(`「${flow.label}」已更新，进行中的流程保持原节点快照`);
    } catch (saveError) {
      toast((saveError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    if (!resetting) return;
    setSaving(true);
    try {
      const result = await api.resetFlow(resetting.key);
      setDraft(toDraft(result.flow));
      setResetting(null);
      await reload();
      toast(`「${resetting.label}」已恢复默认链路`);
    } catch (resetError) {
      toast((resetError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page system-page flows-page">
      <PageHeader
        eyebrow="系统设置"
        title="审批流设置"
        description="维护需求评审、项目变更、工控软件发布的节点链路、评审要点与证据要求。节点分审批节点与通知节点：通知节点到达即自动完成、只发通知不阻塞流程。调整只影响新发起的流程，进行中的流程保留当时快照。"
        actions={
          <div className="flow-header-actions">
            <button className="btn btn-secondary" onClick={() => setResetting(flow)} disabled={!editable}>
              <RotateCcw size={15} />
              恢复默认
            </button>
            <button
              className="btn btn-primary"
              disabled={!editable || !dirty || saving}
              onClick={save}
            >
              <Save size={15} />
              保存变更
            </button>
          </div>
        }
      />

      <div className="panel flow-toolbar">
        <div className="segmented flow-tabs">
          {flows.map((item) => (
            <button
              key={item.key}
              className={item.key === flow.key ? 'active' : ''}
              onClick={() => setActiveKey(item.key)}
            >
              {item.label}
              <span className="count">{item.steps.length}</span>
              {item.modified ? <em className="flow-modified">已自定义</em> : null}
            </button>
          ))}
        </div>
      </div>

      <div className="flow-summary panel">
        <div>
          <h2>{flow.label}</h2>
          <p>{flow.description}</p>
        </div>
        <div className="flow-chain-col">
          <div className="flow-chain">
            {draft.map((step, index) => (
              <span className="chain-step" key={`${step.key}-${index}`}>
                {index > 0 ? <ArrowRight size={13} className="chain-arrow" aria-hidden="true" /> : null}
                <span className={`chain-node ${step.running ? 'running' : ''}`}>
                  <b>{index + 1}</b>
                  {step.nodeType === 'notify' ? '通知 · ' : ''}
                  {step.label}
                  {step.running ? <em>{step.running} 个在跑</em> : null}
                </span>
              </span>
            ))}
          </div>
        </div>
        {dirty ? <Badge tone="warning">有未保存修改</Badge> : flow.modified ? <Badge tone="info">已自定义</Badge> : <Badge tone="neutral">默认链路</Badge>}
      </div>

      {!editable ? (
        <div className="panel flow-readonly">
          <ShieldAlert size={16} />
          <span>当前角色没有「审批流设置」权限，仅可查看链路。请让系统管理员在角色设置中开放。</span>
        </div>
      ) : null}

      <div className="flow-steps">
        {draft.map((step, index) => (
          <section className="panel flow-step" key={`${step.key}-${index}`}>
            <header className="flow-step-head">
              <span className="flow-sequence">{index + 1}</span>
              <div className="flow-step-title">
                <input
                  className="input flow-label-input"
                  value={step.label}
                  disabled={!editable}
                  onChange={(event) => update(index, { label: event.target.value })}
                />
                <span className="flow-step-meta">
                  {step.nodeType === 'notify'
                    ? `通知节点 · 通知对象 ${step.defaultReviewers.length} 人`
                    : `${step.candidateSource === 'projectOwner' ? '项目负责人' : '阶段命名，评审人由提出人挑选'}${
                        step.defaultReviewers.length ? ` · 默认 ${step.defaultReviewers.join('、')}` : ''
                      } · ${permissionLabel(data?.permissionOptions || [], step.requiredPermission)}`}
                </span>
              </div>
              <div className="flow-step-tools">
                <Badge tone={step.nodeType === 'notify' ? 'info' : 'neutral'}>
                  {step.nodeType === 'notify' ? '通知节点' : '审批节点'}
                </Badge>
                {step.skippable && step.nodeType !== 'notify' ? <Badge tone="neutral">可跳过</Badge> : null}
                {editable ? (
                  <>
                    <button
                      className="icon-button"
                      aria-label="上移"
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp size={15} />
                    </button>
                    <button
                      className="icon-button"
                      aria-label="下移"
                      disabled={index === draft.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown size={15} />
                    </button>
                    <button className="icon-button" aria-label="删除节点" onClick={() => remove(index)}>
                      <Trash2 size={15} />
                    </button>
                  </>
                ) : null}
              </div>
            </header>

            <div className="form-grid flow-step-grid">
              <FormField label="节点标识" hint="保存后作为流程快照的 roleKey">
                <input
                  className="input"
                  value={step.keyDraft}
                  disabled={!editable}
                  onChange={(event) => update(index, { keyDraft: event.target.value })}
                />
              </FormField>
              {step.nodeType !== 'notify' ? (
                <>
                  <FormField label="候选人来源" hint="评审人不按岗位预筛，由提出人在发起时挑选">
                    <select
                      className="select"
                      value={step.candidateSource}
                      disabled={!editable}
                      onChange={(event) =>
                        update(index, { candidateSource: event.target.value as FlowStep['candidateSource'] })
                      }
                    >
                      <option value="member">阶段命名（全体花名册成员可选）</option>
                      <option value="projectOwner">按项目负责人</option>
                    </select>
                  </FormField>
                  <FormField label="所需权限" hint="只有拥有该权限的启用账号才会成为候选">
                    <select
                      className="select"
                      value={step.requiredPermission}
                      disabled={!editable}
                      onChange={(event) => update(index, { requiredPermission: event.target.value })}
                    >
                      {(data?.permissionOptions || []).map((option) => (
                        <option key={option.key} value={option.key}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </FormField>
                </>
              ) : null}
              <FormField
                label={step.nodeType === 'notify' ? '通知对象' : '默认候选人'}
                hint={
                  step.nodeType === 'notify'
                    ? '通知节点到达后自动给这些人发通知，不阻塞流程、无需任何人决策'
                    : '发起评审时该节点自动带上这些人，最多 5 位；提出人仍可改选、加选或全部换掉'
                }
                span={2}
              >
                <div className="flow-defaults">
                  {step.nodeType !== 'notify' && step.candidateSource === 'projectOwner' ? (
                    <p className="flow-defaults-note">该节点由项目负责人审批，不设默认候选人</p>
                  ) : (
                    <>
                      <MemberPicker
                        members={data?.members || []}
                        value={step.defaultReviewers}
                        disabled={!editable}
                        max={MAX_DEFAULT_REVIEWERS}
                        disabledHint={
                          step.nodeType === 'notify' ? '当前身份不可调整通知对象' : '当前身份不可调整默认候选人'
                        }
                        onChange={(names) =>
                          update(index, {
                            defaultReviewers: (names as string[]).slice(0, MAX_DEFAULT_REVIEWERS)
                          })
                        }
                      />
                      <p className="flow-defaults-note">
                        {step.defaultReviewers.length
                          ? `已选 ${step.defaultReviewers.length} 位：${step.defaultReviewers.join('、')}`
                          : step.nodeType === 'notify'
                            ? '未选通知对象，发起流程时需补充'
                            : '未设默认候选人，发起时由提出人自己挑选'}
                      </p>
                    </>
                  )}
                </div>
              </FormField>
              {step.nodeType !== 'notify' ? (
                <>
                  <FormField label="节点职责 / 确认重点" span={2}>
                    <input
                      className="input"
                      placeholder="一句话说明该节点把关什么"
                      value={step.duty}
                      disabled={!editable}
                      onChange={(event) => update(index, { duty: event.target.value })}
                    />
                  </FormField>
                  <FormField label="通过需上传的证据" hint="留空表示不需要附件" span={2}>
                    <input
                      className="input"
                      placeholder="例如：系统测试报告 / 试流报告"
                      value={step.evidence.attachmentRequired}
                      disabled={!editable}
                      onChange={(event) =>
                        update(index, {
                          evidence: { ...step.evidence, attachmentRequired: event.target.value }
                        })
                      }
                    />
                  </FormField>
                </>
              ) : null}
            </div>

            {step.nodeType !== 'notify' ? (
              <>
                <div className="flow-switches">
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={step.skippable}
                      disabled={!editable}
                      onChange={(event) => update(index, { skippable: event.target.checked })}
                    />
                    <span>发起时允许跳过</span>
                  </label>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={step.evidence.trial === 'required'}
                      disabled={!editable}
                      onChange={(event) =>
                        update(index, {
                          evidence: { ...step.evidence, trial: event.target.checked ? 'required' : 'none' }
                        })
                      }
                    />
                    <span>通过需提交试流结论</span>
                  </label>
                  {step.running ? (
                    <span className="flow-running">
                      <GitBranch size={13} />
                      {step.running} 个流程正停在该节点，暂时不能删除
                    </span>
                  ) : null}
                </div>

                <div className="flow-checklist">
                  <div className="flow-checklist-head">
                    <ListChecks size={15} />
                    <strong>评审要点清单</strong>
                    <span>{step.checklist.length} 项 · 通过前需逐项确认</span>
                    {editable ? (
                      <button
                        className="btn btn-ghost btn-sm"
                        disabled={step.checklist.length >= 8}
                        onClick={() => update(index, { checklist: [...step.checklist, ''] })}
                      >
                        <Plus size={13} />
                        添加要点
                      </button>
                    ) : null}
                  </div>
                  {step.checklist.map((item, itemIndex) => (
                    <div className="checklist-row" key={itemIndex}>
                      <input
                        className="input"
                        value={item}
                        disabled={!editable}
                        placeholder="例如：已把测试结果上传至 SVN 目录"
                        onChange={(event) =>
                          update(index, {
                            checklist: step.checklist.map((value, position) =>
                              position === itemIndex ? event.target.value : value
                            )
                          })
                        }
                      />
                      {editable ? (
                        <button
                          className="icon-button"
                          aria-label="删除要点"
                          onClick={() =>
                            update(index, { checklist: step.checklist.filter((_, position) => position !== itemIndex) })
                          }
                        >
                          <Trash2 size={14} />
                        </button>
                      ) : null}
                    </div>
                  ))}
                  {!step.checklist.length ? (
                    <p className="checklist-empty">未配置要点，评审人只需给出结论。</p>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="flow-switches">
                {step.running ? (
                  <span className="flow-running">
                    <GitBranch size={13} />
                    {step.running} 个流程正停在该节点，暂时不能删除
                  </span>
                ) : null}
                <span className="flow-running">通知节点到达即自动完成，不需要任何人审批</span>
              </div>
            )}
          </section>
        ))}

        {editable ? (
          <div className="flow-header-actions">
            <button
              className="btn btn-secondary flow-add"
              disabled={draft.length >= 8}
              onClick={() => addStep('approval')}
            >
              <Plus size={15} />
              新增审批节点（最多 8 个，当前 {draft.length} 个）
            </button>
            <button
              className="btn btn-secondary flow-add"
              disabled={draft.length >= 8}
              onClick={() => addStep('notify')}
            >
              <Plus size={15} />
              新增通知节点
            </button>
          </div>
        ) : null}
      </div>

      <Modal
        open={Boolean(resetting)}
        onClose={() => setResetting(null)}
        title="恢复默认审批流"
        width={460}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setResetting(null)}>
              取消
            </button>
            <button className="btn btn-danger" disabled={saving} onClick={reset}>
              {saving ? '恢复中…' : '确认恢复'}
            </button>
          </>
        }
      >
        <p className="system-confirm">
          <RotateCcw size={18} />
          「{resetting?.label}」的自定义节点将被默认链路覆盖，进行中的流程不受影响。
        </p>
      </Modal>
    </div>
  );
}
