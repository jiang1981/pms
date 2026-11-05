import { Check, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { employeeIdOf } from '../lib/constants';
import { Avatar } from './ui';
import './member-picker.css';

interface Member {
  name: string;
  role?: string;
  /** 账号（工号）；不传时按姓名从花名册回查 */
  employeeId?: string;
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
 * - 下拉通过 portal + fixed 定位，避免在 Modal 的滚动容器内被裁切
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
  emptyHint = '没有匹配的人员，可输入姓名、账号或角色',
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
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const controlRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const typed = query.trim();
  const tokens = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const accountOf = (member: Member) => member.employeeId ?? employeeIdOf(member.name);
  const selectedNames = isMulti ? (value as string[]) : [value as string].filter(Boolean);
  const isFull = Boolean(max && isMulti && selectedNames.length >= max);

  // 过滤候选：姓名、账号（工号）、角色均可匹配；空格分隔的多个词需全部命中
  const filtered = tokens.length
    ? members.filter((m) => {
        if (selectedNames.includes(m.name)) return false;
        const fields = [m.name, accountOf(m), m.role ?? '']
          .filter(Boolean)
          .map((field) => field!.toLowerCase());
        return tokens.every((token) => fields.some((field) => field.includes(token)));
      })
    : [];
  const matches = filtered.slice(0, 20); // 限制下拉数量，防止过长

  /**
   * 依据输入框实时位置计算弹层坐标：
   * - 默认贴在输入容器下方 4px；放不下时才向上，贴在容器上缘上方 4px，绝不覆盖容器；
   * - 高度先按实际内容测量，再用两侧可用空间夹紧，避免用估算值把弹层顶进容器；
   * - 始终显式写入 top（不使用 bottom），保证上下翻转切换时锚点不残留。
   */
  const updatePosition = useCallback(() => {
    const control = controlRef.current;
    if (!control) return;
    const rect = control.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    // 实际内容高度（max-height 生效时 scrollHeight 仍是完整内容高度）
    const natural = listRef.current?.scrollHeight ?? 0;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const wantsUp = spaceBelow < Math.min(natural || 240, 200) && spaceAbove > spaceBelow;
    const available = Math.max(0, wantsUp ? spaceAbove : spaceBelow);
    const maxHeight = Math.min(240, available);
    const height = Math.min(natural || maxHeight, maxHeight);
    const top = wantsUp ? rect.top - gap - height : rect.bottom + gap;
    setMenuStyle({
      left: rect.left,
      width: rect.width,
      top,
      maxHeight
    });
  }, []);

  // 展开后（before paint）定位；滚动 / 缩放 / 容器换行增高时重新跟随
  useLayoutEffect(() => {
    if (!open || !typed) {
      setMenuStyle(null);
      return;
    }
    updatePosition();
    const handle = () => updatePosition();
    window.addEventListener('resize', handle);
    // capture 可捕获 Modal 内部滚动容器的 scroll（scroll 事件不冒泡）
    window.addEventListener('scroll', handle, true);
    const control = controlRef.current;
    const list = listRef.current;
    const observer =
      control && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handle) : null;
    if (control) observer?.observe(control);
    // 选项内容高度变化（字体加载、候选增减）时也要重新贴边
    if (list) observer?.observe(list);
    return () => {
      window.removeEventListener('resize', handle);
      window.removeEventListener('scroll', handle, true);
      observer?.disconnect();
    };
  }, [open, typed, matches.length, value, updatePosition]);

  // 点击外部关闭（弹层已 portal 到 body，需要同时排除弹层本身）
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !wrapperRef.current?.contains(target) &&
        !listRef.current?.contains(target)
      ) {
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

  // 键盘 ↑↓ 移动高亮时，保证高亮项始终在弹层可视区内
  useLayoutEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const option = list?.children[activeIndex] as HTMLElement | undefined;
    if (!list || !option) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < list.scrollTop) {
      list.scrollTop = top;
    } else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [activeIndex, open]);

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
    } else if (e.key === 'Tab') {
      // Tab 切换焦点时立即收起下拉；不清空输入，避免清空按钮随输入一起卸载打断焦点链
      setOpen(false);
    } else if (e.key === 'Backspace' && isMulti && !query && selected.length > 0 && !disabled) {
      // 多选时空输入框按 Backspace 删除最后一个 chip
      e.preventDefault();
      const last = selected[selected.length - 1];
      onChange((value as string[]).filter((name) => name !== last.name));
    }
  };

  const handleInputFocus = () => {
    if (typed) setOpen(true);
  };

  const handleInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const next = e.relatedTarget as Node | null;
    if (next && listRef.current?.contains(next)) return;
    setOpen(false);
    setQuery('');
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
    setOpen(Boolean(e.target.value.trim()));
  };

  const dropdown =
    open && typed
      ? createPortal(
          <div ref={listRef} className="mp-dropdown" style={menuStyle ?? { visibility: 'hidden' }}>
            {matches.length === 0 ? (
              <div className="mp-empty">{emptyHint}</div>
            ) : (
              matches.map((member, idx) => {
                const isSelected = selectedNames.includes(member.name);
                const account = accountOf(member);
                return (
                  <button
                    key={member.name}
                    type="button"
                    className={`mp-option ${idx === activeIndex ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(event) => event.preventDefault()}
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
                    {(account || member.role) && (
                      <span className="mp-option-meta">
                        {account && <span className="mp-option-account">{account}</span>}
                        {member.role && <em className="mp-option-role">{member.role}</em>}
                      </span>
                    )}
                    {isMulti && selectedNames.includes(member.name) ? (
                      <Check size={12} />
                    ) : (
                      <Plus size={12} />
                    )}
                  </button>
                );
              })
            )}
          </div>,
          document.body
        )
      : null;

  const inputPlaceholder = selected.length
    ? ''
    : disabled
      ? disabledHint
      : placeholder || (isMulti ? '输入姓名、账号或角色搜索…' : '输入姓名或账号搜索…');

  return (
    <div className="mp-picker" ref={wrapperRef}>
      {label && <span className="mp-label">{label}</span>}

      {/* 单一输入容器：已选 chip 内嵌，搜索输入紧随其后 */}
      <div
        ref={controlRef}
        className={`mp-control ${disabled ? 'is-disabled' : ''} ${isFull ? 'is-full' : ''}`}
        onClick={(event) => {
          if (disabled) return;
          const target = event.target as HTMLElement;
          if (target.closest('.mp-chip-remove') || target.closest('.mp-clear')) return;
          inputRef.current?.focus();
        }}
      >
        {selected.map((member, idx) => {
          const isPrimary = primary && idx === 0;
          const account = accountOf(member);
          const chipTitle = [member.name, account, member.role].filter(Boolean).join(' · ');
          return (
            <span
              key={member.name}
              className={`mp-chip ${isPrimary ? 'is-primary' : ''} ${
                !isMulti && !disabled ? 'is-clickable' : ''
              }`}
              title={chipTitle}
              onClick={() => {
                if (disabled || isMulti) return;
                // 单选：再次点击 chip 清除当前选择，输入框继续可搜索替换
                onChange('');
                setQuery('');
                setOpen(false);
                inputRef.current?.focus();
              }}
            >
              <Avatar name={member.name} size={18} />
              <span>{member.name}</span>
              {isPrimary && <b className="mp-primary-badge">主责</b>}
              {!disabled && (
                <button
                  type="button"
                  className="mp-chip-remove"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isMulti) {
                      toggle(member.name);
                    } else {
                      onChange('');
                      setQuery('');
                      setOpen(false);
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

        <input
          ref={inputRef}
          className="mp-input"
          placeholder={inputPlaceholder}
          value={query}
          disabled={disabled || isFull}
          onChange={handleInputChange}
          onFocus={handleInputFocus}
          onKeyDown={handleKeyDown}
          onBlur={handleInputBlur}
          autoComplete="off"
        />
        {isFull && !disabled && <span className="mp-inline-hint">已选满 {max} 位</span>}
        {query && !disabled && (
          <button
            type="button"
            className="mp-clear"
            onClick={(event) => {
              event.stopPropagation();
              setQuery('');
              setOpen(false);
              inputRef.current?.focus();
            }}
            aria-label="清空搜索"
          >
            <X size={12} />
          </button>
        )}
      </div>

      {dropdown}
    </div>
  );
}
