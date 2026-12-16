import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  ClipboardList,
  CornerDownRight,
  Download,
  ExternalLink,
  FileImage,
  FileText,
  FolderKanban,
  GitCompareArrows,
  GitMerge,
  ImagePlus,
  Pencil,
  Plus,
  RotateCcw,
  Route,
  Send,
  Trash2,
  Undo2,
  UserRound,
  X,
  XCircle,
  MessageCircle
} from 'lucide-react';
import { api, requirementDocUrl } from '../lib/api';
import type { RequirementFlowStartInput } from '../lib/api';
import { MEMBERS, CHANGE_DECISION_META, CHANGE_STATUS_META, PROJECT_STATUS_META, REQUIREMENT_STATUS_META, REVIEW_NODE_META, roleOf } from '../lib/constants';
import { formatDate, formatDateTime, formatShortDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import RequirementChangeDecisionModal from '../components/RequirementChangeDecisionModal';
import RequirementForm, { type RequirementFormSubmitInput } from '../components/RequirementForm';
import RequirementFlowModal, { type RequirementFlowMode } from '../components/RequirementFlowModal';
import type { RequirementFlowBrief } from '../components/RequirementFlowConfig';
import JourneyList, { type JourneyEvent, type JourneyNode } from '../components/JourneyList';
import TraceLinksPanel from '../components/TraceLinksPanel';
import DetailKicker from '../components/DetailKicker';
import RequirementDecisionModal from '../components/RequirementDecisionModal';
import RequirementReviewTimeline from '../components/RequirementReviewTimeline';
import RequirementRemindModal from '../components/RequirementRemindModal';
import RequirementStagePanel, {
  STAGE_CELL,
  STAGE_FACT,
  STAGE_GRID,
  STAGE_IDLE,
  STAGE_IDLE_ICON,
  STAGE_LABEL,
  STAGE_OWNER,
  STAGE_ROLE
} from '../components/RequirementStagePanel';
import { Tabs } from '../components/Tabs';
import {
  Avatar,
  Badge,
  ConfirmDialog,
  ErrorBlock,
  LoadingBlock,
  PriorityBadge,
  RequirementStatusBadge
} from '../components/ui';
import { useToast } from '../components/Toast';
import type {
  RequirementChange,
  RequirementChangeNode,
  RequirementNote,
  RequirementReviewNode,
  RequirementFlowStep,
  Tone
} from '../lib/types';
import './requirement-detail.css';

/** 把 @姓名 片段高亮为 .mention 标签 */
function renderWithMentions(content: string, _mentioned: string[] = []) {
  const regex = /@([^\s@，。、!！?？,.:：;；\)）\]】>"'\n]+)/g;
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = regex.exec(content)) !== null) {
    if (m.index > lastIdx) {
      parts.push(content.slice(lastIdx, m.index));
    }
    parts.push(
      <span
        key={`m-${key++}`}
        className="mx-[1px] inline-block rounded-[3px] bg-[color-mix(in_srgb,var(--accent-500)_14%,transparent)] px-[4px] text-[12px] font-medium text-[color:var(--accent-600,var(--accent-500))]"
      >
        {m[0]}
      </span>
    );
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < content.length) parts.push(content.slice(lastIdx));
  return parts;
}

function CriteriaList({ value }: { value: string }) {
  if (!value.trim()) {
    return <p className="text-[11.5px] leading-[1.7] not-italic text-[color:var(--ink-500)]">暂未填写验收标准</p>;
  }
  const lines = value
    .split('\n')
    .map((line) => line.replace(/^\d+[.、)]\s*/, '').trim())
    .filter(Boolean);
  if (lines.length <= 1) {
    return (
      <p className="whitespace-pre-line text-[12px] leading-[1.8] text-[color:var(--ink-700)] max-[761px]:leading-[1.7]">
        {value}
      </p>
    );
  }
  return (
    <ol className="m-0 flex list-none flex-col gap-[9px] p-0">
      {lines.map((line, index) => (
        <li key={`${line}-${index}`} className="flex items-start gap-[10px]">
          <span className="mt-[1px] inline-flex h-[20px] w-[20px] flex-none items-center justify-center rounded-[6px] bg-[var(--accent-50)] text-[length:var(--text-meta)] font-semibold text-[color:var(--accent-700)] [font-family:var(--font-display)]">
            {index + 1}
          </span>
          <p className="text-[12px] leading-[1.8] text-[color:var(--ink-700)] max-[761px]:leading-[1.7]">{line}</p>
        </li>
      ))}
    </ol>
  );
}

/** 需求评审节点 → 历程子节点：与需求流转、项目历程共用 req-node 结构与字段口径 */
function reviewNodeToJourney(node: RequirementReviewNode, prefix: string): JourneyNode {
  const meta = REVIEW_NODE_META[node.decision];
  const aborted = node.decision === 'aborted';
  const skipped = node.skipped || aborted;
  const notified = node.nodeType === 'notify' && node.decision === 'notified';
  return {
    key: `${prefix}-${node.id}`,
    title: node.roleLabel,
    typeLabel: node.nodeType === 'notify' ? '通知节点' : '审批节点',
    typeTone: node.nodeType === 'notify' ? 'info' : 'neutral',
    statusLabel: meta.label,
    statusTone: meta.tone,
    mark:
      node.decision === 'approved'
        ? 'approved'
        : node.decision === 'rejected'
          ? 'rejected'
          : node.decision === 'notified'
            ? 'notified'
            : skipped
              ? 'skipped'
              : 'pending',
    index: node.sequence,
    people: node.reviewers,
    decidedBy: node.reviewer,
    decidedAt: node.decidedAt,
    showDecided: Boolean(node.reviewer) && !skipped,
    duty: notified
      ? `到达即已通知以上 ${node.reviewers.length} 人，流程自动推进${
          node.decidedAt ? ` · ${formatShortDateTime(node.decidedAt)}` : ''
        }`
      : node.decision === 'pending' && !skipped
        ? node.roleDuty
        : undefined,
    skip: skipped ? `${aborted ? '中止原因' : '跳过原因'}：${node.skipReason || '未填写'}` : undefined,
    note: node.note,
    checklist: node.checklist
  };
}

/** 需求变更审批节点 → 历程子节点 */
function changeNodeToJourney(node: RequirementChangeNode, prefix: string): JourneyNode {
  const meta =
    node.decision === 'aborted' || node.decision === 'skipped'
      ? { label: node.decision === 'aborted' ? '已中止' : '已跳过', tone: 'neutral' as Tone }
      : CHANGE_DECISION_META[node.decision];
  const skipped = node.skipped || node.decision === 'aborted';
  return {
    key: `${prefix}-${node.id}`,
    title: node.roleLabel,
    typeLabel: node.nodeType === 'notify' ? '通知节点' : '审批节点',
    typeTone: node.nodeType === 'notify' ? 'info' : 'neutral',
    statusLabel: meta.label,
    statusTone: meta.tone,
    mark:
      node.decision === 'approved'
        ? 'approved'
        : node.decision === 'rejected'
          ? 'rejected'
          : node.decision === 'notified'
            ? 'notified'
            : skipped
              ? 'skipped'
              : 'pending',
    index: node.sequence,
    people: node.reviewers,
    decidedBy: node.reviewer,
    decidedAt: node.decidedAt,
    showDecided: Boolean(node.reviewer) && !skipped,
    duty: node.decision === 'pending' && !skipped ? node.roleDuty : undefined,
    skip: skipped ? `跳过原因：${node.skipReason || '未填写'}` : undefined,
    note: node.note,
    checklist: node.checklist
  };
}

