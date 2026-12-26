package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
)

type ExitIpInfo struct {
	IP       string `json:"ip"`
	Country  string `json:"country,omitempty"`
	Region   string `json:"region,omitempty"`
	City     string `json:"city,omitempty"`
	ISP      string `json:"isp,omitempty"`
	ASN      string `json:"asn,omitempty"`
	Provider string `json:"provider,omitempty"`
	ViaProxy bool   `json:"viaProxy"`
}

type SiteProbeResult struct {
	Name       string `json:"name"`
	Host       string `json:"host"`
	OK         bool   `json:"ok"`
	Blocked    bool   `json:"blocked,omitempty"`
	StatusCode *int   `json:"statusCode,omitempty"`
	LatencyMs  *int64 `json:"latencyMs"`
	Error      string `json:"error,omitempty"`
}

type NetCheckResponse struct {
	CheckedAt string            `json:"checkedAt"`
	ProxyPort *int              `json:"proxyPort"`
	ViaProxy  bool              `json:"viaProxy"`
	ExitIP    *ExitIpInfo       `json:"exitIp"`
	Probes    []SiteProbeResult `json:"probes"`
}

type NetCheckOptions struct {
	Scope string   // "", "all", "ip", "sites"
	Site  string   // optional single site name (case-insensitive)
	Sites []string // optional subset of site names
}

type ProbeTarget struct {
	Name       string
	Host       string
	Method     string
	URL        string
	IsStatusOK func(status int) bool
}

func standardStatusOK(status int) bool {
	return status >= 200 && status < 400
}

// openAIStatusOK treats HTTP 401 on /v1/models as reachable (no API key supplied),
// while 403/429/451/5xx indicate regional/WAF block or upstream failure.
func openAIStatusOK(status int) bool {
	return (status >= 200 && status < 400) || status == http.StatusUnauthorized
}

var defaultProbeTargets = []ProbeTarget{
	{Name: "Google", Host: "www.google.com", Method: http.MethodGet, URL: "https://www.google.com/generate_204", IsStatusOK: standardStatusOK},
	{Name: "GitHub", Host: "github.com", Method: http.MethodHead, URL: "https://github.com/", IsStatusOK: standardStatusOK},
	{Name: "OpenAI", Host: "api.openai.com", Method: http.MethodGet, URL: "https://api.openai.com/v1/models", IsStatusOK: openAIStatusOK},
	{Name: "Cloudflare", Host: "cp.cloudflare.com", Method: http.MethodGet, URL: "https://cp.cloudflare.com/generate_204", IsStatusOK: standardStatusOK},
	{Name: "YouTube", Host: "www.youtube.com", Method: http.MethodGet, URL: "https://www.youtube.com/generate_204", IsStatusOK: standardStatusOK},
	{Name: "Baidu", Host: "www.baidu.com", Method: http.MethodHead, URL: "https://www.baidu.com/", IsStatusOK: standardStatusOK},
}

type ExitIPProvider struct {
	Name  string
	URL   string
	Parse func(body []byte) *ExitIpInfo
}

var defaultExitIPProviders = []ExitIPProvider{
	{
		Name:  "ipwho.is",
		URL:   "https://ipwho.is/?lang=zh-CN",
		Parse: parseIPWhoIs,
	},
	{
		Name:  "ip.sb",
		URL:   "https://api.ip.sb/geoip",
		Parse: parseIPSb,
	},
	{
		Name:  "ipinfo.io",
		URL:   "https://ipinfo.io/json",
		Parse: parseIPInfo,
	},
	{
		Name:  "ip-api.com",
		URL:   "http://ip-api.com/json/?lang=zh-CN&fields=status,country,regionName,city,isp,as,query",
		Parse: parseIPAPI,
	},
}

func RunNetCheck(ctx context.Context, cm *concord.Manager) NetCheckResponse {
	res, _ := RunNetCheckWithOptions(ctx, cm, NetCheckOptions{})
	return res
}

