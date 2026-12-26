package updater

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/netutil"
)

const (
	appUpstreamReleasesAPI       = "https://api.github.com/repos/frankie1024/Concord-WebUI/releases?per_page=10"
	appUpstreamDownloadURLPrefix = "https://github.com/frankie1024/Concord-WebUI/releases/download/"
	maxExtractedAppBytes         = 128 << 20
	maxExtractedAppFiles         = 2000

	envManagedBoot    = "CONCORD_WEBUI_MANAGED_BOOT"
	envBundledVersion = "CONCORD_WEBUI_BUNDLED_VERSION"
	envBundledBin     = "CONCORD_WEBUI_BUNDLED_BIN"
	envBundledWebDir  = "CONCORD_WEBUI_BUNDLED_WEB_DIR"
)

type AppReleaseMeta struct {
	Tag                     string `json:"tag"`
	Name                    string `json:"name,omitempty"`
	PublishedAt             string `json:"publishedAt,omitempty"`
	HTMLURL                 string `json:"htmlUrl,omitempty"`
	AssetName               string `json:"assetName,omitempty"`
	SHA256                  string `json:"sha256,omitempty"`
	InstalledAt             string `json:"installedAt,omitempty"`
	Pinned                  bool   `json:"pinned,omitempty"`
	BundledVersionAtInstall string `json:"bundledVersionAtInstall,omitempty"`
}

type AppReleaseInfo struct {
	Tag           string  `json:"tag"`
	Name          string  `json:"name"`
	PublishedAt   string  `json:"publishedAt"`
	HTMLURL       string  `json:"htmlUrl"`
	Body          string  `json:"body"`
	Prerelease    bool    `json:"prerelease"`
	AssetName     *string `json:"assetName"`
	AssetSize     *int64  `json:"assetSize"`
	DownloadURL   *string `json:"downloadUrl"`
	AssetDigest   *string `json:"assetDigest"`
	SHA256SumsURL *string `json:"sha256SumsUrl"`
}

type AppUpdateState struct {
	Phase              string           `json:"phase"`
	Progress           int              `json:"progress"`
	DownloadedBytes    int64            `json:"downloadedBytes"`
	TotalBytes         int64            `json:"totalBytes"`
	Message            string           `json:"message"`
	Error              *string          `json:"error"`
	TargetTag          *string          `json:"targetTag"`
	StartedAt          *string          `json:"startedAt"`
	FinishedAt         *string          `json:"finishedAt"`
	CurrentVersion     string           `json:"currentVersion"`
	CurrentReleaseTag  string           `json:"currentReleaseTag"`
	CurrentPublishedAt *string          `json:"currentPublishedAt"`
	AppSource          string           `json:"appSource"`
	BundledVersion     string           `json:"bundledVersion"`
	HasBackup          bool             `json:"hasBackup"`
	BackupReleaseTag   *string          `json:"backupReleaseTag"`
	LatestRelease      *AppReleaseInfo  `json:"latestRelease"`
	AvailableReleases  []AppReleaseInfo `json:"availableReleases"`
	UpdateAvailable    bool             `json:"updateAvailable"`
	LastCheckedAt      *string          `json:"lastCheckedAt"`
	Supported          bool             `json:"supported"`
	Disabled           bool             `json:"disabled"`
	TargetAssetName    *string          `json:"targetAssetName"`
}

// AppPlatformAssetName returns the expected release bundle filename for the current OS/arch.
func AppPlatformAssetName() string {
	switch runtime.GOOS {
	case "linux":
		if runtime.GOARCH == "amd64" || runtime.GOARCH == "arm64" {
			return fmt.Sprintf("concord-webui-linux-%s.tar.gz", runtime.GOARCH)
		}
	case "darwin":
		if runtime.GOARCH == "amd64" || runtime.GOARCH == "arm64" {
			return fmt.Sprintf("concord-webui-darwin-%s.tar.gz", runtime.GOARCH)
		}
	}
	return ""
}

func normalizeVersionTag(v string) string {
	s := strings.TrimSpace(v)
	if s == "" {
		return ""
	}
	if strings.HasPrefix(s, "v") || strings.HasPrefix(s, "V") {
		return "v" + s[1:]
	}
	return "v" + s
}

// CompareAppVersions compares two semantic version strings (e.g. "0.1.5" vs "v0.1.6").
// Returns 1 if a > b, -1 if a < b, 0 if equal or unparseable.
func CompareAppVersions(a, b string) int {
	av, ab, ok1 := parseVersionTuple(a)
	bv, bb, ok2 := parseVersionTuple(b)
	if !ok1 || !ok2 {
		return 0
	}
	for i := 0; i < 3; i++ {
		if av[i] != bv[i] {
			if av[i] > bv[i] {
				return 1
			}
			return -1
		}
	}
	if ab != bb {
		if ab > bb {
			return 1
		}
		return -1
	}
	return 0
}

func IsNewerAppRelease(currentTag string, currentMeta *AppReleaseMeta, cand AppReleaseInfo) bool {
	if cand.Tag == "" {
		return false
	}
	cmp := CompareAppVersions(cand.Tag, currentTag)
	if cmp > 0 {
		return true
	}
	if cmp < 0 {
		return false
	}
	if currentMeta != nil && currentMeta.SHA256 != "" && cand.AssetDigest != nil && strings.HasPrefix(*cand.AssetDigest, "sha256:") {
		remoteSha := strings.ToLower(strings.TrimPrefix(*cand.AssetDigest, "sha256:"))
		if remoteSha != "" && remoteSha != strings.ToLower(currentMeta.SHA256) {
			return true
		}
	}
	return false
}

