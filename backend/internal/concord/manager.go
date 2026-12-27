package concord

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/override"
	"gopkg.in/yaml.v3"
)

const DefaultStarterConfig = `# Concord (FlClash Rust Core) Default Configuration
mixed-port: 7890
allow-lan: true
bind-address: "*"
ipv6: true
mode: rule
log-level: info
tcp-concurrent: true
external-controller: 127.0.0.1:9090

dns:
  enable: true
  ipv6: true
  enhanced-mode: fake-ip
  nameserver:
    - 223.5.5.5
    - 119.29.29.29

proxies: []

proxy-groups:
  - name: PROXY
    type: select
    proxies:
      - DIRECT

rules:
  - MATCH,DIRECT
`

type CoreReleaseMeta struct {
	Tag         string `json:"tag"`
	Name        string `json:"name,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
	HTMLURL     string `json:"htmlUrl,omitempty"`
	AssetName   string `json:"assetName,omitempty"`
	SHA256      string `json:"sha256,omitempty"`
	InstalledAt string `json:"installedAt,omitempty"`
	Pinned      bool   `json:"pinned,omitempty"`
}

type CoreStatus struct {
	Managed            bool     `json:"managed"`
	BinaryAvailable    bool     `json:"binaryAvailable"`
	BinaryPath         string   `json:"binaryPath"`
	BinarySource       string   `json:"binarySource"`
	Version            *string  `json:"version"`
	ReleaseTag         *string  `json:"releaseTag"`
	ReleasePublishedAt *string  `json:"releasePublishedAt"`
	BundledReleaseTag  *string  `json:"bundledReleaseTag"`
	Running            bool     `json:"running"`
	PID                *int     `json:"pid"`
	StartedAt          *string  `json:"startedAt"`
	UptimeSeconds      int64    `json:"uptimeSeconds"`
	ControllerAddress  string   `json:"controllerAddress"`
	HasSecret          bool     `json:"hasSecret"`
	LastExitCode       *int     `json:"lastExitCode"`
	LastError          *string  `json:"lastError"`
	RecentOutput       []string `json:"recentOutput"`
	Platform           string   `json:"platform"`
	Arch               string   `json:"arch"`
}

type ValidateResult struct {
	Valid    bool     `json:"valid"`
	Engine   string   `json:"engine"`
	Output   string   `json:"output"`
	Warnings []string `json:"warnings"`
}

type BufferedCoreLog struct {
	ID      int64  `json:"id"`
	Time    string `json:"time"`
	Type    string `json:"type"`
	Payload string `json:"payload"`
	Source  string `json:"source"`
}

var levelPrefixRe = regexp.MustCompile(`(?i)^\[(DEBUG|INFO|WARN|WARNING|ERROR)\]\s*(.*)$`)

type Manager struct {
	cfg config.AppConfig

	mu                  sync.RWMutex
	cmd                 *exec.Cmd
	running             bool
	startedAt           time.Time
	lastExitCode        *int
	lastError           *string
	recentOutput        []string
	recentLogs          []BufferedCoreLog
	nextLogID           int64
	binaryAvailable     bool
	version             *string
	activeBinaryPath    string
	binarySource        string
	activeReleaseMeta   *CoreReleaseMeta
	bundledReleaseMeta  *CoreReleaseMeta
	managedReleaseMeta  *CoreReleaseMeta
	backupReleaseMeta   *CoreReleaseMeta
	hasBackup           bool
	activeHost          string
	activePort          int
	activeSecret        string
	cachedMixedPort     int
	activeEntryFile     string // either config.yaml or active.compose.yaml
	stopping            bool
	consecutiveFailures int
	restartTimer        *time.Timer
	onChange            func()

	httpClient *http.Client
}

func NewManager(cfg config.AppConfig) *Manager {
	_ = os.MkdirAll(cfg.ConcordHome, 0o755)
	m := &Manager{
		cfg:              cfg,
		nextLogID:        1,
		activeBinaryPath: cfg.ConcordBin,
		binarySource:     "bundled",
		activeHost:       "127.0.0.1",
		activePort:       9090,
		activeSecret:     cfg.ConcordSecret,
		cachedMixedPort:  7890,
		recentOutput:     make([]string, 0, 128),
		recentLogs:       make([]BufferedCoreLog, 0, 320),
		httpClient: &http.Client{
			Timeout: 10 * time.Second,
			Transport: &http.Transport{
				MaxIdleConns:        16,
				MaxIdleConnsPerHost: 16,
				IdleConnTimeout:     60 * time.Second,
			},
		},
	}
	m.activeEntryFile = m.ConfigFilePath()
	m.parseControllerSpecLocked(cfg.ConcordController)
	return m
}

func (m *Manager) SetOnChange(fn func()) {
	m.mu.Lock()
	m.onChange = fn
	m.mu.Unlock()
}

func (m *Manager) notifyChange() {
	m.mu.RLock()
	fn := m.onChange
	m.mu.RUnlock()
	if fn != nil {
		go fn()
	}
}

func (m *Manager) ManagedBinDir() string {
	return filepath.Join(m.cfg.DataDir, "bin")
}

func (m *Manager) ManagedBinaryPath() string {
	name := "concord"
	if runtime.GOOS == "windows" {
		name = "concord.exe"
	}
	return filepath.Join(m.ManagedBinDir(), name)
}

func (m *Manager) BackupBinaryPath() string {
	name := "concord.prev"
	if runtime.GOOS == "windows" {
		name = "concord.prev.exe"
	}
	return filepath.Join(m.ManagedBinDir(), name)
}

func (m *Manager) ManagedMetaPath() string {
	return filepath.Join(m.ManagedBinDir(), "concord-release.json")
}

func (m *Manager) BackupMetaPath() string {
	return filepath.Join(m.ManagedBinDir(), "concord-prev-release.json")
}

func (m *Manager) bundledMetaPath() string {
	if v := strings.TrimSpace(os.Getenv("CONCORD_RELEASE_META")); v != "" {
		return v
	}
	return "/usr/local/share/concord-release.json"
}

func (m *Manager) ConfigFilePath() string {
	return filepath.Join(m.cfg.ConcordHome, "config.yaml")
}

func (m *Manager) ComposeFilePath() string {
	return filepath.Join(m.cfg.ConcordHome, "active.compose.yaml")
}

func (m *Manager) OverrideScriptPath() string {
	return filepath.Join(m.cfg.ConcordHome, "active.override.js")
}

func readMetaFile(filePath string) *CoreReleaseMeta {
	raw, err := os.ReadFile(filePath)
	if err != nil {
		return nil
	}
	var meta CoreReleaseMeta
	if err := json.Unmarshal(raw, &meta); err != nil {
		return nil
	}
	meta.Tag = strings.TrimSpace(meta.Tag)
	if meta.Tag == "" {
		return nil
	}
	return &meta
}

func (m *Manager) Init() {
	m.ReloadBinarySelection()
	m.syncRuntimeControllerFromDisk()
}

func (m *Manager) ReloadBinarySelection() {
	bundledMeta := readMetaFile(m.bundledMetaPath())
	managedMeta := readMetaFile(m.ManagedMetaPath())
	backupMeta := readMetaFile(m.BackupMetaPath())

	managedExists := false
	if st, err := os.Stat(m.ManagedBinaryPath()); err == nil && !st.IsDir() && st.Size() > 0 {
		managedExists = true
	}
	hasBackup := false
	if st, err := os.Stat(m.BackupBinaryPath()); err == nil && !st.IsDir() && st.Size() > 0 {
		hasBackup = true
	}

	useManaged := false
	if managedExists {
		if managedMeta != nil && managedMeta.Pinned {
			useManaged = true
		} else if bundledMeta != nil && bundledMeta.PublishedAt != "" && managedMeta != nil && managedMeta.PublishedAt != "" {
			bTs, bErr := time.Parse(time.RFC3339, bundledMeta.PublishedAt)
			mTs, mErr := time.Parse(time.RFC3339, managedMeta.PublishedAt)
			useManaged = !(bErr == nil && mErr == nil && bTs.After(mTs))
		} else {
			useManaged = true
		}
	}

	binPath := m.cfg.ConcordBin
	binSource := "bundled"
	activeMeta := bundledMeta
	var avail bool
	var ver *string
	if useManaged {
		managedPath := m.ManagedBinaryPath()
		avail, ver = detectBinaryAndVersion(managedPath)
		if avail {
			binPath = managedPath
			binSource = "managed"
			activeMeta = managedMeta
		} else {
			fmt.Fprintf(os.Stderr, "[concord-webui] Managed Concord binary at %s is not executable in this environment (e.g. glibc binary after Alpine upgrade); falling back to bundled binary %s\n", managedPath, m.cfg.ConcordBin)
			avail, ver = detectBinaryAndVersion(binPath)
		}
	} else {
		// Single combined binary + version check (eliminates spawning `concord --version` twice!)
		avail, ver = detectBinaryAndVersion(binPath)
	}

	m.mu.Lock()
	m.bundledReleaseMeta = bundledMeta
	m.managedReleaseMeta = managedMeta
	m.backupReleaseMeta = backupMeta
	m.hasBackup = hasBackup
	m.activeBinaryPath = binPath
	m.binarySource = binSource
	m.activeReleaseMeta = activeMeta
	m.binaryAvailable = avail
	m.version = ver
	m.mu.Unlock()
}

func detectBinaryAndVersion(binPath string) (bool, *string) {
	if filepath.IsAbs(binPath) {
		if st, err := os.Stat(binPath); err != nil || st.IsDir() {
			return false, nil
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, binPath, "--version").CombinedOutput()
	if err != nil {
		return false, nil
	}
	text := strings.TrimSpace(string(out))
	if text == "" {
		return true, nil
	}
	firstLine := strings.Split(text, "\n")[0]
	firstLine = strings.TrimSpace(firstLine)
	if firstLine == "" {
		return true, nil
	}
	return true, &firstLine
}

func (m *Manager) GetActiveEntryFile() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.activeEntryFile != "" {
		return m.activeEntryFile
	}
	return m.ConfigFilePath()
}

func (m *Manager) GetActiveBinaryPath() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.activeBinaryPath
}

func (m *Manager) GetReleaseMeta() *CoreReleaseMeta {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return cloneMeta(m.activeReleaseMeta)
}

func (m *Manager) GetManagedReleaseMeta() *CoreReleaseMeta {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return cloneMeta(m.managedReleaseMeta)
}

func (m *Manager) GetBundledReleaseMeta() *CoreReleaseMeta {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return cloneMeta(m.bundledReleaseMeta)
}

func (m *Manager) GetBackupReleaseMeta() *CoreReleaseMeta {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return cloneMeta(m.backupReleaseMeta)
}

func (m *Manager) HasBackupBinary() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.hasBackup
}

func cloneMeta(in *CoreReleaseMeta) *CoreReleaseMeta {
	if in == nil {
		return nil
	}
	cp := *in
	return &cp
}

func (m *Manager) GetUpstreamHostPort() (string, int) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.activeHost, m.activePort
}

func (m *Manager) GetUpstreamBaseURL() string {
	h, p := m.GetUpstreamHostPort()
	return fmt.Sprintf("http://%s:%d", h, p)
}

func (m *Manager) GetUpstreamWsBaseURL() string {
	h, p := m.GetUpstreamHostPort()
	return fmt.Sprintf("ws://%s:%d", h, p)
}

func (m *Manager) GetUpstreamSecret() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.activeSecret
}

// GetMixedPort returns the cached mixed-port in O(1) (<10ns, zero disk I/O / YAML parse!).
func (m *Manager) GetMixedPort() int {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.cachedMixedPort > 0 {
		return m.cachedMixedPort
	}
	return 7890
}

func (m *Manager) IsRunning() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.running && m.cmd != nil && m.cmd.Process != nil
}

func (m *Manager) GetRecentLogs(limit int) []BufferedCoreLog {
	if limit <= 0 {
		limit = 300
	}
	if limit > 500 {
		limit = 500
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	n := len(m.recentLogs)
	start := 0
	if n > limit {
		start = n - limit
	}
	out := make([]BufferedCoreLog, n-start)
	copy(out, m.recentLogs[start:])
	return out
}

func (m *Manager) GetStatus(includeOutput bool) CoreStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()

	var pid *int
	var startedStr *string
	var uptime int64
	if m.running && m.cmd != nil && m.cmd.Process != nil {
		p := m.cmd.Process.Pid
		pid = &p
		s := m.startedAt.UTC().Format(time.RFC3339)
		startedStr = &s
		uptime = int64(time.Since(m.startedAt).Seconds())
		if uptime < 0 {
			uptime = 0
		}
	}

	var relTag, relPub, bundledTag *string
	if m.activeReleaseMeta != nil {
		t := m.activeReleaseMeta.Tag
		relTag = &t
		if m.activeReleaseMeta.PublishedAt != "" {
			p := m.activeReleaseMeta.PublishedAt
			relPub = &p
		}
	}
	if m.bundledReleaseMeta != nil {
		t := m.bundledReleaseMeta.Tag
		bundledTag = &t
	}

	var recentOut []string
	if includeOutput {
		recentOut = make([]string, len(m.recentOutput))
		copy(recentOut, m.recentOutput)
	} else {
		recentOut = []string{}
	}

	plat := runtime.GOOS
	if plat == "windows" {
		plat = "win32"
	}
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x64"
	}

	return CoreStatus{
		Managed:            true,
		BinaryAvailable:    m.binaryAvailable,
		BinaryPath:         m.activeBinaryPath,
		BinarySource:       m.binarySource,
		Version:            m.version,
		ReleaseTag:         relTag,
		ReleasePublishedAt: relPub,
		BundledReleaseTag:  bundledTag,
		Running:            m.running,
		PID:                pid,
		StartedAt:          startedStr,
		UptimeSeconds:      uptime,
		ControllerAddress:  fmt.Sprintf("%s:%d", m.activeHost, m.activePort),
		HasSecret:          m.activeSecret != "",
		LastExitCode:       m.lastExitCode,
		LastError:          m.lastError,
		RecentOutput:       recentOut,
		Platform:           plat,
		Arch:               arch,
	}
}

// ExtractMixedPortFast scans top-level mixed-port / port lines without parsing the full YAML AST.
func ExtractMixedPortFast(rawYaml string) int {
	if p, ok := extractMixedPortOptional(rawYaml); ok {
		return p
	}
	return 7890
}

func extractMixedPortOptional(rawYaml string) (int, bool) {
	rawYaml = strings.TrimPrefix(rawYaml, "\uFEFF")
	fallbackPort := 0
	sc := bufio.NewScanner(strings.NewReader(rawYaml))
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if len(line) == 0 || line[0] == ' ' || line[0] == '\t' || line[0] == '#' {
			continue
		}
		if strings.HasPrefix(line, "mixed-port:") {
			val := strings.Trim(strings.TrimSpace(strings.TrimPrefix(line, "mixed-port:")), `"'`)
			if idx := strings.IndexByte(val, '#'); idx >= 0 {
				val = strings.TrimSpace(val[:idx])
			}
			if n, err := strconv.Atoi(val); err == nil && n > 0 && n <= 65535 {
				return n, true
			}
		} else if fallbackPort == 0 && strings.HasPrefix(line, "port:") {
			val := strings.Trim(strings.TrimSpace(strings.TrimPrefix(line, "port:")), `"'`)
			if idx := strings.IndexByte(val, '#'); idx >= 0 {
				val = strings.TrimSpace(val[:idx])
			}
			if n, err := strconv.Atoi(val); err == nil && n > 0 && n <= 65535 {
				fallbackPort = n
			}
		}
	}
	if fallbackPort > 0 {
		return fallbackPort, true
	}
	return 0, false
}

