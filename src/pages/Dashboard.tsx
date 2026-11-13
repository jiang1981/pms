import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Cpu,
  Inbox,
  ListTodo,
  Plus,
  RotateCcw,
  Timer,
  X,
  Zap
} from 'lucide-react';
import { api } from '../lib/api';
import { REQUIREMENT_STATUS_META, SOFTWARE_VERSION_STATUS_META, TASK_STATUS_META, roleOf } from '../lib/constants';
import {
  formatDate,
  formatDateTime,
  greeting,
  timeAgo,
  todayLabel
} from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import type {
  Alert,
  BaselineChange,
  Issue,
  MyTaskBrief,
  OverviewData,
  Requirement,
  RequirementFlowStep,
  TempTask
} from '../lib/types';
import { useToast } from '../components/Toast';
import RequirementForm, { type RequirementFormSubmitInput } from '../components/RequirementForm';
import RequirementFlowModal, { type RequirementFlowMode } from '../components/RequirementFlowModal';
import type { RequirementFlowBrief } from '../components/RequirementFlowConfig';
import type { RequirementInput } from '../lib/api';
import { Tabs } from '../components/Tabs';
import { Select } from '../components/ui/select';
import {
  Avatar,
  AvatarGroup,
  Badge,
  EmptyState,
  ErrorBlock,
  HealthBadge,
  LoadingBlock,
  Modal,
  PageHeader,
  PriorityBadge,
  ProgressBar,
  ReportStatusBadge,
  Spinner
} from '../components/ui';

const METRIC_TONE: Record<string, string> = {
  accent: 'success',
  blue: 'info',
  gold: 'warning',
  red: 'warning'
};

/* 列表行通用规格：分割线由 .panel-list-row 的伪元素内缩绘制，悬停复用 .hover-row */
const LIST_HOVER = 'panel-list-row hover-row [--row-bar:var(--accent-500)]';
/* 面板 footer：去掉共享 .panel-footer 的整宽上边线，改为 22px 内缩的 1px 线 */
const PANEL_FOOTER =
  "panel-footer relative border-t-0! before:absolute before:top-0 before:left-[22px] before:right-[22px] before:h-px before:bg-[var(--line)] before:content-[''] max-[761px]:px-[17px]! max-[761px]:before:left-[17px] max-[761px]:before:right-[17px]";
/* 待办行：底部 1px 分割线，其余三边归零 */
const WB_ROW =
  'flex w-full items-center gap-2.5 border-x-0 border-t-0 border-b border-solid border-[var(--line)] bg-transparent px-5 py-[11px] text-left cursor-pointer last:border-b-0 hover:bg-[var(--surface-soft)] max-[761px]:px-[15px] max-[761px]:py-2.5';
const WB_MAIN = 'flex min-w-0 flex-1 flex-col gap-0.5';
const WB_MAIN_STRONG = 'truncate text-[13px] font-medium text-[var(--ink-900)] max-[761px]:whitespace-normal';
const WB_MAIN_SPAN = 'truncate text-xs text-[var(--ink-400)] max-[761px]:whitespace-normal';
const WB_FLAG = 'flex-none not-italic text-xs text-[var(--ink-400)] max-[761px]:text-[11px]';
const WB_KIND =
  'flex-none whitespace-nowrap rounded-md border border-solid border-[var(--line)] px-[7px] py-px text-[11px] font-medium text-[var(--ink-500)]';
const WB_CHEVRON = 'flex-none text-[var(--ink-300)]';

/** 工作台预警组：级别、目标与处理动作沿用原预警中心口径 */
type AlertHandleAction = 'handled' | 'accepted' | 'false_positive';

const ALERT_ACTION_META: Record<AlertHandleAction, { label: string; title: string; hint: string }> = {
  handled: { label: '已处理', title: '标记为已处理', hint: '填写处理措施与结果，预警关闭。' },
  accepted: { label: '接受风险', title: '接受风险', hint: '确认风险在可接受范围，预警转为接受风险状态。' },
  false_positive: { label: '误报', title: '标记为误报', hint: '规则误判时使用，预警不再计入待处理。' }
};

const ALERT_LEVEL_CLASS =
  "inline-flex items-center gap-[5px] rounded-[999px] px-[8px] py-[2px] text-[9.5px] font-[650] before:block before:h-[6px] before:w-[6px] before:rounded-full before:bg-current before:content-['']";
const ALERT_TAG_CLASS = 'inline-flex items-center rounded-[5px] px-[7px] py-[2px] text-[9.5px] font-semibold';
const ALERT_TAG_TONE: Record<string, string> = {
  danger: 'bg-[var(--danger-50)] text-[color:var(--danger-700)]',
  warning: 'bg-[var(--warning-50)] text-[color:var(--warning-700)]',
  info: 'bg-[var(--info-50)] text-[color:var(--info-700)]',
  neutral: 'bg-[var(--surface-muted)] text-[color:var(--ink-600)]'
};
const ALERT_ROW = 'border-b border-[var(--line)] px-5 py-3 last:border-b-0 max-[761px]:px-[15px]';
const ALERT_TOP = 'flex flex-wrap items-center gap-2';
const ALERT_TITLE = 'text-[12.5px] font-[650] text-[color:var(--ink-900)]';
const ALERT_DETAIL = 'mb-0 mt-[6px] line-clamp-2 text-[11px] leading-[1.6] text-[color:var(--ink-600)]';
const ALERT_META = 'mt-[5px] text-[10px] text-[color:var(--ink-400)]';
const ALERT_ACTIONS = 'mt-2 flex flex-wrap gap-[6px]';
const ALERT_NOTE =
  'min-h-[68px] w-full resize-y rounded-[8px]! px-[10px] py-[8px]! text-[12px]! leading-[1.6]';

/** 工作台审批组：临时任务与基线变更沿用原变更中心的展示与弹窗口径 */
type ChangeDecision = 'approved' | 'rejected';
type ChangeDialogState =
  | { kind: 'temp'; row: TempTask; result: ChangeDecision }
  | { kind: 'baseline'; row: BaselineChange; result: ChangeDecision };

const CHANGE_ROW = 'border-b border-[var(--line)] px-5 py-3 last:border-b-0 max-[761px]:px-[15px]';
const CHANGE_TOP = 'flex flex-wrap items-center gap-2';
const CHANGE_TITLE = 'text-[12.5px] font-[650] text-[color:var(--ink-900)]';
const CHANGE_META = 'mt-[5px] flex flex-wrap gap-x-3 gap-y-1 text-[10.5px] text-[color:var(--ink-500)]';
const CHANGE_IMPACT =
  'mt-[5px] flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium text-[color:var(--ink-700)]';
const CHANGE_ACTIONS = 'mt-2 flex flex-wrap gap-[6px]';
const CHANGE_NOTE =
  'min-h-[68px] w-full resize-y rounded-[8px]! px-[10px] py-[8px]! text-[12px]! leading-[1.6]';
const CHANGE_FIELD = 'flex flex-col gap-[4px]';
const CHANGE_FIELD_LABEL = 'text-[10px] font-medium text-[color:var(--ink-500)]';
const CHANGE_SELECT = 'h-[34px]! rounded-[8px]! pl-[10px]! text-[12px]!';
const CHANGE_FORM = 'grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-[10px] pt-1';


function StatCard({
  icon: Icon,
  label,
  value,
  suffix,
  detail,
  tone = 'accent',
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
    <button className="metric items-start!" onClick={onClick}>
      <span className={`metric-icon mt-0.5 icon-${METRIC_TONE[tone] ?? 'success'}`}>
        <Icon size={16} />
      </span>
      <div>
        <span>{label}</span>
        <strong>
          {value}
          {suffix ? <span className="metric-unit">{suffix}</span> : null}
        </strong>
        {detail ? <em className="metric-note">{detail}</em> : null}
      </div>
    </button>
  );
}

