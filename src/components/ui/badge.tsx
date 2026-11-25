import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

/**
 * 徽标：exact 复刻旧 `.badge` / `.badge-*` 的尺寸与配色，
 * 仅把选择器换成 Tailwind 工具类 + tone 变体。
 * 保留 `badge` 类名作为页面级覆盖（如 `.flow-header-badge-row .badge`）的样式锚点。
 */
const badgeVariants = cva(
  'inline-flex items-center gap-[5px] h-[23px] rounded-[6px] px-[8px] border text-[length:var(--text-meta)] font-[weight:600] leading-none whitespace-nowrap',
  {
    variants: {
      tone: {
        success:
          'text-[color:var(--accent-700)] bg-[var(--accent-50)] border-[var(--accent-100)]',
        warning:
          'text-[color:var(--warning-700)] bg-[var(--warning-50)] border-[var(--warning-100)]',
        danger:
          'text-[color:var(--danger-700)] bg-[var(--danger-50)] border-[var(--danger-100)]',
        info: 'text-[color:var(--info-700)] bg-[var(--info-50)] border-[var(--info-100)]',
        neutral: 'text-[color:var(--ink-600)] bg-[var(--surface-soft)] border-[var(--line)]'
      }
    },
    defaultVariants: {
      tone: 'neutral'
    }
  }
);

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  /** 前置语义圆点，颜色跟随 currentColor */
  dot?: boolean;
}

const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ tone, dot = false, className, children, ...props }, ref) => (
    <span ref={ref} className={cn('badge', badgeVariants({ tone }), className)} {...props}>
      {dot && (
        <span className="badge-dot h-[5px] w-[5px] shrink-0 rounded-full bg-current opacity-80" />
      )}
      {children}
    </span>
  )
);
Badge.displayName = 'Badge';

export { Badge, badgeVariants };
