package gtfs

import (
	"archive/zip"
	"bufio"
	"bytes"
	"compress/flate"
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
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	defaultSmallZipThresholdBytes int64  = 8_000_000
	defaultMaxFullBufferBytes     int64  = 32_000_000
	defaultMaxDiskZipBytes        int64  = 350_000_000
	defaultMaxEntryBytes          uint64 = 45_000_000
	defaultSmallZipCacheTTL              = 45 * time.Second
	defaultDiskZipCacheTTL               = 30 * time.Hour
	rangeTailBytes                int64  = 131_072
	rangeReadAheadBytes           int64  = 512 * 1024
)

// ZipLoaderOptions configures HTTP fetching, streaming extraction, and local disk caching.
type ZipLoaderOptions struct {
	CacheDir               string
	DisableDiskCache       bool
	DiskCacheTTL           time.Duration
	HTTPClient             *http.Client
	SmallZipThresholdBytes int64
	MaxFullBufferBytes     int64
	MaxDiskZipBytes        int64
	MaxEntryBytes          uint64
}

type smallZipCacheEntry struct {
	data      []byte
	expiresAt time.Time
}

type cachedZipMeta struct {
	URL          string `json:"url"`
	ETag         string `json:"etag,omitempty"`
	LastModified string `json:"lastModified,omitempty"`
	SavedAtMs    int64  `json:"savedAtMs"`
}

// ZipLoader selectively extracts static GTFS files and streams huge entries (such as stop_times.txt)
// using stdlib archive/zip, HTTP 206 Range requests, HTTP 200 disk fallback, and .cache/gtfs disk caching.
type ZipLoader struct {
	cacheDir           string
	diskCacheEnabled   bool
	diskCacheTTL       time.Duration
	httpClient         *http.Client
	smallZipThreshold  int64
	maxFullBufferBytes int64
	maxDiskZipBytes    int64
	maxEntryBytes      uint64

	mu            sync.Mutex
	smallZipCache map[string]smallZipCacheEntry
	smallZipOrder []string
}

// NewZipLoader creates a ZipLoader with sensible defaults (.cache/gtfs disk cache, 350 MB safety cap).
func NewZipLoader(opts ZipLoaderOptions) *ZipLoader {
	cacheDir := strings.TrimSpace(opts.CacheDir)
	if cacheDir == "" {
		cacheDir = strings.TrimSpace(os.Getenv("GTFS_CACHE_DIR"))
	}
	if cacheDir == "" {
		cacheDir = filepath.Join(".", ".cache", "gtfs")
	}

	ttl := opts.DiskCacheTTL
	if ttl <= 0 {
		ttl = defaultDiskZipCacheTTL
	}
	smallThresh := opts.SmallZipThresholdBytes
	if smallThresh <= 0 {
		smallThresh = defaultSmallZipThresholdBytes
	}
	maxBuf := opts.MaxFullBufferBytes
	if maxBuf <= 0 {
		maxBuf = defaultMaxFullBufferBytes
	}
	maxDisk := opts.MaxDiskZipBytes
	if maxDisk <= 0 {
		maxDisk = defaultMaxDiskZipBytes
	}
	maxEntry := opts.MaxEntryBytes
	if maxEntry == 0 {
		maxEntry = defaultMaxEntryBytes
	}
	client := opts.HTTPClient
	if client == nil {
		client = &http.Client{}
	}

	return &ZipLoader{
		cacheDir:           cacheDir,
		diskCacheEnabled:   !opts.DisableDiskCache,
		diskCacheTTL:       ttl,
		httpClient:         client,
		smallZipThreshold:  smallThresh,
		maxFullBufferBytes: maxBuf,
		maxDiskZipBytes:    maxDisk,
		maxEntryBytes:      maxEntry,
		smallZipCache:      make(map[string]smallZipCacheEntry, 2),
	}
}

// HashURLKey computes the deterministic 16-hex-char storage key matching TS `url_<sha256[:16]>`.
func HashURLKey(rawURL string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(rawURL)))
	return "url_" + hex.EncodeToString(sum[:])[:16]
}

// CacheZipPath returns the disk cache archive path for rawURL inside CacheDir.
func (l *ZipLoader) CacheZipPath(rawURL string) string {
	return filepath.Join(l.cacheDir, HashURLKey(rawURL), "archive.zip")
}

func (l *ZipLoader) cacheMetaPath(rawURL string) string {
	return filepath.Join(l.cacheDir, HashURLKey(rawURL), "archive.meta.json")
}

