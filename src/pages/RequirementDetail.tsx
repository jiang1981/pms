import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  BadgeCheck,
  Calendar,
  Check,
  CheckCircle2,
  CircleDot,
  ClipboardList,
  CornerDownRight,
  Download,
  ExternalLink,
  FileText,
  FolderKanban,
  GitMerge,
  MessageSquareQuote,
  RotateCcw,
  Route,
  Undo2,
  UserRound,
  XCircle
} from 'lucide-react';
import { api, requirementDocUrl } from '../lib/api';
import { CURRENT_USER, MEMBERS } from '../lib/constants';
import { formatDate, formatDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import RequirementDecisionModal from '../components/RequirementDecisionModal';
import RequirementReviewFlowModal from '../components/RequirementReviewFlowModal';
import RequirementReviewTimeline from '../components/RequirementReviewTimeline';
import RequirementTransferModal from '../components/RequirementTransferModal';
import {
  Avatar,
  Badge,
  ConfirmDialog,
  ErrorBlock,
  LoadingBlock,
  PriorityBadge,
  RequirementStatusBadge,
  Spinner
} from '../components/ui';
import { useToast } from '../components/Toast';
import type { RequirementReviewNode } from '../lib/types';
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

export default function RequirementDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getRequirement(id!), [id]);
  const { toast } = useToast();
  const { actor, can } = useSession();
  const [reviewer, setReviewer] = useState(CURRENT_USER.name);
  const [note, setNote] = useState('');
  const [reviewing, setReviewing] = useState<'approved' | 'rejected' | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [flowOpen, setFlowOpen] = useState(false);
  const [quickMode, setQuickMode] = useState(false);
  const [decideNode, setDecideNode] = useState<RequirementReviewNode | null>(null);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);

  useEffect(() => {
    setNote('');
    setReviewError('');
  }, [data?.requirement.status]);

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
  const isPending = requirement.status === 'pending';
  const isReviewing = requirement.status === 'reviewing';
  const isApproved = requirement.status === 'approved';
  const isRejected = requirement.status === 'rejected';
  const isConverted = requirement.status === 'converted';
  const isCompleted = requirement.status === 'completed';
  const isWithdrawn = requirement.status === 'withdrawn';
  const isProposer = Boolean(actor && actor.name === requirement.proposer);
  const isRecipient = Boolean(actor && requirement.recipient && actor.name === requirement.recipient);
  const reviewSettled = !isPending && !isReviewing && !isWithdrawn;
  const mergedWith = data.mergedWith ?? [];

  const nodes = data.reviewNodes;
  const steps = data.reviewFlow;
  const activeNode = isReviewing ? nodes.find((node) => node.decision === 'pending') ?? null : null;
  const decidedCount = nodes.filter((node) => node.decision !== 'pending').length;
  // 发起评审只属于这条需求的接收人；接收人为空的存量需求回退给具备评审权限的角色
  const canStartFlow = requirement.recipient
    ? isRecipient
    : can('requirement:review') || can('requirement:create');
  const canReview = can('requirement:review');
  const goCreateProject = () => {
    navigate(`/projects/new?requirementId=${requirement.id}`);
  };
  const canDecideActive = Boolean(
    activeNode && canReview && actor && activeNode.reviewers.includes(actor.name)
  );
  // 评审结束（通过/驳回/转项目）后提出人就不能再撤回了
  const canWithdraw = isProposer && can('requirement:create') && (isPending || isReviewing);
  const canTransfer = isRecipient && canReview && (isPending || isReviewing || isApproved);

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

  const submitReview = async (decision: 'approved' | 'rejected') => {
    setReviewing(decision);
    setReviewError('');
    try {
      await api.reviewRequirement(requirement.id, { decision, reviewer, note });
      toast(decision === 'approved' ? '需求评审通过，请在项目创建页完成立项' : '需求已驳回并记录意见');
      setNote('');
      reload();
    } catch (requestError) {
      setReviewError((requestError as Error).message);
    } finally {
      setReviewing(null);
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
            <PriorityBadge priority={requirement.priority} />
            <RequirementStatusBadge status={requirement.status} />
            <span className="tag">{requirement.category}</span>
          </div>
          <h1>{requirement.title}</h1>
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
          {canWithdraw && (
            <button className="btn btn-ghost" onClick={() => setWithdrawOpen(true)}>
              <Undo2 size={15} />
              撤回需求
            </button>
          )}
          {requirement.projectId && (
            <button className="btn btn-secondary" onClick={() => navigate(`/projects/${requirement.projectId}`)}>
              <FolderKanban size={15} />
              查看关联项目
            </button>
          )}
          {isApproved && (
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
              <p className={requirement.description ? 'detail-text' : 'detail-empty'}>
                {requirement.description || '暂未填写需求背景'}
              </p>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">02 / 业务价值</span>
              <h2>解决后带来的改变</h2>
              <div className={`value-callout ${requirement.businessValue ? '' : 'is-empty'}`}>
                <MessageSquareQuote size={18} />
                <p className={requirement.businessValue ? 'pre-line' : 'detail-empty'}>
                  {requirement.businessValue || '暂未填写业务价值说明'}
                </p>
              </div>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">03 / 验收标准</span>
              <h2>完成交付的判断依据</h2>
              <CriteriaList value={requirement.acceptanceCriteria} />
            </div>

            <div className="paper-section">
              <span className="paper-kicker">04 / 需求文档</span>
              <h2>提出人随需求提交的材料</h2>
              {requirement.docStored ? (
                <a
                  className="req-doc-link"
                  href={requirementDocUrl(requirement.docStored)}
                  target="_blank"
                  rel="noreferrer"
                >
                  <FileText size={14} />
                  <strong>{requirement.docName}</strong>
                  <em>{formatDocSize(requirement.docSize)}</em>
                  <Download size={13} />
                </a>
              ) : requirement.docUrl ? (
                <a className="req-doc-link" href={requirement.docUrl} target="_blank" rel="noreferrer">
                  <ExternalLink size={14} />
                  <strong>{docLinkLabel(requirement.docUrl)}</strong>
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
              <div className="process-step done">
                <span className="process-dot">
                  <Check size={12} />
                </span>
                <div>
                  <strong>需求提出</strong>
                  <span>{formatDateTime(requirement.createdAt)}</span>
                </div>
              </div>
              <div className={`process-connector ${reviewSettled ? 'done' : ''}`} />
              <div className={`process-step ${reviewSettled ? 'done' : 'current'}`}>
                <span className="process-dot">
                  {reviewSettled ? <Check size={12} /> : isWithdrawn ? <Undo2 size={12} /> : <CircleDot size={13} />}
                </span>
                <div>
                  <strong>需求评审</strong>
                  <span>
                    {isReviewing
                      ? `顺序评审中 · ${decidedCount}/${nodes.length} 节点`
                      : isWithdrawn
                        ? '提出人已撤回，待接收人重新发起'
                        : requirement.reviewedAt
                          ? `${requirement.reviewer} · ${formatDate(requirement.reviewedAt.slice(0, 10))}`
                          : '等待业务评审'}
                  </span>
                </div>
              </div>
              <div className={`process-connector ${reviewSettled && !isWithdrawn ? 'done' : ''}`} />
              <div
                className={`process-step ${isConverted || isCompleted ? 'done' : isApproved ? 'current' : ''}`}
              >
                <span className="process-dot">
                  {isConverted || isCompleted ? (
                    <Check size={12} />
                  ) : isApproved ? (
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
                        ? '等待创建项目'
                        : '尚未进入'}
                  </span>
                </div>
              </div>
              <div className={`process-connector ${isCompleted ? 'done' : ''}`} />
              <div className={`process-step ${isCompleted ? 'done' : isConverted ? 'current' : ''}`}>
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
              </div>
            </div>
            {requirement.projectId && (
              <button
                className="process-project-link"
                onClick={() => navigate(`/projects/${requirement.projectId}`)}
              >
                <span>
                  <FolderKanban size={17} />
                </span>
                <div>
                  <em>已转化项目</em>
                  <strong>
                    {requirement.projectCode} · {requirement.projectName}
                  </strong>
                </div>
                <ArrowRight size={15} />
              </button>
            )}
          </section>

          {nodes.length > 0 && (
            <section className="panel req-review-flow">
              <div className="req-process-head">
                <div>
                  <h2>评审流程</h2>
                  <p>按审批流定义的节点顺序提交结论，任意节点驳回即结束流程</p>
                </div>
                <Badge tone={isReviewing ? 'warning' : isRejected ? 'danger' : isWithdrawn ? 'neutral' : 'success'} dot>
                  {decidedCount} / {nodes.length}
                </Badge>
              </div>
              <RequirementReviewTimeline
                nodes={nodes}
                steps={steps}
                notifiers={data.notifiers}
                onDecide={(node) => setDecideNode(node)}
              />
            </section>
          )}
        </div>

        <aside className="req-detail-side">
          <section className="panel review-card">
            <div className="review-card-head">
              <div className="review-card-icon">
                <ClipboardList size={17} />
              </div>
              <div>
                <h2>{isPending || isReviewing ? '需求评审' : isWithdrawn ? '需求已撤回' : '评审结论'}</h2>
                <p>
                  {isPending
                    ? '按审批流定义的节点顺序发起评审'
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

            {isPending && !canStartFlow && (
              <div className="review-tips">
                <BadgeCheck size={14} />
                <span>
                  {requirement.recipient
                    ? `本需求由 ${requirement.recipient} 接收，评审只能由接收人发起。`
                    : `当前角色「${actor?.roleLabel ?? '未分配'}」没有需求评审权限，可等待具备权限的同事发起。`}
                </span>
              </div>
            )}

            {isPending && canStartFlow && (
              <>
                {steps.length ? (
                  <div className="req-review-chain">
                    {steps.map((step, index) => (
                      <span key={step.key}>
                        {index > 0 ? '→ ' : ''}
                        {step.label}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="req-review-chain">
                    <span>审批流当前没有启用中的节点，请先在系统设置中配置</span>
                  </div>
                )}
                <button className="btn btn-primary btn-block" onClick={() => setFlowOpen(true)}>
                  <Route size={14} /> 发起顺序评审
                </button>
                {canReview && (
                  <button
                    className="req-flow-link"
                    type="button"
                    onClick={() => setQuickMode((current) => !current)}
                  >
                    {quickMode ? '收起快速评审' : '单节点快速评审（一次给出最终结论）'}
                  </button>
                )}
                {quickMode ? (
                  <div className="review-form">
                    {reviewError && <div className="form-error">{reviewError}</div>}
                    <label className="form-field">
                      <span className="field-label">评审人</span>
                      <select
                        className="select"
                        value={reviewer}
                        onChange={(event) => setReviewer(event.target.value)}
                      >
                        {MEMBERS.map((member) => (
                          <option key={member.name}>{member.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field">
                      <span className="field-label">评审意见</span>
                      <textarea
                        className="textarea"
                        rows={4}
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                        placeholder="写下判断依据；驳回时请说明原因与后续建议"
                      />
                    </label>
                    <div className="review-actions">
                      <button
                        className="btn btn-primary"
                        disabled={reviewing !== null}
                        onClick={() => submitReview('approved')}
                      >
                        {reviewing === 'approved' ? <Spinner /> : <CheckCircle2 size={14} />}
                        评审通过
                      </button>
                      <button
                        className="btn btn-danger-soft"
                        disabled={reviewing !== null}
                        onClick={() => submitReview('rejected')}
                      >
                        {reviewing === 'rejected' ? <Spinner /> : <XCircle size={14} />}
                        驳回需求
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="review-tips">
                    <BadgeCheck size={14} />
                    <span>
                      链路上的每个节点可选多名评审人，任一人提交结论即可流转；全部通过后需求进入待立项池。
                    </span>
                  </div>
                )}
              </>
            )}

            {isReviewing && (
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
                    onClick={() => activeNode && setDecideNode(activeNode)}
                  >
                    <ClipboardList size={14} /> 提交我的评审结论
                  </button>
                ) : (
                  <p>
                    等待 {activeNode?.reviewers.join('、') || '—'} 在本节点提交结论，
                    你可在左侧「评审流程」查看留痕。
                  </p>
                )}
              </div>
            )}

            {isApproved && (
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
                <button className="btn btn-primary btn-block mt-16" onClick={goCreateProject}>
                  <CornerDownRight size={14} />
                  审核通过并关联项目
                </button>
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

            {isConverted && (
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
                <p>提出人在评审结束前撤回了本需求，已提交的节点结论仍保留在流程中。</p>
                <div className="review-result-meta">
                  <span>
                    <Avatar name={requirement.proposer} size={21} />
                    {requirement.proposer}
                  </span>
                  <span>{formatDate(requirement.updatedAt?.slice(0, 10))}</span>
                </div>
                {canStartFlow && (
                  <button className="btn btn-primary btn-block mt-16" onClick={() => setFlowOpen(true)}>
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
                <strong>{requirement.category}</strong>
              </div>
              <div>
                <span>需求来源</span>
                <strong>{requirement.source}</strong>
              </div>
              <div>
                <span>优先级</span>
                <PriorityBadge priority={requirement.priority} />
              </div>
              <div>
                <span>期望完成</span>
                <strong>{formatDate(requirement.expectedDate, true)}</strong>
              </div>
              <div>
                <span>提出人</span>
                <span className="info-member">
                  <Avatar name={requirement.proposer} size={20} />
                  {requirement.proposer}
                </span>
              </div>
              <div>
                <span>接收人</span>
                <span className="info-member">
                  {requirement.recipient ? (
                    <>
                      <Avatar name={requirement.recipient} size={20} />
                      {requirement.recipient}
                    </>
                  ) : (
                    '待指定'
                  )}
                  {canTransfer && (
                    <button
                      type="button"
                      className="info-member-action"
                      onClick={() => setTransferOpen(true)}
                    >
                      <ArrowRightLeft size={12} /> 移交
                    </button>
                  )}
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

      <RequirementReviewFlowModal
        open={flowOpen}
        onClose={() => setFlowOpen(false)}
        requirement={requirement}
        steps={steps}
        notifierOptions={MEMBERS}
        onStarted={reload}
      />

      <RequirementDecisionModal
        open={decideNode !== null}
        onClose={() => setDecideNode(null)}
        requirement={requirement}
        node={decideNode}
        steps={steps}
        onDecided={reload}
      />

      <RequirementTransferModal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        requirement={requirement}
        onTransferred={reload}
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
    </div>
  );
}
