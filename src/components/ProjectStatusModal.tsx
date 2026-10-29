import { useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, Ban, CheckCircle2, Pause, Play, ShieldOff } from 'lucide-react';
import { api } from '../lib/api';
import { PROJECT_STATUS_META } from '../lib/constants';
import type { Project, ProjectStatus } from '../lib/types';
import { Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './lifecycle.css';

interface Props {
  project: Project;
  status: ProjectStatus;
  onClose: () => void;
  onDone: () => void;
}

const STATUS_ACTION: Record<
  string,
  { title: string; cta: string; subtitle: string; icon: typeof Pause; danger?: boolean }
> = {
  on_hold: {
    title: '暂停项目',
    cta: '确认暂停',
    subtitle: '暂停后项目不再计入活跃交付节奏，周期与任务分解仍需通过「项目变更」调整。',
    icon: Pause
  },
  in_progress: {
    title: '恢复项目',
    cta: '确认恢复',
    subtitle: '恢复为「进行中」，项目重新进入活跃交付节奏。',
    icon: Play
  },
  aborted: {
    title: '中止项目',
    cta: '确认中止',
    subtitle: '中止表示项目不再继续交付，状态将进入终态，无法恢复或再发起变更。',
    icon: Ban,
    danger: true
  },
  completed: {
    title: '标记项目完成',
    cta: '确认完成',
    subtitle: '手动结项后项目进入终态，任务点检与项目变更都会关闭。',
    icon: CheckCircle2
  }
};

export default function ProjectStatusModal({ project, status, onClose, onDone }: Props) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  const action = STATUS_ACTION[status];
  const unfinished = project.taskStats.todo + project.taskStats.inProgress;
  const reasonRequired = status === 'aborted' || (status === 'completed' && unfinished > 0);
  const reasonLabel =
    status === 'aborted' ? '中止原因' : status === 'completed' ? '结项说明' : '备注（可选）';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (reasonRequired && reason.trim().length < 4) {
      setError(
        status === 'aborted'
          ? '请填写中止原因，方便后续复盘'
          : `仍有 ${unfinished} 项任务未到 100%，请填写提前结项说明`
      );
      return;
    }
    setSaving(true);
    setError('');
    try {
      const result = await api.updateProjectStatus(project.id, { status, reason: reason.trim() });
      toast(
        `项目状态已更新为「${PROJECT_STATUS_META[status]?.label}」，已通知 ${result.notified} 位成员${
          result.releaseHint ? '；如涉及上位机变更，请在项目页提交新版本' : ''
        }`
      );
      onDone();
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!action) return null;
  const Icon = action.icon;

  return (
    <Modal
      open
      onClose={saving ? () => undefined : onClose}
      title={action.title}
      subtitle={action.subtitle}
      width={560}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            className={`btn ${action.danger ? 'btn-danger' : 'btn-primary'}`}
            type="submit"
            form="project-status-form"
            disabled={saving}
          >
            {saving ? <Spinner /> : <Icon size={14} />}
            {action.cta}
          </button>
        </>
      }
    >
      <form id="project-status-form" onSubmit={submit}>
        {error && <div className="form-error">{error}</div>}
        <div className="status-change-preview">
          <div>
            <span>当前状态</span>
            <strong>{PROJECT_STATUS_META[project.status]?.label}</strong>
          </div>
          <ArrowRight size={15} />
          <div>
            <span>调整为</span>
            <strong className={action.danger ? 'text-danger' : ''}>{PROJECT_STATUS_META[status]?.label}</strong>
          </div>
        </div>
        {status === 'completed' && unfinished > 0 && (
          <p className="status-change-hint">
            <ShieldOff size={13} />
            项目还有 {unfinished} 项任务未到达 100%（{project.taskStats.todo} 项未开始 ·{' '}
            {project.taskStats.inProgress} 项推进中），提前结项需要说明原因。全部任务点检到 100% 时系统会自动完成项目。
          </p>
        )}
        <label className="form-field">
          <span className="field-label">
            {reasonLabel}
            {reasonRequired ? <em className="field-required">必填</em> : null}
          </span>
          <textarea
            className="textarea"
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={
              status === 'aborted'
                ? '例如：客户取消该机型试产，需求转入下一年度规划'
                : status === 'completed'
                  ? '例如：剩余任务已合并到 PM-2026-002 继续跟进，本项目按验收结论结项'
                  : '可简要说明暂停或恢复的背景'
            }
          />
        </label>
      </form>
    </Modal>
  );
}
