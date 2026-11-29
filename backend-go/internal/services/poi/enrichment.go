package poi

import (
	"container/list"
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

const (
	enrichmentUserAgent  = "GlobalTransit3D/1.0 (+https://github.com/global-transit-3d)"
	enrichmentCacheTTL   = 30 * time.Minute
	enrichmentMaxCache   = 400
	enrichmentHTTPTime   = 4500 * time.Millisecond
	enrichmentMaxBodyLen = 8 << 20
	earthRadiusMeters    = 6_371_000.0
	degToRad             = math.Pi / 180.0
	radToDeg             = 180.0 / math.Pi
)

var (
	htmlTagRe            = regexp.MustCompile(`<[^>]+>`)
	multiSpaceRe         = regexp.MustCompile(`\s+`)
	nonAlnumRe           = regexp.MustCompile(`[^a-z0-9]+`)
	meaninglessShipName  = regexp.MustCompile(`(?i)^(mmsi\s*\d+|\d+|vessel|ship|unknown|n/a|tbd)$`)
	defaultHTTPUserAgent = "LiveTracking/1.0 (+https://github.com/livetracking)"
)

// ttlLRUCache is a concurrency-safe bounded LRU cache with per-entry expiration.
type ttlLRUCache[K comparable, V any] struct {
	mu      sync.Mutex
	maxSize int
	items   map[K]*list.Element
	order   *list.List
}

type lruEntry[K comparable, V any] struct {
	key       K
	value     V
	expiresAt time.Time
}

func newTTLLRUCache[K comparable, V any](maxSize int) *ttlLRUCache[K, V] {
	if maxSize <= 0 {
		maxSize = 400
	}
	return &ttlLRUCache[K, V]{
		maxSize: maxSize,
		items:   make(map[K]*list.Element, maxSize),
		order:   list.New(),
	}
}

func (c *ttlLRUCache[K, V]) Get(key K, now time.Time) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	elem, ok := c.items[key]
	if !ok {
		var zero V
		return zero, false
	}
	entry := elem.Value.(*lruEntry[K, V])
	if !entry.expiresAt.IsZero() && now.After(entry.expiresAt) {
		c.order.Remove(elem)
		delete(c.items, key)
		var zero V
		return zero, false
	}
	c.order.MoveToFront(elem)
	return entry.value, true
}

func (c *ttlLRUCache[K, V]) GetStale(key K) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	elem, ok := c.items[key]
	if !ok {
		var zero V
		return zero, false
	}
	return elem.Value.(*lruEntry[K, V]).value, true
}

func (c *ttlLRUCache[K, V]) Set(key K, value V, expiresAt time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if elem, ok := c.items[key]; ok {
		c.order.MoveToFront(elem)
		entry := elem.Value.(*lruEntry[K, V])
		entry.value = value
		entry.expiresAt = expiresAt
		return
	}
	if c.order.Len() >= c.maxSize {
		oldest := c.order.Back()
		if oldest != nil {
			c.order.Remove(oldest)
			delete(c.items, oldest.Value.(*lruEntry[K, V]).key)
		}
	}
	elem := c.order.PushFront(&lruEntry[K, V]{
		key:       key,
		value:     value,
		expiresAt: expiresAt,
	})
	c.items[key] = elem
}

func newDefaultHTTPClient(timeout time.Duration) *http.Client {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	return &http.Client{Timeout: timeout}
}

func doFetchBytes(
	ctx context.Context,
	client *http.Client,
	method string,
	targetURL string,
	headers map[string]string,
	body io.Reader,
	timeout time.Duration,
	maxBytes int64,
) (int, http.Header, []byte, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if client == nil {
		client = newDefaultHTTPClient(timeout)
	}
	if timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	}
	req, err := http.NewRequestWithContext(ctx, method, targetURL, body)
	if err != nil {
		return 0, nil, nil, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, nil, err
	}
	defer resp.Body.Close()

	if maxBytes <= 0 {
		maxBytes = enrichmentMaxBodyLen
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes))
	if err != nil {
		return resp.StatusCode, resp.Header, nil, err
	}
	return resp.StatusCode, resp.Header, raw, nil
}

func fetchJSON(
	ctx context.Context,
	client *http.Client,
	targetURL string,
	headers map[string]string,
	timeout time.Duration,
	dest any,
) bool {
	if headers == nil {
		headers = map[string]string{
			"Accept":     "application/json",
			"User-Agent": enrichmentUserAgent,
		}
	}
	status, _, raw, err := doFetchBytes(ctx, client, http.MethodGet, targetURL, headers, nil, timeout, enrichmentMaxBodyLen)
	if err != nil || status < 200 || status >= 300 {
		return false
	}
	return json.Unmarshal(raw, dest) == nil
}

