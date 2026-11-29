package workers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/parsers"
	"livetracking-backend/internal/store"
)

const (
	aisStreamDefaultWSURL           = "wss://stream.aisstream.io/v0/stream"
	openWatersDefaultURL            = "https://ais.openwaters.io/v1/vessels"
	digitrafficDefaultLocationsURL  = "https://meri.digitraffic.fi/api/ais/v1/locations"
	digitrafficDefaultVesselsURL    = "https://meri.digitraffic.fi/api/ais/v1/vessels"
	kystdatahusetDefaultURL         = "https://kystdatahuset.kystverket.no/ws/api/ais/realtime/geojson"
	shipPublicPollInterval          = 28 * time.Second
	shipNordicPollInterval          = 45 * time.Second
	digitrafficMetaTTLMs            = 10 * 60 * 1000
	shipViewportDebounceMs          = 8 * 1000
)

var (
	shipYachtRegex = regexp.MustCompile(`(?i)\b(yacht|m\/y|s\/y|motor yacht|catamaran|sail)\b`)
	shipLargeRegex = regexp.MustCompile(`(?i)\b(msc|costa|grimaldi|tirrenia|gnv|moby|corsica|maersk|cma|evergreen|ferry|cargo|tanker|cruise)\b`)
)

// baselineOpenWatersBBoxes: [minLat, minLon, maxLat, maxLon]
var baselineOpenWatersBBoxes = [][4]float64{
	{41.5, 7.6, 44.6, 12.8},
	{42.2, 12.1, 45.8, 16.0},
	{37.8, 10.8, 42.1, 16.2},
	{36.3, 12.0, 41.6, 18.6},
	{49.8, -2.5, 52.6, 4.6},
	{35.4, -6.5, 37.3, -1.5},
}

// DigitrafficVesselMeta stores cached Finnish vessel metadata keyed by MMSI.
type DigitrafficVesselMeta struct {
	Name        string
	Destination string
	CallSign    string
}

// ShipOptions configures ShipWorker polling and optional test endpoints.
type ShipOptions struct {
	GetFocusPoints          func() []HubPoint
	ShouldPoll              func() bool
	HTTPClient              *http.Client
	APIKey                  string
	BoundingBoxesRaw        string
	OpenWatersURL           string
	DigitrafficLocationsURL string
	DigitrafficVesselsURL   string
	KystdatahusetURL        string
	AISStreamWSURL          string
}

// ShipWorker aggregates maritime AIS positions from OpenWaters, Digitraffic, Kystverket, and optional AISStream WS.
type ShipWorker struct {
	store                   *store.SpatialStore
	getFocusPoints          func() []HubPoint
	shouldPoll              func() bool
	httpClient              *http.Client
	apiKey                  string
	boundingBoxes           [][][]float64
	openWatersURL           string
	digitrafficLocationsURL string
	digitrafficVesselsURL   string
	kystdatahusetURL        string
	aisStreamWSURL          string

	mu                     sync.Mutex
	baselineCycleIdx       int
	isPollingPublic        bool
	isPollingNordic        bool
	viewportLastFetch      map[string]int64
	viewportFetchOrder     []string
	digitrafficVessels     map[string]DigitrafficVesselMeta
	digitrafficMetaFetchAt int64

	lifecycleMu sync.Mutex
	running     bool
	stopped     bool
	stopCh      chan struct{}
	cancelFn    context.CancelFunc
}

