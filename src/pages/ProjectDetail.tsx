import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import type { FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Ban,
  CalendarDays,
  Check,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  Clock3,
  CornerDownRight,
  Download,
  ExternalLink,
  FileInput,
  FileText,
  Flag,
  GitCompareArrows,
  Layers3,
  ListTree,
  Lock,
  Package,
  Pause,
  PenTool,
  Play,
  Plus,
  Send,
  Settings2,
  ShieldCheck,
  SquarePen,
  Timer,
  Trash2,
  UserRound
} from 'lucide-react';
import { api } from '../lib/api';
import { MEMBERS, assigneeSummary } from '../lib/constants';
import {
  formatDate,
  formatDateRange,
  formatShortDateTime,
  remainingLabel,
  timeAgo,
  toDateInput
} from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import type { ChangeNode, Checkin, Project, ProjectDocument, ProjectStatus, Task } from '../lib/types';
import TaskFormModal from '../components/TaskFormModal';
import CheckinModal from '../components/CheckinModal';
import IssueFormModal from '../components/IssueFormModal';
import ProjectDocumentModal from '../components/ProjectDocumentModal';
import LaunchProjectModal from '../components/LaunchProjectModal';
import ProjectStatusModal from '../components/ProjectStatusModal';
import ProjectChangeModal from '../components/ProjectChangeModal';
import type { ChangePrefill } from '../components/ProjectChangeModal';
import ProjectChangeTimeline from '../components/ProjectChangeTimeline';
import ChangeDecisionModal from '../components/ChangeDecisionModal';
import {
  Avatar,
  Badge,
  EmptyState,
  ErrorBlock,
  HealthBadge,
  IssueTypeBadge,
  LoadingBlock,
  Modal,
  PageHeader,
  PriorityBadge,
  ProgressBar,
  ProgressRing,
  ProjectStatusBadge,
  Spinner,
  TaskOwnersChip,
  TaskStatusBadge
} from '../components/ui';
import { useToast } from '../components/Toast';
import './project-detail.css';

type DetailTab = 'overview' | 'tasks' | 'checkins' | 'changes';

const DETAIL_TABS: DetailTab[] = ['overview', 'tasks', 'checkins', 'changes'];

interface TaskModalState {
  open: boolean;
  task?: Task | null;
  parent?: Task | null;
}

const STATUS_ACTION_RANK: ProjectStatus[] = ['on_hold', 'completed', 'aborted'];

const docIcon = (kind: ProjectDocument['kind']) =>
  kind === 'requirement'
    ? FileInput
    : kind === 'design'
      ? PenTool
      : kind === 'review'
        ? ClipboardCheck
        : kind === 'deliverable'
          ? Layers3
          : FileText;

const STATUS_ACTIONS: Partial<
  Record<ProjectStatus, { label: string; icon: typeof Pause; className: string }>
> = {
  on_hold: { label: '暂停项目', icon: Pause, className: 'btn-secondary' },
  in_progress: { label: '恢复项目', icon: Play, className: 'btn-secondary' },
  completed: { label: '标记完成', icon: CheckCircle2, className: 'btn-secondary' },
  aborted: { label: '中止项目', icon: Ban, className: 'btn-ghost action-danger' }
};

const LIFECYCLE_NOTES: Partial<Record<ProjectStatus, { title: string; body: string }>> = {
  planning: {
    title: '项目处于规划中，尚未启动',
    body: '完成任务分解并确认周期后点击「启动项目」，日期检测通过即进入「进行中」，项目周期与任务分解随之锁定。'
  },
  on_hold: {
    title: '项目已暂停',
    body: '暂停期间仍可记录任务点检；恢复为「进行中」可直接操作，其余状态变更与周期调整需发起项目变更。'
  },
  aborted: {
    title: '项目已中止，进入终态',
    body: '任务点检与项目变更均已关闭，中止原因已记录在系统设置的操作日志中。'
  },
  completed: {
    title: '项目已完成，进入终态',
    body: '任务点检与项目变更均已关闭；如需继续交付请另立新项目。'
  }
};

function flattenLeaves(tasks: Task[] = []) {
  const result: Task[] = [];
  const walk = (list: Task[]) => {
    list.forEach((task) => {
      if (task.children?.length) walk(task.children);
      else result.push(task);
    });
  };
  walk(tasks);
  return result;
}

function collectRisks(tasks: Task[] = []) {
  return flattenLeaves(tasks).filter((task) => task.progress < 100 && (task.blocked || task.isOverdue));
}

function createDateGroups(checkins: Checkin[]) {
  const groups = new Map<string, Checkin[]>();
  checkins.forEach((checkin) => {
    const date = new Date(checkin.createdAt);
    const key = toDateInput(date);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(checkin);
  });
  const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
  return Array.from(groups.entries()).map(([key, items]) => {
    const date = new Date(`${key}T00:00:00`);
    return [
      `${date.getMonth() + 1} 月 ${date.getDate()} 日`,
      weekdays[date.getDay()],
      items
    ] as [string, string, Checkin[]];
  });
}

function taskStateIcon(task: Task) {
  if (task.progress >= 100) return <Check size={12} />;
  if (task.blocked) return <AlertTriangle size={11} />;
  if (task.progress > 0) return <Activity size={11} />;
  return null;
}

