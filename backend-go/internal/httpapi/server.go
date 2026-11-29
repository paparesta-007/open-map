package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/services/planner"
	"livetracking-backend/internal/services/poi"
	"livetracking-backend/internal/store"
)

const searchPlacesRaceTimeout = 900 * time.Millisecond

// TripStatusOptions configures trip status queries for a feed & trip ID.
type TripStatusOptions struct {
	StopID          string
	Line            string
	Destination     string
	ScheduledTimeMs *int64
	RealTimeMs      *int64
	DelaySec        *int
	IsCancelled     bool
	IsPassed        bool
	PlatformLabel   string
}

// TripStatusResult wraps a trip's synthetic or live vehicle and route details.
type TripStatusResult struct {
	Vehicle models.VehicleRecord       `json:"vehicle"`
	Route   models.VehicleRouteDetails `json:"route"`
}

// StopsBoundsResult mirrors routeService.getStopsInBoundsDetailed response.
type StopsBoundsResult struct {
	Stops     []models.MapStopPin `json:"stops"`
	Partial   bool                `json:"partial"`
	Truncated bool                `json:"truncated"`
}

// LineTimetableOptions configures full line timetable lookups.
type LineTimetableOptions struct {
	StopID   string
	StopName string
	Lat      *float64
	Lon      *float64
}

// StopArrivalsOptions configures stop arrival board lookups.
type StopArrivalsOptions struct {
	FeedID          string
	Lat             *float64
	Lon             *float64
	Name            string
	IncludeSiblings *bool
}

// RouteAPI defines the transit routing contract served over HTTP.
type RouteAPI interface {
	GetVehicleRoute(ctx context.Context, vehicleID string) (*models.VehicleRouteDetails, error)
	GetTripStatus(ctx context.Context, feedID, tripID string, opts TripStatusOptions) (*TripStatusResult, error)
	GetStopsInBoundsDetailed(ctx context.Context, bbox models.BoundingBox, maxStops int, onlyTrainStations bool) (StopsBoundsResult, error)
	PrewarmViewport(lat, lon float64)
	FindNearbyStop(ctx context.Context, lat, lon, radiusMeters float64, nameHint string, preferType string) (*models.MapStopPin, error)
	SearchStops(ctx context.Context, query string, refLat, refLon *float64, limit int) ([]models.MapStopPin, error)
	SearchRoutes(ctx context.Context, query string, refLat, refLon *float64, limit int) ([]models.LineSearchResult, error)
	GetLineShape(ctx context.Context, feedID, line string) ([]models.CoordPair, error)
	GetLinesInBounds(ctx context.Context, bbox models.BoundingBox, limit int) ([]models.LineAreaEntry, error)
	GetLineTimetable(ctx context.Context, feedID, line string, opts LineTimetableOptions) (*models.LineTimetableResponse, error)
	GetStopArrivals(ctx context.Context, stopID string, opts StopArrivalsOptions) (*models.StopArrivalsResponse, error)
	GetCacheSizes() map[string]int
}

// GatewayAPI abstracts the WebSocket gateway handler and client count.
type GatewayAPI interface {
	http.Handler
	GetClientCount() int
}

// PlannerAPI abstracts multi-modal trip planning and nearby hub aggregation.
type PlannerAPI interface {
	PlanTrip(ctx context.Context, from, to models.TripPlannerPoint, opts planner.PlanTripOptions) models.TripPlanResponse
	GetNearbyHub(ctx context.Context, lat, lon, radiusMeters float64) models.NearbyHubResponse
}

// AirportAPI abstracts airport service queries.
type AirportAPI interface {
	GetAirportsInBounds(bbox models.BoundingBox) []models.AirportPin
	SearchAirports(query string, limit int) []models.AirportPin
	GetAirportBoard(ctx context.Context, code string, st *store.SpatialStore) (*models.AirportBoardResponse, bool)
}

// FuelAPI abstracts fuel price service queries.
type FuelAPI interface {
	GetExtractedAt() string
	GetStationsInBounds(bbox models.BoundingBox, opts poi.FuelQueryOptions) models.FuelStationsResponse
	SearchStations(query string, lat, lon *float64, limit int) []models.FuelStationRecord
	FindNearestStation(lat, lon, maxDistMeters float64) (models.FuelStationRecord, bool)
	GetStationByID(id string) (models.FuelStationRecord, bool)
}

// WebcamAPI abstracts webcam service queries and image previews.
type WebcamAPI interface {
	GetWebcamsInBounds(ctx context.Context, bbox models.BoundingBox, maxItems int) []models.WebcamRecord
	FetchWebcamPreview(ctx context.Context, id string, bypassCache bool) (*poi.WebcamPreview, bool)
	GetWebcamByID(ctx context.Context, id string) (models.WebcamRecord, bool)
	SearchWebcams(query string, limit int) []models.WebcamRecord
}

// ParkingAPI abstracts municipal parking service queries.
type ParkingAPI interface {
	GetSummary() (int, map[string]int)
	GetParkingsInBounds(bbox models.BoundingBox, maxResults int) models.ParkingsResponse
	SearchParkings(query string, refLat, refLon *float64, limit int) []models.ParkingRecord
	GetParkingByID(id string) (models.ParkingRecord, bool)
}

// MicromobilityAPI abstracts GBFS micromobility service queries.
type MicromobilityAPI interface {
	GetItemsInBounds(ctx context.Context, bbox models.BoundingBox, maxItems int) models.MicromobilityResponse
	GetItemByID(id string) (models.MicromobilityRecord, bool)
	SearchItems(query string, lat, lon *float64, limit int) []models.MicromobilityRecord
}

