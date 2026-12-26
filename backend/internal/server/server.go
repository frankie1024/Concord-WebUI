package server

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/auth"
	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/override"
	"github.com/frankie1024/concord-webui/backend/internal/profiles"
	"github.com/frankie1024/concord-webui/backend/internal/proxy"
	"github.com/frankie1024/concord-webui/backend/internal/settings"
	"github.com/frankie1024/concord-webui/backend/internal/tools"
	"github.com/frankie1024/concord-webui/backend/internal/updater"
)

type EnvironmentCapabilities struct {
	InDocker          bool   `json:"inDocker"`
	HasTunDevice      bool   `json:"hasTunDevice"`
	HasNetAdmin       bool   `json:"hasNetAdmin"`
	TunAvailable      bool   `json:"tunAvailable"`
	ManagedController string `json:"managedController"`
	HasEnvSecret      bool   `json:"hasEnvSecret"`
}

type SystemStatusResponse struct {
	concord.CoreStatus
	ActiveProfileID         *string                 `json:"activeProfileId"`
	ActiveProfileName       *string                 `json:"activeProfileName"`
	ActiveProfileType       *string                 `json:"activeProfileType"`
	ActiveProfileUpdatedAt  *string                 `json:"activeProfileUpdatedAt"`
	ActiveProfileProxyCount int                     `json:"activeProfileProxyCount"`
	ActiveProfileRuleCount  int                     `json:"activeProfileRuleCount"`
	LanIP                   *string                 `json:"lanIp"`
	ServerMemoryBytes       uint64                  `json:"serverMemoryBytes"`
	AuthRequired            bool                    `json:"authRequired"`
	AppVersion              string                  `json:"appVersion"`
	Capabilities            EnvironmentCapabilities `json:"capabilities"`
	CoreUpdateAvailable     bool                    `json:"coreUpdateAvailable"`
	LatestCoreTag           *string                 `json:"latestCoreTag"`
	CoreUpdatePhase         string                  `json:"coreUpdatePhase"`
	AppUpdateAvailable      bool                    `json:"appUpdateAvailable"`
	LatestAppTag            *string                 `json:"latestAppTag"`
	AppUpdatePhase          string                  `json:"appUpdatePhase"`
}

type Server struct {
	cfg          config.AppConfig
	concord      *concord.Manager
	profiles     *profiles.Store
	updater      *updater.Updater
	appUpdater   *updater.AppUpdater
	settings     *settings.Store
	concordProxy http.Handler
	hub          *proxy.StreamHub

	cachedCaps EnvironmentCapabilities

	lanMu     sync.RWMutex
	cachedLan *string
	lanAt     time.Time

	authStore    *auth.Store
	authLimiter  *authRateLimiter
	netcheckSem  chan struct{}

	handler http.Handler
}

type authFailRecord struct {
	failures  int
	windowEnd time.Time
	blockedTo time.Time
}

// authRateLimiter applies gentle per-IP brute-force protection without getting in the way
// of normal users (allows 20 failed attempts per minute before a 60-second cooldown).
type authRateLimiter struct {
	mu      sync.Mutex
	records map[string]*authFailRecord
}

func newAuthRateLimiter() *authRateLimiter {
	return &authRateLimiter{records: make(map[string]*authFailRecord)}
}

