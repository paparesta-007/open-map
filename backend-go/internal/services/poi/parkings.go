package poi

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

const (
	defaultTorinoPkURL   = "https://opendata.5t.torino.it/get_pk"
	defaultFirenzePkURL  = "https://data.comune.fi.it/datastore/download.php?id=6301&type=99&format=url&file_format=geojson&file_id=23101"
	defaultBolognaPkURL  = "https://opendata.comune.bologna.it/api/explore/v2.1/catalog/datasets/disponibilita-parcheggi-vigente/records?limit=50"
	defaultVeronaAMT3URL = "https://api.amt3.it/"
	defaultODHBaseURL    = "https://mobility.api.opendatahub.com"

	parkingRefreshInterval = 120 * time.Second
	parkingFetchTimeout    = 10 * time.Second
	odhFreshnessHours      = 48
	odhStationsCacheTTL    = 6 * time.Hour
)

type verifiedVeronaSpot struct {
	lat     float64
	lon     float64
	address string
}

var veronaAMT3Locations = map[string]verifiedVeronaSpot{
	"211": {lat: 45.4331575, lon: 10.9950907, address: "Via dello Zappatore / Tribunale, Verona"},
	"212": {lat: 45.4329632, lon: 10.9842079, address: "Piazzale Porta Nuova Est, Verona"},
	"213": {lat: 45.4320543, lon: 10.9822181, address: "Piazzale Porta Nuova Ovest, Verona"},
	"216": {lat: 45.4366062, lon: 11.0039913, address: "Viale dell’Università 4, Verona"},
	"217": {lat: 45.4309369, lon: 11.0053998, address: "Via Campo Marzo / Ex Gasometro, Verona"},
	"218": {lat: 45.434239, lon: 11.0020321, address: "Via Campo Marzo · Terminal Bus, Verona"},
	"219": {lat: 45.4332535, lon: 10.9791451, address: "Via Gianattilio Dalla Bona / Porta Palio, Verona"},
}

var (
	xmlAttrRe       = regexp.MustCompile(`([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"`)
	torinoGenTimeRe = regexp.MustCompile(`(?i)generation_time\s*=\s*"([^"]+)"`)
	torinoPKDataRe  = regexp.MustCompile(`(?is)<PK_data\b([^>]*)/?>`)
)

// ParkingMetrics holds normalized spot counts, occupancy percentage, and availability status.
type ParkingMetrics struct {
	FreeSpots     *int
	OccupiedSpots *int
	TotalSpots    *int
	OccupancyPct  *float64
	Availability  string
}

func parseNonNegIntAny(val any) *int {
	if val == nil {
		return nil
	}
	f, ok := toFloat64(val)
	if !ok || f < 0 {
		return nil
	}
	n := int(math.Round(f))
	return &n
}

func parseCoordAny(val any) (float64, bool) {
	if val == nil {
		return 0, false
	}
	return toFloat64(val)
}

func anyToString(val any) string {
	if val == nil {
		return ""
	}
	switch x := val.(type) {
	case string:
		return strings.TrimSpace(x)
	case float64:
		if x == math.Trunc(x) {
			return strconv.FormatInt(int64(x), 10)
		}
		return strconv.FormatFloat(x, 'f', -1, 64)
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case bool:
		return strconv.FormatBool(x)
	default:
		return strings.TrimSpace(fmt.Sprint(x))
	}
}

func isItalyParkingCoord(lat, lon float64) bool {
	return lat >= 35.0 && lat <= 47.6 && lon >= 6.4 && lon <= 19.0
}

