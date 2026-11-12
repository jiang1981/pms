import { useMemo, useState } from 'react';
import { Check, History, Pause, Play, Plus, Search, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { usePagination } from '../lib/usePagination';
import { Pager } from '../components/Pager';
import { Select } from '../components/ui/select';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import {
  HIDDEN_PERMISSION_KEYS,
  MEMBERS,
  visiblePermissionCount,
  visiblePermissionGroups
} from '../lib/constants';
import { formatDateTime, timeAgo } from '../lib/format';
import type { RbacData, RoleView, SystemUserRow } from '../lib/types';
import {
  Avatar,
  Badge,
  EmptyState,
  ErrorBlock,
  FormField,
  LoadingBlock,
  Modal,
  PageHeader
} from '../components/ui';
import './system.css';

const AUDIT_ACTION_LABELS: Record<string, string> = {
  create_role: '新建角色',
  update_role: '调整角色',
  delete_role: '删除角色',
  create_user: '新建账号',
  update_user: '调整账号',
  delete_user: '删除账号',
  create_team: '新建团队',
  update_team: '调整团队',
  delete_team: '删除团队',
  create_department: '新建部门',
  update_department: '调整部门',
  delete_department: '删除部门',
  add_team_member: '成员加入团队',
  remove_team_member: '成员移出团队',
  update_team_position: '调整成员岗位',
  update_flow: '修改审批流',
  reset_flow: '重置审批流',
  approve_requirement_change: '需求变更通过',
  reject_requirement_change: '需求变更驳回',
  create_requirement_change: '发起需求变更',
  withdraw_requirement_change: '撤回需求变更',
  remind_requirement_change: '提醒变更评审',
  withdraw_requirement: '撤回需求',
  update_requirement: '修改需求',
  submit_requirement: '提交需求',
  remind_requirement: '提醒需求评审',
  add_requirement_note: '新增需求备注',
  add_requirement_note_reply: '回复需求备注',
  delete_requirement_note: '删除需求备注',
  add_issue_note: '新增 Issue 备注',
  add_issue_note_reply: '回复 Issue 备注',
  initiate_project_startup: '发起启动确认',
  confirm_project_startup: '确认启动',
  reject_project_startup: '拒绝启动',
  withdraw_project_startup: '撤回启动确认',
  auto_confirm_project_startup: '负责人自动确认',
  auto_launch_project: '自动进入进行中',
  launch_project: '项目启动'
};

export default function Users() {
  const { can, actor } = useSession();
  const { toast } = useToast();
  const { data, loading, error, reload, setData } = useApi<RbacData>(() => api.getRbac(), []);
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<SystemUserRow | null>(null);
  const [extraTarget, setExtraTarget] = useState<SystemUserRow | null>(null);
  const [extraDraft, setExtraDraft] = useState<string[]>([]);
  const [form, setForm] = useState({ name: '', employeeId: '', email: '', roleId: 0 });

  const editable = can('system:user');
  const roles: RoleView[] = data?.roles || [];
  const users = data?.users || [];
  const extraRolePermissions = roles.find((role) => role.id === extraTarget?.roleId)?.permissions || [];

  /** 附加权限弹窗实际展示的目录与计数同源：先过滤隐藏项，再用它统计 */
  const extraPermissionGroups = useMemo(
    () => visiblePermissionGroups(data?.permissionGroups || []),
    [data?.permissionGroups]
  );

  const extraVisibleKeys = useMemo(
    () => extraPermissionGroups.flatMap((group) => group.permissions.map((permission) => permission.key)),
    [extraPermissionGroups]
  );

  /** 只统计目录中真实展示的权限；角色已含的附加项不重复计入「附加」 */
  const extraRoleCount = extraRolePermissions.filter((key) => extraVisibleKeys.includes(key)).length;
  const extraDraftCount = extraDraft.filter(
    (key) => extraVisibleKeys.includes(key) && !extraRolePermissions.includes(key)
  ).length;
  const extraEffectiveCount = new Set([
    ...extraRolePermissions.filter((key) => extraVisibleKeys.includes(key)),
    ...extraDraft.filter((key) => extraVisibleKeys.includes(key))
  ]).size;

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return users.filter((user) => {
      if (roleFilter !== 'all' && String(user.roleId) !== roleFilter) return false;
      if (!term) return true;
      return [user.name, user.employeeId, user.email, user.roleLabel]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [users, query, roleFilter]);

  const paging = usePagination(filtered, 8, `${roleFilter}|${query}`);
  const auditPaging = usePagination(data?.audit || [], 10, 'audit');

  if (loading) return <LoadingBlock label="正在读取成员账号…" />;
  if (error) return <ErrorBlock message={error} onRetry={reload} />;

  const patch = async (user: SystemUserRow, input: { roleId?: number; status?: 'active' | 'disabled' }) => {
    setSaving(true);
    try {
      const result = await api.updateUser(user.id, { ...input, name: user.name });
      setData(result);
      toast(input.status ? `${user.name} 已${input.status === 'active' ? '启用' : '停用'}` : `${user.name} 的角色已更新`);
    } catch (patchError) {
      toast((patchError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const saveExtras = async () => {
    if (!extraTarget) return;
    setSaving(true);
    try {
      const result = await api.updateUser(extraTarget.id, {
        name: extraTarget.name,
        extraPermissions: extraDraft
      });
      setData(result);
      toast(`${extraTarget.name} 的附加权限已更新`);
      setExtraTarget(null);
    } catch (saveError) {
      toast((saveError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const create = async () => {
    setSaving(true);
    try {
      const result = await api.createUser({
        name: form.name.trim(),
        employeeId: form.employeeId.trim(),
        email: form.email.trim(),
        roleId: form.roleId || roles[0]?.id
      });
      setData(result);
      setCreateOpen(false);
      setForm({ name: '', employeeId: '', email: '', roleId: 0 });
      toast('账号已创建，该成员即可在工作台左下角切换身份');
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
      const result = await api.deleteUser(deleting.id);
      setData(result);
      setDeleting(null);
      toast(`已删除账号「${deleting.name}」`);
      reload();
    } catch (deleteError) {
      toast((deleteError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const rosterNames = MEMBERS.map((member) => member.name);

  return (
    <div className="page system-page users-page">
      <PageHeader
        eyebrow="系统设置"
        title="用户管理"
        description="为成员分配角色、开通附加权限、启停账号。系统角色决定权限与可见范围；停用账号会立即失去所有权限，但保留流程留痕。"
        actions={
          editable ? (
            <button
              className="btn btn-primary"
              onClick={() => {
                setForm({ name: '', employeeId: '', email: '', roleId: roles[0]?.id || 0 });
                setCreateOpen(true);
              }}
            >
              <UserPlus size={16} />
              新建账号
            </button>
          ) : null
        }
      />

      <div className="user-stats">
        <div className="user-stat">
          <span>账号总数</span>
          <strong>{users.length}</strong>
          <em>花名册 {rosterNames.length} 人</em>
        </div>
        <div className="user-stat">
          <span>启用中</span>
          <strong>{users.filter((user) => user.status === 'active').length}</strong>
          <em>可登录并执行操作</em>
        </div>
        <div className="user-stat">
          <span>已停用</span>
          <strong>{users.filter((user) => user.status !== 'active').length}</strong>
          <em>权限已清空，留痕保留</em>
        </div>
        <div className="user-stat">
          <span>未分配账号</span>
          <strong>{rosterNames.filter((name) => !users.some((user) => user.name === name)).length}</strong>
          <em>按开发工程师兜底</em>
        </div>
      </div>

      <div className="panel user-toolbar">
        <div className="segmented">
          <button
            className={roleFilter === 'all' ? 'active' : ''}
            onClick={() => setRoleFilter('all')}
          >
            全部角色
            <span className="count">{users.length}</span>
          </button>
          {roles.map((role) => (
            <button
              key={role.id}
              className={roleFilter === String(role.id) ? 'active' : ''}
              onClick={() => setRoleFilter(String(role.id))}
            >
              {role.label}
              <span className="count">{role.memberCount}</span>
            </button>
          ))}
        </div>
        <div className="user-toolbar-right">
          <div className="input-icon-wrap user-search">
            <Search size={15} />
            <input
              className="input"
              placeholder="搜索姓名、工号、邮箱或角色"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="搜索账号"
            />
          </div>
          <span className="toolbar-hint">
            <ShieldCheck size={14} />
            当前身份：{actor?.name || '…'} · {actor?.roleLabel || '…'}
          </span>
        </div>
      </div>

      <section className="panel user-table-panel">
        <header className="panel-head">
          <div>
            <h2>成员账号</h2>
            <p>{filtered.length} 条记录</p>
          </div>
        </header>
        {filtered.length === 0 ? (
          <EmptyState icon={Plus} title="没有匹配的账号" description="调整搜索条件，或新建一个账号。" compact />
        ) : (
          <div className="table-wrap">
            <table className="system-table">
              <thead>
                <tr>
                  <th>成员</th>
                  <th>系统角色</th>
                  <th>状态</th>
                  <th>最近活跃</th>
                  <th className="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                {paging.items.map((user) => (
                  <tr key={user.id} className={user.status !== 'active' ? 'row-disabled' : ''}>
                    <td>
                      <div className="user-cell">
                        <Avatar name={user.name} size={30} />
                        <div>
                          <strong>
                            {user.name}
                            {user.name === actor?.name ? <em className="self-tag">当前身份</em> : null}
                            {user.inRoster ? null : <Badge tone="neutral">非花名册</Badge>}
                          </strong>
                          <span>{user.employeeId || '—'} · {user.email || '未填邮箱'}</span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <Select
                        className="select-inline"
                        triggerClassName="h-[32px] text-[11px]"
                        value={String(user.roleId)}
                        disabled={!editable || saving || user.name === actor?.name}
                        options={roles.map((role) => ({ value: String(role.id), label: role.label }))}
                        onChange={(value) => patch(user, { roleId: Number(value) })}
                        ariaLabel={`修改 ${user.name} 的系统角色`}
                      />
                      {user.extraPermissions?.length ? (
                        <em className="extra-tag" title={`附加权限：${user.extraPermissions.length} 项`}>
                          +{user.extraPermissions.length} 附加
                        </em>
                      ) : null}
                    </td>
                    <td>
                      <Badge tone={user.status === 'active' ? 'success' : 'neutral'}>
                        {user.status === 'active' ? '启用' : '停用'}
                      </Badge>
                    </td>
                    <td className="cell-muted">
                      {user.lastActiveAt ? timeAgo(user.lastActiveAt) : '从未访问'}
                    </td>
                    <td className="col-actions">
                      {editable && user.name !== actor?.name ? (
                        <>
                          <button
                            className="btn btn-secondary btn-sm"
                            disabled={saving}
                            onClick={() => {
                              setExtraTarget(user);
                              setExtraDraft(
                                (user.extraPermissions || []).filter(
                                  (key) => !HIDDEN_PERMISSION_KEYS.has(key)
                                )
                              );
                            }}
                          >
                            <ShieldCheck size={14} />
                            附加权限
                          </button>
                          <button
                            className="btn btn-secondary btn-sm"
                            disabled={saving}
                            onClick={() =>
                              patch(user, { status: user.status === 'active' ? 'disabled' : 'active' })
                            }
                          >
                            {user.status === 'active' ? <Pause size={14} /> : <Play size={14} />}
                            {user.status === 'active' ? '停用' : '启用'}
                          </button>
                          <button
                            className="icon-button"
                            aria-label={`删除 ${user.name} 的账号`}
                            onClick={() => setDeleting(user)}
                          >
                            <Trash2 size={15} />
                          </button>
                        </>
                      ) : (
                        <span className="cell-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="user-table-footer">
          <span>角色变更立即影响该成员的权限与工作台</span>
          <Pager state={paging} unit="个账号" sizes={[8, 16, 32]} flush />
        </div>
      </section>

      <section className="panel audit-panel">
        <header className="panel-head">
          <div>
            <h2>配置留痕</h2>
            <p>权限与账号的每次调整都会记录在这里</p>
          </div>
          <History size={17} />
        </header>
        {data?.audit?.length ? (
          <>
            <ul className="audit-list">
              {auditPaging.items.map((entry) => {
                const actionLabel = AUDIT_ACTION_LABELS[entry.action];
                return (
                  <li key={entry.id}>
                    <span
                      className="audit-action"
                      title={actionLabel ? `${actionLabel}（${entry.action}）` : entry.action}
                    >
                      {actionLabel || entry.action}
                    </span>
                    <div>
                      <strong>
                        {entry.actor} · {entry.target}
                      </strong>
                      <p>{entry.detail}</p>
                    </div>
                    <time title={formatDateTime(entry.createdAt)}>{timeAgo(entry.createdAt)}</time>
                  </li>
                );
              })}
            </ul>
            <div className="user-table-footer audit-footer">
              <Pager state={auditPaging} unit="条留痕" sizes={[10, 20, 50]} flush />
            </div>
          </>
        ) : (
          <EmptyState icon={History} title="暂无留痕" description="调整角色或账号后会在这里出现记录。" compact />
        )}
      </section>

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建账号"
        subtitle="花名册中的成员建议按真实姓名创建，这样才能与任务、评审节点对应。"
        width={620}
        footer={
          <>
            <button className="btn btn-ghost" onClick={() => setCreateOpen(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={saving || form.name.trim().length < 2 || !form.roleId}
              onClick={create}
            >
              {saving ? '创建中…' : '创建账号'}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <FormField label="成员姓名" required hint="可与花名册同名，用于任务与评审对应">
            <input
              className="input"
              list="roster-names"
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
            />
            <datalist id="roster-names">
              {rosterNames.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </FormField>
          <FormField label="系统角色" required>
            <Select
              value={String(form.roleId)}
              placeholder="请选择角色"
              options={[
                { value: '0', label: '请选择角色' },
                ...roles.map((role) => ({
                  value: String(role.id),
                  label: `${role.label} · ${visiblePermissionCount(role.permissions, extraPermissionGroups)} 项权限`
                }))
              ]}
              onChange={(value) => setForm({ ...form, roleId: Number(value) })}
              ariaLabel="系统角色"
            />
          </FormField>
          <FormField label="账号（拼音）">
            <input
              className="input"
              placeholder="例如 chenchen"
              value={form.employeeId}
              onChange={(event) => setForm({ ...form, employeeId: event.target.value })}
            />
          </FormField>
          <FormField label="邮箱" span={2}>
            <input
              className="input"
              placeholder="name@example.com"
              value={form.email}
              onChange={(event) => setForm({ ...form, email: event.target.value })}
            />
          </FormField>
        </div>
      </Modal>

      <Modal
        open={Boolean(extraTarget)}
        onClose={() => setExtraTarget(null)}
        title="附加权限"
        subtitle="只开通该成员额外需要的权限，停用后自动失效；角色本身的权限请在角色设置中调整。"
        width={720}
        footer={
          <>
            <span className="extra-summary">
              角色 {extraRoleCount} 项 + 附加 {extraDraftCount} 项 = {extraEffectiveCount} 项生效
            </span>
            <button className="btn btn-ghost" onClick={() => setExtraTarget(null)}>
              取消
            </button>
            <button className="btn btn-primary" disabled={saving} onClick={saveExtras}>
              {saving ? '保存中…' : '保存附加权限'}
            </button>
          </>
        }
      >
        <div className="extra-context">
          <Avatar name={extraTarget?.name || ''} size={34} />
          <div>
            <strong>{extraTarget?.name}</strong>
            <span>
              系统角色「{extraTarget?.roleLabel}」决定基础权限，附加权限只开通该成员额外需要的能力。
            </span>
          </div>
        </div>
        <div className="permission-matrix">
          {extraPermissionGroups.map((group) => (
            <div className="permission-group" key={group.key}>
              <div className="permission-group-head">
                <div>
                  <strong>{group.label}</strong>
                  <span>{group.hint}</span>
                </div>
              </div>
              <div className="permission-items">
                {group.permissions.map((permission) => {
                  const inherited = extraRolePermissions.includes(permission.key);
                  const on = inherited || extraDraft.includes(permission.key);
                  return (
                    <button
                      key={permission.key}
                      className={`permission-item ${on ? 'on' : ''} ${inherited ? 'inherited' : ''}`}
                      disabled={inherited || saving}
                      onClick={() =>
                        setExtraDraft((prev) =>
                          prev.includes(permission.key)
                            ? prev.filter((key) => key !== permission.key)
                            : [...prev, permission.key]
                        )
                      }
                    >
                      <span className="permission-check">{on ? <Check size={12} /> : null}</span>
                      <div>
                        <strong>{permission.label}</strong>
                        <span>{inherited ? '角色已包含，无需附加' : permission.hint}</span>
                      </div>
                      <code>{inherited ? '角色' : permission.key}</code>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Modal>

      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="删除账号"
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
          <Trash2 size={18} />
          删除「{deleting?.name}」的账号后，该成员会退回「未分配账号」状态；花名册成员建议改为停用。
        </p>
      </Modal>
    </div>
  );
}
