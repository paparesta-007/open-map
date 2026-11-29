package httpapi

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/andybalholm/brotli"
	"github.com/coder/websocket"

	"livetracking-backend/internal/models"
	"livetracking-backend/internal/services/planner"
	"livetracking-backend/internal/services/poi"
	"livetracking-backend/internal/store"
	"livetracking-backend/internal/ws"
)

type stubRouteAPI struct {
	partialStops  bool
	stops         []models.MapStopPin
	lastMaxStops  int
	lastOnlyTrain bool
	prewarmedLat  float64
	prewarmedLon  float64
}

func (r *stubRouteAPI) GetVehicleRoute(_ context.Context, vehicleID string) (*models.VehicleRouteDetails, error) {
	if vehicleID == "unknown-id" {
		return nil, nil
	}
	return &models.VehicleRouteDetails{
		VehicleID:      vehicleID,
		RouteShortName: "2",
		PreviousStops:  []models.RouteStopInfo{},
		UpcomingStops:  []models.RouteStopInfo{},
		AllStops:       []models.RouteStopInfo{},
		Shape:          []models.CoordPair{{45.07, 7.68}},
		Trail:          []models.CoordPair{},
		Source:         "torino-gtt",
	}, nil
}

func (r *stubRouteAPI) GetTripStatus(_ context.Context, feedID, tripID string, opts TripStatusOptions) (*TripStatusResult, error) {
	if feedID != "torino-gtt" || tripID != "T4" {
		return nil, nil
	}
	line := opts.Line
	if line == "" {
		line = "4"
	}
	return &TripStatusResult{
		Vehicle: models.VehicleRecord{
			ID:       fmt.Sprintf("trip:%s:%s", feedID, tripID),
			Type:     models.VehicleTram,
			Callsign: "Linea " + line,
			Lat:      45.065,
			Lon:      7.681,
		},
		Route: models.VehicleRouteDetails{
			VehicleID:      fmt.Sprintf("trip:%s:%s", feedID, tripID),
			RouteShortName: line,
			PreviousStops:  []models.RouteStopInfo{},
			UpcomingStops:  []models.RouteStopInfo{},
			AllStops:       []models.RouteStopInfo{},
			Shape:          []models.CoordPair{},
			Trail:          []models.CoordPair{},
			Source:         feedID,
		},
	}, nil
}

func (r *stubRouteAPI) GetStopsInBoundsDetailed(_ context.Context, _ models.BoundingBox, maxStops int, onlyTrainStations bool) (StopsBoundsResult, error) {
	r.lastMaxStops = maxStops
	r.lastOnlyTrain = onlyTrainStations
	return StopsBoundsResult{
		Stops:     r.stops,
		Partial:   r.partialStops,
		Truncated: false,
	}, nil
}

func (r *stubRouteAPI) PrewarmViewport(lat, lon float64) {
	r.prewarmedLat = lat
	r.prewarmedLon = lon
}

func (r *stubRouteAPI) FindNearbyStop(_ context.Context, _ float64, _ float64, _ float64, nameHint string, _ string) (*models.MapStopPin, error) {
	if nameHint == "none" {
		return nil, nil
	}
	return &models.MapStopPin{
		StopID:      "S1",
		StopName:    "PORTA NUOVA",
		FeedID:      "torino-gtt",
		VehicleType: models.VehicleTram,
		Lat:         45.0622,
		Lon:         7.6782,
	}, nil
}

func (r *stubRouteAPI) SearchStops(_ context.Context, query string, _, _ *float64, _ int) ([]models.MapStopPin, error) {
	if strings.Contains(strings.ToLower(query), "porta") || strings.Contains(strings.ToLower(query), "torino") {
		return []models.MapStopPin{{StopID: "S1", StopName: "PORTA NUOVA", FeedID: "torino-gtt", VehicleType: models.VehicleTram, Lat: 45.0622, Lon: 7.6782}}, nil
	}
	return []models.MapStopPin{}, nil
}

func (r *stubRouteAPI) SearchRoutes(_ context.Context, _ string, _, _ *float64, _ int) ([]models.LineSearchResult, error) {
	return []models.LineSearchResult{{FeedID: "torino-gtt", City: "Torino", Operator: "GTT", RouteID: "4", Line: "4", VehicleType: models.VehicleTram}}, nil
}

