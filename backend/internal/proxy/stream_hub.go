package proxy

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
	"github.com/gorilla/websocket"
)

const (
	maxWSClients   = 128
	wsMaxReadBytes = 8192
)

var wsUpgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 16384,
	CheckOrigin:     checkWSOrigin,
}

func isLoopbackHostname(host string) bool {
	h := strings.Trim(strings.ToLower(strings.TrimSpace(host)), "[]")
	if h == "localhost" {
		return true
	}
	if ip := net.ParseIP(h); ip != nil && ip.IsLoopback() {
		return true
	}
	return false
}

func extractHostOnly(hostport string) string {
	h, _, err := net.SplitHostPort(hostport)
	if err == nil {
		return strings.Trim(h, "[]")
	}
	return strings.Trim(hostport, "[]")
}

// checkWSOrigin defends against Cross-Site WebSocket Hijacking (CSWSH) while remaining
// zero-config for LAN IPs, reverse proxies (Nginx/Caddy via X-Forwarded-Host), and
// local Vite dev proxies (both Origin and Host on loopback).
func checkWSOrigin(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		// Non-browser clients (CLI, tests) do not send Origin; still gated by WEB_AUTH_TOKEN.
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	if xfh := strings.TrimSpace(r.Header.Get("X-Forwarded-Host")); xfh != "" {
		first := strings.TrimSpace(strings.Split(xfh, ",")[0])
		if first != "" && strings.EqualFold(u.Host, first) {
			return true
		}
	}
	// Allow local dev servers (e.g. Vite on localhost:5173 -> Go on 127.0.0.1:5080)
	if isLoopbackHostname(u.Hostname()) && isLoopbackHostname(extractHostOnly(r.Host)) {
		return true
	}
	return false
}

type ClientSub struct {
	Traffic       bool   `json:"traffic"`
	Memory        bool   `json:"memory"`
	Connections   bool   `json:"connections"`
	Logs          bool   `json:"logs"`
	LogLevel      string `json:"logLevel"`
	Status        bool   `json:"status"`
	IncludeOutput bool   `json:"includeOutput"`
}

type muxClient struct {
	conn         *websocket.Conn
	sendCh       chan []byte
	done         chan struct{}
	closeOnce    sync.Once
	sessionToken string
	mu           sync.RWMutex
	sub          ClientSub
	sentFull     bool
}

func (c *muxClient) close() {
	c.closeOnce.Do(func() {
		close(c.done)
	})
}

func (c *muxClient) getSub() ClientSub {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.sub
}

func (c *muxClient) setSub(s ClientSub) {
	c.mu.Lock()
	if !s.Connections {
		c.sentFull = false
	}
	c.sub = s
	c.mu.Unlock()
}

func (c *muxClient) trySend(msg []byte) {
	select {
	case <-c.done:
		return
	default:
	}
	select {
	case <-c.done:
	case c.sendCh <- msg:
	default:
		// Drop oldest tick under slow consumer backpressure rather than stalling the hub
	}
}

type rawConnSnap struct {
	DownloadTotal int64             `json:"downloadTotal"`
	UploadTotal   int64             `json:"uploadTotal"`
	Connections   []json.RawMessage `json:"connections"`
}

type connHeader struct {
	ID       string `json:"id"`
	Download int64  `json:"download"`
	Upload   int64  `json:"upload"`
}

type deltaPayload struct {
	DownloadTotal int64             `json:"downloadTotal"`
	UploadTotal   int64             `json:"uploadTotal"`
	Added         []json.RawMessage `json:"added,omitempty"`
	Removed       []string          `json:"removed,omitempty"`
	Updated       [][3]any          `json:"updated,omitempty"`
}

// StreamHub maintains AT MOST 1 upstream WebSocket per Concord stream (ref-counted!)
// and fans out multiplexed frames + Delta-encoded connections + event-pushed status
// over a SINGLE WebSocket per browser tab.
type StreamHub struct {
	concord        *concord.Manager
	statusProvider func(includeOutput bool) any

	mu      sync.RWMutex
	clients map[*muxClient]struct{}

	// Upstream ref-counted workers
	streamMu      sync.Mutex
	trafficCancel context.CancelFunc
	memoryCancel  context.CancelFunc
	connsCancel   context.CancelFunc
	logsCancel    context.CancelFunc
	logsLevel     string

	// Last known connections state for Delta encoding
	connMu       sync.RWMutex
	lastRawFull  []byte
	lastConnStat map[string][2]int64 // id -> [download, upload]

	httpClient   *http.Client
	stopCh       chan struct{}
	legacyWSUsed atomic.Int64
}

