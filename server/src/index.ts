import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { loadConfig } from './config.js';
import { ConcordManager } from './concord.js';
import { ProfileStore } from './profiles.js';
import { attachConcordWsProxy, createConcordHttpProxy } from './proxy.js';

async function main() {
  const cfg = loadConfig();
  fs.mkdirSync(cfg.dataDir, { recursive: true });

  const concord = new ConcordManager(cfg);
  await concord.init();

  const profiles = new ProfileStore(cfg, concord);

  if (cfg.autoStart && concord.getStatus().binaryAvailable) {
    await concord.start();
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'concord-webui' });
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
    if (token === cfg.webAuthToken || queryToken === cfg.webAuthToken) {
      next();
      return;
    }
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid or missing web access token' });
  });

  // Core lifecycle & status
  app.get('/api/system/status', (_req, res) => {
    const activeProfile = profiles.getActive();
    res.json({
      ...concord.getStatus(),
      activeProfileId: activeProfile?.id ?? null,
      activeProfileName: activeProfile?.name ?? null,
      authRequired: Boolean(cfg.webAuthToken),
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

  app.post('/api/profiles/import-url', async (req, res) => {
    try {
      const { url, name, activate } = req.body || {};
      const created = await profiles.importFromUrl(String(url || ''), typeof name === 'string' ? name : undefined);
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
      const { name, url, content } = req.body || {};
      const updated = await profiles.update(req.params.id, { name, url, content });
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
