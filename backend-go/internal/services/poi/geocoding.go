package poi

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/store"
)

const (
	defaultPhotonBaseURL    = "https://photon.komoot.io"
	defaultNominatimBaseURL = "https://nominatim.openstreetmap.org"
	geocodePlaceCacheTTL    = 10 * time.Minute
	geocodeReverseCacheTTL  = 15 * time.Minute
)

// LocalCityEntry represents a curated Italian/European city or major rail hub in the local gazetteer.
type LocalCityEntry struct {
	Name     string
	Subtitle string
	Lat      float64
	Lon      float64
}

// LocalCityGazetteer provides instant zero-latency hits for major cities and main stations.
var LocalCityGazetteer = []LocalCityEntry{
	{Name: "Torino", Subtitle: "Piemonte, Italia", Lat: 45.0703, Lon: 7.6869},
	{Name: "Torino Porta Nuova", Subtitle: "Stazione FS, Torino", Lat: 45.0616, Lon: 7.6789},
	{Name: "Torino Porta Susa", Subtitle: "Stazione AV/Metro, Torino", Lat: 45.0725, Lon: 7.6656},
	{Name: "Stazione Porta Nuova", Subtitle: "Stazione FS, Torino", Lat: 45.0616, Lon: 7.6789},
	{Name: "Stazione Porta Susa", Subtitle: "Stazione AV/Metro, Torino", Lat: 45.0725, Lon: 7.6656},
	{Name: "Carmagnola", Subtitle: "Piemonte, Italia", Lat: 44.8478, Lon: 7.7183},
	{Name: "Carmagnola Stazione", Subtitle: "Stazione FS, Carmagnola", Lat: 44.8485, Lon: 7.7174},
	{Name: "Milano", Subtitle: "Lombardia, Italia", Lat: 45.4642, Lon: 9.19},
	{Name: "Milano Centrale", Subtitle: "Stazione FS, Milano", Lat: 45.4859, Lon: 9.2043},
	{Name: "Stazione Centrale Milano", Subtitle: "Stazione FS, Milano", Lat: 45.4859, Lon: 9.2043},
	{Name: "Roma", Subtitle: "Lazio, Italia", Lat: 41.9028, Lon: 12.4964},
	{Name: "Roma Termini", Subtitle: "Stazione FS, Roma", Lat: 41.9009, Lon: 12.502},
	{Name: "Stazione Termini", Subtitle: "Stazione FS, Roma", Lat: 41.9009, Lon: 12.502},
	{Name: "Roma Tiburtina", Subtitle: "Stazione AV/FS, Roma", Lat: 41.9102, Lon: 12.5312},
	{Name: "Napoli", Subtitle: "Campania, Italia", Lat: 40.8518, Lon: 14.2681},
	{Name: "Napoli Centrale", Subtitle: "Stazione FS, Napoli", Lat: 40.8528, Lon: 14.2725},
	{Name: "Genova", Subtitle: "Liguria, Italia", Lat: 44.4056, Lon: 8.9463},
	{Name: "Genova Piazza Principe", Subtitle: "Stazione FS, Genova", Lat: 44.4172, Lon: 8.9216},
	{Name: "Genova Brignole", Subtitle: "Stazione FS, Genova", Lat: 44.4063, Lon: 8.9472},
	{Name: "Bologna", Subtitle: "Emilia-Romagna, Italia", Lat: 44.4949, Lon: 11.3426},
	{Name: "Bologna Centrale", Subtitle: "Stazione FS, Bologna", Lat: 44.5058, Lon: 11.3431},
	{Name: "Firenze", Subtitle: "Toscana, Italia", Lat: 43.7696, Lon: 11.2558},
	{Name: "Firenze Santa Maria Novella", Subtitle: "Stazione FS, Firenze", Lat: 43.7765, Lon: 11.248},
	{Name: "Venezia", Subtitle: "Veneto, Italia", Lat: 45.4408, Lon: 12.3155},
	{Name: "Venezia Santa Lucia", Subtitle: "Stazione FS, Venezia", Lat: 45.4411, Lon: 12.3211},
	{Name: "Venezia Mestre", Subtitle: "Stazione FS, Venezia Mestre", Lat: 45.4828, Lon: 12.2325},
	{Name: "Verona", Subtitle: "Veneto, Italia", Lat: 45.4384, Lon: 10.9916},
	{Name: "Verona Porta Nuova", Subtitle: "Stazione FS, Verona", Lat: 45.4287, Lon: 10.9823},
	{Name: "Padova", Subtitle: "Veneto, Italia", Lat: 45.4064, Lon: 11.8768},
	{Name: "Padova Stazione", Subtitle: "Stazione FS, Padova", Lat: 45.4175, Lon: 11.8797},
	{Name: "Bari", Subtitle: "Puglia, Italia", Lat: 41.1171, Lon: 16.8719},
	{Name: "Bari Centrale", Subtitle: "Stazione FS, Bari", Lat: 41.1179, Lon: 16.8698},
	{Name: "Palermo", Subtitle: "Sicilia, Italia", Lat: 38.1157, Lon: 13.3615},
	{Name: "Palermo Centrale", Subtitle: "Stazione FS, Palermo", Lat: 38.1098, Lon: 13.3672},
	{Name: "Catania", Subtitle: "Sicilia, Italia", Lat: 37.5079, Lon: 15.083},
	{Name: "Catania Centrale", Subtitle: "Stazione FS, Catania", Lat: 37.5076, Lon: 15.0991},
	{Name: "Cagliari", Subtitle: "Sardegna, Italia", Lat: 39.2238, Lon: 9.1217},
	{Name: "Brescia", Subtitle: "Lombardia, Italia", Lat: 45.5416, Lon: 10.2118},
	{Name: "Bergamo", Subtitle: "Lombardia, Italia", Lat: 45.6983, Lon: 9.6773},
	{Name: "Parma", Subtitle: "Emilia-Romagna, Italia", Lat: 44.8015, Lon: 10.3279},
	{Name: "Modena", Subtitle: "Emilia-Romagna, Italia", Lat: 44.6471, Lon: 10.9252},
	{Name: "Trieste", Subtitle: "Friuli-Venezia Giulia, Italia", Lat: 45.6495, Lon: 13.7768},
	{Name: "Trieste Centrale", Subtitle: "Stazione FS, Trieste", Lat: 45.6575, Lon: 13.7725},
	{Name: "Trento", Subtitle: "Trentino-Alto Adige, Italia", Lat: 46.0748, Lon: 11.1217},
	{Name: "Bolzano", Subtitle: "Alto Adige, Italia", Lat: 46.4983, Lon: 11.3548},
	{Name: "Aosta", Subtitle: "Valle d'Aosta, Italia", Lat: 45.7376, Lon: 7.3156},
	{Name: "Parigi", Subtitle: "Île-de-France, Francia", Lat: 48.8566, Lon: 2.3522},
	{Name: "Lione", Subtitle: "Auvergne-Rhône-Alpes, Francia", Lat: 45.764, Lon: 4.8357},
	{Name: "Londra", Subtitle: "Regno Unito", Lat: 51.5072, Lon: -0.1276},
	{Name: "Berlino", Subtitle: "Germania", Lat: 52.52, Lon: 13.405},
	{Name: "Monaco di Baviera", Subtitle: "Germania", Lat: 48.1351, Lon: 11.582},
	{Name: "Zurigo", Subtitle: "Svizzera", Lat: 47.3769, Lon: 8.5417},
	{Name: "Vienna", Subtitle: "Austria", Lat: 48.2082, Lon: 16.3738},
	{Name: "Madrid", Subtitle: "Spagna", Lat: 40.4168, Lon: -3.7038},
	{Name: "Barcellona", Subtitle: "Spagna", Lat: 41.3874, Lon: 2.1686},
	{Name: "Bruxelles", Subtitle: "Belgio", Lat: 50.8503, Lon: 4.3517},
	{Name: "Helsinki", Subtitle: "Finlandia", Lat: 60.1699, Lon: 24.9384},
}