func appManagedRoot(dataDir string) string {
	return filepath.Join(dataDir, "webui")
}

func appCurrentDir(dataDir string) string {
	return filepath.Join(appManagedRoot(dataDir), "current")
}

func appBackupDir(dataDir string) string {
	return filepath.Join(appManagedRoot(dataDir), "backup")
}

func readAppReleaseMeta(dir string) *AppReleaseMeta {
	raw, err := os.ReadFile(filepath.Join(dir, "release.json"))
	if err != nil {
		return nil
	}
	var meta AppReleaseMeta
	if err := json.Unmarshal(raw, &meta); err != nil || strings.TrimSpace(meta.Tag) == "" {
		return nil
	}
	return &meta
}

func isValidAppBundleDir(dir string) bool {
	binInfo, err := os.Stat(filepath.Join(dir, "concord-webui"))
	if err != nil || binInfo.IsDir() {
		return false
	}
	idxInfo, err := os.Stat(filepath.Join(dir, "web", "index.html"))
	if err != nil || idxInfo.IsDir() {
		return false
	}
	return true
}

func upsertEnv(env []string, key, value string) []string {
	prefix := key + "="
	out := make([]string, 0, len(env)+1)
	replaced := false
	for _, kv := range env {
		if strings.HasPrefix(kv, prefix) {
			if value != "" && !replaced {
				out = append(out, prefix+value)
				replaced = true
			}
			continue
		}
		out = append(out, kv)
	}
	if value != "" && !replaced {
		out = append(out, prefix+value)
	}
	return out
}

// MaybeExecManagedApp checks if a valid hot-updated Concord-WebUI bundle exists under
// <DATA_DIR>/webui/current and seamlessly replaces the current process via execve on Unix.
// If the container image itself has been upgraded to a newer (or equal) bundled version,
// the newer image version automatically takes precedence.
func MaybeExecManagedApp(cfg config.AppConfig) {
	if !selfExecSupported || cfg.DisableAppUpdater {
		return
	}
	if os.Getenv(envManagedBoot) == "1" {
		return
	}
	curDir := appCurrentDir(cfg.DataDir)
	if !isValidAppBundleDir(curDir) {
		return
	}
	meta := readAppReleaseMeta(curDir)
	if meta == nil {
		return
	}

	bundledVer := normalizeVersionTag(config.AppVersion)
	// If the user pulled a newer Docker image since this managed update was installed,
	// prefer the newer bundled image unless the managed bundle is still strictly newer.
	if meta.BundledVersionAtInstall != "" && CompareAppVersions(bundledVer, meta.BundledVersionAtInstall) > 0 {
		if CompareAppVersions(meta.Tag, bundledVer) <= 0 {
			fmt.Printf("[concord-webui] Image upgraded to %s (supersedes managed %s); using bundled image version\n", bundledVer, meta.Tag)
			return
		}
	} else if !meta.Pinned && CompareAppVersions(meta.Tag, bundledVer) <= 0 {
		// Non-pinned managed bundle is older than or equal to the bundled binary.
		return
	}

	selfBin, err := os.Executable()
	if err != nil || selfBin == "" {
		selfBin = "/usr/local/bin/concord-webui"
	}
	managedBin := filepath.Join(curDir, "concord-webui")
	managedWebDir := filepath.Join(curDir, "web")
	_ = makeExecutable(managedBin)

	env := os.Environ()
	env = upsertEnv(env, envManagedBoot, "1")
	env = upsertEnv(env, envBundledVersion, config.AppVersion)
	env = upsertEnv(env, envBundledBin, selfBin)
	env = upsertEnv(env, envBundledWebDir, cfg.WebDistDir)
	env = upsertEnv(env, "WEB_DIST_DIR", managedWebDir)

	fmt.Printf("[concord-webui] Booting hot-updated WebUI %s from %s\n", meta.Tag, curDir)
	if err := execProcess(managedBin, os.Args, env); err != nil {
		fmt.Fprintf(os.Stderr, "[concord-webui] Failed to exec managed WebUI %s (%v); falling back to bundled %s\n", meta.Tag, err, bundledVer)
	}
}

type AppUpdater struct {
	cfg             config.AppConfig
	concord         *concord.Manager
	targetAssetName string
	bundledBin      string
	bundledVersion  string
	bundledWebDir   string
	runningManaged  bool

	mu                sync.RWMutex
	opts              Options
	phase             string
	progress          int
	downloadedBytes   int64
	totalBytes        int64
	message           string
	errMsg            *string
	targetTag         *string
	startedAt         *string
	finishedAt        *string
	latestRelease     *AppReleaseInfo
	availableReleases []AppReleaseInfo
	lastCheckedAt     *string
	busy              bool
	onUpdateSuccess   func()
	onStateChange     func(AppUpdateState)
	restartHandler    func(targetBin string, nextEnv []string) error
	lastBroadcast     time.Time
}

