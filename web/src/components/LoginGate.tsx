import React, { useState } from 'react';
import { KeyRound, Lock, ShieldCheck, User } from 'lucide-react';
import { useApp } from '../store/appStore';

export const LoginGate: React.FC = () => {
  const {
    api,
    authStatus,
    connSettings,
    setConnSettings,
    refreshAuthStatus,
    pushToast,
  } = useApp();

  const webEnabled = Boolean(authStatus?.webAuthEnabled);
  const envEnabled = Boolean(authStatus?.envTokenEnabled);

  const [authTab, setAuthTab] = useState<'password' | 'token'>(
    webEnabled ? 'password' : 'token'
  );
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [tokenInput, setTokenInput] = useState(connSettings.webAuthToken || '');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const effectiveTab = webEnabled && envEnabled ? authTab : webEnabled ? 'password' : 'token';

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      await api.loginWebAuth(username.trim(), password, remember);
      setPassword('');
      await refreshAuthStatus();
      pushToast('登录成功', 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '登录失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = tokenInput.trim();
    if (!cleaned) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/auth/status', {
        headers: { Authorization: `Bearer ${cleaned}` },
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => null)) as {
        authenticated?: boolean;
        message?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.authenticated) {
        setErrorMsg(
          data?.message || data?.error || '访问令牌不正确，请检查容器的 WEB_AUTH_TOKEN 环境变量'
        );
        return;
      }
      setConnSettings({ ...connSettings, webAuthToken: cleaned });
      pushToast('访问令牌验证通过', 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '验证失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--md-bg)]">
      <div className="w-full max-w-md md-card p-6 sm:p-7 space-y-5 shadow-xl">
        <div className="flex items-center gap-3">
          <div
            className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0"
            style={{
              backgroundColor: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold tracking-tight">Concord WebUI</h1>
            <p className="text-xs text-[var(--md-text-muted)]">
              当前面板已开启访问保护，请验证身份后继续
            </p>
          </div>
        </div>

        {webEnabled && envEnabled && (
          <div className="grid grid-cols-2 gap-1 p-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
            <button
              type="button"
              onClick={() => {
                setAuthTab('password');
                setErrorMsg('');
              }}
              className="py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors"
              style={
                effectiveTab === 'password'
                  ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                  : { color: 'var(--md-text-muted)' }
              }
            >
              账号密码登录
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthTab('token');
                setErrorMsg('');
              }}
              className="py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors"
              style={
                effectiveTab === 'token'
                  ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                  : { color: 'var(--md-text-muted)' }
              }
            >
              访问令牌登录
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-2xl bg-rose-500/10 border border-rose-500/30 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-300">
            {errorMsg}
          </div>
        )}

        {effectiveTab === 'password' ? (
          <form onSubmit={handlePasswordSubmit} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-[var(--md-text-muted)] mb-1">
                管理员用户名
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-[var(--md-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="输入用户名"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--md-text-muted)] mb-1">
                密码
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[var(--md-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="输入密码"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-[var(--md-text-muted)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="accent-[var(--md-primary)]"
              />
              保持登录 7 天（HttpOnly Cookie 会话）
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 rounded-full text-sm font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              {submitting ? '验证中...' : '登录'}
            </button>

            <p className="text-[11px] text-[var(--md-text-muted)] leading-relaxed text-center pt-1">
              忘记密码时，删除数据目录中的 <code className="font-mono">auth.json</code> 并重启容器即可重置，不影响已有订阅与配置。
            </p>
          </form>
        ) : (
          <form onSubmit={handleTokenSubmit} className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-[var(--md-text-muted)] mb-1">
                Web 访问令牌 (WEB_AUTH_TOKEN)
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-[var(--md-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="输入容器环境变量 WEB_AUTH_TOKEN"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 rounded-full text-sm font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              {submitting ? '验证中...' : '验证并进入面板'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