// ComputeParkingMetrics computes consistent free/occupied/total counts and availability level.
func ComputeParkingMetrics(free, occupied, total *int) *ParkingMetrics {
	var fPtr, oPtr, tPtr *int
	if free != nil {
		v := *free
		fPtr = &v
	}
	if occupied != nil {
		v := *occupied
		oPtr = &v
	}
	if total != nil && *total > 0 {
		v := *total
		tPtr = &v
	}

	if fPtr == nil && oPtr == nil {
		return nil
	}

	if tPtr != nil {
		if fPtr != nil && oPtr == nil {
			occ := *tPtr - *fPtr
			if occ < 0 {
				occ = 0
			}
			oPtr = &occ
		} else if oPtr != nil && fPtr == nil {
			fr := *tPtr - *oPtr
			if fr < 0 {
				fr = 0
			}
			fPtr = &fr
		} else if fPtr != nil && oPtr != nil && *fPtr+*oPtr != *tPtr && *tPtr >= *fPtr {
			occ := *tPtr - *fPtr
			if occ < 0 {
				occ = 0
			}
			oPtr = &occ
		}
	} else if fPtr != nil && oPtr != nil {
		sum := *fPtr + *oPtr
		tPtr = &sum
	}

	var occPct *float64
	if tPtr != nil && *tPtr > 0 && oPtr != nil {
		pct := geo.Clamp(math.Round((float64(*oPtr)/float64(*tPtr))*100.0), 0, 100)
		occPct = &pct
	}

	availability := "ok"
	if (fPtr != nil && *fPtr == 0) || (occPct != nil && *occPct == 100) {
		availability = "full"
	} else if (fPtr != nil && *fPtr < 15) || (occPct != nil && *occPct >= 85) {
		availability = "low"
	}

	return &ParkingMetrics{
		FreeSpots:     fPtr,
		OccupiedSpots: oPtr,
		TotalSpots:    tPtr,
		OccupancyPct:  occPct,
		Availability:  availability,
	}
}

func extractXMLAttributes(attrString string) map[string]string {
	matches := xmlAttrRe.FindAllStringSubmatch(attrString, -1)
	attrs := make(map[string]string, len(matches))
	for _, m := range matches {
		attrs[m[1]] = m[2]
	}
	return attrs
}

// ParseTorino5tXML parses Torino 5T parking availability XML into ParkingRecord items.
func ParseTorino5tXML(xmlStr string) []models.ParkingRecord {
	results := make([]models.ParkingRecord, 0)
	var generatedAt string
	if m := torinoGenTimeRe.FindStringSubmatch(xmlStr); len(m) > 1 {
		generatedAt = strings.TrimSpace(m[1])
	}

	for _, match := range torinoPKDataRe.FindAllStringSubmatch(xmlStr, -1) {
		attrs := extractXMLAttributes(match[1])
		if attrs["status"] != "1" {
			continue
		}
		id := strings.TrimSpace(attrs["ID"])
		name := strings.TrimSpace(attrs["Name"])
		lat, okLat := toFloat64(attrs["lat"])
		lonStr := attrs["lng"]
		if lonStr == "" {
			lonStr = attrs["lon"]
		}
		lon, okLon := toFloat64(lonStr)
		if id == "" || name == "" || !okLat || !okLon || !isItalyParkingCoord(lat, lon) {
			continue
		}
		free := parseNonNegIntAny(attrs["Free"])
		total := parseNonNegIntAny(attrs["Total"])
		metrics := ComputeParkingMetrics(free, nil, total)
		if metrics == nil {
			continue
		}

		results = append(results, models.ParkingRecord{
			ID:            "torino:" + id,
			Source:        "torino-5t",
			Name:          name,
			City:          "Torino",
			Operator:      "GTT / 5T Torino",
			Lat:           lat,
			Lon:           lon,
			FreeSpots:     metrics.FreeSpots,
			OccupiedSpots: metrics.OccupiedSpots,
			TotalSpots:    metrics.TotalSpots,
			OccupancyPct:  metrics.OccupancyPct,
			Availability:  metrics.Availability,
			UpdatedAt:     generatedAt,
		})
	}
	return results
}

