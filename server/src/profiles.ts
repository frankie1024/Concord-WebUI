import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import type { AppConfig } from './config.js';
import { ConcordManager, DEFAULT_STARTER_CONFIG } from './concord.js';
import {
  applyProfileOverride,
  hasActiveOverride,
  normalizeProfileOverride,
  type ProfileOverride,
} from './override.js';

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
  proxyGroups?: string[];
  subscriptionInfo?: SubscriptionInfo;
  autoUpdate?: boolean;
  autoUpdateDurationMinutes?: number;
  override?: ProfileOverride;
}

interface ProfilesIndex {
  profiles: ProfileMeta[];
}

export class ProfileStore {
  private readonly profilesDir: string;
  private readonly indexPath: string;
  private profiles: ProfileMeta[] = [];
  private autoUpdateTimer: NodeJS.Timeout | null = null;
  private runningPerProfileUpdate = false;

  constructor(
    private readonly cfg: AppConfig,
    private readonly concord: ConcordManager
  ) {
    this.profilesDir = path.join(this.cfg.dataDir, 'profiles');
    this.indexPath = path.join(this.cfg.dataDir, 'profiles.json');
    fs.mkdirSync(this.profilesDir, { recursive: true });
    this.loadIndex();
    this.bootstrapInitialProfile();
    this.startPerProfileScheduler();
  }

  stop(): void {
    if (this.autoUpdateTimer) {
      clearInterval(this.autoUpdateTimer);
      this.autoUpdateTimer = null;
    }
  }

  list(): ProfileMeta[] {
    let mutated = false;
    for (const p of this.profiles) {
      if (!Array.isArray(p.proxyGroups)) {
        const filePath = this.profileFilePath(p.id);
        if (fs.existsSync(filePath)) {
          try {
            const stats = this.inspectYamlStats(fs.readFileSync(filePath, 'utf-8'));
            p.proxyGroups = stats.proxyGroups;
            mutated = true;
          } catch {
            p.proxyGroups = [];
          }
        } else {
          p.proxyGroups = [];
        }
      }
    }
    if (mutated) {
      this.saveIndex();
    }
    return this.profiles.map((p) => this.cloneMeta(p));
  }

  getActive(): ProfileMeta | undefined {
    const found = this.profiles.find((p) => p.active);
    return found ? this.cloneMeta(found) : undefined;
  }

  getById(id: string): ProfileMeta | undefined {
    const found = this.profiles.find((p) => p.id === id);
    return found ? this.cloneMeta(found) : undefined;
  }

  private getMutableById(id: string): ProfileMeta | undefined {
    return this.profiles.find((p) => p.id === id);
  }

  private cloneMeta(p: ProfileMeta): ProfileMeta {
    return {
      ...p,
      proxyGroups: p.proxyGroups ? [...p.proxyGroups] : [],
      subscriptionInfo: p.subscriptionInfo ? { ...p.subscriptionInfo } : undefined,
      override: p.override
        ? {
            ...p.override,
            rules: (p.override.rules || []).map((r) => ({ ...r })),
          }
        : undefined,
    };
  }

