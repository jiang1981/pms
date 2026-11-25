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
import { Select } from '../components/ui/select';
import type { FlowStep, FlowView } from '../lib/types';
import { Badge, ErrorBlock, FormField, LoadingBlock, Modal, PageHeader } from '../components/ui';
import { Checkbox } from '../components/ui/checkbox';

const headerActionsClass = 'flex flex-wrap gap-2';
const toolbarClass =
  'panel mb-[14px] flex items-center gap-[18px] rounded-[12px]! px-[13px] py-[10px] shadow-[var(--shadow-sm)]!';
const toolbarSegmentedClass =
  'segmented segmented-strip flex-wrap!';
const tabButtonClass = 'gap-[7px]!';
const flowModifiedClass =
  'rounded-full bg-[var(--gold-100)] px-[6px] py-px text-[length:var(--text-meta)] not-italic font-[600] text-[var(--gold-700)]';
const summaryClass =
  'panel mb-[18px] grid grid-cols-[260px_minmax(0,1fr)_auto] items-center gap-[18px] px-5 py-4 max-[1181px]:grid-cols-1';
const summaryTitleClass =
  'm-0 [font-family:var(--font-display)] text-[14px] text-[color:var(--ink-900)]';
const summaryDescClass = 'mb-0 mt-[5px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
const chainColClass = 'min-w-0';
const chainClass =
  'flex flex-nowrap items-center gap-[5px] overflow-x-auto pb-1 [scrollbar-width:thin]';
const chainStepClass = 'inline-flex shrink-0 items-center gap-[5px]';
const chainArrowClass = 'text-[var(--ink-300)]';
const chainNodeClass =
  'inline-flex items-center gap-[6px] whitespace-nowrap rounded-full border border-[var(--accent-200)] bg-[var(--accent-50)] py-[5px] pl-[6px] pr-[11px] text-[length:var(--text-meta)] font-[600] text-[color:var(--ink-800)]';
const chainNodeRunningClass = 'border-[#e2c88f] bg-[#fbf5e8]';
const chainIndexClass =
  'inline-flex h-[17px] w-[17px] items-center justify-center rounded-full bg-[var(--accent-600)] text-[length:var(--text-meta)] text-white';
const chainIndexRunningClass = 'bg-[var(--gold-600)]';
const chainRunningClass = 'not-italic text-[length:var(--text-meta)] text-[var(--gold-700)]';
const readonlyClass =
  'panel mb-4 flex items-center gap-[9px] px-4 py-[13px] text-[11px] text-[color:var(--ink-600)] [&_svg]:text-[var(--gold-600)]';
const stepsClass = 'flex flex-col gap-[14px]';
const stepClass = 'p-[16px_18px_18px]';
const stepHeadClass = 'flex items-start gap-3 border-b border-[var(--line)] pb-[14px]';
const sequenceClass =
  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--accent-50)] [font-family:var(--font-display)] text-[13px] font-bold text-[var(--accent-600)]';
const stepTitleClass = 'flex min-w-0 flex-1 flex-col gap-1';
const labelInputClass =
  'input border-0! bg-transparent! pl-0! [font-family:var(--font-display)] text-[14px]! font-bold text-[color:var(--ink-900)]! shadow-none! focus:rounded-none! focus:border-b! focus:border-[var(--accent-200)]! focus:bg-transparent! focus:shadow-none!';
const stepMetaClass = 'pl-px text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const stepToolsClass = 'flex shrink-0 items-center gap-[6px]';
const defaultsClass = 'grid gap-[7px]';
const defaultsNoteClass = 'm-0 text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const switchesClass =
  'mt-1 flex flex-wrap items-center gap-4 rounded-[11px] border border-[var(--line)] bg-[var(--field-bg)] px-[13px] py-[11px]';
const switchClass =
  'inline-flex cursor-pointer items-center gap-2 text-[length:var(--text-meta)] text-[color:var(--ink-700)] has-[button:disabled]:cursor-default has-[button:disabled]:opacity-60';