var osmCategoryIT = map[string]string{
	"shop:supermarket":      "Supermercato",
	"shop:convenience":      "Alimentari",
	"shop:clothes":          "Negozio abbigliamento",
	"shop:fashion":          "Negozio abbigliamento",
	"shop:shoes":            "Calzature",
	"shop:electronics":      "Elettronica",
	"shop:mobile_phone":     "Telefonia",
	"shop:bakery":           "Panetteria",
	"shop:butcher":          "Macelleria",
	"shop:hairdresser":      "Parrucchiere",
	"shop:beauty":           "Centro estetico",
	"shop:books":            "Libreria",
	"shop:chemist":          "Casa e cura",
	"shop:hardware":         "Ferramenta",
	"shop:doityourself":     "Fai da te",
	"shop:mall":             "Centro commerciale",
	"shop:department_store": "Grande magazzino",
	"shop:furniture":        "Arredamento",
	"shop:sports":           "Articoli sportivi",
	"shop:optician":         "Ottica",
	"shop:jewelry":          "Gioielleria",
	"shop:florist":          "Fioraio",
	"shop:gift":             "Regali",
	"shop:tobacco":          "Tabaccheria",
	"shop:pet":              "Negozio animali",
	"amenity:pharmacy":      "Farmacia",
	"amenity:restaurant":    "Ristorante",
	"amenity:cafe":          "Bar / Caffè",
	"amenity:fast_food":     "Fast food",
	"amenity:pub":           "Pub",
	"amenity:bar":           "Bar",
	"amenity:ice_cream":     "Gelateria",
	"amenity:bank":          "Banca",
	"amenity:atm":           "Bancomat",
	"amenity:post_office":   "Ufficio postale",
	"amenity:hospital":      "Ospedale",
	"amenity:clinic":        "Clinica",
	"amenity:doctors":       "Studio medico",
	"amenity:school":        "Scuola",
	"amenity:university":    "Università",
	"amenity:cinema":        "Cinema",
	"amenity:theatre":       "Teatro",
	"amenity:library":       "Biblioteca",
	"amenity:police":        "Forze dell’ordine",
	"leisure:fitness_centre": "Palestra",
	"leisure:sports_centre":  "Centro sportivo",
	"leisure:park":           "Parco",
	"tourism:hotel":          "Hotel",
	"tourism:museum":         "Museo",
	"tourism:attraction":     "Attrazione",
}