func (r *stubRouteAPI) GetLineShape(_ context.Context, _, _ string) ([]models.CoordPair, error) {
	return []models.CoordPair{{45.0622, 7.6782}, {45.0706, 7.6868}}, nil
}

func (r *stubRouteAPI) GetLinesInBounds(_ context.Context, _ models.BoundingBox, _ int) ([]models.LineAreaEntry, error) {
	return []models.LineAreaEntry{{FeedID: "torino-gtt", Line: "4", VehicleType: models.VehicleTram, Operator: "GTT", City: "Torino", Shapes: [][]models.CoordPair{{{45.0622, 7.6782}, {45.0706, 7.6868}}}}}, nil
}

func (r *stubRouteAPI) GetLineTimetable(_ context.Context, feedID, line string, _ LineTimetableOptions) (*models.LineTimetableResponse, error) {
	if feedID != "torino-gtt" || line != "4" {
		return nil, nil
	}
	return &models.LineTimetableResponse{
		FeedID:      feedID,
		Line:        line,
		Operator:    "GTT",
		City:        "Torino",
		VehicleType: models.VehicleTram,
		Directions:  []models.LineTimetableDirection{},
	}, nil
}

func (r *stubRouteAPI) GetStopArrivals(_ context.Context, stopID string, _ StopArrivalsOptions) (*models.StopArrivalsResponse, error) {
	return &models.StopArrivalsResponse{
		StopID:       stopID,
		StopName:     "PORTA NUOVA",
		Lines:        []string{"4"},
		SiblingStops: []models.SiblingStopInfo{},
		Arrivals:     []models.StopArrivalInfo{{Line: "4", VehicleType: models.VehicleTram}},
	}, nil
}

func (r *stubRouteAPI) GetCacheSizes() map[string]int {
	return map[string]int{"static": 1}
}

type stubWebcamAPI struct {
	preview []byte
}

func (w *stubWebcamAPI) GetWebcamsInBounds(_ context.Context, _ models.BoundingBox, _ int) []models.WebcamRecord {
	return []models.WebcamRecord{{ID: "cam-1", Title: "Piazza Castello", Country: "IT", Category: "city", Lat: 45.07, Lon: 7.68, Source: "test"}}
}

func (w *stubWebcamAPI) FetchWebcamPreview(_ context.Context, id string, _ bool) (*poi.WebcamPreview, bool) {
	if id != "cam-1" {
		return nil, false
	}
	return &poi.WebcamPreview{Data: w.preview, ContentType: "image/jpeg"}, true
}

func (w *stubWebcamAPI) GetWebcamByID(_ context.Context, id string) (models.WebcamRecord, bool) {
	if id != "cam-1" {
		return models.WebcamRecord{}, false
	}
	return models.WebcamRecord{ID: "cam-1", Title: "Piazza Castello", Country: "IT", Category: "city", Lat: 45.07, Lon: 7.68, Source: "test"}, true
}

func (w *stubWebcamAPI) SearchWebcams(_ string, _ int) []models.WebcamRecord {
	return []models.WebcamRecord{{ID: "cam-1", Title: "Piazza Castello", Country: "IT", Category: "city", Lat: 45.07, Lon: 7.68, Source: "test"}}
}

type slowGeocodingAPI struct {
	delay time.Duration
}

func (g *slowGeocodingAPI) SearchPlaces(ctx context.Context, query string, _, _ *float64, _ int, _ bool) []models.PlaceSearchResult {
	if g.delay > 0 {
		select {
		case <-time.After(g.delay):
		case <-ctx.Done():
			return []models.PlaceSearchResult{}
		}
	}
	return []models.PlaceSearchResult{{ID: "place:1", Name: query, Kind: "city", Lat: 45.07, Lon: 7.68}}
}

func (g *slowGeocodingAPI) SearchLiveVehicles(st *store.SpatialStore, _ string, _, _ *float64, _ int) []models.VehicleRecord {
	return st.QueryBBox(models.BoundingBox{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180}, nil, 8, "", false)
}

func (g *slowGeocodingAPI) ReverseGeocode(_ context.Context, lat, lon float64, labelOverride string) models.PlaceSearchResult {
	name := labelOverride
	if name == "" {
		name = "Punto Test"
	}
	return models.PlaceSearchResult{ID: "rev:1", Name: name, Kind: "coordinate", Lat: lat, Lon: lon}
}

