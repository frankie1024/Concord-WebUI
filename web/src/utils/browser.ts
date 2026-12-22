/**
 * Copy text to clipboard with fallback for non-HTTPS LAN origins (e.g. http://192.168.x.x).
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to execCommand fallback
    }
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Trigger a browser file download from string content.
 */
export function downloadTextFile(filename: string, content: string, mime = 'text/yaml;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Sanitize a profile name into a safe .yaml filename.
 */
export function sanitizeYamlFilename(name: string, suffix = '.yaml'): string {
  const cleaned = (name || 'profile').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'profile';
  const base = cleaned.replace(/\.(ya?ml)$/i, '');
  return `${base}${suffix}`;
}
