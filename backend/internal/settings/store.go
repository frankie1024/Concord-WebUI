package settings

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/netutil"
	"github.com/frankie1024/concord-webui/backend/internal/profiles"
	"github.com/frankie1024/concord-webui/backend/internal/updater"
)

type ServerSettings struct {
	AutoUpdateRuleProviders              bool    `json:"autoUpdateRuleProviders"`
	AutoUpdateRuleProvidersIntervalHours int     `json:"autoUpdateRuleProvidersIntervalHours"`
	LastRuleProvidersUpdateAt            *string `json:"lastRuleProvidersUpdateAt"`
	AutoUpdateCore                       bool    `json:"autoUpdateCore"`
	AutoUpdateCoreIntervalHours          int     `json:"autoUpdateCoreIntervalHours"`
	LastCoreCheckAt                      *string `json:"lastCoreCheckAt"`
	LastCoreUpdateAt                     *string `json:"lastCoreUpdateAt"`
	AutoUpdateApp                        bool    `json:"autoUpdateApp"`
	AutoUpdateAppIntervalHours           int     `json:"autoUpdateAppIntervalHours"`
	LastAppCheckAt                       *string `json:"lastAppCheckAt"`
	LastAppUpdateAt                      *string `json:"lastAppUpdateAt"`
	CoreUpdateUseProxy                   bool    `json:"coreUpdateUseProxy"`
	GithubProxyURL                       string  `json:"githubProxyUrl"`
}

type Patch struct {
	AutoUpdateRuleProviders              *bool   `json:"autoUpdateRuleProviders"`
	AutoUpdateRuleProvidersIntervalHours *int    `json:"autoUpdateRuleProvidersIntervalHours"`
	AutoUpdateCore                       *bool   `json:"autoUpdateCore"`
	AutoUpdateCoreIntervalHours          *int    `json:"autoUpdateCoreIntervalHours"`
	AutoUpdateApp                        *bool   `json:"autoUpdateApp"`
	AutoUpdateAppIntervalHours           *int    `json:"autoUpdateAppIntervalHours"`
	CoreUpdateUseProxy                   *bool   `json:"coreUpdateUseProxy"`
	GithubProxyURL                       *string `json:"githubProxyUrl"`
}

func defaultSettings() ServerSettings {
	return ServerSettings{
		AutoUpdateRuleProviders:              false,
		AutoUpdateRuleProvidersIntervalHours: 24,
		AutoUpdateCore:                       false,
		AutoUpdateCoreIntervalHours:          12,
		AutoUpdateApp:                        false,
		AutoUpdateAppIntervalHours:           24,
		CoreUpdateUseProxy:                   true,
		GithubProxyURL:                       "",
	}
}

type Store struct {
	cfg        config.AppConfig
	filePath   string
	profiles   *profiles.Store
	updater    *updater.Updater
	appUpdater *updater.AppUpdater
	concord    *concord.Manager

	mu                   sync.RWMutex
	settings             ServerSettings
	runningProfileUpdate bool
	runningRuleUpdate    bool
	lastRuleAttempt      time.Time
	runningCoreUpdate    bool
	runningAppUpdate     bool
	onChange             func(ServerSettings)
	stopCh               chan struct{}
	stopOnce             sync.Once
	httpClient           *http.Client
}

func NewStore(cfg config.AppConfig, ps *profiles.Store, up *updater.Updater, appUp *updater.AppUpdater, cm *concord.Manager) *Store {
	s := &Store{
		cfg:        cfg,
		filePath:   filepath.Join(cfg.DataDir, "settings.json"),
		profiles:   ps,
		updater:    up,
		appUpdater: appUp,
		concord:    cm,
		stopCh:     make(chan struct{}),
		httpClient: &http.Client{Timeout: 30 * time.Second},
	}
	s.settings = s.load()
	s.syncUpdaterOptions()
	if s.updater != nil {
		s.updater.SetOnUpdateSuccess(func() { s.RecordCoreUpdate("") })
	}
	if s.appUpdater != nil {
		s.appUpdater.SetOnUpdateSuccess(func() { s.RecordAppUpdate("") })
	}
	go s.runSchedulers()
	return s
}

func (s *Store) SetOnChange(fn func(ServerSettings)) {
	s.mu.Lock()
	s.onChange = fn
	s.mu.Unlock()
}

func (s *Store) notifyChange(cur ServerSettings) {
	s.mu.RLock()
	fn := s.onChange
	s.mu.RUnlock()
	if fn != nil {
		go fn(cur)
	}
}

func (s *Store) Stop() {
	s.stopOnce.Do(func() { close(s.stopCh) })
}

func (s *Store) Get() ServerSettings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.settings
}

