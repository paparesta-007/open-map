package poi

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/models"
)

const (
	defaultIngvBaseURL = "https://webservices.ingv.it/fdsnws/event/1/query"
	defaultUsgsURL     = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson"
	defaultEonetURL    = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=50"
	defaultGdacsURL    = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ,FL,TC,VO,WF,DR&limit=40"
	alertsCacheTTL     = 120 * time.Second
	alertsFetchTimeout = 4500 * time.Millisecond
)

// EarthquakeFeature models an INGV or USGS GeoJSON earthquake feature.
type EarthquakeFeature struct {
	ID         any `json:"id"`
	Properties *struct {
		EventID *int64   `json:"eventId"`
		Mag     *float64 `json:"mag"`
		Place   string   `json:"place"`
		Title   string   `json:"title"`
		Time    any      `json:"time"`
		MagType string   `json:"magType"`
	} `json:"properties"`
	Geometry *struct {
		Coordinates []float64 `json:"coordinates"`
	} `json:"geometry"`
}

// EonetEventRaw models a NASA EONET natural hazard event.
type EonetEventRaw struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Link       string `json:"link"`
	Categories []struct {
		Title string `json:"title"`
	} `json:"categories"`
	Geometry []struct {
		Date        string `json:"date"`
		Type        string `json:"type"`
		Coordinates any    `json:"coordinates"`
	} `json:"geometry"`
}

// GdacsFeatureRaw models a GDACS emergency GeoJSON feature.
type GdacsFeatureRaw struct {
	Properties *struct {
		EventType       string `json:"eventtype"`
		EventID         *int64 `json:"eventid"`
		Name            string `json:"name"`
		HTMLDescription string `json:"htmldescription"`
		AlertLevel      string `json:"alertlevel"`
		Country         string `json:"country"`
		DateModified    string `json:"datemodified"`
		URL             *struct {
			Report string `json:"report"`
		} `json:"url"`
		SeverityData *struct {
			SeverityText string `json:"severitytext"`
		} `json:"severitydata"`
	} `json:"properties"`
	Geometry *struct {
		Type        string    `json:"type"`
		Coordinates []float64 `json:"coordinates"`
	} `json:"geometry"`
}

// ParseEarthquakeFeatures converts INGV or USGS earthquake GeoJSON features into EverydayPoiRecord alerts.
func ParseEarthquakeFeatures(features []EarthquakeFeature, origin string) []models.EverydayPoiRecord {
	out := make([]models.EverydayPoiRecord, 0, len(features))
	originLower := strings.ToLower(origin)
	source := "USGS Earthquake Feed"
	if origin == "INGV" {
		source = "INGV (CC BY 4.0)"
	}

	for _, f := range features {
		if f.Geometry == nil || len(f.Geometry.Coordinates) < 2 {
			continue
		}
		lon := f.Geometry.Coordinates[0]
		lat := f.Geometry.Coordinates[1]
		var hasDepth bool
		var depth float64
		if len(f.Geometry.Coordinates) >= 3 {
			depth = f.Geometry.Coordinates[2]
			hasDepth = true
		}

		var mag *float64
		var place, updatedAt, evID string
		if f.Properties != nil {
			mag = f.Properties.Mag
			place = firstNonEmpty(f.Properties.Place, f.Properties.Title)
			updatedAt = parseAlertTime(f.Properties.Time)
			if f.Properties.EventID != nil {
				evID = fmt.Sprintf("%d", *f.Properties.EventID)
			}
		}
		if place == "" {
			place = "Evento sismico"
		}
		if evID == "" {
			evID = anyToString(f.ID)
		}
		if evID == "" {
			evID = fmt.Sprintf("%.3f:%.3f", lat, lon)
		}

		magLabel := "?"
		badge := "Sisma"
		status := "neutral"
		var magMetric any
		if mag != nil {
			magLabel = fmt.Sprintf("%.1f", *mag)
			badge = "M" + magLabel
			magMetric = *mag
			if *mag >= 4.0 {
				status = "critical"
			} else if *mag >= 3.0 {
				status = "warn"
			}
		}

		subtitle := origin
		var depthMetric any
		if hasDepth {
			subtitle = fmt.Sprintf("%s · Prof. %.0f km", origin, depth)
			depthMetric = math.Round(depth*10.0) / 10.0
		}

		out = append(out, models.EverydayPoiRecord{
			ID:        "alert:" + originLower + ":" + evID,
			Layer:     string(models.LayerAlerts),
			Category:  "alert",
			Title:     "Sisma M" + magLabel + " · " + place,
			Subtitle:  subtitle,
			Lat:       lat,
			Lon:       lon,
			Source:    source,
			Status:    status,
			Badge:     badge,
			UpdatedAt: updatedAt,
			Metrics: map[string]any{
				"magnitude": magMetric,
				"depthKm":   depthMetric,
				"kind":      "earthquake",
			},
		})
	}
	return out
}

