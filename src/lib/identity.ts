const STORAGE_KEY = 'pms.identity';

type Listener = () => void;

const listeners = new Set<Listener>();

function readStored(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

let identity = readStored();

export function getIdentity(): string {
  return identity;
}

export function setIdentity(name: string): void {
  if (identity === name) return;
  identity = name;
  try {
    if (name) localStorage.setItem(STORAGE_KEY, name);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* localStorage 不可用时仅保留内存身份 */
  }
  listeners.forEach((listener) => listener());
}

export function subscribeIdentity(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
