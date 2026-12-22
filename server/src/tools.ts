import http from 'node:http';
import net from 'node:net';
import { APP_VERSION } from './config.js';
import type { ConcordManager } from './concord.js';

export interface ExitIpInfo {
  ip: string;
  country?: string;
  region?: string;
  city?: string;
  isp?: string;
  asn?: string;
  viaProxy: boolean;
}

export interface SiteProbeResult {
  name: string;
  host: string;
  ok: boolean;
  latencyMs: number | null;
  error?: string;
}

export interface NetCheckResponse {
  checkedAt: string;
  proxyPort: number | null;
  viaProxy: boolean;
  exitIp: ExitIpInfo | null;
  probes: SiteProbeResult[];
}

const PROBE_TARGETS = [
  { name: 'Baidu', host: 'www.baidu.com', port: 443 },
  { name: 'Cloudflare', host: '1.1.1.1', port: 443 },
  { name: 'GitHub', host: 'github.com', port: 443 },
  { name: 'Google', host: 'www.google.com', port: 443 },
  { name: 'YouTube', host: 'www.youtube.com', port: 443 },
  { name: 'OpenAI', host: 'api.openai.com', port: 443 },
];

function httpGetViaProxy(proxyPort: number, targetUrl: string, timeoutMs = 6000): Promise<string> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: proxyPort,
        method: 'GET',
        path: targetUrl,
        headers: {
          Host: parsed.host,
          'User-Agent': `Concord-WebUI/${APP_VERSION}`,
          Accept: 'application/json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          if ((res.statusCode || 500) >= 400) {
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          resolve(Buffer.concat(chunks).toString('utf-8'));
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

function probeConnectViaProxy(
  proxyPort: number,
  host: string,
  port: number,
  timeoutMs = 5000
): Promise<number> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const req = http.request({
      hostname: '127.0.0.1',
      port: proxyPort,
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: { Host: `${host}:${port}` },
      timeout: timeoutMs,
    });

    req.on('connect', (res, socket) => {
      const elapsed = Math.round(performance.now() - start);
      socket.destroy();
      if (res.statusCode === 200) {
        resolve(elapsed);
      } else {
        reject(new Error(`HTTP ${res.statusCode}`));
      }
    });

    req.on('timeout', () => {
      req.destroy(new Error('Timeout'));
    });

    req.on('error', reject);
    req.end();
  });
}

function probeTcpDirect(host: string, port: number, timeoutMs = 4000): Promise<number> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timeout'));
    }, timeoutMs);

    socket.once('connect', () => {
      clearTimeout(timer);
      const elapsed = Math.round(performance.now() - start);
      socket.destroy();
      resolve(elapsed);
    });

    socket.once('error', (err) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    });
  });
}

async function fetchExitIp(proxyPort: number | null): Promise<ExitIpInfo | null> {
  const url = 'http://ip-api.com/json/?lang=zh-CN&fields=status,country,regionName,city,isp,as,query';
  try {
    let raw: string;
    if (proxyPort) {
      raw = await httpGetViaProxy(proxyPort, url, 6500);
    } else {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return null;
      raw = await res.text();
    }
    const data = JSON.parse(raw) as {
      status?: string;
      query?: string;
      country?: string;
      regionName?: string;
      city?: string;
      isp?: string;
      as?: string;
    };
    if (data.status !== 'success' || !data.query) return null;
    return {
      ip: data.query,
      country: data.country,
      region: data.regionName,
      city: data.city,
      isp: data.isp,
      asn: data.as,
      viaProxy: Boolean(proxyPort),
    };
  } catch {
    return null;
  }
}

export async function runNetCheck(concord: ConcordManager): Promise<NetCheckResponse> {
  const proxyPort = concord.isRunning() ? concord.getMixedPort() : null;

  const [exitIp, probes] = await Promise.all([
    fetchExitIp(proxyPort),
    Promise.all(
      PROBE_TARGETS.map(async (target): Promise<SiteProbeResult> => {
        try {
          const latencyMs = proxyPort
            ? await probeConnectViaProxy(proxyPort, target.host, target.port, 5000)
            : await probeTcpDirect(target.host, target.port, 4000);
          return { name: target.name, host: target.host, ok: true, latencyMs };
        } catch (err) {
          return {
            name: target.name,
            host: target.host,
            ok: false,
            latencyMs: null,
            error: err instanceof Error ? err.message : 'Failed',
          };
        }
      })
    ),
  ]);

  return {
    checkedAt: new Date().toISOString(),
    proxyPort,
    viaProxy: Boolean(proxyPort),
    exitIp,
    probes,
  };
}
