import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  CircleEllipsis,
  Copy,
  Eye,
  Pencil,
  Puzzle,
  QrCode,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ProfileMeta } from '../../types';

interface ProfileActionMenuProps {
  profile: ProfileMeta;
  anchor: { x: number; y: number };
  mode?: 'full' | 'more';
  onClose: () => void;
  onEdit: () => void;
  onExtension: () => void;
  onSync: () => void;
  onRuntimeConfig: () => void;
  onCopyLink: () => void;
  onQrCode: () => void;
  onExportFile: () => void;
  onDelete: () => void;
}

export const ProfileActionMenu: React.FC<ProfileActionMenuProps> = ({
  profile,
  anchor,
  mode = 'more',
  onClose,
  onEdit,
  onExtension,
  onSync,
  onRuntimeConfig,
  onCopyLink,
  onQrCode,
  onExportFile,
  onDelete,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: anchor.x,
    top: anchor.y,
  });

  const isRemote = profile.type === 'url' && Boolean(profile.url);
  const overrideEnabled = Boolean(profile.override?.enable);

  useEffect(() => {
    setMoreExpanded(false);
  }, [profile.id, mode]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    setPos({
      left: Math.min(Math.max(pad, anchor.x), maxLeft),
      top: Math.min(Math.max(pad, anchor.y), maxTop),
    });
  }, [anchor.x, anchor.y, mode, moreExpanded]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const runAndClose = (fn: () => void) => {
    onClose();
    fn();
  };

  const secondaryItems = (
    <>
      <button
        type="button"
        onClick={() => runAndClose(onRuntimeConfig)}
        className={`w-full flex items-center gap-3 ${
          mode === 'more'
            ? 'px-3.5 py-2.5 rounded-2xl text-sm hover:bg-[var(--md-surface-low)]'
            : 'px-3 py-2 rounded-xl text-[13px] hover:bg-[var(--md-surface)]'
        } font-medium transition-colors cursor-pointer text-left`}
      >
        <Eye className="w-4 h-4 text-[var(--md-text-muted)]" />
        <span>运行时配置</span>
      </button>

      <button
        type="button"
        disabled={!isRemote}
        onClick={() => isRemote && runAndClose(onCopyLink)}
        className={`w-full flex items-center justify-between gap-2 ${
          mode === 'more'
            ? 'px-3.5 py-2.5 rounded-2xl text-sm hover:bg-[var(--md-surface-low)]'
            : 'px-3 py-2 rounded-xl text-[13px] hover:bg-[var(--md-surface)]'
        } font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed text-left`}
        title={isRemote ? '复制订阅链接' : '本地配置没有订阅链接'}
      >
        <span className="flex items-center gap-3">
          <Copy className="w-4 h-4 text-[var(--md-text-muted)]" />
          <span>复制链接</span>
        </span>
      </button>

      <button
        type="button"
        disabled={!isRemote}
        onClick={() => isRemote && runAndClose(onQrCode)}
        className={`w-full flex items-center justify-between gap-2 ${
          mode === 'more'
            ? 'px-3.5 py-2.5 rounded-2xl text-sm hover:bg-[var(--md-surface-low)]'
            : 'px-3 py-2 rounded-xl text-[13px] hover:bg-[var(--md-surface)]'
        } font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed text-left`}
        title={isRemote ? '查看订阅二维码' : '本地配置没有订阅链接'}
      >
        <span className="flex items-center gap-3">
          <QrCode className="w-4 h-4 text-[var(--md-text-muted)]" />
          <span>二维码</span>
        </span>
      </button>

      <button
        type="button"
        onClick={() => runAndClose(onExportFile)}
        className={`w-full flex items-center gap-3 ${
          mode === 'more'
            ? 'px-3.5 py-2.5 rounded-2xl text-sm hover:bg-[var(--md-surface-low)]'
            : 'px-3 py-2 rounded-xl text-[13px] hover:bg-[var(--md-surface)]'
        } font-medium transition-colors cursor-pointer text-left`}
      >
        <Upload className="w-4 h-4 text-[var(--md-text-muted)]" />
        <span>导出文件</span>
      </button>
    </>
  );

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-50 w-52 rounded-[22px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] shadow-[0_14px_38px_rgba(15,23,42,0.18)] p-2 select-none"
      onClick={(e) => e.stopPropagation()}
    >
      {mode === 'full' ? (
        <>
          {/* 1. 编辑 */}
          <button
            type="button"
            onClick={() => runAndClose(onEdit)}
            className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-sm font-medium hover:bg-[var(--md-surface-low)] transition-colors cursor-pointer text-left"
          >
            <Pencil className="w-4 h-4 text-[var(--md-text-muted)]" />
            <span>编辑</span>
          </button>

          {/* 2. 扩展 */}
          <button
            type="button"
            onClick={() => runAndClose(onExtension)}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-sm font-medium hover:bg-[var(--md-surface-low)] transition-colors cursor-pointer text-left"
          >
            <span className="flex items-center gap-3">
              <Puzzle className="w-4 h-4 text-[var(--md-text-muted)]" />
              <span>扩展</span>
            </span>
            {overrideEnabled && (
              <span
                className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                style={{
                  backgroundColor: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }}
              >
                已启
              </span>
            )}
          </button>

          {/* 3. 同步 */}
          <button
            type="button"
            disabled={!isRemote}
            onClick={() => isRemote && runAndClose(onSync)}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-sm font-medium hover:bg-[var(--md-surface-low)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed text-left"
            title={isRemote ? '从远程链接同步最新订阅' : '本地配置没有远程链接'}
          >
            <span className="flex items-center gap-3">
              <RefreshCw className="w-4 h-4 text-[var(--md-text-muted)]" />
              <span>同步</span>
            </span>
            {!isRemote && <span className="text-[10px] text-[var(--md-text-muted)]">仅远程</span>}
          </button>

          {/* 4. 更多 */}
          <div
            className={`mt-0.5 rounded-2xl transition-colors ${
              moreExpanded
                ? 'bg-[var(--md-surface-low)]/85 border border-[var(--md-outline-variant)] p-1'
                : ''
            }`}
          >
            <button
              type="button"
              onClick={() => setMoreExpanded((v) => !v)}
              className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer text-left ${
                moreExpanded
                  ? 'bg-[var(--md-surface-high)]/75'
                  : 'hover:bg-[var(--md-surface-low)]'
              }`}
            >
              <span className="flex items-center gap-3">
                <CircleEllipsis className="w-4 h-4 text-[var(--md-text-muted)]" />
                <span>更多</span>
              </span>
              {moreExpanded ? (
                <ChevronDown className="w-4 h-4 text-[var(--md-text-muted)]" />
              ) : (
                <ChevronRight className="w-4 h-4 text-[var(--md-text-muted)]" />
              )}
            </button>

            {moreExpanded && (
              <div className="mt-1 pt-1 border-t border-[var(--md-outline-variant)] space-y-0.5">
                {secondaryItems}
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="space-y-0.5">{secondaryItems}</div>
      )}

      {/* 删除 */}
      <div className="my-1 border-t border-[var(--md-outline-variant)]" />
      <button
        type="button"
        onClick={() => runAndClose(onDelete)}
        className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-sm font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/12 transition-colors cursor-pointer text-left"
      >
        <Trash2 className="w-4 h-4" />
        <span>删除</span>
      </button>
    </div>
  );
};
