import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Eye,
  EyeOff,
  FilePlus2,
  FileUp,
  Link2,
  Pencil,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { CustomCheckbox } from '../components/CustomCheckbox';
import { ProfileActionMenu } from '../components/profiles/ProfileActionMenu';
import { YamlEditor } from '../components/YamlEditor';
import { useApp } from '../store/appStore';
import { telemetryStore } from '../store/telemetryStore';

const ProfileEditModal = lazy(() =>
  import('../components/profiles/ProfileEditModal').then((m) => ({ default: m.ProfileEditModal }))
);
const ProfileOverrideModal = lazy(() =>
  import('../components/profiles/ProfileOverrideModal').then((m) => ({
    default: m.ProfileOverrideModal,
  }))
);
const ProfileQrModal = lazy(() =>
  import('../components/profiles/ProfileQrModal').then((m) => ({ default: m.ProfileQrModal }))
);
const ProfileRuntimeModal = lazy(() =>
  import('../components/profiles/ProfileRuntimeModal').then((m) => ({
    default: m.ProfileRuntimeModal,
  }))
);
import type {
  ProfileMeta,
  ProfileOverride,
  ProfileRuntimeResponse,
  ValidateResult,
} from '../types';
import { copyToClipboard, downloadTextFile, sanitizeYamlFilename } from '../utils/browser';
import { formatBytes, formatExpireDate, formatRelativeTime } from '../utils/format';
import { useEscapeKey } from '../utils/hooks';

function formatAutoUpdateInterval(minutes?: number): string {
  const m = minutes ?? 1440;
  if (m % 1440 === 0) return `${m / 1440}天`;
  if (m % 60 === 0) return `${m / 60}小时`;
  return `${m}分钟`;
}

function getOverrideSummary(override?: ProfileOverride): string | null {
  if (!override || !override.enable) return null;
  const parts: string[] = [];
  const enabledRules = (override.rules || []).filter((r) => r.enabled && r.rule.trim()).length;
  if (enabledRules > 0) parts.push(`${enabledRules} 规则`);
  if (override.yamlOverride?.trim()) parts.push('YAML');
  if (override.scriptEnabled && override.script?.trim()) parts.push('脚本');
  return parts.length > 0 ? parts.join(' · ') : null;
}

function maskSubscriptionUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const maskedPath = u.pathname
      .split('/')
      .map((seg) => (seg.length >= 20 ? `${seg.slice(0, 4)}•••${seg.slice(-4)}` : seg))
      .join('/');
    return `${u.origin}${maskedPath}${u.search ? '?•••' : ''}`;
  } catch {
    return raw.length > 36 ? `${raw.slice(0, 20)}•••${raw.slice(-8)}` : raw;
  }
}