// GeocodingAPI abstracts place search, reverse geocoding, and live vehicle search.
type GeocodingAPI interface {
	SearchPlaces(ctx context.Context, query string, refLat, refLon *float64, limit int, allowRemote bool) []models.PlaceSearchResult
	SearchLiveVehicles(st *store.SpatialStore, query string, refLat, refLon *float64, limit int) []models.VehicleRecord
	ReverseGeocode(ctx context.Context, lat, lon float64, labelOverride string) models.PlaceSearchResult
}

// EverydayAPI abstracts everyday POI overlays and environment point summaries.
type EverydayAPI interface {
	GetInBounds(ctx context.Context, bounds models.BoundingBox, layers []models.EverydayLayerKey, opts poi.EverydayQueryOptions) models.EverydayOverlayResponse
	GetByID(id string) (models.EverydayPoiRecord, bool)
	GetEnvironmentPoint(ctx context.Context, lat, lon float64) models.EnvironmentPointSummary
}

// ServerConfig wires all services and middleware configuration for the HTTP API server.
type ServerConfig struct {
	CORSOrigin string
	Store      *store.SpatialStore
	Gateway    GatewayAPI
	Route      RouteAPI
	Airports   AirportAPI
	Fuel       FuelAPI
	Webcams    WebcamAPI
	Parkings   ParkingAPI
	GBFS       MicromobilityAPI
	Geocoding  GeocodingAPI
	Planner    PlannerAPI
	Everyday   EverydayAPI
}

// Server serves all REST endpoints and delegates /ws to the WebSocket Gateway.
type Server struct {
	cfg       ServerConfig
	startedAt time.Time
	handler   http.Handler
}

// NewServer constructs an HTTP API server with CORS, SWR Cache-Control, and Brotli/Gzip middleware.
func NewServer(cfg ServerConfig) *Server {
	s := &Server{
		cfg:       cfg,
		startedAt: time.Now(),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.handleHealth)
	mux.HandleFunc("GET /ws", s.handleWS)
	mux.HandleFunc("GET /api/trips/status", s.handleTripStatus)
	mux.HandleFunc("GET /api/stops/bbox", s.handleStopsBBox)
	mux.HandleFunc("GET /api/prewarm", s.handlePrewarm)
	mux.HandleFunc("GET /api/stops/nearby", s.handleStopsNearby)
	mux.HandleFunc("GET /api/stops/search", s.handleStopsSearch)
	mux.HandleFunc("GET /api/lines/shape", s.handleLinesShape)
	mux.HandleFunc("GET /api/lines/area", s.handleLinesArea)
	mux.HandleFunc("GET /api/lines/timetable", s.handleLinesTimetable)
	mux.HandleFunc("GET /api/airports/bbox", s.handleAirportsBBox)
	mux.HandleFunc("GET /api/airports/search", s.handleAirportsSearch)
	mux.HandleFunc("GET /api/fuel/bbox", s.handleFuelBBox)
	mux.HandleFunc("GET /api/fuel/geojson", s.handleFuelGeoJSON)
	mux.HandleFunc("GET /api/fuel/search", s.handleFuelSearch)
	mux.HandleFunc("GET /api/fuel/nearby", s.handleFuelNearby)
	mux.HandleFunc("GET /api/webcams/bbox", s.handleWebcamsBBox)
	mux.HandleFunc("GET /api/parkings/bbox", s.handleParkingsBBox)
	mux.HandleFunc("GET /api/parkings/search", s.handleParkingsSearch)
	mux.HandleFunc("GET /api/micromobility/bbox", s.handleMicromobilityBBox)
	mux.HandleFunc("GET /api/routes/search", s.handleRoutesSearch)
	mux.HandleFunc("GET /api/search", s.handleUnifiedSearch)
	mux.HandleFunc("GET /api/reverse", s.handleReverseGeocode)
	mux.HandleFunc("GET /api/plan", s.handlePlanTrip)
	mux.HandleFunc("GET /api/nearby", s.handleNearbyHub)
	mux.HandleFunc("GET /api/everyday/bbox", s.handleEverydayBBox)
	mux.HandleFunc("GET /api/environment/point", s.handleEnvironmentPoint)

	// Escaped-segment dispatcher handles percent-encoded IDs (including %3A, %20, %2F) identically to Fastify.
	root := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && s.dispatchDynamicRoute(w, r) {
			return
		}
		mux.ServeHTTP(w, r)
	})

	s.handler = CORSMiddleware(cfg.CORSOrigin, OptimizationMiddleware(root))
	return s
}

// Handler returns the root http.Handler wrapped with all middleware.
func (s *Server) Handler() http.Handler {
	return s.handler
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.handler.ServeHTTP(w, r)
}

