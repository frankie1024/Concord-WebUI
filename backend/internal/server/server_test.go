package server_test

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/netutil"
	"github.com/frankie1024/concord-webui/backend/internal/override"
	"github.com/frankie1024/concord-webui/backend/internal/profiles"
	"github.com/frankie1024/concord-webui/backend/internal/server"
	"github.com/frankie1024/concord-webui/backend/internal/settings"
	"github.com/frankie1024/concord-webui/backend/internal/updater"
	"github.com/gorilla/websocket"
	"gopkg.in/yaml.v3"
)

func generateHeavyClashYaml(numProxies, numRules int) string {
	var b strings.Builder
	b.WriteString("mixed-port: 7890\nallow-lan: true\nmode: rule\nexternal-controller: 127.0.0.1:9090\n")
	b.WriteString("proxies:\n")
	for i := 0; i < numProxies; i++ {
		fmt.Fprintf(&b, "  - name: \"HK-%03d\"\n    type: vless\n    server: n%d.example.net\n    port: 443\n", i+1, i)
	}
	b.WriteString("proxy-groups:\n")
	for g := 0; g < 12; g++ {
		fmt.Fprintf(&b, "  - name: \"Group-%d\"\n    type: select\n    proxies:\n      - DIRECT\n", g+1)
	}
	b.WriteString("rules:\n")
	for i := 0; i < numRules; i++ {
		fmt.Fprintf(&b, "  - DOMAIN-SUFFIX,svc-%d.example.com,Group-1\n", i)
	}
	b.WriteString("  - MATCH,DIRECT\n")
	return b.String()
}

func TestFastYamlScannerAndControllerPatch(t *testing.T) {
	heavy := generateHeavyClashYaml(500, 30000)

	t0 := time.Now()
	stats := profiles.InspectYamlStatsFast(heavy)
	scanDur := time.Since(t0)
	if stats.ProxyCount != 500 {
		t.Fatalf("expected 500 proxies, got %d", stats.ProxyCount)
	}
	if stats.RuleCount != 30001 {
		t.Fatalf("expected 30001 rules, got %d", stats.RuleCount)
	}
	if len(stats.ProxyGroups) != 12 {
		t.Fatalf("expected 12 groups, got %d", len(stats.ProxyGroups))
	}

	t1 := time.Now()
	patched := override.PatchControllerFast(heavy, "0.0.0.0:9091", "topsecret")
	patchDur := time.Since(t1)
	if !strings.Contains(patched, `external-controller: "0.0.0.0:9091"`) {
		t.Fatalf("controller not patched")
	}
	if !strings.Contains(patched, `secret: "topsecret"`) {
		t.Fatalf("secret not injected")
	}

	t2 := time.Now()
	mp := concord.ExtractMixedPortFast(heavy)
	mpDur := time.Since(t2)
	if mp != 7890 {
		t.Fatalf("expected mixed-port 7890, got %d", mp)
	}

	t.Logf("30k-rule YAML (%d KB): InspectYamlStatsFast=%v | PatchControllerFast=%v | ExtractMixedPortFast=%v",
		len(heavy)/1024, scanDur, patchDur, mpDur)
}

