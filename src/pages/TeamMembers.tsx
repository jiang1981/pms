import { useMemo, useState } from 'react';
import { Building2, Pencil, Plus, Trash2, UserPlus, X } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import type { TeamData, TeamDepartment, TeamMemberRow, TeamRow } from '../lib/types';
import { MemberPicker } from '../components/MemberPicker';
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
import { Select } from '../components/ui/select';

const teamGridClass = 'mb-[18px] grid grid-cols-1 items-start gap-[18px]';
const teamGridFlushClass = 'grid grid-cols-1 items-start gap-[18px]';
const teamCardClass = '@container flex flex-col gap-[14px] px-5 pb-5 pt-[18px]';
const teamCardHeadClass = 'flex items-start justify-between gap-[14px]';
const teamCardTitleClass =
  'm-0 [font-family:var(--font-display)] text-[14.5px] font-bold text-[color:var(--ink-900)]';
const teamCardDescClass = 'mb-0 mt-[5px] text-[11px] leading-[1.6] text-[color:var(--ink-500)]';
const cardActionsClass = 'flex flex-none items-center gap-1';
const cardMetaClass =
  'flex flex-wrap items-center gap-x-[14px] gap-y-2 rounded-[10px] bg-[var(--surface-muted)] px-3 py-[10px] text-[11px] text-[color:var(--ink-500)] @max-[460px]:text-[length:var(--text-meta)]';
const leadChipClass = 'inline-flex items-center gap-[6px] text-[color:var(--ink-700)]';
const addBtnClass =
  'inline-flex cursor-pointer items-center gap-[5px] rounded-full border border-dashed border-[var(--accent-200)] bg-[var(--surface)] px-[10px] py-[5px] text-[11px] text-[var(--accent-600)] transition-[background,border-color] duration-[0.16s] ease-[ease] hover:border-[var(--accent-500)] hover:bg-[var(--hover-surface)]';
const deptListClass = 'mb-[18px] flex flex-col gap-6';
const deptBlockClass = 'flex flex-col gap-3';
const deptHeadClass =
  'flex flex-wrap items-start justify-between gap-x-[18px] gap-y-[10px] border-b border-[var(--line)] pb-[10px]';
const deptTitleClass =
  'm-0 flex items-center gap-[7px] [font-family:var(--font-display)] text-[15.5px] font-bold text-[color:var(--ink-900)] [&_svg]:text-[var(--accent-600)]';
const deptDescClass = 'mb-0 mt-[5px] text-[11.5px] leading-[1.6] text-[color:var(--ink-500)]';
const deptMetaClass = 'flex flex-wrap items-center gap-x-3 gap-y-2 text-[11px] text-[color:var(--ink-500)]';
const memberListClass = 'flex flex-col gap-[2px]';
const memberRowClass =
  'grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-[10px] border-b border-[var(--line)] px-[6px] py-[9px] last:border-b-0 @max-[460px]:grid-cols-[auto_minmax(0,1fr)_auto]';
const memberMainClass =
  'flex min-w-0 flex-col gap-[2px] [&>span]:text-[length:var(--text-meta)] [&>span]:text-[color:var(--ink-500)] [&>strong]:flex [&>strong]:items-center [&>strong]:gap-[6px] [&>strong]:text-[12.5px] [&>strong]:font-semibold [&>strong]:text-[color:var(--ink-900)]';
const meBadgeClass = 'not-italic rounded-full bg-[var(--accent-100)] px-[6px] py-px text-[length:var(--text-meta)] font-semibold text-[var(--accent-600)]';
const positionBaseClass =
  'inline-flex min-w-[96px] items-center justify-end gap-[6px] rounded-lg border border-transparent bg-transparent px-2 py-1 text-right text-[11px] text-[color:var(--ink-700)] @max-[460px]:col-[2/-1] @max-[460px]:row-start-2 @max-[460px]:min-w-0 @max-[460px]:justify-start @max-[460px]:pl-0 @max-[460px]:text-left';
const positionEditableClass =
  'cursor-pointer text-[var(--accent-600)] [&_svg]:opacity-0 [&_svg]:transition-opacity [&_svg]:duration-[0.16s] hover:border-[var(--hover-line)] hover:bg-[linear-gradient(var(--hover-wash),var(--hover-wash))] hover:[&_svg]:opacity-100';
