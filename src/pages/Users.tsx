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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';

const panelHeadClass =
  'panel-head flex items-start justify-between gap-4 border-b border-[var(--line)] px-5 py-[18px] [&_svg]:text-[color:var(--ink-300)]';
const panelTitleClass =
  'm-0 [font-family:var(--font-display)] text-[14.5px] font-bold text-[color:var(--ink-900)]';
const panelSubClass = 'mb-0 mt-[5px] text-[11px] leading-[1.6] text-[color:var(--ink-500)]';

const statsClass = 'mb-4 grid grid-cols-[repeat(auto-fit,minmax(178px,1fr))] gap-3';
const statClass =
  'flex flex-col gap-[3px] rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface)] p-[14px_16px] shadow-[var(--shadow-card)]';
const statLabelClass = 'text-[length:var(--text-meta)] font-[600] tracking-[0.08em] text-[color:var(--ink-400)]';
const statValueClass = '[font-family:var(--font-display)] text-[22px] text-[color:var(--ink-900)]';
const statNoteClass = 'not-italic text-[length:var(--text-meta)] text-[color:var(--ink-500)]';

const toolbarClass =
  'panel mb-[14px] flex items-center justify-between gap-[18px] rounded-[12px]! px-[13px] py-[10px] shadow-[var(--shadow-sm)]! max-[1181px]:flex-col max-[1181px]:items-stretch max-[1181px]:px-[10px]';
const toolbarSegmentedClass =
  'segmented segmented-strip flex-wrap!';
const toolbarRightClass = 'ml-auto flex items-center gap-3 max-[1181px]:ml-0 max-[1181px]:w-full';
const searchWrapClass =
  'input-icon-wrap min-w-[170px] flex-[0_1_245px] max-[1181px]:w-auto max-[1181px]:min-w-0 max-[1181px]:flex-auto';
const searchInputClass =
  'input h-[34px]! border-transparent! bg-[var(--surface-soft)]! text-[11px]! focus:border-[var(--accent-500)]! focus:bg-[var(--surface)]!';
const toolbarHintClass =
  'inline-flex items-center gap-[6px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]';

const tableHeadExtrasClass =
  'bg-[#f7f9f7] px-4 py-[10px] text-[length:var(--text-meta)] tracking-[0.1em] text-[color:var(--ink-400)]';
const tableCellExtrasClass = 'border-[var(--line)] px-4 py-[11px] align-middle';
const actionsCellClass =
  'whitespace-nowrap text-right [&_.btn]:ml-[6px] [&_.btn]:align-middle [&_.icon-button]:ml-[6px] [&_.icon-button]:align-middle';
const disabledRowClass =
  '[&_td]:bg-[#faf9f7] [&_td]:text-[color:var(--ink-400)]';
const cellMutedClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const userCellClass = 'flex items-center gap-[10px]';
const userCellMainClass = 'flex flex-col gap-[2px]';
const userCellTitleClass =
  'flex items-center gap-[7px] text-[12px] font-[600] text-[color:var(--ink-900)]';
const userCellMetaClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const selfTagClass =
  'not-italic rounded-full bg-[var(--accent-100)] px-[6px] py-px text-[length:var(--text-meta)] font-[600] text-[var(--accent-600)]';
const extraTagClass =
  'ml-[6px] inline-block rounded-full border border-[var(--accent-200)] bg-[var(--accent-50)] px-[6px] py-[2px] align-middle text-[length:var(--text-meta)] not-italic tracking-[0.04em] text-[color:var(--accent-700)]';

const tableFooterClass =
  'flex items-center justify-between gap-4 border-t border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-3 text-[length:var(--text-meta)] text-[color:var(--ink-400)] max-[761px]:flex-wrap';
const auditFooterClass =
  'flex items-center justify-end gap-4 border-t border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-3 text-[length:var(--text-meta)] text-[color:var(--ink-400)] max-[761px]:flex-wrap';
const auditListClass = 'm-0 list-none px-0 pb-2 pt-[6px]';
const auditItemClass =
  'grid grid-cols-[92px_minmax(0,1fr)_auto] items-baseline gap-[14px] border-x-0 border-t-0 border-b border-dashed border-[var(--line)] px-5 py-[11px] last:border-b-0 max-[601px]:grid-cols-[minmax(0,1fr)] max-[601px]:items-start max-[601px]:gap-1 max-[601px]:px-[17px]';
