import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';
import type { ConcordManager } from './concord.js';
import type { ProfileStore } from './profiles.js';
import type { CoreUpdater } from './updater.js';

export interface ServerSettings {
  autoUpdateRuleProviders: boolean;
  autoUpdateRuleProvidersIntervalHours: number;
  lastRuleProvidersUpdateAt: string | null;
  autoUpdateCore: boolean;
  autoUpdateCoreIntervalHours: number;
  lastCoreCheckAt: string | null;
  lastCoreUpdateAt: string | null;
  coreUpdateUseProxy: boolean;
  githubProxyUrl: string;
}

const DEFAULT_SETTINGS: ServerSettings = {
  autoUpdateRuleProviders: false,
  autoUpdateRuleProvidersIntervalHours: 24,
  lastRuleProvidersUpdateAt: null,
  autoUpdateCore: false,
  autoUpdateCoreIntervalHours: 12,
  lastCoreCheckAt: null,
  lastCoreUpdateAt: null,
  coreUpdateUseProxy: true,
  githubProxyUrl: '',
};

export class SettingsStore {
  private readonly filePath: string;
  private settings: ServerSettings;
  private timer: NodeJS.Timeout | null = null;
  private startupCheckTimer: NodeJS.Timeout | null = null;
  private startupProfileTimer: NodeJS.Timeout | null = null;
  private startupRuleProvidersTimer: NodeJS.Timeout | null = null;
  private runningProfileUpdate = false;
  private runningRuleProvidersUpdate = false;
  private lastRuleProvidersAttemptAt = 0;
  private runningCoreUpdate = false;

  constructor(
    private readonly cfg: AppConfig,
    private readonly profiles: ProfileStore,
    private readonly updater?: CoreUpdater,
    private readonly concord?: ConcordManager
  ) {
    this.filePath = path.join(this.cfg.dataDir, 'settings.json');
    this.settings = this.load();
    this.syncUpdaterOptions();
    this.syncScheduler();

    // Check due per-profile subscriptions shortly after startup so overdue profiles don't wait
    this.startupProfileTimer = setTimeout(() => {
      this.startupProfileTimer = null;
      void this.tickProfilesAutoUpdate();
    }, 60_000);
    this.startupProfileTimer.unref();

    // Check due rule providers shortly after startup
    this.startupRuleProvidersTimer = setTimeout(() => {
      this.startupRuleProvidersTimer = null;
      void this.tickRuleProvidersAutoUpdate();
    }, 75_000);
    this.startupRuleProvidersTimer.unref();

    // Perform a gentle background check shortly after startup so UI knows if an update exists
    if (this.updater) {
      this.updater.setOnUpdateSuccess(() => this.recordCoreUpdate());
      this.startupCheckTimer = setTimeout(() => {
        this.startupCheckTimer = null;
        void this.tickCoreCheck(false);
      }, 15_000);
      this.startupCheckTimer.unref();
    }
  }

  get(): ServerSettings {
    return { ...this.settings };
  }

  update(patch: Partial<ServerSettings>): ServerSettings {
    const prevAutoUpdateRules = this.settings.autoUpdateRuleProviders;
    const prevRulesInterval = this.settings.autoUpdateRuleProvidersIntervalHours;

    if (typeof patch.autoUpdateRuleProviders === 'boolean') {
      this.settings.autoUpdateRuleProviders = patch.autoUpdateRuleProviders;
    }
    if (
      typeof patch.autoUpdateRuleProvidersIntervalHours === 'number' &&
      Number.isFinite(patch.autoUpdateRuleProvidersIntervalHours)
    ) {
      this.settings.autoUpdateRuleProvidersIntervalHours = Math.max(
        1,
        Math.min(720, Math.round(patch.autoUpdateRuleProvidersIntervalHours))
      );
    }
    if (typeof patch.autoUpdateCore === 'boolean') {
      this.settings.autoUpdateCore = patch.autoUpdateCore;
    }
    if (
      typeof patch.autoUpdateCoreIntervalHours === 'number' &&
      Number.isFinite(patch.autoUpdateCoreIntervalHours)
    ) {
      this.settings.autoUpdateCoreIntervalHours = Math.max(
        1,
        Math.min(720, Math.round(patch.autoUpdateCoreIntervalHours))
      );
    }
    if (typeof patch.coreUpdateUseProxy === 'boolean') {
      this.settings.coreUpdateUseProxy = patch.coreUpdateUseProxy;
    }
    if (typeof patch.githubProxyUrl === 'string') {
      const cleaned = patch.githubProxyUrl.trim();
      if (cleaned && !/^https?:\/\//i.test(cleaned)) {
        throw new Error('GitHub 下载加速前缀必须以 http:// 或 https:// 开头');
      }
      this.settings.githubProxyUrl = cleaned;
    }

    this.save();
    this.syncUpdaterOptions();
    this.syncScheduler();

    if (
      this.settings.autoUpdateRuleProviders &&
      (!prevAutoUpdateRules || this.settings.autoUpdateRuleProvidersIntervalHours < prevRulesInterval)
    ) {
      this.lastRuleProvidersAttemptAt = 0;
      void this.tickRuleProvidersAutoUpdate();
    }

    return this.get();
  }