func (s *Server) dispatchDynamicRoute(w http.ResponseWriter, r *http.Request) bool {
	ep := r.URL.EscapedPath()
	if ep == "" {
		ep = r.URL.Path
	}

	switch {
	case strings.HasPrefix(ep, "/api/vehicles/"):
		rest := strings.TrimPrefix(ep, "/api/vehicles/")
		if rest == "" {
			return false
		}
		if strings.HasSuffix(rest, "/route") {
			rawID := strings.TrimSuffix(rest, "/route")
			if rawID != "" && !strings.Contains(rawID, "/") {
				if id, err := url.PathUnescape(rawID); err == nil {
					s.handleVehicleRoute(w, r, id)
					return true
				}
			}
			return false
		}
		if !strings.Contains(rest, "/") {
			if id, err := url.PathUnescape(rest); err == nil {
				s.handleVehicleByID(w, r, id)
				return true
			}
		}

	case strings.HasPrefix(ep, "/api/stops/"):
		rest := strings.TrimPrefix(ep, "/api/stops/")
		switch rest {
		case "bbox", "nearby", "search":
			return false
		}
		if strings.HasSuffix(rest, "/arrivals") {
			rawID := strings.TrimSuffix(rest, "/arrivals")
			if rawID != "" && !strings.Contains(rawID, "/") {
				if stopID, err := url.PathUnescape(rawID); err == nil {
					s.handleStopArrivals(w, r, stopID)
					return true
				}
			}
		}

	case strings.HasPrefix(ep, "/api/airports/"):
		rest := strings.TrimPrefix(ep, "/api/airports/")
		switch rest {
		case "bbox", "search":
			return false
		}
		if strings.HasSuffix(rest, "/board") {
			rawCode := strings.TrimSuffix(rest, "/board")
			if rawCode != "" && !strings.Contains(rawCode, "/") {
				if code, err := url.PathUnescape(rawCode); err == nil {
					s.handleAirportBoard(w, r, code)
					return true
				}
			}
		}

	case strings.HasPrefix(ep, "/api/fuel/"):
		rest := strings.TrimPrefix(ep, "/api/fuel/")
		switch rest {
		case "", "bbox", "geojson", "search", "nearby":
			return false
		}
		if !strings.Contains(rest, "/") {
			if id, err := url.PathUnescape(rest); err == nil {
				s.handleFuelByID(w, r, id)
				return true
			}
		}

	case strings.HasPrefix(ep, "/api/webcams/"):
		rest := strings.TrimPrefix(ep, "/api/webcams/")
		if rest == "" || rest == "bbox" {
			return false
		}
		if strings.HasSuffix(rest, "/preview") {
			rawID := strings.TrimSuffix(rest, "/preview")
			if rawID != "" && !strings.Contains(rawID, "/") {
				if id, err := url.PathUnescape(rawID); err == nil {
					s.handleWebcamPreview(w, r, id)
					return true
				}
			}
			return false
		}
		if !strings.Contains(rest, "/") {
			if id, err := url.PathUnescape(rest); err == nil {
				s.handleWebcamByID(w, r, id)
				return true
			}
		}

	case strings.HasPrefix(ep, "/api/parkings/"):
		rest := strings.TrimPrefix(ep, "/api/parkings/")
		switch rest {
		case "", "bbox", "search":
			return false
		}
		if !strings.Contains(rest, "/") {
			if id, err := url.PathUnescape(rest); err == nil {
				s.handleParkingByID(w, r, id)
				return true
			}
		}

	case strings.HasPrefix(ep, "/api/micromobility/"):
		rest := strings.TrimPrefix(ep, "/api/micromobility/")
		if rest == "" || rest == "bbox" {
			return false
		}
		if !strings.Contains(rest, "/") {
			if id, err := url.PathUnescape(rest); err == nil {
				s.handleMicromobilityByID(w, r, id)
				return true
			}
		}

	case strings.HasPrefix(ep, "/api/everyday/"):
		rest := strings.TrimPrefix(ep, "/api/everyday/")
		if rest == "" || rest == "bbox" {
			return false
		}
		if !strings.Contains(rest, "/") {
			if id, err := url.PathUnescape(rest); err == nil {
				s.handleEverydayByID(w, r, id)
				return true
			}
		}
	}

	return false
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(payload)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func parseFiniteFloat(raw string) (float64, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || !geo.IsFinite(v) {
		return 0, false
	}
	return v, true
}

func parseOptionalFloat(raw string) *float64 {
	v, ok := parseFiniteFloat(raw)
	if !ok {
		return nil
	}
	return &v
}

func parseOptionalInt64(raw string) *int64 {
	v, ok := parseFiniteFloat(raw)
	if !ok {
		return nil
	}
	n := int64(v)
	return &n
}

func parseOptionalInt(raw string) *int {
	v, ok := parseFiniteFloat(raw)
	if !ok {
		return nil
	}
	n := int(v)
	return &n
}

func parseBBox(q url.Values) (models.BoundingBox, bool) {
	minLat, ok1 := parseFiniteFloat(q.Get("minLat"))
	maxLat, ok2 := parseFiniteFloat(q.Get("maxLat"))
	minLon, ok3 := parseFiniteFloat(q.Get("minLon"))
	maxLon, ok4 := parseFiniteFloat(q.Get("maxLon"))
	if !ok1 || !ok2 || !ok3 || !ok4 {
		return models.BoundingBox{}, false
	}
	return models.BoundingBox{
		MinLat: minLat,
		MaxLat: maxLat,
		MinLon: minLon,
		MaxLon: maxLon,
	}, true
}

func parseBoolFlag(raw string) bool {
	return raw == "true" || raw == "1"
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)

	clients := 0
	if s.cfg.Gateway != nil {
		clients = s.cfg.Gateway.GetClientCount()
	}
	var stats models.StoreStats
	if s.cfg.Store != nil {
		stats = s.cfg.Store.GetStats()
	}
	caches := map[string]int{}
	if s.cfg.Route != nil {
		if c := s.cfg.Route.GetCacheSizes(); c != nil {
			caches = c
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "ok",
		"uptimeSec": int64(math.Round(time.Since(s.startedAt).Seconds())),
		"clients":   clients,
		"memoryMb": map[string]uint64{
			"rss":      mem.Sys / 1_048_576,
			"heapUsed": mem.HeapAlloc / 1_048_576,
		},
		"stats":  stats,
		"caches": caches,
	})
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Gateway == nil {
		writeError(w, http.StatusServiceUnavailable, "WebSocket gateway non disponibile")
		return
	}
	s.cfg.Gateway.ServeHTTP(w, r)
}

