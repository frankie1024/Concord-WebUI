import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Container,
  Copy,
  Download,
  ExternalLink,
  History,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { useApp } from '../store/appStore';
import { useAppUpdatePush, useCoreUpdatePush } from '../store/telemetryStore';
import type { AppUpdateState, CoreUpdatePhase, CoreUpdateState } from '../types';
import { copyToClipboard } from '../utils/browser';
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

const CORE_INTERVAL_OPTIONS = [
  { hours: 2, label: '2h' },
  { hours: 6, label: '6h' },
  { hours: 12, label: '12h' },
  { hours: 24, label: '24h' },
  { hours: 72, label: '3d' },
];

const APP_INTERVAL_OPTIONS = [
  { hours: 6, label: '6h' },
  { hours: 12, label: '12h' },
  { hours: 24, label: '24h' },
  { hours: 72, label: '3d' },
  { hours: 168, label: '7d' },
];

const PHASE_LABELS: Record<CoreUpdatePhase, string> = {
  idle: '就绪',
  checking: '检查版本',
  downloading: '下载中',
  verifying: '校验 SHA-256',
  testing: '验证可用性',
  installing: '切换版本',
  restarting: '正在重启',
  rolling_back: '回滚中',
  success: '更新完成',
  error: '更新失败',
};

const DOCKER_UPGRADE_CMD = 'docker compose pull && docker compose up -d';

type DrawerTab = null | 'prefs' | 'appHistory' | 'coreHistory' | 'docker';

function safeExternalHttpUrl(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    // ignore malformed URL
  }
  return undefined;
}