func NewStreamHub(cm *concord.Manager, statusProvider func(includeOutput bool) any) *StreamHub {
	h := &StreamHub{
		concord:        cm,
		statusProvider: statusProvider,
		clients:        make(map[*muxClient]struct{}),
		lastConnStat:   make(map[string][2]int64),
		httpClient:     &http.Client{Timeout: 3 * time.Second},
		stopCh:         make(chan struct{}),
	}
	go h.runStatusHeartbeat()
	return h
}

func (h *StreamHub) Stop() {
	close(h.stopCh)
	h.streamMu.Lock()
	if h.trafficCancel != nil {
		h.trafficCancel()
	}
	if h.memoryCancel != nil {
		h.memoryCancel()
	}
	if h.connsCancel != nil {
		h.connsCancel()
	}
	if h.logsCancel != nil {
		h.logsCancel()
	}
	h.streamMu.Unlock()
}

// CloseSession terminates all active mux WebSocket connections authenticated with sessionToken.
func (h *StreamHub) CloseSession(sessionToken string) {
	if sessionToken == "" {
		return
	}
	h.mu.RLock()
	var victims []*muxClient
	for c := range h.clients {
		if c.sessionToken == sessionToken {
			victims = append(victims, c)
		}
	}
	h.mu.RUnlock()
	for _, c := range victims {
		c.close()
		_ = c.conn.Close()
	}
}

// CloseOtherSessions terminates all cookie-authenticated mux WebSocket connections except keepToken.
func (h *StreamHub) CloseOtherSessions(keepToken string) {
	h.mu.RLock()
	var victims []*muxClient
	for c := range h.clients {
		if c.sessionToken != "" && c.sessionToken != keepToken {
			victims = append(victims, c)
		}
	}
	h.mu.RUnlock()
	for _, c := range victims {
		c.close()
		_ = c.conn.Close()
	}
}

func (h *StreamHub) ServeMuxWS(w http.ResponseWriter, r *http.Request) {
	h.ServeMuxWSWithSession(w, r, "")
}

func (h *StreamHub) ServeMuxWSWithSession(w http.ResponseWriter, r *http.Request, sessionToken string) {
	h.mu.RLock()
	tooMany := len(h.clients) >= maxWSClients
	h.mu.RUnlock()
	if tooMany {
		http.Error(w, "Too many active WebSocket clients", http.StatusServiceUnavailable)
		return
	}

	conn, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(wsMaxReadBytes)

	client := &muxClient{
		conn:         conn,
		sendCh:       make(chan []byte, 64),
		done:         make(chan struct{}),
		sessionToken: sessionToken,
		sub:          ClientSub{Status: true},
	}

	h.mu.Lock()
	h.clients[client] = struct{}{}
	h.mu.Unlock()

	defer func() {
		h.mu.Lock()
		delete(h.clients, client)
		h.mu.Unlock()
		client.close()
		conn.Close()
		h.reconcileUpstreams()
	}()

	// Writer goroutine (exits cleanly via client.done; sendCh is never closed so concurrent broadcasts cannot panic)
	go func() {
		for {
			select {
			case <-client.done:
				return
			case msg := <-client.sendCh:
				_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if err := conn.WriteMessage(websocket.TextMessage, msg); err != nil {
					return
				}
			}
		}
	}()

	// Push initial status & Concord state immediately on connect
	h.sendStatusToClient(client)
	go h.pushConcordStateTo(client)

	// Reader loop for dynamic subscription mask updates
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		var req struct {
			Type string `json:"type"`
			ClientSub
		}
		if json.Unmarshal(data, &req) != nil || req.Type != "subscribe" {
			continue
		}
		if req.LogLevel == "" {
			req.LogLevel = "info"
		}
		prev := client.getSub()
		client.setSub(req.ClientSub)
		h.reconcileUpstreams()

		// If client just subscribed to connections and we already have a cached snapshot, send it immediately!
		if req.Connections && !prev.Connections {
			h.connMu.RLock()
			full := h.lastRawFull
			h.connMu.RUnlock()
			if len(full) > 0 {
				client.mu.Lock()
				client.sentFull = true
				client.mu.Unlock()
				client.trySend(wrapRawEnvelope("connections_full", full))
			}
		}
		if req.IncludeOutput && !prev.IncludeOutput {
			h.sendStatusToClient(client)
		}
	}
}