func (s *Server) handleVehicleByID(w http.ResponseWriter, r *http.Request, id string) {
	if strings.HasPrefix(id, "trip:") {
		rest := strings.TrimPrefix(id, "trip:")
		colonIdx := strings.IndexByte(rest, ':')
		if colonIdx > 0 && s.cfg.Route != nil {
			res, err := s.cfg.Route.GetTripStatus(r.Context(), rest[:colonIdx], rest[colonIdx+1:], TripStatusOptions{})
			if err == nil && res != nil {
				writeJSON(w, http.StatusOK, map[string]any{
					"vehicle": res.Vehicle,
					"route":   res.Route,
				})
				return
			}
		}
		writeError(w, http.StatusNotFound, "Corsa non trovata")
		return
	}

	if s.cfg.Store == nil {
		writeError(w, http.StatusNotFound, "Veicolo non trovato o scaduto")
		return
	}
	vehicle, ok := s.cfg.Store.Get(id)
	if !ok {
		writeError(w, http.StatusNotFound, "Veicolo non trovato o scaduto")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"vehicle": vehicle})
}

func (s *Server) handleVehicleRoute(w http.ResponseWriter, r *http.Request, id string) {
	if s.cfg.Route == nil {
		writeError(w, http.StatusNotFound, "Veicolo non trovato o scaduto")
		return
	}
	details, err := s.cfg.Route.GetVehicleRoute(r.Context(), id)
	if err != nil || details == nil {
		writeError(w, http.StatusNotFound, "Veicolo non trovato o scaduto")
		return
	}
	writeJSON(w, http.StatusOK, details)
}

