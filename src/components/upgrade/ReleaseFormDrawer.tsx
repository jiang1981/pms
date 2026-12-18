import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { CHANNEL_OPTIONS, formatBytes, friendlyError, gateIssueText, shortSha } from '../../lib/upgrade';
import type { ControlSoftware, SoftwareVersion } from '../../lib/types';
import type { P5Artifact, UpgradeGate } from '../../lib/upgrade-types';
import Drawer from '../Drawer';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { ConfirmDialog, FormField } from '../ui';
import { useToast } from '../Toast';

const STRATEGIES = [
  { value: 'percentage', label: '按百分比分桶' },
  { value: 'device_group', label: '按设备组' },
  { value: 'allowlist', label: '按白名单' }
];

export default function ReleaseFormDrawer({
  open,
  onClose,
  onCreated
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const { toast } = useToast();
  const [softwareList, setSoftwareList] = useState<ControlSoftware[]>([]);
  const [softwareId, setSoftwareId] = useState('');
  const [detail, setDetail] = useState<ControlSoftware | null>(null);
  const [versionId, setVersionId] = useState('');
  const [artifacts, setArtifacts] = useState<P5Artifact[]>([]);
  const [artifactId, setArtifactId] = useState('');
  const [channel, setChannel] = useState('stable');
  const [strategy, setStrategy] = useState('percentage');
  const [rolloutPercent, setRolloutPercent] = useState('0');
  const [minVersion, setMinVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [preflight, setPreflight] = useState<UpgradeGate | null>(null);
  const [preflightError, setPreflightError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    api
      .getSoftware({})
      .then((payload) => setSoftwareList(payload.software))
      .catch((requestError: ApiError) => setError(requestError.message));
  }, [open]);

  useEffect(() => {
    if (!softwareId) {
      setDetail(null);
      setVersionId('');
      return;
    }
    setDetail(null);
    setVersionId('');
    api
      .getSoftwareDetail(softwareId)
      .then((payload) => setDetail(payload.software))
      .catch((requestError: ApiError) => setError(requestError.message));
  }, [softwareId]);

  const versions = useMemo(
    () => (detail?.versions || []).filter((version) => ['approved', 'released'].includes(version.status)),
    [detail]
  );
  const version: SoftwareVersion | null = versions.find((item) => String(item.id) === versionId) || null;

  useEffect(() => {
    if (!softwareId || !versionId) {
      setArtifacts([]);
      setArtifactId('');
      return;
    }
    setArtifactId('');
    api
      .getVersionArtifacts(softwareId, versionId)
      .then((payload) => setArtifacts(payload.artifacts.filter((item) => item.status === 'ready')))
      .catch((requestError: ApiError) => setError(requestError.message));
  }, [softwareId, versionId]);

  const artifact = artifacts.find((item) => String(item.id) === artifactId) || null;
  const dirty = Boolean(
    softwareId ||
      versionId ||
      artifactId ||
      notes ||
      minVersion ||
      channel !== 'stable' ||
      strategy !== 'percentage' ||
      rolloutPercent !== '0' ||
      preflight
  );

  useEffect(() => {
    if (!open || !softwareId || !versionId || !artifact) {
      setPreflight(null);
      setPreflightError(null);
      return;
    }
    let active = true;
    api
      .preflightUpgradeRelease({
        softwareId: Number(softwareId),
        versionId: Number(versionId),
        artifactId: artifact.id,
        platform: artifact.platform,
        channel
      })
      .then((payload) => {
        if (!active) return;
        setPreflight(payload.gate);
        setPreflightError(null);
      })
      .catch((requestError) => {
        if (!active) return;
        setPreflight(null);
        setPreflightError(friendlyError(requestError));
      });
    return () => {
      active = false;
    };
    // artifact 以 id 为依赖，避免对象重建导致重复预检
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, softwareId, versionId, artifactId, channel]);

  const reset = () => {
    setSoftwareId('');
    setVersionId('');
    setArtifactId('');
    setChannel('stable');
    setStrategy('percentage');
    setRolloutPercent('0');
    setMinVersion('');
    setNotes('');
  };

  const submit = async () => {
    if (!softwareId || !versionId || !artifact) {
      setError('请先选择软件、已评审版本和制品');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await api.createUpgradeRelease({
        softwareId: Number(softwareId),
        versionId: Number(versionId),
        artifactId: artifact.id,
        platform: artifact.platform,
        channel,
        strategy,
        rolloutPercent: Number(rolloutPercent) || 0,
        minVersion: minVersion.trim(),
        releaseNotes: notes.trim(),
        mandatory: false
      });
      toast('发布单已创建，请提交审批');
      reset();
      onCreated(created.release.id);
    } catch (requestError) {
      setError(friendlyError(requestError) || '创建失败');
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    reset();
    onClose();
  };

  // footer 的「取消」与 Esc/遮罩走同一条脏态拦截
  const requestClose = () => {
    if (dirty) {
      setDiscardOpen(true);
      return false;
    }
    return true;
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={close}
        onBeforeClose={requestClose}
        title="新建升级发布"
        width={560}
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <span className="up-muted">草稿创建后仍需提交审批，审批通过才能部署。</span>
            <div className="up-actions">
              <Button variant="ghost" onClick={() => requestClose() && close()}>
                取消
              </Button>
              <Button variant="primary" onClick={submit} disabled={busy}>
                {busy ? '创建中…' : '创建草稿'}
              </Button>
            </div>
          </div>
        }
      >
        <div className="grid gap-[14px]">
          {error && (
            <div className="up-alert" data-tone="danger">
              {error}
            </div>
          )}
          <FormField label="软件">
            <Select
              value={softwareId}
              options={softwareList.map((item) => ({
                value: String(item.id),
                label: `${item.code} · ${item.name}`
              }))}
              onChange={setSoftwareId}
              placeholder="选择软件"
              ariaLabel="软件"
            />
          </FormField>
          <FormField label="版本（仅 approved / released）">
            <Select
              value={versionId}
              options={versions.map((item) => ({
                value: String(item.id),
                label: `v${item.version} · ${item.status === 'approved' ? '已评审' : '已发布'}`
              }))}
              onChange={setVersionId}
              placeholder={softwareId ? (versions.length ? '选择版本' : '没有可发布版本') : '请先选择软件'}
              disabled={!softwareId || !versions.length}
              ariaLabel="版本"
            />
          </FormField>
          <FormField label="制品（须为 ready）">
            <Select
              value={artifactId}
              options={artifacts.map((item) => ({
                value: String(item.id),
                label: `${item.fileName} · ${item.platform} · ${formatBytes(item.sizeBytes)}`
              }))}
              onChange={setArtifactId}
              placeholder={versionId ? (artifacts.length ? '选择制品' : '该版本没有 ready 制品') : '请先选择版本'}
              disabled={!versionId || !artifacts.length}
              ariaLabel="制品"
            />
            {artifact && (
              <p className="up-muted mt-[6px]">
                SHA-256 {shortSha(artifact.sha256)} · {artifact.signed ? '已签名' : '未签名'}
                {channel === 'stable' && !artifact.signed ? '（stable 通道要求签名）' : ''}
              </p>
            )}
          </FormField>
          <div className="grid grid-cols-2 gap-[10px] max-[520px]:grid-cols-1">
            <FormField label="通道">
              <Select value={channel} options={CHANNEL_OPTIONS} onChange={setChannel} ariaLabel="通道" />
            </FormField>
            <FormField label="灰度策略">
              <Select value={strategy} options={STRATEGIES} onChange={setStrategy} ariaLabel="灰度策略" />
            </FormField>
          </div>
          <div className="grid grid-cols-2 gap-[10px] max-[520px]:grid-cols-1">
            <FormField label="初始灰度比例（%）">
              <Input
                type="number"
                min={0}
                max={100}
                value={rolloutPercent}
                onChange={(event) => setRolloutPercent(event.target.value)}
              />
            </FormField>
            <FormField label="最低基线版本（可选）">
              <Input
                value={minVersion}
                onChange={(event) => setMinVersion(event.target.value)}
                placeholder="如 3.0.0"
              />
            </FormField>
          </div>
          <FormField label="发布说明">
            <textarea
              className="min-h-[86px] w-full resize-y rounded-[9px] border border-[var(--field-line)] bg-[var(--field-bg)] px-[11px] py-[9px] text-[12.5px] text-[var(--ink-900)] outline-none focus:border-[var(--accent-500)]"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="本次升级内容、影响范围与回滚提示"
            />
          </FormField>
          {(preflight || preflightError) && (
            <section className="rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] p-[12px]">
              <div className="up-section-title">
                <span>门禁预检</span>
                <span className="up-muted">{preflight?.ok ? '通过' : '存在阻断项'}</span>
              </div>
              {preflightError ? (
                <p className="up-muted">{preflightError}</p>
              ) : (
                <div className="grid gap-[6px]">
                  {(preflight?.errors || []).map((issue) => (
                    <div className="up-gate-item" data-tone="danger" key={`${issue.code}-${issue.message}`}>
                      <span>阻断：{gateIssueText(issue)}</span>
                    </div>
                  ))}
                  {(preflight?.warnings || []).map((issue) => (
                    <div className="up-gate-item" data-tone="warning" key={`${issue.code}-${issue.message}`}>
                      <span>提醒：{gateIssueText(issue)}</span>
                    </div>
                  ))}
                  {preflight?.ok && !preflight.warnings.length && (
                    <p className="up-muted m-0">项目、版本与制品均满足部署门禁，可创建草稿后提交审批。</p>
                  )}
                  {!preflight?.ok && (
                    <p className="up-muted m-0">仍可保存草稿；提交审批前需完成上述阻断项，或按流程申请门禁例外。</p>
                  )}
                </div>
              )}
            </section>
          )}
          <div className="up-muted">
            初始比例不能超过审批上限；发布创建后按“提交 → 审批 → 部署 → 放量”推进。
          </div>
        </div>
      </Drawer>

      <ConfirmDialog
        open={discardOpen}
        onClose={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false);
          close();
        }}
        title="放弃未保存的发布单？"
        description="当前填写的内容尚未提交，关闭后会丢失。"
        confirmText="放弃并关闭"
      />
    </>
  );
}
