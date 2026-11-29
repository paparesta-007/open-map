package poi

import (
	"context"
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
	defaultMimitStationsURL = "https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv"
	defaultMimitPricesURL   = "https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv"
	fuelRefreshInterval     = 6 * time.Hour
	fuelFetchTimeout        = 25 * time.Second
	fuelMaxBodyLen          = 64 << 20 // 64 MB cap for MIMIT CSV exports
)

var (
	mimitDateRe = regexp.MustCompile(`(\d{4}-\d{2}-\d{2}|\d{2}/\d{2}/\d{4})`)
	mimitHeaders = map[string]string{
		"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
		"Accept":     "text/csv,text/plain,*/*",
	}
	fuelPriority = map[string]int{
		"Benzina": 0,
		"Gasolio": 1,
		"GPL":     2,
		"Metano":  3,
	}
)

func cleanCell(raw string) string {
	if raw == "" {
		return ""
	}
	raw = strings.TrimPrefix(raw, "\ufeff")
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(strings.ReplaceAll(raw, "\t", " "), " "))
}

func detectDelimiter(headerLine string) string {
	pipes := strings.Count(headerLine, "|")
	semis := strings.Count(headerLine, ";")
	if pipes >= semis && pipes >= 2 {
		return "|"
	}
	if semis >= 2 {
		return ";"
	}
	return "|"
}

func parseExtractionDate(firstLine string) string {
	trimmed := strings.TrimSpace(strings.TrimPrefix(firstLine, "\ufeff"))
	if trimmed == "" {
		return ""
	}
	if m := mimitDateRe.FindStringSubmatch(trimmed); len(m) > 1 {
		return m[1]
	}
	return trimmed
}

// NormalizeFuelCategory normalizes raw MIMIT fuel descriptions to canonical categories where applicable.
func NormalizeFuelCategory(desc string) string {
	lower := strings.ToLower(strings.TrimSpace(desc))
	if lower == "benzina" || strings.HasPrefix(lower, "benzina ") {
		return "Benzina"
	}
	if lower == "gasolio" ||
		lower == "diesel" ||
		strings.Contains(lower, "blue diesel") ||
		strings.Contains(lower, "hi-q diesel") ||
		strings.Contains(lower, "excellium diesel") ||
		strings.Contains(lower, "diesel supreme") ||
		strings.Contains(lower, "hvo") {
		if lower == "gasolio" {
			return "Gasolio"
		}
		return cleanCell(desc)
	}
	if lower == "gpl" {
		return "GPL"
	}
	if lower == "metano" ||
		strings.Contains(lower, "gnl") ||
		strings.Contains(lower, "lng") ||
		strings.Contains(lower, "cng") {
		if lower == "metano" {
			return "Metano"
		}
		return cleanCell(desc)
	}
	return cleanCell(desc)
}

func indexOfHeader(headers []string, name string) int {
	for i, h := range headers {
		if h == name {
			return i
		}
	}
	return -1
}

func safeCol(cols []string, idx int) string {
	if idx < 0 || idx >= len(cols) {
		return ""
	}
	return cols[idx]
}

