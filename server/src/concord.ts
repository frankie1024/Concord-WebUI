import { ChildProcess, execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import yaml from 'js-yaml';
import type { AppConfig } from './config.js';

const execFileAsync = promisify(execFile);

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
}

export interface ValidateResult {
  valid: boolean;
  engine: 'concord' | 'yaml-only';
  output: string;
  warnings: string[];
}

export const DEFAULT_STARTER_CONFIG = `# Concord (FlClash Rust Core) Default Configuration
mixed-port: 7890
allow-lan: true
bind-address: "*"
ipv6: true
mode: rule
log-level: info
tcp-concurrent: true
external-controller: 0.0.0.0:9090

dns:
  enable: true
  ipv6: true
  enhanced-mode: fake-ip
  nameserver:
    - 223.5.5.5
    - 119.29.29.29

proxies: []

proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - DIRECT

rules:
  - MATCH,DIRECT
`;

export class ConcordManager {
  private child: ChildProcess | null = null;
  private startedAt: Date | null = null;
  private lastExitCode: number | null = null;
  private lastError: string | null = null;
  private recentOutput: string[] = [];
  private binaryAvailable = false;
  private version: string | null = null;
  private activeControllerHost = '127.0.0.1';
  private activeControllerPort = 9090;
  private activeSecret = '';
  private stopping = false;
  private restartTimer: NodeJS.Timeout | null = null;
  private consecutiveFailures = 0;

  constructor(private readonly cfg: AppConfig) {
    fs.mkdirSync(this.cfg.concordHome, { recursive: true });
    this.parseControllerSpec(this.cfg.concordController);
    this.activeSecret = this.cfg.concordSecret;
  }

  async init(): Promise<void> {
    this.binaryAvailable = await this.detectBinary();
    if (this.binaryAvailable) {
      this.version = await this.detectVersion();
    }
    this.syncRuntimeControllerFromDisk();
  }

  get configFilePath(): string {
    return path.join(this.cfg.concordHome, 'config.yaml');
  }

  getUpstreamBaseUrl(): string {
    return `http://${this.activeControllerHost}:${this.activeControllerPort}`;
  }

  getUpstreamWsBaseUrl(): string {
    return `ws://${this.activeControllerHost}:${this.activeControllerPort}`;
  }

  getUpstreamSecret(): string {
    return this.activeSecret;
  }