// NewShipWorker builds a ShipWorker with default public AIS endpoints and optional AISStream WebSocket.
func NewShipWorker(st *store.SpatialStore, opts *ShipOptions) *ShipWorker {
	var o ShipOptions
	if opts != nil {
		o = *opts
	}
	client := o.HTTPClient
	if client == nil {
		client = &http.Client{
			Transport: &http.Transport{
				MaxIdleConns:        32,
				MaxIdleConnsPerHost: 8,
				IdleConnTimeout:     60 * time.Second,
			},
		}
	}

	apiKey := strings.TrimSpace(o.APIKey)
	if apiKey == "" {
		apiKey = strings.TrimSpace(os.Getenv("AISSTREAM_API_KEY"))
	}
	bboxRaw := o.BoundingBoxesRaw
	if bboxRaw == "" {
		bboxRaw = os.Getenv("AISSTREAM_BOUNDING_BOXES")
	}

	owURL := o.OpenWatersURL
	if owURL == "" {
		owURL = openWatersDefaultURL
	}
	dtLocURL := o.DigitrafficLocationsURL
	if dtLocURL == "" {
		dtLocURL = digitrafficDefaultLocationsURL
	}
	dtVesURL := o.DigitrafficVesselsURL
	if dtVesURL == "" {
		dtVesURL = digitrafficDefaultVesselsURL
	}
	kdURL := o.KystdatahusetURL
	if kdURL == "" {
		kdURL = kystdatahusetDefaultURL
	}
	wsURL := o.AISStreamWSURL
	if wsURL == "" {
		wsURL = aisStreamDefaultWSURL
	}

	return &ShipWorker{
		store:                   st,
		getFocusPoints:          o.GetFocusPoints,
		shouldPoll:              o.ShouldPoll,
		httpClient:              client,
		apiKey:                  apiKey,
		boundingBoxes:           parseAISBoundingBoxes(bboxRaw),
		openWatersURL:           owURL,
		digitrafficLocationsURL: dtLocURL,
		digitrafficVesselsURL:   dtVesURL,
		kystdatahusetURL:        kdURL,
		aisStreamWSURL:          wsURL,
		viewportLastFetch:       make(map[string]int64, 32),
		digitrafficVessels:      make(map[string]DigitrafficVesselMeta, 1024),
	}
}

func parseAISBoundingBoxes(raw string) [][][]float64 {
	globalDefault := [][][]float64{
		{{-90, -180}, {90, 180}},
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return globalDefault
	}
	var parsed [][][]float64
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil || len(parsed) == 0 {
		log.Printf("[ShipWorker] AISSTREAM_BOUNDING_BOXES non valido, uso copertura globale.")
		return globalDefault
	}
	return parsed
}

// ClassifyShipSize classifies a vessel into "small", "yacht", or "large".
func ClassifyShipSize(typeCode *int, lengthM *float64, shipName string) string {
	if lengthM != nil && geo.IsFinite(*lengthM) && *lengthM > 0 {
		if *lengthM < 20 {
			return "small"
		}
		if *lengthM < 55 {
			return "yacht"
		}
		return "large"
	}
	if typeCode != nil {
		tc := *typeCode
		if tc == 36 || tc == 37 {
			return "yacht"
		}
		if (tc >= 60 && tc <= 89) || tc == 31 || tc == 32 || tc == 52 {
			if tc >= 60 {
				return "large"
			}
			return "small"
		}
		if tc == 30 || (tc >= 40 && tc <= 59) {
			return "small"
		}
	}
	if shipName != "" {
		if shipYachtRegex.MatchString(shipName) {
			return "yacht"
		}
		if shipLargeRegex.MatchString(shipName) {
			return "large"
		}
	}
	return "small"
}

func normalizeShipHeading(heading, cog *float64) float64 {
	if heading != nil && geo.IsFinite(*heading) && *heading >= 0 && *heading < 360 {
		return *heading
	}
	if cog != nil && geo.IsFinite(*cog) && *cog >= 0 && *cog < 360 {
		return *cog
	}
	return 0
}

func normalizeKnotsSpeed(sog *float64) float64 {
	if sog == nil || !geo.IsFinite(*sog) || *sog < 0 || *sog >= 102.2 {
		return 0
	}
	return *sog * knotsToMS
}

