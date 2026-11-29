package workers

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/parsers"
	"livetracking-backend/internal/store"
)

const (
	defaultTransitIntervalMs    = 15_000
	minTransitIntervalMs        = 8_000
	defaultTransitConcurrency   = 3
	maxZipDownloadBytes         = 350_000_000
	maxSelectiveEntryBytes      = 45_000_000
	defaultZipDownloadTimeout   = 28 * time.Second
	transitStopsDownloadTimeout = 18 * time.Second
)

var maxSpeedByType = map[models.VehicleType]float64{
	models.VehicleAircraft: 340,
	models.VehicleTrain:    90,
	models.VehicleMetro:    28,
	models.VehicleTram:     22,
	models.VehicleBus:      34,
	models.VehicleShip:     25,
}

var longDistanceBusRegex = regexp.MustCompile(`(?i)flixbus|itabus|marinobus|eurolines|blablabus|blablacar|regiojet|alsa|ouibus|megabus|sindbad|intercity`)

// TransitOptions allows optional overrides for TransitWorker (primarily for testing).
type TransitOptions struct {
	Feeds      []*config.TransitFeedConfig
	IntervalMs int64
	HTTPClient *http.Client
}

// TransitWorker polls configured GTFS-RT transit feeds and upserts live vehicles into SpatialStore.
type TransitWorker struct {
	store       *store.SpatialStore
	feeds       []*config.TransitFeedConfig
	interval    time.Duration
	concurrency int
	httpClient  *http.Client

	stopsMu        sync.Mutex
	feedStopsCache map[string]map[string]parsers.StopCoord
	loadingStops   map[string]*inflightStopsLoad

	vpMu                    sync.RWMutex
	activeViewportsProvider func() []models.BoundingBox

	pollMu              sync.Mutex
	pollCycle           int
	isPolling           bool
	consecutiveFailures map[string]int

	lifecycleMu sync.Mutex
	running     bool
	stopCh      chan struct{}
	cancelFn    context.CancelFunc
}

type inflightStopsLoad struct {
	done chan struct{}
	res  map[string]parsers.StopCoord
}

// NewTransitWorker builds a TransitWorker with either explicit feed overrides or the JSON FeedRegistry + env extras.
func NewTransitWorker(st *store.SpatialStore, feedsOverride []*config.TransitFeedConfig) *TransitWorker {
	return NewTransitWorkerWithOptions(st, TransitOptions{Feeds: feedsOverride})
}

// NewTransitWorkerWithOptions builds a TransitWorker with custom configuration overrides.
func NewTransitWorkerWithOptions(st *store.SpatialStore, opts TransitOptions) *TransitWorker {
	intervalMs := opts.IntervalMs
	if intervalMs <= 0 {
		intervalMs = int64(envIntWorker("GTFS_POLL_INTERVAL_MS", defaultTransitIntervalMs))
	}
	if intervalMs < minTransitIntervalMs {
		intervalMs = minTransitIntervalMs
	}

	concurrency := envIntWorker("TRANSIT_POLL_CONCURRENCY", defaultTransitConcurrency)
	if concurrency < 2 {
		concurrency = 2
	}

	client := opts.HTTPClient
	if client == nil {
		client = &http.Client{
			Transport: &http.Transport{
				MaxIdleConns:        64,
				MaxIdleConnsPerHost: 8,
				IdleConnTimeout:     60 * time.Second,
			},
		}
	}

	var feeds []*config.TransitFeedConfig
	if opts.Feeds != nil {
		feeds = make([]*config.TransitFeedConfig, len(opts.Feeds))
		copy(feeds, opts.Feeds)
	} else {
		feeds = loadConfiguredRealtimeFeeds()
	}

	return &TransitWorker{
		store:               st,
		feeds:               feeds,
		interval:            time.Duration(intervalMs) * time.Millisecond,
		concurrency:         concurrency,
		httpClient:          client,
		feedStopsCache:      make(map[string]map[string]parsers.StopCoord),
		loadingStops:        make(map[string]*inflightStopsLoad),
		consecutiveFailures: make(map[string]int),
	}
}

