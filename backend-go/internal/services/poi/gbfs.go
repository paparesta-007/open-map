package poi

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

// GbfsSystemConfig describes a single GBFS micromobility provider feed.
type GbfsSystemConfig struct {
	ID           string  `json:"id"`
	Operator     string  `json:"operator"`
	BrandKey     string  `json:"brandKey"`
	City         string  `json:"city"`
	Country      string  `json:"country"`
	DiscoveryURL string  `json:"discoveryUrl"`
	CenterLat    float64 `json:"centerLat"`
	CenterLon    float64 `json:"centerLon"`
	RadiusKm     float64 `json:"radiusKm"`
}

// GbfsVehicleTypeInfo describes a parsed GBFS vehicle_types entry.
type GbfsVehicleTypeInfo struct {
	ID             string
	Category       string
	Name           string
	MaxRangeMeters *int
}

// GbfsSystems lists curated Italian and European micromobility GBFS v2/v3 feeds.
var GbfsSystems = []GbfsSystemConfig{
	// Italia
	{ID: "bird-rome", Operator: "Bird", BrandKey: "bird", City: "Roma", Country: "IT", DiscoveryURL: "https://mds.bird.co/gbfs/v2/public/rome/gbfs.json", CenterLat: 41.9028, CenterLon: 12.4964, RadiusKm: 25},
	{ID: "cooltra-turin", Operator: "Cooltra", BrandKey: "cooltra", City: "Torino", Country: "IT", DiscoveryURL: "https://maas.zeus.cooltra.com/gbfs/turin/3.0/en/gbfs.json", CenterLat: 45.0703, CenterLon: 7.6869, RadiusKm: 18},
	{ID: "milan-bikemi", Operator: "BikeMi", BrandKey: "bikemi", City: "Milano", Country: "IT", DiscoveryURL: "https://gbfs.urbansharing.com/bikemi.com/gbfs.json", CenterLat: 45.4642, CenterLon: 9.19, RadiusKm: 18},
	{ID: "nextbike-bergamo", Operator: "La BiGi (nextbike)", BrandKey: "nextbike", City: "Bergamo", Country: "IT", DiscoveryURL: "https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_ib/gbfs.json", CenterLat: 45.6983, CenterLon: 9.6773, RadiusKm: 16},
	{ID: "verona-bike", Operator: "Verona Bike", BrandKey: "veronabike", City: "Verona", Country: "IT", DiscoveryURL: "https://gbfs.urbansharing.com/bikeverona.it/gbfs.json", CenterLat: 45.4384, CenterLon: 10.9916, RadiusKm: 15},
	{ID: "nextbike-senigallia", Operator: "Fa.Mo.Se (nextbike)", BrandKey: "nextbike", City: "Senigallia", Country: "IT", DiscoveryURL: "https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_fa/gbfs.json", CenterLat: 43.7145, CenterLon: 13.218, RadiusKm: 14},
	{ID: "zeus-anzio", Operator: "Zeus", BrandKey: "zeus", City: "Anzio", Country: "IT", DiscoveryURL: "https://zeus.city/api/v1/mds/gbfs/anzio/gbfs.json", CenterLat: 41.448, CenterLon: 12.6285, RadiusKm: 12},
	{ID: "zeus-augusta", Operator: "Zeus", BrandKey: "zeus", City: "Augusta", Country: "IT", DiscoveryURL: "https://zeus.city/api/v1/mds/gbfs/augusta/gbfs.json", CenterLat: 37.2306, CenterLon: 15.219, RadiusKm: 12},
	{ID: "zeus-mazara", Operator: "Zeus", BrandKey: "zeus", City: "Mazara del Vallo", Country: "IT", DiscoveryURL: "https://zeus.city/api/v1/mds/gbfs/mazara/gbfs.json", CenterLat: 37.651, CenterLon: 12.591, RadiusKm: 12},
	// Europa
	{ID: "lime-paris", Operator: "Lime", BrandKey: "lime", City: "Parigi", Country: "FR", DiscoveryURL: "https://data.lime.bike/api/partners/v2/gbfs/paris/gbfs.json", CenterLat: 48.8566, CenterLon: 2.3522, RadiusKm: 22},
	{ID: "dott-paris", Operator: "Dott", BrandKey: "dott", City: "Parigi", Country: "FR", DiscoveryURL: "https://gbfs.api.ridedott.com/public/v2/paris/gbfs.json", CenterLat: 48.8566, CenterLon: 2.3522, RadiusKm: 22},
	{ID: "dott-brussels", Operator: "Dott", BrandKey: "dott", City: "Bruxelles", Country: "BE", DiscoveryURL: "https://gbfs.api.ridedott.com/public/v2/brussels/gbfs.json", CenterLat: 50.8503, CenterLon: 4.3517, RadiusKm: 18},
	{ID: "dott-berlin", Operator: "Dott", BrandKey: "dott", City: "Berlino", Country: "DE", DiscoveryURL: "https://gbfs.api.ridedott.com/public/v2/berlin/gbfs.json", CenterLat: 52.52, CenterLon: 13.405, RadiusKm: 25},
	{ID: "nextbike-berlin", Operator: "nextbike", BrandKey: "nextbike", City: "Berlino", Country: "DE", DiscoveryURL: "https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_bn/gbfs.json", CenterLat: 52.52, CenterLon: 13.405, RadiusKm: 25},
	{ID: "lime-zurich", Operator: "Lime", BrandKey: "lime", City: "Zurigo", Country: "CH", DiscoveryURL: "https://api.mobidata-bw.de/sharing/gbfs/v3/lime_zurich/gbfs", CenterLat: 47.3769, CenterLon: 8.5417, RadiusKm: 18},
	{ID: "dott-zurich", Operator: "Dott", BrandKey: "dott", City: "Zurigo", Country: "CH", DiscoveryURL: "https://gbfs.api.ridedott.com/public/v2/zurich/gbfs.json", CenterLat: 47.3769, CenterLon: 8.5417, RadiusKm: 18},
	{ID: "bird-zurich", Operator: "Bird", BrandKey: "bird", City: "Zurigo", Country: "CH", DiscoveryURL: "https://mds.bird.co/gbfs/v2/public/zurich/gbfs.json", CenterLat: 47.3769, CenterLon: 8.5417, RadiusKm: 18},
	{ID: "bird-barcelona", Operator: "Bird", BrandKey: "bird", City: "Barcellona", Country: "ES", DiscoveryURL: "https://mds.bird.co/gbfs/v2/public/barcelona/gbfs.json", CenterLat: 41.3874, CenterLon: 2.1686, RadiusKm: 18},
	{ID: "bird-madrid", Operator: "Bird", BrandKey: "bird", City: "Madrid", Country: "ES", DiscoveryURL: "https://mds.bird.co/gbfs/v2/public/madrid/gbfs.json", CenterLat: 40.4168, CenterLon: -3.7038, RadiusKm: 22},
	{ID: "bird-milan", Operator: "Bird", BrandKey: "bird", City: "Milano", Country: "IT", DiscoveryURL: "https://mds.bird.co/gbfs/v2/public/milan/gbfs.json", CenterLat: 45.4642, CenterLon: 9.19, RadiusKm: 18},
	{ID: "bird-florence", Operator: "Bird", BrandKey: "bird", City: "Firenze", Country: "IT", DiscoveryURL: "https://mds.bird.co/gbfs/v2/public/florence/gbfs.json", CenterLat: 43.7696, CenterLon: 11.2558, RadiusKm: 15},
	{ID: "cooltra-milan", Operator: "Cooltra", BrandKey: "cooltra", City: "Milano", Country: "IT", DiscoveryURL: "https://maas.zeus.cooltra.com/gbfs/milan/3.0/en/gbfs.json", CenterLat: 45.4642, CenterLon: 9.19, RadiusKm: 18},
	{ID: "cooltra-rome", Operator: "Cooltra", BrandKey: "cooltra", City: "Roma", Country: "IT", DiscoveryURL: "https://maas.zeus.cooltra.com/gbfs/rome/3.0/en/gbfs.json", CenterLat: 41.9028, CenterLon: 12.4964, RadiusKm: 22},
	{ID: "lime-naples", Operator: "Lime", BrandKey: "lime", City: "Napoli", Country: "IT", DiscoveryURL: "https://data.lime.bike/api/partners/v2/gbfs/naples/gbfs.json", CenterLat: 40.8518, CenterLon: 14.2681, RadiusKm: 16},
	{ID: "lime-bari", Operator: "Lime", BrandKey: "lime", City: "Bari", Country: "IT", DiscoveryURL: "https://data.lime.bike/api/partners/v2/gbfs/bari/gbfs.json", CenterLat: 41.1171, CenterLon: 16.8719, RadiusKm: 15},
	{ID: "amicarnapoli", Operator: "Amicarnapoli", BrandKey: "amicar", City: "Napoli", Country: "IT", DiscoveryURL: "https://www.amicarnapoli.it/gbfs/gbfs.json", CenterLat: 40.8518, CenterLon: 14.2681, RadiusKm: 20},
}

