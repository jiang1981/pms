import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { KeyRound, Loader2, LockKeyhole, ShieldCheck, UserRound } from 'lucide-react';
import { ApiError } from '../lib/api';
import { useSession } from '../lib/session';

/** next 只接受站内绝对路径，避免登录后被带去外部地址 */
function safeNext(search: string): string {
  const next = new URLSearchParams(search).get('next') || '';
  if (!next.startsWith('/') || next.startsWith('//')) return '/';
  return next;
}

function BrandMark() {
  return (
    <span
      className="relative inline-flex h-11 w-11 items-center justify-center overflow-hidden rounded-[13px] bg-[linear-gradient(145deg,#e8eee4,#bdd8c9)] shadow-[0_9px_24px_rgba(23,62,49,0.2)]"
      aria-hidden="true"
    >
      <span className="absolute h-7 w-7 rotate-[26deg] scale-x-[0.55] rounded-full border border-solid border-[#315d4e]" />
      <span className="absolute h-7 w-7 rotate-[-32deg] scale-x-[0.55] rounded-full border border-solid border-[#315d4e]" />
      <span className="h-[8px] w-[8px] rounded-full bg-[#173e31] shadow-[0_0_0_3px_rgba(23,62,49,0.12)]" />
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

  useEffect(() => {
    document.title = '登录 · Insight 项目管理平台';
    return () => {
      document.title = 'Insight 项目管理平台';
    };
  }, []);

  if (status === 'loading') {
    return (
      <div className="grid min-h-screen place-items-center bg-[var(--page-surface)] text-[#56665e]">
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
    if (apiError.code === 'ACCOUNT_DISABLED') return '账号已停用，请联系系统管理员';
    return apiError.message;
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const user = await login({ username: username.trim(), password, remember });
      navigate(user.mustChangePassword ? '/change-password' : next, { replace: true });
    } catch (requestError) {
      setError(describeError(requestError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative grid min-h-screen place-items-center bg-[var(--page-surface)] px-5 py-12">
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -left-24 top-[-120px] h-[420px] w-[420px] rounded-full bg-[rgba(196,223,210,0.55)] blur-3xl" />
        <div className="absolute -right-28 bottom-[-140px] h-[460px] w-[460px] rounded-full bg-[rgba(246,238,220,0.7)] blur-3xl" />
      </div>

      <div className="relative w-full max-w-[430px]">
        <div className="mb-7 flex items-center gap-3">
          <BrandMark />
          <div className="flex flex-col leading-none">
            <strong className="text-[20px] font-bold tracking-[0.08em] text-[#173e31]">Insight</strong>
            <span className="mt-1 text-[11px] font-semibold tracking-[0.22em] text-[#6b8378]">项目管理平台</span>
          </div>
        </div>

        <div className="rounded-[18px] border border-solid border-[var(--line)] bg-white p-8 shadow-[0_18px_48px_rgba(26,43,34,0.1)]">
          <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em] text-[#19261f]">登录工作空间</h1>
          <p className="mt-1.5 mb-6 text-[12.5px] leading-relaxed text-[#56665e]">
            使用系统管理员下发的账号登录；首次登录需要修改初始密码。
          </p>

          <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold tracking-[0.02em] text-[#415148]">登录账号</span>
              <span className="relative block">
                <UserRound
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7c8f86]"
                />
                <input
                  className="input w-full pl-9!"
                  autoComplete="username"
                  autoFocus
                  placeholder="姓名拼音或工号"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold tracking-[0.02em] text-[#415148]">密码</span>
              <span className="relative block">
                <LockKeyhole
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7c8f86]"
                />
                <input
                  className="input w-full pl-9!"
                  type="password"
                  autoComplete="current-password"
                  placeholder="请输入密码"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </span>
            </label>

            <label className="flex items-center gap-2 text-[12px] text-[#415148]">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-[#276f58]"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
              />
              7 天内免登录（公共电脑请勿勾选）
            </label>

            {error && (
              <p
                className="m-0 rounded-[9px] border border-solid border-[#f0d2cd] bg-[#fcf3f1] px-3 py-2 text-[12px] leading-relaxed text-[#a6423c]"
                role="alert"
              >
                {error}
              </p>
            )}

            <button className="btn btn-primary btn-lg btn-block mt-1" type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 size={16} className="animate-spin" /> 正在登录…
                </>
              ) : (
                <>
                  <KeyRound size={16} /> 登录
                </>
              )}
            </button>
          </form>

          <div className="mt-6 flex items-start gap-2 rounded-[10px] bg-[#f6f9f6] px-3 py-2.5 text-[11.5px] leading-relaxed text-[#56665e]">
            <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[#276f58]" />
            <span>连续输错 5 次将锁定账号 15 分钟；若忘记密码，请联系系统管理员重置。</span>
          </div>
        </div>

        <p className="mt-5 text-center text-[11.5px] text-[#6b8378]">
          Insight 项目管理平台 · 内部系统，请勿共享账号
        </p>
      </div>
    </div>
  );
}
