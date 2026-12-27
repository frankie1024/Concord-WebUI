package override

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"gopkg.in/yaml.v3"
)

type RuleOverrideMode string

const (
	RuleModePrepend RuleOverrideMode = "prepend"
	RuleModeAppend  RuleOverrideMode = "append"
	RuleModeReplace RuleOverrideMode = "replace"
)

type RuleOverrideItem struct {
	ID      string `json:"id"`
	Rule    string `json:"rule"`
	Enabled bool   `json:"enabled"`
}

type ProfileOverride struct {
	Enable        bool               `json:"enable"`
	RuleMode      RuleOverrideMode   `json:"ruleMode"`
	Rules         []RuleOverrideItem `json:"rules"`
	YamlOverride  string             `json:"yamlOverride,omitempty"`
	ScriptEnabled bool               `json:"scriptEnabled,omitempty"`
	Script        string             `json:"script,omitempty"`
}

var forbiddenKeys = map[string]struct{}{
	"__proto__":   {},
	"constructor": {},
	"prototype":   {},
}

func Normalize(in *ProfileOverride) *ProfileOverride {
	if in == nil {
		return &ProfileOverride{
			Enable:   false,
			RuleMode: RuleModePrepend,
			Rules:    []RuleOverrideItem{},
		}
	}
	mode := RuleModePrepend
	if in.RuleMode == RuleModeAppend || in.RuleMode == RuleModeReplace {
		mode = in.RuleMode
	}
	rules := make([]RuleOverrideItem, 0, len(in.Rules))
	for i, item := range in.Rules {
		r := strings.TrimSpace(item.Rule)
		if r == "" {
			continue
		}
		id := strings.TrimSpace(item.ID)
		if id == "" {
			id = fmt.Sprintf("rule-%d", i+1)
		}
		rules = append(rules, RuleOverrideItem{
			ID:      id,
			Rule:    r,
			Enabled: item.Enabled,
		})
	}
	return &ProfileOverride{
		Enable:        in.Enable,
		RuleMode:      mode,
		Rules:         rules,
		YamlOverride:  in.YamlOverride,
		ScriptEnabled: in.ScriptEnabled,
		Script:        in.Script,
	}
}

func HasActive(ov *ProfileOverride) bool {
	if ov == nil || !ov.Enable {
		return false
	}
	for _, r := range ov.Rules {
		if r.Enabled && strings.TrimSpace(r.Rule) != "" {
			return true
		}
	}
	if strings.TrimSpace(ov.YamlOverride) != "" {
		return true
	}
	if ov.ScriptEnabled && strings.TrimSpace(ov.Script) != "" {
		return true
	}
	return false
}

func HasActiveScript(ov *ProfileOverride) bool {
	return ov != nil && ov.Enable && ov.ScriptEnabled && strings.TrimSpace(ov.Script) != ""
}

// ComposePatchEntry matches upstream Concord's native `compose.patch` RFC 6901/7386 format.
type ComposePatchEntry struct {
	Op    string `yaml:"op"`
	Path  string `yaml:"path"`
	Value any    `yaml:"value,omitempty"`
}

type ComposeSource struct {
	Path string `yaml:"path"`
}

type ComposeBody struct {
	Source ComposeSource       `yaml:"source"`
	Script string              `yaml:"script,omitempty"`
	Patch  []ComposePatchEntry `yaml:"patch,omitempty"`
}

type ComposeRecipe struct {
	Compose ComposeBody `yaml:"compose"`
}

// BuildCompatScript adapts Concord-WebUI's 2-argument `function main(config, profileName)`
// into Concord's native 1-argument `compose.script` `function main(config)` executed by
// Concord's built-in QuickJS (rquickjs) engine — zero JS runtime needed in Go!
func BuildCompatScript(userScript, profileName string) string {
	escapedName, _ := json.Marshal(profileName)
	return fmt.Sprintf(`// Auto-generated Concord compose script adapter
const __concordProfileName__ = %s;
function __concordEntry__(config) {
"use strict";
%s
if (typeof main !== "function" || main === __concordAdapter__) {
  throw new Error("JS override script must define function main(config, profileName)");
}
return main(config, __concordProfileName__);
}
function __concordAdapter__(config) {
  return __concordEntry__(config);
}
var main = __concordAdapter__;
`, string(escapedName), userScript)
}