  recordCoreCheck(checkedAt = new Date().toISOString()): void {
    this.settings.lastCoreCheckAt = checkedAt;
    this.save();
  }

  recordCoreUpdate(updatedAt = new Date().toISOString()): void {
    this.settings.lastCoreUpdateAt = updatedAt;
    this.save();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.startupCheckTimer) {
      clearTimeout(this.startupCheckTimer);
      this.startupCheckTimer = null;
    }
    if (this.startupProfileTimer) {
      clearTimeout(this.startupProfileTimer);
      this.startupProfileTimer = null;
    }
    if (this.startupRuleProvidersTimer) {
      clearTimeout(this.startupRuleProvidersTimer);
      this.startupRuleProvidersTimer = null;
    }
  }

  private syncUpdaterOptions(): void {
    if (!this.updater) return;
    this.updater.setOptions({
      useProxy: this.settings.coreUpdateUseProxy,
      githubProxyUrl: this.settings.githubProxyUrl,
    });
  }

  private syncScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    // Unified scheduler: check every 5 minutes for due per-profile, rule provider, and core updates
    this.timer = setInterval(() => {
      void this.tickProfilesAutoUpdate();
      void this.tickRuleProvidersAutoUpdate();
      void this.tickCoreCheck(true);
    }, 5 * 60 * 1000);
    this.timer.unref();
  }

  private async tickProfilesAutoUpdate(): Promise<void> {
    if (this.runningProfileUpdate) return;

    this.runningProfileUpdate = true;
    try {
      const now = Date.now();
      const candidates = this.profiles
        .list()
        .filter((p) => p.type === 'url' && Boolean(p.url) && p.autoUpdate === true);

      for (const p of candidates) {
        const intervalMin = Math.max(15, p.autoUpdateDurationMinutes ?? 1440);
        const lastTs = new Date(p.updatedAt).getTime();
        if (Number.isFinite(lastTs) && now - lastTs < intervalMin * 60 * 1000) {
          continue;
        }
        try {
          await this.profiles.refresh(p.id);
          console.log(
            `[concord-webui] Auto-updated profile "${p.name}" (every ${intervalMin}m)`
          );
        } catch (err) {
          console.warn(
            `[concord-webui] Auto-update failed for "${p.name}":`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }
    } finally {
      this.runningProfileUpdate = false;
    }
  }

  private async tickRuleProvidersAutoUpdate(): Promise<void> {
    if (
      this.runningRuleProvidersUpdate ||
      !this.settings.autoUpdateRuleProviders ||
      !this.concord ||
      !this.concord.isRunning()
    ) {
      return;
    }

    const now = Date.now();
    const intervalMs = this.settings.autoUpdateRuleProvidersIntervalHours * 60 * 60 * 1000;

    // Avoid hammering every 5 minutes; per-provider updatedAt below prevents unnecessary refreshes
    if (this.lastRuleProvidersAttemptAt > 0 && now - this.lastRuleProvidersAttemptAt < 15 * 60 * 1000) {
      return;
    }

    this.runningRuleProvidersUpdate = true;
    this.lastRuleProvidersAttemptAt = now;
    try {
      const baseUrl = this.concord.getUpstreamBaseUrl();
      const secret = this.concord.getUpstreamSecret();
      const headers: Record<string, string> = {};
      if (secret) {
        headers['Authorization'] = `Bearer ${secret}`;
      }

      const listRes = await fetch(`${baseUrl}/providers/rules`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!listRes.ok) {
        return;
      }

      const payload = (await listRes.json()) as {
        providers?: Record<string, { name?: string; updatedAt?: string; vehicleType?: string }>;
      };
      const allProviders = Object.entries(payload.providers || {})
        .map(([key, item]) => ({
          name: item?.name || key,
          updatedAt: item?.updatedAt,
          vehicleType: item?.vehicleType,
        }))
        .filter((p) => {
          const vt = (p.vehicleType || '').toLowerCase();
          return vt !== 'inline' && vt !== 'file';
        });

      if (allProviders.length === 0) {
        return;
      }

      const dueProviders = allProviders.filter((p) => {
        if (!p.updatedAt) return true;
        const ts = Date.parse(p.updatedAt);
        return !Number.isFinite(ts) || now - ts >= intervalMs;
      });

      if (dueProviders.length === 0) {
        return;
      }

      let updatedCount = 0;
      let failedCount = 0;
      const concurrency = 3;

      for (let i = 0; i < dueProviders.length; i += concurrency) {
        const batch = dueProviders.slice(i, i + concurrency);
        const results = await Promise.allSettled(
          batch.map(async (p) => {
            const res = await fetch(`${baseUrl}/providers/rules/${encodeURIComponent(p.name)}`, {
              method: 'PUT',
              headers,
              signal: AbortSignal.timeout(30_000),
            });
            if (!res.ok) {
              throw new Error(`HTTP ${res.status}`);
            }
          })
        );
        results.forEach((result, idx) => {
          if (result.status === 'fulfilled') {
            updatedCount += 1;
          } else {
            failedCount += 1;
            console.warn(
              `[concord-webui] Auto-update rule provider "${batch[idx].name}" failed:`,
              result.reason instanceof Error ? result.reason.message : String(result.reason)
            );
          }
        });
      }

      if (updatedCount > 0) {
        this.settings.lastRuleProvidersUpdateAt = new Date().toISOString();
        this.save();
        console.log(
          `[concord-webui] Auto-updated ${updatedCount}/${dueProviders.length} rule providers` +
            (failedCount > 0 ? ` (${failedCount} failed)` : '')
        );
      }
    } catch (err) {
      console.warn(
        '[concord-webui] Background rule providers auto-update failed:',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this.runningRuleProvidersUpdate = false;
    }
  }

  private async tickCoreCheck(respectInterval: boolean): Promise<void> {
    if (!this.updater || this.runningCoreUpdate || this.updater.isBusy()) return;

    const checkIntervalHours = this.settings.autoUpdateCore
      ? this.settings.autoUpdateCoreIntervalHours
      : 6;
    const intervalMs = checkIntervalHours * 60 * 60 * 1000;
    const lastCheckTs = this.settings.lastCoreCheckAt ? new Date(this.settings.lastCoreCheckAt).getTime() : 0;

    if (respectInterval && Date.now() - lastCheckTs < intervalMs) {
      return;
    }

    this.runningCoreUpdate = true;
    try {
      const state = await this.updater.checkForUpdates();
      this.settings.lastCoreCheckAt = state.lastCheckedAt || new Date().toISOString();
      this.save();

      if (this.settings.autoUpdateCore && state.updateAvailable && state.supported && state.latestRelease) {
        console.log(
          `[concord-webui] Auto-updating Concord core to ${state.latestRelease.tag}...`
        );
        const result = await this.updater.applyUpdateAndWait();
        if (result.phase === 'success') {
          this.settings.lastCoreUpdateAt = new Date().toISOString();
          this.save();
        }
      }
    } catch (err) {
      console.warn(
        '[concord-webui] Background Concord core update check failed:',
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this.runningCoreUpdate = false;
    }
  }

  private load(): ServerSettings {
    if (!fs.existsSync(this.filePath)) {
      return { ...DEFAULT_SETTINGS };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<ServerSettings>;
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  private save(): void {
    fs.mkdirSync(this.cfg.dataDir, { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.settings, null, 2), 'utf-8');
  }
}
