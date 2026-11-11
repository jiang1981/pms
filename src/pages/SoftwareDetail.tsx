import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  Check,
  Clock3,
  Cpu,
  KeyRound,
  MapPin,
  Pencil,
  Rocket,
  Route,
  ShieldAlert,
  ShieldCheck,
  Send,
  Trash2,
  Undo2
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDate, formatDateTime } from '../lib/format';
import { useApi } from '../hooks/useApi';
import SoftwareFormModal from '../components/SoftwareFormModal';
import DetailKicker from '../components/DetailKicker';
import VersionFormModal from '../components/VersionFormModal';
import VersionPublishModal from '../components/VersionPublishModal';
import ReviewFlowModal from '../components/ReviewFlowModal';
import ReviewDecisionModal from '../components/ReviewDecisionModal';
import ReviewTimeline from '../components/ReviewTimeline';
import {
  Avatar,
  ConfirmDialog,
  ErrorBlock,
  EmptyState,
  LoadingBlock,
  SoftwareStatusBadge,
  SoftwareVersionStatusBadge
} from '../components/ui';
import { useToast } from '../components/Toast';
import type { SoftwareVersion } from '../lib/types';
import './software.css';

export default function SoftwareDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi(() => api.getSoftwareDetail(id!), [id]);
  const { data: reviewConfig } = useApi(() => api.getReviewConfig(), []);
  const { toast } = useToast();
  const [editOpen, setEditOpen] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [flowTarget, setFlowTarget] = useState<SoftwareVersion | null>(null);
  const [decisionTarget, setDecisionTarget] = useState<{ versionId: number; nodeId: number } | null>(null);
  const [publishTarget, setPublishTarget] = useState<SoftwareVersion | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<SoftwareVersion | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const [versionProject, setVersionProject] = useState<{ id: number; name: string } | null>(null);

  // 项目交付页跳转过来时直接打开新版本弹窗，并把归属项目带给版本记录
  useEffect(() => {
    if (searchParams.get('newVersion') !== '1') return;
    const projectId = Number(searchParams.get('projectId'));
    setVersionProject(
      Number.isFinite(projectId) && projectId > 0
        ? { id: projectId, name: searchParams.get('projectName') || '' }
        : null
    );
    setVersionOpen(true);
    setSearchParams(new URLSearchParams(), { replace: true });
  }, [searchParams, setSearchParams]);

  if (loading && !data) {
    return (
      <div className="page">
        <Link to="/software" className="back-link">
          <ArrowLeft size={14} /> 返回工控软件台账
        </Link>
        <div className="panel">
          <LoadingBlock label="正在加载软件详情…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        <Link to="/software" className="back-link">
          <ArrowLeft size={14} /> 返回工控软件台账
        </Link>
        <ErrorBlock message={error || '软件不存在'} onRetry={reload} />
      </div>
    );
  }

  const software = data.software;
  const versions = software.versions ?? [];
  const latestVersion = versions.find((version) => version.status === 'released') ?? null;
  const inReview = versions.filter((version) => version.status !== 'released');
  const isRetired = software.status === 'retired';
  const decisionVersion = decisionTarget
    ? versions.find((version) => version.id === decisionTarget.versionId) ?? null
    : null;
  const decisionNode =
    decisionVersion?.review?.nodes.find((node) => node.id === decisionTarget?.nodeId) ?? null;

  const licenseTone = isRetired
    ? 'neutral'
    : software.licenseExpired
      ? 'danger'
      : software.licenseExpiring
        ? 'warning'
        : 'success';

  const licenseCopy = (() => {
    if (isRetired) {
      return {
        title: '软件已停用',
        note: '该软件已退出运行，台账信息仅作历史留存。'
      };
    }
    if (software.licenseExpired) {
      return {
        title: '授权已过期',
        note: `已过期 ${Math.abs(software.licenseDaysLeft ?? 0)} 天，请尽快完成续期，避免影响现场使用。`
      };
    }
    if (software.licenseExpiring) {
      return {
        title: '授权即将到期',
        note: `剩余 ${software.licenseDaysLeft} 天，建议在下个维护窗口完成续期。`
      };
    }
    if (!software.licenseExpiry) {
      return {
        title: '长期授权',
        note: '当前授权长期有效，无需定期续期。'
      };
    }
    return {
      title: '授权有效',
      note: '授权在有效期内，到期前 45 天会进入临期提醒。'
    };
  })();

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.deleteSoftware(software.id);
      toast('软件台账记录已删除');
      navigate('/software');
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
      setDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  const handleWithdraw = async () => {
    if (!withdrawTarget) return;
    setWithdrawing(true);
    try {
      await api.deleteSoftwareVersion(software.id, withdrawTarget.id);
      toast(`版本 ${withdrawTarget.version} 的申请已撤回`);
      setWithdrawTarget(null);
      reload();
    } catch (requestError) {
      toast((requestError as Error).message, 'error');
      setWithdrawTarget(null);
    } finally {
      setWithdrawing(false);
    }
  };

  return (
    <div className="page software-detail-page">
      <Link to="/software" className="back-link">
        <ArrowLeft size={14} /> 返回工控软件台账
      </Link>

      <header className="detail-hero detail-title-card software-title-card">
        <div className="detail-hero-main">
          <span className={`title-watermark tone-${software.statusMeta.tone}`} aria-hidden="true">
            {software.statusMeta.label}
          </span>
          <div className="detail-hero-badges">
            <span className="detail-code">{software.code}</span>
            <span className="tag">{software.category}</span>
            <SoftwareStatusBadge status={software.status} />
            {!isRetired && software.licenseExpired && (
              <span className="issue-overdue-tag">授权已过期</span>
            )}
          </div>
          <h1 className="detail-hero-title">{software.name}</h1>
          <div className="detail-hero-meta">
            <span className="meta-item">
              <Building2 size={13} /> {software.vendor || '供应商未填写'}
            </span>
            <span className="meta-divider" />
            <span className="owner-chip">
              <Avatar name={software.owner} size={23} />
              {software.owner} · 负责人
            </span>
            <span className="meta-divider" />
            <span className="meta-item">
              <MapPin size={13} /> {software.location || '部署位置未设置'}
            </span>
            <span className="meta-divider" />
            <span>登记于 {formatDate(software.createdAt.slice(0, 10), true)}</span>
          </div>
          <div className="detail-facts">
            <div>
              <span>版本记录</span>
              <strong>{software.versionCount} 个</strong>
            </div>
            <div>
              <span>最近发布</span>
              <strong>{latestVersion ? formatDate(latestVersion.releaseDate, true) : '暂无发布'}</strong>
            </div>
            <div>
              <span>评审中的版本</span>
              <strong>{inReview.length} 个</strong>
            </div>
            <div>
              <span>授权到期日</span>
              <strong
                className={
                  !isRetired && (software.licenseExpired || software.licenseExpiring)
                    ? software.licenseExpired
                      ? 'text-danger'
                      : 'text-warning'
                    : ''
                }
              >
                {software.licenseExpiry ? formatDate(software.licenseExpiry, true) : '长期有效'}
              </strong>
            </div>
          </div>
        </div>
        <aside className="detail-hero-rail">
          <div className="detail-hero-actions">
            <button className="btn btn-secondary" onClick={() => setEditOpen(true)}>
              <Pencil size={15} />
              编辑信息
            </button>
            <button
              className="btn btn-primary"
              onClick={() => setVersionOpen(true)}
              disabled={isRetired}
              title={isRetired ? '已停用的软件不再提交新版本' : undefined}
            >
              <Send size={15} />
              提交新版本
            </button>
            <button
              className="icon-button software-delete"
              aria-label="删除软件记录"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 size={15} />
            </button>
          </div>
        </aside>
      </header>

      <div className="req-detail-grid">
        <div className="req-detail-main">
          <section className="panel requirement-paper">
            <div className="panel-header detail-section-head detail-card-head req-content-head">
              <div className="detail-card-head-row">
                <DetailKicker text="SOFTWARE PROFILE" />
              </div>
              <div className="detail-card-head-copy">
                <h2 className="panel-title">软件台账</h2>
                <p>当前版本、台账信息与软件说明</p>
              </div>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>01</b>
                <i>/</i>
                当前版本
              </span>
              <div className="software-hero">
                <div>
                  <strong className="software-hero-version">v{software.currentVersion}</strong>
                  <span className="software-hero-sub">
                    {software.versionCount} 个版本记录
                    {latestVersion ? ` · 最近发布于 ${formatDate(latestVersion.releaseDate, true)}` : ''}
                    {inReview.length ? ` · ${inReview.length} 个在评审` : ''}
                  </span>
                </div>
                <span className="software-hero-mark">
                  <Cpu size={30} />
                </span>
              </div>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>02</b>
                <i>/</i>
                台账信息
              </span>
              <div className="software-facts">
                <div>
                  <span>供应商</span>
                  <strong>{software.vendor || '未填写'}</strong>
                </div>
                <div>
                  <span>软件类别</span>
                  <strong>{software.category}</strong>
                </div>
                <div>
                  <span>授权方式</span>
                  <strong>{software.licenseType}</strong>
                </div>
                <div>
                  <span>授权到期日</span>
                  <strong
                    className={
                      !isRetired && (software.licenseExpired || software.licenseExpiring)
                        ? software.licenseExpired
                          ? 'text-danger'
                          : 'text-warning'
                        : ''
                    }
                  >
                    {software.licenseExpiry ? formatDate(software.licenseExpiry, true) : '长期有效'}
                  </strong>
                </div>
              </div>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>03</b>
                <i>/</i>
                软件说明
              </span>
              <p className="detail-text pre-line">{software.description || '暂未填写软件说明。'}</p>
            </div>
          </section>

          <section className="panel requirement-paper">
            <div className="panel-header detail-section-head detail-card-head req-content-head">
              <div className="detail-card-head-row">
                <DetailKicker text="ROLE-BASED VERSION REVIEW" />
                <div className="detail-card-head-actions">
                  <button
                    type="button"
                    className="detail-card-head-link"
                    aria-label="提交版本评审"
                    title="提交版本评审"
                    onClick={() => setVersionOpen(true)}
                    disabled={isRetired}
                  >
                    <Send size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
              <div className="detail-card-head-copy">
                <div className="detail-card-head-title">
                  <h2 className="panel-title">版本评审与发布</h2>
                  {versions.length > 0 && (
                    <span className="detail-card-head-count">{versions.length} 个版本</span>
                  )}
                </div>
                <p>
                  {inReview.length
                    ? `${inReview.length} 个版本处于评审流程中：按角色顺序逐节点评审，通过后由通知人接收结论并安排发布。`
                    : '新版本发起评审后，按测试工程师、工控软件室主任、工艺、设备、总经理等角色顺序评审，全部通过才能发布到现场。'}
                </p>
              </div>
            </div>

            <div className="paper-section">
              <span className="paper-kicker">
                <b>01</b>
                <i>/</i>
                版本履历
              </span>
              {versions.length === 0 ? (
                <EmptyState
                  icon={Send}
                  compact
                  title="还没有版本记录"
                  description="提交新版本后会按角色顺序发起评审，全部通过即可发布到现场。"
                  action={
                    !isRetired ? (
                      <button className="btn btn-primary btn-sm" onClick={() => setVersionOpen(true)}>
                        提交版本评审
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="software-version-list">
                {versions.map((version, index) => {
                  const isCurrent =
                    version.status === 'released' && version.version === software.currentVersion;
                  const inFlow =
                    version.status === 'pending' ||
                    version.status === 'reviewing' ||
                    version.status === 'approved';
                  const history = version.reviews ?? [];
                  return (
                    <div className={`software-version-item is-${version.status}`} key={version.id}>
                      <div className="software-version-rail">
                        <span
                          className={`software-version-dot ${isCurrent ? 'is-current' : ''} ${
                            inFlow ? 'is-review' : ''
                          }`}
                        >
                          {isCurrent && <Check size={11} />}
                        </span>
                        {index < versions.length - 1 && <span className="software-version-line" />}
                      </div>
                      <div className="software-version-content">
                        <div className="software-version-head">
                          <div className="software-version-title">
                            <strong>v{version.version}</strong>
                            {isCurrent && <span className="software-current-tag">当前版本</span>}
                            <SoftwareVersionStatusBadge status={version.status} />
                          </div>
                          <span className="software-version-date">
                            {inFlow
                              ? `计划 ${formatDate(version.releaseDate, true)}`
                              : formatDate(version.releaseDate, true)}
                          </span>
                        </div>
                        <p>{version.notes || '未填写版本说明'}</p>

                        {(version.risk || version.rollback) && (
                          <div className="software-version-detail">
                            {version.risk && (
                              <div>
                                <span>风险与影响</span>
                                <p>{version.risk}</p>
                              </div>
                            )}
                            {version.rollback && (
                              <div>
                                <span>回滚方案</span>
                                <p>{version.rollback}</p>
                              </div>
                            )}
                          </div>
                        )}

                        {version.review ? (
                          <ReviewTimeline
                            review={version.review}
                            version={version}
                            onDecide={(node) =>
                              setDecisionTarget({ versionId: version.id, nodeId: node.id })
                            }
                          />
                        ) : (
                          version.reviewNote && (
                            <div className={`software-review-note is-${version.status}`}>
                              <span>{version.reviewer || '评审人'} · 评审意见</span>
                              <p>{version.reviewNote}</p>
                            </div>
                          )
                        )}

                        {history.length > 1 && (
                          <p className="software-version-history">
                            该版本共有 {history.length} 次评审流程，当前展示最近一次记录。
                          </p>
                        )}

                        <div className="software-version-foot">
                          <span className="software-version-operator">
                            <Avatar name={version.operator} size={20} />
                            {version.operator} {version.status === 'released' ? '发布' : '提交'}
                          </span>
                          <div className="software-version-actions">
                            {version.status === 'reviewing' && version.review?.activeNode && (
                              <span className="software-version-flow-hint">
                                当前节点 · {version.review.activeNode.roleLabel}
                              </span>
                            )}
                            {(version.status === 'pending' || version.status === 'rejected') &&
                              !isRetired &&
                              reviewConfig && (
                                <button
                                  className="btn btn-primary btn-sm"
                                  onClick={() => setFlowTarget(version)}
                                >
                                  <Route size={13} />
                                  {version.status === 'pending' ? '发起多角色评审' : '重新发起评审'}
                                </button>
                              )}
                            {version.status === 'pending' && !isRetired && (
                              <button
                                className="btn btn-ghost btn-sm"
                                onClick={() => setWithdrawTarget(version)}
                              >
                                <Undo2 size={13} /> 撤回
                              </button>
                            )}
                            {version.status === 'approved' && (
                              <button
                                className="btn btn-primary btn-sm"
                                onClick={() => setPublishTarget(version)}
                              >
                                <Rocket size={13} /> 确认发布
                              </button>
                            )}
                            {version.status === 'rejected' && !isRetired && (
                              <button
                                className="btn btn-ghost btn-sm"
                                onClick={() => setWithdrawTarget(version)}
                              >
                                <Undo2 size={13} /> 删除记录
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
                </div>
              )}
            </div>
          </section>
        </div>

        <aside className="req-detail-side">
          <section className={`panel software-license-card is-${licenseTone}`}>
            <div className="software-license-head">
              <span className="software-license-icon">
                {licenseTone === 'danger' || licenseTone === 'warning' ? (
                  <ShieldAlert size={19} />
                ) : licenseTone === 'neutral' ? (
                  <CalendarClock size={19} />
                ) : (
                  <ShieldCheck size={19} />
                )}
              </span>
              <div>
                <span className="software-license-kicker">授权状态</span>
                <h2>{licenseCopy.title}</h2>
              </div>
            </div>
            <strong className="software-license-date">
              {software.licenseExpiry ? formatDate(software.licenseExpiry, true) : '长期有效'}
            </strong>
            <div className="software-license-meta">
              <span>
                <KeyRound size={12} />
                {software.licenseType}
              </span>
              {software.licenseDaysLeft !== null && !isRetired && (
                <span>
                  <CalendarClock size={12} />
                  {software.licenseDaysLeft < 0
                    ? `已逾期 ${Math.abs(software.licenseDaysLeft)} 天`
                    : `剩余 ${software.licenseDaysLeft} 天`}
                </span>
              )}
            </div>
            <p>{licenseCopy.note}</p>
          </section>

          <section className="panel software-info-card">
            <h2>发布信息</h2>
            <div className="software-info-list">
              <div>
                <span>发布状态</span>
                <SoftwareStatusBadge status={software.status} />
              </div>
              <div>
                <span>负责人</span>
                <span className="info-member">
                  <Avatar name={software.owner} size={20} />
                  {software.owner}
                </span>
              </div>
              <div>
                <span>部署位置</span>
                <strong>{software.location || '未设置'}</strong>
              </div>
              <div>
                <span>软件编号</span>
                <strong>{software.code}</strong>
              </div>
              <div>
                <span>软件类别</span>
                <strong>{software.category}</strong>
              </div>
              <div>
                <span>登记时间</span>
                <strong>{formatDate(software.createdAt.slice(0, 10), true)}</strong>
              </div>
              <div>
                <span>最近更新</span>
                <strong>{formatDateTime(software.updatedAt)}</strong>
              </div>
            </div>
          </section>

          <section className="software-tip-card">
            <span className="software-tip-icon">
              <Clock3 size={15} />
            </span>
            <div>
              <h3>版本发布需多角色顺序评审</h3>
              <p>
                发起评审时按角色选定评审人（可多选、可跳过）与下发通知人，节点按顺序流转；
                测试工程师通过需上传系统测试报告，工艺设计部产品工艺人员通过需提交试流结论，
                任意节点驳回都会通知发起人，全部通过后通知下发人并安排现场发布。
              </p>
            </div>
          </section>
        </aside>
      </div>

      <SoftwareFormModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        software={software}
        onSaved={() => reload()}
      />
      <VersionFormModal
        open={versionOpen}
        onClose={() => {
          setVersionOpen(false);
          setVersionProject(null);
        }}
        software={software}
        projectId={versionProject?.id ?? null}
        projectLabel={versionProject?.name ?? ''}
        onPublished={() => reload()}
      />
      {reviewConfig && flowTarget && (
        <ReviewFlowModal
          open={Boolean(flowTarget)}
          onClose={() => setFlowTarget(null)}
          software={software}
          version={flowTarget}
          config={reviewConfig}
          onStarted={() => reload()}
        />
      )}
      {reviewConfig && decisionVersion?.review && decisionNode && (
        <ReviewDecisionModal
          open
          onClose={() => setDecisionTarget(null)}
          software={software}
          version={decisionVersion}
          review={decisionVersion.review}
          node={decisionNode}
          config={reviewConfig}
          onDone={() => reload()}
        />
      )}
      <VersionPublishModal
        open={Boolean(publishTarget)}
        onClose={() => setPublishTarget(null)}
        software={software}
        version={publishTarget}
        onDone={() => reload()}
      />
      <ConfirmDialog
        open={Boolean(withdrawTarget)}
        onClose={() => setWithdrawTarget(null)}
        onConfirm={handleWithdraw}
        title={
          withdrawTarget?.status === 'rejected'
            ? '删除这条驳回记录？'
            : '撤回这次版本申请？'
        }
        description={
          withdrawTarget?.status === 'rejected'
            ? `版本 ${withdrawTarget?.version ?? ''} 的驳回记录将从版本履历中移除。`
            : `版本 ${withdrawTarget?.version ?? ''} 尚未评审，撤回后需要重新提交申请。`
        }
        confirmText={withdrawTarget?.status === 'rejected' ? '确认删除' : '确认撤回'}
        loading={withdrawing}
      />
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="删除这条软件台账？"
        description={`「${software.name}」及其 ${software.versionCount} 条版本记录将被永久删除，删除后无法恢复。`}
        loading={deleting}
      />
    </div>
  );
}
