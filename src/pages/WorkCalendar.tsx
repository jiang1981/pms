import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import { useApi } from '../hooks/useApi';
import { useToast } from '../components/Toast';
import { Badge, EmptyState, ErrorBlock, LoadingBlock, PageHeader } from '../components/ui';
import { Select } from '../components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';

const WEEK_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const EDIT_TYPE_OPTIONS: { value: 'holiday' | 'workday'; label: string }[] = [
  { value: 'holiday', label: '休息（节假日）' },
  { value: 'workday', label: '上班（调休）' }
];

const pageClass = 'page flex flex-col gap-4';
const headActionsClass = 'inline-flex items-center gap-2';
const monthLabelClass =
  'h-[31px] px-[9px] text-[11.5px] font-[600] leading-[31px] text-[color:var(--ink-900)]';
const panelHeadClass =
  'panel-head flex items-start justify-between gap-[14px] border-b border-[var(--line)] px-5 py-[18px]';
const panelTitleClass =
  'm-0 [font-family:var(--font-display)] text-[13.5px] font-[650] tracking-[-0.01em] text-[color:var(--ink-900)]';
const mutedClass = 'text-[10.5px] leading-[1.6] text-[color:var(--ink-500)]';
const layoutClass =
  'grid grid-cols-[minmax(0,1.75fr)_minmax(280px,1fr)] items-start gap-4 max-[981px]:grid-cols-1';
const calendarPanelClass = 'px-[18px] pb-[14px] pt-4';
const weekHeadClass = 'mb-[6px] grid grid-cols-7 gap-[6px]';
const weekLabelClass = 'py-1 text-center text-[9.5px] text-[color:var(--ink-500)]';
const gridClass = 'grid grid-cols-7 gap-[6px]';
const cellBaseClass =
  'flex min-h-[74px] flex-col gap-[2px] rounded-[9px] border border-[var(--line)] bg-[var(--surface)] px-[7px] pb-[6px] pt-[7px] text-left transition-[border-color,background] duration-[0.14s] hover:border-[var(--field-line-hover)] hover:bg-[var(--surface-hover)] max-[721px]:min-h-[62px] max-[721px]:p-[5px]';
const cellRestClass = 'bg-[var(--surface-soft)]';
const cellOverrideClass =
  'border-[var(--info-500)] shadow-[inset_0_0_0_1px_var(--info-100)]';
const cellOutsideClass = 'opacity-[0.42]';
const cellSelectedClass =
  'border-[var(--accent-500)] bg-[var(--accent-50)] shadow-[0_0_0_2px_var(--accent-100)] hover:border-[var(--accent-500)] hover:bg-[var(--accent-50)]';
const dateClass =
  'text-[12px] font-[650] text-[color:var(--ink-600)] max-[721px]:text-[11px]';
const dateRestClass = 'text-[color:var(--ink-400)]';
const dateWorkdayClass = 'text-[color:var(--accent-700)]';
const tagsClass = 'flex flex-wrap gap-[3px]';
const cellTextClass =
  'overflow-hidden text-ellipsis whitespace-nowrap text-[8.5px] not-italic leading-[1.35]';
const cellNoteClass = `${cellTextClass} text-[color:var(--ink-500)] max-[721px]:hidden`;
const cellLeaveClass = `${cellTextClass} text-[color:var(--warning-700)] max-[721px]:hidden`;
const cellCapacityClass = `${cellTextClass} text-[color:var(--accent-600)] max-[721px]:hidden`;
const hintClass = 'mt-[10px] text-[10.5px] leading-[1.6] text-[color:var(--ink-500)]';
const sideClass = 'flex flex-col gap-4';
const formClass = 'flex flex-col gap-[10px] px-[18px] pb-[18px] pt-[14px]';
const fieldClass = 'flex flex-col gap-1';
const fieldLabelClass = 'text-[9.5px] text-[color:var(--ink-500)]';
const textInputClass =
  'h-[33px] w-full rounded-[8px] border border-[var(--field-line)] bg-[var(--field-bg)] px-[9px] py-0 text-[11.5px] text-[color:var(--ink-900)] outline-none [font-family:inherit] focus:border-[var(--accent-500)] focus:bg-[var(--surface)]';
const dateInputClass = 'h-[33px]! rounded-[8px]! px-[9px]! text-[11.5px]!';
const numberInputClass = 'h-[33px]! rounded-[8px]! px-[9px]! text-[11.5px]!';
const selectTriggerClass =
  'h-[33px]! rounded-[8px]! pl-[9px]! pr-[26px]! text-[11.5px]! focus:border-[var(--accent-500)]! focus:bg-[var(--surface)]!';
const editorActionsClass = 'mt-[2px] flex gap-2';
const leaveDatesClass = 'grid grid-cols-2 gap-[10px]';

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

