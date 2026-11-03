import { Check, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Avatar } from './ui';
import './reviewer-filter-picker.css';

interface Member {
  name: string;
  role?: string;
}

interface MemberPickerProps {
  /** 可选人员列表 */
  members: Member[];
  /** 已选中值：单选传 string，多选传 string[] */
  value: string | string[];
  /** 变更回调，类型与 value 对应 */
  onChange: (value: string | string[]) => void;
  /** 单选 or 多选，默认多选 */
  mode?: 'single' | 'multi';
  /** 多选时首位标记主责（加主责徽章），默认 false */
  primary?: boolean;
  disabled?: boolean;
  /** 多选最多可选项，留空不限 */
  max?: number;
  placeholder?: string;
  /** 搜索无结果时提示文案 */
  emptyHint?: string;
  /** disabled 状态下搜索框的提示 */
  disabledHint?: string;
  /** 搜索框前的 label（放在顶部），不传则不显示 */
  label?: string;
}

/**
 * 统一人员选择器：输入过滤 + 下拉候选列表 + 已选 chip 可移除。
 * - 支持单选（点击即选中并收起）和多选
 * - 多选可选"首位为主责"语义
 * - 键盘可用：↑↓ 移动候选、Enter 选中、Esc 关闭
 * - 点击外部收起弹层
 */
export function MemberPicker({
  members,
  value,
  onChange,
  mode = 'multi',
  primary = false,
  disabled = false,
  max,
  placeholder,
  emptyHint = '没有匹配的人员',
  disabledHint = '当前身份不可调整',
  label
}: MemberPickerProps) {
  const isMulti = mode === 'multi';
  const selected = isMulti
    ? members.filter((m) => (value as string[]).includes(m.name))
    : members.filter((m) => m.name === value);

  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const typed = query.trim();
  const selectedNames = isMulti ? (value as string[]) : [value as string].filter(Boolean);
  const isFull = Boolean(max && isMulti && selectedNames.length >= max);

  // 过滤候选：输入后才显示下拉
  const filtered = typed
    ? members.filter(
        (m) =>
          !selectedNames.includes(m.name) &&
          (m.name.includes(typed) || (m.role && m.role.includes(typed)))
      )
    : [];
  const matches = filtered.slice(0, 20); // 限制下拉数量，防止过长

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // 搜索词变化时重置 activeIndex
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const toggle = (name: string) => {
    if (disabled) return;
    if (isMulti) {
      const current = value as string[];
      if (current.includes(name)) {
        onChange(current.filter((n) => n !== name));
      } else {
        if (max && current.length >= max) return;
        onChange([...current, name]);
      }
    } else {
      onChange(name);
      setOpen(false);
      setQuery('');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else if (matches.length) {
        setActiveIndex((i) => Math.min(i + 1, matches.length - 1));
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (open && matches.length) {
        setActiveIndex((i) => Math.max(i - 1, 0));
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && matches[activeIndex]) {
        toggle(matches[activeIndex].name);
        if (isMulti) {
          setQuery('');
          setOpen(false);
        }
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      setQuery('');
      inputRef.current?.blur();
    }
  };

  const handleInputFocus = () => {
    if (typed) setOpen(true);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
    setOpen(Boolean(e.target.value.trim()));
  };

  return (
    <div className="mp-picker" ref={wrapperRef}>
      {label && <span className="mp-label">{label}</span>}

      {/* 已选 chip 展示区 */}
      {selected.length > 0 && (
        <div className="mp-selected">
          {selected.map((member, idx) => {
            const isPrimary = primary && idx === 0;
            return (
              <span
                key={member.name}
                className={`mp-chip ${isPrimary ? 'is-primary' : ''}`}
                title={member.role}
              >
                <Avatar name={member.name} size={18} />
                <span>{member.name}</span>
                {isPrimary && <b className="mp-primary-badge">主责</b>}
                {!disabled && (
                  <button
                    type="button"
                    className="mp-chip-remove"
                    onClick={() => {
                      if (isMulti) {
                        toggle(member.name);
                      } else {
                        onChange(isMulti ? [] : '');
                      }
                    }}
                    aria-label={`移除 ${member.name}`}
                  >
                    <X size={11} />
                  </button>
                )}
              </span>
            );
          })}
          {!isMulti && selected.length > 0 && (
            // 单选模式下 chip 显示，搜索框用于替换选择
            null
          )}
        </div>
      )}

      {/* 搜索输入框 */}
      <div className="mp-search">
        <input
          ref={inputRef}
          className="input"
          placeholder={
            disabled
              ? disabledHint
              : isFull
                ? `已选满 ${max} 位，先移除一位再换人`
                : placeholder || (isMulti ? '输入姓名或角色搜索…' : '输入姓名搜索…')
          }
          value={query}
          disabled={disabled || isFull}
          onChange={handleInputChange}
          onFocus={handleInputFocus}
          onKeyDown={handleKeyDown}
          autoComplete="off"
        />
        {query && !disabled && (
          <button type="button" className="mp-clear" onClick={() => { setQuery(''); setOpen(false); }}>
            <X size={12} />
          </button>
        )}
      </div>

      {/* 下拉候选列表 */}
      {open && typed && (
        <div className="mp-dropdown">
          {matches.length === 0 ? (
            <div className="mp-empty">{emptyHint}</div>
          ) : (
            matches.map((member, idx) => {
              const isSelected = selectedNames.includes(member.name);
              return (
                <button
                  key={member.name}
                  type="button"
                  className={`mp-option ${idx === activeIndex ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => {
                    toggle(member.name);
                    if (isMulti) {
                      setQuery('');
                      setOpen(false);
                    }
                  }}
                >
                  <Avatar name={member.name} size={20} />
                  <span className="mp-option-name">{member.name}</span>
                  {member.role && <em className="mp-option-role">{member.role}</em>}
                  {isMulti && selectedNames.includes(member.name) ? (
                    <Check size={12} />
                  ) : (
                    <Plus size={12} />
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
