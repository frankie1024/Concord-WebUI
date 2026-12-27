package profiles_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/override"
	"github.com/frankie1024/concord-webui/backend/internal/profiles"
)

const validSubV1 = `mixed-port: 7890
allow-lan: true
mode: rule
proxies:
  - name: "Node-A"
    type: ss
    server: 1.2.3.4
    port: 443
proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - Node-A
rules:
  - MATCH,PROXY
`

const validSubV2 = `mixed-port: 7890
allow-lan: true
mode: rule
proxies:
  - name: "Node-A"
    type: ss
    server: 1.2.3.4
    port: 443
  - name: "Node-B"
    type: ss
    server: 5.6.7.8
    port: 443
proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - Node-A
      - Node-B
rules:
  - MATCH,PROXY
`

func newTestStore(t *testing.T) (*profiles.Store, *concord.Manager) {
	t.Helper()
	tmp := t.TempDir()
	cfg := config.AppConfig{
		DataDir:                   tmp,
		ConcordHome:               filepath.Join(tmp, "concord"),
		ConcordBin:                "/nonexistent/concord",
		ConcordController:         "127.0.0.1:9090",
		AutoStart:                 false,
		BlockPrivateSubscriptions: false,
	}
	cm := concord.NewManager(cfg)
	cm.Init()
	ps := profiles.NewStore(cfg, cm)
	return ps, cm
}

func TestRefreshFailurePreservesSnapshotAndRecordsError(t *testing.T) {
	var stage atomic.Int32
	stage.Store(1)

	subSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		switch stage.Load() {
		case 1:
			w.Header().Set("Content-Type", "text/yaml")
			_, _ = w.Write([]byte(validSubV1))
		case 2:
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte("upstream down"))
		case 3:
			// Not a valid YAML mapping (e.g. HTML error page)
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("<html>502 Bad Gateway</html>"))
		case 4:
			w.Header().Set("Content-Type", "text/yaml")
			_, _ = w.Write([]byte(validSubV2))
		}
	}))
	defer subSrv.Close()

	ps, _ := newTestStore(t)

	imported, err := ps.ImportFromURL(context.Background(), subSrv.URL+"/sub.yaml", "Airport", profiles.ImportOptions{})
	if err != nil {
		t.Fatalf("ImportFromURL failed: %v", err)
	}
	if _, err := ps.Activate(imported.ID); err != nil {
		t.Fatalf("Activate failed: %v", err)
	}
	origUpdatedAt := imported.UpdatedAt

	// Stage 2: HTTP 502 failure must keep V1 snapshot intact and record refresh error
	stage.Store(2)
	if _, err := ps.Refresh(context.Background(), imported.ID); err == nil {
		t.Fatal("expected Refresh to fail on HTTP 502")
	}
	afterErr := ps.GetByID(imported.ID)
	if afterErr.LastRefreshStatus != "error" || afterErr.LastRefreshError == "" || afterErr.LastRefreshAt == "" {
		t.Fatalf("expected refresh error metadata recorded, got %+v", afterErr)
	}
	if afterErr.UpdatedAt != origUpdatedAt || afterErr.ProxyCount != 1 {
		t.Fatalf("expected previous snapshot metadata preserved, got updatedAt=%s proxyCount=%d", afterErr.UpdatedAt, afterErr.ProxyCount)
	}
	diskContent, err := ps.GetContent(imported.ID)
	if err != nil || !strings.Contains(diskContent, "Node-A") {
		t.Fatalf("expected working YAML snapshot preserved on disk, err=%v", err)
	}

	// Stage 3: Invalid YAML response must also preserve V1 snapshot
	stage.Store(3)
	if _, err := ps.Refresh(context.Background(), imported.ID); err == nil {
		t.Fatal("expected Refresh to fail on HTML response")
	}
	diskContent, _ = ps.GetContent(imported.ID)
	if !strings.Contains(diskContent, "Node-A") {
		t.Fatal("expected V1 YAML still preserved after bad payload")
	}

	// Stage 4: Valid V2 refresh succeeds and clears LastRefreshError
	stage.Store(4)
	refreshed, err := ps.Refresh(context.Background(), imported.ID)
	if err != nil {
		t.Fatalf("expected V2 refresh to succeed, got %v", err)
	}
	if refreshed.ProxyCount != 2 || refreshed.LastRefreshStatus != "ok" || refreshed.LastRefreshError != "" {
		t.Fatalf("expected clean ok status and 2 proxies, got %+v", refreshed)
	}
}

