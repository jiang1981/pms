import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, FileUp, GitCompareArrows, Trash2, Upload } from 'lucide-react';
import { CATEGORIES, PRIORITIES } from '../lib/constants';
import { formatDate } from '../lib/format';
import { useSession } from '../lib/session';
import type { Priority, Requirement } from '../lib/types';
import { FormField, Modal } from './ui';
import './requirement-flow.css';

/** 变更内容：与录入需求一样，人员选择不在这里做，提交内容由调用方带去选人弹窗 */
export interface RequirementChangeInput {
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
}

/** 「提交变更评审」交给调用方的草稿：内容 + 只在弹窗内使用的说明 */
export interface RequirementChangeDraft {
  input: RequirementChangeInput;
  reason: string;
  changedCount: number;
  projectNote: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  requirement: Requirement | null;
  /** 校验通过后把改动内容交出去，由调用方打开评审链选人弹窗 */
  onSubmitReview: (draft: RequirementChangeDraft) => void;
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

/** 需求变更：内容改动 + 差异预览一次填完，评审链在提交后的弹窗里录入 */
export default function RequirementChangeModal({ open, onClose, requirement, onSubmitReview }: Props) {
  const { actor } = useSession();
  const [form, setForm] = useState<ReturnType<typeof baseForm> | null>(null);
  const [reason, setReason] = useState('');
  const [docMode, setDocMode] = useState<'file' | 'url'>('file');
  const [attachment, setAttachment] = useState<DocState | null>(null);
  const [clearDoc, setClearDoc] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open || !requirement) return;
    setForm(baseForm(requirement));
    setReason('');
    setDocMode(requirement.docUrl ? 'url' : 'file');
    setAttachment(null);
    setClearDoc(false);
    setError('');
    if (fileRef.current) fileRef.current.value = '';
  }, [open, requirement]);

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

  const projectNote = requirement.projectId
    ? `本需求已立项到「${requirement.projectName || requirement.projectCode || '项目'}」，变更生效后会自动提醒项目负责人发起项目变更。`
    : '本需求还未立项，变更生效后直接进入待立项池。';

  const handleSubmit = (event: FormEvent) => {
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

    const input: RequirementChangeInput = {};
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

    onSubmitReview({
      input,
      reason: reason.trim(),
      changedCount: diff.length,
      projectNote
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`发起需求变更 ${requirement.code}`}
      subtitle="改动不会直接覆盖需求，按变更评审链顺序通过后才会写回需求内容"
      width={760}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-change-form">
            <GitCompareArrows size={14} />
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
      </form>
    </Modal>
  );
}
