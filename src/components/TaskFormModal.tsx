import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, CornerDownRight, Save } from 'lucide-react';
import { api } from '../lib/api';
import { PRIORITIES, assigneeNames } from '../lib/constants';
import { addDays, toDateInput } from '../lib/format';
import type { Project, Task } from '../lib/types';
import { AssigneePicker } from './AssigneePicker';
import { FormField, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import { useSession } from '../lib/session';

interface Props {
  open: boolean;
  onClose: () => void;
  project: Project;
  task?: Task | null;
  parentTask?: Task | null;
  /** 启动确认期间，任务责任人编辑自己任务时只能改业务字段，不能调整责任人 */
  startupEditing?: boolean;
  onSaved: () => void;
}

export default function TaskFormModal({
  open,
  onClose,
  project,
  task,
  parentTask,
  startupEditing = false,
  onSaved
}: Props) {
  const [form, setForm] = useState({
    title: '',
    description: '',
    priority: project.priority as string,
    estimateDays: 2,
    startDate: toDateInput(new Date()),
    dueDate: project.endDate || toDateInput(addDays(new Date(), 14))
  });
  const [assignees, setAssignees] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();
  const { actor } = useSession();

  useEffect(() => {
    if (!open) return;
    if (task) {
      setForm({
        title: task.title,
        description: task.description,
        priority: task.priority,
        estimateDays: task.estimateDays,
        startDate: task.startDate || toDateInput(new Date()),
        dueDate: task.dueDate || project.endDate || toDateInput(addDays(new Date(), 14))
      });
      setAssignees(assigneeNames(task));
    } else {
      setForm({
        title: '',
        description: '',
        priority: project.priority,
        estimateDays: 2,
        startDate: toDateInput(new Date()),
        dueDate: project.endDate || toDateInput(addDays(new Date(), 14))
      });
      // 拆解子任务默认责任人为当前操作人；新增一级任务保持原有空值（未分配）
      setAssignees(parentTask && actor?.name ? [actor.name] : []);
    }
    setError('');
  }, [open, task, parentTask, project, actor?.name]);

  const update = (key: keyof typeof form, value: string | number) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  // 编辑已有任务时：如果该任务有子任务，其日期由子任务派生，不可手工编辑
  const isParentWithChildren = !!task && !parentTask && !!(task.children && task.children.length > 0);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    const payload = { ...form, assignee: assignees[0] || '', assignees };
    try {
      if (task) {
        await api.updateTask(task.id, payload);
        toast('任务信息已更新');
      } else {
        await api.createTask(project.id, { ...payload, parentId: parentTask?.id ?? null });
        toast(parentTask ? '子任务已添加' : '任务已创建');
      }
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
      title={task ? '编辑任务' : parentTask ? '添加子任务' : '新增任务'}
      subtitle={
        task
          ? '调整任务信息不会改变当前进度与点检记录。'
          : parentTask
            ? '将工作拆得更细，执行和点检会更清晰。'
            : '先拆出可独立交付的工作项，再逐层拆解。'
      }
      width={660}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="task-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Save size={14} />}
            {task ? '保存修改' : '创建任务'}
          </button>
        </>
      }
    >
      <form id="task-form" onSubmit={handleSubmit}>
        {parentTask && (
          <div className="linked-requirement linked-task-parent">
            <span className="linked-requirement-icon">
              <CornerDownRight size={16} />
            </span>
            <div>
              <span>所属父任务</span>
              <strong>
                {parentTask.wbs} · {parentTask.title}
              </strong>
            </div>
          </div>
        )}
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}
        <div className="form-grid">
          <FormField label="任务名称" required span={2}>
            <input
              className="input"
              value={form.title}
              onChange={(event) => update('title', event.target.value)}
              placeholder="例如：消息列表与筛选器开发"
              autoFocus
            />
          </FormField>
          <FormField label="任务说明" span={2}>
            <textarea
              className="textarea"
              value={form.description}
              onChange={(event) => update('description', event.target.value)}
              placeholder="补充交付内容、边界或注意事项"
              rows={3}
            />
          </FormField>
          {startupEditing ? (
            <div className="form-field">
              <span className="field-label">责任人</span>
              <div className="form-hint" style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>
                启动确认期间只能修改任务的标题、说明、优先级、工期与日期，责任人由项目负责人维护。
              </div>
            </div>
          ) : (
            <AssigneePicker value={assignees} onChange={setAssignees} />
          )}
          <FormField label="优先级">
            <select
              className="select"
              value={form.priority}
              onChange={(event) => update('priority', event.target.value)}
            >
              {PRIORITIES.map((priority) => (
                <option key={priority}>{priority}</option>
              ))}
            </select>
          </FormField>
          <FormField label="预估工时（人天）">
            <input
              className="input"
              type="number"
              min="0.5"
              step="0.5"
              value={form.estimateDays}
              onChange={(event) => update('estimateDays', Number(event.target.value))}
            />
          </FormField>
          <div className="form-field">
            <span className="field-label">计划时间</span>
            <div className="date-pair">
              <input
                className="input"
                type="date"
                value={form.startDate}
                onChange={(event) => update('startDate', event.target.value)}
                disabled={isParentWithChildren}
                title={isParentWithChildren ? '父任务日期由子任务自动计算' : undefined}
              />
              <span>至</span>
              <input
                className="input"
                type="date"
                value={form.dueDate}
                onChange={(event) => update('dueDate', event.target.value)}
                disabled={isParentWithChildren}
                title={isParentWithChildren ? '父任务日期由子任务自动计算' : undefined}
              />
            </div>
            {isParentWithChildren && (
              <div className="form-hint" style={{ color: 'var(--color-text-muted)', fontSize: 12, marginTop: 4 }}>
                该任务有 {task!.children!.length} 个子任务，日期由子任务自动决定
              </div>
            )}
          </div>
        </div>
      </form>
    </Modal>
  );
}