func parseAlertTime(raw any) string {
	switch x := raw.(type) {
	case float64:
		if x > 0 {
			return time.UnixMilli(int64(x)).UTC().Format(time.RFC3339)
		}
	case int64:
		if x > 0 {
			return time.UnixMilli(x).UTC().Format(time.RFC3339)
		}
	case string:
		return x
	}
	return ""
}

// ParseEONETEvents converts NASA EONET natural hazard open events into EverydayPoiRecord items.
func ParseEONETEvents(events []EonetEventRaw) []models.EverydayPoiRecord {
	out := make([]models.EverydayPoiRecord, 0, len(events))
	for _, ev := range events {
		if len(ev.Geometry) == 0 {
			continue
		}
		latest := ev.Geometry[len(ev.Geometry)-1]
		if latest.Type != "Point" {
			continue
		}
		coordsSlice, ok := latest.Coordinates.([]any)
		if !ok || len(coordsSlice) < 2 {
			// Also support typed []float64 / [2]float64 if constructed in Go tests directly
			switch cs := latest.Coordinates.(type) {
			case []float64:
				if len(cs) < 2 {
					continue
				}
				coordsSlice = []any{cs[0], cs[1]}
			case [2]float64:
				coordsSlice = []any{cs[0], cs[1]}
			default:
				continue
			}
		}
		lon, okLon := toFloat64(coordsSlice[0])
		lat, okLat := toFloat64(coordsSlice[1])
		if !okLat || !okLon {
			continue
		}
		catTitle := "Evento naturale"
		if len(ev.Categories) > 0 && ev.Categories[0].Title != "" {
			catTitle = ev.Categories[0].Title
		}
		title := ev.Title
		if title == "" {
			title = catTitle
		}
		badge := catTitle
		if runes := []rune(badge); len(runes) > 12 {
			badge = string(runes[:12])
		}
		idPart := firstNonEmpty(ev.ID, ev.Title)

		out = append(out, models.EverydayPoiRecord{
			ID:        "alert:eonet:" + idPart,
			Layer:     string(models.LayerAlerts),
			Category:  "alert",
			Title:     title,
			Subtitle:  "NASA EONET · " + catTitle,
			Lat:       lat,
			Lon:       lon,
			Source:    "NASA EONET Open API",
			Status:    "warn",
			Badge:     badge,
			UpdatedAt: latest.Date,
			URL:       ev.Link,
			Metrics: map[string]any{
				"kind":     "natural_event",
				"category": catTitle,
			},
		})
	}
	return out
}

