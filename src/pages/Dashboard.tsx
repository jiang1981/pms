import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpenText,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Cpu,
  Inbox,
  ListTodo,
  Plus,
  Sparkles,
  Timer
} from 'lucide-react';
import { api } from '../lib/api';
import { REQUIREMENT_STATUS_META, SOFTWARE_VERSION_STATUS_META, roleOf } from '../lib/constants';
import {
  formatDate,
  formatDateRange,
  greeting,
  timeAgo,
  todayLabel,
  weekLabel
} from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import type { OverviewData, Requirement, RequirementFlowStep } from '../lib/types';
import { useToast } from '../components/Toast';
import RequirementForm, { type RequirementFormSubmitInput } from '../components/RequirementForm';
import RequirementFlowModal, { type RequirementFlowMode } from '../components/RequirementFlowModal';
import type { RequirementFlowBrief } from '../components/RequirementFlowConfig';
import type { RequirementInput } from '../lib/api';
import { ApprovalLedger } from '../components/ManagementCockpit';
import {
  Avatar,
  AvatarGroup,
  Badge,
  ErrorBlock,
  HealthBadge,
  LoadingBlock,
  PageHeader,
  PriorityBadge,
  ProgressBar
} from '../components/ui';
import './dashboard.css';

function StatCard({
  icon: Icon,
  label,
  value,
  suffix,
  detail,
  tone,
  onClick
}: {
  icon: typeof Inbox;
  label: string;
  value: number;
  suffix?: string;
  detail: React.ReactNode;
  tone?: 'accent' | 'blue' | 'gold' | 'red';
  onClick?: () => void;
}) {
  return (
    <button className={`stat-card stat-${tone || 'accent'}`} onClick={onClick}>
      <div className="stat-top">
        <span className="stat-icon">
          <Icon size={17} strokeWidth={1.9} />
        </span>
        <ArrowUpRight size={15} className="stat-arrow" />
      </div>
      <div className="stat-label">{label}</div>
      <div className="stat-value">
        {value}
        {suffix && <span>{suffix}</span>}
      </div>
      <div className="stat-detail">{detail}</div>
    </button>
  );
}

interface TodoItem {
  key: string;
  icon: typeof Inbox;
  label: string;
  detail: string;
  action: string;
  tone: 'urgent' | 'normal';
  onClick: () => void;
}

/** 工作台不再按角色分样式，所有人同一套内容，数据仍按各自可见范围收敛 */
const WORKBENCH_SECTIONS = [
  'myrequirements',
  'mytasks',
  'approval',
  'myversions',
  'verification',
  'project',
  'requirement',
  'risk',
  'report'
];

function buildStatCards(data: OverviewData, navigate: (path: string) => void): React.ReactNode[] {
  const { stats, mine } = data;
  const my = data.myStats;
  const cards: React.ReactNode[] = [];
  const push = (
    key: string,
    icon: typeof Inbox,
    label: string,
    value: number,
    suffix: string,
    detail: React.ReactNode,
    tone: 'accent' | 'blue' | 'gold' | 'red',
    path: string
  ) =>
    cards.push(
      <StatCard
        key={key}
        icon={icon}
        label={label}
        value={value}
        suffix={suffix}
        tone={tone}
        detail={detail}
        onClick={() => navigate(path)}
      />
    );

  const reviewVersions = mine?.softwareReviews.length ?? 0;

  push('open', ListTodo, '我的未完成任务', my?.openTasks ?? 0, ' 项',
    my && my.overdueTasks > 0
      ? `${my.overdueTasks} 项已逾期 · ${my.blockedTasks} 项阻塞`
      : data.canViewAllProjects === false
        ? '你负责或参与的项目按期推进'
        : `本周新增 ${stats.weeklyCheckins} 条进度点检`,
    my?.overdueTasks ? 'red' : 'accent', '/projects');
  push('review', Inbox, '待我评审需求', my?.requirementReviews ?? 0, ' 项',
    `全局 ${stats.reviewingRequirements} 项评审中 · ${stats.approvedRequirements} 项已通过`, 'gold', '/requirements');
  push('version', Cpu, '待我评审版本', reviewVersions, ' 个',
    '试流、安装与发布链上的节点等你提交结论', 'accent', '/software');
  push('verify', ClipboardCheck, '待回归验证', my?.pendingVerification ?? 0, ' 项',
    my?.bugs ? `${my.bugs} 个缺陷指派给你` : `已给出解决说明的 ${stats.resolvedIssues} 项等你确认`,
    my?.pendingVerification ? 'blue' : 'accent', '/issues');
  return cards;
}

