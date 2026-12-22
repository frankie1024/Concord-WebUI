import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';
import type { ProfileStore } from './profiles.js';

export interface ServerSettings {
  autoUpdateProfiles: boolean;
  autoUpdateIntervalHours: number;
  lastAutoUpdateAt: string | null;
}

const DEFAULT_SETTINGS: ServerSettings = {
  autoUpdateProfiles: false,
  autoUpdateIntervalHours: 24,
  lastAutoUpdateAt: null,
};

export class SettingsStore {
  private readonly filePath: string;
  private settings: ServerSettings;
  private timer: NodeJS.Timeout | null = null;
  private runningUpdate = false;

  constructor(
    private readonly cfg: AppConfig,
    private readonly profiles: ProfileStore
  ) {
    this.filePath = path.join(this.cfg.dataDir, 'settings.json');
    this.settings = this.load();
    this.syncScheduler();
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
    this.save();
    this.syncScheduler();
    return this.get();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private syncScheduler(): void {
    this.stop();
    if (!this.settings.autoUpdateProfiles) return;

    // Check hourly whether the configured interval has elapsed
    this.timer = setInterval(() => {
      void this.tickAutoUpdate();
    }, 60 * 60 * 1000);
    this.timer.unref();
  }

  private async tickAutoUpdate(): Promise<void> {
    if (this.runningUpdate || !this.settings.autoUpdateProfiles) return;

    const intervalMs = this.settings.autoUpdateIntervalHours * 60 * 60 * 1000;
    const lastTs = this.settings.lastAutoUpdateAt ? new Date(this.settings.lastAutoUpdateAt).getTime() : 0;
    if (Date.now() - lastTs < intervalMs) return;

    this.runningUpdate = true;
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
      this.runningUpdate = false;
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
