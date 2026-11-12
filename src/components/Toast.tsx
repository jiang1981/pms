import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Toast, ToastClose, ToastProvider as ToastRootProvider, ToastTitle, ToastViewport } from './ui/toast';

type ToastType = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
}

interface ToastContextValue {
  toast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const ICONS = { success: CheckCircle2, error: AlertCircle, info: Info } as const;

/** 图标颜色逐项沿用旧 .toast-success/-error/-info > svg */
const ICON_TONE: Record<ToastType, string> = {
  success: 'text-[var(--accent-600)]',
  error: 'text-[var(--danger-600)]',
  info: 'text-[var(--info-600)]'
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const toast = useCallback((message: string, type: ToastType = 'success') => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, message, type }]);
  }, []);

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const value = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      <ToastRootProvider duration={3600} swipeDirection="right">
        {children}
        {items.map((item) => {
          const Icon = ICONS[item.type];
          return (
            <Toast
              key={item.id}
              open
              onOpenChange={(next) => {
                if (!next) dismiss(item.id);
              }}
            >
              <Icon size={17} className={cn('shrink-0', ICON_TONE[item.type])} />
              <ToastTitle>{item.message}</ToastTitle>
              <ToastClose aria-label="关闭提示">
                <X size={14} />
              </ToastClose>
            </Toast>
          );
        })}
        <ToastViewport aria-live="polite" />
      </ToastRootProvider>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used within ToastProvider');
  return context;
}
