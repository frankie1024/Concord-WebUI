import React, { useMemo, useState } from 'react';
import { BarChart3, RotateCcw } from 'lucide-react';
import { useApp } from '../store/appStore';
import { telemetryStore, useTrafficAnalytics } from '../store/telemetryStore';
import { formatBytes } from '../utils/format';

type StatTab = 'proxy' | 'host' | 'rule';

export const TrafficStatsCard: React.FC = React.memo(() => {
  const { pushToast } = useApp();
  const trafficAnalytics = useTrafficAnalytics();
  const [tab, setTab] = useState<StatTab>('proxy');

  const rows = useMemo(() => {
    const source =
      tab === 'proxy'
        ? trafficAnalytics.byProxy
        : tab === 'host'
          ? trafficAnalytics.byHost
          : trafficAnalytics.byRule;

    const list = Object.entries(source).map(([key, bucket]) => ({
      key,
      download: bucket.download,
      upload: bucket.upload,
      total: bucket.download + bucket.upload,
      hits: bucket.hits,
    }));

    list.sort((a, b) => b.total - a.total || b.hits - a.hits);
    return list.slice(0, 8);
  }, [trafficAnalytics, tab]);

  const maxTotal = Math.max(1, rows[0]?.total || 1);
  const grandTotal = trafficAnalytics.totalDownload + trafficAnalytics.totalUpload;

  const handleReset = () => {
    telemetryStore.resetTrafficAnalytics();
    pushToast('已重置本机流量统计', 'info');
  };

  return (
    <section className="md-card p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[var(--md-primary)]" />
            多维度流量统计
          </h2>
          <p className="text-xs text-[var(--md-text-muted)] mt-0.5 tabular-nums">
            累计 {formatBytes(grandTotal)}（↓ {formatBytes(trafficAnalytics.totalDownload)} · ↑{' '}
            {formatBytes(trafficAnalytics.totalUpload)}）
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-0.5 p-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
            {([
              ['proxy', '出站节点'],
              ['host', '目标域名'],
              ['rule', '命中规则'],
            ] as [StatTab, string][]).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className="px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer"
                style={
                  tab === id
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : { color: 'var(--md-text-muted)' }
                }
              >
                {label}
              </button>
            ))}
          </div>

          <button
            onClick={handleReset}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] cursor-pointer"
            title="重置统计数据"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            重置
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-2xl bg-[var(--md-surface-low)] p-6 text-center text-xs text-[var(--md-text-muted)]">
          暂无流量记录，产生代理连接后会自动按节点、域名和规则汇总。
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {rows.map((row) => {
            const pct = Math.max(4, Math.round((row.total / maxTotal) * 100));
            return (
              <div
                key={row.key}
                className="rounded-2xl bg-[var(--md-surface-low)] px-3.5 py-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium truncate" title={row.key}>
                    {row.key}
                  </span>
                  <span className="font-semibold tabular-nums shrink-0">
                    {formatBytes(row.total)}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-[var(--md-surface-high)] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${pct}%`, backgroundColor: 'var(--md-primary)' }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-[var(--md-text-muted)] tabular-nums">
                  <span>{row.hits} 次连接</span>
                  <span>
                    ↓ {formatBytes(row.download)} · ↑ {formatBytes(row.upload)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
});
