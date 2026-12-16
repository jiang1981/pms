import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * P2b/P2c 评审 B1：统一抽屉
 * - portal 到 body，避免 .page 的 transform 残留成为 fixed 包含块；
 * - z-index 70 高于 sticky 顶栏（50）；
 * - Esc 关闭、打开时焦点移入、Tab 焦点陷阱、body 滚动锁；
 * - 遮罩点击关闭，脏态由调用方通过 onBeforeClose 拦截。
 */
export default function Drawer({
  open,
  onClose,
  onBeforeClose,
  labelledBy,
  title,
  width = 560,
  children,
  footer
}: {
  open: boolean;
  onClose: () => void;
  onBeforeClose?: () => boolean;
  labelledBy?: string;
  title?: string;
  width?: 480 | 560;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const requestClose = () => {
      if (onBeforeClose && !onBeforeClose()) return;
      onClose();
    };
    const focusables = () =>
      Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) || []
      ).filter((node) => node.offsetParent !== null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        requestClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusables();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    const timer = window.setTimeout(() => {
      const target = panelRef.current?.querySelector<HTMLElement>('[data-autofocus]') || focusables()[0];
      target?.focus();
    }, 0);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener('keydown', onKeyDown, true);
      window.clearTimeout(timer);
    };
  }, [open, onBeforeClose, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="drawer-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (onBeforeClose && !onBeforeClose()) return;
        onClose();
      }}
    >
      <aside
        ref={panelRef}
        className="drawer-panel"
        style={{ width: `${width}px` }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        aria-labelledby={labelledBy}
      >
        {children}
        {footer ? <footer className="drawer-footer">{footer}</footer> : null}
      </aside>
    </div>,
    document.body
  );
}