func (s *Store) Update(p Patch) (ServerSettings, error) {
	s.mu.Lock()
	prevAutoRules := s.settings.AutoUpdateRuleProviders
	prevRulesInterval := s.settings.AutoUpdateRuleProvidersIntervalHours

	if p.GithubProxyURL != nil {
		cleaned := strings.TrimSpace(*p.GithubProxyURL)
		if cleaned != "" {
			if _, err := netutil.ValidateExternalURL(cleaned, false); err != nil {
				s.mu.Unlock()
				return s.settings, fmt.Errorf("GitHub 下载加速前缀无效: %w", err)
			}
		}
		s.settings.GithubProxyURL = cleaned
	}
	if p.AutoUpdateRuleProviders != nil {
		s.settings.AutoUpdateRuleProviders = *p.AutoUpdateRuleProviders
	}
	if p.AutoUpdateRuleProvidersIntervalHours != nil {
		h := *p.AutoUpdateRuleProvidersIntervalHours
		if h < 1 {
			h = 1
		} else if h > 720 {
			h = 720
		}
		s.settings.AutoUpdateRuleProvidersIntervalHours = h
	}
	if p.AutoUpdateCore != nil {
		s.settings.AutoUpdateCore = *p.AutoUpdateCore
	}
	if p.AutoUpdateCoreIntervalHours != nil {
		h := *p.AutoUpdateCoreIntervalHours
		if h < 1 {
			h = 1
		} else if h > 720 {
			h = 720
		}
		s.settings.AutoUpdateCoreIntervalHours = h
	}
	if p.AutoUpdateApp != nil {
		s.settings.AutoUpdateApp = *p.AutoUpdateApp
	}
	if p.AutoUpdateAppIntervalHours != nil {
		h := *p.AutoUpdateAppIntervalHours
		if h < 1 {
			h = 1
		} else if h > 720 {
			h = 720
		}
		s.settings.AutoUpdateAppIntervalHours = h
	}
	if p.CoreUpdateUseProxy != nil {
		s.settings.CoreUpdateUseProxy = *p.CoreUpdateUseProxy
	}

	s.saveLocked()
	cur := s.settings
	triggerRules := cur.AutoUpdateRuleProviders && (!prevAutoRules || cur.AutoUpdateRuleProvidersIntervalHours < prevRulesInterval)
	if triggerRules {
		s.lastRuleAttempt = time.Time{}
	}
	s.mu.Unlock()

	s.syncUpdaterOptions()
	s.notifyChange(cur)
	if triggerRules {
		go s.tickRuleProvidersAutoUpdate()
	}
	return cur, nil
}

func (s *Store) RecordCoreCheck(checkedAt string) {
	if checkedAt == "" {
		checkedAt = time.Now().UTC().Format(time.RFC3339)
	}
	s.mu.Lock()
	s.settings.LastCoreCheckAt = &checkedAt
	s.saveLocked()
	cur := s.settings
	s.mu.Unlock()
	s.notifyChange(cur)
}

