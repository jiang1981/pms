import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import './stage3.css';

const WEEK_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function today() {
  return new Date().toISOString().slice(0, 10);
}

function monthStart(value: string) {
  return `${value.slice(0, 7)}-01`;
}

function shift(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function startOfWeek(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  const weekday = value.getUTCDay();
  return shift(date, weekday === 0 ? -6 : 1 - weekday);
}

function endOfMonth(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  const next = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0));
  return next.toISOString().slice(0, 10);
}

export default function WorkCalendar() {
  const { toast } = useToast();
  const [cursor, setCursor] = useState(today());
  const [selected, setSelected] = useState<string | null>(null);
  const [editType, setEditType] = useState<'holiday' | 'workday'>('holiday');
  const [editNote, setEditNote] = useState('');
  const [leaveForm, setLeaveForm] = useState({
    userName: '',
    startDate: today(),
    endDate: today(),
    availableHours: 0,
    reason: ''
  });

  const range = useMemo(() => {
    const first = monthStart(cursor);
    return { from: startOfWeek(first), to: shift(startOfWeek(endOfMonth(cursor)), 6) };
  }, [cursor]);

  const calendar = useApi(() => api.getWorkCalendar(range.from, range.to), [range.from, range.to]);
  const team = useApi(() => api.getTeam(), []);
  const members = useMemo(() => {
    if (!team.data) return [];
    const names = new Set<string>();
    team.data.teams.forEach((row) => row.members.forEach((member) => names.add(member.name)));
    team.data.unassigned.forEach((member) => names.add(member.name));
    return [...names].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [team.data]);

  const days = calendar.data?.days || [];
  const leaves = calendar.data?.leaves || [];
  const selectedDay = days.find((day) => day.date === selected) || null;

  function selectDay(date: string) {
    const day = days.find((item) => item.date === date);
    setSelected(date);
    setEditType(day?.overrideType === 'workday' ? 'workday' : 'holiday');
    setEditNote(day?.note || '');
  }

  async function saveDay() {
    if (!selected) return;
    try {
      await api.setCalendarDay({ date: selected, type: editType, note: editNote });
      toast(`${selected} 已设置为${editType === 'holiday' ? '休息' : '上班'}`, 'success');
      calendar.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存失败', 'error');
    }
  }

  async function resetDay() {
    if (!selected) return;
    try {
      await api.removeCalendarDay(selected);
      toast(`${selected} 已恢复默认周末规则`, 'success');
      calendar.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : '操作失败', 'error');
    }
  }

  async function submitLeave() {
    if (!leaveForm.userName) {
      toast('请选择请假成员', 'error');
      return;
    }
    try {
      await api.createLeave(leaveForm);
      toast('请假已登记', 'success');
      setLeaveForm({ ...leaveForm, reason: '' });
      calendar.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : '登记失败', 'error');
    }
  }

  async function removeLeave(id: number) {
    try {
      await api.deleteLeave(id);
      toast('已删除请假', 'success');
      calendar.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : '删除失败', 'error');
    }
  }

  const weeks: (typeof days)[] = [];
  for (let index = 0; index < days.length; index += 7) weeks.push(days.slice(index, index + 7));
  const monthLabel = `${cursor.slice(0, 4)} 年 ${Number(cursor.slice(5, 7))} 月`;

  return (
    <div className="page page-stage3">
      <PageHeader
        title="工作日历"
        description="维护节假日与调休，登记成员请假；资源负荷与预计完工排程都按这张日历计算工作日与每日可用工时。"
        actions={
          <div className="stage3-head-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCursor(shift(monthStart(cursor), -1))}>
              上月
            </button>
            <strong>{monthLabel}</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCursor(shift(endOfMonth(cursor), 1))}>
              下月
            </button>
          </div>
        }
      />

      {calendar.loading && <LoadingBlock label="正在加载工作日历…" />}
      {calendar.error && <ErrorBlock message={calendar.error} onRetry={calendar.reload} />}

      {!!days.length && (
        <div className="calendar-layout">
          <section className="panel calendar-panel">
            <div className="calendar-week-head">
              {WEEK_LABELS.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
            <div className="calendar-grid">
              {weeks.flat().map((day) => {
                const outside = day.date.slice(0, 7) !== cursor.slice(0, 7);
                const leaveHours = day.leaves.reduce((sum, leave) => sum + Number(leave.availableHours), 0);
                return (
                  <button
                    key={day.date}
                    type="button"
                    className={`calendar-cell ${day.isWorkday ? 'is-workday' : 'is-rest'} ${
                      day.overrideType ? 'is-override' : ''
                    } ${outside ? 'is-outside' : ''} ${selected === day.date ? 'is-selected' : ''}`}
                    onClick={() => selectDay(day.date)}
                  >
                    <span className="calendar-date">{day.date.slice(8)}</span>
                    <span className="calendar-tags">
                      {day.overrideType === 'holiday' && <Badge tone="danger">休</Badge>}
                      {day.overrideType === 'workday' && <Badge tone="info">班</Badge>}
                      {!!day.leaves.length && <Badge tone="warning">假{day.leaves.length}</Badge>}
                    </span>
                    {day.note && <em className="calendar-note">{day.note}</em>}
                    {!!day.leaves.length && (
                      <em className="calendar-leave">
                        {day.leaves.map((leave) => `${leave.userName}(${leave.availableHours}h)`).join(' ')}
                      </em>
                    )}
                    {day.isWorkday && leaveHours > 0 && <em className="calendar-capacity">可用 {8 - leaveHours}h</em>}
                  </button>
                );
              })}
            </div>
            <p className="muted calendar-hint">
              点击日期可设置为休息/调休上班；没有覆盖的日期按周一至周五上班、周末休息。请假按每日可用工时扣减。
            </p>
          </section>

          <aside className="calendar-side">
            <section className="panel">
              <div className="panel-head">
                <h3>{selected || '选择日期'}</h3>
                {selectedDay?.isWorkday ? <Badge tone="success">工作日</Badge> : <Badge tone="neutral">休息日</Badge>}
              </div>
              {selected ? (
                <div className="calendar-editor">
                  <label>
                    <span>日期类型</span>
                    <select value={editType} onChange={(event) => setEditType(event.target.value as 'holiday' | 'workday')}>
                      <option value="holiday">休息（节假日）</option>
                      <option value="workday">上班（调休）</option>
                    </select>
                  </label>
                  <label>
                    <span>备注</span>
                    <input value={editNote} onChange={(event) => setEditNote(event.target.value)} placeholder="如国庆假期/调休补班" />
                  </label>
                  <div className="calendar-editor-actions">
                    <button type="button" className="btn btn-primary btn-sm" onClick={saveDay}>
                      保存覆盖
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={resetDay}>
                      恢复默认
                    </button>
                  </div>
                </div>
              ) : (
                <p className="muted">点击左侧日期查看或修改。</p>
              )}
            </section>

            <section className="panel">
              <div className="panel-head">
                <h3>登记请假</h3>
              </div>
              <div className="leave-form">
                <label>
                  <span>成员</span>
                  <select
                    value={leaveForm.userName}
                    onChange={(event) => setLeaveForm({ ...leaveForm, userName: event.target.value })}
                  >
                    <option value="">请选择</option>
                    {members.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="leave-dates">
                  <label>
                    <span>开始</span>
                    <input
                      type="date"
                      value={leaveForm.startDate}
                      onChange={(event) =>
                        setLeaveForm({
                          ...leaveForm,
                          startDate: event.target.value,
                          endDate: event.target.value > leaveForm.endDate ? event.target.value : leaveForm.endDate
                        })
                      }
                    />
                  </label>
                  <label>
                    <span>结束</span>
                    <input
                      type="date"
                      value={leaveForm.endDate}
                      onChange={(event) => setLeaveForm({ ...leaveForm, endDate: event.target.value })}
                    />
                  </label>
                </div>
                <label>
                  <span>每日可用工时（0 为全天请假，可填 4 表示半天）</span>
                  <input
                    type="number"
                    min={0}
                    max={24}
                    step={0.5}
                    value={leaveForm.availableHours}
                    onChange={(event) => setLeaveForm({ ...leaveForm, availableHours: Number(event.target.value) })}
                  />
                </label>
                <label>
                  <span>事由</span>
                  <input
                    value={leaveForm.reason}
                    onChange={(event) => setLeaveForm({ ...leaveForm, reason: event.target.value })}
                    placeholder="年假/病假/调休"
                  />
                </label>
                <button type="button" className="btn btn-primary btn-sm" onClick={submitLeave}>
                  登记请假
                </button>
              </div>
            </section>
          </aside>
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <h3>请假记录</h3>
          <span className="muted">资源负荷分母按每日可用工时扣减</span>
        </div>
        {leaves.length ? (
          <Table dense>
            <TableHeader>
              <TableRow>
                <TableHead>成员</TableHead>
                <TableHead>区间</TableHead>
                <TableHead>每日可用</TableHead>
                <TableHead>事由</TableHead>
                <TableHead>登记人</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {leaves.map((leave) => (
                <TableRow key={leave.id}>
                  <TableCell>{leave.userName}</TableCell>
                  <TableCell>
                    {leave.startDate} ~ {leave.endDate}
                  </TableCell>
                  <TableCell>{leave.availableHours}h</TableCell>
                  <TableCell>{leave.reason || '-'}</TableCell>
                  <TableCell className="muted">{leave.createdBy}</TableCell>
                  <TableCell>
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => removeLeave(leave.id)}>
                      删除
                    </button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <EmptyState title="当前区间没有请假记录" />
        )}
      </section>
    </div>
  );
}