func NewAppUpdater(cfg config.AppConfig, cm *concord.Manager) *AppUpdater {
	runningManaged := os.Getenv(envManagedBoot) == "1"
	bundledVer := strings.TrimSpace(os.Getenv(envBundledVersion))
	if bundledVer == "" {
		bundledVer = config.AppVersion
	}
	bundledBin := strings.TrimSpace(os.Getenv(envBundledBin))
	if bundledBin == "" {
		if exe, err := os.Executable(); err == nil && exe != "" {
			bundledBin = exe
		} else {
			bundledBin = "/usr/local/bin/concord-webui"
		}
	}
	bundledWebDir := strings.TrimSpace(os.Getenv(envBundledWebDir))
	if bundledWebDir == "" {
		bundledWebDir = cfg.WebDistDir
	}

	return &AppUpdater{
		cfg:               cfg,
		concord:           cm,
		targetAssetName:   AppPlatformAssetName(),
		bundledBin:        bundledBin,
		bundledVersion:    normalizeVersionTag(bundledVer),
		bundledWebDir:     bundledWebDir,
		runningManaged:    runningManaged,
		opts:              Options{UseProxy: true},
		phase:             "idle",
		availableReleases: []AppReleaseInfo{},
	}
}

func (u *AppUpdater) SetOptions(opts Options) {
	u.mu.Lock()
	u.opts.UseProxy = opts.UseProxy
	u.opts.GithubProxyURL = strings.TrimSpace(opts.GithubProxyURL)
	u.mu.Unlock()
}

func (u *AppUpdater) SetOnUpdateSuccess(fn func()) {
	u.mu.Lock()
	u.onUpdateSuccess = fn
	u.mu.Unlock()
}

func (u *AppUpdater) SetOnStateChange(fn func(AppUpdateState)) {
	u.mu.Lock()
	u.onStateChange = fn
	u.mu.Unlock()
}

func (u *AppUpdater) SetRestartHandler(fn func(targetBin string, nextEnv []string) error) {
	u.mu.Lock()
	u.restartHandler = fn
	u.mu.Unlock()
}

func (u *AppUpdater) IsBusy() bool {
	u.mu.RLock()
	defer u.mu.RUnlock()
	return u.busy
}

func (u *AppUpdater) emitState(force bool) {
	u.mu.Lock()
	fn := u.onStateChange
	if fn == nil {
		u.mu.Unlock()
		return
	}
	if !force && time.Since(u.lastBroadcast) < 250*time.Millisecond {
		u.mu.Unlock()
		return
	}
	u.lastBroadcast = time.Now()
	u.mu.Unlock()
	st := u.GetState()
	go fn(st)
}

func (u *AppUpdater) currentMetaAndTag() (string, *AppReleaseMeta) {
	curTag := normalizeVersionTag(config.AppVersion)
	if u.runningManaged {
		if meta := readAppReleaseMeta(appCurrentDir(u.cfg.DataDir)); meta != nil {
			return normalizeVersionTag(meta.Tag), meta
		}
	}
	return curTag, nil
}

// GetSummary returns lightweight fields for /api/system/status without copying release arrays.
func (u *AppUpdater) GetSummary() (updateAvail bool, latestTag *string, phase string) {
	u.mu.RLock()
	latest := u.latestRelease
	phase = u.phase
	u.mu.RUnlock()

	if latest != nil {
		t := latest.Tag
		latestTag = &t
		curTag, curMeta := u.currentMetaAndTag()
		updateAvail = IsNewerAppRelease(curTag, curMeta, *latest)
	}
	return updateAvail, latestTag, phase
}

func (u *AppUpdater) GetState() AppUpdateState {
	curTag, curMeta := u.currentMetaAndTag()
	backupDir := appBackupDir(u.cfg.DataDir)
	hasBackup := isValidAppBundleDir(backupDir)
	var backupTag *string
	if hasBackup {
		if bm := readAppReleaseMeta(backupDir); bm != nil && bm.Tag != "" {
			t := bm.Tag
			backupTag = &t
		}
	}

	var curPubAt *string
	if curMeta != nil && curMeta.PublishedAt != "" {
		p := curMeta.PublishedAt
		curPubAt = &p
	}

	appSource := "bundled"
	if u.runningManaged {
		appSource = "managed"
	}

	u.mu.RLock()
	defer u.mu.RUnlock()

	avail := false
	if u.latestRelease != nil {
		avail = IsNewerAppRelease(curTag, curMeta, *u.latestRelease)
	}

	var assetPtr *string
	if u.targetAssetName != "" {
		a := u.targetAssetName
		assetPtr = &a
	}

	rels := make([]AppReleaseInfo, len(u.availableReleases))
	copy(rels, u.availableReleases)

	var latestCopy *AppReleaseInfo
	if u.latestRelease != nil {
		cp := *u.latestRelease
		latestCopy = &cp
	}

	return AppUpdateState{
		Phase:              u.phase,
		Progress:           u.progress,
		DownloadedBytes:    u.downloadedBytes,
		TotalBytes:         u.totalBytes,
		Message:            u.message,
		Error:              u.errMsg,
		TargetTag:          u.targetTag,
		StartedAt:          u.startedAt,
		FinishedAt:         u.finishedAt,
		CurrentVersion:     normalizeVersionTag(config.AppVersion),
		CurrentReleaseTag:  curTag,
		CurrentPublishedAt: curPubAt,
		AppSource:          appSource,
		BundledVersion:     u.bundledVersion,
		HasBackup:          hasBackup,
		BackupReleaseTag:   backupTag,
		LatestRelease:      latestCopy,
		AvailableReleases:  rels,
		UpdateAvailable:    avail,
		LastCheckedAt:      u.lastCheckedAt,
		Supported:          selfExecSupported && u.targetAssetName != "",
		Disabled:           u.cfg.DisableAppUpdater,
		TargetAssetName:    assetPtr,
	}
}

func (u *AppUpdater) getProxyPort() int {
	u.mu.RLock()
	useProxy := u.opts.UseProxy
	u.mu.RUnlock()
	if !useProxy || u.concord == nil || !u.concord.IsRunning() {
		return 0
	}
	return u.concord.GetMixedPort()
}