// Invalidate removes any cached in-memory or disk ZIP entries for rawURL.
func (l *ZipLoader) Invalidate(rawURL string) {
	l.mu.Lock()
	delete(l.smallZipCache, rawURL)
	kept := l.smallZipOrder[:0]
	for _, k := range l.smallZipOrder {
		if k != rawURL {
			kept = append(kept, k)
		}
	}
	l.smallZipOrder = kept
	l.mu.Unlock()

	if l.cacheDir != "" {
		_ = os.Remove(l.CacheZipPath(rawURL))
		_ = os.Remove(l.cacheMetaPath(rawURL))
	}
}

func (l *ZipLoader) getCachedSmallZip(rawURL string) []byte {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	kept := l.smallZipOrder[:0]
	for _, k := range l.smallZipOrder {
		ent, ok := l.smallZipCache[k]
		if !ok || !ent.expiresAt.After(now) {
			delete(l.smallZipCache, k)
			continue
		}
		kept = append(kept, k)
	}
	l.smallZipOrder = kept
	if ent, ok := l.smallZipCache[rawURL]; ok {
		return ent.data
	}
	return nil
}

func (l *ZipLoader) popCachedSmallZip(rawURL string) []byte {
	l.mu.Lock()
	defer l.mu.Unlock()
	ent, ok := l.smallZipCache[rawURL]
	if !ok {
		return nil
	}
	delete(l.smallZipCache, rawURL)
	if !ent.expiresAt.After(time.Now()) {
		return nil
	}
	return ent.data
}

