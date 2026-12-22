import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Gauge,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  WifiOff,
} from 'lucide-react';
import { useApp } from '../store/appStore';
import type { ProxyItem, ProxyProvider } from '../types';
import {
  formatBytes,
  formatExpireDate,
  getLatencyColorClass,
  getLatestDelay,
  isProxyGroupType,
} from '../utils/format';

type SortMode = 'default' | 'latency' | 'name';

export const ProxiesPage: React.FC = () => {
  const { api, concordConnected, concordConfig, updateConcordConfig, pushToast } = useApp();

  const [proxiesMap, setProxiesMap] = useState<Record<string, ProxyItem>>({});
  const [providers, setProviders] = useState<ProxyProvider[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<string>('');
  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('default');
  const [hideUnavailable, setHideUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [testingGroup, setTestingGroup] = useState(false);
  const [testingNodes, setTestingNodes] = useState<Record<string, boolean>>({});
  const [updatingProvider, setUpdatingProvider] = useState<string | null>(null);

  const loadProxies = useCallback(async () => {
    if (!concordConnected) return;
    setLoading(true);
    try {
      const [proxiesRes, providersRes] = await Promise.allSettled([
        api.getProxies(),
        api.getProxyProviders(),
      ]);
      if (proxiesRes.status === 'fulfilled') {
        setProxiesMap(proxiesRes.value.proxies || {});
      }
      if (providersRes.status === 'fulfilled') {
        const list = Object.values(providersRes.value.providers || {}).filter(
          (p) => p.vehicleType !== 'Compatible'
        );
        setProviders(list);
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '加载代理节点失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, concordConnected, pushToast]);

  useEffect(() => {
    void loadProxies();
  }, [loadProxies]);

  const groups = useMemo(() => {
    const all = Object.values(proxiesMap);
    const mode = (concordConfig?.mode || 'rule').toLowerCase();
    const globalOrder = proxiesMap['GLOBAL']?.all || [];

    const filtered = all.filter((p) => {
      if (!isProxyGroupType(p.type)) return false;
      if (mode !== 'global' && p.name === 'GLOBAL') return false;
      return Array.isArray(p.all) && p.all.length > 0;
    });

    filtered.sort((a, b) => {
      const ia = globalOrder.indexOf(a.name);
      const ib = globalOrder.indexOf(b.name);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.name.localeCompare(b.name);
    });

    return filtered;
  }, [proxiesMap, concordConfig?.mode]);

  useEffect(() => {
    if (groups.length === 0) {
      setSelectedGroup('');
      return;
    }
    if (!groups.some((g) => g.name === selectedGroup)) {
      setSelectedGroup(groups[0].name);
    }
  }, [groups, selectedGroup]);

  const activeGroup = groups.find((g) => g.name === selectedGroup);

  const visibleNodes = useMemo(() => {
    if (!activeGroup?.all) return [];
    const q = search.trim().toLowerCase();

    let items = activeGroup.all.map((name) => ({
      name,
      detail: proxiesMap[name],
      delay: getLatestDelay(proxiesMap[name]?.history),
    }));

    if (q) {
      items = items.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          (i.detail?.type || '').toLowerCase().includes(q)
      );
    }

    if (hideUnavailable) {
      items = items.filter((i) => i.delay === undefined || i.delay > 0);
    }

    if (sortMode === 'latency') {
      items.sort((a, b) => {
        const da = a.delay && a.delay > 0 ? a.delay : Number.MAX_SAFE_INTEGER;
        const db = b.delay && b.delay > 0 ? b.delay : Number.MAX_SAFE_INTEGER;
        return da - db;
      });
    } else if (sortMode === 'name') {
      items.sort((a, b) => a.name.localeCompare(b.name));
    }

    return items;
  }, [activeGroup, proxiesMap, search, hideUnavailable, sortMode]);

  const handleSelectNode = async (groupName: string, nodeName: string) => {
    try {
      await api.selectProxy(groupName, nodeName);
      setProxiesMap((prev) => ({
        ...prev,
        [groupName]: { ...prev[groupName], now: nodeName },
      }));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换节点失败', 'error');
    }
  };

  const handleTestSingle = async (e: React.MouseEvent, nodeName: string) => {
    e.stopPropagation();
    setTestingNodes((prev) => ({ ...prev, [nodeName]: true }));
    try {
      const res = await api.testProxyDelay(nodeName);
      setProxiesMap((prev) => {
        const existing = prev[nodeName];
        if (!existing) return prev;
        return {
          ...prev,
          [nodeName]: {
            ...existing,
            history: [...(existing.history || []), { time: new Date().toISOString(), delay: res.delay }],
          },
        };
      });
    } catch {
      setProxiesMap((prev) => {
        const existing = prev[nodeName];
        if (!existing) return prev;
        return {
          ...prev,
          [nodeName]: {
            ...existing,
            history: [...(existing.history || []), { time: new Date().toISOString(), delay: 0 }],
          },
        };
      });
    } finally {
      setTestingNodes((prev) => ({ ...prev, [nodeName]: false }));
    }
  };

  const handleTestGroup = async () => {
    if (!activeGroup) return;
    setTestingGroup(true);
    try {
      await api.testGroupDelay(activeGroup.name);
      await loadProxies();
      pushToast(`已完成「${activeGroup.name}」分组测速`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '分组测速失败', 'error');
    } finally {
      setTestingGroup(false);
    }
  };

  const handleUpdateProvider = async (name: string) => {
    setUpdatingProvider(name);
    try {
      await api.updateProxyProvider(name);
      await loadProxies();
      pushToast(`代理集合「${name}」已更新`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新代理集合失败', 'error');
    } finally {
      setUpdatingProvider(null);
    }
  };

  if (!concordConnected) {
    return (
      <div className="md-card p-10 text-center space-y-3">
        <WifiOff className="w-10 h-10 mx-auto text-[var(--md-text-muted)]" />
        <h2 className="text-base font-semibold">未连接到 Concord 内核</h2>
        <p className="text-xs text-[var(--md-text-muted)]">
          请先在「仪表盘」启动 Concord 内核，或在「配置」中导入并激活 Clash 订阅。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Toolbar: Mode Switch + Search + Sort + Group Ping */}
      <div className="md-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
          {(['rule', 'global', 'direct'] as const).map((m) => {
            const active = (concordConfig?.mode || 'rule').toLowerCase() === m;
            return (
              <button
                key={m}
                onClick={() => void updateConcordConfig({ mode: m })}
                className="px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer"
                style={
                  active
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : { color: 'var(--md-text-muted)' }
                }
              >
                {m === 'rule' ? '规则' : m === 'global' ? '全局' : '直连'}
              </button>
            );
          })}
        </div>

        <div className="flex flex-1 min-w-[200px] max-w-sm items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
          <Search className="w-3.5 h-3.5 text-[var(--md-text-muted)] shrink-0" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索节点或协议..."
            className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--md-text-muted)]"
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-xs">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--md-text-muted)]" />
            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="bg-transparent outline-none cursor-pointer"
            >
              <option value="default">默认排序</option>
              <option value="latency">延迟优先</option>
              <option value="name">名称排序</option>
            </select>
          </div>

          <button
            onClick={() => setHideUnavailable((v) => !v)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
              hideUnavailable
                ? 'border-transparent'
                : 'bg-[var(--md-surface-low)] border-[var(--md-outline-variant)] text-[var(--md-text-muted)]'
            }`}
            style={
              hideUnavailable
                ? {
                    backgroundColor: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                  }
                : undefined
            }
          >
            隐藏超时
          </button>

          <button
            onClick={handleTestGroup}
            disabled={!activeGroup || testingGroup}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: 'var(--md-primary)',
              color: 'var(--md-on-primary)',
            }}
          >
            <Gauge className={`w-3.5 h-3.5 ${testingGroup ? 'animate-spin' : ''}`} />
            {testingGroup ? '测速中...' : '一键测速'}
          </button>

          <button
            onClick={() => void loadProxies()}
            disabled={loading}
            className="p-2 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
            title="刷新节点"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Group Selector Chips (FlClash Material You Tabs) */}
      {groups.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {groups.map((g) => {
            const active = g.name === activeGroup?.name;
            return (
              <button
                key={g.name}
                onClick={() => setSelectedGroup(g.name)}
                className="shrink-0 flex items-center gap-2 px-4 py-2 rounded-2xl border text-left transition-all cursor-pointer"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--md-primary-container)',
                        borderColor: 'var(--md-primary)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : {
                        backgroundColor: 'var(--md-surface)',
                        borderColor: 'var(--md-outline-variant)',
                      }
                }
              >
                <div>
                  <div className="text-xs font-semibold leading-tight">{g.name}</div>
                  <div className="text-[10px] opacity-75 mt-0.5 max-w-[140px] truncate">
                    {g.type} · {g.now || '—'}
                  </div>
                </div>
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-black/5 dark:bg-white/10 tabular-nums">
                  {g.all?.length || 0}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Node Cards Grid */}
      {activeGroup ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {visibleNodes.map(({ name, detail, delay }) => {
            const isSelected = activeGroup.now === name;
            const isTesting = Boolean(testingNodes[name]);
            const canSelect = activeGroup.type.toLowerCase() === 'selector';

            return (
              <div
                key={name}
                onClick={() => canSelect && void handleSelectNode(activeGroup.name, name)}
                className={`rounded-[20px] p-3.5 border transition-all flex flex-col justify-between gap-2.5 ${
                  canSelect ? 'cursor-pointer hover:-translate-y-0.5' : ''
                }`}
                style={
                  isSelected
                    ? {
                        backgroundColor: 'var(--md-primary-container)',
                        borderColor: 'var(--md-primary)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : {
                        backgroundColor: 'var(--md-surface)',
                        borderColor: 'var(--md-outline-variant)',
                      }
                }
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-sm font-semibold leading-snug line-clamp-2 break-all">
                    {name}
                  </div>
                  {isSelected && (
                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: 'var(--md-primary)',
                        color: 'var(--md-on-primary)',
                      }}
                    >
                      <Check className="w-3 h-3" />
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-black/6 dark:bg-white/10 uppercase truncate">
                      {detail?.type || 'Node'}
                    </span>
                    {detail?.udp && (
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-black/6 dark:bg-white/10">
                        UDP
                      </span>
                    )}
                  </div>

                  <button
                    onClick={(e) => void handleTestSingle(e, name)}
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-full tabular-nums cursor-pointer ${getLatencyColorClass(
                      delay
                    )}`}
                    title="点击测试单节点延迟"
                  >
                    {isTesting
                      ? '...'
                      : delay === undefined
                        ? '测速'
                        : delay <= 0
                          ? '超时'
                          : `${delay} ms`}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="md-card p-8 text-center text-sm text-[var(--md-text-muted)]">
          当前配置没有可用的策略组，请先在「配置」页导入订阅。
        </div>
      )}

      {/* Proxy Providers */}
      {providers.length > 0 && (
        <section className="space-y-2.5 pt-2">
          <h3 className="text-sm font-semibold flex items-center gap-2 px-1">
            <Server className="w-4 h-4 text-[var(--md-primary)]" />
            代理集合（Providers）
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {providers.map((p) => {
              const used = (p.subscriptionInfo?.Upload || 0) + (p.subscriptionInfo?.Download || 0);
              const total = p.subscriptionInfo?.Total || 0;
              const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;

              return (
                <div key={p.name} className="md-card p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold">{p.name}</div>
                      <div className="text-[11px] text-[var(--md-text-muted)]">
                        {p.vehicleType} · {p.proxies?.length || 0} 个节点
                        {p.subscriptionInfo?.Expire
                          ? ` · 到期 ${formatExpireDate(p.subscriptionInfo.Expire)}`
                          : ''}
                      </div>
                    </div>
                    <button
                      onClick={() => void handleUpdateProvider(p.name)}
                      disabled={updatingProvider === p.name}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] border border-[var(--md-outline-variant)] cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${updatingProvider === p.name ? 'animate-spin' : ''}`}
                      />
                      更新
                    </button>
                  </div>

                  {total > 0 && (
                    <div className="space-y-1">
                      <div className="h-1.5 rounded-full bg-[var(--md-surface-high)] overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${pct}%`, backgroundColor: 'var(--md-primary)' }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] text-[var(--md-text-muted)] tabular-nums">
                        <span>已用 {formatBytes(used)}</span>
                        <span>共 {formatBytes(total)} ({pct}%)</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
