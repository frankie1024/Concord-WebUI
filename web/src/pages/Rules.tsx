import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, Layers, RefreshCw, Search, WifiOff } from 'lucide-react';
import { useApp } from '../store/appStore';
import type { RuleItem, RuleProvider } from '../types';
import { formatRelativeTime } from '../utils/format';

const RULE_PROVIDER_INTERVAL_OPTIONS = [
  { hours: 1, label: '每 1 小时' },
  { hours: 6, label: '每 6 小时' },
  { hours: 12, label: '每 12 小时' },
  { hours: 24, label: '每 24 小时' },
  { hours: 72, label: '每 3 天' },
  { hours: 168, label: '每 7 天' },
];

export const RulesPage: React.FC = () => {
  const {
    api,
    concordConnected,
    connSettings,
    serverSettings,
    updateServerSettings,
    pushToast,
  } = useApp();
  const [rules, setRules] = useState<RuleItem[]>([]);
  const [providers, setProviders] = useState<RuleProvider[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [updatingProvider, setUpdatingProvider] = useState<string | null>(null);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [updatingProgress, setUpdatingProgress] = useState<{ done: number; total: number } | null>(
    null
  );
  const [updatingBatchMap, setUpdatingBatchMap] = useState<Record<string, boolean>>({});
  const [savingAutoUpdate, setSavingAutoUpdate] = useState(false);

  const isManaged = connSettings.mode === 'managed';
  const autoUpdateEnabled = Boolean(serverSettings?.autoUpdateRuleProviders);
  const autoUpdateIntervalHours = serverSettings?.autoUpdateRuleProvidersIntervalHours ?? 24;

  const loadRules = useCallback(async () => {
    if (!concordConnected) return;
    setLoading(true);
    try {
      const [rulesRes, providersRes] = await Promise.allSettled([
        api.getRules(),
        api.getRuleProviders(),
      ]);
      if (rulesRes.status === 'fulfilled') {
        setRules(rulesRes.value.rules || []);
      }
      if (providersRes.status === 'fulfilled') {
        setProviders(Object.values(providersRes.value.providers || {}));
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '加载规则失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, concordConnected, pushToast]);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? rules.filter(
          (r) =>
            r.payload.toLowerCase().includes(q) ||
            r.type.toLowerCase().includes(q) ||
            r.proxy.toLowerCase().includes(q)
        )
      : rules;
    return list.slice(0, 500);
  }, [rules, search]);

  const handleUpdateProvider = async (name: string) => {
    setUpdatingProvider(name);
    try {
      await api.updateRuleProvider(name);
      await loadRules();
      pushToast(`规则集「${name}」已更新`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新规则集失败', 'error');
    } finally {
      setUpdatingProvider(null);
    }
  };

  const isRemoteRuleProvider = (p: RuleProvider) => {
    const vt = (p.vehicleType || '').toLowerCase();
    return vt !== 'inline' && vt !== 'file';
  };

  const handleUpdateAllProviders = async () => {
    const targets = providers.filter(isRemoteRuleProvider);
    if (targets.length === 0) return;

    setUpdatingAll(true);
    setUpdatingProgress({ done: 0, total: targets.length });
    let successCount = 0;
    let failCount = 0;
    let doneCount = 0;

    try {
      const concurrency = 3;
      for (let i = 0; i < targets.length; i += concurrency) {
        const batch = targets.slice(i, i + concurrency);
        setUpdatingBatchMap(
          batch.reduce<Record<string, boolean>>((acc, p) => {
            acc[p.name] = true;
            return acc;
          }, {})
        );
        const results = await Promise.allSettled(
          batch.map((p) => api.updateRuleProvider(p.name))
        );
        results.forEach((r) => {
          if (r.status === 'fulfilled') successCount += 1;
          else failCount += 1;
        });
        doneCount += batch.length;
        setUpdatingProgress({ done: doneCount, total: targets.length });
      }

      await loadRules();
      if (failCount === 0) {
        pushToast(`已更新全部 ${successCount} 个规则集`, 'success');
      } else if (successCount > 0) {
        pushToast(`规则集更新完成：成功 ${successCount} 个，失败 ${failCount} 个`, 'info');
      } else {
        pushToast('全部规则集更新失败', 'error');
      }
    } finally {
      setUpdatingBatchMap({});
      setUpdatingProgress(null);
      setUpdatingAll(false);
    }
  };

  const handleToggleAutoUpdate = async (enabled: boolean) => {
    if (!isManaged) return;
    setSavingAutoUpdate(true);
    try {
      await updateServerSettings({ autoUpdateRuleProviders: enabled });
      const label =
        RULE_PROVIDER_INTERVAL_OPTIONS.find((opt) => opt.hours === autoUpdateIntervalHours)?.label ||
        `每 ${autoUpdateIntervalHours} 小时`;
      pushToast(
        enabled ? `已开启规则集自动更新（${label}）` : '已关闭规则集自动更新',
        'success'
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存自动更新设置失败', 'error');
    } finally {
      setSavingAutoUpdate(false);
    }
  };

  const handleIntervalChange = async (hours: number) => {
    if (!isManaged) return;
    setSavingAutoUpdate(true);
    try {
      await updateServerSettings({ autoUpdateRuleProvidersIntervalHours: hours });
      const label =
        RULE_PROVIDER_INTERVAL_OPTIONS.find((opt) => opt.hours === hours)?.label ||
        `每 ${hours} 小时`;
      pushToast(`规则集自动更新周期已设为${label}`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新周期保存失败', 'error');
    } finally {
      setSavingAutoUpdate(false);
    }
  };

  if (!concordConnected) {
    return (
      <div className="md-card p-10 text-center space-y-3">
        <WifiOff className="w-10 h-10 mx-auto text-[var(--md-text-muted)]" />
        <h2 className="text-base font-semibold">未连接到 Concord 内核</h2>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {providers.length > 0 && (
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <Layers className="w-4 h-4 text-[var(--md-primary)]" />
              规则集合（Rule Providers）
            </h3>

            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border text-xs transition-colors"
                style={
                  autoUpdateEnabled && isManaged
                    ? {
                        backgroundColor:
                          'color-mix(in srgb, var(--md-primary-container) 45%, var(--md-surface))',
                        borderColor: 'color-mix(in srgb, var(--md-primary) 35%, transparent)',
                      }
                    : {
                        backgroundColor: 'var(--md-surface)',
                        borderColor: 'var(--md-outline-variant)',
                      }
                }
                title={
                  !isManaged
                    ? '仅内置托管模式支持服务端定时自动更新'
                    : serverSettings?.lastRuleProvidersUpdateAt
                      ? `服务端按周期自动更新所有规则集合（上次自动更新：${formatRelativeTime(serverSettings.lastRuleProvidersUpdateAt)}）`
                      : '开启后，服务端按周期自动更新所有规则集合'
                }
              >
                <Clock className="w-3.5 h-3.5 text-[var(--md-primary)] shrink-0" />
                <span className="font-medium text-[var(--md-text)]">自动更新</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoUpdateEnabled && isManaged}
                  disabled={!isManaged || savingAutoUpdate}
                  onClick={() => void handleToggleAutoUpdate(!autoUpdateEnabled)}
                  className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    autoUpdateEnabled && isManaged
                      ? 'justify-end bg-[var(--md-primary)]'
                      : 'justify-start bg-[var(--md-outline)]'
                  }`}
                >
                  <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                </button>

                {autoUpdateEnabled && isManaged && (
                  <>
                    <span className="w-px h-3.5 bg-[var(--md-outline-variant)]" />
                    <select
                      value={autoUpdateIntervalHours}
                      disabled={savingAutoUpdate}
                      onChange={(e) => void handleIntervalChange(Number(e.target.value))}
                      className="bg-transparent text-xs font-medium text-[var(--md-text)] outline-none cursor-pointer disabled:opacity-50"
                    >
                      {RULE_PROVIDER_INTERVAL_OPTIONS.map((opt) => (
                        <option
                          key={opt.hours}
                          value={opt.hours}
                          className="bg-[var(--md-surface)] text-[var(--md-text)]"
                        >
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleUpdateAllProviders()}
                disabled={updatingAll || updatingProvider !== null}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[var(--md-text)] transition-colors cursor-pointer disabled:opacity-50"
                title="立即更新全部规则集"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${updatingAll ? 'animate-spin text-[var(--md-primary)]' : ''}`}
                />
                <span className="tabular-nums">
                  {updatingAll && updatingProgress
                    ? `更新中 ${updatingProgress.done}/${updatingProgress.total}`
                    : '全部更新'}
                </span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {providers.map((p) => {
              const isSpinning = updatingProvider === p.name || Boolean(updatingBatchMap[p.name]);
              const updatable = isRemoteRuleProvider(p);
              return (
                <div key={p.name} className="md-card p-4 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{p.name}</div>
                    <div className="text-[11px] text-[var(--md-text-muted)] mt-0.5">
                      {p.behavior} · {p.ruleCount} 条
                      {p.updatedAt ? ` · ${formatRelativeTime(p.updatedAt)}` : ''}
                    </div>
                  </div>
                  {updatable && (
                    <button
                      onClick={() => void handleUpdateProvider(p.name)}
                      disabled={updatingAll || updatingProvider === p.name}
                      className="p-2 rounded-full bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer shrink-0 disabled:opacity-50"
                      title="更新规则集"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isSpinning ? 'animate-spin' : ''}`} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="md-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-1 min-w-[200px] max-w-md items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
          <Search className="w-3.5 h-3.5 text-[var(--md-text-muted)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索规则类型、域名或目标策略..."
            className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--md-text-muted)]"
          />
        </div>

        <div className="flex items-center gap-2.5 text-xs text-[var(--md-text-muted)]">
          <span className="tabular-nums">共 {rules.length} 条规则</span>
          <button
            onClick={() => void loadRules()}
            disabled={loading}
            className="p-2 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="md-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[var(--md-text-muted)]">没有匹配的规则</div>
        ) : (
          <div className="divide-y divide-[var(--md-outline-variant)]">
            {filtered.map((rule, idx) => (
              <div
                key={`${rule.type}-${rule.payload}-${idx}`}
                className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-[var(--md-surface-low)]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--md-surface-high)] text-[var(--md-text-muted)] shrink-0">
                    {rule.type}
                  </span>
                  <span className="font-mono truncate">{rule.payload || '*'}</span>
                </div>
                <span
                  className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full shrink-0"
                  style={{
                    backgroundColor: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                  }}
                >
                  {rule.proxy}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