const (
	gbfsCacheTTL            = 60 * time.Second
	gbfsStaleFallbackMaxAge = 10 * time.Minute
	gbfsFetchTimeout        = 12 * time.Second
	gbfsMaxItemsPerSystem   = 12_000
)

var gbfsRequestHeaders = map[string]string{
	"Accept":     "application/json",
	"User-Agent": "LiveTracking/1.0 (+gbfs)",
}

func parseGbfsTimestampToISO(val any) string {
	switch x := val.(type) {
	case float64:
		if !geo.IsFinite(x) || x <= 0 {
			return ""
		}
		ms := int64(x)
		if ms <= 10_000_000_000 {
			ms *= 1000
		}
		return time.UnixMilli(ms).UTC().Format(time.RFC3339)
	case int64:
		if x <= 0 {
			return ""
		}
		ms := x
		if ms <= 10_000_000_000 {
			ms *= 1000
		}
		return time.UnixMilli(ms).UTC().Format(time.RFC3339)
	case string:
		trimmed := strings.TrimSpace(x)
		if trimmed == "" {
			return ""
		}
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05Z", "2006-01-02 15:04:05"} {
			if t, err := time.Parse(layout, trimmed); err == nil {
				return t.UTC().Format(time.RFC3339)
			}
		}
	}
	return ""
}