export const UpdateCenterCard: React.FC = () => {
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

  const pushedCore = useCoreUpdatePush();
  const pushedApp = useAppUpdatePush();

  const [coreState, setCoreState] = useState<CoreUpdateState | null>(null);
  const [appState, setAppState] = useState<AppUpdateState | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [rollingBack, setRollingBack] = useState<'app' | 'core' | null>(null);
  const [drawer, setDrawer] = useState<DrawerTab>(null);
  const [mirrorDraft, setMirrorDraft] = useState(serverSettings?.githubProxyUrl || '');
  const [waitingReload, setWaitingReload] = useState(false);

  const prevCorePhaseRef = useRef<CoreUpdatePhase>('idle');
  const prevAppPhaseRef = useRef<CoreUpdatePhase>('idle');

  useEffect(() => {
    if (serverSettings) setMirrorDraft(serverSettings.githubProxyUrl || '');
  }, [serverSettings?.githubProxyUrl]);

  // Consume WS pushes for core
  useEffect(() => {
    if (!pushedCore) return;
    setCoreState(pushedCore);
    const prev = prevCorePhaseRef.current;
    prevCorePhaseRef.current = pushedCore.phase;
    if (ACTIVE_PHASES.has(prev) && !ACTIVE_PHASES.has(pushedCore.phase)) {
      if (pushedCore.phase === 'success') {
        pushToast(pushedCore.message || 'Concord 内核已更新', 'success');
        void refreshCoreState();
      } else if (pushedCore.phase === 'error' && pushedCore.error) {
        pushToast(pushedCore.error, 'error');
        void refreshCoreState();
      }
    }
  }, [pushedCore, pushToast, refreshCoreState]);

  // Consume WS pushes for app
  useEffect(() => {
    if (!pushedApp) return;
    setAppState(pushedApp);
    const prev = prevAppPhaseRef.current;
    prevAppPhaseRef.current = pushedApp.phase;
    if (pushedApp.phase === 'restarting') {
      setWaitingReload(true);
    }
    if (ACTIVE_PHASES.has(prev) && !ACTIVE_PHASES.has(pushedApp.phase)) {
      if (pushedApp.phase === 'success') {
        pushToast(pushedApp.message || 'Concord WebUI 已更新', 'success');
        void refreshCoreState();
      } else if (pushedApp.phase === 'error' && pushedApp.error) {
        setWaitingReload(false);
        pushToast(pushedApp.error, 'error');
        void refreshCoreState();
      }
    }
  }, [pushedApp, pushToast, refreshCoreState]);

  const fetchBothStatuses = useCallback(async () => {
    if (connSettings.mode !== 'managed') return;
    const [coreRes, appRes] = await Promise.allSettled([
      api.getCoreUpdateStatus(),
      api.getAppUpdateStatus(),
    ]);
    if (coreRes.status === 'fulfilled') {
      const next = coreRes.value;
      setCoreState(next);
      prevCorePhaseRef.current = next.phase;
    }
    if (appRes.status === 'fulfilled') {
      const next = appRes.value;
      setAppState(next);
      prevAppPhaseRef.current = next.phase;
      if (next.phase === 'restarting') setWaitingReload(true);
    }
  }, [api, connSettings.mode]);

  useEffect(() => {
    void fetchBothStatuses();
  }, [fetchBothStatuses]);

  const coreBusy = Boolean(coreState && ACTIVE_PHASES.has(coreState.phase));
  const appBusy = Boolean(appState && ACTIVE_PHASES.has(appState.phase));

  // Fallback poll only if WS push isn't active while updating
  useEffect(() => {
    if ((!coreBusy && !appBusy) || (pushedCore && pushedApp) || waitingReload) return;
    const timer = setInterval(() => void fetchBothStatuses(), 1000);
    return () => clearInterval(timer);
  }, [coreBusy, appBusy, pushedCore, pushedApp, waitingReload, fetchBothStatuses]);

  // Wait for WebUI restart & auto-reload browser
  useEffect(() => {
    if (!waitingReload) return;
    let cancelled = false;
    let sawRestartWindow = false;
    const startedAt = Date.now();
    const timer = setInterval(async () => {
      if (cancelled) return;
      if (Date.now() - startedAt > 60_000) {
        setWaitingReload(false);
        pushToast('等待 WebUI 重启超时，请手动刷新页面确认', 'error');
        return;
      }
      try {
        const health = await api.checkHealth();
        if (health?.ok && (sawRestartWindow || Date.now() - startedAt > 1800)) {
          cancelled = true;
          clearInterval(timer);
          pushToast(`WebUI 已就绪 (v${health.version})，即将刷新页面...`, 'success');
          setTimeout(() => window.location.reload(), 450);
        }
      } catch {
        sawRestartWindow = true;
      }
    }, 1100);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [waitingReload, api, pushToast]);

  if (connSettings.mode !== 'managed') return null;

  const handleCheckAll = async () => {
    setCheckingAll(true);
    try {
      const [appRes, coreRes] = await Promise.allSettled([
        api.checkAppUpdate(),
        api.checkCoreUpdate(),
      ]);
      const notes: string[] = [];
      let anyError: string | null = null;

      if (appRes.status === 'fulfilled') {
        setAppState(appRes.value);
        prevAppPhaseRef.current = appRes.value.phase;
        if (appRes.value.updateAvailable && appRes.value.latestRelease) {
          notes.push(`WebUI ${appRes.value.latestRelease.tag}`);
        }
      } else {
        anyError = appRes.reason instanceof Error ? appRes.reason.message : '检查 WebUI 失败';
      }

      if (coreRes.status === 'fulfilled') {
        setCoreState(coreRes.value);
        prevCorePhaseRef.current = coreRes.value.phase;
        if (coreRes.value.updateAvailable && coreRes.value.latestRelease) {
          notes.push(`内核 ${coreRes.value.latestRelease.tag}`);
        }
      } else {
        anyError = coreRes.reason instanceof Error ? coreRes.reason.message : '检查内核失败';
      }

      if (notes.length > 0) {
        pushToast(`发现新版本：${notes.join(' · ')}`, 'success');
      } else if (anyError) {
        pushToast(anyError, 'error');
      } else {
        pushToast('WebUI 与 Concord 内核均已是最新版本', 'info');
      }
      void refreshCoreState();
    } finally {
      setCheckingAll(false);
    }
  };

  const handleApplyApp = async (tag?: string) => {
    try {
      const next = await api.applyAppUpdate(tag);
      setAppState(next);
      prevAppPhaseRef.current = next.phase;
      pushToast(tag ? `开始安装 WebUI ${tag}...` : '开始更新 Concord WebUI...', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '启动 WebUI 更新失败', 'error');
    }
  };

  const handleRollbackApp = async (target: 'backup' | 'bundled') => {
    setRollingBack('app');
    try {
      const next = await api.rollbackAppUpdate(target);
      setAppState(next);
      prevAppPhaseRef.current = next.phase;
      if (next.phase === 'restarting') {
        setWaitingReload(true);
        pushToast(next.message || '正在回滚并重启 WebUI...', 'info');
      } else {
        pushToast(next.message || 'WebUI 版本已切换', 'success');
        void refreshCoreState();
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '回滚失败', 'error');
    } finally {
      setRollingBack(null);
    }
  };

  const handleApplyCore = async (tag?: string) => {
    try {
      const next = await api.applyCoreUpdate(tag);
      setCoreState(next);
      prevCorePhaseRef.current = next.phase;
      pushToast(tag ? `开始安装内核 ${tag}...` : '开始更新 Concord 内核...', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '启动内核更新失败', 'error');
    }
  };

  const handleRollbackCore = async (target: 'backup' | 'bundled') => {
    setRollingBack('core');
    try {
      const next = await api.rollbackCoreUpdate(target);
      setCoreState(next);
      prevCorePhaseRef.current = next.phase;
      pushToast(next.message || '内核版本已切换', 'success');
      void refreshCoreState();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '回滚失败', 'error');
    } finally {
      setRollingBack(null);
    }
  };

  const handleSaveMirror = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateServerSettings({ githubProxyUrl: mirrorDraft.trim() });
      pushToast(mirrorDraft.trim() ? '加速镜像已保存' : '已清除加速镜像', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存失败', 'error');
    }
  };

  const patchSettings = async (
    patch: Parameters<typeof updateServerSettings>[0],
    successMsg: string
  ) => {
    try {
      await updateServerSettings(patch);
      pushToast(successMsg, 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存设置失败', 'error');
    }
  };

  const handleCopyDockerCmd = async () => {
    const ok = await copyToClipboard(DOCKER_UPGRADE_CMD);
    pushToast(ok ? '已复制 Docker 升级命令' : '复制失败', ok ? 'success' : 'error');
  };

  const appCurrent =
    appState?.currentReleaseTag || (coreStatus?.appVersion ? `v${coreStatus.appVersion}` : '未知');
  const appLatest = appState?.latestRelease;
  const appAvail = Boolean(appState?.updateAvailable);
  const appCanOnline = Boolean(appState?.supported && !appState?.disabled && appLatest?.downloadUrl);

  const coreCurrent =
    coreState?.currentReleaseTag ||
    coreStatus?.releaseTag ||
    concordVersion?.version ||
    coreStatus?.version ||
    '未知';
  const coreLatest = coreState?.latestRelease;
  const coreAvail = Boolean(coreState?.updateAvailable);
  const coreCanOnline = Boolean(coreState?.supported && coreLatest?.downloadUrl);

  const toggleDrawer = (tab: Exclude<DrawerTab, null>) =>
    setDrawer((cur) => (cur === tab ? null : tab));

  const renderProgressBanner = (
    label: string,
    phase: CoreUpdatePhase,
    message: string,
    progress: number,
    dl: number,
    total: number,
    forceReloading = false
  ) => {
    const active = forceReloading || ACTIVE_PHASES.has(phase);
    const isErr = !forceReloading && phase === 'error';
    const isOk = !forceReloading && phase === 'success';
    return (
      <div
        className={`rounded-2xl border px-3.5 py-2.5 space-y-1.5 text-xs ${
          isErr
            ? 'bg-rose-500/8 border-rose-500/25 text-rose-700 dark:text-rose-300'
            : isOk
              ? 'bg-emerald-500/8 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
              : 'bg-[var(--md-surface-low)] border-[var(--md-primary)]/40 text-[var(--md-text)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            {active ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--md-primary)] shrink-0" />
            ) : isOk ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="font-semibold shrink-0">
              {label} · {forceReloading ? '等待恢复' : PHASE_LABELS[phase]}
            </span>
            <span className={`opacity-85 ${isErr ? 'break-words' : 'truncate'}`}>
              {forceReloading ? '正在原地热重启，就绪后自动刷新页面...' : message}
            </span>
          </div>
          {phase === 'downloading' && !forceReloading && (
            <span className="font-mono text-[11px] tabular-nums shrink-0">
              {formatBytes(dl)}
              {total > 0 ? ` / ${formatBytes(total)}` : ''}
              {progress > 0 ? ` · ${progress}%` : ''}
            </span>
          )}
        </div>
        {active && (
          <div className="h-1 w-full rounded-full bg-[var(--md-surface-high)] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                phase === 'downloading' && progress > 0 && !forceReloading ? '' : 'animate-pulse w-2/3'
              }`}
              style={{
                backgroundColor: 'var(--md-primary)',
                width:
                  forceReloading || phase === 'restarting'
                    ? '96%'
                    : phase === 'downloading' && progress > 0
                      ? `${progress}%`
                      : phase === 'verifying'
                        ? '80%'
                        : phase === 'testing'
                          ? '88%'
                          : phase === 'installing'
                            ? '94%'
                            : '35%',
              }}
            />
          </div>
        )}
      </div>
    );
  };

  const anyAutoUpdate = Boolean(serverSettings?.autoUpdateApp || serverSettings?.autoUpdateCore);

  return (
    <section className="md-card p-5 space-y-3.5">
      {/* Compact Unified Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <ArrowUpCircle className="w-4 h-4 text-[var(--md-primary)]" />
          <h2 className="text-base font-semibold">版本与更新</h2>
          {appAvail || coreAvail ? (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
              {appAvail && coreAvail ? '2 项可更新' : '有新版本'}
            </span>
          ) : appState?.lastCheckedAt || coreState?.lastCheckedAt ? (
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--md-surface-low)] text-[var(--md-text-muted)]">
              均已最新
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => void handleCheckAll()}
            disabled={checkingAll || appBusy || coreBusy || Boolean(rollingBack) || waitingReload}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingAll ? 'animate-spin' : ''}`} />
            检查更新
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer('prefs')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border cursor-pointer transition-colors"
            style={
              drawer === 'prefs'
                ? {
                    backgroundColor: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                    borderColor: 'var(--md-primary)',
                  }
                : {
                    backgroundColor: 'var(--md-surface-low)',
                    borderColor: 'var(--md-outline-variant)',
                    color: 'var(--md-text-muted)',
                  }
            }
            title="自动更新策略与 GitHub 镜像加速"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>更新策略{anyAutoUpdate ? ' · 自动' : ''}</span>
          </button>
        </div>
      </div>

      {/* On-demand Live Progress Banners */}
      {(waitingReload ||
        (appState && (appBusy || appState.phase === 'success' || appState.phase === 'error'))) &&
        renderProgressBanner(
          'WebUI',
          appState?.phase || 'restarting',
          appState?.message || '',
          appState?.progress || 0,
          appState?.downloadedBytes || 0,
          appState?.totalBytes || 0,
          waitingReload
        )}
      {coreState &&
        (coreBusy || coreState.phase === 'success' || coreState.phase === 'error') &&
        renderProgressBanner(
          '内核',
          coreState.phase,
          coreState.message,
          coreState.progress,
          coreState.downloadedBytes,
          coreState.totalBytes
        )}

      {/* Side-by-Side Compact Version Cards (WebUI + Concord Core) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Concord WebUI Tile */}
        <div
          className="rounded-2xl border p-4 flex flex-col justify-between gap-3"
          style={
            appAvail
              ? {
                  backgroundColor:
                    'color-mix(in srgb, var(--md-primary-container) 30%, var(--md-surface-low))',
                  borderColor: 'color-mix(in srgb, var(--md-primary) 40%, transparent)',
                }
              : {
                  backgroundColor: 'var(--md-surface-low)',
                  borderColor: 'var(--md-outline-variant)',
                }
          }
        >
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Package className="w-3.5 h-3.5 text-[var(--md-primary)] shrink-0" />
                <span className="text-sm font-semibold truncate">Concord WebUI</span>
              </div>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[var(--md-text-muted)] shrink-0">
                {appState?.appSource === 'managed' ? '热更新' : '镜像内置'}
              </span>
            </div>

            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="text-lg font-bold font-mono tracking-tight">{appCurrent}</span>
              {appLatest && (
                <span className="text-xs font-mono text-[var(--md-text-muted)]">
                  {appAvail ? `→ ${appLatest.tag}` : `最新 ${appLatest.tag}`}
                </span>
              )}
              {safeExternalHttpUrl(appLatest?.htmlUrl) && (
                <a
                  href={safeExternalHttpUrl(appLatest?.htmlUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] text-[var(--md-primary)] hover:underline inline-flex items-center gap-0.5"
                >
                  日志 <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </div>

            <div className="text-[11px] text-[var(--md-text-muted)] flex items-center gap-2 flex-wrap">
              {coreStatus && (
                <span className="font-mono">
                  {coreStatus.platform}/{coreStatus.arch}
                </span>
              )}
              {appLatest?.publishedAt && <span>· {formatRelativeTime(appLatest.publishedAt)}</span>}
              {appLatest?.assetSize ? <span>· {formatBytes(appLatest.assetSize)}</span> : null}
              {appLatest?.downloadUrl && (
                <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck className="w-3 h-3" /> SHA-256
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-[var(--md-outline-variant)]/60">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => toggleDrawer('appHistory')}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
              >
                <History className="w-3 h-3" />
                版本{appState?.availableReleases?.length ? ` (${appState.availableReleases.length})` : ''}
              </button>
              <button
                type="button"
                onClick={() => toggleDrawer('docker')}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
              >
                <Container className="w-3 h-3" />
                Docker
              </button>
              {appState?.hasBackup && !appState.disabled && appState.supported && (
                <button
                  type="button"
                  disabled={appBusy || Boolean(rollingBack) || waitingReload}
                  onClick={() => void handleRollbackApp('backup')}
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer disabled:opacity-50"
                  title="回滚上一版本"
                >
                  <RotateCcw className="w-3 h-3" />
                  回滚
                </button>
              )}
              {appState?.appSource === 'managed' && !appState.disabled && appState.supported && (
                <button
                  type="button"
                  disabled={appBusy || Boolean(rollingBack) || waitingReload}
                  onClick={() => void handleRollbackApp('bundled')}
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer disabled:opacity-50"
                  title={`恢复镜像内置 (${appState.bundledVersion})`}
                >
                  <RotateCcw className="w-3 h-3" />
                  内置版
                </button>
              )}
            </div>

            {appCanOnline && appLatest ? (
              <button
                type="button"
                onClick={() => void handleApplyApp()}
                disabled={appBusy || Boolean(rollingBack) || waitingReload}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                style={
                  appAvail
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : {
                        backgroundColor: 'var(--md-surface)',
                        color: 'var(--md-text)',
                        border: '1px solid var(--md-outline-variant)',
                      }
                }
              >
                {appBusy || waitingReload ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Download className="w-3 h-3" />
                )}
                {appAvail ? `更新 ${appLatest.tag}` : '重装'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => toggleDrawer('docker')}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                style={
                  appAvail
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : {
                        backgroundColor: 'var(--md-surface)',
                        color: 'var(--md-text-muted)',
                        border: '1px solid var(--md-outline-variant)',
                      }
                }
              >
                <Container className="w-3 h-3" />
                {appAvail ? 'Docker 升级' : '镜像升级'}
              </button>
            )}
          </div>
        </div>

        {/* Concord Core Tile */}
        <div
          className="rounded-2xl border p-4 flex flex-col justify-between gap-3"
          style={
            coreAvail
              ? {
                  backgroundColor:
                    'color-mix(in srgb, var(--md-primary-container) 30%, var(--md-surface-low))',
                  borderColor: 'color-mix(in srgb, var(--md-primary) 40%, transparent)',
                }
              : {
                  backgroundColor: 'var(--md-surface-low)',
                  borderColor: 'var(--md-outline-variant)',
                }
          }
        >
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <ArrowUpCircle className="w-3.5 h-3.5 text-[var(--md-primary)] shrink-0" />
                <span className="text-sm font-semibold truncate">Concord 内核</span>
              </div>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[var(--md-text-muted)] shrink-0">
                {(coreState?.binarySource || coreStatus?.binarySource) === 'managed'
                  ? '热更新'
                  : '镜像内置'}
              </span>
            </div>

            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="text-lg font-bold font-mono tracking-tight">{coreCurrent}</span>
              {coreLatest && (
                <span className="text-xs font-mono text-[var(--md-text-muted)]">
                  {coreAvail ? `→ ${coreLatest.tag}` : `最新 ${coreLatest.tag}`}
                </span>
              )}
              {safeExternalHttpUrl(coreLatest?.htmlUrl) && (
                <a
                  href={safeExternalHttpUrl(coreLatest?.htmlUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] text-[var(--md-primary)] hover:underline inline-flex items-center gap-0.5"
                >
                  日志 <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </div>

            <div className="text-[11px] text-[var(--md-text-muted)] flex items-center gap-2 flex-wrap">
              {coreState?.targetAssetSuffix && (
                <span className="font-mono truncate max-w-[170px]">
                  {coreState.targetAssetSuffix}
                </span>
              )}
              {coreLatest?.assetSize ? <span>· {formatBytes(coreLatest.assetSize)}</span> : null}
              {(coreLatest?.sha256SumsUrl || coreLatest?.assetDigest) && (
                <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck className="w-3 h-3" /> SHA-256
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap pt-2 border-t border-[var(--md-outline-variant)]/60">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => toggleDrawer('coreHistory')}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
              >
                <History className="w-3 h-3" />
                版本{coreState?.availableReleases?.length ? ` (${coreState.availableReleases.length})` : ''}
              </button>
              {coreState?.hasBackup && (
                <button
                  type="button"
                  disabled={coreBusy || Boolean(rollingBack)}
                  onClick={() => void handleRollbackCore('backup')}
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer disabled:opacity-50"
                  title={`回滚上一版${coreState.backupReleaseTag ? ` (${coreState.backupReleaseTag})` : ''}`}
                >
                  <RotateCcw className="w-3 h-3" />
                  回滚
                </button>
              )}
              {coreState?.binarySource === 'managed' && (
                <button
                  type="button"
                  disabled={coreBusy || Boolean(rollingBack)}
                  onClick={() => void handleRollbackCore('bundled')}
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer disabled:opacity-50"
                  title={`恢复镜像内置${coreState.bundledReleaseTag ? ` (${coreState.bundledReleaseTag})` : ''}`}
                >
                  <RotateCcw className="w-3 h-3" />
                  内置版
                </button>
              )}
            </div>

            {coreCanOnline && coreLatest && (
              <button
                type="button"
                onClick={() => void handleApplyCore()}
                disabled={coreBusy || Boolean(rollingBack)}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                style={
                  coreAvail
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : {
                        backgroundColor: 'var(--md-surface)',
                        color: 'var(--md-text)',
                        border: '1px solid var(--md-outline-variant)',
                      }
                }
              >
                {coreBusy ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Download className="w-3 h-3" />
                )}
                {coreAvail ? `更新 ${coreLatest.tag}` : '重装'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Drawer: Auto-Update & GitHub Mirror Preferences */}
      {drawer === 'prefs' && (
        <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Auto-update WebUI */}
            <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium truncate">自动更新 WebUI</span>
                <select
                  value={serverSettings?.autoUpdateAppIntervalHours ?? 24}
                  onChange={(e) => {
                    const hours = Number(e.target.value);
                    void patchSettings(
                      { autoUpdateAppIntervalHours: hours },
                      `WebUI 检测周期已设为每 ${hours} 小时`
                    );
                  }}
                  className="px-2 py-0.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-[11px] outline-none cursor-pointer"
                >
                  {APP_INTERVAL_OPTIONS.map((o) => (
                    <option key={o.hours} value={o.hours}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(serverSettings?.autoUpdateApp)}
                disabled={Boolean(appState?.disabled || !appState?.supported)}
                onClick={() => {
                  const next = !serverSettings?.autoUpdateApp;
                  void patchSettings({ autoUpdateApp: next }, `WebUI 自动更新已${next ? '开启' : '关闭'}`);
                }}
                className={`w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center cursor-pointer disabled:opacity-40 ${
                  serverSettings?.autoUpdateApp
                    ? 'justify-end bg-[var(--md-primary)]'
                    : 'justify-start bg-[var(--md-outline)]'
                }`}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
              </button>
            </div>

            {/* Auto-update Core */}
            <div className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)]">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium truncate">自动更新内核</span>
                <select
                  value={serverSettings?.autoUpdateCoreIntervalHours ?? 12}
                  onChange={(e) => {
                    const hours = Number(e.target.value);
                    void patchSettings(
                      { autoUpdateCoreIntervalHours: hours },
                      `内核检测周期已设为每 ${hours} 小时`
                    );
                  }}
                  className="px-2 py-0.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-[11px] outline-none cursor-pointer"
                >
                  {CORE_INTERVAL_OPTIONS.map((o) => (
                    <option key={o.hours} value={o.hours}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(serverSettings?.autoUpdateCore)}
                onClick={() => {
                  const next = !serverSettings?.autoUpdateCore;
                  void patchSettings({ autoUpdateCore: next }, `内核自动更新已${next ? '开启' : '关闭'}`);
                }}
                className={`w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center cursor-pointer ${
                  serverSettings?.autoUpdateCore
                    ? 'justify-end bg-[var(--md-primary)]'
                    : 'justify-start bg-[var(--md-outline)]'
                }`}
              >
                <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none shrink-0 text-[11px]">
              <input
                type="checkbox"
                checked={serverSettings?.coreUpdateUseProxy ?? true}
                onChange={(e) => {
                  const next = e.target.checked;
                  void patchSettings(
                    { coreUpdateUseProxy: next },
                    `已${next ? '启用' : '关闭'}优先经 Concord 代理访问 GitHub`
                  );
                }}
                className="accent-[var(--md-primary)] cursor-pointer"
              />
              <span>优先经 Concord 代理访问 GitHub</span>
            </label>

            <form
              onSubmit={(e) => void handleSaveMirror(e)}
              className="flex-1 flex items-center gap-2"
            >
              <input
                type="url"
                value={mirrorDraft}
                onChange={(e) => setMirrorDraft(e.target.value)}
                placeholder="可选：GitHub 加速前缀，如 https://gh-proxy.com/"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer shrink-0"
              >
                保存
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Collapsible Drawer: Docker Upgrade Command */}
      {drawer === 'docker' && (
        <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-medium">
              Docker 镜像升级（拉取新版镜像后自动优先于旧热更新包）
            </span>
            <button
              type="button"
              onClick={() => void handleCopyDockerCmd()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[var(--md-primary)] cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              复制命令
            </button>
          </div>
          <pre className="px-3 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] font-mono overflow-x-auto">
            {DOCKER_UPGRADE_CMD}
          </pre>
        </div>
      )}

      {/* Collapsible Drawer: WebUI or Core Release History */}
      {(drawer === 'appHistory' || drawer === 'coreHistory') && (
        <div className="space-y-2">
          {(() => {
            const isApp = drawer === 'appHistory';
            const list = isApp ? appState?.availableReleases || [] : coreState?.availableReleases || [];
            const currentTag = isApp ? appState?.currentReleaseTag : coreState?.currentReleaseTag;
            const allowSwitch = isApp
              ? Boolean(appState?.supported && !appState?.disabled)
              : Boolean(coreState?.supported);

            if (list.length === 0) {
              return (
                <div className="text-xs text-[var(--md-text-muted)] py-3 text-center rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
                  暂无历史版本，请先点击右上角「检查更新」
                </div>
              );
            }

            return list.map((rel) => {
              const isCurrent = Boolean(currentTag && currentTag === rel.tag);
              return (
                <div
                  key={`${drawer}-${rel.tag}`}
                  className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-semibold font-mono">{rel.tag}</span>
                      {rel.prerelease && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
                          Pre
                        </span>
                      )}
                      {isCurrent && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                          当前
                        </span>
                      )}
                      <span className="text-[11px] text-[var(--md-text-muted)]">
                        {rel.publishedAt ? formatRelativeTime(rel.publishedAt) : ''}
                        {rel.assetSize ? ` · ${formatBytes(rel.assetSize)}` : ''}
                      </span>
                    </div>
                    {rel.body && (
                      <p className="text-[11px] text-[var(--md-text-muted)] line-clamp-1">
                        {rel.body}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {safeExternalHttpUrl(rel.htmlUrl) && (
                      <a
                        href={safeExternalHttpUrl(rel.htmlUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)]"
                        title="在 GitHub 查看"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                    {rel.downloadUrl && allowSwitch ? (
                      <button
                        type="button"
                        disabled={appBusy || coreBusy || Boolean(rollingBack) || waitingReload}
                        onClick={() =>
                          void (isApp ? handleApplyApp(rel.tag) : handleApplyCore(rel.tag))
                        }
                        className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-50"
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
                        {isCurrent ? '重装' : '切换'}
                      </button>
                    ) : isApp && !rel.downloadUrl ? (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[var(--md-text-muted)]">
                        仅镜像
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            });
          })()}
        </div>
      )}
    </section>
  );
};