function buildTodos(data: OverviewData, navigate: (path: string) => void): TodoItem[] {
  const mine = data.mine;
  if (!mine) return [];
  const items: TodoItem[] = [];

  // 需求评审、变更审批与版本评审不进待办条，统一由「审批台账」按待审/已完成展示

  for (const task of mine.tasks.filter((item) => item.isOverdue || item.blocked)) {
    items.push({
      key: `task-${task.id}`,
      icon: task.isOverdue ? Timer : CircleAlert,
      label: task.isOverdue ? `任务逾期 · ${task.title}` : `任务阻塞 · ${task.title}`,
      detail: `${task.projectName || '未关联项目'}｜${task.blocked ? task.blocked : ''}${
        task.blocked ? ' · ' : ''
      }进度 ${task.progress}%${task.dueDate ? ` · 应于 ${formatDate(task.dueDate)}` : ''}`,
      action: '去点检',
      tone: 'urgent',
      onClick: () => navigate(`/projects/${task.projectId}`)
    });
  }

  for (const issue of mine.issues.filter((item) => item.isOverdue)) {
    items.push({
      key: `issue-${issue.id}`,
      icon: CircleAlert,
      label: `Issue 逾期 · ${issue.title}`,
      detail: `${issue.projectName || '未关联项目'} · ${issue.statusMeta.label}`,
      action: '去处理',
      tone: 'normal',
      onClick: () => navigate(`/issues/${issue.id}`)
    });
  }

  if (mine.reportDue) {
    items.push({
      key: 'report-due',
      icon: BookOpenText,
      label: '本周周报还没提交',
      detail: '可自动汇总本周项目进度、完成任务与风险点检',
      action: '去写周报',
      tone: 'normal',
      onClick: () => navigate('/reports/new')
    });
  }

  if (mine.unreadNotifications > 0) {
    items.push({
      key: 'unread',
      icon: Bell,
      label: `${mine.unreadNotifications} 条未读通知`,
      detail: '评审待办、结论与驳回提醒都在这里',
      action: '查看通知',
      tone: 'normal',
      onClick: () => navigate('/notifications')
    });
  }

  return items;
}

function PanelHead({
  title,
  description,
  link
}: {
  title: string;
  description: string;
  link?: { to: string; label: string };
}) {
  const navigate = useNavigate();
  return (
    <div className="panel-header">
      <div>
        <h2 className="panel-title">{title}</h2>
        <p>{description}</p>
      </div>
      {link && (
        <button className="section-link" onClick={() => navigate(link.to)}>
          {link.label} <ArrowRight size={13} />
        </button>
      )}
    </div>
  );
}

