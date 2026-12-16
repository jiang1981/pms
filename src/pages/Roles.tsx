import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Search, ShieldCheck, Trash2, Users } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import { Badge, ConfirmDialog, EmptyState, ErrorBlock, FormField, LoadingBlock, Modal, PageHeader } from '../components/ui';
import {
  DataScopeCards,
  DenyNotice,
  DirtyBar,
  INPUT,
  MUTED,
  PANEL,
  PANEL_HEAD,
  PANEL_SUB,
  PANEL_TITLE,
  PermissionMatrix
} from '../components/system-ui';
import type { DataScopeOption, PermissionGroup, RoleView } from '../lib/types';

const FALLBACK_SCOPES: DataScopeOption[] = [
  { key: 'all', label: '全部', hint: '全部项目与全部部门数据' },
  { key: 'departmentAndSub', label: '本部门及下级', hint: '本部门与下级部门，加我负责/参与的部分' },
  { key: 'department', label: '本部门', hint: '本部门数据，加我负责/参与的部分' },
  { key: 'project', label: '项目关系', hint: '我负责或参与的项目' },
  { key: 'self', label: '仅本人负责', hint: '只看我负责的项目' }
];

interface RoleDraft {
  label: string;
  description: string;
  dataScope: string;
  permissions: string[];
}

function draftOf(role: RoleView): RoleDraft {
  return {
    label: role.label,
    description: role.description,
    dataScope: role.dataScope,
    permissions: [...role.permissions]
  };
}