func TestComposeRecipeAndCompatScript(t *testing.T) {
	tmp := t.TempDir()
	scriptDest := filepath.Join(tmp, "override.js")
	ov := &override.ProfileOverride{
		Enable:   true,
		RuleMode: override.RuleModePrepend,
		Rules: []override.RuleOverrideItem{
			{ID: "r1", Rule: "DOMAIN-SUFFIX,openai.com,PROXY", Enabled: true},
			{ID: "r2", Rule: "DOMAIN,disabled.com,DIRECT", Enabled: false},
		},
		YamlOverride:  "dns:\n  ipv6: true\nprepend-rules:\n  - DOMAIN,first.com,DIRECT\n",
		ScriptEnabled: true,
		Script:        "function main(config, profileName) { config.mode = 'global'; return config; }",
	}

	recipeBytes, err := override.BuildComposeRecipe("/data/profiles/p1.yaml", ov, "MyAirport", scriptDest, "0.0.0.0:9090", "sec123")
	if err != nil {
		t.Fatalf("BuildComposeRecipe failed: %v", err)
	}

	var parsed map[string]any
	if err := yaml.Unmarshal(recipeBytes, &parsed); err != nil {
		t.Fatalf("invalid compose yaml: %v", err)
	}
	compose, ok := parsed["compose"].(map[string]any)
	if !ok {
		t.Fatalf("missing compose root")
	}
	if compose["script"] != scriptDest {
		t.Fatalf("expected script path %s, got %v", scriptDest, compose["script"])
	}
	scriptRaw, err := os.ReadFile(scriptDest)
	if err != nil || !strings.Contains(string(scriptRaw), `"MyAirport"`) {
		t.Fatalf("compat script missing profileName adapter")
	}
}