// ParseMimitStationsCSV parses MIMIT active stations CSV into a map keyed by station ID.
func ParseMimitStationsCSV(rawCSV string) (string, map[string]*models.FuelStationRecord) {
	lines := strings.Split(strings.ReplaceAll(rawCSV, "\r\n", "\n"), "\n")
	stationsByID := make(map[string]*models.FuelStationRecord)
	headerIdx := -1
	delimiter := "|"
	extractedAt := ""

	limit := 5
	if len(lines) < limit {
		limit = len(lines)
	}
	for i := 0; i < limit; i++ {
		trimmed := strings.TrimSpace(strings.TrimPrefix(lines[i], "\ufeff"))
		if trimmed == "" {
			continue
		}
		if strings.Contains(trimmed, "idImpianto") {
			headerIdx = i
			delimiter = detectDelimiter(trimmed)
			break
		}
		if extractedAt == "" {
			extractedAt = parseExtractionDate(trimmed)
		}
	}
	if headerIdx < 0 {
		return extractedAt, stationsByID
	}

	rawHeaders := strings.Split(lines[headerIdx], delimiter)
	headers := make([]string, len(rawHeaders))
	for i, h := range rawHeaders {
		headers[i] = strings.TrimSpace(strings.TrimPrefix(h, "\ufeff"))
	}

	idIdx := indexOfHeader(headers, "idImpianto")
	opIdx := indexOfHeader(headers, "Gestore")
	brandIdx := indexOfHeader(headers, "Bandiera")
	typeIdx := indexOfHeader(headers, "Tipo Impianto")
	nameIdx := indexOfHeader(headers, "Nome Impianto")
	addrIdx := indexOfHeader(headers, "Indirizzo")
	cityIdx := indexOfHeader(headers, "Comune")
	provIdx := indexOfHeader(headers, "Provincia")
	latIdx := indexOfHeader(headers, "Latitudine")
	lonIdx := indexOfHeader(headers, "Longitudine")
	if idIdx < 0 || latIdx < 0 || lonIdx < 0 {
		return extractedAt, stationsByID
	}

	for i := headerIdx + 1; i < len(lines); i++ {
		line := lines[i]
		if len(line) < 6 {
			continue
		}
		cols := strings.Split(line, delimiter)
		id := cleanCell(safeCol(cols, idIdx))
		if id == "" {
			continue
		}

		rawLat := strings.ReplaceAll(cleanCell(safeCol(cols, latIdx)), ",", ".")
		rawLon := strings.ReplaceAll(cleanCell(safeCol(cols, lonIdx)), ",", ".")
		lat, errLat := strconv.ParseFloat(rawLat, 64)
		lon, errLon := strconv.ParseFloat(rawLon, 64)
		if errLat != nil || errLon != nil ||
			!geo.IsFinite(lat) || !geo.IsFinite(lon) ||
			lat < 34 || lat > 48.5 || lon < 5 || lon > 20 {
			continue
		}

		brand := cleanCell(safeCol(cols, brandIdx))
		if brand == "" {
			brand = "Pompe Bianche"
		}
		name := cleanCell(safeCol(cols, nameIdx))
		if name == "" {
			name = brand
		}
		stType := cleanCell(safeCol(cols, typeIdx))
		if stType == "" {
			stType = "Stradale"
		}

		stationsByID[id] = &models.FuelStationRecord{
			ID:          id,
			Operator:    cleanCell(safeCol(cols, opIdx)),
			Brand:       brand,
			StationType: stType,
			Name:        name,
			Address:     cleanCell(safeCol(cols, addrIdx)),
			City:        cleanCell(safeCol(cols, cityIdx)),
			Province:    cleanCell(safeCol(cols, provIdx)),
			Lat:         lat,
			Lon:         lon,
			Prices:      []models.FuelPriceEntry{},
		}
	}

	return extractedAt, stationsByID
}

