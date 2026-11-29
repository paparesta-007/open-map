package httpapi

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"errors"
	"net"
	"net/http"
	"regexp"
	"strings"

	"github.com/andybalholm/brotli"
)

var (
	reVehicleRoute = regexp.MustCompile(`^/api/vehicles/[^/]+/route$`)
	reStopArrivals = regexp.MustCompile(`^/api/stops/[^/]+/arrivals$`)
	reAirportBoard = regexp.MustCompile(`^/api/airports/[^/]+/board$`)
)

func parseAllowedOrigins(raw string) (allowAll bool, allowed map[string]struct{}) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		trimmed = "http://localhost:5173"
	}
	if trimmed == "*" {
		return true, nil
	}
	allowed = make(map[string]struct{})
	for _, part := range strings.Split(trimmed, ",") {
		o := strings.TrimSpace(part)
		if o != "" {
			allowed[o] = struct{}{}
		}
	}
	return false, allowed
}

func appendVary(h http.Header, token string) {
	existing := h.Values("Vary")
	var parts []string
	seen := make(map[string]struct{})
	for _, val := range existing {
		for _, p := range strings.Split(val, ",") {
			t := strings.TrimSpace(p)
			if t == "" {
				continue
			}
			low := strings.ToLower(t)
			if _, ok := seen[low]; !ok {
				seen[low] = struct{}{}
				parts = append(parts, t)
			}
		}
	}
	if _, ok := seen[strings.ToLower(token)]; !ok {
		parts = append(parts, token)
	}
	if len(parts) > 0 {
		h.Set("Vary", strings.Join(parts, ", "))
	}
}

// CORSMiddleware enforces CORS_ORIGIN matching and handles OPTIONS preflight requests.
func CORSMiddleware(corsOrigin string, next http.Handler) http.Handler {
	allowAll, allowed := parseAllowedOrigins(corsOrigin)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		originAllowed := allowAll
		if allowAll {
			w.Header().Set("Access-Control-Allow-Origin", "*")
		} else {
			appendVary(w.Header(), "Origin")
			if origin != "" {
				if _, ok := allowed[origin]; ok {
					originAllowed = true
					w.Header().Set("Access-Control-Allow-Origin", origin)
				}
			}
		}

		if r.Method == http.MethodOptions {
			if originAllowed || origin == "" {
				w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
				reqHeaders := r.Header.Get("Access-Control-Request-Headers")
				if reqHeaders != "" {
					w.Header().Set("Access-Control-Allow-Headers", reqHeaders)
				} else {
					w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
				}
				w.Header().Set("Access-Control-Max-Age", "86400")
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}

		next.ServeHTTP(w, r)
	})
}

func swrCacheControlFor(urlPath string) string {
	switch urlPath {
	case "/api/stops/bbox",
		"/api/airports/bbox",
		"/api/lines/shape",
		"/api/lines/area",
		"/api/lines/bbox",
		"/api/lines/timetable":
		return "public, max-age=300, stale-while-revalidate=3600"
	case "/api/search",
		"/api/parkings/bbox",
		"/api/fuel/bbox",
		"/api/micromobility/bbox",
		"/api/everyday/bbox",
		"/api/webcams/bbox":
		return "public, max-age=60, stale-while-revalidate=300"
	case "/api/trips/status":
		return "public, max-age=10, stale-while-revalidate=30"
	}
	if reVehicleRoute.MatchString(urlPath) ||
		reStopArrivals.MatchString(urlPath) ||
		reAirportBoard.MatchString(urlPath) {
		return "public, max-age=10, stale-while-revalidate=30"
	}
	return ""
}

type bufferedResponseWriter struct {
	header      http.Header
	body        bytes.Buffer
	statusCode  int
	wroteHeader bool
}

func newBufferedResponseWriter() *bufferedResponseWriter {
	return &bufferedResponseWriter{
		header:     make(http.Header),
		statusCode: http.StatusOK,
	}
}

func (bw *bufferedResponseWriter) Header() http.Header {
	return bw.header
}

func (bw *bufferedResponseWriter) WriteHeader(code int) {
	if bw.wroteHeader {
		return
	}
	bw.statusCode = code
	bw.wroteHeader = true
}