type stubEverydayAPI struct{}

func (e *stubEverydayAPI) GetInBounds(_ context.Context, _ models.BoundingBox, _ []models.EverydayLayerKey, _ poi.EverydayQueryOptions) models.EverydayOverlayResponse {
	return models.EverydayOverlayResponse{
		Total:    1,
		Counts:   map[string]int{"ev": 1},
		Items:    []models.EverydayPoiRecord{{ID: "ev:1", Layer: "ev", Category: "ev", Title: "Enel X", Lat: 45.07, Lon: 7.68, Source: "osm"}},
		ZtlZones: []models.ZtlZonePolygon{},
	}
}

func (e *stubEverydayAPI) GetByID(id string) (models.EverydayPoiRecord, bool) {
	if id != "ev:1" {
		return models.EverydayPoiRecord{}, false
	}
	return models.EverydayPoiRecord{ID: "ev:1", Layer: "ev", Category: "ev", Title: "Enel X", Lat: 45.07, Lon: 7.68, Source: "osm"}, true
}

func (e *stubEverydayAPI) GetEnvironmentPoint(_ context.Context, lat, lon float64) models.EnvironmentPointSummary {
	return models.EnvironmentPointSummary{Lat: lat, Lon: lon, UpdatedAt: "2026-11-29T18:00:00Z"}
}

func buildTestServer(t *testing.T, corsOrigin string, route *stubRouteAPI, geocoding GeocodingAPI) (*Server, *store.SpatialStore, *ws.Gateway) {
	t.Helper()
	st := store.NewSpatialStore(60_000)
	st.Upsert(models.VehicleRecord{
		ID:        "torino-gtt:9643U",
		Type:      models.VehicleBus,
		Callsign:  "Linea 2",
		Lat:       45.07,
		Lon:       7.68,
		Heading:   180,
		UpdatedAt: time.Now().UnixMilli(),
		Meta:      &models.VehicleMeta{Operator: "GTT Torino", City: "Torino", RouteID: "2"},
	})

	gw := ws.NewGateway(st, 10_000)

	fuel := poi.NewFuelPriceService()
	fuel.SeedStations([]models.FuelStationRecord{
		{ID: "fuel-1", Brand: "Eni", Name: "Eni Vittorio", City: "Torino", Lat: 45.062, Lon: 7.676, Prices: []models.FuelPriceEntry{{Fuel: "Benzina", Price: 1.789, IsSelf: true}}},
	}, "2026-11-29")

	parkings := poi.NewParkingService()
	free := 42
	parkings.SetParkingsForTest([]models.ParkingRecord{
		{ID: "pk-1", Source: "torino-5t", Name: "Roma San Carlo", City: "Torino", Lat: 45.0695, Lon: 7.6845, FreeSpots: &free},
	})

	gbfs := poi.NewGbfsService(poi.WithGbfsSystems([]poi.GbfsSystemConfig{
		{ID: "lime-torino", Operator: "Lime", BrandKey: "lime", City: "Torino", CenterLat: 45.062, CenterLon: 7.678, RadiusKm: 10},
	}))
	gbfs.SeedForTest("lime-torino", []models.MicromobilityRecord{
		{ID: "lime:123", SystemID: "lime-torino", Operator: "Lime", BrandKey: "lime", City: "Torino", Category: "scooter", Name: "Lime #123", Lat: 45.0615, Lon: 7.6785},
	})

	airports := poi.NewAirportService(nil, st)
	allowOSRM := false
	tp := planner.NewTripPlannerService(planner.Dependencies{
		Store:           st,
		Airports:        airports,
		Fuel:            fuel,
		Micromobility:   gbfs,
		Parkings:        parkings,
		AllowRemoteOSRM: &allowOSRM,
	})

	if route == nil {
		route = &stubRouteAPI{
			stops: []models.MapStopPin{{StopID: "S1", StopName: "PORTA NUOVA", FeedID: "torino-gtt", VehicleType: models.VehicleTram, Lat: 45.0622, Lon: 7.6782}},
		}
	}
	if geocoding == nil {
		geocoding = &slowGeocodingAPI{}
	}

	srv := NewServer(ServerConfig{
		CORSOrigin: corsOrigin,
		Store:      st,
		Gateway:    gw,
		Route:      route,
		Airports:   airports,
		Fuel:       fuel,
		Webcams:    &stubWebcamAPI{preview: make([]byte, 2048)},
		Parkings:   parkings,
		GBFS:       gbfs,
		Geocoding:  geocoding,
		Planner:    tp,
		Everyday:   &stubEverydayAPI{},
	})
	return srv, st, gw
}

