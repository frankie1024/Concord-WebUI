import React, { useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Radar,
  Search,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { useApp } from '../store/appStore';
import type { DnsQueryResponse } from '../types';
import { copyToClipboard } from '../utils/browser';

const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'HTTPS', 'TXT', 'MX', 'NS'] as const;

const PRESET_DOMAINS = [
  'www.google.com',
  'github.com',
  'www.baidu.com',
  'api.openai.com',
  'www.youtube.com',
  'cloudflare.com',
];

const DNS_TYPE_NAMES: Record<number, string> = {
  1: 'A',
  2: 'NS',
  5: 'CNAME',
  6: 'SOA',
  15: 'MX',
  16: 'TXT',
  28: 'AAAA',
  33: 'SRV',
  65: 'HTTPS',
};

const RCODE_MAP: Record<number, { label: string; ok: boolean }> = {
  0: { label: 'NOERROR', ok: true },
  1: { label: 'FORMERR', ok: false },
  2: { label: 'SERVFAIL', ok: false },
  3: { label: 'NXDOMAIN', ok: false },
  4: { label: 'NOTIMP', ok: false },
  5: { label: 'REFUSED', ok: false },
};

interface QueryRecord {
  id: number;
  domain: string;
  type: string;
  elapsedMs: number;
  queriedAt: string;
  response: DnsQueryResponse;
}

