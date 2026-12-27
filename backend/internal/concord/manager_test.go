package concord

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/override"
)

// buildFakeConcord compiles a tiny mock `concord` binary in a temp dir that enforces
// the real Concord `-t` CLI contract: `-t` only accepts `-c <file>` (rejects `-d`).
func buildFakeConcord(t *testing.T, mode string) string {
	t.Helper()
	dir := t.TempDir()
	srcPath := filepath.Join(dir, "main.go")
	binName := "concord"
	if runtime.GOOS == "windows" {
		binName += ".exe"
	}
	binPath := filepath.Join(dir, binName)

	src := fmt.Sprintf(`package main

import (
	"fmt"
	"os"
)

func main() {
	args := os.Args[1:]
	if len(args) == 1 && args[0] == "--version" {
		fmt.Println("concord 0.1.5")
		return
	}
	if len(args) == 3 && args[0] == "-t" && args[1] == "-c" && args[2] != "" {
		if _, err := os.Stat(args[2]); err != nil {
			fmt.Printf("{\"error\":%%q}\n", err.Error())
			os.Exit(1)
		}
		switch %q {
		case "ok":
			fmt.Println(`+"`"+`{"warnings":[]}`+"`"+`)
			return
		case "warn_with_stderr":
			fmt.Fprintln(os.Stderr, "some diagnostic notice")
			fmt.Println(`+"`"+`{"warnings":[{"level":"warning","code":"unsupported","path":"proxies[0]","message":"skipped node"}]}`+"`"+`)
			return
		case "fail":
			fmt.Println(`+"`"+`{"error":"invalid proxy config","path":"proxies[1]"}`+"`"+`)
			os.Exit(1)
		}
	}
	fmt.Fprintln(os.Stderr, "[ERROR] an argument -t does not take Usage: concord -t -c <file> [--android] [--document]")
	os.Exit(1)
}
`, mode)

	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module fakeconcord\n\ngo 1.24\n"), 0o600); err != nil {
		t.Fatalf("write fake concord go.mod: %v", err)
	}
	if err := os.WriteFile(srcPath, []byte(src), 0o600); err != nil {
		t.Fatalf("write fake concord src: %v", err)
	}
	cmd := exec.Command("go", "build", "-o", binPath, ".")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build fake concord binary: %v\n%s", err, string(out))
	}
	return binPath
}

func TestValidateConfigUsesValidConcordTestFlags(t *testing.T) {
	sampleYAML := "mixed-port: 7890\nmode: rule\nproxies: []\nrules:\n  - MATCH,DIRECT\n"

	t.Run("passes without -d flag", func(t *testing.T) {
		tmp := t.TempDir()
		binPath := buildFakeConcord(t, "ok")
		m := NewManager(config.AppConfig{
			DataDir:           tmp,
			ConcordHome:       filepath.Join(tmp, "concord"),
			ConcordBin:        binPath,
			ConcordController: "127.0.0.1:9090",
		})
		m.Init()

		res := m.ValidateConfig(sampleYAML)
		if !res.Valid || res.Engine != "concord" {
			t.Fatalf("expected valid concord result, got %+v", res)
		}
	})

	t.Run("parses stdout JSON warnings even when stderr has diagnostics", func(t *testing.T) {
		tmp := t.TempDir()
		binPath := buildFakeConcord(t, "warn_with_stderr")
		m := NewManager(config.AppConfig{
			DataDir:           tmp,
			ConcordHome:       filepath.Join(tmp, "concord"),
			ConcordBin:        binPath,
			ConcordController: "127.0.0.1:9090",
		})
		m.Init()

		res := m.ValidateConfig(sampleYAML)
		if !res.Valid || len(res.Warnings) != 1 || !strings.Contains(res.Warnings[0], "[proxies[0]] skipped node") {
			t.Fatalf("expected valid result with parsed warning, got %+v", res)
		}
	})

	t.Run("surfaces structured error and path on failure", func(t *testing.T) {
		tmp := t.TempDir()
		binPath := buildFakeConcord(t, "fail")
		m := NewManager(config.AppConfig{
			DataDir:           tmp,
			ConcordHome:       filepath.Join(tmp, "concord"),
			ConcordBin:        binPath,
			ConcordController: "127.0.0.1:9090",
		})
		m.Init()

		res := m.ValidateConfig(sampleYAML)
		if res.Valid || !strings.Contains(res.Output, "[proxies[1]] invalid proxy config") {
			t.Fatalf("expected structured error output, got %+v", res)
		}
	})
}

func TestWriteActiveComposeTracksOverriddenPortAndSecret(t *testing.T) {
	tmp := t.TempDir()
	m := NewManager(config.AppConfig{
		DataDir:           tmp,
		ConcordHome:       filepath.Join(tmp, "concord"),
		ConcordBin:        "/nonexistent/concord",
		ConcordController: "127.0.0.1:9090",
	})

	baseYAML := "mixed-port: 7891\nsecret: base-secret\nmode: rule\n"
	ov := &override.ProfileOverride{
		Enable:       true,
		YamlOverride: "mixed-port: 7890\nsecret: override-secret\n",
	}
	if _, err := m.WriteActiveCompose(filepath.Join(tmp, "src.yaml"), ov, "Test", baseYAML); err != nil {
		t.Fatalf("WriteActiveCompose failed: %v", err)
	}
	if got := m.GetMixedPort(); got != 7890 {
		t.Fatalf("expected overridden mixed-port 7890, got %d", got)
	}
	if got := m.GetUpstreamSecret(); got != "override-secret" {
		t.Fatalf("expected overridden secret, got %q", got)
	}
}