func clientIPFromRequest(r *http.Request) string {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

func (l *authRateLimiter) isBlocked(ip string, now time.Time) (bool, int) {
	l.mu.Lock()
	defer l.mu.Unlock()
	rec, ok := l.records[ip]
	if !ok {
		return false, 0
	}
	if !rec.blockedTo.IsZero() && now.Before(rec.blockedTo) {
		secs := int(time.Until(rec.blockedTo).Seconds()) + 1
		if secs < 1 {
			secs = 1
		}
		return true, secs
	}
	return false, 0
}

func (l *authRateLimiter) recordFailure(ip string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	// Bound memory if sprayed from many spoofed/distinct IPs
	if len(l.records) >= 1024 {
		for k, r := range l.records {
			if now.After(r.windowEnd) && now.After(r.blockedTo) {
				delete(l.records, k)
			}
		}
		if len(l.records) >= 1024 {
			l.records = make(map[string]*authFailRecord)
		}
	}
	rec, ok := l.records[ip]
	if !ok || now.After(rec.windowEnd) {
		rec = &authFailRecord{windowEnd: now.Add(time.Minute)}
		l.records[ip] = rec
	}
	rec.failures++
	if rec.failures >= 20 {
		rec.blockedTo = now.Add(time.Minute)
		rec.failures = 0
	}
}

func (l *authRateLimiter) recordSuccess(ip string) {
	l.mu.Lock()
	delete(l.records, ip)
	l.mu.Unlock()
}

var (
	capEffRe   = regexp.MustCompile(`(?m)^CapEff:\s*([0-9a-fA-F]+)`)
	unsafeFile = regexp.MustCompile(`[\\/:*?"<>|]+`)
)

func New(
	cfg config.AppConfig,
	cm *concord.Manager,
	ps *profiles.Store,
	up *updater.Updater,
	appUp *updater.AppUpdater,
	ss *settings.Store,
) *Server {
	authStore, err := auth.NewStore(cfg.DataDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "[concord-webui] [security] %v\n", err)
		os.Exit(1)
	}

	s := &Server{
		cfg:          cfg,
		concord:      cm,
		profiles:     ps,
		updater:      up,
		appUpdater:   appUp,
		settings:     ss,
		concordProxy: proxy.NewConcordHTTPProxy(cm),
		cachedCaps:   detectEnvironmentCapabilitiesOnce(cfg),
		authStore:    authStore,
		authLimiter:  newAuthRateLimiter(),
		netcheckSem:  make(chan struct{}, 4),
	}

	s.hub = proxy.NewStreamHub(cm, func(includeOutput bool) any {
		return s.buildSystemStatus(includeOutput)
	})

	// Wire event-driven pushes into the single multiplexed StreamHub
	cm.SetOnChange(func() {
		s.hub.BroadcastStatus()
		s.hub.BroadcastConcordState()
	})
	ps.SetOnChange(func() {
		s.hub.BroadcastStatus()
	})
	ss.SetOnChange(func(st settings.ServerSettings) {
		s.hub.BroadcastSettings(st)
	})
	up.SetOnStateChange(func(st updater.CoreUpdateState) {
		s.hub.BroadcastCoreUpdate(st)
		s.hub.BroadcastStatus()
	})
	if appUp != nil {
		appUp.SetOnStateChange(func(st updater.AppUpdateState) {
			s.hub.BroadcastAppUpdate(st)
			s.hub.BroadcastStatus()
		})
	}

	s.handler = s.buildHandler()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.handler
}

func (s *Server) Stop() {
	s.hub.Stop()
}

func detectEnvironmentCapabilitiesOnce(cfg config.AppConfig) EnvironmentCapabilities {
	_, errDocker := os.Stat("/.dockerenv")
	inDocker := errDocker == nil
	hasTun := false
	hasNetAdmin := false

	if runtime.GOOS == "linux" {
		if _, err := os.Stat("/dev/net/tun"); err == nil {
			hasTun = true
		}
		if raw, err := os.ReadFile("/proc/self/status"); err == nil {
			if m := capEffRe.FindSubmatch(raw); len(m) == 2 {
				if val, err := strconv.ParseUint(string(m[1]), 16, 64); err == nil {
					hasNetAdmin = (val & (1 << 12)) != 0 // CAP_NET_ADMIN = bit 12
				}
			}
		}
	}

	return EnvironmentCapabilities{
		InDocker:          inDocker,
		HasTunDevice:      hasTun,
		HasNetAdmin:       hasNetAdmin,
		TunAvailable:      hasTun && hasNetAdmin,
		ManagedController: cfg.ConcordController,
		HasEnvSecret:      cfg.ConcordSecret != "",
	}
}

func (s *Server) getLanIPCached() *string {
	s.lanMu.RLock()
	if time.Since(s.lanAt) < 30*time.Second {
		v := s.cachedLan
		s.lanMu.RUnlock()
		return v
	}
	s.lanMu.RUnlock()

	ip := detectLanIP()
	s.lanMu.Lock()
	s.cachedLan = ip
	s.lanAt = time.Now()
	s.lanMu.Unlock()
	return ip
}

