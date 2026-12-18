import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import type { FormEvent, ReactNode } from 'react';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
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
  GitCompareArrows,
  History,
  Layers3,
  ListTree,
  Lock,
  Minus,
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
  Alert,
  ProjectDocument,
  ProjectStartupRecord,
  ProjectStatus,
  RequirementReviewNode,
  Task,
  TaskStatus,
  Tone,
  ProjectMilestone,
  MilestoneCheckpoint,
  ProjectStatusUpdate,
  ProjectDetailData
} from '../lib/types';
import TaskFormModal from '../components/TaskFormModal';
import IssueFormModal from '../components/IssueFormModal';
import ProjectDocumentModal from '../components/ProjectDocumentModal';
import LaunchProjectModal from '../components/LaunchProjectModal';
import ProjectChangeModal from '../components/ProjectChangeModal';
import ChangeDecisionModal from '../components/ChangeDecisionModal';
import ReportEditorModal from '../components/ReportEditorModal';
import JourneyList, { type JourneyEvent, type JourneyNode } from '../components/JourneyList';
import TraceLinksPanel from '../components/TraceLinksPanel';
import ProjectTestLeads from '../components/ProjectTestLeads';
import Drawer from '../components/Drawer';
import DetailKicker from '../components/DetailKicker';
import EChart from '../components/EChart';
import { Tabs } from '../components/Tabs';
import { HealthScoreCard } from '../components/HealthScoreCard';
import {
  ProjectEvmBlock,
  ProjectTeamTodayPanel,
  ProjectBurndownBlock
} from '../components/ProjectInsightPanels';
import {
  Avatar,
  Badge,
  ConfirmDialog,
  EmptyState,
  ErrorBlock,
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

import { DETAIL_TABS, resolveDetailTab, type DetailTab } from '../lib/detail-tabs';
import { acceptanceDecision } from '../lib/acceptance-flow';

/** 概览列表区块统一最多展示条数，超出截断并给「查看全部」，不再限高内部滚动 */
const OVERVIEW_LIST_LIMIT = 5;

/* ── 管理视角决策摘要：复用页面已加载数据，所有指标口径与下方图表同源 ── */

type PmTarget =
  | { kind: 'scroll'; selector: string; tab?: DetailTab }
  | { kind: 'tab'; tab: DetailTab; selector?: string }
  | { kind: 'link'; href: string };

/** 摘要只放综合判断，每项可点击跳转到权威读数区。 */
function PmMetricRail({
  metrics,
  onNavigate
}: {
  metrics: {
    key: string;
    label: string;
    value: string;
    note: string;
    tone?: 'success' | 'warning' | 'danger';
    trend?: 'up' | 'down' | 'flat';
    target: PmTarget;
  }[];
  onNavigate: (target: PmTarget) => void;
}) {
  return (
    <div className="pm-metric-rail" role="group" aria-label="项目管理核心指标">
      {metrics.map((metric) => (
        <button
          key={metric.key}
          type="button"
          className={`pm-metric pm-metric-${metric.tone ?? 'neutral'}`}
          onClick={() => onNavigate(metric.target)}
          title={`${metric.label}：${metric.value} · ${metric.note}`}
        >
          <span className="pm-metric-label">
            {metric.label}
            {metric.trend === 'up' ? <ArrowUpRight size={12} aria-label="高于基线" /> : metric.trend === 'down' ? <ArrowDownRight size={12} aria-label="低于基线" /> : metric.trend === 'flat' ? <Minus size={12} aria-label="与基线持平" /> : null}
          </span>
          <strong className="pm-metric-value">{metric.value}</strong>
          <span className="pm-metric-note">{metric.note}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * 详情页卡片统一标题：与「日报覆盖」等既有卡片同一套 detail-card-head 骨架。
 * 标题区底部 1px 线由 after 伪元素贴底绘制，紧随其后的正文必须自带 pt-[14px]。
 */
function DetailCardHead({
  kicker,
  title,
  id,
  count,
  description,
  action,
  side
}: {
  kicker: string;
  title: string;
  id?: string;
  count?: string;
  description?: string;
  action?: ReactNode;
  /** 跨整个卡头高度的右侧栏位：用于可堆叠的辅助信息，不撑高 kicker 行 */
  side?: ReactNode;
}) {
  return (
    <div className={`panel-header detail-section-head detail-card-head relative border-b-transparent! px-[26px]! pt-6! pb-[17px]! min-h-[85px]! after:absolute after:right-[26px] after:bottom-0 after:left-[26px] after:h-px after:bg-[var(--line)] after:content-[''] after:pointer-events-none max-[761px]:px-5! max-[761px]:pt-5! max-[761px]:pb-[15px]! max-[761px]:after:right-5 max-[761px]:after:left-5 max-[561px]:px-4! max-[561px]:pt-[18px]! max-[561px]:pb-[14px]! max-[561px]:after:right-4 max-[561px]:after:left-4 max-[481px]:gap-3! ${side ? 'detail-card-head-has-side' : ''}`}>
      <div className="detail-card-head-copy min-w-0">
        <div className="detail-card-head-row">
          <DetailKicker text={kicker} />
          {action ? <div className="detail-card-head-actions">{action}</div> : null}
        </div>
        <div className="mt-0.5">
          <div className="detail-card-head-title items-baseline! gap-1.5! min-w-0 [&_.panel-title]:min-w-0 [&_.panel-title]:overflow-hidden [&_.panel-title]:text-ellipsis [&_.panel-title]:whitespace-nowrap">
            <h2 className="panel-title" id={id}>{title}</h2>
            {count ? <span className="detail-card-head-count">{count}</span> : null}
          </div>
          {description ? <p>{description}</p> : null}
        </div>
      </div>
      {side ? <div className="detail-card-head-side">{side}</div> : null}
    </div>
  );
}

/**
 * 概览里的任务行：关注事项整行是按钮，有写日报权限→打开日报弹窗，无权限→定位任务树；行尾 chevron。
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
  const label = canCheckin ? `写日报：${task.title}` : `查看任务：${task.title}`;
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

/** 双环图：外环时间、内环确认进度；半径按画盘像素折算，5px 环宽与 4px 环间恒定 */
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
      textStyle: { color: tokens.ink700, fontSize: 11, lineHeight: 16 },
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
    body: '暂停期间仍可写回日报；恢复为「进行中」可直接操作，其余状态变更与周期调整需发起项目变更。'
  },
  aborted: {
    title: '项目已中止',
    body: '日报写回与任务推进已关闭；如需恢复，可发起「重启项目」变更，审批通过后回到规划中，任务与周期保留。'
  },
  completed: {
    title: '项目已完成',
    body: '日报写回与项目变更均已关闭；如需继续交付请另立新项目。'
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

/** 时限标记：已逾期 danger / 临近截止 warning，任务表与关注事项共用同一组件 */
function TaskDeadlineBadge({ state }: { state?: DeadlineState }) {
  if (state === 'overdue') {
    return (
      <Badge tone="danger" className="task-deadline-badge self-start h-[22px]! px-[5px]! rounded-[4px]! gap-[3px]! text-[length:var(--text-meta)]! font-semibold!">
        <AlertTriangle size={10} /> 已逾期
      </Badge>
    );
  }
  if (state === 'near') {
    return (
      <Badge tone="warning" className="task-deadline-badge self-start h-[22px]! px-[5px]! rounded-[4px]! gap-[3px]! text-[length:var(--text-meta)]! font-semibold!">
        <Timer size={10} /> 临近截止
      </Badge>
    );
  }
  return null;
}

type AttentionReason = 'overdue' | 'blocked' | 'near';

/** 关注事项按严重度排序：逾期优先，其次阻塞，最后临近截止 */
const ATTENTION_REASON_ORDER: Record<AttentionReason, number> = { overdue: 0, blocked: 1, near: 2 };

/**
 * 任务级告警（逾期 / 阻塞 / 停滞）与「关注事项」同源：概览页只在风险与关注卡里逐条呈现任务事项，
 * 项目级预警（SPI / 里程碑等）单独作为该卡顶部一组。告警生成与升级逻辑不变，其它页面照旧展示。
 */
const ATTENTION_ALERT_RULES = ['task_overdue', 'task_blocked', 'task_stalled'] as const;
const ATTENTION_ALERT_RULE_SET: ReadonlySet<string> = new Set(ATTENTION_ALERT_RULES);

/** 风险与关注卡内两组共用的行骨架：同样的内边距、圆角、hover 与右侧徽标位 */
const RISK_ROW_CLASS = 'risk-row relative flex items-start gap-[9px] w-full px-2 py-[10px] border border-transparent rounded-lg bg-transparent text-left no-underline transition-colors hover:bg-[var(--hover-surface)] hover:border-transparent hover:shadow-[inset_0_0_0_1px_var(--hover-line),inset_4px_0_0_var(--accent-500)] focus-visible:outline-2 focus-visible:outline-[var(--accent-500)] focus-visible:outline-offset-2 [&>div]:min-w-0 [&>div]:flex-1 [&_strong]:[display:-webkit-box] [&_strong]:[-webkit-box-orient:vertical] [&_strong]:[-webkit-line-clamp:2] [&_strong]:overflow-hidden [&_strong]:text-[var(--ink-800)] [&_strong]:text-[11.5px] [&_strong]:font-semibold [&_strong]:leading-[1.4] [&_p]:mt-0.5 [&_p]:overflow-hidden [&_p]:text-[var(--ink-500)] [&_p]:text-[length:var(--text-meta)] [&_p]:leading-[1.55] [&_p]:[display:-webkit-box] [&_p]:[-webkit-box-orient:vertical] [&_p]:[-webkit-line-clamp:2] [&>div>span]:block [&>div>span]:mt-[3px] [&>div>span]:text-[var(--ink-400)] [&>div>span]:text-[length:var(--text-meta)] [&>svg]:absolute [&>svg]:top-1/2 [&>svg]:right-[var(--list-row-inset)] [&>svg]:-translate-y-1/2 [&>svg]:shrink-0 [&>svg]:text-[var(--ink-400)] [&>svg]:transition-colors hover:[&>svg]:text-[var(--accent-600)] focus-visible:[&>svg]:text-[var(--accent-600)]';

/**
 * 项目级预警按规则跳到对应的权威读数区：
 * - 进度落后 / 工时超支 → EVM 挣值曲线（SPI / CPI / EAC 读数区）
 * - 里程碑延期 → 预计完工日期（EVM 信息带内）；其余项目级规则落到整个分析卡
 */
function projectAlertAnchor(ruleCode: string): string {
  if (ruleCode === 'project_spi' || ruleCode === 'project_cpi') return '#evm-block';
  if (ruleCode === 'milestone_delay') return '#evm-block';
  return '.project-analysis';
}

/** 项目级预警行：与任务事项同一行骨架，点击跳到对应读数区 */
function ProjectAlertRow({ alert, onClick }: { alert: Alert; onClick: () => void }) {
  return (
    <button type="button" className={RISK_ROW_CLASS} onClick={onClick} title={`${alert.ruleLabel}：${alert.detail}`}>
      <div>
        <strong title={alert.title}>{alert.title}</strong>
        <p className="risk-reason flex items-center gap-[5px] min-w-0 mt-1">
          <span className="risk-blocker overflow-hidden min-w-0 truncate">{alert.detail}</span>
        </p>
        <span className="risk-owner flex items-center gap-1 mt-1 text-[length:var(--text-meta)] text-[var(--ink-400)]">
          <Badge tone={alert.level === 'red' ? 'danger' : 'warning'} dot>{alert.level === 'red' ? '红' : '黄'}</Badge>
          <span>· {alert.ruleLabel} · 已持续 {alert.waitingWorkdays} 个工作日</span>
        </span>
      </div>
      <span className="overview-row-aside risk-aside flex items-center justify-end shrink-0 min-w-0">
        <Badge tone={alert.statusMeta.tone}>{alert.statusMeta.label}</Badge>
      </span>
      <ChevronRight size={16} aria-hidden="true" />
    </button>
  );
}

/** 关注事项原因标签：时限复用任务表同一徽标，阻塞沿用同一套 danger 图标与 tone */
function AttentionReasonBadge({ reason }: { reason: AttentionReason }) {
  if (reason !== 'blocked') return <TaskDeadlineBadge state={reason} />;
  return (
    <Badge tone="danger" className="task-deadline-badge self-start h-[22px]! px-[5px]! rounded-[4px]! gap-[3px]! text-[length:var(--text-meta)]! font-semibold!">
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
  checkinDisabledTitle = '项目尚未启动，暂不能填报进度',
  actorName,
  canDelete = false,
  onCheckin,
  onEdit,
  onDelete,
  onAddChild,
  onQuickUpdate,
  quickSaving = false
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
  /** P2b 行内更新：剩余工时 + 阻塞状态；仅叶子任务且可编辑时出现 */
  onQuickUpdate?: (task: Task, input: { remainingHours: number; blocked: boolean; blocker: string }) => Promise<void>;
  quickSaving?: boolean;
}) {
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickRemaining, setQuickRemaining] = useState('');
  const [quickBlocked, setQuickBlocked] = useState(false);
  const [quickBlocker, setQuickBlocker] = useState('');
  const isLeaf = !task.children?.length;
  const isActorAssignee = Boolean(actorName && assigneeNames(task).includes(actorName));
  const canCheckin = isLeaf && canCheckinPermission && (isActorAssignee || isProjectOwner);
  const canAddChild = !isChild && (isActorAssignee || isProjectOwner) && (isLeaf ? task.progress === 0 : true);
  const editDisabled = editLocked ?? locked;
  const quickAllowed = Boolean(onQuickUpdate) && isLeaf && canEdit && !editDisabled;
  const toggleQuick = () => {
    if (!quickOpen) {
      setQuickRemaining(task.remainingHours == null ? '' : String(task.remainingHours));
      setQuickBlocked(Boolean(task.blocked));
      setQuickBlocker(task.blocker || '');
    }
    setQuickOpen((value) => !value);
  };
  /** 父任务汇总为已完成时自身进度可能仍是 0；进度列以汇总状态为准，避免「0% + 已完成」同格矛盾 */
  const aggregateStatus = aggregateTaskStatus(task);
  const confirmedPct = task.confirmedProgress ?? task.progress;
  const displayPct = aggregateStatus === 'done' ? 100 : confirmedPct;
  return (
    <div
      className={`task-row relative grid grid-cols-[minmax(0,1fr)_88px_116px_88px_108px] gap-3 items-center pr-5 pt-[14px] pb-[14px] pl-[calc(20px+var(--task-depth)*var(--task-indent))] border-b border-[var(--line)] transition-colors duration-150 [--task-depth:0] [--task-indent:20px] [--task-pad-y:14px] max-[1251px]:grid-cols-[minmax(0,1fr)_84px_112px_88px_108px] max-[1181px]:grid-cols-[minmax(0,1fr)_76px_108px_88px_104px] max-[901px]:grid-cols-[minmax(0,1fr)_128px_88px_104px] max-[761px]:grid-cols-[minmax(0,1fr)_auto] max-[761px]:gap-x-3 max-[761px]:gap-y-[10px] max-[761px]:pr-4 max-[761px]:pl-[calc(16px+var(--task-depth)*var(--task-indent))] max-[761px]:pt-[13px] max-[761px]:pb-[13px] hover:bg-[var(--hover-surface)] [&.task-row-located]:bg-[var(--accent-50)] [&.task-row-located]:shadow-[inset_3px_0_0_var(--accent-500)] ${isChild ? 'task-child-row [--task-depth:1] [--task-rail-left:30px] [--task-rail-w:10px] [&_.task-state-icon]:w-4 [&_.task-state-icon]:h-4 [&_.task-state-icon]:mt-0.5 max-[761px]:[--task-indent:16px] max-[761px]:[--task-rail-left:26px] max-[761px]:[--task-rail-w:6px]' : 'task-root-row bg-[var(--surface-muted)]'}`}
      data-task-id={task.id}
      tabIndex={-1}
    >
      <div className="task-info-cell flex items-start gap-[9px] min-w-0 max-[901px]:col-start-1 max-[761px]:col-span-full">
        {isChild && <span className="task-tree-branch absolute top-0 bottom-0 left-[var(--task-rail-left)] w-[var(--task-rail-w)] border-l border-[var(--line-strong)] after:absolute after:top-[calc(var(--task-pad-y)+10px)] after:left-0 after:h-px after:w-full after:bg-[var(--line-strong)] after:content-['']" />}
        <span className={`task-state-icon inline-flex items-center justify-center w-[19px] h-[19px] shrink-0 mt-px border border-[var(--line-strong)] rounded-full bg-[var(--surface)] text-[var(--ink-300)] [&.active]:text-[var(--info-600)] [&.active]:border-[var(--info-100)] [&.active]:bg-[var(--info-50)] [&.done]:text-[var(--accent-600)] [&.done]:border-[var(--accent-100)] [&.done]:bg-[var(--accent-50)] [&.blocked]:text-[var(--danger-600)] [&.blocked]:border-[var(--danger-100)] [&.blocked]:bg-[var(--danger-50)] ${aggregateStatus === 'done' ? 'done' : task.blocked ? 'blocked' : task.progress > 0 ? 'active' : ''}`}>
          {taskStateIcon(task)}
        </span>
        <div className="task-info-copy min-w-0 flex-1">
          <div className="task-title-line flex items-center gap-1.5 flex-nowrap max-[1181px]:flex-wrap [&_.badge]:h-[22px] [&_.badge]:gap-[3px] [&_.badge]:px-[5px] [&_.badge]:text-[length:var(--text-meta)] [&_.badge]:shrink-0 [&_.priority-tag]:shrink-0 [&>strong]:min-w-0 [&>strong]:overflow-hidden [&>strong]:text-[var(--ink-700)] [&>strong]:text-[13px] [&>strong]:font-medium [&>strong]:whitespace-nowrap [&>strong]:truncate">
            <span className="wbs-text text-[var(--ink-400)] [font-family:var(--font-display)] text-[length:var(--text-meta)] font-semibold">{task.wbs}</span>
            {isActorAssignee && (
              <span className="task-mine-tag inline-flex shrink-0 items-center text-[var(--warning-600)]" title="我承担的任务" aria-label="我承担的任务">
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
          <div className="task-subline flex items-center flex-wrap gap-x-2 gap-y-1 mt-[5px] text-[var(--ink-400)] text-[length:var(--text-meta)]">
            {task.description ? (
              <span className="task-description max-w-[620px] overflow-hidden [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:1]">{task.description}</span>
            ) : (
              <span>
                {task.estimateDays} 人天 · {task.status === 'done' ? '已交付' : task.status === 'in_progress' ? '进行中' : '等待推进'}
              </span>
            )}
            <span className="task-sub-count pl-2 border-l border-[var(--line)] text-[var(--ink-500)]">
              {measureMethodLabel(task.measureMethod)} · BAC {task.bacHours ?? '—'}h · AC {task.acHours ?? 0}h · R{' '}
              {task.remainingHours == null ? '—' : `${task.remainingHours}h`}
            </span>
            {!isLeaf && (
              <span className="task-sub-count pl-2 border-l border-[var(--line)] text-[var(--ink-500)]">
                {task.doneSubtasks}/{task.totalSubtasks} 子任务
              </span>
            )}
            {isLeaf && task.acceptanceStatus && task.acceptanceStatus !== 'none' && (
              <Badge tone={ACCEPTANCE_STATUS_META[task.acceptanceStatus].tone}>
                {ACCEPTANCE_STATUS_META[task.acceptanceStatus].label}
              </Badge>
            )}
            <span className="task-inline-facts hidden items-center flex-wrap gap-2 max-[901px]:inline-flex">
              <span className="task-inline-owner [&_.owner-chip]:text-[length:var(--text-meta)]!">
                <TaskOwnersChip task={task} size={18} />
              </span>
              <span className={`task-inline-date hidden text-[var(--ink-400)] [&.is-overdue]:text-[var(--danger-600)] max-[761px]:inline-flex max-[761px]:items-center max-[761px]:gap-[5px] ${isLeaf && deadline === 'overdue' ? 'is-overdue' : ''}`}>
                {task.dueDate ? `${formatDate(task.dueDate)} 截止` : '未设置截止日期'}
                <TaskDeadlineBadge state={isLeaf ? deadline : null} />
              </span>
            </span>
          </div>
          {task.blocker && task.progress < 100 && (
            <div className="task-blocker-line flex items-center gap-1 mt-[5px] text-[var(--danger-600)] text-[length:var(--text-meta)] leading-[1.4]">
              <AlertTriangle size={11} /> {task.blocker}
            </div>
          )}
        </div>
      </div>
      <div className="task-owner-cell flex items-center min-w-0 [&_.owner-chip]:text-[length:var(--text-meta)]! max-[901px]:hidden max-[761px]:hidden">
        <TaskOwnersChip task={task} />
      </div>
      <div className="task-progress-cell min-w-0 max-[901px]:col-start-2 max-[901px]:block max-[761px]:col-start-1 max-[761px]:row-start-2 max-[761px]:flex max-[761px]:items-center max-[761px]:gap-2">
        <div className="task-progress-number flex items-center justify-between gap-1.5 mb-1 [&>span]:text-[var(--ink-700)] [&>span]:[font-family:var(--font-display)] [&>span]:text-[length:var(--text-meta)] [&>span]:font-semibold [&_.badge]:h-[22px]! [&_.badge]:px-1! [&_.badge]:text-[length:var(--text-meta)]! max-[761px]:w-auto max-[761px]:shrink-0 max-[761px]:m-0 max-[761px]:justify-start">
          <span>{displayPct}%</span>
          {aggregateStatus !== 'done' ? (
            <span className="task-sub-count pl-2 border-l border-[var(--line)] text-[var(--ink-500)]" title="自报进度 / 确认进度">
              自报 {task.selfProgress ?? task.progress}%
            </span>
          ) : null}
          <TaskStatusBadge status={aggregateStatus} />
        </div>
        <ProgressBar
          value={displayPct}
          height={5}
          tone={task.blocked ? 'danger' : displayPct >= 100 ? 'accent' : 'info'}
        />
      </div>
      <div className={`task-due-cell flex flex-col gap-0.5 text-[var(--ink-500)] text-[length:var(--text-meta)] [&.is-overdue]:text-[var(--danger-600)] max-[761px]:hidden ${isLeaf && deadline === 'overdue' ? 'is-overdue' : ''}`}>
        <span>{task.dueDate ? formatDate(task.dueDate) : '未设置'}</span>
        <TaskDeadlineBadge state={isLeaf ? deadline : null} />
      </div>
      <div className="task-actions-cell flex items-center justify-end gap-0.5 max-[901px]:col-start-4 max-[901px]:row-start-1 max-[761px]:col-start-2 max-[761px]:row-start-2 [&_.icon-button]:w-6! [&_.icon-button]:h-6! [&_.icon-button]:shrink-0! [&_.icon-button]:rounded-[6px]! [&_.icon-button]:text-[var(--ink-500)]! [&_.icon-button:disabled]:text-[var(--ink-300)]! [&_.icon-button:disabled]:bg-transparent! [&_.icon-button:disabled]:cursor-not-allowed!">
        {quickAllowed && (
          <button
            type="button"
            className="task-checkin-btn task-action-btn inline-flex items-center justify-center gap-[3px] h-6 px-1 border border-[var(--line)] rounded-[6px] bg-[var(--surface)] text-[var(--ink-500)] text-[length:var(--text-meta)] font-semibold leading-none whitespace-nowrap transition hover:enabled:bg-[var(--surface-muted)] hover:enabled:border-[var(--line-strong)] hover:enabled:text-[var(--ink-900)] focus-visible:outline-2 focus-visible:outline-[var(--accent-500)] focus-visible:outline-offset-2"
            onClick={toggleQuick}
            aria-expanded={quickOpen}
            title="行内更新剩余工时与阻塞状态"
          >
            <Timer size={12} />
            更新
          </button>
        )}
        {isLeaf && (canCheckin ? (
          <button
            className="task-checkin-btn task-action-btn inline-flex items-center justify-center gap-[3px] h-6 px-1 border border-[var(--line)] rounded-[6px] bg-[var(--surface)] text-[var(--ink-500)] text-[length:var(--text-meta)] font-semibold leading-none whitespace-nowrap transition hover:enabled:bg-[var(--surface-muted)] hover:enabled:border-[var(--line-strong)] hover:enabled:text-[var(--ink-900)] active:enabled:bg-[var(--surface-muted)] active:enabled:translate-y-px disabled:opacity-[0.55] focus-visible:outline-2 focus-visible:outline-[var(--accent-500)] focus-visible:outline-offset-2"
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
            className="task-checkin-none inline-flex items-center justify-center w-[22px] h-[22px] mr-0.5 text-[var(--ink-300)] text-[11px]"
            role="note"
            aria-label="仅任务负责人或项目负责人可在日报中填报"
            title="仅任务负责人或项目负责人可在日报中填报"
          >
            —
          </span>
        ))}
        {canAddChild && (
          <button
            className="task-addchild-btn task-action-btn inline-flex items-center justify-center gap-[3px] h-6 px-1 border border-[var(--line)] rounded-[6px] bg-[var(--surface)] text-[var(--ink-500)] text-[length:var(--text-meta)] font-semibold leading-none whitespace-nowrap transition hover:enabled:bg-[var(--surface-muted)] hover:enabled:border-[var(--line-strong)] hover:enabled:text-[var(--ink-900)] active:enabled:bg-[var(--surface-muted)] active:enabled:translate-y-px disabled:opacity-[0.55] focus-visible:outline-2 focus-visible:outline-[var(--accent-500)] focus-visible:outline-offset-2"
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
      {quickOpen && quickAllowed ? (
        <div className="col-span-full mt-[-2px] flex flex-wrap items-center gap-2 rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-2 max-[761px]:col-span-full">
          <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-600)]">
            状态
            <select
              className="h-7 rounded-[6px] border border-[var(--line)] bg-[var(--surface)] px-2 text-[11px] text-[var(--ink-700)]"
              value={quickBlocked ? 'blocked' : 'in_progress'}
              onChange={(event) => setQuickBlocked(event.target.value === 'blocked')}
            >
              <option value="in_progress">进行中</option>
              <option value="blocked">阻塞</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-600)]">
            剩余工时
            <input
              type="number"
              min={0}
              step={0.5}
              className="h-7 w-[76px] rounded-[6px] border border-[var(--line)] bg-[var(--surface)] px-2 text-[11px] text-[var(--ink-700)]"
              value={quickRemaining}
              onChange={(event) => setQuickRemaining(event.target.value)}
              placeholder={task.remainingHours == null ? '—' : String(task.remainingHours)}
            />
          </label>
          {quickBlocked ? (
            <input
              className="h-7 min-w-[160px] flex-1 rounded-[6px] border border-[var(--line)] bg-[var(--surface)] px-2 text-[11px] text-[var(--ink-700)]"
              value={quickBlocker}
              onChange={(event) => setQuickBlocker(event.target.value)}
              placeholder="阻塞原因（必填）"
            />
          ) : null}
          <button
            type="button"
            className="btn btn-primary btn-sm h-7!"
            disabled={quickSaving || (quickBlocked && !quickBlocker.trim())}
            onClick={async () => {
              const remaining = Number(quickRemaining);
              if (!Number.isFinite(remaining) || remaining < 0) return;
              await onQuickUpdate?.(task, {
                remainingHours: remaining,
                blocked: quickBlocked,
                blocker: quickBlocker.trim()
              });
              setQuickOpen(false);
            }}
          >
            {quickSaving ? '保存中…' : '保存'}
          </button>
          <button type="button" className="link-button text-[11px]" onClick={() => setQuickOpen(false)}>
            取消
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function ProjectDetail() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  // P2 架构验收 2：详情默认瘦身，任务树由任务页签接口单独拉取（?full=1 仅兼容旧结构）
  const detail = useApi(() => api.getProject(id!), [id]);
  const tasksPayload = useApi(() => api.getProjectTasks(id!), [id]);
  const data = detail.data;
  const loading = detail.loading;
  const error = detail.error;
  const reload = () => {
    detail.reload();
    tasksPayload.reload();
  };
  // 项目概览页签以驾驶舱为骨架：EVM、工时燃尽、预警与团队今日沿用驾驶舱接口
  const cockpit = useApi(() => api.getProjectCockpit(id!), [id]);
  const healthDetail = useApi(() => api.getProjectHealth(id!), [id]);
  const { data: softwareBook } = useApi(() => api.getSoftware(), []);
  const navigate = useNavigate();
  const { can, actor, features } = useSession();
  const traceEnabled = features?.trace !== false;
  const milestoneEnabled = features?.milestone !== false;
  const { toast } = useToast();
  // tab 由 URL 单一驱动：刷新、前进后退和深链都落到 ?tab= 指定页签
  const resolvedTab = resolveDetailTab(searchParams);
  const tab = resolvedTab.tab;
  const setTab = (next: DetailTab) => {
    const params = new URLSearchParams(searchParams);
    if (next === 'overview') params.delete('tab');
    else params.set('tab', next);
    // 页签写入历史，浏览器前进/后退可在四页签间往返
    setSearchParams(params);
  };
  /** P2b 任务页三视图：列表 / 看板 / 里程碑，进 URL 可刷新与回退 */
  const taskViewParam = searchParams.get('view');
  const taskView: 'list' | 'board' | 'milestone' =
    taskViewParam === 'board' || taskViewParam === 'milestone' ? taskViewParam : 'list';
  const setTaskView = (next: 'list' | 'board' | 'milestone') => {
    const params = new URLSearchParams(searchParams);
    params.set('tab', 'tasks');
    if (next === 'list') params.delete('view');
    else params.set('view', next);
    setSearchParams(params, { replace: true });
  };
  /** P2e 动态页：事件流 / 日报二级视图切换，保留筛选参数 */
  const setActivityView = (next: 'all' | 'daily') => {
    const params = new URLSearchParams(searchParams);
    params.set('tab', 'activity');
    if (next === 'daily') params.set('view', 'daily');
    else params.delete('view');
    setSearchParams(params, { replace: true });
  };
  const setActivityFilter = (patch: { types?: string; range?: string; person?: string; linked?: string }) => {
    const params = new URLSearchParams(searchParams);
    params.set('tab', 'activity');
    for (const [key, value] of Object.entries(patch)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    setSearchParams(params, { replace: true });
  };

  // P2e：旧 ?tab=documents|journey|daily|changes 永久重定向到新页签，保留筛选参数
  useEffect(() => {
    if (!resolvedTab.canonical) return;
    setSearchParams(resolvedTab.canonical, { replace: true });
  }, [searchParams, resolvedTab.canonical, setSearchParams]);
  const [taskModal, setTaskModal] = useState<TaskModalState>({ open: false });
  const openTaskDailyReport = (target: Task) =>
    navigate(`/daily-reports?editor=new&projectId=${target.projectId}&taskId=${target.id}`);
  const [launchOpen, setLaunchOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const requirementId = data?.project.requirementId ?? null;
  const { data: linkedRequirement } = useApi(
    () => (tab === 'activity' && requirementId ? api.getRequirement(requirementId) : Promise.resolve(null)),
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
  const [acceptanceBusy, setAcceptanceBusy] = useState<number | null>(null);
  /** 页头「项目简介」展开态：默认只占一行，展开后显示完整概述与目标 */
  const [briefOpen, setBriefOpen] = useState(false);
  const briefPanelId = useId();
  /** 页头需求血缘展开态：标题卡 overflow:hidden 会裁切浮层，改为内联展开完整显示 */
  const [requirementTraceOpen, setRequirementTraceOpen] = useState(false);
  const requirementTraceId = useId();
  /** 项目日报页签：按日期查看本项目成员当天提交的日报 */
  const [dailyDate, setDailyDate] = useState(() => toDateInput(new Date()));
  /** P2e：四页签各自独立取数，单页签失败不拖垮其它页签 */
  const activityView: 'all' | 'daily' =
    tab === 'activity' && searchParams.get('view') === 'daily' ? 'daily' : 'all';
  const [activityRange, setActivityRange] = useState(searchParams.get('range') || '30');
  const [activityType, setActivityType] = useState(searchParams.get('types') || '');
  const [activityPerson, setActivityPerson] = useState(searchParams.get('person') || '');
  const [activityLinked, setActivityLinked] = useState(searchParams.get('linked') === '1');
  const activityFeed = useApi(
    () =>
      tab === 'activity'
        ? api.getProjectActivity(id!, {
            view: activityView,
            types: activityType,
            range: activityView === 'daily' ? undefined : activityRange,
            person: activityPerson,
            linked: activityLinked,
            size: 60,
            days: 14
          })
        : Promise.resolve(null),
    [id, tab, activityView, activityRange, activityType, activityPerson, activityLinked]
  );
  const recentActivity = useApi(
    () => (tab === 'overview' ? api.getProjectActivity(id!, { size: 3 }) : Promise.resolve(null)),
    [id, tab]
  );
  const delivery = useApi(
    () => (tab === 'delivery' ? api.getProjectDelivery(id!) : Promise.resolve(null)),
    [id, tab]
  );
  const overviewFeed = useApi(
    () => (tab === 'overview' ? api.getProjectOverview(id!) : Promise.resolve(null)),
    [id, tab]
  );
  /** 概览默认只露结论/下一步/读数/今日/动态，EVM 与资源风险折叠 */
  const [advancedOpen, setAdvancedOpen] = useState(false);
  /** P2e：交付页验收批量选择 */
  const [acceptSelection, setAcceptSelection] = useState<number[]>([]);
  const [acceptBusy, setAcceptBusy] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [returnTarget, setReturnTarget] = useState<number[] | null>(null);
  /** P2b：任务页里程碑视图与任务抽屉 */
  const milestones = useApi(
    () => (tab === 'tasks' ? api.getMilestones(id!) : Promise.resolve(null)),
    [id, tab]
  );
  const [quickSavingId, setQuickSavingId] = useState<number | null>(null);
  const [drawerTask, setDrawerTask] = useState<Task | null>(null);
  const [drawerPrefill, setDrawerPrefill] = useState<{ remainingHours: number; blocked: boolean; blocker: string } | null>(null);
  const [reportEmbedOpen, setReportEmbedOpen] = useState(false);
  const drawerDaily = useApi(
    () => (drawerTask ? api.getProjectDailyReports(id!, toDateInput(new Date())) : Promise.resolve(null)),
    [id, drawerTask?.id]
  );
  const [milestoneDrawer, setMilestoneDrawer] = useState<ProjectMilestone | null>(null);
  const milestoneCheckpoints = useApi(
    () => (milestoneDrawer ? api.getMilestoneCheckpoints(id!, milestoneDrawer.id) : Promise.resolve(null)),
    [id, milestoneDrawer?.id]
  );
  const [checkpointForm, setCheckpointForm] = useState({ result: 'on_track', confidence: 'medium', note: '', actions: '' });
  const [checkpointBusy, setCheckpointBusy] = useState(false);
  const [milestoneBusy, setMilestoneBusy] = useState('');
  /** P2b：项目周状态 */
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusForm, setStatusForm] = useState({ state: 'on_track', summary: '', risks: '', nextSteps: '', periodStart: '' });
  /** P2e：抽屉脏态关闭二次确认（不用 window.confirm） */
  const [confirmClose, setConfirmClose] = useState<null | (() => void)>(null);
  /** P2 完成标准：所有二次确认统一走 ConfirmDialog */
  const [confirmDialog, setConfirmDialog] = useState<
    null | { title: string; description: string; confirmLabel: string; onConfirm: () => void }
  >(null);
  /** S3.8：暂停/中止需要原因输入的状态动作；确认类动作走 ConfirmDialog */
  const [transitionAction, setTransitionAction] = useState<
    NonNullable<ProjectDetailData['actions']>[number] | null
  >(null);
  const [transitionReason, setTransitionReason] = useState('');
  const [transitionBusy, setTransitionBusy] = useState(false);

  const quickUpdateTask = async (
    target: Task,
    input: { remainingHours: number; blocked: boolean; blocker: string }
  ) => {
    // P2c：行内改动不再直接写任务，统一落到当日项目日报条目；这里预填抽屉表单
    setQuickSavingId(target.id);
    setDrawerPrefill(input);
    setDrawerTask(target);
    setReportEmbedOpen(false);
    toast('已带入任务抽屉，请在当日日报中提交剩余工时与阻塞说明');
    setQuickSavingId(null);
  };

  /** P2e 交付页：批量通过 / 退回（退回必须填写原因） */
  const decideAcceptances = (ids: number[], result: 'approved' | 'returned', reason = '', confirmed = false) => {
    const step = acceptanceDecision({ ids, result, reason, confirmed });
    if (step.kind === 'noop') return;
    if (step.kind === 'need-reason') {
      setReturnTarget(ids);
      return;
    }
    if (step.kind === 'confirm') {
      setConfirmDialog({
        title: `通过 ${step.ids.length} 项验收？`,
        description: '通过后对应任务确认进度将变为 100%，该动作不可撤销。',
        confirmLabel: `通过 ${step.ids.length} 项`,
        // 确认后直接执行，不能再回到确认分支（否则弹窗自循环）
        onConfirm: () => decideAcceptances(step.ids, result, reason, true)
      });
      return;
    }
    void runAcceptanceDecision(step.ids, result, reason);
  };

  const runAcceptanceDecision = async (
    ids: number[],
    result: 'approved' | 'returned',
    reason = ''
  ) => {
    const titleById = new Map(
      [...(delivery.data?.acceptance.pending ?? []), ...(delivery.data?.acceptance.returned ?? [])].map((item) => [
        item.id,
        item.taskTitle
      ])
    );
    setAcceptBusy(true);
    const failed: string[] = [];
    let succeeded = 0;
    for (const acceptanceId of ids) {
      try {
        await api.decideAcceptance(acceptanceId, { result, reason: reason.trim() || undefined });
        succeeded += 1;
      } catch (error) {
        failed.push(`${titleById.get(acceptanceId) || `#${acceptanceId}`}：${error instanceof Error ? error.message : '失败'}`);
      }
    }
    setAcceptSelection([]);
    setReturnTarget(null);
    setReturnReason('');
    // 部分失败也要刷新，避免界面继续显示已处理项
    delivery.reload();
    reload();
    if (failed.length) {
      toast(`${succeeded} 项成功，${failed.length} 项失败：${failed.slice(0, 2).join('；')}`, 'error');
    } else {
      toast(result === 'approved' ? `已通过 ${succeeded} 项验收` : `已退回 ${succeeded} 项验收`);
    }
    setAcceptBusy(false);
  };

  const saveWeeklyStatus = async () => {
    setStatusBusy(true);
    try {
      await api.saveStatusUpdate(id!, statusForm);
      toast('项目周状态已更新');
      setStatusOpen(false);
      reload();
    } catch (statusError) {
      toast(statusError instanceof Error ? statusError.message : '更新周状态失败', 'error');
    } finally {
      setStatusBusy(false);
    }
  };

  const closeTaskDrawer = () => {
    setReportEmbedOpen(false);
    setDrawerPrefill(null);
    setDrawerTask(null);
  };
  const requestCloseTaskDrawer = () => {
    if (!drawerPrefill && !reportEmbedOpen) {
      closeTaskDrawer();
      return;
    }
    setConfirmClose(() => closeTaskDrawer);
  };
  const closeMilestoneDrawer = () => {
    setMilestoneDrawer(null);
    setCheckpointForm({ result: 'on_track', confidence: 'medium', note: '', actions: '' });
  };
  const requestCloseMilestoneDrawer = () => {
    if (!checkpointForm.note.trim() && !checkpointForm.actions.trim()) {
      closeMilestoneDrawer();
      return;
    }
    setConfirmClose(() => closeMilestoneDrawer);
  };

  const saveMilestoneCheckpoint = async () => {
    if (!milestoneDrawer) return;
    setCheckpointBusy(true);
    try {
      await api.addMilestoneCheckpoint(id!, milestoneDrawer.id, checkpointForm);
      toast(checkpointForm.result === 'achieved' ? '里程碑已达成' : '点检已记录');
      // 保存后同步刷新抽屉详情，避免历史已更新而上方仍是旧信心/进度
      const latest = await api.getMilestones(id!);
      const refreshed = latest.items.find((item) => item.id === milestoneDrawer.id);
      if (refreshed) setMilestoneDrawer(refreshed);
      milestoneCheckpoints.reload();
      milestones.reload();
      reload();
    } catch (checkpointError) {
      toast(checkpointError instanceof Error ? checkpointError.message : '记录点检失败', 'error');
    } finally {
      setCheckpointBusy(false);
    }
  };

  const deriveMilestoneAction = async () => {
    setMilestoneBusy('derive');
    try {
      const result = await api.deriveMilestones(id!);
      toast(`已从一级任务生成里程碑：新增 ${result.created}，同步 ${result.updated}`);
      milestones.reload();
      reload();
    } catch (deriveError) {
      toast(deriveError instanceof Error ? deriveError.message : '生成里程碑失败', 'error');
    } finally {
      setMilestoneBusy('');
    }
  };

  const closeMilestoneAction = () => {
    if (!milestoneDrawer) return;
    const target = milestoneDrawer;
    setConfirmDialog({
      title: `关闭里程碑「${target.name}」？`,
      description: '已有点检记录的里程碑会保留为已关闭，历史点检不会被删除。',
      confirmLabel: '关闭里程碑',
      onConfirm: async () => {
        setMilestoneBusy('close');
        try {
          await api.deleteMilestone(id!, target.id);
          toast('里程碑已关闭');
          setMilestoneDrawer(null);
          milestones.reload();
          reload();
        } catch (closeError) {
          toast(closeError instanceof Error ? closeError.message : '关闭里程碑失败', 'error');
        } finally {
          setMilestoneBusy('');
        }
      }
    });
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
  /** 浮层文案来源：图例悬停保留原「时间/确认/差值」两行，画布悬停只讲当前环 */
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

  /** 任务树来自 /tasks 页签接口；详情其余字段仍用瘦身后的 project */
  const project = useMemo(
    () => (data?.project ? { ...data.project, tasks: tasksPayload.data?.items ?? [] } : undefined),
    [data, tasksPayload.data]
  );
  const leaves = useMemo(() => flattenLeaves(project?.tasks), [project]);
  /** P2b 看板列：与任务状态徽标同源，按叶子任务状态分组 */
  const boardColumns = useMemo(() => {
    const columns = [
      { key: 'todo', label: '待开始', items: [] as Task[] },
      { key: 'in_progress', label: '进行中', items: [] as Task[] },
      { key: 'blocked', label: '阻塞', items: [] as Task[] },
      { key: 'pending', label: '待验收', items: [] as Task[] },
      { key: 'done', label: '已完成', items: [] as Task[] }
    ];
    const byKey = new Map(columns.map((column) => [column.key, column]));
    for (const task of leaves) {
      const progress = task.confirmedProgress ?? task.progress;
      const acceptance = task.acceptanceStatus;
      const key =
        acceptance === 'pending' || acceptance === 'returned'
          ? 'pending'
          : progress >= 100
            ? 'done'
            : task.blocked
              ? 'blocked'
              : progress > 0
                ? 'in_progress'
                : 'todo';
      byKey.get(key)?.items.push(task);
    }
    return columns;
  }, [leaves]);
  const todayStart = useMemo(() => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  }, []);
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
  /** 关注事项只取前 5 条渲染，计数仍用原始总数 */
  const visibleAttentionItems = attentionItems.slice(0, OVERVIEW_LIST_LIMIT);
  /** 概览页告警取数：任务级（逾期/阻塞/停滞）折叠为汇总行，其余项目级/流程级告警照常逐条展示 */
  const openAlerts = useMemo(
    () => (cockpit.data?.alerts ?? []).filter((alert) => alert.status === 'open'),
    [cockpit.data]
  );
  const projectAlerts = useMemo(
    () => openAlerts.filter((alert) => !ATTENTION_ALERT_RULE_SET.has(alert.ruleCode)),
    [openAlerts]
  );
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

  /** S3.2：立项审批重新提交中的状态。必须放在任何条件 return 之前，
   *  保证 loading/首帧与数据到达后渲染的 Hook 顺序一致（否则 React #310 白屏）。 */
  const [initiationSubmitting, setInitiationSubmitting] = useState(false);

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
  /** 双环进度统一取「确认」口径，与执行统计的确认进度同源同值；自报进度只在执行统计副行出现。
   *  缺失值按 0 处理；超过 100% 仅截断绘制，数字仍照实展示 */
  const confirmedProgress = project.confirmedProgress ?? project.progress;
  const actualProgress = Number.isFinite(confirmedProgress) ? Math.max(0, confirmedProgress) : 0;
  const timeProgress = Number.isFinite(project.expectedProgress) ? Math.max(0, project.expectedProgress) : 0;
  const hasProgressData = actualProgress > 0 || timeProgress > 0;
  const actualSweep = Math.min(100, actualProgress);
  const timeSweep = Math.min(100, timeProgress);
  const progressOverLimit = actualProgress > 100 || timeProgress > 100;
  /** 内环确认进度按健康度取色；暂停/中止/完成优先按状态，避免健康度 neutral 与告警语义冲突 */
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
    // 让它紧贴行文字右侧时也要保证左缘落在行右缘之后，避免压住「时间/确认」两行。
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
      // 以环间缝隙为界：外半圈命中时间环，内半圈命中确认环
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
   * 概览两个列表（当前任务 / 关注事项）共用：切到目标 tab 并滚到对应面板顶部。
   * 两帧等待 tab 内容挂载；任务分解没有筛选与分页，被截断的任务可直接看到。
   */
  const openOverviewList = (tab: DetailTab, selector: string) => {
    setTab(tab);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
    );
  };
  /** 无写日报权限时的统一落点：切到任务分解并高亮该任务行；定位不到时退回任务面板顶部 */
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
  /** 风险口径全部由 deadlineStates 派生：逾期/临近截止与任务表标记同源，阻塞与 Issue 复用现有字段 */
  const nearDueCount = nearDueTasks.length;
  const overdueCount = leaves.filter((task) => deadlineStates.get(task.id) === 'overdue').length;
  const blockedCount = leaves.filter((task) => task.blocked && task.progress < 100).length;
  /** 逾期/阻塞/临近截止跳到任务分解；Issue 回概览并滚动到 Issue 区块 */
  const jumpFromRisk = (key: string) => {
    if (key !== 'issue') {
      setTab('tasks');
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
  /** 项目启动前（规划中 / 启动确认中）不允许填报进度；进行中若启动确认未完成或变更审批中也暂不允许 */
  const startup = data.startup;
  const startupActive = Boolean(startup?.active);
  const startupInvite = startup?.myInvite ?? null;
  const startupAutoConfirmed = Boolean(startupInvite?.comment?.includes('自动确认'));
  const needsStartupConfirm = Boolean(startupActive && startupInvite?.status === 'pending');

  /** 任务负责人可写日报并在自己的任务下拆子任务；一级任务与状态流转仍由项目负责人维护。 */
  const isProjectManager =
    can('project:settings') && (actor?.dataScope === 'all' || project.owner === actor?.name);
  const isProjectOwner =
    Boolean(actor?.name) &&
    (project.owner === actor?.name ||
      (actor?.dataScope === 'all' && (can('project:settings') || can('project:task'))));

  /** S3.8：状态动作入口一律以服务端 actions 为准，不再用前端 isProjectManager 复刻权限 */
  const serverActionOf = (key: string) =>
    (data?.actions ?? []).find((item) => item.action === key);
  const runProjectTransition = async (action: string, reason?: string) => {
    if (!project) return;
    setTransitionBusy(true);
    try {
      const result = await api.transitionProject(project.id, {
        action,
        reason,
        expectedVersion: data?.version
      });
      toast(result.effects?.[0] || `${serverActionOf(action)?.label || action} 已完成`, 'success');
      setTransitionAction(null);
      setTransitionReason('');
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setTransitionBusy(false);
    }
  };
  const requestProjectTransition = (item: NonNullable<ProjectDetailData['actions']>[number] | undefined) => {
    if (!item?.enabled) return;
    if (item.reasonSpec) {
      setTransitionAction(item);
      setTransitionReason('');
      return;
    }
    setConfirmDialog({
      title: item.confirm?.title || item.label,
      description: item.confirm?.body || item.label,
      confirmLabel: item.label,
      onConfirm: () => {
        void runProjectTransition(item.action);
      }
    });
  };

  /** S3.2：立项审批状态与重新提交（驳回/撤回/取消后） */
  const initiation = data?.initiation;
  const resubmitInitiation = async () => {
    if (!project || initiationSubmitting) return;
    setInitiationSubmitting(true);
    try {
      await api.resubmitProjectInitiation(project.id);
      toast('已重新提交立项审批', 'success');
      reload();
    } catch (error) {
      toast((error as Error).message, 'error');
    } finally {
      setInitiationSubmitting(false);
    }
  };

  /** 项目日报页签：沿用日报权限口径，非全局 / 非日报管理员 / 非项目负责人只能看本人 */
  const canReadAllReports =
    Boolean(actor?.name) &&
    (actor?.dataScope === 'all' || can('daily:viewAll') || project.owner === actor?.name);
  const todayInput = toDateInput(new Date());
  const shiftDailyDate = (offset: number) => {
    const next = parseLocalDate(dailyDate);
    next.setDate(next.getDate() + offset);
    const value = toDateInput(next);
    if (value > todayInput) return;
    setDailyDate(value);
  };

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
  /** 概览内滚动定位：锚点都在当前页签，不切页签 */
  const scrollOverviewTo = (selector: string) => {
    document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  /**
   * 首屏「今日需你处理」：只复用已加载数据，按「启动/审批 > 验收 > 逾期 > 阻塞 > 临期 > Issue > 缺报」排序。
   * 每项的落点：审批/启动回本页阶段卡，验收回本页验收区，任务类切任务页签定位分组，Issue 回本页 Issue 卡，缺报回日报覆盖卡。
   */
  const pmActionItems: {
    key: string;
    label: string;
    hint: string;
    count: number;
    tone: 'danger' | 'warning' | 'accent' | 'neutral';
    icon: typeof Clock3;
    onClick: () => void;
  }[] = [];
  if (needsStartupConfirm) {
    pmActionItems.push({
      key: 'startup',
      label: '启动确认',
      hint: '你的任务内容与日期待确认',
      count: 1,
      tone: 'accent',
      icon: ClipboardCheck,
      onClick: () => scrollOverviewTo('.flow-current')
    });
  }
  if (canDecideChange && activeChange && activeChange.nodeCount > activeChange.decidedCount) {
    pmActionItems.push({
      key: 'change',
      label: '变更审批',
      hint: `${activeChange.code} · 当前节点等你决策`,
      count: activeChange.nodeCount - activeChange.decidedCount,
      tone: 'warning',
      icon: GitCompareArrows,
      onClick: () => scrollOverviewTo('.flow-current')
    });
  }
  if (isProjectManager && (data.pendingAcceptances ?? []).length) {
    pmActionItems.push({
      key: 'acceptance',
      label: '待验收',
      hint: '任务已提交验收，等你确认',
      count: (data.pendingAcceptances ?? []).length,
      tone: 'accent',
      icon: ClipboardCheck,
      onClick: () => scrollOverviewTo('.status-acceptances')
    });
  }
  if (overdueCount) {
    pmActionItems.push({
      key: 'overdue',
      label: '逾期任务',
      hint: '已过截止日期，需要重排或升级',
      count: overdueCount,
      tone: 'danger',
      icon: Clock3,
      onClick: () => jumpFromRisk('overdue')
    });
  }
  if (blockedCount) {
    pmActionItems.push({
      key: 'blocked',
      label: '阻塞任务',
      hint: '有明确阻塞原因，需要协调',
      count: blockedCount,
      tone: 'danger',
      icon: Ban,
      onClick: () => jumpFromRisk('blocked')
    });
  }
  if (nearDueCount) {
    pmActionItems.push({
      key: 'nearDue',
      label: '临近截止',
      hint: '7 天内到期，确认是否能交付',
      count: nearDueCount,
      tone: 'warning',
      icon: Timer,
      onClick: () => jumpFromRisk('nearDue')
    });
  }
  if (openIssues.length) {
    pmActionItems.push({
      key: 'issue',
      label: '未关闭 Issue',
      hint: '风险 / 缺陷 / 外部依赖未闭环',
      count: openIssues.length,
      tone: 'warning',
      icon: AlertTriangle,
      onClick: () => jumpFromRisk('issue')
    });
  }
  if (isProjectManager && data.dailyCoverage.summary.missingToday) {
    pmActionItems.push({
      key: 'daily',
      label: '今日缺报',
      hint: '应报人今天还没提交日报',
      count: data.dailyCoverage.summary.missingToday,
      tone: 'neutral',
      icon: ClipboardCheck,
      onClick: () => setTab('activity')
    });
  }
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

  /* ── 管理视角决策摘要派生 ── */
  const earned = cockpit.data?.earned;
  const health = healthDetail.data?.health;
  const progressGapValue = Math.round((actualProgress - timeProgress) * 10) / 10;
  const expectedFinishDate = earned?.forecastFinishDate || project.baseline?.finishDate || '';
  const delayedWorkdays = earned?.forecastDelayWorkdays ?? health?.earned.delayWorkdays ?? 0;
  const spiValue = earned?.spi ?? health?.earned.spi ?? null;
  const cpiValue = earned?.cpi ?? health?.earned.cpi ?? null;
  const openIssueCount = openIssues.length;
  const openAlertCount = openAlerts.length;
  const riskCount = overdueCount + blockedCount + nearDueCount;
  const teamRows = cockpit.data?.teamToday ?? [];
  const activeMembers = teamRows.filter((row) => row.taskCount > 0).length;
  const blockedMembers = teamRows.filter((row) => row.blockedCount > 0).length;
  // 日报汇总只保留概览仍需要的「应报 / 今日缺报」两项；7 天明细在「项目日报」页签
  const reportExpected = data.dailyCoverage.summary.expected;
  const reportMissing = data.dailyCoverage.summary.missingToday;
  const acceptancePending = (data.pendingAcceptances ?? []).length;
  const closureRate = taskStats.total ? Math.round((taskStats.done / taskStats.total) * 100) : 0;
  const changeCount = hasReviewingChange ? 1 : 0;
  // P2a：服务端详情头（summary）优先，旧页面数据作为兜底
  const brief = data?.summary ?? null;
  // P2a 修复：概览只保留服务端 verdict 一个结论来源，前端不再二次判定
  const pmVerdict = brief?.verdict
    ? {
        tone: brief.verdict.tone as 'success' | 'warning' | 'danger',
        label: brief.verdict.label,
        title: brief.verdict.title,
        detail: brief.verdict.detail
      }
    : {
        tone: 'success' as const,
        label: '整体可控',
        title: `${project.name} · ${project.status}`,
        detail: '项目结论由服务端统一装配；当前没有额外风险提示。'
      };
  const paceLabel = progressGapValue < -10 ? '明显滞后' : progressGapValue < 0 ? '略有滞后' : progressGapValue > 0 ? '领先计划' : '与计划同步';
  const costHealthLabel = cpiValue == null ? '数据不足' : cpiValue >= 1 ? '成本受控' : cpiValue >= 0.9 ? '成本略有超支' : '成本超支';
  const schedulePressure = spiValue == null ? '暂无绩效' : spiValue >= 1 ? '按期推进' : spiValue >= 0.8 ? '进度需关注' : '进度明显承压';
  const pmMetrics: {
    key: string; label: string; value: string; note: string;
    tone?: 'success' | 'warning' | 'danger';
    trend?: 'up' | 'down' | 'flat';
    target: PmTarget;
  }[] = [
    { key: 'pace', label: '交付节奏', value: paceLabel, note: '基于确认进度与时间进度对比', tone: progressGapValue < -10 ? 'danger' : progressGapValue < 0 ? 'warning' : 'success', trend: progressGapValue > 0 ? 'up' : progressGapValue < 0 ? 'down' : 'flat', target: { kind: 'scroll', selector: '.status-progress' } },
    { key: 'schedule', label: '进度绩效判断', value: schedulePressure, note: 'SPI 越低，完工日期越可能顺延', tone: spiValue != null && spiValue < 0.8 ? 'danger' : spiValue != null && spiValue < 1 ? 'warning' : undefined, target: { kind: 'scroll', selector: '.project-analysis' } },
    { key: 'cost', label: '成本健康度', value: costHealthLabel, note: '每投入 1 工时产出的挣值判断', tone: cpiValue != null && cpiValue < 0.9 ? 'danger' : cpiValue != null && cpiValue < 1 ? 'warning' : undefined, target: { kind: 'scroll', selector: '.project-analysis' } },
    { key: 'risk', label: '风险集中度', value: overdueCount + blockedCount >= 5 ? '高' : overdueCount + blockedCount > 0 ? '中' : '低', note: '逾期与阻塞任务的集中程度', tone: overdueCount || blockedCount ? 'danger' : 'success', target: { kind: 'scroll', selector: '.risk-panel' } },
    { key: 'team', label: '团队阻力', value: blockedMembers ? '有成员遇阻' : '协作正常', note: '按责任人汇总的阻塞情况', tone: blockedMembers ? 'warning' : 'success', target: { kind: 'scroll', selector: '.project-team-panel' } },
    { key: 'quality', label: '验收关注', value: acceptancePending ? '有待验收任务' : '无待验收', note: '任务完成后的确认环节', tone: acceptancePending ? 'warning' : 'success', target: { kind: 'scroll', selector: '.status-acceptances' } },
    { key: 'reports', label: '日报参与', value: reportMissing ? '存在缺报' : reportExpected ? '全员已报' : '应报人未设定', note: '按当日应报名单判断', tone: reportMissing ? 'warning' : 'success', target: { kind: 'tab', tab: 'activity' } },
    { key: 'scope', label: '范围稳定性', value: changeCount ? '变更审批中' : '范围稳定', note: '在途变更会影响周期与基线', tone: changeCount ? 'warning' : 'success', target: { kind: 'scroll', selector: '.flow-current' } }
  ];
  /** 摘要跳转：页内滚动优先，跨页签先切页签。 */
  const navigateFromSummary = (target: PmTarget) => {
    if (target.kind === 'link') {
      window.location.assign(target.href);
      return;
    }
    const scroll = () => {
      if (!target.selector) return;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          document.querySelector(target.selector!)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        })
      );
    };
    const desiredTab = target.kind === 'scroll' ? target.tab ?? tab : target.tab;
    if (desiredTab !== tab) { setTab(desiredTab); scroll(); return; }
    scroll();
  };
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
  /** 进度填报禁用原因：与后端写回校验文案保持一致 */
  const checkinBlockedReason =
    project.status === 'in_progress'
      ? startupConfirming
        ? '启动确认未完成，暂不能填报进度'
        : changeReviewing
          ? '变更审批中，暂不能填报进度'
          : ''
      : '';
  const checkinAllowed = !isPlanning && !isClosed && !checkinBlockedReason;
  /** 日报入口统一判定：与后端写回的三层校验一致——角色权限、任务责任人/项目负责人、项目状态 */
  const canCheckinTask = (task: Task) =>
    checkinAllowed &&
    can('project:checkin') &&
    (assigneeNames(task).includes(actor?.name ?? '') || isProjectOwner);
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
  /** P2e 今日待办：验收、启动确认与我的未完成任务合并，最多 5 条 */
  const todayFeed = overviewFeed.data?.today;
  const todayItems: {
    key: string;
    kind: string;
    label: string;
    note: string;
    tone: 'danger' | 'warning' | 'info';
    onClick: () => void;
  }[] = [];
  if (todayFeed?.startup?.active && todayFeed.startup.pendingNames?.includes(actor?.name ?? '')) {
    todayItems.push({
      key: 'startup',
      kind: '启动',
      label: '确认项目启动范围与计划',
      note: '待你确认',
      tone: 'warning',
      onClick: () => setLaunchOpen(true)
    });
  }
  for (const item of todayFeed?.acceptances ?? []) {
    todayItems.push({
      key: `acceptance-${item.id}`,
      kind: '验收',
      label: `验收：${item.taskTitle}`,
      note: `${item.applicant} 提交`,
      tone: 'warning',
      onClick: () => setTab('delivery')
    });
  }
  for (const item of todayFeed?.myTasks ?? []) {
    const target = allTaskNodes.find((task) => task.id === item.id);
    todayItems.push({
      key: `task-${item.id}`,
      kind: '任务',
      label: item.title,
      note: item.dueDate ? `截止 ${item.dueDate}` : '未设截止',
      tone: 'info',
      onClick: () => {
        if (target) setDrawerTask(target);
        else setTaskView('list');
      }
    });
  }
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
  const deleteTask = (task: Task) => {
    setConfirmDialog({
      title: `删除任务「${task.title}」？`,
      description: '删除后不可恢复；已启动项目请改用项目变更流程。',
      confirmLabel: '删除任务',
      onConfirm: async () => {
        try {
          await api.deleteTask(task.id);
          toast(`已删除任务「${task.title}」`);
          reload();
        } catch (requestError) {
          toast((requestError as Error).message, 'error');
        }
      }
    });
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
      <div className={`project-doc-row flex items-center gap-[10px] px-2 py-[9px] border border-transparent rounded-[9px] transition-colors hover:bg-[var(--hover-surface)] hover:shadow-[inset_0_0_0_1px_var(--hover-line),inset_4px_0_0_var(--accent-500)] focus-within:bg-[var(--hover-surface)] focus-within:shadow-[inset_0_0_0_1px_var(--hover-line),inset_4px_0_0_var(--accent-500)] max-[621px]:items-start max-[481px]:flex-wrap [&.is-manual_.project-doc-kind]:border-[var(--accent-200)] [&.is-manual_.project-doc-kind]:text-[var(--accent-700)] [&.is-manual_.project-doc-kind]:bg-[var(--accent-50)] ${doc.source === 'project' ? 'is-manual' : ''}`} key={doc.id}>
        <span className={`project-doc-icon inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-lg text-[var(--ink-500)] bg-[var(--surface-muted)] [&.tone-requirement]:text-[var(--accent-600)] [&.tone-requirement]:bg-[var(--accent-50)] [&.tone-design]:text-[var(--info-600)] [&.tone-design]:bg-[var(--info-50)] [&.tone-review]:text-[var(--warning-700)] [&.tone-review]:bg-[var(--warning-50)] tone-${doc.kind}`}>
          <Icon size={14} />
        </span>
        <div className="project-doc-main flex-auto min-w-0 [&>p]:mt-[3px] [&>p]:overflow-hidden [&>p]:text-[var(--ink-600)] [&>p]:text-[length:var(--text-meta)] [&>p]:leading-[1.5] [&>p]:truncate">
          <div className="project-doc-top flex items-center gap-[7px] [&>strong]:overflow-hidden [&>strong]:text-[var(--ink-900)] [&>strong]:text-[11.5px] [&>strong]:font-semibold [&>strong]:truncate">
            <strong>{doc.title}</strong>
            <span className="project-doc-kind shrink-0 px-1.5 py-0.5 border border-[var(--line)] rounded bg-[var(--surface-soft)] text-[var(--ink-500)] text-[length:var(--text-meta)] font-semibold">{doc.kindLabel}</span>
          </div>
          {doc.note ? <p>{doc.note}</p> : null}
          <span className="project-doc-meta block mt-0.5 text-[var(--ink-400)] text-[length:var(--text-meta)]">
            {doc.owner ? `${doc.owner} · ` : ''}
            {doc.createdAt ? formatShortDateTime(doc.createdAt) : ''}
            {doc.docSize ? ` · ${(doc.docSize / 1024).toFixed(0)} KB` : ''}
          </span>
        </div>
        {href ? (
          doc.docStored ? (
            <a className="project-doc-open inline-flex items-center gap-1 shrink-0 h-6 px-[9px] border border-[var(--line)] rounded-[7px] bg-[var(--surface)] text-[var(--ink-600)] text-[length:var(--text-meta)] font-semibold no-underline transition-colors hover:border-[var(--accent-200)] hover:text-[var(--accent-700)] max-[621px]:h-[22px] max-[621px]:px-[7px]" href={href}>
              <Download size={12} /> 下载
            </a>
          ) : (
            <a className="project-doc-open inline-flex items-center gap-1 shrink-0 h-6 px-[9px] border border-[var(--line)] rounded-[7px] bg-[var(--surface)] text-[var(--ink-600)] text-[length:var(--text-meta)] font-semibold no-underline transition-colors hover:border-[var(--accent-200)] hover:text-[var(--accent-700)] max-[621px]:h-[22px] max-[621px]:px-[7px]" href={href} target="_blank" rel="noreferrer">
              <ExternalLink size={12} /> 打开
            </a>
          )
        ) : null}
        {isProjectOwner && !isClosed && doc.source === 'project' ? (
          <button
            className="icon-button project-doc-remove shrink-0 text-[var(--ink-400)] hover:text-[var(--danger-600)]"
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
  const startAction = serverActionOf('start');
  if (startAction?.allowed && isPlanning && !startupActive) {
    headerActionButtons.push(
      <button className="btn btn-primary btn-sm" key="header-launch" onClick={() => setLaunchOpen(true)}>
        <Play size={13} /> 启动项目
      </button>
    );
  }
  // S3.8：暂停/恢复/申请结项/中止按服务端 actions 渲染；enabled=false 不展示
  const pauseAction = serverActionOf('pause');
  if (pauseAction?.enabled) {
    headerActionButtons.push(
      <button
        className="btn btn-secondary btn-sm"
        key="header-pause"
        onClick={() => requestProjectTransition(pauseAction)}
      >
        <Timer size={13} /> {pauseAction.label}
      </button>
    );
  }
  const resumeAction = serverActionOf('resume');
  if (resumeAction?.enabled) {
    headerActionButtons.push(
      <button
        className="btn btn-primary btn-sm"
        key="header-resume"
        onClick={() => requestProjectTransition(resumeAction)}
      >
        <Play size={13} /> {resumeAction.label}
      </button>
    );
  }
  const completeAction = serverActionOf('complete');
  if (completeAction?.enabled) {
    headerActionButtons.push(
      <button
        className="btn btn-primary btn-sm"
        key="header-complete"
        onClick={() => requestProjectTransition(completeAction)}
      >
        <CheckCircle2 size={13} /> {completeAction.label}
      </button>
    );
  }
  const abortAction = serverActionOf('abort');
  if (abortAction?.enabled) {
    headerActionButtons.push(
      <button
        className="btn btn-secondary btn-sm"
        key="header-abort"
        onClick={() => requestProjectTransition(abortAction)}
      >
        <Ban size={13} /> {abortAction.label}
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

  /** 概览卡正文：仅展示非空字段，避免渲染空标题 */
  const briefDescription = (project.description ?? '').trim();
  const briefGoal = (project.goal ?? '').trim();
  /** 页头「项目简介」默认那一行：优先给目标，没有目标时退回概述 */
  const briefPreview = briefGoal || briefDescription;

  return (
    <div className="page project-detail-page [--list-row-inset:9px] [--overview-list-inset:22px] max-[761px]:[--overview-list-inset:20px] max-[561px]:[--overview-list-inset:16px]">
      <Link to="/projects" className="back-link">
        <ArrowLeft size={14} /> 返回项目列表
      </Link>

      <section className="detail-hero detail-title-card project-title-card mb-[12px]!">
        <div className="detail-hero-main">
          <span className={`title-watermark tone-${watermarkTone}`} aria-hidden="true">
            {watermarkLabel}
          </span>
          {/* 徽标与操作同处顶行：操作不再单独占一列，避免右侧竖向堆叠把标头撑高 */}
          <div className="detail-hero-head">
            <div className="detail-hero-badges">
              <span className="detail-code">{project.code}</span>
              <ProjectStatusBadge status={project.status} label={flowLabel} tone={flowTone} />
              <PriorityBadge priority={project.priority} />
              {/* 健康度评分已放标题区独立展示（project-title-health），徽标行不再重复 */}
            </div>
            <aside className="detail-hero-rail">
              <div className="detail-hero-actions">
                <Link className="btn btn-ghost btn-sm" to={`/projects/${project.id}/retrospective`}>
                  <FileText size={13} />
                  结项复盘
                </Link>
                <button className="btn btn-ghost btn-sm" onClick={reload}>
                  <RefreshCw size={13} />
                  刷新
                </button>
                {headerActionButtons}
              </div>
            </aside>
          </div>
          <h1 className="detail-hero-title max-[761px]:mt-[17px]!">{project.name}</h1>
          <div className="detail-hero-meta mt-[20px]! max-[761px]:mt-[20px]! max-[481px]:mt-[28px]!">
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
            {/* 需求→项目的血缘只需可追溯：主需求编号直达，合并需求用下拉逐条列出 */}
            {linkedRequirements.length ? (
              <>
                <span className="meta-divider" />
                <span className="inline-flex items-center gap-1">
                  <FileText size={12} aria-hidden="true" />
                  {linkedRequirements.length === 1 ? (
                    <Link
                      className="project-requirement-link"
                      to={`/requirements/${linkedRequirements[0].id}`}
                      title={`${linkedRequirements[0].code} · ${linkedRequirements[0].title}`}
                    >
                      来源 {linkedRequirements[0].code}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="project-requirement-trace"
                      aria-expanded={requirementTraceOpen}
                      aria-controls={requirementTraceId}
                      onClick={() => setRequirementTraceOpen((v) => !v)}
                    >
                      来源 {linkedRequirements.length} 项需求
                      <ChevronRight size={11} aria-hidden="true" className={`transition-transform duration-150${requirementTraceOpen ? ' rotate-90' : ''}`} />
                    </button>
                  )}
                </span>
              </>
            ) : null}
          </div>
          {/* 多需求血缘：内联展开，避免浮层被标题卡 overflow:hidden 裁切 */}
          {linkedRequirements.length > 1 && requirementTraceOpen ? (
            <div id={requirementTraceId} className="project-requirement-panel mt-[10px] flex flex-wrap gap-[6px]">
              {linkedRequirements.map((item) => (
                <Link key={`${item.merged ? 'merged' : 'main'}-${item.id}`} to={`/requirements/${item.id}`} className="project-requirement-chip" title={`${item.code} · ${item.title}`}>
                  <FileText size={11} aria-hidden="true" />
                  <span className="project-requirement-code">{item.code}</span>
                  <span className="project-requirement-title">{item.title}</span>
                </Link>
              ))}
            </div>
          ) : null}
          {/* 项目简介：页头唯一入口，默认一行目标，展开看完整概述与目标；概览页签不再重复整块 */}
          {briefPreview ? (
            <>
              <div className="detail-hero-brief mt-[11px] flex items-start gap-[10px]">
                <span className="mt-[3px] shrink-0 text-[length:var(--text-meta)] font-semibold tracking-[0.1em] text-[color:var(--hero-gold)]">
                  项目简介
                </span>
                {briefOpen ? null : (
                  <p
                    className="m-0 min-w-0 flex-auto truncate text-[11.5px] leading-[1.6] text-[color:var(--hero-ink-soft)]"
                    title={briefPreview}
                  >
                    {briefPreview}
                  </p>
                )}
                <button
                  type="button"
                  className="inline-flex shrink-0 items-center gap-[3px] h-8 px-[9px] border border-[var(--hero-line-strong)] rounded-[6px] bg-[rgba(255,255,255,0.06)] text-[length:var(--text-meta)] font-medium text-[color:var(--hero-cream)] transition-colors hover:border-[rgba(255,255,255,0.34)] hover:bg-[rgba(255,255,255,0.14)] hover:text-white"
                  aria-expanded={briefOpen}
                  aria-controls={briefPanelId}
                  onClick={() => setBriefOpen((previous) => !previous)}
                >
                  {briefOpen ? '收起' : '展开'}
                  <ChevronRight
                    size={11}
                    aria-hidden="true"
                    className={`transition-transform duration-150${briefOpen ? ' rotate-90' : ''}`}
                  />
                </button>
              </div>
              {briefOpen ? (
                <div
                  id={briefPanelId}
                  className="mt-[10px] flex flex-col gap-[9px] rounded-[10px] border border-[var(--hero-line)] bg-[rgba(255,255,255,0.06)] px-[12px] py-[10px]"
                >
                  {briefDescription ? (
                    <div className="flex flex-col gap-[3px]">
                      <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.05em] text-[color:var(--hero-ink-mute)]">
                        项目概述
                      </span>
                      <p className="m-0 whitespace-pre-line text-[11.5px] leading-[1.7] text-[color:var(--hero-ink-soft)] [overflow-wrap:anywhere]">
                        {briefDescription}
                      </p>
                    </div>
                  ) : null}
                  {briefGoal ? (
                    <div className="flex flex-col gap-[3px]">
                      <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.05em] text-[color:var(--hero-ink-mute)]">
                        项目目标
                      </span>
                      <p className="m-0 whitespace-pre-line text-[11.5px] leading-[1.7] text-[color:var(--hero-ink-soft)] [overflow-wrap:anywhere]">
                        {briefGoal}
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </section>

      {initiation?.enabled && initiation.status !== 'approved' && initiation.status !== 'disabled' ? (
        <div
          className={`mb-[12px] flex flex-wrap items-center gap-[8px] rounded-[12px] border px-[14px] py-[10px] text-[11.5px] ${
            initiation.status === 'rejected'
              ? 'border-[var(--danger-100)] bg-[var(--danger-50)] text-[color:var(--danger-800)]'
              : initiation.status === 'running'
                ? 'border-[var(--warning-100)] bg-[var(--warning-50)] text-[color:var(--warning-800)]'
                : 'border-[var(--line)] bg-[var(--surface-soft)] text-[color:var(--ink-600)]'
          }`}
        >
          <ClipboardCheck size={14} />
          {initiation.status === 'running' ? (
            <span>
              立项审批中：{initiation.steps.map((step) => step.label).join(' → ')}；通过后即可发起启动确认。
            </span>
          ) : initiation.status === 'rejected' ? (
            <span>
              立项审批已驳回{initiation.reason ? `：${initiation.reason}` : ''}；修正后可由项目负责人重新提交。
            </span>
          ) : initiation.status === 'none' ? (
            <span>该项目还没有立项审批记录。</span>
          ) : (
            <span>
              立项审批已{initiation.status === 'withdrawn' ? '撤回' : '取消'}
              {initiation.reason ? `：${initiation.reason}` : ''}；可重新提交。
            </span>
          )}
          {initiation.status !== 'running' && isProjectOwner && project.status === 'planning' ? (
            <button
              type="button"
              className="btn btn-primary btn-sm ml-auto"
              onClick={resubmitInitiation}
              disabled={initiationSubmitting}
            >
              {initiationSubmitting ? <Spinner size={13} /> : null}
              重新提交立项审批
            </button>
          ) : null}
        </div>
      ) : null}

      <Tabs
        ariaLabel="项目详情视图"
        items={[
          { key: 'overview', label: '概览' },
          { key: 'tasks', label: '任务', count: taskStats.total },
          { key: 'delivery', label: '交付', count: (brief?.acceptance?.pending ?? 0) + documents.length },
          { key: 'activity', label: '动态' }
        ]}
        value={tab}
        onChange={setTab}
      />

      {/* 页签内容：role=tabpanel + aria-labelledby 与 Tabs 触发器一一对应（display:contents 不改布局） */}
      <div
        role="tabpanel"
        id={`tabpanel-${tab}`}
        aria-labelledby={`tab-${tab}`}
        style={{ display: 'contents' }}
      >

      {tab === 'overview' && (
        <>
      {/* P2a 详情头骨架：结论 + 下一步 + 4 个读数（服务端 summary 统一下发，1440×900 首屏可见） */}
      {brief ? (
        <section className="overview-panel panel mb-[14px] min-w-0 px-[var(--overview-list-inset)] py-[13px]" aria-labelledby="project-brief-title">
          <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
            <div className="min-w-[260px] flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`inline-flex h-[22px] items-center rounded-full px-2 text-[11px] font-[650] ${
                  brief.verdict?.tone === 'danger'
                    ? 'bg-[var(--danger-50)] text-[var(--danger-700)]'
                    : brief.verdict?.tone === 'warning'
                      ? 'bg-[var(--warning-50)] text-[var(--warning-700)]'
                      : 'bg-[var(--success-50)] text-[var(--success-700)]'
                }`}>
                  {brief.verdict?.label || '结论'}
                </span>
                <strong id="project-brief-title" className="text-[13px] font-[650] leading-[1.4] text-[var(--ink-900)]">
                  {brief.verdict?.title || `${brief.name} · ${brief.statusLabel}`}
                </strong>
              </div>
              <p className="mt-[5px] mb-0 line-clamp-2 text-[12px] leading-[1.55] text-[var(--ink-600)]">
                {brief.verdict?.detail || '项目结论由服务端统一装配：进度、健康度、里程碑与 Issue 综合判断。'}
              </p>
              <div className="mt-[7px] flex flex-wrap items-center gap-x-3 gap-y-1.5">
                {brief.nextActions?.length ? (
                  brief.nextActions.slice(0, 3).map((item) => (
                    <a
                      key={item.key}
                      className="inline-flex items-center gap-1 text-[12px] font-[600] text-[var(--accent-700)] hover:underline"
                      href={`/projects/${id}${item.href}`}
                    >
                      <ArrowUpRight size={12} aria-hidden="true" />
                      {item.label}
                    </a>
                  ))
                ) : (
                  <span className="text-[12px] text-[var(--ink-500)]">当前没有需要你处理的事项</span>
                )}
              </div>
            </div>
            <dl className="m-0 grid shrink-0 grid-cols-4 gap-[10px] max-[1100px]:grid-cols-2">
              {[
                { label: '确认进度', value: `${brief.progress?.confirmed ?? 0}%`, note: `计划 ${brief.progress?.expected ?? 0}%` },
                { label: '健康度', value: brief.health?.label || '—', note: brief.health?.tone === 'danger' ? '需干预' : '综合评估' },
                { label: '里程碑', value: `${brief.milestoneStats?.achieved ?? 0}/${brief.milestoneStats?.total ?? 0}`, note: brief.milestoneStats?.nextDueDate ? `下一个 ${brief.milestoneStats.nextDueDate.slice(5)}` : '暂无里程碑' },
                { label: '未闭环 Issue', value: String(brief.issueStats?.open ?? 0), note: `阻塞 ${brief.issueStats?.blocking ?? 0}` }
              ].map((metric) => (
                <div key={metric.label} className="min-w-[86px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[10px] py-[7px]">
                  <dt className="text-[11px] font-[600] text-[var(--ink-500)]">{metric.label}</dt>
                  <dd className="m-0 mt-[2px] text-[16px] font-[650] leading-[1.2] text-[var(--ink-900)]">{metric.value}</dd>
                  <dd className="m-0 text-[11px] leading-[1.4] text-[var(--ink-400)]">{metric.note}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      ) : null}
      {/* P1.5 项目测试负责人：Issue 默认验证人来源 */}
      <ProjectTestLeads projectId={Number(id)} />
      {/* P2b 项目周状态：一句话叙事，不覆盖健康分；周五 18:00 截止 */}
      {brief ? (
        <section className="overview-panel panel mb-[14px] min-w-0 px-[var(--overview-list-inset)] py-[11px]" aria-label="项目周状态">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span className="text-[11px] font-[650] tracking-[0.04em] text-[var(--ink-400)]">WEEKLY STATUS</span>
              {brief.statusUpdate?.latestState ? (
                <Badge tone={brief.statusUpdate.latestState === 'on_track' ? 'success' : brief.statusUpdate.latestState === 'at_risk' ? 'warning' : 'danger'}>
                  {brief.statusUpdate.latestState === 'on_track' ? '按计划' : brief.statusUpdate.latestState === 'at_risk' ? '有风险' : '偏离计划'}
                </Badge>
              ) : (
                <Badge tone={brief.statusUpdate?.overdue ? 'danger' : brief.statusUpdate?.due ? 'warning' : 'neutral'}>
                  {brief.statusUpdate?.overdue ? '本周未更新 · 已逾期' : brief.statusUpdate?.due ? '本周未更新' : '本周待更新'}
                </Badge>
              )}
              <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-600)]">
                {brief.statusUpdate?.latestSummary || '用一句话说明本周项目状态与风险，让部门与管理层快速对齐。'}
              </span>
              {brief.statusUpdate?.periodStart ? (
                <span className="text-[11px] text-[var(--ink-400)]">
                  {brief.statusUpdate.periodStart} ~ {brief.statusUpdate.periodEnd}
                </span>
              ) : null}
              {!brief.statusUpdate?.latestState && brief.statusUpdate?.latest ? (
                <button
                  type="button"
                  className="inline-flex min-w-0 max-w-full items-center gap-1 truncate rounded-[6px] bg-[var(--warning-50)] px-2 py-1 text-[11px] text-[var(--warning-700)]"
                  title={`补交上一期：${brief.statusUpdate.latest.summary}`}
                  onClick={() => {
                    setStatusForm({
                      state: brief.statusUpdate?.latest?.state || 'on_track',
                      summary: brief.statusUpdate?.latest?.summary || '',
                      risks: '',
                      nextSteps: '',
                      periodStart: brief.statusUpdate?.latest?.periodStart || ''
                    });
                    setStatusOpen(true);
                  }}
                >
                  <History size={12} /> 补交上一期 {brief.statusUpdate.latest.periodStart}：{brief.statusUpdate.latest.summary}
                </button>
              ) : null}
            </div>
            {brief.capabilities?.recordStatus !== false ? (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setStatusForm({
                    state: (brief.statusUpdate?.latestState as string) || 'on_track',
                    summary: brief.statusUpdate?.latestSummary || '',
                    risks: '',
                    nextSteps: '',
                    periodStart: brief.statusUpdate?.options?.[0]?.periodStart || brief.statusUpdate?.periodStart || ''
                  });
                  setStatusOpen(true);
                }}
              >
                <SquarePen size={13} /> {brief.statusUpdate?.latestState ? '更新周状态' : '填写周状态'}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}
      {/* P2e 概览固定顺序：结论 + 下一步 + 4 读数（上方）→ 今日待办 → 最近动态 → 折叠的进度/资源 */}
      <section className="overview-panel panel mb-[14px] min-w-0" aria-labelledby="today-todo-title">
        <DetailCardHead
          kicker="TODAY"
          title="今日待办"
          id="today-todo-title"
          count={todayItems.length ? `${todayItems.length} 项` : undefined}
          description="合并验收、启动确认与我的未完成任务，最多显示 5 条"
          action={
            overviewFeed.loading ? <Spinner size={13} /> : (
              <button type="button" className="icon-button" aria-label="刷新今日待办" onClick={() => overviewFeed.reload()}>
                <RefreshCw size={13} />
              </button>
            )
          }
        />
        <div className="overview-today-body px-[var(--overview-list-inset)] pt-[14px] pb-[15px]">
          {overviewFeed.error ? (
            <ErrorBlock message={overviewFeed.error} onRetry={overviewFeed.reload} />
          ) : todayItems.length ? (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {todayItems.slice(0, 5).map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-[8px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-2 text-left transition hover:border-[var(--line-strong)]"
                    onClick={() => item.onClick()}
                  >
                    <span className={`inline-flex h-[20px] shrink-0 items-center rounded-full px-2 text-[11px] font-[650] ${item.tone === 'danger' ? 'bg-[var(--danger-50)] text-[var(--danger-700)]' : item.tone === 'warning' ? 'bg-[var(--warning-50)] text-[var(--warning-700)]' : 'bg-[var(--info-50)] text-[var(--info-700)]'}`}>
                      {item.kind}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-800)]">{item.label}</span>
                    <span className="shrink-0 text-[11px] text-[var(--ink-400)]">{item.note}</span>
                    <ChevronRight size={14} className="shrink-0 text-[var(--ink-400)]" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState compact icon={CheckCircle2} title="今天没有待你处理的事项" description="验收、启动确认与我的任务都已完成。" />
          )}
        </div>
      </section>

      <section className="overview-panel panel mb-[14px] min-w-0" aria-labelledby="recent-activity-title">
        <DetailCardHead
          kicker="ACTIVITY"
          title="最近动态"
          id="recent-activity-title"
          count={recentActivity.data?.items?.length ? `${recentActivity.data.items.length} 条` : undefined}
          description="里程碑、点检、周状态、任务、验收与链路事件统一取自服务端事件流"
          action={
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setTab('activity')}>
              查看全部 <ArrowRight size={12} />
            </button>
          }
        />
        <div className="overview-activity-body px-[var(--overview-list-inset)] pt-[14px] pb-[15px]">
          {recentActivity.error ? (
            <ErrorBlock message={recentActivity.error} onRetry={recentActivity.reload} />
          ) : recentActivity.loading && !recentActivity.data ? (
            <LoadingBlock label="加载最近动态…" />
          ) : recentActivity.data?.items?.length ? (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {recentActivity.data.items.slice(0, 3).map((event) => (
                <li key={event.id} className="flex items-center gap-2 rounded-[8px] px-1 py-1.5">
                  <span className="inline-flex h-[20px] shrink-0 items-center rounded-full bg-[var(--surface-muted)] px-2 text-[11px] font-[650] text-[var(--ink-600)]">
                    {event.groupLabel}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink-700)]">
                    {event.typeLabel}
                    {event.summary ? ` · ${event.summary}` : ''}
                  </span>
                  <span className="shrink-0 text-[11px] text-[var(--ink-400)]">
                    {event.actor} · {timeAgo(event.at)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState compact icon={History} title="暂无动态" description="里程碑、点检与周状态产生后会出现在这里。" />
          )}
        </div>
      </section>

      <div className="mb-[14px] flex items-center justify-between gap-2 rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-3.5 py-2.5">
        <span className="text-[11.5px] text-[var(--ink-500)]">进度与 EVM、资源与风险默认折叠，展开后仍是原有图表与口径。</span>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((previous) => !previous)}
        >
          {advancedOpen ? '收起深度分析' : '展开进度 / EVM / 风险'}
          <ChevronRight size={12} className={`transition-transform ${advancedOpen ? 'rotate-90' : ''}`} />
        </button>
      </div>

      {advancedOpen ? (
        <>
      {/* 管理者首屏：先给结论与定性判断，再给可执行的行动清单 */}
      <section className={`pm-decision-panel panel mb-[18px] min-w-0 pm-decision-${pmVerdict.tone}`} aria-labelledby="pm-decision-title">
        <DetailCardHead
          kicker="MANAGEMENT BRIEF"
          title="管理视角 · 项目决策摘要"
          id="pm-decision-title"
          description="先给结论与综合判断，具体读数见下方各区块"
          action={
            <span className="pm-decision-stamp inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--surface-soft)] px-2.5 py-[3px] text-[length:var(--text-meta)] font-medium text-[var(--ink-500)]">
              <Activity size={11} aria-hidden="true" />
              数据截至 {formatDate(cockpit.data?.date ?? health?.date ?? project.updatedAt)}
            </span>
          }
        />
        <div className="px-[var(--overview-list-inset)] pt-[14px] pb-[14px]">
          <div className="pm-verdict flex flex-wrap items-start gap-x-[18px] gap-y-3">
            <span className="pm-verdict-mark inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]" aria-hidden="true">
              {pmVerdict.tone === 'danger' ? <AlertTriangle size={17} /> : pmVerdict.tone === 'warning' ? <Clock3 size={17} /> : <ShieldCheck size={17} />}
            </span>
            <div className="min-w-[220px] flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={pmVerdict.tone}>{pmVerdict.label}</Badge>
                <strong className="text-[13px] font-[650] text-[var(--ink-900)]">{pmVerdict.title}</strong>
              </div>
              <p className="mt-1.5 mb-0 text-[12.5px] leading-[1.65] text-[var(--ink-600)]">{pmVerdict.detail}</p>
            </div>
            <div className="pm-verdict-actions flex shrink-0 flex-wrap items-center gap-2">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => navigateFromSummary({ kind: 'tab', tab: 'tasks' })}>
                <ListTree size={13} /> 处理任务
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigateFromSummary({ kind: 'scroll', selector: '.project-analysis' })}>
                <Activity size={13} /> 查看分析
              </button>
            </div>
          </div>
        </div>
        <PmMetricRail metrics={pmMetrics} onNavigate={navigateFromSummary} />
        <div className="pm-decision-foot flex flex-wrap items-center gap-x-4 gap-y-1 px-[var(--overview-list-inset)] py-[8px] text-[12px] leading-[1.6] text-[var(--ink-500)]">
          <span>以上为综合判断；具体读数、预测曲线与待办明细请见下方各区块。</span>
          {openAlertCount ? <span>· 下方「风险与关注」有未闭环项目预警</span> : null}
        </div>
      </section>

      {/* 早会前 30 秒要看的「今天必须我处理」清单 */}
      <section className="panel mb-[18px] min-w-0" aria-labelledby="pm-action-title">
        <DetailCardHead
          kicker="TODAY"
          title={isProjectManager ? '今日需你处理' : '今日待跟进'}
          id="pm-action-title"
          count={pmActionItems.length ? `共 ${pmActionItems.length} 类` : '无需处理'}
          description="早会前需要你决策或跟进的事项，按紧急度排列"
        />
        {pmActionItems.length ? (
          <ul className="m-0 grid list-none grid-cols-3 gap-[10px] px-[var(--overview-list-inset)] pt-[14px] pb-[16px] max-[1181px]:grid-cols-2 max-[761px]:grid-cols-1 max-[761px]:pb-[14px]">
            {pmActionItems.map((item) => {
              const Icon = item.icon;
              const toneClass =
                item.tone === 'danger'
                  ? 'bg-[var(--danger-50)] text-[color:var(--danger-700)]'
                  : item.tone === 'warning'
                    ? 'bg-[var(--warning-50)] text-[color:var(--warning-700)]'
                    : item.tone === 'accent'
                      ? 'bg-[var(--accent-50)] text-[color:var(--accent-700)]'
                      : 'bg-[var(--surface-soft)] text-[color:var(--ink-600)]';
              return (
                <li key={item.key} className="min-w-0">
                  <button
                    type="button"
                    className="flex w-full min-h-[60px] items-center gap-[10px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-[10px] text-left transition-colors hover:border-[var(--accent-200)] hover:bg-[var(--hover-surface)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-600)]"
                    title={`${item.label}：${item.hint}`}
                    onClick={item.onClick}
                  >
                    <span
                      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] ${toneClass}`}
                      aria-hidden="true"
                    >
                      <Icon size={14} />
                    </span>
                    <span className="flex min-w-0 flex-auto flex-col gap-[2px]">
                      <strong className="text-[12px] font-semibold leading-[1.4] text-[var(--ink-800)]">{item.label}</strong>
                      <em className="overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] not-italic leading-[1.4] text-[var(--ink-500)]">
                        {item.hint}
                      </em>
                    </span>
                    <strong className="shrink-0 [font-family:var(--font-display)] text-[17px] font-[650] tabular-nums text-[var(--ink-900)]">
                      {item.count}
                    </strong>
                    <ChevronRight size={14} className="shrink-0 text-[var(--ink-400)]" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="m-0 flex items-center gap-2 px-[var(--overview-list-inset)] pt-[14px] pb-[16px] text-[length:var(--text-meta)] leading-[1.6] text-[var(--ink-500)]">
            <ShieldCheck size={13} className="shrink-0 text-[color:var(--accent-600)]" aria-hidden="true" />
            今天没有必须由你处理的事项，保持当前节奏即可。
          </p>
        )}
      </section>

      <section className="panel progress-analysis-panel mb-[18px] min-w-0" aria-labelledby="progress-analysis-title">
        <DetailCardHead
          kicker="PROGRESS & PERFORMANCE"
          title="进度与绩效分析"
          id="progress-analysis-title"
          description="进度双环 · EVM 挣值曲线 · 工时与任务燃尽"
          side={
            healthDetail.data?.health ? (
              <HealthScoreCard
                health={healthDetail.data.health}
                chip
                onSaved={() => {
                  healthDetail.reload();
                  reload();
                }}
              />
            ) : null
          }
        />
        <div className="status-metrics relative grid grid-cols-2 items-center gap-[22px] px-[var(--overview-list-inset)] py-[14px] border-b border-transparent after:absolute after:right-[var(--overview-list-inset)] after:bottom-0 after:left-[var(--overview-list-inset)] after:h-px after:bg-[var(--line)] after:pointer-events-none after:content-[''] last:after:hidden max-[761px]:grid-cols-1 max-[761px]:gap-4 max-[761px]:py-[15px]">
          <div className="status-metric-block">
            <span className="status-metric-label block mb-2 text-[var(--ink-400)] text-[length:var(--text-meta)] font-semibold tracking-[0.06em]">整体进度</span>
            {!hasProgressData ? (
              <p className="status-metric-empty m-0 text-[var(--ink-500)] text-[11px] leading-[1.6]">暂无进度数据</p>
            ) : (
              <div
                ref={progressRef}
                className={`status-progress relative flex items-center gap-[14px]${ringActive ? ` is-${ringActive}-active` : ''}`}
                role="group"
                aria-label={`整体进度：时间进度 ${timeProgress}%，确认进度 ${actualProgress}%`}
              >
                <div
                  className="status-progress-dial relative flex-none w-24 h-24 [&>strong]:absolute [&>strong]:inset-0 [&>strong]:grid [&>strong]:place-items-center [&>strong]:pointer-events-none [&>strong]:text-[var(--ink-900)] [&>strong]:[font-family:var(--font-display)] [&>strong]:text-[22px] [&>strong]:font-semibold [&>strong]:leading-none [&>strong]:tracking-[-0.01em] [&>strong>em]:ml-px [&>strong>em]:text-[var(--ink-500)] [&>strong>em]:text-[length:var(--text-meta)] [&>strong>em]:not-italic"
                  style={{ width: dialSize, height: dialSize }}
                  role="img"
                  aria-label={`双环图：外环时间进度 ${timeProgress}%，内环确认进度 ${actualProgress}%，内环颜色随健康度变化（当前为${project.health.label}）`}
                >
                  <EChart
                    className="status-progress-chart absolute inset-0"
                    option={ringOption}
                    onReady={bindRingInteractions}
                  />
                  <strong>
                    <span className="status-progress-value inline-flex items-baseline justify-center whitespace-nowrap">
                      {actualProgress}
                      <em>%</em>
                    </span>
                  </strong>
                </div>
                {ringTip && ringActive ? (
                  <span
                    className="status-ring-tip absolute z-20 inline-flex flex-col gap-px min-w-[168px] max-w-[214px] px-[9px] py-[5px] border border-[var(--line-strong)] rounded-[7px] bg-[var(--surface)] shadow-[var(--shadow-lift)] text-[var(--ink-700)] text-[length:var(--text-meta)] leading-[1.45] whitespace-nowrap pointer-events-none [&_b]:text-[var(--ink-900)] [&_b]:font-[650] [&_b]:[font-variant-numeric:tabular-nums]"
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
                            确认进度 <b>{actualProgress}%</b>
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
                          时间 <b>{timeProgress}%</b> · 确认 <b>{actualProgress}%</b>
                        </span>
                        <span>
                          差值 {ringDiff > 0 ? '+' : ''}
                          {ringDiff} 个百分点{ringDiff < 0 ? '（确认落后）' : ringDiff > 0 ? '（确认超前）' : ''}
                        </span>
                      </>
                    )}
                  </span>
                ) : null}
                <div className="status-progress-meta flex flex-col gap-1 text-[var(--ink-600)] text-[11.5px] leading-[18px] [&>span]:inline-flex [&>span]:items-center [&>span]:gap-1.5 [&>span]:whitespace-nowrap [&>button]:inline-flex [&>button]:items-center [&>button]:gap-1.5 [&>button]:whitespace-nowrap [&>button]:p-0 [&>button]:border-0 [&>button]:rounded [&>button]:bg-none [&>button]:text-inherit [&>button]:[font:inherit] [&>button]:text-left [&>button]:cursor-pointer [&>span>b]:text-[var(--ink-700)] [&>span>b]:text-[11.5px] [&>span>b]:font-[650] [&>span>b]:[font-variant-numeric:tabular-nums] [&>button>b]:text-[var(--ink-700)] [&>button>b]:text-[11.5px] [&>button>b]:font-[650] [&>button>b]:[font-variant-numeric:tabular-nums] [&_i]:w-2 [&_i]:h-2 [&_i]:flex-none [&_i]:rounded-full [&_i.is-actual]:bg-[var(--accent-600)] [&_i.is-plan]:bg-[var(--info-600)]">
                  <button
                    type="button"
                    ref={planRowRef}
                    className={`status-progress-row is-plan min-h-[28px] [&.is-plan.is-active]:bg-[color-mix(in_srgb,var(--info-600)_9%,transparent)] [&.is-plan.is-active]:shadow-[0_0_0_3px_color-mix(in_srgb,var(--info-600)_9%,transparent)] [&.is-actual.is-active]:bg-[color-mix(in_srgb,var(--accent-600)_9%,transparent)] [&.is-actual.is-active]:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent-600)_9%,transparent)] [&.is-dim]:opacity-45 focus-visible:outline-2 focus-visible:outline-[var(--info-600)] focus-visible:outline-offset-2${ringActive === 'plan' ? ' is-active' : ''}${ringActive === 'actual' ? ' is-dim' : ''}`}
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
                    className={`status-progress-row is-actual min-h-[28px] [&.is-plan.is-active]:bg-[color-mix(in_srgb,var(--info-600)_9%,transparent)] [&.is-plan.is-active]:shadow-[0_0_0_3px_color-mix(in_srgb,var(--info-600)_9%,transparent)] [&.is-actual.is-active]:bg-[color-mix(in_srgb,var(--accent-600)_9%,transparent)] [&.is-actual.is-active]:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent-600)_9%,transparent)] [&.is-dim]:opacity-45 focus-visible:outline-2 focus-visible:outline-[var(--info-600)] focus-visible:outline-offset-2${ringActive === 'actual' ? ' is-active' : ''}${ringActive === 'plan' ? ' is-dim' : ''}`}
                    aria-label={`确认进度 ${actualProgress}%`}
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
                    确认 <b>{actualProgress}%</b>
                  </button>
                  {progressOverLimit ? (
                    <span className="status-progress-over pl-[14px] text-[var(--danger-700)] text-[11px]">超 100%，满环绘制</span>
                  ) : null}
                </div>
              </div>
            )}
          </div>

          <div className="status-metric-block status-execution min-w-0">
            <span className="status-metric-label block mb-2 text-[var(--ink-400)] text-[length:var(--text-meta)] font-semibold tracking-[0.06em]">执行统计</span>
            <div className="status-exec-grid grid grid-cols-2 gap-[10px] max-[561px]:grid-cols-1">
              {[
                { label: 'BAC 总工时', value: `${project.bacHours ?? 0}h` },
                { label: '已发生 AC', value: `${project.acHours ?? 0}h` },
                {
                  label: '自报进度',
                  value: `${project.selfProgress ?? 0}%`,
                  sub: true,
                  note: '执行人填报，未经确认，仅作参考'
                },
                {
                  label: '确认进度',
                  value: `${project.confirmedProgress ?? project.progress}%`,
                  accent: true,
                  note: '唯一进度口径'
                }
              ].map((item) => (
                <div
                  key={item.label}
                  className={`work-metric flex flex-col gap-1 px-3 py-[10px] rounded-[10px] [&>span]:text-[11px] [&>span]:text-[var(--ink-500)] ${
                    item.accent
                      ? 'border border-[var(--accent-200)]! bg-[var(--accent-50)]!'
                      : 'border border-[var(--line)] bg-[var(--surface-soft)]'
                  }`}
                >
                  <span>{item.label}</span>
                  <strong
                    className={
                      item.sub
                        ? 'text-[13px] font-semibold text-[var(--ink-500)] [font-variant-numeric:tabular-nums]'
                        : 'text-[18px] font-semibold text-[var(--ink-900)] [font-variant-numeric:tabular-nums]'
                    }
                  >
                    {item.value}
                  </strong>
                  {'note' in item && item.note ? (
                    <em className="text-[length:var(--text-meta)] not-italic leading-[1.4] text-[var(--ink-400)]">{item.note}</em>
                  ) : null}
                </div>
              ))}
            </div>
            <p className="status-exec-baseline flex flex-wrap items-center gap-x-[6px] gap-y-1 mt-[10px] mb-0 text-[var(--ink-500)] text-[11px] leading-[1.6]">
              {project.baseline?.lockedAt ? (
                <span>
                  <b className="font-[650] text-[var(--accent-700)]">基线 v1 已锁定</b>
                  {' · '}锁定时间 {formatDateTime(project.baseline.lockedAt)}
                  {' · '}完成日期 {formatDate(project.baseline.finishDate || '', true)}
                  {' · '}计划调整需走项目变更
                </span>
              ) : (
                <span>基线未生成：启动确认完成后自动锁定，计划调整需走项目变更</span>
              )}
            </p>
          </div>

        </div>

        {/* 进度双环与 EVM/燃尽同卡片，内部锚点 .project-analysis 供摘要跳转 */}
        {cockpit.data ? (
          <div className="project-analysis flex flex-col gap-[22px] px-[var(--overview-list-inset)] py-4 max-[761px]:px-5 max-[561px]:px-4" aria-label="EVM 挣值与工时燃尽分析">
            <ProjectEvmBlock earned={cockpit.data.earned} series={cockpit.data.series} />
            <ProjectBurndownBlock
              earned={cockpit.data.earned}
              series={cockpit.data.series}
              burnSeries={cockpit.data.burnSeries}
              metrics={cockpit.data.metrics}
              statusStats={cockpit.data.statusStats}
              leaves={leaves}
              completions={cockpit.data.taskCompletions.events}
              project={project}
              today={cockpit.data.date}
            />
          </div>
        ) : null}
      </section>

      <section className="panel mb-[18px] min-w-0" aria-labelledby="status-acceptance-panel-title">
        <DetailCardHead
          kicker="ACCEPTANCE"
          title="待验收任务"
          id="status-acceptance-panel-title"
          count={data.pendingAcceptances?.length ? `${data.pendingAcceptances.length} 项待确认` : undefined}
          description="任务提交验收后在这里确认或退回"
        />
        {data.pendingAcceptances?.length ? (
          <div className="status-acceptances px-[var(--overview-list-inset)] pt-[14px] pb-[15px] max-[761px]:px-5 max-[561px]:px-4">
            {data.pendingAcceptances.map((item) => (
              <div key={item.id} className="acceptance-row flex items-center justify-between gap-3 py-2 border-b border-[var(--line)] last:border-b-0">
                <div className="acceptance-copy flex flex-col gap-[2px] text-[12px] [&>span]:text-[var(--ink-500)]">
                  <strong>{item.taskTitle}</strong>
                  <span>
                    {item.applicant} 申请 · {formatDate(item.appliedAt, true)}
                    {item.evidence?.length ? ` · 证据 ${item.evidence.length} 条` : ''}
                  </span>
                </div>
                <div className="acceptance-actions flex gap-2 shrink-0">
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
        ) : (
          <p className="m-0 px-[var(--overview-list-inset)] pt-[14px] pb-[16px] text-[length:var(--text-meta)] leading-[1.6] text-[var(--ink-400)] max-[761px]:px-5 max-[561px]:px-4">
            当前没有待验收任务，任务提交验收后会出现在这里。
          </p>
        )}
      </section>

      {/* 项目审批/流程状态独立成卡 */}
      <section className="panel flow-card mb-[18px] min-w-0 [&_.empty-state-compact]:pt-[6px]! [&_.empty-state-compact]:pb-[2px]! [&_.flow-node-scroll]:max-[761px]:max-h-[340px]! [&_.flow-node-scroll]:max-[761px]:pr-0!">
        <DetailCardHead
          kicker="WORKFLOW"
          title="项目审批状态"
          description="启动确认与项目变更的审批链及当前节点"
        />
        {Object.prototype.hasOwnProperty.call(PROJECT_STATUS_META, project.status) ? (
          showFlowDetails ? (
          <div className="flow-current px-[var(--overview-list-inset)] pt-[14px] pb-[18px] max-[761px]:py-[18px]">
            {stageNote ? (
              <div className="flow-stage [&>p]:max-w-[780px] [&>p]:mt-1.5 [&>p]:text-[var(--ink-500)] [&>p]:text-[length:var(--text-meta)] [&>p]:leading-[1.65] [&>p:first-child]:mt-0">
                <p>
                  {stageNote}
                  {startupIdentityNote ? ` ${startupIdentityNote}` : ''}
                </p>
              </div>
            ) : startupIdentityNote ? (
              <div className="flow-stage [&>p]:max-w-[780px] [&>p]:mt-1.5 [&>p]:text-[var(--ink-500)] [&>p]:text-[length:var(--text-meta)] [&>p]:leading-[1.65] [&>p:first-child]:mt-0">
                <p>{startupIdentityNote}</p>
              </div>
            ) : null}

            {startupConfirming ? (
              <>
                <div className="flow-progress-line flex items-baseline justify-between gap-[10px] mt-3 mx-0 mb-[5px] text-[var(--ink-400)] text-[length:var(--text-meta)] [&>strong]:text-[var(--ink-800)] [&>strong]:text-[length:var(--text-meta)] [&>strong]:font-semibold">
                  <span>确认进度</span>
                  <strong>
                    {startupConfirmed}/{startupTotal}
                  </strong>
                </div>
                <ProgressBar value={startupPercent} height={5} tone="warning" />
                {(startup?.records ?? []).length ? (
                  <ol className="req-node-list flow-node-scroll max-[761px]:max-h-[340px]! max-[761px]:pr-0!">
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
                <div className="flow-change-line flex flex-wrap items-center gap-x-2 gap-y-[5px] mt-3">
                  <span className="text-[12px] font-bold tracking-[0.02em] text-[var(--ink-900)] [font-family:var(--font-mono,ui-monospace,monospace)]">{activeChange.code}</span>
                  {activeChangeTypes.map((type) => (
                    <span
                      className="px-2 py-[2px] border border-solid border-[var(--accent-200)] rounded-[6px] bg-[var(--accent-50)] text-[length:var(--text-meta)] font-[650] whitespace-nowrap text-[var(--accent-800)]"
                      key={type}
                    >
                      {type}
                    </span>
                  ))}
                </div>
                <p className="flow-change-reason mt-1.5 overflow-hidden text-[var(--ink-600)] text-[length:var(--text-meta)] leading-[1.6] [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]">{activeChange.reason}</p>
                <div className="flow-progress-line flex items-baseline justify-between gap-[10px] mt-3 mx-0 mb-[5px] text-[var(--ink-400)] text-[length:var(--text-meta)] [&>strong]:text-[var(--ink-800)] [&>strong]:text-[length:var(--text-meta)] [&>strong]:font-semibold">
                  <span>审批进度</span>
                  <strong>
                    {activeChange.decidedCount}/{activeChange.nodeCount} 节点
                  </strong>
                </div>
                <ProgressBar value={changePercent} height={5} tone="warning" />
                {(activeChange.nodes ?? []).length ? (
                  <ol className="req-node-list flow-node-scroll max-[761px]:max-h-[340px]! max-[761px]:pr-0!">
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
              <div className="flow-info-line flex items-start gap-[10px] mt-[10px] text-[var(--ink-400)] text-[length:var(--text-meta)] [&>span:first-child]:shrink-0 [&>span:first-child]:pt-0.5">
                <span>变更审批中</span>
                <strong>审批链加载中或暂不可见，请稍后刷新或联系项目负责人</strong>
              </div>
            ) : project.status === 'completed' || project.status === 'aborted' || project.status === 'on_hold' ? (
              <div className="flow-info-line flex items-start gap-[10px] mt-[10px] text-[var(--ink-400)] text-[length:var(--text-meta)] [&>span:first-child]:shrink-0 [&>span:first-child]:pt-0.5">
                <span>状态更新时间</span>
                <strong>{formatShortDateTime(project.updatedAt)}</strong>
              </div>
            ) : null}
          </div>
          ) : null
        ) : (
          <div className="flow-current px-[var(--overview-list-inset)] pt-[14px] pb-[18px] max-[761px]:py-[18px]">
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
      ) : null}

        </>
      )}

      {tab === 'overview' && advancedOpen && (
        <div className="project-overview-grid grid grid-cols-[minmax(0,1.72fr)_minmax(320px,1fr)] items-start gap-[18px] [grid-template-areas:'resources_attention'] [&>.panel]:flex [&>.panel]:flex-col [&>.panel]:min-w-0 [&>.panel>.panel-header]:shrink-0 [&_.proj-issue-list]:flex [&_.proj-issue-list]:flex-auto [&_.proj-issue-list]:flex-col [&_.proj-issue-list]:gap-0 [&_.proj-issue-list]:px-[15px] [&_.proj-issue-list]:pt-[6px] [&_.proj-issue-list]:pb-[17px] [&_.project-release-list]:flex [&_.project-release-list]:flex-auto [&_.project-release-list]:flex-col [&_.project-release-list]:gap-0 [&_.project-release-list]:px-[15px] [&_.project-release-list]:pt-[6px] [&_.project-release-list]:pb-[17px] [&_.project-doc-list]:flex [&_.project-doc-list]:flex-auto [&_.project-doc-list]:flex-col [&_.project-doc-list]:gap-0 [&_.project-doc-list]:px-[15px] [&_.project-doc-list]:pt-[6px] [&_.project-doc-list]:pb-[17px] [&_.risk-row]:min-h-[88px] [&_.risk-row]:items-center [&_.risk-row]:gap-[9px] [&_.risk-row]:px-[9px] [&_.risk-row]:py-[11px] [&_.risk-row]:pr-[calc(var(--list-row-inset)+25px)] [&_.risk-row]:rounded-lg [&_.proj-issue-row]:min-h-[88px] [&_.proj-issue-row]:items-center [&_.proj-issue-row]:gap-[9px] [&_.proj-issue-row]:px-[9px] [&_.proj-issue-row]:py-[11px] [&_.proj-issue-row]:pr-[calc(var(--list-row-inset)+25px)] [&_.proj-issue-row]:rounded-lg [&_.project-release-row]:min-h-[88px] [&_.project-release-row]:items-center [&_.project-release-row]:gap-[9px] [&_.project-release-row]:px-[9px] [&_.project-release-row]:py-[11px] [&_.project-release-row]:pr-[calc(var(--list-row-inset)+25px)] [&_.project-release-row]:rounded-lg [&_.project-doc-row]:min-h-[88px] [&_.project-doc-row]:items-center [&_.project-doc-row]:gap-[9px] [&_.project-doc-row]:px-[9px] [&_.project-doc-row]:py-[11px] [&_.project-doc-row]:pr-[calc(var(--list-row-inset)+25px)] [&_.project-doc-row]:rounded-lg max-[621px]:[&_.project-doc-row]:items-start max-[481px]:[&_.project-doc-row]:flex-wrap [&_.owner-chip]:text-[length:var(--text-meta)]! [&_.priority-tag]:h-[22px]! [&_.priority-tag]:px-[5px]! [&_.priority-tag]:rounded-[4px]! [&_.priority-tag]:text-[length:var(--text-meta)]! [&_.priority-tag]:font-semibold! [&_.issue-type-tag]:h-[22px]! [&_.issue-type-tag]:px-[5px]! [&_.issue-type-tag]:rounded-[4px]! [&_.issue-type-tag]:text-[length:var(--text-meta)]! [&_.issue-type-tag]:font-medium! [&_.project-release-row_.badge]:h-[22px]! [&_.project-release-row_.badge]:px-[5px]! [&_.project-release-row_.badge]:rounded-[4px]! [&_.project-release-row_.badge]:text-[length:var(--text-meta)]! [&_.project-release-row_.badge]:font-semibold! max-[1081px]:grid-cols-1 max-[1081px]:[grid-template-areas:'attention'_'resources']">
            <div className="overview-resources grid [grid-area:resources] [grid-template-columns:repeat(auto-fit,minmax(320px,1fr))] items-stretch gap-[18px] min-w-0 [&>section]:mb-0 [&>.panel]:flex [&>.panel]:flex-col [&>.panel>.panel-header]:shrink-0 max-[1061px]:grid-cols-1 max-[761px]:grid-cols-1">
            <section className="panel project-docs-panel mb-4">
              <div className="panel-header detail-section-head detail-card-head relative border-b-transparent! px-[26px]! pt-6! pb-[17px]! min-h-[85px]! after:absolute after:right-[26px] after:bottom-0 after:left-[26px] after:h-px after:bg-[var(--line)] after:content-[''] after:pointer-events-none max-[761px]:px-5! max-[761px]:pt-5! max-[761px]:pb-[15px]! max-[761px]:after:right-5 max-[761px]:after:left-5 max-[561px]:px-4! max-[561px]:pt-[18px]! max-[561px]:pb-[14px]! max-[561px]:after:right-4 max-[561px]:after:left-4 max-[481px]:gap-3!">
                <div className="detail-card-head-row">
                  <DetailKicker text="DOCUMENTS" />
                  <div className="detail-card-head-actions [&>.btn]:flex-none [&>.project-release-action]:flex-none">
                    {/* 入口图标与项目 Issue 卡统一为外链样式；行为仍是本页切页签 */}
                    <button
                      type="button"
                      className="detail-card-head-link inline-flex shrink-0 items-center justify-center w-6 h-6 p-0 border-0 rounded-[6px] bg-transparent text-[var(--ink-400)] leading-none transition-colors hover:text-[var(--accent-600)] hover:bg-[var(--hover-surface)] focus-visible:text-[var(--accent-600)] focus-visible:bg-[var(--hover-surface)]"
                      aria-label="在项目文档页签查看全部项目文档"
                      title="在项目文档页签查看全部项目文档"
                      onClick={() => openOverviewList('delivery', '#delivery-documents')}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="detail-card-head-copy min-w-0 mt-0.5">
                  <div className="detail-card-head-title items-baseline! gap-1.5! min-w-0 [&_.panel-title]:min-w-0 [&_.panel-title]:overflow-hidden [&_.panel-title]:text-ellipsis [&_.panel-title]:whitespace-nowrap">
                    <h2 className="panel-title">项目文档</h2>
                    {documents.length > 0 && (
                      <span className="detail-card-head-count">{documents.length} 个文件</span>
                    )}
                  </div>
                  <p>需求文档自动汇总，设计方案与评审记录在这里留档</p>
                </div>
              </div>
              {documents.length ? (
                <div className="project-doc-list flex flex-col gap-[2px] px-[18px] pt-1 pb-5 max-[761px]:px-3 max-[761px]:pt-0.5 max-[761px]:pb-4 max-[481px]:px-2 max-[481px]:pb-[14px]">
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

            {cockpit.data ? (
              <ProjectTeamTodayPanel teamToday={cockpit.data.teamToday} date={cockpit.data.date} />
            ) : null}

            {(project.status === 'completed' || releaseVersions.length > 0) && (
              <section className="panel project-release-panel">
                <div className="panel-header detail-section-head detail-card-head relative border-b-transparent! px-[26px]! pt-6! pb-[17px]! min-h-[85px]! after:absolute after:right-[26px] after:bottom-0 after:left-[26px] after:h-px after:bg-[var(--line)] after:content-[''] after:pointer-events-none max-[761px]:px-5! max-[761px]:pt-5! max-[761px]:pb-[15px]! max-[761px]:after:right-5 max-[761px]:after:left-5 max-[561px]:px-4! max-[561px]:pt-[18px]! max-[561px]:pb-[14px]! max-[561px]:after:right-4 max-[561px]:after:left-4 max-[481px]:gap-3!">
                  <div className="detail-card-head-row">
                    <DetailKicker text="RELEASES" />
                    <div className="detail-card-head-actions [&>.btn]:flex-none [&>.project-release-action]:flex-none">
                      {/* 跨页入口：离开项目详情，进入工控软件管理列表并按本项目筛选 */}
                      <Link
                        to={`/software?project=${project.id}&projectName=${encodeURIComponent(project.name)}`}
                        className="detail-card-head-link inline-flex shrink-0 items-center justify-center w-6 h-6 p-0 border-0 rounded-[6px] bg-transparent text-[var(--ink-400)] leading-none transition-colors hover:text-[var(--accent-600)] hover:bg-[var(--hover-surface)] focus-visible:text-[var(--accent-600)] focus-visible:bg-[var(--hover-surface)]"
                        aria-label="在工控软件管理查看本项目的上位机版本"
                        title="在工控软件管理查看本项目的上位机版本"
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                  <div className="detail-card-head-copy min-w-0 mt-0.5">
                    <div className="detail-card-head-title items-baseline! gap-1.5! min-w-0 [&_.panel-title]:min-w-0 [&_.panel-title]:overflow-hidden [&_.panel-title]:text-ellipsis [&_.panel-title]:whitespace-nowrap">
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
                      <Link className="project-release-row relative flex items-center gap-[10px] px-2 py-[9px] border border-transparent rounded-[9px] no-underline transition-colors hover:bg-[var(--hover-surface)] hover:border-transparent hover:shadow-[inset_0_0_0_1px_var(--hover-line),inset_4px_0_0_var(--accent-500)] focus-visible:outline-2 focus-visible:outline-[var(--accent-500)] focus-visible:outline-offset-2 [&>svg]:absolute [&>svg]:top-1/2 [&>svg]:right-[var(--list-row-inset)] [&>svg]:-translate-y-1/2 [&>svg]:shrink-0 [&>svg]:text-[var(--ink-400)] [&>svg]:transition-colors hover:[&>svg]:text-[var(--accent-600)] focus-visible:[&>svg]:text-[var(--accent-600)]" key={item.id} to={`/software/${item.softwareId}`}>
                        <span className="project-release-icon inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-lg text-[var(--accent-600)] bg-[var(--accent-50)]">
                          <Package size={14} />
                        </span>
                        <div className="project-release-main flex min-w-0 flex-auto flex-col items-start gap-1 [&>strong]:overflow-hidden [&>strong]:max-w-full [&>strong]:text-[var(--ink-900)] [&>strong]:text-[11.5px] [&>strong]:font-semibold [&>strong]:truncate [&>em]:text-[var(--accent-700)] [&>em]:[font-family:var(--font-display)] [&>em]:text-[length:var(--text-meta)] [&>em]:not-italic [&>em]:font-semibold">
                          <div className="project-release-title flex items-center flex-wrap gap-x-[7px] gap-y-[5px] max-w-full min-w-0">
                            <strong>{item.softwareName}</strong>
                            <em>{item.version}</em>
                            <Badge tone={item.statusMeta.tone}>{item.statusMeta.label}</Badge>
                          </div>
                          {item.notes ? (
                            <p className="project-release-note overflow-hidden max-w-full m-0 text-[var(--ink-500)] text-[length:var(--text-meta)] leading-[1.55] truncate" title={item.notes}>
                              {item.notes}
                            </p>
                          ) : null}
                          <span className="project-release-meta flex items-center gap-1 min-w-0 ml-0 flex-none max-w-full text-[var(--ink-400)] text-[length:var(--text-meta)] [&>span]:overflow-hidden [&>span]:min-w-0 [&>span]:truncate [&_.owner-chip]:text-[length:var(--text-meta)]!">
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

          <aside className="overview-attention flex flex-col items-stretch gap-[18px] [grid-area:attention] self-stretch min-w-0 [&>.panel]:w-full [&>.panel]:min-w-0 [&>.panel]:flex [&>.panel]:flex-col [&>.panel:last-child]:flex-auto [&>.panel>.panel-header]:shrink-0 max-[1081px]:grid max-[1081px]:grid-cols-2 max-[1081px]:items-stretch max-[761px]:flex max-[481px]:gap-[14px]">
            <section className={`panel risk-panel ${attentionItems.length ? 'has-risk' : ''}`}>
              <div className="panel-header detail-section-head detail-card-head relative border-b-transparent! px-[26px]! pt-6! pb-[17px]! min-h-[85px]! after:absolute after:right-[26px] after:bottom-0 after:left-[26px] after:h-px after:bg-[var(--line)] after:content-[''] after:pointer-events-none max-[761px]:px-5! max-[761px]:pt-5! max-[761px]:pb-[15px]! max-[761px]:after:right-5 max-[761px]:after:left-5 max-[561px]:px-4! max-[561px]:pt-[18px]! max-[561px]:pb-[14px]! max-[561px]:after:right-4 max-[561px]:after:left-4 max-[481px]:gap-3!">
                <div className="detail-card-head-row">
                  <DetailKicker text="RISK & ATTENTION" />
                  <div className="detail-card-head-actions [&>.btn]:flex-none [&>.project-release-action]:flex-none">
                    {/* 入口图标与项目 Issue 卡统一为外链样式；任务事项点击切任务分解页签 */}
                    <button
                      type="button"
                      className="detail-card-head-link inline-flex shrink-0 items-center justify-center w-6 h-6 p-0 border-0 rounded-[6px] bg-transparent text-[var(--ink-400)] leading-none transition-colors hover:text-[var(--accent-600)] hover:bg-[var(--hover-surface)] focus-visible:text-[var(--accent-600)] focus-visible:bg-[var(--hover-surface)]"
                      aria-label="在任务分解页签查看全部任务事项"
                      title="在任务分解页签查看全部任务事项"
                      onClick={() => openOverviewList('tasks', '.task-tree-panel')}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="detail-card-head-copy min-w-0 mt-0.5">
                  <div className="detail-card-head-title items-baseline! gap-1.5! min-w-0 [&_.panel-title]:min-w-0 [&_.panel-title]:overflow-hidden [&_.panel-title]:text-ellipsis [&_.panel-title]:whitespace-nowrap">
                    <h2 className="panel-title">风险与关注</h2>
                    {(projectAlerts.length || attentionItems.length) > 0 && (
                      <span className="detail-card-head-count">{projectAlerts.length + attentionItems.length} 项</span>
                    )}
                  </div>
                  <p>项目级预警与逾期、阻塞、临期任务集中呈现</p>
                </div>
              </div>
              {projectAlerts.length || attentionItems.length ? (
                <div className="flex flex-auto flex-col gap-0 px-[15px] pt-[6px] pb-[17px]">
                  {/* 项目级预警：SPI 落后、里程碑延期等规则告警，逐条展示等级与持续时间 */}
                  {projectAlerts.length ? (
                    <div className="risk-project-alerts">
                      <span className="risk-group-label">项目预警 · {projectAlerts.length} 项</span>
                      {projectAlerts.map((alert) => (
                        <ProjectAlertRow
                          key={alert.id}
                          alert={alert}
                          onClick={() => scrollOverviewTo(projectAlertAnchor(alert.ruleCode))}
                        />
                      ))}
                    </div>
                  ) : null}
                  {attentionItems.length ? (
                    <span className="risk-group-label mt-[6px]">任务事项 · {attentionItems.length} 项</span>
                  ) : null}
                  {visibleAttentionItems.map(({ task, reason }) => {
                    // 与任务分解表格同一判定：有写日报权限，无权限则跳到任务分解定位该行
                    const canCheckin = canCheckinTask(task);
                    return (
                      <OverviewTaskRow
                        key={task.id}
                        task={task}
                        canCheckin={canCheckin}
                        onCheckin={openTaskDailyReport}
                        onLocateTask={locateTaskInTree}
                        className={RISK_ROW_CLASS}
                      >
                        <div>
                          <strong title={task.title}>{task.title}</strong>
                          {task.blocker ? (
                            <p className="risk-reason flex items-center gap-[5px] min-w-0 mt-1">
                              <span className="risk-blocker overflow-hidden min-w-0 truncate">{task.blocker}</span>
                            </p>
                          ) : null}
                          <span className="risk-owner flex items-center gap-1 mt-1 [&_.owner-chip]:text-[length:var(--text-meta)]!">
                            <TaskOwnersChip task={task} />
                            <span>· {task.progress}% 完成</span>
                          </span>
                        </div>
                        <span className="overview-row-aside risk-aside flex items-center justify-end shrink-0 min-w-0">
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
                  description="没有项目级预警，也没有阻塞、临期或已逾期任务，继续保持当前节奏。"
                />
              )}
            </section>

            <section className="panel proj-issue-panel">
              <div className="panel-header detail-section-head detail-card-head relative border-b-transparent! px-[26px]! pt-6! pb-[17px]! min-h-[85px]! after:absolute after:right-[26px] after:bottom-0 after:left-[26px] after:h-px after:bg-[var(--line)] after:content-[''] after:pointer-events-none max-[761px]:px-5! max-[761px]:pt-5! max-[761px]:pb-[15px]! max-[761px]:after:right-5 max-[761px]:after:left-5 max-[561px]:px-4! max-[561px]:pt-[18px]! max-[561px]:pb-[14px]! max-[561px]:after:right-4 max-[561px]:after:left-4 max-[481px]:gap-3!">
                <div className="detail-card-head-row">
                  <DetailKicker text="ISSUES" />
                  <div className="detail-card-head-actions [&>.btn]:flex-none [&>.project-release-action]:flex-none">
                    {/* 跨页入口：离开项目详情，进入 Issue 管理页并按本项目筛选 */}
                    <Link
                      to={`/issues?project=${project.id}&projectName=${encodeURIComponent(project.name)}`}
                      className="detail-card-head-link inline-flex shrink-0 items-center justify-center w-6 h-6 p-0 border-0 rounded-[6px] bg-transparent text-[var(--ink-400)] leading-none transition-colors hover:text-[var(--accent-600)] hover:bg-[var(--hover-surface)] focus-visible:text-[var(--accent-600)] focus-visible:bg-[var(--hover-surface)]"
                      aria-label="在 Issue 管理页查看本项目 Issue"
                      title="在 Issue 管理页查看本项目 Issue"
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                    </Link>
                  </div>
                </div>
                <div className="detail-card-head-copy min-w-0 mt-0.5">
                  <div className="detail-card-head-title items-baseline! gap-1.5! min-w-0 [&_.panel-title]:min-w-0 [&_.panel-title]:overflow-hidden [&_.panel-title]:text-ellipsis [&_.panel-title]:whitespace-nowrap">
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
                      className="proj-issue-row relative flex items-start gap-[9px] px-2 py-[10px] border border-transparent rounded-lg no-underline transition-colors hover:bg-[var(--hover-surface)] hover:border-transparent hover:shadow-[inset_0_0_0_1px_var(--hover-line),inset_4px_0_0_var(--accent-500)] focus-visible:outline-2 focus-visible:outline-[var(--accent-500)] focus-visible:outline-offset-2 [&>svg]:absolute [&>svg]:top-1/2 [&>svg]:right-[var(--list-row-inset)] [&>svg]:-translate-y-1/2 [&>svg]:shrink-0 [&>svg]:text-[var(--ink-400)] [&>svg]:transition-colors hover:[&>svg]:text-[var(--accent-600)] focus-visible:[&>svg]:text-[var(--accent-600)]"
                    >
                      <PriorityBadge priority={issue.severity} />
                      <div className="proj-issue-main min-w-0 flex-1 [&>strong]:[display:-webkit-box] [&>strong]:max-w-full [&>strong]:overflow-hidden [&>strong]:[-webkit-box-orient:vertical] [&>strong]:[-webkit-line-clamp:2] [&>strong]:text-[var(--ink-800)] [&>strong]:text-[11.5px] [&>strong]:font-semibold [&>strong]:leading-[1.4] [&>span]:flex [&>span]:flex-wrap [&>span]:items-center [&>span]:gap-x-1.5 [&>span]:gap-y-[5px] [&>span]:mt-1 [&>span]:text-[var(--ink-400)] [&>span]:text-[length:var(--text-meta)]">
                        <strong title={issue.title}>{issue.title}</strong>
                        <span className="proj-issue-meta [&_.owner-chip]:text-[length:var(--text-meta)]!">
                          <IssueTypeBadge type={issue.type} />
                          <TaskOwnersChip task={{ assignee: issue.owner }} />
                          <span>· {issue.statusMeta.label}</span>
                        </span>
                      </div>
                      <span className="overview-row-aside proj-issue-aside flex items-center justify-end shrink-0 min-w-0 [&_.proj-issue-due]:ml-0">
                        {issue.isOverdue ? (
                          <TaskDeadlineBadge state="overdue" />
                        ) : (
                          <em className="proj-issue-due ml-auto shrink-0 text-[var(--ink-400)] text-[length:var(--text-meta)] not-italic">{formatDate(issue.dueDate)}</em>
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
                        登记问题
                      </button>
                    ) : undefined
                  }
                />
              )}
            </section>
          </aside>
        </div>
      )}

      {tab === 'overview' && traceEnabled && (
        <TraceLinksPanel
          type="project"
          id={project.id}
          types="requirement,issue,version,milestone,approval"
          className="mt-[18px]"
        />
      )}

      {tab === 'tasks' && (
        <>
          {/* P2b 三视图切换：列表 / 看板 / 里程碑，进 URL 可刷新与回退 */}
          <div className="mb-[14px] flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-[9px] border border-[var(--line)] bg-[var(--surface)] p-[3px]" role="tablist" aria-label="任务视图">
              {[
                { key: 'list', label: '列表', icon: <ListTree size={13} /> },
                { key: 'board', label: '看板', icon: <Layers3 size={13} /> },
                ...(milestoneEnabled
                  ? [{ key: 'milestone', label: '里程碑', icon: <CheckCircle2 size={13} /> }]
                  : [])
              ].map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={taskView === item.key}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] font-semibold transition ${
                    taskView === item.key
                      ? 'bg-[var(--accent-50)] text-[var(--accent-700)]'
                      : 'text-[var(--ink-500)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-700)]'
                  }`}
                  onClick={() => setTaskView(item.key as 'list' | 'board' | 'milestone')}
                >
                  {item.icon}
                  {item.label}
                </button>
              ))}
            </div>
            {taskView === 'milestone' ? (
              <button
                className="btn btn-secondary btn-sm"
                disabled={milestoneBusy === 'derive' || !brief?.capabilities?.manageMilestones}
                onClick={deriveMilestoneAction}
              >
                <RefreshCw size={13} /> {milestoneBusy === 'derive' ? '生成中…' : '从一级任务生成'}
              </button>
            ) : null}
          </div>
          {taskView === 'list' && (
            <>
          {/* 任务分布从概览下沉到任务页签：概览只留结论，分布进入任务上下文 */}
          <section className="panel mb-[18px] min-w-0">
            <DetailCardHead
              kicker="DISTRIBUTION"
              title="任务状态分布"
              count={`共 ${taskStats.total} 项`}
              description="点击图例可在下方任务分解中定位对应分组"
            />
            <div className="status-metric-block px-5 pt-[14px] pb-4 max-[561px]:px-4">
              {taskStats.total === 0 ? (
                <p className="status-metric-empty m-0 text-[var(--ink-500)] text-[11px] leading-[1.6]">暂无任务数据</p>
              ) : (
                <div className="status-distribution relative flex items-center gap-4 min-w-0">
                  <div
                    className="status-donut relative flex-none w-24 h-24 [&>strong]:absolute [&>strong]:inset-0 [&>strong]:flex [&>strong]:flex-col [&>strong]:items-center [&>strong]:justify-center [&>strong]:gap-px [&>strong]:pointer-events-none [&>strong]:text-white [&>strong]:[font-family:var(--font-display)] [&>strong]:text-[22px] [&>strong]:font-[650] [&>strong]:leading-[1.05] [&>strong]:tracking-[-0.01em] [&>strong]:[text-shadow:0_1px_2px_rgba(19,32,27,0.45)] [&>strong>em]:text-white/90 [&>strong>em]:text-[length:var(--text-meta)] [&>strong>em]:not-italic [&>strong>em]:font-medium [&>strong>em]:tracking-[0.02em] [&>strong>em]:[text-shadow:0_1px_2px_rgba(19,32,27,0.45)]"
                    style={{ width: dialSize, height: dialSize }}
                    role="img"
                    aria-label={`任务共 ${taskStats.total} 项，已完成 ${taskStats.done} 项（${distributionPercents[0]}%），进行中正常 ${inProgressNormal} 项（${distributionPercents[1]}%），进行中逾期 ${inProgressOverdue} 项（${distributionPercents[2]}%），待开始 ${taskStats.todo} 项（${distributionPercents[3]}%）`}
                  >
                    <EChart
                      className="status-donut-chart absolute inset-0"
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
                  <div className="status-legend flex min-w-0 flex-col gap-1 text-[var(--ink-600)] text-[11.5px] leading-[18px]">
                    {distributionSegments.map((segment, index) => (
                      <button
                        key={segment.key}
                        type="button"
                        className={`status-legend-row is-${segment.key} min-h-[28px] [--slice:var(--ink-500)] flex items-center gap-1.5 w-full min-w-0 pl-[5px] pr-[3px] py-0 border-0 border-l-2 border-l-transparent rounded bg-transparent text-inherit [font:inherit] leading-[inherit] text-left cursor-pointer transition-[background,border-color] duration-150 hover:border-l-[var(--slice)] hover:bg-[var(--surface-soft)] [&.is-active]:border-l-[var(--slice)] [&.is-active]:bg-[var(--surface-soft)] focus-visible:outline-2 focus-visible:outline-[var(--slice)] focus-visible:outline-offset-1 [&.is-done]:[--slice:var(--accent-600)] [&.is-progress]:[--slice:var(--warning-600)] [&.is-overdue]:[--slice:var(--danger-600)] [&.is-todo]:[--slice:var(--ink-500)] [&>i]:w-2 [&>i]:h-2 [&>i]:shrink-0 [&>i]:rounded-[2px] [&>i]:bg-[var(--slice)] [&>span]:overflow-hidden [&>span]:min-w-0 [&>span]:truncate [&>b]:min-w-[14px] [&>b]:text-[var(--ink-700)] [&>b]:text-[11.5px] [&>b]:font-[650] [&>b]:[font-variant-numeric:tabular-nums] [&>em]:ml-auto [&>em]:min-w-[40px] [&>em]:text-[var(--ink-600)] [&>em]:text-[11.5px] [&>em]:not-italic [&>em]:font-medium [&>em]:[font-variant-numeric:tabular-nums] [&>em]:text-right${activeSlice === segment.key ? ' is-active' : ''}`}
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
          </section>
          <section className="panel task-tree-panel overflow-hidden">
          <div className="panel-header task-tree-header detail-section-head detail-card-head relative border-b-transparent! px-5! pt-6! pb-[17px]! min-h-[85px]! after:absolute after:right-5 after:bottom-0 after:left-5 after:h-px after:bg-[var(--line)] after:content-[''] after:pointer-events-none max-[761px]:pt-5! max-[761px]:pb-[15px]! max-[561px]:px-4! max-[561px]:pt-[18px]! max-[561px]:pb-[14px]! max-[561px]:after:right-4 max-[561px]:after:left-4">
            <div className="detail-card-head-row">
              <DetailKicker text="TASKS" />
              <div className="detail-card-head-actions [&>.btn]:flex-none [&>.project-release-action]:flex-none">
                {structureLocked ? (
                  <span className="task-lock-flag inline-flex items-center gap-[5px] px-[9px] py-1 border border-[var(--warning-100)] rounded-[7px] bg-[var(--warning-50)] text-[var(--warning-700)] text-[length:var(--text-meta)] font-semibold">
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
            <div className="detail-card-head-copy min-w-0 mt-0.5">
              <h2 className="panel-title">任务分解</h2>
              <p>项目进度按叶子任务工时加权计算，父级任务进度自动汇总</p>
            </div>
          </div>
          {project.tasks?.length ? (
            <>
              <div className="task-tree-head grid grid-cols-[minmax(0,1fr)_88px_116px_88px_108px] gap-3 items-center px-5 py-[10px] bg-[var(--surface-soft)] border-b border-[var(--line)] text-[var(--ink-400)] text-[length:var(--text-meta)] font-semibold tracking-[0.04em] [&>span:last-child]:text-right max-[1251px]:grid-cols-[minmax(0,1fr)_84px_112px_88px_108px] max-[1181px]:grid-cols-[minmax(0,1fr)_76px_108px_88px_104px] max-[901px]:grid-cols-[minmax(0,1fr)_128px_88px_104px] max-[901px]:[&>span:nth-child(2)]:hidden max-[761px]:hidden">
                <span>任务</span>
                <span>责任人</span>
                <span>进度</span>
                <span>截止日期</span>
                <span>操作</span>
              </div>
              <div className="task-tree-body">
                {project.tasks.map((rootTask) => (
                  <div
                    className="task-group border-b border-[var(--line-strong)] last:border-b-0 [&>.task-row:last-child]:border-b-0 [&>.task-row:last-child_.task-tree-branch]:bottom-auto [&>.task-row:last-child_.task-tree-branch]:h-[calc(var(--task-pad-y)+10px)]"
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
                      checkinDisabledTitle={checkinBlockedReason || '项目尚未启动，暂不能填报进度'}
                      actorName={actor?.name ?? ''}
                      onCheckin={openTaskDailyReport}
                      onEdit={(task) => setTaskModal({ open: true, task })}
                      onDelete={deleteTask}
                      onAddChild={(task) => setTaskModal({ open: true, parent: task, task: null })}
                      onQuickUpdate={quickUpdateTask}
                      quickSaving={quickSavingId === rootTask.id}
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
                        onQuickUpdate={quickUpdateTask}
                        quickSaving={quickSavingId === child.id}
                      />
                    ))}
                  </div>
                ))}
              </div>
              <div className="task-tree-footer flex items-center justify-between gap-[15px] px-5 py-3 bg-[var(--surface-soft)] text-[var(--ink-400)] text-[length:var(--text-meta)] [&>span]:inline-flex [&>span]:items-center [&>span]:gap-[5px] max-[761px]:flex-col max-[761px]:items-start max-[761px]:px-4 max-[761px]:py-[11px]">
                <span>
                  <ListTree size={13} /> {taskStats.total} 项可执行任务 · {taskStats.done} 项已完成
                </span>
                {structureLocked && isProjectOwner && (
                  <button className="link-button inline-flex min-h-6 items-center" onClick={requestChange}>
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
            </>
          )}
          {taskView === 'board' && (
            <div className="flex gap-[14px] overflow-x-auto pb-1">
              {boardColumns.map((column) => (
                <section
                  key={column.key}
                  className="panel flex min-h-[240px] w-[min(248px,80vw)] flex-none flex-col overflow-hidden"
                  aria-label={`${column.label}任务`}
                >
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] px-3.5 py-2.5">
                    <span className="text-[11.5px] font-[650] text-[var(--ink-700)]">{column.label}</span>
                    <Badge tone="neutral">{column.items.length}</Badge>
                  </div>
                  <div className="flex flex-1 flex-col gap-2 p-2.5">
                    {column.items.length ? (
                      column.items.map((task) => (
                        <button
                          key={task.id}
                          type="button"
                          className="w-full rounded-[9px] border border-[var(--line)] bg-[var(--surface)] px-3 py-2.5 text-left transition hover:border-[var(--line-strong)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent-500)] focus-visible:outline-offset-2"
                          onClick={() => {
                            setDrawerPrefill(null);
                            setDrawerTask(task);
                          }}
                        >
                          <span className="line-clamp-2 text-[12px] font-[600] leading-[1.45] text-[var(--ink-900)]">{task.title}</span>
                          <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-500)]">
                            <TaskOwnersChip task={task} size={18} />
                            {task.dueDate ? <span>{formatDate(task.dueDate)}</span> : null}
                            {task.priority ? <PriorityBadge priority={task.priority} /> : null}
                          </span>
                          <span className="mt-2 block">
                            <ProgressBar value={task.confirmedProgress ?? task.progress} height={4} tone={task.blocked ? 'danger' : (task.confirmedProgress ?? task.progress) >= 100 ? 'accent' : 'info'} />
                          </span>
                          <span className="mt-1 flex items-center justify-between text-[11px] text-[var(--ink-400)]">
                            <span>{task.confirmedProgress ?? task.progress}%</span>
                            {task.acceptanceStatus && task.acceptanceStatus !== 'none' ? (
                              <span>{ACCEPTANCE_STATUS_META[task.acceptanceStatus]?.label}</span>
                            ) : task.blocked ? (
                              <span className="text-[var(--danger-600)]">阻塞</span>
                            ) : null}
                          </span>
                        </button>
                      ))
                    ) : (
                      <p className="m-0 px-1 py-6 text-center text-[11px] text-[var(--ink-400)]">暂无任务</p>
                    )}
                  </div>
                </section>
              ))}
            </div>
          )}
          {taskView === 'milestone' && (
            <section className="panel overflow-hidden">
              <div className="border-b border-[var(--line)] px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="panel-title m-0">里程碑</h2>
                    <p className="m-0 mt-1 text-[11.5px] text-[var(--ink-500)]">由一级任务派生；进度按关联叶子 BAC 加权，不进项目百分比；达成需叶子全部验收并点检。</p>
                  </div>
                  {milestones.data?.summary ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-500)]">
                      <Badge tone="neutral">共 {milestones.data.summary.total}</Badge>
                      <Badge tone="success">达成 {milestones.data.summary.achieved}</Badge>
                      {milestones.data.summary.missed ? <Badge tone="danger">延期 {milestones.data.summary.missed}</Badge> : null}
                      {milestones.data.summary.dueSoon ? <Badge tone="warning">7 天内 {milestones.data.summary.dueSoon}</Badge> : null}
                    </div>
                  ) : null}
                </div>
              </div>
              {milestones.loading ? (
                <LoadingBlock label="正在加载里程碑…" />
              ) : milestones.error ? (
                <ErrorBlock message={milestones.error} onRetry={milestones.reload} />
              ) : milestones.data?.items.length ? (
                <div>
                  <div className="grid grid-cols-[minmax(0,1fr)_96px_150px_100px_130px] gap-3 border-b border-[var(--line)] bg-[var(--surface-soft)] px-5 py-2 text-[11px] font-semibold tracking-[0.04em] text-[var(--ink-400)] max-[901px]:hidden">
                    <span>里程碑</span>
                    <span>计划日期</span>
                    <span>进度 / 达成率</span>
                    <span>负责人</span>
                    <span>最近点检</span>
                  </div>
                  {milestones.data.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="grid w-full grid-cols-[minmax(0,1fr)_96px_150px_100px_130px] items-center gap-3 border-b border-[var(--line)] px-5 py-3 text-left transition last:border-b-0 hover:bg-[var(--surface-hover)] max-[901px]:grid-cols-1 max-[901px]:gap-1.5"
                      onClick={() => {
                        setMilestoneDrawer(item);
                        setCheckpointForm({ result: 'on_track', confidence: item.confidence, note: '', actions: '' });
                      }}
                    >
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <strong className="truncate text-[12.5px] font-[650] text-[var(--ink-900)]">{item.name}</strong>
                          <Badge tone={item.source === 'derived' ? 'neutral' : 'info'}>{item.source === 'derived' ? '派生' : '手工'}</Badge>
                          <Badge tone={item.status === 'achieved' ? 'success' : item.status === 'missed' ? 'danger' : item.status === 'in_progress' ? 'info' : item.status === 'cancelled' ? 'neutral' : 'neutral'}>
                            {item.status === 'achieved' ? '已达成' : item.status === 'missed' ? '已延期' : item.status === 'in_progress' ? '进行中' : item.status === 'cancelled' ? '已关闭' : '未开始'}
                          </Badge>
                        </span>
                        <span className="mt-1 block text-[11px] text-[var(--ink-500)]">{item.nextAction}</span>
                      </span>
                      <span className="text-[11.5px] text-[var(--ink-600)]"><span className="hidden text-[var(--ink-400)] max-[901px]:inline">计划：</span>{item.dueDate ? formatDate(item.dueDate) : '未设置'}</span>
                      <span className="min-w-0">
                        <span className="mb-1 flex items-center justify-between text-[11px] text-[var(--ink-500)]">
                          <span><span className="hidden text-[var(--ink-400)] max-[901px]:inline">进度：</span>{item.progress}%</span>
                          <span>{item.acceptedCount}/{item.leafCount} 验收</span>
                        </span>
                        <ProgressBar value={item.progress} height={5} tone={item.status === 'missed' ? 'danger' : item.status === 'achieved' ? 'accent' : 'info'} />
                      </span>
                      <span className="truncate text-[11.5px] text-[var(--ink-600)]"><span className="hidden text-[var(--ink-400)] max-[901px]:inline">负责人：</span>{item.owner || '—'}</span>
                      <span className="min-w-0 text-[11px] text-[var(--ink-500)]">
                        <span className="hidden text-[var(--ink-400)] max-[901px]:inline">最近点检：</span>
                        {item.lastCheckpoint ? (
                          <>
                            <span className="block truncate">
                              {item.lastCheckpoint.checkDate} · {item.lastCheckpoint.result === 'achieved' ? '达成' : item.lastCheckpoint.result === 'at_risk' ? '有风险' : item.lastCheckpoint.result === 'missed' ? '延期' : '正常'}
                              {' · '}
                              信心{item.lastCheckpoint.confidence === 'high' ? '高' : item.lastCheckpoint.confidence === 'low' ? '低' : '中'}
                            </span>
                            <span className="block truncate text-[var(--ink-400)]">{item.lastCheckpoint.actor}</span>
                          </>
                        ) : (
                          // 未点检也外显里程碑信心，避免「待首次点检」把风险等级藏起来
                          <>
                            <span className="block truncate text-[var(--warning-600)]">待首次点检</span>
                            <span className="block truncate">
                              信心{item.confidence === 'high' ? '高' : item.confidence === 'low' ? '低' : '中'}
                            </span>
                          </>
                        )}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={CheckCircle2}
                  title="还没有里程碑"
                  description="从一级任务一键生成，后续一级任务改名/改期会自动同步；历史项目不自动回填。"
                  action={
                    <button className="btn btn-primary btn-sm" onClick={deriveMilestoneAction} disabled={milestoneBusy === 'derive'}>
                      <RefreshCw size={13} /> 从一级任务生成
                    </button>
                  }
                />
              )}
            </section>
          )}
        </>
      )}

      {tab === 'delivery' && (
        <section className="checkin-tab flex flex-col gap-[18px]">
          {/* 验收收件箱：待验收 + 退回待改，支持批量通过/退回 */}
          <div className="panel">
            <DetailCardHead
              kicker="ACCEPTANCE INBOX"
              title="验收收件箱"
              count={`待验收 ${delivery.data?.acceptance.counts.pending ?? 0} · 退回 ${delivery.data?.acceptance.counts.returned ?? 0}`}
              description="沿用任务验收记录；批量操作逐条写入验收结论，退回必须填写原因"
              action={
                delivery.data?.acceptance.capabilities.bulk && acceptSelection.length ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[var(--ink-500)]">已选 {acceptSelection.length}</span>
                    <button className="btn btn-ghost btn-sm" disabled={acceptBusy} onClick={() => setAcceptSelection([])}>
                      清空
                    </button>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={acceptBusy}
                      onClick={() => decideAcceptances(acceptSelection, 'approved')}
                    >
                      批量通过 {acceptSelection.length}
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={acceptBusy}
                      onClick={() => setReturnTarget(acceptSelection)}
                    >
                      批量退回
                    </button>
                  </div>
                ) : null
              }
            />
            <div className="px-[var(--overview-list-inset)] pt-[14px] pb-[16px]">
              {delivery.loading && !delivery.data ? (
                <LoadingBlock label="加载验收收件箱…" />
              ) : delivery.error ? (
                <ErrorBlock message={delivery.error} onRetry={delivery.reload} />
              ) : (delivery.data?.acceptance.pending.length ?? 0) + (delivery.data?.acceptance.returned.length ?? 0) ? (
                <div className="flex flex-col gap-2">
                  {[...(delivery.data?.acceptance.pending ?? []), ...(delivery.data?.acceptance.returned ?? [])].map((item) => {
                    const checked = acceptSelection.includes(item.id);
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center gap-2 rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-2.5"
                      >
                        {item.result === 'pending' ? (
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 accent-[var(--accent-600)]"
                            checked={checked}
                            aria-label={`选择验收 ${item.taskTitle}`}
                            onChange={() =>
                              setAcceptSelection((current) =>
                                current.includes(item.id)
                                  ? current.filter((value) => value !== item.id)
                                  : [...current, item.id]
                              )
                            }
                          />
                        ) : (
                          <span className="w-3.5 shrink-0" aria-hidden="true" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <strong className="truncate text-[13px] font-[650] text-[var(--ink-900)]">{item.taskTitle}</strong>
                            <Badge tone={item.result === 'pending' ? 'warning' : 'danger'}>
                              {item.result === 'pending' ? '待验收' : '退回待改'}
                            </Badge>
                            {item.missingEvidence ? <Badge tone="danger">缺证据</Badge> : null}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-[var(--ink-500)]">
                            {item.applicant} 提交 · 等待 {item.daysWaiting ?? 0} 天
                            {item.result === 'returned' && item.reason ? ` · 退回原因：${item.reason}` : ''}
                          </span>
                        </span>
                        {delivery.data?.acceptance.capabilities.decide && item.result === 'pending' ? (
                          <span className="flex shrink-0 items-center gap-1.5">
                            <button
                              className="btn btn-secondary btn-sm"
                              disabled={acceptBusy}
                              onClick={() => decideAcceptances([item.id], 'approved')}
                            >
                              通过
                            </button>
                            <button
                              className="btn btn-ghost btn-sm"
                              disabled={acceptBusy}
                              onClick={() => setReturnTarget([item.id])}
                            >
                              退回
                            </button>
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyState compact icon={ClipboardCheck} title="暂无待处理验收" description="任务申请完成后会进入这里，可按证据批量通过或退回。" />
              )}
              {returnTarget ? (
                <div className="mt-3 rounded-[9px] border border-[var(--danger-100)] bg-[var(--danger-50)] p-3">
                  <label className="flex flex-col gap-1 text-[11px] font-[600] text-[var(--danger-700)]">
                    退回原因（必填，{returnTarget.length} 项）
                    <textarea
                      className="min-h-[54px] rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5 text-[12px] text-[var(--ink-800)]"
                      maxLength={400}
                      value={returnReason}
                      onChange={(event) => setReturnReason(event.target.value)}
                    />
                  </label>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={acceptBusy || !returnReason.trim()}
                      onClick={() => decideAcceptances(returnTarget, 'returned', returnReason)}
                    >
                      确认退回
                    </button>
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setReturnTarget(null);
                        setReturnReason('');
                      }}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {/* 文档 */}
          <div className="panel project-documents-panel" id="delivery-documents">
            <DetailCardHead
              kicker="DOCUMENTS"
              title="项目文档"
              count={delivery.data ? `${delivery.data.documents.length} 个文件` : undefined}
              description="需求随附文档自动汇总在前，手工登记的设计方案与评审记录按登记顺序排列"
              action={
                delivery.data?.capabilities.uploadDocument ? (
                  <button className="btn btn-secondary btn-sm" onClick={() => setDocModalOpen(true)}>
                    <Plus size={13} /> 登记文档
                  </button>
                ) : null
              }
            />
            <div className="px-[var(--overview-list-inset)] pt-[10px] pb-[16px]">
              {delivery.loading && !delivery.data ? (
                <LoadingBlock label="加载项目文档…" />
              ) : delivery.data?.documents.length ? (
                <div className="project-doc-list flex flex-col gap-[2px]">{delivery.data.documents.map(renderDocumentRow)}</div>
              ) : (
                <EmptyState
                  compact
                  icon={FileText}
                  title="还没有登记项目文档"
                  description="需求随附文档会自动汇总到这里，设计方案与评审记录可以手动登记。"
                  action={
                    delivery.data?.capabilities.uploadDocument ? (
                      <button className="btn btn-primary btn-sm" onClick={() => setDocModalOpen(true)}>
                        登记文档
                      </button>
                    ) : undefined
                  }
                />
              )}
            </div>
          </div>

          {/* 版本 */}
          <div className="panel">
            <DetailCardHead
              kicker="RELEASES"
              title="上位机版本"
              count={delivery.data ? `${delivery.data.versions.length} 个版本` : undefined}
              description="本项目关联的工控软件版本与评审/发布状态；发布审批在软件管理完成"
              action={
                delivery.data?.capabilities.registerVersion && !delivery.data.versions.length ? (
                  <Link
                    className="btn btn-primary btn-sm"
                    to={`/software?project=${project.id}&projectName=${encodeURIComponent(project.name)}`}
                  >
                    登记版本
                  </Link>
                ) : null
              }
            />
            <div className="px-[var(--overview-list-inset)] pt-[10px] pb-[16px]">
              {delivery.loading && !delivery.data ? (
                <LoadingBlock label="加载版本…" />
              ) : delivery.data?.versions.length ? (
                <div className="flex flex-col gap-2">
                  {delivery.data.versions.map((item) => (
                    <div key={item.id} className="flex flex-wrap items-center gap-2 rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-2.5">
                      <strong className="text-[12.5px] font-[650] text-[var(--ink-900)]">{item.version}</strong>
                      <Badge tone={item.statusMeta?.tone ?? 'neutral'}>{item.statusMeta?.label ?? item.status}</Badge>
                      <span className="text-[11px] text-[var(--ink-500)]">{item.softwareName}</span>
                      <span className="ml-auto text-[11px] text-[var(--ink-400)]">
                        {item.releasedAt ? `发布于 ${formatDate(item.releasedAt)}` : item.releaseDate ? `计划 ${formatDate(item.releaseDate)}` : '未发布'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState
                  compact
                  icon={Package}
                  title={project.status === 'completed' ? '项目已完成，尚未关联版本' : '暂无关联版本'}
                  description="项目完成后可在软件管理登记新版本并发起发布审批。"
                  action={
                    delivery.data?.capabilities.registerVersion ? (
                      <Link
                        className="btn btn-primary btn-sm"
                        to={`/software?project=${project.id}&projectName=${encodeURIComponent(project.name)}`}
                      >
                        登记版本
                      </Link>
                    ) : undefined
                  }
                />
              )}
            </div>
          </div>
        </section>
      )}

      {tab === 'activity' && (
        <section className="panel">
          <DetailCardHead
            kicker="ACTIVITY STREAM"
            title="项目动态"
            count={activityFeed.data ? `${activityFeed.data.total} 条` : undefined}
            description="里程碑、点检、周状态、任务、验收、Issue、版本、审批与链路变更统一事件流"
            action={
              <div className="inline-flex rounded-[8px] border border-[var(--line)] bg-[var(--surface)] p-[2px]" role="tablist" aria-label="动态视图">
                {[
                  { key: 'all' as const, label: '事件流' },
                  { key: 'daily' as const, label: '日报视图' }
                ].map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    role="tab"
                    aria-selected={activityView === option.key}
                    className={`h-7 rounded-[6px] px-2.5 text-[11px] font-[600] transition ${activityView === option.key ? 'bg-[var(--accent-50)] text-[var(--accent-700)]' : 'text-[var(--ink-500)] hover:text-[var(--ink-800)]'}`}
                    onClick={() => setActivityView(option.key)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            }
          />
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] px-[var(--overview-list-inset)] py-2.5">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                className={`h-6 rounded-full px-2 text-[11px] font-[600] ${activityType ? 'bg-[var(--surface-muted)] text-[var(--ink-500)]' : 'bg-[var(--accent-50)] text-[var(--accent-700)]'}`}
                onClick={() => {
                  setActivityType('');
                  setActivityFilter({ types: '' });
                }}
              >
                全部
              </button>
              {(activityFeed.data?.filters.typeOptions ?? []).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={`h-6 rounded-full px-2 text-[11px] font-[600] ${activityType === option.key ? 'bg-[var(--accent-50)] text-[var(--accent-700)]' : 'bg-[var(--surface-muted)] text-[var(--ink-500)]'}`}
                  onClick={() => {
                    const next = activityType === option.key ? '' : option.key;
                    setActivityType(next);
                    setActivityFilter({ types: next });
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
            {activityView === 'all' ? (
              <>
                <label className="ml-auto flex items-center gap-1 text-[11px] text-[var(--ink-500)]">
                  <input
                    type="checkbox"
                    checked={activityLinked}
                    onChange={(event) => {
                      setActivityLinked(event.target.checked);
                      setActivityFilter({ linked: event.target.checked ? '1' : '' });
                    }}
                  />
                  只看本链路
                </label>
                <label className="flex items-center gap-1 text-[11px] text-[var(--ink-500)]">
                  时间
                  <select
                    className="h-7 rounded-[6px] border border-[var(--line)] bg-[var(--surface)] px-1.5 text-[11px]"
                    value={activityRange}
                    onChange={(event) => {
                      setActivityRange(event.target.value);
                      setActivityFilter({ range: event.target.value });
                    }}
                  >
                    <option value="7">近 7 天</option>
                    <option value="30">近 30 天</option>
                    <option value="90">近 90 天</option>
                  </select>
                </label>
                <label className="flex items-center gap-1 text-[11px] text-[var(--ink-500)]">
                  人
                  <select
                    className="h-7 max-w-[130px] rounded-[6px] border border-[var(--line)] bg-[var(--surface)] px-1.5 text-[11px]"
                    value={activityPerson}
                    onChange={(event) => {
                      setActivityPerson(event.target.value);
                      setActivityFilter({ person: event.target.value });
                    }}
                  >
                    <option value="">全部</option>
                    {activityPerson &&
                    !(activityFeed.data?.people ?? []).some((person) => person.name === activityPerson) ? (
                      <option value={activityPerson}>{activityPerson}</option>
                    ) : null}
                    {(activityFeed.data?.people ?? []).map((person) => (
                      <option key={person.name} value={person.name}>
                        {person.name}（{person.count}）
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : null}
          </div>
          {activityFeed.loading && !activityFeed.data ? (
            <LoadingBlock label="加载项目动态…" />
          ) : activityFeed.error ? (
            <ErrorBlock message={activityFeed.error} onRetry={activityFeed.reload} />
          ) : activityView === 'daily' ? (
            activityFeed.data?.days.length ? (
              <div className="flex flex-col gap-3 px-[var(--overview-list-inset)] py-3">
                {activityFeed.data.days.map((day) => (
                  <article key={day.date} className="rounded-[10px] border border-[var(--line)]">
                    <header className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] bg-[var(--surface-soft)] px-3 py-2">
                      <strong className="text-[12px] font-[650] text-[var(--ink-800)]">{formatDate(day.date, true)}</strong>
                      <span className="text-[11px] text-[var(--ink-400)]">
                        {day.people.length} 人 · {day.itemCount} 条任务进展
                      </span>
                    </header>
                    <div className="flex flex-col gap-2 px-3 py-2.5">
                      {day.entries.map((entry) => (
                        <div key={entry.id} className="rounded-[8px] bg-[var(--surface-soft)] px-2.5 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="text-[11.5px] font-[650] text-[var(--ink-800)]">{entry.author}</strong>
                            <span className="text-[11px] text-[var(--ink-400)]">{entry.totalHours}h</span>
                            <Link className="ml-auto text-[11px] text-[var(--accent-700)]" to={`/daily-reports/${entry.id}`}>
                              查看日报
                            </Link>
                          </div>
                          {entry.summary ? <p className="m-0 mt-1 text-[11px] leading-[1.6] text-[var(--ink-600)]">{entry.summary}</p> : null}
                          {entry.items.length ? (
                            <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
                              {entry.items.map((item) => (
                                <li key={`${entry.id}-${item.taskId}`} className="flex items-center gap-2 text-[11px] text-[var(--ink-500)]">
                                  <span className="min-w-0 flex-1 truncate">{item.taskTitle}</span>
                                  <span>{item.hours}h</span>
                                  {item.remainingAfter != null ? <span>剩余 {item.remainingAfter}h</span> : null}
                                  {item.progressAfter != null ? <span>进度 {item.progressAfter}%</span> : null}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          {entry.blockers ? <p className="m-0 mt-1 text-[11px] text-[var(--warning-700)]">阻塞：{entry.blockers}</p> : null}
                        </div>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <EmptyState icon={ClipboardCheck} title="暂无日报记录" description="项目成员提交日报后，按日期分组的进展与任务变化会显示在这里。" />
            )
          ) : activityFeed.data?.items.length ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {activityFeed.data.items.map((event) => (
                <li key={event.id} className="flex items-start gap-2 border-b border-[var(--line)] px-[var(--overview-list-inset)] py-2.5 last:border-b-0">
                  <span className="mt-0.5 inline-flex h-[20px] shrink-0 items-center rounded-full bg-[var(--surface-muted)] px-2 text-[11px] font-[650] text-[var(--ink-600)]">
                    {event.groupLabel}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <strong className="text-[12px] font-[650] text-[var(--ink-800)]">{event.typeLabel}</strong>
                      {event.backfilled ? <Badge tone="neutral">历史回填</Badge> : null}
                      <Link className="text-[11px] text-[var(--accent-700)] hover:underline" to={event.target.link}>
                        查看目标
                      </Link>
                    </div>
                    {event.summary ? <p className="m-0 mt-0.5 text-[11px] leading-[1.6] text-[var(--ink-600)]">{event.summary}</p> : null}
                  </div>
                  <span className="shrink-0 text-right text-[11px] text-[var(--ink-400)]">
                    <span className="block">{event.actor}</span>
                    <span className="block">{formatShortDateTime(event.at)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState icon={History} title="暂无动态" description="里程碑、点检、周状态与链路变更产生后会显示在这里；不回退到前端拼装。" />
          )}
          {activityView === 'all' && activityFeed.data?.truncated ? (
            <p className="m-0 border-t border-[var(--line)] px-[var(--overview-list-inset)] py-2 text-[11px] text-[var(--ink-400)]">
              仅显示最近 {activityFeed.data.items.length} / {activityFeed.data.total} 条，收窄时间或类型可查看更早事件。
            </p>
          ) : null}
        </section>
      )}
      </div>
      {/* P2b 任务抽屉：字段 + 今日日报内嵌，不跳转页面 */}
      {drawerTask ? (
        <Drawer
          open
          onClose={closeTaskDrawer}
          onBeforeClose={() => {
            if (!drawerPrefill && !reportEmbedOpen) return true;
            requestCloseTaskDrawer();
            return false;
          }}
          title={`任务详情：${drawerTask.title}`}
          width={480}
        >
          <header className="flex items-start justify-between gap-3 border-b border-[var(--line)] bg-[var(--surface)] px-5 py-4">
            <div className="min-w-0">
              <span className="eyebrow">TASK</span>
              <h2 className="m-0 mt-1 text-[16px] font-[650] leading-[1.4] text-[var(--ink-900)]">{drawerTask.title}</h2>
            </div>
            <button className="icon-button" aria-label="关闭任务抽屉" onClick={requestCloseTaskDrawer}>
              <X size={15} />
            </button>
          </header>
          <div className="drawer-body flex flex-col gap-4 px-5 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <TaskStatusBadge status={aggregateTaskStatus(drawerTask)} />
                <PriorityBadge priority={drawerTask.priority} />
                <TaskOwnersChip task={drawerTask} />
                {drawerTask.blocked ? <Badge tone="danger">阻塞</Badge> : null}
                {drawerTask.acceptanceStatus && drawerTask.acceptanceStatus !== 'none' ? (
                  <Badge tone={ACCEPTANCE_STATUS_META[drawerTask.acceptanceStatus].tone}>{ACCEPTANCE_STATUS_META[drawerTask.acceptanceStatus].label}</Badge>
                ) : null}
              </div>
              <dl className="m-0 grid grid-cols-2 gap-2 text-[11.5px]">
                {[
                  ['确认进度', `${drawerTask.confirmedProgress ?? drawerTask.progress}%`],
                  ['自报进度', `${drawerTask.selfProgress ?? drawerTask.progress}%`],
                  ['计划日期', drawerTask.startDate || drawerTask.dueDate ? `${drawerTask.startDate || '—'} ~ ${drawerTask.dueDate || '—'}` : '未设置'],
                  ['BAC / AC / 剩余', `${drawerTask.bacHours ?? '—'}h / ${drawerTask.acHours ?? 0}h / ${drawerTask.remainingHours == null ? '—' : `${drawerTask.remainingHours}h`}`]
                ].map(([label, value]) => (
                  <div key={label} className="rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-2">
                    <dt className="text-[11px] text-[var(--ink-500)]">{label}</dt>
                    <dd className="m-0 mt-0.5 text-[12px] font-[650] text-[var(--ink-900)]">{value}</dd>
                  </div>
                ))}
              </dl>
              {drawerTask.description ? (
                <p className="m-0 whitespace-pre-line text-[12px] leading-[1.7] text-[var(--ink-600)]">{drawerTask.description}</p>
              ) : null}
              {drawerTask.blocked && drawerTask.blocker ? (
                <p className="m-0 flex items-start gap-1.5 rounded-[9px] bg-[var(--danger-50)] px-3 py-2 text-[11.5px] leading-[1.6] text-[var(--danger-700)]">
                  <AlertTriangle size={13} className="mt-0.5 flex-none" /> {drawerTask.blocker}
                </p>
              ) : null}
              {drawerPrefill ? (
                <p className="m-0 rounded-[9px] border border-[var(--info-100)] bg-[var(--info-50)] px-3 py-2 text-[11.5px] leading-[1.6] text-[var(--info-700)]">
                  行内改动待写入日报：剩余 {drawerPrefill.remainingHours}h
                  {drawerPrefill.blocked ? `，阻塞${drawerPrefill.blocker ? `：${drawerPrefill.blocker}` : ''}` : '，未阻塞'}。
                  请点「写日报」在当日项目日报中提交，任务进度才会生效。
                </p>
              ) : null}
              <section className="rounded-[10px] border border-[var(--line)]">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] px-3.5 py-2.5">
                  <span className="text-[11.5px] font-[650] text-[var(--ink-700)]">今日日报 · 本项目</span>
                  {can('daily:write') && !isClosed ? (
                    <button className="btn btn-secondary btn-sm" onClick={() => setReportEmbedOpen(true)}>
                      <ClipboardCheck size={12} /> 写日报
                    </button>
                  ) : null}
                </div>
                <div className="flex flex-col gap-2 px-3.5 py-3">
                  {drawerDaily.loading ? (
                    <span className="text-[11px] text-[var(--ink-400)]">正在加载今日日报…</span>
                  ) : drawerDaily.data?.reports.length ? (
                    drawerDaily.data.reports.map((entry) => (
                      <div key={entry.id} className="rounded-[8px] bg-[var(--surface-soft)] px-2.5 py-2 text-[11px] leading-[1.6] text-[var(--ink-600)]">
                        <span className="font-[650] text-[var(--ink-800)]">{entry.author}</span>
                        <span className="ml-2 text-[11px] text-[var(--ink-400)]">{entry.itemCount} 条进展 · {entry.totalHours}h</span>
                        <p className="m-0 mt-1 line-clamp-2">{entry.summary || entry.completed || '未填写项目小结'}</p>
                      </div>
                    ))
                  ) : (
                    <span className="text-[11px] text-[var(--ink-400)]">今天还没有已提交的项目日报；可直接在抽屉内写日报。</span>
                  )}
                </div>
              </section>
              <div className="flex flex-wrap gap-2">
                <button className="btn btn-secondary btn-sm" onClick={requestCloseTaskDrawer}>关闭</button>
              </div>
            </div>
          </Drawer>
      ) : null}
      {milestoneDrawer ? (
        <Drawer
          open
          onClose={closeMilestoneDrawer}
          onBeforeClose={() => {
            if (!checkpointForm.note.trim() && !checkpointForm.actions.trim()) return true;
            requestCloseMilestoneDrawer();
            return false;
          }}
          title={`里程碑详情：${milestoneDrawer.name}`}
          width={480}
        >
          <header className="flex items-start justify-between gap-3 border-b border-[var(--line)] bg-[var(--surface)] px-5 py-4">
            <div className="min-w-0">
              <span className="eyebrow">MILESTONE</span>
              <h2 className="m-0 mt-1 text-[16px] font-[650] leading-[1.4] text-[var(--ink-900)]">{milestoneDrawer.name}</h2>
              <span className="mt-1 flex flex-wrap items-center gap-1.5">
                <Badge tone={milestoneDrawer.source === 'derived' ? 'neutral' : 'info'}>{milestoneDrawer.source === 'derived' ? '派生' : '手工'}</Badge>
                <Badge tone={milestoneDrawer.status === 'achieved' ? 'success' : milestoneDrawer.status === 'missed' ? 'danger' : 'neutral'}>
                  {milestoneDrawer.status === 'achieved' ? '已达成' : milestoneDrawer.status === 'missed' ? '已延期' : milestoneDrawer.status === 'in_progress' ? '进行中' : milestoneDrawer.status === 'cancelled' ? '已关闭' : '未开始'}
                </Badge>
              </span>
            </div>
            <button className="icon-button" aria-label="关闭里程碑抽屉" onClick={requestCloseMilestoneDrawer}>
              <X size={15} />
            </button>
          </header>
          <div className="drawer-body flex flex-col gap-4 px-5 py-4">
              <dl className="m-0 grid grid-cols-2 gap-2 text-[11.5px]">
                {[
                  ['计划日期', milestoneDrawer.dueDate ? formatDate(milestoneDrawer.dueDate) : '未设置'],
                  ['实际达成', milestoneDrawer.actualDate ? formatDate(milestoneDrawer.actualDate) : '—'],
                  ['负责人', milestoneDrawer.owner || '—'],
                  ['信心', (milestoneDrawer.lastCheckpoint?.confidence || milestoneDrawer.confidence) === 'high' ? '高' : (milestoneDrawer.lastCheckpoint?.confidence || milestoneDrawer.confidence) === 'low' ? '低' : '中'],
                  ['进度', `${milestoneDrawer.progress}%`],
                  ['验收', `${milestoneDrawer.acceptedCount}/${milestoneDrawer.leafCount}`]
                ].map(([label, value]) => (
                  <div key={label} className="rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-2">
                    <dt className="text-[11px] text-[var(--ink-500)]">{label}</dt>
                    <dd className="m-0 mt-0.5 text-[12px] font-[650] text-[var(--ink-900)]">{value}</dd>
                  </div>
                ))}
              </dl>
              <section>
                <h3 className="m-0 text-[11.5px] font-[650] text-[var(--ink-700)]">关联叶子任务</h3>
                <div className="mt-2 flex flex-col gap-1.5">
                  {milestoneDrawer.leafTasks.length ? (
                    milestoneDrawer.leafTasks.map((task) => (
                      <div key={task.id} className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--line)] px-2.5 py-1.5 text-[11px]">
                        <span className="min-w-0 truncate text-[var(--ink-700)]">{task.title}</span>
                        <span className={task.confirmedProgress >= 100 ? 'text-[var(--success-700)]' : 'text-[var(--ink-500)]'}>
                          {task.confirmedProgress}%
                        </span>
                      </div>
                    ))
                  ) : (
                    <p className="m-0 text-[11px] text-[var(--ink-400)]">没有关联叶子任务；派生里程碑按一级任务下的叶子归属。</p>
                  )}
                </div>
              </section>
              {milestoneDrawer.status !== 'achieved' && milestoneDrawer.status !== 'cancelled' && brief?.capabilities?.manageMilestones ? (
                <section className="rounded-[10px] border border-[var(--line)] p-3">
                  <h3 className="m-0 text-[11.5px] font-[650] text-[var(--ink-700)]">记录点检</h3>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 text-[11px] text-[var(--ink-500)]">
                      结论
                      <select
                        className="h-8 rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-2 text-[11.5px] text-[var(--ink-700)]"
                        value={checkpointForm.result}
                        onChange={(event) => setCheckpointForm({ ...checkpointForm, result: event.target.value })}
                      >
                        <option value="on_track">正常推进</option>
                        <option value="at_risk">有风险</option>
                        <option value="achieved" disabled={milestoneDrawer.acceptedCount < milestoneDrawer.leafCount}>
                          达成
                        </option>
                        <option value="missed">延期</option>
                      </select>
                      {milestoneDrawer.acceptedCount < milestoneDrawer.leafCount ? (
                        <span className="text-[11px] leading-[1.5] text-[var(--warning-700)]">
                          「达成」需关联叶子全部验收（当前 {milestoneDrawer.acceptedCount}/{milestoneDrawer.leafCount}）
                        </span>
                      ) : null}
                    </label>
                    <label className="flex flex-col gap-1 text-[11px] text-[var(--ink-500)]">
                      信心
                      <select
                        className="h-8 rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-2 text-[11.5px] text-[var(--ink-700)]"
                        value={checkpointForm.confidence}
                        onChange={(event) => setCheckpointForm({ ...checkpointForm, confidence: event.target.value })}
                      >
                        <option value="high">高</option>
                        <option value="medium">中</option>
                        <option value="low">低</option>
                      </select>
                    </label>
                  </div>
                  <textarea
                    className="mt-2 min-h-[62px] w-full rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5 text-[11.5px] text-[var(--ink-700)]"
                    placeholder="点检结论（可选）"
                    value={checkpointForm.note}
                    onChange={(event) => setCheckpointForm({ ...checkpointForm, note: event.target.value })}
                  />
                  <textarea
                    className="mt-2 min-h-[52px] w-full rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5 text-[11.5px] text-[var(--ink-700)]"
                    placeholder="行动项（可选）"
                    value={checkpointForm.actions}
                    onChange={(event) => setCheckpointForm({ ...checkpointForm, actions: event.target.value })}
                  />
                  <button className="btn btn-primary btn-sm mt-2" disabled={checkpointBusy} onClick={saveMilestoneCheckpoint}>
                    {checkpointBusy ? '保存中…' : '保存点检'}
                  </button>
                </section>
              ) : null}
              <section>
                <h3 className="m-0 text-[11.5px] font-[650] text-[var(--ink-700)]">点检历史</h3>
                {milestoneCheckpoints.loading ? (
                  <p className="m-0 mt-2 text-[11px] text-[var(--ink-400)]">正在加载…</p>
                ) : milestoneCheckpoints.data?.items.length ? (
                  <ol className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
                    {milestoneCheckpoints.data.items.map((item) => (
                      <li key={item.id} className="rounded-[9px] border border-[var(--line)] px-3 py-2 text-[11px] leading-[1.6] text-[var(--ink-600)]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-[650] text-[var(--ink-800)]">{item.checkDate}</span>
                          <Badge tone={item.result === 'achieved' ? 'success' : item.result === 'at_risk' || item.result === 'missed' ? 'warning' : 'neutral'}>
                            {item.result === 'achieved' ? '达成' : item.result === 'at_risk' ? '有风险' : item.result === 'missed' ? '延期' : '正常'}
                          </Badge>
                          <span className="text-[11px] text-[var(--ink-400)]">{item.actor} · 进度 {item.progressSnapshot}%</span>
                        </div>
                        {item.note ? <p className="m-0 mt-1 whitespace-pre-line">{item.note}</p> : null}
                        {item.actions ? <p className="m-0 mt-1 text-[var(--ink-500)]">行动：{item.actions}</p> : null}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="m-0 mt-2 text-[11px] text-[var(--ink-400)]">还没有点检记录。</p>
                )}
              </section>
              {brief?.capabilities?.manageMilestones && milestoneDrawer.status !== 'cancelled' ? (
                <div className="flex justify-end border-t border-[var(--line)] pt-3">
                  <button className="btn btn-secondary btn-sm text-[var(--danger-700)]" disabled={milestoneBusy === 'close'} onClick={closeMilestoneAction}>
                    {milestoneBusy === 'close' ? '关闭中…' : '关闭里程碑'}
                  </button>
                </div>
              ) : null}
            </div>
          </Drawer>
      ) : null}

      {/* P2b 周状态编辑 */}
      <Modal
        open={statusOpen}
        onClose={() => setStatusOpen(false)}
        title="更新项目周状态"
        subtitle="一句话说明本周项目状态、风险与下一步；周五 18:00 截止，周一 09:00 起提醒。周状态只做叙事，不覆盖健康分。"
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setStatusOpen(false)}>取消</button>
            <button
              className="btn btn-primary"
              disabled={statusBusy || statusForm.summary.trim().length < 10}
              onClick={saveWeeklyStatus}
            >
              {statusBusy ? '保存中…' : '保存周状态'}
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {(brief?.statusUpdate?.options?.length || 0) > 1 ? (
            <label className="flex flex-col gap-1 text-[11.5px] font-[600] text-[var(--ink-600)]">
              更新周期
              <select
                className="h-9 rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-2.5 text-[12px] text-[var(--ink-800)]"
                value={statusForm.periodStart}
                onChange={(event) => setStatusForm({ ...statusForm, periodStart: event.target.value })}
              >
                {brief?.statusUpdate?.options?.map((option) => (
                  <option key={option.key} value={option.periodStart}>
                    {option.label}（{option.periodStart} ~ {option.periodEnd}）
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="flex flex-col gap-1 text-[11.5px] font-[600] text-[var(--ink-600)]">
            本周状态
            <select
              className="h-9 rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-2.5 text-[12px] text-[var(--ink-800)]"
              value={statusForm.state}
              onChange={(event) => setStatusForm({ ...statusForm, state: event.target.value })}
            >
              <option value="on_track">按计划</option>
              <option value="at_risk">有风险</option>
              <option value="off_track">偏离计划</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[11.5px] font-[600] text-[var(--ink-600)]">
            一句话状态（10–200 字）
            <textarea
              className="min-h-[78px] rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2 text-[12px] text-[var(--ink-800)]"
              maxLength={200}
              value={statusForm.summary}
              onChange={(event) => setStatusForm({ ...statusForm, summary: event.target.value })}
              placeholder="例如：接口联调完成 80%，供应商排期导致两天延迟，本周内追平。"
            />
            <span className="text-[11px] font-normal text-[var(--ink-400)]">{statusForm.summary.trim().length}/200</span>
          </label>
          <label className="flex flex-col gap-1 text-[11.5px] font-[600] text-[var(--ink-600)]">
            风险（可选）
            <textarea
              className="min-h-[56px] rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2 text-[12px] text-[var(--ink-800)]"
              maxLength={500}
              value={statusForm.risks}
              onChange={(event) => setStatusForm({ ...statusForm, risks: event.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-[11.5px] font-[600] text-[var(--ink-600)]">
            下一步（可选）
            <textarea
              className="min-h-[56px] rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-2.5 py-2 text-[12px] text-[var(--ink-800)]"
              maxLength={500}
              value={statusForm.nextSteps}
              onChange={(event) => setStatusForm({ ...statusForm, nextSteps: event.target.value })}
            />
          </label>
        </div>
      </Modal>

      {reportEmbedOpen && drawerTask ? (
        <ReportEditorModal
          presetProjectId={drawerTask.projectId}
          presetTaskId={drawerTask.id}
          presetRemainingHours={drawerPrefill?.remainingHours ?? null}
          presetBlocked={drawerPrefill?.blocked}
          presetBlocker={drawerPrefill?.blocker}
          onClose={() => {
            setReportEmbedOpen(false);
            drawerDaily.reload();
          }}
        />
      ) : null}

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
          setTab('activity');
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
          <span className="field-label text-[var(--danger-600)]! after:content-['_*']">拒绝原因</span>
          <textarea
            className="textarea"
            rows={4}
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            placeholder="例如：任务周期与人力安排不符，需要先调整开始/截止日期后再启动"
          />
        </label>
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title || ''}
        description={confirmDialog?.description || ''}
        confirmText={confirmDialog?.confirmLabel || '确认'}
        onClose={() => setConfirmDialog(null)}
        onConfirm={() => {
          const action = confirmDialog;
          setConfirmDialog(null);
          action?.onConfirm();
        }}
      />

      <Modal
        open={Boolean(transitionAction)}
        onClose={() => {
          if (transitionBusy) return;
          setTransitionAction(null);
          setTransitionReason('');
        }}
        title={transitionAction?.label || ''}
        subtitle={transitionAction?.confirm?.body}
        width={460}
        footer={
          <>
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => {
                setTransitionAction(null);
                setTransitionReason('');
              }}
              disabled={transitionBusy}
            >
              取消
            </button>
            <button
              className={transitionAction?.confirm?.danger ? 'btn btn-danger' : 'btn btn-primary'}
              type="button"
              onClick={() => {
                if (!transitionAction) return;
                void runProjectTransition(transitionAction.action, transitionReason.trim());
              }}
              disabled={
                transitionBusy ||
                !transitionAction?.reasonSpec ||
                transitionReason.trim().length < transitionAction.reasonSpec.min ||
                transitionReason.trim().length > transitionAction.reasonSpec.max
              }
            >
              {transitionBusy ? '提交中…' : `确认${transitionAction?.label || ''}`}
            </button>
          </>
        }
      >
        <label className="form-field">
          <span className="field-label text-[var(--danger-600)]! after:content-['_*']">
            {transitionAction?.reasonSpec?.label || '原因'}
          </span>
          <textarea
            className="textarea"
            rows={4}
            value={transitionReason}
            maxLength={transitionAction?.reasonSpec?.max}
            onChange={(event) => setTransitionReason(event.target.value)}
            placeholder={`请填写${transitionAction?.reasonSpec?.label || '原因'}（${transitionAction?.reasonSpec?.min || 5}–${transitionAction?.reasonSpec?.max || 200} 字），审批与项目动态会留痕`}
          />
          <span className="field-hint">
            必填 {transitionAction?.reasonSpec?.min || 5}–{transitionAction?.reasonSpec?.max || 200} 字，当前{' '}
            {transitionReason.trim().length} 字。
          </span>
        </label>
      </Modal>

      <Modal
        open={Boolean(confirmClose)}
        onClose={() => setConfirmClose(null)}
        title="放弃未提交的改动？"
        subtitle="抽屉里还有未提交的内容，关闭后本次填写会丢失。"
        width={420}
        footer={
          <>
            <button className="btn btn-secondary" type="button" onClick={() => setConfirmClose(null)}>
              继续编辑
            </button>
            <button
              className="btn btn-danger"
              type="button"
              onClick={() => {
                const close = confirmClose;
                setConfirmClose(null);
                close?.();
              }}
            >
              放弃并关闭
            </button>
          </>
        }
      >
        <p className="m-0 text-[12px] leading-[1.7] text-[var(--ink-600)]">
          行内改动需要写入当日项目日报后才会生效，建议先提交再关闭。
        </p>
      </Modal>
    </div>
  );
}
