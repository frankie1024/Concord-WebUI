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
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/netutil"
)

const (
	upstreamReleasesAPI        = "https://api.github.com/repos/concord-net/concord/releases?per_page=10"
	upstreamDownloadURLPrefix  = "https://github.com/concord-net/concord/releases/download/"
	userAgent                  = "Concord-WebUI-Updater/" + config.AppVersion
	maxExtractedBinaryBytes    = 256 << 20
)

type CoreReleaseInfo struct {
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

type CoreUpdateState struct {
	Phase              string            `json:"phase"`
	Progress           int               `json:"progress"`
	DownloadedBytes    int64             `json:"downloadedBytes"`
	TotalBytes         int64             `json:"totalBytes"`
	Message            string            `json:"message"`
	Error              *string           `json:"error"`
	TargetTag          *string           `json:"targetTag"`
	StartedAt          *string           `json:"startedAt"`
	FinishedAt         *string           `json:"finishedAt"`
	CurrentVersion     *string           `json:"currentVersion"`
	CurrentReleaseTag  *string           `json:"currentReleaseTag"`
	CurrentPublishedAt *string           `json:"currentPublishedAt"`
	BinarySource       string            `json:"binarySource"`
	BundledReleaseTag  *string           `json:"bundledReleaseTag"`
	HasBackup          bool              `json:"hasBackup"`
	BackupReleaseTag   *string           `json:"backupReleaseTag"`
	LatestRelease      *CoreReleaseInfo  `json:"latestRelease"`
	AvailableReleases  []CoreReleaseInfo `json:"availableReleases"`
	UpdateAvailable    bool              `json:"updateAvailable"`
	LastCheckedAt      *string           `json:"lastCheckedAt"`
	Supported          bool              `json:"supported"`
	TargetAssetSuffix  *string           `json:"targetAssetSuffix"`
}

type Options struct {
	UseProxy       bool
	GithubProxyURL string
}

type ghAsset struct {
	ID                 int64  `json:"id"`
	Name               string `json:"name"`
	State              string `json:"state"`
	Size               int64  `json:"size"`
	Digest             string `json:"digest"`
	BrowserDownloadURL string `json:"browser_download_url"`
}

type ghRelease struct {
	TagName     string    `json:"tag_name"`
	Name        string    `json:"name"`
	PublishedAt string    `json:"published_at"`
	HTMLURL     string    `json:"html_url"`
	Body        string    `json:"body"`
	Draft       bool      `json:"draft"`
	Prerelease  bool      `json:"prerelease"`
	Assets      []ghAsset `json:"assets"`
}

var (
	verTupleRe = regexp.MustCompile(`(?i)v?(\d+)\.(\d+)\.(\d+)(?:[.+](\d+))?`)
	shaLineRe  = regexp.MustCompile(`^([a-fA-F0-9]{64})\s+\*?(.+)$`)
)

// PlatformAssetSuffix prefers upstream's low-RSS linux-musl builds on Alpine/musl Linux
// (falling back cleanly to linux-gnu if running on glibc Linux).
func PlatformAssetSuffix() string {
	switch runtime.GOOS {
	case "linux":
		libc := "musl"
		// Prefer musl on Alpine/static images, or glibc if glibc loader exists and musl loader doesn't
		if _, err := os.Stat("/lib/ld-musl-x86_64.so.1"); err != nil {
			if _, err2 := os.Stat("/lib/ld-musl-aarch64.so.1"); err2 != nil {
				if _, err3 := os.Stat("/etc/alpine-release"); err3 != nil {
					libc = "gnu"
				}
			}
		}
		if runtime.GOARCH == "amd64" {
			return "x86_64-unknown-linux-" + libc
		}
		if runtime.GOARCH == "arm64" {
			return "aarch64-unknown-linux-" + libc
		}
	case "darwin":
		if runtime.GOARCH == "amd64" {
			return "x86_64-apple-darwin"
		}
		if runtime.GOARCH == "arm64" {
			return "aarch64-apple-darwin"
		}
	case "windows":
		if runtime.GOARCH == "amd64" {
			return "x86_64-pc-windows-msvc.exe"
		}
		if runtime.GOARCH == "arm64" {
			return "aarch64-pc-windows-msvc.exe"
		}
	}
	return ""
}

type Updater struct {
	cfg          config.AppConfig
	concord      *concord.Manager
	targetSuffix string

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
	latestRelease     *CoreReleaseInfo
	availableReleases []CoreReleaseInfo
	lastCheckedAt     *string
	busy              bool
	onUpdateSuccess   func()
	onStateChange     func(CoreUpdateState)
	lastBroadcast     time.Time
}

func New(cfg config.AppConfig, cm *concord.Manager) *Updater {
	return &Updater{
		cfg:               cfg,
		concord:           cm,
		targetSuffix:      PlatformAssetSuffix(),
		opts:              Options{UseProxy: true},
		phase:             "idle",
		availableReleases: []CoreReleaseInfo{},
	}
}

func (u *Updater) SetOptions(opts Options) {
	u.mu.Lock()
	u.opts.UseProxy = opts.UseProxy
	u.opts.GithubProxyURL = strings.TrimSpace(opts.GithubProxyURL)
	u.mu.Unlock()
}

func (u *Updater) SetOnUpdateSuccess(fn func()) {
	u.mu.Lock()
	u.onUpdateSuccess = fn
	u.mu.Unlock()
}

func (u *Updater) SetOnStateChange(fn func(CoreUpdateState)) {
	u.mu.Lock()
	u.onStateChange = fn
	u.mu.Unlock()
}

func (u *Updater) IsBusy() bool {
	u.mu.RLock()
	defer u.mu.RUnlock()
	return u.busy
}

func (u *Updater) emitState(force bool) {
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

// GetSummary returns the 3 lightweight fields needed by /api/system/status without copying release arrays.
func (u *Updater) GetSummary() (updateAvail bool, latestTag *string, phase string) {
	u.mu.RLock()
	latest := u.latestRelease
	phase = u.phase
	u.mu.RUnlock()

	if latest != nil {
		t := latest.Tag
		latestTag = &t
		if latest.DownloadURL != nil {
			curMeta := u.concord.GetReleaseMeta()
			st := u.concord.GetStatus(false)
			updateAvail = IsNewerRelease(curMeta, st.Version, *latest)
		}
	}
	return updateAvail, latestTag, phase
}

func (u *Updater) GetState() CoreUpdateState {
	status := u.concord.GetStatus(false)
	curMeta := u.concord.GetReleaseMeta()
	bundledMeta := u.concord.GetBundledReleaseMeta()
	backupMeta := u.concord.GetBackupReleaseMeta()

	u.mu.RLock()
	defer u.mu.RUnlock()

	avail := false
	if u.latestRelease != nil && u.latestRelease.DownloadURL != nil {
		avail = IsNewerRelease(curMeta, status.Version, *u.latestRelease)
	}

	var bundledTag, backupTag, suffixPtr *string
	if bundledMeta != nil {
		t := bundledMeta.Tag
		bundledTag = &t
	}
	if backupMeta != nil {
		t := backupMeta.Tag
		backupTag = &t
	}
	if u.targetSuffix != "" {
		s := u.targetSuffix
		suffixPtr = &s
	}

	rels := make([]CoreReleaseInfo, len(u.availableReleases))
	copy(rels, u.availableReleases)

	var latestCopy *CoreReleaseInfo
	if u.latestRelease != nil {
		cp := *u.latestRelease
		latestCopy = &cp
	}

	return CoreUpdateState{
		Phase:              u.phase,
		Progress:           u.progress,
		DownloadedBytes:    u.downloadedBytes,
		TotalBytes:         u.totalBytes,
		Message:            u.message,
		Error:              u.errMsg,
		TargetTag:          u.targetTag,
		StartedAt:          u.startedAt,
		FinishedAt:         u.finishedAt,
		CurrentVersion:     status.Version,
		CurrentReleaseTag:  status.ReleaseTag,
		CurrentPublishedAt: status.ReleasePublishedAt,
		BinarySource:       status.BinarySource,
		BundledReleaseTag:  bundledTag,
		HasBackup:          u.concord.HasBackupBinary(),
		BackupReleaseTag:   backupTag,
		LatestRelease:      latestCopy,
		AvailableReleases:  rels,
		UpdateAvailable:    avail,
		LastCheckedAt:      u.lastCheckedAt,
		Supported:          u.targetSuffix != "",
		TargetAssetSuffix:  suffixPtr,
	}
}

func parseVersionTuple(s string) ([3]int, int, bool) {
	m := verTupleRe.FindStringSubmatch(s)
	if len(m) < 4 {
		return [3]int{}, 0, false
	}
	a, _ := strconv.Atoi(m[1])
	b, _ := strconv.Atoi(m[2])
	c, _ := strconv.Atoi(m[3])
	build := 0
	if len(m) >= 5 && m[4] != "" {
		build, _ = strconv.Atoi(m[4])
	}
	return [3]int{a, b, c}, build, true
}

func IsNewerRelease(curMeta *concord.CoreReleaseMeta, curVer *string, cand CoreReleaseInfo) bool {
	if curMeta != nil && curMeta.Tag != "" {
		if curMeta.Tag == cand.Tag {
			if curMeta.SHA256 != "" && cand.AssetDigest != nil && strings.HasPrefix(*cand.AssetDigest, "sha256:") {
				remoteSha := strings.ToLower(strings.TrimPrefix(*cand.AssetDigest, "sha256:"))
				if remoteSha != "" && remoteSha != strings.ToLower(curMeta.SHA256) {
					return true
				}
			}
			return false
		}
		cv, cb, ok1 := parseVersionTuple(curMeta.Tag)
		nv, nb, ok2 := parseVersionTuple(cand.Tag)
		if ok1 && ok2 {
			for i := 0; i < 3; i++ {
				if nv[i] != cv[i] {
					return nv[i] > cv[i]
				}
			}
			if nb != cb {
				return nb > cb
			}
		}
		if curMeta.PublishedAt != "" && cand.PublishedAt != "" {
			ct, err1 := time.Parse(time.RFC3339, curMeta.PublishedAt)
			nt, err2 := time.Parse(time.RFC3339, cand.PublishedAt)
			if err1 == nil && err2 == nil {
				return nt.After(ct)
			}
		}
		return true
	}

	if curVer != nil && *curVer != "" {
		cv, cb, ok1 := parseVersionTuple(*curVer)
		nv, nb, ok2 := parseVersionTuple(cand.Tag)
		if ok1 && ok2 {
			for i := 0; i < 3; i++ {
				if nv[i] != cv[i] {
					return nv[i] > cv[i]
				}
			}
			return nb > cb
		}
	}
	return true
}

func applyGithubProxy(rawURL, prefix string) string {
	p := strings.TrimSpace(prefix)
	if p == "" || (!strings.HasPrefix(strings.ToLower(p), "http://") && !strings.HasPrefix(strings.ToLower(p), "https://")) {
		return rawURL
	}
	if !strings.HasPrefix(rawURL, "https://github.com/") {
		return rawURL
	}
	if !strings.HasSuffix(p, "/") {
		p += "/"
	}
	return p + rawURL
}

func (u *Updater) getProxyPort() int {
	u.mu.RLock()
	useProxy := u.opts.UseProxy
	u.mu.RUnlock()
	if !useProxy || !u.concord.IsRunning() {
		return 0
	}
	return u.concord.GetMixedPort()
}

func (u *Updater) httpClientFor(proxyPort int, timeout time.Duration) *http.Client {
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

func (u *Updater) fetchBytesSmart(ctx context.Context, targetURL string, headers map[string]string, timeout time.Duration) ([]byte, error) {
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

func (u *Updater) mapRelease(rel ghRelease) CoreReleaseInfo {
	suffix := u.targetSuffix
	var matched *ghAsset
	var shaAsset *ghAsset

	if suffix != "" {
		// Prefer compressed .tar.gz asset (~38% smaller download!) on Linux/macOS
		tarSuffix := suffix + ".tar.gz"
		for i := range rel.Assets {
			a := &rel.Assets[i]
			if a.State != "" && a.State != "uploaded" {
				continue
			}
			if a.Name == "SHA256SUMS" {
				shaAsset = a
			}
			if strings.HasSuffix(a.Name, tarSuffix) {
				matched = a
			}
		}
		// Fallback to uncompressed raw binary if .tar.gz not present
		if matched == nil {
			for i := range rel.Assets {
				a := &rel.Assets[i]
				if a.State != "" && a.State != "uploaded" {
					continue
				}
				if strings.HasSuffix(a.Name, suffix) {
					matched = a
					break
				}
			}
		}
	} else {
		for i := range rel.Assets {
			if rel.Assets[i].Name == "SHA256SUMS" {
				shaAsset = &rel.Assets[i]
				break
			}
		}
	}

	name := rel.Name
	if name == "" {
		name = rel.TagName
	}
	htmlURL := rel.HTMLURL
	if htmlURL == "" {
		htmlURL = "https://github.com/concord-net/concord/releases/tag/" + url.PathEscape(rel.TagName)
	}

	info := CoreReleaseInfo{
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

func (u *Updater) CheckForUpdates(ctx context.Context) (CoreUpdateState, error) {
	if u.IsBusy() {
		return u.GetState(), nil
	}

	u.mu.Lock()
	if u.phase != "downloading" && u.phase != "installing" {
		u.phase = "checking"
		u.message = "正在检查 concord-net/concord 最新版本..."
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

	raw, err := u.fetchBytesSmart(ctx, upstreamReleasesAPI, headers, 15*time.Second)
	if err != nil {
		msg := "检查更新失败：" + err.Error()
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

	mapped := make([]CoreReleaseInfo, 0, len(parsed))
	for _, r := range parsed {
		if r.Draft || r.TagName == "" {
			continue
		}
		mapped = append(mapped, u.mapRelease(r))
	}

	var latest *CoreReleaseInfo
	for i := range mapped {
		if !mapped[i].Prerelease && mapped[i].DownloadURL != nil {
			cp := mapped[i]
			latest = &cp
			break
		}
	}
	if latest == nil {
		for i := range mapped {
			if !mapped[i].Prerelease {
				cp := mapped[i]
				latest = &cp
				break
			}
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
			u.message = "最新上游版本：" + latest.Tag
		} else {
			u.message = "未找到上游发布版本"
		}
		u.errMsg = nil
	}
	u.mu.Unlock()
	u.emitState(true)

	return u.GetState(), nil
}

func (u *Updater) StartUpdateAsync(requestedTag string) (CoreUpdateState, error) {
	if u.cfg.DisableCoreUpdater {
		return u.GetState(), errors.New("内核在线更新已被环境变量 DISABLE_CORE_UPDATER 禁用")
	}
	u.mu.Lock()
	if u.busy {
		u.mu.Unlock()
		return u.GetState(), errors.New("内核正在更新，请等待完成")
	}
	if u.targetSuffix == "" {
		u.mu.Unlock()
		return u.GetState(), fmt.Errorf("当前运行平台 (%s/%s) 暂无官方预编译 Concord 二进制", runtime.GOOS, runtime.GOARCH)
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
	u.message = "正在准备更新 Concord 内核..."
	u.mu.Unlock()
	u.emitState(true)

	go u.executeUpdate(tag)
	return u.GetState(), nil
}

func (u *Updater) ApplyUpdateAndWait(requestedTag string) (CoreUpdateState, error) {
	if _, err := u.StartUpdateAsync(requestedTag); err != nil {
		return u.GetState(), err
	}
	for u.IsBusy() {
		time.Sleep(100 * time.Millisecond)
	}
	return u.GetState(), nil
}

func (u *Updater) executeUpdate(requestedTag string) {
	defer func() {
		u.mu.Lock()
		u.busy = false
		u.mu.Unlock()
		u.emitState(true)
	}()

	binDir := u.concord.ManagedBinDir()
	_ = os.MkdirAll(binDir, 0o755)
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	tempBin := filepath.Join(binDir, fmt.Sprintf(".concord-download-%d%s", time.Now().UnixNano(), ext))
	tempArchive := tempBin + ".archive"
	defer os.Remove(tempBin)
	defer os.Remove(tempArchive)

	_, hadManagedErr := os.Stat(u.concord.ManagedBinaryPath())
	hadManagedBefore := hadManagedErr == nil
	prevManagedMeta := u.concord.GetManagedReleaseMeta()
	wasRunning := u.concord.IsRunning()
	stoppedForSwap := false
	swappedIntoPlace := false

	fail := func(err error) {
		errMsg := err.Error()
		fmt.Fprintf(os.Stderr, "[concord-webui] Concord core update failed: %s\n", errMsg)

		if swappedIntoPlace {
			u.mu.Lock()
			u.phase = "rolling_back"
			u.message = "新内核启动失败，正在回滚到上一版本..."
			u.mu.Unlock()
			u.emitState(true)

			u.concord.Stop()
			if hadManagedBefore {
				if _, err := os.Stat(u.concord.BackupBinaryPath()); err == nil {
					_ = os.Rename(u.concord.BackupBinaryPath(), u.concord.ManagedBinaryPath())
					if runtime.GOOS != "windows" {
						_ = os.Chmod(u.concord.ManagedBinaryPath(), 0o755)
					}
					if prevManagedMeta != nil {
						b, _ := json.MarshalIndent(prevManagedMeta, "", "  ")
						_ = concord.AtomicWriteFile(u.concord.ManagedMetaPath(), b, 0o644)
					}
				}
			} else {
				_ = os.Remove(u.concord.ManagedBinaryPath())
				_ = os.Remove(u.concord.ManagedMetaPath())
			}
			u.concord.ReloadBinarySelection()
			if wasRunning {
				u.concord.Start(false)
			}
			errMsg += "（已自动回滚到上一版本）"
		} else if stoppedForSwap && wasRunning && !u.concord.IsRunning() {
			u.concord.Start(false)
		}

		fin := time.Now().UTC().Format(time.RFC3339)
		u.mu.Lock()
		u.phase = "error"
		u.errMsg = &errMsg
		u.message = errMsg
		u.finishedAt = &fin
		u.mu.Unlock()
	}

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
		// Temporarily fetch releases directly
		headers := map[string]string{
			"User-Agent":           userAgent,
			"Accept":               "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
		}
		if tok := os.Getenv("GITHUB_TOKEN"); tok != "" {
			headers["Authorization"] = "Bearer " + tok
		}
		raw, err := u.fetchBytesSmart(context.Background(), upstreamReleasesAPI, headers, 15*time.Second)
		if err != nil {
			fail(err)
			return
		}
		var parsed []ghRelease
		if err := json.Unmarshal(raw, &parsed); err != nil {
			fail(err)
			return
		}
		mapped := make([]CoreReleaseInfo, 0, len(parsed))
		for _, r := range parsed {
			if !r.Draft && r.TagName != "" {
				mapped = append(mapped, u.mapRelease(r))
			}
		}
		var latest *CoreReleaseInfo
		for i := range mapped {
			if !mapped[i].Prerelease && mapped[i].DownloadURL != nil {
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

	var target *CoreReleaseInfo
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

	if target == nil || target.DownloadURL == nil || target.AssetName == nil {
		fail(errors.New("未能获取到适配当前平台的 Concord 发布版本"))
		return
	}

	assetName := *target.AssetName
	downloadURL := *target.DownloadURL
	if !strings.HasPrefix(downloadURL, upstreamDownloadURLPrefix) {
		fail(errors.New("拒绝从非官方 concord-net/concord 发布地址下载内核"))
		return
	}
	isTarGz := strings.HasSuffix(assetName, ".tar.gz")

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

	// Start parallel SHA256SUMS fetch ONLY if GitHub assetDigest is missing.
	// Security: ALWAYS obtain expected SHA-256 from official GitHub (API digest or official
	// SHA256SUMS via proxy/direct) — NEVER trust a third-party download mirror for checksums.
	expectedShaCh := make(chan string, 1)
	if target.AssetDigest != nil && strings.HasPrefix(*target.AssetDigest, "sha256:") {
		expectedShaCh <- strings.ToLower(strings.TrimPrefix(*target.AssetDigest, "sha256:"))
	} else if target.SHA256SumsURL != nil && strings.HasPrefix(*target.SHA256SumsURL, upstreamDownloadURLPrefix) {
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

	// 2. Download asset with streaming SHA-256
	dlDest := tempBin
	if isTarGz {
		dlDest = tempArchive
	}
	actualSha, dlBytes, err := u.downloadFileSmart(context.Background(), downloadURL, dlDest, expectedSize)
	if err != nil {
		fail(err)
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
		fail(errors.New("未能从官方 GitHub 获取 SHA-256 校验和，为防止二进制被篡改已中止安装（请检查 GitHub 连通性）"))
		return
	}
	if !strings.EqualFold(actualSha, expectedSha) {
		fail(fmt.Errorf("SHA-256 校验失败（期望 %s...，实际 %s...）", safePrefix(expectedSha, 12), safePrefix(actualSha, 12)))
		return
	}

	// If .tar.gz archive, extract the concord binary directly
	if isTarGz {
		if err := extractConcordFromTarGz(tempArchive, tempBin); err != nil {
			fail(fmt.Errorf("解压 Concord 压缩包失败: %w", err))
			return
		}
		_ = os.Remove(tempArchive)
	}

	// 3. Test new binary (--version + config compatibility)
	u.mu.Lock()
	u.phase = "testing"
	u.message = "正在验证新内核可执行性与配置..."
	u.mu.Unlock()
	u.emitState(true)

	if runtime.GOOS != "windows" {
		_ = os.Chmod(tempBin, 0o755)
	}

	ctxVer, cancelVer := context.WithTimeout(context.Background(), 8*time.Second)
	verOut, verErr := exec.CommandContext(ctxVer, tempBin, "--version").CombinedOutput()
	cancelVer()
	if verErr != nil {
		fail(fmt.Errorf("新下载的内核无法执行：%w", verErr))
		return
	}
	detectedVer := strings.TrimSpace(strings.Split(strings.TrimSpace(string(verOut)), "\n")[0])
	if detectedVer == "" {
		detectedVer = target.Tag
	}

	// Check active config/compose compatibility against the new binary
	cfgPath := u.concord.GetActiveEntryFile()
	if _, err := os.Stat(cfgPath); err == nil {
		ctxT, cancelT := context.WithTimeout(context.Background(), 12*time.Second)
		errNew := exec.CommandContext(ctxT, tempBin, "-t", "-d", u.cfg.ConcordHome, "-c", cfgPath).Run()
		cancelT()
		if errNew != nil {
			// Only block if current binary passes
			ctxOld, cancelOld := context.WithTimeout(context.Background(), 12*time.Second)
			errOld := exec.CommandContext(ctxOld, u.concord.GetActiveBinaryPath(), "-t", "-d", u.cfg.ConcordHome, "-c", cfgPath).Run()
			cancelOld()
			if errOld == nil {
				fail(errors.New("新版本内核未通过当前 config.yaml 校验，已中止更新"))
				return
			}
		}
	}

	// 4. Atomic O(1) swap with backup (minimal downtime!)
	u.mu.Lock()
	u.phase = "installing"
	u.message = "正在备份旧版本并切换内核二进制..."
	u.mu.Unlock()
	u.emitState(true)

	if wasRunning {
		u.concord.Stop()
		stoppedForSwap = true
	}

	managedBin := u.concord.ManagedBinaryPath()
	backupBin := u.concord.BackupBinaryPath()

	if hadManagedBefore {
		// O(1) instant rename backup instead of 39MB file copy!
		_ = os.Remove(backupBin)
		if err := os.Rename(managedBin, backupBin); err != nil {
			fail(err)
			return
		}
		if prevManagedMeta != nil {
			b, _ := json.MarshalIndent(prevManagedMeta, "", "  ")
			_ = concord.AtomicWriteFile(u.concord.BackupMetaPath(), b, 0o644)
		}
	} else if bundledMeta := u.concord.GetBundledReleaseMeta(); bundledMeta != nil {
		b, _ := json.MarshalIndent(bundledMeta, "", "  ")
		_ = concord.AtomicWriteFile(u.concord.BackupMetaPath(), b, 0o644)
	}

	if err := os.Rename(tempBin, managedBin); err != nil {
		fail(err)
		return
	}
	if runtime.GOOS != "windows" {
		_ = os.Chmod(managedBin, 0o755)
	}

	nextMeta := concord.CoreReleaseMeta{
		Tag:         target.Tag,
		Name:        target.Name,
		PublishedAt: target.PublishedAt,
		HTMLURL:     target.HTMLURL,
		AssetName:   assetName,
		SHA256:      actualSha,
		InstalledAt: time.Now().UTC().Format(time.RFC3339),
		Pinned:      requestedTag != "",
	}
	b, _ := json.MarshalIndent(nextMeta, "", "  ")
	_ = concord.AtomicWriteFile(u.concord.ManagedMetaPath(), b, 0o644)
	swappedIntoPlace = true

	u.concord.ReloadBinarySelection()

	if wasRunning {
		u.mu.Lock()
		u.phase = "restarting"
		u.message = "正在启动 Concord " + target.Tag + "..."
		u.mu.Unlock()
		u.emitState(true)

		started := u.concord.Start(false)
		if !started.Running {
			msg := "新内核启动后立即退出"
			if started.LastError != nil {
				msg = *started.LastError
			}
			fail(errors.New(msg))
			return
		}
	}

	fin := time.Now().UTC().Format(time.RFC3339)
	u.mu.Lock()
	u.phase = "success"
	u.message = fmt.Sprintf("已更新至 %s (%s)", target.Tag, detectedVer)
	u.finishedAt = &fin
	cb := u.onUpdateSuccess
	u.mu.Unlock()
	if cb != nil {
		cb()
	}
	fmt.Printf("[concord-webui] Successfully updated Concord core to %s\n", target.Tag)
}

func (u *Updater) downloadFileSmart(ctx context.Context, rawURL, destPath string, fallbackTotal int64) (string, int64, error) {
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

func extractConcordFromTarGz(archivePath, destBinPath string) error {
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
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		base := filepath.Base(hdr.Name)
		if base == "concord" || base == "concord.exe" || strings.HasPrefix(base, "concord-") {
			out, err := os.OpenFile(destBinPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
			if err != nil {
				return err
			}
			written, copyErr := io.Copy(out, io.LimitReader(tr, maxExtractedBinaryBytes+1))
			closeErr := out.Close()
			if copyErr != nil {
				return copyErr
			}
			if written > maxExtractedBinaryBytes {
				_ = os.Remove(destBinPath)
				return errors.New("压缩包中的可执行文件体积超出安全上限")
			}
			return closeErr
		}
	}
	return errors.New("未在压缩包中找到 concord 可执行文件")
}

func (u *Updater) Rollback(target string) (CoreUpdateState, error) {
	if u.cfg.DisableCoreUpdater {
		return u.GetState(), errors.New("内核在线更新与回滚已被环境变量 DISABLE_CORE_UPDATER 禁用")
	}
	u.mu.Lock()
	if u.busy {
		u.mu.Unlock()
		return u.GetState(), errors.New("内核正在更新，暂时无法回滚")
	}
	u.busy = true
	u.phase = "rolling_back"
	u.errMsg = nil
	nowStr := time.Now().UTC().Format(time.RFC3339)
	u.startedAt = &nowStr
	u.finishedAt = nil
	u.mu.Unlock()
	u.emitState(true)

	defer func() {
		u.mu.Lock()
		u.busy = false
		u.mu.Unlock()
		u.emitState(true)
	}()

	wasRunning := u.concord.IsRunning()

	if target == "bundled" {
		if wasRunning {
			u.concord.Stop()
		}
		_ = os.Remove(u.concord.ManagedBinaryPath())
		_ = os.Remove(u.concord.ManagedMetaPath())
	} else {
		if _, err := os.Stat(u.concord.BackupBinaryPath()); err != nil {
			msg := "未找到上一版本的备份二进制"
			fin := time.Now().UTC().Format(time.RFC3339)
			u.mu.Lock()
			u.phase = "error"
			u.errMsg = &msg
			u.message = "回滚失败：" + msg
			u.finishedAt = &fin
			u.mu.Unlock()
			return u.GetState(), errors.New(msg)
		}
		if wasRunning {
			u.concord.Stop()
		}
		if err := copyOrRenameFile(u.concord.BackupBinaryPath(), u.concord.ManagedBinaryPath()); err != nil {
			msg := err.Error()
			fin := time.Now().UTC().Format(time.RFC3339)
			u.mu.Lock()
			u.phase = "error"
			u.errMsg = &msg
			u.message = "回滚失败：" + msg
			u.finishedAt = &fin
			u.mu.Unlock()
			return u.GetState(), err
		}
		if runtime.GOOS != "windows" {
			_ = os.Chmod(u.concord.ManagedBinaryPath(), 0o755)
		}
		if b, err := os.ReadFile(u.concord.BackupMetaPath()); err == nil {
			_ = concord.AtomicWriteFile(u.concord.ManagedMetaPath(), b, 0o644)
		}
	}

	u.concord.ReloadBinarySelection()
	if wasRunning {
		u.concord.Start(false)
	}

	st := u.concord.GetStatus(false)
	label := "backup"
	if target == "bundled" {
		label = "bundled"
	}
	if st.ReleaseTag != nil && *st.ReleaseTag != "" {
		label = *st.ReleaseTag
	} else if st.Version != nil && *st.Version != "" {
		label = *st.Version
	}

	fin := time.Now().UTC().Format(time.RFC3339)
	u.mu.Lock()
	u.phase = "success"
	if target == "bundled" {
		u.message = fmt.Sprintf("已恢复至镜像内置内核 (%s)", label)
	} else {
		u.message = fmt.Sprintf("已回滚到上一版本内核 (%s)", label)
	}
	u.finishedAt = &fin
	u.mu.Unlock()
	return u.GetState(), nil
}

func safePrefix(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

func copyOrRenameFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dst)
}