// ParseFirenzeGeoJSON parses Firenze Open Data parking GeoJSON into ParkingRecord items.
func ParseFirenzeGeoJSON(raw []byte) []models.ParkingRecord {
	var payload struct {
		Features []struct {
			Geometry struct {
				Coordinates []any `json:"coordinates"`
			} `json:"geometry"`
			Properties map[string]any `json:"properties"`
		} `json:"features"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Features) == 0 {
		return []models.ParkingRecord{}
	}

	results := make([]models.ParkingRecord, 0, len(payload.Features))
	for _, f := range payload.Features {
		if len(f.Geometry.Coordinates) < 2 {
			continue
		}
		lon, okLon := parseCoordAny(f.Geometry.Coordinates[0])
		lat, okLat := parseCoordAny(f.Geometry.Coordinates[1])
		if !okLat || !okLon || !isItalyParkingCoord(lat, lon) {
			continue
		}
		p := f.Properties
		if p == nil {
			continue
		}
		name := anyToString(p["nome"])
		id := anyToString(p["id"])
		if id == "" {
			id = name
		}
		if id == "" || name == "" {
			continue
		}

		free := parseNonNegIntAny(p["posti_liberi"])
		total := parseNonNegIntAny(p["posti_totali"])
		metrics := ComputeParkingMetrics(free, nil, total)
		if metrics == nil {
			continue
		}

		city := anyToString(p["citta"])
		if city == "" {
			city = "Firenze"
		}
		results = append(results, models.ParkingRecord{
			ID:            "firenze:" + id,
			Source:        "firenze-opendata",
			Name:          name,
			City:          city,
			Operator:      "Firenze Parcheggi",
			Address:       anyToString(p["indirizzo"]),
			Lat:           lat,
			Lon:           lon,
			FreeSpots:     metrics.FreeSpots,
			OccupiedSpots: metrics.OccupiedSpots,
			TotalSpots:    metrics.TotalSpots,
			OccupancyPct:  metrics.OccupancyPct,
			Availability:  metrics.Availability,
			Schedule:      anyToString(p["orario"]),
			Tariffs:       anyToString(p["tariffe"]),
			UpdatedAt:     anyToString(p["ultimo_aggiornamento"]),
		})
	}
	return results
}

// ParseBolognaODSJSON parses Bologna Opendatasoft parking JSON into ParkingRecord items.
func ParseBolognaODSJSON(raw []byte) []models.ParkingRecord {
	var payload struct {
		Results []struct {
			GUID          any `json:"guid"`
			Parcheggio    any `json:"parcheggio"`
			PostiLiberi   any `json:"posti_liberi"`
			PostiOccupati any `json:"posti_occupati"`
			PostiTotali   any `json:"posti_totali"`
			Data          any `json:"data"`
			Coordinate    *struct {
				Lat any `json:"lat"`
				Lon any `json:"lon"`
			} `json:"coordinate"`
		} `json:"results"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Results) == 0 {
		return []models.ParkingRecord{}
	}

	results := make([]models.ParkingRecord, 0, len(payload.Results))
	for _, r := range payload.Results {
		name := anyToString(r.Parcheggio)
		id := anyToString(r.GUID)
		if id == "" {
			id = name
		}
		if r.Coordinate == nil {
			continue
		}
		lat, okLat := parseCoordAny(r.Coordinate.Lat)
		lon, okLon := parseCoordAny(r.Coordinate.Lon)
		if id == "" || name == "" || !okLat || !okLon || !isItalyParkingCoord(lat, lon) {
			continue
		}

		free := parseNonNegIntAny(r.PostiLiberi)
		occupied := parseNonNegIntAny(r.PostiOccupati)
		total := parseNonNegIntAny(r.PostiTotali)
		metrics := ComputeParkingMetrics(free, occupied, total)
		if metrics == nil {
			continue
		}

		results = append(results, models.ParkingRecord{
			ID:            "bologna:" + id,
			Source:        "bologna-ods",
			Name:          name,
			City:          "Bologna",
			Operator:      "BOMOB / Comune di Bologna",
			Lat:           lat,
			Lon:           lon,
			FreeSpots:     metrics.FreeSpots,
			OccupiedSpots: metrics.OccupiedSpots,
			TotalSpots:    metrics.TotalSpots,
			OccupancyPct:  metrics.OccupancyPct,
			Availability:  metrics.Availability,
			UpdatedAt:     anyToString(r.Data),
		})
	}
	return results
}

