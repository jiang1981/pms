import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  FileInput,
  GitMerge,
  ListTree,
  Plus,
  ShieldOff,
  SquarePen,
  Trash2,
  X
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { PRIORITIES, PRIORITY_META, REQUIREMENT_STATUS_META } from '../lib/constants';
import { loadMemberDirectory, membersForScope, useMemberDirectory } from '../lib/memberDirectory';
import { addDays, formatDate, toDateInput } from '../lib/format';
import type { Priority, Requirement } from '../lib/types';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import {
  EmptyState,
  FormField,
  LoadingBlock,
  Modal,
  PriorityBadge,
  ProgressBar,
  Spinner,
  TaskOwnersChip,
  TaskStatusBadge
} from '../components/ui';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import type { SelectOption } from '../components/ui/select';
import { MemberPicker } from '../components/MemberPicker';
import DateRangePicker from '../components/DateRangePicker';

const DEFAULT_TASK_TITLES = ['项目立项', '方案设计', '代码开发', '集成测试'];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 优先级下拉选项：取值、文案与色点沿用 PRIORITY_META，与旧 PrioritySelect 完全一致 */
const PRIORITY_OPTIONS: SelectOption<Priority>[] = PRIORITIES.map((priority) => ({
  value: priority,
  label: PRIORITY_META[priority].label,
  dotTone: PRIORITY_META[priority].tone
}));

/** 第二步的任务草稿：auto* 标记表示该字段仍跟随第一步的默认值；parentKey 为 null 表示一级任务 */
interface DraftTask {
  key: number;
  /* 草稿阶段的父子关系用本地 key 表达，提交时再转换成数组下标交给后端 */
  parentKey: number | null;
  title: string;
  assignee: string;
  priority: string;
  estimateDays: number;
  startDate: string;
  dueDate: string;
  autoDates: boolean;
  autoAssignee: boolean;
  autoEstimate: boolean;
}

function isValidDate(value: string) {
  return DATE_PATTERN.test(value) && !Number.isNaN(new Date(`${value}T00:00:00`).getTime());
}

/** 把项目周期均分给任务，保证默认任务日期能覆盖整个项目区间 */
function taskSegments(startDate: string, endDate: string, count: number) {
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  const total = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  if (!Number.isFinite(total) || total < 1) return [];
  return Array.from({ length: count }, (_, index) => {
    const from = Math.floor((index * total) / count);
    const to = Math.max(Math.floor(((index + 1) * total) / count) - 1, from);
    return {
      startDate: toDateInput(addDays(start, from)),
      dueDate: toDateInput(addDays(start, to)),
      estimateDays: to - from + 1
    };
  });
}

interface DraftTaskPatch {
  title: string;
  assignee: string;
  priority: string;
  estimateDays: number;
  startDate: string;
  dueDate: string;
}

/**
 * 草稿任务编辑弹窗：不落库、不走 TaskFormModal 的创建/更新接口，
 * 只把编辑结果回填到第二步的本地任务列表。
 */
