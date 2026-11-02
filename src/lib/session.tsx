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
import type { Actor, PermissionGroup, SessionData, Workspace } from './types';

interface SessionValue {
  actor: Actor | null;
  profile: SessionData['profile'];
  workspace: Workspace;
  permissionGroups: PermissionGroup[];
  accounts: SessionData['accounts'];
  identity: string;
  loading: boolean;
  error: string | null;
  can: (permission: string) => boolean;
  switchTo: (name: string) => void;
  switchWorkspace: (teamId: number) => Promise<void>;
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
    const emptyWorkspace: Workspace = { current: null, teams: [] };
    return {
      actor: session?.actor || null,
      profile: session?.profile || null,
      workspace: session?.workspace || emptyWorkspace,
      permissionGroups: session?.permissionGroups || [],
      accounts: session?.accounts || [],
      identity,
      loading,
      error,
      can: (permission: string) => permissions.has(permission),
      switchTo: (name: string) => setIdentity(name),
      switchWorkspace: async (teamId: number) => {
        const result = await api.switchWorkspace(teamId);
        setSession((prev) => (prev ? { ...prev, workspace: result.workspace } : prev));
      },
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