// ParseVeronaAMT3JSON parses Verona AMT3 parking JSON into ParkingRecord items.
func ParseVeronaAMT3JSON(raw []byte) []models.ParkingRecord {
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return []models.ParkingRecord{}
	}
	rowsRaw, ok := envelope["Numeri Parcheggi"]
	if !ok {
		return []models.ParkingRecord{}
	}
	var rows []struct {
		ID                          any `json:"id"`
		TS                          any `json:"ts"`
		Parcheggio                  any `json:"parcheggio"`
		PostiTotali                 any `json:"posti_totali"`
		PostiLiberi                 any `json:"posti_liberi"`
		ParkingNumberOfOccupiedSpc  any `json:"parkingNumberOfOccupiedSpaces"`
	}
	if err := json.Unmarshal(rowsRaw, &rows); err != nil {
		return []models.ParkingRecord{}
	}

	results := make([]models.ParkingRecord, 0, len(rows))
	for _, r := range rows {
		id := anyToString(r.ID)
		loc, hasLoc := veronaAMT3Locations[id]
		name := anyToString(r.Parcheggio)
		if id == "" || !hasLoc || name == "" {
			continue
		}
		free := parseNonNegIntAny(r.PostiLiberi)
		occupied := parseNonNegIntAny(r.ParkingNumberOfOccupiedSpc)
		total := parseNonNegIntAny(r.PostiTotali)
		metrics := ComputeParkingMetrics(free, occupied, total)
		if metrics == nil {
			continue
		}

		var updatedAt string
		if tsNum, okTS := toFloat64(r.TS); okTS && tsNum > 1_000_000_000 {
			updatedAt = time.Unix(int64(tsNum), 0).UTC().Format(time.RFC3339)
		}

		results = append(results, models.ParkingRecord{
			ID:            "verona:" + id,
			Source:        "verona-amt3",
			Name:          name,
			City:          "Verona",
			Operator:      "AMT3 Verona",
			Address:       loc.address,
			Lat:           loc.lat,
			Lon:           loc.lon,
			FreeSpots:     metrics.FreeSpots,
			OccupiedSpots: metrics.OccupiedSpots,
			TotalSpots:    metrics.TotalSpots,
			OccupancyPct:  metrics.OccupancyPct,
			Availability:  metrics.Availability,
			UpdatedAt:     updatedAt,
		})
	}
	return results
}

