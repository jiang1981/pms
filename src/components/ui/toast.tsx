import * as React from 'react';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { cn } from '@/lib/utils';

const ToastProvider = ToastPrimitive.Provider;

/**
 * 提示栈：定位与旧 .toast-stack 一致（右下 24px、纵向堆叠 10px、最上层 1000），
 * 空区域不吃点击，单条 toast 自己恢复可点击。
 */
function ToastViewport({
  className,
  ...props
}: React.ComponentProps<typeof ToastPrimitive.Viewport>) {
  return (
    <ToastPrimitive.Viewport
      data-slot="toast-viewport"
      className={cn(
        'fixed right-[24px] bottom-[24px] z-[1000] flex flex-col gap-[10px] outline-none',
        'pointer-events-none',
        'max-[640px]:left-[16px] max-[640px]:right-[16px] max-[640px]:bottom-[16px]',
        className
      )}
      {...props}
    />
  );
}

function Toast({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Root>) {
  return (
    <ToastPrimitive.Root
      data-slot="toast"
      className={cn(
        'pointer-events-auto flex min-w-[240px] max-w-[360px] items-center gap-[10px]',
        'rounded-[12px] border border-[var(--line)] bg-white p-[12px] pl-[15px]',
        'text-[13px] font-[weight:500] text-[color:var(--ink-900)] shadow-[0_14px_40px_rgba(18,38,30,0.16)]',
        'data-[state=open]:animate-[toast-in_0.25s_ease]',
        'data-[swipe=move]:translate-x-[var(--radix-toast-swipe-move-x)] data-[swipe=move]:transition-none',
        'data-[swipe=cancel]:translate-x-0 data-[swipe=cancel]:transition-[transform_200ms_ease]',
        'data-[swipe=end]:translate-x-[var(--radix-toast-swipe-end-x)]',
        'max-[640px]:max-w-none',
        className
      )}
      {...props}
    />
  );
}

function ToastTitle({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Title>) {
  return (
    <ToastPrimitive.Title
      data-slot="toast-title"
      className={cn('min-w-0 flex-1', className)}
      {...props}
    />
  );
}

function ToastClose({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Close>) {
  return (
    <ToastPrimitive.Close
      data-slot="toast-close"
      className={cn(
        'ml-auto inline-flex shrink-0 items-center justify-center rounded-[5px] p-[3px]',
        'text-[color:var(--ink-400)] transition-[background,color] duration-150 ease-[ease]',
        'hover:bg-[var(--surface-muted)] hover:text-[color:var(--ink-700)]',
        className
      )}
      {...props}
    />
  );
}

export { ToastProvider, ToastViewport, Toast, ToastTitle, ToastClose };
