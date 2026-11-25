import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  KeyRound,
  Layers,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Users
} from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import {
  DATA_SCOPE_OPTIONS,
  dataScopeLabel,
  visiblePermissionCount,
  visiblePermissionGroups
} from '../lib/constants';
import type { DataScope, RbacData, RoleView } from '../lib/types';
import {
  Badge,
  EmptyState,
  ErrorBlock,
  FormField,
  LoadingBlock,
  Modal,
  PageHeader
} from '../components/ui';

const panelHeadClass =
  'panel-head flex items-start justify-between gap-4 border-b border-[var(--line)] px-5 py-[18px] [&_svg]:text-[color:var(--ink-300)]';
const panelTitleClass =
  'm-0 [font-family:var(--font-display)] text-[14.5px] font-bold text-[color:var(--ink-900)]';
const panelSubClass = 'mb-0 mt-[5px] text-[11px] leading-[1.6] text-[color:var(--ink-500)]';

const layoutClass =
  'grid grid-cols-[296px_minmax(0,1fr)] items-start gap-[18px] max-[1181px]:grid-cols-1';
const roleListClass = 'flex max-h-[640px] flex-col overflow-y-auto p-2';
const roleEntryBaseClass =
  'relative mt-[3px] grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-[11px] border border-transparent bg-transparent px-3 pb-3 pt-[11px] text-left transition-[background,border-color] duration-[0.16s] hover:bg-[var(--hover-surface)]';
const roleEntryActiveClass = 'border-[var(--accent-200)] bg-[var(--accent-50)] shadow-[inset_3px_0_0_var(--accent-600)]';
const roleEntryMainClass = 'flex min-w-0 flex-col gap-[3px]';
const roleEntryTitleClass = 'text-[12.5px] font-[600] text-[color:var(--ink-900)]';
const roleEntryMetaClass = 'text-[length:var(--text-meta)] tracking-[0.02em] text-[color:var(--ink-500)]';
const roleScopeClass =
  'col-span-full w-fit rounded-full bg-[var(--surface-muted)] px-[7px] py-[2px] text-[length:var(--text-meta)] font-[600] tracking-[0.08em] text-[color:var(--ink-500)]';
const roleScopeSystemClass = 'bg-[var(--accent-100)] text-[var(--accent-600)]';
const roleScopeCustomClass = 'bg-[var(--gold-100)] text-[var(--gold-700)]';
const roleDetailPanelClass = 'px-5 pb-[22px] pt-0';
const roleDetailActionsClass = 'flex items-center gap-2';

const permissionItemShapeClass =
  'items-start gap-[9px] rounded-[10px] border border-[var(--line)] bg-[var(--surface)] px-[10px] py-[9px] text-left transition-[border-color,background,box-shadow] duration-[0.16s] enabled:hover:border-[var(--hover-line)] enabled:hover:bg-[linear-gradient(var(--hover-wash),var(--hover-wash))] disabled:cursor-default disabled:opacity-75';
const permissionItemBaseClass = `grid grid-cols-[20px_minmax(0,1fr)] ${permissionItemShapeClass}`;
const permissionItemOnClass = 'border-[var(--accent-600)] bg-[var(--accent-50)] shadow-[0_2px_8px_rgba(47,107,95,0.1)]';
const permissionCheckClass =
  'mt-px inline-flex h-[18px] w-[18px] items-center justify-center rounded-[6px] border border-[var(--line-strong)] bg-[var(--surface)] text-white';
const permissionCheckOnClass = 'border-[var(--accent-600)] bg-[var(--accent-600)]';
const permissionItemMainClass = 'flex min-w-0 flex-col gap-[2px]';
const permissionItemTitleClass = 'text-[11.5px] font-[600] text-[color:var(--ink-900)]';
const permissionItemHintClass = 'text-[length:var(--text-meta)] leading-[1.55] text-[color:var(--ink-500)]';
const permissionCodeClass =
  'col-start-2 justify-self-start rounded-[5px] bg-[var(--surface-muted)] px-[6px] py-px text-[length:var(--text-meta)] text-[color:var(--ink-400)]';

