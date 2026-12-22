package tools

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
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
	ViaProxy bool   `json:"viaProxy"`
}

type SiteProbeResult struct {
	Name      string `json:"name"`
	Host      string `json:"host"`
	OK        bool   `json:"ok"`
	LatencyMs *int64 `json:"latencyMs"`
	Error     string `json:"error,omitempty"`
}

type NetCheckResponse struct {
	CheckedAt string            `json:"checkedAt"`
	ProxyPort *int              `json:"proxyPort"`
	ViaProxy  bool              `json:"viaProxy"`
	ExitIP    *ExitIpInfo       `json:"exitIp"`
	Probes    []SiteProbeResult `json:"probes"`
}

var probeTargets = []struct {
	Name string
	Host string
	Port int
}{
	{"Baidu", "www.baidu.com", 443},
	{"Cloudflare", "1.1.1.1", 443},
	{"GitHub", "github.com", 443},
	{"Google", "www.google.com", 443},
	{"YouTube", "www.youtube.com", 443},
	{"OpenAI", "api.openai.com", 443},
}

func RunNetCheck(ctx context.Context, cm *concord.Manager) NetCheckResponse {
	var proxyPort *int
	if cm.IsRunning() {
		p := cm.GetMixedPort() // O(1) cached (<10ns, zero YAML parse!)
		proxyPort = &p
	}

	var (
		exitIP *ExitIpInfo
		probes = make([]SiteProbeResult, len(probeTargets))
		wg     sync.WaitGroup
	)

	wg.Add(1)
	go func() {
		defer wg.Done()
		exitIP = fetchExitIP(ctx, proxyPort)
	}()

	for i, target := range probeTargets {
		wg.Add(1)
		go func(idx int, name, host string, port int) {
			defer wg.Done()
			var (
				lat int64
				err error
			)
			if proxyPort != nil {
				lat, err = probeConnectViaProxy(ctx, *proxyPort, host, port, 5*time.Second)
			} else {
				lat, err = probeTCPDirect(ctx, host, port, 4*time.Second)
			}
			if err != nil {
				probes[idx] = SiteProbeResult{Name: name, Host: host, OK: false, LatencyMs: nil, Error: err.Error()}
			} else {
				probes[idx] = SiteProbeResult{Name: name, Host: host, OK: true, LatencyMs: &lat}
			}
		}(i, target.Name, target.Host, target.Port)
	}

	wg.Wait()

	return NetCheckResponse{
		CheckedAt: time.Now().UTC().Format(time.RFC3339),
		ProxyPort: proxyPort,
		ViaProxy:  proxyPort != nil,
		ExitIP:    exitIP,
		Probes:    probes,
	}
}

func fetchExitIP(ctx context.Context, proxyPort *int) *ExitIpInfo {
	targetURL := "http://ip-api.com/json/?lang=zh-CN&fields=status,country,regionName,city,isp,as,query"
	tr := &http.Transport{}
	if proxyPort != nil {
		pURL, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", *proxyPort))
		tr.Proxy = http.ProxyURL(pURL)
	}
	client := &http.Client{Transport: tr, Timeout: 6500 * time.Millisecond}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", "Concord-WebUI/"+config.AppVersion)
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	if err != nil {
		return nil
	}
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
	return &ExitIpInfo{
		IP:       data.Query,
		Country:  data.Country,
		Region:   data.RegionName,
		City:     data.City,
		ISP:      data.ISP,
		ASN:      data.AS,
		ViaProxy: proxyPort != nil,
	}
}

func probeConnectViaProxy(ctx context.Context, proxyPort int, host string, port int, timeout time.Duration) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	d := net.Dialer{Timeout: timeout}
	conn, err := d.DialContext(ctx, "tcp", fmt.Sprintf("127.0.0.1:%d", proxyPort))
	if err != nil {
		return 0, err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(timeout))

	target := fmt.Sprintf("%s:%d", host, port)
	if _, err := fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target); err != nil {
		return 0, err
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
	if err != nil {
		return 0, err
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return time.Since(start).Milliseconds(), nil
}

func probeTCPDirect(ctx context.Context, host string, port int, timeout time.Duration) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	start := time.Now()
	d := net.Dialer{Timeout: timeout}
	conn, err := d.DialContext(ctx, "tcp", fmt.Sprintf("%s:%d", host, port))
	if err != nil {
		return 0, err
	}
	conn.Close()
	return time.Since(start).Milliseconds(), nil
}
