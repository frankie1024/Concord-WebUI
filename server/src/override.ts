import vm from 'node:vm';
import yaml from 'js-yaml';

export type RuleOverrideMode = 'prepend' | 'append' | 'replace';

export interface ProfileRuleOverrideItem {
  id: string;
  rule: string;
  enabled: boolean;
}

export interface ProfileOverride {
  enable: boolean;
  ruleMode: RuleOverrideMode;
  rules: ProfileRuleOverrideItem[];
  yamlOverride?: string;
  scriptEnabled?: boolean;
  script?: string;
}

export const DEFAULT_PROFILE_OVERRIDE: ProfileOverride = {
  enable: false,
  ruleMode: 'prepend',
  rules: [],
  yamlOverride: '',
  scriptEnabled: false,
  script: '',
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...target };
  for (const [key, val] of Object.entries(source)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (isPlainObject(val) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key] as Record<string, unknown>, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}

export function normalizeProfileOverride(input?: Partial<ProfileOverride> | null): ProfileOverride {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_PROFILE_OVERRIDE, rules: [] };
  }

  const ruleMode: RuleOverrideMode =
    input.ruleMode === 'append' || input.ruleMode === 'replace' ? input.ruleMode : 'prepend';

  const rules: ProfileRuleOverrideItem[] = Array.isArray(input.rules)
    ? input.rules
        .filter((item): item is ProfileRuleOverrideItem => Boolean(item) && typeof item === 'object')
        .map((item, idx) => ({
          id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `rule-${idx + 1}`,
          rule: typeof item.rule === 'string' ? item.rule.trim() : '',
          enabled: item.enabled !== false,
        }))
        .filter((item) => item.rule.length > 0)
    : [];

  return {
    enable: Boolean(input.enable),
    ruleMode,
    rules,
    yamlOverride: typeof input.yamlOverride === 'string' ? input.yamlOverride : '',
    scriptEnabled: Boolean(input.scriptEnabled),
    script: typeof input.script === 'string' ? input.script : '',
  };
}

export function hasActiveOverride(override?: ProfileOverride | null): boolean {
  if (!override || !override.enable) return false;
  const enabledRules = (override.rules || []).filter((r) => r.enabled && r.rule.trim().length > 0);
  if (enabledRules.length > 0) return true;
  if (typeof override.yamlOverride === 'string' && override.yamlOverride.trim().length > 0) return true;
  if (override.scriptEnabled && typeof override.script === 'string' && override.script.trim().length > 0) {
    return true;
  }
  return false;
}

