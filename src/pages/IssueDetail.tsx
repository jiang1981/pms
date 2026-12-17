import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Check,
  CheckCircle2,
  CircleDot,
  Download,
  ExternalLink,
  FileText,
  FolderKanban,
  Paperclip,
  Pencil,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
  XCircle
} from 'lucide-react';
import { api } from '../lib/api';
import {
  ISSUE_CLOSE_REASONS,
  ISSUE_EVIDENCE_KINDS,
  ISSUE_SLA_META,
  ISSUE_STATUS_META,
  ISSUE_TYPE_META,
  PROJECT_STATUS_META
} from '../lib/constants';
import { formatDate, formatDateTime } from '../lib/format';
import type {
  IssueAction,
  IssueCloseReason,
  IssueEvidenceKind,
  IssueStatus,
  Tone
} from '../lib/types';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import DetailKicker from '../components/DetailKicker';
import IssueFormModal from '../components/IssueFormModal';
import IssueNotes from '../components/IssueNotes';
import JourneyList, { type JourneyEvent, type JourneyNode } from '../components/JourneyList';
import TraceLinksPanel from '../components/TraceLinksPanel';
import {
  STAGE_CELL,
  STAGE_FACT,
  STAGE_GRID,
  STAGE_LABEL,
  STAGE_OWNER
} from '../components/RequirementStagePanel';
import { Tabs } from '../components/Tabs';
import {
  Avatar,
  Badge,
  ConfirmDialog,
  ErrorBlock,
  IssueStatusBadge,
  IssueTypeBadge,
  LoadingBlock,
  Modal,
  PriorityBadge,
  Spinner
} from '../components/ui';
import { Select } from '../components/ui/select';
import { useToast } from '../components/Toast';
import '../components/change-timeline.css';

function statusLabel(value: string | null) {
  if (!value) return '未设置';
  return ISSUE_STATUS_META[value as IssueStatus]?.label ?? value;
}

function dueCopy(dueDate: string | null, daysLeft: number | null, settled: boolean) {
  if (settled) return '已完成闭环';
  if (!dueDate) return '未设置目标解决日期';
  if (daysLeft === null) return formatDate(dueDate, true);
  if (daysLeft < 0) return `已逾期 ${Math.abs(daysLeft)} 天`;
  if (daysLeft === 0) return '今天到期';
  return `剩余 ${daysLeft} 天`;
}

/** P1.5 闭环五步：登记 → 处理中 → 已解决 → 已验证 → 关闭归档 */
type IssueStepKey = 'report' | 'handle' | 'resolved' | 'verified' | 'closed';

const ISSUE_STEP_ORDER: IssueStepKey[] = ['report', 'handle', 'resolved', 'verified', 'closed'];

