import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ApiClient } from '../api/client';
import { DemoApiClient, seedAndStartDemoTelemetry } from '../demo/mockApi';
import type {
  AppUpdateState,
  AuthStatus,
  ConcordConfig,
  ConcordVersion,
  ConnectionSettings,
  ConnectionsDelta,
  ConnectionsSnapshot,
  CoreStatus,
  CoreUpdateState,
  FeatureFlags,
  LatencyTestConfig,
  NavPage,
  SeedColor,
  ServerSettings,
  ThemeMode,
  TrafficTick,
} from '../types';
import { telemetryStore } from './telemetryStore';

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
  isStaticExternalUi: boolean;
  isDemoMode: boolean;
  features: FeatureFlags;
  setFeature: <K extends keyof FeatureFlags>(key: K, value: FeatureFlags[K]) => void;
  latencyConfig: LatencyTestConfig;
  setLatencyConfig: (next: LatencyTestConfig) => void;
  serverSettings: ServerSettings | null;
  updateServerSettings: (patch: Partial<ServerSettings>) => Promise<void>;
  authStatus: AuthStatus | null;
  authPending: boolean;
  authLocked: boolean;
  refreshAuthStatus: () => Promise<AuthStatus | null>;
  logoutWebAuth: () => Promise<void>;
  api: ApiClient;
  coreStatus: CoreStatus | null;
  concordVersion: ConcordVersion | null;
  concordConfig: ConcordConfig | null;
  concordConnected: boolean;
  reloadRecentLogs: () => Promise<void>;
  refreshCoreState: () => Promise<void>;
  updateConcordConfig: (patch: Partial<ConcordConfig>) => Promise<void>;
  toasts: ToastMessage[];
  pushToast: (text: string, tone?: ToastMessage['tone']) => void;
  dismissToast: (id: number) => void;
}

const STATIC_UI_BUILD = import.meta.env.VITE_STATIC_UI === 'true';
const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';

const VALID_DEMO_PAGES: NavPage[] = [
  'dashboard',
  'proxies',
  'profiles',
  'connections',
  'rules',
  'dns',
  'logs',
  'settings',
];
const VALID_DEMO_THEMES: ThemeMode[] = ['system', 'light', 'dark'];
const VALID_DEMO_SEEDS: SeedColor[] = ['indigo', 'sky', 'teal', 'violet', 'rose', 'amber'];

function readDemoQueryParam<T extends string>(key: string, allowed: readonly T[]): T | null {
  if (!DEMO_MODE || typeof window === 'undefined') return null;
  const val = new URLSearchParams(window.location.search).get(key);
  return val && (allowed as readonly string[]).includes(val) ? (val as T) : null;
}

const STORAGE_KEYS = {
  theme: 'concord_web_theme',
  seed: 'concord_web_seed',
  conn: 'concord_web_conn',
  features: 'concord_webui_features',
  latency: 'concord_webui_latency',
};

export const DEFAULT_FEATURES: FeatureFlags = {
  trafficStats: true,
  ipCheck: true,
  dnsQuery: true,
  closedConnections: true,
  connectionGrouping: true,
  showNodeDetails: false,
  showCoreConsole: false,
};

