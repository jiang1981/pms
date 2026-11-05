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
  const [pageSize, setPageSizeState] = useState(defaultPageSize);
  const [page, setPage] = useState(1);
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  /** 先按当前页数夹取，避免筛选后当前页超界时渲染出空白页再被 effect 纠正 */
  const currentPage = Math.min(page, pageCount);

  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  /** 每页条数默认值变化时同步状态，避免旧页大小（如 4）留在 state 里而选择器显示新值（6） */
  useEffect(() => {
    setPageSizeState(defaultPageSize);
    setPage(1);
  }, [defaultPageSize]);

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  const setPageSize = (size: number) => {
    setPageSizeState(size);
    setPage(1);
  };

  const start = (currentPage - 1) * pageSize;
  return useMemo(
    () => ({
      page: currentPage,
      pageCount,
      pageSize,
      total,
      from: total ? start + 1 : 0,
      to: Math.min(start + pageSize, total),
      items: items.slice(start, start + pageSize),
      setPage,
      setPageSize
    }),
    [items, currentPage, pageCount, pageSize, total, start]
  );
}
