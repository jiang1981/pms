import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  KeyRound,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShieldOff,
  Trash2
} from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { Select } from '../components/ui/select';
import { Checkbox } from '../components/ui/checkbox';
import { Badge, ConfirmDialog, EmptyState, ErrorBlock, FormField, LoadingBlock, Modal, PageHeader } from '../components/ui';
import { ACTIONS, CONFIRM_TEXT, DenyNotice, INPUT, MUTED, PANEL, PANEL_HEAD, PANEL_SUB, PANEL_TITLE, TD, TH, TABLE, TABLE_WRAP, TOOLBAR } from '../components/system-ui';
import { Tabs } from '../components/Tabs';
import { useGuardedClose } from '../hooks/useUnsavedGuard';
import { copyText, selectNodeText } from '../lib/clipboard';
import type { TokenRow, TokenScopeOption } from '../lib/types';

const FALLBACK_SCOPES: TokenScopeOption[] = [
  { key: 'project:read', label: '项目只读', hint: '读取项目、任务与验收' },
  { key: 'project:write', label: '项目读写', hint: '创建与更新项目、任务' },
  { key: 'requirement:read', label: '需求只读', hint: '读取需求与评审记录' },
  { key: 'requirement:write', label: '需求读写', hint: '录入需求并提交评审' },
  { key: 'issue:read', label: 'Issue 只读', hint: '读取风险、缺陷与阻塞' },
  { key: 'issue:write', label: 'Issue 读写', hint: '登记与处理 Issue' },
  { key: 'software:read', label: '软件台账只读', hint: '读取上位机台账与版本' },
  { key: 'software:write', label: '软件台账读写', hint: '维护台账并登记版本' },
  { key: 'daily:read', label: '日报只读', hint: '读取日报与汇总' },
  { key: 'daily:write', label: '日报读写', hint: '编写并提交日报' },
  { key: 'workspace:create', label: '工作区创建', hint: '创建个人工作区' },
  { key: 'approvals:read', label: '审批只读', hint: '只读审批实例与待办，不能做审批决策' }
];

const TOKEN_LIMIT = 5;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function statusTone(status: TokenRow['status']): 'success' | 'warning' | 'neutral' {
  if (status === 'active') return 'success';
  if (status === 'expired') return 'warning';
  return 'neutral';
}

function statusLabel(status: TokenRow['status']) {
  return status === 'active' ? '有效' : status === 'expired' ? '已过期' : '已吊销';
}

function revokeReasonLabel(reason: string): string {
  if (reason === 'user_revoked') return '本人吊销';
  if (reason === 'rotated') return '已轮换';
  return reason;
}

function daysLeft(expiresAt: string): number {
  return Math.ceil((Date.parse(expiresAt) - Date.now()) / 86400000);
}

