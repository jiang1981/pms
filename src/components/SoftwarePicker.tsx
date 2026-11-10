import { Check, ChevronDown, Search, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './software-picker.css';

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
    const option = list?.querySelectorAll<HTMLElement>('.sp-option')[activeIndex];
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
          className="sp-dropdown"
          style={menuStyle ?? { visibility: 'hidden' }}
          role="listbox"
          aria-label={ariaLabel}
        >
          <div ref={searchRef} className="sp-search">
            <Search size={13} className="sp-search-icon" />
            <input
              ref={inputRef}
              className="sp-search-input"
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
                className="sp-clear"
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
          {query.trim() && filtered.length === 0 && <div className="sp-empty">{emptyHint}</div>}
          {matches.map((item, idx) => {
              const isSelected = item ? item.id === value : value === null;
              return (
                <button
                  key={item ? item.id : 'none'}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`sp-option ${idx === activeIndex ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => select(item)}
                >
                  <span className="sp-option-copy">
                    <span className={`sp-option-name ${item ? '' : 'is-placeholder'}`}>
                      {item ? item.name : '不指定'}
                    </span>
                    <span className="sp-option-meta">
                      {item ? `${item.code} · ${item.versions.length} 个版本` : '不关联工控软件'}
                    </span>
                  </span>
                  {isSelected && <Check size={13} className="sp-option-check" />}
                </button>
              );
            })}
        </div>,
        document.body
      )
    : null;

  return (
    <div className="sp-picker" ref={wrapperRef}>
      <div
        ref={controlRef}
        className={`sp-control ${open ? 'is-open' : ''} ${selected ? '' : 'is-empty'}`}
        role="combobox"
        tabIndex={0}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => (open ? (setOpen(false), setQuery('')) : openPicker())}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="sp-value" title={selected ? `${selected.name}（${selected.code}）` : placeholder}>
          {selected ? selected.name : placeholder}
        </span>
        {selected && (
          <button
            type="button"
            className="sp-value-clear"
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
        <ChevronDown size={13} className="sp-chevron" />
      </div>
      {dropdown}
    </div>
  );
}