func detectLanIP() *string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	var candidates []string
	for _, a := range addrs {
		ipNet, ok := a.(*net.IPNet)
		if !ok || ipNet.IP.IsLoopback() {
			continue
		}
		v4 := ipNet.IP.To4()
		if v4 == nil {
			continue
		}
		candidates = append(candidates, v4.String())
	}
	for _, ip := range candidates {
		if strings.HasPrefix(ip, "192.168.") || strings.HasPrefix(ip, "10.") {
			cp := ip
			return &cp
		}
	}
	if len(candidates) > 0 {
		cp := candidates[0]
		return &cp
	}
	return nil
}

func readProcessRSSBytes() uint64 {
	if runtime.GOOS == "linux" {
		if raw, err := os.ReadFile("/proc/self/statm"); err == nil {
			fields := strings.Fields(string(raw))
			if len(fields) >= 2 {
				if pages, err := strconv.ParseUint(fields[1], 10, 64); err == nil {
					return pages * uint64(os.Getpagesize())
				}
			}
		}
	}
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return ms.Sys
}

func (s *Server) buildSystemStatus(includeOutput bool) SystemStatusResponse {
	active := s.profiles.GetActive()
	updAvail, latestTag, updPhase := s.updater.GetSummary()
	var appUpdAvail bool
	var latestAppTag *string
	appUpdPhase := "idle"
	if s.appUpdater != nil {
		appUpdAvail, latestAppTag, appUpdPhase = s.appUpdater.GetSummary()
	}

	resp := SystemStatusResponse{
		CoreStatus:          s.concord.GetStatus(includeOutput),
		LanIP:               s.getLanIPCached(),
		ServerMemoryBytes:   readProcessRSSBytes(),
		AuthRequired:        s.isAuthRequired(),
		AppVersion:          config.AppVersion,
		Capabilities:        s.cachedCaps,
		CoreUpdateAvailable: updAvail,
		LatestCoreTag:       latestTag,
		CoreUpdatePhase:     updPhase,
		AppUpdateAvailable:  appUpdAvail,
		LatestAppTag:        latestAppTag,
		AppUpdatePhase:      appUpdPhase,
	}
	if active != nil {
		id := active.ID
		name := active.Name
		typ := active.Type
		upd := active.UpdatedAt
		resp.ActiveProfileID = &id
		resp.ActiveProfileName = &name
		resp.ActiveProfileType = &typ
		resp.ActiveProfileUpdatedAt = &upd
		resp.ActiveProfileProxyCount = active.ProxyCount
		resp.ActiveProfileRuleCount = active.RuleCount
	}
	return resp
}

// safeTokenEquals hashes both tokens with SHA-256 before constant-time comparison so
// neither token content nor token length leaks through timing side channels.
func safeTokenEquals(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ha := sha256.Sum256([]byte(a))
	hb := sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(ha[:], hb[:]) == 1
}

func (s *Server) IsAuthRequired() bool {
	return s.isAuthRequired()
}

func (s *Server) isAuthRequired() bool {
	return s.cfg.WebAuthToken != "" || (s.authStore != nil && s.authStore.Enabled())
}

func isLoopbackHost(host string) bool {
	h := strings.Trim(strings.ToLower(strings.TrimSpace(host)), "[]")
	if h == "localhost" {
		return true
	}
	if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
		return true
	}
	return false
}

func extractHostOnly(hostport string) string {
	if h, _, err := net.SplitHostPort(hostport); err == nil {
		return strings.Trim(h, "[]")
	}
	return strings.Trim(hostport, "[]")
}

// isSameOriginMutation protects cookie-authenticated state-changing requests against CSRF
// while remaining transparent for reverse proxies (X-Forwarded-Host) and local Vite dev servers.
func isSameOriginMutation(r *http.Request) bool {
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
		first := strings.TrimSpace(strings.Split(xfh, ",")[0])
		if first != "" && strings.EqualFold(u.Host, first) {
			return true
		}
	}
	if isLoopbackHost(u.Hostname()) && isLoopbackHost(extractHostOnly(r.Host)) {
		return true
	}
	return false
}