func loadConfiguredRealtimeFeeds() []*config.TransitFeedConfig {
	var base []*config.TransitFeedConfig
	if os.Getenv("ENABLE_DEFAULT_TRANSIT_FEEDS") != "false" {
		if reg, err := config.LoadFeedRegistry(""); err == nil {
			base = append(base, reg.RealtimeFeeds...)
		}
	}

	customHeaders := make(map[string]string)
	if rawHeaders := strings.TrimSpace(os.Getenv("GTFS_RT_HEADERS")); rawHeaders != "" {
		if err := json.Unmarshal([]byte(rawHeaders), &customHeaders); err != nil {
			log.Printf("[TransitWorker] GTFS_RT_HEADERS non valido: %v", err)
		}
	}

	knownURLs := make(map[string]struct{}, len(base))
	for _, f := range base {
		if f != nil && f.URL != "" {
			knownURLs[f.URL] = struct{}{}
		}
	}

	if extraRaw := strings.TrimSpace(os.Getenv("GTFS_RT_URL")); extraRaw != "" {
		parts := strings.Split(extraRaw, ",")
		idx := 0
		for _, p := range parts {
			u := strings.TrimSpace(p)
			if u == "" {
				continue
			}
			if _, exists := knownURLs[u]; exists {
				idx++
				continue
			}
			knownURLs[u] = struct{}{}
			base = append(base, &config.TransitFeedConfig{
				ID:          fmt.Sprintf("custom-%d", idx),
				Operator:    "Feed Custom GTFS-RT",
				City:        "Custom",
				URL:         u,
				Headers:     customHeaders,
				DefaultType: models.VehicleBus,
			})
			idx++
		}
	}

	return base
}

func (w *TransitWorker) GetActiveFeedCount() int {
	return len(w.feeds)
}

func (w *TransitWorker) GetFeeds() []*config.TransitFeedConfig {
	out := make([]*config.TransitFeedConfig, len(w.feeds))
	copy(out, w.feeds)
	return out
}

// SetActiveViewportsProvider connects active client viewports so unviewed feeds back off automatically.
func (w *TransitWorker) SetActiveViewportsProvider(provider func() []models.BoundingBox) {
	w.vpMu.Lock()
	defer w.vpMu.Unlock()
	w.activeViewportsProvider = provider
}

func (w *TransitWorker) Start() {
	if len(w.feeds) == 0 {
		log.Println("[TransitWorker] Nessun feed GTFS-RT configurato.")
		return
	}

	w.lifecycleMu.Lock()
	if w.running {
		w.lifecycleMu.Unlock()
		return
	}
	w.running = true
	stopCh := make(chan struct{})
	w.stopCh = stopCh
	ctx, cancel := context.WithCancel(context.Background())
	w.cancelFn = cancel
	w.lifecycleMu.Unlock()

	citySet := make(map[string]struct{}, len(w.feeds))
	cities := make([]string, 0, len(w.feeds))
	for _, f := range w.feeds {
		if _, ok := citySet[f.City]; !ok {
			citySet[f.City] = struct{}{}
			cities = append(cities, f.City)
		}
	}
	log.Printf("[TransitWorker] Avviato con %d feed (%s) ogni %s", len(w.feeds), strings.Join(cities, ", "), w.interval)

	go func() {
		w.PollAll(ctx)
		ticker := time.NewTicker(w.interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				w.PollAll(ctx)
			case <-stopCh:
				return
			}
		}
	}()
}

func (w *TransitWorker) Stop() {
	w.lifecycleMu.Lock()
	if !w.running {
		w.lifecycleMu.Unlock()
		return
	}
	w.running = false
	if w.cancelFn != nil {
		w.cancelFn()
		w.cancelFn = nil
	}
	if w.stopCh != nil {
		close(w.stopCh)
		w.stopCh = nil
	}
	w.lifecycleMu.Unlock()
}

