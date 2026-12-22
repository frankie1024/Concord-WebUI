import React, { useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  Gauge,
  Info,
  Link2,
  Palette,
  RotateCcw,
  Sliders,
  Sparkles,
} from 'lucide-react';
import { DEFAULT_FEATURES, useApp } from '../store/appStore';
import type { ConnectionMode, FeatureFlags, SeedColor, ThemeMode } from '../types';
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
    desc: '在仪表盘按出站节点、目标域名与命中规则累计流量排行（本地持久保存）',
  },
  {
    key: 'ipCheck',
    title: '出口 IP 与多站点连通性检测',
    desc: '在仪表盘一键通过代理探测出口 IP/归属地及 Google/GitHub/OpenAI 等延迟',
    managedOnly: true,
  },
  {
    key: 'dnsQuery',
    title: 'DNS 解析诊断工具',
    desc: '在导航栏启用「DNS 诊断」页，调用内核 /dns/query 实测 A/AAAA/HTTPS/TXT 等记录',
  },
  {
    key: 'closedConnections',
    title: '已关闭连接历史',
    desc: '在连接页保留最近已结束的短连接记录（最多 250 条），方便排查瞬时请求',
  },
  {
    key: 'connectionGrouping',
    title: '连接分组聚合视图',
    desc: '在连接页支持按目标域名或出站节点合并展示连接数量与上下行流量',
  },
  {
    key: 'autoUpdateProfiles',
    title: '订阅定时自动更新',
    desc: '由服务端后台按周期自动刷新所有远程订阅链接，并热重载当前启用的配置',
    managedOnly: true,
  },
  {
    key: 'showNodeDetails',
    title: '代理节点扩展详情',
    desc: '在代理卡片上显示 UDP 徽标与策略组节点总数（关闭时保持极简 FlClash 视图）',
  },
  {
    key: 'showCoreConsole',
    title: '仪表盘内核输出终端',
    desc: '在仪表盘底部展示托管模式 Concord 进程最近的标准输出日志片段',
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
  } = useApp();

  const [modeDraft, setModeDraft] = useState<ConnectionMode>(connSettings.mode);
  const [remoteUrlDraft, setRemoteUrlDraft] = useState(connSettings.remoteUrl);
  const [remoteSecretDraft, setRemoteSecretDraft] = useState(connSettings.remoteSecret);
  const [webTokenDraft, setWebTokenDraft] = useState(connSettings.webAuthToken);

  const [mixedPort, setMixedPort] = useState(String(concordConfig?.['mixed-port'] || 7890));
  const [logLevel, setLogLevel] = useState(concordConfig?.['log-level'] || 'info');

  const [latencyUrlDraft, setLatencyUrlDraft] = useState(latencyConfig.url);
  const [latencyTimeoutDraft, setLatencyTimeoutDraft] = useState(String(latencyConfig.timeout));

  useEffect(() => {
    if (concordConfig?.['mixed-port']) {
      setMixedPort(String(concordConfig['mixed-port']));
    }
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
        'mixed-port': Number(mixedPort) || 7890,
        'log-level': logLevel,
      });
      pushToast('Concord 运行时参数已生效', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '应用失败', 'error');
    }
  };

  return (
    <div className="space-y-4 max-w-4xl">
      {/* Independent Feature Module Toggles */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--md-primary)]" />
              <h2 className="text-base font-semibold">功能模块独立开关</h2>
            </div>
            <p className="text-xs text-[var(--md-text-muted)] mt-0.5">
              借鉴 metacubexd / zashboard / FlClash 社区高频能力，可按需独立启停，关闭后界面保持极简且停止对应采集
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
                desc: '直接管理同容器内置的 Concord Rust 内核、订阅与 YAML 配置',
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

      {/* Concord Runtime Parameters */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[var(--md-primary)]" />
          <h2 className="text-base font-semibold">Concord 运行时参数</h2>
        </div>

        <form onSubmit={handleApplyCoreRuntime} className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div>
            <label className="block text-xs text-[var(--md-text-muted)] mb-1">混合端口 (mixed-port)</label>
            <input
              type="number"
              value={mixedPort}
              onChange={(e) => setMixedPort(e.target.value)}
              disabled={!concordConnected}
              className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none disabled:opacity-50"
            />
          </div>
          <div>
            <label className="block text-xs text-[var(--md-text-muted)] mb-1">日志级别 (log-level)</label>
            <select
              value={logLevel}
              onChange={(e) => setLogLevel(e.target.value)}
              disabled={!concordConnected}
              className="w-full px-3.5 py-2 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none disabled:opacity-50"
            >
              <option value="debug">debug</option>
              <option value="info">info</option>
              <option value="warning">warning</option>
              <option value="error">error</option>
              <option value="silent">silent</option>
            </select>
          </div>
          <div>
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

      {/* About */}
      <section className="md-card p-5 space-y-2.5 text-xs text-[var(--md-text-muted)]">
        <div className="flex items-center gap-2 text-[var(--md-text)]">
          <Info className="w-4 h-4 text-[var(--md-primary)]" />
          <h2 className="text-base font-semibold">关于 Concord WebUI</h2>
        </div>
        <p>
          基于 FlClash 新一代 Rust 内核 <strong>Concord</strong> 构建的一体化 Docker 代理面板，采用仿 FlClash Material You 设计语言，支持订阅管理、配置校验、节点测速、多维度流量统计、DNS 诊断、出口连通性检测与独立功能模块开关。
        </p>
        <div className="flex flex-wrap gap-4 pt-1">
          <span>内核版本：{concordVersion?.version || coreStatus?.version || '未知'}</span>
          {coreStatus && (
            <span>
              运行环境：{coreStatus.platform} / {coreStatus.arch}
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-3 pt-1">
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