func (s *Server) handleTripStatus(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	feedID := strings.TrimSpace(q.Get("feedId"))
	tripID := strings.TrimSpace(q.Get("tripId"))
	if feedID == "" || tripID == "" {
		writeError(w, http.StatusBadRequest, "feedId e tripId richiesti")
		return
	}
	if s.cfg.Route == nil {
		writeError(w, http.StatusNotFound, "Corsa non trovata")
		return
	}
	opts := TripStatusOptions{
		StopID:          strings.TrimSpace(q.Get("stopId")),
		Line:            strings.TrimSpace(q.Get("line")),
		Destination:     strings.TrimSpace(q.Get("destination")),
		ScheduledTimeMs: parseOptionalInt64(q.Get("scheduledTimeMs")),
		RealTimeMs:      parseOptionalInt64(q.Get("realTimeMs")),
		DelaySec:        parseOptionalInt(q.Get("delaySec")),
		IsCancelled:     parseBoolFlag(q.Get("isCancelled")),
		IsPassed:        parseBoolFlag(q.Get("isPassed")),
		PlatformLabel:   strings.TrimSpace(q.Get("platformLabel")),
	}
	res, err := s.cfg.Route.GetTripStatus(r.Context(), feedID, tripID, opts)
	if err != nil || res == nil {
		writeError(w, http.StatusNotFound, "Corsa non trovata")
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleStopsBBox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	bbox, ok := parseBBox(q)
	if !ok || s.cfg.Route == nil {
		writeJSON(w, http.StatusOK, StopsBoundsResult{
			Stops:     []models.MapStopPin{},
			Partial:   false,
			Truncated: false,
		})
		return
	}
	onlyTrainStations := parseBoolFlag(q.Get("onlyTrainStations"))
	maxStops := 1200
	if onlyTrainStations {
		maxStops = 280
	}
	res, err := s.cfg.Route.GetStopsInBoundsDetailed(r.Context(), bbox, maxStops, onlyTrainStations)
	if err != nil {
		writeJSON(w, http.StatusOK, StopsBoundsResult{
			Stops:     []models.MapStopPin{},
			Partial:   false,
			Truncated: false,
		})
		return
	}
	if res.Stops == nil {
		res.Stops = []models.MapStopPin{}
	}
	if res.Partial {
		w.Header().Set("Cache-Control", "no-store")
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handlePrewarm(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	q := r.URL.Query()
	lat, okLat := parseFiniteFloat(q.Get("lat"))
	lon, okLon := parseFiniteFloat(q.Get("lon"))
	if !okLat || !okLon || s.cfg.Route == nil {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": false})
		return
	}
	s.cfg.Route.PrewarmViewport(lat, lon)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleStopsNearby(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	lat, okLat := parseFiniteFloat(q.Get("lat"))
	lon, okLon := parseFiniteFloat(q.Get("lon"))
	if !okLat || !okLon {
		writeError(w, http.StatusBadRequest, "Coordinate non valide")
		return
	}
	radius := 55.0
	if rVal, ok := parseFiniteFloat(q.Get("radius")); ok {
		radius = geo.Clamp(rVal, 10, 850)
	}
	var preferType string
	switch strings.TrimSpace(q.Get("preferType")) {
	case "train", "metro", "tram", "bus", "ship", "aircraft":
		preferType = strings.TrimSpace(q.Get("preferType"))
	}
	if s.cfg.Route == nil {
		writeError(w, http.StatusNotFound, "Nessuna fermata nelle vicinanze")
		return
	}
	stop, err := s.cfg.Route.FindNearbyStop(r.Context(), lat, lon, radius, strings.TrimSpace(q.Get("name")), preferType)
	if err != nil || stop == nil {
		writeError(w, http.StatusNotFound, "Nessuna fermata nelle vicinanze")
		return
	}
	writeJSON(w, http.StatusOK, stop)
}

func (s *Server) handleStopsSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	query := q.Get("q")
	refLat := parseOptionalFloat(q.Get("lat"))
	refLon := parseOptionalFloat(q.Get("lon"))
	stops := []models.MapStopPin{}
	if s.cfg.Route != nil {
		if res, err := s.cfg.Route.SearchStops(r.Context(), query, refLat, refLon, 6); err == nil && res != nil {
			stops = res
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"stops": stops})
}

func (s *Server) handleStopArrivals(w http.ResponseWriter, r *http.Request, stopID string) {
	q := r.URL.Query()
	var includeSiblings *bool
	rawInc := q.Get("includeSiblings")
	if rawInc == "true" || rawInc == "1" {
		v := true
		includeSiblings = &v
	} else if rawInc == "false" || rawInc == "0" {
		v := false
		includeSiblings = &v
	}

	if s.cfg.Route == nil {
		writeJSON(w, http.StatusOK, models.StopArrivalsResponse{
			StopID:       stopID,
			Lines:        []string{},
			SiblingStops: []models.SiblingStopInfo{},
			Arrivals:     []models.StopArrivalInfo{},
		})
		return
	}
	res, err := s.cfg.Route.GetStopArrivals(r.Context(), stopID, StopArrivalsOptions{
		FeedID:          q.Get("feedId"),
		Lat:             parseOptionalFloat(q.Get("lat")),
		Lon:             parseOptionalFloat(q.Get("lon")),
		Name:            q.Get("name"),
		IncludeSiblings: includeSiblings,
	})
	if err != nil || res == nil {
		writeJSON(w, http.StatusOK, models.StopArrivalsResponse{
			StopID:       stopID,
			Lines:        []string{},
			SiblingStops: []models.SiblingStopInfo{},
			Arrivals:     []models.StopArrivalInfo{},
		})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleLinesShape(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	feedID := q.Get("feedId")
	line := q.Get("line")
	if feedID == "" || line == "" || s.cfg.Route == nil {
		writeJSON(w, http.StatusOK, map[string]any{"shape": []models.CoordPair{}})
		return
	}
	shape, err := s.cfg.Route.GetLineShape(r.Context(), feedID, line)
	if err != nil || shape == nil {
		shape = []models.CoordPair{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"shape": shape})
}

func (s *Server) handleLinesArea(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	bbox, ok := parseBBox(q)
	if !ok || s.cfg.Route == nil {
		writeJSON(w, http.StatusOK, map[string]any{"lines": []models.LineAreaEntry{}})
		return
	}
	limit := 90
	if rawLimit, ok := parseFiniteFloat(q.Get("limit")); ok {
		limit = int(geo.Clamp(rawLimit, 10, 180))
	}
	lines, err := s.cfg.Route.GetLinesInBounds(r.Context(), bbox, limit)
	if err != nil || lines == nil {
		lines = []models.LineAreaEntry{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"lines": lines})
}

func (s *Server) handleLinesTimetable(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	feedID := strings.TrimSpace(q.Get("feedId"))
	line := strings.TrimSpace(q.Get("line"))
	if feedID == "" || line == "" {
		writeError(w, http.StatusBadRequest, "feedId e line richiesti")
		return
	}
	if s.cfg.Route == nil {
		writeError(w, http.StatusNotFound, "Tabella oraria non trovata per questa linea")
		return
	}
	tt, err := s.cfg.Route.GetLineTimetable(r.Context(), feedID, line, LineTimetableOptions{
		StopID:   strings.TrimSpace(q.Get("stopId")),
		StopName: strings.TrimSpace(q.Get("stopName")),
		Lat:      parseOptionalFloat(q.Get("lat")),
		Lon:      parseOptionalFloat(q.Get("lon")),
	})
	if err != nil || tt == nil {
		writeError(w, http.StatusNotFound, "Tabella oraria non trovata per questa linea")
		return
	}
	writeJSON(w, http.StatusOK, tt)
}

func (s *Server) handleAirportsBBox(w http.ResponseWriter, r *http.Request) {
	bbox, ok := parseBBox(r.URL.Query())
	if !ok || s.cfg.Airports == nil {
		writeJSON(w, http.StatusOK, map[string]any{"airports": []models.AirportPin{}})
		return
	}
	airports := s.cfg.Airports.GetAirportsInBounds(bbox)
	if airports == nil {
		airports = []models.AirportPin{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"airports": airports})
}

func (s *Server) handleAirportsSearch(w http.ResponseWriter, r *http.Request) {
	airports := []models.AirportPin{}
	if s.cfg.Airports != nil {
		if res := s.cfg.Airports.SearchAirports(r.URL.Query().Get("q"), 5); res != nil {
			airports = res
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"airports": airports})
}

func (s *Server) handleAirportBoard(w http.ResponseWriter, r *http.Request, code string) {
	if s.cfg.Airports == nil {
		writeError(w, http.StatusNotFound, "Aeroporto non trovato")
		return
	}
	board, ok := s.cfg.Airports.GetAirportBoard(r.Context(), code, s.cfg.Store)
	if !ok || board == nil {
		writeError(w, http.StatusNotFound, "Aeroporto non trovato")
		return
	}
	writeJSON(w, http.StatusOK, board)
}

func (s *Server) handleFuelBBox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	extractedAt := ""
	if s.cfg.Fuel != nil {
		extractedAt = s.cfg.Fuel.GetExtractedAt()
	}
	bbox, ok := parseBBox(q)
	if !ok || s.cfg.Fuel == nil {
		writeJSON(w, http.StatusOK, models.FuelStationsResponse{
			ExtractedAt:   extractedAt,
			TotalStations: 0,
			Stations:      []models.FuelStationRecord{},
		})
		return
	}
	maxStations := 240
	if rawMax, ok := parseFiniteFloat(q.Get("max")); ok {
		maxStations = int(rawMax)
	}
	res := s.cfg.Fuel.GetStationsInBounds(bbox, poi.FuelQueryOptions{
		MaxStations: maxStations,
		FuelType:    q.Get("fuelType"),
		SelfOnly:    parseBoolFlag(q.Get("selfOnly")),
	})
	if res.Stations == nil {
		res.Stations = []models.FuelStationRecord{}
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleFuelGeoJSON(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	bbox, ok := parseBBox(q)
	if !ok || s.cfg.Fuel == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"type":     "FeatureCollection",
			"features": []any{},
		})
		return
	}
	maxStations := 240
	if rawMax, ok := parseFiniteFloat(q.Get("max")); ok {
		maxStations = int(rawMax)
	}
	res := s.cfg.Fuel.GetStationsInBounds(bbox, poi.FuelQueryOptions{
		MaxStations: maxStations,
		FuelType:    q.Get("fuelType"),
		SelfOnly:    parseBoolFlag(q.Get("selfOnly")),
	})
	features := make([]map[string]any, 0, len(res.Stations))
	for _, st := range res.Stations {
		features = append(features, map[string]any{
			"type": "Feature",
			"geometry": map[string]any{
				"type":        "Point",
				"coordinates": []float64{st.Lon, st.Lat},
			},
			"properties": map[string]any{
				"pickId":      "fuel::" + url.PathEscape(st.ID),
				"id":          st.ID,
				"brand":       st.Brand,
				"name":        st.Name,
				"city":        st.City,
				"province":    st.Province,
				"address":     st.Address,
				"stationType": st.StationType,
				"prices":      st.Prices,
			},
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"type":        "FeatureCollection",
		"extractedAt": res.ExtractedAt,
		"features":    features,
	})
}

func (s *Server) handleFuelSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	stations := []models.FuelStationRecord{}
	if s.cfg.Fuel != nil {
		if res := s.cfg.Fuel.SearchStations(q.Get("q"), parseOptionalFloat(q.Get("lat")), parseOptionalFloat(q.Get("lon")), 8); res != nil {
			stations = res
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"stations": stations})
}

func (s *Server) handleFuelNearby(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	lat, okLat := parseFiniteFloat(q.Get("lat"))
	lon, okLon := parseFiniteFloat(q.Get("lon"))
	if !okLat || !okLon {
		writeError(w, http.StatusBadRequest, "Coordinate non valide")
		return
	}
	radius := 140.0
	if rawR, ok := parseFiniteFloat(q.Get("radius")); ok {
		radius = geo.Clamp(rawR, 20, 450)
	}
	if s.cfg.Fuel == nil {
		writeError(w, http.StatusNotFound, "Nessun distributore nelle vicinanze")
		return
	}
	st, ok := s.cfg.Fuel.FindNearestStation(lat, lon, radius)
	if !ok {
		writeError(w, http.StatusNotFound, "Nessun distributore nelle vicinanze")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"extractedAt": s.cfg.Fuel.GetExtractedAt(),
		"station":     st,
	})
}

func (s *Server) handleFuelByID(w http.ResponseWriter, _ *http.Request, id string) {
	if s.cfg.Fuel == nil {
		writeError(w, http.StatusNotFound, "Distributore non trovato")
		return
	}
	st, ok := s.cfg.Fuel.GetStationByID(id)
	if !ok {
		writeError(w, http.StatusNotFound, "Distributore non trovato")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"extractedAt": s.cfg.Fuel.GetExtractedAt(),
		"station":     st,
	})
}

func (s *Server) handleWebcamsBBox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	bbox, ok := parseBBox(q)
	if !ok || s.cfg.Webcams == nil {
		writeJSON(w, http.StatusOK, map[string]any{"webcams": []models.WebcamRecord{}})
		return
	}
	maxItems := 180
	if rawMax, ok := parseFiniteFloat(q.Get("max")); ok {
		maxItems = int(geo.Clamp(rawMax, 10, 250))
	}
	cams := s.cfg.Webcams.GetWebcamsInBounds(r.Context(), bbox, maxItems)
	if cams == nil {
		cams = []models.WebcamRecord{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"webcams": cams})
}

