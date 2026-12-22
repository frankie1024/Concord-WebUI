import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadAppVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version || '0.1.3';
  } catch {
    return '0.1.3';
  }
}

export const APP_VERSION = loadAppVersion();

export interface AppConfig {
  webHost: string;
  webPort: number;
  dataDir: string;
  concordHome: string;
  concordBin: string;
  concordController: string;
  concordSecret: string;
  autoStart: boolean;
  webAuthToken: string;
  webDistDir: string;
}

function resolveDefaultDataDir(): string {
  if (process.env.DATA_DIR) {
    return path.resolve(process.env.DATA_DIR);
  }
  if (fs.existsSync('/data')) {
    return '/data';
  }
  return path.resolve(__dirname, '../../data');
}

function resolveDefaultConcordBin(): string {
  if (process.env.CONCORD_BIN) {
    return process.env.CONCORD_BIN;
  }
  if (fs.existsSync('/usr/local/bin/concord')) {
    return '/usr/local/bin/concord';
  }
  return process.platform === 'win32' ? 'concord.exe' : 'concord';
}

export function loadConfig(): AppConfig {
  const dataDir = resolveDefaultDataDir();
  const concordHome = process.env.CONCORD_HOME
    ? path.resolve(process.env.CONCORD_HOME)
    : path.join(dataDir, 'concord');

  const webDistDir = process.env.WEB_DIST_DIR
    ? path.resolve(process.env.WEB_DIST_DIR)
    : path.resolve(__dirname, '../../web/dist');

  return {
    webHost: process.env.WEB_HOST || '0.0.0.0',
    webPort: Number(process.env.WEB_PORT || 5080),
    dataDir,
    concordHome,
    concordBin: resolveDefaultConcordBin(),
    concordController: process.env.CONCORD_CONTROLLER || '0.0.0.0:9090',
    concordSecret: process.env.CONCORD_SECRET || '',
    autoStart: (process.env.AUTO_START ?? 'true').toLowerCase() !== 'false',
    webAuthToken: process.env.WEB_AUTH_TOKEN || '',
    webDistDir,
  };
}
