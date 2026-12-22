import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronRight,
  Container,
  Copy,
  ExternalLink,
  FileCode2,
  Gauge,
  Info,
  Link2,
  Palette,
  RotateCcw,
  Sliders,
  Sparkles,
} from 'lucide-react';
import { CoreUpdateCard } from '../components/CoreUpdateCard';
import { DEFAULT_FEATURES, useApp } from '../store/appStore';
import type { ConnectionMode, FeatureFlags, SeedColor, ThemeMode } from '../types';
import { copyToClipboard } from '../utils/browser';
import { formatRelativeTime } from '../utils/format';

const SEED_OPTIONS: { id: SeedColor; label: string; swatch: string }[] = [
  { id: 'indigo', label: '靛蓝 (FlClash)', swatch: '#3b5bdb' },
  { id: 'sky', label: '晴空蓝', swatch: '#0284c7' },
  { id: 'teal', label: '青碧绿', swatch: '#0d9488' },
  { id: 'violet', label: '紫罗兰', swatch: '#7c3aed' },
  { id: 'rose', label: '绯红', swatch: '#e11d48' },
  { id: 'amber', label: '琥珀橙', swatch: '#d97706' },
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
    desc: '在仪表盘按出站节点、目标域名和命中规则统计累计流量（保存在浏览器本地）',
  },
  {
    key: 'ipCheck',
    title: '出口 IP 与多站点连通性检测',
    desc: '在仪表盘通过代理检测出口 IP、归属地及 Google、GitHub、OpenAI 等站点延迟',
    managedOnly: true,
  },
  {
    key: 'dnsQuery',
    title: 'DNS 解析诊断工具',
    desc: '在导航栏显示「DNS 诊断」页，调用内核 /dns/query 查询 A、AAAA、HTTPS、TXT 等记录',
  },
  {
    key: 'closedConnections',
    title: '已关闭连接历史',
    desc: '在连接页保留最近已结束的短连接记录（最多 250 条），方便排查瞬时请求',
  },
  {
    key: 'connectionGrouping',
    title: '连接分组聚合视图',
    desc: '在连接页按目标域名或出站节点汇总连接数与上下行流量',
  },
  {
    key: 'autoUpdateProfiles',
    title: '订阅定时自动更新',
    desc: '服务端按周期自动刷新所有远程订阅，并在当前配置更新后重载内核',
    managedOnly: true,
  },
  {
    key: 'showNodeDetails',
    title: '代理节点扩展详情',
    desc: '在代理卡片上显示 UDP 标识和策略组节点数（关闭后视图更简洁）',
  },
  {
    key: 'showCoreConsole',
    title: '仪表盘内核输出终端',
    desc: '在仪表盘显示托管模式下 Concord 进程最近的标准输出日志',
    managedOnly: true,
  },
];

const LATENCY_PRESETS = [
  { label: 'Google 204', url: 'https://www.gstatic.com/generate_204' },
  { label: 'Cloudflare', url: 'https://cp.cloudflare.com/generate_204' },
  { label: 'GitHub', url: 'https://github.com/favicon.ico' },
];

