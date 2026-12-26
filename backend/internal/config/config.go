package config

import (
	"bufio"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
)

const AppVersion = "0.1.7"

// ResourceProfile captures container/host memory & CPU limits so we can protect
// low-spec Docker boxes (<=512 MiB) without throttling capable hosts (>1 GiB).
type ResourceProfile struct {
	CgroupMemoryLimitBytes uint64 `json:"cgroupMemoryLimitBytes"`
	EffectiveMemoryBytes   uint64 `json:"effectiveMemoryBytes"`
	CPUCores               int    `json:"cpuCores"`
	LowMemoryMode          bool   `json:"lowMemoryMode"`
	HighPerfMode           bool   `json:"highPerfMode"`
}

type AppConfig struct {
	WebHost             string
	WebPort             int
	DataDir             string
	ConcordHome         string
	ConcordBin          string
	ConcordController   string
	ConcordSecret       string
	AutoStart           bool
	WebAuthToken        string
	WebDistDir                string
	MemoryLimitOverride       uint64 // CONCORD_MEMORY_LIMIT (bytes, 0 = auto)
	MemoryWatchdogEnv         string // "true", "false", or "" (auto)
	DisableCoreUpdater        bool   // DISABLE_CORE_UPDATER=true
	DisableAppUpdater         bool   // DISABLE_APP_UPDATER=true
	BlockPrivateSubscriptions bool   // BLOCK_PRIVATE_SUBSCRIPTIONS=true
	Resources                 ResourceProfile
}

func resolveDefaultDataDir() string {
	if v := strings.TrimSpace(os.Getenv("DATA_DIR")); v != "" {
		abs, err := filepath.Abs(v)
		if err == nil {
			return abs
		}
		return v
	}
	if st, err := os.Stat("/data"); err == nil && st.IsDir() {
		return "/data"
	}
	abs, err := filepath.Abs("data")
	if err == nil {
		return abs
	}
	return "data"
}

func resolveDefaultConcordBin() string {
	if v := strings.TrimSpace(os.Getenv("CONCORD_BIN")); v != "" {
		return v
	}
	if _, err := os.Stat("/usr/local/bin/concord"); err == nil {
		return "/usr/local/bin/concord"
	}
	if runtime.GOOS == "windows" {
		return "concord.exe"
	}
	return "concord"
}

func resolveDefaultWebDistDir() string {
	if v := strings.TrimSpace(os.Getenv("WEB_DIST_DIR")); v != "" {
		abs, err := filepath.Abs(v)
		if err == nil {
			return abs
		}
		return v
	}
	candidates := []string{
		"/app/web/dist",
		filepath.Join("web", "dist"),
		filepath.Join("..", "web", "dist"),
	}
	for _, c := range candidates {
		if st, err := os.Stat(c); err == nil && st.IsDir() {
			abs, err := filepath.Abs(c)
			if err == nil {
				return abs
			}
			return c
		}
	}
	return filepath.Join("web", "dist")
}

func readCgroupMemoryLimit() uint64 {
	if runtime.GOOS != "linux" {
		return 0
	}
	// cgroup v2
	if raw, err := os.ReadFile("/sys/fs/cgroup/memory.max"); err == nil {
		s := strings.TrimSpace(string(raw))
		if s != "" && s != "max" {
			if n, err := strconv.ParseUint(s, 10, 64); err == nil && n > 0 && n < (1<<60) {
				return n
			}
		}
	}
	// cgroup v1 fallback
	if raw, err := os.ReadFile("/sys/fs/cgroup/memory/memory.limit_in_bytes"); err == nil {
		s := strings.TrimSpace(string(raw))
		if n, err := strconv.ParseUint(s, 10, 64); err == nil && n > 0 && n < (1<<50) {
			return n
		}
	}
	return 0
}

func readHostMemoryTotal() uint64 {
	if runtime.GOOS != "linux" {
		return 0
	}
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return 0
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "MemTotal:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				if kb, err := strconv.ParseUint(fields[1], 10, 64); err == nil {
					return kb * 1024
				}
			}
			break
		}
	}
	return 0
}

func DetectResources() ResourceProfile {
	cgMem := readCgroupMemoryLimit()
	hostMem := readHostMemoryTotal()
	effective := cgMem
	if effective == 0 || (hostMem > 0 && hostMem < effective) {
		effective = hostMem
	}

	cpus := runtime.GOMAXPROCS(0)
	if cpus < 1 {
		cpus = 1
	}

	const mib512 = 512 * 1024 * 1024
	const gib1 = 1024 * 1024 * 1024

	lowMem := effective > 0 && effective <= mib512
	highPerf := cpus > 2 && (effective == 0 || effective > gib1)

	return ResourceProfile{
		CgroupMemoryLimitBytes: cgMem,
		EffectiveMemoryBytes:   effective,
		CPUCores:               cpus,
		LowMemoryMode:          lowMem,
		HighPerfMode:           highPerf,
	}
}

