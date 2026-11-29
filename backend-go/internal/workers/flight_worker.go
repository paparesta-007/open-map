package workers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/parsers"
	"livetracking-backend/internal/store"
)

const (
	knotsToMS               = 0.514444
	feetToMeters            = 0.3048
	minFlightPollIntervalMs = 1800
	defFlightPollIntervalMs = 2200
)

// HubPoint represents a geographic center + search radius in nautical miles for ADS-B or ship polling.
type HubPoint struct {
	Lat      float64
	Lon      float64
	RadiusNm float64
}

var helicopterTypes = map[string]struct{}{
	"A109": {}, "A119": {}, "A139": {}, "A169": {}, "A189": {}, "AS50": {}, "AS55": {}, "AS65": {},
	"B06": {}, "B212": {}, "B407": {}, "B412": {}, "B429": {}, "BK17": {}, "EC20": {}, "EC30": {},
	"EC35": {}, "EC45": {}, "EC55": {}, "EC75": {}, "H125": {}, "H135": {}, "H145": {}, "H160": {},
	"MD52": {}, "NH90": {}, "R22": {}, "R44": {}, "R66": {}, "S76": {}, "S92": {}, "UH1": {},
}

var exactHeavies = map[string]struct{}{
	"C17": {}, "C5": {}, "C5M": {},
}

var heavyPrefixes = []string{
	"A38", "B74", "B77", "A35", "A34", "A33", "B78", "B76", "B75",
	"A30", "A310", "MD11", "DC10", "A400", "AN12", "B70", "IL76",
}

var regionalPrefixes = []string{
	"AT4", "AT7", "DH8", "CRJ", "E135", "E145", "SF34", "E170", "E175",
	"C56", "C68", "C750", "GLF", "GLEX", "CL3", "CL6", "FA", "LJ", "PC12", "PC24",
	"F50", "F70", "F100", "B190", "SW4", "D328", "E55P", "E50P",
}

var lightPrefixes = []string{
	"C15", "C17", "C18", "C20", "C21", "P28", "PA", "SR2", "DA2", "DA4", "DA6",
	"DR4", "M20", "BE3", "BE5", "BE7", "RV", "ULAC", "GLID", "TBM", "S22T",
}

var defaultFlightHubs = []HubPoint{
	{Lat: 45.25, Lon: 8.50, RadiusNm: 250},
	{Lat: 41.50, Lon: 13.20, RadiusNm: 250},
	{Lat: 50.80, Lon: 4.50, RadiusNm: 250},
	{Lat: 40.40, Lon: -3.70, RadiusNm: 250},
	{Lat: 59.50, Lon: 20.00, RadiusNm: 250},
	{Lat: 40.70, Lon: -74.00, RadiusNm: 250},
	{Lat: 34.00, Lon: -118.20, RadiusNm: 250},
	{Lat: 25.25, Lon: 55.35, RadiusNm: 250},
	{Lat: 35.68, Lon: 139.76, RadiusNm: 250},
}

// ClassifyAircraftSize classifies aircraft into heavy, medium, regional, light, or helicopter buckets.
func ClassifyAircraftSize(typeCode, category string, openSkyCat *int) models.AircraftSizeCategory {
	t := strings.ToUpper(strings.TrimSpace(typeCode))
	cat := strings.ToUpper(strings.TrimSpace(category))

	_, isHeliType := helicopterTypes[t]
	if cat == "A7" || (openSkyCat != nil && *openSkyCat == 8) || (t != "" && isHeliType) {
		return models.AircraftHelicopter
	}
	if t != "" {
		if _, ok := exactHeavies[t]; ok || hasAnyPrefix(t, heavyPrefixes) {
			return models.AircraftHeavy
		}
		if hasAnyPrefix(t, lightPrefixes) {
			return models.AircraftLight
		}
		if hasAnyPrefix(t, regionalPrefixes) {
			return models.AircraftRegional
		}
	}
	if cat == "A5" || (openSkyCat != nil && *openSkyCat == 6) {
		return models.AircraftHeavy
	}
	if cat == "A1" || (openSkyCat != nil && *openSkyCat == 2) {
		return models.AircraftLight
	}
	if cat == "A2" || (openSkyCat != nil && *openSkyCat == 3) {
		return models.AircraftRegional
	}
	if openSkyCat != nil && *openSkyCat == 5 {
		return models.AircraftHeavy
	}
	return models.AircraftMedium
}