func (s *Server) handleWebcamPreview(w http.ResponseWriter, r *http.Request, id string) {
	if s.cfg.Webcams == nil {
		writeError(w, http.StatusNotFound, "Anteprima webcam non disponibile")
		return
	}
	bypassCache := r.URL.Query().Get("refresh") == "1"
	preview, ok := s.cfg.Webcams.FetchWebcamPreview(r.Context(), id, bypassCache)
	if !ok || preview == nil {
		writeError(w, http.StatusNotFound, "Anteprima webcam non disponibile")
		return
	}
	if preview.ContentType != "" {
		w.Header().Set("Content-Type", preview.ContentType)
	}
	w.Header().Set("Cache-Control", "public, max-age=30")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(preview.Data)
}

func (s *Server) handleWebcamByID(w http.ResponseWriter, r *http.Request, id string) {
	if s.cfg.Webcams == nil {
		writeError(w, http.StatusNotFound, "Webcam non trovata")
		return
	}
	cam, ok := s.cfg.Webcams.GetWebcamByID(r.Context(), id)
	if !ok {
		writeError(w, http.StatusNotFound, "Webcam non trovata")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"webcam": cam})
}

func (s *Server) handleParkingsBBox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	bbox, ok := parseBBox(q)
	if !ok || s.cfg.Parkings == nil {
		sources := map[string]int{}
		if s.cfg.Parkings != nil {
			_, sources = s.cfg.Parkings.GetSummary()
		}
		writeJSON(w, http.StatusOK, models.ParkingsResponse{
			Total:    0,
			Sources:  sources,
			Parkings: []models.ParkingRecord{},
		})
		return
	}
	maxItems := 280
	if rawMax, ok := parseFiniteFloat(q.Get("max")); ok {
		maxItems = int(geo.Clamp(rawMax, 10, 400))
	}
	res := s.cfg.Parkings.GetParkingsInBounds(bbox, maxItems)
	if res.Parkings == nil {
		res.Parkings = []models.ParkingRecord{}
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleParkingsSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	parkings := []models.ParkingRecord{}
	if s.cfg.Parkings != nil {
		if res := s.cfg.Parkings.SearchParkings(q.Get("q"), parseOptionalFloat(q.Get("lat")), parseOptionalFloat(q.Get("lon")), 8); res != nil {
			parkings = res
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"parkings": parkings})
}

