package route

import (
	"container/list"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

const (
	geometryUserAgent       = "GlobalTransit3D/1.0 (+https://github.com/global-transit-3d)"
	geometryCacheTTL        = 6 * time.Hour
	geometryMaxCache        = 250
	geometryMaxExternalReqs = 12
	geometryCooldown        = 45 * time.Second
	geometryMaxBodyBytes    = 8 << 20
	defaultOSRMRoadBaseURL  = "https://router.project-osrm.org"
	defaultSignalRailBase   = "https://signal.eu.org"
	earthRadiusMeters       = 6_371_000.0
	degToRad                = math.Pi / 180.0
	radToDeg                = 180.0 / math.Pi
)

// SnapOptions controls OSRM/Signal network snapping behavior.
type SnapOptions struct {
	AllowSegmentedFallback *bool
	MaxWaypoints           int
	Timeout                time.Duration
}

type cachedGeometryEntry struct {
	key       string
	coords    []models.CoordPair
	expiresAt time.Time
}

type inFlightSnap struct {
	done   chan struct{}
	coords []models.CoordPair
}

// GeometryOption configures a RouteGeometryService instance.
type GeometryOption func(*RouteGeometryService)

// WithGeometryEnabled toggles external OSRM / Signal rail snapping requests.
func WithGeometryEnabled(enabled bool) GeometryOption {
	return func(s *RouteGeometryService) {
		s.enabled = enabled
	}
}

// WithGeometryHTTPClient overrides the HTTP client used for geometry routing requests.
func WithGeometryHTTPClient(client *http.Client) GeometryOption {
	return func(s *RouteGeometryService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithGeometryBaseURLs overrides OSRM road and Signal rail base URLs (intended for unit tests).
func WithGeometryBaseURLs(roadBaseURL, railBaseURL string) GeometryOption {
	return func(s *RouteGeometryService) {
		if strings.TrimSpace(roadBaseURL) != "" {
			s.roadBaseURL = strings.TrimRight(strings.TrimSpace(roadBaseURL), "/")
		}
		if strings.TrimSpace(railBaseURL) != "" {
			s.railBaseURL = strings.TrimRight(strings.TrimSpace(railBaseURL), "/")
		}
	}
}

// RouteGeometryService snaps stop sequences onto real road (OSRM) or railway (Signal) networks
// with bounded LRU caching, singleflight coalescing, concurrency limiting, and RDP simplification.
type RouteGeometryService struct {
	enabled     bool
	client      *http.Client
	roadBaseURL string
	railBaseURL string

	mu                   sync.Mutex
	cacheMap             map[string]*list.Element
	cacheOrder           *list.List
	inFlight             map[string]*inFlightSnap
	railwayCooldownUntil time.Time
	roadCooldownUntil    time.Time
	sem                  chan struct{}
}

// NewRouteGeometryService constructs a RouteGeometryService with bounded LRU caching and concurrency control.
func NewRouteGeometryService(opts ...GeometryOption) *RouteGeometryService {
	s := &RouteGeometryService{
		enabled:     true,
		roadBaseURL: defaultOSRMRoadBaseURL,
		railBaseURL: defaultSignalRailBase,
		client: &http.Client{
			Transport: &http.Transport{
				MaxIdleConns:        32,
				MaxIdleConnsPerHost: 12,
				IdleConnTimeout:     60 * time.Second,
			},
		},
		cacheMap:   make(map[string]*list.Element, geometryMaxCache),
		cacheOrder: list.New(),
		inFlight:   make(map[string]*inFlightSnap),
		sem:        make(chan struct{}, geometryMaxExternalReqs),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// GetCachedShape returns cached geometry immediately if present and unexpired.
func (s *RouteGeometryService) GetCachedShape(cacheKey string) ([]models.CoordPair, bool) {
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	elem, ok := s.cacheMap[cacheKey]
	if !ok {
		return nil, false
	}
	ent := elem.Value.(*cachedGeometryEntry)
	if !ent.expiresAt.After(now) {
		s.cacheOrder.Remove(elem)
		delete(s.cacheMap, cacheKey)
		return nil, false
	}
	s.cacheOrder.MoveToFront(elem)
	return cloneCoordPairs(ent.coords), true
}

func (s *RouteGeometryService) setCachedShape(cacheKey string, coords []models.CoordPair) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if elem, ok := s.cacheMap[cacheKey]; ok {
		s.cacheOrder.MoveToFront(elem)
		ent := elem.Value.(*cachedGeometryEntry)
		ent.coords = cloneCoordPairs(coords)
		ent.expiresAt = time.Now().Add(geometryCacheTTL)
		return
	}
	for s.cacheOrder.Len() >= geometryMaxCache {
		oldest := s.cacheOrder.Back()
		if oldest == nil {
			break
		}
		s.cacheOrder.Remove(oldest)
		delete(s.cacheMap, oldest.Value.(*cachedGeometryEntry).key)
	}
	elem := s.cacheOrder.PushFront(&cachedGeometryEntry{
		key:       cacheKey,
		coords:    cloneCoordPairs(coords),
		expiresAt: time.Now().Add(geometryCacheTTL),
	})
	s.cacheMap[cacheKey] = elem
}

func cloneCoordPairs(in []models.CoordPair) []models.CoordPair {
	out := make([]models.CoordPair, len(in))
	copy(out, in)
	return out
}

// SnapStopsToNetwork snaps ordered stops onto OSRM driving roads or Signal railway tracks,
// returning straight-line segments as a safe fallback if disabled or unreachable.
func (s *RouteGeometryService) SnapStopsToNetwork(
	ctx context.Context,
	cacheKey string,
	vehicleType models.VehicleType,
	stops []models.CoordPair,
	opts SnapOptions,
) []models.CoordPair {
	if len(stops) < 2 {
		return cloneCoordPairs(stops)
	}
	if !s.enabled || (vehicleType != models.VehicleBus && vehicleType != models.VehicleTram && vehicleType != models.VehicleTrain) {
		return cloneCoordPairs(stops)
	}

	if cached, ok := s.GetCachedShape(cacheKey); ok {
		return cached
	}

	if ctx == nil {
		ctx = context.Background()
	}

	s.mu.Lock()
	if existing, ok := s.inFlight[cacheKey]; ok {
		s.mu.Unlock()
		select {
		case <-existing.done:
			return cloneCoordPairs(existing.coords)
		case <-ctx.Done():
			return cloneCoordPairs(stops)
		}
	}
	fl := &inFlightSnap{done: make(chan struct{})}
	s.inFlight[cacheKey] = fl
	s.mu.Unlock()

	timeout := opts.Timeout
	if timeout <= 0 {
		if vehicleType == models.VehicleBus {
			timeout = 3200 * time.Millisecond
		} else {
			timeout = 1800 * time.Millisecond
		}
	}
	allowSegmented := true
	if opts.AllowSegmentedFallback != nil {
		allowSegmented = *opts.AllowSegmentedFallback
	}
	maxWaypoints := opts.MaxWaypoints
	if maxWaypoints <= 0 {
		if vehicleType == models.VehicleTrain {
			maxWaypoints = 10
		} else {
			maxWaypoints = 25
		}
	}

	waypoints := SampleWaypoints(stops, maxWaypoints)
	var snapped []models.CoordPair

	acquired := false
	select {
	case s.sem <- struct{}{}:
		acquired = true
	case <-ctx.Done():
	}

	if acquired {
		if vehicleType == models.VehicleTrain {
			snapped = s.routeRailway(ctx, waypoints, timeout, allowSegmented)
		} else {
			snapped = s.routeRoad(ctx, waypoints, timeout)
		}
		<-s.sem
	}

	var result []models.CoordPair
	if len(snapped) >= 2 {
		result = DecimatePolyline(snapped, 2200)
		s.setCachedShape(cacheKey, result)
	} else {
		result = cloneCoordPairs(stops)
	}

	s.mu.Lock()
	fl.coords = result
	close(fl.done)
	delete(s.inFlight, cacheKey)
	s.mu.Unlock()

	return cloneCoordPairs(result)
}

func (s *RouteGeometryService) routeRoad(
	ctx context.Context,
	waypoints []models.CoordPair,
	timeout time.Duration,
) []models.CoordPair {
	s.mu.Lock()
	cooling := !s.roadCooldownUntil.IsZero() && time.Now().Before(s.roadCooldownUntil)
	s.mu.Unlock()
	if cooling {
		return nil
	}

	coordStr := formatLonLatSemis(waypoints)
	targetURL := fmt.Sprintf("%s/route/v1/driving/%s?overview=full&geometries=geojson&continue_straight=false", s.roadBaseURL, coordStr)
	coords, netFail := s.fetchOSRMGeoJSON(ctx, targetURL, timeout)
	if netFail {
		s.mu.Lock()
		s.roadCooldownUntil = time.Now().Add(geometryCooldown)
		s.mu.Unlock()
	}
	return coords
}

func (s *RouteGeometryService) routeRailway(
	ctx context.Context,
	waypoints []models.CoordPair,
	timeout time.Duration,
	allowSegmentedFallback bool,
) []models.CoordPair {
	s.mu.Lock()
	cooling := !s.railwayCooldownUntil.IsZero() && time.Now().Before(s.railwayCooldownUntil)
	s.mu.Unlock()
	if cooling {
		return nil
	}

	coordStr := formatLonLatSemis(waypoints)
	radiusParts := make([]string, len(waypoints))
	for i := range radiusParts {
		radiusParts[i] = "5000"
	}
	radiuses := strings.Join(radiusParts, ";")
	fullURL := fmt.Sprintf("%s/osm/eu/route/v1/train/%s?overview=full&geometries=geojson&radiuses=%s&continue_straight=false", s.railBaseURL, coordStr, radiuses)
	coords, netFail := s.fetchOSRMGeoJSON(ctx, fullURL, timeout)
	if len(coords) >= 2 {
		return coords
	}
	if netFail {
		s.mu.Lock()
		s.railwayCooldownUntil = time.Now().Add(geometryCooldown)
		s.mu.Unlock()
		return nil
	}

	if !allowSegmentedFallback || len(waypoints) > 9 {
		return nil
	}

	segResults := make([][]models.CoordPair, len(waypoints)-1)
	var wg sync.WaitGroup
	for i := 0; i < len(waypoints)-1; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			a, b := waypoints[idx], waypoints[idx+1]
			segURL := fmt.Sprintf(
				"%s/osm/eu/route/v1/train/%.5f,%.5f;%.5f,%.5f?overview=full&geometries=geojson&radiuses=5000;5000&continue_straight=false",
				s.railBaseURL, a[1], a[0], b[1], b[0],
			)
			segCoords, _ := s.fetchOSRMGeoJSON(ctx, segURL, timeout)
			segResults[idx] = segCoords
		}(i)
	}
	wg.Wait()

	var combined []models.CoordPair
	for i, seg := range segResults {
		if len(seg) >= 2 {
			if len(combined) > 0 {
				combined = append(combined, seg[1:]...)
			} else {
				combined = append(combined, seg...)
			}
		} else {
			if len(combined) == 0 {
				combined = append(combined, waypoints[i])
			}
			combined = append(combined, waypoints[i+1])
		}
	}
	if len(combined) >= 2 {
		return combined
	}
	return nil
}

func (s *RouteGeometryService) fetchOSRMGeoJSON(
	ctx context.Context,
	targetURL string,
	timeout time.Duration,
) ([]models.CoordPair, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, true
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", geometryUserAgent)

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, true
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
		return nil, resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, geometryMaxBodyBytes))
	if err != nil {
		return nil, true
	}

	var parsed struct {
		Code   string `json:"code"`
		Routes []struct {
			Geometry struct {
				Coordinates [][2]float64 `json:"coordinates"`
			} `json:"geometry"`
		} `json:"routes"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, true
	}
	if parsed.Code != "Ok" || len(parsed.Routes) == 0 || len(parsed.Routes[0].Geometry.Coordinates) < 2 {
		return nil, false
	}

	raw := parsed.Routes[0].Geometry.Coordinates
	out := make([]models.CoordPair, len(raw))
	for i, c := range raw {
		// GeoJSON is [lon, lat] -> convert to [lat, lon]
		out[i] = models.CoordPair{c[1], c[0]}
	}
	return out, false
}

func formatLonLatSemis(pts []models.CoordPair) string {
	parts := make([]string, len(pts))
	for i, pt := range pts {
		parts[i] = fmt.Sprintf("%.5f,%.5f", pt[1], pt[0])
	}
	return strings.Join(parts, ";")
}

// SampleWaypoints downsamples coordinates evenly to at most maxCount, always preserving first and last.
func SampleWaypoints(pts []models.CoordPair, maxCount int) []models.CoordPair {
	if maxCount <= 1 || len(pts) <= maxCount {
		return cloneCoordPairs(pts)
	}
	out := make([]models.CoordPair, maxCount)
	for i := 0; i < maxCount; i++ {
		if i == maxCount-1 {
			out[i] = pts[len(pts)-1]
		} else {
			idx := (i * (len(pts) - 1)) / (maxCount - 1)
			out[i] = pts[idx]
		}
	}
	return out
}

// RDPSimplify performs Ramer-Douglas-Peucker polyline simplification in scaled degrees.
func RDPSimplify(coords []models.CoordPair, epsilonDeg float64) []models.CoordPair {
	if len(coords) <= 2 {
		return cloneCoordPairs(coords)
	}
	keep := make([]bool, len(coords))
	keep[0] = true
	keep[len(coords)-1] = true

	type span struct{ start, end int }
	stack := []span{{0, len(coords) - 1}}

	for len(stack) > 0 {
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if cur.end-cur.start <= 1 {
			continue
		}

		latA, lonA := coords[cur.start][0], coords[cur.start][1]
		latB, lonB := coords[cur.end][0], coords[cur.end][1]
		cosMid := math.Max(0.2, math.Cos(((latA+latB)*0.5*math.Pi)/180.0))
		dx := (lonB - lonA) * cosMid
		dy := latB - latA
		lenSq := dx*dx + dy*dy

		maxDist := 0.0
		maxIdx := -1
		for i := cur.start + 1; i < cur.end; i++ {
			latP, lonP := coords[i][0], coords[i][1]
			px := (lonP - lonA) * cosMid
			py := latP - latA
			var dist float64
			if lenSq < 1e-14 {
				dist = math.Hypot(px, py)
			} else {
				t := math.Max(0, math.Min(1, (px*dx+py*dy)/lenSq))
				dist = math.Hypot(px-t*dx, py-t*dy)
			}
			if dist > maxDist {
				maxDist = dist
				maxIdx = i
			}
		}

		if maxDist > epsilonDeg && maxIdx != -1 {
			keep[maxIdx] = true
			stack = append(stack, span{cur.start, maxIdx}, span{maxIdx, cur.end})
		}
	}

	out := make([]models.CoordPair, 0, len(coords))
	for i, k := range keep {
		if k {
			out = append(out, coords[i])
		}
	}
	return out
}

// DecimatePolyline reduces polyline vertices to at most maxPoints while preserving sharp turns via RDP.
func DecimatePolyline(coords []models.CoordPair, maxPoints int) []models.CoordPair {
	if maxPoints <= 0 {
		maxPoints = 2200
	}
	if len(coords) <= maxPoints {
		return cloneCoordPairs(coords)
	}
	eps := 0.000085
	simplified := RDPSimplify(coords, eps)
	for len(simplified) > maxPoints && eps < 0.0012 {
		eps *= 1.6
		simplified = RDPSimplify(simplified, eps)
	}
	if len(simplified) <= maxPoints {
		return simplified
	}
	return SampleWaypoints(simplified, maxPoints)
}

// HasCoarseShapeSegments reports whether a polyline has gaps too large for street/track detail.
func HasCoarseShapeSegments(coords []models.CoordPair, maxGapMeters float64) bool {
	if len(coords) < 2 {
		return true
	}
	totalDist := 0.0
	maxSeg := 0.0
	for i := 1; i < len(coords); i++ {
		d := geo.HaversineMeters(coords[i-1][0], coords[i-1][1], coords[i][0], coords[i][1])
		totalDist += d
		if d > maxSeg {
			maxSeg = d
		}
	}
	avgSeg := totalDist / float64(len(coords)-1)
	return maxSeg > maxGapMeters || avgSeg > maxGapMeters*0.55
}

// FindClosestCoordIndex returns the nearest polyline vertex index and distance in meters.
func FindClosestCoordIndex(lat, lon float64, coords []models.CoordPair) (int, float64) {
	bestIdx := -1
	bestDist := math.Inf(1)
	for i, pt := range coords {
		d := geo.HaversineMeters(lat, lon, pt[0], pt[1])
		if d < bestDist {
			bestDist = d
			bestIdx = i
		}
	}
	return bestIdx, bestDist
}

// SliceShapeBetweenCoords extracts the sub-polyline between the closest vertices to from/to coordinates.
func SliceShapeBetweenCoords(shape []models.CoordPair, fromLat, fromLon, toLat, toLon float64) []models.CoordPair {
	if len(shape) < 2 {
		return []models.CoordPair{{fromLat, fromLon}, {toLat, toLon}}
	}
	startIdx := 0
	endIdx := len(shape) - 1
	minStartD := math.Inf(1)
	minEndD := math.Inf(1)
	for i, pt := range shape {
		d1 := geo.HaversineMeters(fromLat, fromLon, pt[0], pt[1])
		if d1 < minStartD {
			minStartD = d1
			startIdx = i
		}
		d2 := geo.HaversineMeters(toLat, toLon, pt[0], pt[1])
		if d2 < minEndD {
			minEndD = d2
			endIdx = i
		}
	}
	if minStartD > 1200 || minEndD > 1200 {
		return []models.CoordPair{{fromLat, fromLon}, {toLat, toLon}}
	}
	var sliced []models.CoordPair
	if startIdx <= endIdx {
		sliced = make([]models.CoordPair, endIdx-startIdx+1)
		copy(sliced, shape[startIdx:endIdx+1])
	} else {
		n := startIdx - endIdx + 1
		sliced = make([]models.CoordPair, n)
		for i := 0; i < n; i++ {
			sliced[i] = shape[startIdx-i]
		}
	}
	if len(sliced) < 2 {
		return []models.CoordPair{{fromLat, fromLon}, {toLat, toLon}}
	}
	return sliced
}

// ProjectPoint projects a coordinate forward along headingDeg by distanceMeters on a spherical Earth.
func ProjectPoint(latDeg, lonDeg, headingDeg, distanceMeters float64) models.CoordPair {
	angularDist := distanceMeters / earthRadiusMeters
	lat1 := latDeg * degToRad
	lon1 := lonDeg * degToRad
	brng := headingDeg * degToRad

	sinLat1 := math.Sin(lat1)
	cosLat1 := math.Cos(lat1)
	sinAd := math.Sin(angularDist)
	cosAd := math.Cos(angularDist)

	lat2 := math.Asin(sinLat1*cosAd + cosLat1*sinAd*math.Cos(brng))
	lon2 := lon1 + math.Atan2(math.Sin(brng)*sinAd*cosLat1, cosAd-sinLat1*math.Sin(lat2))

	wLon := math.Mod(math.Mod(lon2*radToDeg+180.0, 360.0)+360.0, 360.0) - 180.0
	if wLon == -180.0 && lon2 > 0 {
		wLon = 180.0
	}
	return models.CoordPair{lat2 * radToDeg, wLon}
}

// BearingToItalianLabel maps a compass bearing in degrees to a human-readable Italian direction label.
func BearingToItalianLabel(deg float64) string {
	norm := math.Mod(math.Mod(deg, 360.0)+360.0, 360.0)
	dirs := [8]string{
		"↑ Dir. Nord",
		"↗ Dir. Nord-Est",
		"→ Dir. Est",
		"↘ Dir. Sud-Est",
		"↓ Dir. Sud",
		"↙ Dir. Sud-Ovest",
		"← Dir. Ovest",
		"↖ Dir. Nord-Ovest",
	}
	return dirs[int(math.Round(norm/45.0))%8]
}
