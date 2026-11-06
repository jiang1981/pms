import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import './daterange-picker.css';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

const pad = (value: number) => String(value).padStart(2, '0');

/** 统一输出表单提交格式 YYYY-MM-DD，全程使用本地日期，避免 toISOString 的时区偏移 */
export function dateToValue(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDateValue(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

const sameDay = (a: Date | null, b: Date | null) =>
  Boolean(a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate());

const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

const startOfMonth = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);

const addMonths = (date: Date, months: number) =>
  new Date(date.getFullYear(), date.getMonth() + months, 1);

const monthCells = (month: Date) => {
  const lead = (new Date(month.getFullYear(), month.getMonth(), 1).getDay() + 6) % 7;
  const total = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: Array<Date | null> = Array.from({ length: lead }, () => null);
  for (let day = 1; day <= total; day += 1) {
    cells.push(new Date(month.getFullYear(), month.getMonth(), day));
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
};

const monthLabel = (month: Date) => `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`;

interface DateRangePickerProps {
  startDate: string;
  endDate: string;
  onChange: (startDate: string, endDate: string) => void;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  placeholder?: string;
  /** 快捷项口径：项目/任务用 本周·本月·未来 30 天；周报用 上周·本周 */
  shortcuts?: 'project' | 'week';
}

/**
 * 日期区间选择器：
 * - ≥1024 双月并排，<1024 单月，<480 单月紧凑（不做抽屉，避免与弹窗叠加）
 * - 结束日期不早于开始：选择结束阶段实时禁用开始日之前的日期
 * - portal + fixed 定位，弹窗滚动容器内不被裁切
 * - 键盘：↑↓←→ 移动日期、Enter 选择、Esc 关闭、Tab 收起并回到触发器
 */
export default function DateRangePicker({
  startDate,
  endDate,
  onChange,
  disabled,
  className,
  ariaLabel = '日期区间',
  placeholder = '选择开始与结束日期',
  shortcuts = 'project'
}: DateRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === 'undefined' ? 1280 : window.innerWidth
  );
  const [draftStart, setDraftStart] = useState<Date | null>(null);
  const [draftEnd, setDraftEnd] = useState<Date | null>(null);
  const [hover, setHover] = useState<Date | null>(null);
  const [viewMonth, setViewMonth] = useState(() =>
    startOfMonth(parseDateValue(startDate) ?? new Date())
  );
  const [focused, setFocused] = useState<Date>(() => parseDateValue(startDate) ?? new Date());
  const [panelStyle, setPanelStyle] = useState<CSSProperties | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const dayRefs = useRef(new Map<string, HTMLButtonElement>());
  const shouldFocusDay = useRef(false);

  const dual = viewportWidth >= 1024;
  const compact = viewportWidth < 480;

  useEffect(() => {
    const handle = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', handle);
    return () => window.removeEventListener('resize', handle);
  }, []);

  const openPicker = () => {
    if (disabled) return;
    const initialStart = parseDateValue(startDate);
    const initialEnd = parseDateValue(endDate);
    setDraftStart(initialStart);
    setDraftEnd(initialEnd);
    setHover(null);
    const anchor = initialStart ?? new Date();
    setFocused(anchor);
    setViewMonth(startOfMonth(anchor));
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) setPanelStyle({ left: rect.left, top: rect.bottom + 6, visibility: 'hidden' });
    shouldFocusDay.current = true;
    setOpen(true);
  };

  const closePicker = (focusTrigger = true) => {
    setOpen(false);
    setPanelStyle(null);
    if (focusTrigger) triggerRef.current?.focus({ preventScroll: true });
  };

  const commit = (start: Date | null, end: Date | null) => {
    onChange(start ? dateToValue(start) : '', end ? dateToValue(end) : '');
    closePicker(true);
  };

  // 打开后测量面板尺寸并贴合触发器；下方放不下且上方更宽裕时向上翻转
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const margin = 8;
      const gap = 6;
      const maxWidth = window.innerWidth - margin * 2;
      const width = dual
        ? Math.min(590, maxWidth)
        : compact
          ? Math.min(rect.width, maxWidth)
          : Math.min(Math.max(318, rect.width), 420, maxWidth);
      const height = panelRef.current?.offsetHeight ?? 380;
      const spaceBelow = window.innerHeight - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      const placeUp = spaceBelow < height && spaceAbove > spaceBelow;
      setPanelStyle({
        left: Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin)),
        top: placeUp ? Math.max(margin, rect.top - gap - height) : rect.bottom + gap,
        width,
        maxHeight: Math.max(220, placeUp ? spaceAbove : spaceBelow)
      });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, dual, compact]);

  // 展开后把焦点交给当前日期；键盘移动后同步焦点。
  // 面板首帧用于测量定位（visibility:hidden），此时 focus 无效，可见后重试一次。
  useEffect(() => {
    if (!open) return;
    const element = dayRefs.current.get(dateToValue(focused));
    if (!element) return;
    const active = document.activeElement as HTMLElement | null;
    const activeIsDay = Boolean(active?.classList?.contains('drp-day'));
    if (!shouldFocusDay.current && !activeIsDay) return;
    let timer = 0;
    let attempts = 0;
    const tryFocus = () => {
      if (!element.isConnected) return;
      if (getComputedStyle(element).visibility === 'hidden') {
        // 面板定位尚未写回（仍处于测量用的 visibility:hidden），稍后重试
        if (attempts < 4) {
          attempts += 1;
          timer = window.setTimeout(tryFocus, 60);
        }
        return;
      }
      element.focus({ preventScroll: true });
      if (document.activeElement === element) shouldFocusDay.current = false;
    };
    tryFocus();
    return () => window.clearTimeout(timer);
  }, [open, focused, panelStyle]);

  useEffect(() => {
    if (!open) return;
    const handleDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) {
        setOpen(false);
        setPanelStyle(null);
      }
    };
    document.addEventListener('mousedown', handleDown);
    return () => document.removeEventListener('mousedown', handleDown);
  }, [open]);

  const shortcutItems = (() => {
    const today = new Date();
    const weekOffset = (today.getDay() + 6) % 7;
    const thisWeekStart = addDays(today, -weekOffset);
    const items: Array<{ key: string; label: string; start: Date; end: Date }> = [];
    if (shortcuts === 'week') {
      items.push({ key: 'last-week', label: '上周', start: addDays(thisWeekStart, -7), end: addDays(thisWeekStart, -1) });
      items.push({ key: 'this-week', label: '本周', start: thisWeekStart, end: addDays(thisWeekStart, 6) });
    } else {
      items.push({ key: 'this-week', label: '本周', start: thisWeekStart, end: addDays(thisWeekStart, 6) });
      items.push({
        key: 'this-month',
        label: '本月',
        start: new Date(today.getFullYear(), today.getMonth(), 1),
        end: new Date(today.getFullYear(), today.getMonth() + 1, 0)
      });
      items.push({ key: 'next-30', label: '未来 30 天', start: today, end: addDays(today, 29) });
    }
    return items;
  })();

  const applyShortcut = (range: { start: Date; end: Date }) => {
    setDraftStart(range.start);
    setDraftEnd(range.end);
    setFocused(range.start);
    setViewMonth(startOfMonth(range.start));
  };

  const handlePick = (day: Date) => {
    if (disabled) return;
    if (!draftStart || draftEnd) {
      setDraftStart(day);
      setDraftEnd(null);
      setHover(null);
      setFocused(day);
      return;
    }
    if (day < draftStart) return;
    commit(draftStart, day);
  };

  const moveFocus = (next: Date) => {
    setFocused(next);
    const lastMonth = dual ? addMonths(viewMonth, 1) : viewMonth;
    if (next < viewMonth || next > new Date(lastMonth.getFullYear(), lastMonth.getMonth() + 1, 0)) {
      setViewMonth(startOfMonth(next));
    }
  };

  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: Date | null = null;
    if (event.key === 'ArrowLeft') next = addDays(focused, -1);
    else if (event.key === 'ArrowRight') next = addDays(focused, 1);
    else if (event.key === 'ArrowUp') next = addDays(focused, -7);
    else if (event.key === 'ArrowDown') next = addDays(focused, 7);
    else if (event.key === 'Home') next = addDays(focused, -((focused.getDay() + 6) % 7));
    else if (event.key === 'End') next = addDays(focused, 6 - ((focused.getDay() + 6) % 7));
    else if (event.key === 'PageUp') next = addMonths(focused, -1);
    else if (event.key === 'PageDown') next = addMonths(focused, 1);
    if (!next) return;
    event.preventDefault();
    moveFocus(next);
  };

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePicker(true);
    } else if (event.key === 'Tab') {
      // 面板 portal 在 body 末尾，放开 Tab 会跳出表单上下文；统一收起并回到触发器
      event.preventDefault();
      closePicker(true);
    }
  };

  const triggerText = startDate && endDate
    ? `${startDate} 至 ${endDate}`
    : startDate
      ? `${startDate} 至 选择结束日期`
      : placeholder;

  const months = dual ? [viewMonth, addMonths(viewMonth, 1)] : [viewMonth];
  const selectingEnd = Boolean(draftStart && !draftEnd);
  const previewEnd = draftEnd ?? (selectingEnd ? hover : null);
  const rangeStart = draftStart;
  const rangeEnd = previewEnd && draftStart && previewEnd >= draftStart ? previewEnd : draftEnd;
  const canConfirm = Boolean(draftStart && draftEnd);

  const panel = open
    ? createPortal(
        <div
          ref={panelRef}
          className={`drp-panel ${dual ? 'is-dual' : 'is-single'} ${compact ? 'is-compact' : ''}`}
          style={panelStyle ?? { visibility: 'hidden' }}
          role="dialog"
          aria-label={ariaLabel}
          onKeyDown={handlePanelKeyDown}
        >
          <div className="drp-shortcuts">
            {shortcutItems.map((item) => (
              <button
                key={item.key}
                type="button"
                className="drp-shortcut"
                onClick={() => applyShortcut(item)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="drp-head">
            <button
              type="button"
              className="drp-nav"
              aria-label="上一月"
              onClick={() => setViewMonth(addMonths(viewMonth, -1))}
            >
              <ChevronLeft size={14} />
            </button>
            <span className="drp-month-labels">
              {months.map((month) => (
                <span key={monthLabel(month)} className="drp-month-label">
                  {monthLabel(month)}
                </span>
              ))}
            </span>
            <button
              type="button"
              className="drp-nav"
              aria-label="下一月"
              onClick={() => setViewMonth(addMonths(viewMonth, 1))}
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="drp-months">
            {months.map((month) => (
              <div key={monthLabel(month)} className="drp-month">
                <div className="drp-weekdays">
                  {WEEKDAYS.map((weekday) => (
                    <span key={weekday} className="drp-weekday">
                      {weekday}
                    </span>
                  ))}
                </div>
                <div className="drp-grid" onKeyDown={handleGridKeyDown} role="grid">
                  {monthCells(month).map((day, index) => {
                    if (!day) return <span key={`blank-${index}`} className="drp-day is-blank" />;
                    const timestamp = dateToValue(day);
                    const isStart = sameDay(day, rangeStart);
                    const isEnd = sameDay(day, rangeEnd);
                    const inRange = Boolean(rangeStart && rangeEnd && day >= rangeStart && day <= rangeEnd);
                    const isDisabled = selectingEnd && Boolean(draftStart && day < draftStart);
                    const isToday = sameDay(day, new Date());
                    const isFocused = sameDay(day, focused);
                    return (
                      <button
                        key={timestamp}
                        type="button"
                        ref={(node) => {
                          if (node) dayRefs.current.set(timestamp, node);
                          else dayRefs.current.delete(timestamp);
                        }}
                        className={[
                          'drp-day',
                          inRange ? 'is-in-range' : '',
                          isStart || isEnd ? 'is-endpoint' : '',
                          isStart ? 'is-start' : '',
                          isEnd ? 'is-end' : '',
                          isDisabled ? 'is-disabled' : '',
                          isToday ? 'is-today' : ''
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        tabIndex={isFocused ? 0 : -1}
                        disabled={isDisabled}
                        aria-label={timestamp}
                        aria-pressed={isStart || isEnd}
                        onMouseEnter={() => setHover(day)}
                        onClick={() => handlePick(day)}
                      >
                        {day.getDate()}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="drp-footer">
            <span className="drp-footer-text">
              {draftStart && draftEnd
                ? `${dateToValue(draftStart)} 至 ${dateToValue(draftEnd)}`
                : selectingEnd
                  ? '请选择结束日期'
                  : '未选择日期'}
            </span>
            <span className="drp-footer-actions">
              <button type="button" className="drp-clear" onClick={() => commit(null, null)}>
                清空
              </button>
              <button
                type="button"
                className="drp-confirm"
                disabled={!canConfirm}
                onClick={() => draftStart && draftEnd && commit(draftStart, draftEnd)}
              >
                确定
              </button>
            </span>
          </div>
        </div>,
        document.body
      )
    : null;

  return (
    <div className={`drp ${className ?? ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className="drp-trigger"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? closePicker(false) : openPicker())}
        onKeyDown={(event) => {
          if (
            !open &&
            (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'ArrowUp')
          ) {
            event.preventDefault();
            openPicker();
          }
        }}
      >
        <CalendarDays size={14} className="drp-trigger-icon" aria-hidden="true" />
        <span className={`drp-trigger-text ${startDate || endDate ? '' : 'is-placeholder'}`}>
          {triggerText}
        </span>
      </button>
      {panel}
    </div>
  );
}
