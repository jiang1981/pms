import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

/** 面板骨架：浮层阴影比下拉更重（日历是大块面），层级与优先级下拉一致 */
const PANEL =
  'fixed z-[400] overflow-y-auto rounded-[9px] border border-solid border-[var(--line)] bg-[var(--surface)] text-[11.5px] text-[var(--ink-800)] shadow-[0_20px_44px_-22px_rgba(9,22,16,0.4),0_8px_18px_-12px_rgba(9,22,16,0.28)]';

const NAV =
  'inline-flex h-[26px] w-[26px] cursor-pointer items-center justify-center rounded-[6px] border border-solid border-transparent bg-transparent p-0 text-[var(--ink-500)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink-800)] focus-visible:border-[var(--accent-500)] focus-visible:outline-none aria-disabled:cursor-not-allowed aria-disabled:text-[var(--ink-300)] aria-disabled:hover:bg-transparent aria-disabled:hover:text-[var(--ink-300)]';

const HEAD_BTN =
  'h-[26px] cursor-pointer rounded-[6px] border-0 bg-transparent px-[5px] text-[12px] font-semibold whitespace-nowrap text-[var(--ink-900)] transition-[background-color,color] duration-[140ms] [font-family:var(--font-display)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent-700)] focus-visible:shadow-[0_0_0_2px_var(--accent-200)] focus-visible:outline-none';

/** 月/年格：与日期格同语言（34 高、9 圆角、浅底 hover），选中态压过 hover 与焦点环 */
const CELL =
  'flex h-[34px] cursor-pointer items-center justify-center rounded-[9px] border-0 bg-transparent p-0 text-[11.5px] text-[var(--ink-700)] transition-[background-color,color] duration-[120ms] [font-variant-numeric:tabular-nums] hover:bg-[var(--surface-muted)] focus-visible:shadow-[inset_0_0_0_1.5px_var(--accent-500)] focus-visible:outline-none';

const CELL_ACTIVE =
  'bg-[var(--accent-50)]! font-semibold text-[var(--accent-700)]! shadow-[inset_0_0_0_1px_var(--accent-200)]!';

const DAY =
  'flex items-center justify-center border-0 p-0 transition-[background-color,color] duration-[120ms] [font-variant-numeric:tabular-nums] focus-visible:shadow-[inset_0_0_0_1.5px_var(--accent-500)] focus-visible:outline-none enabled:cursor-pointer enabled:hover:bg-[var(--surface-muted)]';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

/** 可选年月区间：下限 = 当前年 - 1，上限 = 当前年 + 8（9 年跨度足够项目与任务周期，也不至于翻出过远的未来） */
const MIN_YEAR = new Date().getFullYear() - 1;
const MAX_YEAR = new Date().getFullYear() + 8;
const MIN_MONTH = new Date(MIN_YEAR, 0, 1);
const MAX_MONTH = new Date(MAX_YEAR, 11, 1);
const MIN_DAY = MIN_MONTH;
const MAX_DAY = new Date(MAX_YEAR, 11, 31);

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
  /** range：起止区间（默认）；single：单日期，选中即提交，第二个参数恒为空串 */
  mode?: 'range' | 'single';
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  placeholder?: string;
  /** 快捷项口径：项目/任务用 本周·本月·未来 30 天；日报用 上周·本周（单日期模式不展示快捷项） */
  shortcuts?: 'project' | 'week';
}

/**
 * 日期选择器（区间 / 单日期共用同一套日历面板）：
 * - ≥1024 双月并排，<1024 单月，<480 单月紧凑（不做抽屉，避免与弹窗叠加）
 * - 头部年月可点击：月份 → 12 个月网格，年份 → 年份列表，选完回到日期视图
 * - 双月模式下左月为唯一主控，右月固定跟随 +1 月（避免两栏显示同一月份）
 * - 区间：结束日期不早于开始，选择结束阶段实时禁用开始日之前的日期
 * - 单日期：点选即提交并关闭，可清空，输出 YYYY-MM-DD
 * - portal + fixed 定位，弹窗滚动容器内不被裁切
 * - 键盘：↑↓←→ 移动、Enter 选择、Esc 逐级回退（年份 → 月份 → 日期）或关闭、Tab 在面板内循环
 */