const APPROVAL_KIND_LABEL: Record<string, string> = {
  requirement: '需求评审',
  reqChange: '需求变更',
  change: '项目变更',
  software: '版本评审'
};

/** 工作台待办分组：无内容默认折叠，标题始终显示真实数量 */
function WorkbenchGroup({
  index,
  id,
  title,
  count,
  emptyHint,
  action,
  children
}: {
  index: number;
  id?: string;
  title: string;
  count: number;
  emptyHint: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? count > 0;
  return (
    <section className="panel overflow-hidden p-0" id={id}>
      <div className="flex w-full items-center gap-2.5 px-5 py-3.5 hover:bg-[var(--surface-soft)] max-[761px]:px-[15px] max-[761px]:py-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-0 bg-transparent text-left"
          aria-expanded={expanded}
          onClick={() => setOpen(!expanded)}
        >
          <span className="inline-flex h-5 w-5 flex-none items-center justify-center rounded-full border border-solid border-[var(--line)] bg-[var(--surface-soft)] text-[11px] font-semibold text-[var(--ink-500)]">
            {index}
          </span>
          <span className="text-sm font-semibold text-[var(--ink-900)]">{title}</span>
        </button>
        {action}
        <button
          type="button"
          className="ml-auto flex cursor-pointer items-center gap-2 border-0 bg-transparent"
          aria-expanded={expanded}
          aria-label={expanded ? `收起${title}` : `展开${title}`}
          onClick={() => setOpen(!expanded)}
        >
          <span
            className={`min-w-[22px] rounded-full px-[7px] py-px text-center text-xs font-semibold ${
              count > 0
                ? 'bg-[var(--accent-50)] text-[var(--accent-700)]'
                : 'bg-[var(--surface-soft)] text-[var(--ink-400)]'
            }`}
          >
            {count}
          </span>
          <ChevronDown
            size={15}
            className={`flex-none text-[var(--ink-400)] transition-transform duration-[var(--hover-dur)] ${
              expanded ? 'rotate-180' : ''
            }`}
          />
        </button>
      </div>
      {expanded ? (
        <div className="border-x-0 border-b-0 border-t border-solid border-[var(--line)]">
          {count > 0 ? children : <p className="m-0 px-5 py-4 text-xs text-[var(--ink-400)]">{emptyHint}</p>}
        </div>
      ) : null}
    </section>
  );
}

function WorkbenchIssueRow({
  issue,
  flag,
  onOpen
}: {
  issue: Issue;
  flag?: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" className={WB_ROW} onClick={onOpen}>
      <PriorityBadge priority={issue.severity} />
      <div className={WB_MAIN}>
        <strong className={WB_MAIN_STRONG}>{issue.title}</strong>
        <span className={WB_MAIN_SPAN}>
          {issue.code} · {issue.projectName || '未关联项目'} · {issue.owner} · {issue.statusMeta.label}
        </span>
      </div>
      <em className={`${WB_FLAG} ${flag === '已逾期' ? 'text-[var(--danger-600)]' : ''}`}>
        {flag ?? (issue.daysLeft !== null ? `剩 ${issue.daysLeft} 天` : '')}
      </em>
      <ChevronRight size={15} className={WB_CHEVRON} />
    </button>
  );
}

function WorkbenchTaskRow({ task, onOpen }: { task: MyTaskBrief; onOpen: () => void }) {
  return (
    <button type="button" className={WB_ROW} onClick={onOpen}>
      <PriorityBadge priority={task.priority} />
      <div className={WB_MAIN}>
        <strong className={WB_MAIN_STRONG}>{task.title}</strong>
        <span className={WB_MAIN_SPAN}>
          {task.projectName || '未关联项目'} · {TASK_STATUS_META[task.status]?.label ?? '待开始'} · 进度{' '}
          {task.progress}%
        </span>
      </div>
      <em className={`${WB_FLAG} text-[var(--danger-600)]`}>
        {task.dueDate ? `应于 ${formatDate(task.dueDate)}` : '已逾期'}
      </em>
      <ChevronRight size={15} className={WB_CHEVRON} />
    </button>
  );
}

type TaskTabKey = 'week' | 'month' | 'all';

const TASK_TAB_STORAGE_KEY = 'pms.dashboard.taskTab';
const TASK_TABS: { key: TaskTabKey; label: string }[] = [
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'all', label: '全部' }
];
const TASK_TAB_EMPTY: Record<TaskTabKey, { title: string; description: string }> = {
  week: {
    title: '本周没有待完成的任务',
    description: '截止日期落在本周一至周日的未完成任务会出现在这里。'
  },
  month: {
    title: '本月没有待完成的任务',
    description: '截止日期落在自然月内（含本周）的未完成任务会出现在这里。'
  },
  all: {
    title: '没有未完成的任务',
    description: '你负责的未完成叶子任务会按截止日期排在这里，无截止日期的排在最后。'
  }
};

function readTaskTab(): TaskTabKey {
  try {
    const saved = sessionStorage.getItem(TASK_TAB_STORAGE_KEY);
    if (saved === 'week' || saved === 'month' || saved === 'all') return saved;
  } catch {
    /* 隐私模式等场景读不到 sessionStorage 时使用默认值 */
  }
  return 'week';
}

function MyTasksPanel({
  tabs,
  overdue,
  onOpen
}: {
  tabs: NonNullable<OverviewData['mine']>['taskTabs'];
  overdue: number;
  onOpen: (task: MyTaskBrief) => void;
}) {
  // tab 状态存 sessionStorage，重渲染 / 页面刷新都不回跳默认值
  const [tab, setTab] = useState<TaskTabKey>(readTaskTab);
  const current = tabs[tab];
  const empty = TASK_TAB_EMPTY[tab];

  const switchTab = (next: TaskTabKey) => {
    setTab(next);
    try {
      sessionStorage.setItem(TASK_TAB_STORAGE_KEY, next);
    } catch {
      /* 存不下时只保留本次组件状态 */
    }
  };

  return (
    <section className="panel">
      <PanelHead
        title="我的任务"
        description="只列出未完成的叶子任务，按截止日期排序"
        link={{ to: '/projects', label: '项目看板' }}
      />
      <Tabs
        variant="panel"
        ariaLabel="我的任务时间范围"
        items={TASK_TABS.map((item) => ({ ...item, count: tabs[item.key].count }))}
        value={tab}
        onChange={switchTab}
      />
      {current.items.length > 0 ? (
        <div className="panel-list flex flex-col pt-[5px]" role="tabpanel">
          {current.items.map((task) => (
            <button
              key={task.id}
              className={`${LIST_HOVER} flex w-full cursor-pointer flex-col gap-2 border-0 bg-transparent px-[22px] py-3.5 text-left max-[761px]:px-[17px] max-[761px]:py-[13px]`}
              onClick={() => onOpen(task)}
            >
              <div className="flex min-w-0 items-center gap-2 [&>.priority-tag]:flex-none [&>.badge]:flex-none max-[481px]:flex-wrap max-[481px]:gap-y-1 max-[481px]:[&>*:not(strong)]:order-2 max-[481px]:[&>strong]:order-1 max-[481px]:[&>strong]:basis-full">
                <PriorityBadge priority={task.priority} />
                <strong className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-[var(--ink-900)]" title={task.title}>
                  {task.title}
                </strong>
                {task.isOverdue ? <Badge tone="danger">逾期</Badge> : null}
                {task.blocked ? <Badge tone="warning">阻塞</Badge> : null}
                <Badge tone={TASK_STATUS_META[task.status]?.tone ?? 'neutral'}>
                  {TASK_STATUS_META[task.status]?.label ?? '待开始'}
                </Badge>
              </div>
              <div className="flex min-w-0 items-center gap-2.5 text-[9.5px] text-[var(--ink-400)]">
                <span className="min-w-0 flex-1 truncate">{task.projectName || '未关联项目'}</span>
                <span className="flex-none whitespace-nowrap">
                  {task.dueDate ? `应于 ${formatDate(task.dueDate)}` : '未设置截止'}
                </span>
              </div>
              <ProgressBar value={task.progress} tone={task.blocked ? 'danger' : 'info'} height={5} />
            </button>
          ))}
        </div>
      ) : (
        <EmptyState compact icon={CheckCircle2} title={empty.title} description={empty.description} />
      )}
      {overdue > 0 ? (
        <div
          className={`${PANEL_FOOTER} flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[9.5px] text-[var(--ink-400)] max-[481px]:flex-col max-[481px]:items-start`}
        >
          <span className="text-danger">已逾期 {overdue} 条</span>
          <span>逾期任务单独计数，不计入本周 / 本月</span>
        </div>
      ) : null}
    </section>
  );
}

