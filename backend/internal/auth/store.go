package auth

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	SessionCookieName    = "concord_session"
	pbkdf2Iterations     = 600_000
	defaultSessionTTL    = 24 * time.Hour
	rememberSessionTTL   = 7 * 24 * time.Hour
	maxActiveSessions    = 128
	minPasswordRunes     = 8
	maxPasswordBytes     = 1024
	maxUsernameRunes     = 48
)

type credentials struct {
	Username   string `json:"username"`
	Salt       string `json:"salt"`
	Hash       string `json:"pbkdf2Sha256"`
	Iterations int    `json:"iterations"`
	UpdatedAt  string `json:"updatedAt,omitempty"`
}

type sessionEntry struct {
	expiresAt time.Time
	createdAt time.Time
}

// Store manages optional web-UI username/password authentication persisted in
// <DataDir>/auth.json. Deleting auth.json and restarting resets web password login
// without touching subscriptions or Concord configs.
type Store struct {
	path     string
	mu       sync.RWMutex
	creds    *credentials
	sessions map[string]sessionEntry
}

func NewStore(dataDir string) (*Store, error) {
	s := &Store{
		path:     filepath.Join(dataDir, "auth.json"),
		sessions: make(map[string]sessionEntry),
	}
	raw, err := os.ReadFile(s.path)
	if os.IsNotExist(err) {
		return s, nil
	}
	if err != nil {
		return nil, fmt.Errorf("无法读取管理员认证文件 %s: %w", s.path, err)
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return s, nil
	}
	var c credentials
	if err := json.Unmarshal(raw, &c); err != nil || !isValidCredentials(c) {
		return nil, fmt.Errorf("管理员认证文件 %s 已损坏，请删除该文件后重启容器以重置网页登录", s.path)
	}
	s.creds = &c
	return s, nil
}

func isValidCredentials(c credentials) bool {
	if !validUsername(c.Username) || c.Iterations != pbkdf2Iterations {
		return false
	}
	salt, err := hex.DecodeString(c.Salt)
	if err != nil || len(salt) != 16 {
		return false
	}
	hash, err := hex.DecodeString(c.Hash)
	if err != nil || len(hash) != 32 {
		return false
	}
	return true
}

func validUsername(name string) bool {
	if name == "" || utf8.RuneCountInString(name) > maxUsernameRunes {
		return false
	}
	return strings.IndexFunc(name, unicode.IsControl) < 0
}

func validatePassword(password string) error {
	if utf8.RuneCountInString(strings.TrimSpace(password)) < minPasswordRunes || len(password) > maxPasswordBytes {
		return errors.New("密码长度需在 8 至 1024 字符之间")
	}
	return nil
}

func deriveHashHex(password string, saltHex string, iterations int) (string, error) {
	salt, err := hex.DecodeString(saltHex)
	if err != nil {
		return "", err
	}
	dk, err := pbkdf2.Key(sha256.New, password, salt, iterations, 32)
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(dk), nil
}

func randomHex(nBytes int) (string, error) {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func (s *Store) Enabled() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.creds != nil
}

func (s *Store) Username() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.creds == nil {
		return ""
	}
	return s.creds.Username
}

func (s *Store) VerifyPassword(username, password string) bool {
	s.mu.RLock()
	if s.creds == nil {
		s.mu.RUnlock()
		return false
	}
	c := *s.creds
	s.mu.RUnlock()

	derived, err := deriveHashHex(password, c.Salt, c.Iterations)
	if err != nil {
		return false
	}
	userHashA := sha256.Sum256([]byte(strings.TrimSpace(username)))
	userHashB := sha256.Sum256([]byte(c.Username))
	userMatch := subtle.ConstantTimeCompare(userHashA[:], userHashB[:]) == 1
	passMatch := subtle.ConstantTimeCompare([]byte(derived), []byte(c.Hash)) == 1
	return userMatch && passMatch
}

func (s *Store) verifyPasswordOnlyLocked(password string) bool {
	if s.creds == nil {
		return false
	}
	derived, err := deriveHashHex(password, s.creds.Salt, s.creds.Iterations)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(derived), []byte(s.creds.Hash)) == 1
}

// Enable sets up web password authentication when it is not yet enabled.
func (s *Store) Enable(username, password string) error {
	username = strings.TrimSpace(username)
	if !validUsername(username) {
		return errors.New("用户名需为 1 至 48 个可见字符")
	}
	if err := validatePassword(password); err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.creds != nil {
		return errors.New("已启用网页账密保护，请通过修改账号接口更新")
	}
	c, err := buildCredentials(username, password)
	if err != nil {
		return err
	}
	if err := s.writeCredentialsLocked(c); err != nil {
		return err
	}
	s.creds = &c
	return nil
}