func extractValidLatLon(lat, lon float64, okLat, okLon bool) (float64, float64, bool) {
	if !okLat || !okLon || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
		return 0, 0, false
	}
	if math.Abs(lat) > 90 || math.Abs(lon) > 180 || (lat == 0 && lon == 0) {
		return 0, 0, false
	}
	return lat, lon, true
}

func parseFlexibleID(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	var strVal string
	if err := json.Unmarshal(raw, &strVal); err == nil {
		return strings.TrimSpace(strVal)
	}
	// Strip optional decimal trailing zeroes if numeric.
	return strings.TrimSpace(s)
}

type geoJSONCollection struct {
	Features []json.RawMessage `json:"features"`
}

type openWatersFeature struct {
	ID       json.RawMessage `json:"id"`
	Geometry struct {
		Type        string    `json:"type"`
		Coordinates []float64 `json:"coordinates"`
	} `json:"geometry"`
	Properties struct {
		MMSI        json.RawMessage `json:"mmsi"`
		Name        string          `json:"name"`
		Destination string          `json:"destination"`
		Type        *int            `json:"type"`
		Length      *float64        `json:"length"`
		SOG         *float64        `json:"sog"`
		COG         *float64        `json:"cog"`
		Heading     *float64        `json:"heading"`
	} `json:"properties"`
}

// ParseOpenWatersFeatures parses OpenWaters GeoJSON Point features into VehicleRecords.
func ParseOpenWatersFeatures(raw []byte, nowMs int64) []models.VehicleRecord {
	var fc geoJSONCollection
	if err := json.Unmarshal(raw, &fc); err != nil || len(fc.Features) == 0 {
		return nil
	}

	records := make([]models.VehicleRecord, 0, len(fc.Features))
	for _, item := range fc.Features {
		var f openWatersFeature
		if err := json.Unmarshal(item, &f); err != nil {
			continue
		}
		if len(f.Geometry.Coordinates) < 2 {
			continue
		}
		lat, lon, ok := extractValidLatLon(f.Geometry.Coordinates[1], f.Geometry.Coordinates[0], true, true)
		if !ok {
			continue
		}
		mmsi := parseFlexibleID(f.Properties.MMSI)
		if mmsi == "" {
			mmsi = parseFlexibleID(f.ID)
		}
		if mmsi == "" {
			continue
		}

		shipName := strings.TrimSpace(f.Properties.Name)
		callsign := shipName
		if callsign == "" {
			callsign = "MMSI " + mmsi
		}
		dest := strings.TrimSpace(f.Properties.Destination)
		shipSize := ClassifyShipSize(f.Properties.Type, f.Properties.Length, shipName)

		records = append(records, models.VehicleRecord{
			ID:        "ship:" + mmsi,
			Type:      models.VehicleShip,
			Callsign:  callsign,
			Lat:       lat,
			Lon:       lon,
			Altitude:  0,
			Speed:     normalizeKnotsSpeed(f.Properties.SOG),
			Heading:   normalizeShipHeading(f.Properties.Heading, f.Properties.COG),
			UpdatedAt: nowMs,
			Meta: &models.VehicleMeta{
				Operator:    "Traffico Marittimo AIS",
				MMSI:        mmsi,
				ShipSize:    shipSize,
				ShipType:    f.Properties.Type,
				ShipLengthM: f.Properties.Length,
				Destination: dest,
				Source:      "openwaters",
			},
		})
	}
	return records
}

type digitrafficFeature struct {
	MMSI     json.RawMessage `json:"mmsi"`
	Geometry struct {
		Coordinates []float64 `json:"coordinates"`
	} `json:"geometry"`
	Properties struct {
		MMSI    json.RawMessage `json:"mmsi"`
		SOG     *float64        `json:"sog"`
		COG     *float64        `json:"cog"`
		Heading *float64        `json:"heading"`
	} `json:"properties"`
}

