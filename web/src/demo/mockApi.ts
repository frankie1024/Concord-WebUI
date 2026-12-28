import { ApiClient } from '../api/client';
import { telemetryStore } from '../store/telemetryStore';
import type {
  ActiveConnection,
  AppUpdateState,
  AuthStatus,
  BufferedCoreLog,
  ConcordConfig,
  ConcordVersion,
  ConnectionSettings,
  CoreStatus,
  CoreUpdateState,
  DnsQueryResponse,
  NetCheckResponse,
  ProfileMeta,
  ProfileOverride,
  ProfileRuntimeResponse,
  ProxiesResponse,
  ProxyItem,
  ProxyProvidersResponse,
  RuleItem,
  RuleProvidersResponse,
  RulesResponse,
  ServerSettings,
  ValidateResult,
} from '../types';

const DEMO_PROFILE_YAML = `# Concord (FlClash Rust Core) Demo Configuration
mixed-port: 7890
allow-lan: true
bind-address: "*"
ipv6: true
mode: rule
log-level: info
tcp-concurrent: true
external-controller: 127.0.0.1:9090

tun:
  enable: true
  stack: system
  auto-route: true
  auto-detect-interface: true

dns:
  enable: true
  ipv6: true
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  nameserver:
    - https://doh.pub/dns-query
    - https://dns.alidns.com/dns-query

proxies:
  - { name: "🇭🇰 香港 IEPL 01", type: vless, server: hk01.demo.concord.local, port: 443, udp: true }
  - { name: "🇭🇰 香港 BGP 02", type: hysteria2, server: hk02.demo.concord.local, port: 8443, udp: true }
  - { name: "🇯🇵 东京 住宅 01", type: anytls, server: jp01.demo.concord.local, port: 443, udp: true }
  - { name: "🇯🇵 大阪 IPLC 02", type: trojan, server: jp02.demo.concord.local, port: 443, udp: true }
  - { name: "🇸🇬 新加坡 01", type: vless, server: sg01.demo.concord.local, port: 443, udp: true }
  - { name: "🇹🇼 台北 01", type: tuic, server: tw01.demo.concord.local, port: 443, udp: true }
  - { name: "🇺🇸 硅谷 AI 专线", type: vless, server: us01.demo.concord.local, port: 443, udp: true }
  - { name: "🇩🇪 法兰克福 01", type: ss, server: de01.demo.concord.local, port: 8388, udp: true }

proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies: ["♻️ 自动选择", "🇭🇰 香港 IEPL 01", "🇯🇵 东京 住宅 01", "🇸🇬 新加坡 01", "🇹🇼 台北 01", "🇺🇸 硅谷 AI 专线"]
  - name: "🤖 AI 专线"
    type: select
    proxies: ["🇯🇵 东京 住宅 01", "🇺🇸 硅谷 AI 专线", "🇸🇬 新加坡 01", "🇹🇼 台北 01"]
  - name: "🎬 流媒体"
    type: select
    proxies: ["🇭🇰 香港 IEPL 01", "🇯🇵 东京 住宅 01", "🇸🇬 新加坡 01", "🇹🇼 台北 01"]
  - name: "♻️ 自动选择"
    type: url-test
    url: https://www.gstatic.com/generate_204
    interval: 300
    proxies: ["🇭🇰 香港 IEPL 01", "🇭🇰 香港 BGP 02", "🇯🇵 东京 住宅 01", "🇸🇬 新加坡 01"]

rules:
  - DOMAIN-SUFFIX,openai.com,🤖 AI 专线
  - DOMAIN-SUFFIX,anthropic.com,🤖 AI 专线
  - DOMAIN-SUFFIX,claude.ai,🤖 AI 专线
  - DOMAIN-SUFFIX,github.com,🚀 节点选择
  - DOMAIN-SUFFIX,youtube.com,🎬 流媒体
  - GEOIP,CN,🎯 全球直连
  - MATCH,🐟 漏网之鱼
`;

const DEMO_OVERRIDE_SCRIPT = `// Concord Native QuickJS Override (compose pipeline)
function main(config, profileName) {
  config["tcp-concurrent"] = true;
  config["unified-delay"] = true;
  return config;
}
`;

function isoMinutesAgo(mins: number): string {
  return new Date(Date.now() - mins * 60_000).toISOString();
}

function makeNode(name: string, type: string, delay: number, udp = true): ProxyItem {
  return {
    name,
    type,
    udp,
    alive: delay > 0,
    history: [{ time: isoMinutesAgo(1), delay }],
  };
}