const auditActionClass =
  'block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] font-[600] tracking-[0.06em] text-[var(--accent-600)]';
const auditItemMainClass = 'min-w-0 [overflow-wrap:anywhere]';
const auditItemTitleClass = 'text-[11.5px] font-[600] text-[color:var(--ink-900)]';
const auditItemDetailClass = 'mb-0 mt-[3px] text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
const auditTimeClass =
  'justify-self-end whitespace-nowrap text-[length:var(--text-meta)] text-[color:var(--ink-300)] max-[601px]:justify-self-start';

const extraContextClass =
  'mb-3 flex items-center gap-[10px] rounded-[var(--radius-card)] border border-[var(--line)] bg-[var(--surface-soft)] px-3 py-[10px]';
const extraContextTitleClass = 'block text-[11.5px] text-[color:var(--ink-900)]';
const extraContextTextClass = 'text-[length:var(--text-meta)] leading-[1.6] text-[color:var(--ink-500)]';
const extraSummaryClass = 'mr-auto text-[length:var(--text-meta)] tracking-[0.04em] text-[color:var(--ink-500)]';
const permissionMatrixClass = 'flex flex-col gap-4';
const permissionGroupHeadClass = 'flex items-center justify-between gap-3 px-[2px] pb-2';
const permissionGroupHeadMainClass = 'flex items-baseline gap-[9px]';
const permissionGroupTitleClass = 'text-[11.5px] font-bold tracking-[0.06em] text-[color:var(--ink-900)]';
const permissionGroupHintClass = 'text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const permissionItemsClass =
  'grid grid-cols-[repeat(auto-fill,minmax(268px,1fr))] gap-2 rounded-xl border border-[var(--line)] bg-[var(--field-bg)] p-[10px]';
const permissionItemBaseClass =
  'grid grid-cols-[20px_minmax(0,1fr)] items-start gap-[9px] rounded-[10px] border border-[var(--line)] bg-[var(--surface)] px-[10px] py-[9px] text-left transition-[border-color,background,box-shadow] duration-[0.16s] enabled:hover:border-[var(--hover-line)] enabled:hover:bg-[linear-gradient(var(--hover-wash),var(--hover-wash))] disabled:cursor-default disabled:opacity-75';
const permissionItemOnClass = 'border-[var(--accent-600)] bg-[var(--accent-50)] shadow-[0_2px_8px_rgba(47,107,95,0.1)]';
const permissionItemInheritedClass =
  'border-dashed bg-[var(--surface-muted)] [&_code]:text-[color:var(--accent-700)]';
const permissionCheckClass =
  'mt-px inline-flex h-[18px] w-[18px] items-center justify-center rounded-[6px] border border-[var(--line-strong)] bg-[var(--surface)] text-white';
const permissionCheckOnClass = 'border-[var(--accent-600)] bg-[var(--accent-600)]';
const permissionItemMainClass = 'flex min-w-0 flex-col gap-[2px]';
const permissionItemTitleClass = 'text-[11.5px] font-[600] text-[color:var(--ink-900)]';
const permissionItemHintClass = 'text-[length:var(--text-meta)] leading-[1.55] text-[color:var(--ink-500)]';
const permissionCodeClass =
  'col-start-2 justify-self-start rounded-[5px] bg-[var(--surface-muted)] px-[6px] py-px text-[length:var(--text-meta)] text-[color:var(--ink-400)]';
