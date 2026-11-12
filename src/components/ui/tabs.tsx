import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';

const Tabs = TabsPrimitive.Root;

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        'flex items-center gap-[24px] overflow-x-auto border-b border-[var(--line-strong)]',
        '[scrollbar-width:none] max-[760px]:gap-[18px]',
        className
      )}
      {...props}
    />
  );
}

/**
 * 单个页签：视觉逐项对齐旧 .tabs button（12.5px/500、12/13px 内距、2px 主色下划线），
 * 状态由 Radix 的 data-state=active 驱动。
 */
function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        'group relative inline-flex shrink-0 cursor-pointer items-center gap-[5px] whitespace-nowrap',
        'border-0 bg-transparent px-px pt-[12px] pb-[13px]',
        'text-[12.5px] font-[weight:500] text-[color:var(--ink-600)] max-[760px]:text-[12px]',
        'transition-[color] duration-[160ms] ease-[ease] hover:text-[color:var(--ink-800)]',
        'data-[state=active]:font-[weight:600] data-[state=active]:text-[color:var(--ink-950)]',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-500)]',
        "after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-t-[2px] after:bg-transparent after:transition-[background] after:duration-[160ms] after:content-['']",
        'data-[state=active]:after:bg-[var(--accent-600)]',
        className
      )}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger };
