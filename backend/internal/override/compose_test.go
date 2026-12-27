package override

import (
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func TestPatchControllerFastHandlesDocStartAndBOM(t *testing.T) {
	cases := []struct {
		name   string
		input  string
		secret string
	}{
		{
			name:   "plain yaml without controller",
			input:  "mixed-port: 7890\nmode: rule\n",
			secret: "top-secret",
		},
		{
			name:   "yaml starting with document marker",
			input:  "---\nmixed-port: 7890\nmode: rule\n",
			secret: "top-secret",
		},
		{
			name:   "yaml with directive and document marker",
			input:  "%YAML 1.1\n--- # header\nmixed-port: 7890\nmode: rule\n",
			secret: "",
		},
		{
			name:   "yaml starting with UTF-8 BOM and existing controller",
			input:  "\uFEFFexternal-controller: 0.0.0.0:9999\nmixed-port: 7890\n",
			secret: "abc",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			patched := PatchControllerFast(tc.input, "127.0.0.1:9090", tc.secret)
			if strings.Contains(patched, "\uFEFF") {
				t.Fatalf("patched YAML still contains BOM: %q", patched)
			}

			var doc map[string]any
			if err := yaml.Unmarshal([]byte(patched), &doc); err != nil {
				t.Fatalf("patched YAML is invalid: %v\n%s", err, patched)
			}
			if doc["external-controller"] != "127.0.0.1:9090" {
				t.Fatalf("expected external-controller=127.0.0.1:9090, got %v\n%s", doc["external-controller"], patched)
			}
			if doc["mixed-port"] != 7890 {
				t.Fatalf("expected mixed-port=7890 preserved in same document, got %v\n%s", doc["mixed-port"], patched)
			}
			if tc.secret != "" && doc["secret"] != tc.secret {
				t.Fatalf("expected secret=%q, got %v\n%s", tc.secret, doc["secret"], patched)
			}
		})
	}
}

func TestRenderEffectivePreviewAppliesRuleAndNullMerge(t *testing.T) {
	base := `mixed-port: 7890
allow-lan: true
tun:
  enable: true
mode: rule
rules:
  - MATCH,PROXY
`
	ov := &ProfileOverride{
		Enable:   true,
		RuleMode: RuleModePrepend,
		Rules: []RuleOverrideItem{
			{ID: "r1", Rule: "DOMAIN,example.com,DIRECT", Enabled: true},
		},
		YamlOverride: "mixed-port: 7895\ntun: null\n",
	}

	if HasActiveScript(ov) {
		t.Fatal("expected HasActiveScript=false without JS script")
	}

	out, err := RenderEffectivePreview(base, ov, "127.0.0.1:9090", "sec")
	if err != nil {
		t.Fatalf("RenderEffectivePreview failed: %v", err)
	}

	var doc map[string]any
	if err := yaml.Unmarshal([]byte(out), &doc); err != nil {
		t.Fatalf("unmarshal rendered YAML: %v\n%s", err, out)
	}
	if _, hasTun := doc["tun"]; hasTun {
		t.Fatalf("expected tun deleted by null merge patch, got %v", doc["tun"])
	}
	if doc["mixed-port"] != 7895 || doc["external-controller"] != "127.0.0.1:9090" || doc["secret"] != "sec" {
		t.Fatalf("unexpected rendered scalar fields: %+v", doc)
	}
	rules, ok := doc["rules"].([]any)
	if !ok || len(rules) != 2 || rules[0] != "DOMAIN,example.com,DIRECT" || rules[1] != "MATCH,PROXY" {
		t.Fatalf("unexpected rendered rules: %#v", doc["rules"])
	}
}
