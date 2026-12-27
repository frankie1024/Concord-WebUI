package profiles

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/netutil"
	"github.com/frankie1024/concord-webui/backend/internal/override"
	"gopkg.in/yaml.v3"
)

type SubscriptionInfo struct {
	Upload   int64 `json:"upload"`
	Download int64 `json:"download"`
	Total    int64 `json:"total"`
	Expire   int64 `json:"expire"`
}

type ProfileMeta struct {
	ID                        string                    `json:"id"`
	Name                      string                    `json:"name"`
	Type                      string                    `json:"type"` // "url" | "file"
	URL                       string                    `json:"url,omitempty"`
	Active                    bool                      `json:"active"`
	UpdatedAt                 string                    `json:"updatedAt"`
	Size                      int                       `json:"size"`
	ProxyCount                int                       `json:"proxyCount"`
	RuleCount                 int                       `json:"ruleCount"`
	ProxyGroups               []string                  `json:"proxyGroups"`
	SubscriptionInfo          *SubscriptionInfo         `json:"subscriptionInfo,omitempty"`
	AutoUpdate                bool                      `json:"autoUpdate"`
	AutoUpdateDurationMinutes int                       `json:"autoUpdateDurationMinutes"`
	Override                  *override.ProfileOverride `json:"override,omitempty"`
	LastRefreshStatus         string                    `json:"lastRefreshStatus,omitempty"`
	LastRefreshError          string                    `json:"lastRefreshError,omitempty"`
	LastRefreshAt             string                    `json:"lastRefreshAt,omitempty"`
}

type RuntimeResult struct {
	Content     string `json:"content"`
	HasOverride bool   `json:"hasOverride"`
	Active      bool   `json:"active"`
	Name        string `json:"name"`
}

type profilesIndex struct {
	Profiles []ProfileMeta `json:"profiles"`
}

type YamlStats struct {
	ProxyCount  int
	RuleCount   int
	ProxyGroups []string
}

type runtimeCacheEntry struct {
	key     string
	content string
}

type Store struct {
	cfg          config.AppConfig
	concord      *concord.Manager
	profilesDir  string
	indexPath    string
	httpClient   *http.Client
	applyMu      sync.Mutex
	mu           sync.RWMutex
	profiles     []ProfileMeta
	runtimeCache map[string]runtimeCacheEntry
	onChange     func()
}

var (
	utf8FilenameRe  = regexp.MustCompile(`(?i)filename\*\s*=\s*UTF-8''([^;\r\n]+)`)
	plainFilenameRe = regexp.MustCompile(`(?i)filename\s*=\s*"?([^";\r\n]+)"?`)
	yamlExtRe       = regexp.MustCompile(`(?i)\.(ya?ml)$`)
)

func NewStore(cfg config.AppConfig, cm *concord.Manager) *Store {
	dir := filepath.Join(cfg.DataDir, "profiles")
	_ = os.MkdirAll(dir, 0o755)
	s := &Store{
		cfg:          cfg,
		concord:      cm,
		profilesDir:  dir,
		indexPath:    filepath.Join(cfg.DataDir, "profiles.json"),
		runtimeCache: make(map[string]runtimeCacheEntry),
		httpClient: &http.Client{
			Timeout:       25 * time.Second,
			CheckRedirect: netutil.SafeCheckRedirect(cfg.BlockPrivateSubscriptions),
		},
	}
	s.loadIndex()
	s.bootstrapInitialProfile()
	return s
}

func (s *Store) SetOnChange(fn func()) {
	s.mu.Lock()
	s.onChange = fn
	s.mu.Unlock()
}

func (s *Store) notifyChange() {
	s.mu.RLock()
	fn := s.onChange
	s.mu.RUnlock()
	if fn != nil {
		go fn()
	}
}

func (s *Store) profileFilePath(id string) string {
	return filepath.Join(s.profilesDir, id+".yaml")
}

func cloneProfile(p ProfileMeta) ProfileMeta {
	cp := p
	if p.ProxyGroups != nil {
		cp.ProxyGroups = append([]string(nil), p.ProxyGroups...)
	} else {
		cp.ProxyGroups = []string{}
	}
	if p.SubscriptionInfo != nil {
		sub := *p.SubscriptionInfo
		cp.SubscriptionInfo = &sub
	}
	if p.Override != nil {
		ov := *p.Override
		ov.Rules = append([]override.RuleOverrideItem(nil), p.Override.Rules...)
		cp.Override = &ov
	}
	return cp
}

func (s *Store) List() []ProfileMeta {
	s.mu.Lock()
	mutated := false
	for i := range s.profiles {
		if s.profiles[i].ProxyGroups == nil {
			raw, err := os.ReadFile(s.profileFilePath(s.profiles[i].ID))
			if err == nil {
				stats := InspectYamlStatsFast(string(raw))
				s.profiles[i].ProxyGroups = stats.ProxyGroups
			} else {
				s.profiles[i].ProxyGroups = []string{}
			}
			mutated = true
		}
	}
	if mutated {
		s.saveIndexLocked()
	}
	out := make([]ProfileMeta, len(s.profiles))
	for i, p := range s.profiles {
		out[i] = cloneProfile(p)
	}
	s.mu.Unlock()
	return out
}

