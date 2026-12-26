export type NavPage =
  | 'dashboard'
  | 'proxies'
  | 'profiles'
  | 'connections'
  | 'rules'
  | 'dns'
  | 'logs'
  | 'settings';

export interface FeatureFlags {
  trafficStats: boolean;
  ipCheck: boolean;
  dnsQuery: boolean;
  closedConnections: boolean;
  connectionGrouping: boolean;
  showNodeDetails: boolean;
  showCoreConsole: boolean;
}

export interface LatencyTestConfig {
  url: string;
  timeout: number;
}

export interface AuthStatus {
  authRequired: boolean;
  authenticated: boolean;
  envTokenEnabled: boolean;
  webAuthEnabled: boolean;
  username?: string;
}

export interface ServerSettings {
  autoUpdateRuleProviders: boolean;
  autoUpdateRuleProvidersIntervalHours: number;
  lastRuleProvidersUpdateAt: string | null;
  autoUpdateCore: boolean;
  autoUpdateCoreIntervalHours: number;
  lastCoreCheckAt: string | null;
  lastCoreUpdateAt: string | null;
  autoUpdateApp: boolean;
  autoUpdateAppIntervalHours: number;
  lastAppCheckAt: string | null;
  lastAppUpdateAt: string | null;
  coreUpdateUseProxy: boolean;
  githubProxyUrl: string;
}

export type CoreUpdatePhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'verifying'
  | 'testing'
  | 'installing'
  | 'restarting'
  | 'rolling_back'
  | 'success'
  | 'error';

export interface CoreReleaseInfo {
  tag: string;
  name: string;
  publishedAt: string;
  htmlUrl: string;
  body: string;
  prerelease: boolean;
  assetName: string | null;
  assetSize: number | null;
  downloadUrl: string | null;
  assetDigest: string | null;
  sha256SumsUrl: string | null;
}

export interface CoreUpdateState {
  phase: CoreUpdatePhase;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
  error: string | null;
  targetTag: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  currentVersion: string | null;
  currentReleaseTag: string | null;
  currentPublishedAt: string | null;
  binarySource: 'managed' | 'bundled';
  bundledReleaseTag: string | null;
  hasBackup: boolean;
  backupReleaseTag: string | null;
  latestRelease: CoreReleaseInfo | null;
  availableReleases: CoreReleaseInfo[];
  updateAvailable: boolean;
  lastCheckedAt: string | null;
  supported: boolean;
  targetAssetSuffix: string | null;
}

export type AppUpdatePhase = CoreUpdatePhase;

export interface AppReleaseInfo {
  tag: string;
  name: string;
  publishedAt: string;
  htmlUrl: string;
  body: string;
  prerelease: boolean;
  assetName: string | null;
  assetSize: number | null;
  downloadUrl: string | null;
  assetDigest: string | null;
  sha256SumsUrl: string | null;
}

export interface AppUpdateState {
  phase: AppUpdatePhase;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
  error: string | null;
  targetTag: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  currentVersion: string;
  currentReleaseTag: string;
  currentPublishedAt: string | null;
  appSource: 'managed' | 'bundled';
  bundledVersion: string;
  hasBackup: boolean;
  backupReleaseTag: string | null;
  latestRelease: AppReleaseInfo | null;
  availableReleases: AppReleaseInfo[];
  updateAvailable: boolean;
  lastCheckedAt: string | null;
  supported: boolean;
  disabled: boolean;
  targetAssetName: string | null;
}

export interface TrafficBucket {
  download: number;
  upload: number;
  hits: number;
}

export interface TrafficAnalytics {
  startedAt: string;
  totalDownload: number;
  totalUpload: number;
  byHost: Record<string, TrafficBucket>;
  byProxy: Record<string, TrafficBucket>;
  byRule: Record<string, TrafficBucket>;
}

export interface ClosedConnection extends ActiveConnection {
  closedAt: string;
}

export interface ExitIpInfo {
  ip: string;
  country?: string;
  region?: string;
  city?: string;
  isp?: string;
  asn?: string;
  provider?: string;
  viaProxy: boolean;
}

