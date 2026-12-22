import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Code2,
  Eye,
  FileCode2,
  ListFilter,
  Plus,
  Puzzle,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ProfileMeta,
  ProfileOverride,
  ProfileRuleOverrideItem,
  RuleOverrideMode,
  ValidateResult,
} from '../../types';

interface ProfileOverrideModalProps {
  profile: ProfileMeta;
  submitting: boolean;
  onClose: () => void;
  onSave: (override: ProfileOverride) => Promise<void>;
  onPreview: (override: ProfileOverride) => Promise<void>;
  onValidate: (override: ProfileOverride) => Promise<ValidateResult | null>;
}

const RULE_TYPES = [
  'DOMAIN-SUFFIX',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'IP-CIDR',
  'IP-CIDR6',
  'GEOIP',
  'GEOSITE',
  'PROCESS-NAME',
  'DST-PORT',
  'SRC-IP-CIDR',
  'RULE-SET',
  'MATCH',
  'RAW',
] as const;

const IP_RULE_TYPES = new Set(['IP-CIDR', 'IP-CIDR6', 'GEOIP', 'SRC-IP-CIDR']);

const YAML_SNIPPETS: { label: string; snippet: string }[] = [
  {
    label: '代理端口与局域网监听',
    snippet: `# 修改后请确保 docker-compose.yml 端口映射一致\nmixed-port: 7890\nallow-lan: true\nbind-address: "*"\n`,
  },
  {
    label: '前置规则 (prepend-rules)',
    snippet: `prepend-rules:\n  - DOMAIN-SUFFIX,example.com,DIRECT\n`,
  },
  {
    label: '自定义 DNS',
    snippet: `dns:\n  enable: true\n  enhanced-mode: fake-ip\n  nameserver:\n    - 223.5.5.5\n    - 119.29.29.29\n`,
  },
  {
    label: '开启 Sniffer 嗅探',
    snippet: `sniffer:\n  enable: true\n  sniff:\n    HTTP:\n      ports: [80, 8080-8880]\n    TLS:\n      ports: [443, 8443]\n`,
  },
  {
    label: '开启 TUN（需容器挂载 /dev/net/tun）',
    snippet: `# Docker 需在 docker-compose.yml 配置 cap_add: [NET_ADMIN] 与 /dev/net/tun\n# Concord 内置 Rust TUN 栈，无需设置 stack\ntun:\n  enable: true\n  auto-route: true\n  auto-detect-interface: true\n`,
  },
];

const JS_TEMPLATE = `// 修改 config 对象并返回，支持同步远程订阅时自动重新应用
function main(config, profileName) {
  config.rules = config.rules || [];
  // 示例：置顶一条直连规则
  // config.rules.unshift('DOMAIN-SUFFIX,local.lan,DIRECT');
  return config;
}
`;

type OverrideTab = 'rules' | 'yaml' | 'script';

function buildInitialOverride(profile: ProfileMeta): ProfileOverride {
  const existing = profile.override;
  return {
    enable: existing?.enable ?? true,
    ruleMode: existing?.ruleMode ?? 'prepend',
    rules: (existing?.rules || []).map((r) => ({ ...r })),
    yamlOverride: existing?.yamlOverride ?? '',
    scriptEnabled: existing?.scriptEnabled ?? false,
    script: existing?.script ?? '',
  };
}