  getMixedPort(): number {
    if (!fs.existsSync(this.configFilePath)) return 7890;
    try {
      const loaded = yaml.load(fs.readFileSync(this.configFilePath, 'utf-8'));
      if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
        const obj = loaded as Record<string, unknown>;
        const mixedPort = Number(obj['mixed-port']);
        if (Number.isFinite(mixedPort) && mixedPort > 0) {
          return mixedPort;
        }
        const httpPort = Number(obj['port']);
        if (Number.isFinite(httpPort) && httpPort > 0) {
          return httpPort;
        }
      }
    } catch {
      // fallback
    }
    return 7890;
  }

  isRunning(): boolean {
    return this.child !== null && !this.child.killed;
  }

  getStatus(): CoreStatus {
    const running = this.isRunning();
    const uptimeSeconds =
      running && this.startedAt ? Math.floor((Date.now() - this.startedAt.getTime()) / 1000) : 0;

    return {
      managed: true,
      binaryAvailable: this.binaryAvailable,
      binaryPath: this.cfg.concordBin,
      version: this.version,
      running,
      pid: running && this.child?.pid ? this.child.pid : null,
      startedAt: running && this.startedAt ? this.startedAt.toISOString() : null,
      uptimeSeconds,
      controllerAddress: `${this.activeControllerHost}:${this.activeControllerPort}`,
      hasSecret: Boolean(this.activeSecret),
      lastExitCode: this.lastExitCode,
      lastError: this.lastError,
      recentOutput: [...this.recentOutput],
      platform: process.platform,
      arch: process.arch,
    };
  }

  ensureConfigFileExists(): void {
    if (!fs.existsSync(this.configFilePath)) {
      const effective = this.prepareEffectiveConfig(DEFAULT_STARTER_CONFIG, true);
      fs.writeFileSync(this.configFilePath, effective, 'utf-8');
    } else {
      this.syncRuntimeControllerFromDisk();
    }
  }

  prepareEffectiveConfig(rawYaml: string, applyRuntimeState = false): string {
    let parsed: Record<string, unknown> = {};
    try {
      const loaded = yaml.load(rawYaml);
      if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
        parsed = { ...(loaded as Record<string, unknown>) };
      }
    } catch {
      // Keep raw yaml as-is if unparseable; Concord will report the exact error.
      return rawYaml;
    }

    const desiredController = this.cfg.concordController || '0.0.0.0:9090';
    parsed['external-controller'] = desiredController;

    if (this.cfg.concordSecret) {
      parsed['secret'] = this.cfg.concordSecret;
    }

    if (applyRuntimeState) {
      this.parseControllerSpec(desiredController);
      if (this.cfg.concordSecret) {
        this.activeSecret = this.cfg.concordSecret;
      } else if (typeof parsed['secret'] === 'string') {
        this.activeSecret = parsed['secret'];
      } else {
        this.activeSecret = '';
      }
    }

    return yaml.dump(parsed, {
      lineWidth: -1,
      noRefs: true,
      quotingType: '"',
    });
  }

  writeActiveConfig(rawYaml: string): void {
    const effective = this.prepareEffectiveConfig(rawYaml, true);
    fs.mkdirSync(this.cfg.concordHome, { recursive: true });
    fs.writeFileSync(this.configFilePath, effective, 'utf-8');
  }

  async validateConfig(rawYaml: string): Promise<ValidateResult> {
    try {
      const loaded = yaml.load(rawYaml);
      if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
        return {
          valid: false,
          engine: 'yaml-only',
          output: 'Configuration must be a valid YAML mapping object.',
          warnings: [],
        };
      }
    } catch (err) {
      return {
        valid: false,
        engine: 'yaml-only',
        output: err instanceof Error ? err.message : String(err),
        warnings: [],
      };
    }

    if (!this.binaryAvailable) {
      return {
        valid: true,
        engine: 'yaml-only',
        output: 'YAML syntax is valid (Concord binary not present in current environment).',
        warnings: ['Concord binary not detected locally; full core schema check will run inside Docker/Linux.'],
      };
    }

    const tmpFile = path.join(os.tmpdir(), `concord-validate-${Date.now()}-${Math.random().toString(36).slice(2)}.yaml`);
    try {
      fs.writeFileSync(tmpFile, this.prepareEffectiveConfig(rawYaml), 'utf-8');
      const { stdout, stderr } = await execFileAsync(
        this.cfg.concordBin,
        ['-t', '-d', this.cfg.concordHome, '-c', tmpFile],
        { timeout: 15000 }
      );
      const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
      const warnings = combined
        .split(/\r?\n/)
        .filter((line) => /warn/i.test(line))
        .slice(0, 20);
      return {
        valid: true,
        engine: 'concord',
        output: combined || 'Concord configuration check passed.',
        warnings,
      };
    } catch (err: unknown) {
      const execErr = err as { stdout?: string; stderr?: string; message?: string };
      const combined = [execErr.stdout, execErr.stderr, execErr.message].filter(Boolean).join('\n').trim();
      return {
        valid: false,
        engine: 'concord',
        output: combined || 'Concord validation failed.',
        warnings: [],
      };
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  }

  async start(isAutoRestart = false): Promise<CoreStatus> {
    if (this.isRunning()) {
      return this.getStatus();
    }
    if (!isAutoRestart) {
      this.consecutiveFailures = 0;
    }
    if (!this.binaryAvailable) {
      this.binaryAvailable = await this.detectBinary();
      if (!this.binaryAvailable) {
        this.lastError = `Concord binary not found at "${this.cfg.concordBin}".`;
        return this.getStatus();
      }
      this.version = await this.detectVersion();
    }

    this.ensureConfigFileExists();
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.stopping = false;
    this.lastError = null;
    this.lastExitCode = null;
    const startMsg = `[concord-webui] Starting Concord: ${this.cfg.concordBin} run -d ${this.cfg.concordHome} -c ${this.configFilePath}`;
    console.log(startMsg);
    this.pushOutput(startMsg);

    const proc = spawn(
      this.cfg.concordBin,
      ['run', '-d', this.cfg.concordHome, '-c', this.configFilePath],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      }
    );

    this.child = proc;
    this.startedAt = new Date();

    const attachLineStream = (
      stream: NodeJS.ReadableStream | null,
      target: NodeJS.WriteStream
    ) => {
      if (!stream) return;
      const decoder = new StringDecoder('utf8');
      let buffer = '';
      stream.on('data', (chunk: Buffer) => {
        buffer += decoder.write(chunk);
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          target.write(`${line}\n`);
          this.pushOutput(line);
        }
      });
      stream.on('end', () => {
        const tail = (buffer + decoder.end()).trim();
        if (tail) {
          target.write(`${tail}\n`);
          this.pushOutput(tail);
        }
      });
    };

    attachLineStream(proc.stdout, process.stdout);
    attachLineStream(proc.stderr, process.stderr);

    proc.on('error', (err) => {
      this.lastError = err.message;
      console.error(`[concord-webui] Concord process error: ${err.message}`);
      this.pushOutput(`[error] ${err.message}`);
      if (this.child === proc) {
        this.child = null;
        this.startedAt = null;
      }
    });

    proc.on('exit', (code, signal) => {
      this.lastExitCode = code;
      const runDurationMs = this.startedAt ? Date.now() - this.startedAt.getTime() : 0;
      const exitMsg = `[concord-webui] Concord exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
      console.warn(exitMsg);
      this.pushOutput(exitMsg);
      if (this.child === proc) {
        this.child = null;
        this.startedAt = null;
      }
      if (!this.stopping && code !== 0) {
        this.lastError = `Concord exited unexpectedly with code ${code ?? signal}`;
        if (runDurationMs > 30_000) {
          this.consecutiveFailures = 0;
        }
        this.consecutiveFailures += 1;
        if (this.consecutiveFailures <= 5) {
          const delayMs = Math.min(30_000, this.consecutiveFailures * 3000);
          const retryMsg = `[concord-webui] Scheduling auto-restart in ${delayMs / 1000}s (attempt ${this.consecutiveFailures}/5)...`;
          console.warn(retryMsg);
          this.pushOutput(retryMsg);
          this.restartTimer = setTimeout(() => {
            this.restartTimer = null;
            if (!this.stopping && !this.isRunning()) {
              void this.start(true);
            }
          }, delayMs);
        }
      }
    });

    await this.waitBrieflyForReady(1500);
    return this.getStatus();
  }

  async stop(): Promise<CoreStatus> {
    this.stopping = true;
    this.consecutiveFailures = 0;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (!this.child) {
      return this.getStatus();
    }

    const proc = this.child;
    console.log('[concord-webui] Stopping Concord process...');
    this.pushOutput('[concord-webui] Stopping Concord process...');

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        done();
      }, 4000);

      proc.once('exit', () => {
        clearTimeout(timer);
        done();
      });

      try {
        proc.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        done();
      }
    });

    this.child = null;
    this.startedAt = null;
    return this.getStatus();
  }

  async restart(): Promise<CoreStatus> {
    await this.stop();
    return this.start();
  }

  private async waitBrieflyForReady(maxMs: number): Promise<void> {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline && this.isRunning()) {
      try {
        const headers: Record<string, string> = {};
        if (this.activeSecret) {
          headers['Authorization'] = `Bearer ${this.activeSecret}`;
        }
        const res = await fetch(`${this.getUpstreamBaseUrl()}/version`, {
          headers,
          signal: AbortSignal.timeout(400),
        });
        if (res.ok) {
          return;
        }
      } catch {
        // wait and retry
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  private syncRuntimeControllerFromDisk(): void {
    if (!fs.existsSync(this.configFilePath)) return;
    try {
      const content = fs.readFileSync(this.configFilePath, 'utf-8');
      const loaded = yaml.load(content);
      if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
        const obj = loaded as Record<string, unknown>;
        if (typeof obj['external-controller'] === 'string' && obj['external-controller'].trim()) {
          this.parseControllerSpec(obj['external-controller'].trim());
        }
        if (typeof obj['secret'] === 'string') {
          this.activeSecret = obj['secret'];
        }
      }
    } catch {
      // ignore parse errors
    }
  }

  private parseControllerSpec(spec: string): void {
    const cleaned = spec.replace(/^https?:\/\//i, '').trim();
    if (cleaned.startsWith(':')) {
      const port = Number(cleaned.slice(1));
      this.activeControllerHost = '127.0.0.1';
      if (Number.isFinite(port) && port > 0) this.activeControllerPort = port;
      return;
    }
    const lastColon = cleaned.lastIndexOf(':');
    if (lastColon === -1) return;
    const rawHost = cleaned.slice(0, lastColon).replace(/^\[|\]$/g, '');
    const port = Number(cleaned.slice(lastColon + 1));
    if (rawHost === '0.0.0.0' || rawHost === '::' || rawHost === '*' || rawHost === '') {
      this.activeControllerHost = '127.0.0.1';
    } else {
      this.activeControllerHost = rawHost;
    }
    if (Number.isFinite(port) && port > 0) {
      this.activeControllerPort = port;
    }
  }

  private async detectBinary(): Promise<boolean> {
    if (path.isAbsolute(this.cfg.concordBin)) {
      return fs.existsSync(this.cfg.concordBin);
    }
    try {
      await execFileAsync(this.cfg.concordBin, ['--version'], { timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }

  private async detectVersion(): Promise<string | null> {
    try {
      const { stdout, stderr } = await execFileAsync(this.cfg.concordBin, ['--version'], { timeout: 3000 });
      const text = (stdout || stderr || '').trim();
      return text.split(/\r?\n/)[0] || null;
    } catch {
      return null;
    }
  }

  private pushOutput(line: string): void {
    const timestamp = new Date().toISOString().slice(11, 19);
    this.recentOutput.push(`[${timestamp}] ${line}`);
    if (this.recentOutput.length > 120) {
      this.recentOutput.splice(0, this.recentOutput.length - 120);
    }
  }
}
