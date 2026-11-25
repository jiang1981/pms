import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Check, FileUp, Send, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER } from '../lib/constants';
import type {
  ControlSoftware,
  ReviewConfig,
  ReviewNode,
  SoftwareReview,
  SoftwareVersion,
  TrialField
} from '../lib/types';
import { Avatar, FormField, Modal, Spinner } from './ui';
import { Select } from './ui/select';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  software: ControlSoftware;
  version: SoftwareVersion;
  review: SoftwareReview;
  node: ReviewNode;
  config: ReviewConfig;
  onDone: (software: ControlSoftware) => void;
}

const MAX_BYTES = 10 * 1024 * 1024;

interface AttachmentState {
  name: string;
  size: number;
  data: string;
}

export default function ReviewDecisionModal({
  open,
  onClose,
  software,
  version,
  review,
  node,
  config,
  onDone
}: Props) {
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [reviewer, setReviewer] = useState(() =>
    node.reviewers.includes(CURRENT_USER.name) ? CURRENT_USER.name : node.reviewers[0] ?? ''
  );
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [attachment, setAttachment] = useState<AttachmentState | null>(null);
  const [trial, setTrial] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const trialFields: TrialField[] = node.evidence.trial === 'none' ? [] : config.trialFields;

  useEffect(() => {
    if (!open) return;
    setDecision('approve');
    setReviewer(node.reviewers.includes(CURRENT_USER.name) ? CURRENT_USER.name : node.reviewers[0] ?? '');
    setNote('');
    setConfirmed([]);
    setAttachment(null);
    setTrial({});
    setError('');
  }, [open, node]);

  const missingTrial = trialFields.filter((field) => {
    const value = (trial[field.key] ?? '').trim();
    if (!value) return true;
    if (field.key === 'quantity') return !(Number(value) > 0);
    return false;
  });

  const handleFile = (file: File | undefined) => {
    setError('');
    if (!file) {
      setAttachment(null);
      return;
    }
    if (file.size > MAX_BYTES) {
      setError('附件大小不能超过 10MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setAttachment({ name: file.name, size: file.size, data: String(reader.result ?? '') });
    };
    reader.onerror = () => setError('附件读取失败，请重试');
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');

    if (decision === 'reject' && note.trim().length < 4) {
      setError('驳回评审需要写明原因，便于发起人补充后重新提交');
      return;
    }
    if (decision === 'approve') {
      const unchecked = node.roleChecklist.filter((item) => !confirmed.includes(item));
      if (unchecked.length) {
        setError(`请先确认评审要点：${unchecked[0]}`);
        return;
      }
      if (node.evidence.attachmentRequired && !attachment) {
        setError(`「${node.roleLabel}」评审通过时必须上传${node.evidence.attachmentRequired}`);
        return;
      }
      if (node.evidence.trial === 'required' && missingTrial.length) {
        setError(`评审通过前必须完整填写试流结论：${missingTrial.map((field) => field.label).join('、')}`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const result = await api.decideReviewNode(review.id, node.id, {
        decision,
        reviewer,
        note: note.trim(),
        checklist: decision === 'approve' ? confirmed : [],
        attachment: attachment ? { name: attachment.name, data: attachment.data } : null,
        trial: trialFields.length
          ? {
              time: trial.time ?? '',
              machine: trial.machine ?? '',
              quantity: Number(trial.quantity) > 0 ? Number(trial.quantity) : 0,
              line: trial.line ?? '',
              factory: trial.factory ?? ''
            }
          : null
      });
      toast(
        decision === 'approve'
          ? `「${node.roleLabel}」评审通过，流程已${
              result.software.versions?.find((item) => item.id === version.id)?.status === 'approved'
                ? '全部完成并通知下发人'
                : '流转到下一节点'
            }`
          : `「${node.roleLabel}」已驳回，流程发起人 ${review.initiator} 已收到通知`
      );
      onDone(result.software);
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
      title={`节点评审：${node.roleLabel}`}
      subtitle={`${software.name} v${version.version} · 第 ${node.sequence} 步，共 ${review.nodeCount} 个角色节点`}
      width={680}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            className={decision === 'reject' ? 'btn btn-danger' : 'btn btn-primary'}
            type="submit"
            form="review-decision-form"
            disabled={submitting}
          >
            {submitting ? <Spinner /> : decision === 'approve' ? <ShieldCheck size={14} /> : <Send size={14} />}
            {decision === 'approve' ? '通过并流转' : '驳回流程'}
          </button>
        </>
      }
    >
      <form id="review-decision-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="mb-[14px] grid grid-cols-3 gap-[8px] max-[761px]:grid-cols-1">
          <div className="grid gap-[4px] rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-[9px]">
            <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[color:var(--ink-400)]">流程发起人</span>
            <strong className="inline-flex items-center gap-[5px] text-[length:var(--text-meta)] [font-weight:650] text-[color:var(--ink-800)]">
              <Avatar name={review.initiator} size={20} />
              {review.initiator}
            </strong>
          </div>
          <div className="grid gap-[4px] rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-[9px]">
            <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[color:var(--ink-400)]">本节点评审人</span>
            <strong className="inline-flex items-center gap-[5px] text-[length:var(--text-meta)] [font-weight:650] text-[color:var(--ink-800)]">{node.reviewers.join(' / ')}</strong>
          </div>
          <div className="grid gap-[4px] rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-[9px]">
            <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[color:var(--ink-400)]">已通过节点</span>
            <strong className="inline-flex items-center gap-[5px] text-[length:var(--text-meta)] [font-weight:650] text-[color:var(--ink-800)]">
              {review.decidedCount - (node.decision === 'pending' ? 0 : 1)}/{review.nodeCount - 1}
            </strong>
          </div>
        </div>

        <div className="mb-[14px] grid gap-[5px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] p-[12px]">
          <span className="text-[length:var(--text-meta)] [font-weight:650] text-[color:var(--ink-500)]">需确认的内容</span>
          {node.roleChecklist.map((item) => {
            const checked = confirmed.includes(item);
            return (
              <button
                type="button"
                key={item}
                className={`grid grid-cols-[16px_minmax(0,1fr)] items-start gap-[7px] rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-[9px] py-[7px] text-left text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-600)] transition-[border-color,background,color] duration-[140ms] ease-[ease] hover:border-[var(--accent-200)] ${
                  checked
                    ? '!border-[var(--accent-500)] !bg-[var(--accent-50)] !text-[color:var(--accent-900)]'
                    : ''
                }`}
                onClick={() =>
                  setConfirmed((prev) =>
                    prev.includes(item) ? prev.filter((entry) => entry !== item) : [...prev, item]
                  )
                }
              >
                <span
                  className={`mt-[1px] inline-flex h-[16px] w-[16px] items-center justify-center rounded-[4px] border border-[var(--line-strong)] bg-[var(--surface)] text-[color:var(--accent-700)] ${
                    checked
                      ? '!border-[var(--accent-500)] !bg-[var(--accent-500)] !text-white'
                      : ''
                  }`}
                >
                  {checked && <Check size={11} />}
                </span>
                {item}
              </button>
            );
          })}
        </div>

        <div className="segmented mb-[14px]">
          <button
            type="button"
            className={decision === 'approve' ? 'active' : ''}
            onClick={() => setDecision('approve')}
          >
            通过评审
          </button>
          <button
            type="button"
            className={decision === 'reject' ? 'active' : ''}
            onClick={() => setDecision('reject')}
          >
            驳回流程
          </button>
        </div>

        <div className="form-grid">
          <FormField
            label="本节点评审结论"
            span={2}
            hint={
              decision === 'approve'
                ? '通过时可选填，用于记录验证结论与现场要求。'
                : '驳回时必填，将随通知发给流程发起人。'
            }
          >
            <textarea
              className="textarea"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={3}
              placeholder={
                decision === 'approve'
                  ? '例如：39 条用例回归通过，测试结果已上传软件下载 SVN。'
                  : '例如：缺少 48 小时稳定性数据，补充后重新提交评审。'
              }
            />
          </FormField>

          {(node.evidence.attachmentRequired || trialFields.length > 0) &&
            decision === 'approve' && (
              <div className="col-span-full grid gap-[10px] rounded-[10px] border border-[var(--warning-100)] bg-[var(--warning-50)] p-[12px]">
                {node.evidence.attachmentRequired && (
                  <div className="grid gap-[7px]">
                    <span className="text-[length:var(--text-meta)] [font-weight:650] text-[color:var(--danger-600)] after:content-['_*']">
                      {node.evidence.attachmentRequired}
                    </span>
                    {attachment ? (
                      <div className="flex items-center gap-[8px] rounded-[8px] border border-[var(--accent-200)] bg-[var(--surface)] px-[10px] py-[8px] text-[color:var(--accent-700)]">
                        <FileUp size={14} />
                        <strong className="min-w-0 truncate text-[length:var(--text-meta)] font-semibold text-[color:var(--ink-900)]">{attachment.name}</strong>
                        <em className="ml-auto text-[length:var(--text-meta)] not-italic text-[color:var(--ink-400)]">{(attachment.size / 1024).toFixed(0)} KB</em>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label="移除附件"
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
                        className="input !bg-[var(--surface)] !px-[8px] !py-[6px] !text-[length:var(--text-meta)] [&::file-selector-button]:mr-[9px] [&::file-selector-button]:h-[24px] [&::file-selector-button]:cursor-pointer [&::file-selector-button]:rounded-[6px] [&::file-selector-button]:border [&::file-selector-button]:border-[var(--line-strong)] [&::file-selector-button]:bg-[var(--surface-soft)] [&::file-selector-button]:px-[10px] [&::file-selector-button]:text-[length:var(--text-meta)] [&::file-selector-button]:font-semibold [&::file-selector-button]:text-[color:var(--ink-700)] hover:[&::file-selector-button]:border-[var(--accent-500)] hover:[&::file-selector-button]:text-[color:var(--accent-800)]"
                        type="file"
                        onChange={(event) => handleFile(event.target.files?.[0])}
                      />
                    )}
                    <p className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                      支持 pdf / doc / xls / png / zip 等格式，单个文件不超过 10MB。
                    </p>
                  </div>
                )}

                {trialFields.length > 0 && (
                  <div className="grid gap-[7px]">
                    <span className={`text-[length:var(--text-meta)] [font-weight:650] ${node.evidence.trial === 'required' ? "text-[color:var(--danger-600)] after:content-['_*']" : 'text-[color:var(--ink-500)]'}`}>
                      试流结论
                    </span>
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-[10px] rounded-[9px] border border-[var(--line)] bg-[var(--surface)] p-[10px]">
                      {trialFields.map((field) => (
                        <label className="form-field" key={field.key}>
                          <span className="field-label">
                            {field.label}
                            {node.evidence.trial === 'required' && <em>*</em>}
                          </span>
                          <input
                            className="input"
                            type={field.key === 'time' ? 'date' : field.key === 'quantity' ? 'number' : 'text'}
                            min={field.key === 'quantity' ? 1 : undefined}
                            value={trial[field.key] ?? ''}
                            onChange={(event) =>
                              setTrial((prev) => ({ ...prev, [field.key]: event.target.value }))
                            }
                            placeholder={field.hint}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

          <FormField label="提交人" required hint="只能是本节点选定的评审人">
            <Select
              value={reviewer}
              options={node.reviewers.map((name) => ({ value: name, label: name }))}
              onChange={(value) => setReviewer(value)}
              ariaLabel="提交人"
            />
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
