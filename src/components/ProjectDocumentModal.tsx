import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, FileUp, Save, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { PROJECT_DOC_KINDS } from '../lib/constants';
import type { ProjectDocumentKind } from '../lib/types';
import { FormField, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  projectId: number;
  onClose: () => void;
  onSaved: () => void;
}

type ManualKind = Exclude<ProjectDocumentKind, 'requirement'>;

const MAX_DOC_BYTES = 10 * 1024 * 1024;

const emptyForm = {
  kind: 'design' as ManualKind,
  title: '',
  url: '',
  note: ''
};

export default function ProjectDocumentModal({ open, projectId, onClose, onSaved }: Props) {
  const [form, setForm] = useState(emptyForm);
  const [docMode, setDocMode] = useState<'file' | 'url'>('url');
  const [attachment, setAttachment] = useState<{ name: string; size: number; data: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  useEffect(() => {
    if (open) {
      setForm(emptyForm);
      setDocMode('url');
      setAttachment(null);
      setError('');
      if (fileRef.current) fileRef.current.value = '';
    }
  }, [open]);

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
      setError('项目文档大小不能超过 10MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setAttachment({ name: file.name, size: file.size, data: String(reader.result ?? '') });
    reader.onerror = () => setError('项目文档读取失败，请重试');
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    const title = form.title.trim();
    if (title.length < 2) {
      setError('请填写文档名称，便于其他人在卡片里认出它');
      return;
    }
    if (docMode === 'url' && !form.url.trim() && !attachment) {
      setError('请上传项目文档或填写文档链接');
      return;
    }
    if (docMode === 'file' && !attachment) {
      setError('请选择要上传的项目文档');
      return;
    }
    setSubmitting(true);
    try {
      await api.addProjectDocument(projectId, {
        kind: form.kind,
        title,
        url: docMode === 'url' ? form.url.trim() : '',
        note: form.note.trim(),
        attachment: docMode === 'file' && attachment ? { name: attachment.name, data: attachment.data } : null
      });
      toast('项目文档已登记');
      onSaved();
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
      title="登记项目文档"
      subtitle="把设计方案、评审记录等输出物挂到项目上，随时可以回溯。"
      width={620}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="project-doc-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Save size={14} />}
            保存文档
          </button>
        </>
      }
    >
      <form id="project-doc-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
        <div className="form-grid">
          <FormField label="文档类型">
            <select
              className="select"
              value={form.kind}
              onChange={(event) => setForm((prev) => ({ ...prev, kind: event.target.value as ManualKind }))}
            >
              {Object.entries(PROJECT_DOC_KINDS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="文档名称" required>
            <input
              className="input"
              value={form.title}
              onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))}
              placeholder="例如：客户 360 视图技术方案 v1"
              autoFocus
            />
          </FormField>
          <FormField
            label="文档地址"
            span={2}
            hint="上传文档或填写在线文档链接，二选一即可；项目成员在卡片里直接打开。"
          >
            <div className="requirement-doc">
              <div className="segmented requirement-doc-toggle">
                <button
                  type="button"
                  className={docMode === 'url' ? 'active' : ''}
                  onClick={() => switchDocMode('url')}
                >
                  文档链接
                </button>
                <button
                  type="button"
                  className={docMode === 'file' ? 'active' : ''}
                  onClick={() => switchDocMode('file')}
                >
                  上传文档
                </button>
              </div>
              {docMode === 'url' ? (
                <input
                  className="input"
                  value={form.url}
                  onChange={(event) => setForm((prev) => ({ ...prev, url: event.target.value }))}
                  placeholder="https://… 支持语雀、Confluence 等在线文档地址"
                />
              ) : attachment ? (
                <div className="requirement-doc-row">
                  <FileUp size={14} />
                  <strong>{attachment.name}</strong>
                  <em>{(attachment.size / 1024).toFixed(0)} KB</em>
                  <button
                    type="button"
                    className="icon-button requirement-doc-remove"
                    aria-label="移除项目文档"
                    onClick={() => {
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
              )}
              <p className="requirement-doc-hint">
                {docMode === 'url'
                  ? '链接需以 http:// 或 https:// 开头，点击后在新标签页打开。'
                  : '支持 pdf / doc / xls / png / zip 等格式，单个文件不超过 10MB。'}
              </p>
            </div>
          </FormField>
          <FormField label="说明" span={2} hint="补充这份文档覆盖的范围、评审结论或待办，便于后续追溯。">
            <textarea
              className="textarea"
              value={form.note}
              onChange={(event) => setForm((prev) => ({ ...prev, note: event.target.value }))}
              placeholder="例如：2026-10-18 方案评审通过，遗留埋点字段待确认。"
              rows={3}
            />
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
