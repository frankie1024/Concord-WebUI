import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Clock, Layers, RefreshCw, Search, WifiOff, X } from 'lucide-react';
import { VirtualList } from '../components/VirtualList';
import { useApp } from '../store/appStore';
import { telemetryStore, usePageCache } from '../store/telemetryStore';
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

  const pageCache = usePageCache();
  const rules = pageCache.rules;
  const providers = pageCache.ruleProviders;

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [policyFilter, setPolicyFilter] = useState<string>('ALL');
  const [providersExpanded, setProvidersExpanded] = useState(false);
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
      const nextRules =
        rulesRes.status === 'fulfilled'
          ? rulesRes.value.rules || []
          : telemetryStore.getPageCache().rules;
      const nextProviders =
        providersRes.status === 'fulfilled'
          ? Object.values(providersRes.value.providers || {})
          : undefined;
      telemetryStore.setRulesCache(nextRules, nextProviders);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '加载规则失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, concordConnected, pushToast]);

  useEffect(() => {
    if (!concordConnected) return;
    const isStale = Date.now() - telemetryStore.getPageCache().rulesFetchedAt > 30_000;
    if (isStale) {
      void loadRules();
    }
  }, [concordConnected, loadRules]);

  const topPolicies = useMemo(() => {
    const counts = new Map<string, number>();
    for (let i = 0; i < rules.length; i++) {
      const p = rules[i].proxy;
      if (p) counts.set(p, (counts.get(p) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name]) => name);
  }, [rules]);

  // Reset stale policy filter if rules change (e.g. after switching profiles)
  useEffect(() => {
    if (policyFilter !== 'ALL' && topPolicies.length > 0 && !topPolicies.includes(policyFilter)) {
      setPolicyFilter('ALL');
    }
  }, [policyFilter, topPolicies]);

  // Pre-indexed lowercase search + optional policy filter + virtualized list
  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const filterPolicy = policyFilter !== 'ALL';
    if (!q && !filterPolicy) return rules;
    const out = [];
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (filterPolicy && r.proxy !== policyFilter) continue;
      if (q && !r._search.includes(q)) continue;
      out.push(r);
    }
    return out;
  }, [rules, deferredSearch, policyFilter]);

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

  const handleUpdateAllProviders = async () => {
    const targets = providers.filter((p) => p.vehicleType?.toLowerCase() !== 'inline');
    if (targets.length === 0) return;

    setUpdatingAll(true);
    setUpdatingProgress({ done: 0, total: targets.length });
    let successCount = 0;
    let failCount = 0;
    let doneCount = 0;

    try {
      const concurrency = 4;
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
        <section className="md-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => providers.length > 3 && setProvidersExpanded((v) => !v)}
              className={`text-sm font-semibold flex items-center gap-2 ${
                providers.length > 3 ? 'cursor-pointer hover:text-[var(--md-primary)]' : ''
              }`}
            >
              <Layers className="w-4 h-4 text-[var(--md-primary)]" />
              <span>规则集合</span>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--md-surface-low)] text-[var(--md-text-muted)] tabular-nums">
                {providers.length}
              </span>
              {providers.length > 3 &&
                (providersExpanded ? (
                  <ChevronUp className="w-3.5 h-3.5 text-[var(--md-text-muted)]" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-[var(--md-text-muted)]" />
                ))}
            </button>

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
                        backgroundColor: 'var(--md-surface-low)',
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[var(--md-text)] transition-colors cursor-pointer disabled:opacity-50"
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

              {providers.length > 3 && (
                <button
                  type="button"
                  onClick={() => setProvidersExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
                >
                  {providersExpanded ? '收起' : `展开 (${providers.length})`}
                </button>
              )}
            </div>
          </div>

          {(providers.length <= 3 || providersExpanded) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {providers.map((p) => {
                const isSpinning = updatingProvider === p.name || Boolean(updatingBatchMap[p.name]);
                return (
                  <div
                    key={p.name}
                    className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] px-3.5 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{p.name}</div>
                      <div className="text-[11px] text-[var(--md-text-muted)] mt-0.5 truncate">
                        {p.behavior} · {p.ruleCount} 条
                        {p.updatedAt ? ` · ${formatRelativeTime(p.updatedAt)}` : ''}
                      </div>
                    </div>
                    <button
                      onClick={() => void handleUpdateProvider(p.name)}
                      disabled={updatingAll || updatingProvider === p.name}
                      className="p-1.5 rounded-full bg-[var(--md-surface)] hover:bg-[var(--md-surface-high)] cursor-pointer shrink-0 disabled:opacity-50"
                      title="更新规则集"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isSpinning ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      <div className="md-card p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-1 min-w-[200px] max-w-md items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
            <Search className="w-3.5 h-3.5 text-[var(--md-text-muted)] shrink-0" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索规则类型、域名或目标策略..."
              className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--md-text-muted)]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="p-0.5 rounded-full hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] cursor-pointer shrink-0"
                title="清空搜索"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5 text-xs text-[var(--md-text-muted)]">
            <span className="tabular-nums">
              {deferredSearch.trim() || policyFilter !== 'ALL'
                ? `匹配 ${filtered.length} / 共 ${rules.length} 条规则`
                : `共 ${rules.length} 条规则`}
            </span>
            <button
              onClick={() => void loadRules()}
              disabled={loading}
              className="p-2 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
              title="刷新规则"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {topPolicies.length > 1 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {['ALL', ...topPolicies].map((p) => {
              const active = policyFilter === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPolicyFilter(p)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer transition-colors"
                  style={
                    active
                      ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                      : {
                          backgroundColor: 'var(--md-surface-low)',
                          color: 'var(--md-text-muted)',
                        }
                  }
                >
                  {p === 'ALL' ? '全部策略' : p}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="md-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[var(--md-text-muted)]">没有匹配的规则</div>
        ) : (
          <VirtualList
            items={filtered}
            itemHeight={42}
            maxHeight="66vh"
            getKey={(rule, idx) => `${rule.type}-${rule.payload}-${idx}`}
            renderItem={(rule) => (
              <div className="h-full px-4 border-b border-[var(--md-outline-variant)] flex items-center justify-between gap-3 text-xs hover:bg-[var(--md-surface-low)]">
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
            )}
          />
        )}
      </div>
    </div>
  );
};
