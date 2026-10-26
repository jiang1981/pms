import { Check } from 'lucide-react';
import { MEMBERS, roleOf } from '../lib/constants';
import { Avatar } from './ui';
import './change.css';

/** 任务责任人多选：列表首位为主责任人，取消主责后其余人依次顶上。 */
export function AssigneePicker({
  value,
  onChange,
  span = 2
}: {
  value: string[];
  onChange: (names: string[]) => void;
  span?: number;
}) {
  const toggle = (name: string) =>
    onChange(value.includes(name) ? value.filter((item) => item !== name) : [...value, name]);

  return (
    <div className="form-field form-field-span task-assignee-field" style={{ gridColumn: `span ${span}` }}>
      <span className="field-label">
        责任人<span className="task-assignee-hint">可多选，首位为主责</span>
      </span>
      <div className="change-people task-people">
        {MEMBERS.map((member) => {
          const checked = value.includes(member.name);
          return (
            <button
              type="button"
              key={member.name}
              className={`change-person-chip ${checked ? 'is-on' : ''}`}
              title={roleOf(member.name)}
              onClick={() => toggle(member.name)}
            >
              <Avatar name={member.name} size={20} />
              <span>{member.name}</span>
              {value[0] === member.name ? (
                <b className="assignee-primary">主责</b>
              ) : checked ? (
                <Check size={12} />
              ) : null}
            </button>
          );
        })}
      </div>
      {!value.length ? <span className="field-hint">尚未选择责任人，保存后该任务显示为「未分配」</span> : null}
    </div>
  );
}