func hasAnyPrefix(s string, prefixes []string) bool {
	for _, p := range prefixes {
		if strings.HasPrefix(s, p) {
			return true
		}
	}
	return false
}

func parseFlightHubs(raw string) []HubPoint {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return append([]HubPoint(nil), defaultFlightHubs...)
	}
	chunks := strings.Split(raw, ";")
	out := make([]HubPoint, 0, len(chunks))
	for _, c := range chunks {
		c = strings.TrimSpace(c)
		if c == "" {
			continue
		}
		parts := strings.Split(c, ",")
		if len(parts) < 2 {
			continue
		}
		lat, err1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
		lon, err2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
		if err1 != nil || err2 != nil || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			continue
		}
		radius := 250.0
		if len(parts) >= 3 {
			if r, err3 := strconv.ParseFloat(strings.TrimSpace(parts[2]), 64); err3 == nil && r > 0 {
				radius = r
			}
		}
		radius = geo.Clamp(radius, 25, 250)
		out = append(out, HubPoint{Lat: lat, Lon: lon, RadiusNm: radius})
	}
	if len(out) == 0 {
		return append([]HubPoint(nil), defaultFlightHubs...)
	}
	return out
}

// FlightOptions configures FlightWorker polling behavior.
type FlightOptions struct {
	Provider       string
	IntervalMs     int64
	HubsRaw        string
	GetFocusPoints func() []HubPoint
	ShouldPoll     func() bool
	HTTPClient     *http.Client
	AdsbURLBuilder func(host, latStr, lonStr string, dist int) string
	OpenSkyURL     string
}

// FlightWorker polls ADS-B v2 networks (adsb.fi / adsb.lol / airplanes.live) or OpenSky.
type FlightWorker struct {
	store          *store.SpatialStore
	provider       string
	interval       time.Duration
	hubs           []HubPoint
	getFocusPoints func() []HubPoint
	shouldPoll     func() bool
	httpClient     *http.Client
	adsbURLBuilder func(host, latStr, lonStr string, dist int) string
	openSkyURL     string

	mu              sync.Mutex
	recentFetches   map[string]int64
	recentOrder     []string
	hubCursor       int
	isPolling       bool
	lastImmediateAt int64

	lifecycleMu sync.Mutex
	running     bool
	stopCh      chan struct{}
	cancelFn    context.CancelFunc
}

type airVehiclesPayload struct {
	Ac       []adsbAircraft `json:"ac"`
	Aircraft []adsbAircraft `json:"aircraft"`
}

type adsbAircraft struct {
	Hex         string          `json:"hex"`
	Flight      string          `json:"flight"`
	Reg         string          `json:"r"`
	Type        string          `json:"t"`
	Category    string          `json:"category"`
	AltBaro     json.RawMessage `json:"alt_baro"`
	AltGeom     *float64        `json:"alt_geom"`
	GS          *float64        `json:"gs"`
	Track       *float64        `json:"track"`
	TrueHeading *float64        `json:"true_heading"`
	MagHeading  *float64        `json:"mag_heading"`
	Lat         *float64        `json:"lat"`
	Lon         *float64        `json:"lon"`
	Squawk      string          `json:"squawk"`
}

type openSkyPayload struct {
	States [][]any `json:"states"`
}

