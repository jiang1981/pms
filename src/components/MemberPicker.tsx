import { Check, ChevronDown, Search, X } from 'lucide-react';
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
 * 统一人员选择器：已选 chip + 点击展开的下拉（顶部固定搜索行 + 两行式候选）。
 * - 支持单选（点击即选中并收起）和多选
 * - 多选可选"首位为主责"语义
 * - 键盘可用：↑↓ 移动候选、Enter 选中、Esc 关闭、Backspace 删除末项
 * - 点击外部收起弹层
 * - 下拉通过 portal + fixed 定位，避免在 Modal 的滚动容器内被裁切
 */
export function MemberPicker({
  members: rawMembers,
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
  // 同一人可能同时出现在多个来源列表里，按姓名去重，避免 chip 与候选行重复
  const members = rawMembers.filter(
    (member, idx) => rawMembers.findIndex((item) => item.name === member.name) === idx
  );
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
  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const typed = query.trim();
  const tokens = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const accountOf = (member: Member) => member.employeeId ?? employeeIdOf(member.name);
  const secondaryOf = (member: Member) => member.role || accountOf(member) || '';
  const selectedNames = isMulti ? (value as string[]) : [value as string].filter(Boolean);
  const isFull = Boolean(max && isMulti && selectedNames.length >= max);

  // 过滤候选：姓名、账号（工号）、角色均可匹配；空格分隔的多个词需全部命中
  const filtered = tokens.length
    ? members.filter((m) => {
        const fields = [m.name, accountOf(m), m.role ?? '']
          .filter(Boolean)
          .map((field) => field!.toLowerCase());
        return tokens.every((token) => fields.some((field) => field.includes(token)));
      })
    : members;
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
    if (!open) {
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
  }, [open, matches.length, value, updatePosition]);

  // 定位完成、弹层可见后把焦点交给下拉内的搜索行
  useEffect(() => {
    if (!open || !menuStyle || disabled) return;
    if (document.activeElement === inputRef.current) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [open, menuStyle, disabled]);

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
    // capture 阶段监听：Modal 面板对 mousedown 做了 stopPropagation，
    // 冒泡监听收不到「点弹窗内其它字段/标题/空白」的事件
    document.addEventListener('mousedown', handleClickOutside, true);
    return () => document.removeEventListener('mousedown', handleClickOutside, true);
  }, []);

  // Esc 与窗口失焦时收起：Esc 在 capture 阶段处理并阻止冒泡，避免顺带关掉外层弹窗
  useEffect(() => {
    if (!open) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setQuery('');
      controlRef.current?.focus();
    };
    const handleWindowBlur = () => {
      setOpen(false);
      setQuery('');
    };
    document.addEventListener('keydown', handleEscape, true);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      document.removeEventListener('keydown', handleEscape, true);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [open]);

  // 搜索词变化时重置 activeIndex
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // 键盘 ↑↓ 移动高亮时，保证高亮项始终在弹层可视区内（顶部固定搜索行会遮挡首行）
  useLayoutEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const option = list?.querySelectorAll<HTMLElement>('.mp-option')[activeIndex];
    if (!list || !option) return;
    const sticky = searchRef.current?.offsetHeight ?? 0;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top - sticky < list.scrollTop) {
      list.scrollTop = Math.max(0, top - sticky);
    } else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight;
    }
  }, [activeIndex, open]);

  const openPicker = () => {
    if (disabled || isFull) return;
    // 单选已选值时把高亮落到当前选中项，展开即可看到它处于选中态，不用再翻列表
    if (!isMulti && typeof value === 'string' && value) {
      const idx = matches.findIndex((member) => member.name === value);
      setActiveIndex(idx >= 0 ? idx : 0);
    }
    // 先给出贴近控件的初始坐标，避免首帧 visibility:hidden 影响聚焦；展开后 layout effect 会再精确校正
    const rect = controlRef.current?.getBoundingClientRect();
    if (rect) {
      setMenuStyle({
        left: rect.left,
        width: rect.width,
        top: rect.bottom + 4,
        maxHeight: Math.min(240, window.innerHeight - rect.bottom - 8)
      });
    }
    setOpen(true);
  };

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

  const removeLast = () => {
    const last = selected[selected.length - 1];
    onChange((value as string[]).filter((name) => name !== last.name));
  };

  // 收起下拉：Esc 时把焦点还给控件，方便继续用键盘操作
  const closePicker = (focusControl = false) => {
    setOpen(false);
    setQuery('');
    if (focusControl) controlRef.current?.focus();
  };

  const handleControlKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault();
      openPicker();
    } else if (e.key === 'Backspace' && isMulti && selected.length > 0) {
      // 多选时空输入框按 Backspace 删除最后一个 chip
      e.preventDefault();
      removeLast();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (matches.length) setActiveIndex((i) => Math.min(i + 1, matches.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (matches.length) setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (matches[activeIndex]) toggle(matches[activeIndex].name);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePicker(true);
    } else if (e.key === 'Tab') {
      // Tab 切换焦点时立即收起下拉
      closePicker();
    } else if (e.key === 'Backspace' && isMulti && !query && selected.length > 0) {
      // 搜索行为空时按 Backspace 删除最后一个 chip
      e.preventDefault();
      removeLast();
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value);
  };

  const dropdown = open
    ? createPortal(
        <div
          ref={listRef}
          className="mp-dropdown"
          style={menuStyle ?? { visibility: 'hidden' }}
        >
          {/* 顶部固定搜索行：列表滚动时不滚走 */}
          <div ref={searchRef} className="mp-search">
            <Search size={13} className="mp-search-icon" />
            <input
              ref={inputRef}
              className="mp-search-input"
              placeholder="搜索"
              value={query}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              autoComplete="off"
            />
            {query && (
              <button
                type="button"
                className="mp-clear"
                onClick={(event) => {
                  event.stopPropagation();
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="清空搜索"
              >
                <X size={12} />
              </button>
            )}
          </div>
          {matches.length === 0 ? (
            <div className="mp-empty">{typed ? emptyHint : '没有更多可选人员'}</div>
          ) : (
            matches.map((member, idx) => {
              const isSelected = selectedNames.includes(member.name);
              const secondary = secondaryOf(member);
              return (
                <button
                  key={member.name}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`mp-option ${idx === activeIndex ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => toggle(member.name)}
                >
                  <Avatar name={member.name} size={20} />
                  <span className="mp-option-text">
                    <span className="mp-option-name">{member.name}</span>
                    {secondary && (
                      <span className="mp-option-meta" title={secondary}>
                        {secondary}
                      </span>
                    )}
                  </span>
                  {isSelected && <Check size={13} className="mp-option-check" />}
                </button>
              );
            })
          )}
        </div>,
        document.body
      )
    : null;

  const controlPlaceholder = disabled
    ? disabledHint
    : placeholder || (isMulti ? '输入姓名、账号或角色搜索…' : '输入姓名或账号搜索…');

  return (
    <div className="mp-picker" ref={wrapperRef}>
      {label && <span className="mp-label">{label}</span>}

      {/* 输入容器：只放已选 chip；点击展开下拉，搜索行在下拉顶部 */}
      <div
        ref={controlRef}
        className={`mp-control ${disabled ? 'is-disabled' : ''} ${isFull ? 'is-full' : ''} ${open ? 'is-open' : ''}`}
        tabIndex={disabled ? -1 : 0}
        onClick={(event) => {
          if (disabled) return;
          const target = event.target as HTMLElement;
          if (target.closest('.mp-chip-remove')) return;
          openPicker();
        }}
        onKeyDown={handleControlKeyDown}
      >
        {/* 内容区独占伸缩：chip / 占位可换行省略，右侧箭头固定贴住右内边距 */}
        <span className="mp-values">
          {selected.map((member, idx) => {
            const isPrimary = primary && idx === 0;
            const account = accountOf(member);
            const chipTitle = [member.name, account, member.role].filter(Boolean).join(' · ');
            return (
              <span
                key={member.name}
                className={`mp-chip ${isPrimary ? 'is-primary' : ''}`}
                title={chipTitle}
              >
                <Avatar name={member.name} size={18} />
                <span>{member.name}</span>
                {isPrimary && <b className="mp-primary-badge">主责</b>}
                <button
                  type="button"
                  className="mp-chip-remove"
                  disabled={disabled}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (disabled) return;
                    if (isMulti) {
                      toggle(member.name);
                    } else {
                      onChange('');
                      setOpen(false);
                      setQuery('');
                    }
                  }}
                  aria-label={`移除 ${member.name}`}
                >
                  <X size={12} strokeWidth={2.4} />
                </button>
              </span>
            );
          })}

          {selected.length === 0 && <span className="mp-placeholder">{controlPlaceholder}</span>}
          {isFull && !disabled && <span className="mp-inline-hint">已选满 {max} 位</span>}
        </span>
        <ChevronDown size={13} className="mp-chevron" aria-hidden="true" />
      </div>

      {dropdown}
    </div>
  );
}