func extractTopLevelScalar(rawYaml, key string) string {
	rawYaml = strings.TrimPrefix(rawYaml, "\uFEFF")
	prefix := key + ":"
	sc := bufio.NewScanner(strings.NewReader(rawYaml))
	for sc.Scan() {
		line := strings.TrimRight(sc.Text(), "\r")
		if len(line) == 0 || line[0] == ' ' || line[0] == '\t' || line[0] == '#' {
			continue
		}
		if strings.HasPrefix(line, prefix) {
			val := strings.TrimSpace(strings.TrimPrefix(line, prefix))
			if idx := strings.IndexByte(val, '#'); idx >= 0 {
				val = strings.TrimSpace(val[:idx])
			}
			return strings.Trim(val, `"'`)
		}
	}
	return ""
}

func AtomicWriteFile(destPath string, data []byte, perm os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(destPath), 0o755); err != nil {
		return err
	}
	tmpPath := fmt.Sprintf("%s.tmp-%d", destPath, time.Now().UnixNano())
	if err := os.WriteFile(tmpPath, data, perm); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

type ActiveRuntimeSnapshot struct {
	entryFile       string
	host            string
	port            int
	secret          string
	cachedMixedPort int
	configExists    bool
	configBytes     []byte
	composeExists   bool
	composeBytes    []byte
	scriptExists    bool
	scriptBytes     []byte
}

