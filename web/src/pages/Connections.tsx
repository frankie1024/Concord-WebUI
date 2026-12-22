import React, { useMemo, useState } from 'react';
import {
  Layers,
  Pause,
  Play,
  Search,
  Trash2,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import { useApp } from '../store/appStore';
import type { ActiveConnection, ClosedConnection } from '../types';
import { formatBytes } from '../utils/format';

type ConnTab = 'active' | 'closed';
type GroupMode = 'list' | 'host' | 'proxy';

interface GroupedRow {
  key: string;
  count: number;
  download: number;
  upload: number;
  sampleChains: string;
  sampleRule: string;
}

export const ConnectionsPage: React.FC = () => {
  const {
    api,
    concordConnected,
    features,
    liveConnections,
    connectionsSummary,
    closedConnections,
    clearClosedConnections,
    pushToast,
  } = useApp();

  const [tab, setTab] = useState<ConnTab>('active');
  const [groupMode, setGroupMode] = useState<GroupMode>('list');
  const [paused, setPaused] = useState(false);
  const [frozenList, setFrozenList] = useState<ActiveConnection[] | null>(null);
  const [search, setSearch] = useState('');
  const [selectedConn, setSelectedConn] = useState<ActiveConnection | ClosedConnection | null>(null);

  const effectiveTab: ConnTab = features.closedConnections ? tab : 'active';
  const effectiveGroupMode: GroupMode = features.connectionGrouping ? groupMode : 'list';

  const sourceList: (ActiveConnection | ClosedConnection)[] = useMemo(() => {
    if (effectiveTab === 'closed') return closedConnections;
    return paused && frozenList ? frozenList : liveConnections;
  }, [effectiveTab, closedConnections, paused, frozenList, liveConnections]);

  const togglePause = () => {
    if (!paused) {
      setFrozenList([...liveConnections]);
      setPaused(true);
    } else {
      setFrozenList(null);
      setPaused(false);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = [...sourceList];
    list.sort((a, b) => new Date(b.start).getTime() - new Date(a.start).getTime());
    if (!q) return list;
    return list.filter((c) => {
      const target = c.metadata.host || c.metadata.destinationIP || '';
      const chain = (c.chains || []).join(' ');
      const proc = c.metadata.process || c.metadata.processPath || '';
      return (
        target.toLowerCase().includes(q) ||
        chain.toLowerCase().includes(q) ||
        c.rule.toLowerCase().includes(q) ||
        proc.toLowerCase().includes(q) ||
        c.metadata.sourceIP.toLowerCase().includes(q)
      );
    });
  }, [sourceList, search]);

  const groupedRows = useMemo<GroupedRow[]>(() => {
    if (effectiveGroupMode === 'list') return [];
    const map = new Map<string, GroupedRow>();
    for (const c of filtered) {
      const key =
        effectiveGroupMode === 'host'
          ? c.metadata.host || c.metadata.destinationIP || 'unknown'
          : c.chains?.[0] || 'DIRECT';
      const prev = map.get(key);
      if (prev) {
        prev.count += 1;
        prev.download += c.download;
        prev.upload += c.upload;
      } else {
        map.set(key, {
          key,
          count: 1,
          download: c.download,
          upload: c.upload,
          sampleChains: [...(c.chains || [])].reverse().join(' → ') || 'DIRECT',
          sampleRule: c.rulePayload ? `${c.rule}(${c.rulePayload})` : c.rule,
        });
      }
    }
    return [...map.values()].sort((a, b) => b.download + b.upload - (a.download + a.upload));
  }, [filtered, effectiveGroupMode]);

  const handleCloseOne = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await api.closeConnection(id);
      if (selectedConn?.id === id) setSelectedConn(null);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '断开连接失败', 'error');
    }
  };

  const handleCloseAll = async () => {
    try {
      await api.closeAllConnections();
      setSelectedConn(null);
      pushToast('已关闭所有活跃连接', 'info');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '关闭连接失败', 'error');
    }
  };

  if (!concordConnected) {
    return (
      <div className="md-card p-10 text-center space-y-3">
        <WifiOff className="w-10 h-10 mx-auto text-[var(--md-text-muted)]" />
        <h2 className="text-base font-semibold">未连接到 Concord 内核</h2>
        <p className="text-xs text-[var(--md-text-muted)]">连接后将实时推送活跃流量与连接元数据。</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="md-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          {features.closedConnections && (
            <div className="flex items-center gap-0.5 p-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
              <button
                onClick={() => setTab('active')}
                className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer transition-all"
                style={
                  effectiveTab === 'active'
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : { color: 'var(--md-text-muted)' }
                }
              >
                活跃 ({liveConnections.length})
              </button>
              <button
                onClick={() => setTab('closed')}
                className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer transition-all"
                style={
                  effectiveTab === 'closed'
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : { color: 'var(--md-text-muted)' }
                }
              >
                已关闭 ({closedConnections.length})
              </button>
            </div>
          )}

          {features.connectionGrouping && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-xs">
              <Layers className="w-3.5 h-3.5 text-[var(--md-text-muted)]" />
              <select
                value={effectiveGroupMode}
                onChange={(e) => setGroupMode(e.target.value as GroupMode)}
                className="bg-transparent outline-none cursor-pointer"
              >
                <option value="list">明细列表</option>
                <option value="host">按域名聚合</option>
                <option value="proxy">按节点聚合</option>
              </select>
            </div>
          )}

          <div className="flex min-w-[190px] items-center gap-2 px-3.5 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
            <Search className="w-3.5 h-3.5 text-[var(--md-text-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="过滤域名、IP、进程、规则..."
              className="w-full bg-transparent text-xs outline-none placeholder:text-[var(--md-text-muted)]"
            />
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs tabular-nums flex-wrap">
          <span className="text-[var(--md-text-muted)]">
            ↓ <strong className="text-[var(--md-primary)]">{formatBytes(connectionsSummary.downloadTotal)}</strong>
          </span>
          <span className="text-[var(--md-text-muted)]">
            ↑ <strong className="text-emerald-600 dark:text-emerald-400">{formatBytes(connectionsSummary.uploadTotal)}</strong>
          </span>

          {effectiveTab === 'active' ? (
            <>
              <button
                onClick={togglePause}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                {paused ? '继续' : '暂停'}
              </button>

              <button
                onClick={() => void handleCloseAll()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-rose-500/12 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                断开全部
              </button>
            </>
          ) : (
            <button
              onClick={clearClosedConnections}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              清空历史
            </button>
          )}
        </div>
      </div>

      {/* Grouped View OR Detailed List */}
      <div className="md-card overflow-hidden">
        {effectiveGroupMode !== 'list' ? (
          groupedRows.length === 0 ? (
            <div className="p-10 text-center text-sm text-[var(--md-text-muted)]">暂无可聚合的连接数据</div>
          ) : (
            <div className="divide-y divide-[var(--md-outline-variant)]">
              {groupedRows.map((row) => (
                <div
                  key={row.key}
                  onClick={() => {
                    setSearch(row.key);
                    setGroupMode('list');
                  }}
                  className="px-4 py-3 hover:bg-[var(--md-surface-low)] transition-colors flex items-center justify-between gap-4 cursor-pointer"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 tabular-nums"
                        style={{
                          backgroundColor: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }}
                      >
                        {row.count} 条
                      </span>
                      <span className="text-sm font-semibold truncate">{row.key}</span>
                    </div>
                    <div className="text-[11px] text-[var(--md-text-muted)] truncate">
                      {effectiveGroupMode === 'host' ? row.sampleChains : row.sampleRule}
                    </div>
                  </div>
                  <div className="text-right text-[11px] tabular-nums shrink-0">
                    <div className="font-semibold">↓ {formatBytes(row.download)}</div>
                    <div className="text-[var(--md-text-muted)]">↑ {formatBytes(row.upload)}</div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-[var(--md-text-muted)]">
            {effectiveTab === 'closed' ? '暂无已关闭连接历史' : '暂无匹配的活跃连接'}
          </div>
        ) : (
          <div className="divide-y divide-[var(--md-outline-variant)]">
            {filtered.map((conn) => {
              const dest = conn.metadata.host
                ? `${conn.metadata.host}:${conn.metadata.destinationPort}`
                : `${conn.metadata.destinationIP}:${conn.metadata.destinationPort}`;
              const chain = [...(conn.chains || [])].reverse().join(' → ');
              const isClosed = 'closedAt' in conn;

              return (
                <div
                  key={`${conn.id}-${isClosed ? conn.closedAt : 'live'}`}
                  onClick={() => setSelectedConn(conn)}
                  className="px-4 py-3 hover:bg-[var(--md-surface-low)] transition-colors flex items-center justify-between gap-4 cursor-pointer"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-[var(--md-surface-high)] text-[var(--md-text-muted)] shrink-0">
                        {conn.metadata.network}
                      </span>
                      <span className="text-sm font-medium truncate">{dest}</span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-[var(--md-text-muted)] flex-wrap">
                      <span className="font-medium text-[var(--md-primary)]">{chain || 'DIRECT'}</span>
                      <span>·</span>
                      <span className="truncate max-w-[260px]">
                        {conn.rule}
                        {conn.rulePayload ? `(${conn.rulePayload})` : ''}
                      </span>
                      {conn.metadata.process && (
                        <>
                          <span>·</span>
                          <span>{conn.metadata.process}</span>
                        </>
                      )}
                      {isClosed && (
                        <>
                          <span>·</span>
                          <span>关闭于 {new Date(conn.closedAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right text-[11px] tabular-nums">
                      <div className="font-medium">↓ {formatBytes(conn.download)}</div>
                      <div className="text-[var(--md-text-muted)]">↑ {formatBytes(conn.upload)}</div>
                    </div>
                    {!isClosed && (
                      <button
                        onClick={(e) => void handleCloseOne(e, conn.id)}
                        className="p-1.5 rounded-full hover:bg-rose-500/15 hover:text-rose-500 text-[var(--md-text-muted)] cursor-pointer"
                        title="断开该连接"
                      >
                        <XCircle className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* FlClash-style Detail Sheet */}
      {selectedConn && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex justify-end"
          onClick={() => setSelectedConn(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md h-full bg-[var(--md-surface)] border-l border-[var(--md-outline-variant)] p-5 overflow-y-auto space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">连接详情</h3>
              <button
                onClick={() => setSelectedConn(null)}
                className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 text-xs">
              {[
                ['ID', selectedConn.id],
                ['目标域名', selectedConn.metadata.host || '—'],
                ['目标地址', `${selectedConn.metadata.destinationIP}:${selectedConn.metadata.destinationPort}`],
                ['来源地址', `${selectedConn.metadata.sourceIP}:${selectedConn.metadata.sourcePort}`],
                ['协议类型', `${selectedConn.metadata.network.toUpperCase()} / ${selectedConn.metadata.type}`],
                ['命中规则', `${selectedConn.rule}${selectedConn.rulePayload ? ` (${selectedConn.rulePayload})` : ''}`],
                ['代理链路', [...selectedConn.chains].reverse().join(' → ')],
                ['进程', selectedConn.metadata.processPath || selectedConn.metadata.process || '—'],
                ['下载 / 上传', `${formatBytes(selectedConn.download)} / ${formatBytes(selectedConn.upload)}`],
                ['建立时间', new Date(selectedConn.start).toLocaleString('zh-CN')],
                ...('closedAt' in selectedConn
                  ? [['关闭时间', new Date(selectedConn.closedAt).toLocaleString('zh-CN')]]
                  : []),
              ].map(([k, v]) => (
                <div key={k} className="rounded-2xl bg-[var(--md-surface-low)] px-3.5 py-2.5">
                  <div className="text-[10px] text-[var(--md-text-muted)]">{k}</div>
                  <div className="font-mono text-xs mt-0.5 break-all">{v}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