const permissionMatrixClass = 'flex flex-col gap-4';
const permissionGroupHeadClass = 'flex items-center justify-between gap-3 px-[2px] pb-2';
const permissionGroupHeadMainClass = 'flex items-baseline gap-[9px]';
const permissionGroupTitleClass = 'text-[11.5px] font-bold tracking-[0.06em] text-[color:var(--ink-900)]';
const permissionGroupHintClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const permissionItemsClass =
  'grid grid-cols-[repeat(auto-fill,minmax(268px,1fr))] gap-2 rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-[10px]';

const dataScopeOptionsClass =
  'grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2 rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-[10px]';
const dataScopeCardClass = `grid grid-cols-[20px_minmax(0,1fr)_auto] ${permissionItemShapeClass}`;
const dataScopeImpactClass = 'not-italic text-[length:var(--text-meta)] text-[var(--accent-600)]';
const dataScopeImpactOnClass = 'text-[var(--accent-800)]';
const dataScopeWarnClass = 'mx-[2px] mb-0 mt-2 text-[length:var(--text-meta)] text-[var(--gold-700)]';

const roleMembersClass =
  'mt-5 rounded-xl border border-[var(--line)] bg-[var(--field-bg)] px-4 py-[15px]';
const roleMembersHeaderClass = 'flex items-center gap-2 text-[color:var(--ink-900)]';
const roleMembersTitleClass = 'text-[11.5px] font-bold tracking-[0.05em]';
const roleMembersCountClass = 'ml-auto text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const roleMemberChipsClass = 'mt-3 flex flex-wrap gap-[7px]';
const memberChipClass =
  'inline-flex items-center gap-[5px] rounded-full border border-[var(--line)] bg-[var(--surface)] px-[10px] py-1 text-[length:var(--text-meta)] text-[color:var(--ink-800)]';
const memberChipDisabledClass = 'border-dashed bg-[#f4f2f0] text-[color:var(--ink-400)]';
const roleMemberEmptyClass = 'mb-0 mt-[10px] text-[length:var(--text-meta)] leading-[1.65] text-[color:var(--ink-500)]';
const confirmClass =
  'm-0 flex items-start gap-[10px] text-[11.5px] leading-[1.7] text-[color:var(--ink-700)] [&_svg]:mt-[2px] [&_svg]:shrink-0 [&_svg]:text-[var(--danger-600)]';

interface RoleDraft {
  label: string;
  description: string;
  dataScope: DataScope;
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

export default function Roles() {
  const { can, actor } = useSession();
  const { toast } = useToast();
  const { data, loading, error, reload, setData } = useApi<RbacData>(() => api.getRbac(), []);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<RoleDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleting, setDeleting] = useState<RoleView | null>(null);
  const [form, setForm] = useState({ key: '', label: '', description: '' });

  const editable = can('system:role');
  const roles = data?.roles || [];
  const selected = roles.find((role) => role.id === selectedId) || null;
  /** 角色设置与用户附加权限共用同一份可见目录，计数也按它统计 */
  const permissionGroups = useMemo(
    () => visiblePermissionGroups(data?.permissionGroups || []),
    [data?.permissionGroups]
  );

  useEffect(() => {
    if (!roles.length) return;
    setSelectedId((current) => {
      if (current && roles.some((role) => role.id === current)) return current;
      if (actor && roleKeyMatches(actor.roleKey, roles)) return roles.find((role) => role.key === actor.roleKey)?.id ?? roles[0].id;
      return roles[0].id;
    });
  }, [roles, actor]);

  useEffect(() => {
    setDraft(selected ? draftOf(selected) : null);
  }, [selected?.id, selected?.updatedAt]);