function sameDraft(left: RoleDraft, right: RoleDraft): boolean {
  return (
    left.label === right.label &&
    left.description === right.description &&
    left.dataScope === right.dataScope &&
    [...left.permissions].sort().join(',') === [...right.permissions].sort().join(',')
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function Roles() {
  const { can, actor, refresh } = useSession();
  const { toast } = useToast();
  const { data, loading, error, reload } = useApi(() => api.listSystemRoles(), []);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<RoleDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [deleting, setDeleting] = useState<RoleView | null>(null);
  const [switchTarget, setSwitchTarget] = useState<RoleView | null>(null);

  const editable = can('system:role');
  const roles = data?.roles || [];
  const permissionGroups: PermissionGroup[] = data?.permissionGroups || [];
  const scopeOptions = data?.dataScopes?.length ? data.dataScopes : FALLBACK_SCOPES;

  const selected = roles.find((role) => role.id === selectedId) || null;
  const baseline = useMemo(() => (selected ? draftOf(selected) : null), [selected]);
  const dirty = Boolean(draft && baseline && !sameDraft(draft, baseline));
  const prevRoleId = useRef<number | null>(null);

  useEffect(() => {
    if (!roles.length) return;
    setSelectedId((current) => {
      if (current && roles.some((role) => role.id === current)) return current;
      if (actor) {
        const own = roles.find((role) => role.key === actor.roleKey);
        if (own) return own.id;
      }
      return roles[0].id;
    });
  }, [roles, actor]);

  useEffect(() => {
    if (!selected) return;
    setDraft(draftOf(selected));
    prevRoleId.current = selected.id;
  }, [selected?.id, selected?.updatedAt]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const filteredRoles = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return roles;
    return roles.filter((role) =>
      `${role.label}${role.key}${role.description}`.toLowerCase().includes(keyword)
    );
  }, [roles, search]);

  const pickRole = (role: RoleView) => {
    if (role.id === selected?.id) return;
    if (dirty) {
      setSwitchTarget(role);
      return;
    }
    setSelectedId(role.id);
  };

  const save = async () => {
    if (!selected || !draft) return;
    setSaving(true);
    try {
      await api.updateSystemRole(selected.id, {
        label: draft.label.trim(),
        description: draft.description.trim(),
        dataScope: draft.dataScope as RoleView['dataScope'],
        permissions: draft.permissions
      });
      await reload();
      refresh();
      toast(`「${selected.label}」已保存，影响 ${selected.memberCount ?? 0} 名成员，下次请求生效`);
    } catch (saveError) {
      toast(errorText(saveError), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) return <LoadingBlock label="正在读取角色与权限目录…" />;
  if (error && !data) return <ErrorBlock message={error} onRetry={reload} />;

  return (
    <div className="page">
      <PageHeader
        eyebrow="系统设置"
        title="角色设置"
        description="每名成员一个角色；角色决定可访问的页面与数据范围。权限改动保存后对新请求立即生效，已登录成员刷新后看到新菜单。"
        actions={
          <button className="btn btn-primary" onClick={() => setCreateOpen(true)} disabled={!editable}>
            <Plus size={15} />
            新建角色
          </button>
        }
      />

      {!editable ? (
        <DenyNotice>当前角色缺少「角色与权限设置（system:role）」，只能查看角色与权限矩阵。</DenyNotice>
      ) : null}

      <div className="grid grid-cols-[300px_minmax(0,1fr)] items-start gap-[18px] max-[1081px]:grid-cols-1">
        <section className={PANEL}>
          <header className={PANEL_HEAD}>
            <div>
              <h2 className={PANEL_TITLE}>角色</h2>
              <p className={PANEL_SUB}>共 {roles.length} 个角色，含内置与自定义。</p>
            </div>
          </header>
          <div className="border-b border-[var(--line)] px-3 py-[10px]">
            <div className="input-icon-wrap">
              <Search size={15} />
              <input
                className={INPUT}
                placeholder="搜索角色名称或标识"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="搜索角色"
              />
            </div>
          </div>
          <div className="flex max-h-[calc(100vh-360px)] flex-col overflow-y-auto p-2">
            {filteredRoles.length === 0 ? (
              <p className={`${MUTED} px-3 py-4`}>没有匹配「{search}」的角色。</p>
            ) : null}
            {filteredRoles.map((role) => {
              const active = role.id === selected?.id;
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => pickRole(role)}
                  aria-current={active ? 'true' : undefined}
                  className={`mt-[3px] grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-[10px] border px-3 py-[10px] text-left transition-[background,border-color] duration-[160ms] ${
                    active
                      ? 'border-[var(--accent-200)] bg-[var(--accent-50)] shadow-[inset_3px_0_0_var(--accent-600)]'
                      : 'border-transparent bg-transparent hover:bg-[var(--surface-soft)]'
                  }`}
                >
                  <span className="flex min-w-0 flex-col gap-[3px]">
                    <span className="flex items-center gap-[6px] text-[12.5px] font-[600] text-[color:var(--ink-900)]">
                      {role.label}
                      {role.scope === 'system' ? <Badge tone="neutral">内置</Badge> : <Badge tone="info">自定义</Badge>}
                    </span>
                    <span className="text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                      {role.key} · {role.permissionCount} 项权限
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-[5px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                    <Users size={13} />
                    {role.memberCount ?? 0}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section className={PANEL}>
          {!selected || !draft ? (
            <div className="p-5">
              <EmptyState title="请选择一个角色" description="左侧选择角色后可查看并调整数据范围与权限矩阵。" />
            </div>
          ) : (
            <>
              <header className={PANEL_HEAD}>
                <div className="min-w-0">
                  <h2 className={PANEL_TITLE}>{selected.label}</h2>
                  <p className={PANEL_SUB}>
                    {selected.key} · 成员 {selected.memberCount ?? 0} 人（启用 {selected.activeCount ?? 0} 人）
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {dirty ? <Badge tone="warning">有未保存修改</Badge> : null}
                  {selected.scope === 'custom' ? (
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => setDeleting(selected)}
                      disabled={!editable || dirty}
                      title={dirty ? '请先保存或撤销修改' : '删除自定义角色'}
                    >
                      <Trash2 size={14} />
                      删除
                    </button>
                  ) : null}
                </div>
              </header>

              <div className="flex flex-col gap-5 px-5 pb-5 pt-4">
                <div className="form-grid">
                  <FormField label="角色名称" required>
                    <input
                      className="input"
                      value={draft.label}
                      disabled={!editable}
                      onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                    />
                  </FormField>
                  <FormField label="角色说明">
                    <input
                      className="input"
                      value={draft.description}
                      disabled={!editable}
                      placeholder="一句话说明该角色的职责"
                      onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                    />
                  </FormField>
                </div>

                <section>
                  <div className="mb-2 flex items-baseline gap-2">
                    <strong className="text-[12px] font-[700] tracking-[0.04em] text-[color:var(--ink-900)]">
                      数据范围
                    </strong>
                    <span className={MUTED}>控制该角色能看到的项目与部门数据，越靠上范围越大。</span>
                  </div>
                  <DataScopeCards
                    options={scopeOptions}
                    value={draft.dataScope}
                    onChange={(value) => setDraft({ ...draft, dataScope: value })}
                    disabled={!editable}
                    memberCount={selected.memberCount}
                  />
                </section>

                <PermissionMatrix
                  groups={permissionGroups}
                  value={draft.permissions}
                  onChange={(next) => setDraft({ ...draft, permissions: next })}
                  disabled={!editable}
                />

                <section className="rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-[11px]">
                  <div className="flex items-center gap-[6px] text-[color:var(--ink-900)]">
                    <ShieldCheck size={15} className="text-[var(--accent-600)]" />
                    <strong className="text-[12px] font-[600]">已包含该角色的成员</strong>
                    <span className={`${MUTED} ml-auto`}>{selected.memberCount ?? 0} 人</span>
                  </div>
                  {selected.members?.length ? (
                    <div className="mt-2 flex flex-wrap gap-[7px]">
                      {selected.members.map((member) => (
                        <span
                          key={member.name}
                          className={`inline-flex items-center gap-[5px] rounded-full border px-[9px] py-[3px] text-[length:var(--text-meta)] ${
                            member.status === 'active'
                              ? 'border-[var(--line)] bg-[var(--surface)] text-[color:var(--ink-800)]'
                              : 'border-dashed border-[var(--line)] bg-[var(--surface-muted)] text-[color:var(--ink-500)]'
                          }`}
                        >
                          {member.name}
                          {member.status !== 'active' ? '（停用）' : ''}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className={`${MUTED} mt-2`}>还没有成员使用该角色。</p>
                  )}
                </section>

                <p className="m-0 text-[length:var(--text-meta)] text-[color:var(--ink-500)]">
                  说明：授予的权限不能超出你自身的有效权限；最后一名系统管理员按有效权限保护，不能在这里被降级。
                </p>
              </div>
            </>
          )}
        </section>
      </div>

      <DirtyBar
        count={dirty ? 1 : 0}
        saving={saving}
        onSave={save}
        onReset={() => selected && setDraft(draftOf(selected))}
        hint={selected ? `保存后影响 ${selected.memberCount ?? 0} 名成员，下次请求生效` : ''}
      />

      <CreateRoleModal
        open={createOpen}
        permissionGroups={permissionGroups}
        scopeOptions={scopeOptions}
        onClose={() => setCreateOpen(false)}
        onCreated={async (role) => {
          setCreateOpen(false);
          await reload();
          refresh();
          setSelectedId(role.id);
          toast(`已创建角色「${role.label}」`);
        }}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="删除角色"
        confirmText="确认删除"
        description={`删除「${deleting?.label || ''}」前必须先清空成员；该操作不可撤销。`}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.deleteSystemRole(deleting.id);
            setDeleting(null);
            await reload();
            toast('角色已删除');
          } catch (deleteError) {
            toast(errorText(deleteError), 'error');
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(switchTarget)}
        onClose={() => setSwitchTarget(null)}
        title="放弃未保存的修改？"
        confirmText="放弃并切换"
        description={`「${selected?.label || ''}」还有未保存的修改，切换角色会丢失这些改动。`}
        onConfirm={() => {
          if (switchTarget) {
            setDraft(null);
            setSelectedId(switchTarget.id);
          }
          setSwitchTarget(null);
        }}
      />
    </div>
  );
}

function CreateRoleModal({
  open,
  permissionGroups,
  scopeOptions,
  onClose,
  onCreated
}: {
  open: boolean;
  permissionGroups: PermissionGroup[];
  scopeOptions: DataScopeOption[];
  onClose: () => void;
  onCreated: (role: RoleView) => void;
}) {
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [dataScope, setDataScope] = useState('project');
  const [permissions, setPermissions] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setLabel('');
    setDescription('');
    setDataScope('project');
    setPermissions([]);
    setError('');
  }, [open]);

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const result = await api.createSystemRole({
        label: label.trim(),
        description: description.trim(),
        dataScope: dataScope as RoleView['dataScope'],
        permissions
      });
      onCreated(result.role);
    } catch (createError) {
      const apiError = createError as ApiError;
      setError(apiError.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建角色"
      subtitle="自定义角色只能勾选你自身拥有的权限；数据范围与权限组合决定成员可见的数据。"
      width={720}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={saving || permissions.length === 0 || label.trim().length < 2}>
            {saving ? '创建中…' : '创建角色'}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="form-grid">
          <FormField label="角色名称" required>
            <input className="input" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="例如：部门项目经理" />
          </FormField>
          <FormField label="角色说明">
            <input className="input" value={description} onChange={(event) => setDescription(event.target.value)} />
          </FormField>
        </div>
        <section>
          <strong className="mb-2 block text-[12px] font-[700] text-[color:var(--ink-900)]">数据范围</strong>
          <DataScopeCards options={scopeOptions} value={dataScope} onChange={setDataScope} />
        </section>
        <PermissionMatrix
          groups={permissionGroups}
          value={permissions}
          onChange={setPermissions}
          label="权限（至少 1 项）"
        />
        {error ? <p className="field-error m-0">{error}</p> : null}
      </div>
    </Modal>
  );
}
