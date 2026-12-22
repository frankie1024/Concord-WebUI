import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { loadConfig } from './config.js';
import { ConcordManager } from './concord.js';
import { ProfileStore } from './profiles.js';
import { attachConcordWsProxy, createConcordHttpProxy, safeTokenEquals } from './proxy.js';
import { SettingsStore } from './settings.js';
import { runNetCheck } from './tools.js';
import { CoreUpdater } from './updater.js';

function loadAppVersion(): string {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const pkgPath = path.resolve(dir, '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version || '0.1.3';
  } catch {
    return '0.1.3';
  }
}

const APP_VERSION = loadAppVersion();

async function main() {
  const cfg = loadConfig();
  fs.mkdirSync(cfg.dataDir, { recursive: true });

  const concord = new ConcordManager(cfg);
  await concord.init();

  const profiles = new ProfileStore(cfg, concord);
  const updater = new CoreUpdater(cfg, concord);
  const settingsStore = new SettingsStore(cfg, profiles, updater);

  if (cfg.autoStart && concord.getStatus().binaryAvailable) {
    await concord.start();
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'concord-webui', version: APP_VERSION });
  });

  // Optional auth guard for all /api/* routes when WEB_AUTH_TOKEN is configured
  app.use('/api', (req, res, next) => {
    if (!cfg.webAuthToken) {
      next();
      return;
    }
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const queryToken = typeof req.query.web_token === 'string' ? req.query.web_token : '';
    if (safeTokenEquals(token, cfg.webAuthToken) || safeTokenEquals(queryToken, cfg.webAuthToken)) {
      next();
      return;
    }
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid or missing web access token' });
  });

  // Core lifecycle & status
  const detectLanIp = (): string | null => {
    const nets = os.networkInterfaces();
    const candidates: string[] = [];
    for (const entries of Object.values(nets)) {
      if (!entries) continue;
      for (const addr of entries) {
        if (addr.family === 'IPv4' && !addr.internal) {
          candidates.push(addr.address);
        }
      }
    }
    return (
      candidates.find((ip) => ip.startsWith('192.168.') || ip.startsWith('10.')) ||
      candidates[0] ||
      null
    );
  };

  const detectEnvironmentCapabilities = () => {
    const inDocker = fs.existsSync('/.dockerenv');
    const hasTunDevice = process.platform === 'linux' && fs.existsSync('/dev/net/tun');
    let hasNetAdmin = false;
    if (process.platform === 'linux') {
      try {
        const statusText = fs.readFileSync('/proc/self/status', 'utf-8');
        const match = statusText.match(/^CapEff:\s*([0-9a-fA-F]+)/m);
        if (match?.[1]) {
          const capEff = BigInt(`0x${match[1]}`);
          hasNetAdmin = (capEff & (1n << 12n)) !== 0n; // CAP_NET_ADMIN = bit 12
        }
      } catch {
        // ignore if /proc is unavailable
      }
    }
    return {
      inDocker,
      hasTunDevice,
      hasNetAdmin,
      tunAvailable: hasTunDevice && hasNetAdmin,
      managedController: cfg.concordController,
      hasEnvSecret: Boolean(cfg.concordSecret),
    };
  };

  app.get('/api/system/status', (_req, res) => {
    const activeProfile = profiles.getActive();
    const updateState = updater.getState();
    res.json({
      ...concord.getStatus(),
      activeProfileId: activeProfile?.id ?? null,
      activeProfileName: activeProfile?.name ?? null,
      activeProfileType: activeProfile?.type ?? null,
      activeProfileUpdatedAt: activeProfile?.updatedAt ?? null,
      activeProfileProxyCount: activeProfile?.proxyCount ?? 0,
      activeProfileRuleCount: activeProfile?.ruleCount ?? 0,
      lanIp: detectLanIp(),
      serverMemoryBytes: process.memoryUsage().rss,
      authRequired: Boolean(cfg.webAuthToken),
      appVersion: APP_VERSION,
      capabilities: detectEnvironmentCapabilities(),
      coreUpdateAvailable: updateState.updateAvailable,
      latestCoreTag: updateState.latestRelease?.tag ?? null,
      coreUpdatePhase: updateState.phase,
    });
  });

  app.post('/api/core/start', async (_req, res) => {
    try {
      const status = await concord.start();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/core/stop', async (_req, res) => {
    try {
      const status = await concord.stop();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/core/restart', async (_req, res) => {
    try {
      const status = await concord.restart();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/core/validate', async (req, res) => {
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    if (!content.trim()) {
      res.status(400).json({ error: 'YAML content is required' });
      return;
    }
    const result = await concord.validateConfig(content);
    res.json(result);
  });

  // Core Update System (check upstream, download/verify/hot-swap, rollback)
  app.get('/api/core/update/status', (_req, res) => {
    res.json(updater.getState());
  });

  app.post('/api/core/update/check', async (_req, res) => {
    try {
      const state = await updater.checkForUpdates();
      settingsStore.recordCoreCheck(state.lastCheckedAt || new Date().toISOString());
      res.json(state);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : String(err),
        state: updater.getState(),
      });
    }
  });

  app.post('/api/core/update/apply', (req, res) => {
    try {
      const tag = typeof req.body?.tag === 'string' ? req.body.tag : undefined;
      const state = updater.startUpdateAsync(tag);
      res.status(202).json(state);
    } catch (err) {
      res.status(409).json({
        error: err instanceof Error ? err.message : String(err),
        state: updater.getState(),
      });
    }
  });

  app.post('/api/core/update/rollback', async (req, res) => {
    try {
      const target = req.body?.target === 'bundled' ? 'bundled' : 'backup';
      const state = await updater.rollback(target);
      res.json(state);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
        state: updater.getState(),
      });
    }
  });

  // Profile & Subscription Management
  app.get('/api/profiles', (_req, res) => {
    res.json({ profiles: profiles.list() });
  });

  app.get('/api/profiles/:id/content', (req, res) => {
    try {
      const content = profiles.getContent(req.params.id);
      res.json({ id: req.params.id, content });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/profiles/:id/runtime', (req, res) => {
    try {
      const runtime = profiles.getRuntimeContent(req.params.id);
      res.json({ id: req.params.id, ...runtime });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/profiles/:id/override/preview', async (req, res) => {
    try {
      const { override, validate } = req.body || {};
      const runtime = profiles.getRuntimeContent(req.params.id, override);
      const validation = validate ? await concord.validateConfig(runtime.content) : undefined;
      res.json({ id: req.params.id, ...runtime, validation });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/profiles/:id/export', (req, res) => {
    try {
      const meta = profiles.getById(req.params.id);
      if (!meta) {
        res.status(404).json({ error: 'Profile not found' });
        return;
      }
      const kind = req.query.kind === 'runtime' ? 'runtime' : 'raw';
      const content =
        kind === 'runtime'
          ? profiles.getRuntimeContent(req.params.id).content
          : profiles.getContent(req.params.id);
      const safeBase = (meta.name || meta.id).replace(/[\\/:*?"<>|]+/g, '_').trim() || meta.id;
      const filename = kind === 'runtime' ? `${safeBase}.runtime.yaml` : `${safeBase}.yaml`;
      res.setHeader('Content-Type', 'text/yaml; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.send(content);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/profiles/import-url', async (req, res) => {
    try {
      const { url, name, activate, autoUpdate, autoUpdateDurationMinutes } = req.body || {};
      const created = await profiles.importFromUrl(
        String(url || ''),
        typeof name === 'string' ? name : undefined,
        {
          autoUpdate: typeof autoUpdate === 'boolean' ? autoUpdate : undefined,
          autoUpdateDurationMinutes:
            typeof autoUpdateDurationMinutes === 'number' ? autoUpdateDurationMinutes : undefined,
        }
      );
      if (activate) {
        await profiles.activate(created.id);
      }
      res.status(201).json({ profile: profiles.getById(created.id) || created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/profiles/create', async (req, res) => {
    try {
      const { name, content, activate } = req.body || {};
      const created = profiles.createFromContent(String(name || ''), String(content || ''));
      if (activate) {
        await profiles.activate(created.id);
      }
      res.status(201).json({ profile: profiles.getById(created.id) || created });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put('/api/profiles/:id', async (req, res) => {
    try {
      const { name, url, content, autoUpdate, autoUpdateDurationMinutes, override } = req.body || {};
      const updated = await profiles.update(req.params.id, {
        name,
        url,
        content,
        autoUpdate,
        autoUpdateDurationMinutes,
        override,
      });
      res.json({ profile: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/profiles/:id/refresh', async (req, res) => {
    try {
      const updated = await profiles.refresh(req.params.id);
      res.json({ profile: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/profiles/:id/activate', async (req, res) => {
    try {
      const active = await profiles.activate(req.params.id);
      res.json({ profile: active, core: concord.getStatus() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/profiles/:id', (req, res) => {
    try {
      profiles.remove(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Server-side feature settings (e.g. auto-update subscriptions scheduler)
  app.get('/api/settings', (_req, res) => {
    res.json(settingsStore.get());
  });

  app.put('/api/settings', (req, res) => {
    try {
      const updated = settingsStore.update(req.body || {});
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Network & Exit IP connectivity probe (via Concord local proxy)
  app.get('/api/tools/netcheck', async (_req, res) => {
    try {
      const result = await runNetCheck(concord);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Reverse proxy to Concord REST API (/api/concord/*)
  app.use('/api/concord', createConcordHttpProxy(concord));

  // Static WebUI hosting
  if (fs.existsSync(cfg.webDistDir)) {
    app.use(express.static(cfg.webDistDir, { index: false }));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Not Found' });
        return;
      }
      res.sendFile(path.join(cfg.webDistDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.status(200).send('Concord WebUI server is running. Build web/dist to serve the WebUI.');
    });
  }

  const server = http.createServer(app);
  attachConcordWsProxy(server, concord, cfg.webAuthToken);

  server.listen(cfg.webPort, cfg.webHost, () => {
    console.log(`[concord-webui] Listening on http://${cfg.webHost}:${cfg.webPort}`);
    console.log(`[concord-webui] Data dir: ${cfg.dataDir} | Concord home: ${cfg.concordHome}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[concord-webui] Received ${signal}, shutting down...`);
    profiles.stop();
    settingsStore.stop();
    await concord.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[concord-webui] Fatal startup error:', err);
  process.exit(1);
});