export default function DateRangePicker({
  startDate,
  endDate,
  onChange,
  mode = 'range',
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
  /** 面板层级：日期 → 月份 → 年份，Esc 逐级回退 */
  const [section, setSection] = useState<'days' | 'months' | 'years'>('days');
  /** 月份网格展示的年份 */
  const [monthYear, setMonthYear] = useState(() => viewMonth.getFullYear());
  const [monthFocus, setMonthFocus] = useState(() => viewMonth.getMonth());
  const [yearFocus, setYearFocus] = useState(() =>
    Math.min(MAX_YEAR, Math.max(MIN_YEAR, viewMonth.getFullYear()))
  );

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const dayRefs = useRef(new Map<string, HTMLButtonElement>());
  const monthRefs = useRef(new Map<number, HTMLButtonElement>());
  const yearRefs = useRef(new Map<number, HTMLButtonElement>());
  const shouldFocusDay = useRef(false);
  const shouldFocusMonth = useRef(false);
  const shouldFocusYear = useRef(false);

  const dual = viewportWidth >= 1024;
  const compact = viewportWidth < 480;
  // 月份/年份网格列数与 CSS 保持一致，用于方向键跨行移动
  const monthCols = dual ? 4 : 3;
  const yearCols = dual ? 5 : compact ? 3 : 4;
  // 用户主动切换的边界：下限年 1 月不能再往前，上限年 12 月不能再往后（双月模式给右月留一格）
  const canPrevMonth = viewMonth.getTime() > MIN_MONTH.getTime();
  const canNextMonth = (dual ? addMonths(viewMonth, 1) : viewMonth).getTime() < MAX_MONTH.getTime();
  const canPrevYear = monthYear > MIN_YEAR;
  const canNextYear = monthYear < MAX_YEAR;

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
    setDraftEnd(mode === 'range' ? initialEnd : null);
    setHover(null);
    const anchor = initialStart ?? new Date();
    setFocused(anchor);
    setViewMonth(startOfMonth(anchor));
    setSection('days');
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
  }, [open, dual, compact, section]);

  // 展开后把焦点交给当前单元格；键盘移动与层级切换后同步焦点。
  // 面板首帧用于测量定位（visibility:hidden），此时 focus 无效，可见后重试一次。
  useEffect(() => {
    if (!open) return;
    let element: HTMLButtonElement | undefined;
    let cellKind: 'day' | 'month' | 'year' = 'day';
    let shouldFocus = false;
    if (section === 'days') {
      element = dayRefs.current.get(dateToValue(focused));
      cellKind = 'day';
      shouldFocus = shouldFocusDay.current;
    } else if (section === 'months') {
      element = monthRefs.current.get(monthFocus);
      cellKind = 'month';
      shouldFocus = shouldFocusMonth.current;
    } else {
      element = yearRefs.current.get(yearFocus);
      cellKind = 'year';
      shouldFocus = shouldFocusYear.current;
    }
    if (!element) return;
    const active = document.activeElement as HTMLElement | null;
    if (!shouldFocus && active?.getAttribute('data-drp-cell') !== cellKind) return;
    let timer = 0;
    let attempts = 0;
    const tryFocus = () => {
      if (!element?.isConnected) return;
      if (getComputedStyle(element).visibility === 'hidden') {
        // 面板定位尚未写回（仍处于测量用的 visibility:hidden），稍后重试
        if (attempts < 4) {
          attempts += 1;
          timer = window.setTimeout(tryFocus, 60);
        }
        return;
      }
      element.focus({ preventScroll: true });
      if (document.activeElement === element) {
        shouldFocusDay.current = false;
        shouldFocusMonth.current = false;
        shouldFocusYear.current = false;
      }
    };
    tryFocus();
    return () => window.clearTimeout(timer);
  }, [open, section, focused, monthFocus, yearFocus, panelStyle]);

  useEffect(() => {
    if (!open) return;
    const handleDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) {
        setOpen(false);
        setPanelStyle(null);
      }
    };
    // capture 阶段监听：Modal 面板对 mousedown 做了 stopPropagation，
    // 冒泡监听收不到「点弹窗内其它字段/标题/空白」的事件，面板就不会收起
    document.addEventListener('mousedown', handleDown, true);
    return () => document.removeEventListener('mousedown', handleDown, true);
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
    setSection('days');
    shouldFocusDay.current = true;
  };

  const handlePick = (day: Date) => {
    if (disabled) return;
    // 单日期模式：点选即提交并关闭
    if (mode === 'single') {
      commit(day, null);
      return;
    }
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
    // 键盘移动同样受年月下限/上限约束，避免焦点把视图带到可选范围之外
    if (next < MIN_DAY || next > MAX_DAY) return;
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
      // 面板在弹窗内时，Esc 只处理面板本身，不能冒泡到弹窗的关闭监听
      event.stopPropagation();
      // 年份 → 月份 → 日期逐级回退，回到日期视图后再按一次才关闭
      if (section === 'years') {
        setMonthYear(yearFocus);
        shouldFocusMonth.current = true;
        setSection('months');
      } else if (section === 'months') {
        shouldFocusDay.current = true;
        setSection('days');
      } else {
        closePicker(true);
      }
    } else if (event.key === 'Tab') {
      // 面板 portal 在 body 末尾，放任 Tab 会跳出面板；这里做面板内循环，保证头部年月按钮可达
      const panel = panelRef.current;
      if (!panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]')
      ).filter((item) => !item.hasAttribute('disabled') && item.tabIndex >= 0 && item.getClientRects().length > 0);
      if (!focusables.length) return;
      event.preventDefault();
      const current = document.activeElement as HTMLElement | null;
      const index = current ? focusables.indexOf(current) : -1;
      const next = event.shiftKey
        ? index < 0
          ? focusables.length - 1
          : (index - 1 + focusables.length) % focusables.length
        : index < 0 || index >= focusables.length - 1
          ? 0
          : index + 1;
      focusables[next]?.focus();
    }
  };

  /** 进入日期视图时确定落点：优先已选开始日，其次今天，最后该月 1 日 */
  const dayAnchor = (month: Date) => {
    if (draftStart && draftStart.getFullYear() === month.getFullYear() && draftStart.getMonth() === month.getMonth()) {
      return draftStart;
    }
    const today = new Date();
    if (today.getFullYear() === month.getFullYear() && today.getMonth() === month.getMonth()) return today;
    return month;
  };

  const showDayView = (month: Date) => {
    setViewMonth(month);
    setFocused(dayAnchor(month));
    shouldFocusDay.current = true;
    setSection('days');
  };

  /** 选月/选年后统一回到日期视图，draftStart / draftEnd 原样保留 */
  const selectMonth = (index: number) => showDayView(new Date(monthYear, index, 1));
  const selectYear = (year: number) => showDayView(new Date(year, viewMonth.getMonth(), 1));

  const openMonths = () => {
    setMonthYear(viewMonth.getFullYear());
    setMonthFocus(viewMonth.getMonth());
    shouldFocusMonth.current = true;
    setSection('months');
  };

  const openYears = (year = viewMonth.getFullYear()) => {
    setYearFocus(Math.min(MAX_YEAR, Math.max(MIN_YEAR, year)));
    shouldFocusYear.current = true;
    setSection('years');
  };

  const handleMonthGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = monthFocus - 1;
    else if (event.key === 'ArrowRight') next = monthFocus + 1;
    else if (event.key === 'ArrowUp') next = monthFocus - monthCols;
    else if (event.key === 'ArrowDown') next = monthFocus + monthCols;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = 11;
    if (next === null) return;
    event.preventDefault();
    // 跨行移动越界时停在边界月，不换年（换年走头部导航）
    setMonthFocus(Math.max(0, Math.min(11, next)));
  };

  const handleYearGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (event.key === 'ArrowLeft') next = yearFocus - 1;
    else if (event.key === 'ArrowRight') next = yearFocus + 1;
    else if (event.key === 'ArrowUp') next = yearFocus - yearCols;
    else if (event.key === 'ArrowDown') next = yearFocus + yearCols;
    else if (event.key === 'Home') next = MIN_YEAR;
    else if (event.key === 'End') next = MAX_YEAR;
    if (next === null) return;
    event.preventDefault();
    // 年份列表只铺下限到上限，越界时停在边界年
    setYearFocus(Math.min(MAX_YEAR, Math.max(MIN_YEAR, next)));
  };

  const triggerText = mode === 'single'
    ? startDate || placeholder
    : startDate && endDate
      ? `${startDate} 至 ${endDate}`
      : startDate
        ? `${startDate} 至 选择结束日期`
        : placeholder;

  const months = dual ? [viewMonth, addMonths(viewMonth, 1)] : [viewMonth];
  const rightMonth = addMonths(viewMonth, 1);
  const yearWindow = Array.from({ length: MAX_YEAR - MIN_YEAR + 1 }, (_, index) => MIN_YEAR + index);
  const selectingEnd = mode === 'range' && Boolean(draftStart && !draftEnd);
  const previewEnd = draftEnd ?? (selectingEnd ? hover : null);
  const rangeStart = draftStart;
  const rangeEnd = previewEnd && draftStart && previewEnd >= draftStart ? previewEnd : draftEnd;
  const canConfirm = mode === 'single' ? Boolean(draftStart) : Boolean(draftStart && draftEnd);

  const panel = open
    ? createPortal(
        <div
          ref={panelRef}
          className={`${PANEL} ${compact ? 'p-2' : 'px-3 pt-[10px] pb-2'}`}
          style={panelStyle ?? { visibility: 'hidden' }}
          role="dialog"
          aria-label={ariaLabel}
          onKeyDown={handlePanelKeyDown}
        >
          {mode === 'range' && (
            <div className="mb-2 flex flex-wrap gap-1.5 border-x-0 border-t-0 border-b border-solid border-[var(--line)] pb-2">
              {shortcutItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="h-6 cursor-pointer rounded-[6px] border-0 bg-[var(--surface-muted)] px-[9px] text-[length:var(--text-meta)] font-medium text-[var(--ink-600)] transition-[background-color,color] duration-[140ms] hover:bg-[var(--accent-50)] hover:text-[var(--accent-700)] focus-visible:shadow-[0_0_0_2px_var(--accent-200)] focus-visible:outline-none"
                  onClick={() => applyShortcut(item)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pb-1.5">
            {section === 'days' && (
              <>
                <button
                  type="button"
                  className={NAV}
                  aria-label="上一月"
                  aria-disabled={!canPrevMonth}
                  onClick={() => canPrevMonth && setViewMonth(addMonths(viewMonth, -1))}
                >
                  <ChevronLeft size={14} />
                </button>
                <div className="flex flex-[1_1_auto] items-center justify-around gap-3">
                  <div className="inline-flex min-w-0 flex-[1_1_0] items-center justify-center gap-[2px]">
                    <button
                      type="button"
                      className={HEAD_BTN}
                      aria-label={`切换年份，当前 ${viewMonth.getFullYear()} 年`}
                      onClick={() => openYears()}
                    >
                      {viewMonth.getFullYear()} 年
                    </button>
                    <button
                      type="button"
                      className={HEAD_BTN}
                      aria-label={`切换月份，当前 ${viewMonth.getMonth() + 1} 月`}
                      onClick={openMonths}
                    >
                      {viewMonth.getMonth() + 1} 月
                    </button>
                  </div>
                  {dual && (
                    <div className="inline-flex min-w-0 flex-[1_1_0] items-center justify-center gap-[2px]">
                      <span className="px-[5px] text-[12px] font-semibold whitespace-nowrap text-[var(--ink-400)] [font-family:var(--font-display)]">
                        {rightMonth.getFullYear()} 年
                      </span>
                      <span className="px-[5px] text-[12px] font-semibold whitespace-nowrap text-[var(--ink-400)] [font-family:var(--font-display)]">
                        {rightMonth.getMonth() + 1} 月
                      </span>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className={NAV}
                  aria-label="下一月"
                  aria-disabled={!canNextMonth}
                  onClick={() => canNextMonth && setViewMonth(addMonths(viewMonth, 1))}
                >
                  <ChevronRight size={14} />
                </button>
              </>
            )}
            {section === 'months' && (
              <>
                <button
                  type="button"
                  className={NAV}
                  aria-label="上一年"
                  aria-disabled={!canPrevYear}
                  onClick={() => canPrevYear && setMonthYear(monthYear - 1)}
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className={`${HEAD_BTN} flex-[1_1_auto] text-center`}
                  aria-label={`切换年份，当前 ${monthYear} 年`}
                  onClick={() => openYears(monthYear)}
                >
                  {monthYear} 年
                </button>
                <button
                  type="button"
                  className={NAV}
                  aria-label="下一年"
                  aria-disabled={!canNextYear}
                  onClick={() => canNextYear && setMonthYear(monthYear + 1)}
                >
                  <ChevronRight size={14} />
                </button>
              </>
            )}
            {section === 'years' && (
              <span className="flex-[1_1_auto] text-center text-[12px] font-semibold text-[var(--ink-900)] [font-family:var(--font-display)] [font-variant-numeric:tabular-nums]">
                {MIN_YEAR} – {MAX_YEAR}
              </span>
            )}
          </div>

          {section === 'days' && (
            <div className="flex gap-4">
              {months.map((month) => (
                <div key={monthLabel(month)} className="min-w-0 flex-[1_1_0]">
                  <div className="grid grid-cols-7 pb-[2px]">
                    {WEEKDAYS.map((weekday) => (
                      <span key={weekday} className="flex h-6 items-center justify-center text-[length:var(--text-meta)] font-medium text-[var(--ink-400)]">
                        {weekday}
                      </span>
                    ))}
                  </div>
                  <div className="grid grid-cols-7 gap-[2px]" onKeyDown={handleGridKeyDown} role="grid">
                    {monthCells(month).map((day, index) => {
                      if (!day)
                        return (
                          <span
                            key={`blank-${index}`}
                            className={`flex items-center justify-center ${compact ? 'h-[34px]' : 'h-8'}`}
                          />
                        );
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
                          data-drp-cell="day"
                          className={[
                            DAY,
                            compact ? 'h-[34px] text-[12px]' : 'h-8 text-[11.5px]',
                            isStart || isEnd
                              ? 'bg-[var(--accent-600)] font-semibold text-white'
                              : inRange
                                ? 'bg-[var(--accent-50)] text-[var(--accent-700)]'
                                : 'bg-transparent text-[var(--ink-700)]',
                            isStart && isEnd
                              ? 'rounded-none'
                              : isStart
                                ? 'rounded-r-none rounded-l-[6px]'
                                : isEnd
                                  ? 'rounded-r-[6px] rounded-l-none'
                                  : 'rounded-[6px]',
                            isDisabled ? 'cursor-not-allowed text-[var(--ink-300)]!' : '',
                            isToday && !isStart && !isEnd
                              ? 'shadow-[inset_0_0_0_1px_var(--accent-200)]!'
                              : ''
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
          )}

          {section === 'months' && (
            <div
              className={`mx-auto mt-[2px] grid w-full max-w-[420px] ${compact ? 'gap-[3px]' : 'gap-1'} ${
                dual ? 'grid-cols-4' : 'grid-cols-3'
              }`}
              role="grid"
              aria-label={`${monthYear} 年月份选择`}
              onKeyDown={handleMonthGridKeyDown}
            >
              {Array.from({ length: 12 }, (_, index) => {
                const isActive = monthYear === viewMonth.getFullYear() && index === viewMonth.getMonth();
                return (
                  <button
                    key={index}
                    type="button"
                    ref={(node) => {
                      if (node) monthRefs.current.set(index, node);
                      else monthRefs.current.delete(index);
                    }}
                    data-drp-cell="month"
                    className={`${CELL} ${compact ? 'text-[12px]!' : ''} ${isActive ? CELL_ACTIVE : ''}`}
                    tabIndex={index === monthFocus ? 0 : -1}
                    aria-label={`${monthYear} 年 ${index + 1} 月`}
                    aria-pressed={isActive}
                    onClick={() => selectMonth(index)}
                  >
                    {index + 1} 月
                  </button>
                );
              })}
            </div>
          )}

          {section === 'years' && (
            <div
              className={`mx-auto mt-[2px] grid w-full max-w-[420px] ${compact ? 'gap-[3px]' : 'gap-1'} ${
                dual ? 'grid-cols-5' : compact ? 'grid-cols-3' : 'grid-cols-4'
              }`}
              role="grid"
              aria-label="年份选择"
              onKeyDown={handleYearGridKeyDown}
            >
              {yearWindow.map((year) => {
                const isActive = year === viewMonth.getFullYear();
                return (
                  <button
                    key={year}
                    type="button"
                    ref={(node) => {
                      if (node) yearRefs.current.set(year, node);
                      else yearRefs.current.delete(year);
                    }}
                    data-drp-cell="year"
                    className={`${CELL} ${compact ? 'text-[12px]!' : ''} ${isActive ? CELL_ACTIVE : ''}`}
                    tabIndex={year === yearFocus ? 0 : -1}
                    aria-label={`${year} 年`}
                    aria-pressed={isActive}
                    onClick={() => selectYear(year)}
                  >
                    {year} 年
                  </button>
                );
              })}
            </div>
          )}

          <div className="mt-2 flex items-center justify-between gap-[10px] border-x-0 border-t border-b-0 border-solid border-[var(--line)] pt-2">
            <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-meta)] text-[var(--ink-500)] [font-variant-numeric:tabular-nums]">
              {mode === 'single'
                ? draftStart
                  ? dateToValue(draftStart)
                  : '未选择日期'
                : draftStart && draftEnd
                  ? `${dateToValue(draftStart)} 至 ${dateToValue(draftEnd)}`
                  : selectingEnd
                    ? '请选择结束日期'
                    : '未选择日期'}
            </span>
            <span className="flex shrink-0 gap-1.5">
              <button
                type="button"
                className="h-[26px] cursor-pointer rounded-[6px] border border-solid border-[var(--line-strong)] bg-[var(--surface)] px-[10px] text-[length:var(--text-meta)] text-[var(--ink-600)] hover:border-[var(--ink-300)] hover:text-[var(--ink-800)]"
                onClick={() => commit(null, null)}
              >
                清空
              </button>
              <button
                type="button"
                className="h-[26px] cursor-pointer rounded-[6px] border border-solid border-[var(--accent-600)] bg-[var(--accent-600)] px-3 text-[length:var(--text-meta)] font-semibold text-white hover:border-[var(--accent-700)] hover:bg-[var(--accent-700)] disabled:cursor-not-allowed disabled:border-[var(--line-strong)] disabled:bg-[var(--surface-muted)] disabled:text-[var(--ink-400)] disabled:hover:border-[var(--line-strong)] disabled:hover:bg-[var(--surface-muted)]"
                disabled={!canConfirm}
                onClick={() => {
                  if (!draftStart) return;
                  commit(draftStart, mode === 'single' ? null : draftEnd);
                }}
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
    <div className={`w-full ${className ?? ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className="flex h-[39px] w-full cursor-pointer items-center gap-2 rounded-[9px] border border-solid border-[var(--field-line)] bg-[var(--field-bg)] px-[11px] text-left text-[12.5px] leading-[1.2] text-[var(--ink-900)] outline-none transition-[border-color,box-shadow,background-color] duration-[160ms] hover:border-[var(--field-line-hover)] focus-visible:border-[var(--accent-500)] focus-visible:bg-[var(--surface)] focus-visible:shadow-[0_0_0_3px_rgba(60,138,113,0.1)] aria-expanded:border-[var(--accent-500)] aria-expanded:bg-[var(--surface)] aria-expanded:shadow-[0_0_0_3px_rgba(60,138,113,0.1)] disabled:cursor-not-allowed disabled:bg-[var(--surface-muted)] disabled:text-[var(--ink-400)] disabled:hover:border-[var(--field-line)]"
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
        <CalendarDays
          size={14}
          className={disabled ? 'shrink-0 text-[var(--ink-300)]' : 'shrink-0 text-[var(--ink-400)]'}
          aria-hidden="true"
        />
        <span
          className={`min-w-0 flex-[1_1_auto] overflow-hidden text-ellipsis whitespace-nowrap ${
            startDate || endDate ? '' : 'text-[var(--ink-400)]'
          }`}
        >
          {triggerText}
        </span>
      </button>
      {panel}
    </div>
  );
}