export default function Tokens() {
  const { can, actor } = useSession();
  const { toast } = useToast();
  const [tab, setTab] = useState<'mine' | 'all'>('mine');
  const canManageAll = can('system:token');
  const mine = useApi(() => api.listMyTokens(), []);
  const all = useApi(
    () => (canManageAll ? api.listAllTokens({ pageSize: 100 }) : Promise.resolve({ items: [] as TokenRow[], total: 0, page: 1, pageSize: 100 })),
    [canManageAll]
  );
  const permissions = useApi(
    () => (can('system:role') || can('system:user') ? api.listSystemPermissions() : Promise.resolve(null)),
    [can('system:role') || can('system:user')]
  );

  const [issueOpen, setIssueOpen] = useState(false);
  const [plaintext, setPlaintext] = useState<{ title: string; value: string; note: string } | null>(null);
  const plaintextRef = useRef<HTMLElement | null>(null);
  const [revoking, setRevoking] = useState<{ token: TokenRow; admin: boolean } | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeError, setRevokeError] = useState('');
  const [rotating, setRotating] = useState<TokenRow | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [expiring, setExpiring] = useState('');

  const scopeOptions = permissions.data?.tokenScopes?.length ? permissions.data.tokenScopes : FALLBACK_SCOPES;
  const scopeLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const scope of scopeOptions) map[scope.key] = scope.label;
    return map;
  }, [scopeOptions]);
  const myTokens = mine.data?.items || [];
  const allTokens = all.data?.items || [];

  const activeMine = myTokens.filter((token) => token.status === 'active').length;
  const filteredAll = useMemo(
    () =>
      allTokens.filter((token) => {
        if (statusFilter && token.status !== statusFilter) return false;
        if (expiring) {
          const left = daysLeft(token.expiresAt);
          if (token.status !== 'active' || left > Number(expiring)) return false;
        }
        return true;
      }),
    [allTokens, statusFilter, expiring]
  );

  const reloadAll = async () => {
    await mine.reload();
    if (canManageAll) await all.reload();
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="系统设置"
        title="API 令牌"
        description="令牌用于 Agent 与脚本访问平台。每位用户最多 5 个有效令牌；作用域不能超出本人权限，令牌不能执行审批决策。"
        actions={
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary" onClick={() => reloadAll()} disabled={mine.loading}>
              <RefreshCw size={15} />
              刷新
            </button>
            <button className="btn btn-primary" onClick={() => setIssueOpen(true)} disabled={activeMine >= TOKEN_LIMIT}>
              <KeyRound size={15} />
              签发令牌
            </button>
          </div>
        }
      />

      <div className={TOOLBAR}>
        <Tabs
          variant="segmented"
          ariaLabel="令牌范围"
          items={[
            { key: 'mine', label: `我的令牌（${activeMine}/${TOKEN_LIMIT}）` },
            ...(canManageAll ? [{ key: 'all', label: `全部令牌（${all.data?.total ?? 0}）` }] : [])
          ]}
          value={tab}
          onChange={(key) => setTab(key as 'mine' | 'all')}
        />
        {tab === 'all' ? (
          <>
            <Select
              value={statusFilter}
              options={[
                { value: '', label: '全部状态' },
                { value: 'active', label: '有效' },
                { value: 'expired', label: '已过期' },
                { value: 'revoked', label: '已吊销' }
              ]}
              onChange={setStatusFilter}
              ariaLabel="令牌状态筛选"
              triggerClassName="min-w-[132px]"
            />
            <Select
              value={expiring}
              options={[
                { value: '', label: '不限到期' },
                { value: '7', label: '7 天内到期' },
                { value: '30', label: '30 天内到期' }
              ]}
              onChange={setExpiring}
              ariaLabel="到期筛选"
              triggerClassName="min-w-[132px]"
            />
          </>
        ) : null}
        <span className={MUTED}>
          {tab === 'mine'
            ? '令牌明文只显示一次；丢失后只能轮换或重新签发。'
            : '管理员视图可吊销任意用户令牌，吊销原因必填。'}
        </span>
      </div>

      {!canManageAll ? (
        <DenyNotice>当前角色只能管理自己的令牌；查看与吊销全部用户令牌需要「令牌管理（system:token）」。</DenyNotice>
      ) : null}

      <section className={PANEL}>
        <header className={PANEL_HEAD}>
          <div>
            <h2 className={PANEL_TITLE}>{tab === 'mine' ? '我的令牌' : '全部用户令牌'}</h2>
            <p className={PANEL_SUB}>
              {tab === 'mine'
                ? `已用 ${activeMine} / ${TOKEN_LIMIT} 个有效令牌；到期前轮换可无缝换新（旧令牌立即失效）。`
                : '按用户与状态查看；吊销需要填写原因并写入审计。'}
            </p>
          </div>
          {tab === 'mine' ? <Badge tone={activeMine >= TOKEN_LIMIT ? 'warning' : 'success'}>{activeMine}/{TOKEN_LIMIT}</Badge> : null}
        </header>

        {tab === 'mine' ? (
          mine.loading && !mine.data ? (
            <div className="p-5">
              <LoadingBlock label="正在读取令牌…" />
            </div>
          ) : mine.error ? (
            <div className="p-5">
              <ErrorBlock message={mine.error} onRetry={mine.reload} />
            </div>
          ) : myTokens.length === 0 ? (
            <div className="p-5">
              <EmptyState
                icon={KeyRound}
                title="还没有 API 令牌"
                description="签发令牌后可在 Agent 或脚本中使用；建议按用途命名并只勾选必需的作用域。"
                action={
                  <button className="btn btn-primary" onClick={() => setIssueOpen(true)}>
                    <KeyRound size={15} />
                    签发令牌
                  </button>
                }
              />
            </div>
          ) : (
            <TokenTable
              tokens={myTokens}
              showUser={false}
              scopeLabels={scopeLabels}
              onRotate={(token) => setRotating(token)}
              onRevoke={(token) => {
                setRevokeReason('');
                setRevokeError('');
                setRevoking({ token, admin: false });
              }}
            />
          )
        ) : all.loading && !all.data ? (
          <div className="p-5">
            <LoadingBlock label="正在读取全部令牌…" />
          </div>
        ) : all.error ? (
          <div className="p-5">
            <ErrorBlock message={all.error} onRetry={all.reload} />
          </div>
        ) : filteredAll.length === 0 ? (
          <div className="p-5">
            <EmptyState icon={ShieldOff} title="当前筛选下没有令牌" description="调整状态或到期筛选。" />
          </div>
        ) : (
          <TokenTable
            tokens={filteredAll}
            showUser
            scopeLabels={scopeLabels}
            onRevoke={(token) => {
              setRevokeReason('');
              setRevokeError('');
              setRevoking({ token, admin: true });
            }}
          />
        )}
      </section>

      <IssueTokenModal
        open={issueOpen}
        scopes={scopeOptions}
        activeCount={activeMine}
        onClose={() => setIssueOpen(false)}
        onIssued={async (result) => {
          setIssueOpen(false);
          setPlaintext({ title: '新令牌已签发', value: result.plaintext, note: result.warning });
          await reloadAll();
        }}
      />

      <ConfirmDialog
        open={Boolean(rotating)}
        onClose={() => setRotating(null)}
        title="轮换令牌"
        confirmText="确认轮换"
        description={`轮换「${rotating?.name || ''}」会立即使旧令牌失效，并签发一个同名新令牌（新明文只显示一次）。`}
        onConfirm={async () => {
          if (!rotating) return;
          try {
            const result = await api.rotateToken(rotating.id);
            setRotating(null);
            setPlaintext({ title: `已轮换「${rotating.name}」`, value: result.plaintext, note: result.warning });
            await reloadAll();
          } catch (rotateError) {
            toast(errorText(rotateError), 'error');
          }
        }}
      />

      <Modal
        open={Boolean(revoking)}
        onClose={() => setRevoking(null)}
        title={revoking ? `吊销令牌 · ${revoking.token.name}` : '吊销令牌'}
        width={520}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setRevoking(null)}>
              取消
            </button>
            <button
              className="btn btn-danger"
              disabled={revoking?.admin && revokeReason.trim().length < 2}
              onClick={async () => {
                if (!revoking) return;
                try {
                  if (revoking.admin) await api.revokeAdminToken(revoking.token.id, revokeReason.trim());
                  else await api.revokeMyToken(revoking.token.id);
                  setRevoking(null);
                  toast('令牌已吊销');
                  await reloadAll();
                } catch (revokeFailure) {
                  setRevokeError(errorText(revokeFailure));
                }
              }}
            >
              确认吊销
            </button>
          </>
        }
      >
        {revoking ? (
          <div className="flex flex-col gap-3">
            <p className={CONFIRM_TEXT}>
              吊销后使用该令牌的 Agent / 脚本会立即失败（{revoking.token.tokenPrefix}…），且不可恢复。
            </p>
            {revoking.admin ? (
              <FormField label="吊销原因" required>
                <input
                  className={`input ${revokeError ? 'input-error' : ''}`}
                  value={revokeReason}
                  onChange={(event) => setRevokeReason(event.target.value)}
                  placeholder="例如：人员离职 / 令牌泄漏"
                />
              </FormField>
            ) : null}
            {revokeError ? <p className="field-error m-0">{revokeError}</p> : null}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(plaintext)}
        onClose={() => setPlaintext(null)}
        title={plaintext?.title || '令牌明文'}
        width={520}
        dismissible={false}
        footer={
          <button className="btn btn-primary" onClick={() => setPlaintext(null)}>
            我已保存
          </button>
        }
      >
        {plaintext ? (
          <div className="flex flex-col gap-3">
            <p className="m-0 text-[12px] leading-[1.7] text-[color:var(--ink-700)]">
              令牌明文只显示这一次，关闭后无法再次查看。
            </p>
            <div className="flex items-center gap-2 rounded-[10px] border border-[var(--accent-200)] bg-[var(--accent-50)] px-3 py-[10px]">
              <code
                ref={plaintextRef}
                className="min-w-0 flex-1 select-all break-all text-[12.5px] font-[600] text-[color:var(--accent-800)]"
              >
                {plaintext.value}
              </code>
              <button
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const ok = await copyText(plaintext.value);
                  if (ok) {
                    toast('令牌已复制');
                  } else {
                    selectNodeText(plaintextRef.current);
                    toast('复制不可用，已选中令牌，请按 Ctrl/Cmd+C 手动复制', 'error');
                  }
                }}
              >
                <Copy size={14} />
                复制
              </button>
            </div>
            <p className="m-0 text-[length:var(--text-meta)] text-[color:var(--ink-500)]">{plaintext.note}</p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function TokenTable({
  tokens,
  showUser,
  scopeLabels,
  onRotate,
  onRevoke
}: {
  tokens: TokenRow[];
  showUser: boolean;
  scopeLabels: Record<string, string>;
  onRotate?: (token: TokenRow) => void;
  onRevoke: (token: TokenRow) => void;
}) {
  return (
    <div className={TABLE_WRAP}>
      <table className={`${TABLE} min-w-[720px]!`}>
        <thead>
          <tr>
            <th className={TH}>名称</th>
            {showUser ? <th className={TH}>用户</th> : null}
            <th className={TH}>前缀</th>
            <th className={TH}>作用域</th>
            <th className={TH}>状态</th>
            <th className={TH}>到期</th>
            <th className={TH}>最近使用</th>
            <th className={`${TH} text-right`}>操作</th>
          </tr>
        </thead>
        <tbody>
          {tokens.map((token) => {
            const left = daysLeft(token.expiresAt);
            return (
              <tr key={token.id}>
                <td className={TD}>
                  <span className="flex flex-col gap-[2px]">
                    <span className="text-[12.5px] font-[600] text-[color:var(--ink-900)]">{token.name}</span>
                    <span className={MUTED}>创建于 {new Date(token.createdAt).toLocaleDateString('zh-CN')}</span>
                  </span>
                </td>
                {showUser ? <td className={TD}>{token.userName || `#${token.userId}`}</td> : null}
                <td className={TD}>
                  <code className="rounded-[4px] bg-[var(--surface-muted)] px-[6px] py-px text-[length:var(--text-meta)]">
                    {token.tokenPrefix}…
                  </code>
                </td>
                <td className={TD}>
                  <span className="flex flex-wrap gap-1">
                    {token.scopes.map((scope) => (
                      <Badge key={scope} tone="neutral">
                        <span title={scope}>{scopeLabels[scope] || scope}</span>
                      </Badge>
                    ))}
                  </span>
                </td>
                <td className={TD}>
                  <Badge tone={statusTone(token.status)} dot>
                    {statusLabel(token.status)}
                  </Badge>
                  {token.status === 'revoked' && token.revokeReason ? (
                    <span className={`${MUTED} ml-1`}>· {revokeReasonLabel(token.revokeReason)}</span>
                  ) : null}
                </td>
                <td className={TD}>
                  <span className="flex flex-col gap-[2px]">
                    <span>{new Date(token.expiresAt).toLocaleDateString('zh-CN')}</span>
                    {token.status === 'active' && left <= 7 ? (
                      <span className="text-[length:var(--text-meta)] text-[var(--warning-700)]">还剩 {Math.max(left, 0)} 天</span>
                    ) : null}
                  </span>
                </td>
                <td className={TD}>{token.lastUsedAt ? new Date(token.lastUsedAt).toLocaleString('zh-CN') : '从未使用'}</td>
                <td className={`${TD} ${ACTIONS}`}>
                  {onRotate && token.status === 'active' ? (
                    <button className="icon-button" aria-label={`轮换 ${token.name}`} title="轮换" onClick={() => onRotate(token)}>
                      <RotateCcw size={15} />
                    </button>
                  ) : null}
                  {token.status !== 'revoked' ? (
                    <button className="icon-button" aria-label={`吊销 ${token.name}`} title="吊销" onClick={() => onRevoke(token)}>
                      <Trash2 size={15} />
                    </button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function IssueTokenModal({
  open,
  scopes,
  activeCount,
  onClose,
  onIssued
}: {
  open: boolean;
  scopes: TokenScopeOption[];
  activeCount: number;
  onClose: () => void;
  onIssued: (result: { plaintext: string; warning: string }) => void;
}) {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [days, setDays] = useState('90');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const draftDirty = open && (name.trim().length > 0 || selected.length > 0 || days !== '90');
  const closeGuard = useGuardedClose(draftDirty, onClose, '令牌签发表单还有未提交的内容。');

  useEffect(() => {
    if (!open) return;
    setName('');
    setSelected([]);
    setDays('90');
    setError('');
  }, [open]);

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const result = await api.issueToken({
        name: name.trim(),
        scopes: selected,
        expiresInDays: Number(days)
      });
      onIssued({ plaintext: result.plaintext, warning: result.warning });
    } catch (issueError) {
      const apiError = issueError as ApiError;
      setError(apiError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Modal
      open={open}
      onClose={closeGuard.requestClose}
      title="签发 API 令牌"
      subtitle="按用途命名并只勾选必需的作用域；令牌不能执行审批、发布、回滚等决策动作。"
      width={640}
      footer={
        <>
          <button className="btn btn-ghost" onClick={closeGuard.requestClose} disabled={saving}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={submit}
            disabled={saving || name.trim().length === 0 || selected.length === 0}
          >
            {saving ? '签发中…' : '签发令牌'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-[9px] text-[12px] text-[color:var(--ink-700)]">
          <ShieldCheck size={15} className="text-[var(--accent-600)]" />
          当前有效令牌 <b>{activeCount}</b> / {TOKEN_LIMIT}；达到上限需先吊销不用的令牌。
        </div>
        <div className="form-grid">
          <FormField label="令牌名称" required>
            <input
              className={INPUT}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：需求 Agent / CI 脚本"
            />
          </FormField>
          <FormField label="有效期（天）" hint="支持 7–365 天">
            <input
              className="input"
              type="number"
              min={7}
              max={365}
              value={days}
              onChange={(event) => setDays(event.target.value)}
            />
          </FormField>
        </div>
        <section>
          <div className="mb-2 flex items-center gap-2">
            <strong className="text-[12px] font-[700] text-[color:var(--ink-900)]">作用域</strong>
            <span className={MUTED}>已选 {selected.length} 项；只读作用域不能修改数据</span>
            <button className="btn btn-ghost btn-sm ml-auto" onClick={() => setSelected([])} disabled={!selected.length}>
              清空
            </button>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2">
            {scopes.map((scope) => {
              const on = selected.includes(scope.key);
              return (
                <label
                  key={scope.key}
                  className={`flex cursor-pointer items-start gap-2 rounded-[10px] border px-[10px] py-[9px] text-left ${
                    on ? 'border-[var(--accent-600)] bg-[var(--accent-50)]' : 'border-[var(--line)] bg-[var(--surface)]'
                  }`}
                >
                  <Checkbox
                    checked={on}
                    onCheckedChange={(checked) =>
                      setSelected((current) =>
                        checked === true ? [...new Set([...current, scope.key])] : current.filter((key) => key !== scope.key)
                      )
                    }
                  />
                  <span className="flex min-w-0 flex-col gap-[2px]">
                    <span className="text-[12px] font-[600] text-[color:var(--ink-900)]">{scope.label}</span>
                    <span className="text-[length:var(--text-meta)] text-[color:var(--ink-600)]">{scope.hint}</span>
                    <code className="w-fit rounded-[4px] bg-[var(--surface-muted)] px-[5px] py-px text-[length:var(--text-meta)] text-[color:var(--ink-600)]">
                      {scope.key}
                    </code>
                  </span>
                </label>
              );
            })}
          </div>
        </section>
        {error ? <p className="field-error m-0">{error}</p> : null}
      </div>
    </Modal>
    {closeGuard.dialog}
    </>
  );
}