var (
	coordQueryRe   = regexp.MustCompile(`^(-?\d{1,2}\.\d{2,})\s*[,;\s]\s*(-?\d{1,3}\.\d{2,})$`)
	stationTokenRe = regexp.MustCompile(`(?i)^(stazione|staz|fs|ferrovia|ferroviaria|treno)$`)
)

func formatOsmCategoryIT(osmKey, osmValue string) string {
	if osmKey == "" {
		return ""
	}
	k := strings.ToLower(osmKey)
	v := strings.ToLower(osmValue)
	if exact, ok := osmCategoryIT[k+":"+v]; ok {
		return exact
	}
	switch k {
	case "shop":
		return "Negozio"
	case "amenity", "craft", "office":
		return "Attività / Servizio"
	case "tourism", "historic":
		return "Luogo di interesse"
	case "leisure":
		return "Tempo libero"
	case "healthcare":
		return "Sanità"
	default:
		return ""
	}
}

func classifyOsmKind(osmKey, osmValue string, hasRoadOnly bool) string {
	k := strings.ToLower(osmKey)
	v := strings.ToLower(osmValue)
	switch k {
	case "shop", "amenity", "tourism", "leisure", "craft", "office", "healthcare", "historic", "building":
		return "poi"
	}
	if k == "highway" || hasRoadOnly {
		return "address"
	}
	if k == "place" {
		switch v {
		case "city", "town", "village", "municipality", "suburb":
			return "city"
		}
	}
	return "poi"
}

// ParseCoordinateQuery parses a decimal lat/lon query string (e.g. "45.0703, 7.6869").
func ParseCoordinateQuery(raw string) (lat, lon float64, ok bool) {
	m := coordQueryRe.FindStringSubmatch(strings.TrimSpace(raw))
	if len(m) != 3 {
		return 0, 0, false
	}
	latVal, errLat := strconv.ParseFloat(m[1], 64)
	lonVal, errLon := strconv.ParseFloat(m[2], 64)
	if errLat != nil || errLon != nil || !geo.IsFinite(latVal) || !geo.IsFinite(lonVal) {
		return 0, 0, false
	}
	if math.Abs(latVal) > 90 || math.Abs(lonVal) > 180 {
		return 0, 0, false
	}
	return latVal, lonVal, true
}

// OptionalTransitSearcher allows optional stop/route search integration without importing internal/services/route.
type OptionalTransitSearcher interface {
	SearchStops(ctx context.Context, query string, refLat, refLon *float64, limit int) ([]models.MapStopPin, error)
	SearchRoutes(ctx context.Context, query string, refLat, refLon *float64, limit int) ([]models.LineSearchResult, error)
}

// GeocodingOption configures a GeocodingService instance.
type GeocodingOption func(*GeocodingService)

