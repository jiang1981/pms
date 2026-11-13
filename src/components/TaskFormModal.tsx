import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, CornerDownRight, Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { MEASURE_METHOD_OPTIONS, assigneeNames } from '../lib/constants';
import { addDays, toDateInput } from '../lib/format';
import type { MeasureMethod, Project, Task } from '../lib/types';
import { AssigneePicker } from './AssigneePicker';
import { FormField, Modal, PrioritySelect, Spinner } from './ui';
import { Checkbox } from './ui/checkbox';
import { Select } from './ui/select';
import DateRangePicker from './DateRangePicker';
import { useToast } from './Toast';
import { useSession } from '../lib/session';

interface ChecklistDraft {
  id?: number;
  name: string;
  weight: number;
  isDod: boolean;
}

function flattenTasks(tasks: Task[] | undefined): Task[] {
  const result: Task[] = [];
  const walk = (nodes: Task[] | undefined) => {
    (nodes || []).forEach((node) => {
      result.push(node);
      walk(node.children);
    });
  };
  walk(tasks);
  return result;
}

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
  const [measureMethod, setMeasureMethod] = useState<MeasureMethod>('remaining');
  const [bacHours, setBacHours] = useState(16);
  const [totalCount, setTotalCount] = useState(0);
  const [dod, setDod] = useState('');
  const [deliverableType, setDeliverableType] = useState('');
  const [deliverableUrl, setDeliverableUrl] = useState('');
  const [isCritical, setIsCritical] = useState(false);
  const [checklist, setChecklist] = useState<ChecklistDraft[]>([]);
  const [dependsOn, setDependsOn] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();
  const { actor } = useSession();

  const dependencyCandidates = useMemo(() => {
    return flattenTasks(project.tasks).filter(
      (item) => !(item.children && item.children.length > 0) && item.id !== task?.id
    );
  }, [project.tasks, task?.id]);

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
      setMeasureMethod(task.measureMethod || 'remaining');
      setBacHours(task.bacHours || Math.max(1, task.estimateDays) * 8);
      setTotalCount(task.totalCount || 0);
      setDod(task.dod || '');
      setDeliverableType(task.deliverableType || '');
      setDeliverableUrl(task.deliverableUrl || '');
      setIsCritical(Boolean(task.isCritical));
      setChecklist(
        (task.checklist || []).map((item) => ({
          id: item.id,
          name: item.name,
          weight: item.weight,
          isDod: item.isDod
        }))
      );
      setDependsOn((task.dependencies || []).map((item) => item.dependsOnId));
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
      setMeasureMethod('remaining');
      setBacHours(16);
      setTotalCount(0);
      setDod('');
      setDeliverableType('');
      setDeliverableUrl('');
      setIsCritical(false);
      setChecklist([]);
      setDependsOn([]);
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
    const payload = {
      ...form,
      assignee: assignees[0] || '',
      assignees,
      measureMethod,
      bacHours,
      totalCount,
      dod,
      deliverableType,
      deliverableUrl,
      isCritical,
      checklist,
      dependsOn
    };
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
          ? '进度由日报条目与验收自动计算，调整任务信息不会改变当前进度。'
          : parentTask
            ? '将工作拆得更细，执行和进度写回会更清晰。'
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
            <PrioritySelect value={form.priority} onChange={(value) => update('priority', value)} />
          </FormField>
          <FormField label="预估工时（人天）">
            <input
              className="input"
              type="number"
              min="0.5"
              step="0.5"
              value={form.estimateDays}
              onChange={(event) => {
                const days = Number(event.target.value);
                update('estimateDays', days);
                setBacHours(Math.max(1, days) * 8);
              }}
            />
          </FormField>
          <FormField label="计量方式">
            <Select
              value={measureMethod}
              options={MEASURE_METHOD_OPTIONS.map((item) => ({
                value: item.key,
                label: item.label
              }))}
              onChange={(value) => setMeasureMethod(value as MeasureMethod)}
              ariaLabel="计量方式"
            />
            <div className="form-hint" style={{ color: 'var(--color-text-muted)', fontSize: 12, marginTop: 4 }}>
              {MEASURE_METHOD_OPTIONS.find((item) => item.key === measureMethod)?.hint}
            </div>
          </FormField>
          <FormField label="BAC（小时）">
            <input
              className="input"
              type="number"
              min="1"
              step="0.5"
              value={bacHours}
              onChange={(event) => setBacHours(Number(event.target.value))}
            />
          </FormField>
          {measureMethod === 'count' && (
            <FormField label="计划总量">
              <input
                className="input"
                type="number"
                min="1"
                step="1"
                value={totalCount}
                onChange={(event) => setTotalCount(Number(event.target.value))}
              />
            </FormField>
          )}
          <FormField label="交付物类型">
            <input
              className="input"
              value={deliverableType}
              onChange={(event) => setDeliverableType(event.target.value)}
              placeholder="文档 / 代码 / 图纸 / 报告"
            />
          </FormField>
          <FormField label="交付物链接">
            <input
              className="input"
              value={deliverableUrl}
              onChange={(event) => setDeliverableUrl(event.target.value)}
              placeholder="https://"
            />
          </FormField>
          <FormField label="完成定义 DoD" span={2}>
            <textarea
              className="textarea"
              value={dod}
              onChange={(event) => setDod(event.target.value)}
              placeholder="什么样的结果算完成，例如：接口联调通过、现场签字确认"
              rows={2}
            />
          </FormField>
          <FormField label="前置依赖" span={2}>
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                maxHeight: 132,
                overflowY: 'auto',
                padding: '6px 0'
              }}
            >
              {dependencyCandidates.length === 0 && (
                <span className="form-hint" style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>
                  暂无可选的前置任务
                </span>
              )}
              {dependencyCandidates.map((item) => (
                <label
                  key={item.id}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}
                >
                  <Checkbox
                    checked={dependsOn.includes(item.id)}
                    onCheckedChange={(value) =>
                      setDependsOn((prev) =>
                        value === true ? [...prev, item.id] : prev.filter((id) => id !== item.id)
                      )
                    }
                  />
                  {item.title}
                </label>
              ))}
            </div>
          </FormField>
          <label className="form-field" style={{ gridColumn: 'span 2', display: 'flex', gap: 8, alignItems: 'center' }}>
            <Checkbox checked={isCritical} onCheckedChange={(value) => setIsCritical(value === true)} />
            <span style={{ fontSize: 13 }}>标记为关键路径任务</span>
          </label>
          {measureMethod === 'checklist' && (
            <div className="form-field" style={{ gridColumn: 'span 2' }}>
              <span className="field-label">检查项（权重合计建议 100）</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {checklist.map((item, index) => (
                  <div key={item.id ?? index} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      className="input"
                      value={item.name}
                      placeholder={`检查项 ${index + 1}`}
                      onChange={(event) =>
                        setChecklist((prev) =>
                          prev.map((row, rowIndex) =>
                            rowIndex === index ? { ...row, name: event.target.value } : row
                          )
                        )
                      }
                    />
                    <input
                      className="input"
                      type="number"
                      min="0"
                      step="5"
                      style={{ width: 96 }}
                      value={item.weight}
                      onChange={(event) =>
                        setChecklist((prev) =>
                          prev.map((row, rowIndex) =>
                            rowIndex === index ? { ...row, weight: Number(event.target.value) } : row
                          )
                        )
                      }
                    />
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                      <Checkbox
                        checked={item.isDod}
                        onCheckedChange={(value) =>
                          setChecklist((prev) =>
                            prev.map((row, rowIndex) =>
                              rowIndex === index ? { ...row, isDod: value === true } : row
                            )
                          )
                        }
                      />
                      DoD
                    </label>
                    <button
                      className="inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[var(--ink-400)] transition-[background,color] duration-[160ms] hover:bg-[var(--surface-muted)] hover:text-[var(--ink-700)]"
                      type="button"
                      onClick={() => setChecklist((prev) => prev.filter((_, rowIndex) => rowIndex !== index))}
                      aria-label="删除检查项"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
                <button
                  className="btn btn-ghost btn-sm"
                  type="button"
                  onClick={() => setChecklist((prev) => [...prev, { name: '', weight: 20, isDod: false }])}
                >
                  <Plus size={14} /> 添加检查项
                </button>
              </div>
            </div>
          )}
          <div className="form-field">
            <span className="field-label">计划时间</span>
            <DateRangePicker
              startDate={form.startDate}
              endDate={form.dueDate}
              onChange={(startDate, dueDate) => {
                update('startDate', startDate);
                update('dueDate', dueDate);
              }}
              disabled={isParentWithChildren}
              ariaLabel="任务计划时间"
            />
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
