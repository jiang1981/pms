import { useMemo, useState } from 'react';

export type SortDir = 'asc' | 'desc';

export interface SortState<K extends string> {
  key: K | null;
  dir: SortDir;
}

/**
 * 列表前端排序：key 为 null 时保持接口返回的原始顺序，
 * 点击同一列在升序 / 降序之间切换，换列时默认降序（大值 / 新时间在前）。
 * comparators 由调用方在模块级定义（引用稳定），这里只在排序条件或数据变化时重算。
 */
export function useSort<T, K extends string>(
  items: T[],
  comparators: Record<K, (a: T, b: T) => number>,
  initial: SortState<K> = { key: null, dir: 'desc' }
) {
  const [sort, setSort] = useState<SortState<K>>(initial);

  const sorted = useMemo(() => {
    if (!sort.key) return items;
    const compare = comparators[sort.key];
    const factor = sort.dir === 'asc' ? 1 : -1;
    return [...items].sort((a, b) => compare(a, b) * factor);
  }, [items, sort, comparators]);

  const toggle = (key: K) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' }));

  return { sorted, sort, toggle };
}