// ParseGDACSFeatures converts GDACS emergency GeoJSON features into EverydayPoiRecord items.
func ParseGDACSFeatures(features []GdacsFeatureRaw) []models.EverydayPoiRecord {
	out := make([]models.EverydayPoiRecord, 0, len(features))
	for _, f := range features {
		if f.Geometry == nil || len(f.Geometry.Coordinates) < 2 {
			continue
		}
		lon := f.Geometry.Coordinates[0]
		lat := f.Geometry.Coordinates[1]

		evType := "EV"
		evTypeBadge := "ALL"
		alertLvl := "Green"
		evID := fmt.Sprintf("%.2f:%.2f", lat, lon)
		title := "Allerta GDACS"
		subtitle := "Allerta protezione civile"
		var updatedAt, reportURL string

		if p := f.Properties; p != nil {
			if p.EventType != "" {
				evType = p.EventType
				evTypeBadge = p.EventType
			}
			if p.EventID != nil {
				evID = fmt.Sprintf("%d", *p.EventID)
			}
			if p.AlertLevel != "" {
				alertLvl = p.AlertLevel
			}
			if p.Name != "" {
				title = p.Name
			}
			var sevText string
			if p.SeverityData != nil {
				sevText = p.SeverityData.SeverityText
			}
			subtitle = firstNonEmpty(sevText, p.HTMLDescription, p.Country, "Allerta protezione civile")
			updatedAt = p.DateModified
			if p.URL != nil {
				reportURL = p.URL.Report
			}
		}

		lvl := strings.ToLower(alertLvl)
		status := "neutral"
		if lvl == "red" {
			status = "critical"
		} else if lvl == "orange" {
			status = "warn"
		}
		badge := evTypeBadge + " · " + alertLvl
		if runes := []rune(badge); len(runes) > 14 {
			badge = string(runes[:14])
		}

		out = append(out, models.EverydayPoiRecord{
			ID:        "alert:gdacs:" + evType + ":" + evID,
			Layer:     string(models.LayerAlerts),
			Category:  "alert",
			Title:     title,
			Subtitle:  subtitle,
			Lat:       lat,
			Lon:       lon,
			Source:    "GDACS (UN / European Commission)",
			Status:    status,
			Badge:     badge,
			UpdatedAt: updatedAt,
			URL:       reportURL,
		})
	}
	return out
}

// AlertsOption configures an AlertsService instance.
type AlertsOption func(*AlertsService)

