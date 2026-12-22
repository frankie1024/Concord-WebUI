export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  const val = bytes / Math.pow(k, i);
  return `${val.toFixed(i === 0 ? 0 : decimals)} ${sizes[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec, 1)}/s`;
}

export function formatUptime(seconds: number): string {
  if (!seconds || seconds < 0) return '0s';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatRelativeTime(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec} 秒前`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

export function formatExpireDate(unixSeconds: number): string {
  if (!unixSeconds || unixSeconds <= 0) return '长期有效';
  const d = new Date(unixSeconds * 1000);
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

export function getLatencyColorClass(delay?: number): string {
  if (delay === undefined || delay === null) {
    return 'text-[var(--md-text-muted)] bg-[var(--md-surface-high)]';
  }
  if (delay <= 0) {
    return 'text-rose-500 bg-rose-500/12';
  }
  if (delay < 150) {
    return 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/12';
  }
  if (delay < 400) {
    return 'text-amber-600 dark:text-amber-400 bg-amber-500/12';
  }
  return 'text-rose-600 dark:text-rose-400 bg-rose-500/12';
}

export function getLatestDelay(history?: { delay: number }[]): number | undefined {
  if (!history || history.length === 0) return undefined;
  return history[history.length - 1]?.delay;
}

export function isProxyGroupType(type: string): boolean {
  const t = type.toLowerCase();
  return ['selector', 'urltest', 'fallback', 'loadbalance', 'relay', 'smart'].includes(t);
}

export function extractGroupGlyph(name: string): string {
  const match = name.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}A-Za-z0-9]/u);
  if (match) return match[0].toUpperCase();
  const trimmed = name.trim();
  return trimmed ? Array.from(trimmed)[0] : '#';
}