const UPDATE_INTERVAL_OPTIONS = [
  { hours: 6, label: '每 6 小时' },
  { hours: 12, label: '每 12 小时' },
  { hours: 24, label: '每 24 小时' },
  { hours: 72, label: '每 3 天' },
  { hours: 168, label: '每 7 天' },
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
      '在 Docker 环境中，通过面板临时修改端口既不会持久化，也容易与容器端口映射不一致，或因误关局域网监听导致断连。建议写入「配置 → 扩展 → YAML 覆写」。',
    snippetLabel: 'config.yaml / 扩展 YAML 覆写',
    snippet: `mixed-port: 7890
allow-lan: true
bind-address: "*"
ipv6: true`,
  },
  {
    id: 'tun',
    title: '虚拟网卡 TUN 模式 (tun)',
    summary:
      'Docker 容器默认缺少 NET_ADMIN 权限和 /dev/net/tun 设备。请先在 docker-compose.yml 放开权限并重建容器，再在 YAML 中启用 tun（Concord 内置 Rust 栈，无需设置 stack）。',
    snippetLabel: 'docker-compose.yml + config.yaml',
    snippet: `# 1) docker-compose.yml
cap_add:
  - NET_ADMIN
devices:
  - /dev/net/tun:/dev/net/tun

# 2) config.yaml / 扩展 YAML 覆写
tun:
  enable: true
  auto-route: true
  auto-detect-interface: true`,
  },
  {
    id: 'dns',
    title: 'DNS、Fake-IP 与域名嗅探 (dns / sniffer)',
    summary:
      'Concord 不支持通过 REST API 热修改 DNS 与 Sniffer 参数，请写入配置 YAML 或「扩展 → YAML 覆写」，同步远程订阅时会自动保留。',
    snippetLabel: 'config.yaml / 扩展 YAML 覆写',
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
    title: '外部控制器地址与密钥 (external-controller / secret)',
    summary:
      '托管模式下为防止改错地址导致面板失联，external-controller 与 secret 由容器环境变量统一注入。如需调整，请修改 docker-compose.yml 环境变量后重启容器。',
    snippetLabel: 'docker-compose.yml',
    snippet: `environment:
  - CONCORD_CONTROLLER=0.0.0.0:9090
  - CONCORD_SECRET=your-secret-here`,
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
    serverSettings,
    updateServerSettings,
    concordConfig,
    concordConnected,
    concordVersion,
    coreStatus,
    updateConcordConfig,
    refreshCoreState,
    pushToast,
    setPage,
  } = useApp();

  const [modeDraft, setModeDraft] = useState<ConnectionMode>(connSettings.mode);
  const [remoteUrlDraft, setRemoteUrlDraft] = useState(connSettings.remoteUrl);
  const [remoteSecretDraft, setRemoteSecretDraft] = useState(connSettings.remoteSecret);
  const [webTokenDraft, setWebTokenDraft] = useState(connSettings.webAuthToken);

  const [logLevel, setLogLevel] = useState(concordConfig?.['log-level'] || 'info');
  const [activeTipId, setActiveTipId] = useState<string>('ports');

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
    pushToast('功能开关已恢复默认设置', 'info');
  };

  const handleIntervalChange = async (hours: number) => {
    try {
      await updateServerSettings({ autoUpdateIntervalHours: hours });
      pushToast(`订阅自动更新周期已设为每 ${hours} 小时`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新周期保存失败', 'error');
    }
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
      await updateConcordConfig({
        'log-level': logLevel,
      });
      pushToast('日志级别已实时生效（重启后按 YAML 恢复）', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '应用失败', 'error');
    }
  };

  const handleCopyTipSnippet = async (snippet: string, label: string) => {
    const ok = await copyToClipboard(snippet);
    pushToast(ok ? `已复制 ${label} 示例` : '复制失败', ok ? 'success' : 'error');
  };

  return (
    <div className="space-y-4 max-w-4xl">
      {/* Concord Core Update System (Managed Mode) */}
      <CoreUpdateCard />

      {/* Independent Feature Module Toggles */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--md-primary)]" />
              <h2 className="text-base font-semibold">功能模块独立开关</h2>
            </div>
            <p className="text-xs text-[var(--md-text-muted)] mt-0.5">
              各项增强功能均可单独开关，关闭后会隐藏对应入口并停止相关数据采集
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetFeatures}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            恢复默认
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {FEATURE_ITEMS.map((item) => {
            const enabled = features[item.key];
            const disabledByMode = Boolean(item.managedOnly && connSettings.mode === 'remote');

            return (
              <div
                key={item.key}
                className="rounded-2xl border p-4 flex flex-col justify-between gap-3 transition-all"
                style={
                  enabled && !disabledByMode
                    ? {
                        backgroundColor:
                          'color-mix(in srgb, var(--md-primary-container) 45%, var(--md-surface-low))',
                        borderColor: 'color-mix(in srgb, var(--md-primary) 35%, transparent)',
                      }
                    : {
                        backgroundColor: 'var(--md-surface-low)',
                        borderColor: 'var(--md-outline-variant)',
                      }
                }
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-semibold">{item.title}</span>
                      {item.managedOnly && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--md-surface)] text-[var(--md-text-muted)]">
                          托管模式
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[var(--md-text-muted)] mt-1 leading-relaxed">
                      {item.desc}
                    </p>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    disabled={disabledByMode}
                    onClick={() => handleToggleFeature(item.key, !enabled)}
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 flex items-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      enabled
                        ? 'justify-end bg-[var(--md-primary)]'
                        : 'justify-start bg-[var(--md-outline)]'
                    }`}
                  >
                    <span className="w-5 h-5 rounded-full bg-white shadow-xs" />
                  </button>
                </div>

                {/* Inline interval control for Auto-Update Profiles */}
                {item.key === 'autoUpdateProfiles' && enabled && !disabledByMode && (
                  <div className="pt-2.5 border-t border-[var(--md-outline-variant)]/70 flex items-center justify-between gap-2 flex-wrap text-[11px]">
                    <div className="flex items-center gap-2">
                      <span className="text-[var(--md-text-muted)]">更新周期</span>
                      <select
                        value={serverSettings?.autoUpdateIntervalHours ?? 24}
                        onChange={(e) => void handleIntervalChange(Number(e.target.value))}
                        className="px-2.5 py-1 rounded-full bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none cursor-pointer"
                      >
                        {UPDATE_INTERVAL_OPTIONS.map((opt) => (
                          <option key={opt.hours} value={opt.hours}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <span className="text-[var(--md-text-muted)]">
                      {serverSettings?.lastAutoUpdateAt
                        ? `上次：${formatRelativeTime(serverSettings.lastAutoUpdateAt)}`
                        : '尚未执行'}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Latency Test Parameters */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Gauge className="w-4 h-4 text-[var(--md-primary)]" />
          <h2 className="text-base font-semibold">节点测速参数</h2>
        </div>

        <form onSubmit={handleSaveLatency} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-7">
              <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                测速目标 URL
              </label>
              <input
                type="url"
                value={latencyUrlDraft}
                onChange={(e) => setLatencyUrlDraft(e.target.value)}
                placeholder="https://www.gstatic.com/generate_204"
                className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                超时时间 (ms)
              </label>
              <input
                type="number"
                min={1000}
                max={30000}
                step={500}
                value={latencyTimeoutDraft}
                onChange={(e) => setLatencyTimeoutDraft(e.target.value)}
                className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
              />
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                className="w-full px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                保存
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] text-[var(--md-text-muted)] mr-1">常用预设：</span>
            {LATENCY_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => setLatencyUrlDraft(preset.url)}
                className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </form>
      </section>

      {/* Material You Appearance Section */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Palette className="w-4 h-4 text-[var(--md-primary)]" />
          <h2 className="text-base font-semibold">外观与 Material You 配色</h2>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-[var(--md-text-muted)]">主题模式</div>
          <div className="inline-flex gap-1.5 p-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
            {([
              ['system', '跟随系统'],
              ['light', '浅色'],
              ['dark', '深色'],
            ] as [ThemeMode, string][]).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTheme(id)}
                className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-all"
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

        <div className="space-y-2">
          <div className="text-xs font-medium text-[var(--md-text-muted)]">动态主色调</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5">
            {SEED_OPTIONS.map((opt) => {
              const selected = seedColor === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => setSeedColor(opt.id)}
                  className="flex flex-col items-center gap-2 p-3 rounded-2xl border transition-all cursor-pointer"
                  style={
                    selected
                      ? {
                          backgroundColor: 'var(--md-primary-container)',
                          borderColor: 'var(--md-primary)',
                        }
                      : {
                          backgroundColor: 'var(--md-surface-low)',
                          borderColor: 'var(--md-outline-variant)',
                        }
                  }
                >
                  <span
                    className="w-8 h-8 rounded-full flex items-center justify-center shadow-xs"
                    style={{ backgroundColor: opt.swatch }}
                  >
                    {selected && <Check className="w-4 h-4 text-white" />}
                  </span>
                  <span className="text-[11px] font-medium">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Core Connection Mode (Managed vs Remote External Controller) */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Link2 className="w-4 h-4 text-[var(--md-primary)]" />
          <h2 className="text-base font-semibold">内核连接方式</h2>
        </div>

        <form onSubmit={handleSaveConnection} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                id: 'managed' as const,
                title: '内置托管模式（推荐）',
                desc: '直接管理当前容器内的 Concord 内核、订阅与 YAML 配置',
              },
              {
                id: 'remote' as const,
                title: '远程外部控制器模式',
                desc: '直连任意远程 Concord / mihomo 的 external-controller 地址',
              },
            ].map((item) => (
              <button
                type="button"
                key={item.id}
                onClick={() => setModeDraft(item.id)}
                className="p-4 rounded-2xl border text-left transition-all cursor-pointer"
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
                <div className="text-sm font-semibold">{item.title}</div>
                <div className="text-[11px] opacity-80 mt-1">{item.desc}</div>
              </button>
            ))}
          </div>

          {modeDraft === 'remote' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                  External Controller URL
                </label>
                <input
                  value={remoteUrlDraft}
                  onChange={(e) => setRemoteUrlDraft(e.target.value)}
                  placeholder="http://192.168.1.2:9090"
                  className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                  Secret（可选）
                </label>
                <input
                  type="password"
                  value={remoteSecretDraft}
                  onChange={(e) => setRemoteSecretDraft(e.target.value)}
                  placeholder="留空表示无鉴权"
                  className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-xs text-[var(--md-text-muted)] mb-1">
                Web 访问令牌（仅当容器设置了 WEB_AUTH_TOKEN 时填写）
              </label>
              <input
                type="password"
                value={webTokenDraft}
                onChange={(e) => setWebTokenDraft(e.target.value)}
                placeholder="未设置可留空"
                className="w-full max-w-md px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
              />
            </div>
          )}

          <button
            type="submit"
            className="px-5 py-2 rounded-full text-xs font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            保存连接配置
          </button>
        </form>
      </section>

      {/* Concord Runtime Parameters (Only safe live controls for Docker) */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-[var(--md-primary)]" />
            <h2 className="text-base font-semibold">Concord 运行时调节</h2>
          </div>
          {concordConfig?.['mixed-port'] && (
            <span className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-[var(--md-surface-low)] text-[var(--md-text-muted)]">
              当前代理端口 :{concordConfig['mixed-port']}
            </span>
          )}
        </div>

        <form onSubmit={handleApplyCoreRuntime} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-8">
            <label className="block text-xs text-[var(--md-text-muted)] mb-1">
              实时日志级别 (log-level，仅本次运行生效)
            </label>
            <select
              value={logLevel}
              onChange={(e) => setLogLevel(e.target.value)}
              disabled={!concordConnected}
              className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none disabled:opacity-50"
            >
              <option value="debug">debug（排查问题）</option>
              <option value="info">info（默认）</option>
              <option value="warning">warning</option>
              <option value="error">error</option>
              <option value="silent">silent（静默）</option>
            </select>
          </div>
          <div className="sm:col-span-4">
            <button
              type="submit"
              disabled={!concordConnected}
              className="w-full px-4 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              实时应用
            </button>
          </div>
        </form>
      </section>

      {/* Docker Environment & YAML Configuration Tips */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <Container className="w-4 h-4 text-[var(--md-primary)]" />
              <h2 className="text-base font-semibold">Docker 环境与 YAML 配置提示</h2>
            </div>
            <p className="text-xs text-[var(--md-text-muted)] mt-0.5">
              在容器环境中，端口、TUN 权限、DNS 和控制器密钥等参数无法通过面板持久保存，请在配置 YAML 或环境变量中修改
            </p>
          </div>
          {connSettings.mode === 'managed' && (
            <button
              type="button"
              onClick={() => setPage('profiles')}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer shrink-0"
              style={{
                backgroundColor: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              <FileCode2 className="w-3.5 h-3.5" />
              前往配置页修改 YAML
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Detected Runtime Capabilities Badges */}
        {coreStatus?.capabilities && (
          <div className="flex flex-wrap gap-2 text-[11px]">
            <span className="px-2.5 py-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
              运行模式：{coreStatus.capabilities.inDocker ? 'Docker 容器' : '宿主机进程'}
            </span>
            <span
              className={`px-2.5 py-1 rounded-full border ${
                coreStatus.capabilities.tunAvailable
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                  : 'bg-[var(--md-surface-low)] border-[var(--md-outline-variant)] text-[var(--md-text-muted)]'
              }`}
            >
              TUN 权限：
              {coreStatus.capabilities.tunAvailable
                ? '可用（已挂载 /dev/net/tun 且具 NET_ADMIN）'
                : '未启用（需在 docker-compose.yml 配置）'}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] font-mono">
              控制器：{coreStatus.capabilities.managedController}
            </span>
          </div>
        )}

        {/* Topic Pills + Snippet Viewer */}
        <div className="flex flex-wrap gap-1.5">
          {DOCKER_YAML_TIPS.map((tip) => {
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
          const tip = DOCKER_YAML_TIPS.find((t) => t.id === activeTipId) || DOCKER_YAML_TIPS[0];
          return (
            <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 space-y-3">
              <div className="space-y-1">
                <div className="text-sm font-semibold">{tip.title}</div>
                <p className="text-xs text-[var(--md-text-muted)] leading-relaxed">{tip.summary}</p>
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
                    复制示例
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

      {/* About */}
      <section className="md-card p-5 space-y-2.5 text-xs text-[var(--md-text-muted)]">
        <div className="flex items-center gap-2 text-[var(--md-text)]">
          <Info className="w-4 h-4 text-[var(--md-primary)]" />
          <h2 className="text-base font-semibold">关于 Concord WebUI</h2>
        </div>
        <p>
          基于 <strong>Concord</strong>（FlClash 的 Rust 内核）构建的 Docker 代理面板，界面采用 Material You 风格，支持订阅管理、扩展覆写、配置校验、节点测速、流量统计、DNS 诊断与出口连通性检测。
        </p>
        <div className="flex flex-wrap gap-4 pt-1">
          <span>WebUI 版本：v{coreStatus?.appVersion || '0.1.3'}</span>
          <span>内核版本：{concordVersion?.version || coreStatus?.version || '未知'}</span>
          {coreStatus && (
            <span>
              运行环境：{coreStatus.platform} / {coreStatus.arch}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-3 pt-1">
          <a
            href="https://github.com/frankie1024/Concord-WebUI"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[var(--md-primary)] hover:underline"
          >
            Concord WebUI 项目 <ExternalLink className="w-3 h-3" />
          </a>
          <a
            href="https://github.com/concord-net/concord"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[var(--md-primary)] hover:underline"
          >
            Concord Rust 内核 <ExternalLink className="w-3 h-3" />
          </a>
          <a
            href="https://github.com/concord-net/FlClash"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[var(--md-primary)] hover:underline"
          >
            FlClash 客户端 <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      </section>
    </div>
  );
};
