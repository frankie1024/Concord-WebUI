import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiClient } from '../api/client';
import type {
  ActiveConnection,
  ClosedConnection,
  ConcordConfig,
  ConcordVersion,
  ConnectionSettings,
  ConnectionsSnapshot,
  CoreStatus,
  FeatureFlags,
  LatencyTestConfig,
  LogEntry,
  NavPage,
  NetCheckResponse,
  SeedColor,
  ServerSettings,
  ThemeMode,
  TrafficAnalytics,
  TrafficBucket,
  TrafficTick,
} from '../types';

export interface ToastMessage {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'error';
}

interface AppContextValue {
  page: NavPage;
  setPage: (p: NavPage) => void;
  theme: ThemeMode;
  setTheme: (t: ThemeMode) => void;
  seedColor: SeedColor;
  setSeedColor: (c: SeedColor) => void;
  connSettings: ConnectionSettings;
  setConnSettings: (next: ConnectionSettings) => void;
  features: FeatureFlags;
  setFeature: <K extends keyof FeatureFlags>(key: K, value: FeatureFlags[K]) => void;
  latencyConfig: LatencyTestConfig;
  setLatencyConfig: (next: LatencyTestConfig) => void;
  serverSettings: ServerSettings | null;
  updateServerSettings: (patch: Partial<ServerSettings>) => Promise<void>;
  api: ApiClient;
  coreStatus: CoreStatus | null;
  concordVersion: ConcordVersion | null;
  concordConfig: ConcordConfig | null;
  concordConnected: boolean;
  trafficHistory: TrafficTick[];
  currentTraffic: TrafficTick;
  memoryInUse: number;
  connectionsSummary: { count: number; downloadTotal: number; uploadTotal: number };
  liveConnections: ActiveConnection[];
  closedConnections: ClosedConnection[];
  clearClosedConnections: () => void;
  trafficAnalytics: TrafficAnalytics;
  resetTrafficAnalytics: () => void;
  netCheck: NetCheckResponse | null;
  netCheckLoading: boolean;
  runNetCheck: (options?: { silent?: boolean }) => Promise<void>;
  logs: LogEntry[];
  logsPaused: boolean;
  setLogsPaused: (paused: boolean) => void;
  clearLogs: () => void;
  reloadRecentLogs: () => Promise<void>;
  logStreamStatus: 'connected' | 'connecting' | 'disconnected';
  logStreamLevel: string;
  debugLogsActive: boolean;
  setDebugLogsActive: (active: boolean) => void;
  refreshCoreState: () => Promise<void>;
  updateConcordConfig: (patch: Partial<ConcordConfig>) => Promise<void>;
  toasts: ToastMessage[];
  pushToast: (text: string, tone?: ToastMessage['tone']) => void;
  dismissToast: (id: number) => void;
}

const DEFAULT_CONN: ConnectionSettings = {
  mode: 'managed',
  remoteUrl: 'http://127.0.0.1:9090',
  remoteSecret: '',
  webAuthToken: '',
};

export const DEFAULT_FEATURES: FeatureFlags = {
  trafficStats: true,
  ipCheck: true,
  dnsQuery: true,
  closedConnections: true,
  connectionGrouping: true,
  showNodeDetails: false,
};

const DEFAULT_LATENCY: LatencyTestConfig = {
  url: 'https://www.gstatic.com/generate_204',
  timeout: 5000,
};