function buildInitialProxies(): Record<string, ProxyItem> {
  const leafNodes: [string, string, number][] = [
    ['🇭🇰 香港 IEPL 01', 'VLESS', 26],
    ['🇭🇰 香港 BGP 02', 'Hysteria2', 31],
    ['🇭🇰 香港 专线 03', 'Trojan', 35],
    ['🇯🇵 东京 住宅 01', 'AnyTLS', 48],
    ['🇯🇵 大阪 IPLC 02', 'Trojan', 54],
    ['🇯🇵 东京 边缘 03', 'Hysteria2', 62],
    ['🇸🇬 新加坡 01', 'VLESS', 58],
    ['🇸🇬 新加坡 BGP 02', 'SS', 67],
    ['🇹🇼 台北 01', 'TUIC', 44],
    ['🇹🇼 彰化 原生 02', 'VLESS', 51],
    ['🇺🇸 硅谷 AI 专线', 'VLESS', 138],
    ['🇺🇸 洛杉矶 GIA 02', 'Trojan', 146],
    ['🇩🇪 法兰克福 01', 'SS', 174],
    ['🇬🇧 伦敦 边缘 01', 'Hysteria2', 182],
  ];

  const allLeafNames = leafNodes.map(([n]) => n);
  const map: Record<string, ProxyItem> = {
    DIRECT: { name: 'DIRECT', type: 'Direct', alive: true, history: [] },
    REJECT: { name: 'REJECT', type: 'Reject', alive: true, history: [] },
    '🚀 节点选择': {
      name: '🚀 节点选择',
      type: 'Selector',
      now: '🇭🇰 香港 IEPL 01',
      all: ['♻️ 自动选择', ...allLeafNames],
      alive: true,
      history: [{ time: isoMinutesAgo(1), delay: 26 }],
    },
    '♻️ 自动选择': {
      name: '♻️ 自动选择',
      type: 'URLTest',
      now: '🇭🇰 香港 IEPL 01',
      all: allLeafNames.slice(0, 10),
      alive: true,
      history: [{ time: isoMinutesAgo(1), delay: 26 }],
    },
    '🤖 AI 专线': {
      name: '🤖 AI 专线',
      type: 'Selector',
      now: '🇯🇵 东京 住宅 01',
      all: ['🇯🇵 东京 住宅 01', '🇺🇸 硅谷 AI 专线', '🇸🇬 新加坡 01', '🇹🇼 台北 01', '🇩🇪 法兰克福 01'],
      alive: true,
      history: [{ time: isoMinutesAgo(1), delay: 48 }],
    },
    '🎬 流媒体': {
      name: '🎬 流媒体',
      type: 'Selector',
      now: '🇹🇼 台北 01',
      all: ['🇭🇰 香港 IEPL 01', '🇯🇵 东京 住宅 01', '🇹🇼 台北 01', '🇸🇬 新加坡 01', '🇺🇸 硅谷 AI 专线'],
      alive: true,
      history: [{ time: isoMinutesAgo(1), delay: 44 }],
    },
    '🍎 Apple 服务': {
      name: '🍎 Apple 服务',
      type: 'Selector',
      now: 'DIRECT',
      all: ['DIRECT', '🚀 节点选择', '🇭🇰 香港 IEPL 01', '🇺🇸 硅谷 AI 专线'],
      alive: true,
      history: [],
    },
    '🎯 全球直连': {
      name: '🎯 全球直连',
      type: 'Selector',
      now: 'DIRECT',
      all: ['DIRECT', '🚀 节点选择'],
      alive: true,
      history: [],
    },
    '🐟 漏网之鱼': {
      name: '🐟 漏网之鱼',
      type: 'Selector',
      now: '🚀 节点选择',
      all: ['🚀 节点选择', 'DIRECT', '♻️ 自动选择'],
      alive: true,
      history: [{ time: isoMinutesAgo(1), delay: 26 }],
    },
    GLOBAL: {
      name: 'GLOBAL',
      type: 'Selector',
      now: '🚀 节点选择',
      all: [
        '🚀 节点选择',
        '🤖 AI 专线',
        '🎬 流媒体',
        '♻️ 自动选择',
        '🍎 Apple 服务',
        '🎯 全球直连',
        '🐟 漏网之鱼',
        'DIRECT',
        ...allLeafNames,
      ],
      alive: true,
      history: [],
    },
  };

  for (const [name, type, delay] of leafNodes) {
    map[name] = makeNode(name, type, delay, true);
  }
  return map;
}