func (h *StreamHub) reconcileUpstreams() {
	h.mu.RLock()
	needTraffic, needMemory, needConns, needLogs := false, false, false, false
	desiredLogLevel := "info"
	for c := range h.clients {
		sub := c.getSub()
		if sub.Traffic {
			needTraffic = true
		}
		if sub.Memory {
			needMemory = true
		}
		if sub.Connections {
			needConns = true
		}
		if sub.Logs {
			needLogs = true
			if sub.LogLevel == "debug" {
				desiredLogLevel = "debug"
			} else if desiredLogLevel != "debug" && sub.LogLevel != "" {
				desiredLogLevel = sub.LogLevel
			}
		}
	}
	h.mu.RUnlock()

	h.streamMu.Lock()
	defer h.streamMu.Unlock()

	manage := func(need bool, cancel *context.CancelFunc, fn func(context.Context)) {
		if need && *cancel == nil {
			ctx, c := context.WithCancel(context.Background())
			*cancel = c
			go fn(ctx)
		} else if !need && *cancel != nil {
			(*cancel)()
			*cancel = nil
		}
	}

	manage(needTraffic, &h.trafficCancel, h.runTrafficUpstream)
	manage(needMemory, &h.memoryCancel, h.runMemoryUpstream)
	manage(needConns, &h.connsCancel, h.runConnectionsUpstream)

	if needLogs && (h.logsCancel == nil || h.logsLevel != desiredLogLevel) {
		if h.logsCancel != nil {
			h.logsCancel()
		}
		ctx, c := context.WithCancel(context.Background())
		h.logsCancel = c
		h.logsLevel = desiredLogLevel
		go h.runLogsUpstream(ctx, desiredLogLevel)
	} else if !needLogs && h.logsCancel != nil {
		h.logsCancel()
		h.logsCancel = nil
	}
}

func (h *StreamHub) dialUpstream(ctx context.Context, pathWithQuery string) (*websocket.Conn, error) {
	wsURL := h.concord.GetUpstreamWsBaseURL() + pathWithQuery
	hdr := http.Header{}
	if sec := h.concord.GetUpstreamSecret(); sec != "" {
		hdr.Set("Authorization", "Bearer "+sec)
	}
	dialer := websocket.Dialer{HandshakeTimeout: 4 * time.Second}
	conn, _, err := dialer.DialContext(ctx, wsURL, hdr)
	return conn, err
}

func (h *StreamHub) runTrafficUpstream(ctx context.Context) {
	for ctx.Err() == nil {
		conn, err := h.dialUpstream(ctx, "/traffic")
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(1500 * time.Millisecond):
				continue
			}
		}
		go func() {
			<-ctx.Done()
			conn.Close()
		}()
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				break
			}
			frame := wrapRawEnvelope("traffic", data)
			h.mu.RLock()
			for c := range h.clients {
				if c.getSub().Traffic {
					c.trySend(frame)
				}
			}
			h.mu.RUnlock()
		}
		conn.Close()
	}
}

func (h *StreamHub) runMemoryUpstream(ctx context.Context) {
	for ctx.Err() == nil {
		conn, err := h.dialUpstream(ctx, "/memory")
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(1500 * time.Millisecond):
				continue
			}
		}
		go func() {
			<-ctx.Done()
			conn.Close()
		}()
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				break
			}
			frame := wrapRawEnvelope("memory", data)
			h.mu.RLock()
			for c := range h.clients {
				if c.getSub().Memory {
					c.trySend(frame)
				}
			}
			h.mu.RUnlock()
		}
		conn.Close()
	}
}

// runConnectionsUpstream computes Delta frames on the server side so clients receive
// ~5KB deltas instead of ~188KB full snapshots every second (37x less bandwidth!).
func (h *StreamHub) runConnectionsUpstream(ctx context.Context) {
	for ctx.Err() == nil {
		conn, err := h.dialUpstream(ctx, "/connections")
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(1500 * time.Millisecond):
				continue
			}
		}
		go func() {
			<-ctx.Done()
			conn.Close()
		}()
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				break
			}
			h.processConnectionsFrame(data)
		}
		conn.Close()
		// Clear cached connection snapshot on upstream disconnect so clients receive a clean full snapshot after reconnect/restart
		h.connMu.Lock()
		h.lastRawFull = nil
		h.lastConnStat = make(map[string][2]int64)
		h.connMu.Unlock()
		h.mu.RLock()
		for c := range h.clients {
			c.mu.Lock()
			c.sentFull = false
			c.mu.Unlock()
		}
		h.mu.RUnlock()
	}
}

