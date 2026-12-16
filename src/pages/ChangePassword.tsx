import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, Loader2, LockKeyhole, ShieldCheck } from 'lucide-react';
import { ApiError } from '../lib/api';
import { useSession } from '../lib/session';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';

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
      <div className="relative w-full max-w-[460px]">
        <div className="rounded-[18px] border border-solid border-[var(--line)] bg-[var(--surface)] p-8 shadow-[var(--shadow-lift)]">
          <div className="mb-5 flex items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-[12px] bg-[var(--accent-100)] text-[color:var(--accent-700)]">
              <KeyRound size={19} />
            </span>
            <div>
              <h1 className="m-0 text-[20px] font-bold text-[color:var(--ink-900)]">
                {forced ? '首次登录，请修改密码' : '修改登录密码'}
              </h1>
              <p className="mt-0.5 text-[12px] text-[color:var(--ink-500)]">
                {user ? `${user.name}（${user.username}）· ${user.roleLabel}` : '当前登录账号'}
              </p>
            </div>
          </div>

          {forced && (
            <p className="mb-5 rounded-[10px] border border-solid border-[var(--warning-100)] bg-[var(--warning-50)] px-3 py-2.5 text-[12px] leading-relaxed text-[color:var(--gold-600)]">
              初始密码由系统生成，为保障账号安全，改密前无法访问其他页面与接口。
            </p>
          )}

          <form className="flex flex-col gap-4" onSubmit={handleSubmit} noValidate>
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-[color:var(--ink-700)]">当前密码</span>
              <span className="relative block">
                <LockKeyhole
                  size={16}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[color:var(--ink-400)]"
                />
                <Input
                  className="pl-9!"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-[color:var(--ink-700)]">新密码</span>
              <Input
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
              />
              <span className="text-[11px] leading-relaxed text-[color:var(--ink-500)]">
                10–72 位，必须同时包含字母与数字，不能与登录名相同。
              </span>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-[color:var(--ink-700)]">确认新密码</span>
              <Input
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
              />
            </label>

            {error && (
              <p
                className="m-0 rounded-[9px] border border-solid border-[var(--danger-100)] bg-[var(--danger-50)] px-3 py-2 text-[12px] leading-relaxed text-[color:var(--danger-text-on-tint)]"
                role="alert"
              >
                {error}
              </p>
            )}

            <Button className="mt-1 w-full" variant="primary" type="submit" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 size={16} className="animate-spin" /> 正在保存…
                </>
              ) : (
                '保存新密码'
              )}
            </Button>
          </form>

          <div className="mt-5 flex items-center justify-between gap-3 text-[11.5px]">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={forced ? handleLogout : () => navigate(-1)}
            >
              <ArrowLeft size={13} /> {forced ? '退出登录' : '返回'}
            </Button>
            <span className="inline-flex items-center gap-1 text-[color:var(--ink-500)]">
              <ShieldCheck size={13} /> 修改成功后其他设备会自动退出
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