function calendarCellClass(isWorkday: boolean, override: string | null, outside: boolean, selected: boolean) {
  const parts = [cellBaseClass];
  if (outside) parts.push(cellOutsideClass);
  if (selected) parts.push(cellSelectedClass);
  else if (override) parts.push(cellOverrideClass);
  if (!selected && !isWorkday) parts.push(cellRestClass);
  return parts.join(' ');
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
    <div className={pageClass}>
      <PageHeader
        title="工作日历"
        description="维护节假日与调休，登记成员请假；资源负荷与预计完工排程都按这张日历计算工作日与每日可用工时。"
        actions={
          <div className={headActionsClass}>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCursor(shift(monthStart(cursor), -1))}>
              上月
            </button>
            <strong className={monthLabelClass}>{monthLabel}</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCursor(shift(endOfMonth(cursor), 1))}>
              下月
            </button>
          </div>
        }
      />

      {calendar.loading && <LoadingBlock label="正在加载工作日历…" />}
      {calendar.error && <ErrorBlock message={calendar.error} onRetry={calendar.reload} />}

      {!!days.length && (
        <div className={layoutClass}>
          <section className={`panel ${calendarPanelClass}`}>
            <div className={weekHeadClass}>
              {WEEK_LABELS.map((label) => (
                <span key={label} className={weekLabelClass}>
                  {label}
                </span>
              ))}
            </div>
            <div className={gridClass}>
              {weeks.flat().map((day) => {
                const outside = day.date.slice(0, 7) !== cursor.slice(0, 7);
                const leaveHours = day.leaves.reduce((sum, leave) => sum + Number(leave.availableHours), 0);
                const isSelected = selected === day.date;
                return (
                  <button
                    key={day.date}
                    type="button"
                    className={calendarCellClass(day.isWorkday, day.overrideType, outside, isSelected)}
                    onClick={() => selectDay(day.date)}
                  >
                    <span
                      className={`${dateClass} ${
                        isSelected ? '' : day.isWorkday ? dateWorkdayClass : dateRestClass
                      }`}
                    >
                      {day.date.slice(8)}
                    </span>
                    <span className={tagsClass}>
                      {day.overrideType === 'holiday' && <Badge tone="danger">休</Badge>}
                      {day.overrideType === 'workday' && <Badge tone="info">班</Badge>}
                      {!!day.leaves.length && <Badge tone="warning">假{day.leaves.length}</Badge>}
                    </span>
                    {day.note && <em className={cellNoteClass}>{day.note}</em>}
                    {!!day.leaves.length && (
                      <em className={cellLeaveClass}>
                        {day.leaves.map((leave) => `${leave.userName}(${leave.availableHours}h)`).join(' ')}
                      </em>
                    )}
                    {day.isWorkday && leaveHours > 0 && <em className={cellCapacityClass}>可用 {8 - leaveHours}h</em>}
                  </button>
                );
              })}
            </div>
            <p className={hintClass}>
              点击日期可设置为休息/调休上班；没有覆盖的日期按周一至周五上班、周末休息。请假按每日可用工时扣减。
            </p>
          </section>

          <aside className={sideClass}>
            <section className="panel">
              <div className={panelHeadClass}>
                <h3 className={panelTitleClass}>{selected || '选择日期'}</h3>
                {selectedDay?.isWorkday ? <Badge tone="success">工作日</Badge> : <Badge tone="neutral">休息日</Badge>}
              </div>
              {selected ? (
                <div className={formClass}>
                  <label className={fieldClass}>
                    <span className={fieldLabelClass}>日期类型</span>
                    <Select
                      value={editType}
                      options={EDIT_TYPE_OPTIONS}
                      onChange={(next) => setEditType(next)}
                      ariaLabel="日期类型"
                      triggerClassName={selectTriggerClass}
                    />
                  </label>
                  <label className={fieldClass}>
                    <span className={fieldLabelClass}>备注</span>
                    <input
                      className={textInputClass}
                      value={editNote}
                      onChange={(event) => setEditNote(event.target.value)}
                      placeholder="如国庆假期/调休补班"
                    />
                  </label>
                  <div className={editorActionsClass}>
                    <button type="button" className="btn btn-primary btn-sm" onClick={saveDay}>
                      保存覆盖
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={resetDay}>
                      恢复默认
                    </button>
                  </div>
                </div>
              ) : (
                <p className={mutedClass}>点击左侧日期查看或修改。</p>
              )}
            </section>

            <section className="panel">
              <div className={panelHeadClass}>
                <h3 className={panelTitleClass}>登记请假</h3>
              </div>
              <div className={formClass}>
                <label className={fieldClass}>
                  <span className={fieldLabelClass}>成员</span>
                  <Select
                    value={leaveForm.userName}
                    options={members.map((name) => ({ value: name, label: name }))}
                    onChange={(userName) => setLeaveForm({ ...leaveForm, userName })}
                    placeholder="请选择"
                    ariaLabel="成员"
                    triggerClassName={selectTriggerClass}
                  />
                </label>
                <div className={leaveDatesClass}>
                  <label className={fieldClass}>
                    <span className={fieldLabelClass}>开始</span>
                    <input
                      type="date"
                      className={dateInputClass}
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
                  <label className={fieldClass}>
                    <span className={fieldLabelClass}>结束</span>
                    <input
                      type="date"
                      className={dateInputClass}
                      value={leaveForm.endDate}
                      onChange={(event) => setLeaveForm({ ...leaveForm, endDate: event.target.value })}
                    />
                  </label>
                </div>
                <label className={fieldClass}>
                  <span className={fieldLabelClass}>每日可用工时（0 为全天请假，可填 4 表示半天）</span>
                  <input
                    type="number"
                    className={numberInputClass}
                    min={0}
                    max={24}
                    step={0.5}
                    value={leaveForm.availableHours}
                    onChange={(event) => setLeaveForm({ ...leaveForm, availableHours: Number(event.target.value) })}
                  />
                </label>
                <label className={fieldClass}>
                  <span className={fieldLabelClass}>事由</span>
                  <input
                    className={textInputClass}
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
        <div className={panelHeadClass}>
          <h3 className={panelTitleClass}>请假记录</h3>
          <span className={mutedClass}>资源负荷分母按每日可用工时扣减</span>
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
                  <TableCell className={mutedClass}>{leave.createdBy}</TableCell>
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