func RunNetCheckWithOptions(ctx context.Context, cm *concord.Manager, opts NetCheckOptions) (NetCheckResponse, error) {
	scope := strings.ToLower(strings.TrimSpace(opts.Scope))
	if opts.Site != "" {
		scope = "sites"
	}
	if scope == "" {
		scope = "all"
	}
	if scope != "all" && scope != "ip" && scope != "sites" {
		return NetCheckResponse{}, fmt.Errorf("invalid netcheck scope %q", opts.Scope)
	}

	var targets []ProbeTarget
	if scope == "all" || scope == "sites" {
		var err error
		targets, err = resolveProbeTargets(opts)
		if err != nil {
			return NetCheckResponse{}, err
		}
	}

	var proxyPort *int
	if cm != nil && cm.IsRunning() {
		p := cm.GetMixedPort() // O(1) cached (<10ns, zero YAML parse!)
		proxyPort = &p
	}

	tr := &http.Transport{
		DisableKeepAlives:   true,
		TLSHandshakeTimeout: 4 * time.Second,
		DialContext: (&net.Dialer{
			Timeout: 4 * time.Second,
		}).DialContext,
	}
	if proxyPort != nil {
		pURL, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", *proxyPort))
		tr.Proxy = http.ProxyURL(pURL)
	}
	defer tr.CloseIdleConnections()

	client := &http.Client{
		Transport: tr,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	var (
		exitIP *ExitIpInfo
		probes = make([]SiteProbeResult, len(targets))
		wg     sync.WaitGroup
	)

	if scope == "all" || scope == "ip" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			exitIP = FetchExitIPWithProviders(ctx, client, defaultExitIPProviders, proxyPort != nil)
		}()
	}

	for i, target := range targets {
		wg.Add(1)
		go func(idx int, t ProbeTarget) {
			defer wg.Done()
			probes[idx] = ProbeSiteHTTP(ctx, client, t, 6*time.Second)
		}(i, target)
	}

	wg.Wait()

	return NetCheckResponse{
		CheckedAt: time.Now().UTC().Format(time.RFC3339),
		ProxyPort: proxyPort,
		ViaProxy:  proxyPort != nil,
		ExitIP:    exitIP,
		Probes:    probes,
	}, nil
}

func resolveProbeTargets(opts NetCheckOptions) ([]ProbeTarget, error) {
	if single := strings.TrimSpace(opts.Site); single != "" {
		for _, t := range defaultProbeTargets {
			if strings.EqualFold(t.Name, single) {
				return []ProbeTarget{t}, nil
			}
		}
		return nil, fmt.Errorf("unsupported probe site %q", single)
	}
	if len(opts.Sites) > 0 {
		out := make([]ProbeTarget, 0, len(opts.Sites))
		seen := make(map[string]struct{}, len(opts.Sites))
		for _, raw := range opts.Sites {
			name := strings.TrimSpace(raw)
			if name == "" {
				continue
			}
			for _, t := range defaultProbeTargets {
				if strings.EqualFold(t.Name, name) {
					if _, dup := seen[t.Name]; !dup {
						seen[t.Name] = struct{}{}
						out = append(out, t)
					}
					break
				}
			}
		}
		if len(out) == 0 {
			return nil, errors.New("no supported probe sites requested")
		}
		return out, nil
	}
	return defaultProbeTargets, nil
}

// FetchExitIPWithProviders queries exit IP providers in order with a tight per-provider
// timeout so rate-limited (HTTP 429) or unreachable providers fall back cleanly.
func FetchExitIPWithProviders(
	ctx context.Context,
	client *http.Client,
	providers []ExitIPProvider,
	viaProxy bool,
) *ExitIpInfo {
	for _, p := range providers {
		if ctx.Err() != nil {
			return nil
		}
		attemptCtx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
		req, err := http.NewRequestWithContext(attemptCtx, http.MethodGet, p.URL, nil)
		if err != nil {
			cancel()
			continue
		}
		req.Header.Set("User-Agent", "Concord-WebUI/"+config.AppVersion)
		req.Header.Set("Accept", "application/json")

		resp, err := client.Do(req)
		if err != nil {
			cancel()
			continue
		}
		var body []byte
		if resp.StatusCode == http.StatusOK {
			body, err = io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		} else {
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			err = fmt.Errorf("HTTP %d", resp.StatusCode)
		}
		resp.Body.Close()
		cancel()

		if err != nil || len(body) == 0 {
			continue
		}
		if info := p.Parse(body); info != nil && net.ParseIP(info.IP) != nil {
			info.Provider = p.Name
			info.ViaProxy = viaProxy
			return info
		}
	}
	return nil
}

// ProbeSiteHTTP performs an end-to-end HTTP(S) probe (TCP + TLS + HTTP TTFB) without following
// redirects, distinguishing clean reachability from WAF/regional HTTP blocks (403/429/451).
func ProbeSiteHTTP(ctx context.Context, client *http.Client, target ProbeTarget, timeout time.Duration) SiteProbeResult {
	probeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	method := target.Method
	if method == "" {
		method = http.MethodGet
	}
	req, err := http.NewRequestWithContext(probeCtx, method, target.URL, nil)
	if err != nil {
		return SiteProbeResult{Name: target.Name, Host: target.Host, OK: false, Error: err.Error()}
	}
	req.Header.Set("User-Agent", "Concord-WebUI/"+config.AppVersion)

	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		msg := "连接失败"
		if errors.Is(err, context.DeadlineExceeded) {
			msg = "超时"
		} else if ne, ok := err.(net.Error); ok && ne.Timeout() {
			msg = "超时"
		}
		return SiteProbeResult{
			Name:  target.Name,
			Host:  target.Host,
			OK:    false,
			Error: msg,
		}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	resp.Body.Close()

	lat := time.Since(start).Milliseconds()
	code := resp.StatusCode
	checkOK := target.IsStatusOK
	if checkOK == nil {
		checkOK = standardStatusOK
	}
	if checkOK(code) {
		return SiteProbeResult{
			Name:       target.Name,
			Host:       target.Host,
			OK:         true,
			StatusCode: &code,
			LatencyMs:  &lat,
		}
	}
	return SiteProbeResult{
		Name:       target.Name,
		Host:       target.Host,
		OK:         false,
		Blocked:    true,
		StatusCode: &code,
		LatencyMs:  &lat,
		Error:      fmt.Sprintf("HTTP %d", code),
	}
}

