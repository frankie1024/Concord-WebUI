import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Info, Pause, Play, RefreshCw, Search, Trash2, WifiOff, X } from 'lucide-react';
import { VirtualList } from '../components/VirtualList';
import { useApp } from '../store/appStore';
import { telemetryStore, useLogsState } from '../store/telemetryStore';
import type { LogEntry } from '../types';
import { copyToClipboard } from '../utils/browser';

const LEVELS = ['all', 'debug', 'info', 'warning', 'error'] as const;

export const LogsPage: React.FC = () => {
  const { connSettings, concordConnected, concordConfig, reloadRecentLogs, setPage, pushToast } = useApp();
  const { items: logs, paused: logsPaused, status: logStreamStatus, level: logStreamLevel } =
    useLogsState();

  const [levelFilter, setLevelFilter] = useState<(typeof LEVELS)[number]>('all');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [reloadingHistory, setReloadingHistory] = useState(false);
  const [selectedLog, setSelectedLog] = useState<LogEntry | null>(null);
  const [copiedLog, setCopiedLog] = useState(false);

  // On-demand log stream retention: ONLY subscribe to /logs while LogsPage is mounted!
  useEffect(() => {
    return telemetryStore.retainLogStream();
  }, []);

  // Only request ?level=debug while the user is actively viewing the DEBUG tab
  useEffect(() => {
    telemetryStore.setDebugLogsActive(levelFilter === 'debug');
    return () => {
      telemetryStore.setDebugLogsActive(false);
    };
  }, [levelFilter]);

  const handleReloadHistory = async () => {
    setReloadingHistory(true);
    try {
      await reloadRecentLogs();
    } finally {
      setReloadingHistory(false);
    }
  };

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    return logs.filter((item) => {
      if (levelFilter !== 'all' && item.type !== levelFilter) return false;
      if (q && !item.payload.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logs, levelFilter, deferredSearch]);

  const badgeStyle = (type: string) => {
    switch (type) {
      case 'error':
        return 'bg-rose-500/15 text-rose-600 dark:text-rose-400';
      case 'warning':
        return 'bg-amber-500/15 text-amber-600 dark:text-amber-400';
      case 'debug':
        return 'bg-slate-500/15 text-slate-500 dark:text-slate-400';
      default:
        return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
    }
  };

  const isSilent = (concordConfig?.['log-level'] || '').toLowerCase() === 'silent';

  if (!concordConnected && logs.length === 0) {
    return (
      <div className="md-card p-10 text-center space-y-3">
        <WifiOff className="w-10 h-10 mx-auto text-[var(--md-text-muted)]" />
        <h2 className="text-base font-semibold">未连接到 Concord 内核</h2>
        {connSettings.mode === 'managed' && (
          <button
            type="button"
            onClick={() => void handleReloadHistory()}
            disabled={reloadingHistory}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${reloadingHistory ? 'animate-spin' : ''}`} />
            读取内核启动日志
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="md-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
          {LEVELS.map((lvl) => {
            const active = levelFilter === lvl;
            return (
              <button
                key={lvl}
                onClick={() => setLevelFilter(lvl)}
                className="px-2.5 py-1 rounded-full text-xs font-semibold uppercase cursor-pointer transition-all"
                style={
                  active
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : { color: 'var(--md-text-muted)' }
                }
              >
                {lvl === 'all' ? '全部' : lvl}
              </button>
            );
          })}
        </div>

        <div className="flex flex-1 min-w-[180px] max-w-sm items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
          <Search className="w-3.5 h-3.5 text-[var(--md-text-muted)] shrink-0" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="过滤日志内容..."
            className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--md-text-muted)]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="p-0.5 rounded-full hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] cursor-pointer shrink-0"
              title="清空过滤"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-[var(--md-text-muted)]"
            title="当前 WebSocket 日志流状态与订阅级别"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                logStreamStatus === 'connected'
                  ? 'bg-emerald-500'
                  : logStreamStatus === 'connecting'
                    ? 'bg-amber-500 animate-pulse'
                    : 'bg-slate-400'
              }`}
            />
            {logStreamStatus === 'connected'
              ? `实时 ${logStreamLevel.toUpperCase()}`
              : logStreamStatus === 'connecting'
                ? '连接中'
                : '未连接'}
          </span>

          {connSettings.mode === 'managed' && (
            <button
              type="button"
              onClick={() => void handleReloadHistory()}
              disabled={reloadingHistory}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
              title="从托管后端加载 Concord 近期历史日志"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${reloadingHistory ? 'animate-spin' : ''}`} />
              历史
            </button>
          )}

          <button
            type="button"
            onClick={() => telemetryStore.setLogsPaused(!logsPaused)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            {logsPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {logsPaused ? '继续' : '暂停'}
          </button>
          <button
            type="button"
            onClick={() => {
              telemetryStore.clearLogs();
              setSelectedLog(null);
            }}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            清空
          </button>
        </div>
      </div>

      {levelFilter === 'debug' && (
        <div className="rounded-2xl px-4 py-2.5 text-xs bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-[var(--md-text-muted)] flex items-center gap-2">
          <Info className="w-4 h-4 shrink-0 text-[var(--md-primary)]" />
          <span>
            已按需开启 DEBUG 调试流（含 HTTP/2、TLS 等底层协议帧，例如{' '}
            <code className="font-mono">GoAway(NO_ERROR)</code> /{' '}
            <code className="font-mono">Reset(CANCEL)</code> 均属正常连接复用与回收）。切回「全部 / INFO」后将自动恢复常规日志级别。
          </span>
        </div>
      )}

      {selectedLog && (
        <div className="rounded-2xl px-4 py-3 bg-[var(--md-surface)] border border-[var(--md-primary)]/40 shadow-xs space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] text-[var(--md-text-muted)] tabular-nums">
                {selectedLog.time}
              </span>
              <span
                className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded-md ${badgeStyle(
                  selectedLog.type
                )}`}
              >
                {selectedLog.type}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  const text = `[${selectedLog.time}] [${selectedLog.type.toUpperCase()}] ${selectedLog.payload}`;
                  void copyToClipboard(text).then((ok) => {
                    if (ok) {
                      setCopiedLog(true);
                      setTimeout(() => setCopiedLog(false), 1400);
                    } else {
                      pushToast('复制失败', 'error');
                    }
                  });
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer"
              >
                {copiedLog ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                {copiedLog ? '已复制' : '复制'}
              </button>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="p-1 rounded-full hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] cursor-pointer"
                title="关闭详情"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <pre className="font-mono text-xs whitespace-pre-wrap break-all leading-relaxed text-[var(--md-text)]">
            {selectedLog.payload}
          </pre>
        </div>
      )}

      <div className="md-card p-3 font-mono text-xs">
        {filtered.length === 0 ? (
          <div className="p-8 text-center font-sans text-sm text-[var(--md-text-muted)] space-y-2">
            {logs.length > 0 ? (
              <p>当前筛选条件下无匹配日志（共已缓冲 {logs.length} 条）</p>
            ) : isSilent && levelFilter !== 'debug' ? (
              <div className="space-y-2.5">
                <p>当前内核日志级别为 silent（静默），请在「设置 → 连接与安全」调整为 info 或切换到 DEBUG 查看</p>
                <button
                  type="button"
                  onClick={() => setPage('settings')}
                  className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                  }}
                >
                  前往设置
                </button>
              </div>
            ) : (
              <p>
                {logStreamStatus === 'connected'
                  ? `已连接 Concord 实时日志流（${logStreamLevel.toUpperCase()}），等待新连接或内核事件...`
                  : '等待 Concord 内核日志推送...'}
              </p>
            )}
          </div>
        ) : (
          <VirtualList
            items={filtered}
            itemHeight={34}
            maxHeight="66vh"
            getKey={(entry) => entry.id}
            renderItem={(entry) => {
              const isSelected = selectedLog?.id === entry.id;
              return (
                <div
                  onClick={() => setSelectedLog((cur) => (cur?.id === entry.id ? null : entry))}
                  className={`h-full flex items-center gap-2.5 px-3 rounded-xl cursor-pointer overflow-hidden transition-colors ${
                    isSelected
                      ? 'bg-[var(--md-primary-container)]/40'
                      : 'hover:bg-[var(--md-surface-low)]'
                  }`}
                >
                  <span className="text-[11px] text-[var(--md-text-muted)] tabular-nums shrink-0">
                    {entry.time}
                  </span>
                  <span
                    className={`text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded-md shrink-0 ${badgeStyle(
                      entry.type
                    )}`}
                  >
                    {entry.type}
                  </span>
                  <span className="truncate" title={entry.payload}>
                    {entry.payload}
                  </span>
                </div>
              );
            }}
          />
        )}
      </div>
    </div>
  );
};