func (s *Store) GetActive() *ProfileMeta {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, p := range s.profiles {
		if p.Active {
			cp := cloneProfile(p)
			return &cp
		}
	}
	return nil
}

func (s *Store) GetByID(id string) *ProfileMeta {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, p := range s.profiles {
		if p.ID == id {
			cp := cloneProfile(p)
			return &cp
		}
	}
	return nil
}

func (s *Store) GetContent(id string) (string, error) {
	if s.GetByID(id) == nil {
		return "", errors.New("Profile not found")
	}
	raw, err := os.ReadFile(s.profileFilePath(id))
	if err != nil {
		return "", errors.New("Profile file missing on disk")
	}
	return string(raw), nil
}

func hashRuntimeKey(raw string, ov *override.ProfileOverride, controller, secret string) string {
	h := sha256.New()
	h.Write([]byte(raw))
	h.Write([]byte{0})
	if ov != nil {
		b, _ := json.Marshal(ov)
		h.Write(b)
	}
	h.Write([]byte{0})
	h.Write([]byte(controller))
	h.Write([]byte{0})
	h.Write([]byte(secret))
	return hex.EncodeToString(h.Sum(nil))
}

func (s *Store) GetRuntimeContent(id string, draftOverride *override.ProfileOverride, hasDraft bool) (RuntimeResult, error) {
	meta := s.GetByID(id)
	if meta == nil {
		return RuntimeResult{}, errors.New("Profile not found")
	}
	raw, err := os.ReadFile(s.profileFilePath(id))
	if err != nil {
		return RuntimeResult{}, errors.New("Profile file missing on disk")
	}
	rawStr := string(raw)

	effOv := meta.Override
	if hasDraft {
		effOv = draftOverride
	}

	cacheKey := hashRuntimeKey(rawStr, effOv, s.cfg.ConcordController, s.cfg.ConcordSecret)
	if !hasDraft {
		s.mu.RLock()
		if cached, ok := s.runtimeCache[id]; ok && cached.key == cacheKey {
			s.mu.RUnlock()
			return RuntimeResult{
				Content:     cached.content,
				HasOverride: override.HasActive(effOv),
				Active:      meta.Active,
				Name:        meta.Name,
			}, nil
		}
		s.mu.RUnlock()
	}

	rendered, err := override.RenderEffectivePreview(rawStr, effOv, s.cfg.ConcordController, s.cfg.ConcordSecret)
	if err != nil {
		return RuntimeResult{}, err
	}

	if !hasDraft {
		s.mu.Lock()
		s.runtimeCache[id] = runtimeCacheEntry{key: cacheKey, content: rendered}
		s.mu.Unlock()
	}

	return RuntimeResult{
		Content:     rendered,
		HasOverride: override.HasActive(effOv),
		Active:      meta.Active,
		Name:        meta.Name,
	}, nil
}

func (s *Store) ValidateOverrideDraft(id string, draftOverride *override.ProfileOverride) (concord.ValidateResult, error) {
	meta := s.GetByID(id)
	if meta == nil {
		return concord.ValidateResult{}, errors.New("Profile not found")
	}
	srcPath := s.profileFilePath(id)
	rawBytes, err := os.ReadFile(srcPath)
	if err != nil {
		return concord.ValidateResult{}, errors.New("Profile file missing on disk")
	}
	if override.HasActiveScript(draftOverride) {
		tmpRecipe := filepath.Join(os.TempDir(), fmt.Sprintf("concord-preview-%d.yaml", time.Now().UnixNano()))
		tmpScript := filepath.Join(os.TempDir(), fmt.Sprintf("concord-preview-%d.js", time.Now().UnixNano()))
		defer os.Remove(tmpRecipe)
		defer os.Remove(tmpScript)

		recipeBytes, err := override.BuildComposeRecipe(
			srcPath,
			draftOverride,
			meta.Name,
			tmpScript,
			s.cfg.ConcordController,
			s.cfg.ConcordSecret,
		)
		if err != nil {
			return concord.ValidateResult{Valid: false, Engine: "yaml-only", Output: err.Error(), Warnings: []string{}}, nil
		}
		if err := os.WriteFile(tmpRecipe, recipeBytes, 0o600); err != nil {
			return concord.ValidateResult{}, err
		}
		return s.concord.ValidateComposeFile(tmpRecipe), nil
	}

	effective := string(rawBytes)
	if override.HasActive(draftOverride) {
		rendered, err := override.RenderEffectivePreview(effective, draftOverride, s.cfg.ConcordController, s.cfg.ConcordSecret)
		if err != nil {
			return concord.ValidateResult{Valid: false, Engine: "yaml-only", Output: err.Error(), Warnings: []string{}}, nil
		}
		effective = rendered
	}
	return s.concord.ValidateConfig(effective), nil
}