func (u *AppUpdater) httpClientFor(proxyPort int, timeout time.Duration) *http.Client {
	tr := &http.Transport{
		ForceAttemptHTTP2: true,
	}
	if proxyPort > 0 {
		pURL, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", proxyPort))
		tr.Proxy = http.ProxyURL(pURL)
	}
	return &http.Client{
		Transport:     tr,
		Timeout:       timeout,
		CheckRedirect: netutil.SafeCheckRedirect(false),
	}
}

func (u *AppUpdater) fetchBytesSmart(ctx context.Context, targetURL string, headers map[string]string, timeout time.Duration) ([]byte, error) {
	doFetch := func(proxyPort int) ([]byte, error) {
		client := u.httpClientFor(proxyPort, timeout)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			return nil, err
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 400 {
			preview, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(preview)))
		}
		return io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	}

	if port := u.getProxyPort(); port > 0 {
		if data, err := doFetch(port); err == nil {
			return data, nil
		}
	}
	return doFetch(0)
}

func (u *AppUpdater) mapRelease(rel ghRelease) AppReleaseInfo {
	wantAsset := u.targetAssetName
	var matched *ghAsset
	var shaAsset *ghAsset

	for i := range rel.Assets {
		a := &rel.Assets[i]
		if a.State != "" && a.State != "uploaded" {
			continue
		}
		if a.Name == "SHA256SUMS" {
			shaAsset = a
		}
		if wantAsset != "" && a.Name == wantAsset {
			matched = a
		}
	}

	name := rel.Name
	if name == "" {
		name = rel.TagName
	}
	htmlURL := rel.HTMLURL
	if htmlURL == "" {
		htmlURL = "https://github.com/frankie1024/Concord-WebUI/releases/tag/" + url.PathEscape(rel.TagName)
	}

	info := AppReleaseInfo{
		Tag:         rel.TagName,
		Name:        name,
		PublishedAt: rel.PublishedAt,
		HTMLURL:     htmlURL,
		Body:        strings.TrimSpace(rel.Body),
		Prerelease:  rel.Prerelease,
	}
	if matched != nil {
		n := matched.Name
		sz := matched.Size
		dl := matched.BrowserDownloadURL
		info.AssetName = &n
		info.AssetSize = &sz
		info.DownloadURL = &dl
		if matched.Digest != "" {
			d := matched.Digest
			info.AssetDigest = &d
		}
	}
	if shaAsset != nil {
		s := shaAsset.BrowserDownloadURL
		info.SHA256SumsURL = &s
	}
	return info
}

func (u *AppUpdater) CheckForUpdates(ctx context.Context) (AppUpdateState, error) {
	if u.IsBusy() {
		return u.GetState(), nil
	}

	u.mu.Lock()
	if u.phase != "downloading" && u.phase != "installing" && u.phase != "restarting" {
		u.phase = "checking"
		u.message = "正在检查 frankie1024/Concord-WebUI 最新版本..."
		u.errMsg = nil
	}
	u.mu.Unlock()
	u.emitState(true)

	headers := map[string]string{
		"User-Agent":           userAgent,
		"Accept":               "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
	}
	if tok := os.Getenv("GITHUB_TOKEN"); tok != "" {
		headers["Authorization"] = "Bearer " + tok
	}

	raw, err := u.fetchBytesSmart(ctx, appUpstreamReleasesAPI, headers, 15*time.Second)
	if err != nil {
		msg := "检查 WebUI 更新失败：" + err.Error()
		u.mu.Lock()
		if !u.busy {
			u.phase = "error"
			u.errMsg = &msg
			u.message = msg
		}
		u.mu.Unlock()
		u.emitState(true)
		return u.GetState(), err
	}

	var parsed []ghRelease
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return u.GetState(), fmt.Errorf("Unexpected GitHub releases API response: %w", err)
	}

	mapped := make([]AppReleaseInfo, 0, len(parsed))
	for _, r := range parsed {
		if r.Draft || r.TagName == "" {
			continue
		}
		mapped = append(mapped, u.mapRelease(r))
	}

	var latest *AppReleaseInfo
	for i := range mapped {
		if !mapped[i].Prerelease {
			cp := mapped[i]
			latest = &cp
			break
		}
	}
	if latest == nil && len(mapped) > 0 {
		cp := mapped[0]
		latest = &cp
	}

	nowStr := time.Now().UTC().Format(time.RFC3339)
	u.mu.Lock()
	u.availableReleases = mapped
	u.latestRelease = latest
	u.lastCheckedAt = &nowStr
	if !u.busy {
		u.phase = "idle"
		if latest != nil {
			u.message = "最新项目版本：" + latest.Tag
		} else {
			u.message = "未找到项目发布版本"
		}
		u.errMsg = nil
	}
	u.mu.Unlock()
	u.emitState(true)

	return u.GetState(), nil
}

