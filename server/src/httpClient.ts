import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';

export function isPrivateOrLanHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (!host) return false;
    if (
      host === 'localhost' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.lan') ||
      host.endsWith('.internal')
    ) {
      return true;
    }
    const ipVersion = net.isIP(host);
    if (ipVersion === 4) {
      const parts = host.split('.').map(Number);
      if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
      if (parts[0] === 192 && parts[1] === 168) return true;
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
      if (parts[0] === 169 && parts[1] === 254) return true;
      if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    } else if (ipVersion === 6) {
      if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function requestViaHttpConnectProxy(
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

export function requestDirect(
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

export async function openUrlStream(
  url: string,
  headers: Record<string, string>,
  proxyPort: number | null,
  timeoutMs: number,
  maxRedirects = 8
): Promise<http.IncomingMessage> {
  let currentUrl = url;
  let currentHeaders = { ...headers };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const effectiveProxyPort = proxyPort && !isPrivateOrLanHost(currentUrl) ? proxyPort : null;
    const res = effectiveProxyPort
      ? await requestViaHttpConnectProxy(effectiveProxyPort, currentUrl, currentHeaders, timeoutMs)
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

export function readStreamToText(
  stream: http.IncomingMessage,
  maxBytes = 10 * 1024 * 1024
): Promise<string> {
  return new Promise((resolve, reject) => {
    const encoding = String(stream.headers['content-encoding'] || '').toLowerCase().trim();
    let readable: NodeJS.ReadableStream = stream;
    if (encoding === 'gzip') {
      readable = stream.pipe(zlib.createGunzip());
    } else if (encoding === 'deflate') {
      readable = stream.pipe(zlib.createInflate());
    } else if (encoding === 'br') {
      readable = stream.pipe(zlib.createBrotliDecompress());
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      reject(err);
    };

    readable.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new Error('Response exceeded maximum size'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('error', fail);
    if (readable !== stream) {
      readable.on('error', fail);
    }
    readable.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf-8'));
    });
  });
}