// ParseOpenDataHubStations joins OpenDataHub station metadata and latest live measurements for Alto Adige.
func ParseOpenDataHubStations(stationsRaw, latestRaw []byte) []models.ParkingRecord {
	var stationsPayload struct {
		Data []struct {
			SCode       string `json:"scode"`
			SName       string `json:"sname"`
			SOrigin     string `json:"sorigin"`
			SCoordinate *struct {
				X any `json:"x"`
				Y any `json:"y"`
			} `json:"scoordinate"`
			SMetadata *struct {
				Capacity     any    `json:"capacity"`
				Municipality string `json:"municipality"`
				MainAddress  string `json:"mainaddress"`
			} `json:"smetadata"`
		} `json:"data"`
	}
	var latestPayload struct {
		Data []struct {
			SCode      string `json:"scode"`
			SOrigin    string `json:"sorigin"`
			TName      string `json:"tname"`
			MValue     any    `json:"mvalue"`
			MValidTime string `json:"mvalidtime"`
		} `json:"data"`
	}
	if err := json.Unmarshal(stationsRaw, &stationsPayload); err != nil {
		return []models.ParkingRecord{}
	}
	if err := json.Unmarshal(latestRaw, &latestPayload); err != nil {
		return []models.ParkingRecord{}
	}
	if len(stationsPayload.Data) == 0 || len(latestPayload.Data) == 0 {
		return []models.ParkingRecord{}
	}

	type liveMeasure struct {
		free      *int
		occupied  *int
		updatedAt string
	}
	liveByKey := make(map[string]*liveMeasure, len(latestPayload.Data))
	for _, m := range latestPayload.Data {
		scode := strings.TrimSpace(m.SCode)
		sorigin := strings.TrimSpace(m.SOrigin)
		if scode == "" || sorigin == "" || strings.EqualFold(sorigin, "SBB") {
			continue
		}
		val := parseNonNegIntAny(m.MValue)
		if val == nil {
			continue
		}
		key := sorigin + "|" + scode
		entry, ok := liveByKey[key]
		if !ok {
			entry = &liveMeasure{}
			liveByKey[key] = entry
		}
		switch m.TName {
		case "free":
			entry.free = val
		case "occupied":
			entry.occupied = val
		}
		if m.MValidTime != "" && (entry.updatedAt == "" || m.MValidTime > entry.updatedAt) {
			entry.updatedAt = m.MValidTime
		}
	}

	results := make([]models.ParkingRecord, 0, len(stationsPayload.Data))
	for _, st := range stationsPayload.Data {
		scode := strings.TrimSpace(st.SCode)
		sorigin := strings.TrimSpace(st.SOrigin)
		if scode == "" || sorigin == "" || strings.EqualFold(sorigin, "SBB") {
			continue
		}
		live, ok := liveByKey[sorigin+"|"+scode]
		if !ok {
			continue
		}
		if st.SCoordinate == nil {
			continue
		}
		lat, okLat := parseCoordAny(st.SCoordinate.Y)
		lon, okLon := parseCoordAny(st.SCoordinate.X)
		if !okLat || !okLon || !isItalyParkingCoord(lat, lon) {
			continue
		}
		name := strings.TrimSpace(st.SName)
		if name == "" {
			name = scode
		}

		var total *int
		var municipality, address string
		if st.SMetadata != nil {
			t := parseNonNegIntAny(st.SMetadata.Capacity)
			if t != nil && *t > 0 {
				total = t
			}
			municipality = strings.TrimSpace(st.SMetadata.Municipality)
			address = strings.TrimSpace(st.SMetadata.MainAddress)
		}

		metrics := ComputeParkingMetrics(live.free, live.occupied, total)
		if metrics == nil {
			continue
		}
		city := municipality
		if city == "" {
			city = sorigin
		}

		results = append(results, models.ParkingRecord{
			ID:            "odh:" + sorigin + ":" + scode,
			Source:        "altoadige-odh",
			Name:          name,
			City:          city,
			Operator:      sorigin,
			Address:       address,
			Lat:           lat,
			Lon:           lon,
			FreeSpots:     metrics.FreeSpots,
			OccupiedSpots: metrics.OccupiedSpots,
			TotalSpots:    metrics.TotalSpots,
			OccupancyPct:  metrics.OccupancyPct,
			Availability:  metrics.Availability,
			UpdatedAt:     live.updatedAt,
		})
	}
	return results
}

func emptyParkingSourceCounts() map[string]int {
	return map[string]int{
		"torino-5t":        0,
		"firenze-opendata": 0,
		"bologna-ods":      0,
		"verona-amt3":      0,
		"altoadige-odh":    0,
	}
}

// ParkingOption configures a ParkingService instance.
type ParkingOption func(*ParkingService)

