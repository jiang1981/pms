import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Cpu,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  ShieldOff,
  Users
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { formatDateTime } from '../lib/format';
import {
  CHANNEL_OPTIONS,
  PLATFORM_OPTIONS,
  deploymentStatus,
  deviceStatus,
  deviceTokenKindLabel,
  friendlyError,
  presenceStatus,
  tokenStatus,
  upgradeEventLabel
} from '../lib/upgrade';
import type {
  DeviceDetailPayload,
  DeviceGroup,
  UpgradeDevice,
  UpgradeDeployment,
  UpgradeEvent
} from '../lib/upgrade-types';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import {
  ConfirmDialog,
  EmptyState,
  ErrorBlock,
  FormField,
  LoadingBlock,
  Modal,
  PageHeader
} from '../components/ui';
import Drawer from '../components/Drawer';
import { useToast } from '../components/Toast';

type TabKey = 'devices' | 'groups';

export default function UpgradeDevices() {
  const { can, features } = useSession();
  const { toast } = useToast();
  const enabled = features?.upgradeService !== false;
  const canTokens = features?.upgradeDeviceTokens !== false;
  const [tab, setTab] = useState<TabKey>('devices');
  const [status, setStatus] = useState('all');
  const [channel, setChannel] = useState('all');
  const [presence, setPresence] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);

  const devicesApi = useApi(
    () =>
      enabled
        ? api.getUpgradeDevices({
            status,
            channel,
            presence: presence || undefined,
            q: q.trim() || undefined,
            page,
            size: 20
          })
        : Promise.resolve(null),
    [enabled, status, channel, presence, q, page]
  );
  const groupsApi = useApi(
    () => (enabled ? api.getDeviceGroups() : Promise.resolve({ groups: [] })),
    [enabled, tab]
  );

  useEffect(() => {
    setPage(1);
  }, [status, channel, presence, q]);

  const [registerOpen, setRegisterOpen] = useState(false);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [detail, setDetail] = useState<DeviceDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [tokenModal, setTokenModal] = useState<{ token: string; expiresAt: string } | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<UpgradeDevice | null>(null);
  const [groupModal, setGroupModal] = useState<{ mode: 'create' | 'edit'; group?: DeviceGroup } | null>(null);

  const loadDetail = async (id: number) => {
    setDetailLoading(true);
    setDetailError(null);
    try {
      setDetail(await api.getUpgradeDevice(id));
    } catch (requestError) {
      setDetailError(friendlyError(requestError) || '设备详情加载失败');
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (detailId) loadDetail(detailId);
    else setDetail(null);
  }, [detailId]);

  if (!enabled) {
    return (
      <div className="page up-page">
        <PageHeader title="升级设备" description="设备预注册、一次性注册令牌、设备组与最近部署。" />
        <div className="up-card up-disabled-page">
          <div>
            <ShieldOff size={26} />
            <h2>升级服务未启用</h2>
            <p>管理员已通过 PMS_P5_UPGRADE 关闭升级服务，设备侧接口与设备管理均不可用。</p>
          </div>
        </div>
      </div>
    );
  }

  const devices = devicesApi.data?.devices || [];
  const counts = devicesApi.data?.counts || {};
  const pageCount = Math.max(1, Math.ceil((devicesApi.data?.total || 0) / (devicesApi.data?.size || 20)));

  const issueEnrollment = async (device: UpgradeDevice) => {
    try {
      const issued = await api.issueEnrollmentToken(device.id);
      setTokenModal({ token: issued.enrollmentToken, expiresAt: issued.expiresAt });
      loadDetail(device.id);
      devicesApi.reload();
    } catch (requestError) {
      toast((requestError as ApiError).message || '签发失败');
    }
  };

  const revoke = async () => {
    if (!revokeTarget) return;
    try {
      const result = await api.revokeDeviceTokens(revokeTarget.id, { reason: '管理端吊销' });
      toast(`已吊销 ${result.revoked} 个令牌`);
      setRevokeTarget(null);
      if (detailId === revokeTarget.id) loadDetail(revokeTarget.id);
      devicesApi.reload();
    } catch (requestError) {
      toast((requestError as ApiError).message || '吊销失败');
    }
  };

  return (
    <div className="page up-page">
      <PageHeader
        title="升级设备"
        description="设备只上报状态与结果，服务端不远程执行；令牌只存哈希，明文仅签发时显示一次。"
        actions={
          <>
            <Button variant="secondary" onClick={() => devicesApi.reload()}>
              <RefreshCw size={15} />
              刷新
            </Button>
            {can('upgrade:device') && canTokens && (
              <Button variant="primary" onClick={() => setRegisterOpen(true)}>
                <Plus size={15} />
                预注册设备
              </Button>
            )}
          </>
        }
      />

      <div className="up-actions mb-[12px]">
        <button
          type="button"
          className="up-stat min-w-[130px]"
          aria-pressed={tab === 'devices'}
          onClick={() => setTab('devices')}
        >
          <span>设备</span>
          <strong>{counts.total ?? devicesApi.data?.total ?? 0}</strong>
        </button>
        <button
          type="button"
          className="up-stat min-w-[130px]"
          aria-pressed={tab === 'groups'}
          onClick={() => setTab('groups')}
        >
          <span>设备组</span>
          <strong>{groupsApi.data?.groups.length ?? 0}</strong>
        </button>
      </div>

      {tab === 'devices' ? (
        <>
          <div className="up-count-grid mb-[12px]">
            {[
              ['all', '全部', counts.total],
              ['active', '启用', counts.active],
              ['disabled', '停用', counts.disabled],
              ['online', '在线', counts.online],
              ['offline', '离线', counts.offline],
              ['stale', 'stale', counts.stale]
            ].map(([key, label, value]) => (
              <button
                key={String(key)}
                type="button"
                className="up-stat"
                aria-pressed={status === key || presence === key}
                onClick={() => {
                  if (['online', 'offline', 'stale'].includes(String(key))) {
                    setPresence(String(key));
                    setStatus('all');
                  } else {
                    setPresence('');
                    setStatus(String(key));
                  }
                }}
              >
                <span>{label}</span>
                <strong>{value ?? 0}</strong>
              </button>
            ))}
          </div>

          <div className="up-toolbar mb-[12px]">
            <div className="grow">
              <div className="relative">
                <Search size={14} className="pointer-events-none absolute left-[10px] top-[12px] text-[var(--ink-400)]" />
                <Input
                  value={q}
                  onChange={(event) => setQ(event.target.value)}
                  placeholder="搜索设备键、名称或位置"
                  className="pl-[30px]"
                />
              </div>
            </div>
            <Select
              value={channel}
              options={[{ value: 'all', label: '全部通道' }, ...CHANNEL_OPTIONS]}
              onChange={setChannel}
              className="w-[150px]"
              ariaLabel="通道筛选"
            />
            <Select
              value={status}
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'active', label: '启用' },
                { value: 'disabled', label: '停用' },
                { value: 'retired', label: '退役' }
              ]}
              onChange={setStatus}
              className="w-[140px]"
              ariaLabel="设备状态筛选"
            />
          </div>

          <div className="up-card">
            {devicesApi.loading && !devicesApi.data ? (
              <LoadingBlock label="正在加载设备…" />
            ) : devicesApi.error ? (
              <ErrorBlock message={friendlyError(devicesApi.error)} onRetry={devicesApi.reload} />
            ) : !devices.length ? (
              <EmptyState
                icon={Cpu}
                title="还没有注册设备"
                description="预注册设备后签发一次性 enrollment token，设备首次启动时换取 access token。"
                action={
                  can('upgrade:device') && canTokens ? (
                    <Button variant="primary" onClick={() => setRegisterOpen(true)}>
                      <Plus size={15} />
                      预注册设备
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <>
                <p className="up-scroll-hint">表格可左右滑动，操作列固定在右侧。</p>
                <div className="up-table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>设备</th>
                        <th>软件</th>
                        <th>通道 / 平台</th>
                        <th>在线</th>
                        <th>当前版本</th>
                        <th>令牌</th>
                        <th>最近心跳</th>
                        <th className="up-actions-col" />
                      </tr>
                    </thead>
                    <tbody>
                      {devices.map((device) => (
                        <tr key={device.id}>
                          <td>
                            <div className="up-title-cell">
                              <strong>{device.name || device.deviceKey}</strong>
                              <span className="up-code">{device.deviceKey}</span>
                            </div>
                          </td>
                          <td>
                            <div className="up-title-cell">
                              <span>{device.softwareName}</span>
                              <span className="up-code">{device.softwareCode}</span>
                            </div>
                          </td>
                          <td>
                            <div className="up-title-cell">
                              <span>{device.channel}</span>
                              <span>{device.platform}</span>
                            </div>
                          </td>
                          <td>
                            <div className="up-chips">
                              <Badge tone={presenceStatus(device.presence).tone}>
                                {presenceStatus(device.presence).label}
                              </Badge>
                              <Badge tone={deviceStatus(device.status).tone}>{deviceStatus(device.status).label}</Badge>
                            </div>
                          </td>
                          <td>{device.currentVersion || '—'}</td>
                          <td>{device.activeTokens} 个有效</td>
                          <td>{device.lastSeenAt ? formatDateTime(device.lastSeenAt) : '未上线'}</td>
                          <td className="up-actions-col">
                            <div className="up-row-actions">
                              <Button variant="ghost" size="sm" onClick={() => setDetailId(device.id)}>
                                详情
                              </Button>
                              {can('upgrade:device') && canTokens && (
                                <Button variant="ghost" size="sm" onClick={() => issueEnrollment(device)}>
                                  <KeyRound size={13} />
                                  重签
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="up-pager">
                  <span>
                    共 {devicesApi.data?.total ?? 0} 台 · 第 {devicesApi.data?.page ?? 1}/{pageCount} 页
                  </span>
                  <div className="up-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={page <= 1}
                      onClick={() => setPage((value) => Math.max(1, value - 1))}
                    >
                      上一页
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={page >= pageCount}
                      onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
                    >
                      下一页
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        </>
      ) : (
        <GroupPanel
          groups={groupsApi.data?.groups || []}
          loading={groupsApi.loading}
          error={groupsApi.error}
          canEdit={can('upgrade:device')}
          onReload={groupsApi.reload}
          onCreate={() => setGroupModal({ mode: 'create' })}
          onEdit={(group) => setGroupModal({ mode: 'edit', group })}
        />
      )}

      <RegisterDeviceModal
        open={registerOpen}
        groups={groupsApi.data?.groups || []}
        onClose={() => setRegisterOpen(false)}
        onCreated={(created) => {
          setRegisterOpen(false);
          setTokenModal({ token: created.enrollmentToken, expiresAt: created.expiresAt });
          devicesApi.reload();
        }}
      />

      <DeviceDetailDrawer
        open={Boolean(detailId)}
        loading={detailLoading}
        error={detailError}
        detail={detail}
        groups={groupsApi.data?.groups || []}
        canEdit={can('upgrade:device')}
        canTokens={can('upgrade:device') && canTokens}
        onClose={() => setDetailId(null)}
        onReload={() => detailId && loadDetail(detailId)}
        onIssue={issueEnrollment}
        onRevoke={(device) => setRevokeTarget(device)}
        onGroupChange={async (groupId) => {
          if (!detail) return;
          try {
            await api.updateUpgradeDevice(detail.device.id, { groupId });
            toast('设备组已更新');
            loadDetail(detail.device.id);
            devicesApi.reload();
          } catch (requestError) {
            toast((requestError as ApiError).message || '更新失败');
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        onConfirm={revoke}
        title="吊销设备全部令牌？"
        description={`「${revokeTarget?.deviceKey || ''}」的 access token 会立即失效，设备下次请求需重新 enroll；现场需重新下发 enrollment token。`}
        confirmText="吊销全部令牌"
      />

      <Modal
        open={Boolean(tokenModal)}
        onClose={() => setTokenModal(null)}
        title="enrollment token（仅显示一次）"
        width={520}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={async () => {
                if (!tokenModal) return;
                try {
                  await navigator.clipboard.writeText(tokenModal.token);
                  toast('已复制到剪贴板');
                } catch {
                  toast('复制失败，请手动选择文本');
                }
              }}
            >
              <Copy size={15} />
              复制
            </Button>
            <Button variant="primary" onClick={() => setTokenModal(null)}>
              我已保存
            </Button>
          </>
        }
      >
        <div className="grid gap-[10px]">
          <div className="up-alert" data-tone="warning">
            <AlertTriangle size={16} />
            关闭后无法再次查看明文；服务端只保存 SHA-256。请通过安全渠道交给现场。
          </div>
          <div className="up-token">{tokenModal?.token}</div>
          <p className="up-muted">
            有效期至 {tokenModal ? formatDateTime(tokenModal.expiresAt) : '—'}。设备调用 `POST /api/upgrade/enroll` 后该令牌立即失效。
          </p>
        </div>
      </Modal>

      <GroupModal
        state={groupModal}
        onClose={() => setGroupModal(null)}
        onSaved={() => {
          setGroupModal(null);
          groupsApi.reload();
        }}
      />
    </div>
  );
}

function GroupPanel({
  groups,
  loading,
  error,
  canEdit,
  onReload,
  onCreate,
  onEdit
}: {
  groups: DeviceGroup[];
  loading: boolean;
  error: string | null;
  canEdit: boolean;
  onReload: () => void;
  onCreate: () => void;
  onEdit: (group: DeviceGroup) => void;
}) {
  return (
    <div className="up-card">
      <div className="up-card-head">
        <h2>设备组</h2>
        {canEdit && (
          <Button variant="primary" size="sm" onClick={onCreate}>
            <Plus size={14} />
            新建设备组
          </Button>
        )}
      </div>
      {loading ? (
        <LoadingBlock label="正在加载设备组…" />
      ) : error ? (
        <ErrorBlock message={friendlyError(error)} onRetry={onReload} />
      ) : !groups.length ? (
        <EmptyState icon={Users} title="还没有设备组" description="手动组或按平台/位置规则组，可用于灰度策略。" />
      ) : (
        <div className="up-table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>名称</th>
                <th>Key</th>
                <th>类型</th>
                <th>成员</th>
                <th>说明</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => (
                <tr key={group.id}>
                  <td><strong>{group.name}</strong></td>
                  <td className="up-code">{group.key}</td>
                  <td>{group.ruleType === 'manual' ? '手动' : '规则'}</td>
                  <td>{group.memberCount ?? 0}</td>
                  <td className="up-muted">{group.description || '—'}</td>
                  <td>
                    {canEdit && (
                      <Button variant="ghost" size="sm" onClick={() => onEdit(group)}>
                        编辑
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function DeviceDetailDrawer({
  open,
  loading,
  error,
  detail,
  groups,
  canEdit,
  canTokens,
  onClose,
  onReload,
  onIssue,
  onRevoke,
  onGroupChange
}: {
  open: boolean;
  loading: boolean;
  error: string | null;
  detail: DeviceDetailPayload | null;
  groups: DeviceGroup[];
  canEdit: boolean;
  canTokens: boolean;
  onClose: () => void;
  onReload: () => void;
  onIssue: (device: UpgradeDevice) => void;
  onRevoke: (device: UpgradeDevice) => void;
  onGroupChange: (groupId: number | null) => void;
}) {
  const device = detail?.device;
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={device ? `设备 · ${device.deviceKey}` : '设备详情'}
      width={560}
      footer={
        device ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="up-actions">
              {canTokens && (
                <>
                  <Button variant="secondary" size="sm" onClick={() => onIssue(device)}>
                    <KeyRound size={14} />
                    重签 enrollment
                  </Button>
                  <Button variant="danger-ghost" size="sm" onClick={() => onRevoke(device)}>
                    <ShieldOff size={14} />
                    吊销令牌
                  </Button>
                </>
              )}
            </div>
            <Button variant="ghost" onClick={onClose}>
              关闭
            </Button>
          </div>
        ) : null
      }
    >
      <header className="border-b border-[var(--line)] px-6 pt-[20px] pb-[16px]">
        <h2 className="m-0 font-[var(--font-display)] text-[18px] font-[650] tracking-[-0.02em] text-[color:var(--ink-900)]">
          {device ? `设备 · ${device.deviceKey}` : '设备详情'}
        </h2>
        <p className="m-0 mt-1 text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]">
          设备只上报心跳与结果；令牌明文仅在签发时展示一次。
        </p>
      </header>
      <div className="drawer-body px-6 py-5">
      {loading && !detail ? (
        <LoadingBlock label="正在加载设备详情…" />
      ) : error && !detail ? (
        <ErrorBlock message={error} onRetry={onReload} />
      ) : detail && device ? (
        <div className="grid gap-4">
          <div className="up-chips">
            <Badge tone={presenceStatus(device.presence).tone}>{presenceStatus(device.presence).label}</Badge>
            <Badge tone={deviceStatus(device.status).tone}>{deviceStatus(device.status).label}</Badge>
            <Badge tone="neutral">{device.channel}</Badge>
            <Badge tone="neutral">{device.platform}</Badge>
          </div>
          <dl className="up-kv">
            <dt>软件</dt>
            <dd>{device.softwareCode} · {device.softwareName}</dd>
            <dt>当前版本</dt>
            <dd>{device.currentVersion || '—'}</dd>
            <dt>位置</dt>
            <dd>{device.location || '—'}</dd>
            <dt>OS / 架构</dt>
            <dd>{device.osVersion || '—'} / {device.arch || '—'}</dd>
            <dt>最近心跳</dt>
            <dd>{device.lastSeenAt ? formatDateTime(device.lastSeenAt) : '未上线'}</dd>
            <dt>首次注册</dt>
            <dd>{device.enrolledAt ? formatDateTime(device.enrolledAt) : '未 enroll'}</dd>
            <dt>设备组</dt>
            <dd>
              {canEdit ? (
                <Select
                  value={device.groupId ? String(device.groupId) : ''}
                  options={[{ value: '', label: '不分组' }, ...groups.map((group) => ({ value: String(group.id), label: group.name }))]}
                  onChange={(value) => onGroupChange(value ? Number(value) : null)}
                  size="sm"
                  ariaLabel="设备组"
                />
              ) : (
                device.groupName || '未分组'
              )}
            </dd>
            <dt>备注</dt>
            <dd>{device.notes || '—'}</dd>
          </dl>

          <section>
            <div className="up-section-title">
              <span>令牌</span>
              <span className="up-muted">{detail.tokens.length} 条</span>
            </div>
            {detail.tokens.length ? (
              <div className="grid gap-[6px]">
                {detail.tokens.map((token) => (
                  <div className="up-gate-item" data-tone={token.status === 'active' ? 'success' : 'neutral'} key={token.id}>
                    <KeyRound size={13} />
                    <span>
                      <b>{deviceTokenKindLabel(token.kind)}</b> · {token.tokenPrefix}… · {tokenStatus(token.status).label}
                      {token.expiresAt ? ` · 至 ${token.expiresAt.slice(0, 10)}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="up-muted">还没有签发令牌。</p>
            )}
          </section>

          <section>
            <div className="up-section-title">
              <span>最近部署</span>
              <span className="up-muted">{detail.deployments.length} 条</span>
            </div>
            {detail.deployments.length ? (
              <DeploymentList items={detail.deployments} />
            ) : (
              <p className="up-muted">还没有部署记录。</p>
            )}
          </section>

          <section>
            <div className="up-section-title">
              <span>最近事件</span>
              <span className="up-muted">{detail.events.length} 条</span>
            </div>
            {detail.events.length ? (
              <EventList items={detail.events} />
            ) : (
              <p className="up-muted">还没有设备事件。</p>
            )}
          </section>
        </div>
      ) : null}
      </div>
    </Drawer>
  );
}

function DeploymentList({ items }: { items: UpgradeDeployment[] }) {
  return (
    <div className="grid gap-[6px]">
      {items.map((item) => {
        const meta = deploymentStatus(item.status);
        return (
          <div className="up-gate-item" data-tone={meta.tone === 'danger' ? 'danger' : meta.tone === 'success' ? 'success' : 'warning'} key={item.id}>
            <Cpu size={13} />
            <span>
              <b>{item.releaseCode || `#${item.releaseId}`}</b> · 第 {item.attempt} 次 · v{item.fromVersion || '—'} → v{item.toVersion} · {meta.label}
              {item.errorCode ? ` · ${item.errorCode}` : ''}
              <br />
              <span className="up-code">{formatDateTime(item.createdAt)} · 分桶 {item.bucket}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function EventList({ items }: { items: UpgradeEvent[] }) {
  return (
    <div className="grid gap-[6px]">
      {items.map((item) => (
        <div className="up-gate-item" key={item.id}>
          <span>
            <b>{upgradeEventLabel(item.type)}</b> · {item.actor || item.actorType} · {formatDateTime(item.createdAt)}
            <br />
            <span className="up-code">{item.type}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function RegisterDeviceModal({
  open,
  groups,
  onClose,
  onCreated
}: {
  open: boolean;
  groups: DeviceGroup[];
  onClose: () => void;
  onCreated: (result: { enrollmentToken: string; expiresAt: string }) => void;
}) {
  const { toast } = useToast();
  const [software, setSoftware] = useState<{ id: number; code: string; name: string }[]>([]);
  const [softwareId, setSoftwareId] = useState('');
  const [deviceKey, setDeviceKey] = useState('');
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState('windows-x64');
  const [channel, setChannel] = useState('stable');
  const [location, setLocation] = useState('');
  const [groupId, setGroupId] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    api
      .getSoftware({})
      .then((payload) => setSoftware(payload.software.map((item) => ({ id: item.id, code: item.code, name: item.name }))))
      .catch(() => setSoftware([]));
  }, [open]);

  const submit = async () => {
    if (!softwareId || !deviceKey.trim()) {
      setError('请选择软件并填写设备键');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await api.createUpgradeDevice({
        softwareId: Number(softwareId),
        deviceKey: deviceKey.trim(),
        name: name.trim() || deviceKey.trim(),
        platform,
        channel,
        location: location.trim(),
        groupId: groupId ? Number(groupId) : null,
        notes: notes.trim()
      });
      const issued = await api.issueEnrollmentToken(created.device.id);
      toast('设备已注册并签发一次性 enrollment token');
      setDeviceKey('');
      setName('');
      setLocation('');
      setNotes('');
      onCreated(issued);
    } catch (requestError) {
      setError((requestError as ApiError).message || '注册失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="预注册升级设备"
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy}>
            {busy ? '注册中…' : '注册并签发令牌'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[12px]">
        {error && (
          <div className="up-alert" data-tone="danger">
            {error}
          </div>
        )}
        <FormField label="软件">
          <Select
            value={softwareId}
            options={software.map((item) => ({ value: String(item.id), label: `${item.code} · ${item.name}` }))}
            onChange={setSoftwareId}
            placeholder="选择软件"
            ariaLabel="软件"
          />
        </FormField>
        <div className="grid grid-cols-2 gap-[10px] max-[520px]:grid-cols-1">
          <FormField label="设备键（唯一）">
            <Input value={deviceKey} onChange={(event) => setDeviceKey(event.target.value)} placeholder="LINE-03-PC" />
          </FormField>
          <FormField label="显示名称">
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="3 号线工控机" />
          </FormField>
        </div>
        <div className="grid grid-cols-2 gap-[10px] max-[520px]:grid-cols-1">
          <FormField label="平台">
            <Select value={platform} options={PLATFORM_OPTIONS} onChange={setPlatform} ariaLabel="平台" />
          </FormField>
          <FormField label="通道">
            <Select value={channel} options={CHANNEL_OPTIONS} onChange={setChannel} ariaLabel="通道" />
          </FormField>
        </div>
        <div className="grid grid-cols-2 gap-[10px] max-[520px]:grid-cols-1">
          <FormField label="位置">
            <Input value={location} onChange={(event) => setLocation(event.target.value)} placeholder="A 厂房 / 3 号线" />
          </FormField>
          <FormField label="设备组（可选）">
            <Select
              value={groupId}
              options={[{ value: '', label: '不分组' }, ...groups.map((group) => ({ value: String(group.id), label: group.name }))]}
              onChange={setGroupId}
              ariaLabel="设备组"
            />
          </FormField>
        </div>
        <FormField label="备注">
          <textarea
            className="min-h-[60px] w-full rounded-[9px] border border-[var(--field-line)] bg-[var(--field-bg)] px-[11px] py-[8px] text-[12px]"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="现场联系人、维护窗口等"
          />
        </FormField>
      </div>
    </Modal>
  );
}

function GroupModal({
  state,
  onClose,
  onSaved
}: {
  state: { mode: 'create' | 'edit'; group?: DeviceGroup } | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [ruleType, setRuleType] = useState('manual');
  const [platform, setPlatform] = useState('');
  const [location, setLocation] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!state) return;
    setKey(state.group?.key || '');
    setName(state.group?.name || '');
    setDescription(state.group?.description || '');
    setRuleType(state.group?.ruleType || 'manual');
    setPlatform(String(state.group?.rule?.platform || ''));
    setLocation(String(state.group?.rule?.location || ''));
  }, [state]);

  if (!state) return null;

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const rule = {
        ...(platform ? { platform } : {}),
        ...(location.trim() ? { location: location.trim() } : {})
      };
      if (state.mode === 'create') {
        await api.createDeviceGroup({
          key: key.trim() || `group-${Date.now()}`,
          name: name.trim(),
          description: description.trim(),
          ruleType,
          rule
        });
      } else if (state.group) {
        await api.updateDeviceGroup(state.group.id, {
          name: name.trim(),
          description: description.trim(),
          ruleType,
          rule
        });
      }
      toast(state.mode === 'create' ? '设备组已创建' : '设备组已更新');
      onSaved();
    } catch (requestError) {
      toast((requestError as ApiError).message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={state.mode === 'create' ? '新建设备组' : '编辑设备组'}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy || !name.trim()}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[12px]">
        <div className="grid grid-cols-2 gap-[10px] max-[520px]:grid-cols-1">
          <FormField label="组 Key">
            <Input
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder="line-3-pilot"
              disabled={state.mode === 'edit'}
            />
          </FormField>
          <FormField label="名称">
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="3 号线试点" />
          </FormField>
        </div>
        <FormField label="类型">
          <Select
            value={ruleType}
            options={[
              { value: 'manual', label: '手动成员' },
              { value: 'rule', label: '规则匹配' }
            ]}
            onChange={setRuleType}
            ariaLabel="设备组类型"
          />
        </FormField>
        {ruleType === 'rule' && (
          <div className="grid grid-cols-2 gap-[10px] max-[520px]:grid-cols-1">
            <FormField label="平台匹配">
              <Select
                value={platform}
                options={[{ value: '', label: '不限平台' }, ...PLATFORM_OPTIONS]}
                onChange={setPlatform}
                ariaLabel="平台规则"
              />
            </FormField>
            <FormField label="位置包含">
              <Input value={location} onChange={(event) => setLocation(event.target.value)} placeholder="A 厂房" />
            </FormField>
          </div>
        )}
        <FormField label="说明">
          <textarea
            className="min-h-[60px] w-full rounded-[9px] border border-[var(--field-line)] bg-[var(--field-bg)] px-[11px] py-[8px] text-[12px]"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="用途、维护窗口或灰度范围"
          />
        </FormField>
        <p className="up-muted">规则组会按平台/位置自动匹配设备；手动组可在设备详情中调整归属。</p>
      </div>
    </Modal>
  );
}