export interface SiteProbeResult {
  name: string;
  host: string;
  ok: boolean;
  blocked?: boolean;
  statusCode?: number;
  latencyMs: number | null;
  error?: string;
}

export interface NetCheckResponse {
  checkedAt: string;
  proxyPort: number | null;
  viaProxy: boolean;
  exitIp: ExitIpInfo | null;
  probes: SiteProbeResult[];
}

export interface DnsAnswer {
  name: string;
  type: number;
  TTL: number;
  data: string;
}

export interface DnsQueryResponse {
  Status: number;
  Question?: { Name: string; Qtype: number; Qclass: number }[];
  Answer?: DnsAnswer[];
}

export type ThemeMode = 'system' | 'light' | 'dark';
export type SeedColor = 'indigo' | 'sky' | 'teal' | 'violet' | 'rose' | 'amber';
export type ConnectionMode = 'managed' | 'remote';

export interface ConnectionSettings {
  mode: ConnectionMode;
  remoteUrl: string;
  remoteSecret: string;
  webAuthToken: string;
}

export interface EnvironmentCapabilities {
  inDocker: boolean;
  hasTunDevice: boolean;
  hasNetAdmin: boolean;
  tunAvailable: boolean;
  managedController: string;
  hasEnvSecret: boolean;
}

export interface CoreStatus {
  managed: boolean;
  binaryAvailable: boolean;
  binaryPath: string;
  binarySource?: 'managed' | 'bundled';
  version: string | null;
  releaseTag?: string | null;
  releasePublishedAt?: string | null;
  bundledReleaseTag?: string | null;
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
  activeProfileType?: 'url' | 'file' | null;
  activeProfileUpdatedAt?: string | null;
  activeProfileProxyCount?: number;
  activeProfileRuleCount?: number;
  lanIp?: string | null;
  serverMemoryBytes?: number;
  authRequired?: boolean;
  appVersion?: string;
  capabilities?: EnvironmentCapabilities;
  coreUpdateAvailable?: boolean;
  latestCoreTag?: string | null;
  coreUpdatePhase?: CoreUpdatePhase;
  appUpdateAvailable?: boolean;
  latestAppTag?: string | null;
  appUpdatePhase?: AppUpdatePhase;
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

export interface ConnectionsDelta {
  downloadTotal: number;
  uploadTotal: number;
  added?: ActiveConnection[];
  removed?: string[];
  updated?: [string, number, number][];
}

export interface IndexedConnection extends ActiveConnection {
  _startTs: number;
  _dest: string;
  _chainText: string;
  _exitProxy: string;
  _ruleText: string;
  _search: string;
}

export interface IndexedClosedConnection extends IndexedConnection {
  closedAt: string;
  _closedTimeText: string;
}

export interface IndexedRuleItem extends RuleItem {
  _search: string;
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
  source?: 'concord' | 'manager';
}

export interface BufferedCoreLog {
  id: number;
  time: string;
  type: 'debug' | 'info' | 'warning' | 'error';
  payload: string;
  source: 'concord' | 'manager';
}

export interface SubscriptionInfo {
  upload: number;
  download: number;
  total: number;
  expire: number;
}

export type RuleOverrideMode = 'prepend' | 'append' | 'replace';

export interface ProfileRuleOverrideItem {
  id: string;
  rule: string;
  enabled: boolean;
}

export interface ProfileOverride {
  enable: boolean;
  ruleMode: RuleOverrideMode;
  rules: ProfileRuleOverrideItem[];
  yamlOverride?: string;
  scriptEnabled?: boolean;
  script?: string;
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
  proxyGroups?: string[];
  subscriptionInfo?: SubscriptionInfo;
  autoUpdate?: boolean;
  autoUpdateDurationMinutes?: number;
  override?: ProfileOverride;
  lastRefreshStatus?: 'ok' | 'error' | string;
  lastRefreshError?: string;
  lastRefreshAt?: string;
}

export interface ProfileRuntimeResponse {
  id: string;
  name: string;
  active: boolean;
  hasOverride: boolean;
  content: string;
  validation?: ValidateResult;
}

export interface ValidateResult {
  valid: boolean;
  engine: 'concord' | 'yaml-only';
  output: string;
  warnings: string[];
}
