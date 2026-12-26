import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronRight,
  Container,
  Copy,
  ExternalLink,
  FileCode2,
  Gauge,
  Link2,
  Palette,
  RotateCcw,
  Shield,
  Sliders,
  Sparkles,
} from 'lucide-react';
import { AccountSecurityCard } from '../components/AccountSecurityCard';
import { UpdateCenterCard } from '../components/UpdateCenterCard';
import { DEFAULT_FEATURES, useApp } from '../store/appStore';
import type { ConnectionMode, FeatureFlags, SeedColor, ThemeMode } from '../types';
import { copyToClipboard } from '../utils/browser';

type SettingsTab = 'general' | 'connection' | 'docker';

const SEED_OPTIONS: { id: SeedColor; label: string; swatch: string }[] = [
  { id: 'indigo', label: '靛蓝', swatch: '#3b5bdb' },
  { id: 'sky', label: '晴空', swatch: '#0284c7' },
  { id: 'teal', label: '青碧', swatch: '#0d9488' },
  { id: 'violet', label: '紫罗兰', swatch: '#7c3aed' },
  { id: 'rose', label: '绯红', swatch: '#e11d48' },
  { id: 'amber', label: '琥珀', swatch: '#d97706' },
];

const FEATURE_ITEMS: {
  key: keyof FeatureFlags;
  title: string;
  desc: string;
  managedOnly?: boolean;
}[] = [
  {
    key: 'trafficStats',
    title: '多维度流量统计',
    desc: '按节点、域名和规则在本地统计累计流量',
  },
  {
    key: 'ipCheck',
    title: '出口 IP 与连通性检测',
    desc: '仪表盘检测代理出口 IP 与常见站点延迟',
    managedOnly: true,
  },
  {
    key: 'dnsQuery',
    title: 'DNS 诊断页',
    desc: '在导航栏显示内核 /dns/query 记录查询工具',
  },
  {
    key: 'closedConnections',
    title: '已关闭连接历史',
    desc: '在连接页保留最近 250 条已结束的短连接',
  },
  {
    key: 'connectionGrouping',
    title: '连接分组聚合',
    desc: '在连接页按目标域名或出站节点汇总连接',
  },
  {
    key: 'showNodeDetails',
    title: '节点扩展详情',
    desc: '在代理卡片显示 UDP 标识与策略组节点数',
  },
];

const LATENCY_PRESETS = [
  { label: 'Google 204', url: 'https://www.gstatic.com/generate_204' },
  { label: 'Cloudflare', url: 'https://cp.cloudflare.com/generate_204' },
  { label: 'GitHub', url: 'https://github.com/favicon.ico' },
];

interface DockerYamlTip {
  id: string;
  title: string;
  summary: string;
  snippetLabel: string;
  snippet: string;
}

const DOCKER_YAML_TIPS: DockerYamlTip[] = [
  {
    id: 'ports',
    title: '代理端口与局域网监听 (mixed-port / allow-lan)',
    summary:
      '容器环境中建议将端口和局域网监听写入「配置 → 扩展 → YAML 覆写」，避免重启失效或端口映射不一致。',
    snippetLabel: 'config.yaml / YAML 覆写',
    snippet: `mixed-port: 7890
allow-lan: true
bind-address: "*"
ipv6: true`,
  },
  {
    id: 'tun',
    title: '虚拟网卡 TUN 模式 (tun)',
    summary:
      '先在 docker-compose.yml 放开 NET_ADMIN 与 /dev/net/tun，再在 YAML 中启用 tun（Concord 内置 Rust 栈）。',
    snippetLabel: 'docker-compose.yml + config.yaml',
    snippet: `# 1) docker-compose.yml
cap_add:
  - NET_ADMIN
devices:
  - /dev/net/tun:/dev/net/tun

# 2) config.yaml / YAML 覆写
tun:
  enable: true
  auto-route: true
  auto-detect-interface: true`,
  },
  {
    id: 'dns',
    title: 'DNS、Fake-IP 与域名嗅探 (dns / sniffer)',
    summary:
      'DNS 与 Sniffer 参数不支持通过 REST API 热改，请写入配置 YAML 或扩展覆写。',
    snippetLabel: 'config.yaml / YAML 覆写',
    snippet: `dns:
  enable: true
  ipv6: true
  enhanced-mode: fake-ip
  nameserver:
    - 223.5.5.5
    - 119.29.29.29
sniffer:
  enable: true`,
  },
  {
    id: 'controller',
    title: '外部控制器与密钥 (external-controller / secret)',
    summary:
      '默认仅监听 127.0.0.1:9090 由 5080 统一代理；如需外部面板直连 9090，请改为 0.0.0.0:9090 并配置 CONCORD_SECRET。',
    snippetLabel: 'docker-compose.yml',
    snippet: `environment:
  - WEB_AUTH_TOKEN=your-web-token
  # 如需外部面板直连 9090 端口：
  # - CONCORD_CONTROLLER=0.0.0.0:9090
  # - CONCORD_SECRET=your-secret-here`,
  },
];

