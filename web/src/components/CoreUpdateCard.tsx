import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { useApp } from '../store/appStore';
import { useCoreUpdatePush } from '../store/telemetryStore';
import type { CoreUpdatePhase, CoreUpdateState } from '../types';
import { formatBytes, formatRelativeTime } from '../utils/format';

const ACTIVE_PHASES = new Set<CoreUpdatePhase>([
  'checking',
  'downloading',
  'verifying',
  'testing',
  'installing',
  'restarting',
  'rolling_back',
]);

const CORE_UPDATE_INTERVAL_OPTIONS = [
  { hours: 2, label: '每 2 小时' },
  { hours: 6, label: '每 6 小时' },
  { hours: 12, label: '每 12 小时' },
  { hours: 24, label: '每 24 小时' },
  { hours: 72, label: '每 3 天' },
];

const PHASE_LABELS: Record<CoreUpdatePhase, string> = {
  idle: '就绪',
  checking: '检查上游版本',
  downloading: '下载内核二进制',
  verifying: '校验 SHA-256 完整性',
  testing: '验证可执行性与配置',
  installing: '备份并切换内核',
  restarting: '重启 Concord 内核',
  rolling_back: '回滚内核版本',
  success: '更新完成',
  error: '更新失败',
};

function safeExternalHttpUrl(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.toString();
    }
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