// ApplyAdaptiveGoRuntime tunes Go GC/memory ONLY on tight low-memory containers.
// On capable hosts (>512 MiB or unlimited), Go runs completely unconstrained.
func ApplyAdaptiveGoRuntime(res ResourceProfile) {
	if os.Getenv("GOMEMLIMIT") != "" || os.Getenv("GOGC") != "" {
		return
	}
	if res.LowMemoryMode {
		// Tight container (<=512 MiB): keep control plane well within ~24 MiB
		debug.SetGCPercent(50)
		debug.SetMemoryLimit(24 << 20)
	}
	// On capable hosts (>512 MiB or unlimited): keep default GOGC=100 & unlimited memory
	// so there is ZERO artificial GC throttling or throughput penalty!
}

func parseMemoryEnv(raw string) uint64 {
	s := strings.TrimSpace(strings.ToLower(raw))
	if s == "" {
		return 0
	}
	mult := uint64(1)
	switch {
	case strings.HasSuffix(s, "gib") || strings.HasSuffix(s, "gb") || strings.HasSuffix(s, "g"):
		mult = 1024 * 1024 * 1024
		s = strings.TrimRight(s, "gib")
	case strings.HasSuffix(s, "mib") || strings.HasSuffix(s, "mb") || strings.HasSuffix(s, "m"):
		mult = 1024 * 1024
		s = strings.TrimRight(s, "mib")
	case strings.HasSuffix(s, "kib") || strings.HasSuffix(s, "kb") || strings.HasSuffix(s, "k"):
		mult = 1024
		s = strings.TrimRight(s, "kib")
	}
	val, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil || val <= 0 || math.IsNaN(val) || math.IsInf(val, 0) {
		return 0
	}
	return uint64(val * float64(mult))
}

func Load() AppConfig {
	dataDir := resolveDefaultDataDir()
	concordHome := filepath.Join(dataDir, "concord")
	if v := strings.TrimSpace(os.Getenv("CONCORD_HOME")); v != "" {
		if abs, err := filepath.Abs(v); err == nil {
			concordHome = abs
		} else {
			concordHome = v
		}
	}

	port := 5080
	if v := strings.TrimSpace(os.Getenv("WEB_PORT")); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 65535 {
			port = n
		}
	}

	webHost := strings.TrimSpace(os.Getenv("WEB_HOST"))
	if webHost == "" {
		webHost = "0.0.0.0"
	}

	controller := strings.TrimSpace(os.Getenv("CONCORD_CONTROLLER"))
	if controller == "" {
		// Default to loopback so Concord's raw REST API isn't accidentally exposed
		// when the user protects WebUI with WEB_AUTH_TOKEN. Set CONCORD_CONTROLLER=0.0.0.0:9090
		// (along with CONCORD_SECRET) if external dashboards need direct access to port 9090.
		controller = "127.0.0.1:9090"
	}

	autoStart := true
	if v, ok := os.LookupEnv("AUTO_START"); ok && strings.EqualFold(strings.TrimSpace(v), "false") {
		autoStart = false
	}

	disableCoreUpdater := strings.EqualFold(strings.TrimSpace(os.Getenv("DISABLE_CORE_UPDATER")), "true")
	disableAppUpdater := strings.EqualFold(strings.TrimSpace(os.Getenv("DISABLE_APP_UPDATER")), "true")
	blockPrivateSubs := strings.EqualFold(strings.TrimSpace(os.Getenv("BLOCK_PRIVATE_SUBSCRIPTIONS")), "true")

	res := DetectResources()
	ApplyAdaptiveGoRuntime(res)

	return AppConfig{
		WebHost:                   webHost,
		WebPort:                   port,
		DataDir:                   dataDir,
		ConcordHome:               concordHome,
		ConcordBin:                resolveDefaultConcordBin(),
		ConcordController:         controller,
		ConcordSecret:             os.Getenv("CONCORD_SECRET"),
		AutoStart:                 autoStart,
		WebAuthToken:              os.Getenv("WEB_AUTH_TOKEN"),
		WebDistDir:                resolveDefaultWebDistDir(),
		MemoryLimitOverride:       parseMemoryEnv(os.Getenv("CONCORD_MEMORY_LIMIT")),
		MemoryWatchdogEnv:         strings.ToLower(strings.TrimSpace(os.Getenv("CONCORD_MEMORY_WATCHDOG"))),
		DisableCoreUpdater:        disableCoreUpdater,
		DisableAppUpdater:         disableAppUpdater,
		BlockPrivateSubscriptions: blockPrivateSubs,
		Resources:                 res,
	}
}