export const DnsQueryPage: React.FC = () => {
  const { api, concordConnected, pushToast } = useApp();

  const [domain, setDomain] = useState('www.google.com');
  const [recordType, setRecordType] = useState<string>('A');
  const [loading, setLoading] = useState(false);
  const [current, setCurrent] = useState<QueryRecord | null>(null);
  const [history, setHistory] = useState<QueryRecord[]>([]);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  const runQuery = async (targetDomain = domain, targetType = recordType) => {
    const cleaned = targetDomain.trim();
    if (!cleaned) return;
    setLoading(true);
    const start = performance.now();
    try {
      const response = await api.queryDns(cleaned, targetType);
      const elapsedMs = Math.max(1, Math.round(performance.now() - start));
      const record: QueryRecord = {
        id: Date.now(),
        domain: cleaned,
        type: targetType,
        elapsedMs,
        queriedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        response,
      };
      setCurrent(record);
      setHistory((prev) => [record, ...prev.filter((r) => !(r.domain === cleaned && r.type === targetType))].slice(0, 12));
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'DNS 查询失败（请确认配置已启用 dns）', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runQuery();
  };

  const handleFlushFakeIp = async () => {
    try {
      await api.flushFakeIpCache();
      pushToast('Fake-IP 缓存已清空', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '清空缓存失败', 'error');
    }
  };

  const handleCopy = async (value: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedValue(value);
      setTimeout(() => setCopiedValue((prev) => (prev === value ? null : prev)), 1500);
    } else {
      pushToast('复制失败', 'error');
    }
  };

  if (!concordConnected) {
    return (
      <div className="md-card p-10 text-center space-y-3">
        <WifiOff className="w-10 h-10 mx-auto text-[var(--md-text-muted)]" />
        <h2 className="text-base font-semibold">未连接到 Concord 内核</h2>
        <p className="text-xs text-[var(--md-text-muted)]">
          连接内核后可通过 <code className="font-mono">/dns/query</code> 实时测试分流 DNS 解析结果。
        </p>
      </div>
    );
  }

  const rcodeInfo = current
    ? RCODE_MAP[current.response.Status] || { label: `RCODE ${current.response.Status}`, ok: false }
    : null;
  const answers = current?.response.Answer || [];

  return (
    <div className="space-y-4">
      {/* Query Bar Card */}
      <section className="md-card p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Radar className="w-4 h-4 text-[var(--md-primary)]" />
              DNS 解析诊断
            </h2>
            <p className="text-xs text-[var(--md-text-muted)] mt-0.5">
              调用 Concord 内核内置 DNS 引擎，实时验证 Fake-IP、nameserver 分流与解析耗时
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleFlushFakeIp()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5 text-[var(--md-primary)]" />
            清理 Fake-IP 缓存
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2.5">
          <div className="flex-1 flex items-center gap-2 px-4 py-2.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] focus-within:border-[var(--md-primary)]">
            <Search className="w-4 h-4 text-[var(--md-text-muted)] shrink-0" />
            <input
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="输入域名，例如 www.google.com"
              className="w-full bg-transparent text-sm outline-none placeholder:text-[var(--md-text-muted)]"
            />
          </div>

          <select
            value={recordType}
            onChange={(e) => setRecordType(e.target.value)}
            className="px-4 py-2.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm font-medium outline-none cursor-pointer"
          >
            {RECORD_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <button
            type="submit"
            disabled={loading || !domain.trim()}
            className="px-6 py-2.5 rounded-full text-sm font-semibold cursor-pointer disabled:opacity-50 shrink-0"
            style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            {loading ? '查询中...' : '解析查询'}
          </button>
        </form>

        {/* Quick Presets */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] text-[var(--md-text-muted)] mr-1">快捷测试：</span>
          {PRESET_DOMAINS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => {
                setDomain(preset);
                void runQuery(preset, recordType);
              }}
              className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] transition-colors cursor-pointer"
            >
              {preset}
            </button>
          ))}
        </div>
      </section>

      {/* Current Result */}
      {current && (
        <section className="md-card p-5 space-y-3.5">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-semibold font-mono">{current.domain}</span>
              <span
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                style={{
                  backgroundColor: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }}
              >
                {current.type}
              </span>
              {rcodeInfo && (
                <span
                  className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                    rcodeInfo.ok
                      ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                      : 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {rcodeInfo.label}
                </span>
              )}
            </div>
            <div className="text-xs text-[var(--md-text-muted)] tabular-nums flex items-center gap-2">
              <Clock className="w-3.5 h-3.5" />
              <span>{current.elapsedMs} ms</span>
              <span>·</span>
              <span>{answers.length} 条记录</span>
            </div>
          </div>

          {answers.length === 0 ? (
            <div className="rounded-2xl bg-[var(--md-surface-low)] p-6 text-center text-xs text-[var(--md-text-muted)]">
              本次查询未返回 Answer 记录（状态：{rcodeInfo?.label}）
            </div>
          ) : (
            <div className="space-y-2">
              {answers.map((ans, idx) => {
                const typeLabel = DNS_TYPE_NAMES[ans.type] || `TYPE${ans.type}`;
                const isCopied = copiedValue === ans.data;
                return (
                  <div
                    key={`${ans.name}-${ans.data}-${idx}`}
                    className="rounded-2xl bg-[var(--md-surface-low)] px-4 py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--md-surface-high)] text-[var(--md-primary)]">
                          {typeLabel}
                        </span>
                        <span className="text-sm font-mono font-semibold break-all">
                          {ans.data}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--md-text-muted)] font-mono flex items-center gap-2 flex-wrap">
                        <span>{ans.name}</span>
                        <span>·</span>
                        <span>TTL {ans.TTL}s</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopy(ans.data)}
                      className="p-2 rounded-full hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer shrink-0"
                      title="复制记录值"
                    >
                      {isCopied ? (
                        <Check className="w-4 h-4 text-emerald-500" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Recent Query History */}
      {history.length > 0 && (
        <section className="md-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">最近查询记录</h3>
            <button
              type="button"
              onClick={() => setHistory([])}
              className="text-xs text-[var(--md-text-muted)] hover:text-[var(--md-primary)] cursor-pointer"
            >
              清空记录
            </button>
          </div>
          <div className="divide-y divide-[var(--md-outline-variant)]">
            {history.map((item) => {
              const firstAns = item.response.Answer?.[0]?.data;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setDomain(item.domain);
                    setRecordType(item.type);
                    setCurrent(item);
                  }}
                  className="w-full py-2.5 px-2 hover:bg-[var(--md-surface-low)] rounded-xl flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--md-surface-high)] text-[var(--md-text-muted)] shrink-0">
                      {item.type}
                    </span>
                    <span className="text-xs font-mono font-medium truncate">{item.domain}</span>
                    {firstAns && (
                      <span className="text-[11px] font-mono text-[var(--md-text-muted)] truncate hidden sm:inline">
                        → {firstAns}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--md-text-muted)] tabular-nums shrink-0">
                    {item.elapsedMs} ms · {item.queriedAt}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