func TestCORSMiddlewareAndPreflight(t *testing.T) {
	srv, _, _ := buildTestServer(t, "http://localhost:5173, https://transit.example.com", nil, nil)

	// Allowed origin
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set("Origin", "https://transit.example.com")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://transit.example.com" {
		t.Fatalf("expected ACAO https://transit.example.com, got %q", got)
	}
	if !strings.Contains(rec.Header().Get("Vary"), "Origin") {
		t.Fatalf("expected Vary to contain Origin, got %q", rec.Header().Get("Vary"))
	}

	// Disallowed origin
	req2 := httptest.NewRequest(http.MethodGet, "/health", nil)
	req2.Header.Set("Origin", "https://evil.example.com")
	rec2 := httptest.NewRecorder()
	srv.ServeHTTP(rec2, req2)
	if got := rec2.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("expected empty ACAO for disallowed origin, got %q", got)
	}

	// OPTIONS preflight
	preflight := httptest.NewRequest(http.MethodOptions, "/api/plan", nil)
	preflight.Header.Set("Origin", "http://localhost:5173")
	preflight.Header.Set("Access-Control-Request-Method", "GET")
	preflight.Header.Set("Access-Control-Request-Headers", "Content-Type")
	recPre := httptest.NewRecorder()
	srv.ServeHTTP(recPre, preflight)
	if recPre.Code != http.StatusNoContent {
		t.Fatalf("expected 204 on OPTIONS preflight, got %d", recPre.Code)
	}
	if recPre.Header().Get("Access-Control-Allow-Origin") != "http://localhost:5173" {
		t.Fatalf("expected ACAO on preflight, got %q", recPre.Header().Get("Access-Control-Allow-Origin"))
	}
	if !strings.Contains(recPre.Header().Get("Access-Control-Allow-Methods"), "GET") {
		t.Fatalf("expected GET in ACAM, got %q", recPre.Header().Get("Access-Control-Allow-Methods"))
	}

	// Wildcard CORS
	wildcardSrv, _, _ := buildTestServer(t, "*", nil, nil)
	reqW := httptest.NewRequest(http.MethodGet, "/health", nil)
	reqW.Header.Set("Origin", "https://any.example.com")
	recW := httptest.NewRecorder()
	wildcardSrv.ServeHTTP(recW, reqW)
	if recW.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("expected ACAO=*, got %q", recW.Header().Get("Access-Control-Allow-Origin"))
	}
}

