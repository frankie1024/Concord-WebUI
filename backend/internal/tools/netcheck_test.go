package tools

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestFetchExitIPWithProvidersFallback(t *testing.T) {
	srv429 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"message":"rate limited"}`))
	}))
	defer srv429.Close()

	srvBadJSON := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`not-json`))
	}))
	defer srvBadJSON.Close()

	srvIPInfo := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ip":"203.0.113.42","country":"JP","region":"Tokyo","city":"Tokyo","org":"AS13335 Cloudflare, Inc."}`))
	}))
	defer srvIPInfo.Close()

	providers := []ExitIPProvider{
		{Name: "p1-429", URL: srv429.URL, Parse: parseIPWhoIs},
		{Name: "p2-bad", URL: srvBadJSON.URL, Parse: parseIPSb},
		{Name: "ipinfo.io", URL: srvIPInfo.URL, Parse: parseIPInfo},
	}

	info := FetchExitIPWithProviders(context.Background(), http.DefaultClient, providers, true)
	if info == nil {
		t.Fatal("expected fallback provider to return ExitIpInfo, got nil")
	}
	if info.IP != "203.0.113.42" {
		t.Fatalf("expected IP 203.0.113.42, got %q", info.IP)
	}
	if info.ASN != "AS13335" {
		t.Fatalf("expected ASN AS13335, got %q", info.ASN)
	}
	if info.ISP != "Cloudflare, Inc." {
		t.Fatalf("expected ISP Cloudflare, Inc., got %q", info.ISP)
	}
	if info.Provider != "ipinfo.io" || !info.ViaProxy {
		t.Fatalf("unexpected provider/viaProxy: %+v", info)
	}
}

func TestProbeSiteHTTPStatusClassification(t *testing.T) {
	redirectFollowed := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/204":
			w.WriteHeader(http.StatusNoContent)
		case "/openai-401":
			w.WriteHeader(http.StatusUnauthorized)
		case "/openai-403":
			w.WriteHeader(http.StatusForbidden)
		case "/redirect":
			w.Header().Set("Location", "/redirect-target")
			w.WriteHeader(http.StatusFound)
		case "/redirect-target":
			redirectFollowed = true
			w.WriteHeader(http.StatusOK)
		case "/slow":
			time.Sleep(250 * time.Millisecond)
			w.WriteHeader(http.StatusOK)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	client := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	// 1. Standard 204 -> OK
	r204 := ProbeSiteHTTP(context.Background(), client, ProbeTarget{
		Name: "Google", Host: "www.google.com", Method: http.MethodGet, URL: srv.URL + "/204", IsStatusOK: standardStatusOK,
	}, 2*time.Second)
	if !r204.OK || r204.Blocked || r204.StatusCode == nil || *r204.StatusCode != 204 || r204.LatencyMs == nil {
		t.Fatalf("expected 204 OK, got %+v", r204)
	}

	// 2. OpenAI 401 -> OK (reachable without API key)
	r401 := ProbeSiteHTTP(context.Background(), client, ProbeTarget{
		Name: "OpenAI", Host: "api.openai.com", Method: http.MethodGet, URL: srv.URL + "/openai-401", IsStatusOK: openAIStatusOK,
	}, 2*time.Second)
	if !r401.OK || r401.Blocked || r401.StatusCode == nil || *r401.StatusCode != 401 {
		t.Fatalf("expected OpenAI 401 to be OK, got %+v", r401)
	}

	// 3. OpenAI 403 -> Blocked
	r403 := ProbeSiteHTTP(context.Background(), client, ProbeTarget{
		Name: "OpenAI", Host: "api.openai.com", Method: http.MethodGet, URL: srv.URL + "/openai-403", IsStatusOK: openAIStatusOK,
	}, 2*time.Second)
	if r403.OK || !r403.Blocked || r403.StatusCode == nil || *r403.StatusCode != 403 || r403.Error != "HTTP 403" {
		t.Fatalf("expected OpenAI 403 to be Blocked, got %+v", r403)
	}

	// 4. Redirect is not followed
	r302 := ProbeSiteHTTP(context.Background(), client, ProbeTarget{
		Name: "GitHub", Host: "github.com", Method: http.MethodHead, URL: srv.URL + "/redirect", IsStatusOK: standardStatusOK,
	}, 2*time.Second)
	if !r302.OK || redirectFollowed || r302.StatusCode == nil || *r302.StatusCode != 302 {
		t.Fatalf("expected 302 without following redirect, got %+v (followed=%v)", r302, redirectFollowed)
	}

	// 5. Timeout returns clean error
	rSlow := ProbeSiteHTTP(context.Background(), client, ProbeTarget{
		Name: "Slow", Host: "slow.test", Method: http.MethodGet, URL: srv.URL + "/slow", IsStatusOK: standardStatusOK,
	}, 50*time.Millisecond)
	if rSlow.OK || rSlow.Blocked || rSlow.Error != "超时" {
		t.Fatalf("expected timeout error, got %+v", rSlow)
	}
}

func TestResolveProbeTargetsAndOptionsValidation(t *testing.T) {
	if _, err := RunNetCheckWithOptions(context.Background(), nil, NetCheckOptions{Scope: "bogus"}); err == nil {
		t.Fatal("expected error for invalid scope")
	}
	if _, err := RunNetCheckWithOptions(context.Background(), nil, NetCheckOptions{Site: "NonExistentSite"}); err == nil {
		t.Fatal("expected error for unknown site")
	}

	targets, err := resolveProbeTargets(NetCheckOptions{Sites: []string{"openai", "Google", "openai", "Unknown"}})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(targets) != 2 || targets[0].Name != "OpenAI" || targets[1].Name != "Google" {
		t.Fatalf("unexpected resolved targets: %+v", targets)
	}
}
