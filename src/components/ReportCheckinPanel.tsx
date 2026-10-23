import { useEffect, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ClipboardCheck,
  CircleDashed,
  RefreshCw,
  X
} from 'lucide-react';
import { api } from '../lib/api';
import { CURRENT_USER, MEMBERS, assigneeNames, assigneeSummary } from '../lib/constants';
import { getIdentity } from '../lib/identity';
import { formatShortDateTime } from '../lib/format';
import type { ReportProjectSection, ReportSectionTask } from '../lib/types';
import { Avatar, FormField, ProgressBar, Spinner } from './ui';

interface Props {
  sections: ReportProjectSection[];
  stale: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onCheckedIn: (task: ReportSectionTask) => void;
}

interface Draft {
  progress: number;
  note: string;
  blocker: string;
  author: string;
}

function createDraft(task: ReportSectionTask): Draft {
  const me = getIdentity() || CURRENT_USER.name;
  const owners = assigneeNames(task);
  const author = owners.includes(me)
    ? me
    : owners.find((name) => MEMBERS.some((member) => member.name === name)) || me;
  return {
    progress: task.progress,
    note: '',
    blocker: task.blocker || '',
    author
  };
}

function CheckinTask({
  task,
  open,
  onToggle,
  onDone
}: {
  task: ReportSectionTask;
  open: boolean;
  onToggle: () => void;
  onDone: (task: ReportSectionTask) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => createDraft(task));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setDraft(createDraft(task));
      setError('');
    }
  }, [open, task]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.note.trim()) {
      setError('请填写本次进展说明');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api.checkinTask(task.id, {
        progress: draft.progress,
        note: draft.note.trim(),
        blocker: draft.progress >= 100 ? '' : draft.blocker.trim(),
        author: draft.author
      });
      setSubmitting(false);
      onDone(task);
    } catch (requestError) {
      setError((requestError as Error).message);
      setSubmitting(false);
    }
  };

  return (
    <div
      className={[
        'checkin-task',
        `is-${task.status}`,
        task.checkin ? 'is-checked' : '',
        task.blocked ? 'is-blocked' : '',
        task.isOverdue ? 'is-overdue' : ''
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="checkin-task-main">
        <span className="checkin-task-mark">
          {task.checkin ? <Check size={11} /> : <CircleDashed size={13} />}
        </span>
        <div className="checkin-task-copy">
          <div className="checkin-task-top">
            <strong>{task.title}</strong>
            <span className="checkin-task-tags">
              {task.blocked && <span className="checkin-chip is-risk">阻塞</span>}
              {task.isOverdue && <span className="checkin-chip is-warn">逾期</span>}
              <span className="checkin-chip">{task.priority}</span>
            </span>
          </div>
          <div className="checkin-task-meta">
            <span className="checkin-task-owner" title={assigneeNames(task).join('、') || undefined}>
              <Avatar name={task.assignee || '未分配'} size={18} />
              {assigneeSummary(task)}
            </span>
            <span className="checkin-task-progress">当前 {task.progress}%</span>
            {task.dueDate && <span>截止 {task.dueDate.replaceAll('-', '.')}</span>}
            {task.checkin ? (
              <span className="checkin-task-time">
                <CheckCircle2 size={12} />
                {task.checkin.previousProgress}% → {task.checkin.progress}% ·{' '}
                {formatShortDateTime(task.checkin.createdAt)}
              </span>
            ) : (
              <span className="checkin-task-pending">本周尚未点检</span>
            )}
          </div>
          {task.checkin?.note && <p className="checkin-task-note">{task.checkin.note}</p>}
        </div>
        <button
          type="button"
          className={open ? 'btn btn-ghost btn-sm' : 'btn btn-soft btn-sm'}
          onClick={onToggle}
          disabled={!open && submitting}
        >
          {open ? <X size={13} /> : <ClipboardCheck size={13} />}
          {open ? '收起' : task.checkin ? '再次点检' : '点检进度'}
        </button>
      </div>

      {open && (
        <form className="checkin-inline-form" onSubmit={handleSubmit}>
          <div className="checkin-inline-grid">
            <div className="checkin-progress-panel">
              <div className="checkin-progress-head">
                <span>本次进度</span>
                <div className="checkin-progress-value">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={draft.progress}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        progress: Math.min(100, Math.max(0, Math.round(Number(event.target.value) || 0)))
                      }))
                    }
                    aria-label={`${task.title} 进度百分比`}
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
                value={draft.progress}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, progress: Number(event.target.value) }))
                }
                style={{ '--range-value': `${draft.progress}%` } as CSSProperties}
                aria-label={`${task.title} 进度滑块`}
              />
              <div className="checkin-presets">
                {[25, 50, 75, 100].map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={draft.progress === value ? 'active' : ''}
                    onClick={() => setDraft((prev) => ({ ...prev, progress: value }))}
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
                  点检后进度变化：{task.progress}% <strong>→</strong> {draft.progress}%
                  {draft.progress >= 100 ? '，任务将标记为已完成' : ''}
                </span>
              </div>
              <ProgressBar value={draft.progress} height={5} className="mt-12" />
            </div>

            <div className="checkin-inline-fields">
              <FormField label="进展说明" required>
                <textarea
                  className="textarea"
                  rows={2}
                  value={draft.note}
                  onChange={(event) => setDraft((prev) => ({ ...prev, note: event.target.value }))}
                  placeholder="本次完成了什么？下一步计划是什么？"
                />
              </FormField>
              <div className="checkin-inline-pair">
                <FormField label="阻塞与风险">
                  <input
                    className="input"
                    value={draft.blocker}
                    disabled={draft.progress >= 100}
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, blocker: event.target.value }))
                    }
                    placeholder="留空表示无阻塞"
                  />
                </FormField>
                <FormField label="点检人">
                  <select
                    className="select"
                    value={draft.author}
                    onChange={(event) => setDraft((prev) => ({ ...prev, author: event.target.value }))}
                  >
                    {MEMBERS.map((member) => (
                      <option key={member.name}>{member.name}</option>
                    ))}
                  </select>
                </FormField>
              </div>
              {error && (
                <div className="form-error">
                  <AlertCircle size={13} /> {error}
                </div>
              )}
              <div className="checkin-inline-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={onToggle} disabled={submitting}>
                  取消
                </button>
                <button className="btn btn-primary btn-sm" type="submit" disabled={submitting}>
                  {submitting ? <Spinner /> : <ClipboardCheck size={13} />}
                  提交点检
                </button>
              </div>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}

