import React, { useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Cpu,
  Globe,
  Play,
  RefreshCw,
  Shield,
  Square,
  Terminal,
  Trash2,
  Wifi,
  Zap,
} from 'lucide-react';
import { NetCheckCard } from '../components/NetCheckCard';
import { SparklineChart } from '../components/SparklineChart';
import { TrafficStatsCard } from '../components/TrafficStatsCard';
import { useApp } from '../store/appStore';
import { formatBytes, formatSpeed, formatUptime } from '../utils/format';

const OUTBOUND_MODES = [
  { id: 'rule', label: '规则', desc: '按分流规则智能路由' },
  { id: 'global', label: '全局', desc: '所有流量走代理节点' },
  { id: 'direct', label: '直连', desc: '所有流量直接连接' },
] as const;

export const DashboardPage: React.FC = () => {
  const {
    api,
    coreStatus,
    concordVersion,
    concordConfig,
    concordConnected,
    connSettings,
    features,
    trafficHistory,
    currentTraffic,
    memoryInUse,
    connectionsSummary,
    refreshCoreState,
    updateConcordConfig,
    pushToast,
    setPage,
  } = useApp();

  const [busyAction, setBusyAction] = useState<string | null>(null);

  const runCoreAction = async (action: 'start' | 'stop' | 'restart') => {
    setBusyAction(action);
    try {
      if (action === 'start') {
        await api.startCore();
        pushToast('Concord 内核已启动', 'success');
      } else if (action === 'stop') {
        await api.stopCore();
        pushToast('Concord 内核已停止', 'info');
      } else {
        await api.restartCore();
        pushToast('Concord 内核已重启', 'success');
      }
      await refreshCoreState();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '操作失败', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleModeChange = async (mode: string) => {
    try {
      await updateConcordConfig({ mode });
      pushToast(`已切换到 ${mode.toUpperCase()} 模式`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换模式失败', 'error');
    }
  };

  const handleToggle = async (
    key: 'allow-lan' | 'ipv6' | 'tcp-concurrent' | 'tun',
    nextVal: boolean
  ) => {
    try {
      if (key === 'tun') {
        await updateConcordConfig({
          tun: { ...(concordConfig?.tun || {}), enable: nextVal },
        });
      } else {
        await updateConcordConfig({ [key]: nextVal });
      }
      pushToast('运行时配置已更新', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新配置失败', 'error');
    }
  };

  const handleFlushFakeIp = async () => {
    try {
      await api.flushFakeIpCache();
      pushToast('Fake-IP 缓存已清空', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '清空缓存失败', 'error');
    }
  };

  const activeMode = (concordConfig?.mode || 'rule').toLowerCase();

  return (
    <div className="space-y-4">
      {/* Row 1: Core Status Hero Card + Outbound Mode Card (FlClash Bento Top) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Core Status Hero Card */}
        <section className="lg:col-span-7 md-card p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5">
              <div
                className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }}
              >
                <Zap className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base font-semibold">Concord Rust 内核</h2>
                  <span
                    className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                      concordConnected
                        ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                        : 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {concordConnected ? '在线运行' : coreStatus?.running ? '启动中' : '未运行'}
                  </span>
                </div>
                <p className="text-xs text-[var(--md-text-muted)] mt-1">
                  {concordVersion?.version
                    ? `版本 ${concordVersion.version}`
                    : coreStatus?.version || 'concord-net/concord (Rust)'}
                  {coreStatus?.running && coreStatus.uptimeSeconds > 0
                    ? ` · 已运行 ${formatUptime(coreStatus.uptimeSeconds)}`
                    : ''}
                  {coreStatus?.pid ? ` · PID ${coreStatus.pid}` : ''}
                </p>
              </div>
            </div>

            {connSettings.mode === 'managed' && (
              <div className="flex items-center gap-1.5">
                {coreStatus?.running ? (
                  <>
                    <button
                      onClick={() => runCoreAction('restart')}
                      disabled={busyAction !== null}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] border border-[var(--md-outline-variant)] cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'restart' ? 'animate-spin' : ''}`} />
                      重启
                    </button>
                    <button
                      onClick={() => runCoreAction('stop')}
                      disabled={busyAction !== null}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-rose-500/12 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 cursor-pointer disabled:opacity-50"
                    >
                      <Square className="w-3.5 h-3.5" />
                      停止
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => runCoreAction('start')}
                    disabled={busyAction !== null || coreStatus?.binaryAvailable === false}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--md-primary)',
                      color: 'var(--md-on-primary)',
                    }}
                  >
                    <Play className="w-3.5 h-3.5" />
                    启动内核
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Info strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <div className="rounded-2xl bg-[var(--md-surface-low)] px-3.5 py-2.5">
              <div className="text-[11px] text-[var(--md-text-muted)]">混合代理端口</div>
              <div className="text-sm font-semibold tabular-nums mt-0.5">
                {concordConfig?.['mixed-port'] || concordConfig?.port || '7890'}
              </div>
            </div>
            <div className="rounded-2xl bg-[var(--md-surface-low)] px-3.5 py-2.5">
              <div className="text-[11px] text-[var(--md-text-muted)]">控制接口</div>
              <div className="text-sm font-semibold tabular-nums mt-0.5 truncate">
                {connSettings.mode === 'remote'
                  ? connSettings.remoteUrl.replace(/^https?:\/\//, '')
                  : coreStatus?.controllerAddress || '127.0.0.1:9090'}
              </div>
            </div>
            <button
              onClick={() => setPage('profiles')}
              className="col-span-2 sm:col-span-1 rounded-2xl bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] px-3.5 py-2.5 text-left transition-colors cursor-pointer"
            >
              <div className="text-[11px] text-[var(--md-text-muted)]">当前配置</div>
              <div className="text-sm font-semibold truncate mt-0.5">
                {coreStatus?.activeProfileName || '外部配置'}
              </div>
            </button>
          </div>

          {coreStatus && !coreStatus.binaryAvailable && connSettings.mode === 'managed' && (
            <div className="text-xs rounded-2xl px-3.5 py-2.5 bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
              当前本机未检测到 <code className="font-mono">{coreStatus.binaryPath}</code>。使用 Docker 部署时镜像会自动内置 Concord Rust 二进制；也可以在「设置」中切换到远程模式连接已有 Concord 实例。
            </div>
          )}
        </section>

        {/* Outbound Mode Card (FlClash Segmented Pill Style) */}
        <section className="lg:col-span-5 md-card p-5 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <Globe className="w-4 h-4 text-[var(--md-primary)]" />
                出站模式
              </h2>
              <span className="text-xs text-[var(--md-text-muted)] uppercase font-medium">
                {activeMode}
              </span>
            </div>
            <p className="text-xs text-[var(--md-text-muted)] mt-1">
              {OUTBOUND_MODES.find((m) => m.id === activeMode)?.desc || '控制全局流量路由策略'}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-1.5 p-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
            {OUTBOUND_MODES.map((m) => {
              const selected = activeMode === m.id;
              return (
                <button
                  key={m.id}
                  onClick={() => handleModeChange(m.id)}
                  disabled={!concordConnected}
                  className={`py-2.5 px-3 rounded-full text-sm font-semibold transition-all cursor-pointer disabled:opacity-50 ${
                    selected ? 'shadow-xs' : 'text-[var(--md-text-muted)] hover:text-[var(--md-text)]'
                  }`}
                  style={
                    selected
                      ? {
                          backgroundColor: 'var(--md-primary)',
                          color: 'var(--md-on-primary)',
                        }
                      : undefined
                  }
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between text-xs text-[var(--md-text-muted)] pt-1">
            <span>日志级别：{concordConfig?.['log-level'] || 'info'}</span>
            <button
              onClick={handleFlushFakeIp}
              disabled={!concordConnected}
              className="inline-flex items-center gap-1 text-[var(--md-primary)] hover:underline cursor-pointer disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" />
              清理 Fake-IP
            </button>
          </div>
        </section>
      </div>

      {/* Row 2: Live Traffic Speed Chart + Memory / Total Traffic Bento Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Traffic Speed Sparkline Card */}
        <section className="lg:col-span-7 md-card p-5">
          <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Activity className="w-4 h-4 text-[var(--md-primary)]" />
              实时网速
            </h2>
            <div className="flex items-center gap-4 text-xs tabular-nums">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--md-primary)]">
                <ArrowDown className="w-3.5 h-3.5" />
                {formatSpeed(currentTraffic.down)}
              </span>
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-600 dark:text-emerald-400">
                <ArrowUp className="w-3.5 h-3.5" />
                {formatSpeed(currentTraffic.up)}
              </span>
            </div>
          </div>

          <div className="rounded-2xl bg-[var(--md-surface-low)] p-3">
            <SparklineChart data={trafficHistory} height={122} />
          </div>
        </section>

        {/* Right Metric Stack: Memory + Total Traffic & Connections */}
        <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-4">
          <section className="md-card p-5 flex items-center justify-between gap-4">
            <div>
              <div className="text-xs font-medium text-[var(--md-text-muted)] flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                内存占用（Rust 内核）
              </div>
              <div className="text-2xl font-bold tabular-nums mt-1.5">
                {formatBytes(memoryInUse, 1)}
              </div>
              <div className="text-[11px] text-[var(--md-text-muted)] mt-1">
                原生 Rust 零 GC 内存管理
              </div>
            </div>
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--md-secondary-container)',
                color: 'var(--md-on-secondary-container)',
              }}
            >
              <Cpu className="w-6 h-6" />
            </div>
          </section>

          <section
            onClick={() => setPage('connections')}
            className="md-card p-5 flex items-center justify-between gap-4 cursor-pointer hover:border-[var(--md-primary)]"
          >
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--md-text-muted)] flex items-center gap-1.5">
                <Wifi className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                流量统计 & 活跃连接
              </div>
              <div className="text-2xl font-bold tabular-nums mt-1.5">
                {connectionsSummary.count} <span className="text-sm font-normal text-[var(--md-text-muted)]">条连接</span>
              </div>
              <div className="text-xs text-[var(--md-text-muted)] tabular-nums mt-1 flex items-center gap-3">
                <span>↓ {formatBytes(connectionsSummary.downloadTotal)}</span>
                <span>↑ {formatBytes(connectionsSummary.uploadTotal)}</span>
              </div>
            </div>
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              <Activity className="w-6 h-6" />
            </div>
          </section>
        </div>
      </div>

      {/* Row 3: Quick Toggles Bento Grid (FlClash Style Switches) */}
      <section className="md-card p-5">
        <div className="flex items-center justify-between mb-3.5">
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Shield className="w-4 h-4 text-[var(--md-primary)]" />
            快捷开关
          </h2>
          <span className="text-xs text-[var(--md-text-muted)]">
            通过 Concord PATCH /configs 实时生效
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            {
              key: 'tun' as const,
              title: 'TUN 虚拟网卡',
              desc: '原生 Rust TUN 接管流量',
              enabled: Boolean(concordConfig?.tun?.enable),
            },
            {
              key: 'allow-lan' as const,
              title: '局域网共享',
              desc: '允许局域网设备连接代理',
              enabled: Boolean(concordConfig?.['allow-lan']),
            },
            {
              key: 'ipv6' as const,
              title: 'IPv6 支持',
              desc: '开启原生双栈解析与转发',
              enabled: Boolean(concordConfig?.ipv6),
            },
            {
              key: 'tcp-concurrent' as const,
              title: 'TCP 并发',
              desc: '竞速连接提升建连速度',
              enabled: Boolean(concordConfig?.['tcp-concurrent']),
            },
          ].map((item) => (
            <button
              key={item.key}
              disabled={!concordConnected}
              onClick={() => handleToggle(item.key, !item.enabled)}
              className="flex items-center justify-between gap-3 p-4 rounded-2xl border text-left transition-all cursor-pointer disabled:opacity-50"
              style={
                item.enabled
                  ? {
                      backgroundColor: 'var(--md-primary-container)',
                      borderColor: 'transparent',
                      color: 'var(--md-on-primary-container)',
                    }
                  : {
                      backgroundColor: 'var(--md-surface-low)',
                      borderColor: 'var(--md-outline-variant)',
                    }
              }
            >
              <div className="min-w-0">
                <div className="text-sm font-semibold">{item.title}</div>
                <div className="text-[11px] opacity-75 mt-0.5 truncate">{item.desc}</div>
              </div>
              <div
                className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 flex items-center ${
                  item.enabled ? 'justify-end bg-[var(--md-primary)]' : 'justify-start bg-[var(--md-outline)]'
                }`}
              >
                <span className="w-5 h-5 rounded-full bg-white shadow-xs" />
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Optional Feature Modules (independently controlled in Settings) */}
      {features.trafficStats && <TrafficStatsCard />}
      {features.ipCheck && <NetCheckCard />}

      {/* Optional Managed Process Console Snippet */}
      {features.showCoreConsole &&
        connSettings.mode === 'managed' &&
        coreStatus &&
        coreStatus.recentOutput.length > 0 && (
        <section className="md-card p-5">
          <div className="flex items-center justify-between mb-2.5">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Terminal className="w-4 h-4 text-[var(--md-primary)]" />
              内核启动输出
            </h2>
            <span className="text-xs text-[var(--md-text-muted)]">最近 {coreStatus.recentOutput.length} 行</span>
          </div>
          <pre className="text-[11px] font-mono bg-[var(--md-surface-low)] rounded-2xl p-3.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-all text-[var(--md-text-muted)]">
            {coreStatus.recentOutput.slice(-15).join('\n')}
          </pre>
        </section>
      )}
    </div>
  );
};
