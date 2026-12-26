import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, Download, QrCode, X } from 'lucide-react';
import type { ProfileMeta } from '../../types';
import { copyToClipboard, sanitizeYamlFilename } from '../../utils/browser';
import { useEscapeKey } from '../../utils/hooks';

interface ProfileQrModalProps {
  profile: ProfileMeta;
  onClose: () => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const ProfileQrModal: React.FC<ProfileQrModalProps> = ({ profile, onClose, onToast }) => {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  useEscapeKey(true, onClose);

  const url = profile.url || '';

  useEffect(() => {
    let active = true;
    if (!url) {
      setError('当前配置没有远程订阅链接');
      return;
    }
    QRCode.toDataURL(url, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#111827',
        light: '#ffffff',
      },
    })
      .then((res) => {
        if (active) {
          setDataUrl(res);
          setError(null);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : '二维码生成失败');
        }
      });

    return () => {
      active = false;
    };
  }, [url]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(url);
    onToast(ok ? '已复制订阅链接' : '复制失败', ok ? 'success' : 'error');
  };

  const handleDownloadPng = () => {
    if (!dataUrl) return;
    const anchor = document.createElement('a');
    anchor.href = dataUrl;
    anchor.download = sanitizeYamlFilename(profile.name, '-qrcode.png');
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <QrCode className="w-4 h-4 text-[var(--md-primary)] shrink-0" />
            <h3 className="text-base font-semibold truncate">{profile.name}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-col items-center justify-center">
          <div className="p-3.5 rounded-3xl bg-white shadow-sm border border-slate-200/80">
            {error ? (
              <div className="w-56 h-56 flex items-center justify-center text-xs text-rose-500 text-center px-4">
                {error}
              </div>
            ) : dataUrl ? (
              <img src={dataUrl} alt={`${profile.name} QR Code`} className="w-56 h-56 block rounded-xl" />
            ) : (
              <div className="w-56 h-56 flex items-center justify-center text-xs text-slate-400">
                生成中...
              </div>
            )}
          </div>
          <p className="text-[11px] text-[var(--md-text-muted)] mt-2.5 text-center">
            使用 FlClash / Clash 客户端扫码导入此订阅
          </p>
        </div>

        <div className="text-[11px] font-mono text-[var(--md-text-muted)] bg-[var(--md-surface-low)] rounded-2xl px-3 py-2 break-all max-h-20 overflow-y-auto select-all">
          {url}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            复制链接
          </button>
          <button
            type="button"
            disabled={!dataUrl}
            onClick={handleDownloadPng}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            <Download className="w-3.5 h-3.5" />
            保存图片
          </button>
        </div>
      </div>
    </div>
  );
};
