import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva } from 'class-variance-authority';
import type { VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * 按钮：视觉规格 1:1 对齐 base.css 的 .btn（38px / 15px / 9px / 12px / 600 / 7px gap），
 * 变体名沿用旧语义（primary / secondary / ghost / soft / danger / danger-soft / danger-ghost / dark），
 * 旧页面里的 <button className="btn btn-xxx"> 与 <Link className="btn ..."> 都能平移到 <Button>。
 *
 * 与 shadcn 默认版本的差异（有意保留，避免改变现有观感）：
 * - 不加 focus-visible 描边 + 3px 光环，保持与旧 .btn 一致的浏览器默认焦点表现；
 * - hover 用旧站点的渐变 + 阴影，不换成实色 --primary。
 */
const buttonVariants = cva(
  [
    'inline-flex items-center justify-center gap-[7px]',
    'h-[38px] py-0 px-[15px] rounded-[9px]',
    'border border-transparent bg-transparent text-[12px] font-semibold tracking-[0.005em]',
    'whitespace-nowrap no-underline cursor-pointer',
    'transition-[background,border-color,color,transform,box-shadow] duration-[180ms] ease-[ease]',
    'active:translate-y-px',
    'disabled:opacity-[0.55] disabled:cursor-not-allowed'
  ],
  {
    variants: {
      variant: {
        primary: [
          'text-white',
          'bg-[linear-gradient(180deg,var(--btn-primary-from),var(--accent-700))]',
          'border-[var(--accent-700)]',
          'shadow-[0_5px_12px_rgba(29,90,70,0.2),inset_0_1px_rgba(255,255,255,0.12)]',
          'hover:bg-[linear-gradient(180deg,var(--btn-primary-hover-from),var(--accent-800))]',
          'hover:shadow-[0_8px_18px_rgba(29,90,70,0.24)]'
        ],
        secondary: [
          'text-[color:var(--ink-700)] bg-[var(--surface)]',
          'border-[var(--line-strong)] shadow-[var(--shadow-sm)]',
          'hover:text-[color:var(--ink-900)] hover:border-[var(--btn-secondary-hover-line)] hover:bg-[var(--surface-soft)]'
        ],
        ghost: [
          'text-[color:var(--ink-600)] bg-transparent border-transparent',
          'hover:text-[color:var(--ink-900)] hover:bg-[var(--surface-muted)]'
        ],
        soft: [
          'text-[color:var(--accent-700)] bg-[var(--accent-50)] border-[var(--accent-100)]',
          'hover:bg-[var(--accent-100)]'
        ],
        danger: [
          'text-white bg-[var(--danger-600)] border-[var(--danger-600)]',
          'hover:bg-[var(--danger-700)]'
        ],
        'danger-soft': [
          'text-[color:var(--danger-700)] bg-[var(--danger-50)] border-[var(--danger-100)]'
        ],
        'danger-ghost': [
          'text-[color:var(--danger-700)] bg-[var(--surface)] border-[var(--danger-500)]',
          'hover:bg-[var(--danger-50)] hover:border-[var(--danger-700)]',
          'active:bg-[var(--danger-100)]',
          'focus-visible:outline-none focus-visible:shadow-[0_0_0_3px_rgba(212,98,89,0.22)]'
        ],
        dark: [
          'text-[color:var(--btn-dark-text)] bg-[var(--btn-dark-bg)] border-[var(--btn-dark-bg)]',
          'hover:bg-[var(--btn-dark-bg-hover)]'
        ]
      },
      size: {
        default: '',
        sm: 'h-[31px] px-[11px] rounded-[7px] text-[11px] gap-[5px]',
        lg: 'h-[43px] px-[19px] rounded-[10px] text-[13px]'
      }
    },
    defaultVariants: {
      variant: 'primary',
      size: 'default'
    }
  }
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  /** 渲染为子元素（如 react-router 的 Link），保留按钮的全部类名与语义 */
  asChild?: boolean;
  /** 对应旧 .btn-block：占满容器宽度 */
  block?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild = false, block = false, type, ...props },
  ref
) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      ref={ref}
      data-slot="button"
      data-variant={variant ?? 'primary'}
      data-size={size ?? 'default'}
      type={asChild ? type : type ?? 'button'}
      className={cn(buttonVariants({ variant, size }), block && 'w-full', className)}
      {...props}
    />
  );
});

export { buttonVariants };