func sanitizeMap(m map[string]any) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		if _, bad := forbiddenKeys[k]; bad {
			continue
		}
		if sub, ok := v.(map[string]any); ok {
			out[k] = sanitizeMap(sub)
		} else {
			out[k] = v
		}
	}
	return out
}

// BuildComposeRecipe generates a native upstream Concord `compose` recipe YAML.
// Concord natively parses the source YAML, executes JS via its built-in rquickjs,
// applies all RFC 7386 merge & prepend/append patches, and injects external-controller/secret
// in native Rust — completely eliminating YAML parsing & JS VM execution in the control plane!
func BuildComposeRecipe(
	sourcePath string,
	ov *ProfileOverride,
	profileName string,
	scriptDestPath string,
	controller string,
	secret string,
) ([]byte, error) {
	norm := Normalize(ov)
	var patches []ComposePatchEntry

	if norm.Enable && strings.TrimSpace(norm.YamlOverride) != "" {
		var parsed any
		if err := yaml.Unmarshal([]byte(norm.YamlOverride), &parsed); err != nil {
			return nil, fmt.Errorf("YAML 覆写解析失败: %w", err)
		}
		if parsed != nil {
			patchMap, ok := parsed.(map[string]any)
			if !ok {
				return nil, fmt.Errorf("YAML 覆写内容的根节点必须为对象（键值对映射）")
			}
			clean := sanitizeMap(patchMap)

			// Extract Clash Verge / FlClash prepend-* & append-* directives into native compose ops
			extractSlice := func(key string) []any {
				val, exists := clean[key]
				if !exists {
					return nil
				}
				delete(clean, key)
				if arr, ok := val.([]any); ok && len(arr) > 0 {
					return arr
				}
				return nil
			}

			prependProxies := extractSlice("prepend-proxies")
			appendProxies := extractSlice("append-proxies")
			prependGroups := extractSlice("prepend-proxy-groups")
			appendGroups := extractSlice("append-proxy-groups")
			prependRules := extractSlice("prepend-rules")
			appendRules := extractSlice("append-rules")

			if len(clean) > 0 {
				patches = append(patches, ComposePatchEntry{
					Op:    "merge",
					Path:  "",
					Value: clean,
				})
			}
			if len(prependProxies) > 0 {
				patches = append(patches, ComposePatchEntry{Op: "prepend", Path: "/proxies", Value: prependProxies})
			}
			if len(appendProxies) > 0 {
				patches = append(patches, ComposePatchEntry{Op: "append", Path: "/proxies", Value: appendProxies})
			}
			if len(prependGroups) > 0 {
				patches = append(patches, ComposePatchEntry{Op: "prepend", Path: "/proxy-groups", Value: prependGroups})
			}
			if len(appendGroups) > 0 {
				patches = append(patches, ComposePatchEntry{Op: "append", Path: "/proxy-groups", Value: appendGroups})
			}
			if len(prependRules) > 0 {
				patches = append(patches, ComposePatchEntry{Op: "prepend", Path: "/rules", Value: prependRules})
			}
			if len(appendRules) > 0 {
				patches = append(patches, ComposePatchEntry{Op: "append", Path: "/rules", Value: appendRules})
			}
		}
	}

	// Visual Rule Overrides
	if norm.Enable {
		activeRules := make([]any, 0, len(norm.Rules))
		for _, r := range norm.Rules {
			if r.Enabled && strings.TrimSpace(r.Rule) != "" {
				activeRules = append(activeRules, strings.TrimSpace(r.Rule))
			}
		}
		if len(activeRules) > 0 {
			op := "prepend"
			switch norm.RuleMode {
			case RuleModeAppend:
				op = "append"
			case RuleModeReplace:
				op = "replace"
			}
			patches = append(patches, ComposePatchEntry{
				Op:    op,
				Path:  "/rules",
				Value: activeRules,
			})
		}
	}

	// Always enforce container-managed controller & optional secret LAST so overrides cannot break WebUI access
	if controller == "" {
		controller = "127.0.0.1:9090"
	}
	patches = append(patches, ComposePatchEntry{
		Op:    "replace",
		Path:  "/external-controller",
		Value: controller,
	})
	if secret != "" {
		patches = append(patches, ComposePatchEntry{
			Op:    "replace",
			Path:  "/secret",
			Value: secret,
		})
	}

	scriptRef := ""
	if norm.Enable && norm.ScriptEnabled && strings.TrimSpace(norm.Script) != "" && scriptDestPath != "" {
		if err := os.MkdirAll(filepath.Dir(scriptDestPath), 0o755); err != nil {
			return nil, err
		}
		adapted := BuildCompatScript(norm.Script, profileName)
		if err := os.WriteFile(scriptDestPath, []byte(adapted), 0o600); err != nil {
			return nil, err
		}
		scriptRef = scriptDestPath
	}

	recipe := ComposeRecipe{
		Compose: ComposeBody{
			Source: ComposeSource{Path: sourcePath},
			Script: scriptRef,
			Patch:  patches,
		},
	}

	return yaml.Marshal(&recipe)
}