func (l *ZipLoader) setCachedSmallZip(rawURL string, data []byte) {
	if int64(len(data)) > l.smallZipThreshold {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, exists := l.smallZipCache[rawURL]; !exists {
		for len(l.smallZipCache) >= 2 && len(l.smallZipOrder) > 0 {
			oldest := l.smallZipOrder[0]
			l.smallZipOrder = l.smallZipOrder[1:]
			delete(l.smallZipCache, oldest)
		}
		l.smallZipOrder = append(l.smallZipOrder, rawURL)
	}
	l.smallZipCache[rawURL] = smallZipCacheEntry{
		data:      data,
		expiresAt: time.Now().Add(defaultSmallZipCacheTTL),
	}
}

func (l *ZipLoader) loadFreshDiskZip(rawURL string) (*os.File, int64, bool) {
	if !l.diskCacheEnabled || l.cacheDir == "" || l.diskCacheTTL <= 0 {
		return nil, 0, false
	}
	zipPath := l.CacheZipPath(rawURL)
	metaBytes, err := os.ReadFile(l.cacheMetaPath(rawURL))
	if err != nil {
		return nil, 0, false
	}
	var meta cachedZipMeta
	if err := json.Unmarshal(metaBytes, &meta); err != nil {
		return nil, 0, false
	}
	if meta.URL != rawURL || meta.SavedAtMs <= 0 {
		return nil, 0, false
	}
	if time.Since(time.UnixMilli(meta.SavedAtMs)) > l.diskCacheTTL {
		return nil, 0, false
	}
	f, err := os.Open(zipPath)
	if err != nil {
		return nil, 0, false
	}
	st, err := f.Stat()
	if err != nil || st.Size() < 22 {
		_ = f.Close()
		return nil, 0, false
	}
	return f, st.Size(), true
}

func (l *ZipLoader) persistDiskZipBytes(rawURL string, data []byte, etag, lastModified string) {
	if !l.diskCacheEnabled || l.cacheDir == "" || int64(len(data)) == 0 {
		return
	}
	zipPath := l.CacheZipPath(rawURL)
	dir := filepath.Dir(zipPath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	tmpPath := fmt.Sprintf("%s.tmp_%d_%d", zipPath, os.Getpid(), time.Now().UnixNano())
	if err := os.WriteFile(tmpPath, data, 0o644); err != nil {
		_ = os.Remove(tmpPath)
		return
	}
	_ = os.Rename(tmpPath, zipPath)

	meta := cachedZipMeta{
		URL:          rawURL,
		ETag:         etag,
		LastModified: lastModified,
		SavedAtMs:    time.Now().UnixMilli(),
	}
	if rawMeta, err := json.Marshal(meta); err == nil {
		_ = os.WriteFile(l.cacheMetaPath(rawURL), rawMeta, 0o644)
	}
}

func (l *ZipLoader) persistDiskZipFile(rawURL, srcPath, etag, lastModified string) {
	if !l.diskCacheEnabled || l.cacheDir == "" {
		return
	}
	zipPath := l.CacheZipPath(rawURL)
	dir := filepath.Dir(zipPath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	if err := os.Rename(srcPath, zipPath); err != nil {
		_ = os.Remove(srcPath)
		return
	}
	meta := cachedZipMeta{
		URL:          rawURL,
		ETag:         etag,
		LastModified: lastModified,
		SavedAtMs:    time.Now().UnixMilli(),
	}
	if rawMeta, err := json.Marshal(meta); err == nil {
		_ = os.WriteFile(l.cacheMetaPath(rawURL), rawMeta, 0o644)
	}
}

// ExtractFromZipBytes extracts wanted entry base names from an in-memory ZIP byte slice.
func ExtractFromZipBytes(zipBytes []byte, wantedNames map[string]struct{}) (map[string]string, error) {
	return ExtractFromZipReaderAt(bytes.NewReader(zipBytes), int64(len(zipBytes)), wantedNames, defaultMaxEntryBytes)
}

// ExtractFromZipReaderAt uses stdlib archive/zip to extract only wanted entry base names.
func ExtractFromZipReaderAt(
	r io.ReaderAt,
	size int64,
	wantedNames map[string]struct{},
	maxEntryBytes uint64,
) (map[string]string, error) {
	zr, err := zip.NewReader(r, size)
	if err != nil {
		return nil, err
	}
	if maxEntryBytes == 0 {
		maxEntryBytes = defaultMaxEntryBytes
	}
	result := make(map[string]string, len(wantedNames))
	for _, f := range zr.File {
		if strings.HasSuffix(f.Name, "/") {
			continue
		}
		baseName := zipEntryBaseName(f.Name)
		if _, wanted := wantedNames[baseName]; !wanted {
			continue
		}
		if f.UncompressedSize64 > maxEntryBytes {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(rc, int64(maxEntryBytes)+1))
		_ = rc.Close()
		if readErr != nil || uint64(len(data)) > maxEntryBytes {
			continue
		}
		result[baseName] = DecodeSmartText(data)
	}
	return result, nil
}

func zipEntryBaseName(raw string) string {
	norm := strings.ReplaceAll(raw, "\\", "/")
	return path.Base(norm)
}

func resolveLocalFilePath(rawURL string) (string, bool) {
	if strings.HasPrefix(rawURL, "http://") || strings.HasPrefix(rawURL, "https://") {
		return "", false
	}
	if strings.HasPrefix(rawURL, "file://") {
		u, err := url.Parse(rawURL)
		if err != nil {
			return "", false
		}
		p := u.Path
		if len(p) >= 3 && p[0] == '/' && p[2] == ':' {
			p = p[1:]
		}
		return filepath.FromSlash(p), true
	}
	return rawURL, true
}

func buildWantedSet(wantedFiles []string) map[string]struct{} {
	set := make(map[string]struct{}, len(wantedFiles))
	for _, f := range wantedFiles {
		trimmed := strings.TrimSpace(f)
		if trimmed != "" {
			set[trimmed] = struct{}{}
		}
	}
	return set
}

// FetchSelectiveZipEntries downloads only the wanted entries from a remote or local GTFS ZIP archive.
func (l *ZipLoader) FetchSelectiveZipEntries(
	ctx context.Context,
	rawURL string,
	wantedFiles []string,
	headers map[string]string,
	timeout time.Duration,
) (map[string]string, error) {
	return l.fetchSelectiveZipEntries(ctx, rawURL, wantedFiles, headers, timeout, false)
}

// FetchSelectiveZipEntriesFresh bypasses in-memory/disk ZIP caches and fetches fresh entries.
func (l *ZipLoader) FetchSelectiveZipEntriesFresh(
	ctx context.Context,
	rawURL string,
	wantedFiles []string,
	headers map[string]string,
	timeout time.Duration,
) (map[string]string, error) {
	return l.fetchSelectiveZipEntries(ctx, rawURL, wantedFiles, headers, timeout, true)
}

func (l *ZipLoader) fetchSelectiveZipEntries(
	ctx context.Context,
	rawURL string,
	wantedFiles []string,
	headers map[string]string,
	timeout time.Duration,
	forceRefresh bool,
) (map[string]string, error) {
	wanted := buildWantedSet(wantedFiles)
	if len(wanted) == 0 {
		return map[string]string{}, nil
	}

	if localPath, isLocal := resolveLocalFilePath(rawURL); isLocal {
		f, err := os.Open(localPath)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil {
			return nil, err
		}
		return ExtractFromZipReaderAt(f, st.Size(), wanted, l.maxEntryBytes)
	}

	if !forceRefresh {
		if cached := l.getCachedSmallZip(rawURL); cached != nil {
			return ExtractFromZipReaderAt(bytes.NewReader(cached), int64(len(cached)), wanted, l.maxEntryBytes)
		}
		if f, size, ok := l.loadFreshDiskZip(rawURL); ok {
			defer f.Close()
			if res, err := ExtractFromZipReaderAt(f, size, wanted, l.maxEntryBytes); err == nil && len(res) > 0 {
				return res, nil
			}
		}
	}

	if timeout <= 0 {
		timeout = 20 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	// Probe byte 0 to detect HTTP 206 Range support and total archive size.
	probeResp, err := l.doRequest(reqCtx, rawURL, headers, "bytes=0-0")
	if err == nil {
		if probeResp.StatusCode == http.StatusPartialContent {
			totalSize, okSize := parseTotalSizeFromContentRange(probeResp.Header.Get("Content-Range"))
			_, _ = io.Copy(io.Discard, io.LimitReader(probeResp.Body, 64))
			_ = probeResp.Body.Close()

			if okSize && totalSize > 22 {
				if totalSize <= l.smallZipThreshold {
					fullBuf, etag, lm, fetchErr := l.fetchFullToMemory(reqCtx, rawURL, headers)
					if fetchErr == nil && len(fullBuf) > 0 {
						l.setCachedSmallZip(rawURL, fullBuf)
						l.persistDiskZipBytes(rawURL, fullBuf, etag, lm)
						return ExtractFromZipReaderAt(bytes.NewReader(fullBuf), int64(len(fullBuf)), wanted, l.maxEntryBytes)
					}
				}
				if res, rangeErr := l.fetchViaHTTPRanges(reqCtx, rawURL, totalSize, wanted, headers); rangeErr == nil && len(res) > 0 {
					return res, nil
				}
			}
		} else if probeResp.StatusCode == http.StatusOK {
			// Server ignored Range and returned full 200 stream; consume once instead of re-requesting.
			res, consumeErr := l.consumeHTTP200Response(probeResp, rawURL, wanted)
			_ = probeResp.Body.Close()
			if consumeErr == nil && len(res) > 0 {
				return res, nil
			}
		} else {
			status := probeResp.StatusCode
			_, _ = io.Copy(io.Discard, io.LimitReader(probeResp.Body, 1024))
			_ = probeResp.Body.Close()
			if status == http.StatusForbidden || status == http.StatusTooManyRequests || status == http.StatusServiceUnavailable {
				select {
				case <-reqCtx.Done():
					return nil, reqCtx.Err()
				case <-time.After(900 * time.Millisecond):
				}
			}
		}
	}

	// Clean single GET fallback (covers servers rejecting Range or large non-Range 200 archives).
	fallbackTimeout := timeout
	if fallbackTimeout < 90*time.Second {
		fallbackTimeout = 90 * time.Second
	}
	fbCtx, fbCancel := context.WithTimeout(ctx, fallbackTimeout)
	defer fbCancel()

	resp, err := l.doRequest(fbCtx, rawURL, headers, "")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("unexpected HTTP status %d fetching %s", resp.StatusCode, rawURL)
	}
	return l.consumeHTTP200Response(resp, rawURL, wanted)
}

// StreamZipEntryLines streams a single possibly huge ZIP entry (such as stop_times.txt) line by line
// without buffering the entire uncompressed entry in memory.
func (l *ZipLoader) StreamZipEntryLines(
	ctx context.Context,
	rawURL string,
	entryName string,
	headers map[string]string,
	timeout time.Duration,
	forceRefresh bool,
	onLine func(line string, lineIndex int) bool,
) error {
	if onLine == nil {
		return nil
	}
	targetBase := zipEntryBaseName(entryName)

	if localPath, isLocal := resolveLocalFilePath(rawURL); isLocal {
		f, err := os.Open(localPath)
		if err != nil {
			return err
		}
		defer f.Close()
		st, err := f.Stat()
		if err != nil {
			return err
		}
		return streamEntryFromReaderAt(f, st.Size(), targetBase, onLine)
	}

	if !forceRefresh {
		if cached := l.popCachedSmallZip(rawURL); cached != nil {
			return streamEntryFromReaderAt(bytes.NewReader(cached), int64(len(cached)), targetBase, onLine)
		}
		if f, size, ok := l.loadFreshDiskZip(rawURL); ok {
			defer f.Close()
			if err := streamEntryFromReaderAt(f, size, targetBase, onLine); err == nil {
				return nil
			}
		}
	}

	if timeout <= 0 {
		timeout = 35 * time.Second
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	probeResp, err := l.doRequest(reqCtx, rawURL, headers, "bytes=0-0")
	if err == nil {
		if probeResp.StatusCode == http.StatusPartialContent {
			totalSize, okSize := parseTotalSizeFromContentRange(probeResp.Header.Get("Content-Range"))
			_, _ = io.Copy(io.Discard, io.LimitReader(probeResp.Body, 64))
			_ = probeResp.Body.Close()

			if okSize && totalSize > 22 {
				if streamErr := l.streamViaHTTPRanges(reqCtx, rawURL, totalSize, targetBase, headers, onLine); streamErr == nil {
					return nil
				}
			}
		} else if probeResp.StatusCode == http.StatusOK {
			err = l.streamHTTP200ViaDiskOrMemory(probeResp, rawURL, targetBase, onLine)
			_ = probeResp.Body.Close()
			if err == nil {
				return nil
			}
		} else {
			status := probeResp.StatusCode
			_, _ = io.Copy(io.Discard, io.LimitReader(probeResp.Body, 1024))
			_ = probeResp.Body.Close()
			if status == http.StatusForbidden || status == http.StatusTooManyRequests || status == http.StatusServiceUnavailable {
				select {
				case <-reqCtx.Done():
					return reqCtx.Err()
				case <-time.After(900 * time.Millisecond):
				}
			}
		}
	}

	fbTimeout := timeout
	if fbTimeout < 90*time.Second {
		fbTimeout = 90 * time.Second
	}
	fbCtx, fbCancel := context.WithTimeout(ctx, fbTimeout)
	defer fbCancel()

	resp, err := l.doRequest(fbCtx, rawURL, headers, "")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("unexpected HTTP status %d streaming %s", resp.StatusCode, rawURL)
	}
	return l.streamHTTP200ViaDiskOrMemory(resp, rawURL, targetBase, onLine)
}

func (l *ZipLoader) doRequest(
	ctx context.Context,
	rawURL string,
	headers map[string]string,
	rangeHeader string,
) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "GlobalTransit3D/1.0")
	for k, v := range headers {
		if k != "" {
			req.Header.Set(k, v)
		}
	}
	if rangeHeader != "" {
		req.Header.Set("Range", rangeHeader)
	}
	return l.httpClient.Do(req)
}

func parseTotalSizeFromContentRange(header string) (int64, bool) {
	slash := strings.LastIndexByte(header, '/')
	if slash < 0 || slash+1 >= len(header) {
		return 0, false
	}
	totalStr := strings.TrimSpace(header[slash+1:])
	if totalStr == "*" {
		return 0, false
	}
	total, err := strconv.ParseInt(totalStr, 10, 64)
	if err != nil || total <= 0 {
		return 0, false
	}
	return total, true
}

func (l *ZipLoader) fetchFullToMemory(
	ctx context.Context,
	rawURL string,
	headers map[string]string,
) ([]byte, string, string, error) {
	resp, err := l.doRequest(ctx, rawURL, headers, "")
	if err != nil {
		return nil, "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", "", fmt.Errorf("unexpected HTTP status %d", resp.StatusCode)
	}
	if resp.ContentLength > l.maxFullBufferBytes {
		return nil, "", "", errors.New("archive exceeds memory buffer cap")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, l.maxFullBufferBytes+1))
	if err != nil {
		return nil, "", "", err
	}
	if int64(len(data)) > l.maxFullBufferBytes {
		return nil, "", "", errors.New("archive exceeds memory buffer cap")
	}
	return data, resp.Header.Get("ETag"), resp.Header.Get("Last-Modified"), nil
}

