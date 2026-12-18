import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Building2,
  Check,
  Cpu,
  FileArchive,
  MapPin,
  Pencil,
  Rocket,
  Route,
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
import TraceLinksPanel from '../components/TraceLinksPanel';
import ArtifactDrawer from '../components/upgrade/ArtifactDrawer';
import { useSession } from '../lib/session';
import { formatBytes } from '../lib/upgrade';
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

export default function SoftwareDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { can, features } = useSession();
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
  const [artifactVersion, setArtifactVersion] = useState<SoftwareVersion | null>(null);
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
  const versionEntity =
    versions.find((version) => version.id === Number(searchParams.get('version'))) ?? null;
  const isRetired = software.status === 'retired';
  const decisionVersion = decisionTarget
    ? versions.find((version) => version.id === decisionTarget.versionId) ?? null
    : null;
  const decisionNode =
    decisionVersion?.review?.nodes.find((node) => node.id === decisionTarget?.nodeId) ?? null;

  const licenseState = (() => {
    if (isRetired) {
      return { label: '已停用', tone: 'neutral' };
    }
    if (software.licenseExpired) {
      return {
        label: `已过期 ${Math.abs(software.licenseDaysLeft ?? 0)} 天`,
        tone: 'danger'
      };
    }
    if (software.licenseExpiring) {
      return { label: `临期 · 剩余 ${software.licenseDaysLeft} 天`, tone: 'warning' };
    }
    if (!software.licenseExpiry) {
      return { label: '长期有效', tone: 'success' };
    }
    return { label: `有效 · ${formatDate(software.licenseExpiry, true)}`, tone: 'success' };
  })();

  const licenseToneClass =
    licenseState.tone === 'danger'
      ? 'text-danger'
      : licenseState.tone === 'warning'
        ? 'text-[color:var(--warning-700)]'
        : '';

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
    <div className="page">
      <Link to="/software" className="back-link">
        <ArrowLeft size={14} /> 返回工控软件台账
      </Link>

      <section className="detail-hero detail-title-card">
        <div className="detail-hero-main">
          <span className={`title-watermark tone-${software.statusMeta.tone}`} aria-hidden="true">
            {software.statusMeta.label}
          </span>
          <div className="detail-hero-badges">
            <span className="detail-code">{software.code}</span>
            <SoftwareStatusBadge status={software.status} />
            <span className="tag">{software.category}</span>
            {!isRetired && software.licenseExpired && (
              <span className="inline-flex h-5 items-center rounded-[5px] border border-[var(--danger-100)] bg-[var(--danger-50)] px-[6px] text-[length:var(--text-meta)] font-semibold text-[color:var(--danger-700)]">
                授权已过期
              </span>
            )}
          </div>
          <h1 className="detail-hero-title">{software.name}</h1>
          <div className="detail-hero-meta">
            <span className="owner-chip">
              <Avatar name={software.owner} size={23} />
              {software.owner} · 负责人
            </span>
            <span className="meta-divider" />
            <span className="meta-item">
              <Building2 size={12} /> {software.vendor || '供应商未填写'}
            </span>
            <span className="meta-divider" />
            <span className="meta-item">
              <MapPin size={12} /> {software.location || '部署位置未设置'}
            </span>
            <span className="meta-divider" />
            <span>登记于 {formatDate(software.createdAt.slice(0, 10), true)}</span>
            <span className="meta-divider" />
            <span>更新于 {formatDateTime(software.updatedAt)}</span>
          </div>
          <div className="detail-facts">
            <div>
              <span>版本记录</span>
              <strong>{software.versionCount} 个</strong>
            </div>
            <div>
              <span>最近生效</span>
              <strong>{latestVersion ? formatDate(latestVersion.releaseDate, true) : '暂无生效版本'}</strong>
            </div>
            <div>
              <span>评审中的版本</span>
              <strong>{inReview.length} 个</strong>
            </div>
            <div>
              <span>授权状态</span>
              <strong className={licenseToneClass}>{licenseState.label}</strong>
            </div>
          </div>
        </div>
        <aside className="detail-hero-rail">
          <div className="detail-hero-actions">
            <button
              className="btn btn-primary btn-sm"
              onClick={() => setVersionOpen(true)}
              disabled={isRetired}
              title={isRetired ? '已停用的软件不再提交新版本' : undefined}
            >
              <Send size={13} />
              提交新版本
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => setEditOpen(true)}>
              <Pencil size={13} />
              编辑信息
            </button>
            <button className="btn btn-secondary btn-sm" onClick={() => setDeleteOpen(true)}>
              <Trash2 size={13} />
              删除
            </button>
          </div>
        </aside>
      </section>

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
              <div className="flex items-center justify-between gap-[20px] rounded-[13px] border border-[var(--accent-100)] bg-[radial-gradient(340px_150px_at_100%_0%,rgba(60,138,113,0.12),transparent_70%),linear-gradient(180deg,var(--accent-50),#f9fbf9)] px-[22px] py-[20px] max-[561px]:p-[17px]">
                <div className="flex min-w-0 flex-col gap-[4px]">
                  <strong className="text-[34px] [font-family:var(--font-display)] [font-weight:650] leading-[1.1] tracking-[-0.045em] text-[color:var(--ink-950)] max-[561px]:text-[28px]">
                    v{software.currentVersion}
                  </strong>
                  <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                    {software.versionCount} 个版本记录
                    {latestVersion ? ` · 最近生效于 ${formatDate(latestVersion.releaseDate, true)}` : ''}
                    {inReview.length ? ` · ${inReview.length} 个在评审` : ''}
                  </span>
                </div>
                <span className="inline-flex h-[62px] w-[62px] shrink-0 items-center justify-center rounded-[18px] border border-[var(--accent-100)] bg-[var(--surface)] text-[color:var(--accent-700)] shadow-[0_8px_18px_rgba(29,90,70,0.08)] max-[561px]:h-[50px] max-[561px]:w-[50px] max-[561px]:rounded-[14px]">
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
              <div className="grid grid-cols-4 gap-[10px] max-[781px]:grid-cols-2 max-[561px]:grid-cols-1">
                <div className="flex min-w-0 flex-col gap-[4px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[13px] py-[12px]">
                  <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">供应商</span>
                  <strong className="truncate text-[11px] font-semibold text-[color:var(--ink-800)]">{software.vendor || '未填写'}</strong>
                </div>
                <div className="flex min-w-0 flex-col gap-[4px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[13px] py-[12px]">
                  <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">软件类别</span>
                  <strong className="truncate text-[11px] font-semibold text-[color:var(--ink-800)]">{software.category}</strong>
                </div>
                <div className="flex min-w-0 flex-col gap-[4px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[13px] py-[12px]">
                  <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">授权方式</span>
                  <strong className="truncate text-[11px] font-semibold text-[color:var(--ink-800)]">{software.licenseType}</strong>
                </div>
                <div className="flex min-w-0 flex-col gap-[4px] rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-[13px] py-[12px]">
                  <span className="text-[length:var(--text-meta)] text-[color:var(--ink-400)]">授权到期日</span>
                  <strong
                    className={`truncate text-[11px] font-semibold ${
                      !isRetired && (software.licenseExpired || software.licenseExpiring)
                        ? software.licenseExpired
                          ? 'text-danger'
                          : 'text-[color:var(--warning-700)]'
                        : 'text-[color:var(--ink-800)]'
                    }`}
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
                  <h2 className="panel-title">版本评审与生效</h2>
                  {versions.length > 0 && (
                    <span className="detail-card-head-count">{versions.length} 个版本</span>
                  )}
                </div>
                <p>
                  {inReview.length
                    ? `${inReview.length} 个版本处于评审流程中：按角色顺序逐节点评审，通过后登记生效，再由升级发布安排现场部署。`
                    : '新版本发起评审后，按测试工程师、工控软件室主任、工艺、设备、总经理等角色顺序评审，全部通过后登记生效，再创建升级发布（现场部署）。'}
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
                  description="提交新版本后会按角色顺序发起评审，全部通过即登记生效；现场部署由升级发布安排。"
                  action={
                    !isRetired ? (
                      <button className="btn btn-primary btn-sm" onClick={() => setVersionOpen(true)}>
                        提交版本评审
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <div className="pt-[12px]">
                {versions.map((version, index) => {
                  const isCurrent =
                    version.status === 'released' && version.version === software.currentVersion;
                  const inFlow =
                    version.status === 'pending' ||
                    version.status === 'reviewing' ||
                    version.status === 'approved';
                  const history = version.reviews ?? [];
                  const isLast = index === versions.length - 1;
                  const reviewCard =
                    version.status === 'pending' ||
                    version.status === 'reviewing' ||
                    version.status === 'approved' ||
                    version.status === 'rejected';
                  const contentClass = reviewCard
                    ? `min-w-0 flex-1 rounded-[10px] border px-[14px] py-[12px] ${
                        version.status === 'approved'
                          ? 'border-[var(--info-100)] bg-[var(--info-50)]'
                          : version.status === 'rejected'
                            ? 'border-[var(--danger-100)] bg-[var(--danger-50)]'
                            : 'border-[var(--warning-100)] bg-[var(--warning-50)]'
                      }`
                    : `min-w-0 flex-1 ${isLast ? 'pb-[2px]' : 'pb-[20px]'}`;
                  return (
                    <div className="flex gap-[12px]" key={version.id}>
                      <div className="flex w-[22px] shrink-0 flex-col items-center">
                        <span
                          className={`inline-flex h-[20px] w-[20px] items-center justify-center rounded-full border border-[var(--line-strong)] bg-[var(--surface)] text-[color:var(--ink-400)] ${
                            isCurrent
                              ? '!border-[var(--accent-600)] !bg-[var(--accent-700)] !text-white shadow-[0_0_0_4px_var(--accent-50)]'
                              : ''
                          } ${
                            inFlow
                              ? '!border-[var(--warning-100)] !bg-[var(--warning-50)] !text-[color:var(--warning-700)]'
                              : ''
                          }`}
                        >
                          {isCurrent && <Check size={11} />}
                        </span>
                        {index < versions.length - 1 && <span className="my-[5px] min-h-[18px] w-px flex-1 bg-[var(--line)]" />}
                      </div>
                      <div className={contentClass}>
                        <div className="flex items-center justify-between gap-[14px] max-[561px]:flex-col max-[561px]:items-start max-[561px]:gap-[3px]">
                          <div className="flex min-w-0 items-center gap-[8px]">
                            <strong className="text-[14px] [font-family:var(--font-display)] [font-weight:650] tracking-[-0.015em] text-[color:var(--ink-900)]">
                              <Link
                                to={`/software/${software.id}?version=${version.id}`}
                                className="text-[color:var(--ink-900)] no-underline hover:text-[color:var(--accent-700)]"
                                title={`查看版本 v${version.version} 的链路关系`}
                              >
                                v{version.version}
                              </Link>
                            </strong>
                            {isCurrent && <span className="inline-flex h-[22px] items-center rounded-[4px] border border-[var(--accent-100)] bg-[var(--accent-50)] px-[6px] text-[length:var(--text-meta)] font-semibold text-[color:var(--accent-700)]">当前版本</span>}
                            <SoftwareVersionStatusBadge status={version.status} />
                          </div>
                          <span className="shrink-0 text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                            {inFlow
                              ? `计划 ${formatDate(version.releaseDate, true)}`
                              : formatDate(version.releaseDate, true)}
                          </span>
                        </div>
                        <p className="mt-[5px] whitespace-pre-line text-[length:var(--text-meta)] leading-[1.7] text-[color:var(--ink-500)]">{version.notes || '未填写版本说明'}</p>

                        {features?.upgradeArtifact !== false && (
                          <div className="mt-[8px] flex flex-wrap items-center gap-[8px]">
                            <button
                              type="button"
                              className="inline-flex items-center gap-[5px] rounded-[7px] border border-[var(--line)] bg-[var(--surface)] px-[8px] py-[4px] text-[length:var(--text-meta)] font-semibold text-[color:var(--ink-700)] transition-colors hover:border-[var(--accent-500)] hover:text-[color:var(--accent-800)]"
                              onClick={() => setArtifactVersion(version)}
                            >
                              <FileArchive size={13} />
                              制品 {version.artifacts?.artifactCount ?? 0}
                              {version.artifacts?.artifactCount
                                ? ` · 已签名 ${version.artifacts.signedCount} · ${formatBytes(version.artifacts.sizeBytes)}`
                                : ' · 待上传'}
                            </button>
                            {version.releases?.releaseCount ? (
                              <Link
                                to={`/upgrade/releases?q=${encodeURIComponent(version.releases.latestRelease?.code || '')}`}
                                className="inline-flex items-center gap-[5px] rounded-[7px] border border-[var(--accent-100)] bg-[var(--accent-50)] px-[8px] py-[4px] text-[length:var(--text-meta)] font-semibold text-[color:var(--accent-700)] no-underline"
                              >
                                <Rocket size={13} />
                                升级发布 {version.releases.releaseCount}
                                {version.releases.latestRelease
                                  ? ` · ${version.releases.latestRelease.statusLabel}`
                                  : ''}
                              </Link>
                            ) : null}
                          </div>
                        )}

                        {(version.risk || version.rollback) && (
                          <div className="mt-[10px] grid gap-[8px]">
                            {version.risk && (
                              <div className="rounded-[8px] border border-[var(--line)] bg-[rgba(255,255,255,0.72)] px-[10px] py-[8px]">
                                <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[color:var(--ink-400)]">风险与影响</span>
                                <p className="mt-[2px] text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-600)]">{version.risk}</p>
                              </div>
                            )}
                            {version.rollback && (
                              <div className="rounded-[8px] border border-[var(--line)] bg-[rgba(255,255,255,0.72)] px-[10px] py-[8px]">
                                <span className="text-[length:var(--text-meta)] font-semibold tracking-[0.06em] text-[color:var(--ink-400)]">回滚方案</span>
                                <p className="mt-[2px] text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-600)]">{version.rollback}</p>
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
                            <div
                              className={`mt-[10px] rounded-r-[6px] border-l-2 bg-[rgba(255,255,255,0.72)] py-[8px] pl-[12px] pr-[10px] ${
                                version.status === 'rejected'
                                  ? 'border-l-[var(--danger-500)]'
                                  : version.status === 'approved'
                                    ? 'border-l-[var(--info-500)]'
                                    : 'border-l-[var(--warning-500)]'
                              }`}
                            >
                              <span className="text-[length:var(--text-meta)] font-semibold text-[color:var(--ink-400)]">{version.reviewer || '评审人'} · 评审意见</span>
                              <p className="mt-[2px] text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-700)]">{version.reviewNote}</p>
                            </div>
                          )
                        )}

                        {history.length > 1 && (
                          <p className="mt-[7px] text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                            该版本共有 {history.length} 次评审流程，当前展示最近一次记录。
                          </p>
                        )}

                        <div className="mt-[10px] flex flex-wrap items-center justify-between gap-[12px]">
                          <span className="inline-flex items-center gap-[6px] text-[length:var(--text-meta)] text-[color:var(--ink-400)]">
                            <Avatar name={version.operator} size={20} />
                            {version.operator} {version.status === 'released' ? '确认生效' : '提交'}
                          </span>
                          <div className="flex flex-wrap items-center gap-[8px]">
                            {version.status === 'reviewing' && version.review?.activeNode && (
                              <span className="inline-flex items-center gap-[4px] rounded-full border border-[var(--warning-100)] bg-[var(--warning-50)] px-[8px] py-[3px] text-[length:var(--text-meta)] font-semibold text-[color:var(--warning-700)]">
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
                                <Rocket size={13} /> 确认生效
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
      </div>

      <TraceLinksPanel
        type="software"
        id={software.id}
        title="软件链路关系"
        types="project,version,requirement,issue"
      />
      {versionEntity && (
        <TraceLinksPanel
          type="version"
          id={versionEntity.id}
          title={`版本 v${versionEntity.version} 链路关系`}
          types="software,project,requirement,issue,approval"
          className="mt-[18px]"
        />
      )}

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
      <ArtifactDrawer
        open={Boolean(artifactVersion)}
        softwareId={software.id}
        version={artifactVersion}
        canManage={can('upgrade:artifact')}
        onClose={() => setArtifactVersion(null)}
        onChanged={reload}
      />
    </div>
  );
}