func readOptionalFile(path string) (bool, []byte) {
	b, err := os.ReadFile(path)
	if err != nil {
		return false, nil
	}
	return true, b
}

// SnapshotActiveRuntime captures current live Concord config/compose files and manager metadata
// so a failed apply/reload can cleanly roll back without breaking the running proxy.
func (m *Manager) SnapshotActiveRuntime() ActiveRuntimeSnapshot {
	m.mu.RLock()
	snap := ActiveRuntimeSnapshot{
		entryFile:       m.activeEntryFile,
		host:            m.activeHost,
		port:            m.activePort,
		secret:          m.activeSecret,
		cachedMixedPort: m.cachedMixedPort,
	}
	m.mu.RUnlock()

	snap.configExists, snap.configBytes = readOptionalFile(m.ConfigFilePath())
	snap.composeExists, snap.composeBytes = readOptionalFile(m.ComposeFilePath())
	snap.scriptExists, snap.scriptBytes = readOptionalFile(m.OverrideScriptPath())
	return snap
}

func restoreOptionalFile(path string, exists bool, data []byte) error {
	if exists {
		return AtomicWriteFile(path, data, 0o600)
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// RestoreActiveRuntime restores a previously captured runtime snapshot on disk and in memory.
func (m *Manager) RestoreActiveRuntime(snap ActiveRuntimeSnapshot) error {
	var firstErr error
	if err := restoreOptionalFile(m.ConfigFilePath(), snap.configExists, snap.configBytes); err != nil && firstErr == nil {
		firstErr = err
	}
	if err := restoreOptionalFile(m.ComposeFilePath(), snap.composeExists, snap.composeBytes); err != nil && firstErr == nil {
		firstErr = err
	}
	if err := restoreOptionalFile(m.OverrideScriptPath(), snap.scriptExists, snap.scriptBytes); err != nil && firstErr == nil {
		firstErr = err
	}

	m.mu.Lock()
	if snap.entryFile != "" {
		m.activeEntryFile = snap.entryFile
	}
	if snap.host != "" {
		m.activeHost = snap.host
	}
	if snap.port > 0 {
		m.activePort = snap.port
	}
	m.activeSecret = snap.secret
	if snap.cachedMixedPort > 0 {
		m.cachedMixedPort = snap.cachedMixedPort
	}
	m.mu.Unlock()
	return firstErr
}

// WriteActiveDirect writes rawYaml (surgically patching external-controller & secret in <0.3ms!)
// when no profile overrides are active.
func (m *Manager) WriteActiveDirect(rawYaml string) (entryChanged bool, err error) {
	desiredCtrl := m.cfg.ConcordController
	if desiredCtrl == "" {
		desiredCtrl = "127.0.0.1:9090"
	}
	effective := override.PatchControllerFast(rawYaml, desiredCtrl, m.cfg.ConcordSecret)
	if err := AtomicWriteFile(m.ConfigFilePath(), []byte(effective), 0o600); err != nil {
		return false, err
	}

	mixedPort := ExtractMixedPortFast(effective)
	secret := m.cfg.ConcordSecret
	if secret == "" {
		secret = extractTopLevelScalar(effective, "secret")
	}

	m.mu.Lock()
	prevEntry := m.activeEntryFile
	m.activeEntryFile = m.ConfigFilePath()
	m.parseControllerSpecLocked(desiredCtrl)
	m.activeSecret = secret
	m.cachedMixedPort = mixedPort
	m.mu.Unlock()

	return prevEntry != m.ConfigFilePath(), nil
}

// WriteActiveCompose writes a native upstream Concord `compose` recipe pointing directly
// at sourcePath (zero YAML AST re-serialization of large subscriptions, native rquickjs execution!).
func (m *Manager) WriteActiveCompose(sourcePath string, ov *override.ProfileOverride, profileName string, rawHint string) (entryChanged bool, err error) {
	desiredCtrl := m.cfg.ConcordController
	if desiredCtrl == "" {
		desiredCtrl = "127.0.0.1:9090"
	}
	recipeBytes, err := override.BuildComposeRecipe(
		sourcePath,
		ov,
		profileName,
		m.OverrideScriptPath(),
		desiredCtrl,
		m.cfg.ConcordSecret,
	)
	if err != nil {
		return false, err
	}
	if err := AtomicWriteFile(m.ComposeFilePath(), recipeBytes, 0o600); err != nil {
		return false, err
	}

	mixedPort := ExtractMixedPortFast(rawHint)
	if ov != nil && ov.Enable && strings.TrimSpace(ov.YamlOverride) != "" {
		if mp, ok := extractMixedPortOptional(ov.YamlOverride); ok {
			mixedPort = mp
		}
	}
	secret := m.cfg.ConcordSecret
	if secret == "" && ov != nil && ov.Enable && strings.TrimSpace(ov.YamlOverride) != "" {
		secret = extractTopLevelScalar(ov.YamlOverride, "secret")
	}
	if secret == "" {
		secret = extractTopLevelScalar(rawHint, "secret")
	}

	m.mu.Lock()
	prevEntry := m.activeEntryFile
	m.activeEntryFile = m.ComposeFilePath()
	m.parseControllerSpecLocked(desiredCtrl)
	m.activeSecret = secret
	m.cachedMixedPort = mixedPort
	m.mu.Unlock()

	return prevEntry != m.ComposeFilePath(), nil
}

func (m *Manager) EnsureConfigFileExists() {
	m.mu.RLock()
	entry := m.activeEntryFile
	m.mu.RUnlock()
	if entry != "" {
		if _, err := os.Stat(entry); err == nil {
			m.syncRuntimeControllerFromDisk()
			return
		}
	}
	if _, err := os.Stat(m.ConfigFilePath()); err != nil {
		_, _ = m.WriteActiveDirect(DefaultStarterConfig)
	} else {
		m.syncRuntimeControllerFromDisk()
	}
}

func (m *Manager) syncRuntimeControllerFromDisk() {
	raw, err := os.ReadFile(m.ConfigFilePath())
	if err != nil {
		return
	}
	content := string(raw)
	ctrl := extractTopLevelScalar(content, "external-controller")
	sec := extractTopLevelScalar(content, "secret")
	mp := ExtractMixedPortFast(content)

	m.mu.Lock()
	if ctrl != "" {
		m.parseControllerSpecLocked(ctrl)
	}
	if m.cfg.ConcordSecret != "" {
		m.activeSecret = m.cfg.ConcordSecret
	} else if sec != "" {
		m.activeSecret = sec
	}
	if mp > 0 {
		m.cachedMixedPort = mp
	}
	m.mu.Unlock()
}

func (m *Manager) parseControllerSpecLocked(spec string) {
	cleaned := strings.TrimSpace(spec)
	cleaned = strings.TrimPrefix(cleaned, "http://")
	cleaned = strings.TrimPrefix(cleaned, "https://")
	if strings.HasPrefix(cleaned, ":") {
		m.activeHost = "127.0.0.1"
		if p, err := strconv.Atoi(cleaned[1:]); err == nil && p > 0 {
			m.activePort = p
		}
		return
	}
	idx := strings.LastIndexByte(cleaned, ':')
	if idx == -1 {
		return
	}
	rawHost := strings.Trim(cleaned[:idx], "[]")
	if rawHost == "" || rawHost == "0.0.0.0" || rawHost == "::" || rawHost == "*" {
		m.activeHost = "127.0.0.1"
	} else {
		m.activeHost = rawHost
	}
	if p, err := strconv.Atoi(cleaned[idx+1:]); err == nil && p > 0 {
		m.activePort = p
	}
}

// ValidateConfig validates raw YAML or a compose recipe file using `concord -t` (with structured JSON warnings).
func (m *Manager) ValidateConfig(rawYaml string) ValidateResult {
	var loaded any
	if err := yaml.Unmarshal([]byte(rawYaml), &loaded); err != nil {
		return ValidateResult{
			Valid:    false,
			Engine:   "yaml-only",
			Output:   err.Error(),
			Warnings: []string{},
		}
	}
	if _, ok := loaded.(map[string]any); !ok {
		return ValidateResult{
			Valid:    false,
			Engine:   "yaml-only",
			Output:   "Configuration must be a valid YAML mapping object.",
			Warnings: []string{},
		}
	}

	m.mu.RLock()
	binAvail := m.binaryAvailable
	binPath := m.activeBinaryPath
	m.mu.RUnlock()

	if !binAvail {
		return ValidateResult{
			Valid:    true,
			Engine:   "yaml-only",
			Output:   "YAML syntax is valid (Concord binary not present in current environment).",
			Warnings: []string{"Concord binary not detected locally; full core schema check will run inside Docker/Linux."},
		}
	}

	tmpFile := filepath.Join(os.TempDir(), fmt.Sprintf("concord-validate-%d.yaml", time.Now().UnixNano()))
	effective := override.PatchControllerFast(rawYaml, m.cfg.ConcordController, m.cfg.ConcordSecret)
	if err := os.WriteFile(tmpFile, []byte(effective), 0o600); err != nil {
		return ValidateResult{Valid: false, Engine: "concord", Output: err.Error(), Warnings: []string{}}
	}
	defer os.Remove(tmpFile)
	return m.validateFileWithBinary(binPath, tmpFile, false)
}

func (m *Manager) ValidateComposeFile(recipePath string) ValidateResult {
	m.mu.RLock()
	binAvail := m.binaryAvailable
	binPath := m.activeBinaryPath
	m.mu.RUnlock()
	if !binAvail {
		return ValidateResult{
			Valid:    true,
			Engine:   "yaml-only",
			Output:   "Compose recipe generated (Concord binary not present locally).",
			Warnings: []string{},
		}
	}
	return m.validateFileWithBinary(binPath, recipePath, true)
}

func (m *Manager) validateFileWithBinary(binPath, filePath string, isCompose bool) ValidateResult {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	// Concord's `-t` mode accepts `-c <file> [--android] [--document]` and rejects `-d`.
	cmd := exec.CommandContext(ctx, binPath, "-t", "-c", filePath)
	var stdoutBuf, stderrBuf bytes.Buffer
	cmd.Stdout = &stdoutBuf
	cmd.Stderr = &stderrBuf
	err := cmd.Run()

	stdoutStr := strings.TrimSpace(stdoutBuf.String())
	stderrStr := strings.TrimSpace(stderrBuf.String())
	combined := stdoutStr
	if stderrStr != "" {
		if combined != "" {
			combined += "\n" + stderrStr
		} else {
			combined = stderrStr
		}
	}

	// Concord `-t` outputs structured JSON: {"warnings": [{"level","code","path","message"}]} or {"error":"..."}
	var parsed struct {
		Error    string `json:"error"`
		Reason   string `json:"reason"`
		Path     string `json:"path"`
		Warnings []struct {
			Level   string `json:"level"`
			Code    string `json:"code"`
			Path    string `json:"path"`
			Message string `json:"message"`
		} `json:"warnings"`
	}
	parsedOK := false
	candidates := []string{stdoutStr, stderrStr, combined}
	if idx := strings.LastIndexByte(stdoutStr, '\n'); idx >= 0 {
		if last := strings.TrimSpace(stdoutStr[idx+1:]); last != "" {
			candidates = append(candidates, last)
		}
	}
	for _, candidate := range candidates {
		if strings.HasPrefix(candidate, "{") && json.Unmarshal([]byte(candidate), &parsed) == nil {
			parsedOK = true
			break
		}
	}

	warnings := make([]string, 0)
	if parsedOK {
		for _, w := range parsed.Warnings {
			if strings.EqualFold(w.Level, "warning") {
				msg := w.Message
				if w.Path != "" {
					msg = fmt.Sprintf("[%s] %s", w.Path, msg)
				}
				warnings = append(warnings, msg)
				if len(warnings) >= 20 {
					break
				}
			}
		}
		if err != nil {
			errMsg := strings.TrimSpace(parsed.Error)
			if errMsg == "" {
				errMsg = combined
			} else if parsed.Path != "" && !strings.Contains(errMsg, parsed.Path) {
				errMsg = fmt.Sprintf("[%s] %s", parsed.Path, errMsg)
			}
			lowerErr := strings.ToLower(errMsg)
			if isCompose && strings.Contains(lowerErr, "compose") &&
				(strings.Contains(lowerErr, "unknown") || strings.Contains(lowerErr, "unsupported") || strings.Contains(lowerErr, "unrecognized")) {
				errMsg += "（提示：新版 Concord 内核已移除内置 compose 配方支持；规则覆写与 YAML 覆写不受影响，JS 脚本覆写请暂时停用或回退至兼容内核版本）"
			}
			return ValidateResult{Valid: false, Engine: "concord", Output: errMsg, Warnings: warnings}
		}
		outText := "Concord configuration check passed."
		if len(warnings) > 0 {
			outText = fmt.Sprintf("Concord check passed with %d warning(s).", len(warnings))
		}
		return ValidateResult{Valid: true, Engine: "concord", Output: outText, Warnings: warnings}
	}

	if err != nil {
		if combined == "" {
			combined = err.Error()
		}
		return ValidateResult{Valid: false, Engine: "concord", Output: combined, Warnings: []string{}}
	}

	for _, line := range strings.Split(combined, "\n") {
		if strings.Contains(strings.ToLower(line), "warn") {
			warnings = append(warnings, strings.TrimSpace(line))
			if len(warnings) >= 20 {
				break
			}
		}
	}
	if combined == "" {
		combined = "Concord configuration check passed."
	}
	return ValidateResult{Valid: true, Engine: "concord", Output: combined, Warnings: warnings}
}

func (m *Manager) buildConcordArgsAndEnv(entryFile string) ([]string, []string) {
	args := []string{"run", "-d", m.cfg.ConcordHome, "-c", entryFile}

	// Adaptive low-memory protection:
	// - On tight Docker containers (<=512 MiB) or explicit user override: enable upstream --memory-watchdog & --memory-limit
	// - On capable Docker hosts (>512 MiB or unlimited): ZERO artificial limits!
	if m.cfg.MemoryLimitOverride > 0 {
		args = append(args, "--memory-limit", strconv.FormatUint(m.cfg.MemoryLimitOverride, 10))
	} else if m.cfg.MemoryWatchdogEnv == "true" {
		args = append(args, "--memory-watchdog")
	} else if m.cfg.MemoryWatchdogEnv != "false" && m.cfg.Resources.LowMemoryMode {
		// Reserve ~25% (min 32 MiB) for Go control plane + OS; give remainder to Concord watchdog
		eff := m.cfg.Resources.EffectiveMemoryBytes
		reserve := eff / 4
		if reserve < 32<<20 {
			reserve = 32 << 20
		}
		limit := uint64(64 << 20)
		if eff > reserve+limit {
			limit = eff - reserve
		}
		args = append(args, "--memory-watchdog", "--memory-limit", strconv.FormatUint(limit, 10))
	}

	env := os.Environ()
	// Adaptive jemalloc tuning for upstream linux-musl binary:
	// Upstream linux-musl defaults to `narenas:1,dirty_decay_ms:0,muzzy_decay_ms:0,tcache:false` for low RSS.
	// On capable multi-core hosts (>2 CPUs & >1 GiB or unlimited), unlock tcache & multi-arena for full throughput!
	if m.cfg.Resources.HighPerfMode && os.Getenv("_RJEM_MALLOC_CONF") == "" {
		env = append(env, "_RJEM_MALLOC_CONF=tcache:true,dirty_decay_ms:5000,muzzy_decay_ms:5000")
	}

	return args, env
}

func (m *Manager) Start(isAutoRestart bool) CoreStatus {
	if m.IsRunning() {
		return m.GetStatus(false)
	}

	m.mu.Lock()
	if !isAutoRestart {
		m.consecutiveFailures = 0
	}
	avail := m.binaryAvailable
	m.mu.Unlock()

	if !avail {
		m.ReloadBinarySelection()
		m.mu.RLock()
		avail = m.binaryAvailable
		binPath := m.activeBinaryPath
		m.mu.RUnlock()
		if !avail {
			msg := fmt.Sprintf("Concord binary not found at %q.", binPath)
			m.mu.Lock()
			m.lastError = &msg
			m.mu.Unlock()
			return m.GetStatus(false)
		}
	}

	m.EnsureConfigFileExists()

	m.mu.Lock()
	if m.restartTimer != nil {
		m.restartTimer.Stop()
		m.restartTimer = nil
	}
	m.stopping = false
	m.lastError = nil
	m.lastExitCode = nil
	binPath := m.activeBinaryPath
	binSource := m.binarySource
	entryFile := m.activeEntryFile
	m.mu.Unlock()

	args, env := m.buildConcordArgsAndEnv(entryFile)
	startMsg := fmt.Sprintf("[concord-webui] Starting Concord (%s): %s %s", binSource, binPath, strings.Join(args, " "))
	fmt.Println(startMsg)
	m.pushOutput(startMsg, "manager", false)

	cmd := exec.Command(binPath, args...)
	cmd.Env = env

	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		msg := err.Error()
		m.mu.Lock()
		m.lastError = &msg
		m.mu.Unlock()
		return m.GetStatus(false)
	}
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		msg := err.Error()
		m.mu.Lock()
		m.lastError = &msg
		m.mu.Unlock()
		return m.GetStatus(false)
	}

	if err := cmd.Start(); err != nil {
		msg := err.Error()
		m.mu.Lock()
		m.lastError = &msg
		m.mu.Unlock()
		fmt.Fprintf(os.Stderr, "[concord-webui] Concord start error: %s\n", msg)
		m.pushOutput("[error] "+msg, "manager", true)
		return m.GetStatus(false)
	}

	m.mu.Lock()
	m.cmd = cmd
	m.running = true
	m.startedAt = time.Now()
	m.mu.Unlock()

	go m.pipeLines(stdoutPipe, os.Stdout, false)
	go m.pipeLines(stderrPipe, os.Stderr, true)

	go m.waitProcess(cmd)

	m.waitBrieflyForReady(1500 * time.Millisecond)
	m.notifyChange()
	return m.GetStatus(false)
}

