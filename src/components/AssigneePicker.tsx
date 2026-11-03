import { MEMBERS, roleOf } from '../lib/constants';
import { MemberPicker } from './MemberPicker';
import './member-picker.css';

/** 任务责任人多选：首位为主责任人（带主责徽章）。 */
export function AssigneePicker({
  value,
  onChange,
  span = 2
}: {
  value: string[];
  onChange: (names: string[]) => void;
  span?: number;
}) {
  const members = MEMBERS.map((m) => ({ name: m.name, role: roleOf(m.name) }));

  return (
    <div
      className="form-field form-field-span task-assignee-field"
      style={{ gridColumn: `span ${span}` }}
    >
      <span className="field-label">
        责任人<span className="task-assignee-hint">可多选，首位为主责</span>
      </span>
      <MemberPicker
        members={members}
        value={value}
        onChange={(v) => onChange(v as string[])}
        mode="multi"
        primary
        placeholder="输入姓名或角色搜索责任人…"
      />
      {!value.length && (
        <span className="field-hint">尚未选择责任人，保存后该任务显示为「未分配」</span>
      )}
    </div>
  );
}