// WithParkingHTTPClient sets a custom HTTP client for ParkingService.
func WithParkingHTTPClient(client *http.Client) ParkingOption {
	return func(s *ParkingService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithParkingURLs overrides the 5 parking feed URLs (primarily for tests).
func WithParkingURLs(torino, firenze, bologna, verona, odhBase string) ParkingOption {
	return func(s *ParkingService) {
		if torino != "" {
			s.torinoURL = torino
		}
		if firenze != "" {
			s.firenzeURL = firenze
		}
		if bologna != "" {
			s.bolognaURL = bologna
		}
		if verona != "" {
			s.veronaURL = verona
		}
		if odhBase != "" {
			s.odhBaseURL = strings.TrimRight(odhBase, "/")
		}
	}
}

// ParkingService polls and serves live municipal parking availability across Italian cities.
type ParkingService struct {
	client     *http.Client
	torinoURL  string
	firenzeURL string
	bolognaURL string
	veronaURL  string
	odhBaseURL string

	mu           sync.RWMutex
	parkings     []models.ParkingRecord
	byID         map[string]models.ParkingRecord
	sourceCounts map[string]int

	odhMu                sync.Mutex
	odhStationsRaw       []byte
	odhStationsFetchedAt time.Time

	refreshMu sync.Mutex
	inFlight  chan struct{}

	lifecycleMu sync.Mutex
	stopCh      chan struct{}
	stopped     bool
}

// NewParkingService creates a ParkingService with safe HTTP timeouts and source caches.
func NewParkingService(opts ...ParkingOption) *ParkingService {
	s := &ParkingService{
		client:       newDefaultHTTPClient(parkingFetchTimeout),
		torinoURL:    defaultTorinoPkURL,
		firenzeURL:   defaultFirenzePkURL,
		bolognaURL:   defaultBolognaPkURL,
		veronaURL:    defaultVeronaAMT3URL,
		odhBaseURL:   defaultODHBaseURL,
		parkings:     []models.ParkingRecord{},
		byID:         make(map[string]models.ParkingRecord),
		sourceCounts: emptyParkingSourceCounts(),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// Start begins periodic background polling of parking feeds.
func (s *ParkingService) Start() {
	s.lifecycleMu.Lock()
	if s.stopCh != nil && !s.stopped {
		s.lifecycleMu.Unlock()
		return
	}
	stopCh := make(chan struct{})
	s.stopCh = stopCh
	s.stopped = false
	s.lifecycleMu.Unlock()

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		s.Refresh(ctx)
		cancel()

		ticker := time.NewTicker(parkingRefreshInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				s.Refresh(ctx)
				cancel()
			case <-stopCh:
				return
			}
		}
	}()
}

// Stop halts background polling cleanly.
func (s *ParkingService) Stop() {
	s.lifecycleMu.Lock()
	defer s.lifecycleMu.Unlock()
	s.stopped = true
	if s.stopCh != nil {
		close(s.stopCh)
		s.stopCh = nil
	}
}

func (s *ParkingService) isStopped() bool {
	s.lifecycleMu.Lock()
	defer s.lifecycleMu.Unlock()
	return s.stopped
}

// Refresh fetches all 5 parking sources concurrently, deduplicating concurrent refresh calls.
func (s *ParkingService) Refresh(ctx context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}
	s.refreshMu.Lock()
	if s.inFlight != nil {
		waitCh := s.inFlight
		s.refreshMu.Unlock()
		select {
		case <-waitCh:
		case <-ctx.Done():
		}
		return
	}
	ch := make(chan struct{})
	s.inFlight = ch
	s.refreshMu.Unlock()

	defer func() {
		s.refreshMu.Lock()
		s.inFlight = nil
		s.refreshMu.Unlock()
		close(ch)
	}()

	s.doRefresh(ctx)
}

func (s *ParkingService) fetchTorino(ctx context.Context) ([]models.ParkingRecord, error) {
	status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, s.torinoURL, nil, nil, parkingFetchTimeout, enrichmentMaxBodyLen)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("torino HTTP %d", status)
	}
	return ParseTorino5tXML(string(raw)), nil
}

func (s *ParkingService) fetchFirenze(ctx context.Context) ([]models.ParkingRecord, error) {
	status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, s.firenzeURL, nil, nil, parkingFetchTimeout, enrichmentMaxBodyLen)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("firenze HTTP %d", status)
	}
	return ParseFirenzeGeoJSON(raw), nil
}

func (s *ParkingService) fetchBologna(ctx context.Context) ([]models.ParkingRecord, error) {
	status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, s.bolognaURL, nil, nil, parkingFetchTimeout, enrichmentMaxBodyLen)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("bologna HTTP %d", status)
	}
	return ParseBolognaODSJSON(raw), nil
}