// InterpolateGreatCircle computes spherical linear interpolation points along a great-circle arc.
func InterpolateGreatCircle(lat1Deg, lon1Deg, lat2Deg, lon2Deg float64, segments int) []models.CoordPair {
	if segments <= 0 {
		segments = 32
	}
	lat1 := lat1Deg * degToRad
	lon1 := lon1Deg * degToRad
	lat2 := lat2Deg * degToRad
	lon2 := lon2Deg * degToRad

	x1 := math.Cos(lat1) * math.Cos(lon1)
	y1 := math.Cos(lat1) * math.Sin(lon1)
	z1 := math.Sin(lat1)

	x2 := math.Cos(lat2) * math.Cos(lon2)
	y2 := math.Cos(lat2) * math.Sin(lon2)
	z2 := math.Sin(lat2)

	dot := geo.Clamp(x1*x2+y1*y2+z1*z2, -1.0, 1.0)
	omega := math.Acos(dot)
	if omega < 1e-5 {
		return []models.CoordPair{{lat1Deg, lon1Deg}, {lat2Deg, lon2Deg}}
	}

	sinOmega := math.Sin(omega)
	steps := segments
	if steps < 2 {
		steps = 2
	}
	points := make([]models.CoordPair, 0, steps+1)
	for i := 0; i <= steps; i++ {
		f := float64(i) / float64(steps)
		a := math.Sin((1-f)*omega) / sinOmega
		b := math.Sin(f*omega) / sinOmega
		x := a*x1 + b*x2
		y := a*y1 + b*y2
		z := a*z1 + b*z2

		lat := math.Atan2(z, math.Sqrt(x*x+y*y)) * radToDeg
		lon := math.Atan2(y, x) * radToDeg
		points = append(points, models.CoordPair{lat, lon})
	}
	return points
}

func projectForwardPoint(latDeg, lonDeg, headingDeg, distanceMeters float64) models.CoordPair {
	angularDist := distanceMeters / earthRadiusMeters
	lat1 := latDeg * degToRad
	lon1 := lonDeg * degToRad
	brng := headingDeg * degToRad

	sinLat1 := math.Sin(lat1)
	cosLat1 := math.Cos(lat1)
	sinAd := math.Sin(angularDist)
	cosAd := math.Cos(angularDist)

	lat2 := math.Asin(geo.Clamp(sinLat1*cosAd+cosLat1*sinAd*math.Cos(brng), -1.0, 1.0))
	lon2 := lon1 + math.Atan2(math.Sin(brng)*sinAd*cosLat1, cosAd-sinLat1*math.Sin(lat2))

	wLon := geo.NormalizeLon(lon2 * radToDeg)
	return models.CoordPair{lat2 * radToDeg, wLon}
}

type rawAirframeData struct {
	manufacturer  string
	model         string
	registration  string
	owner         string
	country       string
	photoURL      string
	photoThumbURL string
	photoAuthor   string
	photoLink     string
	photos        []models.MediaPhoto
}

type rawCallsignRoute struct {
	airline      string
	callsignIATA string
	callsignICAO string
	origin       *models.FlightAirportInfo
	destination  *models.FlightAirportInfo
}

// FlightEnrichmentOption configures a FlightEnrichmentService instance.
type FlightEnrichmentOption func(*FlightEnrichmentService)

// WithFlightEnabled toggles external API calls for flight enrichment.
func WithFlightEnabled(enabled bool) FlightEnrichmentOption {
	return func(s *FlightEnrichmentService) {
		s.enabled = enabled
	}
}