func (u *AppUpdater) StartUpdateAsync(requestedTag string) (AppUpdateState, error) {
	if u.cfg.DisableAppUpdater {
		return u.GetState(), errors.New("WebUI 在线更新已被环境变量 DISABLE_APP_UPDATER 禁用")
	}
	if !selfExecSupported || u.targetAssetName == "" {
		return u.GetState(), fmt.Errorf("当前运行平台 (%s/%s) 暂不支持面板原地热更新，请通过 Docker 镜像或 Release 手动升级", runtime.GOOS, runtime.GOARCH)
	}
	u.mu.Lock()
	if u.busy {
		u.mu.Unlock()
		return u.GetState(), errors.New("WebUI 正在更新，请等待完成")
	}
	u.busy = true
	u.phase = "checking"
	u.progress = 0
	u.downloadedBytes = 0
	u.totalBytes = 0
	u.errMsg = nil
	tag := strings.TrimSpace(requestedTag)
	if tag != "" {
		u.targetTag = &tag
	} else {
		u.targetTag = nil
	}
	nowStr := time.Now().UTC().Format(time.RFC3339)
	u.startedAt = &nowStr
	u.finishedAt = nil
	u.message = "正在准备更新 Concord WebUI..."
	u.mu.Unlock()
	u.emitState(true)

	go u.executeUpdate(tag)
	return u.GetState(), nil
}

func (u *AppUpdater) buildManagedEnv(webDir string) []string {
	env := os.Environ()
	env = upsertEnv(env, envManagedBoot, "1")
	env = upsertEnv(env, envBundledVersion, strings.TrimPrefix(u.bundledVersion, "v"))
	env = upsertEnv(env, envBundledBin, u.bundledBin)
	env = upsertEnv(env, envBundledWebDir, u.bundledWebDir)
	env = upsertEnv(env, "WEB_DIST_DIR", webDir)
	return env
}

func (u *AppUpdater) buildBundledEnv() []string {
	env := os.Environ()
	env = upsertEnv(env, envManagedBoot, "")
	env = upsertEnv(env, envBundledVersion, "")
	env = upsertEnv(env, envBundledBin, "")
	env = upsertEnv(env, envBundledWebDir, "")
	env = upsertEnv(env, "WEB_DIST_DIR", u.bundledWebDir)
	return env
}

