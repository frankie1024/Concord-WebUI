import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import type { AppConfig } from './config.js';
import { ConcordManager, DEFAULT_STARTER_CONFIG } from './concord.js';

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

interface ProfilesIndex {
  profiles: ProfileMeta[];
}

export class ProfileStore {
  private readonly profilesDir: string;
  private readonly indexPath: string;
  private profiles: ProfileMeta[] = [];

  constructor(
    private readonly cfg: AppConfig,
    private readonly concord: ConcordManager
  ) {
    this.profilesDir = path.join(this.cfg.dataDir, 'profiles');
    this.indexPath = path.join(this.cfg.dataDir, 'profiles.json');
    fs.mkdirSync(this.profilesDir, { recursive: true });
    this.loadIndex();
    this.bootstrapInitialProfile();
  }

  list(): ProfileMeta[] {
    return this.profiles.map((p) => ({ ...p }));
  }

  getActive(): ProfileMeta | undefined {
    return this.profiles.find((p) => p.active);
  }

  getById(id: string): ProfileMeta | undefined {
    return this.profiles.find((p) => p.id === id);
  }

  getContent(id: string): string {
    const meta = this.getById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }
    const filePath = this.profileFilePath(id);
    if (!fs.existsSync(filePath)) {
      throw new Error('Profile file missing on disk');
    }
    return fs.readFileSync(filePath, 'utf-8');
  }

  async importFromUrl(url: string, customName?: string): Promise<ProfileMeta> {
    const trimmedUrl = url.trim();
    if (!/^https?:\/\//i.test(trimmedUrl)) {
      throw new Error('Subscription URL must start with http:// or https://');
    }

    const fetched = await this.fetchSubscription(trimmedUrl);
    const id = crypto.randomUUID().slice(0, 8);
    const name = (customName?.trim() || fetched.filename || this.inferNameFromUrl(trimmedUrl)).slice(0, 80);
    const stats = this.inspectYamlStats(fetched.content);

    fs.writeFileSync(this.profileFilePath(id), fetched.content, 'utf-8');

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
      subscriptionInfo: fetched.subscriptionInfo,
    };

    this.profiles.unshift(meta);
    this.saveIndex();
    return meta;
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
    };

    this.profiles.unshift(meta);
    this.saveIndex();
    return meta;
  }

  async update(
    id: string,
    patch: { name?: string; url?: string; content?: string }
  ): Promise<ProfileMeta> {
    const meta = this.getById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }

    if (typeof patch.name === 'string' && patch.name.trim()) {
      meta.name = patch.name.trim().slice(0, 80);
    }

    if (typeof patch.url === 'string') {
      const cleaned = patch.url.trim();
      if (cleaned) {
        meta.url = cleaned;
        meta.type = 'url';
      }
    }

    let contentChanged = false;
    if (typeof patch.content === 'string') {
      this.assertValidYaml(patch.content);
      fs.writeFileSync(this.profileFilePath(id), patch.content, 'utf-8');
      const stats = this.inspectYamlStats(patch.content);
      meta.size = Buffer.byteLength(patch.content, 'utf-8');
      meta.proxyCount = stats.proxyCount;
      meta.ruleCount = stats.ruleCount;
      meta.updatedAt = new Date().toISOString();
      contentChanged = true;
    }

    this.saveIndex();

    if (contentChanged && meta.active) {
      this.concord.writeActiveConfig(this.getContent(id));
      if (this.concord.isRunning()) {
        await this.concord.restart();
      }
    }

    return { ...meta };
  }

  async refresh(id: string): Promise<ProfileMeta> {
    const meta = this.getById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }
    if (!meta.url) {
      throw new Error('This profile does not have a remote subscription URL');
    }

    const fetched = await this.fetchSubscription(meta.url);
    fs.writeFileSync(this.profileFilePath(id), fetched.content, 'utf-8');
    const stats = this.inspectYamlStats(fetched.content);

    meta.size = Buffer.byteLength(fetched.content, 'utf-8');
    meta.proxyCount = stats.proxyCount;
    meta.ruleCount = stats.ruleCount;
    meta.updatedAt = new Date().toISOString();
    if (fetched.subscriptionInfo) {
      meta.subscriptionInfo = fetched.subscriptionInfo;
    }

    this.saveIndex();

    if (meta.active) {
      this.concord.writeActiveConfig(fetched.content);
      if (this.concord.isRunning()) {
        await this.concord.restart();
      }
    }

    return { ...meta };
  }

  async activate(id: string): Promise<ProfileMeta> {
    const meta = this.getById(id);
    if (!meta) {
      throw new Error('Profile not found');
    }

    const content = this.getContent(id);
    this.concord.writeActiveConfig(content);

    for (const item of this.profiles) {
      item.active = item.id === id;
    }
    this.saveIndex();

    if (this.concord.isRunning() || this.cfg.autoStart) {
      await this.concord.restart();
    }

    return { ...meta };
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

  private inspectYamlStats(content: string): { proxyCount: number; ruleCount: number } {
    try {
      const loaded = yaml.load(content) as Record<string, unknown> | null;
      if (!loaded || typeof loaded !== 'object') {
        return { proxyCount: 0, ruleCount: 0 };
      }
      const proxyCount = Array.isArray(loaded.proxies) ? loaded.proxies.length : 0;
      const ruleCount = Array.isArray(loaded.rules) ? loaded.rules.length : 0;
      return { proxyCount, ruleCount };
    } catch {
      return { proxyCount: 0, ruleCount: 0 };
    }
  }

  private bootstrapInitialProfile(): void {
    if (this.profiles.length > 0) {
      const active = this.getActive();
      if (active && fs.existsSync(this.profileFilePath(active.id)) && !fs.existsSync(this.concord.configFilePath)) {
        this.concord.writeActiveConfig(this.getContent(active.id));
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