function buildInitialConnections(): ActiveConnection[] {
  const rows: {
    id: string;
    host: string;
    ip: string;
    port: string;
    src: string;
    chains: string[];
    rule: string;
    payload: string;
    dl: number;
    ul: number;
    mins: number;
    proc: string;
  }[] = [
    {
      id: 'demo-c1',
      host: 'api.anthropic.com',
      ip: '160.79.104.10',
      port: '443',
      src: '192.168.50.102',
      chains: ['🇯🇵 东京 住宅 01', '🤖 AI 专线'],
      rule: 'RULE-SET',
      payload: 'geosite-ai',
      dl: 18_420_000,
      ul: 2_310_000,
      mins: 18,
      proc: 'Code.exe',
    },
    {
      id: 'demo-c2',
      host: 'github.com',
      ip: '140.82.121.4',
      port: '443',
      src: '192.168.50.102',
      chains: ['🇭🇰 香港 IEPL 01', '🚀 节点选择'],
      rule: 'DOMAIN-SUFFIX',
      payload: 'github.com',
      dl: 42_910_000,
      ul: 6_840_000,
      mins: 34,
      proc: 'git-remote-https',
    },
    {
      id: 'demo-c3',
      host: 'rr3---sn-ogueln7s.googlevideo.com',
      ip: '142.250.196.78',
      port: '443',
      src: '192.168.50.118',
      chains: ['🇹🇼 台北 01', '🎬 流媒体'],
      rule: 'RULE-SET',
      payload: 'geosite-youtube',
      dl: 312_540_000,
      ul: 4_120_000,
      mins: 11,
      proc: 'AppleTV',
    },
    {
      id: 'demo-c4',
      host: 'registry-1.docker.io',
      ip: '54.227.20.253',
      port: '443',
      src: '192.168.50.10',
      chains: ['🇭🇰 香港 IEPL 01', '🚀 节点选择'],
      rule: 'DOMAIN-SUFFIX',
      payload: 'docker.io',
      dl: 128_700_000,
      ul: 1_920_000,
      mins: 6,
      proc: 'dockerd',
    },
    {
      id: 'demo-c5',
      host: 'api.openai.com',
      ip: '104.18.7.192',
      port: '443',
      src: '192.168.50.102',
      chains: ['🇯🇵 东京 住宅 01', '🤖 AI 专线'],
      rule: 'RULE-SET',
      payload: 'geosite-ai',
      dl: 9_650_000,
      ul: 1_480_000,
      mins: 9,
      proc: 'chrome',
    },
    {
      id: 'demo-c6',
      host: 'ghcr.io',
      ip: '140.82.114.34',
      port: '443',
      src: '192.168.50.10',
      chains: ['🇭🇰 香港 IEPL 01', '🚀 节点选择'],
      rule: 'DOMAIN-SUFFIX',
      payload: 'ghcr.io',
      dl: 64_180_000,
      ul: 980_000,
      mins: 15,
      proc: 'dockerd',
    },
    {
      id: 'demo-c7',
      host: 'www.bilibili.com',
      ip: '119.29.29.98',
      port: '443',
      src: '192.168.50.108',
      chains: ['DIRECT', '🎯 全球直连'],
      rule: 'RULE-SET',
      payload: 'geosite-cn',
      dl: 88_400_000,
      ul: 1_240_000,
      mins: 22,
      proc: 'iPhone',
    },
    {
      id: 'demo-c8',
      host: 'gateway.icloud.com',
      ip: '17.248.203.11',
      port: '443',
      src: '192.168.50.108',
      chains: ['DIRECT', '🍎 Apple 服务'],
      rule: 'RULE-SET',
      payload: 'geosite-apple',
      dl: 12_300_000,
      ul: 3_620_000,
      mins: 41,
      proc: 'cloudd',
    },
    {
      id: 'demo-c9',
      host: 'generativelanguage.googleapis.com',
      ip: '142.250.207.10',
      port: '443',
      src: '192.168.50.102',
      chains: ['🇯🇵 东京 住宅 01', '🤖 AI 专线'],
      rule: 'RULE-SET',
      payload: 'geosite-ai',
      dl: 15_840_000,
      ul: 2_050_000,
      mins: 5,
      proc: 'antigravity',
    },
    {
      id: 'demo-c10',
      host: 'store.steampowered.com',
      ip: '23.214.172.81',
      port: '443',
      src: '192.168.50.102',
      chains: ['🇭🇰 香港 IEPL 01', '🚀 节点选择'],
      rule: 'DOMAIN-SUFFIX',
      payload: 'steampowered.com',
      dl: 53_200_000,
      ul: 890_000,
      mins: 27,
      proc: 'steamwebhelper',
    },
  ];

  return rows.map((r) => ({
    id: r.id,
    metadata: {
      network: 'tcp',
      type: 'Mixed',
      sourceIP: r.src,
      destinationIP: r.ip,
      sourcePort: String(42000 + Math.floor(Math.random() * 18000)),
      destinationPort: r.port,
      host: r.host,
      dnsMode: 'fake-ip',
      process: r.proc,
    },
    upload: r.ul,
    download: r.dl,
    start: isoMinutesAgo(r.mins),
    chains: r.chains,
    rule: r.rule,
    rulePayload: r.payload,
  }));
}

let cachedDemoRules: RuleItem[] | null = null;
function getDemoRules(): RuleItem[] {
  if (cachedDemoRules) return cachedDemoRules;
  const featured: RuleItem[] = [
    { type: 'DOMAIN-SUFFIX', payload: 'openai.com', proxy: '🤖 AI 专线' },
    { type: 'DOMAIN-SUFFIX', payload: 'anthropic.com', proxy: '🤖 AI 专线' },
    { type: 'DOMAIN-SUFFIX', payload: 'claude.ai', proxy: '🤖 AI 专线' },
    { type: 'DOMAIN-SUFFIX', payload: 'chatgpt.com', proxy: '🤖 AI 专线' },
    { type: 'DOMAIN-SUFFIX', payload: 'generativelanguage.googleapis.com', proxy: '🤖 AI 专线' },
    { type: 'DOMAIN-SUFFIX', payload: 'github.com', proxy: '🚀 节点选择' },
    { type: 'DOMAIN-SUFFIX', payload: 'ghcr.io', proxy: '🚀 节点选择' },
    { type: 'DOMAIN-SUFFIX', payload: 'docker.io', proxy: '🚀 节点选择' },
    { type: 'DOMAIN-SUFFIX', payload: 'youtube.com', proxy: '🎬 流媒体' },
    { type: 'DOMAIN-SUFFIX', payload: 'netflix.com', proxy: '🎬 流媒体' },
    { type: 'DOMAIN-SUFFIX', payload: 'icloud.com', proxy: '🍎 Apple 服务' },
    { type: 'DOMAIN-SUFFIX', payload: 'apple.com', proxy: '🍎 Apple 服务' },
    { type: 'IP-CIDR', payload: '192.168.0.0/16', proxy: 'DIRECT' },
    { type: 'IP-CIDR', payload: '10.0.0.0/8', proxy: 'DIRECT' },
    { type: 'RULE-SET', payload: 'geosite-ai', proxy: '🤖 AI 专线', size: 184 },
    { type: 'RULE-SET', payload: 'geosite-youtube', proxy: '🎬 流媒体', size: 312 },
    { type: 'RULE-SET', payload: 'geosite-apple', proxy: '🍎 Apple 服务', size: 426 },
    { type: 'RULE-SET', payload: 'geosite-cn', proxy: '🎯 全球直连', size: 38420 },
    { type: 'RULE-SET', payload: 'geosite-geolocation-!cn', proxy: '🚀 节点选择', size: 12950 },
    { type: 'GEOIP', payload: 'CN', proxy: '🎯 全球直连' },
  ];

  // Expand to 52,480 entries to showcase smooth virtual scrolling for 50k+ rules!
  const total = 52_480;
  const out = new Array<RuleItem>(total);
  for (let i = 0; i < featured.length; i++) out[i] = featured[i];
  const samplePools: [string, string, string][] = [
    ['DOMAIN-SUFFIX', 'cdn-cn.example', '🎯 全球直连'],
    ['DOMAIN-SUFFIX', 'svc-global.example', '🚀 节点选择'],
    ['DOMAIN-SUFFIX', 'media-edge.example', '🎬 流媒体'],
    ['DOMAIN-KEYWORD', 'telemetry-block', 'REJECT'],
    ['IP-CIDR', '172.16.0.0/12', 'DIRECT'],
  ];
  for (let i = featured.length; i < total - 1; i++) {
    const [type, prefix, proxy] = samplePools[i % samplePools.length];
    out[i] = {
      type,
      payload: type === 'IP-CIDR' ? `10.${(i >> 8) & 255}.${i & 255}.0/24` : `${prefix}-${i}.net`,
      proxy,
    };
  }
  out[total - 1] = { type: 'MATCH', payload: '', proxy: '🐟 漏网之鱼' };
  cachedDemoRules = out;
  return out;
}

