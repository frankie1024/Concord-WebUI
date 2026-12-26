import { useSyncExternalStore } from 'react';
import type {
  ActiveConnection,
  AppUpdateState,
  ConnectionsDelta,
  ConnectionsSnapshot,
  CoreUpdateState,
  IndexedClosedConnection,
  IndexedConnection,
  IndexedRuleItem,
  LogEntry,
  NetCheckResponse,
  ProxyItem,
  ProxyProvider,
  RuleItem,
  RuleProvider,
  TrafficAnalytics,
  TrafficBucket,
  TrafficTick,
} from '../types';

export type TelemetrySlice =
  | 'traffic'
  | 'memory'
  | 'connectionsSummary'
  | 'liveConnections'
  | 'closedConnections'
  | 'trafficAnalytics'
  | 'logs'
  | 'coreUpdate'
  | 'appUpdate'
  | 'pageCache';

export interface TrafficState {
  current: TrafficTick;
  history: TrafficTick[];
  peakUp: number;
  peakDown: number;
}

export interface ConnectionsSummaryState {
  count: number;
  downloadTotal: number;
  uploadTotal: number;
}

export interface LogsState {
  items: LogEntry[];
  paused: boolean;
  status: 'connected' | 'connecting' | 'disconnected';
  level: string;
  debugActive: boolean;
}

export interface PageCacheState {
  proxiesMap: Record<string, ProxyItem>;
  proxyProviders: ProxyProvider[];
  proxiesFetchedAt: number;
  rules: IndexedRuleItem[];
  ruleProviders: RuleProvider[];
  rulesFetchedAt: number;
  netCheck: NetCheckResponse | null;
  netCheckFetchedAt: number;
}

const ANALYTICS_STORAGE_KEY = 'concord_webui_analytics';
const MAX_LOGS = 500;
const MAX_CLOSED = 250;

