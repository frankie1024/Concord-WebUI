import React, { useState } from 'react';
import { Globe2, MapPin, RefreshCw, Signal } from 'lucide-react';
import { useApp } from '../store/appStore';
import type { NetCheckResponse } from '../types';

export const NetCheckCard: React.FC = () => {
  const { api, connSettings, pushToast } = useApp();
  const [data, setData] = useState<NetCheckResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const handleCheck = async () => {
    if (connSettings.mode === 'remote') {
      pushToast('出口 IP 与多站点探测仅在内置托管模式下可用', 'info');
      return;
    }
    setLoading(true);
    try {
      const res = await api.runNetCheck();
      setData(res);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '网络检测失败', 'error');
    } finally {
      setLoading(false);
    }
  };

  const latencyClass = (ms: number | null, ok: boolean) => {
    if (!ok || ms === null) return 'text-rose-500';
    if (ms < 180) return 'text-emerald-600 dark:text-emerald-400';
    if (ms < 450) return 'text-amber-600 dark:text-amber-400';
    return 'text-rose-500';
  };

  return (
    <section className="md-card p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Globe2 className="w-4 h-4 text-[var(--md-primary)]" />
            出口 IP 与站点连通性
          </h2>
          <p className="text-xs text-[var(--md-text-muted)] mt-0.5">
            {data
              ? data.viaProxy
                ? `经由 Concord 本地代理 (:${data.proxyPort}) 探测`
                : '内核未运行，当前为宿主机直连探测'
              : '点击检测当前代理出口归属地及常见站点延迟'}
          </p>
        </div>

        <button
          onClick={() => void handleCheck()}
          disabled={loading || connSettings.mode === 'remote'}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
          style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? '检测中...' : '立即检测'}
        </button>
      </div>

      {data && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          {/* Exit IP Summary */}
          <div className="lg:col-span-5 rounded-2xl bg-[var(--md-surface-low)] p-4 flex flex-col justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs text-[var(--md-text-muted)]">
              <MapPin className="w-3.5 h-3.5 text-[var(--md-primary)]" />
              <span>当前出口地址</span>
            </div>
            {data.exitIp ? (
              <>
                <div className="text-lg font-bold font-mono tracking-tight">
                  {data.exitIp.ip}
                </div>
                <div className="text-xs text-[var(--md-text-muted)] space-y-0.5">
                  <div>
                    {[data.exitIp.country, data.exitIp.region, data.exitIp.city]
                      .filter(Boolean)
                      .join(' · ') || '未知地区'}
                  </div>
                  {data.exitIp.isp && <div className="truncate">{data.exitIp.isp}</div>}
                </div>
              </>
            ) : (
              <div className="text-xs text-[var(--md-text-muted)]">未能获取到出口 IP 信息</div>
            )}
          </div>

          {/* Site Connectivity Probes */}
          <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {data.probes.map((probe) => (
              <div
                key={probe.name}
                className="rounded-2xl bg-[var(--md-surface-low)] px-3.5 py-3 flex flex-col justify-between gap-1.5"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold">{probe.name}</span>
                  <Signal
                    className={`w-3.5 h-3.5 ${
                      probe.ok ? 'text-emerald-500' : 'text-rose-500'
                    }`}
                  />
                </div>
                <div className={`text-sm font-bold tabular-nums ${latencyClass(probe.latencyMs, probe.ok)}`}>
                  {probe.ok && probe.latencyMs !== null ? `${probe.latencyMs} ms` : '不可达'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