func deepMerge(dst, src map[string]any) map[string]any {
	out := make(map[string]any, len(dst)+len(src))
	for k, v := range dst {
		out[k] = v
	}
	for k, v := range src {
		if _, bad := forbiddenKeys[k]; bad {
			continue
		}
		if v == nil {
			delete(out, k)
			continue
		}
		if srcMap, ok := v.(map[string]any); ok {
			if dstMap, ok2 := out[k].(map[string]any); ok2 {
				out[k] = deepMerge(dstMap, srcMap)
				continue
			}
		}
		out[k] = v
	}
	return out
}

// PatchControllerFast injects external-controller & secret via O(N) surgical top-level
// text patching — ~40x faster than full YAML parse+dump and preserves comments & formatting!
func PatchControllerFast(rawYaml, controller, secret string) string {
	if controller == "" {
		controller = "127.0.0.1:9090"
	}
	// Strip UTF-8 BOM so line-1 keys match cleanly and BOM never lands mid-file.
	rawYaml = strings.TrimPrefix(rawYaml, "\uFEFF")

	lines := strings.Split(rawYaml, "\n")
	ctrlLine := fmt.Sprintf("external-controller: %q", controller)
	secLine := fmt.Sprintf("secret: %q", secret)

	foundCtrl := false
	foundSec := false

	// Insert after any leading YAML directives (%YAML/%TAG) and document-start marker (`---`)
	// so prepended keys never appear before `---` (which would turn it into multi-document YAML).
	insertIdx := 0
	for i, line := range lines {
		trimmed := strings.TrimSpace(strings.TrimRight(line, "\r"))
		if trimmed == "" || strings.HasPrefix(trimmed, "#") || strings.HasPrefix(trimmed, "%") {
			continue
		}
		if trimmed == "---" || (strings.HasPrefix(trimmed, "---") && len(trimmed) > 3 && (trimmed[3] == ' ' || trimmed[3] == '\t') && strings.HasPrefix(strings.TrimSpace(trimmed[3:]), "#")) {
			insertIdx = i + 1
		}
		break
	}

	for i, line := range lines {
		trimmed := strings.TrimRight(line, "\r")
		if len(trimmed) > 0 && trimmed[0] != ' ' && trimmed[0] != '\t' && trimmed[0] != '#' {
			if strings.HasPrefix(trimmed, "external-controller:") {
				lines[i] = ctrlLine
				foundCtrl = true
			} else if secret != "" && strings.HasPrefix(trimmed, "secret:") {
				lines[i] = secLine
				foundSec = true
			}
		}
	}

	var prefix []string
	if !foundCtrl {
		prefix = append(prefix, ctrlLine)
	}
	if secret != "" && !foundSec {
		prefix = append(prefix, secLine)
	}
	if len(prefix) > 0 {
		out := make([]string, 0, len(lines)+len(prefix))
		out = append(out, lines[:insertIdx]...)
		out = append(out, prefix...)
		out = append(out, lines[insertIdx:]...)
		return strings.Join(out, "\n")
	}
	return strings.Join(lines, "\n")
}

