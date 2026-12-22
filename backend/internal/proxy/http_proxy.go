package proxy

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/frankie1024/concord-webui/backend/internal/concord"
)

var gzipPool = sync.Pool{
	New: func() any {
		gw, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return gw
	},
}

// NewConcordHTTPProxy builds a zero-copy Keep-Alive reverse proxy to Concord REST API.
// Unlike Express, request bodies are streamed directly without JSON parse/re-stringify!
func NewConcordHTTPProxy(cm *concord.Manager) http.Handler {
	transport := &http.Transport{
		MaxIdleConns:        64,
		MaxIdleConnsPerHost: 64,
		IdleConnTimeout:     90 * time.Second,
		DisableCompression:  true,
	}

	rp := &httputil.ReverseProxy{
		Transport: transport,
		Director: func(req *http.Request) {
			host, port := cm.GetUpstreamHostPort()
			req.URL.Scheme = "http"
			req.URL.Host = fmt.Sprintf("%s:%d", host, port)
			req.Host = req.URL.Host

			trimmed := strings.TrimPrefix(req.URL.Path, "/api/concord")
			if trimmed == "" {
				trimmed = "/"
			}
			req.URL.Path = trimmed
			if req.URL.RawPath != "" {
				rawTrimmed := strings.TrimPrefix(req.URL.RawPath, "/api/concord")
				if rawTrimmed == "" {
					rawTrimmed = "/"
				}
				req.URL.RawPath = rawTrimmed
			}

			if req.URL.RawQuery != "" {
				q, err := url.ParseQuery(req.URL.RawQuery)
				if err == nil && q.Has("web_token") {
					q.Del("web_token")
					req.URL.RawQuery = q.Encode()
				}
			}

			req.Header.Del("Authorization")
			if sec := cm.GetUpstreamSecret(); sec != "" {
				req.Header.Set("Authorization", "Bearer "+sec)
			}
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(map[string]string{
				"error":   "CONCORD_UNREACHABLE",
				"message": fmt.Sprintf("Cannot reach Concord core at %s: %v", cm.GetUpstreamBaseURL(), err),
			})
		},
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Compress large JSON responses (/rules, /proxies, /providers/*) with fast gzip(L1)
		if r.Method == http.MethodGet && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			gzw := &selectiveGzipWriter{ResponseWriter: w}
			defer gzw.Close()
			rp.ServeHTTP(gzw, r)
			return
		}
		rp.ServeHTTP(w, r)
	})
}

// selectiveGzipWriter buffers only up to 2KB before deciding whether to compress;
// tiny responses (<2KB) pass uncompressed with zero overhead, while large JSON
// (/rules 1.6MB -> 112KB, /proxies 64KB -> 4KB) stream through pooled gzip(BestSpeed)!
type selectiveGzipWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
	decided     bool
	useGzip     bool
	gw          *gzip.Writer
	buf         []byte
}

const gzipThreshold = 2048

func (w *selectiveGzipWriter) WriteHeader(code int) {
	if w.wroteHeader {
		return
	}
	w.status = code
	w.wroteHeader = true
}

func (w *selectiveGzipWriter) shouldCompress() bool {
	if w.status == http.StatusNoContent || w.status == http.StatusNotModified {
		return false
	}
	if w.Header().Get("Content-Encoding") != "" {
		return false
	}
	ct := strings.ToLower(w.Header().Get("Content-Type"))
	return strings.Contains(ct, "json") || strings.Contains(ct, "text/") || strings.Contains(ct, "yaml")
}

func (w *selectiveGzipWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.status = http.StatusOK
		w.wroteHeader = true
	}
	if !w.decided {
		if !w.shouldCompress() {
			w.decided = true
			w.ResponseWriter.WriteHeader(w.status)
			return w.ResponseWriter.Write(p)
		}
		w.buf = append(w.buf, p...)
		if len(w.buf) < gzipThreshold {
			return len(p), nil
		}
		w.decided = true
		w.useGzip = true
		w.Header().Del("Content-Length")
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Add("Vary", "Accept-Encoding")
		w.ResponseWriter.WriteHeader(w.status)
		gw := gzipPool.Get().(*gzip.Writer)
		gw.Reset(w.ResponseWriter)
		w.gw = gw
		_, err := w.gw.Write(w.buf)
		w.buf = nil
		if err != nil {
			return 0, err
		}
		return len(p), nil
	}
	if w.useGzip && w.gw != nil {
		return w.gw.Write(p)
	}
	return w.ResponseWriter.Write(p)
}

func (w *selectiveGzipWriter) Flush() {
	if !w.decided {
		return
	}
	if w.useGzip && w.gw != nil {
		_ = w.gw.Flush()
	}
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *selectiveGzipWriter) Close() {
	if !w.decided {
		if w.wroteHeader {
			w.ResponseWriter.WriteHeader(w.status)
		}
		if len(w.buf) > 0 {
			_, _ = w.ResponseWriter.Write(w.buf)
		}
		return
	}
	if w.useGzip && w.gw != nil {
		_ = w.gw.Close()
		w.gw.Reset(io.Discard)
		gzipPool.Put(w.gw)
		w.gw = nil
	}
}