// WithAlertsHTTPClient sets a custom HTTP client for AlertsService.
func WithAlertsHTTPClient(client *http.Client) AlertsOption {
	return func(s *AlertsService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithAlertsURLs overrides upstream alert feed URLs (intended for tests).
func WithAlertsURLs(ingvBase, usgs, gdacs, eonet string) AlertsOption {
	return func(s *AlertsService) {
		if ingvBase != "" {
			s.ingvBaseURL = ingvBase
		}
		if usgs != "" {
			s.usgsURL = usgs
		}
		if gdacs != "" {
			s.gdacsURL = gdacs
		}
		if eonet != "" {
			s.eonetURL = eonet
		}
	}
}

// AlertsService aggregates INGV, USGS, GDACS, and NASA EONET hazard alerts with 120s TTL caching.
type AlertsService struct {
	client      *http.Client
	ingvBaseURL string
	usgsURL     string
	gdacsURL    string
	eonetURL    string

	mu        sync.RWMutex
	cache     []models.EverydayPoiRecord
	fetchedAt time.Time

	inFlightMu sync.Mutex
	inFlight   chan struct{}
}

// NewAlertsService creates an AlertsService with default open-data endpoints.
func NewAlertsService(opts ...AlertsOption) *AlertsService {
	s := &AlertsService{
		client:      newDefaultHTTPClient(alertsFetchTimeout),
		ingvBaseURL: defaultIngvBaseURL,
		usgsURL:     defaultUsgsURL,
		gdacsURL:    defaultGdacsURL,
		eonetURL:    defaultEonetURL,
		cache:       []models.EverydayPoiRecord{},
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

func (s *AlertsService) buildIngvURL() string {
	start := time.Now().Add(-7 * 24 * time.Hour).UTC().Format("2006-01-02T15:04:05")
	sep := "?"
	if strings.Contains(s.ingvBaseURL, "?") {
		sep = "&"
	}
	return fmt.Sprintf("%s%sstarttime=%s&minmagnitude=1.5&limit=100&format=geojson", s.ingvBaseURL, sep, start)
}

func (s *AlertsService) ensureLoaded(ctx context.Context) []models.EverydayPoiRecord {
	s.mu.RLock()
	if time.Since(s.fetchedAt) < alertsCacheTTL && len(s.cache) > 0 {
		out := make([]models.EverydayPoiRecord, len(s.cache))
		copy(out, s.cache)
		s.mu.RUnlock()
		return out
	}
	s.mu.RUnlock()

	s.inFlightMu.Lock()
	if s.inFlight != nil {
		waitCh := s.inFlight
		s.inFlightMu.Unlock()
		select {
		case <-waitCh:
		case <-ctx.Done():
		}
		s.mu.RLock()
		out := make([]models.EverydayPoiRecord, len(s.cache))
		copy(out, s.cache)
		s.mu.RUnlock()
		return out
	}
	ch := make(chan struct{})
	s.inFlight = ch
	s.inFlightMu.Unlock()

	defer func() {
		s.inFlightMu.Lock()
		s.inFlight = nil
		s.inFlightMu.Unlock()
		close(ch)
	}()

	var ingvItems, usgsItems, gdacsItems, eonetItems []models.EverydayPoiRecord
	var wg sync.WaitGroup
	wg.Add(4)

	go func() {
		defer wg.Done()
		var data struct {
			Features []EarthquakeFeature `json:"features"`
		}
		if fetchJSON(ctx, s.client, s.buildIngvURL(), nil, alertsFetchTimeout, &data) {
			ingvItems = ParseEarthquakeFeatures(data.Features, "INGV")
		}
	}()
	go func() {
		defer wg.Done()
		var data struct {
			Features []EarthquakeFeature `json:"features"`
		}
		if fetchJSON(ctx, s.client, s.usgsURL, nil, alertsFetchTimeout, &data) {
			usgsItems = ParseEarthquakeFeatures(data.Features, "USGS")
		}
	}()
	go func() {
		defer wg.Done()
		var data struct {
			Features []GdacsFeatureRaw `json:"features"`
		}
		if fetchJSON(ctx, s.client, s.gdacsURL, nil, alertsFetchTimeout, &data) {
			gdacsItems = ParseGDACSFeatures(data.Features)
		}
	}()
	go func() {
		defer wg.Done()
		var data struct {
			Events []EonetEventRaw `json:"events"`
		}
		if fetchJSON(ctx, s.client, s.eonetURL, nil, alertsFetchTimeout, &data) {
			eonetItems = ParseEONETEvents(data.Events)
		}
	}()
	wg.Wait()

	combined := make([]models.EverydayPoiRecord, 0, len(ingvItems)+len(usgsItems)+len(gdacsItems)+len(eonetItems))
	combined = append(combined, ingvItems...)
	combined = append(combined, usgsItems...)
	combined = append(combined, gdacsItems...)
	combined = append(combined, eonetItems...)

	if len(combined) > 0 {
		deduped := DedupePOIs(combined)
		s.mu.Lock()
		s.cache = deduped
		s.fetchedAt = time.Now()
		s.mu.Unlock()
		return deduped
	}

	s.mu.RLock()
	out := make([]models.EverydayPoiRecord, len(s.cache))
	copy(out, s.cache)
	s.mu.RUnlock()
	return out
}

// GetInBounds returns active natural hazard & earthquake alerts inside bounds capped at limit (default 120).
func (s *AlertsService) GetInBounds(
	ctx context.Context,
	bounds models.BoundingBox,
	limit int,
) []models.EverydayPoiRecord {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 120
	}
	all := s.ensureLoaded(ctx)
	return FilterPOIsInBounds(all, bounds, limit)
}

// unmarshalHelper keeps json import used cleanly when needed.
var _ = json.Unmarshal