function TaskRow({
  task,
  isChild,
  locked,
  lockHint,
  canEdit = true,
  onCheckin,
  onEdit,
  onAddChild
}: {
  task: Task;
  isChild?: boolean;
  locked?: boolean;
  lockHint?: string;
  canEdit?: boolean;
  onCheckin: (task: Task) => void;
  onEdit: (task: Task) => void;
  onAddChild?: (task: Task) => void;
}) {
  const isLeaf = !task.children?.length;
  const canAddChild = canEdit && !isChild && (isLeaf ? task.progress === 0 : true);
  return (
    <div className={`task-row ${isChild ? 'task-child-row' : 'task-root-row'}`}>
      <div className="task-info-cell">
        {isChild && <span className="task-tree-branch" />}
        <span className={`task-state-icon ${task.progress >= 100 ? 'done' : task.blocked ? 'blocked' : task.progress > 0 ? 'active' : ''}`}>
          {taskStateIcon(task)}
        </span>
        <div className="task-info-copy">
          <div className="task-title-line">
            <span className="wbs-text">{task.wbs}</span>
            <strong>{task.title}</strong>
            <PriorityBadge priority={task.priority} />
            {task.blocked && task.progress < 100 && (
              <Badge tone="danger">
                <AlertTriangle size={10} /> 阻塞
              </Badge>
            )}
            {task.isOverdue && !task.blocked && (
              <Badge tone="warning">已逾期</Badge>
            )}
          </div>
          <div className="task-subline">
            {task.description ? (
              <span className="task-description">{task.description}</span>
            ) : (
              <span>
                {task.estimateDays} 人天 · {task.status === 'done' ? '已交付' : task.status === 'in_progress' ? '进行中' : '等待推进'}
              </span>
            )}
            {!isLeaf && (
              <span className="task-sub-count">
                {task.doneSubtasks}/{task.totalSubtasks} 子任务
              </span>
            )}
          </div>
          {task.blocker && task.progress < 100 && (
            <div className="task-blocker-line">
              <AlertTriangle size={11} /> {task.blocker}
            </div>
          )}
        </div>
      </div>
      <div className="task-owner-cell">
        <TaskOwnersChip task={task} />
      </div>
      <div className="task-progress-cell">
        <div className="task-progress-number">
          <span>{task.progress}%</span>
          {isLeaf && <TaskStatusBadge status={task.status} />}
        </div>
        <ProgressBar
          value={task.progress}
          height={5}
          tone={task.blocked ? 'danger' : task.progress >= 100 ? 'accent' : 'info'}
        />
      </div>
      <div className={`task-due-cell ${task.isOverdue ? 'is-overdue' : ''}`}>
        <span>{task.dueDate ? formatDate(task.dueDate) : '未设置'}</span>
        {task.isOverdue && <em>已逾期</em>}
      </div>
      <div className="task-actions-cell">
        {isLeaf && (
          <button className="task-checkin-btn" onClick={() => onCheckin(task)}>
            <ClipboardCheck size={12} />
            点检
          </button>
        )}
        {canAddChild && (
          <button
            className="icon-button"
            title={locked ? lockHint : '添加子任务'}
            disabled={locked}
            onClick={() => onAddChild?.(task)}
          >
            {locked ? <Lock size={13} /> : <Plus size={14} />}
          </button>
        )}
        {canEdit ? (
          <button
            className="icon-button"
            title={locked ? lockHint : '编辑任务'}
            disabled={locked}
            onClick={() => onEdit(task)}
          >
            {locked ? <Lock size={13} /> : <SquarePen size={13} />}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ProjectSettingsModal({
  open,
  onClose,
  project,
  onSaved
}: {
  open: boolean;
  onClose: () => void;
  project: Project;
  onSaved: () => void;
}) {
  const locked = Boolean(project.isLocked);
  const [form, setForm] = useState({
    owner: project.owner,
    startDate: project.startDate || '',
    endDate: project.endDate || ''
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    if (open) {
      setForm({
        owner: project.owner,
        startDate: project.startDate || '',
        endDate: project.endDate || ''
      });
      setError('');
    }
  }, [open, project]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.updateProject(project.id, form);
      toast('项目设置已更新');
      onSaved();
      onClose();
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="项目设置"
      subtitle="调整项目负责人和交付周期。任务进度仍由点检记录驱动。"
      width={560}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn btn-primary" type="submit" form="project-settings-form" disabled={saving}>
            {saving ? <Spinner /> : <Settings2 size={14} />}
            保存设置
          </button>
        </>
      }
    >
      <form id="project-settings-form" onSubmit={submit}>
        {error && <div className="form-error">{error}</div>}
        {locked && (
          <div className="change-lock-banner">
            <strong>
              <Lock size={13} /> {project.lockHint || '项目已进入执行阶段'}
            </strong>
            <p>交付周期需要在「项目变更」中申请，按项目负责人 → 产品负责人 → 工控软件室主任顺序审批，通过后自动生效。</p>
          </div>
        )}
        <div className="form-grid">
          <div className="form-field status-static-field">
            <span className="field-label">项目阶段</span>
            <div className="status-static-value">
              <ProjectStatusBadge status={project.status} />
              <span>
                阶段通过详情页的「启动项目 / 暂停 / 中止 / 完成」调整，全部任务点检到 100% 时会自动完成。
              </span>
            </div>
          </div>
          <label className="form-field">
            <span className="field-label">项目负责人</span>
            <select
              className="select"
              value={form.owner}
              onChange={(event) => setForm((prev) => ({ ...prev, owner: event.target.value }))}
            >
              {MEMBERS.map((member) => (
                <option key={member.name}>{member.name}</option>
              ))}
            </select>
          </label>
          <label className="form-field">
            <span className="field-label">开始日期</span>
            <input
              className="input"
              type="date"
              value={form.startDate}
              disabled={locked}
              onChange={(event) => setForm((prev) => ({ ...prev, startDate: event.target.value }))}
            />
          </label>
          <label className="form-field">
            <span className="field-label">目标完成日期</span>
            <input
              className="input"
              type="date"
              value={form.endDate}
              disabled={locked}
              onChange={(event) => setForm((prev) => ({ ...prev, endDate: event.target.value }))}
            />
          </label>
        </div>
      </form>
    </Modal>
  );
}

export default function ProjectDetail() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const { data, loading, error, reload } = useApi(() => api.getProject(id!), [id]);
  const { data: softwareBook } = useApi(() => api.getSoftware(), []);
  const navigate = useNavigate();
  const { can, actor } = useSession();
  const { toast } = useToast();
  const [tab, setTab] = useState<DetailTab>(() =>
    DETAIL_TABS.includes(searchParams.get('tab') as DetailTab)
      ? (searchParams.get('tab') as DetailTab)
      : 'overview'
  );
  const [taskModal, setTaskModal] = useState<TaskModalState>({ open: false });
  const [checkinTask, setCheckinTask] = useState<Task | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [launchOpen, setLaunchOpen] = useState(false);
  const [statusTarget, setStatusTarget] = useState<ProjectStatus | null>(null);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [changeModalOpen, setChangeModalOpen] = useState(false);
  const [changePrefill, setChangePrefill] = useState<ChangePrefill | null>(null);
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [releaseSoftware, setReleaseSoftware] = useState('');
  const [decisionTarget, setDecisionTarget] = useState<{ changeId: number; nodeId: number } | null>(null);

  const project = data?.project;
  const leaves = useMemo(() => flattenLeaves(project?.tasks), [project]);
  const risks = useMemo(() => collectRisks(project?.tasks), [project]);
  const projectIssues = data?.issues ?? [];
  const mergedRequirements = project?.mergedRequirements ?? [];
  const documents = data?.documents ?? [];
  const releaseVersions = data?.releaseVersions ?? [];
  const openIssues = projectIssues.filter(
    (issue) => issue.status === 'open' || issue.status === 'in_progress'
  );

  if (loading && !data) {
    return (
      <div className="page">
        <Link to="/projects" className="back-link">
          <ArrowLeft size={14} /> 返回项目列表
        </Link>
        <div className="panel">
          <LoadingBlock label="正在加载项目详情…" />
        </div>
      </div>
    );
  }

  if (error || !data || !project) {
    return (
      <div className="page">
        <Link to="/projects" className="back-link">
          <ArrowLeft size={14} /> 返回项目列表
        </Link>
        <ErrorBlock message={error || '项目不存在'} onRetry={reload} />
      </div>
    );
  }

  const { taskStats } = project;
  const locked = Boolean(project.isLocked);
  const changes = data.changes;
  const reviewingChanges = changes.filter((change) => change.status === 'reviewing').length;
  const targetChange = changes.find((change) => change.id === decisionTarget?.changeId) ?? null;
  const targetNode = targetChange?.nodes.find((node) => node.id === decisionTarget?.nodeId) ?? null;
  const healthTone =
    project.health.tone === 'danger' ? 'danger' : project.health.tone === 'success' ? 'accent' : 'warning';
  const isPlanning = project.status === 'planning';
  const isClosed = project.status === 'completed' || project.status === 'aborted';
  /** 责任人可以点检和写周报，任务分解与状态流转仍由项目负责人（或全局范围角色）维护。 */
  const isProjectManager =
    can('project:settings') && (can('project:viewAll') || project.owner === actor?.name);
  const nextStatuses = (project.nextStatuses ?? []).sort(
    (a, b) => STATUS_ACTION_RANK.indexOf(a) - STATUS_ACTION_RANK.indexOf(b)
  );
  const reviewRequiredStatuses = project.reviewRequiredStatuses ?? [];
  const lifecycleNote = LIFECYCLE_NOTES[project.status];

  const handleTaskSaved = () => {
    reload();
  };

  const removeDocument = async (doc: ProjectDocument) => {
    try {
      await api.removeProjectDocument(project.id, doc.id);
      toast(`已移除文档「${doc.title}」`);
      reload();
    } catch (requestError) {
      toast((requestError as Error).message);
    }
  };

  const dateGroups = createDateGroups(data.checkins);

  return (
    <div className="page project-detail-page">
      <Link to="/projects" className="back-link">
        <ArrowLeft size={14} /> 返回项目列表
      </Link>

      <header className="project-detail-header">
        <div className="project-detail-heading">
          <div className="project-detail-tags">
            <span className="project-code-large">{project.code}</span>
            <ProjectStatusBadge status={project.status} />
            <PriorityBadge priority={project.priority} />
            <HealthBadge health={project.health} />
          </div>
          <h1>{project.name}</h1>
          <div className="project-detail-meta">
            <span className="owner-chip">
              <Avatar name={project.owner} size={25} />
              {project.owner} · 项目负责人
            </span>
            <span className="meta-divider" />
            <span>
              <CalendarDays size={12} /> {formatDateRange(project.startDate, project.endDate)}
            </span>
            <span className="meta-divider" />
            <span
              className={
                project.status !== 'completed' && project.daysLeft !== null && project.daysLeft < 0
                  ? 'text-danger'
                  : ''
              }
            >
              <Timer size={12} />{' '}
              {project.status === 'completed'
                ? '已完成'
                : remainingLabel(project.daysLeft, project.endDate)}
            </span>
          </div>
        </div>
        <div className="project-detail-actions">
          {isProjectManager ? (
            <button className="btn btn-secondary" onClick={() => setSettingsOpen(true)}>
              <Settings2 size={15} />
              项目设置
            </button>
          ) : null}
          {isProjectManager && isPlanning ? (
            <button
              className="btn btn-secondary"
              onClick={() => setTaskModal({ open: true, task: null, parent: null })}
            >
              <Plus size={15} />
              新增任务
            </button>
          ) : null}
          {isProjectManager && !isPlanning && !isClosed
            ? nextStatuses.map((status) => {
                const action = STATUS_ACTIONS[status];
                if (!action) return null;
                const Icon = action.icon;
                const needsReview = reviewRequiredStatuses.includes(status);
                return (
                  <button
                    key={status}
                    className={`btn ${action.className}`}
                    title={needsReview ? project.statusReviewHint : undefined}
                    onClick={() => {
                      if (needsReview) {
                        setChangePrefill({ itemType: 'project_status', status });
                        setChangeModalOpen(true);
                      } else {
                        setStatusTarget(status);
                      }
                    }}
                  >
                    <Icon size={15} />
                    {action.label}
                    {needsReview ? <span className="btn-flow-tag">评审</span> : null}
                  </button>
                );
              })
            : null}
          {isProjectManager && isPlanning ? (
            <button className="btn btn-primary" onClick={() => setLaunchOpen(true)}>
              <Play size={15} />
              启动项目
            </button>
          ) : null}
          {isProjectManager && locked && !isClosed ? (
            <button
              className="btn btn-primary"
              onClick={() => {
                setChangePrefill(null);
                setChangeModalOpen(true);
              }}
            >
              <GitCompareArrows size={15} />
              发起项目变更
            </button>
          ) : null}
        </div>
      </header>

      {lifecycleNote ? (
        <div className={`lifecycle-banner is-${project.status}`}>
          <span className="lifecycle-banner-icon">
            {isClosed ? <Ban size={15} /> : <Flag size={15} />}
          </span>
          <div>
            <strong>{lifecycleNote.title}</strong>
            <p>{lifecycleNote.body}</p>
          </div>
        </div>
      ) : null}

      <section className="project-command-card">
        <div className="command-summary">
          <ProgressRing value={project.progress} size={118} stroke={9} label="整体进度" />
          <div className="command-goal">
            <span className="command-kicker">
              <Flag size={12} /> 项目目标
            </span>
            <h2>{project.goal || project.description || '尚未设置项目目标'}</h2>
            {project.requirementId && (
              <Link to={`/requirements/${project.requirementId}`} className="command-requirement-link">
                <FileInput size={12} />
                立项需求：{project.requirementCode} · {project.requirementTitle}
                {mergedRequirements.length > 0 ? ` 等 ${mergedRequirements.length + 1} 条需求合并立项` : ''}
                <ArrowRight size={12} />
              </Link>
            )}
          </div>
        </div>
        <div className="command-metrics">
          <div className="command-metric">
            <span>任务完成</span>
            <strong>
              {taskStats.done}
              <em> / {taskStats.total}</em>
            </strong>
            <div className="command-metric-bar">
              <ProgressBar
                value={taskStats.total ? (taskStats.done / taskStats.total) * 100 : 0}
                height={4}
              />
            </div>
          </div>
          <div className="command-metric">
            <span>推进中</span>
            <strong>{taskStats.inProgress}</strong>
            <small>{taskStats.todo} 项尚未开始</small>
          </div>
          <div className="command-metric command-metric-risk">
            <span>需要关注</span>
            <strong>{risks.length}</strong>
            <small>{risks.length ? '阻塞或已逾期任务' : '当前风险可控'}</small>
          </div>
          <div className="command-metric">
            <span>计划进度</span>
            <strong>{project.expectedProgress}%</strong>
            <small className={project.progress < project.expectedProgress ? 'text-danger' : 'text-accent'}>
              {project.progress >= project.expectedProgress ? '符合时间节奏' : '低于时间进度'}
            </small>
          </div>
        </div>
        <div className="command-benchmark">
          <div className="benchmark-track">
            <div className="benchmark-row">
              <span>实际进度</span>
              <strong>{project.progress}%</strong>
            </div>
            <ProgressBar value={project.progress} height={6} tone={healthTone} />
          </div>
          <div className="benchmark-track">
            <div className="benchmark-row benchmark-plan">
              <span>时间进度</span>
              <strong>{project.expectedProgress}%</strong>
            </div>
            <ProgressBar value={project.expectedProgress} height={4} tone="info" />
          </div>
          <p>
            {project.health.label === '进展正常'
              ? '实际进度与时间进度匹配，项目处于健康区间。'
              : project.health.label === '进度滞后'
                ? '实际进度落后于时间进度，建议关注关键路径任务。'
                : project.health.label}
          </p>
        </div>
      </section>

      <nav className="project-tabs">
        <button className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>
          项目概览
        </button>
        <button className={tab === 'tasks' ? 'active' : ''} onClick={() => setTab('tasks')}>
          任务分解 <span>{taskStats.total}</span>
        </button>
        <button className={tab === 'checkins' ? 'active' : ''} onClick={() => setTab('checkins')}>
          进度点检 <span>{data.checkins.length}</span>
        </button>
        <button className={tab === 'changes' ? 'active' : ''} onClick={() => setTab('changes')}>
          项目变更 <span>{changes.length}</span>
          {reviewingChanges > 0 && <em className="tab-dot" />}
        </button>
      </nav>

      {tab === 'overview' && (
        <div className="project-overview-grid">
          <div className="project-overview-main">
            <section className="panel phase-panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">阶段进度</h2>
                  <p>按任务分组查看各阶段的推进情况</p>
                </div>
                {locked ? (
                  <button className="btn btn-secondary btn-sm" onClick={() => setChangeModalOpen(true)}>
                    <GitCompareArrows size={13} /> 变更任务分解
                  </button>
                ) : isProjectManager ? (
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => setTaskModal({ open: true, task: null, parent: null })}
                  >
                    <Plus size={13} /> 拆解任务
                  </button>
                ) : null}
              </div>
              {project.tasks?.length ? (
                <div className="phase-list">
                  {project.tasks.map((phase) => (
                    <div className="phase-row" key={phase.id}>
                      <span className={`phase-index ${phase.progress >= 100 ? 'done' : ''}`}>
                        {phase.progress >= 100 ? <Check size={12} /> : phase.wbs}
                      </span>
                      <div className="phase-info">
                        <div className="phase-title-line">
                          <strong>{phase.title}</strong>
                          {phase.blocked && <Badge tone="danger">有阻塞</Badge>}
                        </div>
                        <div className="phase-meta">
                          <TaskOwnersChip task={phase} size={19} />
                          <span>
                            {phase.children?.length
                              ? `${phase.doneSubtasks}/${phase.totalSubtasks} 项子任务完成`
                              : `${phase.estimateDays} 人天 · ${formatDate(phase.dueDate)} 截止`}
                          </span>
                        </div>
                        <ProgressBar
                          value={phase.progress}
                          height={5}
                          tone={phase.blocked ? 'danger' : phase.progress >= 100 ? 'accent' : 'info'}
                          className="phase-progress-bar"
                        />
                      </div>
                      <div className="phase-progress-value">
                        <strong>{phase.progress}%</strong>
                        <span>{phase.children?.length ? '汇总进度' : '任务进度'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={ListTree}
                  compact
                  title="还没有拆解任务"
                  description="先建立一级任务，再拆出可独立执行和点检的子任务。"
                  action={
                    isProjectManager ? (
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => setTaskModal({ open: true, task: null, parent: null })}
                      >
                        <Plus size={13} /> 新增任务
                      </button>
                    ) : null
                  }
                />
              )}
            </section>

            {mergedRequirements.length > 0 && (
              <section className="panel merged-requirements-panel">
                <div className="panel-header">
                  <div>
                    <h2 className="panel-title">合并立项需求</h2>
                    <p>本项目由 {mergedRequirements.length + 1} 条评审通过的需求合并而来，各自保留评审留痕</p>
                  </div>
                  <span className="merged-count">{mergedRequirements.length + 1}</span>
                </div>
                <div className="merged-requirement-list">
                  {project.requirementId && (
                    <Link to={`/requirements/${project.requirementId}`} className="merged-requirement-row is-main">
                      <span className="merged-requirement-tag">主需求</span>
                      <strong>{project.requirementCode}</strong>
                      <p>{project.requirementTitle}</p>
                      <ArrowRight size={13} />
                    </Link>
                  )}
                  {mergedRequirements.map((requirement) => (
                    <Link
                      key={requirement.id}
                      to={`/requirements/${requirement.id}`}
                      className="merged-requirement-row"
                    >
                      <span className="merged-requirement-tag">合并</span>
                      <strong>{requirement.code}</strong>
                      <p>{requirement.title}</p>
                      <ArrowRight size={13} />
                    </Link>
                  ))}
                </div>
              </section>
            )}

            <section className="panel project-docs-panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">项目文档</h2>
                  <p>需求文档自动汇总，设计方案与评审记录在这里留档</p>
                </div>
                {isProjectManager && !isClosed ? (
                  <button className="btn btn-secondary btn-sm" onClick={() => setDocModalOpen(true)}>
                    <Plus size={13} /> 登记文档
                  </button>
                ) : null}
              </div>
              {documents.length ? (
                <div className="project-doc-list">
                  {documents.map((doc) => {
                    const Icon = docIcon(doc.kind);
                    const href = doc.docStored
                      ? doc.source === 'requirement'
                        ? `/api/requirements/attachments/${doc.docStored}`
                        : `/api/projects/attachments/${doc.docStored}`
                      : doc.url;
                    return (
                      <div className={`project-doc-row ${doc.source === 'project' ? 'is-manual' : ''}`} key={doc.id}>
                        <span className={`project-doc-icon tone-${doc.kind}`}>
                          <Icon size={14} />
                        </span>
                        <div className="project-doc-main">
                          <div className="project-doc-top">
                            <strong>{doc.title}</strong>
                            <span className="project-doc-kind">{doc.kindLabel}</span>
                          </div>
                          {doc.note ? <p>{doc.note}</p> : null}
                          <span className="project-doc-meta">
                            {doc.owner ? `${doc.owner} · ` : ''}
                            {doc.createdAt ? formatShortDateTime(doc.createdAt) : ''}
                            {doc.docSize ? ` · ${(doc.docSize / 1024).toFixed(0)} KB` : ''}
                          </span>
                        </div>
                        {href ? (
                          doc.docStored ? (
                            <a className="project-doc-open" href={href}>
                              <Download size={12} /> 下载
                            </a>
                          ) : (
                            <a className="project-doc-open" href={href} target="_blank" rel="noreferrer">
                              <ExternalLink size={12} /> 打开
                            </a>
                          )
                        ) : null}
                        {isProjectManager && !isClosed && doc.source === 'project' ? (
                          <button
                            className="icon-button project-doc-remove"
                            aria-label={`移除文档 ${doc.title}`}
                            onClick={() => removeDocument(doc)}
                          >
                            <Trash2 size={13} />
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  icon={FileText}
                  compact
                  title="还没有登记项目文档"
                  description="需求随附文档会自动汇总到这里，设计方案与评审记录可以手动登记。"
                  action={
                    isProjectManager && !isClosed ? (
                      <button className="btn btn-primary btn-sm" onClick={() => setDocModalOpen(true)}>
                        <Plus size={13} /> 登记文档
                      </button>
                    ) : null
                  }
                />
              )}
            </section>

            {(project.status === 'completed' || releaseVersions.length > 0) && (
              <section className="panel project-release-panel">
                <div className="panel-header">
                  <div>
                    <h2 className="panel-title">上位机版本</h2>
                    <p>交付涉及上位机变更时提交新版本，关联后需求的交付阶段会显示版本号</p>
                  </div>
                  {project.status === 'completed' && can('software:version') && softwareBook?.software.length ? (
                    <div className="project-release-action">
                      <select
                        className="select"
                        value={releaseSoftware}
                        onChange={(event) => setReleaseSoftware(event.target.value)}
                        aria-label="选择要发布新版本的上位机"
                      >
                        <option value="">选择上位机</option>
                        {softwareBook.software
                          .filter((item) => item.status !== 'retired')
                          .map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                      </select>
                      <button
                        className="btn btn-secondary btn-sm"
                        disabled={!releaseSoftware}
                        onClick={() =>
                          navigate(
                            `/software/${releaseSoftware}?newVersion=1&projectId=${project.id}&projectName=${encodeURIComponent(
                              project.name
                            )}`
                          )
                        }
                      >
                        <Send size={13} /> 提交新版本
                      </button>
                    </div>
                  ) : null}
                </div>
                {releaseVersions.length ? (
                  <div className="project-release-list">
                    {releaseVersions.map((item) => (
                      <Link className="project-release-row" key={item.id} to={`/software/${item.softwareId}`}>
                        <span className="project-release-icon">
                          <Package size={14} />
                        </span>
                        <div className="project-release-main">
                          <strong>{item.softwareName}</strong>
                          <em>{item.version}</em>
                        </div>
                        <Badge tone={item.statusMeta.tone}>{item.statusMeta.label}</Badge>
                        <span className="project-release-date">
                          {item.releasedAt
                            ? formatShortDateTime(item.releasedAt)
                            : `计划 ${formatDate(item.releaseDate)}`}
                        </span>
                        <ArrowRight size={14} />
                      </Link>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    icon={Package}
                    compact
                    title="本次交付还没有关联上位机版本"
                    description="若交付内容涉及上位机程序变更，请选择上位机提交新版本并走版本评审；需求详情的交付阶段会自动显示版本号与发布时间。"
                  />
                )}
              </section>
            )}

            <section className="panel recent-checkins-panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">最近点检</h2>
                  <p>任务推进与风险变化的最新记录</p>
                </div>
                <button className="section-link" onClick={() => setTab('checkins')}>
                  查看全部 <ArrowRight size={13} />
                </button>
              </div>
              {data.checkins.length === 0 ? (
                <EmptyState
                  icon={ClipboardCheck}
                  compact
                  title="还没有点检记录"
                  description="进入任务分解，对执行中的任务记录第一次进展。"
                  action={
                    <button className="btn btn-secondary btn-sm" onClick={() => setTab('tasks')}>
                      去任务列表
                    </button>
                  }
                />
              ) : (
                <div className="recent-checkin-list">
                  {data.checkins.slice(0, 4).map((checkin) => (
                    <div className="recent-checkin-row" key={checkin.id}>
                      <Avatar name={checkin.author} size={28} />
                      <div className="recent-checkin-main">
                        <div className="recent-checkin-title">
                          <strong>{checkin.taskTitle}</strong>
                          <span className="progress-delta">+{checkin.progress - checkin.previousProgress}%</span>
                          <span className="recent-checkin-time">{timeAgo(checkin.createdAt)}</span>
                        </div>
                        <p>{checkin.note}</p>
                        {checkin.blocker && (
                          <span className="recent-checkin-blocker">
                            <AlertTriangle size={11} /> {checkin.blocker}
                          </span>
                        )}
                      </div>
                      <div className="recent-checkin-progress">
                        <strong>{checkin.progress}%</strong>
                        <ProgressBar value={checkin.progress} height={4} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <aside className="project-overview-side">
            <section className={`panel risk-panel ${risks.length ? 'has-risk' : ''}`}>
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">关注事项</h2>
                  <p>阻塞与临期任务会在这里集中呈现</p>
                </div>
                {risks.length > 0 && <span className="risk-count">{risks.length}</span>}
              </div>
              {risks.length ? (
                <div className="risk-list">
                  {risks.map((task) => (
                    <button key={task.id} className="risk-row" onClick={() => setCheckinTask(task)}>
                      <span className="risk-icon">
                        <AlertTriangle size={13} />
                      </span>
                      <div>
                        <strong>{task.title}</strong>
                        <p>{task.blocker || (task.isOverdue ? '任务已超过计划截止时间' : '任务存在异常')}</p>
                        <span>
                          {assigneeSummary(task)} · {task.progress}% 完成
                        </span>
                      </div>
                      <ArrowRight size={13} />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="risk-clear">
                  <span>
                    <ShieldCheck size={20} />
                  </span>
                  <div>
                    <strong>当前风险可控</strong>
                    <p>没有记录阻塞或逾期任务，继续保持当前节奏。</p>
                  </div>
                </div>
              )}
            </section>

            <section className="panel proj-issue-panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">项目 Issue</h2>
                  <p>风险、缺陷与外部依赖的闭环记录</p>
                </div>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setIssueModalOpen(true)}
                >
                  <Plus size={13} /> 登记
                </button>
              </div>
              {openIssues.length ? (
                <div className="proj-issue-list">
                  {openIssues.slice(0, 4).map((issue) => (
                    <Link
                      key={issue.id}
                      to={`/issues/${issue.id}`}
                      className="proj-issue-row"
                    >
                      <PriorityBadge priority={issue.severity} />
                      <div className="proj-issue-main">
                        <strong>{issue.title}</strong>
                        <span>
                          <IssueTypeBadge type={issue.type} />
                          {issue.owner} · {issue.statusMeta.label}
                        </span>
                      </div>
                      {issue.isOverdue ? (
                        <em className="proj-issue-overdue">已逾期</em>
                      ) : (
                        <em>{formatDate(issue.dueDate)}</em>
                      )}
                    </Link>
                  ))}
                  <Link to="/issues" className="proj-issue-more">
                    {projectIssues.length > 4
                      ? `还有 ${projectIssues.length - 4} 条记录`
                      : '进入 Issue 管理'}{' '}
                    <ArrowRight size={12} />
                  </Link>
                </div>
              ) : (
                <div className="proj-issue-clear">
                  <span>
                    <ShieldCheck size={18} />
                  </span>
                  <div>
                    <strong>{projectIssues.length ? '本项目 Issue 已全部闭环' : '本项目还没有 Issue'}</strong>
                    <p>发现风险或阻塞时及时登记，便于跟踪责任人与解决时间。</p>
                  </div>
                </div>
              )}
            </section>
          </aside>
        </div>
      )}

      {tab === 'tasks' && (
        <section className="panel task-tree-panel">
          <div className="panel-header task-tree-header">
            <div>
              <h2 className="panel-title">任务分解</h2>
              <p>项目进度按叶子任务工时加权计算，父级任务进度自动汇总</p>
            </div>
            {locked ? (
              <span className="task-lock-flag">
                <Lock size={13} /> 已锁定 · 增删改需走项目变更
              </span>
            ) : (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => setTaskModal({ open: true, task: null, parent: null })}
              >
                <Plus size={14} /> 新增一级任务
              </button>
            )}
          </div>
          {project.tasks?.length ? (
            <>
              <div className="task-tree-head">
                <span>任务</span>
                <span>责任人</span>
                <span>进度</span>
                <span>截止日期</span>
                <span>操作</span>
              </div>
              <div className="task-tree-body">
                {project.tasks.map((rootTask) => (
                  <div className="task-group" key={rootTask.id}>
                    <TaskRow
                      task={rootTask}
                      locked={locked}
                      lockHint={project.lockHint}
                      canEdit={isProjectManager}
                      onCheckin={setCheckinTask}
                      onEdit={(task) => setTaskModal({ open: true, task })}
                      onAddChild={(task) => setTaskModal({ open: true, parent: task, task: null })}
                    />
                    {rootTask.children?.map((child) => (
                      <TaskRow
                        key={child.id}
                        task={child}
                        isChild
                        locked={locked}
                        lockHint={project.lockHint}
                        canEdit={isProjectManager}
                        onCheckin={setCheckinTask}
                        onEdit={(task) => setTaskModal({ open: true, task })}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <div className="task-tree-footer">
                <span>
                  <ListTree size={13} /> {taskStats.total} 项可执行任务 · {taskStats.done} 项已完成
                </span>
                {locked ? (
                  <button className="link-button" onClick={() => setChangeModalOpen(true)}>
                    <GitCompareArrows size={12} /> 发起变更调整任务分解
                  </button>
                ) : (
                  <button className="link-button" onClick={() => setTaskModal({ open: true, task: null, parent: null })}>
                    <Plus size={12} /> 添加任务
                  </button>
                )}
              </div>
            </>
          ) : (
            <EmptyState
              icon={ListTree}
              title="从任务分解开始"
              description="先建立一级任务（阶段），再添加子任务（可执行工作项），让进度可量化。"
              action={
                <button
                  className="btn btn-primary"
                  onClick={() => setTaskModal({ open: true, task: null, parent: null })}
                >
                  <Plus size={14} /> 新增一级任务
                </button>
              }
            />
          )}
        </section>
      )}

      {tab === 'checkins' && (
        <section className="checkin-tab">
          <div className="checkin-summary-strip">
            <div>
              <span className="checkin-summary-icon">
                <ClipboardCheck size={16} />
              </span>
              <div>
                <span>累计点检</span>
                <strong>{data.checkins.length} 条</strong>
              </div>
            </div>
            <div>
              <span className="checkin-summary-icon icon-info">
                <Activity size={16} />
              </span>
              <div>
                <span>本周新增</span>
                <strong>
                  {data.checkins.filter((checkin) => {
                    const date = new Date(checkin.createdAt);
                    const now = new Date();
                    const weekStart = new Date(now);
                    weekStart.setDate(now.getDate() - ((now.getDay() + 6) % 7));
                    weekStart.setHours(0, 0, 0, 0);
                    return date >= weekStart;
                  }).length}{' '}
                  条
                </strong>
              </div>
            </div>
            <div>
              <span className="checkin-summary-icon icon-warning">
                <AlertTriangle size={16} />
              </span>
              <div>
                <span>风险记录</span>
                <strong>{data.checkins.filter((checkin) => checkin.blocker).length} 条</strong>
              </div>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => setTab('tasks')}>
              <ClipboardCheck size={13} /> 去任务列表点检
            </button>
          </div>

          <div className="panel checkin-timeline-panel">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">进度点检记录</h2>
                <p>每条记录均保留原始进度、进展说明与阻塞情况</p>
              </div>
            </div>
            {data.checkins.length === 0 ? (
              <EmptyState
                icon={ClipboardCheck}
                title="暂无点检记录"
                description="执行中的任务需要定期点检，让项目进度保持透明。"
                action={
                  <button className="btn btn-primary btn-sm" onClick={() => setTab('tasks')}>
                    开始第一次点检
                  </button>
                }
              />
            ) : (
              <div className="checkin-groups">
                {dateGroups.map(([label, weekday, items]) => (
                  <div className="checkin-day-group" key={label}>
                    <div className="checkin-day-head">
                      <strong>{label}</strong>
                      <span>{weekday}</span>
                      <em>{items.length} 条点检</em>
                    </div>
                    <div className="checkin-timeline">
                      {items.map((checkin) => (
                        <div className="timeline-item" key={checkin.id}>
                          <div className="timeline-rail">
                            <Avatar name={checkin.author} size={30} />
                            <span />
                          </div>
                          <div className="timeline-card">
                            <div className="timeline-head">
                              <div>
                                <strong>{checkin.author}</strong>
                                <span>更新了任务</span>
                                <span className="timeline-task">{checkin.taskTitle}</span>
                              </div>
                              <span className="timeline-time">{formatShortDateTime(checkin.createdAt)}</span>
                            </div>
                            <div className="timeline-progress">
                              <span>{checkin.previousProgress}%</span>
                              <ArrowRight size={12} />
                              <strong>{checkin.progress}%</strong>
                              <div className="timeline-progress-bar">
                                <ProgressBar value={checkin.progress} height={4} />
                              </div>
                            </div>
                            <p className="timeline-note">{checkin.note}</p>
                            {checkin.blocker && (
                              <div className="timeline-blocker">
                                <AlertTriangle size={12} />
                                <span>{checkin.blocker}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {tab === 'changes' && (
        <section className="panel change-tab-panel">
          <div className="panel-header">
            <div>
              <h2 className="panel-title">项目变更</h2>
              <p>
                {locked
                  ? '项目周期与任务分解已锁定，改动需在下方发起变更评审。'
                  : '项目处于「规划中」，可直接调整周期与任务分解；推进到「进行中」后改动需走变更评审。'}
              </p>
            </div>
            {locked && (
              <button className="btn btn-primary btn-sm" onClick={() => setChangeModalOpen(true)}>
                <GitCompareArrows size={13} /> 发起项目变更
              </button>
            )}
          </div>
          {(data.pendingRequirementChanges?.length ?? 0) > 0 && (
            <div className="change-req-todo">
              <FileText size={15} />
              <div>
                <strong>
                  {data.pendingRequirementChanges.length} 条需求变更已审批，还没有对应的项目变更
                </strong>
                <p>
                  需求内容改了以后，由项目负责人发起项目变更评估周期与任务分解；发起时选中对应的需求变更，需求侧就能追到这次项目变更。
                </p>
              </div>
              {locked && (
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    setChangePrefill(null);
                    setChangeModalOpen(true);
                  }}
                >
                  <GitCompareArrows size={13} /> 去发起项目变更
                </button>
              )}
            </div>
          )}
          <ProjectChangeTimeline
            changes={changes}
            onDecide={(change, node) => setDecisionTarget({ changeId: change.id, nodeId: node.id })}
            onWithdraw={async (change) => {
              try {
                await api.withdrawChange(change.id);
                toast(`已撤回 ${change.code}`);
                reload();
              } catch (requestError) {
                toast((requestError as Error).message, 'error');
              }
            }}
            onNew={() => setChangeModalOpen(true)}
          />
        </section>
      )}

      <TaskFormModal
        open={taskModal.open}
        onClose={() => setTaskModal({ open: false })}
        project={project}
        task={taskModal.task}
        parentTask={taskModal.parent}
        onSaved={handleTaskSaved}
      />
      <ProjectChangeModal
        open={changeModalOpen}
        onClose={() => setChangeModalOpen(false)}
        project={project}
        roles={data.changeRoles}
        tasks={project.tasks ?? []}
        initial={changePrefill}
        pendingRequirementChanges={data.pendingRequirementChanges}
        onCreated={() => {
          reload();
          setTab('changes');
        }}
      />
      <ChangeDecisionModal
        open={Boolean(decisionTarget)}
        onClose={() => setDecisionTarget(null)}
        change={targetChange}
        node={targetNode}
        onDecided={reload}
      />
      <CheckinModal
        open={Boolean(checkinTask)}
        onClose={() => setCheckinTask(null)}
        task={checkinTask}
        onSaved={(result) => {
          reload();
          if (result?.autoCompleted) {
            toast(
              `全部任务已完成，项目「${result.autoCompleted.projectName}」自动更新为「已完成」${
                result.autoCompleted.releaseHint ? '；已提醒是否发布新版上位机' : ''
              }`
            );
          }
        }}
      />
      <ProjectSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        project={project}
        onSaved={reload}
      />
      {launchOpen ? (
        <LaunchProjectModal project={project} onClose={() => setLaunchOpen(false)} onLaunched={reload} />
      ) : null}
      {statusTarget ? (
        <ProjectStatusModal
          project={project}
          status={statusTarget}
          onClose={() => setStatusTarget(null)}
          onDone={reload}
        />
      ) : null}
      <IssueFormModal
        open={issueModalOpen}
        onClose={() => setIssueModalOpen(false)}
        boundProjectId={project.id}
        boundProjectName={project.name}
        onSaved={reload}
      />
      <ProjectDocumentModal
        open={docModalOpen}
        projectId={project.id}
        onClose={() => setDocModalOpen(false)}
        onSaved={reload}
      />
    </div>
  );
}
