export type NavPage =
  | 'dashboard'
  | 'proxies'
  | 'profiles'
  | 'connections'
  | 'rules'
  | 'logs'
  | 'settings';

export type ThemeMode = 'system' | 'light' | 'dark';
export type SeedColor = 'indigo' | 'sky' | 'teal' | 'violet' | 'rose' | 'amber';
export type ConnectionMode = 'managed' | 'remote';

export interface ConnectionSettings {
  mode: ConnectionMode;
  remoteUrl: string;
  remoteSecret: string;
  webAuthToken: string;
}

export interface CoreStatus {
  managed: boolean;
  binaryAvailable: boolean;
  binaryPath: string;
  version: string | null;
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  uptimeSeconds: number;
  controllerAddress: string;
  hasSecret: boolean;
  lastExitCode: number | null;
  lastError: string | null;
  recentOutput: string[];
  platform: string;
  arch: string;
  activeProfileId?: string | null;
  activeProfileName?: string | null;
  authRequired?: boolean;
}

export interface ConcordVersion {
  version: string;
  meta?: boolean;
  premium?: boolean;
}

export interface ConcordConfig {
  port?: number;
  'socks-port'?: number;
  'redir-port'?: number;
  'tproxy-port'?: number;
  'mixed-port'?: number;
  'allow-lan'?: boolean;
  'bind-address'?: string;
  mode?: 'rule' | 'global' | 'direct' | string;
  'log-level'?: 'debug' | 'info' | 'warning' | 'error' | 'silent' | string;
  ipv6?: boolean;
  'tcp-concurrent'?: boolean;
  'find-process-mode'?: string;
  tun?: {
    enable?: boolean;
    stack?: string;
    device?: string;
  };
}

export interface ProxyHistoryEntry {
  time: string;
  delay: number;
}

export interface ProxyItem {
  name: string;
  type: string;
  udp?: boolean;
  now?: string;
  all?: string[];
  history?: ProxyHistoryEntry[];
  alive?: boolean;
}

export interface ProxiesResponse {
  proxies: Record<string, ProxyItem>;
}

export interface ProxyProvider {
  name: string;
  type: string;
  vehicleType: string;
  proxies: ProxyItem[];
  updatedAt?: string;
  subscriptionInfo?: {
    Upload?: number;
    Download?: number;
    Total?: number;
    Expire?: number;
  };
}

export interface ProxyProvidersResponse {
  providers: Record<string, ProxyProvider>;
}

export interface RuleItem {
  type: string;
  payload: string;
  proxy: string;
  size?: number;
}

export interface RulesResponse {
  rules: RuleItem[];
}

export interface RuleProvider {
  name: string;
  type: string;
  behavior: string;
  ruleCount: number;
  updatedAt?: string;
  vehicleType?: string;
}

export interface RuleProvidersResponse {
  providers: Record<string, RuleProvider>;
}

export interface ConnectionMetadata {
  network: string;
  type: string;
  sourceIP: string;
  destinationIP: string;
  sourcePort: string;
  destinationPort: string;
  host: string;
  dnsMode?: string;
  processPath?: string;
  process?: string;
  remoteDestination?: string;
}

export interface ActiveConnection {
  id: string;
  metadata: ConnectionMetadata;
  upload: number;
  download: number;
  start: string;
  chains: string[];
  rule: string;
  rulePayload: string;
}

export interface ConnectionsSnapshot {
  downloadTotal: number;
  uploadTotal: number;
  connections: ActiveConnection[];
  memory?: number;
}

export interface TrafficTick {
  up: number;
  down: number;
}

export interface MemoryTick {
  inuse: number;
  oslimit?: number;
}

export interface LogEntry {
  id: number;
  time: string;
  type: 'debug' | 'info' | 'warning' | 'error' | string;
  payload: string;
}

export interface SubscriptionInfo {
  upload: number;
  download: number;
  total: number;
  expire: number;
}

export interface ProfileMeta {
  id: string;
  name: string;
  type: 'url' | 'file';
  url?: string;
  active: boolean;
  updatedAt: string;
  size: number;
  proxyCount: number;
  ruleCount: number;
  subscriptionInfo?: SubscriptionInfo;
}

export interface ValidateResult {
  valid: boolean;
  engine: 'concord' | 'yaml-only';
  output: string;
  warnings: string[];
}
