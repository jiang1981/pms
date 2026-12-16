import { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Copy,
  KeyRound,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldOff,
  Trash2,
  UserMinus,
  UserRoundCheck,
  UserRoundX,
  type LucideIcon
} from 'lucide-react';
import { api, ApiError, type SystemUserInput } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { usePagination } from '../lib/usePagination';
import { Pager } from '../components/Pager';
import { Select } from '../components/ui/select';
import { Checkbox } from '../components/ui/checkbox';
import {
  Avatar,
  Badge,
  ConfirmDialog,
  EmptyState,
  ErrorBlock,
  FormField,
  LoadingBlock,
  Modal,
  PageHeader
} from '../components/ui';
import {
  ACTIONS,
  CONFIRM_TEXT,
  DenyNotice,
  DirtyBar,
  INPUT,
  MUTED,
  PANEL,
  PANEL_HEAD,
  PANEL_SUB,
  PANEL_TITLE,
  PermissionMatrix,
  TD,
  TH,
  TOOLBAR,
  TABLE,
  TABLE_WRAP
} from '../components/system-ui';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import type { DepartmentOption, PermissionGroup, RoleView, SystemUserRowV2, UserImpact } from '../lib/types';
import { formatDateTime, timeAgo } from '../lib/format';
import { copyText, selectNodeText } from '../lib/clipboard';

const STATUS_TABS: { key: '' | 'active' | 'disabled'; label: string }[] = [
  { key: '', label: '全部' },
  { key: 'active', label: '启用' },
  { key: 'disabled', label: '停用' }
];

const OFFBOARD_SCOPES: { key: string; label: string }[] = [
  { key: 'projects', label: '负责的项目' },
  { key: 'tasks', label: '在办任务' },
  { key: 'approvals', label: '待审批节点' },
  { key: 'departments', label: '部门负责人' },
  { key: 'issues', label: '负责的 Issue' },
  { key: 'members', label: '项目成员身份' }
];

interface Filters {
  keyword: string;
  roleId: number | null;
  departmentId: number | null;
  status: '' | 'active' | 'disabled';
}