// validateCandidate runs full Concord core validation (`concord -t`) against a candidate
// profile YAML (and optional override) BEFORE touching live profile or runtime files.
func (s *Store) validateCandidate(rawYaml string, ov *override.ProfileOverride, profileName string) error {
	if err := assertValidYamlTopLevel(rawYaml); err != nil {
		return err
	}

	if override.HasActiveScript(ov) {
		tmpSrc, err := os.CreateTemp("", "concord-cand-src-*.yaml")
		if err != nil {
			return err
		}
		srcPath := tmpSrc.Name()
		if _, err := tmpSrc.WriteString(rawYaml); err != nil {
			tmpSrc.Close()
			_ = os.Remove(srcPath)
			return err
		}
		if err := tmpSrc.Close(); err != nil {
			_ = os.Remove(srcPath)
			return err
		}
		defer os.Remove(srcPath)

		tmpRecipe := filepath.Join(os.TempDir(), fmt.Sprintf("concord-cand-recipe-%d.yaml", time.Now().UnixNano()))
		tmpScript := filepath.Join(os.TempDir(), fmt.Sprintf("concord-cand-script-%d.js", time.Now().UnixNano()))
		defer os.Remove(tmpRecipe)
		defer os.Remove(tmpScript)

		recipeBytes, err := override.BuildComposeRecipe(
			srcPath,
			ov,
			profileName,
			tmpScript,
			s.cfg.ConcordController,
			s.cfg.ConcordSecret,
		)
		if err != nil {
			return err
		}
		if err := os.WriteFile(tmpRecipe, recipeBytes, 0o600); err != nil {
			return err
		}
		res := s.concord.ValidateComposeFile(tmpRecipe)
		if !res.Valid {
			return fmt.Errorf("内核配置校验失败: %s", strings.TrimSpace(res.Output))
		}
		return nil
	}

	effective := rawYaml
	if override.HasActive(ov) {
		rendered, err := override.RenderEffectivePreview(rawYaml, ov, s.cfg.ConcordController, s.cfg.ConcordSecret)
		if err != nil {
			return err
		}
		effective = rendered
	}

	res := s.concord.ValidateConfig(effective)
	if !res.Valid {
		return fmt.Errorf("内核配置校验失败: %s", strings.TrimSpace(res.Output))
	}
	return nil
}

func (s *Store) recordRefreshFailure(id string, cause error) {
	now := time.Now().UTC().Format(time.RFC3339)
	msg := strings.TrimSpace(cause.Error())
	if len([]rune(msg)) > 300 {
		msg = string([]rune(msg)[:300]) + "..."
	}
	s.mu.Lock()
	for i := range s.profiles {
		if s.profiles[i].ID == id {
			s.profiles[i].LastRefreshStatus = "error"
			s.profiles[i].LastRefreshError = msg
			s.profiles[i].LastRefreshAt = now
			s.saveIndexLocked()
			break
		}
	}
	s.mu.Unlock()
	s.notifyChange()
}

type ImportOptions struct {
	AutoUpdate                *bool
	AutoUpdateDurationMinutes *int
}

func (s *Store) ImportFromURL(ctx context.Context, rawURL, customName string, opts ImportOptions) (ProfileMeta, error) {
	trimmed := strings.TrimSpace(rawURL)
	if _, err := netutil.ValidateExternalURL(trimmed, s.cfg.BlockPrivateSubscriptions); err != nil {
		return ProfileMeta{}, fmt.Errorf("订阅链接不合法: %w", err)
	}

	fetched, err := s.fetchSubscription(ctx, trimmed)
	if err != nil {
		return ProfileMeta{}, err
	}

	id := shortID()
	name := strings.TrimSpace(customName)
	if name == "" {
		name = fetched.filename
	}
	if name == "" {
		name = inferNameFromURL(trimmed)
	}
	if len([]rune(name)) > 80 {
		name = string([]rune(name)[:80])
	}

	stats := InspectYamlStatsFast(fetched.content)
	if err := concord.AtomicWriteFile(s.profileFilePath(id), []byte(fetched.content), 0o600); err != nil {
		return ProfileMeta{}, err
	}

	dur := 1440
	if opts.AutoUpdateDurationMinutes != nil {
		dur = clampInt(*opts.AutoUpdateDurationMinutes, 15, 43200)
	}
	autoUp := false
	if opts.AutoUpdate != nil {
		autoUp = *opts.AutoUpdate
	}

	meta := ProfileMeta{
		ID:                        id,
		Name:                      name,
		Type:                      "url",
		URL:                       trimmed,
		Active:                    false,
		UpdatedAt:                 time.Now().UTC().Format(time.RFC3339),
		Size:                      len(fetched.content),
		ProxyCount:                stats.ProxyCount,
		RuleCount:                 stats.RuleCount,
		ProxyGroups:               stats.ProxyGroups,
		SubscriptionInfo:          fetched.subscriptionInfo,
		AutoUpdate:                autoUp,
		AutoUpdateDurationMinutes: dur,
	}

	s.mu.Lock()
	s.profiles = append([]ProfileMeta{meta}, s.profiles...)
	s.saveIndexLocked()
	s.mu.Unlock()
	s.notifyChange()
	return cloneProfile(meta), nil
}