// NewFlightWorker creates a new FlightWorker configured from options and environment variables.
func NewFlightWorker(st *store.SpatialStore, opts *FlightOptions) *FlightWorker {
	var o FlightOptions
	if opts != nil {
		o = *opts
	}

	provider := strings.TrimSpace(o.Provider)
	if provider == "" {
		provider = strings.TrimSpace(os.Getenv("FLIGHT_PROVIDER"))
	}
	if provider == "" {
		provider = "adsb_fi"
	}
	provider = strings.ToLower(provider)

	intervalMs := o.IntervalMs
	if intervalMs <= 0 {
		intervalMs = int64(envIntWorker("FLIGHT_POLL_INTERVAL_MS", defFlightPollIntervalMs))
	}
	if intervalMs < minFlightPollIntervalMs {
		intervalMs = minFlightPollIntervalMs
	}

	hubsRaw := o.HubsRaw
	if hubsRaw == "" {
		hubsRaw = os.Getenv("FLIGHT_GLOBAL_HUBS")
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

	urlBuilder := o.AdsbURLBuilder
	if urlBuilder == nil {
		urlBuilder = defaultAdsbURLBuilder
	}

	openSkyURL := o.OpenSkyURL
	if openSkyURL == "" {
		openSkyURL = "https://opensky-network.org/api/states/all"
	}

	return &FlightWorker{
		store:          st,
		provider:       provider,
		interval:       time.Duration(intervalMs) * time.Millisecond,
		hubs:           parseFlightHubs(hubsRaw),
		getFocusPoints: o.GetFocusPoints,
		shouldPoll:     o.ShouldPoll,
		httpClient:     client,
		adsbURLBuilder: urlBuilder,
		openSkyURL:     openSkyURL,
		recentFetches:  make(map[string]int64, 64),
	}
}

func defaultAdsbURLBuilder(host, latStr, lonStr string, dist int) string {
	switch host {
	case "adsb_lol":
		return fmt.Sprintf("https://api.adsb.lol/v2/point/%s/%s/%d", latStr, lonStr, dist)
	case "airplanes_live":
		return fmt.Sprintf("https://api.airplanes.live/v2/point/%s/%s/%d", latStr, lonStr, dist)
	default:
		return fmt.Sprintf("https://opendata.adsb.fi/api/v2/lat/%s/lon/%s/dist/%d", latStr, lonStr, dist)
	}
}

func (w *FlightWorker) Start() {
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

	log.Printf("[FlightWorker] Avviato (provider=%s, interval=%s, hubs=%d)", w.provider, w.interval, len(w.hubs))

	go func() {
		if w.shouldPoll == nil || w.shouldPoll() {
			w.warmupInitialHubs(ctx)
		}
		ticker := time.NewTicker(w.interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_ = w.PollTick(ctx)
			case <-stopCh:
				return
			}
		}
	}()
}

func (w *FlightWorker) Stop() {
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

// TriggerViewportFetch immediately fetches ADS-B aircraft around a newly focused camera region.
func (w *FlightWorker) TriggerViewportFetch(lat, lon float64) {
	if w.provider == "opensky" || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
		return
	}
	now := time.Now().UnixMilli()
	bucketKey := fmt.Sprintf("%d:%d", int64(math.Round(lat/3.0)), int64(math.Round(lon/3.0)))

	w.mu.Lock()
	if now-w.lastImmediateAt < 1200 {
		w.mu.Unlock()
		return
	}
	if lastFetched, ok := w.recentFetches[bucketKey]; ok && now-lastFetched < 6000 {
		w.mu.Unlock()
		return
	}
	w.lastImmediateAt = now
	w.recordRecentFetchLocked(bucketKey, now)
	w.mu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 9*time.Second)
		defer cancel()
		_ = w.fetchAdsbPoint(ctx, HubPoint{Lat: lat, Lon: lon, RadiusNm: 250}, "adsb_lol")
	}()
}

func (w *FlightWorker) recordRecentFetchLocked(key string, now int64) {
	if len(w.recentFetches) > 200 {
		kept := w.recentOrder[:0]
		for _, k := range w.recentOrder {
			if ts, ok := w.recentFetches[k]; ok {
				if now-ts > 60_000 {
					delete(w.recentFetches, k)
				} else {
					kept = append(kept, k)
				}
			}
		}
		w.recentOrder = kept
		for len(w.recentFetches) > 200 && len(w.recentOrder) > 0 {
			oldest := w.recentOrder[0]
			w.recentOrder = w.recentOrder[1:]
			delete(w.recentFetches, oldest)
		}
	}
	if _, exists := w.recentFetches[key]; !exists {
		w.recentOrder = append(w.recentOrder, key)
	}
	w.recentFetches[key] = now
}

