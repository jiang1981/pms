import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, FileUp, GitCompareArrows, Trash2, Upload } from 'lucide-react';
import { CATEGORIES, PRIORITIES, roleOf } from '../lib/constants';
import { formatDate } from '../lib/format';
import { useSession } from '../lib/session';
import type { Member, Priority, Requirement, RequirementFlowStep } from '../lib/types';
import { FormField, Modal, Spinner } from './ui';
import ReviewerFilterPicker from './ReviewerFilterPicker';
import { useToast } from './Toast';
import './requirement-flow.css';

export interface RequirementChangeInput {
  reason: string;
  title?: string;
  description?: string;
  businessValue?: string;
  acceptanceCriteria?: string;
  category?: string;
  priority?: Priority;
  expectedDate?: string;
  docUrl?: string;
  attachment?: { name: string; size: number; data: string } | null;
  clearDoc?: boolean;
  chain: { reviewers: string[] }[];
  notifiers: string[];
}

interface Props {
  open: boolean;
  onClose: () => void;
  requirement: Requirement | null;
  steps: RequirementFlowStep[];
  notifierOptions: Member[];
  /** 由调用方提交接口并刷新详情，弹窗只负责内容改动、差异预览与人员选择 */
  onCreate: (input: RequirementChangeInput) => Promise<unknown>;
}

const MAX_DOC_BYTES = 10 * 1024 * 1024;

interface DocState {
  name: string;
  size: number;
  data: string;
}

function baseForm(requirement: Requirement) {
  return {
    title: requirement.title,
    description: requirement.description,
    category: requirement.category,
    priority: requirement.priority as string,
    expectedDate: requirement.expectedDate || '',
    businessValue: requirement.businessValue,
    acceptanceCriteria: requirement.acceptanceCriteria,
    docUrl: requirement.docUrl || ''
  };
}

type ChangeField = Exclude<keyof ReturnType<typeof baseForm>, 'docUrl'>;

const FIELDS: { key: ChangeField; label: string }[] = [
  { key: 'title', label: '需求标题' },
  { key: 'description', label: '需求背景' },
  { key: 'category', label: '需求类型' },
  { key: 'priority', label: '优先级' },
  { key: 'expectedDate', label: '期望完成时间' },
  { key: 'businessValue', label: '业务价值' },
  { key: 'acceptanceCriteria', label: '验收标准' }
];

function fieldValue(requirement: Requirement, key: ChangeField) {
  return String(requirement[key] ?? '').trim();
}

function docNameLabel(name?: string | null, url?: string | null) {
  return name || url || '未填写';
}