  const dirty = Boolean(
    selected &&
      draft &&
      (draft.label !== selected.label ||
        draft.description !== selected.description ||
        draft.dataScope !== selected.dataScope ||
        draft.permissions.length !== selected.permissions.length ||
        draft.permissions.some((key) => !selected.permissions.includes(key)))
  );

  if (loading) return <LoadingBlock label="正在读取角色配置…" />;
  if (error) return <ErrorBlock message={error} onRetry={reload} />;

  const toggle = (key: string) => {
    if (!editable || !draft) return;
    setDraft({
      ...draft,
      permissions: draft.permissions.includes(key)
        ? draft.permissions.filter((item) => item !== key)
        : [...draft.permissions, key]
    });
  };

  const toggleGroup = (groupKey: string, checked: boolean) => {
    const group = permissionGroups.find((item) => item.key === groupKey);
    if (!group || !draft) return;
    const keys = group.permissions.map((permission) => permission.key);
    setDraft({
      ...draft,
      permissions: checked
        ? Array.from(new Set([...draft.permissions, ...keys]))
        : draft.permissions.filter((key) => !keys.includes(key))
    });
  };

  const save = async () => {
    if (!selected || !draft) return;
    if (
      selected.scope === 'system' &&
      draft.dataScope !== selected.dataScope &&
      !window.confirm(
        `「${selected.label}」是内置角色，数据范围改为「${dataScopeLabel(
          draft.dataScope
        )}」会影响全公司所有成员的可见范围，确认保存吗？`
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      const result = await api.updateRole(selected.id, draft);
      setData(result);
      toast('角色权限与数据范围已更新，成员下次请求即按新范围生效');
    } catch (saveError) {
      toast((saveError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const create = async () => {
    setSaving(true);
    try {
      const result = await api.createRole({
        key: form.key.trim() || undefined,
        label: form.label.trim(),
        description: form.description.trim(),
        permissions: ['daily:write']
      });
      setData(result);
      const created = result.role;
      if (created) setSelectedId(created.id);
      setCreateOpen(false);
      setForm({ key: '', label: '', description: '' });
      toast('自定义角色已创建，请勾选权限');
    } catch (createError) {
      toast((createError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      const result = await api.deleteRole(deleting.id);
      setData(result);
      setSelectedId(null);
      setDeleting(null);
      toast(`已删除角色「${deleting.label}」`);
      reload();
    } catch (deleteError) {
      toast((deleteError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="系统设置"
        title="角色设置"
        description="按模块维护权限矩阵与角色级数据范围；数据范围只决定能看到哪些业务数据，不改变角色能做什么。内置角色可调整权限与数据范围，不可删除。"
        actions={
          editable ? (
            <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
              <Plus size={16} />
              新建自定义角色
            </button>
          ) : null
        }
      />

      <div className={layoutClass}>
        <section className="panel overflow-hidden">
          <header className={panelHeadClass}>
            <div>
              <h2 className={panelTitleClass}>角色</h2>
              <p className={panelSubClass}>{roles.length} 个角色 · {data?.users.length || 0} 个账号</p>
            </div>
            <Layers size={17} />
          </header>
          <div className={roleListClass}>
            {roles.map((role) => {
              const memberCount = role.memberCount || 0;
              const disabledCount = memberCount - (role.activeCount || 0);
              return (
                <button
                  key={role.id}
                  className={`${roleEntryBaseClass} ${role.id === selectedId ? roleEntryActiveClass : ''}`}
                  onClick={() => setSelectedId(role.id)}
                >
                  <span
                    className={`${roleScopeClass} ${
                      role.scope === 'system' ? roleScopeSystemClass : roleScopeCustomClass
                    }`}
                  >
                    {role.scope === 'system' ? '内置' : '自定义'}
                  </span>
                  <div className={roleEntryMainClass}>
                    <strong className={roleEntryTitleClass}>{role.label}</strong>
                    <span className={roleEntryMetaClass}>
                      {memberCount} 人参与 · {visiblePermissionCount(role.permissions, permissionGroups)} 项权限 · {dataScopeLabel(role.dataScope)}
                    </span>
                  </div>
                  {disabledCount > 0 ? <Badge tone="warning">{disabledCount} 个停用</Badge> : null}
                </button>
              );
            })}
          </div>
        </section>

        <section className={`panel ${roleDetailPanelClass}`}>
          {!selected || !draft ? (
            <EmptyState icon={ShieldCheck} title="选择左侧角色" description="选中角色后可查看并调整它的权限矩阵。" />
          ) : (
            <>
              <header className={panelHeadClass}>
                <div>
                  <h2 className={panelTitleClass}>{selected.label}</h2>
                  <p className={panelSubClass}>{selected.description || '暂无角色说明'}</p>
                  <Badge tone="info">{dataScopeLabel(draft.dataScope)}</Badge>
                </div>
                <div className={roleDetailActionsClass}>
                  {selected.scope === 'custom' && editable ? (
                    <button className="btn btn-ghost btn-sm" onClick={() => setDeleting(selected)}>
                      <Trash2 size={15} />
                      删除
                    </button>
                  ) : null}
                  {dirty ? (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setDraft(draftOf(selected))}
                    >
                      <RotateCcw size={14} />
                      还原
                    </button>
                  ) : null}
                  {editable ? (
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={!dirty || saving}
                      onClick={save}
                    >
                      <Check size={15} />
                      保存修改
                    </button>
                  ) : (
                    <Badge tone="neutral">只读</Badge>
                  )}
                </div>
              </header>

              <div className="form-grid mt-[18px]">
                <FormField label="角色名称" required span={2}>
                  <input
                    className="input"
                    value={draft.label}
                    disabled={!editable}
                    onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                  />
                </FormField>
                <FormField label="角色说明" span={2}>
                  <textarea
                    className="input textarea"
                    rows={2}
                    value={draft.description}
                    disabled={!editable}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                  />
                </FormField>
              </div>

              <div className="mt-[18px]">
                <div className={permissionGroupHeadClass}>
                  <div className={permissionGroupHeadMainClass}>
                    <strong className={permissionGroupTitleClass}>数据范围</strong>
                    <span className={permissionGroupHintClass}>角色能看到的项目与下属数据，不改变角色能做什么</span>
                  </div>
                  <Badge tone="info">{dataScopeLabel(draft.dataScope)}</Badge>
                </div>
                <div className={dataScopeOptionsClass}>
                  {DATA_SCOPE_OPTIONS.map((option) => {
                    const isActive = draft.dataScope === option.key;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        className={`${dataScopeCardClass} ${isActive ? permissionItemOnClass : ''}`}
                        disabled={!editable}
                        onClick={() => setDraft({ ...draft, dataScope: option.key })}
                      >
                        <span className={`${permissionCheckClass} ${isActive ? permissionCheckOnClass : ''}`}>
                          {isActive ? <Check size={12} /> : null}
                        </span>
                        <div className={permissionItemMainClass}>
                          <strong className={permissionItemTitleClass}>{option.label}</strong>
                          <span className={permissionItemHintClass}>{option.description}</span>
                          <em className={`${dataScopeImpactClass} ${isActive ? dataScopeImpactOnClass : ''}`}>
                            {option.impact}
                          </em>
                        </div>
                        <code className={permissionCodeClass}>{option.key}</code>
                      </button>
                    );
                  })}
                </div>
                {selected.scope === 'system' ? (
                  <p className={dataScopeWarnClass}>
                    内置角色的数据范围可以调整，但会立即影响该角色下所有成员的可见范围，保存前会再次确认。
                  </p>
                ) : null}
              </div>

              <div className={permissionMatrixClass}>
                {permissionGroups.map((group) => {
                  const keys = group.permissions.map((permission) => permission.key);
                  const checked = keys.filter((key) => draft.permissions.includes(key)).length;
                  const allChecked = checked === keys.length;
                  return (
                    <div key={group.key}>
                      <div className={permissionGroupHeadClass}>
                        <div className={permissionGroupHeadMainClass}>
                          <strong className={permissionGroupTitleClass}>{group.label}</strong>
                          <span className={permissionGroupHintClass}>{group.hint}</span>
                        </div>
                        {editable ? (
                          <button
                            className="btn btn-ghost btn-sm"
                            onClick={() => toggleGroup(group.key, !allChecked)}
                          >
                            {allChecked ? '全部取消' : '全部勾选'}
                          </button>
                        ) : null}
                      </div>
                      <div className={permissionItemsClass}>
                        {group.permissions.map((permission) => {
                          const isActive = draft.permissions.includes(permission.key);
                          return (
                            <button
                              key={permission.key}
                              className={`${permissionItemBaseClass} ${isActive ? permissionItemOnClass : ''}`}
                              disabled={!editable}
                              onClick={() => toggle(permission.key)}
                            >
                              <span className={`${permissionCheckClass} ${isActive ? permissionCheckOnClass : ''}`}>
                                {isActive ? <Check size={12} /> : null}
                              </span>
                              <div className={permissionItemMainClass}>
                                <strong className={permissionItemTitleClass}>{permission.label}</strong>
                                <span className={permissionItemHintClass}>{permission.hint}</span>
                              </div>
                              <code className={permissionCodeClass}>{permission.key}</code>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className={roleMembersClass}>
                <header className={roleMembersHeaderClass}>
                  <Users size={16} />
                  <strong className={roleMembersTitleClass}>成员</strong>
                  <span className={roleMembersCountClass}>{selected.members?.length || 0} 人使用该角色</span>
                </header>
                {selected.members?.length ? (
                  <div className={roleMemberChipsClass}>
                    {selected.members.map((member) => (
                      <span
                        key={member.name}
                        className={`${memberChipClass} ${
                          member.status !== 'active' ? memberChipDisabledClass : ''
                        }`}
                      >
                        {member.name}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className={roleMemberEmptyClass}>
                    还没有成员使用该角色，可在「用户管理」中分配；勾选「角色与权限设置」前建议先分配成员。
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建自定义角色"
        subtitle="自定义角色默认只拥有「编写日报」，创建后请在矩阵中补齐所需权限。"
        width={560}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setCreateOpen(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={saving || form.label.trim().length < 2}
              onClick={create}
            >
              {saving ? '创建中…' : '创建角色'}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <FormField label="角色名称" required>
            <input
              className="input"
              placeholder="例如：试流鉴定专家"
              value={form.label}
              onChange={(event) => setForm({ ...form, label: event.target.value })}
            />
          </FormField>
          <FormField label="角色标识" hint="留空自动生成，仅限字母、数字、下划线、短横线">
            <input
              className="input"
              placeholder="trialExpert"
              value={form.key}
              onChange={(event) => setForm({ ...form, key: event.target.value })}
            />
          </FormField>
          <FormField label="角色说明" span={2}>
            <textarea
              className="input textarea"
              rows={3}
              placeholder="说明这个角色承担的职责与关注范围"
              value={form.description}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
            />
          </FormField>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="删除自定义角色"
        width={440}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setDeleting(null)}>
              取消
            </button>
            <button className="btn btn-danger" disabled={saving} onClick={remove}>
              {saving ? '删除中…' : '确认删除'}
            </button>
          </>
        }
      >
        <p className={confirmClass}>
          <KeyRound size={18} />
          删除「{deleting?.label}」后不可恢复，角色下的成员需要先在用户管理中重新分配。
        </p>
      </Modal>
    </div>
  );
}

function roleKeyMatches(key: string, roles: RoleView[]) {
  return roles.some((role) => role.key === key);
}