// ParseMimitPricesCSV parses MIMIT daily fuel prices CSV and attaches sorted price entries to matching stations.
func ParseMimitPricesCSV(rawCSV string, stationsByID map[string]*models.FuelStationRecord) string {
	lines := strings.Split(strings.ReplaceAll(rawCSV, "\r\n", "\n"), "\n")
	headerIdx := -1
	delimiter := "|"
	extractedAt := ""

	limit := 5
	if len(lines) < limit {
		limit = len(lines)
	}
	for i := 0; i < limit; i++ {
		trimmed := strings.TrimSpace(strings.TrimPrefix(lines[i], "\ufeff"))
		if trimmed == "" {
			continue
		}
		if strings.Contains(trimmed, "idImpianto") && strings.Contains(trimmed, "prezzo") {
			headerIdx = i
			delimiter = detectDelimiter(trimmed)
			break
		}
		if extractedAt == "" {
			extractedAt = parseExtractionDate(trimmed)
		}
	}
	if headerIdx < 0 {
		return extractedAt
	}

	rawHeaders := strings.Split(lines[headerIdx], delimiter)
	headers := make([]string, len(rawHeaders))
	for i, h := range rawHeaders {
		headers[i] = strings.TrimSpace(strings.TrimPrefix(h, "\ufeff"))
	}

	idIdx := indexOfHeader(headers, "idImpianto")
	fuelIdx := indexOfHeader(headers, "descCarburante")
	priceIdx := indexOfHeader(headers, "prezzo")
	selfIdx := indexOfHeader(headers, "isSelf")
	dtIdx := indexOfHeader(headers, "dtComu")
	if idIdx < 0 || fuelIdx < 0 || priceIdx < 0 {
		return extractedAt
	}

	for i := headerIdx + 1; i < len(lines); i++ {
		line := lines[i]
		if len(line) < 6 {
			continue
		}
		cols := strings.Split(line, delimiter)
		id := cleanCell(safeCol(cols, idIdx))
		station, ok := stationsByID[id]
		if !ok {
			continue
		}

		priceStr := strings.ReplaceAll(cleanCell(safeCol(cols, priceIdx)), ",", ".")
		price, err := strconv.ParseFloat(priceStr, 64)
		if err != nil || !geo.IsFinite(price) || price <= 0.3 || price >= 6.0 {
			continue
		}
		fuel := cleanCell(safeCol(cols, fuelIdx))
		if fuel == "" {
			continue
		}

		station.Prices = append(station.Prices, models.FuelPriceEntry{
			Fuel:      fuel,
			Price:     price,
			IsSelf:    cleanCell(safeCol(cols, selfIdx)) == "1",
			UpdatedAt: cleanCell(safeCol(cols, dtIdx)),
		})
	}

	for _, st := range stationsByID {
		if len(st.Prices) <= 1 {
			continue
		}
		sort.Slice(st.Prices, func(i, j int) bool {
			pa, okA := fuelPriority[NormalizeFuelCategory(st.Prices[i].Fuel)]
			if !okA {
				pa = 99
			}
			pb, okB := fuelPriority[NormalizeFuelCategory(st.Prices[j].Fuel)]
			if !okB {
				pb = 99
			}
			if pa != pb {
				return pa < pb
			}
			if st.Prices[i].IsSelf != st.Prices[j].IsSelf {
				return st.Prices[i].IsSelf
			}
			return st.Prices[i].Price < st.Prices[j].Price
		})
	}
	return extractedAt
}

// FuelQueryOptions configures bounding-box queries on FuelPriceService.
type FuelQueryOptions struct {
	MaxStations int
	FuelType    string
	SelfOnly    bool
}

// FuelOption configures a FuelPriceService instance.
type FuelOption func(*FuelPriceService)

// WithFuelHTTPClient sets a custom HTTP client for FuelPriceService.
func WithFuelHTTPClient(client *http.Client) FuelOption {
	return func(s *FuelPriceService) {
		if client != nil {
			s.client = client
		}
	}
}

// WithFuelURLs overrides the MIMIT CSV download URLs (primarily for tests).
func WithFuelURLs(stationsURL, pricesURL string) FuelOption {
	return func(s *FuelPriceService) {
		if stationsURL != "" {
			s.stationsURL = stationsURL
		}
		if pricesURL != "" {
			s.pricesURL = pricesURL
		}
	}
}

// FuelPriceService manages MIMIT fuel station registries, prices, and spatial/text lookups.
type FuelPriceService struct {
	client      *http.Client
	stationsURL string
	pricesURL   string

	mu           sync.RWMutex
	stations     []models.FuelStationRecord
	stationsByID map[string]models.FuelStationRecord
	extractedAt  string

	refreshMu sync.Mutex
	inFlight  chan struct{}

	lifecycleMu sync.Mutex
	stopCh      chan struct{}
	stopped     bool
}

