import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** 左侧状态点色调，沿用 priority-dot 的 token；不传则不画点 */
  dotTone?: string;
}

/**
 * 通用下拉：触发器 + portal 浮层，复用 priority-trigger / priority-menu 的视觉与定位。
 * - 39px 触发器、9px 圆角、12.5px 字号、chevron 与「请选择」占位态沿用优先级下拉
 * - 键盘：↑↓/Home/End 移动，Enter/Space 选中，Esc 只关浮层并回焦，Tab 收起
 * - 外部点击（含弹窗内其它字段与遮罩）收起；浮层 fixed 定位，不会被 Modal 滚动容器裁切
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  placeholder = '请选择',
  disabled = false,
  className,
  id,
  ariaLabel = '请选择'
}: {
  value: T | '';
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  ariaLabel?: string;
}) {
  const currentIndex = options.findIndex((option) => option.value === value);
  const current = currentIndex >= 0 ? options[currentIndex] : null;
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() => Math.max(currentIndex, 0));
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const menuId = `${baseId}-menu`;

  const openMenu = () => {
    if (disabled || !options.length) return;
    setActiveIndex(Math.max(currentIndex, 0));
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setMenuStyle({ left: rect.left, width: rect.width, top: rect.bottom + 4, visibility: 'hidden' });
    }
    setOpen(true);
  };

  const closeMenu = (focusTrigger = false) => {
    setOpen(false);
    setMenuStyle(null);
    if (focusTrigger) triggerRef.current?.focus({ preventScroll: true });
  };

  const commit = (option: SelectOption<T>) => {
    onChange(option.value);
    closeMenu(true);
  };

  // 展开后测量面板实际高度并贴合控件：下方放不下且上方更宽裕时向上翻转
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const height = menuRef.current?.offsetHeight || 146;
      const gap = 4;
      const margin = 8;
      const below = window.innerHeight - rect.bottom - margin;
      const above = rect.top - margin;
      const placeUp = below < height && above > below;
      setMenuStyle({
        left: rect.left,
        width: rect.width,
        top: placeUp ? rect.top - height - gap : rect.bottom + gap,
        maxHeight: Math.max(0, placeUp ? above : below)
      });
    };
    update();
    window.addEventListener('resize', update);
    // capture 捕获 Modal 内部滚动容器的 scroll
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
        setMenuStyle(null);
      }
    };
    // capture 阶段监听：Modal 面板会 stopPropagation 阻止 mousedown 冒泡，
    // 冒泡监听会漏掉「点弹窗内其它字段/标题」的关闭
    document.addEventListener('mousedown', handleDown, true);
    return () => document.removeEventListener('mousedown', handleDown, true);
  }, [open]);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMenu();
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActiveIndex((index) => Math.min(index + 1, options.length - 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActiveIndex((index) => Math.max(index - 1, 0));
        break;
      case 'Home':
        event.preventDefault();
        setActiveIndex(0);
        break;
      case 'End':
        event.preventDefault();
        setActiveIndex(options.length - 1);
        break;
      case 'Enter':
      case ' ': {
        event.preventDefault();
        const option = options[activeIndex];
        if (option) commit(option);
        break;
      }
      case 'Escape':
        // 只关闭浮层，阻止冒泡避免把外层弹窗一起关掉
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        break;
      case 'Tab':
        closeMenu();
        break;
      default:
        break;
    }
  };

  return (
    <div className={`priority-select ${className ?? ''}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={`select priority-trigger ${current?.dotTone ? '' : 'is-plain'} ${
          current ? '' : 'is-placeholder'
        }`}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={handleKeyDown}
      >
        {current?.dotTone ? (
          <span className={`priority-dot priority-${current.dotTone}`} aria-hidden="true" />
        ) : null}
        <span className="priority-trigger-label">{current?.label ?? placeholder}</span>
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="listbox"
            aria-label={ariaLabel}
            className="priority-menu"
            style={menuStyle ?? { visibility: 'hidden' }}
          >
            {options.map((option, index) => {
              const selected = option.value === value;
              return (
                <div
                  key={option.value}
                  role="option"
                  aria-selected={selected}
                  className={`priority-option ${index === activeIndex ? 'is-active' : ''} ${
                    selected ? 'is-selected' : ''
                  } ${option.dotTone ? '' : 'is-plain'}`}
                  onMouseEnter={() => setActiveIndex(index)}
                  // 保持焦点留在触发器上，避免点击选项时先触发 blur 收起
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => commit(option)}
                >
                  {option.dotTone ? (
                    <span className={`priority-dot priority-${option.dotTone}`} aria-hidden="true" />
                  ) : null}
                  <span className="priority-option-label">{option.label}</span>
                  {selected && <Check size={13} className="priority-option-check" />}
                </div>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}
