import { useEffect, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { AlertCircle, ArrowUpRight, CheckCircle2, ClipboardCheck } from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER, MEMBERS, assigneeNames } from '../lib/constants';
import { getIdentity } from '../lib/identity';
import type { CheckinResult, Task } from '../lib/types';
import { Avatar, Badge, FormField, Modal, ProgressBar, Spinner } from './ui';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  task: Task | null;
  onSaved: (result?: CheckinResult) => void;
}

export default function CheckinModal({ open, onClose, task, onSaved }: Props) {
  const [progress, setProgress] = useState(0);
  const [note, setNote] = useState('');
  const [blocker, setBlocker] = useState('');
  const [author, setAuthor] = useState(() => getIdentity() || CURRENT_USER.name);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open || !task) return;
    setProgress(task.progress);
    setNote('');
    setBlocker(task.blocker || '');
    const me = getIdentity() || CURRENT_USER.name;
    const owners = assigneeNames(task);
    setAuthor(owners.includes(me) ? me : owners[0] || me);
    setError('');
  }, [open, task]);

  if (!task) return null;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const result = await api.checkinTask(task.id, {
        progress,
        note,
        blocker: progress >= 100 ? '' : blocker,
        author
      });
      toast(progress >= 100 ? '任务已点检完成' : '进度点检已记录');
      onSaved(result);
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const owners = assigneeNames(task);
  const nextStatus =
    progress >= 100 ? '标记为已完成' : progress > 0 ? '保持进行中' : '回到待开始';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="任务进度点检"
      subtitle="同步最新进展，让项目风险更早被看见。"
      width={570}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="checkin-form" disabled={submitting}>
            {submitting ? <Spinner /> : <ClipboardCheck size={14} />}
            记录点检
          </button>
        </>
      }
    >
      <form id="checkin-form" onSubmit={handleSubmit}>
        <div className="checkin-task-summary">
          <div className="checkin-task-title">
            <span className="wbs-chip">{task.wbs}</span>
            <strong>{task.title}</strong>
          </div>
          <div className="checkin-task-meta">
            <span className="owner-chip" title={owners.join('、') || undefined}>
              <Avatar name={owners[0] || '未分配'} size={22} /> {owners.join('、') || '未分配'}
            </span>
            <span>当前进度 {task.progress}%</span>
            {task.dueDate && <span>截止 {task.dueDate.replaceAll('-', '.')}</span>}
          </div>
        </div>

        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="checkin-progress-panel">
          <div className="checkin-progress-head">
            <span>本次进度</span>
            <div className="checkin-progress-value">
              <input
                type="number"
                min={0}
                max={100}
                value={progress}
                onChange={(event) =>
                  setProgress(Math.min(100, Math.max(0, Number(event.target.value))))
                }
                aria-label="任务进度百分比"
              />
              <span>%</span>
            </div>
          </div>
          <input
            className="input-range"
            type="range"
            min={0}
            max={100}
            step={5}
            value={progress}
            onChange={(event) => setProgress(Number(event.target.value))}
            style={{ '--range-value': `${progress}%` } as CSSProperties}
          />
          <div className="checkin-presets">
            {[25, 50, 75, 100].map((value) => (
              <button
                key={value}
                type="button"
                className={progress === value ? 'active' : ''}
                onClick={() => setProgress(value)}
              >
                {value === 100 ? (
                  <>
                    <CheckCircle2 size={12} /> 完成
                  </>
                ) : (
                  `${value}%`
                )}
              </button>
            ))}
          </div>
          <div className="checkin-status-hint">
            <ArrowUpRight size={13} />
            <span>
              点检后进度变化：{task.progress}% <strong>→</strong> {progress}%，任务将
              {nextStatus}
            </span>
          </div>
          <ProgressBar value={progress} height={5} className="mt-12" />
        </div>

        <div className="form-grid mt-16">
          <FormField label="进展说明" required span={2}>
            <textarea
              className="textarea"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="本次完成了什么？下一步计划是什么？"
              rows={3}
            />
          </FormField>
          <FormField label="阻塞与风险" span={2} hint="留空表示当前无阻塞；进度达到 100% 后会自动清除阻塞。">
            <input
              className="input"
              value={blocker}
              onChange={(event) => setBlocker(event.target.value)}
              placeholder="例如：等待第三方接口联调，预计影响 1 天"
              disabled={progress >= 100}
            />
          </FormField>
          <FormField label="点检人">
            <select className="select" value={author} onChange={(event) => setAuthor(event.target.value)}>
              {MEMBERS.map((member) => (
                <option key={member.name}>{member.name}</option>
              ))}
            </select>
          </FormField>
          <div className="form-field">
            <span className="field-label">点检结果</span>
            <div className="checkin-result-preview">
              <Badge tone={progress >= 100 ? 'success' : 'info'} dot>
                {progress >= 100 ? '本次完成' : '持续跟进'}
              </Badge>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}