func (w *FlightWorker) warmupInitialHubs(ctx context.Context) {
	if w.provider == "opensky" {
		_ = w.pollOpenSky(ctx)
		return
	}
	northItaly := w.hubs[0]
	southItaly := northItaly
	if len(w.hubs) > 1 {
		southItaly = w.hubs[1]
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_ = w.fetchAdsbPoint(ctx, northItaly, "adsb_fi")
	}()
	go func() {
		defer wg.Done()
		_ = w.fetchAdsbPoint(ctx, southItaly, "adsb_lol")
	}()
	wg.Wait()
}

// PollTick executes one flight polling cycle across two ADS-B hubs or OpenSky.
func (w *FlightWorker) PollTick(ctx context.Context) error {
	if w.shouldPoll != nil && !w.shouldPoll() {
		return nil
	}

	w.mu.Lock()
	if w.isPolling {
		w.mu.Unlock()
		return nil
	}
	w.isPolling = true
	w.mu.Unlock()

	defer func() {
		w.mu.Lock()
		w.isPolling = false
		w.mu.Unlock()
	}()

	if w.provider == "opensky" {
		if err := w.pollOpenSky(ctx); err != nil {
			log.Printf("[FlightWorker] Errore polling: %v", err)
			return err
		}
		return nil
	}

	w.mu.Lock()
	hubA := w.hubs[w.hubCursor%len(w.hubs)]
	w.hubCursor++
	cursorB := w.hubCursor
	w.mu.Unlock()

	var focusPoints []HubPoint
	if w.getFocusPoints != nil {
		focusPoints = w.getFocusPoints()
	}

	var hubB HubPoint
	if len(focusPoints) > 0 {
		hubB = focusPoints[cursorB%len(focusPoints)]
	} else {
		w.mu.Lock()
		hubB = w.hubs[w.hubCursor%len(w.hubs)]
		w.hubCursor++
		w.mu.Unlock()
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_ = w.fetchAdsbPoint(ctx, hubA, "adsb_fi")
	}()
	go func() {
		defer wg.Done()
		_ = w.fetchAdsbPoint(ctx, hubB, "adsb_lol")
	}()
	wg.Wait()
	return nil
}

func (w *FlightWorker) fetchAdsbPoint(ctx context.Context, point HubPoint, preferredHost string) error {
	latStr := fmt.Sprintf("%.3f", point.Lat)
	lonStr := fmt.Sprintf("%.3f", point.Lon)
	dist := int(math.Round(point.RadiusNm))

	activeHost := preferredHost
	body, status, err := w.doJSONGet(ctx, w.adsbURLBuilder(activeHost, latStr, lonStr, dist), nil, 8*time.Second)
	if err != nil || status < 200 || status >= 300 {
		if activeHost == "adsb_fi" {
			activeHost = "adsb_lol"
		} else {
			activeHost = "adsb_fi"
		}
		body, status, err = w.doJSONGet(ctx, w.adsbURLBuilder(activeHost, latStr, lonStr, dist), nil, 8*time.Second)
	}
	if err != nil || status < 200 || status >= 300 {
		if err != nil {
			return err
		}
		return fmt.Errorf("HTTP %d", status)
	}

	now := time.Now().UnixMilli()
	bucketKey := fmt.Sprintf("%d:%d", int64(math.Round(point.Lat/3.0)), int64(math.Round(point.Lon/3.0)))
	w.mu.Lock()
	w.recordRecentFetchLocked(bucketKey, now)
	w.mu.Unlock()

	batch := ParseAdsbV2(body, activeHost, w.store, now)
	if len(batch) > 0 {
		w.store.UpsertBatch(batch)
	}
	return nil
}

