import type * as React from 'react';
import type { ReactNode } from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils';
import { Tabs as TabsRoot, TabsList, TabsTrigger } from './ui/tabs';

export interface TabItem<K extends string> {
  key: K;
  label: ReactNode;
  /** 右侧数字徽标；不传则不渲染 */
  count?: number;
  /** 额外标记，例如待处理小圆点 */
  badge?: ReactNode;
}

interface TabsProps<K extends string> {
  items: readonly TabItem<K>[];
  value: K;
  onChange: (key: K) => void;
  /**
   * page：页头下方独立一行；panel：面板内嵌，左右内边距跟 panel-header 对齐；
   * segmented：页头筛选条的分段控件形态（视觉沿用 .segmented-strip，语义仍是 tablist）
   */
  variant?: 'page' | 'panel' | 'segmented';
  ariaLabel?: string;
}

/** 分段控件形态的页签：不再叠加下划线页签的内距，交给 .segmented 提供尺寸 */
function SegmentedTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        'group inline-flex shrink-0 cursor-pointer items-center gap-[6px] whitespace-nowrap border-0 bg-transparent',
        'text-[12.5px] font-[weight:500] text-[color:var(--ink-600)]',
        'transition-[background,color] duration-[160ms] ease-[ease] hover:text-[color:var(--ink-800)]',
        'data-[state=active]:bg-[var(--surface-muted)] data-[state=active]:font-[weight:600] data-[state=active]:text-[color:var(--ink-900)]',
        className
      )}
      {...props}
    />
  );
}

/**
 * 页签：交互层换成 Radix Tabs（方向键 / Home / End / 循环切换与 roving tabindex 由原语负责），
 * 对外签名与旧实现一致，调用点无需改动。
 */
export function Tabs<K extends string>({
  items,
  value,
  onChange,
  variant = 'page',
  ariaLabel
}: TabsProps<K>) {
  const segmented = variant === 'segmented';
  return (
    <TabsRoot value={value} onValueChange={(next) => onChange(next as K)}>
      <div
        className={cn(
          variant === 'panel'
            ? 'px-[22px] max-[760px]:px-[17px]'
            : segmented
              ? 'min-w-0'
              : 'mb-[18px] max-[480px]:mb-[15px]'
        )}
      >
        <TabsList aria-label={ariaLabel} className={segmented ? 'segmented segmented-strip min-w-0 flex-wrap' : undefined}>
          {items.map((item) => {
            const Trigger = segmented ? SegmentedTrigger : TabsTrigger;
            return (
              <Trigger
                key={item.key}
                value={item.key}
                id={`tab-${item.key}`}
                aria-controls={`tabpanel-${item.key}`}
                className={segmented ? 'px-2.5!' : undefined}
              >
                {item.label}
                {item.count !== undefined ? (
                  <span
                    className={cn(
                      'count inline-flex items-center justify-center',
                      segmented
                        ? 'min-w-[19px] rounded-[5px] px-[4px] text-[length:var(--text-meta)] font-[weight:600]'
                        : 'h-[20px] min-w-[20px] rounded-[5px] px-[4px] bg-[var(--surface-muted)] text-[length:var(--text-meta)] font-[weight:600] text-[color:var(--ink-500)] group-data-[state=active]:bg-[var(--accent-50)] group-data-[state=active]:text-[color:var(--accent-600)]'
                    )}
                  >
                    {item.count}
                  </span>
                ) : null}
                {item.badge}
              </Trigger>
            );
          })}
        </TabsList>
      </div>
    </TabsRoot>
  );
}