// NewFuelPriceService creates a FuelPriceService with MIMIT CSV defaults.
func NewFuelPriceService(opts ...FuelOption) *FuelPriceService {
	s := &FuelPriceService{
		client:       newDefaultHTTPClient(fuelFetchTimeout),
		stationsURL:  defaultMimitStationsURL,
		pricesURL:    defaultMimitPricesURL,
		stations:     []models.FuelStationRecord{},
		stationsByID: make(map[string]models.FuelStationRecord),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

// Start begins periodic 6-hour background refreshes of the MIMIT dataset.
func (s *FuelPriceService) Start() {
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
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		s.Refresh(ctx)
		cancel()

		ticker := time.NewTicker(fuelRefreshInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
				s.Refresh(ctx)
				cancel()
			case <-stopCh:
				return
			}
		}
	}()
}

// Stop halts background CSV polling.
func (s *FuelPriceService) Stop() {
	s.lifecycleMu.Lock()
	defer s.lifecycleMu.Unlock()
	s.stopped = true
	if s.stopCh != nil {
		close(s.stopCh)
		s.stopCh = nil
	}
}

func (s *FuelPriceService) isStopped() bool {
	s.lifecycleMu.Lock()
	defer s.lifecycleMu.Unlock()
	return s.stopped
}

// SeedStations replaces the in-memory fuel stations dataset directly.
func (s *FuelPriceService) SeedStations(stations []models.FuelStationRecord, extractedAt string) {
	copied := make([]models.FuelStationRecord, len(stations))
	byID := make(map[string]models.FuelStationRecord, len(stations))
	for i, st := range stations {
		if st.Prices == nil {
			st.Prices = []models.FuelPriceEntry{}
		}
		copied[i] = st
		byID[st.ID] = st
	}
	s.mu.Lock()
	s.stations = copied
	s.stationsByID = byID
	s.extractedAt = extractedAt
	s.mu.Unlock()
}

// Refresh downloads and parses both MIMIT CSVs concurrently with deduplicated in-flight requests.
func (s *FuelPriceService) Refresh(ctx context.Context) {
	if s.isStopped() {
		return
	}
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

	var stStatus, prStatus int
	var stRaw, prRaw []byte
	var stErr, prErr error
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		stStatus, _, stRaw, stErr = doFetchBytes(ctx, s.client, http.MethodGet, s.stationsURL, mimitHeaders, nil, fuelFetchTimeout, fuelMaxBodyLen)
	}()
	go func() {
		defer wg.Done()
		prStatus, _, prRaw, prErr = doFetchBytes(ctx, s.client, http.MethodGet, s.pricesURL, mimitHeaders, nil, fuelFetchTimeout, fuelMaxBodyLen)
	}()
	wg.Wait()

	if stErr != nil || prErr != nil {
		log.Printf("[FuelPriceService] MIMIT fetch error: stations=%v prices=%v", stErr, prErr)
		return
	}
	if stStatus < 200 || stStatus >= 300 || prStatus < 200 || prStatus >= 300 {
		log.Printf("[FuelPriceService] MIMIT HTTP %d/%d", stStatus, prStatus)
		return
	}

	stExtractedAt, parsedMap := ParseMimitStationsCSV(string(stRaw))
	prExtractedAt := ParseMimitPricesCSV(string(prRaw), parsedMap)

	active := make([]models.FuelStationRecord, 0, len(parsedMap))
	for _, st := range parsedMap {
		if len(st.Prices) > 0 {
			active = append(active, *st)
		}
	}
	if len(active) > 0 && !s.isStopped() {
		date := prExtractedAt
		if date == "" {
			date = stExtractedAt
		}
		s.SeedStations(active, date)
	}
}

