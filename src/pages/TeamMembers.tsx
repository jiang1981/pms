import { useMemo, useState } from 'react';
import { Building2, Pencil, Plus, Trash2, UserPlus, X } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useSession } from '../lib/session';
import { useToast } from '../components/Toast';
import type { TeamData, TeamDepartment, TeamMemberRow, TeamRow } from '../lib/types';
import ReviewerFilterPicker from '../components/ReviewerFilterPicker';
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
import './team.css';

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
        className="team-position is-editable"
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
      <span className="team-position">{member.position || '未设定岗位'}</span>
    );
  }

  return (
    <span className="team-position-edit">
      <input
        className="input"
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
    <section className="panel team-card" key={team.id}>
      <header className="team-card-head">
        <div>
          <h2>{team.name}</h2>
          <p>{team.description || '暂无团队说明'}</p>
        </div>
        {editable ? (
          <div className="team-card-actions">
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

      <div className="team-card-meta">
        <span className="team-lead-chip">
          <Avatar name={team.lead || '未指定'} size={20} />
          负责人 · {team.lead || '未指定'}
        </span>
        <span>{team.members.length} 名成员</span>
        {editable ? (
          <button
            className="team-add-btn"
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
        <p className="team-empty-members">这个团队还没有成员。</p>
      ) : (
        <ul className="team-members">
          {team.members.map((member) => (
            <li className="team-member-row" key={member.membershipId}>
              <Avatar name={member.name} size={26} />
              <div className="team-member-main">
                <strong>
                  {member.name}
                  {member.name === actor?.name ? <em className="team-member-me">本人</em> : null}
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
                  className="team-remove-btn"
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

  const renderTeamGrid = (list: TeamRow[]) => <div className="team-grid">{list.map(renderTeamCard)}</div>;

  return (
    <div className="page team-page">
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
        <div className="dept-list">
          {departments.map((department) => {
            const owned = teamsOf(department.id);
            return (
              <section className="dept-block" key={department.id}>
                <header className="dept-head">
                  <div className="dept-head-main">
                    <h2>
                      <Building2 size={16} />
                      {department.name}
                    </h2>
                    <p>{department.description || '暂无部门说明'}</p>
                  </div>
                  <div className="dept-head-meta">
                    <span className="team-lead-chip">
                      <Avatar name={department.lead || '未指定'} size={20} />
                      负责人 · {department.lead || '未指定'}
                    </span>
                    <span>
                      {department.teamCount} 个团队 / {department.memberCount} 名成员
                    </span>
                    {editable ? (
                      <button className="team-add-btn" onClick={() => openCreate(department.id)}>
                        <Plus size={13} />
                        新建团队
                      </button>
                    ) : null}
                    {editable ? (
                      <div className="team-card-actions">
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
                  <p className="dept-empty">这个部门还没有团队，点右上「新建团队」建一个。</p>
                ) : (
                  renderTeamGrid(owned)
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
        <section className="dept-block dept-orphan">
          <header className="dept-head">
            <div className="dept-head-main">
              <h2>未分配部门</h2>
              <p>这些团队还没有归属部门，团队管理角色维护不到它们，请由系统管理员归到某个部门下。</p>
            </div>
          </header>
          {renderTeamGrid(orphanTeams)}
        </section>
      ) : null}

      <section className="panel team-unassigned">
        <header className="team-card-head">
          <div>
            <h2>未分配团队</h2>
            <p>这些账号不在任何团队名下，团队驾驶舱不会统计它们的需求、项目与周报。</p>
          </div>
        </header>
        {unassigned.length === 0 ? (
          <p className="team-empty-members">全部账号都已归属团队。</p>
        ) : (
          <ul className="team-chips">
            {unassigned.map((member) => (
              <li key={member.userId}>
                <Avatar name={member.name} size={22} />
                <span>{member.name}</span>
                <em>{member.roleLabel}</em>
              </li>
            ))}
          </ul>
        )}
      </section>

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
              <select
                className="select"
                value={teamForm.departmentId ?? ''}
                onChange={(event) =>
                  setTeamForm({ ...teamForm, departmentId: Number(event.target.value) || null })
                }
              >
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
            </FormField>
          ) : (
            <FormField label="所属部门">
              <p className="team-fixed-dept">
                {departments.map((department) => department.name).join('、') || '由系统管理员分配'}
              </p>
            </FormField>
          )}
          <FormField label="负责人">
            <ReviewerFilterPicker
              members={pickerMembers}
              value={teamForm.lead}
              max={1}
              placeholder="输入姓名或系统角色搜索负责人"
              onChange={(names) => setTeamForm({ ...teamForm, lead: names })}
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
            <ReviewerFilterPicker
              members={pickerMembers}
              value={deptForm.lead}
              max={1}
              placeholder="输入姓名或系统角色搜索负责人"
              onChange={(names) => setDeptForm({ ...deptForm, lead: names })}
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
          <ReviewerFilterPicker
            members={pickerMembers}
            value={picked}
            onChange={setPicked}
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
        <p className="team-confirm">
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
        <p className="team-confirm">
          {deletingDept && deletingDept.teamCount > 0
            ? `「${deletingDept.name}」下还有 ${deletingDept.teamCount} 个团队，先在团队编辑里把它们移到其他部门。`
            : `删除「${deletingDept?.name}」不会影响任何账号，只是这个部门下不再有团队。`}
        </p>
      </Modal>
    </div>
  );
}