// ParseDigitrafficFeatures parses Fintraffic Digitraffic AIS GeoJSON features joined with vessel metadata.
func ParseDigitrafficFeatures(
	raw []byte,
	vesselMeta map[string]DigitrafficVesselMeta,
	nowMs int64,
) []models.VehicleRecord {
	var fc geoJSONCollection
	if err := json.Unmarshal(raw, &fc); err != nil || len(fc.Features) == 0 {
		return nil
	}

	records := make([]models.VehicleRecord, 0, len(fc.Features))
	for _, item := range fc.Features {
		var f digitrafficFeature
		if err := json.Unmarshal(item, &f); err != nil {
			continue
		}
		if len(f.Geometry.Coordinates) < 2 {
			continue
		}
		lat, lon, ok := extractValidLatLon(f.Geometry.Coordinates[1], f.Geometry.Coordinates[0], true, true)
		if !ok {
			continue
		}
		mmsi := parseFlexibleID(f.Properties.MMSI)
		if mmsi == "" {
			mmsi = parseFlexibleID(f.MMSI)
		}
		if mmsi == "" {
			continue
		}

		meta := vesselMeta[mmsi]
		shipName := strings.TrimSpace(meta.Name)
		callsign := shipName
		if callsign == "" {
			callsign = "MMSI " + mmsi
		}

		records = append(records, models.VehicleRecord{
			ID:        "ship:" + mmsi,
			Type:      models.VehicleShip,
			Callsign:  callsign,
			Lat:       lat,
			Lon:       lon,
			Altitude:  0,
			Speed:     normalizeKnotsSpeed(f.Properties.SOG),
			Heading:   normalizeShipHeading(f.Properties.Heading, f.Properties.COG),
			UpdatedAt: nowMs,
			Meta: &models.VehicleMeta{
				Operator:    "Fintraffic AIS",
				MMSI:        mmsi,
				Destination: strings.TrimSpace(meta.Destination),
				Source:      "digitraffic",
			},
		})
	}
	return records
}

type kystdatahusetFeature struct {
	Geometry struct {
		Type        string          `json:"type"`
		Coordinates json.RawMessage `json:"coordinates"`
	} `json:"geometry"`
	Properties struct {
		MMSI        json.RawMessage `json:"mmsi"`
		ShipName    string          `json:"ship_name"`
		Destination string          `json:"destination"`
		ShipType    *int            `json:"ship_type"`
		Length      *float64        `json:"length"`
		Speed       *float64        `json:"speed"`
		COG         *float64        `json:"cog"`
		TrueHeading *float64        `json:"true_heading"`
	} `json:"properties"`
}

// ParseKystdatahusetFeatures parses Kystverket GeoJSON features (supporting Point and LineString last coordinate).
func ParseKystdatahusetFeatures(raw []byte, nowMs int64) []models.VehicleRecord {
	var fc geoJSONCollection
	if err := json.Unmarshal(raw, &fc); err != nil || len(fc.Features) == 0 {
		return nil
	}

	records := make([]models.VehicleRecord, 0, len(fc.Features))
	for _, item := range fc.Features {
		var f kystdatahusetFeature
		if err := json.Unmarshal(item, &f); err != nil {
			continue
		}

		var rawLat, rawLon float64
		var haveCoord bool
		if f.Geometry.Type == "LineString" {
			var line [][]float64
			if err := json.Unmarshal(f.Geometry.Coordinates, &line); err == nil && len(line) > 0 {
				last := line[len(line)-1]
				if len(last) >= 2 {
					rawLon, rawLat, haveCoord = last[0], last[1], true
				}
			}
		} else {
			var pt []float64
			if err := json.Unmarshal(f.Geometry.Coordinates, &pt); err == nil && len(pt) >= 2 {
				rawLon, rawLat, haveCoord = pt[0], pt[1], true
			}
		}
		lat, lon, ok := extractValidLatLon(rawLat, rawLon, haveCoord, haveCoord)
		if !ok {
			continue
		}

		mmsi := parseFlexibleID(f.Properties.MMSI)
		if mmsi == "" {
			continue
		}

		shipName := strings.TrimSpace(f.Properties.ShipName)
		callsign := shipName
		if callsign == "" {
			callsign = "MMSI " + mmsi
		}
		dest := strings.TrimSpace(f.Properties.Destination)

		records = append(records, models.VehicleRecord{
			ID:        "ship:" + mmsi,
			Type:      models.VehicleShip,
			Callsign:  callsign,
			Lat:       lat,
			Lon:       lon,
			Altitude:  0,
			Speed:     normalizeKnotsSpeed(f.Properties.Speed),
			Heading:   normalizeShipHeading(f.Properties.TrueHeading, f.Properties.COG),
			UpdatedAt: nowMs,
			Meta: &models.VehicleMeta{
				Operator:    "Kystverket AIS",
				MMSI:        mmsi,
				ShipSize:    ClassifyShipSize(f.Properties.ShipType, f.Properties.Length, shipName),
				ShipType:    f.Properties.ShipType,
				ShipLengthM: f.Properties.Length,
				Destination: dest,
				Source:      "kystdatahuset",
			},
		})
	}
	return records
}

