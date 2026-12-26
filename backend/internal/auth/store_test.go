package auth

import (
	"os"
	"path/filepath"
	"testing"
)

func TestStoreLifecycleAndSessionRevocation(t *testing.T) {
	dir := t.TempDir()

	st, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}
	if st.Enabled() {
		t.Fatal("expected auth disabled by default when auth.json is absent")
	}

	// Short password rejected
	if err := st.Enable("admin", "short"); err == nil {
		t.Fatal("expected short password to fail")
	}

	// Enable succeeds and persists auth.json
	if err := st.Enable("admin", "StrongPass123!"); err != nil {
		t.Fatalf("Enable failed: %v", err)
	}
	if !st.Enabled() || st.Username() != "admin" {
		t.Fatalf("unexpected enabled state: enabled=%v user=%q", st.Enabled(), st.Username())
	}
	if !st.VerifyPassword("admin", "StrongPass123!") {
		t.Fatal("expected valid password to verify")
	}
	if st.VerifyPassword("admin", "WrongPass123!") || st.VerifyPassword("other", "StrongPass123!") {
		t.Fatal("expected wrong credentials to fail")
	}

	// Reload from disk verifies persistence
	st2, err := NewStore(dir)
	if err != nil {
		t.Fatalf("reload NewStore failed: %v", err)
	}
	if !st2.Enabled() || !st2.VerifyPassword("admin", "StrongPass123!") {
		t.Fatal("reloaded store did not verify persisted credentials")
	}

	// Sessions & password change revoking other sessions
	tokKeep, _, err := st2.CreateSession(true)
	if err != nil {
		t.Fatalf("CreateSession keep failed: %v", err)
	}
	tokOther, _, err := st2.CreateSession(false)
	if err != nil {
		t.Fatalf("CreateSession other failed: %v", err)
	}
	if !st2.ValidateSession(tokKeep) || !st2.ValidateSession(tokOther) {
		t.Fatal("expected both sessions valid")
	}

	if err := st2.UpdateCredentials("WrongOldPass", "admin2", "NewStrongPass456!", tokKeep); err == nil {
		t.Fatal("expected wrong current password to reject update")
	}
	if err := st2.UpdateCredentials("StrongPass123!", "admin2", "NewStrongPass456!", tokKeep); err != nil {
		t.Fatalf("UpdateCredentials failed: %v", err)
	}
	if !st2.ValidateSession(tokKeep) {
		t.Fatal("expected current session kept after password update")
	}
	if st2.ValidateSession(tokOther) {
		t.Fatal("expected other session revoked after password update")
	}
	if !st2.VerifyPassword("admin2", "NewStrongPass456!") {
		t.Fatal("expected updated username & password to verify")
	}

	// Disable requires valid password and deletes auth.json
	if err := st2.Disable("wrong"); err == nil {
		t.Fatal("expected wrong password to reject disable")
	}
	if err := st2.Disable("NewStrongPass456!"); err != nil {
		t.Fatalf("Disable failed: %v", err)
	}
	if st2.Enabled() || st2.ValidateSession(tokKeep) {
		t.Fatal("expected auth disabled and sessions cleared")
	}
	if _, err := os.Stat(filepath.Join(dir, "auth.json")); !os.IsNotExist(err) {
		t.Fatalf("expected auth.json removed, got err=%v", err)
	}
}

func TestCorruptAuthFileFailsClosed(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "auth.json"), []byte(`{"username":"admin","salt":"bad"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := NewStore(dir); err == nil {
		t.Fatal("expected corrupt auth.json to return an error rather than silently disabling auth")
	}
}