const STORAGE_KEYS = {
  theme: 'concord_web_theme',
  seed: 'concord_web_seed',
  conn: 'concord_web_conn',
  features: 'concord_webui_features',
  latency: 'concord_webui_latency',
  analytics: 'concord_webui_analytics',
};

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

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function pruneBucketMap(map: Record<string, TrafficBucket>, maxEntries = 200): void {
  const keys = Object.keys(map);
  if (keys.length <= maxEntries) return;
  keys.sort((a, b) => map[b].download + map[b].upload - (map[a].download + map[a].upload));
  for (const k of keys.slice(maxEntries)) {
    delete map[k];
  }
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [page, setPage] = useState<NavPage>('dashboard');
  const [theme, setThemeState] = useState<ThemeMode>(() =>
    readStorage<ThemeMode>(STORAGE_KEYS.theme, 'system')
  );
  const [seedColor, setSeedColorState] = useState<SeedColor>(() =>
    readStorage<SeedColor>(STORAGE_KEYS.seed, 'indigo')
  );
  const [connSettings, setConnSettingsState] = useState<ConnectionSettings>(() => ({
    ...DEFAULT_CONN,
    ...readStorage<Partial<ConnectionSettings>>(STORAGE_KEYS.conn, {}),
  }));
  const [features, setFeaturesState] = useState<FeatureFlags>(() => ({
    ...DEFAULT_FEATURES,
    ...readStorage<Partial<FeatureFlags>>(STORAGE_KEYS.features, {}),
  }));
  const [latencyConfig, setLatencyConfigState] = useState<LatencyTestConfig>(() => ({
    ...DEFAULT_LATENCY,
    ...readStorage<Partial<LatencyTestConfig>>(STORAGE_KEYS.latency, {}),
  }));

  const [serverSettings, setServerSettings] = useState<ServerSettings | null>(null);
  const [coreStatus, setCoreStatus] = useState<CoreStatus | null>(null);
  const [concordVersion, setConcordVersion] = useState<ConcordVersion | null>(null);
  const [concordConfig, setConcordConfig] = useState<ConcordConfig | null>(null);
  const [concordConnected, setConcordConnected] = useState(false);

  const [trafficHistory, setTrafficHistory] = useState<TrafficTick[]>(() =>
    Array.from({ length: 30 }, () => ({ up: 0, down: 0 }))
  );
  const [currentTraffic, setCurrentTraffic] = useState<TrafficTick>({ up: 0, down: 0 });
  const [memoryInUse, setMemoryInUse] = useState<number>(0);
  const [connectionsSummary, setConnectionsSummary] = useState({
    count: 0,
    downloadTotal: 0,
    uploadTotal: 0,
  });
  const [liveConnections, setLiveConnections] = useState<ActiveConnection[]>([]);
  const [closedConnections, setClosedConnections] = useState<ClosedConnection[]>([]);
  const [trafficAnalytics, setTrafficAnalytics] = useState<TrafficAnalytics>(() =>
    readStorage<TrafficAnalytics>(STORAGE_KEYS.analytics, createEmptyAnalytics())
  );

  const [netCheck, setNetCheck] = useState<NetCheckResponse | null>(null);
  const [netCheckLoading, setNetCheckLoading] = useState(false);
  const netCheckInFlightRef = useRef(false);

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsPaused, setLogsPaused] = useState(false);
  const [logStreamStatus, setLogStreamStatus] = useState<
    'connected' | 'connecting' | 'disconnected'
  >('disconnected');
  const [debugLogsActive, setDebugLogsActive] = useState(false);
  const logsPausedRef = useRef(logsPaused);
  logsPausedRef.current = logsPaused;
  const nextLogIdRef = useRef(1);
  const recentLogsLoadedRef = useRef(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastIdRef = useRef(1);

  const featuresRef = useRef(features);
  featuresRef.current = features;

  const prevConnsRef = useRef<Map<string, ActiveConnection>>(new Map());
  const analyticsRef = useRef<TrafficAnalytics>(trafficAnalytics);
  analyticsRef.current = trafficAnalytics;
  const lastPersistRef = useRef<number>(0);

  const api = useMemo(() => new ApiClient(connSettings), [connSettings]);

  const setTheme = useCallback((t: ThemeMode) => {
    setThemeState(t);
    localStorage.setItem(STORAGE_KEYS.theme, JSON.stringify(t));
  }, []);

  const setSeedColor = useCallback((c: SeedColor) => {
    setSeedColorState(c);
    localStorage.setItem(STORAGE_KEYS.seed, JSON.stringify(c));
  }, []);

  const setConnSettings = useCallback((next: ConnectionSettings) => {
    setConnSettingsState(next);
    localStorage.setItem(STORAGE_KEYS.conn, JSON.stringify(next));
  }, []);

  const setLatencyConfig = useCallback((next: LatencyTestConfig) => {
    setLatencyConfigState(next);
    localStorage.setItem(STORAGE_KEYS.latency, JSON.stringify(next));
  }, []);

  const updateServerSettings = useCallback(
    async (patch: Partial<ServerSettings>) => {
      const updated = await api.updateServerSettings(patch);
      setServerSettings(updated);
    },
    [api]
  );

  const setFeature = useCallback(
    <K extends keyof FeatureFlags>(key: K, value: FeatureFlags[K]) => {
      setFeaturesState((prev) => {
        const next = { ...prev, [key]: value };
        localStorage.setItem(STORAGE_KEYS.features, JSON.stringify(next));
        return next;
      });
      if (key === 'dnsQuery' && !value && page === 'dns') {
        setPage('dashboard');
      }
    },
    [page]
  );

  const clearClosedConnections = useCallback(() => {
    setClosedConnections([]);
  }, []);

  const resetTrafficAnalytics = useCallback(() => {
    const fresh = createEmptyAnalytics();
    analyticsRef.current = fresh;
    setTrafficAnalytics(fresh);
    localStorage.setItem(STORAGE_KEYS.analytics, JSON.stringify(fresh));
  }, []);

  const clearLogs = useCallback(() => {
    setLogs([]);
  }, []);

  const reloadRecentLogs = useCallback(async () => {
    if (connSettings.mode !== 'managed') return;
    try {
      const res = await api.getRecentCoreLogs(300);
      recentLogsLoadedRef.current = true;
      const historyEntries: LogEntry[] = (res.logs || [])
        .slice()
        .reverse()
        .map((item) => ({
          id: nextLogIdRef.current++,
          time: new Date(item.time).toLocaleTimeString('zh-CN', { hour12: false }),
          type: item.type,
          payload: item.payload,
          source: item.source,
        }));
      if (historyEntries.length === 0) return;
      setLogs((prev) => {
        if (prev.length === 0) return historyEntries.slice(0, 500);
        const existingKeys = new Set(prev.slice(0, 120).map((e) => `${e.type}|${e.payload}`));
        const uniqueHistory = historyEntries.filter(
          (e) => !existingKeys.has(`${e.type}|${e.payload}`)
        );
        return [...prev, ...uniqueHistory].slice(0, 500);
      });
    } catch {
      // ignore if managed backend is unreachable
    }
  }, [api, connSettings.mode]);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (text: string, tone: ToastMessage['tone'] = 'info') => {
      const id = toastIdRef.current++;
      setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
    },
    []
  );

  const runNetCheck = useCallback(
    async (options?: { silent?: boolean }) => {
      if (connSettings.mode !== 'managed') {
        if (!options?.silent) {
          pushToast('网络探测仅在内置托管模式下可用', 'info');
        }
        return;
      }
      if (netCheckInFlightRef.current) return;
      netCheckInFlightRef.current = true;
      setNetCheckLoading(true);
      try {
        const res = await api.runNetCheck();
        setNetCheck(res);
      } catch (err) {
        if (!options?.silent) {
          pushToast(err instanceof Error ? err.message : '网络检测失败', 'error');
        }
      } finally {
        netCheckInFlightRef.current = false;
        setNetCheckLoading(false);
      }
    },
    [api, connSettings.mode, pushToast]
  );

  // Clear cached netcheck if connection settings change
  useEffect(() => {
    setNetCheck(null);
  }, [api, connSettings.mode]);

  // Sync Material You theme + seed color onto <html>
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-seed', seedColor);

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyDark = () => {
      const isDark = theme === 'dark' || (theme === 'system' && media.matches);
      root.classList.toggle('dark', isDark);
    };
    applyDark();
    media.addEventListener('change', applyDark);
    return () => media.removeEventListener('change', applyDark);
  }, [theme, seedColor]);

  const refreshCoreState = useCallback(async () => {
    if (connSettings.mode === 'managed') {
      try {
        const [status, srvSettings] = await Promise.all([
          api.getSystemStatus(),
          api.getServerSettings().catch(() => null),
        ]);
        setCoreStatus(status);
        if (srvSettings) {
          setServerSettings(srvSettings);
        }
      } catch {
        setCoreStatus(null);
      }
    } else {
      setCoreStatus(null);
      setServerSettings(null);
    }

    try {
      const [ver, cfg] = await Promise.all([api.getVersion(), api.getConfigs()]);
      setConcordVersion(ver);
      setConcordConfig(cfg);
      setConcordConnected(true);
    } catch {
      setConcordConnected(false);
    }
  }, [api, connSettings.mode]);

  const updateConcordConfig = useCallback(
    async (patch: Partial<ConcordConfig>) => {
      await api.patchConfigs(patch);
      setConcordConfig((prev) => (prev ? { ...prev, ...patch } : patch));
    },
    [api]
  );

  // Poll system status & Concord config periodically
  useEffect(() => {
    void refreshCoreState();
    const timer = setInterval(() => {
      void refreshCoreState();
    }, 5000);
    return () => clearInterval(timer);
  }, [refreshCoreState]);

  // Live WebSocket streams (traffic, memory, connections + analytics + closed history)
  useEffect(() => {
    if (!concordConnected) {
      setCurrentTraffic({ up: 0, down: 0 });
      setMemoryInUse(0);
      setLiveConnections([]);
      prevConnsRef.current.clear();
      return;
    }

    let closed = false;
    const activeSockets = new Set<WebSocket>();
    const reconnectTimers = new Set<ReturnType<typeof setTimeout>>();

    const connectWs = (path: string, onJson: (data: unknown) => void) => {
      let attempt = 0;

      const open = () => {
        if (closed) return;
        let ws: WebSocket;
        try {
          ws = new WebSocket(api.buildConcordWsUrl(path));
        } catch {
          return;
        }
        activeSockets.add(ws);

        ws.onopen = () => {
          attempt = 0;
        };

        ws.onmessage = (evt) => {
          if (closed) return;
          try {
            onJson(JSON.parse(String(evt.data)));
          } catch {
            // ignore non-json frames
          }
        };

        ws.onerror = () => {
          // onclose handles reconnect
        };

        ws.onclose = () => {
          activeSockets.delete(ws);
          if (closed) return;
          attempt += 1;
          const delayMs = Math.min(5000, 1000 * attempt);
          const timer = setTimeout(() => {
            reconnectTimers.delete(timer);
            open();
          }, delayMs);
          reconnectTimers.add(timer);
        };
      };

      open();
    };

    connectWs('/traffic', (data) => {
      const tick = data as TrafficTick;
      if (typeof tick.up === 'number' && typeof tick.down === 'number') {
        setCurrentTraffic(tick);
        setTrafficHistory((prev) => [...prev.slice(-29), tick]);
      }
    });

    connectWs('/memory', (data) => {
      const mem = data as { inuse?: number };
      if (typeof mem.inuse === 'number') {
        setMemoryInUse(mem.inuse);
      }
    });

    connectWs('/connections', (data) => {
      const snap = data as ConnectionsSnapshot;
      if (!snap || !Array.isArray(snap.connections)) return;

      const activeList = snap.connections;
      setLiveConnections(activeList);
      setConnectionsSummary({
        count: activeList.length,
        downloadTotal: snap.downloadTotal || 0,
        uploadTotal: snap.uploadTotal || 0,
      });

      const currentMap = new Map<string, ActiveConnection>();
      for (const c of activeList) {
        currentMap.set(c.id, c);
      }

      const prevMap = prevConnsRef.current;

      // Track Closed Connections History (when enabled)
      if (featuresRef.current.closedConnections && prevMap.size > 0) {
        const newlyClosed: ClosedConnection[] = [];
        const nowIso = new Date().toISOString();
        for (const [id, oldConn] of prevMap.entries()) {
          if (!currentMap.has(id)) {
            newlyClosed.push({ ...oldConn, closedAt: nowIso });
          }
        }
        if (newlyClosed.length > 0) {
          setClosedConnections((prev) => [...newlyClosed, ...prev].slice(0, 250));
        }
      }

      // Track Multi-Dimensional Traffic Analytics (when enabled)
      if (featuresRef.current.trafficStats) {
        let changed = false;
        const nextAnalytics: TrafficAnalytics = {
          ...analyticsRef.current,
          byHost: { ...analyticsRef.current.byHost },
          byProxy: { ...analyticsRef.current.byProxy },
          byRule: { ...analyticsRef.current.byRule },
        };

        const addDelta = (
          bucketMap: Record<string, TrafficBucket>,
          key: string,
          dDown: number,
          dUp: number,
          isNew: boolean
        ) => {
          const prev = bucketMap[key] || { download: 0, upload: 0, hits: 0 };
          bucketMap[key] = {
            download: prev.download + dDown,
            upload: prev.upload + dUp,
            hits: prev.hits + (isNew ? 1 : 0),
          };
        };

        for (const c of activeList) {
          const prev = prevMap.get(c.id);
          const isNew = !prev;
          const dDown = prev ? Math.max(0, c.download - prev.download) : c.download;
          const dUp = prev ? Math.max(0, c.upload - prev.upload) : c.upload;
          if (isNew || dDown > 0 || dUp > 0) {
            changed = true;
            nextAnalytics.totalDownload += dDown;
            nextAnalytics.totalUpload += dUp;

            const hostKey = c.metadata.host || c.metadata.destinationIP || 'unknown';
            const proxyKey = c.chains?.[0] || 'DIRECT';
            const ruleKey = c.rulePayload ? `${c.rule}(${c.rulePayload})` : c.rule || 'MATCH';

            addDelta(nextAnalytics.byHost, hostKey, dDown, dUp, isNew);
            addDelta(nextAnalytics.byProxy, proxyKey, dDown, dUp, isNew);
            addDelta(nextAnalytics.byRule, ruleKey, dDown, dUp, isNew);
          }
        }

        if (changed) {
          pruneBucketMap(nextAnalytics.byHost, 180);
          pruneBucketMap(nextAnalytics.byProxy, 80);
          pruneBucketMap(nextAnalytics.byRule, 120);
          analyticsRef.current = nextAnalytics;
          setTrafficAnalytics(nextAnalytics);

          const now = Date.now();
          if (now - lastPersistRef.current > 5000) {
            lastPersistRef.current = now;
            try {
              localStorage.setItem(STORAGE_KEYS.analytics, JSON.stringify(nextAnalytics));
            } catch {
              // ignore quota errors
            }
          }
        }
      }

      prevConnsRef.current = currentMap;
    });

    return () => {
      closed = true;
      for (const timer of reconnectTimers) {
        clearTimeout(timer);
      }
      reconnectTimers.clear();
      for (const ws of activeSockets) {
        try {
          ws.onclose = null;
          ws.close();
        } catch {
          // ignore
        }
      }
      activeSockets.clear();
    };
  }, [api, concordConnected]);

  // Reset preload flag when connection settings change
  useEffect(() => {
    recentLogsLoadedRef.current = false;
  }, [api, connSettings.mode]);

  // Preload recent Concord stderr/startup logs in managed mode so Logs page is immediately populated
  useEffect(() => {
    if (connSettings.mode !== 'managed') return;
    if (!recentLogsLoadedRef.current) {
      void reloadRecentLogs();
    }
  }, [connSettings.mode, concordConnected, reloadRecentLogs]);

  // Compute effective log stream level: respect core config (default info) and only request debug on demand
  const configuredLogLevel = (concordConfig?.['log-level'] || 'info').toLowerCase();
  const logStreamLevel = debugLogsActive
    ? 'debug'
    : ['debug', 'info', 'warning', 'error'].includes(configuredLogLevel)
      ? configuredLogLevel
      : 'info';

  // Persistent Concord /logs WebSocket with auto-reconnect (avoids wiping logs on tab switch or flooding debug h2 frames)
  useEffect(() => {
    if (!concordConnected) {
      setLogStreamStatus('disconnected');
      return;
    }
    if (configuredLogLevel === 'silent' && !debugLogsActive) {
      setLogStreamStatus('disconnected');
      return;
    }

    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      setLogStreamStatus('connecting');
      try {
        ws = new WebSocket(api.buildConcordWsUrl(`/logs?level=${encodeURIComponent(logStreamLevel)}`));
      } catch {
        setLogStreamStatus('disconnected');
        return;
      }

      ws.onopen = () => {
        if (cancelled) return;
        attempt = 0;
        setLogStreamStatus('connected');
      };

      ws.onmessage = (evt) => {
        if (cancelled || logsPausedRef.current) return;
        try {
          const data = JSON.parse(String(evt.data)) as {
            type?: string;
            level?: string;
            payload?: string;
            message?: string;
          };
          const rawLevel = (data.type || data.level || 'info').toLowerCase();
          const normalizedType = rawLevel === 'warn' ? 'warning' : rawLevel;
          const payload = data.payload || data.message || String(evt.data);
          const entry: LogEntry = {
            id: nextLogIdRef.current++,
            time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
            type: normalizedType,
            payload,
            source: 'concord',
          };
          setLogs((prev) => [entry, ...prev.slice(0, 499)]);
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        // onclose will handle reconnect
      };

      ws.onclose = () => {
        if (cancelled) return;
        setLogStreamStatus('disconnected');
        attempt += 1;
        const delayMs = Math.min(5000, 1000 * attempt);
        reconnectTimer = setTimeout(connect, delayMs);
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.onclose = null;
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, [api, concordConnected, configuredLogLevel, debugLogsActive, logStreamLevel]);

  const value: AppContextValue = {
    page,
    setPage,
    theme,
    setTheme,
    seedColor,
    setSeedColor,
    connSettings,
    setConnSettings,
    features,
    setFeature,
    latencyConfig,
    setLatencyConfig,
    serverSettings,
    updateServerSettings,
    api,
    coreStatus,
    concordVersion,
    concordConfig,
    concordConnected,
    trafficHistory,
    currentTraffic,
    memoryInUse,
    connectionsSummary,
    liveConnections,
    closedConnections,
    clearClosedConnections,
    trafficAnalytics,
    resetTrafficAnalytics,
    netCheck,
    netCheckLoading,
    runNetCheck,
    logs,
    logsPaused,
    setLogsPaused,
    clearLogs,
    reloadRecentLogs,
    logStreamStatus,
    logStreamLevel,
    debugLogsActive,
    setDebugLogsActive,
    refreshCoreState,
    updateConcordConfig,
    toasts,
    pushToast,
    dismissToast,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