function DraftTaskModal({
  open,
  task,
  roster,
  onClose,
  onSave
}: {
  open: boolean;
  task: DraftTask | null;
  roster: Array<{ name: string; role: string }>;
  onClose: () => void;
  onSave: (patch: DraftTaskPatch) => void;
}) {
  const [form, setForm] = useState<DraftTaskPatch>({
    title: '',
    assignee: '',
    priority: 'P1',
    estimateDays: 1,
    startDate: '',
    dueDate: ''
  });
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open || !task) return;
    setForm({
      title: task.title,
      assignee: task.assignee,
      priority: task.priority,
      estimateDays: task.estimateDays,
      startDate: task.startDate,
      dueDate: task.dueDate
    });
    setErrors({});
  }, [open, task?.key]);

  const updateField = (key: keyof DraftTaskPatch, value: string | number) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    if (!form.title.trim()) next.title = '请填写任务名称';
    if (!form.assignee) next.assignee = '请选择任务责任人';
    if (!isValidDate(form.startDate)) next.startDate = '请选择开始日期';
    if (!isValidDate(form.dueDate)) next.dueDate = '请选择截止日期';
    else if (isValidDate(form.startDate) && form.dueDate < form.startDate) {
      next.dueDate = '截止日期不能早于开始日期';
    }
    if (!(Number(form.estimateDays) > 0)) next.estimateDays = '预估工时需大于 0';
    setErrors(next);
    if (Object.keys(next).length) return;
    onSave({ ...form, title: form.title.trim() });
  };

  const assigneeOptions =
    form.assignee && !roster.some((member) => member.name === form.assignee)
      ? [{ name: form.assignee, role: '' }, ...roster]
      : roster;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="编辑草稿任务"
      subtitle="修改只保存在当前创建流程中，点击「创建项目」后才会生成正式任务。"
      width={600}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" form="draft-task-form">
            保存任务
          </Button>
        </>
      }
    >
      <form id="draft-task-form" onSubmit={submit}>
        {Object.keys(errors).length > 0 && (
          <div className="form-error">
            <AlertCircle size={14} /> 请先修正任务信息
          </div>
        )}
        <div className="form-grid">
          <FormField label="任务名称" required span={2}>
            <Input
              className={errors.title ? 'border-[var(--danger-500)]!' : undefined}
              value={form.title}
              onChange={(event) => updateField('title', event.target.value)}
              placeholder="例如：方案设计"
              aria-invalid={Boolean(errors.title)}
              autoFocus
            />
            {errors.title && <span className="field-error">{errors.title}</span>}
          </FormField>
          <FormField label="责任人" required>
            <MemberPicker
              members={assigneeOptions}
              value={form.assignee}
              onChange={(value) => updateField('assignee', value as string)}
              mode="single"
              placeholder="搜索任务责任人…"
            />
            {errors.assignee && <span className="field-error">{errors.assignee}</span>}
          </FormField>
          <FormField label="优先级">
            <Select
              value={form.priority as Priority}
              options={PRIORITY_OPTIONS}
              onChange={(value) => updateField('priority', value)}
            />
          </FormField>
          <FormField label="预估工时（人天）">
            <Input
              className={errors.estimateDays ? 'border-[var(--danger-500)]!' : undefined}
              type="number"
              min="0.5"
              step="0.5"
              value={form.estimateDays}
              onChange={(event) => updateField('estimateDays', Number(event.target.value))}
              aria-invalid={Boolean(errors.estimateDays)}
            />
            {errors.estimateDays && <span className="field-error">{errors.estimateDays}</span>}
          </FormField>
          <FormField label="计划时间" required>
            <DateRangePicker
              startDate={form.startDate}
              endDate={form.dueDate}
              onChange={(startDate, dueDate) => {
                updateField('startDate', startDate);
                updateField('dueDate', dueDate);
              }}
              ariaLabel="任务计划时间"
            />
            {(errors.startDate || errors.dueDate) && (
              <span className="field-error">{errors.startDate || errors.dueDate}</span>
            )}
          </FormField>
        </div>
      </form>
    </Modal>
  );
}

