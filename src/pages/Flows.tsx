import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Bell,
  GitBranch,
  ListChecks,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
  UserRound
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { MemberPicker } from '../components/MemberPicker';
import { Select } from '../components/ui/select';
import { Checkbox } from '../components/ui/checkbox';
import { Badge, ConfirmDialog, ErrorBlock, FormField, LoadingBlock, Modal, PageHeader } from '../components/ui';
import { DenyNotice, DirtyBar, INPUT, MUTED, PANEL, PANEL_HEAD, PANEL_SUB, PANEL_TITLE } from '../components/system-ui';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import type { ApprovalFlowStepV2, ApprovalFlowV2, LegacyMirrorResult, RoleView } from '../lib/types';

const SOURCE_OPTIONS: { value: ApprovalFlowStepV2['candidateSource']; label: string; hint: string }[] = [
  { value: 'role', label: '按角色', hint: '命中候选角色的启用账号' },
  { value: 'permission', label: '按权限', hint: '拥有指定权限码的账号' },
  { value: 'projectMember', label: '项目成员', hint: '项目内指定角色（负责人/经理/成员/测试负责人）' },
  { value: 'departmentManager', label: '部门负责人', hint: '项目所属部门的负责人' },
  { value: 'projectOwner', label: '项目负责人', hint: '当前单据所属项目的负责人' },
  { value: 'initiator', label: '发起人本人', hint: '只由发起人处理（需允许自审）' },
  { value: 'specified', label: '指定人', hint: '发起时显式指定评审人' }
];

const PROJECT_ROLES = [
  { key: 'owner', label: '负责人' },
  { key: 'manager', label: '项目经理' },
  { key: 'member', label: '成员' },
  { key: 'test_lead', label: '测试负责人' }
];

interface FlowMeta {
  label: string;
  description: string;
  enabled: boolean;
  allowSelfApprove: boolean;
  allowSkip: boolean;
}

function metaOf(flow: ApprovalFlowV2): FlowMeta {
  return {
    label: flow.label,
    description: flow.description,
    enabled: flow.enabled,
    allowSelfApprove: flow.allowSelfApprove,
    allowSkip: flow.allowSkip
  };
}