func (u *AppUpdater) executeUpdate(requestedTag string) {
	defer func() {
		u.mu.Lock()
		u.busy = false
		u.mu.Unlock()
		u.emitState(true)
	}()

	rootDir := appManagedRoot(u.cfg.DataDir)
	if err := os.MkdirAll(rootDir, 0o755); err != nil {
		u.setError(fmt.Errorf("无法创建更新目录 %s: %w", rootDir, err))
		return
	}

	ts := time.Now().UnixNano()
	tempArchive := filepath.Join(rootDir, fmt.Sprintf(".app-download-%d.tar.gz", ts))
	stagingDir := filepath.Join(rootDir, fmt.Sprintf(".app-staging-%d", ts))
	defer os.Remove(tempArchive)
	defer os.RemoveAll(stagingDir)

	// 1. Resolve target release
	u.mu.RLock()
	needFetch := len(u.availableReleases) == 0 || u.latestRelease == nil
	if !needFetch && requestedTag != "" {
		found := false
		for _, r := range u.availableReleases {
			if r.Tag == requestedTag {
				found = true
				break
			}
		}
		needFetch = !found
	}
	u.mu.RUnlock()

	if needFetch {
		headers := map[string]string{
			"User-Agent":           userAgent,
			"Accept":               "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
		}
		if tok := os.Getenv("GITHUB_TOKEN"); tok != "" {
			headers["Authorization"] = "Bearer " + tok
		}
		raw, err := u.fetchBytesSmart(context.Background(), appUpstreamReleasesAPI, headers, 15*time.Second)
		if err != nil {
			u.setError(err)
			return
		}
		var parsed []ghRelease
		if err := json.Unmarshal(raw, &parsed); err != nil {
			u.setError(err)
			return
		}
		mapped := make([]AppReleaseInfo, 0, len(parsed))
		for _, r := range parsed {
			if !r.Draft && r.TagName != "" {
				mapped = append(mapped, u.mapRelease(r))
			}
		}
		var latest *AppReleaseInfo
		for i := range mapped {
			if !mapped[i].Prerelease {
				cp := mapped[i]
				latest = &cp
				break
			}
		}
		if latest == nil && len(mapped) > 0 {
			cp := mapped[0]
			latest = &cp
		}
		nowStr := time.Now().UTC().Format(time.RFC3339)
		u.mu.Lock()
		u.availableReleases = mapped
		u.latestRelease = latest
		u.lastCheckedAt = &nowStr
		u.mu.Unlock()
	}

	var target *AppReleaseInfo
	u.mu.RLock()
	if requestedTag != "" {
		for i := range u.availableReleases {
			if u.availableReleases[i].Tag == requestedTag {
				cp := u.availableReleases[i]
				target = &cp
				break
			}
		}
	} else if u.latestRelease != nil {
		cp := *u.latestRelease
		target = &cp
	}
	u.mu.RUnlock()

	if target == nil {
		u.setError(errors.New("未找到对应的 Concord WebUI 发布版本"))
		return
	}
	if target.DownloadURL == nil || target.AssetName == nil {
		u.setError(fmt.Errorf("版本 %s 未附带 %s 在线更新包，请通过 Docker 镜像（docker compose pull && docker compose up -d）更新", target.Tag, u.targetAssetName))
		return
	}

	assetName := *target.AssetName
	downloadURL := *target.DownloadURL
	if !strings.HasPrefix(downloadURL, appUpstreamDownloadURLPrefix) {
		u.setError(errors.New("拒绝从非官方 frankie1024/Concord-WebUI 发布地址下载更新包"))
		return
	}

	var expectedSize int64
	if target.AssetSize != nil {
		expectedSize = *target.AssetSize
	}

	tagCopy := target.Tag
	u.mu.Lock()
	u.targetTag = &tagCopy
	u.totalBytes = expectedSize
	u.phase = "downloading"
	u.message = "正在下载 " + assetName + "..."
	u.mu.Unlock()
	u.emitState(true)

	// Security: ALWAYS obtain expected SHA-256 from official GitHub (API digest or official
	// SHA256SUMS via proxy/direct) — NEVER trust a third-party download mirror for checksums.
	expectedShaCh := make(chan string, 1)
	if target.AssetDigest != nil && strings.HasPrefix(*target.AssetDigest, "sha256:") {
		expectedShaCh <- strings.ToLower(strings.TrimPrefix(*target.AssetDigest, "sha256:"))
	} else if target.SHA256SumsURL != nil && strings.HasPrefix(*target.SHA256SumsURL, appUpstreamDownloadURLPrefix) {
		go func(sumsURL string) {
			data, err := u.fetchBytesSmart(context.Background(), sumsURL, map[string]string{"User-Agent": userAgent}, 15*time.Second)
			if err != nil {
				expectedShaCh <- ""
				return
			}
			for _, line := range strings.Split(string(data), "\n") {
				m := shaLineRe.FindStringSubmatch(strings.TrimSpace(line))
				if len(m) == 3 && strings.TrimSpace(m[2]) == assetName {
					expectedShaCh <- strings.ToLower(m[1])
					return
				}
			}
			expectedShaCh <- ""
		}(*target.SHA256SumsURL)
	} else {
		expectedShaCh <- ""
	}

	// 2. Download archive with streaming SHA-256
	actualSha, dlBytes, err := u.downloadFileSmart(context.Background(), downloadURL, tempArchive, expectedSize)
	if err != nil {
		u.setError(err)
		return
	}

	u.mu.Lock()
	u.downloadedBytes = dlBytes
	u.progress = 100
	u.phase = "verifying"
	u.message = "正在校验 SHA-256 完整性..."
	u.mu.Unlock()
	u.emitState(true)

	expectedSha := <-expectedShaCh
	if expectedSha == "" {
		u.setError(errors.New("未能从官方 GitHub 获取 SHA-256 校验和，为防止更新包被篡改已中止安装（请检查 GitHub 连通性）"))
		return
	}
	if !strings.EqualFold(actualSha, expectedSha) {
		u.setError(fmt.Errorf("SHA-256 校验失败（期望 %s...，实际 %s...）", safePrefix(expectedSha, 12), safePrefix(actualSha, 12)))
		return
	}

	// 3. Extract and verify bundle
	u.mu.Lock()
	u.phase = "testing"
	u.message = "正在解压并验证新版本 WebUI..."
	u.mu.Unlock()
	u.emitState(true)

	if err := extractAppBundleFromTarGz(tempArchive, stagingDir); err != nil {
		u.setError(fmt.Errorf("解压 WebUI 更新包失败: %w", err))
		return
	}
	_ = os.Remove(tempArchive)

	stagedBin := filepath.Join(stagingDir, "concord-webui")
	_ = makeExecutable(stagedBin)

	ctxVer, cancelVer := context.WithTimeout(context.Background(), 8*time.Second)
	verOut, verErr := exec.CommandContext(ctxVer, stagedBin, "--version").CombinedOutput()
	cancelVer()
	if verErr != nil {
		u.setError(fmt.Errorf("新下载的 WebUI 可执行文件无法运行：%w", verErr))
		return
	}
	detectedVer := strings.TrimSpace(strings.Split(strings.TrimSpace(string(verOut)), "\n")[0])

	nextMeta := AppReleaseMeta{
		Tag:                     target.Tag,
		Name:                    target.Name,
		PublishedAt:             target.PublishedAt,
		HTMLURL:                 target.HTMLURL,
		AssetName:               assetName,
		SHA256:                  actualSha,
		InstalledAt:             time.Now().UTC().Format(time.RFC3339),
		Pinned:                  requestedTag != "",
		BundledVersionAtInstall: u.bundledVersion,
	}
	metaBytes, _ := json.MarshalIndent(nextMeta, "", "  ")
	if err := concord.AtomicWriteFile(filepath.Join(stagingDir, "release.json"), metaBytes, 0o644); err != nil {
		u.setError(fmt.Errorf("写入版本元数据失败: %w", err))
		return
	}

	// 4. Atomic directory swap with backup
	u.mu.Lock()
	u.phase = "installing"
	u.message = "正在备份旧版本并切换 WebUI 文件..."
	u.mu.Unlock()
	u.emitState(true)

	curDir := appCurrentDir(u.cfg.DataDir)
	bakDir := appBackupDir(u.cfg.DataDir)
	oldBakDir := filepath.Join(rootDir, fmt.Sprintf(".app-old-backup-%d", ts))

	hadCurrent := isValidAppBundleDir(curDir)
	if hadCurrent {
		if _, err := os.Stat(bakDir); err == nil {
			_ = os.Rename(bakDir, oldBakDir)
		}
		if err := os.Rename(curDir, bakDir); err != nil {
			if _, statErr := os.Stat(oldBakDir); statErr == nil {
				_ = os.Rename(oldBakDir, bakDir)
			}
			u.setError(fmt.Errorf("备份当前热更新版本失败: %w", err))
			return
		}
	} else {
		_ = os.RemoveAll(curDir)
	}

	if err := os.Rename(stagingDir, curDir); err != nil {
		// Restore previous current directory if swap failed
		if hadCurrent {
			_ = os.Rename(bakDir, curDir)
		}
		if _, statErr := os.Stat(oldBakDir); statErr == nil {
			_ = os.Rename(oldBakDir, bakDir)
		}
		u.setError(fmt.Errorf("切换新版本目录失败: %w", err))
		return
	}
	_ = os.RemoveAll(oldBakDir)

	u.mu.Lock()
	cb := u.onUpdateSuccess
	restartFn := u.restartHandler
	u.mu.Unlock()
	if cb != nil {
		cb()
	}

	fmt.Printf("[concord-webui] Staged WebUI %s (%s); initiating in-place restart...\n", target.Tag, detectedVer)

	if restartFn == nil {
		fin := time.Now().UTC().Format(time.RFC3339)
		u.mu.Lock()
		u.phase = "success"
		u.message = fmt.Sprintf("已准备就绪 %s（重启后生效）", target.Tag)
		u.finishedAt = &fin
		u.mu.Unlock()
		return
	}

	u.mu.Lock()
	u.phase = "restarting"
	u.message = fmt.Sprintf("已安装 %s，正在原地热重启 WebUI...", target.Tag)
	u.mu.Unlock()
	u.emitState(true)

	// Give WebSocket broadcast a brief moment to reach connected browsers before execve.
	time.Sleep(350 * time.Millisecond)

	nextBin := filepath.Join(curDir, "concord-webui")
	nextWeb := filepath.Join(curDir, "web")
	if err := restartFn(nextBin, u.buildManagedEnv(nextWeb)); err != nil {
		u.setError(fmt.Errorf("热重启失败：%w", err))
		return
	}
}