func (l *ZipLoader) downloadResponseToTempFile(resp *http.Response) (string, int64, error) {
	if resp.ContentLength > l.maxDiskZipBytes {
		return "", 0, fmt.Errorf("ZIP exceeds %d byte cap", l.maxDiskZipBytes)
	}
	tmpDir := os.TempDir()
	if l.diskCacheEnabled && l.cacheDir != "" {
		if err := os.MkdirAll(l.cacheDir, 0o755); err == nil {
			tmpDir = l.cacheDir
		}
	}
	tmpFile, err := os.CreateTemp(tmpDir, "gtfs_dl_*.zip")
	if err != nil {
		return "", 0, err
	}
	tmpPath := tmpFile.Name()
	cleanup := true
	defer func() {
		_ = tmpFile.Close()
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	written, err := io.Copy(tmpFile, io.LimitReader(resp.Body, l.maxDiskZipBytes+1))
	if err != nil {
		return "", 0, err
	}
	if written > l.maxDiskZipBytes {
		return "", 0, fmt.Errorf("ZIP exceeds %d byte cap", l.maxDiskZipBytes)
	}
	cleanup = false
	return tmpPath, written, nil
}

func (l *ZipLoader) consumeHTTP200Response(
	resp *http.Response,
	rawURL string,
	wanted map[string]struct{},
) (map[string]string, error) {
	etag := resp.Header.Get("ETag")
	lm := resp.Header.Get("Last-Modified")

	if resp.ContentLength >= 0 && resp.ContentLength <= l.maxFullBufferBytes {
		data, err := io.ReadAll(io.LimitReader(resp.Body, l.maxFullBufferBytes+1))
		if err != nil {
			return nil, err
		}
		if int64(len(data)) <= l.maxFullBufferBytes {
			l.setCachedSmallZip(rawURL, data)
			l.persistDiskZipBytes(rawURL, data, etag, lm)
			return ExtractFromZipReaderAt(bytes.NewReader(data), int64(len(data)), wanted, l.maxEntryBytes)
		}
	}

	tmpPath, size, err := l.downloadResponseToTempFile(resp)
	if err != nil {
		return nil, err
	}
	f, err := os.Open(tmpPath)
	if err != nil {
		_ = os.Remove(tmpPath)
		return nil, err
	}
	res, extErr := ExtractFromZipReaderAt(f, size, wanted, l.maxEntryBytes)
	_ = f.Close()

	if extErr == nil && l.diskCacheEnabled && l.cacheDir != "" {
		l.persistDiskZipFile(rawURL, tmpPath, etag, lm)
	} else {
		_ = os.Remove(tmpPath)
	}
	return res, extErr
}

func (l *ZipLoader) streamHTTP200ViaDiskOrMemory(
	resp *http.Response,
	rawURL string,
	entryName string,
	onLine func(line string, lineIndex int) bool,
) error {
	etag := resp.Header.Get("ETag")
	lm := resp.Header.Get("Last-Modified")

	if resp.ContentLength >= 0 && resp.ContentLength <= l.maxFullBufferBytes {
		data, err := io.ReadAll(io.LimitReader(resp.Body, l.maxFullBufferBytes+1))
		if err != nil {
			return err
		}
		if int64(len(data)) <= l.maxFullBufferBytes {
			l.persistDiskZipBytes(rawURL, data, etag, lm)
			return streamEntryFromReaderAt(bytes.NewReader(data), int64(len(data)), entryName, onLine)
		}
	}

	tmpPath, size, err := l.downloadResponseToTempFile(resp)
	if err != nil {
		return err
	}
	f, err := os.Open(tmpPath)
	if err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	streamErr := streamEntryFromReaderAt(f, size, entryName, onLine)
	_ = f.Close()

	if streamErr == nil && l.diskCacheEnabled && l.cacheDir != "" {
		l.persistDiskZipFile(rawURL, tmpPath, etag, lm)
	} else {
		_ = os.Remove(tmpPath)
	}
	return streamErr
}

// httpRangeReaderAt implements io.ReaderAt over HTTP 206 Range requests with a tail buffer
// and a read-ahead window so archive/zip.NewReader parses EOCD + Central Directory in 1-2 requests.
type httpRangeReaderAt struct {
	ctx       context.Context
	loader    *ZipLoader
	url       string
	headers   map[string]string
	totalSize int64
	tailStart int64
	tailBuf   []byte
	mu        sync.Mutex
	winStart  int64
	winBuf    []byte
}

func newHTTPRangeReaderAt(
	ctx context.Context,
	loader *ZipLoader,
	rawURL string,
	totalSize int64,
	headers map[string]string,
) (*httpRangeReaderAt, error) {
	tailLen := totalSize
	if tailLen > rangeTailBytes {
		tailLen = rangeTailBytes
	}
	tailStart := totalSize - tailLen
	tailBuf, err := loader.fetchRangeBytes(ctx, rawURL, headers, tailStart, totalSize-1)
	if err != nil {
		return nil, err
	}
	return &httpRangeReaderAt{
		ctx:       ctx,
		loader:    loader,
		url:       rawURL,
		headers:   headers,
		totalSize: totalSize,
		tailStart: tailStart,
		tailBuf:   tailBuf,
	}, nil
}

func (r *httpRangeReaderAt) ReadAt(p []byte, off int64) (int, error) {
	if off < 0 || off >= r.totalSize {
		return 0, io.EOF
	}
	want := len(p)
	if off+int64(want) > r.totalSize {
		want = int(r.totalSize - off)
	}
	if want == 0 {
		return 0, io.EOF
	}

	if off >= r.tailStart && off+int64(want) <= r.tailStart+int64(len(r.tailBuf)) {
		rel := off - r.tailStart
		copy(p[:want], r.tailBuf[rel:rel+int64(want)])
		if want < len(p) {
			return want, io.EOF
		}
		return want, nil
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if off >= r.winStart && off+int64(want) <= r.winStart+int64(len(r.winBuf)) {
		rel := off - r.winStart
		copy(p[:want], r.winBuf[rel:rel+int64(want)])
		if want < len(p) {
			return want, io.EOF
		}
		return want, nil
	}

	fetchLen := int64(want)
	if fetchLen < rangeReadAheadBytes {
		fetchLen = rangeReadAheadBytes
	}
	end := off + fetchLen - 1
	if end >= r.totalSize {
		end = r.totalSize - 1
	}
	buf, err := r.loader.fetchRangeBytes(r.ctx, r.url, r.headers, off, end)
	if err != nil {
		return 0, err
	}
	r.winStart = off
	r.winBuf = buf
	n := copy(p[:want], buf)
	if n < len(p) {
		return n, io.EOF
	}
	return n, nil
}

func (l *ZipLoader) fetchRangeBytes(
	ctx context.Context,
	rawURL string,
	headers map[string]string,
	start, end int64,
) ([]byte, error) {
	rangeHdr := fmt.Sprintf("bytes=%d-%d", start, end)
	resp, err := l.doRequest(ctx, rawURL, headers, rangeHdr)
	if err == nil && resp.StatusCode != http.StatusPartialContent {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 512))
		_ = resp.Body.Close()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(350 * time.Millisecond):
		}
		resp, err = l.doRequest(ctx, rawURL, headers, rangeHdr)
	}
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent {
		return nil, fmt.Errorf("expected HTTP 206 for %s, got %d", rangeHdr, resp.StatusCode)
	}
	expected := end - start + 1
	return io.ReadAll(io.LimitReader(resp.Body, expected+1024))
}