func (s *Store) CreateFromContent(name, content string) (ProfileMeta, error) {
	trimmedName := strings.TrimSpace(name)
	if trimmedName == "" {
		return ProfileMeta{}, errors.New("Profile name is required")
	}
	if err := assertValidYamlTopLevel(content); err != nil {
		return ProfileMeta{}, err
	}
	if len([]rune(trimmedName)) > 80 {
		trimmedName = string([]rune(trimmedName)[:80])
	}

	id := shortID()
	stats := InspectYamlStatsFast(content)
	if err := concord.AtomicWriteFile(s.profileFilePath(id), []byte(content), 0o600); err != nil {
		return ProfileMeta{}, err
	}

	meta := ProfileMeta{
		ID:                        id,
		Name:                      trimmedName,
		Type:                      "file",
		Active:                    false,
		UpdatedAt:                 time.Now().UTC().Format(time.RFC3339),
		Size:                      len(content),
		ProxyCount:                stats.ProxyCount,
		RuleCount:                 stats.RuleCount,
		ProxyGroups:               stats.ProxyGroups,
		AutoUpdate:                false,
		AutoUpdateDurationMinutes: 1440,
	}

	s.mu.Lock()
	s.profiles = append([]ProfileMeta{meta}, s.profiles...)
	s.saveIndexLocked()
	s.mu.Unlock()
	s.notifyChange()
	return cloneProfile(meta), nil
}

type UpdatePatch struct {
	Name                      *string                   `json:"name"`
	URL                       *string                   `json:"url"`
	Content                   *string                   `json:"content"`
	AutoUpdate                *bool                     `json:"autoUpdate"`
	AutoUpdateDurationMinutes *int                      `json:"autoUpdateDurationMinutes"`
	Override                  *override.ProfileOverride `json:"override"`
	HasOverrideField          bool                      `json:"-"`
}