func (s *Server) handleParkingByID(w http.ResponseWriter, _ *http.Request, id string) {
	if s.cfg.Parkings == nil {
		writeError(w, http.StatusNotFound, "Parcheggio non trovato")
		return
	}
	pk, ok := s.cfg.Parkings.GetParkingByID(id)
	if !ok {
		writeError(w, http.StatusNotFound, "Parcheggio non trovato")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"parking": pk})
}

func (s *Server) handleMicromobilityBBox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	bbox, ok := parseBBox(q)
	if !ok || s.cfg.GBFS == nil {
		writeJSON(w, http.StatusOK, models.MicromobilityResponse{
			Total:   0,
			Systems: []models.GbfsSystemSummary{},
			Items:   []models.MicromobilityRecord{},
		})
		return
	}
	maxItems := 220
	if rawMax, ok := parseFiniteFloat(q.Get("max")); ok {
		maxItems = int(geo.Clamp(rawMax, 10, 400))
	}
	res := s.cfg.GBFS.GetItemsInBounds(r.Context(), bbox, maxItems)
	if res.Systems == nil {
		res.Systems = []models.GbfsSystemSummary{}
	}
	if res.Items == nil {
		res.Items = []models.MicromobilityRecord{}
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleMicromobilityByID(w http.ResponseWriter, _ *http.Request, id string) {
	if s.cfg.GBFS == nil {
		writeError(w, http.StatusNotFound, "Veicolo o stazione micromobilità non trovato")
		return
	}
	item, ok := s.cfg.GBFS.GetItemByID(id)
	if !ok {
		writeError(w, http.StatusNotFound, "Veicolo o stazione micromobilità non trovato")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": item})
}

func (s *Server) handleRoutesSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	routes := []models.LineSearchResult{}
	if s.cfg.Route != nil {
		if res, err := s.cfg.Route.SearchRoutes(r.Context(), q.Get("q"), parseOptionalFloat(q.Get("lat")), parseOptionalFloat(q.Get("lon")), 8); err == nil && res != nil {
			routes = res
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"routes": routes})
}

func (s *Server) handleUnifiedSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	query := strings.TrimSpace(q.Get("q"))
	refLat := parseOptionalFloat(q.Get("lat"))
	refLon := parseOptionalFloat(q.Get("lon"))
	allowRemote := q.Get("remotePlaces") != "0" && q.Get("remotePlaces") != "false"

	placeLimit := 10
	if rawLimit, ok := parseFiniteFloat(q.Get("limit")); ok {
		placeLimit = int(geo.Clamp(rawLimit, 5, 12))
	}

	empty := models.UnifiedSearchResponse{
		Query:         query,
		Stops:         []models.MapStopPin{},
		Routes:        []models.LineSearchResult{},
		Vehicles:      []models.VehicleRecord{},
		Airports:      []models.AirportPin{},
		Parkings:      []models.ParkingRecord{},
		FuelStations:  []models.FuelStationRecord{},
		Micromobility: []models.MicromobilityRecord{},
		Webcams:       []models.WebcamRecord{},
		Places:        []models.PlaceSearchResult{},
	}

	if len([]rune(query)) < 2 {
		writeJSON(w, http.StatusOK, empty)
		return
	}

	ctx := r.Context()
	var (
		stops  []models.MapStopPin
		routes []models.LineSearchResult
		places []models.PlaceSearchResult
	)

	var wg sync.WaitGroup
	if s.cfg.Route != nil {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if res, err := s.cfg.Route.SearchStops(ctx, query, refLat, refLon, 8); err == nil && res != nil {
				stops = res
			}
		}()
		go func() {
			defer wg.Done()
			if res, err := s.cfg.Route.SearchRoutes(ctx, query, refLat, refLon, 6); err == nil && res != nil {
				routes = res
			}
		}()
	}

	if s.cfg.Geocoding != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			placeCtx, cancel := context.WithTimeout(ctx, searchPlacesRaceTimeout+50*time.Millisecond)
			defer cancel()

			ch := make(chan []models.PlaceSearchResult, 1)
			go func() {
				ch <- s.cfg.Geocoding.SearchPlaces(placeCtx, query, refLat, refLon, placeLimit, allowRemote)
			}()

			timer := time.NewTimer(searchPlacesRaceTimeout)
			defer timer.Stop()

			select {
			case res := <-ch:
				if res != nil {
					places = res
				}
			case <-timer.C:
				places = []models.PlaceSearchResult{}
			case <-ctx.Done():
				places = []models.PlaceSearchResult{}
			}
		}()
	}

	wg.Wait()

	if stops != nil {
		empty.Stops = stops
	}
	if routes != nil {
		empty.Routes = routes
	}
	if places != nil {
		empty.Places = places
	}

	if s.cfg.Geocoding != nil && s.cfg.Store != nil {
		if res := s.cfg.Geocoding.SearchLiveVehicles(s.cfg.Store, query, refLat, refLon, 8); res != nil {
			empty.Vehicles = res
		}
	}
	if s.cfg.Airports != nil {
		if res := s.cfg.Airports.SearchAirports(query, 5); res != nil {
			empty.Airports = res
		}
	}
	if s.cfg.Parkings != nil {
		if res := s.cfg.Parkings.SearchParkings(query, refLat, refLon, 6); res != nil {
			empty.Parkings = res
		}
	}
	if s.cfg.Fuel != nil {
		if res := s.cfg.Fuel.SearchStations(query, refLat, refLon, 6); res != nil {
			empty.FuelStations = res
		}
	}
	if s.cfg.GBFS != nil {
		if res := s.cfg.GBFS.SearchItems(query, refLat, refLon, 5); res != nil {
			empty.Micromobility = res
		}
	}
	if s.cfg.Webcams != nil {
		if res := s.cfg.Webcams.SearchWebcams(query, 4); res != nil {
			empty.Webcams = res
		}
	}

	writeJSON(w, http.StatusOK, empty)
}