export const ProfilesPage: React.FC = () => {
  const {
    api,
    connSettings,
    refreshCoreState,
    pushToast,
  } = useApp();

  const [profiles, setProfiles] = useState<ProfileMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);

  // Import URL modal
  const [showUrlModal, setShowUrlModal] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importName, setImportName] = useState('');
  const [importActivate, setImportActivate] = useState(true);
  const [importAutoUpdate, setImportAutoUpdate] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Upload local YAML file ref
  const localFileInputRef = useRef<HTMLInputElement | null>(null);

  // Create / Edit YAML modal
  const [editorState, setEditorState] = useState<{
    mode: 'create' | 'edit';
    id?: string;
    name: string;
    content: string;
  } | null>(null);
  const [validation, setValidation] = useState<ValidateResult | null>(null);
  const [validating, setValidating] = useState(false);

  // App-style popup menu state
  const [menuState, setMenuState] = useState<{
    profileId: string;
    anchor: { x: number; y: number };
    mode: 'full' | 'more';
  } | null>(null);

  // App-style feature modals
  const [editingMetaProfile, setEditingMetaProfile] = useState<ProfileMeta | null>(null);
  const [overrideProfile, setOverrideProfile] = useState<ProfileMeta | null>(null);
  const [qrProfile, setQrProfile] = useState<ProfileMeta | null>(null);
  const [deletingProfile, setDeletingProfile] = useState<ProfileMeta | null>(null);
  const [revealedUrls, setRevealedUrls] = useState<Record<string, boolean>>({});
  const [runtimeView, setRuntimeView] = useState<{
    data: ProfileRuntimeResponse;
    isPreview: boolean;
  } | null>(null);

  useEscapeKey(showUrlModal, () => setShowUrlModal(false));
  useEscapeKey(Boolean(editorState), () => setEditorState(null));
  useEscapeKey(Boolean(deletingProfile), () => setDeletingProfile(null));

  const loadProfiles = useCallback(async () => {
    if (connSettings.mode !== 'managed') return;
    setLoading(true);
    try {
      const res = await api.listProfiles();
      setProfiles(res.profiles || []);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '加载配置列表失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, connSettings.mode, pushToast]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const activeMenuProfile = menuState
    ? profiles.find((p) => p.id === menuState.profileId) || null
    : null;

  const openMenuAt = (profileId: string, x: number, y: number, mode: 'full' | 'more') => {
    setMenuState({ profileId, anchor: { x, y }, mode });
  };

  const handleOpenMoreMenu = (profileId: string, e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    openMenuAt(profileId, rect.right - 208, rect.bottom + 6, 'more');
  };

  const handleCardContextMenu = (profileId: string, e: React.MouseEvent) => {
    e.preventDefault();
    openMenuAt(profileId, e.clientX, e.clientY, 'full');
  };

  const handleImportUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importUrl.trim()) return;
    setSubmitting(true);
    try {
      await api.importProfileUrl(
        importUrl.trim(),
        importName.trim() || undefined,
        importActivate,
        { autoUpdate: importAutoUpdate, autoUpdateDurationMinutes: 1440 }
      );
      pushToast('订阅导入成功', 'success');
      setShowUrlModal(false);
      setImportUrl('');
      setImportName('');
      setImportAutoUpdate(false);
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导入订阅失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportLocalFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSubmitting(true);
    try {
      const content = await file.text();
      const baseName = file.name.replace(/\.(ya?ml)$/i, '').trim() || 'Imported Profile';
      await api.createProfile(baseName, content, false);
      pushToast(`已导入本地配置「${baseName}」`, 'success');
      await loadProfiles();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导入本地文件失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenYamlEdit = async (profile: ProfileMeta) => {
    setBusyId(profile.id);
    try {
      const res = await api.getProfileContent(profile.id);
      setValidation(null);
      setEditorState({
        mode: 'edit',
        id: profile.id,
        name: profile.name,
        content: res.content,
      });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '读取配置内容失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenCreate = () => {
    setValidation(null);
    setEditorState({
      mode: 'create',
      name: 'New Profile',
      content: `mixed-port: 7890\nallow-lan: true\nipv6: true\nmode: rule\nlog-level: info\n\nproxies: []\n\nproxy-groups:\n  - name: PROXY\n    type: select\n    proxies:\n      - DIRECT\n\nrules:\n  - MATCH,DIRECT\n`,
    });
  };

  const handleValidateContent = async (content: string): Promise<ValidateResult | null> => {
    try {
      const res = await api.validateYaml(content);
      pushToast(res.valid ? '配置校验通过' : '配置校验未通过', res.valid ? 'success' : 'error');
      return res;
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '校验失败', 'error');
      return null;
    }
  };

  const handleValidateEditor = async () => {
    if (!editorState) return;
    setValidating(true);
    try {
      const res = await handleValidateContent(editorState.content);
      if (res) setValidation(res);
    } finally {
      setValidating(false);
    }
  };

  const handleSaveEditor = async () => {
    if (!editorState) return;
    setSubmitting(true);
    try {
      if (editorState.mode === 'create') {
        await api.createProfile(editorState.name, editorState.content, false);
        pushToast('本地配置已创建', 'success');
      } else if (editorState.id) {
        await api.updateProfile(editorState.id, {
          name: editorState.name,
          content: editorState.content,
        });
        pushToast('配置已保存', 'success');
      }
      setEditorState(null);
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveMetaEdit = async (patch: {
    name: string;
    url?: string;
    autoUpdate: boolean;
    autoUpdateDurationMinutes: number;
    content?: string;
  }) => {
    if (!editingMetaProfile) return;
    setSubmitting(true);
    try {
      await api.updateProfile(editingMetaProfile.id, patch);
      pushToast('配置信息已更新', 'success');
      setEditingMetaProfile(null);
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '更新配置失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveOverride = async (override: ProfileOverride) => {
    if (!overrideProfile) return;
    setSubmitting(true);
    try {
      await api.updateProfile(overrideProfile.id, { override });
      if (overrideProfile.active) {
        telemetryStore.invalidateProxiesAndRules();
      }
      pushToast(
        overrideProfile.active ? '扩展覆写已保存并重载内核' : '扩展覆写已保存',
        'success'
      );
      setOverrideProfile(null);
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '保存扩展覆写失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePreviewOverride = async (override: ProfileOverride) => {
    if (!overrideProfile) return;
    try {
      const res = await api.previewProfileOverride(overrideProfile.id, override, false);
      setRuntimeView({ data: res, isPreview: true });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '生成运行时配置预览失败', 'error');
    }
  };

  const handleValidateOverride = async (override: ProfileOverride): Promise<ValidateResult | null> => {
    if (!overrideProfile) return null;
    try {
      const res = await api.previewProfileOverride(overrideProfile.id, override, true);
      if (res.validation) {
        pushToast(
          res.validation.valid ? '覆写结果校验通过' : '覆写结果校验未通过',
          res.validation.valid ? 'success' : 'error'
        );
        return res.validation;
      }
      return null;
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '覆写校验失败', 'error');
      return null;
    }
  };

  const handleOpenRuntimeConfig = async (profile: ProfileMeta) => {
    setBusyId(profile.id);
    try {
      const res = await api.getProfileRuntime(profile.id);
      setRuntimeView({ data: res, isPreview: false });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '读取运行时配置失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyLink = async (profile: ProfileMeta) => {
    if (!profile.url) {
      pushToast('本地配置没有订阅链接', 'info');
      return;
    }
    const ok = await copyToClipboard(profile.url);
    pushToast(ok ? '已复制订阅链接' : '复制失败，请手动复制', ok ? 'success' : 'error');
  };

  const handleExportFile = async (profile: ProfileMeta) => {
    setBusyId(profile.id);
    try {
      const res = await api.getProfileContent(profile.id);
      downloadTextFile(sanitizeYamlFilename(profile.name, '.yaml'), res.content);
      pushToast(`已导出 ${sanitizeYamlFilename(profile.name, '.yaml')}`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '导出配置失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleActivate = async (id: string) => {
    setBusyId(id);
    try {
      await api.activateProfile(id);
      telemetryStore.invalidateProxiesAndRules();
      pushToast('配置已启用并重载 Concord 内核', 'success');
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '启用失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRefresh = async (id: string) => {
    setBusyId(id);
    try {
      await api.refreshProfile(id);
      telemetryStore.invalidateProxiesAndRules();
      pushToast('订阅已同步更新', 'success');
      await Promise.all([loadProfiles(), refreshCoreState()]);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '同步订阅失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRefreshAll = async () => {
    const remoteList = profiles.filter((p) => p.type === 'url' && p.url);
    if (remoteList.length === 0) return;
    setRefreshingAll(true);
    let okCount = 0;
    for (const p of remoteList) {
      try {
        await api.refreshProfile(p.id);
        okCount += 1;
      } catch {
        // continue refreshing remaining profiles
      }
    }
    await Promise.all([loadProfiles(), refreshCoreState()]);
    setRefreshingAll(false);
    pushToast(`已同步 ${okCount}/${remoteList.length} 个远程订阅`, okCount > 0 ? 'success' : 'error');
  };

  const handleDelete = (profile: ProfileMeta) => {
    setDeletingProfile(profile);
  };

  const confirmDelete = async () => {
    if (!deletingProfile) return;
    const target = deletingProfile;
    setDeletingProfile(null);
    setBusyId(target.id);
    try {
      await api.deleteProfile(target.id);
      pushToast(`已删除配置「${target.name}」`, 'info');
      await loadProfiles();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '删除失败', 'error');
    } finally {
      setBusyId(null);
    }
  };

  if (connSettings.mode === 'remote') {
    return (
      <div className="md-card p-8 text-center space-y-2.5">
        <Code2 className="w-10 h-10 mx-auto text-[var(--md-text-muted)]" />
        <h2 className="text-base font-semibold">远程模式不支持服务端配置管理</h2>
        <p className="text-xs text-[var(--md-text-muted)] max-w-md mx-auto">
          订阅管理、扩展覆写、YAML 校验与内核热切换由内置控制服务提供。切换到「内置托管模式」即可使用这些功能。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-[var(--md-text-muted)] tabular-nums">
          共 {profiles.length} 个配置
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {profiles.filter((p) => p.type === 'url').length > 1 && (
            <button
              type="button"
              onClick={() => void handleRefreshAll()}
              disabled={refreshingAll}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />
              全部同步
            </button>
          )}
          <button
            type="button"
            disabled={submitting}
            onClick={() => localFileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
          >
            <FileUp className="w-3.5 h-3.5" />
            导入文件
          </button>
          <input
            ref={localFileInputRef}
            type="file"
            accept=".yaml,.yml,.txt"
            onChange={(e) => void handleImportLocalFile(e)}
            className="hidden"
          />

          <button
            type="button"
            onClick={handleOpenCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            新建 YAML
          </button>

          <button
            type="button"
            onClick={() => setShowUrlModal(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            <Link2 className="w-3.5 h-3.5" />
            导入订阅链接
          </button>
        </div>
      </div>

      {/* Profiles Grid (FlClash App Card Aesthetic) */}
      {loading && profiles.length === 0 ? (
        <div className="md-card p-8 text-center text-sm text-[var(--md-text-muted)]">加载中...</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {profiles.map((profile) => {
            const sub = profile.subscriptionInfo;
            const used = sub ? sub.upload + sub.download : 0;
            const pct = sub && sub.total > 0 ? Math.min(100, Math.round((used / sub.total) * 100)) : 0;
            const isBusy = busyId === profile.id;
            const overrideSummary = getOverrideSummary(profile.override);

            return (
              <div
                key={profile.id}
                onContextMenu={(e) => handleCardContextMenu(profile.id, e)}
                onClick={() => {
                  if (!profile.active && !isBusy) {
                    void handleActivate(profile.id);
                  }
                }}
                className={`md-card p-5 flex flex-col justify-between gap-3.5 ${
                  !profile.active ? 'cursor-pointer hover:border-[var(--md-outline)]' : ''
                }`}
                style={
                  profile.active
                    ? {
                        borderColor: 'var(--md-primary)',
                        boxShadow: '0 0 0 1px var(--md-primary)',
                      }
                    : undefined
                }
              >
                <div className="space-y-2.5">
                  {/* Top Row: Name + Type + Right Time + Active Check Circle + Menu Trigger */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base font-semibold truncate">{profile.name}</h3>
                        {overrideSummary && (
                          <span
                            className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                            style={{
                              backgroundColor: 'var(--md-secondary-container)',
                              color: 'var(--md-on-secondary-container)',
                            }}
                          >
                            <Puzzle className="w-2.5 h-2.5" />
                            扩展 · {overrideSummary}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--md-text-muted)] mt-1 flex items-center gap-1.5 flex-wrap">
                        <span>{profile.type === 'url' ? '远程' : '本地'}</span>
                        <span>·</span>
                        <span>{profile.proxyCount} 节点</span>
                        <span>·</span>
                        <span>{profile.ruleCount} 规则</span>
                        <span>·</span>
                        <span>{formatBytes(profile.size)}</span>
                        {profile.type === 'url' && profile.autoUpdate && (
                          <>
                            <span>·</span>
                            <span className="text-[var(--md-primary)] font-medium">
                              自动更新 {formatAutoUpdateInterval(profile.autoUpdateDurationMinutes)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-2 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          if (!profile.active) void handleActivate(profile.id);
                        }}
                        className="w-6 h-6 rounded-full flex items-center justify-center transition-all cursor-pointer disabled:opacity-50"
                        style={
                          profile.active
                            ? {
                                backgroundColor: 'var(--md-primary)',
                                color: 'var(--md-on-primary)',
                              }
                            : {
                                border: '2px solid var(--md-outline)',
                                backgroundColor: 'transparent',
                              }
                        }
                        title={profile.active ? '当前已启用' : '点击启用此配置'}
                      >
                        {profile.active && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                      </button>
                    </div>
                  </div>

                  {/* Subscription URL pill with privacy mask & quick copy */}
                  {profile.url && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center gap-1.5 text-[11px] text-[var(--md-text-muted)] bg-[var(--md-surface-low)] rounded-xl px-3 py-1.5"
                    >
                      <span className="truncate font-mono flex-1">
                        {revealedUrls[profile.id] ? profile.url : maskSubscriptionUrl(profile.url)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setRevealedUrls((prev) => ({
                            ...prev,
                            [profile.id]: !prev[profile.id],
                          }))
                        }
                        className="p-1 rounded-lg hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer shrink-0"
                        title={revealedUrls[profile.id] ? '隐藏订阅参数' : '显示完整订阅链接'}
                      >
                        {revealedUrls[profile.id] ? (
                          <EyeOff className="w-3 h-3" />
                        ) : (
                          <Eye className="w-3 h-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyLink(profile)}
                        className="p-1 rounded-lg hover:bg-[var(--md-surface-high)] text-[var(--md-text-muted)] hover:text-[var(--md-text)] cursor-pointer shrink-0"
                        title="复制完整订阅链接"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  {/* Last Refresh Error Banner (retains previous working snapshot) */}
                  {profile.lastRefreshStatus === 'error' && profile.lastRefreshError && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300 space-y-0.5"
                      title={profile.lastRefreshError}
                    >
                      <div className="font-semibold flex items-center justify-between gap-2">
                        <span>上次同步失败（已保留旧快照）</span>
                        {profile.lastRefreshAt && (
                          <span className="text-[10px] opacity-80 shrink-0">
                            {formatRelativeTime(profile.lastRefreshAt)}
                          </span>
                        )}
                      </div>
                      <div className="truncate opacity-90">{profile.lastRefreshError}</div>
                    </div>
                  )}

                  {/* Traffic Progress */}
                  {sub && sub.total > 0 && (
                    <div className="space-y-1 pt-0.5">
                      <div className="h-2 rounded-full bg-[var(--md-surface-high)] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${pct}%`, backgroundColor: 'var(--md-primary)' }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--md-text-muted)] tabular-nums">
                        <span>
                          已用 {formatBytes(used)} / {formatBytes(sub.total)} ({pct}%)
                        </span>
                        <span>到期 {formatExpireDate(sub.expire)}</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Footer Quick Actions */}
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="flex items-center justify-between gap-2 pt-2.5 border-t border-[var(--md-outline-variant)]"
                >
                  <span className="text-[11px] text-[var(--md-text-muted)]">
                    更新于 {formatRelativeTime(profile.updatedAt)}
                  </span>

                  <div className="flex items-center gap-1.5">
                    {profile.type === 'url' && (
                      <button
                        type="button"
                        onClick={() => void handleRefresh(profile.id)}
                        disabled={isBusy}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
                        title="同步远程订阅"
                      >
                        <RefreshCw className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`} />
                        同步
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setOverrideProfile(profile)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-medium cursor-pointer disabled:opacity-50 transition-colors"
                      style={
                        overrideSummary
                          ? {
                              backgroundColor: 'var(--md-primary-container)',
                              color: 'var(--md-on-primary-container)',
                            }
                          : {
                              backgroundColor: 'var(--md-surface-low)',
                            }
                      }
                      title="配置扩展 / 覆写"
                    >
                      <Puzzle className="w-3 h-3" />
                      扩展
                    </button>

                    <button
                      type="button"
                      onClick={() => setEditingMetaProfile(profile)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
                      title="编辑配置"
                    >
                      <Pencil className="w-3 h-3" />
                      编辑
                    </button>

                    <button
                      type="button"
                      onClick={(e) => handleOpenMoreMenu(profile.id, e)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
                      title="更多操作"
                    >
                      更多
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Profile Floating Action Menu */}
      {activeMenuProfile && menuState && (
        <ProfileActionMenu
          profile={activeMenuProfile}
          anchor={menuState.anchor}
          mode={menuState.mode}
          onClose={() => setMenuState(null)}
          onEdit={() => setEditingMetaProfile(activeMenuProfile)}
          onExtension={() => setOverrideProfile(activeMenuProfile)}
          onSync={() => void handleRefresh(activeMenuProfile.id)}
          onRuntimeConfig={() => void handleOpenRuntimeConfig(activeMenuProfile)}
          onCopyLink={() => void handleCopyLink(activeMenuProfile)}
          onQrCode={() => setQrProfile(activeMenuProfile)}
          onExportFile={() => void handleExportFile(activeMenuProfile)}
          onDelete={() => void handleDelete(activeMenuProfile)}
        />
      )}

      {/* Profile Metadata Edit Modal (lazy) */}
      <Suspense fallback={null}>
        {editingMetaProfile && (
          <ProfileEditModal
            profile={editingMetaProfile}
            submitting={submitting}
            onClose={() => setEditingMetaProfile(null)}
            onSave={handleSaveMetaEdit}
            onOpenYamlEditor={() => {
              const target = editingMetaProfile;
              setEditingMetaProfile(null);
              void handleOpenYamlEdit(target);
            }}
          />
        )}

        {/* Profile Extensions / Override Modal (lazy) */}
        {overrideProfile && (
          <ProfileOverrideModal
            profile={overrideProfile}
            submitting={submitting}
            onClose={() => setOverrideProfile(null)}
            onSave={handleSaveOverride}
            onPreview={handlePreviewOverride}
            onValidate={handleValidateOverride}
          />
        )}

        {/* Runtime Config Viewer Modal (lazy) */}
        {runtimeView && (
          <ProfileRuntimeModal
            runtime={runtimeView.data}
            isPreview={runtimeView.isPreview}
            onClose={() => setRuntimeView(null)}
            onValidate={handleValidateContent}
            onToast={pushToast}
          />
        )}

        {/* QR Code Modal (lazy - isolates qrcode library from main bundle!) */}
        {qrProfile && (
          <ProfileQrModal
            profile={qrProfile}
            onClose={() => setQrProfile(null)}
            onToast={pushToast}
          />
        )}
      </Suspense>

      {/* Import Subscription URL Modal */}
      {showUrlModal && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowUrlModal(false)}
        >
          <form
            onSubmit={handleImportUrl}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">导入 Clash 订阅链接</h3>
              <button
                type="button"
                onClick={() => setShowUrlModal(false)}
                className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--md-text-muted)] mb-1">
                  订阅链接 (URL)
                </label>
                <input
                  type="url"
                  required
                  value={importUrl}
                  onChange={(e) => setImportUrl(e.target.value)}
                  placeholder="https://example.com/api/v1/client/subscribe?token=..."
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--md-text-muted)] mb-1">
                  配置名称（留空则自动识别）
                </label>
                <input
                  type="text"
                  value={importName}
                  onChange={(e) => setImportName(e.target.value)}
                  placeholder="例如：主力机场"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] text-sm outline-none focus:border-[var(--md-primary)]"
                />
              </div>

              <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                <CustomCheckbox
                  checked={importActivate}
                  onChange={setImportActivate}
                  ariaLabel="导入后立即启用"
                />
                导入后立即启用并重启 Concord 内核
              </label>

              <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                <CustomCheckbox
                  checked={importAutoUpdate}
                  onChange={setImportAutoUpdate}
                  ariaLabel="每 24 小时自动更新此订阅"
                />
                每 24 小时自动更新此订阅（可在「编辑」中调整间隔）
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowUrlModal(false)}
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
                {submitting ? '导入中...' : '确认导入'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* YAML Editor + Concord Validation Modal */}
      {editorState && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setEditorState(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl h-[85vh] rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-5 shadow-2xl flex flex-col gap-3"
          >
            <div className="flex items-center justify-between gap-3">
              <input
                value={editorState.name}
                onChange={(e) => setEditorState({ ...editorState, name: e.target.value })}
                className="text-base font-semibold bg-[var(--md-surface-low)] px-3.5 py-1.5 rounded-xl border border-[var(--md-outline-variant)] outline-none focus:border-[var(--md-primary)] flex-1 max-w-sm"
              />
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleValidateEditor()}
                  disabled={validating}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--md-primary)]" />
                  {validating ? '校验中...' : 'Concord 校验'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveEditor()}
                  disabled={submitting}
                  className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  {submitting ? '保存中...' : '保存'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditorState(null)}
                  className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {validation && (
              <div
                className={`text-xs rounded-2xl px-3.5 py-2.5 border whitespace-pre-wrap max-h-28 overflow-y-auto font-mono ${
                  validation.valid
                    ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/25 text-rose-700 dark:text-rose-300'
                }`}
              >
                [{validation.engine}] {validation.output}
              </div>
            )}

            <YamlEditor
              title="config.yaml"
              value={editorState.content}
              onChange={(next) => setEditorState({ ...editorState, content: next })}
              placeholder="# 在此编辑 Clash / Concord YAML 配置"
            />
          </div>
        </div>
      )}

      {/* Material You Delete Confirmation Modal */}
      {deletingProfile && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setDeletingProfile(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-2xl bg-rose-500/12 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-semibold">删除配置</h3>
                <p className="text-xs text-[var(--md-text-muted)] mt-1 leading-relaxed">
                  确定永久删除配置「<span className="font-semibold text-[var(--md-text)]">{deletingProfile.name}</span>」吗？此操作无法撤销。
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingProfile(null)}
                className="px-4 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void confirmDelete()}
                className="px-4 py-1.5 rounded-full text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white cursor-pointer"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