func (s *Store) Update(id string, patch UpdatePatch) (ProfileMeta, error) {
	contentChanged := patch.Content != nil
	overrideChanged := patch.HasOverrideField
	if contentChanged || overrideChanged {
		s.applyMu.Lock()
		defer s.applyMu.Unlock()
	}

	s.mu.RLock()
	idx := -1
	for i := range s.profiles {
		if s.profiles[i].ID == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		s.mu.RUnlock()
		return ProfileMeta{}, errors.New("Profile not found")
	}
	cur := cloneProfile(s.profiles[idx])
	s.mu.RUnlock()

	if patch.URL != nil {
		cleaned := strings.TrimSpace(*patch.URL)
		if cleaned != "" {
			if _, err := netutil.ValidateExternalURL(cleaned, s.cfg.BlockPrivateSubscriptions); err != nil {
				return ProfileMeta{}, fmt.Errorf("订阅链接不合法: %w", err)
			}
		}
	}

	nextName := cur.Name
	if patch.Name != nil && strings.TrimSpace(*patch.Name) != "" {
		n := strings.TrimSpace(*patch.Name)
		if len([]rune(n)) > 80 {
			n = string([]rune(n)[:80])
		}
		nextName = n
	}

	var nextStats YamlStats
	if contentChanged {
		if err := assertValidYamlTopLevel(*patch.Content); err != nil {
			return ProfileMeta{}, err
		}
		nextStats = InspectYamlStatsFast(*patch.Content)
	}

	var nextOverride *override.ProfileOverride = cur.Override
	if overrideChanged {
		nextOverride = override.Normalize(patch.Override)
		// Validate override YAML syntax before saving
		if nextOverride.Enable && strings.TrimSpace(nextOverride.YamlOverride) != "" {
			if _, err := override.BuildComposeRecipe(s.profileFilePath(id), nextOverride, nextName, "", s.cfg.ConcordController, s.cfg.ConcordSecret); err != nil {
				return ProfileMeta{}, err
			}
		}
	}

	// For the active profile, run full Concord core validation (`concord -t`) BEFORE
	// overwriting the profile YAML or live runtime config. Inactive profiles remain editable as drafts.
	var prevProfileBytes []byte
	var hasPrevProfileBytes bool
	if (contentChanged || overrideChanged) && cur.Active {
		rawBytes, readErr := os.ReadFile(s.profileFilePath(id))
		if readErr == nil {
			prevProfileBytes = rawBytes
			hasPrevProfileBytes = true
		}
		candidateYAML := string(rawBytes)
		if contentChanged {
			candidateYAML = *patch.Content
		} else if readErr != nil {
			return ProfileMeta{}, errors.New("Profile file missing on disk")
		}
		if err := s.validateCandidate(candidateYAML, nextOverride, nextName); err != nil {
			return ProfileMeta{}, err
		}
	}

	// NOTE: If ONLY name/url/autoUpdate changed, we do ZERO YAML parsing & ZERO Concord reload!
	if contentChanged {
		if err := concord.AtomicWriteFile(s.profileFilePath(id), []byte(*patch.Content), 0o600); err != nil {
			return ProfileMeta{}, err
		}
	}

	if (contentChanged || overrideChanged) && cur.Active {
		candidateMeta := cur
		candidateMeta.Name = nextName
		candidateMeta.Override = nextOverride
		if err := s.applyActiveToConcord(candidateMeta); err != nil {
			if contentChanged && hasPrevProfileBytes {
				_ = concord.AtomicWriteFile(s.profileFilePath(id), prevProfileBytes, 0o600)
			}
			return ProfileMeta{}, err
		}
	}

	s.mu.Lock()
	idx = -1
	for i := range s.profiles {
		if s.profiles[i].ID == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		s.mu.Unlock()
		return ProfileMeta{}, errors.New("Profile not found")
	}
	target := &s.profiles[idx]

	if patch.Name != nil && strings.TrimSpace(*patch.Name) != "" {
		target.Name = nextName
	}
	if patch.URL != nil {
		cleaned := strings.TrimSpace(*patch.URL)
		if cleaned != "" {
			target.URL = cleaned
			target.Type = "url"
		} else {
			target.URL = ""
			target.Type = "file"
			target.AutoUpdate = false
		}
	}
	if patch.AutoUpdate != nil {
		if target.Type == "url" {
			target.AutoUpdate = *patch.AutoUpdate
		} else {
			target.AutoUpdate = false
		}
	}
	if patch.AutoUpdateDurationMinutes != nil {
		target.AutoUpdateDurationMinutes = clampInt(*patch.AutoUpdateDurationMinutes, 15, 43200)
	}
	if overrideChanged {
		target.Override = nextOverride
	}
	if contentChanged {
		target.Size = len(*patch.Content)
		target.ProxyCount = nextStats.ProxyCount
		target.RuleCount = nextStats.RuleCount
		target.ProxyGroups = nextStats.ProxyGroups
		target.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	}
	if contentChanged || overrideChanged {
		delete(s.runtimeCache, id)
	}
	s.saveIndexLocked()
	updated := cloneProfile(*target)
	s.mu.Unlock()

	s.notifyChange()
	return updated, nil
}