/** 需求变更：内容改动 + 差异预览 + 变更评审链一次提交，评审通过后差异才写回需求 */
export default function RequirementChangeModal({
  open,
  onClose,
  requirement,
  steps,
  notifierOptions,
  onCreate
}: Props) {
  const { actor } = useSession();
  const { toast } = useToast();
  const [form, setForm] = useState<ReturnType<typeof baseForm> | null>(null);
  const [reason, setReason] = useState('');
  const [docMode, setDocMode] = useState<'file' | 'url'>('file');
  const [attachment, setAttachment] = useState<DocState | null>(null);
  const [clearDoc, setClearDoc] = useState(false);
  const [state, setState] = useState<Record<string, string[]>>({});
  const [notifiers, setNotifiers] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || !requirement) return;
    setForm(baseForm(requirement));
    setReason('');
    setDocMode(requirement.docUrl ? 'url' : 'file');
    setAttachment(null);
    setClearDoc(false);
    setState(
      steps.reduce<Record<string, string[]>>((acc, step) => {
        const allowed = new Set(step.candidates.map((candidate) => candidate.name));
        acc[step.key] = step.defaultReviewers.filter((name) => allowed.has(name));
        return acc;
      }, {})
    );
    setNotifiers([]);
    setError('');
    if (fileRef.current) fileRef.current.value = '';
  }, [open, requirement, steps]);

  const docPreview = useMemo(() => {
    if (attachment) return { label: attachment.name, changed: true };
    if (clearDoc && requirement?.docName) return { label: '未填写', changed: true };
    if (docMode === 'url') {
      const next = (form?.docUrl || '').trim();
      if (next && next !== (requirement?.docUrl || '')) return { label: next, changed: true };
      if (!next && (requirement?.docUrl || '') && !requirement?.docName) return { label: '未填写', changed: true };
    }
    return { label: docNameLabel(requirement?.docName, requirement?.docUrl), changed: false };
  }, [attachment, clearDoc, docMode, form, requirement]);

  const diff = useMemo(() => {
    if (!requirement || !form) return [];
    const rows: { label: string; from: string; to: string }[] = [];
    for (const field of FIELDS) {
      const next = String(form[field.key] ?? '').trim();
      const current = fieldValue(requirement, field.key);
      if (!next || next === current) continue;
      if (field.key === 'expectedDate') {
        rows.push({ label: field.label, from: current ? formatDate(current, true) : '未填写', to: formatDate(next, true) });
      } else {
        rows.push({ label: field.label, from: current || '未填写', to: next });
      }
    }
    if (docPreview.changed) {
      rows.push({
        label: '需求文档',
        from: docNameLabel(requirement.docName, requirement.docUrl),
        to: docPreview.label
      });
    }
    return rows;
  }, [form, requirement, docPreview]);

  if (!requirement || !form) return null;

  const update = (key: keyof ReturnType<typeof baseForm>, value: string) =>
    setForm((prev) => ({ ...(prev as ReturnType<typeof baseForm>), [key]: value }));

  const switchDocMode = (mode: 'file' | 'url') => {
    if (mode === docMode) return;
    setDocMode(mode);
    if (mode === 'url') setAttachment(null);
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
    if (reason.trim().length < 4) {
      setError('请填写变更原因，说明这条需求为什么要改');
      return;
    }
    if (!diff.length) {
      setError('还没有改动任何内容，改一个字段后再发起变更');
      return;
    }
    for (const step of steps) {
      if (!(state[step.key] ?? []).length) {
        setError(`请为「${step.label}」节点选择至少一位评审人`);
        return;
      }
    }

    const input: RequirementChangeInput = {
      reason: reason.trim(),
      chain: steps.map((step) => ({ reviewers: state[step.key] ?? [] })),
      notifiers
    };
    for (const field of FIELDS) {
      const next = String(form[field.key] ?? '').trim();
      if (next && next !== fieldValue(requirement, field.key)) {
        if (field.key === 'priority') input.priority = next as Priority;
        else input[field.key] = next;
      }
    }
    if (attachment) input.attachment = attachment;
    else if (docMode === 'url') {
      const next = form.docUrl.trim();
      if (next && next !== (requirement.docUrl || '')) input.docUrl = next;
      else if (!next && requirement.docUrl && !requirement.docName) input.clearDoc = true;
    } else if (clearDoc && requirement.docName) {
      input.clearDoc = true;
    }

    setSubmitting(true);
    try {
      await onCreate(input);
      toast(`已发起需求变更 ${requirement.code}，评审顺序：${steps.map((step) => step.label).join(' → ')}`);
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const projectNote = requirement.projectId
    ? `本需求已立项到「${requirement.projectName || requirement.projectCode || '项目'}」，变更生效后会自动提醒项目负责人发起项目变更。`
    : '本需求还未立项，变更生效后直接进入待立项池。';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`发起需求变更 ${requirement.code}`}
      subtitle="改动不会直接覆盖需求，按变更评审链顺序通过后才会写回需求内容"
      width={760}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-change-form" disabled={submitting}>
            {submitting ? <Spinner /> : <GitCompareArrows size={14} />}
            提交变更评审
          </button>
        </>
      }
    >
      <form id="requirement-change-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="req-change-context">
          <div>
            <span>当前需求</span>
            <p>{requirement.title}</p>
          </div>
          <div className="req-change-context-meta">
            <span>提出人 {requirement.proposer}</span>
            <span>由 {actor?.name ?? ''} 发起变更</span>
            <span>{requirement.status === 'reviewing' ? '需求评审中' : requirement.projectId ? '已立项' : '待立项'}</span>
          </div>
        </div>

        <label className="form-field req-change-reason">
          <span className="field-label required">变更原因</span>
          <textarea
            className="textarea"
            rows={2}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="说明为什么要改：业务变化、验收口径调整、还是排期前提变了。变更原因会写入变更记录。"
          />
        </label>

        <div className="req-change-section">
          <h3>修改需求内容</h3>
          <p className="req-change-section-hint">只改动需要变的字段，未改动的字段保持原样。</p>
          <div className="form-grid">
            <FormField label="需求标题" span={2}>
              <input className="input" value={form.title} onChange={(event) => update('title', event.target.value)} />
            </FormField>
            <FormField label="需求背景" span={2}>
              <textarea
                className="textarea"
                rows={3}
                value={form.description}
                onChange={(event) => update('description', event.target.value)}
              />
            </FormField>
            <FormField label="需求类型">
              <select className="select" value={form.category} onChange={(event) => update('category', event.target.value)}>
                {CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="优先级">
              <select className="select" value={form.priority} onChange={(event) => update('priority', event.target.value)}>
                {PRIORITIES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="期望完成时间">
              <input
                className="input"
                type="date"
                value={form.expectedDate}
                onChange={(event) => update('expectedDate', event.target.value)}
              />
            </FormField>
            <FormField label="业务价值">
              <textarea
                className="textarea"
                rows={2}
                value={form.businessValue}
                onChange={(event) => update('businessValue', event.target.value)}
              />
            </FormField>
            <FormField label="验收标准" span={2}>
              <textarea
                className="textarea"
                rows={3}
                value={form.acceptanceCriteria}
                onChange={(event) => update('acceptanceCriteria', event.target.value)}
              />
            </FormField>
            <FormField label="需求文档" span={2} hint="上传新文档或改填在线链接；不改动就沿用原文档。">
              <div className="requirement-doc">
                <div className="segmented requirement-doc-toggle">
                  <button type="button" className={docMode === 'file' ? 'active' : ''} onClick={() => switchDocMode('file')}>
                    上传文档
                  </button>
                  <button type="button" className={docMode === 'url' ? 'active' : ''} onClick={() => switchDocMode('url')}>
                    文档链接
                  </button>
                </div>
                {docMode === 'file' ? (
                  attachment || (requirement.docName && !clearDoc) ? (
                    <div className="requirement-doc-row">
                      <FileUp size={14} />
                      <strong>{attachment?.name ?? requirement.docName}</strong>
                      <em>{((attachment?.size ?? requirement.docSize ?? 0) / 1024).toFixed(0)} KB</em>
                      <span className="requirement-doc-source">{attachment ? <Upload size={12} /> : null}{attachment ? '新上传' : '当前文档'}</span>
                      <button
                        type="button"
                        className="icon-button requirement-doc-remove"
                        aria-label="移除需求文档"
                        onClick={() => {
                          setAttachment(null);
                          setClearDoc(true);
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
                    ? `当前文档：${docNameLabel(requirement.docName, requirement.docUrl)}。单个文件不超过 10MB。`
                    : '链接需以 http:// 或 https:// 开头，评审人点击后在新标签页打开。'}
                </p>
              </div>
            </FormField>
          </div>
        </div>

        <div className="req-change-section">
          <h3>变更差异预览</h3>
          {diff.length ? (
            <ul className="req-change-diff">
              {diff.map((row) => (
                <li key={row.label}>
                  <span>{row.label}</span>
                  <p className="is-from">{row.from}</p>
                  <p className="is-to">{row.to}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="req-change-diff-empty">改动任一字段后，这里会列出「原内容 → 变更后」的对照。</p>
          )}
        </div>

        <div className="req-change-section">
          <h3>变更评审链</h3>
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
          <div className="req-change-summary">
            <span className="req-flow-summary-label">变更影响</span>
            <p>{projectNote}</p>
            <p>共 {steps.length} 个节点，任意节点驳回都会结束本次变更，需求保持原内容。</p>
          </div>
        </div>
      </form>
    </Modal>
  );
}
