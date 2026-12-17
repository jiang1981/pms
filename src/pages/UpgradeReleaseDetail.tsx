import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Clock3,
  History,
  Pause,
  Play,
  Rocket,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Undo2
} from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { formatDateTime } from '../lib/format';
import {
  approvalStatusLabel,
  artifactStatusLabel,
  channelLabel,
  formatBytes,
  friendlyError,
  gateIssueText,
  pointerStatusLabel,
  projectStatusLabel,
  releaseStatus,
  shortSha,
  strategyLabel,
  OVERRIDE_HINT
} from '../lib/upgrade';
import type { UpgradeGate, UpgradeRelease } from '../lib/upgrade-types';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Select } from '../components/ui/select';
import { ConfirmDialog, ErrorBlock, LoadingBlock, PageHeader, FormField } from '../components/ui';
import { useToast } from '../components/Toast';

type ActionType = 'submit' | 'withdraw' | 'deploy' | 'rollout' | 'pause' | 'resume' | 'rollback';

export default function UpgradeReleaseDetail() {
  const { id } = useParams();
  const { toast } = useToast();
  const { can, features } = useSession();
  const { data, loading, error, reload } = useApi(() => api.getUpgradeRelease(id!), [id]);
  const [action, setAction] = useState<ActionType | null>(null);
  const [busy, setBusy] = useState(false);
  const [rolloutDraft, setRolloutDraft] = useState(0);
  const [override, setOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [rollbackTarget, setRollbackTarget] = useState('');
  const [rollbackOptions, setRollbackOptions] = useState<UpgradeRelease[]>([]);
  const [reason, setReason] = useState('');

  const release = data?.release || null;
  useEffect(() => {
    if (release) setRolloutDraft(release.rolloutPercent);
  }, [release]);

  useEffect(() => {
    if (action !== 'rollback' || !release) return;
    api
      .getUpgradeReleases({ softwareId: release.softwareId, size: 200 })
      .then((payload) =>
        setRollbackOptions(
          payload.releases.filter(
            (item) =>
              item.id !== release.id &&
              ['approved', 'deploying', 'paused', 'completed', 'rolled_back'].includes(item.status)
          )
        )
      )
      .catch(() => setRollbackOptions([]));
  }, [action, release]);

  const gate: UpgradeGate | null = useMemo(() => {
    if (!release) return null;
    if (data?.gatePreview) return data.gatePreview;
    const stored = release.projectGate as unknown as Partial<UpgradeGate> | null;
    return stored && Array.isArray(stored.errors) ? (stored as UpgradeGate) : null;
  }, [data, release]);

  if (loading && !data) {
    return (
      <div className="page up-page">
        <LoadingBlock label="正在加载发布详情…" />
      </div>
    );
  }
  if (error || !data || !release) {
    return (
      <div className="page up-page">
        <Link to="/upgrade/releases" className="back-link">
          <ArrowLeft size={14} /> 返回升级发布
        </Link>
        <ErrorBlock message={error ? friendlyError(error) : '发布单不存在'} onRetry={reload} />
      </div>
    );
  }

  const meta = releaseStatus(release.status);
  const approvalStatus = release.approvalStatus || String(release.approvalSnapshot?.status || '');
  const canRelease = can('upgrade:release');
  const canRollback = can('upgrade:rollback');
  const editable = ['draft', 'rejected', 'withdrawn'].includes(release.status);
  const flags = {
    release: features?.upgradeRelease !== false,
    rollback: features?.upgradeRollback !== false,
    range: features?.upgradeRange !== false
  };
  // 服务端 capabilities 优先；旧响应按状态兜底
  const fallbackCaps = {
    submit: editable,
    withdraw: ['pending_approval', 'approved'].includes(release.status),
    deploy: release.status === 'approved',
    pause: release.status === 'deploying',
    resume: release.status === 'paused',
    rollout: release.status === 'deploying',
    rollback: ['deploying', 'paused'].includes(release.status)
  };
  const caps = data.capabilities;
  const allow = (key: keyof typeof fallbackCaps) =>
    flags.release && (caps ? caps[key] !== false : fallbackCaps[key]) && (key !== 'rollback' || flags.rollback);
  const reasonOf = (key: keyof typeof fallbackCaps) => {
    if (key === 'rollback' && !flags.rollback) return '回滚功能已关闭（PMS_P5_ROLLBACK=0）';
    return caps?.reasons?.[key] || '';
  };

  const closeAction = () => {
    if (busy) return;
    setAction(null);
    setOverride(false);
    setOverrideReason('');
    setReason('');
    setRollbackTarget('');
  };

  const runAction = async () => {
    if (!action) return;
    setBusy(true);
    try {
      if (action === 'submit') {
        await api.submitUpgradeRelease(release.id, { reason: reason.trim() || undefined });
        toast('发布单已提交审批');
      } else if (action === 'withdraw') {
        await api.withdrawUpgradeRelease(release.id, { reason: reason.trim() || undefined });
        toast('发布单已撤回');
      } else if (action === 'deploy') {
        await api.deployUpgradeRelease(release.id, {
          override: override || undefined,
          overrideReason: overrideReason.trim() || undefined
        });
        toast('发布已进入灰度');
      } else if (action === 'rollout') {
        await api.rolloutUpgradeRelease(release.id, {
          percent: rolloutDraft,
          reason: reason.trim() || undefined
        });
        toast(`灰度比例已调整为 ${rolloutDraft}%`);
      } else if (action === 'pause') {
        await api.pauseUpgradeRelease(release.id, { reason: reason.trim() || undefined });
        toast('发布已暂停');
      } else if (action === 'resume') {
        await api.resumeUpgradeRelease(release.id, { reason: reason.trim() || undefined });
        toast('发布已恢复');
      } else if (action === 'rollback') {
        if (!rollbackTarget) {
          toast('请选择回滚目标发布');
          setBusy(false);
          return;
        }
        await api.rollbackUpgradeRelease(release.id, {
          targetReleaseId: Number(rollbackTarget),
          reason: reason.trim() || undefined
        });
        toast('回滚发布已创建');
      }
      setAction(null);
      setOverride(false);
      setOverrideReason('');
      setReason('');
      setRollbackTarget('');
      reload();
    } catch (requestError) {
      toast(friendlyError(requestError) || '操作失败');
      // 失败时不显示未生效的草稿比例，回到服务端当前值
      if (action === 'rollout') setRolloutDraft(release.rolloutPercent);
    } finally {
      setBusy(false);
    }
  };

  const actionTitle: Record<ActionType, string> = {
    submit: '提交发布审批？',
    withdraw: '撤回发布单？',
    deploy: '开始灰度部署？',
    rollout: '调整灰度比例？',
    pause: '暂停灰度？',
    resume: '恢复灰度？',
    rollback: '创建回滚发布？'
  };

  const actionDescription: Record<ActionType, string> = {
    submit: `将按 upgradePublish 流程发起审批：发布负责人 → 质量评审 → 发布经理。审批通过后通道、平台与灰度上限将被冻结。`,
    withdraw: '发布单将退回草稿，已提交的审批实例会被撤回；现场设备不会收到该发布。',
    deploy: `将 ${release.code} 的通道指针切到 v${release.version}，设备 check 后会开始下载。当前灰度 ${release.rolloutPercent}%，审批上限 ${release.approvedMaxPercent}%。`,
    rollout: `灰度比例从 ${release.rolloutPercent}% 调整为 ${rolloutDraft}%；只影响后续 check 的设备，不会撤回已升级设备。`,
    pause: '暂停后设备 check 不再返回新部署，已下载的设备仍会完成安装；恢复后继续放量。',
    resume: `恢复后继续按 ${release.rolloutPercent}% 灰度放量，设备下次 check 会重新拿到部署。`,
    rollback: '回滚目标必须已审批通过：系统会基于目标版本的已审批制品直接创建回滚发布并切换通道指针，不再重复审批；设备下次 check 会收到降级包。'
  };

  return (
    <div className="page up-page">
      <Link to="/upgrade/releases" className="back-link">
        <ArrowLeft size={14} /> 返回升级发布
      </Link>
      <PageHeader
        eyebrow={
          <span className="inline-flex items-center gap-2">
            <Badge tone={meta.tone}>{meta.label}</Badge>
            <span className="up-code">{release.code}</span>
          </span>
        }
        title={`${release.softwareName} · v${release.version}`}
        description={
          <span>
            {channelLabel(release.channel)} / {release.platform} · {strategyLabel(release.strategy)} · 灰度 {release.rolloutPercent}%
            {release.statusReason ? ` · ${release.statusReason}` : ''}
          </span>
        }
        actions={
          <>
            <Button asChild variant="secondary">
              <Link to={`/upgrade/coverage?release=${release.id}`}>
                <BarChart3 size={15} />
                覆盖看板
              </Link>
            </Button>
            {canRelease && allow('submit') && (
              <Button variant="primary" onClick={() => setAction('submit')}>
                <Send size={15} />
                提交审批
              </Button>
            )}
            {canRelease && allow('withdraw') && (
              <Button variant="danger-ghost" onClick={() => setAction('withdraw')}>
                <Undo2 size={15} />
                撤回
              </Button>
            )}
            {canRelease && allow('deploy') && (
              <Button variant="primary" onClick={() => setAction('deploy')}>
                <Rocket size={15} />
                部署
              </Button>
            )}
            {canRelease && allow('pause') && (
              <Button variant="secondary" onClick={() => setAction('pause')}>
                <Pause size={15} />
                暂停
              </Button>
            )}
            {canRelease && allow('resume') && (
              <Button variant="primary" onClick={() => setAction('resume')}>
                <Play size={15} />
                恢复
              </Button>
            )}
            {canRollback && flags.rollback && (
              <Button
                variant="danger-ghost"
                disabled={!allow('rollback')}
                title={reasonOf('rollback') || '创建回滚发布'}
                onClick={() => allow('rollback') && setAction('rollback')}
              >
                <RotateCcw size={15} />
                回滚
              </Button>
            )}
          </>
        }
      />

      {features?.upgradeRelease === false && (
        <div className="up-alert mb-[12px]" data-tone="info">
          <ShieldAlert size={16} />
          升级发布当前已关闭（PMS_P5_RELEASE=0），只能查看历史发布，不能提交、部署或放量。
        </div>
      )}

      <div className="up-detail-layout">
        <div className="up-stack">
          <section className="up-card">
            <div className="up-card-head">
              <h2>发布字段</h2>
              <span className="sub">审批通过后通道、平台、制品与灰度上限冻结</span>
            </div>
            <div className="up-card-body">
              <dl className="up-kv">
                <dt>发布编号</dt>
                <dd>{release.code}</dd>
                <dt>软件</dt>
                <dd>
                  <Link to={`/software/${release.softwareId}`} className="text-[var(--accent-700)] no-underline hover:underline">
                    {release.softwareCode} · {release.softwareName}
                  </Link>
                </dd>
                <dt>版本</dt>
                <dd>
                  v{release.version}
                  <Badge tone={release.versionStatus === 'released' ? 'success' : 'info'} className="ml-2">
                    {release.versionStatus === 'released' ? '已发布' : '已评审'}
                  </Badge>
                </dd>
                <dt>通道 / 平台</dt>
                <dd>{channelLabel(release.channel)} / {release.platform}</dd>
                <dt>灰度策略</dt>
                <dd>
                  {strategyLabel(release.strategy)} · 当前 {release.rolloutPercent}% · 审批上限 {release.approvedMaxPercent}%
                </dd>
                <dt>项目</dt>
                <dd>
                  {release.projectId ? (
                    <Link to={`/projects/${release.projectId}`} className="text-[var(--accent-700)] no-underline hover:underline">
                      {release.projectCode} · {release.projectName}
                    </Link>
                  ) : (
                    '未关联项目'
                  )}
                </dd>
                <dt>最低基线</dt>
                <dd>{release.minVersion || '未设置'}</dd>
                <dt>强制升级</dt>
                <dd>{release.mandatory ? '是' : '否'}</dd>
                <dt>创建</dt>
                <dd>{release.createdBy || '—'} · {formatDateTime(release.createdAt)}</dd>
                {release.startedAt && (
                  <>
                    <dt>开始</dt>
                    <dd>{formatDateTime(release.startedAt)}</dd>
                  </>
                )}
                {release.completedAt && (
                  <>
                    <dt>完成</dt>
                    <dd>{formatDateTime(release.completedAt)}</dd>
                  </>
                )}
              </dl>
              {release.releaseNotes && (
                <div className="mt-[12px] rounded-[9px] border border-[var(--line)] bg-[var(--surface-soft)] p-[10px]">
                  <span className="up-muted">发布说明</span>
                  <p className="mt-[3px] whitespace-pre-line text-[12px] leading-[1.7] text-[var(--ink-700)]">
                    {release.releaseNotes}
                  </p>
                </div>
              )}
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-head">
              <h2>门禁结果</h2>
              <span className="sub">{gate?.checkedAt ? `检查于 ${formatDateTime(gate.checkedAt)}` : '部署前会重新检查'}</span>
            </div>
            <div className="up-card-body">
              <div className="up-gate-list mb-[12px]">
                <GateLine
                  tone={release.projectStatus === 'completed' ? 'success' : release.projectId ? 'warning' : 'neutral'}
                  label="项目完成"
                  text={
                    gate?.project || release.projectId
                      ? `${release.projectCode || gate?.project?.code || ''} · ${release.projectName || gate?.project?.name || ''}（${projectStatusLabel(release.projectStatus || gate?.project?.status || '')}）`
                      : '未关联项目，按版本级门禁放行'
                  }
                />
                <GateLine
                  tone={gate?.closeCheck ? (gate.closeCheck.ok ? 'success' : 'danger') : 'neutral'}
                  label="任务验收"
                  text={
                    gate?.closeCheck
                      ? gate.closeCheck.ok
                        ? '叶子任务已全部验收'
                        : '存在未验收任务或未关闭 Issue'
                      : release.projectId
                        ? '部署前重新检查'
                        : '未关联项目，跳过任务验收'
                  }
                />
                <GateLine
                  tone={gate?.closeCheck ? (gate.closeCheck.ok ? 'success' : 'danger') : 'neutral'}
                  label="结项检查"
                  text={
                    gate?.closeCheck
                      ? gate.closeCheck.ok
                        ? '结项检查通过'
                        : `${gate.closeCheck.errors.length} 项结项 error`
                      : release.projectId
                        ? '部署前重新检查'
                        : '未关联项目，跳过结项检查'
                  }
                />
                <GateLine
                  tone={release.versionStatus === 'approved' || release.versionStatus === 'released' ? 'success' : 'danger'}
                  label="版本评审"
                  text={release.versionStatus === 'approved' || release.versionStatus === 'released' ? '版本已评审通过' : '版本未通过评审'}
                />
                <GateLine
                  tone={release.artifact?.signature ? 'success' : 'warning'}
                  label="制品签名"
                  text={
                    release.artifact
                      ? release.artifact.signature
                        ? `已签名（${release.artifact.signatureAlgo}）`
                        : '未签名；stable 通道要求签名'
                      : '未绑定制品'
                  }
                />
              </div>
              {gate ? (
                <>
                  {gate.errors.map((issue) => (
                    <div className="up-gate-item mb-[6px]" data-tone="danger" key={`${issue.code}-${issue.message}`}>
                      <AlertTriangle size={14} />
                      <span>
                        <b>{issue.code}</b> · {gateIssueText(issue)}
                        {issue.overridable ? '（可申请门禁例外）' : ''}
                      </span>
                    </div>
                  ))}
                  {gate.warnings.map((issue) => (
                    <div className="up-gate-item mb-[6px]" data-tone="warning" key={`${issue.code}-${issue.message}`}>
                      <AlertTriangle size={14} />
                      <span>{gateIssueText(issue)}</span>
                    </div>
                  ))}
                  {gate.ok && !gate.warnings.length && (
                    <div className="up-gate-item" data-tone="success">
                      <CheckCircle2 size={14} />
                      <span>所有门禁通过，可以部署。</span>
                    </div>
                  )}
                  {gate.override.allowed && (
                    <div className="up-alert mt-[10px]" data-tone="info">
                      <ShieldCheck size={15} />
                      该项目仅“任务全部验收、只差结项”，可在部署时申请门禁例外；仍需填写原因并走审批。
                    </div>
                  )}
                </>
              ) : (
                <p className="up-muted">发布已进入部署阶段，部署前门禁已通过并冻结；如需重新检查请先回滚或新建发布。</p>
              )}
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-head">
              <h2>审批流</h2>
              <span className="sub">
                {approvalStatusLabel(approvalStatus)} · 有效期至{' '}
                {release.approvalExpiresAt ? formatDateTime(release.approvalExpiresAt) : '—'}
              </span>
            </div>
            <div className="up-card-body">
              <div className="up-gate-list">
                <GateLine
                  tone={approvalStatus === 'approved' ? 'success' : approvalStatus ? 'warning' : 'neutral'}
                  label="审批状态"
                  text={
                    approvalStatus === 'approved'
                      ? '审批已通过，通道与灰度上限已冻结'
                      : approvalStatus === 'running'
                        ? `审批中 · 当前节点「${data.approvalNode?.label || data.approval?.currentStepKey || '处理'}」${
                            data.approvalNode?.reviewers?.length
                              ? ` · 审批人 ${data.approvalNode.reviewers.join('、')}`
                              : ''
                          }`
                        : release.approvalInstanceId
                          ? `实例${approvalStatusLabel(approvalStatus)}`
                          : '尚未发起 upgradePublish 审批'
                  }
                />
                <GateLine
                  tone={release.approvalInstanceId ? 'info' : 'neutral'}
                  label="审批实例"
                  text={
                    release.approvalInstanceId
                      ? `#${release.approvalInstanceId}${data.approval?.initiator ? ` · 发起人 ${data.approval.initiator}` : ''}`
                      : '—'
                  }
                />
              </div>
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-head">
              <h2>制品冻结信息</h2>
              <span className="sub">设备下载与发布使用同一 SHA-256</span>
            </div>
            <div className="up-card-body">
              {release.artifact ? (
                <dl className="up-kv">
                  <dt>文件名</dt>
                  <dd>{release.artifact.fileName}</dd>
                  <dt>大小</dt>
                  <dd>{formatBytes(release.artifact.sizeBytes)}</dd>
                  <dt>平台</dt>
                  <dd>{release.artifact.platform}</dd>
                  <dt>SHA-256</dt>
                  <dd className="up-code">{shortSha(release.artifact.sha256)}</dd>
                  <dt>签名</dt>
                  <dd>{release.artifact.signature ? `已签名（${release.artifact.signatureAlgo}）` : '未签名'}</dd>
                  <dt>状态</dt>
                  <dd>{artifactStatusLabel(release.artifact.status)}</dd>
                </dl>
              ) : (
                <p className="up-muted">该发布未绑定制品，无法部署。</p>
              )}
            </div>
          </section>
        </div>

        <aside className="up-stack">
          <section className="up-card">
            <div className="up-card-head">
              <h3>灰度控制</h3>
              <Badge tone={release.status === 'paused' ? 'warning' : 'success'}>{meta.label}</Badge>
            </div>
            <div className="up-card-body">
              <div className="up-rollout-value">
                <strong>{rolloutDraft}%</strong>
                <span>审批上限 {release.approvedMaxPercent}%</span>
              </div>
              <div className="up-meter" data-tone={rolloutDraft >= release.approvedMaxPercent ? 'warning' : undefined}>
                <span style={{ width: `${Math.min(100, rolloutDraft)}%` }} />
              </div>
              {flags.range ? (
                <input
                  type="range"
                  className="up-range mt-[12px]"
                  min={release.rolloutPercent}
                  max={Math.max(release.rolloutPercent, release.approvedMaxPercent)}
                  value={rolloutDraft}
                  disabled={!allow('rollout') || !canRelease}
                  onChange={(event) => setRolloutDraft(Number(event.target.value))}
                />
              ) : (
                <p className="up-muted mt-[12px]">连续滑块已关闭（PMS_P5_RANGE=0），仅支持预设值。</p>
              )}
              <div className="up-presets mt-[10px]">
                {[5, 25, 50, 100].map((preset) => (
                  <Button
                    key={preset}
                    variant="secondary"
                    size="sm"
                    disabled={
                      preset < release.rolloutPercent ||
                      preset > release.approvedMaxPercent ||
                      !canRelease ||
                      !allow('rollout')
                    }
                    onClick={() => setRolloutDraft(preset)}
                  >
                    {preset}%
                  </Button>
                ))}
              </div>
              <Button
                variant="primary"
                className="mt-[10px] w-full"
                disabled={!canRelease || !allow('rollout') || rolloutDraft === release.rolloutPercent}
                title={reasonOf('rollout') || '应用灰度比例'}
                onClick={() => allow('rollout') && setAction('rollout')}
              >
                应用灰度比例
              </Button>
              {reasonOf('rollout') ? (
                <p className="up-muted mt-[8px]">{reasonOf('rollout')}</p>
              ) : (
                <p className="up-muted mt-[8px]">只增不减；不能超过审批上限；调整后立即影响后续 check 的设备。</p>
              )}
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-head">
              <h3>通道指针</h3>
            </div>
            <div className="up-card-body">
              {data.channelPointer ? (
                <dl className="up-kv">
                  <dt>通道</dt>
                  <dd>{channelLabel(data.channelPointer.channel)}</dd>
                  <dt>平台</dt>
                  <dd>{data.channelPointer.platform}</dd>
                  <dt>指向</dt>
                  <dd>#{data.channelPointer.releaseId} · v{data.channelPointer.version}</dd>
                  <dt>状态</dt>
                  <dd>{pointerStatusLabel(data.channelPointer.status)}</dd>
                  <dt>更新</dt>
                  <dd>{formatDateTime(data.channelPointer.updatedAt)}</dd>
                </dl>
              ) : (
                <p className="up-muted">当前没有 active 通道指针；部署后生成。</p>
              )}
            </div>
          </section>

          <section className="up-card">
            <div className="up-card-head">
              <h3>操作提示</h3>
            </div>
            <div className="up-card-body up-muted">
              <p className="mt-0 inline-flex items-center gap-[6px]">
                <Clock3 size={13} /> 所有操作都会写审计与升级事件。
              </p>
              <p className="inline-flex items-center gap-[6px]">
                <History size={13} /> 回滚基于已审批目标制品直接生成回滚发布并切换通道指针，不再重复审批。
              </p>
              <Link to={`/upgrade/coverage?release=${release.id}`} className="inline-flex items-center gap-[5px] text-[var(--accent-700)] no-underline">
                <BarChart3 size={13} /> 查看覆盖与设备明细
              </Link>
            </div>
          </section>
        </aside>
      </div>

      <ConfirmDialog
        open={Boolean(action)}
        onClose={closeAction}
        onConfirm={runAction}
        title={action ? actionTitle[action] : ''}
        description={action ? actionDescription[action] : ''}
        confirmText={
          action === 'pause'
            ? '暂停灰度'
            : action === 'rollback'
              ? '创建回滚'
              : action === 'withdraw'
                ? '撤回发布'
                : action === 'deploy'
                  ? '开始部署'
                  : action === 'rollout'
                    ? '应用比例'
                    : action === 'resume'
                      ? '恢复灰度'
                      : '提交审批'
        }
        tone={action === 'withdraw' || action === 'pause' || action === 'rollback' ? 'danger' : 'primary'}
        loading={busy}
        confirmDisabled={
          (action === 'rollback' && !rollbackTarget) ||
          ((action === 'pause' || action === 'withdraw') && reason.trim().length < 2) ||
          (action === 'deploy' &&
            Boolean(gate?.errors.length) &&
            (!override || overrideReason.trim().length < 5))
        }
      >
        {action === 'deploy' && gate && (
          <div className="grid gap-[8px]">
            {gate.errors.length > 0 && (
              <div className="up-alert" data-tone="danger">
                <ShieldAlert size={15} />
                <span>
                  门禁未通过：{gate.errors.slice(0, 3).map((item) => gateIssueText(item)).join('；')}
                </span>
              </div>
            )}
            {gate.override.allowed ? (
              <>
                <label className="up-switch">
                  <input
                    type="checkbox"
                    checked={override}
                    onChange={(event) => setOverride(event.target.checked)}
                  />
                  申请门禁例外（仅“任务全验收、只差结项”）
                </label>
                {override && (
                  <FormField label="override 原因">
                    <textarea
                      className="min-h-[70px] w-full rounded-[9px] border border-[var(--field-line)] bg-[var(--field-bg)] px-[11px] py-[8px] text-[12px]"
                      value={overrideReason}
                      onChange={(event) => setOverrideReason(event.target.value)}
                      placeholder={OVERRIDE_HINT}
                    />
                  </FormField>
                )}
              </>
            ) : (
              gate.errors.length > 0 && (
                <p className="up-muted">当前不满足 override 条件，需先完成项目验收与结项。</p>
              )
            )}
          </div>
        )}
        {action === 'rollout' && (
          <div className="up-alert" data-tone="info">
            <AlertTriangle size={15} />
            调整后将立即影响设备 check；审批上限为 {release.approvedMaxPercent}%。
          </div>
        )}
        {action === 'rollback' && (
          <div className="grid gap-[8px]">
            <FormField label="回滚目标发布">
              <Select
                value={rollbackTarget}
                options={rollbackOptions.map((item) => ({
                  value: String(item.id),
                  label: `${item.code} · v${item.version} · ${releaseStatus(item.status).label}`
                }))}
                onChange={setRollbackTarget}
                placeholder={rollbackOptions.length ? '选择已审批的历史发布' : '没有可回滚的历史发布'}
                ariaLabel="回滚目标发布"
              />
            </FormField>
            <FormField label="回滚原因（可选）">
              <textarea
                className="min-h-[60px] w-full rounded-[9px] border border-[var(--field-line)] bg-[var(--field-bg)] px-[11px] py-[8px] text-[12px]"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="说明现场问题与回滚范围"
              />
            </FormField>
          </div>
        )}
        {(action === 'pause' || action === 'withdraw' || action === 'submit') && (
          <FormField
            label={
              action === 'pause'
                ? '暂停原因（必填，至少 2 个字）'
                : action === 'withdraw'
                  ? '撤回原因（必填，至少 2 个字）'
                  : '说明（可选）'
            }
          >
            <textarea
              className="min-h-[60px] w-full rounded-[9px] border border-[var(--field-line)] bg-[var(--field-bg)] px-[11px] py-[8px] text-[12px]"
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
              }}
              placeholder={
                action === 'pause'
                  ? '说明暂停原因，会写入发布状态与审计'
                  : action === 'withdraw'
                    ? '说明撤回原因，会退回草稿并撤回审批'
                    : '会写入审批说明（可选）'
              }
            />
            {(action === 'pause' || action === 'withdraw') && reason.trim().length < 2 && (
              <p className="up-muted mt-[6px]">请至少填写 2 个字的原因，提交按钮才会可用。</p>
            )}
          </FormField>
        )}
      </ConfirmDialog>
    </div>
  );
}

function GateLine({ tone, label, text }: { tone: string; label: string; text: string }) {
  return (
    <div className="up-gate-item" data-tone={tone}>
      {tone === 'success' ? <CheckCircle2 size={14} /> : tone === 'danger' ? <ShieldAlert size={14} /> : <AlertTriangle size={14} />}
      <span>
        <b>{label}</b> · {text}
      </span>
    </div>
  );
}