export class DemoApiClient extends ApiClient {
  private running = true;
  private startedAtMs = Date.now() - 418_320_000;
  private proxiesMap: Record<string, ProxyItem> = buildInitialProxies();
  private connections: ActiveConnection[] = buildInitialConnections();
  private downloadTotal = 2_482_190_000;
  private uploadTotal = 318_640_000;

  private concordConfig: ConcordConfig = {
    'mixed-port': 7890,
    'allow-lan': true,
    'bind-address': '*',
    mode: 'rule',
    'log-level': 'info',
    ipv6: true,
    'tcp-concurrent': true,
    tun: {
      enable: true,
      stack: 'system',
      device: 'utun-concord',
    },
  };

  private serverSettings: ServerSettings = {
    autoUpdateRuleProviders: true,
    autoUpdateRuleProvidersIntervalHours: 24,
    lastRuleProvidersUpdateAt: isoMinutesAgo(95),
    autoUpdateCore: true,
    autoUpdateCoreIntervalHours: 12,
    lastCoreCheckAt: isoMinutesAgo(40),
    lastCoreUpdateAt: isoMinutesAgo(2400),
    autoUpdateApp: false,
    autoUpdateAppIntervalHours: 24,
    lastAppCheckAt: isoMinutesAgo(40),
    lastAppUpdateAt: null,
    coreUpdateUseProxy: true,
    githubProxyUrl: '',
  };

  private profiles: ProfileMeta[] = [
    {
      id: 'demo-prof-1',
      name: 'Homelab 旗舰订阅',
      type: 'url',
      url: 'https://sub.example.com/api/v1/client/subscribe?token=concord_demo_preview_2026',
      active: true,
      updatedAt: isoMinutesAgo(42),
      size: 68_420,
      proxyCount: 14,
      ruleCount: 52_480,
      proxyGroups: ['🚀 节点选择', '🤖 AI 专线', '🎬 流媒体', '♻️ 自动选择', '🍎 Apple 服务', '🎯 全球直连', '🐟 漏网之鱼'],
      subscriptionInfo: {
        upload: 28 * 1024 ** 3,
        download: 114 * 1024 ** 3,
        total: 500 * 1024 ** 3,
        expire: Math.floor(Date.now() / 1000) + 86400 * 128,
      },
      autoUpdate: true,
      autoUpdateDurationMinutes: 720,
      override: {
        enable: true,
        ruleMode: 'prepend',
        rules: [
          { id: 'r1', rule: 'DOMAIN-SUFFIX,claude.ai,🤖 AI 专线', enabled: true },
          { id: 'r2', rule: 'DOMAIN-SUFFIX,nas.internal,DIRECT', enabled: true },
        ],
        yamlOverride: 'dns:\n  enhanced-mode: fake-ip\n',
        scriptEnabled: true,
        script: DEMO_OVERRIDE_SCRIPT,
      },
      lastRefreshStatus: 'ok',
      lastRefreshAt: isoMinutesAgo(42),
    },
    {
      id: 'demo-prof-2',
      name: 'VPS 自建落地配置',
      type: 'file',
      active: false,
      updatedAt: isoMinutesAgo(1560),
      size: 14_280,
      proxyCount: 4,
      ruleCount: 1280,
      proxyGroups: ['🚀 节点选择', '🎯 全球直连'],
      autoUpdate: false,
    },
  ];

  private profileContents = new Map<string, string>([
    ['demo-prof-1', DEMO_PROFILE_YAML],
    ['demo-prof-2', DEMO_PROFILE_YAML],
  ]);

  constructor(settings: ConnectionSettings) {
    super(settings);
  }

  // Expose live tick helper for demo telemetry loop
  public stepTelemetry(): { up: number; down: number; mem: number; snap: { downloadTotal: number; uploadTotal: number; connections: ActiveConnection[] } } {
    if (!this.running) {
      return {
        up: 0,
        down: 0,
        mem: 0,
        snap: { downloadTotal: this.downloadTotal, uploadTotal: this.uploadTotal, connections: [] },
      };
    }
    const t = Date.now() / 1000;
    const down = Math.round(1_850_000 + Math.sin(t * 0.55) * 980_000 + Math.cos(t * 1.3) * 420_000 + Math.random() * 260_000);
    const up = Math.round(240_000 + Math.sin(t * 0.4 + 1.2) * 120_000 + Math.random() * 85_000);
    this.downloadTotal += down;
    this.uploadTotal += up;

    if (this.connections.length > 0) {
      const idx = Math.floor(Math.random() * Math.min(5, this.connections.length));
      this.connections = this.connections.map((c, i) =>
        i === idx ? { ...c, download: c.download + down, upload: c.upload + up } : c
      );
    }

    const mem = Math.round(18.6 * 1024 * 1024 + Math.sin(t * 0.2) * 420_000);
    return {
      up,
      down,
      mem,
      snap: {
        downloadTotal: this.downloadTotal,
        uploadTotal: this.uploadTotal,
        connections: this.connections,
      },
    };
  }

  override async getAuthStatus(): Promise<AuthStatus> {
    return {
      authRequired: false,
      authenticated: true,
      envTokenEnabled: false,
      webAuthEnabled: false,
    };
  }

