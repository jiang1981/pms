import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../components/ui';

/**
 * B4：统一未保存拦截。
 * - 页面级：脏态时拦截侧栏/站内链接点击、浏览器后退/前进与关闭/刷新，确认后再导航。
 * - 弹窗级：脏态时点遮罩/Esc/关闭先确认。
 *
 * 说明：应用使用 BrowserRouter（非 data router），react-router 的 useBlocker 在该模式下会抛错；
 * 这里用等价实现满足同一行为——脏态 popstate 时立即 pushState 回原位并弹确认，
 * 保存成功后由调用方刷新数据使 dirty 归零。
 */
export function useUnsavedGuard(dirty: boolean, description = '当前页面有未保存的修改，离开会丢失。') {
  const navigate = useNavigate();
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const currentUrl = `${location.pathname}${location.search}${location.hash}`;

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
    // 浏览器前进/后退：地址已经变化，先恢复到原地址，再让用户确认目标
    const onPopState = () => {
      const intended = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (intended === currentUrl) return;
      window.history.pushState(null, '', currentUrl);
      setPendingHref(intended);
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('popstate', onPopState);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('popstate', onPopState);
    };
  }, [dirty, currentUrl]);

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
