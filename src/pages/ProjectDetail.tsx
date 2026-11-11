import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import type { FormEvent, ReactNode } from 'react';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Ban,
  BellRing,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleSlash,
  ClipboardCheck,
  Clock3,
  Download,
  ExternalLink,
  FileInput,
  FileText,
  Flag,
  GitCompareArrows,
  History,
  Layers3,
  ListTree,
  Lock,
  Package,
  PenTool,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  SquarePen,
  Star,
  Timer,
  Trash2,
  Undo2,
  X
} from 'lucide-react';
import { api, projectDocUrl, requirementDocUrl } from '../lib/api';
import {
  ACCEPTANCE_STATUS_META,
  CHANGE_DECISION_META,
  PROJECT_STATUS_META,
  REQUIREMENT_STATUS_META,
  REVIEW_NODE_META,
  assigneeNames,
  assigneeSummary,
  measureMethodLabel
} from '../lib/constants';
import {
  formatDate,
  formatDateRange,
  formatDateTime,
  formatShortDateTime,
  parseLocalDate,
  remainingLabel,
  timeAgo,
  toDateInput
} from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useChartTokens, type ChartTokens } from '../lib/chartTokens';
import { useSession } from '../lib/session';
import type {
  ChangeNode,
  Checkin,
  Project,
  ProjectChange,
  ProjectDocument,
  ProjectStartupRecord,
  ProjectStatus,
  RequirementReviewNode,
  Task,
  TaskStatus,
  Tone
} from '../lib/types';
import TaskFormModal from '../components/TaskFormModal';
import IssueFormModal from '../components/IssueFormModal';
import ProjectDocumentModal from '../components/ProjectDocumentModal';
import LaunchProjectModal from '../components/LaunchProjectModal';
import ProjectChangeModal from '../components/ProjectChangeModal';
import ChangeDecisionModal from '../components/ChangeDecisionModal';
import JourneyList, { type JourneyEvent, type JourneyNode } from '../components/JourneyList';
import DetailKicker from '../components/DetailKicker';
import EChart from '../components/EChart';
import { Tabs } from '../components/Tabs';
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
  ProjectStatusBadge,
  Spinner,
  TaskOwnersChip,
  TaskStatusBadge
} from '../components/ui';
import { useToast } from '../components/Toast';
import '../components/requirement-flow.css';
import './project-detail.css';

type DetailTab = 'overview' | 'tasks' | 'checkins' | 'documents' | 'journey';

const DETAIL_TABS: DetailTab[] = ['overview', 'tasks', 'checkins', 'documents', 'journey'];

/** tab 一律以 ?tab= 为准；旧深链 ?tab=changes 已并入项目历程 */
function tabFromParam(requested: string | null): DetailTab {
  if (requested === 'changes') return 'journey';
  return DETAIL_TABS.includes(requested as DetailTab) ? (requested as DetailTab) : 'overview';
}

/** 概览列表区块统一最多展示条数，超出截断并给「查看全部」，不再限高内部滚动 */
const OVERVIEW_LIST_LIMIT = 5;

/**
 * 状态卡内部「当前任务」清单的页脚：真实总数 + 截断提示 + 查看全部。
 * 概览五张卡已取消 footer，入口统一上移到卡头，因此这里只服务状态卡，不再接受展开态。
 */
function CurrentTasksFooter({ total, onClick }: { total: number; onClick: () => void }) {
  if (!total) return null;
  const truncated = total > OVERVIEW_LIST_LIMIT;
  return (
    <div className="overview-list-footer">
      <span className="overview-list-count">
        共 {total} 项
        {truncated ? (
          <span className="overview-list-count-hint"> · 显示前 {OVERVIEW_LIST_LIMIT} 条</span>
        ) : null}
      </span>
      {truncated ? (
        <button type="button" className="section-link" onClick={onClick}>
          查看全部 <ArrowRight size={13} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * 概览里的任务行：当前任务与关注事项共用同一套排版，交互由 interactive 开关决定。
 * - interactive（关注事项）：整行是按钮，有点检权限→打开点检弹窗，无权限→定位任务树；行尾 chevron。
 * - 非 interactive（当前任务）：行本身不可点，右侧独立动作按钮由调用方提供，无 chevron。
 */
function OverviewTaskRow({
  task,
  canCheckin,
  onCheckin,
  onLocateTask,
  className,
  children,
  interactive = true
}: {
  task: Task;
  canCheckin: boolean;
  onCheckin: (task: Task) => void;
  onLocateTask: (taskId: number) => void;
  className: string;
  children: ReactNode;
  interactive?: boolean;
}) {
  if (!interactive) {
    return <div className={className}>{children}</div>;
  }
  const label = canCheckin ? `点检任务：${task.title}` : `查看任务：${task.title}`;
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={label}
      onClick={() => (canCheckin ? onCheckin(task) : onLocateTask(task.id))}
    >
      {children}
      <ChevronRight size={16} aria-hidden="true" />
    </button>
  );
}

interface TaskModalState {
  open: boolean;
  task?: Task | null;
  parent?: Task | null;
}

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

type FlowRecordNode = JourneyNode;

/** 任务清单使用 11/05 这类紧凑日期，缺省时如实标注 */
function formatMonthDay(value?: string | null) {
  return value ? `${value.slice(5, 7)}/${value.slice(8, 10)}` : '日期未设';
}

/** 按最大余数法把任务数换算成整数百分比，合计恒为 100，余数误差优先给数量最大的段 */
function taskPercents(counts: number[]) {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!total) return counts.map(() => 0);
  const exact = counts.map((count) => (count / total) * 100);
  const result = exact.map((value) => Math.floor(value));
  const rest = 100 - result.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - result[index], count: counts[index] }))
    .sort((a, b) => b.remainder - a.remainder || b.count - a.count);
  for (let step = 0; step < rest; step += 1) {
    result[order[step % order.length].index] += 1;
  }
  return result;
}

type DistributionColorKey = 'accent' | 'warning' | 'danger' | 'ink';

/** 图例色点与 aria 文案用 CSS 变量，画布取实际色值，二者共用同一组 token key */
const CHART_COLOR_VARS: Record<DistributionColorKey, string> = {
  accent: 'var(--accent-600)',
  warning: 'var(--warning-600)',
  danger: 'var(--danger-600)',
  ink: 'var(--ink-500)'
};

interface DistributionSegment {
  key: string;
  label: string;
  count: number;
  colorKey: DistributionColorKey;
  color: string;
}

/** 双环图：外环时间、内环实际；半径按画盘像素折算，5px 环宽与 4px 环间恒定 */
function buildRingOption(
  timeSweep: number,
  actualSweep: number,
  actualColor: string,
  active: 'plan' | 'actual' | null,
  tokens: ChartTokens,
  size: number
): EChartsCoreOption {
  const half = size / 2;
  // 外环 5px（half-5 → half），环间 4px，内环 5px（half-14 → half-9）
  const outer: [number, number] = [half - 5, half];
  const inner: [number, number] = [half - 14, half - 9];
  const ring = (radius: [number, number], key: 'plan' | 'actual', filled: number, color: string) => {
    const opacity = active && active !== key ? 0.45 : 1;
    return {
      type: 'pie' as const,
      radius,
      center: ['50%', '50%'],
      startAngle: 90,
      // 可视环不参与图表自身命中，悬停由 zrender 按圆心距离判定（见 bindRingInteractions）
      silent: true,
      label: { show: false },
      emphasis: { scale: false },
      animation: false,
      data: [
        { value: filled, itemStyle: { color, opacity } },
        { value: Math.max(0, 100 - filled), itemStyle: { color: tokens.line, opacity } }
      ]
    };
  };
  return {
    animation: false,
    tooltip: { show: false },
    series: [ring(outer, 'plan', timeSweep, tokens.info), ring(inner, 'actual', actualSweep, actualColor)]
  };
}

/** 任务分布饼图：四段用 2px 底色描边形成缝隙，tooltip 显示数量与整表百分比 */
function buildDistributionOption(
  rows: { segment: DistributionSegment; percent: number }[],
  total: number,
  tokens: ChartTokens
): EChartsCoreOption {
  const data = rows.map(({ segment, percent }) => ({
    name: segment.label,
    value: segment.count,
    percent,
    color: segment.color,
    itemStyle: { color: tokens[segment.colorKey] }
  }));
  return {
    animation: false,
    tooltip: {
      trigger: 'item',
      appendToBody: true,
      backgroundColor: tokens.surface,
      borderColor: tokens.lineStrong,
      borderWidth: 1,
      padding: [5, 9],
      textStyle: { color: tokens.ink700, fontSize: 10, lineHeight: 15 },
      extraCssText: 'border-radius:7px;box-shadow:0 14px 34px rgba(20,42,31,0.12);',
      formatter: (params: any) => {
        const item = Array.isArray(params) ? params[0] : params;
        return (
          '<div style="display:flex;align-items:center;gap:6px;white-space:nowrap">' +
          `<i style="width:7px;height:7px;border-radius:2px;background:${item.data.color}"></i>` +
          `<span>${item.name}</span>` +
          `<b style="color:${tokens.ink700};font-weight:600">${item.value} / ${total}（${item.data.percent}%）</b>` +
          '</div>'
        );
      }
    },
    series: [
      {
        type: 'pie',
        radius: '100%',
        center: ['50%', '50%'],
        startAngle: 90,
        label: { show: false },
        itemStyle: { borderColor: tokens.surfaceSoft, borderWidth: 2 },
        emphasis: { scale: false, focus: 'self' as const },
        blur: { itemStyle: { opacity: 0.45 } },
        data
      }
    ]
  };
}

interface BurndownModel {
  total: number;
  planStart: string;
  planEnd: string;
  axisEnd: string;
  /** 理想线：计划起点 N 项 → 计划终点 0 项 */
  ideal: [string, number][];
  /** 实际线：只按点检留痕的完成日期阶梯扣减，止于今天/项目收尾 */
  actual: [string, number][];
  recordedDone: number;
  doneWithoutRecord: number;
  hasHistory: boolean;
}

/**
 * 任务燃尽口径（基于现有留痕能力，不外推）：
 * - 剩余量按叶子任务计数，与卡片内任务分布、进度同口径；
 * - 理想线：计划起点（最早任务开始日/项目开始日/创建日）线性降到计划终点（最晚任务截止日/项目结束日）；
 * - 实际线：只认点检记录中首次 progress=100 的创建日期，逐日阶梯扣减；
 *   直接改状态完成、没有点检留痕的任务无法定位完成时点，不编造日期，只在说明里标注数量。
 * 无叶子任务或完全没有日期基线时返回 null，由调用方给空态。
 */
function buildBurndown(
  leaves: Task[],
  checkins: Checkin[],
  project: Project,
  today: Date
): BurndownModel | null {
  const total = leaves.length;
  if (!total) return null;
  const taskStarts = leaves.map((task) => task.startDate).filter((value): value is string => Boolean(value)).sort();
  const taskDues = leaves.map((task) => task.dueDate).filter((value): value is string => Boolean(value)).sort();
  const createdDay = toDateInput(new Date(project.createdAt));
  const planStart = taskStarts[0] || project.startDate || createdDay;
  const endCandidates = [taskDues[taskDues.length - 1], project.endDate, project.requirementExpectedDate]
    .filter((value): value is string => Boolean(value))
    .sort();
  if (!endCandidates.length) return null;
  let planEnd = endCandidates[endCandidates.length - 1];
  if (planEnd < planStart) planEnd = planStart;
  if (planEnd === planStart) {
    const next = parseLocalDate(planEnd);
    next.setDate(next.getDate() + 1);
    planEnd = toDateInput(next);
  }

  const todayKey = toDateInput(today);
  const leafIds = new Set(leaves.map((task) => task.id));
  const completedOn = new Map<number, string>();
  checkins.forEach((checkin) => {
    if (checkin.progress !== 100 || !leafIds.has(checkin.taskId) || completedOn.has(checkin.taskId)) return;
    completedOn.set(checkin.taskId, toDateInput(new Date(checkin.createdAt)));
  });
  const events = Array.from(completedOn.values())
    .map((date) => (date < planStart ? planStart : date))
    .sort();
  const recordedDone = events.length;
  const doneCount = leaves.filter((task) => task.progress >= 100 || task.status === 'done').length;
  const doneWithoutRecord = Math.max(0, doneCount - recordedDone);
  const lastEvent = events[events.length - 1] ?? planStart;
  const finished = project.status === 'completed' || project.status === 'aborted';
  const actualEnd = finished
    ? (lastEvent > planEnd ? lastEvent : planEnd)
    : (todayKey > planStart ? todayKey : planStart);

  const actual: [string, number][] = [[planStart, total]];
  let cursor = planStart;
  let remaining = total;
  events.forEach((date) => {
    if (date > actualEnd) return;
    if (date > cursor) {
      actual.push([date, remaining]);
      cursor = date;
    }
    remaining = Math.max(0, remaining - 1);
    const last = actual[actual.length - 1];
    if (last[0] === cursor) last[1] = remaining;
    else actual.push([cursor, remaining]);
  });
  if (actual[actual.length - 1][0] < actualEnd) actual.push([actualEnd, remaining]);

  // 理想线按天采样：坐标轴 tooltip 默认吸附到数据点，只有起止两点时只能读到两端，
  // 逐日采样后任意位置都能读到当天日期，视觉上仍是同一条直线
  const ideal: [string, number][] = [];
  const startDay = parseLocalDate(planStart);
  const spanDays = Math.max(
    1,
    Math.round((parseLocalDate(planEnd).getTime() - startDay.getTime()) / 86400000)
  );
  for (let step = 0; step <= spanDays; step += 1) {
    const day = new Date(startDay);
    day.setDate(day.getDate() + step);
    ideal.push([toDateInput(day), Math.round(total * (1 - step / spanDays) * 100) / 100]);
  }

  return {
    total,
    planStart,
    planEnd,
    axisEnd: actualEnd > planEnd ? actualEnd : planEnd,
    ideal,
    actual,
    recordedDone,
    doneWithoutRecord,
    hasHistory: recordedDone > 0
  };
}

