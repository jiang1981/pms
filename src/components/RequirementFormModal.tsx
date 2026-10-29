import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, ArrowLeft, ArrowRight, Check, FileUp, Save, Send, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { CATEGORIES, PRIORITIES, SOURCES } from '../lib/constants';
import { toDateInput } from '../lib/format';
import type { Requirement, RequirementFlowStep, RequirementReviewDraftItem } from '../lib/types';
import { useSession } from '../lib/session';
import { FormField, Modal, Spinner } from './ui';
import ReviewerFilterPicker from './ReviewerFilterPicker';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: (requirement: Requirement) => void;
  /** 传入则为修改已撤回的需求；不传为录入新需求 */
  editing?: Requirement | null;
}

const MAX_DOC_BYTES = 10 * 1024 * 1024;

interface DocState {
  name: string;
  size: number;
  data: string;
}

const emptyForm = {
  title: '',
  description: '',
  category: CATEGORIES[0],
  priority: 'P1',
  source: SOURCES[1],
  businessValue: '',
  acceptanceCriteria: '',
  expectedDate: '',
  docUrl: ''
};

/** 节点评审人草稿：优先带出已存的预设，否则用该节点的默认候选人 */
function buildChain(steps: RequirementFlowStep[], draft?: RequirementReviewDraftItem[]) {
  const next: Record<string, string[]> = {};
  steps.forEach((step) => {
    const allowed = new Set(step.candidates.map((candidate) => candidate.name));
    const preset = (draft?.find((item) => item.key === step.key)?.reviewers ?? []).filter((name) =>
      allowed.has(name)
    );
    next[step.key] = preset.length
      ? preset
      : step.defaultReviewers.filter((name) => allowed.has(name));
  });
  return next;
}

