import { Check, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Avatar } from './ui';
import './reviewer-filter-picker.css';

interface Props {
  members: { name: string; role: string }[];
  value: string[];
  onChange: (names: string[]) => void;
  disabled?: boolean;
  /** 最多选几位，留空表示不限 */
  max?: number;
  /** 补充到候选人悬浮提示后的说明，例如「该节点默认候选人」 */
  describe?: (name: string) => string;
  /** 当前身份不可调整时搜索框的提示 */
  disabledHint?: string;
  placeholder?: string;
}

/** 人员多选：输入姓名或系统角色过滤后点选，不平铺全量花名册 */
export default function ReviewerFilterPicker({
  members,
  value,
  onChange,
  disabled = false,
  max,
  describe,
  disabledHint = '当前身份不可调整',
  placeholder = '输入姓名或系统角色搜索，例如「罗川」「室主任」'
}: Props) {
  const [query, setQuery] = useState('');
  const keyword = query.trim();
  const selected = members.filter((member) => value.includes(member.name));
  const matches = keyword
    ? members
        .filter(
          (member) =>
            !value.includes(member.name) &&
            (member.name.includes(keyword) || member.role.includes(keyword))
        )
        .slice(0, 8)
    : [];
  const isFull = Boolean(max && value.length >= max);
  const titleOf = (member: { name: string; role: string }) => {
    const extra = describe?.(member.name);
    return extra ? `${member.role} · ${extra}` : member.role;
  };

  return (
    <div className="rp-picker">
      {selected.length ? (
        <div className="rp-row">
          {selected.map((member) => (
            <button
              type="button"
              key={member.name}
              className="rp-chip is-on"
              disabled={disabled}
              title={disabled ? titleOf(member) : `${titleOf(member)} · 点击移除`}
              onClick={() => onChange(value.filter((name) => name !== member.name))}
            >
              <Avatar name={member.name} size={20} />
              <span>{member.name}</span>
              {disabled ? <Check size={12} /> : <X size={12} />}
            </button>
          ))}
        </div>
      ) : null}
      <div className="rp-search">
        <input
          className="input"
          placeholder={disabled ? disabledHint : isFull ? `已选满 ${max} 位，先移除一位再换人` : placeholder}
          value={query}
          disabled={disabled || isFull}
          onChange={(event) => setQuery(event.target.value)}
          // 弹窗里的搜索框回车只做过滤，不能触发所在表单的隐式提交
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
        {keyword ? (
          <button type="button" className="rp-clear" onClick={() => setQuery('')}>
            <X size={12} />
            清空
          </button>
        ) : null}
      </div>
      {matches.length ? (
        <div className="rp-row rp-row-matches">
          {matches.map((member) => (
            <button
              type="button"
              key={member.name}
              className="rp-chip"
              title={titleOf(member)}
              onClick={() => onChange([...value, member.name])}
            >
              <Avatar name={member.name} size={20} />
              <span>{member.name}</span>
              <em>{member.role}</em>
              <Plus size={12} />
            </button>
          ))}
        </div>
      ) : null}
      {keyword && !matches.length ? (
        <p className="rp-note">没有匹配「{keyword}」的可选人员，换个姓名或系统角色试试。</p>
      ) : null}
    </div>
  );
}