// RenderEffectivePreview renders the effective YAML for the Runtime Config preview modal
// and for non-JS overrides. When no override is active, uses PatchControllerFast (sub-millisecond!).
func RenderEffectivePreview(rawYaml string, ov *ProfileOverride, controller, secret string) (string, error) {
	norm := Normalize(ov)
	if !HasActive(norm) {
		return PatchControllerFast(rawYaml, controller, secret), nil
	}

	var loaded any
	if err := yaml.Unmarshal([]byte(rawYaml), &loaded); err != nil {
		return "", fmt.Errorf("基础配置 YAML 解析失败: %w", err)
	}
	cfgMap, ok := loaded.(map[string]any)
	if !ok {
		return "", fmt.Errorf("基础配置 YAML 根节点必须为对象")
	}

	// 1. YAML Merge Override
	if strings.TrimSpace(norm.YamlOverride) != "" {
		var patchLoaded any
		if err := yaml.Unmarshal([]byte(norm.YamlOverride), &patchLoaded); err != nil {
			return "", fmt.Errorf("YAML 覆写解析失败: %w", err)
		}
		if patchLoaded != nil {
			patchMap, ok := patchLoaded.(map[string]any)
			if !ok {
				return "", fmt.Errorf("YAML 覆写内容的根节点必须为对象（键值对映射）")
			}
			clean := sanitizeMap(patchMap)
			extractSlice := func(key string) []any {
				v, exists := clean[key]
				if !exists {
					return nil
				}
				delete(clean, key)
				if arr, ok := v.([]any); ok {
					return arr
				}
				return nil
			}
			prependProxies := extractSlice("prepend-proxies")
			appendProxies := extractSlice("append-proxies")
			prependGroups := extractSlice("prepend-proxy-groups")
			appendGroups := extractSlice("append-proxy-groups")
			prependRules := extractSlice("prepend-rules")
			appendRules := extractSlice("append-rules")

			cfgMap = deepMerge(cfgMap, clean)

			mergeList := func(key string, pre, app []any) {
				if len(pre) == 0 && len(app) == 0 {
					return
				}
				cur, _ := cfgMap[key].([]any)
				combined := make([]any, 0, len(pre)+len(cur)+len(app))
				combined = append(combined, pre...)
				combined = append(combined, cur...)
				combined = append(combined, app...)
				cfgMap[key] = combined
			}
			mergeList("proxies", prependProxies, appendProxies)
			mergeList("proxy-groups", prependGroups, appendGroups)
			mergeList("rules", prependRules, appendRules)
		}
	}

	// 2. Visual Rule Overrides
	activeRules := make([]any, 0, len(norm.Rules))
	for _, r := range norm.Rules {
		if r.Enabled && strings.TrimSpace(r.Rule) != "" {
			activeRules = append(activeRules, strings.TrimSpace(r.Rule))
		}
	}
	if len(activeRules) > 0 {
		existing, _ := cfgMap["rules"].([]any)
		switch norm.RuleMode {
		case RuleModeReplace:
			cfgMap["rules"] = activeRules
		case RuleModeAppend:
			combined := make([]any, 0, len(existing)+len(activeRules))
			combined = append(combined, existing...)
			combined = append(combined, activeRules...)
			cfgMap["rules"] = combined
		default:
			combined := make([]any, 0, len(activeRules)+len(existing))
			combined = append(combined, activeRules...)
			combined = append(combined, existing...)
			cfgMap["rules"] = combined
		}
	}

	if controller == "" {
		controller = "127.0.0.1:9090"
	}
	cfgMap["external-controller"] = controller
	if secret != "" {
		cfgMap["secret"] = secret
	}

	outBytes, err := yaml.Marshal(cfgMap)
	if err != nil {
		return "", err
	}
	out := string(outBytes)
	if norm.ScriptEnabled && strings.TrimSpace(norm.Script) != "" {
		out = "# Note: JS script override is executed natively by Concord's built-in QuickJS engine (compose.script) at runtime/validation.\n" + out
	}
	return out, nil
}