// checkAuth validates Authorization: Bearer <token>, WebSocket ?web_token=, or
// HttpOnly session cookie (when optional web password auth is enabled in /data/auth.json).
func (s *Server) checkAuth(r *http.Request) bool {
	if !s.isAuthRequired() {
		return true
	}
	if s.cfg.WebAuthToken != "" {
		header := strings.TrimSpace(r.Header.Get("Authorization"))
		if len(header) > 7 && strings.EqualFold(header[:7], "Bearer ") {
			if safeTokenEquals(strings.TrimSpace(header[7:]), s.cfg.WebAuthToken) {
				return true
			}
		}
		if isWebSocketUpgrade(r) {
			if q := r.URL.Query().Get("web_token"); q != "" {
				if safeTokenEquals(q, s.cfg.WebAuthToken) {
					return true
				}
			}
		}
	}
	if s.authStore != nil && s.authStore.Enabled() {
		if tok := auth.SessionTokenFromRequest(r); tok != "" && s.authStore.ValidateSession(tok) {
			return isSameOriginMutation(r)
		}
	}
	return false
}

func hasAuthAttempt(r *http.Request) bool {
	if strings.TrimSpace(r.Header.Get("Authorization")) != "" {
		return true
	}
	if r.URL.Query().Get("web_token") != "" {
		return true
	}
	return false
}

func (s *Server) authorizeRequest(w http.ResponseWriter, r *http.Request) bool {
	if !s.isAuthRequired() {
		return true
	}
	ip := clientIPFromRequest(r)
	now := time.Now()
	if blocked, retryAfter := s.authLimiter.isBlocked(ip, now); blocked {
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error":   "TOO_MANY_ATTEMPTS",
			"message": "Too many invalid token attempts; please wait a moment and retry",
		})
		return false
	}
	if !s.checkAuth(r) {
		// Only penalize requests that actually presented invalid credentials;
		// bare unauthenticated SPA boot probes before the user enters a token in Settings
		// should never trigger a 429 lockout.
		if hasAuthAttempt(r) {
			s.authLimiter.recordFailure(ip, now)
		}
		writeJSON(w, http.StatusUnauthorized, map[string]string{
			"error":   "UNAUTHORIZED",
			"message": "Invalid or missing web access token",
		})
		return false
	}
	s.authLimiter.recordSuccess(ip)
	return true
}

func isWebSocketUpgrade(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}