  override async checkHealth(): Promise<{ ok: boolean; service: string; version: string }> {
    return { ok: true, service: 'concord-webui', version: '0.1.8-demo' };
  }

  override async getSystemStatus(includeOutput = false): Promise<CoreStatus> {
    const active = this.profiles.find((p) => p.active);
    return {
      managed: true,
      binaryAvailable: true,
      binaryPath: '/usr/local/bin/concord',
      binarySource: 'bundled',
      version: 'concord 0.1.9-musl (Rust)',
      releaseTag: 'v0.1.9',
      releasePublishedAt: isoMinutesAgo(2400),
      bundledReleaseTag: 'v0.1.9',
      running: this.running,
      pid: this.running ? 42 : null,
      startedAt: new Date(this.startedAtMs).toISOString(),
      uptimeSeconds: this.running ? Math.floor((Date.now() - this.startedAtMs) / 1000) : 0,
      controllerAddress: '127.0.0.1:9090',
      hasSecret: false,
      lastExitCode: null,
      lastError: null,
      recentOutput: includeOutput
        ? [
            '[INFO] Concord Rust proxy core v0.1.9 (linux-musl) started',
            '[INFO] cgroup detected: 4 CPU / unlimited RAM — high-throughput jemalloc profile active',
            '[INFO] compose pipeline compiled 2 rules + YAML + QuickJS override in 1.8ms',
            '[INFO] Mixed inbound listening on [::]:7890 | TUN device utun-concord ready',
          ]
        : [],
      platform: 'linux',
      arch: 'arm64',
      activeProfileId: active?.id ?? null,
      activeProfileName: active?.name ?? null,
      activeProfileType: active?.type ?? null,
      activeProfileUpdatedAt: active?.updatedAt ?? null,
      activeProfileProxyCount: active?.proxyCount ?? 14,
      activeProfileRuleCount: active?.ruleCount ?? 52_480,
      lanIp: '192.168.50.10',
      serverMemoryBytes: 9_960_000,
      authRequired: false,
      appVersion: '0.1.8',
      capabilities: {
        inDocker: true,
        hasTunDevice: true,
        hasNetAdmin: true,
        tunAvailable: true,
        managedController: '127.0.0.1:9090',
        hasEnvSecret: false,
      },
      coreUpdateAvailable: false,
      latestCoreTag: 'v0.1.9',
      coreUpdatePhase: 'idle',
      appUpdateAvailable: false,
      latestAppTag: 'v0.1.8',
      appUpdatePhase: 'idle',
    };
  }

  override async startCore(): Promise<CoreStatus> {
    this.running = true;
    this.startedAtMs = Date.now();
    return this.getSystemStatus(false);
  }

  override async stopCore(): Promise<CoreStatus> {
    this.running = false;
    return this.getSystemStatus(false);
  }

  override async restartCore(): Promise<CoreStatus> {
    this.running = true;
    this.startedAtMs = Date.now();
    return this.getSystemStatus(false);
  }

  override async getRecentCoreLogs(): Promise<{ logs: BufferedCoreLog[] }> {
    return {
      logs: [
        { id: 1, time: isoMinutesAgo(6), type: 'info', source: 'manager', payload: 'Go control plane v0.1.8 ready (~9.5 MiB RSS) on :5080' },
        { id: 2, time: isoMinutesAgo(5), type: 'info', source: 'concord', payload: 'concord -t pre-flight validation passed (52,480 rules compiled)' },
        { id: 3, time: isoMinutesAgo(4), type: 'info', source: 'concord', payload: '[TCP] 192.168.50.102 -> api.anthropic.com:443 match RULE-SET(geosite-ai) using 🇯🇵 东京 住宅 01' },
        { id: 4, time: isoMinutesAgo(2), type: 'info', source: 'concord', payload: '[TCP] 192.168.50.118 -> googlevideo.com:443 match RULE-SET(geosite-youtube) using 🇹🇼 台北 01' },
        { id: 5, time: isoMinutesAgo(1), type: 'info', source: 'concord', payload: '[TCP] 192.168.50.10 -> registry-1.docker.io:443 match DOMAIN-SUFFIX(docker.io) using 🇭🇰 香港 IEPL 01' },
      ],
    };
  }

  override async validateYaml(content: string): Promise<ValidateResult> {
    const ok = content.trim().length > 0 && !content.includes('\t');
    return {
      valid: ok,
      engine: 'concord',
      output: ok ? 'concord -t: configuration syntax & compose pipeline OK' : 'YAML syntax error: tab indentation is not allowed',
      warnings: [],
    };
  }

  override async getCoreUpdateStatus(): Promise<CoreUpdateState> {
    return {
      phase: 'idle',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      message: '当前已是最新 Concord Rust 内核 (Demo)',
      error: null,
      targetTag: null,
      startedAt: null,
      finishedAt: null,
      currentVersion: 'concord 0.1.9-musl (Rust)',
      currentReleaseTag: 'v0.1.9',
      currentPublishedAt: isoMinutesAgo(2400),
      binarySource: 'bundled',
      bundledReleaseTag: 'v0.1.9',
      hasBackup: false,
      backupReleaseTag: null,
      latestRelease: {
        tag: 'v0.1.9',
        name: 'Concord v0.1.9',
        publishedAt: isoMinutesAgo(2400),
        htmlUrl: 'https://github.com/concord-net/concord/releases',
        body: 'Upstream Concord Rust core release',
        prerelease: false,
        assetName: 'concord-aarch64-unknown-linux-musl.tar.gz',
        assetSize: 12_400_000,
        downloadUrl: null,
        assetDigest: null,
        sha256SumsUrl: null,
      },
      availableReleases: [],
      updateAvailable: false,
      lastCheckedAt: isoMinutesAgo(40),
      supported: true,
      targetAssetSuffix: 'aarch64-unknown-linux-musl.tar.gz',
    };
  }

