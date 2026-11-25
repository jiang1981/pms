import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * 列表表头的排序按钮：未激活时箭头淡显，激活后按升降序翻转。
 * 只负责触发排序，aria-sort 由表头单元格根据当前状态声明。
 */
export function SortButton({
  label,
  active,
  dir,
  onClick,
  className
}: {
  label: string;
  active: boolean;
  dir: 'asc' | 'desc';
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left',
        'text-[length:var(--text-meta)] font-semibold tracking-[0.05em] text-[var(--ink-600)] hover:text-[var(--ink-800)]',
        className
      )}
      onClick={onClick}
      aria-label={`按${label}排序`}
    >
      {label}
      <ChevronDown size={11} className={active ? (dir === 'asc' ? 'rotate-180' : '') : 'opacity-35'} />
    </button>
  );
}