export const SettingsPage: React.FC = () => {
  const {
    theme,
    setTheme,
    seedColor,
    setSeedColor,
    connSettings,
    setConnSettings,
    features,
    setFeature,
    latencyConfig,
    setLatencyConfig,
    concordConfig,
    concordConnected,
    concordVersion,
    coreStatus,
    updateConcordConfig,
    refreshCoreState,
    pushToast,
    setPage,
  } = useApp();

  const [tab, setTab] = useState<SettingsTab>('general');
  const [modeDraft, setModeDraft] = useState<ConnectionMode>(connSettings.mode);
  const [remoteUrlDraft, setRemoteUrlDraft] = useState(connSettings.remoteUrl);
  const [remoteSecretDraft, setRemoteSecretDraft] = useState(connSettings.remoteSecret);
  const [webTokenDraft, setWebTokenDraft] = useState(connSettings.webAuthToken);

  useEffect(() => {
    setModeDraft(connSettings.mode);
    setRemoteUrlDraft(connSettings.remoteUrl);
    setRemoteSecretDraft(connSettings.remoteSecret);
    setWebTokenDraft(connSettings.webAuthToken);
  }, [connSettings.mode, connSettings.remoteUrl, connSettings.remoteSecret, connSettings.webAuthToken]);

  const [logLevel, setLogLevel] = useState(concordConfig?.['log-level'] || 'info');
  const [activeTipId, setActiveTipId] = useState<string>('proxyEnv');

  const proxyHost =
    coreStatus?.lanIp ||
    (typeof window !== 'undefined' ? window.location.hostname : '127.0.0.1') ||
    '127.0.0.1';
  const proxyPort = concordConfig?.['mixed-port'] || 7890;
  const dockerProxyEnvTip: DockerYamlTip = {
    id: 'proxyEnv',
    title: '其他容器代理环境变量 (HTTP_PROXY / HTTPS_PROXY)',
    summary:
      '复制到其他 Docker 容器的 compose 或 CLI 环境中，即可让容器走当前 Concord 混合端口并绕过局域网。',
    snippetLabel: `docker-compose.yml / .env（${proxyHost}:${proxyPort}）`,
    snippet: `HTTP_PROXY=http://${proxyHost}:${proxyPort}
HTTPS_PROXY=http://${proxyHost}:${proxyPort}
NO_PROXY=localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`,
  };
  const allDockerTips: DockerYamlTip[] = [dockerProxyEnvTip, ...DOCKER_YAML_TIPS];

  const [latencyUrlDraft, setLatencyUrlDraft] = useState(latencyConfig.url);
  const [latencyTimeoutDraft, setLatencyTimeoutDraft] = useState(String(latencyConfig.timeout));

  useEffect(() => {
    if (concordConfig?.['log-level']) {
      setLogLevel(concordConfig['log-level']);
    }
  }, [concordConfig]);

  const handleToggleFeature = (key: keyof FeatureFlags, nextValue: boolean) => {
    setFeature(key, nextValue);
    const meta = FEATURE_ITEMS.find((i) => i.key === key);
    if (meta) {
      pushToast(`${meta.title}已${nextValue ? '开启' : '关闭'}`, 'info');
    }
  };

  const handleResetFeatures = () => {
    (Object.keys(DEFAULT_FEATURES) as (keyof FeatureFlags)[]).forEach((k) => {
      setFeature(k, DEFAULT_FEATURES[k]);
    });
    pushToast('功能开关已恢复默认', 'info');
  };

  const handleSaveLatency = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedUrl = latencyUrlDraft.trim() || 'https://www.gstatic.com/generate_204';
    const parsedTimeout = Math.max(1000, Math.min(30000, Number(latencyTimeoutDraft) || 5000));
    setLatencyConfig({ url: cleanedUrl, timeout: parsedTimeout });
    setLatencyUrlDraft(cleanedUrl);
    setLatencyTimeoutDraft(String(parsedTimeout));
    pushToast('节点测速参数已保存', 'success');
  };

  const handleSaveConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setConnSettings({
      mode: modeDraft,
      remoteUrl: remoteUrlDraft.trim() || 'http://127.0.0.1:9090',
      remoteSecret: remoteSecretDraft.trim(),
      webAuthToken: webTokenDraft.trim(),
    });
    pushToast('连接设置已保存', 'success');
    setTimeout(() => void refreshCoreState(), 150);
  };

  const handleApplyCoreRuntime = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await updateConcordConfig({ 'log-level': logLevel });
      pushToast('日志级别已实时生效（重启后按 YAML 恢复）', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '应用失败', 'error');
    }
  };

  const handleCopyTipSnippet = async (snippet: string, label: string) => {
    const ok = await copyToClipboard(snippet);
    pushToast(ok ? `已复制 ${label}` : '复制失败', ok ? 'success' : 'error');
  };

  const hasAnyUpdate = Boolean(
    connSettings.mode === 'managed' &&
      (coreStatus?.appUpdateAvailable || coreStatus?.coreUpdateAvailable)
  );

  const tabs: { id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }>; badge?: boolean }[] = [
    { id: 'general', label: '常规与更新', icon: Sparkles, badge: hasAnyUpdate },
    { id: 'connection', label: '连接与安全', icon: Shield },
    { id: 'docker', label: 'Docker 与 YAML', icon: Container },
  ];

  return (
    <div className="space-y-4 max-w-4xl">
      {/* Compact Segmented Tab Bar */}
      <div className="inline-flex flex-wrap gap-1 p-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-semibold transition-all cursor-pointer"
              style={
                active
                  ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                  : { color: 'var(--md-text-muted)' }
              }
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
              {item.badge && (
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    active ? 'bg-white' : 'bg-emerald-500'
                  }`}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: General & Updates */}
      {tab === 'general' && (
        <div className="space-y-4">
          {/* Unified Compact Update Center (WebUI + Concord Core) */}
          <UpdateCenterCard />

          {/* Appearance + Latency Testing combined cleanly */}
          <section className="md-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <Palette className="w-4 h-4 text-[var(--md-primary)]" />
                <h2 className="text-base font-semibold">外观与测速</h2>
              </div>

              <div className="inline-flex gap-1 p-0.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
                {([
                  ['system', '跟随系统'],
                  ['light', '浅色'],
                  ['dark', '深色'],
                ] as [ThemeMode, string][]).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTheme(id)}
                    className="px-3 py-1 rounded-full text-xs font-medium cursor-pointer transition-all"
                    style={
                      theme === id
                        ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                        : { color: 'var(--md-text-muted)' }
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Compact Seed Color Row */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span className="text-xs text-[var(--md-text-muted)]">主色调</span>
              <div className="flex items-center gap-2 flex-wrap">
                {SEED_OPTIONS.map((opt) => {
                  const selected = seedColor === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSeedColor(opt.id)}
                      className="inline-flex items-center gap-1.5 pl-1.5 pr-2.5 py-1 rounded-full border text-xs font-medium cursor-pointer transition-all"
                      style={
                        selected
                          ? {
                              backgroundColor: 'var(--md-primary-container)',
                              borderColor: 'var(--md-primary)',
                              color: 'var(--md-on-primary-container)',
                            }
                          : {
                              backgroundColor: 'var(--md-surface-low)',
                              borderColor: 'var(--md-outline-variant)',
                              color: 'var(--md-text-muted)',
                            }
                      }
                    >
                      <span
                        className="w-4 h-4 rounded-full flex items-center justify-center shrink-0"
                        style={{ backgroundColor: opt.swatch }}
                      >
                        {selected && <Check className="w-2.5 h-2.5 text-white" />}
                      </span>
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Latency Parameters */}
            <form
              onSubmit={handleSaveLatency}
              className="pt-3 border-t border-[var(--md-outline-variant)]/70 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--md-text-muted)]">
                  <Gauge className="w-3.5 h-3.5" />
                  节点测速地址与超时 (ms)
                </span>
                <div className="flex items-center gap-1 flex-wrap">
                  {LATENCY_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => setLatencyUrlDraft(preset.url)}
                      className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="url"
                  value={latencyUrlDraft}
                  onChange={(e) => setLatencyUrlDraft(e.target.value)}
                  placeholder="https://www.gstatic.com/generate_204"
                  className="sm:col-span-7 px-3.5 py-2 rounded-xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
                />
                <input
                  type="number"
                  min={1000}
                  max={30000}
                  step={500}
                  value={latencyTimeoutDraft}
                  onChange={(e) => setLatencyTimeoutDraft(e.target.value)}
                  className="sm:col-span-3 px-3.5 py-2 rounded-xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
                />
                <button
                  type="submit"
                  className="sm:col-span-2 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  保存
                </button>
              </div>
            </form>
          </section>

          {/* Compact Feature Toggles */}
          <section className="md-card p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[var(--md-primary)]" />
                <h2 className="text-base font-semibold">功能模块</h2>
              </div>
              <button
                type="button"
                onClick={handleResetFeatures}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                恢复默认
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {FEATURE_ITEMS.map((item) => {
                const enabled = features[item.key];
                const disabledByMode = Boolean(item.managedOnly && connSettings.mode === 'remote');
                return (
                  <div
                    key={item.key}
                    className="rounded-xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold truncate">{item.title}</span>
                        {item.managedOnly && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-[var(--md-surface)] text-[var(--md-text-muted)] shrink-0">
                            托管
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[var(--md-text-muted)] truncate mt-0.5">
                        {item.desc}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      disabled={disabledByMode}
                      onClick={() => handleToggleFeature(item.key, !enabled)}
                      className={`w-10 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        enabled
                          ? 'justify-end bg-[var(--md-primary)]'
                          : 'justify-start bg-[var(--md-outline)]'
                      }`}
                    >
                      <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Compact About Footer Bar */}
          <footer className="px-4 py-3 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] flex items-center justify-between gap-3 flex-wrap text-xs text-[var(--md-text-muted)]">
            <div className="flex items-center gap-3 flex-wrap">
              <span className="font-semibold text-[var(--md-text)]">
                Concord WebUI {coreStatus?.appVersion ? `v${coreStatus.appVersion}` : ''}
              </span>
              <span>内核 {concordVersion?.version || coreStatus?.version || '未知'}</span>
              {coreStatus && (
                <span className="font-mono text-[11px]">
                  {coreStatus.platform}/{coreStatus.arch}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <a
                href="https://github.com/frankie1024/Concord-WebUI"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[var(--md-primary)] hover:underline"
              >
                WebUI <ExternalLink className="w-3 h-3" />
              </a>
              <a
                href="https://github.com/concord-net/concord"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[var(--md-primary)] hover:underline"
              >
                Concord <ExternalLink className="w-3 h-3" />
              </a>
              <a
                href="https://github.com/concord-net/FlClash"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[var(--md-primary)] hover:underline"
              >
                FlClash <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </footer>
        </div>
      )}

      {/* TAB 2: Connection & Security */}
      {tab === 'connection' && (
        <div className="space-y-4">
          <AccountSecurityCard />

          {/* Core Connection + Runtime Log Level */}
          <section className="md-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-[var(--md-primary)]" />
                <h2 className="text-base font-semibold">内核连接与运行调节</h2>
              </div>
              {concordConfig?.['mixed-port'] && (
                <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-[var(--md-surface-low)] text-[var(--md-text-muted)]">
                  代理端口 :{concordConfig['mixed-port']}
                </span>
              )}
            </div>

            <form onSubmit={handleSaveConnection} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {[
                  {
                    id: 'managed' as const,
                    title: '内置托管模式（推荐）',
                    desc: '管理当前容器内的 Concord 内核、订阅与配置',
                  },
                  {
                    id: 'remote' as const,
                    title: '远程外部控制器',
                    desc: '直连远程 Concord / mihomo 的 external-controller',
                  },
                ].map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => setModeDraft(item.id)}
                    className="p-3.5 rounded-2xl border text-left transition-all cursor-pointer"
                    style={
                      modeDraft === item.id
                        ? {
                            backgroundColor: 'var(--md-primary-container)',
                            borderColor: 'var(--md-primary)',
                            color: 'var(--md-on-primary-container)',
                          }
                        : {
                            backgroundColor: 'var(--md-surface-low)',
                            borderColor: 'var(--md-outline-variant)',
                          }
                    }
                  >
                    <div className="text-xs font-semibold">{item.title}</div>
                    <div className="text-[11px] opacity-80 mt-0.5">{item.desc}</div>
                  </button>
                ))}
              </div>

              {modeDraft === 'remote' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    value={remoteUrlDraft}
                    onChange={(e) => setRemoteUrlDraft(e.target.value)}
                    placeholder="External Controller URL，如 http://192.168.1.2:9090"
                    className="px-3.5 py-2 rounded-xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
                  />
                  <input
                    type="password"
                    value={remoteSecretDraft}
                    onChange={(e) => setRemoteSecretDraft(e.target.value)}
                    placeholder="Secret（可选，留空表示无鉴权）"
                    className="px-3.5 py-2 rounded-xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
                  />
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="password"
                    value={webTokenDraft}
                    onChange={(e) => setWebTokenDraft(e.target.value)}
                    placeholder="Web 访问令牌（仅当容器设置了 WEB_AUTH_TOKEN 时填写）"
                    className="flex-1 px-3.5 py-2 rounded-xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer shrink-0"
                    style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                  >
                    保存连接
                  </button>
                </div>
              )}

              {modeDraft === 'remote' && (
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  保存连接
                </button>
              )}
            </form>

            {/* Runtime Log Level */}
            <form
              onSubmit={handleApplyCoreRuntime}
              className="pt-3.5 border-t border-[var(--md-outline-variant)]/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
            >
              <div className="flex items-center gap-2 text-xs text-[var(--md-text-muted)]">
                <Sliders className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                <span>实时日志级别（仅本次运行生效）</span>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={logLevel}
                  onChange={(e) => setLogLevel(e.target.value)}
                  disabled={!concordConnected}
                  className="px-3 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-xs outline-none disabled:opacity-50"
                >
                  <option value="debug">debug</option>
                  <option value="info">info（默认）</option>
                  <option value="warning">warning</option>
                  <option value="error">error</option>
                  <option value="silent">silent</option>
                </select>
                <button
                  type="submit"
                  disabled={!concordConnected}
                  className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  应用
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* TAB 3: Docker & YAML Reference */}
      {tab === 'docker' && (
        <section className="md-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <Container className="w-4 h-4 text-[var(--md-primary)]" />
              <h2 className="text-base font-semibold">Docker 环境与常用 YAML 模板</h2>
            </div>
            {connSettings.mode === 'managed' && (
              <button
                type="button"
                onClick={() => setPage('profiles')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer shrink-0"
                style={{
                  backgroundColor: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }}
              >
                <FileCode2 className="w-3.5 h-3.5" />
                前往配置页
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {coreStatus?.capabilities && (
            <div className="flex flex-wrap gap-2 text-[11px]">
              <span className="px-2.5 py-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
                {coreStatus.capabilities.inDocker ? 'Docker 容器' : '宿主机进程'}
              </span>
              <span
                className={`px-2.5 py-1 rounded-full border ${
                  coreStatus.capabilities.tunAvailable
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                    : 'bg-[var(--md-surface-low)] border-[var(--md-outline-variant)] text-[var(--md-text-muted)]'
                }`}
              >
                TUN：{coreStatus.capabilities.tunAvailable ? '可用' : '未启用'}
              </span>
              <span className="px-2.5 py-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] font-mono">
                控制器 {coreStatus.capabilities.managedController}
              </span>
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            {allDockerTips.map((tip) => {
              const active = activeTipId === tip.id;
              return (
                <button
                  type="button"
                  key={tip.id}
                  onClick={() => setActiveTipId(tip.id)}
                  className="px-3 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors"
                  style={
                    active
                      ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                      : {
                          backgroundColor: 'var(--md-surface-low)',
                          color: 'var(--md-text-muted)',
                        }
                  }
                >
                  {tip.title.split(' (')[0]}
                </button>
              );
            })}
          </div>

          {(() => {
            const tip = allDockerTips.find((t) => t.id === activeTipId) || allDockerTips[0];
            return (
              <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 space-y-3">
                <div className="space-y-1">
                  <div className="text-sm font-semibold">{tip.title}</div>
                  <p className="text-xs text-[var(--md-text-muted)] leading-relaxed">
                    {tip.summary}
                  </p>
                </div>
                <div className="rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] overflow-hidden">
                  <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--md-outline-variant)] text-[11px] text-[var(--md-text-muted)]">
                    <span className="font-mono">{tip.snippetLabel}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyTipSnippet(tip.snippet, tip.title.split(' (')[0])}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full hover:bg-[var(--md-surface-low)] text-[var(--md-primary)] font-medium cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      复制
                    </button>
                  </div>
                  <pre className="p-3 text-xs font-mono overflow-x-auto leading-relaxed">
                    {tip.snippet}
                  </pre>
                </div>
              </div>
            );
          })()}
        </section>
      )}
    </div>
  );
};