export function formatFastClock(tsMs: number): string {
  const d = new Date(tsMs);
  const h = d.getHours();
  const m = d.getMinutes();
  const s = d.getSeconds();
  return `${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
}

function createEmptyAnalytics(): TrafficAnalytics {
  return {
    startedAt: new Date().toISOString(),
    totalDownload: 0,
    totalUpload: 0,
    byHost: {},
    byProxy: {},
    byRule: {},
  };
}

function loadSavedAnalytics(): TrafficAnalytics {
  try {
    const raw = localStorage.getItem(ANALYTICS_STORAGE_KEY);
    if (!raw) return createEmptyAnalytics();
    const parsed = JSON.parse(raw) as Partial<TrafficAnalytics>;
    return {
      startedAt: parsed.startedAt || new Date().toISOString(),
      totalDownload: Number(parsed.totalDownload) || 0,
      totalUpload: Number(parsed.totalUpload) || 0,
      byHost: parsed.byHost && typeof parsed.byHost === 'object' ? parsed.byHost : {},
      byProxy: parsed.byProxy && typeof parsed.byProxy === 'object' ? parsed.byProxy : {},
      byRule: parsed.byRule && typeof parsed.byRule === 'object' ? parsed.byRule : {},
    };
  } catch {
    return createEmptyAnalytics();
  }
}

export function indexConnection(c: ActiveConnection): IndexedConnection {
  const host = c.metadata.host || '';
  const destIp = c.metadata.destinationIP || '';
  const port = c.metadata.destinationPort || '';
  const dest = host ? `${host}:${port}` : `${destIp}:${port}`;
  const chains = c.chains || [];
  const chainText = chains.length > 1 ? [...chains].reverse().join(' → ') : chains[0] || 'DIRECT';
  const exitProxy = chains[0] || 'DIRECT';
  const ruleText = c.rulePayload ? `${c.rule}(${c.rulePayload})` : c.rule || 'MATCH';
  const proc = c.metadata.process || c.metadata.processPath || '';
  const startTs = Date.parse(c.start) || 0;

  return {
    ...c,
    _startTs: startTs,
    _dest: dest,
    _chainText: chainText,
    _exitProxy: exitProxy,
    _ruleText: ruleText,
    _search: `${host || destIp}\0${chains.join(' ')}\0${c.rule || ''}\0${c.rulePayload || ''}\0${proc}\0${c.metadata.sourceIP || ''}`.toLowerCase(),
  };
}

export function indexRules(rules: RuleItem[]): IndexedRuleItem[] {
  const out = new Array<IndexedRuleItem>(rules.length);
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    out[i] = {
      ...r,
      _search: `${r.type}\0${r.payload}\0${r.proxy}`.toLowerCase(),
    };
  }
  return out;
}

function pruneMap(map: Map<string, TrafficBucket>, maxEntries: number): void {
  if (map.size <= maxEntries) return;
  const entries = Array.from(map.entries());
  entries.sort((a, b) => b[1].download + b[1].upload - (a[1].download + a[1].upload));
  for (let i = maxEntries; i < entries.length; i++) {
    map.delete(entries[i][0]);
  }
}

function mapToRecord(map: Map<string, TrafficBucket>): Record<string, TrafficBucket> {
  const rec: Record<string, TrafficBucket> = {};
  for (const [k, v] of map.entries()) {
    rec[k] = { download: v.download, upload: v.upload, hits: v.hits };
  }
  return rec;
}

class TelemetryStore {
  private listeners: Record<TelemetrySlice, Set<() => void>> = {
    traffic: new Set(),
    memory: new Set(),
    connectionsSummary: new Set(),
    liveConnections: new Set(),
    closedConnections: new Set(),
    trafficAnalytics: new Set(),
    logs: new Set(),
    coreUpdate: new Set(),
    appUpdate: new Set(),
    pageCache: new Set(),
  };

  private trafficState: TrafficState = {
    current: { up: 0, down: 0 },
    history: Array.from({ length: 30 }, () => ({ up: 0, down: 0 })),
    peakUp: 0,
    peakDown: 0,
  };

  private memoryInUse = 0;
  private connectionsSummary: ConnectionsSummaryState = {
    count: 0,
    downloadTotal: 0,
    uploadTotal: 0,
  };

  private connMap = new Map<string, IndexedConnection>();
  private liveConnections: IndexedConnection[] = [];
  private closedConnections: IndexedClosedConnection[] = [];

  // Mutable analytics maps to avoid per-tick cloning; immutable snapshot built only when changed
  private analyticsStartedAt: string;
  private analyticsTotalDown = 0;
  private analyticsTotalUp = 0;
  private analyticsHostMap = new Map<string, TrafficBucket>();
  private analyticsProxyMap = new Map<string, TrafficBucket>();
  private analyticsRuleMap = new Map<string, TrafficBucket>();
  private analyticsSnapshot: TrafficAnalytics;
  private analyticsDirty = false;
  private lastPersistAt = 0;
  private persistScheduled = false;

  // Logs with zero-Intl fast clock + RAF/100ms batching + ref-counted active demand
  private logsState: LogsState = {
    items: [],
    paused: false,
    status: 'disconnected',
    level: 'info',
    debugActive: false,
  };
  private nextLogId = 1;
  private pendingLogs: LogEntry[] = [];
  private logFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private logConsumerCount = 0;
  private logConsumerListeners = new Set<() => void>();
  private coreOutputConsumerCount = 0;
  private coreOutputConsumerListeners = new Set<() => void>();

  // Core & App updates pushed via WS (eliminates 700ms polling!)
  private coreUpdateState: CoreUpdateState | null = null;
  private appUpdateState: AppUpdateState | null = null;
  private pendingProxyGroupFocus: string | null = null;

  setPendingProxyGroupFocus(groupName: string | null): void {
    this.pendingProxyGroupFocus = groupName;
  }

  consumePendingProxyGroupFocus(): string | null {
    const val = this.pendingProxyGroupFocus;
    this.pendingProxyGroupFocus = null;
    return val;
  }

  // Cross-page SWR cache (0ms tab switch, prevents netcheck storms!)
  private pageCache: PageCacheState = {
    proxiesMap: {},
    proxyProviders: [],
    proxiesFetchedAt: 0,
    rules: [],
    ruleProviders: [],
    rulesFetchedAt: 0,
    netCheck: null,
    netCheckFetchedAt: 0,
  };

  // Feature flags mirrored for zero-overhead ingestion checks
  public trackClosedConnections = true;
  public trackTrafficStats = true;

  constructor() {
    const initial = loadSavedAnalytics();
    this.analyticsStartedAt = initial.startedAt;
    this.analyticsTotalDown = initial.totalDownload;
    this.analyticsTotalUp = initial.totalUpload;
    for (const [k, v] of Object.entries(initial.byHost)) this.analyticsHostMap.set(k, { ...v });
    for (const [k, v] of Object.entries(initial.byProxy)) this.analyticsProxyMap.set(k, { ...v });
    for (const [k, v] of Object.entries(initial.byRule)) this.analyticsRuleMap.set(k, { ...v });
    this.analyticsSnapshot = initial;

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => this.flushAnalyticsPersistence(true));
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.flushAnalyticsPersistence(true);
      });
    }
  }

  subscribe = (slice: TelemetrySlice, cb: () => void): (() => void) => {
    this.listeners[slice].add(cb);
    return () => {
      this.listeners[slice].delete(cb);
    };
  };

  private emit(slice: TelemetrySlice): void {
    const set = this.listeners[slice];
    if (set.size === 0) return;
    for (const cb of set) cb();
  }

  // Track whether LogsPage is mounted so we only open /logs WS on demand
  retainLogStream = (): (() => void) => {
    this.logConsumerCount += 1;
    if (this.logConsumerCount === 1) {
      for (const cb of this.logConsumerListeners) cb();
    }
    return () => {
      this.logConsumerCount = Math.max(0, this.logConsumerCount - 1);
      if (this.logConsumerCount === 0) {
        for (const cb of this.logConsumerListeners) cb();
      }
    };
  };

  hasLogConsumers = (): boolean => this.logConsumerCount > 0;

  onLogConsumerChange = (cb: () => void): (() => void) => {
    this.logConsumerListeners.add(cb);
    return () => {
      this.logConsumerListeners.delete(cb);
    };
  };

  // Track whether Dashboard coreConsole widget is mounted so recentOutput is fetched on demand
  retainCoreOutput = (): (() => void) => {
    this.coreOutputConsumerCount += 1;
    if (this.coreOutputConsumerCount === 1) {
      for (const cb of this.coreOutputConsumerListeners) cb();
    }
    return () => {
      this.coreOutputConsumerCount = Math.max(0, this.coreOutputConsumerCount - 1);
      if (this.coreOutputConsumerCount === 0) {
        for (const cb of this.coreOutputConsumerListeners) cb();
      }
    };
  };

  hasCoreOutputConsumers = (): boolean => this.coreOutputConsumerCount > 0;

  onCoreOutputConsumerChange = (cb: () => void): (() => void) => {
    this.coreOutputConsumerListeners.add(cb);
    return () => {
      this.coreOutputConsumerListeners.delete(cb);
    };
  };

  // --- Snapshots ---
  getTraffic = (): TrafficState => this.trafficState;
  getMemory = (): number => this.memoryInUse;
  getConnectionsSummary = (): ConnectionsSummaryState => this.connectionsSummary;
  getLiveConnections = (): IndexedConnection[] => this.liveConnections;
  getClosedConnections = (): IndexedClosedConnection[] => this.closedConnections;
  getTrafficAnalytics = (): TrafficAnalytics => this.analyticsSnapshot;
  getLogs = (): LogsState => this.logsState;
  getCoreUpdate = (): CoreUpdateState | null => this.coreUpdateState;
  getAppUpdate = (): AppUpdateState | null => this.appUpdateState;
  getPageCache = (): PageCacheState => this.pageCache;

  // --- Mutators ---
  pushTraffic(tick: TrafficTick): void {
    const prevHist = this.trafficState.history;
    const nextHist = new Array<TrafficTick>(30);
    let peakUp = tick.up;
    let peakDown = tick.down;
    for (let i = 0; i < 29; i++) {
      const item = prevHist[i + 1] || { up: 0, down: 0 };
      nextHist[i] = item;
      if (item.up > peakUp) peakUp = item.up;
      if (item.down > peakDown) peakDown = item.down;
    }
    nextHist[29] = tick;
    this.trafficState = {
      current: tick,
      history: nextHist,
      peakUp,
      peakDown,
    };
    this.emit('traffic');
  }

  setMemory(inuse: number): void {
    if (this.memoryInUse === inuse) return;
    this.memoryInUse = inuse;
    this.emit('memory');
  }

  resetLiveStreams(): void {
    this.trafficState = {
      current: { up: 0, down: 0 },
      history: Array.from({ length: 30 }, () => ({ up: 0, down: 0 })),
      peakUp: 0,
      peakDown: 0,
    };
    this.memoryInUse = 0;
    this.connMap.clear();
    this.liveConnections = [];
    this.connectionsSummary = { count: 0, downloadTotal: 0, uploadTotal: 0 };
    this.emit('traffic');
    this.emit('memory');
    this.emit('liveConnections');
    this.emit('connectionsSummary');
  }

  applyConnectionsSnapshot(snap: ConnectionsSnapshot): void {
    if (!snap || !Array.isArray(snap.connections)) return;

    const prevMap = this.connMap;
    const nextMap = new Map<string, IndexedConnection>();
    const activeList = new Array<IndexedConnection>(snap.connections.length);

    let analyticsChanged = false;

    for (let i = 0; i < snap.connections.length; i++) {
      const raw = snap.connections[i];
      const prev = prevMap.get(raw.id);
      let indexed: IndexedConnection;

      if (prev && prev.download === raw.download && prev.upload === raw.upload && prev.rule === raw.rule) {
        // Reuse existing indexed object when unchanged!
        indexed = prev;
      } else if (prev) {
        indexed = {
          ...prev,
          download: raw.download,
          upload: raw.upload,
        };
      } else {
        indexed = indexConnection(raw);
      }

      nextMap.set(indexed.id, indexed);
      activeList[i] = indexed;

      if (this.trackTrafficStats) {
        const isNew = !prev;
        const dDown = prev ? Math.max(0, raw.download - prev.download) : raw.download;
        const dUp = prev ? Math.max(0, raw.upload - prev.upload) : raw.upload;
        if (isNew || dDown > 0 || dUp > 0) {
          this.accumulateAnalytics(indexed, dDown, dUp, isNew);
          analyticsChanged = true;
        }
      }
    }

    if (this.trackClosedConnections && prevMap.size > 0) {
      const newlyClosed: IndexedClosedConnection[] = [];
      let nowIso = '';
      let nowClock = '';
      for (const [id, oldConn] of prevMap.entries()) {
        if (!nextMap.has(id)) {
          if (!nowIso) {
            const nowMs = Date.now();
            nowIso = new Date(nowMs).toISOString();
            nowClock = formatFastClock(nowMs);
          }
          newlyClosed.push({
            ...oldConn,
            closedAt: nowIso,
            _closedTimeText: nowClock,
          });
        }
      }
      if (newlyClosed.length > 0) {
        this.closedConnections = [...newlyClosed, ...this.closedConnections].slice(0, MAX_CLOSED);
        this.emit('closedConnections');
      }
    }

    this.connMap = nextMap;
    this.liveConnections = activeList;
    this.connectionsSummary = {
      count: activeList.length,
      downloadTotal: snap.downloadTotal || 0,
      uploadTotal: snap.uploadTotal || 0,
    };

    this.emit('liveConnections');
    this.emit('connectionsSummary');

    if (analyticsChanged) {
      this.commitAnalyticsSnapshot();
    }
  }

  applyConnectionsDelta(delta: ConnectionsDelta): void {
    let analyticsChanged = false;
    const newlyClosed: IndexedClosedConnection[] = [];
    let nowIso = '';
    let nowClock = '';

    if (delta.removed && delta.removed.length > 0) {
      for (const id of delta.removed) {
        const old = this.connMap.get(id);
        if (old) {
          this.connMap.delete(id);
          if (this.trackClosedConnections) {
            if (!nowIso) {
              const nowMs = Date.now();
              nowIso = new Date(nowMs).toISOString();
              nowClock = formatFastClock(nowMs);
            }
            newlyClosed.push({ ...old, closedAt: nowIso, _closedTimeText: nowClock });
          }
        }
      }
    }

    if (delta.added && delta.added.length > 0) {
      for (const raw of delta.added) {
        const indexed = indexConnection(raw);
        this.connMap.set(indexed.id, indexed);
        if (this.trackTrafficStats) {
          this.accumulateAnalytics(indexed, indexed.download, indexed.upload, true);
          analyticsChanged = true;
        }
      }
    }

    if (delta.updated && delta.updated.length > 0) {
      for (const [id, dl, ul] of delta.updated) {
        const prev = this.connMap.get(id);
        if (!prev) continue;
        const dDown = Math.max(0, dl - prev.download);
        const dUp = Math.max(0, ul - prev.upload);
        const next: IndexedConnection = { ...prev, download: dl, upload: ul };
        this.connMap.set(id, next);
        if (this.trackTrafficStats && (dDown > 0 || dUp > 0)) {
          this.accumulateAnalytics(next, dDown, dUp, false);
          analyticsChanged = true;
        }
      }
    }

    if (newlyClosed.length > 0) {
      this.closedConnections = [...newlyClosed, ...this.closedConnections].slice(0, MAX_CLOSED);
      this.emit('closedConnections');
    }

    this.liveConnections = Array.from(this.connMap.values());
    this.connectionsSummary = {
      count: this.liveConnections.length,
      downloadTotal: delta.downloadTotal || 0,
      uploadTotal: delta.uploadTotal || 0,
    };

    this.emit('liveConnections');
    this.emit('connectionsSummary');

    if (analyticsChanged) {
      this.commitAnalyticsSnapshot();
    }
  }

  private accumulateAnalytics(
    c: IndexedConnection,
    dDown: number,
    dUp: number,
    isNew: boolean
  ): void {
    this.analyticsTotalDown += dDown;
    this.analyticsTotalUp += dUp;

    const add = (map: Map<string, TrafficBucket>, key: string) => {
      let bucket = map.get(key);
      if (!bucket) {
        bucket = { download: 0, upload: 0, hits: 0 };
        map.set(key, bucket);
      }
      bucket.download += dDown;
      bucket.upload += dUp;
      if (isNew) bucket.hits += 1;
    };

    add(this.analyticsHostMap, c.metadata.host || c.metadata.destinationIP || 'unknown');
    add(this.analyticsProxyMap, c._exitProxy);
    add(this.analyticsRuleMap, c._ruleText);
  }

  private commitAnalyticsSnapshot(): void {
    pruneMap(this.analyticsHostMap, 180);
    pruneMap(this.analyticsProxyMap, 80);
    pruneMap(this.analyticsRuleMap, 120);
    this.analyticsSnapshot = {
      startedAt: this.analyticsStartedAt,
      totalDownload: this.analyticsTotalDown,
      totalUpload: this.analyticsTotalUp,
      byHost: mapToRecord(this.analyticsHostMap),
      byProxy: mapToRecord(this.analyticsProxyMap),
      byRule: mapToRecord(this.analyticsRuleMap),
    };
    this.analyticsDirty = true;
    this.emit('trafficAnalytics');
    this.scheduleAnalyticsPersistence();
  }

  private scheduleAnalyticsPersistence(): void {
    const now = Date.now();
    if (this.persistScheduled || now - this.lastPersistAt < 10_000) return;
    this.persistScheduled = true;
    const run = () => {
      this.persistScheduled = false;
      this.flushAnalyticsPersistence(false);
    };
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number })
        .requestIdleCallback(run, { timeout: 3000 });
    } else {
      setTimeout(run, 100);
    }
  }

  private flushAnalyticsPersistence(force: boolean): void {
    if (!this.analyticsDirty && !force) return;
    this.analyticsDirty = false;
    this.lastPersistAt = Date.now();
    try {
      localStorage.setItem(ANALYTICS_STORAGE_KEY, JSON.stringify(this.analyticsSnapshot));
    } catch {
      // ignore storage quota errors
    }
  }

  clearClosedConnections(): void {
    if (this.closedConnections.length === 0) return;
    this.closedConnections = [];
    this.emit('closedConnections');
  }

  resetTrafficAnalytics(): void {
    const fresh = createEmptyAnalytics();
    this.analyticsStartedAt = fresh.startedAt;
    this.analyticsTotalDown = 0;
    this.analyticsTotalUp = 0;
    this.analyticsHostMap.clear();
    this.analyticsProxyMap.clear();
    this.analyticsRuleMap.clear();
    this.analyticsSnapshot = fresh;
    this.analyticsDirty = true;
    this.emit('trafficAnalytics');
    this.flushAnalyticsPersistence(true);
  }

  // --- Batched Log Ingestion (caps React re-renders to <=10Hz even at 500+ logs/s) ---
  enqueueLog(rawType: string, payload: string, source: 'concord' | 'manager' = 'concord', timeIso?: string): void {
    if (this.logsState.paused) return;
    const lower = rawType.toLowerCase();
    const normalizedType = lower === 'warn' ? 'warning' : lower;
    const ts = timeIso ? Date.parse(timeIso) || Date.now() : Date.now();
    this.pendingLogs.push({
      id: this.nextLogId++,
      time: formatFastClock(ts),
      type: normalizedType,
      payload,
      source,
    });
    if (this.pendingLogs.length > MAX_LOGS) {
      this.pendingLogs.splice(0, this.pendingLogs.length - MAX_LOGS);
    }
    if (!this.logFlushTimer) {
      this.logFlushTimer = setTimeout(() => {
        this.logFlushTimer = null;
        this.flushPendingLogs();
      }, 100);
    }
  }

  private flushPendingLogs(): void {
    if (this.pendingLogs.length === 0) return;
    const incoming = this.pendingLogs.reverse();
    this.pendingLogs = [];
    const merged = incoming.length >= MAX_LOGS
      ? incoming.slice(0, MAX_LOGS)
      : [...incoming, ...this.logsState.items].slice(0, MAX_LOGS);
    this.logsState = { ...this.logsState, items: merged };
    this.emit('logs');
  }

  mergeHistoricalLogs(entries: { time: string; type: string; payload: string; source: 'concord' | 'manager' }[]): void {
    if (entries.length === 0) return;
    const mapped: LogEntry[] = entries
      .slice()
      .reverse()
      .map((item) => ({
        id: this.nextLogId++,
        time: formatFastClock(Date.parse(item.time) || Date.now()),
        type: item.type,
        payload: item.payload,
        source: item.source,
      }));
    const prev = this.logsState.items;
    let nextItems: LogEntry[];
    if (prev.length === 0) {
      nextItems = mapped.slice(0, MAX_LOGS);
    } else {
      const existingKeys = new Set(prev.slice(0, 120).map((e) => `${e.type}|${e.payload}`));
      const unique = mapped.filter((e) => !existingKeys.has(`${e.type}|${e.payload}`));
      nextItems = [...prev, ...unique].slice(0, MAX_LOGS);
    }
    this.logsState = { ...this.logsState, items: nextItems };
    this.emit('logs');
  }

  setLogsPaused(paused: boolean): void {
    if (this.logsState.paused === paused) return;
    this.logsState = { ...this.logsState, paused };
    this.emit('logs');
  }

  setLogStreamStatus(status: LogsState['status']): void {
    if (this.logsState.status === status) return;
    this.logsState = { ...this.logsState, status };
    this.emit('logs');
  }

  setLogStreamLevel(level: string): void {
    if (this.logsState.level === level) return;
    this.logsState = { ...this.logsState, level };
    this.emit('logs');
  }

  setDebugLogsActive(debugActive: boolean): void {
    if (this.logsState.debugActive === debugActive) return;
    this.logsState = { ...this.logsState, debugActive };
    this.emit('logs');
  }

  clearLogs(): void {
    this.pendingLogs = [];
    this.logsState = { ...this.logsState, items: [] };
    this.emit('logs');
  }

  setCoreUpdate(state: CoreUpdateState | null): void {
    this.coreUpdateState = state;
    this.emit('coreUpdate');
  }

  setAppUpdate(state: AppUpdateState | null): void {
    this.appUpdateState = state;
    this.emit('appUpdate');
  }

  // --- Page SWR Cache ---
  setProxiesCache(proxiesMap: Record<string, ProxyItem>, providers?: ProxyProvider[]): void {
    this.pageCache = {
      ...this.pageCache,
      proxiesMap,
      proxyProviders: providers ?? this.pageCache.proxyProviders,
      proxiesFetchedAt: Date.now(),
    };
    this.emit('pageCache');
  }

  patchProxiesMap(updater: (prev: Record<string, ProxyItem>) => Record<string, ProxyItem>): void {
    const next = updater(this.pageCache.proxiesMap);
    if (next === this.pageCache.proxiesMap) return;
    this.pageCache = {
      ...this.pageCache,
      proxiesMap: next,
    };
    this.emit('pageCache');
  }

  setRulesCache(rules: RuleItem[], providers?: RuleProvider[]): void {
    this.pageCache = {
      ...this.pageCache,
      rules: indexRules(rules),
      ruleProviders: providers ?? this.pageCache.ruleProviders,
      rulesFetchedAt: Date.now(),
    };
    this.emit('pageCache');
  }

  setNetCheckCache(netCheck: NetCheckResponse | null): void {
    this.pageCache = {
      ...this.pageCache,
      netCheck,
      netCheckFetchedAt: netCheck ? Date.now() : 0,
    };
    this.emit('pageCache');
  }

  invalidateProxiesAndRules(): void {
    this.pageCache = {
      ...this.pageCache,
      proxiesFetchedAt: 0,
      rulesFetchedAt: 0,
    };
    this.emit('pageCache');
  }

  clearPageCache(): void {
    this.pageCache = {
      proxiesMap: {},
      proxyProviders: [],
      proxiesFetchedAt: 0,
      rules: [],
      ruleProviders: [],
      rulesFetchedAt: 0,
      netCheck: null,
      netCheckFetchedAt: 0,
    };
    this.emit('pageCache');
  }
}

export const telemetryStore = new TelemetryStore();

// Fine-grained React hooks (each ONLY re-renders subscribers of THAT specific slice!)
export function useTraffic(): TrafficState {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('traffic', cb),
    telemetryStore.getTraffic
  );
}

export function useMemoryInUse(): number {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('memory', cb),
    telemetryStore.getMemory
  );
}

export function useConnectionsSummary(): ConnectionsSummaryState {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('connectionsSummary', cb),
    telemetryStore.getConnectionsSummary
  );
}

export function useLiveConnections(): IndexedConnection[] {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('liveConnections', cb),
    telemetryStore.getLiveConnections
  );
}

export function useClosedConnections(): IndexedClosedConnection[] {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('closedConnections', cb),
    telemetryStore.getClosedConnections
  );
}

export function useTrafficAnalytics(): TrafficAnalytics {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('trafficAnalytics', cb),
    telemetryStore.getTrafficAnalytics
  );
}

export function useLogsState(): LogsState {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('logs', cb),
    telemetryStore.getLogs
  );
}

export function useCoreUpdatePush(): CoreUpdateState | null {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('coreUpdate', cb),
    telemetryStore.getCoreUpdate
  );
}

export function useAppUpdatePush(): AppUpdateState | null {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('appUpdate', cb),
    telemetryStore.getAppUpdate
  );
}

export function usePageCache(): PageCacheState {
  return useSyncExternalStore(
    (cb) => telemetryStore.subscribe('pageCache', cb),
    telemetryStore.getPageCache
  );
}
