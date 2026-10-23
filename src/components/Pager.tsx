import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Pagination } from '../lib/usePagination';

interface Props<T> {
  state: Pagination<T>;
  unit: string;
  sizes?: number[];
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

export function Pager<T>({ state, unit, sizes = [] }: Props<T>) {
  const { total, page, pageCount, pageSize, from, to, setPage, setPageSize } = state;
  if (!total) return null;
  if (pageCount <= 1 && sizes.length <= 1) return null;

  return (
    <div className="pager">
      <span className="pager-count">
        共 <b>{total}</b> {unit}
        {pageCount > 1 ? <i>当前第 {from}-{to} 条</i> : null}
      </span>

      {sizes.length > 1 ? (
        <label className="pager-size">
          每页
          <select
            className="select"
            value={pageSize}
            aria-label="每页条数"
            onChange={(event) => setPageSize(Number(event.target.value))}
          >
            {sizes.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {pageCount > 1 ? (
        <div className="pager-pages">
          <button
            className="pager-btn"
            disabled={page === 1}
            aria-label="上一页"
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft size={13} />
          </button>
          {pageSlots(page, pageCount).map((slot, index) =>
            slot === 'gap' ? (
              <span className="pager-gap" key={`gap-${index}`}>
                …
              </span>
            ) : (
              <button
                className={`pager-btn ${slot === page ? 'is-active' : ''}`}
                key={slot}
                aria-current={slot === page ? 'page' : undefined}
                onClick={() => setPage(slot)}
              >
                {slot}
              </button>
            )
          )}
          <button
            className="pager-btn"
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