export default function IssueDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getIssue(id!), [id]);
  const { actor, can } = useSession();
  const { toast } = useToast();
  const [editOpen, setEditOpen] = useState(false);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [verifyNote, setVerifyNote] = useState('');
  const [closeReason, setCloseReason] = useState<IssueCloseReason>('fixed');
  const [reopenReason, setReopenReason] = useState('');
  const [evidenceKind, setEvidenceKind] = useState<IssueEvidenceKind>('screenshot');
  const [evidenceNote, setEvidenceNote] = useState('');
  const [evidenceBusy, setEvidenceBusy] = useState(false);
  const [evidenceError, setEvidenceError] = useState('');
  const [discardKind, setDiscardKind] = useState<null | 'resolve' | 'verify' | 'close' | 'reopen'>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [resolution, setResolution] = useState('');
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<'overview' | 'journey'>(
    searchParams.get('tab') === 'journey' ? 'journey' : 'overview'
  );
  /** 当前状态步骤条与需求详情同源：有选中态则用选中项，未选中时回到当前步骤并展开 */
  const [stepSel, setStepSel] = useState<{ step: IssueStepKey; open: boolean } | null>(null);

  if (loading && !data) {
    return (
      <div className="page">
        <Link to="/issues" className="back-link">
          <ArrowLeft size={14} /> 返回 Issue 列表
        </Link>
        <div className="panel">
          <LoadingBlock label="正在加载 Issue 详情…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        <Link to="/issues" className="back-link">
          <ArrowLeft size={14} /> 返回 Issue 列表
        </Link>
        <ErrorBlock message={error || 'Issue 不存在'} onRetry={reload} />
      </div>
    );
  }

  const issue = data.issue;
  const events = data.events ?? [];
  const notes = data.notes ?? [];
  // 编辑权收口到提出人；状态流转等协作能力仍按 issue:update 权限判断。
  const isReporter = Boolean(actor && actor.name === issue.reporter);
  const canCollaborate = can('issue:update');
  const actions = data.actions ?? [];
  const evidences = data.evidences ?? [];
  const isOpen = issue.status === 'open';
  const isInProgress = issue.status === 'in_progress';
  const isResolved = issue.status === 'resolved';
  const isVerified = issue.status === 'verified';
  const isClosed = issue.status === 'closed';
  const isReopened = issue.status === 'reopened';
  const isSettled = isResolved || isVerified || isClosed;
  const slaMeta = ISSUE_SLA_META[issue.slaStatus] || ISSUE_SLA_META.ok;
  const typeMeta = ISSUE_TYPE_META[issue.type] || ISSUE_TYPE_META.risk;
  const statusTone = (value: string | null): Tone =>
    (value && (ISSUE_STATUS_META[value as IssueStatus]?.tone as Tone)) || 'neutral';
  const statusMeta = ISSUE_STATUS_META[issue.status] ?? {
    label: statusLabel(issue.status),
    tone: 'neutral' as Tone
  };

  // ---------- 当前状态：步骤条与内容共用同一份派生结果，避免两处口径不一致 ----------
  const stepState = (step: IssueStepKey): '' | 'current' | 'done' => {
    switch (step) {
      case 'report':
        return 'done';
      case 'handle':
        return isSettled ? 'done' : 'current';
      case 'resolved':
        return isVerified || isClosed ? 'done' : isResolved ? 'current' : '';
      case 'verified':
        return isClosed ? 'done' : isVerified ? 'current' : '';
      case 'closed':
        return isClosed ? 'done' : '';
    }
  };
  const currentStep: IssueStepKey =
    ISSUE_STEP_ORDER.find((step) => stepState(step) === 'current') ?? (isClosed ? 'closed' : 'handle');
  const activeStep = stepSel ? stepSel.step : currentStep;
  const stepOpen = stepSel ? stepSel.open : true;
  const pickStep = (step: IssueStepKey) => {
    setStepSel({ step, open: activeStep === step ? !stepOpen : true });
  };
  const stepProps = (step: IssueStepKey) => ({
    type: 'button' as const,
    className: ['process-step', 'is-tab', activeStep === step && stepOpen ? 'is-active' : '', stepState(step)]
      .filter(Boolean)
      .join(' '),
    'aria-expanded': activeStep === step && stepOpen,
    'aria-current': stepState(step) === 'current' ? ('step' as const) : undefined,
    onClick: () => pickStep(step)
  });

  // ---------- Issue 历程：创建 → 状态流转 → 指派/处理人变更 → 处理记录（含回复） ----------
  const infoChangedFields = new Set(
    events
      .filter((event) => event.action === 'update' && event.detail)
      .flatMap((event) => event.detail.split('、'))
  );
  const createEvent = events.find((event) => event.action === 'create');
  const initialTitle = createEvent?.detail?.trim() || '未留痕';
  const initialStatus = createEvent?.toValue ? statusLabel(createEvent.toValue) : '未留痕';
  const initialType = infoChangedFields.has('类型')
    ? `创建后已变更，初始值未留痕（当前 ${typeMeta.label}）`
    : `${typeMeta.label}（创建后未变更）`;
  const initialSeverity = infoChangedFields.has('严重程度')
    ? `创建后已变更，初始值未留痕（当前 ${issue.severity}）`
    : `${issue.severity}（创建后未变更）`;
  const projectFact = issue.projectId
    ? `${infoChangedFields.has('关联项目') ? '创建后调整过，当前：' : ''}${issue.projectCode} · ${issue.projectName}`
    : infoChangedFields.has('关联项目')
      ? '创建后已移除关联'
      : '未关联';

  const journeyEvents: JourneyEvent[] = [];
  journeyEvents.push({
    key: 'issue-create',
    category: 'Issue 创建',
    tone: 'neutral',
    title: `Issue 创建 · ${issue.code}`,
    actor: issue.reporter || '未留痕',
    time: createEvent?.createdAt ?? issue.createdAt,
    statusLabel: initialStatus,
    statusTone: 'info',
    summary: `来源：未记录 · 类型：${typeMeta.label}`,
    facts: [
      { label: '提出人', value: issue.reporter || '未留痕' },
      { label: '登记时间', value: formatDateTime(createEvent?.createdAt ?? issue.createdAt) },
      { label: '来源', value: '未记录' },
      { label: '初始状态', value: initialStatus },
      { label: '初始标题', value: initialTitle },
      { label: '初始类型', value: initialType },
      { label: '初始严重程度', value: initialSeverity },
      { label: '关联项目', value: projectFact },
      {
        label: '关联需求',
        value: issue.links?.requirement
          ? `${issue.links.requirement.code} · ${issue.links.requirement.title}`
          : '未关联需求'
      },
      {
        label: '关联任务',
        value: issue.links?.task ? issue.links.task.title : '未关联任务'
      },
      {
        label: '修复版本',
        value: issue.links?.version ? issue.links.version.version : '未关联版本'
      }
    ],
    extra: issue.projectId ? (
      <Link
        className="mt-2 inline-flex items-center gap-[6px] rounded-lg border border-[var(--line)] bg-[var(--surface-soft)] p-[6px_9px] text-[length:var(--text-meta)] font-semibold text-[color:var(--accent-700)] no-underline hover:border-[var(--accent-200)] hover:bg-[var(--accent-50)]"
        to={`/projects/${issue.projectId}`}
      >
        <FolderKanban size={13} />
        查看关联项目：{issue.projectCode} · {issue.projectName}
        <ArrowRight size={12} />
      </Link>
    ) : undefined
  });

  events.forEach((event) => {
    if (event.action === 'create') return;
    if (event.action === 'status') {
      const tone = statusTone(event.toValue);
      journeyEvents.push({
        key: `issue-event-${event.id}`,
        category: '状态流转',
        tone,
        title: `状态流转 · ${statusLabel(event.toValue)}`,
        actor: event.actor || '未留痕',
        time: event.createdAt,
        statusLabel: statusLabel(event.toValue),
        statusTone: tone,
        summary: `${statusLabel(event.fromValue)} → ${statusLabel(event.toValue)}`,
        facts: [
          { label: '变更前', value: statusLabel(event.fromValue) },
          { label: '变更后', value: statusLabel(event.toValue) }
        ]
      });
      return;
    }
    if (event.action === 'owner') {
      journeyEvents.push({
        key: `issue-event-${event.id}`,
        category: '负责人变更',
        tone: 'info',
        title: '负责人变更',
        actor: event.actor || '未留痕',
        time: event.createdAt,
        statusLabel: '已调整',
        statusTone: 'info',
        summary: `${event.fromValue || '未指派'} → ${event.toValue || '未指派'}`,
        facts: [
          { label: '变更前', value: event.fromValue || '未指派' },
          { label: '变更后', value: event.toValue || '未指派' }
        ]
      });
      return;
    }
    if (event.action === 'resolution') {
      journeyEvents.push({
        key: `issue-event-${event.id}`,
        category: '解决说明',
        tone: 'success',
        title: '填写解决说明',
        actor: event.actor || '未留痕',
        time: event.createdAt,
        statusLabel: '已记录',
        statusTone: 'success',
        detail: event.detail || '解决说明未留痕'
      });
      return;
    }
    if (event.action === 'verify') {
      journeyEvents.push({
        key: `issue-event-${event.id}`,
        category: '验证通过',
        tone: 'success',
        title: '验证通过',
        actor: event.actor || '未留痕',
        time: event.createdAt,
        statusLabel: '已验证',
        statusTone: 'success',
        detail: event.detail || '验证人确认修复结果'
      });
      return;
    }
    if (event.action === 'close') {
      journeyEvents.push({
        key: `issue-event-${event.id}`,
        category: '关闭归档',
        tone: 'neutral',
        title: 'Issue 已关闭',
        actor: event.actor || '未留痕',
        time: event.createdAt,
        statusLabel: '已关闭',
        statusTone: 'neutral',
        detail: event.detail || '关闭原因未留痕'
      });
      return;
    }
    if (event.action === 'reopen') {
      journeyEvents.push({
        key: `issue-event-${event.id}`,
        category: '重新打开',
        tone: 'warning',
        title: 'Issue 已重开',
        actor: event.actor || '未留痕',
        time: event.createdAt,
        statusLabel: '已重开',
        statusTone: 'warning',
        detail: event.detail || '重开原因未留痕'
      });
      return;
    }
    if (event.action === 'verifier') {
      journeyEvents.push({
        key: `issue-event-${event.id}`,
        category: '验证人变更',
        tone: 'info',
        title: '验证人变更',
        actor: event.actor || '未留痕',
        time: event.createdAt,
        statusLabel: '已调整',
        statusTone: 'info',
        summary: `${event.fromValue || '未指派'} → ${event.toValue || '未指派'}`
      });
      return;
    }
    if (event.action === 'evidence') {
      journeyEvents.push({
        key: `issue-event-${event.id}`,
        category: '证据',
        tone: 'info',
        title: '证据变更',
        actor: event.actor || '未留痕',
        time: event.createdAt,
        detail: event.detail || '证据变更未留痕'
      });
      return;
    }
    journeyEvents.push({
      key: `issue-event-${event.id}`,
      category: '信息变更',
      tone: 'neutral',
      title: '更新 Issue 信息',
      actor: event.actor || '未留痕',
      time: event.createdAt,
      detail: `更新了${event.detail || 'Issue 信息'}`
    });
  });

  notes.forEach((note) => {
    const replyNodes: JourneyNode[] = (note.replies ?? []).map((reply, index) => ({
      key: `issue-note-${note.id}-reply-${reply.id}`,
      title: reply.author || '未留痕',
      statusLabel: '回复',
      statusTone: 'neutral',
      mark: 'reply',
      index: index + 1,
      people: [],
      showDecided: false,
      duty: [
        `回复于 ${formatDateTime(reply.createdAt)}`,
        reply.mentionedNames.length ? `提及 ${reply.mentionedNames.map((name) => `@${name}`).join('、')}` : ''
      ]
        .filter(Boolean)
        .join(' · '),
      note: reply.content,
      checklist: []
    }));
    const summaryBits: string[] = [];
    if (note.replyCount) summaryBits.push(`${note.replyCount} 条回复`);
    if (note.mentionedNames.length) {
      summaryBits.push(`提及 ${note.mentionedNames.map((name) => `@${name}`).join('、')}`);
    }
    if (note.attachments.length) summaryBits.push(`${note.attachments.length} 个附件`);
    journeyEvents.push({
      key: `issue-note-${note.id}`,
      category: '处理记录',
      tone: 'neutral',
      title: `处理记录 · ${note.author}`,
      actor: note.author || '未留痕',
      time: note.createdAt,
      summary: summaryBits.length ? summaryBits.join(' · ') : undefined,
      detail: note.content,
      nodes: replyNodes.length ? replyNodes : undefined,
      extra:
        note.attachments.length > 0 ? (
          <div className="req-note-atts-saved">
            {note.attachments.map((attachment) => (
              <a
                key={attachment.id}
                href={`/api/uploads/${attachment.storedName}`}
                target="_blank"
                rel="noreferrer"
                className={`req-note-att-saved ${attachment.mimeType.startsWith('image/') ? 'is-img' : ''}`}
                title={attachment.name}
              >
                {attachment.mimeType.startsWith('image/') && attachment.url ? (
                  <img src={attachment.url} alt={attachment.name} loading="lazy" />
                ) : (
                  <>
                    <FileText size={16} />
                    <span className="req-note-att-saved-info">
                      <strong>{attachment.name.length > 16 ? attachment.name.slice(0, 14) + '…' : attachment.name}</strong>
                      <small>{(attachment.size / 1024).toFixed(1)} KB</small>
                    </span>
                    <Download size={11} />
                  </>
                )}
              </a>
            ))}
          </div>
        ) : undefined
    });
  });

  const journeySorted = [...journeyEvents].sort((a, b) => b.time.localeCompare(a.time));

  const ACTION_LABELS: Record<IssueAction, string> = {
    start: 'Issue 已开始处理',
    resolve: 'Issue 已标记为已解决，等待验证',
    verify: '验证通过，等待关闭',
    close: 'Issue 已关闭归档',
    reopen: 'Issue 已重新打开'
  };

  /** P1.5 统一动作：全部经 transition，权限与准入由服务端判定 */
  const runAction = async (
    action: IssueAction,
    payload: {
      resolution?: string;
      closeReason?: IssueCloseReason;
      reason?: string;
      note?: string;
    } = {}
  ) => {
    setSaving(true);
    setActionError('');
    try {
      const result = await api.transitionIssue(issue.id, {
        action,
        expectedStatus: issue.status,
        ...payload
      });
      toast(result.applied === false ? '当前已是目标状态' : ACTION_LABELS[action]);
      setResolveOpen(false);
      setVerifyOpen(false);
      setCloseOpen(false);
      setReopenOpen(false);
      reload();
    } catch (requestError) {
      setActionError((requestError as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const uploadEvidence = async (file: File | null) => {
    if (!file) return;
    setEvidenceBusy(true);
    setEvidenceError('');
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('读取本地文件失败'));
        reader.readAsDataURL(file);
      });
      await api.addIssueEvidence(issue.id, {
        fileName: file.name,
        data,
        kind: evidenceKind,
        note: evidenceNote,
        mimeType: file.type
      });
      setEvidenceNote('');
      toast('证据已上传');
      reload();
    } catch (requestError) {
      setEvidenceError((requestError as Error).message);
    } finally {
      setEvidenceBusy(false);
    }
  };

  const removeEvidence = async (evidenceId: number) => {
    setEvidenceBusy(true);
    setEvidenceError('');
    try {
      await api.deleteIssueEvidence(issue.id, evidenceId);
      toast('证据已删除');
      reload();
    } catch (requestError) {
      setEvidenceError((requestError as Error).message);
    } finally {
      setEvidenceBusy(false);
    }
  };

  /** 弹窗脏态：Esc / 遮罩 / 取消都走确认，避免误丢已填内容 */
  const modalDirty = (kind: 'resolve' | 'verify' | 'close' | 'reopen') => {
    if (kind === 'resolve') return resolution.trim() !== String(issue.resolution || '').trim();
    if (kind === 'verify') return verifyNote.trim() !== '';
    if (kind === 'close') return closeReason !== 'fixed';
    return reopenReason.trim() !== '';
  };

  const closeModal = (kind: 'resolve' | 'verify' | 'close' | 'reopen') => {
    if (kind === 'resolve') setResolveOpen(false);
    if (kind === 'verify') setVerifyOpen(false);
    if (kind === 'close') setCloseOpen(false);
    if (kind === 'reopen') setReopenOpen(false);
  };

  const requestClose = (kind: 'resolve' | 'verify' | 'close' | 'reopen') => {
    if (modalDirty(kind)) {
      setDiscardKind(kind);
      return;
    }
    closeModal(kind);
  };

  const openResolve = () => {
    setResolution(issue.resolution || '');
    setActionError('');
    setResolveOpen(true);
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.deleteIssue(issue.id);
      toast('Issue 已删除');
      navigate('/issues');
    } catch (requestError) {
      setActionError((requestError as Error).message);
      setDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="page">
      <Link to="/issues" className="back-link">
        <ArrowLeft size={14} /> 返回 Issue 列表
      </Link>

      <header
        className={`detail-hero detail-title-card${
          canCollaborate || isReporter || actions.length ? '' : ' is-rail-less'
        }`}
      >
        <div className="detail-hero-main">
          <span className={`title-watermark tone-${statusMeta.tone}`} aria-hidden="true">
            {statusMeta.label}
          </span>
          <div className="detail-hero-badges">
            <span className="detail-code">{issue.code}</span>
            <IssueTypeBadge type={issue.type} />
            <PriorityBadge priority={issue.severity} />
            <IssueStatusBadge status={issue.status} />
            {issue.isOverdue && (
              <span className="inline-flex h-5 items-center rounded-[5px] border border-[var(--danger-100)] bg-[var(--danger-50)] px-[6px] text-[length:var(--text-meta)] font-semibold text-[color:var(--danger-700)]">
                已逾期
              </span>
            )}
            {issue.slaStatus !== 'paused' && issue.slaStatus !== 'not_applicable' && (
              <span
                className={`inline-flex h-5 items-center rounded-[5px] border px-[6px] text-[length:var(--text-meta)] font-semibold ${
                  slaMeta.tone === 'danger'
                    ? 'border-[var(--danger-100)] bg-[var(--danger-50)] text-[color:var(--danger-700)]'
                    : slaMeta.tone === 'warning'
                      ? 'border-[var(--warning-100)] bg-[var(--warning-50)] text-[color:var(--warning-700)]'
                      : 'border-[var(--success-100)] bg-[var(--success-50)] text-[color:var(--success-700)]'
                }`}
              >
                {slaMeta.label}
              </span>
            )}
          </div>
          <h1 className="detail-hero-title">{issue.title}</h1>
          <div className="detail-hero-meta">
            {issue.reporter && (
              <>
                <span className="owner-chip">
                  <Avatar name={issue.reporter} size={23} />
                  {issue.reporter} · 提出人
                </span>
                <span className="meta-divider" />
              </>
            )}
            {issue.owner && issue.owner !== issue.reporter && (
              <>
                <span className="owner-chip">
                  <Avatar name={issue.owner} size={23} />
                  {issue.owner} · 负责人
                </span>
                <span className="meta-divider" />
              </>
            )}
            {issue.verifier && (
              <>
                <span className="owner-chip">
                  <Avatar name={issue.verifier} size={23} />
                  {issue.verifier} · 验证人
                </span>
                <span className="meta-divider" />
              </>
            )}
            <span>登记于 {formatDate(issue.createdAt.slice(0, 10), true)}</span>
            <span className="meta-divider" />
            <span>更新于 {formatDateTime(issue.updatedAt)}</span>
            {issue.dueDate && (
              <>
                <span className="meta-divider" />
                <span>目标 {formatDate(issue.dueDate, true)}</span>
              </>
            )}
          </div>
        </div>
        {(canCollaborate || isReporter || actions.length > 0) && (
          <aside className="detail-hero-rail">
            <div className="detail-hero-actions">
              {actions.includes('start') && (
                <button className="btn btn-primary" disabled={saving} onClick={() => runAction('start')}>
                  {saving ? <Spinner /> : <Play size={15} />}
                  {isReopened ? '重新开始处理' : '开始处理'}
                </button>
              )}
              {actions.includes('resolve') && (
                <button className="btn btn-primary" disabled={saving} onClick={openResolve}>
                  <CheckCircle2 size={15} />
                  标记已解决
                </button>
              )}
              {actions.includes('verify') && (
                <button
                  className="btn btn-primary"
                  disabled={saving}
                  onClick={() => {
                    setVerifyNote('');
                    setActionError('');
                    setVerifyOpen(true);
                  }}
                >
                  <ShieldCheck size={15} />
                  验证通过
                </button>
              )}
              {actions.includes('close') && (
                <button
                  className="btn btn-primary"
                  disabled={saving}
                  onClick={() => {
                    setCloseReason('fixed');
                    setActionError('');
                    setCloseOpen(true);
                  }}
                >
                  <Check size={15} />
                  关闭
                </button>
              )}
              {actions.includes('reopen') && (
                <button
                  className="btn btn-secondary"
                  disabled={saving}
                  onClick={() => {
                    setReopenReason('');
                    setActionError('');
                    setReopenOpen(true);
                  }}
                >
                  <RotateCcw size={15} />
                  重新打开
                </button>
              )}
              {isReporter && (
                <button className="btn btn-secondary" onClick={() => setEditOpen(true)}>
                  <Pencil size={15} />
                  编辑信息
                </button>
              )}
              {isReporter && (
                <button className="btn btn-danger-soft" onClick={() => setDeleteOpen(true)}>
                  <Trash2 size={15} />
                  删除
                </button>
              )}
            </div>
          </aside>
        )}
      </header>
      {actionError && <p className="form-error">{actionError}</p>}

      <Tabs
        ariaLabel="Issue 详情视图"
        items={[
          { key: 'overview', label: 'Issue 概览' },
          {
            key: 'journey',
            label: 'Issue 历程',
            count: journeySorted.length > 0 ? journeySorted.length : undefined
          }
        ]}
        value={activeTab}
        onChange={setActiveTab}
      />

      <div className="req-detail-grid">
        <div className="req-detail-main">
          {activeTab === 'overview' && (
            <>
          <section className="panel requirement-paper issue-paper">
            <div className="panel-header detail-section-head detail-card-head req-content-head">
              <div className="detail-card-head-row">
                <DetailKicker text="ISSUE CONTENT" />
              </div>
              <div className="detail-card-head-copy">
                <h2 className="panel-title">Issue 内容</h2>
                <p>问题描述、影响评估与处理结论</p>
              </div>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>01</b>
                <i>/</i>
                问题描述
              </span>
              <p className="detail-text pre-line">{issue.description || '未填写问题描述。'}</p>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>02</b>
                <i>/</i>
                影响评估
              </span>
              <div className="grid grid-cols-3 gap-[10px] max-[761px]:grid-cols-1 [&>div]:flex [&>div]:min-h-[86px] [&>div]:flex-col [&>div]:gap-[5px] [&>div]:rounded-[10px] [&>div]:border [&>div]:border-[var(--line)] [&>div]:bg-[var(--surface)] [&>div]:p-[12px_13px] [&>div>em]:text-[length:var(--text-meta)] [&>div>em]:not-italic [&>div>em]:leading-[1.5] [&>div>em]:text-[color:var(--ink-400)] [&>div>span:first-child]:text-[length:var(--text-meta)] [&>div>span:first-child]:font-semibold [&>div>span:first-child]:tracking-[0.04em] [&>div>span:first-child]:text-[color:var(--ink-400)] [&>div>strong]:text-[12px] [&>div>strong]:font-semibold [&>div>strong]:text-[color:var(--ink-800)] max-[761px]:[&>div]:min-h-0">
                <div>
                  <span>Issue 类型</span>
                  <strong>{typeMeta.label}</strong>
                  <em>{typeMeta.description}</em>
                </div>
                <div>
                  <span>目标解决日期</span>
                  <strong className={issue.isOverdue ? 'text-danger' : ''}>
                    {issue.dueDate ? formatDate(issue.dueDate, true) : '未设置'}
                  </strong>
                  <em className={issue.isOverdue ? 'text-danger' : ''}>
                    {dueCopy(issue.dueDate, issue.daysLeft, isSettled)}
                  </em>
                </div>
                <div>
                  <span>严重程度</span>
                  <strong>
                    <PriorityBadge priority={issue.severity} />
                  </strong>
                  <em>
                    {issue.severity === 'P0'
                      ? '需要立即响应'
                      : issue.severity === 'P1'
                        ? '高优先级，尽快处理'
                        : issue.severity === 'P2'
                          ? '常规优先级'
                          : '可排期跟进'}
                  </em>
                </div>
              </div>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>03</b>
                <i>/</i>
                处理结论
              </span>
              {issue.resolvedAt && (
                <p className="mb-2 mt-0 text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]">解决于 {formatDateTime(issue.resolvedAt)}</p>
              )}
              {issue.resolution ? (
                <p className="detail-text pre-line">{issue.resolution}</p>
              ) : (
                <p className="detail-empty">
                  {isSettled
                    ? '尚未记录解决说明。'
                    : '问题尚未解决，完成后填写原因、方案与验证结果，便于后续回溯和复盘。'}
                </p>
              )}
            </div>

            {issue.projectId && (
              <div className="paper-section">
                <span className="paper-kicker">
                  <b>04</b>
                  <i>/</i>
                  关联项目
                </span>
                <Link
                  className="resource-row hover-card"
                  to={`/projects/${issue.projectId}`}
                  title={`${issue.projectCode || '—'} · ${issue.projectName || '未命名项目'}`}
                >
                  <span className="resource-row-icon" aria-hidden="true">
                    <FolderKanban size={14} />
                  </span>
                  <span className="resource-row-copy">
                    <strong className="resource-row-title">{issue.projectName || '未命名项目'}</strong>
                    <em className="resource-row-meta">{issue.projectCode || '—'}</em>
                  </span>
                  <span className="resource-row-tail">
                    {issue.projectStatus && PROJECT_STATUS_META[issue.projectStatus] && (
                      <Badge tone={PROJECT_STATUS_META[issue.projectStatus].tone}>
                        {PROJECT_STATUS_META[issue.projectStatus].label}
                      </Badge>
                    )}
                    <ExternalLink size={13} className="resource-row-open" aria-hidden="true" />
                  </span>
                </Link>
              </div>
            )}
          </section>

          <section className="req-process panel">
            <div className="req-process-head detail-section-head">
              <div>
                <DetailKicker text="CURRENT STATUS" />
                <h2 className="panel-title">当前状态</h2>
                <p>从登记到关闭归档的处理进度，点步骤查看该阶段信息</p>
              </div>
            </div>
            <div className="req-process-steps">
              <button {...stepProps('report')}>
                <span className="process-dot">
                  <Check size={12} />
                </span>
                <div>
                  <strong>登记问题</strong>
                  <span>{formatDateTime(issue.createdAt)}</span>
                </div>
              </button>
              <div
                className={`mx-[6px] mt-[11.5px] h-px self-start @max-[520px]:mx-0 @max-[520px]:my-[3px] @max-[520px]:ml-[9px] @max-[520px]:h-[16px] @max-[520px]:w-px ${stepState('report') === 'done' ? 'bg-[var(--accent-200)]' : 'bg-[var(--line-strong)]'}`}
              />
              <button {...stepProps('handle')}>
                <span className="process-dot">
                  {stepState('handle') === 'done' ? <Check size={12} /> : <CircleDot size={13} />}
                </span>
                <div>
                  <strong>处理中</strong>
                  <span>
                    {isOpen
                      ? '等待负责人开始处理'
                      : isInProgress
                        ? `${issue.owner || '未指派'} 正在推进`
                        : `${issue.owner || '未指派'} 已完成处理`}
                  </span>
                </div>
              </button>
              <div
                className={`mx-[6px] mt-[11.5px] h-px self-start @max-[520px]:mx-0 @max-[520px]:my-[3px] @max-[520px]:ml-[9px] @max-[520px]:h-[16px] @max-[520px]:w-px ${stepState('handle') === 'done' ? 'bg-[var(--accent-200)]' : 'bg-[var(--line-strong)]'}`}
              />
              <button {...stepProps('resolved')}>
                <span className="process-dot">
                  {isVerified || isClosed ? (
                    <Check size={12} />
                  ) : isResolved ? (
                    <CircleDot size={13} />
                  ) : (
                    '3'
                  )}
                </span>
                <div>
                  <strong>已解决</strong>
                  <span>
                    {isResolved
                      ? '等待验证'
                      : isVerified || isClosed
                        ? `解决于 ${formatDate((issue.resolvedAt ?? issue.updatedAt).slice(0, 10), true)}`
                        : '尚未解决'}
                  </span>
                </div>
              </button>
              <div
                className={`mx-[6px] mt-[11.5px] h-px self-start @max-[520px]:mx-0 @max-[520px]:my-[3px] @max-[520px]:ml-[9px] @max-[520px]:h-[16px] @max-[520px]:w-px ${stepState('resolved') === 'done' ? 'bg-[var(--accent-200)]' : 'bg-[var(--line-strong)]'}`}
              />
              <button {...stepProps('verified')}>
                <span className="process-dot">
                  {isClosed ? <Check size={12} /> : isVerified ? <CircleDot size={13} /> : '4'}
                </span>
                <div>
                  <strong>已验证</strong>
                  <span>
                    {isVerified
                      ? `${issue.verifiedBy || issue.verifier || '验证人'} 待关闭`
                      : isClosed
                        ? `验证于 ${formatDate((issue.verifiedAt ?? issue.updatedAt).slice(0, 10), true)}`
                        : '尚未验证'}
                  </span>
                </div>
              </button>
              <div
                className={`mx-[6px] mt-[11.5px] h-px self-start @max-[520px]:mx-0 @max-[520px]:my-[3px] @max-[520px]:ml-[9px] @max-[520px]:h-[16px] @max-[520px]:w-px ${stepState('verified') === 'done' ? 'bg-[var(--accent-200)]' : 'bg-[var(--line-strong)]'}`}
              />
              <button {...stepProps('closed')}>
                <span className="process-dot">{isClosed ? <Check size={12} /> : '5'}</span>
                <div>
                  <strong>关闭归档</strong>
                  <span>
                    {isClosed
                      ? `关闭于 ${formatDate((issue.closedAt ?? issue.updatedAt).slice(0, 10), true)}`
                      : '尚未关闭'}
                  </span>
                </div>
              </button>
            </div>
            {stepOpen && (
              <div className="req-process-body">
                {activeStep === 'report' && (
                  <div className={`${STAGE_GRID} mt-0`}>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>提出人</span>
                      <strong className={STAGE_OWNER}>
                        <Avatar name={issue.reporter || '未留痕'} size={19} />
                        {issue.reporter || '未留痕'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>登记时间</span>
                      <strong className={STAGE_FACT}>{formatDateTime(issue.createdAt)}</strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>Issue 类型</span>
                      <strong className={STAGE_FACT}>{typeMeta.label}</strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>严重程度</span>
                      <strong className={STAGE_FACT}>
                        <PriorityBadge priority={issue.severity} />
                      </strong>
                    </div>
                  </div>
                )}
                {activeStep === 'handle' && (
                  <div className={`${STAGE_GRID} mt-0`}>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>负责人</span>
                      <strong className={STAGE_OWNER}>
                        <Avatar name={issue.owner || '未指派'} size={19} />
                        {issue.owner || '未指派'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>目标解决日期</span>
                      <strong
                        className={`${STAGE_FACT} ${issue.isOverdue && !isSettled ? 'text-danger' : ''}`}
                      >
                        {issue.dueDate ? formatDate(issue.dueDate, true) : '未设置'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>剩余时间</span>
                      <strong
                        className={`${STAGE_FACT} ${issue.isOverdue && !isSettled ? 'text-danger' : ''}`}
                      >
                        {dueCopy(issue.dueDate, issue.daysLeft, isSettled)}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>处理记录</span>
                      <strong className={STAGE_FACT}>{events.length} 条</strong>
                    </div>
                  </div>
                )}
                {activeStep === 'resolved' && (
                  <div className={`${STAGE_GRID} mt-0`}>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>解决时间</span>
                      <strong className={STAGE_FACT}>
                        {issue.resolvedAt
                          ? formatDateTime(issue.resolvedAt)
                          : isResolved
                            ? '待记录'
                            : '尚未解决'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>处理人</span>
                      <strong className={STAGE_OWNER}>
                        <Avatar name={issue.owner || '未指派'} size={19} />
                        {issue.owner || '未指派'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>解决说明</span>
                      <strong className={STAGE_FACT}>{issue.resolution ? '已记录' : '未记录'}</strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>当前状态</span>
                      <strong className={STAGE_FACT}>{statusMeta.label}</strong>
                    </div>
                  </div>
                )}
                {activeStep === 'verified' && (
                  <div className={`${STAGE_GRID} mt-0`}>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>验证人</span>
                      <strong className={STAGE_OWNER}>
                        <Avatar name={issue.verifier || '未指定'} size={19} />
                        {issue.verifier || '未指定'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>验证时间</span>
                      <strong className={STAGE_FACT}>
                        {issue.verifiedAt ? formatDateTime(issue.verifiedAt) : '尚未验证'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>证据</span>
                      <strong className={STAGE_FACT}>{issue.evidenceCount ?? 0} 条</strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>SLA</span>
                      <strong className={STAGE_FACT}>{issue.slaLabel || slaMeta.label}</strong>
                    </div>
                  </div>
                )}
                {activeStep === 'closed' && (
                  <div className={`${STAGE_GRID} mt-0`}>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>关闭时间</span>
                      <strong className={STAGE_FACT}>
                        {isClosed
                          ? formatDateTime(issue.resolvedAt ?? issue.updatedAt)
                          : '尚未关闭'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>处理人</span>
                      <strong className={STAGE_OWNER}>
                        <Avatar name={issue.owner || '未指派'} size={19} />
                        {issue.owner || '未指派'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>解决说明</span>
                      <strong className={STAGE_FACT}>{issue.resolution ? '已记录' : '未记录'}</strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>处理记录</span>
                      <strong className={STAGE_FACT}>{events.length} 条 · 见历程</strong>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* P1.5 验证证据：截图/日志/报告，服务端计算 SHA-256 并限类型/大小/数量 */}
          <section className="panel">
            <div className="panel-header detail-section-head">
              <div>
                <DetailKicker text="EVIDENCE" />
                <h2 className="panel-title">验证证据</h2>
                <p>截图 / 日志 / 报告，单条不超过 20MB；P0、P1 解决前至少 1 条</p>
              </div>
              <Badge tone="neutral">{evidences.length} 条</Badge>
            </div>
            {evidenceError && <div className="form-error">{evidenceError}</div>}
            {evidences.length === 0 ? (
              <p className="detail-empty">还没有上传证据。</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {evidences.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--line)] bg-[var(--surface)] px-[12px] py-[9px]"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FileText size={15} className="flex-none text-[color:var(--ink-400)]" />
                      <span className="min-w-0">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="block truncate text-[12px] font-[600] text-[color:var(--accent-700)] hover:underline"
                        >
                          {item.fileName}
                        </a>
                        <em className="block text-[11px] not-italic text-[color:var(--ink-400)]">
                          {item.kindLabel} · {(item.sizeBytes / 1024).toFixed(1)} KB · {item.uploadedBy} ·{' '}
                          {formatDateTime(item.createdAt)}
                          {item.note ? ` · ${item.note}` : ''}
                        </em>
                      </span>
                    </span>
                    <span className="flex flex-none items-center gap-1">
                      <a
                        className="btn btn-ghost btn-sm"
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        title="下载证据"
                      >
                        <Download size={13} />
                      </a>
                      {(actor?.name === item.uploadedBy || actor?.roleKey === 'admin') && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={evidenceBusy}
                          onClick={() => removeEvidence(item.id)}
                          title="删除证据"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <div className="form-field min-w-[150px]">
                <span className="field-label">类型</span>
                <Select
                  value={evidenceKind}
                  options={ISSUE_EVIDENCE_KINDS.map((item) => ({ value: item.value, label: item.label }))}
                  onChange={(value) => setEvidenceKind(value as IssueEvidenceKind)}
                  ariaLabel="证据类型"
                />
              </div>
              <label className="form-field min-w-[180px] flex-1">
                <span className="field-label">说明（可选）</span>
                <input
                  className="input"
                  value={evidenceNote}
                  maxLength={200}
                  onChange={(event) => setEvidenceNote(event.target.value)}
                  placeholder="例如：现场复现截图"
                />
              </label>
              <label className={`btn btn-secondary btn-sm ${evidenceBusy ? 'pointer-events-none opacity-60' : ''}`}>
                {evidenceBusy ? <Spinner /> : <Upload size={14} />} 上传证据
                <input
                  type="file"
                  className="hidden"
                  accept=".md,.txt,.log,.pdf,.png,.jpg,.jpeg"
                  onChange={(event) => {
                    void uploadEvidence(event.target.files?.[0] ?? null);
                    event.target.value = '';
                  }}
                />
              </label>
            </div>
          </section>

          {/* 处理记录输入区留在概览，作为协作入口；历程 tab 只读留痕 */}
          <IssueNotes issueId={issue.id} notes={notes} toast={toast} onChanged={reload} />

          <TraceLinksPanel type="issue" id={issue.id} types="project,requirement,task,version" />
            </>
          )}

          {activeTab === 'journey' && (
            <section className="panel journey-panel">
              <div className="panel-header detail-section-head">
                <div>
                  <DetailKicker text="ISSUE JOURNEY" />
                  <h2 className="panel-title">Issue 历程</h2>
                  <p>从登记、状态流转、指派变更到处理记录的全生命周期留痕</p>
                </div>
                <Badge tone="neutral">{journeySorted.length} 条</Badge>
              </div>
              <JourneyList
                events={journeySorted}
                emptyDescription="Issue 登记、状态流转、负责人变更与处理记录形成留痕后会显示在这里。"
              />
            </section>
          )}
        </div>
      </div>

      <IssueFormModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        issue={issue}
        onSaved={() => reload()}
      />

      <Modal
        open={resolveOpen}
        onClose={() => requestClose('resolve')}
        title="标记为已解决"
        subtitle="记录处理结论，让问题闭环有据可查。"
        width={560}
        footer={
          <>
            <button
              className="btn btn-ghost"
              onClick={() => requestClose('resolve')}
              disabled={saving}
            >
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => runAction('resolve', { resolution })}
              disabled={saving || !resolution.trim()}
            >
              {saving ? <Spinner /> : <CheckCircle2 size={14} />}
              确认解决
            </button>
          </>
        }
      >
        {actionError && <div className="form-error">{actionError}</div>}
        <div className="form-field">
          <span className="field-label">
            解决说明 <em>*</em>
          </span>
          <textarea
            className="textarea"
            rows={5}
            value={resolution}
            onChange={(event) => setResolution(event.target.value)}
            placeholder="说明问题原因、处理方式与验证结果，例如：已补充业务主键校验，回归通过。"
            autoFocus
          />
          <span className="field-hint">解决说明会保留在 Issue 详情中，作为后续复盘依据。</span>
        </div>
      </Modal>

      <Modal
        open={verifyOpen}
        onClose={() => requestClose('verify')}
        title="验证通过"
        subtitle="确认修复结果；验证通过后进入待关闭，3 个工作日后自动关闭。"
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => requestClose('verify')} disabled={saving}>
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => runAction('verify', { note: verifyNote })}
              disabled={saving}
            >
              {saving ? <Spinner /> : <ShieldCheck size={14} />}
              确认验证通过
            </button>
          </>
        }
      >
        {actionError && <div className="form-error">{actionError}</div>}
        <div className="form-field">
          <span className="field-label">验证说明（可选）</span>
          <textarea
            className="textarea"
            rows={4}
            value={verifyNote}
            onChange={(event) => setVerifyNote(event.target.value)}
            placeholder="例如：已在现场复现并确认修复，回归通过。"
            autoFocus
          />
        </div>
      </Modal>

      <Modal
        open={closeOpen}
        onClose={() => requestClose('close')}
        title="关闭 Issue"
        subtitle="关闭后可在 30 天内重新打开。"
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => requestClose('close')} disabled={saving}>
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => runAction('close', { closeReason })}
              disabled={saving}
            >
              {saving ? <Spinner /> : <XCircle size={14} />}
              确认关闭
            </button>
          </>
        }
      >
        {actionError && <div className="form-error">{actionError}</div>}
        <div className="form-field">
          <span className="field-label">
            关闭原因 <em>*</em>
          </span>
          <Select
            value={closeReason}
            options={ISSUE_CLOSE_REASONS.map((item) => ({ value: item.value, label: item.label }))}
            onChange={(value) => setCloseReason(value as IssueCloseReason)}
            ariaLabel="关闭原因"
          />
        </div>
      </Modal>

      <Modal
        open={reopenOpen}
        onClose={() => requestClose('reopen')}
        title="重新打开 Issue"
        subtitle="重开会重置解决 SLA，并通知负责人与验证人。"
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => requestClose('reopen')} disabled={saving}>
              取消
            </button>
            <button
              className="btn btn-primary"
              onClick={() => runAction('reopen', { reason: reopenReason })}
              disabled={saving || !reopenReason.trim()}
            >
              {saving ? <Spinner /> : <RotateCcw size={14} />}
              确认重开
            </button>
          </>
        }
      >
        {actionError && <div className="form-error">{actionError}</div>}
        <div className="form-field">
          <span className="field-label">
            重开原因 <em>*</em>
          </span>
          <textarea
            className="textarea"
            rows={4}
            value={reopenReason}
            onChange={(event) => setReopenReason(event.target.value)}
            placeholder="说明为什么需要重新处理，例如：现场复现仍存在登录超时。"
            autoFocus
          />
        </div>
      </Modal>

      <ConfirmDialog
        open={discardKind !== null}
        onClose={() => setDiscardKind(null)}
        title="放弃本次填写？"
        description="关闭后已填写但未提交的内容不会保存。"
        confirmText="放弃并关闭"
        tone="primary"
        onConfirm={() => {
          const kind = discardKind;
          setDiscardKind(null);
          if (kind) closeModal(kind);
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除这条 Issue？"
        description={`「${issue.title}」的处理记录会被永久删除，删除后无法恢复。`}
        loading={deleting}
      />
    </div>
  );
}