function toInputStep(step: ApprovalFlowStepV2) {
  return {
    stepKey: step.stepKey,
    label: step.label,
    nodeType: step.nodeType,
    candidateSource: step.candidateSource,
    candidateRoleKeys: step.candidateRoleKeys,
    candidatePermissions: step.candidatePermissions,
    candidateProjectRoles: step.candidateProjectRoles,
    defaultReviewers: step.defaultReviewers,
    requiredPermission: step.requiredPermission,
    skippable: step.skippable,
    checklist: step.checklist,
    evidence: step.evidence,
    timeoutHours: step.timeoutHours,
    remindIntervalHours: step.remindIntervalHours,
    maxRemind: step.maxRemind
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sourceLabel(source: string) {
  return SOURCE_OPTIONS.find((option) => option.value === source)?.label || source;
}

export default function Flows() {
  const { can, refreshSoft } = useSession();
  const { toast } = useToast();
  const { data, loading, error, reload } = useApi(() => api.listApprovalFlows(), []);
  const [activeKey, setActiveKey] = useState('requirementReview');
  const [meta, setMeta] = useState<FlowMeta | null>(null);
  const [steps, setSteps] = useState<ApprovalFlowStepV2[]>([]);
  const [saving, setSaving] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [addingType, setAddingType] = useState<'approval' | 'notify' | null>(null);
  const [resetting, setResetting] = useState(false);
  const [removingIndex, setRemovingIndex] = useState<number | null>(null);
  const [mirror, setMirror] = useState<LegacyMirrorResult | null>(null);
  const [issues, setIssues] = useState<
    { stepKey: string; sequence: number; field: string; code: string; message: string }[]
  >([]);

  const editable = can('system:flow');
  const flows = data?.flows || [];
  const flow = flows.find((item) => item.flowKey === activeKey) || flows[0] || null;
  const roles = useApi(
    () =>
      can('system:role')
        ? api.listSystemRoles()
        : Promise.resolve({ roles: [] as RoleView[], permissionGroups: [], dataScopes: [], tokenScopes: [] }),
    [can('system:role')]
  );

  useEffect(() => {
    if (!flow) return;
    if (flow.flowKey !== activeKey) setActiveKey(flow.flowKey);
    setMeta(metaOf(flow));
    setSteps(flow.steps.map((step) => ({ ...step })));
    setMirror(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow?.flowKey, flow?.version]);

  const baseline = useMemo(
    () =>
      flow
        ? JSON.stringify({ meta: metaOf(flow), steps: flow.steps.map((step) => toInputStep(step)) })
        : '',
    [flow]
  );
  const current = useMemo(
    () => (meta ? JSON.stringify({ meta, steps: steps.map((step) => toInputStep(step)) }) : ''),
    [meta, steps]
  );
  const dirty = Boolean(baseline && current && baseline !== current);
  const guard = useUnsavedGuard(dirty, '审批流还有未保存的节点或配置修改。');
  const singleFlow = flow && flows.length === 1;

  const updateStep = (index: number, step: ApprovalFlowStepV2) => {
    setSteps((currentSteps) => currentSteps.map((item, position) => (position === index ? step : item)));
  };

  const moveStep = (index: number, delta: number) => {
    setSteps((currentSteps) => {
      const target = index + delta;
      if (target < 0 || target >= currentSteps.length) return currentSteps;
      const next = [...currentSteps];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const removeStep = (index: number) => {
    setSteps((currentSteps) => currentSteps.filter((_, position) => position !== index));
  };

  const save = async () => {
    if (!flow || !meta) return;
    const payload = {
      label: meta.label.trim(),
      description: meta.description.trim(),
      enabled: meta.enabled,
      allowSelfApprove: meta.allowSelfApprove,
      allowSkip: meta.allowSkip,
      steps: steps.map((step) => toInputStep(step))
    };
    setSaving(true);
    try {
      // L1：保存前先做只读校验，并把页面滚动/聚焦到第一个出问题的节点
      const check = await api.validateApprovalFlow(flow.flowKey, payload);
      if (!check.ok) {
        setIssues(check.issues);
        const first = check.issues[0];
        const index = steps.findIndex((step) => step.stepKey === first.stepKey);
        const target = index >= 0 ? document.getElementById(`flow-step-${index}`) : null;
        target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const focusable = target?.querySelector<HTMLElement>('button, input, [role="combobox"]');
        focusable?.focus();
        toast(`有 ${check.issues.length} 处节点配置需要修正：${first.message}`, 'error');
        return;
      }
      setIssues([]);
      const result = await api.saveApprovalFlow(flow.flowKey, payload);
      setMirror(result.legacyMirror);
      await reload();
      await refreshSoft();
      toast(
        result.legacyMirror?.status === 'skipped'
          ? '审批流已保存；旧链路节点集合不一致，已保留旧配置'
          : '审批流已保存，新发起的流程使用新节点'
      );
    } catch (saveError) {
      toast(errorText(saveError), 'error');
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    if (!flow) return;
    setSaving(true);
    try {
      const result = await api.resetApprovalFlow(flow.flowKey);
      setMirror(result.legacyMirror);
      await reload();
      await refreshSoft();
      setResetting(false);
      toast(`「${flow.label}」已恢复默认链路`);
    } catch (resetError) {
      toast(errorText(resetError), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) return <LoadingBlock label="正在读取审批流定义…" />;
  if (error && !data) return <ErrorBlock message={error} onRetry={reload} />;
  if (!flow || !meta) return <ErrorBlock message="暂无可配置的审批流" />;

  return (
    <div className="page">
      <PageHeader
        eyebrow="系统设置"
        title="审批流设置"
        description="七个业务审批流：需求评审、项目变更、工控软件发布、任务验收、立项、项目结项、上位机发布。调整只影响新发起的流程，进行中的流程保留发起时的节点快照。"
        actions={
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary" onClick={() => setResetting(true)} disabled={!editable || saving}>
              <RotateCcw size={15} />
              恢复默认
            </button>
            <button className="btn btn-primary" onClick={save} disabled={!editable || !dirty || saving}>
              <Save size={15} />
              {saving ? '保存中…' : '保存变更'}
            </button>
          </div>
        }
      />

      {!editable ? <DenyNotice>当前角色缺少「审批流设置（system:flow）」，只能查看节点链路。</DenyNotice> : null}

      {issues.length ? (
        <div className="mb-4 rounded-[10px] border border-[var(--danger-100)] bg-[var(--danger-50)] px-4 py-[12px] text-[12px] leading-[1.7] text-[color:var(--danger-700)]" role="alert">
          <strong className="block font-[650]">保存前校验未通过（{issues.length} 项），已定位到第一个问题节点</strong>
          <ul className="m-0 mt-1 list-disc pl-5">
            {issues.map((issue) => (
              <li key={`${issue.stepKey}-${issue.field}-${issue.code}`}>
                第 {issue.sequence || '—'} 个节点「{issue.stepKey || '未命名'}」：{issue.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <section className={PANEL}>
        <div className="grid grid-cols-[300px_minmax(0,1fr)] max-[1081px]:grid-cols-1">
          <aside className="border-b border-[var(--line)] p-2 min-[1082px]:border-b-0 min-[1082px]:border-r">
            {flows.map((item) => {
              const running = item.steps.reduce((total, step) => total + (step.running || 0), 0);
              const active = item.flowKey === flow.flowKey;
              return (
                <button
                  key={item.flowKey}
                  type="button"
                  onClick={() => {
                    if (dirty && item.flowKey !== flow.flowKey) {
                      toast('当前流程有未保存修改，请先保存或恢复默认后再切换', 'error');
                      return;
                    }
                    setActiveKey(item.flowKey);
                  }}
                  aria-current={active ? 'true' : undefined}
                  className={`mt-[3px] flex w-full flex-col gap-[4px] rounded-[10px] border px-3 py-[10px] text-left transition-[background,border-color] duration-[160ms] ${
                    active
                      ? 'border-[var(--accent-200)] bg-[var(--accent-50)] shadow-[inset_3px_0_0_var(--accent-600)]'
                      : 'border-transparent hover:bg-[var(--surface-soft)]'
                  }`}
                >
                  <span className="flex items-center gap-[6px] text-[12.5px] font-[600] text-[color:var(--ink-900)]">
                    {item.label}
                    {item.modified ? <Badge tone="info">已自定义</Badge> : null}
                  </span>
                  <span className="flex flex-wrap items-center gap-[6px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                    <Badge tone={item.enabled ? 'success' : 'neutral'} dot>
                      {item.enabled ? '启用' : '停用'}
                    </Badge>
                    <span>{item.steps.length} 个节点</span>
                    {running ? <span className="text-[var(--warning-700)]">{running} 个进行中</span> : null}
                  </span>
                </button>
              );
            })}
          </aside>

          <div className="min-w-0 px-5 pb-5 pt-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className={PANEL_TITLE}>{meta.label}</h2>
                <p className={PANEL_SUB}>
                  业务类型 {flow.bizType} · 版本 v{flow.version} · {flow.modified ? '已自定义' : '默认链路'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {dirty ? <Badge tone="warning">有未保存修改</Badge> : null}
                <label className="inline-flex items-center gap-2 rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-[7px] text-[12px] text-[color:var(--ink-700)]">
                  <Checkbox
                    checked={meta.enabled}
                    disabled={!editable}
                    onCheckedChange={(checked) => setMeta({ ...meta, enabled: checked === true })}
                  />
                  启用该流程
                </label>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-[6px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-[10px]">
              {steps.length === 0 ? <span className={MUTED}>还没有节点</span> : null}
              {steps.map((step, index) => (
                <span key={`${step.stepKey}-${index}`} className="inline-flex items-center gap-[6px]">
                  {index > 0 ? <ArrowRight size={13} className="text-[color:var(--ink-300)]" /> : null}
                  <span
                    className={`inline-flex items-center gap-[6px] whitespace-nowrap rounded-full border py-[4px] pl-[6px] pr-[10px] text-[length:var(--text-meta)] font-[600] ${
                      step.running
                        ? 'border-[var(--warning-100)] bg-[var(--warning-50)] text-[var(--warning-700)]'
                        : 'border-[var(--accent-200)] bg-[var(--accent-50)] text-[color:var(--ink-800)]'
                    }`}
                  >
                    <b className="inline-flex h-[17px] w-[17px] items-center justify-center rounded-full bg-[var(--accent-600)] text-[10px] text-white">
                      {index + 1}
                    </b>
                    {step.nodeType === 'notify' ? '通知 · ' : ''}
                    {step.label}
                  </span>
                </span>
              ))}
            </div>

            {mirror ? (
              <div className="mt-3 rounded-[10px] border border-[var(--warning-100)] bg-[var(--warning-50)] px-3 py-[10px] text-[12px] leading-[1.6] text-[color:var(--warning-700)]">
                {mirror.status === 'skipped'
                  ? '旧链路镜像已跳过：新旧节点集合不一致，旧审批流配置保持原样，避免在途节点取不到定义。'
                  : mirror.status === 'mirrored'
                    ? '旧审批流配置已同步镜像。'
                    : '该流程没有旧链路配置，无需镜像。'}
              </div>
            ) : null}

            <div className="mt-4 grid gap-4">
              <div className="rounded-[10px] border border-[var(--line)] bg-[var(--field-bg)] p-3">
                <div className="form-grid">
                  <FormField label="流程名称" required>
                    <input
                      className="input"
                      value={meta.label}
                      disabled={!editable}
                      onChange={(event) => setMeta({ ...meta, label: event.target.value })}
                    />
                  </FormField>
                  <FormField label="流程说明">
                    <input
                      className="input"
                      value={meta.description}
                      disabled={!editable}
                      onChange={(event) => setMeta({ ...meta, description: event.target.value })}
                    />
                  </FormField>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-4">
                  <label className="inline-flex items-center gap-2 text-[12px] text-[color:var(--ink-700)]">
                    <Checkbox
                      checked={meta.allowSelfApprove}
                      disabled={!editable || singleFlow}
                      onCheckedChange={(checked) => setMeta({ ...meta, allowSelfApprove: checked === true })}
                    />
                    允许发起人自审
                  </label>
                  <label className="inline-flex items-center gap-2 text-[12px] text-[color:var(--ink-700)]">
                    <Checkbox
                      checked={meta.allowSkip}
                      disabled={!editable || singleFlow}
                      onCheckedChange={(checked) => setMeta({ ...meta, allowSkip: checked === true })}
                    />
                    允许发起时跳过可跳过节点
                  </label>
                  {editable ? (
                    <div className="ml-auto flex flex-wrap gap-2">
                      <button className="btn btn-secondary btn-sm" onClick={() => setAddingType('approval')} disabled={steps.length >= 8}>
                        <Plus size={13} />
                        新增审批节点
                      </button>
                      <button className="btn btn-secondary btn-sm" onClick={() => setAddingType('notify')} disabled={steps.length >= 8}>
                        <Bell size={13} />
                        新增通知节点
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>

              {steps.length === 0 ? (
                <p className={`${MUTED} m-0 rounded-[10px] border border-dashed border-[var(--line)] px-3 py-6 text-center`}>
                  还没有节点。审批流至少需要一个审批节点。
                </p>
              ) : null}

              <ol className="m-0 flex list-none flex-col gap-3 p-0">
                {steps.map((step, index) => (
                  <li
                    key={`${step.stepKey}-${index}`}
                    id={`flow-step-${index}`}
                    className={`grid grid-cols-[34px_minmax(0,1fr)_auto] items-start gap-3 rounded-[10px] border bg-[var(--surface)] px-3 py-[11px] ${
                      issues.some((issue) => issue.stepKey === step.stepKey)
                        ? 'border-[var(--danger-500)] ring-1 ring-[var(--danger-100)]'
                        : 'border-[var(--line)]'
                    }`}
                  >
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-[8px] bg-[var(--accent-50)] text-[12px] font-[700] text-[var(--accent-700)]">
                      {index + 1}
                    </span>
                    <div className="flex min-w-0 flex-col gap-[3px]">
                      <span className="flex flex-wrap items-center gap-2 text-[12.5px] font-[600] text-[color:var(--ink-900)]">
                        {step.label}
                        <Badge tone={step.nodeType === 'notify' ? 'info' : 'neutral'}>
                          {step.nodeType === 'notify' ? '通知节点' : '审批节点'}
                        </Badge>
                        {step.running ? <Badge tone="warning">{step.running} 个在跑</Badge> : null}
                        {step.skippable ? <Badge tone="neutral">可跳过</Badge> : null}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                        <span>候选人：{step.nodeType === 'notify' ? '指定通知对象' : sourceLabel(step.candidateSource)}</span>
                        <span>所需权限：{step.requiredPermission || '不限'}</span>
                        <span>超时：{step.timeoutHours || 0}h / 提醒 {step.remindIntervalHours}h × {step.maxRemind}</span>
                        <span>要点 {step.checklist.length} 项</span>
                      </span>
                      {step.defaultReviewers.length ? (
                        <span className="inline-flex items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--ink-600)]">
                          <UserRound size={12} />
                          默认：{step.defaultReviewers.join('、')}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1">
                      <button className="icon-button" aria-label="上移" disabled={!editable || index === 0} onClick={() => moveStep(index, -1)}>
                        <ArrowUp size={14} />
                      </button>
                      <button
                        className="icon-button"
                        aria-label="下移"
                        disabled={!editable || index === steps.length - 1}
                        onClick={() => moveStep(index, 1)}
                      >
                        <ArrowDown size={14} />
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setEditingIndex(index)} disabled={!editable}>
                        编辑
                      </button>
                      <button
                        className="icon-button"
                        aria-label="删除节点"
                        disabled={!editable || Boolean(step.running)}
                        title={step.running ? '还有进行中的审批停在该节点，不能删除' : '删除节点'}
                        onClick={() => setRemovingIndex(index)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>

              <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-[10px] text-[length:var(--text-meta)] text-[color:var(--ink-600)]">
                <span className="inline-flex items-center gap-[5px]">
                  <GitBranch size={13} />
                  保存只影响新实例；在途节点使用发起时快照。
                </span>
                <span className="inline-flex items-center gap-[5px]">
                  <ListChecks size={13} />
                  通知节点到达即完成，不阻塞流程。
                </span>
                <span className="inline-flex items-center gap-[5px] text-[var(--warning-700)]">
                  <ShieldAlert size={13} />
                  运行中节点不能删除。
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <DirtyBar
        count={dirty ? 1 : 0}
        saving={saving}
        onSave={save}
        onReset={() => {
          if (!flow) return;
          setMeta(metaOf(flow));
          setSteps(flow.steps.map((step) => ({ ...step })));
        }}
        hint="保存只影响新发起的流程，在途实例使用发起时快照。"
      />
      {guard.dialog}

      <ConfirmDialog
        open={removingIndex !== null}
        onClose={() => setRemovingIndex(null)}
        title="删除流程节点"
        confirmText="确认删除"
        description={
          removingIndex !== null
            ? `删除「${steps[removingIndex]?.label || ''}」后，新发起的审批将不再经过该节点；运行中的实例按快照保留。`
            : ''
        }
        onConfirm={() => {
          if (removingIndex !== null) removeStep(removingIndex);
          setRemovingIndex(null);
        }}
      />

      <StepEditor
        open={addingType !== null || editingIndex !== null}
        step={editingIndex !== null ? steps[editingIndex] : null}
        nodeType={addingType || 'approval'}
        flowKey={flow.flowKey}
        permissionOptions={data?.permissionOptions || []}
        members={data?.members || []}
        roleOptions={roles.data?.roles || []}
        onClose={() => {
          setAddingType(null);
          setEditingIndex(null);
        }}
        onSave={(step) => {
          if (editingIndex !== null) updateStep(editingIndex, step);
          else setSteps((currentSteps) => [...currentSteps, step]);
          setAddingType(null);
          setEditingIndex(null);
        }}
      />

      <ConfirmDialog
        open={resetting}
        onClose={() => setResetting(false)}
        title="恢复默认审批流"
        confirmText="确认恢复"
        description={`「${flow.label}」的自定义节点将被默认链路覆盖，进行中的流程不受影响。`}
        onConfirm={reset}
      />
    </div>
  );
}

function emptyStep(nodeType: 'approval' | 'notify', flowKey: string): ApprovalFlowStepV2 {
  return {
    stepKey: `${nodeType === 'notify' ? 'notify' : 'step'}${Date.now().toString(36)}${flowKey.slice(0, 2)}`,
    label: nodeType === 'notify' ? '新通知节点' : '新审批节点',
    sequence: 1,
    nodeType,
    candidateSource: 'specified',
    candidateRoleKeys: [],
    candidatePermissions: [],
    candidateProjectRoles: [],
    defaultReviewers: [],
    requiredPermission: '',
    approvalMode: 'any',
    skippable: false,
    checklist: [],
    evidence: { attachmentRequired: '', trial: 'none' },
    timeoutHours: 48,
    remindIntervalHours: 24,
    maxRemind: 3,
    active: true
  };
}

function StepEditor({
  open,
  step,
  nodeType,
  flowKey,
  permissionOptions,
  members,
  roleOptions,
  onClose,
  onSave
}: {
  open: boolean;
  step: ApprovalFlowStepV2 | null;
  nodeType: 'approval' | 'notify';
  flowKey: string;
  permissionOptions: { key: string; label: string }[];
  members: { name: string; role: string }[];
  roleOptions: RoleView[];
  onClose: () => void;
  onSave: (step: ApprovalFlowStepV2) => void;
}) {
  const [draft, setDraft] = useState<ApprovalFlowStepV2>(() => step || emptyStep(nodeType, flowKey));
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setDraft(step ? { ...step } : emptyStep(nodeType, flowKey));
    setError('');
  }, [open, step, nodeType, flowKey]);

  const update = (patch: Partial<ApprovalFlowStepV2>) => setDraft((current) => ({ ...current, ...patch }));

  const submit = () => {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{1,40}$/.test(draft.stepKey)) {
      setError('节点标识需为 2–41 位字母开头，仅含字母、数字、下划线或短横线。');
      return;
    }
    if (draft.label.trim().length < 2) {
      setError('节点名称至少 2 个字。');
      return;
    }
    if (draft.nodeType === 'approval' && draft.candidateSource === 'specified' && !draft.defaultReviewers.length) {
      setError('指定人节点建议至少保留一个默认候选人，或在发起时由发起人显式指定。');
    }
    onSave({
      ...draft,
      label: draft.label.trim(),
      stepKey: draft.stepKey.trim(),
      checklist: draft.checklist.map((item) => item.trim()).filter(Boolean)
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={step ? `编辑节点 · ${step.label}` : nodeType === 'notify' ? '新增通知节点' : '新增审批节点'}
      subtitle="节点按序号顺序执行；通知节点到达即完成，不阻塞流程。"
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit}>
            保存节点
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="form-grid">
          <FormField label="节点名称" required>
            <input className="input" value={draft.label} onChange={(event) => update({ label: event.target.value })} />
          </FormField>
          <FormField label="节点标识" required hint="保存后用于实例快照，创建后不建议修改">
            <input className="input" value={draft.stepKey} onChange={(event) => update({ stepKey: event.target.value })} />
          </FormField>
          <FormField label="节点类型">
            <Select
              value={draft.nodeType}
              options={[
                { value: 'approval', label: '审批节点' },
                { value: 'notify', label: '通知节点' }
              ]}
              onChange={(value) => update({ nodeType: value as 'approval' | 'notify' })}
              ariaLabel="节点类型"
            />
          </FormField>
          {draft.nodeType === 'approval' ? (
            <FormField label="候选人来源">
              <Select
                value={draft.candidateSource}
                options={SOURCE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                onChange={(value) => update({ candidateSource: value as ApprovalFlowStepV2['candidateSource'] })}
                ariaLabel="候选人来源"
              />
            </FormField>
          ) : null}
        </div>

        {draft.nodeType === 'approval' ? (
          <>
            {draft.candidateSource === 'role' ? (
              <FormField label="候选角色" hint="拥有这些角色的启用账号可以成为候选人">
                <div className="flex flex-wrap gap-2">
                  {draft.candidateRoleKeys.map((key) => (
                    <span key={key} className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-200)] bg-[var(--accent-50)] px-[9px] py-[3px] text-[length:var(--text-meta)]">
                      {roleOptions.find((role) => role.key === key)?.label || key}
                      <button
                        type="button"
                        className="border-0 bg-transparent p-0"
                        aria-label={`移除角色 ${key}`}
                        onClick={() => update({ candidateRoleKeys: draft.candidateRoleKeys.filter((item) => item !== key) })}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <div className="w-[240px]">
                    <Select
                      value=""
                      options={roleOptions
                        .filter((role) => !draft.candidateRoleKeys.includes(role.key))
                        .map((role) => ({ value: role.key, label: role.label }))}
                      onChange={(value) => value && update({ candidateRoleKeys: [...draft.candidateRoleKeys, value] })}
                      placeholder="添加候选角色…"
                      disabled={!roleOptions.length}
                      ariaLabel="添加候选角色"
                    />
                  </div>
                </div>
              </FormField>
            ) : null}

            {draft.candidateSource === 'permission' ? (
              <FormField label="候选权限" hint="任一权限命中的账号都可以成为候选人">
                <div className="flex flex-wrap gap-2">
                  {draft.candidatePermissions.map((key) => (
                    <span key={key} className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-200)] bg-[var(--accent-50)] px-[9px] py-[3px] text-[length:var(--text-meta)]">
                      {key}
                      <button
                        type="button"
                        className="border-0 bg-transparent p-0"
                        aria-label={`移除权限 ${key}`}
                        onClick={() => update({ candidatePermissions: draft.candidatePermissions.filter((item) => item !== key) })}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <div className="w-[240px]">
                    <Select
                      value=""
                      options={permissionOptions
                        .filter((option) => option.key && !draft.candidatePermissions.includes(option.key))
                        .map((option) => ({ value: option.key, label: option.label }))}
                      onChange={(value) => value && update({ candidatePermissions: [...draft.candidatePermissions, value] })}
                      placeholder="添加候选权限…"
                      ariaLabel="添加候选权限"
                    />
                  </div>
                </div>
              </FormField>
            ) : null}

            {draft.candidateSource === 'projectMember' ? (
              <FormField label="项目角色" hint="项目内拥有这些角色的成员">
                <div className="flex flex-wrap gap-3">
                  {PROJECT_ROLES.map((role) => (
                    <label key={role.key} className="inline-flex items-center gap-2 text-[12px] text-[color:var(--ink-700)]">
                      <Checkbox
                        checked={draft.candidateProjectRoles.includes(role.key)}
                        onCheckedChange={(checked) =>
                          update({
                            candidateProjectRoles:
                              checked === true
                                ? [...new Set([...draft.candidateProjectRoles, role.key])]
                                : draft.candidateProjectRoles.filter((item) => item !== role.key)
                          })
                        }
                      />
                      {role.label}
                    </label>
                  ))}
                </div>
              </FormField>
            ) : null}

            <div className="form-grid">
              <FormField label="所需权限" hint="候选人还必须拥有该权限码">
                <Select
                  value={draft.requiredPermission}
                  options={permissionOptions.map((option) => ({ value: option.key, label: option.label }))}
                  onChange={(value) => update({ requiredPermission: value })}
                  ariaLabel="所需权限"
                />
              </FormField>
              <FormField label="超时（小时）" hint="0 表示不设超时">
                <input
                  className="input"
                  type="number"
                  value={draft.timeoutHours}
                  onChange={(event) => update({ timeoutHours: Math.max(0, Number(event.target.value) || 0) })}
                />
              </FormField>
              <FormField label="提醒间隔（小时）">
                <input
                  className="input"
                  type="number"
                  value={draft.remindIntervalHours}
                  onChange={(event) => update({ remindIntervalHours: Math.max(1, Number(event.target.value) || 1) })}
                />
              </FormField>
              <FormField label="最多提醒次数">
                <input
                  className="input"
                  type="number"
                  value={draft.maxRemind}
                  onChange={(event) => update({ maxRemind: Math.max(0, Number(event.target.value) || 0) })}
                />
              </FormField>
            </div>
          </>
        ) : null}

        <FormField
          label={draft.nodeType === 'notify' ? '通知对象' : '默认候选人'}
          hint={draft.nodeType === 'notify' ? '通知节点到达后自动通知这些人' : '发起时自动带上，最多 20 位；发起人仍可调整'}
        >
          <MemberPicker
            members={members}
            value={draft.defaultReviewers}
            max={20}
            onChange={(names) => update({ defaultReviewers: (names as string[]).slice(0, 20) })}
            disabledHint="当前身份不可调整候选人"
          />
        </FormField>

        {draft.nodeType === 'approval' ? (
          <>
            <div className="flex flex-wrap items-center gap-4 rounded-[10px] border border-[var(--line)] bg-[var(--field-bg)] px-3 py-[10px]">
              <label className="inline-flex items-center gap-2 text-[12px] text-[color:var(--ink-700)]">
                <Checkbox
                  checked={draft.skippable}
                  onCheckedChange={(checked) => update({ skippable: checked === true })}
                />
                发起时允许跳过
              </label>
              <label className="inline-flex items-center gap-2 text-[12px] text-[color:var(--ink-700)]">
                <Checkbox
                  checked={draft.evidence.trial === 'required'}
                  onCheckedChange={(checked) =>
                    update({ evidence: { ...draft.evidence, trial: checked === true ? 'required' : 'none' } })
                  }
                />
                通过需提交试流结论
              </label>
              <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)]">审批模式：任一评审人通过（P1 契约）</span>
            </div>

            <FormField label="通过需上传的证据" hint="留空表示不需要附件">
              <input
                className="input"
                value={draft.evidence.attachmentRequired}
                onChange={(event) =>
                  update({ evidence: { ...draft.evidence, attachmentRequired: event.target.value } })
                }
                placeholder="例如：系统测试报告"
              />
            </FormField>

            <section>
              <div className="mb-2 flex items-center gap-2">
                <strong className="text-[12px] font-[700] text-[color:var(--ink-900)]">评审要点清单</strong>
                <span className={MUTED}>{draft.checklist.length} 项 · 通过前逐项确认</span>
                <button
                  className="btn btn-ghost btn-sm ml-auto"
                  disabled={draft.checklist.length >= 8}
                  onClick={() => update({ checklist: [...draft.checklist, ''] })}
                >
                  <Plus size={13} />
                  添加要点
                </button>
              </div>
              {draft.checklist.map((item, index) => (
                <div key={index} className="mb-2 flex items-center gap-2">
                  <input
                    className="input flex-1"
                    value={item}
                    placeholder="例如：已把测试结果上传至指定目录"
                    onChange={(event) =>
                      update({
                        checklist: draft.checklist.map((value, position) =>
                          position === index ? event.target.value : value
                        )
                      })
                    }
                  />
                  <button
                    className="icon-button"
                    aria-label="删除要点"
                    onClick={() => update({ checklist: draft.checklist.filter((_, position) => position !== index) })}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
              {!draft.checklist.length ? <p className={MUTED}>未配置要点，评审人只需给出结论。</p> : null}
            </section>
          </>
        ) : null}

        {error ? <p className="field-error m-0">{error}</p> : null}
      </div>
    </Modal>
  );
}