func (w *ShipWorker) Start() {
	w.lifecycleMu.Lock()
	if w.running {
		w.lifecycleMu.Unlock()
		return
	}
	w.running = true
	w.stopped = false
	stopCh := make(chan struct{})
	w.stopCh = stopCh
	ctx, cancel := context.WithCancel(context.Background())
	w.cancelFn = cancel
	w.lifecycleMu.Unlock()

	canPollNow := w.shouldPoll == nil || w.shouldPoll()
	if w.apiKey != "" {
		if canPollNow {
			go w.runAISStreamLoop(ctx)
		}
	} else {
		log.Println("[ShipWorker] Modalità AIS pubblica attiva (OpenWaters + Digitraffic + Kystverket; aggiungi AISSTREAM_API_KEY opzionale per stream WebSocket dedicato).")
	}

	if canPollNow {
		go w.PollOpenWaters(ctx)
		go w.PollNordicFeeds(ctx)
	}

	go func() {
		publicTicker := time.NewTicker(shipPublicPollInterval)
		nordicTicker := time.NewTicker(shipNordicPollInterval)
		defer publicTicker.Stop()
		defer nordicTicker.Stop()
		for {
			select {
			case <-publicTicker.C:
				w.PollOpenWaters(ctx)
			case <-nordicTicker.C:
				w.PollNordicFeeds(ctx)
			case <-stopCh:
				return
			}
		}
	}()
}

func (w *ShipWorker) Stop() {
	w.lifecycleMu.Lock()
	if !w.running {
		w.lifecycleMu.Unlock()
		return
	}
	w.running = false
	w.stopped = true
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

func (w *ShipWorker) isStopped() bool {
	w.lifecycleMu.Lock()
	defer w.lifecycleMu.Unlock()
	return w.stopped
}

// TriggerViewportFetch fetches OpenWaters AIS vessels around a newly focused coordinate (debounced per ~1.5° cell).
func (w *ShipWorker) TriggerViewportFetch(lat, lon float64) {
	if w.isStopped() || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
		return
	}
	cellKey := fmt.Sprintf("%d:%d", int64(math.Round(lat/1.5)), int64(math.Round(lon/1.5)))
	now := time.Now().UnixMilli()

	w.mu.Lock()
	if last, ok := w.viewportLastFetch[cellKey]; ok && now-last < shipViewportDebounceMs {
		w.mu.Unlock()
		return
	}
	if _, exists := w.viewportLastFetch[cellKey]; !exists {
		w.viewportFetchOrder = append(w.viewportFetchOrder, cellKey)
	}
	w.viewportLastFetch[cellKey] = now
	for len(w.viewportLastFetch) > 60 && len(w.viewportFetchOrder) > 0 {
		oldest := w.viewportFetchOrder[0]
		w.viewportFetchOrder = w.viewportFetchOrder[1:]
		delete(w.viewportLastFetch, oldest)
	}
	w.mu.Unlock()

	box := clampShipFocusBox(lat, lon)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		records := w.fetchOpenWatersBBox(ctx, box)
		if len(records) > 0 && !w.isStopped() {
			w.store.UpsertBatch(records)
		}
	}()
}