func (s *Store) RecordCoreUpdate(updatedAt string) {
	if updatedAt == "" {
		updatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	s.mu.Lock()
	s.settings.LastCoreUpdateAt = &updatedAt
	s.saveLocked()
	cur := s.settings
	s.mu.Unlock()
	s.notifyChange(cur)
}

func (s *Store) RecordAppCheck(checkedAt string) {
	if checkedAt == "" {
		checkedAt = time.Now().UTC().Format(time.RFC3339)
	}
	s.mu.Lock()
	s.settings.LastAppCheckAt = &checkedAt
	s.saveLocked()
	cur := s.settings
	s.mu.Unlock()
	s.notifyChange(cur)
}

func (s *Store) RecordAppUpdate(updatedAt string) {
	if updatedAt == "" {
		updatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	s.mu.Lock()
	s.settings.LastAppUpdateAt = &updatedAt
	s.saveLocked()
	cur := s.settings
	s.mu.Unlock()
	s.notifyChange(cur)
}

func (s *Store) syncUpdaterOptions() {
	cur := s.Get()
	opts := updater.Options{
		UseProxy:       cur.CoreUpdateUseProxy,
		GithubProxyURL: cur.GithubProxyURL,
	}
	if s.updater != nil {
		s.updater.SetOptions(opts)
	}
	if s.appUpdater != nil {
		s.appUpdater.SetOptions(opts)
	}
}

func (s *Store) runSchedulers() {
	// Gentle staggered startup checks
	tCore := time.NewTimer(15 * time.Second)
	tApp := time.NewTimer(20 * time.Second)
	tProf := time.NewTimer(60 * time.Second)
	tRule := time.NewTimer(75 * time.Second)
	ticker := time.NewTicker(5 * time.Minute)
	defer tCore.Stop()
	defer tApp.Stop()
	defer tProf.Stop()
	defer tRule.Stop()
	defer ticker.Stop()

	for {
		select {
		case <-s.stopCh:
			return
		case <-tCore.C:
			go s.tickCoreCheck(false)
		case <-tApp.C:
			go s.tickAppCheck(false)
		case <-tProf.C:
			go s.tickProfilesAutoUpdate()
		case <-tRule.C:
			go s.tickRuleProvidersAutoUpdate()
		case <-ticker.C:
			go s.tickProfilesAutoUpdate()
			go s.tickRuleProvidersAutoUpdate()
			go s.tickCoreCheck(true)
			go s.tickAppCheck(true)
		}
	}
}

func (s *Store) tickProfilesAutoUpdate() {
	s.mu.Lock()
	if s.runningProfileUpdate {
		s.mu.Unlock()
		return
	}
	s.runningProfileUpdate = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.runningProfileUpdate = false
		s.mu.Unlock()
	}()

	now := time.Now()
	for _, p := range s.profiles.List() {
		if p.Type != "url" || p.URL == "" || !p.AutoUpdate {
			continue
		}
		intervalMin := p.AutoUpdateDurationMinutes
		if intervalMin < 15 {
			intervalMin = 15
		}
		if lastTs, err := time.Parse(time.RFC3339, p.UpdatedAt); err == nil {
			if now.Sub(lastTs) < time.Duration(intervalMin)*time.Minute {
				continue
			}
		}
		// Avoid hammering broken upstream subscriptions every 5 minutes on consecutive failures.
		if p.LastRefreshStatus == "error" && p.LastRefreshAt != "" {
			if lastErrTs, err := time.Parse(time.RFC3339, p.LastRefreshAt); err == nil {
				backoff := 30 * time.Minute
				if d := time.Duration(intervalMin) * time.Minute; d < backoff {
					backoff = d
				}
				if now.Sub(lastErrTs) < backoff {
					continue
				}
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		_, err := s.profiles.Refresh(ctx, p.ID)
		cancel()
		if err != nil {
			fmt.Fprintf(os.Stderr, "[concord-webui] Auto-update failed for %q: %v\n", p.Name, err)
		} else {
			fmt.Printf("[concord-webui] Auto-updated profile %q (every %dm)\n", p.Name, intervalMin)
		}
	}
}

func (s *Store) tickRuleProvidersAutoUpdate() {
	s.mu.Lock()
	cur := s.settings
	if s.runningRuleUpdate || !cur.AutoUpdateRuleProviders || s.concord == nil || !s.concord.IsRunning() {
		s.mu.Unlock()
		return
	}
	now := time.Now()
	interval := time.Duration(cur.AutoUpdateRuleProvidersIntervalHours) * time.Hour
	if !s.lastRuleAttempt.IsZero() && now.Sub(s.lastRuleAttempt) < 15*time.Minute {
		s.mu.Unlock()
		return
	}
	if cur.LastRuleProvidersUpdateAt != nil {
		if ts, err := time.Parse(time.RFC3339, *cur.LastRuleProvidersUpdateAt); err == nil && now.Sub(ts) < interval {
			s.mu.Unlock()
			return
		}
	}
	s.runningRuleUpdate = true
	s.lastRuleAttempt = now
	s.mu.Unlock()

	defer func() {
		s.mu.Lock()
		s.runningRuleUpdate = false
		s.mu.Unlock()
	}()

	baseURL := s.concord.GetUpstreamBaseURL()
	secret := s.concord.GetUpstreamSecret()
	req, err := http.NewRequest(http.MethodGet, baseURL+"/providers/rules", nil)
	if err != nil {
		return
	}
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	resp, err := s.httpClient.Do(req)
	if err != nil || resp.StatusCode >= 400 {
		if resp != nil {
			resp.Body.Close()
		}
		return
	}
	var payload struct {
		Providers map[string]struct {
			Name        string `json:"name"`
			UpdatedAt   string `json:"updatedAt"`
			VehicleType string `json:"vehicleType"`
		} `json:"providers"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&payload)
	resp.Body.Close()

	var due []string
	for k, item := range payload.Providers {
		if strings.EqualFold(item.VehicleType, "inline") {
			continue
		}
		name := item.Name
		if name == "" {
			name = k
		}
		if item.UpdatedAt != "" {
			if ts, err := time.Parse(time.RFC3339, item.UpdatedAt); err == nil && now.Sub(ts) < interval {
				continue
			}
		}
		due = append(due, name)
	}
	if len(due) == 0 {
		return
	}

	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup
	var mu sync.Mutex
	updated := 0
	for _, name := range due {
		wg.Add(1)
		sem <- struct{}{}
		go func(n string) {
			defer wg.Done()
			defer func() { <-sem }()
			r, err := http.NewRequest(http.MethodPut, baseURL+"/providers/rules/"+url.PathEscape(n), nil)
			if err != nil {
				return
			}
			if secret != "" {
				r.Header.Set("Authorization", "Bearer "+secret)
			}
			res, err := s.httpClient.Do(r)
			if err == nil {
				res.Body.Close()
				if res.StatusCode >= 200 && res.StatusCode < 300 {
					mu.Lock()
					updated++
					mu.Unlock()
				}
			}
		}(name)
	}
	wg.Wait()

	if updated > 0 {
		nowStr := time.Now().UTC().Format(time.RFC3339)
		s.mu.Lock()
		s.settings.LastRuleProvidersUpdateAt = &nowStr
		s.saveLocked()
		next := s.settings
		s.mu.Unlock()
		s.notifyChange(next)
		fmt.Printf("[concord-webui] Auto-updated %d/%d rule providers\n", updated, len(due))
	}
}

func (s *Store) tickCoreCheck(respectInterval bool) {
	if s.updater == nil || s.updater.IsBusy() {
		return
	}
	s.mu.Lock()
	if s.runningCoreUpdate {
		s.mu.Unlock()
		return
	}
	cur := s.settings
	hours := 6
	if cur.AutoUpdateCore {
		hours = cur.AutoUpdateCoreIntervalHours
	}
	if respectInterval && cur.LastCoreCheckAt != nil {
		if ts, err := time.Parse(time.RFC3339, *cur.LastCoreCheckAt); err == nil && time.Since(ts) < time.Duration(hours)*time.Hour {
			s.mu.Unlock()
			return
		}
	}
	s.runningCoreUpdate = true
	s.mu.Unlock()

	defer func() {
		s.mu.Lock()
		s.runningCoreUpdate = false
		s.mu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	state, err := s.updater.CheckForUpdates(ctx)
	cancel()
	if err != nil {
		return
	}
	checkedAt := ""
	if state.LastCheckedAt != nil {
		checkedAt = *state.LastCheckedAt
	}
	s.RecordCoreCheck(checkedAt)

	if !s.cfg.DisableCoreUpdater && cur.AutoUpdateCore && state.UpdateAvailable && state.Supported && state.LatestRelease != nil {
		fmt.Printf("[concord-webui] Auto-updating Concord core to %s...\n", state.LatestRelease.Tag)
		res, err := s.updater.ApplyUpdateAndWait("")
		if err == nil && res.Phase == "success" {
			s.RecordCoreUpdate("")
		}
	}
}

func (s *Store) tickAppCheck(respectInterval bool) {
	if s.appUpdater == nil || s.appUpdater.IsBusy() {
		return
	}
	s.mu.Lock()
	if s.runningAppUpdate {
		s.mu.Unlock()
		return
	}
	cur := s.settings
	hours := 6
	if cur.AutoUpdateApp {
		hours = cur.AutoUpdateAppIntervalHours
	}
	if respectInterval && cur.LastAppCheckAt != nil {
		if ts, err := time.Parse(time.RFC3339, *cur.LastAppCheckAt); err == nil && time.Since(ts) < time.Duration(hours)*time.Hour {
			s.mu.Unlock()
			return
		}
	}
	s.runningAppUpdate = true
	s.mu.Unlock()

	defer func() {
		s.mu.Lock()
		s.runningAppUpdate = false
		s.mu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	state, err := s.appUpdater.CheckForUpdates(ctx)
	cancel()
	if err != nil {
		return
	}
	checkedAt := ""
	if state.LastCheckedAt != nil {
		checkedAt = *state.LastCheckedAt
	}
	s.RecordAppCheck(checkedAt)

	if !s.cfg.DisableAppUpdater && cur.AutoUpdateApp && state.UpdateAvailable && state.Supported && state.LatestRelease != nil && state.LatestRelease.DownloadURL != nil {
		fmt.Printf("[concord-webui] Auto-updating Concord WebUI to %s...\n", state.LatestRelease.Tag)
		_, _ = s.appUpdater.StartUpdateAsync("")
	}
}

func (s *Store) load() ServerSettings {
	def := defaultSettings()
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		return def
	}
	if err := json.Unmarshal(raw, &def); err != nil {
		return defaultSettings()
	}
	return def
}

func (s *Store) saveLocked() {
	b, err := json.MarshalIndent(s.settings, "", "  ")
	if err != nil {
		return
	}
	_ = concord.AtomicWriteFile(s.filePath, b, 0o600)
}