export function applyProfileOverride(
  rawYaml: string,
  override?: ProfileOverride | null,
  profileName = ''
): string {
  const normalized = normalizeProfileOverride(override);
  if (!hasActiveOverride(normalized)) {
    return rawYaml;
  }

  let loaded: unknown;
  try {
    loaded = yaml.load(rawYaml);
  } catch (err) {
    throw new Error(`基础配置 YAML 解析失败: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!isPlainObject(loaded)) {
    throw new Error('基础配置 YAML 根节点必须为对象');
  }

  let config: Record<string, unknown> = { ...loaded };

  // 1. YAML Merge Override (supports Clash Verge / FlClash prepend-* & append-* directives)
  if (normalized.yamlOverride && normalized.yamlOverride.trim()) {
    let patchLoaded: unknown;
    try {
      patchLoaded = yaml.load(normalized.yamlOverride);
    } catch (err) {
      throw new Error(`YAML 覆写解析失败: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (patchLoaded !== null && patchLoaded !== undefined) {
      if (!isPlainObject(patchLoaded)) {
        throw new Error('YAML 覆写内容根节点必须为 YAML 对象（Key-Value 映射）');
      }

      const patchCopy: Record<string, unknown> = { ...patchLoaded };
      const prependRules = Array.isArray(patchCopy['prepend-rules']) ? patchCopy['prepend-rules'] : null;
      const appendRules = Array.isArray(patchCopy['append-rules']) ? patchCopy['append-rules'] : null;
      const prependProxies = Array.isArray(patchCopy['prepend-proxies']) ? patchCopy['prepend-proxies'] : null;
      const appendProxies = Array.isArray(patchCopy['append-proxies']) ? patchCopy['append-proxies'] : null;
      const prependGroups = Array.isArray(patchCopy['prepend-proxy-groups'])
        ? patchCopy['prepend-proxy-groups']
        : null;
      const appendGroups = Array.isArray(patchCopy['append-proxy-groups'])
        ? patchCopy['append-proxy-groups']
        : null;

      delete patchCopy['prepend-rules'];
      delete patchCopy['append-rules'];
      delete patchCopy['prepend-proxies'];
      delete patchCopy['append-proxies'];
      delete patchCopy['prepend-proxy-groups'];
      delete patchCopy['append-proxy-groups'];

      config = deepMerge(config, patchCopy);

      if (prependProxies || appendProxies) {
        const cur = Array.isArray(config.proxies) ? config.proxies : [];
        config.proxies = [...(prependProxies || []), ...cur, ...(appendProxies || [])];
      }
      if (prependGroups || appendGroups) {
        const cur = Array.isArray(config['proxy-groups']) ? config['proxy-groups'] : [];
        config['proxy-groups'] = [...(prependGroups || []), ...cur, ...(appendGroups || [])];
      }
      if (prependRules || appendRules) {
        const cur = Array.isArray(config.rules) ? config.rules : [];
        config.rules = [...(prependRules || []), ...cur, ...(appendRules || [])];
      }
    }
  }

  // 2. Visual Rule Overrides
  const activeRules = normalized.rules
    .filter((r) => r.enabled && r.rule.trim().length > 0)
    .map((r) => r.rule.trim());

  if (activeRules.length > 0) {
    const existingRules = Array.isArray(config.rules) ? config.rules : [];
    if (normalized.ruleMode === 'replace') {
      config.rules = [...activeRules];
    } else if (normalized.ruleMode === 'append') {
      config.rules = [...existingRules, ...activeRules];
    } else {
      config.rules = [...activeRules, ...existingRules];
    }
  }

  // 3. Optional JS Script Override: function main(config, profileName) { return config; }
  if (normalized.scriptEnabled && normalized.script && normalized.script.trim()) {
    const configJson = JSON.stringify(config);
    const sandbox = {
      __configJson__: configJson,
      __profileName__: profileName,
      console: {
        log: () => {},
        warn: () => {},
        error: () => {},
      },
    };
    const context = vm.createContext(sandbox, {
      codeGeneration: { strings: false, wasm: false },
    });

    const wrapped = `(function() {
      "use strict";
      ${normalized.script}
      if (typeof main !== 'function') {
        throw new Error('JS 覆写脚本必须定义 function main(config, profileName) 函数');
      }
      const __input__ = JSON.parse(__configJson__);
      const __output__ = main(__input__, __profileName__);
      if (!__output__ || typeof __output__ !== 'object' || Array.isArray(__output__)) {
        throw new Error('JS 覆写脚本 main() 必须返回一个配置对象');
      }
      return JSON.stringify(__output__);
    })()`;

    let resultJson: unknown;
    try {
      resultJson = vm.runInContext(wrapped, context, {
        filename: 'profile-override.js',
        timeout: 1500,
      });
    } catch (err) {
      throw new Error(`JS 覆写脚本执行失败: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (typeof resultJson !== 'string') {
      throw new Error('JS 覆写脚本 main() 必须返回一个可序列化的配置对象');
    }

    let result: unknown;
    try {
      result = JSON.parse(resultJson);
    } catch (err) {
      throw new Error(`JS 覆写脚本返回值解析失败: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (!isPlainObject(result)) {
      throw new Error('JS 覆写脚本 main() 必须返回一个配置对象');
    }
    config = result;
  }

  return yaml.dump(config, {
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  });
}
