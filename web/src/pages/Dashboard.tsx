import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BarChart3,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  FileCode2,
  Globe,
  Globe2,
  GripVertical,
  Layers,
  Network,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Shield,
  Terminal,
  Trash2,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { MiniWaveChart } from '../components/MiniWaveChart';
import { TrafficStatsCard } from '../components/TrafficStatsCard';
import { useApp } from '../store/appStore';
import {
  telemetryStore,
  useClosedConnections,
  useConnectionsSummary,
  useLiveConnections,
  useMemoryInUse,
  usePageCache,
  useTraffic,
} from '../store/telemetryStore';
import type { NavPage } from '../types';
import { copyToClipboard } from '../utils/browser';
import {
  extractGroupGlyph,
  formatBytes,
  formatRelativeTime,
  formatSpeed,
  isProxyGroupType,
} from '../utils/format';

export type DashboardWidgetId =
  | 'heroStatus'
  | 'uploadSpeed'
  | 'downloadSpeed'
  | 'outboundMode'
  | 'ipv6Toggle'
  | 'tunToggle'
  | 'lanIp'
  | 'activeProfile'
  | 'serviceStatus'
  | 'memoryInfo'
  | 'liveConnections'
  | 'proxyGroups'
  | 'trafficAnalytics'
  | 'tcpConcurrentToggle'
  | 'fakeIpFlush'
  | 'coreConsole';

interface WidgetMeta {
  id: DashboardWidgetId;
  title: string;
  desc: string;
  spanClass: string;
  sizeLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}

const WIDGET_CATALOG: WidgetMeta[] = [
  {
    id: 'heroStatus',
    title: '内核状态与电源',
    desc: '运行状态、出口 IP 与运营商、运行时长及电源开关',
    spanClass: 'col-span-12 lg:col-span-6',
    sizeLabel: '宽卡',
    icon: Power,
  },
  {
    id: 'uploadSpeed',
    title: '上传速率',
    desc: '实时上传网速、峰值速率、累计上传与波峰曲线',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-3',
    sizeLabel: '小卡',
    icon: ArrowUp,
  },
  {
    id: 'downloadSpeed',
    title: '下载速率',
    desc: '实时下载网速、峰值速率、累计下载与波峰曲线',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-3',
    sizeLabel: '小卡',
    icon: ArrowDown,
  },
  {
    id: 'outboundMode',
    title: '出站模式',
    desc: '规则 / 全局 / 直连模式快捷分段切换',
    spanClass: 'col-span-12 lg:col-span-6',
    sizeLabel: '宽卡',
    icon: Globe,
  },
  {
    id: 'ipv6Toggle',
    title: 'IPv6 双栈开关',
    desc: '临时切换运行时的 IPv6 解析与转发（持久修改请改 YAML）',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-3',
    sizeLabel: '小卡',
    icon: Network,
  },
  {
    id: 'tunToggle',
    title: '虚拟网卡 (TUN)',
    desc: '切换 Rust TUN 虚拟网卡（需容器挂载 /dev/net/tun 并具备 NET_ADMIN 权限）',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-3',
    sizeLabel: '小卡',
    icon: Shield,
  },
  {
    id: 'lanIp',
    title: '内网代理地址',
    desc: '显示局域网 IPv4 代理地址、快捷复制与 allow-lan 状态',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-3',
    sizeLabel: '小卡',
    icon: Wifi,
  },
  {
    id: 'activeProfile',
    title: '当前配置概览',
    desc: '显示当前配置名称、快捷刷新及策略组、代理和规则数量',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-4',
    sizeLabel: '中卡',
    icon: FileCode2,
  },
  {
    id: 'serviceStatus',
    title: '服务状态探测',
    desc: '通过 Concord 代理检测 Google、GitHub、OpenAI 等站点延迟',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-4',
    sizeLabel: '中卡',
    icon: Globe2,
  },
  {
    id: 'memoryInfo',
    title: '内存信息',
    desc: '显示内核与 WebUI 服务的内存占用及占比',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-4',
    sizeLabel: '中卡',
    icon: Cpu,
  },
  {
    id: 'liveConnections',
    title: '实时连接与最近请求',
    desc: '显示实时连接与最近请求，支持标签切换',
    spanClass: 'col-span-12 lg:col-span-7',
    sizeLabel: '宽卡',
    icon: Activity,
  },
  {
    id: 'proxyGroups',
    title: '策略组快捷预览',
    desc: '双列显示策略组及当前节点，点击可跳转代理页',
    spanClass: 'col-span-12 lg:col-span-5',
    sizeLabel: '中卡',
    icon: Layers,
  },
  {
    id: 'trafficAnalytics',
    title: '多维度流量统计',
    desc: '按出站节点、目标域名与命中规则汇总累计流量排行',
    spanClass: 'col-span-12',
    sizeLabel: '通栏',
    icon: BarChart3,
  },
  {
    id: 'tcpConcurrentToggle',
    title: 'TCP 并发开关',
    desc: '开关多 IP 并发建连',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-3',
    sizeLabel: '小卡',
    icon: Zap,
  },
  {
    id: 'fakeIpFlush',
    title: '运维快捷操作',
    desc: '清理 Fake-IP 缓存或重启 Concord 内核',
    spanClass: 'col-span-12 sm:col-span-6 lg:col-span-3',
    sizeLabel: '小卡',
    icon: Trash2,
  },
  {
    id: 'coreConsole',
    title: '内核启动日志终端',
    desc: '查看 Concord 进程最近的标准输出与错误日志',
    spanClass: 'col-span-12',
    sizeLabel: '通栏',
    icon: Terminal,
  },
];

const WIDGET_MAP: Record<DashboardWidgetId, WidgetMeta> = Object.fromEntries(
  WIDGET_CATALOG.map((w) => [w.id, w])
) as Record<DashboardWidgetId, WidgetMeta>;

const DEFAULT_LAYOUT: DashboardWidgetId[] = [
  'heroStatus',
  'uploadSpeed',
  'downloadSpeed',
  'outboundMode',
  'ipv6Toggle',
  'lanIp',
  'activeProfile',
  'serviceStatus',
  'memoryInfo',
  'liveConnections',
  'proxyGroups',
  'trafficAnalytics',
];

const LAYOUT_STORAGE_KEY = 'concord_webui_dashboard_cards_v1';

const OUTBOUND_MODES = [
  { id: 'rule', label: '规则' },
  { id: 'global', label: '全局' },
  { id: 'direct', label: '直连' },
] as const;

const DASHBOARD_PROBE_SITES = ['Google', 'GitHub', 'OpenAI', 'Cloudflare'];