const positionEditClass = 'inline-flex @max-[460px]:col-[2/-1] @max-[460px]:row-start-2';
const removeBtnClass =
  'inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-[7px] border border-transparent bg-transparent text-[color:var(--ink-300)] transition-[color,background] duration-[0.16s] hover:bg-[#fbeeec] hover:text-[color:var(--danger-500)] @max-[460px]:col-start-3 @max-[460px]:row-start-1';
const emptyMembersClass = 'm-0 pb-[2px] pt-[14px] text-[11px] text-[color:var(--ink-300)]';
const confirmBoxClass =
  'm-0 rounded-[10px] border border-dashed border-[#d7e0d8] bg-[#f5f8f5] p-[12px_14px] text-[11.5px] leading-[1.7] text-[color:var(--ink-500)]';
const deptEmptyClass =
  'm-0 rounded-xl border border-dashed border-[var(--line)] p-4 text-[11.5px] text-[color:var(--ink-300)]';
const fixedDeptClass = 'm-0 pt-1 text-xs text-[color:var(--ink-700)]';

function PositionCell({
  member,
  editable,
  onSave
}: {
  member: TeamMemberRow;
  editable: boolean;
  onSave: (position: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(member.position);

  if (!editing) {
    return editable ? (
      <button
        type="button"
        className={`${positionBaseClass} ${positionEditableClass}`}
        title="点击设定岗位"
        onClick={() => {
          setValue(member.position);
          setEditing(true);
        }}
      >
        <span>{member.position || '未设定岗位'}</span>
        <Pencil size={11} />
      </button>
    ) : (
      <span className={positionBaseClass}>{member.position || '未设定岗位'}</span>
    );
  }

  return (
    <span className={positionEditClass}>
      <input
        className="input h-7! w-[132px]! px-2! text-[11px]! text-right @max-[460px]:text-left"
        autoFocus
        value={value}
        placeholder="例如：上位机开发"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            setEditing(false);
            void onSave(value.trim());
          }
          if (event.key === 'Escape') {
            setEditing(false);
            setValue(member.position);
          }
        }}
        onBlur={() => {
          setEditing(false);
          if (value.trim() !== member.position) void onSave(value.trim());
        }}
      />
    </span>
  );
}

