import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { promisify } from 'node:util';
import type { AppConfig } from './config.js';
import type { ConcordManager, CoreReleaseMeta } from './concord.js';

const execFileAsync = promisify(execFile);

const UPSTREAM_RELEASES_API = 'https://api.github.com/repos/concord-net/concord/releases?per_page=10';
const USER_AGENT = 'Concord-WebUI-Updater/0.1.3';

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

export interface CoreUpdaterOptions {
  useProxy: boolean;
  githubProxyUrl: string;
}

interface GitHubAsset {
  id: number;
  name: string;
  state?: string;
  size?: number;
  digest?: string | null;
  browser_download_url: string;
}

interface GitHubRelease {
  tag_name: string;
  name?: string;
  published_at?: string;
  html_url?: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubAsset[];
}

export function getPlatformAssetSuffix(): string | null {
  const { platform, arch } = process;
  if (platform === 'linux') {
    if (arch === 'x64') return 'x86_64-unknown-linux-gnu';
    if (arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  } else if (platform === 'darwin') {
    if (arch === 'x64') return 'x86_64-apple-darwin';
    if (arch === 'arm64') return 'aarch64-apple-darwin';
  } else if (platform === 'win32') {
    if (arch === 'x64') return 'x86_64-pc-windows-msvc.exe';
    if (arch === 'arm64') return 'aarch64-pc-windows-msvc.exe';
  }
  return null;
}

function parseVersionTuple(input: string): { core: number[]; build: number | null } | null {
  const m = input.match(/v?(\d+)\.(\d+)\.(\d+)(?:[.+](\d+))?/i);
  if (!m) return null;
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    build: m[4] !== undefined ? Number(m[4]) : null,
  };
}

export function isNewerRelease(
  currentMeta: CoreReleaseMeta | null,
  currentVersionText: string | null,
  candidate: CoreReleaseInfo
): boolean {
  if (currentMeta?.tag) {
    if (currentMeta.tag === candidate.tag) {
      // Check if upstream replaced the binary digest in-place
      if (currentMeta.sha256 && candidate.assetDigest?.startsWith('sha256:')) {
        const remoteSha = candidate.assetDigest.slice('sha256:'.length).toLowerCase();
        if (remoteSha && remoteSha !== currentMeta.sha256.toLowerCase()) {
          return true;
        }
      }
      return false;
    }

    const curV = parseVersionTuple(currentMeta.tag);
    const candV = parseVersionTuple(candidate.tag);
    if (curV && candV) {
      for (let i = 0; i < 3; i++) {
        if (candV.core[i] !== curV.core[i]) {
          return candV.core[i] > curV.core[i];
        }
      }
      const curBuild = curV.build ?? 0;
      const candBuild = candV.build ?? 0;
      if (candBuild !== curBuild) {
        return candBuild > curBuild;
      }
    }

    if (currentMeta.publishedAt && candidate.publishedAt) {
      const curTs = Date.parse(currentMeta.publishedAt);
      const candTs = Date.parse(candidate.publishedAt);
      if (Number.isFinite(curTs) && Number.isFinite(candTs)) {
        return candTs > curTs;
      }
    }
    return true;
  }

  if (currentVersionText) {
    const curV = parseVersionTuple(currentVersionText);
    const candV = parseVersionTuple(candidate.tag);
    if (curV && candV) {
      for (let i = 0; i < 3; i++) {
        if (candV.core[i] !== curV.core[i]) {
          return candV.core[i] > curV.core[i];
        }
      }
      const curBuild = curV.build ?? 0;
      const candBuild = candV.build ?? 0;
      return candBuild > curBuild;
    }
  }

  return true;
}