func (h *StreamHub) processConnectionsFrame(raw []byte) {
	var snap rawConnSnap
	if json.Unmarshal(raw, &snap) != nil {
		return
	}

	nextStat := make(map[string][2]int64, len(snap.Connections))
	var added []json.RawMessage
	var updated [][3]any

	h.connMu.Lock()
	prevStat := h.lastConnStat
	hasPrev := len(prevStat) > 0

	for _, itemRaw := range snap.Connections {
		var hdr connHeader
		if json.Unmarshal(itemRaw, &hdr) != nil || hdr.ID == "" {
			continue
		}
		nextStat[hdr.ID] = [2]int64{hdr.Download, hdr.Upload}
		if !hasPrev {
			continue
		}
		old, existed := prevStat[hdr.ID]
		if !existed {
			added = append(added, itemRaw)
		} else if old[0] != hdr.Download || old[1] != hdr.Upload {
			updated = append(updated, [3]any{hdr.ID, hdr.Download, hdr.Upload})
		}
	}

	var removed []string
	if hasPrev {
		for id := range prevStat {
			if _, still := nextStat[id]; !still {
				removed = append(removed, id)
			}
		}
	}

	rawCopy := append([]byte(nil), raw...)
	h.lastRawFull = rawCopy
	h.lastConnStat = nextStat
	h.connMu.Unlock()

	fullFrame := wrapRawEnvelope("connections_full", rawCopy)
	var deltaFrame []byte
	if hasPrev {
		dp := deltaPayload{
			DownloadTotal: snap.DownloadTotal,
			UploadTotal:   snap.UploadTotal,
			Added:         added,
			Removed:       removed,
			Updated:       updated,
		}
		deltaBytes, _ := json.Marshal(dp)
		deltaFrame = wrapRawEnvelope("connections_delta", deltaBytes)
	}

	h.mu.RLock()
	for c := range h.clients {
		if !c.getSub().Connections {
			continue
		}
		c.mu.Lock()
		alreadySentFull := c.sentFull
		if !alreadySentFull {
			c.sentFull = true
		}
		c.mu.Unlock()

		if !alreadySentFull || len(deltaFrame) == 0 {
			c.trySend(fullFrame)
		} else {
			c.trySend(deltaFrame)
		}
	}
	h.mu.RUnlock()
}

func (h *StreamHub) runLogsUpstream(ctx context.Context, level string) {
	for ctx.Err() == nil {
		conn, err := h.dialUpstream(ctx, "/logs?level="+url.QueryEscape(level))
		if err != nil {
			select {
			case <-ctx.Done():
				return
			case <-time.After(1500 * time.Millisecond):
				continue
			}
		}
		go func() {
			<-ctx.Done()
			conn.Close()
		}()
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				break
			}
			frame := wrapRawEnvelope("log", data)
			h.mu.RLock()
			for c := range h.clients {
				if c.getSub().Logs {
					c.trySend(frame)
				}
			}
			h.mu.RUnlock()
		}
		conn.Close()
	}
}

func (h *StreamHub) runStatusHeartbeat() {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-h.stopCh:
			return
		case <-ticker.C:
			h.mu.RLock()
			n := len(h.clients)
			h.mu.RUnlock()
			if n == 0 {
				continue
			}
			h.BroadcastStatus()
			h.BroadcastConcordState()
		}
	}
}

func (h *StreamHub) sendStatusToClient(c *muxClient) {
	if h.statusProvider == nil {
		return
	}
	sub := c.getSub()
	if !sub.Status {
		return
	}
	st := h.statusProvider(sub.IncludeOutput)
	if b, err := json.Marshal(map[string]any{"type": "status", "data": st}); err == nil {
		c.trySend(b)
	}
}

func (h *StreamHub) BroadcastStatus() {
	if h.statusProvider == nil {
		return
	}
	h.mu.RLock()
	if len(h.clients) == 0 {
		h.mu.RUnlock()
		return
	}
	clients := make([]*muxClient, 0, len(h.clients))
	needOut := false
	for c := range h.clients {
		sub := c.getSub()
		if sub.Status {
			clients = append(clients, c)
			if sub.IncludeOutput {
				needOut = true
			}
		}
	}
	h.mu.RUnlock()
	if len(clients) == 0 {
		return
	}

	plainBytes, _ := json.Marshal(map[string]any{"type": "status", "data": h.statusProvider(false)})
	var outBytes []byte
	if needOut {
		outBytes, _ = json.Marshal(map[string]any{"type": "status", "data": h.statusProvider(true)})
	}
	for _, c := range clients {
		if c.getSub().IncludeOutput && len(outBytes) > 0 {
			c.trySend(outBytes)
		} else {
			c.trySend(plainBytes)
		}
	}
}