func (s *Store) Refresh(ctx context.Context, id string) (ProfileMeta, error) {
	meta := s.GetByID(id)
	if meta == nil {
		return ProfileMeta{}, errors.New("Profile not found")
	}
	if meta.URL == "" {
		return ProfileMeta{}, errors.New("This profile does not have a remote subscription URL")
	}

	// Fetch outside applyMu so slow upstream servers never block local profile activations.
	fetched, err := s.fetchSubscription(ctx, meta.URL)
	if err != nil {
		s.recordRefreshFailure(id, err)
		return ProfileMeta{}, err
	}

	s.applyMu.Lock()
	defer s.applyMu.Unlock()

	cur := s.GetByID(id)
	if cur == nil {
		return ProfileMeta{}, errors.New("Profile not found")
	}

	// Validate candidate against Concord core (`concord -t`) BEFORE overwriting disk snapshot.
	if err := s.validateCandidate(fetched.content, cur.Override, cur.Name); err != nil {
		s.recordRefreshFailure(id, err)
		return ProfileMeta{}, err
	}

	prevBytes, prevErr := os.ReadFile(s.profileFilePath(id))
	stats := InspectYamlStatsFast(fetched.content)
	if err := concord.AtomicWriteFile(s.profileFilePath(id), []byte(fetched.content), 0o600); err != nil {
		s.recordRefreshFailure(id, err)
		return ProfileMeta{}, err
	}

	if cur.Active {
		if err := s.applyActiveToConcord(*cur); err != nil {
			// Restore previous known-good profile YAML so disk stays consistent with live core.
			if prevErr == nil {
				_ = concord.AtomicWriteFile(s.profileFilePath(id), prevBytes, 0o600)
			}
			s.recordRefreshFailure(id, err)
			return ProfileMeta{}, err
		}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	s.mu.Lock()
	var updated ProfileMeta
	for i := range s.profiles {
		if s.profiles[i].ID == id {
			s.profiles[i].Size = len(fetched.content)
			s.profiles[i].ProxyCount = stats.ProxyCount
			s.profiles[i].RuleCount = stats.RuleCount
			s.profiles[i].ProxyGroups = stats.ProxyGroups
			s.profiles[i].UpdatedAt = now
			s.profiles[i].LastRefreshStatus = "ok"
			s.profiles[i].LastRefreshError = ""
			s.profiles[i].LastRefreshAt = now
			if fetched.subscriptionInfo != nil {
				s.profiles[i].SubscriptionInfo = fetched.subscriptionInfo
			}
			updated = cloneProfile(s.profiles[i])
			break
		}
	}
	delete(s.runtimeCache, id)
	s.saveIndexLocked()
	s.mu.Unlock()

	s.notifyChange()
	return updated, nil
}

func (s *Store) Activate(id string) (ProfileMeta, error) {
	s.applyMu.Lock()
	defer s.applyMu.Unlock()

	meta := s.GetByID(id)
	if meta == nil {
		return ProfileMeta{}, errors.New("Profile not found")
	}

	rawBytes, err := os.ReadFile(s.profileFilePath(meta.ID))
	if err != nil {
		return ProfileMeta{}, errors.New("Profile file missing on disk")
	}
	if err := s.validateCandidate(string(rawBytes), meta.Override, meta.Name); err != nil {
		return ProfileMeta{}, err
	}

	if err := s.applyActiveToConcord(*meta); err != nil {
		return ProfileMeta{}, err
	}

	s.mu.Lock()
	var active ProfileMeta
	for i := range s.profiles {
		s.profiles[i].Active = s.profiles[i].ID == id
		if s.profiles[i].Active {
			active = cloneProfile(s.profiles[i])
		}
	}
	s.saveIndexLocked()
	s.mu.Unlock()
	s.notifyChange()
	return active, nil
}

// applyActiveToConcord writes either a standalone config.yaml (direct or host-rendered
// rule/YAML overrides, compatible with all Concord core versions) or a compose recipe
// (for JS script overrides), triggers zero-downtime SIGHUP hot-reload, and rolls back
// to the previous runtime snapshot if Concord fails to apply/start.
func (s *Store) applyActiveToConcord(meta ProfileMeta) error {
	srcPath := s.profileFilePath(meta.ID)
	rawBytes, err := os.ReadFile(srcPath)
	if err != nil {
		return errors.New("Profile file missing on disk")
	}
	rawStr := string(rawBytes)

	snap := s.concord.SnapshotActiveRuntime()
	var entryChanged bool
	if override.HasActiveScript(meta.Override) {
		entryChanged, err = s.concord.WriteActiveCompose(srcPath, meta.Override, meta.Name, rawStr)
	} else if override.HasActive(meta.Override) {
		var rendered string
		rendered, err = override.RenderEffectivePreview(rawStr, meta.Override, s.cfg.ConcordController, s.cfg.ConcordSecret)
		if err == nil {
			entryChanged, err = s.concord.WriteActiveDirect(rendered)
		}
	} else {
		entryChanged, err = s.concord.WriteActiveDirect(rawStr)
	}
	if err != nil {
		_ = s.concord.RestoreActiveRuntime(snap)
		return err
	}

	// Only restart if Concord's -c entry file switched between direct and compose;
	// otherwise SIGHUP reloads the updated file/recipe in-place with ZERO downtime!
	if err := s.concord.ReloadOrRestartChecked(entryChanged); err != nil {
		_ = s.concord.RestoreActiveRuntime(snap)
		s.concord.ReloadOrRestart(true)
		return err
	}
	return nil
}

func (s *Store) Remove(id string) error {
	s.mu.Lock()
	idx := -1
	for i := range s.profiles {
		if s.profiles[i].ID == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		s.mu.Unlock()
		return errors.New("Profile not found")
	}
	if s.profiles[idx].Active && len(s.profiles) > 1 {
		s.mu.Unlock()
		return errors.New("Please activate another profile before deleting the active profile")
	}
	s.profiles = append(s.profiles[:idx], s.profiles[idx+1:]...)
	delete(s.runtimeCache, id)
	s.saveIndexLocked()
	s.mu.Unlock()

	_ = os.Remove(s.profileFilePath(id))
	s.notifyChange()
	return nil
}

type fetchedSub struct {
	content          string
	filename         string
	subscriptionInfo *SubscriptionInfo
}

func (s *Store) fetchSubscription(ctx context.Context, targetURL string) (fetchedSub, error) {
	if _, err := netutil.ValidateExternalURL(targetURL, s.cfg.BlockPrivateSubscriptions); err != nil {
		return fetchedSub{}, fmt.Errorf("订阅链接不合法: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return fetchedSub{}, err
	}
	req.Header.Set("User-Agent", "FlClash/v0.9.0 clash-verge mihomo")
	req.Header.Set("Accept", "text/yaml, application/x-yaml, text/plain, */*")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return fetchedSub{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fetchedSub{}, fmt.Errorf("Failed to fetch subscription (HTTP %d %s)", resp.StatusCode, resp.Status)
	}
	// Cap at 32 MiB to prevent OOM on low-RAM containers
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return fetchedSub{}, err
	}
	content := string(body)
	if err := assertValidYamlTopLevel(content); err != nil {
		return fetchedSub{}, err
	}
	return fetchedSub{
		content:          content,
		filename:         parseDispositionFilename(resp.Header.Get("Content-Disposition")),
		subscriptionInfo: parseSubscriptionUserinfo(resp.Header.Get("Subscription-Userinfo")),
	}, nil
}

func parseSubscriptionUserinfo(header string) *SubscriptionInfo {
	if strings.TrimSpace(header) == "" {
		return nil
	}
	vals := make(map[string]int64)
	for _, part := range strings.Split(header, ";") {
		kv := strings.SplitN(part, "=", 2)
		if len(kv) != 2 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(kv[0]))
		v, err := strconv.ParseInt(strings.TrimSpace(kv[1]), 10, 64)
		if err == nil {
			vals[k] = v
		}
	}
	_, hasTotal := vals["total"]
	_, hasUp := vals["upload"]
	_, hasDown := vals["download"]
	if !hasTotal && !hasUp && !hasDown {
		return nil
	}
	return &SubscriptionInfo{
		Upload:   vals["upload"],
		Download: vals["download"],
		Total:    vals["total"],
		Expire:   vals["expire"],
	}
}

