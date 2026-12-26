import React, { useEffect, useState } from 'react';
import { KeyRound, LogOut, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { useApp } from '../store/appStore';

export const AccountSecurityCard: React.FC = () => {
  const {
    api,
    connSettings,
    authStatus,
    refreshAuthStatus,
    logoutWebAuth,
    pushToast,
  } = useApp();

  const [setupUser, setSetupUser] = useState('admin');
  const [setupPass, setSetupPass] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');

  const [currentPass, setCurrentPass] = useState('');
  const [newUser, setNewUser] = useState(authStatus?.username || 'admin');
  const [newPass, setNewPass] = useState('');
  const [confirmNewPass, setConfirmNewPass] = useState('');

  const [disablePass, setDisablePass] = useState('');
  const [showDisable, setShowDisable] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (authStatus?.username) {
      setNewUser(authStatus.username);
    }
  }, [authStatus?.username]);

  if (connSettings.mode !== 'managed') return null;

  const webEnabled = Boolean(authStatus?.webAuthEnabled);
  const envEnabled = Boolean(authStatus?.envTokenEnabled);

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (setupPass.trim().length < 8) {
      pushToast('密码长度至少需要 8 位字符', 'error');
      return;
    }
    if (setupPass !== setupConfirm) {
      pushToast('两次输入的密码不一致', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.setupWebAuth(setupUser.trim() || 'admin', setupPass);
      setSetupPass('');
      setSetupConfirm('');
      await refreshAuthStatus();
      pushToast('已开启网页账号密码登录保护', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '开启失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPass) {
      pushToast('请输入当前密码', 'error');
      return;
    }
    if (newPass && newPass.trim().length < 8) {
      pushToast('新密码长度至少需要 8 位字符', 'error');
      return;
    }
    if (newPass && newPass !== confirmNewPass) {
      pushToast('两次输入的新密码不一致', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.updateWebAccount({
        currentPassword: currentPass,
        username: newUser.trim(),
        newPassword: newPass || undefined,
      });
      setCurrentPass('');
      setNewPass('');
      setConfirmNewPass('');
      await refreshAuthStatus();
      pushToast(
        newPass ? '账号密码已更新，其他设备会话已自动下线' : '管理员用户名已更新',
        'success'
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新账号失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disablePass) {
      pushToast('请输入当前密码以确认关闭', 'error');
      return;
    }
    setBusy(true);
    try {
      await api.disableWebAccount(disablePass);
      setDisablePass('');
      setShowDisable(false);
      await refreshAuthStatus();
      pushToast('已关闭网页账号密码保护', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '关闭失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="md-card p-5 space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2">
            {webEnabled || envEnabled ? (
              <ShieldCheck className="w-4 h-4 text-emerald-500" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-amber-500" />
            )}
            <h2 className="text-base font-semibold">网页账号与访问安全</h2>
          </div>
          <p className="text-xs text-[var(--md-text-muted)] mt-0.5">
            无需修改容器环境变量即可在网页端开启账号密码保护（兼容 <code className="font-mono">WEB_AUTH_TOKEN</code>）
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {webEnabled && (
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
              网页账密已开启 · {authStatus?.username}
            </span>
          )}
          {envEnabled && (
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-sky-500/15 text-sky-700 dark:text-sky-300">
              WEB_AUTH_TOKEN 已生效
            </span>
          )}
          {!webEnabled && !envEnabled && (
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
              未开启登录保护
            </span>
          )}
        </div>
      </div>

      {!webEnabled ? (
        <form onSubmit={handleEnable} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                管理员用户名
              </label>
              <input
                type="text"
                required
                value={setupUser}
                onChange={(e) => setSetupUser(e.target.value)}
                placeholder="admin"
                className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                设置密码（至少 8 位）
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={setupPass}
                onChange={(e) => setSetupPass(e.target.value)}
                placeholder="请输入登录密码"
                className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                确认密码
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={setupConfirm}
                onChange={(e) => setSetupConfirm(e.target.value)}
                placeholder="再次输入密码"
                className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <p className="text-[11px] text-[var(--md-text-muted)]">
              密码经 PBKDF2-SHA256 哈希保存在 <code className="font-mono">/data/auth.json</code>；忘密删除该文件重启容器即可重置。
            </p>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              <KeyRound className="w-3.5 h-3.5" />
              {busy ? '保存中...' : '开启网页账密登录'}
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <form onSubmit={handleUpdate} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                  管理员用户名
                </label>
                <input
                  type="text"
                  required
                  value={newUser}
                  onChange={(e) => setNewUser(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                  当前密码（必填）
                </label>
                <input
                  type="password"
                  required
                  value={currentPass}
                  onChange={(e) => setCurrentPass(e.target.value)}
                  placeholder="验证当前密码"
                  className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                  新密码（不修改请留空）
                </label>
                <input
                  type="password"
                  value={newPass}
                  onChange={(e) => setNewPass(e.target.value)}
                  placeholder="至少 8 位字符"
                  className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                  确认新密码
                </label>
                <input
                  type="password"
                  value={confirmNewPass}
                  onChange={(e) => setConfirmNewPass(e.target.value)}
                  placeholder="再次输入新密码"
                  className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => void logoutWebAuth()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  退出登录
                </button>
                <button
                  type="button"
                  onClick={() => setShowDisable((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/15 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  关闭密码保护
                </button>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                {busy ? '更新中...' : '保存账号变更'}
              </button>
            </div>
          </form>

          {showDisable && (
            <form
              onSubmit={handleDisable}
              className="rounded-2xl bg-rose-500/5 border border-rose-500/25 p-3.5 flex flex-wrap items-center gap-2.5"
            >
              <input
                type="password"
                required
                value={disablePass}
                onChange={(e) => setDisablePass(e.target.value)}
                placeholder="输入当前密码以确认关闭网页密码保护"
                className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-rose-500"
              />
              <button
                type="submit"
                disabled={busy}
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 cursor-pointer disabled:opacity-50"
              >
                确认关闭
              </button>
            </form>
          )}
        </div>
      )}
    </section>
  );
};
