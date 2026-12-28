import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { CustomSelect } from '../components/CustomSelect';
import { useApp } from '../store/appStore';
import { telemetryStore, usePageCache } from '../store/telemetryStore';
import type { ProxyItem } from '../types';
import {
  extractGroupGlyph,
  formatBytes,
  formatExpireDate,
  getLatestDelay,
  isProxyGroupType,
} from '../utils/format';

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isDesktop;
}

type SortMode = 'default' | 'latency' | 'name';

const PROXY_SORT_OPTIONS = [
  { value: 'default' as const, label: '默认排序' },
  { value: 'latency' as const, label: '延迟优先' },
  { value: 'name' as const, label: '名称排序' },
];

function formatProxyTypeLabel(rawType?: string): string {
  if (!rawType) return 'Node';
  const lower = rawType.toLowerCase();
  const map: Record<string, string> = {
    selector: 'Selector',
    urltest: 'URLTest',
    fallback: 'Fallback',
    loadbalance: 'LoadBalance',
    smart: 'Smart',
    direct: 'Direct',
    reject: 'Reject',
    rejectdrop: 'RejectDrop',
    pass: 'Pass',
    relay: 'Relay',
    shadowsocks: 'SS',
    shadowsocksr: 'SSR',
    vmess: 'VMess',
    vless: 'VLESS',
    trojan: 'Trojan',
    hysteria: 'Hysteria',
    hysteria2: 'Hysteria2',
    tuic: 'TUIC',
    wireguard: 'WireGuard',
    anytls: 'AnyTLS',
    socks5: 'SOCKS5',
    http: 'HTTP',
  };
  return map[lower] || rawType;
}

function getPlainLatencyTextClass(delay?: number): string {
  if (delay === undefined || delay === null) return 'text-[var(--md-primary)]';
  if (delay <= 0) return 'text-rose-500';
  if (delay < 150) return 'text-emerald-600 dark:text-emerald-400';
  if (delay < 400) return 'text-amber-600 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
}