// ParseAdsbV2 parses ADS-B Exchange v2 responses from adsb.fi, adsb.lol, or airplanes.live.
func ParseAdsbV2(raw []byte, activeHost string, st *store.SpatialStore, nowMs int64) []models.VehicleRecord {
	var payload airVehiclesPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil
	}
	list := payload.Ac
	if len(list) == 0 {
		list = payload.Aircraft
	}
	if len(list) == 0 {
		return nil
	}

	batch := make([]models.VehicleRecord, 0, len(list))
	for _, ac := range list {
		if ac.Lat == nil || ac.Lon == nil || strings.TrimSpace(ac.Hex) == "" {
			continue
		}
		lat, lon := *ac.Lat, *ac.Lon
		if !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			continue
		}

		id := "air:" + strings.ToLower(strings.TrimSpace(ac.Hex))
		var prev models.VehicleRecord
		hasPrev := false
		if st != nil {
			prev, hasPrev = st.Get(id)
		}

		altitude := 0.0
		isGround, baroFeet, hasBaroNum := parseAltBaro(ac.AltBaro)
		if hasBaroNum {
			altitude = math.Max(0, baroFeet*feetToMeters)
		} else if ac.AltGeom != nil && geo.IsFinite(*ac.AltGeom) {
			altitude = math.Max(0, *ac.AltGeom*feetToMeters)
		} else if !isGround && hasPrev {
			altitude = prev.Altitude
		}

		speed := 0.0
		if ac.GS != nil && geo.IsFinite(*ac.GS) {
			speed = math.Max(0, *ac.GS*knotsToMS)
		} else if hasPrev {
			speed = prev.Speed
		}

		heading := 0.0
		hasTrack := ac.Track != nil && geo.IsFinite(*ac.Track)
		switch {
		case hasTrack:
			heading = *ac.Track
		case ac.TrueHeading != nil && geo.IsFinite(*ac.TrueHeading):
			heading = *ac.TrueHeading
		case ac.MagHeading != nil && geo.IsFinite(*ac.MagHeading):
			heading = *ac.MagHeading
		case hasPrev:
			heading = prev.Heading
		}

		if hasPrev && (!hasTrack || *ac.Track == 0 || speed == 0) {
			dtSec := float64(nowMs-prev.UpdatedAt) / 1000.0
			distM := geo.HaversineMeters(prev.Lat, prev.Lon, lat, lon)
			if dtSec >= 1 && dtSec <= 45 && distM > 20 {
				if speed == 0 {
					speed = math.Min(340, distM/dtSec)
				}
				if !hasTrack {
					heading = geo.ComputeBearingDegrees(prev.Lat, prev.Lon, lat, lon)
				}
			}
		}

		typeCode := strings.ToUpper(strings.TrimSpace(ac.Type))
		aircraftSize := ClassifyAircraftSize(typeCode, ac.Category, nil)
		isHelicopter := aircraftSize == models.AircraftHelicopter

		callsign := strings.TrimSpace(ac.Flight)
		if callsign == "" {
			callsign = strings.TrimSpace(ac.Reg)
		}
		if callsign == "" {
			callsign = strings.ToUpper(strings.TrimSpace(ac.Hex))
		}

		op := "Volo ADS-B"
		if isHelicopter {
			op = "Elicottero ADS-B"
		}

		batch = append(batch, models.VehicleRecord{
			ID:        id,
			Type:      models.VehicleAircraft,
			Callsign:  callsign,
			Lat:       lat,
			Lon:       lon,
			Altitude:  altitude,
			Speed:     speed,
			Heading:   heading,
			UpdatedAt: nowMs,
			Meta: &models.VehicleMeta{
				Operator:     op,
				Squawk:       ac.Squawk,
				Registration: strings.TrimSpace(ac.Reg),
				AircraftType: typeCode,
				AircraftSize: aircraftSize,
				IsHelicopter: &isHelicopter,
				Source:       activeHost,
			},
		})
	}
	return batch
}

func parseAltBaro(raw json.RawMessage) (isGround bool, feet float64, ok bool) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return false, 0, false
	}
	if trimmed == `"ground"` {
		return true, 0, false
	}
	v, err := strconv.ParseFloat(trimmed, 64)
	if err != nil || !geo.IsFinite(v) {
		return false, 0, false
	}
	return false, v, true
}