func normalizeGbfsFuelPercent(val any) *float64 {
	if val == nil {
		return nil
	}
	n, ok := toFloat64(val)
	if !ok || n < 0 {
		return nil
	}
	var pct float64
	if n <= 1 {
		pct = math.Round(n * 100.0)
	} else {
		pct = math.Round(math.Min(100.0, n))
	}
	return &pct
}

func extractLocalizedGbfsText(rawName any) string {
	if rawName == nil {
		return ""
	}
	if s, ok := rawName.(string); ok {
		return strings.TrimSpace(s)
	}
	if arr, ok := rawName.([]any); ok {
		var enText, itText, firstText string
		for _, item := range arr {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			txt, _ := m["text"].(string)
			txt = strings.TrimSpace(txt)
			if txt == "" {
				continue
			}
			if firstText == "" {
				firstText = txt
			}
			lang, _ := m["language"].(string)
			switch lang {
			case "it":
				if itText == "" {
					itText = txt
				}
			case "en":
				if enText == "" {
					enText = txt
				}
			}
		}
		if itText != "" {
			return itText
		}
		if enText != "" {
			return enText
		}
		return firstText
	}
	return ""
}

// ClassifyGbfsVehicleCategory maps GBFS form factor, propulsion, type name, and brand to a canonical category.
func ClassifyGbfsVehicleCategory(formFactor, propulsionType, typeName, brandKey string) string {
	ff := strings.ToLower(formFactor)
	pt := strings.ToLower(propulsionType)
	tn := strings.ToLower(typeName)

	if strings.Contains(ff, "car") || strings.Contains(tn, "auto") || brandKey == "amicar" {
		return "car"
	}
	if strings.Contains(ff, "moped") || ff == "scooter_seated" {
		return "moped"
	}
	if strings.Contains(ff, "scooter") || strings.Contains(tn, "monopattino") || strings.Contains(tn, "scooter") {
		return "scooter"
	}
	if strings.Contains(ff, "bicycle") || strings.Contains(ff, "cargo") {
		if strings.Contains(pt, "electric") || strings.Contains(tn, "ebike") || strings.Contains(tn, "e-bike") {
			return "ebike"
		}
		return "bike"
	}
	if brandKey == "cooltra" && ff == "" {
		return "moped"
	}
	if brandKey == "bikemi" || brandKey == "veronabike" || brandKey == "nextbike" {
		return "bike"
	}
	return "scooter"
}

