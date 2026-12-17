import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileArchive,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UploadCloud
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';
import {
  artifactStatusLabel,
  artifactTypeLabel,
  formatBytes,
  friendlyError,
  shortSha,
  signatureModeLabel
} from '../../lib/upgrade';
import type { ArtifactsPayload } from '../../lib/upgrade-types';
import type { SoftwareVersion } from '../../lib/types';
import Drawer from '../Drawer';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { ConfirmDialog, EmptyState, ErrorBlock, LoadingBlock } from '../ui';
import { useToast } from '../Toast';

const PLATFORMS = [
  { value: 'windows-x64', label: 'Windows x64' },
  { value: 'windows-x86', label: 'Windows x86' },
  { value: 'linux-x64', label: 'Linux x64' },
  { value: 'linux-arm64', label: 'Linux arm64' }
];
const TYPES = [
  { value: 'installer', label: '安装包 installer' },
  { value: 'patch', label: '补丁 patch' },
  { value: 'package', label: '整包 package' }
];

export default function ArtifactDrawer({
  open,
  softwareId,
  version,
  canManage = true,
  onClose,
  onChanged
}: {
  open: boolean;
  softwareId: number;
  version: SoftwareVersion | null;
  canManage?: boolean;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { toast } = useToast();
  const [data, setData] = useState<ArtifactsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [platform, setPlatform] = useState('windows-x64');
  const [artifactType, setArtifactType] = useState('installer');
  const [signature, setSignature] = useState('');
  const [signerKeyId, setSignerKeyId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);

  const load = useCallback(async () => {
    if (!version) return;
    setLoading(true);
    setError(null);
    try {
      setData(await api.getVersionArtifacts(softwareId, version.id));
    } catch (requestError) {
      setError((requestError as ApiError).message || '制品加载失败');
    } finally {
      setLoading(false);
    }
  }, [softwareId, version]);

  useEffect(() => {
    if (open && version) {
      setFile(null);
      setSignature('');
      setSignerKeyId('');
      load();
    }
  }, [open, version, load]);

  const quotaPercent = data
    ? Math.min(100, Math.round((data.quota.softwareBytes / Math.max(1, data.quota.perSoftwareLimit)) * 100))
    : 0;

  const dirty = Boolean(
    file ||
      signature.trim() ||
      signerKeyId.trim() ||
      platform !== 'windows-x64' ||
      artifactType !== 'installer'
  );

  const resetUpload = () => {
    setFile(null);
    setSignature('');
    setSignerKeyId('');
    setPlatform('windows-x64');
    setArtifactType('installer');
  };

  const close = () => {
    resetUpload();
    onClose();
  };

  // footer 的「关闭」与 Esc/遮罩走同一条脏态拦截
  const requestClose = () => {
    if (dirty) {
      setDiscardOpen(true);
      return false;
    }
    return true;
  };

  const upload = async () => {
    if (!version || !file) return;
    setUploading(true);
    try {
      await api.uploadVersionArtifact(softwareId, version.id, file, {
        platform,
        artifactType,
        signature: signature.trim() || undefined,
        signatureAlgo: signature.trim() ? 'rsa-sha256' : undefined,
        signerKeyId: signerKeyId.trim() || undefined
      });
      toast(`制品 ${file.name} 已上传`);
      resetUpload();
      await load();
      onChanged?.();
    } catch (requestError) {
      toast((requestError as ApiError).message || '上传失败');
    } finally {
      setUploading(false);
    }
  };

  const verify = async (id: number) => {
    setBusyId(id);
    try {
      await api.verifyArtifact(id);
      toast('校验通过，SHA-256 与文件一致');
      await load();
    } catch (requestError) {
      toast((requestError as ApiError).message || '校验失败');
    } finally {
      setBusyId(null);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      await api.deleteArtifact(deleteTarget.id);
      toast('制品已删除（软删，保留期内可追溯）');
      setDeleteTarget(null);
      await load();
      onChanged?.();
    } catch (requestError) {
      toast((requestError as ApiError).message || '删除失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={close}
        onBeforeClose={requestClose}
        title={version ? `版本 v${version.version} · 制品` : '版本制品'}
        width={560}
        footer={
          <div className="flex w-full items-center justify-between gap-3">
            <span className="up-muted">
              {data ? `签名模式：${signatureModeLabel(data.signatureMode)}` : '—'}
            </span>
            <Button variant="ghost" onClick={() => requestClose() && close()}>
              关闭
            </Button>
          </div>
        }
      >
        <header className="border-b border-[var(--line)] px-6 pt-[20px] pb-[16px]">
          <h2 className="m-0 font-[var(--font-display)] text-[18px] font-[650] tracking-[-0.02em] text-[color:var(--ink-900)]">
            {version ? `版本 v${version.version} · 制品` : '版本制品'}
          </h2>
          <p className="m-0 mt-1 text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]">
            流式上传、SHA-256 校验与软删除；stable 通道发布要求已签名制品。
          </p>
        </header>
        <div className="drawer-body px-6 py-5">
        {loading && !data ? (
          <LoadingBlock label="正在加载制品…" />
        ) : error && !data ? (
          <ErrorBlock message={friendlyError(error)} onRetry={load} />
        ) : data && version ? (
          <div className="grid gap-4">
            <section>
              <div className="up-section-title">
                <span>存储配额</span>
                <span className="up-muted">{quotaPercent}%</span>
              </div>
              <div className="up-meter" data-tone={quotaPercent >= 90 ? 'danger' : quotaPercent >= 75 ? 'warning' : undefined}>
                <span style={{ width: `${quotaPercent}%` }} />
              </div>
              <p className="up-muted mt-[6px]">
                本软件 {formatBytes(data.quota.softwareBytes)} / {formatBytes(data.quota.perSoftwareLimit)}
                {' · '}全局 {formatBytes(data.quota.globalBytes)} / {formatBytes(data.quota.globalLimit)}
              </p>
            </section>

            {canManage && (
            <section className="rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] p-[12px]">
              <div className="up-section-title">
                <span>上传新制品</span>
                <Badge tone={data.signatureMode === 'required' ? 'warning' : 'neutral'}>
                  {data.signatureMode === 'required' ? '必须签名' : data.signatureMode === 'none' ? '不校验签名' : '签名可选'}
                </Badge>
              </div>
              <div className="grid gap-[8px]">
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[8px] border border-dashed border-[var(--line-strong)] bg-[var(--surface)] px-[12px] py-[10px] text-[12px] text-[var(--ink-600)]">
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <UploadCloud size={16} />
                    <span className="truncate">{file ? file.name : '选择安装包 / 补丁文件'}</span>
                  </span>
                  <span className="shrink-0 text-[var(--accent-700)]">浏览</span>
                  <input
                    type="file"
                    className="hidden"
                    onChange={(event) => setFile(event.target.files?.[0] || null)}
                  />
                </label>
                {file && <span className="up-muted">大小 {formatBytes(file.size)}</span>}
                <div className="grid grid-cols-2 gap-[8px] max-[520px]:grid-cols-1">
                  <Select
                    value={platform}
                    options={PLATFORMS}
                    onChange={setPlatform}
                    ariaLabel="制品平台"
                  />
                  <Select
                    value={artifactType}
                    options={TYPES}
                    onChange={setArtifactType}
                    ariaLabel="制品类型"
                  />
                </div>
                <Input
                  value={signature}
                  onChange={(event) => setSignature(event.target.value)}
                  placeholder="签名（Base64，可选；stable 通道必须）"
                />
                <Input
                  value={signerKeyId}
                  onChange={(event) => setSignerKeyId(event.target.value)}
                  placeholder="签名密钥 ID（可选）"
                />
                <div className="flex items-center justify-between gap-2">
                  {uploading && <span className="up-muted">正在流式上传…</span>}
                  <Button
                    variant="primary"
                    onClick={upload}
                    disabled={!file || uploading}
                    className="ml-auto"
                  >
                    <UploadCloud size={15} />
                    {uploading ? '上传中…' : '上传制品'}
                  </Button>
                </div>
              </div>
            </section>
            )}

            <section>
              <div className="up-section-title">
                <span>已有制品</span>
                <span className="up-muted">{data.artifacts.length} 个</span>
              </div>
              {data.artifacts.length ? (
                <div>
                  {data.artifacts.map((artifact) => (
                    <div className="up-file-row" key={artifact.id}>
                      <div className="up-file-main">
                        <strong className="inline-flex items-center gap-[6px]">
                          <FileArchive size={14} />
                          {artifact.fileName}
                          <Badge tone={artifact.signed ? 'success' : 'neutral'}>
                            {artifact.signed ? '已签名' : '未签名'}
                          </Badge>
                          {artifact.status !== 'ready' && (
                            <Badge tone="warning">{artifactStatusLabel(artifact.status)}</Badge>
                          )}
                        </strong>
                        <span>
                          {artifact.platform} · {artifactTypeLabel(artifact.artifactType)} · {formatBytes(artifact.sizeBytes)} · SHA-256{' '}
                          {shortSha(artifact.sha256)}
                        </span>
                        <span>
                          上传 {artifact.uploadedBy || '—'} · 下载 {artifact.downloadCount} 次
                          {artifact.verifiedAt ? ` · 校验 ${artifact.verifiedAt.slice(0, 10)}` : ''}
                        </span>
                      </div>
                      <div className="up-row-actions">
                        {canManage && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => verify(artifact.id)}
                            disabled={busyId === artifact.id}
                          >
                            {artifact.signed ? <ShieldCheck size={14} /> : <ShieldOff size={14} />}
                            校验
                          </Button>
                        )}
                        <Button asChild variant="ghost" size="sm">
                          <a href={api.artifactDownloadUrl(artifact.id)} target="_blank" rel="noreferrer">
                            <Download size={14} />
                            下载
                          </a>
                        </Button>
                        {canManage && (
                          <Button
                            variant="danger-ghost"
                            size="sm"
                            onClick={() => setDeleteTarget({ id: artifact.id, name: artifact.fileName })}
                          >
                            <Trash2 size={14} />
                            删除
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState
                  title="还没有制品"
                  description="上传安装包或补丁后，才能创建升级发布单。"
                />
              )}
            </section>

            {error && <p className="up-alert" data-tone="danger">{error}</p>}
            <div className="up-muted inline-flex items-center gap-[6px]">
              <CheckCircle2 size={13} />
              上传时会流式计算 SHA-256；下载与校验都使用同一哈希，不会把整包读入内存。
              <button type="button" className="up-code" onClick={load} title="刷新">
                <RefreshCw size={12} />
              </button>
            </div>
          </div>
        ) : null}
        </div>
      </Drawer>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={remove}
        title="删除制品？"
        description={`「${deleteTarget?.name || ''}」将被软删除，已创建的发布单与设备下载记录不受影响；保留期内仍可由管理员追溯。`}
        confirmText="删除制品"
        loading={busyId === deleteTarget?.id}
      />

      <ConfirmDialog
        open={discardOpen}
        onClose={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false);
          resetUpload();
          onClose();
        }}
        title="放弃未上传的制品？"
        description="当前选择的文件、平台/类型与签名信息尚未上传，关闭后会丢失。"
        confirmText="放弃并关闭"
      />
    </>
  );
}
