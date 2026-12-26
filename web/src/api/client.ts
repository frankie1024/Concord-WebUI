import type {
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
  ProxyProvidersResponse,
  RuleProvidersResponse,
  RulesResponse,
  ServerSettings,
  ValidateResult,
} from '../types';

export class ApiClient {
  constructor(private readonly settings: ConnectionSettings) {}

  private serverHeaders(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { ...extra };
    if (this.settings.webAuthToken) {
      h['Authorization'] = `Bearer ${this.settings.webAuthToken}`;
    }
    return h;
  }

  private concordBaseUrl(): string {
    if (this.settings.mode === 'remote') {
      return this.settings.remoteUrl.replace(/\/+$/, '');
    }
    return '/api/concord';
  }

  private concordHeaders(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = { ...extra };
    if (this.settings.mode === 'remote') {
      if (this.settings.remoteSecret) {
        h['Authorization'] = `Bearer ${this.settings.remoteSecret}`;
      }
    } else if (this.settings.webAuthToken) {
      h['Authorization'] = `Bearer ${this.settings.webAuthToken}`;
    }
    return h;
  }

  buildMultiplexWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = new URL(`${proto}//${window.location.host}/api/stream`);
    if (this.settings.webAuthToken) {
      url.searchParams.set('web_token', this.settings.webAuthToken);
    }
    return url.toString();
  }

  buildConcordWsUrl(pathWithQuery: string): string {
    const normalized = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
    if (this.settings.mode === 'remote') {
      const base = this.settings.remoteUrl.replace(/\/+$/, '');
      const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
      const url = new URL(`${wsBase}${normalized}`);
      if (this.settings.remoteSecret) {
        url.searchParams.set('token', this.settings.remoteSecret);
      }
      return url.toString();
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = new URL(`${proto}//${window.location.host}/api/concord${normalized}`);
    if (this.settings.webAuthToken) {
      url.searchParams.set('web_token', this.settings.webAuthToken);
    }
    return url.toString();
  }

  private async requestJson<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await fetch(url, init);
    if (!res.ok) {
      let message = `HTTP ${res.status} ${res.statusText}`;
      try {
        const errBody = (await res.json()) as { error?: string; message?: string };
        if (errBody.message) message = errBody.message;
        else if (errBody.error) message = errBody.error;
      } catch {
        // keep status text
      }
      throw new Error(message);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    const text = await res.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  // --- Auth & Session APIs ---
  getAuthStatus(): Promise<AuthStatus> {
    return this.requestJson<AuthStatus>('/api/auth/status', {
      headers: this.serverHeaders(),
      cache: 'no-store',
    });
  }

  loginWebAuth(username: string, password: string, remember: boolean): Promise<{ ok: boolean; username: string }> {
    return this.requestJson<{ ok: boolean; username: string }>('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, remember }),
    });
  }

  logoutWebAuth(): Promise<{ ok: boolean }> {
    return this.requestJson<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
      headers: this.serverHeaders(),
    });
  }

  setupWebAuth(username: string, password: string): Promise<{ ok: boolean; username: string }> {
    return this.requestJson<{ ok: boolean; username: string }>('/api/auth/setup', {
      method: 'POST',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ username, password }),
    });
  }

  updateWebAccount(payload: {
    currentPassword: string;
    username?: string;
    newPassword?: string;
  }): Promise<{ ok: boolean; username: string }> {
    return this.requestJson<{ ok: boolean; username: string }>('/api/auth/account', {
      method: 'PUT',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
  }

  disableWebAccount(currentPassword: string): Promise<{ ok: boolean }> {
    return this.requestJson<{ ok: boolean }>('/api/auth/account', {
      method: 'DELETE',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ currentPassword }),
    });
  }

  // --- Managed Backend Server APIs ---
  getSystemStatus(includeOutput = false): Promise<CoreStatus> {
    const qs = includeOutput ? '?includeOutput=1' : '';
    return this.requestJson<CoreStatus>(`/api/system/status${qs}`, {
      headers: this.serverHeaders(),
    });
  }

  startCore(): Promise<CoreStatus> {
    return this.requestJson<CoreStatus>('/api/core/start', {
      method: 'POST',
      headers: this.serverHeaders(),
    });
  }

  stopCore(): Promise<CoreStatus> {
    return this.requestJson<CoreStatus>('/api/core/stop', {
      method: 'POST',
      headers: this.serverHeaders(),
    });
  }

  restartCore(): Promise<CoreStatus> {
    return this.requestJson<CoreStatus>('/api/core/restart', {
      method: 'POST',
      headers: this.serverHeaders(),
    });
  }

  getRecentCoreLogs(limit = 300): Promise<{ logs: BufferedCoreLog[] }> {
    const qs = new URLSearchParams({ limit: String(limit) });
    return this.requestJson<{ logs: BufferedCoreLog[] }>(`/api/core/logs/recent?${qs}`, {
      headers: this.serverHeaders(),
    });
  }

  validateYaml(content: string): Promise<ValidateResult> {
    return this.requestJson<ValidateResult>('/api/core/validate', {
      method: 'POST',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ content }),
    });
  }

  getCoreUpdateStatus(): Promise<CoreUpdateState> {
    return this.requestJson<CoreUpdateState>('/api/core/update/status', {
      headers: this.serverHeaders(),
    });
  }

  checkCoreUpdate(): Promise<CoreUpdateState> {
    return this.requestJson<CoreUpdateState>('/api/core/update/check', {
      method: 'POST',
      headers: this.serverHeaders(),
    });
  }

  applyCoreUpdate(tag?: string): Promise<CoreUpdateState> {
    return this.requestJson<CoreUpdateState>('/api/core/update/apply', {
      method: 'POST',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(tag ? { tag } : {}),
    });
  }

  rollbackCoreUpdate(target: 'backup' | 'bundled' = 'backup'): Promise<CoreUpdateState> {
    return this.requestJson<CoreUpdateState>('/api/core/update/rollback', {
      method: 'POST',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ target }),
    });
  }

  getAppUpdateStatus(): Promise<AppUpdateState> {
    return this.requestJson<AppUpdateState>('/api/app/update/status', {
      headers: this.serverHeaders(),
    });
  }

  checkAppUpdate(): Promise<AppUpdateState> {
    return this.requestJson<AppUpdateState>('/api/app/update/check', {
      method: 'POST',
      headers: this.serverHeaders(),
    });
  }

  applyAppUpdate(tag?: string): Promise<AppUpdateState> {
    return this.requestJson<AppUpdateState>('/api/app/update/apply', {
      method: 'POST',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(tag ? { tag } : {}),
    });
  }

  rollbackAppUpdate(target: 'backup' | 'bundled' = 'backup'): Promise<AppUpdateState> {
    return this.requestJson<AppUpdateState>('/api/app/update/rollback', {
      method: 'POST',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ target }),
    });
  }

  checkHealth(): Promise<{ ok: boolean; service: string; version: string }> {
    return this.requestJson<{ ok: boolean; service: string; version: string }>('/api/health', {
      cache: 'no-store',
    });
  }

  listProfiles(): Promise<{ profiles: ProfileMeta[] }> {
    return this.requestJson<{ profiles: ProfileMeta[] }>('/api/profiles', {
      headers: this.serverHeaders(),
    });
  }

  getProfileContent(id: string): Promise<{ id: string; content: string }> {
    return this.requestJson<{ id: string; content: string }>(
      `/api/profiles/${encodeURIComponent(id)}/content`,
      { headers: this.serverHeaders() }
    );
  }

  getProfileRuntime(id: string): Promise<ProfileRuntimeResponse> {
    return this.requestJson<ProfileRuntimeResponse>(
      `/api/profiles/${encodeURIComponent(id)}/runtime`,
      { headers: this.serverHeaders() }
    );
  }

  previewProfileOverride(
    id: string,
    override: ProfileOverride,
    validate = false
  ): Promise<ProfileRuntimeResponse> {
    return this.requestJson<ProfileRuntimeResponse>(
      `/api/profiles/${encodeURIComponent(id)}/override/preview`,
      {
        method: 'POST',
        headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ override, validate }),
      }
    );
  }

  importProfileUrl(
    url: string,
    name?: string,
    activate = false,
    options?: { autoUpdate?: boolean; autoUpdateDurationMinutes?: number }
  ): Promise<{ profile: ProfileMeta }> {
    return this.requestJson<{ profile: ProfileMeta }>('/api/profiles/import-url', {
      method: 'POST',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ url, name, activate, ...options }),
    });
  }

  createProfile(name: string, content: string, activate = false): Promise<{ profile: ProfileMeta }> {
    return this.requestJson<{ profile: ProfileMeta }>('/api/profiles/create', {
      method: 'POST',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name, content, activate }),
    });
  }

  updateProfile(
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
    return this.requestJson<{ profile: ProfileMeta }>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(patch),
    });
  }

  refreshProfile(id: string): Promise<{ profile: ProfileMeta }> {
    return this.requestJson<{ profile: ProfileMeta }>(
      `/api/profiles/${encodeURIComponent(id)}/refresh`,
      { method: 'POST', headers: this.serverHeaders() }
    );
  }

  activateProfile(id: string): Promise<{ profile: ProfileMeta; core: CoreStatus }> {
    return this.requestJson<{ profile: ProfileMeta; core: CoreStatus }>(
      `/api/profiles/${encodeURIComponent(id)}/activate`,
      { method: 'POST', headers: this.serverHeaders() }
    );
  }

  deleteProfile(id: string): Promise<{ ok: boolean }> {
    return this.requestJson<{ ok: boolean }>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: this.serverHeaders(),
    });
  }

  getServerSettings(): Promise<ServerSettings> {
    return this.requestJson<ServerSettings>('/api/settings', {
      headers: this.serverHeaders(),
    });
  }

  updateServerSettings(patch: Partial<ServerSettings>): Promise<ServerSettings> {
    return this.requestJson<ServerSettings>('/api/settings', {
      method: 'PUT',
      headers: this.serverHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(patch),
    });
  }

  runNetCheck(opts?: {
    scope?: 'all' | 'ip' | 'sites';
    site?: string;
    sites?: string[];
  }): Promise<NetCheckResponse> {
    const params = new URLSearchParams();
    if (opts?.scope && opts.scope !== 'all') {
      params.set('scope', opts.scope);
    }
    if (opts?.site) {
      params.set('site', opts.site);
    } else if (opts?.sites && opts.sites.length > 0) {
      params.set('sites', opts.sites.join(','));
    }
    const qs = params.toString();
    return this.requestJson<NetCheckResponse>(`/api/tools/netcheck${qs ? `?${qs}` : ''}`, {
      headers: this.serverHeaders(),
    });
  }

  // --- Concord REST APIs ---
  getVersion(): Promise<ConcordVersion> {
    return this.requestJson<ConcordVersion>(`${this.concordBaseUrl()}/version`, {
      headers: this.concordHeaders(),
    });
  }

  getConfigs(): Promise<ConcordConfig> {
    return this.requestJson<ConcordConfig>(`${this.concordBaseUrl()}/configs`, {
      headers: this.concordHeaders(),
    });
  }

  patchConfigs(patch: Partial<ConcordConfig>): Promise<void> {
    return this.requestJson<void>(`${this.concordBaseUrl()}/configs`, {
      method: 'PATCH',
      headers: this.concordHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(patch),
    });
  }

  getProxies(): Promise<ProxiesResponse> {
    return this.requestJson<ProxiesResponse>(`${this.concordBaseUrl()}/proxies`, {
      headers: this.concordHeaders(),
    });
  }

  selectProxy(groupName: string, proxyName: string): Promise<void> {
    return this.requestJson<void>(
      `${this.concordBaseUrl()}/proxies/${encodeURIComponent(groupName)}`,
      {
        method: 'PUT',
        headers: this.concordHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name: proxyName }),
      }
    );
  }

  testProxyDelay(
    proxyName: string,
    testUrl = 'https://www.gstatic.com/generate_204',
    timeout = 5000
  ): Promise<{ delay: number }> {
    const qs = new URLSearchParams({ url: testUrl, timeout: String(timeout) });
    return this.requestJson<{ delay: number }>(
      `${this.concordBaseUrl()}/proxies/${encodeURIComponent(proxyName)}/delay?${qs}`,
      { headers: this.concordHeaders() }
    );
  }

  testGroupDelay(
    groupName: string,
    testUrl = 'https://www.gstatic.com/generate_204',
    timeout = 5000
  ): Promise<Record<string, number>> {
    const qs = new URLSearchParams({ url: testUrl, timeout: String(timeout) });
    return this.requestJson<Record<string, number>>(
      `${this.concordBaseUrl()}/group/${encodeURIComponent(groupName)}/delay?${qs}`,
      { headers: this.concordHeaders() }
    );
  }

  getProxyProviders(): Promise<ProxyProvidersResponse> {
    return this.requestJson<ProxyProvidersResponse>(`${this.concordBaseUrl()}/providers/proxies`, {
      headers: this.concordHeaders(),
    });
  }

  updateProxyProvider(name: string): Promise<void> {
    return this.requestJson<void>(
      `${this.concordBaseUrl()}/providers/proxies/${encodeURIComponent(name)}`,
      { method: 'PUT', headers: this.concordHeaders() }
    );
  }

  getRules(): Promise<RulesResponse> {
    return this.requestJson<RulesResponse>(`${this.concordBaseUrl()}/rules`, {
      headers: this.concordHeaders(),
    });
  }

  getRuleProviders(): Promise<RuleProvidersResponse> {
    return this.requestJson<RuleProvidersResponse>(`${this.concordBaseUrl()}/providers/rules`, {
      headers: this.concordHeaders(),
    });
  }

  updateRuleProvider(name: string): Promise<void> {
    return this.requestJson<void>(
      `${this.concordBaseUrl()}/providers/rules/${encodeURIComponent(name)}`,
      { method: 'PUT', headers: this.concordHeaders() }
    );
  }

  closeConnection(id: string): Promise<void> {
    return this.requestJson<void>(
      `${this.concordBaseUrl()}/connections/${encodeURIComponent(id)}`,
      { method: 'DELETE', headers: this.concordHeaders() }
    );
  }

  closeAllConnections(): Promise<void> {
    return this.requestJson<void>(`${this.concordBaseUrl()}/connections`, {
      method: 'DELETE',
      headers: this.concordHeaders(),
    });
  }

  flushFakeIpCache(): Promise<void> {
    return this.requestJson<void>(`${this.concordBaseUrl()}/cache/fakeip/flush`, {
      method: 'POST',
      headers: this.concordHeaders(),
    });
  }

  queryDns(name: string, type = 'A'): Promise<DnsQueryResponse> {
    const qs = new URLSearchParams({ name: name.trim(), type });
    return this.requestJson<DnsQueryResponse>(`${this.concordBaseUrl()}/dns/query?${qs}`, {
      headers: this.concordHeaders(),
    });
  }
}
