import type { ReactNode } from 'react';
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
  /** page：页头下方独立一行；panel：面板内嵌，左右内边距跟 panel-header 对齐 */
  variant?: 'page' | 'panel';
  ariaLabel?: string;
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
  return (
    <TabsRoot value={value} onValueChange={(next) => onChange(next as K)}>
      <div
        className={cn(
          variant === 'panel'
            ? 'px-[22px] max-[760px]:px-[17px]'
            : 'mb-[18px] max-[480px]:mb-[15px]'
        )}
      >
        <TabsList aria-label={ariaLabel}>
          {items.map((item) => (
            <TabsTrigger key={item.key} value={item.key}>
              {item.label}
              {item.count !== undefined ? (
                <span
                  className={cn(
                    'inline-flex h-[20px] min-w-[20px] items-center justify-center rounded-[5px] px-[4px]',
                    'bg-[var(--surface-muted)] text-[length:var(--text-meta)] font-[weight:600] text-[color:var(--ink-500)]',
                    'group-data-[state=active]:bg-[var(--accent-50)] group-data-[state=active]:text-[color:var(--accent-600)]'
                  )}
                >
                  {item.count}
                </span>
              ) : null}
              {item.badge}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
    </TabsRoot>
  );
}
