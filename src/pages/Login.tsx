import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { KeyRound, Loader2, LockKeyhole, ShieldCheck, UserRound } from 'lucide-react';
import { ApiError } from '../lib/api';
import { useSession } from '../lib/session';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Checkbox } from '../components/ui/checkbox';

/** next 只接受站内绝对路径，避免登录后被带去外部地址 */
function safeNext(search: string): string {
  const next = new URLSearchParams(search).get('next') || '';
  if (!next.startsWith('/') || next.startsWith('//')) return '/';
  return next;
}

function BrandMark() {
  return (
    <span
      className="relative inline-flex h-11 w-11 items-center justify-center overflow-hidden rounded-[13px] bg-[linear-gradient(145deg,var(--accent-100),var(--accent-200))] shadow-[0_9px_24px_rgba(23,62,49,0.2)]"
      aria-hidden="true"
    >
      <span className="absolute h-7 w-7 rotate-[26deg] scale-x-[0.55] rounded-full border border-solid border-[var(--accent-900)]" />
      <span className="absolute h-7 w-7 rotate-[-32deg] scale-x-[0.55] rounded-full border border-solid border-[var(--accent-900)]" />
      <span className="h-[8px] w-[8px] rounded-full bg-[var(--accent-900)] shadow-[0_0_0_3px_rgba(23,62,49,0.12)]" />
    </span>
  );
}