// WithGeocodingHTTPClient sets a custom HTTP client for GeocodingService.
func WithGeocodingHTTPClient(client *http.Client) GeocodingOption {
	return func(s *GeocodingService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithGeocodingURLs overrides Photon and Nominatim base URLs (intended for tests).
func WithGeocodingURLs(photonBase, nominatimBase string) GeocodingOption {
	return func(s *GeocodingService) {
		if photonBase != "" {
			s.photonBaseURL = strings.TrimRight(photonBase, "/")
		}
		if nominatimBase != "" {
			s.nominatimBaseURL = strings.TrimRight(nominatimBase, "/")
		}
	}
}

// WithGeocodingTransitSearcher attaches an optional stop/route searcher cleanly via narrow interface.
func WithGeocodingTransitSearcher(searcher OptionalTransitSearcher) GeocodingOption {
	return func(s *GeocodingService) {
		s.transitSearcher = searcher
	}
}

// GeocodingService provides local gazetteer search, Photon/Nominatim geocoding, reverse geocoding, and live vehicle search.
type GeocodingService struct {
	client           *http.Client
	photonBaseURL    string
	nominatimBaseURL string
	transitSearcher  OptionalTransitSearcher
	placeCache       *ttlLRUCache[string, []models.PlaceSearchResult]
	reverseCache     *ttlLRUCache[string, models.PlaceSearchResult]
}

// NewGeocodingService creates a GeocodingService with bounded LRU caches and safe timeouts.
func NewGeocodingService(opts ...GeocodingOption) *GeocodingService {
	s := &GeocodingService{
		client:           newDefaultHTTPClient(3 * time.Second),
		photonBaseURL:    defaultPhotonBaseURL,
		nominatimBaseURL: defaultNominatimBaseURL,
		placeCache:       newTTLLRUCache[string, []models.PlaceSearchResult](200),
		reverseCache:     newTTLLRUCache[string, models.PlaceSearchResult](300),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// SearchTransitOptional delegates to the injected OptionalTransitSearcher when configured.
func (s *GeocodingService) SearchTransitOptional(
	ctx context.Context,
	query string,
	refLat, refLon *float64,
	stopLimit, routeLimit int,
) ([]models.MapStopPin, []models.LineSearchResult) {
	if s.transitSearcher == nil {
		return []models.MapStopPin{}, []models.LineSearchResult{}
	}
	if ctx == nil {
		ctx = context.Background()
	}
	var stops []models.MapStopPin
	var routes []models.LineSearchResult
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if res, err := s.transitSearcher.SearchStops(ctx, query, refLat, refLon, stopLimit); err == nil && res != nil {
			stops = res
		}
	}()
	go func() {
		defer wg.Done()
		if res, err := s.transitSearcher.SearchRoutes(ctx, query, refLat, refLon, routeLimit); err == nil && res != nil {
			routes = res
		}
	}()
	wg.Wait()
	if stops == nil {
		stops = []models.MapStopPin{}
	}
	if routes == nil {
		routes = []models.LineSearchResult{}
	}
	return stops, routes
}

// SearchPlaces resolves coordinate strings, local gazetteer entries, and optionally Photon + Nominatim places.
func (s *GeocodingService) SearchPlaces(
	ctx context.Context,
	query string,
	refLat, refLon *float64,
	limit int,
	allowRemote bool,
) []models.PlaceSearchResult {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 6
	}
	clean := strings.TrimSpace(query)
	if len(clean) < 2 {
		return []models.PlaceSearchResult{}
	}

	if lat, lon, ok := ParseCoordinateQuery(clean); ok {
		return []models.PlaceSearchResult{
			{
				ID:       fmt.Sprintf("coord:%.5f:%.5f", lat, lon),
				Name:     fmt.Sprintf("%.5f, %.5f", lat, lon),
				Subtitle: "Coordinate sulla mappa",
				Kind:     "coordinate",
				Lat:      lat,
				Lon:      lon,
			},
		}
	}

	lower := strings.ToLower(clean)
	queryTokens := strings.Fields(lower)
	hasStationQuery := false
	for _, tok := range queryTokens {
		if stationTokenRe.MatchString(tok) {
			hasStationQuery = true
			break
		}
	}

	type localHit struct {
		place models.PlaceSearchResult
		score float64
	}
	localHits := make([]localHit, 0, 8)
	for _, c := range LocalCityGazetteer {
		nameL := strings.ToLower(c.Name)
		subL := strings.ToLower(c.Subtitle)
		haystack := nameL + " " + subL
		allTokensMatch := true
		for _, t := range queryTokens {
			if !strings.Contains(haystack, t) {
				allTokensMatch = false
				break
			}
		}
		if !allTokensMatch && !strings.Contains(nameL, lower) && !strings.Contains(subL, lower) {
			continue
		}

		isStation := strings.Contains(subL, "stazione") || strings.Contains(nameL, "stazione")
		score := 50.0
		if nameL == lower {
			score = 100.0
		} else if strings.HasPrefix(nameL, lower) {
			score = 80.0
		}
		if allTokensMatch {
			score += 20.0
		}
		if hasStationQuery && isStation {
			score += 60.0
		}
		if refLat != nil && refLon != nil {
			dKm := geo.HaversineMeters(*refLat, *refLon, c.Lat, c.Lon) / 1000.0
			score -= math.Min(18.0, dKm*0.02)
		}
		kind := "city"
		if isStation {
			kind = "station"
		}
		localHits = append(localHits, localHit{
			place: models.PlaceSearchResult{
				ID:       "local:" + strings.ReplaceAll(nameL, " ", "-"),
				Name:     c.Name,
				Subtitle: c.Subtitle,
				Kind:     kind,
				Lat:      c.Lat,
				Lon:      c.Lon,
			},
			score: score,
		})
	}
	sort.Slice(localHits, func(i, j int) bool {
		return localHits[i].score > localHits[j].score
	})
	if len(localHits) > limit {
		localHits = localHits[:limit]
	}
	localPlaces := make([]models.PlaceSearchResult, len(localHits))
	for i := range localHits {
		localPlaces[i] = localHits[i].place
	}

	if !allowRemote || (len(localPlaces) >= 3 && len(clean) <= 3) {
		return localPlaces
	}

	refLatKey, refLonKey := "", ""
	if refLat != nil {
		refLatKey = fmt.Sprintf("%.1f", *refLat)
	}
	if refLon != nil {
		refLonKey = fmt.Sprintf("%.1f", *refLon)
	}
	cacheKey := lower + "|" + refLatKey + "|" + refLonKey
	now := time.Now()
	if cached, ok := s.placeCache.Get(cacheKey, now); ok {
		return mergePlaces(localPlaces, cached, limit)
	}

	fetchLimit := limit
	if fetchLimit < 10 {
		fetchLimit = 10
	}
	var photonHits, nominatimHits []models.PlaceSearchResult
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		photonHits = s.fetchPhotonPlaces(ctx, clean, refLat, refLon, fetchLimit)
	}()
	go func() {
		defer wg.Done()
		nominatimHits = s.fetchNominatimPlaces(ctx, clean, refLat, refLon, fetchLimit)
	}()
	wg.Wait()

	combined := make([]models.PlaceSearchResult, 0, len(photonHits)+len(nominatimHits))
	combined = append(combined, photonHits...)
	combined = append(combined, nominatimHits...)
	remotePlaces := rankAndDedupePlaces(combined, clean, refLat, refLon, fetchLimit*2)

	s.placeCache.Set(cacheKey, remotePlaces, time.Now().Add(geocodePlaceCacheTTL))
	return mergePlaces(localPlaces, remotePlaces, limit)
}

func (s *GeocodingService) fetchPhotonPlaces(
	ctx context.Context,
	clean string,
	refLat, refLon *float64,
	limit int,
) []models.PlaceSearchResult {
	params := url.Values{}
	params.Set("q", clean)
	params.Set("limit", strconv.Itoa(limit))
	if refLat != nil && refLon != nil {
		params.Set("lat", strconv.FormatFloat(*refLat, 'f', -1, 64))
		params.Set("lon", strconv.FormatFloat(*refLon, 'f', -1, 64))
		params.Set("location_bias_scale", "0.28")
	}

	var payload struct {
		Features []struct {
			Geometry struct {
				Coordinates []float64 `json:"coordinates"`
			} `json:"geometry"`
			Properties *struct {
				OSMID       int64  `json:"osm_id"`
				OSMType     string `json:"osm_type"`
				OSMKey      string `json:"osm_key"`
				OSMValue    string `json:"osm_value"`
				Name        string `json:"name"`
				Street      string `json:"street"`
				HouseNumber string `json:"housenumber"`
				Locality    string `json:"locality"`
				District    string `json:"district"`
				City        string `json:"city"`
				Country     string `json:"country"`
			} `json:"properties"`
		} `json:"features"`
	}

	headers := map[string]string{
		"Accept":     "application/json",
		"User-Agent": "LiveTracking/1.0 (+poi-search)",
	}
	if !fetchJSON(ctx, s.client, s.photonBaseURL+"/api/?"+params.Encode(), headers, 2200*time.Millisecond, &payload) {
		return nil
	}

	out := make([]models.PlaceSearchResult, 0, len(payload.Features))
	for _, feat := range payload.Features {
		coords := feat.Geometry.Coordinates
		p := feat.Properties
		if len(coords) < 2 || p == nil {
			continue
		}
		lon, lat := coords[0], coords[1]
		if !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			continue
		}
		if (p.OSMKey == "highway" && p.OSMValue == "bus_stop") ||
			(p.OSMKey == "public_transport" && p.OSMValue == "platform") {
			continue
		}
		streetWithNumber := p.Street
		if p.Street != "" && p.HouseNumber != "" {
			streetWithNumber = p.Street + ", " + p.HouseNumber
		}
		primary := firstNonEmpty(strings.TrimSpace(p.Name), streetWithNumber, strings.TrimSpace(p.City), clean)
		catLabel := formatOsmCategoryIT(p.OSMKey, p.OSMValue)
		addrPart := ""
		if streetWithNumber != "" && streetWithNumber != primary {
			addrPart = streetWithNumber
		}
		cityPart := firstNonEmpty(p.City, p.Locality, p.District)
		subtitle := joinNonEmptyExcluding(" · ", primary, catLabel, addrPart, cityPart, p.Country)

		osmType := p.OSMType
		if osmType == "" {
			osmType = "N"
		}
		idSuffix := fmt.Sprintf("%.5f,%.5f", lat, lon)
		if p.OSMID != 0 {
			idSuffix = strconv.FormatInt(p.OSMID, 10)
		}

		out = append(out, models.PlaceSearchResult{
			ID:       "photon:" + osmType + ":" + idSuffix,
			Name:     primary,
			Subtitle: subtitle,
			Kind:     classifyOsmKind(p.OSMKey, p.OSMValue, strings.TrimSpace(p.Name) == "" && streetWithNumber != ""),
			Lat:      lat,
			Lon:      lon,
		})
	}
	return out
}

