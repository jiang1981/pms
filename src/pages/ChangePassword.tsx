import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, Loader2, LockKeyhole, ShieldCheck } from 'lucide-react';
import { ApiError } from '../lib/api';
import { useSession } from '../lib/session';

export default function ChangePassword() {
  const { user, changePassword, logout } = useSession();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const forced = Boolean(user?.mustChangePassword);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await changePassword({ currentPassword, newPassword });
      navigate('/', { replace: true });
    } catch (requestError) {
      const apiError = requestError as ApiError;
      if (apiError?.code === 'INVALID_CREDENTIALS') setError('当前密码不正确');
      else if (apiError?.code === 'PASSWORD_POLICY_VIOLATION') setError(apiError.message);
      else setError(apiError?.message || '修改失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="relative grid min-h-screen place-items-center bg-[var(--page-surface)] px-5 py-12">
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -left-24 top-[-120px] h-[420px] w-[420px] rounded-full bg-[rgba(196,223,210,0.55)] blur-3xl" />
        <div className="absolute -right-28 bottom-[-140px] h-[460px] w-[460px] rounded-full bg-[rgba(246,238,220,0.7)] blur-3xl" />
      </div>

      <div className="relative w-full max-w-[460px]">
        <div className="rounded-[18px] border border-solid border-[var(--line)] bg-white p-8 shadow-[0_18px_48px_rgba(26,43,34,0.1)]">
          <div className="mb-5 flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-[12px] bg-[#e5f0e9] text-[#1d5a46]">
              <KeyRound size={19} />
            </span>
            <div>
              <h1 className="m-0 text-[20px] font-bold text-[#19261f]">
                {forced ? '首次登录，请修改密码' : '修改登录密码'}
              </h1>
              <p className="mt-0.5 text-[12px] text-[#56665e]">
                {user ? `${user.name}（${user.username}）· ${user.roleLabel}` : '当前登录账号'}
              </p>
            </div>
          </div>

          {forced && (
            <p className="mb-5 rounded-[10px] border border-solid border-[#f3e3c8] bg-[#fcf6ec] px-3 py-2.5 text-[12px] leading-relaxed text-[#8f6d2c]">
              初始密码由系统生成，为保障账号安全，改密前无法访问其他页面与接口。
            </p>
          )}

          <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-[#415148]">当前密码</span>
              <span className="relative block">
                <LockKeyhole size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7c8f86]" />
                <input
                  className="input w-full pl-9!"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-[#415148]">新密码</span>
              <input
                className="input w-full"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
              />
              <span className="text-[11px] leading-relaxed text-[#6b8378]">
                10–72 位，必须同时包含字母与数字，不能与登录名相同。
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-[#415148]">确认新密码</span>
              <input
                className="input w-full"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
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
                  <Loader2 size={16} className="animate-spin" /> 正在保存…
                </>
              ) : (
                '保存新密码'
              )}
            </button>
          </form>

          <div className="mt-5 flex items-center justify-between gap-3 text-[11.5px]">
            {forced ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 border-none bg-transparent p-0 text-[#56665e] underline-offset-2 hover:underline"
                onClick={handleLogout}
              >
                <ArrowLeft size={13} /> 退出登录
              </button>
            ) : (
              <button
                type="button"
                className="inline-flex items-center gap-1 border-none bg-transparent p-0 text-[#56665e] underline-offset-2 hover:underline"
                onClick={() => navigate(-1)}
              >
                <ArrowLeft size={13} /> 返回
              </button>
            )}
            <span className="inline-flex items-center gap-1 text-[#6b8378]">
              <ShieldCheck size={13} /> 修改成功后其他设备会自动退出
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