func TestBrotliGzipCompressionAndThreshold(t *testing.T) {
	manyStops := make([]models.MapStopPin, 30)
	for i := range manyStops {
		manyStops[i] = models.MapStopPin{
			StopID:      fmt.Sprintf("STOP_%03d", i),
			StopName:    fmt.Sprintf("Fermata Torino Centro Numero %03d", i),
			FeedID:      "torino-gtt",
			VehicleType: models.VehicleTram,
			Lat:         45.06 + float64(i)*0.0005,
			Lon:         7.68 + float64(i)*0.0005,
		}
	}
	srv, _, _ := buildTestServer(t, "*", &stubRouteAPI{stops: manyStops}, nil)

	// 1. Small response (< 1024 bytes) must NOT be compressed
	smallReq := httptest.NewRequest(http.MethodGet, "/health", nil)
	smallReq.Header.Set("Accept-Encoding", "br, gzip")
	smallRec := httptest.NewRecorder()
	srv.ServeHTTP(smallRec, smallReq)
	if smallRec.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected no Content-Encoding for <1024B response, got %q", smallRec.Header().Get("Content-Encoding"))
	}

	// 2. Large JSON response (>= 1024 bytes) with br + gzip -> Brotli wins
	brReq := httptest.NewRequest(http.MethodGet, "/api/stops/bbox?minLat=45.0&maxLat=45.1&minLon=7.6&maxLon=7.7", nil)
	brReq.Header.Set("Accept-Encoding", "gzip, br")
	brRec := httptest.NewRecorder()
	srv.ServeHTTP(brRec, brReq)
	if brRec.Header().Get("Content-Encoding") != "br" {
		t.Fatalf("expected Content-Encoding=br, got %q", brRec.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(brRec.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("expected Vary to contain Accept-Encoding, got %q", brRec.Header().Get("Vary"))
	}
	brPlain, err := io.ReadAll(brotli.NewReader(brRec.Body))
	if err != nil {
		t.Fatalf("brotli decode failed: %v", err)
	}
	var stopsResp StopsBoundsResult
	if err := json.Unmarshal(brPlain, &stopsResp); err != nil || len(stopsResp.Stops) != 30 {
		t.Fatalf("expected 30 decoded stops from brotli, err=%v len=%d", err, len(stopsResp.Stops))
	}

	// 3. Large JSON response with gzip (or br;q=0) -> Gzip
	gzReq := httptest.NewRequest(http.MethodGet, "/api/stops/bbox?minLat=45.0&maxLat=45.1&minLon=7.6&maxLon=7.7", nil)
	gzReq.Header.Set("Accept-Encoding", "br;q=0, gzip")
	gzRec := httptest.NewRecorder()
	srv.ServeHTTP(gzRec, gzReq)
	if gzRec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected Content-Encoding=gzip, got %q", gzRec.Header().Get("Content-Encoding"))
	}
	gr, err := gzip.NewReader(gzRec.Body)
	if err != nil {
		t.Fatalf("gzip reader failed: %v", err)
	}
	defer gr.Close()
	gzPlain, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("gzip decode failed: %v", err)
	}
	var stopsRespGz StopsBoundsResult
	if err := json.Unmarshal(gzPlain, &stopsRespGz); err != nil || len(stopsRespGz.Stops) != 30 {
		t.Fatalf("expected 30 decoded stops from gzip, err=%v len=%d", err, len(stopsRespGz.Stops))
	}
}

func TestCacheControlSWRAndNoStore(t *testing.T) {
	route := &stubRouteAPI{
		stops: []models.MapStopPin{{StopID: "S1", StopName: "PN", FeedID: "torino-gtt", VehicleType: models.VehicleTram, Lat: 45.06, Lon: 7.67}},
	}
	srv, _, _ := buildTestServer(t, "*", route, nil)

	cases := []struct {
		url      string
		expected string
	}{
		{"/api/stops/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7", "public, max-age=300, stale-while-revalidate=3600"},
		{"/api/airports/bbox?minLat=44&maxLat=46&minLon=7&maxLon=8", "public, max-age=300, stale-while-revalidate=3600"},
		{"/api/lines/shape?feedId=torino-gtt&line=4", "public, max-age=300, stale-while-revalidate=3600"},
		{"/api/lines/area?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7", "public, max-age=300, stale-while-revalidate=3600"},
		{"/api/lines/timetable?feedId=torino-gtt&line=4", "public, max-age=300, stale-while-revalidate=3600"},
		{"/api/search?q=torino&remotePlaces=0", "public, max-age=60, stale-while-revalidate=300"},
		{"/api/parkings/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7", "public, max-age=60, stale-while-revalidate=300"},
		{"/api/fuel/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7", "public, max-age=60, stale-while-revalidate=300"},
		{"/api/micromobility/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7", "public, max-age=60, stale-while-revalidate=300"},
		{"/api/everyday/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7&layers=ev", "public, max-age=60, stale-while-revalidate=300"},
		{"/api/webcams/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7", "public, max-age=60, stale-while-revalidate=300"},
		{"/api/trips/status?feedId=torino-gtt&tripId=T4", "public, max-age=10, stale-while-revalidate=30"},
		{"/api/vehicles/torino-gtt%3A9643U/route", "public, max-age=10, stale-while-revalidate=30"},
		{"/api/stops/S1/arrivals", "public, max-age=10, stale-while-revalidate=30"},
		{"/api/airports/TRN/board", "public, max-age=10, stale-while-revalidate=30"},
		{"/api/prewarm?lat=45.07&lon=7.68", "no-store"},
		{"/api/webcams/cam-1/preview", "public, max-age=30"},
	}

	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodGet, tc.url, nil)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s returned status %d", tc.url, rec.Code)
		}
		if got := rec.Header().Get("Cache-Control"); got != tc.expected {
			t.Fatalf("%s: expected Cache-Control=%q, got %q", tc.url, tc.expected, got)
		}
	}

	// Partial stops -> Cache-Control: no-store
	route.partialStops = true
	reqPartial := httptest.NewRequest(http.MethodGet, "/api/stops/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7", nil)
	recPartial := httptest.NewRecorder()
	srv.ServeHTTP(recPartial, reqPartial)
	if got := recPartial.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("expected no-store for partial stops, got %q", got)
	}
}