func (s *Server) buildHandler() http.Handler {
	mux := http.NewServeMux()

	// Unauthenticated health probe
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"service": "concord-webui",
			"version": config.AppVersion,
		})
	})

	// Auth status & web session management (compatible with WEB_AUTH_TOKEN)
	mux.HandleFunc("GET /api/auth/status", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ip := clientIPFromRequest(r)
		now := time.Now()
		if hasAuthAttempt(r) {
			if blocked, retryAfter := s.authLimiter.isBlocked(ip, now); blocked {
				w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
				writeJSON(w, http.StatusTooManyRequests, map[string]string{
					"error":   "TOO_MANY_ATTEMPTS",
					"message": "验证失败次数过多，请稍后再试",
				})
				return
			}
		}
		authenticated := s.checkAuth(r)
		if hasAuthAttempt(r) && s.isAuthRequired() {
			if authenticated {
				s.authLimiter.recordSuccess(ip)
			} else {
				s.authLimiter.recordFailure(ip, now)
			}
		}
		webEnabled := s.authStore != nil && s.authStore.Enabled()
		resp := map[string]any{
			"authRequired":    s.isAuthRequired(),
			"authenticated":   authenticated,
			"envTokenEnabled": s.cfg.WebAuthToken != "",
			"webAuthEnabled":  webEnabled,
		}
		if authenticated && webEnabled {
			resp["username"] = s.authStore.Username()
		}
		writeJSON(w, http.StatusOK, resp)
	})

	mux.HandleFunc("POST /api/auth/login", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !isSameOriginMutation(r) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "拒绝跨站请求"})
			return
		}
		if s.authStore == nil || !s.authStore.Enabled() {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "未启用网页账密登录"})
			return
		}
		ip := clientIPFromRequest(r)
		now := time.Now()
		if blocked, retryAfter := s.authLimiter.isBlocked(ip, now); blocked {
			w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
			writeJSON(w, http.StatusTooManyRequests, map[string]string{
				"error":   "TOO_MANY_ATTEMPTS",
				"message": "登录失败次数过多，请稍后再试",
			})
			return
		}
		var body struct {
			Username string `json:"username"`
			Password string `json:"password"`
			Remember bool   `json:"remember"`
		}
		if err := readJSONBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求格式无效"})
			return
		}
		if !s.authStore.VerifyPassword(body.Username, body.Password) {
			s.authLimiter.recordFailure(ip, now)
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "用户名或密码错误"})
			return
		}
		s.authLimiter.recordSuccess(ip)
		token, maxAge, err := s.authStore.CreateSession(body.Remember)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "创建登录会话失败"})
			return
		}
		auth.SetSessionCookie(w, r, token, maxAge)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"username": s.authStore.Username(),
		})
	})

	mux.HandleFunc("POST /api/auth/logout", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !isSameOriginMutation(r) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "拒绝跨站请求"})
			return
		}
		if s.authStore != nil {
			if tok := auth.SessionTokenFromRequest(r); tok != "" {
				s.authStore.DeleteSession(tok)
				s.hub.CloseSession(tok)
			}
		}
		auth.ClearSessionCookie(w, r)
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})

	mux.HandleFunc("POST /api/auth/setup", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !isSameOriginMutation(r) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "拒绝跨站请求"})
			return
		}
		var body struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if err := readJSONBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求格式无效"})
			return
		}
		if err := s.authStore.Enable(body.Username, body.Password); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		token, maxAge, err := s.authStore.CreateSession(true)
		if err == nil {
			auth.SetSessionCookie(w, r, token, maxAge)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"username": s.authStore.Username(),
		})
	}))

	mux.HandleFunc("PUT /api/auth/account", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !isSameOriginMutation(r) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "拒绝跨站请求"})
			return
		}
		var body struct {
			CurrentPassword string `json:"currentPassword"`
			Username        string `json:"username"`
			NewPassword     string `json:"newPassword"`
		}
		if err := readJSONBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求格式无效"})
			return
		}
		keepToken := auth.SessionTokenFromRequest(r)
		if err := s.authStore.UpdateCredentials(body.CurrentPassword, body.Username, body.NewPassword, keepToken); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		if body.NewPassword != "" {
			s.hub.CloseOtherSessions(keepToken)
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"username": s.authStore.Username(),
		})
	}))

	mux.HandleFunc("DELETE /api/auth/account", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !isSameOriginMutation(r) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "拒绝跨站请求"})
			return
		}
		var body struct {
			CurrentPassword string `json:"currentPassword"`
		}
		if err := readJSONBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求格式无效"})
			return
		}
		if err := s.authStore.Disable(body.CurrentPassword); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		auth.ClearSessionCookie(w, r)
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}))

	// Multiplexed WebSocket hub (single WS per tab!)
	mux.HandleFunc("GET /api/stream", func(w http.ResponseWriter, r *http.Request) {
		if !s.authorizeRequest(w, r) {
			return
		}
		s.hub.ServeMuxWSWithSession(w, r, auth.SessionTokenFromRequest(r))
	})

	// System status
	mux.HandleFunc("GET /api/system/status", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		includeOutput := r.URL.Query().Get("includeOutput") == "1" || r.URL.Query().Get("includeOutput") == "true"
		writeJSON(w, http.StatusOK, s.buildSystemStatus(includeOutput))
	}))

	// Core lifecycle
	mux.HandleFunc("POST /api/core/start", s.withAuth(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, s.concord.Start(false))
	}))
	mux.HandleFunc("POST /api/core/stop", s.withAuth(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, s.concord.Stop())
	}))
	mux.HandleFunc("POST /api/core/restart", s.withAuth(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, s.concord.Restart())
	}))
	mux.HandleFunc("GET /api/core/logs/recent", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		limit := 300
		if raw := r.URL.Query().Get("limit"); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n > 0 {
				limit = n
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"logs": s.concord.GetRecentLogs(limit)})
	}))
	mux.HandleFunc("POST /api/core/validate", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Content string `json:"content"`
		}
		if err := readJSONBody(r, &body); err != nil || strings.TrimSpace(body.Content) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "YAML content is required"})
			return
		}
		writeJSON(w, http.StatusOK, s.concord.ValidateConfig(body.Content))
	}))

	// Core updater
	mux.HandleFunc("GET /api/core/update/status", s.withAuth(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, s.updater.GetState())
	}))
	mux.HandleFunc("POST /api/core/update/check", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		st, err := s.updater.CheckForUpdates(r.Context())
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error(), "state": st})
			return
		}
		checkedAt := ""
		if st.LastCheckedAt != nil {
			checkedAt = *st.LastCheckedAt
		}
		s.settings.RecordCoreCheck(checkedAt)
		writeJSON(w, http.StatusOK, st)
	}))
	mux.HandleFunc("POST /api/core/update/apply", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.DisableCoreUpdater {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Core online updater is disabled by DISABLE_CORE_UPDATER"})
			return
		}
		var body struct {
			Tag string `json:"tag"`
		}
		_ = readJSONBody(r, &body)
		st, err := s.updater.StartUpdateAsync(body.Tag)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "state": st})
			return
		}
		writeJSON(w, http.StatusAccepted, st)
	}))
	mux.HandleFunc("POST /api/core/update/rollback", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.DisableCoreUpdater {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Core online updater is disabled by DISABLE_CORE_UPDATER"})
			return
		}
		var body struct {
			Target string `json:"target"`
		}
		_ = readJSONBody(r, &body)
		target := "backup"
		if body.Target == "bundled" {
			target = "bundled"
		}
		st, err := s.updater.Rollback(target)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "state": st})
			return
		}
		writeJSON(w, http.StatusOK, st)
	}))

	// Concord WebUI self-updater
	mux.HandleFunc("GET /api/app/update/status", s.withAuth(func(w http.ResponseWriter, _ *http.Request) {
		if s.appUpdater == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "App updater is unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, s.appUpdater.GetState())
	}))
	mux.HandleFunc("POST /api/app/update/check", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		if s.appUpdater == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "App updater is unavailable"})
			return
		}
		st, err := s.appUpdater.CheckForUpdates(r.Context())
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error(), "state": st})
			return
		}
		checkedAt := ""
		if st.LastCheckedAt != nil {
			checkedAt = *st.LastCheckedAt
		}
		s.settings.RecordAppCheck(checkedAt)
		writeJSON(w, http.StatusOK, st)
	}))
	mux.HandleFunc("POST /api/app/update/apply", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.DisableAppUpdater {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "WebUI online updater is disabled by DISABLE_APP_UPDATER"})
			return
		}
		if s.appUpdater == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "App updater is unavailable"})
			return
		}
		var body struct {
			Tag string `json:"tag"`
		}
		_ = readJSONBody(r, &body)
		st, err := s.appUpdater.StartUpdateAsync(body.Tag)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "state": st})
			return
		}
		writeJSON(w, http.StatusAccepted, st)
	}))
	mux.HandleFunc("POST /api/app/update/rollback", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.DisableAppUpdater {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "WebUI online updater is disabled by DISABLE_APP_UPDATER"})
			return
		}
		if s.appUpdater == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "App updater is unavailable"})
			return
		}
		var body struct {
			Target string `json:"target"`
		}
		_ = readJSONBody(r, &body)
		target := "backup"
		if body.Target == "bundled" {
			target = "bundled"
		}
		st, err := s.appUpdater.Rollback(target)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "state": st})
			return
		}
		writeJSON(w, http.StatusOK, st)
	}))

	// Profiles CRUD & overrides
	mux.HandleFunc("GET /api/profiles", s.withAuth(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"profiles": s.profiles.List()})
	}))
	mux.HandleFunc("GET /api/profiles/{id}/content", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		content, err := s.profiles.GetContent(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"id": id, "content": content})
	}))
	mux.HandleFunc("GET /api/profiles/{id}/runtime", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		rt, err := s.profiles.GetRuntimeContent(id, nil, false)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"id":          id,
			"name":        rt.Name,
			"active":      rt.Active,
			"hasOverride": rt.HasOverride,
			"content":     rt.Content,
		})
	}))
	mux.HandleFunc("POST /api/profiles/{id}/override/preview", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		var body struct {
			Override *override.ProfileOverride `json:"override"`
			Validate bool                      `json:"validate"`
		}
		if err := readJSONBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		rt, err := s.profiles.GetRuntimeContent(id, body.Override, true)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		resp := map[string]any{
			"id":          id,
			"name":        rt.Name,
			"active":      rt.Active,
			"hasOverride": rt.HasOverride,
			"content":     rt.Content,
		}
		if body.Validate {
			if valRes, err := s.profiles.ValidateOverrideDraft(id, body.Override); err == nil {
				resp["validation"] = valRes
			}
		}
		writeJSON(w, http.StatusOK, resp)
	}))
	mux.HandleFunc("GET /api/profiles/{id}/export", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		meta := s.profiles.GetByID(id)
		if meta == nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Profile not found"})
			return
		}
		kind := r.URL.Query().Get("kind")
		var (
			content string
			err     error
		)
		if kind == "runtime" {
			var rt profiles.RuntimeResult
			rt, err = s.profiles.GetRuntimeContent(id, nil, false)
			content = rt.Content
		} else {
			content, err = s.profiles.GetContent(id)
		}
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		base := strings.TrimSpace(unsafeFile.ReplaceAllString(meta.Name, "_"))
		if base == "" {
			base = meta.ID
		}
		filename := base + ".yaml"
		if kind == "runtime" {
			filename = base + ".runtime.yaml"
		}
		asciiName := strings.Map(func(c rune) rune {
			if c >= 0x20 && c <= 0x7E && c != '"' {
				return c
			}
			return '_'
		}, filename)
		w.Header().Set("Content-Type", "text/yaml; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, asciiName, url.PathEscape(filename)))
		_, _ = io.WriteString(w, content)
	}))
	mux.HandleFunc("POST /api/profiles/import-url", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			URL                       string `json:"url"`
			Name                      string `json:"name"`
			Activate                  bool   `json:"activate"`
			AutoUpdate                *bool  `json:"autoUpdate"`
			AutoUpdateDurationMinutes *int   `json:"autoUpdateDurationMinutes"`
		}
		if err := readJSONBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		created, err := s.profiles.ImportFromURL(r.Context(), body.URL, body.Name, profiles.ImportOptions{
			AutoUpdate:                body.AutoUpdate,
			AutoUpdateDurationMinutes: body.AutoUpdateDurationMinutes,
		})
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		if body.Activate {
			if act, err := s.profiles.Activate(created.ID); err == nil {
				created = act
			} else {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
				return
			}
		}
		writeJSON(w, http.StatusCreated, map[string]any{"profile": created})
	}))
	mux.HandleFunc("POST /api/profiles/create", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Name     string `json:"name"`
			Content  string `json:"content"`
			Activate bool   `json:"activate"`
		}
		if err := readJSONBody(r, &body); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		created, err := s.profiles.CreateFromContent(body.Name, body.Content)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		if body.Activate {
			if act, err := s.profiles.Activate(created.ID); err == nil {
				created = act
			} else {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
				return
			}
		}
		writeJSON(w, http.StatusCreated, map[string]any{"profile": created})
	}))
	mux.HandleFunc("PUT /api/profiles/{id}", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		rawBody, err := io.ReadAll(io.LimitReader(r.Body, 16<<20))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		var rawMap map[string]json.RawMessage
		if err := json.Unmarshal(rawBody, &rawMap); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		var patch profiles.UpdatePatch
		if err := json.Unmarshal(rawBody, &patch); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		_, patch.HasOverrideField = rawMap["override"]
		updated, err := s.profiles.Update(id, patch)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"profile": updated})
	}))
	mux.HandleFunc("POST /api/profiles/{id}/refresh", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		updated, err := s.profiles.Refresh(r.Context(), r.PathValue("id"))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"profile": updated})
	}))
	mux.HandleFunc("POST /api/profiles/{id}/activate", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		active, err := s.profiles.Activate(r.PathValue("id"))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"profile": active, "core": s.concord.GetStatus(false)})
	}))
	mux.HandleFunc("DELETE /api/profiles/{id}", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		if err := s.profiles.Remove(r.PathValue("id")); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}))

	// Server settings
	mux.HandleFunc("GET /api/settings", s.withAuth(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, s.settings.Get())
	}))
	mux.HandleFunc("PUT /api/settings", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		var patch settings.Patch
		if err := readJSONBody(r, &patch); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		updated, err := s.settings.Update(patch)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, updated)
	}))

	// Netcheck probe (supports ?scope=all|ip|sites, ?site=Google, ?sites=Google,GitHub)
	mux.HandleFunc("GET /api/tools/netcheck", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		select {
		case s.netcheckSem <- struct{}{}:
			defer func() { <-s.netcheckSem }()
		default:
			writeJSON(w, http.StatusTooManyRequests, map[string]string{
				"error": "网络探测繁忙，请稍后再试",
			})
			return
		}
		q := r.URL.Query()
		var siteList []string
		if rawSites := strings.TrimSpace(q.Get("sites")); rawSites != "" {
			for _, part := range strings.Split(rawSites, ",") {
				if trimmed := strings.TrimSpace(part); trimmed != "" {
					siteList = append(siteList, trimmed)
				}
			}
		}
		res, err := tools.RunNetCheckWithOptions(r.Context(), s.concord, tools.NetCheckOptions{
			Scope: q.Get("scope"),
			Site:  q.Get("site"),
			Sites: siteList,
		})
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusOK, res)
	}))

	// Reverse proxy to Concord REST & Legacy WS (/api/concord/*) — ZERO body re-parsing!
	mux.Handle("/api/concord/", s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		if isWebSocketUpgrade(r) {
			s.hub.ServeLegacyConcordWS(w, r)
			return
		}
		s.concordProxy.ServeHTTP(w, r)
	}))

	// Static WebUI hosting with zero-CPU pre-compressed Brotli/Gzip + immutable /assets/* cache
	mux.Handle("/", s.staticHandler())

	return withSecurityHeaders(mux)
}

const uiContentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' http: https: ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.authorizeRequest(w, r) {
			return
		}
		next(w, r)
	}
}

func (s *Server) staticHandler() http.Handler {
	distDir := s.cfg.WebDistDir
	indexFile := filepath.Join(distDir, "index.html")

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not Found"})
			return
		}

		if st, err := os.Stat(distDir); err != nil || !st.IsDir() {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = io.WriteString(w, "Concord WebUI Go server is running. Build web/dist to serve the WebUI.")
			return
		}

		cleanPath := path.Clean("/" + r.URL.Path)
		if cleanPath == "/" {
			servePrecompressedFile(w, r, indexFile, "no-cache")
			return
		}

		fullPath := filepath.Join(distDir, filepath.FromSlash(cleanPath))
		// Prevent path traversal
		rel, err := filepath.Rel(distDir, fullPath)
		if err != nil || strings.HasPrefix(rel, "..") {
			http.NotFound(w, r)
			return
		}

		if st, err := os.Stat(fullPath); err == nil && !st.IsDir() {
			cc := "public, max-age=3600"
			if strings.HasPrefix(cleanPath, "/assets/") {
				cc = "public, max-age=31536000, immutable"
			}
			servePrecompressedFile(w, r, fullPath, cc)
			return
		}

		// SPA fallback to index.html
		servePrecompressedFile(w, r, indexFile, "no-cache")
	})
}