func clampShipFocusBox(lat, lon float64) [4]float64 {
	return [4]float64{
		math.Max(-85, lat-2.1),
		math.Max(-180, lon-2.5),
		math.Min(85, lat+2.1),
		math.Min(180, lon+2.5),
	}
}

func (w *ShipWorker) fetchOpenWatersBBox(ctx context.Context, box [4]float64) []models.VehicleRecord {
	targetURL := fmt.Sprintf("%s?bbox=%.2f,%.2f,%.2f,%.2f", w.openWatersURL, box[0], box[1], box[2], box[3])
	reqCtx, cancel := context.WithTimeout(ctx, 9*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "LiveTracking3D/1.0")

	resp, err := w.httpClient.Do(req)
	if err != nil {
		return nil
	}
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || readErr != nil {
		return nil
	}
	return ParseOpenWatersFeatures(body, time.Now().UnixMilli())
}

// PollOpenWaters rotates across baseline Mediterranean/European boxes plus active focus points.
func (w *ShipWorker) PollOpenWaters(ctx context.Context) {
	if w.isStopped() {
		return
	}
	if w.shouldPoll != nil && !w.shouldPoll() {
		return
	}

	w.mu.Lock()
	if w.isPollingPublic {
		w.mu.Unlock()
		return
	}
	w.isPollingPublic = true
	boxes := make([][4]float64, 0, 5)
	for i := 0; i < 3; i++ {
		idx := (w.baselineCycleIdx + i) % len(baselineOpenWatersBBoxes)
		boxes = append(boxes, baselineOpenWatersBBoxes[idx])
	}
	w.baselineCycleIdx = (w.baselineCycleIdx + 3) % len(baselineOpenWatersBBoxes)
	w.mu.Unlock()

	defer func() {
		w.mu.Lock()
		w.isPollingPublic = false
		w.mu.Unlock()
	}()

	if w.getFocusPoints != nil {
		pts := w.getFocusPoints()
		for i := 0; i < len(pts) && i < 2; i++ {
			boxes = append(boxes, clampShipFocusBox(pts[i].Lat, pts[i].Lon))
		}
	}

	results := make([][]models.VehicleRecord, len(boxes))
	var wg sync.WaitGroup
	for i, b := range boxes {
		wg.Add(1)
		go func(idx int, box [4]float64) {
			defer wg.Done()
			results[idx] = w.fetchOpenWatersBBox(ctx, box)
		}(i, b)
	}
	wg.Wait()

	var merged []models.VehicleRecord
	for _, batch := range results {
		merged = append(merged, batch...)
	}
	if len(merged) > 0 && !w.isStopped() {
		w.store.UpsertBatch(merged)
	}
}

func (w *ShipWorker) refreshDigitrafficVesselsIfNeeded(ctx context.Context) {
	w.mu.Lock()
	fresh := time.Now().UnixMilli()-w.digitrafficMetaFetchAt < digitrafficMetaTTLMs
	w.mu.Unlock()
	if fresh {
		return
	}

	reqCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, w.digitrafficVesselsURL, nil)
	if err != nil {
		return
	}
	req.Header.Set("Digitraffic-User", "LiveTracking/1.0")
	req.Header.Set("Accept", "application/json")

	resp, err := w.httpClient.Do(req)
	if err != nil {
		return
	}
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 48<<20))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || readErr != nil {
		return
	}

	var list []struct {
		MMSI        json.RawMessage `json:"mmsi"`
		Name        string          `json:"name"`
		Destination string          `json:"destination"`
		CallSign    string          `json:"callSign"`
	}
	if err := json.Unmarshal(body, &list); err != nil {
		return
	}

	w.mu.Lock()
	for _, item := range list {
		mmsi := parseFlexibleID(item.MMSI)
		if mmsi == "" {
			continue
		}
		w.digitrafficVessels[mmsi] = DigitrafficVesselMeta{
			Name:        item.Name,
			Destination: item.Destination,
			CallSign:    item.CallSign,
		}
	}
	w.digitrafficMetaFetchAt = time.Now().UnixMilli()
	w.mu.Unlock()
}