func TestActiveProfileInvalidUpdateDoesNotCorruptDisk(t *testing.T) {
	ps, cm := newTestStore(t)

	created, err := ps.CreateFromContent("Local", validSubV1)
	if err != nil {
		t.Fatalf("CreateFromContent failed: %v", err)
	}
	if _, err := ps.Activate(created.ID); err != nil {
		t.Fatalf("Activate failed: %v", err)
	}
	beforeConfig, err := os.ReadFile(cm.ConfigFilePath())
	if err != nil {
		t.Fatalf("missing active config.yaml: %v", err)
	}

	// Attempt invalid override YAML on active profile
	_, err = ps.Update(created.ID, profiles.UpdatePatch{
		HasOverrideField: true,
		Override: &override.ProfileOverride{
			Enable:       true,
			YamlOverride: ":\n  - [broken",
		},
	})
	if err == nil {
		t.Fatal("expected invalid override YAML to fail")
	}

	afterConfig, err := os.ReadFile(cm.ConfigFilePath())
	if err != nil || string(afterConfig) != string(beforeConfig) {
		t.Fatal("active config.yaml was modified despite invalid update")
	}
}

func TestSnapshotAndRestoreActiveRuntime(t *testing.T) {
	_, cm := newTestStore(t)

	if _, err := cm.WriteActiveDirect(validSubV1); err != nil {
		t.Fatalf("WriteActiveDirect failed: %v", err)
	}
	snap := cm.SnapshotActiveRuntime()

	// Mutate runtime into a compose entry with a different mixed-port
	ov := &override.ProfileOverride{
		Enable:       true,
		YamlOverride: "mixed-port: 7899\n",
	}
	if _, err := cm.WriteActiveCompose(cm.ConfigFilePath(), ov, "Test", validSubV1); err != nil {
		t.Fatalf("WriteActiveCompose failed: %v", err)
	}
	if cm.GetMixedPort() != 7899 || cm.GetActiveEntryFile() != cm.ComposeFilePath() {
		t.Fatalf("expected mutated compose runtime, got port=%d entry=%s", cm.GetMixedPort(), cm.GetActiveEntryFile())
	}

	// Restore snapshot and confirm everything reverted cleanly
	if err := cm.RestoreActiveRuntime(snap); err != nil {
		t.Fatalf("RestoreActiveRuntime failed: %v", err)
	}
	if cm.GetMixedPort() != 7890 || cm.GetActiveEntryFile() != cm.ConfigFilePath() {
		t.Fatalf("expected restored direct runtime, got port=%d entry=%s", cm.GetMixedPort(), cm.GetActiveEntryFile())
	}
	if _, err := os.Stat(cm.ComposeFilePath()); !os.IsNotExist(err) {
		t.Fatalf("expected compose file removed on restore, err=%v", err)
	}
}

func TestRuleAndYamlOverrideAppliesDirectConfigWithoutCompose(t *testing.T) {
	ps, cm := newTestStore(t)

	created, err := ps.CreateFromContent("DirectOverride", validSubV1)
	if err != nil {
		t.Fatalf("CreateFromContent failed: %v", err)
	}
	if _, err := ps.Activate(created.ID); err != nil {
		t.Fatalf("Activate failed: %v", err)
	}

	_, err = ps.Update(created.ID, profiles.UpdatePatch{
		HasOverrideField: true,
		Override: &override.ProfileOverride{
			Enable:   true,
			RuleMode: override.RuleModePrepend,
			Rules: []override.RuleOverrideItem{
				{ID: "r1", Rule: "DOMAIN,override.test,DIRECT", Enabled: true},
			},
			YamlOverride: "mixed-port: 7898\n",
		},
	})
	if err != nil {
		t.Fatalf("Update with rule/YAML override failed: %v", err)
	}

	if cm.GetActiveEntryFile() != cm.ConfigFilePath() {
		t.Fatalf("expected direct config.yaml entry without JS script, got %s", cm.GetActiveEntryFile())
	}
	if cm.GetMixedPort() != 7898 {
		t.Fatalf("expected updated mixed-port 7898, got %d", cm.GetMixedPort())
	}
	cfgBytes, err := os.ReadFile(cm.ConfigFilePath())
	if err != nil {
		t.Fatalf("read active config.yaml: %v", err)
	}
	if !strings.Contains(string(cfgBytes), "DOMAIN,override.test,DIRECT") {
		t.Fatalf("expected rendered rule override inside active config.yaml, got:\n%s", string(cfgBytes))
	}
}