type nominatimHit struct {
	PlaceID     int64  `json:"place_id"`
	Lat         string `json:"lat"`
	Lon         string `json:"lon"`
	DisplayName string `json:"display_name"`
	Name        string `json:"name"`
	Category    string `json:"category"`
	Type        string `json:"type"`
	Address     *struct {
		Road          string `json:"road"`
		HouseNumber   string `json:"house_number"`
		Pedestrian    string `json:"pedestrian"`
		Neighbourhood string `json:"neighbourhood"`
		Suburb        string `json:"suburb"`
		City          string `json:"city"`
		Town          string `json:"town"`
		Village       string `json:"village"`
		Municipality  string `json:"municipality"`
		Country       string `json:"country"`
	} `json:"address"`
}

func (s *GeocodingService) fetchNominatimPlaces(
	ctx context.Context,
	clean string,
	refLat, refLon *float64,
	limit int,
) []models.PlaceSearchResult {
	params := url.Values{}
	params.Set("q", clean)
	params.Set("format", "jsonv2")
	params.Set("limit", strconv.Itoa(limit))
	params.Set("addressdetails", "1")
	params.Set("dedupe", "1")
	params.Set("accept-language", "it,en")
	if refLat != nil && refLon != nil {
		params.Set("viewbox", fmt.Sprintf("%.3f,%.3f,%.3f,%.3f", *refLon-0.8, *refLat+0.6, *refLon+0.8, *refLat-0.6))
	}

	var hits []nominatimHit
	headers := map[string]string{
		"Accept":     "application/json",
		"User-Agent": "LiveTracking/1.0 (+transit-search)",
	}
	if !fetchJSON(ctx, s.client, s.nominatimBaseURL+"/search?"+params.Encode(), headers, 2500*time.Millisecond, &hits) {
		return nil
	}

	out := make([]models.PlaceSearchResult, 0, len(hits))
	for _, hit := range hits {
		lat, errLat := strconv.ParseFloat(hit.Lat, 64)
		lon, errLon := strconv.ParseFloat(hit.Lon, 64)
		if errLat != nil || errLon != nil || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			continue
		}
		var roadName, houseNumber, cityPart, areaPart, country string
		if hit.Address != nil {
			roadName = firstNonEmpty(hit.Address.Road, hit.Address.Pedestrian)
			houseNumber = hit.Address.HouseNumber
			cityPart = firstNonEmpty(hit.Address.City, hit.Address.Town, hit.Address.Village, hit.Address.Municipality)
			areaPart = firstNonEmpty(hit.Address.Neighbourhood, hit.Address.Suburb)
			country = hit.Address.Country
		}
		streetWithNumber := roadName
		if roadName != "" && houseNumber != "" {
			streetWithNumber = roadName + ", " + houseNumber
		}
		firstDisp := strings.TrimSpace(strings.Split(hit.DisplayName, ",")[0])
		primary := firstNonEmpty(strings.TrimSpace(hit.Name), streetWithNumber, firstDisp, clean)
		catLabel := formatOsmCategoryIT(hit.Category, hit.Type)
		if streetWithNumber != "" && primary != streetWithNumber {
			areaPart = streetWithNumber
		}
		subtitle := joinNonEmptyExcluding(" · ", primary, catLabel, areaPart, cityPart, country)
		if subtitle == "" {
			parts := strings.Split(hit.DisplayName, ",")
			if len(parts) > 1 {
				end := len(parts)
				if end > 3 {
					end = 3
				}
				subtitle = strings.TrimSpace(strings.Join(parts[1:end], ","))
			}
		}

		out = append(out, models.PlaceSearchResult{
			ID:       fmt.Sprintf("osm:%d", hit.PlaceID),
			Name:     primary,
			Subtitle: subtitle,
			Kind:     classifyOsmKind(hit.Category, hit.Type, strings.TrimSpace(hit.Name) == "" && roadName != ""),
			Lat:      lat,
			Lon:      lon,
		})
	}
	return out
}

