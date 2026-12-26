package updater

import (
	"archive/tar"
	"compress/gzip"
	"os"
	"path/filepath"
	"testing"
)

func TestCompareAppVersionsAndIsNewer(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"0.1.5", "v0.1.5", 0},
		{"v0.1.6", "v0.1.5", 1},
		{"v0.2.0", "v0.1.99", 1},
		{"v1.0.0", "v0.9.9", 1},
		{"v0.1.4", "v0.1.5", -1},
		{"v0.1.5+2", "v0.1.5+1", 1},
	}
	for _, tc := range cases {
		if got := CompareAppVersions(tc.a, tc.b); got != tc.want {
			t.Fatalf("CompareAppVersions(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}

	if !IsNewerAppRelease("v0.1.5", nil, AppReleaseInfo{Tag: "v0.1.6"}) {
		t.Fatalf("expected v0.1.6 to be newer than v0.1.5")
	}
	if IsNewerAppRelease("v0.1.5", nil, AppReleaseInfo{Tag: "v0.1.5"}) {
		t.Fatalf("expected v0.1.5 not to be newer than v0.1.5")
	}
	if IsNewerAppRelease("v0.1.5", nil, AppReleaseInfo{Tag: "v0.1.4"}) {
		t.Fatalf("expected v0.1.4 not to be newer than v0.1.5")
	}
}

func TestUpsertEnv(t *testing.T) {
	env := []string{"PATH=/usr/bin", "WEB_DIST_DIR=/app/web/dist"}
	updated := upsertEnv(env, "WEB_DIST_DIR", "/data/webui/current/web")
	updated = upsertEnv(updated, "CONCORD_WEBUI_MANAGED_BOOT", "1")

	foundWeb := false
	foundBoot := false
	for _, kv := range updated {
		if kv == "WEB_DIST_DIR=/data/webui/current/web" {
			foundWeb = true
		}
		if kv == "CONCORD_WEBUI_MANAGED_BOOT=1" {
			foundBoot = true
		}
	}
	if !foundWeb || !foundBoot {
		t.Fatalf("unexpected env: %v", updated)
	}

	removed := upsertEnv(updated, "CONCORD_WEBUI_MANAGED_BOOT", "")
	for _, kv := range removed {
		if kv == "CONCORD_WEBUI_MANAGED_BOOT=1" {
			t.Fatalf("expected CONCORD_WEBUI_MANAGED_BOOT to be removed: %v", removed)
		}
	}
}

func writeTestTarGz(t *testing.T, archivePath string, entries []struct {
	name     string
	typeflag byte
	body     string
	linkname string
}) {
	t.Helper()
	f, err := os.Create(archivePath)
	if err != nil {
		t.Fatalf("create archive: %v", err)
	}
	defer f.Close()
	gz := gzip.NewWriter(f)
	defer gz.Close()
	tw := tar.NewWriter(gz)
	defer tw.Close()

	for _, e := range entries {
		hdr := &tar.Header{
			Name:     e.name,
			Typeflag: e.typeflag,
			Mode:     0o644,
			Size:     int64(len(e.body)),
			Linkname: e.linkname,
		}
		if e.typeflag == tar.TypeDir {
			hdr.Mode = 0o755
			hdr.Size = 0
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatalf("write header %s: %v", e.name, err)
		}
		if e.typeflag == tar.TypeReg && len(e.body) > 0 {
			if _, err := tw.Write([]byte(e.body)); err != nil {
				t.Fatalf("write body %s: %v", e.name, err)
			}
		}
	}
}

func TestExtractAppBundleSecurity(t *testing.T) {
	tmp := t.TempDir()

	// 1. Valid bundle succeeds
	goodTar := filepath.Join(tmp, "good.tar.gz")
	writeTestTarGz(t, goodTar, []struct {
		name     string
		typeflag byte
		body     string
		linkname string
	}{
		{name: "./concord-webui", typeflag: tar.TypeReg, body: "#!/bin/sh\necho ok\n"},
		{name: "./web/", typeflag: tar.TypeDir},
		{name: "./web/index.html", typeflag: tar.TypeReg, body: "<!doctype html>"},
	})
	destGood := filepath.Join(tmp, "out-good")
	if err := extractAppBundleFromTarGz(goodTar, destGood); err != nil {
		t.Fatalf("expected valid bundle extraction to succeed, got %v", err)
	}
	if !isValidAppBundleDir(destGood) {
		t.Fatalf("expected extracted bundle dir to be valid")
	}

	// 2. Path traversal bundle is rejected
	evilTar := filepath.Join(tmp, "evil.tar.gz")
	writeTestTarGz(t, evilTar, []struct {
		name     string
		typeflag byte
		body     string
		linkname string
	}{
		{name: "../escaped.txt", typeflag: tar.TypeReg, body: "pwned"},
	})
	if err := extractAppBundleFromTarGz(evilTar, filepath.Join(tmp, "out-evil")); err == nil {
		t.Fatalf("expected path traversal archive to be rejected")
	}

	// 3. Symlink entry is rejected
	symTar := filepath.Join(tmp, "sym.tar.gz")
	writeTestTarGz(t, symTar, []struct {
		name     string
		typeflag byte
		body     string
		linkname string
	}{
		{name: "web/link", typeflag: tar.TypeSymlink, linkname: "/etc/passwd"},
	})
	if err := extractAppBundleFromTarGz(symTar, filepath.Join(tmp, "out-sym")); err == nil {
		t.Fatalf("expected symlink archive entry to be rejected")
	}
}