func (u *AppUpdater) setError(err error) {
	errMsg := err.Error()
	fmt.Fprintf(os.Stderr, "[concord-webui] WebUI update failed: %s\n", errMsg)
	fin := time.Now().UTC().Format(time.RFC3339)
	u.mu.Lock()
	u.phase = "error"
	u.errMsg = &errMsg
	u.message = errMsg
	u.finishedAt = &fin
	u.mu.Unlock()
}

func (u *AppUpdater) downloadFileSmart(ctx context.Context, rawURL, destPath string, fallbackTotal int64) (string, int64, error) {
	u.mu.RLock()
	mirror := u.opts.GithubProxyURL
	u.mu.RUnlock()

	tryDownload := func(targetURL string, proxyPort int) (string, int64, error) {
		client := u.httpClientFor(proxyPort, 240*time.Second)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			return "", 0, err
		}
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("Accept", "application/octet-stream")

		resp, err := client.Do(req)
		if err != nil {
			return "", 0, err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 400 {
			return "", 0, fmt.Errorf("HTTP %d", resp.StatusCode)
		}

		out, err := os.Create(destPath)
		if err != nil {
			return "", 0, err
		}

		total := resp.ContentLength
		if total <= 0 {
			total = fallbackTotal
		}
		h := sha256.New()
		var downloaded int64
		buf := make([]byte, 64*1024)

		for {
			n, rerr := resp.Body.Read(buf)
			if n > 0 {
				if _, werr := out.Write(buf[:n]); werr != nil {
					out.Close()
					return "", 0, werr
				}
				h.Write(buf[:n])
				downloaded += int64(n)
				pct := 0
				if total > 0 {
					pct = int((downloaded * 100) / total)
					if pct > 99 {
						pct = 99
					}
				}
				u.mu.Lock()
				u.downloadedBytes = downloaded
				u.totalBytes = total
				u.progress = pct
				u.mu.Unlock()
				u.emitState(false)
			}
			if rerr == io.EOF {
				break
			}
			if rerr != nil {
				out.Close()
				return "", 0, rerr
			}
		}

		if err := out.Close(); err != nil {
			return "", 0, err
		}
		return hex.EncodeToString(h.Sum(nil)), downloaded, nil
	}

	mirrored := applyGithubProxy(rawURL, mirror)
	if mirrored != rawURL {
		if sha, n, err := tryDownload(mirrored, 0); err == nil {
			return sha, n, nil
		}
	}
	if port := u.getProxyPort(); port > 0 {
		if sha, n, err := tryDownload(rawURL, port); err == nil {
			return sha, n, nil
		}
	}
	return tryDownload(rawURL, 0)
}

func extractAppBundleFromTarGz(archivePath, destDir string) error {
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return err
	}
	absDest, err := filepath.Abs(destDir)
	if err != nil {
		return err
	}

	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()

	tr := tar.NewReader(gz)
	var totalBytes int64
	fileCount := 0

	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}

		cleanName := filepath.Clean(strings.TrimPrefix(hdr.Name, "./"))
		if cleanName == "." || cleanName == "" {
			continue
		}
		if filepath.IsAbs(cleanName) || strings.HasPrefix(cleanName, "..") || strings.Contains(cleanName, string(filepath.Separator)+".."+string(filepath.Separator)) {
			return fmt.Errorf("压缩包包含非法路径: %s", hdr.Name)
		}

		targetPath := filepath.Join(absDest, cleanName)
		rel, err := filepath.Rel(absDest, targetPath)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return fmt.Errorf("压缩包路径越界: %s", hdr.Name)
		}

		fileCount++
		if fileCount > maxExtractedAppFiles {
			return errors.New("压缩包内文件数量超出安全上限")
		}

		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(targetPath, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(targetPath), 0o755); err != nil {
				return err
			}
			perm := os.FileMode(0o644)
			if cleanName == "concord-webui" {
				perm = 0o755
			}
			out, err := os.OpenFile(targetPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
			if err != nil {
				return err
			}
			remaining := maxExtractedAppBytes - totalBytes
			if remaining < 0 {
				out.Close()
				return errors.New("压缩包解压总大小超出安全上限")
			}
			n, copyErr := io.Copy(out, io.LimitReader(tr, remaining+1))
			closeErr := out.Close()
			if copyErr != nil {
				return copyErr
			}
			if closeErr != nil {
				return closeErr
			}
			totalBytes += n
			if totalBytes > maxExtractedAppBytes {
				return errors.New("压缩包解压总大小超出安全上限")
			}
		default:
			// Reject symlinks/hardlinks/special devices inside untrusted bundles
			return fmt.Errorf("压缩包包含不支持的条目类型 (%d): %s", hdr.Typeflag, hdr.Name)
		}
	}

	if !isValidAppBundleDir(absDest) {
		return errors.New("压缩包缺少 concord-webui 二进制或 web/index.html 资源")
	}
	return nil
}