export default function Dashboard() {
  const { data, loading, error, reload } = useApi(api.getOverview, []);
  const { actor: sessionActor, can } = useSession();
  const navigate = useNavigate();
  const [requirementModalOpen, setRequirementModalOpen] = useState(false);
  const [steps, setSteps] = useState<RequirementFlowStep[]>([]);
  const [flowModalOpen, setFlowModalOpen] = useState(false);
  const [pendingContent, setPendingContent] = useState<(Partial<RequirementInput> & { clearDoc?: boolean }) | null>(null);
  const { toast } = useToast();

  // 打开评审链路弹窗时拉一次评审链配置
  useEffect(() => {
    if (!flowModalOpen) return;
    api.getRequirementReviewConfig()
      .then((res) => setSteps(res.steps))
      .catch((e) => toast(e.message, 'error'));
  }, [flowModalOpen, toast]);

  // 第一步：RequirementForm 校验通过后只存 content，打开链路选择
  const handleRequirementSubmit = async ({ content }: RequirementFormSubmitInput) => {
    setPendingContent(content);
    setRequirementModalOpen(false);
    setFlowModalOpen(true);
  };
  const handleRequirementDraft = async (content: Parameters<typeof api.saveRequirementDraft>[0]) => {
    await api.saveRequirementDraft(content);
  };

  // 第二步：链路确认后才调 API
  const handleFlowConfirm = async (flow: import('../lib/api').RequirementFlowStartInput) => {
    if (!pendingContent) return;
    const result = await api.submitRequirementDraft({
      ...(pendingContent as RequirementInput),
      ...flow
    });
    setFlowModalOpen(false);
    setPendingContent(null);
    navigate(`/requirements/${result.requirement.id}`);
  };

  const formBrief: RequirementFlowBrief | null = pendingContent ? {
    code: undefined,
    title: pendingContent.title,
    description: pendingContent.description || '',
    category: pendingContent.category || '',
    priority: pendingContent.priority || '',
    expectedDate: pendingContent.expectedDate,
    proposer: sessionActor?.name ?? ''
  } : null;

  const actor = data?.actor || sessionActor;
  const displayName = actor?.name || '同学';
  const header = (description: React.ReactNode) => (
    <PageHeader
      eyebrow={todayLabel()}
      title={`${greeting()}，${displayName}`}
      description={description}
      actions={
        <>
          {can('report:write') ? (
            <button className="btn btn-secondary" onClick={() => navigate('/reports')}>
              <CalendarClock size={15} />
              本周周报
            </button>
          ) : null}
          {can('requirement:create') ? (
            <button className="btn btn-primary" onClick={() => setRequirementModalOpen(true)}>
              <Plus size={16} />
              录入需求
            </button>
          ) : null}
        </>
      }
    />
  );

  if (loading && !data) {
    return (
      <div className="page">
        {header('正在汇总你名下的任务、评审与版本。')}
        <div className="panel">
          <LoadingBlock label="正在加载工作台…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        {header('工作台数据加载遇到问题。')}
        <ErrorBlock message={error || '暂无数据'} onRetry={reload} />
      </div>
    );
  }

  const {
    stats,
    projects,
    reviewQueue,
    recentCheckins,
    dueSoon,
    currentWeekReport,
    mine,
    myStats,
    approvals
  } = data;
  const weekMetrics = currentWeekReport?.snapshot?.metrics;
  const maxTrend = Math.max(1, ...data.trend.map((day) => day.count));
  const todos = buildTodos(data, navigate);
  const canWriteReport = can('report:write');

  const sections: Record<string, () => React.ReactNode> = {
    approval: () => (approvals ? <ApprovalLedger key="approval" approvals={approvals} /> : null),

    requirement: () => (
      <section className="panel review-panel" key="requirement">
        <PanelHead
          title="需求评审队列"
          description={
            can('requirement:review')
              ? '优先处理高优先级需求，让好想法尽快进入交付'
              : '需求依次由开发工程师、测试工程师、室主任评审，这里看进展'
          }
          link={{ to: '/requirements', label: '需求中心' }}
        />
        {reviewQueue.length === 0 ? (
          <div className="review-empty">
            <CheckCircle2 size={20} />
            <span>评审池已清空，团队节奏良好</span>
          </div>
        ) : (
          <div className="review-list">
            {reviewQueue.map((requirement) => (
              <Link key={requirement.id} to={`/requirements/${requirement.id}`} className="review-row">
                <div className="review-main">
                  <div className="review-meta">
                    <PriorityBadge priority={requirement.priority} />
                    <span>{requirement.code}</span>
                    <span className="meta-dot" />
                    <span>{requirement.source}</span>
                    <span className="meta-dot" />
                    <span>{timeAgo(requirement.createdAt)}</span>
                  </div>
                  <h3>{requirement.title}</h3>
                  <p>{requirement.description}</p>
                </div>
                <div className="review-side">
                  <Avatar name={requirement.proposer} size={26} />
                  <span>{requirement.proposer}</span>
                  <span className="review-cta">
                    {can('requirement:review') ? '去评审' : '看进展'} <ArrowUpRight size={12} />
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    ),

    project: () => (
      <section className="panel project-pulse" key="project">
        <PanelHead
          title="项目进展"
          description={
            data.canViewAllProjects === false
              ? '当前仅展示你负责或承担任务的项目'
              : '按交付节奏查看在途项目的真实进度'
          }
          link={{ to: '/projects', label: '全部项目' }}
        />
        <div className="project-pulse-list">
          {projects.length === 0 ? (
            <div className="mini-empty">
              {data.canViewAllProjects === false ? '你还没有负责或参与的项目' : '还没有进行中的项目'}
            </div>
          ) : (
            projects.map((project) => (
              <button
                key={project.id}
                className="project-pulse-row"
                onClick={() => navigate(`/projects/${project.id}`)}
              >
                <div className="project-pulse-info">
                  <div className="project-pulse-title-line">
                    <span className="project-code">{project.code}</span>
                    <PriorityBadge priority={project.priority} />
                    <HealthBadge health={project.health} />
                    {project.myRole ? <Badge tone="neutral">{project.myRole}</Badge> : null}
                  </div>
                  <h3>{project.name}</h3>
                  <div className="project-pulse-meta">
                    <span className="owner-chip">
                      <Avatar name={project.owner} size={21} />
                      {project.owner}
                    </span>
                    <span>
                      {project.taskStats.done}/{project.taskStats.total} 项任务完成
                    </span>
                    {project.taskStats.blocked > 0 && (
                      <span className="text-danger">{project.taskStats.blocked} 项阻塞</span>
                    )}
                  </div>
                </div>
                <div className="project-pulse-progress">
                  <div className="project-pulse-number">
                    <strong>{project.progress}%</strong>
                    <span>
                      {project.taskStats.total
                        ? `${project.taskStats.total - project.taskStats.done} 项剩余`
                        : '待拆解任务'}
                    </span>
                  </div>
                  <ProgressBar
                    value={project.progress}
                    tone={
                      project.health.tone === 'danger'
                        ? 'danger'
                        : project.health.tone === 'success'
                          ? 'accent'
                          : 'warning'
                    }
                    height={6}
                  />
                  <div className="project-pulse-due">
                    <Timer size={11} />
                    {project.daysLeft === null
                      ? '未设置截止'
                      : project.daysLeft < 0
                        ? `已逾期 ${Math.abs(project.daysLeft)} 天`
                        : `剩余 ${project.daysLeft} 天`}
                  </div>
                </div>
                <ChevronRight size={16} className="project-row-chevron" />
              </button>
            ))
          )}
        </div>
        {dueSoon.length > 0 && (
          <div className="project-pulse-footer">
            <span className="upcoming-label">
              <CalendarClock size={13} /> 临期任务
            </span>
            <div className="upcoming-list">
              {dueSoon.slice(0, 3).map((task) => (
                <button key={task.id} onClick={() => navigate(`/projects/${task.projectId}`)}>
                  <span>{task.title}</span>
                  <em>{formatDate(task.dueDate)}</em>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    ),

    mytasks: () => (
      <section className="panel mytasks-panel" key="mytasks">
        <PanelHead
          title={`我的任务 · ${actor?.name || ''}`}
          description="只列出未完成的叶子任务，按截止日期排序"
          link={{ to: '/projects', label: '项目看板' }}
        />
        {mine && mine.tasks.length > 0 ? (
          <div className="mytasks-list">
            {mine.tasks.map((task) => (
              <button key={task.id} className="mytask-row" onClick={() => navigate(`/projects/${task.projectId}`)}>
                <div className="mytask-top">
                  <PriorityBadge priority={task.priority} />
                  <strong>{task.title}</strong>
                  {task.isOverdue ? <Badge tone="danger">逾期</Badge> : null}
                  {task.blocked ? <Badge tone="warning">阻塞</Badge> : null}
                </div>
                <div className="mytask-meta">
                  <span>{task.projectName || '未关联项目'}</span>
                  <span>{task.dueDate ? `应于 ${formatDate(task.dueDate)}` : '未设置截止'}</span>
                </div>
                <ProgressBar value={task.progress} tone={task.blocked ? 'danger' : 'info'} height={5} />
              </button>
            ))}
          </div>
        ) : (
          <div className="review-empty">
            <CheckCircle2 size={20} />
            <span>手上没有未完成任务，可以去支援他人的评审</span>
          </div>
        )}
      </section>
    ),

    risk: () => (
      <section className="panel issue-watch" key="risk">
        <PanelHead
          title="风险与问题"
          description="未关闭的 Issue 按严重程度排列"
          link={{ to: '/issues', label: 'Issue 管理' }}
        />
        {data.issues.length === 0 ? (
          <div className="review-empty">
            <CheckCircle2 size={20} />
            <span>没有未关闭的 Issue，交付节奏平稳</span>
          </div>
        ) : (
          <div className="issue-watch-list">
            {data.issues.map((issue) => (
              <button key={issue.id} className="issue-watch-row" onClick={() => navigate(`/issues/${issue.id}`)}>
                <PriorityBadge priority={issue.severity} />
                <div className="issue-watch-main">
                  <strong>{issue.title}</strong>
                  <span>
                    {issue.projectName || '未关联项目'} · {issue.owner} · {issue.statusMeta.label}
                  </span>
                </div>
                {issue.isOverdue ? <em className="issue-watch-flag">已逾期</em> : <em>{formatDate(issue.dueDate)}</em>}
              </button>
            ))}
          </div>
        )}
        <div className="issue-watch-foot">
          <span>
            {stats.criticalIssues > 0 ? `${stats.criticalIssues} 个 P0 需要立刻处理` : '暂无 P0 紧急问题'}
          </span>
          <span>{stats.activeIssues} 个未关闭</span>
        </div>
      </section>
    ),

    myrequirements: () => {
      const items = mine?.myRequirements ?? [];
      return (
        <section className="panel submitted-panel" key="myrequirements">
          <PanelHead
            title="我提交的需求"
            description="你提的每一条需求，谁在评、评到了第几个节点"
            link={{ to: '/requirements', label: '需求列表' }}
          />
          {items.length === 0 ? (
            <div className="review-empty">
              <Inbox size={20} />
              <span>还没有你提交的需求，可以先从客户反馈或现场问题写一条</span>
            </div>
          ) : (
            <div className="submitted-list">
              {items.map((item) => {
                const meta = REQUIREMENT_STATUS_META[item.status];
                const ratio = item.totalSteps ? (item.doneSteps / item.totalSteps) * 100 : 0;
                return (
                  <button key={item.id} className="submitted-row" onClick={() => navigate(item.link)}>
                    <div className="submitted-top">
                      <PriorityBadge priority={item.priority} />
                      <span className="project-code">{item.code}</span>
                      <Badge tone={meta?.tone || 'neutral'}>{item.statusLabel}</Badge>
                      <span className="submitted-source">{item.source}</span>
                    </div>
                    <strong>{item.title}</strong>
                    <div className="submitted-track-line">
                      <span className="submitted-track">
                        <i style={{ width: `${Math.max(ratio, 4)}%` }} />
                      </span>
                      <em>
                        {item.totalSteps
                          ? `${item.doneSteps}/${item.totalSteps} 个评审节点${item.currentNodeLabel ? ` · 当前在 ${item.currentNodeLabel}` : ''}`
                          : '尚未发起评审'}
                      </em>
                    </div>
                    <div className="submitted-foot">
                      <span>{item.projectName ? `已立项 · ${item.projectName}` : `最近更新 ${timeAgo(item.updatedAt)}`}</span>
                      <span className="review-cta">
                        查看进展 <ArrowUpRight size={12} />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      );
    },

    myversions: () => {
      const items = mine?.myVersions ?? [];
      return (
        <section className="panel versions-panel" key="myversions">
          <PanelHead
            title="我登记的版本"
            description="提交后停在哪个节点、还差谁的意见，一目了然"
            link={{ to: '/software', label: '软件台账' }}
          />
          {items.length === 0 ? (
            <div className="review-empty">
              <Cpu size={20} />
              <span>你还没有登记工控软件版本，台账里可以新增版本并发起评审</span>
            </div>
          ) : (
            <div className="versions-list">
              {items.map((item) => {
                const meta = SOFTWARE_VERSION_STATUS_META[item.status];
                return (
                  <button key={item.id} className="version-row" onClick={() => navigate(item.link)}>
                    <div className="version-top">
                      <strong>
                        {item.softwareName} · {item.version}
                      </strong>
                      <Badge tone={meta?.tone || 'neutral'}>{meta?.label || item.status}</Badge>
                    </div>
                    <span className="version-meta">
                      计划 {formatDate(item.releaseDate)}
                      {item.currentNodeLabel ? ` · 停在「${item.currentNodeLabel}」节点` : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      );
    },

    verification: () => {
      const queue = mine?.verifyQueue ?? [];
      const bugs = (mine?.issues ?? []).filter((issue) => issue.type === 'bug');
      return (
        <section className="panel verify-panel" key="verification">
          <PanelHead
            title="待回归与我的缺陷"
            description="已解决的 Issue 需要你确认回归结果，缺陷按严重程度排队"
            link={{ to: '/issues', label: 'Issue 管理' }}
          />
          {queue.length === 0 && bugs.length === 0 ? (
            <div className="review-empty">
              <CheckCircle2 size={20} />
              <span>没有等你回归的缺陷，测试压力可控</span>
            </div>
          ) : (
            <div className="verify-list">
              {queue.map((issue) => (
                <button key={`verify-${issue.id}`} className="verify-row is-ready" onClick={() => navigate(`/issues/${issue.id}`)}>
                  <PriorityBadge priority={issue.severity} />
                  <div>
                    <strong>{issue.title}</strong>
                    <span>
                      {issue.projectName || '未关联项目'} · 已给出解决说明，等你回归
                    </span>
                  </div>
                  <em>待回归</em>
                </button>
              ))}
              {bugs.map((issue) => (
                <button key={`bug-${issue.id}`} className="verify-row" onClick={() => navigate(`/issues/${issue.id}`)}>
                  <PriorityBadge priority={issue.severity} />
                  <div>
                    <strong>{issue.title}</strong>
                    <span>
                      {issue.projectName || '未关联项目'} · {issue.statusMeta.label}
                    </span>
                  </div>
                  <em>{issue.isOverdue ? '已逾期' : formatDate(issue.dueDate)}</em>
                </button>
              ))}
            </div>
          )}
          <div className="issue-watch-foot">
            <span>
              {myStats && myStats.bugs > 0
                ? `${myStats.bugs} 个缺陷指派给你 · 全部未关闭 ${stats.activeIssues} 项`
                : `暂无指派给你的缺陷 · 未关闭 ${stats.activeIssues} 项`}
            </span>
            <span>{stats.resolvedIssues} 项等你回归确认</span>
          </div>
        </section>
      );
    },

    report: () => (
      <section className="weekly-spotlight" key="report">
        <div className="weekly-spotlight-deco deco-one" />
        <div className="weekly-spotlight-deco deco-two" />
        <div className="weekly-spotlight-head">
          <span className="weekly-kicker">
            <Sparkles size={13} /> 本周周报
          </span>
          {currentWeekReport ? (
            <span className={`weekly-status weekly-status-${currentWeekReport.status}`}>
              {currentWeekReport.status === 'published' ? '已发布' : '草稿'}
            </span>
          ) : (
            <span className="weekly-status weekly-status-empty">未创建</span>
          )}
        </div>
        {currentWeekReport ? (
          <>
            <div className="weekly-week">{weekLabel(currentWeekReport.weekStart)}</div>
            <h2>{currentWeekReport.title}</h2>
            <p className="weekly-range">
              {formatDateRange(currentWeekReport.weekStart, currentWeekReport.weekEnd)}
            </p>
            <p className="weekly-summary">{currentWeekReport.summary}</p>
            <div className="weekly-metrics">
              <div>
                <strong>{weekMetrics?.tasksCompleted ?? 0}</strong>
                <span>完成任务</span>
              </div>
              <div>
                <strong>{weekMetrics?.checkins ?? 0}</strong>
                <span>点检记录</span>
              </div>
              <div>
                <strong>{weekMetrics?.averageProgress ?? 0}%</strong>
                <span>平均进度</span>
              </div>
            </div>
            <div className="weekly-actions">
              <button
                className="btn btn-sm weekly-primary-btn"
                onClick={() =>
                  navigate(
                    currentWeekReport.status === 'draft'
                      ? `/reports/${currentWeekReport.id}/edit`
                      : `/reports/${currentWeekReport.id}`
                  )
                }
              >
                {currentWeekReport.status === 'draft' ? '继续完善' : '查看周报'}
                <ArrowRight size={13} />
              </button>
              <Link to="/reports" className="weekly-text-link">
                周报中心 <ArrowUpRight size={12} />
              </Link>
            </div>
          </>
        ) : (
          <>
            <div className="weekly-week">{weekLabel(new Date().toISOString().slice(0, 10))}</div>
            <h2>{canWriteReport ? '本周的项目沉淀，还差一份周报' : '本周还没有新的周报'}</h2>
            <p className="weekly-summary">
              {canWriteReport
                ? '自动汇总各项目进度、完成任务与风险，用更少时间完成本周复盘。'
                : '周报由项目负责人与室主任撰写，可以在周报中心查看团队本周的复盘结论。'}
            </p>
            {canWriteReport ? (
              <button className="btn btn-sm weekly-primary-btn mt-16" onClick={() => navigate('/reports/new')}>
                生成本周周报 <ArrowRight size={13} />
              </button>
            ) : (
              <Link to="/reports" className="btn btn-sm btn-secondary mt-16">
                周报中心 <ArrowUpRight size={13} />
              </Link>
            )}
          </>
        )}
      </section>
    )
  };

  const sectionKeys = WORKBENCH_SECTIONS.filter((key) => sections[key]);
  const splitAt = Math.ceil(sectionKeys.length / 2);
  const leftKeys = sectionKeys.slice(0, splitAt);
  const rightKeys = sectionKeys.slice(splitAt);

  const statsCards = buildStatCards(data, navigate);

  return (
    <div className="page dashboard-page">
      {header(
        <>
          以「{actor?.roleLabel || '成员'}」身份进入，这里汇总你名下的任务、评审与版本。
          {data.scopeNote ? (
            <span className="scope-note">
              <CircleAlert size={13} />
              {data.scopeNote}
            </span>
          ) : null}
        </>
      )}

      <section className="panel todo-strip">
        <div className="todo-strip-head">
          <span className="todo-strip-title">
            <ListTodo size={15} />
            待我处理
          </span>
          <span className="todo-strip-count">
            {todos.length ? `${todos.length} 项等你推进` : '当前没有待办，节奏很好'}
          </span>
        </div>
        {todos.length ? (
          <div className="todo-grid">
            {todos.slice(0, 8).map((todo) => (
              <button key={todo.key} className={`todo-card tone-${todo.tone}`} onClick={todo.onClick}>
                <span className="todo-icon">
                  <todo.icon size={15} />
                </span>
                <div>
                  <strong>{todo.label}</strong>
                  <p>{todo.detail}</p>
                  <em>
                    {todo.action} <ArrowRight size={11} />
                  </em>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <p className="todo-empty">
            逾期任务、Issue、周报与未读通知都不在你名下时，这里会保持空白。要给的审批结论去下方「审批台账」看。
          </p>
        )}
      </section>

      <div className="stats-grid">{statsCards}</div>

      <div className="dashboard-main-grid">
        <div className="dashboard-column">
          {leftKeys.map((key) => sections[key]())}
          {!rightKeys.length && (
            <section className="panel activity-panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">最近点检</h2>
                  <p>团队的每一次推进，都值得被记录</p>
                </div>
                <span className="activity-total">{stats.weeklyCheckins} 条 / 本周</span>
              </div>
              <CheckinList recentCheckins={recentCheckins} maxTrend={maxTrend} data={data} navigate={navigate} />
            </section>
          )}
        </div>

        <div className="dashboard-column dashboard-side">
          {rightKeys.map((key) => sections[key]())}
          {rightKeys.length > 0 && (
            <section className="panel activity-panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">最近点检</h2>
                  <p>团队的每一次推进，都值得被记录</p>
                </div>
                <span className="activity-total">{stats.weeklyCheckins} 条 / 本周</span>
              </div>
              <CheckinList recentCheckins={recentCheckins} maxTrend={maxTrend} data={data} navigate={navigate} />
            </section>
          )}

          <section className="team-pulse">
            <div className="team-pulse-head">
              <span>团队负载</span>
              <span>进行中任务</span>
            </div>
            <div className="team-load-list">
              {data.teamLoad.slice(0, 4).map((member) => (
                <div className="team-load-row" key={member.name}>
                  <Avatar name={member.name} size={25} />
                  <span className="team-load-name">{member.name}</span>
                  <span className="team-load-role">{roleOf(member.name)}</span>
                  <span className="team-load-count">
                    {member.openTasks}
                    {member.blockedTasks > 0 && <em>{member.blockedTasks} 阻塞</em>}
                  </span>
                </div>
              ))}
            </div>
            <div className="team-pulse-foot">
              <AvatarGroup names={data.teamLoad.map((member) => member.name)} limit={4} />
              <span>{roleOf(actor?.name)}视角</span>
            </div>
          </section>
        </div>
      </div>

      <RequirementForm
        open={requirementModalOpen}
        onClose={() => setRequirementModalOpen(false)}
        mode="create"
        onSubmit={handleRequirementSubmit}
        onSaveDraft={handleRequirementDraft}
      />

      <RequirementFlowModal
        open={flowModalOpen}
        onClose={() => { setFlowModalOpen(false); setPendingContent(null); }}
        mode={'create' as RequirementFlowMode}
        steps={steps}
        brief={formBrief}
        allowSkip
        resetKey={flowModalOpen ? 'dashboard' : 'closed'}
        onConfirm={handleFlowConfirm}
      />
    </div>
  );
}

function CheckinList({
  recentCheckins,
  maxTrend,
  data,
  navigate
}: {
  recentCheckins: OverviewData['recentCheckins'];
  maxTrend: number;
  data: OverviewData;
  navigate: (path: string) => void;
}) {
  return (
    <>
      <div className="activity-list">
        {recentCheckins.length === 0 ? (
          <div className="mini-empty">还没有进度点检记录</div>
        ) : (
          recentCheckins.slice(0, 5).map((checkin) => {
            const delta = checkin.progress - checkin.previousProgress;
            return (
              <button
                key={checkin.id}
                className="activity-row"
                onClick={() => navigate(`/projects/${checkin.projectId}`)}
              >
                <Avatar name={checkin.author} size={29} />
                <div className="activity-content">
                  <div className="activity-topline">
                    <strong>{checkin.author}</strong>
                    <span>更新了任务</span>
                    <em>+{delta}%</em>
                  </div>
                  <p className="activity-task">{checkin.taskTitle}</p>
                  <p className="activity-note">{checkin.note}</p>
                  <div className="activity-meta">
                    <span>{checkin.projectName}</span>
                    <span>{timeAgo(checkin.createdAt)}</span>
                    {checkin.blocker && (
                      <Badge tone="danger">
                        <CircleAlert size={10} /> 有阻塞
                      </Badge>
                    )}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
      <div className="activity-trend">
        <div className="trend-head">
          <span>近 7 天点检节奏</span>
          <span>{data.trend.reduce((sum, day) => sum + day.count, 0)} 次</span>
        </div>
        <div className="trend-bars">
          {data.trend.map((day) => (
            <div className="trend-bar-wrap" key={day.date} title={`${day.date} · ${day.count} 次点检`}>
              <span
                className="trend-bar"
                style={{ height: `${Math.max(3, (day.count / maxTrend) * 100)}%` }}
              />
              <em>{new Date(`${day.date}T00:00:00`).getDate()}</em>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