  override async checkCoreUpdate(): Promise<CoreUpdateState> {
    return this.getCoreUpdateStatus();
  }

  override async getAppUpdateStatus(): Promise<AppUpdateState> {
    return {
      phase: 'idle',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      message: '当前已是最新 Concord WebUI (Demo)',
      error: null,
      targetTag: null,
      startedAt: null,
      finishedAt: null,
      currentVersion: '0.1.8',
      currentReleaseTag: 'v0.1.8',
      currentPublishedAt: isoMinutesAgo(1800),
      appSource: 'bundled',
      bundledVersion: '0.1.8',
      hasBackup: false,
      backupReleaseTag: null,
      latestRelease: {
        tag: 'v0.1.8',
        name: 'v0.1.8',
        publishedAt: isoMinutesAgo(1800),
        htmlUrl: 'https://github.com/frankie1024/Concord-WebUI/releases/latest',
        body: 'Demo mode preview build',
        prerelease: false,
        assetName: 'concord-webui-linux-arm64.tar.gz',
        assetSize: 4_800_000,
        downloadUrl: null,
        assetDigest: null,
        sha256SumsUrl: null,
      },
      availableReleases: [],
      updateAvailable: false,
      lastCheckedAt: isoMinutesAgo(40),
      supported: true,
      disabled: false,
      targetAssetName: 'concord-webui-linux-arm64.tar.gz',
    };
  }

  override async checkAppUpdate(): Promise<AppUpdateState> {
    return this.getAppUpdateStatus();
  }

  override async listProfiles(): Promise<{ profiles: ProfileMeta[] }> {
    return { profiles: this.profiles.map((p) => ({ ...p })) };
  }

  override async getProfileContent(id: string): Promise<{ id: string; content: string }> {
    return { id, content: this.profileContents.get(id) || DEMO_PROFILE_YAML };
  }

  override async getProfileRuntime(id: string): Promise<ProfileRuntimeResponse> {
    const p = this.profiles.find((x) => x.id === id) ?? this.profiles[0];
    if (!p) {
      throw new Error('当前没有可用的演示配置');
    }
    return {
      id: p.id,
      name: p.name,
      active: p.active,
      hasOverride: Boolean(p.override?.enable),
      content: this.profileContents.get(p.id) || DEMO_PROFILE_YAML,
      validation: { valid: true, engine: 'concord', output: 'concord -t OK', warnings: [] },
    };
  }

  override async previewProfileOverride(id: string, override: ProfileOverride): Promise<ProfileRuntimeResponse> {
    const p = this.profiles.find((x) => x.id === id) ?? this.profiles[0];
    if (!p) {
      throw new Error('当前没有可用的演示配置');
    }
    const extraRules = (override.rules || [])
      .filter((r) => r.enabled && r.rule.trim())
      .map((r) => `  - ${r.rule.trim()}`)
      .join('\n');
    return {
      id: p.id,
      name: p.name,
      active: p.active,
      hasOverride: override.enable,
      content: `${this.profileContents.get(p.id) || DEMO_PROFILE_YAML}\n# --- Previewed Override (${override.ruleMode}) ---\n${extraRules}\n`,
      validation: { valid: true, engine: 'concord', output: 'concord -t preview OK', warnings: [] },
    };
  }

  override async importProfileUrl(
    url: string,
    name?: string,
    activate = false,
    options?: { autoUpdate?: boolean; autoUpdateDurationMinutes?: number }
  ): Promise<{ profile: ProfileMeta }> {
    const id = `demo-prof-${Date.now()}`;
    const prof: ProfileMeta = {
      id,
      name: name?.trim() || '新建演示订阅',
      type: 'url',
      url,
      active: activate,
      updatedAt: new Date().toISOString(),
      size: 24_500,
      proxyCount: 14,
      ruleCount: 52_480,
      autoUpdate: options?.autoUpdate ?? false,
      autoUpdateDurationMinutes: options?.autoUpdateDurationMinutes ?? 1440,
      lastRefreshStatus: 'ok',
      lastRefreshAt: new Date().toISOString(),
    };
    if (activate) this.profiles = this.profiles.map((p) => ({ ...p, active: false }));
    this.profiles = [prof, ...this.profiles];
    this.profileContents.set(id, DEMO_PROFILE_YAML);
    return { profile: prof };
  }

  override async createProfile(name: string, content: string, activate = false): Promise<{ profile: ProfileMeta }> {
    const id = `demo-prof-${Date.now()}`;
    const prof: ProfileMeta = {
      id,
      name: name.trim() || '本地 YAML 配置',
      type: 'file',
      active: activate,
      updatedAt: new Date().toISOString(),
      size: content.length,
      proxyCount: 8,
      ruleCount: 120,
    };
    if (activate) this.profiles = this.profiles.map((p) => ({ ...p, active: false }));
    this.profiles = [prof, ...this.profiles];
    this.profileContents.set(id, content);
    return { profile: prof };
  }

  override async updateProfile(
    id: string,
    patch: {
      name?: string;
      url?: string;
      content?: string;
      autoUpdate?: boolean;
      autoUpdateDurationMinutes?: number;
      override?: ProfileOverride;
    }
  ): Promise<{ profile: ProfileMeta }> {
    if (patch.content !== undefined) this.profileContents.set(id, patch.content);
    let updated: ProfileMeta | undefined;
    this.profiles = this.profiles.map((p) => {
      if (p.id !== id) return p;
      updated = {
        ...p,
        name: patch.name ?? p.name,
        url: patch.url ?? p.url,
        autoUpdate: patch.autoUpdate ?? p.autoUpdate,
        autoUpdateDurationMinutes: patch.autoUpdateDurationMinutes ?? p.autoUpdateDurationMinutes,
        override: patch.override ?? p.override,
        updatedAt: new Date().toISOString(),
      };
      return updated;
    });
    if (!updated) {
      throw new Error('未找到对应的演示配置');
    }
    return { profile: updated };
  }