func (l *ZipLoader) fetchViaHTTPRanges(
	ctx context.Context,
	rawURL string,
	totalSize int64,
	wanted map[string]struct{},
	headers map[string]string,
) (map[string]string, error) {
	ra, err := newHTTPRangeReaderAt(ctx, l, rawURL, totalSize, headers)
	if err != nil {
		return nil, err
	}
	zr, err := zip.NewReader(ra, totalSize)
	if err != nil {
		return nil, err
	}

	var targets []*zip.File
	for _, f := range zr.File {
		if strings.HasSuffix(f.Name, "/") {
			continue
		}
		baseName := zipEntryBaseName(f.Name)
		if _, ok := wanted[baseName]; ok && f.UncompressedSize64 <= l.maxEntryBytes {
			targets = append(targets, f)
		}
	}

	result := make(map[string]string, len(targets))
	var resMu sync.Mutex

	// Batch 2 Range GETs at a time (matching TS) so CDNs do not rate-limit parallel bursts.
	for i := 0; i < len(targets); i += 2 {
		endIdx := i + 2
		if endIdx > len(targets) {
			endIdx = len(targets)
		}
		batch := targets[i:endIdx]
		var wg sync.WaitGroup
		for _, f := range batch {
			wg.Add(1)
			go func(zf *zip.File) {
				defer wg.Done()
				text, extErr := l.extractEntryViaRange(ctx, rawURL, totalSize, headers, zf)
				if extErr != nil {
					return
				}
				resMu.Lock()
				result[zipEntryBaseName(zf.Name)] = text
				resMu.Unlock()
			}(f)
		}
		wg.Wait()
	}
	return result, nil
}