// GetExtractedAt returns the MIMIT CSV extraction date string.
func (s *FuelPriceService) GetExtractedAt() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.extractedAt
}

// GetStationByID retrieves a station by its MIMIT ID.
func (s *FuelPriceService) GetStationByID(id string) (models.FuelStationRecord, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	st, ok := s.stationsByID[id]
	return st, ok
}

// FindNearestStation returns the closest fuel station within maxDistMeters (default 140m).
func (s *FuelPriceService) FindNearestStation(lat, lon, maxDistMeters float64) (models.FuelStationRecord, bool) {
	if maxDistMeters <= 0 {
		maxDistMeters = 140
	}
	degTol := (maxDistMeters / 111_000.0) * 1.4
	bestDist := maxDistMeters
	var best models.FuelStationRecord
	found := false

	s.mu.RLock()
	for _, st := range s.stations {
		if math.Abs(st.Lat-lat) > degTol || math.Abs(st.Lon-lon) > degTol*1.5 {
			continue
		}
		d := geo.HaversineMeters(lat, lon, st.Lat, st.Lon)
		if d <= bestDist {
			bestDist = d
			best = st
			found = true
		}
	}
	s.mu.RUnlock()
	return best, found
}

// FindCheapestNearby finds the cheapest fuel station matching the filter within radiusMeters.
func (s *FuelPriceService) FindCheapestNearby(
	lat, lon, radiusMeters float64,
	fuelType string,
	selfOnly bool,
) (*models.NearbyCheapestFuel, bool) {
	if radiusMeters <= 0 {
		radiusMeters = 2000
	}
	fuelFilter := strings.ToLower(strings.TrimSpace(fuelType))
	degTolLat := (radiusMeters / 111_000.0) * 1.25
	cosLat := math.Max(0.2, math.Cos(lat*degToRad))
	degTolLon := (radiusMeters / (111_000.0 * cosLat)) * 1.25

	var best *models.NearbyCheapestFuel
	s.mu.RLock()
	for _, st := range s.stations {
		if math.Abs(st.Lat-lat) > degTolLat || math.Abs(st.Lon-lon) > degTolLon {
			continue
		}
		distM := geo.HaversineMeters(lat, lon, st.Lat, st.Lon)
		if distM > radiusMeters {
			continue
		}
		var bestEntry *models.FuelPriceEntry
		for i := range st.Prices {
			p := &st.Prices[i]
			if selfOnly && !p.IsSelf {
				continue
			}
			if fuelFilter != "" {
				norm := strings.ToLower(NormalizeFuelCategory(p.Fuel))
				if !strings.Contains(norm, fuelFilter) && !strings.Contains(strings.ToLower(p.Fuel), fuelFilter) {
					continue
				}
			}
			if bestEntry == nil || p.Price < bestEntry.Price {
				bestEntry = p
			}
		}
		if bestEntry == nil {
			continue
		}
		roundedDist := math.Round(distM)
		if best == nil ||
			bestEntry.Price < best.BestPrice ||
			(bestEntry.Price == best.BestPrice && roundedDist < best.DistanceMeters) {
			best = &models.NearbyCheapestFuel{
				Station:        st,
				BestPrice:      bestEntry.Price,
				FuelType:       bestEntry.Fuel,
				DistanceMeters: roundedDist,
			}
		}
	}
	s.mu.RUnlock()
	if best == nil {
		return nil, false
	}
	return best, true
}