func servePrecompressedFile(w http.ResponseWriter, r *http.Request, filePath, cacheControl string) {
	ext := strings.ToLower(filepath.Ext(filePath))
	ct := mime.TypeByExtension(ext)
	if ct == "" {
		switch ext {
		case ".js", ".mjs":
			ct = "application/javascript; charset=utf-8"
		case ".css":
			ct = "text/css; charset=utf-8"
		case ".html":
			ct = "text/html; charset=utf-8"
		case ".svg":
			ct = "image/svg+xml"
		}
	}
	if ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	if ext == ".html" {
		w.Header().Set("Content-Security-Policy", uiContentSecurityPolicy)
	}
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Add("Vary", "Accept-Encoding")

	ae := r.Header.Get("Accept-Encoding")
	if strings.Contains(ae, "br") {
		if _, err := os.Stat(filePath + ".br"); err == nil {
			w.Header().Set("Content-Encoding", "br")
			http.ServeFile(w, r, filePath+".br")
			return
		}
	}
	if strings.Contains(ae, "gzip") {
		if _, err := os.Stat(filePath + ".gz"); err == nil {
			w.Header().Set("Content-Encoding", "gzip")
			http.ServeFile(w, r, filePath+".gz")
			return
		}
	}
	http.ServeFile(w, r, filePath)
}

func readJSONBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 16<<20))
	return dec.Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
