import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Check, FileUp, Send, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { CATEGORIES, memberWithRole, MEMBERS, PRIORITIES, SOURCES } from '../lib/constants';
import { toDateInput } from '../lib/format';
import type { Requirement, RequirementFlowStep, RequirementReviewDraftItem } from '../lib/types';
import { useSession } from '../lib/session';
import { Avatar, FormField, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: (requirement: Requirement) => void;
  /** 传入则为修改已撤回的需求；不传为录入新需求 */
  editing?: Requirement | null;
}

/** 需求默认由室主任接收并组织评审 */
const defaultRecipient = () => memberWithRole('roomLead');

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
  recipient: '',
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

  useEffect(() => {
    if (!open) return;
    setChain(buildChain(steps, editing?.reviewDraft));
  }, [open, editing, steps]);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setForm({
        title: editing.title,
        description: editing.description,
        category: editing.category,
        priority: editing.priority,
        source: editing.source,
        recipient: editing.recipient || defaultRecipient(),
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
      setForm({ ...emptyForm, recipient: defaultRecipient() });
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

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!form.expectedDate) {
      setError('请选择期望完成时间');
      return;
    }
    if (form.expectedDate < today) {
      setError('期望完成时间不能早于今天');
      return;
    }
    if (!form.businessValue.trim()) {
      setError('请填写业务价值');
      return;
    }
    if (!form.acceptanceCriteria.trim()) {
      setError('请填写验收标准');
      return;
    }
    setSubmitting(true);
    try {
      const input = {
        ...form,
        docUrl: docMode === 'url' ? form.docUrl.trim() : '',
        attachment: docMode === 'file' ? attachment : null,
        reviewChain: steps.map((step) => ({ key: step.key, reviewers: chain[step.key] ?? [] }))
      };
      const result = isEdit
        ? await api.updateRequirement(editing!.id, {
            ...input,
            clearDoc: docMode === 'file' && clearDoc
          })
        : await api.createRequirement(input);
      toast(isEdit ? '修改已保存，等待接收人重新发起评审' : '需求已提交，等待评审');
      onSaved(result.requirement);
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
      title={isEdit ? `修改已撤回的需求 ${editing?.code ?? ''}` : '录入新需求'}
      subtitle={
        isEdit
          ? '保存后需求仍为「已撤回」，由接收人重新发起顺序评审。'
          : '记录真实业务诉求，提交后将进入需求评审池。'
      }
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-form" disabled={submitting}>
            {submitting ? <Spinner /> : isEdit ? <Check size={14} /> : <Send size={14} />}
            {isEdit ? '保存修改' : '提交评审'}
          </button>
        </>
      }
    >
      <form id="requirement-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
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
          <FormField
            label="接收人"
            hint={
              isEdit
                ? `本需求仍由 ${form.recipient || '待指定'} 接收；如需更换请在详情页用「移交」，改完由接收人重新发起评审。`
                : `需求提交后由接收人组织评审；提出人自动记为当前账号${actor ? ` ${actor.name}` : ''}。`
            }
          >
            {isEdit ? (
              <input className="input" value={form.recipient || '待指定'} readOnly disabled />
            ) : (
              <select
                className="select"
                value={form.recipient}
                onChange={(event) => update('recipient', event.target.value)}
              >
                {MEMBERS.map((member) => (
                  <option key={member.name}>{member.name}</option>
                ))}
              </select>
            )}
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
          {steps.length > 0 && (
            <FormField
              label="各节点评审人"
              span={2}
              hint="按审批流顺序预设评审人；接收人发起评审时默认带出这份名单，仍可改选。留空则由发起人选。"
            >
              <div className="req-flow-steps">
                {steps.map((step) => {
                  const selected = chain[step.key] ?? [];
                  return (
                    <div key={step.key} className="req-flow-step">
                      <div className="req-flow-step-head">
                        <span className="req-flow-seq">{step.sequence}</span>
                        <div className="req-flow-step-title">
                          <strong>{step.label}</strong>
                          <p>{step.duty || '给出通过或驳回结论'}</p>
                        </div>
                      </div>
                      <div className="req-flow-people">
                        {step.candidates.map((candidate) => {
                          const checked = selected.includes(candidate.name);
                          return (
                            <button
                              type="button"
                              key={candidate.name}
                              className={`req-person-chip ${checked ? 'is-on' : ''}`}
                              title={
                                step.defaultReviewers.includes(candidate.name)
                                  ? `${candidate.role} · 该节点默认候选人`
                                  : candidate.role
                              }
                              onClick={() =>
                                setChain((prev) => {
                                  const current = prev[step.key] ?? [];
                                  return {
                                    ...prev,
                                    [step.key]: current.includes(candidate.name)
                                      ? current.filter((name) => name !== candidate.name)
                                      : [...current, candidate.name]
                                  };
                                })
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
                              ? '未找到该项目的负责人，可在发起评审时再选'
                              : '花名册中暂无具备评审权限的可选评审人，可在发起评审时再选'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </FormField>
          )}
        </div>
      </form>
    </Modal>
  );
}