func (m *Manager) pipeLines(r io.Reader, out io.Writer, isStderr bool) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 16*1024), 512*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		_, _ = fmt.Fprintln(out, line)
		m.pushOutput(line, "concord", isStderr)
	}
}

func (m *Manager) waitProcess(cmd *exec.Cmd) {
	err := cmd.Wait()
	code := 0
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		} else {
			code = -1
		}
	}

	m.mu.Lock()
	runDur := time.Since(m.startedAt)
	isCurrent := m.cmd == cmd
	if isCurrent {
		m.cmd = nil
		m.running = false
	}
	m.lastExitCode = &code
	stopping := m.stopping
	exitMsg := fmt.Sprintf("[concord-webui] Concord exited (code=%d)", code)
	fmt.Fprintln(os.Stderr, exitMsg)
	m.pushOutputLocked(exitMsg, "manager", true)

	if !stopping && code != 0 {
		errStr := fmt.Sprintf("Concord exited unexpectedly with code %d", code)
		m.lastError = &errStr
		if runDur > 30*time.Second {
			m.consecutiveFailures = 0
		}
		m.consecutiveFailures++
		if m.consecutiveFailures <= 5 {
			delay := time.Duration(m.consecutiveFailures*3) * time.Second
			if delay > 30*time.Second {
				delay = 30 * time.Second
			}
			retryMsg := fmt.Sprintf("[concord-webui] Scheduling auto-restart in %ds (attempt %d/5)...", int(delay.Seconds()), m.consecutiveFailures)
			fmt.Fprintln(os.Stderr, retryMsg)
			m.pushOutputLocked(retryMsg, "manager", true)
			m.restartTimer = time.AfterFunc(delay, func() {
				m.mu.RLock()
				s := m.stopping
				r := m.running
				m.mu.RUnlock()
				if !s && !r {
					m.Start(true)
				}
			})
		}
	}
	m.mu.Unlock()
	m.notifyChange()
}

