import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

/**
 * 遮罩同时承担居中容器：面板作为遮罩的子元素，沿用旧 .modal-overlay 的 flex 居中，
 * 这样 max-height / 内部滚动 / 移动端贴底都保持原样，不需要额外定位层。
 * 需要 forwardRef：DialogPortal 会通过 Slot 给直接子元素注入 ref。
 */
const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="dialog-overlay"
    className={cn(
      'fixed inset-0 z-[300] flex items-center justify-center overflow-y-auto',
      'bg-[rgba(9,22,16,0.52)] backdrop-blur-[5px]',
      'p-[24px] [@media(max-width:600px)]:items-end [@media(max-width:600px)]:p-[12px]',
      'data-[state=open]:animate-[overlay-in_0.2s_ease]',
      className
    )}
    {...props}
  />
));
DialogOverlay.displayName = 'DialogOverlay';

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, children, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay>
      <DialogPrimitive.Content
        ref={ref}
        data-slot="dialog-content"
        className={cn(
          // 面板直接挂在遮罩内（也不是独立 fixed 层），Chrome 不会把它并入遮罩的 backdrop 模糊，
          // 因此不再需要旧实现里的 z-index 补丁。
          'flex w-full max-h-[calc(100vh-48px)] flex-col overflow-hidden outline-none',
          'rounded-[18px] bg-[var(--surface)] shadow-[0_30px_80px_rgba(7,20,14,0.28)]',
          'data-[state=open]:animate-[modal-in_0.25s_cubic-bezier(0.22,1,0.36,1)]',
          '[@media(max-width:600px)]:max-h-[calc(100vh-24px)] [@media(max-width:600px)]:rounded-[16px]',
          className
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </DialogOverlay>
  </DialogPortal>
));
DialogContent.displayName = 'DialogContent';

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        'flex items-start justify-between gap-[20px] border-b border-[var(--line)]',
        'px-[24px] pt-[22px] pb-[18px]',
        '[@media(max-width:600px)]:px-[17px] [@media(max-width:600px)]:pt-[18px] [@media(max-width:600px)]:pb-[15px]',
        className
      )}
      {...props}
    />
  );
}

function DialogBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-body"
      className={cn('overflow-y-auto px-[24px] py-[22px]', '[@media(max-width:600px)]:p-[17px]', className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'flex justify-end gap-[9px] border-t border-[var(--line)] bg-[var(--surface-soft)] px-[24px] py-[15px]',
        '[@media(max-width:600px)]:px-[17px] [@media(max-width:600px)]:py-[13px]',
        className
      )}
      {...props}
    />
  );
}

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    data-slot="dialog-title"
    className={cn(
      'text-[color:var(--ink-950)] font-[family-name:var(--font-display)] text-[18px] font-[weight:650] tracking-[-0.02em]',
      className
    )}
    {...props}
  />
));
DialogTitle.displayName = 'DialogTitle';

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    data-slot="dialog-description"
    className={cn('mt-[5px] text-[color:var(--ink-500)] text-[11.5px] leading-[1.6]', className)}
    {...props}
  />
));
DialogDescription.displayName = 'DialogDescription';

/** 右上角关闭：沿用旧 .icon-button 的观感（34×34 / 8px 圆角 / 透明底） */
const DialogCloseButton = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Close>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Close>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Close
    ref={ref}
    data-slot="dialog-close"
    aria-label="关闭"
    className={cn(
      'inline-flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[8px]',
      'border border-transparent bg-transparent text-[color:var(--ink-500)]',
      'transition-[background,color,border-color] duration-[160ms] ease-[ease]',
      'hover:bg-[var(--surface-muted)] hover:text-[color:var(--ink-900)]',
      className
    )}
    {...props}
  >
    <X size={18} />
  </DialogPrimitive.Close>
));
DialogCloseButton.displayName = 'DialogCloseButton';

export {
  Dialog,
  DialogTrigger,
  DialogPortal,
  DialogClose,
  DialogOverlay,
  DialogContent,
  DialogHeader,
  DialogBody,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogCloseButton
};
