import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react';
import { api } from './api';
import { setAccountRoles } from './constants';
import { getIdentity, setIdentity, subscribeIdentity } from './identity';
import type { Actor, FocusMeta, PermissionGroup, SessionData } from './types';

interface SessionValue {
  actor: Actor | null;
  profile: SessionData['profile'];
  focusMeta: FocusMeta | null;
  permissionGroups: PermissionGroup[];
  accounts: SessionData['accounts'];
  identity: string;
  loading: boolean;
  error: string | null;
  can: (permission: string) => boolean;
  switchTo: (name: string) => void;
  refresh: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionData | null>(null);
  const [identity, setIdentityState] = useState(getIdentity());
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      subscribeIdentity(() => {
        setIdentityState(getIdentity());
      }),
    []
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getSession()
      .then((data) => {
        if (!active) return;
        setAccountRoles(data.accounts);
        setSession(data);
        setError(null);
      })
      .catch((requestError: Error) => {
        if (active) setError(requestError.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [identity, version]);

  const value = useMemo<SessionValue>(() => {
    const permissions = new Set(session?.actor.permissions || []);
    return {
      actor: session?.actor || null,
      profile: session?.profile || null,
      focusMeta: session?.focusMeta || null,
      permissionGroups: session?.permissionGroups || [],
      accounts: session?.accounts || [],
      identity,
      loading,
      error,
      can: (permission: string) => permissions.has(permission),
      switchTo: (name: string) => setIdentity(name),
      refresh: () => setVersion((current) => current + 1)
    };
  }, [session, identity, loading, error]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const context = useContext(SessionContext);
  if (!context) throw new Error('useSession 必须在 SessionProvider 内使用');
  return context;
}