export default function RequirementFormModal({ open, onClose, onSaved, editing }: Props) {
  const [form, setForm] = useState(emptyForm);
  const [docMode, setDocMode] = useState<'file' | 'url'>('file');
  const [attachment, setAttachment] = useState<DocState | null>(null);
  const [existingDoc, setExistingDoc] = useState<{ name: string; size: number } | null>(null);
  const [clearDoc, setClearDoc] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const today = toDateInput(new Date());
  const { toast } = useToast();
  const { actor } = useSession();
  const isEdit = Boolean(editing);
  /** 草稿还没进评审池，允许只填一部分内容 */
  const isDraftEdit = editing?.status === 'draft';
  const proposer = editing?.proposer ?? actor?.name ?? '';
  const { data: flowConfig } = useApi(
    () => (open ? api.getRequirementReviewConfig() : Promise.resolve(null)),
    [open]
  );
  // 提出人不能评审自己提的需求，候选池与发起评审时保持一致
  const steps = useMemo(
    () =>
      (flowConfig?.steps ?? []).map((step) => ({
        ...step,
        candidates: step.candidates.filter((candidate) => candidate.name !== proposer)
      })),
    [flowConfig, proposer]
  );
  const [chain, setChain] = useState<Record<string, string[]>>({});
  /** 0 = 需求信息，1 = 各节点评审人；无审批流节点时只在第 0 步 */
  const [step, setStep] = useState(0);
  const hasFlowStep = steps.length > 0;

  useEffect(() => {
    if (!open) return;
    setChain(buildChain(steps, editing?.reviewDraft));
  }, [open, editing, steps]);

  useEffect(() => {
    if (!open) return;
    setStep(0);
  }, [open, editing]);

  // 切步后主按钮会原位换成「提交评审」，短暂时限避免连点第二下直接提交
  const [primaryReady, setPrimaryReady] = useState(true);
  const changeStep = (next: number) => {
    setPrimaryReady(false);
    setStep(next);
  };
  useEffect(() => {
    if (primaryReady) return;
    const timer = setTimeout(() => setPrimaryReady(true), 320);
    return () => clearTimeout(timer);
  }, [primaryReady]);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setForm({
        title: editing.title,
        description: editing.description,
        category: editing.category,
        priority: editing.priority,
        source: editing.source,
        businessValue: editing.businessValue,
        acceptanceCriteria: editing.acceptanceCriteria,
        expectedDate: editing.expectedDate || '',
        docUrl: editing.docUrl || ''
      });
      setDocMode(editing.docUrl ? 'url' : 'file');
      setExistingDoc(
        editing.docName ? { name: editing.docName, size: editing.docSize ?? 0 } : null
      );
    } else {
      setForm({ ...emptyForm });
      setDocMode('file');
      setExistingDoc(null);
    }
    setAttachment(null);
    setClearDoc(false);
    setError('');
    if (fileRef.current) fileRef.current.value = '';
  }, [open, editing]);

  const update = (key: keyof typeof emptyForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const switchDocMode = (mode: 'file' | 'url') => {
    if (mode === docMode) return;
    setDocMode(mode);
    if (mode === 'url') setAttachment(null);
    else update('docUrl', '');
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleFile = (file: File | undefined) => {
    if (!file) {
      setAttachment(null);
      return;
    }
    if (file.size > MAX_DOC_BYTES) {
      setError('需求文档大小不能超过 10MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setAttachment({ name: file.name, size: file.size, data: String(reader.result ?? '') });
    reader.onerror = () => setError('需求文档读取失败，请重试');
    reader.readAsDataURL(file);
  };

  const validateBasics = () => {
    if (form.title.trim().length < 2) return '请填写需求标题';
    if (isDraftEdit) return '';
    if (!form.expectedDate) return '请选择期望完成时间';
    if (form.expectedDate < today) return '期望完成时间不能早于今天';
    if (!form.businessValue.trim()) return '请填写业务价值';
    if (!form.acceptanceCriteria.trim()) return '请填写验收标准';
    return '';
  };

  const buildInput = () => ({
    ...form,
    title: form.title.trim(),
    docUrl: docMode === 'url' ? form.docUrl.trim() : '',
    attachment: docMode === 'file' ? attachment : null,
    reviewChain: steps.map((flowStep) => ({ key: flowStep.key, reviewers: chain[flowStep.key] ?? [] }))
  });

  /** 暂存：内容落库但状态留在草稿，不进入评审流 */
  const saveDraft = async () => {
    const titleError = form.title.trim().length < 2 ? '先填写需求标题，草稿才能保存' : '';
    setError(titleError);
    if (titleError) return;
    setSubmitting(true);
    try {
      const input = { ...buildInput(), draft: true };
      const result = isEdit
        ? await api.updateRequirement(editing!.id, { ...input, clearDoc: docMode === 'file' && clearDoc })
        : await api.createRequirement(input);
      toast(isEdit ? '草稿已更新，仍未进入评审流程' : '草稿已保存，可在「草稿」分类里继续完善');
      onSaved(result.requirement);
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!primaryReady) return;
    const basicsError = validateBasics();
    setError(basicsError);
    if (basicsError) return;
    // 第 0 步回车等隐式提交时先走到节点评审人一步
    if (hasFlowStep && step === 0) {
      changeStep(1);
      return;
    }
    setSubmitting(true);
    try {
      const input = buildInput();
      const result = isEdit
        ? await api.updateRequirement(editing!.id, {
            ...input,
            clearDoc: docMode === 'file' && clearDoc
          })
        : await api.createRequirement(input);
      toast(
        isDraftEdit
          ? '草稿已保存，点「提交评审」后进入需求池'
          : isEdit
            ? '修改已保存，可重新发起顺序评审'
            : '需求已提交，等待评审'
      );
      onSaved(result.requirement);
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const pickedCount = steps.reduce(
    (total, node) => total + (chain[node.key] ?? []).length,
    0
  );

  const jumpStep = (next: number) => {
    if (next === step) return;
    if (next === 1) {
      const basicsError = validateBasics();
      setError(basicsError);
      if (basicsError) return;
    }
    changeStep(next);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        isDraftEdit
          ? `编辑需求草稿 ${editing?.code ?? ''}`
          : isEdit
            ? `修改已撤回的需求 ${editing?.code ?? ''}`
            : '录入新需求'
      }
      subtitle={
        isDraftEdit
          ? '保存后需求仍为「草稿」，只有你可见；提交评审后才会进入需求池。'
          : isEdit
            ? '保存后需求仍为「已撤回」，改完由你自己重新发起顺序评审。'
            : '记录真实业务诉求，提交后将进入需求评审池；内容没想好也可以先存草稿。'
      }
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          {!isEdit && (
            <button className="btn btn-ghost" type="button" onClick={saveDraft} disabled={submitting}>
              <Save size={14} />
              保存草稿
            </button>
          )}
          {hasFlowStep && step === 1 ? (
            <button className="btn btn-ghost" type="button" onClick={() => changeStep(0)} disabled={submitting}>
              <ArrowLeft size={14} />
              上一步
            </button>
          ) : null}
          {hasFlowStep && step === 0 ? (
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => jumpStep(1)}
              disabled={submitting || !primaryReady}
            >
              下一步 · 节点评审人
              <ArrowRight size={14} />
            </button>
          ) : (
            <button
              className="btn btn-primary"
              type="submit"
              form="requirement-form"
              disabled={submitting || !primaryReady}
            >
              {submitting ? <Spinner /> : isEdit ? <Check size={14} /> : <Send size={14} />}
              {isDraftEdit ? '保存草稿' : isEdit ? '保存修改' : '提交评审'}
            </button>
          )}
        </>
      }
    >
      {hasFlowStep ? (
        <div className="rf-stepper">
          <button
            type="button"
            className={`rf-step ${step === 0 ? 'is-current' : 'is-done'}`}
            onClick={() => jumpStep(0)}
          >
            <span className="rf-step-seq">{step === 0 ? '1' : <Check size={11} />}</span>
            <div>
              <strong>需求信息</strong>
              <p>标题、背景、类型与需求文档</p>
            </div>
          </button>
          <button
            type="button"
            className={`rf-step ${step === 1 ? 'is-current' : ''}`}
            onClick={() => jumpStep(1)}
          >
            <span className="rf-step-seq">2</span>
            <div>
              <strong>节点评审人</strong>
              <p>
                {steps.length} 个节点
                {pickedCount ? ` · 已预设 ${pickedCount} 人` : ' · 可留空由发起人选'}
              </p>
            </div>
          </button>
        </div>
      ) : null}

      <form id="requirement-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
        {step === 0 && (
          <div className="form-grid">
            <FormField label="需求标题" required span={2}>
              <input
                className="input"
                value={form.title}
                onChange={(event) => update('title', event.target.value)}
                placeholder="用一句话描述希望解决的问题"
                autoFocus
              />
            </FormField>
            <FormField label="需求背景与描述" required span={2}>
              <textarea
                className="textarea"
                value={form.description}
                onChange={(event) => update('description', event.target.value)}
                placeholder="当前发生了什么？影响哪些用户或业务流程？"
                rows={4}
              />
            </FormField>
            <FormField label="需求类型">
              <select
                className="select"
                value={form.category}
                onChange={(event) => update('category', event.target.value)}
              >
                {CATEGORIES.map((category) => (
                  <option key={category}>{category}</option>
                ))}
              </select>
            </FormField>
            <FormField label="优先级">
              <select
                className="select"
                value={form.priority}
                onChange={(event) => update('priority', event.target.value)}
              >
                {PRIORITIES.map((priority) => (
                  <option key={priority} value={priority}>
                    {priority} {priority === 'P0' ? '· 紧急' : priority === 'P1' ? '· 高' : priority === 'P2' ? '· 中' : '· 低'}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="需求来源">
              <select
                className="select"
                value={form.source}
                onChange={(event) => update('source', event.target.value)}
              >
                {SOURCES.map((source) => (
                  <option key={source}>{source}</option>
                ))}
              </select>
            </FormField>
            <FormField label="期望完成时间" required hint="按业务节奏给出希望交付的日期，评审与立项会沿用。">
              <input
                className="input"
                type="date"
                min={today}
                value={form.expectedDate}
                onChange={(event) => update('expectedDate', event.target.value)}
              />
            </FormField>
            <FormField label="业务价值" required span={2} hint="说明解决后带来的业务收益，便于评审时评估优先级。">
              <textarea
                className="textarea"
                value={form.businessValue}
                onChange={(event) => update('businessValue', event.target.value)}
                placeholder="例如：预计缩短 40% 处理时长，降低客户投诉率…"
                rows={3}
              />
            </FormField>
            <FormField label="验收标准" required span={2} hint="建议按条目填写，评审通过后用于项目验收。">
              <textarea
                className="textarea"
                value={form.acceptanceCriteria}
                onChange={(event) => update('acceptanceCriteria', event.target.value)}
                placeholder={'1. 支持…\n2. 在…场景下…'}
                rows={3}
              />
            </FormField>
            <FormField
              label="需求文档"
              span={2}
              hint="上传文档或填写在线文档链接，二选一即可；评审与后续项目创建都能看到。"
            >
              <div className="requirement-doc">
                <div className="segmented requirement-doc-toggle">
                  <button
                    type="button"
                    className={docMode === 'file' ? 'active' : ''}
                    onClick={() => switchDocMode('file')}
                  >
                    上传文档
                  </button>
                  <button
                    type="button"
                    className={docMode === 'url' ? 'active' : ''}
                    onClick={() => switchDocMode('url')}
                  >
                    文档链接
                  </button>
                </div>
                {docMode === 'file' ? (
                  attachment || existingDoc ? (
                    <div className="requirement-doc-row">
                      <FileUp size={14} />
                      <strong>{attachment?.name ?? existingDoc?.name}</strong>
                      <em>{((attachment?.size ?? existingDoc?.size ?? 0) / 1024).toFixed(0)} KB</em>
                      <button
                        type="button"
                        className="icon-button requirement-doc-remove"
                        aria-label="移除需求文档"
                        onClick={() => {
                          if (existingDoc && !attachment) setClearDoc(true);
                          setAttachment(null);
                          if (fileRef.current) fileRef.current.value = '';
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ) : (
                    <input
                      ref={fileRef}
                      className="input requirement-doc-file"
                      type="file"
                      onChange={(event) => handleFile(event.target.files?.[0])}
                    />
                  )
                ) : (
                  <input
                    className="input"
                    value={form.docUrl}
                    onChange={(event) => update('docUrl', event.target.value)}
                    placeholder="https://… 支持语雀、Confluence 等在线文档地址"
                  />
                )}
                <p className="requirement-doc-hint">
                  {docMode === 'file'
                    ? '支持 pdf / doc / xls / png / zip 等格式，单个文件不超过 10MB。'
                    : '链接需以 http:// 或 https:// 开头，评审人点击后在新标签页打开。'}
                </p>
              </div>
            </FormField>
          </div>
        )}

        {step === 1 && hasFlowStep && (
          <div className="rf-pane">
            <div className="rf-pane-head">
              <div>
                <strong>各节点评审人</strong>
                <p>按审批流顺序预设，输入姓名或系统角色过滤后点选；发起评审时默认带出这份名单，你仍可改选，留空则由发起时再选。</p>
              </div>
              <span className="rf-pane-ctx">
                {form.title.trim() || '未填写标题'} · 提出人 {proposer}
              </span>
            </div>
            <div className="req-flow-steps">
              {steps.map((node) => {
                const selected = chain[node.key] ?? [];
                return (
                  <div key={node.key} className="req-flow-step">
                    <div className="req-flow-step-head">
                      <span className="req-flow-seq">{node.sequence}</span>
                      <div className="req-flow-step-title">
                        <strong>{node.label}</strong>
                        <p>{node.duty || '给出通过或驳回结论'}</p>
                      </div>
                    </div>
                    {node.candidates.length ? (
                      <ReviewerFilterPicker
                        members={node.candidates}
                        value={selected}
                        describe={(name) =>
                          node.defaultReviewers.includes(name) ? '该节点默认候选人' : ''
                        }
                        placeholder="输入姓名或系统角色搜索该节点候选人"
                        onChange={(names) => setChain((prev) => ({ ...prev, [node.key]: names }))}
                      />
                    ) : (
                      <span className="req-flow-no-candidate">
                        {node.candidateSource === 'projectOwner'
                          ? '未找到该项目的负责人，可在发起评审时再选'
                          : '花名册中暂无具备评审权限的可选评审人，可在发起评审时再选'}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </form>
    </Modal>
  );
}