// PollAll polls all due transit feeds up to the configured concurrency limit.
func (w *TransitWorker) PollAll(ctx context.Context) {
	w.pollMu.Lock()
	if w.isPolling {
		w.pollMu.Unlock()
		return
	}
	w.isPolling = true
	w.pollCycle++
	cycle := w.pollCycle
	w.pollMu.Unlock()

	defer func() {
		w.pollMu.Lock()
		w.isPolling = false
		w.pollMu.Unlock()
	}()

	pollAllAlways := os.Getenv("GTFS_POLL_ALL_FEEDS") == "true"

	w.vpMu.RLock()
	vpProvider := w.activeViewportsProvider
	w.vpMu.RUnlock()

	var activeViewports []models.BoundingBox
	hasVP := false
	if !pollAllAlways && vpProvider != nil {
		activeViewports = vpProvider()
		hasVP = true
	}

	dueFeeds := make([]*config.TransitFeedConfig, 0, len(w.feeds))
	for _, feed := range w.feeds {
		if feed == nil {
			continue
		}
		w.pollMu.Lock()
		fails := w.consecutiveFailures[feed.ID]
		w.pollMu.Unlock()

		if fails >= 3 {
			if cycle%4 == 0 {
				dueFeeds = append(dueFeeds, feed)
			}
			continue
		}
		if hasVP && cycle > 1 {
			if len(activeViewports) == 0 {
				if cycle%4 == 0 {
					dueFeeds = append(dueFeeds, feed)
				}
				continue
			}
			if !feedIntersectsAnyViewport(feed, activeViewports) {
				if cycle%6 == 0 {
					dueFeeds = append(dueFeeds, feed)
				}
				continue
			}
		}
		dueFeeds = append(dueFeeds, feed)
	}

	if len(dueFeeds) == 0 {
		return
	}

	sem := make(chan struct{}, w.concurrency)
	var wg sync.WaitGroup
	for _, feed := range dueFeeds {
		if ctx.Err() != nil {
			break
		}
		sem <- struct{}{}
		wg.Add(1)
		go func(f *config.TransitFeedConfig) {
			defer wg.Done()
			defer func() { <-sem }()
			w.pollFeed(ctx, f)
		}(feed)
	}
	wg.Wait()
}

func feedIntersectsAnyViewport(feed *config.TransitFeedConfig, viewports []models.BoundingBox) bool {
	if feed.CoverageBBox == nil {
		return true
	}
	fb := *feed.CoverageBBox
	for _, vp := range viewports {
		if geo.BBoxIntersects(fb, vp) {
			return true
		}
	}
	return false
}

