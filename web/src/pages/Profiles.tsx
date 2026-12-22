import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Code2,
  FilePlus2,
  Link2,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from '../store/appStore';
import type { ProfileMeta, ValidateResult } from '../types';
import { formatBytes, formatExpireDate, formatRelativeTime } from '../utils/format';

export const ProfilesPage: React.FC = () => {
  const {
    api,
    connSettings,
    features,
    serverSettings,
    setPage,
    refreshCoreState,
    pushToast,
  } = useApp();

  const [profiles, setProfiles] = useState<ProfileMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);

  // Import URL modal
  const [showUrlModal, setShowUrlModal] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importName, setImportName] = useState('');
  const [importActivate, setImportActivate] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Create / Edit YAML modal
  const [editorState, setEditorState] = useState<{
    mode: 'create' | 'edit';
    id?: string;
    name: string;
    content: string;
  } | null>(null);
  const [validation, setValidation] = useState<ValidateResult | null>(null);
  const [validating, setValidating] = useState(false);

  const loadProfiles = useCallback(async () => {
    if (connSettings.mode !== 'managed') return;
    setLoading(true);
    try {
      const res = await api.listProfiles();
      setProfiles(res.profiles || []);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '加载配置列表失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, connSettings.mode, pushToast]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const handleImportUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importUrl.trim()) return;
    setSubmitting(true);
    try {
      await api.importProfileUrl(importUrl.trim(), importName.trim() || undefined, importActivate);
      pushToast('订阅导入成功', 'success');
      setShowUrlModal(false);
      setImportUrl('');
      setImportName('');
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导入订阅失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEdit = async (profile: ProfileMeta) => {
    setBusyId(profile.id);
    try {
      const res = await api.getProfileContent(profile.id);
      setValidation(null);
      setEditorState({
        mode: 'edit',
        id: profile.id,
        name: profile.name,
        content: res.content,
      });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '读取配置内容失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenCreate = () => {
    setValidation(null);
    setEditorState({
      mode: 'create',
      name: 'New Profile',
      content: `mixed-port: 7890\nallow-lan: true\nipv6: true\nmode: rule\nlog-level: info\n\nproxies: []\n\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies:\n      - DIRECT\n\nrules:\n  - MATCH,DIRECT\n`,
    });
  };

  const handleValidateEditor = async () => {
    if (!editorState) return;
    setValidating(true);
    try {
      const res = await api.validateYaml(editorState.content);
      setValidation(res);
      pushToast(res.valid ? '配置校验通过' : '配置校验未通过', res.valid ? 'success' : 'error');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '校验失败', 'error');
    } finally {
      setValidating(false);
    }
  };

  const handleSaveEditor = async () => {
    if (!editorState) return;
    setSubmitting(true);
    try {
      if (editorState.mode === 'create') {
        await api.createProfile(editorState.name, editorState.content, false);
        pushToast('本地配置已创建', 'success');
      } else if (editorState.id) {
        await api.updateProfile(editorState.id, {
          name: editorState.name,
          content: editorState.content,
        });
        pushToast('配置已保存', 'success');
      }
      setEditorState(null);
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleActivate = async (id: string) => {
    setBusyId(id);
    try {
      await api.activateProfile(id);
      pushToast('配置已启用并重载 Concord 内核', 'success');
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '启用失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRefresh = async (id: string) => {
    setBusyId(id);
    try {
      await api.refreshProfile(id);
      pushToast('订阅已更新', 'success');
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新订阅失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRefreshAll = async () => {
    const remoteList = profiles.filter((p) => p.type === 'url' && p.url);
    if (remoteList.length === 0) return;
    setRefreshingAll(true);
    let okCount = 0;
    for (const p of remoteList) {
      try {
        await api.refreshProfile(p.id);
        okCount += 1;
      } catch {
        // continue refreshing remaining profiles
      }
    }
    await Promise.all([loadProfiles(), refreshCoreState()]);
    setRefreshingAll(false);
    pushToast(`已刷新 ${okCount}/${remoteList.length} 个远程订阅`, okCount > 0 ? 'success' : 'error');
  };

  const handleDelete = async (profile: ProfileMeta) => {
    if (!window.confirm(`确定删除配置「${profile.name}」吗？`)) return;
    setBusyId(profile.id);
    try {
      await api.deleteProfile(profile.id);
      pushToast('配置已删除', 'info');
      await loadProfiles();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '删除失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  if (connSettings.mode === 'remote') {
    return (
      <div className="md-card p-8 text-center space-y-2.5">
        <Code2 className="w-10 h-10 mx-auto text-[var(--md-text-muted)]" />
        <h2 className="text-base font-semibold">远程模式不支持服务端配置管理</h2>
        <p className="text-xs text-[var(--md-text-muted)] max-w-md mx-auto">
          订阅管理、YAML 校验与内核热切换由 Concord Web 内置控制服务提供。请切换到「内置托管模式」以使用完整的 FlClash 配置管理体验。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-[var(--md-text-muted)]">
            支持 Clash / mihomo 订阅链接导入、流量信息解析及 `concord -t` 原生语法校验
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {profiles.filter((p) => p.type === 'url').length > 1 && (
            <button
              onClick={() => void handleRefreshAll()}
              disabled={refreshingAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />
              全部刷新
            </button>
          )}
          <button
            onClick={handleOpenCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            新建 YAML
          </button>
          <button
            onClick={() => setShowUrlModal(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            <Link2 className="w-3.5 h-3.5" />
            导入订阅链接
          </button>
        </div>
      </div>

      {/* Auto-Update Status Banner (when feature enabled) */}
      {features.autoUpdateProfiles && serverSettings && (
        <div
          className="rounded-2xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap text-xs"
          style={{
            backgroundColor: 'var(--md-primary-container)',
            color: 'var(--md-on-primary-container)',
          }}
        >
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 shrink-0" />
            <span>
              已启用后台定时自动更新：每 <strong>{serverSettings.autoUpdateIntervalHours}</strong> 小时刷新远程订阅
              {serverSettings.lastAutoUpdateAt
                ? ` · 上次自动更新于 ${formatRelativeTime(serverSettings.lastAutoUpdateAt)}`
                : ' · 等待首次定时执行'}
            </span>
          </div>
          <button
            onClick={() => setPage('settings')}
            className="font-semibold underline underline-offset-2 cursor-pointer"
          >
            调整周期
          </button>
        </div>
      )}

      {/* Profiles Grid (FlClash Card Aesthetic) */}
      {loading && profiles.length === 0 ? (
        <div className="md-card p-8 text-center text-sm text-[var(--md-text-muted)]">加载中...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {profiles.map((profile) => {
            const sub = profile.subscriptionInfo;
            const used = sub ? sub.upload + sub.download : 0;
            const pct = sub && sub.total > 0 ? Math.min(100, Math.round((used / sub.total) * 100)) : 0;
            const isBusy = busyId === profile.id;

            return (
              <div
                key={profile.id}
                className="md-card p-5 flex flex-col justify-between gap-4"
                style={
                  profile.active
                    ? {
                        borderColor: 'var(--md-primary)',
                        boxShadow: '0 0 0 1px var(--md-primary)',
                      }
                    : undefined
                }
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="text-base font-semibold truncate">{profile.name}</h3>
                        {profile.active && (
                          <span
                            className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                            style={{
                              backgroundColor: 'var(--md-primary-container)',
                              color: 'var(--md-on-primary-container)',
                            }}
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            当前启用
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--md-text-muted)] mt-1 flex items-center gap-2 flex-wrap">
                        <span>{profile.type === 'url' ? '远程订阅' : '本地文件'}</span>
                        <span>·</span>
                        <span>{profile.proxyCount} 节点</span>
                        <span>·</span>
                        <span>{profile.ruleCount} 规则</span>
                        <span>·</span>
                        <span>{formatBytes(profile.size)}</span>
                      </div>
                    </div>
                  </div>

                  {profile.url && (
                    <div className="text-[11px] text-[var(--md-text-muted)] bg-[var(--md-surface-low)] rounded-xl px-3 py-1.5 truncate font-mono">
                      {profile.url}
                    </div>
                  )}

                  {sub && sub.total > 0 && (
                    <div className="space-y-1 pt-1">
                      <div className="h-2 rounded-full bg-[var(--md-surface-high)] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${pct}%`, backgroundColor: 'var(--md-primary)' }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--md-text-muted)] tabular-nums">
                        <span>
                          已用 {formatBytes(used)} / {formatBytes(sub.total)} ({pct}%)
                        </span>
                        <span>到期 {formatExpireDate(sub.expire)}</span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--md-outline-variant)]">
                  <span className="text-[11px] text-[var(--md-text-muted)]">
                    更新于 {formatRelativeTime(profile.updatedAt)}
                  </span>

                  <div className="flex items-center gap-1.5">
                    {!profile.active && (
                      <button
                        onClick={() => void handleActivate(profile.id)}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: 'var(--md-primary)',
                          color: 'var(--md-on-primary)',
                        }}
                      >
                        <Play className="w-3 h-3" />
                        启用
                      </button>
                    )}

                    {profile.type === 'url' && (
                      <button
                        onClick={() => void handleRefresh(profile.id)}
                        disabled={isBusy}
                        className="p-2 rounded-full bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
                        title="更新订阅"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                      </button>
                    )}

                    <button
                      onClick={() => void handleOpenEdit(profile)}
                      disabled={isBusy}
                      className="p-2 rounded-full bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer"
                      title="编辑 YAML"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                    </button>

                    <button
                      onClick={() => void handleDelete(profile)}
                      disabled={isBusy}
                      className="p-2 rounded-full bg-[var(--md-surface-low)] hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
                      title="删除配置"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Import Subscription URL Modal */}
      {showUrlModal && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleImportUrl}
            className="w-full max-w-lg rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">导入 Clash 订阅链接</h3>
              <button
                type="button"
                onClick={() => setShowUrlModal(false)}
                className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--md-text-muted)] mb-1">
                  订阅链接 (URL)
                </label>
                <input
                  type="url"
                  required
                  value={importUrl}
                  onChange={(e) => setImportUrl(e.target.value)}
                  placeholder="https://example.com/api/v1/client/subscribe?token=..."
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--md-text-muted)] mb-1">
                  配置名称（留空则自动识别）
                </label>
                <input
                  type="text"
                  value={importName}
                  onChange={(e) => setImportName(e.target.value)}
                  placeholder="例如：主力机场"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>

              <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={importActivate}
                  onChange={(e) => setImportActivate(e.target.checked)}
                  className="accent-[var(--md-primary)]"
                />
                导入后立即启用并重启 Concord 内核
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowUrlModal(false)}
                className="px-4 py-2 rounded-full text-xs font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                {submitting ? '导入中...' : '确认导入'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* YAML Editor + Concord Validation Modal */}
      {editorState && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-4xl h-[85vh] rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-5 shadow-2xl flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3">
              <input
                value={editorState.name}
                onChange={(e) => setEditorState({ ...editorState, name: e.target.value })}
                className="text-base font-semibold bg-[var(--md-surface-low)] px-3.5 py-1.5 rounded-xl border border-[var(--md-outline-variant)] outline-none focus:border-[var(--md-primary)] flex-1 max-w-sm"
              />
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void handleValidateEditor()}
                  disabled={validating}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                  {validating ? '校验中...' : 'Concord 校验'}
                </button>
                <button
                  onClick={() => void handleSaveEditor()}
                  disabled={submitting}
                  className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  {submitting ? '保存中...' : '保存'}
                </button>
                <button
                  onClick={() => setEditorState(null)}
                  className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {validation && (
              <div
                className={`text-xs rounded-2xl px-3.5 py-2.5 border whitespace-pre-wrap max-h-28 overflow-y-auto font-mono ${
                  validation.valid
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/25 text-rose-700 dark:text-rose-300'
                }`}
              >
                [{validation.engine}] {validation.output}
              </div>
            )}

            <textarea
              value={editorState.content}
              onChange={(e) => setEditorState({ ...editorState, content: e.target.value })}
              spellCheck={false}
              className="flex-1 w-full rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 font-mono text-xs leading-relaxed outline-none resize-none focus:border-[var(--md-primary)]"
            />
          </div>
        </div>
      )}
    </div>
  );
};