/** 任务燃尽折线：理想线虚线、实际线阶梯实线，坐标轴与 tooltip 沿用任务分布卡同一套 token */
function buildBurndownOption(model: BurndownModel, tokens: ChartTokens): EChartsCoreOption {
  const series: any[] = [
    {
      name: '理想',
      type: 'line',
      color: tokens.info,
      data: model.ideal,
      symbol: 'none',
      lineStyle: { color: tokens.info, width: 1.5, type: 'dashed' },
      emphasis: { disabled: true },
      z: 2
    }
  ];
  if (model.hasHistory) {
    series.push({
      name: '实际',
      type: 'line',
      step: 'end',
      color: tokens.accent,
      data: model.actual,
      symbol: 'none',
      lineStyle: { color: tokens.accent, width: 2 },
      z: 3
    });
  }
  const dayLabel = (value: number) => {
    const date = new Date(value);
    return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`;
  };
  // 两条线数据点稀疏（理想线只有起止、实际线只有点检日），坐标轴 tooltip 只会带出
  // 命中点所属的系列；这里按悬停日期直接从模型换算两条线，保证任何位置都能读两值
  const startTs = parseLocalDate(model.planStart).getTime();
  const endTs = parseLocalDate(model.planEnd).getTime();
  const idealAt = (ts: number) => {
    if (ts <= startTs) return model.total;
    if (ts >= endTs) return 0;
    return Math.round(model.total * (1 - (ts - startTs) / (endTs - startTs)) * 10) / 10;
  };
  const actualAt = (ts: number) => {
    let remaining = model.total;
    model.actual.forEach(([date, value]) => {
      if (parseLocalDate(date).getTime() <= ts) remaining = value;
    });
    return remaining;
  };
  const valueLabel = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));
  const tipRow = (color: string, name: string, value: number) =>
    '<div style="display:flex;align-items:center;gap:6px;white-space:nowrap">' +
    `<i style="width:7px;height:7px;border-radius:2px;background:${color}"></i>` +
    `<span>${name}</span>` +
    `<b style="color:${tokens.ink700};font-weight:600;margin-left:auto">剩余 ${valueLabel(value)} 项</b>` +
    '</div>';
  return {
    animation: false,
    grid: { left: 30, right: 10, top: 12, bottom: 22 },
    tooltip: {
      trigger: 'axis',
      appendToBody: true,
      backgroundColor: tokens.surface,
      borderColor: tokens.lineStrong,
      borderWidth: 1,
      padding: [5, 9],
      textStyle: { color: tokens.ink700, fontSize: 10, lineHeight: 15 },
      extraCssText: 'border-radius:7px;box-shadow:0 14px 34px rgba(20,42,31,0.12);',
      axisPointer: { type: 'line', lineStyle: { color: tokens.lineStrong } },
      formatter: (params: any) => {
        const rows = Array.isArray(params) ? params : [params];
        if (!rows.length) return '';
        // time 轴：axisValue 为吸附点时间戳，回退取数据项（可能是 'YYYY-MM-DD'）
        const raw = rows[0].axisValue ?? rows[0].value[0];
        const ts = typeof raw === 'number' ? raw : parseLocalDate(String(raw).slice(0, 10)).getTime();
        const body = [tipRow(tokens.info, '理想', idealAt(ts))];
        if (model.hasHistory) body.push(tipRow(tokens.accent, '实际', actualAt(ts)));
        return `<div style="margin-bottom:3px;color:${tokens.ink}">${dayLabel(ts)}</div>${body.join('')}`;
      }
    },
    xAxis: {
      type: 'time',
      min: parseLocalDate(model.planStart).getTime(),
      max: parseLocalDate(model.axisEnd).getTime(),
      axisLine: { lineStyle: { color: tokens.line } },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { color: tokens.ink, fontSize: 10, hideOverlap: true, formatter: dayLabel }
    },
    yAxis: {
      type: 'value',
      min: 0,
      splitNumber: 4,
      minInterval: 1,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: tokens.ink, fontSize: 10 },
      splitLine: { lineStyle: { color: tokens.line, type: 'dashed' } }
    },
    series
  };
}

/** 启动确认节点：与需求评审节点同一套 req-node 结构，任务负责人作为节点标题与审批人 */
function StartupConfirmItem({
  record,
  index,
  isMine,
  actions,
  wait,
  tasks,
  onAdjust
}: {
  record: ProjectStartupRecord;
  index: number;
  isMine: boolean;
  actions?: ReactNode;
  wait?: ReactNode;
  /** 项目任务树，用于列出该责任人本轮需要确认的任务 */
  tasks?: Task[];
  /** 当前用户就是待确认人时，提供跳转任务分解的入口 */
  onAdjust?: () => void;
}) {
  const pending = record.status === 'pending';
  const rejected = record.status === 'rejected';
  const mark = pending ? index : rejected ? <X size={12} /> : <Check size={12} />;
  // 任务树逐条按责任人命中，父任务额外标注子任务数量，条数与任务树一致
  const confirmTasks = (tasks ?? []).flatMap((root) => {
    const childCount = root.children?.length ?? 0;
    return [root, ...(root.children ?? [])]
      .filter((task) => assigneeNames(task).includes(record.ownerName))
      .map((task) => ({
        task,
        childCount: task.id === root.id ? childCount : 0
      }));
  });
  return (
    <li className={`req-node is-${pending ? 'pending' : rejected ? 'rejected' : 'approved'}${isMine && pending ? ' is-active' : ''}`}>
      <span className="req-node-mark">{mark}</span>
      <div className="req-node-body">
        <div className="req-node-top">
          <strong>任务负责人</strong>
          <Badge tone="neutral">确认节点</Badge>
          <Badge tone={record.statusMeta.tone} dot>
            {record.statusMeta.label}
          </Badge>
          {isMine && pending ? <Badge tone="warning">你</Badge> : null}
          <span className="req-node-people">
            <span className="req-node-person">
              <Avatar name={record.ownerName} size={19} />
              {record.ownerName}
            </span>
          </span>
          {actions ? <span className="req-node-actions">{actions}</span> : null}
        </div>
        {pending ? (
          confirmTasks.length ? (
            <div className="req-node-confirm">
              <div className="req-node-confirm-head">
                <span>本轮待确认任务 · {confirmTasks.length} 项</span>
                {onAdjust ? (
                  <button type="button" className="req-node-adjust" onClick={onAdjust}>
                    去调整
                  </button>
                ) : null}
              </div>
              <ul className={`req-node-confirm-list${confirmTasks.length > 4 ? ' is-scroll' : ''}`}>
                {confirmTasks.map(({ task, childCount }) => (
                  <li key={task.id} className="req-node-confirm-item">
                    <span className="req-node-confirm-name">
                      {task.title}
                      {childCount ? <em>含 {childCount} 个子任务</em> : null}
                    </span>
                    <span className="req-node-confirm-meta">
                      {formatMonthDay(task.startDate)} – {formatMonthDay(task.dueDate)} ·{' '}
                      {task.estimateDays ? `${task.estimateDays} 天` : '估时未设'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="req-node-duty">本轮无待确认任务</p>
          )
        ) : null}
        {!pending && record.decidedAt ? (
          <div className="req-node-decided">
            <Avatar name={record.ownerName} size={19} />
            <strong>{record.ownerName}</strong>
            <em>{formatShortDateTime(record.decidedAt)}</em>
          </div>
        ) : null}
        {wait ? <div className="req-node-wait">{wait}</div> : null}
        {!pending && record.comment ? <p className="req-node-note">{record.comment}</p> : null}
      </div>
    </li>
  );
}

/** 项目变更审批节点：按顺序展示审批人、结论、时间与意见，当前节点高亮 */
function ChangeApprovalItem({
  node,
  isActive,
  action,
  wait
}: {
  node: ChangeNode;
  isActive: boolean;
  action?: ReactNode;
  wait?: ReactNode;
}) {
  const decision = CHANGE_DECISION_META[node.decision];
  const isNotify = node.nodeType === 'notify';
  const mark =
    node.decision === 'approved' ? (
      <Check size={12} />
    ) : node.decision === 'rejected' ? (
      <X size={12} />
    ) : node.decision === 'notified' ? (
      <BellRing size={12} />
    ) : (
      node.sequence
    );
  const markClass =
    node.decision === 'approved'
      ? 'approved'
      : node.decision === 'rejected'
        ? 'rejected'
        : node.decision === 'notified'
          ? 'notified'
          : 'pending';
  return (
    <li className={`req-node is-${markClass}${isActive ? ' is-active' : ''}`}>
      <span className="req-node-mark">{mark}</span>
      <div className="req-node-body">
        <div className="req-node-top">
          <strong>{node.roleLabel}</strong>
          <Badge tone={isNotify ? 'info' : 'neutral'}>{isNotify ? '通知节点' : '审批节点'}</Badge>
          <Badge tone={decision.tone} dot>
            {decision.label}
          </Badge>
          <span className="req-node-people">
            {node.reviewers.map((name) => (
              <span className="req-node-person" key={name}>
                <Avatar name={name} size={19} />
                {name}
              </span>
            ))}
          </span>
          {action ? <span className="req-node-actions">{action}</span> : null}
        </div>
        {isNotify || (node.decision !== 'pending' && node.decidedAt) ? (
          <div className="req-node-decided">
            {!isNotify && node.reviewer ? <Avatar name={node.reviewer} size={19} /> : null}
            <strong>{isNotify ? '通知时间' : node.reviewer ?? '—'}</strong>
            <em>{formatShortDateTime(node.decidedAt ?? node.createdAt)}</em>
          </div>
        ) : null}
        {node.decision !== 'pending' && node.note ? <p className="req-node-note">{node.note}</p> : null}
        {wait ? <div className="req-node-wait">{wait}</div> : null}
      </div>
    </li>
  );
}

/** 项目变更审批节点：把变更项作为每个已通过节点的核对项 */
function changeJourneyNodes(change: ProjectChange): FlowRecordNode[] {
  const checklist = change.items.map((item) => `${item.typeLabel}：${item.summary}`);
  return change.nodes.map((node) => {
    const decision = CHANGE_DECISION_META[node.decision];
    const isPending = node.decision === 'pending';
    return {
      key: `change-${change.id}-node-${node.id}`,
      title: node.roleLabel,
      typeLabel: node.nodeType === 'notify' ? '通知节点' : '审批节点',
      typeTone: node.nodeType === 'notify' ? 'info' : 'neutral',
      statusLabel: decision.label,
      statusTone: decision.tone,
      mark:
        node.decision === 'approved'
          ? 'approved'
          : node.decision === 'rejected'
            ? 'rejected'
            : node.decision === 'notified'
              ? 'notified'
              : 'pending',
      index: node.sequence,
      people: node.reviewers,
      decidedBy: node.reviewer,
      decidedAt: node.decidedAt,
      showDecided: node.nodeType !== 'notify' && !isPending,
      duty: isPending ? node.roleDuty : undefined,
      note: !isPending && node.note ? node.note : undefined,
      checklist: node.decision === 'approved' ? checklist : []
    };
  });
}

/** 关联需求评审节点：父记录挂在需求评审结论上，子节点沿用同一套 req-node 留痕 */
function reviewJourneyNodes(nodes: RequirementReviewNode[]): FlowRecordNode[] {
  return nodes.map((node) => {
    const meta = REVIEW_NODE_META[node.decision];
    const isNotify = node.nodeType === 'notify';
    return {
      key: `review-node-${node.id}`,
      title: node.roleLabel,
      typeLabel: isNotify ? '通知节点' : '审批节点',
      typeTone: isNotify ? 'info' : 'neutral',
      statusLabel: meta.label,
      statusTone: meta.tone,
      mark:
        node.decision === 'approved'
          ? 'approved'
          : node.decision === 'rejected'
            ? 'rejected'
            : node.decision === 'notified'
              ? 'notified'
              : node.decision === 'skipped' || node.decision === 'aborted'
                ? 'skipped'
                : 'pending',
      index: node.sequence,
      people: node.reviewers,
      decidedBy: node.reviewer,
      decidedAt: node.decidedAt,
      showDecided: !isNotify && node.decision !== 'pending' && Boolean(node.decidedAt),
      duty: node.decision === 'pending' ? node.roleDuty : undefined,
      note:
        node.decision === 'skipped' || node.decision === 'aborted'
          ? node.skipReason
          : node.note || (isNotify ? '通知节点到达即自动完成' : undefined),
      checklist: node.decision === 'approved' ? node.checklist : []
    };
  });
}

/** 提醒留痕：审计事件按同一套 req-node 子节点呈现在父记录内，避免只在 detail 里埋一句 */
function reminderJourneyNodes(
  items: { id: number; actor: string; detail: string; createdAt: string }[],
  keyPrefix: string,
  offset: number
): FlowRecordNode[] {
  return items.map((item, index) => ({
    key: `${keyPrefix}-${item.id}`,
    title: '提醒审批人',
    typeLabel: '催办记录',
    typeTone: 'info' as Tone,
    statusLabel: '已提醒',
    statusTone: 'info' as Tone,
    mark: 'notified' as const,
    index: offset + index + 1,
    people: [],
    decidedBy: item.actor,
    decidedAt: item.createdAt,
    showDecided: true,
    note: item.detail,
    checklist: []
  }));
}

/** 启动确认节点：每个任务责任人一条，自动确认、拒绝原因与终止状态都在节点上呈现 */
function startupJourneyNodes(
  records: ProjectStartupRecord[],
  taskCounts: Map<string, number>
): FlowRecordNode[] {
  return records.map((record, index) => {
    const auto = record.comment.includes('自动确认');
    const count = taskCounts.get(record.ownerName) ?? 1;
    const statusLabel =
      record.status === 'confirmed'
        ? auto
          ? '自动确认'
          : '已确认'
        : record.status === 'pending'
          ? '待确认'
          : record.status === 'rejected'
            ? '已拒绝'
            : '已终止';
    const statusTone: Tone =
      record.status === 'confirmed'
        ? 'success'
        : record.status === 'pending'
          ? 'warning'
          : record.status === 'rejected'
            ? 'danger'
            : 'neutral';
    return {
      key: `startup-record-${record.id}`,
      title: record.taskTitle && count <= 1 ? record.taskTitle : `${record.ownerName} · 负责 ${count} 项任务`,
      typeLabel: '确认节点',
      typeTone: 'info',
      statusLabel,
      statusTone,
      mark:
        record.status === 'confirmed'
          ? 'approved'
          : record.status === 'rejected'
            ? 'rejected'
            : record.status === 'cancelled'
              ? 'skipped'
              : 'pending',
      index: index + 1,
      people: [record.ownerName],
      decidedBy: record.ownerName,
      decidedAt: record.decidedAt,
      showDecided: record.status !== 'pending' && Boolean(record.decidedAt),
      duty: record.status === 'pending' ? '等待责任人核对负责任务的内容与日期后确认' : undefined,
      note: auto
        ? '项目负责人自动确认，无需手动操作'
        : record.status === 'rejected'
          ? `拒绝原因：${record.comment || '未填写'}`
          : record.status === 'cancelled'
            ? '本轮已结束，无需再确认'
            : undefined,
      checklist: []
    };
  });
}

const LIFECYCLE_NOTES: Partial<Record<ProjectStatus, { title: string; body: string }>> = {
  planning: {
    title: '项目处于规划中',
    body: '完成任务分解并指定责任人后点击「启动项目」，日期检测通过后通知全部任务责任人确认；发起后项目立即进入「进行中 · 启动确认中」，全部确认后转入「进行中」。'
  },
  on_hold: {
    title: '项目已暂停',
    body: '暂停期间仍可记录任务点检；恢复为「进行中」可直接操作，其余状态变更与周期调整需发起项目变更。'
  },
  aborted: {
    title: '项目已中止',
    body: '任务点检已关闭；如需恢复，可发起「重启项目」变更，审批通过后回到规划中，任务与周期保留。'
  },
  completed: {
    title: '项目已完成',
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

/** 阶段分组内包含的任务状态，供饼图图例点击后滚动到第一个命中的分组 */
function taskGroupStates(task: Task) {
  const leaves = task.children?.length ? flattenLeaves(task.children) : [task];
  const states: string[] = [];
  if (leaves.some((leaf) => leaf.progress >= 100)) states.push('done');
  if (leaves.some((leaf) => leaf.progress > 0 && leaf.progress < 100 && leaf.isOverdue)) states.push('overdue');
  if (leaves.some((leaf) => leaf.progress > 0 && leaf.progress < 100 && !leaf.isOverdue)) states.push('progress');
  if (leaves.some((leaf) => leaf.progress <= 0)) states.push('todo');
  return states.join(' ');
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

/** 父任务状态按子任务汇总：全未开始→待开始；全完成→已完成；其余（含部分完成）→进行中；无子任务用自身状态 */
function aggregateTaskStatus(task: Task): TaskStatus {
  const leaves: Task[] = [];
  const walk = (list: Task[]) =>
    list.forEach((item) => (item.children?.length ? walk(item.children) : leaves.push(item)));
  walk(task.children ?? []);
  if (!leaves.length) return task.status;
  if (leaves.every((leaf) => leaf.status === 'done')) return 'done';
  if (leaves.every((leaf) => leaf.status === 'todo')) return 'todo';
  return 'in_progress';
}

/** 临近截止阈值（天）：任务分解表、当前任务区块与右侧「临近截止」风险条目共用 */
const NEAR_DUE_DAYS = 7;

type DeadlineState = 'overdue' | 'near' | null;

/**
 * 时限状态：按任务自身截止日期判定，一级汇总行与子任务行同一口径。
 * 已完成（进度 100）不标逾期，与服务端 isOverdue 的既有口径一致。
 */
function deadlineStateOf(task: Task, todayStart: Date): DeadlineState {
  if (task.progress >= 100 || !task.dueDate) return null;
  const due = new Date(`${task.dueDate}T00:00:00`);
  const diff = (due.getTime() - todayStart.getTime()) / 86400000;
  if (diff < 0) return 'overdue';
  if (diff <= NEAR_DUE_DAYS) return 'near';
  return null;
}

/**
 * 当前任务判定：叶子任务的计划区间是否覆盖今天（开始 ≤ 今天 ≤ 截止，含两端，按本地日期比较）。
 * 只有开始日期视为无终点、只有截止日期视为无起点；两者都缺视为没有计划区间，不纳入。
 * 截止早于今天即已逾期，不再出现在此区块。
 */
function planCoversToday(task: Task, todayStart: Date) {
  if (!task.startDate && !task.dueDate) return false;
  const today = todayStart.getTime();
  if (task.startDate && parseLocalDate(task.startDate).getTime() > today) return false;
  if (task.dueDate && parseLocalDate(task.dueDate).getTime() < today) return false;
  return true;
}

/** 时限标记：已逾期 danger / 临近截止 warning，任务表与当前任务区块共用同一组件 */
function TaskDeadlineBadge({ state }: { state?: DeadlineState }) {
  if (state === 'overdue') {
    return (
      <Badge tone="danger" className="task-deadline-badge">
        <AlertTriangle size={10} /> 已逾期
      </Badge>
    );
  }
  if (state === 'near') {
    return (
      <Badge tone="warning" className="task-deadline-badge">
        <Timer size={10} /> 临近截止
      </Badge>
    );
  }
  return null;
}

type AttentionReason = 'overdue' | 'blocked' | 'near';

/** 关注事项按严重度排序：逾期优先，其次阻塞，最后临近截止 */
const ATTENTION_REASON_ORDER: Record<AttentionReason, number> = { overdue: 0, blocked: 1, near: 2 };

/** 关注事项原因标签：时限复用任务表同一徽标，阻塞沿用同一套 danger 图标与 tone */
function AttentionReasonBadge({ reason }: { reason: AttentionReason }) {
  if (reason !== 'blocked') return <TaskDeadlineBadge state={reason} />;
  return (
    <Badge tone="danger" className="task-deadline-badge">
      <Ban size={10} /> 阻塞
    </Badge>
  );
}

interface AttentionItem {
  task: Task;
  reason: AttentionReason;
  index: number;
}

function TaskRow({
  task,
  isChild,
  deadline,
  locked,
  editLocked,
  lockHint,
  canEdit = true,
  isProjectOwner = false,
  canCheckinPermission = true,
  checkinAllowed = true,
  checkinDisabledTitle = '项目尚未启动，暂不能点检任务',
  actorName,
  canDelete = false,
  onCheckin,
  onEdit,
  onDelete,
  onAddChild
}: {
  task: Task;
  isChild?: boolean;
  /** 时限状态：由页面统一派生（自身截止日期 + NEAR_DUE_DAYS）后传入 */
  deadline?: DeadlineState;
  locked?: boolean;
  /** 任务字段编辑的冻结态：仅项目已完成/已中止时禁用，进行中与暂停仍允许负责人或责任人编辑 */
  editLocked?: boolean;
  lockHint?: string;
  canEdit?: boolean;
  isProjectOwner?: boolean;
  /** 角色是否具备 project:checkin 权限，与后端一致；无权限的叶子行显示「—」 */
  canCheckinPermission?: boolean;
  checkinAllowed?: boolean;
  checkinDisabledTitle?: string;
  actorName?: string;
  /** 仅规划期项目负责人可删除；已启动项目仍需走项目变更 */
  canDelete?: boolean;
  onCheckin: (task: Task) => void;
  onEdit: (task: Task) => void;
  onDelete?: (task: Task) => void;
  onAddChild?: (task: Task) => void;
}) {
  const isLeaf = !task.children?.length;
  const isActorAssignee = Boolean(actorName && assigneeNames(task).includes(actorName));
  const canCheckin = isLeaf && canCheckinPermission && (isActorAssignee || isProjectOwner);
  const canAddChild = !isChild && (isActorAssignee || isProjectOwner) && (isLeaf ? task.progress === 0 : true);
  const editDisabled = editLocked ?? locked;
  return (
    <div
      className={`task-row ${isChild ? 'task-child-row' : 'task-root-row'}`}
      data-task-id={task.id}
      tabIndex={-1}
    >
      <div className="task-info-cell">
        {isChild && <span className="task-tree-branch" />}
        <span className={`task-state-icon ${task.progress >= 100 ? 'done' : task.blocked ? 'blocked' : task.progress > 0 ? 'active' : ''}`}>
          {taskStateIcon(task)}
        </span>
        <div className="task-info-copy">
          <div className="task-title-line">
            <span className="wbs-text">{task.wbs}</span>
            {isActorAssignee && (
              <span className="task-mine-tag" title="我承担的任务" aria-label="我承担的任务">
                <Star size={12} strokeWidth={1.25} fill="currentColor" aria-hidden="true" />
              </span>
            )}
            <strong>{task.title}</strong>
            <PriorityBadge priority={task.priority} />
            {task.blocked && task.progress < 100 && (
              <Badge tone="danger">
                <AlertTriangle size={10} /> 阻塞
              </Badge>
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
            <span className="task-sub-count">
              {measureMethodLabel(task.measureMethod)} · BAC {task.bacHours ?? '—'}h · AC {task.acHours ?? 0}h · R{' '}
              {task.remainingHours == null ? '—' : `${task.remainingHours}h`}
            </span>
            {!isLeaf && (
              <span className="task-sub-count">
                {task.doneSubtasks}/{task.totalSubtasks} 子任务
              </span>
            )}
            {isLeaf && task.acceptanceStatus && task.acceptanceStatus !== 'none' && (
              <Badge tone={ACCEPTANCE_STATUS_META[task.acceptanceStatus].tone}>
                {ACCEPTANCE_STATUS_META[task.acceptanceStatus].label}
              </Badge>
            )}
            <span className="task-inline-facts">
              <span className="task-inline-owner">
                <TaskOwnersChip task={task} size={18} />
              </span>
              <span className={`task-inline-date ${isLeaf && deadline === 'overdue' ? 'is-overdue' : ''}`}>
                {task.dueDate ? `${formatDate(task.dueDate)} 截止` : '未设置截止日期'}
                <TaskDeadlineBadge state={isLeaf ? deadline : null} />
              </span>
            </span>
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
          <span>{task.confirmedProgress ?? task.progress}%</span>
          <span className="task-sub-count" title="自报进度 / 确认进度">
            自报 {task.selfProgress ?? task.progress}%
          </span>
          <TaskStatusBadge status={aggregateTaskStatus(task)} />
        </div>
        <ProgressBar
          value={task.confirmedProgress ?? task.progress}
          height={5}
          tone={task.blocked ? 'danger' : (task.confirmedProgress ?? task.progress) >= 100 ? 'accent' : 'info'}
        />
      </div>
      <div className={`task-due-cell ${isLeaf && deadline === 'overdue' ? 'is-overdue' : ''}`}>
        <span>{task.dueDate ? formatDate(task.dueDate) : '未设置'}</span>
        <TaskDeadlineBadge state={isLeaf ? deadline : null} />
      </div>
      <div className="task-actions-cell">
        {isLeaf && (canCheckin ? (
          <button
            className="task-checkin-btn task-action-btn"
            onClick={() => onCheckin(task)}
            disabled={!checkinAllowed}
            aria-disabled={!checkinAllowed}
            title={checkinAllowed ? '在日报中填报该任务' : checkinDisabledTitle}
          >
            <ClipboardCheck size={12} />
            日报
          </button>
        ) : (
          <span
            className="task-checkin-none"
            role="note"
            aria-label="仅任务负责人或项目负责人可在日报中填报"
            title="仅任务负责人或项目负责人可在日报中填报"
          >
            —
          </span>
        ))}
        {canAddChild && (
          <button
            className="task-addchild-btn task-action-btn"
            title={locked ? lockHint : '添加子任务'}
            aria-label="添加子任务"
            aria-disabled={Boolean(locked)}
            disabled={locked}
            onClick={() => onAddChild?.(task)}
          >
            <Plus size={12} />
            拆解
          </button>
        )}
        {canEdit ? (
          <button
            className="icon-button"
            title={editDisabled ? '项目已完成或已中止，任务不能再编辑' : '编辑任务'}
            aria-label="编辑任务"
            disabled={editDisabled}
            onClick={() => onEdit(task)}
          >
            <SquarePen size={13} />
          </button>
        ) : null}
        {canDelete ? (
          <button
            className="icon-button task-delete-btn"
            title={task.children?.length ? '请先删除该任务下的子任务' : '删除任务'}
            aria-label="删除任务"
            disabled={Boolean(task.children?.length)}
            onClick={() => onDelete?.(task)}
          >
            <Trash2 size={13} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * 项目概述 / 项目目标正文：超过 6 行时折叠为 4 行并提供展开按钮。
 * 用一个隐藏的同宽文本节点测量完整高度，避免折叠后无法判断是否超过 6 行。
 */
function OverviewText({ text }: { text: string }) {
  const measureRef = useRef<HTMLParagraphElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const textId = useId();

  useLayoutEffect(() => {
    const element = measureRef.current;
    if (!element) return;
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || 21.6;
      setOverflow(element.scrollHeight > lineHeight * 6 + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  useEffect(() => {
    setExpanded(false);
  }, [text]);

  return (
    <div className="project-overview-copy">
      <p className="project-overview-text is-measure" ref={measureRef} aria-hidden="true">
        {text}
      </p>
      <p id={textId} className={`project-overview-text${overflow && !expanded ? ' is-clamped' : ''}`}>
        {text}
      </p>
      {overflow ? (
        <button
          type="button"
          className="project-overview-toggle"
          aria-expanded={expanded}
          aria-controls={textId}
          onClick={() => setExpanded((previous) => !previous)}
        >
          {expanded ? '收起' : '展开'}
        </button>
      ) : null}
    </div>
  );
}

export default function ProjectDetail() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { data, loading, error, reload } = useApi(() => api.getProject(id!), [id]);
  const { data: softwareBook } = useApi(() => api.getSoftware(), []);
  const navigate = useNavigate();
  const { can, actor } = useSession();
  const { toast } = useToast();
  // tab 由 URL 单一驱动：刷新、前进后退和深链都落到 ?tab= 指定页签
  const tab = tabFromParam(searchParams.get('tab'));
  const setTab = (next: DetailTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'overview') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params);
  };

  useEffect(() => {
    if (searchParams.get('tab') === 'changes') {
      const params = new URLSearchParams(searchParams);
      params.set('tab', 'journey');
      setSearchParams(params, { replace: true });
    }
  }, [searchParams, setSearchParams]);
  const [taskModal, setTaskModal] = useState<TaskModalState>({ open: false });
  const openTaskDailyReport = (target: Task) =>
    navigate(`/daily-reports/new?projectId=${target.projectId}&taskId=${target.id}`);
  const [launchOpen, setLaunchOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const requirementId = data?.project.requirementId ?? null;
  const { data: linkedRequirement } = useApi(
    () => (tab === 'journey' && requirementId ? api.getRequirement(requirementId) : Promise.resolve(null)),
    [requirementId, tab]
  );
  const [startupBusy, setStartupBusy] = useState<'' | 'confirm' | 'reject' | 'withdraw'>('');
  const [reminding, setReminding] = useState<string | null>(null);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [changeModalOpen, setChangeModalOpen] = useState(false);
  const [presetChangeStatus, setPresetChangeStatus] = useState<ProjectStatus | undefined>(undefined);
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [releaseSoftware, setReleaseSoftware] = useState('');
  const [decisionTarget, setDecisionTarget] = useState<{ changeId: number; nodeId: number } | null>(null);
  const [baselineBusy, setBaselineBusy] = useState(false);
  const [acceptanceBusy, setAcceptanceBusy] = useState<number | null>(null);

  const submitBaseline = async () => {
    if (!data?.project) return;
    if (!window.confirm('提交后将锁定当前叶子任务的 BAC 与计划日期，后续调整需发起项目变更。确认提交基线？')) return;
    setBaselineBusy(true);
    try {
      await api.submitProjectBaseline(data.project.id);
      toast('基线已锁定');
      reload();
    } catch (submitError) {
      toast(submitError instanceof Error ? submitError.message : '提交基线失败', 'error');
    } finally {
      setBaselineBusy(false);
    }
  };

  const decideTaskAcceptance = async (
    acceptanceId: number,
    result: 'approved' | 'returned'
  ) => {
    let reason = '';
    if (result === 'returned') {
      const input = window.prompt('请填写退回原因（会通知申请人）');
      if (input === null) return;
      reason = input.trim();
      if (!reason) {
        toast('退回必须填写原因', 'error');
        return;
      }
    }
    setAcceptanceBusy(acceptanceId);
    try {
      await api.decideAcceptance(acceptanceId, { result, reason });
      toast(result === 'approved' ? '验收通过，进度已确认' : '已退回，任务回到进行中');
      reload();
    } catch (decideError) {
      toast(decideError instanceof Error ? decideError.message : '处理验收失败', 'error');
    } finally {
      setAcceptanceBusy(null);
    }
  };
  /** 任务分布饼图的悬停/聚焦联动：activeSlice 同时驱动扇区高亮与图例高亮 */
  const [activeSlice, setActiveSlice] = useState<string | null>(null);
  /** ECharts 实例：图例联动派发 highlight / showTip */
  const pieChartRef = useRef<ECharts | null>(null);
  /** 扇区事件只注册一次，跳转函数与扇区 key 通过 ref 取最新值 */
  const jumpRef = useRef<(key: string) => void>(() => {});
  const sliceKeysRef = useRef<string[]>([]);
  /** 双环图例联动：hover 与 focus 共同决定高亮的外环/内环；画布悬停写入同一份 hover */
  const [ringHover, setRingHover] = useState<'plan' | 'actual' | null>(null);
  const [ringFocus, setRingFocus] = useState<'plan' | 'actual' | null>(null);
  /** 浮层文案来源：图例悬停保留原「时间/实际/差值」两行，画布悬停只讲当前环 */
  const [ringTipSource, setRingTipSource] = useState<'legend' | 'canvas'>('legend');
  const [ringTip, setRingTip] = useState<{ x: number; y: number; alignRight: boolean } | null>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const planRowRef = useRef<HTMLButtonElement>(null);
  const actualRowRef = useRef<HTMLButtonElement>(null);
  const ringFocusRef = useRef<'plan' | 'actual' | null>(null);
  ringFocusRef.current = ringFocus;
  /** 画盘尺寸：1280 档 96px、1024 及其以下 88px；半径按像素折算，环宽恒为 5px */
  const [dialSize, setDialSize] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(min-width: 1200px)').matches ? 96 : 88
  );
  const dialSizeRef = useRef(dialSize);
  dialSizeRef.current = dialSize;
  const chartTokens = useChartTokens();

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1200px)');
    const sync = () => setDialSize(query.matches ? 96 : 88);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);

  const project = data?.project;
  const leaves = useMemo(() => flattenLeaves(project?.tasks), [project]);
  const todayStart = useMemo(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  }, []);
  /** 任务燃尽：数据来自任务叶子节点 + 点检留痕，无留痕时不画实际线 */
  const burndown = useMemo(
    () => (project ? buildBurndown(leaves, data?.checkins ?? [], project, todayStart) : null),
    [project, leaves, data?.checkins, todayStart]
  );
  const burndownOption = useMemo(
    () => (burndown ? buildBurndownOption(burndown, chartTokens) : null),
    [burndown, chartTokens]
  );
  /** 全部节点的时限状态：任务表逐行与「当前任务」区块共用同一派生，一级与子任务同口径 */
  const deadlineStates = useMemo(() => {
    const states = new Map<number, DeadlineState>();
    const walk = (list?: Task[]) =>
      (list ?? []).forEach((node) => {
        states.set(node.id, deadlineStateOf(node, todayStart));
        walk(node.children);
      });
    walk(project?.tasks);
    return states;
  }, [project, todayStart]);
  /** 风险条目只看叶子任务；阈值与判定完全复用 deadlineStates */
  const nearDueTasks = useMemo(
    () => leaves.filter((task) => deadlineStates.get(task.id) === 'near'),
    [leaves, deadlineStates]
  );
  /**
   * 关注事项：与任务表时限标记共用 deadlineStates，覆盖阻塞、临近截止（7 天）与已逾期；
   * 每个任务只取最严重的一个原因，逾期优先于阻塞、阻塞优先于临近截止。
   */
  const attentionItems = useMemo<AttentionItem[]>(
    () =>
      leaves
        .map((task, index): AttentionItem | null => {
          const state = deadlineStates.get(task.id) ?? null;
          const blocked = Boolean(task.blocked) && task.progress < 100;
          if (!blocked && !state) return null;
          const reason: AttentionReason = state === 'overdue' ? 'overdue' : blocked ? 'blocked' : 'near';
          return { task, reason, index };
        })
        .filter((item): item is AttentionItem => item !== null)
        .sort(
          (a, b) => ATTENTION_REASON_ORDER[a.reason] - ATTENTION_REASON_ORDER[b.reason] || a.index - b.index
        ),
    [leaves, deadlineStates]
  );
  /**
   * 当前任务：全项目各阶段的叶子任务，按计划区间是否覆盖今天取数；已完成的不属于当前任务。
   * 排序按截止日期升序，无截止日期的排最后，同日期保持任务树顺序。
   */
  const currentTasks = useMemo(() => {
    const dueTime = (task: Task) =>
      task.dueDate ? parseLocalDate(task.dueDate).getTime() : Number.POSITIVE_INFINITY;
    return leaves
      .filter((task) => task.progress < 100 && planCoversToday(task, todayStart))
      .map((task, index) => ({ task, index }))
      .sort((a, b) => dueTime(a.task) - dueTime(b.task) || a.index - b.index)
      .map(({ task }) => task);
  }, [leaves, todayStart]);
  const currentTaskRows = useMemo(
    () => currentTasks.map((task) => ({ task, deadline: deadlineStates.get(task.id) })),
    [currentTasks, deadlineStates]
  );
  /** 两个概览列表共用同一截断口径：只取前 5 条渲染，计数仍用原始总数 */
  const visibleCurrentTaskRows = currentTaskRows.slice(0, OVERVIEW_LIST_LIMIT);
  const visibleAttentionItems = attentionItems.slice(0, OVERVIEW_LIST_LIMIT);
  const projectIssues = data?.issues ?? [];
  const mergedRequirements = project?.mergedRequirements ?? [];
  /** 关联需求 = 转立项的主需求 + 合并立项的其它需求，主需求在前 */
  const linkedRequirements = [
    ...(project?.requirementId
      ? [
          {
            id: project.requirementId,
            code: project.requirementCode || '—',
            title: project.requirementTitle || '',
            merged: false,
            proposer: project.requirementProposer ?? '',
            expectedDate: project.requirementExpectedDate ?? ''
          }
        ]
      : []),
    ...mergedRequirements.map((item) => ({
      id: item.id,
      code: item.code,
      title: item.title,
      merged: true,
      proposer: item.proposer,
      expectedDate: item.expectedDate
    }))
  ];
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
  /** 双环进度：缺失值按 0 处理；超过 100% 仅截断绘制，数字仍照实展示 */
  const actualProgress = Number.isFinite(project.progress) ? Math.max(0, project.progress) : 0;
  const timeProgress = Number.isFinite(project.expectedProgress) ? Math.max(0, project.expectedProgress) : 0;
  const hasProgressData = actualProgress > 0 || timeProgress > 0;
  const actualSweep = Math.min(100, actualProgress);
  const timeSweep = Math.min(100, timeProgress);
  const progressOverLimit = actualProgress > 100 || timeProgress > 100;
  const daysLeftText = project.daysLeft == null ? '—' : project.daysLeft;
  /** 内环实际进度按健康度取色；暂停/中止/完成优先按状态，避免健康度 neutral 与告警语义冲突 */
  const actualRingTone: DistributionColorKey =
    project.status === 'completed'
      ? 'accent'
      : project.status === 'aborted'
        ? 'danger'
        : project.status === 'on_hold'
          ? 'warning'
          : project.health.tone === 'danger'
            ? 'danger'
            : project.health.tone === 'warning'
              ? 'warning'
              : project.health.tone === 'neutral'
                ? 'ink'
                : 'accent';
  /** 图例色点仍用 CSS 变量，画布取实际色值 */
  const actualRingColor = CHART_COLOR_VARS[actualRingTone];
  /** 双环图例：浮层锚定图例行（不跟随鼠标），避免遮挡双环本身 */
  const ringActive = ringHover ?? ringFocus;
  /** 图例悬停优先，其次键盘聚焦；改透明度会重建配置，双环画布无动画，重绘无感 */
  const ringOption = buildRingOption(
    timeSweep,
    actualSweep,
    chartTokens[actualRingTone],
    ringActive,
    chartTokens,
    dialSize
  );
  const ringDiff = actualProgress - timeProgress;
  const showRingTip = (rowEl: HTMLElement, source: 'legend' | 'canvas' = 'legend') => {
    setRingTipSource(source);
    const box = progressRef.current?.getBoundingClientRect();
    if (!box) return;
    const row = rowEl.getBoundingClientRect();
    // 浮层贴在图例行右侧，横向不压住任何一行、也不遮双环；按指标块宽度回夹。
    // 浮层固定 168px 宽（与 .status-ring-tip 的 min-width 一致），窄屏空间只够
    // 让它紧贴行文字右侧时也要保证左缘落在行右缘之后，避免压住「时间/实际」两行。
    const block = progressRef.current?.parentElement?.getBoundingClientRect();
    const rightLimit = block ? block.right - box.left : box.width;
    const maxX = Math.max(0, rightLimit - 168);
    const desired = row.right - box.left + 6;
    // 右侧放不下整块浮层时改用 right:0 贴住指标块右缘，避免浮层越出容器或被压缩压住图例行
    const alignRight = desired + 4 > maxX;
    const x = alignRight ? 0 : desired;
    const tipHeight = 44;
    const y = Math.max(0, Math.min(row.top - box.top - 10, box.height - tipHeight));
    setRingTip({ x, y, alignRight });
  };
  /**
   * 画布命中由 zrender 坐标自己判定：以圆心为基准把 5px 环扩到 8px 命中带（含环间缝隙），
   * 与 DOM 图例共用 ringHover；鼠标悬停与触摸点击都写入同一状态，图例行随 is-active 同步。
   */
  const bindRingInteractions = (chart: ECharts) => {
    const zr = chart.getZr();
    let lastKey: 'plan' | 'actual' | null = null;
    const hitRing = (offsetX: number, offsetY: number): 'plan' | 'actual' | null => {
      const half = dialSizeRef.current / 2;
      const distance = Math.hypot(offsetX - half, offsetY - half);
      if (distance < half - 16 || distance > half) return null;
      // 以环间缝隙为界：外半圈命中时间环，内半圈命中实际环
      return distance >= half - 8 ? 'plan' : 'actual';
    };
    const activate = (key: 'plan' | 'actual' | null) => {
      if (!key) {
        lastKey = null;
        setRingHover(null);
        if (!ringFocusRef.current) setRingTip(null);
        return;
      }
      const row = key === 'plan' ? planRowRef.current : actualRowRef.current;
      lastKey = key;
      setRingHover(key);
      if (row) showRingTip(row, 'canvas');
    };
    zr.on('mousemove', (event) => {
      const key = hitRing(event.offsetX, event.offsetY);
      if (key !== lastKey) activate(key);
    });
    zr.on('click', (event) => activate(hitRing(event.offsetX, event.offsetY)));
    zr.on('globalout', () => activate(null));
  };
  /** 进行中再分正常/逾期：任务树已带 isOverdue，直接用现有字段派生，不新增接口 */
  const inProgressOverdue = (() => {
    const leaves: Task[] = [];
    const walk = (nodes?: Task[]) => {
      (nodes ?? []).forEach((task) => {
        if (task.children?.length) walk(task.children);
        else leaves.push(task);
      });
    };
    walk(project.tasks);
    return leaves.filter((task) => task.progress > 0 && task.progress < 100 && task.isOverdue).length;
  })();
  const inProgressNormal = Math.max(0, taskStats.inProgress - inProgressOverdue);
  /** 任务分布饼图：四段按任务数切分，图例百分比用最大余数法修正到 100 */
  const distributionSegments: DistributionSegment[] = [
    { key: 'done', label: '已完成', count: taskStats.done, colorKey: 'accent', color: CHART_COLOR_VARS.accent },
    { key: 'progress', label: '进行中正常', count: inProgressNormal, colorKey: 'warning', color: CHART_COLOR_VARS.warning },
    { key: 'overdue', label: '进行中逾期', count: inProgressOverdue, colorKey: 'danger', color: CHART_COLOR_VARS.danger },
    { key: 'todo', label: '待开始', count: taskStats.todo, colorKey: 'ink', color: CHART_COLOR_VARS.ink }
  ];
  const distributionPercents = taskPercents(distributionSegments.map((segment) => segment.count));
  /** 零数量段不进画布，图例仍保留四行；percent 沿用全量下标，保证与图例一致 */
  const distributionSlices = distributionSegments
    .map((segment, index) => ({ segment, percent: distributionPercents[index] }))
    .filter(({ segment }) => segment.count > 0);
  const distributionOption = buildDistributionOption(distributionSlices, taskStats.total, chartTokens);
  sliceKeysRef.current = distributionSlices.map(({ segment }) => segment.key);
  /** 图例悬停/聚焦：派发 ECharts 高亮与 tooltip，点击沿用原有跳转 */
  const highlightSlice = (segment: DistributionSegment) => {
    const dataIndex = distributionSlices.findIndex(({ segment: slice }) => slice.key === segment.key);
    if (dataIndex < 0) return;
    setActiveSlice(segment.key);
    pieChartRef.current?.dispatchAction({ type: 'highlight', seriesIndex: 0, dataIndex });
    pieChartRef.current?.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex });
  };
  const clearSlice = () => {
    setActiveSlice(null);
    pieChartRef.current?.dispatchAction({ type: 'downplay', seriesIndex: 0 });
    pieChartRef.current?.dispatchAction({ type: 'hideTip' });
  };
  /** 任务页按阶段分组、没有状态筛选，因此改为滚动到第一个包含该状态的阶段分组 */
  const jumpToTaskGroup = (key: string) => {
    const mapped = key === 'done' ? 'done' : key === 'overdue' ? 'overdue' : key === 'todo' ? 'todo' : 'progress';
    clearSlice();
    setTab('tasks');
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const group = document.querySelector(`.task-group[data-task-states~="${mapped}"]`);
        (group ?? document.querySelector('.task-tree-panel'))?.scrollIntoView({
          behavior: 'smooth',
          block: 'center'
        });
      })
    );
  };
  /** 扇区点击注册在图表初始化时，这里同步最新跳转函数 */
  jumpRef.current = jumpToTaskGroup;
  /**
   * 概览三个列表（当前任务 / 关注事项 / 最近点检）共用：切到目标 tab 并滚到对应面板顶部。
   * 两帧等待 tab 内容挂载；任务分解与点检记录都没有筛选与分页，被截断的记录可直接看到。
   */
  const openOverviewList = (tab: DetailTab, selector: string) => {
    setTab(tab);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
    );
  };
  /** 无点检权限时的统一落点：切到任务分解并高亮该任务行；定位不到时退回任务面板顶部 */
  const locateTaskInTree = (taskId: number) => {
    setTab('tasks');
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>(`[data-task-id="${taskId}"]`);
        if (!row) {
          document.querySelector('.task-tree-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.add('task-row-located');
        row.focus({ preventScroll: true });
        window.setTimeout(() => row.classList.remove('task-row-located'), 1600);
      })
    );
  };
  /** 概览最近点检的落点：切到点检记录 tab，滚到该条记录并短暂高亮 */
  const locateCheckinRecord = (checkinId: number) => {
    setTab('checkins');
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const item = document.querySelector<HTMLElement>(`[data-checkin-id="${checkinId}"]`);
        if (!item) {
          document.querySelector('.checkin-timeline-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        item.scrollIntoView({ behavior: 'smooth', block: 'center' });
        item.classList.add('timeline-item-located');
        window.setTimeout(() => item.classList.remove('timeline-item-located'), 1600);
      })
    );
  };
  /** 风险条目全部由 deadlineStates 派生：逾期/临近截止与任务表标记同源，阻塞与 Issue 复用现有字段 */
  const nearDueCount = nearDueTasks.length;
  const overdueCount = leaves.filter((task) => deadlineStates.get(task.id) === 'overdue').length;
  const blockedCount = leaves.filter((task) => task.blocked && task.progress < 100).length;
  /** 风险条目按语义分档：逾期 / 阻塞 = danger，未关闭 Issue / 临近截止 = warning（与任务表同一口径） */
  const allRiskItems: { key: string; label: string; count: number; icon: typeof Clock3; tone: Tone }[] = [
    { key: 'overdue', label: '逾期任务', count: overdueCount, icon: Clock3, tone: 'danger' },
    { key: 'blocked', label: '阻塞任务', count: blockedCount, icon: Ban, tone: 'danger' },
    { key: 'issue', label: '未关闭 Issue', count: openIssues.length, icon: AlertTriangle, tone: 'warning' },
    { key: 'nearDue', label: '临近截止', count: nearDueCount, icon: Timer, tone: 'warning' }
  ];
  const riskItems = allRiskItems.filter((item) => item.count > 0);
  /** 右侧只放 3 条，其余合并为「另 N 项」，避免页头被风险列表撑高 */
  const visibleRiskItems = riskItems.slice(0, 3);
  const riskOverflow = riskItems.length - visibleRiskItems.length;
  /** 逾期/阻塞/临近截止跳到点检记录；Issue 回概览并滚动到 Issue 区块 */
  const jumpFromRisk = (key: string) => {
    if (key !== 'issue') {
      setTab('checkins');
      return;
    }
    const scrollToIssues = () =>
      document.querySelector('.proj-issue-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (tab === 'overview') {
      scrollToIssues();
      return;
    }
    setTab('overview');
    requestAnimationFrame(() => requestAnimationFrame(scrollToIssues));
  };
  const locked = Boolean(project.isLocked);
  /** 启动确认中仍允许项目负责人调整任务结构，与规划期一致；启动完成后才锁定 */
  const structureLocked = Boolean(project.structureLocked ?? locked);
  const changes = data.changes;
  const targetChange = changes.find((change) => change.id === decisionTarget?.changeId) ?? null;
  const targetNode = targetChange?.nodes.find((node) => node.id === decisionTarget?.nodeId) ?? null;
  const isPlanning = project.status === 'planning';
  const isClosed = project.status === 'completed' || project.status === 'aborted';
  /** 项目启动前（规划中 / 启动确认中）不允许点检；进行中若启动确认未完成或变更审批中也暂不允许 */
  const startup = data.startup;
  const startupActive = Boolean(startup?.active);
  const startupInvite = startup?.myInvite ?? null;
  const startupAutoConfirmed = Boolean(startupInvite?.comment?.includes('自动确认'));
  const needsStartupConfirm = Boolean(startupActive && startupInvite?.status === 'pending');

  /** 任务负责人可点检并在自己的任务下拆子任务；一级任务与状态流转仍由项目负责人维护。 */
  const isProjectManager =
    can('project:settings') && (actor?.dataScope === 'all' || project.owner === actor?.name);
  const isProjectOwner = Boolean(actor?.name) && (actor?.dataScope === 'all' || project.owner === actor?.name);

  /** 流程卡：当前状态区 + 启动确认 / 项目变更统一时间轴 */
  const startupTotal = startup?.total ?? 0;
  const startupConfirmed = startup?.confirmed ?? 0;
  const startupEvents = startup?.events ?? [];
  /** 撤回启动确认只给项目负责人或本轮发起人，避免有管理权限的旁观者也看到同一个入口 */
  const startupInitiator =
    [...startupEvents].reverse().find((event) => event.action === 'initiate_project_startup')?.actor ?? null;
  const startupRounds = startup?.rounds?.length
    ? startup.rounds
    : startup?.records?.length
      ? [{ round: startup.round, records: startup.records }]
      : [];
  const startupPercent = startupTotal ? Math.round((startupConfirmed / startupTotal) * 100) : 0;
  const activeChange = changes.find((change) => change.status === 'reviewing') ?? null;
  const activeChangeNode = activeChange?.activeNode ?? null;
  const activeChangeTypes = activeChange
    ? [...new Set(activeChange.items.map((item) => item.typeLabel))]
    : [];
  const changePercent = activeChange?.nodeCount
    ? Math.round((activeChange.decidedCount / activeChange.nodeCount) * 100)
    : 0;
  const canDecideChange = Boolean(
    activeChangeNode && actor?.name && activeChangeNode.reviewers.includes(actor.name)
  );
  const canWithdrawChange = Boolean(activeChange && actor?.name && activeChange.applicant === actor.name);
  /** 服务端派生子状态；旧响应缺失时按在途数据回退 */
  const subState = project.subState ?? (startupActive ? 'startup_confirming' : null);
  const startupConfirming = subState === 'startup_confirming';
  const canWithdrawStartup = Boolean(
    startupConfirming && actor?.name && (project.owner === actor.name || startupInitiator === actor.name)
  );
  const changeReviewing = subState === 'change_reviewing';
  const hasReviewingChange = Boolean(project.changeReviewing) || Boolean(activeChange);
  /** 当前任务：仅进行中且无在途审批时展示；审批中/规划中/已完成/已中止都不渲染 */
  const showCurrentTasks =
    project.status === 'in_progress' && !startupConfirming && !changeReviewing && !hasReviewingChange;
  /**
   * 状态徽标只保留一个非常规流程态（启动确认中 / 变更审批中 / 规划中 / 已暂停 / 已中止 / 已完成），
   * 基础态「进行中」由标题水印表达，不再与子状态用「 · 」拼成一条；健康度由独立徽标表达。
   */
  const flowLabel = startupConfirming
    ? '启动确认中'
    : changeReviewing
      ? '变更审批中'
      : PROJECT_STATUS_META[project.status]?.label || project.status;
  /**
   * 标题卡状态徽标的色调只随流程状态：
   * 进行中恒取主状态的 info，不跟随健康度的 warning/danger；
   * 启动确认中 / 变更审批中取 warning；其余沿用子状态色或主状态色。
   */
  const flowTone: Tone =
    startupConfirming || changeReviewing
      ? 'warning'
      : project.status === 'in_progress'
        ? PROJECT_STATUS_META.in_progress.tone
        : (project.subStateTone as Tone | undefined) ||
          PROJECT_STATUS_META[project.status]?.tone ||
          'neutral';
  /** 水印只取主状态短词，子状态留在徽标；色调与状态徽标同一套 */
  const watermarkLabel = PROJECT_STATUS_META[project.status]?.label || project.status;
  const watermarkTone = flowTone;
  /** 启动确认文案按身份分句：待确认人 / 项目负责人 / 其他成员各一句，避免同一句话对谁都适用 */
  const startupIdentityNote = !startupConfirming
    ? ''
    : needsStartupConfirm
      ? '你有待确认的启动邀请，可先调整自己负责的任务内容与日期，再确认启动。'
      : startupAutoConfirmed
        ? '你是项目负责人，你负责的任务已自动确认；其余责任人的确认进度见下方。'
        : startupInvite?.status === 'confirmed'
          ? '你已确认启动，等待其余任务责任人确认。'
          : project.owner === actor?.name
            ? '你是项目负责人，本轮由各任务责任人确认启动；确认情况见下方列表。'
            : '本轮由各任务责任人确认启动，你可以在下方查看确认进度。';
  const stageNote = startupConfirming
    ? '本轮由任务责任人核对任务内容与日期，全部确认后转入「进行中」。'
    : changeReviewing
      ? '项目已启动，当前有项目变更在审批中；审批链全部通过后变更才会生效。'
      : LIFECYCLE_NOTES[project.status]?.body ?? '';
  /** 进行中且无在途审批时不再渲染阶段说明；其余分支仍需展示，空容器一并移除 */
  const showFlowDetails = Boolean(
    stageNote ||
      startupIdentityNote ||
      startupConfirming ||
      changeReviewing ||
      activeChange ||
      hasReviewingChange ||
      project.status === 'completed' ||
      project.status === 'aborted' ||
      project.status === 'on_hold'
  );
  /** 点检禁用原因：与后端 409 文案保持一致 */
  const checkinBlockedReason =
    project.status === 'in_progress'
      ? startupConfirming
        ? '启动确认未完成，暂不能点检任务'
        : changeReviewing
          ? '变更审批中，暂不能点检任务'
          : ''
      : '';
  const checkinAllowed = !isPlanning && !isClosed && !checkinBlockedReason;
  /** 点检入口统一判定：与后端 POST /api/tasks/:id/checkins 三层校验一致——角色权限、任务责任人/项目负责人、项目状态 */
  const canCheckinTask = (task: Task) =>
    checkinAllowed &&
    can('project:checkin') &&
    (assigneeNames(task).includes(actor?.name ?? '') || isProjectOwner);
  /** 跳转任务列的入口只在至少有一个可点检任务时出现，避免无权限时给出无效 CTA */
  const hasCheckinTask = leaves.some(canCheckinTask);
  const canCreateChange = Boolean(
    isProjectOwner &&
      !isPlanning &&
      project.status !== 'completed' &&
      !startupConfirming &&
      !activeChange
  );

  /** 项目历程：按项目编号可聚合的留痕，按时间倒序；无留痕的节点不造假，直接不渲染 */
  const journeyEvents: JourneyEvent[] = [];
  const creationSource = mergedRequirements.length
    ? `合并立项 · 合并 ${mergedRequirements.length} 条需求（${mergedRequirements.map((item) => item.code).join('、')}）`
    : project.requirementId
      ? `需求转项目 · ${project.requirementCode ?? '需求'}${project.requirementTitle ? `「${project.requirementTitle}」` : ''}`
      : '手工创建';
  /** 任务只有 createdAt / updatedAt，没有操作人留痕：创建时生成的结构并入创建记录，不再单独成条 */
  const allTaskNodes: Task[] = [];
  const collectTaskNodes = (list: Task[]) => {
    list.forEach((task) => {
      allTaskNodes.push(task);
      if (task.children?.length) collectTaskNodes(task.children);
    });
  };
  collectTaskNodes(project.tasks ?? []);
  const projectStartAt = new Date(project.createdAt).getTime();
  const initialTasks = allTaskNodes.filter(
    (task) => Math.abs(new Date(task.createdAt).getTime() - projectStartAt) <= 10 * 60 * 1000
  );
  journeyEvents.push({
    key: 'project-create',
    category: '项目创建',
    tone: 'neutral',
    title: '项目创建',
    actor: '未留痕',
    time: project.createdAt,
    detail: `来源：${creationSource}${initialTasks.length ? ` · 含 ${initialTasks.length} 项初始任务` : ''}`
  });

  const linked = linkedRequirement?.requirement;
  const linkedNodes = linkedRequirement?.reviewNodes ?? [];
  if (linked?.reviewedAt) {
    const reviewMeta = REQUIREMENT_STATUS_META[linked.status];
    const decidedCount = linkedNodes.filter(
      (node) => node.decision === 'approved' || node.decision === 'rejected' || node.decision === 'notified'
    ).length;
    const allAborted =
      linkedNodes.length > 0 &&
      linkedNodes.every((node) => node.decision === 'aborted' || node.decision === 'skipped');
    const pendingNode = linkedNodes.find((node) => node.decision === 'pending');
    journeyEvents.push({
      key: `requirement-${linked.id}`,
      category: '需求评审',
      tone: reviewMeta.tone,
      title: `需求评审 · ${linked.code}`,
      actor: linked.reviewer ?? '未留痕',
      time: linked.reviewedAt,
      statusLabel: reviewMeta.label,
      statusTone: reviewMeta.tone,
      summary: linkedNodes.length
        ? `${linkedNodes.length} 个评审节点 · ${
            allAborted ? '原评审链已中止' : `已决 ${decidedCount}`
          }${pendingNode ? ` · 当前节点 ${pendingNode.roleLabel}` : ''}`
        : undefined,
      detail: linked.reviewNote || `需求「${linked.title}」评审结论：${reviewMeta.label}`,
      nodes: linkedNodes.length ? reviewJourneyNodes(linkedNodes) : undefined,
      notifiers: linkedRequirement?.notifiers ?? []
    });
  }

  /** 后续新增/拆解/编辑的任务按更新时间聚合；创建时生成的初始任务已并入项目创建记录 */
  const changedTasks = allTaskNodes.filter((task) => {
    const createdAt = new Date(task.createdAt).getTime();
    const updatedAt = new Date(task.updatedAt).getTime();
    return Math.abs(createdAt - projectStartAt) > 10 * 60 * 1000 || updatedAt - createdAt > 60 * 1000;
  });
  if (changedTasks.length) {
    const latestUpdate = changedTasks
      .map((task) => task.updatedAt)
      .sort((a, b) => b.localeCompare(a))[0];
    journeyEvents.push({
      key: 'task-change',
      category: '任务结构',
      tone: 'neutral',
      title: `任务结构变更 · ${changedTasks.length} 项`,
      actor: '未留痕',
      time: latestUpdate,
      detail: `记录到新增/拆解/编辑的任务：${changedTasks
        .slice(0, 4)
        .map((task) => `${task.wbs ? `${task.wbs} ` : ''}${task.title}`)
        .join('、')}${changedTasks.length > 4 ? ` 等 ${changedTasks.length} 项` : ''}。任务删除暂无留痕，未计入`
    });
  }

  /** 启动确认按轮次聚合为父记录：审计事件按 detail 里的「第 N 轮」归组，自动确认事件跟随最近的发起轮次 */
  const auditsByRound = new Map<number, typeof startupEvents>();
  let currentRound = 0;
  startupEvents.forEach((event) => {
    const roundMatch = /第\s*(\d+)\s*轮/.exec(event.detail);
    if (roundMatch) currentRound = Number(roundMatch[1]);
    if (!currentRound) return;
    auditsByRound.set(currentRound, [...(auditsByRound.get(currentRound) ?? []), event]);
  });
  const startupTaskCounts = new Map<string, number>();
  leaves.forEach((task) =>
    assigneeNames(task).forEach((name) =>
      startupTaskCounts.set(name, (startupTaskCounts.get(name) ?? 0) + 1)
    )
  );
  const consumedStartupAudits = new Set<number>();

  startupRounds.forEach(({ round, records }) => {
    const audits = [...(auditsByRound.get(round) ?? [])].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );
    audits.forEach((event) => consumedStartupAudits.add(event.id));
    const initiate = audits.find((event) => event.action === 'initiate_project_startup');
    const autoCount = records.filter(
      (record) => record.status === 'confirmed' && record.comment.includes('自动确认')
    ).length;
    const manualConfirmed = records.filter(
      (record) => record.status === 'confirmed' && !record.comment.includes('自动确认')
    ).length;
    const pendingRecords = records.filter((record) => record.status === 'pending');
    const rejectedRecords = records.filter((record) => record.status === 'rejected');
    const cancelledRecords = records.filter((record) => record.status === 'cancelled');
    const withdrawn = audits.some((event) => event.action === 'withdraw_project_startup');
    const launched = audits.some(
      (event) =>
        event.action === 'startup_completed' ||
        event.action === 'auto_launch_project' ||
        event.action === 'launch_project'
    );
    const rejected = rejectedRecords.length > 0;
    const allConfirmed = records.length > 0 && records.every((record) => record.status === 'confirmed');
    const status: { label: string; tone: Tone } = rejected
      ? { label: '已拒绝', tone: 'danger' }
      : withdrawn
        ? { label: '已撤回', tone: 'neutral' }
        : launched && allConfirmed
          ? { label: '启动完成', tone: 'success' }
          : allConfirmed
            ? { label: '已全部确认', tone: 'success' }
            : pendingRecords.length
              ? { label: '启动确认中', tone: 'warning' }
              : { label: '已结束', tone: 'neutral' };
    const withdrawAudit = audits.find((event) => event.action === 'withdraw_project_startup');
    const conclusion = rejected
      ? `本轮因 ${rejectedRecords[0].ownerName} 拒绝而终止${
          rejectedRecords[0].comment ? `：${rejectedRecords[0].comment}` : ''
        }，其余 ${cancelledRecords.length} 位责任人已终止，项目状态回退为「规划中」`
      : withdrawn
        ? `由 ${withdrawAudit?.actor ?? '发起人'} 撤回，${cancelledRecords.length} 位待确认责任人已终止，项目状态回退为「规划中」`
        : launched
          ? '全部责任人已确认，启动完成，项目保持「进行中」，锁定周期'
          : pendingRecords.length
            ? `项目已进入「进行中 · 启动确认中」，等待 ${pendingRecords.map((record) => record.ownerName).join('、')} 确认`
            : '本轮全部责任人已确认';
    const summary = `邀请 ${records.length} 位责任人 · ${autoCount} 人自动确认 · ${manualConfirmed} 人已确认${
      pendingRecords.length ? ` · ${pendingRecords.length} 人待确认` : ''
    }${rejectedRecords.length ? ` · ${rejectedRecords.length} 人拒绝` : ''}${
      cancelledRecords.length ? ` · ${cancelledRecords.length} 人已终止` : ''
    }`;
    journeyEvents.push({
      key: `startup-round-${round}`,
      category: '启动确认',
      tone: rejected ? 'danger' : withdrawn ? 'neutral' : 'info',
      title: `启动确认 · 第 ${round} 轮`,
      actor: initiate?.actor ?? '未留痕',
      time: initiate?.createdAt ?? records[0]?.createdAt ?? project.createdAt,
      statusLabel: status.label,
      statusTone: status.tone,
      summary,
      detail: conclusion,
      nodes: [
        ...startupJourneyNodes(records, startupTaskCounts),
        ...reminderJourneyNodes(
          audits.filter((event) => event.action === 'remind_project_startup'),
          `startup-${round}-reminder`,
          records.length
        )
      ]
    });
  });

  /** 未归入某轮的审计（历史数据缺记录）保留为简洁事件，避免丢留痕 */
  startupEvents
    .filter((event) => !consumedStartupAudits.has(event.id))
    .forEach((event) => {
      const roundMatch = /第\s*(\d+)\s*轮/.exec(event.detail);
      journeyEvents.push({
        key: `startup-${event.id}`,
        category: '启动确认',
        tone: event.actionTone,
        title: `${event.actionLabel}${roundMatch ? `（第 ${roundMatch[1]} 轮）` : ''}`,
        actor: event.actor,
        time: event.createdAt,
        detail: event.detail
      });
    });

  /** 项目变更：一条变更一个父记录，审批/通知节点作为子节点；生效、撤回放进状态与结论行，不再单独占时间线 */
  changes.forEach((change) => {
    const itemSummary = change.items.map((item) => item.summary).join('；');
    const restart = change.items.some(
      (item) =>
        item.summary.includes('重启项目') ||
        (item.type === 'project_status' && item.payload?.status === 'planning')
    );
    journeyEvents.push({
      key: `change-${change.id}`,
      category: '项目变更',
      tone:
        change.status === 'rejected'
          ? 'danger'
          : change.status === 'reviewing'
            ? 'warning'
            : change.status === 'approved'
              ? 'success'
              : 'neutral',
      title: `项目变更 · ${change.code}${restart ? ' · 重启项目' : ''}`,
      actor: change.applicant,
      time: change.createdAt,
      statusLabel: change.statusMeta.label,
      statusTone: change.statusMeta.tone,
      summary: `${change.nodeCount} 个节点 · 已决 ${change.decidedCount}${
        change.activeNode ? ` · 当前节点 ${change.activeNode.roleLabel}` : ''
      }`,
      detail: `变更项 ${change.items.length} 条：${itemSummary}。原因：${change.reason || '未填写'}${
        change.appliedAt ? `；生效于 ${formatShortDateTime(change.appliedAt)}` : ''
      }${restart && change.status === 'approved' ? '；重启结论：已中止 → 规划中' : ''}${
        change.status === 'withdrawn' && change.finishedAt
          ? `；撤回于 ${formatShortDateTime(change.finishedAt)}`
          : ''
      }`,
      nodes: [
        ...changeJourneyNodes(change),
        ...reminderJourneyNodes(change.reminders ?? [], `change-${change.id}-reminder`, change.nodes.length)
      ],
      notifiers: change.notifierMembers.map((member) => member.name)
    });
  });

  const journeySorted = [...journeyEvents].sort((a, b) => {
    const timeDiff = b.time.localeCompare(a.time);
    return timeDiff !== 0 ? timeDiff : b.key.localeCompare(a.key);
  });
  const handleTaskSaved = () => {
    reload();
  };

  /** 发起项目变更入口统一走这里：互斥与状态判定以后端 changeGuard 为准，冲突时只提示原因 */
  const changeBlockReason = project.changeGuard?.reason ?? '';
  /** 已中止项目可通过「重启项目」预设状态变更项，审批通过后回到规划中 */
  const requestChange = () => {
    if (changeBlockReason) {
      toast(changeBlockReason);
      return;
    }
    setPresetChangeStatus(undefined);
    setChangeModalOpen(true);
  };
  const requestRestart = () => {
    if (!isProjectOwner) {
      toast('只有项目负责人可以发起重启项目变更');
      return;
    }
    if (!canCreateChange) {
      toast(changeBlockReason || '当前存在在途变更，请先完成或撤回');
      return;
    }
    setPresetChangeStatus('planning');
    setChangeModalOpen(true);
  };

  /** 规划期项目负责人可直接删除任务；已启动项目的删除仍走项目变更 */
  const deleteTask = async (task: Task) => {
    if (!window.confirm(`确定删除任务「${task.title}」？删除后不可恢复。`)) return;
    try {
      await api.deleteTask(task.id);
      toast(`已删除任务「${task.title}」`);
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    }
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

  /** 概览卡与「项目文档」tab 共用同一行渲染：字段、下载/打开与删除权限只维护一份 */
  const renderDocumentRow = (doc: ProjectDocument) => {
    const Icon = docIcon(doc.kind);
    const href = doc.docStored
      ? doc.source === 'requirement'
        ? requirementDocUrl(doc.docStored)
        : projectDocUrl(doc.docStored)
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
        {isProjectOwner && !isClosed && doc.source === 'project' ? (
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
  };

  const confirmStartup = async () => {
    setStartupBusy('confirm');
    try {
      const result = await api.confirmProjectStartup(project.id);
      toast(
        result.launched
          ? '全部任务责任人已确认，启动完成，项目转为「进行中」'
          : `已确认启动，仍有 ${result.startup.pending} 位责任人待确认`
      );
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
      reload();
    } finally {
      setStartupBusy('');
    }
  };

  const rejectStartup = async () => {
    if (!rejectReason.trim()) {
      toast('请填写拒绝启动的原因');
      return;
    }
    setStartupBusy('reject');
    try {
      await api.rejectProjectStartup(project.id, rejectReason.trim());
      toast('已拒绝本次启动，项目已回退到「规划中」，已通知项目负责人');
      setRejectOpen(false);
      setRejectReason('');
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setStartupBusy('');
    }
  };

  const withdrawStartup = async () => {
    setStartupBusy('withdraw');
    try {
      await api.withdrawProjectStartup(project.id);
      toast('已撤回本次启动确认，项目已回退到「规划中」');
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setStartupBusy('');
    }
  };

  /** 发起启动确认的人提醒某位待确认的任务责任人 */
  const remindStartupOwner = async (record: ProjectStartupRecord) => {
    setReminding(`startup-${record.id}`);
    try {
      const result = await api.remindProjectStartup(project.id, record.ownerName);
      toast(result.message);
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setReminding(null);
    }
  };

  /** 项目变更申请人提醒当前节点审批人 */
  const remindChangeApprovers = async () => {
    if (!activeChange) return;
    setReminding('change');
    try {
      const result = await api.remindProjectChange(activeChange.id);
      toast(result.message);
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setReminding(null);
    }
  };

  /** 页头只放当前最该做的一件事：主操作 + 至多一个次操作；破坏性/中断类操作（撤回）一律用描边次按钮 */
  const headerActionButtons: JSX.Element[] = [];
  if (isProjectManager && isPlanning && !startupActive) {
    headerActionButtons.push(
      <button className="btn btn-primary btn-sm" key="header-launch" onClick={() => setLaunchOpen(true)}>
        <Play size={13} /> 启动项目
      </button>
    );
  }
  if (startupConfirming) {
    // 确认启动统一收口到「当前状态」卡底部；页头只保留负责人/发起人的撤回入口
    if (canWithdrawStartup) {
      headerActionButtons.push(
        <button
          className="btn btn-secondary btn-sm"
          key="header-withdraw-startup"
          onClick={withdrawStartup}
          disabled={startupBusy === 'withdraw'}
        >
          <Undo2 size={13} /> 撤回启动确认
        </button>
      );
    }
  }
  if (project.status === 'in_progress' && !startupConfirming) {
    if (changeReviewing) {
      if (canWithdrawChange) {
        headerActionButtons.push(
          <button
            className="btn btn-secondary btn-sm"
            key="header-withdraw-change"
            onClick={async () => {
              try {
                await api.withdrawChange(activeChange!.id);
                toast('已撤回本次项目变更');
                reload();
              } catch (requestError) {
                toast((requestError as Error).message, 'error');
              }
            }}
          >
            <Undo2 size={13} /> 撤回变更
          </button>
        );
      }
    } else if (canCreateChange) {
      headerActionButtons.push(
        <button className="btn btn-primary btn-sm" key="header-change" onClick={requestChange}>
          <GitCompareArrows size={13} /> 发起项目变更
        </button>
      );
    }
  }
  if (project.status === 'on_hold' && canCreateChange) {
    headerActionButtons.push(
      <button className="btn btn-primary btn-sm" key="header-change" onClick={requestChange}>
        <GitCompareArrows size={13} /> 发起项目变更
      </button>
    );
  }
  if (project.status === 'aborted' && isProjectOwner && canCreateChange) {
    headerActionButtons.push(
      <button className="btn btn-primary btn-sm" key="header-restart" onClick={requestRestart}>
        <RefreshCw size={13} /> 重启项目
      </button>,
      <button className="btn btn-secondary btn-sm" key="header-change" onClick={requestChange}>
        <GitCompareArrows size={13} /> 发起项目变更
      </button>
    );
  }

  /** 当前登录人在这个项目里的角色，与「负责人」区分，避免元信息行重复 */
  const viewerRoleLabel = actor?.dataScope === 'all'
    ? (project.owner === actor?.name ? '项目负责人' : '管理员')
    : project.owner === actor?.name
      ? '项目负责人'
      : isProjectManager
        ? '项目经理'
        : '项目成员';

  const dateGroups = createDateGroups(data.checkins);

  /** 概览卡正文：仅展示非空字段，避免渲染空标题 */
  const briefDescription = (project.description ?? '').trim();
  const briefGoal = (project.goal ?? '').trim();

  return (
    <div className="page project-detail-page">
      <Link to="/projects" className="back-link">
        <ArrowLeft size={14} /> 返回项目列表
      </Link>

      <section className="detail-hero detail-title-card project-title-card">
        <div className="detail-hero-main">
          <span className={`title-watermark tone-${watermarkTone}`} aria-hidden="true">
            {watermarkLabel}
          </span>
          <div className="detail-hero-badges">
            <span className="detail-code">{project.code}</span>
            <ProjectStatusBadge status={project.status} label={flowLabel} tone={flowTone} />
            <PriorityBadge priority={project.priority} />
            {/* 逾期已由下方「已逾期 N 天」表达，健康度不再重复出徽标 */}
            {project.health.key !== 'delayed' ? <HealthBadge health={project.health} /> : null}
          </div>
          <h1 className="detail-hero-title">{project.name}</h1>
          <div className="detail-hero-meta">
            <span className="owner-chip">
              <Avatar name={project.owner} size={23} />
              {project.owner} · 负责人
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
            <span className="meta-divider" />
            <span>我的角色：{viewerRoleLabel}</span>
          </div>
        </div>
        <aside className="detail-hero-rail">
          <div className="detail-hero-actions">
            <Link className="btn btn-secondary" to={`/projects/${project.id}/cockpit`}>
              <Activity size={14} />
              驾驶舱
            </Link>
            {headerActionButtons}
          </div>
        </aside>
      </section>

      <Tabs
        ariaLabel="项目详情视图"
        items={[
          { key: 'overview', label: '项目概览' },
          { key: 'tasks', label: '任务分解', count: taskStats.total },
          { key: 'checkins', label: '点检记录', count: data.checkins.length },
          { key: 'documents', label: '项目文档', count: documents.length },
          { key: 'journey', label: '项目历程', count: journeySorted.length }
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'overview' && (
        <>
      <section className="panel work-metrics-panel">
        <div className="panel-header detail-section-head detail-card-head">
          <div className="detail-card-head-copy">
            <h2 className="panel-title">执行与基线</h2>
            <p>进度由叶子任务按 BAC 加权汇总；自报与确认分离，验收通过后才计入 100%</p>
          </div>
        </div>
        <div className="work-metrics-grid">
          <div className="work-metric">
            <span>BAC 总工时</span>
            <strong>{project.bacHours ?? 0}h</strong>
          </div>
          <div className="work-metric">
            <span>已发生 AC</span>
            <strong>{project.acHours ?? 0}h</strong>
          </div>
          <div className="work-metric">
            <span>剩余工时</span>
            <strong>{project.remainingHours ?? 0}h</strong>
          </div>
          <div className="work-metric">
            <span>自报进度</span>
            <strong>{project.selfProgress ?? 0}%</strong>
          </div>
          <div className="work-metric is-accent">
            <span>确认进度</span>
            <strong>{project.confirmedProgress ?? project.progress}%</strong>
          </div>
          <div className="work-metric">
            <span>验收待办</span>
            <strong>{project.acceptanceSummary?.pending ?? 0}</strong>
          </div>
        </div>
        <div className="work-metrics-foot">
          {project.baseline?.lockedAt ? (
            <span className="work-baseline-locked">
              基线已锁定 · 完成日期 {formatDate(project.baseline.finishDate || '', true)} · BAC{' '}
              {project.baseline.bacHours ?? 0}h
            </span>
          ) : (
            <>
              <span className="work-baseline-hint">尚未提交基线，计划调整暂不受控</span>
              {can('project:settings') && (
                <button className="btn btn-secondary btn-sm" onClick={submitBaseline} disabled={baselineBusy}>
                  {baselineBusy ? <Spinner size={13} /> : <Flag size={13} />} 提交基线
                </button>
              )}
            </>
          )}
        </div>
        {(data.pendingAcceptances || []).length > 0 && (
          <div className="acceptance-review">
            <div className="acceptance-review-title">待验收任务</div>
            {data.pendingAcceptances.map((item) => (
              <div key={item.id} className="acceptance-row">
                <div className="acceptance-copy">
                  <strong>{item.taskTitle}</strong>
                  <span>
                    {item.applicant} 申请 · {formatDate(item.appliedAt, true)}
                    {item.evidence?.length ? ` · 证据 ${item.evidence.length} 条` : ''}
                  </span>
                </div>
                <div className="acceptance-actions">
                  <button
                    className="btn btn-ghost btn-sm"
                    disabled={acceptanceBusy === item.id}
                    onClick={() => decideTaskAcceptance(item.id, 'returned')}
                  >
                    退回
                  </button>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={acceptanceBusy === item.id}
                    onClick={() => decideTaskAcceptance(item.id, 'approved')}
                  >
                    验收通过
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel project-overview-card">
        <div className="panel-header detail-section-head detail-card-head">
          <div className="detail-card-head-row">
            <DetailKicker text="PROJECT BRIEF" />
          </div>
          <div className="detail-card-head-copy">
            <h2 className="panel-title">项目概述与目标</h2>
            <p>项目背景与期望达成的结果，作为概览页的起点</p>
          </div>
        </div>
        <div className="project-overview-body">
          {briefDescription ? (
            <div className="project-overview-block">
              <span className="paper-kicker">
                <b>01</b>
                <i>/</i>项目概述
              </span>
              <OverviewText text={briefDescription} />
            </div>
          ) : null}
          {briefGoal ? (
            <div className="project-overview-block">
              <span className="paper-kicker">
                <b>02</b>
                <i>/</i>项目目标
              </span>
              <OverviewText text={briefGoal} />
            </div>
          ) : null}
          {!briefDescription && !briefGoal ? (
            <p className="project-overview-empty">尚未填写项目概述与目标，可在编辑项目中补充</p>
          ) : null}
          {linkedRequirements.length ? (
            <div className="project-overview-block">
              <span className="paper-kicker">
                <b>03</b>
                <i>/</i>关联需求
              </span>
              <ul className="project-overview-requirements">
                {linkedRequirements.map((item) => (
                  <li key={`${item.merged ? 'merged' : 'main'}-${item.id}`}>
                    <Link
                      className="resource-row hover-card"
                      to={`/requirements/${item.id}`}
                      title={`${item.code} · ${item.title}`}
                    >
                      <span className="resource-row-icon" aria-hidden="true">
                        <FileText size={14} />
                      </span>
                      <span className="resource-row-copy">
                        <strong className="resource-row-title">{item.title}</strong>
                        <em className="resource-row-meta">{item.code}</em>
                      </span>
                      <span className="resource-row-tail">
                        {item.proposer ? (
                          <span className="resource-row-owner">
                            <Avatar name={item.proposer} size={18} />
                            <span className="resource-row-owner-name">{item.proposer}</span>
                          </span>
                        ) : null}
                        {item.expectedDate ? (
                          <i className="resource-row-date">
                            期望 {formatDate(item.expectedDate, true)}
                          </i>
                        ) : null}
                        <ExternalLink size={13} className="resource-row-open" aria-hidden="true" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </section>

      <section className="panel flow-card">
        <div className="panel-header detail-section-head detail-card-head">
          <div className="detail-card-head-row">
            <DetailKicker text="CURRENT STATUS" />
            <div className="detail-card-head-actions">
              <div className="flow-header-badge-row">
                {startupConfirming && hasReviewingChange ? (
                  <Badge tone="warning">变更审批中</Badge>
                ) : null}
                <HealthBadge health={project.health} className="flow-health-badge" dot />
              </div>
            </div>
          </div>
          <div className="detail-card-head-body">
            <div className="detail-card-head-copy">
              <h2 className="panel-title">当前状态</h2>
              <p>项目当前所处阶段与可执行的操作</p>
            </div>
            {visibleRiskItems.length > 0 ? (
              <ul className="flow-risk-list" aria-label="项目风险条目">
                {visibleRiskItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <li key={item.key}>
                      <button
                        type="button"
                        className={`flow-risk-item is-${item.tone}`}
                        title={`${item.label} ${item.count} 项，点击查看`}
                        onClick={() => jumpFromRisk(item.key)}
                      >
                        <Icon size={12} aria-hidden="true" />
                        <span>{item.label}</span>
                        <strong>{item.count}</strong>
                      </button>
                    </li>
                  );
                })}
                {riskOverflow > 0 ? (
                  <li className="flow-risk-more">另 {riskOverflow} 项</li>
                ) : null}
              </ul>
            ) : null}
          </div>
        </div>

        <div className="status-metrics">
          <div className="status-metric-block">
            <span className="status-metric-label">整体进度</span>
            {!hasProgressData ? (
              <p className="status-metric-empty">暂无进度数据</p>
            ) : (
              <div
                ref={progressRef}
                className={`status-progress${ringActive ? ` is-${ringActive}-active` : ''}`}
                role="group"
                aria-label={`整体进度：时间进度 ${timeProgress}%，实际进度 ${actualProgress}%，剩余 ${daysLeftText} 天`}
              >
                <div
                  className="status-progress-dial"
                  style={{ width: dialSize, height: dialSize }}
                  role="img"
                  aria-label={`双环图：外环时间进度 ${timeProgress}%，内环实际进度 ${actualProgress}%，内环颜色随健康度变化（当前为${project.health.label}）`}
                >
                  <EChart
                    className="status-progress-chart"
                    option={ringOption}
                    onReady={bindRingInteractions}
                  />
                  <strong>
                    <span className="status-progress-value">
                      {actualProgress}
                      <em>%</em>
                    </span>
                  </strong>
                </div>
                {ringTip && ringActive ? (
                  <span
                    className="status-ring-tip"
                    id="status-ring-tip"
                    role="tooltip"
                    style={
                      ringTip.alignRight
                        ? { right: 0, top: `${ringTip.y}px` }
                        : { left: `${ringTip.x}px`, top: `${ringTip.y}px` }
                    }
                  >
                    {ringTipSource === 'canvas' ? (
                      ringActive === 'plan' ? (
                        <span>
                          时间进度 <b>{timeProgress}%</b>
                        </span>
                      ) : (
                        <>
                          <span>
                            实际进度 <b>{actualProgress}%</b>
                          </span>
                          <span>
                            {ringDiff < 0
                              ? `低于时间进度 ${-ringDiff} 个百分点`
                              : ringDiff > 0
                                ? `领先时间进度 ${ringDiff} 个百分点`
                                : '与时间进度持平'}
                          </span>
                        </>
                      )
                    ) : (
                      <>
                        <span>
                          时间 <b>{timeProgress}%</b> · 实际 <b>{actualProgress}%</b>
                        </span>
                        <span>
                          差值 {ringDiff > 0 ? '+' : ''}
                          {ringDiff} 个百分点{ringDiff < 0 ? '（实际落后）' : ringDiff > 0 ? '（实际超前）' : ''}
                        </span>
                      </>
                    )}
                  </span>
                ) : null}
                <div className="status-progress-meta">
                  <button
                    type="button"
                    ref={planRowRef}
                    className={`status-progress-row is-plan${ringActive === 'plan' ? ' is-active' : ''}${ringActive === 'actual' ? ' is-dim' : ''}`}
                    aria-label={`时间进度 ${timeProgress}%`}
                    aria-describedby={ringActive ? 'status-ring-tip' : undefined}
                    onMouseEnter={(event) => {
                      setRingHover('plan');
                      showRingTip(event.currentTarget);
                    }}
                    onMouseLeave={() => {
                      setRingHover(null);
                      if (!ringFocus) setRingTip(null);
                    }}
                    onFocus={(event) => {
                      setRingFocus('plan');
                      showRingTip(event.currentTarget);
                    }}
                    onBlur={() => {
                      setRingFocus(null);
                      if (!ringHover) setRingTip(null);
                    }}
                  >
                    <i className="is-plan" />
                    时间 <b>{timeProgress}%</b>
                  </button>
                  <button
                    type="button"
                    ref={actualRowRef}
                    className={`status-progress-row is-actual${ringActive === 'actual' ? ' is-active' : ''}${ringActive === 'plan' ? ' is-dim' : ''}`}
                    aria-label={`实际进度 ${actualProgress}%`}
                    aria-describedby={ringActive ? 'status-ring-tip' : undefined}
                    onMouseEnter={(event) => {
                      setRingHover('actual');
                      showRingTip(event.currentTarget);
                    }}
                    onMouseLeave={() => {
                      setRingHover(null);
                      if (!ringFocus) setRingTip(null);
                    }}
                    onFocus={(event) => {
                      setRingFocus('actual');
                      showRingTip(event.currentTarget);
                    }}
                    onBlur={() => {
                      setRingFocus(null);
                      if (!ringHover) setRingTip(null);
                    }}
                  >
                    <i className="is-actual" style={{ background: actualRingColor }} />
                    实际 <b>{actualProgress}%</b>
                  </button>
                  <span className="status-progress-extra">剩余 {daysLeftText} 天</span>
                  {progressOverLimit ? (
                    <span className="status-progress-over">超 100%，满环绘制</span>
                  ) : null}
                </div>
              </div>
            )}
          </div>

          <div className="status-metric-block">
            <span className="status-metric-label">任务分布</span>
            {taskStats.total === 0 ? (
              <p className="status-metric-empty">暂无任务数据</p>
            ) : (
              <div className="status-distribution">
                <div
                  className="status-donut"
                  style={{ width: dialSize, height: dialSize }}
                  role="img"
                  aria-label={`任务共 ${taskStats.total} 项，已完成 ${taskStats.done} 项（${distributionPercents[0]}%），进行中正常 ${inProgressNormal} 项（${distributionPercents[1]}%），进行中逾期 ${inProgressOverdue} 项（${distributionPercents[2]}%），待开始 ${taskStats.todo} 项（${distributionPercents[3]}%）`}
                >
                  <EChart
                    className="status-donut-chart"
                    option={distributionOption}
                    onReady={(chart) => {
                      pieChartRef.current = chart;
                      chart.on('mouseover', (params) => {
                        const key = sliceKeysRef.current[params.dataIndex];
                        if (key) setActiveSlice(key);
                      });
                      chart.on('globalout', () => setActiveSlice(null));
                      chart.on('click', (params) => {
                        const key = sliceKeysRef.current[params.dataIndex];
                        if (key) jumpRef.current(key);
                      });
                    }}
                  />
                  <strong aria-hidden="true">
                    {taskStats.total}
                    <em>任务总数</em>
                  </strong>
                </div>
                <div className="status-legend">
                  {distributionSegments.map((segment, index) => (
                    <button
                      key={segment.key}
                      type="button"
                      className={`status-legend-row is-${segment.key}${activeSlice === segment.key ? ' is-active' : ''}`}
                      aria-label={`${segment.label} ${segment.count} 项，占 ${distributionPercents[index]}%，点击在任务分解中定位`}
                      onMouseEnter={() => highlightSlice(segment)}
                      onMouseLeave={clearSlice}
                      onFocus={() => highlightSlice(segment)}
                      onBlur={clearSlice}
                      onClick={() => jumpToTaskGroup(segment.key)}
                    >
                      <i className={`is-${segment.key}`} />
                      <span>{segment.label}</span>
                      <b>{segment.count}</b>
                      <em>{distributionPercents[index]}%</em>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="status-metric-block is-burndown">
            <div className="status-burndown-head">
              <span className="status-metric-label">任务燃尽</span>
              {burndown && burndownOption ? (
                <span className="status-burndown-legend" aria-hidden="true">
                  <span className="status-burndown-key is-ideal">
                    <i />
                    理想
                  </span>
                  {burndown.hasHistory ? (
                    <span className="status-burndown-key is-actual">
                      <i />
                      实际
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>
            {taskStats.total === 0 ? (
              <p className="status-metric-empty">暂无任务数据，无法生成燃尽图</p>
            ) : !burndown || !burndownOption ? (
              <p className="status-metric-empty">任务缺少计划日期，暂无燃尽基线</p>
            ) : (
              <>
                <div
                  className="status-burndown-chart"
                  role="img"
                  aria-label={`任务燃尽：共 ${burndown.total} 项，计划 ${burndown.planStart} 至 ${burndown.planEnd} 由 ${burndown.total} 项降至 0；${
                    burndown.hasHistory
                      ? `实际线按 ${burndown.recordedDone} 条点检完成记录阶梯下降`
                      : '暂无点检完成记录，仅显示理想线'
                  }`}
                >
                  <EChart className="status-burndown-canvas" option={burndownOption} />
                </div>
                <p className="status-burndown-note">
                  {burndown.hasHistory
                    ? `实际线按点检中首次达成 100% 的日期还原${
                        burndown.doneWithoutRecord
                          ? `；另有 ${burndown.doneWithoutRecord} 项已完成任务无完成留痕，未计入`
                          : ''
                      }。`
                    : `暂无点检完成记录，仅显示理想线${
                        burndown.doneWithoutRecord
                          ? `；已有 ${burndown.doneWithoutRecord} 项任务完成但无完成留痕，无法还原时点`
                          : ''
                      }。`}
                </p>
              </>
            )}
          </div>

        </div>

        {showCurrentTasks && currentTasks.length ? (
          <div className="status-current-tasks">
            <div className="status-current-head">
              <span className="status-metric-label">当前任务</span>
            </div>
            <ul className="status-current-list">
              {visibleCurrentTaskRows.map(({ task, deadline }) => {
                // 与任务分解表格同一判定：有权限点检，无权限则跳到任务分解定位该行
                const canCheckin = canCheckinTask(task);
                const content = (
                  <>
                    <div className="status-current-main">
                      <span className="status-current-wbs">{task.wbs}</span>
                      <strong className="status-current-title" title={task.title}>
                        {task.title}
                      </strong>
                      <span className="status-current-owner">
                        <TaskOwnersChip task={task} />
                      </span>
                      {deadline ? (
                        <span className="status-current-flags">
                          <TaskDeadlineBadge state={deadline} />
                          {deadline === 'overdue' ? (
                            <span className="status-current-due">
                              {task.dueDate ? `${formatDate(task.dueDate)} 截止` : '截止日期未设'}
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </div>
                    <div className="status-current-progress">
                      <span className="status-current-percent">{task.progress}%</span>
                      <span className="status-current-bar">
                        <ProgressBar
                          value={task.progress}
                          height={4}
                          tone={task.blocked ? 'danger' : 'info'}
                        />
                      </span>
                    </div>
                  </>
                );
                return (
                  <li key={task.id} className="status-current-item">
                    <OverviewTaskRow
                      task={task}
                      canCheckin={canCheckin}
                      onCheckin={openTaskDailyReport}
                      onLocateTask={locateTaskInTree}
                      className="status-current-row"
                      interactive={false}
                    >
                      {content}
                      {/* 行本身不可点：有权限给「点检」，无权限给「查看任务」定位到任务树 */}
                      <button
                        type="button"
                        className={`btn btn-sm status-current-action ${
                          canCheckin ? 'btn-secondary' : 'btn-ghost'
                        }`}
                        aria-label={canCheckin ? `写日报：${task.title}` : `查看任务：${task.title}`}
                        title={canCheckin ? `在日报中填报：${task.title}` : `查看任务：${task.title}`}
                        onClick={() => (canCheckin ? openTaskDailyReport(task) : locateTaskInTree(task.id))}
                      >
                        {canCheckin ? '写日报' : '查看任务'}
                      </button>
                    </OverviewTaskRow>
                  </li>
                );
              })}
            </ul>
            <CurrentTasksFooter
              total={currentTasks.length}
              onClick={() => openOverviewList('tasks', '.task-tree-panel')}
            />
          </div>
        ) : null}
        {Object.prototype.hasOwnProperty.call(PROJECT_STATUS_META, project.status) ? (
          showFlowDetails ? (
          <div className="flow-current">
            {stageNote ? (
              <div className="flow-stage">
                <p>
                  {stageNote}
                  {startupIdentityNote ? ` ${startupIdentityNote}` : ''}
                </p>
              </div>
            ) : startupIdentityNote ? (
              <div className="flow-stage">
                <p>{startupIdentityNote}</p>
              </div>
            ) : null}

            {startupConfirming ? (
              <>
                <div className="flow-progress-line">
                  <span>确认进度</span>
                  <strong>
                    {startupConfirmed}/{startupTotal}
                  </strong>
                </div>
                <ProgressBar value={startupPercent} height={5} tone="warning" />
                {(startup?.records ?? []).length ? (
                  <ol className="req-node-list flow-node-scroll">
                    {(startup?.records ?? []).map((record, index) => (
                      <StartupConfirmItem
                        key={record.id}
                        record={record}
                        index={index + 1}
                        isMine={record.ownerName === actor?.name && record.status === 'pending'}
                        tasks={project.tasks ?? []}
                        onAdjust={
                          record.ownerName === actor?.name ? () => setTab('tasks') : undefined
                        }
                        wait={
                          record.status === 'pending' && startup?.active ? (
                            <>
                              <span>
                                <Clock3 size={12} /> 已等待 {startup.waitingDays ?? 0} 天 · 自{' '}
                                {formatDateTime(startup.waitingSince ?? record.createdAt)}
                              </span>
                              {startup.initiator === actor?.name && actor?.name !== record.ownerName ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => remindStartupOwner(record)}
                                  disabled={reminding === `startup-${record.id}`}
                                >
                                  <BellRing size={13} />{' '}
                                  {reminding === `startup-${record.id}` ? '提醒中...' : '提醒审批人'}
                                </button>
                              ) : null}
                            </>
                          ) : null
                        }
                        actions={
                          record.ownerName === actor?.name && record.status === 'pending' ? (
                            <>
                              <button
                                className="btn btn-danger-ghost btn-sm req-node-action"
                                onClick={() => setRejectOpen(true)}
                                disabled={startupBusy === 'reject'}
                                aria-label="拒绝启动确认"
                                title="拒绝启动确认，需要填写原因"
                              >
                                <Ban size={13} /> 拒绝
                              </button>
                              <button
                                className="btn btn-primary btn-sm req-node-action"
                                onClick={confirmStartup}
                                disabled={startupBusy === 'confirm'}
                                aria-label="确认启动"
                                title="确认启动"
                              >
                                <CheckCircle2 size={13} />{' '}
                                {startupBusy === 'confirm' ? '确认中...' : '确认'}
                              </button>
                            </>
                          ) : null
                        }
                      />
                    ))}
                  </ol>
                ) : null}
              </>
            ) : activeChange ? (
              <>
                <div className="flow-change-line">
                  <span className="change-code">{activeChange.code}</span>
                  {activeChangeTypes.map((type) => (
                    <span className="change-item-type" key={type}>
                      {type}
                    </span>
                  ))}
                </div>
                <p className="flow-change-reason">{activeChange.reason}</p>
                <div className="flow-progress-line">
                  <span>审批进度</span>
                  <strong>
                    {activeChange.decidedCount}/{activeChange.nodeCount} 节点
                  </strong>
                </div>
                <ProgressBar value={changePercent} height={5} tone="warning" />
                {(activeChange.nodes ?? []).length ? (
                  <ol className="req-node-list flow-node-scroll">
                    {(activeChange.nodes ?? []).map((node) => (
                      <ChangeApprovalItem
                        key={node.id}
                        node={node}
                        isActive={node.id === activeChangeNode?.id}
                        wait={
                          node.decision === 'pending' && node.id === activeChangeNode?.id ? (
                            <>
                              <span>
                                <Clock3 size={12} /> 已等待 {activeChange.waitingDays ?? 0} 天 · 自{' '}
                                {formatDateTime(activeChange.waitingSince ?? activeChange.createdAt)}
                              </span>
                              {activeChange.applicant === actor?.name &&
                              !node.reviewers.includes(actor?.name ?? '') ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={remindChangeApprovers}
                                  disabled={reminding === 'change'}
                                >
                                  <BellRing size={13} />{' '}
                                  {reminding === 'change' ? '提醒中...' : '提醒审批人'}
                                </button>
                              ) : null}
                            </>
                          ) : null
                        }
                        action={
                          canDecideChange && node.id === activeChangeNode?.id ? (
                            <button
                              className="btn btn-primary btn-sm req-node-action"
                              onClick={() =>
                                setDecisionTarget({ changeId: activeChange.id, nodeId: node.id })
                              }
                            >
                              <ShieldCheck size={13} /> 去审批
                            </button>
                          ) : null
                        }
                      />
                    ))}
                  </ol>
                ) : null}
              </>
            ) : hasReviewingChange ? (
              /** 兜底：状态判定为变更审批中但没拿到节点时，不能留白，至少说明情况 */
              <div className="flow-info-line">
                <span>变更审批中</span>
                <strong>审批链加载中或暂不可见，请稍后刷新或联系项目负责人</strong>
              </div>
            ) : project.status === 'completed' || project.status === 'aborted' || project.status === 'on_hold' ? (
              <div className="flow-info-line">
                <span>状态更新时间</span>
                <strong>{formatShortDateTime(project.updatedAt)}</strong>
              </div>
            ) : null}
          </div>
          ) : null
        ) : (
          <div className="flow-current">
            <EmptyState
              compact
              icon={History}
              title="暂无状态信息"
              description="项目状态数据异常，请刷新页面或联系管理员。"
            />
          </div>
        )}
      </section>

        </>
      )}

      {tab === 'overview' && (
        <div className="project-overview-grid">
            <div className="overview-resources">
            <section className="panel project-docs-panel">
              <div className="panel-header detail-section-head detail-card-head">
                <div className="detail-card-head-row">
                  <DetailKicker text="DOCUMENTS" />
                  <div className="detail-card-head-actions">
                    {/* 入口图标与项目 Issue 卡统一为外链样式；行为仍是本页切页签 */}
                    <button
                      type="button"
                      className="detail-card-head-link"
                      aria-label="在项目文档页签查看全部项目文档"
                      title="在项目文档页签查看全部项目文档"
                      onClick={() => openOverviewList('documents', '.project-documents-panel')}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="detail-card-head-copy">
                  <div className="detail-card-head-title">
                    <h2 className="panel-title">项目文档</h2>
                    {documents.length > 0 && (
                      <span className="detail-card-head-count">{documents.length} 个文件</span>
                    )}
                  </div>
                  <p>需求文档自动汇总，设计方案与评审记录在这里留档</p>
                </div>
              </div>
              {documents.length ? (
                <div className="project-doc-list">
                  {documents.slice(0, OVERVIEW_LIST_LIMIT).map(renderDocumentRow)}
                </div>
              ) : (
                <EmptyState
                  icon={FileText}
                  compact
                  title="暂无项目文档"
                  description="需求随附文档会自动汇总到这里，设计方案与评审记录可在「项目文档」页签登记。"
                  action={
                    isProjectOwner && !isClosed ? (
                      <button className="btn btn-primary btn-sm" onClick={() => setDocModalOpen(true)}>
                        登记文档
                      </button>
                    ) : undefined
                  }
                />
              )}
            </section>

            {(project.status === 'completed' || releaseVersions.length > 0) && (
              <section className="panel project-release-panel">
                <div className="panel-header detail-section-head detail-card-head">
                  <div className="detail-card-head-row">
                    <DetailKicker text="RELEASES" />
                    <div className="detail-card-head-actions">
                      {/* 跨页入口：离开项目详情，进入工控软件管理列表并按本项目筛选 */}
                      <Link
                        to={`/software?project=${project.id}&projectName=${encodeURIComponent(project.name)}`}
                        className="detail-card-head-link"
                        aria-label="在工控软件管理查看本项目的上位机版本"
                        title="在工控软件管理查看本项目的上位机版本"
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                  <div className="detail-card-head-copy">
                    <div className="detail-card-head-title">
                      <h2 className="panel-title">上位机版本</h2>
                      {releaseVersions.length > 0 && (
                        <span className="detail-card-head-count">{releaseVersions.length} 个版本</span>
                      )}
                    </div>
                    <p>交付涉及上位机变更时提交新版本，关联后需求的交付阶段会显示版本号</p>
                  </div>
                </div>
                {releaseVersions.length ? (
                  <div className="project-release-list">
                    {releaseVersions.slice(0, OVERVIEW_LIST_LIMIT).map((item) => (
                      <Link className="project-release-row" key={item.id} to={`/software/${item.softwareId}`}>
                        <span className="project-release-icon">
                          <Package size={14} />
                        </span>
                        <div className="project-release-main">
                          <div className="project-release-title">
                            <strong>{item.softwareName}</strong>
                            <em>{item.version}</em>
                            <Badge tone={item.statusMeta.tone}>{item.statusMeta.label}</Badge>
                          </div>
                          {item.notes ? (
                            <p className="project-release-note" title={item.notes}>
                              {item.notes}
                            </p>
                          ) : null}
                          <span className="project-release-meta">
                            <TaskOwnersChip task={{ assignee: item.operator }} />
                            <span>
                              ·{' '}
                              {item.releasedAt
                                ? formatShortDateTime(item.releasedAt)
                                : `计划 ${formatDate(item.releaseDate)}`}
                            </span>
                          </span>
                        </div>
                        <ChevronRight size={16} aria-hidden="true" />
                      </Link>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    icon={Package}
                    compact
                    title="本次交付还没有关联上位机版本"
                    description="若交付内容涉及上位机程序变更，请选择上位机提交新版本并走版本评审；需求详情的交付阶段会自动显示版本号与发布时间。"
                    action={
                      can('software:version') ? (
                        <Link className="btn btn-primary btn-sm" to="/software">
                          提交新版本
                        </Link>
                      ) : undefined
                    }
                  />
                )}
              </section>
            )}
            </div>

            <section className="panel recent-checkins-panel overview-activity">
              <div className="panel-header detail-section-head detail-card-head">
                <div className="detail-card-head-row">
                  <DetailKicker text="RECENT CHECK-INS" />
                  <div className="detail-card-head-actions">
                    {/* 入口图标与项目 Issue 卡统一为外链样式；点击仍切到点检记录页签 */}
                    <button
                      type="button"
                      className="detail-card-head-link"
                      aria-label="在点检记录页签查看全部点检记录"
                      title="在点检记录页签查看全部点检记录"
                      onClick={() => openOverviewList('checkins', '.checkin-timeline-panel')}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="detail-card-head-copy">
                  <div className="detail-card-head-title">
                    <h2 className="panel-title">最近点检</h2>
                    {data.checkins.length > 0 && (
                      <span className="detail-card-head-count">{data.checkins.length} 条记录</span>
                    )}
                  </div>
                  <p>任务推进与风险变化的最新记录</p>
                </div>
              </div>
              {data.checkins.length === 0 ? (
                <EmptyState
                  icon={ClipboardCheck}
                  compact
                  title="暂无点检记录"
                  description={
                    hasCheckinTask
                      ? '进入任务分解，对执行中的任务记录第一次进展。'
                      : '查看任务分解，了解任务分工、负责人与当前进度。'
                  }
                  action={
                    hasCheckinTask ? (
                      <button className="btn btn-primary btn-sm" onClick={() => setTab('tasks')}>
                        开始第一次点检
                      </button>
                    ) : (
                      <button className="btn btn-secondary btn-sm" onClick={() => setTab('tasks')}>
                        查看任务分解
                      </button>
                    )
                  }
                />
              ) : (
                <div className="recent-checkin-list">
                  {data.checkins.slice(0, OVERVIEW_LIST_LIMIT).map((checkin) => (
                    <button
                      type="button"
                      className="recent-checkin-row"
                      key={checkin.id}
                      aria-label={`查看点检记录：${checkin.taskTitle}`}
                      title={`查看点检记录：${checkin.taskTitle}`}
                      onClick={() => locateCheckinRecord(checkin.id)}
                    >
                      <div className="recent-checkin-main">
                        <strong>{checkin.taskTitle}</strong>
                        <p>
                          <span className="recent-checkin-note">{checkin.note}</span>
                          {checkin.blocker ? (
                            <span className="recent-checkin-blocker">
                              <AlertTriangle size={11} /> {checkin.blocker}
                            </span>
                          ) : null}
                        </p>
                        <span className="recent-checkin-meta">
                          <TaskOwnersChip task={{ assignee: checkin.author }} />
                          <span>· {timeAgo(checkin.createdAt)}</span>
                          <em className="recent-checkin-delta">
                            +{checkin.progress - checkin.previousProgress}%
                            {checkin.previousProgress ? (
                              <span className="recent-checkin-delta-current">（当前 {checkin.progress}%）</span>
                            ) : null}
                          </em>
                        </span>
                      </div>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="panel daily-coverage-panel overview-activity">
              <div className="panel-header detail-section-head detail-card-head">
                <div className="detail-card-head-row">
                  <DetailKicker text="DAILY REPORTS" />
                  <div className="detail-card-head-actions">
                    <Link
                      to="/daily-reports"
                      className="detail-card-head-link"
                      aria-label="进入日报中心"
                      title="进入日报中心"
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </Link>
                  </div>
                </div>
                <div className="detail-card-head-copy">
                  <div className="detail-card-head-title">
                    <h2 className="panel-title">日报覆盖</h2>
                    <span className="detail-card-head-count">
                      近 {data.dailyCoverage.days.length} 天
                    </span>
                  </div>
                  <p>项目应报人按天提交情况，缺报与迟报集中呈现</p>
                </div>
              </div>

              <div className="daily-coverage-summary">
                <span>
                  <strong>{data.dailyCoverage.summary.expected}</strong> 应报人
                </span>
                <span className="is-success">
                  <strong>{data.dailyCoverage.summary.submittedToday}</strong> 今日已报
                </span>
                <span className="is-warning">
                  <strong>{data.dailyCoverage.summary.missingToday}</strong> 今日待提交
                </span>
                <span className="is-danger">
                  <strong>{data.dailyCoverage.summary.lateToday}</strong> 今日迟报
                </span>
              </div>

              <div className="daily-coverage-days">
                {[...data.dailyCoverage.days].reverse().map((day) => (
                  <div
                    className={`daily-coverage-day ${
                      day.complete ? 'is-complete' : day.missing.length ? 'is-missing' : ''
                    }`}
                    key={day.date}
                  >
                    <span className="coverage-date">
                      {formatDate(day.date)} {new Date(`${day.date}T00:00:00`).getDay() === 0 ? '周日' : `周${'一二三四五六'[new Date(`${day.date}T00:00:00`).getDay() - 1]}`}
                    </span>
                    <span className="coverage-state">
                      {day.submitted.length}/{day.expected.length} 已报
                      {day.late.length > 0 && ` · 迟报 ${day.late.length}`}
                    </span>
                    <div className="coverage-names">
                      {day.submitted.map((entry) => (
                        <span className={`coverage-chip ${entry.late ? 'is-late' : 'is-done'}`} key={entry.author}>
                          <Avatar name={entry.author} size={16} /> {entry.author}
                          {entry.late ? ' · 迟报' : ''}
                        </span>
                      ))}
                      {day.missing.map((name) => (
                        <span className="coverage-chip is-missing" key={name}>
                          <Avatar name={name} size={16} /> {name} · {day.pending ? '待提交' : '缺报'}
                        </span>
                      ))}
                      {!day.expected.length && <span className="coverage-empty">暂无应报人</span>}
                    </div>
                  </div>
                ))}
              </div>
            </section>

          <aside className="overview-attention">
            <section className={`panel risk-panel ${attentionItems.length ? 'has-risk' : ''}`}>
              <div className="panel-header detail-section-head detail-card-head">
                <div className="detail-card-head-row">
                  <DetailKicker text="ATTENTION" />
                  <div className="detail-card-head-actions">
                    {/* 入口图标与项目 Issue 卡统一为外链样式；关注事项由逾期/阻塞任务派生，点击切任务分解页签 */}
                    <button
                      type="button"
                      className="detail-card-head-link"
                      aria-label="在任务分解页签查看全部关注事项"
                      title="在任务分解页签查看全部关注事项"
                      onClick={() => openOverviewList('tasks', '.task-tree-panel')}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="detail-card-head-copy">
                  <div className="detail-card-head-title">
                    <h2 className="panel-title">关注事项</h2>
                    {attentionItems.length > 0 && (
                      <span className="detail-card-head-count">{attentionItems.length} 项</span>
                    )}
                  </div>
                  <p>阻塞、临期或已逾期任务会在这里集中呈现</p>
                </div>
              </div>
              {attentionItems.length ? (
                <div className="risk-list">
                  {visibleAttentionItems.map(({ task, reason }) => {
                    // 与任务分解表格同一判定：有权限点检，无权限则跳到任务分解定位该行
                    const canCheckin = canCheckinTask(task);
                    return (
                      <OverviewTaskRow
                        key={task.id}
                        task={task}
                        canCheckin={canCheckin}
                        onCheckin={openTaskDailyReport}
                        onLocateTask={locateTaskInTree}
                        className="risk-row"
                      >
                        <div>
                          <strong>{task.title}</strong>
                          {task.blocker ? (
                            <p className="risk-reason">
                              <span className="risk-blocker">{task.blocker}</span>
                            </p>
                          ) : null}
                          <span className="risk-owner">
                            <TaskOwnersChip task={task} />
                            <span>· {task.progress}% 完成</span>
                          </span>
                        </div>
                        <span className="overview-row-aside risk-aside">
                          <AttentionReasonBadge reason={reason} />
                        </span>
                      </OverviewTaskRow>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  compact
                  icon={ShieldCheck}
                  title="当前风险可控"
                  description="没有阻塞、临期或已逾期任务，继续保持当前节奏。"
                />
              )}
            </section>

            <section className="panel proj-issue-panel">
              <div className="panel-header detail-section-head detail-card-head">
                <div className="detail-card-head-row">
                  <DetailKicker text="ISSUES" />
                  <div className="detail-card-head-actions">
                    {/* 跨页入口：离开项目详情，进入 Issue 管理页并按本项目筛选 */}
                    <Link
                      to={`/issues?project=${project.id}&projectName=${encodeURIComponent(project.name)}`}
                      className="detail-card-head-link"
                      aria-label="在 Issue 管理页查看本项目 Issue"
                      title="在 Issue 管理页查看本项目 Issue"
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </Link>
                  </div>
                </div>
                <div className="detail-card-head-copy">
                  <div className="detail-card-head-title">
                    <h2 className="panel-title">项目 Issue</h2>
                    {openIssues.length > 0 && (
                      <span className="detail-card-head-count">{openIssues.length} 个</span>
                    )}
                  </div>
                  <p>风险、缺陷与外部依赖的闭环记录</p>
                </div>
              </div>
              {openIssues.length ? (
                <div className="proj-issue-list">
                  {openIssues.slice(0, OVERVIEW_LIST_LIMIT).map((issue) => (
                    <Link
                      key={issue.id}
                      to={`/issues/${issue.id}`}
                      className="proj-issue-row"
                    >
                      <PriorityBadge priority={issue.severity} />
                      <div className="proj-issue-main">
                        <strong>{issue.title}</strong>
                        <span className="proj-issue-meta">
                          <IssueTypeBadge type={issue.type} />
                          <TaskOwnersChip task={{ assignee: issue.owner }} />
                          <span>· {issue.statusMeta.label}</span>
                        </span>
                      </div>
                      <span className="overview-row-aside proj-issue-aside">
                        {issue.isOverdue ? (
                          <TaskDeadlineBadge state="overdue" />
                        ) : (
                          <em className="proj-issue-due">{formatDate(issue.dueDate)}</em>
                        )}
                      </span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </Link>
                  ))}
                </div>
              ) : (
                <EmptyState
                  compact
                  icon={AlertTriangle}
                  tone="warning"
                  title={projectIssues.length ? '暂无未闭环 Issue' : '暂无项目 Issue'}
                  description={
                    projectIssues.length
                      ? '本项目 Issue 已全部闭环。发现新的风险或阻塞时及时登记，便于跟踪责任人与解决时间。'
                      : '发现风险或阻塞时及时登记，便于跟踪责任人与解决时间。'
                  }
                  action={
                    can('issue:create') ? (
                      <button className="btn btn-primary btn-sm" onClick={() => setIssueModalOpen(true)}>
                        登记 Issue
                      </button>
                    ) : undefined
                  }
                />
              )}
            </section>
          </aside>
        </div>
      )}

      {tab === 'tasks' && (
        <section className="panel task-tree-panel">
          <div className="panel-header task-tree-header detail-section-head detail-card-head">
            <div className="detail-card-head-row">
              <DetailKicker text="TASKS" />
              <div className="detail-card-head-actions">
                {structureLocked ? (
                  <span className="task-lock-flag">
                    <Lock size={13} /> 已锁定 · 增删改需走项目变更
                  </span>
                ) : isProjectOwner ? (
                  <button
                    className="btn btn-primary btn-sm"
                    onClick={() => setTaskModal({ open: true, task: null, parent: null })}
                  >
                    <Plus size={14} /> 新增一级任务
                  </button>
                ) : null}
              </div>
            </div>
            <div className="detail-card-head-copy">
              <h2 className="panel-title">任务分解</h2>
              <p>项目进度按叶子任务工时加权计算，父级任务进度自动汇总</p>
            </div>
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
                  <div
                    className="task-group"
                    key={rootTask.id}
                    data-task-states={taskGroupStates(rootTask)}
                  >
                    <TaskRow
                      task={rootTask}
                      deadline={deadlineStates.get(rootTask.id)}
                      locked={structureLocked}
                      lockHint={project.lockHint}
                      canEdit={
                        isProjectOwner ||
                        isProjectManager ||
                        assigneeNames(rootTask).includes(actor?.name ?? '')
                      }
                      editLocked={isClosed}
                      canDelete={isProjectOwner && !structureLocked}
                      isProjectOwner={isProjectOwner}
                      canCheckinPermission={can('project:checkin')}
                      checkinAllowed={checkinAllowed}
                      checkinDisabledTitle={checkinBlockedReason || '项目尚未启动，暂不能点检任务'}
                      actorName={actor?.name ?? ''}
                      onCheckin={openTaskDailyReport}
                      onEdit={(task) => setTaskModal({ open: true, task })}
                      onDelete={deleteTask}
                      onAddChild={(task) => setTaskModal({ open: true, parent: task, task: null })}
                    />
                    {rootTask.children?.map((child) => (
                      <TaskRow
                        key={child.id}
                        task={child}
                        deadline={deadlineStates.get(child.id)}
                        isChild
                        locked={structureLocked}
                        lockHint={project.lockHint}
                        canEdit={
                          isProjectOwner ||
                          isProjectManager ||
                          assigneeNames(child).includes(actor?.name ?? '')
                        }
                        editLocked={isClosed}
                        canDelete={isProjectOwner && !structureLocked}
                        isProjectOwner={isProjectOwner}
                        canCheckinPermission={can('project:checkin')}
                        checkinAllowed={checkinAllowed}
                        actorName={actor?.name ?? ''}
                        onCheckin={openTaskDailyReport}
                        onEdit={(task) => setTaskModal({ open: true, task })}
                        onDelete={deleteTask}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <div className="task-tree-footer">
                <span>
                  <ListTree size={13} /> {taskStats.total} 项可执行任务 · {taskStats.done} 项已完成
                </span>
                {structureLocked && isProjectOwner && (
                  <button className="link-button" onClick={requestChange}>
                    <GitCompareArrows size={12} /> 发起变更调整任务分解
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
                  className="btn btn-primary btn-sm"
                  onClick={() => setTaskModal({ open: true, task: null, parent: null })}
                >
                  新增一级任务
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
            {hasCheckinTask ? (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => setTab('tasks')}
              >
                <ClipboardCheck size={13} /> 去任务列表点检
              </button>
            ) : null}
          </div>

          <div className="panel checkin-timeline-panel">
            <div className="panel-header detail-section-head detail-card-head">
              <div className="detail-card-head-row">
                <DetailKicker text="CHECK-INS" />
              </div>
              <div className="detail-card-head-copy">
                <h2 className="panel-title">点检记录</h2>
                <p>每条记录均保留原始进度、进展说明与阻塞情况</p>
              </div>
            </div>
            {data.checkins.length === 0 ? (
              <EmptyState
                icon={ClipboardCheck}
                title="暂无点检记录"
                description="执行中的任务需要定期点检，让项目进度保持透明。"
                action={
                  hasCheckinTask ? (
                    <button className="btn btn-primary btn-sm" onClick={() => setTab('tasks')}>
                      开始第一次点检
                    </button>
                  ) : (
                    <button className="btn btn-secondary btn-sm" onClick={() => setTab('tasks')}>
                      查看任务分解
                    </button>
                  )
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
                        <div className="timeline-item" key={checkin.id} data-checkin-id={checkin.id}>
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

      {tab === 'documents' && (
        <section className="checkin-tab">
          <div className="panel project-documents-panel">
            <div className="panel-header detail-section-head detail-card-head">
              <div className="detail-card-head-row">
                <DetailKicker text="DOCUMENTS" />
                <div className="detail-card-head-actions">
                  {documents.length && isProjectOwner && !isClosed ? (
                    <button className="btn btn-secondary btn-sm" onClick={() => setDocModalOpen(true)}>
                      <Plus size={13} /> 登记文档
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="detail-card-head-copy">
                <h2 className="panel-title">项目文档</h2>
                <p>需求随附文档自动汇总在前，手工登记的设计方案与评审记录按登记顺序排列</p>
              </div>
            </div>
            {documents.length ? (
              <div className="project-doc-list">
                {documents.map(renderDocumentRow)}
              </div>
            ) : (
              <EmptyState
                icon={FileText}
                title="还没有登记项目文档"
                description="需求随附文档会自动汇总到这里，设计方案与评审记录可以手动登记。"
                action={
                  isProjectOwner && !isClosed ? (
                    <button className="btn btn-primary btn-sm" onClick={() => setDocModalOpen(true)}>
                      登记文档
                    </button>
                  ) : undefined
                }
              />
            )}
          </div>
        </section>
      )}

      {tab === 'journey' && (
        <section className="panel journey-panel">
          <div className="panel-header detail-section-head detail-card-head">
            <div className="detail-card-head-row">
              <DetailKicker text="PROJECT JOURNEY" />
              <div className="detail-card-head-actions">
                <Badge tone="neutral">{journeySorted.length} 条</Badge>
              </div>
            </div>
            <div className="detail-card-head-copy">
              <h2 className="panel-title">项目历程</h2>
              <p>从创建、需求评审、任务结构、启动确认到变更与状态流转的全生命周期留痕</p>
            </div>
          </div>
          <JourneyList
            events={journeySorted}
            emptyDescription="项目创建、启动确认、项目变更等动作形成留痕后会显示在这里。"
          />
        </section>
      )}

      <TaskFormModal
        open={taskModal.open}
        onClose={() => setTaskModal({ open: false })}
        project={project}
        task={taskModal.task}
        parentTask={taskModal.parent}
        startupEditing={Boolean(
          startupActive &&
            !isProjectManager &&
            taskModal.task &&
            assigneeNames(taskModal.task).includes(actor?.name ?? '')
        )}
        onSaved={handleTaskSaved}
      />
      <ProjectChangeModal
        open={changeModalOpen}
        onClose={() => {
          setChangeModalOpen(false);
          setPresetChangeStatus(undefined);
        }}
        project={project}
        roles={data.changeRoles}
        tasks={project.tasks ?? []}
        pendingRequirementChanges={data.pendingRequirementChanges}
        presetStatus={presetChangeStatus}
        onCreated={() => {
          reload();
          setTab('journey');
        }}
      />
      <ChangeDecisionModal
        open={Boolean(decisionTarget)}
        onClose={() => setDecisionTarget(null)}
        change={targetChange}
        node={targetNode}
        onDecided={reload}
      />
      {launchOpen ? (
        <LaunchProjectModal project={project} onClose={() => setLaunchOpen(false)} onLaunched={reload} />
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
      <Modal
        open={rejectOpen}
        onClose={() => {
          setRejectOpen(false);
          setRejectReason('');
        }}
        title="拒绝启动确认"
        subtitle="拒绝后本轮启动确认立即终止，项目保持在「规划中」；拒绝原因必填，请写明需要调整的问题。"
        footer={
          <>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                setRejectOpen(false);
                setRejectReason('');
              }}
            >
              取消
            </button>
            <button
              className="btn btn-danger"
              type="button"
              onClick={rejectStartup}
              disabled={startupBusy === 'reject' || !rejectReason.trim()}
            >
              <Ban size={14} /> 确认拒绝
            </button>
          </>
        }
      >
        <label className="form-field">
          <span className="field-label required">拒绝原因</span>
          <textarea
            className="textarea"
            rows={4}
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            placeholder="例如：任务周期与人力安排不符，需要先调整开始/截止日期后再启动"
          />
        </label>
      </Modal>
    </div>
  );
}