func (s *Server) handleReverseGeocode(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	lat, okLat := parseFiniteFloat(q.Get("lat"))
	lon, okLon := parseFiniteFloat(q.Get("lon"))
	if !okLat || !okLon {
		writeError(w, http.StatusBadRequest, "Coordinate non valide")
		return
	}
	var place models.PlaceSearchResult
	if s.cfg.Geocoding != nil {
		place = s.cfg.Geocoding.ReverseGeocode(r.Context(), lat, lon, q.Get("name"))
	} else {
		name := strings.TrimSpace(q.Get("name"))
		if name == "" {
			name = fmt.Sprintf("%.5f, %.5f", lat, lon)
		}
		place = models.PlaceSearchResult{
			ID:   fmt.Sprintf("reverse:%.5f:%.5f", lat, lon),
			Name: name,
			Kind: "coordinate",
			Lat:  lat,
			Lon:  lon,
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"place": place})
}

func (s *Server) handlePlanTrip(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	fromLat, ok1 := parseFiniteFloat(q.Get("fromLat"))
	fromLon, ok2 := parseFiniteFloat(q.Get("fromLon"))
	toLat, ok3 := parseFiniteFloat(q.Get("toLat"))
	toLon, ok4 := parseFiniteFloat(q.Get("toLon"))
	if !ok1 || !ok2 || !ok3 || !ok4 {
		writeError(w, http.StatusBadRequest, "Coordinate di partenza o destinazione non valide")
		return
	}
	if s.cfg.Planner == nil {
		writeError(w, http.StatusServiceUnavailable, "Trip planner non disponibile")
		return
	}
	resp := s.cfg.Planner.PlanTrip(
		r.Context(),
		models.TripPlannerPoint{Lat: fromLat, Lon: fromLon, Name: strings.TrimSpace(q.Get("fromName"))},
		models.TripPlannerPoint{Lat: toLat, Lon: toLon, Name: strings.TrimSpace(q.Get("toName"))},
		planner.PlanTripOptions{
			DepartureMs: parseOptionalInt64(q.Get("departureMs")),
			ArriveByMs:  parseOptionalInt64(q.Get("arriveByMs")),
			Sort:        q.Get("sort"),
			Mode:        q.Get("mode"),
		},
	)
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleNearbyHub(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	lat, okLat := parseFiniteFloat(q.Get("lat"))
	lon, okLon := parseFiniteFloat(q.Get("lon"))
	if !okLat || !okLon {
		writeError(w, http.StatusBadRequest, "Coordinate non valide")
		return
	}
	if s.cfg.Planner == nil {
		writeError(w, http.StatusServiceUnavailable, "Hub service non disponibile")
		return
	}
	radius := 850.0
	if rVal, ok := parseFiniteFloat(q.Get("radius")); ok {
		radius = rVal
	}
	writeJSON(w, http.StatusOK, s.cfg.Planner.GetNearbyHub(r.Context(), lat, lon, radius))
}

func (s *Server) handleEverydayBBox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	bbox, ok := parseBBox(q)
	if !ok || s.cfg.Everyday == nil {
		writeJSON(w, http.StatusOK, models.EverydayOverlayResponse{
			Total:    0,
			Counts:   map[string]int{},
			Items:    []models.EverydayPoiRecord{},
			ZtlZones: []models.ZtlZonePolygon{},
		})
		return
	}

	var layers []models.EverydayLayerKey
	for _, tok := range strings.Split(q.Get("layers"), ",") {
		t := strings.TrimSpace(tok)
		if t != "" {
			layers = append(layers, models.EverydayLayerKey(t))
		}
	}
	essentialsType := q.Get("essentialsType")
	if essentialsType == "" {
		essentialsType = "all"
	}
	maxTotal := 320
	if rawMax, ok := parseFiniteFloat(q.Get("max")); ok {
		maxTotal = int(geo.Clamp(rawMax, 40, 480))
	}

	res := s.cfg.Everyday.GetInBounds(r.Context(), bbox, layers, poi.EverydayQueryOptions{
		EssentialsSubfilter: essentialsType,
		MaxTotal:            maxTotal,
	})
	if res.Counts == nil {
		res.Counts = map[string]int{}
	}
	if res.Items == nil {
		res.Items = []models.EverydayPoiRecord{}
	}
	if res.ZtlZones == nil {
		res.ZtlZones = []models.ZtlZonePolygon{}
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleEverydayByID(w http.ResponseWriter, _ *http.Request, id string) {
	if s.cfg.Everyday == nil {
		writeError(w, http.StatusNotFound, "Punto non trovato in cache")
		return
	}
	item, ok := s.cfg.Everyday.GetByID(id)
	if !ok {
		writeError(w, http.StatusNotFound, "Punto non trovato in cache")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": item})
}

func (s *Server) handleEnvironmentPoint(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	lat, okLat := parseFiniteFloat(q.Get("lat"))
	lon, okLon := parseFiniteFloat(q.Get("lon"))
	if !okLat || !okLon {
		writeError(w, http.StatusBadRequest, "Coordinate non valide")
		return
	}
	if s.cfg.Everyday == nil {
		writeError(w, http.StatusServiceUnavailable, "Environment service non disponibile")
		return
	}
	writeJSON(w, http.StatusOK, s.cfg.Everyday.GetEnvironmentPoint(r.Context(), lat, lon))
}