func (l *ZipLoader) extractEntryViaRange(
	ctx context.Context,
	rawURL string,
	totalSize int64,
	headers map[string]string,
	zf *zip.File,
) (string, error) {
	dataOffset, err := zf.DataOffset()
	if err != nil || zf.CompressedSize64 == 0 && zf.UncompressedSize64 > 0 {
		return "", fmt.Errorf("cannot resolve data offset for %s: %w", zf.Name, err)
	}
	if zf.CompressedSize64 == 0 {
		return "", nil
	}
	dataEnd := dataOffset + int64(zf.CompressedSize64) - 1
	if dataEnd >= totalSize {
		dataEnd = totalSize - 1
	}
	compBytes, err := l.fetchRangeBytes(ctx, rawURL, headers, dataOffset, dataEnd)
	if err != nil {
		return "", err
	}

	var reader io.Reader
	switch zf.Method {
	case zip.Store:
		reader = bytes.NewReader(compBytes)
	case zip.Deflate:
		fr := flate.NewReader(bytes.NewReader(compBytes))
		defer fr.Close()
		reader = fr
	default:
		return "", fmt.Errorf("unsupported zip method %d", zf.Method)
	}

	raw, err := io.ReadAll(io.LimitReader(reader, int64(l.maxEntryBytes)+1))
	if err != nil || uint64(len(raw)) > l.maxEntryBytes {
		return "", err
	}
	return DecodeSmartText(raw), nil
}

