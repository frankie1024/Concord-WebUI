import crypto from 'node:crypto';
import http from 'node:http';
import type { Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import type { ConcordManager } from './concord.js';

export function safeTokenEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createConcordHttpProxy(concord: ConcordManager) {
  return async (req: Request, res: Response): Promise<void> => {
    const upstreamPath = req.originalUrl.replace(/^\/api\/concord/, '') || '/';
    const targetUrl = new URL(upstreamPath, concord.getUpstreamBaseUrl());
    targetUrl.searchParams.delete('web_token');

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (['host', 'connection', 'content-length', 'authorization'].includes(lower)) continue;
      if (typeof v === 'string') headers[k] = v;
      else if (Array.isArray(v)) headers[k] = v.join(', ');
    }

    const secret = concord.getUpstreamSecret();
    if (secret) {
      headers['Authorization'] = `Bearer ${secret}`;
    }

    const proxyReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: Number(targetUrl.port) || 80,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: req.method,
        headers,
      },
      (proxyRes) => {
        res.status(proxyRes.statusCode || 502);
        for (const [k, v] of Object.entries(proxyRes.headers)) {
          if (v !== undefined && k.toLowerCase() !== 'transfer-encoding') {
            res.setHeader(k, v);
          }
        }
        proxyRes.pipe(res);
      }
    );

    proxyReq.on('error', (err) => {
      if (!res.headersSent) {
        res.status(503).json({
          error: 'CONCORD_UNREACHABLE',
          message: `Cannot reach Concord core at ${concord.getUpstreamBaseUrl()}: ${err.message}`,
        });
      }
    });

    res.on('close', () => {
      if (!res.writableEnded) {
        proxyReq.destroy();
      }
    });

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.body !== undefined && req.headers['content-type']?.includes('application/json')) {
        const serialized = JSON.stringify(req.body);
        proxyReq.setHeader('Content-Type', 'application/json');
        proxyReq.setHeader('Content-Length', Buffer.byteLength(serialized));
        proxyReq.write(serialized);
        proxyReq.end();
        return;
      }
      req.pipe(proxyReq);
      return;
    }

    proxyReq.end();
  };
}

export function attachConcordWsProxy(
  server: http.Server,
  concord: ConcordManager,
  webAuthToken: string
): void {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const rawUrl = request.url || '/';
    if (!rawUrl.startsWith('/api/concord/')) {
      socket.destroy();
      return;
    }

    if (webAuthToken) {
      const parsed = new URL(rawUrl, 'http://localhost');
      const tokenParam = parsed.searchParams.get('web_token') || '';
      const authHeader = request.headers.authorization;
      const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : '';
      if (!safeTokenEquals(tokenParam, webAuthToken) && !safeTokenEquals(bearer, webAuthToken)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(request, socket, head, (clientWs) => {
      const parsed = new URL(rawUrl, 'http://localhost');
      parsed.searchParams.delete('web_token');
      const upstreamPath = parsed.pathname.replace(/^\/api\/concord/, '') || '/';
      const upstreamUrl = `${concord.getUpstreamWsBaseUrl()}${upstreamPath}${parsed.search}`;

      const secret = concord.getUpstreamSecret();
      const upstreamWs = new WebSocket(upstreamUrl, {
        headers: secret ? { Authorization: `Bearer ${secret}` } : undefined,
      });

      upstreamWs.on('message', (data, isBinary) => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(data, { binary: isBinary });
        }
      });

      clientWs.on('message', (data, isBinary) => {
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(data, { binary: isBinary });
        }
      });

      const cleanup = () => {
        if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
        else if (clientWs.readyState === WebSocket.CONNECTING) clientWs.terminate();

        if (upstreamWs.readyState === WebSocket.OPEN) upstreamWs.close();
        else if (upstreamWs.readyState === WebSocket.CONNECTING) upstreamWs.terminate();
      };

      upstreamWs.on('close', cleanup);
      upstreamWs.on('error', () => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1011, 'Concord WebSocket unavailable');
        }
      });
      clientWs.on('close', cleanup);
      clientWs.on('error', cleanup);
    });
  });
}