const EMPTY_FILTERS: Filters = { keyword: '', roleId: null, departmentId: null, status: '' };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function Users() {
  const { can, actor, refreshSoft } = useSession();
  const { toast } = useToast();
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [searchText, setSearchText] = useState('');
  const [editing, setEditing] = useState<SystemUserRowV2 | 'new' | null>(null);
  const [actionUser, setActionUser] = useState<SystemUserRowV2 | null>(null);
  const [resetting, setResetting] = useState<SystemUserRowV2 | null>(null);
  const [offboarding, setOffboarding] = useState<SystemUserRowV2 | null>(null);
  const [deleting, setDeleting] = useState<SystemUserRowV2 | null>(null);
  const [statusTarget, setStatusTarget] = useState<{ user: SystemUserRowV2; next: 'active' | 'disabled' } | null>(null);
  const [pending, setPending] = useState<Record<number, { roleId?: number; departmentId?: number | null }>>({});
  const [savingInline, setSavingInline] = useState(false);
  const [resetResult, setResetResult] = useState<{ name: string; password: string; revoke: string } | null>(null);
  const secretRef = useRef<HTMLElement | null>(null);

  const { data, loading, error, errorCode, reload } = useApi(
    () =>
      api.listSystemUsers({
        keyword: filters.keyword || undefined,
        roleId: filters.roleId ?? undefined,
        departmentId: filters.departmentId ?? undefined,
        status: filters.status || undefined,
        pageSize: 100
      }),
    [filters.keyword, filters.roleId, filters.departmentId, filters.status]
  );
  const departments = useApi(() => api.getDepartments(), []);
  const permissions = useApi(
    () => api.listSystemPermissions(),
    [can('system:role') || can('system:user')]
  );

  const users = data?.items || [];
  const roles = data?.roles || [];
  const permissionGroups = permissions.data?.permissionGroups || permissions.data?.groups || [];
  const departmentOptions = departments.data?.departments || [];
  const editableRole = can('system:role');

  const backendTotal = data?.total ?? users.length;
  const pagination = usePagination(
    users,
    backendTotal > 100 ? 100 : 20,
    `${filters.keyword}|${filters.roleId}|${filters.departmentId}|${filters.status}`
  );

  const lastAdmin = users.find((user) => user.lastAdmin) || null;

  const dirtyCount = Object.keys(pending).length;
  const guard = useUnsavedGuard(dirtyCount > 0, '账号列表还有未保存的角色/部门修改。');

  useEffect(() => {
    if (!data) return;
    // 服务端刷新后丢弃已不存在的脏记录，避免保存到过期行
    setPending((current) => {
      const next: typeof current = {};
      for (const [id, patch] of Object.entries(current)) {
        if (data.items.some((user) => user.id === Number(id))) next[Number(id)] = patch;
      }
      return next;
    });
  }, [data]);

  const applySearch = () => setFilters((current) => ({ ...current, keyword: searchText.trim() }));

  const resetFilters = () => {
    setSearchText('');
    setFilters(EMPTY_FILTERS);
  };

  const stage = (user: SystemUserRowV2, patch: { roleId?: number; departmentId?: number | null }) => {
    setPending((current) => {
      const base = current[user.id] || {};
      const next = { ...base, ...patch };
      const unchangedRole = (next.roleId ?? user.roleId) === user.roleId;
      const unchangedDept = (next.departmentId === undefined ? user.departmentId : next.departmentId) === user.departmentId;
      if (unchangedRole && unchangedDept) {
        const copy = { ...current };
        delete copy[user.id];
        return copy;
      }
      return { ...current, [user.id]: next };
    });
  };

  const saveInline = async () => {
    setSavingInline(true);
    let ok = 0;
    const failures: string[] = [];
    for (const [id, patch] of Object.entries(pending)) {
      try {
        await api.updateSystemUser(Number(id), patch);
        ok += 1;
      } catch (saveError) {
        failures.push(errorText(saveError));
      }
    }
    setSavingInline(false);
    setPending({});
    await reload();
    refreshSoft();
    if (failures.length) toast(`已保存 ${ok} 项，${failures.length} 项失败：${failures[0]}`, 'error');
    else toast(`已保存 ${ok} 项变更`);
  };

  if (loading && !data) return <LoadingBlock label="正在读取账号列表…" />;
  if (error && errorCode === 'FORBIDDEN') {
    return (
      <div className="page">
        <EmptyState
          icon={ShieldOff}
          tone="warning"
          title="没有用户管理权限"
          description="当前角色缺少「用户管理（system:user）」，请联系系统管理员开放。"
        />
      </div>
    );
  }
  if (error && !data) return <ErrorBlock message={error} onRetry={reload} />;

  return (
    <div className="page">
      <PageHeader
        eyebrow="系统设置"
        title="用户管理"
        description="维护账号、部门与角色；角色、部门改动先在行内标记，底部统一保存。停用、重置密码、离职交接都会立即撤销该账号的会话与令牌。"
        actions={
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary" onClick={() => reload()} disabled={loading}>
              <RefreshCw size={15} />
              刷新
            </button>
            <button className="btn btn-primary" onClick={() => setEditing('new')}>
              <Plus size={15} />
              新建账号
            </button>
          </div>
        }
      />

      <div className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(154px,1fr))] gap-3">
        {[
          {
            label: '账号总数',
            value: data?.counts?.total ?? 0,
            hint: '不含服务账号',
            tip: `停用 ${data?.counts?.disabled ?? 0} · 未分配角色 ${data?.counts?.withoutRole ?? 0} · 本月新增 ${data?.counts?.newThisMonth ?? 0}`
          },
          { label: '启用', value: data?.counts?.active ?? 0, hint: '可正常登录', tip: '与账号总数同一口径，仅统计启用状态' }
        ].map((item) => (
          <section key={item.label} className="panel px-4 py-[13px]" title={item.tip}>
            <p className="m-0 text-[length:var(--text-meta)] font-[600] tracking-[0.05em] text-[color:var(--ink-500)]">
              {item.label}
            </p>
            <strong className="mt-1 block text-[22px] font-[650] leading-[1.15] tracking-[-0.04em] text-[color:var(--ink-900)]">
              {item.value}
            </strong>
            <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)]">{item.hint}</span>
          </section>
        ))}
      </div>

      <div className={TOOLBAR}>
        <div className="input-icon-wrap min-w-[190px] flex-[0_1_260px]">
          <Search size={15} />
          <input
            className={INPUT}
            placeholder="搜索姓名 / 登录名 / 工号 / 邮箱"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') applySearch();
            }}
            aria-label="搜索账号"
          />
        </div>
        <button className="btn btn-secondary btn-sm" onClick={applySearch}>
          搜索
        </button>
        <Select
          value={filters.roleId ? String(filters.roleId) : ''}
          options={[{ value: '', label: '全部角色' }, ...roles.map((role) => ({ value: String(role.id), label: role.label }))]}
          onChange={(value) => setFilters((current) => ({ ...current, roleId: value ? Number(value) : null }))}
          ariaLabel="角色筛选"
          triggerClassName="min-w-[140px]"
        />
        <Select
          value={filters.departmentId ? String(filters.departmentId) : ''}
          options={[
            { value: '', label: '全部部门' },
            ...departmentOptions.map((department) => ({ value: String(department.id), label: department.name }))
          ]}
          onChange={(value) =>
            setFilters((current) => ({ ...current, departmentId: value ? Number(value) : null }))
          }
          ariaLabel="部门筛选"
          triggerClassName="min-w-[140px]"
        />
        <div className="segmented segmented-strip">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.key || 'all'}
              className={filters.status === tab.key ? 'active' : ''}
              onClick={() => setFilters((current) => ({ ...current, status: tab.key }))}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button className="btn btn-ghost btn-sm ml-auto" onClick={resetFilters}>
          重置
        </button>
      </div>

      <section className={PANEL}>
        <header className={PANEL_HEAD}>
          <div>
            <h2 className={PANEL_TITLE}>账号列表</h2>
            <p className={PANEL_SUB}>
              共 {data?.total ?? 0} 个账号；当前筛选 {users.length} 个。最后管理员按有效权限保护，不能降级、停用或删除。
            </p>
          </div>
          {lastAdmin ? <Badge tone="info">最后管理员：{lastAdmin.name}</Badge> : null}
        </header>

        {users.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="当前筛选下没有账号"
              description="调整搜索条件，或新建一个账号并分配部门与角色。"
              action={
                <button className="btn btn-primary" onClick={() => setEditing('new')}>
                  <Plus size={15} />
                  新建账号
                </button>
              }
            />
          </div>
        ) : (
          <div className={TABLE_WRAP}>
            <table className={`${TABLE} min-w-[700px]!`}>
              <thead>
                <tr>
                  <th className={TH}>成员</th>
                  <th className={TH}>部门</th>
                  <th className={TH}>角色</th>
                  <th className={`${TH} max-[900px]:hidden`}>数据范围</th>
                  <th className={TH}>状态</th>
                  <th className={`${TH} max-[900px]:hidden`}>最近活跃</th>
                  <th className={`${TH} text-right`}>操作</th>
                </tr>
              </thead>
              <tbody>
                {pagination.items.map((user) => {
                  const patch = pending[user.id] || {};
                  const roleValue = String(patch.roleId ?? user.roleId);
                  const departmentValue =
                    patch.departmentId === undefined
                      ? user.departmentId
                        ? String(user.departmentId)
                        : ''
                      : patch.departmentId
                        ? String(patch.departmentId)
                        : '';
                  const isSelf = actor?.name === user.name;
                  const isLastAdmin = user.lastAdmin;
                  const roleLocked = !editableRole || isSelf || isLastAdmin || user.isService;
                  return (
                    <tr
                      key={user.id}
                      className={`${user.status === 'disabled' ? '[&_td]:text-[color:var(--ink-500)]' : ''} ${
                        pending[user.id] ? 'bg-[var(--warning-50)]' : ''
                      }`}
                    >
                      <td className={TD}>
                        <div className="flex items-center gap-[10px]">
                          <Avatar name={user.name} size={30} />
                          <div className="flex min-w-0 flex-col gap-[2px]">
                            <span className="flex flex-wrap items-center gap-[6px] text-[12.5px] font-[600] text-[color:var(--ink-900)]">
                              {user.name}
                              {isSelf ? <Badge tone="neutral">当前账号</Badge> : null}
                              {isLastAdmin ? <Badge tone="info">最后管理员</Badge> : null}
                              {user.isService ? <Badge tone="neutral">服务账号</Badge> : null}
                            </span>
                            <span className={MUTED}>
                              {user.username || '未设置登录名'}
                              {user.employeeId ? ` · 工号 ${user.employeeId}` : ''}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className={TD}>
                        {user.isService ? (
                          <span>{user.departmentName || '—'}</span>
                        ) : (
                          <Select
                            value={departmentValue}
                            options={[
                              { value: '', label: '未分配' },
                              ...departmentOptions.map((department) => ({
                                value: String(department.id),
                                label: department.name
                              }))
                            ]}
                            onChange={(value) =>
                              stage(user, { departmentId: value ? Number(value) : null })
                            }
                            disabled={isSelf}
                            ariaLabel={`调整 ${user.name} 的部门`}
                            triggerClassName="min-w-[132px]"
                            size="sm"
                          />
                        )}
                      </td>
                      <td className={TD}>
                        {user.isService ? (
                          <span>{user.roleLabel}</span>
                        ) : (
                          <div className="flex flex-col gap-1">
                            <Select
                              value={roleValue}
                              options={roles.map((role) => ({ value: String(role.id), label: role.label }))}
                              onChange={(value) => stage(user, { roleId: Number(value) })}
                              disabled={roleLocked}
                              ariaLabel={`调整 ${user.name} 的角色`}
                              triggerClassName="min-w-[136px]"
                              size="sm"
                            />
                            {!editableRole ? (
                              <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                                需要「角色与权限设置」权限
                              </span>
                            ) : isLastAdmin ? (
                              <span className="text-[length:var(--text-meta)] text-[color:var(--warning-700)]">
                                最后管理员不可降级
                              </span>
                            ) : null}
                          </div>
                        )}
                      </td>
                      <td className={`${TD} max-[900px]:hidden`}>
                        {roles.find((role) => role.id === user.roleId)?.dataScope
                          ? scopeLabel(roles.find((role) => role.id === user.roleId)?.dataScope, permissions.data?.dataScopes)
                          : '—'}
                      </td>
                      <td className={`${TD} whitespace-nowrap`}>
                        <Badge
                          tone={user.status === 'active' ? 'success' : user.status === 'service' ? 'neutral' : 'warning'}
                          dot
                        >
                          {user.status === 'active' ? '启用' : user.status === 'service' ? '服务账号' : '停用'}
                        </Badge>
                        {user.mustChangePassword ? (
                          <span className="ml-2 text-[length:var(--text-meta)] text-[color:var(--ink-500)]">待改密</span>
                        ) : null}
                      </td>
                      <td className={`${TD} max-[900px]:hidden`}>{user.lastActiveAt ? timeAgo(user.lastActiveAt) : '未登录'}</td>
                      <td className={`${TD} ${ACTIONS}`}>
                        <button
                          className="icon-button"
                          aria-label={`编辑 ${user.name}`}
                          title="编辑资料"
                          onClick={() => setEditing(user)}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label={`更多操作 ${user.name}`}
                          title="更多操作"
                          onClick={() => setActionUser(user)}
                        >
                          <MoreHorizontal size={15} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] bg-[var(--surface-soft)] px-[18px] py-[10px]">
          <span className={MUTED}>
            显示 {pagination.from}-{pagination.to} / 共 {pagination.total} 个账号
            {backendTotal > 100 ? '（服务端仅返回前 100 个，请用搜索缩小范围）' : ''}
          </span>
          <Pager state={pagination} unit="个账号" flush sizes={[20, 50, 100]} />
        </div>
      </section>

      <DirtyBar
        count={dirtyCount}
        saving={savingInline}
        onSave={saveInline}
        onReset={() => setPending({})}
        hint="保存后立即生效；角色与附加权限受「不得超出自身权限」约束。"
      />
      {guard.dialog}

      <UserFormModal
        open={editing !== null}
        user={editing === 'new' ? null : editing}
        roles={roles}
        departments={departmentOptions}
        permissionGroups={permissionGroups}
        canGrantRole={editableRole}
        canEdit={!editing || editing === 'new' || !editing.lastAdmin}
        onClose={() => setEditing(null)}
        onSaved={async (message, credentials) => {
          setEditing(null);
          await reload();
          refreshSoft();
          if (credentials) setResetResult(credentials);
          toast(message);
        }}
      />

      <ActionModal
        user={actionUser}
        isLastAdmin={Boolean(actionUser?.lastAdmin)}
        isSelf={Boolean(actionUser && actor?.name === actionUser.name)}
        onClose={() => setActionUser(null)}
        onReset={() => {
          setResetting(actionUser);
          setActionUser(null);
        }}
        onOffboard={() => {
          setOffboarding(actionUser);
          setActionUser(null);
        }}
        onStatus={(next) => {
          if (actionUser) setStatusTarget({ user: actionUser, next });
          setActionUser(null);
        }}
        onDelete={() => {
          setDeleting(actionUser);
          setActionUser(null);
        }}
      />

      <ResetPasswordModal
        user={resetting}
        onClose={() => setResetting(null)}
        onDone={async (result) => {
          setResetting(null);
          setResetResult(result);
          await reload();
          toast(`已重置 ${result.name} 的密码`);
        }}
      />

      <OffboardModal
        user={offboarding}
        users={users.filter((user) => user.id !== offboarding?.id && user.status === 'active' && !user.isService)}
        onClose={() => setOffboarding(null)}
        onDone={async (message) => {
          setOffboarding(null);
          await reload();
          toast(message);
        }}
      />

      <ConfirmDialog
        open={Boolean(statusTarget)}
        onClose={() => setStatusTarget(null)}
        title={statusTarget?.next === 'disabled' ? '停用账号' : '启用账号'}
        confirmText={statusTarget?.next === 'disabled' ? '确认停用' : '确认启用'}
        description={
          statusTarget?.next === 'disabled'
            ? `停用「${statusTarget.user.name}」会立即撤销其 ${statusTarget.user.username ? '全部' : ''}会话与令牌；若有在途项目/任务/审批，需要先做离职交接或强制停用。`
            : `启用「${statusTarget?.user.name || ''}」后该账号可以重新登录；原密码仍为上次设置的值。`
        }
        onConfirm={async () => {
          if (!statusTarget) return;
          try {
            await api.setUserStatus(statusTarget.user.id, { status: statusTarget.next });
            setStatusTarget(null);
            await reload();
            toast(statusTarget.next === 'disabled' ? '账号已停用' : '账号已启用');
          } catch (statusError) {
            const apiError = statusError as ApiError;
            if (apiError.code === 'USER_HAS_OPEN_WORK') {
              toast('该账号还有在途工作，请改用「离职交接」或在交接弹窗内处理', 'error');
              setStatusTarget(null);
              setOffboarding(statusTarget.user);
              return;
            }
            toast(errorText(statusError), 'error');
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="删除账号"
        confirmText="确认删除"
        description={`删除「${deleting?.name || ''}」仅在无业务引用时允许；更安全的做法是停用或离职交接。此操作不可撤销。`}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.deleteSystemUser(deleting.id);
            setDeleting(null);
            await reload();
            toast('账号已删除');
          } catch (deleteError) {
            toast(errorText(deleteError), 'error');
          }
        }}
      />

      <Modal
        open={Boolean(resetResult)}
        onClose={() => setResetResult(null)}
        title="临时密码只显示一次"
        width={520}
        dismissible={false}
        footer={
          <button className="btn btn-primary" onClick={() => setResetResult(null)}>
            我已保存
          </button>
        }
      >
        {resetResult ? (
          <div className="flex flex-col gap-3">
            <p className={CONFIRM_TEXT.replace('[&_svg]:text-[var(--danger-600)]', '')}>
              请把下面的临时密码交给「{resetResult.name}」，首次登录会被要求修改密码。
            </p>
            <div className="flex items-center gap-2 rounded-[10px] border border-[var(--accent-200)] bg-[var(--accent-50)] px-3 py-[10px]">
              <code
                ref={secretRef}
                className="flex-1 select-all text-[14px] font-[600] tracking-[0.04em] text-[color:var(--accent-800)]"
              >
                {resetResult.password}
              </code>
              <button
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  const ok = await copyText(resetResult.password);
                  if (ok) {
                    toast('密码已复制');
                  } else {
                    selectNodeText(secretRef.current);
                    toast('复制不可用，已选中密码，请按 Ctrl/Cmd+C 手动复制', 'error');
                  }
                }}
              >
                <Copy size={14} />
                复制
              </button>
            </div>
            <p className="m-0 text-[length:var(--text-meta)] text-[color:var(--ink-500)]">{resetResult.revoke}</p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

function scopeLabel(value: string | undefined, options?: { key: string; label: string }[]) {
  if (!value) return '—';
  return options?.find((option) => option.key === value)?.label || value;
}

/* ------------------------------------------------------------------ */
/* 创建 / 编辑                                                         */
/* ------------------------------------------------------------------ */

interface UserFormState {
  name: string;
  username: string;
  employeeId: string;
  email: string;
  roleId: string;
  departmentId: string;
  status: 'active' | 'disabled';
  passwordMode: 'generate' | 'manual';
  password: string;
  extraPermissions: string[];
}

function userFormOf(user: SystemUserRowV2 | null): UserFormState {
  return {
    name: user?.name || '',
    username: user?.username || '',
    employeeId: user?.employeeId || '',
    email: user?.email || '',
    roleId: user ? String(user.roleId) : '',
    departmentId: user?.departmentId ? String(user.departmentId) : '',
    status: user?.status === 'disabled' ? 'disabled' : 'active',
    passwordMode: 'generate',
    password: '',
    extraPermissions: user ? [...user.extraPermissions] : []
  };
}

function UserFormModal({
  open,
  user,
  roles,
  departments,
  permissionGroups,
  canGrantRole,
  canEdit,
  onClose,
  onSaved
}: {
  open: boolean;
  user: SystemUserRowV2 | null;
  roles: RoleView[];
  departments: DepartmentOption[];
  permissionGroups: PermissionGroup[];
  canGrantRole: boolean;
  canEdit: boolean;
  onClose: () => void;
  onSaved: (message: string, credentials?: { name: string; password: string; revoke: string }) => void;
}) {
  const [form, setForm] = useState<UserFormState>(() => userFormOf(user));
  const [saving, setSaving] = useState(false);
  const [fieldError, setFieldError] = useState<{ field?: string; message: string } | null>(null);

  useEffect(() => {
    if (open) {
      setForm(userFormOf(user));
      setFieldError(null);
    }
  }, [open, user]);

  const update = (patch: Partial<UserFormState>) => setForm((current) => ({ ...current, ...patch }));

  const submit = async () => {
    setSaving(true);
    setFieldError(null);
    try {
      const payload: SystemUserInput = {
        name: form.name.trim(),
        employeeId: form.employeeId.trim(),
        email: form.email.trim(),
        roleId: form.roleId ? Number(form.roleId) : undefined,
        departmentId: form.departmentId ? Number(form.departmentId) : null
      };
      if (canGrantRole) payload.extraPermissions = form.extraPermissions;
      if (!user) {
        payload.username = form.username.trim() || undefined;
        payload.passwordMode = form.passwordMode;
        if (form.passwordMode === 'manual') payload.password = form.password;
        const result = await api.createSystemUser(payload);
        onSaved(`已创建账号「${result.user.name}」`, {
          name: result.user.name,
          password: result.initialPassword,
          revoke: '请通过安全渠道转交临时密码；对方首次登录后必须修改。'
        });
        return;
      }
      if (form.status !== user.status) payload.status = form.status;
      await api.updateSystemUser(user.id, payload);
      onSaved(`已更新「${form.name}」的资料`);
    } catch (saveError) {
      const apiError = saveError as ApiError;
      setFieldError({ field: apiError.field, message: errorText(saveError) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={user ? `编辑账号 · ${user.name}` : '新建账号'}
      subtitle={user ? '登录名创建后不可修改；角色与附加权限改动需要「角色与权限设置」权限。' : '账号、归属、权限三组字段；留空登录名时由系统自动生成。'}
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={saving || !canEdit}>
            {saving ? '保存中…' : user ? '保存资料' : '创建账号'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!canEdit ? <DenyNotice>最后一名系统管理员不能在这里降级或停用，请先指定另一位管理员。</DenyNotice> : null}
        {!canGrantRole ? (
          <DenyNotice>当前角色只有「用户管理」权限，角色与附加权限为只读；修改需要「角色与权限设置（system:role）」。</DenyNotice>
        ) : null}

        <section className="flex flex-col gap-3">
          <h3 className="m-0 text-[12px] font-[700] tracking-[0.06em] text-[color:var(--ink-900)]">账号</h3>
          <div className="form-grid">
            <FormField label="姓名" required>
              <input
                className={`input ${fieldError?.field === 'name' ? 'input-error' : ''}`}
                value={form.name}
                onChange={(event) => update({ name: event.target.value })}
                placeholder="与花名册一致"
              />
            </FormField>
            <FormField label="登录名" hint={user ? '创建后不可修改' : '留空则由系统生成'}>
              <input
                className={`input ${fieldError?.field === 'username' ? 'input-error' : ''}`}
                value={form.username}
                disabled={Boolean(user)}
                onChange={(event) => update({ username: event.target.value })}
                placeholder="字母开头，2–64 位"
              />
            </FormField>
            <FormField label="工号">
              <input
                className="input"
                value={form.employeeId}
                onChange={(event) => update({ employeeId: event.target.value })}
              />
            </FormField>
            <FormField label="邮箱">
              <input
                className="input"
                value={form.email}
                onChange={(event) => update({ email: event.target.value })}
              />
            </FormField>
            {!user ? (
              <>
                <FormField label="初始密码">
                  <Select
                    value={form.passwordMode}
                    options={[
                      { value: 'generate', label: '系统生成随机密码' },
                      { value: 'manual', label: '手动设置初始密码' }
                    ]}
                    onChange={(value) => update({ passwordMode: value as 'generate' | 'manual' })}
                    ariaLabel="初始密码方式"
                  />
                </FormField>
                {form.passwordMode === 'manual' ? (
                  <FormField label="初始密码" hint="需满足密码策略；首次登录强制修改">
                    <input
                      className={`input ${fieldError?.field === 'password' ? 'input-error' : ''}`}
                      type="password"
                      value={form.password}
                      onChange={(event) => update({ password: event.target.value })}
                    />
                  </FormField>
                ) : null}
              </>
            ) : (
              <FormField label="账号状态">
                <Select
                  value={form.status}
                  options={[
                    { value: 'active', label: '启用' },
                    { value: 'disabled', label: '停用' }
                  ]}
                  onChange={(value) => update({ status: value as 'active' | 'disabled' })}
                  disabled={!canEdit}
                  ariaLabel="账号状态"
                />
              </FormField>
            )}
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h3 className="m-0 text-[12px] font-[700] tracking-[0.06em] text-[color:var(--ink-900)]">归属</h3>
          <div className="form-grid">
            <FormField label="部门" hint="停用部门不能分配新用户">
              <Select
                value={form.departmentId}
                options={[
                  { value: '', label: '未分配部门' },
                  ...departments.map((department) => ({ value: String(department.id), label: department.name }))
                ]}
                onChange={(value) => update({ departmentId: value })}
                ariaLabel="部门"
              />
            </FormField>
            <FormField label="角色" required>
              <Select
                value={form.roleId}
                options={roles.map((role) => ({ value: String(role.id), label: role.label }))}
                onChange={(value) => update({ roleId: value })}
                disabled={!canGrantRole && Boolean(user)}
                ariaLabel="角色"
              />
            </FormField>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h3 className="m-0 text-[12px] font-[700] tracking-[0.06em] text-[color:var(--ink-900)]">附加权限</h3>
          {permissionGroups.length ? (
            <PermissionMatrix
              groups={permissionGroups}
              value={form.extraPermissions}
              onChange={(next) => update({ extraPermissions: next })}
              disabled={!canGrantRole}
              label="在角色权限之上追加"
            />
          ) : (
            <p className={MUTED}>权限目录加载中或不可见。</p>
          )}
        </section>

        {fieldError ? <p className="field-error m-0">{fieldError.message}</p> : null}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* 行操作 / 重置密码 / 离职交接                                        */
/* ------------------------------------------------------------------ */

function ActionModal({
  user,
  isLastAdmin,
  isSelf,
  onClose,
  onReset,
  onOffboard,
  onStatus,
  onDelete
}: {
  user: SystemUserRowV2 | null;
  isLastAdmin: boolean;
  isSelf: boolean;
  onClose: () => void;
  onReset: () => void;
  onOffboard: () => void;
  onStatus: (next: 'active' | 'disabled') => void;
  onDelete: () => void;
}) {
  return (
    <Modal open={Boolean(user)} onClose={onClose} title={user ? `账号操作 · ${user.name}` : '账号操作'} width={520}>
      {user ? (
        <div className="flex flex-col gap-2">
          {isSelf || isLastAdmin ? (
            <DenyNotice>
              {isSelf ? '不能对当前登录账号执行停用、离职交接或删除。' : '最后一名系统管理员不能停用或删除，请先指定另一位管理员。'}
            </DenyNotice>
          ) : null}
          <ActionRow
            icon={KeyRound}
            title="重置密码"
            description="生成或手动设置临时密码，并撤销该账号全部会话与令牌。"
            onClick={onReset}
          />
          <ActionRow
            icon={user.status === 'active' ? UserRoundX : UserRoundCheck}
            title={user.status === 'active' ? '停用账号' : '启用账号'}
            description={
              user.status === 'active'
                ? '停用后立即无法登录；有在途工作需交接或强制停用。'
                : '恢复登录能力，原密码保持不变。'
            }
            disabled={user.isService || isSelf || (isLastAdmin && user.status === 'active')}
            onClick={() => onStatus(user.status === 'active' ? 'disabled' : 'active')}
          />
          <ActionRow
            icon={UserMinus}
            title="离职交接"
            description="先转移项目、任务、审批、部门与 Issue，再停用账号。"
            disabled={user.isService || isSelf || isLastAdmin}
            onClick={onOffboard}
          />
          <ActionRow
            icon={Trash2}
            title="删除账号"
            description="仅在无业务引用时允许；删除后不可恢复。"
            danger
            disabled={user.isService || isSelf || isLastAdmin}
            onClick={onDelete}
          />
        </div>
      ) : null}
    </Modal>
  );
}

function ActionRow({
  icon: Icon,
  title,
  description,
  onClick,
  disabled,
  danger
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex w-full items-start gap-3 rounded-[10px] border border-[var(--line)] bg-[var(--surface)] px-3 py-[11px] text-left transition-[border-color,background] duration-[160ms] enabled:hover:border-[var(--accent-200)] enabled:hover:bg-[var(--accent-50)] disabled:cursor-not-allowed disabled:opacity-50 ${
        danger ? '[&_svg]:text-[var(--danger-600)]' : '[&_svg]:text-[var(--accent-600)]'
      }`}
    >
      <Icon size={16} />
      <span className="flex min-w-0 flex-col gap-[2px]">
        <span className="text-[12.5px] font-[600] text-[color:var(--ink-900)]">{title}</span>
        <span className="text-[length:var(--text-meta)] leading-[1.55] text-[color:var(--ink-500)]">{description}</span>
      </span>
      <ChevronRight size={16} className="ml-auto shrink-0 self-center text-[color:var(--ink-300)]" />
    </button>
  );
}

function ResetPasswordModal({
  user,
  onClose,
  onDone
}: {
  user: SystemUserRowV2 | null;
  onClose: () => void;
  onDone: (result: { name: string; password: string; revoke: string }) => void;
}) {
  const [mode, setMode] = useState<'generate' | 'manual'>('generate');
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (user) {
      setMode('generate');
      setPassword('');
      setError('');
    }
  }, [user]);

  const submit = async () => {
    if (!user) return;
    setSaving(true);
    setError('');
    try {
      const result = await api.resetUserPassword(user.id, {
        mode,
        password: mode === 'manual' ? password : undefined
      });
      onDone({
        name: user.name,
        password: result.initialPassword || password,
        revoke: `已撤销 ${result.sessionsRevoked} 个会话与 ${result.tokensRevoked} 个令牌；对方首次登录必须修改密码。`
      });
    } catch (resetError) {
      setError(errorText(resetError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(user)}
      onClose={onClose}
      title={user ? `重置密码 · ${user.name}` : '重置密码'}
      width={520}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn btn-danger" onClick={submit} disabled={saving}>
            {saving ? '重置中…' : '确认重置'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className={CONFIRM_TEXT}>
          重置后该账号的全部会话与令牌立即失效，下次登录必须修改密码。
        </p>
        <FormField label="重置方式">
          <Select
            value={mode}
            options={[
              { value: 'generate', label: '系统生成随机临时密码' },
              { value: 'manual', label: '手动设置临时密码' }
            ]}
            onChange={(value) => setMode(value as 'generate' | 'manual')}
            ariaLabel="重置方式"
          />
        </FormField>
        {mode === 'manual' ? (
          <FormField label="临时密码" hint="需满足密码策略（长度、复杂度、不含姓名）">
            <input className="input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} />
          </FormField>
        ) : null}
        {error ? <p className="field-error m-0">{error}</p> : null}
      </div>
    </Modal>
  );
}

function OffboardModal({
  user,
  users,
  onClose,
  onDone
}: {
  user: SystemUserRowV2 | null;
  users: SystemUserRowV2[];
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [impact, setImpact] = useState<UserImpact | null>(null);
  const [loading, setLoading] = useState(false);
  const [transferTo, setTransferTo] = useState('');
  const [scope, setScope] = useState<string[]>(OFFBOARD_SCOPES.map((item) => item.key));
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!user) return;
    setTransferTo('');
    setScope(OFFBOARD_SCOPES.map((item) => item.key));
    setReason('');
    setError('');
    setImpact(null);
    setLoading(true);
    api
      .getUserImpact(user.id)
      .then((result) => setImpact(result.impact))
      .catch((impactError) => setError(errorText(impactError)))
      .finally(() => setLoading(false));
  }, [user]);

  const submit = async () => {
    if (!user) return;
    if (!transferTo) {
      setError('请选择在职的接收人');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await api.offboardUser(user.id, {
        transferTo: Number(transferTo),
        reason: reason.trim(),
        scope
      });
      onDone(`已完成「${user.name}」的离职交接并停用账号`);
    } catch (offboardError) {
      setError(errorText(offboardError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(user)}
      onClose={onClose}
      title={user ? `离职交接 · ${user.name}` : '离职交接'}
      subtitle="先转移在途工作，再停用账号；交接记录写入审计。"
      width={640}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn btn-danger" onClick={submit} disabled={saving || loading}>
            {saving ? '交接中…' : '确认交接并停用'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <section className="rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-[11px]">
          <strong className="text-[12px] text-[color:var(--ink-900)]">影响面</strong>
          {loading ? (
            <p className={MUTED}>正在统计…</p>
          ) : impact ? (
            <div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(148px,1fr))] gap-2 text-[12px] text-[color:var(--ink-700)]">
              <span>负责项目 {impact.ownedProjects.length} 个</span>
              <span>在办任务 {impact.openTasks} 个</span>
              <span>待审批 {impact.pendingApprovals} 个</span>
              <span>负责 Issue {impact.ownedIssues} 个</span>
              <span>管理项目成员 {impact.projectMemberships} 项</span>
              <span>部门负责人 {impact.managedDepartments.length} 个</span>
              <span>有效令牌 {impact.tokens} 个</span>
              <span>在线会话 {impact.sessions} 个</span>
            </div>
          ) : (
            <p className={MUTED}>影响面暂不可用。</p>
          )}
        </section>

        <div className="form-grid">
          <FormField label="接收人" required hint="必须是启用状态的在职账号">
            <Select
              value={transferTo}
              options={[
                { value: '', label: '请选择接收人' },
                ...users.map((item) => ({ value: String(item.id), label: `${item.name}（${item.roleLabel}）` }))
              ]}
              onChange={setTransferTo}
              ariaLabel="交接接收人"
            />
          </FormField>
          <FormField label="交接原因">
            <input className="input" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="例如：调岗 / 离职" />
          </FormField>
        </div>

        <section>
          <strong className="text-[12px] text-[color:var(--ink-900)]">交接范围</strong>
          <div className="mt-2 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-2">
            {OFFBOARD_SCOPES.map((item) => (
              <label
                key={item.key}
                className="inline-flex cursor-pointer items-center gap-2 rounded-[9px] border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[color:var(--ink-700)]"
              >
                <Checkbox
                  checked={scope.includes(item.key)}
                  onCheckedChange={(checked) =>
                    setScope((current) =>
                      checked === true ? [...new Set([...current, item.key])] : current.filter((key) => key !== item.key)
                    )
                  }
                />
                {item.label}
              </label>
            ))}
          </div>
        </section>

        {error ? <p className="field-error m-0">{error}</p> : null}
      </div>
    </Modal>
  );
}
