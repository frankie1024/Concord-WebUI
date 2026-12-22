import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiClient } from '../api/client';
import type {
  ConcordConfig,
  ConcordVersion,
  ConnectionSettings,
  ConnectionsSnapshot,
  CoreStatus,
  NavPage,
  SeedColor,
  ThemeMode,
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
  api: ApiClient;
  coreStatus: CoreStatus | null;
  concordVersion: ConcordVersion | null;
  concordConfig: ConcordConfig | null;
  concordConnected: boolean;
  trafficHistory: TrafficTick[];
  currentTraffic: TrafficTick;
  memoryInUse: number;
  connectionsSummary: { count: number; downloadTotal: number; uploadTotal: number };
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

const STORAGE_KEYS = {
  theme: 'concord_web_theme',
  seed: 'concord_web_seed',
  conn: 'concord_web_conn',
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

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastIdRef = useRef(1);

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

  const refreshCoreState = useCallback(async () => {
    if (connSettings.mode === 'managed') {
      try {
        const status = await api.getSystemStatus();
        setCoreStatus(status);
      } catch {
        setCoreStatus(null);
      }
    } else {
      setCoreStatus(null);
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

  // Live WebSocket streams (traffic, memory, connections summary) when Concord is reachable
  useEffect(() => {
    if (!concordConnected) {
      setCurrentTraffic({ up: 0, down: 0 });
      setMemoryInUse(0);
      return;
    }

    let closed = false;
    const sockets: WebSocket[] = [];

    const connectWs = (path: string, onJson: (data: unknown) => void) => {
      try {
        const ws = new WebSocket(api.buildConcordWsUrl(path));
        sockets.push(ws);
        ws.onmessage = (evt) => {
          if (closed) return;
          try {
            onJson(JSON.parse(String(evt.data)));
          } catch {
            // ignore non-json frames
          }
        };
      } catch {
        // ignore ws errors
      }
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
      if (snap && Array.isArray(snap.connections)) {
        setConnectionsSummary({
          count: snap.connections.length,
          downloadTotal: snap.downloadTotal || 0,
          uploadTotal: snap.uploadTotal || 0,
        });
      }
    });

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
  }, [api, concordConnected]);

  const value: AppContextValue = {
    page,
    setPage,
    theme,
    setTheme,
    seedColor,
    setSeedColor,
    connSettings,
    setConnSettings,
    api,
    coreStatus,
    concordVersion,
    concordConfig,
    concordConnected,
    trafficHistory,
    currentTraffic,
    memoryInUse,
    connectionsSummary,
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
