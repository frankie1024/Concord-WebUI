package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/frankie1024/concord-webui/backend/internal/config"
	"github.com/frankie1024/concord-webui/backend/internal/profiles"
	"github.com/frankie1024/concord-webui/backend/internal/server"
	"github.com/frankie1024/concord-webui/backend/internal/settings"
	"github.com/frankie1024/concord-webui/backend/internal/updater"
)

func runHealthcheck() int {
	port := os.Getenv("WEB_PORT")
	if port == "" {
		port = "5080"
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get("http://127.0.0.1:" + port + "/api/health")
	if err != nil {
		return 1
	}
	resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return 0
	}
	return 1
}

func main() {
	// Zero-overhead native Docker HEALTHCHECK subcommand (<1ms, ~2MB RAM vs 65ms/45MB node -e!)
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "healthcheck", "--healthcheck":
			os.Exit(runHealthcheck())
		case "version", "--version", "-v":
			fmt.Printf("concord-webui v%s\n", config.AppVersion)
			return
		}
	}

	cfg := config.Load()
	updater.MaybeExecManagedApp(cfg)
	_ = os.MkdirAll(cfg.DataDir, 0o755)

	cm := concord.NewManager(cfg)
	cm.Init()

	ps := profiles.NewStore(cfg, cm)
	up := updater.New(cfg, cm)
	appUp := updater.NewAppUpdater(cfg, cm)
	ss := settings.NewStore(cfg, ps, up, appUp, cm)
	srv := server.New(cfg, cm, ps, up, appUp, ss)

	addr := fmt.Sprintf("%s:%d", cfg.WebHost, cfg.WebPort)
	httpServer := &http.Server{
		Addr:              addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       90 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	var shutdownOnce sync.Once
	gracefulShutdown := func() {
		shutdownOnce.Do(func() {
			ss.Stop()
			srv.Stop()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = httpServer.Shutdown(ctx)
			cm.Stop()
		})
	}

	appUp.SetRestartHandler(func(targetBin string, nextEnv []string) error {
		if st, err := os.Stat(targetBin); err != nil || st.IsDir() {
			return fmt.Errorf("target binary unavailable: %s", targetBin)
		}
		fmt.Printf("[concord-webui] Performing in-place restart into %s...\n", targetBin)
		gracefulShutdown()
		if err := updater.ExecSelf(targetBin, nextEnv); err != nil {
			fmt.Fprintf(os.Stderr, "[concord-webui] In-place exec failed after shutdown (%v); exiting for supervisor restart\n", err)
			os.Exit(1)
		}
		return nil
	})

	warnSecurityPosture(cfg, srv.IsAuthRequired())

	// Start Concord asynchronously AFTER binding HTTP so WebUI is reachable in ~5ms!
	if cfg.AutoStart && cm.GetStatus(false).BinaryAvailable {
		go func() {
			cm.Start(false)
		}()
	}

	go func() {
		fmt.Printf("[concord-webui] Go control plane v%s listening on http://%s\n", config.AppVersion, addr)
		fmt.Printf("[concord-webui] Data dir: %s | Concord home: %s | CPUs: %d | LowMem: %v | HighPerf: %v\n",
			cfg.DataDir, cfg.ConcordHome, cfg.Resources.CPUCores, cfg.Resources.LowMemoryMode, cfg.Resources.HighPerfMode)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			fmt.Fprintf(os.Stderr, "[concord-webui] Fatal listen error: %v\n", err)
			os.Exit(1)
		}
	}()

	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	sig := <-sigCh
	fmt.Printf("[concord-webui] Received %s, shutting down...\n", sig)

	gracefulShutdown()
}

func isLoopbackBindHost(host string) bool {
	h := strings.Trim(strings.ToLower(strings.TrimSpace(host)), "[]")
	if h == "localhost" {
		return true
	}
	if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
		return true
	}
	return false
}

func warnSecurityPosture(cfg config.AppConfig, webAuthEnabled bool) {
	if !webAuthEnabled && !isLoopbackBindHost(cfg.WebHost) {
		fmt.Fprintf(os.Stderr, "[concord-webui] [security] Web auth is disabled while listening on %s:%d — set WEB_AUTH_TOKEN or enable web password login in Settings before exposing to untrusted networks.\n", cfg.WebHost, cfg.WebPort)
	}
	ctrlHost := cfg.ConcordController
	if h, _, err := net.SplitHostPort(ctrlHost); err == nil {
		ctrlHost = h
	}
	if cfg.ConcordSecret == "" && !isLoopbackBindHost(ctrlHost) {
		fmt.Fprintf(os.Stderr, "[concord-webui] [security] CONCORD_CONTROLLER (%s) is bound to a non-loopback address without CONCORD_SECRET — anyone who can reach port 9090 controls Concord directly.\n", cfg.ConcordController)
	}
}
