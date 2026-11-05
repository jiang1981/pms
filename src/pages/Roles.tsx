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
import './system.css';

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
        permissions: ['report:write']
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
    <div className="page system-page roles-page">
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

      <div className="system-layout">
        <section className="panel role-list-panel">
          <header className="panel-head">
            <div>
              <h2>角色</h2>
              <p>{roles.length} 个角色 · {data?.users.length || 0} 个账号</p>
            </div>
            <Layers size={17} />
          </header>
          <div className="role-list">
            {roles.map((role) => {
              const memberCount = role.memberCount || 0;
              const disabledCount = memberCount - (role.activeCount || 0);
              return (
                <button
                  key={role.id}
                  className={`role-entry ${role.id === selectedId ? 'active' : ''}`}
                  onClick={() => setSelectedId(role.id)}
                >
                  <span className={`role-scope scope-${role.scope}`}>
                    {role.scope === 'system' ? '内置' : '自定义'}
                  </span>
                  <div className="role-entry-main">
                    <strong>{role.label}</strong>
                    <span>
                      {memberCount} 人参与 · {visiblePermissionCount(role.permissions, permissionGroups)} 项权限 · {dataScopeLabel(role.dataScope)}
                    </span>
                  </div>
                  {disabledCount > 0 ? <Badge tone="warning">{disabledCount} 个停用</Badge> : null}
                </button>
              );
            })}
          </div>
        </section>

        <section className="panel role-detail-panel">
          {!selected || !draft ? (
            <EmptyState icon={ShieldCheck} title="选择左侧角色" description="选中角色后可查看并调整它的权限矩阵。" />
          ) : (
            <>
              <header className="panel-head">
                <div>
                  <h2>{selected.label}</h2>
                  <p>{selected.description || '暂无角色说明'}</p>
                  <Badge tone="info">{dataScopeLabel(draft.dataScope)}</Badge>
                </div>
                <div className="role-detail-actions">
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

              <div className="role-meta form-grid">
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

              <div className="data-scope-block">
                <div className="permission-group-head">
                  <div>
                    <strong>数据范围</strong>
                    <span>角色能看到的项目与下属数据，不改变角色能做什么</span>
                  </div>
                  <Badge tone="info">{dataScopeLabel(draft.dataScope)}</Badge>
                </div>
                <div className="data-scope-options">
                  {DATA_SCOPE_OPTIONS.map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      className={`permission-item data-scope-card ${draft.dataScope === option.key ? 'on' : ''}`}
                      disabled={!editable}
                      onClick={() => setDraft({ ...draft, dataScope: option.key })}
                    >
                      <span className="permission-check">
                        {draft.dataScope === option.key ? <Check size={12} /> : null}
                      </span>
                      <div>
                        <strong>{option.label}</strong>
                        <span>{option.description}</span>
                        <em>{option.impact}</em>
                      </div>
                      <code>{option.key}</code>
                    </button>
                  ))}
                </div>
                {selected.scope === 'system' ? (
                  <p className="data-scope-warn">
                    内置角色的数据范围可以调整，但会立即影响该角色下所有成员的可见范围，保存前会再次确认。
                  </p>
                ) : null}
              </div>

              <div className="permission-matrix">
                {permissionGroups.map((group) => {
                  const keys = group.permissions.map((permission) => permission.key);
                  const checked = keys.filter((key) => draft.permissions.includes(key)).length;
                  const allChecked = checked === keys.length;
                  return (
                    <div className="permission-group" key={group.key}>
                      <div className="permission-group-head">
                        <div>
                          <strong>{group.label}</strong>
                          <span>{group.hint}</span>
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
                      <div className="permission-items">
                        {group.permissions.map((permission) => {
                          const isActive = draft.permissions.includes(permission.key);
                          return (
                            <button
                              key={permission.key}
                              className={`permission-item ${isActive ? 'on' : ''}`}
                              disabled={!editable}
                              onClick={() => toggle(permission.key)}
                            >
                              <span className="permission-check">
                                {isActive ? <Check size={12} /> : null}
                              </span>
                              <div>
                                <strong>{permission.label}</strong>
                                <span>{permission.hint}</span>
                              </div>
                              <code>{permission.key}</code>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="role-members">
                <header>
                  <Users size={16} />
                  <strong>成员</strong>
                  <span>{selected.members?.length || 0} 人使用该角色</span>
                </header>
                {selected.members?.length ? (
                  <div className="role-member-chips">
                    {selected.members.map((member) => (
                      <span
                        key={member.name}
                        className={`member-chip ${member.status !== 'active' ? 'disabled' : ''}`}
                      >
                        {member.name}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="role-member-empty">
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
        subtitle="自定义角色默认只拥有「编写周报」，创建后请在矩阵中补齐所需权限。"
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
        <p className="system-confirm">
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
