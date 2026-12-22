import React, { useRef, useState } from 'react';
import { Code2, FileUp, Link2, RefreshCw, X } from 'lucide-react';
import type { ProfileMeta } from '../../types';

interface ProfileEditModalProps {
  profile: ProfileMeta;
  submitting: boolean;
  onClose: () => void;
  onSave: (patch: {
    name: string;
    url?: string;
    autoUpdate: boolean;
    autoUpdateDurationMinutes: number;
    content?: string;
  }) => Promise<void>;
  onOpenYamlEditor: () => void;
}

const DURATION_PRESETS = [
  { label: '1 小时', minutes: 60 },
  { label: '6 小时', minutes: 360 },
  { label: '12 小时', minutes: 720 },
  { label: '24 小时', minutes: 1440 },
  { label: '7 天', minutes: 10080 },
];

export const ProfileEditModal: React.FC<ProfileEditModalProps> = ({
  profile,
  submitting,
  onClose,
  onSave,
  onOpenYamlEditor,
}) => {
  const [name, setName] = useState(profile.name);
  const [url, setUrl] = useState(profile.url || '');
  const [autoUpdate, setAutoUpdate] = useState(Boolean(profile.autoUpdate));
  const [durationMinutes, setDurationMinutes] = useState(
    String(profile.autoUpdateDurationMinutes ?? 1440)
  );
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [uploadedContent, setUploadedContent] = useState<string | undefined>(undefined);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const hasUrl = url.trim().length > 0;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setUploadedFileName(file.name);
    setUploadedContent(text);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const parsedMinutes = Math.max(15, Math.min(43200, Math.round(Number(durationMinutes) || 1440)));
    await onSave({
      name: name.trim(),
      url: url.trim(),
      autoUpdate: hasUrl ? autoUpdate : false,
      autoUpdateDurationMinutes: parsedMinutes,
      ...(uploadedContent !== undefined ? { content: uploadedContent } : {}),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold">编辑配置</h3>
            <p className="text-[11px] text-[var(--md-text-muted)] mt-0.5">
              修改配置名称、订阅链接、定时自动更新或直接编辑 YAML 源文件
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-[var(--md-text-muted)] mb-1">
              名称
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="配置名称"
              className="w-full px-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
            />
          </div>

          <div>
            <label className="flex items-center gap-1.5 text-xs font-medium text-[var(--md-text-muted)] mb-1">
              <Link2 className="w-3.5 h-3.5" />
              订阅链接（留空则为本地配置）
            </label>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/api/v1/client/subscribe?token=..."
              className="w-full px-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm font-mono outline-none focus:border-[var(--md-primary)]"
            />
          </div>

          {/* Per-profile Auto Update */}
          <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <RefreshCw className="w-4 h-4 text-[var(--md-primary)]" />
                <div>
                  <div className="text-xs font-semibold">自动更新</div>
                  <div className="text-[11px] text-[var(--md-text-muted)]">
                    {hasUrl ? '按设定间隔自动从远程拉取最新订阅' : '填写订阅链接后可开启自动更新'}
                  </div>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!hasUrl}
                  checked={hasUrl && autoUpdate}
                  onChange={(e) => setAutoUpdate(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-10 h-6 rounded-full bg-[var(--md-outline)]/50 peer-checked:bg-[var(--md-primary)] peer-disabled:opacity-40 transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-5 after:h-5 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4" />
              </label>
            </div>

            {hasUrl && autoUpdate && (
              <div className="space-y-2 pt-2 border-t border-[var(--md-outline-variant)]">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs text-[var(--md-text-muted)]">更新间隔（分钟）</label>
                  <input
                    type="number"
                    min={15}
                    max={43200}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(e.target.value)}
                    className="w-28 px-3 py-1 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs text-right tabular-nums outline-none focus:border-[var(--md-primary)]"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {DURATION_PRESETS.map((preset) => {
                    const active = Number(durationMinutes) === preset.minutes;
                    return (
                      <button
                        type="button"
                        key={preset.minutes}
                        onClick={() => setDurationMinutes(String(preset.minutes))}
                        className="px-2.5 py-1 rounded-full text-[11px] font-medium cursor-pointer transition-colors"
                        style={
                          active
                            ? {
                                backgroundColor: 'var(--md-primary-container)',
                                color: 'var(--md-on-primary-container)',
                              }
                            : {
                                backgroundColor: 'var(--md-surface)',
                                color: 'var(--md-text-muted)',
                              }
                        }
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* YAML File Actions */}
          <div className="rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-3.5 space-y-2.5">
            <div className="text-xs font-semibold">配置文件内容</div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onOpenYamlEditor}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                编辑 YAML 源码
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                <FileUp className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                从本地文件覆盖
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".yaml,.yml,.txt"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
            </div>

            {uploadedFileName && (
              <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
                已选择文件「{uploadedFileName}」，点击保存后将覆盖当前 YAML 内容。
              </div>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-full text-xs font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="px-5 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            {submitting ? '保存中...' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
};