  override async refreshProfile(id: string): Promise<{ profile: ProfileMeta }> {
    let target: ProfileMeta | undefined;
    this.profiles = this.profiles.map((p) => {
      if (p.id !== id) return p;
      target = { ...p, updatedAt: new Date().toISOString(), lastRefreshStatus: 'ok', lastRefreshAt: new Date().toISOString() };
      return target;
    });
    if (!target) {
      throw new Error('未找到对应的演示配置');
    }
    return { profile: target };
  }

  override async activateProfile(id: string): Promise<{ profile: ProfileMeta; core: CoreStatus }> {
    let target: ProfileMeta | undefined;
    this.profiles = this.profiles.map((p) => {
      const next = { ...p, active: p.id === id };
      if (next.active) target = next;
      return next;
    });
    if (!target) {
      throw new Error('未找到对应的演示配置');
    }
    return { profile: target, core: await this.getSystemStatus(false) };
  }

  override async deleteProfile(id: string): Promise<{ ok: boolean }> {
    if (this.profiles.length <= 1) {
      throw new Error('演示模式至少保留一个配置');
    }
    this.profiles = this.profiles.filter((p) => p.id !== id);
    if (!this.profiles.some((p) => p.active) && this.profiles[0]) {
      this.profiles[0] = { ...this.profiles[0], active: true };
    }
    return { ok: true };
  }

  override async getServerSettings(): Promise<ServerSettings> {
    return { ...this.serverSettings };
  }

  override async updateServerSettings(patch: Partial<ServerSettings>): Promise<ServerSettings> {
    this.serverSettings = { ...this.serverSettings, ...patch };
    return { ...this.serverSettings };
  }

  override async runNetCheck(): Promise<NetCheckResponse> {
    return {
      checkedAt: new Date().toISOString(),
      proxyPort: 7890,
      viaProxy: true,
      exitIp: {
        ip: '104.28.214.88',
        country: 'Japan',
        region: 'Tokyo',
        city: 'Tokyo',
        isp: 'Cloudflare / NTT',
        asn: 'AS13335',
        provider: 'ip.sb',
        viaProxy: true,
      },
      probes: [
        { name: 'Google', host: 'www.google.com', ok: true, statusCode: 204, latencyMs: 38 },
        { name: 'GitHub', host: 'github.com', ok: true, statusCode: 200, latencyMs: 52 },
        { name: 'OpenAI', host: 'api.openai.com', ok: true, statusCode: 200, latencyMs: 68 },
        { name: 'YouTube', host: 'www.youtube.com', ok: true, statusCode: 200, latencyMs: 44 },
        { name: 'Cloudflare', host: '1.1.1.1', ok: true, statusCode: 200, latencyMs: 24 },
      ],
    };
  }

  override async getVersion(): Promise<ConcordVersion> {
    return { version: '0.1.9-musl', meta: true, premium: true };
  }

  override async getConfigs(): Promise<ConcordConfig> {
    return { ...this.concordConfig, tun: { ...this.concordConfig.tun } };
  }

  override async patchConfigs(patch: Partial<ConcordConfig>): Promise<void> {
    this.concordConfig = {
      ...this.concordConfig,
      ...patch,
      tun: patch.tun ? { ...this.concordConfig.tun, ...patch.tun } : this.concordConfig.tun,
    };
  }

  override async getProxies(): Promise<ProxiesResponse> {
    return { proxies: { ...this.proxiesMap } };
  }

  override async selectProxy(groupName: string, proxyName: string): Promise<void> {
    const group = this.proxiesMap[groupName];
    if (group) {
      this.proxiesMap = {
        ...this.proxiesMap,
        [groupName]: { ...group, now: proxyName },
      };
    }
  }

  override async testProxyDelay(proxyName: string): Promise<{ delay: number }> {
    const existing = this.proxiesMap[proxyName]?.history?.[0]?.delay || 45;
    const delay = Math.max(16, existing + Math.round((Math.random() - 0.5) * 14));
    const item = this.proxiesMap[proxyName];
    if (item) {
      this.proxiesMap = {
        ...this.proxiesMap,
        [proxyName]: {
          ...item,
          alive: true,
          history: [{ time: new Date().toISOString(), delay }],
        },
      };
    }
    return { delay };
  }

  override async testGroupDelay(groupName: string): Promise<Record<string, number>> {
    const group = this.proxiesMap[groupName];
    const results: Record<string, number> = {};
    if (!group?.all) return results;
    const leafNames = group.all.filter((name) => {
      const node = this.proxiesMap[name];
      return Boolean(node && !['Direct', 'Reject', 'Selector', 'URLTest'].includes(node.type));
    });
    const delays = await Promise.all(leafNames.map((name) => this.testProxyDelay(name)));
    leafNames.forEach((name, idx) => {
      results[name] = delays[idx].delay;
    });
    return results;
  }

  override async getProxyProviders(): Promise<ProxyProvidersResponse> {
    return { providers: {} };
  }

  override async getRules(): Promise<RulesResponse> {
    return { rules: getDemoRules() };
  }