// UpdateCredentials updates username and/or password after verifying currentPassword.
// Changing the password revokes all sessions other than keepToken.
func (s *Store) UpdateCredentials(currentPassword, newUsername, newPassword, keepToken string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.creds == nil {
		return errors.New("当前未启用网页账密保护")
	}
	if !s.verifyPasswordOnlyLocked(currentPassword) {
		return errors.New("当前密码不正确")
	}

	targetUser := strings.TrimSpace(newUsername)
	if targetUser == "" {
		targetUser = s.creds.Username
	}
	if !validUsername(targetUser) {
		return errors.New("用户名需为 1 至 48 个可见字符")
	}

	next := *s.creds
	next.Username = targetUser
	next.UpdatedAt = time.Now().UTC().Format(time.RFC3339)

	passwordChanged := false
	if newPassword != "" {
		if err := validatePassword(newPassword); err != nil {
			return err
		}
		built, err := buildCredentials(targetUser, newPassword)
		if err != nil {
			return err
		}
		next = built
		passwordChanged = true
	}

	if err := s.writeCredentialsLocked(next); err != nil {
		return err
	}
	s.creds = &next
	if passwordChanged {
		for tok := range s.sessions {
			if tok != keepToken {
				delete(s.sessions, tok)
			}
		}
	}
	return nil
}

// Disable turns off web password authentication after verifying currentPassword,
// removing auth.json and revoking all active web sessions.
func (s *Store) Disable(currentPassword string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.creds == nil {
		return nil
	}
	if !s.verifyPasswordOnlyLocked(currentPassword) {
		return errors.New("当前密码不正确")
	}
	if err := os.Remove(s.path); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("移除认证文件失败: %w", err)
	}
	s.creds = nil
	s.sessions = make(map[string]sessionEntry)
	return nil
}

func buildCredentials(username, password string) (credentials, error) {
	salt, err := randomHex(16)
	if err != nil {
		return credentials{}, err
	}
	hash, err := deriveHashHex(password, salt, pbkdf2Iterations)
	if err != nil {
		return credentials{}, err
	}
	return credentials{
		Username:   username,
		Salt:       salt,
		Hash:       hash,
		Iterations: pbkdf2Iterations,
		UpdatedAt:  time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func (s *Store) writeCredentialsLocked(c credentials) error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), ".auth-*.tmp")
	if err != nil {
		return errors.New("无法创建临时认证文件")
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, s.path); err != nil {
		return errors.New("保存认证文件失败")
	}
	return nil
}

func (s *Store) CreateSession(remember bool) (string, int, error) {
	token, err := randomHex(32)
	if err != nil {
		return "", 0, err
	}
	ttl := defaultSessionTTL
	if remember {
		ttl = rememberSessionTTL
	}
	now := time.Now()

	s.mu.Lock()
	defer s.mu.Unlock()
	for k, v := range s.sessions {
		if now.After(v.expiresAt) {
			delete(s.sessions, k)
		}
	}
	for len(s.sessions) >= maxActiveSessions {
		var oldestKey string
		var oldestTime time.Time
		for k, v := range s.sessions {
			if oldestKey == "" || v.createdAt.Before(oldestTime) {
				oldestKey = k
				oldestTime = v.createdAt
			}
		}
		if oldestKey == "" {
			break
		}
		delete(s.sessions, oldestKey)
	}
	s.sessions[token] = sessionEntry{
		expiresAt: now.Add(ttl),
		createdAt: now,
	}
	return token, int(ttl.Seconds()), nil
}

func (s *Store) ValidateSession(token string) bool {
	if token == "" {
		return false
	}
	now := time.Now()
	s.mu.RLock()
	enabled := s.creds != nil
	entry, ok := s.sessions[token]
	s.mu.RUnlock()
	if !enabled || !ok {
		return false
	}
	if now.After(entry.expiresAt) {
		s.mu.Lock()
		if cur, exists := s.sessions[token]; exists && now.After(cur.expiresAt) {
			delete(s.sessions, token)
		}
		s.mu.Unlock()
		return false
	}
	return true
}

func (s *Store) DeleteSession(token string) {
	if token == "" {
		return
	}
	s.mu.Lock()
	delete(s.sessions, token)
	s.mu.Unlock()
}

func SessionTokenFromRequest(r *http.Request) string {
	cookie, err := r.Cookie(SessionCookieName)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(cookie.Value)
}

func SetSessionCookie(w http.ResponseWriter, r *http.Request, token string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isHTTPSRequest(r),
	})
}

func ClearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isHTTPSRequest(r),
	})
}

func isHTTPSRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	xfp := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto"))
	if xfp != "" {
		first := strings.TrimSpace(strings.Split(xfp, ",")[0])
		if strings.EqualFold(first, "https") {
			return true
		}
	}
	return false
}
