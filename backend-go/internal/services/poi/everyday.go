package poi

import (
	"context"
	"encoding/json"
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
)

// ============================================================================
// Shared Everyday POI Utilities (from everydayPoiUtils.ts)
// ============================================================================

// GridCellSpec describes a quantized geographic grid cell for caching OSM/InPost queries.
type GridCellSpec struct {
	Key       string
	MinLat    float64
	MaxLat    float64
	MinLon    float64
	MaxLon    float64
	CenterLat float64
	CenterLon float64
}

// PhotonFeatureRaw models a raw GeoJSON feature returned by Komoot Photon.
type PhotonFeatureRaw struct {
	Geometry *struct {
		Coordinates []float64 `json:"coordinates"`
	} `json:"geometry"`
	Properties *struct {
		OSMType     string `json:"osm_type"`
		OSMID       int64  `json:"osm_id"`
		OSMKey      string `json:"osm_key"`
		OSMValue    string `json:"osm_value"`
		Name        string `json:"name"`
		Street      string `json:"street"`
		HouseNumber string `json:"housenumber"`
		City        string `json:"city"`
		Locality    string `json:"locality"`
		Postcode    string `json:"postcode"`
	} `json:"properties"`
}

// OverpassElement models a node, way, or relation element returned by Overpass or Nominatim.
type OverpassElement struct {
	Type   string            `json:"type"`
	ID     int64             `json:"id"`
	Lat    *float64          `json:"lat"`
	Lon    *float64          `json:"lon"`
	Center *models.LatLonCenter `json:"center"`
	Tags   map[string]string `json:"tags"`
}

// FilterPOIsInBounds filters EverydayPoiRecord items within bounds up to limit (default 200).
func FilterPOIsInBounds(items []models.EverydayPoiRecord, bounds models.BoundingBox, limit int) []models.EverydayPoiRecord {
	if limit <= 0 {
		limit = 200
	}
	out := make([]models.EverydayPoiRecord, 0, minInt(limit, len(items)))
	for _, item := range items {
		if geo.IsFinite(item.Lat) && geo.IsFinite(item.Lon) && geo.BBoxContains(bounds, item.Lat, item.Lon) {
			out = append(out, item)
			if len(out) >= limit {
				break
			}
		}
	}
	return out
}

// InterleaveRoundRobin interleaves buckets in round-robin order so dense layers never starve sparse ones.
func InterleaveRoundRobin[T any](buckets [][]T, limit int) []T {
	if limit <= 0 {
		return []T{}
	}
	out := make([]T, 0, limit)
	idx := 0
	progressed := true
	for len(out) < limit && progressed {
		progressed = false
		for _, bucket := range buckets {
			if idx < len(bucket) {
				out = append(out, bucket[idx])
				progressed = true
				if len(out) >= limit {
					break
				}
			}
		}
		idx++
	}
	return out
}

func round4(v float64) float64 {
	return math.Round(v*10_000.0) / 10_000.0
}

// BoundsToGridCells expands a viewport bounding box into a capped list of regular lat/lon grid cells.
func BoundsToGridCells(bounds models.BoundingBox, cellSizeDeg float64, maxCells int) []GridCellSpec {
	if cellSizeDeg <= 0 {
		cellSizeDeg = 0.14
	}
	if maxCells <= 0 {
		maxCells = 3
	}
	latSpan := bounds.MaxLat - bounds.MinLat
	lonSpan := 360.0
	if bounds.MaxLon >= bounds.MinLon {
		lonSpan = bounds.MaxLon - bounds.MinLon
	}
	if latSpan > 4.5 || lonSpan > 5.5 {
		return []GridCellSpec{}
	}

	centerLat := (bounds.MinLat + bounds.MaxLat) / 2.0
	centerLon := (bounds.MinLon + bounds.MaxLon) / 2.0

	latIdxMin := int(math.Floor(bounds.MinLat / cellSizeDeg))
	latIdxMax := int(math.Floor(bounds.MaxLat / cellSizeDeg))
	lonIdxMin := int(math.Floor(bounds.MinLon / cellSizeDeg))
	lonIdxMax := int(math.Floor(bounds.MaxLon / cellSizeDeg))

	type distCell struct {
		spec GridCellSpec
		dist float64
	}
	cells := make([]distCell, 0, 16)
	for la := latIdxMin; la <= latIdxMax; la++ {
		for lo := lonIdxMin; lo <= lonIdxMax; lo++ {
			minLat := round4(float64(la) * cellSizeDeg)
			maxLat := round4(float64(la+1) * cellSizeDeg)
			minLon := round4(float64(lo) * cellSizeDeg)
			maxLon := round4(float64(lo+1) * cellSizeDeg)
			cLat := (minLat + maxLat) / 2.0
			cLon := (minLon + maxLon) / 2.0
			cells = append(cells, distCell{
				spec: GridCellSpec{
					Key:       fmt.Sprintf("%d:%d", la, lo),
					MinLat:    minLat,
					MaxLat:    maxLat,
					MinLon:    minLon,
					MaxLon:    maxLon,
					CenterLat: cLat,
					CenterLon: cLon,
				},
				dist: geo.HaversineMeters(centerLat, centerLon, cLat, cLon),
			})
		}
	}

	sort.Slice(cells, func(i, j int) bool {
		return cells[i].dist < cells[j].dist
	})
	if len(cells) > maxCells {
		cells = cells[:maxCells]
	}
	out := make([]GridCellSpec, len(cells))
	for i := range cells {
		out[i] = cells[i].spec
	}
	return out
}

// GridCellCache is a thread-safe spatial cell cache with separate non-empty/empty TTLs and in-flight dedupe.
type GridCellCache[T any] struct {
	ttl      time.Duration
	emptyTTL time.Duration
	lru      *ttlLRUCache[string, []T]

	inFlightMu sync.Mutex
	inFlight   map[string]*gridInFlight[T]
}

type gridInFlight[T any] struct {
	done chan struct{}
	data []T
}

// NewGridCellCache creates a bounded GridCellCache.
func NewGridCellCache[T any](ttl time.Duration, maxEntries int, emptyTTL time.Duration) *GridCellCache[T] {
	if emptyTTL <= 0 {
		emptyTTL = 30 * time.Second
	}
	return &GridCellCache[T]{
		ttl:      ttl,
		emptyTTL: emptyTTL,
		lru:      newTTLLRUCache[string, []T](maxEntries),
		inFlight: make(map[string]*gridInFlight[T]),
	}
}

// GetOrLoad returns a cached cell or runs loader once per key.
func (c *GridCellCache[T]) GetOrLoad(ctx context.Context, key string, loader func(context.Context) []T) []T {
	now := time.Now()
	if cached, ok := c.lru.Get(key, now); ok {
		return cached
	}

	c.inFlightMu.Lock()
	if pending, ok := c.inFlight[key]; ok {
		c.inFlightMu.Unlock()
		select {
		case <-pending.done:
			return pending.data
		case <-ctx.Done():
			if stale, hasStale := c.lru.GetStale(key); hasStale {
				return stale
			}
			return nil
		}
	}
	flight := &gridInFlight[T]{done: make(chan struct{})}
	c.inFlight[key] = flight
	c.inFlightMu.Unlock()

	defer func() {
		c.inFlightMu.Lock()
		delete(c.inFlight, key)
		s := flight
		c.inFlightMu.Unlock()
		close(s.done)
	}()

	data := loader(ctx)
	effectiveTTL := c.emptyTTL
	if len(data) > 0 {
		effectiveTTL = c.ttl
	}
	c.lru.Set(key, data, time.Now().Add(effectiveTTL))
	flight.data = data
	return data
}

// DedupePOIs deduplicates EverydayPoiRecord items preserving the first entry per ID.
func DedupePOIs(items []models.EverydayPoiRecord) []models.EverydayPoiRecord {
	seen := make(map[string]struct{}, len(items))
	out := make([]models.EverydayPoiRecord, 0, len(items))
	for _, item := range items {
		if _, dup := seen[item.ID]; dup {
			continue
		}
		seen[item.ID] = struct{}{}
		out = append(out, item)
	}
	return out
}

// ExtractOverpassCoords returns the coordinates of an Overpass node, way, or relation center.
func ExtractOverpassCoords(el OverpassElement) (lat, lon float64, ok bool) {
	if el.Lat != nil && el.Lon != nil && geo.IsFinite(*el.Lat) && geo.IsFinite(*el.Lon) {
		return *el.Lat, *el.Lon, true
	}
	if el.Center != nil && geo.IsFinite(el.Center.Lat) && geo.IsFinite(el.Center.Lon) {
		return el.Center.Lat, el.Center.Lon, true
	}
	return 0, 0, false
}

// ParseXMLAttributes parses key="value" attributes from an XML tag fragment.
func ParseXMLAttributes(attrText string) map[string]string {
	return extractXMLAttributes(attrText)
}

type osmUpstreamClient struct {
	client           *http.Client
	overpassURL      string
	nominatimBaseURL string
	photonBaseURL    string

	overpassMu            sync.Mutex
	overpassCooldownUntil time.Time

	nominatimMu            sync.Mutex
	lastNominatimAt        time.Time
	nominatimCooldownUntil time.Time

	photonMu            sync.Mutex
	photonCooldownUntil time.Time
}