export default function Login() {
  const { login, status } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const next = safeNext(location.search);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [lockedSeconds, setLockedSeconds] = useState(0);

  useEffect(() => {
    if (lockedSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setLockedSeconds((current) => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockedSeconds]);

  useEffect(() => {
    document.title = '登录 · Insight 项目管理平台';
    return () => {
      document.title = 'Insight 项目管理平台';
    };
  }, []);

  if (status === 'loading') {
    return (
      <div className="grid min-h-screen place-items-center bg-[var(--page-surface)] text-[color:var(--ink-500)]">
        <span className="inline-flex items-center gap-2 text-[13px]">
          <Loader2 size={16} className="animate-spin" /> 正在校验登录状态…
        </span>
      </div>
    );
  }

  if (status === 'authenticated') {
    return <Navigate to={next} replace />;
  }

  const describeError = (requestError: unknown): string => {
    const apiError = requestError as ApiError;
    if (!apiError || typeof apiError.message !== 'string') return '登录失败，请稍后重试';
    if (apiError.code === 'ACCOUNT_LOCKED') {
      const seconds = apiError.retryAfter ?? Number(apiError.details && (apiError.details as { retryAfter?: number }).retryAfter);
      return Number.isFinite(seconds) && seconds
        ? `账号已锁定，请 ${Math.ceil(Number(seconds) / 60)} 分钟后重试`
        : '账号已锁定，请稍后重试';
    }
    if (apiError.code === 'TOO_MANY_ATTEMPTS') return '尝试次数过多，请约 15 分钟后再试';
    // 停用账号同样返回 INVALID_CREDENTIALS（防枚举），不单独提示，统一走服务端文案
    return apiError.message;
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError('');
    setLockedSeconds(0);
    try {
      const user = await login({ username: username.trim(), password, remember });
      navigate(user.mustChangePassword ? '/change-password' : next, { replace: true });
    } catch (requestError) {
      const apiError = requestError as ApiError;
      setError(describeError(requestError));
      if (apiError?.code === 'ACCOUNT_LOCKED' || apiError?.code === 'TOO_MANY_ATTEMPTS') {
        const seconds =
          apiError.retryAfter ??
          Number(apiError.details && (apiError.details as { retryAfter?: number }).retryAfter) ??
          (apiError.code === 'TOO_MANY_ATTEMPTS' ? 15 * 60 : 0);
        if (Number.isFinite(seconds) && seconds > 0) setLockedSeconds(Number(seconds));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative grid min-h-screen place-items-center bg-[var(--page-surface)] px-5 py-12">
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -left-24 top-[-120px] h-[420px] w-[420px] rounded-full bg-[var(--page-grad-cool)] blur-3xl" />
        <div className="absolute -right-28 bottom-[-140px] h-[460px] w-[460px] rounded-full bg-[var(--page-grad-warm)] blur-3xl" />
      </div>

      <div className="relative w-full max-w-[430px]">
        <div className="mb-7 flex items-center gap-3">
          <BrandMark />
          <div className="flex flex-col leading-none">
            <strong className="text-[20px] font-bold tracking-[0.08em] text-[color:var(--accent-900)]">Insight</strong>
            <span className="mt-1 text-[11px] font-semibold tracking-[0.22em] text-[color:var(--ink-500)]">
              项目管理平台
            </span>
          </div>
        </div>

        <div className="rounded-[18px] border border-solid border-[var(--line)] bg-[var(--surface)] p-8 shadow-[var(--shadow-lift)]">
          <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em] text-[color:var(--ink-900)]">登录工作空间</h1>
          <p className="mt-1.5 mb-6 text-[12.5px] leading-relaxed text-[color:var(--ink-500)]">
            使用系统管理员下发的账号登录；首次登录需要修改初始密码。
          </p>

          <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold tracking-[0.02em] text-[color:var(--ink-700)]">登录账号</span>
              <span className="relative block">
                <UserRound
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[color:var(--ink-400)]"
                />
                <Input
                  className="pl-9!"
                  autoComplete="username"
                  autoFocus
                  placeholder="姓名拼音或工号"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'login-error' : undefined}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold tracking-[0.02em] text-[color:var(--ink-700)]">密码</span>
              <span className="relative block">
                <LockKeyhole
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[color:var(--ink-400)]"
                />
                <Input
                  className="pl-9!"
                  type="password"
                  autoComplete="current-password"
                  placeholder="请输入密码"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'login-error' : undefined}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </span>
            </label>

            <label className="flex items-center gap-2 text-[12px] text-[color:var(--ink-700)]">
              <Checkbox checked={remember} onCheckedChange={(value) => setRemember(value === true)} />
              7 天内免登录（公共电脑请勿勾选）
            </label>

            {error && (
              <p
                id="login-error"
                className="m-0 rounded-[9px] border border-solid border-[var(--danger-100)] bg-[var(--danger-50)] px-3 py-2 text-[12px] leading-relaxed text-[color:var(--danger-text-on-tint)]"
                role="alert"
              >
                {error}
                {lockedSeconds > 0 ? `（剩余 ${Math.ceil(lockedSeconds / 60)} 分钟可重试）` : ''}
              </p>
            )}

            <Button
              className="mt-1 w-full"
              variant="primary"
              type="submit"
              disabled={submitting || lockedSeconds > 0}
            >
              {submitting ? (
                <>
                  <Loader2 size={16} className="animate-spin" /> 正在登录…
                </>
              ) : (
                <>
                  <KeyRound size={16} /> {lockedSeconds > 0 ? `请等待 ${Math.ceil(lockedSeconds / 60)} 分钟` : '登录'}
                </>
              )}
            </Button>
          </form>

          <div className="mt-6 flex flex-col gap-2 rounded-[10px] bg-[var(--accent-50)] px-3 py-2.5 text-[11.5px] leading-relaxed text-[color:var(--ink-600)]">
            <span className="flex items-start gap-2">
              <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[color:var(--accent-600)]" />
              <span>连续输错 5 次将锁定账号 15 分钟；若忘记密码，请联系系统管理员重置。</span>
            </span>
            <details className="pl-[23px]">
              <summary className="cursor-pointer text-[color:var(--accent-700)]">如何找回账号或密码？</summary>
              <ol className="mb-0 mt-1 list-decimal pl-4">
                <li>联系本部门负责人或系统管理员，说明姓名与工号。</li>
                <li>管理员在「系统设置 · 用户管理」中重置密码，会得到一次性临时密码。</li>
                <li>用临时密码登录后，系统会强制要求设置新密码。</li>
              </ol>
            </details>
          </div>
        </div>

        <p className="mt-5 text-center text-[11.5px] text-[color:var(--ink-500)]">
          Insight 项目管理平台 · 内部系统，请勿共享账号
        </p>
      </div>
    </div>
  );
}
