import React, { useState } from 'react';
import { Copy, Download, Eye, ShieldCheck, X } from 'lucide-react';
import type { ProfileRuntimeResponse, ValidateResult } from '../../types';
import { copyToClipboard, downloadTextFile, sanitizeYamlFilename } from '../../utils/browser';
import { formatBytes } from '../../utils/format';

interface ProfileRuntimeModalProps {
  runtime: ProfileRuntimeResponse;
  isPreview?: boolean;
  onClose: () => void;
  onValidate: (content: string) => Promise<ValidateResult | null>;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const ProfileRuntimeModal: React.FC<ProfileRuntimeModalProps> = ({
  runtime,
  isPreview = false,
  onClose,
  onValidate,
  onToast,
}) => {
  const [validating, setValidating] = useState(false);
  const [validation, setValidation] = useState<ValidateResult | null>(runtime.validation || null);

  const lineCount = runtime.content ? runtime.content.split(/\r?\n/).length : 0;
  const byteSize = new Blob([runtime.content]).size;

  const handleCopy = async () => {
    const ok = await copyToClipboard(runtime.content);
    onToast(ok ? '已复制运行时配置' : '复制失败，请手动选中复制', ok ? 'success' : 'error');
  };

  const handleExport = () => {
    downloadTextFile(sanitizeYamlFilename(runtime.name, '.runtime.yaml'), runtime.content);
    onToast('已导出运行时配置文件', 'success');
  };

  const handleValidate = async () => {
    setValidating(true);
    try {
      const res = await onValidate(runtime.content);
      setValidation(res);
    } finally {
      setValidating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[85vh] rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-5 shadow-2xl flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              <Eye className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-semibold truncate">
                  {isPreview ? '运行时配置预览' : '运行时配置'} · {runtime.name}
                </h3>
                {runtime.hasOverride && (
                  <span
                    className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                    style={{
                      backgroundColor: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }}
                  >
                    已应用扩展覆写
                  </span>
                )}
                {runtime.active && !isPreview && (
                  <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                    内核当前运行
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--md-text-muted)]">
                合并扩展覆写与 Concord 托管控制器参数后的最终生效 YAML · {lineCount} 行 · {formatBytes(byteSize)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleValidate()}
              disabled={validating}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--md-primary)]" />
              {validating ? '校验中...' : 'Concord 校验'}
            </button>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              复制
            </button>
            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              <Download className="w-3.5 h-3.5" />
              导出
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {validation && (
          <div
            className={`text-xs rounded-2xl px-3.5 py-2 border whitespace-pre-wrap max-h-24 overflow-y-auto font-mono ${
              validation.valid
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/25 text-rose-700 dark:text-rose-300'
            }`}
          >
            [{validation.engine}] {validation.output}
          </div>
        )}

        <div className="text-[11px] rounded-2xl px-3.5 py-2 bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-[var(--md-text-muted)]">
          Docker 提示：<code className="font-mono">external-controller</code> 与 <code className="font-mono">secret</code> 由容器环境变量托管注入；如需持久化修改 <code className="font-mono">mixed-port</code>、<code className="font-mono">allow-lan</code>、<code className="font-mono">dns</code> 或 <code className="font-mono">tun</code>，建议写入该配置的「扩展 → YAML 覆写」。
        </div>

        <textarea
          readOnly
          value={runtime.content}
          spellCheck={false}
          className="flex-1 w-full rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 font-mono text-xs leading-relaxed outline-none resize-none"
        />
      </div>
    </div>
  );
};
