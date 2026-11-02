import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, BellRing, Check, Mail, MessageSquare, RadioTower } from 'lucide-react';
import { api } from '../lib/api';
import { NOTIFY_CHANNELS, roleOf } from '../lib/constants';
import type { Requirement, RequirementStageReview } from '../lib/types';
import { Avatar, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './requirement-flow.css';

interface Props {
  open: boolean;
  onClose: () => void;
  requirement: Requirement | null;
  review: RequirementStageReview | null;
  onDone: () => void;
}

const CHANNEL_ICON: Record<string, typeof Mail> = {
  inbox: RadioTower,
  email: Mail,
  xinhong: MessageSquare
};

export default function RequirementRemindModal({ open, onClose, requirement, review, onDone }: Props) {
  const [channels, setChannels] = useState<string[]>(['inbox']);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    setChannels(['inbox']);
    setNote('');
    setError('');
  }, [open]);

  const toggle = (key: string) =>
    setChannels((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!requirement || !review) return;
    setError('');
    if (!channels.length) {
      setError('请至少选择一个通知通道');
      return;
    }
    setSubmitting(true);
    try {
      const result = await api.remindRequirementReviewers(requirement.id, {
        channels,
        note: note.trim().slice(0, 200)
      });
      const pending = result.pendingChannels.length
        ? `；${result.pendingChannels.join('、')}通道待接入`
        : '';
      toast(`已提醒 ${result.reviewers.join('、')} 提交「${review.label}」结论${pending}`);
      onDone();
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  if (!requirement || !review) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`提醒评审人 · ${requirement.code}`}
      subtitle={
        review.isChange
          ? `变更 ${review.changeCode} 评审中 · 第 ${review.sequence} / ${review.nodeCount} 步 ${review.label}`
          : `当前节点：第 ${review.sequence} / ${review.nodeCount} 步 ${review.label}`
      }
      width={560}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="requirement-remind-form" disabled={submitting}>
            {submitting ? <Spinner /> : <BellRing size={14} />}
            发送提醒
          </button>
        </>
      }
    >
      <form id="requirement-remind-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="req-remind-block">
          <span className="field-label">提醒对象（当前节点评审人）</span>
          <div className="req-remind-targets">
            {review.reviewerMembers.map((member) => (
              <span className="req-remind-target" key={member.name}>
                <Avatar name={member.name} size={22} />
                <strong>{member.name}</strong>
                <em>{roleOf(member.name)}</em>
              </span>
            ))}
          </div>
          <p className="req-remind-wait">
            该节点已等待 {review.waitingDays} 天，提醒会附带
            {review.isChange ? `「${review.changeCode}」的变更内容` : '需求标题'}、当前节点与你的附言。
          </p>
        </div>

        <div className="req-remind-block">
          <span className="field-label">通知通道</span>
          <div className="req-remind-channels">
            {NOTIFY_CHANNELS.map((channel) => {
              const Icon = CHANNEL_ICON[channel.key] ?? BellRing;
              const on = channels.includes(channel.key);
              return (
                <button
                  type="button"
                  key={channel.key}
                  className={`req-remind-channel ${on ? 'is-on' : ''}`}
                  onClick={() => toggle(channel.key)}
                >
                  <span className="req-check-box">{on && <Check size={11} />}</span>
                  <Icon size={14} />
                  <strong>{channel.label}</strong>
                  {channel.ready ? (
                    <em className="ready">已接通</em>
                  ) : (
                    <em className="todo">后续接入</em>
                  )}
                </button>
              );
            })}
          </div>
          <p className="req-remind-wait">
            邮件与信鸿通道已登记在通知服务里，接入前只登记待发送人数、不会真实发出；站内通知会立即出现在评审人的消息中心。
          </p>
        </div>

        <label className="form-field">
          <span className="field-label">附言（可选，最多 200 字）</span>
          <textarea
            className="textarea"
            rows={3}
            value={note}
            maxLength={200}
            onChange={(event) => setNote(event.target.value)}
            placeholder="例如：本周五前需要结论，否则影响排期评审"
          />
        </label>
      </form>
    </Modal>
  );
}
