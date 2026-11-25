import { Check, ChevronDown, Search, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** 触发器：尺寸/边框/聚焦环与 Select、MemberPicker 一致 */
const CONTROL =
  'relative flex h-[39px] w-full cursor-pointer items-center gap-2 rounded-[9px] border border-solid border-[var(--field-line)] bg-[var(--field-bg)] px-[11px] text-left text-[12.5px] text-[var(--ink-900)] outline-none transition-[border-color,box-shadow,background] duration-[180ms] hover:border-[var(--field-line-hover)] focus-visible:border-[var(--accent-500)] focus-visible:bg-[var(--surface)] focus-visible:shadow-[0_0_0_3px_rgba(60,138,113,0.1)]';

const CONTROL_OPEN =
  'border-[var(--accent-500)]! bg-[var(--surface)] shadow-[0_0_0_3px_rgba(60,138,113,0.1)]';

/** 清除按钮：视觉 16×16，负 inset 伪元素把热区扩到 24×24，不改变触发器排版 */
const CLEAR =
  "relative inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-none bg-transparent p-0 text-[var(--ink-400)] transition-[background,color] duration-[120ms] after:absolute after:-inset-1 after:rounded-full after:content-[''] hover:bg-[var(--danger-50)] hover:text-[var(--danger-700)] focus-visible:bg-[var(--danger-50)] focus-visible:text-[var(--danger-700)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:[outline-color:var(--danger-700)]";

const OPTION =
  'flex w-full cursor-pointer items-center gap-2 border-x-0 border-t-0 border-b border-solid border-[var(--line)] px-[10px] py-2 text-left transition-[background] duration-[120ms] last:border-b-0 hover:bg-[var(--hover-surface)]';

export interface SoftwarePickerOption {
  id: number;
  name: string;
  code: string;
  currentVersion: string;
  versions: { id: number; version: string; status: string }[];
}

interface SoftwarePickerProps {
  options: SoftwarePickerOption[];
  value: number | null;
  onChange: (value: number | null) => void;
  /** 未选择时的占位文案 */
  placeholder?: string;
  ariaLabel?: string;
  /** 搜索无匹配时的空态文案 */
  emptyHint?: string;
}

/**
 * 工控软件组合框：交互与 MemberPicker 一致。
 * - 触发器展示当前软件名或「不指定」，点击展开 portal + fixed 浮层
 * - 浮层顶部固定搜索行，按名称/编号/当前版本即时过滤
 * - ↑↓ 移动、Enter 选中、Esc 关闭并把焦点还给触发器、外部点击关闭
 * - 靠近视口底部时自动上翻，避免被弹窗容器裁切
 */
export function SoftwarePicker({
  options,
  value,
  onChange,
  placeholder = '不指定',
  ariaLabel = '工控软件',
  emptyHint = '没有匹配的工控软件，可输入软件名或编号'
}: SoftwarePickerProps) {
  const selected = options.find((item) => item.id === value) || null;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const controlRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = tokens.length
    ? options.filter((item) => {
        const fields = [item.name, item.code, item.currentVersion]
          .filter(Boolean)
          .map((field) => field.toLowerCase());
        return tokens.every((token) => fields.some((field) => field.includes(token)));
      })
    : options;
  // 首位固定「不指定」，用于清空；搜索时始终保留，便于一键解除关联
  const matches: (SoftwarePickerOption | null)[] = [null, ...filtered.slice(0, 20)];

  const updatePosition = useCallback(() => {
    const control = controlRef.current;
    if (!control) return;
    const rect = control.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    const natural = listRef.current?.scrollHeight ?? 0;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const wantsUp = spaceBelow < Math.min(natural || 240, 200) && spaceAbove > spaceBelow;
    const available = Math.max(0, wantsUp ? spaceAbove : spaceBelow);
    const maxHeight = Math.min(240, available);
    const height = Math.min(natural || maxHeight, maxHeight);
    const top = wantsUp ? rect.top - gap - height : rect.bottom + gap;
    setMenuStyle({ left: rect.left, width: rect.width, top, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setMenuStyle(null);
      return;
    }
    updatePosition();
    const handle = () => updatePosition();
    window.addEventListener('resize', handle);
    window.addEventListener('scroll', handle, true);
    const control = controlRef.current;
    const list = listRef.current;
    const observer =
      control && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handle) : null;
    if (control) observer?.observe(control);
    if (list) observer?.observe(list);
    return () => {
      window.removeEventListener('resize', handle);
      window.removeEventListener('scroll', handle, true);
      observer?.disconnect();
    };
  }, [open, matches.length, value, updatePosition]);

  useEffect(() => {
    if (!open || !menuStyle) return;
    if (document.activeElement === inputRef.current) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [open, menuStyle]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!wrapperRef.current?.contains(target) && !listRef.current?.contains(target)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleClickOutside, true);
    return () => document.removeEventListener('mousedown', handleClickOutside, true);
  }, []);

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

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // 高亮项始终留在可视区，顶部固定搜索行不遮挡首行
  useLayoutEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const option = list?.querySelectorAll<HTMLElement>('[data-sp-option]')[activeIndex];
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
    const index = value === null ? 0 : matches.findIndex((item) => item?.id === value);
    setActiveIndex(index >= 0 ? index : 0);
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

  const select = (item: SoftwarePickerOption | null) => {
    onChange(item ? item.id : null);
    setOpen(false);
    setQuery('');
    controlRef.current?.focus({ preventScroll: true });
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openPicker();
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, matches.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      select(matches[activeIndex] ?? null);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      setQuery('');
      controlRef.current?.focus();
    } else if (event.key === 'Tab') {
      setOpen(false);
      setQuery('');
    }
  };

  const dropdown = open
    ? createPortal(
        <div
          ref={listRef}
          className="fixed z-[400] max-h-[240px] overflow-y-auto rounded-[9px] border border-solid border-[var(--line)] bg-white shadow-[0_6px_16px_rgba(0,0,0,0.08),0_2px_4px_rgba(0,0,0,0.04)] [scrollbar-width:thin]"
          style={menuStyle ?? { visibility: 'hidden' }}
          role="listbox"
          aria-label={ariaLabel}
        >
          <div
            ref={searchRef}
            className="sticky top-0 z-[2] flex items-center gap-[7px] border-x-0 border-t-0 border-b border-solid border-[var(--line)] bg-white px-[10px] py-1.5"
          >
            <Search size={13} className="shrink-0 text-[var(--ink-400)]" />
            <input
              ref={inputRef}
              className="h-[22px] min-w-0 flex-[1_1_auto] rounded-none border-none bg-transparent p-0 text-[12px] leading-[22px] text-[var(--ink-900)] outline-none placeholder:text-[var(--ink-300)]"
              placeholder="搜索软件名或编号"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleKeyDown}
              autoComplete="off"
              aria-label={`搜索${ariaLabel}`}
            />
            {query && (
              <button
                type="button"
                className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border-none bg-[var(--line)] p-0 text-[var(--ink-500)] transition-[background,color] duration-[120ms] hover:bg-[var(--ink-300)] hover:text-[var(--ink-700)]"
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
          {query.trim() && filtered.length === 0 && (
            <div className="px-3 py-3.5 text-center text-[11px] text-[var(--ink-400)]">{emptyHint}</div>
          )}
          {matches.map((item, idx) => {
              const isSelected = item ? item.id === value : value === null;
              return (
                <button
                  key={item ? item.id : 'none'}
                  type="button"
                  role="option"
                  data-sp-option
                  aria-selected={isSelected}
                  className={`${OPTION} ${
                    isSelected
                      ? 'bg-[var(--accent-50)]!'
                      : idx === activeIndex
                        ? 'bg-[var(--hover-surface)]'
                        : 'bg-transparent'
                  }`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => select(item)}
                >
                  <span className="flex min-w-0 flex-[1_1_auto] flex-col gap-px">
                    <span
                      className={`overflow-hidden text-ellipsis whitespace-nowrap text-[11px] leading-[1.55] ${
                        item ? 'font-semibold text-[var(--ink-800)]' : 'font-medium text-[var(--ink-500)]'
                      }`}
                    >
                      {item ? item.name : '不指定'}
                    </span>
                    <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] leading-[1.5] text-[var(--ink-500)]">
                      {item ? `${item.code} · ${item.versions.length} 个版本` : '不关联工控软件'}
                    </span>
                  </span>
                  {isSelected && <Check size={13} className="shrink-0 text-[var(--accent-600)]" />}
                </button>
              );
            })}
        </div>,
        document.body
      )
    : null;

  return (
    <div className="relative w-full" ref={wrapperRef} data-picker="software">
      <div
        ref={controlRef}
        className={`${CONTROL} ${open ? CONTROL_OPEN : ''}`}
        role="combobox"
        tabIndex={0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => (open ? (setOpen(false), setQuery('')) : openPicker())}
        onKeyDown={handleTriggerKeyDown}
      >
        <span
          className={`min-w-0 flex-[1_1_auto] overflow-hidden text-ellipsis whitespace-nowrap ${
            selected ? '' : 'text-[var(--ink-300)]'
          }`}
          title={selected ? `${selected.name}（${selected.code}）` : placeholder}
        >
          {selected ? selected.name : placeholder}
        </span>
        {selected && (
          <button
            type="button"
            className={CLEAR}
            aria-label="清除工控软件"
            onClick={(event) => {
              event.stopPropagation();
              onChange(null);
              setQuery('');
              controlRef.current?.focus({ preventScroll: true });
            }}
          >
            <X size={12} strokeWidth={2.4} />
          </button>
        )}
        <ChevronDown
          size={13}
          className={`ml-auto shrink-0 text-[var(--ink-400)] transition-transform duration-[180ms] ${
            open ? 'rotate-180' : ''
          }`}
        />
      </div>
      {dropdown}
    </div>
  );
}