func (u *AppUpdater) Rollback(target string) (AppUpdateState, error) {
	if u.cfg.DisableAppUpdater {
		return u.GetState(), errors.New("WebUI 在线更新与回滚已被环境变量 DISABLE_APP_UPDATER 禁用")
	}
	if !selfExecSupported {
		return u.GetState(), errors.New("当前平台暂不支持 WebUI 热回滚")
	}
	u.mu.Lock()
	if u.busy {
		u.mu.Unlock()
		return u.GetState(), errors.New("WebUI 正在更新，暂时无法回滚")
	}
	u.busy = true
	u.phase = "rolling_back"
	u.errMsg = nil
	nowStr := time.Now().UTC().Format(time.RFC3339)
	u.startedAt = &nowStr
	u.finishedAt = nil
	u.message = "正在回滚 Concord WebUI..."
	restartFn := u.restartHandler
	u.mu.Unlock()
	u.emitState(true)

	curDir := appCurrentDir(u.cfg.DataDir)
	bakDir := appBackupDir(u.cfg.DataDir)

	var nextBin string
	var nextEnv []string
	var targetLabel string

	if target == "bundled" {
		if !u.runningManaged && !isValidAppBundleDir(curDir) {
			err := errors.New("当前已运行镜像内置版本，无需恢复")
			u.finishRollbackErr(err)
			return u.GetState(), err
		}
		_ = os.RemoveAll(curDir)
		nextBin = u.bundledBin
		nextEnv = u.buildBundledEnv()
		targetLabel = u.bundledVersion
	} else {
		if !isValidAppBundleDir(bakDir) {
			msg := "未找到上一版本的备份文件"
			fin := time.Now().UTC().Format(time.RFC3339)
			u.mu.Lock()
			u.busy = false
			u.phase = "error"
			u.errMsg = &msg
			u.message = "回滚失败：" + msg
			u.finishedAt = &fin
			u.mu.Unlock()
			u.emitState(true)
			return u.GetState(), errors.New(msg)
		}
		tmpSwap := filepath.Join(appManagedRoot(u.cfg.DataDir), fmt.Sprintf(".app-swap-%d", time.Now().UnixNano()))
		hadCur := isValidAppBundleDir(curDir)
		if hadCur {
			if err := os.Rename(curDir, tmpSwap); err != nil {
				u.finishRollbackErr(err)
				return u.GetState(), err
			}
		} else {
			_ = os.RemoveAll(curDir)
		}
		if err := os.Rename(bakDir, curDir); err != nil {
			if hadCur {
				_ = os.Rename(tmpSwap, curDir)
			}
			u.finishRollbackErr(err)
			return u.GetState(), err
		}
		if hadCur {
			_ = os.Rename(tmpSwap, bakDir)
		}

		nextBin = filepath.Join(curDir, "concord-webui")
		nextEnv = u.buildManagedEnv(filepath.Join(curDir, "web"))
		if m := readAppReleaseMeta(curDir); m != nil && m.Tag != "" {
			targetLabel = m.Tag
		} else {
			targetLabel = "上一版本"
		}
	}

	if restartFn == nil {
		fin := time.Now().UTC().Format(time.RFC3339)
		u.mu.Lock()
		u.busy = false
		u.phase = "success"
		u.message = fmt.Sprintf("已切换至 %s（重启后生效）", targetLabel)
		u.finishedAt = &fin
		u.mu.Unlock()
		u.emitState(true)
		return u.GetState(), nil
	}

	u.mu.Lock()
	u.phase = "restarting"
	if target == "bundled" {
		u.message = fmt.Sprintf("正在恢复镜像内置版本 (%s) 并重启 WebUI...", targetLabel)
	} else {
		u.message = fmt.Sprintf("正在回滚至 %s 并重启 WebUI...", targetLabel)
	}
	u.mu.Unlock()
	u.emitState(true)

	// Run execve asynchronously so the HTTP handler can flush the 200 JSON response first.
	go func(bin string, env []string) {
		time.Sleep(350 * time.Millisecond)
		if err := restartFn(bin, env); err != nil {
			u.finishRollbackErr(err)
		}
	}(nextBin, nextEnv)

	return u.GetState(), nil
}

func (u *AppUpdater) finishRollbackErr(err error) {
	msg := "回滚失败：" + err.Error()
	fin := time.Now().UTC().Format(time.RFC3339)
	u.mu.Lock()
	u.busy = false
	u.phase = "error"
	u.errMsg = &msg
	u.message = msg
	u.finishedAt = &fin
	u.mu.Unlock()
	u.emitState(true)
}

// ExecSelf performs the low-level Unix execve replacement after graceful shutdown.
func ExecSelf(targetBin string, nextEnv []string) error {
	_ = makeExecutable(targetBin)
	return execProcess(targetBin, os.Args, nextEnv)
}