func (s *ParkingService) fetchVerona(ctx context.Context) ([]models.ParkingRecord, error) {
	status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, s.veronaURL, nil, nil, parkingFetchTimeout, enrichmentMaxBodyLen)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("verona HTTP %d", status)
	}
	return ParseVeronaAMT3JSON(raw), nil
}

func (s *ParkingService) fetchAltoAdige(ctx context.Context) ([]models.ParkingRecord, error) {
	now := time.Now()
	s.odhMu.Lock()
	stationsRaw := s.odhStationsRaw
	fetchedAt := s.odhStationsFetchedAt
	s.odhMu.Unlock()

	if len(stationsRaw) == 0 || now.Sub(fetchedAt) > odhStationsCacheTTL {
		stURL := s.odhBaseURL + "/v2/flat,node/ParkingStation?limit=400"
		status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, stURL, nil, nil, parkingFetchTimeout, enrichmentMaxBodyLen)
		if err != nil {
			return nil, err
		}
		if status < 200 || status >= 300 {
			return nil, fmt.Errorf("ODH stations HTTP %d", status)
		}
		s.odhMu.Lock()
		s.odhStationsRaw = raw
		s.odhStationsFetchedAt = now
		s.odhMu.Unlock()
		stationsRaw = raw
	}

	cutoff := now.Add(-odhFreshnessHours * time.Hour).UTC().Format("2006-01-02T15:04:05")
	latestURL := fmt.Sprintf("%s/v2/flat/ParkingStation/*/latest?limit=2500&where=and(mvalidtime.gt.%s,tname.in.(free,occupied))", s.odhBaseURL, cutoff)
	status, _, latestRaw, err := doFetchBytes(ctx, s.client, http.MethodGet, latestURL, nil, nil, parkingFetchTimeout, enrichmentMaxBodyLen)
	if err != nil {
		return nil, err
	}
	if status < 200 || status >= 300 {
		return nil, fmt.Errorf("ODH latest HTTP %d", status)
	}
	return ParseOpenDataHubStations(stationsRaw, latestRaw), nil
}

func (s *ParkingService) doRefresh(ctx context.Context) {
	if s.isStopped() {
		return
	}

	type sourceTask struct {
		source string
		fn     func(context.Context) ([]models.ParkingRecord, error)
	}
	tasks := []sourceTask{
		{source: "torino-5t", fn: s.fetchTorino},
		{source: "firenze-opendata", fn: s.fetchFirenze},
		{source: "bologna-ods", fn: s.fetchBologna},
		{source: "verona-amt3", fn: s.fetchVerona},
		{source: "altoadige-odh", fn: s.fetchAltoAdige},
	}

	type sourceResult struct {
		records []models.ParkingRecord
		err     error
	}
	results := make([]sourceResult, len(tasks))
	var wg sync.WaitGroup
	for i, t := range tasks {
		wg.Add(1)
		go func(idx int, task sourceTask) {
			defer wg.Done()
			recs, err := task.fn(ctx)
			results[idx] = sourceResult{records: recs, err: err}
		}(i, t)
	}
	wg.Wait()

	if s.isStopped() {
		return
	}

	s.mu.RLock()
	prevBySource := make(map[string][]models.ParkingRecord, 5)
	for _, p := range s.parkings {
		prevBySource[p.Source] = append(prevBySource[p.Source], p)
	}
	s.mu.RUnlock()

	combined := make([]models.ParkingRecord, 0, 256)
	counts := emptyParkingSourceCounts()
	for i, t := range tasks {
		res := results[i]
		if res.err == nil && len(res.records) > 0 {
			counts[t.source] = len(res.records)
			combined = append(combined, res.records...)
		} else {
			cached := prevBySource[t.source]
			counts[t.source] = len(cached)
			combined = append(combined, cached...)
			if res.err != nil {
				log.Printf("[ParkingService] feed error %s: %v", t.source, res.err)
			}
		}
	}

	nextMap := make(map[string]models.ParkingRecord, len(combined))
	for _, rec := range combined {
		nextMap[rec.ID] = rec
	}

	s.mu.Lock()
	s.parkings = combined
	s.byID = nextMap
	s.sourceCounts = counts
	s.mu.Unlock()
}

