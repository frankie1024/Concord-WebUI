import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Layers, RefreshCw, Search, WifiOff } from 'lucide-react';
import { useApp } from '../store/appStore';
import type { RuleItem, RuleProvider } from '../types';
import { formatRelativeTime } from '../utils/format';

export const RulesPage: React.FC = () => {
  const { api, concordConnected, pushToast } = useApp();
  const [rules, setRules] = useState<RuleItem[]>([]);
  const [providers, setProviders] = useState<RuleProvider[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [updatingProvider, setUpdatingProvider] = useState<string | null>(null);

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
          <h3 className="text-sm font-semibold flex items-center gap-2 px-1">
            <Layers className="w-4 h-4 text-[var(--md-primary)]" />
            规则集合（Rule Providers）
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {providers.map((p) => (
              <div key={p.name} className="md-card p-4 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">{p.name}</div>
                  <div className="text-[11px] text-[var(--md-text-muted)] mt-0.5">
                    {p.behavior} · {p.ruleCount} 条
                    {p.updatedAt ? ` · ${formatRelativeTime(p.updatedAt)}` : ''}
                  </div>
                </div>
                <button
                  onClick={() => void handleUpdateProvider(p.name)}
                  disabled={updatingProvider === p.name}
                  className="p-2 rounded-full bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer shrink-0"
                  title="更新规则集"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${updatingProvider === p.name ? 'animate-spin' : ''}`}
                  />
                </button>
              </div>
            ))}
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