// WithFlightHTTPClient sets a custom HTTP client for FlightEnrichmentService.
func WithFlightHTTPClient(client *http.Client) FlightEnrichmentOption {
	return func(s *FlightEnrichmentService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithFlightBaseURLs overrides upstream endpoints (intended for unit tests).
func WithFlightBaseURLs(adsbBase, planespottersBase, hexdbBase string) FlightEnrichmentOption {
	return func(s *FlightEnrichmentService) {
		if adsbBase != "" {
			s.adsbBaseURL = strings.TrimRight(adsbBase, "/")
		}
		if planespottersBase != "" {
			s.planespottersBaseURL = strings.TrimRight(planespottersBase, "/")
		}
		if hexdbBase != "" {
			s.hexdbBaseURL = strings.TrimRight(hexdbBase, "/")
		}
	}
}

// FlightEnrichmentService enriches aircraft positions with airframe metadata, photos, and origin/destination routes.
type FlightEnrichmentService struct {
	client               *http.Client
	enabled              bool
	adsbBaseURL          string
	planespottersBaseURL string
	hexdbBaseURL         string
	airframeCache        *ttlLRUCache[string, rawAirframeData]
	routeCache           *ttlLRUCache[string, rawCallsignRoute]
	airportCache         *ttlLRUCache[string, *models.FlightAirportInfo]
}

// NewFlightEnrichmentService constructs a FlightEnrichmentService with bounded TTL caches.
func NewFlightEnrichmentService(opts ...FlightEnrichmentOption) *FlightEnrichmentService {
	s := &FlightEnrichmentService{
		client:               newDefaultHTTPClient(enrichmentHTTPTime),
		enabled:              true,
		adsbBaseURL:          "https://api.adsbdb.com",
		planespottersBaseURL: "https://api.planespotters.net",
		hexdbBaseURL:         "https://hexdb.io",
		airframeCache:        newTTLLRUCache[string, rawAirframeData](enrichmentMaxCache),
		routeCache:           newTTLLRUCache[string, rawCallsignRoute](enrichmentMaxCache),
		airportCache:         newTTLLRUCache[string, *models.FlightAirportInfo](enrichmentMaxCache),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// BuildEnrichedFlightRoute resolves flight metadata, airport pairs, and great-circle or projected geometry.
func (s *FlightEnrichmentService) BuildEnrichedFlightRoute(
	ctx context.Context,
	vehicle models.VehicleRecord,
	trail []models.CoordPair,
) models.VehicleRouteDetails {
	if ctx == nil {
		ctx = context.Background()
	}
	var hex string
	if strings.HasPrefix(vehicle.ID, "air:") {
		hex = strings.ToLower(strings.TrimSpace(vehicle.ID[4:]))
	}
	cleanCallsign := strings.ToUpper(multiSpaceRe.ReplaceAllString(strings.TrimSpace(vehicle.Callsign), ""))
	regUpper := ""
	if vehicle.Meta != nil {
		regUpper = strings.ToUpper(strings.TrimSpace(vehicle.Meta.Registration))
	}
	isLikelyCallsign := len(cleanCallsign) >= 4 &&
		cleanCallsign != strings.ToUpper(hex) &&
		cleanCallsign != regUpper

	var airframe rawAirframeData
	var routeData rawCallsignRoute
	if s.enabled {
		var wg sync.WaitGroup
		if hex != "" {
			wg.Add(1)
			go func() {
				defer wg.Done()
				airframe = s.lookupAirframe(ctx, hex)
			}()
		}
		if isLikelyCallsign {
			wg.Add(1)
			go func() {
				defer wg.Done()
				routeData = s.lookupCallsignRoute(ctx, cleanCallsign)
			}()
		}
		wg.Wait()
	}

	origin := routeData.origin
	destination := routeData.destination

	shape := []models.CoordPair{}
	projectedPath := []models.CoordPair{}
	var totalDistanceKm *float64
	var flownDistanceKm *float64
	var remainingDistanceKm *float64
	var progressPct *float64
	var estimatedArrivalMs *int64

	if origin != nil && destination != nil {
		dOriginM := geo.HaversineMeters(origin.Lat, origin.Lon, vehicle.Lat, vehicle.Lon)
		dDestM := geo.HaversineMeters(vehicle.Lat, vehicle.Lon, destination.Lat, destination.Lon)
		totalM := math.Max(1000, dOriginM+dDestM)

		flown := math.Round(dOriginM / 1000.0)
		remaining := math.Round(dDestM / 1000.0)
		total := math.Round(totalM / 1000.0)
		pct := geo.Clamp(math.Round((dOriginM/totalM)*100.0), 1, 99)

		flownDistanceKm = &flown
		remainingDistanceKm = &remaining
		totalDistanceKm = &total
		progressPct = &pct

		if vehicle.Speed > 25 && dDestM > 1000 {
			eta := time.Now().UnixMilli() + int64(math.Round((dDestM/vehicle.Speed)*1000.0))
			estimatedArrivalMs = &eta
		}

		if len(trail) >= 2 {
			firstTrail := trail[0]
			preTrailArc := InterpolateGreatCircle(origin.Lat, origin.Lon, firstTrail[0], firstTrail[1], 24)
			if len(preTrailArc) > 0 {
				shape = append(shape, preTrailArc[:len(preTrailArc)-1]...)
			}
			shape = append(shape, trail...)
			shape = append(shape, models.CoordPair{vehicle.Lat, vehicle.Lon})
		} else {
			shape = InterpolateGreatCircle(origin.Lat, origin.Lon, vehicle.Lat, vehicle.Lon, 28)
		}

		projectedPath = InterpolateGreatCircle(vehicle.Lat, vehicle.Lon, destination.Lat, destination.Lon, 28)
	} else if vehicle.Speed > 2 {
		projectedPath = []models.CoordPair{
			{vehicle.Lat, vehicle.Lon},
			projectForwardPoint(vehicle.Lat, vehicle.Lon, vehicle.Heading, 42_500),
			projectForwardPoint(vehicle.Lat, vehicle.Lon, vehicle.Heading, 85_000),
		}
	}

	modelParts := strings.TrimSpace(strings.TrimSpace(airframe.manufacturer) + " " + strings.TrimSpace(airframe.model))
	if modelParts == "" && vehicle.Meta != nil {
		modelParts = vehicle.Meta.AircraftType
	}
	airline := routeData.airline
	if airline == "" {
		airline = airframe.owner
	}
	callsignICAO := routeData.callsignICAO
	if callsignICAO == "" {
		callsignICAO = cleanCallsign
	}
	reg := airframe.registration
	if reg == "" && vehicle.Meta != nil {
		reg = vehicle.Meta.Registration
	}
	country := airframe.country
	if country == "" && vehicle.Meta != nil {
		country = vehicle.Meta.Origin
	}

	flightInfo := &models.AircraftFlightInfo{
		Airline:             airline,
		CallsignIATA:        routeData.callsignIATA,
		CallsignICAO:        callsignICAO,
		AircraftModel:       modelParts,
		Manufacturer:        airframe.manufacturer,
		Registration:        reg,
		Country:             country,
		Owner:               airframe.owner,
		PhotoURL:            airframe.photoURL,
		PhotoThumbURL:       airframe.photoThumbURL,
		PhotoAuthor:         airframe.photoAuthor,
		PhotoLink:           airframe.photoLink,
		Photos:              airframe.photos,
		OriginAirport:       origin,
		DestinationAirport:  destination,
		TotalDistanceKm:     totalDistanceKm,
		FlownDistanceKm:     flownDistanceKm,
		RemainingDistanceKm: remainingDistanceKm,
		ProgressPct:         progressPct,
		EstimatedArrivalMs:  estimatedArrivalMs,
	}

	var destLabel string
	var routeLongName string
	source := "trail"
	if origin != nil && destination != nil {
		origCode := firstNonEmpty(origin.IATA, origin.ICAO, origin.City, origin.Name)
		destCode := firstNonEmpty(destination.IATA, destination.ICAO, destination.City, destination.Name)
		destLabel = origCode + " → " + destCode
		routeLongName = origin.Name + " → " + destination.Name
		source = "flight"
	}

	routeShort := routeData.callsignIATA
	if routeShort == "" {
		routeShort = vehicle.Callsign
	}

	safeTrail := trail
	if safeTrail == nil {
		safeTrail = []models.CoordPair{}
	}

	return models.VehicleRouteDetails{
		VehicleID:      vehicle.ID,
		RouteShortName: routeShort,
		RouteLongName:  routeLongName,
		Destination:    destLabel,
		PreviousStops:  []models.RouteStopInfo{},
		UpcomingStops:  []models.RouteStopInfo{},
		AllStops:       []models.RouteStopInfo{},
		Shape:          shape,
		Trail:          safeTrail,
		ProjectedPath:  projectedPath,
		FlightInfo:     flightInfo,
		Source:         source,
	}
}

func (s *FlightEnrichmentService) lookupAirframe(ctx context.Context, hex string) rawAirframeData {
	now := time.Now()
	if cached, ok := s.airframeCache.Get(hex, now); ok {
		return cached
	}

	type adsbResp struct {
		Response struct {
			Aircraft struct {
				Manufacturer             string `json:"manufacturer"`
				Type                     string `json:"type"`
				ICAOType                 string `json:"icao_type"`
				Registration             string `json:"registration"`
				RegisteredOwner          string `json:"registered_owner"`
				RegisteredOwnerCountry   string `json:"registered_owner_country_name"`
				URLPhoto                 string `json:"url_photo"`
				URLPhotoThumbnail        string `json:"url_photo_thumbnail"`
			} `json:"aircraft"`
		} `json:"response"`
	}
	type psResp struct {
		Photos []struct {
			Thumbnail      struct{ Src string `json:"src"` } `json:"thumbnail"`
			ThumbnailLarge struct{ Src string `json:"src"` } `json:"thumbnail_large"`
			Photographer   string                            `json:"photographer"`
			Link           string                            `json:"link"`
		} `json:"photos"`
	}

	var adsb adsbResp
	var adsbOK bool
	var ps psResp
	var psOK bool

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		adsbOK = fetchJSON(ctx, s.client, s.adsbBaseURL+"/v0/aircraft/"+url.PathEscape(hex), nil, enrichmentHTTPTime, &adsb)
	}()
	go func() {
		defer wg.Done()
		psOK = fetchJSON(ctx, s.client, s.planespottersBaseURL+"/pub/photos/hex/"+url.PathEscape(hex), nil, enrichmentHTTPTime, &ps)
	}()
	wg.Wait()

	result := rawAirframeData{}
	if adsbOK {
		ac := adsb.Response.Aircraft
		result.manufacturer = ac.Manufacturer
		if ac.Type != "" {
			result.model = ac.Type
		} else {
			result.model = ac.ICAOType
		}
		result.registration = ac.Registration
		result.owner = ac.RegisteredOwner
		result.country = ac.RegisteredOwnerCountry
		result.photoURL = ac.URLPhoto
		result.photoThumbURL = ac.URLPhotoThumbnail
	}

	if psOK && len(ps.Photos) > 0 {
		collected := make([]models.MediaPhoto, 0, 5)
		seenURL := make(map[string]struct{}, 5)
		for _, item := range ps.Photos {
			largeSrc := item.ThumbnailLarge.Src
			if largeSrc == "" {
				largeSrc = item.Thumbnail.Src
			}
			if largeSrc == "" {
				continue
			}
			if _, dup := seenURL[largeSrc]; dup {
				continue
			}
			seenURL[largeSrc] = struct{}{}
			thumb := item.Thumbnail.Src
			if thumb == "" {
				thumb = largeSrc
			}
			collected = append(collected, models.MediaPhoto{
				URL:      largeSrc,
				ThumbURL: thumb,
				Author:   item.Photographer,
				Link:     item.Link,
			})
			if len(collected) >= 5 {
				break
			}
		}
		if result.photoURL != "" {
			if _, dup := seenURL[result.photoURL]; !dup {
				thumb := result.photoThumbURL
				if thumb == "" {
					thumb = result.photoURL
				}
				collected = append(collected, models.MediaPhoto{
					URL:      result.photoURL,
					ThumbURL: thumb,
				})
			}
		}
		if len(collected) > 0 {
			result.photos = collected
			if result.photoURL == "" {
				result.photoURL = collected[0].URL
				result.photoThumbURL = collected[0].ThumbURL
				result.photoAuthor = collected[0].Author
				result.photoLink = collected[0].Link
			}
		}
	}

	s.airframeCache.Set(hex, result, now.Add(enrichmentCacheTTL))
	return result
}

func (s *FlightEnrichmentService) lookupCallsignRoute(ctx context.Context, callsign string) rawCallsignRoute {
	now := time.Now()
	if cached, ok := s.routeCache.Get(callsign, now); ok {
		return cached
	}

	type adsbAirportRaw struct {
		IATACode     string   `json:"iata_code"`
		ICAOCode     string   `json:"icao_code"`
		Name         string   `json:"name"`
		Municipality string   `json:"municipality"`
		CountryName  string   `json:"country_name"`
		Latitude     *float64 `json:"latitude"`
		Longitude    *float64 `json:"longitude"`
	}
	type adsbCallsignResp struct {
		Response struct {
			FlightRoute struct {
				CallsignIATA string `json:"callsign_iata"`
				CallsignICAO string `json:"callsign_icao"`
				Airline      struct {
					Name string `json:"name"`
				} `json:"airline"`
				Origin      *adsbAirportRaw `json:"origin"`
				Destination *adsbAirportRaw `json:"destination"`
			} `json:"flightroute"`
		} `json:"response"`
	}

	parseAirport := func(raw *adsbAirportRaw) *models.FlightAirportInfo {
		if raw == nil || raw.Latitude == nil || raw.Longitude == nil {
			return nil
		}
		if !geo.IsFinite(*raw.Latitude) || !geo.IsFinite(*raw.Longitude) {
			return nil
		}
		name := raw.Name
		if name == "" {
			name = "Aeroporto"
		}
		return &models.FlightAirportInfo{
			IATA:    raw.IATACode,
			ICAO:    raw.ICAOCode,
			Name:    name,
			City:    raw.Municipality,
			Country: raw.CountryName,
			Lat:     *raw.Latitude,
			Lon:     *raw.Longitude,
		}
	}

	result := rawCallsignRoute{}
	var adsb adsbCallsignResp
	if fetchJSON(ctx, s.client, s.adsbBaseURL+"/v0/callsign/"+url.PathEscape(callsign), nil, enrichmentHTTPTime, &adsb) {
		fr := adsb.Response.FlightRoute
		result.airline = fr.Airline.Name
		result.callsignIATA = fr.CallsignIATA
		result.callsignICAO = fr.CallsignICAO
		result.origin = parseAirport(fr.Origin)
		result.destination = parseAirport(fr.Destination)
	}

	if result.origin == nil || result.destination == nil {
		var hexRoute struct {
			Route string `json:"route"`
		}
		if fetchJSON(ctx, s.client, s.hexdbBaseURL+"/api/v1/route/icao/"+url.PathEscape(callsign), nil, enrichmentHTTPTime, &hexRoute) && strings.Contains(hexRoute.Route, "-") {
			rawParts := strings.Split(hexRoute.Route, "-")
			parts := make([]string, 0, len(rawParts))
			for _, p := range rawParts {
				if trimmed := strings.ToUpper(strings.TrimSpace(p)); trimmed != "" {
					parts = append(parts, trimmed)
				}
			}
			if len(parts) >= 2 {
				origCode, destCode := parts[0], parts[len(parts)-1]
				var origAp, destAp *models.FlightAirportInfo
				var wg sync.WaitGroup
				wg.Add(2)
				go func() {
					defer wg.Done()
					origAp = s.lookupHexDBAirport(ctx, origCode)
				}()
				go func() {
					defer wg.Done()
					destAp = s.lookupHexDBAirport(ctx, destCode)
				}()
				wg.Wait()
				if origAp != nil {
					result.origin = origAp
				}
				if destAp != nil {
					result.destination = destAp
				}
			}
		}
	}

	s.routeCache.Set(callsign, result, now.Add(enrichmentCacheTTL))
	return result
}

func (s *FlightEnrichmentService) lookupHexDBAirport(ctx context.Context, icao string) *models.FlightAirportInfo {
	now := time.Now()
	if cached, ok := s.airportCache.Get(icao, now); ok {
		return cached
	}

	var raw struct {
		IATA        string  `json:"iata"`
		ICAO        string  `json:"icao"`
		Airport     string  `json:"airport"`
		RegionName  string  `json:"region_name"`
		CountryCode string  `json:"country_code"`
		Latitude    any     `json:"latitude"`
		Longitude   any     `json:"longitude"`
	}
	var parsed *models.FlightAirportInfo
	if fetchJSON(ctx, s.client, s.hexdbBaseURL+"/api/v1/airport/icao/"+url.PathEscape(icao), nil, enrichmentHTTPTime, &raw) {
		lat, okLat := toFloat64(raw.Latitude)
		lon, okLon := toFloat64(raw.Longitude)
		if okLat && okLon {
			code := raw.ICAO
			if code == "" {
				code = icao
			}
			name := raw.Airport
			if name == "" {
				name = icao
			}
			parsed = &models.FlightAirportInfo{
				IATA:    raw.IATA,
				ICAO:    code,
				Name:    name,
				City:    raw.RegionName,
				Country: raw.CountryCode,
				Lat:     lat,
				Lon:     lon,
			}
		}
	}

	s.airportCache.Set(icao, parsed, now.Add(enrichmentCacheTTL*4))
	return parsed
}

// ClassifyAISShipType maps an AIS vessel type code to a readable Italian label.
func ClassifyAISShipType(code *int) string {
	if code == nil {
		return ""
	}
	c := *code
	switch {
	case c >= 60 && c <= 69:
		return "Nave Passeggeri / Traghetto"
	case c >= 70 && c <= 79:
		return "Nave Cargo / Portacontainer"
	case c >= 80 && c <= 89:
		return "Petroliera / Chimichiera"
	case c == 30:
		return "Peschereccio"
	case c == 31 || c == 32 || c == 52:
		return "Rimorchiatore"
	case c == 36:
		return "Barca a Vela"
	case c == 37:
		return "Yacht / Diporto"
	case c >= 40 && c <= 49:
		return "Aliscafo / Mezzo Veloce"
	case c >= 50 && c <= 59:
		return "Unità Speciale / Servizio"
	default:
		return ""
	}
}

func normalizeShipTitle(raw string) string {
	nfd := norm.NFD.String(raw)
	var b strings.Builder
	b.Grow(len(nfd))
	for _, r := range nfd {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	cleaned := nonAlnumRe.ReplaceAllString(b.String(), " ")
	return strings.TrimSpace(cleaned)
}

func isMeaningfulShipName(name string) bool {
	trimmed := strings.TrimSpace(name)
	if len(trimmed) < 3 {
		return false
	}
	return !meaninglessShipName.MatchString(trimmed)
}

func stripHTMLTags(raw string) string {
	if raw == "" {
		return ""
	}
	cleaned := htmlTagRe.ReplaceAllString(raw, "")
	cleaned = strings.TrimSpace(multiSpaceRe.ReplaceAllString(cleaned, " "))
	if cleaned == "" {
		return ""
	}
	runes := []rune(cleaned)
	if len(runes) > 64 {
		return string(runes[:64])
	}
	return cleaned
}

// ShipEnrichmentOption configures a ShipEnrichmentService instance.
type ShipEnrichmentOption func(*ShipEnrichmentService)

// WithShipEnabled toggles external API calls for ship enrichment.
func WithShipEnabled(enabled bool) ShipEnrichmentOption {
	return func(s *ShipEnrichmentService) {
		s.enabled = enabled
	}
}

// WithShipHTTPClient sets a custom HTTP client for ShipEnrichmentService.
func WithShipHTTPClient(client *http.Client) ShipEnrichmentOption {
	return func(s *ShipEnrichmentService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithShipBaseURLs overrides upstream endpoints (intended for unit tests).
func WithShipBaseURLs(openWatersBase, commonsBase string) ShipEnrichmentOption {
	return func(s *ShipEnrichmentService) {
		if openWatersBase != "" {
			s.openWatersBaseURL = strings.TrimRight(openWatersBase, "/")
		}
		if commonsBase != "" {
			s.commonsBaseURL = strings.TrimRight(commonsBase, "/")
		}
	}
}

// ShipEnrichmentService enriches ship positions with OpenWaters AIS metadata and Wikimedia Commons photos.
type ShipEnrichmentService struct {
	client            *http.Client
	enabled           bool
	openWatersBaseURL string
	commonsBaseURL    string
	cache             *ttlLRUCache[string, models.ShipInfo]
	inFlightMu        sync.Mutex
	inFlight          map[string]*inFlightShipLookup
}

type inFlightShipLookup struct {
	done   chan struct{}
	result models.ShipInfo
}

// NewShipEnrichmentService constructs a ShipEnrichmentService with bounded LRU caching.
func NewShipEnrichmentService(opts ...ShipEnrichmentOption) *ShipEnrichmentService {
	s := &ShipEnrichmentService{
		client:            newDefaultHTTPClient(enrichmentHTTPTime),
		enabled:           true,
		openWatersBaseURL: "https://ais.openwaters.io",
		commonsBaseURL:    "https://commons.wikimedia.org",
		cache:             newTTLLRUCache[string, models.ShipInfo](enrichmentMaxCache),
		inFlight:          make(map[string]*inFlightShipLookup),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// BuildEnrichedShipRoute builds ship route details with projected heading path and AIS/photo enrichment.
func (s *ShipEnrichmentService) BuildEnrichedShipRoute(
	ctx context.Context,
	vehicle models.VehicleRecord,
	trail []models.CoordPair,
) models.VehicleRouteDetails {
	if ctx == nil {
		ctx = context.Background()
	}
	projectedPath := []models.CoordPair{}
	if vehicle.Speed > 0.5 {
		projectedPath = []models.CoordPair{
			{vehicle.Lat, vehicle.Lon},
			projectForwardPoint(vehicle.Lat, vehicle.Lon, vehicle.Heading, 4_000),
			projectForwardPoint(vehicle.Lat, vehicle.Lon, vehicle.Heading, 8_000),
		}
	}

	var mmsi, metaDest, metaOp, metaRoute, metaOrigin string
	if vehicle.Meta != nil {
		mmsi = vehicle.Meta.MMSI
		metaDest = vehicle.Meta.Destination
		metaOp = vehicle.Meta.Operator
		metaRoute = vehicle.Meta.RouteID
		metaOrigin = vehicle.Meta.Origin
	}
	if mmsi == "" && strings.HasPrefix(vehicle.ID, "ship:") {
		mmsi = vehicle.ID[5:]
	}

	cacheKey := "name:" + vehicle.Callsign
	if mmsi != "" {
		cacheKey = "mmsi:" + mmsi
	}

	var shipInfo models.ShipInfo
	if s.enabled {
		shipInfo = s.lookupShipDetails(ctx, cacheKey, mmsi, vehicle.Callsign, metaDest, metaOp)
	} else {
		shipInfo = models.ShipInfo{
			MMSI:        mmsi,
			Destination: metaDest,
			Operator:    metaOp,
		}
	}

	dest := shipInfo.Destination
	if dest == "" {
		dest = metaDest
	}
	if dest == "" && metaOrigin != "" {
		dest = "Origine: " + metaOrigin
	}

	safeTrail := trail
	if safeTrail == nil {
		safeTrail = []models.CoordPair{}
	}

	return models.VehicleRouteDetails{
		VehicleID:      vehicle.ID,
		RouteShortName: metaRoute,
		Destination:    dest,
		PreviousStops:  []models.RouteStopInfo{},
		UpcomingStops:  []models.RouteStopInfo{},
		AllStops:       []models.RouteStopInfo{},
		Shape:          []models.CoordPair{},
		Trail:          safeTrail,
		ProjectedPath:  projectedPath,
		ShipInfo:       &shipInfo,
		Source:         "trail",
	}
}

// EnrichExistingRoute adds ShipInfo to a resolved transit/GTFS ship route if missing.
func (s *ShipEnrichmentService) EnrichExistingRoute(
	ctx context.Context,
	vehicle models.VehicleRecord,
	details models.VehicleRouteDetails,
) models.VehicleRouteDetails {
	if ctx == nil {
		ctx = context.Background()
	}
	if vehicle.Type != models.VehicleShip || details.ShipInfo != nil || !s.enabled {
		return details
	}
	isVaporetto := strings.HasPrefix(vehicle.ID, "venezia-vaporetti:") ||
		strings.Contains(strings.ToLower(vehicle.Callsign), "vaporetto")

	var mmsi, metaOp string
	if vehicle.Meta != nil {
		mmsi = vehicle.Meta.MMSI
		metaOp = vehicle.Meta.Operator
	}
	cacheKey := "name:" + firstNonEmpty(mmsi, vehicle.Callsign)
	queryName := vehicle.Callsign
	if isVaporetto {
		cacheKey = "vaporetto:actv"
		queryName = "Vaporetto ACTV Venezia"
	}
	info := s.lookupShipDetails(ctx, cacheKey, mmsi, queryName, details.Destination, metaOp)
	details.ShipInfo = &info
	return details
}

var numericMMSIRe = regexp.MustCompile(`^\d{7,10}$`)

func (s *ShipEnrichmentService) lookupShipDetails(
	ctx context.Context,
	cacheKey, mmsi, shipName, destination, operator string,
) models.ShipInfo {
	now := time.Now()
	if cached, ok := s.cache.Get(cacheKey, now); ok {
		return cached
	}

	s.inFlightMu.Lock()
	if existing, ok := s.inFlight[cacheKey]; ok {
		s.inFlightMu.Unlock()
		select {
		case <-existing.done:
			return existing.result
		case <-ctx.Done():
			return models.ShipInfo{MMSI: mmsi, Destination: destination, Operator: operator}
		}
	}
	flight := &inFlightShipLookup{done: make(chan struct{})}
	s.inFlight[cacheKey] = flight
	s.inFlightMu.Unlock()

	defer func() {
		s.inFlightMu.Lock()
		delete(s.inFlight, cacheKey)
		s.inFlightMu.Unlock()
		close(flight.done)
	}()

	info := models.ShipInfo{
		MMSI:        mmsi,
		Destination: destination,
		Operator:    operator,
	}
	resolvedName := shipName

	if mmsi != "" && numericMMSIRe.MatchString(mmsi) {
		var ow struct {
			Properties struct {
				Name        string   `json:"name"`
				IMO         *int     `json:"imo"`
				Callsign    string   `json:"callsign"`
				Destination string   `json:"destination"`
				ETA         string   `json:"eta"`
				Flag        string   `json:"flag"`
				Length      *float64 `json:"length"`
				Beam        *float64 `json:"beam"`
				Draught     *float64 `json:"draught"`
				Type        *int     `json:"type"`
			} `json:"properties"`
		}
		if fetchJSON(ctx, s.client, s.openWatersBaseURL+"/v1/vessels/"+url.PathEscape(mmsi), nil, enrichmentHTTPTime, &ow) {
			p := ow.Properties
			if isMeaningfulShipName(p.Name) {
				resolvedName = strings.TrimSpace(p.Name)
			}
			if p.IMO != nil && *p.IMO > 0 {
				imo := *p.IMO
				info.IMO = &imo
			}
			if cs := strings.TrimSpace(p.Callsign); cs != "" {
				info.Callsign = cs
			}
			if dst := strings.TrimSpace(p.Destination); dst != "" {
				info.Destination = dst
			}
			if eta := strings.TrimSpace(p.ETA); eta != "" {
				info.ETA = eta
			}
			if fl := strings.TrimSpace(p.Flag); fl != "" {
				info.Flag = fl
			}
			if p.Length != nil && *p.Length > 0 {
				l := math.Round(*p.Length)
				info.LengthM = &l
			}
			if p.Beam != nil && *p.Beam > 0 {
				b := math.Round(*p.Beam)
				info.BeamM = &b
			}
			if p.Draught != nil && *p.Draught > 0 {
				d := math.Round(*p.Draught*10.0) / 10.0
				info.DraughtM = &d
			}
			if p.Type != nil {
				info.ShipTypeName = ClassifyAISShipType(p.Type)
			}
		}
	}

	type photoQuery struct {
		search      string
		verifyToken string
	}
	var queries []photoQuery
	if info.IMO != nil {
		imoStr := strconv.Itoa(*info.IMO)
		queries = append(queries, photoQuery{
			search:      `"IMO ` + imoStr + `"`,
			verifyToken: imoStr,
		})
	}
	if isMeaningfulShipName(resolvedName) {
		clean := strings.TrimSpace(resolvedName)
		var normTokens []string
		for _, tok := range strings.Split(normalizeShipTitle(clean), " ") {
			if len(tok) >= 3 {
				normTokens = append(normTokens, tok)
			}
		}
		if len(normTokens) > 0 {
			queries = append(queries, photoQuery{
				search:      `"` + clean + `" (ship OR vessel OR ferry OR tanker OR boat OR vaporetto)`,
				verifyToken: normTokens[0],
			})
		}
	}

	for _, q := range queries {
		photos := s.searchWikimediaPhotos(ctx, q.search, resolvedName, q.verifyToken)
		if len(photos) > 0 {
			info.Photos = photos
			info.PhotoURL = photos[0].URL
			info.PhotoThumbURL = photos[0].ThumbURL
			info.PhotoAuthor = photos[0].Author
			info.PhotoLink = photos[0].Link
			break
		}
	}

	s.cache.Set(cacheKey, info, time.Now().Add(enrichmentCacheTTL))
	flight.result = info
	return info
}

func (s *ShipEnrichmentService) searchWikimediaPhotos(
	ctx context.Context,
	query, shipName, verifyToken string,
) []models.MediaPhoto {
	params := url.Values{}
	params.Set("action", "query")
	params.Set("generator", "search")
	params.Set("gsrsearch", query)
	params.Set("gsrnamespace", "6")
	params.Set("gsrlimit", "6")
	params.Set("prop", "imageinfo")
	params.Set("iiprop", "url|mime|extmetadata")
	params.Set("iiurlwidth", "720")
	params.Set("format", "json")

	var resp struct {
		Query struct {
			Pages map[string]struct {
				Title     string `json:"title"`
				ImageInfo []struct {
					URL            string `json:"url"`
					ThumbURL       string `json:"thumburl"`
					DescriptionURL string `json:"descriptionurl"`
					Mime           string `json:"mime"`
					ExtMetadata    struct {
						Artist      struct{ Value string `json:"value"` } `json:"Artist"`
						Attribution struct{ Value string `json:"value"` } `json:"Attribution"`
					} `json:"extmetadata"`
				} `json:"imageinfo"`
			} `json:"pages"`
		} `json:"query"`
	}

	if !fetchJSON(ctx, s.client, s.commonsBaseURL+"/w/api.php?"+params.Encode(), nil, enrichmentHTTPTime, &resp) {
		return nil
	}
	if len(resp.Query.Pages) == 0 {
		return nil
	}

	var expectedWords []string
	if shipName != "" {
		for _, w := range strings.Split(normalizeShipTitle(shipName), " ") {
			if len(w) >= 3 && w != "actv" && w != "venezia" {
				expectedWords = append(expectedWords, w)
			}
		}
	}

	results := make([]models.MediaPhoto, 0, 5)
	seen := make(map[string]struct{}, 5)
	verifyLower := strings.ToLower(verifyToken)

	for _, page := range resp.Query.Pages {
		if len(page.ImageInfo) == 0 {
			continue
		}
		info := page.ImageInfo[0]
		if !strings.HasPrefix(info.Mime, "image/") || strings.Contains(info.Mime, "svg") {
			continue
		}
		thumbURL := info.ThumbURL
		if thumbURL == "" {
			thumbURL = info.URL
		}
		if thumbURL == "" {
			continue
		}

		normTitle := normalizeShipTitle(page.Title)
		hasVerifyToken := verifyLower != "" && strings.Contains(normTitle, verifyLower)
		wordHits := 1
		if len(expectedWords) > 0 {
			wordHits = 0
			for _, w := range expectedWords {
				if strings.Contains(normTitle, w) {
					wordHits++
				}
			}
		}
		minHits := 2
		if len(expectedWords) < minHits {
			minHits = len(expectedWords)
		}
		if !hasVerifyToken && wordHits < minHits {
			continue
		}

		if _, dup := seen[thumbURL]; dup {
			continue
		}
		seen[thumbURL] = struct{}{}

		author := stripHTMLTags(info.ExtMetadata.Artist.Value)
		if author == "" {
			author = stripHTMLTags(info.ExtMetadata.Attribution.Value)
		}
		results = append(results, models.MediaPhoto{
			URL:      thumbURL,
			ThumbURL: thumbURL,
			Author:   author,
			Link:     info.DescriptionURL,
		})
		if len(results) >= 5 {
			break
		}
	}
	return results
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func toFloat64(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, geo.IsFinite(x)
	case float32:
		f := float64(x)
		return f, geo.IsFinite(f)
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	case string:
		s := strings.TrimSpace(strings.ReplaceAll(x, ",", "."))
		if s == "" {
			return 0, false
		}
		f, err := strconv.ParseFloat(s, 64)
		return f, err == nil && geo.IsFinite(f)
	default:
		return 0, false
	}
}