// GetStationsInBounds returns fuel stations inside bbox matching fuelType/selfOnly, sorted nearest to bbox center.
func (s *FuelPriceService) GetStationsInBounds(bbox models.BoundingBox, opts FuelQueryOptions) models.FuelStationsResponse {
	s.mu.RLock()
	extractedAt := s.extractedAt
	totalStations := len(s.stations)

	latSpan := math.Abs(bbox.MaxLat - bbox.MinLat)
	lonSpan := math.Abs(bbox.MaxLon - bbox.MinLon)
	if latSpan > 2.8 || lonSpan > 3.6 {
		s.mu.RUnlock()
		return models.FuelStationsResponse{
			ExtractedAt:   extractedAt,
			TotalStations: totalStations,
			Stations:      []models.FuelStationRecord{},
		}
	}

	maxStations := opts.MaxStations
	if maxStations <= 0 {
		maxStations = 240
	}
	if maxStations < 20 {
		maxStations = 20
	}
	if maxStations > 500 {
		maxStations = 500
	}
	fuelFilter := strings.ToLower(strings.TrimSpace(opts.FuelType))
	centerLat := (bbox.MinLat + bbox.MaxLat) / 2.0
	centerLon := (bbox.MinLon + bbox.MaxLon) / 2.0

	type candidate struct {
		station models.FuelStationRecord
		distSq  float64
	}
	matching := make([]candidate, 0, 64)
	for _, st := range s.stations {
		if !geo.BBoxContains(bbox, st.Lat, st.Lon) {
			continue
		}
		bestPrice := math.Inf(1)
		for _, p := range st.Prices {
			if opts.SelfOnly && !p.IsSelf {
				continue
			}
			if fuelFilter != "" {
				norm := strings.ToLower(NormalizeFuelCategory(p.Fuel))
				if !strings.Contains(norm, fuelFilter) && !strings.Contains(strings.ToLower(p.Fuel), fuelFilter) {
					continue
				}
			}
			if p.Price < bestPrice {
				bestPrice = p.Price
			}
		}
		if (fuelFilter != "" || opts.SelfOnly) && math.IsInf(bestPrice, 1) {
			continue
		}
		dLat := st.Lat - centerLat
		dLon := st.Lon - centerLon
		matching = append(matching, candidate{station: st, distSq: dLat*dLat + dLon*dLon})
	}
	s.mu.RUnlock()

	sort.Slice(matching, func(i, j int) bool {
		return matching[i].distSq < matching[j].distSq
	})
	if len(matching) > maxStations {
		matching = matching[:maxStations]
	}
	out := make([]models.FuelStationRecord, len(matching))
	for i := range matching {
		out[i] = matching[i].station
	}
	return models.FuelStationsResponse{
		ExtractedAt:   extractedAt,
		TotalStations: totalStations,
		Stations:      out,
	}
}

// SearchStations performs token-based text search across station brand, name, address, city, and province.
func (s *FuelPriceService) SearchStations(query string, lat, lon *float64, limit int) []models.FuelStationRecord {
	if limit <= 0 {
		limit = 8
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if len(q) < 2 {
		return []models.FuelStationRecord{}
	}
	tokens := strings.Fields(q)
	if len(tokens) == 0 {
		return []models.FuelStationRecord{}
	}

	type hit struct {
		station models.FuelStationRecord
		score   float64
	}
	s.mu.RLock()
	hits := make([]hit, 0, 16)
	for _, st := range s.stations {
		hay := strings.ToLower(st.Brand + " " + st.Name + " " + st.Address + " " + st.City + " " + st.Province)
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
		score := 0.0
		if strings.HasPrefix(strings.ToLower(st.City), q) {
			score += 40
		}
		if strings.Contains(strings.ToLower(st.Brand), q) {
			score += 20
		}
		if lat != nil && lon != nil {
			km := geo.HaversineMeters(*lat, *lon, st.Lat, st.Lon) / 1000.0
			score -= math.Min(35.0, km*0.25)
		}
		hits = append(hits, hit{station: st, score: score})
	}
	s.mu.RUnlock()

	sort.Slice(hits, func(i, j int) bool {
		return hits[i].score > hits[j].score
	})
	if len(hits) > limit {
		hits = hits[:limit]
	}
	out := make([]models.FuelStationRecord, len(hits))
	for i := range hits {
		out[i] = hits[i].station
	}
	return out
}
