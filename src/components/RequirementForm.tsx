import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, FileUp, GitCompareArrows, Save, Send, Trash2 } from 'lucide-react';
import { CATEGORIES } from '../lib/constants';
import { toDateInput } from '../lib/format';
import type { Priority, Requirement } from '../lib/types';
import type { RequirementInput } from '../lib/api';
import { api } from '../lib/api';
import { FormField, Modal, PrioritySelect, Spinner } from './ui';
import { Select } from './Select';
import DatePicker from './DatePicker';
import { useToast } from './Toast';
import './change-timeline.css';

/** 表单模式 */
export type RequirementFormMode = 'create' | 'draft' | 'change';

interface DocState {
  name: string;
  size: number;
  data: string;
}
export type { DocState };

const MAX_DOC_BYTES = 10 * 1024 * 1024;

interface SoftwareOption {
  id: number;
  code: string;
  name: string;
  currentVersion: string;
  versions: { id: number; version: string; status: string; releaseDate: string; releasedAt: string | null }[];
}

type SoftwareVersionOption = SoftwareOption['versions'][number];

/** 版本号按数字段比较，避免 1.10 被字符串排序排到 1.9 前面 */
function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split(/[^\d]+/).filter(Boolean).map(Number);
  const pb = b.split(/[^\d]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/**
 * 该软件的最新版本：先比发布时刻（releasedAt，回退到计划发布日 releaseDate），
 * 同一时间再按版本号数字段比较；无版本记录时返回 null，由界面对应提示。
 */
function latestVersionId(versions: SoftwareVersionOption[]): number | null {
  if (!versions.length) return null;
  const latest = versions.reduce((best, item) => {
    const bestDate = best.releasedAt || best.releaseDate || '';
    const itemDate = item.releasedAt || item.releaseDate || '';
    if (itemDate !== bestDate) return itemDate > bestDate ? item : best;
    return isNewerVersion(item.version, best.version) ? item : best;
  });
  return latest.id;
}

const EMPTY_FORM: {
  title: string;
  description: string;
  category: string;
  priority: string;
  source: string;
  businessValue: string;
  acceptanceCriteria: string;
  expectedDate: string;
  docUrl: string;
  softwareId: number | null;
  softwareVersionId: number | null;
} = {
  title: '',
  description: '',
  category: CATEGORIES[0],
  priority: 'P1',
  source: '内部',
  businessValue: '',
  acceptanceCriteria: '',
  expectedDate: '',
  docUrl: '',
  softwareId: null,
  softwareVersionId: null
};

type ChangeFieldKey = keyof Omit<typeof EMPTY_FORM, 'source' | 'docUrl' | 'softwareId'>;

const CHANGE_FIELDS: { key: ChangeFieldKey; label: string }[] = [
  { key: 'title', label: '需求标题' },
  { key: 'description', label: '需求背景' },
  { key: 'category', label: '需求类型' },
  { key: 'priority', label: '优先级' },
  { key: 'expectedDate', label: '期望完成时间' },
  { key: 'businessValue', label: '业务价值' },
  { key: 'acceptanceCriteria', label: '验收标准' },
  { key: 'softwareVersionId' as ChangeFieldKey, label: '基础软件版本' }
];

const FIELD_HINTS: Record<ChangeFieldKey, string> = {
  title: '用一句话描述希望解决的问题',
  description: '当前发生了什么？影响哪些用户或业务流程？',
  category: '',
  priority: '',
  expectedDate: '按业务节奏给出希望交付的日期，评审与立项会沿用。',
  businessValue: '说明解决后带来的业务收益，便于评审时评估优先级。',
  acceptanceCriteria: '建议按条目填写，评审通过后用于项目验收。',
  softwareVersionId: '可选：需求基于的软件版本，便于追溯关联'
};

export interface RequirementFormSubmitInput {
  /** 需求内容（create / draft 含完整字段；change 只含被改动的字段） */
  content: Partial<RequirementInput> & { clearDoc?: boolean };
  /** change 模式额外需要变更原因 */
  reason?: string;
}

export interface RequirementFormProps {
  open: boolean;
  onClose: () => void;
  mode: RequirementFormMode;
  /** create 模式可省略；change 模式必填 */
  requirement?: Requirement | null;
  /** 校验通过后调用：父组件负责提交 API 并刷新 */
  onSubmit: (input: RequirementFormSubmitInput) => Promise<unknown>;
  /** create 模式额外提供：存草稿 */
  onSaveDraft?: (input: RequirementInput) => Promise<unknown>;
}

function baseForm(requirement: Requirement): typeof EMPTY_FORM {
  const form: typeof EMPTY_FORM = {
    title: requirement.title,
    description: requirement.description,
    category: requirement.category,
    priority: requirement.priority as string,
    source: requirement.source,
    expectedDate: requirement.expectedDate || '',
    businessValue: requirement.businessValue,
    acceptanceCriteria: requirement.acceptanceCriteria,
    docUrl: requirement.docUrl || '',
    softwareId: requirement.softwareId ?? null,
    softwareVersionId: requirement.softwareVersionId ?? null
  };
  return form;
}

function fieldValue(requirement: Requirement, key: ChangeFieldKey) {
  return String(requirement[key] ?? '').trim();
}

function docNameLabel(name?: string | null, url?: string | null) {
  return name || url || '未填写';
}

export default function RequirementForm({
  open,
  onClose,
  mode,
  requirement,
  onSubmit,
  onSaveDraft
}: RequirementFormProps) {
  const isChange = mode === 'change';
  const isDraft = mode === 'draft';
  const isCreate = mode === 'create';

  const { toast } = useToast();
  const today = toDateInput(new Date());
  const fileRef = useRef<HTMLInputElement>(null);

  // 表单主状态
  const [form, setForm] = useState(EMPTY_FORM);
  // change 模式：每个字段的"改这个"开关
  const [changeToggles, setChangeToggles] = useState<Record<ChangeFieldKey, boolean>>(
    CHANGE_FIELDS.reduce((acc, f) => { acc[f.key] = false; return acc; }, {} as Record<ChangeFieldKey, boolean>)
  );
  const [changeReason, setChangeReason] = useState('');
  // 文档状态（两种模式都要）
  const [docMode, setDocMode] = useState<'file' | 'url'>('file');
  const [attachment, setAttachment] = useState<DocState | null>(null);
  const [existingDoc, setExistingDoc] = useState<{ name: string; size: number } | null>(null);
  const [clearDoc, setClearDoc] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // 软件版本下拉数据
  const [softwareOptions, setSoftwareOptions] = useState<SoftwareOption[]>([]);

  // 弹窗打开时初始化
  useEffect(() => {
    if (!open) return;
    if (requirement) {
      setForm(baseForm(requirement));
      setDocMode(requirement.docUrl ? 'url' : 'file');
      setExistingDoc(
        requirement.docName ? { name: requirement.docName, size: requirement.docSize ?? 0 } : null
      );
    } else {
      setForm({ ...EMPTY_FORM });
      setDocMode('file');
      setExistingDoc(null);
    }
    // change 模式：默认 title + description + doc 打开开关
    if (isChange) {
      setChangeToggles({
        title: true,
        description: true,
        category: false,
        priority: false,
        expectedDate: false,
        businessValue: false,
        acceptanceCriteria: false,
        softwareVersionId: false
      });
      setChangeReason('');
    } else {
      setChangeToggles(CHANGE_FIELDS.reduce((acc, f) => { acc[f.key] = true; return acc; }, {} as Record<ChangeFieldKey, boolean>));
    }
    setAttachment(null);
    setClearDoc(false);
    setError('');
    if (fileRef.current) fileRef.current.value = '';
    // 拉取软件下拉（轻量失败不阻塞表单）
    api.getSoftwareOptions()
      .then((res) => setSoftwareOptions(res.software))
      .catch(() => setSoftwareOptions([]));
  }, [open, requirement, isChange]);

  const update = (key: keyof typeof EMPTY_FORM, value: string | number | null) => {
    setForm((prev) => {
      const next: typeof EMPTY_FORM = { ...prev };
      if (key === 'softwareId') {
        const sid = value === '' || value === null ? null : Number(value);
        next.softwareId = sid;
        // 切换软件时版本号重置为该软件的最新版本；该软件没有版本记录时留空
        const software = softwareOptions.find((item) => item.id === sid);
        next.softwareVersionId = software ? latestVersionId(software.versions) : null;
      } else if (key === 'softwareVersionId') {
        next.softwareVersionId = value === '' || value === null ? null : Number(value);
      } else {
        (next as unknown as Record<string, string>)[key] = String(value ?? '');
      }
      return next;
    });
  };

  const switchDocMode = (newMode: 'file' | 'url') => {
    if (newMode === docMode) return;
    setDocMode(newMode);
    if (newMode === 'url') setAttachment(null);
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

  // ====== Diff 计算（change 模式实时） ======
  const docPreview = useMemo(() => {
    if (!requirement) return { label: '', changed: false };
    if (attachment) return { label: attachment.name, changed: true };
    if (clearDoc && requirement.docName) return { label: '未填写', changed: true };
    if (docMode === 'url') {
      const next = (form.docUrl || '').trim();
      if (next && next !== (requirement.docUrl || '')) return { label: next, changed: true };
      if (!next && (requirement.docUrl || '') && !requirement.docName) return { label: '未填写', changed: true };
    }
    return { label: docNameLabel(requirement.docName, requirement.docUrl), changed: false };
  }, [attachment, clearDoc, docMode, form.docUrl, requirement]);

  const diff = useMemo(() => {
    if (!isChange || !requirement) return [];
    const rows: { label: string; from: string; to: string; key: string }[] = [];
    for (const field of CHANGE_FIELDS) {
      if (!changeToggles[field.key]) continue;
      const next = String(form[field.key] ?? '').trim();
      const current = fieldValue(requirement, field.key);
      if (!next || next === current) continue;
      if (field.key === 'expectedDate') {
        const fmt = (d: string) => d ? d : '未填写';
        rows.push({ key: field.key, label: field.label, from: fmt(current), to: fmt(next) });
      } else {
        rows.push({ key: field.key, label: field.label, from: current || '未填写', to: next });
      }
    }
    if (docPreview.changed) {
      rows.push({ key: 'doc', label: '需求文档', from: docNameLabel(requirement.docName, requirement.docUrl), to: docPreview.label });
    }
    return rows;
  }, [isChange, requirement, form, changeToggles, docPreview]);

  const hasDocToggle = isChange; // change 模式文档是否变化也需要显式声明
  const docChanged = !!(docPreview.changed || (hasDocToggle && (attachment || clearDoc || (docMode === 'url' && form.docUrl.trim()))));

  // ====== 校验 ======
  const validateBasics = () => {
    if (form.title.trim().length < 2) return '请填写需求标题';
    if (isChange) {
      if (changeReason.trim().length < 4) return '请填写变更原因（至少 4 个字）';
      if (!diff.length && !docChanged) return '还没有改动任何内容，改一个字段后再发起变更';
      return '';
    }
    if (isDraft && requirement?.status === 'draft') {
      // 草稿只需要标题
      return form.title.trim().length < 2 ? '先填写需求标题' : '';
    }
    // create 模式：提交评审前必填
    if (!form.expectedDate) return '请选择期望完成时间';
    if (form.expectedDate < today) return '期望完成时间不能早于今天';
    if (!form.businessValue.trim()) return '请填写业务价值';
    if (!form.acceptanceCriteria.trim()) return '请填写验收标准';
    return '';
  };

  // ====== 构建输入 ======
  const buildContent = (): Partial<RequirementInput> & { clearDoc?: boolean } => {
    if (isChange && requirement) {
      // change 模式：只输出被改动的字段（空对象不合法，让调用方处理）
      const input: Partial<RequirementInput> & { clearDoc?: boolean } = {};
      for (const field of CHANGE_FIELDS) {
        if (!changeToggles[field.key]) continue;
        if (field.key === 'softwareVersionId') {
          // 特殊处理 number 类型
          const next = form.softwareVersionId;
          const current = requirement.softwareVersionId ?? null;
          if (next !== current) input.softwareVersionId = next;
          continue;
        }
        const next = String(form[field.key] ?? '').trim();
        const current = fieldValue(requirement, field.key);
        if (!next || next === current) continue;
        if (field.key === 'priority') input.priority = next as Priority;
        else (input as unknown as Record<string, string>)[field.key] = next;
      }
      if (attachment) input.attachment = attachment;
      else if (docMode === 'url') {
        const next = form.docUrl.trim();
        const currentUrl = requirement.docUrl || '';
        if (next && next !== currentUrl) input.docUrl = next;
        else if (!next && currentUrl && !requirement.docName) input.clearDoc = true;
      } else if (clearDoc && requirement.docName) {
        input.clearDoc = true;
      }
      return input;
    }

    // create / draft
    const result: Partial<RequirementInput> & { clearDoc?: boolean } = {
      title: form.title.trim(),
      description: form.description,
      category: form.category,
      priority: form.priority,
      source: form.source,
      businessValue: form.businessValue,
      acceptanceCriteria: form.acceptanceCriteria,
      expectedDate: form.expectedDate,
      docUrl: docMode === 'url' ? form.docUrl.trim() : '',
      attachment: docMode === 'file' ? attachment : null
    };
    if (form.softwareVersionId) result.softwareVersionId = form.softwareVersionId;
    return result;
  };

  // ====== 保存草稿（仅 create 模式） ======
  const handleSaveDraft = async () => {
    const titleError = form.title.trim().length < 2 ? '先填写需求标题，草稿才能保存' : '';
    setError(titleError);
    if (titleError || !onSaveDraft) return;
    setSubmitting(true);
    try {
      await onSaveDraft(buildContent() as import('../lib/api').RequirementInput);
      toast('草稿已保存，可在「草稿」分类里继续完善');
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  // ====== 提交评审（create / draft / change 统一走这里） ======
  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    const basicsError = validateBasics();
    if (basicsError) {
      setError(basicsError);
      return;
    }

    setSubmitting(true);
    try {
      const content = buildContent();
      await onSubmit({
        content,
        reason: isChange ? changeReason.trim() : undefined
      });
      // Form 侧只负责"第一步：暂存内容并关闭"，真正发起评审在下一步 flow modal
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  // ====== 标题 / 副标题 / 按钮 ======
  const titleMap = {
    create: '录入新需求',
    draft: requirement?.status === 'draft' ? '提交需求评审' : '重新提交需求评审',
    change: `发起需求变更 ${requirement?.code ?? ''}`
  };
  const subtitleMap = {
    create: '记录真实业务诉求；提交后可选择评审节点与审批人。没想好可以先存草稿。',
    draft: '补充完善需求内容，提交评审时将选择各节点审批人。',
    change: '改动不会直接覆盖需求，变更评审通过后才会写回原需求；被驳回或撤回则保持原内容。'
  };
  const submitLabel = isChange ? '下一步：选择变更评审人' : '下一步：选择评审人';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={titleMap[mode]}
      subtitle={subtitleMap[mode]}
      width={isChange ? 900 : 760}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={submitting} type="button">
            取消
          </button>
          {isCreate && onSaveDraft && (
            <button className="btn btn-ghost" type="button" onClick={handleSaveDraft} disabled={submitting}>
              <Save size={14} /> 存草稿
            </button>
          )}
          <button className="btn btn-primary" type="submit" form="requirement-form-unified" disabled={submitting}>
            {submitting ? <Spinner /> : isChange ? <GitCompareArrows size={14} /> : <Send size={14} />}
            {submitLabel}
          </button>
        </>
      }
    >
      <form id="requirement-form-unified" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        {isChange ? (
          <ChangeLayout
            requirement={requirement!}
            form={form}
            changeToggles={changeToggles}
            onToggle={(key, v) => setChangeToggles((prev) => ({ ...prev, [key]: v }))}
            update={update}
            changeReason={changeReason}
            onReason={setChangeReason}
            docMode={docMode}
            setDocMode={setDocMode}
            attachment={attachment}
            existingDoc={existingDoc}
            clearDoc={clearDoc}
            setClearDoc={setClearDoc}
            onFile={handleFile}
            fileRef={fileRef}
            diff={diff}
            docLabel={docPreview.label}
            docChanged={docChanged}
          />
        ) : (
          <CreateDraftLayout
            form={form}
            update={update}
            docMode={docMode}
            setDocMode={setDocMode}
            attachment={attachment}
            existingDoc={existingDoc}
            onFile={handleFile}
            fileRef={fileRef}
            softwareOptions={softwareOptions}
          />
        )}
      </form>
    </Modal>
  );
}

// ========== 两个内部布局组件 ==========

interface CreateDraftLayoutProps {
  form: typeof EMPTY_FORM;
  update: (key: keyof typeof EMPTY_FORM, value: string | number | null) => void;
  docMode: 'file' | 'url';
  setDocMode: (m: 'file' | 'url') => void;
  attachment: DocState | null;
  existingDoc: { name: string; size: number } | null;
  onFile: (file: File | undefined) => void;
  fileRef: React.RefObject<HTMLInputElement>;
  softwareOptions: SoftwareOption[];
}

function CreateDraftLayout({ form, update, docMode, setDocMode, attachment, existingDoc, onFile, fileRef, softwareOptions }: CreateDraftLayoutProps) {
  const selectedSoftware = softwareOptions.find((s) => s.id === form.softwareId) || null;
  return (
    <div className="req-form-layout">
      <section className="req-form-block">
        <h3>基本信息</h3>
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
          <FormField label="需求类型">
            <Select
              value={form.category}
              options={CATEGORIES.map((item) => ({ value: item, label: item }))}
              onChange={(value) => update('category', value)}
              ariaLabel="需求类型"
            />
          </FormField>
          <FormField label="优先级">
            <PrioritySelect value={form.priority} onChange={(value) => update('priority', value)} />
          </FormField>
          <FormField label="需求来源">
            <input className="input" value={form.source} onChange={(event) => update('source', event.target.value)} />
          </FormField>
          <FormField label="期望完成时间" required hint="按业务节奏给出希望交付的日期。">
            <DatePicker
              value={form.expectedDate}
              onChange={(value) => update('expectedDate', value)}
              ariaLabel="期望完成时间"
              placeholder="选择期望完成时间"
            />
          </FormField>
        </div>
      </section>

      <section className="req-form-block req-form-software">
        <h3>基础软件及版本号</h3>
        <div className="form-grid">
          {/* 两列等宽：工控软件有无选项都占一列，版本号紧随其后，不再独占半行 */}
          <FormField label="工控软件" hint="选择需求基于的工控软件。">
            <Select
              value={form.softwareId ? String(form.softwareId) : ''}
              options={[
                { value: '', label: '不指定' },
                ...softwareOptions.map((sw) => ({
                  value: String(sw.id),
                  label: `${sw.name}（${sw.code}）`
                }))
              ]}
              onChange={(value) => update('softwareId', value || null)}
              ariaLabel="工控软件"
            />
          </FormField>
          <FormField
            label="版本号"
            hint={
              !selectedSoftware
                ? '请先选择工控软件'
                : selectedSoftware.versions.length
                  ? `该软件共 ${selectedSoftware.versions.length} 个可选版本，默认选最新`
                  : '该软件暂无版本记录'
            }
          >
            <Select
              value={form.softwareVersionId ? String(form.softwareVersionId) : ''}
              options={
                selectedSoftware && selectedSoftware.versions.length
                  ? [
                      { value: '', label: '不指定' },
                      ...selectedSoftware.versions.map((v) => ({
                        value: String(v.id),
                        label: `v${v.version}（${v.status}）`
                      }))
                    ]
                  : []
              }
              onChange={(value) => update('softwareVersionId', value || null)}
              disabled={!selectedSoftware || selectedSoftware.versions.length === 0}
              placeholder={
                selectedSoftware && !selectedSoftware.versions.length ? '该软件暂无版本记录' : '不指定'
              }
              ariaLabel="版本号"
            />
          </FormField>
        </div>
      </section>

      <section className="req-form-block">
        <h3>核心说明</h3>
        <div className="form-grid">
          <FormField label="需求背景与描述" required span={2}>
            <textarea
              className="textarea"
              value={form.description}
              onChange={(event) => update('description', event.target.value)}
              placeholder="当前发生了什么？影响哪些用户或业务流程？"
              rows={3}
            />
          </FormField>
          <FormField label="业务价值" required hint="说明解决后带来的业务收益。" span={2}>
            <textarea
              className="textarea"
              value={form.businessValue}
              onChange={(event) => update('businessValue', event.target.value)}
              placeholder="例如：预计缩短 40% 处理时长，降低客户投诉率…"
              rows={2}
            />
          </FormField>
          <FormField label="验收标准" required hint="建议按条目填写，评审通过后用于项目验收。" span={2}>
            <textarea
              className="textarea"
              value={form.acceptanceCriteria}
              onChange={(event) => update('acceptanceCriteria', event.target.value)}
              placeholder={'1. 支持…\n2. 在…场景下…'}
              rows={2}
            />
          </FormField>
        </div>
      </section>

      <section className="req-form-block">
        <h3>需求文档（可选）</h3>
        <DocPicker
          docMode={docMode}
          setDocMode={setDocMode}
          attachment={attachment}
          existingDoc={existingDoc}
          onFile={onFile}
          fileRef={fileRef}
          docUrl={form.docUrl}
          onDocUrl={(v) => update('docUrl', v)}
        />
      </section>
    </div>
  );
}

interface ChangeLayoutProps {
  requirement: Requirement;
  form: typeof EMPTY_FORM;
  changeToggles: Record<ChangeFieldKey, boolean>;
  onToggle: (key: ChangeFieldKey, value: boolean) => void;
  update: (key: keyof typeof EMPTY_FORM, value: string) => void;
  changeReason: string;
  onReason: (v: string) => void;
  docMode: 'file' | 'url';
  setDocMode: (m: 'file' | 'url') => void;
  attachment: DocState | null;
  existingDoc: { name: string; size: number } | null;
  clearDoc: boolean;
  setClearDoc: (v: boolean) => void;
  onFile: (file: File | undefined) => void;
  fileRef: React.RefObject<HTMLInputElement>;
  diff: { label: string; from: string; to: string; key: string }[];
  docLabel: string;
  docChanged: boolean;
}

function ChangeLayout({
  requirement, form, changeToggles, onToggle, update,
  changeReason, onReason,
  docMode, setDocMode, attachment, existingDoc, clearDoc, setClearDoc, onFile, fileRef,
  diff, docLabel, docChanged
}: ChangeLayoutProps) {
  return (
    <div className="req-change-layout">
      <section className="req-change-reason-block">
        <span className="field-label required">变更原因</span>
        <textarea
          className="textarea"
          rows={2}
          value={changeReason}
          onChange={(event) => onReason(event.target.value)}
          placeholder="说明为什么要改：业务变化、验收口径调整、还是排期前提变了。变更原因会写入变更记录。"
        />
      </section>

      <section className="req-change-two-col">
        <div className="req-change-fields">
          <h3>选择要修改的字段</h3>
          <p className="req-change-hint">打开开关表示要改这个字段；关闭则保持原值不变。</p>

          {CHANGE_FIELDS.map((field) => {
            const on = changeToggles[field.key];
            const original = fieldValue(requirement, field.key) || '未填写';
            return (
              <div key={field.key} className={`req-change-field-row ${on ? 'is-on' : ''}`}>
                <label className="req-change-toggle">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) => onToggle(field.key, e.target.checked)}
                  />
                  <span>改这个</span>
                  <strong>{field.label}</strong>
                  {!on && <em className="req-change-original">原值：{original}</em>}
                </label>

                {on && (
                  <div className="req-change-edit">
                    {field.key === 'category' || field.key === 'priority' ? (
                      field.key === 'priority' ? (
                        <PrioritySelect
                          value={form.priority}
                          onChange={(value) => update('priority', value)}
                        />
                      ) : (
                        <Select
                          value={form.category}
                          options={CATEGORIES.map((item) => ({ value: item, label: item }))}
                          onChange={(value) => update('category', value)}
                          ariaLabel="需求类型"
                        />
                      )
                    ) : field.key === 'expectedDate' ? (
                      <DatePicker
                        value={form.expectedDate}
                        onChange={(value) => update('expectedDate', value)}
                        ariaLabel="期望完成时间"
                        placeholder="选择期望完成时间"
                      />
                    ) : field.key === 'title' ? (
                      <input
                        className="input"
                        value={form.title}
                        onChange={(event) => update('title', event.target.value)}
                        placeholder={FIELD_HINTS.title}
                      />
                    ) : (
                      <textarea
                        className="textarea"
                        rows={field.key === 'description' ? 3 : 2}
                        value={String(form[field.key] ?? '')}
                        onChange={(event) => update(field.key, event.target.value)}
                        placeholder={FIELD_HINTS[field.key]}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* 文档也当一个可改字段 */}
          <div className={`req-change-field-row ${docChanged ? 'is-on' : ''}`}>
            <label className="req-change-toggle">
              <em className="req-change-original">原文档：{docNameLabel(requirement.docName, requirement.docUrl)}</em>
            </label>
            <div className="req-change-edit">
              <DocPicker
                docMode={docMode}
                setDocMode={setDocMode}
                attachment={attachment}
                existingDoc={existingDoc}
                clearDoc={clearDoc}
                setClearDoc={setClearDoc}
                onFile={onFile}
                fileRef={fileRef}
                docUrl={form.docUrl}
                onDocUrl={(v) => update('docUrl', v)}
              />
            </div>
          </div>
        </div>

        <aside className="req-change-diff-panel">
          <h3>变更预览</h3>
          {diff.length || docChanged ? (
            <>
              <p className="req-change-diff-count">
                共 <strong>{diff.length + (docChanged ? 1 : 0)}</strong> 项改动
              </p>
              <ul className="change-diff is-compact">
                {diff.map((row) => (
                  <li key={row.key}>
                    <span>{row.label}</span>
                    <p className="is-from">{row.from}</p>
                    <p className="is-to">{row.to}</p>
                  </li>
                ))}
                {docChanged && !diff.find((d) => d.key === 'doc') && (
                  <li key="doc">
                    <span>需求文档</span>
                    <p className="is-from">{docNameLabel(requirement.docName, requirement.docUrl)}</p>
                    <p className="is-to">{docLabel}</p>
                  </li>
                )}
              </ul>
            </>
          ) : (
            <p className="change-diff-empty">打开任一字段旁的"改这个"开关并编辑，这里会实时列出差异。</p>
          )}
        </aside>
      </section>
    </div>
  );
}

// ========== 文档选择器（两种模式共用） ==========

interface DocPickerProps {
  docMode: 'file' | 'url';
  setDocMode: (m: 'file' | 'url') => void;
  attachment: DocState | null;
  existingDoc?: { name: string; size: number } | null;
  clearDoc?: boolean;
  setClearDoc?: (v: boolean) => void;
  onFile: (file: File | undefined) => void;
  fileRef: React.RefObject<HTMLInputElement>;
  docUrl: string;
  onDocUrl: (v: string) => void;
}

function DocPicker({
  docMode, setDocMode, attachment, existingDoc, clearDoc, setClearDoc,
  onFile, fileRef, docUrl, onDocUrl
}: DocPickerProps) {
  return (
    <div className="requirement-doc">
      <div className="segmented requirement-doc-toggle">
        <button type="button" className={docMode === 'file' ? 'active' : ''} onClick={() => setDocMode('file')}>
          上传文档
        </button>
        <button type="button" className={docMode === 'url' ? 'active' : ''} onClick={() => setDocMode('url')}>
          文档链接
        </button>
      </div>
      {docMode === 'file' ? (
        attachment || (existingDoc && !clearDoc) ? (
          <div className="requirement-doc-row">
            <FileUp size={14} />
            <strong>{attachment?.name ?? existingDoc?.name}</strong>
            <em>{((attachment?.size ?? existingDoc?.size ?? 0) / 1024).toFixed(0)} KB</em>
            <button
              type="button"
              className="icon-button requirement-doc-remove"
              aria-label="移除需求文档"
              onClick={() => {
                if (existingDoc && setClearDoc) setClearDoc(true);
                onFile(undefined);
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
            onChange={(event) => onFile(event.target.files?.[0])}
          />
        )
      ) : (
        <input
          className="input"
          value={docUrl}
          onChange={(event) => onDocUrl(event.target.value)}
          placeholder="https://… 支持语雀、Confluence 等在线文档地址"
        />
      )}
      <p className="requirement-doc-hint">
        {docMode === 'file'
          ? '支持 pdf / doc / xls / png / zip 等格式，单个文件不超过 10MB。'
          : '链接需以 http:// 或 https:// 开头。'}
      </p>
    </div>
  );
}
