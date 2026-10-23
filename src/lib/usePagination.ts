import { useEffect, useMemo, useState } from 'react';

export interface Pagination<T> {
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
  from: number;
  to: number;
  items: T[];
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
}

/** 列表前端分页：resetKey 变化（筛选、搜索、切换分组）时回到第一页。 */
export function usePagination<T>(
  items: T[],
  defaultPageSize: number,
  resetKey: string
): Pagination<T> {
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const [page, setPage] = useState(1);
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  const start = (page - 1) * pageSize;
  return useMemo(
    () => ({
      page,
      pageCount,
      pageSize,
      total,
      from: total ? start + 1 : 0,
      to: Math.min(start + pageSize, total),
      items: items.slice(start, start + pageSize),
      setPage,
      setPageSize
    }),
    [items, page, pageCount, pageSize, total, start]
  );
}