// ParseGbfsDiscovery parses both GBFS v2 (language-nested) and v3 (flat) discovery documents.
func ParseGbfsDiscovery(raw []byte) map[string]string {
	result := make(map[string]string)
	var payload struct {
		Data map[string]json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || payload.Data == nil {
		return result
	}

	type feedEntry struct {
		Name string `json:"name"`
		URL  string `json:"url"`
	}
	var feeds []feedEntry

	if feedsRaw, ok := payload.Data["feeds"]; ok {
		_ = json.Unmarshal(feedsRaw, &feeds)
	} else {
		pickLang := func(langKey string) bool {
			langRaw, exists := payload.Data[langKey]
			if !exists {
				return false
			}
			var wrapper struct {
				Feeds []feedEntry `json:"feeds"`
			}
			if err := json.Unmarshal(langRaw, &wrapper); err == nil && len(wrapper.Feeds) > 0 {
				feeds = wrapper.Feeds
				return true
			}
			return false
		}
		if !pickLang("en") && !pickLang("it") {
			for k := range payload.Data {
				if pickLang(k) {
					break
				}
			}
		}
	}

	for _, f := range feeds {
		if f.Name != "" && f.URL != "" {
			result[f.Name] = f.URL
		}
	}
	return result
}

// ParseGbfsVehicleTypes parses GBFS vehicle_types JSON into a map by vehicle_type_id.
func ParseGbfsVehicleTypes(raw []byte, brandKey string) map[string]GbfsVehicleTypeInfo {
	out := make(map[string]GbfsVehicleTypeInfo)
	var payload struct {
		Data struct {
			VehicleTypes []struct {
				VehicleTypeID  string   `json:"vehicle_type_id"`
				FormFactor     string   `json:"form_factor"`
				PropulsionType string   `json:"propulsion_type"`
				Name           any      `json:"name"`
				MaxRangeMeters *float64 `json:"max_range_meters"`
			} `json:"vehicle_types"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return out
	}
	for _, vt := range payload.Data.VehicleTypes {
		if vt.VehicleTypeID == "" {
			continue
		}
		name := extractLocalizedGbfsText(vt.Name)
		var maxRange *int
		if vt.MaxRangeMeters != nil && geo.IsFinite(*vt.MaxRangeMeters) {
			r := int(math.Round(*vt.MaxRangeMeters))
			maxRange = &r
		}
		out[vt.VehicleTypeID] = GbfsVehicleTypeInfo{
			ID:             vt.VehicleTypeID,
			Category:       ClassifyGbfsVehicleCategory(vt.FormFactor, vt.PropulsionType, name, brandKey),
			Name:           name,
			MaxRangeMeters: maxRange,
		}
	}
	return out
}

// ParseGbfsFreeVehicles parses GBFS v2 free_bike_status or v3 vehicle_status payloads.
func ParseGbfsFreeVehicles(
	system GbfsSystemConfig,
	raw []byte,
	vehicleTypes map[string]GbfsVehicleTypeInfo,
) []models.MicromobilityRecord {
	var payload struct {
		LastUpdated any `json:"last_updated"`
		Data        struct {
			Vehicles []gbfsFreeRaw `json:"vehicles"`
			Bikes    []gbfsFreeRaw `json:"bikes"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return []models.MicromobilityRecord{}
	}
	list := payload.Data.Vehicles
	if list == nil {
		list = payload.Data.Bikes
	}
	if len(list) == 0 {
		return []models.MicromobilityRecord{}
	}

	feedUpdatedISO := parseGbfsTimestampToISO(payload.LastUpdated)
	items := make([]models.MicromobilityRecord, 0, len(list))

	for _, r := range list {
		if r.IsDisabled || r.IsReserved {
			continue
		}
		lat, okLat := toFloat64(r.Lat)
		lon, okLon := toFloat64(r.Lon)
		if !okLat || !okLon || (lat == 0 && lon == 0) {
			continue
		}
		rawID := anyToString(r.VehicleID)
		if rawID == "" {
			rawID = anyToString(r.BikeID)
		}
		if rawID == "" {
			continue
		}

		var category, name string
		if vehicleTypes != nil && r.VehicleTypeID != "" {
			if vt, ok := vehicleTypes[r.VehicleTypeID]; ok {
				category = vt.Category
				name = vt.Name
			}
		}
		if category == "" {
			category = ClassifyGbfsVehicleCategory(r.VehicleType, "", r.VehicleType, system.BrandKey)
		}

		batteryPct := normalizeGbfsFuelPercent(r.CurrentFuelPercent)
		var rangeMeters *float64
		if rm, ok := toFloat64(r.CurrentRangeMeters); ok && rm > 0 {
			val := math.Round(rm)
			rangeMeters = &val
		}

		var rentalURL string
		if r.RentalURIs != nil {
			rentalURL = firstNonEmpty(r.RentalURIs.Web, r.RentalURIs.Android, r.RentalURIs.IOS)
		}
		updatedAt := parseGbfsTimestampToISO(r.LastReported)
		if updatedAt == "" {
			updatedAt = feedUpdatedISO
		}

		items = append(items, models.MicromobilityRecord{
			ID:          system.ID + "::v::" + rawID,
			SystemID:    system.ID,
			Operator:    system.Operator,
			BrandKey:    system.BrandKey,
			City:        system.City,
			Category:    category,
			Name:        name,
			Lat:         lat,
			Lon:         lon,
			BatteryPct:  batteryPct,
			RangeMeters: rangeMeters,
			RentalURL:   rentalURL,
			UpdatedAt:   updatedAt,
		})
		if len(items) >= gbfsMaxItemsPerSystem {
			break
		}
	}
	return items
}

type gbfsFreeRaw struct {
	VehicleID          any    `json:"vehicle_id"`
	BikeID             any    `json:"bike_id"`
	Lat                any    `json:"lat"`
	Lon                any    `json:"lon"`
	IsDisabled         bool   `json:"is_disabled"`
	IsReserved         bool   `json:"is_reserved"`
	VehicleTypeID      string `json:"vehicle_type_id"`
	VehicleType        string `json:"vehicle_type"`
	CurrentFuelPercent any    `json:"current_fuel_percent"`
	CurrentRangeMeters any    `json:"current_range_meters"`
	LastReported       any    `json:"last_reported"`
	RentalURIs         *struct {
		Web     string `json:"web"`
		Android string `json:"android"`
		IOS     string `json:"ios"`
	} `json:"rental_uris"`
}

// ParseGbfsStations joins GBFS station_information and station_status payloads.
func ParseGbfsStations(system GbfsSystemConfig, infoRaw, statusRaw []byte) []models.MicromobilityRecord {
	var infoPayload struct {
		LastUpdated any `json:"last_updated"`
		Data        struct {
			Stations []struct {
				StationID  any `json:"station_id"`
				Name       any `json:"name"`
				Lat        any `json:"lat"`
				Lon        any `json:"lon"`
				Capacity   any `json:"capacity"`
				RentalURIs *struct {
					Web     string `json:"web"`
					Android string `json:"android"`
					IOS     string `json:"ios"`
				} `json:"rental_uris"`
			} `json:"stations"`
		} `json:"data"`
	}
	var statusPayload struct {
		LastUpdated any `json:"last_updated"`
		Data        struct {
			Stations []gbfsStationStatusRaw `json:"stations"`
		} `json:"data"`
	}
	if err := json.Unmarshal(infoRaw, &infoPayload); err != nil {
		return []models.MicromobilityRecord{}
	}
	if err := json.Unmarshal(statusRaw, &statusPayload); err != nil {
		return []models.MicromobilityRecord{}
	}
	if len(infoPayload.Data.Stations) == 0 || len(statusPayload.Data.Stations) == 0 {
		return []models.MicromobilityRecord{}
	}

	statusByID := make(map[string]gbfsStationStatusRaw, len(statusPayload.Data.Stations))
	for _, st := range statusPayload.Data.Stations {
		sid := anyToString(st.StationID)
		if sid != "" {
			statusByID[sid] = st
		}
	}

	feedUpdatedISO := parseGbfsTimestampToISO(statusPayload.LastUpdated)
	if feedUpdatedISO == "" {
		feedUpdatedISO = parseGbfsTimestampToISO(infoPayload.LastUpdated)
	}

	items := make([]models.MicromobilityRecord, 0, len(infoPayload.Data.Stations))
	for _, info := range infoPayload.Data.Stations {
		sid := anyToString(info.StationID)
		if sid == "" {
			continue
		}
		lat, okLat := toFloat64(info.Lat)
		lon, okLon := toFloat64(info.Lon)
		if !okLat || !okLon || (lat == 0 && lon == 0) {
			continue
		}
		st, ok := statusByID[sid]
		if !ok {
			continue
		}
		if st.IsInstalled != nil && !*st.IsInstalled {
			continue
		}

		rawBikes := st.NumBikesAvailable
		if rawBikes == nil {
			rawBikes = st.NumVehiclesAvailable
		}
		freeBikes := parseNonNegIntAny(rawBikes)
		freeDocks := parseNonNegIntAny(st.NumDocksAvailable)
		capacity := parseNonNegIntAny(info.Capacity)
		if capacity != nil && *capacity <= 0 {
			capacity = nil
		}
		if capacity == nil && freeBikes != nil && freeDocks != nil {
			sum := *freeBikes + *freeDocks
			capacity = &sum
		}

		name := extractLocalizedGbfsText(info.Name)
		if name == "" {
			name = "Stazione " + sid
		}
		isRenting := true
		if st.IsRenting != nil {
			isRenting = *st.IsRenting
		}
		var rentalURL string
		if info.RentalURIs != nil {
			rentalURL = firstNonEmpty(info.RentalURIs.Web, info.RentalURIs.Android, info.RentalURIs.IOS)
		}
		updatedAt := parseGbfsTimestampToISO(st.LastReported)
		if updatedAt == "" {
			updatedAt = feedUpdatedISO
		}

		items = append(items, models.MicromobilityRecord{
			ID:        system.ID + "::s::" + sid,
			SystemID:  system.ID,
			Operator:  system.Operator,
			BrandKey:  system.BrandKey,
			City:      system.City,
			Category:  "station",
			Name:      name,
			Lat:       lat,
			Lon:       lon,
			FreeBikes: freeBikes,
			FreeDocks: freeDocks,
			Capacity:  capacity,
			IsRenting: &isRenting,
			RentalURL: rentalURL,
			UpdatedAt: updatedAt,
		})
	}
	return items
}

type gbfsStationStatusRaw struct {
	StationID            any   `json:"station_id"`
	NumBikesAvailable    any   `json:"num_bikes_available"`
	NumVehiclesAvailable any   `json:"num_vehicles_available"`
	NumDocksAvailable    any   `json:"num_docks_available"`
	IsInstalled          *bool `json:"is_installed"`
	IsRenting            *bool `json:"is_renting"`
	LastReported         any   `json:"last_reported"`
}

func systemIntersectsBbox(sys GbfsSystemConfig, bbox models.BoundingBox) bool {
	latPad := sys.RadiusKm / 111.0
	cosLat := math.Max(0.2, math.Cos(sys.CenterLat*degToRad))
	lonPad := sys.RadiusKm / (111.0 * cosLat)
	return sys.CenterLat+latPad >= bbox.MinLat &&
		sys.CenterLat-latPad <= bbox.MaxLat &&
		sys.CenterLon+lonPad >= bbox.MinLon &&
		sys.CenterLon-lonPad <= bbox.MaxLon
}

type gbfsCacheEntry struct {
	items     []models.MicromobilityRecord
	fetchedAt time.Time
}

type gbfsInFlight struct {
	done  chan struct{}
	items []models.MicromobilityRecord
}

// GbfsOption configures a GbfsService instance.
type GbfsOption func(*GbfsService)

// WithGbfsSystems overrides the configured GBFS feed registry.
func WithGbfsSystems(systems []GbfsSystemConfig) GbfsOption {
	return func(s *GbfsService) {
		copied := make([]GbfsSystemConfig, len(systems))
		copy(copied, systems)
		s.systems = copied
	}
}

// WithGbfsHTTPClient sets a custom HTTP client for GbfsService.
func WithGbfsHTTPClient(client *http.Client) GbfsOption {
	return func(s *GbfsService) {
		if client != nil {
			s.client = client
		}
	}
}

// GbfsService polls GBFS v2/v3 micromobility operators and serves bounded fair-sampled queries.
type GbfsService struct {
	client     *http.Client
	systems    []GbfsSystemConfig
	mu         sync.RWMutex
	cache      map[string]gbfsCacheEntry
	itemByID   map[string]models.MicromobilityRecord
	inFlightMu sync.Mutex
	inFlight   map[string]*gbfsInFlight
}

// NewGbfsService constructs a GbfsService using the default or supplied GBFS system configurations.
func NewGbfsService(opts ...GbfsOption) *GbfsService {
	systemsCopy := make([]GbfsSystemConfig, len(GbfsSystems))
	copy(systemsCopy, GbfsSystems)
	s := &GbfsService{
		client:   newDefaultHTTPClient(gbfsFetchTimeout),
		systems:  systemsCopy,
		cache:    make(map[string]gbfsCacheEntry, len(systemsCopy)),
		itemByID: make(map[string]models.MicromobilityRecord, 512),
		inFlight: make(map[string]*gbfsInFlight),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// SeedForTest seeds items for a specific system ID without hitting remote GBFS feeds.
func (s *GbfsService) SeedForTest(systemID string, items []models.MicromobilityRecord) {
	copied := make([]models.MicromobilityRecord, len(items))
	copy(copied, items)
	s.mu.Lock()
	s.cache[systemID] = gbfsCacheEntry{items: copied, fetchedAt: time.Now()}
	for _, rec := range copied {
		s.itemByID[rec.ID] = rec
	}
	s.mu.Unlock()
}

// GetItemByID retrieves a cached vehicle or docking station by its composite ID.
func (s *GbfsService) GetItemByID(id string) (models.MicromobilityRecord, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	item, ok := s.itemByID[id]
	return item, ok
}

// SearchItems performs token-based text search across cached micromobility vehicles and stations.
func (s *GbfsService) SearchItems(query string, lat, lon *float64, limit int) []models.MicromobilityRecord {
	if limit <= 0 {
		limit = 6
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if len(q) < 2 {
		return []models.MicromobilityRecord{}
	}
	tokens := strings.Fields(q)
	if len(tokens) == 0 {
		return []models.MicromobilityRecord{}
	}

	type hit struct {
		item  models.MicromobilityRecord
		score float64
	}
	s.mu.RLock()
	hits := make([]hit, 0, 16)
	for _, item := range s.itemByID {
		hay := strings.ToLower(item.Operator + " " + item.City + " " + item.Name + " " + item.Category)
		allMatch := true
		for _, t := range tokens {
			if !strings.Contains(hay, t) {
				allMatch = false
				break
			}
		}
		if !allMatch {
			continue
		}
		score := 20.0
		if strings.Contains(strings.ToLower(item.Operator), tokens[0]) {
			score = 40.0
		}
		if item.Category == "station" && item.FreeBikes != nil && *item.FreeBikes > 0 {
			score += 10.0
		}
		if lat != nil && lon != nil {
			dKm := geo.HaversineMeters(*lat, *lon, item.Lat, item.Lon) / 1000.0
			score -= math.Min(20.0, dKm*0.5)
		}
		hits = append(hits, hit{item: item, score: score})
	}
	s.mu.RUnlock()

	sort.Slice(hits, func(i, j int) bool {
		return hits[i].score > hits[j].score
	})
	if len(hits) > limit {
		hits = hits[:limit]
	}
	out := make([]models.MicromobilityRecord, len(hits))
	for i := range hits {
		out[i] = hits[i].item
	}
	return out
}

func (s *GbfsService) fetchBytesOK(ctx context.Context, targetURL string) ([]byte, bool) {
	status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, targetURL, gbfsRequestHeaders, nil, gbfsFetchTimeout, enrichmentMaxBodyLen)
	if err != nil || status < 200 || status >= 300 {
		return nil, false
	}
	return raw, true
}

func (s *GbfsService) loadSystem(ctx context.Context, sys GbfsSystemConfig) []models.MicromobilityRecord {
	now := time.Now()
	s.mu.RLock()
	cached, hasCached := s.cache[sys.ID]
	s.mu.RUnlock()
	if hasCached && now.Sub(cached.fetchedAt) < gbfsCacheTTL {
		return cached.items
	}

	s.inFlightMu.Lock()
	if pending, ok := s.inFlight[sys.ID]; ok {
		s.inFlightMu.Unlock()
		select {
		case <-pending.done:
			return pending.items
		case <-ctx.Done():
			if hasCached && now.Sub(cached.fetchedAt) < gbfsStaleFallbackMaxAge {
				return cached.items
			}
			return []models.MicromobilityRecord{}
		}
	}
	flight := &gbfsInFlight{done: make(chan struct{})}
	s.inFlight[sys.ID] = flight
	s.inFlightMu.Unlock()

	staleFallback := func() []models.MicromobilityRecord {
		if hasCached && time.Since(cached.fetchedAt) < gbfsStaleFallbackMaxAge {
			return cached.items
		}
		return []models.MicromobilityRecord{}
	}

	defer func() {
		s.inFlightMu.Lock()
		delete(s.inFlight, sys.ID)
		s.inFlightMu.Unlock()
		close(flight.done)
	}()

	discRaw, ok := s.fetchBytesOK(ctx, sys.DiscoveryURL)
	if !ok {
		flight.items = staleFallback()
		return flight.items
	}
	feeds := ParseGbfsDiscovery(discRaw)

	vehicleTypesURL := feeds["vehicle_types"]
	freeVehiclesURL := feeds["vehicle_status"]
	if freeVehiclesURL == "" {
		freeVehiclesURL = feeds["free_bike_status"]
	}
	stationInfoURL := feeds["station_information"]
	stationStatusURL := feeds["station_status"]

	var vtRaw, freeRaw, stInfoRaw, stStatusRaw []byte
	var vtOK, freeOK, stInfoOK, stStatusOK bool
	var wg sync.WaitGroup

	if vehicleTypesURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			vtRaw, vtOK = s.fetchBytesOK(ctx, vehicleTypesURL)
		}()
	}
	if freeVehiclesURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			freeRaw, freeOK = s.fetchBytesOK(ctx, freeVehiclesURL)
		}()
	}
	if stationInfoURL != "" && stationStatusURL != "" {
		wg.Add(2)
		go func() {
			defer wg.Done()
			stInfoRaw, stInfoOK = s.fetchBytesOK(ctx, stationInfoURL)
		}()
		go func() {
			defer wg.Done()
			stStatusRaw, stStatusOK = s.fetchBytesOK(ctx, stationStatusURL)
		}()
	}
	wg.Wait()

	var vehicleTypes map[string]GbfsVehicleTypeInfo
	if vtOK {
		vehicleTypes = ParseGbfsVehicleTypes(vtRaw, sys.BrandKey)
	}
	var freeItems []models.MicromobilityRecord
	if freeOK {
		freeItems = ParseGbfsFreeVehicles(sys, freeRaw, vehicleTypes)
	}
	var stationItems []models.MicromobilityRecord
	if stInfoOK && stStatusOK {
		stationItems = ParseGbfsStations(sys, stInfoRaw, stStatusRaw)
	}

	if freeOK || (stInfoOK && stStatusOK) {
		combined := make([]models.MicromobilityRecord, 0, len(stationItems)+len(freeItems))
		combined = append(combined, stationItems...)
		combined = append(combined, freeItems...)

		s.mu.Lock()
		s.cache[sys.ID] = gbfsCacheEntry{items: combined, fetchedAt: time.Now()}
		for _, rec := range combined {
			s.itemByID[rec.ID] = rec
		}
		s.mu.Unlock()
		flight.items = combined
		return combined
	}

	flight.items = staleFallback()
	return flight.items
}

