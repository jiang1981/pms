import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Select } from './ui/select';
import { cn } from '../lib/utils';
import type { Pagination } from '../lib/usePagination';

interface Props<T> {
  state: Pagination<T>;
  unit: string;
  sizes?: number[];
  /** 并入列表脚注时去掉分页条自身的分隔线与内边距，由脚注承担 */
  flush?: boolean;
}

/** 页码窗口：总数不多时全量展示，否则保留首尾并滑动中间段。 */
function pageSlots(page: number, pageCount: number): (number | 'gap')[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, index) => index + 1);
  const slots: (number | 'gap')[] = [1];
  const start = Math.max(2, Math.min(page - 1, pageCount - 2));
  const end = Math.min(pageCount - 1, Math.max(page + 1, 3));
  if (start > 2) slots.push('gap');
  for (let index = start; index <= end; index += 1) slots.push(index);
  if (end < pageCount - 1) slots.push('gap');
  slots.push(pageCount);
  return slots;
}

const BTN_CLASS =
  'inline-flex h-[25px] min-w-[25px] cursor-pointer items-center justify-center rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-[5px] py-0 text-[length:var(--text-meta)] text-[color:var(--ink-600)] transition-[border-color,background-color,color] duration-[160ms] hover:border-[var(--accent-500)] hover:text-[color:var(--accent-800)] disabled:cursor-not-allowed disabled:opacity-40';

export function Pager<T>({ state, unit, sizes = [], flush = false }: Props<T>) {
  const { total, page, pageCount, pageSize, from, to, setPage, setPageSize } = state;
  if (!total) return null;
  if (pageCount <= 1 && sizes.length <= 1) return null;

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-end gap-[12px] text-[length:var(--text-meta)] text-[color:var(--ink-500)]',
        'max-[760px]:justify-start max-[760px]:gap-[8px]',
        flush ? 'border-t-0 bg-transparent p-0' : 'border-t border-[var(--line)] bg-[var(--surface-soft)] px-[22px] py-[12px]'
      )}
    >
      <span className="mr-auto inline-flex items-center gap-[5px] max-[760px]:mr-0">
        共 <b className="font-[family-name:var(--font-display)] font-[weight:600] text-[color:var(--ink-800)]">{total}</b> {unit}
        {pageCount > 1 ? (
          <i className="not-italic text-[color:var(--ink-400)]">
            当前第 {from}-{to} 条
          </i>
        ) : null}
      </span>

      {sizes.length > 1 ? (
        <span className="inline-flex items-center gap-[6px]">
          每页
          <Select
            compact
            value={String(pageSize)}
            options={sizes.map((size) => ({ value: String(size), label: size === 0 ? '全部' : String(size) }))}
            onChange={(value) => setPageSize(Number(value))}
            ariaLabel="每页条数"
          />
        </span>
      ) : null}

      {pageCount > 1 ? (
        <div className="inline-flex items-center gap-[4px]">
          <button
            className={BTN_CLASS}
            disabled={page === 1}
            aria-label="上一页"
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft size={13} />
          </button>
          {pageSlots(page, pageCount).map((slot, index) =>
            slot === 'gap' ? (
              <span className="px-[1px] text-[color:var(--ink-300)]" key={`gap-${index}`}>
                …
              </span>
            ) : (
              <button
                className={cn(
                  BTN_CLASS,
                  slot === page && 'border-[var(--accent-500)] bg-[var(--accent-50)] font-[weight:600] text-[color:var(--accent-800)]'
                )}
                key={slot}
                aria-current={slot === page ? 'page' : undefined}
                onClick={() => setPage(slot)}
              >
                {slot}
              </button>
            )
          )}
          <button
            className={BTN_CLASS}
            disabled={page === pageCount}
            aria-label="下一页"
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight size={13} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