// PollNordicFeeds queries Fintraffic Digitraffic and Norwegian Kystverket AIS feeds.
func (w *ShipWorker) PollNordicFeeds(ctx context.Context) {
	if w.isStopped() {
		return
	}
	if w.shouldPoll != nil && !w.shouldPoll() {
		return
	}

	w.mu.Lock()
	if w.isPollingNordic {
		w.mu.Unlock()
		return
	}
	w.isPollingNordic = true
	w.mu.Unlock()

	defer func() {
		w.mu.Lock()
		w.isPollingNordic = false
		w.mu.Unlock()
	}()

	w.refreshDigitrafficVesselsIfNeeded(ctx)

	w.mu.Lock()
	vesselCopy := make(map[string]DigitrafficVesselMeta, len(w.digitrafficVessels))
	for k, v := range w.digitrafficVessels {
		vesselCopy[k] = v
	}
	w.mu.Unlock()

	var (
		wg       sync.WaitGroup
		dtBatch  []models.VehicleRecord
		kdBatch  []models.VehicleRecord
		nowMs    = time.Now().UnixMilli()
	)

	wg.Add(2)
	go func() {
		defer wg.Done()
		reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, w.digitrafficLocationsURL, nil)
		if err != nil {
			return
		}
		req.Header.Set("Digitraffic-User", "LiveTracking/1.0")
		req.Header.Set("Accept", "application/json")
		resp, err := w.httpClient.Do(req)
		if err != nil {
			return
		}
		body, rErr := io.ReadAll(io.LimitReader(resp.Body, 48<<20))
		_ = resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 && rErr == nil {
			dtBatch = ParseDigitrafficFeatures(body, vesselCopy, nowMs)
		}
	}()
	go func() {
		defer wg.Done()
		reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, w.kystdatahusetURL, nil)
		if err != nil {
			return
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", parsers.DefaultUserAgent)
		resp, err := w.httpClient.Do(req)
		if err != nil {
			return
		}
		body, rErr := io.ReadAll(io.LimitReader(resp.Body, 48<<20))
		_ = resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 && rErr == nil {
			kdBatch = ParseKystdatahusetFeatures(body, nowMs)
		}
	}()
	wg.Wait()

	merged := make([]models.VehicleRecord, 0, len(dtBatch)+len(kdBatch))
	merged = append(merged, dtBatch...)
	merged = append(merged, kdBatch...)
	if len(merged) > 0 && !w.isStopped() {
		w.store.UpsertBatch(merged)
	}
}

type aisStreamPacket struct {
	Error    string `json:"error"`
	MetaData *struct {
		MMSI       json.RawMessage `json:"MMSI"`
		MMSIString string          `json:"MMSI_String"`
		ShipName   string          `json:"ShipName"`
		Latitude   *float64        `json:"latitude"`
		Longitude  *float64        `json:"longitude"`
	} `json:"MetaData"`
	Message *struct {
		PositionReport             *aisPosReport `json:"PositionReport"`
		StandardClassBPositionReport *aisPosReport `json:"StandardClassBPositionReport"`
	} `json:"Message"`
}

type aisPosReport struct {
	Latitude    *float64        `json:"Latitude"`
	Longitude   *float64        `json:"Longitude"`
	SOG         *float64        `json:"Sog"`
	COG         *float64        `json:"Cog"`
	TrueHeading *float64        `json:"TrueHeading"`
	UserID      json.RawMessage `json:"UserID"`
}

