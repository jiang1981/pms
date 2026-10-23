import { useEffect, useSyncExternalStore } from 'react';
import { api } from './api';
import { getIdentity } from './identity';
import type { SessionInbox } from './types';

let snapshot: SessionInbox | null = null;
const listeners = new Set<() => void>();
const pendingIdentities = new Set<string>();

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getInboxSnapshot() {
  return snapshot;
}

export async function refreshInbox(identity = getIdentity()) {
  if (pendingIdentities.has(identity)) return;
  pendingIdentities.add(identity);
  try {
    const data = await api.getSessionInbox();
    snapshot = data;
  } catch {
    snapshot = null;
  } finally {
    pendingIdentities.delete(identity);
    emit();
  }
}

export function clearInbox() {
  snapshot = null;
  emit();
}

export function useInbox(identity: string) {
  const value = useSyncExternalStore(subscribe, getInboxSnapshot, () => null);

  useEffect(() => {
    clearInbox();
    refreshInbox(identity);
  }, [identity]);

  return value;
}