export const CoreUpdateCard: React.FC = () => {
  const {
    api,
    connSettings,
    coreStatus,
    concordVersion,
    serverSettings,
    updateServerSettings,
    refreshCoreState,
    pushToast,
  } = useApp();

  const pushedUpdate = useCoreUpdatePush();
  const [state, setState] = useState<CoreUpdateState | null>(null);
  const [checking, setChecking] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [releasesOpen, setReleasesOpen] = useState(false);
  const [mirrorDraft, setMirrorDraft] = useState(serverSettings?.githubProxyUrl || '');
  const prevPhaseRef = useRef<CoreUpdatePhase>('idle');

  // Consume real-time WS push updates from /api/stream (eliminates 700ms polling)
  useEffect(() => {
    if (!pushedUpdate) return;
    setState(pushedUpdate);
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = pushedUpdate.phase;
    if (ACTIVE_PHASES.has(prev) && !ACTIVE_PHASES.has(pushedUpdate.phase)) {
      if (pushedUpdate.phase === 'success') {
        pushToast(pushedUpdate.message || 'Concord 内核已更新', 'success');
        void refreshCoreState();
      } else if (pushedUpdate.phase === 'error' && pushedUpdate.error) {
        pushToast(pushedUpdate.error, 'error');
        void refreshCoreState();
      }
    }
  }, [pushedUpdate, pushToast, refreshCoreState]);

  useEffect(() => {
    if (serverSettings) {
      setMirrorDraft(serverSettings.githubProxyUrl || '');
    }
  }, [serverSettings?.githubProxyUrl]);

  const fetchStatus = useCallback(async () => {
    if (connSettings.mode !== 'managed') return;
    try {
      const next = await api.getCoreUpdateStatus();
      setState(next);
      const prev = prevPhaseRef.current;
      prevPhaseRef.current = next.phase;

      if (ACTIVE_PHASES.has(prev) && !ACTIVE_PHASES.has(next.phase)) {
        if (next.phase === 'success') {
          pushToast(next.message || 'Concord 内核已更新', 'success');
          void refreshCoreState();
        } else if (next.phase === 'error' && next.error) {
          pushToast(next.error, 'error');
          void refreshCoreState();
        }
      }
    } catch {
      // ignore transient network errors during core restart
    }
  }, [api, connSettings.mode, pushToast, refreshCoreState]);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const isBusy = Boolean(state && ACTIVE_PHASES.has(state.phase));

  // Fallback poll only when WS push isn't active while an update or rollback is in progress
  useEffect(() => {
    if (!isBusy || pushedUpdate) return;
    const timer = setInterval(() => {
      void fetchStatus();
    }, 1000);
    return () => clearInterval(timer);
  }, [isBusy, pushedUpdate, fetchStatus]);

  if (connSettings.mode !== 'managed') {
    return null;
  }

  const handleCheck = async () => {
    setChecking(true);
    try {
      const next = await api.checkCoreUpdate();
      setState(next);
      prevPhaseRef.current = next.phase;
      if (next.updateAvailable && next.latestRelease) {
        pushToast(`发现新版本 Concord ${next.latestRelease.tag}`, 'success');
      } else if (next.latestRelease) {
        pushToast(`当前内核已是最新 (${next.latestRelease.tag})`, 'info');
      }
      void refreshCoreState();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '检查更新失败', 'error');
    } finally {
      setChecking(false);
    }
  };

  const handleApply = async (tag?: string) => {
    try {
      const next = await api.applyCoreUpdate(tag);
      setState(next);
      prevPhaseRef.current = next.phase;
      pushToast(tag ? `开始安装 Concord ${tag}...` : '开始下载并更新 Concord 内核...', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '启动更新失败', 'error');
    }
  };

  const handleRollback = async (target: 'backup' | 'bundled') => {
    setRollingBack(true);
    try {
      const next = await api.rollbackCoreUpdate(target);
      setState(next);
      prevPhaseRef.current = next.phase;
      pushToast(next.message || '内核版本已切换', 'success');
      void refreshCoreState();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '回滚失败', 'error');
    } finally {
      setRollingBack(false);
    }
  };

  const handleToggleAutoUpdate = async (enabled: boolean) => {
    try {
      await updateServerSettings({ autoUpdateCore: enabled });
      pushToast(`内核自动跟随上游更新已${enabled ? '开启' : '关闭'}`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存设置失败', 'error');
    }
  };

  const handleIntervalChange = async (hours: number) => {
    try {
      await updateServerSettings({ autoUpdateCoreIntervalHours: hours });
      pushToast(`内核自动检测周期已设为每 ${hours} 小时`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存周期失败', 'error');
    }
  };

  const handleToggleUseProxy = async (enabled: boolean) => {
    try {
      await updateServerSettings({ coreUpdateUseProxy: enabled });
      pushToast(`已${enabled ? '启用' : '关闭'}优先通过 Concord 代理拉取 GitHub`, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存设置失败', 'error');
    }
  };

  const handleSaveMirror = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateServerSettings({ githubProxyUrl: mirrorDraft.trim() });
      pushToast(
        mirrorDraft.trim() ? 'GitHub 下载加速前缀已保存' : '已清除自定义加速前缀',
        'success'
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存失败', 'error');
    }
  };

  const currentTagDisplay =
    state?.currentReleaseTag ||
    coreStatus?.releaseTag ||
    concordVersion?.version ||
    coreStatus?.version ||
    '未知';

  const latest = state?.latestRelease;
  const updateAvailable = Boolean(state?.updateAvailable);

  return (
    <section className="md-card p-5 space-y-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <ArrowUpCircle className="w-4 h-4 text-[var(--md-primary)]" />
            <h2 className="text-base font-semibold">Concord 内核更新</h2>
            {updateAvailable && latest ? (
              <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                发现新版本 {latest.tag}
              </span>
            ) : state?.lastCheckedAt ? (
              <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-[var(--md-surface-low)] text-[var(--md-text-muted)] border border-[var(--md-outline-variant)]">
                已是最新
              </span>
            ) : null}
          </div>
          <p className="text-xs text-[var(--md-text-muted)] mt-0.5">
            在线检查并更新上游 <span className="font-mono">concord-net/concord</span> 预编译二进制，更新前自动执行 SHA-256 校验与配置兼容检查，启动失败时自动回滚
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={() => void handleCheck()}
            disabled={checking || isBusy || rollingBack}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            检查更新
          </button>

          {state?.supported && latest?.downloadUrl && (
            <button
              type="button"
              onClick={() => void handleApply()}
              disabled={isBusy || rollingBack}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50 shadow-xs"
              style={
                updateAvailable
                  ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                  : {
                      backgroundColor: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }
              }
            >
              {isBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {updateAvailable ? `立即更新至 ${latest.tag}` : '重新安装最新版'}
            </button>
          )}
        </div>
      </div>

      {/* Live Progress / Status Banner */}
      {state && (isBusy || state.phase === 'success' || state.phase === 'error') && (
        <div
          className={`rounded-2xl border p-3.5 space-y-2 text-xs ${
            state.phase === 'error'
              ? 'bg-rose-500/8 border-rose-500/25 text-rose-700 dark:text-rose-300'
              : state.phase === 'success'
                ? 'bg-emerald-500/8 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                : 'bg-[var(--md-surface-low)] border-[var(--md-primary)]/40 text-[var(--md-text)]'
          }`}
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 font-medium min-w-0">
              {isBusy ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--md-primary)] shrink-0" />
              ) : state.phase === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span className="font-semibold shrink-0">{PHASE_LABELS[state.phase]}</span>
              {state.message && (
                <span className={`opacity-85 ${state.phase === 'error' ? 'break-words' : 'truncate'}`}>
                  {state.message}
                </span>
              )}
            </div>
            {state.phase === 'downloading' && (
              <span className="font-mono text-[11px] tabular-nums shrink-0">
                {formatBytes(state.downloadedBytes)}
                {state.totalBytes > 0 ? ` / ${formatBytes(state.totalBytes)}` : ''}
                {state.progress > 0 ? ` · ${state.progress}%` : ''}
              </span>
            )}
          </div>

          {isBusy && (
            <div className="h-1.5 w-full rounded-full bg-[var(--md-surface-high)] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  state.phase === 'downloading' && state.progress > 0 ? '' : 'animate-pulse w-2/3'
                }`}
                style={{
                  backgroundColor: 'var(--md-primary)',
                  width:
                    state.phase === 'downloading' && state.progress > 0
                      ? `${state.progress}%`
                      : state.phase === 'verifying'
                        ? '80%'
                        : state.phase === 'testing'
                          ? '88%'
                          : state.phase === 'installing'
                            ? '94%'
                            : state.phase === 'restarting'
                              ? '98%'
                              : '35%',
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Current vs Latest Comparison */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--md-text-muted)]">当前运行内核</span>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[var(--md-text-muted)]">
              {(state?.binarySource || coreStatus?.binarySource) === 'managed'
                ? '在线热更新 (/data/bin)'
                : '镜像内置'}
            </span>
          </div>
          <div className="text-base font-bold font-mono tracking-tight">{currentTagDisplay}</div>
          <div className="text-[11px] text-[var(--md-text-muted)] space-y-0.5">
            {coreStatus?.version && (
              <div className="truncate">
                二进制输出：<span className="font-mono">{coreStatus.version}</span>
              </div>
            )}
            <div className="flex items-center gap-3 flex-wrap">
              {state?.targetAssetSuffix && (
                <span>
                  架构：<span className="font-mono">{state.targetAssetSuffix}</span>
                </span>
              )}
              {state?.currentPublishedAt && (
                <span>发布：{formatRelativeTime(state.currentPublishedAt)}</span>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--md-text-muted)]">上游最新版本</span>
            {safeExternalHttpUrl(latest?.htmlUrl) && (
              <a
                href={safeExternalHttpUrl(latest?.htmlUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-[var(--md-primary)] hover:underline"
              >
                Release 详情 <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
          <div className="text-base font-bold font-mono tracking-tight">
            {latest ? latest.tag : '尚未检查'}
          </div>
          <div className="text-[11px] text-[var(--md-text-muted)] space-y-0.5">
            {latest ? (
              <>
                <div className="flex items-center gap-3 flex-wrap">
                  {latest.publishedAt && <span>发布：{formatRelativeTime(latest.publishedAt)}</span>}
                  {latest.assetSize ? <span>大小：{formatBytes(latest.assetSize)}</span> : null}
                </div>
                <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {latest.sha256SumsUrl || latest.assetDigest
                      ? '支持 SHA-256 完整性自动校验'
                      : '已就绪'}
                  </span>
                </div>
              </>
            ) : (
              <div>点击右上角「检查更新」获取 concord-net/concord 最新发布</div>
            )}
          </div>
        </div>
      </div>

      {/* Auto-update & Download Strategy */}
      <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="min-w-0">
            <div className="text-sm font-semibold">自动更新内核</div>
            <p className="text-[11px] text-[var(--md-text-muted)] mt-0.5">
              开启后，服务端会按周期检查上游新版本，自动下载、校验并重启内核，启动异常时自动回滚
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(serverSettings?.autoUpdateCore)}
            onClick={() => void handleToggleAutoUpdate(!serverSettings?.autoUpdateCore)}
            className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 flex items-center cursor-pointer ${
              serverSettings?.autoUpdateCore
                ? 'justify-end bg-[var(--md-primary)]'
                : 'justify-start bg-[var(--md-outline)]'
            }`}
          >
            <span className="w-5 h-5 rounded-full bg-white shadow-xs" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-[var(--md-outline-variant)]/70 text-[11px]">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[var(--md-text-muted)]">检测周期</span>
            <select
              value={serverSettings?.autoUpdateCoreIntervalHours ?? 12}
              onChange={(e) => void handleIntervalChange(Number(e.target.value))}
              className="px-2.5 py-1 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none cursor-pointer"
            >
              {CORE_UPDATE_INTERVAL_OPTIONS.map((opt) => (
                <option key={opt.hours} value={opt.hours}>
                  {opt.label}
                </option>
              ))}
            </select>

            <label className="inline-flex items-center gap-1.5 ml-2 cursor-pointer select-none text-[var(--md-text)]">
              <input
                type="checkbox"
                checked={serverSettings?.coreUpdateUseProxy ?? true}
                onChange={(e) => void handleToggleUseProxy(e.target.checked)}
                className="accent-[var(--md-primary)] cursor-pointer"
              />
              <span>优先经由 Concord 代理访问 GitHub</span>
            </label>
          </div>

          <div className="text-[var(--md-text-muted)] flex items-center gap-3 flex-wrap">
            <span>
              上次检查：
              {state?.lastCheckedAt || serverSettings?.lastCoreCheckAt
                ? formatRelativeTime(state?.lastCheckedAt || serverSettings?.lastCoreCheckAt || '')
                : '尚未检查'}
            </span>
            {serverSettings?.lastCoreUpdateAt && (
              <span>上次更新：{formatRelativeTime(serverSettings.lastCoreUpdateAt)}</span>
            )}
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSaveMirror(e)}
          className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-2 border-t border-[var(--md-outline-variant)]/70"
        >
          <input
            type="url"
            value={mirrorDraft}
            onChange={(e) => setMirrorDraft(e.target.value)}
            placeholder="可选：GitHub 下载加速镜像前缀，例如 https://gh-proxy.com/"
            className="flex-1 px-3 py-1.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
          />
          <button
            type="submit"
            className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer shrink-0"
          >
            保存镜像
          </button>
        </form>
      </div>

      {/* Rollback & Release History */}
      <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
        <button
          type="button"
          onClick={() => setReleasesOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--md-primary)] hover:underline cursor-pointer"
        >
          <History className="w-3.5 h-3.5" />
          <span>
            历史版本切换
            {state?.availableReleases?.length ? ` (${state.availableReleases.length})` : ''}
          </span>
          {releasesOpen ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>

        <div className="flex items-center gap-2 flex-wrap">
          {state?.hasBackup && (
            <button
              type="button"
              disabled={isBusy || rollingBack}
              onClick={() => void handleRollback('backup')}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3 h-3" />
              回滚上一版{state.backupReleaseTag ? ` (${state.backupReleaseTag})` : ''}
            </button>
          )}
          {state?.binarySource === 'managed' && (
            <button
              type="button"
              disabled={isBusy || rollingBack}
              onClick={() => void handleRollback('bundled')}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3 h-3" />
              恢复镜像内置{state.bundledReleaseTag ? ` (${state.bundledReleaseTag})` : ''}
            </button>
          )}
        </div>
      </div>

      {releasesOpen && (
        <div className="space-y-2 pt-1">
          {!state?.availableReleases?.length ? (
            <div className="text-xs text-[var(--md-text-muted)] py-3 text-center rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
              暂无版本列表，请先点击右上角「检查更新」
            </div>
          ) : (
            state.availableReleases.map((rel) => {
              const isCurrent = Boolean(state.currentReleaseTag && state.currentReleaseTag === rel.tag);
              return (
                <div
                  key={rel.tag}
                  className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-3.5 flex items-start justify-between gap-3 flex-wrap"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold font-mono">{rel.tag}</span>
                      {rel.prerelease && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
                          Pre-release
                        </span>
                      )}
                      {isCurrent && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                          当前运行
                        </span>
                      )}
                      <span className="text-[11px] text-[var(--md-text-muted)]">
                        {rel.publishedAt ? formatRelativeTime(rel.publishedAt) : ''}
                        {rel.assetSize ? ` · ${formatBytes(rel.assetSize)}` : ''}
                      </span>
                    </div>
                    {rel.body && (
                      <p className="text-[11px] text-[var(--md-text-muted)] line-clamp-2 whitespace-pre-line">
                        {rel.body}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {safeExternalHttpUrl(rel.htmlUrl) && (
                      <a
                        href={safeExternalHttpUrl(rel.htmlUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)]"
                        title="在 GitHub 查看 Release"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                    {rel.downloadUrl && (
                      <button
                        type="button"
                        disabled={isBusy || rollingBack}
                        onClick={() => void handleApply(rel.tag)}
                        className="px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                        style={
                          isCurrent
                            ? {
                                backgroundColor: 'var(--md-surface)',
                                color: 'var(--md-text-muted)',
                                border: '1px solid var(--md-outline-variant)',
                              }
                            : {
                                backgroundColor: 'var(--md-primary-container)',
                                color: 'var(--md-on-primary-container)',
                              }
                        }
                      >
                        {isCurrent ? '重装' : '切换至此版'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
};
