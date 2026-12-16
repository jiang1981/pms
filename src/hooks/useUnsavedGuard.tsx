import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../components/ui';

/**
 * B4：统一未保存拦截。
 * - 页面级：脏态时拦截侧栏/站内链接点击与关闭/刷新，确认后再导航。
 * - 弹窗级：脏态时点遮罩/Esc/关闭先确认。
 */
export function useUnsavedGuard(dirty: boolean, description = '当前页面有未保存的修改，离开会丢失。') {
  const navigate = useNavigate();
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  useEffect(() => {
    if (!dirty) {
      setPendingHref(null);
      return;
    }
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const anchor = (event.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href') || '';
      if (!href.startsWith('/') || href.startsWith('#')) return;
      if (href === `${location.pathname}${location.search}`) return;
      event.preventDefault();
      event.stopPropagation();
      setPendingHref(href);
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [dirty]);

  const dialog = (
    <ConfirmDialog
      open={Boolean(pendingHref)}
      onClose={() => setPendingHref(null)}
      title="放弃未保存的修改？"
      confirmText="放弃并离开"
      description={description}
      onConfirm={() => {
        const href = pendingHref;
        setPendingHref(null);
        if (href) navigate(href);
      }}
    />
  );

  return { dialog, pendingHref };
}

/** 弹窗内的未保存拦截：返回 requestClose 与确认对话框 */
export function useGuardedClose(dirty: boolean, onClose: () => void, description = '表单还有未保存的修改，关闭会丢失。') {
  const [confirming, setConfirming] = useState(false);
  const requestClose = () => {
    if (dirty) setConfirming(true);
    else onClose();
  };
  const dialog = (
    <ConfirmDialog
      open={confirming}
      onClose={() => setConfirming(false)}
      title="放弃未保存的修改？"
      confirmText="放弃并关闭"
      description={description}
      onConfirm={() => {
        setConfirming(false);
        onClose();
      }}
    />
  );
  return { requestClose, dialog };
}