func formatASN(asn int) string {
	if asn <= 0 {
		return ""
	}
	return "AS" + strconv.Itoa(asn)
}

func parseASOrg(org string) (string, string) {
	org = strings.TrimSpace(org)
	if !strings.HasPrefix(strings.ToUpper(org), "AS") {
		return "", org
	}
	space := strings.IndexByte(org, ' ')
	if space < 0 {
		if _, err := strconv.Atoi(org[2:]); err == nil {
			return strings.ToUpper(org), ""
		}
		return "", org
	}
	head := org[:space]
	if _, err := strconv.Atoi(head[2:]); err != nil {
		return "", org
	}
	return strings.ToUpper(head), strings.TrimSpace(org[space+1:])
}

func parseIPWhoIs(body []byte) *ExitIpInfo {
	var data struct {
		Success    bool   `json:"success"`
		IP         string `json:"ip"`
		Country    string `json:"country"`
		Region     string `json:"region"`
		City       string `json:"city"`
		Connection struct {
			ASN int    `json:"asn"`
			ISP string `json:"isp"`
			Org string `json:"org"`
		} `json:"connection"`
	}
	if json.Unmarshal(body, &data) != nil || !data.Success || data.IP == "" {
		return nil
	}
	isp := strings.TrimSpace(data.Connection.ISP)
	if isp == "" {
		isp = strings.TrimSpace(data.Connection.Org)
	}
	return &ExitIpInfo{
		IP:      strings.TrimSpace(data.IP),
		Country: strings.TrimSpace(data.Country),
		Region:  strings.TrimSpace(data.Region),
		City:    strings.TrimSpace(data.City),
		ISP:     isp,
		ASN:     formatASN(data.Connection.ASN),
	}
}

func parseIPSb(body []byte) *ExitIpInfo {
	var data struct {
		IP           string `json:"ip"`
		Country      string `json:"country"`
		Region       string `json:"region"`
		City         string `json:"city"`
		ISP          string `json:"isp"`
		Organization string `json:"organization"`
		ASN          int    `json:"asn"`
	}
	if json.Unmarshal(body, &data) != nil || data.IP == "" {
		return nil
	}
	isp := strings.TrimSpace(data.ISP)
	if isp == "" {
		isp = strings.TrimSpace(data.Organization)
	}
	return &ExitIpInfo{
		IP:      strings.TrimSpace(data.IP),
		Country: strings.TrimSpace(data.Country),
		Region:  strings.TrimSpace(data.Region),
		City:    strings.TrimSpace(data.City),
		ISP:     isp,
		ASN:     formatASN(data.ASN),
	}
}

func parseIPInfo(body []byte) *ExitIpInfo {
	var data struct {
		IP      string `json:"ip"`
		Country string `json:"country"`
		Region  string `json:"region"`
		City    string `json:"city"`
		Org     string `json:"org"`
	}
	if json.Unmarshal(body, &data) != nil || data.IP == "" {
		return nil
	}
	asn, isp := parseASOrg(data.Org)
	return &ExitIpInfo{
		IP:      strings.TrimSpace(data.IP),
		Country: strings.TrimSpace(data.Country),
		Region:  strings.TrimSpace(data.Region),
		City:    strings.TrimSpace(data.City),
		ISP:     isp,
		ASN:     asn,
	}
}

func parseIPAPI(body []byte) *ExitIpInfo {
	var data struct {
		Status     string `json:"status"`
		Query      string `json:"query"`
		Country    string `json:"country"`
		RegionName string `json:"regionName"`
		City       string `json:"city"`
		ISP        string `json:"isp"`
		AS         string `json:"as"`
	}
	if json.Unmarshal(body, &data) != nil || data.Status != "success" || data.Query == "" {
		return nil
	}
	asn, parsedOrg := parseASOrg(data.AS)
	isp := strings.TrimSpace(data.ISP)
	if isp == "" {
		isp = parsedOrg
	}
	return &ExitIpInfo{
		IP:      strings.TrimSpace(data.Query),
		Country: strings.TrimSpace(data.Country),
		Region:  strings.TrimSpace(data.RegionName),
		City:    strings.TrimSpace(data.City),
		ISP:     isp,
		ASN:     asn,
	}
}