export default function ProjectFormModal({
  onClose,
  requirementIds: initialRequirementIds = []
}: {
  onClose: () => void;
  requirementIds?: number[];
}) {
  // 合并立项时第一条为主需求，其余记为附属需求；以串稳定依赖，避免父组件每次渲染触发重复拉取
  const requirementKey = initialRequirementIds.join(',');
  const linkedIds = useMemo(() => {
    const valid = initialRequirementIds.filter((value) => Number.isInteger(value) && value > 0);
    return Array.from(new Set(valid));
  }, [requirementKey]);
  const navigate = useNavigate();
  const { toast } = useToast();
  const { actor, can } = useSession();

  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [loadingRequirement, setLoadingRequirement] = useState(linkedIds.length > 0);
  // 负责人默认值 = 当前登录用户；会话晚到时由下方 effect 补齐
  const [form, setForm] = useState({
    name: '',
    description: '',
    goal: '',
    owner: actor?.name ?? '',
    priority: 'P1',
    startDate: toDateInput(new Date()),
    endDate: toDateInput(addDays(new Date(), 30))
  });
  const [step, setStep] = useState<1 | 2>(1);
  const [tasks, setTasks] = useState<DraftTask[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [taskErrors, setTaskErrors] = useState<Record<number, Record<string, string>>>({});
  /** 当前弹窗编辑的草稿任务；isNew 用于取消时丢弃新增的空任务 */
  const [editing, setEditing] = useState<{ key: number; isNew: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  /** 用户是否手动改过负责人：改过之后不再被「当前登录用户」默认值覆盖 */
  const ownerTouched = useRef(false);
  const taskKey = useRef(0);

  // 会话异步加载完成或切换身份后，若用户还没动过负责人，则同步为当前登录用户
  useEffect(() => {
    const name = actor?.name;
    if (!name || ownerTouched.current) return;
    setForm((prev) => (prev.owner === name ? prev : { ...prev, owner: name }));
  }, [actor?.name]);

  useEffect(() => {
    if (!linkedIds.length) {
      setRequirements([]);
      setLoadingRequirement(false);
      return;
    }
    let active = true;
    setLoadingRequirement(true);
    Promise.all(linkedIds.map((id) => api.getRequirement(id).then((result) => result.requirement)))
      .then((items) => {
        if (!active) return;
        const invalid = items.find((item) => item.status !== 'approved');
        if (invalid) {
          toast('该需求当前不可转为项目', 'error');
          navigate(`/requirements/${invalid.id}`, { replace: true });
          return;
        }
        const outsider = items.find((item) => !item.canConvert);
        if (outsider) {
          toast(`只有「${outsider.code}」审批流中提交过结论的成员可以把它立项`, 'error');
          navigate(`/requirements/${outsider.id}`, { replace: true });
          return;
        }
        setRequirements(items);
        const startDate = toDateInput(new Date());
        const highest = items.reduce<Priority>(
          (best, item) => (PRIORITIES.indexOf(item.priority) < PRIORITIES.indexOf(best) ? item.priority : best),
          'P3'
        );
        const expected = items
          .map((item) => item.expectedDate ?? '')
          .filter((value) => value >= startDate)
          .sort()[0];
        setForm((prev) => ({
          ...prev,
          name: items[0].title,
          description: items.map((item) => item.description).filter(Boolean).join('\n\n'),
          goal: items.map((item) => item.businessValue).filter(Boolean).join('\n'),
          priority: highest,
          endDate: expected ?? prev.endDate
        }));
      })
      .catch((requestError: Error) => {
        if (!active) return;
        toast(requestError.message, 'error');
        navigate('/requirements', { replace: true });
      })
      .finally(() => {
        if (active) setLoadingRequirement(false);
      });
    return () => {
      active = false;
    };
  }, [linkedIds, navigate, toast]);

  const isMerge = requirements.length > 1;
  const mainRequirement = requirements[0] ?? null;

  const canSubmit = useMemo(() => {
    // 关联需求时以服务端判定为准：创建项目权限 + 本人在这条需求的审批链上给出过结论
    if (requirements.length) return requirements.every((item) => item.canConvert);
    return can('project:create');
  }, [can, requirements]);

  // R-B2：负责人候选来自服务端成员目录（active、非服务账号），不再对种子花名册做快照
  const directory = useMemberDirectory();
  const roster = useMemo(
    () =>
      membersForScope(directory.members, actor).map((member) => ({
        name: member.name,
        role: member.roleLabel || ''
      })),
    [directory.members, actor]
  );
  const directoryBlocked =
    directory.status === 'loading' ||
    directory.status === 'error' ||
    (directory.status === 'ready' && roster.length === 0);
  const ownerOptions =
    form.owner && !roster.some((member) => member.name === form.owner)
      ? [{ name: form.owner, role: '' }, ...roster]
      : roster;

  const update = (key: keyof typeof form, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const removeRequirement = (id: number) => {
    setRequirements((current) => current.filter((item) => item.id !== id));
  };

  const days = useMemo(() => {
    if (!isValidDate(form.startDate) || !isValidDate(form.endDate)) return 0;
    return Math.max(
      1,
      Math.round((new Date(form.endDate).getTime() - new Date(form.startDate).getTime()) / 86_400_000) + 1
    );
  }, [form.startDate, form.endDate]);

  const rootTasks = useMemo(() => tasks.filter((task) => task.parentKey === null), [tasks]);

  // 第一步信息变化时，仅同步一级任务中尚未手动改过的默认值；子任务保留自己的计划日期
  useEffect(() => {
    setTasks((prev) => {
      const roots = prev.filter((task) => task.parentKey === null);
      if (!roots.length) return prev;
      const segments = taskSegments(form.startDate, form.endDate, roots.length);
      let changed = false;
      const next = prev.map((task) => {
        if (task.parentKey !== null) return task;
        let item = task;
        const segment = segments[roots.findIndex((root) => root.key === task.key)];
        if (task.autoDates && segment) {
          if (
            item.startDate !== segment.startDate ||
            item.dueDate !== segment.dueDate ||
            (item.autoEstimate && item.estimateDays !== segment.estimateDays)
          ) {
            item = {
              ...item,
              startDate: segment.startDate,
              dueDate: segment.dueDate,
              estimateDays: item.autoEstimate ? segment.estimateDays : item.estimateDays
            };
            changed = true;
          }
        }
        if (task.autoAssignee && form.owner && item.assignee !== form.owner) {
          item = { ...item, assignee: form.owner };
          changed = true;
        }
        return item;
      });
      return changed ? next : prev;
    });
  }, [form.startDate, form.endDate, form.owner, rootTasks.length]);

  const validateInfo = () => {
    const next: Record<string, string> = {};
    if (!form.name.trim()) next.name = '请填写项目名称';
    else if (form.name.trim().length < 2) next.name = '项目名称至少 2 个字';
    if (!form.owner) next.owner = '请选择项目负责人';
    if (!isValidDate(form.startDate)) next.startDate = '请选择开始日期';
    if (!isValidDate(form.endDate)) next.endDate = '请选择目标完成日期';
    else if (isValidDate(form.startDate) && form.endDate < form.startDate) {
      next.endDate = '目标完成日期不能早于开始日期';
    }
    return next;
  };

  const buildDefaultTasks = (): DraftTask[] => {
    const segments = taskSegments(form.startDate, form.endDate, DEFAULT_TASK_TITLES.length);
    return DEFAULT_TASK_TITLES.map((title, index) => {
      const segment = segments[index] ?? { startDate: form.startDate, dueDate: form.endDate, estimateDays: 1 };
      return {
        key: ++taskKey.current,
        parentKey: null,
        title,
        assignee: form.owner,
        priority: form.priority,
        estimateDays: segment.estimateDays,
        startDate: segment.startDate,
        dueDate: segment.dueDate,
        autoDates: true,
        autoAssignee: true,
        autoEstimate: true
      };
    });
  };

  const goNext = () => {
    const next = validateInfo();
    setErrors(next);
    if (Object.keys(next).length) {
      setError('');
      return;
    }
    setTasks((prev) => (prev.length ? prev : buildDefaultTasks()));
    setError('');
    setTaskErrors({});
    setStep(2);
  };

  const updateTask = (key: number, patch: Partial<DraftTask>) => {
    setTasks((prev) => prev.map((task) => (task.key === key ? { ...task, ...patch } : task)));
    setTaskErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const addTask = () => {
    const last = rootTasks[rootTasks.length - 1];
    const projectStart = isValidDate(form.startDate) ? new Date(`${form.startDate}T00:00:00`) : new Date();
    const projectEnd = isValidDate(form.endDate) ? new Date(`${form.endDate}T00:00:00`) : projectStart;
    let start = last?.dueDate && isValidDate(last.dueDate)
      ? addDays(new Date(`${last.dueDate}T00:00:00`), 1)
      : projectStart;
    if (start > projectEnd) start = projectEnd;
    const key = ++taskKey.current;
    setTasks((prev) => [
      ...prev,
      {
        key,
        parentKey: null,
        title: '',
        assignee: form.owner,
        priority: form.priority,
        estimateDays: 1,
        startDate: toDateInput(start),
        dueDate: toDateInput(projectEnd),
        autoDates: false,
        autoAssignee: true,
        autoEstimate: false
      }
    ]);
    setEditing({ key, isNew: true });
  };

  /** 拆解子任务：草稿阶段先挂到父任务下，责任人默认当前操作人，日期继承父任务区间 */
  const addChildTask = (parentKey: number) => {
    const parent = tasks.find((task) => task.key === parentKey);
    if (!parent || parent.parentKey !== null) return;
    const key = ++taskKey.current;
    const child: DraftTask = {
      key,
      parentKey,
      title: '',
      assignee: actor?.name ?? form.owner,
      priority: parent.priority,
      estimateDays: 1,
      startDate: isValidDate(parent.startDate) ? parent.startDate : form.startDate,
      dueDate: isValidDate(parent.dueDate) ? parent.dueDate : form.endDate,
      autoDates: false,
      autoAssignee: false,
      autoEstimate: false
    };
    setTasks((prev) => {
      const parentIndex = prev.findIndex((task) => task.key === parentKey);
      if (parentIndex < 0) return prev;
      // 插到该一级任务现有子任务之后，数组顺序始终是「父 → 子」，提交时可直接按下标建树
      let insertAt = parentIndex + 1;
      while (insertAt < prev.length && prev[insertAt].parentKey === parentKey) insertAt += 1;
      const next = [...prev];
      next.splice(insertAt, 0, child);
      return next;
    });
    setEditing({ key, isNew: true });
  };

  const removeTask = (key: number) => {
    const target = tasks.find((task) => task.key === key);
    if (!target) return;
    if (target.parentKey === null) {
      // 父任务不做级联删除；同时必须保留至少一个一级任务（子任务不计入）
      if (tasks.some((task) => task.parentKey === key)) return;
      if (rootTasks.length <= 1) return;
    }
    setTasks((prev) => prev.filter((task) => task.key !== key));
    setTaskErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setEditing((prev) => (prev?.key === key ? null : prev));
  };

  const cancelEditing = () => {
    // 新增任务取消时直接丢弃，避免留下一条空任务
    if (editing?.isNew) {
      setTasks((prev) => prev.filter((task) => task.key !== editing.key));
      setTaskErrors((prev) => {
        if (!prev[editing.key]) return prev;
        const next = { ...prev };
        delete next[editing.key];
        return next;
      });
    }
    setEditing(null);
  };

  const saveDraft = (patch: DraftTaskPatch) => {
    const task = editing ? tasks.find((item) => item.key === editing.key) : null;
    if (!task) {
      setEditing(null);
      return;
    }
    // 只锁定用户真正改过的字段，未改动的日期/工时继续跟随第一步周期
    updateTask(task.key, {
      ...patch,
      autoDates:
        patch.startDate !== task.startDate || patch.dueDate !== task.dueDate ? false : task.autoDates,
      autoAssignee: patch.assignee !== task.assignee ? false : task.autoAssignee,
      autoEstimate:
        patch.estimateDays !== task.estimateDays ? false : task.autoEstimate
    });
    setEditing(null);
    setError('');
  };

  const validateTasks = () => {
    const result: Record<number, Record<string, string>> = {};
    for (const task of tasks) {
      const row: Record<string, string> = {};
      if (!task.title.trim()) row.title = '请填写任务名称';
      if (!task.assignee) row.assignee = '请选择任务责任人';
      if (!isValidDate(task.startDate)) row.startDate = '请选择开始日期';
      if (!isValidDate(task.dueDate)) row.dueDate = '请选择截止日期';
      else if (isValidDate(task.startDate) && task.dueDate < task.startDate) {
        row.dueDate = '截止日期不能早于开始日期';
      }
      if (!(Number(task.estimateDays) > 0)) row.estimateDays = '预估工时需大于 0';
      if (Object.keys(row).length) result[task.key] = row;
    }
    return result;
  };

  const handleCreate = async () => {
    const infoErrors = validateInfo();
    setErrors(infoErrors);
    if (Object.keys(infoErrors).length) {
      setStep(1);
      return;
    }
    const nextTaskErrors = validateTasks();
    setTaskErrors(nextTaskErrors);
    if (Object.keys(nextTaskErrors).length) {
      // 任务行现在只读展示，校验失败时直接打开首个有问题的任务弹窗就地修正
      const firstKey = Number(Object.keys(nextTaskErrors)[0]);
      if (Number.isInteger(firstKey)) setEditing({ key: firstKey, isNew: false });
      setError('任务分解还有未完成的内容，请按提示修正后再创建');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const ids = requirements.map((item) => item.id);
      // 数组顺序始终「父在前、子在后」，用下标把草稿父子关系交给后端解析成真实 parentId
      const taskIndexByKey = new Map(tasks.map((task, index) => [task.key, index]));
      const { project, initiationApproval } = await api.createProject({
        ...form,
        name: form.name.trim(),
        requirementId: ids[0] ?? null,
        requirementIds: ids,
        tasks: tasks.map((task) => ({
          title: task.title.trim(),
          description: '',
          assignee: task.assignee,
          priority: task.priority,
          estimateDays: task.estimateDays,
          startDate: task.startDate,
          dueDate: task.dueDate,
          parentIndex: task.parentKey === null ? null : (taskIndexByKey.get(task.parentKey) ?? null)
        }))
      });
      const baseMessage =
        ids.length > 1 ? `${ids.length} 条需求已合并立项` : ids.length ? '需求已成功转化为项目' : '项目创建成功';
      toast(
        initiationApproval ? `${baseMessage}，已提交立项审批` : baseMessage,
        'success'
      );
      onClose();
      navigate(`/projects/${project.id}`, { replace: true });
    } catch (requestError) {
      const apiError = requestError instanceof ApiError ? requestError : null;
      // 服务端统一成员校验器（active + 非服务账号 + 部门规则）拒绝时，回到第一步定位到负责人字段
      if (apiError?.field === 'owner') {
        setErrors((prev) => ({ ...prev, owner: apiError.message }));
        setStep(1);
      }
      setError((requestError as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleFormSubmit = (event: FormEvent) => {
    // 回车只用于第一步进入下一步；第二步必须点「创建项目」，避免误提交
    event.preventDefault();
    if (step === 1) goNext();
  };

  const editingTask = editing ? tasks.find((task) => task.key === editing.key) ?? null : null;

  /** 渲染一行草稿任务：一级 / 二级共用详情页的任务行类名与层级样式 */
  const renderDraftRow = (task: DraftTask, wbs: string, isChild: boolean, childCount: number) => {
    const hasError = Object.keys(taskErrors[task.key] ?? {}).length > 0;
    const owners = { assignee: task.assignee, assignees: [task.assignee] };
    // 父任务有子任务时禁止删除（不做级联）；一级任务至少保留 1 条
    const deleteDisabled = !isChild && (childCount > 0 || rootTasks.length <= 1);
    const deleteHint = isChild
      ? '删除任务'
      : childCount > 0
        ? '请先删除该任务下的子任务'
        : rootTasks.length <= 1
          ? '至少保留一个一级任务'
          : '删除任务';
    return (
      <div
        key={task.key}
        className={`task-row ${isChild ? 'task-child-row' : 'task-root-row'} ${
          hasError ? 'shadow-[inset_0_0_0_1px_var(--danger-500)]' : ''
        }`}
      >
        <div className="task-info-cell">
          {isChild && <span className="task-tree-branch" aria-hidden="true" />}
          <span className="task-state-icon" aria-hidden="true" />
          <div className="task-info-copy">
            <div className="task-title-line">
              <span className="wbs-text">{wbs}</span>
              <strong>{task.title.trim() || '未命名任务'}</strong>
              <PriorityBadge priority={task.priority as Priority} />
            </div>
            <div className="task-subline">
              <span>{task.estimateDays} 人天 · 待创建</span>
              <span className="task-inline-facts">
                <span className="task-inline-owner">
                  <TaskOwnersChip task={owners} size={18} />
                </span>
                <span className="task-inline-date">
                  {isValidDate(task.dueDate)
                    ? `${formatDate(task.dueDate)} 截止`
                    : '未设置截止日期'}
                </span>
              </span>
            </div>
          </div>
        </div>
        <div className="task-owner-cell">
          <TaskOwnersChip task={owners} />
        </div>
        <div className="task-progress-cell">
          <div className="task-progress-number">
            <span>0%</span>
            <TaskStatusBadge status="todo" />
          </div>
          <ProgressBar value={0} height={5} tone="info" />
        </div>
        <div className="task-due-cell">
          <span>{isValidDate(task.dueDate) ? formatDate(task.dueDate) : '未设置'}</span>
        </div>
        <div className="task-actions-cell">
          {!isChild && (
            <button
              className="task-addchild-btn task-action-btn"
              type="button"
              title="拆解子任务"
              aria-label={`为第 ${wbs} 个任务添加子任务`}
              onClick={() => addChildTask(task.key)}
            >
              <Plus size={12} />
              拆解
            </button>
          )}
          <button
            className="icon-button"
            type="button"
            title="编辑任务"
            aria-label={`编辑任务 ${wbs}`}
            onClick={() => setEditing({ key: task.key, isNew: false })}
          >
            <SquarePen size={13} />
          </button>
          <button
            className="icon-button task-delete-btn"
            type="button"
            title={deleteHint}
            aria-label={`删除任务 ${wbs}`}
            disabled={deleteDisabled}
            onClick={() => removeTask(task.key)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    );
  };

  if (linkedIds.length && loadingRequirement) {
    return (
      <Modal open onClose={onClose} width={520} title="创建项目">
        <LoadingBlock label="正在读取需求信息" />
      </Modal>
    );
  }

  if (!canSubmit) {
    return (
      <Modal
        open
        onClose={onClose}
        width={520}
        title="创建项目"
        footer={
          <Button variant="secondary" onClick={onClose}>
            关闭
          </Button>
        }
      >
        <EmptyState
          icon={ShieldOff}
          title="当前角色没有立项权限"
          description={
            requirements.length
              ? '需求立项只由这条需求审批流中提交过结论、且具备 project:create 权限的成员发起。'
              : '「创建项目」需要 project:create 权限，请联系系统管理员在角色设置中开放。'
          }
        />
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={onClose}
      width={1040}
      title={isMerge ? '多条需求合并立项' : mainRequirement ? '审核通过并关联项目' : '创建新项目'}
      subtitle={
        step === 1
          ? mainRequirement
            ? '需求已完成评审，补充项目目标与交付周期即可进入任务分解。'
            : '明确目标、负责人和交付周期，下一步确认任务分解后一次性创建。'
          : '确认任务层级、责任人与计划时间，提交后项目与任务同时生成。'
      }
      footer={
        step === 1 ? (
          <>
            <Button variant="ghost" onClick={onClose} disabled={submitting}>
              取消
            </Button>
            <Button onClick={goNext} disabled={submitting}>
              <ArrowRight size={14} />
              下一步：任务分解
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => setStep(1)} disabled={submitting}>
              <ArrowLeft size={14} />
              上一步
            </Button>
            <Button onClick={handleCreate} disabled={submitting}>
              {submitting ? <Spinner /> : <ArrowRight size={14} />}
              {isMerge ? '合并创建项目' : '创建项目'}
            </Button>
          </>
        )
      }
    >

      <nav
        className="mb-4 flex min-w-0 items-stretch gap-2.5 max-[761px]:flex-col max-[761px]:gap-2"
        aria-label="创建项目步骤"
      >
        <button
          type="button"
          className={`flex min-w-0 flex-[1_1_0] cursor-pointer items-center gap-2.5 rounded-[11px] border border-solid px-[13px] py-[11px] text-left transition-[border-color,background,box-shadow] duration-[0.18s] disabled:cursor-default disabled:opacity-75 ${
            step === 1
              ? 'border-[var(--accent-500)] bg-[var(--accent-50)] text-[var(--ink-600)] shadow-[var(--shadow-sm)]'
              : 'border-[var(--line)] bg-[var(--surface)] text-[var(--ink-700)]'
          }`}
          onClick={() => {
            if (step === 2) setStep(1);
          }}
          aria-current={step === 1 ? 'step' : undefined}
        >
          <span
            className={`inline-flex h-6 w-6 flex-none items-center justify-center rounded-full text-[11px] font-bold ${
              step === 2
                ? 'border border-solid border-[var(--accent-500)] bg-[var(--accent-50)] text-[var(--accent-600)]'
                : 'border border-solid border-[var(--accent-500)] bg-[var(--accent-700)] text-white shadow-[0_0_0_4px_var(--accent-50)]'
            }`}
          >
            {step === 2 ? <Check size={12} /> : '1'}
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <strong className="whitespace-nowrap text-[11.5px] font-[650] text-inherit">1 项目信息</strong>
            <em className="overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] not-italic text-[var(--ink-400)]">
              名称、负责人与交付周期
            </em>
          </span>
        </button>
        <span className="h-px flex-[0_0_18px] self-center bg-[var(--line-strong)] max-[761px]:hidden" aria-hidden="true" />
        <button
          type="button"
          className={`flex min-w-0 flex-[1_1_0] cursor-pointer items-center gap-2.5 rounded-[11px] border border-solid px-[13px] py-[11px] text-left transition-[border-color,background,box-shadow] duration-[0.18s] disabled:cursor-default disabled:opacity-75 ${
            step === 2
              ? 'border-[var(--accent-500)] bg-[var(--accent-50)] text-[var(--ink-600)] shadow-[var(--shadow-sm)]'
              : 'border-[var(--line)] bg-[var(--surface)] text-[var(--ink-600)]'
          }`}
          disabled={step === 1}
          aria-current={step === 2 ? 'step' : undefined}
        >
          <span
            className={`inline-flex h-6 w-6 flex-none items-center justify-center rounded-full text-[11px] font-bold ${
              step === 2
                ? 'border border-solid border-[var(--accent-500)] bg-[var(--accent-700)] text-white shadow-[0_0_0_4px_var(--accent-50)]'
                : 'bg-[var(--surface-soft)] text-[var(--ink-600)]'
            }`}
          >
            2
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <strong className="whitespace-nowrap text-[11.5px] font-[650] text-inherit">2 任务分解</strong>
            <em className="overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] not-italic text-[var(--ink-400)]">
              任务层级、责任人与计划时间
            </em>
          </span>
        </button>
      </nav>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4">
        <form id="project-create-form" className="p-0" onSubmit={handleFormSubmit}>
          {step === 1 && requirements.length > 0 && (
            <div className="linked-requirement items-start!">
              <span className="linked-requirement-icon">
                {isMerge ? <GitMerge size={16} /> : <FileInput size={16} />}
              </span>
              <div className="min-w-0 flex-auto">
                <span>{isMerge ? `已关联 ${requirements.length} 条需求 · 合并立项` : '已关联需求'}</span>
                <ul className="m-0 mt-1.5 flex list-none flex-col gap-[5px]">
                  {requirements.map((item, index) => (
                    <li className="flex min-w-0 items-center gap-2" key={item.id}>
                      <strong className="flex-none text-[length:var(--text-meta)] text-[var(--accent-700)]">{item.code}</strong>
                      <p className="m-0 min-w-0 flex-auto overflow-hidden text-ellipsis whitespace-nowrap text-[11px] text-[var(--ink-800)]">
                        {item.title}
                      </p>
                      <em className="flex-none whitespace-nowrap text-[length:var(--text-meta)] font-semibold not-italic text-[var(--accent-700)]">
                        {index === 0 ? '主需求' : REQUIREMENT_STATUS_META[item.status]?.label ?? '评审通过'}
                        {item.expectedDate ? ` · 期望 ${formatDate(item.expectedDate)}` : ''}
                      </em>
                      {isMerge && (
                        <button
                          type="button"
                          className="inline-flex h-[18px] w-[18px] flex-none cursor-pointer items-center justify-center rounded-[5px] border border-solid border-[var(--line)] bg-[var(--surface)] text-[var(--ink-500)] hover:border-[var(--danger-500)] hover:text-[var(--danger-600)]"
                          onClick={() => removeRequirement(item.id)}
                          aria-label={`不纳入 ${item.code}`}
                        >
                          <X size={12} />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {error && (
            <div className="form-error">
              <AlertCircle size={14} /> {error}
            </div>
          )}

          {step === 1 ? (
            <div className="form-grid">
              <FormField label="项目名称" required span={2}>
                <Input
                  className={errors.name ? 'border-[var(--danger-500)]!' : undefined}
                  value={form.name}
                  onChange={(event) => update('name', event.target.value)}
                  placeholder="例如：客户 360° 视图升级"
                  aria-invalid={Boolean(errors.name)}
                  autoFocus
                />
                {errors.name && <span className="field-error">{errors.name}</span>}
              </FormField>
              <FormField label="项目概述" span={2}>
                <textarea
                  className="textarea"
                  value={form.description}
                  onChange={(event) => update('description', event.target.value)}
                  placeholder="描述项目要解决的问题与范围边界"
                  rows={3}
                />
              </FormField>
              <FormField label="项目目标" span={2} hint="目标越清晰，后续进度判断越准确。">
                <textarea
                  className="textarea"
                  value={form.goal}
                  onChange={(event) => update('goal', event.target.value)}
                  placeholder="例如：上线后核心流程耗时下降 50%，并完成全量用户迁移"
                  rows={2}
                />
              </FormField>
              <FormField
                label="项目负责人"
                required
                hint="默认当前登录用户，可手动调整；负责人可拆解任务、写回进度并提交日报。"
              >
                <MemberPicker
                  members={ownerOptions}
                  value={form.owner}
                  onChange={(value) => {
                    // 用户一旦手动选择，就不再让默认值覆盖
                    ownerTouched.current = true;
                    update('owner', value as string);
                  }}
                  mode="single"
                  placeholder={directory.status === 'loading' ? '成员加载中…' : '输入姓名或角色搜索项目负责人…'}
                  disabled={directoryBlocked}
                />
                {errors.owner && <span className="field-error">{errors.owner}</span>}
                {(directory.status === 'error' || (directory.status === 'ready' && roster.length === 0)) && (
                  <p className="form-hint mt-1 flex flex-wrap items-center gap-2 text-[var(--danger-700)]">
                    {directory.status === 'error'
                      ? `成员目录加载失败：${directory.error || '请稍后重试'}`
                      : '成员目录为空，无法选择负责人'}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void loadMemberDirectory()}
                    >
                      重新加载
                    </button>
                  </p>
                )}
              </FormField>
              <FormField label="优先级">
                <Select
                  value={form.priority as Priority}
                  options={PRIORITY_OPTIONS}
                  onChange={(value) => update('priority', value)}
                />
              </FormField>
              <FormField
                label="交付周期"
                required
                span={2}
                hint={days ? `周期共 ${days} 天` : '请先选择起止日期'}
              >
                <DateRangePicker
                  startDate={form.startDate}
                  endDate={form.endDate}
                  onChange={(startDate, endDate) => {
                    update('startDate', startDate);
                    update('endDate', endDate);
                  }}
                  ariaLabel="项目交付周期"
                />
                {(errors.startDate || errors.endDate) && (
                  <span className="field-error">{errors.startDate || errors.endDate}</span>
                )}
              </FormField>
            </div>
          ) : (
            <>
              <div className="mb-[18px] grid grid-cols-2 gap-x-4 gap-y-3 rounded-[11px] border border-solid border-[var(--line)] bg-[var(--surface-soft)] px-[15px] py-[13px] max-[761px]:grid-cols-1">
                <div className="flex min-w-0 flex-col gap-[3px]">
                  <span className="text-[length:var(--text-meta)] text-[var(--ink-400)]">项目名称</span>
                  <strong className="text-[11.5px] font-semibold text-[var(--ink-900)] [overflow-wrap:anywhere]">
                    {form.name.trim() || '未填写'}
                  </strong>
                </div>
                <div className="flex min-w-0 flex-col gap-[3px]">
                  <span className="text-[length:var(--text-meta)] text-[var(--ink-400)]">项目负责人</span>
                  <strong className="text-[11.5px] font-semibold text-[var(--ink-900)] [overflow-wrap:anywhere]">
                    {form.owner || '未选择'}
                  </strong>
                </div>
                <div className="flex min-w-0 flex-col gap-[3px]">
                  <span className="text-[length:var(--text-meta)] text-[var(--ink-400)]">计划周期</span>
                  <strong className="text-[11.5px] font-semibold text-[var(--ink-900)] [overflow-wrap:anywhere]">
                    {isValidDate(form.startDate) && isValidDate(form.endDate)
                      ? `${formatDate(form.startDate)} – ${formatDate(form.endDate)}（${days} 天）`
                      : '待填写'}
                  </strong>
                </div>
                <div className="flex min-w-0 flex-col gap-[3px]">
                  <span className="text-[length:var(--text-meta)] text-[var(--ink-400)]">优先级 / 关联需求</span>
                  <strong className="text-[11.5px] font-semibold text-[var(--ink-900)] [overflow-wrap:anywhere]">
                    {form.priority}
                    {requirements.length ? ` · ${requirements.length} 条需求` : ' · 未关联需求'}
                  </strong>
                </div>
              </div>

              <div className="project-detail-page task-tree-draft">
                <section className="panel task-tree-panel">
                  <div className="panel-header task-tree-header">
                    <div>
                      <h2 className="panel-title">任务分解</h2>
                      <p>按项目周期生成一级任务，可继续拆解子任务；当前为草稿态，点击「创建项目」后一次性落库</p>
                    </div>
                    <Button size="sm" onClick={addTask}>
                      <Plus size={14} /> 新增一级任务
                    </Button>
                  </div>

                  <div className="task-tree-head">
                    <span>任务</span>
                    <span>责任人</span>
                    <span>进度</span>
                    <span>截止日期</span>
                    <span>操作</span>
                  </div>

                  <div className="task-tree-body">
                    {rootTasks.map((root, rootIndex) => {
                      const children = tasks.filter((task) => task.parentKey === root.key);
                      const rootWbs = String(rootIndex + 1);
                      return (
                        <div className="task-group" key={root.key}>
                          {renderDraftRow(root, rootWbs, false, children.length)}
                          {children.map((child, childIndex) =>
                            renderDraftRow(child, `${rootWbs}.${childIndex + 1}`, true, children.length)
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <div className="task-tree-footer">
                    <span>
                      <ListTree size={13} /> {rootTasks.length} 个一级任务 · {tasks.length - rootTasks.length} 个子任务 ·
                      草稿态，提交项目后生成正式任务
                    </span>
                    <span>至少保留 1 个一级任务</span>
                  </div>
                </section>
              </div>
            </>
          )}
        </form>
      </div>

      <DraftTaskModal
        open={Boolean(editingTask)}
        task={editingTask}
        roster={roster}
        onClose={cancelEditing}
        onSave={saveDraft}
      />
    </Modal>
  );
}
