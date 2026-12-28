import React, { useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpCircle,
  FileCode2,
  Globe,
  LayoutDashboard,
  ListFilter,
  Moon,
  MoreHorizontal,
  Power,
  Radar,
  ScrollText,
  Settings,
  Sun,
} from 'lucide-react';
import { prefetchNavPage } from '../App';
import { useApp } from '../store/appStore';
import { useTraffic } from '../store/telemetryStore';
import type { NavPage } from '../types';
import { formatSpeed } from '../utils/format';

const SidebarTrafficPill: React.FC = React.memo(() => {
  const { current } = useTraffic();
  return (
    <div className="px-3 py-2 rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs tabular-nums">
      <div className="flex items-center justify-between text-[var(--md-text-muted)]">
        <span>下行</span>
        <span className="font-semibold text-[var(--md-text)]">{formatSpeed(current.down)}</span>
      </div>
      <div className="flex items-center justify-between text-[var(--md-text-muted)] mt-1">
        <span>上行</span>
        <span className="font-semibold text-emerald-600 dark:text-emerald-400">
          {formatSpeed(current.up)}
        </span>
      </div>
    </div>
  );
});

interface NavItem {
  id: NavPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: '仪表盘', icon: LayoutDashboard },
  { id: 'proxies', label: '代理', icon: Globe },
  { id: 'profiles', label: '配置', icon: FileCode2 },
  { id: 'connections', label: '连接', icon: Activity },
  { id: 'rules', label: '规则', icon: ListFilter },
  { id: 'dns', label: 'DNS 诊断', icon: Radar },
  { id: 'logs', label: '日志', icon: ScrollText },
  { id: 'settings', label: '设置', icon: Settings },
];

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    page,
    setPage,
    theme,
    setTheme,
    features,
    coreStatus,
    concordVersion,
    concordConnected,
    connSettings,
    isStaticExternalUi,
    isDemoMode,
    api,
    refreshCoreState,
    pushToast,
  } = useApp();

  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);

  const visibleNavItems = useMemo(
    () =>
      NAV_ITEMS.filter((item) => {
        if (item.id === 'dns' && !features.dnsQuery) return false;
        if (item.id === 'profiles' && isStaticExternalUi) return false;
        return true;
      }),
    [features.dnsQuery, isStaticExternalUi]
  );

  const mobilePrimaryItems = visibleNavItems.slice(0, 4);
  const mobileOverflowItems = visibleNavItems.slice(4);
  const isOverflowActive = mobileOverflowItems.some((item) => item.id === page);

  const toggleThemeQuick = () => {
    const isDark = document.documentElement.classList.contains('dark');
    setTheme(isDark ? 'light' : 'dark');
  };

  const handleQuickCoreToggle = async () => {
    if (connSettings.mode !== 'managed') {
      setPage('settings');
      return;
    }
    try {
      if (coreStatus?.running) {
        await api.stopCore();
        pushToast('Concord 内核已停止', 'info');
      } else {
        await api.startCore();
        pushToast('正在启动 Concord Rust 内核...', 'success');
      }
      await refreshCoreState();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '操作失败', 'error');
    }
  };

  const currentNav = visibleNavItems.find((n) => n.id === page) ?? visibleNavItems[0];
  const isRunning = connSettings.mode === 'managed' ? Boolean(coreStatus?.running) : concordConnected;
  const hideDemoBadge = useMemo(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('clean') === '1',
    []
  );

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--md-bg)] text-[var(--md-text)]">
      {/* Desktop Material You Navigation Rail / Sidebar */}
      <aside className="hidden md:flex flex-col w-[236px] shrink-0 bg-[var(--md-surface-low)] border-r border-[var(--md-outline-variant)] p-3.5 select-none">
        {/* Brand Header */}
        <div className="flex items-center gap-3 px-2.5 py-2 mb-4">
          <div
            className="w-10 h-10 rounded-[14px] flex items-center justify-center shadow-sm shrink-0"
            style={{
              backgroundColor: 'var(--md-primary)',
              color: 'var(--md-on-primary)',
            }}
          >
            <svg viewBox="0 0 32 32" className="w-5 h-5" fill="none">
              <path
                d="M16 4L26.5 10V22L16 28L5.5 22V10L16 4Z"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinejoin="round"
              />
              <circle cx="16" cy="16" r="3.5" fill="currentColor" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-[15px] tracking-tight leading-tight flex items-center gap-1.5">
              <span>Concord</span>
              <span
                className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full uppercase"
                style={{
                  backgroundColor: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }}
              >
                Rust
              </span>
            </div>
            <div className="text-[11px] text-[var(--md-text-muted)] truncate mt-0.5">
              {concordVersion?.version
                ? `Core ${concordVersion.version}`
                : coreStatus?.version || 'FlClash Rust WebUI'}
            </div>
          </div>
        </div>

        {/* Navigation Pills */}
        <nav className="flex-1 flex flex-col gap-1 overflow-y-auto">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = page === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setPage(item.id)}
                onMouseEnter={() => prefetchNavPage(item.id)}
                onFocus={() => prefetchNavPage(item.id)}
                className={`group flex items-center gap-3 px-3.5 py-2.5 rounded-full text-sm font-medium transition-all cursor-pointer ${
                  active
                    ? 'shadow-xs'
                    : 'text-[var(--md-text-muted)] hover:bg-[var(--md-surface-high)] hover:text-[var(--md-text)]'
                }`}
                style={
                  active
                    ? {
                        backgroundColor: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : undefined
                }
              >
                <Icon className="w-[18px] h-[18px] shrink-0" />
                <span className="flex-1 text-left">{item.label}</span>
                {item.id === 'settings' &&
                  connSettings.mode === 'managed' &&
                  (coreStatus?.coreUpdateAvailable || coreStatus?.appUpdateAvailable) && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      有更新
                    </span>
                  )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Live Traffic & Core Toggle Pill (isolated subscriber) */}
        <div className="mt-3 pt-3 border-t border-[var(--md-outline-variant)] space-y-2.5">
          <SidebarTrafficPill />

          <div className="flex items-center gap-2">
            <button
              onClick={handleQuickCoreToggle}
              className="flex-1 flex items-center justify-center gap-2 px-3 py-2.5 rounded-2xl text-xs font-semibold transition-all cursor-pointer"
              style={
                isRunning
                  ? {
                      backgroundColor: 'var(--md-primary)',
                      color: 'var(--md-on-primary)',
                    }
                  : {
                      backgroundColor: 'var(--md-surface-high)',
                      color: 'var(--md-text)',
                    }
              }
              title={connSettings.mode === 'managed' ? '启动 / 停止 Concord 内核' : '查看连接设置'}
            >
              <Power className="w-3.5 h-3.5" />
              <span>
                {isRunning
                  ? concordConnected
                    ? '运行中'
                    : '启动中'
                  : connSettings.mode === 'remote'
                    ? '未连接'
                    : '已停止'}
              </span>
            </button>

            <button
              onClick={toggleThemeQuick}
              className="p-2.5 rounded-2xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] cursor-pointer"
              title={`切换亮暗色模式 (当前: ${theme})`}
            >
              <Sun className="w-4 h-4 hidden dark:block" />
              <Moon className="w-4 h-4 block dark:hidden" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Top Bar */}
        <header className="h-14 shrink-0 px-4 md:px-7 flex items-center justify-between border-b border-[var(--md-outline-variant)] bg-[var(--md-bg)]/85 backdrop-blur-md">
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-semibold tracking-tight">{currentNav.label}</h1>
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-full ${
                concordConnected
                  ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  concordConnected ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              {concordConnected
                ? 'Concord 已连接'
                : connSettings.mode === 'managed' && coreStatus && !coreStatus.binaryAvailable
                  ? '未检测到内核二进制'
                  : '等待内核连接'}
            </span>
            {isDemoMode && !hideDemoBadge && (
              <a
                href="https://github.com/frankie1024/Concord-WebUI"
                target="_blank"
                rel="noopener noreferrer"
                className="hidden sm:inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-[var(--md-primary-container)] text-[var(--md-on-primary-container)] hover:opacity-90 transition-opacity"
                title="交互式模拟数据演示，查看 GitHub 仓库"
              >
                在线演示 · Mock
              </a>
            )}
          </div>

          <div className="flex items-center gap-2">
            {connSettings.mode === 'managed' &&
              (coreStatus?.coreUpdateAvailable || coreStatus?.appUpdateAvailable) && (
                <button
                  onClick={() => setPage('settings')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 hover:bg-emerald-500/20 transition-colors cursor-pointer"
                  title="前往设置页查看可用更新"
                >
                  <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">
                    {coreStatus?.appUpdateAvailable && coreStatus?.coreUpdateAvailable
                      ? 'WebUI 与内核可更新'
                      : coreStatus?.appUpdateAvailable
                        ? `WebUI 可更新 ${coreStatus.latestAppTag || ''}`
                        : `内核可更新 ${coreStatus?.latestCoreTag || ''}`}
                  </span>
                  <span className="sm:hidden">有更新</span>
                </button>
              )}

            {coreStatus?.activeProfileName && connSettings.mode === 'managed' && (
              <button
                onClick={() => setPage('profiles')}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                <span className="max-w-[160px] truncate">{coreStatus.activeProfileName}</span>
              </button>
            )}

            <button
              onClick={toggleThemeQuick}
              className="md:hidden p-2 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-[var(--md-text-muted)] cursor-pointer"
              aria-label="切换主题"
            >
              <Sun className="w-4 h-4 hidden dark:block" />
              <Moon className="w-4 h-4 block dark:hidden" />
            </button>
          </div>
        </header>

        {/* Scrollable Page Viewport */}
        <main className="flex-1 overflow-y-auto px-4 md:px-7 py-5 pb-24 md:pb-8">
          <div className="max-w-[1380px] mx-auto">{children}</div>
        </main>
      </div>

      {/* Mobile Overflow Menu */}
      {mobileMoreOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-black/25 backdrop-blur-[1px]"
          onClick={() => setMobileMoreOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed bottom-20 right-3 w-48 rounded-3xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] shadow-2xl p-2 space-y-1"
          >
            {mobileOverflowItems.map((item) => {
              const Icon = item.icon;
              const active = page === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setPage(item.id);
                    setMobileMoreOpen(false);
                  }}
                  className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl text-xs font-semibold transition-colors cursor-pointer"
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }
                      : { color: 'var(--md-text)' }
                  }
                >
                  <Icon className="w-4 h-4" />
                  <span className="flex-1 text-left">{item.label}</span>
                  {item.id === 'settings' &&
                    connSettings.mode === 'managed' &&
                    (coreStatus?.coreUpdateAvailable || coreStatus?.appUpdateAvailable) && (
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                    )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Mobile Bottom Material Navigation Bar */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-[var(--md-surface)]/95 backdrop-blur-md border-t border-[var(--md-outline-variant)] px-2 flex items-center justify-around">
        {mobilePrimaryItems.map((item) => {
          const Icon = item.icon;
          const active = page === item.id;
          return (
            <button
              key={item.id}
              onClick={() => {
                setPage(item.id);
                setMobileMoreOpen(false);
              }}
              className="flex flex-col items-center justify-center gap-0.5 min-w-[54px] py-1 cursor-pointer"
            >
              <span
                className="px-3.5 py-1 rounded-full transition-colors"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : { color: 'var(--md-text-muted)' }
                }
              >
                <Icon className="w-4 h-4" />
              </span>
              <span
                className={`text-[10px] font-medium ${
                  active ? 'text-[var(--md-text)]' : 'text-[var(--md-text-muted)]'
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
        <button
          onClick={() => setMobileMoreOpen((v) => !v)}
          className="flex flex-col items-center justify-center gap-0.5 min-w-[54px] py-1 cursor-pointer"
        >
          <span
            className="relative px-3.5 py-1 rounded-full transition-colors"
            style={
              isOverflowActive || mobileMoreOpen
                ? {
                    backgroundColor: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                  }
                : { color: 'var(--md-text-muted)' }
            }
          >
            <MoreHorizontal className="w-4 h-4" />
            {connSettings.mode === 'managed' &&
              (coreStatus?.coreUpdateAvailable || coreStatus?.appUpdateAvailable) && (
                <span className="absolute top-0.5 right-2 w-1.5 h-1.5 rounded-full bg-emerald-500" />
              )}
          </span>
          <span
            className={`text-[10px] font-medium ${
              isOverflowActive || mobileMoreOpen
                ? 'text-[var(--md-text)]'
                : 'text-[var(--md-text-muted)]'
            }`}
          >
            更多
          </span>
        </button>
      </nav>
    </div>
  );
};