  getContent(id: string): string {
    const meta = this.getMutableById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }
    const filePath = this.profileFilePath(id);
    if (!fs.existsSync(filePath)) {
      throw new Error('Profile file missing on disk');
    }
    return fs.readFileSync(filePath, 'utf-8');
  }

  getRuntimeContent(
    id: string,
    draftOverride?: ProfileOverride | null
  ): { content: string; hasOverride: boolean; active: boolean; name: string } {
    const meta = this.getMutableById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }
    const raw = this.getContent(id);
    const effectiveOverride = draftOverride !== undefined ? draftOverride : meta.override;
    const merged = applyProfileOverride(raw, effectiveOverride, meta.name);
    const effective = this.concord.prepareEffectiveConfig(merged);
    return {
      content: effective,
      hasOverride: hasActiveOverride(effectiveOverride),
      active: meta.active,
      name: meta.name,
    };
  }

  async importFromUrl(
    url: string,
    customName?: string,
    options?: { autoUpdate?: boolean; autoUpdateDurationMinutes?: number }
  ): Promise<ProfileMeta> {
    const trimmedUrl = url.trim();
    if (!/^https?:\/\//i.test(trimmedUrl)) {
      throw new Error('Subscription URL must start with http:// or https://');
    }

    const fetched = await this.fetchSubscription(trimmedUrl);
    const id = crypto.randomUUID().slice(0, 8);
    const name = (customName?.trim() || fetched.filename || this.inferNameFromUrl(trimmedUrl)).slice(0, 80);
    const stats = this.inspectYamlStats(fetched.content);

    fs.writeFileSync(this.profileFilePath(id), fetched.content, 'utf-8');

    const duration =
      typeof options?.autoUpdateDurationMinutes === 'number' &&
      Number.isFinite(options.autoUpdateDurationMinutes)
        ? Math.max(15, Math.min(43200, Math.round(options.autoUpdateDurationMinutes)))
        : 1440;

    const meta: ProfileMeta = {
      id,
      name,
      type: 'url',
      url: trimmedUrl,
      active: false,
      updatedAt: new Date().toISOString(),
      size: Buffer.byteLength(fetched.content, 'utf-8'),
      proxyCount: stats.proxyCount,
      ruleCount: stats.ruleCount,
      proxyGroups: stats.proxyGroups,
      subscriptionInfo: fetched.subscriptionInfo,
      autoUpdate: Boolean(options?.autoUpdate),
      autoUpdateDurationMinutes: duration,
    };

    this.profiles.unshift(meta);
    this.saveIndex();
    return this.cloneMeta(meta);
  }

  createFromContent(name: string, content: string): ProfileMeta {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error('Profile name is required');
    }
    this.assertValidYaml(content);

    const id = crypto.randomUUID().slice(0, 8);
    const stats = this.inspectYamlStats(content);
    fs.writeFileSync(this.profileFilePath(id), content, 'utf-8');

    const meta: ProfileMeta = {
      id,
      name: trimmedName.slice(0, 80),
      type: 'file',
      active: false,
      updatedAt: new Date().toISOString(),
      size: Buffer.byteLength(content, 'utf-8'),
      proxyCount: stats.proxyCount,
      ruleCount: stats.ruleCount,
      proxyGroups: stats.proxyGroups,
      autoUpdate: false,
      autoUpdateDurationMinutes: 1440,
    };

    this.profiles.unshift(meta);
    this.saveIndex();
    return this.cloneMeta(meta);
  }

  async update(
    id: string,
    patch: {
      name?: string;
      url?: string;
      content?: string;
      autoUpdate?: boolean;
      autoUpdateDurationMinutes?: number;
      override?: ProfileOverride;
    }
  ): Promise<ProfileMeta> {
    const meta = this.getMutableById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }

    const nextName =
      typeof patch.name === 'string' && patch.name.trim()
        ? patch.name.trim().slice(0, 80)
        : meta.name;

    const nextContent = typeof patch.content === 'string' ? patch.content : this.getContent(id);
    if (typeof patch.content === 'string') {
      this.assertValidYaml(patch.content);
    }

    let overrideChanged = false;
    let nextOverride = meta.override;
    if (patch.override !== undefined) {
      nextOverride = normalizeProfileOverride(patch.override);
      overrideChanged = true;
    }

    // Validate URL and combined effective YAML before mutating meta or writing anything to disk
    let cleanedUrl: string | undefined;
    if (typeof patch.url === 'string') {
      cleanedUrl = patch.url.trim();
      if (cleanedUrl && !/^https?:\/\//i.test(cleanedUrl)) {
        throw new Error('Subscription URL must start with http:// or https://');
      }
    }

    const effectiveYaml = applyProfileOverride(nextContent, nextOverride, nextName);

    meta.name = nextName;

    if (cleanedUrl !== undefined) {
      if (cleanedUrl) {
        meta.url = cleanedUrl;
        meta.type = 'url';
      } else {
        delete meta.url;
        meta.type = 'file';
        meta.autoUpdate = false;
      }
    }

    if (typeof patch.autoUpdate === 'boolean') {
      meta.autoUpdate = meta.type === 'url' ? patch.autoUpdate : false;
    }

    if (
      typeof patch.autoUpdateDurationMinutes === 'number' &&
      Number.isFinite(patch.autoUpdateDurationMinutes)
    ) {
      meta.autoUpdateDurationMinutes = Math.max(
        15,
        Math.min(43200, Math.round(patch.autoUpdateDurationMinutes))
      );
    }

    if (overrideChanged) {
      meta.override = nextOverride;
    }

    let contentChanged = false;
    if (typeof patch.content === 'string') {
      fs.writeFileSync(this.profileFilePath(id), patch.content, 'utf-8');
      const stats = this.inspectYamlStats(patch.content);
      meta.size = Buffer.byteLength(patch.content, 'utf-8');
      meta.proxyCount = stats.proxyCount;
      meta.ruleCount = stats.ruleCount;
      meta.proxyGroups = stats.proxyGroups;
      meta.updatedAt = new Date().toISOString();
      contentChanged = true;
    }

    this.saveIndex();

    if ((contentChanged || overrideChanged) && meta.active) {
      this.concord.writeActiveConfig(effectiveYaml);
      if (this.concord.isRunning()) {
        await this.concord.restart();
      }
    }

    return this.cloneMeta(meta);
  }

  async refresh(id: string): Promise<ProfileMeta> {
    const meta = this.getMutableById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }
    if (!meta.url) {
      throw new Error('This profile does not have a remote subscription URL');
    }

    const fetched = await this.fetchSubscription(meta.url);

    // Pre-validate override for active profile before writing to disk so state remains consistent
    let effectiveActiveYaml: string | null = null;
    if (meta.active) {
      try {
        effectiveActiveYaml = applyProfileOverride(fetched.content, meta.override, meta.name);
      } catch (err) {
        console.warn(
          `[concord-webui] Failed to apply override on refreshed profile "${meta.name}":`,
          err instanceof Error ? err.message : String(err)
        );
        throw err;
      }
    }

    fs.writeFileSync(this.profileFilePath(id), fetched.content, 'utf-8');
    const stats = this.inspectYamlStats(fetched.content);

    meta.size = Buffer.byteLength(fetched.content, 'utf-8');
    meta.proxyCount = stats.proxyCount;
    meta.ruleCount = stats.ruleCount;
    meta.proxyGroups = stats.proxyGroups;
    meta.updatedAt = new Date().toISOString();
    if (fetched.subscriptionInfo) {
      meta.subscriptionInfo = fetched.subscriptionInfo;
    }

    this.saveIndex();

    if (meta.active && effectiveActiveYaml !== null) {
      this.concord.writeActiveConfig(effectiveActiveYaml);
      if (this.concord.isRunning()) {
        await this.concord.restart();
      }
    }

    return this.cloneMeta(meta);
  }

  async activate(id: string): Promise<ProfileMeta> {
    const meta = this.getMutableById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }

    const content = this.getContent(id);
    const effective = applyProfileOverride(content, meta.override, meta.name);
    this.concord.writeActiveConfig(effective);

    for (const item of this.profiles) {
      item.active = item.id === id;
    }
    this.saveIndex();

    if (this.concord.isRunning() || this.cfg.autoStart) {
      await this.concord.restart();
    }

    return this.cloneMeta(meta);
  }

  remove(id: string): void {
    const idx = this.profiles.findIndex((p) => p.id === id);
    if (idx === -1) {
      throw new Error('Profile not found');
    }
    const target = this.profiles[idx];
    if (target.active && this.profiles.length > 1) {
      throw new Error('Please activate another profile before deleting the active profile');
    }

    this.profiles.splice(idx, 1);
    fs.rmSync(this.profileFilePath(id), { force: true });
    this.saveIndex();
  }

  private async fetchSubscription(url: string): Promise<{
    content: string;
    filename?: string;
    subscriptionInfo?: SubscriptionInfo;
  }> {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'FlClash/v0.9.0 clash-verge mihomo',
        Accept: 'text/yaml, application/x-yaml, text/plain, */*',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(25000),
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch subscription (HTTP ${res.status} ${res.statusText})`);
    }

    const content = await res.text();
    this.assertValidYaml(content);

    const userinfoHeader = res.headers.get('subscription-userinfo');
    const disposition = res.headers.get('content-disposition');

    return {
      content,
      filename: this.parseDispositionFilename(disposition),
      subscriptionInfo: this.parseSubscriptionUserinfo(userinfoHeader),
    };
  }

  private parseSubscriptionUserinfo(header: string | null): SubscriptionInfo | undefined {
    if (!header) return undefined;
    const map: Record<string, number> = {};
    for (const part of header.split(';')) {
      const [rawKey, rawVal] = part.split('=');
      if (!rawKey || !rawVal) continue;
      const key = rawKey.trim().toLowerCase();
      const val = Number(rawVal.trim());
      if (Number.isFinite(val)) {
        map[key] = val;
      }
    }
    if (map.total === undefined && map.upload === undefined && map.download === undefined) {
      return undefined;
    }
    return {
      upload: map.upload ?? 0,
      download: map.download ?? 0,
      total: map.total ?? 0,
      expire: map.expire ?? 0,
    };
  }

  private parseDispositionFilename(header: string | null): string | undefined {
    if (!header) return undefined;
    const utf8Match = header.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1]).replace(/\.(ya?ml)$/i, '');
      } catch {
        return utf8Match[1];
      }
    }
    const plainMatch = header.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
    if (plainMatch?.[1]) {
      return plainMatch[1].replace(/\.(ya?ml)$/i, '');
    }
    return undefined;
  }

  private inferNameFromUrl(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl);
      const lastSegment = parsed.pathname.split('/').filter(Boolean).pop();
      if (lastSegment && lastSegment.length <= 40) {
        return decodeURIComponent(lastSegment).replace(/\.(ya?ml)$/i, '') || parsed.hostname;
      }
      return parsed.hostname;
    } catch {
      return 'Subscription';
    }
  }

  private assertValidYaml(content: string): void {
    const loaded = yaml.load(content);
    if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
      throw new Error('Invalid Clash YAML: top-level content must be a YAML object.');
    }
  }

  private inspectYamlStats(content: string): {
    proxyCount: number;
    ruleCount: number;
    proxyGroups: string[];
  } {
    try {
      const loaded = yaml.load(content) as Record<string, unknown> | null;
      if (!loaded || typeof loaded !== 'object') {
        return { proxyCount: 0, ruleCount: 0, proxyGroups: [] };
      }
      const proxyCount = Array.isArray(loaded.proxies) ? loaded.proxies.length : 0;
      const ruleCount = Array.isArray(loaded.rules) ? loaded.rules.length : 0;
      const rawGroups = Array.isArray(loaded['proxy-groups']) ? loaded['proxy-groups'] : [];
      const proxyGroups = rawGroups
        .map((g) => (g && typeof g === 'object' ? (g as { name?: unknown }).name : undefined))
        .filter((n): n is string => typeof n === 'string' && n.trim().length > 0);
      return { proxyCount, ruleCount, proxyGroups };
    } catch {
      return { proxyCount: 0, ruleCount: 0, proxyGroups: [] };
    }
  }

  private startPerProfileScheduler(): void {
    this.autoUpdateTimer = setInterval(() => {
      void this.tickPerProfileAutoUpdate();
    }, 5 * 60 * 1000);
    this.autoUpdateTimer.unref();
  }

  private async tickPerProfileAutoUpdate(): Promise<void> {
    if (this.runningPerProfileUpdate) return;
    this.runningPerProfileUpdate = true;
    try {
      const now = Date.now();
      const candidates = this.profiles.filter(
        (p) => p.type === 'url' && Boolean(p.url) && p.autoUpdate === true
      );
      for (const p of candidates) {
        const intervalMin = Math.max(15, p.autoUpdateDurationMinutes ?? 1440);
        const lastTs = new Date(p.updatedAt).getTime();
        if (Number.isFinite(lastTs) && now - lastTs < intervalMin * 60 * 1000) {
          continue;
        }
        try {
          await this.refresh(p.id);
          console.log(`[concord-webui] Per-profile auto-updated "${p.name}" (every ${intervalMin}m)`);
        } catch (err) {
          console.warn(
            `[concord-webui] Per-profile auto-update failed for "${p.name}":`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }
    } finally {
      this.runningPerProfileUpdate = false;
    }
  }

  private bootstrapInitialProfile(): void {
    if (this.profiles.length > 0) {
      const active = this.getMutableById(this.profiles.find((p) => p.active)?.id || '');
      if (active && fs.existsSync(this.profileFilePath(active.id)) && !fs.existsSync(this.concord.configFilePath)) {
        const raw = this.getContent(active.id);
        let effective = raw;
        try {
          effective = applyProfileOverride(raw, active.override, active.name);
        } catch {
          effective = raw;
        }
        this.concord.writeActiveConfig(effective);
      }
      return;
    }

    const existingConfig = fs.existsSync(this.concord.configFilePath)
      ? fs.readFileSync(this.concord.configFilePath, 'utf-8')
      : DEFAULT_STARTER_CONFIG;

    const id = 'default';
    fs.writeFileSync(this.profileFilePath(id), existingConfig, 'utf-8');
    this.concord.writeActiveConfig(existingConfig);

    const stats = this.inspectYamlStats(existingConfig);
    this.profiles = [
      {
        id,
        name: 'Default Config',
        type: 'file',
        active: true,
        updatedAt: new Date().toISOString(),
        size: Buffer.byteLength(existingConfig, 'utf-8'),
        proxyCount: stats.proxyCount,
        ruleCount: stats.ruleCount,
        proxyGroups: stats.proxyGroups,
        autoUpdate: false,
        autoUpdateDurationMinutes: 1440,
      },
    ];
    this.saveIndex();
  }

  private profileFilePath(id: string): string {
    return path.join(this.profilesDir, `${id}.yaml`);
  }

  private loadIndex(): void {
    if (!fs.existsSync(this.indexPath)) {
      this.profiles = [];
      return;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf-8')) as ProfilesIndex;
      this.profiles = Array.isArray(raw.profiles) ? raw.profiles : [];
    } catch {
      this.profiles = [];
    }
  }

  private saveIndex(): void {
    fs.mkdirSync(this.cfg.dataDir, { recursive: true });
    fs.writeFileSync(this.indexPath, JSON.stringify({ profiles: this.profiles }, null, 2), 'utf-8');
  }
}