func parseDispositionFilename(header string) string {
	if header == "" {
		return ""
	}
	if m := utf8FilenameRe.FindStringSubmatch(header); len(m) == 2 {
		decoded, err := url.PathUnescape(m[1])
		if err != nil {
			decoded = m[1]
		}
		return yamlExtRe.ReplaceAllString(strings.TrimSpace(decoded), "")
	}
	if m := plainFilenameRe.FindStringSubmatch(header); len(m) == 2 {
		return yamlExtRe.ReplaceAllString(strings.TrimSpace(m[1]), "")
	}
	return ""
}

func inferNameFromURL(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil {
		return "Subscription"
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(parts) > 0 {
		last := parts[len(parts)-1]
		if last != "" && len(last) <= 40 {
			if dec, err := url.PathUnescape(last); err == nil {
				cleaned := yamlExtRe.ReplaceAllString(dec, "")
				if cleaned != "" {
					return cleaned
				}
			}
		}
	}
	if u.Hostname() != "" {
		return u.Hostname()
	}
	return "Subscription"
}

// assertValidYamlTopLevel verifies the document is a valid YAML mapping without
// allocating huge deep structures unless needed.
func assertValidYamlTopLevel(content string) error {
	if strings.TrimSpace(content) == "" {
		return errors.New("Invalid Clash YAML: content is empty.")
	}
	var root yaml.Node
	if err := yaml.Unmarshal([]byte(content), &root); err != nil {
		return fmt.Errorf("Invalid Clash YAML: %w", err)
	}
	if root.Kind != yaml.DocumentNode || len(root.Content) == 0 || root.Content[0].Kind != yaml.MappingNode {
		return errors.New("Invalid Clash YAML: top-level content must be a YAML object.")
	}
	return nil
}

// InspectYamlStatsFast computes proxyCount, ruleCount, and proxyGroups in a single
// O(N) streaming line pass (<0.5ms on 1.7MB YAML, zero AST allocation!).
func InspectYamlStatsFast(content string) YamlStats {
	content = strings.TrimPrefix(content, "\uFEFF")
	stats := YamlStats{ProxyGroups: []string{}}
	section := ""
	proxyItemIndent := -1
	groupItemIndent := -1

	sc := bufio.NewScanner(strings.NewReader(content))
	sc.Buffer(make([]byte, 0, 16*1024), 1024*1024)
	for sc.Scan() {
		raw := sc.Text()
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" || trimmed[0] == '#' {
			continue
		}
		indent := 0
		for indent < len(raw) && raw[indent] == ' ' {
			indent++
		}

		// Top-level key transition
		if indent == 0 && raw[0] != '\t' && raw[0] != '-' {
			colon := strings.IndexByte(trimmed, ':')
			if colon > 0 {
				key := strings.TrimSpace(trimmed[:colon])
				switch key {
				case "proxies":
					section = "proxies"
					proxyItemIndent = -1
				case "proxy-groups":
					section = "proxy-groups"
					groupItemIndent = -1
				case "rules":
					section = "rules"
				default:
					section = ""
				}
				continue
			}
		}

		switch section {
		case "proxies":
			if strings.HasPrefix(trimmed, "- ") || trimmed == "-" {
				if proxyItemIndent == -1 || indent == proxyItemIndent {
					proxyItemIndent = indent
					stats.ProxyCount++
				}
			}
		case "rules":
			if strings.HasPrefix(trimmed, "- ") {
				stats.RuleCount++
			}
		case "proxy-groups":
			if strings.HasPrefix(trimmed, "- ") {
				if groupItemIndent == -1 || indent <= groupItemIndent {
					groupItemIndent = indent
					rest := strings.TrimSpace(strings.TrimPrefix(trimmed, "- "))
					if strings.HasPrefix(rest, "name:") {
						name := extractInlineYamlValue(strings.TrimPrefix(rest, "name:"))
						if name != "" {
							stats.ProxyGroups = append(stats.ProxyGroups, name)
						}
					} else if strings.HasPrefix(rest, "{") {
						// Flow-style group: - { name: "PROXY", type: select, ... }
						if idx := strings.Index(rest, "name:"); idx >= 0 {
							sub := rest[idx+5:]
							if comma := strings.IndexAny(sub, ",}"); comma >= 0 {
								sub = sub[:comma]
							}
							name := extractInlineYamlValue(sub)
							if name != "" {
								stats.ProxyGroups = append(stats.ProxyGroups, name)
							}
						}
					}
				}
			} else if groupItemIndent >= 0 && indent > groupItemIndent && indent <= groupItemIndent+4 && strings.HasPrefix(trimmed, "name:") {
				name := extractInlineYamlValue(strings.TrimPrefix(trimmed, "name:"))
				if name != "" {
					stats.ProxyGroups = append(stats.ProxyGroups, name)
				}
			}
		}
	}
	return stats
}