// GetFeedStopsMap implements parsers.FeedParserContext with singleflight deduplication per staticGtfsUrl.
func (w *TransitWorker) GetFeedStopsMap(
	ctx context.Context,
	feedCfg *config.TransitFeedConfig,
) (map[string]parsers.StopCoord, error) {
	if feedCfg == nil || feedCfg.StaticGTFSURL == "" {
		return map[string]parsers.StopCoord{}, nil
	}
	key := feedCfg.StaticGTFSURL

	w.stopsMu.Lock()
	if cached, ok := w.feedStopsCache[key]; ok {
		w.stopsMu.Unlock()
		return cached, nil
	}
	if inflight, ok := w.loadingStops[key]; ok {
		w.stopsMu.Unlock()
		select {
		case <-inflight.done:
			return inflight.res, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	inflight := &inflightStopsLoad{done: make(chan struct{})}
	w.loadingStops[key] = inflight
	w.stopsMu.Unlock()

	result := make(map[string]parsers.StopCoord)
	zr, cleanup, err := openRemoteZip(ctx, w.httpClient, key, feedCfg.Headers, transitStopsDownloadTimeout)
	if err == nil {
		entries := readZipEntries(zr, map[string]struct{}{"stops.txt": {}}, maxSelectiveEntryBytes)
		_ = cleanup()
		if rawStops, ok := entries["stops.txt"]; ok {
			forEachCSVRow(rawStops, func(h map[string]int, row []string) {
				id := getCSVCol(h, row, "stop_id")
				latStr := getCSVCol(h, row, "stop_lat")
				lonStr := getCSVCol(h, row, "stop_lon")
				if id == "" || latStr == "" || lonStr == "" {
					return
				}
				lat, err1 := strconv.ParseFloat(latStr, 64)
				lon, err2 := strconv.ParseFloat(lonStr, 64)
				if err1 == nil && err2 == nil && geo.IsFinite(lat) && geo.IsFinite(lon) {
					result[id] = parsers.StopCoord{Lat: lat, Lon: lon}
				}
			})
		}
	} else if cleanup != nil {
		_ = cleanup()
	}

	w.stopsMu.Lock()
	if len(result) > 0 {
		w.feedStopsCache[key] = result
	}
	delete(w.loadingStops, key)
	inflight.res = result
	close(inflight.done)
	w.stopsMu.Unlock()

	return result, nil
}

func (w *TransitWorker) pollFeed(ctx context.Context, feedCfg *config.TransitFeedConfig) {
	var parser parsers.FeedParser
	if feedCfg.Parser == "gtt-direct" || feedCfg.ProviderType == "gtt-direct" {
		parser = parsers.NewGttDirectParser(w.httpClient)
	} else {
		parser = parsers.NewGtfsRtParser(w.httpClient)
	}

	entities, err := parser.FetchAndParse(ctx, feedCfg, w)
	if err != nil {
		w.pollMu.Lock()
		fails := w.consecutiveFailures[feedCfg.ID] + 1
		w.consecutiveFailures[feedCfg.ID] = fails
		w.pollMu.Unlock()
		if fails <= 2 || fails%5 == 0 {
			log.Printf("[TransitWorker] Feed %s non raggiungibile: %v", feedCfg.ID, err)
		}
		return
	}

	now := time.Now().UnixMilli()
	batch := make([]models.VehicleRecord, 0, len(entities))

	for _, ent := range entities {
		classified := parsers.ClassifyEntity(
			feedCfg.Classifier,
			feedCfg.DefaultType,
			ent.RawRouteID,
			ent.RawLabel,
			ent.RawVehicleID,
			nil,
		)

		id := feedCfg.ID + ":" + ent.RawVehicleID
		prev, hasPrev := w.store.Get(id)

		var speed float64
		if ent.Speed != nil && *ent.Speed > 0 {
			speed = *ent.Speed
		} else if ent.ResolvedFromStop {
			speed = 12
		}

		hasReportedBearing := ent.Bearing != nil && *ent.Bearing > 0
		var heading float64
		if hasReportedBearing {
			heading = *ent.Bearing
		} else if hasPrev {
			heading = prev.Heading
		}

		if ent.ResolvedFromStop && ent.NextStopCoord != nil {
			heading = geo.ComputeBearingDegrees(ent.Lat, ent.Lon, ent.NextStopCoord.Lat, ent.NextStopCoord.Lon)
		}

		if hasPrev {
			dtSec := float64(now-prev.UpdatedAt) / 1000.0
			distM := geo.HaversineMeters(prev.Lat, prev.Lon, ent.Lat, ent.Lon)
			if dtSec >= 4 && dtSec <= 90 {
				if distM > 4 {
					if speed <= 0.1 {
						maxSpd := maxSpeedByType[classified.Type]
						if maxSpd <= 0 {
							maxSpd = 34
						}
						speed = math.Min(maxSpd, distM/dtSec)
					}
					if !hasReportedBearing {
						heading = geo.ComputeBearingDegrees(prev.Lat, prev.Lon, ent.Lat, ent.Lon)
					}
				} else if distM <= 2 && ent.Speed == nil && !ent.ResolvedFromStop {
					speed = 0
					heading = prev.Heading
				}
			}
		}

		var isLongDistancePtr *bool
		if classified.Type == models.VehicleBus &&
			(speed >= 19 || longDistanceBusRegex.MatchString(feedCfg.Operator+" "+feedCfg.ID+" "+feedCfg.City)) {
			t := true
			isLongDistancePtr = &t
		}

		batch = append(batch, models.VehicleRecord{
			ID:        id,
			Type:      classified.Type,
			Callsign:  classified.Callsign,
			Lat:       ent.Lat,
			Lon:       ent.Lon,
			Altitude:  0,
			Speed:     speed,
			Heading:   heading,
			UpdatedAt: now,
			Meta: &models.VehicleMeta{
				Operator:       feedCfg.Operator,
				City:           feedCfg.City,
				RouteID:        classified.CleanRoute,
				RawRouteID:     ent.RawRouteID,
				TripID:         ent.TripID,
				DirectionID:    ent.DirectionID,
				VehicleRawID:   ent.RawVehicleID,
				StopID:         ent.StopID,
				StopSequence:   ent.StopSequence,
				CurrentStatus:  ent.CurrentStatus,
				IsLongDistance: isLongDistancePtr,
				Source:         feedCfg.ID,
			},
		})
	}

	if len(batch) > 0 {
		w.store.UpsertBatch(batch)
	}

	w.pollMu.Lock()
	delete(w.consecutiveFailures, feedCfg.ID)
	w.pollMu.Unlock()
}

func envIntWorker(name string, def int) int {
	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return def
	}
	if n, err := strconv.Atoi(raw); err == nil {
		return n
	}
	return def
}

// --- Shared ZIP & CSV helpers used by TransitWorker and ScheduleWorker ---

func openRemoteZip(
	ctx context.Context,
	client *http.Client,
	targetURL string,
	headers map[string]string,
	timeout time.Duration,
) (*zip.Reader, func() error, error) {
	if client == nil {
		client = http.DefaultClient
	}
	if timeout <= 0 {
		timeout = defaultZipDownloadTimeout
	}

	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, nil, err
	}
	for k, v := range parsers.BuildHeadersForURL(targetURL, headers, "*/*") {
		req.Header.Set(k, v)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if resp.ContentLength > maxZipDownloadBytes {
		return nil, nil, fmt.Errorf("ZIP exceeds %d bytes safety cap", maxZipDownloadBytes)
	}

	tmpFile, err := os.CreateTemp("", "gtfs_dl_*.zip")
	if err != nil {
		return nil, nil, err
	}
	tmpPath := tmpFile.Name()
	cleanup := func() error {
		closeErr := tmpFile.Close()
		removeErr := os.Remove(tmpPath)
		if closeErr != nil {
			return closeErr
		}
		return removeErr
	}

	n, err := io.Copy(tmpFile, io.LimitReader(resp.Body, maxZipDownloadBytes+1))
	if err != nil {
		_ = cleanup()
		return nil, nil, err
	}
	if n > maxZipDownloadBytes {
		_ = cleanup()
		return nil, nil, fmt.Errorf("ZIP exceeds %d bytes safety cap", maxZipDownloadBytes)
	}

	zr, err := zip.NewReader(tmpFile, n)
	if err != nil {
		_ = cleanup()
		return nil, nil, err
	}
	return zr, cleanup, nil
}

func readZipEntries(zr *zip.Reader, wanted map[string]struct{}, maxEntryBytes int64) map[string][]byte {
	out := make(map[string][]byte, len(wanted))
	if zr == nil {
		return out
	}
	for _, f := range zr.File {
		base := path.Base(strings.ReplaceAll(f.Name, "\\", "/"))
		if _, ok := wanted[base]; !ok {
			continue
		}
		if maxEntryBytes > 0 && f.UncompressedSize64 > uint64(maxEntryBytes) {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(rc, maxEntryBytes+1))
		_ = rc.Close()
		if readErr != nil || (maxEntryBytes > 0 && int64(len(data)) > maxEntryBytes) {
			continue
		}
		out[base] = normalizeUTF8AndBOM(data)
	}
	return out
}

func streamZipEntryCSV(
	zr *zip.Reader,
	entryName string,
	onRow func(headers map[string]int, row []string) bool,
) bool {
	if zr == nil {
		return false
	}
	for _, f := range zr.File {
		base := path.Base(strings.ReplaceAll(f.Name, "\\", "/"))
		if base != entryName {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return false
		}
		defer rc.Close()

		br := bufio.NewReaderSize(rc, 64*1024)
		// Strip optional UTF-8 BOM at file start.
		if peek, pErr := br.Peek(3); pErr == nil && len(peek) == 3 && peek[0] == 0xEF && peek[1] == 0xBB && peek[2] == 0xBF {
			_, _ = br.Discard(3)
		}

		cr := csv.NewReader(br)
		cr.LazyQuotes = true
		cr.FieldsPerRecord = -1
		cr.ReuseRecord = true

		var headerMap map[string]int
		for {
			rec, rErr := cr.Read()
			if len(rec) > 0 {
				if headerMap == nil {
					headerMap = make(map[string]int, len(rec))
					for i, col := range rec {
						headerMap[strings.TrimSpace(strings.TrimPrefix(col, "\ufeff"))] = i
					}
				} else {
					if !onRow(headerMap, rec) {
						return true
					}
				}
			}
			if rErr == io.EOF {
				break
			}
			if rErr != nil {
				continue
			}
		}
		return headerMap != nil
	}
	return false
}

func forEachCSVRow(data []byte, onRow func(headers map[string]int, row []string)) {
	if len(data) == 0 {
		return
	}
	clean := normalizeUTF8AndBOM(data)
	cr := csv.NewReader(bytes.NewReader(clean))
	cr.LazyQuotes = true
	cr.FieldsPerRecord = -1
	cr.ReuseRecord = true

	var headerMap map[string]int
	for {
		rec, err := cr.Read()
		if len(rec) > 0 {
			if headerMap == nil {
				headerMap = make(map[string]int, len(rec))
				for i, col := range rec {
					headerMap[strings.TrimSpace(strings.TrimPrefix(col, "\ufeff"))] = i
				}
			} else {
				onRow(headerMap, rec)
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			continue
		}
	}
}

func getCSVCol(headers map[string]int, row []string, name string) string {
	idx, ok := headers[name]
	if !ok || idx < 0 || idx >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[idx])
}

func normalizeUTF8AndBOM(raw []byte) []byte {
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	if utf8.Valid(raw) {
		return raw
	}
	// Fallback Latin-1 -> UTF-8 conversion matching JS decodeSmartText.
	var b strings.Builder
	b.Grow(len(raw) + len(raw)/8)
	for _, ch := range raw {
		b.WriteRune(rune(ch))
	}
	return []byte(b.String())
}