const DEFAULT_LATENCY: LatencyTestConfig = {
  url: 'https://www.gstatic.com/generate_204',
  timeout: 5000,
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function scrubSensitiveQueryParams(): void {
  if (typeof window === 'undefined' || !window.location?.search) return;
  const params = new URLSearchParams(window.location.search);
  let mutated = false;
  for (const key of ['secret', 'token', 'web_token']) {
    if (params.has(key)) {
      params.delete(key);
      mutated = true;
    }
  }
  if (!mutated) return;
  const qs = params.toString();
  const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash || ''}`;
  try {
    window.history.replaceState(null, '', nextUrl);
  } catch {
    // ignore history API errors in restricted contexts
  }
}

function buildInitialConnectionSettings(): ConnectionSettings {
  if (DEMO_MODE) {
    return {
      mode: 'managed',
      remoteUrl: 'http://127.0.0.1:9090',
      remoteSecret: '',
      webAuthToken: '',
    };
  }

  const saved = readStorage<Partial<ConnectionSettings>>(STORAGE_KEYS.conn, {});
  const params = new URLSearchParams(window.location.search);
  const queryHost = params.get('hostname') || params.get('host');
  const queryPort = params.get('port');
  const querySecret = params.get('secret') || params.get('token');
  const queryHttps = params.get('https') === 'true' || params.get('http') === 'false';

  const origin =
    typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'http://127.0.0.1:9090';

  if (queryHost) {
    const proto = queryHttps ? 'https:' : window.location.protocol === 'https:' ? 'https:' : 'http:';
    const remoteUrl = queryPort ? `${proto}//${queryHost}:${queryPort}` : `${proto}//${queryHost}`;
    return {
      mode: 'remote',
      remoteUrl,
      remoteSecret: querySecret ?? saved.remoteSecret ?? '',
      webAuthToken: saved.webAuthToken ?? '',
    };
  }

  if (STATIC_UI_BUILD) {
    return {
      mode: 'remote',
      remoteUrl: saved.remoteUrl || origin,
      remoteSecret: querySecret ?? saved.remoteSecret ?? '',
      webAuthToken: '',
    };
  }

  return {
    mode: saved.mode || 'managed',
    remoteUrl: saved.remoteUrl || 'http://127.0.0.1:9090',
    remoteSecret: querySecret ?? saved.remoteSecret ?? '',
    webAuthToken: saved.webAuthToken || '',
  };
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [page, setPage] = useState<NavPage>(
    () => readDemoQueryParam('page', VALID_DEMO_PAGES) || 'dashboard'
  );
  const [theme, setThemeState] = useState<ThemeMode>(
    () => readDemoQueryParam('theme', VALID_DEMO_THEMES) || readStorage<ThemeMode>(STORAGE_KEYS.theme, 'system')
  );
  const [seedColor, setSeedColorState] = useState<SeedColor>(
    () => readDemoQueryParam('seed', VALID_DEMO_SEEDS) || readStorage<SeedColor>(STORAGE_KEYS.seed, 'indigo')
  );
  const [connSettings, setConnSettingsState] = useState<ConnectionSettings>(
    buildInitialConnectionSettings
  );
  const [isStaticExternalUi, setIsStaticExternalUi] = useState<boolean>(
    DEMO_MODE ? false : STATIC_UI_BUILD
  );
  const [features, setFeaturesState] = useState<FeatureFlags>(() => ({
    ...DEFAULT_FEATURES,
    ...readStorage<Partial<FeatureFlags>>(STORAGE_KEYS.features, {}),
  }));
  const [latencyConfig, setLatencyConfigState] = useState<LatencyTestConfig>(() => ({
    ...DEFAULT_LATENCY,
    ...readStorage<Partial<LatencyTestConfig>>(STORAGE_KEYS.latency, {}),
  }));

  const [serverSettings, setServerSettings] = useState<ServerSettings | null>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authChecked, setAuthChecked] = useState<boolean>(
    () => DEMO_MODE || STATIC_UI_BUILD || connSettings.mode !== 'managed'
  );
  const [coreStatus, setCoreStatus] = useState<CoreStatus | null>(null);
  const [concordVersion, setConcordVersion] = useState<ConcordVersion | null>(null);
  const [concordConfig, setConcordConfig] = useState<ConcordConfig | null>(null);
  const [concordConnected, setConcordConnected] = useState(false);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastIdRef = useRef(1);
  const recentLogsLoadedRef = useRef(false);
  const muxConnectedRef = useRef(false);
  const [muxFallbackActive, setMuxFallbackActive] = useState(false);
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : !document.hidden
  );
  const [logConsumersActive, setLogConsumersActive] = useState(false);
  const [coreOutputActive, setCoreOutputActive] = useState(false);

  // Sync feature flags into telemetryStore for zero-cost ingestion checks
  telemetryStore.trackClosedConnections = features.closedConnections;
  telemetryStore.trackTrafficStats = features.trafficStats;

  const api = useMemo(
    () => (DEMO_MODE ? new DemoApiClient(connSettings) : new ApiClient(connSettings)),
    [connSettings]
  );

  useEffect(() => {
    if (!DEMO_MODE) return;
    return seedAndStartDemoTelemetry(api as DemoApiClient);
  }, [api]);

  // Scrub ?secret= / ?token= / ?web_token= from the address bar after initial state hydration
  // (in useEffect rather than the state initializer so React StrictMode double-renders stay safe)
  useEffect(() => {
    scrubSensitiveQueryParams();
  }, []);

  // Visibility tracking (pause background churn when tab is hidden)
  useEffect(() => {
    const onVis = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Track whether LogsPage is mounted (on-demand log stream!)
  useEffect(() => {
    setLogConsumersActive(telemetryStore.hasLogConsumers());
    return telemetryStore.onLogConsumerChange(() => {
      setLogConsumersActive(telemetryStore.hasLogConsumers());
    });
  }, []);

  // Track whether Dashboard coreConsole card is mounted (on-demand recentOutput!)
  useEffect(() => {
    setCoreOutputActive(telemetryStore.hasCoreOutputConsumers());
    return telemetryStore.onCoreOutputConsumerChange(() => {
      setCoreOutputActive(telemetryStore.hasCoreOutputConsumers());
    });
  }, []);

  // Auto-detect pure static external-ui hosting (served directly by Concord's external-ui without control server)
  useEffect(() => {
    if (DEMO_MODE || STATIC_UI_BUILD || connSettings.mode !== 'managed') return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          const body = (await res.json().catch(() => null)) as { service?: string } | null;
          if (body?.service === 'concord-webui') return;
        }
        // /api/health is absent; probe same-origin Concord /version
        const vRes = await fetch('/version', { cache: 'no-store' });
        if (!cancelled && (vRes.ok || vRes.status === 401)) {
          setIsStaticExternalUi(true);
          const params = new URLSearchParams(window.location.search);
          const querySecret = params.get('secret') || params.get('token');
          if (querySecret) {
            scrubSensitiveQueryParams();
          }
          const secret = querySecret || connSettings.remoteSecret || '';
          setConnSettingsState({
            mode: 'remote',
            remoteUrl: window.location.origin,
            remoteSecret: secret,
            webAuthToken: '',
          });
        }
      } catch {
        // ignore network errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connSettings.mode, connSettings.remoteSecret]);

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
    telemetryStore.clearPageCache();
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
      if (key === 'dnsQuery' && !value) {
        setPage((cur) => (cur === 'dns' ? 'dashboard' : cur));
      }
    },
    []
  );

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

  const authPending =
    connSettings.mode === 'managed' && !isStaticExternalUi && !authChecked;

  const authLocked =
    connSettings.mode === 'managed' &&
    !isStaticExternalUi &&
    Boolean(authStatus?.authRequired && !authStatus?.authenticated);

  const authBlocked = authPending || authLocked;

  const refreshAuthStatus = useCallback(async (): Promise<AuthStatus | null> => {
    if (connSettings.mode !== 'managed' || isStaticExternalUi) {
      setAuthStatus(null);
      setAuthChecked(true);
      return null;
    }
    try {
      const st = await api.getAuthStatus();
      setAuthStatus(st);
      setAuthChecked(true);
      return st;
    } catch {
      setAuthChecked(true);
      return null;
    }
  }, [api, connSettings.mode, isStaticExternalUi]);

  const logoutWebAuth = useCallback(async () => {
    try {
      await api.logoutWebAuth();
    } catch {
      // ignore
    }
    telemetryStore.clearPageCache();
    setCoreStatus(null);
    setServerSettings(null);
    setConcordConnected(false);
    if (connSettings.webAuthToken) {
      setConnSettings({ ...connSettings, webAuthToken: '' });
    } else {
      await refreshAuthStatus();
    }
    pushToast('已退出登录', 'info');
  }, [api, connSettings, pushToast, refreshAuthStatus, setConnSettings]);

  useEffect(() => {
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const reloadRecentLogs = useCallback(async () => {
    if (connSettings.mode !== 'managed' || authBlocked) return;
    try {
      const res = await api.getRecentCoreLogs(300);
      recentLogsLoadedRef.current = true;
      telemetryStore.mergeHistoricalLogs(res.logs || []);
    } catch {
      // ignore if managed backend is unreachable
    }
  }, [api, authBlocked, connSettings.mode]);

  const refreshCoreState = useCallback(async () => {
    if (authBlocked) {
      setCoreStatus(null);
      setServerSettings(null);
      setConcordConnected(false);
      return;
    }
    if (connSettings.mode === 'managed') {
      try {
        const [status, srvSettings] = await Promise.all([
          api.getSystemStatus(features.showCoreConsole || coreOutputActive),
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
  }, [api, authBlocked, connSettings.mode, coreOutputActive, features.showCoreConsole]);

  const updateConcordConfig = useCallback(
    async (patch: Partial<ConcordConfig>) => {
      await api.patchConfigs(patch);
      setConcordConfig((prev) => (prev ? { ...prev, ...patch } : patch));
    },
    [api]
  );

  // Initial fetch + fallback polling ONLY when mux WS is NOT connected and tab is visible
  useEffect(() => {
    void refreshCoreState();
  }, [refreshCoreState]);

  useEffect(() => {
    if (!pageVisible) return;
    if (connSettings.mode === 'managed' && !muxFallbackActive) {
      // In managed mode with multiplexed /api/stream, status & concord state are event-pushed!
      // Keep a gentle 30s safety refresh only if mux drops.
      const timer = setInterval(() => {
        if (!muxConnectedRef.current) {
          void refreshCoreState();
        }
      }, 15_000);
      return () => clearInterval(timer);
    }
    const timer = setInterval(() => {
      void refreshCoreState();
    }, 8_000);
    return () => clearInterval(timer);
  }, [connSettings.mode, muxFallbackActive, pageVisible, refreshCoreState]);

  // Compute effective log stream level
  const configuredLogLevel = (concordConfig?.['log-level'] || 'info').toLowerCase();
  const [debugLogsActive, setDebugLogsActiveLocal] = useState(false);
  useEffect(() => {
    return telemetryStore.subscribe('logs', () => {
      setDebugLogsActiveLocal(telemetryStore.getLogs().debugActive);
    });
  }, []);

  const logStreamLevel = debugLogsActive
    ? 'debug'
    : ['debug', 'info', 'warning', 'error'].includes(configuredLogLevel)
      ? configuredLogLevel
      : 'info';

  useEffect(() => {
    telemetryStore.setLogStreamLevel(logStreamLevel);
  }, [logStreamLevel]);

  // Preload recent Concord logs only when LogsPage is opened in managed mode
  useEffect(() => {
    recentLogsLoadedRef.current = false;
  }, [api, connSettings.mode]);

  useEffect(() => {
    if (connSettings.mode !== 'managed' || !logConsumersActive) return;
    if (!recentLogsLoadedRef.current) {
      void reloadRecentLogs();
    }
  }, [connSettings.mode, logConsumersActive, reloadRecentLogs]);

  // =========================================================================
  // PRIMARY MANAGED TRANSPORT: Single Multiplexed WebSocket (/api/stream)
  // Eliminates 4x WS handshakes, 5s HTTP polling, and sends Delta connections!
  // =========================================================================
  const muxWsRef = useRef<WebSocket | null>(null);
  const sendMuxSubscriptionRef = useRef<() => void>(() => {});

  const sendMuxSubscription = useCallback(() => {
    const ws = muxWsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const needConnections =
      pageVisible &&
      (page === 'connections' ||
        page === 'dashboard' ||
        features.trafficStats ||
        features.closedConnections);
    const needLogs =
      concordConnected &&
      pageVisible &&
      logConsumersActive &&
      !(configuredLogLevel === 'silent' && !debugLogsActive);
    telemetryStore.setLogStreamStatus(needLogs ? 'connected' : 'disconnected');
    ws.send(
      JSON.stringify({
        type: 'subscribe',
        traffic: pageVisible,
        memory: pageVisible && page === 'dashboard',
        connections: needConnections,
        logs: needLogs,
        logLevel: logStreamLevel,
        status: true,
        includeOutput: (features.showCoreConsole || coreOutputActive) && page === 'dashboard',
      })
    );
  }, [
    concordConnected,
    configuredLogLevel,
    coreOutputActive,
    debugLogsActive,
    features.closedConnections,
    features.showCoreConsole,
    features.trafficStats,
    logConsumersActive,
    logStreamLevel,
    page,
    pageVisible,
  ]);

  // Keep ref fresh so ws.onopen always sends the latest subscription mask after reconnects
  sendMuxSubscriptionRef.current = sendMuxSubscription;

  // Re-send subscription mask whenever page/visibility/log-demand changes (0 reconnects!)
  useEffect(() => {
    sendMuxSubscription();
  }, [sendMuxSubscription]);

  useEffect(() => {
    if (DEMO_MODE || connSettings.mode !== 'managed' || authBlocked) {
      muxConnectedRef.current = false;
      setMuxFallbackActive(false);
      return;
    }

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveFailures = 0;

    const connect = () => {
      if (cancelled) return;
      let ws: WebSocket;
      try {
        ws = new WebSocket(api.buildMultiplexWsUrl());
      } catch {
        setMuxFallbackActive(true);
        return;
      }
      muxWsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        consecutiveFailures = 0;
        muxConnectedRef.current = true;
        setMuxFallbackActive(false);
        sendMuxSubscriptionRef.current();
      };

      ws.onmessage = (evt) => {
        if (cancelled) return;
        try {
          const msg = JSON.parse(String(evt.data)) as {
            type: string;
            data?: unknown;
          };
          switch (msg.type) {
            case 'traffic': {
              const tick = msg.data as TrafficTick;
              if (tick && typeof tick.up === 'number' && typeof tick.down === 'number') {
                telemetryStore.pushTraffic(tick);
              }
              break;
            }
            case 'memory': {
              const mem = msg.data as { inuse?: number };
              if (mem && typeof mem.inuse === 'number') {
                telemetryStore.setMemory(mem.inuse);
              }
              break;
            }
            case 'connections_full': {
              telemetryStore.applyConnectionsSnapshot(msg.data as ConnectionsSnapshot);
              break;
            }
            case 'connections_delta': {
              telemetryStore.applyConnectionsDelta(msg.data as ConnectionsDelta);
              break;
            }
            case 'log': {
              const l = msg.data as { type?: string; level?: string; payload?: string; message?: string; time?: string };
              if (l) {
                telemetryStore.enqueueLog(
                  l.type || l.level || 'info',
                  l.payload || l.message || '',
                  'concord',
                  l.time
                );
              }
              break;
            }
            case 'logs_batch': {
              const batch = msg.data as { type?: string; payload?: string; time?: string }[];
              if (Array.isArray(batch)) {
                for (const l of batch) {
                  telemetryStore.enqueueLog(l.type || 'info', l.payload || '', 'concord', l.time);
                }
              }
              break;
            }
            case 'status': {
              if (msg.data && typeof msg.data === 'object') {
                setCoreStatus(msg.data as CoreStatus);
              }
              break;
            }
            case 'settings': {
              if (msg.data && typeof msg.data === 'object') {
                setServerSettings(msg.data as ServerSettings);
              }
              break;
            }
            case 'core_update': {
              telemetryStore.setCoreUpdate((msg.data as CoreUpdateState) || null);
              break;
            }
            case 'app_update': {
              telemetryStore.setAppUpdate((msg.data as AppUpdateState) || null);
              break;
            }
            case 'concord_state': {
              const st = msg.data as {
                connected?: boolean;
                version?: ConcordVersion | null;
                config?: ConcordConfig | null;
              };
              if (typeof st?.connected === 'boolean') {
                setConcordConnected(st.connected);
                if (!st.connected) telemetryStore.resetLiveStreams();
              }
              if (st?.version !== undefined) setConcordVersion(st.version);
              if (st?.config !== undefined) setConcordConfig(st.config);
              break;
            }
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        muxConnectedRef.current = false;
        if (muxWsRef.current === ws) muxWsRef.current = null;
        if (cancelled) return;
        telemetryStore.setLogStreamStatus('disconnected');
        consecutiveFailures += 1;
        if (consecutiveFailures >= 2) {
          setMuxFallbackActive(true);
        }
        const delayMs = Math.min(8000, 1000 * consecutiveFailures);
        reconnectTimer = setTimeout(connect, delayMs);
      };

      ws.onerror = () => {
        // handled by onclose
      };
    };

    connect();
    return () => {
      cancelled = true;
      muxConnectedRef.current = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (muxWsRef.current) {
        try {
          muxWsRef.current.onclose = null;
          muxWsRef.current.close();
        } catch {
          // ignore
        }
        muxWsRef.current = null;
      }
    };
    // Intentionally only reconnect when api, auth state, or mode changes; subscription updates use sendMuxSubscription()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, authBlocked, connSettings.mode]);

  // =========================================================================
  // DIRECT / REMOTE / FALLBACK WEBSOCKETS (Remote mode or legacy server)
  // =========================================================================
  const useDirectWs = !DEMO_MODE && (connSettings.mode === 'remote' || muxFallbackActive);

  useEffect(() => {
    if (!useDirectWs) return;
    if (!concordConnected || !pageVisible) {
      if (!concordConnected) telemetryStore.resetLiveStreams();
      return;
    }

    let closed = false;
    const sockets: WebSocket[] = [];

    const connectWs = (wsPath: string, onJson: (data: unknown) => void) => {
      try {
        const ws = new WebSocket(api.buildConcordWsUrl(wsPath));
        sockets.push(ws);
        ws.onmessage = (evt) => {
          if (closed) return;
          try {
            onJson(JSON.parse(String(evt.data)));
          } catch {
            // ignore
          }
        };
      } catch {
        // ignore
      }
    };

    connectWs('/traffic', (data) => {
      const tick = data as TrafficTick;
      if (typeof tick.up === 'number' && typeof tick.down === 'number') {
        telemetryStore.pushTraffic(tick);
      }
    });

    if (page === 'dashboard') {
      connectWs('/memory', (data) => {
        const mem = data as { inuse?: number };
        if (typeof mem.inuse === 'number') {
          telemetryStore.setMemory(mem.inuse);
        }
      });
    }

    const needConnections =
      page === 'connections' ||
      page === 'dashboard' ||
      features.trafficStats ||
      features.closedConnections;
    if (needConnections) {
      connectWs('/connections', (data) => {
        telemetryStore.applyConnectionsSnapshot(data as ConnectionsSnapshot);
      });
    }

    return () => {
      closed = true;
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, [
    api,
    concordConnected,
    features.closedConnections,
    features.trafficStats,
    page,
    pageVisible,
    useDirectWs,
  ]);

  // Direct on-demand /logs WS (only in remote/fallback mode AND only when LogsPage is mounted!)
  useEffect(() => {
    if (!useDirectWs) return;
    if (!concordConnected || !logConsumersActive || !pageVisible) {
      telemetryStore.setLogStreamStatus('disconnected');
      return;
    }
    if (configuredLogLevel === 'silent' && !debugLogsActive) {
      telemetryStore.setLogStreamStatus('disconnected');
      return;
    }

    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      telemetryStore.setLogStreamStatus('connecting');
      try {
        ws = new WebSocket(api.buildConcordWsUrl(`/logs?level=${encodeURIComponent(logStreamLevel)}`));
      } catch {
        telemetryStore.setLogStreamStatus('disconnected');
        return;
      }
      ws.onopen = () => {
        if (cancelled) return;
        attempt = 0;
        telemetryStore.setLogStreamStatus('connected');
      };
      ws.onmessage = (evt) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(String(evt.data)) as {
            type?: string;
            level?: string;
            payload?: string;
            message?: string;
          };
          telemetryStore.enqueueLog(
            data.type || data.level || 'info',
            data.payload || data.message || String(evt.data),
            'concord'
          );
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        if (cancelled) return;
        telemetryStore.setLogStreamStatus('disconnected');
        attempt += 1;
        reconnectTimer = setTimeout(connect, Math.min(5000, 1000 * attempt));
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
  }, [
    api,
    concordConnected,
    configuredLogLevel,
    debugLogsActive,
    logConsumersActive,
    logStreamLevel,
    pageVisible,
    useDirectWs,
  ]);

  // Memoized low-frequency context value (ZERO re-renders from traffic/memory/connections/logs!)
  const value = useMemo<AppContextValue>(
    () => ({
      page,
      setPage,
      theme,
      setTheme,
      seedColor,
      setSeedColor,
      connSettings,
      setConnSettings,
      isStaticExternalUi,
      isDemoMode: DEMO_MODE,
      features,
      setFeature,
      latencyConfig,
      setLatencyConfig,
      serverSettings,
      updateServerSettings,
      authStatus,
      authPending,
      authLocked,
      refreshAuthStatus,
      logoutWebAuth,
      api,
      coreStatus,
      concordVersion,
      concordConfig,
      concordConnected,
      reloadRecentLogs,
      refreshCoreState,
      updateConcordConfig,
      toasts,
      pushToast,
      dismissToast,
    }),
    [
      page,
      theme,
      setTheme,
      seedColor,
      setSeedColor,
      connSettings,
      setConnSettings,
      isStaticExternalUi,
      features,
      setFeature,
      latencyConfig,
      setLatencyConfig,
      serverSettings,
      updateServerSettings,
      authStatus,
      authPending,
      authLocked,
      refreshAuthStatus,
      logoutWebAuth,
      api,
      coreStatus,
      concordVersion,
      concordConfig,
      concordConnected,
      reloadRecentLogs,
      refreshCoreState,
      updateConcordConfig,
      toasts,
      pushToast,
      dismissToast,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