func rankAndDedupePlaces(
	places []models.PlaceSearchResult,
	clean string,
	refLat, refLon *float64,
	limit int,
) []models.PlaceSearchResult {
	qLower := strings.ToLower(clean)
	type scoredPlace struct {
		pl    models.PlaceSearchResult
		score float64
	}
	scored := make([]scoredPlace, len(places))
	for i, pl := range places {
		nLower := strings.ToLower(pl.Name)
		score := 20.0
		switch {
		case nLower == qLower:
			score = 100.0
		case strings.HasPrefix(nLower, qLower):
			score = 70.0
		case strings.Contains(nLower, qLower):
			score = 45.0
		}
		if pl.Kind == "poi" {
			score += 12.0
		}
		if refLat != nil && refLon != nil {
			distKm := geo.HaversineMeters(*refLat, *refLon, pl.Lat, pl.Lon) / 1000.0
			score -= math.Min(50.0, distKm*0.35)
		}
		scored[i] = scoredPlace{pl: pl, score: score}
	}
	sort.Slice(scored, func(i, j int) bool {
		return scored[i].score > scored[j].score
	})

	out := make([]models.PlaceSearchResult, 0, limit)
	for _, entry := range scored {
		pl := entry.pl
		dup := false
		for _, existing := range out {
			if strings.EqualFold(existing.Name, pl.Name) &&
				geo.HaversineMeters(existing.Lat, existing.Lon, pl.Lat, pl.Lon) < 160 {
				dup = true
				break
			}
		}
		if dup {
			continue
		}
		out = append(out, pl)
		if len(out) >= limit {
			break
		}
	}
	return out
}