export const ProxiesPage: React.FC = () => {
  const {
    api,
    concordConnected,
    concordConfig,
    features,
    latencyConfig,
    isDemoMode,
    updateConcordConfig,
    pushToast,
  } = useApp();

  const pageCache = usePageCache();
  const proxiesMap = pageCache.proxiesMap;
  const providers = pageCache.proxyProviders;
  const isDesktop = useIsDesktop();
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    (): Record<string, boolean> =>
      isDemoMode ? { '🚀 节点选择': true, '🤖 AI 专线': true } : {}
  );

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [sortMode, setSortMode] = useState<SortMode>('default');
  const [hideUnavailable, setHideUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [testingGroups, setTestingGroups] = useState<Record<string, boolean>>({});
  const [testingNodes, setTestingNodes] = useState<Record<string, boolean>>({});
  const [updatingProvider, setUpdatingProvider] = useState<string | null>(null);
  const [highlightedNode, setHighlightedNode] = useState<string | null>(null);
  const [highlightedGroup, setHighlightedGroup] = useState<string | null>(null);

  const nodeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const groupRefs = useRef<Record<string, HTMLElement | null>>({});

  const loadProxies = useCallback(async () => {
    if (!concordConnected) return;
    setLoading(true);
    try {
      const [proxiesRes, providersRes] = await Promise.allSettled([
        api.getProxies(),
        api.getProxyProviders(),
      ]);
      const nextProxies =
        proxiesRes.status === 'fulfilled'
          ? proxiesRes.value.proxies || {}
          : telemetryStore.getPageCache().proxiesMap;
      const nextProviders =
        providersRes.status === 'fulfilled'
          ? Object.values(providersRes.value.providers || {}).filter(
              (p) => p.vehicleType !== 'Compatible'
            )
          : undefined;
      telemetryStore.setProxiesCache(nextProxies, nextProviders);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '加载代理节点失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, concordConnected, pushToast]);

  useEffect(() => {
    if (!concordConnected) return;
    const isStale = Date.now() - telemetryStore.getPageCache().proxiesFetchedAt > 15_000;
    if (isStale) {
      void loadProxies();
    }
  }, [concordConnected, loadProxies]);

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

  // Honor deep-link focus when navigating from Dashboard proxy group preview
  useEffect(() => {
    if (groups.length === 0) return;
    const target = telemetryStore.consumePendingProxyGroupFocus();
    if (!target || !groups.some((g) => g.name === target)) return;
    setExpandedGroups((prev) => ({ ...prev, [target]: true }));
    setHighlightedGroup(target);
  }, [groups]);

  // Separate effect ensures background proxy refreshes cannot cancel scroll/clear timers
  useEffect(() => {
    if (!highlightedGroup) return;
    const target = highlightedGroup;
    const scrollTimer = setTimeout(() => {
      groupRefs.current[target]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
    const clearTimer = setTimeout(() => {
      setHighlightedGroup((cur) => (cur === target ? null : cur));
    }, 1600);
    return () => {
      clearTimeout(scrollTimer);
      clearTimeout(clearTimer);
    };
  }, [highlightedGroup]);

  const getFilteredNodes = useCallback(
    (group: ProxyItem) => {
      if (!group.all) return [];
      const q = deferredSearch.trim().toLowerCase();
      const groupMatches = q ? group.name.toLowerCase().includes(q) : false;

      let items = group.all.map((name) => ({
        name,
        detail: proxiesMap[name],
        delay: getLatestDelay(proxiesMap[name]?.history),
      }));

      if (q && !groupMatches) {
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
    },
    [proxiesMap, deferredSearch, hideUnavailable, sortMode]
  );

  // Filter out empty groups when searching
  const visibleGroups = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) => g.name.toLowerCase().includes(q) || getFilteredNodes(g).length > 0
    );
  }, [groups, deferredSearch, getFilteredNodes]);

  // Two independent vertical masonry columns (left: 0,2,4... right: 1,3,5...)
  const { leftColumn, rightColumn } = useMemo(() => {
    const left: ProxyItem[] = [];
    const right: ProxyItem[] = [];
    visibleGroups.forEach((g, idx) => {
      if (idx % 2 === 0) left.push(g);
      else right.push(g);
    });
    return { leftColumn: left, rightColumn: right };
  }, [visibleGroups]);

  const toggleGroup = (name: string) => {
    setExpandedGroups((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const anyExpanded = visibleGroups.some((g) => Boolean(expandedGroups[g.name]));

  const toggleExpandAll = () => {
    if (anyExpanded) {
      setExpandedGroups({});
    } else {
      const next: Record<string, boolean> = {};
      visibleGroups.forEach((g) => {
        next[g.name] = true;
      });
      setExpandedGroups(next);
    }
  };

  const handleModeChange = async (mode: 'rule' | 'global' | 'direct') => {
    try {
      await updateConcordConfig({ mode });
      pushToast(`已切换到 ${mode.toUpperCase()} 模式`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换模式失败', 'error');
    }
  };

  const handleSelectNode = async (groupName: string, nodeName: string) => {
    const prevNow = proxiesMap[groupName]?.now;
    // Optimistic UI update (0ms perceived latency)
    telemetryStore.patchProxiesMap((prev) =>
      prev[groupName] ? { ...prev, [groupName]: { ...prev[groupName], now: nodeName } } : prev
    );
    try {
      await api.selectProxy(groupName, nodeName);
    } catch (err) {
      telemetryStore.patchProxiesMap((prev) =>
        prev[groupName] ? { ...prev, [groupName]: { ...prev[groupName], now: prevNow } } : prev
      );
      pushToast(err instanceof Error ? err.message : '切换节点失败', 'error');
    }
  };

  const handleLocateActive = (e: React.MouseEvent, group: ProxyItem) => {
    e.stopPropagation();
    if (!group.now) return;
    if (!expandedGroups[group.name]) {
      setExpandedGroups((prev) => ({ ...prev, [group.name]: true }));
    }
    const key = `${group.name}::${group.now}`;
    setHighlightedNode(key);
    setTimeout(() => {
      nodeRefs.current[key]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
    setTimeout(() => {
      setHighlightedNode((curr) => (curr === key ? null : curr));
    }, 1400);
  };

  const handleTestSingle = async (e: React.MouseEvent, nodeName: string) => {
    e.stopPropagation();
    setTestingNodes((prev) => ({ ...prev, [nodeName]: true }));
    try {
      const res = await api.testProxyDelay(nodeName, latencyConfig.url, latencyConfig.timeout);
      const nowIso = new Date().toISOString();
      telemetryStore.patchProxiesMap((prev) => {
        const existing = prev[nodeName];
        if (!existing) return prev;
        return {
          ...prev,
          [nodeName]: {
            ...existing,
            history: [...(existing.history || []), { time: nowIso, delay: res.delay }],
          },
        };
      });
    } catch {
      const nowIso = new Date().toISOString();
      telemetryStore.patchProxiesMap((prev) => {
        const existing = prev[nodeName];
        if (!existing) return prev;
        return {
          ...prev,
          [nodeName]: {
            ...existing,
            history: [...(existing.history || []), { time: nowIso, delay: 0 }],
          },
        };
      });
    } finally {
      setTestingNodes((prev) => ({ ...prev, [nodeName]: false }));
    }
  };

  const handleTestGroup = async (e: React.MouseEvent, groupName: string) => {
    e.stopPropagation();
    setTestingGroups((prev) => ({ ...prev, [groupName]: true }));
    try {
      const delays = await api.testGroupDelay(groupName, latencyConfig.url, latencyConfig.timeout);
      const nowIso = new Date().toISOString();
      // Apply returned delay map directly without refetching the entire /proxies + /providers payload
      if (delays && typeof delays === 'object') {
        const groupType = (proxiesMap[groupName]?.type || '').toLowerCase();
        telemetryStore.patchProxiesMap((prev) => {
          const next = { ...prev };
          const groupMembers = prev[groupName]?.all || Object.keys(delays);
          for (const member of groupMembers) {
            const existing = next[member];
            if (!existing) continue;
            if (typeof delays[member] === 'number') {
              next[member] = {
                ...existing,
                history: [...(existing.history || []), { time: nowIso, delay: delays[member] }],
              };
            } else if (!isProxyGroupType(existing.type)) {
              // Mark timed-out leaf nodes as 0, but avoid falsely marking nested proxy groups as timed out
              next[member] = {
                ...existing,
                history: [...(existing.history || []), { time: nowIso, delay: 0 }],
              };
            }
          }
          return next;
        });
        // Auto-selecting groups (URLTest/Fallback/Smart) may change `now` after a group delay test
        if (groupType !== 'selector') {
          void api
            .getProxies()
            .then((res) => {
              if (res?.proxies) telemetryStore.setProxiesCache(res.proxies);
            })
            .catch(() => {});
        }
      }
      pushToast(`已完成「${groupName}」分组测速`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '分组测速失败', 'error');
    } finally {
      setTestingGroups((prev) => ({ ...prev, [groupName]: false }));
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

  const renderGroupCard = (group: ProxyItem) => {
    const isExpanded = Boolean(expandedGroups[group.name]) || Boolean(deferredSearch.trim());
    const isTesting = Boolean(testingGroups[group.name]);
    const nodes = isExpanded ? getFilteredNodes(group) : [];
    const canSelect = group.type.toLowerCase() === 'selector';
    const glyph = extractGroupGlyph(group.name);
    const activeDelay = group.now ? getLatestDelay(proxiesMap[group.now]?.history) : undefined;
    const isGroupHighlighted = highlightedGroup === group.name;

    return (
      <section
        key={group.name}
        ref={(el) => {
          groupRefs.current[group.name] = el;
        }}
        className={`fl-group-card p-3.5 sm:p-4 transition-all ${
          isGroupHighlighted ? 'ring-2 ring-[var(--md-primary)]' : ''
        }`}
      >
        {/* Group Header */}
        <div
          onClick={() => toggleGroup(group.name)}
          className="flex items-center justify-between gap-3 cursor-pointer select-none"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-[14px] bg-[var(--md-surface-low)] flex items-center justify-center text-sm font-semibold text-[var(--md-text-muted)] shrink-0">
              {glyph}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <div className="text-[15px] font-semibold leading-snug truncate">
                  {group.name}
                </div>
                {features.showNodeDetails && group.all && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-[var(--md-surface-low)] text-[var(--md-text-muted)] tabular-nums shrink-0">
                    {group.all.length}
                  </span>
                )}
              </div>
              <div className="text-xs text-[var(--md-text-muted)] truncate mt-0.5">
                {group.now || '—'}
              </div>
            </div>
          </div>

          {isExpanded ? (
            <div
              className="flex items-center gap-1 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="inline-flex items-center gap-0.5 p-1 rounded-full bg-[var(--md-surface-low)]">
                <button
                  onClick={(e) => handleLocateActive(e, group)}
                  className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--md-text-muted)] hover:bg-[var(--md-surface-high)] hover:text-[var(--md-text)] transition-colors cursor-pointer"
                  title="定位当前选中节点"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={(e) => void handleTestGroup(e, group.name)}
                  disabled={isTesting}
                  className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--md-text-muted)] hover:bg-[var(--md-surface-high)] hover:text-[var(--md-primary)] transition-colors cursor-pointer disabled:opacity-50"
                  title="测试该分组延迟"
                >
                  <Zap
                    className={`w-3.5 h-3.5 fill-current ${isTesting ? 'animate-pulse text-[var(--md-primary)]' : ''}`}
                  />
                </button>
              </div>
              <button
                onClick={() => toggleGroup(group.name)}
                className="w-8 h-8 rounded-full bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] flex items-center justify-center text-[var(--md-text)] transition-colors cursor-pointer"
                title="收起分组"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              {activeDelay !== undefined && (
                <span
                  className={`text-xs font-semibold tabular-nums ${getPlainLatencyTextClass(activeDelay)}`}
                >
                  {activeDelay <= 0 ? '超时' : `${activeDelay} ms`}
                </span>
              )}
              <span className="text-xs text-[var(--md-text-muted)] font-medium">
                {formatProxyTypeLabel(group.type)}
              </span>
              <span className="w-7 h-7 rounded-full bg-[var(--md-surface-low)] flex items-center justify-center text-[var(--md-text-muted)]">
                <ChevronRight className="w-4 h-4" />
              </span>
            </div>
          )}
        </div>

        {/* Expanded 2-Column Inner Node Sub-Cards (FlClash App Style) */}
        {isExpanded && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3.5">
            {nodes.map(({ name, detail, delay }) => {
              const isSelected = group.now === name;
              const isNodeTesting = Boolean(testingNodes[name]);
              const nodeKey = `${group.name}::${name}`;
              const isHighlighted = highlightedNode === nodeKey;

              return (
                <div
                  key={name}
                  ref={(el) => {
                    nodeRefs.current[nodeKey] = el;
                  }}
                  onClick={() => canSelect && void handleSelectNode(group.name, name)}
                  className={`rounded-[16px] px-3.5 py-3 min-h-[78px] flex flex-col justify-between gap-2.5 transition-all ${
                    canSelect ? 'cursor-pointer' : ''
                  } ${
                    isHighlighted
                      ? 'ring-2 ring-[var(--md-primary)]'
                      : ''
                  }`}
                  style={{
                    backgroundColor: isSelected
                      ? 'color-mix(in srgb, var(--md-primary-container) 55%, var(--md-surface-low))'
                      : 'var(--md-surface-low)',
                    contentVisibility: 'auto',
                    containIntrinsicSize: 'auto 78px',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-[13.5px] font-medium leading-snug line-clamp-2 break-all text-[var(--md-text)]">
                      {name}
                    </div>
                    {isSelected && (
                      <span
                        className="w-5 h-5 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                        style={{
                          backgroundColor: 'var(--md-primary)',
                          color: 'var(--md-on-primary)',
                        }}
                      >
                        <Check className="w-3 h-3 stroke-[3]" />
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[11px] text-[var(--md-text-muted)] truncate">
                        {formatProxyTypeLabel(detail?.type)}
                      </span>
                      {features.showNodeDetails && detail?.udp && (
                        <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full bg-[var(--md-surface)] text-[var(--md-primary)] shrink-0">
                          UDP
                        </span>
                      )}
                    </div>

                    <button
                      onClick={(e) => void handleTestSingle(e, name)}
                      className={`inline-flex items-center justify-end text-xs font-semibold tabular-nums cursor-pointer hover:opacity-80 ${getPlainLatencyTextClass(
                        delay
                      )}`}
                      title={`点击测速 (${latencyConfig.url})`}
                    >
                      {isNodeTesting ? (
                        <Zap className="w-3.5 h-3.5 animate-pulse" />
                      ) : delay === undefined ? (
                        <Zap className="w-3.5 h-3.5" />
                      ) : delay <= 0 ? (
                        '超时'
                      ) : (
                        `${delay} ms`
                      )}
                    </button>
                  </div>
                </div>
              );
            })}

            {nodes.length === 0 && (
              <div className="col-span-full py-4 text-center text-xs text-[var(--md-text-muted)]">
                没有符合过滤条件的节点
              </div>
            )}
          </div>
        )}
      </section>
    );
  };

  if (!concordConnected) {
    return (
      <div className="fl-group-card p-10 text-center space-y-3">
        <WifiOff className="w-10 h-10 mx-auto text-[var(--md-text-muted)]" />
        <h2 className="text-base font-semibold">未连接到 Concord 内核</h2>
        <p className="text-xs text-[var(--md-text-muted)]">
          请先在「仪表盘」启动 Concord 内核，或在「配置」中导入并启用 Clash 订阅。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Compact FlClash Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-0.5 p-1 rounded-full bg-[var(--md-surface)] shadow-2xs">
            {(['rule', 'global', 'direct'] as const).map((m) => {
              const active = (concordConfig?.mode || 'rule').toLowerCase() === m;
              return (
                <button
                  key={m}
                  onClick={() => void handleModeChange(m)}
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

          <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--md-surface)] shadow-2xs min-w-[180px] sm:min-w-[230px]">
            <Search className="w-3.5 h-3.5 text-[var(--md-text-muted)] shrink-0" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索策略组或节点..."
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
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <CustomSelect
            value={sortMode}
            options={PROXY_SORT_OPTIONS}
            onChange={(v) => setSortMode(v)}
            icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
            variant="surface"
            ariaLabel="代理节点排序"
          />

          <button
            onClick={() => setHideUnavailable((v) => !v)}
            className="px-3 py-1.5 rounded-full text-xs font-medium shadow-2xs transition-colors cursor-pointer"
            style={
              hideUnavailable
                ? {
                    backgroundColor: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                  }
                : {
                    backgroundColor: 'var(--md-surface)',
                    color: 'var(--md-text-muted)',
                  }
            }
          >
            隐藏超时
          </button>

          <button
            onClick={toggleExpandAll}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface)] shadow-2xs text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
            title={anyExpanded ? '收起全部策略组' : '展开全部策略组'}
          >
            {anyExpanded ? (
              <ChevronsDownUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronsUpDown className="w-3.5 h-3.5" />
            )}
            <span>{anyExpanded ? '全部收起' : '全部展开'}</span>
          </button>

          <button
            onClick={() => void loadProxies()}
            disabled={loading}
            className="p-2 rounded-full bg-[var(--md-surface)] shadow-2xs text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
            title="刷新节点"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Single-DOM Responsive Proxy Group Cards (eliminates 2x DOM duplication) */}
      {visibleGroups.length > 0 ? (
        isDesktop ? (
          <div className="grid grid-cols-2 gap-4 items-start">
            <div className="flex flex-col gap-3.5">
              {leftColumn.map((group) => renderGroupCard(group))}
            </div>
            <div className="flex flex-col gap-3.5">
              {rightColumn.map((group) => renderGroupCard(group))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            {visibleGroups.map((group) => renderGroupCard(group))}
          </div>
        )
      ) : (
        <div className="fl-group-card p-8 text-center text-sm text-[var(--md-text-muted)]">
          当前没有匹配的策略组
        </div>
      )}

      {/* Proxy Providers */}
      {providers.length > 0 && (
        <section className="space-y-2.5 pt-2">
          <h3 className="text-sm font-semibold flex items-center gap-2 px-1">
            <Server className="w-4 h-4 text-[var(--md-primary)]" />
            代理集合（Providers）
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {providers.map((p) => {
              const used =
                (p.subscriptionInfo?.Upload || 0) + (p.subscriptionInfo?.Download || 0);
              const total = p.subscriptionInfo?.Total || 0;
              const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;

              return (
                <div key={p.name} className="fl-group-card p-4 space-y-2.5">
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
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer"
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
                        <span>
                          共 {formatBytes(total)} ({pct}%)
                        </span>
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