function applyGithubProxy(url: string, proxyPrefix: string): string {
  const cleaned = proxyPrefix.trim();
  if (!cleaned) return url;
  if (!/^https?:\/\//i.test(cleaned)) return url;
  if (!url.startsWith('https://github.com/')) return url;
  const normalized = cleaned.endsWith('/') ? cleaned : `${cleaned}/`;
  return `${normalized}${url}`;
}

function requestViaHttpConnectProxy(
  proxyPort: number,
  targetUrl: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:') {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: proxyPort,
          method: 'GET',
          path: targetUrl,
          headers: { ...headers, Host: parsed.host },
          timeout: timeoutMs,
        },
        (res) => resolve(res)
      );
      req.on('timeout', () => req.destroy(new Error('Proxy HTTP request timeout')));
      req.on('error', reject);
      req.end();
      return;
    }

    let settled = false;
    const resolveOnce = (res: http.IncomingMessage) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    const rejectOnce = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const targetPort = Number(parsed.port || 443);
    const connectReq = http.request({
      hostname: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${parsed.hostname}:${targetPort}`,
      headers: { Host: `${parsed.hostname}:${targetPort}` },
      timeout: Math.min(timeoutMs, 15_000),
    });

    connectReq.on('connect', (connectRes, socket) => {
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        rejectOnce(new Error(`Proxy CONNECT failed with HTTP ${connectRes.statusCode}`));
        return;
      }

      socket.on('error', (err) => {
        socket.destroy();
        rejectOnce(err);
      });

      const tlsSocket = tls.connect({
        socket,
        servername: parsed.hostname,
      });

      tlsSocket.on('error', (err) => {
        tlsSocket.destroy();
        socket.destroy();
        rejectOnce(err);
      });

      const httpsReq = https.request(
        {
          hostname: parsed.hostname,
          port: targetPort,
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers: { ...headers, Host: parsed.host },
          agent: false,
          createConnection: () => tlsSocket,
          timeout: timeoutMs,
        },
        (res) => resolveOnce(res)
      );

      httpsReq.on('timeout', () => {
        httpsReq.destroy(new Error('HTTPS request timeout via proxy'));
        tlsSocket.destroy();
        socket.destroy();
      });
      httpsReq.on('error', (err) => {
        tlsSocket.destroy();
        socket.destroy();
        rejectOnce(err);
      });
      httpsReq.end();
    });

    connectReq.on('timeout', () => connectReq.destroy(new Error('Proxy CONNECT timeout')));
    connectReq.on('error', rejectOnce);
    connectReq.end();
  });
}

function requestDirect(
  targetUrl: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      targetUrl,
      {
        method: 'GET',
        headers,
        timeout: timeoutMs,
      },
      (res) => resolve(res)
    );
    req.on('timeout', () => req.destroy(new Error('Direct request timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function openUrlStream(
  url: string,
  headers: Record<string, string>,
  proxyPort: number | null,
  timeoutMs: number,
  maxRedirects = 8
): Promise<http.IncomingMessage> {
  let currentUrl = url;
  let currentHeaders = { ...headers };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = proxyPort
      ? await requestViaHttpConnectProxy(proxyPort, currentUrl, currentHeaders, timeoutMs)
      : await requestDirect(currentUrl, currentHeaders, timeoutMs);

    const status = res.statusCode || 0;
    const location = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      res.resume();
      const prevHost = new URL(currentUrl).host;
      const nextUrl = new URL(location, currentUrl).toString();
      const nextHost = new URL(nextUrl).host;
      if (nextHost !== prevHost) {
        const sanitized: Record<string, string> = {};
        for (const [k, v] of Object.entries(currentHeaders)) {
          if (k.toLowerCase() !== 'authorization') sanitized[k] = v;
        }
        currentHeaders = sanitized;
      }
      currentUrl = nextUrl;
      continue;
    }

    if (status >= 400) {
      const chunks: Buffer[] = [];
      for await (const chunk of res) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        if (chunks.reduce((acc, b) => acc + b.length, 0) > 4096) break;
      }
      const bodyPreview = Buffer.concat(chunks).toString('utf-8').slice(0, 300);
      throw new Error(`HTTP ${status}: ${bodyPreview || res.statusMessage || 'Request failed'}`);
    }

    return res;
  }

  throw new Error('Too many redirects while fetching upstream resource');
}

function readStreamToText(stream: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        stream.destroy(new Error('Response exceeded maximum size'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
  });
}

function writeStreamToFileWithSha256(
  stream: http.IncomingMessage,
  destPath: string,
  onProgress?: (downloaded: number, total: number) => void
): Promise<{ sha256: string; bytes: number }> {
  return new Promise((resolve, reject) => {
    const total = Number(stream.headers['content-length'] || 0) || 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(destPath);
    let downloaded = 0;
    let finished = false;
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      out.destroy();
      reject(err);
    };

    stream.on('data', (chunk: Buffer) => {
      downloaded += chunk.length;
      hash.update(chunk);
      if (onProgress) onProgress(downloaded, total);
    });
    stream.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      finished = true;
    });
    // Wait for 'close' so the file descriptor is fully released before execFile() on Linux (avoids ETXTBSY)
    out.on('close', () => {
      if (settled) return;
      if (!finished) {
        fail(new Error('Download stream closed before finishing'));
        return;
      }
      settled = true;
      resolve({ sha256: hash.digest('hex'), bytes: downloaded });
    });

    stream.pipe(out);
  });
}

export class CoreUpdater {
  private readonly targetSuffix = getPlatformAssetSuffix();
  private options: CoreUpdaterOptions = {
    useProxy: true,
    githubProxyUrl: '',
  };

  private phase: CoreUpdatePhase = 'idle';
  private progress = 0;
  private downloadedBytes = 0;
  private totalBytes = 0;
  private message = '';
  private error: string | null = null;
  private targetTag: string | null = null;
  private startedAt: string | null = null;
  private finishedAt: string | null = null;

  private latestRelease: CoreReleaseInfo | null = null;
  private availableReleases: CoreReleaseInfo[] = [];
  private lastCheckedAt: string | null = null;
  private busy = false;
  private onUpdateSuccess: (() => void) | null = null;

  constructor(
    private readonly cfg: AppConfig,
    private readonly concord: ConcordManager,
    initialOptions?: Partial<CoreUpdaterOptions>
  ) {
    if (initialOptions) {
      this.setOptions(initialOptions);
    }
  }

  setOptions(patch: Partial<CoreUpdaterOptions>): void {
    if (typeof patch.useProxy === 'boolean') {
      this.options.useProxy = patch.useProxy;
    }
    if (typeof patch.githubProxyUrl === 'string') {
      this.options.githubProxyUrl = patch.githubProxyUrl.trim();
    }
  }

  setOnUpdateSuccess(cb: () => void): void {
    this.onUpdateSuccess = cb;
  }

  isBusy(): boolean {
    return this.busy;
  }

  getState(): CoreUpdateState {
    const status = this.concord.getStatus();
    const currentMeta = this.concord.getReleaseMeta();
    const bundledMeta = this.concord.getBundledReleaseMeta();
    const backupMeta = this.concord.getBackupReleaseMeta();
    const updateAvailable = Boolean(
      this.latestRelease &&
        this.latestRelease.downloadUrl &&
        isNewerRelease(currentMeta, status.version, this.latestRelease)
    );

    return {
      phase: this.phase,
      progress: this.progress,
      downloadedBytes: this.downloadedBytes,
      totalBytes: this.totalBytes,
      message: this.message,
      error: this.error,
      targetTag: this.targetTag,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      currentVersion: status.version,
      currentReleaseTag: status.releaseTag,
      currentPublishedAt: status.releasePublishedAt,
      binarySource: status.binarySource,
      bundledReleaseTag: bundledMeta?.tag ?? null,
      hasBackup: this.concord.hasBackupBinary(),
      backupReleaseTag: backupMeta?.tag ?? null,
      latestRelease: this.latestRelease,
      availableReleases: this.availableReleases,
      updateAvailable,
      lastCheckedAt: this.lastCheckedAt,
      supported: Boolean(this.targetSuffix),
      targetAssetSuffix: this.targetSuffix,
    };
  }

  private getActiveProxyPort(): number | null {
    if (!this.options.useProxy) return null;
    if (!this.concord.isRunning()) return null;
    return this.concord.getMixedPort();
  }

  private async fetchTextSmart(
    url: string,
    headers: Record<string, string>,
    timeoutMs = 15_000
  ): Promise<string> {
    const proxyPort = this.getActiveProxyPort();
    if (proxyPort) {
      try {
        const stream = await openUrlStream(url, headers, proxyPort, timeoutMs);
        return await readStreamToText(stream);
      } catch (proxyErr) {
        console.warn(
          `[concord-webui] Upstream request via local proxy failed, falling back to direct:`,
          proxyErr instanceof Error ? proxyErr.message : String(proxyErr)
        );
      }
    }
    const stream = await openUrlStream(url, headers, null, timeoutMs);
    return readStreamToText(stream);
  }

  private async downloadFileSmart(
    url: string,
    destPath: string,
    timeoutMs = 180_000,
    onProgress?: (downloaded: number, total: number) => void
  ): Promise<{ sha256: string; bytes: number }> {
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      Accept: 'application/octet-stream',
    };
    const mirroredUrl = applyGithubProxy(url, this.options.githubProxyUrl);
    const proxyPort = this.getActiveProxyPort();

    // If a custom GitHub mirror is configured, try mirror directly first
    if (mirroredUrl !== url) {
      try {
        const stream = await openUrlStream(mirroredUrl, headers, null, timeoutMs);
        return await writeStreamToFileWithSha256(stream, destPath, onProgress);
      } catch (mirrorErr) {
        console.warn(
          `[concord-webui] Download via GitHub mirror failed, falling back to original URL:`,
          mirrorErr instanceof Error ? mirrorErr.message : String(mirrorErr)
        );
      }
    }

    if (proxyPort) {
      try {
        const stream = await openUrlStream(url, headers, proxyPort, timeoutMs);
        return await writeStreamToFileWithSha256(stream, destPath, onProgress);
      } catch (proxyErr) {
        console.warn(
          `[concord-webui] Download via local proxy failed, falling back to direct:`,
          proxyErr instanceof Error ? proxyErr.message : String(proxyErr)
        );
      }
    }

    const stream = await openUrlStream(url, headers, null, timeoutMs);
    return writeStreamToFileWithSha256(stream, destPath, onProgress);
  }

  private mapRelease(rel: GitHubRelease): CoreReleaseInfo {
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const suffix = this.targetSuffix;
    const matched = suffix
      ? assets.find(
          (a) =>
            a.name.endsWith(suffix) &&
            (!a.state || a.state === 'uploaded')
        )
      : undefined;
    const shaAsset = assets.find((a) => a.name === 'SHA256SUMS');

    return {
      tag: rel.tag_name,
      name: rel.name || rel.tag_name,
      publishedAt: rel.published_at || '',
      htmlUrl: rel.html_url || `https://github.com/concord-net/concord/releases/tag/${encodeURIComponent(rel.tag_name)}`,
      body: (rel.body || '').trim(),
      prerelease: Boolean(rel.prerelease),
      assetName: matched?.name ?? null,
      assetSize: matched?.size ?? null,
      downloadUrl: matched?.browser_download_url ?? null,
      assetDigest: matched?.digest ?? null,
      sha256SumsUrl: shaAsset?.browser_download_url ?? null,
    };
  }

  async checkForUpdates(): Promise<CoreUpdateState> {
    if (this.busy) {
      return this.getState();
    }

    const prevPhase = this.phase;
    if (prevPhase !== 'downloading' && prevPhase !== 'installing') {
      this.phase = 'checking';
      this.message = '正在检查 concord-net/concord 最新版本...';
      this.error = null;
    }

    try {
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      };
      if (process.env.GITHUB_TOKEN) {
        headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
      }

      const raw = await this.fetchTextSmart(UPSTREAM_RELEASES_API, headers, 15_000);
      const parsed = JSON.parse(raw) as GitHubRelease[];
      if (!Array.isArray(parsed)) {
        throw new Error('Unexpected GitHub releases API response');
      }

      const mapped = parsed
        .filter((r) => !r.draft && Boolean(r.tag_name))
        .map((r) => this.mapRelease(r));

      this.availableReleases = mapped;
      this.latestRelease =
        mapped.find((r) => !r.prerelease && Boolean(r.downloadUrl)) ||
        mapped.find((r) => !r.prerelease) ||
        mapped[0] ||
        null;
      this.lastCheckedAt = new Date().toISOString();

      if (!this.busy) {
        this.phase = 'idle';
        this.message = this.latestRelease
          ? `最新上游版本：${this.latestRelease.tag}`
          : '未找到上游发布版本';
        this.error = null;
      }

      return this.getState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.busy) {
        this.phase = 'error';
        this.error = `检查更新失败：${msg}`;
        this.message = this.error;
      }
      throw new Error(msg);
    }
  }

  startUpdateAsync(requestedTag?: string): CoreUpdateState {
    if (this.busy) {
      throw new Error('内核正在更新，请等待完成');
    }
    if (!this.targetSuffix) {
      throw new Error(`当前运行平台 (${process.platform}/${process.arch}) 暂无官方预编译 Concord 二进制`);
    }

    this.busy = true;
    this.phase = 'checking';
    this.progress = 0;
    this.downloadedBytes = 0;
    this.totalBytes = 0;
    this.error = null;
    this.targetTag = requestedTag?.trim() || null;
    this.startedAt = new Date().toISOString();
    this.finishedAt = null;
    this.message = '正在准备更新 Concord 内核...';

    void this.executeUpdate(requestedTag?.trim() || undefined);
    return this.getState();
  }

  async applyUpdateAndWait(requestedTag?: string): Promise<CoreUpdateState> {
    if (this.busy) {
      throw new Error('内核正在更新');
    }
    if (!this.targetSuffix) {
      throw new Error(`Unsupported platform ${process.platform}/${process.arch}`);
    }

    this.busy = true;
    this.phase = 'checking';
    this.progress = 0;
    this.downloadedBytes = 0;
    this.totalBytes = 0;
    this.error = null;
    this.targetTag = requestedTag?.trim() || null;
    this.startedAt = new Date().toISOString();
    this.finishedAt = null;
    this.message = '正在准备更新 Concord 内核...';

    await this.executeUpdate(requestedTag?.trim() || undefined);
    return this.getState();
  }

  private async executeUpdate(requestedTag?: string): Promise<void> {
    const binDir = this.concord.managedBinDir;
    fs.mkdirSync(binDir, { recursive: true });
    const tempFile = path.join(
      binDir,
      `.concord-download-${Date.now()}${process.platform === 'win32' ? '.exe' : ''}`
    );

    const hadManagedBefore = fs.existsSync(this.concord.managedBinaryPath);
    const prevManagedMeta = this.concord.getManagedReleaseMeta();
    const wasRunning = this.concord.isRunning();
    let stoppedForSwap = false;
    let swappedIntoPlace = false;

    try {
      // 1. Resolve target release
      this.phase = 'checking';
      this.message = requestedTag
        ? `正在获取 Concord ${requestedTag} 发布信息...`
        : '正在获取 Concord 最新发布信息...';

      if (
        this.availableReleases.length === 0 ||
        !this.latestRelease ||
        (requestedTag && !this.availableReleases.some((r) => r.tag === requestedTag))
      ) {
        const headers: Record<string, string> = {
          'User-Agent': USER_AGENT,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        };
        if (process.env.GITHUB_TOKEN) {
          headers['Authorization'] = `Bearer ${process.env.GITHUB_TOKEN}`;
        }
        const raw = await this.fetchTextSmart(UPSTREAM_RELEASES_API, headers, 15_000);
        const parsed = JSON.parse(raw) as GitHubRelease[];
        if (Array.isArray(parsed)) {
          const mapped = parsed.filter((r) => !r.draft && Boolean(r.tag_name)).map((r) => this.mapRelease(r));
          this.availableReleases = mapped;
          this.latestRelease =
            mapped.find((r) => !r.prerelease && Boolean(r.downloadUrl)) ||
            mapped.find((r) => !r.prerelease) ||
            mapped[0] ||
            null;
          this.lastCheckedAt = new Date().toISOString();
        }
      }

      const targetRelease = requestedTag
        ? this.availableReleases.find((r) => r.tag === requestedTag)
        : this.latestRelease;

      if (!targetRelease) {
        throw new Error(requestedTag ? `未找到版本 ${requestedTag}` : '未能获取到上游发布版本');
      }
      if (!targetRelease.downloadUrl || !targetRelease.assetName) {
        throw new Error(`版本 ${targetRelease.tag} 暂未包含适配 ${this.targetSuffix} 的二进制文件`);
      }

      this.targetTag = targetRelease.tag;
      this.totalBytes = targetRelease.assetSize || 0;

      // 2. Download binary with progress & streaming SHA-256
      this.phase = 'downloading';
      this.message = `正在下载 ${targetRelease.assetName}...`;
      console.log(`[concord-webui] Downloading Concord ${targetRelease.tag}: ${targetRelease.downloadUrl}`);

      const { sha256: actualSha, bytes } = await this.downloadFileSmart(
        targetRelease.downloadUrl,
        tempFile,
        240_000,
        (downloaded, total) => {
          this.downloadedBytes = downloaded;
          const denom = total || targetRelease.assetSize || 0;
          this.totalBytes = denom;
          this.progress = denom > 0 ? Math.min(99, Math.round((downloaded / denom) * 100)) : 0;
        }
      );

      this.downloadedBytes = bytes;
      this.progress = 100;

      // 3. Verify SHA-256 checksum
      this.phase = 'verifying';
      this.message = '正在校验二进制文件 SHA-256 完整性...';

      let expectedSha: string | null = null;
      if (targetRelease.sha256SumsUrl) {
        try {
          const shaUrl = applyGithubProxy(targetRelease.sha256SumsUrl, this.options.githubProxyUrl);
          let sumsText: string;
          if (shaUrl !== targetRelease.sha256SumsUrl) {
            try {
              const stream = await openUrlStream(shaUrl, { 'User-Agent': USER_AGENT }, null, 15_000);
              sumsText = await readStreamToText(stream);
            } catch {
              sumsText = await this.fetchTextSmart(
                targetRelease.sha256SumsUrl,
                { 'User-Agent': USER_AGENT },
                15_000
              );
            }
          } else {
            sumsText = await this.fetchTextSmart(
              targetRelease.sha256SumsUrl,
              { 'User-Agent': USER_AGENT },
              15_000
            );
          }
          for (const rawLine of sumsText.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
            if (match && match[2].trim() === targetRelease.assetName) {
              expectedSha = match[1].toLowerCase();
              break;
            }
          }
        } catch (err) {
          console.warn(
            '[concord-webui] Could not fetch SHA256SUMS, checking GitHub asset digest:',
            err instanceof Error ? err.message : String(err)
          );
        }
      }
      if (!expectedSha && targetRelease.assetDigest?.startsWith('sha256:')) {
        expectedSha = targetRelease.assetDigest.slice('sha256:'.length).toLowerCase();
      }
      if (expectedSha && actualSha.toLowerCase() !== expectedSha) {
        throw new Error(
          `SHA-256 校验失败（期望 ${expectedSha.slice(0, 12)}...，实际 ${actualSha.slice(0, 12)}...）`
        );
      }

      // 4. Test new binary before touching active process
      this.phase = 'testing';
      this.message = '正在验证新内核可执行性与版本信息...';
      if (process.platform !== 'win32') {
        fs.chmodSync(tempFile, 0o755);
      }
      let detectedVersion = targetRelease.tag;
      try {
        const { stdout, stderr } = await execFileAsync(tempFile, ['--version'], { timeout: 8000 });
        const line = (stdout || stderr || '').trim().split(/\r?\n/)[0];
        if (line) detectedVersion = line;
      } catch (err) {
        throw new Error(
          `新下载的内核无法执行：${err instanceof Error ? err.message : String(err)}`
        );
      }

      // Optional config compatibility check: only block if current binary validates OK but new binary fails
      if (fs.existsSync(this.concord.configFilePath)) {
        const currentValid = await this.checkBinaryConfigQuiet(this.concord.getActiveBinaryPath());
        if (currentValid) {
          const newValid = await this.checkBinaryConfigQuiet(tempFile);
          if (!newValid) {
            throw new Error('新版本内核未通过当前 config.yaml 校验，已中止更新');
          }
        }
      }

      // 5. Install atomically with backup
      this.phase = 'installing';
      this.message = '正在备份旧版本并切换内核二进制...';

      if (wasRunning) {
        await this.concord.stop();
        stoppedForSwap = true;
      }

      const managedBin = this.concord.managedBinaryPath;
      const backupBin = this.concord.backupBinaryPath;

      if (hadManagedBefore && fs.existsSync(managedBin)) {
        fs.copyFileSync(managedBin, backupBin);
        if (process.platform !== 'win32') {
          fs.chmodSync(backupBin, 0o755);
        }
        if (prevManagedMeta) {
          fs.writeFileSync(
            this.concord.backupMetaPath,
            JSON.stringify(prevManagedMeta, null, 2),
            'utf-8'
          );
        }
      } else if (fs.existsSync(this.cfg.concordBin)) {
        // Backup bundled binary metadata/copy if switching from bundled for the first time
        const bundledMeta = this.concord.getBundledReleaseMeta();
        if (bundledMeta) {
          fs.writeFileSync(
            this.concord.backupMetaPath,
            JSON.stringify(bundledMeta, null, 2),
            'utf-8'
          );
        }
      }

      fs.renameSync(tempFile, managedBin);
      if (process.platform !== 'win32') {
        fs.chmodSync(managedBin, 0o755);
      }

      const nextMeta: CoreReleaseMeta = {
        tag: targetRelease.tag,
        name: targetRelease.name,
        publishedAt: targetRelease.publishedAt,
        htmlUrl: targetRelease.htmlUrl,
        assetName: targetRelease.assetName,
        sha256: actualSha,
        installedAt: new Date().toISOString(),
        pinned: Boolean(requestedTag),
      };
      fs.writeFileSync(this.concord.managedMetaPath, JSON.stringify(nextMeta, null, 2), 'utf-8');
      swappedIntoPlace = true;

      await this.concord.reloadBinarySelection();

      // 6. Restart & verify health (rollback automatically if startup fails)
      if (wasRunning) {
        this.phase = 'restarting';
        this.message = `正在启动 Concord ${targetRelease.tag}...`;
        const started = await this.concord.start();
        if (!started.running) {
          throw new Error(started.lastError || '新内核启动后立即退出');
        }
      }

      this.phase = 'success';
      this.message = `已更新至 ${targetRelease.tag} (${detectedVersion})`;
      this.finishedAt = new Date().toISOString();
      this.onUpdateSuccess?.();
      console.log(`[concord-webui] Successfully updated Concord core to ${targetRelease.tag}`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`[concord-webui] Concord core update failed: ${errMsg}`);

      fs.rmSync(tempFile, { force: true });

      if (swappedIntoPlace) {
        this.phase = 'rolling_back';
        this.message = '新内核启动失败，正在回滚到上一版本...';
        try {
          await this.concord.stop();
          if (hadManagedBefore && fs.existsSync(this.concord.backupBinaryPath)) {
            fs.copyFileSync(this.concord.backupBinaryPath, this.concord.managedBinaryPath);
            if (process.platform !== 'win32') {
              fs.chmodSync(this.concord.managedBinaryPath, 0o755);
            }
            if (prevManagedMeta) {
              fs.writeFileSync(
                this.concord.managedMetaPath,
                JSON.stringify(prevManagedMeta, null, 2),
                'utf-8'
              );
            }
          } else {
            fs.rmSync(this.concord.managedBinaryPath, { force: true });
            fs.rmSync(this.concord.managedMetaPath, { force: true });
          }
          await this.concord.reloadBinarySelection();
          if (wasRunning) {
            await this.concord.start();
          }
          this.error = `${errMsg}（已自动回滚到上一版本）`;
        } catch (rollbackErr) {
          this.error = `${errMsg}；回滚失败：${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`;
        }
      } else {
        if (stoppedForSwap && wasRunning && !this.concord.isRunning()) {
          try {
            await this.concord.start();
          } catch {
            // best-effort recovery of original binary
          }
        }
        this.error = errMsg;
      }

      this.phase = 'error';
      this.message = this.error;
      this.finishedAt = new Date().toISOString();
    } finally {
      this.busy = false;
    }
  }

  async rollback(target: 'backup' | 'bundled' = 'backup'): Promise<CoreUpdateState> {
    if (this.busy) {
      throw new Error('内核正在更新，暂时无法回滚');
    }

    this.busy = true;
    this.phase = 'rolling_back';
    this.error = null;
    this.startedAt = new Date().toISOString();
    this.finishedAt = null;

    const wasRunning = this.concord.isRunning();

    try {
      if (target === 'bundled') {
        this.message = '正在恢复至镜像内置 Concord 内核...';
        if (wasRunning) await this.concord.stop();
        fs.rmSync(this.concord.managedBinaryPath, { force: true });
        fs.rmSync(this.concord.managedMetaPath, { force: true });
      } else {
        if (!fs.existsSync(this.concord.backupBinaryPath)) {
          throw new Error('未找到上一版本的备份二进制');
        }
        this.message = '正在回滚至上一版本 Concord 内核...';
        if (wasRunning) await this.concord.stop();
        fs.copyFileSync(this.concord.backupBinaryPath, this.concord.managedBinaryPath);
        if (process.platform !== 'win32') {
          fs.chmodSync(this.concord.managedBinaryPath, 0o755);
        }
        if (fs.existsSync(this.concord.backupMetaPath)) {
          fs.copyFileSync(this.concord.backupMetaPath, this.concord.managedMetaPath);
        }
      }

      await this.concord.reloadBinarySelection();
      if (wasRunning) {
        await this.concord.start();
      }

      const st = this.concord.getStatus();
      this.phase = 'success';
      this.message =
        target === 'bundled'
          ? `已恢复至镜像内置内核 (${st.releaseTag || st.version || 'bundled'})`
          : `已回滚到上一版本内核 (${st.releaseTag || st.version || 'backup'})`;
      this.finishedAt = new Date().toISOString();
      return this.getState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.phase = 'error';
      this.error = msg;
      this.message = `回滚失败：${msg}`;
      this.finishedAt = new Date().toISOString();
      throw new Error(msg);
    } finally {
      this.busy = false;
    }
  }

  private async checkBinaryConfigQuiet(binPath: string): Promise<boolean> {
    try {
      await execFileAsync(
        binPath,
        ['-t', '-d', this.cfg.concordHome, '-c', this.concord.configFilePath],
        { timeout: 12_000 }
      );
      return true;
    } catch {
      return false;
    }
  }
}
