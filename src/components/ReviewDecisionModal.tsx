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

        <div className="review-decision-context">
          <div>
            <span>流程发起人</span>
            <strong>
              <Avatar name={review.initiator} size={20} />
              {review.initiator}
            </strong>
          </div>
          <div>
            <span>本节点评审人</span>
            <strong>{node.reviewers.join(' / ')}</strong>
          </div>
          <div>
            <span>已通过节点</span>
            <strong>
              {review.decidedCount - (node.decision === 'pending' ? 0 : 1)}/{review.nodeCount - 1}
            </strong>
          </div>
        </div>

        <div className="review-decision-checklist">
          <span className="review-decision-label">需确认的内容</span>
          {node.roleChecklist.map((item) => {
            const checked = confirmed.includes(item);
            return (
              <button
                type="button"
                key={item}
                className={`review-check-item ${checked ? 'is-on' : ''}`}
                onClick={() =>
                  setConfirmed((prev) =>
                    prev.includes(item) ? prev.filter((entry) => entry !== item) : [...prev, item]
                  )
                }
              >
                <span className="review-check-mark">{checked && <Check size={11} />}</span>
                {item}
              </button>
            );
          })}
        </div>

        <div className="segmented review-decision">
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
              <div className="review-decision-evidence">
                {node.evidence.attachmentRequired && (
                  <div className="review-evidence-block">
                    <span className="review-decision-label required">
                      {node.evidence.attachmentRequired}
                    </span>
                    {attachment ? (
                      <div className="review-attachment-row">
                        <FileUp size={14} />
                        <strong>{attachment.name}</strong>
                        <em>{(attachment.size / 1024).toFixed(0)} KB</em>
                        <button
                          type="button"
                          className="icon-button review-attachment-remove"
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
                        className="input review-file-input"
                        type="file"
                        onChange={(event) => handleFile(event.target.files?.[0])}
                      />
                    )}
                    <p className="review-evidence-hint">
                      支持 pdf / doc / xls / png / zip 等格式，单个文件不超过 10MB。
                    </p>
                  </div>
                )}

                {trialFields.length > 0 && (
                  <div className="review-evidence-block">
                    <span className={`review-decision-label ${node.evidence.trial === 'required' ? 'required' : ''}`}>
                      试流结论
                    </span>
                    <div className="review-trial-grid">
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
            <select className="select" value={reviewer} onChange={(event) => setReviewer(event.target.value)}>
              {node.reviewers.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </FormField>
        </div>
      </form>
    </Modal>
  );
}
