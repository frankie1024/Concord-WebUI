import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';
import type { ProfileStore } from './profiles.js';
import type { CoreUpdater } from './updater.js';

export interface ServerSettings {
  autoUpdateProfiles: boolean;
  autoUpdateIntervalHours: number;
  lastAutoUpdateAt: string | null;
  autoUpdateCore: boolean;
  autoUpdateCoreIntervalHours: number;
  lastCoreCheckAt: string | null;
  lastCoreUpdateAt: string | null;
  coreUpdateUseProxy: boolean;
  githubProxyUrl: string;
}

const DEFAULT_SETTINGS: ServerSettings = {
  autoUpdateProfiles: false,
  autoUpdateIntervalHours: 24,
  lastAutoUpdateAt: null,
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
  private runningProfileUpdate = false;
  private runningCoreUpdate = false;

  constructor(
    private readonly cfg: AppConfig,
    private readonly profiles: ProfileStore,
    private readonly updater?: CoreUpdater
  ) {
    this.filePath = path.join(this.cfg.dataDir, 'settings.json');
    this.settings = this.load();
    this.syncUpdaterOptions();
    this.syncScheduler();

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
    if (typeof patch.autoUpdateProfiles === 'boolean') {
      this.settings.autoUpdateProfiles = patch.autoUpdateProfiles;
    }
    if (typeof patch.autoUpdateIntervalHours === 'number' && Number.isFinite(patch.autoUpdateIntervalHours)) {
      this.settings.autoUpdateIntervalHours = Math.max(1, Math.min(720, Math.round(patch.autoUpdateIntervalHours)));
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

    // Check every 30 minutes for profile auto-updates and core update checks/auto-updates
    this.timer = setInterval(() => {
      void this.tickProfilesAutoUpdate();
      void this.tickCoreCheck(true);
    }, 30 * 60 * 1000);
    this.timer.unref();
  }

  private async tickProfilesAutoUpdate(): Promise<void> {
    if (this.runningProfileUpdate || !this.settings.autoUpdateProfiles) return;

    const intervalMs = this.settings.autoUpdateIntervalHours * 60 * 60 * 1000;
    const lastTs = this.settings.lastAutoUpdateAt ? new Date(this.settings.lastAutoUpdateAt).getTime() : 0;
    if (Date.now() - lastTs < intervalMs) return;

    this.runningProfileUpdate = true;
    try {
      const urlProfiles = this.profiles.list().filter((p) => p.type === 'url' && p.url);
      if (urlProfiles.length > 0) {
        console.log(`[concord-webui] Auto-updating ${urlProfiles.length} remote subscription(s)...`);
      }
      for (const p of urlProfiles) {
        try {
          await this.profiles.refresh(p.id);
          console.log(`[concord-webui] Auto-updated profile "${p.name}"`);
        } catch (err) {
          console.warn(
            `[concord-webui] Auto-update failed for "${p.name}":`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }
      this.settings.lastAutoUpdateAt = new Date().toISOString();
      this.save();
    } finally {
      this.runningProfileUpdate = false;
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