func (w *FlightWorker) pollOpenSky(ctx context.Context) error {
	var extraHeaders map[string]string
	user := strings.TrimSpace(os.Getenv("OPENSKY_USERNAME"))
	pass := strings.TrimSpace(os.Getenv("OPENSKY_PASSWORD"))
	if user != "" && pass != "" {
		token := base64.StdEncoding.EncodeToString([]byte(user + ":" + pass))
		extraHeaders = map[string]string{
			"Authorization": "Basic " + token,
		}
	}

	body, status, err := w.doJSONGet(ctx, w.openSkyURL, extraHeaders, 12*time.Second)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("HTTP %d da OpenSky", status)
	}

	batch, err := ParseOpenSkyStates(body, time.Now().UnixMilli())
	if err != nil {
		return err
	}
	if len(batch) > 0 {
		w.store.UpsertBatch(batch)
	}
	return nil
}

// ParseOpenSkyStates parses OpenSky Network `/api/states/all` JSON state arrays.
func ParseOpenSkyStates(raw []byte, nowMs int64) ([]models.VehicleRecord, error) {
	var payload openSkyPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, err
	}
	if len(payload.States) == 0 {
		return nil, nil
	}

	batch := make([]models.VehicleRecord, 0, len(payload.States))
	for _, s := range payload.States {
		if len(s) < 11 {
			continue
		}
		icao24, _ := s[0].(string)
		icao24 = strings.TrimSpace(icao24)
		lat, latOK := asFloat64(s[6])
		lon, lonOK := asFloat64(s[5])
		if icao24 == "" || !latOK || !lonOK {
			continue
		}

		callsignRaw, _ := s[1].(string)
		callsignRaw = strings.TrimSpace(callsignRaw)
		originCountry, _ := s[2].(string)
		baroAlt, _ := asFloat64(s[7])
		onGround, _ := s[8].(bool)
		velocity, _ := asFloat64(s[9])
		trueTrack, _ := asFloat64(s[10])

		geoAlt := baroAlt
		if len(s) > 13 {
			if g, ok := asFloat64(s[13]); ok {
				geoAlt = g
			}
		}

		var openSkyCat *int
		if len(s) > 17 {
			if c, ok := asFloat64(s[17]); ok {
				ci := int(c)
				openSkyCat = &ci
			}
		}

		aircraftSize := ClassifyAircraftSize("", "", openSkyCat)
		isHelicopter := aircraftSize == models.AircraftHelicopter

		alt := 0.0
		if !onGround {
			if geoAlt > 0 {
				alt = geoAlt
			} else if baroAlt > 0 {
				alt = baroAlt
			}
		}

		callsign := callsignRaw
		if callsign == "" {
			callsign = strings.ToUpper(icao24)
		}

		op := "Volo OpenSky"
		if isHelicopter {
			op = "Elicottero OpenSky"
		}

		batch = append(batch, models.VehicleRecord{
			ID:        "air:" + strings.ToLower(icao24),
			Type:      models.VehicleAircraft,
			Callsign:  callsign,
			Lat:       lat,
			Lon:       lon,
			Altitude:  alt,
			Speed:     math.Max(0, velocity),
			Heading:   trueTrack,
			UpdatedAt: nowMs,
			Meta: &models.VehicleMeta{
				Operator:     op,
				Origin:       originCountry,
				AircraftSize: aircraftSize,
				IsHelicopter: &isHelicopter,
				Source:       "opensky",
			},
		})
	}
	return batch, nil
}

func asFloat64(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		if geo.IsFinite(x) {
			return x, true
		}
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	case json.Number:
		f, err := x.Float64()
		if err == nil && geo.IsFinite(f) {
			return f, true
		}
	}
	return 0, false
}

func (w *FlightWorker) doJSONGet(
	ctx context.Context,
	targetURL string,
	extraHeaders map[string]string,
	timeout time.Duration,
) ([]byte, int, error) {
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", parsers.DefaultUserAgent)
	for k, v := range extraHeaders {
		req.Header.Set(k, v)
	}

	resp, err := w.httpClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	body, readErr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if readErr != nil {
		return nil, resp.StatusCode, readErr
	}
	return body, resp.StatusCode, nil
}