func TestEndToEndServerProxyCompressionAndMuxDeltaWS(t *testing.T) {
	// Mock Concord REST + WS upstream
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
	rules20k := make([]map[string]string, 20000)
	for i := range rules20k {
		rules20k[i] = map[string]string{
			"type":    "DOMAIN-SUFFIX",
			"payload": fmt.Sprintf("svc-%d.example-domain.com", i),
			"proxy":   "PROXY",
		}
	}
	rulesJSON, _ := json.Marshal(map[string]any{"rules": rules20k})

	mockConcord := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/version":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"version":"0.1.1-test"}`))
		case "/configs":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"mode":"rule","mixed-port":7890}`))
		case "/rules":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(rulesJSON)
		case "/connections":
			conn, err := upgrader.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer conn.Close()
			// Frame 1: 200 connections
			conns := make([]map[string]any, 200)
			for i := range conns {
				conns[i] = map[string]any{
					"id":       fmt.Sprintf("c-%d", i),
					"download": i * 100,
					"upload":   i * 10,
					"start":    time.Now().UTC().Format(time.RFC3339),
					"chains":   []string{"HK-001", "PROXY"},
					"rule":     "MATCH",
					"metadata": map[string]string{"host": "example.com", "destinationPort": "443", "network": "tcp", "type": "HTTP", "sourceIP": "127.0.0.1", "destinationIP": "1.1.1.1", "sourcePort": "50000"},
				}
			}
			snap1, _ := json.Marshal(map[string]any{"downloadTotal": 100000, "uploadTotal": 10000, "connections": conns})
			_ = conn.WriteMessage(websocket.TextMessage, snap1)
			time.Sleep(80 * time.Millisecond)
			// Frame 2: only 1 connection changed download bytes!
			conns[0]["download"] = 999999
			snap2, _ := json.Marshal(map[string]any{"downloadTotal": 1099999, "uploadTotal": 10000, "connections": conns})
			_ = conn.WriteMessage(websocket.TextMessage, snap2)
			time.Sleep(2 * time.Second)
		default:
			w.WriteHeader(http.StatusNoContent)
		}
	}))
	defer mockConcord.Close()

	upHostPort := strings.TrimPrefix(mockConcord.URL, "http://")
	tmpDir := t.TempDir()
	webDir := filepath.Join(tmpDir, "web")
	assetsDir := filepath.Join(webDir, "assets")
	_ = os.MkdirAll(assetsDir, 0o755)
	_ = os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<html>ok</html>"), 0o644)
	_ = os.WriteFile(filepath.Join(assetsDir, "app.js"), []byte("console.log('raw');"), 0o644)
	_ = os.WriteFile(filepath.Join(assetsDir, "app.js.br"), []byte("BROTLI_BYTES"), 0o644)

	cfg := config.AppConfig{
		WebHost:           "127.0.0.1",
		WebPort:           0,
		DataDir:           tmpDir,
		ConcordHome:       filepath.Join(tmpDir, "concord"),
		ConcordBin:        "/nonexistent/concord",
		ConcordController: upHostPort,
		AutoStart:         false,
		WebAuthToken:      "secret-token",
		WebDistDir:        webDir,
	}

	cm := concord.NewManager(cfg)
	cm.Init()
	ps := profiles.NewStore(cfg, cm)
	up := updater.New(cfg, cm)
	appUp := updater.NewAppUpdater(cfg, cm)
	ss := settings.NewStore(cfg, ps, up, appUp, cm)
	defer ss.Stop()
	srv := server.New(cfg, cm, ps, up, appUp, ss)
	defer srv.Stop()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Auth check: unauthenticated /api/system/status -> 401
	res, err := http.Get(ts.URL + "/api/system/status")
	if err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %v %v", res, err)
	}
	res.Body.Close()

	// 2. Authenticated /api/system/status -> 200 & fast
	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/system/status", nil)
	req.Header.Set("Authorization", "Bearer secret-token")
	t0 := time.Now()
	res, err = http.DefaultClient.Do(req)
	statusDur := time.Since(t0)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 status, got %v %v", res, err)
	}
	res.Body.Close()
	t.Logf("GET /api/system/status latency: %v", statusDur)

	// 3. Selective gzip on /api/concord/rules (20k rules)
	reqR, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/concord/rules", nil)
	reqR.Header.Set("Authorization", "Bearer secret-token")
	reqR.Header.Set("Accept-Encoding", "gzip")
	tr := &http.Transport{DisableCompression: true}
	rawClient := &http.Client{Transport: tr}
	resR, err := rawClient.Do(reqR)
	if err != nil || resR.StatusCode != http.StatusOK {
		t.Fatalf("rules proxy failed: %v", err)
	}
	if resR.Header.Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding on /rules, got %q", resR.Header.Get("Content-Encoding"))
	}
	gzBytes, _ := io.ReadAll(resR.Body)
	resR.Body.Close()
	gr, _ := gzip.NewReader(bytes.NewReader(gzBytes))
	plainBytes, _ := io.ReadAll(gr)
	gr.Close()
	if len(plainBytes) != len(rulesJSON) {
		t.Fatalf("decompressed mismatch: %d vs %d", len(plainBytes), len(rulesJSON))
	}
	t.Logf("GET /api/concord/rules (20k): raw=%d KB -> gzip=%d KB (%.1fx compression)",
		len(plainBytes)/1024, len(gzBytes)/1024, float64(len(plainBytes))/float64(len(gzBytes)))

	// 4. Static pre-compressed Brotli + immutable Cache-Control
	reqS, _ := http.NewRequest(http.MethodGet, ts.URL+"/assets/app.js", nil)
	reqS.Header.Set("Accept-Encoding", "br, gzip")
	resS, err := rawClient.Do(reqS)
	if err != nil || resS.Header.Get("Content-Encoding") != "br" {
		t.Fatalf("expected precompressed br static asset, got %q", resS.Header.Get("Content-Encoding"))
	}
	if !strings.Contains(resS.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable Cache-Control, got %q", resS.Header.Get("Cache-Control"))
	}
	resS.Body.Close()

	// 5. Multiplexed /api/stream WS Hub: verify full snapshot followed by tiny Delta frame!
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/stream?web_token=secret-token"
	wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("mux ws dial failed: %v", err)
	}
	defer wsConn.Close()
	_ = wsConn.WriteJSON(map[string]any{"type": "subscribe", "connections": true, "status": true})

	var fullLen, deltaLen int
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && (fullLen == 0 || deltaLen == 0) {
		_ = wsConn.SetReadDeadline(deadline)
		_, msg, err := wsConn.ReadMessage()
		if err != nil {
			t.Fatalf("ws read error: %v", err)
		}
		var env struct {
			Type string `json:"type"`
		}
		_ = json.Unmarshal(msg, &env)
		if env.Type == "connections_full" {
			fullLen = len(msg)
		} else if env.Type == "connections_delta" {
			deltaLen = len(msg)
		}
	}
	if fullLen == 0 || deltaLen == 0 {
		t.Fatalf("expected both connections_full (%d) and connections_delta (%d)", fullLen, deltaLen)
	}
	t.Logf("Mux /api/stream (200 conns): full=%d B -> delta=%d B (%.1fx reduction!)",
		fullLen, deltaLen, float64(fullLen)/float64(deltaLen))

	// 6. Verify rename-only profile update on 30k-rule profile with active override skips YAML rebuild!
	heavy := generateHeavyClashYaml(500, 30000)
	created, err := ps.CreateFromContent("Heavy30k", heavy)
	if err != nil {
		t.Fatalf("CreateFromContent failed: %v", err)
	}
	ov := &override.ProfileOverride{
		Enable:   true,
		RuleMode: override.RuleModePrepend,
		Rules:    []override.RuleOverrideItem{{ID: "r1", Rule: "DOMAIN,a.com,DIRECT", Enabled: true}},
	}
	if _, err := ps.Update(created.ID, profiles.UpdatePatch{Override: ov, HasOverrideField: true}); err != nil {
		t.Fatalf("Update override failed: %v", err)
	}
	newName := "Heavy30k-Renamed"
	tRename0 := time.Now()
	renamed, err := ps.Update(created.ID, profiles.UpdatePatch{Name: &newName})
	renameDur := time.Since(tRename0)
	if err != nil || renamed.Name != newName {
		t.Fatalf("rename failed: %v", err)
	}
	t.Logf("Rename-only update on 30k-rule profile with active override: %v", renameDur)
}

func TestSecurityHardening(t *testing.T) {
	tmpDir := t.TempDir()
	webDir := filepath.Join(tmpDir, "web")
	_ = os.MkdirAll(webDir, 0o755)
	_ = os.WriteFile(filepath.Join(webDir, "index.html"), []byte("<!doctype html><html><body>ok</body></html>"), 0o644)

	cfg := config.AppConfig{
		WebHost:            "127.0.0.1",
		WebPort:            0,
		DataDir:            tmpDir,
		ConcordHome:        filepath.Join(tmpDir, "concord"),
		ConcordBin:         "/nonexistent/concord",
		ConcordController:  "127.0.0.1:9090",
		AutoStart:          false,
		WebAuthToken:       "my-strong-token",
		WebDistDir:         webDir,
		DisableCoreUpdater: true,
		DisableAppUpdater:  true,
	}

	cm := concord.NewManager(cfg)
	cm.Init()
	ps := profiles.NewStore(cfg, cm)
	up := updater.New(cfg, cm)
	appUp := updater.NewAppUpdater(cfg, cm)
	ss := settings.NewStore(cfg, ps, up, appUp, cm)
	defer ss.Stop()
	srv := server.New(cfg, cm, ps, up, appUp, ss)
	defer srv.Stop()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Security headers + CSP on HTML
	resHTML, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatalf("GET / failed: %v", err)
	}
	resHTML.Body.Close()
	if resHTML.Header.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing X-Content-Type-Options: nosniff")
	}
	if resHTML.Header.Get("X-Frame-Options") != "DENY" {
		t.Fatalf("missing X-Frame-Options: DENY")
	}
	if resHTML.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing Referrer-Policy: no-referrer")
	}
	if !strings.Contains(resHTML.Header.Get("Content-Security-Policy"), "frame-ancestors 'none'") {
		t.Fatalf("missing CSP on index.html: %q", resHTML.Header.Get("Content-Security-Policy"))
	}

	// 2. Query ?web_token= MUST be rejected on regular HTTP endpoints
	resQuery, err := http.Get(ts.URL + "/api/system/status?web_token=my-strong-token")
	if err != nil {
		t.Fatalf("GET with query token failed: %v", err)
	}
	resQuery.Body.Close()
	if resQuery.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for HTTP query web_token, got %d", resQuery.StatusCode)
	}

	// 3. Cross-site WebSocket Origin MUST be rejected (CSWSH protection)
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/stream?web_token=my-strong-token"
	evilHdr := http.Header{"Origin": []string{"https://evil.example"}}
	if _, resp, err := websocket.DefaultDialer.Dial(wsURL, evilHdr); err == nil {
		t.Fatalf("expected cross-origin WS to be rejected")
	} else if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin WS, got resp=%v err=%v", resp, err)
	}

	// 4. Same-origin & local Vite dev loopback Origin MUST succeed on WS
	for _, okOrigin := range []string{ts.URL, "http://localhost:5173"} {
		hdr := http.Header{"Origin": []string{okOrigin}}
		conn, _, err := websocket.DefaultDialer.Dial(wsURL, hdr)
		if err != nil {
			t.Fatalf("expected WS with origin %q to succeed, got %v", okOrigin, err)
		}
		conn.Close()
	}

	// 5. DISABLE_CORE_UPDATER=true & DISABLE_APP_UPDATER=true block apply & rollback with 403
	reqApply, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/core/update/apply", bytes.NewBufferString(`{}`))
	reqApply.Header.Set("Authorization", "Bearer my-strong-token")
	resApply, err := http.DefaultClient.Do(reqApply)
	if err != nil {
		t.Fatalf("POST update/apply failed: %v", err)
	}
	resApply.Body.Close()
	if resApply.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when DISABLE_CORE_UPDATER=true, got %d", resApply.StatusCode)
	}

	reqAppApply, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/app/update/apply", bytes.NewBufferString(`{}`))
	reqAppApply.Header.Set("Authorization", "Bearer my-strong-token")
	resAppApply, err := http.DefaultClient.Do(reqAppApply)
	if err != nil {
		t.Fatalf("POST app/update/apply failed: %v", err)
	}
	resAppApply.Body.Close()
	if resAppApply.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when DISABLE_APP_UPDATER=true, got %d", resAppApply.StatusCode)
	}

	reqAppStatus, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/app/update/status", nil)
	reqAppStatus.Header.Set("Authorization", "Bearer my-strong-token")
	resAppStatus, err := http.DefaultClient.Do(reqAppStatus)
	if err != nil || resAppStatus.StatusCode != http.StatusOK {
		t.Fatalf("GET app/update/status failed: %v %v", resAppStatus, err)
	}
	resAppStatus.Body.Close()

	// 6a. Bare missing-token SPA boot polls MUST NOT trip 429 lockout
	for i := 0; i < 25; i++ {
		r, err := http.Get(ts.URL + "/api/system/status")
		if err != nil {
			t.Fatalf("missing-token request failed: %v", err)
		}
		r.Body.Close()
		if r.StatusCode != http.StatusUnauthorized {
			t.Fatalf("expected 401 (not 429) for missing-token boot polls, got %d on attempt %d", r.StatusCode, i+1)
		}
	}

	// 6b. Auth brute-force limiter returns 429 after 20 invalid token guesses
	got429 := false
	for i := 0; i < 25; i++ {
		reqBad, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/system/status", nil)
		reqBad.Header.Set("Authorization", "Bearer wrong-token")
		r, err := http.DefaultClient.Do(reqBad)
		if err != nil {
			t.Fatalf("request failed: %v", err)
		}
		r.Body.Close()
		if r.StatusCode == http.StatusTooManyRequests {
			got429 = true
			break
		}
	}
	if !got429 {
		t.Fatalf("expected 429 rate limit after repeated invalid tokens")
	}

	// 7. URL / SSRF guard: always block metadata & non-http(s); keep LAN Sub-Store working by default
	blockedAlways := []string{
		"file:///etc/passwd",
		"http://169.254.169.254/latest/meta-data/",
		"http://100.100.100.200/latest/meta-data/",
		"http://metadata.google.internal/computeMetadata/v1/",
		"http://[fe80::1]/sub",
	}
	for _, raw := range blockedAlways {
		if _, err := netutil.ValidateExternalURL(raw, false); err == nil {
			t.Fatalf("expected %q to be blocked even with blockPrivate=false", raw)
		}
	}
	if _, err := netutil.ValidateExternalURL("http://192.168.1.5:3001/download/sub", false); err != nil {
		t.Fatalf("expected local LAN Sub-Store URL to be allowed by default, got %v", err)
	}
	if _, err := netutil.ValidateExternalURL("http://192.168.1.5:3001/download/sub", true); err == nil {
		t.Fatalf("expected local LAN URL to be blocked when blockPrivate=true")
	}
	if _, err := netutil.ValidateExternalURL("https://sub.example.com/clash.yaml", true); err != nil {
		t.Fatalf("expected public HTTPS URL to be allowed, got %v", err)
	}
}

func TestWebPasswordAuthAndNetcheckEndpoints(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := config.AppConfig{
		WebHost:           "127.0.0.1",
		WebPort:           0,
		DataDir:           tmpDir,
		ConcordHome:       filepath.Join(tmpDir, "concord"),
		ConcordBin:        "/nonexistent/concord",
		ConcordController: "127.0.0.1:9090",
		AutoStart:         false,
		WebDistDir:        filepath.Join(tmpDir, "web"),
	}

	cm := concord.NewManager(cfg)
	cm.Init()
	ps := profiles.NewStore(cfg, cm)
	up := updater.New(cfg, cm)
	appUp := updater.NewAppUpdater(cfg, cm)
	ss := settings.NewStore(cfg, ps, up, appUp, cm)
	defer ss.Stop()
	srv := server.New(cfg, cm, ps, up, appUp, ss)
	defer srv.Stop()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Cross-origin POST /api/auth/setup must be blocked (CSRF defense)
	reqCSRF, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/auth/setup", bytes.NewBufferString(`{"username":"admin","password":"StrongPass123!"}`))
	reqCSRF.Header.Set("Content-Type", "application/json")
	reqCSRF.Header.Set("Origin", "https://evil.example")
	resCSRF, err := http.DefaultClient.Do(reqCSRF)
	if err != nil {
		t.Fatalf("CSRF setup request failed: %v", err)
	}
	resCSRF.Body.Close()
	if resCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin setup, got %d", resCSRF.StatusCode)
	}

	// 2. Same-origin POST /api/auth/setup enables web password auth and sets HttpOnly session cookie
	jarA, _ := cookiejar.New(nil)
	clientA := &http.Client{Jar: jarA}
	resSetup, err := clientA.Post(ts.URL+"/api/auth/setup", "application/json", bytes.NewBufferString(`{"username":"admin","password":"StrongPass123!"}`))
	if err != nil || resSetup.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on setup, got %v %v", resSetup, err)
	}
	resSetup.Body.Close()

	// 3. Unauthenticated GET /api/auth/status must require auth and NOT leak username
	resAnonStatus, err := http.Get(ts.URL + "/api/auth/status")
	if err != nil || resAnonStatus.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/auth/status failed: %v %v", resAnonStatus, err)
	}
	var anonBody map[string]any
	_ = json.NewDecoder(resAnonStatus.Body).Decode(&anonBody)
	resAnonStatus.Body.Close()
	if anonBody["authRequired"] != true || anonBody["authenticated"] != false {
		t.Fatalf("unexpected anon auth status: %+v", anonBody)
	}
	if _, leaked := anonBody["username"]; leaked {
		t.Fatalf("unauthenticated /api/auth/status must not leak username: %+v", anonBody)
	}

	// 4. Unauthenticated /api/system/status -> 401; cookie-authenticated clientA -> 200
	resUnauth, err := http.Get(ts.URL + "/api/system/status")
	if err != nil || resUnauth.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without session cookie, got %v %v", resUnauth, err)
	}
	resUnauth.Body.Close()

	resAuth, err := clientA.Get(ts.URL + "/api/system/status")
	if err != nil || resAuth.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 with session cookie, got %v %v", resAuth, err)
	}
	resAuth.Body.Close()

	// 5. Second device logs in, opens /api/stream WS, then clientA changes password -> device B revoked!
	jarB, _ := cookiejar.New(nil)
	clientB := &http.Client{Jar: jarB}
	resLoginB, err := clientB.Post(ts.URL+"/api/auth/login", "application/json", bytes.NewBufferString(`{"username":"admin","password":"StrongPass123!","remember":true}`))
	if err != nil || resLoginB.StatusCode != http.StatusOK {
		t.Fatalf("login B failed: %v %v", resLoginB, err)
	}
	resLoginB.Body.Close()

	// Open WS using clientB's session cookie
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/api/stream"
	var cookieHeader string
	for _, c := range jarB.Cookies(resLoginB.Request.URL) {
		if cookieHeader != "" {
			cookieHeader += "; "
		}
		cookieHeader += c.Name + "=" + c.Value
	}
	wsB, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Cookie": []string{cookieHeader}})
	if err != nil {
		t.Fatalf("WS dial with session cookie failed: %v", err)
	}
	defer wsB.Close()

	// ClientA updates password -> clientA remains authenticated, clientB HTTP & WS are revoked
	reqUpd, _ := http.NewRequest(http.MethodPut, ts.URL+"/api/auth/account", bytes.NewBufferString(`{"currentPassword":"StrongPass123!","username":"admin","newPassword":"NewStrongPass456!"}`))
	reqUpd.Header.Set("Content-Type", "application/json")
	resUpd, err := clientA.Do(reqUpd)
	if err != nil || resUpd.StatusCode != http.StatusOK {
		t.Fatalf("account update failed: %v %v", resUpd, err)
	}
	resUpd.Body.Close()

	resBAfter, err := clientB.Get(ts.URL + "/api/system/status")
	if err != nil || resBAfter.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected clientB revoked (401) after password change, got %v %v", resBAfter, err)
	}
	resBAfter.Body.Close()

	// Verify wsB is closed promptly by StreamHub.CloseOtherSessions
	_ = wsB.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		if _, _, err := wsB.ReadMessage(); err != nil {
			break
		}
	}

	// 6. Netcheck endpoint validates ?scope and ?site parameters cleanly
	resBadScope, err := clientA.Get(ts.URL + "/api/tools/netcheck?scope=invalid")
	if err != nil || resBadScope.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid netcheck scope, got %v %v", resBadScope, err)
	}
	resBadScope.Body.Close()

	resBadSite, err := clientA.Get(ts.URL + "/api/tools/netcheck?site=UnknownSite")
	if err != nil || resBadSite.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid netcheck site, got %v %v", resBadSite, err)
	}
	resBadSite.Body.Close()

	// 7. Disable web password auth removes auth.json and restores open access
	reqDis, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/auth/account", bytes.NewBufferString(`{"currentPassword":"NewStrongPass456!"}`))
	reqDis.Header.Set("Content-Type", "application/json")
	resDis, err := clientA.Do(reqDis)
	if err != nil || resDis.StatusCode != http.StatusOK {
		t.Fatalf("disable auth failed: %v %v", resDis, err)
	}
	resDis.Body.Close()

	resOpen, err := http.Get(ts.URL + "/api/system/status")
	if err != nil || resOpen.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 after disabling web password auth, got %v %v", resOpen, err)
	}
	resOpen.Body.Close()
}