// GetItemsInBounds returns micromobility vehicles and stations in bbox using round-robin operator fairness.
func (s *GbfsService) GetItemsInBounds(
	ctx context.Context,
	bbox models.BoundingBox,
	maxItems int,
) models.MicromobilityResponse {
	if ctx == nil {
		ctx = context.Background()
	}
	if maxItems <= 0 {
		maxItems = 220
	}
	capVal := maxItems
	if capVal < 10 {
		capVal = 10
	}
	if capVal > 400 {
		capVal = 400
	}

	intersecting := make([]GbfsSystemConfig, 0, len(s.systems))
	for _, sys := range s.systems {
		if systemIntersectsBbox(sys, bbox) {
			intersecting = append(intersecting, sys)
		}
	}
	if len(intersecting) == 0 {
		return models.MicromobilityResponse{
			Total:   0,
			Systems: []models.GbfsSystemSummary{},
			Items:   []models.MicromobilityRecord{},
		}
	}

	type sysBucket struct {
		sys    GbfsSystemConfig
		inside []models.MicromobilityRecord
		cursor int
	}
	perSys := make([]sysBucket, len(intersecting))
	var wg sync.WaitGroup
	for i, sys := range intersecting {
		wg.Add(1)
		go func(idx int, cfg GbfsSystemConfig) {
			defer wg.Done()
			all := s.loadSystem(ctx, cfg)
			inside := make([]models.MicromobilityRecord, 0)
			for _, item := range all {
				if geo.BBoxContains(bbox, item.Lat, item.Lon) {
					inside = append(inside, item)
				}
			}
			perSys[idx] = sysBucket{sys: cfg, inside: inside}
		}(i, sys)
	}
	wg.Wait()

	centerLat := (bbox.MinLat + bbox.MaxLat) / 2.0
	centerLon := (bbox.MinLon + bbox.MaxLon) / 2.0

	buckets := make([]*sysBucket, 0, len(perSys))
	total := 0
	for i := range perSys {
		if len(perSys[i].inside) == 0 {
			continue
		}
		sorted := perSys[i].inside
		sort.Slice(sorted, func(a, b int) bool {
			itemA, itemB := sorted[a], sorted[b]
			aActive := itemA.Category == "station" && itemA.FreeBikes != nil && *itemA.FreeBikes > 0
			bActive := itemB.Category == "station" && itemB.FreeBikes != nil && *itemB.FreeBikes > 0
			if aActive != bActive {
				return aActive
			}
			aEmpty := itemA.Category == "station" && itemA.FreeBikes != nil && *itemA.FreeBikes == 0
			bEmpty := itemB.Category == "station" && itemB.FreeBikes != nil && *itemB.FreeBikes == 0
			if aEmpty != bEmpty {
				return !aEmpty
			}
			da := (itemA.Lat-centerLat)*(itemA.Lat-centerLat) + (itemA.Lon-centerLon)*(itemA.Lon-centerLon)
			db := (itemB.Lat-centerLat)*(itemB.Lat-centerLat) + (itemB.Lon-centerLon)*(itemB.Lon-centerLon)
			return da < db
		})
		total += len(sorted)
		buckets = append(buckets, &sysBucket{sys: perSys[i].sys, inside: sorted})
	}

	systemsSummary := make([]models.GbfsSystemSummary, 0, len(buckets))
	for _, b := range buckets {
		systemsSummary = append(systemsSummary, models.GbfsSystemSummary{
			ID:       b.sys.ID,
			Operator: b.sys.Operator,
			BrandKey: b.sys.BrandKey,
			City:     b.sys.City,
			Count:    len(b.inside),
		})
	}

	sampled := make([]models.MicromobilityRecord, 0, capVal)
	for len(sampled) < capVal {
		advanced := false
		for _, b := range buckets {
			if b.cursor < len(b.inside) {
				sampled = append(sampled, b.inside[b.cursor])
				b.cursor++
				advanced = true
				if len(sampled) >= capVal {
					break
				}
			}
		}
		if !advanced {
			break
		}
	}

	return models.MicromobilityResponse{
		Total:   total,
		Systems: systemsSummary,
		Items:   sampled,
	}
}