function loadSavedLayout(): DashboardWidgetId[] {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return DEFAULT_LAYOUT;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return DEFAULT_LAYOUT;
    const valid = parsed.filter(
      (id): id is DashboardWidgetId => typeof id === 'string' && id in WIDGET_MAP
    );
    return valid.length > 0 ? valid : DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

function formatClockUptime(seconds: number): string {
  if (!seconds || seconds < 0) return '00:00:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

const PillSwitch: React.FC<{ checked: boolean; disabled?: boolean }> = ({ checked, disabled }) => (
  <div
    className={`w-12 h-7 rounded-full p-0.5 transition-colors shrink-0 flex items-center ${
      disabled ? 'opacity-50' : ''
    } ${checked ? 'justify-end' : 'justify-start bg-[var(--md-outline)]'}`}
    style={checked ? { backgroundColor: 'var(--md-primary)' } : undefined}
  >
    <span className="w-6 h-6 rounded-full bg-white shadow-xs transition-transform" />
  </div>
);

const UploadSpeedWidget: React.FC = React.memo(() => {
  const { current, history, peakUp } = useTraffic();
  const { uploadTotal } = useConnectionsSummary();
  const upValues = useMemo(() => history.map((t) => t.up), [history]);
  return (
    <div className="fl-group-card h-full p-4 flex flex-col justify-between gap-2 overflow-hidden">
      <div>
        <div className="flex items-center justify-between text-xs text-[var(--md-text-muted)]">
          <span className="inline-flex items-center gap-1 font-medium">
            <ArrowUp className="w-3.5 h-3.5 text-[var(--md-primary)]" />
            上传
          </span>
          <span className="text-[11px] tabular-nums">峰值 {formatSpeed(peakUp)}</span>
        </div>
        <div className="text-2xl font-bold tabular-nums tracking-tight mt-2">
          {formatSpeed(current.up)}
        </div>
        <div className="text-xs text-[var(--md-text-muted)] tabular-nums mt-0.5">
          累计 {formatBytes(uploadTotal)}
        </div>
      </div>
      <div className="-mx-1 -mb-1 pt-2">
        <MiniWaveChart values={upValues} color="var(--md-primary)" height={58} />
      </div>
    </div>
  );
});

const DownloadSpeedWidget: React.FC = React.memo(() => {
  const { current, history, peakDown } = useTraffic();
  const { downloadTotal } = useConnectionsSummary();
  const downValues = useMemo(() => history.map((t) => t.down), [history]);
  return (
    <div className="fl-group-card h-full p-4 flex flex-col justify-between gap-2 overflow-hidden">
      <div>
        <div className="flex items-center justify-between text-xs text-[var(--md-text-muted)]">
          <span className="inline-flex items-center gap-1 font-medium">
            <ArrowDown className="w-3.5 h-3.5 text-[var(--md-primary)]" />
            下载
          </span>
          <span className="text-[11px] tabular-nums">峰值 {formatSpeed(peakDown)}</span>
        </div>
        <div className="text-2xl font-bold tabular-nums tracking-tight mt-2">
          {formatSpeed(current.down)}
        </div>
        <div className="text-xs text-[var(--md-text-muted)] tabular-nums mt-0.5">
          累计 {formatBytes(downloadTotal)}
        </div>
      </div>
      <div className="-mx-1 -mb-1 pt-2">
        <MiniWaveChart values={downValues} color="var(--md-primary)" height={58} />
      </div>
    </div>
  );
});

const MemoryInfoWidget: React.FC<{ serverMemoryBytes: number }> = React.memo(({ serverMemoryBytes }) => {
  const memoryInUse = useMemoryInUse();
  const totalMem = memoryInUse + serverMemoryBytes;
  const coreRatio = totalMem > 0 ? Math.min(100, Math.round((memoryInUse / totalMem) * 100)) : 50;
  const srvRatio = 100 - coreRatio;
  return (
    <div className="fl-group-card h-full p-4 flex flex-col justify-between gap-3">
      <div className="flex items-center justify-between text-xs text-[var(--md-text-muted)]">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Cpu className="w-3.5 h-3.5" />
          内存信息
        </span>
        <span className="text-[10px]">进程内存</span>
      </div>

      <div className="text-2xl font-bold tabular-nums tracking-tight">
        {formatBytes(totalMem || memoryInUse, 1)}
      </div>

      <div className="space-y-2">
        <div className="h-2 rounded-full bg-[var(--md-surface-high)] overflow-hidden flex">
          <div
            className="h-full transition-all"
            style={{ width: `${coreRatio}%`, backgroundColor: 'var(--md-primary)' }}
          />
          {serverMemoryBytes > 0 && (
            <div
              className="h-full transition-all opacity-40"
              style={{ width: `${srvRatio}%`, backgroundColor: 'var(--md-primary)' }}
            />
          )}
        </div>
        <div className="space-y-1 text-[11px] tabular-nums">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[var(--md-text-muted)]">
              <span className="w-2 h-2 rounded-full" style={{ backgroundColor: 'var(--md-primary)' }} />
              Concord 内核
            </span>
            <span className="font-semibold">{formatBytes(memoryInUse, 1)}</span>
          </div>
          {serverMemoryBytes > 0 && (
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[var(--md-text-muted)]">
                <span className="w-2 h-2 rounded-full opacity-40" style={{ backgroundColor: 'var(--md-primary)' }} />
                WebUI 服务
              </span>
              <span className="font-semibold">{formatBytes(serverMemoryBytes, 1)}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

const LiveConnectionsWidget: React.FC<{
  closedEnabled: boolean;
  onOpenAll: (page: NavPage) => void;
}> = React.memo(({ closedEnabled, onOpenAll }) => {
  const liveConnections = useLiveConnections();
  const closedConnections = useClosedConnections();
  const [connMiniTab, setConnMiniTab] = useState<'live' | 'closed'>('live');
  const activeMiniTab = closedEnabled ? connMiniTab : 'live';
  const list =
    activeMiniTab === 'live' ? liveConnections.slice(0, 6) : closedConnections.slice(0, 6);

  return (
    <div className="fl-group-card h-full p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setConnMiniTab('live')}
            className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer transition-all tabular-nums"
            style={
              activeMiniTab === 'live'
                ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                : { backgroundColor: 'var(--md-surface-low)', color: 'var(--md-text-muted)' }
            }
          >
            {liveConnections.length} 实时连接
          </button>
          {closedEnabled && (
            <button
              onClick={() => setConnMiniTab('closed')}
              className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer transition-all tabular-nums"
              style={
                activeMiniTab === 'closed'
                  ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                  : { backgroundColor: 'var(--md-surface-low)', color: 'var(--md-text-muted)' }
              }
            >
              {closedConnections.length} 最近请求
            </button>
          )}
        </div>
        <button
          onClick={() => onOpenAll('connections')}
          className="text-xs text-[var(--md-text-muted)] hover:text-[var(--md-primary)] inline-flex items-center gap-0.5 cursor-pointer"
        >
          全部
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {list.length === 0 ? (
        <div className="flex-1 rounded-2xl bg-[var(--md-surface-low)] p-6 text-center text-xs text-[var(--md-text-muted)]">
          暂无连接记录
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[11px] text-[var(--md-text-muted)] text-left border-b border-[var(--md-outline-variant)]">
                <th className="pb-2 font-medium">目标</th>
                <th className="pb-2 font-medium">出口</th>
                <th className="pb-2 font-medium text-right">下载</th>
                <th className="pb-2 font-medium text-right">上传</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--md-outline-variant)]/50">
              {list.map((c) => {
                const rowKey = `${c.id}-${'closedAt' in c ? c.closedAt : 'live'}`;
                return (
                  <tr key={rowKey} className="hover:bg-[var(--md-surface-low)]/70">
                    <td className="py-2 pr-2 font-mono truncate max-w-[200px]" title={c._dest}>
                      {c._dest}
                    </td>
                    <td className="py-2 pr-2 truncate max-w-[130px] text-[var(--md-text-muted)]">
                      {c._exitProxy}
                    </td>
                    <td className="py-2 text-right tabular-nums whitespace-nowrap">
                      {formatBytes(c.download)}
                    </td>
                    <td className="py-2 pl-2 text-right tabular-nums whitespace-nowrap text-[var(--md-text-muted)]">
                      {formatBytes(c.upload)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
});

export const DashboardPage: React.FC = () => {
  const {
    api,
    coreStatus,
    concordVersion,
    concordConfig,
    concordConnected,
    connSettings,
    features,
    refreshCoreState,
    updateConcordConfig,
    pushToast,
    setPage,
  } = useApp();

  const pageCache = usePageCache();
  const proxiesMap = pageCache.proxiesMap;
  const netCheck = pageCache.netCheck;
  const liveRuleCount = pageCache.rules.length > 0 ? pageCache.rules.length : null;

  const [cards, setCards] = useState<DashboardWidgetId[]>(loadSavedLayout);
  const [editMode, setEditMode] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [draggedId, setDraggedId] = useState<DashboardWidgetId | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [ipLoading, setIpLoading] = useState(false);
  const [sitesLoading, setSitesLoading] = useState(false);
  const [probingSite, setProbingSite] = useState<string | null>(null);
  const [refreshingProfile, setRefreshingProfile] = useState(false);

  const persistLayout = useCallback((next: DashboardWidgetId[]) => {
    setCards(next);
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }, []);

  const addCard = (id: DashboardWidgetId) => {
    if (cards.includes(id)) return;
    persistLayout([...cards, id]);
    pushToast(`已添加「${WIDGET_MAP[id].title}」卡片`, 'success');
  };

  const removeCard = (id: DashboardWidgetId) => {
    persistLayout(cards.filter((c) => c !== id));
  };

  const moveCard = (id: DashboardWidgetId, delta: -1 | 1, visibleList: DashboardWidgetId[]) => {
    const visIdx = visibleList.indexOf(id);
    const targetVisIdx = visIdx + delta;
    if (visIdx === -1 || targetVisIdx < 0 || targetVisIdx >= visibleList.length) return;
    const targetId = visibleList[targetVisIdx];
    const fromIdx = cards.indexOf(id);
    const toIdx = cards.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...cards];
    const [item] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, item);
    persistLayout(next);
  };

  const reorderByDrop = (fromId: DashboardWidgetId, toId: DashboardWidgetId) => {
    if (fromId === toId) return;
    const fromIdx = cards.indexOf(fromId);
    const toIdx = cards.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = [...cards];
    const [item] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, item);
    persistLayout(next);
  };

  const resetLayout = () => {
    persistLayout(DEFAULT_LAYOUT);
    pushToast('已恢复默认仪表盘布局', 'info');
  };

  // Load proxies snapshot with cross-page SWR cache (eliminates 15s /rules MB-scale polling!)
  useEffect(() => {
    if (!concordConnected) {
      return;
    }
    let cancelled = false;
    const loadProxiesOnly = async () => {
      if (document.hidden) return;
      try {
        const res = await api.getProxies();
        if (!cancelled) telemetryStore.setProxiesCache(res.proxies || {});
      } catch {
        // ignore
      }
    };
    const cache = telemetryStore.getPageCache();
    if (Date.now() - cache.proxiesFetchedAt > 30_000) {
      void loadProxiesOnly();
    }
    // Fetch rules count ONCE only in remote mode (managed mode already provides activeProfileRuleCount)
    if (connSettings.mode === 'remote' && cache.rulesFetchedAt === 0) {
      void api
        .getRules()
        .then((r) => {
          if (!cancelled) telemetryStore.setRulesCache(r.rules || []);
        })
        .catch(() => {});
    }
    const timer = setInterval(() => void loadProxiesOnly(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, concordConnected, connSettings.mode]);

  const handleNetProbe = useCallback(
    async (scope: 'all' | 'ip' | 'sites' = 'all') => {
      if (connSettings.mode === 'remote') {
        pushToast('网络探测仅在内置托管模式下可用', 'info');
        return;
      }
      if (scope === 'all' || scope === 'ip') setIpLoading(true);
      if (scope === 'all' || scope === 'sites') setSitesLoading(true);
      try {
        const res = await api.runNetCheck(
          scope === 'ip'
            ? { scope: 'ip' }
            : scope === 'sites'
              ? { scope: 'sites', sites: DASHBOARD_PROBE_SITES }
              : { sites: DASHBOARD_PROBE_SITES }
        );
        const prev = telemetryStore.getPageCache().netCheck;
        telemetryStore.setNetCheckCache({
          checkedAt: res.checkedAt,
          proxyPort: res.proxyPort,
          viaProxy: res.viaProxy,
          exitIp: scope === 'sites' ? (prev?.exitIp ?? null) : res.exitIp,
          probes: scope === 'ip' ? (prev?.probes ?? []) : res.probes,
        });
      } catch (err) {
        pushToast(err instanceof Error ? err.message : '网络检测失败', 'error');
      } finally {
        if (scope === 'all' || scope === 'ip') setIpLoading(false);
        if (scope === 'all' || scope === 'sites') setSitesLoading(false);
      }
    },
    [api, connSettings.mode, pushToast]
  );

  const handleSingleSiteProbe = useCallback(
    async (siteName: string) => {
      if (connSettings.mode === 'remote') {
        pushToast('网络探测仅在内置托管模式下可用', 'info');
        return;
      }
      if (probingSite === siteName || sitesLoading) return;
      setProbingSite(siteName);
      try {
        const res = await api.runNetCheck({ site: siteName });
        const single = res.probes?.[0];
        if (single) {
          const prev = telemetryStore.getPageCache().netCheck;
          const prevList = prev?.probes ?? [];
          const exists = prevList.some((p) => p.name === single.name);
          const nextProbes = exists
            ? prevList.map((p) => (p.name === single.name ? single : p))
            : [...prevList, single];
          telemetryStore.setNetCheckCache({
            checkedAt: res.checkedAt,
            proxyPort: res.proxyPort,
            viaProxy: res.viaProxy,
            exitIp: prev?.exitIp ?? null,
            probes: nextProbes,
          });
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : `${siteName} 探测失败`, 'error');
      } finally {
        setProbingSite((cur) => (cur === siteName ? null : cur));
      }
    },
    [api, connSettings.mode, probingSite, sitesLoading, pushToast]
  );

  // Auto-run netcheck once with 120s cross-page cache (zero re-probe storm on tab switches)
  useEffect(() => {
    if (!features.ipCheck || connSettings.mode !== 'managed') return;
    const cache = telemetryStore.getPageCache();
    if (cache.netCheck && Date.now() - cache.netCheckFetchedAt < 120_000) return;
    void handleNetProbe('all');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [features.ipCheck, connSettings.mode]);

  const proxyGroupsList = useMemo(() => {
    const all = Object.values(proxiesMap);
    const mode = (concordConfig?.mode || 'rule').toLowerCase();
    const globalOrder = proxiesMap['GLOBAL']?.all || [];
    const list = all.filter((p) => {
      if (!isProxyGroupType(p.type)) return false;
      if (mode !== 'global' && p.name === 'GLOBAL') return false;
      return Array.isArray(p.all) && p.all.length > 0;
    });
    list.sort((a, b) => {
      const ia = globalOrder.indexOf(a.name);
      const ib = globalOrder.indexOf(b.name);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [proxiesMap, concordConfig?.mode]);

  const leafProxyCount = useMemo(() => {
    return Object.values(proxiesMap).filter(
      (p) => !isProxyGroupType(p.type) && !['DIRECT', 'REJECT', 'PASS', 'REJECT-DROP'].includes(p.name.toUpperCase())
    ).length;
  }, [proxiesMap]);

  const runCoreAction = async (action: 'start' | 'stop' | 'restart') => {
    setBusyAction(action);
    try {
      if (action === 'start') {
        await api.startCore();
        pushToast('Concord 内核已启动', 'success');
      } else if (action === 'stop') {
        await api.stopCore();
        pushToast('Concord 内核已停止', 'info');
      } else {
        await api.restartCore();
        telemetryStore.invalidateProxiesAndRules();
        pushToast('Concord 内核已重启', 'success');
      }
      await refreshCoreState();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '操作失败', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleModeChange = async (mode: string) => {
    try {
      await updateConcordConfig({ mode });
      pushToast(`已切换到 ${mode.toUpperCase()} 模式`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '切换模式失败', 'error');
    }
  };

  const handleToggle = async (
    key: 'allow-lan' | 'ipv6' | 'tcp-concurrent' | 'tun',
    nextVal: boolean
  ) => {
    try {
      if (key === 'tun') {
        await updateConcordConfig({
          tun: { ...(concordConfig?.tun || {}), enable: nextVal },
        });
      } else {
        await updateConcordConfig({ [key]: nextVal });
      }
      pushToast(
        connSettings.mode === 'managed'
          ? '已临时生效（重启后按 YAML 恢复，永久修改请编辑配置扩展）'
          : '运行时配置已更新',
        'success'
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新配置失败', 'error');
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    const ok = await copyToClipboard(text);
    pushToast(ok ? `已复制 ${label}` : '复制失败', ok ? 'success' : 'error');
  };

  const handleRefreshActiveProfile = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!coreStatus?.activeProfileId || coreStatus.activeProfileType !== 'url') {
      setPage('profiles');
      return;
    }
    setRefreshingProfile(true);
    try {
      await api.refreshProfile(coreStatus.activeProfileId);
      telemetryStore.invalidateProxiesAndRules();
      await refreshCoreState();
      pushToast('已刷新当前远程订阅', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '刷新订阅失败', 'error');
    } finally {
      setRefreshingProfile(false);
    }
  };

  const handleFlushFakeIp = async () => {
    try {
      await api.flushFakeIpCache();
      pushToast('Fake-IP 缓存已清空', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '清空缓存失败', 'error');
    }
  };

  const activeMode = (concordConfig?.mode || 'rule').toLowerCase();
  const isRunning =
    connSettings.mode === 'managed' ? Boolean(coreStatus?.running) : concordConnected;
  const tunAvailable =
    connSettings.mode === 'remote' ? true : Boolean(coreStatus?.capabilities?.tunAvailable);

  const availableCatalog = useMemo(
    () =>
      WIDGET_CATALOG.filter((item) => {
        if (item.id === 'tunToggle' && !tunAvailable) return false;
        if (item.id === 'coreConsole' && connSettings.mode === 'remote') return false;
        return true;
      }),
    [tunAvailable, connSettings.mode]
  );

  const getWidgetDisabledReason = useCallback(
    (id: DashboardWidgetId): string | null => {
      if (id === 'trafficAnalytics' && !features.trafficStats) {
        return '设置中已关闭「多维度流量统计」';
      }
      if (id === 'serviceStatus' && !features.ipCheck) {
        return '设置中已关闭「出口 IP 与多站点连通性检测」';
      }
      return null;
    },
    [features.ipCheck, features.trafficStats]
  );

  // Respect Docker capabilities & feature toggles consistently in both view and edit modes
  const visibleCards = useMemo(() => {
    return cards.filter((id) => {
      if (id === 'tunToggle' && !tunAvailable) return false;
      if (id === 'coreConsole' && connSettings.mode === 'remote') return false;
      if (getWidgetDisabledReason(id)) return false;
      return true;
    });
  }, [cards, connSettings.mode, getWidgetDisabledReason, tunAvailable]);

  // Demand-load Concord recentOutput whenever the coreConsole card is present on Dashboard
  const coreConsoleVisible = visibleCards.includes('coreConsole');
  useEffect(() => {
    if (!coreConsoleVisible || connSettings.mode !== 'managed') return;
    return telemetryStore.retainCoreOutput();
  }, [coreConsoleVisible, connSettings.mode]);

  const renderWidgetBody = (id: DashboardWidgetId) => {
    switch (id) {
      case 'heroStatus': {
        const exitIp = netCheck?.exitIp;
        return (
          <div className="fl-group-card h-full p-5 relative overflow-hidden flex items-center justify-between gap-4">
            {/* Soft radial glow matching FlClash App hero card */}
            <div
              className="pointer-events-none absolute -right-12 -top-12 w-56 h-56 rounded-full opacity-15 blur-2xl"
              style={{ backgroundColor: 'var(--md-primary)' }}
            />

            <div className="relative z-10 min-w-0 flex-1 space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-medium text-[var(--md-text-muted)] flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5" />
                  状态
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                    concordConnected
                      ? 'bg-emerald-500 text-white'
                      : isRunning
                        ? 'bg-amber-500 text-white'
                        : 'bg-[var(--md-surface-high)] text-[var(--md-text-muted)]'
                  }`}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-current opacity-90" />
                  {concordConnected ? '运行中' : isRunning ? '启动中' : '已停止'}
                </span>
                {concordVersion?.version && (
                  <span className="text-[11px] text-[var(--md-text-muted)] font-mono">
                    {concordVersion.version}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 min-w-0">
                <div
                  className="w-11 h-11 rounded-full flex items-center justify-center text-sm font-bold shrink-0"
                  style={{
                    backgroundColor: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                  }}
                >
                  {exitIp?.country ? exitIp.country.slice(0, 2) : 'RS'}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() =>
                        exitIp?.ip
                          ? void handleCopyText(exitIp.ip, '出口 IP')
                          : void handleNetProbe('ip')
                      }
                      className="text-xl sm:text-2xl font-bold tracking-tight tabular-nums truncate hover:opacity-80 cursor-pointer text-left"
                      title={
                        exitIp?.ip
                          ? `点击复制出口 IP${exitIp.provider ? `（来源 ${exitIp.provider}）` : ''}`
                          : '点击探测出口 IP'
                      }
                    >
                      {exitIp?.ip || (ipLoading ? '探测中...' : 'Concord Rust')}
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[var(--md-surface-low)] text-[var(--md-text-muted)]">
                      {exitIp?.country
                        ? [exitIp.country, exitIp.city].filter(Boolean).join(' · ')
                        : `端口 :${concordConfig?.['mixed-port'] || 7890}`}
                    </span>
                    {concordConnected && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                        Rust 内核
                      </span>
                    )}
                    {features.ipCheck && connSettings.mode === 'managed' && (
                      <button
                        onClick={() => void handleNetProbe('ip')}
                        disabled={ipLoading}
                        className="text-[10px] text-[var(--md-primary)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                      >
                        <RefreshCw className={`w-2.5 h-2.5 ${ipLoading ? 'animate-spin' : ''}`} />
                        测出口
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-6 pt-1 text-xs">
                <div>
                  <div className="text-[10px] text-[var(--md-text-muted)]">运行时长</div>
                  <div className="font-semibold tabular-nums mt-0.5">
                    {coreStatus?.running ? formatClockUptime(coreStatus.uptimeSeconds) : '--:--:--'}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[10px] text-[var(--md-text-muted)]">组织 / 归属</div>
                  <div className="font-semibold truncate mt-0.5 max-w-[220px]">
                    {exitIp?.isp || coreStatus?.controllerAddress || 'concord-net/concord'}
                  </div>
                </div>
              </div>
            </div>

            {/* Iconic FlClash Circular Power Button */}
            <button
              onClick={() => {
                if (connSettings.mode !== 'managed') {
                  setPage('settings');
                  return;
                }
                void runCoreAction(isRunning ? 'stop' : 'start');
              }}
              disabled={busyAction !== null || (connSettings.mode === 'managed' && coreStatus?.binaryAvailable === false)}
              className="relative z-10 w-20 h-20 sm:w-24 sm:h-24 rounded-full flex items-center justify-center shrink-0 transition-transform active:scale-95 cursor-pointer disabled:opacity-50 shadow-md"
              style={{
                backgroundColor: isRunning ? 'var(--md-primary)' : 'var(--md-surface-high)',
              }}
              title={isRunning ? '点击停止 Concord 内核' : '点击启动 Concord 内核'}
            >
              <span className="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-[var(--md-surface)] flex items-center justify-center shadow-inner">
                <Power
                  className={`w-6 h-6 ${busyAction ? 'animate-pulse' : ''}`}
                  style={{ color: isRunning ? 'var(--md-primary)' : 'var(--md-text-muted)' }}
                />
              </span>
            </button>
          </div>
        );
      }

      case 'uploadSpeed':
        return <UploadSpeedWidget />;

      case 'downloadSpeed':
        return <DownloadSpeedWidget />;

      case 'outboundMode':
        return (
          <div className="fl-group-card h-full px-4 py-3 flex items-center gap-3 flex-wrap sm:flex-nowrap">
            <span className="text-xs font-semibold text-[var(--md-text-muted)] inline-flex items-center gap-1.5 shrink-0 px-1">
              <Globe className="w-4 h-4" />
              出站
            </span>
            <div className="flex-1 grid grid-cols-3 gap-1.5">
              {OUTBOUND_MODES.map((m) => {
                const selected = activeMode === m.id;
                return (
                  <button
                    key={m.id}
                    onClick={() => void handleModeChange(m.id)}
                    disabled={!concordConnected}
                    className="py-2 px-3 rounded-full text-sm font-semibold transition-all cursor-pointer disabled:opacity-50"
                    style={
                      selected
                        ? {
                            backgroundColor: 'var(--md-primary)',
                            color: 'var(--md-on-primary)',
                          }
                        : {
                            backgroundColor: 'var(--md-surface-low)',
                            color: 'var(--md-text-muted)',
                          }
                    }
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        );

      case 'ipv6Toggle': {
        const enabled = Boolean(concordConfig?.ipv6);
        return (
          <button
            onClick={() => void handleToggle('ipv6', !enabled)}
            disabled={!concordConnected}
            className="fl-group-card w-full h-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-60"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
                style={
                  enabled
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : { backgroundColor: 'var(--md-surface-low)', color: 'var(--md-text-muted)' }
                }
              >
                <Network className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold leading-tight">IPv6 双栈</div>
                <div className="text-xs text-[var(--md-text-muted)] mt-0.5">
                  {enabled ? '已开启' : '已关闭'}
                </div>
              </div>
            </div>
            <PillSwitch checked={enabled} disabled={!concordConnected} />
          </button>
        );
      }

      case 'tunToggle': {
        const enabled = Boolean(concordConfig?.tun?.enable);
        return (
          <button
            onClick={() => void handleToggle('tun', !enabled)}
            disabled={!concordConnected}
            className="fl-group-card w-full h-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-60"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
                style={
                  enabled
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : { backgroundColor: 'var(--md-surface-low)', color: 'var(--md-text-muted)' }
                }
              >
                <Shield className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold leading-tight">虚拟网卡</div>
                <div className="text-xs text-[var(--md-text-muted)] mt-0.5">
                  {enabled ? '已开启' : '已关闭'}
                </div>
              </div>
            </div>
            <PillSwitch checked={enabled} disabled={!concordConnected} />
          </button>
        );
      }

      case 'tcpConcurrentToggle': {
        const enabled = Boolean(concordConfig?.['tcp-concurrent']);
        return (
          <button
            onClick={() => void handleToggle('tcp-concurrent', !enabled)}
            disabled={!concordConnected}
            className="fl-group-card w-full h-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer disabled:opacity-60"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
                style={
                  enabled
                    ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                    : { backgroundColor: 'var(--md-surface-low)', color: 'var(--md-text-muted)' }
                }
              >
                <Zap className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold leading-tight">TCP 并发</div>
                <div className="text-xs text-[var(--md-text-muted)] mt-0.5">
                  {enabled ? '已开启' : '已关闭'}
                </div>
              </div>
            </div>
            <PillSwitch checked={enabled} disabled={!concordConnected} />
          </button>
        );
      }

      case 'lanIp': {
        const lanIp = coreStatus?.lanIp || window.location.hostname;
        const mixedPort = concordConfig?.['mixed-port'] || 7890;
        const proxyAddr = `${lanIp}:${mixedPort}`;
        const allowLan = Boolean(concordConfig?.['allow-lan']);
        const dockerEnvSnippet = `HTTP_PROXY=http://${proxyAddr}\nHTTPS_PROXY=http://${proxyAddr}\nNO_PROXY=localhost,127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`;
        return (
          <div className="fl-group-card h-full p-4 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between gap-1 text-xs text-[var(--md-text-muted)]">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Wifi className="w-3.5 h-3.5" />
                内网代理地址
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => void handleCopyText(dockerEnvSnippet, '容器代理环境变量')}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] text-[var(--md-primary)] cursor-pointer"
                  title="一键复制 HTTP_PROXY / HTTPS_PROXY / NO_PROXY 供其他 Docker 容器使用"
                >
                  <Terminal className="w-3 h-3" />
                  容器 ENV
                </button>
                <button
                  onClick={() => void handleCopyText(`http://${proxyAddr}`, '代理地址')}
                  className="p-1 rounded-lg hover:bg-[var(--md-surface-low)] text-[var(--md-text-muted)] cursor-pointer"
                  title={`复制 http://${proxyAddr}`}
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div>
              <div className="text-lg font-bold font-mono tracking-tight truncate">{proxyAddr}</div>
              <div className="text-[11px] text-[var(--md-text-muted)] mt-0.5">
                HTTP / SOCKS5 混合端口
              </div>
            </div>

            {connSettings.mode === 'managed' ? (
              <div className="w-full rounded-2xl bg-[var(--md-surface-low)] px-3 py-2 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold leading-tight flex items-center gap-1.5">
                    <span>局域网共享</span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${
                        allowLan
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {allowLan ? '已开启' : '未开启'}
                    </span>
                  </div>
                  <div className="text-[10px] text-[var(--md-text-muted)] mt-0.5">
                    端口与监听需在 YAML 修改
                  </div>
                </div>
                <button
                  onClick={() => setPage('settings')}
                  className="text-[11px] font-semibold text-[var(--md-primary)] hover:underline shrink-0 cursor-pointer"
                >
                  查看说明
                </button>
              </div>
            ) : (
              <button
                onClick={() => void handleToggle('allow-lan', !allowLan)}
                disabled={!concordConnected}
                className="w-full rounded-2xl bg-[var(--md-surface-low)] px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer disabled:opacity-50"
              >
                <div className="text-left">
                  <div className="text-xs font-semibold leading-tight">局域网代理</div>
                  <div className="text-[11px] text-[var(--md-text-muted)] mt-0.5">
                    {allowLan ? '已开启' : '已关闭'}
                  </div>
                </div>
                <PillSwitch checked={allowLan} disabled={!concordConnected} />
              </button>
            )}
          </div>
        );
      }

      case 'activeProfile':
        return (
          <div
            onClick={() => setPage('profiles')}
            className="fl-group-card h-full p-4 flex flex-col justify-between gap-3 cursor-pointer hover:shadow-sm"
          >
            <div className="flex items-center justify-between text-xs text-[var(--md-text-muted)]">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <FileCode2 className="w-3.5 h-3.5" />
                配置
              </span>
              <div className="flex items-center gap-1">
                {coreStatus?.activeProfileType === 'url' && (
                  <button
                    onClick={(e) => void handleRefreshActiveProfile(e)}
                    disabled={refreshingProfile}
                    className="p-1 rounded-lg hover:bg-[var(--md-surface-low)] cursor-pointer"
                    title="刷新远程订阅"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${refreshingProfile ? 'animate-spin' : ''}`}
                    />
                  </button>
                )}
                <ChevronRight className="w-3.5 h-3.5" />
              </div>
            </div>

            <div className="flex items-end justify-between gap-2">
              <div className="min-w-0">
                <div className="text-base font-semibold truncate">
                  {coreStatus?.activeProfileName || '外部配置'}
                </div>
                <div className="text-[11px] text-[var(--md-text-muted)] mt-0.5">
                  {coreStatus?.activeProfileUpdatedAt
                    ? `更新于 ${formatRelativeTime(coreStatus.activeProfileUpdatedAt)}`
                    : '运行中'}
                </div>
              </div>
              <span className="text-[11px] text-[var(--md-text-muted)] shrink-0">
                {coreStatus?.activeProfileType === 'url' ? '远程' : '本地'}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1 pt-1 text-center">
              <div>
                <div className="text-base font-bold tabular-nums">{proxyGroupsList.length}</div>
                <div className="text-[11px] text-[var(--md-text-muted)]">策略组</div>
              </div>
              <div>
                <div className="text-base font-bold tabular-nums">
                  {leafProxyCount || coreStatus?.activeProfileProxyCount || 0}
                </div>
                <div className="text-[11px] text-[var(--md-text-muted)]">代理</div>
              </div>
              <div>
                <div className="text-base font-bold tabular-nums">
                  {liveRuleCount ?? coreStatus?.activeProfileRuleCount ?? 0}
                </div>
                <div className="text-[11px] text-[var(--md-text-muted)]">规则</div>
              </div>
            </div>
          </div>
        );

      case 'serviceStatus': {
        const probeByName = new Map((netCheck?.probes || []).map((p) => [p.name, p]));
        const displayProbes = DASHBOARD_PROBE_SITES.map((name) => probeByName.get(name)).filter(
          (p): p is NonNullable<typeof p> => Boolean(p)
        );
        return (
          <div className="fl-group-card h-full p-4 flex flex-col justify-between gap-2.5">
            <div className="flex items-center justify-between text-xs text-[var(--md-text-muted)]">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Globe2 className="w-3.5 h-3.5" />
                服务状态
              </span>
              <button
                onClick={() => void handleNetProbe('sites')}
                disabled={sitesLoading || connSettings.mode === 'remote'}
                className="p-1 rounded-lg hover:bg-[var(--md-surface-low)] cursor-pointer disabled:opacity-40"
                title="重新探测全部站点"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${sitesLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="space-y-1.5 flex-1 flex flex-col justify-center">
              {displayProbes.length > 0 ? (
                displayProbes.map((probe) => {
                  const isRowBusy = probingSite === probe.name;
                  const dotClass = probe.ok
                    ? 'bg-emerald-500'
                    : probe.blocked
                      ? 'bg-amber-500'
                      : 'bg-rose-500';
                  const valueClass = probe.ok
                    ? (probe.latencyMs ?? 0) < 500
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : (probe.latencyMs ?? 0) < 1200
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-rose-500'
                    : probe.blocked
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-rose-500';
                  const valueText = isRowBusy
                    ? '测速中...'
                    : probe.ok && probe.latencyMs !== null
                      ? `${probe.latencyMs} ms`
                      : probe.blocked && probe.statusCode
                        ? `HTTP ${probe.statusCode}`
                        : probe.error || '超时';
                  const tooltip = probe.blocked
                    ? `${probe.name} 被拦截或限流 (${probe.error || `HTTP ${probe.statusCode}`}${probe.latencyMs !== null ? ` · ${probe.latencyMs} ms` : ''})，点击重测`
                    : probe.ok
                      ? `${probe.name} 可达 (${probe.latencyMs} ms${probe.statusCode ? ` · HTTP ${probe.statusCode}` : ''})，点击重测`
                      : `${probe.name} 不可达 (${probe.error || '超时'})，点击重测`;
                  return (
                    <button
                      type="button"
                      key={probe.name}
                      onClick={() => void handleSingleSiteProbe(probe.name)}
                      disabled={isRowBusy || sitesLoading || connSettings.mode === 'remote'}
                      title={tooltip}
                      className="w-full rounded-xl bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] px-3 py-1.5 flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer disabled:cursor-wait text-left"
                    >
                      <span className="inline-flex items-center gap-2 font-medium min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} />
                        <span className="truncate">{probe.name}</span>
                      </span>
                      <span className={`font-semibold tabular-nums shrink-0 ${valueClass}`}>
                        {valueText}
                      </span>
                    </button>
                  );
                })
              ) : (
                <button
                  onClick={() => void handleNetProbe('sites')}
                  disabled={sitesLoading || connSettings.mode === 'remote'}
                  className="rounded-xl bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] px-3 py-5 text-xs text-[var(--md-text-muted)] cursor-pointer"
                >
                  {sitesLoading ? '正在探测站点状态...' : '点击探测 Google / GitHub / OpenAI'}
                </button>
              )}
            </div>
          </div>
        );
      }

      case 'memoryInfo':
        return <MemoryInfoWidget serverMemoryBytes={coreStatus?.serverMemoryBytes || 0} />;

      case 'liveConnections':
        return <LiveConnectionsWidget closedEnabled={features.closedConnections} onOpenAll={setPage} />;

      case 'proxyGroups':
        return (
          <div className="fl-group-card h-full p-4 flex flex-col gap-3">
            <div className="flex items-center justify-between text-xs text-[var(--md-text-muted)]">
              <span className="inline-flex items-center gap-2 font-medium text-[var(--md-text)]">
                <Layers className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                策略组
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[var(--md-surface-low)] text-[var(--md-text-muted)] tabular-nums">
                  {proxyGroupsList.length}
                </span>
              </span>
              <button
                onClick={() => setPage('proxies')}
                className="inline-flex items-center gap-0.5 hover:text-[var(--md-primary)] cursor-pointer"
              >
                管理
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {proxyGroupsList.length === 0 ? (
              <div className="flex-1 rounded-2xl bg-[var(--md-surface-low)] p-6 text-center text-xs text-[var(--md-text-muted)]">
                连接 Concord 后将显示策略组概览
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {proxyGroupsList.slice(0, 6).map((g) => (
                  <button
                    key={g.name}
                    onClick={() => {
                      telemetryStore.setPendingProxyGroupFocus(g.name);
                      setPage('proxies');
                    }}
                    className="rounded-2xl bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] px-3 py-2.5 flex items-center gap-2.5 text-left transition-colors cursor-pointer min-w-0"
                  >
                    <span className="w-8 h-8 rounded-xl bg-[var(--md-surface)] flex items-center justify-center text-xs font-semibold text-[var(--md-text-muted)] shrink-0">
                      {extractGroupGlyph(g.name)}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{g.name}</div>
                      <div className="text-[11px] text-[var(--md-text-muted)] truncate mt-0.5">
                        {g.now || '—'}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        );

      case 'trafficAnalytics':
        return <TrafficStatsCard />;

      case 'fakeIpFlush':
        return (
          <div className="fl-group-card h-full p-4 flex flex-col justify-between gap-2.5">
            <div className="text-xs font-medium text-[var(--md-text-muted)] inline-flex items-center gap-1.5">
              <Trash2 className="w-3.5 h-3.5" />
              运维快捷操作
            </div>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => void handleFlushFakeIp()}
                disabled={!concordConnected}
                className="w-full py-2 px-3 rounded-xl bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] text-xs font-semibold text-left flex items-center justify-between cursor-pointer disabled:opacity-50"
              >
                <span>清空 Fake-IP 缓存</span>
                <Trash2 className="w-3.5 h-3.5 text-[var(--md-primary)]" />
              </button>
              {connSettings.mode === 'managed' && (
                <button
                  onClick={() => void runCoreAction('restart')}
                  disabled={busyAction !== null}
                  className="w-full py-2 px-3 rounded-xl bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] text-xs font-semibold text-left flex items-center justify-between cursor-pointer disabled:opacity-50"
                >
                  <span>重启 Concord 内核</span>
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[var(--md-primary)] ${busyAction === 'restart' ? 'animate-spin' : ''}`}
                  />
                </button>
              )}
            </div>
          </div>
        );

      case 'coreConsole':
        return (
          <div className="fl-group-card p-5">
            <div className="flex items-center justify-between mb-2.5">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[var(--md-primary)]" />
                内核启动输出
              </h2>
              <span className="text-xs text-[var(--md-text-muted)]">
                最近 {coreStatus?.recentOutput.length || 0} 行
              </span>
            </div>
            <pre className="text-[11px] font-mono bg-[var(--md-surface-low)] rounded-2xl p-3.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-all text-[var(--md-text-muted)]">
              {coreStatus?.recentOutput.length
                ? coreStatus.recentOutput.slice(-20).join('\n')
                : '暂无内核控制台输出'}
            </pre>
          </div>
        );
    }
  };

  return (
    <div className="space-y-4">
      {/* Compact Top Action Strip */}
      <div className={`flex items-center gap-3 flex-wrap ${editMode ? 'justify-between' : 'justify-end'}`}>
        {editMode && (
          <span className="text-xs font-medium text-[var(--md-primary)]">
            编辑模式：拖拽卡片可调整顺序，点右上角 ✕ 可移除
          </span>
        )}

        <div className="flex items-center gap-1.5">
          {editMode ? (
            <>
              <button
                onClick={() => setShowPicker(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer shadow-2xs"
                style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                <Plus className="w-3.5 h-3.5" />
                添加卡片
              </button>
              <button
                onClick={resetLayout}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] cursor-pointer shadow-2xs"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                恢复默认
              </button>
              <button
                onClick={() => setEditMode(false)}
                className="w-8 h-8 rounded-full bg-emerald-500 hover:bg-emerald-600 text-white flex items-center justify-center shadow-sm cursor-pointer"
                title="完成编辑"
              >
                <Check className="w-4 h-4 stroke-[2.5]" />
              </button>
            </>
          ) : (
            <>
              <button
                onClick={() => setShowPicker(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer shadow-2xs"
                title="增减仪表盘功能卡片"
              >
                <Plus className="w-3.5 h-3.5" />
                卡片
              </button>
              <button
                onClick={() => setEditMode(true)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface)] hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer shadow-2xs"
                title="编辑仪表盘布局"
              >
                <Pencil className="w-3.5 h-3.5" />
                布局
              </button>
            </>
          )}
        </div>
      </div>

      {coreStatus && !coreStatus.binaryAvailable && connSettings.mode === 'managed' && (
        <div className="text-xs rounded-2xl px-4 py-3 bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
          当前环境未检测到 <code className="font-mono">{coreStatus.binaryPath}</code>。Docker 镜像默认内置 Concord 内核，也可以在「设置」中切换到远程控制器模式。
        </div>
      )}

      {/* Customizable 12-Column FlClash Bento Grid */}
      {visibleCards.length === 0 ? (
        <div className="fl-group-card p-10 text-center space-y-3">
          <p className="text-sm text-[var(--md-text-muted)]">当前仪表盘没有卡片</p>
          <button
            onClick={() => setShowPicker(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            <Plus className="w-3.5 h-3.5" />
            添加功能卡片
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-12 gap-3.5">
          {visibleCards.map((id, idx) => {
            const meta = WIDGET_MAP[id];
            if (!meta) return null;
            return (
              <div
                key={id}
                draggable={editMode}
                onDragStart={() => editMode && setDraggedId(id)}
                onDragOver={(e) => {
                  if (editMode) e.preventDefault();
                }}
                onDrop={() => {
                  if (editMode && draggedId) {
                    reorderByDrop(draggedId, id);
                    setDraggedId(null);
                  }
                }}
                onDragEnd={() => setDraggedId(null)}
                className={`${meta.spanClass} relative transition-all ${
                  editMode
                    ? 'ring-2 ring-dashed ring-[var(--md-primary)]/50 rounded-[24px] cursor-grab active:cursor-grabbing'
                    : ''
                } ${draggedId === id ? 'opacity-50 scale-[0.98]' : ''}`}
              >
                {editMode && (
                  <div className="absolute -top-2.5 right-3 z-20 flex items-center gap-1 bg-[var(--md-surface)] border border-[var(--md-outline-variant)] rounded-full px-1.5 py-0.5 shadow-md">
                    <GripVertical className="w-3 h-3 text-[var(--md-text-muted)]" />
                    <button
                      onClick={() => moveCard(id, -1, visibleCards)}
                      disabled={idx === 0}
                      className="p-1 rounded-full hover:bg-[var(--md-surface-high)] disabled:opacity-30 cursor-pointer"
                      title="向前移动"
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      onClick={() => moveCard(id, 1, visibleCards)}
                      disabled={idx === visibleCards.length - 1}
                      className="p-1 rounded-full hover:bg-[var(--md-surface-high)] disabled:opacity-30 cursor-pointer"
                      title="向后移动"
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                    <button
                      onClick={() => removeCard(id)}
                      className="p-1 rounded-full bg-rose-500/15 text-rose-500 hover:bg-rose-500 hover:text-white cursor-pointer"
                      title="移除该卡片"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}

                <div className={editMode ? 'pointer-events-none select-none opacity-95 h-full' : 'h-full'}>
                  {renderWidgetBody(id)}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Widget Picker Modal (Add / Toggle Any Dashboard Card) */}
      {showPicker && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowPicker(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[82vh] rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-5 shadow-2xl flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold">自定义仪表盘功能卡片</h3>
                <p className="text-xs text-[var(--md-text-muted)] mt-0.5">
                  勾选要显示在仪表盘的卡片，进入编辑模式后可拖拽排序
                </p>
              </div>
              <button
                onClick={() => setShowPicker(false)}
                className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 overflow-y-auto pr-1">
              {availableCatalog.map((item) => {
                const Icon = item.icon;
                const disabledReason = getWidgetDisabledReason(item.id);
                const active = cards.includes(item.id) && !disabledReason;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      if (disabledReason) {
                        pushToast(`${disabledReason}，请先在「设置」中开启`, 'info');
                        setShowPicker(false);
                        setPage('settings');
                        return;
                      }
                      if (cards.includes(item.id)) removeCard(item.id);
                      else addCard(item.id);
                    }}
                    className={`p-3.5 rounded-2xl border text-left flex items-start justify-between gap-3 transition-all cursor-pointer ${
                      disabledReason ? 'opacity-65' : ''
                    }`}
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--md-primary-container)',
                            borderColor: 'var(--md-primary)',
                            color: 'var(--md-on-primary-container)',
                          }
                        : {
                            backgroundColor: 'var(--md-surface-low)',
                            borderColor: 'var(--md-outline-variant)',
                          }
                    }
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="w-8 h-8 rounded-xl bg-[var(--md-surface)] flex items-center justify-center shrink-0 mt-0.5">
                        <Icon className="w-4 h-4 text-[var(--md-primary)]" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold truncate">{item.title}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-black/5 dark:bg-white/10 shrink-0">
                            {item.sizeLabel}
                          </span>
                          {disabledReason && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                              设置中已关闭
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] opacity-80 mt-0.5 line-clamp-2">{item.desc}</p>
                      </div>
                    </div>

                    <span
                      className="w-5 h-5 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                      style={
                        active
                          ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                          : { backgroundColor: 'var(--md-surface-high)' }
                      }
                    >
                      {active ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                    </span>
                  </button>
                );
              })}
            </div>

            {connSettings.mode === 'managed' && !tunAvailable && (
              <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] px-3.5 py-2.5 text-[11px] text-[var(--md-text-muted)] flex items-center justify-between gap-2 flex-wrap">
                <span>
                  当前容器未挂载 <code className="font-mono">/dev/net/tun</code> 或缺少 <code className="font-mono">NET_ADMIN</code>，已自动隐藏虚拟网卡 (TUN) 开关。
                </span>
                <button
                  onClick={() => {
                    setShowPicker(false);
                    setPage('settings');
                  }}
                  className="text-[var(--md-primary)] font-semibold hover:underline cursor-pointer shrink-0"
                >
                  查看 YAML 配置指引
                </button>
              </div>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-[var(--md-outline-variant)]">
              <button
                onClick={resetLayout}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs text-[var(--md-text-muted)] hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                恢复默认卡片
              </button>
              <button
                onClick={() => setShowPicker(false)}
                className="px-5 py-2 rounded-full text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                完成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
