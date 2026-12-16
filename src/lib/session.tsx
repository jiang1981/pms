import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { ApiError, api, clearCsrfToken, setCsrfToken } from './api';
import { setAccountRoles } from './constants';
import { loadMemberDirectory, resetMemberDirectory } from './memberDirectory';
import { setIdentity } from './identity';
import type {
  Actor,
  AuthUser,
  MenuNode,
  PermissionGroup,
  SessionData,
  Workspace
} from './types';

type SessionStatus = 'loading' | 'authenticated' | 'anonymous';

interface SessionValue {
  status: SessionStatus;
  actor: Actor | null;
  user: AuthUser | null;
  profile: SessionData['profile'];
  workspace: Workspace;
  permissionGroups: PermissionGroup[];
  menus: MenuNode[];
  /** P2 分阶段开关：关闭时同步隐藏前端入口 */
  features: Record<string, boolean>;
  /** 当前登录用户姓名；供 useInbox、表单默认值等沿用旧接口的地方使用 */
  identity: string;
  loading: boolean;
  error: string | null;
  can: (permission: string) => boolean;
  login: (input: { username: string; password: string; remember?: boolean }) => Promise<AuthUser>;
  logout: () => Promise<void>;
  changePassword: (input: { currentPassword: string; newPassword: string }) => Promise<void>;
  switchWorkspace: (teamId: number) => Promise<void>;
  refresh: () => void;
  /** B1：软刷新会话与菜单，不进入 loading、不卸载页面，保留筛选/分页/滚动 */
  refreshSoft: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

const emptyWorkspace: Workspace = { current: null, teams: [] };

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionData | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const unauthorizedTimer = useRef<number | null>(null);

  const applySession = useCallback((data: SessionData) => {
    setSession(data);
    setUser(data.user);
    setIdentity(data.user.name);
    setAccountRoles(data.memberRoles || []);
  }, []);

  // F3：成员目录改由服务端提供，替换前端硬编码花名册；加载在 authenticated 之前完成（R-B2）
  const loadMembers = useCallback(async () => {
    await loadMemberDirectory();
  }, []);

  const clear = useCallback(() => {
    setSession(null);
    setUser(null);
    setIdentity('');
    setAccountRoles([]);
    resetMemberDirectory();
    clearCsrfToken();
    setStatus('anonymous');
  }, []);

  useEffect(() => {
    let active = true;
    setStatus((current) => (current === 'anonymous' ? current : 'loading'));
    setError(null);
    (async () => {
      try {
        const me = await api.getMe();
        if (!active) return;
        setUser(me.user);
        setIdentity(me.user.name);
        // 首次登录必须改密：此时后端只放行 me/改密/登出，不再拉业务会话
        if (me.user.mustChangePassword) {
          setSession(null);
          setStatus('authenticated');
          return;
        }
        const data = await api.getSession();
        if (!active) return;
        applySession(data);
        // 业务页挂载前加载成员目录，避免选择器拿到空目录或种子快照
        await loadMembers();
        if (!active) return;
        setStatus('authenticated');
      } catch (requestError) {
        if (!active) return;
        const apiError = requestError as ApiError;
        if (apiError.status === 401) {
          clear();
          return;
        }
        setError(requestError instanceof Error ? requestError.message : '会话加载失败');
        clear();
      }
    })();
    return () => {
      active = false;
    };
  }, [version, applySession, clear, loadMembers]);

  // 任意接口 401：统一清空会话；并发 401 只处理一次
  useEffect(() => {
    const handler = () => {
      if (unauthorizedTimer.current) return;
      unauthorizedTimer.current = window.setTimeout(() => {
        unauthorizedTimer.current = null;
      }, 800);
      clear();
    };
    window.addEventListener('pms:unauthorized', handler);
    return () => {
      window.removeEventListener('pms:unauthorized', handler);
      if (unauthorizedTimer.current) window.clearTimeout(unauthorizedTimer.current);
    };
  }, [clear]);

  const login = useCallback(
    async (input: { username: string; password: string; remember?: boolean }) => {
      const result = await api.login(input);
      setUser(result.user);
      setIdentity(result.user.name);
      if (result.session?.csrfToken) setCsrfToken(result.session.csrfToken);
      // 首登强制改密期间不拉成员目录（该请求会被 403），改密成功后再加载
      if (result.user.mustChangePassword) {
        setSession(null);
        setStatus('authenticated');
        return result.user;
      }
      const data = await api.getSession();
      applySession(data);
      await loadMembers();
      setStatus('authenticated');
      return result.user;
    },
    [applySession, loadMembers]
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      clear();
    }
  }, [clear]);

  const changePassword = useCallback(
    async (input: { currentPassword: string; newPassword: string }) => {
      await api.changePassword(input);
      const data = await api.getSession();
      applySession(data);
      await loadMembers();
      setStatus('authenticated');
    },
    [applySession, loadMembers]
  );

  const refreshSoft = useCallback(async () => {
    try {
      const me = await api.getMe();
      setUser(me.user);
      setIdentity(me.user.name);
      if (me.user.mustChangePassword) return;
      const data = await api.getSession();
      applySession(data);
      await loadMembers();
    } catch (requestError) {
      const apiError = requestError as ApiError;
      if (apiError.status === 401) clear();
    }
  }, [applySession, clear, loadMembers]);

  const value = useMemo<SessionValue>(() => {
    const permissions = new Set(user?.permissions || []);
    return {
      status,
      actor: session?.actor || null,
      user,
      profile: session?.profile || null,
      workspace: session?.workspace || emptyWorkspace,
      permissionGroups: session?.permissionGroups || [],
      menus: session?.menus || [],
      features: session?.features || {},
      identity: user?.name || '',
      loading: status === 'loading',
      error,
      can: (permission: string) => permissions.has(permission),
      login,
      logout,
      changePassword,
      switchWorkspace: async (teamId: number) => {
        const result = await api.switchWorkspace(teamId);
        setSession((prev) => (prev ? { ...prev, workspace: result.workspace } : prev));
      },
      refresh: () => setVersion((current) => current + 1),
      refreshSoft
    };
  }, [session, user, status, error, login, logout, changePassword, refreshSoft]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const context = useContext(SessionContext);
  if (!context) throw new Error('useSession 必须在 SessionProvider 内使用');
  return context;
}