// ReverseGeocode converts coordinates to a human-readable place/address via Nominatim with 15-minute caching.
func (s *GeocodingService) ReverseGeocode(
	ctx context.Context,
	lat, lon float64,
	labelOverride string,
) models.PlaceSearchResult {
	if ctx == nil {
		ctx = context.Background()
	}
	cacheKey := fmt.Sprintf("%.4f|%.4f", lat, lon)
	now := time.Now()
	if cached, ok := s.reverseCache.Get(cacheKey, now); ok {
		if trimmed := strings.TrimSpace(labelOverride); trimmed != "" {
			cached.Name = trimmed
		}
		return cached
	}

	defaultName := fmt.Sprintf("%.5f, %.5f", lat, lon)
	if trimmed := strings.TrimSpace(labelOverride); trimmed != "" {
		defaultName = trimmed
	}
	fallback := models.PlaceSearchResult{
		ID:       fmt.Sprintf("point:%.5f:%.5f", lat, lon),
		Name:     defaultName,
		Subtitle: "Punto selezionato sulla mappa",
		Kind:     "point",
		Lat:      lat,
		Lon:      lon,
	}

	params := url.Values{}
	params.Set("lat", strconv.FormatFloat(lat, 'f', -1, 64))
	params.Set("lon", strconv.FormatFloat(lon, 'f', -1, 64))
	params.Set("format", "jsonv2")
	params.Set("addressdetails", "1")
	params.Set("accept-language", "it,en")

	var hit nominatimHit
	headers := map[string]string{
		"Accept":     "application/json",
		"User-Agent": "LiveTracking/1.0 (+transit-reverse)",
	}
	if !fetchJSON(ctx, s.client, s.nominatimBaseURL+"/reverse?"+params.Encode(), headers, 1800*time.Millisecond, &hit) {
		return fallback
	}

	var roadName, houseNumber, cityPart, suburb, country string
	if hit.Address != nil {
		roadName = firstNonEmpty(hit.Address.Road, hit.Address.Pedestrian)
		houseNumber = hit.Address.HouseNumber
		cityPart = firstNonEmpty(hit.Address.City, hit.Address.Town, hit.Address.Village, hit.Address.Municipality)
		suburb = hit.Address.Suburb
		country = hit.Address.Country
	}
	streetWithNumber := roadName
	if roadName != "" && houseNumber != "" {
		streetWithNumber = roadName + ", " + houseNumber
	}
	firstDisp := ""
	if hit.DisplayName != "" {
		firstDisp = strings.TrimSpace(strings.Split(hit.DisplayName, ",")[0])
	}
	primary := firstNonEmpty(strings.TrimSpace(labelOverride), strings.TrimSpace(hit.Name), streetWithNumber, firstDisp, fallback.Name)

	streetOrSuburb := suburb
	if streetWithNumber != "" && streetWithNumber != primary {
		streetOrSuburb = streetWithNumber
	}
	subtitle := joinNonEmptyExcluding(", ", "", streetOrSuburb, cityPart, country)
	if subtitle == "" {
		subtitle = fallback.Subtitle
	}

	id := fallback.ID
	if hit.PlaceID != 0 {
		id = fmt.Sprintf("osm:%d", hit.PlaceID)
	}
	kind := "point"
	if streetWithNumber != "" {
		kind = "address"
	}

	resolved := models.PlaceSearchResult{
		ID:       id,
		Name:     primary,
		Subtitle: subtitle,
		Kind:     kind,
		Lat:      lat,
		Lon:      lon,
	}
	s.reverseCache.Set(cacheKey, resolved, time.Now().Add(geocodeReverseCacheTTL))
	return resolved
}