func (h *StreamHub) BroadcastSettings(s any) {
	b, err := json.Marshal(map[string]any{"type": "settings", "data": s})
	if err != nil {
		return
	}
	h.mu.RLock()
	for c := range h.clients {
		c.trySend(b)
	}
	h.mu.RUnlock()
}

func (h *StreamHub) BroadcastCoreUpdate(st any) {
	b, err := json.Marshal(map[string]any{"type": "core_update", "data": st})
	if err != nil {
		return
	}
	h.mu.RLock()
	for c := range h.clients {
		c.trySend(b)
	}
	h.mu.RUnlock()
}

func (h *StreamHub) BroadcastAppUpdate(st any) {
	b, err := json.Marshal(map[string]any{"type": "app_update", "data": st})
	if err != nil {
		return
	}
	h.mu.RLock()
	for c := range h.clients {
		c.trySend(b)
	}
	h.mu.RUnlock()
}

func (h *StreamHub) fetchConcordStateFrame() []byte {
	base := h.concord.GetUpstreamBaseURL()
	sec := h.concord.GetUpstreamSecret()
	getJSON := func(p string) (json.RawMessage, bool) {
		req, err := http.NewRequest(http.MethodGet, base+p, nil)
		if err != nil {
			return nil, false
		}
		if sec != "" {
			req.Header.Set("Authorization", "Bearer "+sec)
		}
		resp, err := h.httpClient.Do(req)
		if err != nil || resp.StatusCode >= 400 {
			if resp != nil {
				resp.Body.Close()
			}
			return nil, false
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if err != nil {
			return nil, false
		}
		return json.RawMessage(body), true
	}

	ver, ok1 := getJSON("/version")
	cfg, ok2 := getJSON("/configs")
	connected := ok1 && ok2

	payload := map[string]any{
		"type": "concord_state",
		"data": map[string]any{
			"connected": connected,
			"version":   ver,
			"config":    cfg,
		},
	}
	b, _ := json.Marshal(payload)
	return b
}

func (h *StreamHub) pushConcordStateTo(c *muxClient) {
	frame := h.fetchConcordStateFrame()
	if len(frame) > 0 {
		c.trySend(frame)
	}
}

func (h *StreamHub) BroadcastConcordState() {
	h.mu.RLock()
	n := len(h.clients)
	h.mu.RUnlock()
	if n == 0 {
		return
	}
	frame := h.fetchConcordStateFrame()
	h.mu.RLock()
	for c := range h.clients {
		c.trySend(frame)
	}
	h.mu.RUnlock()
}

// ServeLegacyConcordWS handles direct /api/concord/* WebSocket passthrough for backward compatibility.
func (h *StreamHub) ServeLegacyConcordWS(w http.ResponseWriter, r *http.Request) {
	if h.legacyWSUsed.Add(1) > maxWSClients {
		h.legacyWSUsed.Add(-1)
		http.Error(w, "Too many active WebSocket clients", http.StatusServiceUnavailable)
		return
	}
	defer h.legacyWSUsed.Add(-1)

	clientConn, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	clientConn.SetReadLimit(wsMaxReadBytes)
	defer clientConn.Close()

	trimmed := strings.TrimPrefix(r.URL.Path, "/api/concord")
	if trimmed == "" {
		trimmed = "/"
	}
	q := r.URL.Query()
	q.Del("web_token")
	rawQuery := q.Encode()
	if rawQuery != "" {
		trimmed += "?" + rawQuery
	}

	upConn, err := h.dialUpstream(r.Context(), trimmed)
	if err != nil {
		_ = clientConn.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseInternalServerErr, "Concord WebSocket unavailable"))
		return
	}
	defer upConn.Close()

	done := make(chan struct{}, 2)
	go func() {
		defer func() { done <- struct{}{} }()
		for {
			mt, data, err := upConn.ReadMessage()
			if err != nil {
				return
			}
			if err := clientConn.WriteMessage(mt, data); err != nil {
				return
			}
		}
	}()
	go func() {
		defer func() { done <- struct{}{} }()
		for {
			mt, data, err := clientConn.ReadMessage()
			if err != nil {
				return
			}
			if err := upConn.WriteMessage(mt, data); err != nil {
				return
			}
		}
	}()
	<-done
}

func wrapRawEnvelope(msgType string, rawJSON []byte) []byte {
	// Zero extra JSON parsing/re-encoding of raw upstream frames!
	out := make([]byte, 0, len(msgType)+len(rawJSON)+24)
	out = append(out, `{"type":"`...)
	out = append(out, msgType...)
	out = append(out, `","data":`...)
	out = append(out, rawJSON...)
	out = append(out, '}')
	return out
}