/** 左栏放个人事务，右栏放项目 / 评审 / 日报，避免自动均分把新块挤到不相关的位置 */
const LEFT_SECTIONS = ['mytasks'];
const RIGHT_SECTIONS = ['project', 'requirement', 'risk', 'report'];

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

  push('open', ListTodo, '我的未完成任务', my?.openTasks ?? 0, '项',
    my && my.overdueTasks > 0
      ? `${my.overdueTasks} 项已逾期 · ${my.blockedTasks} 项阻塞`
      : data.canViewAllProjects === false
        ? '你负责或参与的项目按期推进'
        : `本周新增 ${stats.weeklyCheckins} 条进度点检`,
    my?.overdueTasks ? 'red' : 'accent', '/projects');
  push('review', Inbox, '待我评审需求', my?.requirementReviews ?? 0, '项',
    `全局 ${stats.reviewingRequirements} 项评审中 · ${stats.approvedRequirements} 项待立项`, 'gold', '/requirements');
  push('version', Cpu, '待我评审版本', reviewVersions, '个',
    '试流、安装与发布链上的节点等你提交结论', 'accent', '/software');
  push('verify', ClipboardCheck, '待回归验证', my?.pendingVerification ?? 0, '项',
    my?.bugs ? `${my.bugs} 个缺陷指派给你` : `已给出解决说明的 ${stats.resolvedIssues} 项等你确认`,
    my?.pendingVerification ? 'blue' : 'accent', '/issues');
  return cards;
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
  const { actor: sessionActor, can, identity } = useSession();
  const navigate = useNavigate();
  const [requirementModalOpen, setRequirementModalOpen] = useState(false);
  const [steps, setSteps] = useState<RequirementFlowStep[]>([]);
  const [flowModalOpen, setFlowModalOpen] = useState(false);
  const [pendingContent, setPendingContent] = useState<(Partial<RequirementInput> & { clearDoc?: boolean }) | null>(null);
  const [issueList, setIssueList] = useState<Issue[]>([]);
  const [alertList, setAlertList] = useState<Alert[]>([]);
  const [alertHandling, setAlertHandling] = useState<{ alert: Alert; action: AlertHandleAction } | null>(null);
  const [alertNote, setAlertNote] = useState('');
  const [alertBusy, setAlertBusy] = useState(false);
  const [tempTaskList, setTempTaskList] = useState<TempTask[]>([]);
  const [baselineList, setBaselineList] = useState<BaselineChange[]>([]);
  const [changeDialog, setChangeDialog] = useState<ChangeDialogState | null>(null);
  const [changeNote, setChangeNote] = useState('');
  const [changeBusy, setChangeBusy] = useState(false);
  const [baselineCreateOpen, setBaselineCreateOpen] = useState(false);
  const [baselineForm, setBaselineForm] = useState({ projectId: '', reason: '', bacAfter: '' });
  const { toast } = useToast();

  // 工作台待办需要完整 Issue 列表，overview 只下发高亮前 4 条
  useEffect(() => {
    let alive = true;
    api
      .getIssues()
      .then((res) => {
        if (alive) setIssueList(res.issues);
      })
      .catch(() => {
        if (alive) setIssueList([]);
      });
    return () => {
      alive = false;
    };
  }, [identity]);

  // 预警组：只取当前用户可见范围内的待处理预警
  useEffect(() => {
    let alive = true;
    api
      .getAlerts({ status: 'open' })
      .then((res) => {
        if (alive) setAlertList(res.alerts);
      })
      .catch(() => {
        if (alive) setAlertList([]);
      });
    return () => {
      alive = false;
    };
  }, [identity]);

  // 审批组：临时任务与基线变更只取待处理，权限与项目可见性由接口过滤
  useEffect(() => {
    let alive = true;
    Promise.all([api.getTempTasks({ status: 'pending' }), api.getBaselineChanges({ status: 'pending' })])
      .then(([tempRes, baselineRes]) => {
        if (!alive) return;
        setTempTaskList(tempRes.tempTasks);
        setBaselineList(baselineRes.changes);
      })
      .catch(() => {
        if (!alive) return;
        setTempTaskList([]);
        setBaselineList([]);
      });
    return () => {
      alive = false;
    };
  }, [identity]);

  const openAlerts = alertList.filter((alert) => alert.status === 'open' && alert.active !== 0);

  /** 与写接口一致：项目预警需要任务维护权限，成员预警只有本人能处理。 */
  const canHandleAlert = (alert: Alert) => {
    if (alert.projectId) return can('project:task');
    if (alert.targetType === 'member') return Boolean(sessionActor) && alert.memberName === sessionActor?.name;
    return false;
  };

  const handleAlertAction = async () => {
    if (!alertHandling) return;
    setAlertBusy(true);
    try {
      await api.handleAlert(alertHandling.alert.id, {
        action: alertHandling.action,
        note: alertNote.trim()
      });
      toast(`已标记为「${ALERT_ACTION_META[alertHandling.action].label}」`);
      setAlertList((prev) => prev.filter((item) => item.id !== alertHandling.alert.id));
      setAlertHandling(null);
      setAlertNote('');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setAlertBusy(false);
    }
  };

  const runAlertEvaluation = async () => {
    setAlertBusy(true);
    try {
      const result = await api.runAlerts();
      toast(
        `预警评估完成：新建 ${result.created} 条，刷新 ${result.updated} 条，通知 ${result.notified} 条，升级 ${result.escalated} 条，消除 ${result.resolved ?? 0} 条`
      );
      const res = await api.getAlerts({ status: 'open' });
      setAlertList(res.alerts);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setAlertBusy(false);
    }
  };

  // 审批组口径：临时任务与基线变更都需要变更审批权限；自己发起的基线变更不进入待我审批
  const canDecideChange = can('project:change:decide');
  const actionableTempTasks = canDecideChange
    ? tempTaskList.filter((row) => row.status === 'pending')
    : [];
  const actionableBaselineChanges = canDecideChange
    ? baselineList.filter(
        (row) => row.status === 'pending' && row.applicant !== (sessionActor?.name || '')
      )
    : [];
  const pendingChangeCount = actionableTempTasks.length + actionableBaselineChanges.length;

  const submitChangeDecision = async () => {
    if (!changeDialog) return;
    const note = changeNote.trim();
    if (changeDialog.result === 'rejected' && !note) {
      toast('驳回需要填写原因', 'error');
      return;
    }
    setChangeBusy(true);
    try {
      if (changeDialog.kind === 'temp') {
        await api.decideTempTask(changeDialog.row.id, { result: changeDialog.result, note });
        toast(
          changeDialog.result === 'approved'
            ? '临时任务已通过，进入 WBS 并追加基线'
            : '临时任务已驳回，归入计划外工作'
        );
        setTempTaskList((prev) => prev.filter((row) => row.id !== changeDialog.row.id));
      } else {
        await api.decideBaselineChange(changeDialog.row.id, { result: changeDialog.result, note });
        toast(
          changeDialog.result === 'approved'
            ? '基线变更已通过，BAC 已更新'
            : '基线变更已驳回，偏差继续体现在 EAC / CPI'
        );
        setBaselineList((prev) => prev.filter((row) => row.id !== changeDialog.row.id));
      }
      setChangeDialog(null);
      setChangeNote('');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setChangeBusy(false);
    }
  };

  const submitBaselineCreate = async () => {
    const projectId = Number(baselineForm.projectId);
    const bacAfter = Number(baselineForm.bacAfter);
    if (!projectId) {
      toast('请选择项目', 'error');
      return;
    }
    if (!baselineForm.reason.trim()) {
      toast('请填写变更原因', 'error');
      return;
    }
    if (!Number.isFinite(bacAfter) || bacAfter < 0) {
      toast('请填写变更后 BAC', 'error');
      return;
    }
    setChangeBusy(true);
    try {
      await api.createBaselineChange({ projectId, reason: baselineForm.reason.trim(), bacAfter });
      toast('基线变更申请已提交，等待审批');
      setBaselineCreateOpen(false);
      setBaselineForm({ projectId: '', reason: '', bacAfter: '' });
      const res = await api.getBaselineChanges({ status: 'pending' });
      setBaselineList(res.changes);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setChangeBusy(false);
    }
  };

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
          {can('daily:write') ? (
            <button className="btn btn-secondary" onClick={() => navigate('/daily-reports')}>
              <CalendarClock size={15} />
              今日日报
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
    currentDayReport,
    mine,
    myStats,
    approvals
  } = data;
  const maxTrend = Math.max(1, ...data.trend.map((day) => day.count));
  const canWriteReport = can('daily:write');

  // 工作台待办：只用已有接口能支撑的口径，缺数据源的分组不渲染
  const myName = actor?.name || '';
  const severityRank: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
  const activeIssues = issueList.filter(
    (issue) => issue.status === 'open' || issue.status === 'in_progress'
  );
  const overdueIssues = activeIssues.filter((issue) => issue.owner === myName && issue.isOverdue);
  const overdueTasks = mine?.overdueTasks ?? (mine?.tasks ?? []).filter((task) => task.isOverdue);
  const assignedIssues = activeIssues
    .filter((issue) => issue.owner === myName && issue.status === 'open' && !issue.isOverdue)
    .sort((a, b) => (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9));
  const verifyIssues = issueList.filter(
    (issue) => issue.status === 'resolved' && issue.reporter === myName
  );
  const approvalRows = (approvals?.items ?? []).filter((item) => item.mine);
  const submittedRequirements = mine?.myRequirements ?? [];
  const submittedVersions = mine?.myVersions ?? [];
  const overdueCount = overdueIssues.length + overdueTasks.length;
  const approvalCount = approvals?.mine ?? 0;
  const pendingTodoCount =
    overdueCount + approvalCount + pendingChangeCount + assignedIssues.length + verifyIssues.length;

  const sections: Record<string, () => React.ReactNode> = {
    requirement: () => (
      <section className="panel" key="requirement">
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
          <EmptyState compact icon={CheckCircle2} title="评审池已清空，团队节奏良好" />
        ) : (
          <div className="panel-list flex flex-col">
            {reviewQueue.map((requirement) => (
              <Link
                key={requirement.id}
                to={`/requirements/${requirement.id}`}
                className={`${LIST_HOVER} flex items-center gap-5 px-[22px] py-[15px] no-underline max-[761px]:px-[17px] max-[761px]:py-[13px]`}
              >
                <div className="min-w-0 flex-1">
                  <div className="mb-[5px] flex flex-wrap items-center gap-[7px] text-[9.5px] text-[var(--ink-400)]">
                    <PriorityBadge priority={requirement.priority} />
                    <span>{requirement.code}</span>
                    <span className="h-0.5 w-0.5 rounded-full bg-[var(--ink-300)]" />
                    <span>{requirement.source}</span>
                    <span className="h-0.5 w-0.5 rounded-full bg-[var(--ink-300)]" />
                    <span>{timeAgo(requirement.createdAt)}</span>
                  </div>
                  <h3 className="mb-1 text-[13px] font-semibold text-[var(--ink-900)]">{requirement.title}</h3>
                  <p className="max-w-[560px] overflow-hidden text-[10.5px] leading-[1.55] text-[var(--ink-400)] truncate">
                    {requirement.description}
                  </p>
                </div>
                <div className="flex flex-none items-center gap-2 text-[10.5px] text-[var(--ink-500)] max-[761px]:hidden">
                  <Avatar name={requirement.proposer} size={26} />
                  <span>{requirement.proposer}</span>
                  <span className="link-button">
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
      <section className="panel max-[1081px]:col-span-2 max-[761px]:col-span-1" key="project">
        <PanelHead
          title="项目进展"
          description={
            data.canViewAllProjects === false
              ? '当前仅展示你负责或承担任务的项目'
              : '按交付节奏查看在途项目的真实进度'
          }
          link={{ to: '/projects', label: '全部项目' }}
        />
        <div className="panel-list flex flex-col">
          {projects.length === 0 ? (
            <EmptyState
              compact
              icon={Inbox}
              title={data.canViewAllProjects === false ? '你还没有负责或参与的项目' : '还没有进行中的项目'}
            />
          ) : (
            projects.map((project) => (
              <button
                key={project.id}
                className={`${LIST_HOVER} group grid w-full grid-cols-[minmax(0,1fr)_160px_18px] items-center gap-[22px] border-0 bg-transparent px-[22px] py-[15px] text-left max-[1461px]:grid-cols-[minmax(0,1fr)] max-[1461px]:gap-3 max-[761px]:px-[17px]`}
                onClick={() => navigate(`/projects/${project.id}`)}
              >
                <div>
                  <div className="mb-[5px] flex flex-wrap items-center gap-1.5">
                    <span className="max-w-full flex-none overflow-hidden text-ellipsis whitespace-nowrap font-[family-name:var(--font-display)] text-[9.5px] font-semibold tracking-[0.035em] text-[var(--ink-400)]">
                      {project.code}
                    </span>
                    <PriorityBadge priority={project.priority} />
                    {project.health.key !== 'delayed' ? <HealthBadge health={project.health} /> : null}
                    {project.myRole ? <Badge tone="neutral">{project.myRole}</Badge> : null}
                  </div>
                  <h3 className="mb-[7px] text-[13px] font-semibold tracking-[-0.01em] text-[var(--ink-900)]">{project.name}</h3>
                  <div className="flex flex-wrap items-center gap-[11px] text-[10.5px] text-[var(--ink-500)]">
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
                <div className="min-w-0">
                  <div className="mb-[7px] flex items-baseline justify-between gap-2">
                    <strong className="font-[family-name:var(--font-display)] text-[14px] font-[650] text-[var(--ink-900)]">
                      {project.progress}%
                    </strong>
                    <span className="text-[9.5px] text-[var(--ink-400)]">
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
                  <div className="mt-[7px] flex items-center gap-1 text-[9.5px] text-[var(--ink-400)]">
                    <Timer size={11} />
                    {project.daysLeft === null
                      ? '未设置截止'
                      : project.daysLeft < 0
                        ? `已逾期 ${Math.abs(project.daysLeft)} 天`
                        : `剩余 ${project.daysLeft} 天`}
                  </div>
                </div>
                <ChevronRight
                  size={16}
                  className="text-[var(--ink-300)] transition-[transform,color] group-hover:translate-x-0.5 group-hover:text-[var(--accent-600)] max-[1461px]:hidden"
                />
              </button>
            ))
          )}
        </div>
        {dueSoon.length > 0 && (
          <div className={`${PANEL_FOOTER} flex flex-wrap items-center gap-x-[18px] gap-y-2.5`}>
            <span className="inline-flex flex-none items-center gap-[5px] text-[10px] font-semibold text-[var(--ink-500)]">
              <CalendarClock size={13} /> 临期任务
            </span>
            <div className="flex min-w-0 items-center gap-2.5 overflow-hidden max-[761px]:w-full max-[761px]:flex-col max-[761px]:items-stretch">
              {dueSoon.slice(0, 3).map((task) => (
                <button
                  key={task.id}
                  onClick={() => navigate(`/projects/${task.projectId}`)}
                  className="flex min-w-0 max-w-[250px] items-center gap-[7px] rounded-md border border-solid border-[var(--line)] bg-[var(--surface)] px-2 py-[5px] text-[9.5px] text-[var(--ink-600)] hover:border-[var(--accent-200)] hover:text-[var(--accent-700)] max-[761px]:max-w-none"
                >
                  <span className="truncate">{task.title}</span>
                  <em className="flex-none not-italic text-[var(--ink-400)]">{formatDate(task.dueDate)}</em>
                </button>
              ))}
            </div>
          </div>
        )}
      </section>
    ),

    mytasks: () =>
      mine ? (
        <MyTasksPanel
          key="mytasks"
          tabs={mine.taskTabs}
          overdue={myStats?.overdueTasks ?? 0}
          onOpen={(task) => navigate(`/projects/${task.projectId}`)}
        />
      ) : null,

    risk: () => (
      <section className="panel max-[1081px]:col-span-2 max-[761px]:col-span-1" key="risk">
        <PanelHead
          title="风险与问题"
          description="未关闭的 Issue 按严重程度排列"
          link={{ to: '/issues', label: 'Issue 管理' }}
        />
        {data.issues.length === 0 ? (
          <EmptyState compact icon={CheckCircle2} title="没有未关闭的 Issue，交付节奏平稳" />
        ) : (
          <div className="panel-list flex flex-col pb-[6px]">
            {data.issues.map((issue) => (
              <button
                key={issue.id}
                className={`${LIST_HOVER} flex w-full items-start gap-[9px] border-0 bg-transparent px-[22px] py-3 text-left max-[761px]:px-[17px] max-[761px]:py-[13px]`}
                onClick={() => navigate(`/issues/${issue.id}`)}
              >
                <PriorityBadge priority={issue.severity} />
                <div className="min-w-0 flex-1">
                  <strong className="block truncate text-xs font-semibold text-[var(--ink-800)]">{issue.title}</strong>
                  <span className="mt-[3px] block text-[9.5px] text-[var(--ink-400)]">
                    {issue.projectName || '未关联项目'} · {issue.owner} · {issue.statusMeta.label}
                  </span>
                </div>
                {issue.isOverdue ? (
                  <em className="mt-0.5 flex-none text-[9px] font-semibold not-italic text-[var(--danger-600)]">已逾期</em>
                ) : (
                  <em className="mt-0.5 flex-none text-[9px] not-italic text-[var(--ink-400)]">
                    {formatDate(issue.dueDate)}
                  </em>
                )}
              </button>
            ))}
          </div>
        )}
        <div
          className={`${PANEL_FOOTER} flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[9.5px] text-[var(--ink-400)] max-[481px]:flex-col max-[481px]:items-start`}
        >
          <span>
            {stats.criticalIssues > 0 ? `${stats.criticalIssues} 个 P0 需要立刻处理` : '暂无 P0 紧急问题'}
          </span>
          <span>{stats.activeIssues} 个未关闭</span>
        </div>
      </section>
    ),

    report: () => (
      <section className="panel max-[1081px]:col-span-2 max-[761px]:col-span-1" key="report">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">今日日报</h2>
            <p>
              {currentDayReport
                ? `${formatDate(currentDayReport.reportDate, true)} · ${currentDayReport.author}`
                : `${todayLabel()} · 尚未创建`}
            </p>
          </div>
          {currentDayReport ? (
            <ReportStatusBadge status={currentDayReport.status} />
          ) : (
            <Badge tone="neutral">未创建</Badge>
          )}
        </div>
        <div className="px-[22px] pb-5 max-[761px]:px-[17px]">
          {currentDayReport ? (
            <>
              <h3 className="text-[13.5px] font-[650] leading-[1.45] tracking-[-0.01em] text-[var(--ink-900)]">
                {formatDate(currentDayReport.reportDate, true)} · {currentDayReport.author}的日报
                {currentDayReport.late && (
                  <span className="inline-flex items-center gap-[4px] whitespace-nowrap rounded-[999px] bg-[rgba(190,88,60,0.1)] px-[7px] py-[1px] text-[9px] font-[650] tracking-[0.02em] text-[color:var(--danger-600,#b64b32)]">
                    迟报
                  </span>
                )}
              </h3>
              <p className="mt-1.5 line-clamp-3 text-[11px] leading-[1.7] text-[var(--ink-500)]">
                {currentDayReport.summary}
              </p>
              <div className="my-[15px] grid grid-cols-3 border-x-0 border-y border-solid border-[var(--line)] py-3 [&>div+div]:border-l [&>div+div]:border-[var(--line)] [&>div+div]:pl-3.5 max-[481px]:[&>div+div]:pl-[9px]">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <strong className="font-[family-name:var(--font-display)] text-[17px] font-[650] tracking-[-0.03em] text-[var(--ink-950)] max-[481px]:text-[15px]">
                    {currentDayReport.itemCount}
                  </strong>
                  <span className="text-[9.5px] text-[var(--ink-400)]">任务进展</span>
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <strong className="font-[family-name:var(--font-display)] text-[17px] font-[650] tracking-[-0.03em] text-[var(--ink-950)] max-[481px]:text-[15px]">
                    {currentDayReport.completedCount}
                  </strong>
                  <span className="text-[9.5px] text-[var(--ink-400)]">完成项</span>
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <strong className="font-[family-name:var(--font-display)] text-[17px] font-[650] tracking-[-0.03em] text-[var(--ink-950)] max-[481px]:text-[15px]">
                    {currentDayReport.averageProgress || 0}%
                  </strong>
                  <span className="text-[9.5px] text-[var(--ink-400)]">平均进度</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    navigate(
                      currentDayReport.status === 'draft'
                        ? `/daily-reports/${currentDayReport.id}/edit`
                        : `/daily-reports/${currentDayReport.id}`
                    )
                  }
                >
                  {currentDayReport.status === 'draft' ? '继续完善' : '查看日报'}
                  <ArrowRight size={13} />
                </button>
                <Link to="/daily-reports" className="link-button">
                  日报中心 <ArrowUpRight size={12} />
                </Link>
              </div>
            </>
          ) : (
            <>
              <h3 className="text-[13.5px] font-[650] leading-[1.45] tracking-[-0.01em] text-[var(--ink-900)]">
                {canWriteReport ? '今天的项目进展，还差一份日报' : '今天还没有新的日报'}
              </h3>
              <p className="mt-1.5 line-clamp-3 text-[11px] leading-[1.7] text-[var(--ink-500)]">
                {canWriteReport
                  ? '自动带入今日任务进展、完成情况与风险，提交后直接写回项目进度。'
                  : '日报由项目负责人与任务负责人撰写，可以在日报中心查看团队今天的工作进展。'}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                {canWriteReport ? (
                  <button className="btn btn-primary btn-sm" onClick={() => navigate('/daily-reports/new')}>
                    写今日日报 <ArrowRight size={13} />
                  </button>
                ) : (
                  <Link to="/daily-reports" className="link-button">
                    日报中心 <ArrowUpRight size={13} />
                  </Link>
                )}
              </div>
            </>
          )}
        </div>
      </section>
    )
  };

  const leftKeys = LEFT_SECTIONS.filter((key) => sections[key]);
  const rightKeys = RIGHT_SECTIONS.filter((key) => sections[key]);

  const statsCards = buildStatCards(data, navigate);

  return (
    <div className="page">
      {header(
        pendingTodoCount > 0
          ? `以「${actor?.roleLabel || '成员'}」身份进入，${pendingTodoCount} 项待办按「需要我做什么」排在这里。`
          : `以「${actor?.roleLabel || '成员'}」身份进入，待办已清空。`
      )}

      <div className="metric-row mb-5!">{statsCards}</div>

      <div className="mb-5 flex flex-col gap-2.5 max-[761px]:gap-2" aria-label="我的待办">
        {pendingTodoCount === 0 && (
          <div className="panel flex items-center gap-3 px-5 py-4 max-[761px]:flex-wrap max-[761px]:px-[15px] max-[761px]:py-3.5">
            <CheckCircle2 size={18} className="flex-none text-[var(--accent-600)]" />
            <div className="min-w-0">
              <strong className="block text-sm text-[var(--ink-900)]">待办已清空</strong>
              <p className="m-0 mt-0.5 text-xs text-[var(--ink-500)]">
                已超时、待审批、分派给你和待验证的条目都已处理完。
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm ml-auto flex-none max-[761px]:ml-0"
              onClick={() =>
                document.getElementById('wb-submitted')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
            >
              查看我提交的
            </button>
          </div>
        )}

        <WorkbenchGroup
          index={1}
          title="已超时 / 即将超时"
          count={overdueCount}
          emptyHint="没有超时的任务或 Issue。"
        >
          {overdueIssues.map((issue) => (
            <WorkbenchIssueRow
              key={`overdue-${issue.id}`}
              issue={issue}
              flag="已逾期"
              onOpen={() => navigate(`/issues/${issue.id}`)}
            />
          ))}
          {overdueTasks.map((task) => (
            <WorkbenchTaskRow
              key={`overdue-task-${task.id}`}
              task={task}
              onOpen={() => navigate(`/projects/${task.projectId}`)}
            />
          ))}
        </WorkbenchGroup>

        <WorkbenchGroup
          index={2}
          title="待我审批"
          count={approvalCount + pendingChangeCount}
          emptyHint="没有等待你审批的申请。"
          action={
            can('project:change') ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm h-7! px-2! text-[11px]!"
                onClick={() => setBaselineCreateOpen(true)}
                disabled={changeBusy}
              >
                <Plus size={12} />
                发起基线变更
              </button>
            ) : undefined
          }
        >
          {approvalRows.map((item) => (
            <button key={item.id} type="button" className={WB_ROW} onClick={() => navigate(item.link)}>
              <span className={WB_KIND}>{APPROVAL_KIND_LABEL[item.kind] || '审批'}</span>
              <div className={WB_MAIN}>
                <strong className={WB_MAIN_STRONG}>{item.title}</strong>
                <span className={WB_MAIN_SPAN}>
                  {item.code} · {item.applicant} · 当前节点 {item.roleLabel} · 已等待 {item.waitingDays} 天
                </span>
              </div>
              <ChevronRight size={15} className={WB_CHEVRON} />
            </button>
          ))}
          {actionableTempTasks.map((row) => (
            <div className={CHANGE_ROW} key={`temp-task-${row.id}`}>
              <div className={CHANGE_TOP}>
                <span className={WB_KIND}>临时任务</span>
                <strong className={CHANGE_TITLE}>{row.title}</strong>
                <span className={`${ALERT_TAG_CLASS} ${ALERT_TAG_TONE.info}`}>
                  {row.projectCode} {row.projectName}
                </span>
                <span className="ml-auto text-[10px] text-[var(--ink-400)]">
                  提交于 {formatDateTime(row.appliedAt)}
                </span>
              </div>
              <div className={CHANGE_META}>
                <span>发起人 {row.assignee || '—'}</span>
                <span>估算 {row.estimateHours}h</span>
                <span>计划 {row.planDate ? formatDate(row.planDate) : '—'}</span>
                {row.waitingWorkdays ? <span>已等待 {row.waitingWorkdays} 个工作日</span> : null}
              </div>
              {row.reason ? <p className={ALERT_DETAIL}>申请原因：{row.reason}</p> : null}
              <div className={CHANGE_ACTIONS}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={changeBusy}
                  onClick={() => {
                    setChangeNote('');
                    setChangeDialog({ kind: 'temp', row, result: 'approved' });
                  }}
                >
                  <Check size={13} />
                  通过并追加基线
                </button>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={changeBusy}
                  onClick={() => {
                    setChangeNote('');
                    setChangeDialog({ kind: 'temp', row, result: 'rejected' });
                  }}
                >
                  <X size={13} />
                  驳回
                </button>
              </div>
            </div>
          ))}
          {actionableBaselineChanges.map((row) => {
            const delta = Number(row.bacAfter) - Number(row.bacBefore);
            return (
              <div className={CHANGE_ROW} key={`baseline-${row.id}`}>
                <div className={CHANGE_TOP}>
                  <span className={WB_KIND}>基线变更</span>
                  <strong className={CHANGE_TITLE}>{row.taskTitle || `${row.projectName} 项目基线`}</strong>
                  <span className={`${ALERT_TAG_CLASS} ${ALERT_TAG_TONE.info}`}>{row.projectCode}</span>
                  <span className={`${ALERT_TAG_CLASS} ${ALERT_TAG_TONE.neutral}`}>
                    {row.source === 'temp_task'
                      ? '临时任务追加'
                      : row.source === 'daily_report'
                        ? '日报剩余上调'
                        : '手工申请'}
                  </span>
                  <span className="ml-auto text-[10px] text-[var(--ink-400)]">
                    提交于 {formatDateTime(row.appliedAt)}
                  </span>
                </div>
                <div className={CHANGE_IMPACT}>
                  <span>
                    BAC {row.bacBefore}h → {row.bacAfter}h（{delta > 0 ? '+' : ''}
                    {Math.round(delta * 100) / 100}h）
                  </span>
                  <span>
                    剩余 {row.remainingBefore ?? '—'}h → {row.remainingAfter ?? '—'}h
                  </span>
                  <span>
                    完工 {row.finishBefore ? formatDate(row.finishBefore) : '—'} →{' '}
                    {row.finishAfter ? formatDate(row.finishAfter) : '—'}
                  </span>
                </div>
                <div className={CHANGE_META}>
                  <span>发起人 {row.applicant}</span>
                  {row.waitingWorkdays ? <span>已等待 {row.waitingWorkdays} 个工作日</span> : null}
                </div>
                <p className={ALERT_DETAIL}>变更原因：{row.reason}</p>
                <div className={CHANGE_ACTIONS}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={changeBusy}
                    onClick={() => {
                      setChangeNote('');
                      setChangeDialog({ kind: 'baseline', row, result: 'approved' });
                    }}
                  >
                    <Check size={13} />
                    通过并更新 BAC
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={changeBusy}
                    onClick={() => {
                      setChangeNote('');
                      setChangeDialog({ kind: 'baseline', row, result: 'rejected' });
                    }}
                  >
                    <RotateCcw size={13} />
                    驳回
                  </button>
                </div>
              </div>
            );
          })}
        </WorkbenchGroup>

        <WorkbenchGroup
          index={3}
          title="分派给我"
          count={assignedIssues.length}
          emptyHint="没有新分派给你的 Issue。"
        >
          {assignedIssues.map((issue) => (
            <WorkbenchIssueRow
              key={`assigned-${issue.id}`}
              issue={issue}
              onOpen={() => navigate(`/issues/${issue.id}`)}
            />
          ))}
        </WorkbenchGroup>

        <WorkbenchGroup
          index={4}
          title="待我验证 / 确认"
          count={verifyIssues.length}
          emptyHint="没有等待你验证或确认的 Issue。"
        >
          {verifyIssues.map((issue) => (
            <WorkbenchIssueRow
              key={`verify-${issue.id}`}
              issue={issue}
              flag="待验证"
              onOpen={() => navigate(`/issues/${issue.id}`)}
            />
          ))}
        </WorkbenchGroup>

        <WorkbenchGroup
          index={5}
          title="预警"
          count={openAlerts.length}
          emptyHint="当前没有待处理的预警。"
          action={
            can('system:audit') ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm h-7! px-2! text-[11px]!"
                onClick={() => void runAlertEvaluation()}
                disabled={alertBusy}
              >
                <Zap size={12} />
                重新评估
              </button>
            ) : undefined
          }
        >
          {openAlerts.map((alert) => (
            <div className={ALERT_ROW} key={`alert-${alert.id}`}>
              <div className={ALERT_TOP}>
                <span
                  className={`${ALERT_LEVEL_CLASS} ${
                    alert.level === 'red'
                      ? 'bg-[var(--danger-50)] text-[color:var(--danger-700)]'
                      : 'bg-[var(--warning-50)] text-[color:var(--warning-700)]'
                  }`}
                >
                  {alert.level === 'red' ? '红色' : '黄色'}
                </span>
                {alert.escalatedAt ? (
                  <span className={`${ALERT_TAG_CLASS} ${ALERT_TAG_TONE.danger}`}>升级</span>
                ) : null}
                <strong className={ALERT_TITLE}>{alert.ruleLabel}</strong>
                {alert.targetType === 'task' ? (
                  <span className={`${ALERT_TAG_CLASS} ${ALERT_TAG_TONE.neutral}`}>任务 · {alert.taskTitle}</span>
                ) : alert.targetType === 'member' ? (
                  <span className={`${ALERT_TAG_CLASS} ${ALERT_TAG_TONE.neutral}`}>成员 · {alert.memberName}</span>
                ) : null}
                {alert.projectId ? (
                  <span className={`${ALERT_TAG_CLASS} ${ALERT_TAG_TONE.info}`}>
                    {alert.projectCode} {alert.projectName}
                  </span>
                ) : null}
                <span className="ml-auto text-[10px] text-[var(--ink-400)]">
                  触发于 {formatDateTime(alert.firstAt)}
                </span>
              </div>
              <p className={ALERT_DETAIL}>{alert.detail}</p>
              {alert.waitingWorkdays > 0 ? (
                <div className={ALERT_META}>已持续 {alert.waitingWorkdays} 个工作日</div>
              ) : null}
              {canHandleAlert(alert) ? (
                <div className={ALERT_ACTIONS}>
                  {(['handled', 'accepted', 'false_positive'] as AlertHandleAction[]).map((action) => (
                    <button
                      key={action}
                      type="button"
                      className={`btn btn-sm ${action === 'handled' ? 'btn-primary' : 'btn-ghost'}`}
                      disabled={alertBusy}
                      onClick={() => {
                        setAlertNote('');
                        setAlertHandling({ alert, action });
                      }}
                    >
                      {ALERT_ACTION_META[action].label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </WorkbenchGroup>

        <WorkbenchGroup
          index={6}
          id="wb-submitted"
          title="我提交的"
          count={submittedRequirements.length + submittedVersions.length}
          emptyHint="暂无你提交的需求或版本。"
        >
          {submittedRequirements.map((item) => {
            const meta = REQUIREMENT_STATUS_META[item.status];
            return (
              <button
                key={`submitted-req-${item.id}`}
                type="button"
                className={WB_ROW}
                onClick={() => navigate(item.link)}
              >
                <span className={WB_KIND}>需求</span>
                <div className={WB_MAIN}>
                  <strong className={WB_MAIN_STRONG}>{item.title}</strong>
                  <span className={WB_MAIN_SPAN}>
                    {item.code} · {item.projectName || '未立项'}
                    {item.currentNodeLabel ? ` · 当前在 ${item.currentNodeLabel}` : ''}
                  </span>
                </div>
                <Badge tone={meta?.tone || 'neutral'}>{item.statusLabel || meta?.label}</Badge>
                <ChevronRight size={15} className={WB_CHEVRON} />
              </button>
            );
          })}
          {submittedVersions.map((item) => {
            const meta = SOFTWARE_VERSION_STATUS_META[item.status];
            return (
              <button
                key={`submitted-version-${item.id}`}
                type="button"
                className={WB_ROW}
                onClick={() => navigate(item.link)}
              >
                <span className={WB_KIND}>版本</span>
                <div className={WB_MAIN}>
                  <strong className={WB_MAIN_STRONG}>
                    {item.softwareName} · {item.version}
                  </strong>
                  <span className={WB_MAIN_SPAN}>
                    计划 {formatDate(item.releaseDate)}
                    {item.currentNodeLabel ? ` · 停在「${item.currentNodeLabel}」节点` : ''}
                  </span>
                </div>
                <Badge tone={meta?.tone || 'neutral'}>{meta?.label || item.status}</Badge>
                <ChevronRight size={15} className={WB_CHEVRON} />
              </button>
            );
          })}
        </WorkbenchGroup>
      </div>

      <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(330px,0.9fr)] items-start gap-5 max-[1261px]:grid-cols-[minmax(0,1.45fr)_minmax(310px,0.9fr)] max-[1081px]:grid-cols-[minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          {leftKeys.map((key) => sections[key]())}
          {!rightKeys.length && (
            <section className="panel max-[1081px]:col-span-2 max-[761px]:col-span-1">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">最近点检</h2>
                  <p>团队的每一次推进，都值得被记录</p>
                </div>
                <span className="text-[9.5px] text-[var(--ink-400)]">{stats.weeklyCheckins} 条 / 本周</span>
              </div>
              <CheckinList recentCheckins={recentCheckins} maxTrend={maxTrend} data={data} navigate={navigate} />
            </section>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-5 max-[1081px]:grid max-[1081px]:grid-cols-2 max-[1081px]:items-start max-[761px]:grid-cols-1">
          {rightKeys.map((key) => sections[key]())}
          {rightKeys.length > 0 && (
            <section className="panel max-[1081px]:col-span-2 max-[761px]:col-span-1">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">最近点检</h2>
                  <p>团队的每一次推进，都值得被记录</p>
                </div>
                <span className="text-[9.5px] text-[var(--ink-400)]">{stats.weeklyCheckins} 条 / 本周</span>
              </div>
              <CheckinList recentCheckins={recentCheckins} maxTrend={maxTrend} data={data} navigate={navigate} />
            </section>
          )}

          <section className="panel max-[1081px]:col-span-2 max-[761px]:col-span-1">
            <div className="panel-header">
              <div>
                <h2 className="panel-title">团队负载</h2>
                <p>进行中任务</p>
              </div>
            </div>
            <div className="panel-list flex flex-col gap-[9px] px-[22px] max-[761px]:px-[17px]">
              {data.teamLoad.map((member) => (
                <div
                  className="flex items-center gap-[7px] [&:not(:last-child)]:border-x-0 [&:not(:last-child)]:border-t-0 [&:not(:last-child)]:border-b [&:not(:last-child)]:border-solid [&:not(:last-child)]:border-[var(--line)]"
                  key={member.name}
                >
                  <Avatar name={member.name} size={25} />
                  <span className="text-[10.5px] font-medium text-[var(--ink-700)]">{member.name}</span>
                  <span className="text-[9px] text-[var(--ink-400)]">{roleOf(member.name)}</span>
                  <span className="ml-auto font-[family-name:var(--font-display)] text-[11px] font-semibold text-[var(--ink-700)]">
                    {member.openTasks}
                    {member.blockedTasks > 0 && (
                      <em className="ml-[5px] font-[family-name:var(--font-sans)] text-[8px] font-medium not-italic text-[var(--danger-600)]">
                        {member.blockedTasks} 阻塞
                      </em>
                    )}
                  </span>
                </div>
              ))}
            </div>
            <div
              className={`${PANEL_FOOTER} flex items-center justify-between text-[9.5px] text-[var(--ink-400)] max-[761px]:mx-[17px]`}
            >
              <AvatarGroup names={data.teamLoad.map((member) => member.name)} limit={4} />
              <span>{roleOf(actor?.name)}视角</span>
            </div>
          </section>
        </div>
      </div>

      <Modal
        open={Boolean(alertHandling)}
        onClose={() => setAlertHandling(null)}
        title={alertHandling ? ALERT_ACTION_META[alertHandling.action].title : ''}
        subtitle={alertHandling ? ALERT_ACTION_META[alertHandling.action].hint : ''}
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setAlertHandling(null)} disabled={alertBusy}>
              取消
            </button>
            <button className="btn btn-primary" onClick={handleAlertAction} disabled={alertBusy}>
              {alertBusy && <Spinner size={14} />}
              确认
            </button>
          </>
        }
      >
        <textarea
          className={ALERT_NOTE}
          value={alertNote}
          onChange={(event) => setAlertNote(event.target.value)}
          placeholder="填写处理记录或理由"
        />
      </Modal>

      <Modal
        open={Boolean(changeDialog)}
        onClose={() => setChangeDialog(null)}
        title={
          changeDialog
            ? `${changeDialog.result === 'approved' ? '通过' : '驳回'}${
                changeDialog.kind === 'temp' ? '临时任务' : '基线变更'
              }`
            : ''
        }
        subtitle={
          changeDialog?.kind === 'temp'
            ? '通过后任务进入 WBS，估算工时追加到项目基线；驳回后归入计划外工作。'
            : '通过后 BAC 立即更新；驳回则保持原基线，偏差继续体现在 EAC / CPI。'
        }
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setChangeDialog(null)} disabled={changeBusy}>
              取消
            </button>
            <button
              className={`btn ${changeDialog?.result === 'approved' ? 'btn-primary' : 'btn-danger'}`}
              onClick={submitChangeDecision}
              disabled={changeBusy}
            >
              {changeBusy && <Spinner size={14} />}
              确认{changeDialog?.result === 'approved' ? '通过' : '驳回'}
            </button>
          </>
        }
      >
        <textarea
          className={CHANGE_NOTE}
          value={changeNote}
          onChange={(event) => setChangeNote(event.target.value)}
          placeholder={changeDialog?.result === 'rejected' ? '填写驳回原因（必填）' : '填写审批意见（可选）'}
        />
      </Modal>

      <Modal
        open={baselineCreateOpen}
        onClose={() => setBaselineCreateOpen(false)}
        title="发起基线变更"
        subtitle="项目级 BAC 调整，提交后由具备「变更审批」权限的人员审批。"
        width={560}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setBaselineCreateOpen(false)} disabled={changeBusy}>
              取消
            </button>
            <button className="btn btn-primary" onClick={submitBaselineCreate} disabled={changeBusy}>
              {changeBusy && <Spinner size={14} />}
              提交申请
            </button>
          </>
        }
      >
        <div className={CHANGE_FORM}>
          <label className={CHANGE_FIELD}>
            <span className={CHANGE_FIELD_LABEL}>项目</span>
            <Select
              value={baselineForm.projectId}
              options={[
                { value: '', label: '选择项目' },
                ...(data.projects ?? []).map((project) => ({
                  value: String(project.id),
                  label: `${project.code} ${project.name}`
                }))
              ]}
              onChange={(value) => setBaselineForm((prev) => ({ ...prev, projectId: value }))}
              ariaLabel="选择项目"
              triggerClassName={CHANGE_SELECT}
            />
          </label>
          <label className={CHANGE_FIELD}>
            <span className={CHANGE_FIELD_LABEL}>变更后 BAC（工时）</span>
            <input
              type="number"
              min={0}
              value={baselineForm.bacAfter}
              onChange={(event) => setBaselineForm((prev) => ({ ...prev, bacAfter: event.target.value }))}
            />
          </label>
          <label className={`${CHANGE_FIELD} col-span-2`}>
            <span className={CHANGE_FIELD_LABEL}>变更原因</span>
            <textarea
              className={CHANGE_NOTE}
              value={baselineForm.reason}
              onChange={(event) => setBaselineForm((prev) => ({ ...prev, reason: event.target.value }))}
              placeholder="说明范围变化、需求变更或估算调整的依据"
            />
          </label>
        </div>
      </Modal>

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
      <div className="panel-list flex flex-col">
        {recentCheckins.length === 0 ? (
          <EmptyState compact icon={CheckCircle2} title="还没有进度点检记录" />
        ) : (
          recentCheckins.map((checkin) => {
            const delta = checkin.progress - checkin.previousProgress;
            return (
              <button
                key={checkin.id}
                className={`${LIST_HOVER} flex w-full items-start gap-2.5 border-0 bg-transparent px-[22px] py-3 text-left max-[761px]:px-[17px] max-[761px]:py-[13px]`}
                onClick={() => navigate(`/projects/${checkin.projectId}`)}
              >
                <Avatar name={checkin.author} size={29} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 text-[9.5px] text-[var(--ink-400)]">
                    <strong className="text-[10.5px] font-semibold text-[var(--ink-700)]">{checkin.author}</strong>
                    <span>更新了任务</span>
                    <em className="ml-auto font-[family-name:var(--font-display)] text-[10px] font-semibold not-italic text-[var(--accent-600)]">
                      +{delta}%
                    </em>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] font-medium text-[var(--ink-800)]">{checkin.taskTitle}</p>
                  <p className="mt-0.5 line-clamp-1 text-[9.5px] leading-[1.55] text-[var(--ink-400)]">
                    {checkin.note}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[9px] text-[var(--ink-400)] [&>span+span]:before:mr-1.5 [&>span+span]:before:text-[var(--ink-300)] [&>span+span]:before:content-['·']">
                    <span>{checkin.projectName}</span>
                    <span>{timeAgo(checkin.createdAt)}</span>
                    {checkin.blocker && (
                      <Badge tone="danger" className="h-[18px] px-[5px] text-[8.5px]">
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
      <div className="panel-inset mx-[22px] mt-3 mb-[18px] px-[13px] pt-3 pb-[9px] max-[761px]:mx-[17px] max-[761px]:mt-2.5 max-[761px]:mb-4">
        <div className="flex items-center justify-between text-[9px] text-[var(--ink-500)] [&>span:last-child]:text-[var(--ink-400)]">
          <span>近 7 天点检节奏</span>
          <span>{data.trend.reduce((sum, day) => sum + day.count, 0)} 次</span>
        </div>
        <div className="mt-2 flex h-[46px] items-end gap-[7px]">
          {data.trend.map((day) => (
            <div
              className="group flex h-full flex-1 flex-col items-center justify-end gap-[3px]"
              key={day.date}
              title={`${day.date} · ${day.count} 次点检`}
            >
              <span
                className="w-full max-w-4 rounded-[3px_3px_2px_2px] bg-[linear-gradient(180deg,var(--accent-500),var(--accent-100))] transition-[height] duration-[0.4s] group-hover:bg-[var(--accent-600)]"
                style={{ height: `${Math.max(3, (day.count / maxTrend) * 100)}%` }}
              />
              <em className="text-[8px] not-italic text-[var(--ink-400)]">
                {new Date(`${day.date}T00:00:00`).getDate()}
              </em>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