func (m *Manager) Stop() CoreStatus {
	m.mu.Lock()
	m.stopping = true
	m.consecutiveFailures = 0
	if m.restartTimer != nil {
		m.restartTimer.Stop()
		m.restartTimer = nil
	}
	cmd := m.cmd
	if cmd == nil || cmd.Process == nil {
		m.running = false
		m.mu.Unlock()
		return m.GetStatus(false)
	}
	m.pushOutputLocked("[concord-webui] Stopping Concord process...", "manager", false)
	m.mu.Unlock()

	fmt.Println("[concord-webui] Stopping Concord process...")
	_ = sendGracefulStop(cmd.Process)

	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		if !m.IsRunning() {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if m.IsRunning() {
		_ = cmd.Process.Kill()
		time.Sleep(50 * time.Millisecond)
	}

	m.mu.Lock()
	m.cmd = nil
	m.running = false
	m.mu.Unlock()
	m.notifyChange()
	return m.GetStatus(false)
}

func (m *Manager) Restart() CoreStatus {
	m.Stop()
	return m.Start(false)
}

// ReloadOrRestart triggers zero-downtime hot reload (SIGHUP -> PUT /configs?force=true)
// and transparently falls back to Restart() only if entry path changed or hot reload fails.
func (m *Manager) ReloadOrRestart(forceRestart bool) CoreStatus {
	if !m.IsRunning() {
		if m.cfg.AutoStart {
			return m.Start(false)
		}
		return m.GetStatus(false)
	}
	if forceRestart {
		return m.Restart()
	}

	// 1. Try native POSIX SIGHUP (upstream Concord reloads -c config/compose in-place!)
	m.mu.RLock()
	cmd := m.cmd
	entry := m.activeEntryFile
	m.mu.RUnlock()

	if cmd != nil && cmd.Process != nil {
		if err := sendReloadSignal(cmd.Process); err == nil {
			m.pushOutput("[concord-webui] Sent SIGHUP hot-reload to Concord", "manager", false)
			m.waitBrieflyForReady(800 * time.Millisecond)
			m.notifyChange()
			return m.GetStatus(false)
		}
	}

	// 2. Try Clash REST API PUT /configs?force=true (works on Windows or non-SIGHUP setups)
	if m.putConfigsReload(entry) == nil {
		m.pushOutput("[concord-webui] Hot-reloaded Concord via PUT /configs", "manager", false)
		m.notifyChange()
		return m.GetStatus(false)
	}

	// 3. Safe automatic fallback to full restart
	return m.Restart()
}

// ReloadOrRestartChecked triggers zero-downtime hot reload (or restart when entry changed)
// and verifies the Concord process stays alive afterward so callers can roll back on crash.
func (m *Manager) ReloadOrRestartChecked(forceRestart bool) error {
	wasRunning := m.IsRunning()
	st := m.ReloadOrRestart(forceRestart)
	if !wasRunning && !m.cfg.AutoStart {
		return nil
	}
	if !st.BinaryAvailable {
		return nil
	}
	if !st.Running {
		if st.LastError != nil && *st.LastError != "" {
			return fmt.Errorf("Concord 重载后未就绪: %s", *st.LastError)
		}
		return fmt.Errorf("Concord 重载后意外退出")
	}
	return nil
}

func (m *Manager) putConfigsReload(configPath string) error {
	body, _ := json.Marshal(map[string]string{"path": configPath})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, m.GetUpstreamBaseURL()+"/configs?force=true", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if sec := m.GetUpstreamSecret(); sec != "" {
		req.Header.Set("Authorization", "Bearer "+sec)
	}
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return nil
	}
	return fmt.Errorf("PUT /configs returned HTTP %d", resp.StatusCode)
}