const confirmClass =
  'm-0 flex items-start gap-[10px] text-[11.5px] leading-[1.7] text-[color:var(--ink-700)] [&_svg]:mt-[2px] [&_svg]:shrink-0 [&_svg]:text-[var(--danger-600)]';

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
    <div className="page">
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

      <div className={statsClass}>
        <div className={statClass}>
          <span className={statLabelClass}>账号总数</span>
          <strong className={statValueClass}>{users.length}</strong>
          <em className={statNoteClass}>花名册 {rosterNames.length} 人</em>
        </div>
        <div className={statClass}>
          <span className={statLabelClass}>启用中</span>
          <strong className={statValueClass}>
            {users.filter((user) => user.status === 'active').length}
          </strong>
          <em className={statNoteClass}>可登录并执行操作</em>
        </div>
        <div className={statClass}>
          <span className={statLabelClass}>已停用</span>
          <strong className={statValueClass}>
            {users.filter((user) => user.status !== 'active').length}
          </strong>
          <em className={statNoteClass}>权限已清空，留痕保留</em>
        </div>
        <div className={statClass}>
          <span className={statLabelClass}>未分配账号</span>
          <strong className={statValueClass}>
            {rosterNames.filter((name) => !users.some((user) => user.name === name)).length}
          </strong>
          <em className={statNoteClass}>按开发工程师兜底</em>
        </div>
      </div>

      <div className={toolbarClass}>
        <div className={toolbarSegmentedClass}>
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
              className={
                roleFilter === String(role.id) ? 'active' : ''
              }
              onClick={() => setRoleFilter(String(role.id))}
            >
              {role.label}
              <span className="count">{role.memberCount}</span>
            </button>
          ))}
        </div>
        <div className={toolbarRightClass}>
          <div className={searchWrapClass}>
            <Search size={15} />
            <input
              className={searchInputClass}
              placeholder="搜索姓名、工号、邮箱或角色"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="搜索账号"
            />
          </div>
          <span className={toolbarHintClass}>
            <ShieldCheck size={14} />
            当前身份：{actor?.name || '…'} · {actor?.roleLabel || '…'}
          </span>
        </div>
      </div>

      <section className="panel overflow-hidden">
        <header className={panelHeadClass}>
          <div>
            <h2 className={panelTitleClass}>成员账号</h2>
            <p className={panelSubClass}>{filtered.length} 条记录</p>
          </div>
        </header>
        {filtered.length === 0 ? (
          <EmptyState icon={Plus} title="没有匹配的账号" description="调整搜索条件，或新建一个账号。" compact />
        ) : (
          <div className="overflow-x-auto">
            <Table className="text-[11.5px]">
              <TableHeader>
                <TableRow>
                  <TableHead className={tableHeadExtrasClass}>成员</TableHead>
                  <TableHead className={tableHeadExtrasClass}>系统角色</TableHead>
                  <TableHead className={tableHeadExtrasClass}>状态</TableHead>
                  <TableHead className={tableHeadExtrasClass}>最近活跃</TableHead>
                  <TableHead className={`${tableHeadExtrasClass} text-right`}>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paging.items.map((user) => (
                  <TableRow
                    key={user.id}
                    className={user.status !== 'active' ? disabledRowClass : 'hover:bg-[var(--hover-surface)]'}
                  >
                    <TableCell className={tableCellExtrasClass}>
                      <div className={userCellClass}>
                        <Avatar name={user.name} size={30} />
                        <div className={userCellMainClass}>
                          <strong className={userCellTitleClass}>
                            {user.name}
                            {user.name === actor?.name ? <em className={selfTagClass}>当前身份</em> : null}
                            {user.inRoster ? null : <Badge tone="neutral">非花名册</Badge>}
                          </strong>
                          <span className={userCellMetaClass}>{user.employeeId || '—'} · {user.email || '未填邮箱'}</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className={tableCellExtrasClass}>
                      <Select
                        className="w-full min-w-[148px]"
                        triggerClassName="h-[32px]! text-[11px]!"
                        value={String(user.roleId)}
                        disabled={!editable || saving || user.name === actor?.name}
                        options={roles.map((role) => ({ value: String(role.id), label: role.label }))}
                        onChange={(value) => patch(user, { roleId: Number(value) })}
                        ariaLabel={`修改 ${user.name} 的系统角色`}
                      />
                      {user.extraPermissions?.length ? (
                        <em className={extraTagClass} title={`附加权限：${user.extraPermissions.length} 项`}>
                          +{user.extraPermissions.length} 附加
                        </em>
                      ) : null}
                    </TableCell>
                    <TableCell className={tableCellExtrasClass}>
                      <Badge tone={user.status === 'active' ? 'success' : 'neutral'}>
                        {user.status === 'active' ? '启用' : '停用'}
                      </Badge>
                    </TableCell>
                    <TableCell className={`${tableCellExtrasClass} ${cellMutedClass}`}>
                      {user.lastActiveAt ? timeAgo(user.lastActiveAt) : '从未访问'}
                    </TableCell>
                    <TableCell className={`${tableCellExtrasClass} ${actionsCellClass}`}>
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
                        <span className={cellMutedClass}>—</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        <div className={tableFooterClass}>
          <span>角色变更立即影响该成员的权限与工作台</span>
          <Pager state={paging} unit="个账号" sizes={[8, 16, 32]} flush />
        </div>
      </section>

      <section className="panel mt-[18px] overflow-hidden">
        <header className={panelHeadClass}>
          <div>
            <h2 className={panelTitleClass}>配置留痕</h2>
            <p className={panelSubClass}>权限与账号的每次调整都会记录在这里</p>
          </div>
          <History size={17} />
        </header>
        {data?.audit?.length ? (
          <>
            <ul className={auditListClass}>
              {auditPaging.items.map((entry) => {
                const actionLabel = AUDIT_ACTION_LABELS[entry.action];
                return (
                  <li key={entry.id} className={auditItemClass}>
                    <span
                      className={auditActionClass}
                      title={actionLabel ? `${actionLabel}（${entry.action}）` : entry.action}
                    >
                      {actionLabel || entry.action}
                    </span>
                    <div className={auditItemMainClass}>
                      <strong className={auditItemTitleClass}>
                        {entry.actor} · {entry.target}
                      </strong>
                      <p className={auditItemDetailClass}>{entry.detail}</p>
                    </div>
                    <time className={auditTimeClass} title={formatDateTime(entry.createdAt)}>
                      {timeAgo(entry.createdAt)}
                    </time>
                  </li>
                );
              })}
            </ul>
            <div className={auditFooterClass}>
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
            <span className={extraSummaryClass}>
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
        <div className={extraContextClass}>
          <Avatar name={extraTarget?.name || ''} size={34} />
          <div>
            <strong className={extraContextTitleClass}>{extraTarget?.name}</strong>
            <span className={extraContextTextClass}>
              系统角色「{extraTarget?.roleLabel}」决定基础权限，附加权限只开通该成员额外需要的能力。
            </span>
          </div>
        </div>
        <div className={permissionMatrixClass}>
          {extraPermissionGroups.map((group) => (
            <div key={group.key}>
              <div className={permissionGroupHeadClass}>
                <div className={permissionGroupHeadMainClass}>
                  <strong className={permissionGroupTitleClass}>{group.label}</strong>
                  <span className={permissionGroupHintClass}>{group.hint}</span>
                </div>
              </div>
              <div className={permissionItemsClass}>
                {group.permissions.map((permission) => {
                  const inherited = extraRolePermissions.includes(permission.key);
                  const on = inherited || extraDraft.includes(permission.key);
                  return (
                    <button
                      key={permission.key}
                      className={`${permissionItemBaseClass} ${on ? permissionItemOnClass : ''} ${
                        inherited ? permissionItemInheritedClass : ''
                      }`}
                      disabled={inherited || saving}
                      onClick={() =>
                        setExtraDraft((prev) =>
                          prev.includes(permission.key)
                            ? prev.filter((key) => key !== permission.key)
                            : [...prev, permission.key]
                        )
                      }
                    >
                      <span className={`${permissionCheckClass} ${on ? permissionCheckOnClass : ''}`}>
                        {on ? <Check size={12} /> : null}
                      </span>
                      <div className={permissionItemMainClass}>
                        <strong className={permissionItemTitleClass}>{permission.label}</strong>
                        <span className={permissionItemHintClass}>
                          {inherited ? '角色已包含，无需附加' : permission.hint}
                        </span>
                      </div>
                      <code className={permissionCodeClass}>{inherited ? '角色' : permission.key}</code>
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
        <p className={confirmClass}>
          <Trash2 size={18} />
          删除「{deleting?.name}」的账号后，该成员会退回「未分配账号」状态；花名册成员建议改为停用。
        </p>
      </Modal>
    </div>
  );
}