func newOsmUpstreamClient(client *http.Client) *osmUpstreamClient {
	if client == nil {
		client = newDefaultHTTPClient(4 * time.Second)
	}
	return &osmUpstreamClient{
		client:           client,
		overpassURL:      "https://overpass.openstreetmap.fr/api/interpreter",
		nominatimBaseURL: defaultNominatimBaseURL,
		photonBaseURL:    defaultPhotonBaseURL,
	}
}

func (c *osmUpstreamClient) isOverpassInCooldown() bool {
	c.overpassMu.Lock()
	defer c.overpassMu.Unlock()
	return time.Now().Before(c.overpassCooldownUntil)
}

func (c *osmUpstreamClient) fetchOverpassElements(ctx context.Context, query string, timeout time.Duration) []OverpassElement {
	if timeout <= 0 {
		timeout = 3200 * time.Millisecond
	}
	c.overpassMu.Lock()
	defer c.overpassMu.Unlock()

	if time.Now().Before(c.overpassCooldownUntil) {
		return nil
	}
	form := url.Values{}
	form.Set("data", query)
	headers := map[string]string{
		"Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
		"User-Agent":   defaultHTTPUserAgent,
	}
	status, _, raw, err := doFetchBytes(ctx, c.client, http.MethodPost, c.overpassURL, headers, strings.NewReader(form.Encode()), timeout, enrichmentMaxBodyLen)
	if err != nil {
		c.overpassCooldownUntil = time.Now().Add(25 * time.Second)
		return nil
	}
	if status == http.StatusTooManyRequests || status >= 500 {
		c.overpassCooldownUntil = time.Now().Add(30 * time.Second)
		return nil
	}
	if status < 200 || status >= 300 {
		return nil
	}
	var resp struct {
		Elements []OverpassElement `json:"elements"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil
	}
	return resp.Elements
}

func (c *osmUpstreamClient) fetchNominatimAmenityElements(
	ctx context.Context,
	amenity string,
	bounds models.BoundingBox,
	limit int,
	timeout time.Duration,
) []OverpassElement {
	if limit <= 0 {
		limit = 40
	}
	if timeout <= 0 {
		timeout = 3500 * time.Millisecond
	}
	c.nominatimMu.Lock()
	defer c.nominatimMu.Unlock()

	if time.Now().Before(c.nominatimCooldownUntil) {
		return nil
	}
	if !c.lastNominatimAt.IsZero() {
		elapsed := time.Since(c.lastNominatimAt)
		if elapsed < 1050*time.Millisecond {
			wait := 1050*time.Millisecond - elapsed
			select {
			case <-time.After(wait):
			case <-ctx.Done():
				return nil
			}
		}
	}
	c.lastNominatimAt = time.Now()

	viewbox := fmt.Sprintf("%.4f,%.4f,%.4f,%.4f", bounds.MinLon, bounds.MaxLat, bounds.MaxLon, bounds.MinLat)
	params := url.Values{}
	params.Set("q", "[amenity="+amenity+"]")
	params.Set("viewbox", viewbox)
	params.Set("bounded", "1")
	params.Set("format", "jsonv2")
	params.Set("extratags", "1")
	params.Set("addressdetails", "1")
	params.Set("limit", strconv.Itoa(limit))

	headers := map[string]string{
		"User-Agent":      defaultHTTPUserAgent,
		"Accept-Language": "it,en;q=0.8",
	}
	status, _, raw, err := doFetchBytes(ctx, c.client, http.MethodGet, c.nominatimBaseURL+"/search?"+params.Encode(), headers, nil, timeout, enrichmentMaxBodyLen)
	if err != nil {
		c.nominatimCooldownUntil = time.Now().Add(20 * time.Second)
		return nil
	}
	if status == http.StatusTooManyRequests || status >= 500 {
		c.nominatimCooldownUntil = time.Now().Add(30 * time.Second)
		return nil
	}
	if status < 200 || status >= 300 {
		return nil
	}

	var hits []struct {
		OSMType string `json:"osm_type"`
		OSMID   int64  `json:"osm_id"`
		Lat     string `json:"lat"`
		Lon     string `json:"lon"`
		Name    string `json:"name"`
		Address *struct {
			Road        string `json:"road"`
			HouseNumber string `json:"house_number"`
		} `json:"address"`
		ExtraTags map[string]string `json:"extratags"`
	}
	if err := json.Unmarshal(raw, &hits); err != nil {
		return nil
	}

	out := make([]OverpassElement, 0, len(hits))
	for _, hit := range hits {
		lat, errLat := strconv.ParseFloat(hit.Lat, 64)
		lon, errLon := strconv.ParseFloat(hit.Lon, 64)
		if errLat != nil || errLon != nil || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			continue
		}
		elType := "node"
		if hit.OSMType == "way" {
			elType = "way"
		} else if hit.OSMType == "relation" {
			elType = "relation"
		}
		tags := make(map[string]string, len(hit.ExtraTags)+4)
		for k, v := range hit.ExtraTags {
			tags[k] = v
		}
		tags["amenity"] = amenity
		if hit.Name != "" && tags["name"] == "" {
			tags["name"] = hit.Name
		}
		if hit.Address != nil {
			if hit.Address.Road != "" && tags["addr:street"] == "" {
				tags["addr:street"] = hit.Address.Road
			}
			if hit.Address.HouseNumber != "" && tags["addr:housenumber"] == "" {
				tags["addr:housenumber"] = hit.Address.HouseNumber
			}
		}
		id := hit.OSMID
		if id == 0 {
			id = int64(math.Round(math.Abs(lat*1e6 + lon*1e3)))
		}
		out = append(out, OverpassElement{
			Type: elType,
			ID:   id,
			Lat:  &lat,
			Lon:  &lon,
			Tags: tags,
		})
	}
	return out
}

func (c *osmUpstreamClient) fetchPhotonOsmTagFeatures(
	ctx context.Context,
	queries []string,
	osmTag string,
	centerLat, centerLon float64,
	limit int,
) []PhotonFeatureRaw {
	if limit <= 0 {
		limit = 40
	}
	c.photonMu.Lock()
	inCooldown := time.Now().Before(c.photonCooldownUntil)
	c.photonMu.Unlock()
	if inCooldown {
		return nil
	}

	batches := make([][]PhotonFeatureRaw, len(queries))
	var wg sync.WaitGroup
	for i, q := range queries {
		wg.Add(1)
		go func(idx int, query string) {
			defer wg.Done()
			params := url.Values{}
			params.Set("q", query)
			params.Set("lat", fmt.Sprintf("%.4f", centerLat))
			params.Set("lon", fmt.Sprintf("%.4f", centerLon))
			params.Set("osm_tag", osmTag)
			params.Set("limit", strconv.Itoa(limit))
			status, _, raw, err := doFetchBytes(ctx, c.client, http.MethodGet, c.photonBaseURL+"/api/?"+params.Encode(), nil, nil, 2500*time.Millisecond, enrichmentMaxBodyLen)
			if err != nil || status == http.StatusTooManyRequests || status >= 500 {
				c.photonMu.Lock()
				c.photonCooldownUntil = time.Now().Add(30 * time.Second)
				c.photonMu.Unlock()
				return
			}
			if status < 200 || status >= 300 {
				return
			}
			var payload struct {
				Features []PhotonFeatureRaw `json:"features"`
			}
			if json.Unmarshal(raw, &payload) == nil {
				batches[idx] = payload.Features
			}
		}(i, q)
	}
	wg.Wait()

	seen := make(map[string]struct{})
	out := make([]PhotonFeatureRaw, 0, limit)
	for _, feats := range batches {
		for _, f := range feats {
			osmType := "N"
			var osmID int64
			if f.Properties != nil {
				if f.Properties.OSMType != "" {
					osmType = f.Properties.OSMType
				}
				osmID = f.Properties.OSMID
			}
			key := fmt.Sprintf("%s:%d", osmType, osmID)
			if osmID != 0 {
				if _, dup := seen[key]; dup {
					continue
				}
				seen[key] = struct{}{}
			}
			out = append(out, f)
		}
	}
	return out
}

// ============================================================================
// EV Charger Service (from evChargerService.ts)
// ============================================================================

const (
	defaultOdhEvURL = "https://mobility.api.opendatahub.com/v2/flat,node/EChargingStation?limit=2500"
	odhEvCacheTTL   = 180 * time.Second
	osmEvCellTTL    = 12 * time.Hour
)

// MapOsmEvToPOI converts an OSM charging_station element into an EverydayPoiRecord.
func MapOsmEvToPOI(id string, lat, lon float64, tags map[string]string) models.EverydayPoiRecord {
	if tags == nil {
		tags = map[string]string{}
	}
	operator := firstNonEmpty(tags["operator"], tags["brand"], tags["network"], "Colonnina EV")
	name := operator
	if tags["name"] != "" && tags["name"] != operator {
		name = tags["name"]
	}
	var capMetric any
	var capVal int
	hasCap := false
	if tags["capacity"] != "" {
		if parsedCap, err := strconv.Atoi(strings.TrimSpace(tags["capacity"])); err == nil && parsedCap > 0 {
			capVal = parsedCap
			capMetric = parsedCap
			hasCap = true
		}
	}
	maxPower := firstNonEmpty(
		tags["socket:type2_combo:output"],
		tags["socket:chademo:output"],
		tags["socket:type2:output"],
		tags["output"],
	)
	badgeParts := make([]string, 0, 2)
	if maxPower != "" {
		badgeParts = append(badgeParts, multiSpaceRe.ReplaceAllString(maxPower, ""))
	}
	if hasCap {
		badgeParts = append(badgeParts, fmt.Sprintf("%dp", capVal))
	}
	badge := strings.Join(badgeParts, " · ")
	if badge == "" {
		badge = "EV"
	}

	sockets := make([]string, 0, 3)
	if v := tags["socket:type2_combo"]; v != "" {
		sockets = append(sockets, "CCS ("+v+")")
	}
	if v := tags["socket:type2"]; v != "" {
		sockets = append(sockets, "Type2 ("+v+")")
	}
	if v := tags["socket:chademo"]; v != "" {
		sockets = append(sockets, "CHAdeMO ("+v+")")
	}
	subtitle := strings.Join(sockets, " • ")
	if subtitle == "" {
		subtitle = operator
	}

	addr := joinNonEmptyExcluding(" ", "", tags["addr:street"], tags["addr:housenumber"], tags["addr:city"])

	var powerMetric, feeMetric, authMetric any
	if maxPower != "" {
		powerMetric = maxPower
	}
	if tags["fee"] != "" {
		feeMetric = tags["fee"]
	}
	if tags["authentication"] != "" {
		authMetric = tags["authentication"]
	}

	return models.EverydayPoiRecord{
		ID:           id,
		Layer:        string(models.LayerEV),
		Category:     "ev",
		Title:        name,
		Subtitle:     subtitle,
		Lat:          lat,
		Lon:          lon,
		Source:       "OpenStreetMap (ODbL)",
		Status:       "neutral",
		Badge:        badge,
		Address:      addr,
		OpeningHours: tags["opening_hours"],
		Metrics: map[string]any{
			"operator":       operator,
			"capacity":       capMetric,
			"power":          powerMetric,
			"fee":            feeMetric,
			"authentication": authMetric,
		},
	}
}

// EvChargerService loads EV charging stations from Open Data Hub and grid-cached OSM/Photon.
type EvChargerService struct {
	client         *http.Client
	osm            *osmUpstreamClient
	odhEvURL       string
	odhMu          sync.RWMutex
	odhCache       []models.EverydayPoiRecord
	odhFetchedAt   time.Time
	odhFlightMu    sync.Mutex
	odhInFlight    chan struct{}
	osmCellCache   *GridCellCache[models.EverydayPoiRecord]
	photonCellCache *GridCellCache[models.EverydayPoiRecord]
}

// NewEvChargerService constructs an EvChargerService.
func NewEvChargerService(client *http.Client, osm *osmUpstreamClient, odhEvURL string) *EvChargerService {
	if client == nil {
		client = newDefaultHTTPClient(6 * time.Second)
	}
	if osm == nil {
		osm = newOsmUpstreamClient(client)
	}
	if odhEvURL == "" {
		odhEvURL = defaultOdhEvURL
	}
	return &EvChargerService{
		client:          client,
		osm:             osm,
		odhEvURL:        odhEvURL,
		odhCache:        []models.EverydayPoiRecord{},
		osmCellCache:    NewGridCellCache[models.EverydayPoiRecord](osmEvCellTTL, 200, 30*time.Second),
		photonCellCache: NewGridCellCache[models.EverydayPoiRecord](30*time.Minute, 120, 30*time.Second),
	}
}

func (s *EvChargerService) ensureOdhLoaded(ctx context.Context) []models.EverydayPoiRecord {
	s.odhMu.RLock()
	if time.Since(s.odhFetchedAt) < odhEvCacheTTL && len(s.odhCache) > 0 {
		out := make([]models.EverydayPoiRecord, len(s.odhCache))
		copy(out, s.odhCache)
		s.odhMu.RUnlock()
		return out
	}
	s.odhMu.RUnlock()

	s.odhFlightMu.Lock()
	if s.odhInFlight != nil {
		waitCh := s.odhInFlight
		s.odhFlightMu.Unlock()
		select {
		case <-waitCh:
		case <-ctx.Done():
		}
		s.odhMu.RLock()
		out := make([]models.EverydayPoiRecord, len(s.odhCache))
		copy(out, s.odhCache)
		s.odhMu.RUnlock()
		return out
	}
	ch := make(chan struct{})
	s.odhInFlight = ch
	s.odhFlightMu.Unlock()

	defer func() {
		s.odhFlightMu.Lock()
		s.odhInFlight = nil
		s.odhFlightMu.Unlock()
		close(ch)
	}()

	var payload struct {
		Data []struct {
			SCode      string `json:"scode"`
			SName      string `json:"sname"`
			SOrigin    string `json:"sorigin"`
			SActive    *bool  `json:"sactive"`
			SAvailable *bool  `json:"savailable"`
			SCoordinate *struct {
				X *float64 `json:"x"`
				Y *float64 `json:"y"`
			} `json:"scoordinate"`
			SMetadata *struct {
				City     string `json:"city"`
				State    string `json:"state"`
				Address  string `json:"address"`
				Capacity *int   `json:"capacity"`
				Provider string `json:"provider"`
			} `json:"smetadata"`
		} `json:"data"`
	}
	if fetchJSON(ctx, s.client, s.odhEvURL, nil, 6*time.Second, &payload) {
		mapped := make([]models.EverydayPoiRecord, 0, len(payload.Data))
		for _, row := range payload.Data {
			if row.SCoordinate == nil || row.SCoordinate.X == nil || row.SCoordinate.Y == nil {
				continue
			}
			lat, lon := *row.SCoordinate.Y, *row.SCoordinate.X
			available := row.SAvailable != nil && *row.SAvailable
			active := row.SActive != nil && *row.SActive
			var provider, address, city string
			var capacityMetric any
			if row.SMetadata != nil {
				if row.SMetadata.State == "ACTIVE" {
					active = true
				}
				provider = row.SMetadata.Provider
				if row.SMetadata.Address != "--" {
					address = row.SMetadata.Address
				}
				if row.SMetadata.City != "--" {
					city = row.SMetadata.City
				}
				if row.SMetadata.Capacity != nil {
					capacityMetric = *row.SMetadata.Capacity
				}
			}
			provider = firstNonEmpty(provider, row.SOrigin, "Open Data Hub")
			idSuffix := row.SCode
			if idSuffix == "" {
				idSuffix = fmt.Sprintf("%.5f:%.5f", lat, lon)
			}
			title := row.SName
			if title == "" {
				title = "Colonnina " + provider
			}
			subtitle := provider
			if city != "" {
				subtitle += " · " + city
			}
			status, badge := "critical", "Occupata"
			if !active {
				status, badge = "warn", "Off"
			} else if available {
				status, badge = "ok", "Libera"
			}
			mapped = append(mapped, models.EverydayPoiRecord{
				ID:       "ev:odh:" + idSuffix,
				Layer:    string(models.LayerEV),
				Category: "ev",
				Title:    title,
				Subtitle: subtitle,
				Lat:      lat,
				Lon:      lon,
				Source:   "Open Data Hub (Live)",
				Status:   status,
				Badge:    badge,
				Address:  joinNonEmptyExcluding(", ", "", address, city),
				Metrics: map[string]any{
					"liveAvailable": available,
					"active":        active,
					"capacity":      capacityMetric,
					"provider":      provider,
				},
			})
		}
		s.odhMu.Lock()
		s.odhCache = mapped
		s.odhFetchedAt = time.Now()
		s.odhMu.Unlock()
		return mapped
	}

	s.odhMu.RLock()
	out := make([]models.EverydayPoiRecord, len(s.odhCache))
	copy(out, s.odhCache)
	s.odhMu.RUnlock()
	return out
}

func (s *EvChargerService) loadPhotonEV(ctx context.Context, centerLat, centerLon float64) []models.EverydayPoiRecord {
	key := fmt.Sprintf("ev-ph:%d:%d", int(math.Round(centerLat*5)), int(math.Round(centerLon*5)))
	return s.photonCellCache.GetOrLoad(ctx, key, func(c context.Context) []models.EverydayPoiRecord {
		features := s.osm.fetchPhotonOsmTagFeatures(c, []string{"charging", "colonnina"}, "amenity:charging_station", centerLat, centerLon, 45)
		out := make([]models.EverydayPoiRecord, 0, len(features))
		for _, f := range features {
			if f.Geometry == nil || len(f.Geometry.Coordinates) < 2 {
				continue
			}
			lon, lat := f.Geometry.Coordinates[0], f.Geometry.Coordinates[1]
			p := f.Properties
			var name, city, street, house, osmType string
			var osmID int64
			if p != nil {
				name = p.Name
				city = p.City
				street = p.Street
				house = p.HouseNumber
				osmType = p.OSMType
				osmID = p.OSMID
			}
			elType := "node"
			if osmType == "W" {
				elType = "way"
			}
			idSuffix := fmt.Sprintf("%.5f:%.5f", lat, lon)
			if osmID != 0 {
				idSuffix = strconv.FormatInt(osmID, 10)
			}
			out = append(out, models.EverydayPoiRecord{
				ID:       "ev:osm:" + elType + ":" + idSuffix,
				Layer:    string(models.LayerEV),
				Category: "ev",
				Title:    firstNonEmpty(name, "Colonnina EV"),
				Subtitle: firstNonEmpty(city, "Ricarica elettrica OSM"),
				Lat:      lat,
				Lon:      lon,
				Source:   "OpenStreetMap / Photon (ODbL)",
				Status:   "neutral",
				Badge:    "EV",
				Address:  joinNonEmptyExcluding(" ", "", street, house, city),
			})
		}
		return out
	})
}

func (s *EvChargerService) loadOsmCell(ctx context.Context, bounds models.BoundingBox) []models.EverydayPoiRecord {
	cells := BoundsToGridCells(bounds, 0.14, 2)
	cLat := (bounds.MinLat + bounds.MaxLat) / 2.0
	cLon := (bounds.MinLon + bounds.MaxLon) / 2.0
	var cell GridCellSpec
	if len(cells) > 0 {
		cell = cells[0]
	} else {
		cell = GridCellSpec{
			Key:       fmt.Sprintf("wide:%d:%d", int(math.Round(cLat*4)), int(math.Round(cLon*4))),
			MinLat:    cLat - 0.12,
			MaxLat:    cLat + 0.12,
			MinLon:    cLon - 0.12,
			MaxLon:    cLon + 0.12,
			CenterLat: cLat,
			CenterLon: cLon,
		}
	}

	osmItems := s.osmCellCache.GetOrLoad(ctx, "ev:"+cell.Key, func(c context.Context) []models.EverydayPoiRecord {
		var elements []OverpassElement
		if !s.osm.isOverpassInCooldown() {
			q := fmt.Sprintf(`[out:json][timeout:5];(node["amenity"="charging_station"](%v,%v,%v,%v);way["amenity"="charging_station"](%v,%v,%v,%v););out center 80;`,
				cell.MinLat, cell.MinLon, cell.MaxLat, cell.MaxLon,
				cell.MinLat, cell.MinLon, cell.MaxLat, cell.MaxLon)
			elements = s.osm.fetchOverpassElements(c, q, 2200*time.Millisecond)
		}
		if len(elements) == 0 {
			elements = s.osm.fetchNominatimAmenityElements(c, "charging_station", models.BoundingBox{
				MinLat: cell.MinLat, MaxLat: cell.MaxLat, MinLon: cell.MinLon, MaxLon: cell.MaxLon,
			}, 45, 3*time.Second)
		}
		out := make([]models.EverydayPoiRecord, 0, len(elements))
		for _, el := range elements {
			lat, lon, ok := ExtractOverpassCoords(el)
			if !ok {
				continue
			}
			out = append(out, MapOsmEvToPOI(fmt.Sprintf("ev:osm:%s:%d", el.Type, el.ID), lat, lon, el.Tags))
		}
		return out
	})
	if len(osmItems) > 0 {
		return osmItems
	}
	return s.loadPhotonEV(ctx, cell.CenterLat, cell.CenterLon)
}

// GetInBounds returns EV charging stations inside bounds from Open Data Hub and OSM/Photon.
func (s *EvChargerService) GetInBounds(ctx context.Context, bounds models.BoundingBox, limit int) []models.EverydayPoiRecord {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 140
	}

	var odhAll, osmOrFallback []models.EverydayPoiRecord
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		odhCtx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
		defer cancel()
		odhAll = s.ensureOdhLoaded(odhCtx)
		if len(odhAll) == 0 {
			s.odhMu.RLock()
			odhAll = s.odhCache
			s.odhMu.RUnlock()
		}
	}()
	go func() {
		defer wg.Done()
		osmOrFallback = s.loadOsmCell(ctx, bounds)
	}()
	wg.Wait()

	odhInBounds := FilterPOIsInBounds(odhAll, bounds, minInt(70, limit))
	osmInBounds := FilterPOIsInBounds(osmOrFallback, bounds, limit)
	combined := make([]models.EverydayPoiRecord, 0, len(odhInBounds)+len(osmInBounds))
	combined = append(combined, odhInBounds...)
	combined = append(combined, osmInBounds...)
	deduped := DedupePOIs(combined)
	if len(deduped) > limit {
		deduped = deduped[:limit]
	}
	return deduped
}

// ============================================================================
// Locker Service (from lockerService.ts)
// ============================================================================

const (
	defaultInPostAPIBase = "https://api-it-local-points.easypack24.net/v1/points"
	lockerCacheTTL       = 24 * time.Hour
)

// InPostPointRaw models an InPost public parcel locker/pickup point JSON item.
type InPostPointRaw struct {
	Name                string   `json:"name"`
	DisplayName         string   `json:"display_name"`
	Type                []string `json:"type"`
	Status              string   `json:"status"`
	LocationDescription string   `json:"location_description"`
	OpeningHours        string   `json:"opening_hours"`
	EasyAccessZone      *bool    `json:"easy_access_zone"`
	Location            *struct {
		Latitude  *float64 `json:"latitude"`
		Longitude *float64 `json:"longitude"`
	} `json:"location"`
	Address *struct {
		Line1 string `json:"line1"`
		Line2 string `json:"line2"`
	} `json:"address"`
	AddressDetails *struct {
		City string `json:"city"`
	} `json:"address_details"`
}

// ParseInPostPoints converts InPost point JSON records into EverydayPoiRecord items.
func ParseInPostPoints(items []InPostPointRaw) []models.EverydayPoiRecord {
	out := make([]models.EverydayPoiRecord, 0, len(items))
	for _, pt := range items {
		if pt.Location == nil || pt.Location.Latitude == nil || pt.Location.Longitude == nil || pt.Name == "" {
			continue
		}
		isLocker := false
		for _, t := range pt.Type {
			if t == "parcel_locker" {
				isLocker = true
				break
			}
		}
		var city, address string
		if pt.AddressDetails != nil {
			city = pt.AddressDetails.City
		}
		if pt.Address != nil {
			address = joinNonEmptyExcluding(", ", "", pt.Address.Line1, pt.Address.Line2)
		}
		h24 := strings.Contains(pt.OpeningHours, "24/7")

		title := pt.DisplayName
		if title == "" {
			if isLocker {
				title = "InPost Locker " + pt.Name
			} else {
				title = "InPost Point " + pt.Name
			}
		}
		subtitle := pt.LocationDescription
		if subtitle == "" {
			if isLocker {
				subtitle = "Locker automatico pacchi"
			} else {
				subtitle = "Punto ritiro / spedizione"
			}
		}
		status := "warn"
		if pt.Status == "Operating" {
			status = "ok"
		}
		badge := "Point"
		if isLocker {
			badge = "Locker"
			if h24 {
				badge = "Locker 24/7"
			}
		}
		kind := "pickup_point"
		if isLocker {
			kind = "parcel_locker"
		}
		var easyMetric, cityMetric any
		if pt.EasyAccessZone != nil {
			easyMetric = *pt.EasyAccessZone
		}
		if city != "" {
			cityMetric = city
		}

		out = append(out, models.EverydayPoiRecord{
			ID:           "locker:inpost:" + pt.Name,
			Layer:        string(models.LayerLocker),
			Category:     "locker",
			Title:        title,
			Subtitle:     subtitle,
			Lat:          *pt.Location.Latitude,
			Lon:          *pt.Location.Longitude,
			Source:       "InPost Italia (Public API)",
			Status:       status,
			Badge:        badge,
			Address:      firstNonEmpty(address, city),
			OpeningHours: pt.OpeningHours,
			Metrics: map[string]any{
				"kind":       kind,
				"h24":        h24,
				"easyAccess": easyMetric,
				"city":       cityMetric,
			},
		})
	}
	return out
}

// LockerService fetches parcel lockers and pickup points from InPost Italia cached by grid cell.
type LockerService struct {
	client    *http.Client
	apiBase   string
	cellCache *GridCellCache[models.EverydayPoiRecord]
}

// NewLockerService creates a LockerService.
func NewLockerService(client *http.Client, apiBase string) *LockerService {
	if client == nil {
		client = newDefaultHTTPClient(4500 * time.Millisecond)
	}
	if apiBase == "" {
		apiBase = defaultInPostAPIBase
	}
	return &LockerService{
		client:    client,
		apiBase:   apiBase,
		cellCache: NewGridCellCache[models.EverydayPoiRecord](lockerCacheTTL, 250, 30*time.Second),
	}
}

func (s *LockerService) fetchCell(ctx context.Context, key string, lat, lon float64, radiusM int) []models.EverydayPoiRecord {
	return s.cellCache.GetOrLoad(ctx, key, func(c context.Context) []models.EverydayPoiRecord {
		targetURL := fmt.Sprintf("%s?relative_point=%.4f,%.4f&max_distance=%d&status=Operating&per_page=80",
			s.apiBase, lat, lon, radiusM)
		var payload struct {
			Items []InPostPointRaw `json:"items"`
		}
		if !fetchJSON(c, s.client, targetURL, nil, 4500*time.Millisecond, &payload) {
			return []models.EverydayPoiRecord{}
		}
		return ParseInPostPoints(payload.Items)
	})
}

// GetInBounds returns InPost lockers inside bounds capped at limit (default 140).
func (s *LockerService) GetInBounds(ctx context.Context, bounds models.BoundingBox, limit int) []models.EverydayPoiRecord {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 140
	}
	cells := BoundsToGridCells(bounds, 0.14, 3)
	if len(cells) == 0 {
		cLat := (bounds.MinLat + bounds.MaxLat) / 2.0
		cLon := (bounds.MinLon + bounds.MaxLon) / 2.0
		key := fmt.Sprintf("inpost-wide:%d:%d", int(math.Round(cLat*2)), int(math.Round(cLon*2)))
		items := s.fetchCell(ctx, key, cLat, cLon, 25_000)
		return FilterPOIsInBounds(items, bounds, limit)
	}

	batches := make([][]models.EverydayPoiRecord, len(cells))
	var wg sync.WaitGroup
	for i, cell := range cells {
		wg.Add(1)
		go func(idx int, cs GridCellSpec) {
			defer wg.Done()
			batches[idx] = s.fetchCell(ctx, "inpost:"+cs.Key, cs.CenterLat, cs.CenterLon, 12_000)
		}(i, cell)
	}
	wg.Wait()

	flat := make([]models.EverydayPoiRecord, 0, 64)
	for _, b := range batches {
		flat = append(flat, b...)
	}
	return FilterPOIsInBounds(DedupePOIs(flat), bounds, limit)
}

// ============================================================================
// Essentials Service (from essentialsService.ts)
// ============================================================================

const (
	defaultOpenAedURL    = "https://openaedmap.org/api/v1/countries/IT.geojson"
	aedCacheTTL          = 24 * time.Hour
	essentialsCellTTL    = 24 * time.Hour
	essentialsMaxBodyLen = 16 << 20
)

// OpenAedFeature models one GeoJSON feature from OpenAEDMap Italy.
type OpenAedFeature struct {
	Geometry *struct {
		Type        string    `json:"type"`
		Coordinates []float64 `json:"coordinates"`
	} `json:"geometry"`
	Properties map[string]any `json:"properties"`
}

// ParseOpenAEDFeatures parses OpenAEDMap Italy GeoJSON features into EverydayPoiRecord items.
func ParseOpenAEDFeatures(features []OpenAedFeature) []models.EverydayPoiRecord {
	out := make([]models.EverydayPoiRecord, 0, len(features))
	for _, f := range features {
		if f.Geometry == nil || len(f.Geometry.Coordinates) < 2 {
			continue
		}
		lon, lat := f.Geometry.Coordinates[0], f.Geometry.Coordinates[1]
		if !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			continue
		}
		p := f.Properties
		if p == nil {
			p = map[string]any{}
		}
		osmID := anyToString(p["@osm_id"])
		if osmID == "" {
			osmID = fmt.Sprintf("%.5f:%.5f", lat, lon)
		}
		indoor := anyToString(p["indoor"]) == "yes"
		location := anyToString(p["defibrillator:location"])
		title := anyToString(p["name"])
		if title == "" {
			title = "Defibrillatore DAE"
		}
		subtitle := location
		if subtitle == "" {
			if indoor {
				subtitle = "Interno edificio"
			} else {
				subtitle = "Esterno / pubblico"
			}
		}
		status, badge := "ok", "DAE 24h"
		if indoor {
			status, badge = "neutral", "DAE Int."
		}
		var accessMetric any
		if acc := anyToString(p["access"]); acc != "" {
			accessMetric = acc
		}

		out = append(out, models.EverydayPoiRecord{
			ID:           "aed:openaed:" + osmID,
			Layer:        string(models.LayerEssentials),
			Category:     "aed",
			Title:        title,
			Subtitle:     subtitle,
			Lat:          lat,
			Lon:          lon,
			Source:       "OpenAEDMap / OSM (CC0-ODbL)",
			Status:       status,
			Badge:        badge,
			OpeningHours: anyToString(p["opening_hours"]),
			Phone:        anyToString(p["phone"]),
			Metrics: map[string]any{
				"indoor": indoor,
				"access": accessMetric,
			},
		})
	}
	return out
}

// EssentialsService provides defibrillators (OpenAEDMap), pharmacies, and drinking water (OSM/Photon).
type EssentialsService struct {
	client          *http.Client
	osm             *osmUpstreamClient
	openAedURL      string
	aedMu           sync.RWMutex
	aedCache        []models.EverydayPoiRecord
	aedFetchedAt    time.Time
	aedFlightMu     sync.Mutex
	aedInFlight     chan struct{}
	osmCellCache    *GridCellCache[models.EverydayPoiRecord]
	photonCellCache *GridCellCache[models.EverydayPoiRecord]
}

// NewEssentialsService creates an EssentialsService.
func NewEssentialsService(client *http.Client, osm *osmUpstreamClient, openAedURL string) *EssentialsService {
	if client == nil {
		client = newDefaultHTTPClient(10 * time.Second)
	}
	if osm == nil {
		osm = newOsmUpstreamClient(client)
	}
	if openAedURL == "" {
		openAedURL = defaultOpenAedURL
	}
	return &EssentialsService{
		client:          client,
		osm:             osm,
		openAedURL:      openAedURL,
		aedCache:        []models.EverydayPoiRecord{},
		osmCellCache:    NewGridCellCache[models.EverydayPoiRecord](essentialsCellTTL, 220, 30*time.Second),
		photonCellCache: NewGridCellCache[models.EverydayPoiRecord](30*time.Minute, 120, 30*time.Second),
	}
}

func (s *EssentialsService) ensureAedLoaded(ctx context.Context) []models.EverydayPoiRecord {
	s.aedMu.RLock()
	if time.Since(s.aedFetchedAt) < aedCacheTTL && len(s.aedCache) > 0 {
		out := make([]models.EverydayPoiRecord, len(s.aedCache))
		copy(out, s.aedCache)
		s.aedMu.RUnlock()
		return out
	}
	s.aedMu.RUnlock()

	s.aedFlightMu.Lock()
	if s.aedInFlight != nil {
		waitCh := s.aedInFlight
		s.aedFlightMu.Unlock()
		select {
		case <-waitCh:
		case <-ctx.Done():
		}
		s.aedMu.RLock()
		out := make([]models.EverydayPoiRecord, len(s.aedCache))
		copy(out, s.aedCache)
		s.aedMu.RUnlock()
		return out
	}
	ch := make(chan struct{})
	s.aedInFlight = ch
	s.aedFlightMu.Unlock()

	defer func() {
		s.aedFlightMu.Lock()
		s.aedInFlight = nil
		s.aedFlightMu.Unlock()
		close(ch)
	}()

	status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, s.openAedURL, nil, nil, 10*time.Second, essentialsMaxBodyLen)
	if err == nil && status >= 200 && status < 300 {
		var payload struct {
			Features []OpenAedFeature `json:"features"`
		}
		if json.Unmarshal(raw, &payload) == nil && payload.Features != nil {
			parsed := ParseOpenAEDFeatures(payload.Features)
			s.aedMu.Lock()
			s.aedCache = parsed
			s.aedFetchedAt = time.Now()
			s.aedMu.Unlock()
			return parsed
		}
	}

	s.aedMu.RLock()
	out := make([]models.EverydayPoiRecord, len(s.aedCache))
	copy(out, s.aedCache)
	s.aedMu.RUnlock()
	return out
}

func (s *EssentialsService) loadPhotonEssentials(ctx context.Context, centerLat, centerLon float64) []models.EverydayPoiRecord {
	key := fmt.Sprintf("ess-ph:%d:%d", int(math.Round(centerLat*5)), int(math.Round(centerLon*5)))
	return s.photonCellCache.GetOrLoad(ctx, key, func(c context.Context) []models.EverydayPoiRecord {
		var pharmFeats, waterFeats []PhotonFeatureRaw
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			pharmFeats = s.osm.fetchPhotonOsmTagFeatures(c, []string{"farmacia"}, "amenity:pharmacy", centerLat, centerLon, 40)
		}()
		go func() {
			defer wg.Done()
			waterFeats = s.osm.fetchPhotonOsmTagFeatures(c, []string{"fontanella", "acqua"}, "amenity:drinking_water", centerLat, centerLon, 35)
		}()
		wg.Wait()

		out := make([]models.EverydayPoiRecord, 0, len(pharmFeats)+len(waterFeats))
		for _, f := range pharmFeats {
			if f.Geometry == nil || len(f.Geometry.Coordinates) < 2 {
				continue
			}
			lon, lat := f.Geometry.Coordinates[0], f.Geometry.Coordinates[1]
			p := f.Properties
			var name, city, street, house, osmType string
			var osmID int64
			if p != nil {
				name, city, street, house, osmType, osmID = p.Name, p.City, p.Street, p.HouseNumber, p.OSMType, p.OSMID
			}
			elType := "node"
			if osmType == "W" {
				elType = "way"
			}
			idSuffix := fmt.Sprintf("%.5f:%.5f", lat, lon)
			if osmID != 0 {
				idSuffix = strconv.FormatInt(osmID, 10)
			}
			out = append(out, models.EverydayPoiRecord{
				ID:       "pharmacy:osm:" + elType + ":" + idSuffix,
				Layer:    string(models.LayerEssentials),
				Category: "pharmacy",
				Title:    firstNonEmpty(name, "Farmacia"),
				Subtitle: firstNonEmpty(city, "Farmacia"),
				Lat:      lat,
				Lon:      lon,
				Source:   "OpenStreetMap / Photon (ODbL)",
				Status:   "neutral",
				Badge:    "Farmacia",
				Address:  joinNonEmptyExcluding(" ", "", street, house, city),
			})
		}
		for _, f := range waterFeats {
			if f.Geometry == nil || len(f.Geometry.Coordinates) < 2 {
				continue
			}
			lon, lat := f.Geometry.Coordinates[0], f.Geometry.Coordinates[1]
			p := f.Properties
			var name, city, street string
			var osmID int64
			if p != nil {
				name, city, street, osmID = p.Name, p.City, p.Street, p.OSMID
			}
			idSuffix := fmt.Sprintf("%.5f:%.5f", lat, lon)
			if osmID != 0 {
				idSuffix = strconv.FormatInt(osmID, 10)
			}
			out = append(out, models.EverydayPoiRecord{
				ID:       "water:osm:node:" + idSuffix,
				Layer:    string(models.LayerEssentials),
				Category: "water",
				Title:    firstNonEmpty(name, "Fontanella acqua potabile"),
				Subtitle: firstNonEmpty(street, city, "Acqua potabile gratuita"),
				Lat:      lat,
				Lon:      lon,
				Source:   "OpenStreetMap / Photon (ODbL)",
				Status:   "ok",
				Badge:    "Acqua",
			})
		}
		return out
	})
}

func (s *EssentialsService) loadPharmacyAndWater(ctx context.Context, bounds models.BoundingBox) []models.EverydayPoiRecord {
	cells := BoundsToGridCells(bounds, 0.14, 2)
	cLat := (bounds.MinLat + bounds.MaxLat) / 2.0
	cLon := (bounds.MinLon + bounds.MaxLon) / 2.0
	var cell GridCellSpec
	if len(cells) > 0 {
		cell = cells[0]
	} else {
		cell = GridCellSpec{
			Key:       fmt.Sprintf("wide:%d:%d", int(math.Round(cLat*4)), int(math.Round(cLon*4))),
			MinLat:    cLat - 0.12,
			MaxLat:    cLat + 0.12,
			MinLon:    cLon - 0.12,
			MaxLon:    cLon + 0.12,
			CenterLat: cLat,
			CenterLon: cLon,
		}
	}

	osmItems := s.osmCellCache.GetOrLoad(ctx, "ess:"+cell.Key, func(c context.Context) []models.EverydayPoiRecord {
		var elements []OverpassElement
		if !s.osm.isOverpassInCooldown() {
			q := fmt.Sprintf(`[out:json][timeout:5];(node["amenity"="pharmacy"](%v,%v,%v,%v);way["amenity"="pharmacy"](%v,%v,%v,%v);node["amenity"="drinking_water"](%v,%v,%v,%v););out center 100;`,
				cell.MinLat, cell.MinLon, cell.MaxLat, cell.MaxLon,
				cell.MinLat, cell.MinLon, cell.MaxLat, cell.MaxLon,
				cell.MinLat, cell.MinLon, cell.MaxLat, cell.MaxLon)
			elements = s.osm.fetchOverpassElements(c, q, 2200*time.Millisecond)
		}
		if len(elements) == 0 {
			cellBox := models.BoundingBox{MinLat: cell.MinLat, MaxLat: cell.MaxLat, MinLon: cell.MinLon, MaxLon: cell.MaxLon}
			var pharmEls, waterEls []OverpassElement
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				pharmEls = s.osm.fetchNominatimAmenityElements(c, "pharmacy", cellBox, 40, 3*time.Second)
			}()
			go func() {
				defer wg.Done()
				waterEls = s.osm.fetchNominatimAmenityElements(c, "drinking_water", cellBox, 30, 3*time.Second)
			}()
			wg.Wait()
			elements = append(pharmEls, waterEls...)
		}

		out := make([]models.EverydayPoiRecord, 0, len(elements))
		for _, el := range elements {
			lat, lon, ok := ExtractOverpassCoords(el)
			if !ok {
				continue
			}
			tags := el.Tags
			if tags == nil {
				tags = map[string]string{}
			}
			switch tags["amenity"] {
			case "pharmacy":
				addr := joinNonEmptyExcluding(" ", "", tags["addr:street"], tags["addr:housenumber"])
				is24 := strings.Contains(tags["opening_hours"], "24/7")
				subtitle, status, badge := "Farmacia", "neutral", "Farmacia"
				if tags["dispensing"] == "yes" {
					subtitle = "Farmacia con preparazione"
				}
				if is24 {
					status, badge = "ok", "24/7"
				}
				out = append(out, models.EverydayPoiRecord{
					ID:           fmt.Sprintf("pharmacy:osm:%s:%d", el.Type, el.ID),
					Layer:        string(models.LayerEssentials),
					Category:     "pharmacy",
					Title:        firstNonEmpty(tags["name"], "Farmacia"),
					Subtitle:     subtitle,
					Lat:          lat,
					Lon:          lon,
					Source:       "OpenStreetMap (ODbL)",
					Status:       status,
					Badge:        badge,
					Address:      addr,
					Phone:        firstNonEmpty(tags["phone"], tags["contact:phone"]),
					OpeningHours: tags["opening_hours"],
				})
			case "drinking_water":
				subtitle := "Acqua potabile gratuita"
				if tags["bottle"] == "yes" {
					subtitle = "Riempimento borracce"
				}
				out = append(out, models.EverydayPoiRecord{
					ID:       fmt.Sprintf("water:osm:%s:%d", el.Type, el.ID),
					Layer:    string(models.LayerEssentials),
					Category: "water",
					Title:    firstNonEmpty(tags["name"], "Fontanella acqua potabile"),
					Subtitle: subtitle,
					Lat:      lat,
					Lon:      lon,
					Source:   "OpenStreetMap (ODbL)",
					Status:   "ok",
					Badge:    "Acqua",
				})
			}
		}
		return out
	})
	if len(osmItems) > 0 {
		return osmItems
	}
	return s.loadPhotonEssentials(ctx, cell.CenterLat, cell.CenterLon)
}

// GetInBounds returns AEDs, pharmacies, and drinking water fountains inside bounds filtered by subfilter.
func (s *EssentialsService) GetInBounds(
	ctx context.Context,
	bounds models.BoundingBox,
	subfilter string,
	limit int,
) []models.EverydayPoiRecord {
	if ctx == nil {
		ctx = context.Background()
	}
	if subfilter == "" {
		subfilter = "all"
	}
	if limit <= 0 {
		limit = 140
	}

	needAed := subfilter == "all" || subfilter == "aed"
	needOsm := subfilter == "all" || subfilter == "pharmacy" || subfilter == "water"

	var aedAll, osmItems []models.EverydayPoiRecord
	var wg sync.WaitGroup
	if needAed {
		wg.Add(1)
		go func() {
			defer wg.Done()
			aedCtx, cancel := context.WithTimeout(ctx, 2800*time.Millisecond)
			defer cancel()
			aedAll = s.ensureAedLoaded(aedCtx)
			if len(aedAll) == 0 {
				s.aedMu.RLock()
				aedAll = s.aedCache
				s.aedMu.RUnlock()
			}
		}()
	}
	if needOsm {
		wg.Add(1)
		go func() {
			defer wg.Done()
			osmItems = s.loadPharmacyAndWater(ctx, bounds)
		}()
	}
	wg.Wait()

	filteredOsm := osmItems
	if subfilter != "all" {
		filteredOsm = make([]models.EverydayPoiRecord, 0, len(osmItems))
		for _, item := range osmItems {
			if item.Category == subfilter {
				filteredOsm = append(filteredOsm, item)
			}
		}
	}

	var aedInBounds []models.EverydayPoiRecord
	if needAed {
		aedInBounds = FilterPOIsInBounds(aedAll, bounds, minInt(50, limit))
	}
	osmInBounds := FilterPOIsInBounds(filteredOsm, bounds, limit)
	combined := make([]models.EverydayPoiRecord, 0, len(osmInBounds)+len(aedInBounds))
	combined = append(combined, osmInBounds...)
	combined = append(combined, aedInBounds...)
	deduped := DedupePOIs(combined)
	if len(deduped) > limit {
		deduped = deduped[:limit]
	}
	return deduped
}

// ============================================================================
// Traffic & ZTL Service (from trafficZtlService.ts)
// ============================================================================

const (
	defaultFiveTTrafficURL = "https://opendata.5t.torino.it/get_fdt"
	defaultFiveTZtlURL     = "https://opendata.5t.torino.it/get_access_control"
	trafficCacheTTL        = 90 * time.Second
	ztlCacheTTL            = 30 * time.Minute
)

var (
	fdtDataRe   = regexp.MustCompile(`(?is)<FDT_data\b([^>]*)>(.*?)</FDT_data>`)
	speedFlowRe = regexp.MustCompile(`(?is)<speedflow\b([^>]*)/?>`)
	ztlBlockRe  = regexp.MustCompile(`(?is)<ztl\b([^>]*)>(.*?)</ztl>`)
	ztlPointRe  = regexp.MustCompile(`(?is)<point\b([^>]*)/?>`)
)

// Parse5tTrafficXML parses 5T Torino XML get_fdt traffic flow sensors into EverydayPoiRecord markers.
func Parse5tTrafficXML(xmlStr string) []models.EverydayPoiRecord {
	items := make([]models.EverydayPoiRecord, 0)
	var generatedAt string
	if m := torinoGenTimeRe.FindStringSubmatch(xmlStr); len(m) > 1 {
		generatedAt = m[1]
	}

	for _, match := range fdtDataRe.FindAllStringSubmatch(xmlStr, -1) {
		attrs := extractXMLAttributes(match[1])
		inner := match[2]
		lat, okLat := toFloat64(attrs["lat"])
		lon, okLon := toFloat64(attrs["lng"])
		if !okLat || !okLon {
			continue
		}
		sfMatch := speedFlowRe.FindStringSubmatch(inner)
		var sfAttrs map[string]string
		if len(sfMatch) > 1 {
			sfAttrs = extractXMLAttributes(sfMatch[1])
		} else {
			sfAttrs = map[string]string{}
		}
		speed, _ := toFloat64(sfAttrs["speed"])
		flow, _ := toFloat64(sfAttrs["flow"])
		if speed <= 0 && flow <= 0 {
			continue
		}

		road := firstNonEmpty(attrs["Road_name"], "Sensore Traffico 5T")
		dir := ""
		if attrs["direction"] == "positive" {
			dir = "Dir. + · "
		} else if attrs["direction"] == "negative" {
			dir = "Dir. - · "
		}
		status := "ok"
		if speed > 0 && speed < 18 {
			status = "critical"
		} else if speed > 0 && speed < 32 {
			status = "warn"
		}
		badge := fmt.Sprintf("%.0f v/h", math.Round(flow))
		if speed > 0 {
			badge = fmt.Sprintf("%.0f km/h", math.Round(speed))
		}
		idSuffix := attrs["lcd1"]
		if idSuffix == "" {
			idSuffix = fmt.Sprintf("%.5f:%.5f", lat, lon)
		}
		var speedMetric any
		if speed > 0 {
			speedMetric = math.Round(speed)
		}
		var accMetric any
		if attrs["accuracy"] != "" {
			accMetric = attrs["accuracy"]
		}

		items = append(items, models.EverydayPoiRecord{
			ID:        "traffic:5t:" + idSuffix,
			Layer:     string(models.LayerTraffic),
			Category:  "traffic",
			Title:     road,
			Subtitle:  fmt.Sprintf("%sFlusso %.0f veic/h", dir, math.Round(flow)),
			Lat:       lat,
			Lon:       lon,
			Source:    "5T Torino Open Data",
			Status:    status,
			Badge:     badge,
			UpdatedAt: generatedAt,
			Metrics: map[string]any{
				"speedKmh":       speedMetric,
				"flowVehPerHour": math.Round(flow),
				"accuracy":       accMetric,
			},
		})
	}
	return items
}

// Parse5tZtlXML parses 5T Torino XML get_access_control ZTL polylines into closed GeoJSON polygons.
func Parse5tZtlXML(xmlStr string) []models.ZtlZonePolygon {
	zones := make([]models.ZtlZonePolygon, 0)
	for _, match := range ztlBlockRe.FindAllStringSubmatch(xmlStr, -1) {
		attrs := extractXMLAttributes(match[1])
		body := match[2]
		ring := make([][]float64, 0, 16)
		for _, ptMatch := range ztlPointRe.FindAllStringSubmatch(body, -1) {
			pAttrs := extractXMLAttributes(ptMatch[1])
			lat, okLat := toFloat64(pAttrs["lat"])
			lon, okLon := toFloat64(pAttrs["lng"])
			if okLat && okLon {
				ring = append(ring, []float64{lon, lat})
			}
		}
		if len(ring) < 3 {
			continue
		}
		first, last := ring[0], ring[len(ring)-1]
		if first[0] != last[0] || first[1] != last[1] {
			ring = append(ring, []float64{first[0], first[1]})
		}
		idPart := firstNonEmpty(attrs["id"], attrs["name"], strconv.Itoa(len(zones)))
		name := firstNonEmpty(attrs["name"], fmt.Sprintf("ZTL #%s", firstNonEmpty(attrs["id"], strconv.Itoa(len(zones)+1))))
		zones = append(zones, models.ZtlZonePolygon{
			ID:           "ztl:5t:" + idPart,
			Name:         name,
			City:         "Torino",
			Source:       "5T Torino Open Data",
			StatusLabel:  "Area ZTL monitorata",
			ScheduleText: "Verifica varchi attivi e fascia oraria locale prima dell’accesso.",
			Geometry: map[string]any{
				"type":        "Polygon",
				"coordinates": [][][]float64{ring},
			},
		})
	}
	return zones
}

// TrafficZtlService provides 5T traffic flow sensors and ZTL zone polygons.
type TrafficZtlService struct {
	client     *http.Client
	trafficURL string
	ztlURL     string

	trafficMu        sync.RWMutex
	trafficCache     []models.EverydayPoiRecord
	trafficFetchedAt time.Time
	trafficFlightMu  sync.Mutex
	trafficInFlight  chan struct{}

	ztlMu        sync.RWMutex
	ztlCache     []models.ZtlZonePolygon
	ztlFetchedAt time.Time
	ztlFlightMu  sync.Mutex
	ztlInFlight  chan struct{}
}

// NewTrafficZtlService creates a TrafficZtlService.
func NewTrafficZtlService(client *http.Client, trafficURL, ztlURL string) *TrafficZtlService {
	if client == nil {
		client = newDefaultHTTPClient(8 * time.Second)
	}
	if trafficURL == "" {
		trafficURL = defaultFiveTTrafficURL
	}
	if ztlURL == "" {
		ztlURL = defaultFiveTZtlURL
	}
	return &TrafficZtlService{
		client:       client,
		trafficURL:   trafficURL,
		ztlURL:       ztlURL,
		trafficCache: []models.EverydayPoiRecord{},
		ztlCache:     []models.ZtlZonePolygon{},
	}
}

func (s *TrafficZtlService) ensureTrafficLoaded(ctx context.Context) []models.EverydayPoiRecord {
	s.trafficMu.RLock()
	if time.Since(s.trafficFetchedAt) < trafficCacheTTL && len(s.trafficCache) > 0 {
		out := make([]models.EverydayPoiRecord, len(s.trafficCache))
		copy(out, s.trafficCache)
		s.trafficMu.RUnlock()
		return out
	}
	s.trafficMu.RUnlock()

	s.trafficFlightMu.Lock()
	if s.trafficInFlight != nil {
		waitCh := s.trafficInFlight
		s.trafficFlightMu.Unlock()
		select {
		case <-waitCh:
		case <-ctx.Done():
		}
		s.trafficMu.RLock()
		out := make([]models.EverydayPoiRecord, len(s.trafficCache))
		copy(out, s.trafficCache)
		s.trafficMu.RUnlock()
		return out
	}
	ch := make(chan struct{})
	s.trafficInFlight = ch
	s.trafficFlightMu.Unlock()

	defer func() {
		s.trafficFlightMu.Lock()
		s.trafficInFlight = nil
		s.trafficFlightMu.Unlock()
		close(ch)
	}()

	status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, s.trafficURL, nil, nil, 8*time.Second, enrichmentMaxBodyLen)
	if err == nil && status >= 200 && status < 300 {
		parsed := Parse5tTrafficXML(string(raw))
		if len(parsed) > 0 {
			s.trafficMu.Lock()
			s.trafficCache = parsed
			s.trafficFetchedAt = time.Now()
			s.trafficMu.Unlock()
			return parsed
		}
	}

	s.trafficMu.RLock()
	out := make([]models.EverydayPoiRecord, len(s.trafficCache))
	copy(out, s.trafficCache)
	s.trafficMu.RUnlock()
	return out
}

func (s *TrafficZtlService) ensureZtlLoaded(ctx context.Context) []models.ZtlZonePolygon {
	s.ztlMu.RLock()
	if time.Since(s.ztlFetchedAt) < ztlCacheTTL && len(s.ztlCache) > 0 {
		out := make([]models.ZtlZonePolygon, len(s.ztlCache))
		copy(out, s.ztlCache)
		s.ztlMu.RUnlock()
		return out
	}
	s.ztlMu.RUnlock()

	s.ztlFlightMu.Lock()
	if s.ztlInFlight != nil {
		waitCh := s.ztlInFlight
		s.ztlFlightMu.Unlock()
		select {
		case <-waitCh:
		case <-ctx.Done():
		}
		s.ztlMu.RLock()
		out := make([]models.ZtlZonePolygon, len(s.ztlCache))
		copy(out, s.ztlCache)
		s.ztlMu.RUnlock()
		return out
	}
	ch := make(chan struct{})
	s.ztlInFlight = ch
	s.ztlFlightMu.Unlock()

	defer func() {
		s.ztlFlightMu.Lock()
		s.ztlInFlight = nil
		s.ztlFlightMu.Unlock()
		close(ch)
	}()

	status, _, raw, err := doFetchBytes(ctx, s.client, http.MethodGet, s.ztlURL, nil, nil, 8*time.Second, enrichmentMaxBodyLen)
	if err == nil && status >= 200 && status < 300 {
		parsed := Parse5tZtlXML(string(raw))
		if len(parsed) > 0 {
			s.ztlMu.Lock()
			s.ztlCache = parsed
			s.ztlFetchedAt = time.Now()
			s.ztlMu.Unlock()
			return parsed
		}
	}

	s.ztlMu.RLock()
	out := make([]models.ZtlZonePolygon, len(s.ztlCache))
	copy(out, s.ztlCache)
	s.ztlMu.RUnlock()
	return out
}

// GetInBounds returns traffic sensor items and ZTL polygons intersecting bounds.
func (s *TrafficZtlService) GetInBounds(
	ctx context.Context,
	bounds models.BoundingBox,
	limit int,
) ([]models.EverydayPoiRecord, []models.ZtlZonePolygon) {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 140
	}

	var trafficAll []models.EverydayPoiRecord
	var ztlAll []models.ZtlZonePolygon
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		trafficAll = s.ensureTrafficLoaded(ctx)
	}()
	go func() {
		defer wg.Done()
		ztlAll = s.ensureZtlLoaded(ctx)
	}()
	wg.Wait()

	items := FilterPOIsInBounds(trafficAll, bounds, limit)
	ztlZones := make([]models.ZtlZonePolygon, 0)
	for _, z := range ztlAll {
		geomMap, ok := z.Geometry.(map[string]any)
		if !ok || geomMap["type"] != "Polygon" {
			continue
		}
		coords, ok := geomMap["coordinates"].([][][]float64)
		if !ok || len(coords) == 0 {
			continue
		}
		ring := coords[0]
		for _, pt := range ring {
			if len(pt) >= 2 &&
				pt[1] >= bounds.MinLat-0.1 && pt[1] <= bounds.MaxLat+0.1 &&
				pt[0] >= bounds.MinLon-0.1 && pt[0] <= bounds.MaxLon+0.1 {
				ztlZones = append(ztlZones, z)
				break
			}
		}
	}
	return items, ztlZones
}

// ============================================================================
// Unified Everyday Service (from everydayService.ts)
// ============================================================================

const everydayLayerDeadline = 8 * time.Second

// EverydayQueryOptions configures layer aggregation on EverydayService.GetInBounds.
type EverydayQueryOptions struct {
	EssentialsSubfilter string
	MaxPerLayer         int
	MaxTotal            int
}

// EverydayOption configures an EverydayService instance.
type EverydayOption func(*EverydayService)

// WithEverydayHTTPClient sets a shared custom HTTP client across everyday subservices.
func WithEverydayHTTPClient(client *http.Client) EverydayOption {
	return func(s *EverydayService) {
		if client == nil {
			return
		}
		osm := newOsmUpstreamClient(client)
		s.EV = NewEvChargerService(client, osm, "")
		s.AirWeather = NewAirQualityWeatherService(WithEnvironmentHTTPClient(client))
		s.TrafficZtl = NewTrafficZtlService(client, "", "")
		s.Locker = NewLockerService(client, "")
		s.Alerts = NewAlertsService(WithAlertsHTTPClient(client))
		s.Essentials = NewEssentialsService(client, osm, "")
	}
}

// EverydayService coordinates all 6 everyday open-data layers and point environment lookups.
type EverydayService struct {
	EV         *EvChargerService
	AirWeather *AirQualityWeatherService
	TrafficZtl *TrafficZtlService
	Locker     *LockerService
	Alerts     *AlertsService
	Essentials *EssentialsService

	poiIndex *ttlLRUCache[string, models.EverydayPoiRecord]
}

// NewEverydayService creates an EverydayService with all 6 layer services initialized.
func NewEverydayService(opts ...EverydayOption) *EverydayService {
	client := newDefaultHTTPClient(8 * time.Second)
	osm := newOsmUpstreamClient(client)
	s := &EverydayService{
		EV:         NewEvChargerService(client, osm, ""),
		AirWeather: NewAirQualityWeatherService(WithEnvironmentHTTPClient(client)),
		TrafficZtl: NewTrafficZtlService(client, "", ""),
		Locker:     NewLockerService(client, ""),
		Alerts:     NewAlertsService(WithAlertsHTTPClient(client)),
		Essentials: NewEssentialsService(client, osm, ""),
		poiIndex:   newTTLLRUCache[string, models.EverydayPoiRecord](4000),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

func (s *EverydayService) rememberPOIs(items []models.EverydayPoiRecord) {
	for _, item := range items {
		s.poiIndex.Set(item.ID, item, time.Time{})
	}
}

// GetByID retrieves a previously fetched everyday POI by ID from the bounded in-memory index.
func (s *EverydayService) GetByID(id string) (models.EverydayPoiRecord, bool) {
	return s.poiIndex.Get(id, time.Now())
}

// GetInBounds fetches requested everyday layers concurrently within bounded per-layer deadlines.
func (s *EverydayService) GetInBounds(
	ctx context.Context,
	bounds models.BoundingBox,
	layers []models.EverydayLayerKey,
	opts EverydayQueryOptions,
) models.EverydayOverlayResponse {
	if ctx == nil {
		ctx = context.Background()
	}

	validLayer := func(l models.EverydayLayerKey) bool {
		switch l {
		case models.LayerEV, models.LayerAir, models.LayerTraffic, models.LayerLocker, models.LayerAlerts, models.LayerEssentials:
			return true
		default:
			return false
		}
	}

	seenLayers := make(map[models.EverydayLayerKey]struct{}, len(layers))
	requested := make([]models.EverydayLayerKey, 0, len(layers))
	for _, l := range layers {
		if !validLayer(l) {
			continue
		}
		if _, dup := seenLayers[l]; dup {
			continue
		}
		seenLayers[l] = struct{}{}
		requested = append(requested, l)
	}
	if len(requested) == 0 {
		return models.EverydayOverlayResponse{
			Total:    0,
			Counts:   map[string]int{},
			Items:    []models.EverydayPoiRecord{},
			ZtlZones: []models.ZtlZonePolygon{},
		}
	}

	totalCap := opts.MaxTotal
	if totalCap <= 0 {
		totalCap = 320
	}
	perLayerCap := opts.MaxPerLayer
	if perLayerCap <= 0 {
		perLayerCap = int(math.Ceil(float64(totalCap)/float64(len(requested)))) + 20
		if perLayerCap < 60 {
			perLayerCap = 60
		}
		if perLayerCap > 120 {
			perLayerCap = 120
		}
	}
	subfilter := opts.EssentialsSubfilter
	if subfilter == "" {
		subfilter = "all"
	}

	var mu sync.Mutex
	counts := make(map[string]int, len(requested))
	buckets := make([][]models.EverydayPoiRecord, len(requested))
	ztlZones := []models.ZtlZonePolygon{}

	var wg sync.WaitGroup
	for i, layer := range requested {
		wg.Add(1)
		go func(idx int, lk models.EverydayLayerKey) {
			defer wg.Done()
			layerCtx, cancel := context.WithTimeout(ctx, everydayLayerDeadline)
			defer cancel()

			var items []models.EverydayPoiRecord
			var zones []models.ZtlZonePolygon
			switch lk {
			case models.LayerEV:
				items = s.EV.GetInBounds(layerCtx, bounds, perLayerCap)
			case models.LayerAir:
				items = s.AirWeather.GetInBounds(layerCtx, bounds, perLayerCap)
			case models.LayerTraffic:
				items, zones = s.TrafficZtl.GetInBounds(layerCtx, bounds, perLayerCap)
			case models.LayerLocker:
				items = s.Locker.GetInBounds(layerCtx, bounds, perLayerCap)
			case models.LayerAlerts:
				items = s.Alerts.GetInBounds(layerCtx, bounds, perLayerCap)
			case models.LayerEssentials:
				items = s.Essentials.GetInBounds(layerCtx, bounds, subfilter, perLayerCap)
			}

			mu.Lock()
			counts[string(lk)] = len(items)
			buckets[idx] = items
			if lk == models.LayerTraffic && zones != nil {
				ztlZones = zones
			}
			mu.Unlock()
		}(i, layer)
	}
	wg.Wait()

	nonEmptyBuckets := make([][]models.EverydayPoiRecord, 0, len(buckets))
	for _, b := range buckets {
		if len(b) > 0 {
			nonEmptyBuckets = append(nonEmptyBuckets, b)
		}
	}
	interleaved := InterleaveRoundRobin(nonEmptyBuckets, totalCap*2)
	deduped := DedupePOIs(interleaved)
	if len(deduped) > totalCap {
		deduped = deduped[:totalCap]
	}
	s.rememberPOIs(deduped)

	return models.EverydayOverlayResponse{
		Total:    len(deduped),
		Counts:   counts,
		Items:    deduped,
		ZtlZones: ztlZones,
	}
}

// GetEnvironmentPoint delegates point weather/air/pollen/anti-smog queries to AirQualityWeatherService.
func (s *EverydayService) GetEnvironmentPoint(ctx context.Context, lat, lon float64) models.EnvironmentPointSummary {
	return s.AirWeather.GetPointSummary(ctx, lat, lon)
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
