import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Search, Trash2, WifiOff } from 'lucide-react';
import { useApp } from '../store/appStore';
import type { LogEntry } from '../types';

const LEVELS = ['all', 'debug', 'info', 'warning', 'error'] as const;

export const LogsPage: React.FC = () => {
  const { api, concordConnected } = useApp();
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [levelFilter, setLevelFilter] = useState<(typeof LEVELS)[number]>('all');
  const [search, setSearch] = useState('');
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const nextId = useRef(1);

  useEffect(() => {
    if (!concordConnected) return;
    let closed = false;
    const ws = new WebSocket(api.buildConcordWsUrl('/logs?level=debug'));
    ws.onmessage = (evt) => {
      if (closed || pausedRef.current) return;
      try {
        const data = JSON.parse(String(evt.data)) as { type?: string; payload?: string };
        const entry: LogEntry = {
          id: nextId.current++,
          time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          type: (data.type || 'info').toLowerCase(),
          payload: data.payload || String(evt.data),
        };
        setLogs((prev) => [entry, ...prev.slice(0, 399)]);
      } catch {
        // ignore
      }
    };
    return () => {
      closed = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
  }, [api, concordConnected]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((item) => {
      if (levelFilter !== 'all' && item.type !== levelFilter) return false;
      if (q && !item.payload.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logs, levelFilter, search]);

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
          <Search className="w-3.5 h-3.5 text-[var(--md-text-muted)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="过滤日志内容..."
            className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--md-text-muted)]"
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setPaused((p) => !p)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {paused ? '继续' : '暂停'}
          </button>
          <button
            onClick={() => setLogs([])}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            清空
          </button>
        </div>
      </div>

      <div className="md-card p-3 font-mono text-xs space-y-1.5 max-h-[68vh] overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="p-8 text-center font-sans text-sm text-[var(--md-text-muted)]">
            等待 Concord 内核日志推送...
          </div>
        ) : (
          filtered.map((entry) => (
            <div
              key={entry.id}
              className="flex items-start gap-2.5 px-3 py-1.5 rounded-xl hover:bg-[var(--md-surface-low)]"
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
              <span className="break-all leading-relaxed">{entry.payload}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