func TestUnifiedSearch900msRaceTimeout(t *testing.T) {
	srv, _, _ := buildTestServer(t, "*", nil, &slowGeocodingAPI{delay: 2500 * time.Millisecond})

	start := time.Now()
	req := httptest.NewRequest(http.MethodGet, "/api/search?q=torino", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	elapsed := time.Since(start)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if elapsed < 800*time.Millisecond || elapsed > 1400*time.Millisecond {
		t.Fatalf("expected /api/search race timeout around ~900ms, took %v", elapsed)
	}

	var resp models.UnifiedSearchResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal search failed: %v", err)
	}
	if len(resp.Places) != 0 {
		t.Fatalf("expected empty places on 900ms timeout, got %d", len(resp.Places))
	}
	if len(resp.Stops) == 0 || len(resp.Routes) == 0 || len(resp.Airports) == 0 {
		t.Fatalf("expected non-place search results to still populate: stops=%d routes=%d airports=%d",
			len(resp.Stops), len(resp.Routes), len(resp.Airports))
	}
}

func TestWebSocketUpgradeAndGatewayIntegration(t *testing.T) {
	srv, _, gw := buildTestServer(t, "*", nil, nil)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	defer gw.Stop()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	conn, resp, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("websocket dial failed: %v", err)
	}
	if resp != nil && resp.Header.Get("Content-Encoding") != "" {
		t.Fatalf("HTTP compression must not wrap /ws upgrade")
	}

	// Initial snapshot (subscribed: false)
	_, firstRaw, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read initial snapshot: %v", err)
	}
	var firstSnap models.WsSnapshotMessage
	if err := json.Unmarshal(firstRaw, &firstSnap); err != nil {
		t.Fatalf("unmarshal initial snapshot: %v", err)
	}
	if firstSnap.Subscribed {
		t.Fatalf("expected subscribed=false on initial snapshot")
	}
	if len(firstSnap.Vehicles) != 1 || firstSnap.Vehicles[0].ID != "torino-gtt:9643U" {
		t.Fatalf("expected torino-gtt:9643U in initial snapshot, got %+v", firstSnap.Vehicles)
	}

	// Subscribe filtering to aircraft only -> bus excluded
	subPayload, _ := json.Marshal(map[string]any{
		"type":     "subscribe",
		"bbox":     models.BoundingBox{MinLat: 44, MaxLat: 46, MinLon: 7, MaxLon: 8},
		"altitude": 15_000,
		"filters":  []string{"aircraft"},
	})
	if err := conn.Write(ctx, websocket.MessageText, subPayload); err != nil {
		t.Fatalf("write subscribe: %v", err)
	}
	_, filteredRaw, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read filtered snapshot: %v", err)
	}
	var filteredSnap models.WsSnapshotMessage
	if err := json.Unmarshal(filteredRaw, &filteredSnap); err != nil {
		t.Fatalf("unmarshal filtered snapshot: %v", err)
	}
	if !filteredSnap.Subscribed || len(filteredSnap.Vehicles) != 0 {
		t.Fatalf("expected subscribed=true and 0 vehicles after aircraft filter, got %+v", filteredSnap)
	}

	_ = conn.Close(websocket.StatusNormalClosure, "done")
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && gw.GetClientCount() > 0 {
		time.Sleep(15 * time.Millisecond)
	}
	if gw.GetClientCount() != 0 {
		t.Fatalf("expected 0 clients after close, got %d", gw.GetClientCount())
	}
}

