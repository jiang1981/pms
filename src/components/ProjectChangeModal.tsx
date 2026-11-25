import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Check, GitCompareArrows, Plus, Route, X } from 'lucide-react';
import { api } from '../lib/api';
import {
  CHANGE_ITEM_TYPES,
  CHANGE_ITEM_TYPE_META,
  CURRENT_USER,
  MEMBERS,
  PROJECT_STATUS_META,
  assigneeNames,
  roleOf
} from '../lib/constants';
import { getIdentity } from '../lib/identity';
import type {
  ChangeItemKind,
  ChangeRoleConfig,
  PendingRequirementChange,
  Project,
  ProjectStatus,
  Task
} from '../lib/types';
import { AssigneePicker } from './AssigneePicker';
import { MemberPicker } from './MemberPicker';
import ProjectChangeFlowModal, { type ProjectChangeFlowInput } from './ProjectChangeFlowModal';
import { FormField, Modal, PrioritySelect } from './ui';
import DateRangePicker from './DateRangePicker';
import { Select } from './ui/select';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  onClose: () => void;
  project: Project;
  roles: ChangeRoleConfig[];
  tasks: Task[];
  /** 已生效但还没跟进的项目变更的需求变更，选中后双向挂链 */
  pendingRequirementChanges?: PendingRequirementChange[];
  /** 预置状态变更项，用于已中止项目的「重启项目」入口 */
  presetStatus?: ProjectStatus;
  onCreated: () => void;
}

interface DraftItem {
  type: ChangeItemKind;
  summary: string;
  payload: Record<string, unknown>;
}

function emptyAddForm(project: Project) {
  return {
    title: '',
    assignees: [project.owner] as string[],
    priority: project.priority as string,
    estimateDays: 2,
    startDate: project.startDate || '',
    dueDate: project.endDate || '',
    parentId: ''
  };
}

function emptyUpdateForm() {
  return { taskId: '', assignees: [] as string[], priority: '', estimateDays: 0, startDate: '', dueDate: '' };
}

function dateValue(value: string | null | undefined) {
  return value || '';
}

