import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Check, GitCompareArrows, Plus, Route, Users, X } from 'lucide-react';
import { api } from '../lib/api';
import {
  CHANGE_ITEM_TYPES,
  CHANGE_ITEM_TYPE_META,
  CURRENT_USER,
  MEMBERS,
  PRIORITIES,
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
import { Avatar, FormField, Modal, Spinner } from './ui';
import { useToast } from './Toast';
import './change.css';

export interface ChangePrefill {
  itemType?: ChangeItemKind;
  status?: ProjectStatus;
}

interface Props {
  open: boolean;
  onClose: () => void;
  project: Project;
  roles: ChangeRoleConfig[];
  tasks: Task[];
  initial?: ChangePrefill | null;
  /** 已生效但还没跟进的项目变更的需求变更，选中后双向挂链 */
  pendingRequirementChanges?: PendingRequirementChange[];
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
  initial,
  pendingRequirementChanges,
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
  const [addForm, setAddForm] = useState(() => emptyAddForm(project));
  const [updateForm, setUpdateForm] = useState(emptyUpdateForm);
  const [deleteTaskId, setDeleteTaskId] = useState('');
  const [items, setItems] = useState<DraftItem[]>([]);
  const [nodeStates, setNodeStates] = useState<Record<string, string[]>>({});
  const [notifiers, setNotifiers] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    setReason('');
    setImpact('');
    setLinkedChangeId(0);
    setItemType(initial?.itemType ?? 'project_period');
    setPeriod({ startDate: dateValue(project.startDate), endDate: dateValue(project.endDate) });
    setStatusValue(initial?.status ?? '');
    setAddForm(emptyAddForm(project));
    setUpdateForm(emptyUpdateForm());
    setDeleteTaskId('');
    setItems([]);
    setNodeStates(
      Object.fromEntries(
        roles.map((role) => {
          const allowed = new Set(role.candidates.map((c) => c.name));
          return [role.key, role.defaultReviewers.filter((name) => allowed.has(name))];
        })
      )
    );
    setNotifiers(
      Array.from(
        new Set([
          project.owner,
          ...roles.flatMap((role) =>
            role.defaultReviewers.length
              ? role.defaultReviewers
              : role.candidates.map((c) => c.name)
          )
        ])
      ).filter((name) => name !== (getIdentity() || CURRENT_USER.name))
    );
    setError('');
  }, [open, project, roles, initial]);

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
  const statusOptions = project.nextStatuses ?? [];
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

  const toggle = (list: string[], name: string) =>
    list.includes(name) ? list.filter((item) => item !== name) : [...list, name];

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

  const chainReady = roles.every((role) => (nodeStates[role.key] || []).length > 0);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (reason.trim().length < 4) {
      setError('请填写变更原因，说明为什么要调整项目周期、项目状态或任务分解');
      return;
    }
    if (!items.length) {
      setError('请至少添加一条变更内容');
      return;
    }
    if (!chainReady) {
      setError('每个审批节点都需要至少一位审批人');
      return;
    }
    if (!notifiers.length) {
      setError('请至少选择一位变更通知人');
      return;
    }

    setSubmitting(true);
    try {
      await api.createChange(project.id, {
        reason: reason.trim(),
        impact: impact.trim(),
        notifiers,
        nodes: roles.map((role) => ({ roleKey: role.key, reviewers: nodeStates[role.key] || [] })),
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
      title="发起项目变更"
      subtitle={`${project.code} · 项目已锁定，周期、任务分解与项目状态的改动需 ${roles
        .map((role) => role.label)
        .join(' → ')} 顺序审批`}
      width={760}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="project-change-form" disabled={submitting}>
            {submitting ? <Spinner /> : <Route size={14} />}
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

        <div className="change-lock-banner">
          <GitCompareArrows size={15} />
          <div>
            <strong>变更不影响进行中的点检</strong>
            <p>任务进度点检仍可正常记录，这里只调整项目周期、项目状态与任务分解。审批通过后系统自动生效。</p>
          </div>
        </div>

        {(pendingRequirementChanges ?? []).length > 0 && (
          <div className="change-source">
            <div className="change-source-head">
              <GitCompareArrows size={14} />
              <strong>关联需求变更</strong>
              <span>选中后需求侧会记录「由哪次项目变更跟进」；不选则作为普通项目变更</span>
            </div>
            <div className="change-source-list">
              {(pendingRequirementChanges ?? []).map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`change-source-item ${linkedChangeId === item.id ? 'is-on' : ''}`}
                  onClick={() => setLinkedChangeId(linkedChangeId === item.id ? 0 : item.id)}
                >
                  <span className="change-code">{item.code}</span>
                  <strong>
                    {item.requirementCode} {item.requirementTitle}
                  </strong>
                  <p>{item.summary}</p>
                  {linkedChangeId === item.id && <Check size={13} />}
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

        <div className="change-item-editor">
          <div className="change-item-head">
            <span className="field-label">变更内容</span>
            <div className="segmented">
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
            <div className="form-grid">
              <label className="form-field">
                <span className="field-label">调整后开始日期</span>
                <input
                  className="input"
                  type="date"
                  value={period.startDate}
                  onChange={(event) => setPeriod((prev) => ({ ...prev, startDate: event.target.value }))}
                />
              </label>
              <label className="form-field">
                <span className="field-label">调整后完成日期</span>
                <input
                  className="input"
                  type="date"
                  value={period.endDate}
                  onChange={(event) => setPeriod((prev) => ({ ...prev, endDate: event.target.value }))}
                />
              </label>
            </div>
          )}

          {itemType === 'project_status' && (
            <div className="form-grid">
              <FormField label="变更后状态" required span={2}>
                <select
                  className="select"
                  value={statusValue}
                  onChange={(event) => setStatusValue(event.target.value as ProjectStatus)}
                >
                  <option value="">请选择</option>
                  {statusOptions.map((status) => (
                    <option key={status} value={status}>
                      {PROJECT_STATUS_META[status]?.label}
                    </option>
                  ))}
                </select>
              </FormField>
              <p className="change-current-value">
                {selectedStatus === 'aborted' || selectedStatus === 'completed'
                  ? `变更为「${PROJECT_STATUS_META[selectedStatus]?.label}」后项目进入终态，任务点检与其他变更都会关闭。`
                  : `当前状态「${PROJECT_STATUS_META[project.status]?.label}」，审批通过后自动切换为「${
                      selectedStatus ? PROJECT_STATUS_META[selectedStatus]?.label : '—'
                    }」。`}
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
                <select
                  className="select"
                  value={addForm.priority}
                  onChange={(event) => setAddForm((prev) => ({ ...prev, priority: event.target.value }))}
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
                  value={addForm.estimateDays}
                  onChange={(event) =>
                    setAddForm((prev) => ({ ...prev, estimateDays: Number(event.target.value) }))
                  }
                />
              </FormField>
              <FormField label="挂到一级任务">
                <select
                  className="select"
                  value={addForm.parentId}
                  onChange={(event) => setAddForm((prev) => ({ ...prev, parentId: event.target.value }))}
                >
                  <option value="">作为一级任务</option>
                  {tasks
                    .filter((task) => !task.parentId)
                    .map((task) => (
                      <option key={task.id} value={task.id}>
                        {taskLabel(task)}
                      </option>
                    ))}
                </select>
              </FormField>
              <div className="form-field">
                <span className="field-label">计划时间</span>
                <div className="date-pair">
                  <input
                    className="input"
                    type="date"
                    value={addForm.startDate}
                    onChange={(event) => setAddForm((prev) => ({ ...prev, startDate: event.target.value }))}
                  />
                  <span>至</span>
                  <input
                    className="input"
                    type="date"
                    value={addForm.dueDate}
                    onChange={(event) => setAddForm((prev) => ({ ...prev, dueDate: event.target.value }))}
                  />
                </div>
              </div>
            </div>
          )}

          {itemType === 'task_update' && (
            <div className="form-grid">
              <FormField label="选择任务" required span={2}>
                <select
                  className="select"
                  value={updateForm.taskId}
                  onChange={(event) => pickUpdateTask(event.target.value)}
                >
                  <option value="">请选择</option>
                  {flatTasks.map((task) => (
                    <option key={task.id} value={task.id}>
                      {taskLabel(task)}
                    </option>
                  ))}
                </select>
              </FormField>
              {selectedUpdateTask && (
                <>
                  <AssigneePicker
                    value={updateForm.assignees}
                    onChange={(names) => setUpdateForm((prev) => ({ ...prev, assignees: names }))}
                  />
                  <FormField label="优先级">
                    <select
                      className="select"
                      value={updateForm.priority}
                      onChange={(event) => setUpdateForm((prev) => ({ ...prev, priority: event.target.value }))}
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
                      value={updateForm.estimateDays}
                      onChange={(event) =>
                        setUpdateForm((prev) => ({ ...prev, estimateDays: Number(event.target.value) }))
                      }
                    />
                  </FormField>
                  <div className="form-field">
                    <span className="field-label">计划时间</span>
                    <div className="date-pair">
                      <input
                        className="input"
                        type="date"
                        value={updateForm.startDate}
                        onChange={(event) =>
                          setUpdateForm((prev) => ({ ...prev, startDate: event.target.value }))
                        }
                      />
                      <span>至</span>
                      <input
                        className="input"
                        type="date"
                        value={updateForm.dueDate}
                        onChange={(event) => setUpdateForm((prev) => ({ ...prev, dueDate: event.target.value }))}
                      />
                    </div>
                  </div>
                  <p className="change-current-value">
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
                <select
                  className="select"
                  value={deleteTaskId}
                  onChange={(event) => setDeleteTaskId(event.target.value)}
                >
                  <option value="">请选择</option>
                  {flatTasks.map((task) => (
                    <option key={task.id} value={task.id}>
                      {taskLabel(task)}
                    </option>
                  ))}
                </select>
              </FormField>
              {selectedDeleteTask && (
                <p className="change-current-value">
                  删除后该任务的点检记录一并移除：
                  {selectedDeleteTask.children?.length
                    ? `「${selectedDeleteTask.title}」还有 ${selectedDeleteTask.children.length} 个子任务，请在同一变更中先删除子任务。`
                    : `责任人 ${assigneeNames(selectedDeleteTask).join('、') || '未分配'}，进度 ${selectedDeleteTask.progress}%。`}
                </p>
              )}
            </div>
          )}

          <button type="button" className="btn btn-soft btn-sm change-add-btn" onClick={addItem}>
            <Plus size={13} /> 添加这条变更
          </button>

          {items.length > 0 && (
            <div className="change-item-list">
              {items.map((item, index) => (
                <div className="change-item-row" key={`${item.type}-${index}`}>
                  <span className="change-item-type">{CHANGE_ITEM_TYPE_META[item.type].label}</span>
                  <span className="change-item-summary">{item.summary}</span>
                  <button
                    type="button"
                    className="icon-button"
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

        <div className="change-roles">
          <div className="change-roles-head">
            <Route size={14} />
            <strong>审批节点</strong>
            <span>顺序审批，任意节点驳回都会结束流程并通知你</span>
          </div>
          {roles.map((role) => {
            const reviewers = nodeStates[role.key] || [];
            return (
              <div className="change-role" key={role.key}>
                <span className="change-role-seq">{role.sequence}</span>
                <div className="change-role-body">
                  <div className="change-role-title">
                    <strong>{role.label}</strong>
                    <p>{role.duty}</p>
                  </div>
                  <div className="change-people">
                    {role.candidates.map((candidate) => {
                      const checked = reviewers.includes(candidate.name);
                      return (
                        <button
                          type="button"
                          key={candidate.name}
                          className={`change-person-chip ${checked ? 'is-on' : ''}`}
                          title={
                            role.defaultReviewers.includes(candidate.name)
                              ? `${roleOf(candidate.name)} · 该节点默认审批人`
                              : roleOf(candidate.name)
                          }
                          onClick={() =>
                            setNodeStates((prev) => ({
                              ...prev,
                              [role.key]: toggle(prev[role.key] || [], candidate.name)
                            }))
                          }
                        >
                          <Avatar name={candidate.name} size={20} />
                          <span>{candidate.name}</span>
                          {checked && <Check size={12} />}
                        </button>
                      );
                    })}
                    {!role.candidates.length && (
                      <span className="change-no-candidate">该角色还没有可选审批人</span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="change-notify">
          <div className="change-notify-head">
            <Users size={14} />
            <strong>变更通知人</strong>
            <span>审批全部通过并生效后，向这些人推送变更结论</span>
          </div>
          <div className="change-people">
            {MEMBERS.map((member) => {
              const checked = notifiers.includes(member.name);
              return (
                <button
                  type="button"
                  key={member.name}
                  className={`change-person-chip ${checked ? 'is-on' : ''}`}
                  title={roleOf(member.name)}
                  onClick={() => setNotifiers((prev) => toggle(prev, member.name))}
                >
                  <Avatar name={member.name} size={20} />
                  <span>{member.name}</span>
                  {checked && <Check size={12} />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="change-summary">
          <span className="change-summary-label">变更清单</span>
          <strong>
            {items.length ? `${items.length} 条改动` : '还没有添加变更内容'}
          </strong>
          <p>
            提交后进入 {roles.map((role) => role.label).join(' → ')} 顺序审批；
            全部通过后由系统自动写入项目周期、项目状态与任务分解，并通知 {notifiers.length || '—'} 位通知人。
          </p>
        </div>
      </form>
    </Modal>
  );
}