func extractInlineYamlValue(raw string) string {
	s := strings.TrimSpace(raw)
	if len(s) >= 2 && ((s[0] == '"' && s[len(s)-1] == '"') || (s[0] == '\'' && s[len(s)-1] == '\'')) {
		return strings.TrimSpace(s[1 : len(s)-1])
	}
	if idx := strings.IndexByte(s, '#'); idx >= 0 {
		s = strings.TrimSpace(s[:idx])
	}
	return strings.Trim(s, `"'`)
}

func (s *Store) bootstrapInitialProfile() {
	if len(s.profiles) > 0 {
		active := s.GetActive()
		if active != nil {
			srcPath := s.profileFilePath(active.ID)
			if raw, err := os.ReadFile(srcPath); err == nil {
				if override.HasActiveScript(active.Override) {
					_, _ = s.concord.WriteActiveCompose(srcPath, active.Override, active.Name, string(raw))
				} else if override.HasActive(active.Override) {
					if rendered, err := override.RenderEffectivePreview(string(raw), active.Override, s.cfg.ConcordController, s.cfg.ConcordSecret); err == nil {
						_, _ = s.concord.WriteActiveDirect(rendered)
					} else {
						_, _ = s.concord.WriteActiveDirect(string(raw))
					}
				} else {
					// Always re-sync config.yaml with active profile and current CONCORD_CONTROLLER/CONCORD_SECRET.
					_, _ = s.concord.WriteActiveDirect(string(raw))
				}
			}
		}
		return
	}

	existing := concord.DefaultStarterConfig
	if raw, err := os.ReadFile(s.concord.ConfigFilePath()); err == nil && len(bytes.TrimSpace(raw)) > 0 {
		existing = string(raw)
	}

	id := "default"
	_ = concord.AtomicWriteFile(s.profileFilePath(id), []byte(existing), 0o600)
	_, _ = s.concord.WriteActiveDirect(existing)

	stats := InspectYamlStatsFast(existing)
	s.mu.Lock()
	s.profiles = []ProfileMeta{
		{
			ID:                        id,
			Name:                      "Default Config",
			Type:                      "file",
			Active:                    true,
			UpdatedAt:                 time.Now().UTC().Format(time.RFC3339),
			Size:                      len(existing),
			ProxyCount:                stats.ProxyCount,
			RuleCount:                 stats.RuleCount,
			ProxyGroups:               stats.ProxyGroups,
			AutoUpdate:                false,
			AutoUpdateDurationMinutes: 1440,
		},
	}
	s.saveIndexLocked()
	s.mu.Unlock()
}

func (s *Store) loadIndex() {
	raw, err := os.ReadFile(s.indexPath)
	if err != nil {
		s.profiles = []ProfileMeta{}
		return
	}
	var idx profilesIndex
	if err := json.Unmarshal(raw, &idx); err != nil || idx.Profiles == nil {
		s.profiles = []ProfileMeta{}
		return
	}
	s.profiles = idx.Profiles
}

func (s *Store) saveIndexLocked() {
	b, err := json.MarshalIndent(profilesIndex{Profiles: s.profiles}, "", "  ")
	if err != nil {
		return
	}
	_ = concord.AtomicWriteFile(s.indexPath, b, 0o600)
}

func shortID() string {
	buf := make([]byte, 4)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

func clampInt(v, minV, maxV int) int {
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}