export const ProfileOverrideModal: React.FC<ProfileOverrideModalProps> = ({
  profile,
  submitting,
  onClose,
  onSave,
  onPreview,
  onValidate,
}) => {
  const [draft, setDraft] = useState<ProfileOverride>(() => buildInitialOverride(profile));
  const [tab, setTab] = useState<OverrideTab>('rules');

  // Quick rule builder state
  const [ruleType, setRuleType] = useState<(typeof RULE_TYPES)[number]>('DOMAIN-SUFFIX');
  const [rulePayload, setRulePayload] = useState('');
  const [ruleTarget, setRuleTarget] = useState(
    profile.proxyGroups?.[0] || 'PROXY'
  );
  const [noResolve, setNoResolve] = useState(false);

  const [validating, setValidating] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [validation, setValidation] = useState<ValidateResult | null>(null);

  const targetOptions = useMemo(() => {
    const set = new Set<string>(['DIRECT', 'REJECT', 'PROXY']);
    for (const g of profile.proxyGroups || []) {
      set.add(g);
    }
    return Array.from(set);
  }, [profile.proxyGroups]);

  const handleAddRule = () => {
    let composed = '';
    if (ruleType === 'RAW') {
      composed = rulePayload.trim();
    } else if (ruleType === 'MATCH') {
      composed = `MATCH,${ruleTarget.trim() || 'DIRECT'}`;
    } else {
      const payload = rulePayload.trim();
      const target = ruleTarget.trim() || 'DIRECT';
      if (!payload) return;
      composed =
        IP_RULE_TYPES.has(ruleType) && noResolve
          ? `${ruleType},${payload},${target},no-resolve`
          : `${ruleType},${payload},${target}`;
    }

    if (!composed) return;
    const item: ProfileRuleOverrideItem = {
      id: `r-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      rule: composed,
      enabled: true,
    };
    setDraft((prev) => ({ ...prev, rules: [...prev.rules, item] }));
    setRulePayload('');
  };

  const handleMoveRule = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= draft.rules.length) return;
    setDraft((prev) => {
      const copy = [...prev.rules];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return { ...prev, rules: copy };
    });
  };

  const handleUpdateRule = (id: string, patch: Partial<ProfileRuleOverrideItem>) => {
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }));
  };

  const handleRemoveRule = (id: string) => {
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules.filter((r) => r.id !== id),
    }));
  };

  const handleAppendYamlSnippet = (snippet: string) => {
    setDraft((prev) => ({
      ...prev,
      yamlOverride: prev.yamlOverride?.trim()
        ? `${prev.yamlOverride.trimEnd()}\n\n${snippet}`
        : snippet,
    }));
  };

  const handleRunValidate = async () => {
    setValidating(true);
    try {
      const res = await onValidate(draft);
      setValidation(res);
    } finally {
      setValidating(false);
    }
  };

  const handleRunPreview = async () => {
    setPreviewing(true);
    try {
      await onPreview(draft);
    } finally {
      setPreviewing(false);
    }
  };

  const enabledRulesCount = draft.rules.filter((r) => r.enabled && r.rule.trim()).length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[86vh] rounded-[26px] bg-[var(--md-surface)] border border-[var(--md-outline-variant)] p-5 shadow-2xl flex flex-col gap-3.5"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-[var(--md-outline-variant)]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                backgroundColor: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              <Puzzle className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold truncate">配置扩展 · {profile.name}</h3>
              <p className="text-[11px] text-[var(--md-text-muted)]">
                通过规则、YAML 合并或 JS 脚本覆写配置；同步远程订阅时会保留并重新应用
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer select-none">
              <span>启用扩展</span>
              <span className="relative inline-flex items-center">
                <input
                  type="checkbox"
                  checked={draft.enable}
                  onChange={(e) => setDraft((prev) => ({ ...prev, enable: e.target.checked }))}
                  className="sr-only peer"
                />
                <div className="w-10 h-6 rounded-full bg-[var(--md-outline)]/50 peer-checked:bg-[var(--md-primary)] transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:w-5 after:h-5 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4" />
              </span>
            </label>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full hover:bg-[var(--md-surface-high)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Segmented Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex gap-1 p-1 rounded-full bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)]">
            {([
              { id: 'rules', label: `规则覆写 (${enabledRulesCount})`, icon: ListFilter },
              {
                id: 'yaml',
                label: draft.yamlOverride?.trim() ? 'YAML 覆写 · 已填' : 'YAML 覆写',
                icon: FileCode2,
              },
              {
                id: 'script',
                label: draft.scriptEnabled && draft.script?.trim() ? 'JS 脚本 · 已启' : 'JS 脚本',
                icon: Code2,
              },
            ] as { id: OverrideTab; label: string; icon: React.ComponentType<{ className?: string }> }[]).map(
              ({ id, label, icon: Icon }) => (
                <button
                  type="button"
                  key={id}
                  onClick={() => setTab(id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-all"
                  style={
                    tab === id
                      ? { backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }
                      : { color: 'var(--md-text-muted)' }
                  }
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              )
            )}
          </div>

          {!draft.enable && (
            <span className="text-[11px] text-amber-600 dark:text-amber-400">
              当前未开启「启用扩展」，保存后不会修改运行时配置
            </span>
          )}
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

        {/* Tab Body */}
        <div className="flex-1 min-h-0 flex flex-col gap-3 overflow-hidden">
          {tab === 'rules' && (
            <>
              {/* Rule Mode Selector */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--md-surface-low)] px-3.5 py-2.5 border border-[var(--md-outline-variant)]">
                <span className="text-xs font-medium text-[var(--md-text-muted)]">规则合并方式</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    ['prepend', '前置追加（高优先级）'],
                    ['append', '后置追加'],
                    ['replace', '替换原规则'],
                  ] as [RuleOverrideMode, string][]).map(([mode, label]) => (
                    <button
                      type="button"
                      key={mode}
                      onClick={() => setDraft((prev) => ({ ...prev, ruleMode: mode }))}
                      className="px-3 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-colors"
                      style={
                        draft.ruleMode === mode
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
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Quick Rule Adder */}
              <div className="rounded-2xl bg-[var(--md-surface-low)] p-3 border border-[var(--md-outline-variant)] space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <select
                    value={ruleType}
                    onChange={(e) => setRuleType(e.target.value as (typeof RULE_TYPES)[number])}
                    className="sm:col-span-3 px-3 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs font-mono outline-none focus:border-[var(--md-primary)]"
                  >
                    {RULE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t === 'RAW' ? '自定义整行规则' : t}
                      </option>
                    ))}
                  </select>

                  {ruleType !== 'MATCH' && (
                    <input
                      value={rulePayload}
                      onChange={(e) => setRulePayload(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddRule();
                        }
                      }}
                      placeholder={
                        ruleType === 'RAW'
                          ? '例如：DOMAIN-SUFFIX,openai.com,PROXY'
                          : '匹配内容，例如 openai.com 或 192.168.0.0/16'
                      }
                      className={`${
                        ruleType === 'RAW' ? 'sm:col-span-7' : 'sm:col-span-4'
                      } px-3 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs font-mono outline-none focus:border-[var(--md-primary)]`}
                    />
                  )}

                  {ruleType !== 'RAW' && (
                    <>
                      <input
                        list="profile-override-targets"
                        value={ruleTarget}
                        onChange={(e) => setRuleTarget(e.target.value)}
                        placeholder="目标策略"
                        className={`${
                          ruleType === 'MATCH' ? 'sm:col-span-7' : 'sm:col-span-3'
                        } px-3 py-2 rounded-xl bg-[var(--md-surface)] border border-[var(--md-outline-variant)] text-xs outline-none focus:border-[var(--md-primary)]`}
                      />
                      <datalist id="profile-override-targets">
                        {targetOptions.map((opt) => (
                          <option key={opt} value={opt} />
                        ))}
                      </datalist>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={handleAddRule}
                    className="sm:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    添加
                  </button>
                </div>

                {IP_RULE_TYPES.has(ruleType) && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--md-text-muted)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={noResolve}
                      onChange={(e) => setNoResolve(e.target.checked)}
                      className="accent-[var(--md-primary)]"
                    />
                    附加 <code className="font-mono">no-resolve</code>（跳过域名 DNS 解析）
                  </label>
                )}
              </div>

              {/* Rules List */}
              <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1">
                {draft.rules.length === 0 ? (
                  <div className="h-full min-h-[120px] rounded-2xl border border-dashed border-[var(--md-outline)] flex flex-col items-center justify-center text-xs text-[var(--md-text-muted)] gap-1">
                    <span>暂无自定义覆写规则</span>
                    <span className="text-[11px] opacity-80">
                      在上方选择规则类型与目标策略即可添加，可通过右侧按钮调整顺序
                    </span>
                  </div>
                ) : (
                  draft.rules.map((item, idx) => (
                    <div
                      key={item.id}
                      className={`flex items-center gap-2 px-3 py-2 rounded-2xl border transition-colors ${
                        item.enabled
                          ? 'bg-[var(--md-surface-low)] border-[var(--md-outline-variant)]'
                          : 'bg-[var(--md-surface-low)]/40 border-transparent opacity-60'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        onChange={(e) => handleUpdateRule(item.id, { enabled: e.target.checked })}
                        className="accent-[var(--md-primary)] shrink-0 cursor-pointer"
                      />
                      <input
                        value={item.rule}
                        onChange={(e) => handleUpdateRule(item.id, { rule: e.target.value })}
                        className="flex-1 min-w-0 bg-transparent text-xs font-mono outline-none"
                      />
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveRule(idx, -1)}
                          className="p-1 rounded-lg hover:bg-[var(--md-surface-high)] disabled:opacity-30 cursor-pointer"
                          title="上移"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === draft.rules.length - 1}
                          onClick={() => handleMoveRule(idx, 1)}
                          className="p-1 rounded-lg hover:bg-[var(--md-surface-high)] disabled:opacity-30 cursor-pointer"
                          title="下移"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveRule(item.id)}
                          className="p-1 rounded-lg hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
                          title="删除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {tab === 'yaml' && (
            <div className="flex-1 min-h-0 flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[var(--md-text-muted)] mr-1">快捷模板：</span>
                {YAML_SNIPPETS.map((s) => (
                  <button
                    type="button"
                    key={s.label}
                    onClick={() => handleAppendYamlSnippet(s.snippet)}
                    className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
                  >
                    + {s.label}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-[var(--md-text-muted)]">
                支持深度合并任意顶级字段（如 <code className="font-mono">dns</code>、<code className="font-mono">tun</code>、<code className="font-mono">sniffer</code>），以及 <code className="font-mono">prepend-rules</code> / <code className="font-mono">append-rules</code> / <code className="font-mono">prepend-proxies</code> / <code className="font-mono">prepend-proxy-groups</code> 等列表指令。
              </p>
              <textarea
                value={draft.yamlOverride || ''}
                onChange={(e) => setDraft((prev) => ({ ...prev, yamlOverride: e.target.value }))}
                spellCheck={false}
                placeholder={`# 示例：\nprepend-rules:\n  - DOMAIN-SUFFIX,example.com,DIRECT\ndns:\n  ipv6: true\n`}
                className="flex-1 w-full rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 font-mono text-xs leading-relaxed outline-none resize-none focus:border-[var(--md-primary)]"
              />
            </div>
          )}

          {tab === 'script' && (
            <div className="flex-1 min-h-0 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--md-surface-low)] px-3.5 py-2.5 border border-[var(--md-outline-variant)]">
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.scriptEnabled)}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, scriptEnabled: e.target.checked }))
                    }
                    className="accent-[var(--md-primary)]"
                  />
                  启用 JavaScript 覆写脚本（需定义 <code className="font-mono">function main(config, profileName)</code>）
                </label>

                <button
                  type="button"
                  onClick={() =>
                    setDraft((prev) => ({
                      ...prev,
                      scriptEnabled: true,
                      script: prev.script?.trim() ? prev.script : JS_TEMPLATE,
                    }))
                  }
                  className="px-3 py-1 rounded-full text-[11px] font-medium bg-[var(--md-surface)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer"
                >
                  填入示例模板
                </button>
              </div>
              <textarea
                value={draft.script || ''}
                onChange={(e) => setDraft((prev) => ({ ...prev, script: e.target.value }))}
                spellCheck={false}
                placeholder={JS_TEMPLATE}
                className="flex-1 w-full rounded-2xl bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] p-4 font-mono text-xs leading-relaxed outline-none resize-none focus:border-[var(--md-primary)]"
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--md-outline-variant)]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={previewing}
              onClick={() => void handleRunPreview()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
            >
              <Eye className="w-3.5 h-3.5 text-[var(--md-primary)]" />
              {previewing ? '生成中...' : '预览运行时配置'}
            </button>

            <button
              type="button"
              disabled={validating}
              onClick={() => void handleRunValidate()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] border border-[var(--md-outline-variant)] hover:bg-[var(--md-surface-high)] cursor-pointer disabled:opacity-50"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--md-primary)]" />
              {validating ? '校验中...' : 'Concord 校验'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 rounded-full text-xs font-medium bg-[var(--md-surface-low)] hover:bg-[var(--md-surface-high)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void onSave(draft)}
              className="px-5 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              {submitting ? '应用中...' : '保存并应用'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
