import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, KeyRound, LogOut, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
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

  const [panelOpen, setPanelOpen] = useState(false);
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
      setPanelOpen(false);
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
      setPanelOpen(false);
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
      setPanelOpen(false);
      await refreshAuthStatus();
      pushToast('已关闭网页账号密码保护', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '关闭失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="md-card p-5 space-y-3.5">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          {webEnabled || envEnabled ? (
            <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
          )}
          <h2 className="text-base font-semibold">访问安全</h2>
          {webEnabled && (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
              账密已开启 · {authStatus?.username}
            </span>
          )}
          {envEnabled && (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-700 dark:text-sky-300">
              WEB_AUTH_TOKEN
            </span>
          )}
          {!webEnabled && !envEnabled && (
            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
              未设密码
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {webEnabled && (
            <button
              type="button"
              onClick={() => void logoutWebAuth()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              退出
            </button>
          )}
          <button
            type="button"
            onClick={() => setPanelOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
            style={
              !webEnabled && !panelOpen
                ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                : {
                    backgroundColor: 'var(--md-surface-low)',
                    border: '1px solid var(--md-outline-variant)',
                    color: 'var(--md-text)',
                  }
            }
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{webEnabled ? '管理账号' : '开启账密登录'}</span>
            {panelOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {panelOpen && !webEnabled && (
        <form
          onSubmit={handleEnable}
          className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              required
              value={setupUser}
              onChange={(e) => setSetupUser(e.target.value)}
              placeholder="用户名 (默认 admin)"
              className="px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
            />
            <input
              type="password"
              required
              minLength={8}
              value={setupPass}
              onChange={(e) => setSetupPass(e.target.value)}
              placeholder="设置密码（至少 8 位）"
              className="px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
            />
            <input
              type="password"
              required
              minLength={8}
              value={setupConfirm}
              onChange={(e) => setSetupConfirm(e.target.value)}
              placeholder="确认密码"
              className="px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
            />
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] text-[var(--md-text-muted)]">
              哈希保存于 <code className="font-mono">/data/auth.json</code>，删除该文件重启即可重置
            </span>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              {busy ? '保存中...' : '保存并开启'}
            </button>
          </div>
        </form>
      )}

      {panelOpen && webEnabled && (
        <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 space-y-3">
          <form onSubmit={handleUpdate} className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                required
                value={newUser}
                onChange={(e) => setNewUser(e.target.value)}
                placeholder="管理员用户名"
                className="px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
              />
              <input
                type="password"
                required
                value={currentPass}
                onChange={(e) => setCurrentPass(e.target.value)}
                placeholder="当前密码（必填）"
                className="px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
              />
              <input
                type="password"
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                placeholder="新密码（留空则不修改，至少 8 位）"
                className="px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
              />
              <input
                type="password"
                value={confirmNewPass}
                onChange={(e) => setConfirmNewPass(e.target.value)}
                placeholder="确认新密码"
                className="px-3.5 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
              />
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
              <button
                type="button"
                onClick={() => setShowDisable((v) => !v)}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/15 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                关闭密码保护
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                {busy ? '更新中...' : '保存变更'}
              </button>
            </div>
          </form>

          {showDisable && (
            <form
              onSubmit={handleDisable}
              className="rounded-xl bg-rose-500/5 border border-rose-500/25 p-2.5 flex flex-wrap items-center gap-2"
            >
              <input
                type="password"
                required
                value={disablePass}
                onChange={(e) => setDisablePass(e.target.value)}
                placeholder="输入当前密码确认关闭"
                className="flex-1 min-w-[180px] px-3 py-1.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-rose-500"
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