export default function ProjectChangeModal({
  open,
  onClose,
  project,
  roles,
  tasks,
  pendingRequirementChanges,
  presetStatus,
  onCreated
}: Props) {
  const [reason, setReason] = useState('');
  const [impact, setImpact] = useState('');
  const [linkedChangeId, setLinkedChangeId] = useState(0);
  const [itemType, setItemType] = useState<ChangeItemKind>('project_period');
  const [period, setPeriod] = useState({
    startDate: dateValue(project.startDate),
    endDate: dateValue(project.endDate)
  });
  const [statusValue, setStatusValue] = useState<ProjectStatus | ''>('');
  const [ownerValue, setOwnerValue] = useState('');
  const [addForm, setAddForm] = useState(() => emptyAddForm(project));
  const [updateForm, setUpdateForm] = useState(emptyUpdateForm);
  const [deleteTaskId, setDeleteTaskId] = useState('');
  const [items, setItems] = useState<DraftItem[]>([]);
  /** form = 填写变更内容；flow = 提交时确认审批节点 */
  const [stage, setStage] = useState<'form' | 'flow'>('form');
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    setReason('');
    setImpact('');
    setLinkedChangeId(0);
    setItemType(presetStatus ? 'project_status' : 'project_period');
    setPeriod({ startDate: dateValue(project.startDate), endDate: dateValue(project.endDate) });
    setStatusValue(presetStatus ?? '');
    setOwnerValue('');
    setAddForm(emptyAddForm(project));
    setUpdateForm(emptyUpdateForm());
    setDeleteTaskId('');
    setItems([]);
    setStage('form');
    setError('');
  }, [open, project, roles, presetStatus]);

  const flatTasks = useMemo(() => {
    const result: Task[] = [];
    const walk = (list: Task[]) => {
      list.forEach((task) => {
        result.push(task);
        if (task.children?.length) walk(task.children);
      });
    };
    walk(tasks);
    return result;
  }, [tasks]);

  const taskLabel = (task?: Task) => (task ? `${task.wbs} ${task.title}` : '');
  const statusOptions =
    project.status === 'aborted'
      ? (project.reviewRequiredStatuses ?? []).filter((status) => status === 'planning')
      : project.nextStatuses ?? [];
  const selectedStatus = statusOptions.find((status) => status === statusValue) ?? null;
  const selectedUpdateTask = flatTasks.find((task) => String(task.id) === updateForm.taskId) || null;
  const selectedDeleteTask = flatTasks.find((task) => String(task.id) === deleteTaskId) || null;

  const pickUpdateTask = (value: string) => {
    const task = flatTasks.find((item) => String(item.id) === value);
    setUpdateForm(
      task
        ? {
            taskId: value,
            assignees: assigneeNames(task),
            priority: task.priority,
            estimateDays: task.estimateDays,
            startDate: dateValue(task.startDate),
            dueDate: dateValue(task.dueDate)
          }
        : emptyUpdateForm()
    );
  };

  const addItem = () => {
    setError('');
    if (itemType === 'project_period') {
      if (!period.startDate && !period.endDate) {
        setError('请填写调整后的项目日期');
        return;
      }
      if (period.startDate === dateValue(project.startDate) && period.endDate === dateValue(project.endDate)) {
        setError('调整后的日期与当前项目周期一致，无需变更');
        return;
      }
      setItems((prev) => [
        ...prev,
        {
          type: 'project_period',
          summary: `项目周期：${project.startDate || '未设置'} ~ ${project.endDate || '未设置'} → ${
            period.startDate || project.startDate
          } ~ ${period.endDate || project.endDate}`,
          payload: { startDate: period.startDate, endDate: period.endDate }
        }
      ]);
      return;
    }

    if (itemType === 'project_status') {
      if (!selectedStatus) {
        setError('请选择要变更到的项目状态');
        return;
      }
      if (items.some((item) => item.type === 'project_status')) {
        setError('一份变更申请只能包含一条项目状态变更');
        return;
      }
      setItems((prev) => [
        ...prev,
        {
          type: 'project_status',
          summary: `项目状态：${PROJECT_STATUS_META[project.status]?.label} → ${
            PROJECT_STATUS_META[selectedStatus]?.label
          }`,
          payload: { status: selectedStatus }
        }
      ]);
      return;
    }

    if (itemType === 'project_owner') {
      if (!ownerValue) {
        setError('请选择新的项目负责人');
        return;
      }
      if (ownerValue === project.owner) {
        setError(`新的项目负责人与当前负责人「${project.owner}」一致，无需变更`);
        return;
      }
      if (items.some((item) => item.type === 'project_owner')) {
        setError('一份变更申请只能包含一条责任人变更');
        return;
      }
      setItems((prev) => [
        ...prev,
        {
          type: 'project_owner',
          summary: `项目负责人：${project.owner} → ${ownerValue}`,
          payload: { owner: ownerValue, previousOwner: project.owner }
        }
      ]);
      setOwnerValue('');
      return;
    }

    if (itemType === 'task_add') {
      if (addForm.title.trim().length < 2) {
        setError('请填写新增任务名称');
        return;
      }
      const parent = flatTasks.find((task) => String(task.id) === addForm.parentId) || null;
      setItems((prev) => [
        ...prev,
        {
          type: 'task_add',
          summary: `新增任务「${addForm.title.trim()}」${parent ? `（子任务，父任务「${parent.title}」）` : ''}：责任人 ${
            addForm.assignees.join('、') || '未分配'
          }，工期 ${addForm.estimateDays} 人日，${addForm.startDate || '未设置'} ~ ${addForm.dueDate || '未设置'}`,
          payload: {
            title: addForm.title.trim(),
            assignee: addForm.assignees[0] ?? null,
            assignees: addForm.assignees,
            priority: addForm.priority,
            estimateDays: Number(addForm.estimateDays),
            startDate: addForm.startDate || null,
            dueDate: addForm.dueDate || null,
            parentId: parent?.id ?? null
          }
        }
      ]);
      setAddForm(emptyAddForm(project));
      return;
    }

    if (itemType === 'task_update') {
      if (!selectedUpdateTask) {
        setError('请选择要修改的任务');
        return;
      }
      const patch: Record<string, unknown> = {};
      const currentAssignees = assigneeNames(selectedUpdateTask);
      if (updateForm.assignees.join('|') !== currentAssignees.join('|')) {
        patch.assignees = updateForm.assignees;
        patch.assignee = updateForm.assignees[0] ?? null;
      }
      if (updateForm.priority && updateForm.priority !== selectedUpdateTask.priority) {
        patch.priority = updateForm.priority;
      }
      if (Number(updateForm.estimateDays) !== Number(selectedUpdateTask.estimateDays)) {
        patch.estimateDays = Number(updateForm.estimateDays);
      }
      if (updateForm.startDate !== dateValue(selectedUpdateTask.startDate)) patch.startDate = updateForm.startDate;
      if (updateForm.dueDate !== dateValue(selectedUpdateTask.dueDate)) patch.dueDate = updateForm.dueDate;
      const labels: Record<string, string> = {
        assignee: '责任人',
        assignees: '责任人',
        priority: '优先级',
        estimateDays: '工期',
        startDate: '开始日期',
        dueDate: '截止日期'
      };
      if (!Object.keys(patch).length) {
        setError(`任务「${selectedUpdateTask.title}」没有需要修改的字段`);
        return;
      }
      setItems((prev) => [
        ...prev,
        {
          type: 'task_update',
          summary: `修改任务「${selectedUpdateTask.title}」：${[...new Set(Object.keys(patch).map((key) => labels[key]))].join('、')}`,
          payload: { taskId: selectedUpdateTask.id, ...patch }
        }
      ]);
      setUpdateForm(emptyUpdateForm());
      return;
    }

    if (!selectedDeleteTask) {
      setError('请选择要删除的任务');
      return;
    }
    setItems((prev) => [
      ...prev,
      {
        type: 'task_delete',
        summary: `删除任务「${selectedDeleteTask.title}」（责任人 ${
          assigneeNames(selectedDeleteTask).join('、') || '未分配'
        }，进度 ${selectedDeleteTask.progress}%）`,
        payload: { taskId: selectedDeleteTask.id }
      }
    ]);
    setDeleteTaskId('');
  };

  const notifierDefaults = useMemo(
    () =>
      Array.from(
        new Set([
          project.owner,
          ...roles.flatMap((role) =>
            role.defaultReviewers.length
              ? role.defaultReviewers
              : role.candidates.map((c) => c.name)
          )
        ])
      ).filter((name) => name !== (getIdentity() || CURRENT_USER.name)),
    [project.owner, roles]
  );

  /** 第一步：只校验变更内容，提交时再进入第二步确认审批节点 */
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (reason.trim().length < 4) {
      setError('请填写变更原因，说明为什么要调整项目负责人、项目周期、项目状态或任务分解');
      return;
    }
    if (!items.length) {
      setError('请至少添加一条变更内容');
      return;
    }
    setStage('flow');
  };

  /** 第二步：审批链路确认后真正提交变更 */
  const handleFlowConfirm = async ({ nodes, notifiers }: ProjectChangeFlowInput) => {
    await api.createChange(project.id, {
      reason: reason.trim(),
      impact: impact.trim(),
      notifiers,
      nodes,
      items: items.map((item) => ({ type: item.type, payload: item.payload })),
      requirementChangeId: linkedChangeId || undefined
    });
    const linked = pendingRequirementChanges?.find((item) => item.id === linkedChangeId);
    toast(
      linked
        ? `已发起项目变更并关联需求变更 ${linked.code}，审批链：${roles.map((role) => role.label).join(' → ')}`
        : `已发起项目变更，审批链：${roles.map((role) => role.label).join(' → ')}`
    );
    onCreated();
    onClose();
  };

  return (
    <>
    <Modal
      open={open && stage === 'form'}
      onClose={onClose}
      title="发起项目变更"
      subtitle={`${project.code} · 项目已锁定，项目负责人、周期、任务分解与项目状态的改动需 ${roles
        .map((role) => role.label)
        .join(' → ')} 顺序审批`}
      width={760}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="project-change-form">
            <Route size={14} />
            提交变更申请
          </button>
        </>
      }
    >
      <form id="project-change-form" onSubmit={handleSubmit}>
        {error && (
          <div className="form-error">
            <AlertCircle size={14} /> {error}
          </div>
        )}

        <div className="grid gap-1 mb-3.5 px-[13px] py-[11px] border border-solid border-[var(--warning-100)] rounded-[10px] bg-[var(--warning-50)] text-[length:var(--text-meta)] leading-[1.65] text-[var(--warning-700)]">
          <GitCompareArrows size={15} />
          <div>
            <strong className="flex items-center gap-1.5 text-[11.5px] font-[650]">变更不影响日报写回进度</strong>
            <p className="text-[var(--ink-600)]">任务进度仍通过日报正常写回，这里只调整项目周期、项目状态与任务分解。审批通过后系统自动生效。</p>
          </div>
        </div>

        {(pendingRequirementChanges ?? []).length > 0 && (
          <div className="grid gap-2 mb-3.5 px-[13px] py-[11px] border border-solid border-[var(--accent-200)] rounded-[10px] bg-[var(--accent-50)]">
            <div className="flex items-center gap-[7px] text-[length:var(--text-meta)] text-[var(--accent-700)]">
              <GitCompareArrows size={14} />
              <strong className="text-[11px] font-[650] text-[var(--ink-900)]">关联需求变更</strong>
              <span className="ml-auto text-[length:var(--text-meta)] text-[var(--ink-400)]">选中后需求侧会记录「由哪次项目变更跟进」；不选则作为普通项目变更</span>
            </div>
            <div className="grid gap-[7px]">
              {(pendingRequirementChanges ?? []).map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-[9px] gap-y-[3px] px-[11px] py-[9px] border border-solid border-[var(--line)] rounded-[9px] bg-[var(--surface)] text-left cursor-pointer transition-[border-color,box-shadow] duration-[160ms] hover:border-[var(--accent-200)] ${
                    linkedChangeId === item.id
                      ? 'border-[var(--accent-500)]! shadow-[inset_0_0_0_1px_var(--accent-200)]'
                      : ''
                  }`}
                  onClick={() => setLinkedChangeId(linkedChangeId === item.id ? 0 : item.id)}
                >
                  <span className="text-[12px] font-bold tracking-[0.02em] text-[var(--ink-900)] [font-family:var(--font-mono,ui-monospace,monospace)]">{item.code}</span>
                  <strong className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] font-semibold text-[var(--ink-900)]">
                    {item.requirementCode} {item.requirementTitle}
                  </strong>
                  <p className="col-start-2 text-[length:var(--text-meta)] leading-[1.6] text-[var(--ink-500)]">{item.summary}</p>
                  {linkedChangeId === item.id && <Check size={13} className="text-[var(--accent-600)]" />}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="form-grid">
          <FormField label="变更原因" required span={2}>
            <textarea
              className="textarea"
              rows={2}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="例如：现场联调窗口顺延两周，需要补充回归测试任务"
              autoFocus
            />
          </FormField>
          <FormField label="影响评估" span={2}>
            <textarea
              className="textarea"
              rows={2}
              value={impact}
              onChange={(event) => setImpact(event.target.value)}
              placeholder="说明对交付承诺、资源投入或现场窗口的影响，供审批人判断"
            />
          </FormField>
        </div>

        <div className="grid gap-[10px] mt-3.5 p-[13px] border border-solid border-[var(--line)] rounded-[var(--radius-card)] bg-[var(--surface-soft)]">
          <div className="flex flex-wrap items-center gap-[10px]">
            <span className="field-label">变更内容</span>
            <div className="segmented ml-auto max-[761px]:ml-0!">
              {CHANGE_ITEM_TYPES.map((type) => (
                <button
                  key={type}
                  type="button"
                  className={itemType === type ? 'active' : ''}
                  onClick={() => setItemType(type)}
                >
                  {CHANGE_ITEM_TYPE_META[type].label}
                </button>
              ))}
            </div>
          </div>
          <p className="field-hint">{CHANGE_ITEM_TYPE_META[itemType].hint}</p>

          {itemType === 'project_period' && (
            <FormField label="调整后项目周期" required span={2}>
              <DateRangePicker
                startDate={period.startDate}
                endDate={period.endDate}
                onChange={(startDate, endDate) => setPeriod((prev) => ({ ...prev, startDate, endDate }))}
                ariaLabel="调整后的项目周期"
              />
            </FormField>
          )}

          {itemType === 'project_status' && (
            <div className="form-grid">
              <FormField label="变更后状态" required span={2}>
                <Select
                  id={`change-status-${project.id}`}
                  value={statusValue}
                  options={statusOptions.map((status) => ({
                    value: status,
                    label: PROJECT_STATUS_META[status]?.label ?? status,
                    dotTone: PROJECT_STATUS_META[status]?.tone
                  }))}
                  onChange={(value) => setStatusValue(value)}
                  placeholder="请选择"
                  ariaLabel="变更后状态"
                />
              </FormField>
              <p className="col-span-full border-y-0 border-l-2 border-r-0 border-solid border-[var(--info-100)] rounded-r-[7px] bg-[var(--info-50)] px-[10px] py-[7px] text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-600)]">
                {project.status === 'aborted' && selectedStatus === 'planning'
                  ? '重启项目：审批通过后项目回到「规划中」，任务与项目周期保留，可重新发起启动确认。'
                  : selectedStatus === 'aborted' || selectedStatus === 'completed'
                    ? `变更为「${PROJECT_STATUS_META[selectedStatus]?.label}」后项目进入终态，日报写回与其他变更都会关闭。`
                    : `当前状态「${PROJECT_STATUS_META[project.status]?.label}」，审批通过后自动切换为「${
                        selectedStatus ? PROJECT_STATUS_META[selectedStatus]?.label : '—'
                      }」。`}
              </p>
            </div>
          )}

          {itemType === 'project_owner' && (
            <div className="form-grid">
              <FormField label="新的项目负责人" required span={2}>
                <MemberPicker
                  members={MEMBERS.map((member) => ({
                    name: member.name,
                    role: roleOf(member.name)
                  }))}
                  value={ownerValue}
                  onChange={(value) => setOwnerValue(value as string)}
                  mode="single"
                  placeholder="输入姓名或角色搜索新的项目负责人…"
                />
              </FormField>
              <p className="col-span-full border-y-0 border-l-2 border-r-0 border-solid border-[var(--info-100)] rounded-r-[7px] bg-[var(--info-50)] px-[10px] py-[7px] text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-600)]">
                当前负责人「{project.owner}」；审批期间保持不变，全部节点通过后才切换为
                {ownerValue ? `「${ownerValue}」` : '新的负责人'}。变更理由使用上方「变更原因」字段。
              </p>
            </div>
          )}

          {itemType === 'task_add' && (
            <div className="form-grid">
              <FormField label="任务名称" required span={2}>
                <input
                  className="input"
                  value={addForm.title}
                  onChange={(event) => setAddForm((prev) => ({ ...prev, title: event.target.value }))}
                  placeholder="例如：现场回放验证"
                />
              </FormField>
              <AssigneePicker
                value={addForm.assignees}
                onChange={(names) => setAddForm((prev) => ({ ...prev, assignees: names }))}
              />
              <FormField label="优先级">
                <PrioritySelect
                  value={addForm.priority}
                  onChange={(value) => setAddForm((prev) => ({ ...prev, priority: value }))}
                />
              </FormField>
              <FormField label="预估工时（人天）">
                <input
                  className="input"
                  type="number"
                  min="0.5"
                  step="0.5"
                  value={addForm.estimateDays}
                  onChange={(event) =>
                    setAddForm((prev) => ({ ...prev, estimateDays: Number(event.target.value) }))
                  }
                />
              </FormField>
              <FormField label="挂到一级任务">
                <Select
                  value={addForm.parentId}
                  options={[
                    { value: '', label: '作为一级任务' },
                    ...tasks
                      .filter((task) => !task.parentId)
                      .map((task) => ({ value: String(task.id), label: taskLabel(task) }))
                  ]}
                  onChange={(value) => setAddForm((prev) => ({ ...prev, parentId: value }))}
                  placeholder="作为一级任务"
                  ariaLabel="挂到一级任务"
                />
              </FormField>
              <div className="form-field form-field-span">
                <span className="field-label">计划时间</span>
                <DateRangePicker
                  startDate={addForm.startDate}
                  endDate={addForm.dueDate}
                  onChange={(startDate, dueDate) =>
                    setAddForm((prev) => ({ ...prev, startDate, dueDate }))
                  }
                  ariaLabel="新增任务计划时间"
                />
              </div>
            </div>
          )}

          {itemType === 'task_update' && (
            <div className="form-grid">
              <FormField label="选择任务" required span={2}>
                <Select
                  value={updateForm.taskId}
                  options={[
                    { value: '', label: '请选择' },
                    ...flatTasks.map((task) => ({ value: String(task.id), label: taskLabel(task) }))
                  ]}
                  onChange={(value) => pickUpdateTask(value)}
                  placeholder="请选择"
                  ariaLabel="选择任务"
                />
              </FormField>
              {selectedUpdateTask && (
                <>
                  <AssigneePicker
                    value={updateForm.assignees}
                    onChange={(names) => setUpdateForm((prev) => ({ ...prev, assignees: names }))}
                  />
                  <FormField label="优先级">
                    <PrioritySelect
                      value={updateForm.priority}
                      onChange={(value) => setUpdateForm((prev) => ({ ...prev, priority: value }))}
                    />
                  </FormField>
                  <FormField label="预估工时（人天）">
                    <input
                      className="input"
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={updateForm.estimateDays}
                      onChange={(event) =>
                        setUpdateForm((prev) => ({ ...prev, estimateDays: Number(event.target.value) }))
                      }
                    />
                  </FormField>
                  <div className="form-field form-field-span">
                    <span className="field-label">计划时间</span>
                    <DateRangePicker
                      startDate={updateForm.startDate}
                      endDate={updateForm.dueDate}
                      onChange={(startDate, dueDate) =>
                        setUpdateForm((prev) => ({ ...prev, startDate, dueDate }))
                      }
                      ariaLabel="调整任务计划时间"
                    />
                  </div>
                  <p className="col-span-full border-y-0 border-l-2 border-r-0 border-solid border-[var(--info-100)] rounded-r-[7px] bg-[var(--info-50)] px-[10px] py-[7px] text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-600)]">
                    当前：{assigneeNames(selectedUpdateTask).join('、') || '未分配'} ·{' '}
                    {selectedUpdateTask.priority} ·{' '}
                    {selectedUpdateTask.estimateDays} 人日 · {dateValue(selectedUpdateTask.startDate)} ~{' '}
                    {dateValue(selectedUpdateTask.dueDate)} · 进度 {selectedUpdateTask.progress}%
                  </p>
                </>
              )}
            </div>
          )}

          {itemType === 'task_delete' && (
            <div className="form-grid">
              <FormField label="选择任务" required span={2}>
                <Select
                  value={deleteTaskId}
                  options={[
                    { value: '', label: '请选择' },
                    ...flatTasks.map((task) => ({ value: String(task.id), label: taskLabel(task) }))
                  ]}
                  onChange={(value) => setDeleteTaskId(value)}
                  placeholder="请选择"
                  ariaLabel="选择任务"
                />
              </FormField>
              {selectedDeleteTask && (
                <p className="col-span-full border-y-0 border-l-2 border-r-0 border-solid border-[var(--info-100)] rounded-r-[7px] bg-[var(--info-50)] px-[10px] py-[7px] text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-600)]">
                  删除后该任务的进度留痕一并移除：
                  {selectedDeleteTask.children?.length
                    ? `「${selectedDeleteTask.title}」还有 ${selectedDeleteTask.children.length} 个子任务，请在同一变更中先删除子任务。`
                    : `责任人 ${assigneeNames(selectedDeleteTask).join('、') || '未分配'}，进度 ${selectedDeleteTask.progress}%。`}
                </p>
              )}
            </div>
          )}

          <button type="button" className="btn btn-soft btn-sm justify-self-start" onClick={addItem}>
            <Plus size={13} /> 添加这条变更
          </button>

          {items.length > 0 && (
            <div className="grid gap-[5px]">
              {items.map((item, index) => (
                <div
                  className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-[9px] px-[10px] py-2 border border-solid border-[var(--line)] rounded-[9px] bg-[var(--surface)] max-[761px]:grid-cols-[auto_minmax(0,1fr)]"
                  key={`${item.type}-${index}`}
                >
                  <span className="px-2 py-[2px] border border-solid border-[var(--accent-200)] rounded-[6px] bg-[var(--accent-50)] text-[length:var(--text-meta)] font-[650] whitespace-nowrap text-[var(--accent-800)]">{CHANGE_ITEM_TYPE_META[item.type].label}</span>
                  <span className="text-[length:var(--text-meta)] leading-[1.6] text-[var(--ink-700)]">{item.summary}</span>
                  <button
                    type="button"
                    className="icon-button max-[761px]:col-start-2 max-[761px]:justify-self-end"
                    title="移除这条变更"
                    onClick={() => setItems((prev) => prev.filter((_, position) => position !== index))}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="grid gap-1 mt-3 px-3 py-[11px] border border-dashed border-[var(--line-strong)] rounded-[10px] bg-[var(--surface-soft)]">
          <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[var(--ink-400)]">变更清单</span>
          <strong className="text-[11px] font-[650] leading-[1.6] text-[var(--ink-900)]">
            {items.length ? `${items.length} 条改动` : '还没有添加变更内容'}
          </strong>
          <p className="text-[length:var(--text-meta)] leading-[1.65] text-[var(--ink-500)]">
            提交时再确认审批节点与通知人，随后进入 {roles.map((role) => role.label).join(' → ')} 顺序审批；
            全部通过后由系统自动写入项目负责人、项目周期、项目状态与任务分解。
          </p>
        </div>
      </form>
    </Modal>

    <ProjectChangeFlowModal
      open={open && stage === 'flow'}
      onClose={() => setStage('form')}
      roles={roles}
      brief={{
        title: '变更原因',
        meta: `${project.code} · ${items.length} 条改动`,
        description: reason.trim()
      }}
      notifierDefaults={notifierDefaults}
      onConfirm={handleFlowConfirm}
    />
    </>
  );
}