  override async getRuleProviders(): Promise<RuleProvidersResponse> {
    return {
      providers: {
        'geosite-cn': { name: 'geosite-cn', type: 'Rule', behavior: 'domain', ruleCount: 38_420, updatedAt: isoMinutesAgo(95), vehicleType: 'HTTP' },
        'geosite-geolocation-!cn': { name: 'geosite-geolocation-!cn', type: 'Rule', behavior: 'domain', ruleCount: 12_950, updatedAt: isoMinutesAgo(95), vehicleType: 'HTTP' },
        'geosite-ai': { name: 'geosite-ai', type: 'Rule', behavior: 'domain', ruleCount: 184, updatedAt: isoMinutesAgo(95), vehicleType: 'HTTP' },
        'geosite-youtube': { name: 'geosite-youtube', type: 'Rule', behavior: 'domain', ruleCount: 312, updatedAt: isoMinutesAgo(95), vehicleType: 'HTTP' },
        'geosite-apple': { name: 'geosite-apple', type: 'Rule', behavior: 'domain', ruleCount: 426, updatedAt: isoMinutesAgo(95), vehicleType: 'HTTP' },
      },
    };
  }

  override async updateRuleProvider(): Promise<void> {
    // no-op in demo
  }

  override async closeConnection(id: string): Promise<void> {
    this.connections = this.connections.filter((c) => c.id !== id);
    telemetryStore.applyConnectionsSnapshot({
      downloadTotal: this.downloadTotal,
      uploadTotal: this.uploadTotal,
      connections: this.connections,
    });
  }

  override async closeAllConnections(): Promise<void> {
    this.connections = [];
    telemetryStore.applyConnectionsSnapshot({
      downloadTotal: this.downloadTotal,
      uploadTotal: this.uploadTotal,
      connections: [],
    });
  }

  override async flushFakeIpCache(): Promise<void> {
    // no-op in demo
  }

  override async queryDns(name: string, type = 'A'): Promise<DnsQueryResponse> {
    const clean = name.trim().toLowerCase();
    const upperType = type.toUpperCase();
    const isCn =
      clean.endsWith('.cn') ||
      clean.includes('baidu') ||
      clean.includes('bilibili') ||
      clean.includes('taobao');

    let qtype = 1;
    let answerData = isCn ? '110.242.68.66' : '198.18.0.42';
    switch (upperType) {
      case 'AAAA':
        qtype = 28;
        answerData = isCn ? '240e:ff:e020:9ae:0:ff:b014:8e8b' : '2606:4700:4700::1111';
        break;
      case 'CNAME':
        qtype = 5;
        answerData = `edge.${clean}.cdn.cloudflare.net.`;
        break;
      case 'TXT':
        qtype = 16;
        answerData = '"v=spf1 include:_spf.example.com ~all"';
        break;
      case 'HTTPS':
        qtype = 65;
        answerData = '1 . alpn="h3,h2"';
        break;
      default:
        break;
    }

    return {
      Status: 0,
      Question: [{ Name: `${clean}.`, Qtype: qtype, Qclass: 1 }],
      Answer: [
        {
          name: `${clean}.`,
          type: qtype,
          TTL: isCn ? 300 : 1,
          data: answerData,
        },
      ],
    };
  }
}

export function seedAndStartDemoTelemetry(api: DemoApiClient): () => void {
  // Seed smooth initial wave so Dashboard renders populated charts immediately
  const baseWaves: [number, number][] = [
    [180_000, 1_120_000], [210_000, 1_450_000], [195_000, 1_680_000], [260_000, 2_240_000],
    [320_000, 2_890_000], [280_000, 2_410_000], [240_000, 1_960_000], [310_000, 2_720_000],
    [390_000, 3_480_000], [340_000, 3_120_000], [290_000, 2_540_000], [230_000, 1_890_000],
    [260_000, 2_180_000], [315_000, 2_950_000], [410_000, 3_760_000], [360_000, 3_210_000],
    [295_000, 2_630_000], [250_000, 2_120_000], [275_000, 2_480_000], [330_000, 3_080_000],
  ];
  for (const [up, down] of baseWaves) {
    telemetryStore.pushTraffic({ up, down });
  }
  const initial = api.stepTelemetry();
  telemetryStore.setMemory(initial.mem);
  telemetryStore.applyConnectionsSnapshot(initial.snap);

  // Prime proxies, rules, and netcheck caches immediately for instant tab switching
  void (async () => {
    try {
      const [proxiesRes, rulesRes, providersRes, netCheckRes] = await Promise.all([
        api.getProxies(),
        api.getRules(),
        api.getRuleProviders(),
        api.runNetCheck(),
      ]);
      telemetryStore.setProxiesCache(proxiesRes.proxies, []);
      telemetryStore.setRulesCache(rulesRes.rules, Object.values(providersRes.providers));
      telemetryStore.setNetCheckCache(netCheckRes);
    } catch {
      // Demo cache hydration is best-effort
    }
  })();

  const logSamples = [
    '[TCP] 192.168.50.102 -> api.openai.com:443 match RULE-SET(geosite-ai) using 🇯🇵 东京 住宅 01',
    '[TCP] 192.168.50.10 -> ghcr.io:443 match DOMAIN-SUFFIX(ghcr.io) using 🇭🇰 香港 IEPL 01',
    '[UDP] 192.168.50.118 -> googlevideo.com:443 match RULE-SET(geosite-youtube) using 🇹🇼 台北 01',
    '[TCP] 192.168.50.108 -> www.bilibili.com:443 match RULE-SET(geosite-cn) using DIRECT',
    '[DNS] fake-ip allocated 198.18.0.42 for api.anthropic.com (0.4ms)',
  ];
  let tickCount = 0;

  const timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    const step = api.stepTelemetry();
    telemetryStore.pushTraffic({ up: step.up, down: step.down });
    telemetryStore.setMemory(step.mem);
    telemetryStore.applyConnectionsSnapshot(step.snap);

    tickCount += 1;
    if (telemetryStore.hasLogConsumers() && tickCount % 2 === 0) {
      telemetryStore.setLogStreamStatus('connected');
      telemetryStore.enqueueLog('info', logSamples[tickCount % logSamples.length], 'concord');
    }
  }, 1000);

  return () => clearInterval(timer);
}
