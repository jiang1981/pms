/**
 * 当前登录用户姓名缓存。
 * P0a 起身份只来自服务端会话，这里不再保存/读取 localStorage，
 * 由 SessionProvider 在会话加载后写入，供表单默认值与「我」的判定使用。
 */
const STORAGE_KEY = 'pms.identity';

type Listener = () => void;

const listeners = new Set<Listener>();

let identity = '';

try {
  // 旧的演示身份切换缓存必须清空，避免残留身份被误当成登录用户
  localStorage.removeItem(STORAGE_KEY);
} catch {
  /* localStorage 不可用时忽略 */
}

export function getIdentity(): string {
  return identity;
}

export function setIdentity(name: string): void {
  if (identity === name) return;
  identity = name;
  listeners.forEach((listener) => listener());
}

export function subscribeIdentity(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