export default function ReportCheckinPanel({
  sections,
  stale,
  refreshing,
  onRefresh,
  onCheckedIn
}: Props) {
  const [openTaskId, setOpenTaskId] = useState<number | null>(null);
  const groups = sections.map((section) => ({ section, tasks: section.tasks ?? [] }));
  const totalTasks = groups.reduce((sum, group) => sum + group.tasks.length, 0);
  const legacySnapshot = sections.length > 0 && totalTasks === 0;
  const checkedTasks = groups.reduce(
    (sum, group) => sum + group.tasks.filter((task) => task.checkin).length,
    0
  );
  const uncheckedWorking = groups.reduce(
    (sum, group) =>
      sum + group.tasks.filter((task) => task.status === 'in_progress' && !task.checkin).length,
    0
  );

  return (
    <div className="editor-checkin">
      <div className="editor-checkin-bar">
        <span className="editor-checkin-icon">
          <ClipboardCheck size={15} />
        </span>
        <div className="editor-checkin-count">
          <strong>
            细分任务点检 {checkedTasks} / {totalTasks}
          </strong>
          <p>
            {legacySnapshot
              ? '当前快照还没有细分任务明细，点击「刷新点检状态」重新汇总。'
              : totalTasks
                ? uncheckedWorking
                  ? `${uncheckedWorking} 项进行中任务本周还没有点检，建议先确认进展再写综述。`
                  : '本周纳入周报的细分任务均已确认进展。'
                : '所选项目还没有细分任务，请先在项目里完成任务拆解。'}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={onRefresh}
          disabled={refreshing || !sections.length}
        >
          {refreshing ? <Spinner /> : <RefreshCw size={13} />}
          刷新点检状态
        </button>
      </div>

      {stale && Boolean(sections.length) && (
        <div className="editor-checkin-stale">
          <AlertCircle size={13} />
          列表基于上一次汇总，切换统计范围后请重新汇总或刷新点检状态。
        </div>
      )}

      {sections.length ? (
        <div className="editor-checkin-groups">
          {groups.map(({ section, tasks }) => {
            const checked = tasks.filter((task) => task.checkin).length;
            return (
              <div className="checkin-group" key={section.projectId}>
                <div className="checkin-group-head">
                  <span className="scope-project-code">{section.code}</span>
                  <div className="checkin-group-title">
                    <strong>{section.name}</strong>
                    <span>
                      <Avatar name={section.owner} size={17} />
                      {section.owner} · 项目进度 {section.progress}%
                    </span>
                  </div>
                  <span className={`checkin-group-count ${checked === tasks.length && tasks.length ? 'is-full' : ''}`}>
                    {checked} / {tasks.length} 已点检
                  </span>
                </div>
                {tasks.length ? (
                  <div className="checkin-task-list">
                    {tasks.map((task) => (
                      <CheckinTask
                        key={task.id}
                        task={task}
                        open={openTaskId === task.id}
                        onToggle={() =>
                          setOpenTaskId((prev) => (prev === task.id ? null : task.id))
                        }
                        onDone={(checked) => {
                          setOpenTaskId(null);
                          onCheckedIn(checked);
                        }}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="checkin-group-empty">该项目暂无细分任务。</div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="scope-empty">
          先在「统计范围」中选择项目并生成数据快照，这里就会列出对应的细分任务。
        </div>
      )}
    </div>
  );
}