func (w *ShipWorker) runAISStreamLoop(ctx context.Context) {
	retryAttempt := 0
	for {
		if ctx.Err() != nil || w.isStopped() {
			return
		}

		dialCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		conn, _, err := websocket.Dial(dialCtx, w.aisStreamWSURL, nil)
		cancel()
		if err == nil {
			conn.SetReadLimit(256 * 1024)
			retryAttempt = 0
			log.Println("[ShipWorker] Connesso ad AISStream.io.")

			subPayload, _ := json.Marshal(map[string]any{
				"APIKey":             w.apiKey,
				"BoundingBoxes":      w.boundingBoxes,
				"FilterMessageTypes": []string{"PositionReport", "StandardClassBPositionReport"},
			})
			writeCtx, wCancel := context.WithTimeout(ctx, 5*time.Second)
			err = conn.Write(writeCtx, websocket.MessageText, subPayload)
			wCancel()

			if err == nil {
				for {
					_, msgBytes, rErr := conn.Read(ctx)
					if rErr != nil {
						break
					}
					w.handleAISStreamPacket(msgBytes)
				}
			}
			_ = conn.CloseNow()
		}

		if ctx.Err() != nil || w.isStopped() {
			return
		}
		delay := time.Duration(math.Min(30_000, 2_000*math.Pow(2, float64(retryAttempt)))) * time.Millisecond
		retryAttempt++

		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-ctx.Done():
			timer.Stop()
			return
		}
	}
}

func (w *ShipWorker) handleAISStreamPacket(raw []byte) {
	var pkt aisStreamPacket
	if err := json.Unmarshal(raw, &pkt); err != nil {
		return
	}
	if pkt.Error != "" {
		log.Printf("[ShipWorker] Errore AISStream: %s", pkt.Error)
		return
	}
	if pkt.Message == nil {
		return
	}
	report := pkt.Message.PositionReport
	if report == nil {
		report = pkt.Message.StandardClassBPositionReport
	}
	if report == nil {
		return
	}

	var latPtr, lonPtr *float64
	if report.Latitude != nil {
		latPtr = report.Latitude
	} else if pkt.MetaData != nil {
		latPtr = pkt.MetaData.Latitude
	}
	if report.Longitude != nil {
		lonPtr = report.Longitude
	} else if pkt.MetaData != nil {
		lonPtr = pkt.MetaData.Longitude
	}
	if latPtr == nil || lonPtr == nil {
		return
	}
	lat, lon, ok := extractValidLatLon(*latPtr, *lonPtr, true, true)
	if !ok {
		return
	}

	var mmsi string
	if pkt.MetaData != nil {
		mmsi = strings.TrimSpace(pkt.MetaData.MMSIString)
		if mmsi == "" {
			mmsi = parseFlexibleID(pkt.MetaData.MMSI)
		}
	}
	if mmsi == "" {
		mmsi = parseFlexibleID(report.UserID)
	}
	if mmsi == "" {
		return
	}

	var shipName string
	if pkt.MetaData != nil {
		shipName = strings.TrimSpace(pkt.MetaData.ShipName)
	}
	callsign := shipName
	if callsign == "" {
		callsign = "MMSI " + mmsi
	}

	w.store.Upsert(models.VehicleRecord{
		ID:        "ship:" + mmsi,
		Type:      models.VehicleShip,
		Callsign:  callsign,
		Lat:       lat,
		Lon:       lon,
		Altitude:  0,
		Speed:     normalizeKnotsSpeed(report.SOG),
		Heading:   normalizeShipHeading(report.TrueHeading, report.COG),
		UpdatedAt: time.Now().UnixMilli(),
		Meta: &models.VehicleMeta{
			Operator: "Traffico Marittimo AIS",
			MMSI:     mmsi,
			Source:   "aisstream",
		},
	})
}
