import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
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
  FileText,
  FolderKanban,
  GitCompareArrows,
  GitMerge,
  Pencil,
  RotateCcw,
  Route,
  Send,
  Undo2,
  UserRound,
  XCircle
} from 'lucide-react';
import { api, requirementDocUrl } from '../lib/api';
import type { RequirementFlowStartInput } from '../lib/api';
import { MEMBERS, roleOf } from '../lib/constants';
import { formatDate, formatDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import RequirementChangeDecisionModal from '../components/RequirementChangeDecisionModal';
import RequirementForm, { type RequirementFormSubmitInput } from '../components/RequirementForm';
import RequirementFlowModal, { type RequirementFlowMode } from '../components/RequirementFlowModal';
import type { RequirementFlowBrief } from '../components/RequirementFlowConfig';
import RequirementChangeRecords from '../components/RequirementChangeRecords';
import RequirementDecisionModal from '../components/RequirementDecisionModal';
import RequirementReviewTimeline from '../components/RequirementReviewTimeline';
import RequirementRemindModal from '../components/RequirementRemindModal';
import RequirementStagePanel from '../components/RequirementStagePanel';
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
import type { RequirementChange, RequirementReviewNode, RequirementStageKey, RequirementFlowStep } from '../lib/types';
import './requirement-detail.css';

function CriteriaList({ value }: { value: string }) {
  if (!value.trim()) return <p className="detail-empty">暂未填写验收标准</p>;
  const lines = value
    .split('\n')
    .map((line) => line.replace(/^\d+[.、)]\s*/, '').trim())
    .filter(Boolean);
  if (lines.length <= 1) return <p className="detail-text pre-line">{value}</p>;
  return (
    <ol className="criteria-list">
      {lines.map((line, index) => (
        <li key={`${line}-${index}`}>
          <span>{index + 1}</span>
          <p>{line}</p>
        </li>
      ))}
    </ol>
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

const STAGE_TO_STEP: Record<RequirementStageKey, FlowStepKey> = {
  draft: 'propose',
  review: 'review',
  project: 'project',
  delivery: 'delivery'
};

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
  const activeChange = changes.find((item) => item.id === data.activeChangeId) ?? null;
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
  /** 当前生效的评审链：有变更就是变更链，否则是需求自己的评审链 */
  const liveNodes = activeChange ? activeChange.nodes : nodes;
  const liveNotifiers = activeChange ? activeChange.notifiers : data.notifiers;
  const activeNode = activeChange
    ? activeChange.nodes.find((node) => node.decision === 'pending') ?? null
    : isReviewing
      ? nodes.find((node) => node.decision === 'pending') ?? null
      : null;
  const decidedCount = liveNodes.filter((node) => node.decision !== 'pending').length;
  const hasAbortedNodes = nodes.some((node) => node.decision === 'aborted');
  // 需求由提出人自己发起顺序评审
  const canStartFlow = isProposer;
  const canReview = can('requirement:review');
  const goCreateProject = () => {
    navigate(`/projects/new?requirementId=${requirement.id}`);
  };
  const canDecideActive = Boolean(
    activeNode && canReview && actor && activeNode.reviewers.includes(actor.name)
  );
  // 评审结束（通过/驳回/转项目）后提出人就不能再撤回了
  const canWithdraw = isProposer && can('requirement:create') && isReviewing && !activeChange;
  // 草稿只属于提出人：继续编辑或直接提交评审
  const canEditDraft = isDraft && isProposer && can('requirement:create');

  /** 打开表单弹窗（草稿编辑/提交评审 或 发起变更） */
  const openForm = (mode: 'draft' | 'change') => {
    setFormMode(mode);
    setFormOpen(true);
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

  /** 四个步骤都可点击，下方只展示当前选中步骤的状态信息，默认跟着需求所处阶段走 */
  const currentStep = STAGE_TO_STEP[data.stage.key];
  const activeStep = stepSel ? stepSel.step : currentStep;
  const stepOpen = stepSel ? stepSel.open : true;
  const pickStep = (step: FlowStepKey) => {
    setStepSel({ step, open: activeStep === step ? !stepOpen : true });
  };
  const stepProps = (step: FlowStepKey, stateClass: string) => ({
    type: 'button' as const,
    className: ['process-step', 'is-tab', activeStep === step && stepOpen ? 'is-active' : '', stateClass]
      .filter(Boolean)
      .join(' '),
    'aria-expanded': activeStep === step && stepOpen,
    onClick: () => pickStep(step)
  });
  const reviewTip = isWithdrawn
    ? '本次评审已由提出人撤回，修改内容后重新发起才会再次通知评审人。'
    : isRejected
      ? '评审已在某个节点被驳回，本次流转结束，驳回意见见上方节点链路。'
      : null;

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
    <div className="page requirement-detail-page">
      <Link to="/requirements" className="back-link">
        <ArrowLeft size={14} /> 返回需求池
      </Link>

      <header className="req-detail-header">
        <div className="req-detail-heading">
          <div className="req-detail-tags">
            <span className="requirement-code">{requirement.code}</span>
            <PriorityBadge priority={displayed.priority} />
            <RequirementStatusBadge status={requirement.displayStatus ?? requirement.status} />
            <span className="tag">{displayed.category}</span>
          </div>
          <h1>{displayed.title}</h1>
          {activeChange && (
            <div className="req-detail-change-preview-hint">
              <CircleDot size={11} />
              变更 <strong>{activeChange.code}</strong> 评审中，以下为变更预览内容
            </div>
          )}
          <div className="req-detail-meta">
            <span className="owner-chip">
              <Avatar name={requirement.proposer} size={23} />
              {requirement.proposer} 提出
            </span>
            <span className="meta-divider" />
            <span>{requirement.source}</span>
            <span className="meta-divider" />
            <span>提交于 {formatDate(requirement.createdAt.slice(0, 10), true)}</span>
          </div>
        </div>
        <div className="req-detail-actions">
          {isDraft && canEditDraft && (
            <>
              <button className="btn btn-primary" onClick={() => openForm('draft')}>
                <Send size={15} />
                编辑并提交评审
              </button>
            </>
          )}
          {canWithdraw && (
            <button className="btn btn-ghost" onClick={() => setWithdrawOpen(true)}>
              <Undo2 size={15} />
              撤回需求
            </button>
          )}
          {requirement.canChange && (
            <button className="btn btn-secondary" onClick={() => openForm('change')}>
              <GitCompareArrows size={15} />
              发起需求变更
            </button>
          )}
          {requirement.projectId && (
            <button className="btn btn-secondary" onClick={() => navigate(`/projects/${requirement.projectId}`)}>
              <FolderKanban size={15} />
              查看关联项目
            </button>
          )}
          {requirement.canConvert && (
            <button className="btn btn-primary" onClick={goCreateProject}>
              <CornerDownRight size={15} />
              审核通过并关联项目
            </button>
          )}
        </div>
      </header>

      <div className="req-detail-grid">
        <div className="req-detail-main">
          <section className="panel requirement-paper">
            <div className="paper-section">
              <span className="paper-kicker">01 / 需求背景</span>
              <h2>业务场景与问题</h2>
              <p className={displayed.description ? 'detail-text' : 'detail-empty'}>
                {displayed.description || '暂未填写需求背景'}
              </p>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">02 / 业务价值</span>
              <h2>解决后带来的改变</h2>
              <p className={displayed.businessValue ? 'detail-text' : 'detail-empty'}>
                {displayed.businessValue || '暂未填写业务价值'}
              </p>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">03 / 验收标准</span>
              <h2>完成交付的判断依据</h2>
              <CriteriaList value={displayed.acceptanceCriteria} />
            </div>

            <div className="paper-section">
              <span className="paper-kicker">04 / 需求文档</span>
              <h2>提出人随需求提交的材料</h2>
              {displayed.docStored ? (
                <a
                  className="req-doc-link"
                  href={requirementDocUrl(displayed.docStored)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <FileText size={14} />
                  <strong>{displayed.docName}</strong>
                  <em>{formatDocSize(displayed.docSize)}</em>
                  <Download size={13} />
                </a>
              ) : displayed.docUrl ? (
                <a className="req-doc-link" href={displayed.docUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={14} />
                  <strong>{docLinkLabel(displayed.docUrl)}</strong>
                  <em>在线文档</em>
                </a>
              ) : (
                <p className="detail-empty">未上传需求文档，可直接在描述中说明</p>
              )}
            </div>
          </section>

          <section className="req-process panel">
            <div className="req-process-head">
              <div>
                <h2>需求流转</h2>
                <p>从需求提出到项目交付的完整链路</p>
              </div>
              {isConverted && (
                <Badge tone="success">
                  <Check size={11} /> 已完成立项
                </Badge>
              )}
              {isCompleted && (
                <Badge tone="success">
                  <BadgeCheck size={11} /> 需求已完成
                </Badge>
              )}
              {isWithdrawn && (
                <Badge tone="neutral">
                  <Undo2 size={11} /> 已撤回
                </Badge>
              )}
            </div>
            <div className="req-process-steps">
              <button {...stepProps('propose', isDraft ? 'current' : 'done')}>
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
              <div className={`process-connector ${!isDraft ? 'done' : ''}`} />
              <button {...stepProps('review', isDraft ? '' : activeChange || !reviewSettled ? 'current' : 'done')}>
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
                  <strong>{activeChange ? '变更评审' : '需求评审'}</strong>
                  <span>
                    {isDraft
                      ? '提交评审后进入顺序评审'
                      : activeChange
                        ? `变更评审中 · ${decidedCount}/${liveNodes.length} 节点`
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
              <div className={`process-connector ${reviewSettled && !isWithdrawn ? 'done' : ''}`} />
              <button
                {...stepProps(
                  'project',
                  isConverted || isCompleted ? 'done' : isApproved && !activeChange ? 'current' : ''
                )}
              >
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
              <div className={`process-connector ${isCompleted ? 'done' : ''}`} />
              <button {...stepProps('delivery', isCompleted ? 'done' : isConverted ? 'current' : '')}>
                <span className="process-dot">
                  {isCompleted ? <Check size={12} /> : isConverted ? <BadgeCheck size={12} /> : '4'}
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
                  <div className="req-stage-grid">
                    <div>
                      <span className="req-stage-label">提出人</span>
                      <strong className="req-stage-owner">
                        <Avatar name={requirement.proposer} size={19} />
                        {requirement.proposer}
                        <i>{roleOf(requirement.proposer)}</i>
                      </strong>
                    </div>
                    <div>
                      <span className="req-stage-label">{isDraft ? '暂存时间' : '提出时间'}</span>
                      <strong>{formatDateTime(isDraft ? requirement.updatedAt : requirement.createdAt)}</strong>
                    </div>
                    <div>
                      <span className="req-stage-label">期望完成</span>
                      <strong>
                        {displayed.expectedDate ? formatDate(displayed.expectedDate, true) : '待补充'}
                      </strong>
                    </div>
                    <div>
                      <span className="req-stage-label">需求文档</span>
                      <strong>
                        {displayed.docName || (displayed.docUrl ? docLinkLabel(displayed.docUrl) : '未上传')}
                      </strong>
                    </div>
                  </div>
                )}

                {activeStep === 'review' &&
                  (liveNodes.length ? (
                    <>
                      <p className={`req-process-review-note ${activeChange ? 'is-change' : ''}`}>
                        {activeChange ? (
                          <>
                            <GitCompareArrows size={13} />
                            <span>
                              {activeChange.code} 由 {activeChange.applicant} 发起：{activeChange.summary}。
                              变更按节点顺序评审，最后一个节点通过后新内容才写回需求；需求原有的评审链已中止，
                              变更被驳回或撤回时从断点继续。
                            </span>
                          </>
                        ) : (
                          '按审批流定义的节点顺序提交结论，任意节点驳回即结束流程'
                        )}
                      </p>
                      <RequirementReviewTimeline
                        nodes={liveNodes}
                        steps={steps}
                        notifiers={liveNotifiers}
                        review={data.stage.review}
                        isProposer={isProposer}
                        proposer={requirement.proposer}
                        onRemind={() => setRemindOpen(true)}
                        onDecide={(node) =>
                          activeChange
                            ? setChangeDecide({ change: activeChange, nodeId: node.id })
                            : setDecideNode(node as RequirementReviewNode)
                        }
                      />
                      {reviewTip && <p className="req-process-review-tip">{reviewTip}</p>}
                    </>
                  ) : (
                    <p className="req-stage-idle">
                      <ClipboardList size={13} />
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

          <RequirementChangeRecords
            changes={changes}
            activeChangeId={data.activeChangeId}
            blockReason={requirement.changeBlockReason || ''}
          />
        </div>

        <aside className="req-detail-side">
          <section className="panel review-card">
            <div className="review-card-head">
              <div className="review-card-icon">
                <ClipboardList size={17} />
              </div>
              <div>
                <h2>
                  {isDraft
                    ? '需求草稿'
                    : activeChange
                      ? '变更评审'
                      : isReviewing
                        ? '需求评审'
                        : isWithdrawn
                          ? '需求已撤回'
                          : '评审结论'}
                </h2>
                <p>
                  {isDraft
                    ? '暂存内容，尚未进入评审'
                    : activeChange
                      ? `${activeChange.code} 正在评审，需求内容暂不变`
                      : isReviewing
                        ? '顺序评审进行中'
                        : isWithdrawn
                          ? '评审结束前由提出人撤回'
                          : isCompleted
                            ? '关联项目已交付'
                            : '评审意见已归档'}
                </p>
              </div>
            </div>

            {activeChange && (
              <div className="req-review-progress is-change">
                <div className="req-review-progress-top">
                  <strong>{activeNode ? `当前节点：${activeNode.roleLabel}` : '变更评审流转中'}</strong>
                  <em>
                    {decidedCount} / {liveNodes.length}
                  </em>
                </div>
                <p>{activeNode?.roleDuty || '等待当前节点评审人提交结论'}</p>
                {canDecideActive ? (
                  <button
                    className="btn btn-primary btn-block"
                    onClick={() =>
                      activeNode && setChangeDecide({ change: activeChange, nodeId: activeNode.id })
                    }
                  >
                    <ClipboardList size={14} /> 提交我的变更评审结论
                  </button>
                ) : (
                  <p>结论提交后自动推进到下一个节点，留痕见左侧「需求流转 · 变更评审」。</p>
                )}
                <p className="req-change-progress-tip">
                  <GitCompareArrows size={13} />
                  {hasAbortedNodes
                    ? '原需求评审链已中止，变更驳回或撤回后从断点继续。'
                    : '需求原有评审结论已完成，变更通过后按新内容重新进入待立项池。'}
                </p>
              </div>
            )}

            {isDraft && (
              <>
                <div className="review-tips">
                  <FileText size={14} />
                  <span>
                    草稿只保存在你这里，不会进入评审流程；提交评审时选好各节点评审人，需求直接进入评审中。
                  </span>
                </div>
                {canEditDraft ? (
                  <>
                    {chainPreview}
                    <button className="btn btn-primary btn-block mt-16" onClick={() => openForm('draft')}>
                      <Send size={14} /> 编辑并提交评审
                    </button>
                  </>
                ) : (
                  <div className="review-tips mt-16">
                    <BadgeCheck size={14} />
                    <span>只有提出人本人可以编辑并提交这条草稿。</span>
                  </div>
                )}
              </>
            )}

            {isReviewing && !activeChange && (
              <div className="req-review-progress">
                <div className="req-review-progress-top">
                  <strong>{activeNode ? `当前节点：${activeNode.roleLabel}` : '评审流转中'}</strong>
                  <em>
                    {decidedCount} / {nodes.length}
                  </em>
                </div>
                <p>{activeNode?.roleDuty || '等待当前节点评审人提交结论'}</p>
                {canDecideActive ? (
                  <button
                    className="btn btn-primary btn-block"
                    onClick={() => activeNode && setDecideNode(activeNode as RequirementReviewNode)}
                  >
                    <ClipboardList size={14} /> 提交我的评审结论
                  </button>
                ) : (
                  <p>结论提交后会自动推进到下一个节点，可在上方「需求流转 · 需求评审」查看留痕。</p>
                )}
              </div>
            )}

            {isApproved && !activeChange && (
              <div className="review-result approved">
                <span className="result-seal">
                  <CheckCircle2 size={25} />
                </span>
                <h3>评审通过</h3>
                <p>该需求已进入待立项池，可以转化为可执行项目。</p>
                <div className="review-note">
                  <span>评审意见</span>
                  <p className="pre-line">{requirement.reviewNote || '无补充意见'}</p>
                </div>
                <div className="review-result-meta">
                  <span>
                    <Avatar name={requirement.reviewer} size={21} />
                    {requirement.reviewer}
                  </span>
                  <span>{formatDate(requirement.reviewedAt?.slice(0, 10))}</span>
                </div>
                {requirement.canConvert ? (
                  <button className="btn btn-primary btn-block mt-16" onClick={goCreateProject}>
                    <CornerDownRight size={14} />
                    审核通过并关联项目
                  </button>
                ) : (
                  <div className="reopen-hint">
                    <CornerDownRight size={13} />
                    立项由这条需求审批流中给出过结论、且有创建项目权限的成员发起。
                  </div>
                )}
              </div>
            )}

            {isRejected && (
              <div className="review-result rejected">
                <span className="result-seal">
                  <XCircle size={25} />
                </span>
                <h3>需求已驳回</h3>
                <p>本次需求暂不进入交付，评审意见可供后续重新评估。</p>
                <div className="review-note">
                  <span>评审意见</span>
                  <p className="pre-line">{requirement.reviewNote || '无补充意见'}</p>
                </div>
                <div className="review-result-meta">
                  <span>
                    <Avatar name={requirement.reviewer} size={21} />
                    {requirement.reviewer}
                  </span>
                  <span>{formatDate(requirement.reviewedAt?.slice(0, 10))}</span>
                </div>
                <div className="reopen-hint">
                  <RotateCcw size={13} />
                  如需重新推进，请重新提交一份需求并关联本次背景。
                </div>
              </div>
            )}

            {isConverted && !activeChange && (
              <div className="review-result converted">
                <div className="review-note">
                  <span>评审意见</span>
                  <p className="pre-line">{requirement.reviewNote || '无补充意见'}</p>
                </div>
                {mergedWith.length > 0 && (
                  <div className="merged-with">
                    <span>
                      <GitMerge size={11} />
                      与 {mergedWith.length} 条需求合并立项
                    </span>
                    {mergedWith.map((item) => (
                      <button
                        key={item.id}
                        className="merged-with-row"
                        onClick={() => navigate(`/requirements/${item.id}`)}
                      >
                        <strong>{item.code}</strong>
                        <p>{item.title}</p>
                        <ArrowRight size={12} />
                      </button>
                    ))}
                  </div>
                )}
                <div className="review-result-meta">
                  <span>
                    <Avatar name={requirement.reviewer} size={21} />
                    {requirement.reviewer}
                  </span>
                  <span>{formatDate(requirement.reviewedAt?.slice(0, 10))}</span>
                </div>
                <button
                  className="btn btn-primary btn-block mt-16"
                  onClick={() => navigate(`/projects/${requirement.projectId}`)}
                >
                  进入项目 <ArrowRight size={14} />
                </button>
              </div>
            )}

            {isCompleted && (
              <div className="review-result completed">
                <span className="result-seal">
                  <BadgeCheck size={25} />
                </span>
                <h3>需求已完成</h3>
                <p>关联项目已交付验收，本需求自动关闭并归档。</p>
                <div className="review-note">
                  <span>评审意见</span>
                  <p className="pre-line">{requirement.reviewNote || '无补充意见'}</p>
                </div>
                <div className="review-result-meta">
                  <span>
                    <Avatar name={requirement.reviewer} size={21} />
                    {requirement.reviewer}
                  </span>
                  <span>{formatDate(requirement.reviewedAt?.slice(0, 10))}</span>
                </div>
                {requirement.projectId && (
                  <button
                    className="btn btn-primary btn-block mt-16"
                    onClick={() => navigate(`/projects/${requirement.projectId}`)}
                  >
                    进入项目 <ArrowRight size={14} />
                  </button>
                )}
              </div>
            )}

            {isWithdrawn && (
              <div className="review-result withdrawn">
                <span className="result-seal">
                  <Undo2 size={25} />
                </span>
                <h3>需求已撤回</h3>
                <p>提出人在评审结束前撤回了本需求，已提交的节点结论仍保留在流程中；修改内容后由提出人重新发起评审。</p>
                <div className="review-result-meta">
                  <span>
                    <Avatar name={requirement.proposer} size={21} />
                    {requirement.proposer}
                  </span>
                  <span>{formatDate(requirement.updatedAt?.slice(0, 10))}</span>
                </div>
                {isProposer && can('requirement:create') && (
                  <button className="btn btn-primary btn-block mt-16" onClick={() => openForm('draft')}>
                    <Route size={14} /> 重新发起顺序评审
                  </button>
                )}
              </div>
            )}
          </section>

          <section className="panel req-info-card">
            <h2>需求信息</h2>
            <div className="req-info-list">
              <div>
                <span>需求编号</span>
                <strong>{requirement.code}</strong>
              </div>
              <div>
                <span>需求类型</span>
                <strong>{displayed.category}</strong>
              </div>
              <div>
                <span>需求来源</span>
                <strong>{requirement.source}</strong>
              </div>
              <div>
                <span>优先级</span>
                <PriorityBadge priority={displayed.priority} />
              </div>
              <div>
                <span>期望完成</span>
                <strong>{displayed.expectedDate ? formatDate(displayed.expectedDate, true) : '待补充'}</strong>
              </div>
              <div>
                <span>提出人</span>
                <span className="info-member">
                  <Avatar name={requirement.proposer} size={20} />
                  {requirement.proposer}
                </span>
              </div>
              <div>
                <span>最近更新</span>
                <strong>{formatDateTime(requirement.updatedAt)}</strong>
              </div>
            </div>
          </section>
        </aside>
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