func TestAllRestRoutesAndPayloads(t *testing.T) {
	route := &stubRouteAPI{
		stops: []models.MapStopPin{{StopID: "S1", StopName: "PORTA NUOVA", FeedID: "torino-gtt", VehicleType: models.VehicleTram, Lat: 45.0622, Lon: 7.6782}},
	}
	srv, _, _ := buildTestServer(t, "*", route, nil)

	doGet := func(url string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, url, nil)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		return rec
	}

	// /health
	hRec := doGet("/health")
	if hRec.Code != 200 || !strings.Contains(hRec.Body.String(), `"status":"ok"`) {
		t.Fatalf("unexpected /health: %d %s", hRec.Code, hRec.Body.String())
	}

	// /api/vehicles/:id (store + trip prefix + 404)
	if r := doGet("/api/vehicles/torino-gtt%3A9643U"); r.Code != 200 || !strings.Contains(r.Body.String(), "torino-gtt:9643U") {
		t.Fatalf("unexpected /api/vehicles/:id: %d %s", r.Code, r.Body.String())
	}
	if r := doGet("/api/vehicles/trip%3Atorino-gtt%3AT4"); r.Code != 200 || !strings.Contains(r.Body.String(), `"route"`) {
		t.Fatalf("unexpected /api/vehicles/trip:...: %d %s", r.Code, r.Body.String())
	}
	if r := doGet("/api/vehicles/unknown-id"); r.Code != 404 {
		t.Fatalf("expected 404 for unknown vehicle, got %d", r.Code)
	}
	if r := doGet("/api/vehicles/torino-gtt%3A9643U/route"); r.Code != 200 {
		t.Fatalf("expected 200 for vehicle route, got %d", r.Code)
	}
	if r := doGet("/api/vehicles/unknown-id/route"); r.Code != 404 {
		t.Fatalf("expected 404 for unknown vehicle route, got %d", r.Code)
	}

	// /api/trips/status
	if r := doGet("/api/trips/status"); r.Code != 400 {
		t.Fatalf("expected 400 without feedId/tripId, got %d", r.Code)
	}
	if r := doGet("/api/trips/status?feedId=torino-gtt&tripId=T4&line=4"); r.Code != 200 {
		t.Fatalf("expected 200 for valid trip status, got %d", r.Code)
	}

	// /api/stops/bbox maxStops (280 vs 1200) + /api/prewarm + nearby + search + arrivals
	if r := doGet("/api/stops/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7&onlyTrainStations=true"); r.Code != 200 || route.lastMaxStops != 280 || !route.lastOnlyTrain {
		t.Fatalf("expected maxStops=280 onlyTrain=true, got %d %v", route.lastMaxStops, route.lastOnlyTrain)
	}
	if r := doGet("/api/stops/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7"); r.Code != 200 || route.lastMaxStops != 1200 || route.lastOnlyTrain {
		t.Fatalf("expected maxStops=1200 onlyTrain=false, got %d %v", route.lastMaxStops, route.lastOnlyTrain)
	}
	if r := doGet("/api/prewarm?lat=45.07&lon=7.68"); r.Code != 200 || route.prewarmedLat != 45.07 {
		t.Fatalf("expected prewarm ok, got %d", r.Code)
	}
	if r := doGet("/api/stops/nearby?lat=45.06&lon=7.67"); r.Code != 200 {
		t.Fatalf("expected 200 for stops/nearby, got %d", r.Code)
	}
	if r := doGet("/api/stops/nearby?lat=45.06&lon=7.67&name=none"); r.Code != 404 {
		t.Fatalf("expected 404 for stops/nearby miss, got %d", r.Code)
	}
	if r := doGet("/api/stops/search?q=porta"); r.Code != 200 {
		t.Fatalf("expected 200 for stops/search, got %d", r.Code)
	}
	if r := doGet("/api/stops/S1/arrivals"); r.Code != 200 {
		t.Fatalf("expected 200 for stops/:id/arrivals, got %d", r.Code)
	}

	// /api/lines/*
	if r := doGet("/api/lines/shape?feedId=torino-gtt&line=4"); r.Code != 200 {
		t.Fatalf("expected 200 for lines/shape, got %d", r.Code)
	}
	if r := doGet("/api/lines/area?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7"); r.Code != 200 {
		t.Fatalf("expected 200 for lines/area, got %d", r.Code)
	}
	if r := doGet("/api/lines/timetable?feedId=torino-gtt&line=4"); r.Code != 200 {
		t.Fatalf("expected 200 for lines/timetable, got %d", r.Code)
	}
	if r := doGet("/api/lines/timetable"); r.Code != 400 {
		t.Fatalf("expected 400 for missing lines/timetable params, got %d", r.Code)
	}

	// /api/airports/*, /api/fuel/*, /api/webcams/*, /api/parkings/*, /api/micromobility/*
	if r := doGet("/api/airports/search?q=Torino"); r.Code != 200 || !strings.Contains(r.Body.String(), "TRN") {
		t.Fatalf("expected TRN in airports/search, got %d %s", r.Code, r.Body.String())
	}
	if r := doGet("/api/fuel/geojson?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7"); r.Code != 200 || !strings.Contains(r.Body.String(), "FeatureCollection") {
		t.Fatalf("expected FeatureCollection from fuel/geojson, got %d", r.Code)
	}
	if r := doGet("/api/fuel/search?q=Eni"); r.Code != 200 || !strings.Contains(r.Body.String(), "fuel-1") {
		t.Fatalf("expected fuel-1 in fuel/search, got %d", r.Code)
	}
	if r := doGet("/api/fuel/nearby?lat=45.062&lon=7.676"); r.Code != 200 {
		t.Fatalf("expected 200 for fuel/nearby, got %d", r.Code)
	}
	if r := doGet("/api/fuel/fuel-1"); r.Code != 200 {
		t.Fatalf("expected 200 for fuel/:id, got %d", r.Code)
	}
	if r := doGet("/api/webcams/cam-1"); r.Code != 200 {
		t.Fatalf("expected 200 for webcams/:id, got %d", r.Code)
	}
	if r := doGet("/api/webcams/cam-1/preview"); r.Code != 200 || r.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected uncompressed 200 for webcams preview, got %d ce=%q", r.Code, r.Header().Get("Content-Encoding"))
	}
	if r := doGet("/api/parkings/search?q=Roma"); r.Code != 200 {
		t.Fatalf("expected 200 for parkings/search, got %d", r.Code)
	}
	if r := doGet("/api/parkings/pk-1"); r.Code != 200 {
		t.Fatalf("expected 200 for parkings/:id, got %d", r.Code)
	}
	if r := doGet("/api/micromobility/lime%3A123"); r.Code != 200 {
		t.Fatalf("expected 200 for micromobility/:id, got %d", r.Code)
	}

	// /api/routes/search, /api/reverse, /api/plan, /api/nearby, /api/everyday/*, /api/environment/point
	if r := doGet("/api/routes/search?q=4"); r.Code != 200 {
		t.Fatalf("expected 200 for routes/search, got %d", r.Code)
	}
	if r := doGet("/api/reverse?lat=45.07&lon=7.68"); r.Code != 200 {
		t.Fatalf("expected 200 for reverse, got %d", r.Code)
	}
	planRec := doGet("/api/plan?fromLat=45.0621&fromLon=7.6781&fromName=Porta+Nuova&toLat=45.0708&toLon=7.6870&toName=Piazza+Castello")
	if planRec.Code != 200 {
		t.Fatalf("expected 200 for /api/plan, got %d %s", planRec.Code, planRec.Body.String())
	}
	var planResp models.TripPlanResponse
	if err := json.Unmarshal(planRec.Body.Bytes(), &planResp); err != nil {
		t.Fatalf("unmarshal /api/plan: %v", err)
	}
	if len(planResp.Options) < 4 {
		t.Fatalf("expected >=4 multimodal options from /api/plan, got %d", len(planResp.Options))
	}
	if r := doGet("/api/plan?fromLat=invalid"); r.Code != 400 {
		t.Fatalf("expected 400 for invalid /api/plan, got %d", r.Code)
	}
	if r := doGet("/api/nearby?lat=45.062&lon=7.678&radius=1200"); r.Code != 200 || !strings.Contains(r.Body.String(), "Eni Vittorio") {
		t.Fatalf("expected 200 with fuel from /api/nearby, got %d %s", r.Code, r.Body.String())
	}
	if r := doGet("/api/everyday/bbox?minLat=45&maxLat=45.1&minLon=7.6&maxLon=7.7&layers=ev"); r.Code != 200 {
		t.Fatalf("expected 200 for everyday/bbox, got %d", r.Code)
	}
	if r := doGet("/api/everyday/ev%3A1"); r.Code != 200 {
		t.Fatalf("expected 200 for everyday/:id, got %d", r.Code)
	}
	if r := doGet("/api/environment/point?lat=45.07&lon=7.68"); r.Code != 200 {
		t.Fatalf("expected 200 for environment/point, got %d", r.Code)
	}
}