// SetParkingsForTest seeds parking records directly (useful for unit tests).
func (s *ParkingService) SetParkingsForTest(records []models.ParkingRecord) {
	counts := emptyParkingSourceCounts()
	nextMap := make(map[string]models.ParkingRecord, len(records))
	copied := make([]models.ParkingRecord, len(records))
	copy(copied, records)
	for _, rec := range copied {
		nextMap[rec.ID] = rec
		counts[rec.Source]++
	}
	s.mu.Lock()
	s.parkings = copied
	s.byID = nextMap
	s.sourceCounts = counts
	s.mu.Unlock()
}

// GetSummary returns total parking count and per-source counts.
func (s *ParkingService) GetSummary() (int, map[string]int) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	counts := make(map[string]int, len(s.sourceCounts))
	for k, v := range s.sourceCounts {
		counts[k] = v
	}
	return len(s.parkings), counts
}

// GetParkingByID looks up a cached parking facility by its ID.
func (s *ParkingService) GetParkingByID(id string) (models.ParkingRecord, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	p, ok := s.byID[id]
	return p, ok
}

// GetParkingsInBounds returns parkings inside the bounding box capped at maxResults (default 300).
func (s *ParkingService) GetParkingsInBounds(bbox models.BoundingBox, maxResults int) models.ParkingsResponse {
	if maxResults <= 0 {
		maxResults = 300
	}
	s.mu.RLock()
	sourcesCopy := make(map[string]int, len(s.sourceCounts))
	for k, v := range s.sourceCounts {
		sourcesCopy[k] = v
	}
	matching := make([]models.ParkingRecord, 0, 32)
	for _, p := range s.parkings {
		if geo.BBoxContains(bbox, p.Lat, p.Lon) {
			matching = append(matching, p)
			if len(matching) >= maxResults {
				break
			}
		}
	}
	s.mu.RUnlock()

	return models.ParkingsResponse{
		Total:    len(matching),
		Sources:  sourcesCopy,
		Parkings: matching,
	}
}

// SearchParkings searches cached parkings by name, city, address, or operator, optionally ranked by distance.
func (s *ParkingService) SearchParkings(query string, refLat, refLon *float64, limit int) []models.ParkingRecord {
	if limit <= 0 {
		limit = 8
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if len(q) < 2 {
		return []models.ParkingRecord{}
	}

	type scoredRec struct {
		score float64
		rec   models.ParkingRecord
	}

	s.mu.RLock()
	scored := make([]scoredRec, 0, 16)
	for _, rec := range s.parkings {
		nameL := strings.ToLower(rec.Name)
		cityL := strings.ToLower(rec.City)
		addrL := strings.ToLower(rec.Address)
		opL := strings.ToLower(rec.Operator)

		if !strings.Contains(nameL, q) &&
			!strings.Contains(cityL, q) &&
			!strings.Contains(addrL, q) &&
			!strings.Contains(opL, q) {
			continue
		}

		score := 10.0
		switch {
		case strings.HasPrefix(nameL, q):
			score = 60.0
		case strings.HasPrefix(cityL, q):
			score = 50.0
		case strings.Contains(nameL, q):
			score = 35.0
		case strings.Contains(cityL, q):
			score = 25.0
		}

		if refLat != nil && refLon != nil {
			km := geo.HaversineMeters(*refLat, *refLon, rec.Lat, rec.Lon) / 1000.0
			score += math.Max(0, 30.0-math.Min(30.0, km*0.25))
		}
		scored = append(scored, scoredRec{score: score, rec: rec})
	}
	s.mu.RUnlock()

	sort.Slice(scored, func(i, j int) bool {
		return scored[i].score > scored[j].score
	})
	if len(scored) > limit {
		scored = scored[:limit]
	}
	out := make([]models.ParkingRecord, len(scored))
	for i := range scored {
		out[i] = scored[i].rec
	}
	return out
}