func (bw *bufferedResponseWriter) Write(p []byte) (int, error) {
	if !bw.wroteHeader {
		bw.wroteHeader = true
	}
	return bw.body.Write(p)
}

func (bw *bufferedResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return nil, nil, errors.New("hijack not supported on buffered response writer")
}

func isWebSocketUpgrade(r *http.Request) bool {
	if r.URL.Path == "/ws" {
		return true
	}
	if strings.EqualFold(r.Header.Get("Upgrade"), "websocket") {
		return true
	}
	return strings.Contains(strings.ToLower(r.Header.Get("Connection")), "upgrade")
}

func acceptEncodingTokens(headerVal string) (wantsBrotli, wantsGzip bool) {
	for _, part := range strings.Split(strings.ToLower(headerVal), ",") {
		segs := strings.Split(part, ";")
		tok := strings.TrimSpace(segs[0])
		disabled := false
		for _, param := range segs[1:] {
			p := strings.ReplaceAll(strings.TrimSpace(param), " ", "")
			if p == "q=0" || p == "q=0.0" || p == "q=0.00" || p == "q=0.000" {
				disabled = true
				break
			}
		}
		if disabled {
			continue
		}
		switch tok {
		case "br":
			wantsBrotli = true
		case "gzip":
			wantsGzip = true
		}
	}
	return wantsBrotli, wantsGzip
}

// OptimizationMiddleware applies Cloudflare SWR Cache-Control headers and Brotli/Gzip compression
// for JSON/text responses >= 1024 bytes, bypassing WebSocket upgrades on /ws.
func OptimizationMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isWebSocketUpgrade(r) {
			next.ServeHTTP(w, r)
			return
		}

		bw := newBufferedResponseWriter()
		next.ServeHTTP(bw, r)

		urlPath := r.URL.EscapedPath()
		if urlPath == "" {
			urlPath = r.URL.Path
		}
		if r.Method == http.MethodGet && bw.statusCode == http.StatusOK && bw.header.Get("Cache-Control") == "" {
			if cc := swrCacheControlFor(urlPath); cc != "" {
				bw.header.Set("Cache-Control", cc)
			}
		}

		// Merge handler headers onto outer ResponseWriter (preserving outer Vary tokens).
		for k, vals := range bw.header {
			if strings.EqualFold(k, "Vary") {
				for _, v := range vals {
					for _, tok := range strings.Split(v, ",") {
						t := strings.TrimSpace(tok)
						if t != "" {
							appendVary(w.Header(), t)
						}
					}
				}
				continue
			}
			w.Header()[k] = append([]string(nil), vals...)
		}

		raw := bw.body.Bytes()
		wantsBrotli, wantsGzip := acceptEncodingTokens(r.Header.Get("Accept-Encoding"))
		contentType := strings.ToLower(w.Header().Get("Content-Type"))
		isCompressible := strings.Contains(contentType, "application/json") ||
			strings.Contains(contentType, "text/") ||
			contentType == ""

		if (wantsBrotli || wantsGzip) &&
			w.Header().Get("Content-Encoding") == "" &&
			isCompressible &&
			len(raw) >= 1024 {

			var compBuf bytes.Buffer
			if wantsBrotli {
				zw := brotli.NewWriterLevel(&compBuf, 4)
				_, wErr := zw.Write(raw)
				cErr := zw.Close()
				if wErr == nil && cErr == nil {
					w.Header().Set("Content-Encoding", "br")
					appendVary(w.Header(), "Accept-Encoding")
					w.Header().Del("Content-Length")
					w.WriteHeader(bw.statusCode)
					_, _ = w.Write(compBuf.Bytes())
					return
				}
			} else if wantsGzip {
				gw, err := gzip.NewWriterLevel(&compBuf, 6)
				if err == nil {
					_, wErr := gw.Write(raw)
					cErr := gw.Close()
					if wErr == nil && cErr == nil {
						w.Header().Set("Content-Encoding", "gzip")
						appendVary(w.Header(), "Accept-Encoding")
						w.Header().Del("Content-Length")
						w.WriteHeader(bw.statusCode)
						_, _ = w.Write(compBuf.Bytes())
						return
					}
				}
			}
		}

		w.WriteHeader(bw.statusCode)
		if len(raw) > 0 {
			_, _ = w.Write(raw)
		}
	})
}