func (m *Manager) waitBrieflyForReady(maxDur time.Duration) {
	deadline := time.Now().Add(maxDur)
	backoff := 10 * time.Millisecond
	for time.Now().Before(deadline) && m.IsRunning() {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.GetUpstreamBaseURL()+"/version", nil)
		if err == nil {
			if sec := m.GetUpstreamSecret(); sec != "" {
				req.Header.Set("Authorization", "Bearer "+sec)
			}
			resp, err := m.httpClient.Do(req)
			if err == nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				resp.Body.Close()
				cancel()
				if resp.StatusCode == http.StatusOK {
					return
				}
			} else {
				cancel()
			}
		} else {
			cancel()
		}
		time.Sleep(backoff)
		if backoff < 100*time.Millisecond {
			backoff *= 2
		}
	}
}

func (m *Manager) pushOutput(line, source string, isStderr bool) {
	m.mu.Lock()
	m.pushOutputLocked(line, source, isStderr)
	m.mu.Unlock()
}

func (m *Manager) pushOutputLocked(line, source string, isStderr bool) {
	now := time.Now()
	ts := now.Format("15:04:05")
	m.recentOutput = append(m.recentOutput, fmt.Sprintf("[%s] %s", ts, line))
	if len(m.recentOutput) > 120 {
		m.recentOutput = m.recentOutput[len(m.recentOutput)-120:]
	}

	lvl, payload := parseLogLine(line, source, isStderr)
	m.recentLogs = append(m.recentLogs, BufferedCoreLog{
		ID:      m.nextLogID,
		Time:    now.UTC().Format(time.RFC3339),
		Type:    lvl,
		Payload: payload,
		Source:  source,
	})
	m.nextLogID++
	if len(m.recentLogs) > 300 {
		m.recentLogs = m.recentLogs[len(m.recentLogs)-300:]
	}
}

func parseLogLine(line, source string, isStderr bool) (string, string) {
	trimmed := strings.TrimSpace(line)
	if match := levelPrefixRe.FindStringSubmatch(trimmed); len(match) == 3 {
		raw := strings.ToLower(match[1])
		lvl := "info"
		switch raw {
		case "warn", "warning":
			lvl = "warning"
		case "debug", "error", "info":
			lvl = raw
		}
		payload := match[2]
		if payload == "" {
			payload = trimmed
		}
		return lvl, payload
	}
	if source == "manager" {
		lower := strings.ToLower(trimmed)
		if strings.Contains(lower, "error") || strings.Contains(lower, "failed") {
			return "error", trimmed
		}
		if strings.Contains(lower, "exited") || strings.Contains(lower, "auto-restart") {
			return "warning", trimmed
		}
		return "info", trimmed
	}
	if isStderr {
		return "warning", trimmed
	}
	return "info", trimmed
}