// SearchLiveVehicles searches active vehicles in the SpatialStore by callsign, route, operator, city, or ID.
func (s *GeocodingService) SearchLiveVehicles(
	st *store.SpatialStore,
	query string,
	refLat, refLon *float64,
	limit int,
) []models.VehicleRecord {
	if st == nil {
		return []models.VehicleRecord{}
	}
	if limit <= 0 {
		limit = 8
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if len(q) < 2 {
		return []models.VehicleRecord{}
	}
	tokens := strings.Fields(q)
	if len(tokens) == 0 {
		return []models.VehicleRecord{}
	}

	world := models.BoundingBox{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180}
	all := st.QueryBBox(world, nil, 100_000, "", false)

	type hit struct {
		v     models.VehicleRecord
		score float64
	}
	hits := make([]hit, 0, 16)
	for _, v := range all {
		callL := strings.ToLower(v.Callsign)
		idL := strings.ToLower(v.ID)
		var routeL, opL, cityL, originL, destL string
		if v.Meta != nil {
			routeL = strings.ToLower(v.Meta.RouteID)
			opL = strings.ToLower(v.Meta.Operator)
			cityL = strings.ToLower(v.Meta.City)
			originL = strings.ToLower(v.Meta.Origin)
			destL = strings.ToLower(v.Meta.Destination)
		}
		hay := callL + " " + routeL + " " + opL + " " + cityL + " " + originL + " " + destL + " " + idL
		allMatch := true
		for _, tok := range tokens {
			if !strings.Contains(hay, tok) {
				allMatch = false
				break
			}
		}
		if !allMatch {
			continue
		}

		score := 25.0
		switch {
		case callL == q || routeL == q:
			score = 120.0
		case strings.HasPrefix(callL, q):
			score = 80.0
		case strings.Contains(callL, tokens[0]):
			score = 50.0
		}
		if v.Type == models.VehicleTrain || v.Type == models.VehicleAircraft {
			score += 10.0
		}
		if refLat != nil && refLon != nil {
			distKm := geo.HaversineMeters(*refLat, *refLon, v.Lat, v.Lon) / 1000.0
			score -= math.Min(25.0, distKm*0.08)
		}
		hits = append(hits, hit{v: v, score: score})
	}

	sort.Slice(hits, func(i, j int) bool {
		return hits[i].score > hits[j].score
	})
	if len(hits) > limit {
		hits = hits[:limit]
	}
	out := make([]models.VehicleRecord, len(hits))
	for i := range hits {
		out[i] = hits[i].v
	}
	return out
}

func mergePlaces(local, remote []models.PlaceSearchResult, limit int) []models.PlaceSearchResult {
	merged := make([]models.PlaceSearchResult, 0, limit)
	merged = append(merged, local...)
	if len(merged) >= limit {
		return merged[:limit]
	}
	for _, r := range remote {
		dup := false
		for _, m := range merged {
			radiusM := 160.0
			if m.Kind == "city" {
				radiusM = 2500.0
			}
			if strings.EqualFold(m.Name, r.Name) && geo.HaversineMeters(m.Lat, m.Lon, r.Lat, r.Lon) < radiusM {
				dup = true
				break
			}
		}
		if !dup {
			merged = append(merged, r)
			if len(merged) >= limit {
				break
			}
		}
	}
	if len(merged) > limit {
		return merged[:limit]
	}
	return merged
}

func joinNonEmptyExcluding(sep, exclude string, parts ...string) string {
	filtered := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" && p != exclude {
			filtered = append(filtered, p)
		}
	}
	return strings.Join(filtered, sep)
}