const runningClass = 'ml-auto inline-flex items-center gap-[5px] text-[length:var(--text-meta)] text-[var(--gold-700)]';
const checklistClass = 'mt-[14px]';
const checklistHeadClass =
  'flex items-center gap-2 text-[color:var(--ink-900)] [&_.btn]:ml-auto';
const checklistTitleClass = 'text-[11px] font-bold tracking-[0.05em]';
const checklistHintClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const checklistRowClass = 'mt-2 flex items-center gap-2';
const checklistEmptyClass = 'mb-0 mt-[9px] text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const flowAddClass = 'self-start';
const confirmClass =
  'm-0 flex items-start gap-[10px] text-[11.5px] leading-[1.7] text-[color:var(--ink-700)] [&_svg]:mt-[2px] [&_svg]:shrink-0 [&_svg]:text-[var(--danger-600)]';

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
    <div className="page">
      <PageHeader
        eyebrow="系统设置"
        title="审批流设置"
        description="维护需求评审、项目变更、工控软件发布的节点链路、评审要点与证据要求。节点分审批节点与通知节点：通知节点到达即自动完成、只发通知不阻塞流程。调整只影响新发起的流程，进行中的流程保留当时快照。"
        actions={
          <div className={headerActionsClass}>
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

      <div className={toolbarClass}>
        <div className={toolbarSegmentedClass}>
          {flows.map((item) => (
            <button
              key={item.key}
              className={`${tabButtonClass} ${item.key === flow.key ? 'active' : ''}`}
              onClick={() => setActiveKey(item.key)}
            >
              {item.label}
              <span className="count">{item.steps.length}</span>
              {item.modified ? <em className={flowModifiedClass}>已自定义</em> : null}
            </button>
          ))}
        </div>
      </div>

      <div className={`panel ${summaryClass}`}>
        <div>
          <h2 className={summaryTitleClass}>{flow.label}</h2>
          <p className={summaryDescClass}>{flow.description}</p>
        </div>
        <div className={chainColClass}>
          <div className={chainClass}>
            {draft.map((step, index) => (
              <span className={chainStepClass} key={`${step.key}-${index}`}>
                {index > 0 ? (
                  <ArrowRight size={13} className={chainArrowClass} aria-hidden="true" />
                ) : null}
                <span className={`${chainNodeClass} ${step.running ? chainNodeRunningClass : ''}`}>
                  <b className={`${chainIndexClass} ${step.running ? chainIndexRunningClass : ''}`}>
                    {index + 1}
                  </b>
                  {step.nodeType === 'notify' ? '通知 · ' : ''}
                  {step.label}
                  {step.running ? <em className={chainRunningClass}>{step.running} 个在跑</em> : null}
                </span>
              </span>
            ))}
          </div>
        </div>
        {dirty ? <Badge tone="warning">有未保存修改</Badge> : flow.modified ? <Badge tone="info">已自定义</Badge> : <Badge tone="neutral">默认链路</Badge>}
      </div>

      {!editable ? (
        <div className={`panel ${readonlyClass}`}>
          <ShieldAlert size={16} />
          <span>当前角色没有「审批流设置」权限，仅可查看链路。请让系统管理员在角色设置中开放。</span>
        </div>
      ) : null}

      <div className={stepsClass}>
        {draft.map((step, index) => (
          <section className={`panel ${stepClass}`} key={`${step.key}-${index}`}>
            <header className={stepHeadClass}>
              <span className={sequenceClass}>{index + 1}</span>
              <div className={stepTitleClass}>
                <input
                  className={`input ${labelInputClass}`}
                  value={step.label}
                  disabled={!editable}
                  onChange={(event) => update(index, { label: event.target.value })}
                />
                <span className={stepMetaClass}>
                  {step.nodeType === 'notify'
                    ? `通知节点 · 通知对象 ${step.defaultReviewers.length} 人`
                    : `${step.candidateSource === 'projectOwner' ? '项目负责人' : '阶段命名，评审人由提出人挑选'}${
                        step.defaultReviewers.length ? ` · 默认 ${step.defaultReviewers.join('、')}` : ''
                      } · ${permissionLabel(data?.permissionOptions || [], step.requiredPermission)}`}
                </span>
              </div>
              <div className={stepToolsClass}>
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

            <div className="form-grid mt-[14px]">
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
                    <Select
                      value={step.candidateSource}
                      disabled={!editable}
                      options={[
                        { value: 'member', label: '阶段命名（全体花名册成员可选）' },
                        { value: 'projectOwner', label: '按项目负责人' }
                      ]}
                      onChange={(value) => update(index, { candidateSource: value })}
                      ariaLabel="候选人来源"
                    />
                  </FormField>
                  <FormField label="所需权限" hint="只有拥有该权限的启用账号才会成为候选">
                    <Select
                      value={step.requiredPermission}
                      disabled={!editable}
                      options={(data?.permissionOptions || []).map((option) => ({
                        value: option.key,
                        label: option.label
                      }))}
                      onChange={(value) => update(index, { requiredPermission: value })}
                      ariaLabel="所需权限"
                    />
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
                <div className={defaultsClass}>
                  {step.nodeType !== 'notify' && step.candidateSource === 'projectOwner' ? (
                    <p className={defaultsNoteClass}>该节点由项目负责人审批，不设默认候选人</p>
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
                      <p className={defaultsNoteClass}>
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
                <div className={switchesClass}>
                  <label className={switchClass}>
                    <Checkbox
                      className="h-[15px] w-[15px]"
                      checked={step.skippable}
                      disabled={!editable}
                      onCheckedChange={(value) => update(index, { skippable: value === true })}
                    />
                    <span>发起时允许跳过</span>
                  </label>
                  <label className={switchClass}>
                    <Checkbox
                      className="h-[15px] w-[15px]"
                      checked={step.evidence.trial === 'required'}
                      disabled={!editable}
                      onCheckedChange={(value) =>
                        update(index, { evidence: { ...step.evidence, trial: value === true ? 'required' : 'none' } })
                      }
                    />
                    <span>通过需提交试流结论</span>
                  </label>
                  {step.running ? (
                    <span className={runningClass}>
                      <GitBranch size={13} />
                      {step.running} 个流程正停在该节点，暂时不能删除
                    </span>
                  ) : null}
                </div>

                <div className={checklistClass}>
                  <div className={checklistHeadClass}>
                    <ListChecks size={15} />
                    <strong className={checklistTitleClass}>评审要点清单</strong>
                    <span className={checklistHintClass}>{step.checklist.length} 项 · 通过前需逐项确认</span>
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
                    <div className={checklistRowClass} key={itemIndex}>
                      <input
                        className="input flex-1"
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
                    <p className={checklistEmptyClass}>未配置要点，评审人只需给出结论。</p>
                  ) : null}
                </div>
              </>
            ) : (
              <div className={switchesClass}>
                {step.running ? (
                  <span className={runningClass}>
                    <GitBranch size={13} />
                    {step.running} 个流程正停在该节点，暂时不能删除
                  </span>
                ) : null}
                <span className={runningClass}>通知节点到达即自动完成，不需要任何人审批</span>
              </div>
            )}
          </section>
        ))}

        {editable ? (
          <div className={headerActionsClass}>
            <button
              className={`btn btn-secondary ${flowAddClass}`}
              disabled={draft.length >= 8}
              onClick={() => addStep('approval')}
            >
              <Plus size={15} />
              新增审批节点（最多 8 个，当前 {draft.length} 个）
            </button>
            <button
              className={`btn btn-secondary ${flowAddClass}`}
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
        <p className={confirmClass}>
          <RotateCcw size={18} />
          「{resetting?.label}」的自定义节点将被默认链路覆盖，进行中的流程不受影响。
        </p>
      </Modal>
    </div>
  );
}