func (l *ZipLoader) streamViaHTTPRanges(
	ctx context.Context,
	rawURL string,
	totalSize int64,
	entryName string,
	headers map[string]string,
	onLine func(line string, lineIndex int) bool,
) error {
	ra, err := newHTTPRangeReaderAt(ctx, l, rawURL, totalSize, headers)
	if err != nil {
		return err
	}
	zr, err := zip.NewReader(ra, totalSize)
	if err != nil {
		return err
	}
	var target *zip.File
	for _, f := range zr.File {
		if !strings.HasSuffix(f.Name, "/") && zipEntryBaseName(f.Name) == entryName {
			target = f
			break
		}
	}
	if target == nil {
		return fmt.Errorf("entry %s not found in zip", entryName)
	}
	dataOffset, err := target.DataOffset()
	if err != nil {
		return err
	}
	if target.CompressedSize64 == 0 {
		return nil
	}
	dataEnd := dataOffset + int64(target.CompressedSize64) - 1
	if dataEnd >= totalSize {
		dataEnd = totalSize - 1
	}

	rangeHdr := fmt.Sprintf("bytes=%d-%d", dataOffset, dataEnd)
	resp, err := l.doRequest(ctx, rawURL, headers, rangeHdr)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent {
		return fmt.Errorf("expected HTTP 206 streaming %s, got %d", entryName, resp.StatusCode)
	}

	var reader io.Reader
	switch target.Method {
	case zip.Store:
		reader = resp.Body
	case zip.Deflate:
		fr := flate.NewReader(resp.Body)
		defer fr.Close()
		reader = fr
	default:
		return fmt.Errorf("unsupported zip method %d", target.Method)
	}

	return scanLinesReader(reader, onLine)
}

func streamEntryFromReaderAt(
	r io.ReaderAt,
	size int64,
	entryName string,
	onLine func(line string, lineIndex int) bool,
) error {
	zr, err := zip.NewReader(r, size)
	if err != nil {
		return err
	}
	for _, f := range zr.File {
		if strings.HasSuffix(f.Name, "/") || zipEntryBaseName(f.Name) != entryName {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		defer rc.Close()
		return scanLinesReader(rc, onLine)
	}
	return fmt.Errorf("entry %s not found in zip", entryName)
}

func scanLinesReader(r io.Reader, onLine func(line string, lineIndex int) bool) error {
	br := bufio.NewReaderSize(r, 64*1024)
	lineIdx := 0
	for {
		lineBytes, err := br.ReadBytes('\n')
		if len(lineBytes) > 0 {
			trimmed := bytes.TrimRight(lineBytes, "\r\n")
			if len(trimmed) > 0 {
				keepGoing := onLine(DecodeSmartText(trimmed), lineIdx)
				lineIdx++
				if !keepGoing {
					return nil
				}
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
	}
}
