import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, FileUp, Send, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { CATEGORIES, MEMBERS, PRIORITIES, SOURCES } from '../lib/constants';
import { toDateInput } from '../lib/format';
import type { Requirement } from '../lib/types';
import { useSession } from '../lib/session';
import { FormField, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (requirement: Requirement) => void;
}

/** 需求默认由室主任接收并组织评审 */
const DEFAULT_RECIPIENT = MEMBERS.find((member) => member.role.includes('室主任'))?.name || MEMBERS[0].name;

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
  recipient: DEFAULT_RECIPIENT,
  businessValue: '',
  acceptanceCriteria: '',
  expectedDate: '',
  docUrl: ''
};

export default function RequirementFormModal({ open, onClose, onCreated }: Props) {
  const [form, setForm] = useState(emptyForm);
  const [docMode, setDocMode] = useState<'file' | 'url'>('file');
  const [attachment, setAttachment] = useState<DocState | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const today = toDateInput(new Date());
  const { toast } = useToast();
  const { actor } = useSession();

  useEffect(() => {
    if (open) {
      setForm(emptyForm);
      setDocMode('file');
      setAttachment(null);
      setError('');
      if (fileRef.current) fileRef.current.value = '';
    }
  }, [open]);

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
      const result = await api.createRequirement({
        ...form,
        docUrl: docMode === 'url' ? form.docUrl.trim() : '',
        attachment: docMode === 'file' ? attachment : null
      });
      toast('需求已提交，等待评审');
      onCreated(result.requirement);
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
      title="录入新需求"
      subtitle="记录真实业务诉求，提交后将进入需求评审池。"
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Send size={14} />}
            提交评审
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
            hint={`需求提交后由接收人组织评审；提出人自动记为当前账号${actor ? ` ${actor.name}` : ''}。`}
          >
            <select
              className="select"
              value={form.recipient}
              onChange={(event) => update('recipient', event.target.value)}
            >
              {MEMBERS.map((member) => (
                <option key={member.name}>{member.name}</option>
              ))}
            </select>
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
                attachment ? (
                  <div className="requirement-doc-row">
                    <FileUp size={14} />
                    <strong>{attachment.name}</strong>
                    <em>{(attachment.size / 1024).toFixed(0)} KB</em>
                    <button
                      type="button"
                      className="icon-button requirement-doc-remove"
                      aria-label="移除需求文档"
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
      </form>
    </Modal>
  );
}