/** 备注卡片（含回复展开/收起 + 回复输入 + @提及）；展开状态由列表父级统一持有 */
function NoteCardWithReplies({
  note,
  reqId,
  toast,
  open,
  onToggle,
  draft,
  onDraft
}: {
  note: RequirementNote;
  reqId: number;
  toast: (msg: string, type?: 'success' | 'error') => void;
  open: boolean;
  onToggle: () => void;
  draft: string;
  onDraft: (value: string) => void;
}) {
  const [replies, setReplies] = useState(note.replies || []);
  const [replyBusy, setReplyBusy] = useState(false);

  const submitReply = async () => {
    const content = draft.trim();
    if (!content) return;
    setReplyBusy(true);
    try {
      const r = await api.addRequirementNoteReply(reqId, note.id, content);
      setReplies((prev) => [...prev, r.reply]);
      onDraft('');
    } catch (e: any) {
      toast(e?.message || '回复失败');
    } finally {
      setReplyBusy(false);
    }
  };

  return (
    <article className="border-t border-[var(--line)] px-[2px] py-[14px] first:border-t-0 first:pt-[4px] last:pb-[2px] max-[561px]:py-[12px]">
      <header className="mb-[7px] flex items-center gap-[8px] text-[11px] text-[color:var(--ink-500)]">
        <span className="inline-flex items-center gap-[5px] text-[12px] font-semibold text-[color:var(--ink-800)]">
          <Avatar name={note.author} size={14} />
          {note.author}
        </span>
        <time className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{formatDateTime(note.createdAt)}</time>
        {note.replyCount > 0 && (
          <button
            type="button"
            className="ml-auto inline-flex cursor-pointer items-center gap-[4px] rounded-[4px] border-0 bg-transparent px-[6px] py-[2px] text-[length:var(--text-meta)] text-[color:var(--ink-400)] transition-[background-color,color] hover:bg-[var(--surface-muted)] hover:text-[color:var(--accent-600)]"
            onClick={onToggle}
          >
            <MessageCircle size={11} />
            {open ? '收起' : `${note.replyCount} 条回复`}
          </button>
        )}
      </header>
      <p className="whitespace-pre-wrap break-words text-[12.5px] leading-[1.55] text-[color:var(--ink-800)]">
        {renderWithMentions(note.content, note.mentionedNames)}
      </p>
      {note.attachments.length > 0 && (
        <div className="req-note-atts-saved">
          {note.attachments.map((a) => (
            <a
              key={a.id}
              href={`/api/uploads/${a.storedName}`}
              target="_blank"
              rel="noreferrer"
              className={`req-note-att-saved ${a.mimeType.startsWith('image/') ? 'is-img' : ''}`}
              title={a.name}
            >
              {a.mimeType.startsWith('image/') && a.url ? (
                <img src={a.url} alt={a.name} loading="lazy" />
              ) : (
                <>
                  <FileText size={16} />
                  <span className="req-note-att-saved-info">
                    <strong>{a.name.length > 16 ? a.name.slice(0, 14) + '…' : a.name}</strong>
                    <small>{(a.size / 1024).toFixed(1)} KB</small>
                  </span>
                  <Download size={11} />
                </>
              )}
            </a>
          ))}
        </div>
      )}

      {/* 回复列表 + 输入（展开态） */}
      {open && replies.length > 0 && (
        <div className="ml-[8px] mt-[12px] flex flex-col gap-[8px] border-l-2 border-[var(--accent-200)] pl-[14px] pt-[10px]">
          {replies.map((r) => (
            <div key={r.id} className="rounded-[8px] border border-[var(--line-soft)] bg-[var(--surface-soft)] px-[11px] py-[9px]">
              <header className="mb-[4px] flex items-center gap-[6px] text-[length:var(--text-meta)]">
                <Avatar name={r.author} size={11} />
                <span className="text-[11px] font-semibold text-[color:var(--ink-800)]">{r.author}</span>
                <time className="ml-auto text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{formatDateTime(r.createdAt)}</time>
              </header>
              <p className="whitespace-pre-wrap break-words text-[11.5px] leading-[1.5] text-[color:var(--ink-800)]">
                {renderWithMentions(r.content, r.mentionedNames)}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* 回复输入框（展开态） */}
      {open && (
        <div className="mt-[8px] flex flex-col gap-[4px]">
          <textarea
            className="resize-y !rounded-[5px] px-[9px] py-[7px] !text-[11.5px] leading-[1.5] max-[561px]:px-[8px] max-[561px]:py-[6px]"
            value={draft}
            onChange={(e) => onDraft(e.target.value.slice(0, 500))}
            placeholder="回复这条备注，输入 @ 可提及成员..."
            rows={2}
            disabled={replyBusy}
          />
          <div className="flex items-center justify-between text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
            <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{draft.length}/500</span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={submitReply}
              disabled={replyBusy || !draft.trim()}
            >
              {replyBusy ? '提交中...' : '回复'}
            </button>
          </div>
        </div>
      )}

      {/* 展开时保留一个收起入口：有回复时头部已有「收起」，无回复时靠这里关闭 */}
      {(!open || note.replyCount === 0) && (
        <button
          type="button"
          className="mt-[10px] inline-flex cursor-pointer items-center gap-[4px] rounded-[12px] border border-[var(--line-soft)] bg-transparent px-[8px] py-[3px] text-[length:var(--text-meta)] text-[color:var(--ink-500)] transition-[border-color,color,background-color] hover:border-[var(--accent-500)] hover:bg-[color-mix(in_srgb,var(--accent-500)_6%,transparent)] hover:text-[color:var(--accent-600)]"
          onClick={onToggle}
        >
          <MessageCircle size={10} />
          {open ? '收起' : '回复'}
        </button>
      )}
    </article>
  );
}

function formatDocSize(bytes?: number | null) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function docLinkLabel(url: string) {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.hostname}${path}`;
  } catch {
    return url;
  }
}

/** 「需求流转」的四个步骤，点哪个就在下方看哪个阶段的状态信息 */
type FlowStepKey = 'propose' | 'review' | 'project' | 'delivery';

const FLOW_STEP_ORDER: FlowStepKey[] = ['propose', 'review', 'project', 'delivery'];

export default function RequirementDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getRequirement(id!), [id]);
  const { toast } = useToast();
  const { actor, can } = useSession();

  // 统一表单弹窗：mode 决定是草稿编辑/提交评审 还是 发起变更
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<'draft' | 'change'>('draft');

  // 第二步：评审链路选择弹窗
  const [flowModalOpen, setFlowModalOpen] = useState(false);
  const [flowMode, setFlowMode] = useState<RequirementFlowMode>('draft');
  const [flowSteps, setFlowSteps] = useState<RequirementFlowStep[]>([]);
  const [pendingContent, setPendingContent] = useState<import('../lib/api').RequirementInput | Partial<import('../lib/api').RequirementInput> | null>(null);
  const [pendingReason, setPendingReason] = useState<string | undefined>(undefined);

  // 打开评审链路弹窗时拉一次评审链配置
  useEffect(() => {
    if (!flowModalOpen) return;
    api.getRequirementReviewConfig()
      .then((res) => setFlowSteps(res.steps))
      .catch((e) => toast(e.message, 'error'));
  }, [flowModalOpen, toast]);

  const [decideNode, setDecideNode] = useState<RequirementReviewNode | null>(null);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [remindOpen, setRemindOpen] = useState(false);
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [changeDecide, setChangeDecide] = useState<{ change: RequirementChange; nodeId: number } | null>(null);
  const [stepSel, setStepSel] = useState<{ step: FlowStepKey; open: boolean } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<'overview' | 'journey'>(() => {
    const requested = searchParams.get('tab');
    return requested === 'journey' || requested === 'changes' ? 'journey' : 'overview';
  });
  // 兼容旧「需求变更」tab 链接：重定向到需求历程，保留其它 query
  useEffect(() => {
    if (searchParams.get('tab') === 'changes') {
      const next = new URLSearchParams(searchParams);
      next.set('tab', 'journey');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);
  const [noteInput, setNoteInput] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  /** @提及弹层状态 */
  const [mentionPopup, setMentionPopup] = useState<{
    query: string;
    start: number; // @ 在字符串里的位置
    open: boolean;
    index: number; // 选中项
  } | null>(null);
  /** 备注附件（上传中/待提交） */
  const [noteAttachments, setNoteAttachments] = useState<
    { name: string; data: string; type?: string; size: number }[]
  >([]);
  /** 回复手风琴：全列表只允许一条备注处于展开/回复状态，null 表示全部收起 */
  const [openNoteId, setOpenNoteId] = useState<number | null>(null);
  /** 回复草稿按备注 id 保留，切换或收起后不丢 */
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({});

  if (loading && !data) {
    return (
      <div className="page">
        <Link to="/requirements" className="back-link">
          <ArrowLeft size={14} /> 返回需求池
        </Link>
        <div className="panel">
          <LoadingBlock label="正在加载需求详情…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        <Link to="/requirements" className="back-link">
          <ArrowLeft size={14} /> 返回需求池
        </Link>
        <ErrorBlock message={error || '需求不存在'} onRetry={reload} />
      </div>
    );
  }

  const requirement = data.requirement;
  const changes = data.changes;
  const notes: RequirementNote[] = data.notes ?? [];
  const activeChange = changes.find((item) => item.id === data.activeChangeId) ?? null;
  /** 最近一次变更（不管状态），用来在变更结束后仍展示变更审批留痕 */
  const latestChange = changes[0] ?? null;
  /** 活跃变更正在评审中时，需求详情页用变更 patch 里的新值作为"预览态" */
  const displayed = activeChange && activeChange.patch
    ? { ...requirement, ...activeChange.patch }
    : requirement;
  const isDraft = requirement.status === 'draft';
  const isReviewing = requirement.status === 'reviewing';
  const isApproved = requirement.status === 'approved';
  const isRejected = requirement.status === 'rejected';
  const isConverted = requirement.status === 'converted';
  const isCompleted = requirement.status === 'completed';
  const isWithdrawn = requirement.status === 'withdrawn';
  const isProposer = Boolean(actor && actor.name === requirement.proposer);
  // 有进行中的变更时，需求停在「评审」这一步，直到变更出结论
  const reviewSettled = !isDraft && !isReviewing && !isWithdrawn && !activeChange;
  const mergedWith = data.mergedWith ?? [];

  const nodes = data.reviewNodes;
  const steps = data.reviewFlow;
  /** 当前展示的评审链：活跃变更优先，否则最近一次变更（终态审批留痕），最后 fallback 到需求自己的评审链 */
  const changeToShow = activeChange ?? latestChange;
  const isChangeChain = !!changeToShow;
  const liveNodes = isChangeChain ? changeToShow!.nodes : nodes;
  const liveNotifiers = isChangeChain ? changeToShow!.notifiers : data.notifiers;
  const activeNode = isChangeChain
    ? changeToShow!.nodes.find((node) => node.decision === 'pending') ?? null
    : isReviewing
      ? nodes.find((node) => node.decision === 'pending') ?? null
      : null;
  const decidedCount = liveNodes.filter((node) => node.decision !== 'pending').length;
  const hasAbortedNodes = nodes.some((node) => node.decision === 'aborted');
  // 需求由提出人自己发起顺序评审
  const canStartFlow = isProposer;
  const canReview = can('requirement:review');
  const goCreateProject = () => {
    navigate(`/projects?new=1&requirementId=${requirement.id}`);
  };
  const canDecideActive = Boolean(
    activeNode && canReview && actor && activeNode.reviewers.includes(actor.name)
  );
  // 评审结束（通过/驳回/转项目）后提出人就不能再撤回了
  const canWithdraw = isProposer && can('requirement:create') && isReviewing && !activeChange;
  // 草稿只属于提出人：继续编辑或直接提交评审
  const canEditDraft = isDraft && isProposer && can('requirement:create');

  // ---------- 需求历程：创建 → 评审 → 变更 → 状态流转 → 转项目（备注只在备注区，不进历程） ----------
  const journeyEvents: JourneyEvent[] = [];
  const changeAsc = [...changes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  /** 变更 diff 里保留了原始值，用它还原创建时的初始标题/优先级等；没有留痕时退回当前值 */
  const initialValue = (key: string, fallback: string) => {
    const item = changeAsc.flatMap((change) => change.diff).find((diff) => diff.key === key);
    if (!item) return fallback;
    return item.full ? item.full.from : item.from;
  };
  const statusMeta = REQUIREMENT_STATUS_META[requirement.status];
  /** 水印与页头徽章同源：有进行中变更时按派生展示状态取文案与 tone */
  const watermarkMeta =
    REQUIREMENT_STATUS_META[requirement.displayStatus ?? requirement.status] ?? statusMeta;

  journeyEvents.push({
    key: 'req-create',
    category: '需求创建',
    tone: 'neutral',
    title: `需求创建 · ${requirement.code}`,
    actor: requirement.proposer,
    time: requirement.createdAt,
    statusLabel: '草稿',
    statusTone: 'neutral',
    summary: `来源：${requirement.source || '未填写'} · 分类：${requirement.category}`,
    facts: [
      { label: '初始标题', value: initialValue('title', requirement.title) },
      { label: '来源', value: requirement.source || '未填写' },
      { label: '分类', value: requirement.category || '未填写' },
      { label: '初始优先级', value: initialValue('priority', requirement.priority) },
      { label: '期望完成', value: initialValue('expectedDate', requirement.expectedDate || '待补充') },
      { label: '提出人', value: requirement.proposer },
      { label: '初始背景', value: initialValue('description', requirement.description || '未填写') },
      {
        label: '初始验收标准',
        value: initialValue('acceptanceCriteria', requirement.acceptanceCriteria || '未填写')
      }
    ]
  });

  if (nodes.length) {
    const pendingNode = nodes.find((node) => node.decision === 'pending');
    const allAborted = nodes.every((node) => node.decision === 'aborted' || node.skipped);
    const hasRejected = nodes.some((node) => node.decision === 'rejected');
    const lastDecidedAt =
      nodes
        .map((node) => node.decidedAt)
        .filter((value): value is string => Boolean(value))
        .sort()
        .at(-1) ?? null;
    const reviewStatus = allAborted
      ? { label: '原链已中止', tone: 'neutral' as Tone }
      : hasRejected
        ? { label: '评审驳回', tone: 'danger' as Tone }
        : pendingNode
          ? { label: '评审中', tone: 'info' as Tone }
          : { label: '评审通过', tone: 'success' as Tone };
    journeyEvents.push({
      key: 'req-review',
      category: '需求评审',
      tone: reviewStatus.tone,
      title: `需求评审 · ${nodes.length} 个节点`,
      actor: [...nodes].reverse().find((node) => node.reviewer)?.reviewer ?? '未留痕',
      time: lastDecidedAt ?? nodes[0].createdAt,
      statusLabel: reviewStatus.label,
      statusTone: reviewStatus.tone,
      summary: allAborted
        ? '原评审链被需求变更中止'
        : `已决 ${nodes.filter((node) => node.decision !== 'pending').length}/${nodes.length}${
            pendingNode ? ` · 当前节点 ${pendingNode.roleLabel}` : ''
          }`,
      detail: requirement.reviewNote || undefined,
      nodes: nodes.map((node) => reviewNodeToJourney(node, `rev-${requirement.id}`)),
      notifiers: data.notifiers
    });
  }

  changes.forEach((change) => {
    const changeMeta = CHANGE_STATUS_META[change.status];
    const pendingNode = change.nodes.find((node) => node.decision === 'pending');
    const diffLabels = change.diff.map((item) => item.label);
    const diffTitle = `${diffLabels.slice(0, 2).join('、')}${
      diffLabels.length > 2 ? ` 等 ${diffLabels.length} 项` : ''
    }`;
    journeyEvents.push({
      key: `change-${change.id}`,
      category: '需求变更',
      tone: changeMeta.tone,
      title: `需求变更 · ${change.code}${diffTitle ? ` · ${diffTitle}` : ''}`,
      actor: change.applicant,
      time: change.appliedAt ?? change.finishedAt ?? change.createdAt,
      statusLabel: change.statusLabel,
      statusTone: changeMeta.tone,
      summary: `${change.nodes.length} 个审批节点${
        pendingNode ? ` · 当前节点 ${pendingNode.roleLabel}` : ' · 审批已出结论'
      }`,
      detail: change.reason,
      nodes: change.nodes.map((node) => changeNodeToJourney(node, `chg-${change.id}`)),
      notifiers: change.notifiers,
      extra: (
        <>
          {change.diff.length ? (
            <ul className="change-diff is-compact">
              {change.diff.map((item) => (
                <li key={item.key}>
                  <span>{item.label}</span>
                  <p className="is-from">{item.from}</p>
                  <p className="is-to">{item.to}</p>
                </li>
              ))}
            </ul>
          ) : null}
          {change.project || change.projectChange ? (
            <div className="change-tl-footer">
              <button
                type="button"
                className="change-tl-link"
                onClick={() =>
                  navigate(`/projects/${change.project?.id ?? change.projectId}?tab=journey`)
                }
              >
                <ExternalLink size={11} /> 查看关联项目
                {change.projectChange ? `变更 ${change.projectChange.code}` : ''}
              </button>
            </div>
          ) : null}
        </>
      )
    });
  });

  if (nodes.length) {
    const submittedAt = nodes
      .map((node) => node.createdAt)
      .sort()
      .at(0)!;
    journeyEvents.push({
      key: 'status-reviewing',
      category: '状态流转',
      tone: 'info',
      title: '状态流转 · 草稿 → 评审中',
      actor: requirement.proposer,
      time: submittedAt,
      statusLabel: '评审中',
      statusTone: 'info',
      detail: `${requirement.proposer} 提交评审 · ${nodes.length} 个评审节点`
    });
  }

  if (requirement.reviewedAt && ['approved', 'rejected', 'converted', 'completed'].includes(requirement.status)) {
    const reviewedLabel =
      requirement.status === 'converted' || requirement.status === 'completed' ? '待立项' : statusMeta.label;
    const reviewedTone = requirement.status === 'converted' || requirement.status === 'completed' ? 'success' : statusMeta.tone;
    const overwrittenTime =
      nodes.some((node) => node.decision === 'aborted') || changes.length > 0
        ? ' · 发生变更时 reviewedAt 会被最新一次变更审批时间覆盖，原始评审通过时间未单独留痕'
        : '';
    journeyEvents.push({
      key: 'status-reviewed',
      category: '状态流转',
      tone: reviewedTone,
      title: `状态流转 · 评审中 → ${reviewedLabel}`,
      actor: requirement.reviewer ?? '未留痕',
      time: requirement.reviewedAt,
      statusLabel: reviewedLabel,
      statusTone: reviewedTone,
      detail: `${requirement.reviewNote || `评审结论：${reviewedLabel}`}${overwrittenTime}`
    });
  }

  if (requirement.status === 'withdrawn') {
    journeyEvents.push({
      key: 'status-withdrawn',
      category: '状态流转',
      tone: 'neutral',
      title: '状态流转 · 评审中 → 已撤回',
      actor: requirement.proposer,
      time: requirement.updatedAt,
      statusLabel: '已撤回',
      statusTone: 'neutral',
      detail: '系统未单独留存撤回时间，这里按需求最后更新时间展示。'
    });
  }

  if (requirement.projectId && requirement.projectCode) {
    const convertedAt = requirement.projectCreatedAt ?? requirement.updatedAt;
    journeyEvents.push({
      key: 'req-convert',
      category: '转项目',
      tone: 'info',
      title: `转项目 · ${requirement.projectCode}`,
      actor: '未留痕',
      time: convertedAt,
      statusLabel: '已转项目',
      statusTone: 'info',
      summary: requirement.projectName ? `项目名称：${requirement.projectName}` : undefined,
      detail: requirement.projectCreatedAt
        ? undefined
        : '项目创建时间未留痕，这里按需求最后更新时间排序。',
      extra: (
        <div className="journey-links">
          <Link to={`/projects/${requirement.projectId}`}>
            <FolderKanban size={11} /> 项目 {requirement.projectCode} ·{' '}
            {requirement.projectName ?? '未命名'}
          </Link>
          {mergedWith.length ? (
            <span>
              合并立项：
              {mergedWith.map((item) => (
                <Link key={item.id} to={`/requirements/${item.id}`}>
                  {item.code}
                </Link>
              ))}
            </span>
          ) : null}
        </div>
      )
    });
  }

  // 按事件时间倒序；默认展开由 JourneyList 统一按「最新且有明细」的一条重算
  const journeySorted = [...journeyEvents].sort(
    (a, b) => b.time.localeCompare(a.time) || a.key.localeCompare(b.key)
  );

  // ---------- @提及 补全逻辑 ----------
  /** 从 cursor 往前找 @ 位置，返回 { start, query } 或 null */
  const findMention = (text: string, cursor: number) => {
    let i = cursor - 1;
    while (i >= 0) {
      const ch = text[i];
      if (ch === '@') {
        // 前面不是字符（开头或空白/标点）才算合法触发
        const prev = i - 1 >= 0 ? text[i - 1] : '';
        if (!prev || /[\s，。、!！?？,.:：;；\)）\]】>"'\n]/.test(prev)) {
          return { start: i, query: text.slice(i + 1, cursor) };
        }
        return null;
      }
      if (/[\s，。、!！?？,.:：;；\)）\]】>"'\n]/.test(ch)) return null;
      i--;
    }
    return null;
  };
  const mentionCandidates = mentionPopup
    ? MEMBERS.filter((m) => m.name.includes(mentionPopup.query)).slice(0, 8)
    : [];

  // ---------- 附件处理 ----------
  const pickNoteFiles = async (files: FileList | File[]) => {
    const allowedExt = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'zip'];
    const MAX = 10 * 1024 * 1024;
    const pending = [...files];
    const okList: { name: string; data: string; type?: string; size: number }[] = [];
    for (const f of pending) {
      if (noteAttachments.length + okList.length >= 5) {
        toast('每条备注最多 5 个附件');
        break;
      }
      const ext = f.name.split('.').pop()?.toLowerCase() || '';
      if (!allowedExt.includes(ext)) {
        toast(`不支持的格式 .${ext || '未知'}（仅 ${allowedExt.slice(0, 6).join('/')} 等）`);
        continue;
      }
      if (f.size > MAX) {
        toast(`${f.name} 超过 10MB`);
        continue;
      }
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(f);
      });
      okList.push({ name: f.name, data: dataUrl, type: f.type, size: f.size });
    }
    if (okList.length) {
      setNoteAttachments((prev) => [...prev, ...okList]);
    }
  };

  /** 添加备注 handler */
  const handleAddNote = async () => {
    const content = noteInput.trim();
    if (!content) return;
    if (content.length > 500) {
      toast('备注不能超过 500 字');
      return;
    }
    if (noteAttachments.length > 5) {
      toast('每条备注最多 5 个附件');
      return;
    }
    setNoteBusy(true);
    try {
      await api.addRequirementNote(
        requirement.id,
        content,
        noteAttachments.length ? noteAttachments : undefined
      );
      setNoteInput('');
      setNoteAttachments([]);
      toast('备注已添加');
      reload();
    } catch (e: any) {
      toast(e?.message || '添加备注失败');
    } finally {
      setNoteBusy(false);
    }
  };
  /** 删除备注 handler：统一走 ConfirmDialog，禁用原生 confirm */
  const [deleteNoteId, setDeleteNoteId] = useState<number | null>(null);
  const handleDeleteNote = (noteId: number) => setDeleteNoteId(noteId);
  const submitDeleteNote = async () => {
    if (deleteNoteId === null) return;
    try {
      await api.deleteRequirementNote(deleteNoteId);
      toast('备注已删除');
      setDeleteNoteId(null);
      reload();
    } catch (e: any) {
      toast(e?.message || '删除备注失败');
    }
  };

  /** 打开表单弹窗（草稿编辑/提交评审 或 发起变更） */
  const openForm = (mode: 'draft' | 'change') => {
    setFormMode(mode);
    setFormOpen(true);
  };

  /** 发起需求变更入口：互斥判定以后端 changeGuard 为准，冲突时直接提示原因 */
  const requestChange = () => {
    const guard = requirement?.changeGuard;
    if (guard?.blocked) {
      toast(guard.reason);
      return;
    }
    openForm('change');
  };

  /** 第一步：表单校验通过后存 content，打开链路选择 */
  const handleFormSubmit = async ({ content, reason }: RequirementFormSubmitInput) => {
    setPendingContent(content);
    setPendingReason(reason);
    setFormOpen(false);
    // 决定 flow 弹窗的 mode
    if (formMode === 'change') {
      setFlowMode('change');
    } else if (isDraft) {
      setFlowMode('draft');
    } else {
      setFlowMode('resubmit');
    }
    setFlowModalOpen(true);
  };

  /** 第二步：链路确认后调对应 API */
  const handleFlowConfirm = async (flow: RequirementFlowStartInput) => {
    if (!requirement || !pendingContent) return;
    if (flowMode === 'change') {
      await api.createRequirementChange(requirement.id, {
        reason: pendingReason || '',
        ...(pendingContent as { title?: string; description?: string; priority?: import('../lib/types').Priority; businessValue?: string; acceptanceCriteria?: string; category?: string; expectedDate?: string; docUrl?: string; attachment?: import('../components/RequirementForm').DocState | null; clearDoc?: boolean }),
        chain: flow.chain,
        notifiers: flow.notifiers
      });
    } else if (flowMode === 'draft') {
      await api.submitRequirement(requirement.id, flow);
    } else {
      await api.startRequirementReviewFlow(requirement.id, flow);
    }
    setFlowModalOpen(false);
    setPendingContent(null);
    setPendingReason(undefined);
    reload();
  };

  /** 给评审链路弹窗的需求摘要 */
  const flowBrief: RequirementFlowBrief | null = requirement ? {
    code: requirement.code,
    title: flowMode === 'change' && pendingReason ? '发起变更' : requirement.title,
    description: flowMode === 'change' && pendingReason ? pendingReason : requirement.description,
    category: requirement.category,
    priority: requirement.priority,
    expectedDate: requirement.expectedDate,
    proposer: requirement.proposer || ''
  } : null;
  const flowAllowSkip = flowMode !== 'change';

  const decideChange = changeDecide?.change ?? null;
  const decideChangeNode =
    changeDecide && decideChange
      ? decideChange.nodes.find((node) => node.id === changeDecide.nodeId) ?? null
      : null;

  const chainPreview = (
    <div className="req-review-chain">
      {steps.length ? (
        steps.map((step, index) => (
          <span key={step.key}>
            {index > 0 ? '→ ' : ''}
            {step.label}
          </span>
        ))
      ) : (
        <span>审批流当前没有启用中的节点，请先在系统设置中配置</span>
      )}
    </div>
  );

  /**
   * 步骤条三态的唯一判定：当前阶段 / 已完成 / 未开始。
   * 下方事实区默认展示的阶段也由它推导，确保「当前阶段」与事实区严格同源。
   */
  const stepState = (step: FlowStepKey): '' | 'current' | 'done' => {
    switch (step) {
      case 'propose':
        return isDraft ? 'current' : 'done';
      case 'review':
        return isDraft ? '' : reviewSettled ? 'done' : 'current';
      case 'project':
        return isConverted || isCompleted ? 'done' : isApproved && !activeChange ? 'current' : '';
      case 'delivery':
        return isCompleted ? 'done' : isConverted ? 'current' : '';
    }
  };
  /** 唯一标 current 的一步即当前阶段；全部完成时停在交付完成，评审被驳回/撤回后停在评审 */
  const currentStep: FlowStepKey =
    FLOW_STEP_ORDER.find((step) => stepState(step) === 'current') ?? (isCompleted ? 'delivery' : 'review');
  const activeStep = stepSel ? stepSel.step : currentStep;
  const stepOpen = stepSel ? stepSel.open : true;
  const pickStep = (step: FlowStepKey) => {
    setStepSel({ step, open: activeStep === step ? !stepOpen : true });
  };
  const stepProps = (step: FlowStepKey) => ({
    type: 'button' as const,
    className: ['process-step', 'is-tab', activeStep === step && stepOpen ? 'is-active' : '', stepState(step)]
      .filter(Boolean)
      .join(' '),
    'aria-expanded': activeStep === step && stepOpen,
    'aria-current': step === currentStep ? ('step' as const) : undefined,
    onClick: () => pickStep(step)
  });
  const reviewTip = isWithdrawn
    ? '本次评审已由提出人撤回，修改内容后重新发起才会再次通知评审人。'
    : isRejected
      ? '评审已在某个节点被驳回，本次流转结束，驳回意见见上方节点链路。'
      : null;

  // 标题卡右侧操作列只在有按钮时存在：无按钮时不再保留 120px 空档
  const showHeroActions =
    (isDraft && canEditDraft) || canWithdraw || Boolean(requirement.canChange) || Boolean(requirement.canConvert);

  const submitWithdraw = async () => {
    setWithdrawBusy(true);
    try {
      await api.withdrawRequirement(requirement.id);
      toast('需求已撤回，可稍后重新发起评审');
      setWithdrawOpen(false);
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
    } finally {
      setWithdrawBusy(false);
    }
  };

  return (
    <div className="page">
      <Link to="/requirements" className="back-link">
        <ArrowLeft size={14} /> 返回需求池
      </Link>

      <section className={`detail-hero detail-title-card${showHeroActions ? '' : ' is-rail-less'}`}>
        <div className="detail-hero-main">
          <span className={`title-watermark tone-${watermarkMeta.tone}`} aria-hidden="true">
            {watermarkMeta.label}
          </span>
          <div className="detail-hero-badges">
            <span className="detail-code">{requirement.code}</span>
            <PriorityBadge priority={displayed.priority} />
            <RequirementStatusBadge status={requirement.displayStatus ?? requirement.status} />
            <span className="tag">{displayed.category}</span>
          </div>
          <h1 className="detail-hero-title">{displayed.title}</h1>
          <div className="detail-hero-meta">
            <span className="owner-chip">
              <Avatar name={requirement.proposer} size={23} />
              {requirement.proposer} 提出
            </span>
            <span className="meta-divider" />
            <span>提交于 {formatDate(requirement.createdAt.slice(0, 10), true)}</span>
            <span className="meta-divider" />
            <span>期望 {displayed.expectedDate ? formatDate(displayed.expectedDate, true) : '待补充'}</span>
            <span className="meta-divider" />
            <span>{requirement.source}</span>
            {(requirement.softwareName || requirement.softwareVersion) && (
              <>
                <span className="meta-divider" />
                <span>
                  基础软件：
                  {requirement.softwareName
                    ? <Link to={`/software/${requirement.softwareId}`} className="meta-link">{requirement.softwareName}</Link>
                    : '未指定'}
                  {requirement.softwareVersion && <> · v{requirement.softwareVersion}</>}
                </span>
              </>
            )}
          </div>
          {activeChange && (
            <div className="mt-[10px] inline-flex items-center gap-[5px] rounded-full border border-[var(--warning-200)] bg-[var(--warning-50)] px-[10px] py-[4px] text-[length:var(--text-meta)] leading-[1.5] text-[color:var(--warning-700)] [&>svg]:shrink-0 [&>svg]:text-[color:var(--warning-500)]">
              <CircleDot size={11} />
              变更 <strong>{activeChange.code}</strong> 评审中，以下为变更预览内容
            </div>
          )}
        </div>
        {showHeroActions && (
          <aside className="detail-hero-rail">
            <div className="detail-hero-actions">
              {isDraft && canEditDraft && (
                <button className="btn btn-primary" onClick={() => openForm('draft')}>
                  <Send size={15} />
                  编辑并提交评审
                </button>
              )}
              {canWithdraw && (
                <button className="btn btn-ghost" onClick={() => setWithdrawOpen(true)}>
                  <Undo2 size={15} />
                  撤回需求
                </button>
              )}
              {requirement.canChange && (
                <button className="btn btn-secondary" onClick={requestChange}>
                  <GitCompareArrows size={15} />
                  发起需求变更
                </button>
              )}
              {requirement.canConvert && (
                <button className="btn btn-primary" onClick={goCreateProject}>
                  <CornerDownRight size={15} />
                  转项目
                </button>
              )}
            </div>
          </aside>
        )}
      </section>

      <Tabs
        ariaLabel="需求详情视图"
        items={[
          { key: 'overview', label: '需求概览' },
          {
            key: 'journey',
            label: '需求历程',
            count: journeySorted.length > 0 ? journeySorted.length : undefined,
            badge: changes.some((c) => c.status === 'reviewing') ? (
              <em className="h-[6px] w-[6px] shrink-0 rounded-full bg-[var(--warning-500)]" />
            ) : null
          }
        ]}
        value={activeTab}
        onChange={setActiveTab}
      />

      <div className="req-detail-grid">
        <div className="req-detail-main">
          {/* ===== Tab 1: 需求概览 ===== */}
          {activeTab === 'overview' && (
            <>
          <section className="panel requirement-paper">
            <div className="panel-header detail-section-head detail-card-head req-content-head">
              <div className="detail-card-head-row">
                <DetailKicker text="REQUIREMENT CONTENT" />
              </div>
              <div className="detail-card-head-copy">
                <h2 className="panel-title">需求内容</h2>
                <p>需求背景、价值、验收标准与提交材料</p>
              </div>
            </div>
            <div className="paper-section">
              <span className="paper-kicker">
                <b>01</b>
                <i>/</i>需求背景
              </span>
              <p
                className={
                  displayed.description
                    ? 'whitespace-pre-line text-[12px] leading-[1.8] text-[color:var(--ink-700)] max-[761px]:leading-[1.7]'
                    : 'not-italic text-[11.5px] leading-[1.7] text-[color:var(--ink-500)]'
                }
              >
                {displayed.description || '暂未填写需求背景'}
              </p>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>02</b>
                <i>/</i>业务价值
              </span>
              <p
                className={
                  displayed.businessValue
                    ? 'whitespace-pre-line text-[12px] leading-[1.8] text-[color:var(--ink-700)] max-[761px]:leading-[1.7]'
                    : 'not-italic text-[11.5px] leading-[1.7] text-[color:var(--ink-500)]'
                }
              >
                {displayed.businessValue || '暂未填写业务价值'}
              </p>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>03</b>
                <i>/</i>验收标准
              </span>
              <CriteriaList value={displayed.acceptanceCriteria} />
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>04</b>
                <i>/</i>需求文档
              </span>
              {displayed.docStored ? (
                <a
                  className="inline-flex max-w-full items-center gap-[9px] rounded-[10px] border border-[var(--accent-200)] bg-[var(--surface-soft)] px-[14px] py-[11px] !text-[color:var(--accent-700)] text-[11.5px] no-underline transition-[border-color,background] hover:border-[var(--accent-500)] hover:bg-[var(--surface)]"
                  href={requirementDocUrl(displayed.docStored)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <FileText size={14} />
                  <strong className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-semibold text-[color:var(--ink-900)]">
                    {displayed.docName}
                  </strong>
                  <em className="not-italic text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                    {formatDocSize(displayed.docSize)}
                  </em>
                  <Download size={13} />
                </a>
              ) : displayed.docUrl ? (
                <a
                  className="inline-flex max-w-full items-center gap-[9px] rounded-[10px] border border-[var(--accent-200)] bg-[var(--surface-soft)] px-[14px] py-[11px] !text-[color:var(--accent-700)] text-[11.5px] no-underline transition-[border-color,background] hover:border-[var(--accent-500)] hover:bg-[var(--surface)]"
                  href={displayed.docUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={14} />
                  <strong className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-semibold text-[color:var(--ink-900)]">
                    {docLinkLabel(displayed.docUrl)}
                  </strong>
                  <em className="not-italic text-[length:var(--text-meta)] text-[color:var(--ink-400)]">在线文档</em>
                </a>
              ) : (
                <p className="not-italic text-[11.5px] leading-[1.7] text-[color:var(--ink-500)]">
                  未上传需求文档，可直接在描述中说明
                </p>
              )}
            </div>

            {requirement.projectId && (
              <div className="paper-section">
                <span className="paper-kicker">
                  <b>05</b>
                  <i>/</i>关联项目
                </span>
                <Link
                  className="resource-row hover-card"
                  to={`/projects/${requirement.projectId}`}
                  title={`${requirement.projectCode || '—'} · ${requirement.projectName || '未命名项目'}`}
                >
                  <span className="resource-row-icon" aria-hidden="true">
                    <FolderKanban size={14} />
                  </span>
                  <span className="resource-row-copy">
                    <strong className="resource-row-title">
                      {requirement.projectName || '未命名项目'}
                    </strong>
                    <em className="resource-row-meta">{requirement.projectCode || '—'}</em>
                  </span>
                  <span className="resource-row-tail">
                    {requirement.projectStatus && (
                      <Badge tone={PROJECT_STATUS_META[requirement.projectStatus].tone}>
                        {PROJECT_STATUS_META[requirement.projectStatus].label}
                      </Badge>
                    )}
                    {requirement.projectOwner && (
                      <span className="resource-row-owner">
                        <Avatar name={requirement.projectOwner} size={18} />
                        <span className="resource-row-owner-name">{requirement.projectOwner}</span>
                      </span>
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
                <p>需求当前所处阶段与评审进度</p>
              </div>
            </div>
            <div className="req-process-steps">
              <button {...stepProps('propose')}>
                <span className="process-dot">{isDraft ? '1' : <Check size={12} />}</span>
                <div>
                  <strong>{isDraft ? '需求草稿' : '需求提出'}</strong>
                  <span>
                    {isDraft
                      ? `暂存于 ${formatDateTime(requirement.updatedAt)}`
                      : formatDateTime(requirement.createdAt)}
                  </span>
                </div>
              </button>
              <div
                className={`mx-[6px] mt-[11.5px] h-px self-start @max-[520px]:mx-0 @max-[520px]:my-[3px] @max-[520px]:ml-[9px] @max-[520px]:h-[16px] @max-[520px]:w-px ${!isDraft ? 'bg-[var(--accent-200)]' : 'bg-[var(--line-strong)]'}`}
              />
              <button {...stepProps('review')}>
                <span className="process-dot">
                  {isDraft ? (
                    '2'
                  ) : activeChange ? (
                    <GitCompareArrows size={13} />
                  ) : reviewSettled ? (
                    <Check size={12} />
                  ) : isWithdrawn ? (
                    <Undo2 size={12} />
                  ) : (
                    <CircleDot size={13} />
                  )}
                </span>
                <div>
                  <strong>
                    {isChangeChain
                      ? activeChange
                        ? '变更评审'
                        : `变更评审 (${changeToShow!.statusLabel})`
                      : '需求评审'}
                  </strong>
                  <span>
                    {isDraft
                      ? '提交评审后进入顺序评审'
                      : activeChange
                        ? `变更评审中 · ${decidedCount}/${liveNodes.length} 节点`
                        : isChangeChain
                          ? `${changeToShow!.statusLabel} · ${decidedCount}/${liveNodes.length} 节点`
                          : isReviewing
                            ? `顺序评审中 · ${decidedCount}/${nodes.length} 节点`
                            : isWithdrawn
                              ? '提出人已撤回，待重新发起评审'
                              : requirement.reviewedAt
                                ? `${requirement.reviewer} · ${formatDate(requirement.reviewedAt.slice(0, 10))}`
                                : '等待业务评审'}
                  </span>
                </div>
              </button>
              <div
                className={`mx-[6px] mt-[11.5px] h-px self-start @max-[520px]:mx-0 @max-[520px]:my-[3px] @max-[520px]:ml-[9px] @max-[520px]:h-[16px] @max-[520px]:w-px ${reviewSettled && !isWithdrawn ? 'bg-[var(--accent-200)]' : 'bg-[var(--line-strong)]'}`}
              />
              <button {...stepProps('project')}>
                <span className="process-dot">
                  {isConverted || isCompleted ? (
                    <Check size={12} />
                  ) : isApproved && !activeChange ? (
                    <FolderKanban size={12} />
                  ) : (
                    '3'
                  )}
                </span>
                <div>
                  <strong>项目立项</strong>
                  <span>
                    {requirement.projectName
                      ? requirement.projectName
                      : isApproved
                        ? activeChange
                          ? `「${activeChange.code}」评审结束后可立项`
                          : '等待创建项目'
                        : '尚未进入'}
                  </span>
                </div>
              </button>
              <div
                className={`mx-[6px] mt-[11.5px] h-px self-start @max-[520px]:mx-0 @max-[520px]:my-[3px] @max-[520px]:ml-[9px] @max-[520px]:h-[16px] @max-[520px]:w-px ${isCompleted ? 'bg-[var(--accent-200)]' : 'bg-[var(--line-strong)]'}`}
              />
              <button {...stepProps('delivery')}>
                <span className="process-dot">
                  {isCompleted ? <Check size={12} /> : isConverted ? <BadgeCheck size={13} /> : '4'}
                </span>
                <div>
                  <strong>交付完成</strong>
                  <span>
                    {isCompleted
                      ? '关联项目已交付，需求关闭'
                      : isConverted
                        ? `${requirement.projectCode || '项目'} 交付推进中`
                        : '尚未进入'}
                  </span>
                </div>
              </button>
            </div>
            {stepOpen && (
              <div className="req-process-body">
                {activeStep === 'propose' && (
                  <div className={`${STAGE_GRID} mt-0`}>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>提出人</span>
                      <strong className={STAGE_OWNER}>
                        <Avatar name={requirement.proposer} size={19} />
                        {requirement.proposer}
                        <i className={STAGE_ROLE}>{roleOf(requirement.proposer)}</i>
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>{isDraft ? '暂存时间' : '提出时间'}</span>
                      <strong className={STAGE_FACT}>
                        {formatDateTime(isDraft ? requirement.updatedAt : requirement.createdAt)}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>期望完成</span>
                      <strong className={STAGE_FACT}>
                        {displayed.expectedDate ? formatDate(displayed.expectedDate, true) : '待补充'}
                      </strong>
                    </div>
                    <div className={STAGE_CELL}>
                      <span className={STAGE_LABEL}>需求文档</span>
                      <strong className={STAGE_FACT}>
                        {displayed.docName || (displayed.docUrl ? docLinkLabel(displayed.docUrl) : '未上传')}
                      </strong>
                    </div>
                  </div>
                )}

                {activeStep === 'review' &&
                  (liveNodes.length ? (
                    <>
                      {isChangeChain ? (
                        <div className="mb-[12px] grid gap-[8px]">
                          <div className="flex flex-wrap items-center gap-[7px] text-[color:var(--ink-500)]">
                            <GitCompareArrows size={13} />
                            <span className="requirement-code">{changeToShow!.code}</span>
                            <Badge tone={CHANGE_STATUS_META[changeToShow!.status].tone} dot>
                              {changeToShow!.statusLabel}
                            </Badge>
                            <span className="change-tl-who">
                              <Avatar name={changeToShow!.applicant} size={16} /> {changeToShow!.applicant} 发起
                            </span>
                          </div>
                          <p className="m-0 text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]">
                            {activeChange
                              ? `本次评审内容共 ${changeToShow!.diff.length} 项 · 按节点顺序审批，最后一个节点通过后新内容才写回需求`
                              : `本次评审内容共 ${changeToShow!.diff.length} 项 · ${changeToShow!.statusLabel}，以下为节点审批留痕`}
                          </p>
                          {changeToShow!.diff.length ? (
                            <ul className="change-diff is-compact req-review-diff">
                              {changeToShow!.diff.map((item) => (
                                <li key={item.key}>
                                  <span>{item.label}</span>
                                  <p className="is-from !block !overflow-visible !whitespace-pre-wrap text-[color:var(--ink-400)] [-webkit-line-clamp:unset] [overflow-wrap:anywhere]">{item.full ? item.full.from || '未设置' : item.from || '未设置'}</p>
                                  <p className="is-to !block !overflow-visible !whitespace-pre-wrap text-[color:var(--ink-800)] [-webkit-line-clamp:unset] [overflow-wrap:anywhere]">{item.full ? item.full.to || '未设置' : item.to || '未设置'}</p>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="change-diff-empty">本次变更未留字段差异</p>
                          )}
                        </div>
                      ) : (
                        <p className="mb-[11px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]">
                          按审批流定义的节点顺序提交结论，任意节点驳回即结束流程
                        </p>
                      )}
                      <RequirementReviewTimeline
                        nodes={liveNodes}
                        steps={steps}
                        notifiers={liveNotifiers}
                        review={data.stage.review}
                        isProposer={isProposer}
                        proposer={requirement.proposer}
                        onRemind={() => setRemindOpen(true)}
                        onDecide={
                          activeChange
                            ? (node) => setChangeDecide({ change: activeChange, nodeId: node.id })
                            : !isChangeChain && isReviewing
                              ? (node) => setDecideNode(node as RequirementReviewNode)
                              : undefined
                        }
                      />
                      {reviewTip && (
                        <p className="mt-[11px] border-x-0 border-b-0 border-t border-dashed border-[var(--line)] pt-[10px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-400)]">
                          {reviewTip}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className={STAGE_IDLE}>
                      <ClipboardList size={13} className={STAGE_IDLE_ICON} />
                      {isDraft
                        ? '这条需求还是草稿，没有提交评审，暂时没有评审留痕。'
                        : requirement.reviewer
                          ? `顺序评审上线前由 ${requirement.reviewer} 单人评审${
                              requirement.reviewedAt ? ` · ${formatDateTime(requirement.reviewedAt)}` : ''
                            }，结论已记录在右侧评审结论里。`
                          : '这条需求还没有评审留痕。'}
                    </p>
                  ))}

                {(activeStep === 'project' || activeStep === 'delivery') && (
                  <RequirementStagePanel
                    stage={data.stage}
                    requirement={requirement}
                    step={activeStep}
                  />
                )}
              </div>
            )}
          </section>

          {/* ===== 需求备注：概览内的协作输入区；时间轴留痕见「需求历程」 ===== */}
          <section className="panel mt-0 p-[24px_26px] max-[761px]:p-[18px_19px] max-[561px]:p-[16px]">
            <div className="detail-section-head mb-[16px] flex items-start !gap-[8px]">
              <div>
                <DetailKicker text="REVIEW NOTES" />
                <h2>需求备注</h2>
              </div>
              <span className="mt-[3px] flex-none text-[length:var(--text-meta)] text-[color:var(--ink-400)]">{notes.length} 条</span>
            </div>

            {can('requirement:create') && (
              <div className="relative mb-[12px] border-b border-[var(--line-soft)] pb-[12px]">
                <textarea
                  className="resize-y !rounded-[6px] px-[10px] py-[8px] leading-[1.5]"
                  value={noteInput}
                  onChange={(e) => setNoteInput(e.target.value.slice(0, 500))}
                  onKeyDown={(e) => {
                    if (!mentionPopup || mentionCandidates.length === 0) return;
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setMentionPopup({ ...mentionPopup, index: Math.min(mentionPopup.index + 1, mentionCandidates.length - 1) });
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setMentionPopup({ ...mentionPopup, index: Math.max(mentionPopup.index - 1, 0) });
                    } else if (e.key === 'Enter' || e.key === 'Tab') {
                      e.preventDefault();
                      const picked = mentionCandidates[mentionPopup.index];
                      const newText =
                        noteInput.slice(0, mentionPopup.start) +
                        `@${picked.name} ` +
                        noteInput.slice((mentionPopup?.start ?? 0) + (mentionPopup?.query.length ?? 0) + 1);
                      setNoteInput(newText.slice(0, 500));
                      setMentionPopup(null);
                    } else if (e.key === 'Escape') {
                      setMentionPopup(null);
                    }
                  }}
                  onClick={(e) => {
                    const cursor = (e.target as HTMLTextAreaElement).selectionStart;
                    const m = findMention(noteInput, cursor);
                    if (m) {
                      setMentionPopup({ start: m.start, query: m.query, open: true, index: 0 });
                    } else if (mentionPopup) {
                      setMentionPopup(null);
                    }
                  }}
                  onKeyUp={(e) => {
                    const cursor = (e.target as HTMLTextAreaElement).selectionStart;
                    const m = findMention(noteInput, cursor);
                    if (m) {
                      if (!mentionPopup || mentionPopup.start !== m.start || mentionPopup.query !== m.query) {
                        setMentionPopup({ start: m.start, query: m.query, open: true, index: 0 });
                      }
                    } else if (mentionPopup) {
                      setMentionPopup(null);
                    }
                  }}
                  placeholder="添加一条备注，输入 @ 可提及成员（最多 500 字）..."
                  rows={2}
                  disabled={noteBusy}
                />
                {mentionPopup && mentionCandidates.length > 0 && (
                  <div className="absolute z-20 max-h-[200px] min-w-[140px] max-w-[200px] overflow-y-auto rounded-[6px] border border-[var(--line)] bg-[var(--surface)] p-[3px] shadow-[var(--shadow-card)]">
                    {mentionCandidates.map((c, idx) => (
                      <button
                        key={c.name}
                        type="button"
                        className={`flex w-full cursor-pointer items-center gap-[6px] rounded-[4px] border-0 px-[8px] py-[5px] text-left text-[12px] text-[color:var(--ink-800)] ${idx === mentionPopup.index ? 'bg-[color-mix(in_srgb,var(--accent-500)_12%,var(--surface-soft))]' : 'bg-transparent hover:bg-[color-mix(in_srgb,var(--accent-500)_12%,var(--surface-soft))]'}`}
                        onMouseEnter={() => setMentionPopup({ ...mentionPopup, index: idx })}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          const picked = c;
                          const newText =
                            noteInput.slice(0, mentionPopup.start) +
                            `@${picked.name} ` +
                            noteInput.slice(mentionPopup.start + mentionPopup.query.length + 1);
                          setNoteInput(newText.slice(0, 500));
                          setMentionPopup(null);
                        }}
                      >
                        <Avatar name={c.name} size={12} />
                        <span>{c.name}</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* 已选附件预览 */}
                {noteAttachments.length > 0 && (
                  <div className="mt-[4px] flex flex-wrap gap-[6px] pb-[2px]">
                    {noteAttachments.map((a, i) => (
                      <div key={i} className="relative flex items-center gap-[4px] rounded-[4px] border border-[var(--line-soft)] bg-[var(--surface-soft)] py-[3px] pl-[3px] pr-[5px] text-[11px]">
                        {a.data.startsWith('data:image/') ? (
                          <img src={a.data} alt={a.name} className="h-[28px] w-[28px] rounded-[3px] object-cover" />
                        ) : (
                          <FileText size={18} className="text-[color:var(--ink-400)]" />
                        )}
                        <span className="max-w-[70px] overflow-hidden text-ellipsis whitespace-nowrap text-[color:var(--ink-700)]" title={a.name}>
                          {a.name.length > 12 ? a.name.slice(0, 10) + '…' : a.name}
                        </span>
                        <button
                          type="button"
                          className="inline-flex h-[16px] w-[16px] items-center justify-center rounded-[3px] border-0 bg-transparent text-[color:var(--ink-300)] hover:bg-[var(--danger-soft)] hover:text-[color:var(--danger)]"
                          onClick={() => setNoteAttachments((prev) => prev.filter((_, j) => j !== i))}
                          title="移除"
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-[6px] flex items-center justify-between gap-[6px] max-[561px]:flex-wrap">
                  <div className="flex items-center">
                    <label className="inline-flex cursor-pointer items-center gap-[3px] rounded-[4px] px-[7px] py-[3px] text-[11px] text-[color:var(--ink-500)] transition-[background-color,color] hover:bg-[var(--surface-soft)] hover:text-[color:var(--ink-700)]" title="添加附件（最多 5 个，单个 10MB）">
                      <ImagePlus size={13} />
                      <Plus size={11} />
                      <input
                        type="file"
                        multiple
                        accept=".jpg,.jpeg,.png,.gif,.webp,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip"
                        hidden
                        onChange={(e) => {
                          if (e.target.files) pickNoteFiles(e.target.files);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                  <span className={`select-none text-[length:var(--text-meta)] ${noteInput.length >= 450 ? 'text-[color:var(--warning)]' : 'text-[color:var(--ink-400)]'}`}>
                    {noteInput.length}/500
                    {noteAttachments.length > 0 && ` · ${noteAttachments.length} 个附件`}
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleAddNote}
                    disabled={noteBusy || !noteInput.trim()}
                  >
                    {noteBusy ? '提交中...' : '添加备注'}
                  </button>
                </div>
              </div>
            )}

            {!notes.length && (
              <p className="mx-0 mt-[6px] px-[2px] text-[11.5px] leading-[1.5] text-[color:var(--ink-400)]">还没有备注，上面添加一条试试～</p>
            )}

            {notes.length > 0 && (
              <div className="flex flex-col">
            {notes.map((note) => (
              <NoteCardWithReplies
                key={note.id}
                note={note}
                reqId={requirement.id}
                toast={toast}
                open={openNoteId === note.id}
                onToggle={() => setOpenNoteId((prev) => (prev === note.id ? null : note.id))}
                draft={replyDrafts[note.id] ?? ''}
                onDraft={(value) =>
                  setReplyDrafts((prev) => ({ ...prev, [note.id]: value }))
                }
              />
            ))}
              </div>
            )}
          </section>

          <TraceLinksPanel
            type="requirement"
            id={requirement.id}
            types="project,issue,version,approval"
          />
            </>
          )}

          {/* ===== Tab 2: 需求历程 ===== */}
          {activeTab === 'journey' && (
            <section className="panel journey-panel">
              <div className="panel-header detail-section-head">
                <div>
                  <DetailKicker text="REQUIREMENT JOURNEY" />
                  <h2 className="panel-title">需求历程</h2>
                  <p>从创建、评审、变更、状态流转到转项目的全生命周期留痕</p>
                </div>
                <Badge tone="neutral">{journeySorted.length} 条</Badge>
              </div>
              <JourneyList
                events={journeySorted}
                emptyDescription="需求创建、评审、变更与转项目形成留痕后会显示在这里。"
              />
            </section>
          )}
        </div>
      </div>

      <RequirementForm
        open={formOpen}
        onClose={() => setFormOpen(false)}
        mode={formMode}
        requirement={requirement}
        onSubmit={handleFormSubmit}
      />

      <RequirementFlowModal
        open={flowModalOpen}
        onClose={() => { setFlowModalOpen(false); setPendingContent(null); setPendingReason(undefined); }}
        mode={flowMode}
        steps={flowSteps}
        notifierOptions={MEMBERS}
        brief={flowBrief}
        allowSkip={flowAllowSkip}
        resetKey={`${flowModalOpen ? 'open' : 'closed'}-${flowMode}`}
        onConfirm={handleFlowConfirm}
      />

      <RequirementDecisionModal
        open={decideNode !== null}
        onClose={() => setDecideNode(null)}
        requirement={requirement}
        node={decideNode}
        steps={steps}
        onDecided={reload}
      />

      <RequirementRemindModal
        open={remindOpen}
        onClose={() => setRemindOpen(false)}
        requirement={requirement}
        review={data.stage.review}
        onDone={reload}
      />

      <ConfirmDialog
        open={withdrawOpen}
        onClose={() => setWithdrawOpen(false)}
        onConfirm={submitWithdraw}
        loading={withdrawBusy}
        title="撤回需求"
        confirmText="确认撤回"
        description={`撤回后「${requirement.code}」不再推进评审，已提交的结论仍会留痕；重新发起评审时未走完的节点将作废。`}
      />

      <ConfirmDialog
        open={deleteNoteId !== null}
        onClose={() => setDeleteNoteId(null)}
        onConfirm={submitDeleteNote}
        title="删除需求备注"
        confirmText="删除备注"
        description="确定删除这条备注？附件文件将一并删除，且不可恢复。"
      />

      <RequirementChangeDecisionModal
        open={Boolean(changeDecide)}
        onClose={() => setChangeDecide(null)}
        requirement={requirement}
        change={decideChange}
        node={decideChangeNode}
        steps={steps}
        onDecided={reload}
      />
    </div>
  );
}
