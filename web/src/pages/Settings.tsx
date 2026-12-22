import React, { useState } from 'react';
import {
  Check,
  ExternalLink,
  Info,
  Link2,
  Palette,
  Sliders,
} from 'lucide-react';
import { useApp } from '../store/appStore';
import type { ConnectionMode, SeedColor, ThemeMode } from '../types';

const SEED_OPTIONS: { id: SeedColor; label: string; swatch: string }[] = [
  { id: 'indigo', label: '靛蓝 (FlClash)', swatch: '#3b5bdb' },
  { id: 'sky', label: '晴空蓝', swatch: '#0284c7' },
  { id: 'teal', label: '青碧绿', swatch: '#0d9488' },
  { id: 'violet', label: '紫罗兰', swatch: '#7c3aed' },
  { id: 'rose', label: '绯红', swatch: '#e11d48' },
  { id: 'amber', label: '琥珀橙', swatch: '#d97706' },
];

export const SettingsPage: React.FC = () => {
  const {
    theme,
    setTheme,
    seedColor,
    setSeedColor,
    connSettings,
    setConnSettings,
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
          基于 FlClash 新一代 Rust 内核 <strong>Concord</strong> 构建的一体化 Docker 代理面板，采用仿 FlClash Material You 设计语言，支持订阅管理、配置校验、节点测速、连接监控与运行时热切换。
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