export default function TeamMembers() {
  const { can, actor } = useSession();
  const { toast } = useToast();
  const { data, loading, error, reload, setData } = useApi<TeamData>(() => api.getTeam(), []);
  const editable = can('team:members');
  // 部门层级只对系统管理员开放，团队管理角色只维护自己所属部门的团队
  const managesDepartments = can('system:team');

  const [teamForm, setTeamForm] = useState<{
    open: boolean;
    id: number | null;
    name: string;
    lead: string[];
    description: string;
    departmentId: number | null;
  }>({ open: false, id: null, name: '', lead: [], description: '', departmentId: null });
  const [deptForm, setDeptForm] = useState<{
    open: boolean;
    id: number | null;
    name: string;
    lead: string[];
    description: string;
  }>({ open: false, id: null, name: '', lead: [], description: '' });
  const [addTarget, setAddTarget] = useState<TeamRow | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [pickPosition, setPickPosition] = useState('');
  const [deleting, setDeleting] = useState<TeamRow | null>(null);
  const [deletingDept, setDeletingDept] = useState<TeamDepartment | null>(null);
  const [saving, setSaving] = useState(false);

  const teams = data?.teams || [];
  const unassigned = data?.unassigned || [];
  const departments = data?.departments || [];
  const orphanTeams = teams.filter((team) => team.departmentId === null);

  const roster = useMemo(() => {
    const rows: TeamMemberRow[] = [];
    for (const team of teams) rows.push(...team.members);
    rows.push(...unassigned);
    return rows;
  }, [teams, unassigned]);

  const pickerMembers = useMemo(
    () => roster.map((row) => ({ name: row.name, role: row.roleLabel })),
    [roster]
  );

  if (loading && !data) {
    return (
      <div className="page">
        <PageHeader
          eyebrow={managesDepartments ? '系统设置' : '团队管理'}
          title={managesDepartments ? '团队管理' : '团队成员'}
          description="正在读取部门、团队与成员归属…"
        />
        <div className="panel">
          <LoadingBlock label="正在加载团队成员…" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="page">
        <PageHeader
          eyebrow={managesDepartments ? '系统设置' : '团队管理'}
          title={managesDepartments ? '团队管理' : '团队成员'}
          description="团队成员加载遇到问题。"
        />
        <ErrorBlock message={error || '暂无数据'} onRetry={reload} />
      </div>
    );
  }

  const teamsOf = (departmentId: number) => teams.filter((team) => team.departmentId === departmentId);

  const openCreate = (departmentId?: number) =>
    setTeamForm({
      open: true,
      id: null,
      name: '',
      lead: [],
      description: '',
      departmentId: departmentId ?? departments[0]?.id ?? null
    });

  const openEdit = (team: TeamRow) =>
    setTeamForm({
      open: true,
      id: team.id,
      name: team.name,
      lead: team.lead ? [team.lead] : [],
      description: team.description || '',
      departmentId: team.departmentId
    });

  const openCreateDept = () =>
    setDeptForm({ open: true, id: null, name: '', lead: [], description: '' });

  const openEditDept = (department: TeamDepartment) =>
    setDeptForm({
      open: true,
      id: department.id,
      name: department.name,
      lead: department.lead ? [department.lead] : [],
      description: department.description || ''
    });

  const submitTeam = async () => {
    setSaving(true);
    try {
      const input = {
        name: teamForm.name.trim(),
        lead: teamForm.lead[0] || '',
        description: teamForm.description.trim(),
        departmentId: teamForm.departmentId
      };
      const result = teamForm.id ? await api.updateTeam(teamForm.id, input) : await api.createTeam(input);
      setData(result);
      setTeamForm({ open: false, id: null, name: '', lead: [], description: '', departmentId: null });
      toast(teamForm.id ? '团队信息已更新' : `「${input.name}」已创建，可以开始添加成员`);
    } catch (saveError) {
      toast((saveError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitDept = async () => {
    setSaving(true);
    try {
      const input = {
        name: deptForm.name.trim(),
        lead: deptForm.lead[0] || '',
        description: deptForm.description.trim()
      };
      setData(deptForm.id ? await api.updateDepartment(deptForm.id, input) : await api.createDepartment(input));
      setDeptForm({ open: false, id: null, name: '', lead: [], description: '' });
      toast(deptForm.id ? '部门信息已更新' : `「${input.name}」已创建，可以在它下面建团队`);
    } catch (saveError) {
      toast((saveError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitAdd = async () => {
    if (!addTarget || !picked.length) return;
    setSaving(true);
    try {
      let result = data;
      for (const name of picked) {
        const row = roster.find((member) => member.name === name);
        if (!row) continue;
        result = await api.addTeamMember(addTarget.id, { userId: row.userId, position: pickPosition.trim() });
      }
      setData(result);
      setAddTarget(null);
      setPicked([]);
      setPickPosition('');
      toast(`${picked.join('、')} 已加入「${addTarget.name}」`);
    } catch (addError) {
      toast((addError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const savePosition = async (member: TeamMemberRow, position: string) => {
    if (!member.membershipId || position === member.position) return;
    try {
      setData(await api.updateTeamMember(member.membershipId, position));
      toast(`${member.name} 的岗位已更新`);
    } catch (saveError) {
      toast((saveError as Error).message, 'error');
    }
  };

  const removeMember = async (member: TeamMemberRow, team: TeamRow) => {
    if (!member.membershipId) return;
    try {
      setData(await api.removeTeamMember(member.membershipId));
      toast(`${member.name} 已移出「${team.name}」，可以在「未分配团队」中找到`);
    } catch (removeError) {
      toast((removeError as Error).message, 'error');
    }
  };

  const submitDelete = async () => {
    if (!deleting) return;
    setSaving(true);
    try {
      setData(await api.deleteTeam(deleting.id));
      toast(`「${deleting.name}」已删除，${deleting.members.length} 名成员回到未分配`);
      setDeleting(null);
    } catch (deleteError) {
      toast((deleteError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitDeleteDept = async () => {
    if (!deletingDept) return;
    setSaving(true);
    try {
      setData(await api.deleteDepartment(deletingDept.id));
      toast(`「${deletingDept.name}」已删除`);
      setDeletingDept(null);
    } catch (deleteError) {
      toast((deleteError as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const renderTeamCard = (team: TeamRow) => (
    <section className={`panel ${teamCardClass}`} key={team.id}>
      <header className={teamCardHeadClass}>
        <div>
          <h2 className={teamCardTitleClass}>{team.name}</h2>
          <p className={teamCardDescClass}>{team.description || '暂无团队说明'}</p>
        </div>
        {editable ? (
          <div className={cardActionsClass}>
            <button className="btn btn-ghost btn-sm" onClick={() => openEdit(team)}>
              <Pencil size={13} />
              编辑
            </button>
            <button
              className="btn btn-ghost btn-sm text-danger"
              onClick={() => setDeleting(team)}
              title="删除团队"
            >
              <Trash2 size={13} />
            </button>
          </div>
        ) : null}
      </header>

      <div className={cardMetaClass}>
        <span className={leadChipClass}>
          <Avatar name={team.lead || '未指定'} size={20} />
          负责人 · {team.lead || '未指定'}
        </span>
        <span>{team.members.length} 名成员</span>
        {editable ? (
          <button
            className={`${addBtnClass} ml-auto`}
            onClick={() => {
              setAddTarget(team);
              setPicked([]);
              setPickPosition('');
            }}
          >
            <UserPlus size={13} />
            添加成员
          </button>
        ) : null}
      </div>

      {team.members.length === 0 ? (
        <p className={emptyMembersClass}>这个团队还没有成员。</p>
      ) : (
        <ul className={memberListClass}>
          {team.members.map((member) => (
            <li className={memberRowClass} key={member.membershipId}>
              <Avatar
                name={member.name}
                size={26}
                className="@max-[460px]:col-start-1 @max-[460px]:row-start-1"
              />
              <div className={`${memberMainClass} @max-[460px]:col-start-2 @max-[460px]:row-start-1`}>
                <strong>
                  {member.name}
                  {member.name === actor?.name ? <em className={meBadgeClass}>本人</em> : null}
                  {member.accountStatus === 'disabled' ? <Badge tone="neutral">已停用</Badge> : null}
                </strong>
                <span>{member.roleLabel}</span>
              </div>
              <PositionCell
                member={member}
                editable={editable}
                onSave={(position) => savePosition(member, position)}
              />
              {editable ? (
                <button
                  className={removeBtnClass}
                  title={`移出「${team.name}」`}
                  onClick={() => void removeMember(member, team)}
                >
                  <X size={13} />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  const renderTeamGrid = (list: TeamRow[], flush = false) => (
    <div className={flush ? teamGridFlushClass : teamGridClass}>{list.map(renderTeamCard)}</div>
  );

  return (
    <div className="page">
      <PageHeader
        eyebrow={managesDepartments ? '系统设置' : '团队管理'}
        title={managesDepartments ? '团队管理' : '团队成员'}
        description={
          managesDepartments
            ? `共 ${departments.length} 个部门 · ${teams.length} 个团队 / ${roster.length} 个账号，其中 ${unassigned.length} 个还没归属团队。部门由系统管理员维护，团队与成员也可以交给团队管理角色。`
            : `${departments.map((department) => `「${department.name}」`).join('、') || '你所在部门'}共 ${teams.length} 个团队 / ${roster.length} 个账号。岗位只说明成员在团队里的分工，不改变系统角色与权限。`
        }
        actions={
          editable ? (
            <>
              {managesDepartments ? (
                <button className="btn btn-secondary" onClick={openCreateDept}>
                  <Building2 size={16} />
                  新建部门
                </button>
              ) : null}
              <button
                className="btn btn-primary"
                onClick={() => openCreate()}
                disabled={managesDepartments && departments.length === 0}
              >
                <Plus size={16} />
                新建团队
              </button>
            </>
          ) : null
        }
      />

      {managesDepartments && departments.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={Building2}
            title="还没有部门"
            description="先建部门，再在部门下建团队，团队管理角色就能各自维护自己部门的团队。"
            action={
              <button className="btn btn-primary" onClick={openCreateDept}>
                <Plus size={15} />
                新建部门
              </button>
            }
          />
        </div>
      ) : managesDepartments ? (
        <div className={deptListClass}>
          {departments.map((department) => {
            const owned = teamsOf(department.id);
            return (
              <section className={deptBlockClass} key={department.id}>
                <header className={deptHeadClass}>
                  <div>
                    <h2 className={deptTitleClass}>
                      <Building2 size={16} />
                      {department.name}
                    </h2>
                    <p className={deptDescClass}>{department.description || '暂无部门说明'}</p>
                  </div>
                  <div className={deptMetaClass}>
                    <span className={leadChipClass}>
                      <Avatar name={department.lead || '未指定'} size={20} />
                      负责人 · {department.lead || '未指定'}
                    </span>
                    <span>
                      {department.teamCount} 个团队 / {department.memberCount} 名成员
                    </span>
                    {editable ? (
                      <button className={addBtnClass} onClick={() => openCreate(department.id)}>
                        <Plus size={13} />
                        新建团队
                      </button>
                    ) : null}
                    {editable ? (
                      <div className={cardActionsClass}>
                        <button className="btn btn-ghost btn-sm" onClick={() => openEditDept(department)}>
                          <Pencil size={13} />
                          编辑
                        </button>
                        <button
                          className="btn btn-ghost btn-sm text-danger"
                          onClick={() => setDeletingDept(department)}
                          title="删除部门"
                          disabled={department.teamCount > 0}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ) : null}
                  </div>
                </header>
                {owned.length === 0 ? (
                  <p className={deptEmptyClass}>这个部门还没有团队，点右上「新建团队」建一个。</p>
                ) : (
                  renderTeamGrid(owned, true)
                )}
              </section>
            );
          })}
        </div>
      ) : teams.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={UserPlus}
            title="还没有可维护的团队"
            description="你还不在任何团队名下，先由系统管理员把你加入团队，或让管理员为你开通部门。"
          />
        </div>
      ) : (
        renderTeamGrid(teams)
      )}

      {orphanTeams.length > 0 ? (
        <section className={deptBlockClass}>
          <header className={deptHeadClass}>
            <div>
              <h2 className={deptTitleClass}>未分配部门</h2>
              <p className={deptDescClass}>
                这些团队还没有归属部门，团队管理角色维护不到它们，请由系统管理员归到某个部门下。
              </p>
            </div>
          </header>
          {renderTeamGrid(orphanTeams, true)}
        </section>
      ) : null}

      <Modal
        open={teamForm.open}
        onClose={() =>
          setTeamForm({ open: false, id: null, name: '', lead: [], description: '', departmentId: null })
        }
        title={teamForm.id ? '编辑团队' : '新建团队'}
        width={520}
        footer={
          <>
            <button
              className="btn btn-secondary"
              onClick={() =>
                setTeamForm({ open: false, id: null, name: '', lead: [], description: '', departmentId: null })
              }
            >
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={saving || teamForm.name.trim().length < 2}
              onClick={submitTeam}
            >
              {saving ? '保存中…' : teamForm.id ? '保存' : '创建团队'}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <FormField label="团队名称" required>
            <input
              className="input"
              placeholder="例如：工控软件组"
              value={teamForm.name}
              onChange={(event) => setTeamForm({ ...teamForm, name: event.target.value })}
            />
          </FormField>
          {managesDepartments ? (
            <FormField label="所属部门" required hint="跨部门移动团队只在这里发生">
              <Select
                value={teamForm.departmentId ? String(teamForm.departmentId) : ''}
                placeholder="请选择部门"
                options={departments.map((department) => ({
                  value: String(department.id),
                  label: department.name
                }))}
                onChange={(value) =>
                  setTeamForm({ ...teamForm, departmentId: Number(value) || null })
                }
                ariaLabel="所属部门"
              />
            </FormField>
          ) : (
            <FormField label="所属部门">
              <p className={fixedDeptClass}>
                {departments.map((department) => department.name).join('、') || '由系统管理员分配'}
              </p>
            </FormField>
          )}
          <FormField label="负责人">
            <MemberPicker
              members={pickerMembers}
              value={teamForm.lead}
              max={1}
              placeholder="输入姓名或系统角色搜索负责人"
              onChange={(names) => setTeamForm({ ...teamForm, lead: names as string[] })}
            />
          </FormField>
          <FormField label="团队说明" span={2}>
            <textarea
              className="input textarea"
              rows={2}
              placeholder="这个团队负责哪些事，例如上位机开发、系统测试与现场试制支持"
              value={teamForm.description}
              onChange={(event) => setTeamForm({ ...teamForm, description: event.target.value })}
            />
          </FormField>
        </div>
      </Modal>

      <Modal
        open={deptForm.open}
        onClose={() => setDeptForm({ open: false, id: null, name: '', lead: [], description: '' })}
        title={deptForm.id ? '编辑部门' : '新建部门'}
        width={520}
        footer={
          <>
            <button
              className="btn btn-secondary"
              onClick={() => setDeptForm({ open: false, id: null, name: '', lead: [], description: '' })}
            >
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={saving || deptForm.name.trim().length < 2}
              onClick={submitDept}
            >
              {saving ? '保存中…' : deptForm.id ? '保存' : '创建部门'}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <FormField label="部门名称" required>
            <input
              className="input"
              placeholder="例如：工控软件室"
              value={deptForm.name}
              onChange={(event) => setDeptForm({ ...deptForm, name: event.target.value })}
            />
          </FormField>
          <FormField label="负责人">
            <MemberPicker
              members={pickerMembers}
              value={deptForm.lead}
              max={1}
              placeholder="输入姓名或系统角色搜索负责人"
              onChange={(names) => setDeptForm({ ...deptForm, lead: names as string[] })}
            />
          </FormField>
          <FormField label="部门说明" span={2}>
            <textarea
              className="input textarea"
              rows={2}
              placeholder="这个部门负责哪些事，它下面的团队由谁维护"
              value={deptForm.description}
              onChange={(event) => setDeptForm({ ...deptForm, description: event.target.value })}
            />
          </FormField>
        </div>
      </Modal>

      <Modal
        open={Boolean(addTarget)}
        onClose={() => setAddTarget(null)}
        title={`添加成员到「${addTarget?.name || ''}」`}
        width={520}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setAddTarget(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={saving || picked.length === 0}
              onClick={submitAdd}
            >
              {saving ? '保存中…' : picked.length ? `添加 ${picked.length} 人` : '添加成员'}
            </button>
          </>
        }
      >
        <FormField
          label="选择成员"
          span={2}
          hint="已经在别的团队的账号被选中后，会从原团队移到这个团队"
        >
          <MemberPicker
            members={pickerMembers}
            value={picked}
            onChange={(names) => setPicked(names as string[])}
            placeholder="输入姓名或系统角色搜索，例如「顾行」「测试工程师」"
          />
        </FormField>
        <FormField label="岗位" span={2} hint="留空也可以，之后在成员行里点一下就能补">
          <input
            className="input"
            value={pickPosition}
            placeholder="例如：系统测试"
            onChange={(event) => setPickPosition(event.target.value)}
          />
        </FormField>
      </Modal>

      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="删除团队"
        width={440}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setDeleting(null)}>
              取消
            </button>
            <button className="btn btn-danger" disabled={saving} onClick={submitDelete}>
              {saving ? '删除中…' : '确认删除'}
            </button>
          </>
        }
      >
        <p className={confirmBoxClass}>
          删除「{deleting?.name}」不会删除账号，{deleting?.members.length || 0} 名成员只是回到未分配团队，
          随时可以再加入其他团队。
        </p>
      </Modal>

      <Modal
        open={Boolean(deletingDept)}
        onClose={() => setDeletingDept(null)}
        title="删除部门"
        width={440}
        footer={
          <>
            <button className="btn btn-secondary" onClick={() => setDeletingDept(null)}>
              取消
            </button>
            <button
              className="btn btn-danger"
              disabled={saving || (deletingDept?.teamCount ?? 0) > 0}
              onClick={submitDeleteDept}
            >
              {saving ? '删除中…' : '确认删除'}
            </button>
          </>
        }
      >
        <p className={confirmBoxClass}>
          {deletingDept && deletingDept.teamCount > 0
            ? `「${deletingDept.name}」下还有 ${deletingDept.teamCount} 个团队，先在团队编辑里把它们移到其他部门。`
            : `删除「${deletingDept?.name}」不会影响任何账号，只是这个部门下不再有团队。`}
        </p>
      </Modal>
    </div>
  );
}
